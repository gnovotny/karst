/**
 * The SQLite physical engine, through the binders a host runs. A project's tables are created,
 * verified and rebuilt here. `shape-sqlite.test.ts` holds shape changes as a project sees them.
 */
import { projectShape } from "@karst/db/shape";
import { encodeTransportValue } from "@karst/server-operation";
import { changeCursor } from "@karst/server-operation/query";
import { mintInvocationId, type JournalPort } from "@karst/server-operation/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSession } from "../src/database-port.js";
import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import { createInvocationJournalPg } from "../src/invocation-journal-pg.js";
import {
  createApplicationPhysicalDatabaseBinder,
  createPhysicalDatabaseBinder,
} from "../src/physical-database.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { sqlitePhysicalEngine as engine } from "../src/physical-database-sqlite.js";
import type { PhysicalSqlExecutor } from "../src/physical-engine.js";
import { canPin, keepForever } from "../src/pin-floor.js";

import { openTestEngineDatabase, type TestEngineDatabase } from "./fixtures/test-engine.js";

const EMPTY = projectShape([]);
const VEHICLE_FAULT = {
  code: "KST_DATABASE_EXECUTION_FAILED",
  repair: { params: { reason: "vehicle-failure" } },
};

function encoded(value: unknown): string {
  const result = encodeTransportValue(value);
  if (!result.ok) throw new Error("fixture must encode");
  return result.encoded;
}

let database: TestEngineDatabase;

beforeEach(async () => {
  database = await openTestEngineDatabase("sqlite", { hostTables: true });
});

afterEach(async () => {
  await database.close();
});

/** The engine's SQL view of one write transaction on the host port. */
function inTransaction<T>(work: (client: PhysicalSqlExecutor) => Promise<T>): Promise<T> {
  return database.hostPort.transaction((session) =>
    work({
      async query(sql, values = []) {
        const result = await session.execute({
          sql,
          params: values as never,
          result: "rows",
        });
        return { rows: result.rows as Array<Record<string, unknown>> };
      },
    }),
  );
}

/** A SQLite position is always text, where the interface also admits a Postgres expression. */
const positionOf = (client: PhysicalSqlExecutor): Promise<string> =>
  engine.positionValue(client) as Promise<string>;

const createKarstTables = () =>
  inTransaction(async (client) => {
    await engine.createTables(client, Object.values(engine.karstTables));
    await engine.writeKarstSchemaState(client);
  });

