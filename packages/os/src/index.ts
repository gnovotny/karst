// @karst/os — the named ports through which Karst touches the operating system.
//
// Each port has exactly one Node implementation under
// `@karst/os/node` (today's Linux behavior, moved) and an in-process test implementation
// under `@karst/os/testing`. The browser runtime supplies its own implementations of the same
// ports.
// Types only here: nothing in this module touches the operating system.
import type { FileHandle } from "node:fs/promises";
import type { Duplex, Readable, Writable } from "node:stream";
import type { TransferListItem, WorkerOptions } from "node:worker_threads";

import type { PhotoService } from "./photo-search.js";

// ---------------------------------------------------------------------------------------------
// DuplexChannel — byte-stream connections between local peers.

export interface ChannelListenOptions {
  /** Keep the accepted connection writable after its readable side ends. */
  readonly allowHalfOpen?: boolean;
}

export interface ChannelConnectOptions {
  /** Reject with code `ETIMEDOUT` and destroy the attempt when not connected within this bound. */
  readonly timeoutMs?: number;
}

export interface ChannelServer {
  /**
   * Stop accepting. Resolves once the listener is closed and every accepted connection has
   * closed; callers that need a prompt close destroy their tracked connections first.
   */
  close(): Promise<void>;
}

/**
 * Opaque string addresses. Connections are Node `Duplex` streams with socket semantics: bytes
 * arrive in order, `end` (peer finished writing) is distinct from `close` (stream released), and a
 * peer destroy surfaces as `end` or an error on the other side. Connect failures reject with the
 * implementation's errno-coded error (`ENOENT` absent, `ECONNREFUSED` stale).
 *
 * Browser implementations treat `listen(address)` with an absolute path as publication, not as a
 * file: no node is created at the path. Listening on a live address rejects with `EADDRINUSE`. The
 * address is withdrawn by `ChannelServer.close()` or when the listening process ends. The browser
 * runtime never leaves stale state, so connecting to an absent or dead address rejects with `ENOENT`.
 */
export interface DuplexChannel {
  listen(
    address: string,
    options: ChannelListenOptions,
    onConnection: (connection: Duplex) => void,
  ): Promise<ChannelServer>;
  connect(address: string, options?: ChannelConnectOptions): Promise<Duplex>;
}

// ---------------------------------------------------------------------------------------------
// HttpEndpoints — HTTP between Karst processes.

/**
 * A fetch-style HTTP handler. The transport does not buffer request bodies: a handler that needs a
 * size bound enforces it while reading `request.body`. A client that goes away aborts
 * `request.signal` and cancels the response body; a response body that errors after the status
 * line cuts the response; `Response.error()` cuts the exchange without one. Protocol upgrades are
 * not supported.
 */
export type FetchHandler = (request: Request, client?: HttpClientInfo) => Promise<Response>;

/** The peer of one exchange, as the transport saw it; never taken from a request header. */
export interface HttpClientInfo {
  /** The socket's remote address natively. The browser runtime has no socket and omits it. */
  readonly remoteAddress?: string;
}

export interface HttpServing {
  readonly host: string;
  /** The bound port (an assigned one for `port: 0`). */
  readonly port: number;
  /**
   * Stop accepting and end every connection. With `drainMs`, idle connections end at once and
   * in-flight exchanges get that long to finish before they are cut; without it, all are cut now.
   */
  close(options?: { readonly drainMs?: number }): Promise<void>;
}

export interface HttpServeOptions {
  /**
   * False lets the process exit while this endpoint is open (both runtimes). Default true. A
   * pending `serve` still keeps the process alive until it settles.
   */
  readonly keepsProcessAlive?: boolean;
}

export interface HttpEndpoints {
  /** `port: 0` assigns a port. Rejects with code `EADDRINUSE` when the endpoint is taken. */
  /** An absent `host` serves every local interface (natively; the browser has one). */
  serve(
    endpoint: { readonly host?: string; readonly port: number },
    handler: FetchHandler,
    options?: HttpServeOptions,
  ): Promise<HttpServing>;
  /** Reaches endpoints served in this runtime (and, natively, any other). */
  readonly fetch: typeof fetch;
}

// ---------------------------------------------------------------------------------------------
// WorkerFactory, WorkerHandle and ControlPort.

export interface WorkerEventHandlers {
  readonly message?: (value: unknown) => void;
  readonly error?: (error: Error) => void;
  readonly exit?: (code: number) => void;
}

/**
 * A message-passing port. Admission is by shape through `WorkerHandle.adoptControlPort`, never by
 * `instanceof` of a runtime class. Methods are bound at adoption, so later prototype changes in the
 * realm cannot redirect sends or listener registration.
 */
