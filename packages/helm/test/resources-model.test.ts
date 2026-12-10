import { describe, expect, test, vi } from "vitest";
import type {
  Figure,
  PressureLevel,
  ResourceSampleV1,
} from "@karst/client-runtime/karstbox-bridge";
import type { NodeResourceSampleV1 } from "../src/project-resources-protocol";

import {
  ageText,
  appendHistory,
  chartPath,
  cpuText,
  figureText,
  footerState,
  formatBytes,
  holdWhile,
  karstCpuShare,
  latenessText,
  machineMemoryLevel,
  machineMemoryText,
  memoryLevel,
  memoryTotal,
  pressureLevel,
  pressureSteps,
  pressureText,
  RESOURCE_HISTORY_MS,
  rowShares,
  sampleHasLateness,
  sampleMemoryLevel,
  sampleStale,
  sampleUnsupported,
  statusLine,
  totalText,
  watchTab,
  watchUntilUnsupported,
  type ResourceSample,
} from "../src/panel/resources-model";

const LIMIT = 4_395_630_592;
const sample = (over: Partial<ResourceSampleV1> = {}): ResourceSampleV1 => ({
  at: 100_000,
  runtime: "karstbox",
  machine: { pressure: { value: "fair", at: 99_500 } },
  heapLimitBytes: { value: LIMIT, at: 100_000 },
  processes: [
    { key: "g1:p1", kind: "process", label: "Service", memoryBytes: { value: 99e6, at: 90_000 } },
    {
      key: "g1:p1.t1",
      kind: "thread",
      label: "Authoring",
      memoryBytes: { value: 1.3e9, at: 90_000 },
    },
    { key: "g1:p7", kind: "process", label: "Late", memoryBytes: { missing: "measuring" } },
    { key: "page", kind: "page", label: "Page", memoryBytes: { value: 350e6, at: 90_000 } },
    { key: "sqlite", kind: "other", label: "SQLite", memoryBytes: { value: 4e9, at: 90_000 } },
  ],
  ...over,
});
const limited = (bytes: number) => sample({ heapLimitBytes: { value: bytes, at: 0 } });

describe("the tab's charts and rows", () => {
  const HALF = RESOURCE_HISTORY_MS / 2;
  const history = [
    { at: 0, memory: 2e9, pressure: 1 },
    { at: HALF, pressure: 3 },
    { at: RESOURCE_HISTORY_MS, memory: 4e9, pressure: 2 },
  ];
  const box = { now: RESOURCE_HISTORY_MS, width: 100, height: 40, max: 4e9 };

  test("draw a line and its fill to the baseline over the last 10 minutes, skipping points without the field", () => {
    expect(chartPath(history, "memory", { ...box, step: false })).toEqual({
      line: "M0.0,20.0 L100.0,0.0",
      area: "M0.0,40.0 L0.0,20.0 L100.0,0.0 L100.0,40.0 Z",
    });
  });

  test("draw a level as steps that hold until the next point, then until now", () => {
    expect(chartPath(history, "pressure", { ...box, max: 4, step: true })).toEqual({
      line: "M0.0,30.0 H50.0 V10.0 H100.0 V20.0 H100.0",
      area: "M0.0,40.0 V30.0 H50.0 V10.0 H100.0 V20.0 H100.0 V40.0 Z",
    });
  });

  test("draw nothing without a point", () => {
    expect(chartPath([], "memory", { ...box, step: false })).toBeUndefined();
    expect(chartPath([{ at: 0 }], "cpu", { ...box, step: false })).toBeUndefined();
  });

  test("size each row's bar against the largest figure", () => {
    expect(Object.fromEntries(rowShares(sample()))).toEqual({
      "g1:p1": 99e6 / 4e9,
      "g1:p1.t1": 1.3e9 / 4e9,
      page: 350e6 / 4e9,
      sqlite: 1,
    });
  });

  test("say the window and when memory was measured once, or that the sample is out of date", () => {
    expect(statusLine(sample(), 100_000)).toEqual({
      text: "Last 10 minutes · measured 10 s ago",
      stale: false,
    });
    expect(statusLine(sample(), 130_000)).toEqual({
      text: "No new figures for 30 s",
      stale: true,
    });
    expect(statusLine(sample(), 130_000, false)).toEqual({
      text: "Server not reachable for 30 s",
      stale: true,
    });
    expect(statusLine(sample({ processes: [sample().processes[2]!] }), 100_000)).toEqual({
      text: "Last 10 minutes",
      stale: false,
    });
  });

  test("capitalise the pressure level", () => {
    expect(pressureText({ value: "serious", at: 0 })).toBe("Serious");
    expect(pressureText({ missing: "measuring" })).toBe("Measuring");
  });
});

