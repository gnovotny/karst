// Storage lane — HTTP blob surface. Typed refusals write status +
// `{ ok:false, reason, code, fault, message, repair }` via storageRefusalFields
// — never thrown into faultOf / KST_UNCODED_INTERNAL_ERROR.

import { sha256Hex } from "@karst/crypto";
import type { HostRequestHeaders } from "./http-exchange.js";
import type { HttpBodySource } from "./json-body.js";

import type { JwkRow } from "./storage/signing-key.js";
import {
  assertClientHashMatches,
  bumpQuota,
  burnJti,
  checkQuotaAllows,
  checkUpload,
  contentHashOf,
  GrantError,
  insertPendingObject,
  isContentHash,
  lockPendingPrincipalsSorted,
  SafetyError,
  selectObjectByHash,
  selectQuotaForUpdate,
  releasePendingBytes,
  storageRefusalFields,
  tryBumpPendingBytes,
  verifyGrant,
  type ContentHash,
  type GrantErrorReason,
  type SafetyErrorReason,
  type StorageObjectRow,
  type StorageProvider,
  type StorageTransactionCoordinator,
  type StorageTxn,
} from "./storage/index.js";
import type { StorageQuotaConfig } from "./storage-grant-policy.js";

export type { StorageQuotaConfig } from "./storage-grant-policy.js";

// ── Config / deps (injected — no ambient env or clock) ──────────────────────

export type StorageLaneDeps = {
  readonly tenantId: string;
  readonly quota: StorageQuotaConfig;
  /** Injected wall clock (ms) — required; no ambient Date.now in the lane. */
  readonly nowMs: () => number;
  /** Platform JWK rows (grant verification). */
  readonly allJwks: () => Promise<readonly JwkRow[]>;
  /** Package-owned coordinator — the upload callback never receives raw txn control. */
  readonly coordinator: StorageTransactionCoordinator;
  /** Byte provider; put joins the upload txn. */
  readonly provider: StorageProvider;
  /** Ledger object lookup for serve. */
  readonly lookupObject: (hash: ContentHash) => Promise<StorageObjectRow | null>;
  /** Byte read for serve. */
  readonly getBytes: (hash: ContentHash) => Promise<Uint8Array | null>;
  /**
   * Membrane scan: may this request read any referencing record of `hash`?
   * Never "row exists ⇒ allow". Host wires its ref authz; tests inject a pure predicate.
   */
  readonly membraneAllowsRead: (hash: ContentHash) => Promise<boolean>;
};

// ── JSON refusal body (reason + code + fault + repair) ────────────────
// Lane-constructed refusals always set code/fault/repair via `refusal()`.
// code/fault/repair are REQUIRED so tsc enforces coded-refusal completeness at every
// construction site (host stubs included).

type StorageRefusalBody = {
  readonly ok: false;
  readonly reason: string;
  readonly message: string;
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair: {
    readonly id: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  };
};

type StorageJsonOkBody = {
  readonly ok: true;
  readonly value: unknown;
};

export type StorageJsonBody = StorageJsonOkBody | StorageRefusalBody;

export type StorageJsonResult = {
  readonly kind: "json";
  readonly status: number;
  readonly body: StorageJsonBody;
  readonly headers?: Readonly<Record<string, string>>;
};

export type StorageBinaryResult = {
  readonly kind: "binary";
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** Empty for HEAD / 304. */
  readonly body: Uint8Array;
};

export type StorageLaneResult = StorageJsonResult | StorageBinaryResult;

// ── Route helpers ───────────────────────────────────────────────────────────

const STORAGE_HASH_PATH = /^storage\/(sha256-[0-9a-f]{64})$/;

/** Exact `storage` (upload). Grants are minted by `Storage.grantUpload`. */
export function isStoragePostPath(routePath: string): "upload" | null {
  if (routePath === "storage") return "upload";
  return null;
}

/**
 * Parse `/storage/<hash>` route path (no leading slash — host `#routePath` form).
 * Returns null when not a storage-hash path (including malformed hashes).
 */
export function parseStorageHashPath(routePath: string): ContentHash | null {
  const m = STORAGE_HASH_PATH.exec(routePath);
  if (m === null) return null;
  const h = m[1]!;
  return isContentHash(h) ? h : null;
}

// ── Authz decision (pure — offline matrix) ──────────────────────────────────