export interface ControlPort {
  postMessage(value: unknown, transfer?: readonly TransferListItem[]): void;
  close(): void;
  /** Starts delivery. Returns the unsubscribe function. */
  subscribe(handler: (value: unknown) => void): () => void;
}

export interface WorkerHandle {
  postMessage(value: unknown, transfer?: readonly TransferListItem[]): void;
  /** Resolves with the exit code once the worker stopped. */
  terminate(): Promise<number>;
  /** Returns the unsubscribe function; handlers observe events emitted after subscription. */
  subscribe(handlers: WorkerEventHandlers): () => void;
  /** Resolves with the exit code; never rejects. */
  readonly exit: Promise<number>;
  /**
   * Admit a port the worker transferred inside a message. Returns `undefined` when the value does
   * not have this implementation's port shape.
   */
  adoptControlPort(value: unknown): ControlPort | undefined;
}

/**
 * `workerData`, `execArgv`, resource limits and transfer lists are the caller's; an implementation
 * forwards `options` unchanged.
 */
export type WorkerFactory = (url: URL, options: WorkerOptions) => WorkerHandle;

// ---------------------------------------------------------------------------------------------
// ProcessIdentity.

export interface ProcessFileIdentity {
  readonly dev: number;
  readonly ino: number;
  /** `mode & S_IFMT` only. */
  readonly mode: number;
}

/** The identity record `launch-owner.json` publishes and launch verification compares. */
export interface ProcessIdentityRecord {
  readonly processId: number;
  /**
   * Start time as an opaque decimal, compared only for equality: clock ticks since boot on Linux,
   * epoch seconds on macOS.
   */
  readonly startTime: string;
  readonly executable: {
    /** Basename of the resolved executable. */
    readonly path: string;
    readonly identity: ProcessFileIdentity;
  };
}

/**
 * `null` means unavailable: the process is gone or the facts cannot be read here. A present but
 * malformed record throws.
 */
export interface ProcessIdentity {
  self(): ProcessIdentityRecord | null;
  of(processId: number): Promise<ProcessIdentityRecord | null>;
  /**
   * The start time alone. It needs no access to the process's executable, so it is readable for
   * processes whose executable facts are not (another user's, or pid 1).
   */
  startTime(processId: number): Promise<string | null>;
  commandLine(processId: number): Promise<readonly string[] | null>;
}

// ---------------------------------------------------------------------------------------------
// HostNetworkFacts.

export interface HostNetworkFacts {
  /**
   * Whether Node networking (`net`, `tls`, the `http`/`https` clients) can reach hosts beyond
   * loopback. In the browser runtime, true exactly when the page configured a guest network
   * relay (`[HUMAN]` 2026-10-04, second ruling).
   */
  readonly nodeEgress: boolean;
  /**
   * Browser runtime only: a `fetch` that sends every non-loopback `http:`/`https:` request over
   * the guest network relay and loopback to the runtime's own servings. Without a relay it refuses
   * every non-loopback request (`ENETUNREACH`, guest-network-unavailable). The agent's `curl`
   * uses it under `agent.networkRelay`. Absent on the native host.
   */
  readonly relayFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /**
   * Browser runtime only: photo search through the site's Worker, whose key it uses. Present exactly
   * when the page found the route before it started the service process. The native host has its own
   * (`@karst/project-service` `photo-tools.ts`).
   */
  readonly photos?: PhotoService;
}

// ---------------------------------------------------------------------------------------------
// ActivationLock.

export interface ActivationLockHold {
  /** Releases the lock. The caller still owns (and closes) the lock file. */
  release(): Promise<void>;
}

export interface ActivationLock {
  /**
   * Exclusive advisory lock on an open lock file. Rejects with `ActivationLockUnavailableError`
   * when not acquired within `timeoutSeconds`.
   */
  acquire(
    file: { readonly fd: number },
    options: { readonly timeoutSeconds: number },
  ): Promise<ActivationLockHold>;
}

export class ActivationLockUnavailableError extends Error {
  readonly code = "activation-lock-unavailable" as const;
  constructor(message = "activation lock could not be acquired", options?: ErrorOptions) {
    super(message, options);
    this.name = "ActivationLockUnavailableError";
  }
}

// ---------------------------------------------------------------------------------------------
// ProcessLocks — named exclusive locks owned by the acquiring process.

export interface ProcessLockHold {
  /** True until `release()` is called or the lock is otherwise lost. */
  readonly held: boolean;
  /** Releases the lock. Idempotent. */
  release(): Promise<void>;
}

