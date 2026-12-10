/**
 * `GET /__karst/project/resources` (`docs/specs/helm.md#browser-routes`): the Node runtime's resource
 * sample for Helm's footer and Resources tab, assembled on the main thread.
 *
 * One sampler per service. It starts at the first read and stops {@link PROJECT_RESOURCES_IDLE_MS}
 * after the last, dropping every baseline, so nothing runs and nothing is read while no page reads
 * the route; the edit path never meets it. Reads within a second share one sample.
 *
 * A sample holds the machine (Dyad's collector, `system-resource-usage.ts`), the service process
 * (`process.cpuUsage()`, its RSS), the service's Worker threads (authoring in `worker` mode, Pi
 * while it runs: event-loop utilization and used heap, read from this thread), and the processes
 * authoring started, through the boundary's `resources` request, one at a time: a sample taken
 * while an earlier request is still unanswered waits on that one, across a stop and a new start.
 * A CPU share needs two readings of one process, each stamped where it was read on the clock every
 * thread shares (`readingClock`): its first sample shows `measuring`. A process whose answer is late or failed shows
 * `not-reported` with why, never zero and never its older figure.
 */
import type { Worker } from "node:worker_threads";
import type {
  Figure,
  NodeResourceProcessV1,
  NodeResourceSampleV1,
} from "@karst/helm/project-resources-protocol";

import {
  PROCESS_RESOURCES_ANSWER_MS,
  readingClock,
  type ProcessCountersV1,
  type ProcessReadingRowV1,
  type ProcessReadingV1,
} from "./process-readings.js";
import {
  createSystemResourceCollector,
  type SystemResourceUsage,
} from "./system-resource-usage.js";

export { PROJECT_RESOURCES_PATH } from "@karst/helm/project-resources-protocol";

/** The sampler stops this long after the last read: Helm reads every 2 s while it shows. */
export const PROJECT_RESOURCES_IDLE_MS = 6_000;
/** Reads this close together share one sample. */
const SHARED_SAMPLE_MS = 1_000;
/** Authoring's answer waits up to 1 s on each of its processes; this bounds the whole crossing. */
const AUTHORING_ANSWER_MS = PROCESS_RESOURCES_ANSWER_MS + 500;

/** What the sampler reads of a Worker, from this thread. */
export type ResourceThreadV1 = Pick<Worker, "performance" | "getHeapStatistics">;

export interface ProjectResourcesSourcesV1 {
  /** The boundary's `resources` request. */
  readonly processes: () => Promise<readonly ProcessReadingRowV1[]>;
  /** The authoring Worker, in `worker` boundary mode. */
  readonly authoringThread?: () => ResourceThreadV1 | undefined;
  /** Pi's Worker, while it runs. */
  readonly piThread: () => ResourceThreadV1 | undefined;
}

export interface ProjectResourcesDependenciesV1 {
  readonly wallNow: () => number;
  /** How old the last sample is. */
  readonly monotonicNow: () => number;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  /** A fresh machine collector for each start. */
  readonly machine: () => () => Promise<SystemResourceUsage>;
  /** The service process's own counters, stamped on {@link readingClock}. */
  readonly service: () => ProcessCountersV1 & { readonly readAt: number };
}

const NODE_DEPENDENCIES: ProjectResourcesDependenciesV1 = Object.freeze({
  wallNow: Date.now,
  monotonicNow: readingClock,
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms).unref(),
  clearTimeout: (timer: unknown) => clearTimeout(timer as NodeJS.Timeout),
  machine: () => createSystemResourceCollector(),
  service: () => {
    const cpu = process.cpuUsage();
    return {
      cpuMicros: cpu.user + cpu.system,
      rssBytes: process.memoryUsage.rss(),
      readAt: readingClock(),
    };
  },
});

/** The route's view of the sampler. */
export interface ProjectResourcesRouteV1 {
  read(): Promise<NodeResourceSampleV1>;
}