describe("the control tables", () => {
  it("a database of only boot tables is empty, and the roster or a project table realizes it", async () => {
    await inTransaction(async (client) => {
      expect(await engine.databaseKind(client)).toBe("empty");
      expect(await engine.establishKarstSchema(client)).toBe(false);
    });
    await createKarstTables();
    await inTransaction(async (client) => {
      expect(await engine.databaseKind(client)).toBe("realized");
      expect(await engine.establishKarstSchema(client)).toBe(true);
    });
  });

  it("a project's own table realizes the database, and needs no Karst table", async () => {
    await database.query(`create table notes (id text primary key)`);
    await inTransaction(async (client) => {
      expect(await engine.databaseKind(client)).toBe("realized");
    });
  });

  it("a roster the control row does not name is verified: tables that match are marked, others refuse", async () => {
    await createKarstTables();
    const mark = (value: string) =>
      database.query(`update karst_control set value = '${value}' where key = 'karst-schema'`);
    await mark("other");
    await expect(inTransaction((client) => engine.establishKarstSchema(client))).resolves.toBe(
      true,
    );
    const marked = await database.query(
      `select value from karst_control where key = 'karst-schema'`,
    );
    expect(marked.rows[0]!.value).not.toBe("other");
    await mark("other");
    await database.query(`alter table karst_shape_registry add column extra text`);
    await expect(
      inTransaction((client) => engine.establishKarstSchema(client)),
    ).rejects.toMatchObject(VEHICLE_FAULT);
  });

  it("names tables with the reserved prefix and finds them", async () => {
    expect(engine.controlTableName("storage_ref")).toBe('"karst_storage_ref"');
    expect(engine.qualifiedTable(engine.karstTables.shapeRegistry)).toBe('"karst_shape_registry"');
    expect(engine.entityTableName("Task")).toBe('"task"');
    await inTransaction(async (client) => {
      expect(await engine.relationPresent(client, engine.controlTableName("storage_ref"))).toBe(
        true,
      );
      expect(await engine.relationPresent(client, engine.controlTableName("absent"))).toBe(false);
    });
  });

  it("no statement of the roster's names a schema or an operator class", async () => {
    await createKarstTables();
    const { rows } = await database.query(
      `select sql from sqlite_schema where name like 'karst\\_%' escape '\\' and sql is not null`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(String(row.sql)).not.toMatch(/karst\.|jsonb|pg_lsn|::/);
  });
});

describe("ordering through one control row", () => {
  it("each position sorts after the last as text, past any digit boundary", async () => {
    await database.query(`update karst_control set value = 255 where key = 'position'`);
    const [first, second] = await inTransaction(async (client) => [
      await positionOf(client),
      await positionOf(client),
    ]);
    expect(first).toBe("0000000000000100");
    expect(second).toBe("0000000000000101");
    expect(first! < second!).toBe(true);
    expect(engine.normalizePosition(first!)).toBe(first);
  });

  it("a position rolls back with its transaction", async () => {
    const failure = new Error("rollback");
    await expect(
      inTransaction(async (client) => {
        await engine.positionValue(client);
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await inTransaction((client) => engine.positionValue(client))).toBe("0000000000000001");
  });

  it("a position passes the pin floor comparison", async () => {
    const [older, newer] = await inTransaction(async (client) => [
      await positionOf(client),
      await positionOf(client),
    ]);
    const pin = (activation: string, floor: string) =>
      canPin("v", async () => activation, {
        floor: { floorLsn: async () => floor },
        retention: keepForever,
      });
    expect(await pin(newer!, older!)).toBeNull();
    expect(await pin(older!, newer!)).toMatchObject({ detail: "below-shape-floor" });
  });

  it("a transaction's identity is a position of its own kind", async () => {
    const identity = await inTransaction((client) => engine.currentTransactionIdentity(client));
    expect(identity).toEqual({ kind: "sqlite-seq", value: "0000000000000001" });
  });

  it("no position row answers malformed, and a value of another form refuses", async () => {
    await database.query(`delete from karst_control where key = 'position'`);
    await expect(inTransaction((client) => engine.positionValue(client))).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
    });
    expect(() => engine.normalizePosition("0/16B3748")).toThrow("malformed");
  });
});

describe("the binders on a projection with no entities", () => {
  beforeEach(createKarstTables);

  const physical = <T>(
    work: (
      bound: Awaited<ReturnType<ReturnType<typeof createPhysicalDatabaseBinder>["bind"]>>,
    ) => Promise<T>,
  ) =>
    database.hostPort.transaction(async (session: DatabaseSession) =>
      work(await createPhysicalDatabaseBinder(EMPTY).bind(session)),
    );

  it("the change journal initializes, appends, scans and compacts", async () => {
    const stream = "stream-1";
    const head = await physical((bound) => bound.initializeChangeJournal("journal", stream));
    expect(head.head).toEqual(changeCursor(stream, "0"));
    const cursor = await physical((bound) =>
      bound.appendChangeFacts("journal", [
        { kind: "shape", scope: "project" },
        { kind: "row", table: "task" },
      ]),
    );
    expect(cursor).toEqual(changeCursor(stream, "1"));
    await physical(async (bound) => {
      const read = await bound.scanChangeFacts("journal", head.head);
      expect(read).toMatchObject({
        type: "incremental",
        groups: [{ facts: expect.arrayContaining([{ kind: "shape", scope: "project" }]) }],
      });
      await bound.compactChangeFactsThrough("journal", cursor);
      expect((await bound.readChangeJournalHead("journal")).floor).toMatchObject({ position: "1" });
    });
  });

  it("a shape registry row keeps its identity, and the image read takes the latest", async () => {
    await physical(async (bound) => {
      for (const contentId of ["first", "second"]) {
        await bound.recordShapeRegistry({
          entity: "Task",
          ordinal: contentId === "first" ? 1 : 2,
          contentId,
          lsn: "0000000000000001",
        });
      }
    });
    const rows = await inTransaction((client) => engine.readImageShapeRows(client, ["Task"]));
    expect(rows).toEqual([{ kind: "shape", entity: "Task", value: "second", target: null }]);
  });

  it("retained declarations read as references through JSON", async () => {
    await database.query(
      `insert into karst_retained_storage (entity, field, declaration, lsn) values
         ('Task', 'owner', '{"type":{"kind":"reference"}}', '0000000000000001'),
         ('Task', 'image', '{"type":{"kind":"blob"}}', '0000000000000001'),
         ('Gone', '', '{"fields":{"parent":{"type":{"kind":"reference"}},"title":{"type":{"kind":"text"}}}}', '0000000000000001')`,
    );
    const rows = await inTransaction((client) => engine.readRetainedReferenceRows(client));
    expect(rows).toEqual(
      expect.arrayContaining([
        { kind: "retained-entity", entity: "Gone", value: "", target: null },
        { kind: "retained-reference", entity: "Task", value: "owner", target: null },
        { kind: "retained-entity-reference", entity: "Gone", value: "parent", target: null },
      ]),
    );
    expect(rows).toHaveLength(3);
    expect(await inTransaction((client) => engine.readImageShapeRows(client, ["Task"]))).toEqual(
      expect.arrayContaining([
        { kind: "retained-blob", entity: "Task", value: "image", target: null },
      ]),
    );
  });

  it("no retained table reads as no references", async () => {
    await database.query(`drop table karst_retained_storage`);
    expect(await inTransaction((client) => engine.readRetainedReferenceRows(client))).toEqual([]);
  });

  it("a request record stores its JSON, and its identity orders it", async () => {
    const runner = createApplicationTransactionRunner(
      database.port,
      createApplicationPhysicalDatabaseBinder(EMPTY),
    );
    const record = {
      requestId: "request-one",
      tenantId: "tenant-one",
      route: "write",
      v: "v1",
      meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
      outcome: "ok",
      argsHash: `b3:${"b".repeat(32)}`,
    } as const;
    const substrateTxn = await runner.transaction((transaction) =>
      transaction.request.appendSuccess(record),
    );
    expect(substrateTxn).toEqual({ kind: "sqlite-seq", value: "0000000000000001" });
    const { rows } = await database.query(
      `select meters, "substrateTxn", pins, outcome from karst_request_records`,
    );
    expect(rows).toHaveLength(1);
    expect(JSON.parse(String(rows[0]!.meters))).toEqual(record.meters);
    expect(JSON.parse(String(rows[0]!.substrateTxn))).toEqual(substrateTxn);
    expect(rows[0]).toMatchObject({ pins: null, outcome: "ok" });
  });

  const REQUEST_RECORD = {
    requestId: "attempt-request",
    tenantId: "tenant-one",
    route: "write",
    v: "v1",
    meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
    outcome: "ok",
    argsHash: `b3:${"b".repeat(32)}`,
  } as const;

  async function openedAttempt() {
    const journal: JournalPort = createInvocationJournalPg({
      database: database.hostPort,
      reportSystemFault: () => {},
    });
    const invocationId = mintInvocationId(`inv:sqlite:${globalThis.crypto.randomUUID()}`);
    await journal.accept({
      invocationId,
      callableId: "op",
      version: "1",
      encodedBinding: encoded({
        callableId: "op",
        version: "1",
        meaning: "SQLite physical proof",
        effects: { direct: ["store.write"], transitive: [] },
        authorization: { narrowing: ["tenant"] },
        execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
        args: { elements: [] },
        result: { kind: "string" },
      }),
      encodedArgs: "karst.server-operation.v1/tuple\n[]",
    });
    const opened = await journal.openAttempt(invocationId);
    if (!opened.ok) throw new Error(`expected an attempt: ${opened.reason}`);
    return { journal, invocationId, fence: opened.value.fence };
  }

  const positionRow = async () =>
    (await database.query(`select value from karst_control where key = 'position'`)).rows[0]!.value;
  const requestRecords = async () =>
    (await database.query(`select "requestId" from karst_request_records`)).rows;

  it.each(["rollback", "keep-open", "invalid", "throw", "discard", "commit"] as const)(
    "an application attempt that ends in %s keeps its work only on commit",
    async (mode) => {
      const { journal, invocationId, fence } = await openedAttempt();
      const runner = createApplicationTransactionRunner(
        database.port,
        createApplicationPhysicalDatabaseBinder(EMPTY),
      );
      const before = await positionRow();
      const encodedResult = encoded("done");
      const result = await runner.transactInvocationAttempt(
        invocationId,
        fence,
        async (application) => {
          await application.request.appendSuccess(REQUEST_RECORD);
          if (mode === "throw") throw new Error("work failed");
          if (mode === "rollback") return { kind: "rollback" };
          if (mode === "keep-open") return { kind: "keep-open" };
          if (mode === "invalid") {
            return {
              kind: "commit",
              encodedResult: 'karst.server-operation.v1/value\n{"b":1,"a":2}',
            };
          }
          if (mode === "discard") return { kind: "discard-and-commit", encodedResult };
          return { kind: "commit", encodedResult };
        },
      );

      if (mode === "commit" || mode === "discard") {
        expect(result).toEqual({ ok: true, value: { kind: "committed", encodedResult } });
        expect(await journal.get(invocationId)).toMatchObject({
          phase: "committed",
          committedFence: fence,
          encodedResult,
          attempts: [{ fence, status: "committed" }],
        });
      } else if (mode === "keep-open") {
        expect(result).toEqual({ ok: true, value: { kind: "rolled-back" } });
        expect(await journal.get(invocationId)).toMatchObject({
          phase: "attempting",
          attempts: [{ fence, status: "open" }],
        });
      } else {
        if (mode === "rollback") {
          expect(result).toEqual({ ok: true, value: { kind: "rolled-back" } });
        } else {
          expect(result.ok).toBe(false);
        }
        const record = await journal.get(invocationId);
        expect(record).toMatchObject({
          phase: "attempting",
          attempts: [{ fence, status: "rolled-back" }],
        });
        expect(record).not.toHaveProperty("committedFence");
      }
      expect(await requestRecords()).toEqual(
        mode === "commit" ? [{ requestId: REQUEST_RECORD.requestId }] : [],
      );
      expect(await positionRow()).toBe(mode === "commit" ? (before as number) + 1 : before);
    },
  );
});

describe("members a shape change owns", () => {
  it("spells a value as `sqliteTablesOf` stores it, and refuses no kind", () => {
    const param = (kind: string, value: unknown) =>
      engine.typedValue(kind as never, value as never, 1);
    expect(param("string", "x")).toEqual({ sql: "$1", param: "x" });
    expect(param("date", 1_700_000_000_000)).toEqual({ sql: "$1", param: 1_700_000_000_000 });
    expect(param("boolean", true)).toEqual({ sql: "$1", param: true });
    expect(param("reference", "ABC")).toEqual({ sql: "$1", param: "abc" });
    expect(param("json", { b: 1, a: [] })).toEqual({ sql: "$1", param: '{"a":[],"b":1}' });
    expect(param("blob", { ref: "r" })).toEqual({ sql: "$1", param: '{"ref":"r"}' });
  });

  it("names the tables that reference one, by its stored name", async () => {
    await database.query(`create table owner (id text primary key) strict`);
    await database.query(
      `create table task (id text primary key, owner text references owner (id)) strict`,
    );
    await database.query(
      `create table node (id text primary key, parent text references node (id)) strict`,
    );
    await inTransaction(async (client) => {
      await expect(engine.referencingTables(client, "Owner")).resolves.toEqual(["task"]);
      await expect(engine.referencingTables(client, "Node")).resolves.toEqual([]);
    });
  });

  it("reads the blob inventory from the catalog, with no blob columns", async () => {
    await database.query(`create table task (id text primary key, cover text) strict`);
    await inTransaction(async (client) => {
      await expect(
        engine.readBlobInventory(
          client,
          new Map([
            ["Task", "task"],
            ["Gone", "gone"],
          ]),
        ),
      ).resolves.toEqual({
        tables: new Set(["Task"]),
        columns: new Map([
          ["Task", new Set(["id", "cover"])],
          ["Gone", new Set()],
        ]),
        blobColumns: new Map([
          ["Task", new Set()],
          ["Gone", new Set()],
        ]),
      });
    });
  });

  describe("dropping columns", () => {
    const planned = <T>(work: (client: PhysicalSqlExecutor) => Promise<T>) =>
      database.hostPort.transaction(
        (session) =>
          work({
            async query(sql, values = []) {
              const result = await session.execute({
                sql,
                params: values as never,
                result: "rows",
              });
              return { rows: result.rows as Array<Record<string, unknown>> };
            },
          }),
        { foreignKeys: "checked-at-commit" },
      );

    beforeEach(async () => {
      await database.query(`create table owner (id text primary key) strict`);
      await database.query(`insert into owner (id) values ('o')`);
      await database.query(
        `create table task (
           id text primary key not null,
           title text not null,
           code real,
           note text,
           owner text,
           gone text,
           foreign key (owner) references owner (id) on update no action on delete restrict,
           foreign key (gone) references owner (id) on update no action on delete restrict
         ) strict`,
      );
      await database.query(`create unique index task_code on task (code)`);
      await database.query(`create index task_owner on task (owner)`);
      await database.query(`create index task_gone on task (gone)`);
      await database.query(
        `create table sub (id text primary key, task text references task (id) on delete restrict) strict`,
      );
      await database.query(
        `insert into task (id, title, code, note, owner, gone) values ('t', 'x', 1.5, 'n', 'o', 'o')`,
      );
      await database.query(`insert into sub (id, task) values ('s', 't')`);
    });

    it("keeps rows, keys, references, indexes and STRICT, and what names the table still does", async () => {
      await planned((client) => engine.dropColumns(client, '"task"', ["note", "gone"]));
      expect((await database.query(`select * from task`)).rows).toEqual([
        { id: "t", title: "x", code: 1.5, owner: "o" },
      ]);
      const info = await database.query(
        `select name, type, "notnull", pk from pragma_table_xinfo('task') order by cid`,
      );
      expect(info.rows).toEqual([
        { name: "id", type: "TEXT", notnull: 1, pk: 1 },
        { name: "title", type: "TEXT", notnull: 1, pk: 0 },
        { name: "code", type: "REAL", notnull: 0, pk: 0 },
        { name: "owner", type: "TEXT", notnull: 0, pk: 0 },
      ]);
      expect((await database.query(`select "strict" from pragma_table_list('task')`)).rows).toEqual(
        [{ strict: 1 }],
      );
      expect(
        (
          await database.query(
            `select "from", "table", "to", on_delete from pragma_foreign_key_list('task')`,
          )
        ).rows,
      ).toEqual([{ from: "owner", table: "owner", to: "id", on_delete: "RESTRICT" }]);
      expect(
        (
          await database.query(
            `select name, "unique" from pragma_index_list('task') where origin = 'c' order by name`,
          )
        ).rows,
      ).toEqual([
        { name: "task_code", unique: 1 },
        { name: "task_owner", unique: 0 },
      ]);
      await expect(
        database.query(`select name from sqlite_schema where name like '__new_%'`),
      ).resolves.toMatchObject({ rows: [] });
      await expect(database.query(`delete from owner where id = 'o'`)).rejects.toMatchObject({
        errcode: 1811,
      });
      await expect(database.query(`delete from task where id = 't'`)).rejects.toMatchObject({
        errcode: 1811,
      });
      await expect(
        database.query(`insert into task (id, title, code) values ('u', 'y', 1.5)`),
      ).rejects.toMatchObject({ errcode: 2067 });
    });

    it("a column the table does not hold refuses and changes nothing", async () => {
      await expect(
        planned((client) => engine.dropColumns(client, '"task"', ["note", "absent"])),
      ).rejects.toMatchObject(VEHICLE_FAULT);
      await expect(database.query(`select note from task`)).resolves.toMatchObject({
        rows: [{ note: "n" }],
      });
    });
  });

  it("drops tables, and derives no constraint names on a rename", async () => {
    await database.query(`create table one (id text primary key) strict`);
    await database.query(`create table two (id text primary key) strict`);
    await inTransaction(async (client) => {
      await engine.renameDerivedConstraints(client, []);
      await engine.dropTables(client, ['"one"', '"two"']);
    });
    await expect(
      database.query(`select name from sqlite_schema where name in ('one', 'two')`),
    ).resolves.toMatchObject({ rows: [] });
  });

  it("a SQLite session refuses until a source has installed the engine", async () => {
    vi.resetModules();
    const { createSerializedDatabasePort, createWorkQueue } =
      await import("../src/database-port.js");
    const { createPhysicalDatabaseBinder: freshBinder } =
      await import("../src/physical-database.js");
    const { projectShape: freshProjection } = await import("@karst/db/shape");
    const session = {
      run: async () => ({ rows: [], affectedRows: 0 }),
      control: async () => {},
    } as never;
    const port = createSerializedDatabasePort({
      provider: "sqlite",
      serialized: createWorkQueue(),
      transaction: (callback: (bound: never) => unknown) => callback(session),
      snapshot: (body: (bound: never) => unknown) => body(session),
      ...(session as object),
    } as never);
    await expect(
      port.transaction((bound) => freshBinder(freshProjection([])).bind(bound)),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { phase: "bind", reason: "vehicle-failure" } },
    });
    vi.resetModules();
  });
});

