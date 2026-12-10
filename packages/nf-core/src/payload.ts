/**
 * Canonical id-payload encoding. @karst/nf-core owns the
 * bytes; the merkle walk (`content-address.ts`) hashes them. Injective by
 * length-prefixing.
 */

import { CANONICAL_DIGEST_BYTES } from "@karst/crypto";

const DOMAIN = "nf-v6";
const encoder = new TextEncoder();

/**
 * The domain tag is a constant, so its bytes are encoded once at module load
 * rather than on every node (: it was 58.7% of all bytes this
 * encoder produced, and `TextEncoder.encode` was the largest single self-time
 * entry in a `normalizeProject` profile).
 */
const DOMAIN_BYTES = encoder.encode(DOMAIN);

/**
 * Kind encodes are memoized, together with the domain tag and both separators
 * (`utf8(domain) 0x00 utf8(kind) 0x00`, the fixed head of every payload of that
 * kind): the NF vocabulary is a closed set of strings re-encoded once per node.
 *
 * The cache is **capped** because `kind` is a plain `string` parameter and not
 * a closed union — client-runtime hashes theme tokens and recipe catalogs through
 * this same primitive with its own tags — so an unbounded map keyed on it would
 * be an unbounded map keyed on an argument. Past the cap, encoding simply falls
 * back to what it did before: fresh bytes, every call. Nothing about the output
 * depends on whether a kind was cached.
 */
const MAX_MEMOIZED_KINDS = 256;
const kindHeadCache = new Map<string, Uint8Array>();

/**
 * The intrinsic `%TypedArray%` size getters, read off the prototype rather than
 * off the value.
 *
 * `digest.byteLength` resolves through the prototype chain, so a `Uint8Array`
 * subclass can override it and report the canonical width for a short buffer —
 * which passes a naive check and is then written with zero padding, i.e. a wrong
 * content id, silently. `out.set` reads the real size from the internal slot, so
 * the check has to read from the same place. These getters cannot be shadowed,
 * and they throw for anything without the slot.
 */
const typedArrayProto = Object.getPrototypeOf(Uint8Array.prototype) as object;
const intrinsicByteLength = Object.getOwnPropertyDescriptor(typedArrayProto, "byteLength")!
  .get! as (this: unknown) => number;
/** Element COUNT from the same internal slot — see `isDigest` for why both. */
const intrinsicLength = Object.getOwnPropertyDescriptor(typedArrayProto, "length")!.get! as (
  this: unknown,
) => number;

/**
 * Is `value` exactly `CANONICAL_DIGEST_BYTES` of single-byte elements?
 *
 * Both readings are needed and neither is spoofable. `out.set` copies ELEMENTS,
 * so byte length alone admits a multi-byte-element typed array with the same
 * byte length, which writes too few converted values. And `instanceof` alone is
 * not enough either: swapping that array's prototype to `Uint8Array.prototype`
 * satisfies it while the data is still eight-byte elements. Requiring
 * `byteLength === length === CANONICAL_DIGEST_BYTES` reads both facts from the internal slots, where
 * neither a subclass getter nor a swapped prototype reaches.
 */
export function isDigest(value: unknown): boolean {
  try {
    return (
      intrinsicByteLength.call(value) === CANONICAL_DIGEST_BYTES &&
      intrinsicLength.call(value) === CANONICAL_DIGEST_BYTES
    );
  } catch {
    // Not a typed array at all (plain object, Proxy, DataView, null).
    return false;
  }
}

/** `utf8(domain) 0x00 utf8(kind) 0x00`. Never written to: callers copy it into their payload. */
function kindHead(kind: string): Uint8Array {
  const cached = kindHeadCache.get(kind);
  if (cached !== undefined) return cached;
  const kindEncoded = encoder.encode(kind);
  const head = new Uint8Array(DOMAIN_BYTES.length + kindEncoded.length + 2);
  head.set(DOMAIN_BYTES, 0);
  head.set(kindEncoded, DOMAIN_BYTES.length + 1);
  if (kindHeadCache.size < MAX_MEMOIZED_KINDS) kindHeadCache.set(kind, head);
  return head;
}

