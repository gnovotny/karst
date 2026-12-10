import { fromWireError, toWireError } from "../../../shared/wire/error";
import { decodeFrame, FrameError, type DecodedFrame } from "../../../shared/wire/frame";
import { packRequest as packWithSidebands, primaryParts } from "../../../shared/wire/pack";
import {
  KIND_FS,
  KIND_STDIO,
  isAsyncOnlyOp,
  isSyncCapable,
  kindName,
} from "../../../shared/wire/kinds";
import type { NodeFsCapabilities, VfsCall, VfsInit, VfsResult } from "../../../shared/wire/fs";
import type { WireReply } from "../../../shared/wire/message";
import {
  SHARED_CHUNK,
  SHARED_DATA_BYTES,
  SHARED_GENERATION,
  SHARED_HEADER_BYTES,
  SHARED_IDLE,
  SHARED_READY,
  SHARED_STATE,
  SHARED_TOTAL,
  SHARED_WAIT,
} from "../../../shared/wire/shared-sync";
import type { StdioCall, StdioResult } from "../../../shared/wire/stdio";

import * as keepalive from "../../keepalive";
import { asArrayBuffer } from "../../../shared/wire/endpoint";
import { wire } from "../../port";
import { nodePrimordials as nodeP } from "../../node-primordials";
import { platformPrimordials as platform } from "../../platform-primordials";

let capabilities: NodeFsCapabilities = {
  sync: false,
  reason: "probe-failed",
  detail: "the filesystem transport has not been initialized",
};
/**
 * The shared-memory synchronous channel, when the host offered one (../../../shared/wire/shared-sync.ts).
 * Captured at initialization, so a program cannot reach the port or replace what parks on it.
 */
let SHARED:
  | {
      port: MessagePort;
      control: Int32Array;
      data: Uint8Array;
    }
  | undefined;
// No counter of its own. Both transports mint from the endpoint's, so `seq` names one call
// whichever transport carries it.

// ------------------------------------------------------------------------- results

export interface Answer<V> {
  value: V;
  /** Views into the reply frame. Copy before keeping. */
  parts: Uint8Array[];
}

export type VfsAnswer<K extends VfsCall["op"]> = Answer<VfsResult<K>>;

function unpack<V>(
  bytes: ArrayBuffer | Uint8Array,
  call: { op: string },
  expected: number,
): Answer<V> {
  return unpackDecoded<V>(decodeFrame<WireReply>(bytes), call, expected);
}

/**
 * The same, on a message that has already been decoded.
 *
 * Split out for the port transport, which has to read the reply's `seq` to know whose
 * reply it is. Decoding there and again here would be two `JSON.parse`es of the same
 * header — and, worse, two chances to disagree about what it says.
 */
function unpackDecoded<V>(
  decoded: DecodedFrame<WireReply>,
  call: { op: string },
  expected: number,
  signal?: AbortSignal,
): Answer<V> {
  const { header } = decoded;
  // Same rule as the host side: anything riding this reply belongs to whoever it was
  // pushed to, not to this answer's payload.
  const parts = primaryParts(header, decoded.parts);

  if (header.seq !== expected) {
    throw transportError(
      `the host answered request ${header.seq}, not ${expected} ` +
        "(the transport crossed two replies)",
    );
  }
  signal?.throwIfAborted();
  if (!header.result.ok) throw fromWireError(header.result.error);
  return { value: header.result.value as V, parts };
}

/**
 * A failure to *deliver*, as opposed to a filesystem answer of "no".
 *
 * Named so a broken channel is never reported as a filesystem answer such as ENOENT.
 */
class TransportError extends Error {
  readonly __nodeWorkerFsError = 1 as const;
  code = "EIO";
  errno = -5;
  constructor(message: string) {
    super(message);
    this.name = "Error";
  }
}

function transportError(message: string, cause?: unknown): TransportError {
  // EIO, so the `if (e.code !== "ENOENT") throw e` idiom above behaves, but with the real
  // cause in the message — a bare "i/o error" tells whoever is debugging nothing.
  const wire = toWireError(nodeP.ObjectAssign(new platform.Error(message), { cause }), undefined);
  const err = new TransportError(wire.message);
  if (cause !== undefined) (err as Error & { cause?: unknown }).cause = cause;
  return err;
}

function permanentError(message: string): Error {
  return fromWireError(
    toWireError(nodeP.ObjectAssign(new platform.Error(message), { code: "ENOSYS" }), undefined),
  );
}

// ---------------------------------------------------------------- initialization

