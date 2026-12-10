import { types as nodeTypes } from "node:util";

import {
  isCanonicalId,
  asciiBytes,
  bytesToHex,
  CANONICAL_DIGEST_BYTES,
  canonicalBytewiseCompare,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
  uvarintByteLength,
} from "@karst/crypto";

export { lengthPrefixedBytes };

const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// oxlint-disable-next-line eslint/no-control-regex -- the ASCII range starts at U+0000
const ASCII_TEXT = /^[\x00-\x7f]*$/u;
/** Each immutable byte record and the private bytes its `bytes` accessor copies. */
const IMMUTABLE_BYTE_RECORDS = new WeakMap<object, Uint8Array>();

let byteCopyObserver: (() => void) | undefined;

/** Synchronous ownership scope; the observer is restored before any await. */
export function observeByteCopies<T>(observe: () => void, operation: () => T): T {
  const previous = byteCopyObserver;
  byteCopyObserver = observe;
  try {
    return operation();
  } finally {
    byteCopyObserver = previous;
  }
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let byteLength = 0;
  for (const part of parts) byteLength += part.byteLength;
  const output = new Uint8Array(byteLength);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

export function lengthPrefixedText(value: string): Uint8Array {
  if (typeof value === "string" && ASCII_TEXT.test(value)) return lengthPrefixedUtf8(value);
  return lengthPrefixedBytes(canonicalText(value, "text"));
}

export function ownedBytes(value: unknown, label: string): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new TypeError(`${label} must be Uint8Array`);
  const bytes = Uint8Array.from(value);
  byteCopyObserver?.();
  return bytes;
}

export function canonicalText(
  value: unknown,
  label: string,
  options: { readonly nonempty?: boolean } = {},
): Uint8Array {
  if (typeof value !== "string" || (options.nonempty === true && value.length === 0)) {
    throw new TypeError(`${label} must be${options.nonempty === true ? " nonempty" : ""} text`);
  }
  const ascii = asciiBytes(value);
  if (ascii !== undefined) return ascii;
  const bytes = UTF8.encode(value);
  if (UTF8_FATAL.decode(bytes) !== value)
    throw new TypeError(`${label} must be canonical UTF-8 text`);
  return bytes;
}

export function requireText(
  value: unknown,
  label: string,
  options: { readonly nonempty?: boolean } = {},
): string {
  if (
    typeof value === "string" &&
    (options.nonempty !== true || value.length !== 0) &&
    ASCII_TEXT.test(value)
  ) {
    return value;
  }
  canonicalText(value, label, options);
  return value as string;
}

export function requireSafeInteger(
  value: unknown,
  label: string,
  options: { readonly positive?: boolean } = {},
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < (options.positive === true ? 1 : 0)
  ) {
    throw new TypeError(
      `${label} must be a ${options.positive === true ? "positive" : "non-negative"} safe integer`,
    );
  }
  return value;
}

export function requireCanonicalId<const Prefix extends string>(
  prefix: Prefix,
  value: unknown,
  label: string,
): `${Prefix}${string}` {
  if (!isCanonicalId(prefix, value))
    throw new TypeError(`${label} must be a canonical ${prefix} identity`);
  return value as `${Prefix}${string}`;
}

function numericIndex(key: PropertyKey): boolean {
  return typeof key === "string" && /^(?:0|[1-9][0-9]*)$/u.test(key);
}

export function denseArray(
  value: unknown,
  label: string,
  maximum = Number.MAX_SAFE_INTEGER,
): readonly unknown[] {
  if (
    nodeTypes.isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw new TypeError(`${label} must be a dense plain array`);
  }
  if (value.length > maximum) throw new RangeError(`${label} exceeds its item limit`);
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length") continue;
    if (!numericIndex(key) || Number(key) >= value.length) {
      throw new TypeError(`${label} has an unexpected field ${String(key)}`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      throw new TypeError(`${label} must contain ordinary array elements`);
    }
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) {
      throw new TypeError(`${label} must be dense`);
    }
  }
  return value;
}

