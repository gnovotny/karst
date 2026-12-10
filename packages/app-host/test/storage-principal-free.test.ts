import { afterEach, expect, test } from "vitest";
import { generateKeyRow, MemorySigningKeyStore } from "../src/storage/signing-key.js";
import {
  STORAGE_DDL,
  StorageTransactionCoordinator,
  PgByteaStorageProvider,
  selectObjectByHash,
  selectPendingForUpdate,
  insertRef,
  transitionPendingToAttached,
  releasePendingBytes,
  executeLifecycleDelete,
  verifyGrant,
  type ContentHash,
} from "../src/storage/index.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { ServerHost } from "../src/host.js";
import { mintStorageGrant } from "../src/storage-grant-policy.js";
import { configFromEnv } from "../src/main.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const now = 1_700_000_000_000;
const secret = "principal-free-storage-test-secret-0000";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);

test("environment enables storage without composing auth", async () => {
  const cfg = configFromEnv({
    DATABASE_URL: "postgres://u:p@localhost:5432/db",
    TENANT_ID: "test",
    SERVER_HOST_AUTH_TOKEN: "test-perimeter",
    STORAGE_ENABLED: "1",
    AUTH_SECRET: secret,
    STORAGE_MAX_BYTES: "1000",
    STORAGE_MAX_OBJECTS: "100",
    STORAGE_MAX_FILE_BYTES: "100",
    STORAGE_PENDING_TTL_MS: "86400000",
    STORAGE_ORPHAN_GRACE_MS: "604800000",
    STORAGE_PENDING_FRACTION: "0.5",
  });
  expect(cfg.storageEnabled).toBe(true);
  expect(cfg.storageSigning).toBeDefined();
  await (cfg as typeof cfg & { authPool: { end(): Promise<void> } }).authPool.end();
});

const quota = {
  maxBytes: 64n,
  maxObjects: 10n,
  maxFileBytes: 32,
  pendingFraction: 0.5,
  pendingTtlMs: 86400000,
  orphanGraceMs: 604800000,
  grantTtlMs: 60000,
};

async function openAnonymousStorageHost(canRead: () => boolean) {
  const db = await openPostgresTestDatabase();
  cleanup.push(() => db.close());
  await db.exec(STORAGE_DDL);
  const store = new MemorySigningKeyStore();
  const key = await generateKeyRow("ES256", secret, now, null);
  await store.insertJwk(key);
  const storageDatabase = createPgDatabasePort(db.pool, {
    hostWritten: true,
  });
  const coordinator = new StorageTransactionCoordinator(storageDatabase);
  const host = new ServerHost({
    tenantId: "anonymous",
    artifactRoot: "/tmp/unused-principal-free",
    port: 0,
    pg: db.config,
    authToken: "test-perimeter",
    budgets: { allocPerRequest: 1000, residueDeadlineMs: 2000 },
    storageEnabled: true,
    storageDatabase,
    storageSigning: { store, secret },
    nowSource: () => now,
    storageNewJti: () => globalThis.crypto.randomUUID(),
    storageQuota: quota,
    storageCanReadReferencingRow: async () => canRead(),
  });
  await host.listen();
  cleanup.push(() => host.close());
  // Grants come from server code (`Storage.grantUpload`); mint one at the same chokepoint.
  const grant = async (accept = "image/png") =>
    (
      await mintStorageGrant({
        tenantId: "anonymous",
        principal: null,
        policy: { accept, maxBytes: 32 },
        quota,
        nowMs: now,
        jti: globalThis.crypto.randomUUID(),
        rows: [key],
        secret,
      })
    ).token;
  return { db, key, coordinator, grant, url: `http://127.0.0.1:${host.port()}` };
}

