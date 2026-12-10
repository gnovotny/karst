// The Node runtime's resource sampler behind `GET /__karst/project/resources`: what each row reads,
// how two readings become a CPU share, what a late or failed answer shows, and that the sampler
// keeps nothing running once no page reads it.
import type { EventLoopUtilization } from "node:perf_hooks";
import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import { askHostResources, HostPreviewReplies } from "../src/local-process-lifecycle.js";
import type { ProcessReadingRowV1 } from "../src/process-readings.js";
import {
  checkerResources,
  procStatCpuMicros,
  procStatusRssBytes,
} from "../src/process-resources.js";
import {
  createProjectResourcesSampler,
  PROJECT_RESOURCES_IDLE_MS,
  type ProjectResourcesDependenciesV1,
  type ResourceThreadV1,
} from "../src/project-resources.js";
import type { SystemResourceUsage } from "../src/system-resource-usage.js";

/** A clock whose timers run only when the test advances it. */
function fakeClock() {
  let now = 1_000_000;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 0;
  return {
    now: () => now,
    pending: () => timers.size,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
    },
    setTimeout: (run: () => void, ms: number) => {
      const id = ++next;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id: unknown) => void timers.delete(id as number),
  };
}

function machine(usedPercent: number | null): SystemResourceUsage {
  return {
    sampledAt: 0,
    platform: "linux",
    cpu: { logicalCores: 4, usedPercent },
    memory: {
      totalBytes: 16e9,
      usedBytes: 6e9,
      committedBytes: null,
      commitLimitBytes: null,
      compressedBytes: null,
      swapUsedBytes: null,
      source: "linux",
    },
  };
}

/** A Worker as the sampler reads it: a cumulative event-loop reading and a heap figure. */
function thread(heap: number) {
  let active = 0;
  let idle = 0;
  const reading = (): EventLoopUtilization => ({
    active,
    idle,
    utilization: active / (active + idle || 1),
  });
  const worker: ResourceThreadV1 = {
    performance: {
      eventLoopUtilization: ((current?: EventLoopUtilization, previous?: EventLoopUtilization) =>
        current === undefined
          ? reading()
          : {
              active: current.active - previous!.active,
              idle: current.idle - previous!.idle,
              utilization:
                (current.active - previous!.active) /
                (current.active - previous!.active + current.idle - previous!.idle),
            }) as ResourceThreadV1["performance"]["eventLoopUtilization"],
    },
    getHeapStatistics: async () => ({ used_heap_size: heap }) as never,
  };
  return {
    worker,
    run(activeMs: number, idleMs: number) {
      active += activeMs;
      idle += idleMs;
    },
  };
}

function setup(
  options: { readonly processes?: () => Promise<readonly ProcessReadingRowV1[]> } = {},
) {
  const clock = fakeClock();
  let serviceMicros = 5_000_000;
  let childMicros = 1_000_000;
  let cpu: number | null = null;
  const collectors: number[] = [];
  const authoring = thread(400e6);
  const processes = vi.fn(
    options.processes ??
      (async (): Promise<readonly ProcessReadingRowV1[]> => [
        {
          key: "app-server-1",
          label: "App server",
          reading: { cpuMicros: childMicros, rssBytes: 120e6, readAt: clock.now() },
        },
        {
          key: "checker-1",
          label: "Type checker (tsrs LSP)",
          reading: { missing: "not-reported", detail: "read on Linux only" },
        },
      ]),
  );
  const dependencies: ProjectResourcesDependenciesV1 = {
    wallNow: clock.now,
    monotonicNow: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    machine: () => {
      collectors.push(clock.now());
      return async () => machine(cpu);
    },
    service: () => ({ cpuMicros: serviceMicros, rssBytes: 300e6, readAt: clock.now() }),
  };
  const sampler = createProjectResourcesSampler(
    { processes, authoringThread: () => authoring.worker, piThread: () => undefined },
    dependencies,
  );
  return {
    clock,
    sampler,
    processes,
    collectors,
    authoring,
    /** CPU time spent by the service and the child from now. */
    spend(serviceMs: number, childMs: number, machinePercent: number) {
      serviceMicros += serviceMs * 1000;
      childMicros += childMs * 1000;
      cpu = machinePercent;
    },
  };
}

