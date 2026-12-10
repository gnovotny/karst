// The browser runtime's ProcessLauncher, ChildChannels and ProcessIdentity.
//
// A launched process is browser-node's own `ChildProcess` (`browser-node/runtime`'s `spawn`, the
// guest `child_process.spawn` with the launch data added): its pid comes from the shared counter
// when `spawn` returns, its stdio streams are Node streams, and it holds this process alive until
// it closes. The launcher adds the child's launch channels, shared-memory rings that travel as the
// launch data; the page closes ring ends when either side exits.
import type { EventEmitter } from "node:events";
import { constants, statSync, type Stats } from "node:fs";
import { basename } from "node:path";
import type { Readable, Writable } from "node:stream";

import type {
  ChildChannels,
  LaunchChannelLayout,
  LaunchInput,
  LaunchedProcess,
  ProcessExitState,
  ProcessIdentity,
  ProcessIdentityRecord,
  ProcessLauncher,
} from "@karst/os";
import {
  createSharedChannelSet,
  sharedChildChannels,
  type SharedByteChannelHold,
} from "@karst/os/shared-channel";

import { deliverableSignal, type BrowserProcess, type ProcessSignal } from "../../web/protocol.js";
import { browserProcess } from "./broker.js";
import { hold } from "./hold.js";

/** The `ChildProcess` members the launcher reads. */
export interface SpawnedChild extends EventEmitter {
  readonly pid: number | undefined;
  /** The start time the page records for the child. */
  readonly startTime: string | undefined;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  kill(signal: ProcessSignal): boolean;
}

export interface SpawnOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly stdio: readonly ("pipe" | "ignore")[];
}

/** What the browser process seams read from the current process. Tests inject their own. */
export interface ProcessContext {
  /** browser-node's `spawn`, which carries `extension.data` to the page as the launch data. */
  spawn(
    file: string,
    args: readonly string[],
    options: SpawnOptions,
    extension: { readonly data: unknown },
  ): SpawnedChild;
  process(): Pick<BrowserProcess, "pid" | "startTime" | "channels">;
  /** Holds the event loop while a ring waits; defaults to `hold`. */
  readonly hold?: SharedByteChannelHold;
}

const processContext: ProcessContext = Object.freeze({
  spawn: (...args: Parameters<ProcessContext["spawn"]>) =>
    (
      process.getBuiltinModule("browser-node/runtime") as unknown as Pick<ProcessContext, "spawn">
    ).spawn(...args),
  process: browserProcess,
});

export type RuntimeRefusal = Error & {
  readonly code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE";
  readonly fault: "system";
  readonly params: Readonly<{
    component: "browser-node-layer";
    reason: "spawn-option-unavailable";
    subject: string;
  }>;
  readonly repair: Readonly<{ id: "report-system-fault"; params: RuntimeRefusal["params"] }>;
};

/** KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: a launch or Worker option the browser runtime cannot honor is refused, not ignored. */
export function spawnOptionUnavailable(subject: string): RuntimeRefusal {
  const params = Object.freeze({
    component: "browser-node-layer" as const,
    reason: "spawn-option-unavailable" as const,
    subject,
  });
  return Object.assign(
    new Error(
      `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide spawn option ${subject}`,
    ),
    {
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" as const,
      fault: "system" as const,
      params,
      repair: Object.freeze({ id: "report-system-fault" as const, params }),
    },
  );
}

const LAUNCH_FIELDS = new Set([
  "program",
  "args",
  "layout",
  "omit",
  "stdin",
  "stdout",
  "stderr",
  "cwd",
  "env",
]);
const PROGRAM_FIELDS = new Set(["kind", "path"]);
const STDIO_MODES = new Set(["pipe", "ignore"]);

function admitLaunchInput(input: LaunchInput): void {
  for (const key of Object.keys(input)) {
    if (!LAUNCH_FIELDS.has(key)) throw spawnOptionUnavailable(`launch input ${key}`);
  }
  for (const key of Object.keys(input.program)) {
    if (!PROGRAM_FIELDS.has(key)) throw spawnOptionUnavailable(`launch program ${key}`);
  }
  if (input.program.kind !== "runtime-script") {
    throw spawnOptionUnavailable(`launch program kind ${String(input.program.kind)}`);
  }
  for (const name of ["stdin", "stdout", "stderr"] as const) {
    const mode = input[name];
    if (mode !== undefined && !STDIO_MODES.has(mode))
      throw spawnOptionUnavailable(`${name} ${String(mode)}`);
  }
}