export type ObjectVisibility = "private" | "pending";

export type ServeRequester = {
  /** Presents the grant that uploaded this object. */
  readonly holdsGrant: boolean;
  /** Membrane first-pass-wins: can read at least one referencing record. */
  readonly membraneAllowsRead: boolean;
};

/**
 * Derive visibility from a ledger object row.
 * pending state → grant holder only; attached/orphaned → private (membrane).
 */
function objectVisibility(row: Pick<StorageObjectRow, "state">): ObjectVisibility {
  return row.state === "pending" ? "pending" : "private";
}

/**
 * Pure serve-authz decision (see the authz-matrix fixtures).
 * Returns HTTP status only — no headers/body.
 */
export function decideServeAuthz(
  visibility: ObjectVisibility,
  requester: ServeRequester,
): 200 | 403 {
  if (visibility === "pending") return requester.holdsGrant ? 200 : 403;

  // private — membrane-derived
  return requester.membraneAllowsRead ? 200 : 403;
}

// ── Serve headers + Range / conditional (pure) ──────────────────────────────

export const STORAGE_CSP = "default-src 'none'; sandbox";
const STORAGE_SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
const CACHE_PRIVATE_NO_STORE = "private,no-store";

/**
 * Hardening headers on EVERY storage response including refusals:
 * nosniff + restrictive CSP + robots none + explicit no-store.
 */
export const STORAGE_HARDENING_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "content-security-policy": STORAGE_CSP,
  "x-robots-tag": "none",
  "cache-control": "private,no-store",
};

/**
 * Conservative SAFE-INLINE allowlist. Everything else is forced to
 * `application/octet-stream` + `Content-Disposition: attachment`. MIME essence
 * is lowercased and parameter-stripped before the membership check.
 */
const SAFE_INLINE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "text/plain",
]);

function expectedEtag(hash: ContentHash): string {
  return `"${hash}"`;
}

/**
 * Normalize a Content-Type to its MIME essence: lowercase, strip parameters
 * (`;…`) and surrounding/internal whitespace.
 */
export function mimeEssence(contentType: string): string {
  const semi = contentType.indexOf(";");
  const raw = semi === -1 ? contentType : contentType.slice(0, semi);
  return raw.trim().toLowerCase().replace(/\s+/g, "");
}

/** True when the MIME essence is on the safe-inline allowlist. */
export function isSafeInlineContentType(contentType: string): boolean {
  return SAFE_INLINE_TYPES.has(mimeEssence(contentType));
}

/** Force attachment + octet-stream when not on the safe-inline allowlist. */
function shouldForceServeAttachment(contentType: string): boolean {
  return !isSafeInlineContentType(contentType);
}

/** One storage_ref edge used by the default private-serve membrane. */
export type StorageMembraneRef = {
  readonly entity: string;
  readonly rowId: string;
};

/**
 * Default private-serve membrane decision.
 *
 * There is NO sound field-name heuristic for authorization: generic columns
 * (`memberId`, `user`, `createdBy`, nested `member.id`, …) are not ownership /
 * read-permission.
 *
 * Rules:
 * - `canRead` not injected → **DEFAULT-DENY** (fail closed; no guessing)
 * - else allow iff `canRead(entity, rowId)` is true for at least one
 *   ref (a throw on a ref counts as deny for that ref; scan continues)
 *
 * The host injects the referencing row's read rule (`#storageCanReadReferencingRow`) and wires
 * this helper as the default `membraneAllowsRead` body — tests must call this same function, not
 * re-implement the scan.
 */
export async function defaultMembraneAllows(
  refs: readonly StorageMembraneRef[],
  canRead: ((entity: string, rowId: string) => Promise<boolean>) | undefined,
): Promise<boolean> {
  // No injected seam ⇒ fail closed. Do not fetch rows or guess owner fields.
  if (canRead === undefined) return false;
  for (const ref of refs) {
    try {
      if (await canRead(ref.entity, ref.rowId)) return true;
    } catch {
      // throw counts as deny for this ref — continue first-pass-wins scan
    }
  }
  return false;
}

/**
 * Generic storage system failure — hardened headers, no underlying error text.
 * Used when lookup / membrane / getBytes / upload / grant throw unexpectedly.
 * Surfaces KST_STORAGE_REQUEST_FAILED fault:"system" (never routes through faultOf).
 */
