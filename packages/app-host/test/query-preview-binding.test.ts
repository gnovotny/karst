/**
 * The preview binding of a provisional image: its queries read the candidate's shape through
 * temporary views in one preview transaction each, its check refuses a landed save (KST_SHAPE_CHANGED_DURING_WRITE) and
 * re-derives after a cleanup, and its write side refuses every use of project data and a storage
 * write with KST_PREVIEW_BLOCKS_DATA_ACCESS before any statement. Real accepted histories on PostgreSQL,
 * PGlite and SQLite (`shape-undo-project.ts`).
 */
import { existsSync } from "node:fs";

import type { ReleaseImageId } from "@karst/atlas";
import { projectShape } from "@karst/db/shape";
import type { EntityStatement } from "@karst/nf-core";
import { mintInvocationId } from "@karst/server-operation/host";
import { afterEach, describe, expect, it } from "vitest";

import { invokeApplicationDatabaseWorker } from "../src/application-database-error-roundtrip.js";
import type { ApplicationTransaction } from "../src/application-transaction.js";
import type { DatabasePort, DatabaseSession } from "../src/database-port.js";
import { stagedModuleDatabaseQuery } from "../src/module-database-stage.js";
import {
  admitWorkerDatabasePacketArgs,
  moduleDatabaseCapabilityCall,
  type ModuleDatabaseQuery,
  type ModuleDatabaseQueryCall,
} from "../src/module-database.js";
import {
  createPreviewDatabaseBinding,
  type PreviewDatabaseBinding,
  type PreviewDatabaseBindingInput,
} from "../src/preview-database-binding.js";
import {
  createPhysicalDatabaseBinder,
  journalTableNamesOf,
  PROJECT_CHANGE_JOURNAL_ID,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
} from "../src/physical-database.js";
import { createShapeDatabaseCleanupBinding } from "../src/shape-database.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import {
  createProject,
  entity,
  ID,
  openSqlite,
  openVehicle,
  S,
  snapshot,
  write,
  type TestDatabase,
  type Vehicle,
} from "./fixtures/shape-undo-project.js";

const TENANT = "tenant-undo";
const VEHICLES = ["PostgreSQL", "PGlite", "SQLite"] as const;

const physicalOf = (entities: readonly EntityStatement[]) =>
  Object.freeze(
    Object.fromEntries(
      projectShape(entities).physicalToEntity.map((row) => [row.physical, row.entity]),
    ),
  );

/** `port` with its preview transactions counted. */
function countingPort(port: DatabasePort) {
  let previews = 0;
  let snapshots = 0;
  return {
    previews: () => previews,
    snapshots: () => snapshots,
    port: Object.freeze({
      ...(port.provider === undefined ? {} : { provider: port.provider }),
      transaction: ((callback, options) =>
        port.transaction(callback, options)) as DatabasePort["transaction"],
      readSnapshot: ((callback, signal) => {
        snapshots += 1;
        return port.readSnapshot(callback, signal);
      }) as DatabasePort["readSnapshot"],
      previewSnapshot: ((preview, callback, signal) => {
        previews += 1;
        return port.previewSnapshot(preview, callback, signal);
      }) as DatabasePort["previewSnapshot"],
      readStatement: (statement: Parameters<DatabasePort["readStatement"]>[0]) =>
        port.readStatement(statement),
    }) satisfies DatabasePort,
  };
}

const opened = new Set<TestDatabase>();
afterEach(async () => {
  await Promise.all([...opened].map((database) => database.close()));
  opened.clear();
});

async function openDatabase(vehicle: Vehicle): Promise<TestDatabase> {
  const database = await openVehicle(vehicle);
  opened.add(database);
  return database;
}

/** Bindings over SQLite, whose packets carry the SQLite collection dialect. */
const sqliteBindings = new WeakSet<PreviewDatabaseBinding>();

async function bind(
  port: DatabasePort,
  project: ReturnType<typeof createProject> | undefined,
  candidate: readonly EntityStatement[],
  extra: Partial<PreviewDatabaseBindingInput> = {},
): Promise<PreviewDatabaseBinding> {
  const result = await createPreviewDatabaseBinding({
    port,
    tenantId: TENANT,
    saved:
      project === undefined
        ? { entities: [], acceptedRecordId: "aprr3_b3:none" }
        : {
            entities: project.current(),
            acceptedRecordId: project.last().acceptedSelector.acceptedRecordId,
          },
    candidate: {
      releaseImageId: "candidate" as ReleaseImageId,
      entities: candidate,
      serverTableEntities: physicalOf(candidate),
    },
    ...extra,
  });
  if (!result.ok) throw result.refusal;
  if (port.provider === "sqlite") sqliteBindings.add(result.binding);
  return result.binding;
}

/** One authorized select through the binding's query runner, as a query's packet arrives. */
async function read(
  binding: PreviewDatabaseBinding,
  candidate: readonly EntityStatement[],
  sql: string,
): Promise<unknown> {
  return (await readIn(binding, candidate, [{ sql }]))[0];
}

/** A packet of `readIn`: its stated reads (every candidate table by default) and operation. */
interface ReadPacket {
  readonly sql: string;
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  readonly operation?: ModuleDatabaseQuery["operation"];
}

