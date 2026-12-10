import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

const CONTENT_HASH_PATTERN = new RegExp(`^b3:([0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}})$`);
const CONTENT_HASH_LENGTH = "b3:".length + CANONICAL_DIGEST_HEX_LENGTH;

/**
 * The ref a source blob store gives bytes whose source content hash is `contentHash`; undefined
 * for a non-canonical hash. A store's `read` returns only bytes that reproduce their ref, so a
 * reader that checks this correspondence has bound the bytes to `contentHash` without hashing them
 * again.
 */
export function sourceBlobRefOf(contentHash: string): string | undefined {
  const match =
    contentHash.length === CONTENT_HASH_LENGTH ? CONTENT_HASH_PATTERN.exec(contentHash) : null;
  return match === null ? undefined : `source-v1:${match[1]!}`;
}
