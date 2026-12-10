import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import type { EntityStatement } from "@karst/nf-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  BLOB_GUARD_TRIGGER_NAMES,
  entityProjectionView,
  identityCompatibleTransition,
  renderKarstMetadataDdl,
  projectShape,
  KARST_TABLES,
  type ActivationInput,
  type ShapeProjection,
} from "@karst/db/shape";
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
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { HostConfig as SupportedHostConfig } from "../src/index.js";

import {
  createPGliteDatabasePort,
  type DatabasePort,
  type PGliteDatabaseSource,
} from "../src/database-port.js";
import {
  createPhysicalDatabaseBinder,
  createShapePhysicalDatabaseBinder,
  journalTableNamesOf,
  PROJECT_CHANGE_JOURNAL_ID,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
  type PhysicalDatabase,
} from "../src/physical-database.js";
import {
  preflightProductionProjectShapeActivation,
  runProductionProjectShapeLifecycle,
  startShapeSuccessorContext,
} from "../src/shape-activation.js";
import {
  createShapeDatabaseCleanupBinding,
  createShapeDatabaseTransactionBinding,
  startProductionProjectShape,
} from "../src/shape-database.js";
import {
  CHANGE_FACTS_TEST_SQL,
  CHANGE_JOURNAL_TEST_DDL,
  renderCanonicalTestDdl,
  SHAPE_REGISTRY_TEST_DDL,
  SHAPE_REGISTRY_TEST_SQL,
} from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { runShapePhysicalDatabaseContract } from "./fixtures/shape-physical-database-contract.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const JOURNAL_ID = "project-changes";
const CURSOR_STREAM_ID = "project-changes-incarnation-2";
const ROW_ID = "00000000-0000-8000-8000-000000000001";
const factColumns = CHANGE_FACTS_TEST_SQL.columns;
const registryColumns = SHAPE_REGISTRY_TEST_SQL.columns;
const ACCEPTED_SELECTOR = Object.freeze({
  head: Object.freeze({
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq: 1,
    projectId: "npr2_b3:00000000000000000000000000000001",
  }),
  acceptedRevisionId: "apr2_b3:00000000000000000000000000000001" as const,
  acceptedRecordId: "aprr3_b3:00000000000000000000000000000001" as const,
});
const SUCCESSOR_SELECTOR = Object.freeze({
  head: Object.freeze({
    ...ACCEPTED_SELECTOR.head,
    seq: 2,
  }),
  acceptedRevisionId: "apr2_b3:00000000000000000000000000000002" as const,
  acceptedRecordId: "aprr3_b3:00000000000000000000000000000002" as const,
});
const THIRD_SELECTOR = Object.freeze({
  head: Object.freeze({ ...ACCEPTED_SELECTOR.head, seq: 3 }),
  acceptedRevisionId: "apr2_b3:00000000000000000000000000000003" as const,
  acceptedRecordId: "aprr3_b3:00000000000000000000000000000003" as const,
});

type TestDatabase = PGlite | PostgresTestDatabase;

interface DatabaseFixture<Database extends TestDatabase> {
  readonly database: Database;
  readonly port: DatabasePort;
}

type PGliteFixture = DatabaseFixture<PGlite>;
type PostgresFixture = DatabaseFixture<PostgresTestDatabase>;

const openDatabases = new Set<TestDatabase>();

function portFor(database: TestDatabase, statements?: string[]): DatabasePort {
  if ("port" in database) {
    return database.port((sql) => statements?.push(sql));
  }
  type Session = Parameters<Parameters<PGliteDatabaseSource["transaction"]>[0]>[0];
  const source: PGliteDatabaseSource = {
    query: (sql, params, options) => {
      statements?.push(sql);
      return database.query(sql, params, options);
    },
    transaction<T>(callback: (session: Session) => Promise<T>): Promise<T> {
      return database.transaction((transaction) =>
        callback({
          query: (sql, params, options) => {
            statements?.push(sql);
            return transaction.query(sql, params, options);
          },
        }),
      );
    },
  };
  return createPGliteDatabasePort(source);
}

function queryDatabase<Row extends Record<string, unknown> = Record<string, unknown>>(
  database: TestDatabase,
  sql: string,
  params?: readonly unknown[],
): Promise<{ rows: Row[] }> {
  return "port" in database
    ? database.query<Row>(sql, params)
    : database.query<Row>(sql, params === undefined ? undefined : [...params]);
}

function observingPort(database: TestDatabase): {
  readonly port: DatabasePort;
  readonly events: string[];
} {
  const inner = portFor(database);
  const events: string[] = [];
  // Records the transaction lifecycle as the port reports it: a callback refusal rolls back, any
  // other failure after BEGIN leaves the outcome unproven.
  const port: DatabasePort = {
    transaction: async (callback) => {
      let entered = false;
      let callbackError: { readonly error: unknown } | undefined;
      try {
        const result = await inner.transaction(async (session) => {
          entered = true;
          events.push("begun");
          try {
            const value = await callback(session);
            events.push("commitStarted");
            return value;
          } catch (error) {
            callbackError = { error };
            throw error;
          }
        });
        events.push("committed");
        return result;
      } catch (error) {
        if (callbackError !== undefined && callbackError.error === error) events.push("rolledBack");
        else if (entered) events.push("rollbackFailed");
        throw error;
      }
    },
    readSnapshot: (callback) => inner.readSnapshot(callback),
    previewSnapshot: (preview, callback) => inner.previewSnapshot(preview, callback),
    readStatement: (statement) => inner.readStatement(statement),
  };
  return { events, port: Object.freeze(port) };
}

async function publicAndKarstTables(database: TestDatabase): Promise<
  readonly {
    readonly schema: string;
    readonly table: string;
  }[]
> {
  const result = await queryDatabase<{ schema: string; table: string }>(
    database,
    `select schemaname as schema, tablename as table
       from pg_catalog.pg_tables
      where schemaname in ('public', 'karst')
      order by 1, 2`,
  );
  return result.rows;
}

function versionActivationsTableConfig(): ReturnType<typeof getTableConfig> {
  return getTableConfig(
    KARST_TABLES.versionActivations as unknown as Parameters<typeof getTableConfig>[0],
  );
}

async function execMetadataWithoutActivationUnique(database: TestDatabase): Promise<void> {
  await database.exec(renderKarstMetadataDdl());
  const name = versionActivationsUniqueIndexName();
  await database.exec(`drop index if exists karst."${name.replaceAll('"', '""')}"`);
}

function versionActivationsUniqueIndexName(): string {
  const names = versionActivationsTableConfig().indexes.flatMap((tableIndex) =>
    typeof tableIndex.config.name === "string" && tableIndex.config.unique === true
      ? [tableIndex.config.name]
      : [],
  );
  if (names.length !== 1) {
    throw new Error("canonical version_activations unique index is not one named unique index");
  }
  return names[0]!;
}

async function versionActivationUniqueIndexes(database: TestDatabase): Promise<{
  rows: { name: string }[];
}> {
  const table = versionActivationsTableConfig();
  return queryDatabase<{ name: string }>(
    database,
    `select i.relname as name
       from pg_catalog.pg_class t
       join pg_catalog.pg_namespace n on n.oid = t.relnamespace
       join pg_catalog.pg_index x on x.indrelid = t.oid
       join pg_catalog.pg_class i on i.oid = x.indexrelid
      where n.nspname = $1
        and t.relname = $2
        and x.indisunique
        and not x.indisprimary`,
    [table.schema, table.name],
  );
}

async function insertPlatformVersionActivation(
  database: TestDatabase,
  input: {
    readonly tenantId: string;
    readonly moduleId: string;
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
  },
): Promise<void> {
  await queryDatabase(
    database,
    `insert into karst.version_activations
       ("tenantId","moduleId","acceptedHead","acceptedRevisionId","acceptedRecordId","lsn")
     values ($1,$2,$3::jsonb,$4,$5,'0/1'::pg_lsn)`,
    [
      input.tenantId,
      input.moduleId,
      JSON.stringify(ACCEPTED_SELECTOR.head),
      input.acceptedRevisionId,
      input.acceptedRecordId,
    ],
  );
}

async function openPGliteFixture(dataDir?: string): Promise<PGliteFixture> {
  const database = dataDir === undefined ? await openFreshPGlite() : new PGlite(dataDir);
  openDatabases.add(database);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(SHAPE_REGISTRY_TEST_DDL);
  return { database, port: portFor(database) };
}

async function openFixture(): Promise<PostgresFixture> {
  const database = await openPostgresTestDatabase();
  openDatabases.add(database);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(SHAPE_REGISTRY_TEST_DDL);
  return { database, port: database.port() };
}

async function bind<T>(
  fixture: { readonly port: DatabasePort },
  work: (physical: PhysicalDatabase) => Promise<T>,
): Promise<T> {
  const binder = createPhysicalDatabaseBinder(projectShape([]));
  return fixture.port.transaction(async (session) => work(await binder.bind(session)));
}

async function initializeProjectChangeJournal(port: DatabasePort): Promise<void> {
  const binder = createPhysicalDatabaseBinder(projectShape([]));
  await port.transaction(async (session) => {
    await (
      await binder.bind(session)
    ).initializeChangeJournal(PROJECT_CHANGE_JOURNAL_ID, PROJECT_CHANGE_JOURNAL_INCARNATION);
  });
}

let contractPGlite: Promise<PGliteFixture> | undefined;

/** One PGlite for the contract suites; each fixture takes its own journal or shape entity. */
function contractPGliteFixture(): Promise<PGliteFixture> {
  contractPGlite ??= (async () => {
    const database = await openFreshPGlite();
    await database.exec(CHANGE_JOURNAL_TEST_DDL);
    await database.exec(SHAPE_REGISTRY_TEST_DDL);
    return { database, port: portFor(database) };
  })();
  return contractPGlite;
}

async function makeChangeFixture(): Promise<ChangeStreamContractFixture> {
  const fixture = await contractPGliteFixture();
  const suffix = globalThis.crypto.randomUUID();
  const journalId = `contract-journal-${suffix}`;
  const cursorStreamId = `contract-incarnation-${suffix}`;
  const binder = createPhysicalDatabaseBinder(projectShape([]));
  await fixture.port.transaction(async (session) => {
    const physical = await binder.bind(session);
    await physical.initializeChangeJournal(journalId, cursorStreamId);
  });
  return {
    streamId: cursorStreamId,
    reader: Object.freeze({
      read: (after?: ChangeCursor) =>
        fixture.port.readSnapshot(async (session) => {
          const physical = await binder.bind(session);
          return physical.scanChangeFacts(journalId, after);
        }),
    }),
    append: (facts: readonly ChangeFactInput[]) =>
      fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.appendChangeFacts(journalId, facts);
      }),
    async duplicate(cursor) {
      await fixture.database.query(
        `insert into ${CHANGE_FACTS_TEST_SQL.table}
           select * from ${CHANGE_FACTS_TEST_SQL.table}
            where ${factColumns.streamId!}=$1 and ${factColumns.incarnation!}=$2
              and ${factColumns.position!}=$3
         on conflict do nothing`,
        [journalId, cursorStreamId, cursor.position],
      );
    },
    async conflictingDuplicate(cursor) {
      await fixture.database.query(
        `insert into ${CHANGE_FACTS_TEST_SQL.table}
          (${factColumns.streamId!},${factColumns.incarnation!},${factColumns.position!},
           ${factColumns.ordinal!},${factColumns.kind!},${factColumns.scope!})
         values ($1,$2,$3,1,'row','conflicting-table')`,
        [journalId, cursorStreamId, cursor.position],
      );
    },
    async corruptFact(cursor) {
      await fixture.database.query(
        `update ${CHANGE_FACTS_TEST_SQL.table} set ${factColumns.kind!}='corrupt'
          where ${factColumns.streamId!}=$1 and ${factColumns.incarnation!}=$2
            and ${factColumns.position!}=$3`,
        [journalId, cursorStreamId, cursor.position],
      );
    },
    async remove(cursor) {
      await fixture.database.query(
        `delete from ${CHANGE_FACTS_TEST_SQL.table}
          where ${factColumns.streamId!}=$1 and ${factColumns.incarnation!}=$2
            and ${factColumns.position!}=$3`,
        [journalId, cursorStreamId, cursor.position],
      );
    },
    compactThrough: (cursor) =>
      fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.compactChangeFactsThrough(journalId, cursor);
      }),
  };
}

