/**
 * storage-lifecycle — sweeper txn completeness, sweeper scheduling, race shapes and the
 * blob-storage reason map, over an offline fake transaction. Real-PG trigger refusal lives in
 * storage-lifecycle.live.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { LIFECYCLE_GUC_ALLOW } from "../../src/storage/ddl.js";
import {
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
  STORAGE_DIAGNOSTIC_CODES,
  STORAGE_REASON_CODE,
  isStorageMappedReason,
  storageCodeForReason,
  storageFaultForCode,
  storageRefusalFields,
  type StorageMappedReason,
} from "../../src/storage/diagnostics.js";
import {
  acquireHashLock,
  LEDGER_SQL,
  ORPHAN_GRACE_DAYS,
  PENDING_TTL_HOURS,
  lifecycleDeletePlan,
  orphanGraceCutoffIso,
  pendingTtlCutoffIso,
  StorageTransactionCoordinator,
  type StorageObjectRow,
  type StorageRefRow,
} from "../../src/storage/ledger.js";
import type { ContentHash } from "../../src/storage/hash.js";
import type {
  StorageMutationCapability,
  StorageProvider,
  StorageTxn,
} from "../../src/storage/provider.js";
import {
  StorageSweeper,
  executeLifecycleDelete,
  executeLifecycleDeleteTxn,
  type StorageSweepDiagnostic,
  type SweepTickResult,
} from "../../src/storage/storage-sweeper.js";

import { storageDatabaseForClient } from "../fixtures/application-database-port.js";
import {
  PRINCIPAL_BOB,
  SNAPSHOT_AFTER_ORPHAN_SWEEP,
  SNAPSHOT_ORPHAN_EXPIRED,
  SNAPSHOT_PENDING_EXPIRED,
  SWEEP_NOW,
} from "./fixtures/ledger-states.js";

function coordinatorForTxn(txn: StorageTxn): StorageTransactionCoordinator {
  return new StorageTransactionCoordinator(storageDatabaseForClient(txn));
}

function coordinatorFromRunTxn(
  runTxn: <T>(fn: (txn: StorageTxn) => Promise<T>) => Promise<T>,
): StorageTransactionCoordinator {
  return {
    run: runTxn,
    withHashMutationLock: <T>(
      hash: ContentHash,
      fn: (txn: StorageTxn, capability: StorageMutationCapability) => Promise<T>,
    ): Promise<T> => runTxn((txn) => coordinatorForTxn(txn).withHashMutationLock(hash, fn)),
  } as unknown as StorageTransactionCoordinator;
}

/** Default fixture TTL/grace in ms (24h / 7d). */
const PENDING_TTL_MS = PENDING_TTL_HOURS * 3_600_000;
const ORPHAN_GRACE_MS = ORPHAN_GRACE_DAYS * 86_400_000;
const PENDING_CUTOFF = pendingTtlCutoffIso(SWEEP_NOW);
const ORPHAN_CUTOFF = orphanGraceCutoffIso(SWEEP_NOW);

function cutoffFor(object: StorageObjectRow): string {
  return object.state === "pending" ? PENDING_CUTOFF : ORPHAN_CUTOFF;
}

async function executeAtFixtureCutoff(
  txn: StorageTxn,
  object: StorageObjectRow,
  opts: Omit<Parameters<typeof executeLifecycleDelete>[2], "cutoffIso"> = {},
): ReturnType<typeof executeLifecycleDelete> {
  await acquireHashLock(txn, object.hash);
  return executeLifecycleDeleteTxn(txn, object, {
    cutoffIso: cutoffFor(object),
    ...opts,
  });
}

// ── Minimal fake txn for offline executeLifecycleDelete ─────────────────────

type FakeRow = Record<string, unknown>;

function objectToRow(o: StorageObjectRow): FakeRow {
  return {
    hash: o.hash,
    sizeBytes: o.sizeBytes.toString(),
    contentType: o.contentType,
    uploaderPrincipal: o.uploaderPrincipal,
    state: o.state,
    createdAt: o.createdAt,
    orphanedAt: o.orphanedAt,
  };
}

/**
 * Mutable in-memory ledger used by both the simple fake and the transactional
 * staging fake. Refs + bytes must be staged/restored too.
 */
type LedgerState = {
  objects: Map<string, StorageObjectRow>;
  quota: { totalBytes: bigint; objectCount: bigint };
  pending: Map<string, bigint>;
  /** Residual refs keyed by hash (stage/restore). */
  refs: Map<string, StorageRefRow[]>;
  /** Content-plane byte presence (stage/restore; offline stand-in). */
  bytes: Set<string>;
};

function cloneLedger(s: LedgerState): LedgerState {
  return {
    objects: new Map(s.objects),
    quota: { ...s.quota },
    pending: new Map(s.pending),
    refs: new Map([...s.refs.entries()].map(([k, v]) => [k, v.map((r) => ({ ...r }))])),
    bytes: new Set(s.bytes),
  };
}