export interface ProjectResourcesSamplerV1 extends ProjectResourcesRouteV1 {
  /** A read arrived within the last {@link PROJECT_RESOURCES_IDLE_MS}. */
  running(): boolean;
}

/** What one start of the sampler holds; a stop drops it whole. */
interface Running {
  readonly collect: () => Promise<SystemResourceUsage>;
  /** Each process's last counters and when they were read (`readingClock` ms). */
  readonly cpu: Map<string, { readonly micros: number; readonly at: number }>;
  readonly loops: WeakMap<
    ResourceThreadV1,
    ReturnType<Worker["performance"]["eventLoopUtilization"]>
  >;
  /** The processes authoring last named, kept to show why a later sample lacks them. */
  known: readonly Pick<ProcessReadingRowV1, "key" | "label">[];
  idle: unknown;
  pending?: Promise<NodeResourceSampleV1>;
  last?: { readonly sample: NodeResourceSampleV1; readonly at: number };
}

/** A bounded answer, or why there is none. */
type Bounded<T> = { readonly value: T } | { readonly detail: string };

export function createProjectResourcesSampler(
  sources: ProjectResourcesSourcesV1,
  dependencies: ProjectResourcesDependenciesV1 = NODE_DEPENDENCIES,
): ProjectResourcesSamplerV1 {
  let running: Running | undefined;
  /** The boundary's `resources` request in flight, reused until it settles, whatever starts or stops. */
  let processes: Promise<readonly ProcessReadingRowV1[]> | undefined;

  const bounded = <T>(work: Promise<T>, ms: number, what: string): Promise<Bounded<T>> => {
    let timer: unknown;
    return Promise.race([
      work.then(
        (value) => ({ value }),
        (error: unknown) => ({
          detail: `${what} did not answer: ${error instanceof Error ? error.message : String(error)}`,
        }),
      ),
      new Promise<Bounded<T>>((resolve) => {
        timer = dependencies.setTimeout(
          () => resolve({ detail: `${what} did not answer within ${String(ms)} ms` }),
          ms,
        );
      }),
    ]).finally(() => dependencies.clearTimeout(timer));
  };

  /**
   * A process's CPU share between its last reading and this one, read at `readAt`; `measuring`
   * without a last reading.
   */
  const cpuShare = (
    state: Running,
    key: string,
    micros: number,
    readAt: number,
    at: number,
  ): Figure<number> => {
    const previous = state.cpu.get(key);
    state.cpu.set(key, { micros, at: readAt });
    const elapsed = previous === undefined ? 0 : readAt - previous.at;
    if (previous === undefined || elapsed <= 0 || micros < previous.micros)
      return { missing: "measuring" };
    return { value: ((micros - previous.micros) / 1000 / elapsed) * 100, at };
  };

  const processesRequest = (): Promise<readonly ProcessReadingRowV1[]> => {
    if (processes === undefined) {
      const request = sources.processes();
      processes = request;
      const settle = (): void => {
        if (processes === request) processes = undefined;
      };
      request.then(settle, settle);
    }
    return processes;
  };

  const threadRow = async (
    state: Running,
    key: string,
    label: string,
    worker: ResourceThreadV1 | undefined,
    at: number,
  ): Promise<NodeResourceProcessV1 | undefined> => {
    if (worker === undefined) return undefined;
    const loop = worker.performance.eventLoopUtilization();
    const previous = state.loops.get(worker);
    state.loops.set(worker, loop);
    const heap = await bounded(worker.getHeapStatistics(), PROCESS_RESOURCES_ANSWER_MS, label);
    return {
      key,
      kind: "thread",
      label,
      memoryBytes:
        "value" in heap
          ? { value: heap.value.used_heap_size, at }
          : { missing: "not-reported", detail: heap.detail },
      busyPercent:
        previous === undefined
          ? { missing: "measuring" }
          : {
              value: worker.performance.eventLoopUtilization(loop, previous).utilization * 100,
              at,
            },
    };
  };

  const processRow = (
    state: Running,
    row: Pick<ProcessReadingRowV1, "key" | "label">,
    reading: ProcessReadingV1,
    at: number,
  ): NodeResourceProcessV1 => {
    if ("missing" in reading)
      return {
        key: row.key,
        kind: "process",
        label: row.label,
        memoryBytes: reading,
        cpuPercentOfCore: reading,
      };
    return {
      key: row.key,
      kind: "process",
      label: row.label,
      memoryBytes: { value: reading.rssBytes, at },
      cpuPercentOfCore: cpuShare(state, row.key, reading.cpuMicros, reading.readAt, at),
    };
  };

  const sample = async (state: Running): Promise<NodeResourceSampleV1> => {
    const at = dependencies.wallNow();
    const service = dependencies.service();
    const [usage, answer, authoring, pi] = await Promise.all([
      state.collect(),
      bounded(processesRequest(), AUTHORING_ANSWER_MS, "authoring"),
      threadRow(state, "authoring", "Authoring", sources.authoringThread?.(), at),
      threadRow(state, "pi", "Pi", sources.piThread(), at),
    ]);
    let children: NodeResourceProcessV1[];
    if ("value" in answer) {
      state.known = answer.value.map(({ key, label }) => ({ key, label }));
      // A process that is gone keeps no baseline, so a later one never takes its interval.
      for (const key of state.cpu.keys())
        if (key !== "service" && !state.known.some((row) => row.key === key)) state.cpu.delete(key);
      children = answer.value.map((row) => processRow(state, row, row.reading, at));
    } else {
      const reading = { missing: "not-reported" as const, detail: answer.detail };
      children = state.known.map((row) => processRow(state, row, reading, at));
    }
    return {
      at,
      runtime: "node",
      machine: {
        logicalCores: Math.max(1, usage.cpu.logicalCores),
        cpuPercent:
          usage.cpu.usedPercent === null
            ? { missing: "measuring" }
            : { value: usage.cpu.usedPercent, at },
        memory: {
          value: {
            usedBytes: usage.memory.usedBytes,
            totalBytes: usage.memory.totalBytes,
            source: usage.memory.source,
          },
          at,
        },
      },
      processes: [
        processRow(state, { key: "service", label: "Service" }, service, at),
        ...(authoring === undefined ? [] : [authoring]),
        ...(pi === undefined ? [] : [pi]),
        ...children,
      ],
    };
  };

  const stop = (): void => {
    running = undefined;
  };

  return Object.freeze({
    running: () => running !== undefined,
    read(): Promise<NodeResourceSampleV1> {
      const state: Running = (running ??= {
        collect: dependencies.machine(),
        cpu: new Map(),
        loops: new WeakMap(),
        known: [],
        idle: undefined,
      } satisfies Running);
      dependencies.clearTimeout(state.idle);
      state.idle = dependencies.setTimeout(stop, PROJECT_RESOURCES_IDLE_MS);
      if (state.pending !== undefined) return state.pending;
      const now = dependencies.monotonicNow();
      if (state.last !== undefined && now - state.last.at < SHARED_SAMPLE_MS)
        return Promise.resolve(state.last.sample);
      const pending = sample(state);
      state.pending = pending;
      void pending.then(
        (value) => {
          state.last = { sample: value, at: now };
        },
        () => undefined,
      );
      return pending.finally(() => {
        if (state.pending === pending) state.pending = undefined;
      });
    },
  });
}

const NO_STORE = { "cache-control": "private, no-store" } as const;

/** Past the gate (with auth enabled, an author); the caller holds a registered client. */
export async function handleProjectResources(
  request: Request,
  url: URL,
  resources: ProjectResourcesRouteV1,
): Promise<Response> {
  if (request.method !== "GET")
    return new Response("project-method-refused", { status: 405, headers: NO_STORE });
  if (url.search !== "")
    return new Response("project-resources-invalid", { status: 400, headers: NO_STORE });
  return Response.json(await resources.read(), { headers: NO_STORE });
}
