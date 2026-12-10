// Dyad's tests of its machine collector (`src/utils/system_resource_usage.test.ts` at
// dyad-sh/dyad@bc4f2af5c873, Apache-2.0; see third-party/dyad/NOTICE.md), ported with the collector:
// the cases of the branches Karst keeps (CPU deltas, Linux `/proc/meminfo`, the shared sample and
// the os fallback). The macOS and Windows cases are not ported, as those branches are not.
import { describe, expect, it, vi } from "vitest";
import {
  calculateSystemCpuPercent,
  createSystemResourceCollector,
  parseLinuxResourceMemory,
} from "../src/system-resource-usage.js";

const core = (idle: number, user: number) => ({
  model: "CPU",
  speed: 1000,
  times: { idle, user, nice: 0, sys: 0, irq: 0 },
});
const gib = 1024 ** 3;
function dependencies(platform: NodeJS.Platform = "linux") {
  return {
    platform,
    cpus: vi.fn(() => [core(100, 100), core(100, 100)]),
    totalmem: () => 16 * gib,
    freemem: () => 4 * gib,
    readFile: vi.fn(
      async () =>
        "MemTotal: 16777216 kB\nMemAvailable: 4194304 kB\nCommitted_AS: 20971520 kB\nCommitLimit: 25165824 kB\nSwapTotal: 2097152 kB\nSwapFree: 1048576 kB\n",
    ),
    now: vi.fn(() => 0),
  };
}

describe("system-wide resource usage", () => {
  it("normalizes CPU across cores and rejects missing/reset samples", () => {
    expect(calculateSystemCpuPercent([core(0, 0), core(0, 0)], [core(100, 0), core(0, 100)])).toBe(
      50,
    );
    expect(calculateSystemCpuPercent([], [core(10, 10)])).toBeNull();
    expect(calculateSystemCpuPercent([core(100, 10)], [core(10, 20)])).toBeNull();
    expect(calculateSystemCpuPercent([core(0, 0)], [core(0, 0)])).toBeNull();
  });

  it.each(["\n", "\r\n"])(
    "reads Linux used RAM excluding available cache and keeps commit above RAM (%j)",
    (newline) => {
      const memory = parseLinuxResourceMemory(
        [
          "MemTotal: 1000 kB",
          "MemAvailable: 400 kB",
          "Committed_AS: 2000 kB",
          "CommitLimit: 1800 kB",
        ].join(newline),
      );
      expect(memory).toMatchObject({
        totalBytes: 1024000,
        usedBytes: 614400,
        committedBytes: 2048000,
        commitLimitBytes: 1843200,
      });
    },
  );

  it("shares in-flight and cached samples across windows, then samples CPU deltas", async () => {
    const deps = dependencies();
    const collect = createSystemResourceCollector(deps);
    const first = collect();
    expect(collect()).toBe(first);
    expect((await first).cpu.usedPercent).toBeNull();
    await collect();
    expect(deps.readFile).toHaveBeenCalledTimes(1);
    deps.now.mockReturnValue(5000);
    deps.cpus.mockReturnValue([core(150, 150), core(150, 150)]);
    expect((await collect()).cpu.usedPercent).toBe(50);
    expect(deps.readFile).toHaveBeenCalledTimes(2);
  });

  it("falls back honestly when OS counters fail and retries next sample", async () => {
    const deps = dependencies();
    deps.readFile.mockRejectedValueOnce(new Error("not available"));
    const collect = createSystemResourceCollector(deps);
    expect((await collect()).memory).toMatchObject({
      source: "fallback",
      usedBytes: 12 * gib,
      committedBytes: null,
    });
    deps.now.mockReturnValue(5000);
    expect((await collect()).memory.source).toBe("linux");
  });

  it("expires shared samples before the next two-second poll", async () => {
    const deps = dependencies();
    const collect = createSystemResourceCollector(deps);
    await collect();
    deps.now.mockReturnValue(999);
    await collect();
    expect(deps.readFile).toHaveBeenCalledTimes(1);
    deps.now.mockReturnValue(1900);
    expect((await collect()).sampledAt).toBe(1900);
    expect(deps.readFile).toHaveBeenCalledTimes(2);
  });
});
