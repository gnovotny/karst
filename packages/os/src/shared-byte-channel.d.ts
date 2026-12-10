import type { LaunchChannelLayout } from "./index.js";

/** Structured-cloneable ring state: a 6-slot Int32 header and a power-of-two data buffer. */
export interface SharedByteChannelState {
  readonly header: SharedArrayBuffer;
  readonly data: SharedArrayBuffer;
}

/**
 * Holds the caller's event loop open while an `Atomics.waitAsync` is pending; returns the release
 * function, called exactly once when the wait settles. The browser runtime passes `hold` from
 * `@karst/browser-runtime` `src/runtime/hold.ts`.
 */
export type SharedByteChannelHold = () => () => void;

export interface SharedByteChannelOptions {
  /**
   * Default: on Node, a referenced `MessageChannel` port for the duration of each wait (today's
   * behavior). Where ports have no `ref` (browser page, node-worker) the default holds nothing,
   * so node-worker code must pass its own.
   */
  readonly hold?: SharedByteChannelHold;
}

/**
 * A single-producer single-consumer byte pipe in shared memory. The consumer may block
 * (`receiveSync`, via `Atomics.wait`) on another thread than the producer: the browser's
 * replacement for a synchronous descriptor read. No descriptor is involved. Any thread or realm
 * that holds `state` may construct a view; views of one state share every flag.
 */
export class SharedByteChannel {
  readonly state: SharedByteChannelState;
  constructor(state: SharedByteChannelState, options?: SharedByteChannelOptions);
  /** `capacity` (default 64 KiB) is a power of two, so ring positions stay continuous when counters wrap. */
  static create(capacity?: number, options?: SharedByteChannelOptions): SharedByteChannel;
  get writerClosed(): boolean;
  get readerClosed(): boolean;
  /** True once the writer closed and every byte was consumed. */
  get ended(): boolean;
  /**
   * Non-blocking: copies what fits and returns the count. Throws `EPIPE` (code) after reader close,
   * `write after end` after writer close.
   */
  tryWrite(bytes: Uint8Array): number;
  /** Blocking write for the producer thread; waits for space. Throws `EPIPE` once the reader closes. */
  writeSync(bytes: Uint8Array): void;
  write(bytes: Uint8Array): Promise<void>;
  /** End-of-stream for the reader after the buffered bytes. Idempotent. */
  closeWriter(): void;
  /** The reader is gone: pending and later writes throw `EPIPE`; buffered bytes are dropped. Idempotent. */
  closeReader(): void;
  /** Non-blocking: copies available bytes. Returns 0 when none are available (see `ended`). */
  tryRead(buffer: Uint8Array): number;
  /** Blocks until at least one byte or end-of-stream; returns 0 only at end-of-stream. */
  receiveSync(buffer: Uint8Array): number;
  /** Resolves once data is available or either end closed. */
  waitReadable(): Promise<void>;
}

/** Structured-cloneable description of a launch channel set; posted to the child once. */
export interface SharedChannelSetInit {
  readonly layout: LaunchChannelLayout;
  /** One ring per layout channel; omitted channels have no entry. */
  readonly channels: Readonly<Record<string, SharedByteChannelState>>;
}

/**
 * The child process ended. Closes the child's end of every present channel:
 * - `to-child`: reader closed. Parent writes (pending or later) fail with `EPIPE`; unread bytes are dropped.
 * - `from-child`: writer closed. The parent reads the buffered bytes, then end-of-stream.
 * Idempotent; safe from any thread, including the page.
 */
export function closeChildEnds(init: SharedChannelSetInit): void;

/**
 * The parent process ended. Closes the parent's end of every present channel:
 * - `to-child`: writer closed. The child reads the buffered bytes, then end-of-stream: `receiveSync`
 *   returns 0, `readAllSync` returns, readables end (the `lifeline` ends).
 * - `from-child`: reader closed. Child writes, including a `writeSync` blocked on a full ring, fail
 *   with `EPIPE`.
 * Idempotent; safe from any thread, including the page.
 */
export function closeParentEnds(init: SharedChannelSetInit): void;