/**
 * Exclusive named locks. A hold is released by `release()` or by the end of the holding process
 * (exit or crash), on every runtime, so a dead holder never leaves a lock behind.
 */
export interface ProcessLocks {
  /**
   * Resolves `undefined` when the lock is still held elsewhere after `waitMs` milliseconds.
   * `waitMs` 0 (the default) tries once without waiting.
   */
  acquire(
    name: string,
    options?: { readonly waitMs?: number },
  ): Promise<ProcessLockHold | undefined>;
}

// ---------------------------------------------------------------------------------------------
// OwnedDirectory — names resolved relative to a held directory handle.

export interface OwnedDirectoryHandle {
  readonly fd: number;
}

/**
 * Node paths on Linux resolve through the held descriptor, so ancestor replacement cannot redirect
 * them. macOS and the selected browser profile retain the opened path instead; ancestor
 * replacement is outside their guarantee. Both implementations retain final no-follow.
 * They do not add `O_NOFOLLOW` for the final component: callers pass the flags they need, and
 * `open` honors them exactly.
 */
export interface OwnedDirectory {
  /**
   * True when names resolve through the held descriptor. False when the implementation retains
   * the opened path, so a component-by-component walk verifies nothing a direct open does not.
   */
  readonly resolvesThroughDescriptor: boolean;
  /** Open an initial path and retain any implementation-specific directory metadata. */
  openPath(path: string, flags: number, mode?: number): Promise<FileHandle>;
  /** A path naming the held directory itself. */
  directoryPath(directory: OwnedDirectoryHandle): string;
  /** A path naming `name` inside the held directory. */
  pathWithin(directory: OwnedDirectoryHandle, name: string): string;
  open(
    directory: OwnedDirectoryHandle,
    name: string,
    flags: number,
    mode?: number,
  ): Promise<FileHandle>;
  /** Publish a complete source under an absent name. `moved` consumes the source; `linked` retains it. */
  publishNoReplace(
    directory: OwnedDirectoryHandle,
    sourceName: string,
    destinationName: string,
  ): Promise<"linked" | "moved">;
}

// ---------------------------------------------------------------------------------------------
// ProcessLauncher and ChildChannels.

export type LaunchChannelDirection = "to-child" | "from-child";

export interface LaunchChannelSpec {
  readonly name: string;
  readonly direction: LaunchChannelDirection;
}

/**
 * The named channels a parent and child share, in a fixed order. Both sides import the same
 * layout value; only an implementation maps names to transport slots (descriptor numbers on Node).
 */
export type LaunchChannelLayout = readonly LaunchChannelSpec[];

export type LaunchProgram =
  /** A module run by the current runtime (`process.execPath` on Node). */
  | { readonly kind: "runtime-script"; readonly path: string }
  | { readonly kind: "executable"; readonly path: string };

export type StandardStreamMode = "pipe" | "ignore";

