import type { EntityStatement } from "@karst/nf-core";
import { encodeTransportValue } from "@karst/server-operation";
import { mintInvocationId } from "@karst/server-operation/host";
import { Table } from "drizzle-orm";
import { projectShape, type ShapeProjection } from "@karst/db/shape";
import { assertContentHash, STORAGE_DDL } from "../src/storage/index.js";
import { describe, expect, it } from "vitest";

import {
  DatabasePortRefusal,
  createPgDatabasePort,
  type DatabasePort,
} from "../src/database-port.js";
import {
  admitWorkerDatabasePacketArgs,
  createModuleInsertPreparation,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseAuthority,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import {
  createApplicationPhysicalDatabaseBinder as createBoundApplicationPhysicalDatabaseBinder,
  createPhysicalDatabaseBinder,
  createShapePhysicalDatabaseBinder,
  type ExactApplicationWrite,
  type PhysicalDatabase,
} from "../src/physical-database.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const PARENT_ID = "00000000-0000-8000-8000-000000000001";
const TASK_ID = "00000000-0000-8000-8000-000000000002";
const OTHER_TASK_ID = "00000000-0000-8000-8000-000000000003";
const MISSING_ID = "00000000-0000-8000-8000-000000000099";

const ENTITIES: readonly EntityStatement[] = Object.freeze([
  Object.freeze({
    stmt: "entity" as const,
    name: "Parent",
    fields: Object.freeze({
      name: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
    }),
  }),
  Object.freeze({
    stmt: "entity" as const,
    name: "Task",
    fields: Object.freeze({
      title: Object.freeze({
        type: Object.freeze({ kind: "string" as const }),
        unique: true as const,
      }),
      parent: Object.freeze({
        type: Object.freeze({ kind: "reference" as const, entity: "Parent" }),
        optional: true as const,
      }),
      due: Object.freeze({
        type: Object.freeze({ kind: "date" as const }),
        optional: true as const,
      }),
      done: Object.freeze({
        type: Object.freeze({ kind: "boolean" as const }),
        optional: true as const,
      }),
      score: Object.freeze({
        type: Object.freeze({ kind: "number" as const }),
        optional: true as const,
      }),
      payload: Object.freeze({
        type: Object.freeze({ kind: "blob" as const }),
        optional: true as const,
      }),
    }),
  }),
]);

const DDL = `
  create schema karst;
  create table public.parent (
    id uuid constraint parent_pkey primary key,
    name text
  );
  create table public.task (
    id uuid constraint task_pkey primary key,
    title text,
    parent uuid,
    due timestamptz,
    done boolean,
    score double precision,
    payload jsonb,
    constraint task_parent_reference_fk foreign key (parent)
      references public.parent(id) on delete restrict
  );
  create unique index task_title_unique on public.task(title);
  create index task_parent_reference_idx on public.task(parent);
  create table karst.shape_registry (
    entity text not null,
    ordinal smallint not null,
    "contentId" text not null,
    lsn pg_lsn not null
  );
  create table karst.request_records (
    "requestId" text not null,
    "tenantId" text not null,
    "route" text not null,
    "v" text not null,
    "pins" jsonb,
    "meters" jsonb,
    "substrateTxn" jsonb,
    "outcome" text not null,
    "argsHash" text not null,
    "pin" jsonb,
    "capture" text,
    "tape" jsonb,
    "args" jsonb
  );
  create table karst.invocation_journal (
    "invocationId" text primary key,
    "phase" text not null,
    "maxFence" integer not null,
    "committedFence" integer,
    "encodedResult" text
  );
  create table karst.invocation_attempts (
    "invocationId" text not null references karst.invocation_journal ("invocationId"),
    "fence" integer not null,
    "status" text not null,
    primary key ("invocationId", "fence")
  );
`;

interface RealFixture {
  readonly database: PostgresTestDatabase;
  readonly port: DatabasePort;
  readonly statements: string[];
  readonly statementParameters: (readonly unknown[] | undefined)[];
}

async function realFixture(options: { readonly storage?: boolean } = {}): Promise<RealFixture> {
  const database = await openPostgresTestDatabase();
  await database.exec(DDL);
  if (options.storage === true) await database.exec(STORAGE_DDL);
  const statements: string[] = [];
  const statementParameters: (readonly unknown[] | undefined)[] = [];
  return {
    database,
    port: database.port((sql, params) => {
      if (sql === "begin" || sql === "commit" || sql === "rollback") return;
      statements.push(sql);
      statementParameters.push(params);
    }),
    statements,
    statementParameters,
  };
}

async function installTaskBlobGuard(fixture: RealFixture): Promise<void> {
  const projection = projectShape(ENTITIES);
  const binder = createShapePhysicalDatabaseBinder(projection, async () => {});
  await fixture.port.transaction(async (session) => {
    const physical = await binder.bind(session);
    await physical.maintenance.convergeBlobGuards();
  });
}

function pgLifecyclePort(
  statement: (
    sql: string,
    params: readonly unknown[],
  ) => Promise<{
    readonly rows: readonly unknown[];
    readonly rowCount?: number | null;
  }>,
): { readonly port: DatabasePort; readonly calls: string[] } {
  const calls: string[] = [];
  const port = createPgDatabasePort({
    async connect() {
      return {
        async query(query) {
          const sql = typeof query === "string" ? query : query.text;
          const params = typeof query === "string" ? [] : (query.values ?? []);
          calls.push(sql);
          return statement(sql, params);
        },
        release() {},
      };
    },
  });
  return { port, calls };
}

function expectPhysicalFault(value: unknown, phase: string, reason: string): void {
  expect(value).toMatchObject({
    name: "PhysicalDatabaseError",
    code: "KST_DATABASE_EXECUTION_FAILED",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: { component: "physical-database", phase, reason },
    },
  });
}

function binderForApplication(
  projection: ShapeProjection,
  authority: Readonly<Record<string, string>> = Object.freeze(
    Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
  ),
) {
  return createBoundApplicationPhysicalDatabaseBinder(projection, authority);
}

const createApplicationPhysicalDatabaseBinder = binderForApplication;

async function authorizedPacket(
  authority: Readonly<Record<string, string>>,
  moduleAuthority: ModuleDatabaseAuthority,
  query: ModuleDatabaseQuery,
): Promise<AuthorizedModulePacket> {
  let captured: AuthorizedModulePacket | undefined;
  const call = moduleDatabaseCapabilityCall({
    version: "v-authorized-packet",
    route: {
      envelope: {
        name: "databasePacket",
        effects: [
          ...(query.reach.reads.length === 0
            ? []
            : [{ kind: "reads" as const, subject: "db.*", tier: "envelope" as const }]),
          { kind: "writes", subject: "db.*", tier: "envelope" },
        ],
      },
    },
    serverTableEntities: authority,
    insertPreparation: createModuleInsertPreparation({
      mutationId: "physical-database-test",
      entities: ENTITIES,
      serverTableEntities: authority,
    }),
    moduleAuthority,
    query: (packet) => {
      captured = packet;
      return [];
    },
  });
  const args = admitWorkerDatabasePacketArgs(["db", "query"], [query], true);
  await call(["db", "query"], args);
  return captured!;
}