/**
 * Refuses a count no real array can have. An array's `length` is an own data property, but a
 * Proxy over a real array passes the `Array.isArray` fence and can still answer `Infinity`, which
 * `writeUvarint` would loop on forever.
 */
function requireCount(value: number, what: string): number {
  if (value >>> 0 !== value) throw new RangeError(`${what} count: ${value}`);
  return value;
}

/** Longest `uvarint` of a 32-bit count, string length or byte length. */
const MAX_UVARINT_BYTES = 5;

/**
 * Writes `uvarint(value)` at `offset`, returning the offset past it.
 *
 * Precondition: `value` is a non-negative integer below 2^35 — a count passed through
 * `requireCount`, a string length or a byte length — and the caller has room for
 * {@link MAX_UVARINT_BYTES}.
 */
function writeUvarint(out: Uint8Array, offset: number, value: number): number {
  let o = offset;
  let v = value;
  do {
    let byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 0x80;
    out[o++] = byte;
  } while (v > 0);
  return o;
}

/**
 * A growable buffer one payload at a time is written into. The merkle walk keeps one per call
 * and hashes a view of it, so a node's payload costs no allocation; `atomCopy` receives the atoms
 * a write read, when it was asked to copy them.
 */
export interface PayloadScratch {
  bytes: Uint8Array;
  atomCopy: readonly string[];
}

const NO_ATOMS: readonly string[] = Object.freeze([]);

/** A scratch buffer for {@link writeIdPayloadHead}; the walk reuses one across its nodes. */
export function payloadScratch(): PayloadScratch {
  return { bytes: new Uint8Array(256), atomCopy: NO_ATOMS };
}

/** `scratch.bytes`, grown (keeping its first `offset` bytes) to hold `needed` more. */
function reserve(scratch: PayloadScratch, offset: number, needed: number): Uint8Array {
  const bytes = scratch.bytes;
  if (offset + needed <= bytes.length) return bytes;
  let size = bytes.length * 2;
  while (size < offset + needed) size *= 2;
  const grown = new Uint8Array(size);
  grown.set(bytes.subarray(0, offset));
  scratch.bytes = grown;
  return grown;
}

/**
 * Writes `uvarint(byteLen(atom)) utf8(atom)` at `offset`. ASCII, nearly every atom, is written
 * straight from its code units, so its byte length is its string length; anything else is
 * rewritten from the native encoder's bytes, which are what `TextEncoder.encode` gives.
 */
function writeAtom(scratch: PayloadScratch, offset: number, atom: string): number {
  const length = atom.length;
  // A UTF-16 code unit is at most three UTF-8 bytes.
  const out = reserve(scratch, offset, MAX_UVARINT_BYTES + length * 3);
  let at = writeUvarint(out, offset, length);
  for (let index = 0; index < length; index++) {
    const unit = atom.charCodeAt(index);
    if (unit > 0x7f) {
      const bytes = encoder.encode(atom);
      at = writeUvarint(out, offset, bytes.length);
      out.set(bytes, at);
      return at + bytes.length;
    }
    out[at++] = unit;
  }
  return at;
}

/**
 * Writes everything of a node's payload but its child digests into `scratch.bytes` from 0:
 * `utf8(domain) 0x00 utf8(kind) 0x00 uvarint(#atoms) { atom }* 0x00 uvarint(childCount)`, where
 * the atoms are `atoms` followed by `extraAtoms`. Returns the offset at which the caller writes
 * `childCount` canonical digests, for which room is reserved. With `copyAtoms`, `scratch.atomCopy`
 * receives `atoms` as read, so a caller can keep exactly the values it hashed.
 *
 * Each value is checked where it is used: the kind is a string, the atoms a real array of
 * strings, each read once.
 */
