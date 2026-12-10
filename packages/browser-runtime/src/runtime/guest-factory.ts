// The platform WorkerFactory adapts browser-node's native Worker with page output policy.
import process from "node:process";
import type { TransferListItem, WorkerOptions } from "node:worker_threads";
import type { ControlPort, WorkerEventHandlers, WorkerFactory } from "@karst/os";
import { spawnOptionUnavailable } from "./process.js";

interface BrowserPortShape {
  postMessage(value: unknown, transfer?: readonly unknown[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  start(): void;
  close(): void;
}

function hasBrowserPortShape(value: unknown): value is BrowserPortShape {
  if (typeof value !== "object" || value === null) return false;
  const port = value as Record<string, unknown>;
  return (
    typeof port.postMessage === "function" &&
    typeof port.addEventListener === "function" &&
    typeof port.removeEventListener === "function" &&
    typeof port.start === "function" &&
    typeof port.close === "function"
  );
}

/**
 * Admit a transferred port by the browser `MessagePort` shape, binding its methods now. A port
 * browser-node hands a program is a browser port with Node methods patched onto that instance:
 * one it creates with `MessageChannel`, and one that arrives in a message, which it patches again
 * on receipt because the patch does not survive the transfer. Its `addEventListener` therefore
 * refs it while subscribed, as Node's does.
 */
export function adoptControlPort(value: unknown): ControlPort | undefined {
  if (!hasBrowserPortShape(value)) return undefined;
  const postMessage = value.postMessage.bind(value);
  const addEventListener = value.addEventListener.bind(value);
  const removeEventListener = value.removeEventListener.bind(value);
  const start = value.start.bind(value);
  const close = value.close.bind(value);
  return Object.freeze({
    postMessage: (message: unknown, transfer?: readonly TransferListItem[]) =>
      postMessage(message, transfer === undefined ? [] : [...transfer]),
    close: () => close(),
    subscribe(handler: (message: unknown) => void): () => void {
      const listener = (event: MessageEvent): void => handler(event.data);
      addEventListener("message", listener);
      start();
      return () => removeEventListener("message", listener);
    },
  });
}

/** Options the browser runtime cannot honor; each is refused (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE), never ignored. */
function admitWorkerOptions(options: WorkerOptions): void {
  if (options.execArgv !== undefined && options.execArgv.length > 0)
    throw spawnOptionUnavailable("Worker execArgv");
  if (options.resourceLimits !== undefined) throw spawnOptionUnavailable("Worker resourceLimits");
  if (options.eval === true) throw spawnOptionUnavailable("Worker eval");
  for (const name of ["stdin", "stdout", "stderr"] as const) {
    if (options[name] === true) throw spawnOptionUnavailable(`Worker ${name}`);
  }
  if (options.transferList !== undefined && options.transferList.length > 0) {
    throw spawnOptionUnavailable("Worker transferList");
  }
  if (options.env !== undefined && (typeof options.env !== "object" || options.env === null)) {
    throw spawnOptionUnavailable("Worker env SHARE_ENV");
  }
}

export interface NativeWorker {
  postMessage(value: unknown, transfer?: readonly TransferListItem[]): void;
  terminate(): Promise<number>;
  on(name: "message", listener: (value: unknown) => void): unknown;
  on(name: "error", listener: (value: Error) => void): unknown;
  on(name: "exit", listener: (value: number) => void): unknown;
}
export interface WorkerContext {
  createWorker(url: URL, options: WorkerOptions, policy: { readonly output: "page" }): NativeWorker;
}
const processContext: WorkerContext = Object.freeze<WorkerContext>({
  createWorker(url, options, policy) {
    return (process.getBuiltinModule("browser-node/runtime") as WorkerContext).createWorker(
      url,
      options,
      policy,
    );
  },
});

export function createWorkerFactory(context: WorkerContext = processContext): WorkerFactory {
  return (url, options) => {
    admitWorkerOptions(options);
    const worker = context.createWorker(url, options, { output: "page" });
    const handlers = {
      message: new Set<(value: unknown) => void>(),
      error: new Set<(error: Error) => void>(),
      exit: new Set<(code: number) => void>(),
    };
    let resolveExit!: (code: number) => void;
    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    worker.on("message", (value: unknown) => {
      for (const handler of handlers.message) handler(value);
    });
    worker.on("error", (error: Error) => {
      for (const handler of handlers.error) handler(error);
    });
    worker.on("exit", (code: number) => {
      for (const handler of handlers.exit) handler(code);
      resolveExit(code);
      handlers.message.clear();
      handlers.error.clear();
      handlers.exit.clear();
    });
    return Object.freeze({
      postMessage: (value: unknown, transfer?: readonly TransferListItem[]) =>
        worker.postMessage(value, transfer),
      terminate: () => worker.terminate(),
      subscribe(subscription: WorkerEventHandlers) {
        const { message, error, exit: onExit } = subscription;
        if (message !== undefined) handlers.message.add(message);
        if (error !== undefined) handlers.error.add(error);
        if (onExit !== undefined) handlers.exit.add(onExit);
        return () => {
          if (message !== undefined) handlers.message.delete(message);
          if (error !== undefined) handlers.error.delete(error);
          if (onExit !== undefined) handlers.exit.delete(onExit);
        };
      },
      exit,
      adoptControlPort,
    });
  };
}
export const workerFactory: WorkerFactory = (url, options) => createWorkerFactory()(url, options);
