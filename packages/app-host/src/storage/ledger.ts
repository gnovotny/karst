/**
 * Ledger query functions — composable over an injected client/txn, whose
 * `statements` name its engine's texts. Does not wire request lanes. int8 columns
 * are **bigint** at the TypeScript boundary — never pass JS number. No ambient wall
 * clock: stamps use injected ISO/`Date` or the database's clock.
 */

import {
  claimApplicationAssemblyDatabaseSession,
  type ApplicationAssemblyDatabaseExecutor,
  type DatabaseParameter,
  type DatabasePort,
  type DatabaseReadStatement,
} from "../database-port.js";
import {
  LIFECYCLE_GUC,
  LIFECYCLE_GUC_ALLOW,
  QUOTA_SINGLETON_ID,
  REF_DETACH_GUC,
  REF_DETACH_GUC_ALLOW,
} from "./ddl.js";
import { assertContentHash, type ContentHash } from "./hash.js";
import { SQLITE_STORAGE_STATEMENTS } from "./sqlite.js";
import {
  mintStorageMutationCapability,
  revokeStorageMutationCapability,
  sealAndDrainStorageMutationCapability,
  storageLockProofFromRow,
  type StorageMutationCapability,
  type StorageTransactionEpoch,
  type StorageTxn,
} from "./provider.js";

// ── Shared types (match test/fixtures/ledger-states.ts) ─────────────────────

export type ObjectState = "pending" | "attached" | "orphaned";

export type StorageObjectRow = {
  readonly hash: ContentHash;
  readonly sizeBytes: bigint;
  readonly contentType: string;
  readonly uploaderPrincipal: string | null;
  readonly uploadGrantDigest?: string | null;
  readonly state: ObjectState;
  readonly createdAt: string;
  readonly orphanedAt: string | null;
};

export type StorageRefRow = {
  readonly entity: string;
  readonly rowId: string;
  readonly field: string;
  readonly hash: ContentHash;
};

export type StorageQuotaSnapshot = {
  readonly totalBytes: bigint;
  /** PG int8 — bigint end-to-end. */
  readonly objectCount: bigint;
};

export type StoragePendingRow = {
  readonly principal: string | null;
  readonly pendingBytes: bigint;
};

/** Typed ledger refusal: a storage_ref cannot point at an absent object row. */
export class StorageObjectMissingError extends Error {
  readonly code = "STORAGE_OBJECT_MISSING" as const;

  constructor(readonly hash: ContentHash) {
    super(`storage ref insert refused: object does not exist (${hash})`);
    this.name = "StorageObjectMissingError";
  }
}

/** Default pending TTL / orphan grace (fixtures straddle these; env overrides at enable). */
export const PENDING_TTL_HOURS = 24;
export const ORPHAN_GRACE_DAYS = 7;

// ── SQL catalogue (offline-assertable) ──────────────────────────────────────

/**
 * Parameterized SQL used by ledger functions. Offline tests assert text + arity
 * via {@link LedgerQueries}; live-PG exercises real int8/bytea.
 */
