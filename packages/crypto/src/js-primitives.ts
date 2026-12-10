/**
 * The WASM-free implementations. Imported by BOTH platform entries —
 * synchronous raw hashes and the canonical Karst digest are
 * platform-invariant on purpose. Prefix and encoding policy lives in
 * `canonical.ts`.
 *
 * BLAKE3 is the hand-written compression below at every length (the full chunk tree); SHA-256 is
 * `@noble/hashes`.
 */
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";

import {
  CANONICAL_DIGEST_BYTES,
  canonicalDigestFromBytes,
  formatCanonicalId,
  unsignedByteCount,
  type CanonicalDigest,
  type CanonicalId,
} from "@karst/crypto/canonical";
import type { Blake3Hasher, CanonicalHasher, Sha256Stream } from "@karst/crypto/contract";

const HEX = "0123456789abcdef";

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += HEX[byte >> 4]! + HEX[byte & 15]!;
  return out;
}

/** BLAKE3 chunk length. A payload of at most this many bytes is one chunk. */
const BLAKE3_CHUNK_BYTES = 1024;
const BLOCK_BYTES = 64;
/** Blocks a chunk compresses before its last, which carries `CHUNK_END`. */
const LAST_BLOCK_OF_CHUNK = BLAKE3_CHUNK_BYTES / BLOCK_BYTES - 1;
/** Subtree chaining values a tree keeps at most: one per level, up to BLAKE3's 2^64-byte limit. */
const MAX_TREE_DEPTH = 54;
const CHUNK_START = 1;
const CHUNK_END = 2;
const PARENT = 4;
const ROOT = 8;
const IV0 = 0x6a09e667;
const IV1 = 0xbb67ae85;
const IV2 = 0x3c6ef372;
const IV3 = 0xa54ff53a;
const IV4 = 0x510e527f;
const IV5 = 0x9b05688c;
const IV6 = 0x1f83d9ab;
const IV7 = 0x5be0cd19;

/** Chaining value between blocks of a single-chunk payload, then its root output words. */
const chunkCv = new Int32Array(8);
/** The block being compressed as 16 little-endian message words: chunk bytes, or two child CVs. */
const blockWords = new Int32Array(16);
/** The chaining value `finishTree` folds up the stack, then the root output words. */
const outputCv = new Int32Array(8);

/**
 * One BLAKE3 compression of the 16 message words `m[at..at + 16)` (`blockWords`, or an aligned
 * view of the input) into `cv` (the key words in, the output words out), keeping the first eight
 * output words (`v[i] ^ v[i + 8]`), which are both the next chaining value and, under `ROOT`, the
 * first 32 output bytes. `counter` is the chunk index (0 for a parent node), split into its low and
 * high 32-bit words. The message permutation is applied to locals between rounds.
 */
