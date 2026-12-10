/**
 * Ledger / lifecycle state fixtures.
 * BEFORE DELETE requires `karst.storage_lifecycle` = '1'.
 * `bytesPresent` iff object row (one-txn PG byte plane).
 */

import { assertContentHash, type ContentHash } from "./content-hash.js";

export type { ContentHash };

export type ObjectState = "pending" | "attached" | "orphaned";

export type StorageObjectRow = {
  readonly hash: ContentHash;
  /** PG int8 — always bigint in fixtures (not JS number). */
  readonly sizeBytes: bigint;
  readonly contentType: string;
  readonly uploaderPrincipal: string;
  readonly state: ObjectState;
  readonly createdAt: string; // ISO timestamptz
  readonly orphanedAt: string | null;
};

export type StorageRefRow = {
  readonly entity: string;
  readonly rowId: string;
  readonly field: string;
  readonly hash: ContentHash;
};

export type StorageQuotaSnapshot = {
  /** PG int8 — always bigint. */
  readonly totalBytes: bigint;
  /** PG int8 — always bigint (never JS number). */
  readonly objectCount: bigint;
};

export type StoragePendingRow = {
  readonly principal: string;
  /** PG int8 — always bigint. */
  readonly pendingBytes: bigint;
};

export type GrantJtiRow = {
  readonly jti: string;
  readonly burnedAt: string;
};

export type LedgerSnapshot = {
  readonly name: string;
  readonly objects: readonly StorageObjectRow[];
  readonly refs: readonly StorageRefRow[];
  readonly quota: StorageQuotaSnapshot;
  readonly pending: readonly StoragePendingRow[];
  readonly burnedJtis: readonly GrantJtiRow[];
  /**
   * Hashes that have a `storage_bytes` row.
   * Consistent one-txn snapshots: present iff an object row exists for that hash.
   * Optional so pure-ledger rows stay valid without restating.
   */
  readonly bytesPresent?: readonly ContentHash[];
  readonly note?: string;
};

// ── Deterministic sweep clock ──────────────────────────────────────────
// Exact pending TTL / orphan grace are [HUMAN] quota env values.
// Fixtures straddle the default boundaries (≈24h pending TTL, ≈7d orphan grace)
// by a wide margin relative to SWEEP_NOW so eligibility is self-evident.

/** Evaluation "now" for sweeper eligibility assertions. */
export const SWEEP_NOW = "2026-07-10T00:00:00.000Z";
/** Unix seconds for SWEEP_NOW (2026-07-10T00:00:00Z). */
export const SWEEP_NOW_UNIX = 1_783_641_600;

/** SWEEP_NOW − 1h — pending still inside default ~24h TTL. */
const T_PENDING_IN_TTL = "2026-07-09T23:00:00.000Z";
/** SWEEP_NOW − 25h — pending past default ~24h TTL. */
const T_PENDING_PAST_TTL = "2026-07-08T23:00:00.000Z";
/** SWEEP_NOW − 1 day — orphan still inside default ~7d grace. */
const T_ORPHAN_IN_GRACE = "2026-07-09T00:00:00.000Z";
/** SWEEP_NOW − 8 days — orphan past default ~7d grace. */
const T_ORPHAN_PAST_GRACE = "2026-07-02T00:00:00.000Z";

/** General-purpose timeline anchors (non-sweep fixtures). */
const T0 = "2026-07-01T00:00:00.000Z";
const T_PLUS_1H = "2026-07-01T01:00:00.000Z";

// ── Sample content addresses (validated at module load) ─────────────────────

export const HASH_PENDING = assertContentHash(
  "sha256-1111111111111111111111111111111111111111111111111111111111111111",
);
export const HASH_ATTACHED = assertContentHash(
  "sha256-2222222222222222222222222222222222222222222222222222222222222222",
);
export const HASH_ORPHANED = assertContentHash(
  "sha256-4444444444444444444444444444444444444444444444444444444444444444",
);
export const HASH_ORPHAN_EXPIRED = assertContentHash(
  "sha256-5555555555555555555555555555555555555555555555555555555555555555",
);
export const HASH_PENDING_EXPIRED = assertContentHash(
  "sha256-6666666666666666666666666666666666666666666666666666666666666666",
);
export const HASH_MULTI_REF = assertContentHash(
  "sha256-7777777777777777777777777777777777777777777777777777777777777777",
);