export const LEDGER_SQL = {
  // Upload / quota
  selectQuotaForUpdate: `select "totalBytes", "objectCount" from karst.storage_quota where id = $1 for update`,
  // Conditional bumps: refuse when the result would go negative — caller
  // supplies non-negative deltas; the WHERE also guards double-release.
  bumpQuota: `update karst.storage_quota set "totalBytes" = "totalBytes" + $2, "objectCount" = "objectCount" + $3 where id = $1 and "totalBytes" + $2 >= 0 and "objectCount" + $3 >= 0 returning "totalBytes", "objectCount"`,
  // Empty RETURNING ⇒ would go negative. The executor MUST treat as
  // transaction-FATAL (abort) — never commit a partial lifecycle leak.
  decrementQuota: `update karst.storage_quota set "totalBytes" = "totalBytes" - $2, "objectCount" = "objectCount" - $3 where id = $1 and "totalBytes" >= $2 and "objectCount" >= $3 returning "totalBytes", "objectCount"`,

  selectPendingForUpdate: `select principal, "pendingBytes" from karst.storage_pending where principal = $1 for update`,
  // Seed row so FOR UPDATE / conditional bump always lock something
  ensurePendingRow: `insert into karst.storage_pending (principal, "pendingBytes") values ($1, 0) on conflict (principal) do nothing`,
  // Atomic capped mutation — no row returned ⇒ cap would be exceeded
  atomicPendingBumpIfUnderCap: `update karst.storage_pending set "pendingBytes" = "pendingBytes" + $2 where principal = $1 and "pendingBytes" + $2 <= $3 returning principal, "pendingBytes"`,
  // Conditional on non-negative result. Empty RETURNING ⇒ executor MUST abort.
  releasePending: `update karst.storage_pending set "pendingBytes" = "pendingBytes" - $2 where principal = $1 and "pendingBytes" >= $2 returning principal, "pendingBytes"`,

  // createdAt: injected ISO or DB now() — never ambient JS clock
  insertObjectPending: `insert into karst.storage_object (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt", "orphanedAt", "uploadGrantDigest") values ($1, $2, $3, $4, 'pending', coalesce($5::timestamptz, now()), null, $6) on conflict (hash) do nothing returning hash`,
  // Dedup lease renewal is one guarded mutation. The CTE preserves the old
  // state/principal so callers can transfer pending attribution without a
  // check-then-act race. Attached rows are deliberately ineligible: re-upload
  // must never clobber a referenced object's state or refs.
  reviveObjectPending: `with eligible as (select hash, state as "previousState", "uploaderPrincipal" as "previousUploaderPrincipal" from karst.storage_object where hash = $1 and "sizeBytes" = $2 and state in ('pending', 'orphaned') for update), revived as (update karst.storage_object o set "contentType" = $3, "uploaderPrincipal" = $4, "uploadGrantDigest" = $6, state = 'pending', "createdAt" = coalesce($5::timestamptz, now()), "orphanedAt" = null from eligible e where o.hash = e.hash and o.state = e."previousState" returning o.hash, e."previousState", e."previousUploaderPrincipal") select hash, "previousState", "previousUploaderPrincipal" from revived`,
  selectObjectByHash: `select hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt" from karst.storage_object where hash = $1`,

  // burnedAt: injected ISO or DB now()
  burnJti: `insert into karst.storage_grant_jti (jti, "burnedAt") values ($1, coalesce($2::timestamptz, now())) on conflict (jti) do nothing returning jti`,

  // Refs / state transitions
  insertRef: `insert into karst.storage_ref (entity, "rowId", field, hash) select $1, $2, $3, $4 where exists (select 1 from karst.storage_object where hash = $4) on conflict do nothing returning hash`,
  deleteRef: `delete from karst.storage_ref where entity = $1 and "rowId" = $2 and field = $3 and hash = $4 returning hash`,
  countRefs: `select count(*)::bigint as n from karst.storage_ref where hash = $1`,
  selectRefsByHash: `select entity, "rowId", field, hash from karst.storage_ref where hash = $1`,
  selectRefsForRow: `select entity, "rowId", field, hash from karst.storage_ref where entity = $1 and "rowId" = $2`,
  detachRefsForRemovedField: `delete from karst.storage_ref where entity = $1 and field = $2 returning hash`,

  transitionPendingToAttached: `update karst.storage_object o set state = 'attached', "orphanedAt" = null where o.hash = $1 and o.state = 'pending' and exists (select 1 from karst.storage_ref r where r.hash = o.hash) returning o.hash`,
  // orphanedAt: injected ISO or DB now()
  transitionAttachedToOrphaned: `update karst.storage_object o set state = 'orphaned', "orphanedAt" = coalesce($2::timestamptz, now()) where o.hash = $1 and o.state = 'attached' and not exists (select 1 from karst.storage_ref r where r.hash = o.hash) returning o.hash`,
  transitionOrphanedToAttached: `update karst.storage_object o set state = 'attached', "orphanedAt" = null where o.hash = $1 and o.state = 'orphaned' and exists (select 1 from karst.storage_ref r where r.hash = o.hash) returning o.hash`,

  // Lifecycle selects (sweeper) — inclusive boundary `<=` to match pure
  // eligibility `elapsed >= TTL/grace`: object exactly at cutoff is eligible.
  selectPendingPastTtl: `select hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt" from karst.storage_object where state = 'pending' and "createdAt" <= $1`,
  selectOrphansPastGrace: `select hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt" from karst.storage_object where state = 'orphaned' and "orphanedAt" is not null and "orphanedAt" <= $1`,

  // Lifecycle GUC + guarded delete (locks, sets GUC, then deletes).
  // Eligibility is re-asserted in the DELETE itself — candidate discovery is
  // never authority to delete.
  setLifecycleGuc: `select set_config($1, $2, true)`,
  setRefDetachGuc: `select set_config($1, $2, true)`,
  resetRefDetachGuc: `select set_config($1, $2, true)`,
  deletePendingObjectPastTtl: `delete from karst.storage_object where hash = $1 and state = 'pending' and "createdAt" <= $2 returning hash`,
  deleteOrphanedObjectPastGrace: `delete from karst.storage_object where hash = $1 and state = 'orphaned' and "orphanedAt" is not null and "orphanedAt" <= $2 returning hash`,
  // Dependent deletes are additionally guarded on ledger absence. The executor
  // reaches them only after one of the guarded object DELETEs returned a row.
  deleteBytes: `delete from karst.storage_bytes b where b.hash = $1 and not exists (select 1 from karst.storage_object o where o.hash = b.hash)`,
  deleteRefsForHash: `delete from karst.storage_ref r where r.hash = $1 and not exists (select 1 from karst.storage_object o where o.hash = r.hash)`,

  // Per-hash advisory xact lock — serializes upload put+ledger with
  // lifecycle delete. hashtext→int4; collisions only over-serialize.
  // Auto-releases on txn COMMIT/ROLLBACK (no manual unlock).
  advisoryHashLock: `select pg_advisory_xact_lock(hashtext($1))`,
  // Capability mint proof: the lock and DB-minted transaction epoch come from
  // one statement on the same trusted checked-out connection.
  advisoryHashLockProof: `select pg_advisory_xact_lock(hashtext($1)), pg_try_advisory_xact_lock(hashtext($1)) as "lockHeld", pg_backend_pid()::text as "backendPid", txid_current()::text as "transactionId"`,
} as const;

type LedgerStatements = Readonly<Record<keyof typeof LEDGER_SQL, string>>;

// ── Typed pure query builders ──────────────────────────────────────────

export type SqlQuery = {
  readonly sql: string;
  readonly values: readonly unknown[];
};

