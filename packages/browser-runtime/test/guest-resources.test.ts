// A guest's resource readings: the memory readers over the page's pushed figure (`builtins/memory.ts`,
// `v8.getHeapStatistics()`) and the lateness probe (`guest/lateness.ts`). The page side is
// `harness/test/resource-monitor.test.ts`; the real Workers run in `karstbox-journey.test.ts`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLatenessProbe, LATENESS_INTERVAL_MS } from "../src/node/guest/lateness.js";

type Memory = typeof import("../src/node/guest/builtins/memory.js");
type V8 = { getHeapStatistics(): Record<string, number>; queryObjects(): unknown };

/** Fresh module state: no figure pushed yet. */
async function readers(): Promise<{ memory: Memory; v8: V8 }> {
  vi.resetModules();
  const memory = await import("../src/node/guest/builtins/memory.js");
  const v8 = (await import("../src/node/guest/builtins/v8.js")).default as unknown as V8;
  return { memory, v8 };
}

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Every fraction code commonly draws from these readers, each expected within 0 to 1. */
function fractions({ memory, v8 }: { memory: Memory; v8: V8 }): Record<string, number> {
  const usage = memory.memoryUsage();
  const heap = v8.getHeapStatistics();
  const total = memory.totalMemory();
  const free = memory.freeMemory();
  return {
    "heapUsed / heapTotal": usage.heapUsed / usage.heapTotal,
    "heapUsed / rss": usage.heapUsed / usage.rss,
    "heapTotal / rss": usage.heapTotal / usage.rss,
    "total_physical_size / rss": heap.total_physical_size! / usage.rss,
    "rss / totalmem": usage.rss / total,
    "freemem / totalmem": free / total,
    "(totalmem - freemem) / totalmem": (total - free) / total,
    "used_heap_size / heap_size_limit": heap.used_heap_size! / heap.heap_size_limit!,
    "total_heap_size / heap_size_limit": heap.total_heap_size! / heap.heap_size_limit!,
    "total_available_size / heap_size_limit": heap.total_available_size! / heap.heap_size_limit!,
    "availableMemory / heap_size_limit": memory.availableMemory() / heap.heap_size_limit!,
    "rss / maxRSS": usage.rss / (memory.maxResidentSetKb() * 1024),
  };
}