export function writeIdPayloadHead(
  scratch: PayloadScratch,
  kind: string,
  atoms: readonly string[],
  extraAtoms: readonly string[],
  childCount: number,
  copyAtoms: boolean,
): number {
  // A non-primitive `kind` is memoized by OBJECT IDENTITY, so a stateful
  // `toString` is coerced once here and re-coerced on every call by the
  // pre-hoist encoder: same argument, different bytes. Refusing it also keeps
  // the cache keys provably strings rather than retained objects.
  if (typeof kind !== "string") throw new RangeError(`kind must be a string: ${typeof kind}`);
  // Canonical arrays only. The parameter is already TYPED as an array; this
  // makes that a checked fact rather than a hope. The encoder indexes where the
  // pre-hoist one used `for…of`, so any arraylike whose `length` and iterator
  // disagree would encode differently under the two — both returning, neither
  // raising, which is a different content id for the same argument.
  if (!Array.isArray(atoms)) throw new RangeError("atoms must be an array");
  // Read ONCE: the count written and the atoms written must agree.
  const atomCount = requireCount(atoms.length, "atom");
  const extraCount = extraAtoms.length;
  const head = kindHead(kind);

  let out = reserve(scratch, 0, head.length + MAX_UVARINT_BYTES);
  out.set(head, 0);
  let offset = writeUvarint(out, head.length, atomCount + extraCount);
  const copy: string[] | undefined =
    copyAtoms && atomCount > 0 ? new Array<string>(atomCount) : undefined;
  for (let i = 0; i < atomCount; i++) {
    const atom = atoms[i];
    // Checked where it is USED. Without this a real array that shrinks while it
    // is being walked (a getter on one element popping a later one, or a plain
    // sparse hole) would encode a phantom atom under a count that still says
    // two: a different content id for the same input, with nothing raised.
    if (typeof atom !== "string") throw new RangeError(`atom ${i} must be a string`);
    if (copy !== undefined) copy[i] = atom;
    offset = writeAtom(scratch, offset, atom);
  }
  for (let i = 0; i < extraCount; i++) offset = writeAtom(scratch, offset, extraAtoms[i]!);
  if (copyAtoms) scratch.atomCopy = copy ?? NO_ATOMS;
  out = reserve(
    scratch,
    offset,
    1 + MAX_UVARINT_BYTES + requireCount(childCount, "child") * CANONICAL_DIGEST_BYTES,
  );
  out[offset++] = 0;
  return writeUvarint(out, offset, childCount);
}

/**
 * payload = utf8(domain) 0x00 utf8(kind) 0x00
 *           uvarint(#atoms) { uvarint(byteLen(atom)) utf8(atom) }*
 *           0x00 uvarint(#children) { raw canonical child digest }*
 */
export function idPayload(
  kind: string,
  atoms: readonly string[],
  childDigests: readonly Uint8Array[],
): Uint8Array {
  // Same fence as the atoms (see `writeIdPayloadHead`). Every caller in the repo
  // passes a real array, so this refuses only inputs already outside the contract.
  if (!Array.isArray(childDigests)) throw new RangeError("childDigests must be an array");
  // Read ONCE: the buffer is reserved for this many digests and then filled against it.
  const childCount = requireCount(childDigests.length, "child");
  const scratch = payloadScratch();
  let offset = writeIdPayloadHead(scratch, kind, atoms, NO_ATOMS, childCount, false);
  const out = scratch.bytes;
  for (let i = 0; i < childCount; i++) {
    const digest = childDigests[i]!;
    // Checked HERE, against the same local the next line writes — not in an
    // earlier pass over the caller's array. Room is reserved at canonical digest
    // bytes per child, so a digest that is not exactly that would be written as
    // a short run followed by stale bytes: a wrong content id, produced
    // silently. A separate validating pass leaves a window in which the value
    // checked is not the value used (an element getter, a Proxy, a view over a
    // resizable ArrayBuffer).
    if (!isDigest(digest))
      throw new RangeError(`child digest must be ${CANONICAL_DIGEST_BYTES} bytes`);
    out.set(digest, offset);
    offset += CANONICAL_DIGEST_BYTES;
  }
  return out.slice(0, offset);
}
