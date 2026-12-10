// The page's resource monitor (`web/resources.js`) over scripted collaborators: memory
// attribution, the measurement loop, pressure and the editor subscription. The real page runs in
// `karstbox-journey.test.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  attributeMemory,
  createResourceMonitor,
  latenessFigure,
  PRESSURE_STALE_MS,
  type MemoryMeasurement,
  type ResourceSample,
} from "../../web/resources.js";
import type { GuestLateness, GuestRow, RuntimeGuests } from "../../web/runtime.js";
import { createPageBridge, parseEditorMessage } from "../../web/bridge.js";

const NODE = "http://127.0.0.1:4002/host/image-v/v1/host/browser-node/node.js";

/**
 * The resource monitor spike's idle breakdown of run rm2-3-C (a measured karstbox tab),
 * bytes and the attribution as recorded; the spike's `&lag=1` switch is this runtime's `&g=1`.
 */
const RM2_3_C: readonly (readonly [number, string])[] = [
  [316924799, "Window crud7"],
  [49866598, "Window crud7"],
  [186233480, "DedicatedWorkerGlobalScope node.js#pid=4&lag=1"],
  [99386756, "DedicatedWorkerGlobalScope node.js#pid=1&lag=1"],
  [48134959, "DedicatedWorkerGlobalScope node.js#pid=6&lag=1"],
  [5114660, ""],
  [24159376, "DedicatedWorkerGlobalScope node.js#pid=1.t2&lag=1"],
  [31086044, "DedicatedWorkerGlobalScope node.js#pid=6.t1&lag=1"],
  [890296, ""],
  [1375068519, "DedicatedWorkerGlobalScope node.js#pid=1.t1&lag=1"],
  [502714, "DedicatedWorkerGlobalScope folders-worker.js"],
  [11161026, "DedicatedWorkerGlobalScope sqlite-worker.mjs"],
  [106007614, "DedicatedWorkerGlobalScope node.js#pid=5&lag=1"],
  [26902907, "DedicatedWorkerGlobalScope node.js#pid=3&lag=1"],
];
const RM2_3_C_TOTAL = 2281439748;

function recorded(rows: readonly (readonly [number, string])[], g = 1): MemoryMeasurement {
  const breakdown = rows.map(([bytes, scope]) => {
    if (scope === "") return { bytes, attribution: [] };
    const [kind, file] = scope.split(" ") as [string, string];
    const url = file.startsWith("node.js")
      ? NODE + file.slice("node.js".length).replace("&lag=1", `&g=${g}`)
      : kind === "Window"
        ? `http://127.0.0.1:4002/${file}`
        : `http://127.0.0.1:4002/host/x/${file}`;
    return { bytes, attribution: [{ url, scope: kind }] };
  });
  return { bytes: breakdown.reduce((sum, entry) => sum + entry.bytes, 0), breakdown };
}

const guest = (g: number, pid: string, label: string): GuestRow => {
  const [process, thread] = pid.split(".t");
  return {
    key: `g${g}:p${pid}`,
    kind: thread === undefined ? "process" : "thread",
    pid: Number(process),
    label,
  };
};

describe("memory attribution", () => {
  it("maps rm2-3-C's breakdown to guest keys, page, sqlite and other, summing to the measured total", () => {
    const bytes = attributeMemory(recorded(RM2_3_C), 1);
    expect(Object.fromEntries(bytes)).toEqual({
      page: 316924799 + 49866598,
      "g1:p4": 186233480,
      "g1:p1": 99386756,
      "g1:p6": 48134959,
      other: 5114660 + 890296 + 502714,
      "g1:p1.t2": 24159376,
      "g1:p6.t1": 31086044,
      "g1:p1.t1": 1375068519,
      sqlite: 11161026,
      "g1:p5": 106007614,
      "g1:p3": 26902907,
    });
    expect([...bytes.values()].reduce((sum, value) => sum + value, 0)).toBe(RM2_3_C_TOTAL);
  });

  it("counts a guest of an earlier runtime, and an entry shared across keys, as other", () => {
    const measurement = recorded(RM2_3_C, 1);
    const later = attributeMemory(measurement, 2);
    expect([...later.keys()].sort()).toEqual(["other", "page", "sqlite"]);
    expect([...later.values()].reduce((sum, value) => sum + value, 0)).toBe(RM2_3_C_TOTAL);
    const shared = attributeMemory(
      {
        bytes: 30,
        breakdown: [
          {
            bytes: 30,
            attribution: [
              { url: `${NODE}#pid=1&g=1`, scope: "DedicatedWorkerGlobalScope" },
              { url: `${NODE}#pid=2&g=1`, scope: "DedicatedWorkerGlobalScope" },
            ],
          },
          {
            bytes: 5,
            attribution: [{ url: "cross-origin-url", scope: "cross-origin-aggregated" }],
          },
        ],
      },
      1,
    );
    expect(Object.fromEntries(shared)).toEqual({ other: 30, page: 5 });
  });
});

