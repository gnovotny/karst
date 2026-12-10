import {
  CANONICAL_DIGEST_BYTES,
  canonicalDigestBytes,
  canonicalIdDigest,
  isCanonicalId,
  unsignedByteCount,
} from "@karst/crypto/canonical";
// Self-reference: resolves to browser.ts or node.ts by condition. Used only at call time, so the
// browser.ts/node.ts <-> identity.ts import cycle is safe and node-only code never reaches browsers.
import { hashCanonicalId } from "@karst/crypto";

/**
 * blake3-merkle id assignment over the normal form. Payload
 * bytes are owned by @karst/nf-core — this module
 * only hashes. Project ids reuse BLAKE3 with a distinct domain tag and `prj_`
 * prefix — never `b3:`. Template `__t_` names are derived, same stack.
 */

/**
 * The NF merkle walk's hasher comes from the workspace's one binding
 * (`@karst/crypto`), which resolves on node to JS single-chunk BLAKE3 with
 * hash-wasm past one chunk, and in the browser to a digest-identical WASM-free
 * implementation — a served bundle
 * cannot instantiate WebAssembly under `script-src 'self'`.
 * Identity across the two is proved, not assumed:
 * `packages/crypto/test/digest-identity.test.ts` drives both bindings through
 * every BLAKE3 chunk and subtree boundary, and
 * `packages/browser-shell/test/served-bundle-policy.test.ts` asserts which
 * branch actually ships.
 */

/**
 * Bind arbitrary canonical bytes to the same BLAKE3 `b3:` content-id stack as
 * NF nodes. Sidecars use this for their own domain-separated canonical bytes;
 * callers still own those bytes and their domain tags.
 */
export async function hashContentBytes(payload: Uint8Array): Promise<string> {
  return hashCanonicalId(ID_PREFIX, payload);
}

const textEncoder = new TextEncoder();

/**
 * The UTF-8 bytes of an ASCII string, or undefined if any code unit is not ASCII. Short ASCII
 * strings dominate canonical codecs, and this avoids the native encoder's per-call cost.
 */
export function asciiBytes(value: string): Uint8Array | undefined {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit > 0x7f) return undefined;
    bytes[index] = unit;
  }
  return bytes;
}

/** `TextEncoder.encode` with an ASCII fast path; the bytes are identical. */
export function utf8Bytes(value: string): Uint8Array {
  return asciiBytes(value) ?? textEncoder.encode(value);
}

/** `uvarint(bytes.length)` followed by `bytes`, in one allocation. */
export function lengthPrefixedBytes(bytes: Uint8Array): Uint8Array {
  const head = uvarintByteLength(bytes.length);
  const output = new Uint8Array(head + bytes.length);
  writeUvarint(output, 0, bytes.length);
  output.set(bytes, head);
  return output;
}

/** `lengthPrefixedBytes(textEncoder.encode(value))`, writing ASCII text directly. */
export function lengthPrefixedUtf8(value: string): Uint8Array {
  const head = uvarintByteLength(value.length);
  const output = new Uint8Array(head + value.length);
  let offset = writeUvarint(output, 0, value.length);
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit > 0x7f) return lengthPrefixedBytes(textEncoder.encode(value));
    output[offset++] = unit;
  }
  return output;
}

/** Hash one domain-separated, ordered tuple of canonical string fields. */
export async function hashCanonicalFieldTuple(
  domain: string,
  fields: readonly string[],
): Promise<string> {
  return hashCanonicalFieldTupleSync(domain, fields);
}

/** Synchronous form for admission seams that cannot defer identity checks. */
export function hashCanonicalFieldTupleSync(domain: string, fields: readonly string[]): string {
  // ASCII first, one pass: a code unit is a byte. Any other text takes the encoded path.
  let size = uvarintByteLength(domain.length) + domain.length + uvarintByteLength(fields.length);
  for (let at = 0; at < fields.length; at += 1)
    size += uvarintByteLength(fields[at]!.length) + fields[at]!.length;
  const output = new Uint8Array(size);
  let offset = writeAsciiField(output, 0, domain);
  if (offset >= 0) offset = writeUvarint(output, offset, fields.length);
  for (let at = 0; at < fields.length && offset >= 0; at += 1)
    offset = writeAsciiField(output, offset, fields[at]!);
  return hashCanonicalId(ID_PREFIX, offset >= 0 ? output : encodedFieldTuple(domain, fields));
}

/** Writes `lengthPrefixedUtf8(value)` at `offset` when `value` is ASCII; otherwise -1. */
function writeAsciiField(target: Uint8Array, offset: number, value: string): number {
  let at = writeUvarint(target, offset, value.length);
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit > 0x7f) return -1;
    target[at++] = unit;
  }
  return at;
}