/** Each packet in turn in one query snapshot, as one query's packets arrive; each one's rows. */
function readIn(
  binding: PreviewDatabaseBinding,
  candidate: readonly EntityStatement[],
  packets: readonly ReadPacket[],
): Promise<readonly unknown[]> {
  const sqlite = sqliteBindings.has(binding);
  return binding.queryRunner.snapshot(async (snapshot) => {
    const call = moduleDatabaseCapabilityCall({
      version: "v-preview",
      route: {
        envelope: {
          name: "read",
          effects: [
            ...candidate.map((declared) => ({
              kind: "reads" as const,
              subject: declared.name,
              tier: "entity" as const,
            })),
            { kind: "reads", subject: "db.*", tier: "entity" },
            { kind: "writes", subject: "db.*", tier: "entity" },
          ],
        },
      },
      serverTableEntities: binding.image.modulePackets!.serverTableEntities,
      ...(binding.runner.moduleAuthority === undefined
        ? {}
        : { moduleAuthority: binding.runner.moduleAuthority }),
      collectionGeneration: "generation",
      query: snapshot.query.executeAuthorized!,
    });
    const answers: unknown[] = [];
    for (const { sql, reads, writes, operation } of packets) {
      const packet: ModuleDatabaseQuery = {
        sql,
        params: [],
        method: "execute",
        reach: { reads: reads ?? Object.keys(physicalOf(candidate)), writes: writes ?? [] },
        operation: operation ?? { kind: "select", metadataKind: "select" },
        ...(sqlite ? { collectionEngine: "sqlite", collectionGeneration: "generation" } : {}),
      };
      const answer = (await call(
        ["db", "query"],
        admitWorkerDatabasePacketArgs(["db", "query"], [packet], true),
      )) as { readonly rows: readonly unknown[] };
      answers.push(answer.rows);
    }
    return answers;
  });
}

/** Every temporary object; SQLite's are its connection's, so the port's own connection asks. */
async function temporaryObjects(database: TestDatabase, port: DatabasePort) {
  return database.vehicle === "SQLite"
    ? (
        await port.readStatement({
          sql: "select name from temp.sqlite_master",
          params: [],
          result: "rows",
        })
      ).rows
    : await database.query(`select relname from pg_catalog.pg_class where relpersistence = 't'`);
}

const savedTask = entity("Task", { title: S });
const candidateShape = [
  entity("Task", {
    name: S,
    priority: { type: { kind: "string" }, optional: true, default: "normal" },
  }),
  entity("Note", { body: S }),
];
const RENAME = [{ kind: "field", entity: "Task", from: "title", to: "name" }] as const;

async function savedProject(vehicle: Vehicle) {
  const database = await openDatabase(vehicle);
  const project = createProject(database);
  await project.step([savedTask]);
  await write(
    database,
    [savedTask],
    [{ kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } }],
  );
  return { database, project, port: database.port() };
}

