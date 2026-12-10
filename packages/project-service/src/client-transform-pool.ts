import {
  CLIENT_TRANSFORM_BOUNDARY_SLOT,
  ClientCompileError,
  clientTransformWorkerLaunch,
  createIdleChunkScanReceiverV1,
  decodeClientTransformReply,
  encodeClientTransformRequest,
  installClientTransformPort,
  type ClientTransformInput,
  type ClientTransformOp,
  type ClientTransformOutput,
  type ClientTransformPort,
  type ClientTransformWorkerIdleScansHold,
  type ClientTransformWorkerRequest,
} from "@karst/client-compiler/session-compile";
import { workCount, workEnd, workMark, workStart } from "@karst/crypto/work";
import type { WorkerFactory, WorkerHandle } from "@karst/os";
import { nodeWorkerFactory } from "@karst/os/node";

import { createServiceIdleV1, trimFreeMalloc, type ServiceIdleV1 } from "./service-idle.js";

/**
 * How long the shared pool's workers stay up after the last job settles: longer than the pauses
 * of active client editing, since the next job after a stop pays a worker start (about 1.3 s
 * under the source launcher's tsx, about 0.2 s bundled).
 */
export const CLIENT_TRANSFORM_IDLE_MS = 300_000;

export interface ClientTransformPoolOptions {
  /** Worker count; default 1. */
  readonly size?: number;
  readonly workerFactory?: WorkerFactory;
  /** Held busy by every job from its send until it settles. */
  readonly idle?: ServiceIdleV1;
}

/** A `ClientTransformPort` over warm workers; `close` terminates them. */
export interface ClientTransformPool extends ClientTransformPort {
  /**
   * Terminate every worker with no job in flight and resolve with their count once they exited.
   * A job sent meanwhile or later starts a new worker; a busy worker keeps running.
   */
  stopIdle(): Promise<number>;
  /** Every worker, and one started meanwhile, starts no idle chunk scan until the last release. */
  holdIdleScans(): () => void;
  close(): Promise<void>;
}

interface PendingJob {
  readonly op: ClientTransformOp;
  readonly resolve: (output: unknown) => void;
  readonly reject: (error: unknown) => void;
}

interface PoolWorker {
  readonly handle: WorkerHandle;
  readonly pending: Map<number, PendingJob>;
  readonly idleScans: ReturnType<typeof createIdleChunkScanReceiverV1>;
}

