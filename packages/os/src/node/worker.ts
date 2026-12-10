import { Worker, type TransferListItem, type WorkerOptions } from "node:worker_threads";

import type { ControlPort, WorkerEventHandlers, WorkerFactory, WorkerHandle } from "../index.js";

interface NodeMessagePortShape {
  postMessage(value: unknown, transfer?: readonly TransferListItem[]): void;
  on(event: "message", listener: (value: unknown) => void): unknown;
  off(event: "message", listener: (value: unknown) => void): unknown;
  start(): void;
  close(): void;
}

function hasNodeMessagePortShape(value: unknown): value is NodeMessagePortShape {
  if (typeof value !== "object" || value === null) return false;
  const port = value as Record<string, unknown>;
  return (
    typeof port.postMessage === "function" &&
    typeof port.on === "function" &&
    typeof port.off === "function" &&
    typeof port.start === "function" &&
    typeof port.close === "function"
  );
}

/** Admit a Node `MessagePort`-shaped value, binding its methods now. */
export function adoptNodeControlPort(value: unknown): ControlPort | undefined {
  if (!hasNodeMessagePortShape(value)) return undefined;
  const postMessage = value.postMessage.bind(value);
  const on = value.on.bind(value);
  const off = value.off.bind(value);
  const start = value.start.bind(value);
  const close = value.close.bind(value);
  return Object.freeze({
    postMessage: (message: unknown, transfer?: readonly TransferListItem[]) =>
      transfer === undefined ? postMessage(message) : postMessage(message, transfer),
    close: () => close(),
    subscribe(handler: (message: unknown) => void): () => void {
      on("message", handler);
      start();
      return () => {
        off("message", handler);
      };
    },
  });
}

export function wrapNodeWorker(worker: Worker): WorkerHandle {
  const exit = new Promise<number>((resolve) => {
    worker.once("exit", resolve);
  });
  return Object.freeze({
    postMessage: (value: unknown, transfer?: readonly TransferListItem[]) =>
      transfer === undefined ? worker.postMessage(value) : worker.postMessage(value, transfer),
    // Node resolves `undefined` when the worker had already exited; report the exit code either way.
    async terminate(): Promise<number> {
      await worker.terminate();
      return exit;
    },
    subscribe(handlers: WorkerEventHandlers): () => void {
      const { message, error, exit: onExit } = handlers;
      if (message !== undefined) worker.on("message", message);
      if (error !== undefined) worker.on("error", error);
      if (onExit !== undefined) worker.on("exit", onExit);
      return () => {
        if (message !== undefined) worker.off("message", message);
        if (error !== undefined) worker.off("error", error);
        if (onExit !== undefined) worker.off("exit", onExit);
      };
    },
    exit,
    adoptControlPort: adoptNodeControlPort,
  });
}

export const nodeWorkerFactory: WorkerFactory = (url: URL, options: WorkerOptions) =>
  wrapNodeWorker(new Worker(url, options));
