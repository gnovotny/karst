import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
/**
 * `/storage/*` journey on real ServerHost + PostgreSQL.
 * grant → upload → serve → attach → cascade → sweep.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  SIGNING_KEY_DDL,
  generateKeyRow,
  PgSigningKeyStore,
  type JwkRow,
} from "../src/storage/signing-key.js";
import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import {
  contentHashOf,
  executeLifecycleDelete,
  PgByteaStorageProvider,
  selectObjectByHash,
  STORAGE_DDL,
  StorageTransactionCoordinator,
  type ContentHash,
  type StorageObjectRow,
  type StorageTxn,
} from "../src/storage/index.js";

import { createPgDatabasePort, type DatabasePort } from "../src/database-port.js";
import { ServerHost } from "../src/host.js";
import { mintStorageGrant } from "../src/storage-grant-policy.js";
import type { RequestRecord } from "../src/record.js";
import type { StorageQuotaConfig } from "../src/storage-lane.js";
import type { ReleaseImageId } from "@karst/atlas";
import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import { createApplicationWriteStage } from "../src/application-write-stage.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const TENANT = "storage-journey-live";
const TENANT_BEARER = "storage-journey-shared-bearer-secret";
const AUTH_SECRET = "storage-journey-envelope-secret-000"; // 32+ bytes; never logged
const AUTH_NOW = 1_700_000_000_000; // 2023-11-14 — pinned injected clock

/** Quota generous enough that the journey never trips a limit; TTLs are unused here
 *  (the reclaim is a targeted orphan delete with a grace-elapsed cutoff). */
const QUOTA: StorageQuotaConfig = {
  maxBytes: 100_000_000n,
  maxObjects: 100_000n,
  maxFileBytes: 1_000_000,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  pendingFraction: 0.5,
  grantTtlMs: 900_000,
};

const STORAGE_CSP = "default-src 'none'; sandbox";

const STRING_FIELD: FieldSpec = { type: { kind: "string" } };
const BLOB_FIELD: FieldSpec = { type: { kind: "blob" }, optional: true };

/** PNG signature + a per-run random tail: sniffs image/png, unique hash per run. */
function freshPng(): Uint8Array {
  const sig = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ];
  const tail = new TextEncoder().encode(globalThis.crypto.randomUUID());
  return new Uint8Array([...sig, ...tail]);
}

function entity(name: string, fields: Record<string, FieldSpec>): EntityStatement {
  return { stmt: "entity", name, fields };
}

function requestRecord(requestId: string): RequestRecord {
  return {
    requestId,
    tenantId: TENANT,
    route: "/storage-journey",
    v: "v0",
    meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
    outcome: "ok",
    argsHash: "deadbeef",
  };
}

interface Resp {
  status: number;
  headers: Headers;
  buf: Buffer;
  text: string;
  json: unknown;
}

async function req(
  port: number,
  method: string,
  path: string,
  opts: { headers?: Record<string, string>; body?: Uint8Array } = {},
): Promise<Resp> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: opts.headers ?? {},
    body: opts.body === undefined ? undefined : Buffer.from(opts.body),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString("utf8");
  let json: unknown = undefined;
  if (text !== "") {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return { status: res.status, headers: res.headers, buf, text, json };
}