function ledgerQueriesFor(statements: LedgerStatements) {
  return {
    selectQuotaForUpdate(): SqlQuery {
      return { sql: statements.selectQuotaForUpdate, values: [QUOTA_SINGLETON_ID] };
    },
    bumpQuota(deltaBytes: bigint, deltaObjects: bigint): SqlQuery {
      assertNonNegDelta(deltaBytes, "deltaBytes");
      assertNonNegDelta(deltaObjects, "deltaObjects");
      return {
        sql: statements.bumpQuota,
        values: [QUOTA_SINGLETON_ID, deltaBytes.toString(), deltaObjects.toString()],
      };
    },
    decrementQuota(deltaBytes: bigint, deltaObjects: bigint): SqlQuery {
      assertNonNegDelta(deltaBytes, "deltaBytes");
      assertNonNegDelta(deltaObjects, "deltaObjects");
      return {
        sql: statements.decrementQuota,
        values: [QUOTA_SINGLETON_ID, deltaBytes.toString(), deltaObjects.toString()],
      };
    },
    selectPendingForUpdate(principal: string | null): SqlQuery {
      return { sql: statements.selectPendingForUpdate, values: [principal ?? ""] };
    },
    ensurePendingRow(principal: string | null): SqlQuery {
      return { sql: statements.ensurePendingRow, values: [principal ?? ""] };
    },
    /**
     * Atomic capped pending bump. Seed the row first via {@link ensurePendingRow}.
     * Empty result set ⇒ cap exceeded.
     */
    atomicPendingBumpIfUnderCap(
      principal: string | null,
      deltaBytes: bigint,
      cap: bigint,
    ): SqlQuery {
      assertNonNegDelta(deltaBytes, "deltaBytes");
      if (cap < 0n) throw new Error("cap must be >= 0");
      return {
        sql: statements.atomicPendingBumpIfUnderCap,
        values: [principal ?? "", deltaBytes.toString(), cap.toString()],
      };
    },
    releasePending(principal: string | null, deltaBytes: bigint): SqlQuery {
      assertNonNegDelta(deltaBytes, "deltaBytes");
      return {
        sql: statements.releasePending,
        values: [principal ?? "", deltaBytes.toString()],
      };
    },
    insertObjectPending(input: {
      hash: ContentHash;
      sizeBytes: bigint;
      contentType: string;
      uploaderPrincipal: string | null;
      uploadGrantDigest?: string | null;
      /** Injected ISO timestamptz; null/omit → DB `now()`. */
      createdAt?: string | null;
    }): SqlQuery {
      const hash = assertContentHash(input.hash);
      return {
        sql: statements.insertObjectPending,
        values: [
          hash,
          input.sizeBytes.toString(),
          input.contentType,
          input.uploaderPrincipal,
          input.createdAt ?? null,
          input.uploadGrantDigest ?? null,
        ],
      };
    },
    reviveObjectPending(input: {
      hash: ContentHash;
      sizeBytes: bigint;
      contentType: string;
      uploaderPrincipal: string | null;
      uploadGrantDigest?: string | null;
      createdAt?: string | null;
    }): SqlQuery {
      const hash = assertContentHash(input.hash);
      return {
        sql: statements.reviveObjectPending,
        values: [
          hash,
          input.sizeBytes.toString(),
          input.contentType,
          input.uploaderPrincipal,
          input.createdAt ?? null,
          input.uploadGrantDigest ?? null,
        ],
      };
    },
    burnJti(jti: string, burnedAt?: string | null): SqlQuery {
      return {
        sql: statements.burnJti,
        values: [jti, burnedAt ?? null],
      };
    },
    countRefs(hash: ContentHash): SqlQuery {
      return {
        sql: statements.countRefs,
        values: [assertContentHash(hash)],
      };
    },
    insertRef(ref: StorageRefRow): SqlQuery {
      return {
        sql: statements.insertRef,
        values: [ref.entity, ref.rowId, ref.field, assertContentHash(ref.hash)],
      };
    },
    deleteRef(ref: StorageRefRow): SqlQuery {
      return {
        sql: statements.deleteRef,
        values: [ref.entity, ref.rowId, ref.field, assertContentHash(ref.hash)],
      };
    },
    selectRefsForRow(entity: string, rowId: string): SqlQuery {
      return {
        sql: statements.selectRefsForRow,
        values: [entity, rowId],
      };
    },
    detachRefsForRemovedField(entity: string, field: string): SqlQuery {
      return {
        sql: statements.detachRefsForRemovedField,
        values: [entity, field],
      };
    },
    transitionPendingToAttached(hash: ContentHash): SqlQuery {
      return {
        sql: statements.transitionPendingToAttached,
        values: [assertContentHash(hash)],
      };
    },
    transitionAttachedToOrphaned(hash: ContentHash, orphanedAt?: string | null): SqlQuery {
      return {
        sql: statements.transitionAttachedToOrphaned,
        values: [assertContentHash(hash), orphanedAt ?? null],
      };
    },
    selectPendingPastTtl(cutoffIso: string): SqlQuery {
      return { sql: statements.selectPendingPastTtl, values: [cutoffIso] };
    },
    selectOrphansPastGrace(cutoffIso: string): SqlQuery {
      return { sql: statements.selectOrphansPastGrace, values: [cutoffIso] };
    },
    setLifecycleGuc(): SqlQuery {
      return {
        sql: statements.setLifecycleGuc,
        values: [LIFECYCLE_GUC, LIFECYCLE_GUC_ALLOW],
      };
    },
    setRefDetachGuc(): SqlQuery {
      return {
        sql: statements.setRefDetachGuc,
        values: [REF_DETACH_GUC, REF_DETACH_GUC_ALLOW],
      };
    },
    resetRefDetachGuc(): SqlQuery {
      return {
        sql: statements.resetRefDetachGuc,
        values: [REF_DETACH_GUC, "0"],
      };
    },
    deleteLifecycleObject(hash: ContentHash, object: LifecycleDeleteObject): SqlQuery {
      return {
        sql:
          object.state === "pending"
            ? statements.deletePendingObjectPastTtl
            : statements.deleteOrphanedObjectPastGrace,
        values: [assertContentHash(hash), object.cutoffIso],
      };
    },
    deleteBytes(hash: ContentHash): SqlQuery {
      return { sql: statements.deleteBytes, values: [assertContentHash(hash)] };
    },
    deleteRefsForHash(hash: ContentHash): SqlQuery {
      return {
        sql: statements.deleteRefsForHash,
        values: [assertContentHash(hash)],
      };
    },
  } as const;
}

/**
 * Pure builders producing exact SQL + params. Offline tests assert these
 * rather than regex-matching catalogue strings.
 */
export const LedgerQueries = ledgerQueriesFor(LEDGER_SQL);
const SQLITE_LEDGER_QUERIES = ledgerQueriesFor(SQLITE_STORAGE_STATEMENTS.ledger);

/** The exact statements of the engine `client` runs on. */
export function queriesOf(client: StorageTxn): typeof LedgerQueries {
  return client.statements === undefined ? LedgerQueries : SQLITE_LEDGER_QUERIES;
}

/** The statement texts of the engine `client` runs on. */
export function ledgerStatementsOf(client: StorageTxn): LedgerStatements {
  return client.statements?.ledger ?? LEDGER_SQL;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function assertNonNegDelta(v: bigint, name: string): void {
  if (v < 0n) throw new Error(`${name} must be >= 0 (got ${v})`);
}

/**
 * Preserve PG int8 as bigint end-to-end. Rejects unsafe JS numbers that would
 * silently round. Prefer driver string form for int8.
 */
export function toBigInt(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "string") return BigInt(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) {
      throw new Error(`int8 value must be bigint/string/safe-integer; got unsafe number ${v}`);
    }
    return BigInt(v);
  }
  throw new Error(`expected int8-compatible value, got ${typeof v}`);
}

function textOrNull(v: unknown, column: string): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v;
  throw new Error(`expected text ${column}, got ${typeof v}`);
}

