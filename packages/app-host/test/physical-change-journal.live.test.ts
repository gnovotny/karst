/** PostgreSQL half of the physical change-journal contract. */

import type pg from "pg";
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { identityCompatibleTransition, projectShape, KARST_TABLES } from "@karst/db/shape";
import { emitShapeTransition } from "@karst/db/shape/generation";
import {
  changeCursor,
  type ChangeCursor,
  type ChangeFactInput,
} from "@karst/server-operation/query";
import {
  runChangeStreamReaderContract,
  type ChangeStreamContractFixture,
} from "@karst/server-operation/query/testing/change-stream-contract-suite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import { createPgDatabasePort, type DatabasePort } from "../src/database-port.js";
import {
  admitWorkerDatabasePacketArgs,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import {
  createPhysicalDatabaseBinder,
  createShapePhysicalDatabaseBinder,
} from "../src/physical-database.js";
import {
  createShapeDatabaseTransactionBinding,
  startProductionProjectShape,
} from "../src/shape-database.js";
import {
  CHANGE_FACTS_TEST_SQL,
  CHANGE_JOURNAL_TEST_DDL,
  CHANGE_STREAM_HEADS_TEST_SQL,
  renderCanonicalTestDdl,
  SHAPE_REGISTRY_TEST_DDL,
  SHAPE_REGISTRY_TEST_SQL,
} from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  openPostgresTestDatabaseLease,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { runShapePhysicalDatabaseContract } from "./fixtures/shape-physical-database-contract.js";

const factColumns = CHANGE_FACTS_TEST_SQL.columns;
const headColumns = CHANGE_STREAM_HEADS_TEST_SQL.columns;
const registryColumns = SHAPE_REGISTRY_TEST_SQL.columns;

async function observeLiveLockWait(
  observer: pg.Pool,
  database: string,
  queryPattern: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await observer.query<{ waiting: boolean }>(
      `
      select exists (
        select 1 from pg_stat_activity
         where datname = $1
           and wait_event_type = 'Lock'
           and query like $2
      ) as waiting
    `,
      [database, queryPattern],
    );
    if (result.rows[0]?.waiting === true) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

describe("physical change journal on PostgreSQL", () => {
  let database: PostgresTestDatabase;
  let pool: pg.Pool;
  let port: DatabasePort;
  const binder = createPhysicalDatabaseBinder(projectShape([]));
  const journals = new Set<string>();
  const shapeEntities = new Set<string>();
  const activationModules = new Set<string>();
  const projectedTables = new Set<string>();

  const make = async (): Promise<ChangeStreamContractFixture> => {
    const suffix = globalThis.crypto.randomUUID();
    const journalId = `live-journal-${suffix}`;
    const cursorStreamId = `live-incarnation-${suffix}`;
    journals.add(journalId);
    await port.transaction(async (session) => {
      await (await binder.bind(session)).initializeChangeJournal(journalId, cursorStreamId);
    });
    return {
      streamId: cursorStreamId,
      reader: Object.freeze({
        read: (after?: ChangeCursor) =>
          port.readSnapshot(async (session) =>
            (await binder.bind(session)).scanChangeFacts(journalId, after),
          ),
      }),
      append: (facts: readonly ChangeFactInput[]) =>
        port.transaction(async (session) =>
          (await binder.bind(session)).appendChangeFacts(journalId, facts),
        ),
      async duplicate(cursor) {
        await pool.query(
          `insert into ${CHANGE_FACTS_TEST_SQL.table}
             select * from ${CHANGE_FACTS_TEST_SQL.table}
              where ${factColumns.streamId!}=$1 and ${factColumns.incarnation!}=$2
                and ${factColumns.position!}=$3
           on conflict do nothing`,
          [journalId, cursorStreamId, cursor.position],
        );
      },
      async conflictingDuplicate(cursor) {
        await pool.query(
          `insert into ${CHANGE_FACTS_TEST_SQL.table}
            (${factColumns.streamId!},${factColumns.incarnation!},${factColumns.position!},
             ${factColumns.ordinal!},${factColumns.kind!},${factColumns.scope!})
           values ($1,$2,$3,1,'row','conflicting-table')`,
          [journalId, cursorStreamId, cursor.position],
        );
      },
      async corruptFact(cursor) {
        await pool.query(
          `update ${CHANGE_FACTS_TEST_SQL.table} set ${factColumns.kind!}='corrupt'
            where ${factColumns.streamId!}=$1 and ${factColumns.incarnation!}=$2
              and ${factColumns.position!}=$3`,
          [journalId, cursorStreamId, cursor.position],
        );
      },
      async remove(cursor) {
        await pool.query(
          `delete from ${CHANGE_FACTS_TEST_SQL.table}
            where ${factColumns.streamId!}=$1 and ${factColumns.incarnation!}=$2
              and ${factColumns.position!}=$3`,
          [journalId, cursorStreamId, cursor.position],
        );
      },
      compactThrough: (cursor) =>
        port.transaction(async (session) => {
          await (await binder.bind(session)).compactChangeFactsThrough(journalId, cursor);
        }),
    };
  };

  beforeAll(async () => {
    database = await openPostgresTestDatabase({ max: 4 });
    pool = database.pool;
    port = database.port();
    await pool.query(renderCanonicalTestDdl(Object.values(KARST_TABLES)));
    await pool.query(CHANGE_JOURNAL_TEST_DDL);
    await pool.query(SHAPE_REGISTRY_TEST_DDL);
  }, 60_000);

  afterEach(async () => {
    for (const journalId of journals) {
      await pool.query(
        `delete from ${CHANGE_FACTS_TEST_SQL.table} where ${factColumns.streamId!}=$1`,
        [journalId],
      );
      await pool.query(
        `delete from ${CHANGE_STREAM_HEADS_TEST_SQL.table}
          where ${headColumns.streamId!}=$1`,
        [journalId],
      );
    }
    journals.clear();
    for (const entity of shapeEntities) {
      await pool.query(
        `delete from ${SHAPE_REGISTRY_TEST_SQL.table}
          where ${registryColumns.entity!}=$1`,
        [entity],
      );
    }
    shapeEntities.clear();
    const activations = await pool.query<{ relation: string | null }>(
      `select to_regclass('karst.version_activations') as relation`,
    );
    if (activations.rows[0]?.relation !== null) {
      for (const moduleId of activationModules) {
        await pool.query(`delete from karst.version_activations where "moduleId"=$1`, [moduleId]);
      }
    }
    activationModules.clear();
    for (const table of projectedTables) {
      await pool.query(`drop table if exists public."${table}" cascade`);
    }
    projectedTables.clear();
  });

  afterAll(async () => {
    await database?.close();
  });

  runChangeStreamReaderContract("PostgreSQL physical journal", { make });

  runShapePhysicalDatabaseContract("PostgreSQL physical shape binder", async () => {
    const entity = `LiveShape${globalThis.crypto.randomUUID()}`;
    shapeEntities.add(entity);
    return {
      port,
      binder: (() => {
        const projection = projectShape([]);
        return createShapePhysicalDatabaseBinder(projection, async () => {});
      })(),
      entity,
      readRegistry: async (requestedEntity) =>
        (
          await pool.query<Record<string, unknown>>(
            `select ${registryColumns.entity!},${registryColumns.contentId!}
           from ${SHAPE_REGISTRY_TEST_SQL.table}
          where ${registryColumns.entity!}=$1`,
            [requestedEntity],
          )
        ).rows,
    };
  });

  it("retains an accepted activation after a new PostgreSQL pool reconnects", async () => {
    const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
    const entityName = `Persist${suffix.slice(0, 10)}`;
    const moduleId = `module-persist-${suffix}`;
    const { Pool } = await import("pg");
    let isolatedPool: pg.Pool | undefined;
    const isolatedLease = await openPostgresTestDatabaseLease();
    const entity: EntityStatement = {
      stmt: "entity",
      name: entityName,
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);

    try {
      isolatedPool = new Pool({ ...isolatedLease.config, max: 2 });
      await startProductionProjectShape(createPgDatabasePort(isolatedPool), projection, {
        input: {
          tenantId: "live-tenant",
          moduleId,
          acceptedSelector: {
            head: {
              sessionId: `live-session-${suffix}`,
              walEpoch: `live-epoch-${suffix}`,
              seq: 1,
              projectId: "npr2_b3:00000000000000000000000000000001",
            },
            acceptedRevisionId: "apr2_b3:00000000000000000000000000000001",
            acceptedRecordId: "aprr3_b3:00000000000000000000000000000001",
          },
          shapes: [{ entity: entityName, ordinal: 0, contentId: `content-${suffix}` }],
        },
        transition: {
          kind: "compatible",
          packet: identityCompatibleTransition(projection),
        },
      });
      await isolatedPool.end();
      isolatedPool = new Pool({ ...isolatedLease.config, max: 2 });
      const reopened = createShapeDatabaseTransactionBinding(
        createPgDatabasePort(isolatedPool),
        projection,
      );
      await expect(
        reopened.latestAcceptedActivation("live-tenant", moduleId),
      ).resolves.toMatchObject({ moduleId });
      await expect(reopened.readRetainedFields()).resolves.toEqual([]);
    } finally {
      await isolatedPool?.end();
      await isolatedLease.close();
    }
  }, 60_000);

  it("serializes overlapping allocation through commit order", async () => {
    const suffix = globalThis.crypto.randomUUID();
    const journalId = `overlap-${suffix}`;
    const cursorStreamId = `overlap-incarnation-${suffix}`;
    journals.add(journalId);
    await port.transaction(async (session) => {
      await (await binder.bind(session)).initializeChangeJournal(journalId, cursorStreamId);
    });

    let releaseFirst!: () => void;
    const holdFirst = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstAllocated!: () => void;
    const allocated = new Promise<void>((resolve) => {
      firstAllocated = resolve;
    });
    let secondStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });

    const first = port.transaction(async (session) => {
      const physical = await binder.bind(session);
      const cursor = await physical.appendChangeFacts(journalId, [{ kind: "row", table: "first" }]);
      firstAllocated();
      await holdFirst;
      return cursor;
    });
    await allocated;
    const second = port.transaction(async (session) => {
      const physical = await binder.bind(session);
      secondStarted();
      return physical.appendChangeFacts(journalId, [{ kind: "row", table: "second" }]);
    });
    await started;
    let observedBlockedAllocator = false;
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const result = await pool.query<{ waiting: boolean }>(
          `
          select exists (
            select 1 from pg_stat_activity
             where datname = current_database()
               and pid <> pg_backend_pid()
               and wait_event_type = 'Lock'
               and query like $1
          ) as waiting
        `,
          [`update ${CHANGE_STREAM_HEADS_TEST_SQL.table}%`],
        );
        if (result.rows[0]?.waiting === true) {
          observedBlockedAllocator = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      releaseFirst();
    }
    expect(observedBlockedAllocator).toBe(true);

    await expect(Promise.all([first, second])).resolves.toEqual([
      { streamId: cursorStreamId, position: "1" },
      { streamId: cursorStreamId, position: "2" },
    ]);
    const read = await port.readSnapshot(async (session) =>
      (await binder.bind(session)).scanChangeFacts(journalId, {
        streamId: cursorStreamId,
        position: "0",
      }),
    );
    expect(read).toMatchObject({
      type: "incremental",
      groups: [
        { cursor: { position: "1" }, facts: [{ kind: "row", table: "first" }] },
        { cursor: { position: "2" }, facts: [{ kind: "row", table: "second" }] },
      ],
    });
  });

  it("keeps live journal initialization idempotent and refuses identity rotation", async () => {
    const suffix = globalThis.crypto.randomUUID();
    const journalId = `initialize-${suffix}`;
    const cursorStreamId = `initialize-incarnation-${suffix}`;
    journals.add(journalId);
    const initialize = (incarnation: string) =>
      port.transaction(async (session) =>
        (await binder.bind(session)).initializeChangeJournal(journalId, incarnation),
      );

    const first = await initialize(cursorStreamId);
    await expect(initialize(cursorStreamId)).resolves.toEqual(first);
    await expect(initialize(`replacement-${suffix}`)).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: {
        params: {
          phase: "execute",
          reason: "change-journal-incarnation-mismatch",
        },
      },
    });
    await expect(
      port.readSnapshot(async (session) =>
        (await binder.bind(session)).readChangeJournalHead(journalId),
      ),
    ).resolves.toEqual(first);
  });

  it("pays the raw trigger, rollback, and scope-unknown bill on PostgreSQL", async () => {
    const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
    const entityName = `RawTask${suffix.slice(0, 12)}`;
    const entity: EntityStatement = {
      stmt: "entity",
      name: entityName,
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    const table = projection.entities[0]!.table;
    const isolated = await openPostgresTestDatabase({ max: 2 });
    try {
      const isolatedPool = isolated.pool;
      const isolatedPort = isolated.port();
      await startProductionProjectShape(isolatedPort, projection);
      const image = createApplicationDatabaseBindingCache().getOrCreate({
        releaseImageId: `b3:${suffix.padEnd(64, "0").slice(0, 64)}` as ReleaseImageId,
        entities: [entity],
        serverTableEntities: Object.freeze({ [`public.${table}`]: entityName }),
      });
      const modulePackets = image.modulePackets!;
      let packet: AuthorizedModulePacket | undefined;
      const query: ModuleDatabaseQuery = Object.freeze({
        sql: `update public."${table}" set title = $1 where id = $2 returning title`,
        params: Object.freeze(["raw-live", "00000000-0000-8000-8000-000000000071"]),
        method: "execute",
        reach: Object.freeze({ reads: Object.freeze(["db.*"]), writes: Object.freeze(["db.*"]) }),
        operation: Object.freeze({ kind: "raw", metadataKind: "update" }),
      });
      const call = moduleDatabaseCapabilityCall({
        version: "v-live-raw",
        route: {
          envelope: {
            name: "raw",
            effects: [
              { kind: "reads", subject: "db.*", tier: "envelope" },
              { kind: "writes", subject: "db.*", tier: "envelope" },
            ],
          },
        },
        serverTableEntities: modulePackets.serverTableEntities,
        moduleAuthority: modulePackets.moduleAuthority,
        query: (authorized) => {
          packet = authorized;
          return [];
        },
      });
      await call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [query], true));
      await isolatedPool.query(`insert into public."${table}" (id, title) values ($1, 'before')`, [
        "00000000-0000-8000-8000-000000000071",
      ]);
      const runner = createApplicationTransactionRunner(isolatedPort, image.binder);
      const rawPacket = packet!;
      let missingPacket: AuthorizedModulePacket | undefined;
      const missingCall = moduleDatabaseCapabilityCall({
        version: "v-live-raw-missing",
        route: {
          envelope: {
            name: "rawMissing",
            effects: [
              { kind: "reads", subject: "db.*", tier: "envelope" },
              { kind: "writes", subject: "db.*", tier: "envelope" },
            ],
          },
        },
        serverTableEntities: modulePackets.serverTableEntities,
        moduleAuthority: modulePackets.moduleAuthority,
        query: (authorized) => {
          missingPacket = authorized;
          return [];
        },
      });
      await missingCall(
        ["db", "query"],
        admitWorkerDatabasePacketArgs(
          ["db", "query"],
          [
            {
              ...query,
              params: Object.freeze(["raw-missing", globalThis.crypto.randomUUID()]),
            },
          ],
          true,
        ),
      );
      await expect(
        runner.transaction((transaction) => transaction.project.executeAuthorized!(missingPacket!)),
      ).resolves.toEqual([]);
      await expect(
        isolatedPool.query(`select count(*)::int as n from karst.change_stream_heads`),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });
      await expect(
        isolatedPool.query(`select count(*)::int as n from karst.change_facts`),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });

      await expect(
        runner.transaction((transaction) => transaction.project.executeAuthorized!(rawPacket)),
      ).resolves.toEqual([{ title: "raw-live" }]);
      await expect(
        isolatedPool.query(`select title from public."${table}" where id=$1`, [
          "00000000-0000-8000-8000-000000000071",
        ]),
      ).resolves.toMatchObject({ rows: [{ title: "raw-live" }] });
      await expect(
        isolatedPool.query(`select kind, scope from karst.change_facts order by position, ordinal`),
      ).resolves.toMatchObject({ rows: [{ kind: "scope-unknown", scope: null }] });

      await expect(
        runner.transaction(async (transaction) => {
          await transaction.project.executeAuthorized!(rawPacket);
          throw new Error("live raw rollback");
        }),
      ).rejects.toThrow("live raw rollback");
      await expect(
        isolatedPool.query(`select count(*)::int as n from karst.change_facts`),
      ).resolves.toMatchObject({ rows: [{ n: 1 }] });
    } finally {
      await isolated.close();
    }
  }, 60_000);

  it.each(["raw-first", "activation-first"] as const)(
    "serializes two-entity production activation and raw execution in %s order",
    async (ordering) => {
      const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
      const firstName = `AFirst${suffix.slice(0, 10)}`;
      const lastName = `ZLast${suffix.slice(0, 10)}`;
      const first: EntityStatement = {
        stmt: "entity",
        name: firstName,
        fields: { title: { type: { kind: "string" } } },
      };
      const previousLast: EntityStatement = {
        stmt: "entity",
        name: lastName,
        fields: {
          title: { type: { kind: "string" } },
          legacy: { type: { kind: "string" }, optional: true },
        },
      };
      const nextLast: EntityStatement = {
        stmt: "entity",
        name: lastName,
        fields: { title: { type: { kind: "string" } } },
      };
      const before = [first, previousLast] as const;
      const after = [first, nextLast] as const;
      const source = projectShape(before);
      const target = projectShape(after);
      const generated = await emitShapeTransition(before, [], [], target);
      const firstTable = source.entities.find(({ entity }) => entity === firstName)!.table;
      const lastTable = source.entities.find(({ entity }) => entity === lastName)!.table;
      const isolated = await openPostgresTestDatabase({ max: 4 });
      let blocker: pg.PoolClient | undefined;
      try {
        const isolatedPool = isolated.pool;
        const isolatedPort = isolated.port();
        const sourceBinding = createShapeDatabaseTransactionBinding(isolatedPort, source);
        await sourceBinding.bootstrap();
        const priorModuleId = `live-raw-activation-prior-${ordering}-${suffix}`;
        const priorSelector = {
          head: {
            sessionId: `live-session-${suffix}`,
            walEpoch: `live-epoch-${suffix}`,
            seq: 1,
            projectId: "npr2_b3:00000000000000000000000000000001" as const,
          },
          acceptedRevisionId: "apr2_b3:00000000000000000000000000000001" as const,
          acceptedRecordId: "aprr3_b3:00000000000000000000000000000001" as const,
        };
        await sourceBinding.activate(
          {
            tenantId: "live-tenant",
            moduleId: priorModuleId,
            acceptedSelector: priorSelector,
            shapes: [
              { entity: firstName, ordinal: 0, contentId: `first-${suffix}` },
              { entity: lastName, ordinal: 0, contentId: `last-prior-${suffix}` },
            ],
          },
          {
            kind: "compatible",
            packet: identityCompatibleTransition(source),
          },
        );
        const rowId = globalThis.crypto.randomUUID();
        await isolatedPool.query(
          `insert into public."${firstTable}" (id, title) values ($1, 'before')`,
          [rowId],
        );
        await isolatedPool.query(
          `insert into public."${lastTable}" (id, title, legacy) values ($1, 'last', 'legacy')`,
          [globalThis.crypto.randomUUID()],
        );
        const image = createApplicationDatabaseBindingCache().getOrCreate({
          releaseImageId: `b3:${suffix.padEnd(64, "0").slice(0, 64)}` as ReleaseImageId,
          entities: after,
          serverTableEntities: Object.freeze({
            [`public.${firstTable}`]: firstName,
            [`public.${lastTable}`]: lastName,
          }),
        });
        let packet: AuthorizedModulePacket | undefined;
        const query: ModuleDatabaseQuery = Object.freeze({
          sql: `update public."${firstTable}" set title = $1 where id = $2 /* raw-activation-${ordering}-${suffix} */`,
          params: Object.freeze([`raw-${ordering}`, rowId]),
          method: "execute",
          reach: Object.freeze({
            reads: Object.freeze(["db.*"]),
            writes: Object.freeze(["db.*"]),
          }),
          operation: Object.freeze({ kind: "raw", metadataKind: "update" }),
        });
        const call = moduleDatabaseCapabilityCall({
          version: `v-live-raw-activation-${ordering}`,
          route: {
            envelope: {
              name: "rawActivation",
              effects: [
                { kind: "reads", subject: "db.*", tier: "envelope" },
                { kind: "writes", subject: "db.*", tier: "envelope" },
              ],
            },
          },
          serverTableEntities: image.modulePackets!.serverTableEntities,
          moduleAuthority: image.modulePackets!.moduleAuthority,
          query: (authorized) => {
            packet = authorized;
            return [];
          },
        });
        await call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [query], true));
        const runner = createApplicationTransactionRunner(isolatedPort, image.binder);
        const activationBinding = createShapeDatabaseTransactionBinding(isolatedPort, target);
        const activate = () =>
          activationBinding.activate(
            {
              tenantId: "live-tenant",
              moduleId: `live-raw-activation-${ordering}-${suffix}`,
              acceptedSelector: {
                head: {
                  sessionId: `live-session-${suffix}`,
                  walEpoch: `live-epoch-${suffix}`,
                  seq: 2,
                  projectId: "npr2_b3:00000000000000000000000000000001",
                },
                acceptedRevisionId: "apr2_b3:00000000000000000000000000000002",
                acceptedRecordId: "aprr3_b3:00000000000000000000000000000002",
              },
              expectedPriorActivation: {
                moduleId: priorModuleId,
                acceptedSelector: priorSelector,
              },
              shapes: [
                { entity: firstName, ordinal: 0, contentId: `first-${suffix}` },
                { entity: lastName, ordinal: 1, contentId: `last-${suffix}` },
              ],
            },
            {
              kind: "compatible",
              packet: generated.packet,
            },
          );

        blocker = await isolatedPool.connect();
        await blocker.query("begin");
        if (ordering === "raw-first") {
          await blocker.query(`select id from public."${firstTable}" where id=$1 for update`, [
            rowId,
          ]);
          const raw = runner.transaction((transaction) =>
            transaction.project.executeAuthorized!(packet!),
          );
          void raw.catch(() => {});
          expect(
            await observeLiveLockWait(
              pool,
              isolated.config.database,
              `%raw-activation-${ordering}-${suffix}%`,
            ),
          ).toBe(true);
          const activation = activate();
          void activation.catch(() => {});
          expect(
            await observeLiveLockWait(
              pool,
              isolated.config.database,
              "select pg_advisory_xact_lock(hashtextextended(lock.key%",
            ),
          ).toBe(true);
          await blocker.query("commit");
          blocker.release();
          blocker = undefined;
          await expect(raw).resolves.toEqual([]);
          await expect(activation).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
        } else {
          await blocker.query("lock table karst.retained_storage in access exclusive mode");
          const activation = activate();
          void activation.catch(() => {});
          expect(
            await observeLiveLockWait(pool, isolated.config.database, "%retained_storage%"),
          ).toBe(true);
          const raw = runner.transaction((transaction) =>
            transaction.project.executeAuthorized!(packet!),
          );
          void raw.catch(() => {});
          expect(
            await observeLiveLockWait(
              pool,
              isolated.config.database,
              "select pg_advisory_xact_lock(hashtextextended(lock.key%",
            ),
          ).toBe(true);
          await blocker.query("commit");
          blocker.release();
          blocker = undefined;
          await expect(activation).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
          await expect(raw).resolves.toEqual([]);
        }
      } finally {
        if (blocker !== undefined) {
          await blocker.query("rollback").catch(() => {});
          blocker.release();
        }
        await isolated.close();
      }
    },
    60_000,
  );

  it("rolls back a second fact-bearing append on one live transaction", async () => {
    const suffix = globalThis.crypto.randomUUID();
    const journalId = `append-once-${suffix}`;
    const cursorStreamId = `append-once-incarnation-${suffix}`;
    journals.add(journalId);
    await port.transaction(async (session) => {
      await (await binder.bind(session)).initializeChangeJournal(journalId, cursorStreamId);
    });

    await expect(
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.appendChangeFacts(journalId, [{ kind: "none" }]);
        await physical.appendChangeFacts(journalId, [{ kind: "row", table: "first" }]);
        await physical.appendChangeFacts(journalId, [{ kind: "row", table: "second" }]);
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: {
        params: {
          phase: "execute",
          reason: "change-journal-already-appended",
        },
      },
    });
    await expect(
      port.readSnapshot(async (session) =>
        (await binder.bind(session)).readChangeJournalHead(journalId),
      ),
    ).resolves.toEqual({
      head: changeCursor(cursorStreamId, "0"),
      floor: changeCursor(cursorStreamId, "0"),
    });
  });

  it("compacts only the selected complete live cursor prefix", async () => {
    const suffix = globalThis.crypto.randomUUID();
    const journalId = `compact-${suffix}`;
    const cursorStreamId = `compact-incarnation-${suffix}`;
    journals.add(journalId);
    await port.transaction(async (session) => {
      const physical = await binder.bind(session);
      await physical.initializeChangeJournal(journalId, cursorStreamId);
    });
    const first = await port.transaction(async (session) =>
      (await binder.bind(session)).appendChangeFacts(journalId, [
        { kind: "row", table: "first" },
        { kind: "shape", scope: "project" },
      ]),
    );
    const second = await port.transaction(async (session) =>
      (await binder.bind(session)).appendChangeFacts(journalId, [{ kind: "row", table: "second" }]),
    );
    await port.transaction(async (session) => {
      await (await binder.bind(session)).compactChangeFactsThrough(journalId, first);
    });
    const read = await port.readSnapshot(async (session) =>
      (await binder.bind(session)).scanChangeFacts(journalId, first),
    );
    expect(read).toMatchObject({
      type: "incremental",
      floor: first,
      head: second,
      groups: [{ cursor: second, facts: [{ kind: "row", table: "second" }] }],
    });
    const positions = await pool.query(
      `select distinct ${factColumns.position!}::text as position
         from ${CHANGE_FACTS_TEST_SQL.table}
        where ${factColumns.streamId!}=$1 order by position`,
      [journalId],
    );
    expect(positions.rows).toEqual([{ position: "2" }]);
  });
});