describe("a project's tables", () => {
  const OWNED = [
    { stmt: "entity", name: "Owner", fields: { name: { type: { kind: "string" }, unique: true } } },
    {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        owner: { type: { kind: "reference", entity: "Owner" }, optional: true },
      },
    },
  ] as unknown as Parameters<typeof projectShape>[0];
  const PROJECTION = projectShape(OWNED);
  const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const bootstrap = () =>
    createShapeDatabaseTransactionBinding(database.hostPort, PROJECTION).bootstrap();
  const written = <T>(
    work: (
      bound: Awaited<ReturnType<ReturnType<typeof createPhysicalDatabaseBinder>["bind"]>>,
    ) => Promise<T>,
  ) =>
    database.hostPort.transaction(async (session: DatabaseSession) =>
      work(await createPhysicalDatabaseBinder(PROJECTION).bind(session)),
    );
  const verify = () =>
    inTransaction((client) => engine.verifyTables(client, engine.kitTables(PROJECTION) as never));
  const VERIFY_FAULT = {
    code: "KST_DATABASE_EXECUTION_FAILED",
    repair: { params: { phase: "execute", reason: "vehicle-failure" } },
  };

  it("are created with their constraints, verify, and enforce them", async () => {
    await bootstrap();
    await verify();
    const task = (
      await database.query(`select sql from sqlite_schema where name = 'task' and type = 'table'`)
    ).rows[0]!.sql as string;
    expect(task).toMatch(/foreign key .*references "owner" .*on delete restrict/isu);
    expect(task).toMatch(/strict\s*$/iu);
    // A statement past the checks still meets the constraint, and answers coded and unnamed.
    await expect(
      database.hostPort.transaction((session) =>
        session.execute({
          sql: `insert into task (id, title, owner) values ($1, 't', $2)`,
          params: [ID(1), ID(9)],
          result: "affected-rows",
        }),
      ),
    ).rejects.toMatchObject({ failure: { kind: "foreign-key-constraint" } });
  });

  it.each([
    ["a missing column", `alter table task drop column title`],
    ["an extra column", `alter table task add column extra text`],
    ["a missing unique index", `drop index if exists "owner_name_unique"`],
    ["a missing reference index", "reference-index"],
  ])("a table with %s does not verify", async (_label, drift) => {
    await bootstrap();
    if (drift === "reference-index") {
      const { rows } = await database.query(
        `select name from sqlite_schema where type = 'index' and tbl_name = 'task' and sql is not null`,
      );
      expect(rows).toHaveLength(1);
      await database.query(`drop index "${String(rows[0]!.name)}"`);
    } else {
      await database.query(drift);
    }
    await expect(verify()).rejects.toMatchObject(VERIFY_FAULT);
  });

  it("a read of a column gone answers KST_SHAPE_CHANGED_DURING_WRITE once the registry moved, and a fault before", async () => {
    await bootstrap();
    const image = createApplicationPhysicalDatabaseBinder(
      PROJECTION,
      Object.freeze(
        Object.fromEntries(PROJECTION.physicalToEntity.map((row) => [row.physical, row.entity])),
      ),
      new Map([
        ["Owner", "owner-1"],
        ["Task", "task-1"],
      ]),
    );
    const register = (entity: string, contentId: string, ordinal: number) =>
      written((bound) =>
        bound.recordShapeRegistry({ entity, ordinal, contentId, lsn: "0000000000000001" }),
      );
    const read = () =>
      database.hostPort.transaction(async (session) =>
        (await image.bind(session)).selectEntityById("Task", ID(1)),
      );
    await register("Owner", "owner-1", 1);
    await register("Task", "task-1", 2);
    await expect(read()).resolves.toBeUndefined();
    await database.query(`alter table task rename column title to name`);
    await expect(read()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "vehicle-failure" } },
    });
    await register("Task", "task-2", 3);
    await expect(read()).rejects.toMatchObject({
      code: "KST_SHAPE_CHANGED_DURING_WRITE",
      repair: { id: "retry-after", params: { reason: "shape-superseded", entity: "Task" } },
    });
  });

  it("a write inside a read snapshot answers KST_QUERY_HOST_AUTHORITY_FAILED", async () => {
    await bootstrap();
    await expect(
      database.hostPort.readSnapshot(async (session) =>
        (await createPhysicalDatabaseBinder(PROJECTION).bind(session)).insertEntity("Owner", {
          id: ID(1),
          name: "a",
        }),
      ),
    ).rejects.toMatchObject({ code: "KST_QUERY_HOST_AUTHORITY_FAILED" });
  });

  it("a delete with a row in a retained reference answers KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE", async () => {
    await bootstrap();
    await database.query(`alter table task add column kept text`);
    await database.query(
      `insert into karst_retained_storage (entity, field, declaration, lsn) values ($1, $2, $3, $4)`,
      [
        "Task",
        "kept",
        JSON.stringify({ type: { kind: "reference", entity: "Owner" } }),
        "0000000000000001",
      ],
    );
    await written((bound) => bound.insertEntity("Owner", { id: ID(1), name: "a" }));
    await written((bound) => bound.insertEntity("Owner", { id: ID(2), name: "b" }));
    await written((bound) => bound.insertEntity("Task", { id: ID(3), title: "t", owner: null }));
    await database.query(`update task set kept = $1 where id = $2`, [ID(1), ID(3)]);
    await expect(written((bound) => bound.deleteEntity("Owner", ID(1)))).rejects.toMatchObject({
      code: "KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE",
    });
    await expect(written((bound) => bound.deleteEntity("Owner", ID(2)))).resolves.toBeDefined();
  });
});
