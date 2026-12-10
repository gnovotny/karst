/**
 * Content addressing — object key = `sha256-` + 64 lowercase hex.
 * Idempotent duplicate uploads share the same key; the optional client hash
 * is checked against the streamed digest and refused on mismatch.
 */

import { sha256Hex } from "@karst/crypto";

export type ContentHash = `sha256-${string}`;

const CONTENT_HASH_RE = /^sha256-[0-9a-f]{64}$/;

/** Validate and narrow a string to ContentHash; throws on invalid form. */
export function assertContentHash(s: string): ContentHash {
  if (!CONTENT_HASH_RE.test(s)) {
    throw new Error(`invalid content hash (want sha256- + 64 lowercase hex): ${JSON.stringify(s)}`);
  }
  return s as ContentHash;
}

/** Type guard for the content-address key format. */
export function isContentHash(s: string): s is ContentHash {
  return CONTENT_HASH_RE.test(s);
}

/** SHA-256 over bytes → `sha256-<64 lowercase hex>`. */
export function contentHashOf(bytes: Uint8Array): ContentHash {
  const digest = sha256Hex(bytes);
  return `sha256-${digest}` as ContentHash;
}

/**
 * When the client supplies a sha256, it must equal the digest of the
 * streamed bytes. Missing client hash (`undefined` / `null`) is fine (server
 * computes the key). An explicitly-supplied empty string is **malformed**
 * (distinct from "not supplied") and is refused.
 * Throws on mismatch or invalid client form.
 */
export function assertClientHashMatches(
  clientHash: string | undefined | null,
  actual: ContentHash,
): void {
  if (clientHash == null) return;
  if (clientHash === "") {
    throw new Error(`content hash malformed («A1»): empty client hash is not a valid omission`);
  }
  const expected = assertContentHash(clientHash);
  if (expected !== actual) {
    throw new Error(
      `content hash mismatch («A1»): client=${JSON.stringify(clientHash)} actual=${actual}`,
    );
  }
}