/**
 * An injected time in the one spelling every engine reads as the same instant. SQLite answers NULL
 * for what it cannot read, which a nullable column keeps and a comparison matches nothing against.
 */
function canonicalInstant(v: Date | string): string {
  const ms = v instanceof Date ? v.getTime() : Date.parse(v);
  const iso = Number.isNaN(ms) ? "" : new Date(ms).toISOString();
  // A year outside 0000-9999 has a longer spelling, which SQLite cannot read.
  if (iso.length !== "0000-00-00T00:00:00.000Z".length) {
    throw new TypeError("storage time is not an instant");
  }
  return iso;
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  return v == null ? null : canonicalInstant(v);
}

function mapObjectRow(row: Record<string, unknown>): StorageObjectRow {
  const state = String(row["state"]);
  if (state !== "pending" && state !== "attached" && state !== "orphaned") {
    throw new Error(`invalid object state: ${state}`);
  }
  const createdAt = row["createdAt"];
  const orphanedAt = row["orphanedAt"];
  return {
    hash: assertContentHash(String(row["hash"])),
    sizeBytes: toBigInt(row["sizeBytes"]),
    contentType: String(row["contentType"]),
    uploaderPrincipal: textOrNull(row["uploaderPrincipal"], "uploaderPrincipal"),
    uploadGrantDigest: textOrNull(row["uploadGrantDigest"], "uploadGrantDigest"),
    state,
    createdAt: createdAt instanceof Date ? createdAt.toISOString() : String(createdAt),
    orphanedAt:
      orphanedAt instanceof Date ? orphanedAt.toISOString() : textOrNull(orphanedAt, "orphanedAt"),
  };
}

// ── Upload-side ─────────────────────────────────────────────────────────────

export type InsertPendingObjectInput = {
  readonly hash: ContentHash;
  readonly sizeBytes: bigint;
  /** Sniffed truth — never the client declaration. */
  readonly contentType: string;
  readonly uploaderPrincipal: string | null;
  readonly uploadGrantDigest?: string | null;
  /**
   * Injected creation time (ISO or Date). Omit/`null` → SQL `now()` (no
   * ambient JS clock).
   */
  readonly createdAt?: Date | string | null;
};

export type PendingObjectMutation =
  | { readonly inserted: true; readonly disposition: "inserted" }
  | {
      readonly inserted: false;
      readonly disposition: "renewed-pending" | "revived-orphaned";
      readonly previousUploaderPrincipal: string | null;
    }
  | { readonly inserted: false; readonly disposition: "attached" };

/** Runs the guarded revive, and answers the row's previous state and principal, if it was eligible. */
async function reviveEligibleObject(
  txn: StorageTxn,
  revive: SqlQuery,
): Promise<Record<string, unknown> | undefined> {
  if (txn.statements === undefined) return (await txn.query(revive.sql, revive.values)).rows[0];
  // RETURNING has no old values here, so the read comes first. The write lock keeps it true.
  const prior = await txn.query(txn.statements.reviveReadPrior, revive.values.slice(0, 2));
  if (prior.rows[0] === undefined) return undefined;
  const revived = await txn.query(revive.sql, revive.values);
  if (revived.rows.length !== 1) throw new Error("storage object revive lost its row");
  return prior.rows[0];
}

/**
 * Insert or renew a pending object lease while the caller holds the hash lock.
 *
 * Dedup semantics are lifecycle-aware:
 * - absent → insert pending;
 * - pending → renew `createdAt` and transfer uploader attribution;
 * - orphaned → revive to pending with a fresh lease;
 * - attached → leave the referenced row and refs untouched.
 *
 * The revive SQL is state/size guarded and returns the previous state/principal
 * from the same statement. Callers use that result to update pending counters
 * without double-counting quota or losing attribution.
 */
export async function insertPendingObject(
  txn: StorageTxn,
  input: InsertPendingObjectInput,
): Promise<PendingObjectMutation> {
  // Defense in depth for every direct caller. The upload lane acquires this
  // before provider.put so bytes and ledger share the full lock duration;
  // repeated acquisition in one PG transaction is harmless.
  await acquireHashLock(txn, input.hash);
  const q = queriesOf(txn).insertObjectPending({
    hash: input.hash,
    sizeBytes: input.sizeBytes,
    contentType: input.contentType,
    uploaderPrincipal: input.uploaderPrincipal,
    uploadGrantDigest: input.uploadGrantDigest,
    createdAt: toIsoOrNull(input.createdAt),
  });
  const { rows } = await txn.query(q.sql, q.values);
  if (rows.length > 0) {
    return { inserted: true, disposition: "inserted" };
  }

  const revive = queriesOf(txn).reviveObjectPending({
    hash: input.hash,
    sizeBytes: input.sizeBytes,
    contentType: input.contentType,
    uploaderPrincipal: input.uploaderPrincipal,
    uploadGrantDigest: input.uploadGrantDigest,
    createdAt: toIsoOrNull(input.createdAt),
  });
  const row = await reviveEligibleObject(txn, revive);
  if (row !== undefined) {
    const previousState = String(row["previousState"]);
    if (previousState !== "pending" && previousState !== "orphaned") {
      throw new Error(`invalid revived object state: ${previousState}`);
    }
    return {
      inserted: false,
      disposition: previousState === "pending" ? "renewed-pending" : "revived-orphaned",
      previousUploaderPrincipal: textOrNull(
        row["previousUploaderPrincipal"],
        "previousUploaderPrincipal",
      ),
    };
  }

  const existing = await selectObjectByHash(txn, input.hash);
  if (existing?.state === "attached") {
    if (existing.sizeBytes !== input.sizeBytes) {
      // Client hash verification already succeeded at the stream boundary.
      // A committed row with another size is therefore provider↔ledger state
      // corruption, not a user-supplied hash mismatch.
      throw Object.assign(new Error("stored size does not match uploaded content"), {
        reason: "provider-inconsistency",
      });
    }
    return { inserted: false, disposition: "attached" };
  }
  // With the per-hash lock held, conflict followed by neither guarded revive
  // nor attached visibility is a ledger/byte-plane invariant break (e.g. size
  // mismatch or an uncooperative writer bypassing the protocol).
  throw new Error("storage object conflict was neither revivable nor attached");
}

