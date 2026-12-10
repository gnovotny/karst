import type { EntityStatement } from "@karst/nf-core";
import { BLOB_GUARD_TRIGGER_NAMES, projectShape, type ActivationInput } from "@karst/db/shape";
import { LEDGER_SQL, STORAGE_DDL } from "../src/storage/index.js";
import { describe, expect, it } from "vitest";

import { createPGliteDatabasePort, type DatabasePort } from "../src/database-port.js";
import { createApplicationPhysicalDatabaseBinder } from "../src/physical-database.js";
import { runProductionProjectShapeLifecycle } from "../src/shape-activation.js";
import {
  createShapeDatabaseCleanupBinding,
  createShapeDatabaseTransactionBinding,
} from "../src/shape-database.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const ROW = "00000000-0000-8000-8000-000000000001";
const HASH = `sha256-${"a".repeat(64)}`;
const source: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: { type: { kind: "string" } },
    document: { type: { kind: "json" }, optional: true },
    payload: { type: { kind: "blob" }, optional: true },
  },
};

function activation(seq: number, prior?: ActivationInput): ActivationInput {
  const hex = seq.toString(16).padStart(32, "0");
  return {
    tenantId: "tenant-json-blob",
    moduleId: `module-${seq}`,
    acceptedSelector: {
      head: {
        sessionId: "json-blob",
        walEpoch: "epoch",
        seq,
        projectId: "npr2_b3:00000000000000000000000000000001",
      },
      acceptedRevisionId: `apr2_b3:${hex}`,
      acceptedRecordId: `aprr3_b3:${hex}`,
    },
    ...(prior === undefined
      ? {}
      : {
          expectedPriorActivation: {
            moduleId: prior.moduleId,
            acceptedSelector: prior.acceptedSelector,
          },
        }),
    shapes: [{ entity: "Task", ordinal: seq - 1, contentId: `task-${seq}` }],
  };
}

