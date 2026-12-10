/**
 * Storage lifecycle integrity — real PostgreSQL, two physical connections.
 *
 * Uses an isolated database on the shared ordinary-test PostgreSQL server.
 */
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openSharedTestPostgresDatabase,
  type SharedTestPostgresDatabase,
} from "../../../../scripts/test-postgres-database.js";

import { STORAGE_DDL } from "../../src/storage/ddl.js";
import { contentHashOf, type ContentHash } from "../../src/storage/hash.js";
import {
  bumpQuota,
  burnJti,
  checkQuotaAllows,
  deleteRef,
  insertPendingObject,
  insertRef,
  lockPendingPrincipalsSorted,
  releasePendingBytes,
  selectObjectByHash,
  selectQuotaForUpdate,
  tryBumpPendingBytes,
  StorageObjectMissingError,
  StorageTransactionCoordinator,
  type StorageObjectRow,
} from "../../src/storage/ledger.js";
import { PgByteaStorageProvider } from "../../src/storage/provider-pg.js";
import type { StorageTxn } from "../../src/storage/provider.js";
import { createPgDatabasePort, readDatabaseVehicleFailure } from "../../src/database-port.js";
import {
  executeLifecycleDelete,
  executeLifecycleDeleteTxn,
} from "../../src/storage/storage-sweeper.js";

type QueryResult = { rows: Array<Record<string, unknown>> };
interface LiveClient extends StorageTxn {
  connect(): Promise<pg.Client>;
  end(): Promise<void>;
  query(text: string, values?: readonly unknown[]): Promise<QueryResult>;
}

/** A coordinator whose port lends the one physical connection `client` to each transaction. */
function coordinatorFor(client: LiveClient): StorageTransactionCoordinator {
  const connection = {
    query: (statement: Parameters<pg.Client["query"]>[0], params?: unknown[]) =>
      (client as pg.Client).query(statement, params),
    release() {},
  };
  return new StorageTransactionCoordinator(
    createPgDatabasePort({ connect: async () => connection }, { hostWritten: true }),
  );
}

const OLD_LEASE = "2000-01-01T00:00:00.000Z";
const DELETE_CUTOFF = "2001-01-01T00:00:00.000Z";
const FRESH_LEASE = "2030-01-01T00:00:00.000Z";
const PENDING_CAP = 1_000_000_000n;

type Fixture = {
  readonly hash: ContentHash;
  readonly bytes: Uint8Array;
  readonly principal: string;
  readonly candidate: StorageObjectRow;
  readonly quotaBefore: { readonly totalBytes: bigint; readonly objectCount: bigint };
};

