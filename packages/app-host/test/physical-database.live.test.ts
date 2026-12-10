/** PostgreSQL conformance for the transaction-scoped physical database. */

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import { STORAGE_DDL } from "../src/storage/index.js";

import { DatabasePortRefusal, type DatabasePort } from "../src/database-port.js";
import {
  admitWorkerDatabasePacketArgs,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import {
  createApplicationPhysicalDatabaseBinder,
  createPhysicalDatabaseBinder,
  type ApplicationPhysicalDatabaseBinder,
  type PhysicalDatabase,
} from "../src/physical-database.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function qualified(schema: string, relation: string): string {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(relation)}`;
}

function entity(name: string, fields: Record<string, FieldSpec>): EntityStatement {
  return { stmt: "entity", name, fields };
}

function expectPhysicalFault(error: unknown, phase: string, reason: string): void {
  expect(error).toMatchObject({
    name: "PhysicalDatabaseError",
    code: "KST_DATABASE_EXECUTION_FAILED",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: { component: "physical-database", phase, reason },
    },
  });
}

const run = globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const parentEntityName = `T4Parent${run}`;
const childEntityName = `T4Child${run}`;
const parentTableName = parentEntityName.toLowerCase();
const childTableName = childEntityName.toLowerCase();
const trapSchemaName = `t4_trap_${run}`;
const parentPrimaryKey = `${parentTableName}_pkey`;
const parentUnique = `${parentTableName}_slug_unique`;
const childPrimaryKey = `${childTableName}_pkey`;
const childParentForeignKey = `${childTableName}_parent_reference_fk`;
const hostileUnique = `${parentTableName}_hostile_prose_${run}`;
const sleepFunction = `t4_sleep_${run}`;
const sleepTrigger = `t4_sleep_trigger_${run}`;
const applicationRequestId = `t5-request-${run}`;

const parent = entity(parentEntityName, {
  slug: { type: { kind: "string" }, unique: true },
  title: { type: { kind: "string" } },
  occurredAt: { type: { kind: "date" }, optional: true },
  enabled: { type: { kind: "boolean" }, optional: true },
  score: { type: { kind: "number" }, optional: true },
  payload: { type: { kind: "blob" }, optional: true },
});

const child = entity(childEntityName, {
  parent: { type: { kind: "reference", entity: parentEntityName } },
  label: { type: { kind: "string" }, optional: true },
});

const projection = projectShape([parent, child]);
const moduleAuthorityMap = Object.freeze(
  Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
);

let pool: pg.Pool;
let database: PostgresTestDatabase;
let port: DatabasePort;
let binder: ReturnType<typeof createPhysicalDatabaseBinder>;
let applicationBinder: ApplicationPhysicalDatabaseBinder;
/** Statements the port sent inside transactions, without transaction control. */
const statements: string[] = [];

async function countRows(relation: string, column?: string, value?: string): Promise<number> {
  const predicate = column === undefined ? "" : ` where ${quoteIdentifier(column)} = $1`;
  const params = value === undefined ? [] : [value];
  const result = await pool.query(`select count(*)::int as n from ${relation}${predicate}`, params);
  return Number(result.rows[0]?.n ?? 0);
}

async function sessionIdentity(): Promise<{ readonly pid: number; readonly path: string }> {
  const client = await pool.connect();
  try {
    const pidResult = await client.query("select pg_backend_pid() as pid");
    const pathResult = await client.query("show search_path");
    return {
      pid: Number(pidResult.rows[0]?.pid),
      path: String(pathResult.rows[0]?.search_path),
    };
  } finally {
    client.release();
  }
}

async function setInheritedTrapPath(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`set search_path to ${quoteIdentifier(trapSchemaName)}, public`);
  } finally {
    client.release();
  }
}

async function withPhysical<T>(work: (physical: PhysicalDatabase) => Promise<T>): Promise<T> {
  return port.transaction(async (session) => work(await binder.bind(session)));
}

async function authorizedPacket(query: ModuleDatabaseQuery): Promise<AuthorizedModulePacket> {
  let captured: AuthorizedModulePacket | undefined;
  const call = moduleDatabaseCapabilityCall({
    version: `v-live-${run}`,
    route: {
      envelope: {
        name: "liveDatabasePacket",
        effects: [
          { kind: "reads", subject: "db.*", tier: "envelope" },
          { kind: "writes", subject: "db.*", tier: "envelope" },
        ],
      },
    },
    serverTableEntities: moduleAuthorityMap,
    moduleAuthority: applicationBinder.moduleAuthority,
    query: (packet) => {
      captured = packet;
      return [];
    },
  });
  const args = admitWorkerDatabasePacketArgs(["db", "query"], [query], true);
  await call(["db", "query"], args);
  return captured!;
}