interface InventoryDatabase {
  query(sql: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  exec(sql: string): Promise<unknown>;
  port(observe?: (sql: string, params: readonly unknown[]) => void): DatabasePort;
  close(): Promise<void>;
}

async function openDatabase(kind: "PostgreSQL" | "PGlite"): Promise<InventoryDatabase> {
  if (kind === "PostgreSQL") return openPostgresTestDatabase();
  const database = await openFreshPGlite();
  return {
    query: (sql, params) => database.query(sql, params === undefined ? undefined : [...params]),
    exec: (sql) => database.exec(sql),
    port: (observe) =>
      createPGliteDatabasePort({
        query: (sql, params, options) => database.query(sql, params, options),
        transaction: (callback) =>
          database.transaction((tx) =>
            callback({
              query: (sql, params, options) => {
                observe?.(sql, params ?? []);
                return tx.query(sql, params, options);
              },
            }),
          ),
      }),
    close: () => database.close(),
  };
}

async function insertStoredRow(database: InventoryDatabase, port: DatabasePort): Promise<void> {
  const projection = projectShape([source]);
  await database.exec(STORAGE_DDL);
  await database.query(
    `insert into karst.storage_object
    (hash,"sizeBytes","contentType","uploaderPrincipal",state)
    values ($1,1,'application/octet-stream','owner','pending')`,
    [HASH],
  );
  await database.query(
    `insert into karst.storage_pending (principal,"pendingBytes") values ('owner',1)`,
  );
  const application = createApplicationPhysicalDatabaseBinder(
    projection,
    Object.freeze(
      Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
    ),
  );
  await port.transaction(async (session) => {
    const physical = await application.bind(session);
    await physical.executeStorageWriteBatch([
      {
        kind: "insert",
        entity: "Task",
        rowId: ROW,
        values: { title: "kept", document: { lines: [{ qty: 2 }] }, payload: { ref: HASH } },
        physicalBlobFields: ["payload"],
      },
    ]);
  });
}

describe.each(["PostgreSQL", "PGlite"] as const)(
  "%s declaration-owned JSON and blob inventory",
  (kind) => {
    it("restores only real blob guards and keeps JSON writes and durable blob refs separate", async () => {
      const database = await openDatabase(kind);
      try {
        const port = database.port();
        const projection = projectShape([source]);
        const shape = createShapeDatabaseTransactionBinding(port, projection);
        expect([...(await shape.bootstrap()).get("Task")!]).toEqual(["payload"]);
        await insertStoredRow(database, port);
        for (const trigger of BLOB_GUARD_TRIGGER_NAMES) {
          await database.query(`drop trigger "${trigger}" on public.task`);
        }
        const restarted = createShapeDatabaseTransactionBinding(
          database.port(),
          projectShape([source]),
        );
        expect([...(await restarted.convergeBlobGuards()).get("Task")!]).toEqual(["payload"]);
        await database.query(`update public.task set document=$1::jsonb where id=$2`, [
          JSON.stringify({ ref: HASH, nested: null }),
          ROW,
        ]);
        await expect(
          database.query(`update public.task set payload=null where id=$1`, [ROW]),
        ).rejects.toMatchObject({ code: "P0001" });
        expect((await database.query(`select document,payload from public.task`)).rows).toEqual([
          { document: { ref: HASH, nested: null }, payload: { ref: HASH } },
        ]);
        expect((await database.query(`select field,hash from karst.storage_ref`)).rows).toEqual([
          { field: "payload", hash: HASH },
        ]);
      } finally {
        await database.close();
      }
    }, 30_000);

    it("guards only declared blobs, keeps retained blob refs attached, and detaches them during cleanup", async () => {
      const database = await openDatabase(kind);
      try {
        const detachedFields: unknown[] = [];
        const port = database.port((sql, params) => {
          if (sql === LEDGER_SQL.detachRefsForRemovedField) detachedFields.push(params[1]);
        });
        const target: EntityStatement = { ...source, fields: { title: source.fields.title! } };
        const first = activation(1);
        const second = activation(2, first);
        const run = (entity: EntityStatement, input: ActivationInput) =>
          runProductionProjectShapeLifecycle({
            port,
            projection: projectShape([entity]),
            tenantId: input.tenantId,
            activeVersion: input.moduleId,
            activationInput: input,
            readVersionEntities: async (version) =>
              version === first.moduleId ? [source] : [target],
          });
        await run(source, first);
        await insertStoredRow(database, port);
        await expect(run(target, second)).resolves.toMatchObject({
          transaction: { kind: "pg-lsn" },
        });
        const restarted = createShapeDatabaseTransactionBinding(
          database.port(),
          projectShape([target]),
        );
        expect([...((await restarted.convergeBlobGuards()).get("Task") ?? [])]).toEqual([]);
        expect((await database.query(`select field,hash from karst.storage_ref`)).rows).toEqual([
          { field: "payload", hash: HASH },
        ]);
        expect((await database.query(`select document from public.task`)).rows).toEqual([
          { document: { lines: [{ qty: 2 }] } },
        ]);
        const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([target]));
        const [pending] = await cleanup.list();
        expect(pending?.columns).toEqual([
          { field: "document", physical: "document" },
          { field: "payload", physical: "payload" },
        ]);
        await database.query(
          `create view public.keep_document as select document from public.task`,
        );
        await expect(cleanup.cleanup(pending!)).rejects.toMatchObject({
          code: "KST_DATABASE_EXECUTION_FAILED",
        });
        expect((await database.query(`select field,hash from karst.storage_ref`)).rows).toEqual([
          { field: "payload", hash: HASH },
        ]);
        expect(
          (await database.query(`select state from karst.storage_object where hash=$1`, [HASH]))
            .rows,
        ).toEqual([{ state: "attached" }]);
        await database.query(`drop view public.keep_document`);
        detachedFields.length = 0;
        await expect(cleanup.cleanup(pending!)).resolves.toBe("completed");
        expect((await database.query(`select * from public.task`)).rows).toEqual([
          { id: ROW, title: "kept" },
        ]);
        expect(detachedFields).toEqual(["payload"]);
        expect((await database.query(`select field,hash from karst.storage_ref`)).rows).toEqual([]);
        expect(
          (await database.query(`select state from karst.storage_object where hash=$1`, [HASH]))
            .rows,
        ).toEqual([{ state: "orphaned" }]);
      } finally {
        await database.close();
      }
    }, 30_000);
  },
);