export const PRINCIPAL_ALICE = "user:alice";
export const PRINCIPAL_BOB = "user:bob";

// ── Object row builders ─────────────────────────────────────────────────────

export function objectRow(
  partial: Omit<StorageObjectRow, "createdAt" | "orphanedAt"> & {
    createdAt?: string;
    orphanedAt?: string | null;
  },
): StorageObjectRow {
  return {
    createdAt: T0,
    orphanedAt: null,
    ...partial,
  };
}

// ── Snapshots ───────────────────────────────────────────────────────────────

/** Empty tenant — baseline before any upload. */
export const SNAPSHOT_EMPTY: LedgerSnapshot = {
  name: "empty-tenant",
  objects: [],
  refs: [],
  quota: { totalBytes: 0n, objectCount: 0n },
  pending: [],
  burnedJtis: [],
  bytesPresent: [],
};

/** One pending upload by alice (unattached; counts against the pending cap). */
export const SNAPSHOT_PENDING: LedgerSnapshot = {
  name: "single-pending-alice",
  objects: [
    objectRow({
      hash: HASH_PENDING,
      sizeBytes: 1024n,
      contentType: "image/png",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "pending",
      // Relative to SWEEP_NOW: createdAt = SWEEP_NOW − 1h → still inside ~24h TTL
      createdAt: T_PENDING_IN_TTL,
    }),
  ],
  refs: [],
  quota: { totalBytes: 1024n, objectCount: 1n },
  pending: [{ principal: PRINCIPAL_ALICE, pendingBytes: 1024n }],
  burnedJtis: [{ jti: "jti-pending-upload-1", burnedAt: T_PENDING_IN_TTL }],
  bytesPresent: [HASH_PENDING],
  note: `Quota includes pending bytes; at SWEEP_NOW=${SWEEP_NOW} createdAt is SWEEP_NOW−1h (in-TTL)`,
};

/** Attached private object with one ref. */
export const SNAPSHOT_ATTACHED: LedgerSnapshot = {
  name: "attached-private-one-ref",
  objects: [
    objectRow({
      hash: HASH_ATTACHED,
      sizeBytes: 2048n,
      contentType: "image/jpeg",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "attached",
      createdAt: T0,
    }),
  ],
  refs: [
    {
      entity: "Document",
      rowId: "doc-1",
      field: "cover",
      hash: HASH_ATTACHED,
    },
  ],
  quota: { totalBytes: 2048n, objectCount: 1n },
  pending: [],
  burnedJtis: [{ jti: "jti-attached-1", burnedAt: T0 }],
  bytesPresent: [HASH_ATTACHED],
};

/** Object with two refs (refcount > 1) — detach of one must NOT orphan. */
export const SNAPSHOT_MULTI_REF: LedgerSnapshot = {
  name: "attached-multi-ref",
  objects: [
    objectRow({
      hash: HASH_MULTI_REF,
      sizeBytes: 512n,
      contentType: "application/pdf",
      uploaderPrincipal: PRINCIPAL_BOB,
      state: "attached",
    }),
  ],
  refs: [
    { entity: "Doc", rowId: "d1", field: "file", hash: HASH_MULTI_REF },
    { entity: "Doc", rowId: "d2", field: "file", hash: HASH_MULTI_REF },
  ],
  quota: { totalBytes: 512n, objectCount: 1n },
  pending: [],
  burnedJtis: [],
  bytesPresent: [HASH_MULTI_REF],
  note: "Refcount 2 — one detach → still attached",
};

/**
 * Orphaned inside grace window — sweeper must NOT delete yet.
 * orphanedAt = SWEEP_NOW − 1 day (default grace ≈ 7 days).
 */
