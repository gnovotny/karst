/**
 * The workspace's one hash binding. Raw full-digest primitives remain
 * platform-invariant; the canonical Karst profile additionally owns width
 * and encoding through `canonical.ts`. Incremental adapters use
 * hash-wasm on Node and the WASM-free JS implementation in the browser,
 * with identity proved in `test/digest-identity.test.ts`.
 */

import type { CanonicalDigest } from "@karst/crypto/canonical";

/** The incremental full-digest shape retained for external BLAKE3-256 contracts. */
export interface Blake3Hasher {
  init(): void;
  update(payload: Uint8Array): void;
  digest(encoding: "binary"): Uint8Array;
}

/** The incremental shape canonical Karst identity walks drive. */
export interface CanonicalHasher {
  init(): void;
  update(payload: Uint8Array): void;
  digest(): CanonicalDigest;
}

/** The incremental shape a streamed body digest drives. */
export interface Sha256Stream {
  init(): void;
  update(payload: Uint8Array): void;
  /** Lowercase hex. */
  digest(): string;
}

/** Bytes, or a string taken as its UTF-8 encoding (a lone surrogate becomes U+FFFD). */
export type CryptoInput = Uint8Array | string;

/** The `randomToken` spellings: lowercase hex, or base64url without padding. */
export type RandomTokenEncoding = "hex" | "base64url";

/** A raw ed25519 key pair: the 32-byte RFC 8032 seed and the 32-byte public key. */
export interface Ed25519KeyPair {
  readonly secretKey: Uint8Array;
  readonly publicKey: Uint8Array;
}

/**
 * The synchronous crypto surface both bindings export: native `node:crypto` on Node, `@noble/*`
 * in the browser. `test/crypto-identity.test.ts` assigns each binding to this type and proves
 * the two produce identical bytes.
 */
export interface CryptoSurface {
  sha256(data: CryptoInput): Uint8Array;
  /** Lowercase hex. */
  sha256Hex(data: CryptoInput): string;
  /** Incremental SHA-256: native on Node, noble in the browser. */
  createSha256Stream(): Sha256Stream;
  /** A Subresource Integrity value, `sha384-<base64>`. */
  sha384Sri(data: CryptoInput): string;
  /** An npm/SRI integrity value, `sha512-<base64>`. */
  sha512Integrity(data: CryptoInput): string;
  hmacSha256(key: CryptoInput, data: CryptoInput): Uint8Array;
  /** False on a length mismatch; time depends on the lengths, never on the contents. */
  constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean;
  /** `bytes` bytes from `globalThis.crypto.getRandomValues`, encoded. */
  randomToken(bytes: number, encoding: RandomTokenEncoding): string;
  ed25519Generate(): Ed25519KeyPair;
  /** The 32-byte public key of the 32-byte seed `secretKey`. */
  ed25519PublicKey(secretKey: Uint8Array): Uint8Array;
  /** The 64-byte RFC 8032 signature of `message` under the 32-byte seed `secretKey`. */
  ed25519Sign(secretKey: Uint8Array, message: CryptoInput): Uint8Array;
  /** False, never a throw, for a key or signature of the wrong length or a bad encoding. */
  ed25519Verify(publicKey: Uint8Array, message: CryptoInput, signature: Uint8Array): boolean;
  /** `ed25519:<base64url>`, unpadded, of a 32-byte key. */
  formatEd25519Key(key: Uint8Array): string;
  /** The 32 bytes of an `ed25519:` key; any other spelling throws `RangeError`, whose message omits the text (it may hold a seed). */
  parseEd25519Key(text: string): Uint8Array;
  /**
   * XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha) under a 32-byte key and a 24-byte nonce: the
   * ciphertext followed by the 16-byte tag. Node has no native XChaCha, so both bindings share
   * one `@noble/ciphers` implementation.
   */
  xchacha20poly1305Seal(
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: CryptoInput,
    aad?: CryptoInput,
  ): Uint8Array;
  /** The plaintext of a sealed message; throws when the key, nonce, AAD or message differ from the seal's. */
  xchacha20poly1305Open(
    key: Uint8Array,
    nonce: Uint8Array,
    sealed: Uint8Array,
    aad?: CryptoInput,
  ): Uint8Array;
}
