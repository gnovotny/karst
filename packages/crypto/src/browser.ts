/**
 * Browser binding. Same surface as `node.ts`; never reaches `hash-wasm`, so a
 * `script-src 'self'` bundle never instantiates WebAssembly.
 * `packages/browser-shell/test/served-bundle-policy.test.ts` asserts this file
 * is the one that ships.
 */
import type { Blake3Hasher, CanonicalHasher, Sha256Stream } from "@karst/crypto/contract";
import { jsBlake3Hasher, jsCanonicalHasher, jsSha256Stream } from "@karst/crypto/js-primitives";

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
export {
  blake3_256,
  canonicalDigestInto,
  hashCanonical,
  hashCanonicalId,
  jsBlake3Hasher,
  jsCanonicalHasher,
} from "@karst/crypto/js-primitives";

let instance: Blake3Hasher | null = null;
let canonicalInstance: CanonicalHasher | null = null;

/**
 * The incremental BLAKE3-256 hasher for the NF merkle walk. Digest-identical to
 * the node binding's — proved over the real identity functions and every BLAKE3
 * chunk boundary in `test/digest-identity.test.ts`, not assumed.
 *
 * Async only because the node binding must be; no await ever suspends here.
 */
export function acquireBlake3_256(): Promise<Blake3Hasher> {
  instance ??= jsBlake3Hasher();
  return Promise.resolve(instance);
}

/**
 * Async-shaped to match the Node adapter; never suspends in the browser. The
 * shared instance is not reentrant, so one hash sequence must not interleave
 * with another.
 */
export function acquireCanonicalHasher(): Promise<CanonicalHasher> {
  canonicalInstance ??= jsCanonicalHasher();
  return Promise.resolve(canonicalInstance);
}

/** Incremental SHA-256 over a streamed body. */
export function createSha256Stream(): Sha256Stream {
  return jsSha256Stream();
}

/** Which branch of the `exports` map resolved — asserted by the bundle guard. */
export const HASH_BINDING = "browser";

export type {
  CryptoInput,
  CryptoSurface,
  Ed25519KeyPair,
  RandomTokenEncoding,
} from "@karst/crypto/contract";
export {
  constantTimeEqual,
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
} from "@karst/crypto/crypto-browser";
export { base64Of } from "@karst/crypto/crypto-common";
