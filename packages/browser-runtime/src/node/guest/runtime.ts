import { on } from "./channels";
import { callbackScope, deliverSignal, setIdentity } from "./builtins/process";
import { Worker, type WorkerOptions } from "./builtins/worker_threads";
import { ChildProcess, type LaunchExtension } from "./builtins/child_process";
import type { RuntimeContext } from "../shared/types";

let context: RuntimeContext | undefined;
let unsubscribe: (() => void) | undefined;

/** Identity and host events are installed before the initializer or the program runs. */
export function installRuntime(value: RuntimeContext | undefined): void {
  context = value;
  if (value) {
    setIdentity(value.identity.pid, value.identity.ppid);
  }
  unsubscribe?.();
  unsubscribe = on("browser-node:runtime", (event) => {
    const message = event as { t?: string; signal?: string };
    if (message.t === "signal" && message.signal)
      callbackScope(() => deliverSignal(message.signal!));
  });
}

export const runtimeModule = {
  context: () => context,
  createWorker(
    filename: string | URL,
    options: WorkerOptions,
    extension: { output: "parent" | "page" },
  ): Worker {
    return new Worker(filename, options, extension);
  },
  /** `child_process.spawn` with the embedder's launch data: Karst's ProcessLauncher. */
  spawn(
    file: string,
    args: readonly string[],
    options: ConstructorParameters<typeof ChildProcess>[2],
    extension: LaunchExtension,
  ): ChildProcess {
    return new ChildProcess(file, [...args], options, extension);
  },
};