afterEach(async () => {
  await Promise.all([...openDatabases].map((database) => database.close()));
  openDatabases.clear();
});

afterAll(async () => {
  await (await contractPGlite)?.database.close();
});

runChangeStreamReaderContract("PGlite physical journal", {
  make: makeChangeFixture,
});

runShapePhysicalDatabaseContract("PGlite physical shape binder", async () => {
  const fixture = await contractPGliteFixture();
  return {
    port: fixture.port,
    binder: (() => {
      const projection = projectShape([]);
      return createShapePhysicalDatabaseBinder(projection, async () => {});
    })(),
    entity: `PgliteShape${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
    readRegistry: async (entity) =>
      (
        await fixture.database.query<Record<string, unknown>>(
          `select ${registryColumns.entity!},${registryColumns.contentId!}
         from ${SHAPE_REGISTRY_TEST_SQL.table}
        where ${registryColumns.entity!}=$1`,
          [entity],
        )
      ).rows,
  };
});

/** The Kit packet production derives for an empty retained registry. */
async function composeActivation(
  prior: readonly EntityStatement[],
  projection: ShapeProjection,
  input: ActivationInput,
) {
  const generated = await emitShapeTransition(prior, [], [], projection);
  return { input, transition: { kind: "compatible" as const, packet: generated.packet } };
}

describe("physical shape catalog", () => {
  const next: EntityStatement = {
    stmt: "entity",
    name: "Task",
    fields: {
      title: { type: { kind: "string" } },
      tag: { type: { kind: "string" }, optional: true },
    },
  };

  it("refuses catalog use after settlement", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const port = portFor(database);
    const projection = projectShape([next]);
    await createShapeDatabaseTransactionBinding(port, projection).bootstrap();
    let escaped!: Awaited<ReturnType<ReturnType<typeof createShapePhysicalDatabaseBinder>["bind"]>>;
    await port.transaction(async (session) => {
      escaped = await createShapePhysicalDatabaseBinder(projection, async () => {}).bind(session);
    });
    await expect(escaped.catalog.readEntityRegistry("Task")).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { phase: "session-scope", reason: "session-refusal" } },
    });
  });
});

describe("physical shape bootstrap and activation", () => {
  it("realizes the canonical public and karst projection without a change fact", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const binding = createShapeDatabaseTransactionBinding(
      portFor(database),
      projectShape([entity]),
    );

    await binding.bootstrap();

    const relations = await database.query<{ schema: string; table: string }>(
      `select schemaname as schema, tablename as table
         from pg_catalog.pg_tables
        where schemaname in ('public', 'karst')`,
    );
    expect(relations.rows).toEqual(
      expect.arrayContaining([
        { schema: "public", table: "task" },
        { schema: "karst", table: "version_activations" },
        { schema: "karst", table: "shape_registry" },
        { schema: "karst", table: "change_stream_heads" },
        { schema: "karst", table: "change_facts" },
      ]),
    );
    await expect(database.query(`select * from karst.change_facts`)).resolves.toMatchObject({
      rows: [],
    });
    await expect(database.query(`select * from karst.change_stream_heads`)).resolves.toMatchObject({
      rows: [],
    });
  });

  it("emits no fact for a first activation and one table fact for a changed declaration", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const observed = observingPort(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    const binding = createShapeDatabaseTransactionBinding(observed.port, projection, (cursor) =>
      observed.events.push(`wake:${cursor.position}`),
    );
    await binding.bootstrap();
    observed.events.length = 0;

    await binding.activate(
      {
        tenantId: "tenant-1",
        moduleId: "module-first",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
      {
        kind: "compatible",
        packet: identityCompatibleTransition(projection),
      },
    );
    expect(observed.events).toEqual(["begun", "commitStarted", "committed"]);
    await expect(
      database.query(`select 1 from karst.change_facts where "streamId"=$1`, [
        PROJECT_CHANGE_JOURNAL_ID,
      ]),
    ).resolves.toMatchObject({ rows: [] });
    observed.events.length = 0;

    await binding.activate(
      {
        tenantId: "tenant-1",
        moduleId: "module-successor",
        acceptedSelector: SUCCESSOR_SELECTOR,
        expectedPriorActivation: {
          moduleId: "module-first",
          acceptedSelector: ACCEPTED_SELECTOR,
        },
        shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v1-successor" }],
      },
      {
        kind: "compatible",
        packet: identityCompatibleTransition(projection),
      },
    );
    // The declaration changed and its table did not: one fact names the table, woken after commit.
    expect(observed.events).toEqual(["begun", "commitStarted", "committed", "wake:1"]);
    await expect(
      database.query(
        `select position::text as position, ordinal, kind, scope
         from karst.change_facts
        where "streamId"=$1`,
        [PROJECT_CHANGE_JOURNAL_ID],
      ),
    ).resolves.toMatchObject({
      rows: [{ position: "1", ordinal: 0, kind: "shape", scope: "table:task" }],
    });
  }, 30_000);

  it("refuses a corrupt partial database without filling the gaps", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await database.exec(`
      create schema karst;
      create table karst.version_activations ("tenantId" text not null)
    `);

    await expect(
      createShapeDatabaseTransactionBinding(portFor(database), projectShape([entity])).bootstrap(),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(
      database.query(`select to_regclass('public.task') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: null }] });
  });

  it("refuses an existing canonical table whose physical contract drifted", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const binding = createShapeDatabaseTransactionBinding(
      portFor(database),
      projectShape([entity]),
    );
    await binding.bootstrap();
    await database.exec(
      `alter table public.task alter column title type double precision using null::double precision`,
    );

    await expect(binding.bootstrap()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
    });
  });

  it("treats existing public project tables as realized without version_activations", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const successor: EntityStatement = {
      stmt: "entity",
      name: "Project",
      fields: { name: { type: { kind: "string" } } },
    };
    await database.exec(`
      create table public.task (
        id uuid primary key,
        title text not null
      )
    `);
    const port = portFor(database);
    const successorProjection = projectShape([previous, successor]);
    const binding = createShapeDatabaseTransactionBinding(port, successorProjection);

    await expect(binding.canonicalDatabaseKind()).resolves.toBe("realized");
    await expect(binding.bootstrap()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "canonical-database-realized" } },
    });
    await expect(
      database.query(`select to_regclass('public.project') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: null }] });
    await expect(
      database.query(`select to_regclass('karst.version_activations') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: null }] });
  });

  it("refuses a successor-projection bootstrap once the catalog is realized", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const successor: EntityStatement = {
      stmt: "entity",
      name: "Project",
      fields: { name: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    await startProductionProjectShape(port, projectShape([previous]));
    const successorBinding = createShapeDatabaseTransactionBinding(
      port,
      projectShape([previous, successor]),
    );

    await expect(successorBinding.bootstrap()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "canonical-database-realized" } },
    });
    await expect(
      database.query(`select to_regclass('public.project') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: null }] });
  });

  it("applies a Kit-issued compatible packet with its activation rows atomically", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    await createShapeDatabaseTransactionBinding(port, projectShape([previous])).bootstrap();
    const generated = await emitShapeTransition([previous], [], [], projectShape([next]));
    const binding = createShapeDatabaseTransactionBinding(port, projectShape([next]));

    const result = await binding.activate(
      {
        tenantId: "tenant-1",
        moduleId: "module-2",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v2" }],
      },
      { kind: "compatible", packet: generated.packet },
    );

    expect(result.transaction).toMatchObject({ kind: "pg-lsn" });
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-2" }] });
    await expect(
      database.query(`select "entity", "contentId" from karst.shape_registry`),
    ).resolves.toMatchObject({
      rows: [{ entity: "Task", contentId: "task-v2" }],
    });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped`,
      ),
    ).resolves.toMatchObject({
      rows: expect.arrayContaining([{ attname: "tag" }]),
    });
  }, 30_000);

  it("refuses a packet bound to another projection and rolls activation back", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    await createShapeDatabaseTransactionBinding(port, projectShape([previous])).bootstrap();
    const generated = await emitShapeTransition([previous], [], [], projectShape([next]));
    const otherTarget: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        priority: { type: { kind: "number" }, optional: true },
      },
    };
    const wrongBinding = createShapeDatabaseTransactionBinding(port, projectShape([otherTarget]));

    await expect(
      wrongBinding.activate(
        {
          tenantId: "tenant-1",
          moduleId: "module-refused",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
        },
        { kind: "compatible", packet: generated.packet },
      ),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
    });
    await expect(database.query(`select * from karst.version_activations`)).resolves.toMatchObject({
      rows: [],
    });
    await expect(database.query(`select * from karst.shape_registry`)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("refuses an unadmitted transition before opening an activation transaction", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const binding = createShapeDatabaseTransactionBinding(
      portFor(database),
      projectShape([entity]),
    );
    await binding.bootstrap();

    await expect(
      binding.activate(
        {
          tenantId: "tenant-1",
          moduleId: "module-refused",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
        },
        { kind: "none" } as never,
      ),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: {
        id: "report-system-fault",
        params: {
          component: "shape-database",
          phase: "activate",
          reason: "unadmitted-transition",
        },
      },
    });
    await expect(database.query(`select * from karst.version_activations`)).resolves.toMatchObject({
      rows: [],
    });
    await expect(database.query(`select * from karst.shape_registry`)).resolves.toMatchObject({
      rows: [],
    });
  });

  it("installs blob guards from the bound declaration without caller SQL", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Asset",
      fields: { payload: { type: { kind: "blob" } } },
    };

    const inventory = await createShapeDatabaseTransactionBinding(
      portFor(database),
      projectShape([entity]),
    ).bootstrap();

    expect(inventory.get("Asset")).toEqual(["payload"]);
    await expect(
      database.query<{ name: string }>(
        `select tgname as name from pg_catalog.pg_trigger
        where tgrelid='public.asset'::regclass and not tgisinternal`,
      ),
    ).resolves.toMatchObject({
      rows: expect.arrayContaining(BLOB_GUARD_TRIGGER_NAMES.map((name) => ({ name }))),
    });
  });

  it("supplies an additive compatible packet that creates a successor table", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const successor: EntityStatement = {
      stmt: "entity",
      name: "Project",
      fields: { name: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    const previousProjection = projectShape([previous]);
    const successorProjection = projectShape([previous, successor]);
    await startProductionProjectShape(port, previousProjection);

    const composed = await composeActivation([previous], successorProjection, {
      tenantId: "tenant-1",
      moduleId: "module-add-entity",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [
        { entity: "Task", ordinal: 0, contentId: "task-v1" },
        { entity: "Project", ordinal: 0, contentId: "project-v1" },
      ],
    });
    expect(composed?.transition.kind).toBe("compatible");
    const result = await startProductionProjectShape(port, successorProjection, composed);
    expect(result?.transaction).toMatchObject({ kind: "pg-lsn" });
    await expect(
      database.query(`select to_regclass('public.project') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: expect.anything() }] });
    await expect(database.query(`select * from karst.change_facts`)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("rolls a failed successor activation back before any serving record", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    await startProductionProjectShape(port, projectShape([previous]));
    const composed = await composeActivation([previous], projectShape([next]), {
      tenantId: "tenant-1",
      moduleId: "module-failed-activate",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v2" }],
    });
    expect(composed?.transition.kind).toBe("compatible");
    await database.exec(`alter table public.task add column extra text`);

    await expect(
      startProductionProjectShape(port, projectShape([next]), composed),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(database.query(`select * from karst.version_activations`)).resolves.toMatchObject({
      rows: [],
    });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'tag'`,
      ),
    ).resolves.toMatchObject({ rows: [] });
  }, 30_000);

  it("refuses a successor when accepted activation input is missing", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-prior": [previous],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([previous]),
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([next]),
        tenantId: "tenant-1",
        activeVersion: "module-successor",
        readVersionEntities: async (version) => versions[version],
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    await expect(
      createShapeDatabaseTransactionBinding(
        port,
        projectShape([previous]),
      ).latestAcceptedActivation("tenant-1"),
    ).resolves.toMatchObject({ moduleId: "module-prior" });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'tag'`,
      ),
    ).resolves.toMatchObject({ rows: [] });
  }, 30_000);

  it("records a unique activation and shapes for an identical-schema successor module", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    const projection = projectShape([entity]);
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-prior": [entity],
      "module-successor": [entity],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    await initializeProjectChangeJournal(port);
    const result = await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-successor",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-successor",
        acceptedSelector: SUCCESSOR_SELECTOR,
        expectedPriorActivation: {
          moduleId: "module-prior",
          acceptedSelector: ACCEPTED_SELECTOR,
        },
        shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v1-successor" }],
      },
    });
    expect(result?.transaction).toMatchObject({ kind: "pg-lsn" });
    await expect(
      database.query(`select "moduleId" from karst.version_activations order by "moduleId"`),
    ).resolves.toMatchObject({
      rows: [{ moduleId: "module-prior" }, { moduleId: "module-successor" }],
    });
    await expect(
      database.query(`select "entity", "contentId" from karst.shape_registry order by "contentId"`),
    ).resolves.toMatchObject({
      rows: [
        { entity: "Task", contentId: "task-v1" },
        { entity: "Task", contentId: "task-v1-successor" },
      ],
    });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'tag'`,
      ),
    ).resolves.toMatchObject({ rows: [] });
  }, 30_000);

  it("refuses an identical-schema successor without selector and does not write", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    const projection = projectShape([entity]);
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-prior": [entity],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    const beforeActivations = await database.query(
      `select "moduleId" from karst.version_activations order by "moduleId"`,
    );
    const beforeShapes = await database.query(
      `select "entity", "contentId" from karst.shape_registry order by "contentId"`,
    );
    const observed = observingPort(database);
    await expect(
      runProductionProjectShapeLifecycle({
        port: observed.port,
        projection,
        tenantId: "tenant-1",
        activeVersion: "module-successor",
        readVersionEntities: async (version) => versions[version],
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    expect(observed.events).not.toContain("rolledBack");
    await expect(
      database.query(`select "moduleId" from karst.version_activations order by "moduleId"`),
    ).resolves.toEqual(beforeActivations);
    await expect(
      database.query(`select "entity", "contentId" from karst.shape_registry order by "contentId"`),
    ).resolves.toEqual(beforeShapes);
  }, 30_000);

  it("no-ops a sticky empty-to-target packet on realized restart without a second row", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    const port = portFor(database);
    const input = {
      tenantId: "tenant-1",
      moduleId: "module-sticky",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const composed = await composeActivation([], projection, input);
    expect(composed?.transition.kind).toBe("compatible");
    await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-sticky",
      readVersionEntities: async () => [entity],
      activationInput: input,
      activation: { transition: composed!.transition },
    });
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection,
        tenantId: "tenant-1",
        activeVersion: "module-sticky",
        readVersionEntities: async () => [entity],
        activationInput: input,
        activation: { transition: composed!.transition },
      }),
    ).resolves.toBeUndefined();
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-sticky" }] });
    await expect(
      database.query(`select to_regclass('public.task') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: expect.anything() }] });
  }, 30_000);

  it("retries an identity packet for the same version without a duplicate row", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    const port = portFor(database);
    const input = {
      tenantId: "tenant-1",
      moduleId: "module-identity",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-identity",
      readVersionEntities: async () => [entity],
      activationInput: input,
    });
    await expect(
      createShapeDatabaseTransactionBinding(port, projection).activate(input, {
        kind: "compatible",
        packet: identityCompatibleTransition(projection),
      }),
    ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-identity" }] });
    await expect(
      database.query(`select "entity" from karst.shape_registry`),
    ).resolves.toMatchObject({ rows: [{ entity: "Task" }] });
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [{ name: versionActivationsUniqueIndexName() }],
    });
  }, 30_000);

  it("refuses an injected tenant mismatch before any lifecycle transaction", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const { port, events } = observingPort(database);
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-v1",
        readVersionEntities: async () => [entity],
        activationInput: {
          tenantId: "other-tenant",
          moduleId: "module-v1",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "activation-tenant-mismatch" } },
    });
    expect(events).toEqual([]);
    await expect(
      database.query(`select nspname from pg_catalog.pg_namespace where nspname = 'karst'`),
    ).resolves.toMatchObject({ rows: [] });
  });

  it("refuses an injected module mismatch before any lifecycle transaction", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const { port, events } = observingPort(database);
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-v1",
        readVersionEntities: async () => [entity],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-other",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "activation-module-mismatch" } },
    });
    expect(events).toEqual([]);
  });

  it("records a same-module accepted occurrence and refuses a stale predecessor", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    const port = portFor(database);
    await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-conflict",
      readVersionEntities: async () => [entity],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-conflict",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    await initializeProjectChangeJournal(port);
    const beforeFacts = await database.query(`select * from karst.change_facts`);
    const statements: string[] = [];
    await expect(
      runProductionProjectShapeLifecycle({
        port: portFor(database, statements),
        projection,
        tenantId: "tenant-1",
        activeVersion: "module-conflict",
        readVersionEntities: async () => [entity],
        priorEntities: [entity],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-conflict",
          acceptedSelector: SUCCESSOR_SELECTOR,
          expectedPriorActivation: {
            moduleId: "module-conflict",
            acceptedSelector: ACCEPTED_SELECTOR,
            shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
          },
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
      }),
    ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(
      database.query(
        `select "moduleId", "acceptedRevisionId" from karst.version_activations order by "activatedSeq"`,
      ),
    ).resolves.toMatchObject({
      rows: [
        { moduleId: "module-conflict", acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId },
        { moduleId: "module-conflict", acceptedRevisionId: SUCCESSOR_SELECTOR.acceptedRevisionId },
      ],
    });
    await expect(
      database.query(`select count(*)::int as count from karst.shape_registry`),
    ).resolves.toMatchObject({ rows: [{ count: 1 }] });
    await expect(database.query(`select * from karst.change_facts`)).resolves.toEqual(beforeFacts);
    expect(
      statements.some((statement) => /\b(?:create|alter)\s+(?:table|trigger)\b/i.test(statement)),
    ).toBe(false);

    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection,
        tenantId: "tenant-1",
        activeVersion: "module-conflict",
        readVersionEntities: async () => [entity],
        priorEntities: [entity],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-conflict",
          acceptedSelector: THIRD_SELECTOR,
          expectedPriorActivation: {
            moduleId: "module-conflict",
            acceptedSelector: ACCEPTED_SELECTOR,
            shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
          },
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "conflicting-version-activation-selector" } },
    });
    await expect(
      database.query(
        `select "acceptedRevisionId" from karst.version_activations order by "activatedSeq"`,
      ),
    ).resolves.toMatchObject({
      rows: [
        { acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId },
        { acceptedRevisionId: SUCCESSOR_SELECTOR.acceptedRevisionId },
      ],
    });
  }, 30_000);

  it.each(["PostgreSQL", "PGlite"] as const)(
    "%s preserves recaptured records sharing one head and revision without replaying schema or data",
    async (vehicle) => {
      // Each vehicle needs a fresh catalog to prove upgrading both superseded indexes.
      const database =
        vehicle === "PostgreSQL" ? await openPostgresTestDatabase() : await openFreshPGlite();
      openDatabases.add(database);
      const entity: EntityStatement = {
        stmt: "entity",
        name: "Task",
        fields: { title: { type: { kind: "string" } } },
      };
      const projection = projectShape([entity]);
      const statements: string[] = [];
      const original: ActivationInput = {
        tenantId: "tenant-1",
        moduleId: "module-recaptured",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      };
      const firstOpen = portFor(database, statements);
      await runProductionProjectShapeLifecycle({
        port: firstOpen,
        projection,
        tenantId: original.tenantId,
        activeVersion: original.moduleId,
        readVersionEntities: async () => [entity],
        priorEntities: [entity],
        activationInput: original,
      });
      await initializeProjectChangeJournal(firstOpen);
      await queryDatabase(database, `insert into public.task (id, title) values ($1, 'keep')`, [
        ROW_ID,
      ]);
      const beforeShapes = await queryDatabase(database, `select * from karst.shape_registry`);
      const beforeFacts = await queryDatabase(database, `select * from karst.change_facts`);
      await database.exec(`
        drop index karst."${versionActivationsUniqueIndexName()}";
        create unique index version_activations_tenant_module_unique
          on karst.version_activations ("tenantId", "moduleId");
        create unique index version_activations_tenant_revision_unique
          on karst.version_activations ("tenantId", "acceptedRevisionId");
        comment on table karst.version_activations is null;
      `);
      const oldIndexes = await versionActivationUniqueIndexes(database);
      // The older catalog has no schema-state marker; reopening it establishes the schema.
      const port = portFor(database, statements);
      const lifecycle = {
        port,
        projection,
        tenantId: original.tenantId,
        activeVersion: original.moduleId,
        readVersionEntities: async () => [entity],
        priorEntities: [entity],
      };
      const recaptured: ActivationInput = {
        ...original,
        acceptedSelector: {
          ...ACCEPTED_SELECTOR,
          acceptedRecordId: SUCCESSOR_SELECTOR.acceptedRecordId,
        },
        expectedPriorActivation: {
          moduleId: original.moduleId,
          acceptedSelector: original.acceptedSelector,
          shapes: original.shapes,
        },
      };
      const binding = createShapeDatabaseTransactionBinding(port, projection);
      const transition = {
        kind: "compatible" as const,
        packet: identityCompatibleTransition(projection),
      };
      const stale: ActivationInput = {
        ...recaptured,
        expectedPriorActivation: {
          ...recaptured.expectedPriorActivation!,
          acceptedSelector: THIRD_SELECTOR,
        },
      };
      // Read-only preflight does not establish the schema.
      await expect(
        preflightProductionProjectShapeActivation({
          port,
          tenantId: original.tenantId,
          activeVersion: original.moduleId,
          entities: [entity],
          activationInput: recaptured,
        }),
      ).resolves.toBeUndefined();
      await expect(versionActivationUniqueIndexes(database)).resolves.toEqual(oldIndexes);
      const beforeRefusal = await queryDatabase(
        database,
        `select * from karst.version_activations`,
      );
      // Opening establishes the schema in its own transaction; the refused
      // activation then rolls back without a version row.
      await expect(binding.activate(stale, transition)).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "conflicting-version-activation-selector" } },
      });
      await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
        rows: [{ name: versionActivationsUniqueIndexName() }],
      });
      await expect(
        queryDatabase(database, `select * from karst.version_activations`),
      ).resolves.toEqual(beforeRefusal);
      statements.length = 0;
      await expect(
        runProductionProjectShapeLifecycle({ ...lifecycle, activationInput: recaptured }),
      ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
      // An exact record retry ignores its now-stale predecessor at both entry points.
      await expect(binding.activate(recaptured, transition)).resolves.toMatchObject({
        transaction: { kind: "pg-lsn" },
      });
      await expect(
        runProductionProjectShapeLifecycle({ ...lifecycle, activationInput: recaptured }),
      ).resolves.toBeUndefined();
      await expect(
        runProductionProjectShapeLifecycle({
          ...lifecycle,
          activationInput: { ...original, viewMode: "historical" },
        }),
      ).resolves.toBeUndefined();
      for (const input of [original, recaptured]) {
        await expect(
          binding.exactAcceptedActivation(input.tenantId, input.acceptedSelector.acceptedRecordId),
        ).resolves.toEqual({ moduleId: input.moduleId, acceptedSelector: input.acceptedSelector });
      }
      await expect(binding.latestAcceptedActivation(original.tenantId)).resolves.toEqual({
        moduleId: recaptured.moduleId,
        acceptedSelector: recaptured.acceptedSelector,
      });
      await expect(
        queryDatabase(
          database,
          `select "acceptedHead", "acceptedRevisionId", "acceptedRecordId"
           from karst.version_activations order by "activatedSeq"`,
        ),
      ).resolves.toMatchObject({
        rows: [original, recaptured].map(({ acceptedSelector }) => ({
          acceptedHead: acceptedSelector.head,
          acceptedRevisionId: acceptedSelector.acceptedRevisionId,
          acceptedRecordId: acceptedSelector.acceptedRecordId,
        })),
      });
      await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
        rows: [{ name: versionActivationsUniqueIndexName() }],
      });
      await expect(
        queryDatabase(database, `select * from karst.shape_registry`),
      ).resolves.toMatchObject({ rows: beforeShapes.rows });
      await expect(
        queryDatabase(database, `select * from karst.change_facts`),
      ).resolves.toMatchObject({ rows: beforeFacts.rows });
      await expect(queryDatabase(database, `select title from public.task`)).resolves.toMatchObject(
        { rows: [{ title: "keep" }] },
      );
      expect(
        statements.some((statement) =>
          /\b(?:create|alter|drop)\s+(?:table|trigger)\b/i.test(statement),
        ),
      ).toBe(false);
    },
    30_000,
  );

  it("does not treat a candidate entity subset as an exact retry or metadata-only module reuse", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const task: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        legacy: { type: { kind: "string" }, optional: true },
      },
    };
    const project: EntityStatement = {
      stmt: "entity",
      name: "Project",
      fields: { name: { type: { kind: "string" } } },
    };
    const fullProjection = projectShape([task, project]);
    const subsetProjection = projectShape([task]);
    const port = portFor(database);
    await runProductionProjectShapeLifecycle({
      port,
      projection: fullProjection,
      tenantId: "tenant-1",
      activeVersion: "module-subset",
      readVersionEntities: async () => [task, project],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-subset",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [
          { entity: "Project", ordinal: 0, contentId: "project-v1" },
          { entity: "Task", ordinal: 0, contentId: "task-v1" },
        ],
      },
    });
    await expect(
      createShapeDatabaseTransactionBinding(port, fullProjection).readCurrentShapeRoster(),
    ).resolves.toMatchObject([
      { entity: "Project", ordinal: 0, contentId: "project-v1" },
      { entity: "Task", ordinal: 0, contentId: "task-v1" },
    ]);
    await expect(
      preflightProductionProjectShapeActivation({
        port,
        tenantId: "tenant-1",
        activeVersion: "module-subset",
        entities: [task],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-subset",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "conflicting-version-activation-projection" } },
    });
    await expect(
      createShapeDatabaseTransactionBinding(port, subsetProjection).activate(
        {
          tenantId: "tenant-1",
          moduleId: "module-subset",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
        {
          kind: "compatible",
          packet: identityCompatibleTransition(subsetProjection),
        },
      ),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "conflicting-version-activation-projection" } },
    });
    const nextTask: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([nextTask, project]),
        tenantId: "tenant-1",
        activeVersion: "module-subset",
        readVersionEntities: async () => [nextTask, project],
        priorEntities: [task],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-subset",
          acceptedSelector: SUCCESSOR_SELECTOR,
          expectedPriorActivation: {
            moduleId: "module-subset",
            acceptedSelector: ACCEPTED_SELECTOR,
            shapes: [
              { entity: "Project", ordinal: 0, contentId: "project-v1" },
              { entity: "Task", ordinal: 0, contentId: "task-v1" },
            ],
          },
          shapes: [
            { entity: "Project", ordinal: 0, contentId: "project-v1" },
            { entity: "Task", ordinal: 1, contentId: "task-v2" },
          ],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "authoritative-prior-version-unreadable" } },
    });
    await expect(database.query(`select * from karst.retained_storage`)).resolves.toMatchObject({
      rows: [],
    });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'legacy'`,
      ),
    ).resolves.toMatchObject({ rows: [{ attname: "legacy" }] });
    await expect(
      createShapeDatabaseTransactionBinding(port, subsetProjection).activate(
        {
          tenantId: "tenant-1",
          moduleId: "module-subset",
          acceptedSelector: SUCCESSOR_SELECTOR,
          expectedPriorActivation: {
            moduleId: "module-subset",
            acceptedSelector: ACCEPTED_SELECTOR,
            shapes: [
              { entity: "Project", ordinal: 0, contentId: "project-v1" },
              { entity: "Task", ordinal: 0, contentId: "task-v1" },
            ],
          },
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
        {
          kind: "compatible",
          packet: identityCompatibleTransition(subsetProjection),
        },
      ),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(
      database.query(`select "acceptedRevisionId" from karst.version_activations`),
    ).resolves.toMatchObject({
      rows: [{ acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId }],
    });
    await expect(
      database.query(`select to_regclass('public.project') as relation`),
    ).resolves.toMatchObject({ rows: [{ relation: expect.anything() }] });
  }, 30_000);

  it("refuses reuse of an accepted record with a different selector or module", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    const projection = projectShape([entity]);
    const base = {
      port,
      projection,
      tenantId: "tenant-1",
      readVersionEntities: async () => [entity],
    };
    const original: ActivationInput = {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    await runProductionProjectShapeLifecycle({
      ...base,
      activeVersion: original.moduleId,
      activationInput: original,
    });
    const before = await database.query(`select * from karst.version_activations`);
    const binding = createShapeDatabaseTransactionBinding(port, projection);
    const changedSelectors = [
      { ...ACCEPTED_SELECTOR, acceptedRevisionId: SUCCESSOR_SELECTOR.acceptedRevisionId },
      ...Object.entries({
        sessionId: "other-session",
        walEpoch: "other-epoch",
        seq: 2,
        projectId: SUCCESSOR_SELECTOR.acceptedRevisionId.replace("apr2_", "npr2_"),
      }).map(([key, value]) => ({
        ...ACCEPTED_SELECTOR,
        head: { ...ACCEPTED_SELECTOR.head, [key]: value },
      })),
    ];
    const conflictingInputs: ActivationInput[] = [
      { ...original, moduleId: "module-other" },
      ...changedSelectors.map((acceptedSelector) => ({ ...original, acceptedSelector })),
    ];
    for (const input of conflictingInputs) {
      const fault = {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "conflicting-version-activation-selector" } },
      };
      await expect(
        preflightProductionProjectShapeActivation({
          port,
          tenantId: input.tenantId,
          activeVersion: input.moduleId,
          entities: [entity],
          activationInput: input,
        }),
      ).rejects.toMatchObject(fault);
      await expect(
        runProductionProjectShapeLifecycle({
          ...base,
          activeVersion: input.moduleId,
          activationInput: input,
        }),
      ).rejects.toMatchObject(fault);
      await expect(
        binding.activate(input, {
          kind: "compatible",
          packet: identityCompatibleTransition(projection),
        }),
      ).rejects.toMatchObject(fault);
    }
    await expect(database.query(`select * from karst.version_activations`)).resolves.toEqual(
      before,
    );
  }, 30_000);

  it("applies an additive accepted occurrence without target bootstrap and restarts with the reused module", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([previous]),
      tenantId: "tenant-1",
      activeVersion: "module-same",
      readVersionEntities: async () => [previous],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-same",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    const beforeIndexes = await versionActivationUniqueIndexes(database);
    expect(
      await createShapeDatabaseTransactionBinding(
        port,
        projectShape([previous]),
      ).canonicalDatabaseKind(),
    ).toBe("realized");
    await startProductionProjectShape(port, projectShape([next]));
    const successorActivation = {
      tenantId: "tenant-1",
      moduleId: "module-same",
      acceptedSelector: SUCCESSOR_SELECTOR,
      expectedPriorActivation: {
        moduleId: "module-same",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
      shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
    } satisfies ActivationInput;
    await expect(
      preflightProductionProjectShapeActivation({
        port,
        tenantId: "tenant-1",
        activeVersion: "module-same",
        entities: [next],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-same",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: successorActivation.shapes,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "conflicting-version-activation-projection" } },
    });
    await expect(
      preflightProductionProjectShapeActivation({
        port,
        tenantId: "tenant-1",
        activeVersion: "module-same",
        entities: [next],
        activationInput: successorActivation,
      }),
    ).resolves.toBeUndefined();
    const missingPrior = observingPort(database);
    await expect(
      runProductionProjectShapeLifecycle({
        port: missingPrior.port,
        projection: projectShape([next]),
        tenantId: "tenant-1",
        activeVersion: "module-same",
        readVersionEntities: async () => [previous],
        activationInput: successorActivation,
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "authoritative-prior-version-unreadable" } },
    });
    expect(missingPrior.events).not.toContain("rolledBack");
    await expect(
      database.query(`select "acceptedRevisionId" from karst.version_activations`),
    ).resolves.toMatchObject({
      rows: [{ acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId }],
    });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'tag'`,
      ),
    ).resolves.toMatchObject({ rows: [] });

    const observed = observingPort(database);
    await expect(
      runProductionProjectShapeLifecycle({
        port: observed.port,
        projection: projectShape([next]),
        tenantId: "tenant-1",
        activeVersion: "module-same",
        readVersionEntities: async () => [previous],
        priorEntities: [previous],
        activationInput: successorActivation,
      }),
    ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    expect(observed.events).not.toContain("rolledBack");
    await expect(
      database.query(
        `select "moduleId", "acceptedRevisionId", "acceptedRecordId"
         from karst.version_activations order by "activatedSeq"`,
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          moduleId: "module-same",
          acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
          acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
        },
        {
          moduleId: "module-same",
          acceptedRevisionId: SUCCESSOR_SELECTOR.acceptedRevisionId,
          acceptedRecordId: SUCCESSOR_SELECTOR.acceptedRecordId,
        },
      ],
    });
    await expect(
      database.query(
        `select "entity", "ordinal", "contentId" from karst.shape_registry order by "ordinal"`,
      ),
    ).resolves.toMatchObject({
      rows: [
        { entity: "Task", ordinal: 0, contentId: "task-v1" },
        { entity: "Task", ordinal: 1, contentId: "task-v2" },
      ],
    });
    await expect(versionActivationUniqueIndexes(database)).resolves.toEqual(beforeIndexes);
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'tag'`,
      ),
    ).resolves.toMatchObject({ rows: [{ attname: "tag" }] });
    await expect(
      createShapeDatabaseTransactionBinding(port, projectShape([next])).latestAcceptedActivation(
        "tenant-1",
      ),
    ).resolves.toMatchObject({
      moduleId: "module-same",
      acceptedSelector: SUCCESSOR_SELECTOR,
    });
    const factsBeforeRestart = await database.query(`select * from karst.change_facts`);
    expect(factsBeforeRestart.rows).toMatchObject([{ kind: "shape", scope: "table:task" }]);
    await startProductionProjectShape(port, projectShape([next]));
    await expect(database.query(`select * from karst.change_facts`)).resolves.toMatchObject({
      rows: factsBeforeRestart.rows,
    });
  }, 30_000);

  it("retains a removed field for a new accepted occurrence that reuses the module", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const initial: EntityStatement = {
      stmt: "entity",
      name: "Todo",
      fields: { title: { type: { kind: "string" } } },
    };
    const additive: EntityStatement = {
      stmt: "entity",
      name: "Todo",
      fields: {
        title: { type: { kind: "string" } },
        note: { type: { kind: "string" }, optional: true },
      },
    };
    const removed: EntityStatement = {
      stmt: "entity",
      name: "Todo",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([initial]),
      tenantId: "tenant-1",
      activeVersion: "module-same-removal",
      readVersionEntities: async () => [initial],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-same-removal",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Todo", ordinal: 0, contentId: "todo-v1" }],
      },
    });
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([additive]),
      tenantId: "tenant-1",
      activeVersion: "module-same-removal",
      readVersionEntities: async () => [initial],
      priorEntities: [initial],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-same-removal",
        acceptedSelector: SUCCESSOR_SELECTOR,
        expectedPriorActivation: {
          moduleId: "module-same-removal",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Todo", ordinal: 0, contentId: "todo-v1" }],
        },
        shapes: [{ entity: "Todo", ordinal: 1, contentId: "todo-v2" }],
      },
    });
    await database.query(`insert into public.todo (id, title, note) values ($1, 'one', 'keep')`, [
      ROW_ID,
    ]);

    const result = await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([removed]),
      tenantId: "tenant-1",
      activeVersion: "module-same-removal",
      readVersionEntities: async () => [additive],
      priorEntities: [additive],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-same-removal",
        acceptedSelector: THIRD_SELECTOR,
        expectedPriorActivation: {
          moduleId: "module-same-removal",
          acceptedSelector: SUCCESSOR_SELECTOR,
          shapes: [{ entity: "Todo", ordinal: 1, contentId: "todo-v2" }],
        },
        shapes: [{ entity: "Todo", ordinal: 0, contentId: "todo-v1" }],
      },
    });

    expect(result).toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(
      database.query(
        `select "acceptedRevisionId" from karst.version_activations order by "activatedSeq"`,
      ),
    ).resolves.toMatchObject({
      rows: [
        { acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId },
        { acceptedRevisionId: SUCCESSOR_SELECTOR.acceptedRevisionId },
        { acceptedRevisionId: THIRD_SELECTOR.acceptedRevisionId },
      ],
    });
    await expect(
      database.query(`select note from public.todo where id=$1`, [ROW_ID]),
    ).resolves.toMatchObject({ rows: [{ note: "keep" }] });
    await expect(
      createShapeDatabaseCleanupBinding(port, projectShape([removed])).list(),
    ).resolves.toMatchObject([{ entity: "Todo", columns: [{ field: "note", physical: "note" }] }]);
  }, 30_000);

  it("composes the accepted successor and refuses supplied prior entities that disagree with it", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const latest: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const candidate: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        email: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-prior": [previous],
      "module-successor": [latest],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([previous]),
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    await initializeProjectChangeJournal(port);
    const result = await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([latest]),
      tenantId: "tenant-1",
      activeVersion: "module-successor",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-successor",
        acceptedSelector: SUCCESSOR_SELECTOR,
        expectedPriorActivation: {
          moduleId: "module-prior",
          acceptedSelector: ACCEPTED_SELECTOR,
        },
        shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
      },
    });
    expect(result?.transaction).toMatchObject({ kind: "pg-lsn" });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'tag'`,
      ),
    ).resolves.toMatchObject({ rows: [{ attname: "tag" }] });
    await expect(
      createShapeDatabaseTransactionBinding(port, projectShape([latest])).latestAcceptedActivation(
        "tenant-1",
      ),
    ).resolves.toMatchObject({ moduleId: "module-successor" });
    const beforeActivations = await database.query(
      `select "moduleId" from karst.version_activations order by "moduleId"`,
    );
    const beforeShapes = await database.query(
      `select "entity", "contentId" from karst.shape_registry order by "contentId"`,
    );
    const beforeIndexes = await versionActivationUniqueIndexes(database);
    const observed = observingPort(database);
    await expect(
      runProductionProjectShapeLifecycle({
        port: observed.port,
        projection: projectShape([candidate]),
        tenantId: "tenant-1",
        activeVersion: "module-prior",
        readVersionEntities: async (version) => versions[version],
        priorEntities: [previous],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-prior",
          acceptedSelector: THIRD_SELECTOR,
          expectedPriorActivation: {
            moduleId: "module-successor",
            acceptedSelector: SUCCESSOR_SELECTOR,
          },
          shapes: [{ entity: "Task", ordinal: 2, contentId: "task-v3" }],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "vehicle-failure" } },
    });
    expect(observed.events).toContain("rolledBack");
    await expect(
      database.query(`select "moduleId" from karst.version_activations order by "moduleId"`),
    ).resolves.toEqual(beforeActivations);
    await expect(
      database.query(`select "entity", "contentId" from karst.shape_registry order by "contentId"`),
    ).resolves.toEqual(beforeShapes);
    await expect(versionActivationUniqueIndexes(database)).resolves.toEqual(beforeIndexes);
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname in ('tag', 'email')`,
      ),
    ).resolves.toMatchObject({ rows: [{ attname: "tag" }] });
    await expect(
      createShapeDatabaseTransactionBinding(port, projectShape([latest])).latestAcceptedActivation(
        "tenant-1",
      ),
    ).resolves.toMatchObject({ moduleId: "module-successor" });
    await expect(
      createShapeDatabaseTransactionBinding(port, projectShape([latest])).latestAcceptedActivation(
        "tenant-1",
        "module-prior",
      ),
    ).resolves.toMatchObject({ moduleId: "module-prior" });
  }, 30_000);

  it("does not restore blob guards before refusing a missing successor selector", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Asset",
      fields: { payload: { type: { kind: "blob" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Asset",
      fields: {
        payload: { type: { kind: "blob" } },
        title: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-prior": [previous],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([previous]),
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Asset", ordinal: 0, contentId: "asset-v1" }],
      },
    });
    await database.exec(
      BLOB_GUARD_TRIGGER_NAMES.map(
        (name) => `drop trigger if exists ${name} on public.asset;`,
      ).join("\n"),
    );
    const before = await database.query<{ name: string }>(
      `select tgname as name from pg_catalog.pg_trigger
        where tgrelid='public.asset'::regclass and not tgisinternal`,
    );
    expect(before.rows).toEqual([]);
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([next]),
        tenantId: "tenant-1",
        activeVersion: "module-successor",
        readVersionEntities: async (version) => versions[version],
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    await expect(
      database.query<{ name: string }>(
        `select tgname as name from pg_catalog.pg_trigger
        where tgrelid='public.asset'::regclass and not tgisinternal`,
      ),
    ).resolves.toMatchObject({ rows: [] });
    await expect(
      createShapeDatabaseTransactionBinding(
        port,
        projectShape([previous]),
      ).latestAcceptedActivation("tenant-1"),
    ).resolves.toMatchObject({ moduleId: "module-prior" });
  }, 30_000);

  it("retains a removed field and its cleanup plan across restart", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        legacy: { type: { kind: "string" }, optional: true },
      },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-prior": [previous],
      "module-open": [next],
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([previous]),
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    const opened = await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([next]),
      tenantId: "tenant-1",
      activeVersion: "module-open",
      readVersionEntities: async (version) => versions[version],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-open",
        acceptedSelector: SUCCESSOR_SELECTOR,
        expectedPriorActivation: {
          moduleId: "module-prior",
          acceptedSelector: ACCEPTED_SELECTOR,
        },
        shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
      },
    });
    expect(opened).toMatchObject({ transaction: { kind: "pg-lsn" } });
    const binding = createShapeDatabaseTransactionBinding(port, projectShape([next]));
    const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([next]));
    const stored = await cleanup.list();
    expect(stored).toMatchObject([{ entity: "Task", columns: [{ field: "legacy" }] }]);
    expect(stored[0]!.cleanupId).toEqual(expect.stringMatching(/^rc1_/));

    await startProductionProjectShape(port, projectShape([next]));
    await expect(cleanup.list()).resolves.toEqual(stored);
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
          and attname = 'legacy'`,
      ),
    ).resolves.toMatchObject({ rows: [{ attname: "legacy" }] });
    await expect(binding.bootstrap()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
    });
  }, 30_000);

  it("refuses an unreadable accepted prior version on a realized database", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const previous: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const next: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        tag: { type: { kind: "string" }, optional: true },
      },
    };
    const port = portFor(database);
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([previous]),
      tenantId: "tenant-1",
      activeVersion: "module-prior",
      readVersionEntities: async () => [previous],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-prior",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([next]),
        tenantId: "tenant-1",
        activeVersion: "module-successor",
        readVersionEntities: async () => undefined,
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-successor",
          acceptedSelector: SUCCESSOR_SELECTOR,
          expectedPriorActivation: {
            moduleId: "module-prior",
            acceptedSelector: ACCEPTED_SELECTOR,
          },
          shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "authoritative-prior-version-unreadable" } },
    });
  }, 30_000);

  it("refuses default first boot without an accepted selector and does not mutate", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const observed = observingPort(database);
    const hostActivations: string[] = [];

    await expect(
      runProductionProjectShapeLifecycle({
        port: observed.port,
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-first",
        readVersionEntities: async () => [entity],
      }).then((result) => {
        hostActivations.push("module-first");
        return result;
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    expect(hostActivations).toEqual([]);
    expect(observed.events.filter((event) => event === "committed")).toHaveLength(0);
    expect(observed.events).not.toContain("rolledBack");
    expect(await publicAndKarstTables(database)).toEqual([]);
  }, 30_000);

  it("completes first activation on a realized catalog that has zero version rows", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    const projection = projectShape([entity]);
    await createShapeDatabaseTransactionBinding(port, projection).bootstrap();
    await expect(database.query(`select * from karst.version_activations`)).resolves.toMatchObject({
      rows: [],
    });

    const result = await runProductionProjectShapeLifecycle({
      port,
      projection,
      tenantId: "tenant-1",
      activeVersion: "module-first",
      readVersionEntities: async () => [entity],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-first",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
      },
    });
    expect(result?.transaction).toMatchObject({ kind: "pg-lsn" });
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-first" }] });
    await expect(database.query(`select * from karst.change_facts`)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("refuses a realized catalog with zero activations when selector input is missing", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const port = portFor(database);
    await createShapeDatabaseTransactionBinding(port, projectShape([entity])).bootstrap();
    const before = await publicAndKarstTables(database);

    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-first",
        readVersionEntities: async () => [entity],
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    expect(await publicAndKarstTables(database)).toEqual(before);
    await expect(database.query(`select * from karst.version_activations`)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("does not add the accepted-occurrence unique index when a realized-zero catalog is missing the selector", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await execMetadataWithoutActivationUnique(database);
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });

    await expect(
      runProductionProjectShapeLifecycle({
        port: portFor(database),
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-first",
        readVersionEntities: async () => [entity],
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    await expect(database.query(`select * from karst.version_activations`)).resolves.toMatchObject({
      rows: [],
    });
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("does not add the accepted-occurrence unique index when an identical-schema successor is missing the selector", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await execMetadataWithoutActivationUnique(database);
    await insertPlatformVersionActivation(database, {
      tenantId: "tenant-1",
      moduleId: "module-prior",
      acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
      acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
    });
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });

    await expect(
      runProductionProjectShapeLifecycle({
        port: portFor(database),
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-successor",
        readVersionEntities: async () => [entity],
        priorEntities: [entity],
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "missing-successor-activation-input" } },
    });
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-prior" }] });
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("installs uniqueness in admitted activation without duplicating the accepted row", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await execMetadataWithoutActivationUnique(database);
    await insertPlatformVersionActivation(database, {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
      acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
    });
    await database.query(
      `insert into karst.shape_registry ("entity","ordinal","contentId","lsn")
       values ('Task',0,'task-v1','0/1'::pg_lsn)`,
    );
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });
    const projection = projectShape([entity]);
    const input = {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };

    await expect(
      createShapeDatabaseTransactionBinding(portFor(database), projection).activate(input, {
        kind: "compatible",
        packet: identityCompatibleTransition(projection),
      }),
    ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-first" }] });
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [{ name: versionActivationsUniqueIndexName() }],
    });
  }, 30_000);

  it("refuses admitted activation uniqueness when duplicate logical rows already exist", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await execMetadataWithoutActivationUnique(database);
    await insertPlatformVersionActivation(database, {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
      acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
    });
    await insertPlatformVersionActivation(database, {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
      acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
    });
    const before = await database.query(
      `select "acceptedRevisionId" from karst.version_activations order by "activatedSeq"`,
    );
    const projection = projectShape([entity]);

    await expect(
      createShapeDatabaseTransactionBinding(portFor(database), projection).activate(
        {
          tenantId: "tenant-1",
          moduleId: "module-first",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
        {
          kind: "compatible",
          packet: identityCompatibleTransition(projection),
        },
      ),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(
      database.query(
        `select "acceptedRevisionId" from karst.version_activations order by "activatedSeq"`,
      ),
    ).resolves.toEqual(before);
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });
  }, 30_000);

  it("refuses a canonical-named activation index with the wrong occurrence key", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await execMetadataWithoutActivationUnique(database);
    await insertPlatformVersionActivation(database, {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
      acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
    });
    const indexName = versionActivationsUniqueIndexName().replaceAll('"', '""');
    await database.exec(
      `create unique index "${indexName}" on karst.version_activations ("tenantId", "moduleId")`,
    );
    const before = await database.query(`select * from karst.version_activations`);
    const projection = projectShape([entity]);

    await expect(
      createShapeDatabaseTransactionBinding(portFor(database), projection).activate(
        {
          tenantId: "tenant-1",
          moduleId: "module-first",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
        { kind: "compatible", packet: identityCompatibleTransition(projection) },
      ),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(database.query(`select * from karst.version_activations`)).resolves.toEqual(
      before,
    );
  }, 30_000);

  it("converges the accepted-occurrence unique index on a rendered metadata catalog without duplicating the accepted row", async () => {
    const database = await openPostgresTestDatabase();
    openDatabases.add(database);
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    await execMetadataWithoutActivationUnique(database);
    await insertPlatformVersionActivation(database, {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedRevisionId: ACCEPTED_SELECTOR.acceptedRevisionId,
      acceptedRecordId: ACCEPTED_SELECTOR.acceptedRecordId,
    });
    await database.query(
      `insert into karst.shape_registry ("entity","ordinal","contentId","lsn")
       values ('Task',0,'task-v1','0/1'::pg_lsn)`,
    );
    await database.exec(`
      create table public.task (
        id uuid primary key,
        title text not null
      )
    `);
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [],
    });

    await expect(
      runProductionProjectShapeLifecycle({
        port: portFor(database),
        projection: projectShape([entity]),
        tenantId: "tenant-1",
        activeVersion: "module-first",
        readVersionEntities: async () => [entity],
        activationInput: {
          tenantId: "tenant-1",
          moduleId: "module-first",
          acceptedSelector: ACCEPTED_SELECTOR,
          shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
        },
      }),
    ).resolves.toBeUndefined();
    await expect(
      database.query(`select "moduleId" from karst.version_activations`),
    ).resolves.toMatchObject({ rows: [{ moduleId: "module-first" }] });
    await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
      rows: [{ name: versionActivationsUniqueIndexName() }],
    });
  }, 30_000);

  describe("Karst schema-state marker", () => {
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    const firstInput: ActivationInput = {
      tenantId: "tenant-1",
      moduleId: "module-first",
      acceptedSelector: ACCEPTED_SELECTOR,
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const successorInput: ActivationInput = {
      tenantId: "tenant-1",
      moduleId: "module-successor",
      acceptedSelector: SUCCESSOR_SELECTOR,
      expectedPriorActivation: { moduleId: "module-first", acceptedSelector: ACCEPTED_SELECTOR },
      shapes: [{ entity: "Task", ordinal: 0, contentId: "task-v1" }],
    };
    const lifecycle = (port: DatabasePort, activationInput: ActivationInput) =>
      runProductionProjectShapeLifecycle({
        port,
        projection,
        tenantId: "tenant-1",
        activeVersion: activationInput.moduleId,
        readVersionEntities: async () => [entity],
        priorEntities: [entity],
        activationInput,
      });
    const schemaIntrospection =
      /pg_catalog\.(?:pg_attribute|pg_constraint|pg_index)\b|obj_description/;
    const sentStatements = (statements: readonly string[]) =>
      statements.filter((statement) => !/^SET LOCAL search_path/i.test(statement));
    const marker = async (database: TestDatabase) =>
      (
        await queryDatabase<{ state: string | null }>(
          database,
          `select obj_description('karst.version_activations'::regclass, 'pg_class') as state`,
        )
      ).rows[0]?.state;
    const openPGlite = (): PGlite => {
      const database = new PGlite();
      openDatabases.add(database);
      return database;
    };

    it("records an activation on an opened database without schema verification", async () => {
      // A project without entities: every catalog read would be Karst schema work.
      const database = openPGlite();
      const statements: string[] = [];
      const port = portFor(database, statements);
      const run = (activationInput: ActivationInput) =>
        runProductionProjectShapeLifecycle({
          port,
          projection: projectShape([]),
          tenantId: "tenant-1",
          activeVersion: activationInput.moduleId,
          readVersionEntities: async () => [],
          priorEntities: [],
          activationInput: { ...activationInput, shapes: [] },
        });
      await run(firstInput);
      await initializeProjectChangeJournal(port);
      await createShapeDatabaseTransactionBinding(port, projectShape([])).establishKarstSchema();
      statements.length = 0;

      await expect(
        run({
          ...successorInput,
          expectedPriorActivation: { ...successorInput.expectedPriorActivation!, shapes: [] },
        }),
      ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
      expect(
        sentStatements(statements).filter((statement) => schemaIntrospection.test(statement)),
      ).toEqual([]);
      expect(
        statements.filter((statement) => /^create\s+(?:unique\s+)?index\b/i.test(statement)),
      ).toEqual([]);
      await expect(
        queryDatabase(
          database,
          `select "moduleId" from karst.version_activations order by "activatedSeq"`,
        ),
      ).resolves.toMatchObject({
        rows: [{ moduleId: "module-first" }, { moduleId: "module-successor" }],
      });
    }, 30_000);

    it("opens a database with a matching marker in one catalog read", async () => {
      const database = openPGlite();
      await lifecycle(portFor(database), firstInput);
      expect(await marker(database)).toMatch(/^server-host-karst-tables:v1:[0-9a-f]{64}$/);
      const statements: string[] = [];
      const binding = createShapeDatabaseTransactionBinding(
        portFor(database, statements),
        projection,
      );

      await binding.establishKarstSchema();
      expect(sentStatements(statements)).toHaveLength(1);
      expect(statements.join("\n")).toMatch(/obj_description/);
      statements.length = 0;
      await binding.establishKarstSchema();
      expect(statements).toEqual([]);
    }, 30_000);

    it("converges and verifies an unmarked catalog, then marks it", async () => {
      const database = openPGlite();
      await execMetadataWithoutActivationUnique(database);
      // The worker boot DDL owns the schema comment; the marker leaves it alone.
      await database.exec(`comment on schema karst is 'boot-ddl worker-digest'`);
      expect(await marker(database)).toBeNull();
      const statements: string[] = [];

      await createShapeDatabaseTransactionBinding(
        portFor(database, statements),
        projection,
      ).establishKarstSchema();
      await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
        rows: [{ name: versionActivationsUniqueIndexName() }],
      });
      expect(statements.some((statement) => /pg_catalog\.pg_attribute\b/.test(statement))).toBe(
        true,
      );
      expect(await marker(database)).toMatch(/^server-host-karst-tables:v1:/);
      await expect(
        queryDatabase(
          database,
          `select obj_description('karst'::regnamespace, 'pg_namespace') as state`,
        ),
      ).resolves.toMatchObject({ rows: [{ state: "boot-ddl worker-digest" }] });
    }, 30_000);

    it("re-converges a catalog whose marker names another schema", async () => {
      const database = openPGlite();
      await lifecycle(portFor(database), firstInput);
      await database.exec(`
        drop index karst."${versionActivationsUniqueIndexName()}";
        comment on table karst.version_activations is 'server-host-karst-tables:v1:older';
      `);

      await createShapeDatabaseTransactionBinding(
        portFor(database),
        projection,
      ).establishKarstSchema();
      await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
        rows: [{ name: versionActivationsUniqueIndexName() }],
      });
      expect(await marker(database)).toMatch(/^server-host-karst-tables:v1:[0-9a-f]{64}$/);
    }, 30_000);

    it("rolls the marker back with a failed convergence", async () => {
      const database = openPGlite();
      await execMetadataWithoutActivationUnique(database);
      await database.exec(`
        create unique index version_activations_tenant_module_unique
          on karst.version_activations ("tenantId", "moduleId", "acceptedRecordId", "lsn");
      `);
      for (let copy = 0; copy < 2; copy += 1) {
        await queryDatabase(
          database,
          `insert into karst.version_activations
             ("tenantId","moduleId","acceptedHead","acceptedRevisionId","acceptedRecordId","lsn")
           values ($1,$2,$3::jsonb,$4,$5,$6::pg_lsn)`,
          [
            "tenant-1",
            "module-first",
            JSON.stringify(ACCEPTED_SELECTOR.head),
            ACCEPTED_SELECTOR.acceptedRevisionId,
            ACCEPTED_SELECTOR.acceptedRecordId,
            `0/${copy + 1}`,
          ],
        );
      }

      await expect(
        createShapeDatabaseTransactionBinding(portFor(database), projection).establishKarstSchema(),
      ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
      // The superseded-index drop, the failed unique index and the marker share one transaction.
      await expect(versionActivationUniqueIndexes(database)).resolves.toMatchObject({
        rows: [{ name: "version_activations_tenant_module_unique" }],
      });
      expect(await marker(database)).toBeNull();
    }, 30_000);

    it("refuses an activation after an out-of-band index drop instead of duplicating rows", async () => {
      const database = openPGlite();
      const port = portFor(database);
      await lifecycle(port, firstInput);
      await initializeProjectChangeJournal(port);
      await database.exec(`drop index karst."${versionActivationsUniqueIndexName()}"`);
      const before = await queryDatabase(database, `select * from karst.version_activations`);

      await expect(lifecycle(port, successorInput)).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
      });
      await expect(
        queryDatabase(database, `select * from karst.version_activations`),
      ).resolves.toEqual(before);
      // An exact retry writes nothing and still succeeds.
      await expect(lifecycle(port, firstInput)).resolves.toBeUndefined();
    }, 30_000);

    it.each([["column", `alter table karst.version_activations drop column "buildInputs"`]])(
      "refuses an activation after an out-of-band %s drop with a coded diagnostic",
      async (_, ddl) => {
        const database = openPGlite();
        const port = portFor(database);
        await lifecycle(port, firstInput);
        await initializeProjectChangeJournal(port);
        await database.exec(ddl);
        const before = await queryDatabase(
          database,
          `select "moduleId" from karst.version_activations`,
        );

        await expect(lifecycle(port, successorInput)).rejects.toMatchObject({
          code: "KST_DATABASE_EXECUTION_FAILED",
        });
        await expect(
          queryDatabase(database, `select "moduleId" from karst.version_activations`),
        ).resolves.toEqual(before);
      },
      30_000,
    );
  });
});

describe("an unchanged live successor's activation row", () => {
  const TASK: EntityStatement = {
    stmt: "entity",
    name: "Task",
    fields: { title: { type: { kind: "string" } } },
  };
  const TASK_TAGGED: EntityStatement = {
    stmt: "entity",
    name: "Task",
    fields: {
      title: { type: { kind: "string" } },
      tag: { type: { kind: "string" }, optional: true },
    },
  };
  const TASK_V1 = { entity: "Task", ordinal: 0, contentId: "task-v1" };
  const SELECTORS = [ACCEPTED_SELECTOR, SUCCESSOR_SELECTOR, THIRD_SELECTOR] as const;
  const occurrence = (
    index: number,
    prior: number,
    shapes: ActivationInput["shapes"] = [TASK_V1],
  ): ActivationInput => ({
    tenantId: "tenant-1",
    moduleId: `module-${index}`,
    acceptedSelector: SELECTORS[index]!,
    expectedPriorActivation: {
      moduleId: `module-${prior}`,
      acceptedSelector: SELECTORS[prior]!,
      shapes: [TASK_V1],
    },
    shapes,
  });
  /** One successor lifecycle as the live host child runs it; returns its deferred row write. */
  const successor = async (
    port: DatabasePort,
    input: ActivationInput,
    entities: readonly EntityStatement[] = [TASK],
  ) => {
    let write: (() => Promise<unknown>) | undefined;
    const result = await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape(entities),
      tenantId: "tenant-1",
      activeVersion: input.moduleId,
      readVersionEntities: async () => [TASK],
      priorEntities: [TASK],
      activationInput: input,
      deferUnchangedActivation: (deferred) => {
        write = deferred;
      },
    });
    return { result, write };
  };
  const opened = async () => {
    const database = new PGlite();
    openDatabases.add(database);
    const statements: string[] = [];
    const port = portFor(database, statements);
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([TASK]),
      tenantId: "tenant-1",
      activeVersion: "module-0",
      readVersionEntities: async () => [TASK],
      activationInput: {
        tenantId: "tenant-1",
        moduleId: "module-0",
        acceptedSelector: ACCEPTED_SELECTOR,
        shapes: [TASK_V1],
      },
    });
    await initializeProjectChangeJournal(port);
    // A host establishes the Karst schema when it opens the database.
    await createShapeDatabaseTransactionBinding(port, projectShape([TASK])).establishKarstSchema();
    return { database, port, statements };
  };
  const activations = async (database: PGlite) =>
    (
      await queryDatabase<{ moduleId: string }>(
        database,
        `select "moduleId" from karst.version_activations order by "activatedSeq"`,
      )
    ).rows.map((row) => row.moduleId);
  const shapeFacts = async (database: PGlite) =>
    (await queryDatabase(database, `select kind from karst.change_facts`)).rows;

  it("writes the row and the WAL position in one short transaction, in order, with no fact", async () => {
    const { database, port, statements } = await opened();
    const second = await successor(port, occurrence(1, 0));
    expect(second.result).toBeUndefined();
    statements.length = 0;

    await expect(second.write!()).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    const sent = statements.map((statement) => statement.replace(/\s+/g, " ").trim());
    expect(sent).toHaveLength(5);
    expect(sent[0]).toMatch(/^SET LOCAL search_path/i);
    expect(sent[1]).toMatch(/pg_advisory_xact_lock/);
    expect(sent[2]).toMatch(/^select .* from "karst"\."version_activations" where .* limit/);
    expect(sent[3]).toMatch(/^insert into "karst"\."version_activations"/);
    expect(sent[4]).toMatch(/pg_current_wal_insert_lsn\(\) as lsn/);
    // No table verification, entity lock, registry or retained read, blob guard or journal
    // append: no table changes shape.
    expect(sent.join("\n")).not.toMatch(
      /pg_attribute|pg_constraint|pg_index|shape_registry|retained_storage|set_config|change_/,
    );
    await expect(shapeFacts(database)).resolves.toEqual([]);

    const third = await successor(port, occurrence(2, 1));
    await third.write!();
    await expect(activations(database)).resolves.toEqual(["module-0", "module-1", "module-2"]);
    await expect(
      queryDatabase(database, `select "contentId" from karst.shape_registry`),
    ).resolves.toMatchObject({ rows: [{ contentId: "task-v1" }] });
  }, 30_000);

  it("refuses a successor whose expected predecessor is no longer latest, and retries exactly", async () => {
    const { database, port } = await opened();
    // Both read the same predecessor before either row is written.
    const winner = await successor(port, occurrence(1, 0));
    const loser = await successor(port, occurrence(2, 0));
    await winner.write!();
    await expect(loser.write!()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "conflicting-version-activation-selector" } },
    });
    // A failed reply retries the winner's row: it exists, so nothing is written twice.
    await expect(winner.write!()).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(activations(database)).resolves.toEqual(["module-0", "module-1"]);
  }, 30_000);

  it("takes the full transaction for a changed shape, verifying the tables", async () => {
    const { database, port, statements } = await opened();
    statements.length = 0;
    const changed = await successor(
      port,
      occurrence(1, 0, [{ ...TASK_V1, ordinal: 1, contentId: "task-v2" }]),
      [TASK_TAGGED],
    );
    expect(changed.write).toBeUndefined();
    expect(changed.result).toMatchObject({ transaction: { kind: "pg-lsn" } });
    expect(statements.join("\n")).toMatch(/alter table[\s\S]*pg_catalog\.pg_attribute/i);
    await expect(activations(database)).resolves.toEqual(["module-0", "module-1"]);
  }, 30_000);

  it("refuses a table-changing successor after an out-of-band drop of the change facts", async () => {
    const { database, port } = await opened();
    await database.exec(`drop table karst.change_facts`);
    await expect(
      successor(port, occurrence(1, 0, [{ ...TASK_V1, ordinal: 1, contentId: "task-v2" }]), [
        TASK_TAGGED,
      ]),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(activations(database)).resolves.toEqual(["module-0"]);
  }, 30_000);

  it("a reused module inserts its own activation row on the short path, with no fact", async () => {
    const { database, port } = await opened();
    const reuse = await successor(port, { ...occurrence(1, 0), moduleId: "module-0" });
    await expect(reuse.write!()).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(shapeFacts(database)).resolves.toEqual([]);
    await expect(activations(database)).resolves.toEqual(["module-0", "module-0"]);
  }, 30_000);

  it("leaves drift to an activation whose DDL changes the drifted table, which refuses it", async () => {
    const { database, port } = await opened();
    await database.exec(`alter table public.task add column extra text`);
    // Hand edits under a running project are not caught per write.
    const unchanged = await successor(port, occurrence(1, 0));
    await expect(unchanged.write!()).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    // An activation whose DDL changes the table verifies it.
    await expect(
      successor(port, occurrence(2, 1, [{ ...TASK_V1, ordinal: 1, contentId: "task-v2" }]), [
        TASK_TAGGED,
      ]),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(activations(database)).resolves.toEqual(["module-0", "module-1"]);
    // A boot whose selector has no row yet runs the full transaction, which verifies only the
    // tables its DDL changes: here none, so the drift is not reported.
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([TASK]),
        tenantId: "tenant-1",
        activeVersion: "module-2",
        readVersionEntities: async () => [TASK],
        priorEntities: [TASK],
        activationInput: occurrence(2, 1),
      }),
    ).resolves.toMatchObject({ transaction: { kind: "pg-lsn" } });
    await expect(activations(database)).resolves.toEqual(["module-0", "module-1", "module-2"]);
  }, 30_000);

  it("restarts on a recorded selector without verifying the project tables", async () => {
    const { database, port } = await opened();
    await (
      await successor(port, occurrence(1, 0))
    ).write!();
    await database.exec(`alter table public.task drop column title`);
    // The selector has its row: the restart checks only the Karst schema marker and blob guards.
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([TASK]),
        tenantId: "tenant-1",
        activeVersion: "module-1",
        readVersionEntities: async () => [TASK],
        priorEntities: [TASK],
        activationInput: occurrence(1, 0),
      }),
    ).resolves.toBeUndefined();
  }, 30_000);

  it("refuses a short write after a DDL activation moved the roster", async () => {
    const { database, port } = await opened();
    const unchanged = await successor(port, occurrence(1, 0));
    // Another successor of the same predecessor changes the shape first.
    await successor(port, occurrence(2, 0, [{ ...TASK_V1, ordinal: 1, contentId: "task-v2" }]), [
      TASK_TAGGED,
    ]);
    await expect(unchanged.write!()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
    });
    await expect(activations(database)).resolves.toEqual(["module-0", "module-2"]);
  }, 30_000);

  it("reads a realized successor's context in one statement and no transaction", async () => {
    const counted = (port: DatabasePort) => {
      let transactions = 0;
      return {
        port: {
          ...port,
          transaction: ((callback, options) => {
            transactions += 1;
            return port.transaction(callback, options);
          }) satisfies DatabasePort["transaction"],
        },
        transactions: () => transactions,
      };
    };
    const { port, statements } = await opened();
    await (
      await successor(port, occurrence(1, 0))
    ).write!();
    statements.length = 0;
    const realized = counted(port);
    await expect(
      createShapeDatabaseTransactionBinding(
        realized.port,
        projectShape([TASK]),
      ).readSuccessorContext("tenant-1", SUCCESSOR_SELECTOR.acceptedRecordId),
    ).resolves.toEqual({
      kind: "realized",
      latest: expect.objectContaining({ moduleId: "module-1" }),
      exact: expect.objectContaining({ moduleId: "module-1" }),
      roster: [expect.objectContaining(TASK_V1)],
      retained: [],
      retainedEntities: [],
    });
    expect(statements).toHaveLength(1);
    expect(realized.transactions()).toBe(0);

    // Without the Karst tables the statement fails, and one transaction reads the database kind.
    const database = await openFreshPGlite();
    openDatabases.add(database);
    const emptyStatements: string[] = [];
    const empty = counted(portFor(database, emptyStatements));
    await expect(
      createShapeDatabaseTransactionBinding(empty.port, projectShape([TASK])).readSuccessorContext(
        "tenant-1",
        SUCCESSOR_SELECTOR.acceptedRecordId,
      ),
    ).resolves.toEqual({ kind: "empty" });
    expect(empty.transactions()).toBe(1);
    expect(emptyStatements[0]).toBe(statements[0]);
  }, 30_000);

  it("refuses a successor whose early context predates another successor's row", async () => {
    const { database, port } = await opened();
    const next = occurrence(2, 1);
    const early = startShapeSuccessorContext(
      port,
      projectShape([TASK]),
      "tenant-1",
      next.acceptedSelector.acceptedRecordId,
    );
    await early.context;
    await (
      await successor(port, occurrence(1, 0))
    ).write!();
    await expect(
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([TASK]),
        tenantId: "tenant-1",
        activeVersion: next.moduleId,
        readVersionEntities: async () => [TASK],
        priorEntities: [TASK],
        activationInput: next,
        successorContext: early,
        deferUnchangedActivation: () => {
          throw new Error("a stale context must not defer a row");
        },
      }),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    await expect(activations(database)).resolves.toEqual(["module-0", "module-1"]);
  }, 30_000);

  it.each([
    ["the accepted-occurrence index", `drop index karst."${versionActivationsUniqueIndexName()}"`],
    ["a version column", `alter table karst.version_activations drop column "buildInputs"`],
  ])(
    "refuses the short row write after an out-of-band drop of %s",
    async (_, ddl) => {
      const { database, port } = await opened();
      const unchanged = await successor(port, occurrence(1, 0));
      await database.exec(ddl);
      await expect(unchanged.write!()).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
      });
      await expect(
        queryDatabase(database, `select count(*)::int as n from karst.version_activations`),
      ).resolves.toMatchObject({ rows: [{ n: 1 }] });
    },
    30_000,
  );
});

describe("physical change journal", () => {
  it("names row facts identically for the physical writer, the write stage and read dependencies", () => {
    const entities: EntityStatement[] = ["Task", "OrderLine"].map((name) => ({
      stmt: "entity",
      name,
      fields: { title: { type: { kind: "string" } } },
    }));
    const projection = projectShape(entities);
    // `recordProjectEntity` and dependencies use this map; `write-stage.ts` records the view table.
    expect([...journalTableNamesOf(projection)]).toEqual(
      entities.map((entity) => [entity.name, entityProjectionView(entity).table]),
    );
    expect(journalTableNamesOf(projection).get("OrderLine")).toBe("orderline");
    for (const [entity, table] of journalTableNamesOf(projection)) {
      expect(getTableConfig(projection.drizzleTables[entity] as never).name).toBe(table);
    }
  });

  it("rolls a project row and its facts back in the owning transaction", async () => {
    const fixture = await openFixture();
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const projection = projectShape([entity]);
    await fixture.database.exec(renderCanonicalTestDdl(Object.values(projection.drizzleTables)));
    const binder = createPhysicalDatabaseBinder(projection);
    await fixture.port.transaction(async (session) => {
      await (await binder.bind(session)).initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID);
    });

    const refusal = new Error("rollback the action");
    await expect(
      fixture.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.insertEntity("Task", { id: ROW_ID, title: "lost" });
        await physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table: "task" }]);
        throw refusal;
      }),
    ).rejects.toBe(refusal);

    await expect(
      fixture.port.readSnapshot(async (session) =>
        (await binder.bind(session)).selectEntityById("Task", ROW_ID),
      ),
    ).resolves.toBeUndefined();
    const head = await bind(fixture, (physical) => physical.readChangeJournalHead(JOURNAL_ID));
    expect(head).toEqual({
      head: changeCursor(CURSOR_STREAM_ID, "0"),
      floor: changeCursor(CURSOR_STREAM_ID, "0"),
    });
  });

  it("retains a committed fact when a persistent PGlite database reopens", async () => {
    const directory = mkdtempSync(join(tmpdir(), "karst-change-journal-"));
    try {
      let fixture = await openPGliteFixture(directory);
      await bind(fixture, async (physical) => {
        await physical.initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID);
        await physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table: "task" }]);
      });
      await fixture.database.close();
      openDatabases.delete(fixture.database);

      fixture = { database: new PGlite(directory), port: undefined as never };
      fixture = { database: fixture.database, port: portFor(fixture.database) };
      openDatabases.add(fixture.database);
      const read = await bind(fixture, (physical) =>
        physical.scanChangeFacts(JOURNAL_ID, changeCursor(CURSOR_STREAM_ID, "0")),
      );
      expect(read).toMatchObject({
        type: "incremental",
        head: { streamId: CURSOR_STREAM_ID, position: "1" },
        groups: [{ facts: [{ kind: "row", table: "task" }] }],
      });
    } finally {
      await Promise.all([...openDatabases].map((database) => database.close()));
      openDatabases.clear();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("refuses stale or future compaction cursors without deleting a group", async () => {
    const fixture = await openFixture();
    const cursor = await bind(fixture, async (physical) => {
      await physical.initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID);
      return physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table: "task" }]);
    });
    await expect(
      bind(fixture, (physical) =>
        physical.compactChangeFactsThrough(
          JOURNAL_ID,
          changeCursor("stale-incarnation", cursor.position),
        ),
      ),
    ).rejects.toMatchObject({
      repair: { params: { reason: "change-journal-incarnation-mismatch" } },
    });
    await expect(
      bind(fixture, (physical) =>
        physical.compactChangeFactsThrough(JOURNAL_ID, changeCursor(CURSOR_STREAM_ID, "2")),
      ),
    ).rejects.toMatchObject({
      repair: { params: { reason: "change-journal-compaction-refused" } },
    });
    await expect(
      bind(fixture, (physical) =>
        physical.scanChangeFacts(JOURNAL_ID, changeCursor(CURSOR_STREAM_ID, "0")),
      ),
    ).resolves.toMatchObject({ type: "incremental", groups: [{ cursor }] });
  });

  it("selects a full snapshot when a valid reader cursor is ahead of the head", async () => {
    const fixture = await openFixture();
    await bind(fixture, (physical) =>
      physical.initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID),
    );

    await expect(
      bind(fixture, (physical) =>
        physical.scanChangeFacts(JOURNAL_ID, changeCursor(CURSOR_STREAM_ID, "1")),
      ),
    ).resolves.toEqual({
      type: "full-snapshot",
      reason: "gap",
      head: changeCursor(CURSOR_STREAM_ID, "0"),
      floor: changeCursor(CURSOR_STREAM_ID, "0"),
    });
  });

  it("refuses to compact a missing or malformed cursor group", async () => {
    const fixture = await openFixture();
    const first = await bind(fixture, async (physical) => {
      await physical.initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID);
      return physical.appendChangeFacts(JOURNAL_ID, [{ kind: "row", table: "first" }]);
    });
    const second = await bind(fixture, (physical) =>
      physical.appendChangeFacts(JOURNAL_ID, [
        { kind: "row", table: "second" },
        { kind: "shape", scope: "project" },
      ]),
    );

    await fixture.database.query(
      `delete from ${CHANGE_FACTS_TEST_SQL.table}
        where ${factColumns.streamId!}=$1 and ${factColumns.position!}=$2`,
      [JOURNAL_ID, first.position],
    );
    await expect(
      bind(fixture, (physical) => physical.compactChangeFactsThrough(JOURNAL_ID, second)),
    ).rejects.toMatchObject({
      repair: { params: { reason: "change-journal-compaction-refused" } },
    });
    await fixture.database.query(
      `insert into ${CHANGE_FACTS_TEST_SQL.table}
        (${factColumns.streamId!},${factColumns.incarnation!},${factColumns.position!},
         ${factColumns.ordinal!},${factColumns.kind!},${factColumns.scope!})
       values ($1,$2,$3,0,'row','first')`,
      [JOURNAL_ID, CURSOR_STREAM_ID, first.position],
    );
    await fixture.database.query(
      `update ${CHANGE_FACTS_TEST_SQL.table} set ${factColumns.ordinal!}=2
        where ${factColumns.streamId!}=$1 and ${factColumns.position!}=$2
          and ${factColumns.ordinal!}=1`,
      [JOURNAL_ID, second.position],
    );
    await expect(
      bind(fixture, (physical) => physical.compactChangeFactsThrough(JOURNAL_ID, second)),
    ).rejects.toMatchObject({
      repair: { params: { reason: "change-journal-compaction-refused" } },
    });
    await expect(
      bind(fixture, (physical) => physical.readChangeJournalHead(JOURNAL_ID)),
    ).resolves.toMatchObject({
      floor: changeCursor(CURSOR_STREAM_ID, "0"),
    });
  });
});

const T6_PRODUCTION_PATHS = ["src/shape-database.ts", "src/shape-activation.ts"] as const;

const T6_PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function t6ProductionSource(relative: string): string {
  return readFileSync(join(T6_PACKAGE_ROOT, relative), "utf8");
}

describe("production path absence", () => {
  it("keeps host production files free of a broad client or generic query escape", () => {
    for (const relative of T6_PRODUCTION_PATHS) {
      const source = t6ProductionSource(relative);
      expect({ relative, match: source.match(/\bPgClient\b/) }).toEqual({
        relative,
        match: null,
      });
      expect({ relative, match: source.match(/\bwithSession\b/) }).toEqual({
        relative,
        match: null,
      });
      expect({ relative, match: source.match(/\bpgFetchRow\b|\bphysicalFetchRow\b/) }).toEqual({
        relative,
        match: null,
      });
      expect({ relative, match: source.match(/\.\s*query\s*\(/) }).toEqual({
        relative,
        match: null,
      });
    }
  });

  it("keeps host production files free of transaction control", () => {
    for (const relative of T6_PRODUCTION_PATHS) {
      const source = t6ProductionSource(relative);
      expect({
        relative,
        match: source.match(/["'`](?:begin|commit|rollback)["'`]/i),
      }).toEqual({ relative, match: null });
    }
  });

  it("keeps the serving barrel free of the shape-activation Kit graph", async () => {
    const pkg = JSON.parse(readFileSync(join(T6_PACKAGE_ROOT, "package.json"), "utf8")) as {
      readonly exports: Readonly<Record<string, string>>;
    };
    expect(pkg.exports["./shape-activation"]).toBe("./src/shape-activation.ts");
    const index = t6ProductionSource("src/index.ts");
    expect(index).not.toMatch(/shape-activation/);
    expect(index).not.toMatch(/createShapeDatabaseTransactionBinding/);
    expect(index).not.toMatch(/createShapePhysicalDatabaseBinder/);
  });
});