/** The framed tuple of any text: domain, field count, then each field, length-prefixed UTF-8. */
function encodedFieldTuple(domain: string, fields: readonly string[]): Uint8Array {
  const parts = [
    lengthPrefixedUtf8(domain),
    uvarint(fields.length),
    ...fields.map(lengthPrefixedUtf8),
  ];
  const output = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/** Canonical ordering used anywhere project discovery order must be erased. */
export function canonicalBytewiseCompare(a: string, b: string): number {
  // ASCII code units are their UTF-8 bytes, so equal-width scans give the same result.
  const n = Math.min(a.length, b.length);
  let ascii = true;
  for (let i = 0; i < n && ascii; i += 1) {
    const left = a.charCodeAt(i);
    const right = b.charCodeAt(i);
    if (left > 0x7f || right > 0x7f) ascii = false;
    else if (left !== right) return left - right;
  }
  if (ascii) {
    const longer = a.length > b.length ? a : b;
    let tail = true;
    for (let i = n; i < longer.length && tail; i += 1) tail = longer.charCodeAt(i) <= 0x7f;
    if (tail) return a.length - b.length;
  }
  const aa = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  const shared = Math.min(aa.length, bb.length);
  for (let i = 0; i < shared; i += 1) {
    if (aa[i] !== bb[i]) return aa[i]! - bb[i]!;
  }
  return aa.length - bb.length;
}

/** Unsigned LEB128. */
export function uvarint(value: number): Uint8Array {
  const output = new Uint8Array(uvarintByteLength(value));
  writeUvarint(output, 0, value);
  return output;
}

/** Encoded length of `uvarint(value)`; refuses what `uvarint` refuses. */
export function uvarintByteLength(value: number): number {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`uvarint: ${value}`);
  let length = 1;
  for (let rest = value; rest >= 0x80; rest = Math.floor(rest / 128)) length += 1;
  return length;
}

/** Write `uvarint(value)` at `offset` and return the next offset. The caller sizes the target. */
export function writeUvarint(target: Uint8Array, offset: number, value: number): number {
  let rest = value;
  while (rest >= 0x80) {
    target[offset++] = (rest % 128) | 0x80;
    rest = Math.floor(rest / 128);
  }
  target[offset++] = rest;
  return offset;
}

export const HASH_BYTES = CANONICAL_DIGEST_BYTES;

export const ID_PREFIX = "b3:";

const BYTE_HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));
// ES2026 Uint8Array hex intrinsics; absent in older engines, which take the loop below.
const NATIVE_TO_HEX = (Uint8Array.prototype as { toHex?: (this: Uint8Array) => string }).toHex;
const NATIVE_FROM_HEX = (Uint8Array as { fromHex?: (hex: string) => Uint8Array }).fromHex;

/** Lowercase hex of `bytes`. */
export function bytesToHex(bytes: Uint8Array): string {
  if (NATIVE_TO_HEX !== undefined) return NATIVE_TO_HEX.call(bytes);
  let hex = "";
  for (const b of bytes) hex += BYTE_HEX[b]!;
  return hex;
}

/** Bytes of lowercase, even-length hex; anything else throws `RangeError("bad hex")`. */
export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex)) throw new RangeError("bad hex");
  if (NATIVE_FROM_HEX !== undefined) return NATIVE_FROM_HEX(hex);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function idToDigest(id: string): Uint8Array {
  if (!isCanonicalId(ID_PREFIX, id)) throw new RangeError(`bad id: ${id}`);
  return canonicalDigestBytes(canonicalIdDigest(ID_PREFIX, id));
}

export function digestToId(digest: Uint8Array): string {
  // Length and byte length from the internal slots: a subclass getter could report the canonical
  // width for a shorter buffer, and wider or signed elements are not the digest's bytes.
  if (unsignedByteCount(digest) !== HASH_BYTES) {
    throw new RangeError(`digest must be ${HASH_BYTES} bytes`);
  }
  return digestToIdAt(digest, 0);
}

/**
 * The `b3:` id of the canonical digest at `bytes[offset..offset + HASH_BYTES)`, for a walk that
 * keeps digests by offset. The caller guarantees the range; the spelling is
 * `formatCanonicalId(ID_PREFIX, digest)`'s.
 */
export function digestToIdAt(bytes: Uint8Array, offset: number): string {
  // One flat string from char codes: concatenating 16 pairs builds a rope that is slower to make
  // and is flattened again by the first regex or comparison that reads it.
  const codes = idCodes;
  for (let index = 0, at = ID_PREFIX.length; index < HASH_BYTES; index++, at += 2) {
    const byte = bytes[offset + index]!;
    codes[at] = HEX_CODES[byte >> 4]!;
    codes[at + 1] = HEX_CODES[byte & 15]!;
  }
  return String.fromCharCode.apply(null, codes);
}

const HEX_CODES: readonly number[] = Array.from("0123456789abcdef", (digit) => digit.charCodeAt(0));
/** Char codes of one id, prefix filled once; `digestToIdAt` is synchronous, so one array serves. */
const idCodes: number[] = Array.from({ length: ID_PREFIX.length + HASH_BYTES * 2 }, (_, index) =>
  index < ID_PREFIX.length ? ID_PREFIX.charCodeAt(index) : 0,
);