export function initTransport(cfg: VfsInit, sharedPort?: MessagePort): NodeFsCapabilities {
  if (cfg.sharedSync && sharedPort) {
    const buffer = new platform.SharedArrayBuffer!(SHARED_HEADER_BYTES + SHARED_DATA_BYTES);
    SHARED = {
      port: sharedPort,
      control: new platform.Int32Array(buffer, 0, SHARED_HEADER_BYTES / 4),
      data: new platform.Uint8Array(buffer, SHARED_HEADER_BYTES),
    };
    platform.messagePortPost(sharedPort, { t: "buffer", buffer });
  } else {
    capabilities = {
      sync: false,
      reason: "probe-failed",
      detail: "shared-memory synchronous transport is unavailable",
    };
    return capabilities;
  }

  try {
    const answer = rawSync(wire.nextSeq(), { op: "probe" }, undefined, KIND_FS);
    const value = answer.value as { proto: number; sid: string };
    if (value?.sid !== cfg.sid) {
      capabilities = {
        sync: false,
        reason: "probe-failed",
        detail: `the filesystem answered for session ${value?.sid}, not ${cfg.sid}`,
      };
    } else if (value.proto !== cfg.proto) {
      capabilities = {
        sync: false,
        reason: "proto-mismatch",
        detail: `host speaks v${value.proto}, worker speaks v${cfg.proto}`,
      };
    } else {
      capabilities = { sync: true };
    }
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    capabilities = {
      sync: false,
      reason: "probe-failed",
      detail: message,
    };
  }
  return capabilities;
}

/**
 * How many times the page has counted a change to what a `node_modules` path is (Karst patch;
 * host/vfs/index.ts `watchGeneration`), or undefined without the shared-memory channel. A change
 * is counted before its call answers, so a read made after that call returned sees the new count.
 */
export function fsGeneration(): number | undefined {
  return SHARED ? platform.atomicsLoad(SHARED.control, SHARED_GENERATION) : undefined;
}

// --------------------------------------------------------------- the transports

/** `packRequest` with this endpoint's pending sidebands folded in. */
function packRequest(
  id: number,
  call: { op: string },
  parts: Uint8Array[] | undefined,
  kind: number,
): Uint8Array {
  return packWithSidebands(kind, id, call, parts, wire.outbound.drain());
}

function sharedSync<V>(
  id: number,
  call: { op: string },
  parts: Uint8Array[] | undefined,
  kind: number,
): Answer<V> {
  const { port, control, data } = SHARED!;
  const frame = asArrayBuffer(packRequest(id, call, parts, kind));
  platform.atomicsStore(control, SHARED_STATE, SHARED_WAIT);
  platform.messagePortPost(port, { t: "op", frame }, [frame]);
  let answer: Uint8Array | undefined;
  let offset = 0;
  for (;;) {
    // A wake is not a written chunk: the page's notify for one chunk can land after this worker
    // already took it and parked for the next, so the state is checked again after every wake.
    while (platform.atomicsLoad(control, SHARED_STATE) === SHARED_WAIT)
      platform.atomicsWait(control, SHARED_STATE, SHARED_WAIT);
    const state = platform.atomicsLoad(control, SHARED_STATE);
    if (state !== SHARED_READY) {
      throw transportError(`synchronous filesystem channel answered state ${state}`);
    }
    const size = platform.atomicsLoad(control, SHARED_CHUNK);
    answer ??= new platform.Uint8Array(platform.atomicsLoad(control, SHARED_TOTAL));
    platform.u8Set(answer, platform.u8Subarray(data, 0, size), offset);
    offset += size;
    if (offset >= answer.length) {
      platform.atomicsStore(control, SHARED_STATE, SHARED_IDLE);
      break;
    }
    platform.atomicsStore(control, SHARED_STATE, SHARED_WAIT);
    platform.atomicsNotify(control, SHARED_STATE);
  }
  try {
    return unpack<V>(answer, call, id);
  } catch (err) {
    if (err instanceof FrameError) throw transportError(err.message, err);
    throw err;
  }
}

function rawSync<V>(
  id: number,
  call: { op: string },
  parts: Uint8Array[] | undefined,
  kind: number,
): Answer<V> {
  if (SHARED) return sharedSync<V>(id, call, parts, kind);
  throw permanentError(
    `ENOSYS: synchronous transport unavailable (${capabilities.reason}: ${capabilities.detail ?? "?"})`,
  );
}

