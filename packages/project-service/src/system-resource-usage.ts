// Dyad's machine collector, ported from `src/utils/system_resource_usage.ts` at
// dyad-sh/dyad@bc4f2af5c873 (Apache-2.0: the file lies outside `src/pro/`; see
// `third-party/dyad/NOTICE.md` and its LICENSE). Verbatim where it applies: the CPU delta over every
// logical CPU, `/proc/meminfo` on Linux and `os.totalmem()`/`os.freemem()` elsewhere. Not ported:
// the Windows helper and the macOS `vm_stat` branch (with the `command` and `windowsMemory`
// dependencies they read), which the resource monitor's design leaves to the fallback. Dyad's zod
// `SystemResourceUsage` schema is written here as its type.
import os from "node:os";
import { readFile } from "node:fs/promises";

export interface SystemResourceUsage {
  sampledAt: number;
  platform: string;
  cpu: { logicalCores: number; usedPercent: number | null };
  memory: {
    totalBytes: number;
    usedBytes: number;
    committedBytes: number | null;
    commitLimitBytes: number | null;
    compressedBytes: number | null;
    swapUsedBytes: number | null;
    source: "linux" | "fallback";
  };
}

type Memory = SystemResourceUsage["memory"];
type CpuTimes = ReturnType<typeof os.cpus>;

/** All logical CPUs, normalized so 100% means the entire machine is busy. */
export function calculateSystemCpuPercent(previous: CpuTimes, current: CpuTimes) {
  if (!previous.length || previous.length !== current.length) return null;
  let idle = 0;
  let total = 0;
  for (let i = 0; i < current.length; i++) {
    for (const key of ["user", "nice", "sys", "idle", "irq"] as const) {
      const delta = current[i]!.times[key] - previous[i]!.times[key];
      if (delta < 0) return null;
      total += delta;
      if (key === "idle") idle += delta;
    }
  }
  return total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : null;
}

export function parseLinuxResourceMemory(text: string): Partial<Memory> {
  const fields = new Map<string, number>();
  for (const match of text.matchAll(/^(\w+):\s+(\d+)\s+kB\s*$/gm)) {
    fields.set(match[1]!, Number(match[2]) * 1024);
  }
  const total = fields.get("MemTotal");
  const available = fields.get("MemAvailable");
  if (!total || available === undefined || available > total)
    throw new Error("Invalid /proc/meminfo");
  return {
    source: "linux",
    totalBytes: total,
    usedBytes: total - available,
    committedBytes: fields.get("Committed_AS") ?? null,
    commitLimitBytes: fields.get("CommitLimit") ?? null,
    swapUsedBytes:
      fields.has("SwapTotal") && fields.has("SwapFree")
        ? Math.max(0, fields.get("SwapTotal")! - fields.get("SwapFree")!)
        : null,
  };
}

export function createSystemResourceCollector(
  deps = {
    platform: process.platform,
    cpus: os.cpus,
    totalmem: os.totalmem,
    freemem: os.freemem,
    readFile: (path: string) => readFile(path, "utf8"),
    now: Date.now,
  },
) {
  let previousCpus: CpuTimes = [];
  let cached: SystemResourceUsage | undefined;
  let pending: Promise<SystemResourceUsage> | undefined;

  async function collect(): Promise<SystemResourceUsage> {
    const cpus = deps.cpus();
    const usedPercent = calculateSystemCpuPercent(previousCpus, cpus);
    previousCpus = cpus;
    const total = deps.totalmem();
    const memory: Memory = {
      totalBytes: total,
      usedBytes: Math.max(0, total - deps.freemem()),
      committedBytes: null,
      commitLimitBytes: null,
      compressedBytes: null,
      swapUsedBytes: null,
      source: "fallback",
    };
    try {
      if (deps.platform === "linux") {
        Object.assign(memory, parseLinuxResourceMemory(await deps.readFile("/proc/meminfo")));
      }
    } catch {
      // OS counters are optional; retain physical RAM and explicitly mark the fallback.
    }
    cached = {
      sampledAt: deps.now(),
      platform: deps.platform,
      cpu: { logicalCores: cpus.length, usedPercent },
      memory,
    };
    return cached;
  }

  return () => {
    if (pending) return pending;
    // Share one bounded sample across windows and avoid repeated OS subprocesses.
    if (cached && deps.now() - cached.sampledAt < 1000) return Promise.resolve(cached);
    pending = collect().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
