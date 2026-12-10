/**
 * Karst canonical digest identity.
 *
 * Domain modules own the bytes they hash and the prefix that names their
 * identity domain. This module owns the digest width and its sole lowercase
 * hexadecimal spelling, so neither fact is copied into callers.
 */

export const CANONICAL_DIGEST_BYTES = 16;
export const CANONICAL_DIGEST_HEX_LENGTH = CANONICAL_DIGEST_BYTES * 2;

declare const canonicalDigestBrand: unique symbol;
declare const canonicalDigestHexBrand: unique symbol;
declare const canonicalIdBrand: unique symbol;

/** Opaque read-only byte sequence. Copy it out only through `canonicalDigestBytes`. */
export interface CanonicalDigest extends Iterable<number> {
  readonly byteLength: number;
  readonly length: number;
  readonly [canonicalDigestBrand]: true;
}

export type CanonicalDigestHex = string & {
  readonly [canonicalDigestHexBrand]: true;
};

export type CanonicalId<Prefix extends string> = `${Prefix}${string}` & {
  readonly [canonicalIdBrand]: Prefix;
};

const LOWERCASE_HEX = /^[0-9a-f]+$/;
const BYTE_HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));

class CanonicalDigestValue implements Iterable<number> {
  readonly byteLength = CANONICAL_DIGEST_BYTES;
  readonly length = CANONICAL_DIGEST_BYTES;
  readonly #bytes: Uint8Array;

  constructor(value: Uint8Array) {
    this.#bytes = new Uint8Array(value);
  }

  copy(): Uint8Array {
    return new Uint8Array(this.#bytes);
  }

  [Symbol.iterator](): IterableIterator<number> {
    return this.#bytes.values();
  }
}

/**
 * The intrinsic `%TypedArray%` getters, read off the prototype rather than off the value, so a
 * subclass getter or a swapped prototype cannot answer for the internal slots they read.
 */
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const intrinsic = (key: PropertyKey) =>
  Object.getOwnPropertyDescriptor(typedArrayPrototype, key)!.get! as (this: unknown) => unknown;
const intrinsicTag = intrinsic(Symbol.toStringTag);
const intrinsicLength = intrinsic("length");
const intrinsicByteLength = intrinsic("byteLength");

/**
 * The byte count of `value` when it is a typed array of unsigned bytes (`Uint8Array`, a subclass
 * such as `Buffer`, or `Uint8ClampedArray`), read from its internal slots: element count and byte
 * length, which must agree. Undefined for anything else — a plain array, a `DataView`, a typed
 * array of wider or signed elements — whose elements are not the bytes a hash or hex spelling
 * reads.
 */
export function unsignedByteCount(value: unknown): number | undefined {
  const tag = intrinsicTag.call(value);
  if (tag !== "Uint8Array" && tag !== "Uint8ClampedArray") return undefined;
  const length = intrinsicLength.call(value);
  return length === intrinsicByteLength.call(value) ? (length as number) : undefined;
}

function requirePrefix(prefix: string): void {
  if (typeof prefix !== "string" || prefix.length === 0) {
    throw new TypeError("canonical id prefix must be a non-empty string");
  }
}

/** Own and validate exact canonical digest bytes. */
export function canonicalDigestFromBytes(value: Uint8Array): CanonicalDigest {
  if (!(value instanceof Uint8Array) || value.byteLength !== CANONICAL_DIGEST_BYTES) {
    throw new RangeError(`canonical digest must be ${CANONICAL_DIGEST_BYTES} bytes`);
  }
  return new CanonicalDigestValue(value) as unknown as CanonicalDigest;
}

/** Copy a canonical digest into mutable bytes for binary framing. */
export function canonicalDigestBytes(digest: CanonicalDigest): Uint8Array {
  return requireCanonicalDigest(digest).copy();
}

function requireCanonicalDigest(digest: CanonicalDigest): CanonicalDigestValue {
  if (!(digest instanceof CanonicalDigestValue)) {
    throw new RangeError(`canonical digest must be ${CANONICAL_DIGEST_BYTES} bytes`);
  }
  return digest;
}

/** The sole textual digest spelling: 32 lowercase hexadecimal characters. */
export function encodeCanonicalDigest(digest: CanonicalDigest): CanonicalDigestHex {
  const value = requireCanonicalDigest(digest);
  let text = "";
  for (const byte of value) text += BYTE_HEX[byte]!;
  return text as CanonicalDigestHex;
}

/** Parse the sole textual digest spelling and return owned bytes. */
export function decodeCanonicalDigest(value: unknown): CanonicalDigest {
  if (
    typeof value !== "string" ||
    value.length !== CANONICAL_DIGEST_HEX_LENGTH ||
    !LOWERCASE_HEX.test(value)
  ) {
    throw new TypeError(
      `canonical digest must be ${CANONICAL_DIGEST_HEX_LENGTH} lowercase hexadecimal characters`,
    );
  }
  const bytes = new Uint8Array(CANONICAL_DIGEST_BYTES);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return new CanonicalDigestValue(bytes) as unknown as CanonicalDigest;
}

/** Format one domain-prefixed canonical id from a validated digest. */
export function formatCanonicalId<const Prefix extends string>(
  prefix: Prefix,
  digest: CanonicalDigest,
): CanonicalId<Prefix> {
  requirePrefix(prefix);
  return `${prefix}${encodeCanonicalDigest(digest)}` as CanonicalId<Prefix>;
}

/** Validate and brand one exact domain-prefixed canonical id. */
export function parseCanonicalId<const Prefix extends string>(
  prefix: Prefix,
  value: unknown,
): CanonicalId<Prefix> {
  requirePrefix(prefix);
  if (typeof value !== "string" || !value.startsWith(prefix)) {
    throw new TypeError(`canonical id must start with ${JSON.stringify(prefix)}`);
  }
  decodeCanonicalDigest(value.slice(prefix.length));
  return value as CanonicalId<Prefix>;
}

/** Predicate form of {@link parseCanonicalId} for wire and persistence decoders. */
export function isCanonicalId<const Prefix extends string>(
  prefix: Prefix,
  value: unknown,
): value is CanonicalId<Prefix> {
  requirePrefix(prefix);
  return (
    typeof value === "string" &&
    value.length === prefix.length + CANONICAL_DIGEST_HEX_LENGTH &&
    value.startsWith(prefix) &&
    LOWERCASE_HEX.test(value.slice(prefix.length))
  );
}

/** Decode the digest portion after exact prefix and spelling validation. */
export function canonicalIdDigest<const Prefix extends string>(
  prefix: Prefix,
  value: unknown,
): CanonicalDigest {
  const id = parseCanonicalId(prefix, value);
  return decodeCanonicalDigest(id.slice(prefix.length));
}