describe("the footer's state", () => {
  const critical = { pressure: { value: "critical", at: 0 } } as const;

  test("is normal with machine load and the Karst total when nothing needs attention", () => {
    expect(footerState(sample(), false)).toEqual({
      level: "normal",
      tip: "Machine load fair · Memory 5.75 GB",
    });
  });

  test("leaves out a figure the sample lacks, down to the bare name", () => {
    const missing = { missing: "measuring" } as const;
    const bare = sample({ machine: { pressure: missing }, processes: [] });
    expect(footerState(bare, false)).toEqual({ level: "normal", tip: "Resources" });
    expect(footerState(sample({ processes: [] }), false).tip).toBe("Machine load fair");
  });

  test("names the concern first: amber for a process past the memory share, red at critical pressure", () => {
    expect(footerState(limited(1e9), false)).toEqual({
      level: "amber",
      tip: "Memory high · Machine load fair · 5.75 GB",
    });
    expect(footerState(sample({ machine: critical }), false)).toEqual({
      level: "red",
      tip: "Heavy machine load · Memory 5.75 GB",
    });
    expect(footerState({ ...limited(1e9), machine: critical }, false)).toEqual({
      level: "red",
      tip: "Heavy machine load · Memory high · 5.75 GB",
    });
  });

  test("says why a stale sample is not newer in place of its figures, keeping the level", () => {
    expect(footerState(sample(), true).tip).toBe("No recent figures");
    expect(footerState(sample(), true, false).tip).toBe("Server not reachable");
    expect(footerState(limited(1e9), true, false)).toEqual({
      level: "amber",
      tip: "Memory high · Server not reachable",
    });
  });

  test("keeps its figures through a missed read until the sample is stale", () => {
    expect(footerState(sample(), false, false)).toEqual(footerState(sample(), false));
  });
});

