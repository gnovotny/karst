/**
 * Shape changes on SQLite, with no Docker. `collection-shape.live.test.ts` and
 * `physical-change-journal.test.ts` hold the Postgres side and sit in the slow lane, so their SQLite
 * cases live here. The rest is what a table rebuild adds on this engine: foreign keys go off for one
 * transaction, and nothing may write unchecked while they are.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

import type { ReleaseImageId } from "@karst/atlas";
import { emitCollectionDts } from "@karst/nf-transform";
import { projectShape } from "@karst/db/shape";
import { changeCursor } from "@karst/server-operation/query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { renderApprovedSqliteDiff } from "../../db/src/shape/kit-diff-sqlite.js";
import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { splitDatabaseSqlStatements, type DatabasePort } from "../src/database-port.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import {
  admitWorkerDatabasePacketArgs,
  createModuleInsertPreparation,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
} from "../src/module-database.js";
import { createPhysicalDatabaseBinder } from "../src/physical-database.js";
import { sqlitePhysicalEngine as engine } from "../src/physical-database-sqlite.js";
import type { PhysicalDatabase } from "../src/physical-database.js";
import {
  createShapeDatabaseCleanupBinding,
  createShapeDatabaseTransactionBinding,
} from "../src/shape-database.js";
import { SQLITE_BOOT_DDL } from "../src/sqlite-boot-ddl.js";
import {
  SQLITE_DATABASE_APPLICATION_ID,
  SQLITE_DATABASE_FORMAT,
  openSqliteDatabaseSource,
} from "../src/sqlite-database.js";
import {
  contentId,
  createProject,
  entity,
  ID,
  openPGlite,
  openSqlite,
  S,
  snapshot,
  write,
  type TestDatabase,
} from "./fixtures/shape-undo-project.js";
import { openTestEngineDatabase, type TestEngineDatabase } from "./fixtures/test-engine.js";

type SqliteTestDatabase = Awaited<ReturnType<typeof openSqlite>>;

const CHILD = join(import.meta.dirname, "fixtures/sqlite-database-child.ts");
const REFERENCE_REFUSED = { failure: { kind: "foreign-key-constraint" } };

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const opened = async (): Promise<SqliteTestDatabase> => {
  const database = await openSqlite();
  cleanups.push(() => database.close());
  return database;
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Foreign keys are off on a separate connection, for planting a row no plan could write. */
function plantDanglingRow(path: string, sql: string, ...params: string[]): void {
  const planting = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  try {
    planting.prepare(sql).run(...params);
  } finally {
    planting.close();
  }
}

const reference = (target: string) =>
  ({ type: { kind: "reference", entity: target }, optional: true }) as const;

/** A row naming no owner, through the port: what a plan's own connection enforces after it. */
const insertDangling = (port: DatabasePort, id: string) =>
  port.transaction((session) =>
    session.execute({
      sql: `insert into task (id, title, owner) values ($1, 'dangling', $2)`,
      params: [id, ID(999)],
      result: "affected-rows",
    }),
  );

/** A task naming no row of the `r` reference a test added. */
const insertDanglingR = (database: TestDatabase) =>
  database.port().transaction((session) =>
    session.execute({
      sql: `insert into task (id, title, r) values ($1, 'dangling', $2)`,
      params: [ID(998), ID(999)],
      result: "affected-rows",
    }),
  );

const OWNER = entity("Owner", { name: S });
const TASK = entity("Task", { title: S, owner: reference("Owner") });
const TABLES = ["owner", "task"];

/** A project of tasks with owners, one of each, and a plan whose checkpoint the test holds. */
async function ownedProject() {
  const database = await opened();
  const project = createProject(database);
  await project.step([OWNER, TASK]);
  await write(
    database,
    [OWNER, TASK],
    [
      { kind: "insert", entity: "Owner", rowId: ID(1), values: { name: "ada" } },
      { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "one", owner: ID(1) } },
    ],
  );
  return { database, project };
}

/** The step adds a column, so it is a plan, and holds it open with its DDL run. */
function heldPlan(project: ReturnType<typeof createProject>) {
  const hold = deferred();
  const reached = deferred();
  const plan = project.step(
    [OWNER, entity("Task", { ...TASK.fields, extra: { ...S, optional: true } })],
    async () => {
      reached.resolve();
      await hold.promise;
    },
  );
  return { hold, reached, plan };
}