export interface LaunchInput {
  readonly program: LaunchProgram;
  readonly args: readonly string[];
  readonly layout?: LaunchChannelLayout;
  /** Layout channels not opened for this launch; their slots stay reserved. */
  readonly omit?: readonly string[];
  readonly stdin?: StandardStreamMode;
  readonly stdout?: StandardStreamMode;
  readonly stderr?: StandardStreamMode;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ProcessExitState {
  readonly code: number | null;
  readonly signal: string | null;
  /** Present when the process failed to start or its handle failed (for example `ENOENT`). */
  readonly error?: Error;
}

export interface LaunchedProcess {
  readonly processId: number | undefined;
  readonly stdin: Writable | undefined;
  readonly stdout: Readable | undefined;
  readonly stderr: Readable | undefined;
  /** Parent end of a `to-child` layout channel. Throws for an unknown or omitted name. */
  writable(name: string): Writable;
  /** Parent end of a `from-child` layout channel. Throws for an unknown or omitted name. */
  readable(name: string): Readable;
  /** `undefined` while running. */
  exitState(): ProcessExitState | undefined;
  /** Resolves once the process exited, or with `error` set when it failed to start. Never rejects. */
  readonly exit: Promise<ProcessExitState>;
  /** Sends a signal. Returns false when the process is not running. */
  kill(signal: NodeJS.Signals): boolean;
  /**
   * SIGTERM, wait up to `graceMs` for exit, then SIGKILL and wait up to `graceMs` again. Resolves
   * with the exit state, or `undefined` when the process is still running after both waits; the
   * caller reports that as its own coded failure.
   */
  terminate(graceMs: number): Promise<ProcessExitState | undefined>;
}

export interface ProcessLauncher {
  launch(input: LaunchInput): LaunchedProcess;
  /**
   * Signal a process this launcher did not start in this parent (a recovered child identified by
   * `ProcessIdentity`). Returns false when no such process exists.
   */
  signal(processId: number, signal: NodeJS.Signals): boolean;
}

/** The child side of a `LaunchChannelLayout`. */
export interface ChildChannels {
  /**
   * Child end of a `to-child` channel as a stream. With `cancellable`, destroying the stream
   * releases any pending read at once; without it an implementation may leave a pending read
   * outstanding until the parent closes its end (Node: a threadpool read on the descriptor).
   * A channel opened as a stream is not also read with `receiveSync` or `readAllSync`.
   */
  readable(name: string, options?: { readonly cancellable?: boolean }): Readable;
  /** Read a `to-child` channel to its end, synchronously. */
  readAllSync(name: string): Uint8Array;
  /**
   * Blocking receive on a `to-child` channel: waits until at least one byte is available, copies
   * at most `buffer.length` bytes and returns the count; 0 means the parent closed the channel.
   * Used for the launch checkpoint, which must fence all other child work until answered.
   */
  receiveSync(name: string, buffer: Uint8Array): number;
  /** Synchronous write to a `from-child` channel. */
  writeSync(name: string, data: string | Uint8Array): void;
  /**
   * Close the child end of a `from-child` channel written with `writeSync`: the parent's reader
   * sees end after the bytes already written, even while this child keeps running.
   */
  close(name: string): void;
}

/**
 * Holds the event loop until `operation` settles. A pending browser operation (a Web Lock
 * request, OPFS, IndexedDB) is not live work to node-worker's event loop, so a process whose only
 * pending work is one would exit mid-operation, as Node would never do for
 * a pending request. A long timer holds the loop exactly while the operation is pending; where the
 * runtime already counts the operation it changes nothing.
 */
export function holdEventLoopWhilePending<T>(operation: Promise<T>): Promise<T> {
  const hold = setInterval(() => {}, 2 ** 30);
  return operation.finally(() => clearInterval(hold));
}

// ---------------------------------------------------------------------------------------------
// AcceptedHistoryDatabase — the SQLite subset the accepted-history store uses.

/**
 * The browser refused an accepted-history write for quota. The
 * statement or COMMIT that raised it did not complete; an uncommitted transaction rolls back.
 * Raised by the browser SQLite adapter; accepted history reports it as a user refusal.
 */
export class BrowserStorageQuotaError extends Error {
  readonly code = "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" as const;
  readonly fault = "user" as const;
  readonly repair: Readonly<{
    id: "free-browser-storage";
    params: Readonly<{ component: "accepted-history" }>;
  }>;

  constructor(options?: { readonly cause?: unknown }) {
    super(
      "KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (accepted-history): the browser storage quota is exhausted",
      options,
    );
    this.name = "BrowserStorageQuotaError";
    this.repair = Object.freeze({
      id: "free-browser-storage",
      params: Object.freeze({ component: "accepted-history" }),
    });
  }
}

export type SqliteValue = null | number | bigint | string | Uint8Array;
export type SqliteRow = Record<string, SqliteValue>;

/**
 * `get` and `all` return rows the caller owns: every BLOB value is a fresh `Uint8Array` over its
 * own buffer, so the caller may keep or mutate it. An adapter whose driver reuses a buffer
 * allocates here.
 */
export interface AcceptedHistoryStatement {
  run(...parameters: SqliteValue[]): {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  };
  get(...parameters: SqliteValue[]): SqliteRow | undefined;
  all(...parameters: SqliteValue[]): SqliteRow[];
}

export interface AcceptedHistoryConnection {
  exec(sql: string): void;
  prepare(sql: string): AcceptedHistoryStatement;
  close(): void;
}

/**
 * `create` and `readWrite` open read-write (creating the file when absent, as today);
 * `readOnly` opens a normal SQLite read snapshot, including committed WAL frames;
 * `readOnlyImmutable` opens read-only with SQLite's `immutable=1`, so it never reads a WAL or
 * journal. The store owns durability/schema pragmas; implementations forward them unchanged.
 * The Node adapter additionally tunes read I/O with a bounded SQLite memory map.
 */
export type AcceptedHistoryOpenMode = "create" | "readWrite" | "readOnly" | "readOnlyImmutable";

export interface AcceptedHistoryDatabase {
  open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection;
}

// ---------------------------------------------------------------------------------------------
// RuntimePaths.

export interface RuntimePaths {
  homeDirectory(): string;
  /** Creates and returns a new unique directory whose name starts with `prefix`. */
  scratchDirectory(prefix: string): string;
}