// Shape sources live in the db package (`@karst/db/shape`); its tests in `test/shape`.
const T9_SHAPE_SOURCE_ROOT = join(T6_PACKAGE_ROOT, "../db/src/shape");
const T9_HOST_QUERY_AUTHORITY = Object.freeze({
  "src/anonymous-perimeter-record-store.ts": "private anonymous refusal audit store",
  "src/database-port.ts": "callback-scoped database vehicle",
  "src/host.ts": "private identity, profile and storage adapters",
  "src/invocation-attempts.ts": "private invocation transaction coordinator",
  "src/invocation-journal-pg.ts": "private invocation journal adapter",
  "src/main.ts": "process composition and bootstrap",
  "src/module-database.ts": "authorized module packet adapter",
  "src/native-single-flight.ts": "private native invocation adapter",
  "src/physical-database-pg.ts": "Postgres physical engine",
  "src/physical-database-sqlite.ts": "SQLite physical engine catalog and control statements",
  "src/physical-database.ts": "named project and shape physical facets",
  "src/physical-engine.ts": "physical engine seam",
  "src/write-stage.ts": "private transaction writer",
} as const);

type GenericSqlAuthority = { readonly query: unknown } | { readonly execute: unknown };
type QueryCapableCallbackKeys<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends (...args: infer Args) => unknown
    ? Extract<Args[number], GenericSqlAuthority> extends never
      ? never
      : K
    : never;
}[keyof T];

