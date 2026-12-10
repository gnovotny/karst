import { pathToFileURL } from "node:url";
import { Worker, isMainThread, workerData } from "node:worker_threads";

import type {
  ChildChannels,
  LaunchInput,
  LaunchedProcess,
  ProcessExitState,
  ProcessLauncher,
} from "../index.js";
import {
  createSharedChannelSet,
  sharedChildChannels,
  type SharedChannelSetInit,
} from "./shared-channel.js";

interface ThreadChildData {
  readonly karstThreadChild: true;
  readonly args: readonly string[];
  readonly channels: SharedChannelSetInit;
}

export interface ThreadLauncher extends ProcessLauncher {
  /** Every signal the parent sent, in order, through `kill`, `terminate` or `signal`. */
  readonly signals: ReadonlyArray<{ readonly processId: number; readonly signal: string }>;
}

/**
 * A `ProcessLauncher` whose child is a `runtime-script` module run on a worker thread, with every
 * layout channel in shared memory: no process, no descriptor. A signal terminates the thread and
 * is reported as the exit signal. The child reads its channels with `threadChildChannels()`.
 */
export function createThreadLauncher(): ThreadLauncher {
  const signals: Array<{ readonly processId: number; readonly signal: string }> = [];
  const running = new Map<number, (signal: NodeJS.Signals) => boolean>();
  const launch = (input: LaunchInput): LaunchedProcess => {
    if (input.program.kind !== "runtime-script") {
      throw new TypeError("the thread launcher runs runtime-script programs only");
    }
    const layout = input.layout ?? [];
    const set = createSharedChannelSet(layout, input.omit);
    const data: ThreadChildData = {
      karstThreadChild: true,
      args: input.args,
      channels: set.init,
    };
    const path = input.program.path;
    const worker = new Worker(pathToFileURL(path), {
      workerData: data,
      ...(path.endsWith(".ts") ? { execArgv: ["--import", import.meta.resolve("tsx")] } : {}),
    });
    const processId = worker.threadId;
    let state: ProcessExitState | undefined;
    let pendingSignal: string | undefined;
    const exit = new Promise<ProcessExitState>((resolve) => {
      const finish = (next: ProcessExitState): void => {
        if (state !== undefined) return;
        state = Object.freeze(next);
        running.delete(processId);
        set.childExited();
        resolve(state);
      };
      worker.once("exit", (code) =>
        finish(
          pendingSignal === undefined
            ? { code, signal: null }
            : { code: null, signal: pendingSignal },
        ),
      );
      worker.once("error", (error) => {
        if (pendingSignal === undefined)
          process.emitWarning(`thread child failed: ${error.message}`);
      });
    });
    const kill = (signal: NodeJS.Signals): boolean => {
      if (state !== undefined) return false;
      signals.push(Object.freeze({ processId, signal }));
      pendingSignal ??= signal;
      void worker.terminate();
      return true;
    };
    running.set(processId, kill);
    return Object.freeze({
      processId,
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      writable: (name: string) => set.writable(name),
      readable: (name: string) => set.readable(name),
      exitState: () => state,
      exit,
      kill,
      async terminate(_graceMs: number): Promise<ProcessExitState | undefined> {
        if (state !== undefined) return state;
        kill("SIGTERM");
        return exit;
      },
    });
  };
  return Object.freeze({
    signals,
    launch,
    signal(processId: number, signal: NodeJS.Signals): boolean {
      return running.get(processId)?.(signal) ?? false;
    },
  });
}

/** Inside a thread child: its arguments and channels. */
export function threadChildChannels(): {
  readonly args: readonly string[];
  readonly channels: ChildChannels;
} {
  const data = workerData as Partial<ThreadChildData> | undefined;
  if (
    isMainThread ||
    data?.karstThreadChild !== true ||
    data.channels === undefined ||
    data.args === undefined
  ) {
    throw new TypeError("not running as a thread-launcher child");
  }
  return Object.freeze({ args: data.args, channels: sharedChildChannels(data.channels) });
}
