import { dirname } from "node:path";
import type { Duplex } from "node:stream";
import { channel } from "node:diagnostics_channel";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workTimedAsync } from "@karst/crypto/work";
import type { DuplexChannel } from "@karst/os";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  createPGliteDatabasePort,
  createSerializedDatabasePort,
  createWorkQueue,
  INVOCATION_JOURNAL_DDL,
  PG_PREVIEW_END_SQL,
  STORAGE_DDL,
  type DatabasePort,
  type PGliteDatabaseSource,
  type SerializedDatabaseSession,
  type SerializedDatabaseSource,
} from "@karst/app-host/pglite-database";
import {
  DatabasePortRefusal,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
} from "@karst/os/database-source";
import { nodeControlFileSystem } from "./node-adapters.js";
import type { ServiceIdleV1 } from "./service-idle.js";
import {
  PGliteTransportFrameDecoder,
  PGliteTransportFrameWriter,
  ownPGliteTransportReply,
  ownPGliteTransportRequest,
  ownPGliteWorkerBinding,
  pgliteWireFailure,
  samePGliteWorkerBinding,
  type PGliteTransportReplyV1,
  type PGliteTransportRequestV1,
  type PGliteWireFailure,
  type PGliteWireOperation,
  type PGliteWorkerBindingV1,
} from "./pglite-protocol.js";
import {
  startPublishedUnixSocket,
  type ControlServerDependencies,
  type RunningUnixSocket,
  type UnixSocketFileIdentity,
} from "./unix-socket.js";

export {
  PGLITE_TRANSPORT_MAX_FRAME_BYTES,
  PGLITE_TRANSPORT_PROTOCOL_REVISION,
  ownPGliteWorkerBinding,
  type PGliteWorkerBindingV1,
} from "./pglite-protocol.js";

type PGliteWorkerCheckpoint = (
  point: "query-started" | "commit-applied-before-reply",
  leaseId: string,
) => void | "disconnect" | Promise<void | "disconnect">;

const traceChannel = channel("karst.pglite.transport.trace.v1");
/** How long `close` waits on replies being written: a peer that stopped reading holds its write. */
const REPLY_DRAIN_MS = 1_000;
const TRACE_OPERATIONS = new Set([
  "bind",
  "connect",
  "begin",
  "query",
  "control",
  "commit",
  "rollback",
  "release",
]);

/** Optional transport observation, deliberately excluding SQL, parameters, binding tokens and row data. */
function traceTransport(
  role: "server" | "client",
  phase: string,
  input: {
    readonly socketId?: number;
    readonly bound?: boolean;
    readonly requestKind?: unknown;
    readonly requestId?: unknown;
    readonly error?: unknown;
  } = {},
): void {
  if (!traceChannel.hasSubscribers) return;
  try {
    const error = input.error;
    const detail =
      error !== null && typeof error === "object"
        ? (error as {
            readonly name?: unknown;
            readonly code?: unknown;
            readonly stack?: unknown;
          })
        : undefined;
    const frames =
      typeof detail?.stack === "string"
        ? detail.stack
            .split("\n")
            .filter((line) => /^\s+at\s/u.test(line))
            .slice(0, 3)
            .map((line) => line.trim().slice(0, 180))
        : [];
    traceChannel.publish(
      Object.freeze({
        kind: "pglite-transport-trace",
        role,
        phase,
        ...(input.socketId === undefined ? {} : { socketId: input.socketId }),
        ...(input.bound === undefined ? {} : { bound: input.bound }),
        ...(typeof input.requestKind === "string" && TRACE_OPERATIONS.has(input.requestKind)
          ? { requestKind: input.requestKind }
          : {}),
        ...(Number.isSafeInteger(input.requestId) && (input.requestId as number) > 0
          ? { requestId: input.requestId }
          : {}),
        ...(typeof detail?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(detail.name)
          ? { errorName: detail.name }
          : {}),
        ...(typeof detail?.code === "string" && /^[A-Z0-9_]{1,48}$/u.test(detail.code)
          ? { errorCode: detail.code }
          : {}),
        ...(frames.length === 0 ? {} : { frames }),
      }),
    );
  } catch {
    /* Best-effort metadata publication; the owned subscriber also catches its errors. */
  }
}

/**
 * Postgres settings the worker and the data template append to PGlite's default start parameters.
 * initdb's 128 MB `shared_buffers` pool becomes resident in wasm memory at startup and wasm memory
 * never shrinks; 16 MB cuts the worker's RSS by about 120 MiB at an unchanged open time. Reads that
 * miss the smaller pool hit the OS page cache.
 */
export const PGLITE_START_SETTINGS: readonly string[] = Object.freeze([
  "-c",
  "shared_buffers=16MB",
]);

/** The options of every `new PGlite` that opens a project database or its data template. */
export function pgliteOpenOptions(defaultStartParams: readonly string[]): {
  readonly startParams: string[];
} {
  return { startParams: [...defaultStartParams, ...PGLITE_START_SETTINGS] };
}

/**
 * The worker's idempotent boot DDL. One simple-query `exec` runs it as one implicit transaction
 * together with the schema comment that records its digest, so a database whose `karst` schema
 * carries this digest already has exactly this DDL applied. Restarts skip reapplying it (about
 * 40 ms of catalog work); a changed DDL changes the digest and reapplies.
 */
const BOOT_DDL = `create schema if not exists karst;\n${INVOCATION_JOURNAL_DDL}\n${STORAGE_DDL}`;
let bootDdlMarkerValue: string | undefined;
/** The `karst` schema comment of a database that has exactly this boot DDL applied. */
export function pgliteBootDdlMarker(): string {
  bootDdlMarkerValue ??= `boot-ddl ${hashCanonicalId("b3:", new TextEncoder().encode(BOOT_DDL))}`;
  return bootDdlMarkerValue;
}

/** Applies the boot DDL unless the database records that it already has it. */
export async function applyPGliteBootDdl(
  database: Pick<PGliteWorkerDatabase, "exec" | "query">,
): Promise<void> {
  const marker = pgliteBootDdlMarker();
  const recorded = await database.query(
    "select obj_description(oid, 'pg_namespace') as marker from pg_namespace where nspname = 'karst'",
  );
  if ((recorded.rows[0] as { readonly marker?: unknown } | undefined)?.marker !== marker) {
    await database.exec(`${BOOT_DDL}\ncomment on schema karst is '${marker}';`);
  }
}