describe("a plan", () => {
  it("adds, retains, renames and cleans up, with its rows, in tables that stay STRICT", async () => {
    const { database, project } = await ownedProject();
    const strict = async () =>
      (
        await database.query(`select "strict" from pragma_table_list where name in ('task', 'tag')
          order by name`)
      ).map((row) => row.strict);

    const tag = entity("Tag", { label: S });
    await project.step([
      OWNER,
      entity("Task", { ...TASK.fields, note: { ...S, optional: true } }),
      tag,
    ]);
    await database.exec(`update task set note = 'kept' where id = '${ID(2)}'`);
    expect(await strict()).toEqual([1, 1]);

    await project.step([OWNER, TASK, tag]);
    const retained = await snapshot(database, TABLES);
    expect(retained.retained).toEqual([{ entity: "Task", field: "note" }]);
    expect(retained.rows.task).toEqual([{ id: ID(2), title: "one", owner: ID(1), note: "kept" }]);

    const renamed = entity("Job", { name: S, owner: reference("Owner") });
    await project.step([OWNER, renamed, tag], undefined, undefined, undefined, [
      { kind: "entity", from: "Task", to: "Job" },
      { kind: "field", entity: "Job", from: "title", to: "name" },
    ]);
    await expect(database.query(`select id, name, owner, note from job`)).resolves.toEqual([
      { id: ID(2), name: "one", owner: ID(1), note: "kept" },
    ]);

    const cleanup = createShapeDatabaseCleanupBinding(
      database.port(),
      projectShape([OWNER, renamed, tag]),
    );
    const [plan] = await cleanup.list();
    await expect(cleanup.cleanup(plan!)).resolves.toBe("completed");
    await expect(database.query(`select * from job`)).resolves.toEqual([
      { id: ID(2), name: "one", owner: ID(1) },
    ]);
    await expect(database.query(`select "strict" from pragma_table_list('job')`)).resolves.toEqual([
      { strict: 1 },
    ]);
    await expect(
      database.query(`select "table", "from" from pragma_foreign_key_list('job')`),
    ).resolves.toEqual([{ table: "owner", from: "owner" }]);
    await expect(
      database.query(`select name from sqlite_schema where name like '\\_\\_new\\_%' escape '\\'`),
    ).resolves.toEqual([]);
  }, 60_000);

  it("adds a reference on a table with rows, whose existing references keep holding", async () => {
    const database = await opened();
    const project = createProject(database);
    // `order` is reserved, and Kit's `ADD ... REFERENCES` does not quote the table it names.
    const order = entity("Order", { title: S });
    const before = entity("Task", { title: S, owner: reference("Owner") });
    await project.step([OWNER, order, before]);
    await write(
      database,
      [OWNER, order, before],
      [
        { kind: "insert", entity: "Owner", rowId: ID(1), values: { name: "ada" } },
        { kind: "insert", entity: "Order", rowId: ID(3), values: { title: "o" } },
        { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "one", owner: ID(1) } },
      ],
    );
    const after = entity("Task", { ...before.fields, order: reference("Order") });
    await project.step([OWNER, order, after]);

    await expect(database.query(`select id, owner, "order" from task`)).resolves.toEqual([
      { id: ID(2), owner: ID(1), order: null },
    ]);
    await expect(
      database.query(`select "table", "from", on_delete from pragma_foreign_key_list('task')
        order by "from"`),
    ).resolves.toEqual([
      { table: "order", from: "order", on_delete: "RESTRICT" },
      { table: "owner", from: "owner", on_delete: "RESTRICT" },
    ]);
    await write(
      database,
      [OWNER, order, after],
      [{ kind: "update", entity: "Task", rowId: ID(2), values: { order: ID(3) } }],
    );
    // The check before a write answers first, so this reads the constraint itself.
    await expect(
      database.port().transaction((session) =>
        session.execute({
          sql: `update task set "order" = $1 where id = $2`,
          params: [ID(999), ID(2)],
          result: "affected-rows",
        }),
      ),
    ).rejects.toMatchObject(REFERENCE_REFUSED);
  }, 60_000);

  it("refuses a retype KST_FIELD_TYPE_CHANGE_UNSUPPORTED, and changes nothing", async () => {
    const { database, project } = await ownedProject();
    const before = await snapshot(database, TABLES);
    await expect(
      project.step([
        OWNER,
        entity("Task", { ...TASK.fields, title: { type: { kind: "number" } } }),
      ]),
    ).rejects.toMatchObject({ code: "KST_FIELD_TYPE_CHANGE_UNSUPPORTED" });
    await expect(snapshot(database, TABLES)).resolves.toEqual(before);
  }, 60_000);

  it("interrupted, leaves the prior shape and foreign keys on", async () => {
    const { database, project } = await ownedProject();
    const before = await snapshot(database, TABLES);
    await expect(
      project.step(
        [OWNER, entity("Task", { ...TASK.fields, extra: { ...S, optional: true } })],
        async () => {
          throw new Error("interrupted");
        },
      ),
    ).rejects.toThrow("interrupted");
    await expect(snapshot(database, TABLES)).resolves.toEqual(before);
    await expect(insertDangling(database.port(), ID(50))).rejects.toMatchObject(REFERENCE_REFUSED);
  }, 60_000);

  it("failing the check rolls back, restores foreign keys, and is coded", async () => {
    const { database, project } = await ownedProject();
    plantDanglingRow(
      database.path,
      `insert into task (id, title, owner) values (?, 'planted', ?)`,
      ID(60),
      ID(999),
    );
    const before = await snapshot(database, TABLES);
    await expect(
      project.step([OWNER, entity("Task", { ...TASK.fields, extra: { ...S, optional: true } })]),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "unresolved-constraint" } },
    });
    await expect(snapshot(database, TABLES)).resolves.toEqual(before);
    await expect(insertDangling(database.port(), ID(61))).rejects.toMatchObject(REFERENCE_REFUSED);
  }, 60_000);

  it("is the only thing that pays for the check: an activation that changes no table does not", async () => {
    const { database, project } = await ownedProject();
    plantDanglingRow(
      database.path,
      `insert into task (id, title, owner) values (?, 'planted', ?)`,
      ID(60),
      ID(999),
    );
    await expect(project.step([OWNER, TASK])).resolves.toBeDefined();
    // Nothing to drop, so nothing moved and the check does not run.
    await expect(
      createShapeDatabaseCleanupBinding(database.port(), projectShape([OWNER, TASK])).dropRemoved(
        "retain",
      ),
    ).resolves.toEqual({ entities: [], columns: [], kept: [] });
  }, 60_000);
});

