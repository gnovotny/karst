import type { BrokerError, Link, ProcessSignal } from "./protocol.js";

import type { HostNodeGuest, createProcessHost } from "@karst/browser-runtime/browser-node";
export type NodeGuestAdapter = HostNodeGuest;

/** §2 step 6. `error` only when the Worker could not be created or execute failed before boot. */
export interface ExitState {
  readonly code: number | null;
  readonly signal: ProcessSignal | null;
  readonly error?: BrokerError;
}

export type RuntimeEvent =
  | {
      readonly type: "process-launch";
      readonly pid: number;
      readonly ppid: number;
      readonly argv: readonly string[];
      /** The launching thread's id, when a thread of `ppid` launched it. */
      readonly workerId?: number;
    }
  | ({ readonly type: "process-exit"; readonly pid: number } & ExitState)
  | {
      readonly type: "worker-spawn";
      readonly pid: number;
      readonly workerId: number;
      readonly entry: string;
    }
  | {
      readonly type: "worker-exit";
      readonly pid: number;
      readonly workerId: number;
      readonly code: number;
    }
  /** Ignored process output and every thread's output, drained into the page log. */
  | {
      readonly type: "output";
      readonly pid: number;
      readonly workerId?: number;
      readonly stream: "stdout" | "stderr";
      readonly text: string;
    }
  /** An HTTP serving was registered or withdrawn (the preview route follows these). */
  | {
      readonly type: "http-serve" | "http-unserve";
      readonly pid: number;
      readonly serverId: number;
      readonly host: string;
      readonly port: number;
    }
  /** A byte-channel listener registered, or a process connected to one (`peerPid` listens). */
  | { readonly type: "channel-listen"; readonly pid: number; readonly address: string }
  | {
      readonly type: "channel-connect";
      readonly pid: number;
      readonly address: string;
      readonly peerPid: number;
    }
  /** A request pair to a serving: `pid` calls (0: the page), `serverPid` serves. */
  | {
      readonly type: "http-connect";
      readonly pid: number;
      readonly serverPid: number;
      readonly host: string;
      readonly port: number;
    }
  /** A teardown step failed; the remaining steps still ran. */
  | { readonly type: "teardown-error"; readonly pid: number; readonly error: string };

export interface RuntimeOptions {
  readonly createProcessHost: typeof createProcessHost;
  /**
   * One Worker per process or thread, all on the same `NodeVfs`, with `cwd` as its working
   * directory: `new NodeGuest(...)`, returned at once so the runtime can terminate a Worker that
   * is still starting. Readiness surfaces through `ready`. `tag` is the Worker URL's fragment
   * (`pid=N&g=G`, `pid=N.tT&g=G` for thread `T`; `G` is the runtime's `generation`), which names
   * the Worker in the page's memory measurement.
   */
  readonly createNodeGuest: (cwd: string, tag: string) => NodeGuestAdapter;
  /** Initializer path in the VFS (`web/boot.js`). Every process and thread initializes before its target. */
  readonly bootPath: string;
  /** Disposed by `stop()`, after every Worker ended. */
  readonly vfs?: { dispose(): void };
  /**
   * Closes the page's durable stores (the storage-backed folders), awaited by `stop()` after the
   * VFS is disposed and before lock quiescence; a rejection fails `stop()` after quiescence.
   */
  readonly closeStores?: () => Promise<void>;
  readonly onEvent?: (event: RuntimeEvent) => void;
  /** Polled by `stop()` until no held lock name starts with `karst/`. Default: `navigator.locks`. */
  readonly locks?: { query(): Promise<{ held?: readonly { name?: string }[] }> };
  /** Bound on that poll; default 5 000 ms. */
  readonly lockQuiescenceMs?: number;
  /** Answers the `fetch` op with the page's network; default `pageFetch` (`fetch.js`). */
  readonly hostFetch?: (request: Request, redirect: RequestRedirect) => Promise<Response>;
  /**
   * `createNodeGuest` gives every Worker the guest network relay (browser-node's `net`): each
   * process and thread is told so in `init`, and its `fetch` sends relay-routed hosts over it.
   */
  readonly relay?: boolean;
}

export interface RootProcess {
  readonly pid: number;
  readonly startTime: string;
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  /** Settles after the exit bookkeeping (ring ends, threads, registry rows, `exited`) ran. */
  readonly exited: Promise<ExitState>;
}

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly startTime: string;
  readonly argv: readonly string[];
  /** Live native thread ids in this process. */
  readonly threads: readonly number[];
}

