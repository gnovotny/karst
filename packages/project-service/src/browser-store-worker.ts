import { browserImageUrl, readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";

interface BrowserMessagePort {
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  postMessage(value: unknown): void;
  start(): void;
  close(): void;
}

interface BrowserWorker {
  addEventListener(type: "error", listener: (event: { readonly message?: string }) => void): void;
  postMessage(value: unknown, transfer: readonly BrowserMessagePort[]): void;
  terminate(): void;
}

export interface BrowserGlobals {
  readonly location: { readonly href: string };
  readonly Worker: new (url: string, options: { readonly type: "module" }) => BrowserWorker;
  readonly MessageChannel: new () => {
    readonly port1: BrowserMessagePort;
    readonly port2: BrowserMessagePort;
  };
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export function browserStoreGlobals(label: string): BrowserGlobals {
  const browser = (globalThis as unknown as { readonly self: BrowserGlobals }).self;
  if (
    typeof browser.Worker !== "function" ||
    typeof browser.MessageChannel !== "function" ||
    typeof browser.location?.href !== "string"
  ) {
    throw new TypeError(`browser ${label} Worker capability is unavailable`);
  }
  return browser;
}

/** Served by the image Service Worker from the selected manifest's verified packs. */
export function browserStoreWorkerUrl(label: string, workerPath: string, base: string): string {
  const profile = readValidatedBrowserRuntimeProfile();
  if (profile === undefined)
    throw new TypeError(`browser ${label} Worker needs the browser runtime profile`);
  return browserImageUrl(profile, workerPath, base);
}

export interface BrowserStoreWorker {
  request(kind: string, fields?: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** Settles once the Worker is gone, including after a storage failure stopped it. */
  readonly stopped: Promise<void>;
  isStopped(): boolean;
  terminate(): void;
  /**
   * Ends this side, so the process can exit, and leaves a Worker that closed its store to end with the
   * process. Terminating it just before exit left the parent a Worker that never finished.
   */
  leaveToExit(): void;
}

/**
 * Starts a browser database store's dedicated Worker and answers once it is ready, holding the store
 * under its own lock. A storage failure terminates the Worker at once and fails everything pending,
 * because the engine's state is unknown: nothing later is an answer, and only a reopen from the store
 * serves again. `remoteError` turns the Worker's failure into what its callers see.
 */
export async function openBrowserStoreWorker(input: {
  readonly label: "PGlite" | "SQLite";
  readonly workerPath: string;
  readonly start: Readonly<Record<string, unknown>>;
  readonly workerIdentity: string;
  readonly timeoutMs: number;
  readonly remoteError: (value: unknown, storage: boolean) => Error;
}): Promise<BrowserStoreWorker> {
  const { label, remoteError } = input;
  const browser = browserStoreGlobals(label);
  const workerUrl = browserStoreWorkerUrl(label, input.workerPath, browser.location.href);
  const worker = new browser.Worker(workerUrl, { type: "module" });
  const channel = new browser.MessageChannel();
  const port = channel.port1;
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let stopped = false;
  let terminated = false;
  let readyResolve!: () => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  // A synchronous postMessage failure can reject readiness before the await below attaches.
  ready.catch(() => undefined);
  const fail = (error: Error): void => {
    readyReject(error);
    for (const held of pending.values()) held.reject(error);
    pending.clear();
  };
  const leaveToExit = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(keepalive);
    clearTimeout(timer);
    fail(new Error(`browser ${label} worker stopped`));
    port.close();
    stoppedResolve();
  };
  const terminate = (): void => {
    leaveToExit();
    if (terminated) return;
    terminated = true;
    worker.terminate();
  };
  let stoppedResolve!: () => void;
  const stoppedPromise = new Promise<void>((resolve) => {
    stoppedResolve = resolve;
  });
  // The browser runtime does not keep the service process alive solely for an open browser MessagePort.
  const keepalive = setInterval(() => undefined, 1_000);
  const timer = setTimeout(
    () => fail(new Error(`browser ${label} worker readiness timed out`)),
    input.timeoutMs,
  );
  port.addEventListener("message", (event) => {
    const message = event.data;
    if (typeof message !== "object" || message === null) return;
    const row = message as Record<string, unknown>;
    if (row.kind === "ready") {
      clearTimeout(timer);
      if (row.workerIdentity === input.workerIdentity) readyResolve();
      else fail(new TypeError(`browser ${label} worker identity differs from launch`));
      return;
    }
    if (row.kind === "startup-error") {
      clearTimeout(timer);
      fail(remoteError(row.error, row.storage === true));
      return;
    }
    // A storage failure after readiness, reported before the request it broke settles (if ever).
    if (row.kind === "storage-failed") {
      fail(remoteError(row.error, true));
      terminate();
      return;
    }
    if (!Number.isSafeInteger(row.id) || typeof row.ok !== "boolean") return;
    const held = pending.get(row.id as number);
    if (!held) return;
    pending.delete(row.id as number);
    if (row.ok) {
      held.resolve(row.value);
      return;
    }
    const error = remoteError(row.error, row.fatal === true);
    held.reject(error);
    // After a storage failure the engine's state is unknown, and the Worker leaves everything else
    // unanswered. Terminate without close(), whose shutdown would write it; the service process
    // reopens from the OPFS store.
    if (row.fatal === true) {
      fail(error);
      terminate();
    }
  });
  worker.addEventListener("error", (event) => {
    fail(new Error(event.message ?? `browser ${label} worker crashed`));
    terminate();
  });
  port.start();
  try {
    worker.postMessage({ ...input.start, workerIdentity: input.workerIdentity }, [channel.port2]);
  } catch (error) {
    clearTimeout(timer);
    terminate();
    throw error;
  }
  try {
    await ready;
  } catch (error) {
    terminate();
    throw error;
  }

  const request = (kind: string, fields: Readonly<Record<string, unknown>> = {}) => {
    if (stopped) return Promise.reject(new Error(`browser ${label} worker is stopped`));
    const id = ++nextId;
    if (!Number.isSafeInteger(id))
      return Promise.reject(new Error(`browser ${label} request ids exhausted`));
    const answer = new Promise<unknown>((resolve, reject) => pending.set(id, { resolve, reject }));
    try {
      port.postMessage({ id, kind, ...fields });
    } catch (error) {
      pending.delete(id);
      return Promise.reject(error);
    }
    return answer;
  };
  return Object.freeze({
    request,
    stopped: stoppedPromise,
    isStopped: () => stopped,
    terminate,
    leaveToExit,
  });
}