/** Read singleton quota with row lock (constant-time — not an O(objects) scan). */
export async function selectQuotaForUpdate(txn: StorageTxn): Promise<StorageQuotaSnapshot> {
  const q = queriesOf(txn).selectQuotaForUpdate();
  const { rows } = await txn.query(q.sql, q.values);
  const row = rows[0];
  if (!row) {
    throw new Error("storage_quota singleton row missing — apply STORAGE_DDL");
  }
  return {
    totalBytes: toBigInt(row["totalBytes"]),
    objectCount: toBigInt(row["objectCount"]),
  };
}

/** Atomically bump totalBytes + objectCount. deltaObjects is usually 1n (or 0n on dedup). */
export async function bumpQuota(
  txn: StorageTxn,
  deltaBytes: bigint,
  deltaObjects: bigint,
): Promise<StorageQuotaSnapshot> {
  const q = queriesOf(txn).bumpQuota(deltaBytes, deltaObjects);
  const { rows } = await txn.query(q.sql, q.values);
  const row = rows[0];
  if (!row) throw new Error("storage_quota singleton row missing or nonneg guard refused");
  return {
    totalBytes: toBigInt(row["totalBytes"]),
    objectCount: toBigInt(row["objectCount"]),
  };
}

export async function decrementQuota(
  txn: StorageTxn,
  deltaBytes: bigint,
  deltaObjects: bigint,
): Promise<StorageQuotaSnapshot | null> {
  const q = queriesOf(txn).decrementQuota(deltaBytes, deltaObjects);
  const { rows } = await txn.query(q.sql, q.values);
  const row = rows[0];
  if (!row) return null; // would go negative — refused
  return {
    totalBytes: toBigInt(row["totalBytes"]),
    objectCount: toBigInt(row["objectCount"]),
  };
}

/** Lock + read per-principal pending counter (0 when no row). */
export async function selectPendingForUpdate(
  txn: StorageTxn,
  principal: string | null,
): Promise<StoragePendingRow> {
  // Ensure row exists first so FOR UPDATE locks something.
  const ensure = queriesOf(txn).ensurePendingRow(principal);
  await txn.query(ensure.sql, ensure.values);
  const q = queriesOf(txn).selectPendingForUpdate(principal);
  const { rows } = await txn.query(q.sql, q.values);
  const row = rows[0];
  if (!row) return { principal, pendingBytes: 0n };
  return {
    principal: row["principal"] === "" ? null : String(row["principal"]),
    pendingBytes: toBigInt(row["pendingBytes"]),
  };
}

/**
 * Atomic capped pending bump. Seeds the row, then conditionally
 * increments only when `pendingBytes + delta <= cap`. Returns `{ ok: false }`
 * when the increment would exceed the cap (no row from UPDATE).
 */
export async function tryBumpPendingBytes(
  txn: StorageTxn,
  principal: string | null,
  deltaBytes: bigint,
  cap: bigint,
): Promise<{ ok: true; row: StoragePendingRow } | { ok: false; reason: "pendingCap" }> {
  const ensure = queriesOf(txn).ensurePendingRow(principal);
  await txn.query(ensure.sql, ensure.values);
  const q = queriesOf(txn).atomicPendingBumpIfUnderCap(principal, deltaBytes, cap);
  const { rows } = await txn.query(q.sql, q.values);
  const row = rows[0];
  if (!row) return { ok: false, reason: "pendingCap" };
  return {
    ok: true,
    row: {
      principal: row["principal"] === "" ? null : String(row["principal"]),
      pendingBytes: toBigInt(row["pendingBytes"]),
    },
  };
}

/** Release pendingBytes on attach or pending-TTL sweep. Null if would go negative. */
export async function releasePendingBytes(
  txn: StorageTxn,
  principal: string | null,
  deltaBytes: bigint,
): Promise<StoragePendingRow | null> {
  const q = queriesOf(txn).releasePending(principal, deltaBytes);
  const { rows } = await txn.query(q.sql, q.values);
  const row = rows[0];
  if (!row) return null;
  return {
    principal: row["principal"] === "" ? null : String(row["principal"]),
    pendingBytes: toBigInt(row["pendingBytes"]),
  };
}

/**
 * Lock all principal-keyed pending rows in canonical bytewise order.
 * Cross-principal transfers MUST call this before release+bump so concurrent
 * A→B and B→A transactions cannot acquire the same row locks in opposite order.
 */
