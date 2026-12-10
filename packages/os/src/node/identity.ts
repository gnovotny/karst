import { execFile, execFileSync } from "node:child_process";
import { constants, readFileSync, realpathSync, statSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import type { HostNetworkFacts, ProcessIdentity, ProcessIdentityRecord } from "../index.js";

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function gone(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ESRCH";
}

/** Field 22 of `/proc/<pid>/stat` (start time), counted after the parenthesized command name. */
export function processStatStartTime(source: string): string {
  const close = source.lastIndexOf(")");
  if (close < 0) throw new TypeError("process stat identity is malformed");
  const value = source
    .slice(close + 2)
    .trim()
    .split(/\s+/u)[19];
  if (value === undefined || !/^\d+$/u.test(value)) {
    throw new TypeError("process stat start time is malformed");
  }
  return value;
}

function record(
  processId: number,
  startTime: string,
  executablePath: string,
  executable: { readonly dev: number; readonly ino: number; readonly mode: number },
): ProcessIdentityRecord {
  return Object.freeze({
    processId,
    startTime,
    executable: Object.freeze({
      path: basename(executablePath),
      identity: Object.freeze({
        dev: executable.dev,
        ino: executable.ino,
        mode: executable.mode & constants.S_IFMT,
      }),
    }),
  });
}

/** The `/proc` reads `processIdentityOf` makes; a test substitutes them to order a race. */
export interface ProcessIdentityReads {
  readonly stat: (path: string) => Promise<string>;
  readonly exePath: (path: string) => Promise<string>;
  readonly exe: (path: string) => Promise<{ dev: number; ino: number; mode: number }>;
}

const PROC_READS: ProcessIdentityReads = Object.freeze({
  stat: (path: string) => readFile(path, "utf8"),
  exePath: (path: string) => realpath(path),
  exe: (path: string) => stat(path),
});

/** Reads of one `of` when the exe link answers EACCES. */
const EXE_ACCESS_ATTEMPTS = 3;

/**
 * `ProcessIdentity.of`. A process reaped while its exe link is read answers EACCES, not ENOENT:
 * Linux checks access on a `/proc/<pid>` entry whose task is already gone (`proc_fd_access_allowed`).
 * So EACCES reads the whole record again: a reaped pid then answers ENOENT (null), a live one its
 * record, which callers compare as any other. An exe link that stays unreadable is a real refusal.
 */
export async function processIdentityOf(
  processId: number,
  reads: ProcessIdentityReads = PROC_READS,
): Promise<ProcessIdentityRecord | null> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const [statSource, executablePath, executable] = await Promise.all([
        reads.stat(`/proc/${processId}/stat`),
        reads.exePath(`/proc/${processId}/exe`),
        reads.exe(`/proc/${processId}/exe`),
      ]);
      return record(processId, processStatStartTime(statSource), executablePath, executable);
    } catch (error) {
      if (gone(error)) return null;
      if (errorCode(error) !== "EACCES" || attempt === EXE_ACCESS_ATTEMPTS) throw error;
    }
  }
}

const procProcessIdentity: ProcessIdentity = Object.freeze({
  self(): ProcessIdentityRecord | null {
    let statSource: string;
    let executablePath: string;
    let executable: ReturnType<typeof statSync>;
    try {
      statSource = readFileSync("/proc/self/stat", "utf8");
      executablePath = realpathSync("/proc/self/exe");
      executable = statSync("/proc/self/exe");
    } catch (error) {
      if (gone(error)) return null;
      throw error;
    }
    return record(process.pid, processStatStartTime(statSource), executablePath, executable);
  },
  of: (processId: number) => processIdentityOf(processId),
  async startTime(processId: number): Promise<string | null> {
    let statSource: string;
    try {
      statSource = await readFile(`/proc/${processId}/stat`, "utf8");
    } catch (error) {
      if (gone(error)) return null;
      throw error;
    }
    return processStatStartTime(statSource);
  },
  async commandLine(processId: number): Promise<readonly string[] | null> {
    try {
      const bytes = await readFile(`/proc/${processId}/cmdline`);
      return Object.freeze(bytes.toString("utf8").split("\0").filter(Boolean));
    } catch (error) {
      if (gone(error)) return null;
      throw error;
    }
  },
});

/**
 * `ps` as the darwin identity runs it. `null` is `ps` exiting 1 with no output on either stream:
 * no such process. A usage error also exits 1, but says so on stderr.
 */
export interface PsCommand {
  run(args: readonly string[]): Promise<string | null>;
  runSync(args: readonly string[]): string | null;
}

function psAbsent(error: unknown): null {
  const failed = error as {
    status?: unknown;
    code?: unknown;
    stdout?: string | Buffer;
    stderr?: string | Buffer;
  };
  if (
    (failed.status ?? failed.code) === 1 &&
    (failed.stdout ?? "").toString().trim() === "" &&
    (failed.stderr ?? "").toString().trim() === ""
  )
    return null;
  throw error;
}

