import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";

import { projectShape } from "@karst/db/shape";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  claimApplicationAssemblyDatabaseSession,
  readDatabaseVehicleFailure,
  type DatabaseSession,
} from "../src/database-port.js";
import { databaseBusyFault } from "../src/physical-database.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import {
  openSqliteDatabaseSource,
  SQLITE_BOOT_DDL,
  SQLITE_DATABASE_APPLICATION_ID,
  SQLITE_DATABASE_FORMAT,
  type SqliteDatabaseSource,
} from "../src/sqlite-database.js";

const CHILD = join(import.meta.dirname, "fixtures/sqlite-database-child.ts");

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const insertItem = (session: Pick<DatabaseSession, "execute">, id: string) =>
  session.execute({
    sql: "insert into item (id) values ($1)",
    params: [id],
    result: "affected-rows",
  });
const selectItems = { sql: "select id from item order by id", params: [], result: "rows" } as const;
const ITEM_DDL = "create table if not exists item (id text primary key)";

let root: string;
let opened: SqliteDatabaseSource[] = [];
let databases = 0;
const children: ChildProcess[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-sqlite-"));
});
afterEach(() => {
  for (const source of opened) source.close();
  opened = [];
  for (const child of children.splice(0)) child.kill("SIGKILL");
});
afterAll(() => rm(root, { recursive: true, force: true }));

const freshPath = () => join(root, `database-${(databases += 1)}.sqlite`);

describe("the file's identity", () => {
  const identity = (path: string) => {
    const direct = new DatabaseSync(path, { timeout: 0 });
    try {
      return [
        (direct.prepare("PRAGMA application_id").get() as { application_id: number })
          .application_id,
        (direct.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      ];
    } finally {
      direct.close();
    }
  };
  const refusal = (path: string, reason: "foreign" | "other-project" | "format") => ({
    code: "KST_SQLITE_FILE_REFUSED",
    fault: "system",
    repair: { id: "replace-sqlite-database-file", params: { path, reason } },
  });
  const opening = (path: string) =>
    openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path,
      bootDdl: ITEM_DDL,
      busyRetryLimitMs: 0,
    });

  it("claims a new file, and opens its own file again", async () => {
    const path = freshPath();
    (await opening(path)).close();
    expect(identity(path)).toEqual([SQLITE_DATABASE_APPLICATION_ID, SQLITE_DATABASE_FORMAT]);
    const again = await opening(path);
    await again.port.transaction((session) => insertItem(session, "a"));
    again.close();
  });

  it("claims an empty file", async () => {
    const path = freshPath();
    await writeFile(path, "");
    (await opening(path)).close();
    expect(identity(path)).toEqual([SQLITE_DATABASE_APPLICATION_ID, SQLITE_DATABASE_FORMAT]);
  });

  it("refuses a file another program wrote, and changes nothing in it", async () => {
    const path = freshPath();
    const direct = new DatabaseSync(path);
    direct.exec("create table theirs (id integer)");
    direct.close();
    const before = await readFile(path);
    await expect(opening(path)).rejects.toMatchObject(refusal(path, "foreign"));
    expect(await readFile(path)).toEqual(before);
    expect(identity(path)).toEqual([0, 0]);
  });

  it("refuses another project's file, and changes nothing in it", async () => {
    const path = freshPath();
    (await opening(path)).close();
    const before = await readFile(path);
    await expect(
      openSqliteDatabaseSource({ projectInstanceId: "another-project", path, bootDdl: ITEM_DDL }),
    ).rejects.toMatchObject({
      ...refusal(path, "other-project"),
      message: expect.stringContaining("belongs to another Karst project"),
    });
    expect(await readFile(path)).toEqual(before);
    // Its own project still opens it.
    (await opening(path)).close();
  });

  it("refuses a Karst file that names no project", async () => {
    const path = freshPath();
    (await opening(path)).close();
    const direct = new DatabaseSync(path);
    direct.exec("delete from karst_control where key = 'project-instance'");
    direct.close();
    await expect(opening(path)).rejects.toMatchObject(refusal(path, "foreign"));
  });

  it("refuses a file with another application id", async () => {
    const path = freshPath();
    const direct = new DatabaseSync(path);
    direct.exec("PRAGMA application_id=7");
    direct.close();
    await expect(opening(path)).rejects.toMatchObject(refusal(path, "foreign"));
  });

  it("refuses a file that is not a database", async () => {
    const path = freshPath();
    await writeFile(
      path,
      "this is not a database, and it is long enough to read a header from".repeat(4),
    );
    await expect(opening(path)).rejects.toMatchObject(refusal(path, "foreign"));
  });

  it("refuses a format this host does not read", async () => {
    const path = freshPath();
    (await opening(path)).close();
    const direct = new DatabaseSync(path);
    direct.exec(`PRAGMA user_version=${SQLITE_DATABASE_FORMAT + 1}`);
    direct.close();
    await expect(opening(path)).rejects.toMatchObject(refusal(path, "format"));
  });

  it("puts every object of a host's database under the reserved prefix", async () => {
    const path = freshPath();
    (
      await openSqliteDatabaseSource({
        projectInstanceId: "test-project",
        path,
        bootDdl: SQLITE_BOOT_DDL,
      })
    ).close();
    const source = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path,
      bootDdl: SQLITE_BOOT_DDL,
    });
    await createShapeDatabaseTransactionBinding(source.port, projectShape([])).bootstrap();
    source.close();
    const direct = new DatabaseSync(path);
    const names = direct
      .prepare("select name from sqlite_master where name not like 'sqlite_%'")
      .all()
      .map((row) => (row as { name: string }).name);
    direct.close();
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => !name.startsWith("karst_"))).toEqual([]);
  });
});
async function open(path = freshPath(), bootDdl = ITEM_DDL, busyRetryLimitMs?: number) {
  const source = await openSqliteDatabaseSource({
    projectInstanceId: "test-project",
    path,
    bootDdl,
    ...(busyRetryLimitMs === undefined ? {} : { busyRetryLimitMs }),
  });
  opened.push(source);
  return { path, source };
}
const committed = (path: string) => {
  const direct = new DatabaseSync(path, { timeout: 0 });
  try {
    return direct
      .prepare("select id from item order by id")
      .all()
      .map((row) => row.id);
  } finally {
    direct.close();
  }
};