export function exactRecord(
  value: unknown,
  label: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (
    typeof value !== "object" ||
    value === null ||
    nodeTypes.isProxy(value) ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError(`${label} must be a plain record`);
  }
  const record = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(record);
  for (const key of keys) {
    if (typeof key !== "string" || (!required.includes(key) && !optional.includes(key))) {
      throw new TypeError(`${label} has an unexpected field ${String(key)}`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      throw new TypeError(`${label}.${key} must be an ordinary enumerable field`);
    }
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      throw new TypeError(`${label} is missing field ${key}`);
    }
  }
  return record;
}

/**
 * Own bytes without exposing the identity-bearing buffer. Each read returns a
 * detached copy, while the ordinary non-byte fields remain deeply frozen by
 * their caller.
 */
export function immutableByteRecord<T extends Readonly<Record<string, unknown>>>(
  members: T,
  bytesValue: Uint8Array,
): T & { readonly bytes: Uint8Array } {
  return recordOverPrivateBytes(members, ownedBytes(bytesValue, "immutable byte record bytes"));
}

/**
 * A second record over the private bytes of `source`, itself an immutable byte record. The bytes
 * are held once; each record still returns a detached copy and neither exposes the buffer.
 */
export function immutableByteRecordSharing<T extends Readonly<Record<string, unknown>>>(
  members: T,
  source: object,
): T & { readonly bytes: Uint8Array } {
  const bytes = IMMUTABLE_BYTE_RECORDS.get(source);
  if (bytes === undefined)
    throw new TypeError("shared bytes must come from an immutable byte record");
  return recordOverPrivateBytes(members, bytes);
}

/** `bytes` is reachable only through records this function made. */
function recordOverPrivateBytes<T extends Readonly<Record<string, unknown>>>(
  members: T,
  bytes: Uint8Array,
): T & { readonly bytes: Uint8Array } {
  if (Object.prototype.hasOwnProperty.call(members, "bytes")) {
    throw new TypeError("immutable byte record members cannot contain bytes");
  }
  const record = { ...members } as T & { readonly bytes: Uint8Array };
  Object.defineProperty(record, "bytes", {
    configurable: false,
    enumerable: true,
    get: () => ownedBytes(bytes, "immutable byte record bytes"),
  });
  IMMUTABLE_BYTE_RECORDS.set(record, bytes);
  return Object.freeze(record);
}

/**
 * `read` over the private bytes of `record` when it is an immutable byte record, without copying
 * them, else undefined; `read` must neither write nor keep them.
 */
export function readImmutableByteRecord<T>(
  record: object,
  read: (bytes: Uint8Array) => T,
): T | undefined {
  const bytes = IMMUTABLE_BYTE_RECORDS.get(record);
  return bytes === undefined ? undefined : read(bytes);
}

/** Whether `record`, an immutable byte record, holds exactly `bytes`; nothing is copied. */
export function immutableByteRecordHolds(record: object, bytes: Uint8Array): boolean {
  const held = IMMUTABLE_BYTE_RECORDS.get(record);
  return held !== undefined && Buffer.compare(held, bytes) === 0;
}

/**
 * Strict-record validation normally rejects accessors. Permit only the byte
 * accessors created above, materializing one detached copy before validation.
 */
export function exactByteRecord(
  value: unknown,
  label: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || !IMMUTABLE_BYTE_RECORDS.has(value)) {
    return exactRecord(value, label, required, optional);
  }
  const materialized: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string")
      throw new TypeError(`${label} has an unexpected field ${String(key)}`);
    if (key === "bytes") {
      materialized.bytes = (value as { readonly bytes: Uint8Array }).bytes;
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
      throw new TypeError(`${label}.${key} must be an ordinary enumerable field`);
    }
    materialized[key] = descriptor.value;
  }
  return exactRecord(materialized, label, required, optional);
}

export function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const shared = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < shared; index += 1) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return left.byteLength - right.byteLength;
}