describe("foreign keys while a plan runs", () => {
  it("are off for the plan, which may leave a reference until a later statement resolves it", async () => {
    const { database } = await ownedProject();
    await database.port().transaction(
      async (session) => {
        await session.execute({
          sql: `insert into task (id, title, owner) values ($1, 'early', $2)`,
          params: [ID(70), ID(71)],
          result: "affected-rows",
        });
        await session.execute({
          sql: `insert into owner (id, name) values ($1, 'late')`,
          params: [ID(71)],
          result: "affected-rows",
        });
      },
      { foreignKeys: "checked-at-commit" },
    );
    await expect(database.query(`select count(*) as n from task`)).resolves.toEqual([{ n: 2 }]);
    await expect(
      database.port().transaction(
        (session) =>
          session.execute({
            sql: `insert into task (id, title, owner) values ($1, 'left', $2)`,
            params: [ID(72), ID(999)],
            result: "affected-rows",
          }),
        { foreignKeys: "checked-at-commit" },
      ),
    ).rejects.toMatchObject(REFERENCE_REFUSED);
    await expect(database.query(`select count(*) as n from task`)).resolves.toEqual([{ n: 2 }]);
  }, 60_000);

  it("a write queued on the same host waits, then meets them on", async () => {
    const { database, project } = await ownedProject();
    const { hold, reached, plan } = heldPlan(project);
    await reached.promise;
    let settled = false;
    const queued = insertDangling(database.port(), ID(80)).finally(() => {
      settled = true;
    });
    void queued.catch(() => {});
    await pause(50);
    expect(settled).toBe(false);
    hold.resolve();
    await plan;
    await expect(queued).rejects.toMatchObject(REFERENCE_REFUSED);
  }, 60_000);

  it("a write from a second connection waits, then meets them on", async () => {
    const { database, project } = await ownedProject();
    const second = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path: database.path,
      bootDdl: SQLITE_BOOT_DDL,
    });
    cleanups.push(() => second.close());
    const { hold, reached, plan } = heldPlan(project);
    await reached.promise;
    let settled = false;
    const queued = insertDangling(second.port, ID(81)).finally(() => {
      settled = true;
    });
    void queued.catch(() => {});
    await pause(50);
    expect(settled).toBe(false);
    hold.resolve();
    await plan;
    await expect(queued).rejects.toMatchObject(REFERENCE_REFUSED);
    await expect(
      database.query(`select count(*) as n from task where id = $1`, [ID(81)]),
    ).resolves.toEqual([{ n: 0 }]);
  }, 60_000);

  it("a process killed mid-rebuild leaves the prior shape and no __new_ table", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-shape-kill-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, "database.sqlite");
    const setup = new DatabaseSync(path);
    setup.exec("pragma journal_mode=wal");
    setup.exec(`pragma application_id=${SQLITE_DATABASE_APPLICATION_ID}`);
    setup.exec(`pragma user_version=${SQLITE_DATABASE_FORMAT}`);
    setup.exec(
      `create table karst_control (key text primary key not null, value) without rowid; insert into karst_control values ('project-instance', 'test-project');`,
    );
    setup.exec(`create table item (id text primary key, note text) strict`);
    setup.exec(`insert into item (id, note) values ('kept', 'n')`);
    setup.close();
    const child: ChildProcess = spawn(
      process.execPath,
      ["--import", "tsx", CHILD, "rebuild", path],
      {
        cwd: join(import.meta.dirname, ".."),
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    cleanups.push(() => child.kill("SIGKILL"));
    const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
    await expect(lines.next()).resolves.toMatchObject({ value: "held" });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
    const after = new DatabaseSync(path);
    try {
      expect(after.prepare(`select id, note from item`).all()).toEqual([{ id: "kept", note: "n" }]);
      expect(after.prepare(`select name from sqlite_schema where name like '%new%'`).all()).toEqual(
        [],
      );
      expect(after.prepare(`select * from pragma_foreign_key_check`).all()).toEqual([]);
    } finally {
      after.close();
    }
  }, 60_000);
});