function t9ShapeSource(relative: string): string {
  return readFileSync(join(T9_SHAPE_SOURCE_ROOT, relative), "utf8");
}

describe("residual absence", () => {
  it("censuses every production SQL-query authority by physical path", () => {
    const actual = readdirSync(join(T6_PACKAGE_ROOT, "src"), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => `src/${entry.name}`)
      .filter((relative) => {
        const source = t6ProductionSource(relative);
        // The module packet adapter aliases its checked query callback before dispatch.
        const aliasedPacketQuery =
          /\bconst execute = input\.query;/u.test(source) && /\bexecute\(packet\)/u.test(source);
        return (
          /\.\s*query\s*\(/.test(source) || /^\s*query\s*\(/m.test(source) || aliasedPacketQuery
        );
      })
      .sort();
    expect(actual).toEqual(Object.keys(T9_HOST_QUERY_AUTHORITY).sort());
    expect(Object.values(T9_HOST_QUERY_AUTHORITY).every((owner) => owner.length > 0)).toBe(true);
  });

  it("keeps the supported host API free of generic SQL clients and executors", () => {
    const root = t6ProductionSource("src/index.ts");
    const host = t6ProductionSource("src/host.ts");
    const configStart = host.indexOf("export interface HostConfig {");
    const configEnd = host.indexOf("\n}\n", configStart);
    const config = host.slice(configStart, configEnd + 3);
    expect(configStart).toBeGreaterThan(-1);
    expect(config).not.toMatch(/\bPgClient\b|\bpgClient\b/);
    expect(config).not.toMatch(/\bquery\s*\(\s*(?:text|sql|statement)\b/);
    expect(root).not.toMatch(/write-stage|pg-client|database-port|physical-database/);
    expect(existsSync(join(T6_PACKAGE_ROOT, "src/pg-client.ts"))).toBe(false);
  });

  it("resolves aliases before rejecting query-capable callbacks on supported types", () => {
    const hostLeaks: Readonly<Record<QueryCapableCallbackKeys<SupportedHostConfig>, true>> = {};
    expect(hostLeaks).toEqual({});
  });

  it("keeps generic execution behind the vehicle or private physical module", () => {
    const physical = t6ProductionSource("src/physical-database.ts");
    const exportedInterfaces = physical.match(/^export interface [\s\S]*?^}/gm) ?? [];
    for (const declaration of exportedInterfaces) {
      expect(declaration).not.toMatch(/\bquery\s*\(\s*(?:text|sql|statement)\b/);
      expect(declaration).not.toMatch(/\bexecute\s*\(\s*(?:text|sql)\b/);
    }
    expect(t6ProductionSource("src/physical-engine.ts")).toMatch(/interface PhysicalSqlExecutor/);
    expect(physical).toMatch(/function physicalSqlExecutor\(/);
    expect(physical).not.toMatch(/\bSchemaQueryClient\b|\bshapePgClient\b/);
  });

  it("keeps the shape production package immutable and execution-free", () => {
    const files = readdirSync(T9_SHAPE_SOURCE_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => entry.name)
      .sort();
    for (const relative of files) {
      const source = t9ShapeSource(relative);
      expect({ relative, match: source.match(/\.\s*query\s*\(|^\s*query\s*\(/m) }).toEqual({
        relative,
        match: null,
      });
      expect({
        relative,
        match: source.match(/from ["']@karst\/(?:storage|substrate)["']/),
      }).toEqual({
        relative,
        match: null,
      });
    }
    expect(existsSync(join(T9_SHAPE_SOURCE_ROOT, "floor.ts"))).toBe(false);
  });

  it("keeps pg and host packages out of shape production sources", () => {
    // The db package depends on pg for its standalone adapter; shape itself must not reach it.
    for (const name of readdirSync(T9_SHAPE_SOURCE_ROOT).filter((entry) => entry.endsWith(".ts"))) {
      expect({
        name,
        match: t9ShapeSource(name).match(
          /from ["'](?:pg|@karst\/app-host|@karst\/server-operation)(?:\/[^"']*)?["']/,
        ),
      }).toEqual({ name, match: null });
    }
    const pkg = JSON.parse(readFileSync(join(T6_PACKAGE_ROOT, "../db/package.json"), "utf8")) as {
      readonly dependencies?: Readonly<Record<string, string>>;
    };
    expect(pkg.dependencies?.["@karst/app-host"]).toBeUndefined();
    expect(pkg.dependencies?.["@karst/server-operation"]).toBeUndefined();
  });

  it("restricts pg and PGlite imports in transition-owned production sources to the vehicle seam", () => {
    expect(t9ShapeSource("transition.ts")).not.toMatch(/from ["']pg["']/);
    expect(t9ShapeSource("activation.ts")).not.toMatch(/from ["']pg["']/);
    expect(t9ShapeSource("index.ts")).not.toMatch(/from ["']pg["']/);
    expect(t6ProductionSource("src/database-port.ts")).not.toMatch(/from ["']pg["']/);
    expect(t6ProductionSource("src/database-port.ts")).not.toMatch(/@electric-sql\/pglite/);
    expect(t6ProductionSource("src/physical-database.ts")).not.toMatch(/from ["']pg["']/);
    expect(t6ProductionSource("src/physical-database.ts")).not.toMatch(/@electric-sql\/pglite/);
    expect(t6ProductionSource("src/write-stage.ts")).not.toMatch(/from ["']pg["']/);
  });
});