export async function lockPendingPrincipalsSorted(
  txn: StorageTxn,
  principals: readonly (string | null)[],
): Promise<readonly (string | null)[]> {
  const ordered = [...new Set(principals)].sort((a, b) =>
    (a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0,
  );
  for (const principal of ordered) {
    const ensure = queriesOf(txn).ensurePendingRow(principal);
    await txn.query(ensure.sql, ensure.values);
    const lock = queriesOf(txn).selectPendingForUpdate(principal);
    await txn.query(lock.sql, lock.values);
  }
  return ordered;
}

/**
 * Burn a one-time grant jti. Returns false if already burned (replay).
 * Caller must refuse upload when `burned === false`.
 * `burnedAt` omit/null → SQL `now()` (no ambient JS clock).
 */
export async function burnJti(
  txn: StorageTxn,
  jti: string,
  burnedAt?: Date | string | null,
): Promise<{ burned: boolean }> {
  const q = queriesOf(txn).burnJti(jti, toIsoOrNull(burnedAt));
  const { rows } = await txn.query(q.sql, q.values);
  return { burned: rows.length > 0 };
}

/**
 * Pure (offline) quota gate — no DB. Used by upload lane after
 * `selectQuotaForUpdate`. Returns null when allowed, or a reason code.
 */
export function checkQuotaAllows(
  current: StorageQuotaSnapshot,
  addBytes: bigint,
  addObjects: bigint,
  caps: { maxBytes: bigint; maxObjects: bigint },
): "ok" | "totalBytes" | "objectCount" {
  if (current.totalBytes + addBytes > caps.maxBytes) return "totalBytes";
  if (current.objectCount + addObjects > caps.maxObjects) return "objectCount";
  return "ok";
}

// ── Serve-side ──────────────────────────────────────────────────────────────

/**
 * Acquire a per-content-hash Postgres advisory transaction lock.
 * Held until the enclosing txn commits or rolls back — serializes concurrent
 * upload (put + ledger insert) and lifecycle delete for the same hash so a
 * deduping put cannot re-reference bytes that a sweeper is deleting (the
 * committed-object data-loss race).
 */
export async function acquireHashLock(txn: StorageTxn, hash: ContentHash): Promise<void> {
  const h = assertContentHash(hash);
  await txn.query(ledgerStatementsOf(txn).advisoryHashLock, [h]);
}

/**
 * Acquire several hash locks in canonical bytewise hash order. Every future
 * multi-blob attach/detach or transfer must use this helper rather than loop in
 * caller order, otherwise two transactions can deadlock on opposite orders.
 */
export async function acquireHashLocksSorted(
  txn: StorageTxn,
  hashes: readonly ContentHash[],
): Promise<readonly ContentHash[]> {
  const ordered = [...new Set(hashes.map(assertContentHash))].sort();
  for (const hash of ordered) await acquireHashLock(txn, hash);
  return ordered;
}

/**
 * The callback-visible query facade over one port session or claimed executor.
 * The port owns the boundary: it refuses transaction-control SQL and returns frozen rows.
 */
function storageTxnOver(
  executor: {
    execute(statement: DatabaseReadStatement): Promise<{ readonly rows: readonly unknown[] }>;
  },
  database: DatabasePort,
): StorageTxn {
  return Object.freeze({
    ...(database.provider === "sqlite" ? { statements: SQLITE_STORAGE_STATEMENTS } : {}),
    async query(
      text: string,
      values?: readonly unknown[],
    ): Promise<{ rows: Array<Record<string, unknown>> }> {
      const result = await executor.execute({
        sql: text,
        params: (values ?? []) as readonly DatabaseParameter[],
        result: "rows",
      });
      return { rows: result.rows as Array<Record<string, unknown>> };
    },
  });
}

/** A read client whose every query is one `readStatement`. It holds nothing between reads. */
export function storageStatementReadClient(database: DatabasePort): StorageTxn {
  return storageTxnOver({ execute: (statement) => database.readStatement(statement) }, database);
}

export type StorageSavepointMutation<T> = {
  /** Runs after the hash lock but before the internal savepoint (upload burns JTI here). */
  readonly beforeSavepoint: (
    txn: StorageTxn,
    capability: StorageMutationCapability,
  ) => Promise<void>;
  /**
   * Risky ledger/provider work behind the port's rollback boundary. On a throw,
   * the boundary undoes it and the `beforeSavepoint` work still commits.
   */
  readonly mutate: (txn: StorageTxn, capability: StorageMutationCapability) => Promise<T>;
};

type MutationOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

/**
 * Package-owned transaction boundary and the sole mutation-capability mint.
 * Callbacks receive only a facade over one port transaction.
 */
export class StorageTransactionCoordinator {
  readonly #database: DatabasePort;

  constructor(database: DatabasePort) {
    this.#database = database;
  }

  run<T>(fn: (txn: StorageTxn) => Promise<T>): Promise<T> {
    return this.#database.transaction((session) => fn(storageTxnOver(session, this.#database)));
  }

  withHashMutationLock<T>(
    hash: ContentHash,
    fn: (txn: StorageTxn, capability: StorageMutationCapability) => Promise<T>,
  ): Promise<T> {
    return this.withHashMutationLocks([hash], fn);
  }

  async withHashMutationLocks<T>(
    hashes: readonly ContentHash[],
    fn: (txn: StorageTxn, capability: StorageMutationCapability) => Promise<T>,
  ): Promise<T> {
    const outcome = await this.#runMutation(hashes, async (txn, capability) => ({
      ok: true,
      value: await fn(txn, capability),
    }));
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  async withHashMutationSavepoint<T>(
    hash: ContentHash,
    work: StorageSavepointMutation<T>,
  ): Promise<T> {
    const outcome = await this.#runMutation([hash], async (txn, capability, executor) => {
      await work.beforeSavepoint(txn, capability);
      try {
        const value = await executor.rollbackBoundary(() => work.mutate(txn, capability));
        return { ok: true, value };
      } catch (error) {
        // The outcome commits, keeping `beforeSavepoint`'s work. A failed boundary control
        // statement instead left a terminal failure on the session, and the port rolls back.
        return { ok: false, error };
      }
    });
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  #runMutation<T>(
    hashes: readonly ContentHash[],
    fn: (
      txn: StorageTxn,
      capability: StorageMutationCapability,
      executor: ApplicationAssemblyDatabaseExecutor,
    ) => Promise<MutationOutcome<T>>,
  ): Promise<MutationOutcome<T>> {
    return this.#database.transaction(async (session) => {
      // A claim after the first statement refuses with `touched-session`.
      const executor = claimApplicationAssemblyDatabaseSession(session);
      const txn = storageTxnOver(executor, this.#database);
      const { ordered, epoch } = await acquireCapabilityProof(txn, hashes);
      const capability = mintStorageMutationCapability(txn, ordered, epoch);
      let outcome!: MutationOutcome<T>;
      let callbackError: unknown;
      let callbackFailed = false;
      try {
        outcome = await fn(txn, capability, executor);
      } catch (error) {
        callbackFailed = true;
        callbackError = error;
      } finally {
        try {
          await sealAndDrainStorageMutationCapability(capability);
        } catch (drainError) {
          // A failed `mutate` leaves its rejected calls here, and the rollback boundary has undone
          // them. `{ok:false}` must still commit, or the `jti` burn is lost.
          if (!callbackFailed && outcome.ok) {
            callbackFailed = true;
            callbackError = drainError;
          }
        } finally {
          // Revocation always precedes the transaction boundary.
          revokeStorageMutationCapability(capability);
        }
      }
      if (callbackFailed) throw callbackError;
      return outcome;
    });
  }
}

async function acquireCapabilityProof(
  txn: StorageTxn,
  hashes: readonly ContentHash[],
): Promise<{ readonly ordered: readonly ContentHash[]; readonly epoch: StorageTransactionEpoch }> {
  const ordered = [...new Set(hashes.map(assertContentHash))].sort();
  let epoch: StorageTransactionEpoch | undefined;
  for (const hash of ordered) {
    const { rows } = await txn.query(ledgerStatementsOf(txn).advisoryHashLockProof, [hash]);
    const current = storageLockProofFromRow(rows[0], txn.statements?.lockHeld);
    if (
      epoch !== undefined &&
      (current.backendPid !== epoch.backendPid || current.transactionId !== epoch.transactionId)
    ) {
      throw new Error("storage advisory lock proof crossed a transaction epoch");
    }
    epoch = current;
  }
  if (epoch === undefined) {
    throw new Error("storage advisory lock proof requires at least one content hash");
  }
  return { ordered, epoch };
}

