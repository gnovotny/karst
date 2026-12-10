/**
 * The ledger and byte plane against a real database: on SQLite, whose statements are a second map,
 * and on PGlite, so each behaviour is proved the same on both.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readDatabaseVehicleFailure } from "../../src/database-port.js";
import { contentHashOf, type ContentHash } from "../../src/storage/hash.js";
import {
  LEDGER_SQL,
  bumpQuota,
  burnJti,
  countRefs,
  decrementQuota,
  deleteRef,
  detachAndOrphanRemovedFieldRefs,
  insertPendingObject,
  insertRef,
  lifecycleDeletePlan,
  orphanGraceCutoffIso,
  pendingTtlCutoffIso,
  selectObjectByHash,
  selectOrphansPastGrace,
  selectPendingPastTtl,
  selectQuotaForUpdate,
  selectRefsForRow,
  storageStatementReadClient,
  transitionAttachedToOrphaned,
  transitionOrphanedToAttached,
  transitionPendingToAttached,
  tryBumpPendingBytes,
  StorageObjectMissingError,
  StorageTransactionCoordinator,
} from "../../src/storage/ledger.js";
import { PG_PROVIDER_SQL, PgByteaStorageProvider } from "../../src/storage/provider-pg.js";
import {
  storageLockProofFromRow,
  type StorageMutationCapability,
  type StorageTxn,
} from "../../src/storage/provider.js";
import { SQLITE_STORAGE_STATEMENTS } from "../../src/storage/sqlite.js";
import { StorageSweeper, executeLifecycleDelete } from "../../src/storage/storage-sweeper.js";
import { openSqliteDatabaseSource } from "../../src/sqlite-database.js";

import { openTestEngineDatabase, type TestEngineDatabase } from "../fixtures/test-engine.js";

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
let nextHash = 0;
function uniqueBytes(): { readonly bytes: Uint8Array; readonly hash: ContentHash } {
  nextHash += 1;
  const bytes = bytesOf(`object ${nextHash}\u0000\u00ff`);
  return { bytes, hash: contentHashOf(bytes) };
}

const OLD = "2000-01-01T00:00:00.000Z";
const WIRE_REF = { entity: "Task", field: "image" };

describe.each(["sqlite", "pglite"] as const)("storage on %s", (engine) => {
  let database: TestEngineDatabase;
  let coordinator: StorageTransactionCoordinator;
  let read: StorageTxn;
  let provider: PgByteaStorageProvider;

  beforeAll(async () => {
    database = await openTestEngineDatabase(engine, { hostTables: true });
    coordinator = new StorageTransactionCoordinator(database.hostPort);
    read = storageStatementReadClient(database.hostPort);
    provider = new PgByteaStorageProvider({ client: read });
  }, 60_000);

  afterAll(async () => {
    await database.close();
  });

  const pending = (
    txn: StorageTxn,
    hash: ContentHash,
    sizeBytes: bigint,
    overrides: { principal?: string | null; createdAt?: string } = {},
  ) =>
    insertPendingObject(txn, {
      hash,
      sizeBytes,
      contentType: "image/png",
      uploaderPrincipal: overrides.principal ?? null,
      uploadGrantDigest: "digest",
      ...(overrides.createdAt === undefined ? {} : { createdAt: overrides.createdAt }),
    });

  const upload = (
    object: { readonly bytes: Uint8Array; readonly hash: ContentHash },
    overrides: { principal?: string | null; createdAt?: string } = {},
  ) =>
    coordinator.withHashMutationLock(object.hash, async (txn, capability) => {
      const put = await provider.put(object.hash, object.bytes, capability, txn);
      const mutation = await pending(txn, object.hash, BigInt(object.bytes.byteLength), overrides);
      if (mutation.disposition === "inserted") {
        await bumpQuota(txn, BigInt(object.bytes.byteLength), 1n);
      }
      return { put, mutation };
    });

  it("a stored object keeps its bytes, and reads by size and ledger row", async () => {
    const object = uniqueBytes();
    const { put, mutation } = await upload(object, { principal: "user-1" });
    expect(put).toMatchObject({ deduplicated: false, sizeBytes: BigInt(object.bytes.length) });
    expect(mutation).toEqual({ inserted: true, disposition: "inserted" });

    const stored = await provider.get(object.hash);
    expect(Buffer.compare(stored!.bytes, object.bytes)).toBe(0);
    expect(stored!.sizeBytes).toBe(BigInt(object.bytes.length));
    expect(await provider.head(object.hash)).toEqual({
      hash: object.hash,
      sizeBytes: BigInt(object.bytes.length),
    });
    expect(await provider.list()).toContain(object.hash);
    expect(await selectObjectByHash(read, object.hash)).toMatchObject({
      hash: object.hash,
      sizeBytes: BigInt(object.bytes.length),
      uploaderPrincipal: "user-1",
      uploadGrantDigest: "digest",
      state: "pending",
      orphanedAt: null,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    });
  });

  it("every byte value round-trips", async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, value) => value);
    const hash = contentHashOf(bytes);
    await upload({ bytes, hash });
    expect(Buffer.compare((await provider.get(hash))!.bytes, bytes)).toBe(0);
  });

  it("a failed mutation rolls back to its savepoint and keeps the jti burn", async () => {
    const object = uniqueBytes();
    const jti = globalThis.crypto.randomUUID();
    const refused = new Error("refused");
    await expect(
      coordinator.withHashMutationSavepoint(object.hash, {
        beforeSavepoint: async (txn) => {
          expect(await burnJti(txn, jti)).toEqual({ burned: true });
        },
        mutate: async (txn, capability) => {
          await provider.put(object.hash, object.bytes, capability, txn);
          await pending(txn, object.hash, BigInt(object.bytes.length));
          throw refused;
        },
      }),
    ).rejects.toBe(refused);
    expect(await provider.get(object.hash)).toBeNull();
    expect(await selectObjectByHash(read, object.hash)).toBeNull();
    expect(await coordinator.run((txn) => burnJti(txn, jti))).toEqual({ burned: false });
  });

  it("a statement the database refuses inside the boundary removes the bytes and keeps the burn", async () => {
    const object = uniqueBytes();
    const jti = globalThis.crypto.randomUUID();
    const quota = engine === "sqlite" ? "karst_storage_quota" : "karst.storage_quota";
    const failure = await coordinator
      .withHashMutationSavepoint(object.hash, {
        beforeSavepoint: async (txn) => {
          expect(await burnJti(txn, jti)).toEqual({ burned: true });
        },
        mutate: async (txn, capability) => {
          await provider.put(object.hash, object.bytes, capability, txn);
          await pending(txn, object.hash, BigInt(object.bytes.length));
          await txn.query(`update ${quota} set "totalBytes" = null`);
        },
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({ kind: "not-null-constraint" });
    expect(await provider.get(object.hash)).toBeNull();
    expect(await selectObjectByHash(read, object.hash)).toBeNull();
    expect(await coordinator.run((txn) => burnJti(txn, jti))).toEqual({ burned: false });
  });

  it("dedup renews a pending lease, revives an orphan and leaves an attached object alone", async () => {
    const object = uniqueBytes();
    const size = BigInt(object.bytes.length);
    await upload(object, { principal: "first", createdAt: OLD });

    const renewed = await upload(object, { principal: "second" });
    expect(renewed.put.deduplicated).toBe(true);
    expect(renewed.mutation).toEqual({
      inserted: false,
      disposition: "renewed-pending",
      previousUploaderPrincipal: "first",
    });
    const row = await selectObjectByHash(read, object.hash);
    expect(row).toMatchObject({ uploaderPrincipal: "second", state: "pending" });
    expect(row!.createdAt > OLD).toBe(true);

    const ref = { ...WIRE_REF, rowId: "row-1", hash: object.hash };
    await coordinator.run(async (txn) => {
      expect(await insertRef(txn, ref)).toEqual({ inserted: true });
      expect(await insertRef(txn, ref)).toEqual({ inserted: false });
      expect(await transitionPendingToAttached(txn, object.hash)).toBe(true);
    });
    expect((await upload(object)).mutation).toEqual({ inserted: false, disposition: "attached" });

    await coordinator.run(async (txn) => {
      expect(await transitionAttachedToOrphaned(txn, object.hash)).toBe(false);
      expect(await deleteRef(txn, ref)).toEqual({ deleted: true });
      expect(await countRefs(txn, object.hash)).toBe(0n);
      expect(await transitionAttachedToOrphaned(txn, object.hash, OLD)).toBe(true);
    });
    expect(await selectObjectByHash(read, object.hash)).toMatchObject({
      state: "orphaned",
      orphanedAt: OLD,
    });
    expect((await upload(object, { principal: "third" })).mutation).toEqual({
      inserted: false,
      disposition: "revived-orphaned",
      previousUploaderPrincipal: "second",
    });
    expect(await selectObjectByHash(read, object.hash)).toMatchObject({
      state: "pending",
      orphanedAt: null,
      uploaderPrincipal: "third",
    });

    await expect(
      coordinator.withHashMutationLock(object.hash, (txn) => pending(txn, object.hash, size + 1n)),
    ).rejects.toThrow("neither revivable nor attached");
  });

  it("a ref needs its object, and re-attach and field detach follow the refs", async () => {
    const object = uniqueBytes();
    await upload(object);
    const ref = { ...WIRE_REF, rowId: "row-2", hash: object.hash };
    const absent = uniqueBytes();
    await expect(
      coordinator.run((txn) => insertRef(txn, { ...ref, hash: absent.hash })),
    ).rejects.toBeInstanceOf(StorageObjectMissingError);

    await coordinator.run(async (txn) => {
      await insertRef(txn, ref);
      await transitionPendingToAttached(txn, object.hash);
      expect(await selectRefsForRow(txn, ref.entity, ref.rowId)).toEqual([ref]);
      await detachAndOrphanRemovedFieldRefs(txn, ref.entity, [ref.field]);
      expect(await countRefs(txn, object.hash)).toBe(0n);
      expect(await transitionOrphanedToAttached(txn, object.hash)).toBe(false);
      await insertRef(txn, ref);
      expect(await transitionOrphanedToAttached(txn, object.hash)).toBe(true);
    });
  });

  it("counters compare as numbers and refuse going negative or past a cap", async () => {
    const principal = `principal-${globalThis.crypto.randomUUID()}`;
    await coordinator.run(async (txn) => {
      // As text, 5 + 5 = "10" would pass a cap of "9".
      expect(await tryBumpPendingBytes(txn, principal, 5n, 9n)).toMatchObject({ ok: true });
      expect(await tryBumpPendingBytes(txn, principal, 5n, 9n)).toEqual({
        ok: false,
        reason: "pendingCap",
      });
      expect(await tryBumpPendingBytes(txn, principal, 5n, 10n)).toMatchObject({
        ok: true,
        row: { pendingBytes: 10n },
      });
    });
    const before = await coordinator.run((txn) => selectQuotaForUpdate(txn));
    await coordinator.run(async (txn) => {
      expect(await decrementQuota(txn, before.totalBytes + 1n, 0n)).toBeNull();
      expect(await bumpQuota(txn, 9n, 1n)).toEqual({
        totalBytes: before.totalBytes + 9n,
        objectCount: before.objectCount + 1n,
      });
      expect(await decrementQuota(txn, 9n, 1n)).toEqual(before);
    });
  });

  it("a lifecycle delete removes the object, bytes, refs and counters, and a renewed lease survives", async () => {
    const expired = uniqueBytes();
    const renewed = uniqueBytes();
    await upload(expired, { createdAt: OLD });
    await upload(renewed, { createdAt: OLD });
    const cutoffIso = pendingTtlCutoffIso(new Date().toISOString(), 24);
    const candidates = await selectPendingPastTtl(read, cutoffIso);
    const candidate = candidates.find((row) => row.hash === expired.hash)!;
    expect(candidate).toBeDefined();
    const renewedCandidate = candidates.find((row) => row.hash === renewed.hash)!;
    await upload(renewed);

    const before = await coordinator.run((txn) => selectQuotaForUpdate(txn));
    await coordinator.run((txn) =>
      tryBumpPendingBytes(txn, null, BigInt(expired.bytes.length), 1_000_000n),
    );
    expect(await executeLifecycleDelete(coordinator, candidate, { cutoffIso, provider })).toBe(
      "deleted",
    );
    expect(
      await executeLifecycleDelete(coordinator, renewedCandidate, { cutoffIso, provider }),
    ).toBe("skipped");
    expect(await selectObjectByHash(read, expired.hash)).toBeNull();
    expect(await provider.get(expired.hash)).toBeNull();
    expect(await selectObjectByHash(read, renewed.hash)).toMatchObject({ state: "pending" });
    expect(await coordinator.run((txn) => selectQuotaForUpdate(txn))).toEqual({
      totalBytes: before.totalBytes - BigInt(expired.bytes.length),
      objectCount: before.objectCount - 1n,
    });
  });

  it("the sweeper finds an orphan past its grace by any spelling of its time", async () => {
    const object = uniqueBytes();
    await upload(object);
    const ref = { ...WIRE_REF, rowId: "row-3", hash: object.hash };
    await coordinator.run(async (txn) => {
      await insertRef(txn, ref);
      await transitionPendingToAttached(txn, object.hash);
      await deleteRef(txn, ref);
      await transitionAttachedToOrphaned(txn, object.hash, "2000-01-01T02:00:00+02:00");
    });
    expect(await selectObjectByHash(read, object.hash)).toMatchObject({ orphanedAt: OLD });
    const cutoff = orphanGraceCutoffIso(new Date().toISOString(), 7);
    expect((await selectOrphansPastGrace(read, cutoff)).map((row) => row.hash)).toContain(
      object.hash,
    );
    expect(
      (await selectOrphansPastGrace(read, "1999-12-31T23:00:00Z")).map((row) => row.hash),
    ).not.toContain(object.hash);

    const sweeper = new StorageSweeper({
      coordinator,
      nowIso: () => new Date().toISOString(),
      pendingTtlMs: 86_400_000,
      orphanGraceMs: 604_800_000,
      tickMs: 0,
      provider,
    });
    const tick = await sweeper.tick();
    expect(tick.faults).toBe(0);
    expect(tick.outcomes).toContainEqual({ status: "deleted", hash: object.hash });
    expect(await provider.get(object.hash)).toBeNull();
  });

  it.each(["not a time", "+010000-01-01T00:00:00.000Z"])(
    "a time of %s refuses everywhere one is injected, and changes nothing",
    async (time) => {
      const refusal = "storage time is not an instant";
      const object = uniqueBytes();
      await expect(
        coordinator.withHashMutationLock(object.hash, (txn) =>
          pending(txn, object.hash, 1n, { createdAt: time }),
        ),
      ).rejects.toThrow(refusal);
      expect(await selectObjectByHash(read, object.hash)).toBeNull();

      const jti = globalThis.crypto.randomUUID();
      await expect(coordinator.run((txn) => burnJti(txn, jti, time))).rejects.toThrow(refusal);
      expect(await coordinator.run((txn) => burnJti(txn, jti))).toEqual({ burned: true });

      await upload(object);
      const ref = { ...WIRE_REF, rowId: `row-${time}`, hash: object.hash };
      await coordinator.run(async (txn) => {
        await insertRef(txn, ref);
        await transitionPendingToAttached(txn, object.hash);
      });
      // A nullable column: an orphan with no time would never be swept and stay counted in quota.
      await expect(
        coordinator.run(async (txn) => {
          await deleteRef(txn, ref);
          await transitionAttachedToOrphaned(txn, object.hash, time);
        }),
      ).rejects.toThrow(refusal);
      expect(await selectObjectByHash(read, object.hash)).toMatchObject({
        state: "attached",
        orphanedAt: null,
      });

      // A cutoff that compared as NULL would answer no candidates, as if none were due.
      await expect(selectPendingPastTtl(read, time)).rejects.toThrow(refusal);
      await expect(selectOrphansPastGrace(read, time)).rejects.toThrow(refusal);
      expect(() =>
        lifecycleDeletePlan(object.hash, 1n, { state: "orphaned", cutoffIso: time }),
      ).toThrow(refusal);
    },
  );

  it("any spelling of an instant stores the one every engine compares alike", async () => {
    const object = uniqueBytes();
    await upload(object, { createdAt: "Sat, 01 Jan 2000 00:00:00 GMT" });
    expect(await selectObjectByHash(read, object.hash)).toMatchObject({ createdAt: OLD });
  });

  it("a capability works only inside its own mutation", async () => {
    const object = uniqueBytes();
    let leaked: { capability: StorageMutationCapability; txn: StorageTxn } | undefined;
    await expect(
      coordinator.withHashMutationLock(object.hash, async (txn, capability) => {
        leaked = { capability, txn };
        await provider.put(uniqueBytes().hash, object.bytes, capability, txn);
      }),
    ).rejects.toThrow("live hash-lock capability");
    await expect(
      provider.put(object.hash, object.bytes, leaked!.capability, leaked!.txn),
    ).rejects.toThrow("live hash-lock capability");
  });
});

describe("the SQLite statements", () => {
  it("cover the Postgres keys, name no schema, and the byte table has no guard", () => {
    expect(Object.keys(SQLITE_STORAGE_STATEMENTS.ledger).sort()).toEqual(
      Object.keys(LEDGER_SQL).sort(),
    );
    expect(Object.keys(SQLITE_STORAGE_STATEMENTS.provider).sort()).toEqual(
      Object.keys(PG_PROVIDER_SQL).sort(),
    );
    for (const text of [
      ...Object.values(SQLITE_STORAGE_STATEMENTS.ledger),
      ...Object.values(SQLITE_STORAGE_STATEMENTS.provider),
    ]) {
      expect(text).not.toMatch(/karst\.|for update|::|now\(\)/);
    }
  });

  describe("on one database", () => {
    let database: TestEngineDatabase;
    beforeAll(async () => {
      database = await openTestEngineDatabase("sqlite", { hostTables: true });
    });
    afterAll(async () => {
      await database.close();
    });

    const epochOf = async (run: (sql: string) => Promise<readonly unknown[]>) => {
      const rows = await run(SQLITE_STORAGE_STATEMENTS.transactionEpoch);
      return rows[0] as { backendPid: string; transactionId: string | null };
    };
    const inTransaction = () =>
      database.hostPort.transaction(async (session) =>
        epochOf(async (sql) => {
          const result = await session.execute({ sql, params: [], result: "rows" });
          return result.rows;
        }),
      );

    it("the proof names this process and a counter bumped per BEGIN IMMEDIATE", async () => {
      const first = await inTransaction();
      const second = await inTransaction();
      expect(first.backendPid).toBe(String(process.pid));
      expect(BigInt(second.transactionId!)).toBe(BigInt(first.transactionId!) + 1n);
    });

    it("the proof fails where no write lock is held", async () => {
      const row = { backendPid: String(process.pid) };
      const statement = {
        sql: SQLITE_STORAGE_STATEMENTS.ledger.advisoryHashLockProof,
        params: ["hash"],
        result: "rows" as const,
      };
      const outside = await database.hostPort.readStatement(statement);
      expect(outside.rows).toEqual([{ ...row, lockHeld: 0, transactionId: null }]);
      expect(() => storageLockProofFromRow(outside.rows[0] as Record<string, unknown>, 1)).toThrow(
        "did not confirm a held",
      );
      const snapshot = await database.hostPort.readSnapshot(
        async (session) => (await session.execute(statement)).rows,
      );
      expect(snapshot).toEqual([{ ...row, lockHeld: 0, transactionId: null }]);
      const held = await database.hostPort.transaction(
        async (session) => (await session.execute(statement)).rows,
      );
      expect(storageLockProofFromRow(held[0] as Record<string, unknown>, 1)).toMatchObject(row);
    });

    it("creates no trigger: refusal removes the ordinary DML the guards exist for", async () => {
      expect(await database.query(`select name from sqlite_schema where type = 'trigger'`)).toEqual(
        { rows: [] },
      );
    });

    it("a hash mutation excludes another connection's until it ends, with the event loop running", async () => {
      const other = await openSqliteDatabaseSource({
        projectInstanceId: "test-project",
        path: database.sqlitePath!,
        busyRetryLimitMs: 5_000,
      });
      try {
        const object = uniqueBytes();
        const coordinator = new StorageTransactionCoordinator(database.hostPort);
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let entered!: () => void;
        const entry = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const first = coordinator.withHashMutationLock(object.hash, async () => {
          entered();
          await held;
        });
        await entry;
        let secondEntered = false;
        const second = new StorageTransactionCoordinator(other.hostPort).withHashMutationLock(
          object.hash,
          async () => {
            secondEntered = true;
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(secondEntered).toBe(false);
        release();
        await Promise.all([first, second]);
        expect(secondEntered).toBe(true);
      } finally {
        other.close();
      }
    });
  });
});
