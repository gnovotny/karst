import type { TransferListItem, WorkerOptions } from "node:worker_threads";

import type { ControlPort, WorkerEventHandlers, WorkerFactory, WorkerHandle } from "../index.js";

/**
 * A browser-shaped message port built on `EventTarget`: `addEventListener`, not `on`; delivery
 * starts only after `start()`; messages are passed by reference and delivered asynchronously in
 * order. It is deliberately not a `node:worker_threads` class.
 */
export class EventTargetPort extends EventTarget {
  #peer: EventTargetPort | undefined;
  #started = false;
  #closed = false;
  readonly #queue: unknown[] = [];

  static pair(): readonly [EventTargetPort, EventTargetPort] {
    const first = new EventTargetPort();
    const second = new EventTargetPort();
    first.#peer = second;
    second.#peer = first;
    return [first, second];
  }

  postMessage(value: unknown, _transfer?: readonly unknown[]): void {
    if (this.#closed) return;
    const peer = this.#peer;
    if (peer === undefined || peer.#closed) return;
    peer.#queue.push(value);
    peer.#drain();
  }

  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#drain();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#queue.length = 0;
    const peer = this.#peer;
    this.#peer = undefined;
    this.dispatchEvent(new Event("close"));
    if (peer !== undefined) peer.close();
  }

  #drain(): void {
    if (!this.#started) return;
    setTimeout(() => {
      while (this.#started && !this.#closed && this.#queue.length > 0) {
        this.dispatchEvent(new MessageEvent("message", { data: this.#queue.shift() }));
      }
    }, 0);
  }
}

interface EventTargetPortShape {
  postMessage(value: unknown, transfer?: readonly unknown[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  start(): void;
  close(): void;
}

function hasEventTargetPortShape(value: unknown): value is EventTargetPortShape {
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

/** Admit a browser-shaped port (`addEventListener`/`start`), binding its methods now. */
export function adoptEventTargetControlPort(value: unknown): ControlPort | undefined {
  if (!hasEventTargetPortShape(value)) return undefined;
  const postMessage = value.postMessage.bind(value);
  const addEventListener = value.addEventListener.bind(value);
  const removeEventListener = value.removeEventListener.bind(value);
  const start = value.start.bind(value);
  const close = value.close.bind(value);
  return Object.freeze({
    postMessage: (message: unknown, transfer?: readonly TransferListItem[]) =>
      postMessage(message, transfer),
    close: () => close(),
    subscribe(handler: (message: unknown) => void): () => void {
      const listener = (event: MessageEvent): void => handler(event.data);
      addEventListener("message", listener);
      start();
      return () => removeEventListener("message", listener);
    },
  });
}

export interface InProcessWorkerScope {
  readonly url: URL;
  readonly options: WorkerOptions;
  /** The worker's end of the parent channel (the `parentPort` of a real worker). */
  readonly parentPort: EventTargetPort;
  /** Stop the worker with `code`, as `process.exit` would inside a real worker. */
  exit(code?: number): void;
}

export interface InProcessWorkerFactory {
  readonly factory: WorkerFactory;
  /** Every `(url, options)` the consumer passed, in order. */
  readonly created: ReadonlyArray<{ readonly url: URL; readonly options: WorkerOptions }>;
}

/**
 * A `WorkerFactory` whose "worker" is `body`, run on the calling thread over `EventTargetPort`s.
 * A thrown or rejected `body` surfaces as an `error` event followed by exit code 1;
 * `terminate()` exits with code 1, as a Node worker does.
 */
export function createInProcessWorkerFactory(
  body: (scope: InProcessWorkerScope) => void | Promise<void>,
): InProcessWorkerFactory {
  const created: Array<{ readonly url: URL; readonly options: WorkerOptions }> = [];
  const factory: WorkerFactory = (url, options) => {
    created.push(Object.freeze({ url, options }));
    const [parentEnd, workerEnd] = EventTargetPort.pair();
    const events = new EventTarget();
    let exitCode: number | undefined;
    let resolveExit!: (code: number) => void;
    const exit = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const stop = (code: number): void => {
      if (exitCode !== undefined) return;
      exitCode = code;
      parentEnd.close();
      setTimeout(() => {
        events.dispatchEvent(new CustomEvent("exit", { detail: code }));
        resolveExit(code);
      }, 0);
    };
    parentEnd.start();
    parentEnd.addEventListener("message", (event) => {
      events.dispatchEvent(new CustomEvent("message", { detail: (event as MessageEvent).data }));
    });
    const handle: WorkerHandle = Object.freeze({
      postMessage: (value: unknown, transfer?: readonly TransferListItem[]) =>
        parentEnd.postMessage(value, transfer),
      async terminate(): Promise<number> {
        stop(1);
        return exit;
      },
      subscribe(handlers: WorkerEventHandlers): () => void {
        const listeners: Array<[string, (event: Event) => void]> = [];
        const on = <T>(type: string, handler: ((value: T) => void) | undefined): void => {
          if (handler === undefined) return;
          const listener = (event: Event): void => handler((event as CustomEvent<T>).detail);
          events.addEventListener(type, listener);
          listeners.push([type, listener]);
        };
        on("message", handlers.message);
        on("error", handlers.error);
        on("exit", handlers.exit);
        return () => {
          for (const [type, listener] of listeners) events.removeEventListener(type, listener);
        };
      },
      exit,
      adoptControlPort: adoptEventTargetControlPort,
    });
    setTimeout(() => {
      const fail = (error: unknown): void => {
        if (exitCode !== undefined) return;
        events.dispatchEvent(
          new CustomEvent("error", {
            detail: error instanceof Error ? error : new Error(String(error)),
          }),
        );
        stop(1);
      };
      try {
        const result = body(
          Object.freeze({
            url,
            options,
            parentPort: workerEnd,
            exit: (code = 0) => stop(code),
          }),
        );
        if (result !== undefined) result.catch(fail);
      } catch (error) {
        fail(error);
      }
    }, 0);
    return handle;
  };
  return Object.freeze({ factory, created });
}