/** True when a `storage_object` row exists for `hash` (any state). */
export async function ledgerHasObject(txn: StorageTxn, hash: ContentHash): Promise<boolean> {
  return (await selectObjectByHash(txn, hash)) !== null;
}

/** Read object by hash (membrane/visibility fields for the serve lane). */
export async function selectObjectByHash(
  client: StorageTxn,
  hash: ContentHash,
): Promise<StorageObjectRow | null> {
  const h = assertContentHash(hash);
  const { rows } = await client.query(ledgerStatementsOf(client).selectObjectByHash, [h]);
  const row = rows[0];
  if (!row) return null;
  return mapObjectRow(row);
}

export async function selectRefsByHash(
  client: StorageTxn,
  hash: ContentHash,
): Promise<readonly StorageRefRow[]> {
  const h = assertContentHash(hash);
  const { rows } = await client.query(ledgerStatementsOf(client).selectRefsByHash, [h]);
  return rows.map((r) => ({
    entity: String(r["entity"]),
    rowId: String(r["rowId"]),
    field: String(r["field"]),
    hash: assertContentHash(String(r["hash"])),
  }));
}

/** Authoritative blob refs currently held by one declared entity row. */
export async function selectRefsForRow(
  client: StorageTxn,
  entity: string,
  rowId: string,
): Promise<readonly StorageRefRow[]> {
  const q = queriesOf(client).selectRefsForRow(entity, rowId);
  const { rows } = await client.query(q.sql, q.values);
  return rows.map((r) => ({
    entity: String(r["entity"]),
    rowId: String(r["rowId"]),
    field: String(r["field"]),
    hash: assertContentHash(String(r["hash"])),
  }));
}

// ── Lifecycle-side ──────────────────────────────────────────────────────────

export async function insertRef(
  txn: StorageTxn,
  ref: StorageRefRow,
): Promise<{ inserted: boolean }> {
  await acquireHashLock(txn, ref.hash);
  const q = queriesOf(txn).insertRef(ref);
  const { rows } = await txn.query(q.sql, q.values);
  if (rows.length === 0 && !(await ledgerHasObject(txn, ref.hash))) {
    throw new StorageObjectMissingError(ref.hash);
  }
  return { inserted: rows.length > 0 };
}

export async function deleteRef(
  txn: StorageTxn,
  ref: StorageRefRow,
): Promise<{ deleted: boolean }> {
  await acquireHashLock(txn, ref.hash);
  // Narrow, transaction-local detach authority. This marker cannot authorize
  // storage_object/storage_bytes deletion; those retain lifecycle-only guards.
  const auth = queriesOf(txn).setRefDetachGuc();
  await txn.query(auth.sql, auth.values);
  try {
    const q = queriesOf(txn).deleteRef(ref);
    const { rows } = await txn.query(q.sql, q.values);
    return { deleted: rows.length > 0 };
  } finally {
    // Transaction-local does not mean operation-local: reset immediately so a
    // later unrelated storage_ref delete in this same txn remains guarded.
    const reset = queriesOf(txn).resetRefDetachGuc();
    await txn.query(reset.sql, reset.values);
  }
}

/**
 * Detach every ref owned by a removed declared field. The caller owns the
 * transaction and must acquire the returned hashes in canonical order before
 * checking which objects became orphaned.
 */
export async function detachRefsForRemovedField(
  txn: StorageTxn,
  entity: string,
  field: string,
): Promise<readonly ContentHash[]> {
  const auth = queriesOf(txn).setRefDetachGuc();
  await txn.query(auth.sql, auth.values);
  try {
    const q = queriesOf(txn).detachRefsForRemovedField(entity, field);
    const { rows } = await txn.query(q.sql, q.values);
    return [...new Set(rows.map((row) => assertContentHash(String(row["hash"]))))];
  } finally {
    const reset = queriesOf(txn).resetRefDetachGuc();
    await txn.query(reset.sql, reset.values);
  }
}

/**
 * Detach removed-field refs, then lock their distinct hashes canonically before
 * deciding which now-unreferenced attached objects become orphaned. The caller
 * owns the transaction and must exclude app-table writers before this snapshot.
 */
export async function detachAndOrphanRemovedFieldRefs(
  txn: StorageTxn,
  entity: string,
  fields: readonly string[],
): Promise<void> {
  const detached: ContentHash[] = [];
  for (const field of new Set(fields)) {
    detached.push(...(await detachRefsForRemovedField(txn, entity, field)));
  }
  const ordered = await acquireHashLocksSorted(txn, detached);
  for (const hash of ordered) {
    if ((await countRefs(txn, hash)) === 0n) {
      await transitionAttachedToOrphaned(txn, hash);
    }
  }
}

/** Refcount as bigint (PG int8 / count(*)::bigint). */
export async function countRefs(txn: StorageTxn, hash: ContentHash): Promise<bigint> {
  const q = queriesOf(txn).countRefs(hash);
  const { rows } = await txn.query(q.sql, q.values);
  return toBigInt(rows[0]?.["n"] ?? "0");
}

/**
 * First attach: pending → attached (+ insert ref is caller's job).
 *
 * Invariant: ref insertion, this transition, and the guarded pending
 * counter release MUST share one transaction. Each helper acquires the same
 * hash xact lock (re-entrant within that txn), and this UPDATE atomically
 * requires at least one ref so later wiring cannot re-open check-then-act.
 */
export async function transitionPendingToAttached(
  txn: StorageTxn,
  hash: ContentHash,
): Promise<boolean> {
  await acquireHashLock(txn, hash);
  const q = queriesOf(txn).transitionPendingToAttached(hash);
  const { rows } = await txn.query(q.sql, q.values);
  return rows.length > 0;
}

/**
 * Last ref drop: attached → orphaned with orphanedAt.
 * `orphanedAt` omit/null → SQL `now()` (no ambient JS clock).
 */