describe("guest memory readers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keep every fraction within 0 to 1, before a push and for every measured figure", async () => {
    const figures = [
      undefined,
      // The receipt's idle authoring thread (rm2-3-C), its process's sum and the page's limit.
      { rss: 1_498_455_275, heapUsed: 1_375_068_519, heapLimit: 4_395_630_592 },
      // A small Worker: heapUsed far below the fallback's total.
      { rss: 30 * MIB, heapUsed: 24 * MIB, heapLimit: 4_395_630_592 },
      // Measured bytes past the page's limit (ArrayBuffers count) and past the device's memory.
      { rss: 12 * GIB, heapUsed: 5 * GIB, heapLimit: 4_395_630_592 },
      // No limit from the page.
      { rss: 3 * GIB, heapUsed: 3 * GIB },
    ];
    for (const deviceMemory of [undefined, 0.25, 8])
      for (const figure of figures) {
        vi.stubGlobal("navigator", deviceMemory === undefined ? {} : { deviceMemory });
        const current = await readers();
        if (figure !== undefined) current.memory.setMeasuredMemory(figure);
        for (const [name, value] of Object.entries(fractions(current)))
          expect(
            value >= 0 && value <= 1,
            `${name} = ${value} for ${JSON.stringify({ deviceMemory, figure })}`,
          ).toBe(true);
      }
  });

  it("report the pushed figure: rss the process's sum, heapUsed the Worker's own, maxRSS the largest", async () => {
    const { memory, v8 } = await readers();
    expect(memory.memoryUsage()).toEqual({
      rss: 512 * MIB,
      heapTotal: 512 * MIB,
      heapUsed: 256 * MIB,
      external: 0,
      arrayBuffers: 0,
    });
    memory.setMeasuredMemory({ rss: 1_498_455_275, heapUsed: 1_375_068_519, heapLimit: 4 * GIB });
    expect(memory.memoryUsage()).toEqual({
      rss: 1_498_455_275,
      heapTotal: 1_375_068_519,
      heapUsed: 1_375_068_519,
      external: 0,
      arrayBuffers: 0,
    });
    expect(memory.residentSetSize()).toBe(1_498_455_275);
    expect(memory.availableMemory()).toBe(4 * GIB - 1_375_068_519);
    expect(v8.getHeapStatistics()).toMatchObject({
      used_heap_size: 1_375_068_519,
      total_heap_size: 1_375_068_519,
      heap_size_limit: 4 * GIB,
    });
    // heapTotal is the fallback's where the process's rss holds it, and never above rss.
    memory.setMeasuredMemory({ rss: 100 * MIB, heapUsed: 40 * MIB, heapLimit: 4 * GIB });
    expect(memory.memoryUsage()).toMatchObject({ rss: 100 * MIB, heapTotal: 100 * MIB });
    memory.setMeasuredMemory({ rss: 900 * MIB, heapUsed: 40 * MIB, heapLimit: 4 * GIB });
    expect(memory.memoryUsage()).toMatchObject({ rss: 900 * MIB, heapTotal: 512 * MIB });
    expect(memory.maxResidentSetKb()).toBe(Math.ceil(1_498_455_275 / 1024));
    // Every other `node:v8` member still refuses.
    expect(() => v8.queryObjects()).toThrow(/KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE/u);
  });

  it("drop an impossible or unknown push and keep the previous figure", async () => {
    const { memory } = await readers();
    const kept = { rss: 200 * MIB, heapUsed: 100 * MIB, heapLimit: 4 * GIB };
    memory.setMeasuredMemory(kept);
    for (const bad of [
      null,
      [kept.rss, kept.heapUsed],
      { ...kept, external: 0 },
      { ...kept, heapUsed: kept.rss + 1 },
      { ...kept, rss: 0 },
      { ...kept, rss: Number.NaN },
      { ...kept, heapUsed: -1 },
      { ...kept, heapLimit: 0 },
      { rss: "200", heapUsed: 100 },
    ])
      memory.setMeasuredMemory(bad);
    expect(memory.memoryUsage()).toMatchObject({ rss: kept.rss, heapUsed: kept.heapUsed });
  });
});

describe("guest lateness probe", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function probe() {
    const reports: number[] = [];
    let ticks = 0;
    const lateness = createLatenessProbe({
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
      report: (worstMs) => reports.push(worstMs),
      onTick: () => (ticks += 1),
    });
    return { lateness, reports, ticks: () => ticks };
  }

  it("runs one timer from start to stop, reports every 2 s, and holds none after stop", async () => {
    const { lateness, reports, ticks } = probe();
    expect(vi.getTimerCount()).toBe(0);
    lateness.start();
    lateness.start();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(ticks()).toBe(4_000 / LATENESS_INTERVAL_MS);
    expect(reports).toEqual([0, 0]);
    lateness.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect([ticks(), reports.length]).toEqual([80, 2]);
    lateness.start();
    expect(vi.getTimerCount()).toBe(1);
    lateness.stop();
    lateness.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a blocked loop's lateness at the first tick after it", async () => {
    const { lateness, reports } = probe();
    lateness.start();
    await vi.advanceTimersByTimeAsync(500);
    // The loop is blocked for 3.1 s: the clock moves and no timer fires until it ends.
    vi.setSystemTime(Date.now() + 3_100);
    vi.advanceTimersToNextTimer();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toBeGreaterThanOrEqual(3_000);
    // The next window starts again from zero.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reports[1]).toBe(0);
    lateness.stop();
  });
});
