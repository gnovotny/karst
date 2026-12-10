/**
 * Serve header / CSP goldens.
 * nosniff; CSP sandbox; X-Robots-Tag none; sandboxed SVG;
 * dangerous types force attachment + octet-stream; cache always
 * private no-store; ETag is quoted content address;
 * Range → 206; If-None-Match hit → 304.
 */

import { assertContentHash, type ContentHash } from "./content-hash.js";

export type { ContentHash };

export const SAMPLE_HASH = assertContentHash(
  "sha256-e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
);

export const SAMPLE_HASH_PNG = assertContentHash(
  "sha256-a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdeff",
);

/** Storage download CSP — tighter than preview HTML CSP (default-src none + sandbox). */
export const STORAGE_CSP = "default-src 'none'; sandbox";

export const HEADER_NOSNIFF = "nosniff";
export const HEADER_ROBOTS_NONE = "none";
export const CACHE_PRIVATE_NO_STORE = "private,no-store";

export type ServeCaseKind =
  | "private-image"
  | "pending-image"
  | "svg"
  | "private-dangerous-forced-attachment"
  | "range-partial"
  | "conditional-not-modified"
  | "conditional-modified"
  | "head-parity";

export type ServeHeaderGolden = {
  readonly name: string;
  readonly kind: ServeCaseKind;
  /** Object visibility for the row under test. */
  readonly visibility: "private" | "pending";
  /** Sniffed content type stored on the ledger. */
  readonly contentType: string;
  readonly hash: ContentHash;
  /** Expected HTTP status for the primary GET (or HEAD) under test. */
  readonly status: 200 | 206 | 304;
  /**
   * Expected response headers (lowercase names, as fetch/Headers.get returns).
   * `null` value means the header MUST be absent.
   */
  readonly headers: Readonly<Record<string, string | null>>;
  readonly note?: string;
};

function etagFor(hash: ContentHash): string {
  return `"${hash}"`;
}

/** Full golden set — one row per serve invariant the family owes. */
export const SERVE_HEADER_GOLDENS: readonly ServeHeaderGolden[] = [
  {
    name: "private image — private no-store cache split",
    kind: "private-image",
    visibility: "private",
    contentType: "image/jpeg",
    hash: SAMPLE_HASH,
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "x-karst-storage-content-type": "image/jpeg",
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
      "cache-control": CACHE_PRIVATE_NO_STORE,
      etag: etagFor(SAMPLE_HASH),
    },
  },
  {
    name: "pending image — private no-store (uploader-only row)",
    kind: "pending-image",
    visibility: "pending",
    contentType: "image/png",
    hash: SAMPLE_HASH_PNG,
    status: 200,
    headers: {
      "content-type": "image/png",
      "x-karst-storage-content-type": "image/png",
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
      "cache-control": CACHE_PRIVATE_NO_STORE,
      etag: etagFor(SAMPLE_HASH_PNG),
    },
  },
  {
    name: "SVG displays with sandbox CSP and nosniff",
    kind: "svg",
    visibility: "private",
    contentType: "image/svg+xml",
    hash: SAMPLE_HASH,
    status: 200,
    headers: {
      // F07: images display; direct navigation remains sandboxed.
      "content-type": "image/svg+xml",
      "x-karst-storage-content-type": "image/svg+xml",
      "content-disposition": null,
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      "x-robots-tag": HEADER_ROBOTS_NONE,
      "cache-control": CACHE_PRIVATE_NO_STORE,
      etag: etagFor(SAMPLE_HASH),
    },
    note: "SVG is scriptable XML: sandbox blocks script execution on direct navigation",
  },
  {
    name: "dangerous stored type — forced attachment + application/octet-stream",
    kind: "private-dangerous-forced-attachment",
    visibility: "private",
    contentType: "application/x-msdownload",
    hash: SAMPLE_HASH,
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "x-karst-storage-content-type": "application/x-msdownload",
      "content-disposition": "attachment",
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
      "cache-control": CACHE_PRIVATE_NO_STORE,
      etag: etagFor(SAMPLE_HASH),
    },
    note: "Should not reach serve if upload safety held; still harden on the way out",
  },
  {
    name: "Range request → 206 Partial Content with Content-Range",
    kind: "range-partial",
    visibility: "private",
    contentType: "image/png",
    hash: SAMPLE_HASH_PNG,
    status: 206,
    headers: {
      "content-type": "image/png",
      "x-karst-storage-content-type": "image/png",
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
      "cache-control": CACHE_PRIVATE_NO_STORE,
      etag: etagFor(SAMPLE_HASH_PNG),
      "accept-ranges": "bytes",
      // Example slice; concrete Content-Range is byte-length dependent
      "content-range": "bytes 0-3/8",
    },
    note: "«A2» Range is a v1 requirement",
  },
  {
    name: "If-None-Match matching ETag → 304 Not Modified",
    kind: "conditional-not-modified",
    visibility: "private",
    contentType: "image/png",
    hash: SAMPLE_HASH_PNG,
    status: 304,
    headers: {
      // 304 is still a serve response — full hardening set + ETag required
      "x-karst-storage-content-type": "image/png",
      etag: etagFor(SAMPLE_HASH_PNG),
      "cache-control": CACHE_PRIVATE_NO_STORE,
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
      // Content-Length may legally carry the selected representation's length — do not assert absence
    },
    note:
      "ETag is the full quoted sha256-<hex> content address; body must be empty (assert separately, not via Content-Length absence)",
  },
  {
    name: "If-None-Match mismatch → 200 with full body",
    kind: "conditional-modified",
    visibility: "private",
    contentType: "image/png",
    hash: SAMPLE_HASH_PNG,
    status: 200,
    headers: {
      "content-type": "image/png",
      "x-karst-storage-content-type": "image/png",
      etag: etagFor(SAMPLE_HASH_PNG),
      "cache-control": CACHE_PRIVATE_NO_STORE,
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
    },
  },
  {
    name: "HEAD parity — same headers as GET, empty body",
    kind: "head-parity",
    visibility: "private",
    contentType: "image/png",
    hash: SAMPLE_HASH_PNG,
    status: 200,
    headers: {
      "content-type": "image/png",
      "x-karst-storage-content-type": "image/png",
      "x-content-type-options": HEADER_NOSNIFF,
      "content-security-policy": STORAGE_CSP,
      "x-robots-tag": HEADER_ROBOTS_NONE,
      "cache-control": CACHE_PRIVATE_NO_STORE,
      etag: etagFor(SAMPLE_HASH_PNG),
    },
    note: "Modeled on preview-url.test.ts HEAD parity describe block",
  },
] as const;

/** ETag format pin: quoted full content-address key. */
export function expectedEtag(hash: ContentHash): string {
  return `"${hash}"`;
}

/** Assert helper shape for later tests — documents the required header names. */
export const REQUIRED_HARDENING_HEADERS = [
  "x-content-type-options",
  "content-security-policy",
  "x-robots-tag",
  "cache-control",
  "etag",
] as const;