/**
 * `ps`'s environment: `LC_TIME=C` and `TZ=UTC0` give `lstart` one fixed format, so every caller
 * reads the same start time whatever its own locale and zone; `LC_CTYPE=UTF-8` keeps non-ASCII
 * bytes in `comm` and `args` as they are (under `C`, macOS `ps` escapes them with `strvis`). An
 * inherited `LC_ALL` would override both, so it is dropped.
 */
export function psEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { LC_ALL: _overridden, ...env } = base;
  return { ...env, LC_TIME: "C", LC_CTYPE: "UTF-8", TZ: "UTC0" };
}

export function psCommand(path = "/bin/ps"): PsCommand {
  const env = psEnvironment(process.env);
  return Object.freeze({
    run: (args: readonly string[]): Promise<string | null> =>
      new Promise((resolve, reject) => {
        execFile(path, args, { env, encoding: "utf8" }, (error, stdout, stderr) => {
          if (error === null) resolve(stdout);
          else {
            try {
              resolve(psAbsent(Object.assign(error, { stdout, stderr })));
            } catch (failure) {
              reject(failure as Error);
            }
          }
        });
      }),
    runSync(args: readonly string[]): string | null {
      try {
        return execFileSync(path, args, {
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        return psAbsent(error);
      }
    },
  });
}

/** What macOS `ps` prints as a zombie's `comm` and `args`. */
const DEFUNCT = "<defunct>";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LSTART =
  /^\s*[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})(?:\s+(\S.*?))?\s*$/u;

/**
 * One `ps -o lstart=[,comm=]` line under `LC_TIME=C TZ=UTC0`: the start time as epoch seconds
 * (decimal), and the rest of the line (`comm`) when present.
 */
export function parsePsStart(line: string): { readonly startTime: string; readonly rest?: string } {
  const match = LSTART.exec(line);
  const month = match === null ? -1 : MONTHS.indexOf(match[1]!);
  if (match === null || month < 0) throw new TypeError("ps start time is malformed");
  const [, , day, hours, minutes, seconds, year, rest] = match;
  const startTime = String(
    Date.UTC(Number(year), month, Number(day), Number(hours), Number(minutes), Number(seconds)) /
      1000,
  );
  return rest === undefined ? { startTime } : { startTime, rest };
}

/**
 * macOS has no `/proc`. `ps` reads the start time (whole seconds, compared only for equality),
 * the executable path (`comm`, resolved and stat'ed) and the command line. `args` joins argv with
 * spaces, so its split is exact only for elements without whitespace: on macOS `karst create` and
 * `karst start` refuse a project path containing whitespace. Each read spawns `ps`. Reads happen
 * when a process is launched, stopped or recovered, so an edit that relaunches a host child pays
 * them; a steady reconcile reads none (PGlite liveness uses signal 0).
 */
export function darwinProcessIdentity(ps: PsCommand = psCommand()): ProcessIdentity {
  const startTime = async (processId: number): Promise<string | null> => {
    const output = await ps.run(["-o", "lstart=", "-p", String(processId)]);
    return output === null ? null : parsePsStart(output).startTime;
  };
  return Object.freeze({
    self(): ProcessIdentityRecord | null {
      const output = ps.runSync(["-o", "lstart=", "-p", String(process.pid)]);
      if (output === null) return null;
      const executablePath = realpathSync(process.execPath);
      return record(
        process.pid,
        parsePsStart(output).startTime,
        executablePath,
        statSync(executablePath),
      );
    },
    async of(processId: number): Promise<ProcessIdentityRecord | null> {
      const output = await ps.run(["-ww", "-o", "lstart=,comm=", "-p", String(processId)]);
      if (output === null) return null;
      const { startTime: started, rest } = parsePsStart(output);
      // A zombie has no executable, as `/proc/<pid>/exe` answers ENOENT for one on Linux.
      if (rest === DEFUNCT) return null;
      if (rest === undefined || !isAbsolute(rest)) {
        throw new TypeError("ps executable path is not absolute");
      }
      try {
        const executablePath = await realpath(rest);
        return record(processId, started, executablePath, await stat(executablePath));
      } catch (error) {
        if (!gone(error)) throw error;
        // A running process whose executable was deleted (`brew upgrade node`) is not absent:
        // only a process gone or replaced since the first read is.
        if ((await startTime(processId)) === started) throw error;
        return null;
      }
    },
    startTime,
    async commandLine(processId: number): Promise<readonly string[] | null> {
      const output = await ps.run(["-ww", "-o", "args=", "-p", String(processId)]);
      if (output === null || output.trim() === DEFUNCT) return null;
      return Object.freeze(output.split(/\s+/u).filter(Boolean));
    },
  });
}

/** `/proc` on Linux, `ps` on macOS. */
export function createNodeProcessIdentity(
  platform: NodeJS.Platform = process.platform,
): ProcessIdentity {
  return platform === "darwin" ? darwinProcessIdentity() : procProcessIdentity;
}

export const nodeProcessIdentity: ProcessIdentity = createNodeProcessIdentity();

export const nodeHostNetworkFacts: HostNetworkFacts = Object.freeze({
  nodeEgress: true,
});