describe("the connection a plan held", () => {
  it("meets foreign keys on after a plan that timed out waiting for the write lock", async () => {
    const { database } = await ownedProject();
    const source = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path: database.path,
      busyRetryLimitMs: 0,
    });
    cleanups.push(() => source.close());
    const other = new DatabaseSync(database.path);
    other.exec("BEGIN IMMEDIATE");
    let ran = false;
    await expect(
      source.port.transaction(
        async () => {
          ran = true;
        },
        { foreignKeys: "checked-at-commit" },
      ),
    ).rejects.toBeDefined();
    other.exec("ROLLBACK");
    other.close();
    expect(ran).toBe(false);
    await expect(insertDangling(source.port, ID(70))).rejects.toMatchObject(REFERENCE_REFUSED);
  }, 60_000);

  it("closes when foreign keys cannot be restored, and keeps the committed result", async () => {
    const { database } = await ownedProject();
    const source = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path: database.path,
    });
    cleanups.push(() => source.close());
    const exec = DatabaseSync.prototype.exec;
    const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql === "PRAGMA foreign_keys=ON") throw new Error("restore failed");
      exec.call(this, sql);
    });
    try {
      await expect(
        source.port.transaction(
          async (session) => {
            await session.execute({
              sql: `insert into owner (id, name) values ($1, 'grace')`,
              params: [ID(71)],
              result: "affected-rows",
            });
            return "committed";
          },
          { foreignKeys: "checked-at-commit" },
        ),
      ).resolves.toBe("committed");
    } finally {
      spy.mockRestore();
    }
    await expect(source.port.transaction(async () => "open")).rejects.toBeDefined();
    await expect(database.query(`select id from owner where name = 'grace'`)).resolves.toEqual([
      { id: ID(71) },
    ]);
  }, 60_000);
});

describe("a name on sqlite", () => {
  const KEEP = entity("Keep", { value: S });
  const kept = async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([KEEP]);
    await write(
      database,
      [KEEP],
      [{ kind: "insert", entity: "Keep", rowId: ID(1), values: { value: "precious" } }],
    );
    return { database, project };
  };

  it("holding a statement runs as a name, with no second statement and the row kept", async () => {
    const { database, project } = await kept();
    const name = "x;delete from keep;--";
    const target = entity(name, { title: S });
    const task = entity("Task", { title: S });
    await project.step([KEEP, target, task]);
    const after = [KEEP, target, entity("Task", { title: S, r: reference(name) })];
    const ddl = await renderApprovedSqliteDiff({
      before: projectShape([KEEP, target, task]),
      after: projectShape(after),
      hints: [],
    });
    expect(splitDatabaseSqlStatements(ddl).map((statement) => statement.split(" ")[0])).toEqual([
      "ALTER",
      "CREATE",
    ]);
    await project.step(after);
    await expect(database.query(`select value from keep`)).resolves.toEqual([
      { value: "precious" },
    ]);
    await expect(
      database.query(`select "table" from pragma_foreign_key_list('task')`),
    ).resolves.toEqual([{ table: name }]);
    await expect(insertDanglingR(database)).rejects.toMatchObject(REFERENCE_REFUSED);
  }, 60_000);

  it.each(["task-items", "it's", 'a"b', "my tasks"])(
    "%s holds rows through a reference, a removed field and its cleanup",
    async (name) => {
      const { database, project } = await kept();
      const owner = entity(name, {
        title: S,
        [name]: { ...S, optional: true },
        gone: { ...S, optional: true },
      });
      const task = entity("Task", { title: S });
      await project.step([KEEP, owner, task]);
      await write(
        database,
        [KEEP, owner, task],
        [
          {
            kind: "insert",
            entity: name,
            rowId: ID(2),
            values: { title: "a", [name]: "b", gone: "c" },
          },
        ],
      );
      const { gone: _gone, ...fields } = owner.fields;
      const after = [KEEP, entity(name, fields), entity("Task", { title: S, r: reference(name) })];
      await project.step(after);
      await write(database, after, [
        { kind: "insert", entity: "Task", rowId: ID(3), values: { title: "t", r: ID(2) } },
      ]);
      const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape(after));
      for (const plan of await cleanup.list()) await cleanup.cleanup(plan);
      const table = name.toLowerCase().replaceAll('"', '""');
      await expect(database.query(`select id, "title" from "${table}"`)).resolves.toEqual([
        { id: ID(2), title: "a" },
      ]);
      await expect(database.query(`select r from task`)).resolves.toEqual([{ r: ID(2) }]);
    },
    60_000,
  );

  it.each([
    ["a field beside another by case", [KEEP, entity("Owner", { name: S, Name: S })]],
    ["a field ID", [KEEP, entity("Owner", { ID: S })]],
    ["a backtick", [KEEP, entity("a`b", { title: S })]],
    ["a rebuild's prefix", [KEEP, entity("__new_task", { title: S })]],
    ["SQLite's prefix", [KEEP, entity("sqlite_x", { title: S })]],
  ])(
    "refuses %s as a declaration to fix, and changes nothing",
    async (_label, declared) => {
      const { database, project } = await kept();
      await expect(project.step(declared)).rejects.toMatchObject({
        code: "KST_DATABASE_IDENTIFIER_INVALID",
        fault: "user",
        repair: { id: "fix-entity-decl", params: { reason: "physical-identifier" } },
      });
      await expect(
        database.query(
          `select name from sqlite_schema where type = 'table' and name not like 'karst%' and name not like 'sqlite%'`,
        ),
      ).resolves.toEqual([{ name: "keep" }]);
      await expect(database.query(`select value from keep`)).resolves.toEqual([
        { value: "precious" },
      ]);
    },
    60_000,
  );

  it("refuses a field that differs by case from a column the project retains", async () => {
    const { project } = await kept();
    await project.step([KEEP, entity("Owner", { name: S, nick: { ...S, optional: true } })]);
    await project.step([KEEP, entity("Owner", { name: S })]);
    await expect(
      project.step([KEEP, entity("Owner", { name: S, Nick: { ...S, optional: true } })]),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_IDENTIFIER_INVALID",
      repair: { id: "fix-entity-decl" },
    });
  }, 60_000);
});