function spawnChild(args: readonly string[]) {
  const child = spawn(process.execPath, ["--import", "tsx", CHILD, ...args], {
    cwd: join(import.meta.dirname, ".."),
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.push(child);
  return { child, lines: createInterface({ input: child.stdout })[Symbol.asyncIterator]() };
}

describe("binding", () => {
  const value = async (
    source: SqliteDatabaseSource,
    sql: string,
    params: readonly never[] | unknown[],
  ) => (await source.port.readStatement({ sql, params: params as never, result: "rows" })).rows[0];

  it("binds $n and ? and refuses a count that does not match, which SQLite would bind as NULL", async () => {
    const { source } = await open();
    await expect(value(source, "select $2 as b, $1 as a", ["x", "y"])).resolves.toEqual({
      b: "y",
      a: "x",
    });
    await expect(value(source, "select $1 as a, $1 as again", ["x"])).resolves.toEqual({
      a: "x",
      again: "x",
    });
    await expect(value(source, "select ? as a, ? as b", ["x", "y"])).resolves.toEqual({
      a: "x",
      b: "y",
    });
    await expect(value(source, "select '$1 ? -- ' as a /* $9 */ -- ?", [])).resolves.toEqual({
      a: "$1 ? -- ",
    });
    for (const [sql, params] of [
      ["select $1 as a, $2 as b", ["x"]],
      ["select $1 as a", ["x", "y"]],
      ["select $2 as a", ["x"]],
      ["select ? as a", []],
      ["select ? as a, $1 as b", ["x"]],
      ["select :name as a", ["x"]],
      ["select ?1 as a", ["x"]],
    ] as const) {
      await expect(value(source, sql, [...params])).rejects.toMatchObject({
        kind: "statement-malformed",
      });
    }
  });

  it("binds a safe integer as INTEGER, a bigint unstringified, and a boolean as 0 or 1", async () => {
    const { source } = await open();
    await source.port.transaction(async (session) => {
      await session.execute({
        sql: "create table typed (t text, b integer)",
        params: [],
        result: "rows",
      });
      await session.execute({
        sql: "insert into typed (t, b) values ($1, $2)",
        params: [42, 9_007_199_254_740_993n],
        result: "affected-rows",
      });
    });
    const typeOf = (parameter: unknown) => value(source, "select typeof($1) as type", [parameter]);
    await expect(typeOf(42)).resolves.toEqual({ type: "integer" });
    await expect(typeOf(1.5)).resolves.toEqual({ type: "real" });
    await expect(typeOf(10n)).resolves.toEqual({ type: "integer" });
    await expect(typeOf(true)).resolves.toEqual({ type: "integer" });
    await expect(value(source, "select $1 as yes, $2 as no", [true, false])).resolves.toEqual({
      yes: 1,
      no: 0,
    });
    await expect(value(source, "select t, cast(b as text) as b from typed", [])).resolves.toEqual({
      t: "42",
      b: "9007199254740993",
    });
  });

  it("answers a coded fault for an integer too large to read as a number", async () => {
    const { source } = await open();
    const failure = await value(source, "select $1 as big", [9_007_199_254_740_993n]).catch(
      (error: unknown) => error,
    );
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "statement",
    });
  });

  it("refuses several statements, of which prepare would silently run the first", async () => {
    const { path, source } = await open();
    const several = {
      sql: "insert into item (id) values ('a'); insert into item (id) values ('b')",
      params: [],
      result: "affected-rows",
    } as const;
    await expect(
      source.port.transaction((session) => session.execute(several)),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
    await expect(
      source.port.readStatement({ sql: "select 1; select 2", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
    await source.port.transaction((session) =>
      session.execute({ sql: "insert into item (id) values ('c');", params: [], result: "rows" }),
    );
    expect(committed(path)).toEqual(["c"]);
  });
});

describe("rowid conflicts", () => {
  it("classifies one on a table with no declared primary key as a unique failure", async () => {
    const { source } = await open(undefined, "create table bare (v text)");
    const failure = await source.port
      .transaction(async (session) => {
        const insert = {
          sql: "insert into bare (rowid, v) values (1, 'x')",
          params: [],
          result: "affected-rows",
        } as const;
        await session.execute(insert);
        await session.execute(insert);
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "unique-constraint",
      provider: "sqlite",
      operation: "statement",
      errcode: 2579,
    });
  });
});

describe("results", () => {
  it("copies null-prototype rows, and a column named __proto__ stays data", async () => {
    const { source } = await open();
    const { rows } = await source.port.readStatement({
      sql: 'select 1 as "__proto__", 2 as plain',
      params: [],
      result: "rows",
    });
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(rows[0], "__proto__")?.value).toBe(1);
  });

  it("counts this statement's changes, not the stale count a SELECT leaves", async () => {
    const { source } = await open();
    const counts = await source.port.transaction(async (session) => {
      const affected = (sql: string) =>
        session.execute({ sql, params: [], result: "affected-rows" });
      const inserted = await affected("insert into item (id) values ('a'), ('b')");
      const selected = await affected("select id from item");
      const missed = await affected("update item set id = 'c' where id = 'absent'");
      const returned = await affected("delete from item where id = 'a' returning id");
      return [inserted, selected, missed, returned];
    });
    expect(
      counts.map((count) => [count.rows.length, (count as { affectedRows: number }).affectedRows]),
    ).toEqual([
      [0, 2],
      [2, 0],
      [0, 0],
      [1, 1],
    ]);
  });
});

describe("one statement, by SQLite's tokens", () => {
  const affected = (sql: string, params: readonly string[] = []) =>
    ({ sql, params: [...params], result: "affected-rows" }) as const;

  // The Postgres lexer nests block comments and reads `$b$` as a dollar quote. SQLite does neither.
  it.each([
    ["commit", "/* /* */ commit; /* */"],
    ["rollback", "/* /* */ rollback; /* */"],
    ["begin", "/* /* */ begin; /* */"],
    ["savepoint", "/* /* */ savepoint own; /* */"],
    ["release", "/* /* */ release own; /* */"],
    ["end", "/* /* */ end; /* */"],
  ])("refuses %s hidden from the Postgres lexer, in a transaction", async (_word, hidden) => {
    const { path, source } = await open();
    await expect(
      source.port.transaction(async (session) => {
        await insertItem(session, "before");
        await session.execute(affected(hidden));
      }),
    ).rejects.toMatchObject({ kind: "transaction-control" });
    expect(committed(path)).toEqual([]);
  });

  it("refuses begin hidden from the Postgres lexer in readStatement, and the next transaction runs", async () => {
    const { path, source } = await open();
    await expect(
      source.port.readStatement({ sql: "/* /* */ begin; /* */", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "transaction-control" });
    await source.port.transaction((session) => insertItem(session, "next"));
    expect(committed(path)).toEqual(["next"]);
  });

  it.each([
    [
      "a nested-comment boundary",
      "insert into item (id) values ('one') /* /* */ ; insert into item (id) values ('two'); /* */",
    ],
    [
      "an identifier with dollars",
      "insert into item (id, a$b$c) values ('one', 'v'); insert into item (id) values ('two')",
    ],
    ["a NUL", "insert into item (id) values ('one')\0 insert into item (id) values ('two')"],
    ["an empty first statement", "; insert into item (id) values ('one')"],
    ["a second terminator", "insert into item (id) values ('one');;"],
  ])(
    "refuses a second statement after %s, which prepare would silently drop",
    async (_name, sql) => {
      const { path, source } = await open();
      await source.port.transaction((session) =>
        session.execute(affected("alter table item add column a$b$c text")),
      );
      await expect(
        source.port.transaction((session) => session.execute(affected(sql))),
      ).rejects.toMatchObject({ kind: "statement-malformed" });
      expect(committed(path)).toEqual([]);
    },
  );

  it("admits a terminator followed only by comments, and refuses a text with no statement", async () => {
    const { path, source } = await open();
    await source.port.transaction((session) =>
      session.execute(
        affected("insert into item (id) values ('a') ; -- done\n /* still done */ \n"),
      ),
    );
    expect(committed(path)).toEqual(["a"]);
    await expect(
      source.port.readStatement({ sql: "-- nothing", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
  });

  it.each([
    "pragma query_only=off",
    "/* c */ PRAGMA synchronous=off",
    "attach 'x' as x",
    "detach x",
  ])("refuses %s, which would change the connection", async (sql) => {
    const { source } = await open();
    await expect(
      source.hostPort.readStatement({ sql, params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
  });

  describe("when a statement slips past the lexer", () => {
    // Stands in for a lexer miss: the text the lexer admits becomes control SQL at `prepare`.
    const SLIP = "select 'slip' as slip";
    function slip(replacement: string) {
      const prepare = DatabaseSync.prototype.prepare;
      return vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
        this: DatabaseSync,
        sql: string,
      ) {
        return prepare.call(this, sql === SLIP ? replacement : sql);
      });
    }

    it("ends a session whose statement committed, and nothing later lands", async () => {
      const { path, source } = await open();
      const spy = slip("commit");
      try {
        let later: unknown;
        const failure = await source.port
          .transaction(async (session) => {
            await insertItem(session, "before");
            await session.execute({ sql: SLIP, params: [], result: "rows" }).catch(() => undefined);
            later = await insertItem(session, "after").catch((error: unknown) => error);
          })
          .catch((error: unknown) => error);
        expect(readDatabaseVehicleFailure(failure)).toEqual({
          kind: "vehicle-fault",
          provider: "sqlite",
          operation: "commit",
        });
        expect(later).toMatchObject({ kind: "transaction-control" });
        expect(committed(path)).toEqual(["before"]);
      } finally {
        spy.mockRestore();
      }
      await source.port.transaction((session) => insertItem(session, "next"));
      expect(committed(path)).toEqual(["before", "next"]);
    });

    it("rolls back a transaction a read left open, and the next transaction runs", async () => {
      const { path, source } = await open();
      const spy = slip("begin");
      try {
        await expect(
          source.port.readStatement({ sql: SLIP, params: [], result: "rows" }),
        ).rejects.toMatchObject({ kind: "transaction-control" });
      } finally {
        spy.mockRestore();
      }
      await source.port.transaction((session) => insertItem(session, "next"));
      expect(committed(path)).toEqual(["next"]);
    });
  });
});

describe("a statement that fails after it wrote", () => {
  const big = 2n ** 60n;
  const insertBig = {
    sql: "insert into big (v) values ($1) returning v",
    params: [big],
    result: "affected-rows",
  } as const;

  it("goes terminal, so a caller that catches the failure commits nothing", async () => {
    const { path, source } = await open(undefined, `${ITEM_DDL}; create table big (v integer)`);
    const failure = await source.port
      .transaction(async (session) => {
        await insertItem(session, "kept-with-it");
        await session.execute(insertBig).catch(() => undefined);
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "commit",
    });
    expect(committed(path)).toEqual([]);
    const direct = new DatabaseSync(path, { timeout: 0 });
    expect(direct.prepare("select count(*) as rows from big").get()).toEqual(
      expect.objectContaining({ rows: 0 }),
    );
    direct.close();
    // The rollback released the lock and left no transaction for the next `BEGIN` to trip on.
    await source.port.transaction((session) => insertItem(session, "next"));
    expect(committed(path)).toEqual(["next"]);
  });

  it("stays usable after a port refusal or a SQL failure, which wrote nothing", async () => {
    const { path, source } = await open();
    await source.port.transaction(async (session) => {
      await insertItem(session, "a");
      await expect(
        session.execute({ sql: "select $1 as a", params: [], result: "rows" }),
      ).rejects.toMatchObject({ kind: "statement-malformed" });
      await expect(insertItem(session, "a")).rejects.toBeDefined();
      await insertItem(session, "b");
    });
    expect(committed(path)).toEqual(["a", "b"]);
  });

  it("clears the write-lock proof after a terminal transaction", async () => {
    const { source } = await open(undefined, `${ITEM_DDL}; create table big (v integer)`);
    const proof = {
      sql: "select karst_write_transaction() as lock",
      params: [],
      result: "rows",
    } as const;
    let held: unknown;
    await source.port
      .transaction(async (session) => {
        held = (await session.execute(proof)).rows[0];
        await session.execute(insertBig).catch(() => undefined);
      })
      .catch(() => undefined);
    expect(held).toEqual({ lock: expect.any(String) });
    await expect(source.port.readStatement(proof)).resolves.toMatchObject({
      rows: [{ lock: null }],
    });
    const next = await source.port.transaction((session) => session.execute(proof));
    expect(next.rows[0]).toEqual({ lock: expect.any(String) });
    expect(next.rows[0]).not.toEqual(held);
  });
});

describe("one queue for port and hostPort", () => {
  it("keeps a hostPort write out of a port transaction that rolls back", async () => {
    const { path, source } = await open();
    const entered = deferred();
    const finish = deferred();
    const held = source.port.transaction(async (session) => {
      await insertItem(session, "lost");
      entered.resolve();
      await finish.promise;
      throw new Error("roll back");
    });
    await entered.promise;
    let wrote = false;
    const host = source.hostPort
      .transaction((session) => insertItem(session, "kept"))
      .then(() => {
        wrote = true;
      });
    const read = source.hostPort.readStatement(selectItems);
    await pause(20);
    expect(wrote).toBe(false);
    finish.resolve();
    await expect(held).rejects.toThrow("roll back");
    await host;
    await expect(read).resolves.toMatchObject({ rows: [{ id: "kept" }] });
    expect(committed(path)).toEqual(["kept"]);
  });
});

describe("transaction end", () => {
  it("ends the session when SQLite rolled the transaction back, with no later autocommit", async () => {
    const { path, source } = await open();
    await source.port.transaction((session) => insertItem(session, "taken"));
    let savepointRefusal: unknown;
    const failure = await source.port
      .transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        await insertItem(executor, "lost");
        await executor
          .execute({
            sql: "insert or rollback into item (id) values ('taken')",
            params: [],
            result: "affected-rows",
          })
          .catch(() => undefined);
        await insertItem(executor, "late").catch(() => undefined);
        savepointRefusal = await executor.operationSavepoint().catch((error: unknown) => error);
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({ kind: "unique-constraint" });
    expect(readDatabaseVehicleFailure(savepointRefusal)).toBeDefined();
    expect(committed(path)).toEqual(["taken"]);
    await source.port.transaction((session) => insertItem(session, "next"));
    expect(committed(path)).toEqual(["next", "taken"]);
  });

  it("rolls back after a failed COMMIT, which leaves the transaction open and the lock held", async () => {
    const { path, source } = await open();
    const other = await open(path);
    await source.port.transaction(async (session) => {
      await session.execute({
        sql: `create table deferred_child (
          parent text references item(id) deferrable initially deferred
        )`,
        params: [],
        result: "rows",
      });
    });
    const failure = await source.port
      .transaction((session) =>
        session.execute({
          sql: "insert into deferred_child (parent) values ('absent')",
          params: [],
          result: "affected-rows",
        }),
      )
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "foreign-key-constraint",
      provider: "sqlite",
      operation: "commit",
      errcode: 787,
    });
    // The other connection gets the lock at once, and this one starts a new transaction.
    await other.source.port.transaction((session) => insertItem(session, "other"));
    await source.port.transaction((session) => insertItem(session, "same"));
    expect(committed(path)).toEqual(["other", "same"]);
  });

  it.each(["returns", "throws", "is aborted"])(
    "resets query_only when a snapshot %s, so the next write succeeds",
    async (ending) => {
      const { path, source } = await open();
      const abort = new AbortController();
      await source.port
        .readSnapshot(async (session) => {
          await session.execute(selectItems);
          if (ending === "throws") throw new Error("stop");
          if (ending === "is aborted") {
            abort.abort();
            await pause(5);
          }
        }, abort.signal)
        .catch(() => undefined);
      await source.port.transaction((session) => insertItem(session, "kept"));
      expect(committed(path)).toEqual(["kept"]);
    },
  );

  it("keeps a statement waiting to yield out of the connection once its snapshot was abandoned", async () => {
    const { path, source } = await open();
    const abort = new AbortController();
    const reading = source.port.readSnapshot(async (session) => {
      await session.execute(selectItems);
      // Pass the source's yield interval, so the next statement waits in `setImmediate`, behind
      // this abort by FIFO order.
      const start = performance.now();
      while (performance.now() - start < 8);
      setImmediate(() => abort.abort());
      return insertItem(session, "stray");
    }, abort.signal);
    expect(await reading.catch((error: unknown) => error)).toMatchObject({
      kind: "snapshot-cancelled",
    });
    await source.port.transaction(async () => undefined);
    await pause(5);
    expect(committed(path)).toEqual([]);
  });
});

describe("two connections", () => {
  async function holdLock(source: SqliteDatabaseSource) {
    const entered = deferred();
    const finish = deferred();
    const held = source.port.transaction(async (session) => {
      await insertItem(session, "holder");
      entered.resolve();
      await finish.promise;
    });
    await entered.promise;
    return { held, finish };
  }

  it("waits for a write lock held across an await with the event loop running, then succeeds", async () => {
    const first = await open();
    const second = await open(first.path);
    const { held, finish } = await holdLock(first.source);

    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    let wrote = false;
    const writing = second.source.port
      .transaction((session) => insertItem(session, "waiter"))
      .then(() => {
        wrote = true;
      });
    // The waiter's retries leave the holder's connection free to advance.
    await pause(60);
    expect(wrote).toBe(false);
    expect(ticks).toBeGreaterThan(5);
    finish.resolve();
    await held;
    await writing;
    clearInterval(timer);
    expect(committed(first.path)).toEqual(["holder", "waiter"]);
  });

  it("reads a snapshot and a statement while the other connection holds the lock", async () => {
    const first = await open();
    await first.source.port.transaction((session) => insertItem(session, "before"));
    const second = await open(first.path);
    const { held, finish } = await holdLock(first.source);
    await expect(
      second.source.port.readSnapshot((session) => session.execute(selectItems)),
    ).resolves.toMatchObject({ rows: [{ id: "before" }] });
    await expect(second.source.port.readStatement(selectItems)).resolves.toMatchObject({
      rows: [{ id: "before" }],
    });
    finish.resolve();
    await held;
  });

  it("answers a typed busy failure, which is KST_DATABASE_EXECUTION_FAILED, after the retry limit", async () => {
    const first = await open();
    const second = await open(first.path, ITEM_DDL, 30);
    const { held, finish } = await holdLock(first.source);
    let entered = false;
    const failure = await second.source.port
      .transaction(() => {
        entered = true;
      })
      .catch((error: unknown) => error);
    expect(entered).toBe(false);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "busy",
      provider: "sqlite",
      operation: "begin",
      errcode: 5,
    });
    expect(databaseBusyFault(failure)).toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    finish.resolve();
    await held;
  });

  it("loses a killed holder's writes and frees the lock", async () => {
    const { path, source } = await open();
    const { child, lines } = spawnChild(["hold", path]);
    expect((await lines.next()).value).toBe("held");

    let wrote = false;
    const writing = source.port
      .transaction((session) => insertItem(session, "survivor"))
      .then(() => {
        wrote = true;
      });
    await pause(30);
    expect(wrote).toBe(false);
    child.kill("SIGKILL");
    await once(child, "exit");
    await writing;
    expect(committed(path)).toEqual(["survivor"]);
  }, 30_000);
});

describe("opening", () => {
  it("runs WAL, normal synchronous, foreign keys and the journal limit", async () => {
    const { source } = await open();
    const read = async (name: string) =>
      (
        await source.hostPort.readStatement({
          sql: `select ${name} as value from pragma_${name}`,
          params: [],
          result: "rows",
        })
      ).rows[0];
    await expect(read("journal_mode")).resolves.toEqual({ value: "wal" });
    await expect(read("synchronous")).resolves.toEqual({ value: 1 });
    await expect(read("foreign_keys")).resolves.toEqual({ value: 1 });
    await expect(read("journal_size_limit")).resolves.toEqual({ value: 4_194_304 });
  });

  it("refuses a database that does not answer WAL", async () => {
    const failure = await open(":memory:").catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "connect",
    });
  });

  it("applies boot DDL once, and a later open takes no write lock", async () => {
    const first = await open();
    const { held, finish } = await (async () => {
      const entered = deferred();
      const release = deferred();
      const holding = first.source.port.transaction(async (session) => {
        await insertItem(session, "holder");
        entered.resolve();
        await release.promise;
      });
      await entered.promise;
      return { held: holding, finish: release };
    })();
    // A limit of 0: a contended open would fail, not wait.
    await open(first.path, ITEM_DDL, 0);
    finish.resolve();
    await held;
    expect(committed(first.path)).toEqual(["holder"]);
  });

  it("applies changed boot DDL once, and a failed apply leaves nothing and rejects", async () => {
    const { path, source } = await open();
    source.close();
    const changed = `${ITEM_DDL}; create table second (id integer)`;
    (await open(path, changed)).source.close();
    (await open(path, changed)).source.close();
    const direct = new DatabaseSync(path, { timeout: 0 });
    expect(
      direct.prepare("select name from sqlite_master where name = 'second'").all(),
    ).toHaveLength(1);
    const control = direct.prepare("select key from karst_control").all();
    expect(control.map((row) => row.key)).toEqual(["boot-ddl", "project-instance"]);
    direct.close();

    const failure = await open(path, "create table third (id integer); not sql").catch(
      (error: unknown) => error,
    );
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "connect",
      errcode: 1,
    });
    const after = new DatabaseSync(path, { timeout: 0 });
    expect(after.prepare("select name from sqlite_master where name = 'third'").all()).toEqual([]);
    after.close();
  });

  it("rejects with a connect failure when the file cannot open", async () => {
    const failure = await open(join(root, "absent", "database.sqlite")).catch(
      (error: unknown) => error,
    );
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "connect",
      errcode: 14,
    });
  });

  it("retries the whole open while a lock is held, without blocking the event loop", async () => {
    const path = freshPath();
    // A rollback-journal database under an exclusive lock fails `journal_mode=WAL` with errcode 5.
    const blocker = new DatabaseSync(path, { timeout: 0 });
    blocker.exec(
      `PRAGMA application_id=${SQLITE_DATABASE_APPLICATION_ID}; PRAGMA user_version=${SQLITE_DATABASE_FORMAT}; create table seed (id integer); create table karst_control (key text primary key not null, value) without rowid; insert into karst_control values ('project-instance', 'test-project'); begin exclusive`,
    );
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    const opening = open(path);
    await pause(40);
    expect(ticks).toBeGreaterThan(5);
    blocker.exec("commit");
    blocker.close();
    await opening;
    clearInterval(timer);
    expect(committed(path)).toEqual([]);

    const busyPath = freshPath();
    const held = new DatabaseSync(busyPath, { timeout: 0 });
    held.exec("create table seed (id integer); begin exclusive");
    const failure = await open(busyPath, ITEM_DDL, 20).catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "busy",
      provider: "sqlite",
      operation: "connect",
      errcode: 5,
    });
    held.close();
  });

  it("three processes opening together all succeed", async () => {
    const paths = Array.from({ length: 20 }, () => freshPath());
    const processes = [1, 2, 3].map(() => spawnChild(["open", ...paths]));
    for (const { lines } of processes) expect((await lines.next()).value).toBe("ready");
    for (const { child } of processes) child.stdin!.write("go\n");
    for (const { lines } of processes) expect((await lines.next()).value).toBe("done");
    for (const path of paths) expect(committed(path)).toHaveLength(3);
  }, 60_000);
});

