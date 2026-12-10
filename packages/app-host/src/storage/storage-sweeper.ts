/**
 * Storage lifecycle sweeper — host machinery outside WAL/replay.
 * Per tick: pending-past-TTL and orphaned-past-grace objects, each deleted
 * (ledger row, refs, bytes, counters) in one lifecycle-GUC txn.
 * Overlap-guarded. Injected clock + package-owned coordinator.
 */

import {
  KST_STORAGE_PROVIDER_INCONSISTENT,
  KST_STORAGE_SWEEPER_FAILED,
  type StorageRepair,
} from "./diagnostics.js";
import type { ContentHash } from "./hash.js";
import {
  ledgerStatementsOf,
  lifecycleDeletePlan,
  orphanGraceCutoffIso,
  pendingTtlCutoffIso,
  selectObjectByHash,
  selectOrphansPastGrace,
  selectPendingPastTtl,
  queriesOf,
  StorageTransactionCoordinator,
  type StorageObjectRow,
} from "./ledger.js";
import type { StorageProvider, StorageTxn } from "./provider.js";

// ── Public types ────────────────────────────────────────────────────────────

/**
 * Coded sweeper diagnostic (KST_STORAGE_PROVIDER_INCONSISTENT / KST_STORAGE_SWEEPER_FAILED). Fixed public messages;
 * structured repair params only — never raw SQL / provider / path text.
 */
export type StorageSweepDiagnostic = {
  readonly code: typeof KST_STORAGE_PROVIDER_INCONSISTENT | typeof KST_STORAGE_SWEEPER_FAILED;
  readonly fault: "system";
  readonly message: string;
  readonly repair: StorageRepair;
  readonly hash?: ContentHash;
};

export type SweepObjectOutcome =
  | { readonly status: "deleted"; readonly hash: ContentHash }
  | { readonly status: "skipped"; readonly hash: ContentHash; readonly reason: string }
  | { readonly status: "fault"; readonly hash: ContentHash; readonly code: string };

export type SweepTickResult = {
  readonly deleted: number;
  readonly skipped: number;
  readonly faults: number;
  readonly outcomes: readonly SweepObjectOutcome[];
};

export type StorageSweeperOptions = {
  /** Package-owned transaction boundary; injected with a database port. */
  readonly coordinator: StorageTransactionCoordinator;
  /** Injected wall clock as ISO-8601 (composition root supplies Date). */
  readonly nowIso: () => string;
  /** Pending TTL in milliseconds (from STORAGE_PENDING_TTL_MS). */
  readonly pendingTtlMs: number;
  /** Orphan grace in milliseconds (from STORAGE_ORPHAN_GRACE_MS). */
  readonly orphanGraceMs: number;
  /** Interval between ticks; `start()` no-ops when <= 0. */
  readonly tickMs: number;
  /**
   * Byte-plane provider for the consistency check (head) before a delete.
   * Optional in pure unit tests that only exercise the overlap guard.
   */
  readonly provider?: StorageProvider;
  readonly onDiagnostic?: (d: StorageSweepDiagnostic) => void;
};

// ── Fixed public diagnostic messages (no raw error / path interpolation) ─

const MSG_PROVIDER_MISSING_BYTES = "storage provider missing bytes for ledger object";
const MSG_GUARDED_DECREMENT_EMPTY =
  "lifecycle guarded decrement returned empty (would go negative)";
const MSG_CANDIDATE_SELECT_FAILED = "sweeper candidate select failed";
const MSG_OBJECT_TXN_FAILED = "sweeper object lifecycle transaction failed";
const MSG_INVALID_SWEEP_DURATION =
  "invalid sweep duration configuration; sweep refused (no deletion)";

function systemDiag(
  code: typeof KST_STORAGE_PROVIDER_INCONSISTENT | typeof KST_STORAGE_SWEEPER_FAILED,
  message: string,
  opts: { hash?: ContentHash; reason?: string } = {},
): StorageSweepDiagnostic {
  const params: Record<string, string> = {};
  if (opts.hash !== undefined) params["hash"] = opts.hash;
  if (opts.reason !== undefined) params["reason"] = opts.reason;
  return {
    code,
    fault: "system",
    message,
    repair:
      Object.keys(params).length > 0
        ? { id: "report-system-fault", params }
        : { id: "report-system-fault" },
    ...(opts.hash !== undefined ? { hash: opts.hash } : {}),
  };
}

// ── Duration validation (NaN/negative must not delete) ──────────────────────

/** Finite non-negative safe integer — used for every sweep duration knob. */
function isSafeNonNegDurationMs(ms: number): boolean {
  return Number.isSafeInteger(ms) && ms >= 0;
}

// ── Cutoff unit conversion ──────────────────────────────────────────────────

/** Convert ms → "hours" float for the pure cutoff helpers (exact at ms boundary). */
function msToHours(ms: number): number {
  return ms / 3_600_000;
}