describe.each(VEHICLES)("%s preview binding reads", (vehicle: Vehicle) => {
  it("reads a new collection, a new defaulted field and a renamed field in the candidate's shape", async () => {
    const { database, project, port } = await savedProject(vehicle);
    const binding = await bind(port, project, candidateShape, { renames: RENAME });
    expect(binding.preview).toBe(true);
    expect(binding.inputs().shapeLocks).toEqual(["Task"]);
    await expect(
      read(binding, candidateShape, "select id, name, priority from task order by id"),
    ).resolves.toEqual([{ id: ID(1), name: "one", priority: "normal" }]);
    await expect(read(binding, candidateShape, "select id, body from note")).resolves.toEqual([]);
    expect(await temporaryObjects(database, port)).toEqual([]);
  }, 60_000);

  it("reads an entity rename through the candidate's name, and maps a stored ref's saved entity to it", async () => {
    const { project, port } = await savedProject(vehicle);
    const renamed = [entity("Item", { title: S })];
    const binding = await bind(port, project, renamed, {
      renames: [{ kind: "entity", from: "Task", to: "Item" }],
    });
    expect(binding.storageEntity("Task")).toBe("Item");
    expect(binding.storageEntity("Other")).toBe("Other");
    await expect(read(binding, renamed, "select id, title from item")).resolves.toEqual([
      { id: ID(1), title: "one" },
    ]);
  }, 60_000);

  it("refuses KST_SHAPE_CHANGED_DURING_WRITE when a save lands after the views were generated, and leaves nothing behind", async () => {
    const { database, project, port } = await savedProject(vehicle);
    const binding = await bind(port, project, candidateShape, { renames: RENAME });
    await project.step([savedTask, entity("Other", { body: S })]);
    await expect(read(binding, candidateShape, "select name from task")).rejects.toMatchObject({
      code: "KST_SHAPE_CHANGED_DURING_WRITE",
      repair: { id: "retry-after" },
    });
    expect(binding.rederivations()).toBe(0);
    expect(await temporaryObjects(database, port)).toEqual([]);
  }, 60_000);

  it("faults KST_DATABASE_EXECUTION_FAILED on a missing view, with no retry", async () => {
    const { database, project, port } = await savedProject(vehicle);
    const counted = countingPort(port);
    const binding = await bind(counted.port, project, candidateShape, {
      renames: RENAME,
      views: (generated) => generated.filter((view) => view.entity !== "Task"),
    });
    await expect(read(binding, candidateShape, "select name from task")).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
    });
    expect(counted.previews()).toBe(1);
    expect(await temporaryObjects(database, port)).toEqual([]);
  }, 60_000);

  it("returns a candidate whose default does not prepare as a refusal, so the caller holds it", async () => {
    const { project, port } = await savedProject(vehicle);
    const result = await createPreviewDatabaseBinding({
      port,
      tenantId: TENANT,
      saved: {
        entities: project.current(),
        acceptedRecordId: project.last().acceptedSelector.acceptedRecordId,
      },
      candidate: {
        releaseImageId: "candidate" as ReleaseImageId,
        entities: [
          entity("Task", {
            title: S,
            priority: { type: { kind: "enum", values: ["low"] }, default: "high" },
          }),
        ],
        serverTableEntities: undefined,
      },
    });
    expect(result).toMatchObject({
      ok: false,
      refusal: {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "default-not-prepared" } },
      },
    });
  }, 60_000);

  it("re-derives once after a cleanup drops a retained column, and reads what the save then stores", async () => {
    const database = await openDatabase(vehicle);
    const project = createProject(database);
    const withNote = entity("Task", { title: S, note: { ...S, optional: true } });
    await project.step([withNote]);
    await write(
      database,
      [withNote],
      [{ kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } }],
    );
    await project.step([savedTask]);
    const candidate = [
      entity("Task", { title: S, note: { ...S, optional: true, default: "fresh" } }),
    ];
    const port = database.port();
    const binding = await bind(port, project, candidate);
    // The retained column is rebound: its values, NULL here, as the save would keep them now.
    await expect(read(binding, candidate, "select title, note from task")).resolves.toEqual([
      { title: "one", note: null },
    ]);
    const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([savedTask]));
    const [plan] = await cleanup.list();
    await expect(cleanup.cleanup(plan!)).resolves.toBe("completed");
    const after = await read(binding, candidate, "select title, note from task");
    expect(binding.rederivations()).toBe(1);
    expect(after).toEqual([{ title: "one", note: "fresh" }]);
    await project.step(candidate);
    await expect(database.query(`select title, note from public.task`)).resolves.toEqual(after);
    expect(await temporaryObjects(database, port)).toEqual([]);
  }, 60_000);

  it("refuses KST_SHAPE_CHANGED_DURING_WRITE for a save between two preview reads", async () => {
    const { project, port } = await savedProject(vehicle);
    const binding = await bind(port, project, candidateShape, { renames: RENAME });
    await read(binding, candidateShape, "select name from task");
    await project.step(candidateShape, undefined, undefined, undefined, [...RENAME]);
    await expect(read(binding, candidateShape, "select name from task")).rejects.toMatchObject({
      code: "KST_SHAPE_CHANGED_DURING_WRITE",
    });
  }, 60_000);

  // `pg` takes shape locks instead (see "PostgreSQL preview binding locks").
  it.skipIf(vehicle === "PostgreSQL")(
    "refuses KST_SHAPE_CHANGED_DURING_WRITE before BEGIN while the host runs an activation, and reads the same rows once none runs",
    async () => {
      const { database, project, port } = await savedProject(vehicle);
      // The binding's check reads first in a preview transaction: it completes in the ones that began.
      let began = 0;
      const counted: DatabasePort = Object.freeze({
        ...port,
        previewSnapshot: ((preview, callback, signal) =>
          port.previewSnapshot(
            {
              ...preview,
              check: async (session) => {
                await preview.check?.(session);
                began += 1;
              },
            },
            callback,
            signal,
          )) as DatabasePort["previewSnapshot"],
      });
      let activating = true;
      const binding = await bind(counted, project, candidateShape, {
        renames: RENAME,
        activating: () => activating,
      });
      await expect(read(binding, candidateShape, "select name from task")).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
        repair: { id: "retry-after" },
      });
      expect(began).toBe(0);
      expect(await temporaryObjects(database, port)).toEqual([]);
      activating = false;
      await expect(
        read(binding, candidateShape, "select id, name, priority from task order by id"),
      ).resolves.toEqual([{ id: ID(1), name: "one", priority: "normal" }]);
      expect(began).toBe(1);
    },
    60_000,
  );

  it("reads a new collection empty over an empty database", async () => {
    const database = await openDatabase(vehicle);
    const port = database.port();
    const candidate = [entity("Task", { title: S })];
    const binding = await bind(port, undefined, candidate);
    expect(binding.inputs().shapeLocks).toEqual([]);
    await expect(read(binding, candidate, "select id, title from task")).resolves.toEqual([]);
    expect(await temporaryObjects(database, port)).toEqual([]);
  }, 60_000);

  it("scans the change journal in a plain snapshot, with no preview transaction", async () => {
    const real = await savedProject(vehicle);
    const scanning = countingPort(real.port);
    const scanned = await bind(scanning.port, real.project, candidateShape, { renames: RENAME });
    const { producer } = scanned.queryAssembly;
    const head = await producer.initialize();
    const minted = producer.mint(
      {
        sessionId: "session",
        sessionIncarnation: 1,
        userId: null,
        userSessionId: null,
        callerRoles: null,
        releaseImageId: "candidate",
        activationId: "activation",
        query: { versionId: "query", encodedArguments: "[]", scope: "scope" },
        generation: producer.nextGeneration(),
      } as unknown as Parameters<typeof producer.mint>[0],
      head.head,
      "callable",
    );
    const snapshots = scanning.snapshots();
    await expect(producer.scanBinding(minted.handle)).resolves.toBeDefined();
    expect(scanning.snapshots()).toBeGreaterThanOrEqual(snapshots + 1);
    expect(scanning.previews()).toBe(0);
    producer.disposeAll();
  }, 60_000);
  it("a write to a renamed entity's saved table wakes a binding that reads it under the new name", async () => {
    const { project, port } = await savedProject(vehicle);
    const renamed = [entity("Item", { title: S })];
    const binding = await bind(port, project, renamed, {
      renames: [{ kind: "entity", from: "Task", to: "Item" }],
    });
    const { producer } = binding.queryAssembly;
    const head = await producer.initialize();
    const minted = producer.mint(
      {
        sessionId: "session",
        sessionIncarnation: 1,
        userId: null,
        userSessionId: null,
        callerRoles: null,
        releaseImageId: "candidate",
        activationId: "activation",
        query: { versionId: "query", encodedArguments: "[]", scope: "scope" },
        generation: producer.nextGeneration(),
      } as unknown as Parameters<typeof producer.mint>[0],
      head.head,
      "items",
      // The physical table the candidate's packets name.
      new Set(Object.keys(physicalOf(renamed))),
    );
    // The change journal records the table the rows are in, which is still the saved one's.
    expect(producer.lookup(minted.handle)?.dependency).toEqual({
      kind: "tables",
      tables: new Set(["task"]),
    });
    await expect(producer.scanBinding(minted.handle)).resolves.toMatchObject({
      outcome: "current",
    });
    // A data tool's write runs under the saved image and journals its table by the saved name,
    // initializing the journal first as every writer does (the preview's bootstrap only reads).
    const saved = projectShape([savedTask]);
    await port.transaction(async (session) => {
      const physical = await createPhysicalDatabaseBinder(saved).bind(session);
      await physical.initializeChangeJournal(
        PROJECT_CHANGE_JOURNAL_ID,
        PROJECT_CHANGE_JOURNAL_INCARNATION,
      );
      await physical.appendChangeFacts(PROJECT_CHANGE_JOURNAL_ID, [
        { kind: "row", table: journalTableNamesOf(saved).get("Task")! },
      ]);
    });
    await expect(producer.scanBinding(minted.handle)).resolves.toMatchObject({
      outcome: "refresh",
    });
    producer.disposeAll();
  }, 60_000);
});

