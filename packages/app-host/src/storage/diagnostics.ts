/**
 * Blob-storage diagnostic codes — registry in
 * `docs/specs/diagnostics.md`. Fault axis is user|system only. Prefer
 * {@link storageFaultForCode} over enumerating at call sites.
 * lint-diagnostics greps these literals.
 */

/** Over-quota / size-ceiling refusal. */
export const KST_STORAGE_QUOTA_EXCEEDED = "KST_STORAGE_QUOTA_EXCEEDED";
/** Grant-type / content-type mismatch. */
export const KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED = "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED";
/** Magic-byte / dangerous-upload refusal. */
export const KST_UPLOAD_DANGEROUS_CONTENT = "KST_UPLOAD_DANGEROUS_CONTENT";
/** Grant invalid / expired / replayed (user-presentable). */
export const KST_UPLOAD_GRANT_INVALID = "KST_UPLOAD_GRANT_INVALID";
/** Client sha256 mismatch. */
export const KST_UPLOAD_HASH_MISMATCH = "KST_UPLOAD_HASH_MISMATCH";
/** Pending-upload cap. */
export const KST_UPLOAD_PENDING_LIMIT_EXCEEDED = "KST_UPLOAD_PENDING_LIMIT_EXCEEDED";
/** Serve authz / not-found / unauthenticated / missing-grant refusal. */
export const KST_STORAGE_ACCESS_DENIED = "KST_STORAGE_ACCESS_DENIED";
/** Provider↔ledger consistency or host grant-infra fault [system]. */
export const KST_STORAGE_PROVIDER_INCONSISTENT = "KST_STORAGE_PROVIDER_INCONSISTENT";
/** Lifecycle sweeper transaction fault [system]. */
export const KST_STORAGE_SWEEPER_FAILED = "KST_STORAGE_SWEEPER_FAILED";
/** Invalid / malformed storage request (wrong method, bad body/props) [user]. */
export const KST_STORAGE_REQUEST_INVALID = "KST_STORAGE_REQUEST_INVALID";
/**
 * Missing storage object at attach — well-formed hash never uploaded or
 * reclaimed (pending TTL / orphan grace). User-correctable [user].
 * Distinct from KST_STORAGE_PROVIDER_INCONSISTENT provider/ledger inconsistency.
 */
export const KST_STORAGE_OBJECT_MISSING = "KST_STORAGE_OBJECT_MISSING";
/**
 * Client storage metadata protocol/transport failure — HEAD recovery could not
 * surface a valid refusal envelope or bounded metadata [system]. Client runtime.
 */
export const KST_STORAGE_METADATA_PROTOCOL_FAILED = "KST_STORAGE_METADATA_PROTOCOL_FAILED";
/**
 * Client storage upload protocol/transport failure — grant/upload fetch rejection,
 * invalid success envelope, missing grant, invalid digest, or invalid blob ref
 * [system]. Client runtime. Distinct from KST_STORAGE_METADATA_PROTOCOL_FAILED metadata-protocol failures.
 */
export const KST_STORAGE_UPLOAD_PROTOCOL_FAILED = "KST_STORAGE_UPLOAD_PROTOCOL_FAILED";
/**
 * Unexpected storage request failure — a storage route threw outside its typed
 * refusals; the generic hardened 500 [system].
 */
export const KST_STORAGE_REQUEST_FAILED = "KST_STORAGE_REQUEST_FAILED";

/** All minted storage codes (lint emission surface + offline exhaustiveness).
 * KST_BLOB_COLUMN_WRITE_REFUSED lives in `@karst/shape` (migration materialization) and is registry-only here.
 */
export const STORAGE_DIAGNOSTIC_CODES = [
  KST_STORAGE_QUOTA_EXCEEDED,
  KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED,
  KST_UPLOAD_DANGEROUS_CONTENT,
  KST_UPLOAD_GRANT_INVALID,
  KST_UPLOAD_HASH_MISMATCH,
  KST_UPLOAD_PENDING_LIMIT_EXCEEDED,
  KST_STORAGE_ACCESS_DENIED,
  KST_STORAGE_PROVIDER_INCONSISTENT,
  KST_STORAGE_SWEEPER_FAILED,
  KST_STORAGE_REQUEST_INVALID,
  KST_STORAGE_OBJECT_MISSING,
  KST_STORAGE_METADATA_PROTOCOL_FAILED,
  KST_STORAGE_UPLOAD_PROTOCOL_FAILED,
  KST_STORAGE_REQUEST_FAILED,
] as const;

export type StorageDiagnosticCode = (typeof STORAGE_DIAGNOSTIC_CODES)[number];

/**
 * Single source of truth for reason → blob-storage code.
 * {@link StorageMappedReason}, the mapped-reason Set, and
 * {@link storageCodeForReason} all derive from this record so the union and
 * the map cannot drift.
 */