export function storageSystemFailure(): StorageJsonResult {
  const fields = storageRefusalFields("system");
  return {
    kind: "json",
    status: 500,
    body: {
      ok: false,
      reason: "system",
      code: fields.code,
      fault: fields.fault,
      message: "storage request failed",
      repair: fields.repair,
    },
    headers: { ...STORAGE_HARDENING_HEADERS },
  };
}

export type BuildServeHeadersInput = {
  readonly hash: ContentHash;
  readonly contentType: string;
  readonly sizeBytes: number;
  /** When true, force attachment disposition. */
  readonly forceAttachment?: boolean;
  /** Optional Content-Range for 206. */
  readonly contentRange?: string;
  /** Status being served (304 omits content-type/length of body). */
  readonly status: 200 | 206 | 304 | 416;
};

/**
 * Build the full hardening header map for a successful (or 304/206/416) serve.
 * Lowercase names (fetch/Headers.get style). Matches SERVE_HEADER_GOLDENS.
 */
export function buildServeHeaders(input: BuildServeHeadersInput): Record<string, string> {
  const essence = mimeEssence(input.contentType);
  const force = input.forceAttachment === true || shouldForceServeAttachment(input.contentType);

  const headers: Record<string, string> = {
    "x-content-type-options": "nosniff",
    // FIX NOW: SVG may display, but navigation must never execute app-origin script.
    "content-security-policy": essence === "image/svg+xml" ? STORAGE_SVG_CSP : STORAGE_CSP,
    "x-robots-tag": "none",
    "x-karst-storage-content-type": input.contentType,
    "cache-control": CACHE_PRIVATE_NO_STORE,
    etag: expectedEtag(input.hash),
    "accept-ranges": "bytes",
  };

  if (input.status === 304) {
    // 304: hardening + ETag + cache + Accept-Ranges; no body headers required
    return headers;
  }

  if (input.status === 416) {
    headers["content-range"] = input.contentRange ?? `bytes */${input.sizeBytes}`;
    headers["content-type"] = "application/octet-stream";
    headers["content-length"] = "0";
    return headers;
  }

  // Safe-inline types keep their sniffed type; everything else is opaque download.
  const outType = force ? "application/octet-stream" : essence;
  headers["content-type"] = outType;
  headers["content-length"] = String(input.sizeBytes);

  if (force) {
    headers["content-disposition"] = "attachment";
  }

  if (input.contentRange !== undefined) {
    headers["content-range"] = input.contentRange;
  }

  return headers;
}