export interface StartPGliteWorkerServerOptions {
  readonly dataDir: string;
  readonly socketPath: string;
  readonly socketsDirectory?: string;
  readonly binding: PGliteWorkerBindingV1;
  readonly socketDependencies?: ControlServerDependencies;
  /** The browser service process injects a database whose actual PGlite instance lives in its locked Web Worker. */
  readonly database?: PGliteWorkerDatabase;
  /** The browser service process publishes the same frame server over its authenticated sandbox TCP channel. */
  readonly publish?: (onConnection: (socket: Duplex) => void) => Promise<RunningUnixSocket>;
  /** `applied-at-open`: the database applied its own at open, as SQLite's Worker does. Default `pglite`. */
  readonly bootDdl?: "pglite" | "applied-at-open";
  /**
   * The database reports a failed commit and stays usable, or stops itself and its owner closes this
   * server, as SQLite's Worker does. PGlite's state after one is unknown, so by default this server
   * stops serving.
   */
  readonly failedSettlementKeepsServing?: boolean;
  /**
   * The database rolls a preview lease back and proves nothing temporary is left itself, as SQLite's
   * Worker core does. By default this server reads PGlite's catalog after a preview lease rolled back,
   * stops serving if a temporary object is left, and otherwise, when the lease ran a `temporary`
   * query, vacuums the catalogs its DDL left dead rows in.
   */
  readonly previewEndedByDatabase?: boolean;
  /** Internal deterministic fault point; production does not supply it. */
  readonly checkpoint?: PGliteWorkerCheckpoint;
  /**
   * Held busy from the open until the server is published, then by every database operation
   * (`pglite-worker.ts` trims free malloc once it idles). The browser service process omits it.
   */
  readonly idle?: ServiceIdleV1;
}

export interface RunningPGliteWorkerServer {
  readonly socketPath: string;
  readonly binding: PGliteWorkerBindingV1;
  readonly socketPublication?: Readonly<{
    readonly socketIdentity: UnixSocketFileIdentity;
    readonly privateDirectory: string;
    readonly privateDirectoryIdentity: UnixSocketFileIdentity;
    readonly backingPath: string;
    readonly backingIdentity: UnixSocketFileIdentity;
  }>;
  /** Resolves only when a failed rollback makes this worker unusable. */
  readonly failed: Promise<Error>;
  close(): Promise<void>;
}

/** `expectation` is SQLite's: PGlite answers the affected count on every statement. */
export interface PGliteWorkerQueryOptions {
  readonly rowMode?: DatabaseRowMode;
  readonly expectation?: DatabaseResultExpectation;
}

export interface PGliteWorkerResult {
  readonly rows: readonly unknown[];
  readonly affectedRows?: number;
}

export interface PGliteWorkerSession {
  query(
    sql: string,
    params?: unknown[],
    options?: PGliteWorkerQueryOptions,
  ): Promise<PGliteWorkerResult>;
  /** SQLite's savepoint statements, which its `query` refuses. PGlite runs them as queries. */
  control?(sql: string): Promise<void>;
}

/**
 * SQLite's, except `preview`. PGlite takes one callback, and its client ends a transaction by its own
 * statements. A `preview` lease never commits, on either: this server refuses its `commit`.
 */
interface PGliteWorkerBeginOptions {
  readonly mode: "write" | "snapshot" | "preview";
  readonly foreignKeys?: "checked-at-commit";
}

export interface PGliteWorkerDatabase extends PGliteWorkerSession {
  readonly waitReady: Promise<void>;
  exec(sql: string): Promise<unknown>;
  transaction<T>(
    callback: (session: PGliteWorkerSession) => Promise<T>,
    options?: PGliteWorkerBeginOptions,
  ): Promise<T>;
  close(): Promise<void>;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((accept) => {
      resolve = accept;
    }),
    resolve,
  };
}

class WorkerScheduler {
  #tail: Promise<void> = Promise.resolve();
  readonly #idle: ServiceIdleV1 | undefined;

  constructor(idle?: ServiceIdleV1) {
    this.#idle = idle;
  }

  /** Queued and running work, a whole borrowed transaction included, holds `idle` busy. */
  run<T>(work: () => Promise<T>): Promise<T> {
    const release = this.#idle?.busy();
    const result = this.#tail.then(work);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    if (release !== undefined) void this.#tail.then(release);
    return result;
  }

  async drain(): Promise<void> {
    await this.#tail;
  }
}

interface OpenConnection {
  readonly connectionId: string;
  phase: "open";
}

interface WaitingConnection {
  readonly connectionId: string;
  phase: "waiting";
  readonly leaseId: string;
  readonly beginRequestId: number;
  cancelled: boolean;
  releaseRequestId?: number;
}

interface ActiveConnection {
  readonly connectionId: string;
  phase: "active" | "settling";
  readonly leaseId: string;
  readonly session: PGliteWorkerSession;
  /** A statement ran and its result could not be answered, so this lease only rolls back. */
  rollbackOnly: boolean;
  /** A preview lease: its temporary objects must not outlive it, so it only rolls back. */
  readonly preview: boolean;
  /** A `temporary` statement ran in this lease: its rollback left dead catalog rows to vacuum. */
  temporary: boolean;
  pendingQueries: number;
  readonly queries: WorkerScheduler;
  readonly decision: Deferred<"commit" | "rollback">;
  settlement?: Readonly<{
    kind: "commit" | "rollback";
    requestId?: number;
    replyOperation: "commit" | "rollback" | "release";
  }>;
}

type WorkerConnection = OpenConnection | WaitingConnection | ActiveConnection;

interface WorkerSocket {
  readonly socket: Duplex;
  readonly traceSocketId: number;
  readonly decoder: PGliteTransportFrameDecoder;
  readonly writer: PGliteTransportFrameWriter;
  readonly requests: Set<number>;
  readonly connections: Map<string, WorkerConnection>;
  bound: boolean;
  disconnected: boolean;
}

/** PGlite's catalog after a preview lease: the failure that makes this worker unavailable, if any. */
async function temporaryObjectLeft(database: PGliteWorkerDatabase): Promise<Error | undefined> {
  try {
    const { rows } = await database.query(PG_PREVIEW_END_SQL);
    if ((rows[0] as { readonly leftover?: unknown } | undefined)?.leftover === false)
      return undefined;
    return new Error("a temporary object outlived its preview lease");
  } catch (error) {
    return error instanceof Error ? error : new Error("the preview lease's catalog read failed");
  }
}

