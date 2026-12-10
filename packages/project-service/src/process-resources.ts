/**
 * Authoring's answer to serving's `resources` request (`runtime-boundary.ts`, Helm's Resources tab on
 * the Node runtime): the processes authoring started, each with its cumulative CPU time and resident
 * memory as read now. Each live host child answers its own `resources` line, and each live checker
 * process is read from `/proc/<pid>` on Linux and is `not-reported` elsewhere, each within
 * {@link PROCESS_RESOURCES_ANSWER_MS}. Serving turns two readings into a CPU share
 * (`project-resources.ts`).
 */
import { readFile } from "node:fs/promises";
import { liveLspServers, type LiveLspServerV1 } from "@karst/ts-checker";

import { localProcessHostResources } from "./local-process-lifecycle.js";
import {
  answerWithin,
  PROCESS_RESOURCES_ANSWER_MS,
  readingClock,
  type ProcessCountersV1,
  type ProcessReadingRowV1,
} from "./process-readings.js";

/**
 * Linux reports `/proc` CPU times in clock ticks of `USER_HZ`, which the kernel's user ABI fixes at
 * 100 on every architecture Node runs on there.
 */
const USER_HZ = 100;

/** The CPU time, in microseconds, of a `/proc/<pid>/stat` line: `utime` plus `stime`, every thread. */
export function procStatCpuMicros(text: string): number {
  // `pid (comm) state ppid ...`: comm may hold spaces and parentheses, so fields count from the last `)`.
  const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
  const ticks = Number(fields[11]) + Number(fields[12]);
  if (!Number.isSafeInteger(ticks) || ticks < 0) throw new TypeError("/proc stat is malformed");
  return (ticks * 1_000_000) / USER_HZ;
}

/** The resident set size, in bytes, of a `/proc/<pid>/status` file. */
export function procStatusRssBytes(text: string): number {
  const match = /^VmRSS:\s+(\d+) kB$/mu.exec(text);
  if (match === null) throw new TypeError("/proc status has no VmRSS");
  return Number(match[1]) * 1024;
}

async function procCounters(processId: number): Promise<ProcessCountersV1> {
  const [stat, status] = await Promise.all([
    readFile(`/proc/${String(processId)}/stat`, "utf8"),
    readFile(`/proc/${String(processId)}/status`, "utf8"),
  ]);
  return { cpuMicros: procStatCpuMicros(stat), rssBytes: procStatusRssBytes(status) };
}

export interface CheckerResourcesOptionsV1 {
  readonly platform?: NodeJS.Platform;
  readonly servers?: () => readonly LiveLspServerV1[];
  readonly read?: (processId: number) => Promise<ProcessCountersV1>;
  readonly timeoutMs?: number;
}

/**
 * The checker processes this thread started that still run, read from `/proc` on Linux. A read
 * that fails is `not-reported` with a fixed detail that names no path: `exited` when the process is
 * gone, else `unreadable`.
 */
export async function checkerResources(
  options: CheckerResourcesOptionsV1 = {},
): Promise<ProcessReadingRowV1[]> {
  const {
    platform = process.platform,
    servers = liveLspServers,
    read = procCounters,
    timeoutMs = PROCESS_RESOURCES_ANSWER_MS,
  } = options;
  return Promise.all(
    servers().map(async (server): Promise<ProcessReadingRowV1> => {
      const row = {
        key: `checker-${String(server.launch)}`,
        label: `Type checker (${server.label})`,
      };
      const missing = (detail: string): ProcessReadingRowV1 => ({
        ...row,
        reading: { missing: "not-reported", detail },
      });
      if (platform !== "linux") return missing("read on Linux only");
      try {
        const counters = await answerWithin(read(server.processId), timeoutMs);
        return counters === undefined
          ? missing(`no answer within ${String(timeoutMs)} ms`)
          : { ...row, reading: { ...counters, readAt: readingClock() } };
      } catch (error) {
        const code = (error as { readonly code?: unknown } | null)?.code;
        return missing(code === "ENOENT" || code === "ESRCH" ? "exited" : "unreadable");
      }
    }),
  );
}

/** Every process authoring started for the project at `karstDirectory`: its host children, then its checkers. */
export async function authoringProcessResources(
  karstDirectory: string,
): Promise<ProcessReadingRowV1[]> {
  const [hosts, checkers] = await Promise.all([
    localProcessHostResources(karstDirectory, PROCESS_RESOURCES_ANSWER_MS),
    checkerResources(),
  ]);
  return [...hosts, ...checkers];
}