/** A live guest Worker: a process, or a thread of one. */
export interface GuestRow {
  /** `g<generation>:p<pid>`, or `g<generation>:p<pid>.t<thread>` for a thread. */
  readonly key: string;
  readonly kind: "process" | "thread";
  readonly pid: number;
  /** By the launch's `argv[1]` or the thread's entry: "Service", "Authoring", ..., else its file name. */
  readonly label: string;
}

/** A started guest's lateness: since its start was posted, and its last report. */
export interface GuestLateness {
  readonly since: number;
  /** The worst lateness of its last report, whole ms; absent before the first. */
  readonly worstMs?: number;
  /** When that report arrived (wall ms). */
  readonly at?: number;
}

/** What the page's resource monitor reads and calls on the running runtime (`runningGuests()`). */
export interface RuntimeGuests {
  readonly generation: number;
  readonly guests: readonly GuestRow[];
  /** Started guests by key while lateness runs; undefined while it does not. */
  readonly lateness: ReadonlyMap<string, GuestLateness> | undefined;
  readonly setLateness: Runtime["setLateness"];
  readonly pushMemory: Runtime["pushMemory"];
}

export interface Runtime {
  /**
   * Starts the service process (pid 1, ppid 0, no launch channels) with piped stdio. Rejects, after its exit
   * bookkeeping, when the Worker cannot be created; once only.
   */
  launchRoot(options: {
    readonly argv: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd: string;
    /** Default: a fresh random nonce. */
    readonly startTime?: string;
  }): Promise<RootProcess>;
  /**
   * Another process beside the root (ppid 0) with piped stdio, such as a command beside the service
   * process. Refused before the root runs and while stopping; `stop()` kills it.
   */
  launch(options: {
    readonly argv: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd: string;
    readonly startTime?: string;
  }): Promise<RootProcess>;
  /** Delivers a named signal (`SIGKILL` terminates the Worker) to a live process; false when none. */
  signal(pid: number, signal: string): boolean;
  /**
   * §7: SIGTERM to the service process and up to `graceMs` (default 10 000) for its exit; then every process and
   * thread Worker is terminated, ring ends and host endpoints close, the registries clear, the VFS is
   * disposed, and Web Locks are polled until none named `karst/…` is held. Rejects with
   * `BrowserRuntimeBootError("launch-failed")` when a lock outlives that poll. Idempotent.
   */
  stop(graceMs?: number): Promise<void>;
  /**
   * A fresh request pair to the server at host:port, for the page itself (`peerPid` 0 at the
   * server): pass it to `requestOverPort`. Its `watch` fires when the serving Worker ended.
   * Throws `ECONNREFUSED`.
   */
  connectHttp(host: string, port: number): Link & { readonly peerPid: number };
  /**
   * A fresh connection to the byte-channel listener at `address`, for the page itself (`peerPid`
   * 0 at the listener): its port carries `ConnectionMessage`s, this end is side 0. Its `watch`
   * fires when the listening Worker ended. Throws `ENOENT`.
   */
  connectChannel(address: string): Link & { readonly peerPid: number };
  processes(): readonly ProcessRow[];
  /** This runtime's count among the runtimes this page created, from 1. */
  readonly generation: number;
  /**
   * The live guests: a process from its `process-launch` until its `process-exit`, a thread from its
   * `worker-spawn` until its `worker-exit` or its process's exit.
   */
  guests(): readonly GuestRow[];
  /**
   * Lateness in every booted guest Worker: on posts each a `lateness` start, and each guest booted
   * while on gets one; off posts a stop to each started guest and forgets their reports.
   */
  setLateness(on: boolean): void;
  /** Started guests by key while lateness runs; undefined while it does not. */
  lateness(): ReadonlyMap<string, GuestLateness> | undefined;
  /**
   * Posts each booted guest named in `bytes` (a measurement by guest key) its process's figure:
   * `rss` the bytes of every Worker of its pid, `heapUsed` its own, and `heapLimit` when positive.
   */
  pushMemory(bytes: ReadonlyMap<string, number>, heapLimit: number | undefined): void;
  registries(): {
    readonly processes: number;
    readonly endpoints: number;
    readonly channels: number;
    readonly http: number;
  };
}

export function createRuntime(options: RuntimeOptions): Runtime;