describe("transaction-scoped physical database on PostgreSQL", () => {
  beforeAll(async () => {
    database = await openPostgresTestDatabase({ max: 1 });
    pool = database.pool;
    await pool.query(renderKarstMetadataDdl());
    await pool.query(STORAGE_DDL);
    await pool.query(`create schema ${quoteIdentifier(trapSchemaName)}`);
    await pool.query(`
      create table ${qualified("public", parentTableName)} (
        "id" uuid not null,
        "slug" text,
        "title" text,
        "occurredAt" timestamptz,
        "enabled" boolean,
        "score" double precision,
        "payload" jsonb,
        constraint ${quoteIdentifier(parentPrimaryKey)} primary key ("id"),
        constraint ${quoteIdentifier(parentUnique)} unique ("slug")
      );
      create table ${qualified("public", childTableName)} (
        "id" uuid not null,
        "parent" uuid,
        "label" text,
        constraint ${quoteIdentifier(childPrimaryKey)} primary key ("id"),
        constraint ${quoteIdentifier(childParentForeignKey)} foreign key ("parent")
          references ${qualified("public", parentTableName)} ("id") on delete restrict
      );
      create index ${quoteIdentifier(`${childTableName}_parent_reference_idx`)}
        on ${qualified("public", childTableName)} ("parent");
      alter table ${qualified("public", parentTableName)}
        add constraint ${quoteIdentifier(hostileUnique)} unique ("title");
    `);
    await pool.query(`
      create table ${qualified(trapSchemaName, parentTableName)} (
        "id" uuid,
        "slug" text,
        "title" text,
        "occurredAt" timestamptz,
        "enabled" boolean,
        "score" double precision,
        "payload" jsonb,
        "trap_marker" text not null default 'trap'
      );
      create table ${qualified(trapSchemaName, "shape_registry")} (
        "entity" text not null,
        "ordinal" smallint not null,
        "contentId" text not null,
        "lsn" pg_lsn,
        "trap_marker" text not null default 'trap'
      );
    `);
    port = database.port((sql) => {
      if (sql === "begin" || sql === "commit" || sql === "rollback") return;
      statements.push(sql);
    });
    binder = createPhysicalDatabaseBinder(projection);
    applicationBinder = createApplicationPhysicalDatabaseBinder(projection, moduleAuthorityMap);
  }, 60_000);

  afterAll(async () => {
    if (pool === undefined) return;
    await pool
      .query(`delete from karst.shape_registry where "entity" = $1`, [parentEntityName])
      .catch(() => undefined);
    await pool
      .query(`delete from karst.request_records where "requestId" = $1`, [applicationRequestId])
      .catch(() => undefined);
    await pool
      .query(`drop schema ${quoteIdentifier(trapSchemaName)} cascade`)
      .catch(() => undefined);
    await pool
      .query(`drop table if exists ${qualified("public", childTableName)} cascade`)
      .catch(() => undefined);
    await pool
      .query(`drop table if exists ${qualified("public", parentTableName)} cascade`)
      .catch(() => undefined);
    await database.close().catch(() => undefined);
  }, 60_000);

  it("pins project DML to public, metadata to karst, and restores inherited search_path", async () => {
    const before = await sessionIdentity();
    await setInheritedTrapPath();
    const inherited = await sessionIdentity();
    expect(inherited.pid).toBe(before.pid);
    expect(inherited.path).toContain(trapSchemaName);

    const id = globalThis.crypto.randomUUID();
    await withPhysical(async (physical) => {
      await physical.insertEntity(parentEntityName, {
        id,
        slug: `path-${run}`,
        title: `public-${run}`,
      });
      await physical.recordShapeRegistry({
        entity: parentEntityName,
        ordinal: 1,
        contentId: `path-shape-${run}`,
        lsn: "0/1",
      });
    });

    const after = await sessionIdentity();
    expect(after.pid).toBe(inherited.pid);
    expect(after.path).toContain(trapSchemaName);
    expect(await countRows(qualified("public", parentTableName), "id", id)).toBe(1);
    expect(await countRows(qualified(trapSchemaName, parentTableName), "id", id)).toBe(0);
    expect(await countRows("karst.shape_registry", "entity", parentEntityName)).toBe(1);
    expect(
      await countRows(qualified(trapSchemaName, "shape_registry"), "entity", parentEntityName),
    ).toBe(0);
  });

  it("rolls back project and metadata writes together", async () => {
    const id = globalThis.crypto.randomUUID();
    const refusal = new Error("transaction must roll back");
    await expect(
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.insertEntity(parentEntityName, {
          id,
          slug: `rollback-${run}`,
          title: `rollback-title-${run}`,
        });
        await physical.recordShapeRegistry({
          entity: parentEntityName,
          ordinal: 2,
          contentId: `rollback-shape-${run}`,
          lsn: "0/1",
        });
        throw refusal;
      }),
    ).rejects.toBe(refusal);

    expect(await countRows(qualified("public", parentTableName), "id", id)).toBe(0);
    expect(await countRows("karst.shape_registry", "entity", parentEntityName)).toBe(1);
  });

  it("keeps date, boolean, number, JSON/blob codecs and zero/one result counts stable", async () => {
    const id = globalThis.crypto.randomUUID();
    const due = new Date("2042-02-03T04:05:06.789Z");
    const payload = {
      hash: "a".repeat(64),
      name: "résumé.bin",
      metadata: { unicode: "雪", nested: { values: [1, true, null] } },
    };

    const result = await withPhysical(async (physical) => {
      const inserted = await physical.insertEntity(parentEntityName, {
        id,
        slug: `codec-${run}`,
        title: `codec-title-${run}`,
        occurredAt: due,
        enabled: false,
        score: 12.5,
        payload,
      });
      const updated = await physical.updateEntity(parentEntityName, id, {
        enabled: true,
        score: 13.75,
      });
      const selected = await physical.selectEntityById(parentEntityName, id);
      const absentUpdate = await physical.updateEntity(
        parentEntityName,
        globalThis.crypto.randomUUID(),
        { score: 0 },
      );
      const deleted = await physical.deleteEntity(parentEntityName, id);
      const absentDelete = await physical.deleteEntity(parentEntityName, id);
      return { inserted, updated, selected, absentUpdate, deleted, absentDelete };
    });

    expect(result.inserted.affectedRows).toBe(1);
    expect(result.updated.affectedRows).toBe(1);
    expect(result.absentUpdate).toEqual({ rows: [], affectedRows: 0 });
    expect(result.deleted.affectedRows).toBe(1);
    expect(result.absentDelete).toEqual({ rows: [], affectedRows: 0 });
    expect(result.selected).toMatchObject({
      id,
      enabled: true,
      score: 13.75,
      payload,
    });
    expect(result.selected?.occurredAt).toBeInstanceOf(Date);
    expect((result.selected!.occurredAt as Date).toISOString()).toBe(due.toISOString());
  });

  it("maps the declared unique constraint to KST_UNIQUE_FIELD_CONFLICT and PK/unknown uniques to KST_DATABASE_EXECUTION_FAILED", async () => {
    const id = globalThis.crypto.randomUUID();
    const slug = `known-${run}`;
    const title = `known-title-${run}`;
    await withPhysical((physical) =>
      physical.insertEntity(parentEntityName, {
        id,
        slug,
        title,
      }),
    );

    const known = await withPhysical((physical) =>
      physical.insertEntity(parentEntityName, {
        id: globalThis.crypto.randomUUID(),
        slug,
        title: `known-other-title-${run}`,
      }),
    ).catch((error: unknown) => error);
    expect(known).toMatchObject({
      name: "PhysicalDatabaseError",
      code: "KST_UNIQUE_FIELD_CONFLICT",
      fault: "user",
      repair: {
        id: "deduplicate-values-and-retry",
        params: { entity: parentEntityName, field: "slug" },
      },
    });
    expect((known as Error).message).not.toMatch(/duplicate key|violates|detail|provider/i);

    const primaryKey = await withPhysical((physical) =>
      physical.insertEntity(parentEntityName, {
        id,
        slug: `pk-${run}`,
        title: `pk-title-${run}`,
      }),
    ).catch((error: unknown) => error);
    expectPhysicalFault(primaryKey, "translate", "primary-key-collision");
    expect((primaryKey as Error).message).not.toMatch(/duplicate key|violates|detail/i);

    const unknown = await withPhysical((physical) =>
      physical.insertEntity(parentEntityName, {
        id: globalThis.crypto.randomUUID(),
        slug: `unknown-${run}`,
        title,
      }),
    ).catch((error: unknown) => error);
    expectPhysicalFault(unknown, "translate", "unresolved-constraint");
    expect((unknown as Error).message).not.toContain(hostileUnique);
    expect((unknown as Error).message).not.toMatch(/duplicate key|violates|detail|hostile/i);
  });

  it("maps missing-reference insert and update directly from PostgreSQL 23503", async () => {
    const missingId = globalThis.crypto.randomUUID();
    const insertFailure = await withPhysical((physical) => {
      statements.length = 0;
      return physical.insertEntity(childEntityName, {
        id: globalThis.crypto.randomUUID(),
        parent: missingId,
        label: `orphan-${run}`,
      });
    }).catch((error: unknown) => error);
    expect(insertFailure).toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      fault: "user",
      repair: {
        id: "resolve-reference-constraint",
        params: {
          reason: "missing-target",
          sourceEntity: childEntityName,
          field: "parent",
          targetEntity: parentEntityName,
          targetId: missingId,
        },
      },
    });
    expect((insertFailure as Error).message).not.toMatch(
      /violates|detail|provider|missing-target/i,
    );
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(new RegExp(`^insert into "${childTableName}"`, "i"));
    expect(statements[0]).not.toMatch(/select|key share/i);

    const childId = globalThis.crypto.randomUUID();
    await withPhysical((physical) =>
      physical.insertEntity(childEntityName, {
        id: childId,
        parent: null,
        label: `update-me-${run}`,
      }),
    );
    const updateFailure = await withPhysical((physical) => {
      statements.length = 0;
      return physical.updateEntity(childEntityName, childId, { parent: missingId });
    }).catch((error: unknown) => error);
    expect(updateFailure).toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      fault: "user",
      repair: {
        id: "resolve-reference-constraint",
        params: {
          reason: "missing-target",
          sourceEntity: childEntityName,
          field: "parent",
          targetEntity: parentEntityName,
          targetId: missingId,
        },
      },
    });
    expect((updateFailure as Error).message).not.toMatch(
      /violates|detail|provider|missing-target/i,
    );
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(new RegExp(`^update "${childTableName}"`, "i"));
    expect(statements[0]).not.toMatch(/select|key share/i);
    expect(await countRows(qualified("public", childTableName), "id", childId)).toBe(1);
  });

  it("maps restrict-delete to KST_REFERENCE_CONSTRAINT_VIOLATED and refuses stale or unawaited module lifecycles", async () => {
    const parentId = globalThis.crypto.randomUUID();
    const childId = globalThis.crypto.randomUUID();
    let stale!: PhysicalDatabase;
    await port.transaction(async (session) => {
      stale = await binder.bind(session);
      await stale.insertEntity(parentEntityName, {
        id: parentId,
        slug: `restrict-${run}`,
        title: `restrict-title-${run}`,
      });
      await stale.insertEntity(childEntityName, {
        id: childId,
        parent: parentId,
        label: `restrict-child-${run}`,
      });
    });

    const staleFailure = await stale
      .selectEntityById(parentEntityName, parentId)
      .catch((error: unknown) => error);
    expectPhysicalFault(staleFailure, "session-scope", "session-refusal");

    const restrictFailure = await withPhysical((physical) => {
      statements.length = 0;
      return physical.deleteEntity(parentEntityName, parentId);
    }).catch((error: unknown) => error);
    expect(restrictFailure).toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      fault: "user",
      repair: {
        id: "resolve-reference-constraint",
        params: {
          reason: "restrict-delete",
          sourceEntity: childEntityName,
          field: "parent",
          targetEntity: parentEntityName,
          targetId: parentId,
        },
      },
    });
    expect((restrictFailure as Error).message).not.toMatch(/violates|detail|provider/i);
    // A binder without image shapes reads the retained registry before its first delete.
    const deletes = statements.filter((sql) => !sql.includes("karst.retained_storage"));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatch(new RegExp(`^delete from "${parentTableName}"`, "i"));
    expect(await countRows(qualified("public", parentTableName), "id", parentId)).toBe(1);
    expect(await countRows(qualified("public", childTableName), "id", childId)).toBe(1);

    await pool.query(`
      create function ${qualified("public", sleepFunction)}()
      returns trigger language plpgsql volatile as $$
      begin
        perform pg_sleep(0.1);
        return new;
      end;
      $$;
      create trigger ${quoteIdentifier(sleepTrigger)}
      before insert on ${qualified("public", parentTableName)}
      for each row execute function ${qualified("public", sleepFunction)}();
    `);
    try {
      const unawaitedId = globalThis.crypto.randomUUID();
      let escaped!: PhysicalDatabase;
      let write!: Promise<unknown>;
      const transaction = port.transaction(async (session) => {
        escaped = await binder.bind(session);
        write = escaped.insertEntity(parentEntityName, {
          id: unawaitedId,
          slug: `unawaited-${run}`,
          title: `unawaited-title-${run}`,
        });
      });
      const refusal = await transaction.catch((error: unknown) => error);
      expect(refusal).toMatchObject({
        name: "DatabasePortRefusal",
        kind: "unawaited-operation",
      });
      expect(refusal).toBeInstanceOf(DatabasePortRefusal);
      await expect(write).resolves.toMatchObject({ affectedRows: 1 });
      expect(await countRows(qualified("public", parentTableName), "id", unawaitedId)).toBe(0);
      const escapedFailure = await escaped
        .selectEntityById(parentEntityName, unawaitedId)
        .catch((error: unknown) => error);
      expectPhysicalFault(escapedFailure, "session-scope", "session-refusal");
    } finally {
      await pool
        .query(
          `drop trigger if exists ${quoteIdentifier(sleepTrigger)} on ${qualified("public", parentTableName)}`,
        )
        .catch(() => undefined);
      await pool
        .query(`drop function if exists ${qualified("public", sleepFunction)}()`)
        .catch(() => undefined);
    }
  });

  it("keeps application assembly locking, JSON metadata, identity, and rollback-boundary atomic", async () => {
    const parentId = globalThis.crypto.randomUUID();
    const rolledBackChildId = globalThis.crypto.randomUUID();
    const boundaryRefusal = new Error("bounded domain refusal");

    const result = await port.transaction(async (session) => {
      const physical = await applicationBinder.bind(session);
      await physical.insertEntity(parentEntityName, {
        id: parentId,
        slug: `application-${run}`,
        title: `application-title-${run}`,
      });
      const locked = await physical.selectEntityById(parentEntityName, parentId);
      await expect(
        physical.rollbackBoundary(async () => {
          await physical.insertEntity(childEntityName, {
            id: rolledBackChildId,
            parent: parentId,
            label: `rolled-back-${run}`,
          });
          throw boundaryRefusal;
        }),
      ).rejects.toBe(boundaryRefusal);
      await physical.appendRequestRecord({
        requestId: applicationRequestId,
        tenantId: `tenant-${run}`,
        route: "application-live",
        v: "v1",
        pins: { now: 17, grants: ["grant-a"] },
        meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
        outcome: "ok",
        argsHash: "a".repeat(64),
        capture: "full",
        args: { nested: { values: [1, true, null] } },
      });
      return {
        locked,
        txn: await physical.currentTransactionIdentity(),
      };
    });

    expect(result.locked?.id).toBe(parentId);
    expect(result.txn).toMatchObject({ kind: "pg-lsn" });
    expect(result.txn.value).toMatch(/^[0-9a-f]{16}$/);
    expect(await countRows(qualified("public", childTableName), "id", rolledBackChildId)).toBe(0);
    const request = await pool.query(
      `select "pins", "meters", "args" from karst.request_records where "requestId" = $1`,
      [applicationRequestId],
    );
    expect(request.rows).toEqual([
      {
        pins: { now: 17, grants: ["grant-a"] },
        meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
        args: { nested: { values: [1, true, null] } },
      },
    ]);
  });

  it("rejects a zero-parameter multi-statement without committing a partial write", async () => {
    const parentId = globalThis.crypto.randomUUID();
    await pool.query(
      `insert into ${qualified("public", parentTableName)} ("id", "slug", "title") values ($1, $2, $3)`,
      [parentId, `single-${run}`, `single-title-${run}`],
    );
    const multiStatement = await authorizedPacket({
      sql: `select 1; delete from ${qualified("public", parentTableName)} where "id" = '${parentId}'`,
      params: [],
      method: "all",
      reach: { reads: [`public.${parentTableName}`], writes: [] },
      operation: { kind: "select", metadataKind: "select" },
    });
    let refusal: unknown;
    await port.transaction(async (session) => {
      const physical = await applicationBinder.bind(session);
      try {
        await physical.executeAuthorized(multiStatement);
      } catch (error) {
        refusal = error;
      }
    });
    expect(refusal).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      repair: { params: { phase: "translate", reason: "vehicle-failure" } },
    });
    const verification = await pool.query(
      `select "id" from ${qualified("public", parentTableName)} where "id" = $1`,
      [parentId],
    );
    expect(verification.rows).toEqual([{ id: parentId }]);
  });
});