export type ParsedRange =
  | { readonly kind: "none" }
  | { readonly kind: "suffix"; readonly length: number }
  | { readonly kind: "bounded"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" }
  | { readonly kind: "invalid" };

/** Full-string non-negative decimal only — rejects `3junk`, floats, hex. */
const RANGE_DECIMAL = /^[0-9]+$/;

/** Parse a single `bytes=` Range header (RFC 7233 simplified — one range only). */
export function parseRangeHeader(rangeHeader: string | undefined, sizeBytes: number): ParsedRange {
  if (rangeHeader === undefined || rangeHeader === "") return { kind: "none" };
  const m = /^bytes=(.+)$/i.exec(rangeHeader.trim());
  if (m === null) return { kind: "invalid" };
  const spec = m[1]!.trim();
  if (spec.includes(",")) return { kind: "invalid" }; // multi-range not supported

  if (spec.startsWith("-")) {
    const rest = spec.slice(1);
    if (!RANGE_DECIMAL.test(rest)) return { kind: "invalid" };
    const n = Number(rest);
    if (!Number.isSafeInteger(n) || n <= 0) return { kind: "invalid" };
    if (sizeBytes === 0) return { kind: "unsatisfiable" };
    return { kind: "suffix", length: n };
  }

  const dash = spec.indexOf("-");
  if (dash <= 0) return { kind: "invalid" };
  // Reject multi-dash forms like `0-1-2`
  if (spec.indexOf("-", dash + 1) !== -1) return { kind: "invalid" };

  const startRaw = spec.slice(0, dash);
  const endRaw = spec.slice(dash + 1);
  if (!RANGE_DECIMAL.test(startRaw)) return { kind: "invalid" };
  const start = Number(startRaw);
  if (!Number.isSafeInteger(start) || start < 0) return { kind: "invalid" };

  if (endRaw === "") {
    // bytes=N-
    if (start >= sizeBytes) return { kind: "unsatisfiable" };
    return { kind: "bounded", start, end: sizeBytes - 1 };
  }
  if (!RANGE_DECIMAL.test(endRaw)) return { kind: "invalid" };
  const end = Number(endRaw);
  if (!Number.isSafeInteger(end) || end < start) return { kind: "invalid" };
  if (start >= sizeBytes) return { kind: "unsatisfiable" };
  return { kind: "bounded", start, end: Math.min(end, sizeBytes - 1) };
}

/** True when If-None-Match matches the content-address ETag; a weak tag (`W/`) compares by its opaque value. */
export function ifNoneMatchHits(ifNoneMatch: string | undefined, hash: ContentHash): boolean {
  if (ifNoneMatch === undefined || ifNoneMatch === "") return false;
  if (ifNoneMatch.trim() === "*") return true;
  const want = expectedEtag(hash);
  // Split on comma for multi-etag
  for (const raw of ifNoneMatch.split(",")) {
    const tag = raw.trim();
    // Strip weak prefix W/
    const strong = tag.startsWith("W/") ? tag.slice(2).trim() : tag;
    if (strong === want) return true;
  }
  return false;
}

export type ServeDecisionInput = {
  readonly hash: ContentHash;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly method: "GET" | "HEAD";
  readonly rangeHeader?: string;
  readonly ifNoneMatch?: string;
};

/**
 * Pure serve decision: status + headers + body slice.
 * Caller has already authorized (authz status 200).
 *
 * Range: every honored satisfiable range — including one covering the full
 * representation — returns 206 + Content-Range + Accept-Ranges. Malformed ranges
 * are ignored (RFC 7233 MAY) and the full body is served as 200. Unsatisfiable → 416.
 */
export function resolveServeDecision(input: ServeDecisionInput): StorageBinaryResult {
  const sizeBytes = input.bytes.byteLength;
  const force = shouldForceServeAttachment(input.contentType);

  // Conditional first (304 before Range per common practice for full representation)
  if (ifNoneMatchHits(input.ifNoneMatch, input.hash)) {
    const headers = buildServeHeaders({
      hash: input.hash,
      contentType: input.contentType,
      sizeBytes,
      forceAttachment: force,
      status: 304,
    });
    return { kind: "binary", status: 304, headers, body: new Uint8Array(0) };
  }

  const range = parseRangeHeader(input.rangeHeader, sizeBytes);
  // invalid → ignore (serve full 200 below); unsatisfiable → 416
  if (range.kind === "unsatisfiable") {
    const headers = buildServeHeaders({
      hash: input.hash,
      contentType: input.contentType,
      sizeBytes,
      forceAttachment: force,
      contentRange: `bytes */${sizeBytes}`,
      status: 416,
    });
    return { kind: "binary", status: 416, headers, body: new Uint8Array(0) };
  }

  let start = 0;
  let end = sizeBytes - 1;
  let honorRange = false;
  if (range.kind === "bounded") {
    start = range.start;
    end = range.end;
    honorRange = true;
  } else if (range.kind === "suffix") {
    start = Math.max(0, sizeBytes - range.length);
    end = sizeBytes - 1;
    honorRange = true;
  }

  // EVERY honored satisfiable range is 206 (including full-representation).
  if (honorRange && sizeBytes > 0) {
    const sliceLen = end - start + 1;
    const contentRange = `bytes ${start}-${end}/${sizeBytes}`;
    const headers = buildServeHeaders({
      hash: input.hash,
      contentType: input.contentType,
      sizeBytes: sliceLen,
      forceAttachment: force,
      contentRange,
      status: 206,
    });
    const body = input.method === "HEAD" ? new Uint8Array(0) : input.bytes.subarray(start, end + 1);
    return { kind: "binary", status: 206, headers, body };
  }

  const headers = buildServeHeaders({
    hash: input.hash,
    contentType: input.contentType,
    sizeBytes,
    forceAttachment: force,
    status: 200,
  });
  const body = input.method === "HEAD" ? new Uint8Array(0) : input.bytes;
  return { kind: "binary", status: 200, headers, body };
}

// ── Error status mapping (no diagnostic) ───────────────────────────────────────────

function grantErrorHttpStatus(reason: GrantErrorReason): number {
  switch (reason) {
    case "expired":
    case "replayed-jti":
    case "unknown-kid":
    case "bad-alg":
    case "signature":
    case "unparseable":
    case "stripped-claim":
    case "lookup-failed":
    case "bad-clock":
      return 401;
    case "wrong-tenant":
    case "wrong-principal":
      return 403;
    case "disallowed-type":
      return 415;
    case "over-max":
      return 413;
    default:
      return 401;
  }
}

function safetyErrorHttpStatus(reason: SafetyErrorReason): number {
  switch (reason) {
    case "over-max":
      return 413;
    case "grant-type-mismatch":
    case "dangerous-magic":
    case "html-polyglot":
    case "unknown-type":
      return 415;
    default:
      return 400;
  }
}

/**
 * Coded refusal builder — reason (back-compat) + code + fault + repair from the
 * exhaustive map. System-fault grant reasons (bad-clock, lookup-failed)
 * → fault:"system" / KST_STORAGE_PROVIDER_INCONSISTENT. Invalid-request family → KST_STORAGE_REQUEST_INVALID.
 * Genuinely unknown reasons → KST_STORAGE_REQUEST_FAILED fault:"system". Never routes through
 * faultOf / KST_UNCODED_INTERNAL_ERROR.
 *
 * Exported for host.ts pre-lane stubs that must carry the full coded refusal shape.
 */
export function refusal(status: number, reason: string, message: string): StorageJsonResult {
  const fields = storageRefusalFields(reason);
  return {
    kind: "json",
    status,
    body: {
      ok: false,
      reason,
      code: fields.code,
      fault: fields.fault,
      message,
      repair: fields.repair,
    },
    headers: { ...STORAGE_HARDENING_HEADERS },
  };
}

// ── Streaming size-capped body read ─────────────────────────────────────────

type StreamedBody = {
  readonly bytes: Uint8Array;
  readonly hash: ContentHash;
  readonly sizeBytes: number;
};

/**
 * Stream-read the request body with a hard maxBytes cap.
 * Cheap pre-reject on Content-Length; post-stream size check.
 * The content hash is computed once here (content address = key); the upload uses it as is.
 */
async function readSizeCappedBody(req: HttpBodySource, maxBytes: number): Promise<StreamedBody> {
  const clRaw = req.headers["content-length"];
  if (clRaw !== undefined && clRaw !== "") {
    const cl = Number.parseInt(clRaw, 10);
    if (Number.isFinite(cl) && cl > maxBytes) {
      throw new SafetyError("over-max");
    }
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const buf of req.body ?? []) {
    total += buf.byteLength;
    if (total > maxBytes) throw new SafetyError("over-max");
    chunks.push(buf);
  }
  const bytes = new Uint8Array(Buffer.concat(chunks));
  return {
    bytes,
    hash: contentHashOf(bytes),
    sizeBytes: bytes.byteLength,
  };
}

// ── POST /storage (upload) ──────────────────────────────────────────────────

export type UploadHandlerInput = {
  readonly req: HttpBodySource;
  readonly grantToken: string | undefined;
  readonly declaredType: string | undefined;
  readonly clientSha256: string | undefined | null;
  readonly filename: string | undefined;
};

/**
 * Streaming upload under a verified grant. ONE PG txn: put + pending object +
 * quota + pending cap + jti burn. Catches GrantError/SafetyError → status+reason.
 *
 * The signed grant IS the upload capability.
 */
export async function handleStorageUpload(
  input: UploadHandlerInput,
  deps: StorageLaneDeps,
): Promise<StorageJsonResult> {
  try {
    if (input.grantToken === undefined || input.grantToken === "") {
      return refusal(401, "missing-grant", "upload grant required");
    }

    // Pin once per request — same value for verify + ledger timestamps.
    const nowMs = deps.nowMs();
    const recordAt = new Date(nowMs).toISOString();

    const rows = await deps.allJwks();
    const claims = await verifyGrant(input.grantToken, rows, {
      tenant: deps.tenantId,
      principal: null,
      nowMs,
    });

    const maxBytes = Math.min(claims.maxBytes, deps.quota.maxFileBytes);
    const streamed = await readSizeCappedBody(input.req, maxBytes);

    try {
      assertClientHashMatches(input.clientSha256, streamed.hash);
    } catch {
      return refusal(400, "sha256-mismatch", "client sha256 does not match streamed bytes");
    }

    const hash = streamed.hash;

    const declaredType = input.declaredType ?? "application/octet-stream";
    const safety = checkUpload({
      declaredType,
      filename: input.filename,
      bytes: streamed.bytes,
      grant: claims,
    });

    const sizeBig = BigInt(streamed.sizeBytes);
    const pendingCap = pendingCapBytes(deps.quota);

    const result = await deps.coordinator.withHashMutationSavepoint(hash, {
      beforeSavepoint: async (txn) => {
        // The coordinator acquired the per-hash advisory lock FIRST and
        // keeps it through provider put + ledger commit. Burn replay authority
        // before the internal savepoint so a later SQL failure cannot reopen it.
        const { burned } = await burnJti(txn, claims.jti, recordAt);
        if (!burned) {
          throw new GrantError("replayed-jti");
        }
      },
      mutate: async (txn, capability) => {
        const put = await deps.provider.put(hash, streamed.bytes, capability, txn);
        if (put.sizeBytes !== sizeBig) {
          throw Object.assign(new Error("stored size does not match uploaded content"), {
            reason: "provider-inconsistency",
          });
        }
        const preexisting = await selectObjectByHash(txn, hash);
        if (preexisting !== null && preexisting.sizeBytes !== sizeBig) {
          throw Object.assign(new Error("stored ledger size does not match upload"), {
            reason: "provider-inconsistency",
          });
        }

        const objectMutation = await insertPendingObject(txn, {
          hash,
          sizeBytes: sizeBig,
          contentType: safety.contentType,
          uploaderPrincipal: claims.principal,
          uploadGrantDigest: sha256Hex(input.grantToken!),
          createdAt: recordAt,
        });
        const { inserted } = objectMutation;

        if (inserted) {
          const quota = await selectQuotaForUpdate(txn);
          const gate = checkQuotaAllows(quota, sizeBig, 1n, {
            maxBytes: deps.quota.maxBytes,
            maxObjects: deps.quota.maxObjects,
          });
          if (gate !== "ok") {
            throw Object.assign(new Error("over-quota"), {
              reason: "over-quota",
              gate,
            });
          }
          await bumpQuota(txn, sizeBig, 1n);

          await bumpPendingOrThrow(txn, claims.principal, sizeBig, pendingCap);
        } else if (objectMutation.disposition === "revived-orphaned") {
          // Orphaned rows remain quota-counted but no longer consume pending
          // attribution. Revive renews only that pending counter — never quota.
          await bumpPendingOrThrow(txn, claims.principal, sizeBig, pendingCap);
        } else if (
          objectMutation.disposition === "renewed-pending" &&
          objectMutation.previousUploaderPrincipal !== claims.principal
        ) {
          // A renewed lease belongs to the successful uploader. Transfer the
          // already-counted pending bytes atomically; failure rolls back both
          // the lease renewal and either counter mutation.
          await lockPendingPrincipalsSorted(txn, [
            objectMutation.previousUploaderPrincipal,
            claims.principal,
          ]);
          const released = await releasePendingBytes(
            txn,
            objectMutation.previousUploaderPrincipal,
            sizeBig,
          );
          if (released === null) {
            throw new Error("pending attribution transfer refused");
          }
          await bumpPendingOrThrow(txn, claims.principal, sizeBig, pendingCap);
        } else if (!put.deduplicated) {
          // Object row exists but put did not dedup — fine (race); no quota bump.
        }

        const committed = await selectObjectByHash(txn, hash);
        if (committed === null || committed.sizeBytes !== sizeBig) {
          throw Object.assign(new Error("committed metadata does not match upload"), {
            reason: "provider-inconsistency",
          });
        }
        return {
          ref: hash,
          contentType: committed.contentType,
          sizeBytes: Number(committed.sizeBytes),
          deduplicated: !inserted || put.deduplicated,
        };
      },
    });

    return {
      kind: "json",
      status: 200,
      body: { ok: true, value: result },
      headers: { ...STORAGE_HARDENING_HEADERS },
    };
  } catch (err) {
    // A `beforeSavepoint` failure (a replayed jti) aborts the outer transaction. A `mutate`
    // failure rolls back to the savepoint; the outer transaction, with the jti burn, commits
    // before the coordinator rethrows.
    if (err instanceof GrantError) {
      return refusal(grantErrorHttpStatus(err.reason), err.reason, err.message);
    }
    if (err instanceof SafetyError) {
      return refusal(safetyErrorHttpStatus(err.reason), err.reason, err.message);
    }
    if (typeof err === "object" && err !== null && "reason" in err) {
      const reason = String((err as { reason: string }).reason);
      if (reason === "over-quota" || reason === "pending-cap") {
        return refusal(413, reason, "storage quota exceeded");
      }
      if (reason === "sha256-mismatch") {
        return refusal(400, reason, "client sha256 does not match streamed bytes");
      }
      if (reason === "provider-inconsistency") {
        return refusal(500, reason, "stored size does not match uploaded content");
      }
    }
    // Unexpected throw → generic hardened 500 (no error leak).
    return storageSystemFailure();
  }
}

async function bumpPendingOrThrow(
  txn: StorageTxn,
  principal: string | null,
  sizeBytes: bigint,
  cap: bigint,
): Promise<void> {
  const pending = await tryBumpPendingBytes(txn, principal, sizeBytes, cap);
  if (!pending.ok) {
    throw Object.assign(new Error("pending-cap"), { reason: "pending-cap" });
  }
}

function pendingCapBytes(quota: StorageQuotaConfig): bigint {
  // Floor of maxBytes * fraction; at least 0.
  if (quota.pendingFraction <= 0) return 0n;
  // Avoid Number precision for huge quotas — use integer math on fraction * 1e6
  const micros = Math.round(quota.pendingFraction * 1_000_000);
  return (quota.maxBytes * BigInt(micros)) / 1_000_000n;
}

// ── GET|HEAD /storage/<hash> ────────────────────────────────────────────────

/**
 * Serve entry when the host already validated the hash path form.
 * Preferred host entry — avoids double-parse ambiguity.
 */
export async function handleStorageServeHash(
  input: {
    readonly method: string;
    readonly hash: ContentHash;
    readonly grantToken?: string;
    readonly rangeHeader?: string;
    readonly ifNoneMatch?: string;
  },
  deps: StorageLaneDeps,
): Promise<StorageLaneResult> {
  try {
    const method = input.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return refusal(405, "method-not-allowed", "only GET and HEAD are allowed");
    }

    // FILE / COMMENT (docs/guides/security-finding-triage.md): an unknown object is 404 and a hidden one
    // 403, and an upload reports `deduplicated`, so a holder of a hash or the bytes learns whether the
    // object exists. Chokepoint: this branch. Both need the 256-bit hash or the bytes, and no named
    // transition depends on closing it.
    const row = await deps.lookupObject(input.hash);
    if (row === null) {
      return refusal(404, "not-found", "unknown storage object");
    }

    const visibility = objectVisibility(row);
    const membrane = visibility === "private" ? await deps.membraneAllowsRead(input.hash) : false;

    const authz = decideServeAuthz(visibility, {
      holdsGrant:
        input.grantToken !== undefined &&
        row.uploadGrantDigest != null &&
        sha256Hex(input.grantToken) === row.uploadGrantDigest,
      membraneAllowsRead: membrane,
    });

    if (authz !== 200) {
      return refusal(authz, "forbidden", "not authorized");
    }

    const bytes = await deps.getBytes(input.hash);
    if (bytes === null) {
      return refusal(404, "not-found", "unknown storage object");
    }

    return resolveServeDecision({
      hash: input.hash,
      contentType: row.contentType,
      bytes,
      method: method as "GET" | "HEAD",
      rangeHeader: input.rangeHeader,
      ifNoneMatch: input.ifNoneMatch,
    });
  } catch {
    // Exceptional exits must not fall through to host #fail (content-type only).
    // Generic hardened 500 — never leak the underlying error text.
    return storageSystemFailure();
  }
}

// ── Header extraction helpers for the host ──────────────────────────────────

export function headerOne(headers: HostRequestHeaders, name: string): string | undefined {
  return headers[name];
}

/** Grant token from `x-karst-grant` or `Authorization: Grant <token>`. */
export function extractGrantToken(headers: HostRequestHeaders): string | undefined {
  const dedicated = headerOne(headers, "x-karst-grant");
  if (dedicated !== undefined && dedicated !== "") return dedicated;
  const auth = headerOne(headers, "authorization");
  if (auth === undefined) return undefined;
  const m = /^Grant\s+(\S+)$/i.exec(auth);
  return m?.[1];
}
