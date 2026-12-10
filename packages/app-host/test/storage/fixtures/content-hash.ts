/**
 * Content-address key format: `sha256-` + 64 lowercase hex digits.
 * Used by ledger + serve fixtures; invalid constants fail at module load.
 */

export type ContentHash = `sha256-${string}`;

const CONTENT_HASH_RE = /^sha256-[0-9a-f]{64}$/;

/** Validate and narrow a string to ContentHash; throws on invalid form. */
export function assertContentHash(s: string): ContentHash {
  if (!CONTENT_HASH_RE.test(s)) {
    throw new Error(
      `invalid content hash (want sha256- + 64 lowercase hex): ${JSON.stringify(s)}`,
    );
  }
  return s as ContentHash;
}