function emptyExtras(): Pick<LedgerState, "refs" | "bytes"> {
  return { refs: new Map(), bytes: new Set() };
}

function makeFakeTxn(opts: {
  objects: Map<string, StorageObjectRow>;
  quota: { totalBytes: bigint; objectCount: bigint };
  pending: Map<string, bigint>;
  /** When true, decrementQuota returns no row (txn-FATAL path). */
  refuseDecrement?: boolean;
  /** When true, releasePending returns no row. */
  refuseRelease?: boolean;
  /** Simulate mid-txn throw after N statements. */
  failAfterSteps?: number;
}): {
  txn: StorageTxn;
  deletedObjects: string[];
  deletedBytes: string[];
  deletedRefs: string[];
  steps: string[];
  quota: { totalBytes: bigint; objectCount: bigint };
  pending: Map<string, bigint>;
  objects: Map<string, StorageObjectRow>;
} {
  const deletedObjects: string[] = [];
  const deletedBytes: string[] = [];
  const deletedRefs: string[] = [];
  const steps: string[] = [];
  let stepCount = 0;
  const quota = { ...opts.quota };
  const pending = new Map(opts.pending);
  const objects = opts.objects;

  const txn: StorageTxn = {
    async query(sql: string, values?: readonly unknown[]) {
      steps.push(sql);
      stepCount += 1;
      if (opts.failAfterSteps !== undefined && stepCount > opts.failAfterSteps) {
        throw new Error("injected partial failure");
      }

      if (sql === LEDGER_SQL.selectObjectByHash) {
        const h = String(values?.[0]);
        const o = objects.get(h);
        return { rows: o ? [objectToRow(o)] : [] };
      }
      if (sql === LEDGER_SQL.setLifecycleGuc) {
        return { rows: [{ set_config: LIFECYCLE_GUC_ALLOW }] };
      }
      if (sql === LEDGER_SQL.deleteRefsForHash) {
        deletedRefs.push(String(values?.[0]));
        return { rows: [] };
      }
      if (
        sql === LEDGER_SQL.deletePendingObjectPastTtl ||
        sql === LEDGER_SQL.deleteOrphanedObjectPastGrace
      ) {
        const h = String(values?.[0]);
        const cutoff = Date.parse(String(values?.[1]));
        const object = objects.get(h);
        const eligible =
          object !== undefined &&
          (sql === LEDGER_SQL.deletePendingObjectPastTtl
            ? object.state === "pending" && Date.parse(object.createdAt) <= cutoff
            : object.state === "orphaned" &&
              object.orphanedAt !== null &&
              Date.parse(object.orphanedAt) <= cutoff);
        if (!eligible) return { rows: [] };
        deletedObjects.push(h);
        objects.delete(h);
        return { rows: [{ hash: h }] };
      }
      if (sql === LEDGER_SQL.deleteBytes) {
        deletedBytes.push(String(values?.[0]));
        return { rows: [] };
      }
      if (sql === LEDGER_SQL.decrementQuota) {
        if (opts.refuseDecrement) return { rows: [] };
        const db = BigInt(String(values?.[1]));
        const dc = BigInt(String(values?.[2]));
        if (quota.totalBytes < db || quota.objectCount < dc) return { rows: [] };
        quota.totalBytes -= db;
        quota.objectCount -= dc;
        return {
          rows: [
            {
              totalBytes: quota.totalBytes.toString(),
              objectCount: quota.objectCount.toString(),
            },
          ],
        };
      }
      if (sql === LEDGER_SQL.releasePending) {
        if (opts.refuseRelease) return { rows: [] };
        const principal = String(values?.[0]);
        const db = BigInt(String(values?.[1]));
        const cur = pending.get(principal) ?? 0n;
        if (cur < db) return { rows: [] };
        const next = cur - db;
        pending.set(principal, next);
        return {
          rows: [{ principal, pendingBytes: next.toString() }],
        };
      }
      return { rows: [] };
    },
  };

  return {
    txn,
    deletedObjects,
    deletedBytes,
    deletedRefs,
    steps,
    quota,
    pending,
    objects,
  };
}

/**
 * Transactional fake that STAGES all mutations (objects/quota/pending/refs/
 * bytes) and RESTORES on throw. Also serializes per-hash advisory locks so
 * race tests exercise the real lock+re-confirm interleaving offline.
 * StorageSweeper.runTxn contract: commit only when the body resolves.
 */
