/**
 * The platform-invariant half of the crypto surface (`CryptoSurface` in `contract.ts`): text
 * encodings, `randomToken`, the `ed25519:` key text form and XChaCha20-Poly1305 (`@noble/ciphers`
 * on both platforms; Node has no native XChaCha). Imported by BOTH crypto bindings
 * (`crypto-node.ts`, `crypto-browser.ts`), so these are one implementation, not two that agree.
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";

import type { CryptoInput, RandomTokenEncoding } from "@karst/crypto/contract";

/** ed25519 seed and public key length (RFC 8032). */
export const ED25519_KEY_BYTES = 32;
/** ed25519 signature length (RFC 8032). */
export const ED25519_SIGNATURE_BYTES = 64;

const ED25519_KEY_PREFIX = "ed25519:";
/** Unpadded base64url length of a 32-byte key: 256 bits in 6-bit characters. */
const ED25519_KEY_TEXT_CHARS = 43;
/** `getRandomValues` refuses more than this many bytes per call (Web Crypto, QuotaExceededError). */
const RANDOM_VALUES_MAX_BYTES = 65536;

const textEncoder = new TextEncoder();

/** The bytes of a `CryptoInput`: a `Uint8Array` as is, a string as UTF-8. */
export function inputBytes(data: CryptoInput): Uint8Array {
  return typeof data === "string" ? textEncoder.encode(data) : data;
}

const HEX = "0123456789abcdef";

/** Lowercase hex. */
export function hexOf(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += HEX[byte >> 4]! + HEX[byte & 15]!;
  return out;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** RFC 4648 base64 with `=` padding, or base64url (§5) without it. */
export function base64Of(bytes: Uint8Array, url: boolean): string {
  const alphabet = url ? BASE64URL : BASE64;
  let out = "";
  let at = 0;
  for (; at + 3 <= bytes.length; at += 3) {
    const word = (bytes[at]! << 16) | (bytes[at + 1]! << 8) | bytes[at + 2]!;
    out +=
      alphabet[word >> 18]! +
      alphabet[(word >> 12) & 63]! +
      alphabet[(word >> 6) & 63]! +
      alphabet[word & 63]!;
  }
  const rest = bytes.length - at;
  if (rest === 0) return out;
  const word = (bytes[at]! << 16) | (rest === 2 ? bytes[at + 1]! << 8 : 0);
  out += alphabet[word >> 18]! + alphabet[(word >> 12) & 63]!;
  if (rest === 2) out += alphabet[(word >> 6) & 63]!;
  return url ? out : out + (rest === 1 ? "==" : "=");
}

/** `bytes` random bytes from the platform generator, in `getRandomValues`-sized calls. */
export function randomBytes(bytes: number): Uint8Array {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new RangeError(`random byte count must be a non-negative integer, not ${bytes}`);
  }
  const out = new Uint8Array(bytes);
  for (let at = 0; at < bytes; at += RANDOM_VALUES_MAX_BYTES) {
    globalThis.crypto.getRandomValues(
      out.subarray(at, Math.min(bytes, at + RANDOM_VALUES_MAX_BYTES)),
    );
  }
  return out;
}

/** `bytes` random bytes as lowercase hex or unpadded base64url. */
export function randomToken(bytes: number, encoding: RandomTokenEncoding): string {
  if (encoding !== "hex" && encoding !== "base64url") {
    throw new TypeError(
      `random token encoding must be "hex" or "base64url", not ${String(encoding)}`,
    );
  }
  const random = randomBytes(bytes);
  return encoding === "hex" ? hexOf(random) : base64Of(random, true);
}

/** `ed25519:<base64url>` of a 32-byte ed25519 key. */
export function formatEd25519Key(key: Uint8Array): string {
  if (key.length !== ED25519_KEY_BYTES) {
    throw new RangeError(`ed25519 key must be ${ED25519_KEY_BYTES} bytes, not ${key.length}`);
  }
  return ED25519_KEY_PREFIX + base64Of(key, true);
}

/**
 * The 32 bytes of `ed25519:<base64url>`. Refuses every other spelling, including padding, the
 * standard alphabet and a final character with nonzero unused bits, so each key has exactly one
 * text form.
 */
export function parseEd25519Key(text: string): Uint8Array {
  if (
    typeof text !== "string" ||
    text.length !== ED25519_KEY_PREFIX.length + ED25519_KEY_TEXT_CHARS ||
    !text.startsWith(ED25519_KEY_PREFIX)
  ) {
    throw new RangeError(
      `ed25519 key text must be "${ED25519_KEY_PREFIX}" followed by ${ED25519_KEY_TEXT_CHARS} base64url characters`,
    );
  }
  const key = new Uint8Array(ED25519_KEY_BYTES);
  let bits = 0;
  let bitCount = 0;
  let at = 0;
  for (let index = ED25519_KEY_PREFIX.length; index < text.length; index++) {
    const value = BASE64URL.indexOf(text[index]!);
    if (value < 0)
      throw new RangeError("ed25519 key text has a character outside the base64url alphabet");
    bits = (bits << 6) | value;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      key[at++] = bits >> bitCount;
      bits &= (1 << bitCount) - 1;
    }
  }
  // 43 characters carry 258 bits; the last two must be zero.
  if (bits !== 0)
    throw new RangeError("ed25519 key text has nonzero unused bits in its last character");
  return key;
}

/**
 * XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha) of `plaintext` under a 32-byte key and a 24-byte
 * nonce: the ciphertext followed by the 16-byte Poly1305 tag. A nonce must never repeat under
 * one key.
 */
export function xchacha20poly1305Seal(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: CryptoInput,
  aad?: CryptoInput,
): Uint8Array {
  return xchacha20poly1305(key, nonce, aad === undefined ? undefined : inputBytes(aad)).encrypt(
    inputBytes(plaintext),
  );
}

/** The plaintext of `sealed`; throws when the key, nonce, AAD or sealed bytes differ from the seal's. */
export function xchacha20poly1305Open(
  key: Uint8Array,
  nonce: Uint8Array,
  sealed: Uint8Array,
  aad?: CryptoInput,
): Uint8Array {
  return xchacha20poly1305(key, nonce, aad === undefined ? undefined : inputBytes(aad)).decrypt(
    sealed,
  );
}
