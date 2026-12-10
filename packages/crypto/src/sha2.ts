/**
 * Synchronous SHA-256 on `@noble/hashes` alone, for callers that hash in a loop (the Cloudflare
 * proof-of-work) or must not pull the browser crypto module's Ed25519 and HMAC imports.
 */
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";

import type { CryptoInput } from "@karst/crypto/contract";
import { hexOf, inputBytes } from "@karst/crypto/crypto-common";

/** SHA-256 of bytes or of a string's UTF-8. */
export function sha256(data: CryptoInput): Uint8Array {
  return nobleSha256(inputBytes(data));
}

/** Lowercase hex SHA-256. */
export function sha256Hex(data: CryptoInput): string {
  return hexOf(sha256(data));
}