describe("the event loop", () => {
  it("runs a timer during a long awaited loop, which microtasks alone would starve", async () => {
    const { source } = await open();
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    const start = performance.now();
    for (let index = 0; performance.now() - start < 50; index += 1) {
      await source.port.transaction((session) => insertItem(session, String(index)));
    }
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });

  it("runs a timer during many awaited statements in one transaction", async () => {
    const { source } = await open();
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 1);
    const start = performance.now();
    await source.port.transaction(async (session) => {
      while (performance.now() - start < 50) await session.execute(selectItems);
    });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});

describe("closing", () => {
  it("rolls back a held transaction, and its later statements and commit answer coded", async () => {
    const { path, source } = await open();
    const entered = deferred();
    const finish = deferred();
    let late: unknown;
    const held = source.port.transaction(async (session) => {
      await insertItem(session, "lost");
      entered.resolve();
      await finish.promise;
      late = await insertItem(session, "late").catch((error: unknown) => error);
    });
    await entered.promise;
    source.close();
    source.close();
    finish.resolve();
    const failure = await held.catch((error: unknown) => error);
    const closed = { kind: "vehicle-fault", provider: "sqlite" };
    expect(readDatabaseVehicleFailure(late)).toEqual({ ...closed, operation: "statement" });
    expect(readDatabaseVehicleFailure(failure)).toEqual({ ...closed, operation: "commit" });
    expect(committed(path)).toEqual([]);
  });

  it("answers coded when the holder only commits after the close, and refuses what was queued", async () => {
    const { source } = await open();
    const entered = deferred();
    const finish = deferred();
    const held = source.port.transaction(async () => {
      entered.resolve();
      await finish.promise;
    });
    await entered.promise;
    const queued = source.hostPort.readStatement(selectItems).catch((error: unknown) => error);
    source.close();
    finish.resolve();
    expect(readDatabaseVehicleFailure(await held.catch((error: unknown) => error))).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "commit",
    });
    expect(readDatabaseVehicleFailure(await queued)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "statement",
    });
  });

  it("answers coded when the callback throws after the close, reporting the callback's error", async () => {
    const { source } = await open();
    const failure = new Error("domain");
    await expect(
      source.port.transaction(() => {
        source.close();
        throw failure;
      }),
    ).rejects.toBe(failure);
  });

  it("stops a BEGIN retry at once and answers coded", async () => {
    const first = await open();
    const second = await open(first.path);
    const entered = deferred();
    const finish = deferred();
    const held = first.source.port.transaction(async (session) => {
      await insertItem(session, "holder");
      entered.resolve();
      await finish.promise;
    });
    await entered.promise;
    const waiting = second.source.port.transaction(() => "unreachable");
    await pause(20);
    second.source.close();
    const start = performance.now();
    expect(readDatabaseVehicleFailure(await waiting.catch((error: unknown) => error))).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "begin",
    });
    expect(performance.now() - start).toBeLessThan(1_000);
    finish.resolve();
    await held;
  });
});

