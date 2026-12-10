/**
 * Node binding. The one-shot canonical digest, which the NF merkle walk uses,
 * hashes a payload of at most `JS_ONE_SHOT_MAX_BYTES` (256, four BLAKE3 blocks;
 * most walk payloads) with the in-place JS compression, which beats
 * `hash-wasm`'s per-call cost there (1.3-2x at 32-128 B, even at 256 B). From
 * 384 B up `hash-wasm` is faster (1.35x at one chunk, 1.1-1.3x past it), so
 * longer payloads use it once its instance is ready and the JS tree until then.
 * The incremental `acquireBlake3_256`/`acquireCanonicalHasher` are `hash-wasm`;
 * `blake3_256`, `jsBlake3Hasher` and `jsCanonicalHasher` are the JS ones at
 * every length. All produce identical bytes, proved in
 * `test/digest-identity.test.ts`. SHA-256 (one-shot and streamed),
 * SHA-384/512, HMAC and ed25519 are native `node:crypto` (`crypto-node.ts`);
 * XChaCha20-Poly1305 is `@noble/ciphers`, shared with the browser (`crypto-common.ts`).
 */
import { createBLAKE3, type IHasher } from "hash-wasm";

import {
  CANONICAL_DIGEST_BYTES,
  canonicalDigestFromBytes,
  formatCanonicalId,
  type CanonicalDigest,
  type CanonicalId,
} from "@karst/crypto/canonical";
import type { Blake3Hasher, CanonicalHasher } from "@karst/crypto/contract";
import {
  canonicalChunkDigestInto,
  canonicalDigestInto as jsCanonicalDigestInto,
  canonicalPayloadLength,
  requireDigestRange,
} from "@karst/crypto/js-primitives";

export type { CanonicalDigest, CanonicalDigestHex, CanonicalId } from "@karst/crypto/canonical";
export {
  CANONICAL_DIGEST_BYTES,
  CANONICAL_DIGEST_HEX_LENGTH,
  canonicalDigestBytes,
  canonicalDigestFromBytes,
  canonicalIdDigest,
  decodeCanonicalDigest,
  encodeCanonicalDigest,
  formatCanonicalId,
  isCanonicalId,
  parseCanonicalId,
} from "@karst/crypto/canonical";
export * from "@karst/crypto/identity";
export {
  canonicalJsonBytes,
  canonicalJsonEqual,
  canonicalJsonText,
} from "@karst/crypto/canonical-json";
export type { Blake3Hasher, CanonicalHasher, Sha256Stream } from "@karst/crypto/contract";
export { blake3_256, jsBlake3Hasher, jsCanonicalHasher } from "@karst/crypto/js-primitives";

/** Longest one-shot payload hashed in JS; `hash-wasm` is faster past it (see the module note). */
const JS_ONE_SHOT_MAX_BYTES = 256;

// Dedicated to one-shot hashing: never shared with the incremental walk
// hashers below, whose callers hold state between init and digest.
let oneShotCanonical: IHasher | undefined;

/** Resolves once `hashCanonical` uses `hash-wasm`; it stays on JS BLAKE3 if instantiation fails. */
export const canonicalHashAccelerated: Promise<boolean> = createBLAKE3(128).then(
  (hasher) => {
    oneShotCanonical = hasher;
    return true;
  },
  () => false,
);

/**
 * Writes the canonical digest (`CANONICAL_DIGEST_BYTES` of BLAKE3) of the first `length` bytes of
 * `payload` to `out` at `offset`: the raw bytes `hashCanonical` wraps, for a walk that keeps
 * digests by offset and hashes from a reused buffer.
 *
 * A payload of at most `JS_ONE_SHOT_MAX_BYTES` hashes in JS (see the module note); a longer one
 * goes through `hash-wasm` when it is ready.
 */
export function canonicalDigestInto(
  payload: Uint8Array,
  out: Uint8Array,
  offset: number,
  length: number = payload.length,
): void {
  requireDigestRange(payload, out, offset, length);
  if (length <= JS_ONE_SHOT_MAX_BYTES) {
    canonicalChunkDigestInto(payload, out, offset, length);
    return;
  }
  const hasher = oneShotCanonical;
  if (hasher === undefined) {
    jsCanonicalDigestInto(payload, out, offset, length);
    return;
  }
  // Synchronous init/update/digest: no other caller can interleave. `set` copies the
  // elements, so the hash-wasm realm of the digest does not matter.
  hasher.init();
  hasher.update(payload.subarray(0, length));
  out.set(hasher.digest("binary") as Uint8Array, offset);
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

let instance: Promise<Blake3Hasher> | null = null;
let canonicalInstance: Promise<CanonicalHasher> | null = null;

/**
 * The incremental BLAKE3-256 hasher for the NF merkle walk. One process-wide
 * instance, as each call site's private singleton was before this package.
 *
 * The returned hasher is NOT reentrant: `init`/`update`/`digest` is one
 * sequence, and a caller that interleaves two walks on it will read the other
 * walk's bytes. Every caller is synchronous between `init` and `digest`, which
 * is what makes sharing safe; `theming/recipes.ts` additionally serializes its
 * precompiles for the same reason.
 */
export function acquireBlake3_256(): Promise<Blake3Hasher> {
  instance ??= createBLAKE3(256).then((hasher): Blake3Hasher => ({
    init: () => hasher.init(),
    update: (payload) => hasher.update(payload),
    digest: (encoding) => {
      if (encoding !== "binary") {
        throw new TypeError(
          `blake3 hasher supports only the "binary" digest encoding, not ${String(encoding)}`,
        );
      }
      return hasher.digest("binary");
    },
  }));
  return instance;
}

/**
 * Incremental canonical Karst identity hasher. The full BLAKE3 primitive
 * remains separate for external protocols that explicitly require 256 bits.
 * The process-wide instance is not reentrant: callers must keep each
 * `init`/`update`/`digest` sequence synchronous and non-interleaved.
 */
export function acquireCanonicalHasher(): Promise<CanonicalHasher> {
  canonicalInstance ??= createBLAKE3(128).then((hasher): CanonicalHasher => ({
    init: () => hasher.init(),
    update: (payload) => hasher.update(payload),
    digest: () => canonicalDigestFromBytes(hasher.digest("binary") as Uint8Array),
  }));
  return canonicalInstance;
}

/** Which branch of the `exports` map resolved — asserted by the bundle guard. */
export const HASH_BINDING = "node";

export type {
  CryptoInput,
  CryptoSurface,
  Ed25519KeyPair,
  RandomTokenEncoding,
} from "@karst/crypto/contract";
export {
  constantTimeEqual,
  createSha256Stream,
  ed25519Generate,
  ed25519PublicKey,
  ed25519Sign,
  ed25519Verify,
  formatEd25519Key,
  hmacSha256,
  parseEd25519Key,
  randomToken,
  sha256,
  sha256Hex,
  sha384Sri,
  sha512Integrity,
  xchacha20poly1305Open,
  xchacha20poly1305Seal,
} from "@karst/crypto/crypto-node";
export { base64Of } from "@karst/crypto/crypto-common";