function compress(
  cv: Int32Array,
  m: Int32Array,
  at: number,
  counter: number,
  blockLength: number,
  flags: number,
): void {
  let v0 = cv[0]!,
    v1 = cv[1]!,
    v2 = cv[2]!,
    v3 = cv[3]!;
  let v4 = cv[4]!,
    v5 = cv[5]!,
    v6 = cv[6]!,
    v7 = cv[7]!;
  let v8 = IV0 | 0,
    v9 = IV1 | 0,
    v10 = IV2 | 0,
    v11 = IV3 | 0;
  let v12 = counter | 0,
    v13 = (counter / 0x100000000) | 0,
    v14 = blockLength,
    v15 = flags;
  let m0 = m[at]!,
    m1 = m[at + 1]!,
    m2 = m[at + 2]!,
    m3 = m[at + 3]!;
  let m4 = m[at + 4]!,
    m5 = m[at + 5]!,
    m6 = m[at + 6]!,
    m7 = m[at + 7]!;
  let m8 = m[at + 8]!,
    m9 = m[at + 9]!,
    m10 = m[at + 10]!,
    m11 = m[at + 11]!;
  let m12 = m[at + 12]!,
    m13 = m[at + 13]!,
    m14 = m[at + 14]!,
    m15 = m[at + 15]!;
  let x = 0;
  for (let round = 0; ; round++) {
    // G(v0, v4, v8, v12, m0, m1)
    v0 = (v0 + v4 + m0) | 0;
    x = v12 ^ v0;
    v12 = (x >>> 16) | (x << 16);
    v8 = (v8 + v12) | 0;
    x = v4 ^ v8;
    v4 = (x >>> 12) | (x << 20);
    v0 = (v0 + v4 + m1) | 0;
    x = v12 ^ v0;
    v12 = (x >>> 8) | (x << 24);
    v8 = (v8 + v12) | 0;
    x = v4 ^ v8;
    v4 = (x >>> 7) | (x << 25);
    // G(v1, v5, v9, v13, m2, m3)
    v1 = (v1 + v5 + m2) | 0;
    x = v13 ^ v1;
    v13 = (x >>> 16) | (x << 16);
    v9 = (v9 + v13) | 0;
    x = v5 ^ v9;
    v5 = (x >>> 12) | (x << 20);
    v1 = (v1 + v5 + m3) | 0;
    x = v13 ^ v1;
    v13 = (x >>> 8) | (x << 24);
    v9 = (v9 + v13) | 0;
    x = v5 ^ v9;
    v5 = (x >>> 7) | (x << 25);
    // G(v2, v6, v10, v14, m4, m5)
    v2 = (v2 + v6 + m4) | 0;
    x = v14 ^ v2;
    v14 = (x >>> 16) | (x << 16);
    v10 = (v10 + v14) | 0;
    x = v6 ^ v10;
    v6 = (x >>> 12) | (x << 20);
    v2 = (v2 + v6 + m5) | 0;
    x = v14 ^ v2;
    v14 = (x >>> 8) | (x << 24);
    v10 = (v10 + v14) | 0;
    x = v6 ^ v10;
    v6 = (x >>> 7) | (x << 25);
    // G(v3, v7, v11, v15, m6, m7)
    v3 = (v3 + v7 + m6) | 0;
    x = v15 ^ v3;
    v15 = (x >>> 16) | (x << 16);
    v11 = (v11 + v15) | 0;
    x = v7 ^ v11;
    v7 = (x >>> 12) | (x << 20);
    v3 = (v3 + v7 + m7) | 0;
    x = v15 ^ v3;
    v15 = (x >>> 8) | (x << 24);
    v11 = (v11 + v15) | 0;
    x = v7 ^ v11;
    v7 = (x >>> 7) | (x << 25);
    // G(v0, v5, v10, v15, m8, m9)
    v0 = (v0 + v5 + m8) | 0;
    x = v15 ^ v0;
    v15 = (x >>> 16) | (x << 16);
    v10 = (v10 + v15) | 0;
    x = v5 ^ v10;
    v5 = (x >>> 12) | (x << 20);
    v0 = (v0 + v5 + m9) | 0;
    x = v15 ^ v0;
    v15 = (x >>> 8) | (x << 24);
    v10 = (v10 + v15) | 0;
    x = v5 ^ v10;
    v5 = (x >>> 7) | (x << 25);
    // G(v1, v6, v11, v12, m10, m11)
    v1 = (v1 + v6 + m10) | 0;
    x = v12 ^ v1;
    v12 = (x >>> 16) | (x << 16);
    v11 = (v11 + v12) | 0;
    x = v6 ^ v11;
    v6 = (x >>> 12) | (x << 20);
    v1 = (v1 + v6 + m11) | 0;
    x = v12 ^ v1;
    v12 = (x >>> 8) | (x << 24);
    v11 = (v11 + v12) | 0;
    x = v6 ^ v11;
    v6 = (x >>> 7) | (x << 25);
    // G(v2, v7, v8, v13, m12, m13)
    v2 = (v2 + v7 + m12) | 0;
    x = v13 ^ v2;
    v13 = (x >>> 16) | (x << 16);
    v8 = (v8 + v13) | 0;
    x = v7 ^ v8;
    v7 = (x >>> 12) | (x << 20);
    v2 = (v2 + v7 + m13) | 0;
    x = v13 ^ v2;
    v13 = (x >>> 8) | (x << 24);
    v8 = (v8 + v13) | 0;
    x = v7 ^ v8;
    v7 = (x >>> 7) | (x << 25);
    // G(v3, v4, v9, v14, m14, m15)
    v3 = (v3 + v4 + m14) | 0;
    x = v14 ^ v3;
    v14 = (x >>> 16) | (x << 16);
    v9 = (v9 + v14) | 0;
    x = v4 ^ v9;
    v4 = (x >>> 12) | (x << 20);
    v3 = (v3 + v4 + m15) | 0;
    x = v14 ^ v3;
    v14 = (x >>> 8) | (x << 24);
    v9 = (v9 + v14) | 0;
    x = v4 ^ v9;
    v4 = (x >>> 7) | (x << 25);
    if (round === 6) break;
    // Message permutation [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8].
    const p0 = m2,
      p1 = m6,
      p2 = m3,
      p3 = m10,
      p4 = m7,
      p5 = m0,
      p6 = m4,
      p7 = m13;
    const p8 = m1,
      p9 = m11,
      p10 = m12,
      p11 = m5,
      p12 = m9,
      p13 = m14,
      p14 = m15,
      p15 = m8;
    m0 = p0;
    m1 = p1;
    m2 = p2;
    m3 = p3;
    m4 = p4;
    m5 = p5;
    m6 = p6;
    m7 = p7;
    m8 = p8;
    m9 = p9;
    m10 = p10;
    m11 = p11;
    m12 = p12;
    m13 = p13;
    m14 = p14;
    m15 = p15;
  }
  cv[0] = v0 ^ v8;
  cv[1] = v1 ^ v9;
  cv[2] = v2 ^ v10;
  cv[3] = v3 ^ v11;
  cv[4] = v4 ^ v12;
  cv[5] = v5 ^ v13;
  cv[6] = v6 ^ v14;
  cv[7] = v7 ^ v15;
}