export async function transitionAttachedToOrphaned(
  txn: StorageTxn,
  hash: ContentHash,
  orphanedAt?: Date | string | null,
): Promise<boolean> {
  await acquireHashLock(txn, hash);
  const q = queriesOf(txn).transitionAttachedToOrphaned(hash, toIsoOrNull(orphanedAt));
  const { rows } = await txn.query(q.sql, q.values);
  return rows.length > 0;
}

/**
 * Re-attach of an orphaned object. The caller must insert the ref in this same
 * transaction; the guarded UPDATE requires that ref and the hash lock
 * serializes the pair against upload and lifecycle delete.
 */
export async function transitionOrphanedToAttached(
  txn: StorageTxn,
  hash: ContentHash,
): Promise<boolean> {
  const h = assertContentHash(hash);
  await acquireHashLock(txn, h);
  const { rows } = await txn.query(ledgerStatementsOf(txn).transitionOrphanedToAttached, [h]);
  return rows.length > 0;
}

/** Pending objects with createdAt at or before cutoff (inclusive). */
export async function selectPendingPastTtl(
  client: StorageTxn,
  cutoff: Date | string,
): Promise<readonly StorageObjectRow[]> {
  const q = queriesOf(client).selectPendingPastTtl(canonicalInstant(cutoff));
  const { rows } = await client.query(q.sql, q.values);
  return rows.map(mapObjectRow);
}

/** Orphaned objects with orphanedAt at or before cutoff (inclusive). */
export async function selectOrphansPastGrace(
  client: StorageTxn,
  cutoff: Date | string,
): Promise<readonly StorageObjectRow[]> {
  const q = queriesOf(client).selectOrphansPastGrace(canonicalInstant(cutoff));
  const { rows } = await client.query(q.sql, q.values);
  return rows.map(mapObjectRow);
}

/**
 * Set the lifecycle GUC on the current transaction (local-only via set_config
 * third arg `true`). Must precede guarded deletes inside the same txn.
 */
export async function setLifecycleGuc(txn: StorageTxn): Promise<void> {
  const q = queriesOf(txn).setLifecycleGuc();
  await txn.query(q.sql, q.values);
}

/**
 * Pure eligibility helpers for offline fixture evaluation (sweeper).
 * Inclusive: elapsed >= TTL/grace ⇒ eligible (aligned with SQL `<= cutoff`).
 */
export function isPendingPastTtl(
  createdAt: string,
  now: string,
  ttlHours: number = PENDING_TTL_HOURS,
): boolean {
  const created = Date.parse(createdAt);
  const n = Date.parse(now);
  return n - created >= ttlHours * 3600_000;
}

export function isOrphanPastGrace(
  orphanedAt: string | null,
  now: string,
  graceDays: number = ORPHAN_GRACE_DAYS,
): boolean {
  if (orphanedAt == null) return false;
  const o = Date.parse(orphanedAt);
  const n = Date.parse(now);
  return n - o >= graceDays * 86_400_000;
}

/**
 * Cutoff ISO for sweeper selects: `now - TTL` so SQL `createdAt <= cutoff`
 * matches pure `elapsed >= TTL` including equality at the boundary.
 */
export function pendingTtlCutoffIso(nowIso: string, ttlHours: number = PENDING_TTL_HOURS): string {
  const n = Date.parse(nowIso);
  return new Date(n - ttlHours * 3600_000).toISOString();
}

export function orphanGraceCutoffIso(
  nowIso: string,
  graceDays: number = ORPHAN_GRACE_DAYS,
): string {
  const n = Date.parse(nowIso);
  return new Date(n - graceDays * 86_400_000).toISOString();
}

/**
 * MANDATORY, discriminated object context for {@link lifecycleDeletePlan}.
 * Making it required (and forcing `uploaderPrincipal` when `state === 'pending'`
 * at the type level) means a pending delete can never silently omit the pending-cap
 * `pendingBytes` release — the pending-TTL sweep cannot lock out the uploader.
 */
export type LifecycleDeleteObject =
  | { readonly state: "orphaned"; readonly cutoffIso: string }
  | {
      readonly state: "pending";
      readonly uploaderPrincipal: string | null;
      readonly cutoffIso: string;
    };

/**
 * Build the ordered SQL steps for a complete lifecycle delete of one hash:
 * GUC + guarded object + refs + bytes + quota decrement, and when the object is
 * `pending`, release `storage_pending.pendingBytes` for the uploader.
 * The `object` context is REQUIRED and discriminated, so a pending delete always
 * carries the uploader and its release step. Offline-assertable; the sweeper
 * executes them in a txn.
 *
 * Obligation: if a guarded decrement (`decrementQuota` / `releasePending`)
 * returns no row (would go negative), treat as **transaction-FATAL** and abort —
 * never commit a partial leak.
 */
export function lifecycleDeletePlan(
  hash: ContentHash,
  sizeBytes: bigint,
  object: LifecycleDeleteObject,
  objectCountDelta: bigint = 1n,
  queries: typeof LedgerQueries = LedgerQueries,
): readonly SqlQuery[] {
  const h = assertContentHash(hash);
  assertNonNegDelta(sizeBytes, "sizeBytes");
  assertNonNegDelta(objectCountDelta, "objectCountDelta");
  const steps: SqlQuery[] = [
    queries.setLifecycleGuc(),
    // Load-bearing gate: executor MUST stop with `skipped` when empty.
    queries.deleteLifecycleObject(h, { ...object, cutoffIso: canonicalInstant(object.cutoffIso) }),
    queries.deleteRefsForHash(h),
    queries.deleteBytes(h),
    // Guarded: empty result ⇒ would go negative → executor MUST abort the txn.
    queries.decrementQuota(sizeBytes, objectCountDelta),
  ];
  if (object.state === "pending") {
    // The type guarantees uploaderPrincipal is present; guard the empty string.
    const principal = object.uploaderPrincipal;
    if (principal !== null && principal.trim() === "") {
      throw new Error(
        "lifecycleDeletePlan: uploaderPrincipal must be non-empty when state is 'pending'",
      );
    }
    // Guarded release: empty result ⇒ executor MUST abort the txn.
    steps.push(queries.releasePending(principal, sizeBytes));
  }
  return steps;
}
