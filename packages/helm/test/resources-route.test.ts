// Helm's Resources source on the Node runtime: the closed parser of `GET /__karst/project/resources`,
// and the poller that reads it every 2 s only while something watches and the page is visible.
import { describe, expect, test } from "vitest";
import type { NodeResourceSampleV1 } from "../src/project-resources-protocol";

import {
  createResourcePoller,
  parseNodeResourceSample,
  RESOURCE_POLL_MS,
  type ResourcePollerDependencies,
} from "../src/panel/resources-route";

const SAMPLE: NodeResourceSampleV1 = {
  at: 100_000,
  runtime: "node",
  machine: {
    logicalCores: 8,
    cpuPercent: { value: 12.5, at: 100_000 },
    memory: { value: { usedBytes: 6e9, totalBytes: 16e9, source: "linux" }, at: 100_000 },
  },
  processes: [
    {
      key: "service",
      kind: "process",
      label: "Service",
      memoryBytes: { value: 300e6, at: 100_000 },
      cpuPercentOfCore: { value: 4, at: 100_000 },
    },
    {
      key: "authoring",
      kind: "thread",
      label: "Authoring",
      memoryBytes: { value: 400e6, at: 100_000 },
      busyPercent: { missing: "measuring" },
    },
    {
      key: "checker-1",
      kind: "process",
      label: "Type checker (tsrs LSP)",
      memoryBytes: { missing: "not-reported", detail: "read on Linux only" },
      cpuPercentOfCore: { missing: "not-reported", detail: "read on Linux only" },
    },
  ],
};

const withRow = (row: unknown) => ({ ...SAMPLE, processes: [...SAMPLE.processes, row] });
const withMachine = (machine: Record<string, unknown>) => ({
  ...SAMPLE,
  machine: { ...SAMPLE.machine, ...machine },
});

describe("the Node sample parser", () => {
  test("reads a well-formed sample as it is", () => {
    expect(parseNodeResourceSample(JSON.parse(JSON.stringify(SAMPLE)))).toEqual(SAMPLE);
  });

  test.each([
    ["another runtime", { ...SAMPLE, runtime: "karstbox" }],
    ["a key outside the shape", { ...SAMPLE, heapLimitBytes: { missing: "measuring" } }],
    ["no logical CPU", withMachine({ logicalCores: 0 })],
    ["machine CPU over 100", withMachine({ cpuPercent: { value: 100.5, at: 1 } })],
    [
      "more memory used than there is",
      withMachine({ memory: { value: { usedBytes: 3, totalBytes: 2, source: "linux" }, at: 1 } }),
    ],
    [
      "an unknown memory source",
      withMachine({ memory: { value: { usedBytes: 1, totalBytes: 2, source: "darwin" }, at: 1 } }),
    ],
    [
      "machine memory without its source",
      withMachine({ memory: { value: { usedBytes: 1, totalBytes: 2 }, at: 1 } }),
    ],
    [
      "a negative CPU share",
      withRow({
        key: "x",
        kind: "process",
        label: "X",
        memoryBytes: { missing: "measuring" },
        cpuPercentOfCore: { value: -1, at: 1 },
      }),
    ],
    [
      "a process without a CPU figure",
      withRow({ key: "x", kind: "process", label: "X", memoryBytes: { missing: "measuring" } }),
    ],
    [
      "a thread with a process's CPU figure",
      withRow({
        key: "x",
        kind: "thread",
        label: "X",
        memoryBytes: { missing: "measuring" },
        busyPercent: { missing: "measuring" },
        cpuPercentOfCore: { missing: "measuring" },
      }),
    ],
    [
      "a thread busier than its whole loop",
      withRow({
        key: "x",
        kind: "thread",
        label: "X",
        memoryBytes: { missing: "measuring" },
        busyPercent: { value: 101, at: 1 },
      }),
    ],
    [
      "a page row, which only karstbox has",
      withRow({ key: "page", kind: "page", label: "Page", memoryBytes: { missing: "measuring" } }),
    ],
    [
      "a key listed twice",
      withRow({
        key: "service",
        kind: "process",
        label: "Service",
        memoryBytes: { missing: "measuring" },
        cpuPercentOfCore: { missing: "measuring" },
      }),
    ],
    [
      "infinite memory",
      withRow({
        key: "x",
        kind: "process",
        label: "X",
        memoryBytes: { value: null, at: 1 },
        cpuPercentOfCore: { missing: "measuring" },
      }),
    ],
  ])("refuses %s", (_name, value) => {
    expect(parseNodeResourceSample(value)).toBeNull();
  });
});

