/**
 * Uploads through the database port on real PostgreSQL: bytes above the application statement
 * limit, and the rollback boundary that keeps a failed upload's `jti` burn.
 */
import { randomBytes } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  createPgDatabasePort,
  DATABASE_STATEMENT_MAX_PARAM_BYTES,
  readDatabaseVehicleFailure,
} from "../../src/database-port.js";
import { ServerHost } from "../../src/host.js";
import { generateKeyRow, MemorySigningKeyStore } from "../../src/storage/signing-key.js";
import { mintStorageGrant } from "../../src/storage-grant-policy.js";
import {
  burnJti,
  contentHashOf,
  selectObjectByHash,
  STORAGE_DDL,
  StorageTransactionCoordinator,
} from "../../src/storage/index.js";
import { openPostgresTestDatabase } from "../fixtures/postgres-test-database.js";

const now = 1_700_000_000_000;
const secret = "storage-upload-port-secret-000000000";
const png = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
const quota = {
  maxBytes: 64_000_000n,
  maxObjects: 100n,
  maxFileBytes: 16_000_000,
  pendingFraction: 1,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  grantTtlMs: 60_000,
};

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function openStorageHost() {
  const db = await openPostgresTestDatabase();
  cleanup.push(() => db.close());
  await db.exec(STORAGE_DDL);
  const store = new MemorySigningKeyStore();
  const key = await generateKeyRow("ES256", secret, now, null);
  await store.insertJwk(key);
  const database = createPgDatabasePort(db.pool, { hostWritten: true });
  const host = new ServerHost({
    tenantId: "upload-port",
    artifactRoot: "/tmp/unused-upload-port",
    port: 0,
    pg: db.config,
    authToken: "test-perimeter",
    budgets: { allocPerRequest: 1000, residueDeadlineMs: 2000 },
    storageEnabled: true,
    storageSigning: { store, secret },
    storageDatabase: database,
    nowSource: () => now,
    storageNewJti: () => globalThis.crypto.randomUUID(),
    storageQuota: quota,
    storageCanReadReferencingRow: async () => false,
  });
  await host.listen();
  cleanup.push(() => host.close());
  const grant = async () =>
    (
      await mintStorageGrant({
        tenantId: "upload-port",
        principal: null,
        policy: { accept: "image/png", maxBytes: quota.maxFileBytes },
        quota,
        nowMs: now,
        jti: globalThis.crypto.randomUUID(),
        rows: [key],
        secret,
      })
    ).token;
  const url = `http://127.0.0.1:${host.port()}`;
  const upload = (token: string, body: BodyInit) =>
    fetch(`${url}/storage`, {
      method: "POST",
      headers: { "content-type": "image/png", "x-karst-grant": token },
      body,
    });
  return { db, database, grant, upload, url };
}

function pngOf(size: number): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(randomBytes(size));
  body.set(png);
  return body;
}

describe("byte parameters on PostgreSQL", () => {
  const bytes = new Uint8Array([9, 0, 0, 0, 7, 9]).subarray(1, 5);
  const select = (sql: string) => ({ sql, params: [bytes], result: "rows" as const });

  it("round-trip through bytea in hex on an application port and in binary on a host port", async () => {
    const db = await openPostgresTestDatabase();
    cleanup.push(() => db.close());
    for (const port of [
      createPgDatabasePort(db.pool),
      createPgDatabasePort(db.pool, { hostWritten: true }),
    ]) {
      const { rows } = await port.readStatement(select("select $1::bytea as v"));
      expect(Buffer.compare((rows[0] as { v: Buffer }).v, bytes)).toBe(0);
    }
  });

  it("refuse a non-bytea target on an application port, where binary would read them as that type", async () => {
    const db = await openPostgresTestDatabase();
    cleanup.push(() => db.close());
    const failure = await createPgDatabasePort(db.pool)
      .readStatement(select("select $1::int4 as v"))
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({ sqlstate: "22P02" });
  });
});