/** Loads `payload[start..start + blockLength)` as little-endian words, zero-padded to 64 bytes. */
function loadBlock(payload: Uint8Array, start: number, blockLength: number): void {
  const block = blockWords;
  const fullWords = blockLength >> 2;
  let word = 0;
  for (let at = start; word < fullWords; word++, at += 4) {
    block[word] =
      payload[at]! | (payload[at + 1]! << 8) | (payload[at + 2]! << 16) | (payload[at + 3]! << 24);
  }
  if (word === 16) return;
  let tail = 0;
  for (let at = start + (word << 2), shift = 0; at < start + blockLength; at++, shift += 8)
    tail |= payload[at]! << shift;
  block[word++] = tail;
  while (word < 16) block[word++] = 0;
}

function resetCv(cv: Int32Array): void {
  cv[0] = IV0;
  cv[1] = IV1;
  cv[2] = IV2;
  cv[3] = IV3;
  cv[4] = IV4;
  cv[5] = IV5;
  cv[6] = IV6;
  cv[7] = IV7;
}

/** Writes the first `byteCount` (a multiple of 4, at most 32) bytes of output words `cv`. */
function writeOutput(cv: Int32Array, out: Uint8Array, offset: number, byteCount: number): void {
  for (let word = 0, at = offset; at < offset + byteCount; word++, at += 4) {
    const value = cv[word]!;
    out[at] = value;
    out[at + 1] = value >>> 8;
    out[at + 2] = value >>> 16;
    out[at + 3] = value >>> 24;
  }
}

/**
 * The BLAKE3 hash of a payload of at most one chunk into `chunkCv`: one chunk with counter 0 whose
 * last block is also the root, so no tree state is needed.
 */
function hashOneChunk(payload: Uint8Array, length: number): void {
  const cv = chunkCv;
  resetCv(cv);
  let start = 0;
  let flags = CHUNK_START;
  // Every full block but the last chains; the last block (possibly empty or partial) is the root.
  while (length - start > BLOCK_BYTES) {
    loadBlock(payload, start, BLOCK_BYTES);
    compress(cv, blockWords, 0, 0, BLOCK_BYTES, flags);
    flags = 0;
    start += BLOCK_BYTES;
  }
  const blockLength = length - start;
  loadBlock(payload, start, blockLength);
  compress(cv, blockWords, 0, 0, blockLength, flags | CHUNK_END | ROOT);
}

/**
 * The incremental BLAKE3 state for input of any length: the current chunk, the bytes of its
 * current block, and a stack of completed subtrees' chaining values. A full block stays buffered
 * until more input arrives, because the input's last block must carry `CHUNK_END` and, for a
 * single-chunk input, `ROOT`; a finished chunk's chaining value is pushed only once the next chunk
 * starts, for the same reason. Each incremental hasher owns one; one-shot hashing past one chunk
 * shares `oneShotTree`.
 */
class Blake3Tree {
  /** Chaining value of the current chunk. */
  readonly cv = new Int32Array(8);
  /** The current block's bytes, `blockLength` of them, not yet compressed. */
  readonly block = new Uint8Array(BLOCK_BYTES);
  /** Chaining values of completed subtrees, eight words each, largest (leftmost) first. */
  readonly stack = new Int32Array(MAX_TREE_DEPTH * 8);
  blockLength = 0;
  /** Blocks of the current chunk already compressed. */
  blocksCompressed = 0;
  /** Index of the current chunk: the chunks before it are finished. */
  chunkCounter = 0;
  /** Chaining values on `stack`. */
  depth = 0;