describe("resource monitor", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(
    options: {
      measure?: () => Promise<MemoryMeasurement>;
      /** False: the browser has no `measureUserAgentSpecificMemory` (Firefox, Safari). */
      memory?: boolean;
      pressure?: boolean;
      heapLimit?: number;
    } = {},
  ) {
    /** The memory figures the monitor pushed, by generation, and the measurements started by each push. */
    const calls: { pushes: [number, object, unknown][]; measuredAtPush: number[] } = {
      pushes: [],
      measuredAtPush: [],
    };
    const lateness = new Map<number, Map<string, GuestLateness> | undefined>();
    const face = (generation: number, guests: GuestRow[]): RuntimeGuests => ({
      generation,
      guests,
      get lateness() {
        return lateness.get(generation);
      },
      setLateness(on) {
        if (on !== lateness.has(generation)) {
          if (on) lateness.set(generation, new Map());
          else lateness.delete(generation);
        }
      },
      pushMemory(bytes, heapLimit) {
        calls.pushes.push([generation, Object.fromEntries(bytes), heapLimit]);
        // `measureNext` starts its call a microtask later; one queued after this push runs after it
        // only when the next measurement was started before the push.
        queueMicrotask(() => calls.measuredAtPush.push(measure.mock.calls.length));
      },
    });
    let current: RuntimeGuests | undefined = face(1, [
      guest(1, "1", "Service"),
      guest(1, "1.t1", "Authoring"),
    ]);
    const pending: { resolve(value: MemoryMeasurement): void; reject(error: unknown): void }[] = [];
    const measure = vi.fn(
      options.measure ??
        (() =>
          new Promise<MemoryMeasurement>((resolve, reject) => {
            pending.push({ resolve, reject });
          })),
    );
    let visibility = "visible";
    const visibilityListeners: (() => void)[] = [];
    const records: ((records: { state: string }[]) => void)[] = [];
    class Pressure {
      constructor(callback: (records: { state: string }[]) => void) {
        records.push(callback);
      }
      observe() {
        return Promise.resolve();
      }
    }
    const posts: ResourceSample[] = [];
    const monitor = createResourceMonitor({
      runtime: () => current,
      post: (sample) => posts.push(sample),
      ...(options.memory === false ? { measure: undefined } : { measure }),
      ...(options.pressure === false ? { Pressure: undefined } : { Pressure }),
      document: {
        get visibilityState() {
          return visibility;
        },
        addEventListener: (_type, listener) => visibilityListeners.push(listener),
      },
      now: () => Date.now(),
      heapLimit: () => options.heapLimit,
    });
    return {
      monitor,
      measure,
      pending,
      posts,
      calls,
      /** The started guests' lateness of runtime `generation`, which a test fills as reports would. */
      lateness: (generation: number) => lateness.get(generation),
      pressure: (state: string) => records[0]!([{ state }]),
      setRuntime(next: { generation: number; guests: GuestRow[] } | undefined) {
        current = next === undefined ? undefined : face(next.generation, next.guests);
      },
      setVisibility(next: string) {
        visibility = next;
        for (const listener of visibilityListeners) listener();
      },
      memory: () =>
        Object.fromEntries(monitor.sample().processes.map((row) => [row.key, row.memoryBytes])),
    };
  }
  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("keeps one measurement in flight while running and visible, and none while hidden", async () => {
    const f = setup();
    f.monitor.running(true);
    await flush();
    expect(f.measure).toHaveBeenCalledTimes(1);
    expect(f.memory()).toEqual({
      "g1:p1": { missing: "measuring" },
      "g1:p1.t1": { missing: "measuring" },
      page: { missing: "measuring" },
    });
    f.setVisibility("hidden");
    f.pending[0]!.resolve(recorded(RM2_3_C));
    await flush();
    expect(f.measure).toHaveBeenCalledTimes(1);
    const at = Date.now();
    expect(f.memory()).toMatchObject({
      "g1:p1": { value: 99386756, at },
      "g1:p1.t1": { value: 1375068519, at },
      page: { value: 316924799 + 49866598, at },
      sqlite: { value: 11161026, at },
    });
    // Rows add up to the measured total: bytes of guests no longer live are `other`.
    const values = f.monitor
      .sample()
      .processes.map((row) => ("value" in row.memoryBytes ? row.memoryBytes.value : 0));
    expect(values.reduce((sum, value) => sum + value, 0)).toBe(RM2_3_C_TOTAL);
    f.setVisibility("visible");
    await flush();
    expect(f.measure).toHaveBeenCalledTimes(2);
  });

  it("drops a measurement that began under an earlier runtime; a guest started meanwhile is measuring", async () => {
    const f = setup();
    f.monitor.running(true);
    await flush();
    f.setRuntime({ generation: 2, guests: [guest(2, "1", "Service")] });
    f.pending[0]!.resolve(recorded(RM2_3_C, 1));
    await flush();
    expect(f.memory()).toEqual({
      "g2:p1": { missing: "measuring" },
      page: { missing: "measuring" },
    });
    expect(f.measure).toHaveBeenCalledTimes(2);
    f.setRuntime({ generation: 2, guests: [guest(2, "1", "Service"), guest(2, "9", "Late")] });
    f.pending[1]!.resolve(recorded([[1000, "DedicatedWorkerGlobalScope node.js#pid=1&lag=1"]], 2));
    await flush();
    // A measurement without the window's entry reports no page figure, never a zero.
    expect(f.memory()).toMatchObject({
      "g2:p1": { value: 1000 },
      "g2:p9": { missing: "measuring" },
      page: { missing: "not-reported" },
    });
  });

  it("carries the page's heap limit, or says it was not reported", () => {
    const limit = 4_395_630_592;
    expect(setup({ heapLimit: limit }).monitor.sample().heapLimitBytes).toEqual({
      value: limit,
      at: Date.now(),
    });
    expect(setup().monitor.sample().heapLimitBytes).toEqual({ missing: "not-reported" });
  });

  it("stops at a rejection: every memory figure is unavailable with its name, after one call", async () => {
    const f = setup({
      measure: () => Promise.reject(new DOMException("not isolated", "SecurityError")),
    });
    f.monitor.running(true);
    await flush();
    f.monitor.running(false);
    f.monitor.running(true);
    f.setVisibility("visible");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.measure).toHaveBeenCalledTimes(1);
    expect(f.memory()).toEqual({
      "g1:p1": { missing: "unavailable", detail: "SecurityError" },
      "g1:p1.t1": { missing: "unavailable", detail: "SecurityError" },
      page: { missing: "unavailable", detail: "SecurityError" },
    });
  });

  it("without measureUserAgentSpecificMemory, every memory figure is unsupported", async () => {
    const f = setup({ memory: false });
    f.monitor.running(true);
    await vi.advanceTimersByTimeAsync(10_000);
    const missing = { missing: "unsupported" };
    expect(f.memory()).toEqual({ "g1:p1": missing, "g1:p1.t1": missing, page: missing });
  });

  it("drops a pressure level older than 2 s to unavailable; without an observer it is unsupported", async () => {
    const f = setup();
    f.monitor.running(true);
    expect(f.monitor.sample().machine.pressure).toEqual({ missing: "measuring" });
    f.pressure("fair");
    expect(f.monitor.sample().machine.pressure).toEqual({ value: "fair", at: Date.now() });
    await vi.advanceTimersByTimeAsync(PRESSURE_STALE_MS + 1);
    expect(f.monitor.sample().machine.pressure).toEqual({
      missing: "unavailable",
      detail: "no level in 2 s",
    });
    const none = setup({ pressure: false });
    expect(none.monitor.sample().machine.pressure).toEqual({ missing: "unsupported" });
    none.monitor.running(true);
    await vi.advanceTimersByTimeAsync(PRESSURE_STALE_MS + 1);
    expect(none.monitor.sample().machine.pressure).toEqual({ missing: "unsupported" });
  });

  it("ends an editor's subscription when its document reloads, as the page wires the bridge", async () => {
    const f = setup();
    f.monitor.running(true);
    let listener: (event: { data: unknown; origin: string; source: unknown }) => void = () => {};
    const sent: unknown[] = [];
    const frame = { postMessage: (message: unknown) => sent.push(message) };
    const client = `pbc1_${"a".repeat(32)}`;
    const bridge = createPageBridge({
      window: {
        addEventListener: (_type, next) => {
          listener = next;
        },
        removeEventListener() {},
      },
      previewOrigin: "http://127.0.0.1:4003",
      frame: () => frame,
      onAction: (message) => {
        if (message.action === "resources") f.monitor.subscribe(message.subscribe);
      },
      onUnbound: () => f.monitor.subscribe("off"),
      mintGeneration: () => "g1",
    });
    const deliver = (data: object) =>
      listener({
        data: { type: "host-karstbox", browserClientId: client, ...data },
        origin: "http://127.0.0.1:4003",
        source: frame,
      });
    deliver({ action: "hello" });
    deliver({ action: "ready", generation: "g1" });
    deliver({ action: "resources", subscribe: "tab", generation: "g1" });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(f.posts).toHaveLength(3);
    for (const subscribe of ["footer", "tab", "off"])
      expect(parseEditorMessage({ type: "host-karstbox", action: "resources", subscribe })).toEqual(
        { action: "resources", subscribe },
      );
    expect(
      parseEditorMessage({ type: "host-karstbox", action: "resources", subscribe: "all" }),
    ).toBeNull();
    bridge.documentLoaded();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.posts).toHaveLength(3);
    bridge.dispose();
  });

  it("posts footer samples on change and an unchanged one every 3 s, tab samples every 2 s, none when off", async () => {
    const f = setup();
    f.monitor.running(true);
    await flush();
    f.monitor.subscribe("footer");
    expect(f.posts).toHaveLength(1);
    f.pressure("nominal");
    expect(f.posts).toHaveLength(2);
    f.pressure("nominal");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.posts).toHaveLength(2);
    // The level stays current only while records keep arriving.
    for (let second = 0; second < 4; second++) {
      f.pressure("nominal");
      await vi.advanceTimersByTimeAsync(1_000);
    }
    // Unchanged since the second post: one repeat, 3 s after it.
    expect(f.posts).toHaveLength(3);
    expect(f.posts[2]!.at - f.posts[1]!.at).toBe(3_000);
    const before = f.posts.length;
    f.monitor.subscribe("tab");
    for (let second = 0; second < 6; second++) {
      f.pressure("nominal");
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(f.posts.length - before).toBe(1 + 3);
    f.monitor.subscribe("off");
    const off = f.posts.length;
    f.pressure("critical");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.posts).toHaveLength(off);
  });

  it("pushes each measurement to the runtime that took it, with the page's heap limit, and none for a dropped one", async () => {
    const f = setup({ heapLimit: 4_395_630_592 });
    f.monitor.running(true);
    await flush();
    f.pending[0]!.resolve(recorded(RM2_3_C));
    await flush();
    expect(f.calls.pushes).toEqual([
      [1, Object.fromEntries(attributeMemory(recorded(RM2_3_C), 1)), 4_395_630_592],
    ]);
    // The push comes after the next measurement started, so a throwing push cannot end the loop.
    expect(f.calls.measuredAtPush).toEqual([2]);
    // The next measurement began under generation 1; a restart drops it, so nothing is pushed.
    f.setRuntime({ generation: 2, guests: [guest(2, "1", "Service")] });
    f.pending[1]!.resolve(recorded(RM2_3_C));
    await flush();
    expect(f.calls.pushes).toHaveLength(1);
  });

  it("runs lateness only while the editor watches tab on a visible running page, and starts it on a runtime that replaced the last", async () => {
    const f = setup();
    const on = (generation: number) => f.lateness(generation) !== undefined;
    f.monitor.running(true);
    f.monitor.subscribe("footer");
    expect(on(1)).toBe(false);
    f.monitor.subscribe("tab");
    expect(on(1)).toBe(true);
    f.setVisibility("hidden");
    expect(on(1)).toBe(false);
    f.setVisibility("visible");
    expect(on(1)).toBe(true);
    f.monitor.running(false);
    expect(on(1)).toBe(false);
    f.monitor.running(true);
    expect(on(1)).toBe(true);
    // A Restart's runtime: the next tick starts it there.
    f.setRuntime({ generation: 2, guests: [guest(2, "1", "Service")] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(on(2)).toBe(true);
    // The tab closes (or the editor's binding resets): stopped, and no tick starts it again.
    f.monitor.subscribe("footer");
    expect(on(2)).toBe(false);
    f.monitor.subscribe("tab");
    f.monitor.subscribe("off");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(on(2)).toBe(false);
  });

  it("gives tab samples each guest's lateness: measuring, its last report, a silent guest's bound, not-reported without a probe", async () => {
    const f = setup();
    f.monitor.running(true);
    f.monitor.subscribe("footer");
    expect(f.posts.at(-1)!.processes.every((row) => row.late === undefined)).toBe(true);
    f.monitor.subscribe("tab");
    const started = Date.now();
    const lateness = f.lateness(1)!;
    lateness.set("g1:p1", { since: started });
    lateness.set("g1:p1.t1", { since: started });
    const late = () =>
      Object.fromEntries(f.monitor.sample().processes.map((row) => [row.key, row.late]));
    expect(late()).toEqual({
      "g1:p1": { missing: "measuring" },
      "g1:p1.t1": { missing: "measuring" },
      page: { missing: "not-reported" },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    lateness.set("g1:p1", { since: started, worstMs: 12, at: Date.now() });
    expect(late()["g1:p1"]).toEqual({ value: { ms: 12, atLeast: false }, at: Date.now() });
    // The thread never reported: 4.5 s after its start its timer is at least 2.45 s late.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(late()["g1:p1.t1"]).toEqual({
      value: { ms: 4_500 - 2_050, atLeast: true },
      at: Date.now(),
    });
    expect(late()["g1:p1"]).toEqual({ value: { ms: 12, atLeast: false }, at: started + 2_000 });
    expect(latenessFigure(undefined, Date.now())).toEqual({ missing: "measuring" });
  });
});