/**
 * The views made at a request's first statement on the preview's own session, eagerly: the port
 * without its metadata session, so the runner's Karst-table reads run on that session too, and
 * every request makes the views before its first statement, as before views were made on demand.
 */
function eagerViews(port: DatabasePort): DatabasePort {
  return Object.freeze({
    ...port,
    previewSnapshot: ((preview, callback, signal) =>
      port.previewSnapshot(
        preview,
        (session) => (callback as (session: DatabaseSession) => unknown)(session),
        signal,
      )) as DatabasePort["previewSnapshot"],
  });
}

const workGlobal = globalThis as { __karstWorkSinkV1?: unknown };

describe.each(VEHICLES)("%s preview views on demand", (vehicle: Vehicle) => {
  afterEach(() => {
    delete workGlobal.__karstWorkSinkV1;
  });

  it("answers and refuses a mix of requests as views made before every request's first statement do", async () => {
    const database = await openDatabase(vehicle);
    const project = createProject(database);
    const home = entity("Home", { name: S });
    await project.step([savedTask, home]);
    await write(
      database,
      [savedTask, home],
      [
        { kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } },
        { kind: "insert", entity: "Home", rowId: ID(2), values: { name: "kept" } },
      ],
    );
    const port = database.port();
    // Task gains a view (a renamed and a defaulted field), Note is new, Home keeps its shape.
    const candidate = [...candidateShape, home];
    const homeTable = Object.keys(physicalOf([home]));
    const requests: Readonly<
      Record<string, (binding: PreviewDatabaseBinding) => Promise<unknown>>
    > = {
      // The live-refresh head read: Karst's own table only.
      metadata: (binding) =>
        binding.queryRunner.snapshot((snapshot) =>
          snapshot.journal.readChangeJournalHead(PROJECT_CHANGE_JOURNAL_ID),
        ),
      saved: (binding) =>
        readIn(binding, candidate, [
          { sql: "select id, name from home order by id", reads: homeTable },
        ]),
      viewed: (binding) =>
        readIn(binding, candidate, [{ sql: "select id, name, priority from task order by id" }]),
      both: (binding) =>
        readIn(binding, candidate, [
          { sql: "select id, name, priority from task order by id" },
          { sql: "select id, body from note order by id" },
        ]),
      // A packet that states it reads Home only, and reads Task's view: its views are owed.
      misstated: (binding) =>
        readIn(binding, candidate, [
          { sql: "select id, name, priority from task order by id", reads: homeTable },
        ]),
      // Native SQL: its reach is unknown.
      raw: (binding) =>
        readIn(binding, candidate, [
          {
            sql: "select id, name from task",
            reads: ["db.*"],
            writes: ["db.*"],
            operation: { kind: "raw", metadataKind: "select" },
          },
        ]),
      // A select packet that writes, as a request's first statement: the read-only switch refuses it.
      write: (binding) =>
        readIn(binding, candidate, [
          {
            sql: `insert into home (id, name) values ('${ID(3)}', 'written') returning id`,
            reads: homeTable,
          },
        ]),
    };
    const answers = async (binding: PreviewDatabaseBinding) => {
      const out: Record<string, unknown> = {};
      for (const [name, request] of Object.entries(requests)) {
        out[name] = await request(binding).then(
          (value) => ({ value }),
          (error: { code?: unknown; repair?: { params?: { reason?: unknown } } }) => ({
            refused: error.code,
            reason: error.repair?.params?.reason,
          }),
        );
      }
      return out;
    };
    // Each request's temporary DDL spans, by request.
    const made: Record<string, number> = {};
    let current = "";
    workGlobal.__karstWorkSinkV1 = {
      count: () => {},
      span: (name: string) => {
        if (name === "database.preview.temporary") made[current] = (made[current] ?? 0) + 1;
      },
      mark: () => {},
    };
    const onDemand = await bind(port, project, candidate, { renames: RENAME });
    for (const [name, request] of Object.entries(requests)) {
      current = name;
      made[name] = 0;
      await request(onDemand).catch(() => undefined);
    }
    delete workGlobal.__karstWorkSinkV1;
    const cold = await answers(
      await bind(eagerViews(port), project, candidate, { renames: RENAME }),
    );
    const warm = await answers(await bind(port, project, candidate, { renames: RENAME }));
    expect(warm).toEqual(cold);
    expect(cold).toMatchObject({
      saved: { value: [[{ id: ID(2), name: "kept" }]] },
      viewed: { value: [[{ id: ID(1), name: "one", priority: "normal" }]] },
      both: { value: [[{ id: ID(1), name: "one", priority: "normal" }], []] },
      misstated: { value: [[{ id: ID(1), name: "one", priority: "normal" }]] },
      write: { refused: "KST_QUERY_HOST_AUTHORITY_FAILED" },
    });
    expect(cold.raw).toHaveProperty("refused");
    // Only the request that reads Karst's own tables alone made no view.
    expect(made).toMatchObject({
      metadata: 0,
      saved: 1,
      viewed: 1,
      both: 1,
      misstated: 1,
      write: 1,
    });
    expect(await database.query("select id from public.home order by id")).toEqual([{ id: ID(2) }]);
    expect(await temporaryObjects(database, port)).toEqual([]);
  }, 60_000);
});

