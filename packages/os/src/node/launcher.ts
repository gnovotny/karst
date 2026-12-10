import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { closeSync, createReadStream, readFileSync, readSync, writeSync } from "node:fs";
import { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

import type {
  ChildChannels,
  LaunchChannelDirection,
  LaunchChannelLayout,
  LaunchChannelSpec,
  LaunchInput,
  LaunchedProcess,
  ProcessExitState,
  ProcessLauncher,
} from "../index.js";

/**
 * Layout channel `i` is inherited as descriptor `3 + i`. This module is the only place a channel
 * name becomes a descriptor number; parent and child agree because both import the same layout.
 */
const FIRST_CHANNEL_DESCRIPTOR = 3;

function channelSlot(
  layout: LaunchChannelLayout,
  name: string,
  direction: LaunchChannelDirection,
): number {
  const index = layout.findIndex((spec) => spec.name === name);
  const spec: LaunchChannelSpec | undefined = layout[index];
  if (spec === undefined)
    throw new TypeError(`launch channel ${JSON.stringify(name)} is not in the layout`);
  if (spec.direction !== direction) {
    throw new TypeError(
      `launch channel ${JSON.stringify(name)} is ${spec.direction}, not ${direction}`,
    );
  }
  return FIRST_CHANNEL_DESCRIPTOR + index;
}

function assertLayout(layout: LaunchChannelLayout): void {
  const names = new Set<string>();
  for (const spec of layout) {
    if (names.has(spec.name))
      throw new TypeError(`launch channel ${JSON.stringify(spec.name)} is duplicated`);
    names.add(spec.name);
  }
}

function exitState(
  child: ChildProcess,
  spawnError: Error | undefined,
): ProcessExitState | undefined {
  if (spawnError !== undefined)
    return Object.freeze({ code: null, signal: null, error: spawnError });
  if (child.exitCode === null && child.signalCode === null) return undefined;
  return Object.freeze({ code: child.exitCode, signal: child.signalCode });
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

function launch(input: LaunchInput): LaunchedProcess {
  const layout = input.layout ?? [];
  assertLayout(layout);
  const omitted = new Set(input.omit ?? []);
  for (const name of omitted) {
    if (!layout.some((spec) => spec.name === name)) {
      throw new TypeError(`omitted launch channel ${JSON.stringify(name)} is not in the layout`);
    }
  }
  const stdio: StdioOptions = [
    input.stdin ?? "ignore",
    input.stdout ?? "ignore",
    input.stderr ?? "ignore",
    ...layout.map((spec) => (omitted.has(spec.name) ? ("ignore" as const) : ("pipe" as const))),
  ];
  const command = input.program.kind === "runtime-script" ? process.execPath : input.program.path;
  const args =
    input.program.kind === "runtime-script" ? [input.program.path, ...input.args] : [...input.args];
  const child = spawn(command, args, {
    stdio,
    detached: false,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.env === undefined ? {} : { env: input.env }),
  });
  let spawnError: Error | undefined;
  const exit = new Promise<ProcessExitState>((resolve) => {
    child.once("exit", (code, signal) => resolve(Object.freeze({ code, signal })));
    // Later handle errors (a failed kill) are reported by `kill`'s result, not as an exit.
    child.on("error", (error) => {
      if (child.pid !== undefined || spawnError !== undefined) return;
      spawnError = error;
      resolve(Object.freeze({ code: null, signal: null, error }));
    });
  });
  const streams = child.stdio as Array<Readable | Writable | null | undefined>;
  const channel = (name: string, direction: LaunchChannelDirection): Readable | Writable => {
    if (omitted.has(name))
      throw new TypeError(`launch channel ${JSON.stringify(name)} was omitted`);
    const stream = streams[channelSlot(layout, name, direction)];
    if (stream === null || stream === undefined) {
      throw new TypeError(`launch channel ${JSON.stringify(name)} was not created`);
    }
    return stream;
  };
  if (child.pid !== undefined) {
    for (const spec of layout) {
      if (omitted.has(spec.name)) continue;
      const stream = streams[channelSlot(layout, spec.name, spec.direction)];
      const usable =
        spec.direction === "to-child"
          ? typeof (stream as Writable | null | undefined)?.write === "function"
          : typeof (stream as Readable | null | undefined)?.read === "function";
      if (!usable) {
        child.kill("SIGKILL");
        throw new Error(`launch channel ${JSON.stringify(spec.name)} was not created`);
      }
    }
  }
  const state = (): ProcessExitState | undefined => exitState(child, spawnError);
  const kill = (signal: NodeJS.Signals): boolean =>
    state() === undefined && child.pid !== undefined && child.kill(signal);
  return Object.freeze({
    processId: child.pid,
    stdin: child.stdin ?? undefined,
    stdout: child.stdout ?? undefined,
    stderr: child.stderr ?? undefined,
    writable: (name: string) => channel(name, "to-child") as Writable,
    readable: (name: string) => channel(name, "from-child") as Readable,
    exitState: state,
    exit,
    kill,
    async terminate(graceMs: number): Promise<ProcessExitState | undefined> {
      const current = state();
      if (current !== undefined || child.pid === undefined) return current ?? exit;
      kill("SIGTERM");
      if (await waitFor(exit, graceMs)) return exit;
      kill("SIGKILL");
      return (await waitFor(exit, graceMs)) ? exit : undefined;
    },
  });
}

export const nodeProcessLauncher: ProcessLauncher = Object.freeze({
  launch,
  signal(processId: number, signal: NodeJS.Signals): boolean {
    try {
      process.kill(processId, signal);
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === "ESRCH") return false;
      throw error;
    }
  },
});

/** The child side of `layout` over the descriptors the Node launcher passed. */
export function createNodeChildChannels(layout: LaunchChannelLayout): ChildChannels {
  assertLayout(layout);
  return Object.freeze({
    // Default: an fs read stream (a blocking read on a libuv threadpool thread), as the children
    // used before this port existed. `cancellable`: a socket read, which destroy releases at once,
    // whereas a pending fs read keeps the process alive while the parent end stays open. A socket
    // also sets O_NONBLOCK on the descriptor, which is why a stream channel is never read
    // synchronously as well.
    readable: (name: string, options?: { readonly cancellable?: boolean }): Readable => {
      const fd = channelSlot(layout, name, "to-child");
      return options?.cancellable === true
        ? new Socket({ fd, readable: true, writable: false })
        : createReadStream("", { fd, autoClose: true });
    },
    readAllSync: (name: string): Uint8Array => readFileSync(channelSlot(layout, name, "to-child")),
    receiveSync: (name: string, buffer: Uint8Array): number =>
      readSync(channelSlot(layout, name, "to-child"), buffer, 0, buffer.length, null),
    writeSync: (name: string, data: string | Uint8Array): void => {
      const descriptor = channelSlot(layout, name, "from-child");
      if (typeof data === "string") writeSync(descriptor, data);
      else writeSync(descriptor, data);
    },
    close: (name: string): void => closeSync(channelSlot(layout, name, "from-child")),
  });
}