describe("transaction-scoped physical database", () => {
  it("reuses one canonical projection binding and creates a fresh narrow wrapper per transaction", async () => {
    const canonical = projectShape(ENTITIES);
    const observedTable = canonical.drizzleTables.Task!;
    const tableColumns = (
      Table as unknown as {
        readonly Symbol: { readonly Columns: symbol };
      }
    ).Symbol.Columns;
    const columnsDescriptor = Object.getOwnPropertyDescriptor(observedTable, tableColumns)!;
    let columnRosterReads = 0;
    Object.defineProperty(observedTable, tableColumns, {
      configurable: true,
      enumerable: columnsDescriptor.enumerable,
      get() {
        columnRosterReads += 1;
        return columnsDescriptor.value;
      },
    });
    const binder = createPhysicalDatabaseBinder(canonical);
    const readsAfterFirstFactory = columnRosterReads;
    const applicationBinder = binderForApplication(canonical);
    Object.defineProperty(observedTable, tableColumns, columnsDescriptor);
    expect(readsAfterFirstFactory).toBeGreaterThan(0);
    expect(columnRosterReads).toBe(readsAfterFirstFactory);
    expect(Object.isFrozen(applicationBinder)).toBe(true);
    const source = pgLifecyclePort(async () => ({ rows: [], rowCount: null }));
    const modules: PhysicalDatabase[] = [];

    for (let index = 0; index < 2; index += 1) {
      await source.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        modules.push(physical);
        expect(Object.isFrozen(physical)).toBe(true);
        expect(Object.keys(physical).sort()).toEqual([
          "appendChangeFacts",
          "compactChangeFactsThrough",
          "deleteEntity",
          "initializeChangeJournal",
          "insertEntity",
          "readChangeJournalHead",
          "recordShapeRegistry",
          "scanChangeFacts",
          "selectEntityById",
          "updateEntity",
        ]);
        await expect(binder.bind(session)).rejects.toMatchObject({
          code: "KST_DATABASE_EXECUTION_FAILED",
          repair: { params: { phase: "session-scope", reason: "session-refusal" } },
        });
      });
    }

    expect(modules[0]).not.toBe(modules[1]);
    expect(source.calls).toEqual([
      "begin",
      "SET LOCAL search_path = public",
      "commit",
      "begin",
      "SET LOCAL search_path = public",
      "commit",
    ]);
  });

  it("refuses forged, cloned, and stale authorized packets before another database call", async () => {
    const projection = projectShape(ENTITIES);
    const authorityA = Object.freeze(
      Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
    );
    const authorityB = Object.freeze({ ...authorityA });
    const binderA = createApplicationPhysicalDatabaseBinder(projection, authorityA);
    const binderB = createApplicationPhysicalDatabaseBinder(projection, authorityB);
    const binderSameMap = createApplicationPhysicalDatabaseBinder(projection, authorityA);
    await expect(
      authorizedPacket(authorityA, { ...binderA.moduleAuthority } as ModuleDatabaseAuthority, {
        sql: 'select "id" from "task"',
        params: [],
        method: "all",
        reach: { reads: ["public.task"], writes: [] },
        operation: { kind: "select", metadataKind: "select" },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    const packet = await authorizedPacket(authorityA, binderA.moduleAuthority, {
      sql: 'select "id" from "task"',
      params: [],
      method: "all",
      reach: { reads: ["public.task"], writes: [] },
      operation: { kind: "select", metadataKind: "select" },
    });
    const source = pgLifecyclePort(async () => ({ rows: [], rowCount: null }));

    await source.port.transaction(async (session) => {
      const physical = await binderB.bind(session);
      const callsAfterBind = source.calls.length;
      for (const candidate of [
        packet,
        { ...packet },
        Object.freeze({
          sql: packet.sql,
          params: packet.params,
          method: packet.method,
          reach: packet.reach,
          operation: packet.operation,
        }),
      ]) {
        await expect(
          physical.executeAuthorized(candidate as AuthorizedModulePacket),
        ).rejects.toSatisfy((error: unknown) => {
          expectPhysicalFault(error, "execute", "vehicle-failure");
          return true;
        });
        expect(source.calls).toHaveLength(callsAfterBind);
      }
    });
    await source.port.transaction(async (session) => {
      const physical = await binderSameMap.bind(session);
      const callsAfterBind = source.calls.length;
      await expect(physical.executeAuthorized(packet)).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { phase: "execute", reason: "vehicle-failure" } },
      });
      expect(source.calls).toHaveLength(callsAfterBind);
    });
  });

  it("refuses a mutable or projection-mismatched artifact map before claiming a session", () => {
    const projection = projectShape(ENTITIES);
    const exact = Object.fromEntries(
      projection.physicalToEntity.map((row) => [row.physical, row.entity]),
    );
    for (const authority of [
      exact,
      Object.freeze({ ...exact, "public.extra": "Extra" }),
      Object.freeze({ ...exact, "public.task": "Parent" }),
    ]) {
      let refusal: unknown;
      try {
        createApplicationPhysicalDatabaseBinder(projection, authority);
      } catch (error) {
        refusal = error;
      }
      expectPhysicalFault(refusal, "bind", "vehicle-failure");
    }
  });

  it("refuses hidden, accessor, symbolic, proxied, and non-data artifact authority", () => {
    const projection = projectShape(ENTITIES);
    const exact = Object.fromEntries(
      projection.physicalToEntity.map((row) => [row.physical, row.entity]),
    );
    const hidden = Object.freeze(
      Object.defineProperty({ ...exact }, "hidden", {
        value: "Extra",
        enumerable: false,
      }),
    );
    const accessor = Object.freeze(
      Object.defineProperty({}, "public.task", {
        get: () => "Task",
        enumerable: true,
      }),
    );
    const symbolic = Object.freeze({ ...exact, [Symbol("hidden")]: "Extra" });
    const proxied = new Proxy(Object.freeze({ ...exact }), {});
    const hiddenProjection = Object.freeze(
      Object.defineProperty({ ...projection }, "hidden", { value: true, enumerable: false }),
    ) as ShapeProjection;
    const accessorProjection = Object.freeze(
      Object.defineProperty({ ...projection }, "physicalToEntity", {
        get: () => projection.physicalToEntity,
        enumerable: true,
      }),
    ) as ShapeProjection;
    const symbolicProjection = Object.freeze({
      ...projection,
      [Symbol("hidden")]: true,
    }) as ShapeProjection;
    const proxiedProjection = new Proxy(projection, {}) as ShapeProjection;
    const nestedProxyProjection = Object.freeze({
      ...projection,
      physicalToEntity: new Proxy(projection.physicalToEntity, {}),
    }) as ShapeProjection;

    for (const [candidateProjection, authority] of [
      [projection, hidden],
      [projection, accessor],
      [projection, symbolic],
      [projection, proxied],
      [hiddenProjection, Object.freeze({ ...exact })],
      [accessorProjection, Object.freeze({ ...exact })],
      [symbolicProjection, Object.freeze({ ...exact })],
      [proxiedProjection, Object.freeze({ ...exact })],
      [nestedProxyProjection, Object.freeze({ ...exact })],
      [Object.freeze({ ...projection }) as ShapeProjection, Object.freeze({ ...exact })],
    ] as const) {
      let refusal: unknown;
      try {
        createApplicationPhysicalDatabaseBinder(candidateProjection, authority);
      } catch (error) {
        refusal = error;
      }
      expectPhysicalFault(refusal, "bind", "vehicle-failure");
    }
  });

  it("executes authorized positional and object rows and maps proven FK contexts on PostgreSQL", async () => {
    const fixture = await realFixture();
    const projection = projectShape(ENTITIES);
    const authority = Object.freeze(
      Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
    );
    const binder = createApplicationPhysicalDatabaseBinder(projection, authority);
    try {
      await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        const insertParent = await authorizedPacket(authority, binder.moduleAuthority, {
          sql: 'insert into "parent" ("id", "name") values ($1, $2) returning "id", "name"',
          params: [PARENT_ID, "parent"],
          method: "execute",
          reach: { reads: [], writes: ["public.parent"] },
          operation: {
            kind: "insert",
            metadataKind: "insert",
            physical: "public.parent",
            rawValues: { id: PARENT_ID, name: "parent" },
            values: { id: PARENT_ID, name: "parent" },
          },
        });
        const inserted = await physical.executeAuthorized(insertParent);
        expect(inserted).toEqual([{ id: PARENT_ID, name: "parent" }]);
        expect(Object.isFrozen(inserted)).toBe(true);
        expect(Object.isFrozen(inserted[0])).toBe(true);

        const selectParams = [PARENT_ID];
        const selectParent = await authorizedPacket(authority, binder.moduleAuthority, {
          sql: 'select "id", "name" from "parent" where "id" = $1',
          params: selectParams,
          method: "all",
          reach: { reads: ["public.parent"], writes: [] },
          operation: { kind: "select", metadataKind: "select" },
        });
        selectParams[0] = MISSING_ID;
        const selected = await physical.executeAuthorized(selectParent);
        expect(selected).toEqual([[PARENT_ID, "parent"]]);
        expect(Object.isFrozen(selected)).toBe(true);
        expect(Object.isFrozen(selected[0])).toBe(true);

        const missingReference = await authorizedPacket(authority, binder.moduleAuthority, {
          sql: 'insert into "task" ("id", "title", "parent") values ($1, $2, $3)',
          params: [TASK_ID, "missing", MISSING_ID],
          method: "execute",
          reach: { reads: [], writes: ["public.task"] },
          operation: {
            kind: "insert",
            metadataKind: "insert",
            physical: "public.task",
            rawValues: { id: TASK_ID, title: "missing", parent: MISSING_ID },
            values: { id: TASK_ID, title: "missing", parent: MISSING_ID },
          },
        });
        await expect(
          physical.rollbackBoundary(() => physical.executeAuthorized(missingReference)),
        ).rejects.toMatchObject({
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          repair: {
            params: {
              reason: "missing-target",
              sourceEntity: "Task",
              field: "parent",
              targetEntity: "Parent",
              targetId: MISSING_ID,
            },
          },
        });

        await physical.insertEntity("Task", {
          id: TASK_ID,
          title: "kept",
          parent: PARENT_ID,
        });
        const restrictDelete = await authorizedPacket(authority, binder.moduleAuthority, {
          sql: 'delete from "parent" where "id" = $1',
          params: [PARENT_ID],
          method: "execute",
          reach: { reads: [], writes: ["public.parent"] },
          operation: {
            kind: "delete",
            metadataKind: "delete",
            physical: "public.parent",
            targetId: PARENT_ID,
          },
        });
        await expect(
          physical.rollbackBoundary(() => physical.executeAuthorized(restrictDelete)),
        ).rejects.toMatchObject({
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          repair: { params: { reason: "restrict-delete", targetId: PARENT_ID } },
        });
      });
    } finally {
      await fixture.database.close();
    }
  });

  it("commits entity CRUD, codecs, and explicitly-qualified metadata together", async () => {
    const fixture = await realFixture();
    try {
      const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
      const due = new Date("2040-02-29T23:59:59.123Z");
      const payload = {
        sha256: "a".repeat(64),
        name: "résumé.bin",
        metadata: { unicode: "雪", nullable: null },
      };
      const result = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.insertEntity("Parent", { id: PARENT_ID, name: "parent" });
        const inserted = await physical.insertEntity("Task", {
          id: TASK_ID,
          title: "first",
          parent: PARENT_ID,
          due,
          done: false,
          score: 1.25,
          payload,
        });
        const updated = await physical.updateEntity("Task", TASK_ID, {
          done: true,
          score: 2.5,
        });
        const selected = await physical.selectEntityById("Task", TASK_ID);
        const absent = await physical.deleteEntity("Task", MISSING_ID);
        const metadata = await physical.recordShapeRegistry({
          entity: "Task",
          ordinal: 1,
          contentId: "shape-1",
          lsn: "0/1",
        });
        return { inserted, updated, selected, absent, metadata };
      });

      expect(result.inserted.affectedRows).toBe(1);
      expect(result.updated.affectedRows).toBe(1);
      expect(result.absent).toEqual({ rows: [], affectedRows: 0 });
      expect(result.selected).toMatchObject({
        id: TASK_ID,
        done: true,
        score: 2.5,
        payload,
      });
      expect(result.selected?.due).toBeInstanceOf(Date);
      expect((result.selected!.due as Date).toISOString()).toBe(due.toISOString());
      expect(result.metadata).toEqual({
        entity: "Task",
        ordinal: 1,
        contentId: "shape-1",
        lsn: "0/1",
      });
      expect(fixture.statements[0]).toBe("SET LOCAL search_path = public");
      expect(fixture.statements.some((sql) => /insert into "task"/i.test(sql))).toBe(true);
      expect(fixture.statements.some((sql) => /"karst"\."shape_registry"/i.test(sql))).toBe(true);
      expect(
        (await fixture.database.query("select count(*)::int as n from public.task")).rows,
      ).toEqual([{ n: 1 }]);
      expect(
        (await fixture.database.query("select count(*)::int as n from karst.shape_registry")).rows,
      ).toEqual([{ n: 1 }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("snapshots mutable write values synchronously before Drizzle or provider work", async () => {
    const fixture = await realFixture();
    try {
      const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
      const due = new Date("2041-01-02T03:04:05.678Z");
      const payload = { ref: "b".repeat(64), name: "before", nested: { values: [1, 2] } };
      const values = {
        id: TASK_ID,
        title: "captured",
        due,
        payload,
      };

      await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        const insertion = physical.insertEntity("Task", values);
        values.title = "mutated";
        due.setUTCFullYear(2099);
        payload.name = "after";
        payload.nested.values.push(3);
        await insertion;
      });

      const row = (
        await fixture.database.query<{
          title: string;
          due: Date;
          payload: unknown;
        }>("select title, due, payload from public.task where id = $1", [TASK_ID])
      ).rows[0]!;
      expect(row.title).toBe("captured");
      expect(new Date(row.due).toISOString()).toBe("2041-01-02T03:04:05.678Z");
      expect(row.payload).toEqual({
        ref: "b".repeat(64),
        name: "before",
        nested: { values: [1, 2] },
      });
    } finally {
      await fixture.database.close();
    }
  });

  it("rejects accessors, proxies, cycles, and exotic write values without observing them", async () => {
    const fixture = await realFixture();
    try {
      const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
      await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        fixture.statements.length = 0;
        let getterReads = 0;
        const accessor: Record<string, unknown> = { id: TASK_ID };
        Object.defineProperty(accessor, "title", {
          enumerable: true,
          get() {
            getterReads += 1;
            return "must-not-run";
          },
        });
        const accessorFailure = await physical
          .insertEntity("Task", accessor)
          .catch((error: unknown) => error);
        expectPhysicalFault(accessorFailure, "execute", "malformed-write-values");
        expect(getterReads).toBe(0);

        let proxyObservations = 0;
        const proxy = new Proxy(
          { id: TASK_ID, title: "proxy" },
          {
            get(target, key, receiver) {
              proxyObservations += 1;
              return Reflect.get(target, key, receiver);
            },
            ownKeys(target) {
              proxyObservations += 1;
              return Reflect.ownKeys(target);
            },
            getOwnPropertyDescriptor(target, key) {
              proxyObservations += 1;
              return Reflect.getOwnPropertyDescriptor(target, key);
            },
          },
        );
        const proxyFailure = await physical
          .insertEntity("Task", proxy)
          .catch((error: unknown) => error);
        expectPhysicalFault(proxyFailure, "execute", "malformed-write-values");
        expect(proxyObservations).toBe(0);

        const cycle: Record<string, unknown> = { id: TASK_ID, title: "cycle" };
        cycle.payload = cycle;
        expectPhysicalFault(
          await physical.insertEntity("Task", cycle).catch((error: unknown) => error),
          "execute",
          "malformed-write-values",
        );
        expectPhysicalFault(
          await physical
            .updateEntity("Task", TASK_ID, { payload: new Map() })
            .catch((error: unknown) => error),
          "execute",
          "malformed-write-values",
        );
        for (const hostile of [
          Object.create(Date.prototype),
          Object.create(Uint8Array.prototype),
          Object.create(ArrayBuffer.prototype),
        ] as readonly unknown[]) {
          expectPhysicalFault(
            await physical
              .updateEntity("Task", TASK_ID, { payload: hostile })
              .catch((error: unknown) => error),
            "execute",
            "malformed-write-values",
          );
        }
        expect(fixture.statements).toEqual([]);
      });
    } finally {
      await fixture.database.close();
    }
  });

  it("round-trips empty JSON and blob payload shapes", async () => {
    const fixture = await realFixture();
    try {
      const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
      const selected = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.insertEntity("Task", {
          id: TASK_ID,
          title: "empty-object",
          payload: {},
        });
        await physical.insertEntity("Task", {
          id: OTHER_TASK_ID,
          title: "empty-values",
          payload: { ref: "c".repeat(64), name: "", metadata: { object: {}, array: [] } },
        });
        return Promise.all([
          physical.selectEntityById("Task", TASK_ID),
          physical.selectEntityById("Task", OTHER_TASK_ID),
        ]);
      });
      expect(selected[0]?.payload).toEqual({});
      expect(selected[1]?.payload).toEqual({
        ref: "c".repeat(64),
        name: "",
        metadata: { object: {}, array: [] },
      });
    } finally {
      await fixture.database.close();
    }
  });

  it("refuses impossible returning cardinality as a malformed result, not an affected count", async () => {
    const source = pgLifecyclePort(async (sql) =>
      /^insert into "task"/i.test(sql)
        ? { rows: [[], []], rowCount: 2 }
        : { rows: [], rowCount: null },
    );
    const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
    const failure = await source.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.insertEntity("Task", { id: TASK_ID, title: "impossible" });
      })
      .catch((error: unknown) => error);

    expectPhysicalFault(failure, "decode-result", "malformed-result");
  });

  it("keeps malformed or unbranded one-level Drizzle causes closed", async () => {
    class UnbrandedPortRefusal extends DatabasePortRefusal {}
    const source = pgLifecyclePort(async (sql) => {
      if (/^insert into "task"/i.test(sql)) {
        const cause = new UnbrandedPortRefusal("statement-malformed") as DatabasePortRefusal & {
          cause?: unknown;
        };
        cause.cause = new DatabasePortRefusal("affected-count-malformed");
        throw cause;
      }
      return { rows: [], rowCount: null };
    });
    const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
    const unbranded = await source.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.insertEntity("Task", { id: TASK_ID, title: "closed" });
      })
      .catch((error: unknown) => error);
    expectPhysicalFault(unbranded, "translate", "unbranded-cause");

    const malformed = await pgLifecyclePort(async () => ({ rows: [], rowCount: null }))
      .port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.updateEntity("Task", TASK_ID, {});
      })
      .catch((error: unknown) => error);
    expectPhysicalFault(malformed, "execute", "malformed-wrapper");
  });

  it("maps malformed Drizzle metadata returning rows without inventing success", async () => {
    const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
    const malformed = pgLifecyclePort(async (sql) =>
      /shape_registry/i.test(sql)
        ? { rows: [["wrong"]], rowCount: null }
        : { rows: [], rowCount: null },
    );
    const wrongIdentity = await malformed.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.recordShapeRegistry({
          entity: "Task",
          ordinal: 1,
          contentId: "shape-wrong",
          lsn: "0/1",
        });
      })
      .catch((error: unknown) => error);
    expectPhysicalFault(wrongIdentity, "decode-result", "malformed-result");
  });

  it.each([
    { label: "negative", ordinal: -1 },
    { label: "malformed", ordinal: "not-an-ordinal" },
  ])("refuses a $label shape registry ordinal before it becomes authority", async ({ ordinal }) => {
    const source = pgLifecyclePort(async (sql) =>
      /from "karst"\."shape_registry"/i.test(sql)
        ? {
            rows: [
              {
                entity: "Task",
                ordinal,
                contentId: "task-corrupt",
                lsn: "0/1",
              },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 },
    );
    const projection = projectShape(ENTITIES);
    const binder = createShapePhysicalDatabaseBinder(projection, async () => {});
    const failure = await source.port
      .transaction(async (session) =>
        (await binder.bind(session)).catalog.readEntityRegistry("Task"),
      )
      .catch((error: unknown) => error);

    expectPhysicalFault(failure, "decode-result", "malformed-result");
  });

  it("binds a separate narrow application module and keeps SET LOCAL first", async () => {
    const source = pgLifecyclePort(async () => ({ rows: [], rowCount: null }));
    const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
    await source.port.transaction(async (session) => {
      const physical = await binder.bind(session);
      expect(Object.isFrozen(physical)).toBe(true);
      expect(Object.keys(physical).sort()).toEqual([
        "appendRequestRecord",
        "changeJournal",
        "currentTransactionIdentity",
        "deleteEntity",
        "entityReadable",
        "executeAuthorized",
        "executeStorageWriteBatch",
        "insertEntity",
        "lookupStorageObject",
        "lookupStorageRefs",
        "operationSavepoint",
        "rollbackBoundary",
        "selectEntityById",
        "selectEntityByIdForUpdate",
        "transactInvocationAttempt",
        "transactionAborted",
        "updateEntity",
      ]);
      await expect(
        createPhysicalDatabaseBinder(projectShape(ENTITIES)).bind(session),
      ).rejects.toMatchObject({
        repair: { params: { phase: "session-scope", reason: "session-refusal" } },
      });
    });
    expect(source.calls.slice(0, 2)).toEqual(["begin", "SET LOCAL search_path = public"]);
  });

  it("round-trips application metadata as logical JSON", async () => {
    const fixture = await realFixture();
    try {
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const outcome = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.appendRequestRecord({
          requestId: "request-1",
          tenantId: "tenant-1",
          route: "metadata-demo",
          v: "v1",
          pins: { now: 42, grants: ["grant-1"] },
          meters: { fuelUsed: 3, allocUnits: 4, wallMs: 5 },
          outcome: "ok",
          argsHash: "a".repeat(64),
          capture: "full",
          args: { nested: { values: [1, true, null] } },
        });
        await physical.appendRequestRecord({
          requestId: "request-null",
          tenantId: "tenant-1",
          route: "capture-null",
          v: "v1",
          meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
          outcome: "ok",
          argsHash: "0".repeat(64),
          capture: "full",
          args: null,
        });
        return { txn: await physical.currentTransactionIdentity() };
      });
      expect(outcome.txn).toMatchObject({ kind: "pg-lsn" });
      expect(outcome.txn.value).toMatch(/^[0-9a-f]{16}$/);
      const record = (
        await fixture.database.query<{
          pins: unknown;
          meters: unknown;
          args: unknown;
        }>(
          `select "pins", "meters", "args" from karst.request_records where "requestId" = 'request-1'`,
        )
      ).rows[0]!;
      expect(record).toEqual({
        pins: { now: 42, grants: ["grant-1"] },
        meters: { fuelUsed: 3, allocUnits: 4, wallMs: 5 },
        args: { nested: { values: [1, true, null] } },
      });
      const nulls = (
        await fixture.database.query<{
          pinsIsNull: boolean;
          argsIsNull: boolean;
          argsType: string;
        }>(
          `select "pins" is null as "pinsIsNull", "args" is null as "argsIsNull", jsonb_typeof("args") as "argsType" from karst.request_records where "requestId" = 'request-null'`,
        )
      ).rows[0]!;
      expect(nulls).toEqual({ pinsIsNull: true, argsIsNull: false, argsType: "null" });
    } finally {
      await fixture.database.close();
    }
  });

  it("rolls domain work back to the application boundary and commits its disposition", async () => {
    const fixture = await realFixture();
    try {
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const refusal = new Error("domain refusal");
      await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await expect(
          physical.rollbackBoundary(async () => {
            await physical.insertEntity("Task", { id: TASK_ID, title: "rolled-back" });
            throw refusal;
          }),
        ).rejects.toBe(refusal);
        await physical.appendRequestRecord({
          requestId: "request-refused",
          tenantId: "tenant-1",
          route: "write",
          v: "v1",
          meters: { fuelUsed: 0, allocUnits: 0, wallMs: 1 },
          outcome: { rejected: "KST_ANONYMOUS_REQUEST_REFUSED" },
          argsHash: "d".repeat(64),
        });
      });
      expect((await fixture.database.query(`select * from public.task`)).rows).toEqual([]);
      expect(
        (
          await fixture.database.query<{ outcome: string }>(
            `select "outcome" from karst.request_records`,
          )
        ).rows,
      ).toEqual([{ outcome: "rejected:KST_ANONYMOUS_REQUEST_REFUSED" }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("joins invocation domain work and its durable attempt outcome on real PostgreSQL", async () => {
    const fixture = await realFixture();
    const committedId = mintInvocationId("inv:physical-commit");
    const rolledBackId = mintInvocationId("inv:physical-rollback");
    const encoded = encodeTransportValue({ id: PARENT_ID });
    if (!encoded.ok) throw new Error("test result must encode");
    try {
      for (const invocationId of [committedId, rolledBackId]) {
        await fixture.database.query(
          `insert into karst.invocation_journal
             ("invocationId", "phase", "maxFence") values ($1, 'attempting', 1)`,
          [String(invocationId)],
        );
        await fixture.database.query(
          `insert into karst.invocation_attempts
             ("invocationId", "fence", "status") values ($1, 1, 'open')`,
          [String(invocationId)],
        );
      }

      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const committed = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.transactInvocationAttempt(committedId, 1, async () => {
          await physical.insertEntity("Parent", {
            id: PARENT_ID,
            name: "committed",
          });
          return { kind: "commit", encodedResult: encoded.encoded };
        });
      });
      const rolledBack = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.transactInvocationAttempt(rolledBackId, 1, async () => {
          await physical.insertEntity("Task", {
            id: TASK_ID,
            title: "rolled-back",
          });
          return { kind: "rollback" };
        });
      });

      expect(committed).toEqual({
        result: {
          ok: true,
          value: { kind: "committed", encodedResult: encoded.encoded },
        },
        rollbackOuter: false,
      });
      expect(rolledBack).toEqual({
        result: { ok: true, value: { kind: "rolled-back" } },
        rollbackOuter: false,
      });
      expect(
        (await fixture.database.query(`select id from public.parent order by id`)).rows,
      ).toEqual([{ id: PARENT_ID }]);
      expect((await fixture.database.query(`select id from public.task order by id`)).rows).toEqual(
        [],
      );
      expect(
        (
          await fixture.database.query(
            `select "invocationId", "phase", "committedFence", "encodedResult"
           from karst.invocation_journal order by "invocationId"`,
          )
        ).rows,
      ).toEqual([
        {
          invocationId: String(committedId),
          phase: "committed",
          committedFence: 1,
          encodedResult: encoded.encoded,
        },
        {
          invocationId: String(rolledBackId),
          phase: "attempting",
          committedFence: null,
          encodedResult: null,
        },
      ]);
      expect(
        (
          await fixture.database.query(
            `select "invocationId", "status"
           from karst.invocation_attempts order by "invocationId"`,
          )
        ).rows,
      ).toEqual([
        { invocationId: String(committedId), status: "committed" },
        { invocationId: String(rolledBackId), status: "rolled-back" },
      ]);
    } finally {
      await fixture.database.close();
    }
  });

  it("joins sorted storage locks, project DML, refs, pending release and object states on real PostgreSQL", async () => {
    const fixture = await realFixture({ storage: true });
    const addedHash = assertContentHash(`sha256-${"a".repeat(64)}`);
    const secondAddedHash = assertContentHash(`sha256-${"b".repeat(64)}`);
    const removedHash = assertContentHash(`sha256-${"f".repeat(64)}`);
    try {
      await fixture.database.query(
        `insert into public.task (id, title, payload)
           values
             ($1, 'before', $2::jsonb),
             ($3, 'second', null)`,
        [TASK_ID, JSON.stringify({ ref: removedHash }), OTHER_TASK_ID],
      );
      await fixture.database.query(
        `insert into karst.storage_object
           (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
         values
           ($1, 5, 'application/octet-stream', 'old-uploader', 'attached'),
           ($2, 7, 'application/octet-stream', 'new-uploader', 'pending'),
           ($3, 11, 'application/octet-stream', 'z-uploader', 'pending')`,
        [removedHash, addedHash, secondAddedHash],
      );
      await fixture.database.query(
        `insert into karst.storage_ref (entity, "rowId", field, hash)
         values ('Task', $1, 'payload', $2)`,
        [TASK_ID, removedHash],
      );
      await fixture.database.query(
        `insert into karst.storage_pending (principal, "pendingBytes")
         values ('z-uploader', 11), ('new-uploader', 7)`,
      );
      await fixture.database.query(
        `update karst.storage_quota
            set "totalBytes" = 23, "objectCount" = 3
        where id = 'singleton'`,
      );
      await installTaskBlobGuard(fixture);

      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        const results = await physical.executeStorageWriteBatch([
          {
            kind: "update",
            entity: "Task",
            rowId: OTHER_TASK_ID,
            values: { payload: { ref: secondAddedHash, name: "second.bin" } },
            physicalBlobFields: ["payload"],
          },
          {
            kind: "update",
            entity: "Task",
            rowId: TASK_ID,
            values: { payload: { ref: addedHash } },
            physicalBlobFields: ["payload"],
          },
        ]);
        expect(results.map((result) => result.affectedRows)).toEqual([1, 1]);
        expect(results.every(Object.isFrozen)).toBe(true);
      });

      const rowLocks = fixture.statements.flatMap((sql, index) =>
        /select .* from "task".*for update/i.test(sql)
          ? [fixture.statementParameters[index]?.[0]]
          : [],
      );
      expect(rowLocks).toEqual([TASK_ID, OTHER_TASK_ID]);
      const lockParams = fixture.statements.flatMap((sql, index) =>
        sql === "select pg_advisory_xact_lock(hashtext($1))"
          ? [fixture.statementParameters[index]]
          : [],
      );
      expect(lockParams.slice(0, 3)).toEqual([[addedHash], [secondAddedHash], [removedHash]]);
      const objectRead = fixture.statements.indexOf(
        `select hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt" from karst.storage_object where hash = $1`,
      );
      const principalLock = fixture.statements.indexOf(
        `select principal, "pendingBytes" from karst.storage_pending where principal = $1 for update`,
      );
      const principalLockParams = fixture.statements.flatMap((sql, index) =>
        sql ===
        `select principal, "pendingBytes" from karst.storage_pending where principal = $1 for update`
          ? [fixture.statementParameters[index]]
          : [],
      );
      const projectWrite = fixture.statements.findIndex((sql) => /^update "task"/i.test(sql));
      const firstRowLock = fixture.statements.findIndex((sql) =>
        /select .* from "task".*for update/i.test(sql),
      );
      const firstRefRead = fixture.statements.indexOf(
        `select entity, "rowId", field, hash from karst.storage_ref where entity = $1 and "rowId" = $2`,
      );
      const firstHashLock = fixture.statements.indexOf(
        "select pg_advisory_xact_lock(hashtext($1))",
      );
      expect(firstRowLock).toBeLessThan(firstRefRead);
      expect(firstRefRead).toBeLessThan(firstHashLock);
      expect(objectRead).toBeLessThan(principalLock);
      expect(principalLock).toBeLessThan(projectWrite);
      expect(principalLockParams).toEqual([["new-uploader"], ["z-uploader"]]);

      const permitIndexes = fixture.statements.flatMap((sql, index) =>
        sql === `select set_config('karst.storage_blob_write', $1, true)` ? [index] : [],
      );
      const resetIndexes = fixture.statements.flatMap((sql, index) =>
        sql === `select set_config('karst.storage_blob_write', '', true)` ? [index] : [],
      );
      const writeIndexes = fixture.statements.flatMap((sql, index) =>
        /^update "task"/i.test(sql) ? [index] : [],
      );
      expect(permitIndexes).toHaveLength(2);
      expect(resetIndexes).toHaveLength(2);
      expect(writeIndexes).toHaveLength(2);
      for (let index = 0; index < 2; index += 1) {
        expect(permitIndexes[index]).toBeLessThan(writeIndexes[index]!);
        expect(writeIndexes[index]).toBeLessThan(resetIndexes[index]!);
      }

      expect(
        (
          await fixture.database.query(
            `select entity, "rowId", field, hash
           from karst.storage_ref order by "rowId"`,
          )
        ).rows,
      ).toEqual([
        {
          entity: "Task",
          rowId: TASK_ID,
          field: "payload",
          hash: addedHash,
        },
        {
          entity: "Task",
          rowId: OTHER_TASK_ID,
          field: "payload",
          hash: secondAddedHash,
        },
      ]);
      expect(
        (
          await fixture.database.query(
            `select hash, state, "orphanedAt" is not null as orphaned
           from karst.storage_object order by hash`,
          )
        ).rows,
      ).toEqual([
        { hash: addedHash, state: "attached", orphaned: false },
        { hash: secondAddedHash, state: "attached", orphaned: false },
        { hash: removedHash, state: "orphaned", orphaned: true },
      ]);
      expect(
        (
          await fixture.database.query(
            `select "pendingBytes"::text as pending
           from karst.storage_pending order by principal`,
          )
        ).rows,
      ).toEqual([{ pending: "0" }, { pending: "0" }]);
      expect(
        (
          await fixture.database.query(
            `select "totalBytes"::text as bytes, "objectCount"::text as objects
           from karst.storage_quota where id = 'singleton'`,
          )
        ).rows,
      ).toEqual([{ bytes: "23", objects: "3" }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("rolls back the project write and returns KST_STORAGE_OBJECT_MISSING when an added object is absent", async () => {
    const fixture = await realFixture({ storage: true });
    const missingHash = assertContentHash(`sha256-${"b".repeat(64)}`);
    try {
      await installTaskBlobGuard(fixture);
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const failure = await fixture.port
        .transaction(async (session) => {
          const physical = await binder.bind(session);
          await physical.executeStorageWriteBatch([
            {
              kind: "insert",
              entity: "Task",
              rowId: TASK_ID,
              values: {
                title: "must-roll-back",
                payload: { ref: missingHash },
              },
              physicalBlobFields: ["payload"],
            },
          ]);
        })
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        name: "ApplicationStorageError",
        code: "KST_STORAGE_OBJECT_MISSING",
        fault: "user",
        repair: {
          id: "reupload-or-correct-blob-ref",
          params: { hash: missingHash, reason: "object-missing" },
        },
      });
      expect((await fixture.database.query(`select id from public.task`)).rows).toEqual([]);
      expect((await fixture.database.query(`select hash from karst.storage_ref`)).rows).toEqual([]);
    } finally {
      await fixture.database.close();
    }
  });

  it("rolls back a pending attach and returns KST_STORAGE_SWEEPER_FAILED when pending bytes cannot be released", async () => {
    const fixture = await realFixture({ storage: true });
    const hash = assertContentHash(`sha256-${"c".repeat(64)}`);
    try {
      await fixture.database.query(
        `insert into karst.storage_object
           (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
         values ($1, 7, 'application/octet-stream', 'uploader', 'pending')`,
        [hash],
      );
      await fixture.database.query(
        `insert into karst.storage_pending (principal, "pendingBytes")
         values ('uploader', 3)`,
      );
      await installTaskBlobGuard(fixture);
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const failure = await fixture.port
        .transaction(async (session) => {
          const physical = await binder.bind(session);
          await physical.executeStorageWriteBatch([
            {
              kind: "insert",
              entity: "Task",
              rowId: TASK_ID,
              values: {
                title: "must-roll-back",
                payload: { ref: hash },
              },
              physicalBlobFields: ["payload"],
            },
          ]);
        })
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        name: "ApplicationStorageError",
        code: "KST_STORAGE_SWEEPER_FAILED",
        fault: "system",
        repair: { id: "report-system-fault" },
      });
      expect((await fixture.database.query(`select id from public.task`)).rows).toEqual([]);
      expect((await fixture.database.query(`select hash from karst.storage_ref`)).rows).toEqual([]);
      expect(
        (
          await fixture.database.query(`select state from karst.storage_object where hash = $1`, [
            hash,
          ])
        ).rows,
      ).toEqual([{ state: "pending" }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("refuses stale physical blob inventory through the installed database guard", async () => {
    const fixture = await realFixture({ storage: true });
    const hash = assertContentHash(`sha256-${"d".repeat(64)}`);
    try {
      await fixture.database.query(
        `insert into karst.storage_object
           (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
         values ($1, 1, 'application/octet-stream', 'uploader', 'pending')`,
        [hash],
      );
      await fixture.database.query(
        `insert into karst.storage_pending (principal, "pendingBytes") values ('uploader', 1)`,
      );
      await installTaskBlobGuard(fixture);
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const failure = await fixture.port
        .transaction(async (session) => {
          const physical = await binder.bind(session);
          return physical.executeStorageWriteBatch([
            {
              kind: "insert",
              entity: "Task",
              rowId: TASK_ID,
              values: { title: "stale", payload: { ref: hash } },
              physicalBlobFields: ["payload", "stale"],
            },
          ]);
        })
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        reason: "blob-inventory-mismatch",
      });
      expect((await fixture.database.query(`select id from public.task`)).rows).toEqual([]);
      expect((await fixture.database.query(`select hash from karst.storage_ref`)).rows).toEqual([]);
    } finally {
      await fixture.database.close();
    }
  });

  it("rejects non-canonical blob values before project DML", async () => {
    const source = pgLifecyclePort(async () => ({ rows: [], rowCount: 0 }));
    const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
    const failure = await source.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.executeStorageWriteBatch([
          {
            kind: "insert",
            entity: "Task",
            rowId: TASK_ID,
            values: { title: "wrong", payload: { hash: `sha256-${"e".repeat(64)}` } },
            physicalBlobFields: ["payload"],
          },
        ]);
      })
      .catch((error: unknown) => error);

    expectPhysicalFault(failure, "execute", "malformed-write-values");
    expect(source.calls.some((sql) => /^insert into "task"/i.test(sql))).toBe(false);
  });

  it("refuses missing or wrong authoritative refs instead of changing the app row", async () => {
    const fixture = await realFixture({ storage: true });
    const rowHash = assertContentHash(`sha256-${"1".repeat(64)}`);
    const wrongHash = assertContentHash(`sha256-${"2".repeat(64)}`);
    try {
      await fixture.database.query(
        `insert into public.task (id, title, payload) values ($1, 'before', $2::jsonb)`,
        [TASK_ID, JSON.stringify({ ref: rowHash })],
      );
      await installTaskBlobGuard(fixture);
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const update = async (title: string): Promise<unknown> =>
        fixture.port
          .transaction(async (session) => {
            const physical = await binder.bind(session);
            return physical.executeStorageWriteBatch([
              {
                kind: "update",
                entity: "Task",
                rowId: TASK_ID,
                values: { title },
                physicalBlobFields: ["payload"],
              },
            ]);
          })
          .catch((error: unknown) => error);

      await expect(update("missing-ref")).resolves.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
      });
      await fixture.database.query(
        `insert into karst.storage_object
           (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
         values ($1, 1, 'application/octet-stream', 'uploader', 'attached')`,
        [wrongHash],
      );
      await fixture.database.query(
        `insert into karst.storage_ref (entity, "rowId", field, hash)
         values ('Task', $1, 'payload', $2)`,
        [TASK_ID, wrongHash],
      );
      await expect(update("wrong-ref")).resolves.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
      });
      expect(
        (
          await fixture.database.query(`select title, payload from public.task where id = $1`, [
            TASK_ID,
          ])
        ).rows,
      ).toEqual([{ title: "before", payload: { ref: rowHash } }]);
      expect(
        (
          await fixture.database.query(
            `select hash from karst.storage_ref where entity = 'Task' and "rowId" = $1`,
            [TASK_ID],
          )
        ).rows,
      ).toEqual([{ hash: wrongHash }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("keeps malformed storage lock results closed as KST_DATABASE_EXECUTION_FAILED", async () => {
    const hash = assertContentHash(`sha256-${"d".repeat(64)}`);
    const source = pgLifecyclePort(async () => ({ rows: [], rowCount: null }));
    const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
    const failure = await source.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.executeStorageWriteBatch([
          {
            kind: "insert",
            entity: "Task",
            rowId: TASK_ID,
            values: { title: "malformed", payload: { ref: hash } },
            physicalBlobFields: ["payload"],
          },
        ]);
      })
      .catch((error: unknown) => error);

    expectPhysicalFault(failure, "decode-result", "malformed-result");
  });

  it("keeps malformed storage ledger row fields closed as KST_DATABASE_EXECUTION_FAILED", async () => {
    const hash = assertContentHash(`sha256-${"e".repeat(64)}`);
    const source = pgLifecyclePort(async (sql) =>
      sql.includes("from karst.storage_ref")
        ? {
            rows: [{ entity: null, rowId: TASK_ID, field: "payload", hash }],
            rowCount: 1,
          }
        : { rows: [], rowCount: null },
    );
    const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
    const failure = await source.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.executeStorageWriteBatch([
          {
            kind: "insert",
            entity: "Task",
            rowId: TASK_ID,
            values: { title: "malformed" },
            physicalBlobFields: ["payload"],
          },
        ]);
      })
      .catch((error: unknown) => error);

    expectPhysicalFault(failure, "decode-result", "malformed-result");
  });

  it.each([
    {
      label: "wrong-id",
      returned: [[OTHER_TASK_ID, 1, "wrong", null, null, null, null, null]],
    },
    {
      label: "extra-shape",
      returned: [
        {
          id: TASK_ID,
          title: "wrong",
          unexpected: true,
        },
      ],
    },
  ])("refuses $label project RETURNING before storage-ledger mutation", async ({ returned }) => {
    const hash = assertContentHash(`sha256-${"3".repeat(64)}`);
    const source = pgLifecyclePort(async (sql, params) => {
      if (/select .* from "task".*for update/i.test(sql)) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("from karst.storage_ref")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql === "select pg_advisory_xact_lock(hashtext($1))") {
        return { rows: [{ pg_advisory_xact_lock: null }], rowCount: 1 };
      }
      if (sql.includes("from karst.storage_object")) {
        return {
          rows: [
            {
              hash: params[0],
              sizeBytes: "1",
              contentType: "application/octet-stream",
              uploaderPrincipal: "uploader",
              state: "attached",
              createdAt: "2040-01-01T00:00:00.000Z",
              orphanedAt: null,
            },
          ],
          rowCount: 1,
        };
      }
      if (sql === `select set_config('karst.storage_blob_write', $1, true)`) {
        return { rows: [{ set_config: params[0] }], rowCount: 1 };
      }
      if (sql === `select set_config('karst.storage_blob_write', '', true)`) {
        return { rows: [{ set_config: "" }], rowCount: 1 };
      }
      if (/^insert into "task"/i.test(sql)) return { rows: returned, rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
    const failure = await source.port
      .transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.executeStorageWriteBatch([
          {
            kind: "insert",
            entity: "Task",
            rowId: TASK_ID,
            values: { title: "wrong", payload: { ref: hash } },
            physicalBlobFields: ["payload"],
          },
        ]);
      })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });
    expect(
      source.calls.some(
        (sql) =>
          sql.startsWith("insert into karst.storage_ref") ||
          sql.startsWith("delete from karst.storage_ref"),
      ),
    ).toBe(false);
    expect(source.calls.at(-1)).toBe("rollback");
  });

  it("keeps a same-ref update ledger-neutral while the guard checks the exact tuple", async () => {
    const fixture = await realFixture({ storage: true });
    const hash = assertContentHash(`sha256-${"e".repeat(64)}`);
    try {
      await fixture.database.query(
        `insert into public.task (id, title, payload) values ($1, 'same', $2::jsonb)`,
        [TASK_ID, JSON.stringify({ ref: hash })],
      );
      await fixture.database.query(
        `insert into karst.storage_object
           (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
         values ($1, 1, 'application/octet-stream', 'uploader', 'attached')`,
        [hash],
      );
      await fixture.database.query(
        `insert into karst.storage_ref (entity, "rowId", field, hash)
         values ('Task', $1, 'payload', $2)`,
        [TASK_ID, hash],
      );
      await installTaskBlobGuard(fixture);
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const result = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.executeStorageWriteBatch([
          {
            kind: "update",
            entity: "Task",
            rowId: TASK_ID,
            values: { title: "same-ref", payload: { ref: hash } },
            physicalBlobFields: ["payload"],
          },
        ]);
      });

      expect(result[0]?.affectedRows).toBe(1);
      expect(
        (await fixture.database.query(`select entity, "rowId", field, hash from karst.storage_ref`))
          .rows,
      ).toEqual([{ entity: "Task", rowId: TASK_ID, field: "payload", hash }]);
      const ledgerMutations = fixture.statements.filter(
        (sql) =>
          sql.startsWith("delete from karst.storage_ref") ||
          sql.startsWith("insert into karst.storage_ref"),
      );
      expect(ledgerMutations).toEqual([]);
    } finally {
      await fixture.database.close();
    }
  });

  describe("guarded update", () => {
    const RELATED: readonly EntityStatement[] = Object.freeze([
      Object.freeze({
        stmt: "entity" as const,
        name: "Owner",
        fields: Object.freeze({
          name: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
        }),
      }),
      Object.freeze({
        stmt: "entity" as const,
        name: "Job",
        fields: Object.freeze({
          title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
          ownerId: Object.freeze({
            type: Object.freeze({ kind: "reference" as const, entity: "Owner" }),
            optional: true,
          }),
        }),
        relations: Object.freeze({
          owner: Object.freeze({
            kind: "relationship" as const,
            target: "Owner",
            sourceField: "ownerId",
            targetField: "id" as const,
            required: false,
            unique: false,
          }),
        }),
      }),
    ]);

    it("writes the guard and the id in one statement, and a miss is an ordinary zero", async () => {
      const fixture = await realFixture();
      try {
        await fixture.database.exec(`
          create table public.owner (id uuid primary key, name text not null);
          create table public.job (id uuid primary key, title text not null,
            "ownerId" uuid references public.owner (id));
        `);
        await fixture.database.query(`insert into public.owner (id, name) values ($1, 'Ada')`, [
          PARENT_ID,
        ]);
        await fixture.database.query(
          `insert into public.job (id, title, "ownerId") values ($1, 'before', $2)`,
          [TASK_ID, PARENT_ID],
        );
        const binder = createApplicationPhysicalDatabaseBinder(projectShape(RELATED));
        const update = (guard: Readonly<Record<string, unknown>>, title: string) => ({
          kind: "update" as const,
          entity: "Job",
          rowId: TASK_ID,
          values: { title },
          physicalBlobFields: [],
          guard,
        });
        const { miss, hit, after } = await fixture.port.transaction(async (session) => {
          const physical = await binder.bind(session);
          const missed = await physical.executeStorageWriteBatch([
            update({ owner: { name: { equals: "Grace" } } }, "lost"),
          ]);
          // Zero rows is no PostgreSQL error, so the transaction is still usable.
          const written = await physical.executeStorageWriteBatch([
            update({ owner: { name: { equals: "Ada" } }, title: { equals: "before" } }, "after"),
          ]);
          return {
            miss: missed,
            hit: written,
            after: await physical.selectEntityById("Job", TASK_ID),
          };
        });
        expect(miss[0]).toEqual({ rows: [], affectedRows: 0 });
        expect(hit[0]).toMatchObject({ affectedRows: 1, rows: [{ id: TASK_ID, title: "after" }] });
        expect(after).toMatchObject({ title: "after" });
        const updates = fixture.statements.filter((sql) => /^update "job"/iu.test(sql));
        expect(updates).toHaveLength(2);
        for (const sql of updates) {
          expect(sql).toMatch(/exists \(select 1 from "owner" as "karst_e0"/u);
          expect(sql).toMatch(/and \("job"\."id" = \$\d+\)\) returning/u);
        }
      } finally {
        await fixture.database.close();
      }
    });

    it("gives a blob-bearing row that misses its guard zero rows, not a storage fault", async () => {
      const fixture = await realFixture({ storage: true });
      const hash = assertContentHash(`sha256-${"e".repeat(64)}`);
      const replacement = assertContentHash(`sha256-${"d".repeat(64)}`);
      try {
        await fixture.database.query(
          `insert into public.task (id, title, score, payload) values ($1, 'same', 1, $2::jsonb)`,
          [TASK_ID, JSON.stringify({ ref: hash })],
        );
        await fixture.database.query(
          `insert into karst.storage_object
             (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
           values ($1, 1, 'application/octet-stream', 'uploader', 'attached'),
                  ($2, 1, 'application/octet-stream', 'uploader', 'attached')`,
          [hash, replacement],
        );
        await fixture.database.query(
          `insert into karst.storage_ref (entity, "rowId", field, hash)
           values ('Task', $1, 'payload', $2)`,
          [TASK_ID, hash],
        );
        await installTaskBlobGuard(fixture);
        const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
        const write = (guard: Readonly<Record<string, unknown>>) =>
          fixture.port.transaction(async (session) =>
            (await binder.bind(session)).executeStorageWriteBatch([
              {
                kind: "update",
                entity: "Task",
                rowId: TASK_ID,
                values: { payload: { ref: replacement } },
                physicalBlobFields: ["payload"],
                guard,
              },
            ]),
          );
        const refs = async () =>
          (await fixture.database.query(`select hash from karst.storage_ref`)).rows;
        await expect(write({ score: { equals: 2 } })).resolves.toEqual([
          { rows: [], affectedRows: 0 },
        ]);
        expect(await refs()).toEqual([{ hash }]);
        await expect(write({ score: { equals: 1 } })).resolves.toMatchObject([{ affectedRows: 1 }]);
        expect(await refs()).toEqual([{ hash: replacement }]);
      } finally {
        await fixture.database.close();
      }
    });

    it("sets coalesce(column, 0) + n with n bound, and an empty values still writes", async () => {
      const fixture = await realFixture();
      try {
        await fixture.database.query(`insert into public.task (id, title) values ($1, 'counted')`, [
          TASK_ID,
        ]);
        const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
        const write = (increments: Readonly<Record<string, number>>, rowId = TASK_ID) =>
          fixture.port.transaction(async (session) =>
            (await binder.bind(session)).executeStorageWriteBatch([
              {
                kind: "update",
                entity: "Task",
                rowId,
                values: {},
                physicalBlobFields: [],
                increments,
              },
            ]),
          );
        // A null counts as zero.
        await expect(write({ score: 2 })).resolves.toMatchObject([
          { affectedRows: 1, rows: [{ score: 2 }] },
        ]);
        await expect(write({ score: -3 })).resolves.toMatchObject([
          { affectedRows: 1, rows: [{ score: -1 }] },
        ]);
        await expect(write({ score: 1 }, MISSING_ID)).resolves.toEqual([
          { rows: [], affectedRows: 0 },
        ]);
        const at = fixture.statements.findIndex((sql) => /^update "task"/iu.test(sql));
        expect(fixture.statements[at]).toMatch(
          /set "score" = coalesce\("task"\."score", 0\) \+ \$1 where/u,
        );
        expect(fixture.statementParameters[at]).toEqual([2, TASK_ID]);
      } finally {
        await fixture.database.close();
      }
    });

    it("writes an increment-only update on a row with a blob field, not its no-write read", async () => {
      const fixture = await realFixture({ storage: true });
      const hash = assertContentHash(`sha256-${"e".repeat(64)}`);
      try {
        await fixture.database.query(
          `insert into public.task (id, title, score, payload) values ($1, 'same', 1, $2::jsonb)`,
          [TASK_ID, JSON.stringify({ ref: hash })],
        );
        await fixture.database.query(
          `insert into karst.storage_object
             (hash, "sizeBytes", "contentType", "uploaderPrincipal", state)
           values ($1, 1, 'application/octet-stream', 'uploader', 'attached')`,
          [hash],
        );
        await fixture.database.query(
          `insert into karst.storage_ref (entity, "rowId", field, hash)
           values ('Task', $1, 'payload', $2)`,
          [TASK_ID, hash],
        );
        await installTaskBlobGuard(fixture);
        const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
        const result = await fixture.port.transaction(async (session) =>
          (await binder.bind(session)).executeStorageWriteBatch([
            {
              kind: "update",
              entity: "Task",
              rowId: TASK_ID,
              values: {},
              physicalBlobFields: ["payload"],
              increments: { score: 1 },
            },
          ]),
        );
        expect(result).toMatchObject([{ affectedRows: 1, rows: [{ score: 2 }] }]);
        expect(
          (await fixture.database.query(`select score, payload from public.task`)).rows,
        ).toEqual([{ score: 2, payload: { ref: hash } }]);
        expect((await fixture.database.query(`select hash from karst.storage_ref`)).rows).toEqual([
          { hash },
        ]);
        const noMissing = await fixture.port.transaction(async (session) =>
          (await binder.bind(session)).executeStorageWriteBatch([
            {
              kind: "update",
              entity: "Task",
              rowId: MISSING_ID,
              values: {},
              physicalBlobFields: ["payload"],
              increments: { score: 1 },
            },
          ]),
        );
        expect(noMissing).toEqual([{ rows: [], affectedRows: 0 }]);
      } finally {
        await fixture.database.close();
      }
    });

    it("reports overflow as the system fault KST_DATABASE_EXECUTION_FAILED, not a stored infinity", async () => {
      const fixture = await realFixture();
      try {
        await fixture.database.query(
          `insert into public.task (id, title, score) values ($1, 'big', 1e308)`,
          [TASK_ID],
        );
        const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
        const failure = await fixture.port
          .transaction(async (session) =>
            (await binder.bind(session)).executeStorageWriteBatch([
              {
                kind: "update",
                entity: "Task",
                rowId: TASK_ID,
                values: {},
                physicalBlobFields: [],
                increments: { score: 1e308 },
              },
            ]),
          )
          .catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });
        expect((await fixture.database.query(`select score from public.task`)).rows).toEqual([
          { score: 1e308 },
        ]);
      } finally {
        await fixture.database.close();
      }
    });

    it.each([
      ["a delete", { kind: "delete", increments: { score: 1 } }],
      ["empty increments", { increments: {} }],
      ["a non-finite n", { increments: { score: Number.NaN } }],
      ["a string n", { increments: { score: "1" } }],
      ["a list", { increments: [1] }],
      ["a field values also sets", { values: { score: 1 }, increments: { score: 1 } }],
    ])("refuses %s as malformed write values", async (_label, write) => {
      const source = pgLifecyclePort(async () => ({ rows: [], rowCount: 0 }));
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const failure = await source.port
        .transaction(async (session) =>
          (await binder.bind(session)).executeStorageWriteBatch([
            {
              kind: "update",
              entity: "Task",
              rowId: TASK_ID,
              values: {},
              physicalBlobFields: [],
              ...write,
            } as never,
          ]),
        )
        .catch((error: unknown) => error);
      expectPhysicalFault(failure, "execute", "malformed-write-values");
    });

    it("refuses an increment on a column the image does not bind", async () => {
      const source = pgLifecyclePort(async () => ({ rows: [], rowCount: 0 }));
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const failure = await source.port
        .transaction(async (session) =>
          (await binder.bind(session)).executeStorageWriteBatch([
            {
              kind: "update",
              entity: "Task",
              rowId: TASK_ID,
              values: {},
              physicalBlobFields: [],
              increments: { nope: 1 },
            },
          ]),
        )
        .catch((error: unknown) => error);
      expectPhysicalFault(failure, "execute", "vehicle-failure");
    });

    it("refuses a guard on an insert, a guard that is not a record, and a malformed returning", async () => {
      const source = pgLifecyclePort(async () => ({ rows: [], rowCount: 0 }));
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const base = { entity: "Task", rowId: TASK_ID, physicalBlobFields: [] };
      for (const write of [
        { ...base, kind: "insert", values: { title: "x" }, guard: {} },
        { ...base, kind: "delete", values: {}, guard: [] },
        { ...base, kind: "update", values: { title: "x" }, guard: [] },
        { ...base, kind: "delete", values: {}, returning: "title" },
        { ...base, kind: "delete", values: {}, returning: [1] },
      ]) {
        const failure = await source.port
          .transaction(async (session) =>
            (await binder.bind(session)).executeStorageWriteBatch([
              write as unknown as ExactApplicationWrite,
            ]),
          )
          .catch((error: unknown) => error);
        expectPhysicalFault(failure, "execute", "malformed-write-values");
      }
    });

    it("refuses to run a structured packet as SQL", async () => {
      const fixture = await realFixture();
      try {
        const projection = projectShape(ENTITIES);
        const authority = Object.freeze(
          Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
        );
        const binder = createApplicationPhysicalDatabaseBinder(projection, authority);
        let captured: AuthorizedModulePacket | undefined;
        const call = moduleDatabaseCapabilityCall({
          version: "v-structured-physical",
          route: {
            envelope: {
              name: "change",
              effects: [
                { kind: "reads", subject: "Task", tier: "entity" },
                { kind: "writes", subject: "Task", tier: "entity" },
              ],
            },
          },
          serverTableEntities: authority,
          moduleAuthority: binder.moduleAuthority!,
          collectionGeneration: projection.collectionFacts.generation,
          insertPreparation: createModuleInsertPreparation({
            mutationId: "physical-database-test",
            entities: ENTITIES,
            serverTableEntities: authority,
          }),
          query: (packet) => {
            captured = packet;
            return [];
          },
        });
        await call(
          ["db", "query"],
          admitWorkerDatabasePacketArgs(
            ["db", "query"],
            [
              {
                method: "all",
                reach: { reads: ["public.task"], writes: ["public.task"] },
                collectionGeneration: projection.collectionFacts.generation,
                operation: {
                  kind: "update",
                  metadataKind: "update",
                  physical: "public.task",
                  values: { title: "x" },
                  targetId: TASK_ID,
                  guard: { score: { equals: 1 } },
                },
              },
            ],
            true,
          ),
        );
        const failure = await fixture.port
          .transaction(async (session) => (await binder.bind(session)).executeAuthorized(captured!))
          .catch((error: unknown) => error);
        expectPhysicalFault(failure, "execute", "vehicle-failure");
      } finally {
        await fixture.database.close();
      }
    });
  });

  it("normalizes the enumerated transaction identity", async () => {
    const source = pgLifecyclePort(async (sql) => {
      if (sql.includes("pg_current_wal_insert_lsn")) {
        return { rows: [{ lsn: "2A/3C4D" }], rowCount: 1 };
      }
      return { rows: [], rowCount: null };
    });
    const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
    const observed = await source.port.transaction(async (session) => {
      const physical = await binder.bind(session);
      return physical.currentTransactionIdentity();
    });
    expect(observed).toEqual({ kind: "pg-lsn", value: "0000002a00003c4d" });
  });

  it("returns a frozen JSON snapshot isolated from provider aliases", async () => {
    const fixture = await realFixture();
    try {
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      const row = await fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.insertEntity("Task", {
          id: TASK_ID,
          title: "snapshot",
          payload: { nested: { values: [1, 2] } },
        });
        return physical.selectEntityById("Task", TASK_ID);
      });
      const payload = row?.payload as {
        readonly nested: { readonly values: readonly number[] };
      };
      expect(Object.isFrozen(row)).toBe(true);
      expect(Object.isFrozen(payload)).toBe(true);
      expect(Object.isFrozen(payload.nested)).toBe(true);
      expect(Object.isFrozen(payload.nested.values)).toBe(true);
    } finally {
      await fixture.database.close();
    }
  });

  it("maps nested and post-settlement application boundaries to the closed session refusal", async () => {
    const fixture = await realFixture();
    try {
      const binder = createApplicationPhysicalDatabaseBinder(projectShape(ENTITIES));
      let stale!: Awaited<ReturnType<typeof binder.bind>>;
      await fixture.port.transaction(async (session) => {
        stale = await binder.bind(session);
        await stale.rollbackBoundary(async () => {
          const nested = await stale
            .rollbackBoundary(() => "forbidden")
            .catch((error: unknown) => error);
          expectPhysicalFault(nested, "session-scope", "session-refusal");
        });
      });
      const settled = await stale.rollbackBoundary(() => "late").catch((error: unknown) => error);
      expectPhysicalFault(settled, "session-scope", "session-refusal");
    } finally {
      await fixture.database.close();
    }
  });

  it("returns no module when mandatory search-path binding fails", async () => {
    const source = pgLifecyclePort(async (sql) => {
      if (sql === "SET LOCAL search_path = public") {
        throw Object.assign(new Error("hostile provider prose"), { code: "08006" });
      }
      return { rows: [], rowCount: null };
    });
    const binder = createPhysicalDatabaseBinder(projectShape(ENTITIES));
    let module: PhysicalDatabase | undefined;
    const failure = await source.port
      .transaction(async (session) => {
        module = await binder.bind(session);
      })
      .catch((error: unknown) => error);

    expect(module).toBeUndefined();
    expectPhysicalFault(failure, "bind", "vehicle-failure");
    expect((failure as Error).message).not.toContain("hostile provider prose");
    expect(source.calls).toEqual(["begin", "SET LOCAL search_path = public", "rollback"]);
  });
});