const row = (sample: { processes: readonly { key: string }[] }, key: string) =>
  sample.processes.find((entry) => entry.key === key);

describe("the Node resource sampler", () => {
  it("first reads memory now and CPU as measuring; never a zero for a share it has no interval for", async () => {
    const { sampler } = setup();
    const sample = await sampler.read();
    expect(sample).toMatchObject({
      at: 1_000_000,
      runtime: "node",
      machine: {
        logicalCores: 4,
        cpuPercent: { missing: "measuring" },
        memory: { value: { usedBytes: 6e9, totalBytes: 16e9, source: "linux" }, at: 1_000_000 },
      },
    });
    expect(sample.processes).toEqual([
      {
        key: "service",
        kind: "process",
        label: "Service",
        memoryBytes: { value: 300e6, at: 1_000_000 },
        cpuPercentOfCore: { missing: "measuring" },
      },
      {
        key: "authoring",
        kind: "thread",
        label: "Authoring",
        memoryBytes: { value: 400e6, at: 1_000_000 },
        busyPercent: { missing: "measuring" },
      },
      {
        key: "app-server-1",
        kind: "process",
        label: "App server",
        memoryBytes: { value: 120e6, at: 1_000_000 },
        cpuPercentOfCore: { missing: "measuring" },
      },
      {
        key: "checker-1",
        kind: "process",
        label: "Type checker (tsrs LSP)",
        memoryBytes: { missing: "not-reported", detail: "read on Linux only" },
        cpuPercentOfCore: { missing: "not-reported", detail: "read on Linux only" },
      },
    ]);
  });

  it("turns two readings into a share of one core, and the thread's event loop into busy percent", async () => {
    const { sampler, clock, spend, authoring } = setup();
    await sampler.read();
    clock.advance(2_000);
    spend(500, 1_600, 37.5);
    authoring.run(500, 1_500);
    const sample = await sampler.read();
    expect(sample.machine.cpuPercent).toEqual({ value: 37.5, at: 1_002_000 });
    expect(row(sample, "service")).toMatchObject({ cpuPercentOfCore: { value: 25 } });
    expect(row(sample, "app-server-1")).toMatchObject({ cpuPercentOfCore: { value: 80 } });
    expect(row(sample, "authoring")).toMatchObject({ busyPercent: { value: 25 } });
  });

  it("times each reading when it was read, so a late authoring answer does not stretch the service's interval", async () => {
    let release: (() => void) | undefined;
    const { sampler, clock, spend } = setup({
      processes: () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    });
    // The service is read at once; authoring answers 1.4 s later, inside its bound.
    const first = sampler.read();
    clock.advance(1_400);
    release!();
    await first;
    // 3.5 s after the service's first reading it has spent 1.75 s: half a core.
    clock.advance(2_100);
    spend(1_750, 0, 10);
    const second = sampler.read();
    release!();
    expect(row(await second, "service")).toMatchObject({ cpuPercentOfCore: { value: 50 } });
  });

  it("times each child by its own reading, not by when authoring's whole answer arrived", async () => {
    // First sample: the checker is read 5 ms in, the host answers 950 ms in. Second: both within
    // 10 ms. Stamped with the answer's arrival, the checker's interval would shrink to 1.06 s.
    let micros = 0;
    let hostAt = 950;
    let release: (() => void) | undefined;
    const { sampler, clock } = setup({
      processes: () => {
        const start = clock.now();
        const rows = (): ProcessReadingRowV1[] => [
          {
            key: "app-server-1",
            label: "App server",
            reading: { cpuMicros: micros, rssBytes: 1, readAt: start + hostAt },
          },
          {
            key: "checker-1",
            label: "Type checker (tsrs LSP)",
            reading: { cpuMicros: micros, rssBytes: 1, readAt: start + 5 },
          },
        ];
        return new Promise((resolve) => {
          release = () => resolve(rows());
        });
      },
    });
    const first = sampler.read();
    clock.advance(950);
    release!();
    await first;
    // The second sample starts 2 s after the first; each process has spent 1 s since its reading.
    clock.advance(1_050);
    micros = 1_000_000;
    hostAt = 10;
    const second = sampler.read();
    clock.advance(10);
    release!();
    const sample = await second;
    // Checker: 1 s over 2 s. Host: 1 s over 1.06 s.
    expect(row(sample, "checker-1")).toMatchObject({ cpuPercentOfCore: { value: 50 } });
    expect(row(sample, "app-server-1")).toMatchObject({
      cpuPercentOfCore: { value: (1_000 / 1_060) * 100 },
    });
  });

  it("sends authoring one request at a time: a sample taken while one is unanswered waits on it", async () => {
    let release: (() => void) | undefined;
    const { sampler, clock, processes } = setup({
      processes: () =>
        new Promise((resolve) => {
          release = () =>
            resolve([
              {
                key: "app-server-1",
                label: "App server",
                reading: { cpuMicros: 1, rssBytes: 2, readAt: 1 },
              },
            ]);
        }),
    });
    const late = sampler.read();
    clock.advance(1_500);
    expect((await late).processes.map((entry) => entry.key)).toEqual(["service", "authoring"]);
    clock.advance(1_000);
    const next = sampler.read();
    expect(processes).toHaveBeenCalledTimes(1);
    release!();
    expect(row(await next, "app-server-1")).toMatchObject({ memoryBytes: { value: 2 } });
    // Settled, the next sample asks again.
    clock.advance(1_000);
    const again = sampler.read();
    expect(processes).toHaveBeenCalledTimes(2);
    release!();
    await again;
  });

  it("shares one sample among the reads of one second", async () => {
    const { sampler, clock, processes } = setup();
    const [first, second] = await Promise.all([sampler.read(), sampler.read()]);
    expect(second).toBe(first);
    clock.advance(999);
    expect(await sampler.read()).toBe(first);
    clock.advance(1);
    expect(await sampler.read()).not.toBe(first);
    expect(processes).toHaveBeenCalledTimes(2);
  });

  it("keeps the processes it last heard of, not reported, when authoring does not answer in time", async () => {
    let answer: (() => Promise<readonly ProcessReadingRowV1[]>) | undefined;
    let stop: ((error: Error) => void) | undefined;
    const { sampler, clock, processes } = setup({
      processes: async () =>
        answer === undefined
          ? [
              {
                key: "app-server-1",
                label: "App server",
                reading: { cpuMicros: 1, rssBytes: 2, readAt: 1 },
              },
            ]
          : answer(),
    });
    await sampler.read();
    clock.advance(2_000);
    answer = () =>
      new Promise((_resolve, reject) => {
        stop = reject;
      });
    const late = sampler.read();
    clock.advance(1_500);
    expect(row(await late, "app-server-1")).toEqual({
      key: "app-server-1",
      kind: "process",
      label: "App server",
      memoryBytes: { missing: "not-reported", detail: "authoring did not answer within 1500 ms" },
      cpuPercentOfCore: {
        missing: "not-reported",
        detail: "authoring did not answer within 1500 ms",
      },
    });
    // The next sample waits on the same unanswered request, which then fails.
    clock.advance(1_000);
    const failed = sampler.read();
    stop!(new Error("KST_AUTHORING_STOPPED: authoring stopped"));
    expect(processes).toHaveBeenCalledTimes(2);
    expect(row(await failed, "app-server-1")).toMatchObject({
      memoryBytes: {
        missing: "not-reported",
        detail: "authoring did not answer: KST_AUTHORING_STOPPED: authoring stopped",
      },
    });
  });

  it("keeps an unanswered request across a stop, so a new start sends no second one", async () => {
    let release: (() => void) | undefined;
    const { sampler, clock, processes } = setup({
      processes: () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    });
    const late = sampler.read();
    clock.advance(1_500);
    await late;
    clock.advance(PROJECT_RESOURCES_IDLE_MS);
    expect(sampler.running()).toBe(false);
    const restarted = sampler.read();
    expect(processes).toHaveBeenCalledTimes(1);
    release!();
    await restarted;
    clock.advance(1_000);
    const next = sampler.read();
    expect(processes).toHaveBeenCalledTimes(2);
    release!();
    await next;
  });

  it("runs only while read: 6 s after the last read nothing is held, and the next read measures afresh", async () => {
    const { sampler, clock, collectors, spend } = setup();
    expect(sampler.running()).toBe(false);
    await sampler.read();
    expect(sampler.running()).toBe(true);
    clock.advance(PROJECT_RESOURCES_IDLE_MS - 1);
    spend(100, 100, 50);
    await sampler.read();
    clock.advance(PROJECT_RESOURCES_IDLE_MS - 1);
    expect(sampler.running()).toBe(true);
    clock.advance(1);
    expect(sampler.running()).toBe(false);
    expect(clock.pending()).toBe(0);
    // A new start: new machine baseline, and no share across the stopped interval.
    const fresh = await sampler.read();
    expect(collectors).toHaveLength(2);
    expect(row(fresh, "service")).toMatchObject({ cpuPercentOfCore: { missing: "measuring" } });
  });
});