  constructor() {
    resetCv(this.cv);
  }

  reset(): void {
    resetCv(this.cv);
    this.blockLength = 0;
    this.blocksCompressed = 0;
    this.chunkCounter = 0;
    this.depth = 0;
  }
}

/** One-shot hashing's tree. Not reentrant (module scratch), which a synchronous function never is. */
const oneShotTree = new Blake3Tree();

/** Loads child chaining values `stack[offset..offset + 8)` and `right` as a parent block. */
function loadParent(stack: Int32Array, offset: number, right: Int32Array): void {
  const block = blockWords;
  for (let word = 0; word < 8; word++) {
    block[word] = stack[offset + word]!;
    block[word + 8] = right[word]!;
  }
}

/**
 * Compresses `m[at..at + 16)` as the next full block of `tree`'s current chunk, which more input is
 * known to follow. The chunk's last block finishes it: its chaining value goes on the stack, and
 * each subtree it completes merges with its left sibling into a parent (one per trailing zero bit
 * of the finished chunk count), so the stack holds one chaining value per 1 bit of that count.
 */
function compressTreeBlock(tree: Blake3Tree, m: Int32Array, at: number): void {
  const cv = tree.cv;
  const blocks = tree.blocksCompressed;
  const flags = blocks === 0 ? CHUNK_START : 0;
  tree.blockLength = 0;
  if (blocks < LAST_BLOCK_OF_CHUNK) {
    compress(cv, m, at, tree.chunkCounter, BLOCK_BYTES, flags);
    tree.blocksCompressed = blocks + 1;
    return;
  }
  compress(cv, m, at, tree.chunkCounter, BLOCK_BYTES, flags | CHUNK_END);
  const stack = tree.stack;
  let depth = tree.depth;
  // `/ 2`, not `>>`: the count may pass 2^31. `& 1` reads its low bit exactly up to 2^53.
  for (let chunks = tree.chunkCounter + 1; (chunks & 1) === 0; chunks /= 2) {
    depth--;
    loadParent(stack, depth * 8, cv);
    resetCv(cv);
    compress(cv, blockWords, 0, 0, BLOCK_BYTES, PARENT);
  }
  stack.set(cv, depth * 8);
  tree.depth = depth + 1;
  resetCv(cv);
  tree.chunkCounter++;
  tree.blocksCompressed = 0;
}

/** Whether an `Int32Array` view reads little-endian words, as BLAKE3 defines its message words. */
const LITTLE_ENDIAN = new Uint8Array(Int32Array.of(1).buffer)[0] === 1;

/**
 * Adds `input[start..end)` to `tree`. Whole blocks are compressed straight from the input; only a
 * partial block, or a full one that may be the input's last, is copied into `tree.block`. A run of
 * more than one chunk at a 4-byte-aligned address is read through one `Int32Array` view of the
 * input instead of byte by byte (about a fifth of the cost per KiB); the view is the only
 * allocation, and only such a run pays it.
 */
function absorbTree(tree: Blake3Tree, input: Uint8Array, start: number, end: number): void {
  const block = tree.block;
  let at = start;
  while (at < end) {
    if (tree.blockLength === BLOCK_BYTES) {
      loadBlock(block, 0, BLOCK_BYTES);
      compressTreeBlock(tree, blockWords, 0);
    }
    if (tree.blockLength === 0 && end - at > BLOCK_BYTES) {
      const address = input.byteOffset + at;
      if (LITTLE_ENDIAN && end - at > BLAKE3_CHUNK_BYTES && (address & 3) === 0) {
        const words = new Int32Array(input.buffer, address, (end - at) >> 2);
        let word = 0;
        while (end - at > BLOCK_BYTES) {
          compressTreeBlock(tree, words, word);
          word += 16;
          at += BLOCK_BYTES;
        }
      } else {
        while (end - at > BLOCK_BYTES) {
          loadBlock(input, at, BLOCK_BYTES);
          compressTreeBlock(tree, blockWords, 0);
          at += BLOCK_BYTES;
        }
      }
    }
    let fill = tree.blockLength;
    const stop = Math.min(at + BLOCK_BYTES - fill, end);
    while (at < stop) block[fill++] = input[at++]!;
    tree.blockLength = fill;
  }
}