function checkedLayout(layout: LaunchChannelLayout, omitted: ReadonlySet<string>): void {
  const names = new Set<string>();
  for (const spec of layout) {
    if (names.has(spec.name))
      throw new TypeError(`launch channel ${JSON.stringify(spec.name)} is duplicated`);
    names.add(spec.name);
  }
  for (const name of omitted) {
    if (!names.has(name))
      throw new TypeError(`omitted launch channel ${JSON.stringify(name)} is not in the layout`);
  }
}

/** Signals the page delivers. Any other is refused here rather than posted and refused late. */
function processSignal(signal: NodeJS.Signals): ProcessSignal {
  const name = deliverableSignal(signal);
  if (name === undefined || name === 0) throw spawnOptionUnavailable(`signal ${String(signal)}`);
  return name;
}

function fileIdentity(
  file: Pick<Stats, "dev" | "ino" | "mode">,
): ProcessIdentityRecord["executable"]["identity"] {
  return Object.freeze({ dev: file.dev, ino: file.ino, mode: file.mode & constants.S_IFMT });
}

function waitFor(exit: Promise<ProcessExitState>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    exit.then(() => true),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

interface RosterEntry {
  readonly identity: ProcessIdentityRecord;
  readonly commandLine: readonly string[];
  readonly kill: (signal: NodeJS.Signals) => boolean;
}

function failedLaunch(error: Error): LaunchedProcess {
  const state: ProcessExitState = Object.freeze({ code: null, signal: null, error });
  const exit = Promise.resolve(state);
  const absent = (name: string): never => {
    throw new TypeError(`launch channel ${JSON.stringify(name)} was not created`);
  };
  return Object.freeze({
    processId: undefined,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    writable: absent,
    readable: absent,
    exitState: () => state,
    exit,
    kill: () => false,
    terminate: async () => state,
  });
}

/**
 * One launcher and identity per process: the identity answers for this process and for the
 * children this launcher started (the roster); `of` and `signal` reach nothing else.
 */
export function createProcessRuntime(context: ProcessContext = processContext): {
  readonly launcher: ProcessLauncher;
  readonly identity: ProcessIdentity;
} {
  const roster = new Map<number, RosterEntry>();
  const holdLoop = context.hold ?? hold;

  function launch(input: LaunchInput): LaunchedProcess {
    admitLaunchInput(input);
    const layout = input.layout ?? [];
    const omitted = new Set(input.omit ?? []);
    checkedLayout(layout, omitted);
    const path = input.program.path;
    let file: Stats;
    try {
      file = statSync(path);
    } catch (error) {
      return failedLaunch(error as Error);
    }
    const set = createSharedChannelSet(layout, [...omitted], { hold: holdLoop });
    const argv = Object.freeze([process.execPath, path, ...input.args]);
    const child = context.spawn(
      process.execPath,
      argv.slice(1),
      {
        cwd: input.cwd,
        env: input.env,
        stdio: [input.stdin ?? "ignore", input.stdout ?? "ignore", input.stderr ?? "ignore"],
      },
      { data: { channels: set.init } },
    );
    const processId = child.pid;

    let state: ProcessExitState | undefined;
    let failure: Error | undefined;
    let resolveExit!: (state: ProcessExitState) => void;
    const exit = new Promise<ProcessExitState>((resolve) => {
      resolveExit = resolve;
    });
    const finish = (next: ProcessExitState): void => {
      if (state !== undefined) return;
      state = Object.freeze(next);
      if (processId !== undefined) roster.delete(processId);
      // The page closes the child's ring ends too; closing them here also covers a launch the
      // page refused, and both are idempotent.
      set.childExited();
      resolveExit(state);
    };
    // A coded exit failure arrives as `error` just before `exit`; a refused launch is `error`, then
    // `close` with no `exit`.
    child.on("error", (error: Error) => {
      failure ??= error;
    });
    child.on("exit", (code: number | null, signal: string | null) =>
      finish(failure === undefined ? { code, signal } : { code, signal, error: failure }),
    );
    child.on("close", () =>
      finish({ code: null, signal: null, error: failure ?? new Error("child closed before exit") }),
    );

    const kill = (signal: NodeJS.Signals): boolean => {
      const delivered = processSignal(signal);
      return state === undefined && child.kill(delivered);
    };
    if (processId !== undefined)
      roster.set(
        processId,
        Object.freeze({
          identity: Object.freeze({
            processId,
            startTime: child.startTime!,
            executable: Object.freeze({ path: basename(path), identity: fileIdentity(file) }),
          }),
          commandLine: argv,
          kill,
        }),
      );

    // One parent end per channel, as a descriptor's stream is one object on Node.
    const ends = new Map<string, Readable | Writable>();
    const end = <T extends Readable | Writable>(name: string, open: (name: string) => T): T => {
      const existing = ends.get(name);
      if (existing !== undefined) return existing as T;
      const opened = open(name);
      ends.set(name, opened);
      return opened;
    };
    return Object.freeze({
      processId,
      stdin: child.stdin ?? undefined,
      stdout: child.stdout ?? undefined,
      stderr: child.stderr ?? undefined,
      writable: (name: string) => end(name, set.writable),
      readable: (name: string) => end(name, set.readable),
      exitState: () => state,
      exit,
      kill,
      async terminate(graceMs: number): Promise<ProcessExitState | undefined> {
        if (state !== undefined) return state;
        kill("SIGTERM");
        if (await waitFor(exit, graceMs)) return exit;
        kill("SIGKILL");
        return (await waitFor(exit, graceMs)) ? exit : undefined;
      },
    });
  }

  const launcher: ProcessLauncher = Object.freeze({
    launch,
    signal(processId: number, signal: NodeJS.Signals): boolean {
      const entry = roster.get(processId);
      if (entry === undefined) {
        processSignal(signal);
        return false;
      }
      return entry.kill(signal);
    },
  });

  let cachedSelf: ProcessIdentityRecord | undefined;
  const self = (): ProcessIdentityRecord | null => {
    if (cachedSelf !== undefined) return cachedSelf;
    const own = context.process();
    const entry = process.argv[1];
    if (entry === undefined) return null;
    let file: Stats;
    try {
      file = statSync(entry);
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return null;
      throw error;
    }
    cachedSelf = Object.freeze({
      processId: own.pid,
      startTime: own.startTime,
      executable: Object.freeze({ path: basename(entry), identity: fileIdentity(file) }),
    });
    return cachedSelf;
  };
  const ownPid = (): number => context.process().pid;
  const identity: ProcessIdentity = Object.freeze({
    self,
    async of(processId: number): Promise<ProcessIdentityRecord | null> {
      return processId === ownPid() ? self() : (roster.get(processId)?.identity ?? null);
    },
    async startTime(processId: number): Promise<string | null> {
      return processId === ownPid()
        ? context.process().startTime
        : (roster.get(processId)?.identity.startTime ?? null);
    },
    async commandLine(processId: number): Promise<readonly string[] | null> {
      return processId === ownPid()
        ? Object.freeze([...process.argv])
        : (roster.get(processId)?.commandLine ?? null);
    },
  });
  return Object.freeze({ launcher, identity });
}

/**
 * The child side of `layout`: the rings the parent created for this launch. Both ends import one
 * layout value; a different layout here means a different protocol, so it is refused. Reads are
 * always cancellable: destroying a stream closes its ring reader, which releases the pending wait.
 */
export function createChildChannels(
  layout: LaunchChannelLayout,
  context: Pick<ProcessContext, "process" | "hold"> = processContext,
): ChildChannels {
  const init = context.process().channels;
  const launched = init.layout;
  if (
    launched.length !== layout.length ||
    layout.some(
      (spec, index) =>
        spec.name !== launched[index]!.name || spec.direction !== launched[index]!.direction,
    )
  ) {
    throw new TypeError(
      "launch channel layout differs from the layout this process was launched with",
    );
  }
  return sharedChildChannels(init, { hold: context.hold ?? hold });
}
