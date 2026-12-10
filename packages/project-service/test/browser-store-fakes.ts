import { MessageChannel as NodeMessageChannel, type MessagePort } from "node:worker_threads";

import { vi } from "vitest";

/** Minimal IndexedDB: requests run in order after the caller attaches handlers; commit may fail. */
export class FakeIndexedDB {
  readonly records = new Map<string, Uint8Array>();
  /** The DOMException the next readwrite transaction aborts with at commit. */
  commitFailure: DOMException | undefined;

  open(): object {
    const request = {
      result: this.#database(),
      error: null,
      onsuccess: null as (() => void) | null,
      onerror: null,
      onupgradeneeded: null,
    };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  }

  #database(): object {
    return {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => undefined,
      transaction: (_name: string, mode: string) => this.#transaction(mode),
      close: () => undefined,
    };
  }

  #transaction(mode: string) {
    const staged = new Map(this.records);
    const queue: Array<() => void> = [];
    let aborted = false;
    const transaction = {
      error: null as Error | null,
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      abort: () => {
        aborted = true;
      },
      objectStore: () => {
        const enqueue = (run: () => unknown) => {
          const request = {
            result: undefined as unknown,
            error: null as Error | null,
            onsuccess: null as (() => void) | null,
            onerror: null as (() => void) | null,
          };
          queue.push(() => {
            try {
              request.result = run();
              request.onsuccess?.();
            } catch (error) {
              request.error = error as Error;
              request.onerror?.();
              transaction.error = error as Error;
              aborted = true;
            }
          });
          return request;
        };
        return {
          get: (key: string) => enqueue(() => staged.get(key)),
          add: (value: Uint8Array, key: string) =>
            enqueue(() => {
              if (staged.has(key)) throw new DOMException("key exists", "ConstraintError");
              staged.set(key, value);
            }),
          put: (value: Uint8Array, key: string) =>
            enqueue(() => {
              staged.set(key, value);
            }),
        };
      },
    };
    const run = async (): Promise<void> => {
      await Promise.resolve();
      while (queue.length > 0 && !aborted) queue.shift()!();
      if (!aborted && mode === "readwrite" && this.commitFailure !== undefined) {
        transaction.error = this.commitFailure;
        this.commitFailure = undefined;
        aborted = true;
      }
      if (aborted) {
        transaction.onabort?.();
        return;
      }
      if (mode === "readwrite") {
        this.records.clear();
        for (const [key, value] of staged) this.records.set(key, value);
      }
      transaction.oncomplete?.();
    };
    void run();
    return transaction;
  }
}

export type Reply = (message: Record<string, unknown>) => Record<string, unknown> | undefined;

/**
 * A store Worker stand-in: readiness, then one scripted reply per request. `start` sees the start
 * message and may answer another first message in place of readiness, or of a lock probe's `available`.
 */
export function stubWorker(
  reply: Reply,
  start?: (message: Record<string, unknown>) => Record<string, unknown> | undefined,
): {
  readonly terminated: () => number;
  readonly crash: () => void;
} {
  let terminated = 0;
  const crashListeners: ((event: { readonly message?: string }) => void)[] = [];
  class FakeWorker {
    #port: MessagePort | undefined;
    #probe = false;
    addEventListener(
      _type: "error",
      listener: (event: { readonly message?: string }) => void,
    ): void {
      crashListeners.push(listener);
    }
    postMessage(value: Record<string, unknown>, transfer: readonly MessagePort[]): void {
      const port = transfer[0]!;
      this.#port = port;
      // A lock probe holds nothing and answers at once; the fixtures count the store's own Workers.
      if (value.mode === "probe") {
        this.#probe = true;
        port.postMessage(start?.(value) ?? { kind: "available" });
        return;
      }
      port.on("message", (message: Record<string, unknown>) => {
        const answer = reply(message);
        if (answer !== undefined) port.postMessage({ id: message.id, ...answer });
      });
      port.postMessage(start?.(value) ?? { kind: "ready", workerIdentity: value.workerIdentity });
    }
    terminate(): void {
      if (!this.#probe) terminated += 1;
      this.#port?.close();
    }
  }
  vi.stubGlobal("self", {
    location: { href: "https://karstbox.example/" },
    Worker: FakeWorker,
    MessageChannel: NodeMessageChannel,
  });
  return {
    terminated: () => terminated,
    /** The Worker dies now, as its `error` event reports it, with no message crossing first. */
    crash: () => {
      for (const listener of crashListeners) listener({ message: "worker crashed" });
    },
  };
}