/**
 * The catalogs a preview's temporary DDL leaves dead rows in when it rolls back, about 3.4 KB per
 * view. PGlite runs no autovacuum, and a vacuum deferred over many previews ratchets, since index
 * pages do not shrink. Plain `VACUUM`, not `FULL`: it takes no exclusive lock and rewrites nothing.
 */
const PREVIEW_CATALOG_VACUUM_SQL =
  "vacuum pg_catalog.pg_class, pg_catalog.pg_attribute, pg_catalog.pg_type, pg_catalog.pg_depend, pg_catalog.pg_rewrite, pg_catalog.pg_namespace";

/**
 * Between leases, after a preview lease's clean rollback. `query` runs it outside a transaction
 * block. A failure leaves the catalog correct, so the worker serves on and the next preview lease
 * vacuums again.
 */
async function vacuumPreviewCatalogs(database: PGliteWorkerDatabase): Promise<void> {
  try {
    await workTimedAsync("pglite.preview.vacuum", () => database.query(PREVIEW_CATALOG_VACUUM_SQL));
  } catch {
    workCount("pglite.preview.vacuum-failed");
  }
}

function okReply(requestId: number, value?: unknown): PGliteTransportReplyV1 {
  return Object.freeze({
    revision: 1,
    kind: "reply",
    requestId,
    ok: true,
    ...(value === undefined ? {} : { value }),
  });
}

function failureReply(requestId: number, failure: PGliteWireFailure): PGliteTransportReplyV1 {
  return Object.freeze({ revision: 1, kind: "reply", requestId, ok: false, failure });
}

function plainDriverResult(result: {
  readonly rows: readonly unknown[];
  readonly affectedRows?: number;
}): Readonly<{
  readonly rows: readonly unknown[];
  readonly affectedRows?: number;
}> {
  return Object.freeze({ rows: result.rows, affectedRows: result.affectedRows });
}

function socketClosed(socket: Duplex): Promise<void> {
  if (socket.destroyed) return Promise.resolve();
  return new Promise((resolve) => socket.once("close", () => resolve()));
}

async function openWorkerPGlite(dataDir: string): Promise<PGliteWorkerDatabase> {
  const { PGlite } = await workTimedAsync(
    "pglite.worker.module",
    () => import("@electric-sql/pglite"),
  );
  return new PGlite(
    dataDir,
    pgliteOpenOptions(PGlite.defaultStartParams),
  ) as unknown as PGliteWorkerDatabase;
}

function queryOptions(
  request: Extract<PGliteTransportRequestV1, { kind: "query" }>,
): PGliteWorkerQueryOptions | undefined {
  if (request.rowMode === undefined && request.expectation === undefined) return undefined;
  return {
    ...(request.rowMode === undefined ? {} : { rowMode: request.rowMode }),
    ...(request.expectation === undefined ? {} : { expectation: request.expectation }),
  };
}

export async function startPGliteWorkerServer(
  options: StartPGliteWorkerServerOptions,
): Promise<RunningPGliteWorkerServer> {
  const binding = ownPGliteWorkerBinding(options.binding);
  const releaseStartup = options.idle?.busy();
  try {
    return await startServer(options, binding);
  } finally {
    releaseStartup?.();
  }
}