export const SNAPSHOT_ORPHANED_IN_GRACE: LedgerSnapshot = {
  name: "orphaned-in-grace",
  objects: [
    objectRow({
      hash: HASH_ORPHANED,
      sizeBytes: 800n,
      contentType: "image/png",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "orphaned",
      createdAt: T0,
      orphanedAt: T_ORPHAN_IN_GRACE,
    }),
  ],
  refs: [],
  quota: { totalBytes: 800n, objectCount: 1n },
  pending: [],
  burnedJtis: [],
  bytesPresent: [HASH_ORPHANED],
  note: `orphanedAt=${T_ORPHAN_IN_GRACE} is SWEEP_NOW−1d; at SWEEP_NOW=${SWEEP_NOW} still in ~7d grace`,
};

/**
 * Orphaned past grace — sweeper deletes in one txn (ledger + bytes + quota).
 * orphanedAt = SWEEP_NOW − 8 days (default grace ≈ 7 days).
 */
export const SNAPSHOT_ORPHAN_EXPIRED: LedgerSnapshot = {
  name: "orphaned-past-grace",
  objects: [
    objectRow({
      hash: HASH_ORPHAN_EXPIRED,
      sizeBytes: 1600n,
      contentType: "image/png",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "orphaned",
      createdAt: T0,
      orphanedAt: T_ORPHAN_PAST_GRACE,
    }),
  ],
  refs: [],
  quota: { totalBytes: 1600n, objectCount: 1n },
  pending: [],
  burnedJtis: [],
  bytesPresent: [HASH_ORPHAN_EXPIRED],
  note: `orphanedAt=${T_ORPHAN_PAST_GRACE} is SWEEP_NOW−8d; at SWEEP_NOW=${SWEEP_NOW} past ~7d grace → eligible`,
};

/**
 * Pending past TTL ≈ 24h — sweeper reclaims.
 * createdAt = SWEEP_NOW − 25h (default pending TTL ≈ 24h).
 */
export const SNAPSHOT_PENDING_EXPIRED: LedgerSnapshot = {
  name: "pending-past-ttl",
  objects: [
    objectRow({
      hash: HASH_PENDING_EXPIRED,
      sizeBytes: 3000n,
      contentType: "image/jpeg",
      uploaderPrincipal: PRINCIPAL_BOB,
      state: "pending",
      createdAt: T_PENDING_PAST_TTL,
    }),
  ],
  refs: [],
  quota: { totalBytes: 3000n, objectCount: 1n },
  pending: [{ principal: PRINCIPAL_BOB, pendingBytes: 3000n }],
  burnedJtis: [{ jti: "jti-pending-old", burnedAt: T_PENDING_PAST_TTL }],
  bytesPresent: [HASH_PENDING_EXPIRED],
  note: `createdAt=${T_PENDING_PAST_TTL} is SWEEP_NOW−25h; at SWEEP_NOW=${SWEEP_NOW} past ~24h TTL → eligible`,
};

/**
 * Mixed snapshot for one-txn commit assertions: pending + attached + quota
 * counters that must move atomically.
 */
export const SNAPSHOT_PRE_UPLOAD: LedgerSnapshot = {
  name: "pre-upload-quota-baseline",
  objects: [
    objectRow({
      hash: HASH_ATTACHED,
      sizeBytes: 2048n,
      contentType: "image/jpeg",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "attached",
    }),
  ],
  refs: [
    { entity: "Document", rowId: "doc-1", field: "cover", hash: HASH_ATTACHED },
  ],
  quota: { totalBytes: 2048n, objectCount: 1n },
  pending: [],
  burnedJtis: [],
  bytesPresent: [HASH_ATTACHED],
  note: "Baseline before a new pending upload lands in the same txn as quota bump",
};