function makeTransactionalRunner(
  initial: LedgerState,
  opts: {
    /** Optional hold gate keyed by hash — resolves when test releases. */
    holdAfterLock?: Map<string, () => Promise<void>>;
  } = {},
): {
  state: LedgerState;
  committed: LedgerState[];
  runTxn: <T>(fn: (txn: StorageTxn) => Promise<T>) => Promise<T>;
  refuseDecrement: boolean;
  refuseRelease: boolean;
  failAfterSteps: number | undefined;
  /** Inject after deleteBytes and before the guarded quota decrement. */
  failAfterDeleteBytes: boolean;
} {
  /** Per-hash lock chains (simulates pg_advisory_xact_lock). */
  const lockTails = new Map<string, Promise<void>>();
  let nextTransactionId = 1101;

  const runner = {
    state: cloneLedger({
      ...initial,
      refs: initial.refs ?? new Map(),
      bytes: initial.bytes ?? new Set(),
    }),
    committed: [] as LedgerState[],
    refuseDecrement: false,
    refuseRelease: false,
    failAfterSteps: undefined as number | undefined,
    failAfterDeleteBytes: false,
    async runTxn<T>(fn: (txn: StorageTxn) => Promise<T>): Promise<T> {
      // Stage on a working copy; restore on rejection.
      let working = cloneLedger(runner.state);
      let stepCount = 0;
      /** Hashes this txn holds (released on commit/rollback). */
      const held = new Set<string>();
      const releaseLocks: Array<() => void> = [];
      const transactionId = String(nextTransactionId++);
      const epochRow = { backendPid: "1001", transactionId };

      const txn: StorageTxn = {
        async query(sql: string, values?: readonly unknown[]) {
          stepCount += 1;
          if (runner.failAfterSteps !== undefined && stepCount > runner.failAfterSteps) {
            throw new Error("injected partial failure");
          }
          if (sql === LEDGER_SQL.advisoryHashLock || sql === LEDGER_SQL.advisoryHashLockProof) {
            const h = String(values?.[0]);
            // PG advisory xact locks are re-entrant in one transaction.
            if (held.has(h)) {
              return {
                rows: [{ pg_advisory_xact_lock: "", lockHeld: true, ...epochRow }],
              };
            }
            const prev = lockTails.get(h) ?? Promise.resolve();
            let release!: () => void;
            const mine = new Promise<void>((r) => {
              release = r;
            });
            // Chain: wait for previous holder, then we own the lock.
            const ready = prev.then(() => {
              held.add(h);
              releaseLocks.push(release);
            });
            // Next waiter chains after we release.
            lockTails.set(
              h,
              prev.then(() => mine),
            );
            await ready;
            // PostgreSQL READ COMMITTED takes a fresh statement snapshot after
            // a blocked advisory lock is granted. Refresh here so this fake can
            // expose stale-snapshot lifecycle races instead of masking them.
            working = cloneLedger(runner.state);
            // Optional test gate: hold after lock acquired (before re-confirm).
            const hold = opts.holdAfterLock?.get(h);
            if (hold !== undefined) await hold();
            return {
              rows: [{ pg_advisory_xact_lock: "", lockHeld: true, ...epochRow }],
            };
          }
          if (sql.includes("txid_current()")) {
            return { rows: [epochRow] };
          }
          if (sql === LEDGER_SQL.selectObjectByHash) {
            const h = String(values?.[0]);
            const o = working.objects.get(h);
            return { rows: o ? [objectToRow(o)] : [] };
          }
          if (sql === LEDGER_SQL.setLifecycleGuc) {
            return { rows: [{ set_config: LIFECYCLE_GUC_ALLOW }] };
          }
          if (sql === LEDGER_SQL.deleteRefsForHash) {
            const h = String(values?.[0]);
            working.refs.delete(h);
            return { rows: [] };
          }
          if (
            sql === LEDGER_SQL.deletePendingObjectPastTtl ||
            sql === LEDGER_SQL.deleteOrphanedObjectPastGrace
          ) {
            const h = String(values?.[0]);
            const cutoff = Date.parse(String(values?.[1]));
            const object = working.objects.get(h);
            const eligible =
              object !== undefined &&
              (sql === LEDGER_SQL.deletePendingObjectPastTtl
                ? object.state === "pending" && Date.parse(object.createdAt) <= cutoff
                : object.state === "orphaned" &&
                  object.orphanedAt !== null &&
                  Date.parse(object.orphanedAt) <= cutoff);
            if (!eligible) return { rows: [] };
            working.objects.delete(h);
            return { rows: [{ hash: h }] };
          }
          if (sql === LEDGER_SQL.deleteBytes) {
            working.bytes.delete(String(values?.[0]));
            return { rows: [] };
          }
          if (sql === LEDGER_SQL.decrementQuota) {
            if (runner.failAfterDeleteBytes) {
              throw new Error("injected failure after deleteBytes");
            }
            if (runner.refuseDecrement) return { rows: [] };
            const db = BigInt(String(values?.[1]));
            const dc = BigInt(String(values?.[2]));
            if (working.quota.totalBytes < db || working.quota.objectCount < dc) {
              return { rows: [] };
            }
            working.quota.totalBytes -= db;
            working.quota.objectCount -= dc;
            return {
              rows: [
                {
                  totalBytes: working.quota.totalBytes.toString(),
                  objectCount: working.quota.objectCount.toString(),
                },
              ],
            };
          }
          if (sql === LEDGER_SQL.releasePending) {
            if (runner.refuseRelease) return { rows: [] };
            const principal = String(values?.[0]);
            const db = BigInt(String(values?.[1]));
            const cur = working.pending.get(principal) ?? 0n;
            if (cur < db) return { rows: [] };
            const next = cur - db;
            working.pending.set(principal, next);
            return {
              rows: [{ principal, pendingBytes: next.toString() }],
            };
          }
          // insertPendingObject shape (upload path for race tests)
          if (sql === LEDGER_SQL.insertObjectPending) {
            const h = String(values?.[0]);
            if (!working.objects.has(h)) {
              working.objects.set(h, {
                hash: h as ContentHash,
                sizeBytes: BigInt(String((values?.[1] as string | number | undefined) ?? 0)),
                contentType: String(
                  (values?.[2] as string | undefined) ?? "application/octet-stream",
                ),
                uploaderPrincipal: String((values?.[3] as string | undefined) ?? "p"),
                state: "pending",
                createdAt: String((values?.[4] as string | undefined) ?? SWEEP_NOW),
                orphanedAt: null,
              });
              return { rows: [{ hash: h }] };
            }
            return { rows: [] };
          }
          if (sql === LEDGER_SQL.reviveObjectPending) {
            const h = String(values?.[0]);
            const object = working.objects.get(h);
            if (
              object === undefined ||
              (object.state !== "pending" && object.state !== "orphaned") ||
              object.sizeBytes !== BigInt(String(values?.[1]))
            ) {
              return { rows: [] };
            }
            const previousState = object.state;
            const previousUploaderPrincipal = object.uploaderPrincipal;
            working.objects.set(h, {
              ...object,
              contentType: String(values?.[2]),
              uploaderPrincipal: String(values?.[3]),
              state: "pending",
              createdAt: String(values?.[4]),
              orphanedAt: null,
            });
            return {
              rows: [{ hash: h, previousState, previousUploaderPrincipal }],
            };
          }
          // Candidate selects — empty by default for unit tests.
          if (sql.includes("storage_object")) {
            return { rows: [] };
          }
          return { rows: [] };
        },
      };
      try {
        const out = await fn(txn);
        // Commit staged state.
        runner.state = working;
        runner.committed.push(cloneLedger(working));
        return out;
      } finally {
        // A throw is a rollback: working is discarded; runner.state stays unchanged (incl. refs/bytes).
        // Release advisory locks (xact end).
        for (const rel of releaseLocks) rel();
      }
    },
  };
  return runner;
}