describe.each([
  ["SQLite", opened],
  [
    "PGlite",
    async () => {
      const database = await openPGlite();
      cleanups.push(() => database.close());
      return database;
    },
  ],
] as const)("a shape on %s", (_vehicle, open) => {
  it("takes a name whose locale order and code unit order differ", async () => {
    const database = await open();
    const project = createProject(database);
    const declared = [entity("my tasks", { title: S }), entity("Task", { title: S })];
    await project.step(declared);
    const next = [declared[1]!, entity("my tasks", { title: S, note: { ...S, optional: true } })];
    await project.step(next);
    await write(database, next, [
      { kind: "insert", entity: "my tasks", rowId: ID(1), values: { title: "a" } },
    ]);
    await expect(database.query(`select title from "my tasks"`)).resolves.toEqual([{ title: "a" }]);
  }, 60_000);

  it("lets a reference gain and lose unique, keeping its rows", async () => {
    const database = await open();
    const project = createProject(database);
    const owner = entity("Owner", { name: S });
    const plain = entity("Task", { title: S, owner: reference("Owner") });
    const unique = entity("Task", { title: S, owner: { ...reference("Owner"), unique: true } });
    await project.step([owner, plain]);
    await write(
      database,
      [owner, plain],
      [
        { kind: "insert", entity: "Owner", rowId: ID(1), values: { name: "ada" } },
        { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "one", owner: ID(1) } },
      ],
    );
    await project.step([owner, unique]);
    await expect(
      write(
        database,
        [owner, unique],
        [{ kind: "insert", entity: "Task", rowId: ID(3), values: { title: "two", owner: ID(1) } }],
      ),
    ).rejects.toBeDefined();
    await project.step([owner, plain]);
    await write(
      database,
      [owner, plain],
      [{ kind: "insert", entity: "Task", rowId: ID(3), values: { title: "two", owner: ID(1) } }],
    );
    await expect(database.query(`select title from task order by id`)).resolves.toEqual([
      { title: "one" },
      { title: "two" },
    ]);
  }, 60_000);
});

describe("a snapshot and another connection's plan", () => {
  const OLD = [entity("Todo", { title: S })];
  const NEW = [entity("Todo", { name: S })];
  const RENAME = [{ kind: "field", entity: "Todo", from: "title", to: "name" } as const];

  async function twoConnections() {
    const database = await opened();
    const second = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path: database.path,
      bootDdl: SQLITE_BOOT_DDL,
    });
    cleanups.push(() => second.close());
    const other: TestDatabase = { ...database, port: () => second.port };
    const project = createProject(other);
    await project.step(OLD);
    await write(database, OLD, [
      { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
    ]);
    return { database, project };
  }
  /** What a query's snapshot runs: one authorized select, through the old image's snapshot binder. */
  async function oldImage(
    database: TestDatabase,
    dialect: { collectionEngine?: string; collectionGeneration?: string } = {
      collectionEngine: "sqlite",
      collectionGeneration: "old",
    },
  ) {
    const projection = projectShape(OLD);
    const serverTableEntities = Object.freeze(
      Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity])),
    );
    const binding = createApplicationDatabaseBindingCache().getOrCreate({
      releaseImageId: `b3:${"1".repeat(64)}` as ReleaseImageId,
      entities: OLD,
      serverTableEntities,
      shapes: new Map([["Todo", contentId(OLD[0]!)]]),
    });
    const authority = binding.modulePackets!;
    let packet: AuthorizedModulePacket | undefined;
    await moduleDatabaseCapabilityCall({
      version: "old",
      collectionGeneration: "old",
      route: {
        envelope: {
          name: "read",
          effects: [{ kind: "reads", subject: "db.*", tier: "envelope" }],
        },
      },
      serverTableEntities: authority.serverTableEntities,
      insertPreparation: createModuleInsertPreparation({
        mutationId: "snapshot",
        entities: OLD,
        serverTableEntities: authority.serverTableEntities,
      }),
      moduleAuthority: authority.moduleAuthority,
      query: (authorized) => {
        packet = authorized;
        return [];
      },
    })(
      ["db", "query"],
      admitWorkerDatabasePacketArgs(
        ["db", "query"],
        [
          {
            sql: `select "id", "title" from "todo"`,
            params: [],
            method: "execute",
            reach: { reads: ["public.todo"], writes: [] },
            operation: { kind: "select", metadataKind: "select" },
            ...dialect,
          },
        ],
        true,
      ),
    );
    return {
      binder: binding.snapshotBinder,
      read: (bound: Awaited<ReturnType<typeof binding.snapshotBinder.bind>>) =>
        bound.executeAuthorized!(packet!),
      fresh: () =>
        database
          .port()
          .readSnapshot(async (session) =>
            (await binding.snapshotBinder.bind(session)).executeAuthorized!(packet!),
          ),
    };
  }
  const SUPERSEDED = {
    code: "KST_SHAPE_CHANGED_DURING_WRITE",
    repair: { params: { reason: "shape-superseded" } },
  };
  const ROW = [{ id: ID(1), title: "one" }];

  it("refuses a packet that names no dialect", async () => {
    const { database } = await twoConnections();
    await expect((await oldImage(database, {})).fresh()).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "collection-dialect-mismatch" } },
    });
  }, 60_000);

  it("that already read keeps its rows, and the next snapshot answers KST_SHAPE_CHANGED_DURING_WRITE", async () => {
    const { database, project } = await twoConnections();
    const image = await oldImage(database);
    const firstRead = deferred();
    let planned = false;
    // It reads throughout, because a snapshot left idle for a second is refused.
    const snapshotted = database.port().readSnapshot(async (session) => {
      const bound = await image.binder.bind(session);
      const reads = [await image.read(bound)];
      firstRead.resolve();
      while (!planned) {
        await pause(5);
        reads.push(await image.read(bound));
      }
      reads.push(await image.read(bound));
      return reads;
    });
    await firstRead.promise;
    await project.step(NEW, undefined, undefined, undefined, RENAME);
    planned = true;
    for (const rows of await snapshotted) expect(rows).toEqual(ROW);
    await expect(image.fresh()).rejects.toMatchObject(SUPERSEDED);
  }, 60_000);

  it("that had not read sees the new shape, and answers KST_SHAPE_CHANGED_DURING_WRITE", async () => {
    const { database, project } = await twoConnections();
    const image = await oldImage(database);
    const hold = deferred();
    const opening = deferred();
    const snapshotted = database.port().readSnapshot(async (session) => {
      opening.resolve();
      await hold.promise;
      return image.read(await image.binder.bind(session));
    });
    await opening.promise;
    await project.step(NEW, undefined, undefined, undefined, RENAME);
    hold.resolve();
    await expect(snapshotted).rejects.toMatchObject(SUPERSEDED);
  }, 60_000);
});