describe("SQLite preview binding on a lazy source with no file", () => {
  const candidate = [
    entity("Task", {
      title: S,
      priority: { type: { kind: "string" }, optional: true, default: "normal" },
    }),
    entity("Note", { body: S }),
  ];
  /** Every read of a new collection a page makes: rows, a projection, a filter and a count. */
  const FIDELITY_READS = [
    "select id, title, priority from task order by id",
    "select title from task where priority = 'normal'",
    "select count(*) as n from task",
    "select id, body from note",
  ];
  const readAll = async (binding: PreviewDatabaseBinding) => {
    const answers: unknown[] = [];
    for (const sql of FIDELITY_READS) answers.push(await read(binding, candidate, sql));
    return answers;
  };

  it("reads new collections as the file the save's activation creates does, creating no file", async () => {
    const database = await openSqlite({ lazy: true });
    opened.add(database);
    const port = database.port();
    const before = await readAll(await bind(port, undefined, candidate));
    expect(await temporaryObjects(database, port)).toEqual([]);
    expect(existsSync(database.path)).toBe(false);

    // The save: its activation is the first write, and creates the file.
    const project = createProject(database);
    await project.step(candidate);
    expect(existsSync(database.path)).toBe(true);
    const after = await readAll(await bind(database.port(), project, candidate));
    expect(before).toEqual(after);
    expect(after).toEqual([[], [], [{ n: 0 }], []]);
  }, 60_000);
});