function msToDays(ms: number): number {
  return ms / 86_400_000;
}

// ── SQL step classification (empty RETURNING ⇒ txn-FATAL) ───────────────────

function isGuardedDecrementSql(txn: StorageTxn, sql: string): boolean {
  const statements = ledgerStatementsOf(txn);
  return sql === statements.decrementQuota || sql === statements.releasePending;
}

function isGuardedLifecycleDeleteSql(txn: StorageTxn, sql: string): boolean {
  const statements = ledgerStatementsOf(txn);
  return (
    sql === statements.deletePendingObjectPastTtl ||
    sql === statements.deleteOrphanedObjectPastGrace
  );
}

// ── Per-object lifecycle delete (one txn body) ──────────────────────────────

/**
 * Execute a complete lifecycle delete for one already-selected eligible object
 * inside an open txn. Acquires the per-hash xact lock BEFORE re-reading, then
 * re-asserts state + the exact discovery cutoff in DELETE ... RETURNING.
 * Empty guarded DELETE means the lease/state changed and the sweep skips with
 * no dependent mutation. Provider head miss → KST_STORAGE_PROVIDER_INCONSISTENT + throw (abort txn).
 * Guarded decrement empty RETURNING → KST_STORAGE_SWEEPER_FAILED + throw.
 * `deleteBytes` SQL in the plan removes the bytea row in the same txn.
 */
export async function executeLifecycleDelete(
  coordinator: StorageTransactionCoordinator,
  candidate: StorageObjectRow,
  opts: {
    /** Exact cutoff used to discover this candidate; re-asserted in DELETE. */
    readonly cutoffIso: string;
    readonly provider?: StorageProvider;
    readonly onDiagnostic?: (d: StorageSweepDiagnostic) => void;
  },
): Promise<"deleted" | "skipped"> {
  return coordinator.withHashMutationLock(candidate.hash, (txn) =>
    executeLifecycleDeleteTxn(txn, candidate, opts),
  );
}

/** @internal Transaction body retained for focused ledger-plan tests. */
export async function executeLifecycleDeleteTxn(
  txn: StorageTxn,
  candidate: StorageObjectRow,
  opts: {
    readonly cutoffIso: string;
    readonly provider?: StorageProvider;
    readonly onDiagnostic?: (d: StorageSweepDiagnostic) => void;
  },
): Promise<"deleted" | "skipped"> {
  const current = await selectObjectByHash(txn, candidate.hash);
  if (current === null) {
    return "skipped";
  }
  if (current.state !== candidate.state) {
    return "skipped";
  }
  // Pending-TTL only deletes pending; orphan-grace only deletes orphaned.
  if (current.state !== "pending" && current.state !== "orphaned") {
    return "skipped";
  }

  // Provider consistency: do not drop the ledger row when bytes are gone.
  if (opts.provider !== undefined) {
    const head = await opts.provider.head(current.hash, txn);
    if (head === null) {
      const diag = systemDiag(KST_STORAGE_PROVIDER_INCONSISTENT, MSG_PROVIDER_MISSING_BYTES, {
        hash: current.hash,
        reason: "provider-inconsistency",
      });
      opts.onDiagnostic?.(diag);
      throw new Error(`KST_STORAGE_PROVIDER_INCONSISTENT: ${diag.message}`);
    }
  }

  const objectCtx =
    current.state === "pending"
      ? {
          state: "pending" as const,
          uploaderPrincipal: current.uploaderPrincipal,
          cutoffIso: opts.cutoffIso,
        }
      : { state: current.state, cutoffIso: opts.cutoffIso };

  const plan = lifecycleDeletePlan(current.hash, current.sizeBytes, objectCtx, 1n, queriesOf(txn));

  for (const step of plan) {
    const { rows } = await txn.query(step.sql, step.values as unknown[]);
    if (isGuardedLifecycleDeleteSql(txn, step.sql) && rows.length === 0) {
      // Eligibility was renewed or state changed after discovery. Because the
      // guarded object DELETE is before refs/bytes/counters, nothing else ran.
      return "skipped";
    }
    if (isGuardedDecrementSql(txn, step.sql) && rows.length === 0) {
      const diag = systemDiag(KST_STORAGE_SWEEPER_FAILED, MSG_GUARDED_DECREMENT_EMPTY, {
        hash: current.hash,
        reason: "sweeper-fault",
      });
      opts.onDiagnostic?.(diag);
      throw new Error(`KST_STORAGE_SWEEPER_FAILED: ${diag.message}`);
    }
  }

  return "deleted";
}

// ── StorageSweeper ──────────────────────────────────────────────────────────

/**
 * Interval loop + one-tick runner. Host machinery: never on the record tape or mutator path.
 */
export class StorageSweeper {
  readonly #opts: StorageSweeperOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Shared overlap guard for public {@link tick} and interval {@link #fire}. */
  #inFlight: Promise<SweepTickResult> | undefined;