describe("authoring's checker reading", () => {
  const server = { launch: 3, processId: 4242, label: "tsrs LSP" };
  const read = (reader: (processId: number) => Promise<{ cpuMicros: number; rssBytes: number }>) =>
    checkerResources({ platform: "linux", servers: () => [server], read: reader, timeoutMs: 20 });

  it("keys each checker by its launch and reads it on Linux only", async () => {
    expect(await read(async () => ({ cpuMicros: 5, rssBytes: 6 }))).toEqual([
      {
        key: "checker-3",
        label: "Type checker (tsrs LSP)",
        reading: { cpuMicros: 5, rssBytes: 6, readAt: expect.any(Number) },
      },
    ]);
    expect(await checkerResources({ platform: "darwin", servers: () => [server] })).toEqual([
      {
        key: "checker-3",
        label: "Type checker (tsrs LSP)",
        reading: { missing: "not-reported", detail: "read on Linux only" },
      },
    ]);
  });

  it("bounds each read, and names a failure with a fixed detail, never the path it read", async () => {
    const reading = async (reader: Parameters<typeof read>[0]) => (await read(reader))[0]!.reading;
    expect(await reading(() => new Promise(() => undefined))).toEqual({
      missing: "not-reported",
      detail: "no answer within 20 ms",
    });
    const gone = Object.assign(new Error("ENOENT: no such file, open '/proc/4242/stat'"), {
      code: "ENOENT",
    });
    expect(await reading(async () => Promise.reject(gone))).toEqual({
      missing: "not-reported",
      detail: "exited",
    });
    expect(
      await reading(async () => Promise.reject(new TypeError("/proc stat is malformed"))),
    ).toEqual({
      missing: "not-reported",
      detail: "unreadable",
    });
  });
});