describe("accepted collection shape on sqlite", () => {
  const TOKEN = "collection-shape";
  const SOURCE = (joinName: string): string => `"use server";
import { collection, create, find } from "karst/db";
const Users = collection("users", {
  name: { type: "text", required: true },
  ${joinName}: { type: "join", collection: "tasks", on: "creator" },
});
const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  creator: { type: "relationship", collection: "users" },
});
export async function seedRows() {
  const user = await create({ collection: "users", data: { name: "Ada" } });
  const task = await create({ collection: "tasks", data: { title: "Build", creatorId: user.id } });
  return { userId: user.id, taskId: task.id };
}
export async function inspectRows() {
  return find({ collection: "users", select: {
    id: true, name: true, ${joinName}: { select: { id: true, title: true } },
  } });
}
`;
  const REFERENCE_SOURCE = (extra: string): string => `"use server";
import { collection } from "karst/db";
const Users = collection("users", {
  name: { type: "text" },
  workItems: { type: "join", collection: "tasks", on: "creator" },
});
const Teams = collection("teams", { name: { type: "text" } });
const Tasks = collection("tasks", {
  title: { type: "text" },
  creator: { type: "relationship", collection: "users" },
  ${extra}
});
export function shapeProbe() { return true; }
`;
  const artifactOf = async (source: string, tenantId: string): Promise<VersionArtifact> => {
    const project = await deriveProject([{ path: "app/main.ts", source }]);
    const file = project.files[0]!;
    return buildPartitionedVersionArtifact({
      project,
      tenantId,
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: file.imports, modulePath: file.path },
    });
  };

  it("projects added, removed and retargeted references into types and Kit's plan", async () => {
    const artifacts = await Promise.all(
      [
        'owner: { type: "relationship", collection: "users" },',
        'owner: { type: "relationship", collection: "users" }, reviewer: { type: "relationship", collection: "users" },',
        "",
        'owner: { type: "relationship", collection: "teams" },',
      ].map((extra) => artifactOf(REFERENCE_SOURCE(extra), "collection-reference")),
    );
    const projections = artifacts.map((artifact) => projectShape(artifact.entities ?? []));
    expect(emitCollectionDts(projections[1]!.collectionFacts, { topicNames: [] })).toContain(
      '"reviewer"',
    );
    const database = await openTestEngineDatabase("sqlite", { hostTables: true });
    cleanups.push(() => database.close());
    await createShapeDatabaseTransactionBinding(database.port, projections[0]!).bootstrap();
    const apply = (ddl: string) =>
      database.hostPort.transaction(
        async (session) => {
          for (const statement of splitDatabaseSqlStatements(ddl)) {
            await session.execute({ sql: statement, params: [], result: "rows" });
          }
        },
        { foreignKeys: "checked-at-commit" },
      );
    const columns = async (): Promise<string[]> =>
      (await database.query(`select name from pragma_table_xinfo('tasks') order by name`)).rows.map(
        (row) => String(row.name),
      );
    expect(await columns()).toContain("ownerId");
    await apply(
      await renderApprovedSqliteDiff({
        before: projections[0]!,
        after: projections[1]!,
        hints: [],
      }),
    );
    expect(await columns()).toContain("reviewerId");
    // Dropping a column with a foreign key is Kit's rebuild, the only plan that creates a table it
    // renames. The table it leaves must verify.
    const rebuild = await renderApprovedSqliteDiff({
      before: projections[1]!,
      after: projections[2]!,
      hints: [
        { kind: "drop-column", schema: "public", table: "tasks", column: "ownerId" },
        { kind: "drop-column", schema: "public", table: "tasks", column: "reviewerId" },
      ],
    });
    expect(rebuild).toContain("__new_tasks");
    await apply(rebuild);
    expect(await columns()).not.toContain("ownerId");
    expect(await columns()).not.toContain("reviewerId");
    await verifyProjection(database, projections[2]!);
    await apply(
      await renderApprovedSqliteDiff({
        before: projections[2]!,
        after: projections[3]!,
        hints: [],
      }),
    );
    expect(await columns()).toContain("ownerId");
    const targets = await database.query(`select "table" from pragma_foreign_key_list('tasks')`);
    expect(targets.rows.map((row) => row.table)).toContain("teams");
    await verifyProjection(database, projections[3]!);
  }, 120_000);

  const verifyProjection = (
    database: TestEngineDatabase,
    projection: ReturnType<typeof projectShape>,
  ) =>
    database.hostPort.transaction((session) =>
      engine.verifyTables(
        {
          async query(sql, values = []) {
            const result = await session.execute({ sql, params: values as never, result: "rows" });
            return { rows: result.rows as Array<Record<string, unknown>> };
          },
        },
        engine.kitTables(projection) as never,
      ),
    );

  it("renames a reverse join with no plan and serves it across a restart", async () => {
    const tenantId = "collection-shape-sqlite";
    const [initial, renamed] = await Promise.all([
      artifactOf(SOURCE("createdTasks"), tenantId),
      artifactOf(SOURCE("workItems"), tenantId),
    ]);
    const initialShape = projectShape(initial!.entities ?? []);
    const renamedShape = projectShape(renamed!.entities ?? []);
    await expect(
      renderApprovedSqliteDiff({ before: initialShape, after: renamedShape, hints: [] }),
    ).resolves.toBe("");
    expect(initial!.serverCollectionFacts?.generation).not.toBe(
      renamed!.serverCollectionFacts?.generation,
    );

    const root = await mkdtemp(join(tmpdir(), "karst-collection-shape-sqlite-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const database = await openTestEngineDatabase("sqlite", { hostTables: true });
    cleanups.push(() => database.close());
    await createShapeDatabaseTransactionBinding(database.port, initialShape).bootstrap();
    const store = new FsArtifactStore(root);
    await store.publish(initial!);
    await store.publish(renamed!);
    let host!: ServerHost;
    const start = async (): Promise<void> => {
      host = new ServerHost({
        tenantId,
        artifactRoot: root,
        port: 0,
        pg: {} as HostConfig["pg"],
        authToken: TOKEN,
        applicationDatabasePort: database.port,
        databaseEngine: "sqlite",
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      });
      const started = host;
      cleanups.push(() => started.close());
      await started.listen();
    };
    const call = async (route: string): Promise<any> => {
      const response = await fetch(`http://127.0.0.1:${host.port()}/app/main.ts/${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: "{}",
      });
      const body = await response.json();
      expect({ status: response.status, body }, route).toMatchObject({
        status: 200,
        body: { ok: true },
      });
      return body.value;
    };
    await start();
    await host.activate(initial!.v);
    const seeded = await call("seedRows");
    expect(await call("inspectRows")).toEqual([
      {
        id: seeded.userId,
        name: "Ada",
        createdTasks: [{ id: seeded.taskId, title: "Build" }],
      },
    ]);
    await host.activate(renamed!.v);
    expect(await call("inspectRows")).toMatchObject([
      { workItems: [{ id: seeded.taskId, title: "Build" }] },
    ]);
    await host.close();
    await start();
    await host.activate(renamed!.v);
    expect((await call("inspectRows"))[0].workItems).toEqual([
      { id: seeded.taskId, title: "Build" },
    ]);
  }, 180_000);
});

describe("the change journal on sqlite", () => {
  const JOURNAL = "journal";
  const STREAM = "stream";
  const fixture = async (projection = projectShape([])) => {
    const database = await openTestEngineDatabase("sqlite", { hostTables: true });
    cleanups.push(() => database.close());
    await createShapeDatabaseTransactionBinding(database.port, projection).bootstrap();
    return database;
  };
  const bind = <T>(
    database: TestEngineDatabase,
    work: (physical: PhysicalDatabase) => Promise<T>,
  ) =>
    database.port.transaction(async (session) =>
      work(await createPhysicalDatabaseBinder(projectShape([])).bind(session)),
    );

  it("rolls a project row and its facts back in the owning transaction", async () => {
    const projection = projectShape([entity("Task", { title: S })]);
    const database = await fixture(projection);
    const binder = createPhysicalDatabaseBinder(projection);
    await bind(database, (physical) => physical.initializeChangeJournal(JOURNAL, STREAM));
    const refusal = new Error("rollback the action");
    await expect(
      database.port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.insertEntity("Task", { id: ID(1), title: "lost" });
        await physical.appendChangeFacts(JOURNAL, [{ kind: "row", table: "task" }]);
        throw refusal;
      }),
    ).rejects.toBe(refusal);
    await expect(
      database.port.readSnapshot(async (session) =>
        (await binder.bind(session)).selectEntityById("Task", ID(1)),
      ),
    ).resolves.toBeUndefined();
    await expect(
      bind(database, (physical) => physical.readChangeJournalHead(JOURNAL)),
    ).resolves.toEqual({
      head: changeCursor(STREAM, "0"),
      floor: changeCursor(STREAM, "0"),
    });
  });

  it("retains a committed fact when the file reopens", async () => {
    const database = await opened();
    const binder = createPhysicalDatabaseBinder(projectShape([]));
    await createShapeDatabaseTransactionBinding(database.port(), projectShape([])).bootstrap();
    const run = <T>(work: (physical: PhysicalDatabase) => Promise<T>) =>
      database.port().transaction(async (session) => work(await binder.bind(session)));
    await run(async (physical) => {
      await physical.initializeChangeJournal(JOURNAL, STREAM);
      await physical.appendChangeFacts(JOURNAL, [{ kind: "row", table: "task" }]);
    });
    await database.restart();
    await expect(
      run((physical) => physical.scanChangeFacts(JOURNAL, changeCursor(STREAM, "0"))),
    ).resolves.toMatchObject({
      type: "incremental",
      head: { streamId: STREAM, position: "1" },
      groups: [{ facts: [{ kind: "row", table: "task" }] }],
    });
  });

  it("refuses stale or future compaction cursors without deleting a group", async () => {
    const database = await fixture();
    const cursor = await bind(database, async (physical) => {
      await physical.initializeChangeJournal(JOURNAL, STREAM);
      return physical.appendChangeFacts(JOURNAL, [{ kind: "row", table: "task" }]);
    });
    await expect(
      bind(database, (physical) =>
        physical.compactChangeFactsThrough(JOURNAL, changeCursor("stale", cursor.position)),
      ),
    ).rejects.toMatchObject({
      repair: { params: { reason: "change-journal-incarnation-mismatch" } },
    });
    await expect(
      bind(database, (physical) =>
        physical.compactChangeFactsThrough(JOURNAL, changeCursor(STREAM, "2")),
      ),
    ).rejects.toMatchObject({
      repair: { params: { reason: "change-journal-compaction-refused" } },
    });
    await expect(
      bind(database, (physical) => physical.scanChangeFacts(JOURNAL, changeCursor(STREAM, "0"))),
    ).resolves.toMatchObject({ type: "incremental", groups: [{ cursor }] });
  });

  it("selects a full snapshot when a valid reader cursor is ahead of the head", async () => {
    const database = await fixture();
    await bind(database, (physical) => physical.initializeChangeJournal(JOURNAL, STREAM));
    await expect(
      bind(database, (physical) => physical.scanChangeFacts(JOURNAL, changeCursor(STREAM, "1"))),
    ).resolves.toEqual({
      type: "full-snapshot",
      reason: "gap",
      head: changeCursor(STREAM, "0"),
      floor: changeCursor(STREAM, "0"),
    });
  });

  it("refuses to compact a missing or malformed cursor group", async () => {
    const database = await fixture();
    const first = await bind(database, async (physical) => {
      await physical.initializeChangeJournal(JOURNAL, STREAM);
      return physical.appendChangeFacts(JOURNAL, [{ kind: "row", table: "first" }]);
    });
    const second = await bind(database, (physical) =>
      physical.appendChangeFacts(JOURNAL, [
        { kind: "row", table: "second" },
        { kind: "shape", scope: "project" },
      ]),
    );
    const refused = { repair: { params: { reason: "change-journal-compaction-refused" } } };
    await database.query(`delete from karst_change_facts where position = $1`, [first.position]);
    await expect(
      bind(database, (physical) => physical.compactChangeFactsThrough(JOURNAL, second)),
    ).rejects.toMatchObject(refused);
    await database.query(
      `insert into karst_change_facts ("streamId", incarnation, position, ordinal, kind, scope)
       values ($1, $2, $3, 0, 'row', 'first')`,
      [JOURNAL, STREAM, first.position],
    );
    await database.query(
      `update karst_change_facts set ordinal = 2 where position = $1 and ordinal = 1`,
      [second.position],
    );
    await expect(
      bind(database, (physical) => physical.compactChangeFactsThrough(JOURNAL, second)),
    ).rejects.toMatchObject(refused);
    await expect(
      bind(database, (physical) => physical.readChangeJournalHead(JOURNAL)),
    ).resolves.toMatchObject({ floor: changeCursor(STREAM, "0") });
  });
});