async function startServer(
  options: StartPGliteWorkerServerOptions,
  binding: PGliteWorkerBindingV1,
): Promise<RunningPGliteWorkerServer> {
  // The browser injects a remote database; its PGlite implementation lives in another Worker.
  const database: PGliteWorkerDatabase =
    options.database ?? (await openWorkerPGlite(options.dataDir));
  let published: RunningUnixSocket | undefined;
  let closing: Promise<void> | undefined;
  let unavailable: Error | undefined;
  const failed = deferred<Error>();
  const scheduler = new WorkerScheduler(options.idle);
  const sockets = new Set<WorkerSocket>();
  const disconnects = new Set<Promise<void>>();
  const replyWrites = new Set<Promise<void>>();
  let connectionOrdinal = 0;
  let socketOrdinal = 0;
  let leaseOrdinal = 0;

  const markUnavailable = (error: unknown): void => {
    if (unavailable !== undefined) return;
    traceTransport("server", "worker-unavailable", { error });
    unavailable = error instanceof Error ? error : new Error("PGlite worker became unavailable");
    failed.resolve(unavailable);
    for (const state of sockets) state.socket.destroy();
  };

  const send = async (state: WorkerSocket, reply: PGliteTransportReplyV1): Promise<void> => {
    try {
      const write = state.writer.send(reply);
      replyWrites.add(write);
      try {
        await write;
      } finally {
        replyWrites.delete(write);
      }
      traceTransport("server", reply.ok ? "reply-ok" : "reply-failure", {
        socketId: state.traceSocketId,
        bound: state.bound,
        requestId: reply.requestId,
      });
    } finally {
      state.requests.delete(reply.requestId);
    }
  };

  /**
   * Destroying a socket drops what it has not written. A database that just stopped rejected what was
   * in flight, and those failure replies are microtasks from their writes, so one turn starts them all.
   * A reply still waiting on the database is not waited for: it can depend on the sockets going, as a
   * statement queued behind another client's lease does.
   */
  const drainReplies = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (replyWrites.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...replyWrites]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, REPLY_DRAIN_MS);
      }),
    ]);
    clearTimeout(timer);
  };

  const sendFailure = (
    state: WorkerSocket,
    requestId: number,
    operation: PGliteWireOperation,
    error?: unknown,
  ): Promise<void> => send(state, failureReply(requestId, pgliteWireFailure(operation, error)));

  const settleConnection = (
    connection: ActiveConnection,
    settlement: ActiveConnection["settlement"],
  ): boolean => {
    if (
      connection.phase !== "active" ||
      settlement === undefined ||
      (connection.pendingQueries !== 0 && settlement.replyOperation !== "release")
    )
      return false;
    connection.phase = "settling";
    connection.settlement = settlement;
    if (connection.pendingQueries === 0) connection.decision.resolve(settlement.kind);
    return true;
  };

  const finishQuery = (connection: ActiveConnection): void => {
    connection.pendingQueries -= 1;
    if (
      connection.pendingQueries === 0 &&
      connection.phase === "settling" &&
      connection.settlement !== undefined
    ) {
      connection.decision.resolve(connection.settlement.kind);
    }
  };

  const disconnect = async (state: WorkerSocket): Promise<void> => {
    if (state.disconnected) return;
    state.disconnected = true;
    state.writer.close();
    for (const connection of state.connections.values()) {
      if (connection.phase === "waiting") connection.cancelled = true;
      else if (connection.phase === "active") {
        connection.phase = "settling";
        connection.settlement = {
          kind: "rollback",
          replyOperation: "release",
        };
        if (connection.pendingQueries === 0) connection.decision.resolve("rollback");
      }
    }
    state.connections.clear();
  };

  const begin = (
    state: WorkerSocket,
    request: Extract<
      PGliteTransportRequestV1,
      {
        kind: "begin";
      }
    >,
    connection: OpenConnection,
  ): void => {
    const leaseId = `${binding.incarnation}:l${++leaseOrdinal}`;
    const waiting: WaitingConnection = {
      connectionId: connection.connectionId,
      phase: "waiting",
      leaseId,
      beginRequestId: request.requestId,
      cancelled: false,
    };
    state.connections.set(connection.connectionId, waiting);
    void scheduler
      .run(async () => {
        if (unavailable !== undefined || waiting.cancelled || state.disconnected) {
          state.connections.delete(waiting.connectionId);
          if (!state.disconnected) {
            const replyId = waiting.releaseRequestId ?? waiting.beginRequestId;
            const operation = waiting.releaseRequestId === undefined ? "begin" : "release";
            // As every reply of this work: a client that cannot take its reply is that client's end.
            await sendFailure(state, replyId, operation, unavailable).catch(() => undefined);
          }
          return;
        }
        const rollbackSignal = new Error(`PGlite transport rolled back ${leaseId}`);
        let active: ActiveConnection | undefined;
        let entered = false;
        const beginOptions: PGliteWorkerBeginOptions | undefined =
          request.mode === undefined
            ? undefined
            : {
                mode: request.mode,
                ...(request.foreignKeys === undefined ? {} : { foreignKeys: request.foreignKeys }),
              };
        try {
          await database.transaction(async (session) => {
            entered = true;
            active = {
              connectionId: waiting.connectionId,
              phase: "active",
              leaseId,
              session,
              rollbackOnly: false,
              preview: request.mode === "preview",
              temporary: false,
              pendingQueries: 0,
              queries: new WorkerScheduler(),
              decision: deferred<"commit" | "rollback">(),
            };
            state.connections.set(waiting.connectionId, active);
            try {
              await send(state, okReply(waiting.beginRequestId, Object.freeze({ leaseId })));
            } catch {
              active.settlement = { kind: "rollback", replyOperation: "release" };
              throw rollbackSignal;
            }
            const decision = await active.decision.promise;
            if (decision === "rollback") throw rollbackSignal;
          }, beginOptions);
          const settlement = active?.settlement;
          if (settlement?.kind !== "commit") {
            throw new Error("PGlite transaction committed without a commit request");
          }
          if (options.checkpoint !== undefined) {
            const action = await options.checkpoint("commit-applied-before-reply", leaseId);
            if (action === "disconnect") {
              await disconnect(state);
              state.socket.destroy();
              return;
            }
          }
          if (settlement.requestId !== undefined && !state.disconnected) {
            if (state.connections.get(waiting.connectionId) === active) {
              state.connections.set(waiting.connectionId, {
                connectionId: waiting.connectionId,
                phase: "open",
              });
            }
            await send(state, okReply(settlement.requestId)).catch(() => undefined);
          }
        } catch (error) {
          const settlement = active?.settlement;
          if (entered && settlement?.kind === "rollback" && error === rollbackSignal) {
            // A `commit` statement inside a `query` frame ends the transaction early, so the
            // rollback can leave a preview's temporary views behind, shadowing their tables.
            const pglitePreview =
              active?.preview === true && options.previewEndedByDatabase !== true;
            const left = pglitePreview ? await temporaryObjectLeft(database) : undefined;
            if (left !== undefined) {
              if (settlement.requestId !== undefined && !state.disconnected) {
                await sendFailure(state, settlement.requestId, "rollback", left).catch(
                  () => undefined,
                );
              }
              markUnavailable(left);
              return;
            }
            if (settlement.requestId !== undefined && !state.disconnected) {
              if (state.connections.get(waiting.connectionId) === active) {
                state.connections.set(waiting.connectionId, {
                  connectionId: waiting.connectionId,
                  phase: "open",
                });
              }
              // A commit that became a rollback is refused: it did not commit.
              await (
                settlement.replyOperation === "commit"
                  ? sendFailure(
                      state,
                      settlement.requestId,
                      "commit",
                      new DatabasePortRefusal("statement-limit"),
                    )
                  : send(state, okReply(settlement.requestId))
              ).catch(() => undefined);
            }
            // After the answer and before the scheduler takes the next lease, released and
            // dropped leases included: each rolled back cleanly here. A lease that ran no
            // temporary statement left no dead catalog rows of its own.
            if (pglitePreview && active?.temporary === true && unavailable === undefined)
              await vacuumPreviewCatalogs(database);
          } else if (!entered) {
            // Nothing began, so the connection is open again before the client hears why: its
            // `release` then finds it open. One that came while the begin ran is answered here.
            const held = state.connections.get(waiting.connectionId) === waiting;
            const releaseRequestId = held ? waiting.releaseRequestId : undefined;
            if (held) {
              if (releaseRequestId === undefined) {
                state.connections.set(waiting.connectionId, {
                  connectionId: waiting.connectionId,
                  phase: "open",
                });
              } else state.connections.delete(waiting.connectionId);
            }
            if (!state.disconnected) {
              await sendFailure(state, waiting.beginRequestId, "begin", error).catch(
                () => undefined,
              );
              if (releaseRequestId !== undefined) {
                await send(state, okReply(releaseRequestId)).catch(() => undefined);
              }
            }
          } else {
            const operation = settlement?.replyOperation ?? "rollback";
            if (state.connections.get(waiting.connectionId) === active) {
              state.connections.set(waiting.connectionId, {
                connectionId: waiting.connectionId,
                phase: "open",
              });
            }
            if (settlement?.requestId !== undefined && !state.disconnected) {
              await sendFailure(state, settlement.requestId, operation, error).catch(
                () => undefined,
              );
            }
            if (options.failedSettlementKeepsServing !== true) markUnavailable(error);
          }
        } finally {
          if (state.connections.get(waiting.connectionId) === active) {
            state.connections.set(waiting.connectionId, {
              connectionId: waiting.connectionId,
              phase: "open",
            });
          }
        }
      })
      .catch(markUnavailable);
  };

  const handle = async (state: WorkerSocket, raw: unknown): Promise<void> => {
    const rawRow =
      raw !== null && typeof raw === "object"
        ? (raw as { readonly kind?: unknown; readonly requestId?: unknown })
        : {};
    traceTransport("server", "request", {
      socketId: state.traceSocketId,
      bound: state.bound,
      requestKind: rawRow.kind,
      requestId: rawRow.requestId,
    });
    const request = ownPGliteTransportRequest(raw);
    if (state.requests.has(request.requestId)) throw new TypeError("duplicate PGlite request id");
    state.requests.add(request.requestId);
    if (!state.bound) {
      if (request.kind !== "bind" || !samePGliteWorkerBinding(binding, request.binding)) {
        await sendFailure(state, request.requestId, "bind");
        state.socket.destroy();
        return;
      }
      state.bound = true;
      await send(state, okReply(request.requestId, Object.freeze({ protocolRevision: 1 })));
      return;
    }
    if (request.kind === "bind") throw new TypeError("PGlite transport is already bound");
    if (unavailable !== undefined) {
      await sendFailure(state, request.requestId, request.kind, unavailable);
      return;
    }
    if (request.kind === "connect") {
      const connectionId = `${binding.incarnation}:c${++connectionOrdinal}`;
      state.connections.set(connectionId, { connectionId, phase: "open" });
      await send(state, okReply(request.requestId, Object.freeze({ connectionId })));
      return;
    }
    const connection = state.connections.get(request.connectionId);
    if (connection === undefined) {
      await sendFailure(state, request.requestId, request.kind);
      return;
    }
    if (request.kind === "begin") {
      if (connection.phase !== "open") {
        await sendFailure(state, request.requestId, "begin");
        return;
      }
      begin(state, request, connection);
      return;
    }
    if (request.kind === "release") {
      if (connection.phase === "open") {
        state.connections.delete(connection.connectionId);
        await send(state, okReply(request.requestId));
      } else if (connection.phase === "waiting") {
        connection.cancelled = true;
        connection.releaseRequestId = request.requestId;
      } else if (
        !settleConnection(connection, {
          kind: "rollback",
          requestId: request.requestId,
          replyOperation: "release",
        })
      ) {
        await sendFailure(state, request.requestId, "release");
      }
      return;
    }
    if (request.kind === "commit" || request.kind === "rollback") {
      if (
        request.kind === "commit" &&
        connection.phase === "active" &&
        connection.leaseId === request.leaseId &&
        connection.preview
      ) {
        // The lease stays held until its rollback or release.
        await sendFailure(
          state,
          request.requestId,
          "commit",
          new DatabasePortRefusal("transaction-control"),
        );
        return;
      }
      if (
        connection.phase !== "active" ||
        connection.leaseId !== request.leaseId ||
        !settleConnection(connection, {
          kind: connection.rollbackOnly ? "rollback" : request.kind,
          requestId: request.requestId,
          replyOperation: request.kind,
        })
      ) {
        await sendFailure(state, request.requestId, request.kind);
      }
      return;
    }
    if (request.kind !== "query" && request.kind !== "control") {
      throw new TypeError("unknown PGlite transport request");
    }
    if (connection.phase === "waiting" || connection.phase === "settling") {
      await sendFailure(state, request.requestId, request.kind);
      return;
    }
    if (connection.phase === "active") {
      if (request.leaseId !== connection.leaseId) {
        await sendFailure(state, request.requestId, request.kind);
        return;
      }
      // Reserve in arrival order on this exact lease. The global scheduler still
      // owns the complete transaction; reply backpressure is outside this queue.
      connection.pendingQueries += 1;
      const reply = await connection.queries.run(async () => {
        try {
          if (state.disconnected) return undefined;
          if (
            connection.phase !== "active" ||
            state.connections.get(request.connectionId) !== connection
          ) {
            return failureReply(request.requestId, pgliteWireFailure(request.kind));
          }
          // Before it runs: a statement that fails part way can leave dead rows too.
          if (request.kind === "query" && request.temporary === true) connection.temporary = true;
          const pendingQuery: Promise<PGliteWorkerResult | void> =
            request.kind === "control"
              ? connection.session.control!(request.sql)
              : connection.session.query(
                  request.sql,
                  request.params === undefined ? undefined : [...request.params],
                  queryOptions(request),
                );
          void pendingQuery.catch(() => undefined);
          await Promise.resolve();
          await options.checkpoint?.("query-started", connection.leaseId);
          const result = await pendingQuery;
          return okReply(
            request.requestId,
            result === undefined ? undefined : plainDriverResult(result),
          );
        } catch (error) {
          return state.disconnected
            ? undefined
            : failureReply(request.requestId, pgliteWireFailure(request.kind, error));
        } finally {
          finishQuery(connection);
        }
      });
      if (reply === undefined) return;
      try {
        await send(state, reply);
      } catch (error) {
        if (!(error instanceof DatabasePortRefusal)) throw error;
        // Too large for a frame, and nothing reached the socket. The statement ran, so a caller that
        // catches this cannot commit without having seen its result.
        connection.rollbackOnly = true;
        await sendFailure(state, request.requestId, request.kind, error);
      }
      return;
    }
    if (request.kind === "control" || request.leaseId !== undefined) {
      await sendFailure(state, request.requestId, request.kind);
      return;
    }
    // One statement outside a transaction. The scheduler keeps it from running inside another
    // connection's transaction.
    await scheduler.run(async () => {
      try {
        const result = await database.query(
          request.sql,
          request.params === undefined ? undefined : [...request.params],
          queryOptions(request),
        );
        await send(state, okReply(request.requestId, plainDriverResult(result)));
      } catch (error) {
        await sendFailure(state, request.requestId, "query", error);
      }
    });
  };

  try {
    await workTimedAsync("pglite.worker.open", () => database.waitReady);
    await workTimedAsync("pglite.worker.schema", async () => {
      if (options.bootDdl !== "applied-at-open") await applyPGliteBootDdl(database);
      await database.query("select 1 as ready");
    });
    const onConnection = (socket: Duplex): void => {
      const state: WorkerSocket = {
        socket,
        traceSocketId: ++socketOrdinal,
        decoder: new PGliteTransportFrameDecoder(),
        writer: new PGliteTransportFrameWriter(socket),
        requests: new Set(),
        connections: new Map(),
        bound: false,
        disconnected: false,
      };
      traceTransport("server", "socket-open", { socketId: state.traceSocketId });
      sockets.add(state);
      socket.on("data", (chunk: Buffer) => {
        try {
          for (const frame of state.decoder.push(chunk)) {
            void handle(state, frame).catch((error: unknown) => {
              traceTransport("server", "request-error", {
                socketId: state.traceSocketId,
                bound: state.bound,
                error,
              });
              socket.destroy();
            });
          }
        } catch (error) {
          traceTransport("server", "frame-error", {
            socketId: state.traceSocketId,
            bound: state.bound,
            error,
          });
          socket.destroy();
        }
      });
      socket.once("end", () => {
        traceTransport("server", "socket-end", {
          socketId: state.traceSocketId,
          bound: state.bound,
        });
        try {
          state.decoder.finish();
        } catch (error) {
          traceTransport("server", "incomplete-frame", {
            socketId: state.traceSocketId,
            bound: state.bound,
            error,
          });
        }
        // This persistent protocol cannot receive a later commit after EOF.
        // Retire a half-open channel so close drains and rolls back its lease.
        socket.destroy();
      });
      socket.once("error", (error) => {
        traceTransport("server", "socket-error", {
          socketId: state.traceSocketId,
          bound: state.bound,
          error,
        });
      });
      socket.once("close", () => {
        traceTransport("server", "socket-close", {
          socketId: state.traceSocketId,
          bound: state.bound,
        });
        sockets.delete(state);
        const work = disconnect(state).finally(() => disconnects.delete(work));
        disconnects.add(work);
      });
    };
    published =
      options.publish === undefined
        ? await workTimedAsync("pglite.worker.socket", () =>
            startPublishedUnixSocket({
              socketsDirectory: options.socketsDirectory ?? dirname(options.socketPath),
              socketPath: options.socketPath,
              // Reuse the exact inode-safe publication implementation. The public path is
              // distinct; this private prefix is only a cleanup namespace.
              privatePrefix: "a",
              dependencies: options.socketDependencies ?? {
                fs: nodeControlFileSystem,
                channel: nodeDuplexChannel,
                randomToken: () => binding.token.slice(0, 8),
              },
              onConnection,
            }),
          )
        : await options.publish(onConnection);
  } catch (error) {
    await published?.close().catch(() => undefined);
    await database.close().catch(() => undefined);
    throw error;
  }

  const close = async (): Promise<void> => {
    if (closing !== undefined) return closing;
    closing = (async () => {
      await drainReplies();
      await published!.close();
      await Promise.allSettled([...disconnects]);
      await scheduler.drain();
      await database.close();
    })();
    return closing;
  };

  return Object.freeze({
    socketPath: options.socketPath,
    binding,
    ...(published.publication === undefined ? {} : { socketPublication: published.publication }),
    failed: failed.promise,
    close,
  });
}