/**
 * Writes the first `byteCount` (a multiple of 4, at most 32) bytes of `tree`'s BLAKE3 output to
 * `out` at `offset`, leaving `tree` unchanged. The buffered block ends the current chunk; its
 * chaining value then folds up the stack through parent nodes, and the last compression, of the
 * chunk itself when there is no stack, carries `ROOT`. Output past 32 bytes (the XOF) is not
 * implemented: no caller reads it.
 */
function finishTree(tree: Blake3Tree, out: Uint8Array, offset: number, byteCount: number): void {
  const cv = outputCv;
  const stack = tree.stack;
  let depth = tree.depth;
  cv.set(tree.cv);
  loadBlock(tree.block, 0, tree.blockLength);
  const chunkFlags = (tree.blocksCompressed === 0 ? CHUNK_START : 0) | CHUNK_END;
  compress(
    cv,
    blockWords,
    0,
    tree.chunkCounter,
    tree.blockLength,
    depth === 0 ? chunkFlags | ROOT : chunkFlags,
  );
  while (depth > 0) {
    depth--;
    loadParent(stack, depth * 8, cv);
    resetCv(cv);
    compress(cv, blockWords, 0, 0, BLOCK_BYTES, depth === 0 ? PARENT | ROOT : PARENT);
  }
  writeOutput(cv, out, offset, byteCount);
}

/**
 * Writes the first `byteCount` (a multiple of 4, at most 32) bytes of the BLAKE3 hash of
 * `payload[0..length)` to `out` at `offset`. Not reentrant (module scratch).
 */
function blake3Into(
  payload: Uint8Array,
  length: number,
  out: Uint8Array,
  offset: number,
  byteCount: number,
): void {
  if (length <= BLAKE3_CHUNK_BYTES) {
    hashOneChunk(payload, length);
    writeOutput(chunkCv, out, offset, byteCount);
    return;
  }
  const tree = oneShotTree;
  tree.reset();
  absorbTree(tree, payload, 0, length);
  finishTree(tree, out, offset, byteCount);
}

/**
 * BLAKE3-256, synchronous, no WebAssembly. Digest-identical to `@noble/hashes` and `hash-wasm` at
 * every length, proved in `test/digest-identity.test.ts`.
 */
export function blake3_256(payload: Uint8Array): Uint8Array {
  const digest = new Uint8Array(32);
  blake3Into(payload, blake3PayloadLength(payload), digest, 0, 32);
  return digest;
}

/**
 * The byte count of a raw BLAKE3 input, refusing anything but unsigned bytes for the reason
 * `canonicalPayloadLength` gives: the hash reads elements.
 */
function blake3PayloadLength(payload: Uint8Array): number {
  const length = unsignedByteCount(payload);
  if (length === undefined) throw new TypeError("blake3 payload must be a Uint8Array");
  return length;
}

/**
 * The canonical (16-byte) BLAKE3 digest of a payload of at most one 1024-byte chunk, written to
 * `out` at `offset`. Such a payload is hashed as one chunk with counter 0 whose last block is also
 * the root, so no tree state is touched; every NF merkle payload but the widest lists fits.
 * Returns false, writing nothing, for a longer payload. The Node binding's short-payload path.
 *
 * Not reentrant (module scratch), which a synchronous function never is. Digest-identical to
 * `@noble/hashes` and `hash-wasm`, proved in `test/digest-identity.test.ts`.
 */
export function canonicalChunkDigestInto(
  payload: Uint8Array,
  out: Uint8Array,
  offset: number,
  length: number = payload.length,
): boolean {
  if (length > BLAKE3_CHUNK_BYTES) return false;
  hashOneChunk(payload, length);
  const cv = chunkCv;
  for (let word = 0, at = offset; word < 4; word++, at += 4) {
    const value = cv[word]!;
    out[at] = value;
    out[at + 1] = value >>> 8;
    out[at + 2] = value >>> 16;
    out[at + 3] = value >>> 24;
  }
  return true;
}

/**
 * Writes the canonical digest (`CANONICAL_DIGEST_BYTES` of BLAKE3) of the first `length` bytes of
 * `payload` to `out` at `offset`: the raw bytes `hashCanonical` wraps, for a walk that keeps
 * digests by offset and hashes from a reused buffer. Any length, in JS.
 */