function sendSync<V>(
  call: { op: string },
  parts: Uint8Array[] | undefined,
  kind: number,
): Answer<V> {
  // Declared once, in ../../../shared/wire/kinds.ts, rather than discovered by hanging. A kind whose
  // replies carry a `MessagePort` or a stream can never be answered by a blocking reply, and the
  // caller is owed that as an error rather than as a park until the deadline.
  if (!isSyncCapable(kind) || isAsyncOnlyOp(call.op)) {
    throw permanentError(`ENOSYS: ${kindName(kind)}.${call.op} cannot be sent synchronously`);
  }
  // No retry: the shared-memory channel fails only on a broken reply, which a resend would
  // meet again, and a resend could run a mutation twice.
  return rawSync<V>(wire.nextSeq(), call, parts, kind);
}

/** One blocking round trip. The worker thread is parked for its whole duration. */
export function vfsSync<K extends VfsCall["op"]>(
  call: Extract<VfsCall, { op: K }>,
  parts?: Uint8Array[],
): VfsAnswer<K> {
  return sendSync<VfsResult<K>>(call, parts, KIND_FS);
}

async function sendAsync<V>(
  call: { op: string },
  parts: Uint8Array[] | undefined,
  signal: AbortSignal | undefined,
  kind: number,
  attach?: unknown[],
): Promise<Answer<V>> {
  signal?.throwIfAborted();
  const id = wire.nextSeq();

  // Every asynchronous filesystem operation is a live request as far as the event loop is
  // concerned, exactly as it is in libuv. Without this a program whose only pending work is
  // reading files is indistinguishable from one that has finished, and `drain` would let the
  // host tear it down mid-run.
  const release = keepalive.refOperation();
  try {
    const { decoded } = await wire.callWithSeq(id, kind, call, { parts, attach });
    return unpackDecoded<V>(decoded as DecodedFrame<WireReply>, call, id, signal);
  } finally {
    release();
  }
}

/** One asynchronous round trip, over the message port. */
export function vfsAsync<K extends VfsCall["op"]>(
  call: Extract<VfsCall, { op: K }>,
  parts?: Uint8Array[],
  signal?: AbortSignal,
): Promise<VfsAnswer<K>> {
  return sendAsync<VfsResult<K>>(call, parts, signal, KIND_FS);
}

export function stdioSync<K extends StdioCall["op"]>(
  call: Extract<StdioCall, { op: K }>,
  parts?: Uint8Array[],
): Answer<StdioResult<K>> {
  return sendSync<StdioResult<K>>(call, parts, KIND_STDIO);
}

/** The same, asynchronously. */
export function stdioAsync<K extends StdioCall["op"]>(
  call: Extract<StdioCall, { op: K }>,
  parts?: Uint8Array[],
): Promise<Answer<StdioResult<K>>> {
  return sendAsync<StdioResult<K>>(call, parts, undefined, KIND_STDIO);
}

/**
 * A stream over a path, from the host.
 *
 * An ordinary op whose reply carries an *attachment* — a real `ReadableStream`, transferred.
 * That is what makes it async-only: a stream is the one thing a completed answer is not, and
 * a blocking reply cannot hold one. It used to be its own message type for exactly this reason;
 * attachments mean it no longer needs to be.
 *
 * `release` is the keepalive counterpart: an in-flight stream is a live handle as far as the
 * event loop is concerned, so a run whose only pending work is a stream must not be drained
 * out from under it. Idempotent, and the consumer MUST call it if it abandons the body.
 */
export async function openReadStream(
  path: string,
  range?: { start?: number; end?: number },
): Promise<{
  stream: ReadableStream<Uint8Array>;
  size?: number;
  release: () => void;
}> {
  return openStream({ path, start: range?.start, end: range?.end });
}

async function openStream(msg: { path: string; start?: number; end?: number }): Promise<{
  stream: ReadableStream<Uint8Array>;
  size?: number;
  release: () => void;
}> {
  keepalive.ref();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    keepalive.unref();
  };
  try {
    const { decoded, attachments } = await wire.call(KIND_FS, {
      op: "fs.openRead",
      ...msg,
    });
    const header = decoded.header as WireReply;
    if (!header.result.ok) throw fromWireError(header.result.error);
    const stream = attachments[0] as ReadableStream<Uint8Array> | undefined;
    if (!stream) {
      throw transportError("the host answered fs.openRead without a stream attached");
    }
    const size = (header.result.value as { size?: number } | null)?.size;
    return { stream, size, release };
  } catch (err) {
    release();
    throw err;
  }
}

/**
 * Bytes out of an answer: a view into the reply, which is this call's alone (a synchronous reply
 * is copied out of shared memory into a new buffer; an asynchronous one arrives transferred).
 */
export function answerBytes(answer: VfsAnswer<any>): Uint8Array {
  return answer.parts[0] ?? new platform.Uint8Array(0);
}