describe("a lazy open of an absent file", () => {
  const lazy = async (path = freshPath(), bootDdl = SQLITE_BOOT_DDL) => {
    const source = await openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path,
      bootDdl,
      lazy: true,
    });
    opened.push(source);
    return { path, source };
  };
  const STAMP_SQL = `select
      (select application_id from pragma_application_id) as application,
      (select user_version from pragma_user_version) as format,
      (select group_concat(name, ',') from (
        select name from sqlite_master where type = 'table' order by name)) as tables,
      (select group_concat(key || '=' || value, ',') from (
        select key, value from karst_control order by key)) as control`;
  const stampOf = async (session: Pick<DatabaseSession, "execute">) =>
    (await session.execute({ sql: STAMP_SQL, params: [], result: "rows" })).rows[0];

  it("creates no file, and both snapshots read the stamped empty database the first write creates", async () => {
    const { path, source } = await lazy();
    const read = await source.port.readSnapshot(stampOf);
    const previewed = await source.port.previewSnapshot(
      { shapeLocks: [], temporary: ["create temp view note as select null as id where 0"] },
      async (session) => ({
        stamp: await stampOf(session),
        note: (await session.execute({ sql: "select id from note", params: [], result: "rows" }))
          .rows,
      }),
    );
    expect(existsSync(path)).toBe(false);
    const eager = await open(freshPath(), SQLITE_BOOT_DDL);
    const expected = await eager.source.port.readSnapshot(stampOf);
    expect(read).toEqual(expected);
    expect(previewed).toEqual({ stamp: expected, note: [] });
    expect(read).toMatchObject({
      application: SQLITE_DATABASE_APPLICATION_ID,
      format: SQLITE_DATABASE_FORMAT,
      control: expect.stringContaining("project-instance=test-project"),
    });
    // Boot DDL only: every table is Karst's.
    expect(String((read as { tables: string }).tables).split(",")).toSatisfy((names: string[]) =>
      names.every((name) => name.startsWith("karst_")),
    );
  });

  it("creates and stamps the file at the first transaction, and later reads see its rows", async () => {
    const { path, source } = await lazy(freshPath(), ITEM_DDL);
    await expect(source.port.readStatement(selectItems)).resolves.toMatchObject({ rows: [] });
    expect(existsSync(path)).toBe(false);
    await source.port.transaction((session) => insertItem(session, "a"));
    expect(existsSync(path)).toBe(true);
    expect(committed(path)).toEqual(["a"]);
    await expect(source.hostPort.readSnapshot(stampOf)).resolves.toMatchObject({
      application: SQLITE_DATABASE_APPLICATION_ID,
      format: SQLITE_DATABASE_FORMAT,
      control: expect.stringContaining("project-instance=test-project"),
    });
    await expect(source.port.readStatement(selectItems)).resolves.toMatchObject({
      rows: [{ id: "a" }],
    });
    // The file serves now: another connection's write is seen.
    const other = await open(path);
    await other.source.port.transaction((session) => insertItem(session, "b"));
    await expect(source.port.readStatement(selectItems)).resolves.toMatchObject({
      rows: [{ id: "a" }, { id: "b" }],
    });
  });

  it("reads the file once another connection created it, on each read path", async () => {
    const reads = {
      readStatement: async (source: SqliteDatabaseSource) =>
        (await source.port.readStatement(selectItems)).rows,
      readSnapshot: (source: SqliteDatabaseSource) =>
        source.port.readSnapshot(async (session) => (await session.execute(selectItems)).rows),
      previewSnapshot: (source: SqliteDatabaseSource) =>
        source.port.previewSnapshot(
          { shapeLocks: [], temporary: [] },
          async (session) => (await session.execute(selectItems)).rows,
        ),
    };
    for (const [name, read] of Object.entries(reads)) {
      const { path, source } = await lazy(freshPath(), ITEM_DDL);
      await expect(read(source), name).resolves.toEqual([]);
      const other = await open(path);
      await other.source.port.transaction((session) => insertItem(session, "theirs"));
      await expect(read(source), name).resolves.toEqual([{ id: "theirs" }]);
    }
  });

  it("refuses KST_SQLITE_FILE_REFUSED with its repair on every path when the file that appeared is not this project's", async () => {
    const refusal = (path: string, reason: "foreign" | "other-project") => ({
      code: "KST_SQLITE_FILE_REFUSED",
      fault: "system",
      repair: { id: "replace-sqlite-database-file", params: { path, reason } },
    });
    const { path, source } = await lazy(freshPath(), ITEM_DDL);
    const foreign = new DatabaseSync(path, { timeout: 0 });
    foreign.exec("create table theirs (id integer)");
    foreign.close();
    await expect(source.port.readStatement(selectItems)).rejects.toMatchObject(
      refusal(path, "foreign"),
    );
    await expect(
      source.port.readSnapshot((session) => session.execute(selectItems)),
    ).rejects.toMatchObject(refusal(path, "foreign"));
    await expect(
      source.port.previewSnapshot({ shapeLocks: [], temporary: [] }, (session) =>
        session.execute(selectItems),
      ),
    ).rejects.toMatchObject(refusal(path, "foreign"));
    await expect(source.hostPort.transaction(() => "unreachable")).rejects.toMatchObject(
      refusal(path, "foreign"),
    );

    const second = await lazy(freshPath(), ITEM_DDL);
    const other = await openSqliteDatabaseSource({
      projectInstanceId: "other-project",
      path: second.path,
      bootDdl: ITEM_DDL,
    });
    other.close();
    await expect(second.source.port.transaction(() => "unreachable")).rejects.toMatchObject(
      refusal(second.path, "other-project"),
    );
  });

  it("stops the file's open retry at close with a connect failure, and never opens the file", async () => {
    const { path, source } = await lazy(freshPath(), ITEM_DDL);
    // An exclusive lock on a rollback-journal file fails `journal_mode=WAL` with errcode 5.
    const blocker = new DatabaseSync(path, { timeout: 0 });
    blocker.exec(
      `PRAGMA application_id=${SQLITE_DATABASE_APPLICATION_ID}; PRAGMA user_version=${SQLITE_DATABASE_FORMAT}; create table karst_control (key text primary key not null, value) without rowid; insert into karst_control values ('project-instance', 'test-project'); begin exclusive`,
    );
    const writing = source.port.transaction((session) => insertItem(session, "late"));
    await pause(20);
    source.close();
    const start = performance.now();
    expect(readDatabaseVehicleFailure(await writing.catch((error: unknown) => error))).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "connect",
    });
    expect(performance.now() - start).toBeLessThan(1_000);
    blocker.exec("commit");
    // The open never got past the lock: the file is still in rollback-journal mode, with no item table.
    expect(blocker.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "delete" });
    expect(
      blocker.prepare("select name from sqlite_master where name = 'item'").get(),
    ).toBeUndefined();
    blocker.close();
  });

  it("leaves no file when closed before a write, and a later transaction answers coded", async () => {
    const { path, source } = await lazy();
    await source.port.readSnapshot(stampOf);
    source.close();
    expect(existsSync(path)).toBe(false);
    const failure = await source.port.transaction(() => "unreachable").catch((error) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "sqlite",
      operation: "begin",
    });
    expect(existsSync(path)).toBe(false);
  });
});

describe("the physical engine", () => {
  it("binds, and a database with no control tables has no activation", async () => {
    const { source } = await open();
    await expect(
      createShapeDatabaseTransactionBinding(source.port, projectShape([])).latestAcceptedActivation(
        "tenant",
      ),
    ).resolves.toBeNull();
  });
});