export function canonicalDigestInto(
  payload: Uint8Array,
  out: Uint8Array,
  offset: number,
  length: number = payload.length,
): void {
  requireDigestRange(payload, out, offset, length);
  if (canonicalChunkDigestInto(payload, out, offset, length)) return;
  const tree = oneShotTree;
  tree.reset();
  absorbTree(tree, payload, 0, length);
  finishTree(tree, out, offset, CANONICAL_DIGEST_BYTES);
}

/**
 * Refuses a `canonicalDigestInto` range outside its buffers: `length` past the payload would hash
 * bytes that are not there as zeros, and an `offset` past `out` would drop digest bytes silently.
 */
export function requireDigestRange(
  payload: Uint8Array,
  out: Uint8Array,
  offset: number,
  length: number,
): void {
  if (
    length >>> 0 !== length ||
    length > payload.length ||
    offset >>> 0 !== offset ||
    offset + CANONICAL_DIGEST_BYTES > out.length
  ) {
    throw new RangeError(
      `canonical digest range out of bounds: length ${length}, offset ${offset}`,
    );
  }
}

/**
 * The byte count of a `hashCanonical` payload, which must be a typed array of unsigned bytes. The
 * JS hash reads elements, so a wider or signed typed array, or a plain array, would otherwise hash
 * as something other than its bytes; the count comes from the internal slot, not a getter.
 */
export function canonicalPayloadLength(payload: Uint8Array): number {
  const length = unsignedByteCount(payload);
  if (length === undefined) throw new TypeError("canonical hash payload must be a Uint8Array");
  return length;
}

/** Canonical Karst identity digest. Width and ownership live in `canonical.ts`. */
export function hashCanonical(payload: Uint8Array): CanonicalDigest {
  const digest = new Uint8Array(CANONICAL_DIGEST_BYTES);
  canonicalDigestInto(payload, digest, 0, canonicalPayloadLength(payload));
  return canonicalDigestFromBytes(digest);
}

/** Hash canonical bytes and format their exact domain-prefixed identity. */
export function hashCanonicalId<const Prefix extends string>(
  prefix: Prefix,
  payload: Uint8Array,
): CanonicalId<Prefix> {
  return formatCanonicalId(prefix, hashCanonical(payload));
}

/** SHA-256, synchronous, no WebAssembly. */
export function sha256(payload: Uint8Array): Uint8Array {
  return nobleSha256(payload);
}

/**
 * Incremental BLAKE3-256 in the shape `assignContentIds` drives. `init()`
 * discards any partial state, so one instance is reusable across a merkle walk
 * exactly as the hash-wasm hasher is — including the requirement that callers
 * not interleave two walks on one instance.
 */
export function jsBlake3Hasher(): Blake3Hasher {
  const tree = new Blake3Tree();
  return {
    init() {
      tree.reset();
    },
    update(payload) {
      absorbTree(tree, payload, 0, blake3PayloadLength(payload));
    },
    digest(encoding) {
      // The declared parameter was being ignored. Only `"binary"` is defined by
      // `Blake3Hasher`, and every caller passes it — but a silently wrong return
      // for some future spelling is the uncoded-escape shape, so refuse instead.
      if (encoding !== "binary") {
        throw new TypeError(
          `blake3 hasher supports only the "binary" digest encoding, not ${String(encoding)}`,
        );
      }
      const digest = new Uint8Array(32);
      finishTree(tree, digest, 0, 32);
      return digest;
    },
  };
}

/** `jsCanonicalHasher` digest bytes; `canonicalDigestFromBytes` copies them out. */
const canonicalDigestScratch = new Uint8Array(CANONICAL_DIGEST_BYTES);

/** WASM-free incremental canonical identity hasher. */
export function jsCanonicalHasher(): CanonicalHasher {
  const tree = new Blake3Tree();
  return {
    init() {
      tree.reset();
    },
    update(payload) {
      absorbTree(tree, payload, 0, canonicalPayloadLength(payload));
    },
    digest() {
      finishTree(tree, canonicalDigestScratch, 0, CANONICAL_DIGEST_BYTES);
      return canonicalDigestFromBytes(canonicalDigestScratch);
    },
  };
}

/** Incremental SHA-256 over a streamed body; digest is lowercase hex. */
export function jsSha256Stream(): Sha256Stream {
  let state = nobleSha256.create();
  return {
    init() {
      state = nobleSha256.create();
    },
    update(payload) {
      state.update(payload);
    },
    digest() {
      return toHex(state.digest());
    },
  };
}