describe("authoring's host child reading", () => {
  it("handles a lost host's refusal at once, so a write still pending leaves no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", listen);
    try {
      const previews = new HostPreviewReplies();
      previews.ended(new Error("the host exited"));
      // The write completes 20 ms later, past the turn in which Node reports an unhandled rejection.
      const command = new Writable({
        write: (_chunk, _encoding, done) => setTimeout(done, 20),
      });
      expect(await askHostResources(command, previews, 1, 1_000)).toEqual({
        missing: "not-reported",
        detail: "its command channel failed",
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });

  it("stamps an answer with the time it arrived", async () => {
    const previews = new HostPreviewReplies();
    const command = new Writable({
      write: (_chunk, _encoding, done) => {
        done();
        setTimeout(() =>
          previews.line({ revision: 1, kind: "resources", id: 7, cpuMicros: 3, rssBytes: 4 }),
        );
      },
    });
    const before = performance.timeOrigin + performance.now();
    const reading = await askHostResources(command, previews, 7, 1_000);
    expect(reading).toEqual({ cpuMicros: 3, rssBytes: 4, readAt: expect.any(Number) });
    expect((reading as { readAt: number }).readAt).toBeGreaterThanOrEqual(before);
  });
});

describe("authoring's /proc reading", () => {
  it("reads every thread's CPU ticks from stat, whatever the command name holds, and RSS from status", () => {
    const stat =
      "4242 (tsrs (lsp) x) S 1 4242 4242 0 -1 4194304 1000 0 0 0 250 50 0 0 20 0 9 0 100 0 0";
    expect(procStatCpuMicros(stat)).toBe(3_000_000);
    expect(procStatusRssBytes("Name:\ttsrs\nVmRSS:\t  204800 kB\nThreads:\t9\n")).toBe(209_715_200);
    expect(() => procStatusRssBytes("Name:\ttsrs\n")).toThrow("VmRSS");
    expect(() => procStatCpuMicros("4242 (tsrs) S 1")).toThrow("malformed");
  });
});