describe("PostgreSQL preview binding locks", () => {
  const heldShared = async (database: TestDatabase, name: string) =>
    Number(
      (
        await database.query(
          `select count(*)::int as n from pg_locks
            where locktype = 'advisory' and mode = 'ShareLock'
              and ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
          [name],
        )
      )[0]!.n,
    );

  it("holds a shared session lock on every saved entity during the read, none on a new one, and none after", async () => {
    const database = await openDatabase("PostgreSQL");
    const project = createProject(database);
    const home = entity("Home", { name: S });
    await project.step([home, savedTask]);
    const port = database.port();
    const candidate = [home, ...candidateShape];
    const binding = await bind(port, project, candidate, { renames: RENAME });
    expect(binding.inputs().shapeLocks).toEqual(["Home", "Task"]);
    const during = await binding.queryRunner.snapshot(async () => ({
      Home: await heldShared(database, "Home"),
      Task: await heldShared(database, "Task"),
      Note: await heldShared(database, "Note"),
    }));
    expect(during).toEqual({ Home: 1, Task: 1, Note: 0 });
    expect(await heldShared(database, "Home")).toBe(0);
    expect(await heldShared(database, "Task")).toBe(0);
  }, 60_000);
});

describe("PGlite preview write side", () => {
  const ALLOWED = [
    "request.append",
    "request.appendSuccess",
    "invocation.transactAttempt",
    "project.transactionAborted",
  ];
  const PREVIEW = { code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", fault: "user" } as const;
  const refusal = (use: string) => ({
    ...PREVIEW,
    repair: { id: "retry-after", params: { reason: "preview-in-progress", use } },
  });
  const record = (requestId: string) => ({
    requestId,
    tenantId: TENANT,
    route: "write",
    v: "v1",
    meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
    outcome: "ok" as const,
    argsHash: `b3:${"b".repeat(32)}`,
  });
  const insertOp = {
    entity: "Task",
    op: "insert" as const,
    targetId: ID(9),
    values: { title: "nine" },
    returning: [],
  };

  async function fixture(wrap: (port: DatabasePort) => DatabasePort = (port) => port) {
    const database = await openDatabase("PGlite");
    const project = createProject(database);
    await project.step([savedTask]);
    await database.exec(STORAGE_DDL);
    await write(
      database,
      [savedTask],
      [{ kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } }],
    );
    const statements: string[] = [];
    let transactions = 0;
    const observed = wrap(database.port((sql) => statements.push(sql)));
    const port: DatabasePort = Object.freeze({
      ...(observed.provider === undefined ? {} : { provider: observed.provider }),
      transaction: ((callback, options) => {
        transactions += 1;
        return observed.transaction(callback, options);
      }) as DatabasePort["transaction"],
      readSnapshot: ((callback, signal) =>
        observed.readSnapshot(callback, signal)) as DatabasePort["readSnapshot"],
      previewSnapshot: ((preview, callback, signal) =>
        observed.previewSnapshot(preview, callback, signal)) as DatabasePort["previewSnapshot"],
      readStatement: (statement: Parameters<DatabasePort["readStatement"]>[0]) =>
        observed.readStatement(statement),
    });
    const binding = await bind(port, project, [savedTask]);
    const tables = () => snapshot(database, ["task"]);
    const requestRecords = async () =>
      Number((await database.query(`select count(*)::int as n from karst.request_records`))[0]!.n);
    return {
      database,
      binding,
      statements,
      transactions: () => transactions,
      tables,
      requestRecords,
    };
  }

  /** Runs `body` as an invocation attempt's work and rethrows what it threw: the runner records it. */
  async function inAttempt(
    binding: PreviewDatabaseBinding,
    ordinal: number,
    body: (transaction: ApplicationTransaction) => Promise<void>,
  ): Promise<void> {
    let failure: unknown;
    let done = false;
    await binding.runner.transactInvocationAttempt(
      mintInvocationId(`inv:preview:${ordinal}`),
      1,
      async (transaction) => {
        try {
          await body(transaction);
          done = true;
        } catch (error) {
          failure = error;
        }
        throw new Error("refused");
      },
    );
    if (!done) throw failure;
  }

  /** Calls every facet method outside the allowlist; each must refuse and run no statement. */
  async function refuseEvery(
    transaction: ApplicationTransaction,
    statements: readonly string[],
  ): Promise<string[]> {
    const refused: string[] = [];
    for (const [facet, methods] of Object.entries(transaction)) {
      for (const [name, method] of Object.entries(methods as Record<string, unknown>)) {
        const key = `${facet}.${name}`;
        if (ALLOWED.includes(key)) continue;
        const count = statements.length;
        await expect(
          Promise.resolve().then(() => (method as (...args: unknown[]) => unknown)("Task", ID(1))),
        ).rejects.toMatchObject(PREVIEW);
        expect(statements.length, key).toBe(count);
        refused.push(key);
      }
    }
    return refused;
  }

  const REFUSED = [
    "project.selectById",
    "project.selectByIdForUpdate",
    "project.readable",
    "project.insert",
    "project.update",
    "project.delete",
    "project.executeAuthorized",
    "project.operationSavepoint",
    "storage.lookupObject",
    "storage.lookupRefs",
    "storage.executeWriteBatch",
  ];

  it("refuses every facet method outside the allowlist before any statement, enumerated from a real transaction", async () => {
    const { binding, statements, tables } = await fixture();
    const before = await tables();
    const refused = await binding.runner.transaction((transaction) =>
      refuseEvery(transaction, statements),
    );
    expect(refused).toEqual(REFUSED);
    expect(await tables()).toEqual(before);
  }, 60_000);

  it("refuses in an invocation attempt before it begins a transaction", async () => {
    const { binding, statements, transactions, tables } = await fixture();
    const before = await tables();
    const opened = transactions();
    let refused: string[] = [];
    await inAttempt(binding, 1, async (transaction) => {
      refused = await refuseEvery(transaction, statements);
      expect(transactions()).toBe(opened);
    });
    expect(refused).toEqual(REFUSED);
    expect(await tables()).toEqual(before);
  }, 60_000);

  it("refuses staged writes in the write stage before the port, and records a computing action", async () => {
    const { binding, statements, transactions, tables, requestRecords } = await fixture();
    const { writeStage, runner } = binding;
    const before = await tables();
    const count = statements.length;
    const opened = transactions();
    expect(() => writeStage.prepare([insertOp], record("staged"))).toThrow(
      expect.objectContaining(refusal("write")),
    );
    await expect(writeStage.write([insertOp], record("write"))).rejects.toMatchObject(
      refusal("write"),
    );
    await expect(
      runner.transaction((transaction) => writeStage.writeRowsIn(transaction, [insertOp])),
    ).rejects.toMatchObject(refusal("write"));
    // Only the last call opened a transaction: BEGIN and ROLLBACK, nothing between.
    expect(transactions()).toBe(opened + 1);
    expect(
      statements
        .slice(count)
        .filter((sql) => !/^(begin|rollback|set local search_path)/i.test(sql)),
    ).toEqual([]);

    // An action that only computes commits its request record.
    const records = await requestRecords();
    await runner.transaction((transaction) =>
      writeStage.writeIn(transaction, writeStage.prepare([], record("computed"))),
    );
    expect(await requestRecords()).toBe(records + 1);
    expect(await tables()).toEqual(before);
  }, 60_000);

  it("refuses an action's collection and native writes, execute, reads and authored transaction with KST_PREVIEW_BLOCKS_DATA_ACCESS", async () => {
    const { binding, statements, transactions, tables } = await fixture();
    const before = await tables();
    const physical = binding.image.modulePackets!.serverTableEntities;
    const authority = binding.runner.moduleAuthority!;
    const opened = transactions();
    const count = statements.length;
    await inAttempt(binding, 2, async (transaction) => {
      const staged = stagedModuleDatabaseQuery({
        transaction,
        authority,
        projection: binding.image.projection,
        writeStage: binding.writeStage,
      });
      // A failed row list fails the invocation even when caught: it answers KST_PREVIEW_BLOCKS_DATA_ACCESS too.
      const invoked = invokeApplicationDatabaseWorker(staged, async (databaseQuery) => {
        const query = databaseQuery as ModuleDatabaseQueryCall;
        const call = moduleDatabaseCapabilityCall({
          version: "v-preview",
          route: {
            envelope: {
              name: "change",
              effects: [
                { kind: "reads", subject: "Task", tier: "entity" },
                { kind: "writes", subject: "Task", tier: "entity" },
                { kind: "reads", subject: "db.*", tier: "entity" },
                { kind: "writes", subject: "db.*", tier: "entity" },
              ],
            },
          },
          serverTableEntities: physical,
          moduleAuthority: authority,
          insertPreparation: {
            mutationId: "mutation-preview",
            contexts: Object.freeze({ "public.task": Object.freeze({ entity: savedTask }) }),
          },
          collectionGeneration: "generation",
          query,
        });
        const invoke = (packet: ModuleDatabaseQuery) =>
          call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [packet], true));
        const writes = { reads: [], writes: ["public.task"] };
        const packets: readonly [string, ModuleDatabaseQuery][] = [
          [
            "write",
            {
              sql: "insert into task values ($1,$2) returning id",
              params: [ID(2), "two"],
              method: "execute",
              reach: writes,
              operation: {
                kind: "insert",
                metadataKind: "insert",
                physical: "public.task",
                rawValues: { id: ID(2), title: "two" },
                values: { id: ID(2), title: "two" },
                returning: { id: "id" },
              },
            },
          ],
          [
            "write",
            {
              sql: "insert into task values (...), (...) returning id",
              params: [],
              method: "all",
              reach: writes,
              operation: {
                kind: "insert-rows",
                metadataKind: "insert",
                physical: "public.task",
                rows: [
                  { values: { id: ID(3), title: "a" }, rawValues: { id: ID(3), title: "a" } },
                  { values: { id: ID(4), title: "b" }, rawValues: { id: ID(4), title: "b" } },
                ],
                returning: { id: "id" },
              },
            },
          ],
          [
            "write",
            {
              sql: "update task set title=$1 where id=$2",
              params: ["done", ID(1)],
              method: "execute",
              reach: writes,
              operation: {
                kind: "update",
                metadataKind: "update",
                physical: "public.task",
                values: { title: "done" },
                targetId: ID(1),
              },
            },
          ],
          [
            "write",
            {
              sql: "delete from task where id=$1",
              params: [ID(1)],
              method: "execute",
              reach: writes,
              operation: {
                kind: "delete",
                metadataKind: "delete",
                physical: "public.task",
                targetId: ID(1),
              },
            },
          ],
          [
            "write",
            {
              sql: "delete from task",
              params: [],
              method: "execute",
              reach: { reads: ["db.*"], writes: ["db.*"] },
              operation: { kind: "raw", metadataKind: "delete" },
            },
          ],
          [
            "read",
            {
              sql: "select title from task",
              params: [],
              method: "execute",
              reach: { reads: ["public.task"], writes: [] },
              operation: { kind: "select", metadataKind: "select" },
            },
          ],
        ];
        for (const [use, packet] of packets) {
          await expect(invoke(packet), packet.sql).rejects.toMatchObject(refusal(use));
        }
        // A collection operation opens its savepoint first; an authored transaction its scope.
        const operations = query.collectionOperations!;
        await expect(
          operations.statement(1, true, async () => query(undefined as never)),
        ).rejects.toMatchObject(refusal("transaction"));
        await expect(operations.transactionOpen(2)).rejects.toMatchObject(refusal("transaction"));
      });
      await expect(invoked).rejects.toMatchObject(refusal("write"));
      expect(transactions()).toBe(opened);
      expect(statements.length).toBe(count);
    });
    expect(await tables()).toEqual(before);
  }, 60_000);

  // A query's own write answers KST_WRITE_IN_QUERY in the Worker before any packet reaches the host, so it
  // does not depend on the port's read-only mode: module-executor.test.ts, "refuses a Drizzle %s in a
  // query invocation before preparing or sending it". This case is the host's second guard.
  it("refuses a write packet by select-only admission when the preview's read-only mode is removed", async () => {
    const ROLLBACK = Object.freeze({ kind: "rollback" });
    // The port's preview without its read-only step: check, temporary objects, the callback, rolled back.
    const writable = (port: DatabasePort): DatabasePort =>
      Object.freeze({
        ...(port.provider === undefined ? {} : { provider: port.provider }),
        transaction: ((callback, options) =>
          port.transaction(callback, options)) as DatabasePort["transaction"],
        readSnapshot: ((callback, signal) =>
          port.readSnapshot(callback, signal)) as DatabasePort["readSnapshot"],
        previewSnapshot: (async (preview, callback) => {
          let value: unknown;
          try {
            await port.transaction(async (session) => {
              await preview.check?.(session);
              for (const sql of preview.temporary) {
                await session.execute({ sql, params: [], result: "rows" });
              }
              // No metadata session: the runner reads Karst's tables on this one too.
              value = await (callback as (session: DatabaseSession) => unknown)(session);
              throw ROLLBACK;
            });
          } catch (error) {
            if (error !== ROLLBACK) throw error;
          }
          return value;
        }) as DatabasePort["previewSnapshot"],
        readStatement: (statement: Parameters<DatabasePort["readStatement"]>[0]) =>
          port.readStatement(statement),
      });
    const { binding, tables, statements } = await fixture(writable);
    const before = await tables();
    const count = statements.length;
    const writes = { reads: [], writes: ["public.task"] };
    const packets: readonly ModuleDatabaseQuery[] = [
      {
        sql: "delete from task",
        params: [],
        method: "execute",
        reach: { reads: ["db.*"], writes: ["db.*"] },
        operation: { kind: "raw", metadataKind: "delete" },
      },
      {
        sql: "update task set title=$1 where id=$2",
        params: ["done", ID(1)],
        method: "execute",
        reach: writes,
        operation: {
          kind: "update",
          metadataKind: "update",
          physical: "public.task",
          values: { title: "done" },
          targetId: ID(1),
        },
      },
    ];
    for (const packet of packets) {
      await expect(
        binding.queryRunner.snapshot((snapshot) => {
          const call = moduleDatabaseCapabilityCall({
            version: "v-preview",
            route: {
              envelope: {
                name: "change",
                effects: [
                  { kind: "reads", subject: "Task", tier: "entity" },
                  { kind: "writes", subject: "Task", tier: "entity" },
                  { kind: "reads", subject: "db.*", tier: "entity" },
                  { kind: "writes", subject: "db.*", tier: "entity" },
                ],
              },
            },
            serverTableEntities: binding.image.modulePackets!.serverTableEntities,
            moduleAuthority: binding.runner.moduleAuthority!,
            insertPreparation: {
              mutationId: "mutation-preview",
              contexts: Object.freeze({ "public.task": Object.freeze({ entity: savedTask }) }),
            },
            collectionGeneration: "generation",
            query: snapshot.query.executeAuthorized!,
          });
          return call(
            ["db", "query"],
            admitWorkerDatabasePacketArgs(["db", "query"], [packet], true),
          );
        }),
        packet.sql,
      ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });
    }
    // The double always rolls back, so the tables alone prove nothing: no write statement ran.
    expect(
      statements.slice(count).filter((sql) => /^\s*(insert|update|delete)\b/i.test(sql)),
    ).toEqual([]);
    expect(await tables()).toEqual(before);
  }, 60_000);
});

describe("PGlite preview statements", () => {
  it("names no schema-qualified project table outside the views it creates", async () => {
    const database = await openDatabase("PGlite");
    const project = createProject(database);
    await project.step([savedTask]);
    const statements: string[] = [];
    const binding = await bind(
      database.port((sql) => statements.push(sql)),
      project,
      candidateShape,
      { renames: RENAME },
    );
    await binding.queryAssembly.producer.initialize();
    const count = statements.length;
    await binding.queryAssembly.attempt.transactQuerySnapshotAttempt(async (ops) => {
      await ops.readHead();
    });
    await read(binding, candidateShape, "select id, name, priority from task");
    const issued = statements.slice(count);
    // The two views once, for the read: the head read alone, on Karst's own table, makes none.
    expect(issued.filter((sql) => /^create temp view/i.test(sql))).toHaveLength(2);
    expect(
      issued.filter(
        (sql) =>
          !/^create temp view/i.test(sql) && /"?(public|main)"?\s*\.\s*"?(task|note)\b/i.test(sql),
      ),
    ).toEqual([]);
  }, 60_000);
});