function poolFault(message: string, cause?: unknown): ClientCompileError {
  return new ClientCompileError(CLIENT_TRANSFORM_BOUNDARY_SLOT, "transform", message, cause);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/**
 * Jobs go to the least-loaded worker. A worker that errors, exits, or sends a
 * message outside the protocol fails every job pending on it with a coded
 * system fault and leaves its slot empty; the next job starts a replacement.
 * Failed jobs are not retried. A job the caller no longer awaits still
 * settles and leaves the pending table; workers are never terminated per job.
 * `stopIdle` (fired by `options.idle`'s owner) empties the slots of idle workers
 * before terminating them, so their exit fails nothing and the next job starts a
 * replacement.
 */
export function createClientTransformPool(
  options: ClientTransformPoolOptions = {},
): ClientTransformPool {
  const size = options.size ?? 1;
  if (!Number.isSafeInteger(size) || size < 1) {
    throw new RangeError(
      `client transform pool size must be a positive integer, got ${String(size)}`,
    );
  }
  const workerFactory = options.workerFactory ?? nodeWorkerFactory;
  const slots: (PoolWorker | undefined)[] = Array.from({ length: size }, () => undefined);
  let nextJobId = 0;
  let closed = false;
  let idleScanHolds = 0;

  // Sent before any request that follows it, so the worker reads the hold first. A worker that
  // cannot take a message fails at its next request.
  const sendIdleScanHold = (worker: PoolWorker, held: boolean): void => {
    const message: ClientTransformWorkerIdleScansHold = { kind: "idle-scans", held };
    try {
      worker.handle.postMessage(message);
    } catch {
      // Reported by the next request.
    }
  };

  const failWorker = (worker: PoolWorker, error: ClientCompileError): void => {
    const index = slots.indexOf(worker);
    if (index < 0) return;
    slots[index] = undefined;
    for (const job of worker.pending.values()) job.reject(error);
    worker.pending.clear();
    void worker.handle.terminate().catch(() => undefined);
  };

  const startWorker = (index: number): PoolWorker => {
    const launch = clientTransformWorkerLaunch();
    const startedMs = performance.now();
    const worker: PoolWorker = {
      handle: workerFactory(launch.url, launch.options),
      pending: new Map(),
      idleScans: createIdleChunkScanReceiverV1(),
    };
    slots[index] = worker;
    worker.handle.subscribe({
      message: (message) => {
        if (isRecord(message) && message.kind === "ready") {
          workMark("client-transform.worker-ready", {
            ms: +(performance.now() - startedMs).toFixed(1),
          });
          return;
        }
        if (isRecord(message) && message.kind === "chunk-scan") {
          // An idle scan the link may read; a malformed one is dropped and the link scans itself.
          const receiving = workStart();
          try {
            worker.idleScans.received(message);
          } catch {
            workCount("client-transform.idle-scan.malformed");
          }
          workEnd("client-transform.idle-scan.received", receiving);
          return;
        }
        if (!isRecord(message) || message.kind !== "reply" || typeof message.id !== "number") {
          failWorker(worker, poolFault("client transform worker sent a malformed message"));
          return;
        }
        const job = worker.pending.get(message.id);
        if (job === undefined) return;
        worker.pending.delete(message.id);
        let output: unknown;
        try {
          output = decodeClientTransformReply(message.reply, job.op);
        } catch (error) {
          job.reject(error);
          return;
        }
        worker.idleScans.replied(message.id, job.op, output);
        job.resolve(output);
      },
      error: (error) =>
        failWorker(
          worker,
          poolFault(
            `client transform worker failed: ${error instanceof Error ? error.message : String(error)}`,
            error,
          ),
        ),
      exit: (code) =>
        failWorker(worker, poolFault(`client transform worker exited with code ${code}`)),
    });
    if (idleScanHolds > 0) sendIdleScanHold(worker, true);
    return worker;
  };

  const leastLoaded = (): PoolWorker => {
    let best = 0;
    for (let index = 1; index < size; index += 1) {
      if ((slots[index]?.pending.size ?? 0) < (slots[best]?.pending.size ?? 0)) best = index;
    }
    return slots[best] ?? startWorker(best);
  };

  for (let index = 0; index < size; index += 1) startWorker(index);

  return Object.freeze({
    run<K extends ClientTransformOp>(
      op: K,
      input: ClientTransformInput<K>,
    ): Promise<ClientTransformOutput<K>> {
      if (closed) return Promise.reject(poolFault("client transform pool is closed"));
      let worker: PoolWorker;
      let message: ClientTransformWorkerRequest;
      try {
        message = {
          kind: "request",
          id: nextJobId++,
          sentAt: performance.timeOrigin + performance.now(),
          request: encodeClientTransformRequest(op, input),
        };
        worker = leastLoaded();
      } catch (error) {
        return Promise.reject(
          error instanceof ClientCompileError
            ? error
            : poolFault("client transform worker could not start", error),
        );
      }
      const settled = new Promise<ClientTransformOutput<K>>((resolve, reject) => {
        worker.pending.set(message.id, {
          op,
          resolve: resolve as (output: unknown) => void,
          reject,
        });
        try {
          worker.handle.postMessage(message);
        } catch (error) {
          worker.pending.delete(message.id);
          reject(poolFault(`client transform ${op} request could not be sent`, error));
        }
      });
      const release = options.idle?.busy();
      if (release !== undefined) settled.then(release, release);
      return settled;
    },
    holdIdleScans(): () => void {
      idleScanHolds += 1;
      if (idleScanHolds === 1) {
        for (const worker of slots) if (worker !== undefined) sendIdleScanHold(worker, true);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        idleScanHolds -= 1;
        if (idleScanHolds > 0) return;
        for (const worker of slots) if (worker !== undefined) sendIdleScanHold(worker, false);
      };
    },
    async stopIdle(): Promise<number> {
      const stopped: PoolWorker[] = [];
      for (let index = 0; index < size; index += 1) {
        const worker = slots[index];
        if (worker === undefined || worker.pending.size > 0) continue;
        slots[index] = undefined;
        stopped.push(worker);
      }
      await Promise.all(stopped.map((worker) => worker.handle.terminate().catch(() => undefined)));
      if (stopped.length > 0)
        workMark("client-transform.worker-stopped", { workers: stopped.length });
      return stopped.length;
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const workers = slots.filter((worker): worker is PoolWorker => worker !== undefined);
      for (const worker of workers) failWorker(worker, poolFault("client transform pool closed"));
      await Promise.all(workers.map((worker) => worker.handle.exit));
    },
  });
}

let shared:
  | {
      readonly pool: ClientTransformPool;
      readonly restore: () => void;
      leases: number;
    }
  | undefined;

/**
 * Take a lease on this process's client transform pool. The first lease
 * creates the pool with its options and installs it as the process port;
 * later leases share it and their options are ignored, so pool options are a
 * process default rather than a per-service choice. Once no job has been in flight for
 * `CLIENT_TRANSFORM_IDLE_MS` (counted from creation before the first job), the pool stops its
 * workers and trims free malloc so their memory returns to the system. Releasing the last lease
 * restores the previous port and terminates the workers. Each release function acts once.
 */
export function acquireClientTransformPool(
  options: ClientTransformPoolOptions = {},
): () => Promise<void> {
  if (shared === undefined) {
    const idle = createServiceIdleV1({
      idleMs: CLIENT_TRANSFORM_IDLE_MS,
      onIdle: () =>
        void pool.stopIdle().then((stopped) => {
          if (stopped > 0) trimFreeMalloc();
        }),
    });
    const pool = createClientTransformPool({ ...options, idle });
    idle.busy()();
    shared = { pool, restore: installClientTransformPort(pool), leases: 0 };
  }
  const lease = shared;
  lease.leases += 1;
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    lease.leases -= 1;
    if (lease.leases > 0 || shared !== lease) return;
    shared = undefined;
    lease.restore();
    await lease.pool.close();
  };
}