describe("storage-journey [PostgreSQL] grant → upload → serve → attach → cascade → sweep", () => {
  let database: PostgresTestDatabase;
  let pool: pg.Pool;
  let storageDatabase: DatabasePort;
  let client: pg.PoolClient; // dedicated connection for ledger reads + sweep
  let store: PgSigningKeyStore;
  let host: ServerHost;
  let artifactRoot: string;
  let port: number;
  let key: JwkRow;

  /** Every (entity,rowId) the private-serve membrane seam was asked about. */
  const membraneCalls: Array<{ entity: string; rowId: string }> = [];
  let canRead = true;

  beforeAll(async () => {
    database = await openPostgresTestDatabase();
    pool = database.pool;
    storageDatabase = createPgDatabasePort(pool, { hostWritten: true });

    await pool.query("create schema if not exists karst");
    await pool.query("create schema if not exists public");
    await pool.query(renderKarstMetadataDdl());
    await pool.query(SIGNING_KEY_DDL);
    await pool.query(STORAGE_DDL);

    // The isolated database starts empty; one dedicated connection runs ledger reads and sweep.
    client = await pool.connect();

    key = await generateKeyRow("EdDSA", AUTH_SECRET, AUTH_NOW, null);
    store = new PgSigningKeyStore(pool);
    await store.insertJwk(key);

    artifactRoot = await mkdtemp(join(tmpdir(), "storage-journey-live-"));
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot,
      port: 0,
      pg: database.config,
      authToken: TENANT_BEARER,
      budgets: {
        allocPerRequest: 100_000_000,
        residueDeadlineMs: 2000,
      },
      applicationDatabasePort: testApplicationDatabasePortForClient(
        pool as unknown as import("../src/write-stage.js").PgClient,
      ),
      nowSource: () => AUTH_NOW,
      storageEnabled: true,
      storageDatabase,
      storageQuota: QUOTA,
      storageNewJti: () => `jti-${globalThis.crypto.randomUUID()}`,
      storageSigning: { store, secret: AUTH_SECRET },
      // Records every ref it is asked about and answers `canRead`, so the journey proves the
      // attached serve consults storage_ref and not the grant.
      storageCanReadReferencingRow: async (entityName, rowId) => {
        membraneCalls.push({ entity: entityName, rowId });
        return canRead;
      },
    });
    await host.listen();
    port = host.port();
  }, 60_000);

  afterAll(async () => {
    // The isolated database is dropped on close; nothing inside it needs cleanup.
    await host?.close();
    client?.release();
    await database?.close();
    if (artifactRoot !== undefined) await rm(artifactRoot, { recursive: true, force: true });
  }, 60_000);

  it("mints a grant, streams an upload, attaches via write-stage, cascades, and reclaims", async () => {
    const png = freshPng();
    const hash = contentHashOf(png);

    // Per-run entity with two blob fields pointing at the same uploaded hash.
    const entityName = `StorageJourney${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const table = entityName.toLowerCase();
    const v0 = entity(entityName, { title: STRING_FIELD, cover: BLOB_FIELD, legacy: BLOB_FIELD });
    // Scenario setup; this journey exercises storage lifecycle, not schema generation.
    await client.query(`create table public."${table}" (
      "id" uuid not null,
      "title" text,
      "cover" jsonb,
      "legacy" jsonb,
      constraint "${table}_pkey" primary key ("id")
    )`);

    // ── grant ────────────────────────────────────────────────────────────────
    // Server code names the policy; mint at the same chokepoint
    // `Storage.grantUpload` uses. Admits BOTH png and jpeg so the upload can
    // declare one type while the bytes sniff as another — proving sniffed truth
    // sniffed-truth (the ledger stores the sniffed type, never the declaration).
    const { token: grant, claims: grantClaims } = await mintStorageGrant({
      tenantId: TENANT,
      principal: null,
      policy: { accept: "image/png,image/jpeg", maxBytes: 1_000_000 },
      quota: QUOTA,
      nowMs: AUTH_NOW,
      jti: `jti-${globalThis.crypto.randomUUID()}`,
      rows: [key],
      secret: AUTH_SECRET,
    });
    expect(grantClaims.allowedTypes).toEqual(["image/png", "image/jpeg"]);
    expect(grantClaims.maxBytes).toBe(1_000_000);

    // ── upload ───────────────────────────────────────────────────────────────
    // Declare image/jpeg (admitted by the grant) but send PNG bytes: the stored
    // contentType must be the SNIFFED image/png, never the declared image/jpeg.
    const upRes = await req(port, "POST", "/storage", {
      headers: {
        "x-karst-grant": grant,
        "content-type": "image/jpeg",
        "x-karst-filename": "cover.jpg",
      },
      body: png,
    });
    expect(upRes.status).toBe(200);
    const upBody = upRes.json as {
      ok: boolean;
      value: {
        ref: string;
        contentType: string;
        sizeBytes: number;
        deduplicated: boolean;
      };
    };
    expect(upBody.ok).toBe(true);
    expect(upBody.value.ref).toBe(hash);
    expect(upBody.value.contentType).toBe("image/png"); // sniffed truth (response)
    expect(upBody.value.deduplicated).toBe(false);
    expect(upBody.value.sizeBytes).toBe(png.byteLength);

    // Ledger truth: pending, contentType is the SNIFFED type in the
    // ledger (not merely echoed in the response), pending-byte charge booked, and
    // the singleton quota is exactly one object of this size.
    const afterUpload = await selectObjectByHash(client as unknown as StorageTxn, hash);
    expect(afterUpload?.state).toBe("pending");
    expect(afterUpload?.uploaderPrincipal).toBeNull();
    expect(afterUpload?.contentType).toBe("image/png");
    expect(await pendingBytesFor(client)).toBe(BigInt(png.byteLength));
    const quotaUploaded = await singletonQuota(client);
    expect(quotaUploaded.totalBytes).toBe(BigInt(png.byteLength));
    expect(quotaUploaded.objectCount).toBe(1n);

    // ── serve (pending → the upload token's holder only) ────────────────────────
    const servePendingOwner = await req(port, "GET", `/storage/${hash}`, {
      headers: { "x-karst-grant": grant },
    });
    expect(servePendingOwner.status).toBe(200);
    expect(Buffer.compare(servePendingOwner.buf, Buffer.from(png))).toBe(0);
    expect(servePendingOwner.headers.get("x-content-type-options")).toBe("nosniff");
    expect(servePendingOwner.headers.get("content-security-policy")).toBe(STORAGE_CSP);
    expect(servePendingOwner.headers.get("x-robots-tag")).toBe("none");
    expect(servePendingOwner.headers.get("cache-control")).toBe("private,no-store");
    expect(servePendingOwner.headers.get("etag")).toBe(`"${hash}"`);

    // Without the token a pending object is not readable.
    const servePendingAnon = await req(port, "GET", `/storage/${hash}`);
    expect(servePendingAnon.status).toBe(403);

    // ── attach (production application write stage — two refs on one hash) ──
    const binding = createApplicationDatabaseBindingCache().getOrCreate({
      releaseImageId: `b3:${"a".repeat(64)}` as ReleaseImageId,
      entities: [v0],
      serverTableEntities: undefined,
    });
    const writer = createApplicationWriteStage(database.port(), binding);
    const rowId = globalThis.crypto.randomUUID();
    const attachRequestId = `attach-${rowId}`;
    await writer.write(
      [
        {
          entity: entityName,
          op: "insert",
          targetId: rowId,
          values: { title: "journey", cover: { ref: hash }, legacy: { ref: hash } },
        },
      ],
      requestRecord(attachRequestId),
    );

    const refsAfterAttach = await refsForHash(client, hash);
    expect(refsAfterAttach).toHaveLength(2);
    expect(refsAfterAttach.map((r) => r.field).sort()).toEqual(["cover", "legacy"]);
    expect(
      refsAfterAttach.every((r) => r.entity === entityName && r.rowId === rowId && r.hash === hash),
    ).toBe(true);
    expect((await selectObjectByHash(client as unknown as StorageTxn, hash))?.state).toBe(
      "attached",
    );
    expect(await pendingBytesFor(client)).toBe(0n);

    // ── serve (attached → membrane) ────────────────────────────────────────────
    const serveAttached = await req(port, "GET", `/storage/${hash}`);
    expect(serveAttached.status).toBe(200);
    expect(Buffer.compare(serveAttached.buf, Buffer.from(png))).toBe(0);
    // The membrane was asked about the EXACT production-insert identity.
    expect(membraneCalls).toContainEqual({ entity: entityName, rowId });

    // Holding the upload token does not outrank a row read the membrane refuses.
    canRead = false;
    const serveRefused = await req(port, "GET", `/storage/${hash}`, {
      headers: { "x-karst-grant": grant },
    });
    expect(serveRefused.status).toBe(403);
    canRead = true;

    // Conditional + range on the authorized read.
    const conditional = await req(port, "GET", `/storage/${hash}`, {
      headers: { "if-none-match": `"${hash}"` },
    });
    expect(conditional.status).toBe(304);

    const ranged = await req(port, "GET", `/storage/${hash}`, {
      headers: { range: "bytes=0-3" },
    });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 0-3/${png.byteLength}`);
    expect(Buffer.compare(ranged.buf, Buffer.from(png.slice(0, 4)))).toBe(0);

    // ── cascade delete (production write stage drops last ref → orphaned) ─────
    const deleteRequestId = `delete-${rowId}`;
    await writer.write(
      [{ entity: v0.name, op: "delete", values: {}, targetId: rowId }],
      requestRecord(deleteRequestId),
    );

    expect(await refsForHash(client, hash)).toEqual([]);
    const afterDelete = await selectObjectByHash(client as unknown as StorageTxn, hash);
    expect(afterDelete?.state).toBe("orphaned");

    // ── sweep (targeted lifecycle delete = the per-object sweep body) ──────────
    // Production orphan stamps wall-clock now() (microsecond PG precision). A JS
    // toISOString() of that instant truncates µs and can miss the inclusive
    // orphanedAt <= cutoff guard. Derive a grace-elapsed cutoff from the DB
    // orphan timestamp with full microsecond precision (to_char), not JS Date.
    const candidate = afterDelete as StorageObjectRow;
    const cutoffRow = (
      await client.query(
        `select to_char(
           ("orphanedAt" + interval '1 second') at time zone 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
         ) as cutoff
         from karst.storage_object where hash = $1`,
        [hash],
      )
    ).rows[0];
    if (cutoffRow === undefined || cutoffRow["cutoff"] == null) {
      throw new Error("orphan cutoff: storage_object row missing after cascade");
    }
    const cutoffIso = String(cutoffRow["cutoff"]);
    const provider = new PgByteaStorageProvider({ client: client as unknown as StorageTxn });
    const swept = await executeLifecycleDelete(
      new StorageTransactionCoordinator(storageDatabase),
      candidate,
      {
        cutoffIso,
        provider,
      },
    );
    expect(swept).toBe("deleted");

    // Reclaimed: ledger row gone, bytes gone, quota back to ZERO absolute (the
    // database started empty, so this proves full reconciliation — not a
    // delta that a double-bump could hide), serve 404.
    expect(await selectObjectByHash(client as unknown as StorageTxn, hash)).toBeNull();
    expect(await provider.head(hash)).toBeNull();
    const quotaFinal = await singletonQuota(client);
    expect(quotaFinal.totalBytes).toBe(0n);
    expect(quotaFinal.objectCount).toBe(0n);

    const serveGone = await req(port, "GET", `/storage/${hash}`);
    expect(serveGone.status).toBe(404);
  }, 60_000);
});

