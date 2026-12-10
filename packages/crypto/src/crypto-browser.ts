/**
 * Browser crypto binding: `@noble/hashes` and `@noble/curves`, no WebAssembly and no `node:*`
 * import. Digest-identical to `crypto-node.ts` and to the published NIST, RFC 4231 and RFC 8032
 * vectors, proved in `test/crypto-identity.test.ts`.
 *
 * ed25519 verification is RFC 8032 strict (`zip215: false`): canonical point and scalar
 * encodings only, as OpenSSL accepts, not the ZIP-215 rules noble defaults to. Strict mode also
 * refuses small-order public keys, which OpenSSL does not; no honestly generated key is one.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import {
  sha256 as nobleSha256,
  sha384 as nobleSha384,
  sha512 as nobleSha512,
} from "@noble/hashes/sha2.js";

import type { CryptoInput, Ed25519KeyPair } from "@karst/crypto/contract";
import {
  base64Of,
  ED25519_KEY_BYTES,
  ED25519_SIGNATURE_BYTES,
  inputBytes,
  randomBytes,
} from "@karst/crypto/crypto-common";

export {
  formatEd25519Key,
  parseEd25519Key,
  randomToken,
  xchacha20poly1305Open,
  xchacha20poly1305Seal,
} from "@karst/crypto/crypto-common";

export { sha256, sha256Hex } from "@karst/crypto/sha2";

/** The Subresource Integrity value `sha384-<base64>`. */
export function sha384Sri(data: CryptoInput): string {
  return `sha384-${base64Of(nobleSha384(inputBytes(data)), false)}`;
}

/** The npm/SRI integrity value `sha512-<base64>`. */
export function sha512Integrity(data: CryptoInput): string {
  return `sha512-${base64Of(nobleSha512(inputBytes(data)), false)}`;
}

/** HMAC-SHA256 (RFC 2104). */
export function hmacSha256(key: CryptoInput, data: CryptoInput): Uint8Array {
  return hmac(nobleSha256, inputBytes(key), inputBytes(data));
}

/**
 * Whether `a` and `b` hold the same bytes. Every byte of the shorter length is compared with no
 * early exit, so the time depends on the lengths only; a length mismatch is false.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const shorter = Math.min(a.length, b.length);
  let difference = a.length ^ b.length;
  for (let index = 0; index < shorter; index++) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

/** A fresh raw ed25519 key pair; the seed comes from `getRandomValues`. */
export function ed25519Generate(): Ed25519KeyPair {
  const secretKey = randomBytes(ED25519_KEY_BYTES);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

/** The 32-byte public key of the 32-byte seed `secretKey`. */
export function ed25519PublicKey(secretKey: Uint8Array): Uint8Array {
  requireSecretKey(secretKey);
  return ed25519.getPublicKey(secretKey);
}

/** The 64-byte RFC 8032 signature of `message` under the 32-byte seed `secretKey`. */
export function ed25519Sign(secretKey: Uint8Array, message: CryptoInput): Uint8Array {
  requireSecretKey(secretKey);
  return ed25519.sign(inputBytes(message), secretKey);
}

function requireSecretKey(secretKey: Uint8Array): void {
  if (secretKey.length !== ED25519_KEY_BYTES) {
    throw new RangeError(
      `ed25519 secret key must be ${ED25519_KEY_BYTES} bytes, not ${secretKey.length}`,
    );
  }
}

/** Whether `signature` signs `message` under `publicKey`; false for any malformed input. */
export function ed25519Verify(
  publicKey: Uint8Array,
  message: CryptoInput,
  signature: Uint8Array,
): boolean {
  if (publicKey.length !== ED25519_KEY_BYTES || signature.length !== ED25519_SIGNATURE_BYTES)
    return false;
  return ed25519.verify(signature, inputBytes(message), publicKey, { zip215: false });
}