interface PendingReply {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

interface RemoteConnection {
  readonly connectionId: string;
  leaseId?: string;
  released: boolean;
}

type PGliteTransportRequestInput<Request = PGliteTransportRequestV1> =
  Request extends PGliteTransportRequestV1 ? Omit<Request, "revision" | "requestId"> : never;

export interface ConnectBorrowedPGliteOptions {
  readonly socketPath: string;
  readonly binding: PGliteWorkerBindingV1;
  /** Defaults to the Node Unix-socket channel. */
  readonly channel?: DuplexChannel;
}

export interface BorrowedPGlite {
  readonly source: PGliteDatabaseSource;
  readonly port: DatabasePort;
  /** Runs host-written SQL only, so it has no parameter byte limit. */
  readonly hostPort: DatabasePort;
  close(): Promise<void>;
}

/** A client of a project's SQLite store, whose one connection the store's Worker holds. */
export interface BorrowedSqliteStore {
  readonly port: DatabasePort;
  /** Runs host-written SQL only, so it has no parameter byte limit. */
  readonly hostPort: DatabasePort;
  close(): Promise<void>;
}

function remoteFailure(failure: PGliteWireFailure): Error {
  if (failure.refusal !== undefined) return new DatabasePortRefusal(failure.refusal);
  return Object.assign(new Error(`PGlite transport ${failure.operation} failed`), {
    ...(failure.sqlstate === undefined ? {} : { code: failure.sqlstate }),
    ...(failure.severity === undefined ? {} : { severity: failure.severity }),
    ...(failure.constraint === undefined ? {} : { constraint: failure.constraint }),
    ...(failure.errcode === undefined ? {} : { errcode: failure.errcode }),
  });
}

function browserContextMode(): "node-async-local" | "explicit-browser" {
  return readValidatedBrowserRuntimeProfile() === undefined
    ? "node-async-local"
    : "explicit-browser";
}

interface FrameClientQuery {
  readonly sql: string;
  readonly params?: readonly unknown[];
  readonly rowMode?: DatabaseRowMode;
  readonly expectation?: DatabaseResultExpectation;
  readonly temporary?: true;
}

/** One bound connection to a frame server, with no opinion on which database serves it. */
async function connectFrameClient(
  options: ConnectBorrowedPGliteOptions,
  /** A refused settlement is an answer from a server that serves on, so the socket stays. */
  settlementFailureKeepsSocket: boolean,
) {
  const binding = ownPGliteWorkerBinding(options.binding);
  const socket = await (options.channel ?? nodeDuplexChannel).connect(options.socketPath);
  const decoder = new PGliteTransportFrameDecoder();
  const writer = new PGliteTransportFrameWriter(socket);
  const pending = new Map<number, PendingReply>();
  const connections = new Map<string, RemoteConnection>();
  const releases = new Set<Promise<unknown>>();
  let nextRequestId = 0;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const failPending = (error: Error): void => {
    if (pending.size > 0) traceTransport("client", "pending-failed", { error });
    for (const pendingReply of pending.values()) pendingReply.reject(error);
    pending.clear();
  };

  socket.on("data", (chunk: Buffer) => {
    try {
      for (const frame of decoder.push(chunk)) {
        const reply = ownPGliteTransportReply(frame);
        traceTransport("client", reply.ok ? "reply-ok" : "reply-failure", {
          requestId: reply.requestId,
        });
        const held = pending.get(reply.requestId);
        if (held === undefined) throw new TypeError("unexpected PGlite transport reply");
        pending.delete(reply.requestId);
        if (reply.ok) held.resolve(reply.value);
        else held.reject(remoteFailure(reply.failure));
      }
    } catch (error) {
      traceTransport("client", "frame-error", { error });
      failPending(error instanceof Error ? error : new Error("PGlite transport protocol failed"));
      socket.destroy();
    }
  });
  socket.once("end", () => {
    traceTransport("client", "socket-end");
    try {
      decoder.finish();
    } catch (error) {
      failPending(error instanceof Error ? error : new Error("PGlite transport frame failed"));
    }
  });
  socket.once("error", (error) => {
    traceTransport("client", "socket-error", { error });
    failPending(error);
  });
  socket.once("close", () => {
    traceTransport("client", "socket-close");
    closed = true;
    writer.close();
    failPending(new Error("PGlite transport disconnected"));
  });

  const request = async (value: PGliteTransportRequestInput): Promise<unknown> => {
    if (closed || socket.destroyed) throw new Error("PGlite transport is closed");
    nextRequestId += 1;
    if (!Number.isSafeInteger(nextRequestId))
      throw new Error("PGlite transport request ids exhausted");
    const requestId = nextRequestId;
    traceTransport("client", "request", { requestKind: value.kind, requestId });
    const reply = new Promise<unknown>((resolve, reject) =>
      pending.set(requestId, { resolve, reject }),
    );
    // A socket error fails the pending reply too, possibly before this write's own rejection returns here.
    void reply.catch(() => undefined);
    try {
      await writer.send({ revision: 1, requestId, ...value });
    } catch (error) {
      pending.delete(requestId);
      // Too large for a frame, and nothing reached the socket.
      if (!(error instanceof DatabasePortRefusal)) socket.destroy();
      throw error;
    }
    return reply;
  };

  try {
    const handshake = await request({ kind: "bind", binding });
    if (
      typeof handshake !== "object" ||
      handshake === null ||
      (handshake as { protocolRevision?: unknown }).protocolRevision !== 1
    )
      throw new TypeError("PGlite transport handshake reply is invalid");
  } catch (error) {
    socket.destroy();
    throw error;
  }

  const openConnection = async (): Promise<RemoteConnection> => {
    const value = await request({ kind: "connect" });
    const connectionId =
      typeof value === "object" && value !== null
        ? (value as { connectionId?: unknown }).connectionId
        : undefined;
    if (typeof connectionId !== "string" || connectionId.length === 0) {
      throw new TypeError("PGlite transport connection reply is invalid");
    }
    const connection = { connectionId, released: false };
    connections.set(connectionId, connection);
    return connection;
  };

  const beginConnection = async (
    connection: RemoteConnection,
    begin: PGliteWorkerBeginOptions | undefined,
  ): Promise<void> => {
    const value = await request({
      kind: "begin",
      connectionId: connection.connectionId,
      ...begin,
    });
    const leaseId =
      typeof value === "object" && value !== null
        ? (value as { leaseId?: unknown }).leaseId
        : undefined;
    if (typeof leaseId !== "string" || leaseId.length === 0) {
      throw new TypeError("PGlite transport lease reply is invalid");
    }
    connection.leaseId = leaseId;
  };

  /** Answers what the server sent: each kind of source checks the shape its port needs. */
  const queryConnection = async (
    connection: RemoteConnection,
    query: FrameClientQuery,
  ): Promise<unknown> => {
    if (connection.released) throw new Error("PGlite transport connection is released");
    const { sql, params, rowMode, expectation, temporary } = query;
    return request({
      kind: "query",
      connectionId: connection.connectionId,
      ...(connection.leaseId === undefined ? {} : { leaseId: connection.leaseId }),
      sql,
      ...(params === undefined ? {} : { params }),
      // Objects and rows are each database's default, so only the other adds a field to the frame.
      ...(rowMode === "array" ? { rowMode } : {}),
      ...(expectation === "affected-rows" ? { expectation } : {}),
      ...(temporary === undefined ? {} : { temporary }),
    });
  };

  const controlConnection = async (connection: RemoteConnection, sql: string): Promise<void> => {
    if (connection.leaseId === undefined) throw new Error("PGlite transport lease is absent");
    await request({
      kind: "control",
      connectionId: connection.connectionId,
      leaseId: connection.leaseId,
      sql,
    });
  };

  const settleConnection = async (
    connection: RemoteConnection,
    kind: "commit" | "rollback",
  ): Promise<void> => {
    if (connection.leaseId === undefined) throw new Error("PGlite transport lease is absent");
    const leaseId = connection.leaseId;
    try {
      await request({ kind, connectionId: connection.connectionId, leaseId });
    } catch (error) {
      if (!settlementFailureKeepsSocket && !(error instanceof DatabasePortRefusal)) {
        socket.destroy();
      }
      throw error;
    } finally {
      connection.leaseId = undefined;
    }
  };

  const releaseConnection = (connection: RemoteConnection): Promise<void> => {
    if (connection.released) return Promise.resolve();
    connection.released = true;
    connection.leaseId = undefined;
    if (closed || socket.destroyed) {
      connections.delete(connection.connectionId);
      return Promise.resolve();
    }
    const release = request({ kind: "release", connectionId: connection.connectionId })
      .then(() => undefined)
      .finally(() => {
        connections.delete(connection.connectionId);
        releases.delete(release);
      });
    releases.add(release);
    return release;
  };

  /**
   * Connections whose last lease the server answered settled: the server holds them `open`, so the
   * next lease begins on one without a `connect` frame, and no `release` frame follows each lease.
   */
  const idle: RemoteConnection[] = [];

  /**
   * Commits when `callback` returns and rolls back when it throws. The callback gets a handle of its
   * own over the connection, released when the lease ends, so a query through it after that refuses
   * even once a later lease runs on the same connection.
   */
  const leased = async <T>(
    begin: PGliteWorkerBeginOptions | undefined,
    callback: (connection: RemoteConnection) => Promise<T>,
  ): Promise<T> => {
    const connection = idle.pop() ?? (await openConnection());
    const lease: RemoteConnection = { connectionId: connection.connectionId, released: false };
    let began = false;
    let settled = false;
    try {
      await beginConnection(lease, begin);
      began = true;
      let callbackReturned = false;
      let callbackValue!: T;
      let callbackError: unknown;
      try {
        callbackValue = await callback(lease);
        callbackReturned = true;
      } catch (error) {
        callbackError = error;
      }
      if (!callbackReturned) {
        try {
          await settleConnection(lease, "rollback");
          settled = true;
        } catch (error) {
          // The lease went with the socket. What the callback saw says why, as a Worker's fatal does.
          if (!closed && !socket.destroyed) throw error;
        }
        throw callbackError;
      }
      await settleConnection(lease, "commit");
      settled = true;
      return callbackValue;
    } finally {
      if (began && lease.leaseId !== undefined) {
        await settleConnection(lease, "rollback").catch(() => undefined);
      }
      lease.released = true;
      if (settled && !connection.released && !closed && !socket.destroyed) {
        idle.push(connection);
      } else {
        // Any other end may leave the server's connection in another phase, so it goes. A failure
        // here is dropped, so no caller needs the reply; `close` awaits the releases in flight.
        void releaseConnection(connection).catch(() => undefined);
      }
    }
  };

  /** Opened by the first read statement; it holds no lease, so concurrent reads can share it. */
  let readConnection: Promise<RemoteConnection> | undefined;

  /** One statement outside a transaction: a single `query` frame after the first `connect`. */
  const statement = async (query: FrameClientQuery): Promise<unknown> => {
    const opening = (readConnection ??= openConnection());
    let connection: RemoteConnection;
    try {
      connection = await opening;
    } catch (error) {
      if (readConnection === opening) readConnection = undefined;
      throw error;
    }
    return queryConnection(connection, query);
  };

  const close = async (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      idle.length = 0;
      const requested = [...connections.values()].map((connection) =>
        releaseConnection(connection).catch(() => undefined),
      );
      await Promise.allSettled(requested);
      await Promise.allSettled([...releases]);
      writer.close();
      if (!socket.destroyed) socket.destroy();
      await socketClosed(socket);
    })();
    return closePromise;
  };

  return { queryConnection, controlConnection, leased, statement, close };
}