/** Post successful pending upload of 1024 bytes by alice (from SNAPSHOT_PRE_UPLOAD). */
export const SNAPSHOT_POST_PENDING_UPLOAD: LedgerSnapshot = {
  name: "post-pending-upload",
  objects: [
    objectRow({
      hash: HASH_ATTACHED,
      sizeBytes: 2048n,
      contentType: "image/jpeg",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "attached",
    }),
    objectRow({
      hash: HASH_PENDING,
      sizeBytes: 1024n,
      contentType: "image/png",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "pending",
      createdAt: T_PLUS_1H,
    }),
  ],
  refs: [
    { entity: "Document", rowId: "doc-1", field: "cover", hash: HASH_ATTACHED },
  ],
  quota: { totalBytes: 3072n, objectCount: 2n },
  pending: [{ principal: PRINCIPAL_ALICE, pendingBytes: 1024n }],
  burnedJtis: [{ jti: "jti-new-upload", burnedAt: T_PLUS_1H }],
  bytesPresent: [HASH_ATTACHED, HASH_PENDING],
};

/**
 * Pending-cap adversarial: alice already holds pendingBytes near the
 * configured fraction of tenant quota — next upload must refuse.
 * Concrete cap values are env-supplied at enable; fixture uses round numbers
 * so tests can pin cap=4096 pending for alice and attempt +2048.
 */
export const SNAPSHOT_PENDING_CAP_NEAR: LedgerSnapshot = {
  name: "pending-cap-near-ceiling",
  objects: [
    objectRow({
      hash: HASH_PENDING,
      sizeBytes: 4096n,
      contentType: "image/png",
      uploaderPrincipal: PRINCIPAL_ALICE,
      state: "pending",
    }),
  ],
  refs: [],
  quota: { totalBytes: 4096n, objectCount: 1n },
  pending: [{ principal: PRINCIPAL_ALICE, pendingBytes: 4096n }],
  burnedJtis: [],
  bytesPresent: [HASH_PENDING],
  note: "«A7» next alice pending upload that would exceed cap must refuse constant-time",
};

/** All named snapshots for iteration in later suites. */
export const LEDGER_SNAPSHOTS: readonly LedgerSnapshot[] = [
  SNAPSHOT_EMPTY,
  SNAPSHOT_PENDING,
  SNAPSHOT_ATTACHED,
  SNAPSHOT_MULTI_REF,
  SNAPSHOT_ORPHANED_IN_GRACE,
  SNAPSHOT_ORPHAN_EXPIRED,
  SNAPSHOT_PENDING_EXPIRED,
  SNAPSHOT_PRE_UPLOAD,
  SNAPSHOT_POST_PENDING_UPLOAD,
  SNAPSHOT_PENDING_CAP_NEAR,
] as const;

/**
 * Expected post-sweep empty residual for SNAPSHOT_ORPHAN_EXPIRED after a complete
 * sweeper txn (object gone, quota decremented, bytes deleted).
 */
export const SNAPSHOT_AFTER_ORPHAN_SWEEP: LedgerSnapshot = {
  name: "after-orphan-sweep",
  objects: [],
  refs: [],
  quota: { totalBytes: 0n, objectCount: 0n },
  pending: [],
  burnedJtis: [],
  bytesPresent: [],
};

/**
 * Delete-guard trigger-refusal probe inputs — direct SQL DELETE must fail unless the
 * lifecycle GUC is set. These are the table names the triggers guard.
 */
export const LIFECYCLE_GUARDED_TABLES = [
  "karst.storage_object",
  "karst.storage_bytes",
  "karst.storage_ref",
] as const;

export const LIFECYCLE_GUC = "karst.storage_lifecycle";
export const LIFECYCLE_GUC_ALLOW = "1";

/** Pending still inside TTL (createdAt = SWEEP_NOW − 1h). */
export const PENDING_INSIDE_TTL_CREATED_AT = T_PENDING_IN_TTL;
/** Pending past TTL (createdAt = SWEEP_NOW − 25h). */
export const PENDING_PAST_TTL_CREATED_AT = T_PENDING_PAST_TTL;
/** Default pending TTL hours — [HUMAN] env; fixtures straddle by ± margin. */
export const PENDING_TTL_HOURS = 24;
/** Default orphan grace days — [HUMAN] env; fixtures straddle by ± margin. */
export const ORPHAN_GRACE_DAYS = 7;