describe("uploads through the database port on PostgreSQL", () => {
  it("an upload above the application parameter limit round-trips byte for byte", async () => {
    const { db, grant, upload, url } = await openStorageHost();
    const body = pngOf(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1024);
    const token = await grant();

    const uploaded = await upload(token, body);
    const value = await uploaded.json();
    expect(uploaded.status, JSON.stringify(value)).toBe(200);
    expect(value.value).toMatchObject({
      ref: contentHashOf(body),
      sizeBytes: body.length,
      deduplicated: false,
    });

    const download = await fetch(`${url}/storage/${value.value.ref}`, {
      headers: { "x-karst-grant": token },
    });
    expect(download.status).toBe(200);
    expect(Buffer.compare(new Uint8Array(await download.arrayBuffer()), body)).toBe(0);
    const stored = await db.pool.query<{ bytes: Buffer }>(
      "select bytes from karst.storage_bytes where hash = $1",
      [value.value.ref],
    );
    expect(Buffer.compare(stored.rows[0]!.bytes, body)).toBe(0);

    const repeated = await upload(await grant(), body);
    expect(await repeated.json()).toMatchObject({ value: { deduplicated: true } });
  }, 60_000);

  it("a failed upload keeps its jti burn and leaves no object behind", async () => {
    const { db, grant, upload } = await openStorageHost();
    const body = pngOf(32);
    const token = await grant();
    const setQuotaBytes = (totalBytes: string) =>
      db.pool.query(`update karst.storage_quota set "totalBytes" = $1`, [totalBytes]);

    await setQuotaBytes(String(quota.maxBytes));
    expect((await upload(token, body)).status).toBe(413);
    const counts = await db.pool.query<{ objects: string; bytes: string; burns: string }>(
      `select (select count(*) from karst.storage_object) as objects,
              (select count(*) from karst.storage_bytes) as bytes,
              (select count(*) from karst.storage_grant_jti) as burns`,
    );
    expect(counts.rows[0]).toEqual({ objects: "0", bytes: "0", burns: "1" });

    await setQuotaBytes("0");
    const replayed = await upload(token, body);
    expect(replayed.status).toBe(401);
    expect(await replayed.json()).toMatchObject({ reason: "replayed-jti" });
  }, 30_000);

  it("a failed byte write keeps the jti burn", async () => {
    const { db, grant, upload } = await openStorageHost();
    await db.exec(`
      create function karst.refuse_put() returns trigger language plpgsql as $body$
        begin raise exception 'no put'; end
      $body$;
      create trigger refuse_put before insert on karst.storage_bytes
        for each row execute function karst.refuse_put();
    `);
    const body = pngOf(32);
    const token = await grant();

    expect((await upload(token, body)).status).toBe(500);
    const counts = await db.pool.query<{ objects: string; bytes: string; burns: string }>(
      `select (select count(*) from karst.storage_object) as objects,
              (select count(*) from karst.storage_bytes) as bytes,
              (select count(*) from karst.storage_grant_jti) as burns`,
    );
    expect(counts.rows[0]).toEqual({ objects: "0", bytes: "0", burns: "1" });

    const replayed = await upload(token, body);
    expect(replayed.status).toBe(401);
    expect(await replayed.json()).toMatchObject({ reason: "replayed-jti" });
  }, 30_000);
});

describe("the storage rollback boundary on PostgreSQL", () => {
  const hash = contentHashOf(new Uint8Array([1]));

  it("a failed statement in mutate undoes the boundary and commits the burn", async () => {
    const { db, database } = await openStorageHost();
    const coordinator = new StorageTransactionCoordinator(database);
    const failure = await coordinator
      .withHashMutationSavepoint(hash, {
        beforeSavepoint: async (txn) => {
          await burnJti(txn, "kept");
        },
        mutate: async (txn) => {
          await burnJti(txn, "undone");
          await txn.query("select 1 / 0");
        },
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({
      operation: "statement",
      sqlstate: "22012",
    });
    const burns = await db.pool.query("select jti from karst.storage_grant_jti order by jti");
    expect(burns.rows).toEqual([{ jti: "kept" }]);
  }, 30_000);

  it("a mutate that swallows a failed statement cannot commit", async () => {
    const { db, database } = await openStorageHost();
    const coordinator = new StorageTransactionCoordinator(database);
    const failure = await coordinator
      .withHashMutationSavepoint(hash, {
        beforeSavepoint: async (txn) => {
          await burnJti(txn, "burn");
        },
        mutate: async (txn) => {
          await txn.query("select 1 / 0").catch(() => undefined);
        },
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({
      operation: "rollback-boundary-release",
    });
    const burns = await db.pool.query("select jti from karst.storage_grant_jti");
    expect(burns.rows).toEqual([]);
    await coordinator.run(async (txn) => {
      expect(await selectObjectByHash(txn, hash)).toBeNull();
    });
  }, 30_000);
});