/** PGlite's queries answer an affected count on every statement. */
function pgliteQueryResult(value: unknown): {
  rows: Array<Record<string, unknown>>;
  affectedRows: number;
} {
  if (
    typeof value !== "object" ||
    value === null ||
    !Array.isArray((value as { rows?: unknown }).rows) ||
    !Number.isSafeInteger((value as { affectedRows?: unknown }).affectedRows)
  ) {
    throw new TypeError("PGlite transport query reply is invalid");
  }
  return value as { rows: Array<Record<string, unknown>>; affectedRows: number };
}

export async function connectBorrowedPGlite(
  options: ConnectBorrowedPGliteOptions,
): Promise<BorrowedPGlite> {
  const contextMode = browserContextMode();
  const client = await connectFrameClient(options, false);
  const source: PGliteDatabaseSource = {
    transaction: (callback, transactionOptions) =>
      client.leased(transactionOptions?.preview ? { mode: "preview" } : undefined, (connection) =>
        callback({
          query: async (sql, params, queryOptions) =>
            pgliteQueryResult(
              await client.queryConnection(connection, {
                sql,
                ...(params === undefined ? {} : { params }),
                ...(queryOptions === undefined ? {} : { rowMode: queryOptions.rowMode }),
              }),
            ) as never,
          // The server vacuums the catalogs after a preview lease that ran one.
          temporary: (sql) => client.queryConnection(connection, { sql, temporary: true }),
        }),
      ),
    query: async (sql, params, queryOptions) =>
      pgliteQueryResult(
        await client.statement({
          sql,
          ...(params === undefined ? {} : { params }),
          ...(queryOptions === undefined ? {} : { rowMode: queryOptions.rowMode }),
        }),
      ) as never,
  };
  return Object.freeze({
    source,
    port: createPGliteDatabasePort(source, { contextMode }),
    hostPort: createPGliteDatabasePort(source, {
      contextMode,
      hostWritten: true,
    }),
    close: client.close,
  });
}