/** The tenant's one pending bucket: a principal-free grant charges the empty principal. */
async function pendingBytesFor(client: pg.PoolClient): Promise<bigint> {
  const { rows } = await client.query(
    `select "pendingBytes"::text as p from karst.storage_pending where principal = ''`,
  );
  return rows[0] === undefined ? 0n : BigInt(String(rows[0]["p"]));
}

async function singletonQuota(
  client: pg.PoolClient,
): Promise<{ totalBytes: bigint; objectCount: bigint }> {
  const { rows } = await client.query(
    `select "totalBytes"::text as t, "objectCount"::text as c from karst.storage_quota where id = 'singleton'`,
  );
  const row = rows[0];
  if (row === undefined) throw new Error("storage quota singleton missing");
  return { totalBytes: BigInt(String(row["t"])), objectCount: BigInt(String(row["c"])) };
}

async function refsForHash(
  client: pg.PoolClient,
  hash: ContentHash,
): Promise<Array<{ entity: string; rowId: string; field: string; hash: string }>> {
  const { rows } = await client.query(
    `select entity, "rowId", field, hash from karst.storage_ref where hash = $1 order by field`,
    [hash],
  );
  return rows.map((row) => ({
    entity: String(row["entity"]),
    rowId: String(row["rowId"]),
    field: String(row["field"]),
    hash: String(row["hash"]),
  }));
}