describe("a browser without the monitor's APIs", () => {
  const none = { missing: "unsupported" } as const;
  const firefox = (over: Partial<ResourceSampleV1> = {}) =>
    sample({
      machine: { pressure: none },
      processes: sample().processes.map((row) => ({ ...row, memoryBytes: none })),
      ...over,
    });

  test("is a karstbox sample whose pressure and every memory figure, of at least one row, are unsupported", () => {
    expect(sampleUnsupported(firefox())).toBe(true);
    // No runtime yet: the rows cannot tell whether memory is measurable.
    expect(sampleUnsupported(firefox({ processes: [] }))).toBe(false);
  });

  test("a watch delivers the first unsupported sample, then ends", () => {
    let listener: (sample: ResourceSample) => void = () => {};
    const stop = vi.fn();
    const bridge = {
      watchResources: vi.fn((_mode: string, next: (sample: ResourceSample) => void) => {
        listener = next;
        return stop;
      }),
    };
    const seen: ResourceSample[] = [];
    const end = watchUntilUnsupported(bridge, "footer", (next) => seen.push(next));
    expect(bridge.watchResources).toHaveBeenCalledWith("footer", expect.any(Function), undefined);
    listener(sample());
    expect(stop).not.toHaveBeenCalled();
    listener(firefox());
    expect(seen).toEqual([sample(), firefox()]);
    expect(stop).toHaveBeenCalledTimes(1);
    end();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  test("is not a sample with pressure, or with any memory figure or other reason", () => {
    expect(sampleUnsupported(firefox({ machine: { pressure: { value: "fair", at: 0 } } }))).toBe(
      false,
    );
    const rows = firefox().processes;
    for (const memoryBytes of [
      { value: 1e6, at: 0 },
      { missing: "measuring" },
      { missing: "unavailable", detail: "SecurityError" },
    ] as const)
      expect(
        sampleUnsupported(firefox({ processes: [{ ...rows[0]!, memoryBytes }, ...rows] })),
      ).toBe(false);
    expect(sampleUnsupported(sample())).toBe(false);
  });
});

describe("resource figures", () => {
  test("spell out every reason, with its detail, and format values", () => {
    expect(figureText({ missing: "measuring" }, formatBytes)).toBe("Measuring");
    expect(figureText({ missing: "not-reported" }, formatBytes)).toBe("Not reported");
    expect(figureText({ missing: "unavailable", detail: "SecurityError" }, formatBytes)).toBe(
      "Unavailable (SecurityError)",
    );
    expect(figureText({ missing: "unsupported" }, formatBytes)).toBe(
      "Unavailable (not in this browser)",
    );
    expect(figureText({ value: 1_311_400_000, at: 0 }, formatBytes)).toBe("1.31 GB");
    expect(figureText({ value: 45_900_000, at: 0 }, formatBytes)).toBe("45.9 MB");
    expect([ageText(1_000, 3_000), ageText(0, 42_000), ageText(0, 600_000)]).toEqual([
      "now",
      "42 s ago",
      "10 min ago",
    ]);
  });

  test("spell out lateness: a value, a silent guest's bound, or the reason; and whether a sample has any", () => {
    expect(latenessText({ value: { ms: 4.4, atLeast: false }, at: 0 })).toBe("4 ms");
    expect(latenessText({ value: { ms: 3_051, atLeast: false }, at: 0 })).toBe("3.1 s");
    expect(latenessText({ value: { ms: 2_400, atLeast: true }, at: 0 })).toBe("≥ 2.4 s");
    // A row that runs no probe has no lateness to report.
    expect(latenessText({ missing: "not-reported" })).toBe("—");
    expect(latenessText({ missing: "measuring" })).toBe("Measuring");
    expect(sampleHasLateness(sample())).toBe(false);
    const [service, ...rest] = sample().processes;
    expect(
      sampleHasLateness(
        sample({ processes: [{ ...service!, late: { missing: "measuring" } }, ...rest] }),
      ),
    ).toBe(true);
  });

  test("total the karstbox tab over every measured row", () => {
    expect(memoryTotal(sample())).toEqual({ value: 99e6 + 1.3e9 + 350e6 + 4e9, at: 90_000 });
    const unmeasured = sample({
      processes: [
        { key: "g1:p1", kind: "process", label: "Service", memoryBytes: { missing: "measuring" } },
      ],
    });
    expect(memoryTotal(unmeasured)).toEqual({ missing: "measuring" });
  });

  test("warn amber past 75 % of the sample's heap limit for a process, thread or page row, never another, and red at critical", () => {
    const [service, authoring, , page, sqlite] = sample().processes;
    expect(memoryLevel(limited(1.6e9), authoring!)).toBe("amber");
    expect(memoryLevel(sample(), authoring!)).toBe("normal");
    expect(memoryLevel(limited(400e6), page!)).toBe("amber");
    expect(memoryLevel(limited(100e6), service!)).toBe("amber");
    expect(memoryLevel(limited(1e9), sqlite!)).toBe("normal");
    const unreported = sample({ heapLimitBytes: { missing: "not-reported" } });
    expect(memoryLevel(unreported, service!)).toBe("normal");
    expect(sampleMemoryLevel(limited(1.6e9))).toBe("amber");
    expect(sampleMemoryLevel(sample())).toBe("normal");
    expect(pressureLevel({ value: "critical", at: 0 })).toBe("red");
    expect(pressureLevel({ value: "serious", at: 0 })).toBe("normal");
    expect(pressureLevel({ missing: "unavailable" })).toBe("normal");
    expect(
      [{ value: "nominal", at: 0 }, { value: "critical", at: 0 }, { missing: "unavailable" }].map(
        (figure) => pressureSteps(figure as Figure<PressureLevel>),
      ),
    ).toEqual([1, 4, 0]);
  });

  test("draw a sample older than 6 s as stale", () => {
    expect(sampleStale(sample(), 106_000)).toBe(false);
    expect(sampleStale(sample(), 106_001)).toBe(true);
  });

  test("keep 10 minutes of history and plot it from the right edge", () => {
    let history = appendHistory([], sample({ at: 0 }));
    history = appendHistory(history, sample({ at: RESOURCE_HISTORY_MS }));
    expect(history.map((point) => point.at)).toEqual([0, RESOURCE_HISTORY_MS]);
    history = appendHistory(
      history,
      sample({ at: RESOURCE_HISTORY_MS + 1, machine: { pressure: { missing: "unavailable" } } }),
    );
    expect(history).toEqual([
      { at: RESOURCE_HISTORY_MS, memory: 5.749e9, pressure: 2 },
      { at: RESOURCE_HISTORY_MS + 1, memory: 5.749e9 },
    ]);
    expect(
      chartPath(history, "pressure", {
        now: RESOURCE_HISTORY_MS,
        width: 100,
        height: 20,
        max: 4,
        step: true,
      }),
    ).toEqual({ line: "M100.0,10.0 H100.0", area: "M100.0,20.0 V10.0 H100.0 V20.0 Z" });
  });

  test("hold the tab's samples and its clock only while the tab shows", () => {
    const stops = { watch: 0, clock: 0 };
    const bridge = {
      watchResources: vi.fn(() => () => {
        stops.watch += 1;
      }),
    };
    const timers = {
      setInterval: vi.fn(() => 7),
      clearInterval: vi.fn(() => {
        stops.clock += 1;
      }),
    };
    const ticks: number[] = [];
    const start = () =>
      watchTab(
        bridge,
        timers,
        () => {},
        () => ticks.push(1),
      );
    let held = holdWhile(true, undefined, start);
    held = holdWhile(true, held, start);
    expect(bridge.watchResources).toHaveBeenCalledTimes(1);
    expect(bridge.watchResources).toHaveBeenCalledWith("tab", expect.any(Function), undefined);
    expect(timers.setInterval).toHaveBeenCalledTimes(1);
    expect(timers.setInterval).toHaveBeenCalledWith(expect.any(Function), 1_000);
    expect(ticks).toHaveLength(1);
    held = holdWhile(false, held, start);
    expect(held).toBeUndefined();
    expect(stops).toEqual({ watch: 1, clock: 1 });
    expect(timers.clearInterval).toHaveBeenCalledWith(7);
    held = holdWhile(false, held, start);
    expect(stops).toEqual({ watch: 1, clock: 1 });
    holdWhile(true, held, start);
    expect([bridge.watchResources.mock.calls.length, timers.setInterval.mock.calls.length]).toEqual(
      [2, 2],
    );
  });
});

describe("Node resource figures", () => {
  const node = (over: Partial<NodeResourceSampleV1["machine"]> = {}): NodeResourceSampleV1 => ({
    at: 100_000,
    runtime: "node",
    machine: {
      logicalCores: 4,
      cpuPercent: { value: 30, at: 100_000 },
      memory: { value: { usedBytes: 7e9, totalBytes: 10e9, source: "linux" }, at: 100_000 },
      ...over,
    },
    processes: [
      {
        key: "service",
        kind: "process",
        label: "Service",
        memoryBytes: { value: 300e6, at: 99_000 },
        cpuPercentOfCore: { value: 60, at: 99_000 },
      },
      {
        key: "authoring",
        kind: "thread",
        label: "Authoring",
        memoryBytes: { value: 200e6, at: 99_000 },
        busyPercent: { value: 42.4, at: 99_000 },
      },
      {
        key: "app-server-1",
        kind: "process",
        label: "App server",
        memoryBytes: { value: 100e6, at: 98_000 },
        cpuPercentOfCore: { value: 100, at: 98_000 },
      },
      {
        key: "checker-1",
        kind: "process",
        label: "Type checker (tsrs LSP)",
        memoryBytes: { missing: "not-reported" },
        cpuPercentOfCore: { missing: "not-reported" },
      },
    ],
  });

  const measured = (sample: NodeResourceSampleV1): NodeResourceSampleV1 => ({
    ...sample,
    processes: sample.processes.filter((row) => row.key !== "checker-1"),
  });

  test("total only the processes, whose figures already hold their threads", () => {
    expect(memoryTotal(measured(node()))).toEqual({ value: 400e6, at: 98_000 });
  });

  test("mark a total as a lower bound, naming the processes it lacks, when any lacks a figure", () => {
    const memory = memoryTotal(node());
    const cpu = karstCpuShare(node());
    expect(memory).toEqual({ value: 400e6, at: 98_000, without: "Type checker (tsrs LSP)" });
    expect(cpu).toEqual({ value: 40, at: 98_000, without: "Type checker (tsrs LSP)" });
    expect(totalText(memory, formatBytes)).toBe("≥ 400.0 MB (without Type checker (tsrs LSP))");
    expect(totalText(memoryTotal(measured(node())), formatBytes)).toBe("400.0 MB");
    expect(totalText({ missing: "measuring" }, formatBytes)).toBe("Measuring");
  });

  test("share Karst's CPU across the machine's cores, and name each row's CPU", () => {
    expect(karstCpuShare(measured(node()))).toEqual({ value: 40, at: 98_000 });
    const [service, authoring, , checker] = node().processes;
    expect([cpuText(service!), cpuText(authoring!), cpuText(checker!)]).toEqual([
      "60%",
      "42% busy",
      "Not reported",
    ]);
  });

  test("warn on machine memory at 80 % and 90 %, never per process", () => {
    const used = (share: number) =>
      node({
        memory: { value: { usedBytes: share * 10e9, totalBytes: 10e9, source: "linux" }, at: 1 },
      });
    expect([0.79, 0.8, 0.9].map((share) => sampleMemoryLevel(used(share)))).toEqual([
      "normal",
      "amber",
      "red",
    ]);
    expect(machineMemoryLevel(node({ memory: { missing: "measuring" } }))).toBe("normal");
    expect(node().processes.map((row) => memoryLevel(used(0.95), row))).toEqual([
      "normal",
      "normal",
      "normal",
      "normal",
    ]);
  });

  test("off Linux, show machine memory with no level: its figure counts reclaimable caches", () => {
    const fallback = node({
      memory: { value: { usedBytes: 9.5e9, totalBytes: 10e9, source: "fallback" }, at: 1 },
    });
    expect(machineMemoryLevel(fallback)).toBe("normal");
    expect(sampleMemoryLevel(fallback)).toBe("normal");
    expect(machineMemoryText(fallback)).toBe("95% used");
  });

  test("say machine memory as the share used", () => {
    expect(machineMemoryText(node())).toBe("70% used");
    expect(machineMemoryText(node({ memory: { missing: "measuring" } }))).toBe("Measuring");
  });

  test("give the footer machine memory's level, and a tip with the machine's CPU and memory", () => {
    const used = (usedBytes: number) =>
      node({ memory: { value: { usedBytes, totalBytes: 10e9, source: "linux" }, at: 0 } });
    expect(footerState(used(7e9), false)).toEqual({
      level: "normal",
      tip: "CPU 30% · Memory 7.0 of 10.0 GB",
    });
    expect(footerState(used(8.5e9), false)).toEqual({
      level: "amber",
      tip: "Memory high · CPU 30% · 8.5 of 10.0 GB",
    });
    expect(footerState(used(9.5e9), false)).toEqual({
      level: "red",
      tip: "Memory nearly full · CPU 30% · 9.5 of 10.0 GB",
    });
    expect(footerState(used(9.5e9), true).tip).toBe("Memory nearly full · No recent figures");
  });

  test("leave a gap in the memory line for a lower-bound total, never a drop as if memory were freed", () => {
    expect(appendHistory([], node())).toEqual([{ at: 100_000, cpu: 30 }]);
  });

  test("carry no lateness column", () => {
    expect(sampleHasLateness(node())).toBe(false);
  });

  test("keep machine CPU and the Karst total in the history, and no pressure", () => {
    const history = appendHistory([], measured(node()));
    expect(history).toEqual([{ at: 100_000, memory: 400e6, cpu: 30 }]);
    expect(appendHistory([], measured(node({ cpuPercent: { missing: "measuring" } })))).toEqual([
      { at: 100_000, memory: 400e6 },
    ]);
    expect(
      chartPath(history, "cpu", { now: 100_000, width: 300, height: 48, max: 100, step: false }),
    ).toEqual({ line: "M300.0,33.6", area: "M300.0,48.0 L300.0,33.6 L300.0,48.0 Z" });
  });
});