/** Thrown out of a preview lease's callback so that the lease rolls back. */
const PREVIEW_ROLLBACK = new Error("preview lease rolled back");

/**
 * The same frames over a SQLite source: its core runs behind the frame server, so a statement crosses
 * unchanged. No bigint stringifying and no row reshaping, which are PGlite's (`createPGliteDatabasePort`).
 */
export async function connectBorrowedSqliteStore(
  options: ConnectBorrowedPGliteOptions,
): Promise<BorrowedSqliteStore> {
  const contextMode = browserContextMode();
  const client = await connectFrameClient(options, true);
  const sessionOver = (
    connection: Parameters<Parameters<typeof client.leased>[1]>[0],
  ): SerializedDatabaseSession => ({
    run: async (sql, params, rowMode, expectation) =>
      (await client.queryConnection(connection, { sql, params, rowMode, expectation })) as never,
    control: (sql) => client.controlConnection(connection, sql),
  });
  const source: SerializedDatabaseSource = {
    provider: "sqlite",
    serialized: createWorkQueue(),
    run: async (sql, params, rowMode, expectation) =>
      (await client.statement({ sql, params, rowMode, expectation })) as never,
    transaction: (callback, transactionOptions) =>
      client.leased(
        {
          mode: "write",
          ...(transactionOptions?.foreignKeys === undefined
            ? {}
            : { foreignKeys: transactionOptions.foreignKeys }),
        },
        (connection) => callback(sessionOver(connection)),
      ),
    snapshot: (body) =>
      client.leased({ mode: "snapshot" }, (connection) => body(sessionOver(connection))),
    // The Worker's core turns it read-only on this `control` statement, and always rolls it back.
    preview: async (body) => {
      try {
        await client.leased({ mode: "preview" }, async (connection) => {
          await body({
            ...sessionOver(connection),
            readOnly: () => client.controlConnection(connection, "PRAGMA query_only=ON"),
          });
          throw PREVIEW_ROLLBACK;
        });
      } catch (error) {
        if (error !== PREVIEW_ROLLBACK) throw error;
      }
    },
  };
  return Object.freeze({
    port: createSerializedDatabasePort(source, { contextMode }),
    hostPort: createSerializedDatabasePort(source, { contextMode, hostWritten: true }),
    close: client.close,
  });
}