describe("storage-lifecycle", () => {
  describe("pending TTL", () => {
    it("sweeping an expired pending object releases storage_pending.pendingBytes for the principal", async () => {
      const obj = SNAPSHOT_PENDING_EXPIRED.objects[0]!;
      const fake = makeFakeTxn({
        objects: new Map([[obj.hash, obj]]),
        quota: { ...SNAPSHOT_PENDING_EXPIRED.quota },
        pending: new Map([[PRINCIPAL_BOB, SNAPSHOT_PENDING_EXPIRED.pending[0]!.pendingBytes]]),
      });
      const status = await executeAtFixtureCutoff(fake.txn, obj);
      expect(status).toBe("deleted");
      expect(fake.pending.get(PRINCIPAL_BOB)).toBe(0n);
      expect(fake.quota).toEqual({ totalBytes: 0n, objectCount: 0n });
      // Plan includes releasePending for pending state
      expect(fake.steps.some((s) => s === LEDGER_SQL.releasePending)).toBe(true);
    });
  });

  describe("sweeper txn completeness", () => {
    it("sweeper delete removes storage_object + storage_bytes + quota decrement in one txn (offline fake)", async () => {
      const obj = SNAPSHOT_ORPHAN_EXPIRED.objects[0]!;
      const fake = makeFakeTxn({
        objects: new Map([[obj.hash, obj]]),
        quota: { ...SNAPSHOT_ORPHAN_EXPIRED.quota },
        pending: new Map(),
      });
      const status = await executeAtFixtureCutoff(fake.txn, obj);
      expect(status).toBe("deleted");
      expect(fake.deletedObjects).toEqual([obj.hash]);
      expect(fake.deletedBytes).toEqual([obj.hash]);
      expect(fake.quota).toEqual(SNAPSHOT_AFTER_ORPHAN_SWEEP.quota);
      // Hash lock precedes the authoritative re-read; guarded delete follows
      // the lifecycle GUC and precedes all dependent mutations.
      expect(fake.steps[0]).toBe(LEDGER_SQL.advisoryHashLock);
      expect(fake.steps[1]).toBe(LEDGER_SQL.selectObjectByHash);
      expect(fake.steps).toContain(LEDGER_SQL.setLifecycleGuc);
      expect(
        fake.steps.indexOf(LEDGER_SQL.setLifecycleGuc) <
          fake.steps.indexOf(LEDGER_SQL.deleteOrphanedObjectPastGrace),
      ).toBe(true);
      expect(
        fake.steps.indexOf(LEDGER_SQL.deleteOrphanedObjectPastGrace) <
          fake.steps.indexOf(LEDGER_SQL.deleteBytes),
      ).toBe(true);
    });

    it("sweeper delete removes any residual storage_ref rows for the hash in the same txn (offline fake)", async () => {
      const obj = SNAPSHOT_ORPHAN_EXPIRED.objects[0]!;
      const fake = makeFakeTxn({
        objects: new Map([[obj.hash, obj]]),
        quota: { ...SNAPSHOT_ORPHAN_EXPIRED.quota },
        pending: new Map(),
      });
      await executeAtFixtureCutoff(fake.txn, obj);
      expect(fake.deletedRefs).toEqual([obj.hash]);
      expect(fake.steps).toContain(LEDGER_SQL.deleteRefsForHash);
      // Offline plan shape matches runtime steps (minus select re-read)
      const plan = lifecycleDeletePlan(obj.hash, obj.sizeBytes, {
        state: "orphaned",
        cutoffIso: ORPHAN_CUTOFF,
      });
      expect(plan.some((s) => s.sql === LEDGER_SQL.deleteRefsForHash)).toBe(true);
    });

    it("I4: transactional fake rolls back mid-txn throw — objects/quota/refs/bytes restored", async () => {
      const obj = SNAPSHOT_ORPHAN_EXPIRED.objects[0]!;
      const residualRef: StorageRefRow = {
        entity: "Task",
        rowId: "t1",
        field: "attachment",
        hash: obj.hash,
      };
      const runner = makeTransactionalRunner({
        objects: new Map([[obj.hash, { ...obj }]]),
        quota: { ...SNAPSHOT_ORPHAN_EXPIRED.quota },
        pending: new Map(),
        refs: new Map([[obj.hash, [residualRef]]]),
        bytes: new Set([obj.hash]),
      });
      // Inject only AFTER object + refs + bytes were staged for deletion and
      // immediately BEFORE quota decrement. This proves rollback restores the
      // whole pair and counters, rather than failing after the first mutation.
      runner.failAfterDeleteBytes = true;
      const before = cloneLedger(runner.state);
      await expect(runner.runTxn((txn) => executeAtFixtureCutoff(txn, obj))).rejects.toThrow(
        /after deleteBytes/,
      );
      // Staged mutations discarded — objects, quota, refs, AND bytes restored.
      expect(runner.state.objects.has(obj.hash)).toBe(true);
      expect(runner.state.quota).toEqual(before.quota);
      expect(runner.state.refs.get(obj.hash)).toEqual([residualRef]);
      expect(runner.state.bytes.has(obj.hash)).toBe(true);
      expect(runner.committed).toHaveLength(0);
    });

    it("I4: empty quota decrement produces KST_STORAGE_SWEEPER_FAILED with no committed mutation", async () => {
      const obj = SNAPSHOT_ORPHAN_EXPIRED.objects[0]!;
      const runner = makeTransactionalRunner({
        objects: new Map([[obj.hash, { ...obj }]]),
        quota: { totalBytes: 0n, objectCount: 0n },
        pending: new Map(),
        ...emptyExtras(),
      });
      runner.refuseDecrement = true;
      const diags: StorageSweepDiagnostic[] = [];
      await expect(
        runner.runTxn((txn) =>
          executeAtFixtureCutoff(txn, obj, {
            onDiagnostic: (d) => diags.push(d),
          }),
        ),
      ).rejects.toThrow(/KST_STORAGE_SWEEPER_FAILED/);
      expect(diags.map((d) => d.code)).toContain(KST_STORAGE_SWEEPER_FAILED);
      expect(diags[0]?.fault).toBe("system");
      expect(diags[0]?.repair.id).toBe("report-system-fault");
      expect(runner.state.objects.has(obj.hash)).toBe(true);
      expect(runner.committed).toHaveLength(0);
    });

    it("I4: empty pending release produces KST_STORAGE_SWEEPER_FAILED with no committed mutation", async () => {
      const obj = SNAPSHOT_PENDING_EXPIRED.objects[0]!;
      const runner = makeTransactionalRunner({
        objects: new Map([[obj.hash, { ...obj }]]),
        quota: { ...SNAPSHOT_PENDING_EXPIRED.quota },
        pending: new Map([[PRINCIPAL_BOB, 3000n]]),
        ...emptyExtras(),
      });
      runner.refuseRelease = true;
      const diags: StorageSweepDiagnostic[] = [];
      await expect(
        runner.runTxn((txn) =>
          executeAtFixtureCutoff(txn, obj, {
            onDiagnostic: (d) => diags.push(d),
          }),
        ),
      ).rejects.toThrow(/KST_STORAGE_SWEEPER_FAILED/);
      expect(diags.map((d) => d.code)).toContain(KST_STORAGE_SWEEPER_FAILED);
      expect(diags[0]?.fault).toBe("system");
      expect(diags[0]?.repair.id).toBe("report-system-fault");
      expect(runner.state.objects.has(obj.hash)).toBe(true);
      expect(runner.state.pending.get(PRINCIPAL_BOB)).toBe(3000n);
      expect(runner.committed).toHaveLength(0);
    });

    it("sweeper runs on an overlap-guarded interval", async () => {
      vi.useFakeTimers();
      let inflightResolve: (() => void) | undefined;
      let tickStarts = 0;
      const sweeper = new StorageSweeper({
        coordinator: coordinatorFromRunTxn(async (fn) => {
          tickStarts += 1;
          // First candidate-select blocks until we release.
          if (tickStarts === 1) {
            await new Promise<void>((r) => {
              inflightResolve = r;
            });
          }
          return fn({
            async query() {
              return { rows: [] };
            },
          });
        }),
        nowIso: () => SWEEP_NOW,
        pendingTtlMs: PENDING_TTL_MS,
        orphanGraceMs: ORPHAN_GRACE_MS,
        tickMs: 1000,
      });
      sweeper.start();
      // First fire
      await vi.advanceTimersByTimeAsync(1000);
      // Let the first tick enter runTxn
      await Promise.resolve();
      expect(tickStarts).toBe(1);
      // Second fire while first still blocked — overlap guard skips
      await vi.advanceTimersByTimeAsync(1000);
      expect(tickStarts).toBe(1);
      // Release first tick
      inflightResolve?.();
      await vi.advanceTimersByTimeAsync(0);
      await sweeper.stop();
      vi.useRealTimers();
    });

    it("concurrent public tick() calls do not overlap two sweeps", async () => {
      let concurrent = 0;
      let maxConcurrent = 0;
      let gate: (() => void) | undefined;
      const blocker = new Promise<void>((r) => {
        gate = r;
      });
      let bodyEntries = 0;

      const sweeper = new StorageSweeper({
        coordinator: coordinatorFromRunTxn(async (fn) => {
          bodyEntries += 1;
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          if (bodyEntries === 1) {
            await blocker;
          }
          concurrent -= 1;
          return fn({
            async query() {
              return { rows: [] };
            },
          });
        }),
        nowIso: () => SWEEP_NOW,
        pendingTtlMs: PENDING_TTL_MS,
        orphanGraceMs: ORPHAN_GRACE_MS,
        tickMs: 0,
      });

      const p1 = sweeper.tick();
      const p2 = sweeper.tick();
      // Both public calls outstanding; only one body may enter runTxn.
      await Promise.resolve();
      await Promise.resolve();
      expect(bodyEntries).toBe(1);
      expect(maxConcurrent).toBe(1);
      gate?.();
      const [r1, r2] = await Promise.all([p1, p2]);
      // Second joins the first — same result object identity.
      expect(r1).toBe(r2);
      expect(bodyEntries).toBe(1);
      expect(maxConcurrent).toBe(1);
    });

    it.each([
      ["pendingTtlMs", Number.NaN],
      ["orphanGraceMs", -1],
      ["tickMs", Number.POSITIVE_INFINITY],
    ] as const)("invalid %s=%s refuses before candidate SQL or deletion", async (key, bad) => {
      let queryCalls = 0;
      const diags: StorageSweepDiagnostic[] = [];
      const sweeper = new StorageSweeper({
        coordinator: coordinatorFromRunTxn(async (fn) =>
          fn({
            async query() {
              queryCalls += 1;
              return { rows: [objectToRow(SNAPSHOT_PENDING_EXPIRED.objects[0]!)] };
            },
          }),
        ),
        nowIso: () => SWEEP_NOW,
        pendingTtlMs: key === "pendingTtlMs" ? bad : PENDING_TTL_MS,
        orphanGraceMs: key === "orphanGraceMs" ? bad : ORPHAN_GRACE_MS,
        tickMs: key === "tickMs" ? bad : 0,
        onDiagnostic: (d) => diags.push(d),
      });
      const result = await sweeper.tick();
      expect(queryCalls).toBe(0);
      expect(result).toMatchObject({ deleted: 0, faults: 1 });
      expect(diags).toHaveLength(1);
      expect(diags[0]?.code).toBe(KST_STORAGE_SWEEPER_FAILED);
    });
  });

  describe("sweeper faults through the database port", () => {
    const candidate = SNAPSHOT_PENDING_EXPIRED.objects[0]!;
    const stopAt = (failing: string | undefined) =>
      new StorageTransactionCoordinator(
        storageDatabaseForClient({
          async query(sql) {
            if (sql === failing) {
              throw Object.assign(new Error("relation secret_table does not exist"), {
                code: "42P01",
                severity: "ERROR",
              });
            }
            if (sql === LEDGER_SQL.selectPendingPastTtl || sql === LEDGER_SQL.selectObjectByHash) {
              return { rows: [objectToRow(candidate)] };
            }
            if (sql === LEDGER_SQL.advisoryHashLockProof) {
              return { rows: [{ backendPid: "1", transactionId: "1", lockHeld: true }] };
            }
            return { rows: [] };
          },
        }),
      );
    const sweep = (
      coordinator: StorageTransactionCoordinator,
      head: StorageProvider["head"],
    ): Promise<{ result: SweepTickResult; diags: StorageSweepDiagnostic[] }> => {
      const diags: StorageSweepDiagnostic[] = [];
      return new StorageSweeper({
        coordinator,
        nowIso: () => SWEEP_NOW,
        pendingTtlMs: PENDING_TTL_MS,
        orphanGraceMs: ORPHAN_GRACE_MS,
        tickMs: 0,
        provider: { head } as StorageProvider,
        onDiagnostic: (d) => diags.push(d),
      })
        .tick()
        .then((result) => ({ result, diags }));
    };

    it("keeps KST_STORAGE_PROVIDER_INCONSISTENT when the provider lost the bytes", async () => {
      const { result, diags } = await sweep(stopAt(undefined), async () => null);
      expect(result.outcomes).toEqual([
        { status: "fault", hash: candidate.hash, code: KST_STORAGE_PROVIDER_INCONSISTENT },
      ]);
      expect(diags.map((d) => d.code)).toEqual([KST_STORAGE_PROVIDER_INCONSISTENT]);
    });

    it("reports a statement failure as KST_STORAGE_SWEEPER_FAILED without provider prose", async () => {
      const { result, diags } = await sweep(stopAt(LEDGER_SQL.setLifecycleGuc), async () => ({
        hash: candidate.hash,
        sizeBytes: candidate.sizeBytes,
      }));
      expect(result.outcomes).toEqual([
        { status: "fault", hash: candidate.hash, code: KST_STORAGE_SWEEPER_FAILED },
      ]);
      expect(diags.map((d) => d.code)).toEqual([KST_STORAGE_SWEEPER_FAILED]);
      expect(JSON.stringify(diags)).not.toContain("secret_table");
    });

    it("reports a failed candidate select as KST_STORAGE_SWEEPER_FAILED", async () => {
      const { result, diags } = await sweep(
        stopAt(LEDGER_SQL.selectPendingPastTtl),
        async () => null,
      );
      expect(result).toMatchObject({ deleted: 0, faults: 1 });
      expect(diags.map((d) => d.code)).toEqual([KST_STORAGE_SWEEPER_FAILED]);
      expect(JSON.stringify(diags)).not.toContain("secret_table");
    });
  });

  describe("adversarial lifecycle races (offline)", () => {
    it("offline: re-read skip when state changed mid-flight (attach-wins shape)", async () => {
      const pending = SNAPSHOT_PENDING_EXPIRED.objects[0]!;
      // Candidate says pending, but re-read finds attached → skip (no delete).
      const attached: StorageObjectRow = {
        ...pending,
        state: "attached",
        orphanedAt: null,
      };
      const fake = makeFakeTxn({
        objects: new Map([[pending.hash, attached]]),
        quota: { totalBytes: 3000n, objectCount: 1n },
        pending: new Map([[PRINCIPAL_BOB, 3000n]]),
      });
      const status = await executeAtFixtureCutoff(fake.txn, pending);
      expect(status).toBe("skipped");
      expect(fake.deletedObjects).toEqual([]);
      expect(fake.quota.totalBytes).toBe(3000n);
    });

    it("offline: same-state lease renewal after discovery makes guarded DELETE skip", async () => {
      const candidate = SNAPSHOT_PENDING_EXPIRED.objects[0]!;
      const renewed: StorageObjectRow = {
        ...candidate,
        createdAt: SWEEP_NOW,
      };
      const fake = makeFakeTxn({
        objects: new Map([[candidate.hash, renewed]]),
        quota: { totalBytes: candidate.sizeBytes, objectCount: 1n },
        pending: new Map([[candidate.uploaderPrincipal, candidate.sizeBytes]]),
      });
      const status = await executeAtFixtureCutoff(fake.txn, candidate);
      expect(status).toBe("skipped");
      expect(fake.objects.get(candidate.hash)?.createdAt).toBe(SWEEP_NOW);
      expect(fake.deletedObjects).toEqual([]);
      expect(fake.deletedBytes).toEqual([]);
      expect(fake.deletedRefs).toEqual([]);
      expect(fake.quota).toEqual({
        totalBytes: candidate.sizeBytes,
        objectCount: 1n,
      });
    });
  });

  describe("blob-storage mint + reason map", () => {
    it("registers storage codes and maps every STORAGE_REASON_CODE key exhaustively", () => {
      expect(STORAGE_DIAGNOSTIC_CODES).toEqual([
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
      ]);

      // Exhaustiveness: iterate complete keys of the single metadata record.
      const reasons = Object.keys(STORAGE_REASON_CODE) as StorageMappedReason[];
      expect(reasons.length).toBeGreaterThan(0);
      for (const r of reasons) {
        expect(isStorageMappedReason(r)).toBe(true);
        expect(storageCodeForReason(r)).toBe(STORAGE_REASON_CODE[r]);
        expect(storageFaultForCode(STORAGE_REASON_CODE[r])).toBe(
          STORAGE_REASON_CODE[r] === KST_STORAGE_PROVIDER_INCONSISTENT ||
            STORAGE_REASON_CODE[r] === KST_STORAGE_SWEEPER_FAILED ||
            STORAGE_REASON_CODE[r] === KST_STORAGE_METADATA_PROTOCOL_FAILED ||
            STORAGE_REASON_CODE[r] === KST_STORAGE_UPLOAD_PROTOCOL_FAILED
            ? "system"
            : "user",
        );
      }

      // Spot-check lane-local reasons (Driver-1).
      expect(storageCodeForReason("unauthenticated")).toBe(KST_STORAGE_ACCESS_DENIED);
      expect(storageCodeForReason("missing-grant")).toBe(KST_STORAGE_ACCESS_DENIED);
      expect(storageCodeForReason("bad-request")).toBe(KST_STORAGE_REQUEST_INVALID);
      expect(storageCodeForReason("not-file-input")).toBe(KST_STORAGE_REQUEST_INVALID);
      expect(storageCodeForReason("bad-props")).toBe(KST_STORAGE_REQUEST_INVALID);
      expect(storageCodeForReason("method-not-allowed")).toBe(KST_STORAGE_REQUEST_INVALID);

      // coded refusal fields
      const badClock = storageRefusalFields("bad-clock");
      expect(badClock).toMatchObject({
        code: KST_STORAGE_PROVIDER_INCONSISTENT,
        fault: "system",
        repair: { id: "report-system-fault" },
      });
      const expired = storageRefusalFields("expired");
      expect(expired).toMatchObject({
        code: KST_UPLOAD_GRANT_INVALID,
        fault: "user",
        repair: { id: "request-new-upload-grant" },
      });
      const badReq = storageRefusalFields("bad-request");
      expect(badReq).toEqual({
        code: KST_STORAGE_REQUEST_INVALID,
        fault: "user",
        repair: { id: "correct-storage-request", params: { reason: "bad-request" } },
      });
      // KST_STORAGE_OBJECT_MISSING still carries registered {hash?,reason?}.
      const missing = storageRefusalFields("object-missing");
      expect(missing).toEqual({
        code: KST_STORAGE_OBJECT_MISSING,
        fault: "user",
        repair: {
          id: "reupload-or-correct-blob-ref",
          params: { reason: "object-missing" },
        },
      });
      // Unexpected route failures and unmapped reasons carry KST_STORAGE_REQUEST_FAILED.
      expect(storageRefusalFields("system")).toEqual({
        code: KST_STORAGE_REQUEST_FAILED,
        fault: "system",
        repair: { id: "report-system-fault", params: { reason: "system" } },
      });
      const unknown = storageRefusalFields("totally-unknown-xyz");
      expect(unknown).toMatchObject({
        code: KST_STORAGE_REQUEST_FAILED,
        fault: "system",
        repair: { id: "report-system-fault" },
      });
    });

    it("provider head miss emits KST_STORAGE_PROVIDER_INCONSISTENT coded shape and aborts (no ledger delete)", async () => {
      const obj = SNAPSHOT_ORPHAN_EXPIRED.objects[0]!;
      const fake = makeFakeTxn({
        objects: new Map([[obj.hash, obj]]),
        quota: { ...SNAPSHOT_ORPHAN_EXPIRED.quota },
        pending: new Map(),
      });
      const diags: StorageSweepDiagnostic[] = [];
      await expect(
        executeAtFixtureCutoff(fake.txn, obj, {
          provider: {
            async put() {
              throw new Error("unused");
            },
            async get() {
              return null;
            },
            async head() {
              return null;
            },
            async delete() {},
            async list() {
              return [];
            },
          },
          onDiagnostic: (d) => diags.push(d),
        }),
      ).rejects.toThrow(/KST_STORAGE_PROVIDER_INCONSISTENT/);
      expect(diags).toHaveLength(1);
      expect(diags[0]!.code).toBe(KST_STORAGE_PROVIDER_INCONSISTENT);
      expect(diags[0]!.fault).toBe("system");
      expect(diags[0]!.repair.id).toBe("report-system-fault");
      expect(fake.deletedObjects).toEqual([]);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });
});