describe("storage-lifecycle [PostgreSQL] two-connection hash-lock protocol", () => {
  // Definite-assignment for the happy path; afterAll treats them as optional so a
  // beforeAll credential/connect failure does not emit a secondary `.end()` TypeError.
  let first!: LiveClient;
  let second!: LiveClient;
  let database!: SharedTestPostgresDatabase;

  beforeAll(async () => {
    database = await openSharedTestPostgresDatabase(pg.Client);
    first = new pg.Client(database.config);
    second = new pg.Client(database.config);
    await Promise.all([first.connect(), second.connect()]);
    await first.query(STORAGE_DDL);
  }, 30_000);

  afterAll(async () => {
    // The isolated database is dropped on close; rows the cases leave behind need no cleanup.
    await (first as LiveClient | undefined)?.end();
    await (second as LiveClient | undefined)?.end();
    await (database as SharedTestPostgresDatabase | undefined)?.close();
  }, 30_000);

  async function setup(label: string): Promise<Fixture> {
    const bytes = new TextEncoder().encode(`wave3-${label}-${globalThis.crypto.randomUUID()}`);
    const hash = contentHashOf(bytes);
    const principal = `wave3:${label}:${globalThis.crypto.randomUUID()}`;
    const provider = new PgByteaStorageProvider({ client: first });
    const quotaBeforeRow = (
      await first.query(
        `select "totalBytes"::text, "objectCount"::text from karst.storage_quota where id = 'singleton'`,
      )
    ).rows[0];
    if (quotaBeforeRow === undefined) throw new Error("storage quota row missing");
    const quotaBefore = {
      totalBytes: BigInt(String(quotaBeforeRow["totalBytes"])),
      objectCount: BigInt(String(quotaBeforeRow["objectCount"])),
    };

    await coordinatorFor(first).withHashMutationLock(hash, async (txn, capability) => {
      const put = await provider.put(hash, bytes, capability, txn);
      expect(put.deduplicated).toBe(false);
      const mutation = await insertPendingObject(txn, {
        hash,
        sizeBytes: BigInt(bytes.byteLength),
        contentType: "text/plain",
        uploaderPrincipal: principal,
        createdAt: OLD_LEASE,
      });
      expect(mutation.disposition).toBe("inserted");
      await bumpQuota(txn, BigInt(bytes.byteLength), 1n);
      const pending = await tryBumpPendingBytes(
        txn,
        principal,
        BigInt(bytes.byteLength),
        PENDING_CAP,
      );
      expect(pending.ok).toBe(true);
    });

    const candidate = await selectObjectByHash(first, hash);
    if (candidate === null) throw new Error("live fixture object missing");
    return { hash, bytes, principal, candidate, quotaBefore };
  }

  it("upload revive commits while cleanup waits → guarded delete skips and bytes survive", async () => {
    const fixture = await setup("upload-first");
    const uploadProvider = new PgByteaStorageProvider({ client: first });
    const sweepProvider = new PgByteaStorageProvider({ client: second });
    const secondPid = Number(
      (await second.query("select pg_backend_pid() as pid")).rows[0]?.["pid"],
    );

    let releaseUpload!: () => void;
    let uploadLocked!: () => void;
    const uploadReady = new Promise<void>((resolve) => {
      uploadLocked = resolve;
    });
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const upload = coordinatorFor(first).withHashMutationLock(
      fixture.hash,
      async (txn, capability) => {
        const put = await uploadProvider.put(fixture.hash, fixture.bytes, capability, txn);
        expect(put.deduplicated).toBe(true);
        const mutation = await insertPendingObject(txn, {
          hash: fixture.hash,
          sizeBytes: BigInt(fixture.bytes.byteLength),
          contentType: "text/plain",
          uploaderPrincipal: fixture.principal,
          createdAt: FRESH_LEASE,
        });
        expect(mutation.disposition).toBe("renewed-pending");
        uploadLocked();
        await uploadGate;
      },
    );
    await uploadReady;
    const sweep = executeLifecycleDelete(coordinatorFor(second), fixture.candidate, {
      cutoffIso: DELETE_CUTOFF,
      provider: sweepProvider,
    });
    await waitForAdvisoryWait(first, secondPid);

    releaseUpload();
    await upload;
    const status = await sweep;
    expect(status).toBe("skipped");

    await expectConsistentPending(first, fixture, FRESH_LEASE);
  }, 30_000);

  it("ref primitives refuse dangling inserts and ordinary detach uses only narrow authority", async () => {
    const missingHash = contentHashOf(
      new TextEncoder().encode(`missing-ref-${globalThis.crypto.randomUUID()}`),
    );
    const hash = contentHashOf(
      new TextEncoder().encode(`detach-ref-${globalThis.crypto.randomUUID()}`),
    );
    const missingRef = {
      entity: "wave4",
      rowId: globalThis.crypto.randomUUID(),
      field: "blob",
      hash: missingHash,
    };
    const ref = { ...missingRef, rowId: globalThis.crypto.randomUUID(), hash };

    await first.query("begin");
    try {
      await expect(insertRef(first, missingRef)).rejects.toBeInstanceOf(StorageObjectMissingError);
      await first.query(
        `insert into karst.storage_object
          (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt", "orphanedAt")
         values ($1, 1, 'application/octet-stream', 'wave4-ref', 'pending', now(), null)`,
        [hash],
      );
      await expect(insertRef(first, ref)).resolves.toEqual({ inserted: true });
      await expect(deleteRef(first, ref)).resolves.toEqual({ deleted: true });
      const count = await first.query(
        `select count(*)::text as n from karst.storage_ref where hash = $1`,
        [hash],
      );
      expect(count.rows[0]?.["n"]).toBe("0");
    } finally {
      await first.query("rollback");
    }
  });

  it("direct ref delete is refused and deleteRef authority resets before later SQL", async () => {
    const hash = contentHashOf(
      new TextEncoder().encode(`detach-reset-${globalThis.crypto.randomUUID()}`),
    );
    const firstRef = {
      entity: "wave5",
      rowId: globalThis.crypto.randomUUID(),
      field: "blob",
      hash,
    };
    const secondRef = { ...firstRef, rowId: globalThis.crypto.randomUUID() };
    await first.query("begin");
    try {
      await first.query(
        `insert into karst.storage_object
          (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt", "orphanedAt")
         values ($1, 1, 'application/octet-stream', 'wave5-ref', 'pending', now(), null)`,
        [hash],
      );
      await expect(insertRef(first, firstRef)).resolves.toEqual({ inserted: true });
      await expect(insertRef(first, secondRef)).resolves.toEqual({ inserted: true });
      await expect(deleteRef(first, firstRef)).resolves.toEqual({ deleted: true });
      await expect(
        first.query(
          `delete from karst.storage_ref where entity = $1 and "rowId" = $2 and field = $3 and hash = $4`,
          [secondRef.entity, secondRef.rowId, secondRef.field, secondRef.hash],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await first.query("rollback");
    }
  });

  it("detach GUC cannot delete objects or bytes", async () => {
    for (const table of ["storage_object", "storage_bytes"] as const) {
      const bytes = new TextEncoder().encode(
        `detach-no-escalation-${table}-${globalThis.crypto.randomUUID()}`,
      );
      const hash = contentHashOf(bytes);
      await first.query("begin");
      try {
        if (table === "storage_object") {
          await first.query(
            `insert into karst.storage_object
              (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt", "orphanedAt")
             values ($1, $2, 'application/octet-stream', 'wave5-guc', 'pending', now(), null)`,
            [hash, String(bytes.byteLength)],
          );
        } else {
          await first.query(`insert into karst.storage_bytes (hash, bytes) values ($1, $2)`, [
            hash,
            Buffer.from(bytes),
          ]);
        }
        await first.query(`select set_config('karst.storage_ref_detach', '1', true)`);
        await expect(
          first.query(`delete from karst.${table} where hash = $1`, [hash]),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await first.query("rollback");
      }
    }
  });

  it("detach GUC does not leak across physical sessions", async () => {
    const hash = contentHashOf(
      new TextEncoder().encode(`detach-session-${globalThis.crypto.randomUUID()}`),
    );
    const ref = { entity: "wave5", rowId: globalThis.crypto.randomUUID(), field: "blob", hash };
    await first.query("begin");
    await second.query("begin");
    try {
      await first.query(`select set_config('karst.storage_ref_detach', '1', true)`);
      await second.query(
        `insert into karst.storage_object
          (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt", "orphanedAt")
         values ($1, 1, 'application/octet-stream', 'wave5-session', 'pending', now(), null)`,
        [hash],
      );
      await expect(insertRef(second, ref)).resolves.toEqual({ inserted: true });
      await expect(
        second.query(
          `delete from karst.storage_ref where entity = $1 and "rowId" = $2 and field = $3 and hash = $4`,
          [ref.entity, ref.rowId, ref.field, ref.hash],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await Promise.all([first.query("rollback"), second.query("rollback")]);
    }
  });

  it("a real second backend cannot mutate with forged or foreign lock authority", async () => {
    const bytes = new TextEncoder().encode(`capability-negative-${globalThis.crypto.randomUUID()}`);
    const hash = contentHashOf(bytes);
    const firstProvider = new PgByteaStorageProvider({ client: first });
    const secondProvider = new PgByteaStorageProvider({ client: second });
    // A forged capability object is refused; it is not a live capability, so it
    // is never registered for drain and the surrounding transaction commits.
    await coordinatorFor(first).withHashMutationLock(hash, async (txn) => {
      await expect(secondProvider.put(hash, bytes, {} as never, second)).rejects.toThrow(
        /hash-lock capability/,
      );
      expect(await firstProvider.head(hash, txn)).toBeNull();
    });
    // A real capability used on a foreign connection is refused; because a
    // misused mutation is a registered operation, it also fails the owning
    // transaction CLOSED (the coordinator rolls back), so no bytes are written.
    await expect(
      coordinatorFor(first).withHashMutationLock(hash, async (_txn, capability) => {
        await secondProvider.put(hash, bytes, capability, second);
      }),
    ).rejects.toThrow(/different transaction/);
  });

  it("real SQL failure rolls back to the internal savepoint, removes new bytes, and commits JTI burn", async () => {
    const provider = new PgByteaStorageProvider({ client: first });
    const bytes = new TextEncoder().encode(
      `savepoint-compensation-${globalThis.crypto.randomUUID()}`,
    );
    const hash = contentHashOf(bytes);
    const jti = `wave6:${globalThis.crypto.randomUUID()}`;
    const failure = await coordinatorFor(first)
      .withHashMutationSavepoint(hash, {
        beforeSavepoint: async (txn) => {
          expect((await burnJti(txn, jti)).burned).toBe(true);
        },
        mutate: async (txn, capability) => {
          const put = await provider.put(hash, bytes, capability, txn);
          expect(put.deduplicated).toBe(false);
          await txn.query(`select 1 / 0`);
          return undefined;
        },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({ sqlstate: "22012" });
    expect(await provider.head(hash)).toBeNull();
    const burned = await first.query(`select jti from karst.storage_grant_jti where jti = $1`, [
      jti,
    ]);
    expect(burned.rows).toHaveLength(1);
  });

  it("canonical pending-row locks prevent A→B / B→A deadlock aborts", async () => {
    const principalA = `wave5:pending-a:${globalThis.crypto.randomUUID()}`;
    const principalB = `wave5:pending-b:${globalThis.crypto.randomUUID()}`;
    await first.query(
      `insert into karst.storage_pending (principal, "pendingBytes") values ($1, 10), ($2, 10)`,
      [principalA, principalB],
    );
    await Promise.all([first.query("begin"), second.query("begin")]);

    const transfer = async (client: LiveClient, from: string, to: string): Promise<void> => {
      try {
        await lockPendingPrincipalsSorted(client, [from, to]);
        expect(await releasePendingBytes(client, from, 1n)).not.toBeNull();
        expect((await tryBumpPendingBytes(client, to, 1n, 100n)).ok).toBe(true);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    };

    const outcomes = await Promise.allSettled([
      transfer(first, principalA, principalB),
      transfer(second, principalB, principalA),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    const { rows } = await first.query(
      `select principal, "pendingBytes"::text as n from karst.storage_pending where principal = any($1::text[]) order by principal`,
      [[principalA, principalB]],
    );
    expect(rows).toEqual(
      [
        { principal: principalA, n: "10" },
        { principal: principalB, n: "10" },
      ].sort((a, b) => a.principal.localeCompare(b.principal)),
    );
  }, 30_000);

  it("cleanup deletes bytes first while upload waits → upload re-materializes one fresh object", async () => {
    const fixture = await setup("sweep-first");
    const sweepProvider = new PgByteaStorageProvider({ client: first });
    const uploadProvider = new PgByteaStorageProvider({ client: second });
    const secondPid = Number(
      (await second.query("select pg_backend_pid() as pid")).rows[0]?.["pid"],
    );

    let releaseSweep!: () => void;
    let sweepLocked!: () => void;
    const sweepReady = new Promise<void>((resolve) => {
      sweepLocked = resolve;
    });
    const sweepGate = new Promise<void>((resolve) => {
      releaseSweep = resolve;
    });
    const sweep = coordinatorFor(first).withHashMutationLock(fixture.hash, async (txn) => {
      const status = await executeLifecycleDeleteTxn(txn, fixture.candidate, {
        cutoffIso: DELETE_CUTOFF,
        provider: sweepProvider,
      });
      expect(status).toBe("deleted");
      sweepLocked();
      await sweepGate;
    });
    await sweepReady;

    const upload = coordinatorFor(second).withHashMutationLock(
      fixture.hash,
      async (txn, capability) => {
        const put = await uploadProvider.put(fixture.hash, fixture.bytes, capability, txn);
        expect(put.deduplicated).toBe(false);
        const mutation = await insertPendingObject(txn, {
          hash: fixture.hash,
          sizeBytes: BigInt(fixture.bytes.byteLength),
          contentType: "text/plain",
          uploaderPrincipal: fixture.principal,
          createdAt: FRESH_LEASE,
        });
        expect(mutation.disposition).toBe("inserted");
        await bumpQuota(txn, BigInt(fixture.bytes.byteLength), 1n);
        const pending = await tryBumpPendingBytes(
          txn,
          fixture.principal,
          BigInt(fixture.bytes.byteLength),
          PENDING_CAP,
        );
        expect(pending.ok).toBe(true);
      },
    );
    await waitForAdvisoryWait(first, secondPid);

    releaseSweep();
    await sweep;
    await upload;

    await expectConsistentPending(first, fixture, FRESH_LEASE);
  }, 30_000);

  it("two physical connections race totalBytes quota — exactly one commits, counters match winner only", async () => {
    // Production upload path: FOR UPDATE the singleton, pure gate, then bump.
    // Charges individually fit; their sum exceeds the effective cap.
    const charge = 60n;
    const baseline = await selectQuotaForUpdateSnapshot(first);
    const maxBytes = baseline.totalBytes + charge + charge - 1n;
    const maxObjects = baseline.objectCount + 100n;
    const secondPid = Number(
      (await second.query("select pg_backend_pid() as pid")).rows[0]?.["pid"],
    );

    // Idempotent gate release — safe to call from body and finally.
    let firstGateOpen = false;
    let releaseFirst = (): void => {
      /* set below */
    };
    let firstReadySignaled = false;
    let firstLocked = (): void => {
      /* set below */
    };
    const firstReady = new Promise<void>((resolve) => {
      firstLocked = () => {
        firstReadySignaled = true;
        resolve();
      };
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = () => {
        if (firstGateOpen) return;
        firstGateOpen = true;
        resolve();
      };
    });

    type ChargeOutcome =
      | { readonly ok: true; readonly totalBytes: bigint; readonly objectCount: bigint }
      | { readonly ok: false; readonly reason: "totalBytes" | "objectCount" };

    const chargeQuota = async (
      client: LiveClient,
      hold?: { readonly ready: () => void; readonly gate: Promise<void> },
    ): Promise<ChargeOutcome> => {
      await client.query("begin");
      try {
        const snapshot = await selectQuotaForUpdate(client);
        hold?.ready();
        if (hold !== undefined) await hold.gate;
        const gate = checkQuotaAllows(snapshot, charge, 1n, { maxBytes, maxObjects });
        if (gate !== "ok") {
          await client.query("rollback");
          return { ok: false, reason: gate };
        }
        const after = await bumpQuota(client, charge, 1n);
        await client.query("commit");
        return { ok: true, totalBytes: after.totalBytes, objectCount: after.objectCount };
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      }
    };

    const errors: unknown[] = [];
    let firstAttempt: Promise<ChargeOutcome> | undefined;
    let secondAttempt: Promise<ChargeOutcome> | undefined;
    try {
      firstAttempt = chargeQuota(first, { ready: firstLocked, gate: firstGate });
      // Settle if first reaches post-lock ready, rejects pre-ready, or finishes without ready.
      // Attaching here also prevents an unhandled rejection on firstAttempt before finally.
      const firstEarlyExit = firstAttempt.then(
        (outcome) => {
          if (!firstReadySignaled) {
            throw new Error(`first worker completed without signaling readiness: ok=${outcome.ok}`);
          }
        },
        (err: unknown) => {
          if (!firstReadySignaled) throw err;
        },
      );
      await Promise.race([firstReady, firstEarlyExit]);
      // First holds the singleton row lock; second must block on FOR UPDATE.
      secondAttempt = chargeQuota(second);
      await waitForLockWait(first, secondPid);

      releaseFirst();
      const outcomes = await Promise.all([firstAttempt, secondAttempt]);
      const committed = outcomes.filter((o) => o.ok);
      const refused = outcomes.filter((o) => !o.ok);
      expect(committed).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({ ok: false, reason: "totalBytes" });

      const final = await selectQuotaForUpdateSnapshot(first);
      expect(final.totalBytes).toBe(baseline.totalBytes + charge);
      expect(final.objectCount).toBe(baseline.objectCount + 1n);
      expect(committed[0]).toMatchObject({
        ok: true,
        totalBytes: final.totalBytes,
        objectCount: final.objectCount,
      });

      // Both race txns are complete; probe with the winner's backend (distinct from the
      // loser) so a missing loser-rollback cannot pass via reentrant lock on the same
      // connection. Bound so a stranded lock fails fast instead of hanging the suite.
      await first.query("begin");
      try {
        await first.query(`select set_config('lock_timeout', '2s', true)`);
        await selectQuotaForUpdate(first);
        await first.query("rollback");
      } catch (error) {
        await first.query("rollback").catch(() => undefined);
        throw error;
      }
    } catch (err) {
      errors.push(err);
    } finally {
      releaseFirst();
      if (firstAttempt !== undefined) await firstAttempt.catch(() => undefined);
      if (secondAttempt !== undefined) await secondAttempt.catch(() => undefined);
      await first.query("rollback").catch(() => undefined);
      await second.query("rollback").catch(() => undefined);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new AggregateError(errors, `quota race: ${errors.length} failure(s)`);
    }
  }, 30_000);

  it("same-principal pending-cap race serializes on storage_pending — one commits, one refuses", async () => {
    // Production same-principal upload path relies on the atomic capped UPDATE
    // (tryBumpPendingBytes) without a pre-call to lockPendingPrincipalsSorted.
    // Contention is the row lock held by a successful UPDATE until commit.
    const principal = `wave5:pending-cap:${globalThis.crypto.randomUUID()}`;
    const charge = 60n;
    const cap = 100n;
    const secondPid = Number(
      (await second.query("select pg_backend_pid() as pid")).rows[0]?.["pid"],
    );

    await first.query(
      `insert into karst.storage_pending (principal, "pendingBytes") values ($1, 0)
         on conflict (principal) do update set "pendingBytes" = 0`,
      [principal],
    );

    let firstGateOpen = false;
    let releaseFirst = (): void => {
      /* set below */
    };
    let firstReadySignaled = false;
    let firstLocked = (): void => {
      /* set below */
    };
    const firstReady = new Promise<void>((resolve) => {
      firstLocked = () => {
        firstReadySignaled = true;
        resolve();
      };
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = () => {
        if (firstGateOpen) return;
        firstGateOpen = true;
        resolve();
      };
    });

    type PendingOutcome =
      | { readonly ok: true; readonly pendingBytes: bigint }
      | { readonly ok: false; readonly reason: "pendingCap" };

    const bump = async (
      client: LiveClient,
      hold?: { readonly ready: () => void; readonly gate: Promise<void> },
    ): Promise<PendingOutcome> => {
      await client.query("begin");
      try {
        // Production primitive only — no harness pre-lock.
        // After a successful bump the row lock is retained until commit/rollback;
        // signal readiness then so the peer blocks on the same UPDATE shape.
        const result = await tryBumpPendingBytes(client, principal, charge, cap);
        if (!result.ok) {
          await client.query("rollback");
          return { ok: false, reason: "pendingCap" };
        }
        hold?.ready();
        if (hold !== undefined) await hold.gate;
        await client.query("commit");
        return { ok: true, pendingBytes: result.row.pendingBytes };
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      }
    };

    const errors: unknown[] = [];
    let firstAttempt: Promise<PendingOutcome> | undefined;
    let secondAttempt: Promise<PendingOutcome> | undefined;
    try {
      firstAttempt = bump(first, { ready: firstLocked, gate: firstGate });
      // Settle if first reaches post-update ready, rejects pre-ready, or finishes without ready.
      // Attaching here also prevents an unhandled rejection on firstAttempt before finally.
      const firstEarlyExit = firstAttempt.then(
        (outcome) => {
          if (!firstReadySignaled) {
            throw new Error(`first worker completed without signaling readiness: ok=${outcome.ok}`);
          }
        },
        (err: unknown) => {
          if (!firstReadySignaled) throw err;
        },
      );
      await Promise.race([firstReady, firstEarlyExit]);
      secondAttempt = bump(second);
      await waitForLockWait(first, secondPid);

      releaseFirst();
      const outcomes = await Promise.all([firstAttempt, secondAttempt]);
      const committed = outcomes.filter((o) => o.ok);
      const refused = outcomes.filter((o) => !o.ok);
      expect(committed).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toEqual({ ok: false, reason: "pendingCap" });
      expect(committed[0]).toEqual({ ok: true, pendingBytes: charge });

      const { rows } = await first.query(
        `select "pendingBytes"::text as n from karst.storage_pending where principal = $1`,
        [principal],
      );
      expect(rows[0]?.["n"]).toBe(String(charge));

      // Both race txns are complete; probe with the committed winner's backend (distinct
      // from the loser) so a missing loser-rollback cannot pass via reentrant lock on the
      // same connection. Bound so a stranded lock fails fast instead of hanging.
      await first.query("begin");
      try {
        await first.query(`select set_config('lock_timeout', '2s', true)`);
        await lockPendingPrincipalsSorted(first, [principal]);
        await first.query("rollback");
      } catch (error) {
        await first.query("rollback").catch(() => undefined);
        throw error;
      }
    } catch (err) {
      errors.push(err);
    } finally {
      releaseFirst();
      if (firstAttempt !== undefined) await firstAttempt.catch(() => undefined);
      if (secondAttempt !== undefined) await secondAttempt.catch(() => undefined);
      await first.query("rollback").catch(() => undefined);
      await second.query("rollback").catch(() => undefined);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new AggregateError(errors, `pending-cap race: ${errors.length} failure(s)`);
    }
  }, 30_000);
});

async function waitForAdvisoryWait(observer: LiveClient, blockedPid: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const { rows } = await observer.query(
      `select "wait_event_type", "wait_event" from pg_stat_activity where pid = $1`,
      [blockedPid],
    );
    if (rows[0]?.["wait_event_type"] === "Lock" && rows[0]?.["wait_event"] === "advisory") {
      return;
    }
    await sleep(10);
  }
  throw new Error(`backend ${blockedPid} did not block on advisory lock`);
}

/** Wait until a backend is blocked on any PG lock (row/tuple/relation/advisory). */
async function waitForLockWait(observer: LiveClient, blockedPid: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const { rows } = await observer.query(
      `select "wait_event_type", "wait_event" from pg_stat_activity where pid = $1`,
      [blockedPid],
    );
    if (rows[0]?.["wait_event_type"] === "Lock") {
      return;
    }
    await sleep(10);
  }
  throw new Error(`backend ${blockedPid} did not block on a lock`);
}

async function selectQuotaForUpdateSnapshot(
  client: LiveClient,
): Promise<{ totalBytes: bigint; objectCount: bigint }> {
  await client.query("begin");
  try {
    const snapshot = await selectQuotaForUpdate(client);
    await client.query("rollback");
    return snapshot;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

async function expectConsistentPending(
  client: LiveClient,
  fixture: Fixture,
  createdAt: string,
): Promise<void> {
  const provider = new PgByteaStorageProvider({ client });
  const row = await selectObjectByHash(client, fixture.hash);
  expect(row).toMatchObject({
    hash: fixture.hash,
    state: "pending",
    createdAt,
    uploaderPrincipal: fixture.principal,
  });
  const got = await provider.get(fixture.hash, client);
  expect(got).not.toBeNull();
  // pg bytea returns a Node Buffer; the fixture is a Uint8Array. Normalize the
  // container so toEqual compares byte values, not prototypes (bytes identical).
  expect(Uint8Array.from(got!.bytes)).toEqual(fixture.bytes);
  const refs = await client.query(
    `select count(*)::text as n from karst.storage_ref where hash = $1`,
    [fixture.hash],
  );
  expect(refs.rows[0]?.["n"]).toBe("0");
  const pending = await client.query(
    `select "pendingBytes"::text as n from karst.storage_pending where principal = $1`,
    [fixture.principal],
  );
  expect(pending.rows[0]?.["n"]).toBe(String(fixture.bytes.byteLength));
  const quota = await client.query(
    `select "totalBytes"::text, "objectCount"::text from karst.storage_quota where id = 'singleton'`,
  );
  expect(quota.rows[0]).toMatchObject({
    totalBytes: String(fixture.quotaBefore.totalBytes + BigInt(fixture.bytes.byteLength)),
    objectCount: String(fixture.quotaBefore.objectCount + 1n),
  });
}