export const STORAGE_REASON_CODE = {
  // quota / size
  "over-quota": KST_STORAGE_QUOTA_EXCEEDED,
  totalBytes: KST_STORAGE_QUOTA_EXCEEDED,
  objectCount: KST_STORAGE_QUOTA_EXCEEDED,
  "over-max": KST_STORAGE_QUOTA_EXCEEDED,
  // type / safety
  "grant-type-mismatch": KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED,
  "disallowed-type": KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED,
  "unknown-type": KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED,
  "dangerous-magic": KST_UPLOAD_DANGEROUS_CONTENT,
  "html-polyglot": KST_UPLOAD_DANGEROUS_CONTENT,
  // grant user
  expired: KST_UPLOAD_GRANT_INVALID,
  "replayed-jti": KST_UPLOAD_GRANT_INVALID,
  "unknown-kid": KST_UPLOAD_GRANT_INVALID,
  "bad-alg": KST_UPLOAD_GRANT_INVALID,
  signature: KST_UPLOAD_GRANT_INVALID,
  unparseable: KST_UPLOAD_GRANT_INVALID,
  "stripped-claim": KST_UPLOAD_GRANT_INVALID,
  "wrong-tenant": KST_UPLOAD_GRANT_INVALID,
  "wrong-principal": KST_UPLOAD_GRANT_INVALID,
  // grant system
  "bad-clock": KST_STORAGE_PROVIDER_INCONSISTENT,
  "lookup-failed": KST_STORAGE_PROVIDER_INCONSISTENT,
  // hash / pending / serve
  "sha256-mismatch": KST_UPLOAD_HASH_MISMATCH,
  "pending-cap": KST_UPLOAD_PENDING_LIMIT_EXCEEDED,
  pendingCap: KST_UPLOAD_PENDING_LIMIT_EXCEEDED,
  "not-found": KST_STORAGE_ACCESS_DENIED,
  forbidden: KST_STORAGE_ACCESS_DENIED,
  // authz refusal family (honest reuse of KST_STORAGE_ACCESS_DENIED)
  unauthenticated: KST_STORAGE_ACCESS_DENIED,
  "missing-grant": KST_STORAGE_ACCESS_DENIED,
  // system infra (honest reuse of KST_STORAGE_PROVIDER_INCONSISTENT)
  "provider-inconsistency": KST_STORAGE_PROVIDER_INCONSISTENT,
  "sweeper-fault": KST_STORAGE_SWEEPER_FAILED,
  // invalid storage request (KST_STORAGE_REQUEST_INVALID)
  "bad-request": KST_STORAGE_REQUEST_INVALID,
  "not-file-input": KST_STORAGE_REQUEST_INVALID,
  "bad-props": KST_STORAGE_REQUEST_INVALID,
  "method-not-allowed": KST_STORAGE_REQUEST_INVALID,
  // local project host without a project database (lazy PGlite, 2026-10-09)
  "no-project-database": KST_STORAGE_REQUEST_INVALID,
  // missing object at attach (KST_STORAGE_OBJECT_MISSING)
  "object-missing": KST_STORAGE_OBJECT_MISSING,
  "never-uploaded": KST_STORAGE_OBJECT_MISSING,
  "ttl-reclaimed": KST_STORAGE_OBJECT_MISSING,
  // client metadata protocol/transport (KST_STORAGE_METADATA_PROTOCOL_FAILED)
  "metadata-protocol": KST_STORAGE_METADATA_PROTOCOL_FAILED,
  "metadata-recovery": KST_STORAGE_METADATA_PROTOCOL_FAILED,
  // client upload protocol/transport (KST_STORAGE_UPLOAD_PROTOCOL_FAILED)
  "upload-protocol": KST_STORAGE_UPLOAD_PROTOCOL_FAILED,
  "upload-transport": KST_STORAGE_UPLOAD_PROTOCOL_FAILED,
} as const satisfies Record<string, StorageDiagnosticCode>;

/**
 * Reasons produced by GrantError / SafetyError / quota gates / serve authz /
 * lane-local validation. Exhaustive map targets — every member yields a blob-storage code.
 */
export type StorageMappedReason = keyof typeof STORAGE_REASON_CODE;

const MAPPED_REASONS: ReadonlySet<string> = new Set<string>(Object.keys(STORAGE_REASON_CODE));

/** Typed repair — fixed public ids; structured params only (no raw text). */
export type StorageRepair = {
  readonly id: string;
  readonly params?: Readonly<Record<string, string | number | boolean>>;
};

/**
 * Map a grant/safety/quota/serve/lane reason string
 * to its blob-storage code. Unknown reasons return `undefined` (caller uses the
 * generic system path — do not mint).
 *
 * `bad-clock` / `lookup-failed` map to the [system]
 * provider-consistency code (KST_STORAGE_PROVIDER_INCONSISTENT), not the user grant-invalid family.
 */