export function compareText(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

/** Below this length a byte loop is faster than creating the two views for a native compare. */
const NATIVE_COMPARE_MIN_BYTES = 256;

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  if (left.byteLength >= NATIVE_COMPARE_MIN_BYTES) {
    return Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(
      Buffer.from(right.buffer, right.byteOffset, right.byteLength),
    );
  }
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

const hexDigit = (code: number): number => (code <= 57 ? code - 48 : code - 87);
// A module-local copy: a transpiler's CommonJS output reads an imported binding through a getter,
// in every loop test.
const DIGEST_BYTES: number = CANONICAL_DIGEST_BYTES;
/**
 * Write the {@link CANONICAL_DIGEST_BYTES} digest bytes of `id`, a canonical id whose prefix is
 * `prefixLength` characters (lowercase hex after it), at `offset`. Lowercase hex orders as its
 * bytes, so sorted ids keep their order. The caller has validated `id`.
 */
export function writeIdDigest(
  target: Uint8Array,
  offset: number,
  id: string,
  prefixLength: number,
): void {
  for (let index = 0; index < DIGEST_BYTES; index += 1) {
    const at = prefixLength + index * 2;
    target[offset + index] = (hexDigit(id.charCodeAt(at)) << 4) | hexDigit(id.charCodeAt(at + 1));
  }
}

export class CanonicalReader {
  private offset = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly label: string,
  ) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError(`${label} must be Uint8Array`);
  }

  readUvarint(field: string, maximum = Number.MAX_SAFE_INTEGER): number {
    const start = this.offset;
    let value = 0;
    let multiplier = 1;
    for (let count = 0; count < 8; count += 1) {
      if (this.offset >= this.bytes.byteLength)
        throw new TypeError(`${this.label}.${field} is truncated`);
      const byte = this.bytes[this.offset++]!;
      value += (byte & 0x7f) * multiplier;
      if (!Number.isSafeInteger(value) || value > maximum) {
        throw new TypeError(`${this.label}.${field} exceeds its bound`);
      }
      if ((byte & 0x80) === 0) {
        // Encodings of one value differ only by trailing zero groups, so the minimal length is canonical.
        if (this.offset - start !== uvarintByteLength(value)) {
          throw new TypeError(`${this.label}.${field} is a noncanonical uvarint`);
        }
        return value;
      }
      multiplier *= 128;
    }
    throw new TypeError(`${this.label}.${field} has an overlong uvarint`);
  }

  readBytes(field: string, maximum = this.bytes.byteLength): Uint8Array {
    const length = this.readUvarint(`${field}.length`, maximum);
    if (length > this.bytes.byteLength - this.offset) {
      throw new TypeError(`${this.label}.${field} is truncated`);
    }
    const value = Uint8Array.from(this.bytes.subarray(this.offset, this.offset + length));
    this.offset += length;
    return value;
  }

  /** `readBytes` as a view of the input, for a caller that owns the input and never writes it. */
  readBytesView(field: string): Uint8Array {
    const length = this.readUvarint(`${field}.length`, this.bytes.byteLength);
    if (length > this.bytes.byteLength - this.offset) {
      throw new TypeError(`${this.label}.${field} is truncated`);
    }
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  readText(field: string, maximum = this.bytes.byteLength): string {
    const length = this.readUvarint(`${field}.length`, maximum);
    if (length > this.bytes.byteLength - this.offset) {
      throw new TypeError(`${this.label}.${field} is truncated`);
    }
    // Decoded from a view, not a copy. A fatal decode that keeps a BOM (`ignoreBOM`) re-encodes
    // to exactly its input, so the text is canonical without a round trip.
    let value: string;
    try {
      value = UTF8_FATAL.decode(this.bytes.subarray(this.offset, this.offset + length));
    } catch {
      throw new TypeError(`${this.label}.${field} is not UTF-8`);
    }
    this.offset += length;
    return value;
  }

  /** A canonical id stored as its digest bytes ({@link writeIdDigest}): `prefix` and their hex. */
  readIdDigest<const Prefix extends string>(field: string, prefix: Prefix): `${Prefix}${string}` {
    if (DIGEST_BYTES > this.bytes.byteLength - this.offset)
      throw new TypeError(`${this.label}.${field} is truncated`);
    const digest = this.bytes.subarray(this.offset, this.offset + DIGEST_BYTES);
    this.offset += DIGEST_BYTES;
    return `${prefix}${bytesToHex(digest)}`;
  }

  remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  finish(): void {
    if (this.offset !== this.bytes.byteLength)
      throw new TypeError(`${this.label} has trailing bytes`);
  }
}
