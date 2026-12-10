import { primordials } from "./primordials";

export const WIRE_PROTO = 3;

const FRAME_MAGIC = 0x314d574e;
const HEADER_OFFSET = 16;

/** Round up to the payload's alignment. */
function align8(n: number): number {
  return (n + 7) & ~7;
}

/** Thrown by {@link decodeFrame}. Distinguishable, because it means the plumbing broke. */
export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameError";
  }
}

const encoder = new primordials.TextEncoder();
const decoder = new primordials.TextDecoder();

/**
 * ```
 * off  size  field
 *  0    4    magic       "NWM1", little-endian
 *  4    2    proto       WIRE_PROTO
 *  6    2    kind        which dispatcher; see ./kinds.ts, plus SIDEBAND_BIT
 *  8    4    headerLen   bytes of UTF-8 JSON
 * 12    4    payloadLen  sum of every part's length
 * 16    H    header      JSON
 *      pad   to an 8-byte boundary
 *           payload      the parts, concatenated
 * ```
 *
 * `payloadLen` is redundant with the header's `parts` array, and that is the point: a
 * body truncated in transit would otherwise produce a **silently short file**, which
 * is the worst failure mode a filesystem has. Checked against the actual byte length,
 * truncation is an error instead.
 *
 * The 8-byte payload alignment lets a part be viewed as any typed array without
 * copying it first.
 */
/**
 * High bit of the kind field: this message carries others.
 *
 * A flag rather than something read out of the header, because the alternative is parsing
 * every message's JSON twice — once to find out whether there is a sideband and once to
 * dispatch it. The filesystem alone sends tens of thousands of these and almost none of
 * them carry anything, so the common case has to be a bit test.
 */
export const SIDEBAND_BIT = 0x8000;

export function encodeFrame(header: object, parts?: readonly Uint8Array[], kind = 0): Uint8Array {
  const headerBytes = primordials.textEncode(encoder, primordials.jsonStringify(header));
  const payloadStart = align8(HEADER_OFFSET + headerBytes.length);
  let payloadLen = 0;
  if (parts) for (let i = 0; i < parts.length; i++) payloadLen += parts[i].length;

  const out = new primordials.Uint8Array(payloadStart + payloadLen);
  const view = new primordials.DataView(out.buffer);
  primordials.dataViewSetUint32(view, 0, FRAME_MAGIC, true);
  primordials.dataViewSetUint16(view, 4, WIRE_PROTO, true);
  primordials.dataViewSetUint16(view, 6, kind, true);
  primordials.dataViewSetUint32(view, 8, headerBytes.length, true);
  primordials.dataViewSetUint32(view, 12, payloadLen, true);
  primordials.u8Set(out, headerBytes, HEADER_OFFSET);

  let at = payloadStart;
  if (parts) {
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      primordials.u8Set(out, part, at);
      at += part.length;
    }
  }
  return out;
}

/**
 * Which dispatcher a message belongs to, read without decoding it.
 *
 * Cheap on purpose: the filesystem alone sends tens of thousands of these, and routing
 * one must not cost a `JSON.parse` of its header.
 *
 * A buffer too short to hold a header has no kind to report. It answers 0 and lets
 * {@link decodeFrame} produce the real diagnostic — every caller decodes immediately
 * after routing, so the malformed message is one line away from a `FrameError` that
 * says what is actually wrong with it.
 */
export function frameKind(bytes: ArrayBuffer | Uint8Array): number {
  return rawKind(bytes) & ~SIDEBAND_BIT;
}

/** Whether anything is riding this message, without decoding it. */
export function hasSideband(bytes: ArrayBuffer | Uint8Array): boolean {
  return (rawKind(bytes) & SIDEBAND_BIT) !== 0;
}

function rawKind(bytes: ArrayBuffer | Uint8Array): number {
  const u8 = bytes instanceof primordials.Uint8Array ? bytes : new primordials.Uint8Array(bytes);
  if (u8.length < HEADER_OFFSET) return 0;
  return primordials.dataViewGetUint16(
    new primordials.DataView(u8.buffer, u8.byteOffset, u8.byteLength),
    6,
    true,
  );
}

export interface DecodedFrame<H> {
  header: H;
  parts: Uint8Array[];
  kind: number;
}

/**
 * The inverse, with every check that distinguishes "the handler said no" from "the
 * bridge broke". The `parts` are **views** into `bytes`, not copies.
 */
export function decodeFrame<H>(bytes: ArrayBuffer | Uint8Array | null): DecodedFrame<H> {
  if (!bytes) throw new FrameError("empty response");
  const u8 = bytes instanceof primordials.Uint8Array ? bytes : new primordials.Uint8Array(bytes);
  if (u8.length < HEADER_OFFSET) {
    throw new FrameError(`response too short (${u8.length} bytes)`);
  }

  const view = new primordials.DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (primordials.dataViewGetUint32(view, 0, true) !== FRAME_MAGIC) {
    throw new FrameError("not a browser-node wire message");
  }
  const proto = primordials.dataViewGetUint16(view, 4, true);
  if (proto !== WIRE_PROTO) {
    throw new FrameError(
      `protocol mismatch: message is v${proto}, this build speaks v${WIRE_PROTO} — reload the page`,
    );
  }
  const kind = primordials.dataViewGetUint16(view, 6, true) & ~SIDEBAND_BIT;

  const headerLen = primordials.dataViewGetUint32(view, 8, true);
  const payloadLen = primordials.dataViewGetUint32(view, 12, true);
  const payloadStart = align8(HEADER_OFFSET + headerLen);
  if (payloadStart + payloadLen !== u8.length) {
    throw new FrameError(
      `truncated message: expected ${payloadStart + payloadLen} bytes, got ${u8.length}`,
    );
  }

  let header: H;
  try {
    header = primordials.jsonParse(
      primordials.textDecode(
        decoder,
        primordials.u8Subarray(u8, HEADER_OFFSET, HEADER_OFFSET + headerLen),
      ),
    );
  } catch (err) {
    throw new FrameError(`malformed message header: ${(err as Error).message}`);
  }

  const lengths = (header as { parts?: number[] })?.parts ?? (payloadLen ? [payloadLen] : []);
  const parts: Uint8Array[] = [];
  let at = payloadStart;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i];
    primordials.arrayPush(parts, primordials.u8Subarray(u8, at, at + length));
    at += length;
  }
  if (at !== u8.length) {
    throw new FrameError(
      `message parts do not cover the payload: ${at - payloadStart} of ${payloadLen} bytes`,
    );
  }

  return { header, parts, kind };
}