/** A page and clock the test drives: fetches answer when told, timers run when advanced. */
function harness(options: { readonly visible?: boolean } = {}) {
  let visible = options.visible ?? true;
  const visibility = new Set<() => void>();
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const fetches: {
    url: string;
    init: RequestInit;
    answer: (body: unknown, status?: number) => void;
    fail: () => void;
  }[] = [];
  const dependencies: ResourcePollerDependencies = {
    fetch: (url, init) =>
      new Promise((resolve, reject) => {
        fetches.push({
          url,
          init,
          answer: (body, status = 200) => resolve(new Response(JSON.stringify(body), { status })),
          fail: () => reject(new TypeError("Failed to fetch")),
        });
      }),
    clientId: () => "client-1",
    visible: () => visible,
    onVisibility: (listener) => {
      visibility.add(listener);
      return () => visibility.delete(listener);
    },
    setTimeout: (run, ms) => {
      expect(ms).toBe(RESOURCE_POLL_MS);
      timers.set(++nextTimer, run);
      return nextTimer;
    },
    clearTimeout: (timer) => void timers.delete(timer as number),
  };
  return {
    poller: createResourcePoller(dependencies),
    fetches,
    timers,
    visibility,
    /** Runs every pending timer once. */
    tick() {
      for (const [id, run] of [...timers]) {
        timers.delete(id);
        run();
      }
    },
    setVisible(next: boolean) {
      visible = next;
      for (const listener of [...visibility]) listener();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the Node resource poller", () => {
  test("reads nothing and listens to nothing until watched", () => {
    const { fetches, visibility, timers } = harness();
    expect([fetches.length, visibility.size, timers.size]).toEqual([0, 0, 0]);
  });

  test("reads at once with the page's client, then 2 s after each answer, delivering each sample", async () => {
    const { poller, fetches, timers, tick } = harness();
    const seen: unknown[] = [];
    const stop = poller.watchResources("footer", (sample) => seen.push(sample));
    expect(fetches).toHaveLength(1);
    expect(fetches[0]!.url).toBe("/__karst/project/resources");
    expect(fetches[0]!.init).toMatchObject({
      headers: { "x-karst-project-client": "client-1" },
      cache: "no-store",
    });
    // One read at a time: the next waits for the answer.
    expect(timers.size).toBe(0);
    fetches[0]!.answer(SAMPLE);
    await settle();
    expect(seen).toEqual([SAMPLE]);
    expect(timers.size).toBe(1);
    tick();
    expect(fetches).toHaveLength(2);
    stop();
  });

  test("delivers nothing from a refusal or a malformed body, and keeps polling", async () => {
    const { poller, fetches, timers } = harness();
    const seen: unknown[] = [];
    const stop = poller.watchResources("tab", (sample) => seen.push(sample));
    fetches[0]!.answer({ code: "KST_ROLE_REQUIRED" }, 403);
    await settle();
    expect(seen).toEqual([]);
    expect(timers.size).toBe(1);
    stop();
  });

  test("tells its watchers of a read without a sample, and whether the server answered", async () => {
    const { poller, fetches, tick } = harness();
    const heard: unknown[] = [];
    const stop = poller.watchResources(
      "footer",
      () => heard.push("sample"),
      (reachable) => heard.push(reachable),
    );
    fetches[0]!.fail();
    await settle();
    tick();
    fetches[1]!.answer("project-client-refused", 403);
    await settle();
    tick();
    fetches[2]!.answer(SAMPLE);
    await settle();
    tick();
    stop();
    // The stop aborts the read on its way: not a missed one.
    fetches[3]!.fail();
    await settle();
    expect(heard).toEqual([false, true, "sample"]);
  });

  test("stops when the last watcher leaves: no timer, no listener, and an answer already on its way is dropped", async () => {
    const { poller, fetches, timers, visibility } = harness();
    const seen: unknown[] = [];
    const stopFooter = poller.watchResources("footer", (sample) => seen.push(sample));
    const stopTab = poller.watchResources("tab", (sample) => seen.push(sample));
    expect(fetches).toHaveLength(1);
    stopTab();
    expect(visibility.size).toBe(1);
    stopFooter();
    expect(fetches[0]!.init.signal?.aborted).toBe(true);
    fetches[0]!.answer(SAMPLE);
    await settle();
    expect([seen.length, timers.size, visibility.size]).toEqual([0, 0, 0]);
  });

  test("pauses while the page is hidden and reads again at once when it shows", async () => {
    const { poller, fetches, timers, setVisible } = harness({ visible: false });
    const stop = poller.watchResources("footer", () => undefined);
    expect(fetches).toHaveLength(0);
    setVisible(true);
    expect(fetches).toHaveLength(1);
    fetches[0]!.answer(SAMPLE);
    await settle();
    expect(timers.size).toBe(1);
    setVisible(false);
    expect(timers.size).toBe(0);
    stop();
  });
});