  constructor(opts: StorageSweeperOptions) {
    this.#opts = opts;
  }

  /** Begin the interval loop. Idempotent. No-op when tickMs <= 0. */
  start(): void {
    if (this.#timer !== undefined) return;
    if (this.#opts.tickMs <= 0) return;
    this.#timer = setInterval(() => this.#fire(), this.#opts.tickMs);
  }

  /**
   * One sweep tick — **overlap-guarded**. Concurrent callers join the in-flight
   * promise (or the second is a no-op join); only one body runs at a time.
   */
  async tick(): Promise<SweepTickResult> {
    if (this.#inFlight !== undefined) {
      return this.#inFlight;
    }
    const run = this.#tickBody().finally(() => {
      this.#inFlight = undefined;
    });
    this.#inFlight = run;
    return run;
  }

  /** Unguarded body — only called after acquiring {@link #inFlight}. */
  async #tickBody(): Promise<SweepTickResult> {
    const opts = this.#opts;

    // Refuse the sweep before any listing/deletion when a duration is bad
    // (NaN makes grace comparisons false → immediate delete-eligibility).
    if (
      !isSafeNonNegDurationMs(opts.pendingTtlMs) ||
      !isSafeNonNegDurationMs(opts.orphanGraceMs) ||
      !isSafeNonNegDurationMs(opts.tickMs)
    ) {
      opts.onDiagnostic?.(
        systemDiag(KST_STORAGE_SWEEPER_FAILED, MSG_INVALID_SWEEP_DURATION, {
          reason: "sweeper-fault",
        }),
      );
      return { deleted: 0, skipped: 0, faults: 1, outcomes: [] };
    }

    const now = opts.nowIso();
    const pendingCutoff = pendingTtlCutoffIso(now, msToHours(opts.pendingTtlMs));
    const orphanCutoff = orphanGraceCutoffIso(now, msToDays(opts.orphanGraceMs));

    const outcomes: SweepObjectOutcome[] = [];
    let deleted = 0;
    let skipped = 0;
    let faults = 0;

    // Discover candidates on a short read txn (or the same runner without
    // holding locks across all deletes).
    let candidates: Array<{
      readonly object: StorageObjectRow;
      readonly cutoffIso: string;
    }> = [];
    try {
      candidates = await opts.coordinator.run(async (txn) => {
        const pending = await selectPendingPastTtl(txn, pendingCutoff);
        const orphans = await selectOrphansPastGrace(txn, orphanCutoff);
        return [
          ...pending.map((object) => ({ object, cutoffIso: pendingCutoff })),
          ...orphans.map((object) => ({ object, cutoffIso: orphanCutoff })),
        ];
      });
    } catch {
      opts.onDiagnostic?.(
        systemDiag(KST_STORAGE_SWEEPER_FAILED, MSG_CANDIDATE_SELECT_FAILED, {
          reason: "sweeper-fault",
        }),
      );
      return { deleted: 0, skipped: 0, faults: 1, outcomes: [] };
    }

    for (const { object: candidate, cutoffIso } of candidates) {
      try {
        const status = await executeLifecycleDelete(opts.coordinator, candidate, {
          cutoffIso,
          provider: opts.provider,
          onDiagnostic: opts.onDiagnostic,
        });
        if (status === "deleted") {
          deleted += 1;
          outcomes.push({ status: "deleted", hash: candidate.hash });
        } else {
          skipped += 1;
          outcomes.push({
            status: "skipped",
            hash: candidate.hash,
            reason: "state-changed",
          });
        }
      } catch (err) {
        faults += 1;
        const msg = err instanceof Error ? err.message : "";
        const code = msg.startsWith("KST_STORAGE_PROVIDER_INCONSISTENT")
          ? KST_STORAGE_PROVIDER_INCONSISTENT
          : KST_STORAGE_SWEEPER_FAILED;
        if (
          !msg.startsWith("KST_STORAGE_PROVIDER_INCONSISTENT") &&
          !msg.startsWith("KST_STORAGE_SWEEPER_FAILED")
        ) {
          opts.onDiagnostic?.(
            systemDiag(KST_STORAGE_SWEEPER_FAILED, MSG_OBJECT_TXN_FAILED, {
              hash: candidate.hash,
              reason: "sweeper-fault",
            }),
          );
        }
        outcomes.push({ status: "fault", hash: candidate.hash, code });
        // continue remaining candidates — one object's fault does not stop the tick
      }
    }

    return { deleted, skipped, faults, outcomes };
  }

  /** Clear the interval and await any in-flight tick. */
  async stop(): Promise<void> {
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    if (this.#inFlight !== undefined) await this.#inFlight;
  }

  /** Interval callback: overlap guard via public {@link tick} (join/skip). */
  #fire(): void {
    if (this.#inFlight !== undefined) return;
    void this.tick().catch(() => {
      // Per-object faults are handled inside tick; structural throws swallowed.
    });
  }
}