test("anonymous storage: one-time grant, token-only pending read, membrane, tenant cap and TTL", async () => {
  let canRead = true;
  let membraneReads = 0;
  const { db, key, coordinator, grant, url } = await openAnonymousStorageHost(() => {
    membraneReads += 1;
    return canRead;
  });
  const upload = (token: string, body: Buffer = png) =>
    fetch(`${url}/storage`, {
      method: "POST",
      headers: { "x-karst-grant": token, "content-type": "image/png" },
      body: new Uint8Array(body),
    });
  const token = await grant();
  expect(JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString())).not.toHaveProperty(
    "principal",
  );
  await expect(
    verifyGrant(token, [key], { tenant: "anonymous", principal: null, nowMs: now }),
  ).resolves.toMatchObject({ principal: null });
  await expect(
    verifyGrant(token, [key], { tenant: "other", principal: null, nowMs: now }),
  ).rejects.toMatchObject({ reason: "wrong-tenant" });
  await expect(
    verifyGrant(token, [key], { tenant: "anonymous", principal: "user", nowMs: now }),
  ).rejects.toMatchObject({ reason: "stripped-claim" });
  expect((await upload("invalid")).status).toBe(401);
  const uploaded = await upload(token);
  expect(uploaded.status).toBe(200);
  const hash = (await uploaded.json()).value.ref as ContentHash;
  expect((await upload(token)).status).toBe(401);
  expect((await selectObjectByHash(db, hash))?.uploaderPrincipal).toBeNull();
  expect((await fetch(`${url}/storage/${hash}`)).status).toBe(403);
  expect(
    (await fetch(`${url}/storage/${hash}`, { headers: { "x-karst-grant": await grant() } })).status,
  ).toBe(403);
  expect(
    (await fetch(`${url}/storage/${hash}`, { headers: { "x-karst-grant": token } })).status,
  ).toBe(200);
  // A second token shares the same tenant budget, not a new user or grant bucket.
  expect((await upload(await grant(), Buffer.concat([png, Buffer.from([1])]))).status).toBe(413);
  await coordinator.run(async (txn) => {
    expect((await selectPendingForUpdate(txn, null)).pendingBytes).toBe(16n);
    await insertRef(txn, { entity: "photos", rowId: "1", field: "image", hash });
    expect(await transitionPendingToAttached(txn, hash)).toBe(true);
    await releasePendingBytes(txn, null, 16n);
  });
  expect((await fetch(`${url}/storage/${hash}`)).status).toBe(200);
  expect(membraneReads).toBe(1);
  canRead = false;
  expect((await fetch(`${url}/storage/${hash}`)).status).toBe(403);
  const second = await upload(await grant(), Buffer.concat([png, Buffer.from([2])]));
  expect(second.status).toBe(200);
  const secondHash = (await second.json()).value.ref as ContentHash;
  const pending = (await selectObjectByHash(db, secondHash))!;
  const provider = new PgByteaStorageProvider({ client: db });
  expect(
    await executeLifecycleDelete(coordinator, pending, {
      provider,
      cutoffIso: new Date(now - 1).toISOString(),
    }),
  ).toBe("skipped");
  expect(
    await executeLifecycleDelete(coordinator, pending, {
      provider,
      cutoffIso: new Date(now + 86400000).toISOString(),
    }),
  ).toBe("deleted");
  await coordinator.run(async (txn) =>
    expect((await selectPendingForUpdate(txn, null)).pendingBytes).toBe(0n),
  );
});

test("a percent-encoded file name header is decoded before extension-based accept", async () => {
  const { grant, url } = await openAnonymousStorageHost(() => false);
  const upload = async (filename: string) =>
    fetch(`${url}/storage`, {
      method: "POST",
      headers: {
        "x-karst-grant": await grant(".png"),
        "content-type": "image/png",
        "x-karst-filename": filename,
      },
      body: new Uint8Array(png),
    });
  // "%2E" decodes to "."; only the decoded name ends with ".png".
  const encodedDot = await upload("photo%2Epng");
  expect(encodedDot.status).toBe(200);
  const encodedName = await upload(encodeURIComponent("Übersicht 図.png"));
  expect(encodedName.status).toBe(200);
  // Malformed encoding drops the name, so the extension rule fails closed.
  const malformed = await upload("bad%E0%A4%A.png");
  expect(malformed.status).toBe(415);
  expect(await malformed.json()).toMatchObject({ ok: false, reason: "grant-type-mismatch" });
});