export function storageCodeForReason(reason: string): StorageDiagnosticCode | undefined {
  if (Object.prototype.hasOwnProperty.call(STORAGE_REASON_CODE, reason)) {
    return STORAGE_REASON_CODE[reason as StorageMappedReason];
  }
  return undefined;
}

/** Fault axis for a storage diagnostic code. */
export function storageFaultForCode(code: StorageDiagnosticCode): "user" | "system" {
  return code === KST_STORAGE_PROVIDER_INCONSISTENT ||
    code === KST_STORAGE_SWEEPER_FAILED ||
    code === KST_STORAGE_METADATA_PROTOCOL_FAILED ||
    code === KST_STORAGE_UPLOAD_PROTOCOL_FAILED ||
    code === KST_STORAGE_REQUEST_FAILED
    ? "system"
    : "user";
}

/** Registry repair id for a storage diagnostic code. */
export function storageRepairForCode(
  code: StorageDiagnosticCode,
  params?: Readonly<Record<string, string | number | boolean>>,
): StorageRepair {
  switch (code) {
    case KST_STORAGE_QUOTA_EXCEEDED:
      return params !== undefined
        ? { id: "reduce-storage-usage", params }
        : { id: "reduce-storage-usage" };
    case KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED:
      return params !== undefined
        ? { id: "use-allowed-content-type", params }
        : { id: "use-allowed-content-type" };
    case KST_UPLOAD_DANGEROUS_CONTENT:
      return params !== undefined
        ? { id: "remove-dangerous-upload", params }
        : { id: "remove-dangerous-upload" };
    case KST_UPLOAD_GRANT_INVALID:
      return params !== undefined
        ? { id: "request-new-upload-grant", params }
        : { id: "request-new-upload-grant" };
    case KST_UPLOAD_HASH_MISMATCH:
      return { id: "recompute-content-hash" };
    case KST_UPLOAD_PENDING_LIMIT_EXCEEDED:
      return params !== undefined
        ? { id: "await-pending-release", params }
        : { id: "await-pending-release" };
    case KST_STORAGE_ACCESS_DENIED:
      return params !== undefined
        ? { id: "check-storage-authorization", params }
        : { id: "check-storage-authorization" };
    case KST_STORAGE_PROVIDER_INCONSISTENT:
    case KST_STORAGE_SWEEPER_FAILED:
    case KST_STORAGE_METADATA_PROTOCOL_FAILED:
    case KST_STORAGE_UPLOAD_PROTOCOL_FAILED:
    case KST_STORAGE_REQUEST_FAILED:
      return params !== undefined
        ? { id: "report-system-fault", params }
        : { id: "report-system-fault" };
    case KST_STORAGE_REQUEST_INVALID:
      return params !== undefined
        ? { id: "correct-storage-request", params }
        : { id: "correct-storage-request" };
    case KST_STORAGE_OBJECT_MISSING:
      return params !== undefined
        ? { id: "reupload-or-correct-blob-ref", params }
        : { id: "reupload-or-correct-blob-ref" };
  }
}

/**
 * Coded refusal fields for a typed storage reason.
 * Mapped reasons are exhaustive over {@link StorageMappedReason}.
 * Unmapped (unknown/internal) reasons → fault:"system" + report-system-fault.
 */
export type StorageRefusalFields = {
  readonly code: StorageDiagnosticCode;
  readonly fault: "user" | "system";
  readonly repair: StorageRepair;
};

export function storageRefusalFields(reason: string): StorageRefusalFields {
  const code = storageCodeForReason(reason);
  if (code !== undefined) {
    const fault = storageFaultForCode(code);
    // Structured reason param for agent guidance — fixed vocabulary, not free text.
    // Storage codes that declare `{reason?}` get the mapped reason param.
    const params =
      code === KST_UPLOAD_GRANT_INVALID ||
      code === KST_STORAGE_ACCESS_DENIED ||
      code === KST_STORAGE_PROVIDER_INCONSISTENT ||
      code === KST_STORAGE_SWEEPER_FAILED ||
      code === KST_STORAGE_REQUEST_INVALID ||
      code === KST_STORAGE_OBJECT_MISSING ||
      code === KST_STORAGE_METADATA_PROTOCOL_FAILED ||
      code === KST_STORAGE_UPLOAD_PROTOCOL_FAILED
        ? ({ reason } as const)
        : undefined;
    return {
      code,
      fault,
      repair: storageRepairForCode(code, params),
    };
  }
  // Unexpected route failures (`system`) and any unmapped internal reason.
  return {
    code: KST_STORAGE_REQUEST_FAILED,
    fault: "system",
    repair: { id: "report-system-fault", params: { reason } },
  };
}

/** True when `reason` is in the exhaustive mapped union (offline assert). */
export function isStorageMappedReason(reason: string): reason is StorageMappedReason {
  return MAPPED_REASONS.has(reason);
}
