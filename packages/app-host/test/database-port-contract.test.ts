import { projectShape } from "@karst/db/shape";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  DATABASE_STATEMENT_MAX_PARAM_BYTES,
  DATABASE_STATEMENT_MAX_PARAMS,
  DatabasePortRefusal,
  claimApplicationAssemblyDatabaseSession,
  claimDatabaseSession,
  readDatabaseVehicleFailure,
  type DatabaseSession,
} from "../src/database-port.js";
import {
  createApplicationPhysicalDatabaseBinder,
  createPhysicalDatabaseBinder,
  type ProjectPhysicalDatabase,
} from "../src/physical-database.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { checkPreviewTransaction } from "./fixtures/preview-transaction-contract.js";
import {
  TEST_ENGINES,
  openTestEngineDatabase,
  type TestEngineDatabase,
} from "./fixtures/test-engine.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const insertItem = (session: Pick<DatabaseSession, "execute">, id: string) =>
  session.execute({
    sql: "insert into item (id) values ($1)",
    params: [id],
    result: "affected-rows",
  });
const selectItems = { sql: "select id from item order by id", params: [], result: "rows" } as const;

describe.each(TEST_ENGINES)("the database port on %s", (engine) => {
  // PGlite and SQLite run one transaction at a time, so reads queue behind a held one.
  const serialized = engine !== "pg";
  let database: TestEngineDatabase;
  const ids = async () =>
    (await database.query("select id from item order by id")).rows.map((row) => row.id);

  beforeAll(async () => {
    database = await openTestEngineDatabase(engine);
  });
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.exec("drop table if exists item");
    await database.exec("create table item (id text primary key)");
  });

  it("commits when the callback returns, rolls back when it throws, and counts rows", async () => {
    const kept = await database.port.transaction(async (session) => {
      const inserted = await session.execute({
        sql: "insert into item (id) values ($1) returning id",
        params: ["kept"],
        result: "affected-rows",
      });
      const missed = await session.execute({
        sql: "update item set id = $1 where id = $2",
        params: ["a", "absent"],
        result: "affected-rows",
      });
      return { inserted, missed };
    });
    expect(kept.inserted).toEqual({
      kind: "affected-rows",
      rows: [{ id: "kept" }],
      affectedRows: 1,
    });
    expect(kept.missed).toEqual({ kind: "affected-rows", rows: [], affectedRows: 0 });
    expect(Object.getPrototypeOf(kept.inserted.rows[0])).toBe(Object.prototype);
    expect(Object.isFrozen(kept.inserted.rows[0])).toBe(true);

    await expect(
      database.port.transaction(async (session) => {
        await insertItem(session, "lost");
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await ids()).toEqual(["kept"]);
  });

  it("returns object and positional rows", async () => {
    await database.exec("insert into item (id) values ('a')");
    const results = await database.port.transaction(async (session) => ({
      object: await session.execute(selectItems),
      array: await session.execute({ ...selectItems, rowMode: "array" }),
    }));
    expect(results.object.rows).toEqual([{ id: "a" }]);
    expect(results.array.rows).toEqual([["a"]]);
  });

  it("refuses a nested transaction, across ports too", async () => {
    await database.port.transaction(async () => {
      await expect(database.port.transaction(() => "inner")).rejects.toMatchObject({
        kind: "nested-transaction",
      });
      await expect(database.hostPort.transaction(() => "inner")).rejects.toMatchObject({
        kind: "nested-transaction",
      });
    });
  });

  it("rolls back work when callback transaction control is refused", async () => {
    await expect(
      database.port.transaction(async (session) => {
        await insertItem(session, "lost");
        await session.execute({ sql: "/* hidden */ commit", params: [], result: "rows" });
      }),
    ).rejects.toMatchObject({ kind: "transaction-control" });
    await database.port.transaction((session) => insertItem(session, "kept"));
    expect(await ids()).toEqual(["kept"]);
  });

  it("keeps a released rollback boundary, undoes a failed one, and lets the outer transaction commit", async () => {
    const refusal = new Error("domain refusal");
    await database.port.transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      await executor.rollbackBoundary(() => insertItem(executor, "kept"));
      const observed = await executor
        .rollbackBoundary(async () => {
          await insertItem(executor, "lost");
          throw refusal;
        })
        .catch((error: unknown) => error);
      expect(observed).toBe(refusal);
      await insertItem(executor, "disposition");
    });
    expect(await ids()).toEqual(["disposition", "kept"]);
  });

  it("isolates a failed operation inside the boundary and keeps the transaction usable", async () => {
    await database.port.transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      await executor.rollbackBoundary(async () => {
        const kept = await executor.operationSavepoint();
        await insertItem(executor, "a");
        await kept.release();
        await expect(kept.release()).rejects.toMatchObject({
          kind: "settled-operation-savepoint",
        });
        const failed = await executor.operationSavepoint();
        await insertItem(executor, "b");
        await expect(insertItem(executor, "a")).rejects.toBeDefined();
        await failed.rollback();
        await expect(failed.rollback()).rejects.toMatchObject({
          kind: "settled-operation-savepoint",
        });
        await insertItem(executor, "c");
      });
      // A savepoint request from outside an open boundary's async scope is refused.
      const entered = deferred();
      const finish = deferred();
      const boundary = executor.rollbackBoundary(async () => {
        entered.resolve();
        await finish.promise;
      });
      await entered.promise;
      await expect(executor.operationSavepoint()).rejects.toMatchObject({
        kind: "rollback-boundary-scope",
      });
      finish.resolve();
      await boundary;
    });
    expect(await ids()).toEqual(["a", "c"]);
  });

  it("tracks an aborted transaction on Postgres, and SQLite never aborts one", async () => {
    await database.exec("insert into item (id) values ('taken')");
    const aborts = engine !== "sqlite";
    const seen: Record<string, boolean> = {};
    await database.port
      .transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        const fail = () => expect(insertItem(executor, "taken")).rejects.toBeDefined();
        // A refusal before any SQL leaves the transaction usable.
        await expect(
          executor.execute({
            sql: "select id from item",
            params: Array.from({ length: DATABASE_STATEMENT_MAX_PARAMS + 1 }, () => null),
            result: "rows",
          }),
        ).rejects.toBeInstanceOf(DatabasePortRefusal);
        seen.refused = executor.transactionAborted();
        await executor.rollbackBoundary(async () => {
          const operation = await executor.operationSavepoint();
          await fail();
          seen.inOperation = executor.transactionAborted();
          await operation.rollback();
          seen.afterOperationRollback = executor.transactionAborted();
        });
        await expect(
          executor.rollbackBoundary(async () => {
            await fail();
            seen.inBoundary = executor.transactionAborted();
            throw new Error("boundary failed");
          }),
        ).rejects.toThrow("boundary failed");
        seen.afterBoundaryRollback = executor.transactionAborted();
        // A release keeps the abort: only a rollback undoes the failed statement.
        const released = await executor.operationSavepoint();
        await fail();
        const release = released.release();
        await (aborts
          ? expect(release).rejects.toBeDefined()
          : expect(release).resolves.toBeUndefined());
        seen.afterRelease = executor.transactionAborted();
      })
      .catch(() => undefined);
    expect(seen).toEqual({
      refused: false,
      inOperation: aborts,
      afterOperationRollback: false,
      inBoundary: aborts,
      afterBoundaryRollback: false,
      afterRelease: aborts,
    });
  });

  it("opens a read-only snapshot that claims no boundary and refuses a write, and the next write succeeds", async () => {
    await database.port.readSnapshot((session, ...rest: unknown[]) => {
      // A preview's second session only: a runner binds every session it is given.
      expect(rest).toEqual([]);
      expect(() => claimApplicationAssemblyDatabaseSession(session)).toThrowError(
        expect.objectContaining({ kind: "rollback-boundary-read-snapshot" }),
      );
      const executor = claimDatabaseSession(session);
      expect("rollbackBoundary" in executor).toBe(false);
      return executor.execute(selectItems);
    });
    for (const sql of [
      "insert into item (id) values ('lost')",
      "create table forbidden (id text)",
    ]) {
      const failure = await database.port
        .readSnapshot((session) => session.execute({ sql, params: [], result: "rows" }))
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(failure)).toMatchObject({
        kind: "read-only-transaction",
        provider: engine,
        operation: "statement",
      });
    }
    await database.port.transaction((session) => insertItem(session, "kept"));
    expect(await ids()).toEqual(["kept"]);
  });

  // PGlite has no second connection to commit while the snapshot is open.
  it.skipIf(engine === "pglite")(
    "reads one snapshot while another connection commits",
    async () => {
      await database.exec("insert into item (id) values ('before')");
      const rows = await database.port.readSnapshot(async (session) => {
        const first = await session.execute(selectItems);
        await database.exec("insert into item (id) values ('after')");
        const second = await session.execute(selectItems);
        return [first.rows, second.rows];
      });
      expect(rows).toEqual([[{ id: "before" }], [{ id: "before" }]]);
      expect(await ids()).toEqual(["after", "before"]);
    },
  );

  it("lets other work finish while an open snapshot has run nothing", async () => {
    const entered = deferred();
    const release = deferred();
    const first = database.port.readSnapshot(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;
    await expect(
      database.port.readSnapshot((session) => session.execute(selectItems)),
    ).resolves.toEqual({ kind: "rows", rows: [] });
    release.resolve();
    await first;
  });

  it("ends a snapshot idle after a read, and the next write succeeds", async () => {
    const entered = deferred();
    const release = deferred();
    let lateRead: unknown;
    const idle = database.port.readSnapshot(async (session) => {
      await session.execute(selectItems);
      entered.resolve();
      await release.promise;
      lateRead = await session.execute(selectItems).catch((error: unknown) => error);
      return "stale";
    });
    await entered.promise;
    // Queued behind the snapshot on PGlite and SQLite until its idle timer ends it.
    await database.port.transaction((session) => insertItem(session, "kept"));
    release.resolve();
    if (serialized) {
      await expect(idle).rejects.toMatchObject({ kind: "snapshot-idle-timeout" });
      expect(lateRead).toMatchObject({ kind: "snapshot-idle-timeout" });
    } else {
      await expect(idle).resolves.toBe("stale");
    }
    expect(await ids()).toEqual(["kept"]);
    await database.port.transaction((session) => insertItem(session, "again"));
    expect(await ids()).toEqual(["again", "kept"]);
  });

  it("rolls back an aborted snapshot without waiting for its callback, and refuses its later reads", async () => {
    const abort = new AbortController();
    const entered = deferred();
    const release = deferred();
    let lateRead: unknown;
    const first = database.port.readSnapshot(async (session) => {
      await session.execute(selectItems);
      entered.resolve();
      await release.promise;
      lateRead = await session.execute(selectItems).catch((error: unknown) => error);
      return "stale";
    }, abort.signal);
    await entered.promise;
    abort.abort();
    await expect(first).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    await database.port.transaction((session) => insertItem(session, "kept"));
    release.resolve();
    await expect
      .poll(() => lateRead)
      .toMatchObject({ kind: serialized ? "snapshot-cancelled" : "settled-session" });
    await expect(
      database.port.readSnapshot(async () => "never", abort.signal),
    ).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    expect(await ids()).toEqual(["kept"]);
  });

  it("reads temporary views in a preview, refuses its writes, and rolls back on every path", () =>
    checkPreviewTransaction(database));

  it.runIf(serialized)("drops an aborted snapshot queued behind a held transaction", async () => {
    const held = deferred();
    const finish = deferred();
    const holder = database.port.transaction(async (session) => {
      await session.execute(selectItems);
      held.resolve();
      await finish.promise;
    });
    await held.promise;
    const abort = new AbortController();
    const queued = database.port.readSnapshot(
      (session) => session.execute(selectItems),
      abort.signal,
    );
    abort.abort();
    await expect(queued).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    finish.resolve();
    await holder;
  });

  it.runIf(serialized)(
    "asks a preview queued behind a held transaction to open only at its turn, and a refusal there sends nothing",
    async () => {
      const held = deferred();
      const finish = deferred();
      const holder = database.port.transaction(async (session) => {
        await session.execute(selectItems);
        held.resolve();
        await finish.promise;
      });
      await held.promise;
      const ran: string[] = [];
      const queued = database.port.previewSnapshot(
        {
          shapeLocks: [],
          temporary: [],
          opening: () => {
            ran.push("opening");
            throw new Error("a save is activating");
          },
          check: async (session) => {
            // The check's first statement waits for the turn.
            await session.execute(selectItems);
            ran.push("check");
          },
        },
        () => {
          ran.push("callback");
        },
      );
      void queued.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ran).toEqual([]);
      finish.resolve();
      await holder;
      await expect(queued).rejects.toThrow("a save is activating");
      expect(ran).toEqual(["opening"]);
      await expect(database.port.readStatement(selectItems)).resolves.toMatchObject({
        kind: "rows",
      });
    },
  );

  describe("readStatement", () => {
    it("reads with no transaction in both row modes, and fails typed with the next read unharmed", async () => {
      await database.exec("insert into item (id) values ('a')");
      await expect(database.port.readStatement(selectItems)).resolves.toEqual({
        kind: "rows",
        rows: [{ id: "a" }],
      });
      await expect(
        database.port.readStatement({ ...selectItems, rowMode: "array" }),
      ).resolves.toEqual({ kind: "rows", rows: [["a"]] });

      const missing = await database.port
        .readStatement({ sql: "select id from absent", params: [], result: "rows" })
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(missing)).toMatchObject({
        provider: engine,
        operation: "statement",
      });
      await expect(database.port.readStatement(selectItems)).resolves.toMatchObject({
        rows: [{ id: "a" }],
      });
      await expect(
        database.port.readStatement({ sql: "select 1; select 2", params: [], result: "rows" }),
      ).rejects.toBeDefined();
    });

    it("refuses inside a transaction and a snapshot", async () => {
      const nested = { kind: "nested-transaction" };
      await database.port.transaction(async () => {
        await expect(database.port.readStatement(selectItems)).rejects.toMatchObject(nested);
        await expect(database.hostPort.readStatement(selectItems)).rejects.toMatchObject(nested);
      });
      await database.port.readSnapshot(async () => {
        await expect(database.port.readStatement(selectItems)).rejects.toMatchObject(nested);
      });
    });

    it("sees only committed rows while another use holds a transaction", async () => {
      const entered = deferred();
      const finish = deferred();
      const held = database.port.transaction(async (session) => {
        await insertItem(session, "a");
        entered.resolve();
        await finish.promise;
      });
      await entered.promise;
      let read = false;
      const reading = database.port.readStatement(selectItems).then((result) => {
        read = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      // The one connection's queue holds it back; `pg` reads on another connection.
      expect(read).toBe(!serialized);
      finish.resolve();
      await held;
      await expect(reading).resolves.toMatchObject({ rows: serialized ? [{ id: "a" }] : [] });
    });
  });

  describe("byte parameters", () => {
    const bytes = new Uint8Array([0, 0xde, 0xad, 0xbe, 0xef, 0]);
    beforeEach(async () => {
      await database.exec("drop table if exists blob_item");
      await database.exec("create table blob_item (id text primary key, value bytea)");
    });
    const write = (session: DatabaseSession, id: string, value: Uint8Array | ArrayBuffer) =>
      session.execute({
        sql: "insert into blob_item (id, value) values ($1, $2)",
        params: [id, value],
        result: "affected-rows",
      });
    const read = async (id: string) => {
      const { rows } = await database.hostPort.readStatement({
        sql: "select value from blob_item where id = $1",
        params: [id],
        result: "rows",
      });
      return (rows[0] as { value: Uint8Array }).value;
    };

    it.each(["port", "hostPort"] as const)("round trips exact bytes through %s", async (name) => {
      await database[name].transaction(async (session) => {
        await write(session, "view", bytes.subarray(1, 5));
        await write(session, "buffer", bytes.slice().buffer);
        await write(session, "empty", new Uint8Array(0));
      });
      expect(Buffer.from(await read("view")).toString("hex")).toBe("deadbeef");
      expect(Buffer.from(await read("buffer")).toString("hex")).toBe("00deadbeef00");
      expect((await read("empty")).byteLength).toBe(0);
    });

    it("copies a byte parameter on the port, whose caller may change it", async () => {
      const mutable = bytes.slice();
      await database.port.transaction(async (session) => {
        const writing = write(session, "copied", mutable);
        mutable.fill(0);
        await writing;
      });
      expect(Buffer.from(await read("copied"))).toEqual(Buffer.from(bytes));
    });

    it("bounds parameter bytes on the port and not on the host-written port", async () => {
      const large = new Uint8Array(DATABASE_STATEMENT_MAX_PARAM_BYTES).fill(7);
      await expect(
        database.port.transaction((session) => write(session, "large", large)),
      ).rejects.toMatchObject({ kind: "statement-limit" });
      await database.hostPort.transaction((session) => write(session, "large", large));
      const stored = await read("large");
      expect(stored.byteLength).toBe(large.byteLength);
      expect(stored[stored.byteLength - 1]).toBe(7);
    });
  });

  describe("failures", () => {
    beforeAll(async () => {
      await database.exec(`
        create table parent (id text primary key);
        create table child (
          id text primary key,
          parent_id text references parent(id),
          label text not null,
          state text check (state <> 'bad'),
          code text unique
        );
        insert into parent (id) values ('p');
        insert into child (id, label, code) values ('c', 'l', 'taken');
      `);
      await database.exec(
        engine === "sqlite"
          ? `create trigger child_raise before insert on child when new.label = 'raise'
             begin select raise(abort, 'raised'); end`
          : `create function child_raise() returns trigger language plpgsql as $$
             begin
               if new.label = 'raise' then raise exception 'raised'; end if;
               return new;
             end $$;
             create trigger child_raise before insert on child
             for each row execute function child_raise()`,
      );
    });

    it("names the constraint on Postgres, and SQLite reports none", async () => {
      const failure = await database.port
        .transaction((session) =>
          session.execute({
            sql: "insert into child (id, label) values ('c', 'l')",
            params: [],
            result: "affected-rows",
          }),
        )
        .catch((error: unknown) => error);
      const constraint = readDatabaseVehicleFailure(failure)?.constraint;
      if (engine === "sqlite") expect(constraint).toBeUndefined();
      else expect(constraint).toBe("child_pkey");
    });

    it.each([
      [
        "a unique value",
        "unique-constraint",
        "insert into child (id, label, code) values ('x', 'l', 'taken')",
      ],
      ["a primary key", "unique-constraint", "insert into child (id, label) values ('c', 'l')"],
      [
        "a reference",
        "foreign-key-constraint",
        "insert into child (id, label, parent_id) values ('x', 'l', 'absent')",
      ],
      ["a null", "not-null-constraint", "insert into child (id, label) values ('x', null)"],
      [
        "a check",
        "check-constraint",
        "insert into child (id, label, state) values ('x', 'l', 'bad')",
      ],
      [
        "a raised exception",
        "raised-exception",
        "insert into child (id, label) values ('x', 'raise')",
      ],
    ])("classifies %s", async (_name, kind, sql) => {
      const failure = await database.port
        .transaction((session) => session.execute({ sql, params: [], result: "affected-rows" }))
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(failure)).toMatchObject({
        kind,
        provider: engine,
        operation: "statement",
      });
      expect(readDatabaseVehicleFailure(failure)).toHaveProperty(
        engine === "sqlite" ? "errcode" : "sqlstate",
        expect.anything(),
      );
      expect((failure as Error).message).not.toContain("constraint failed");
      expect(failure).not.toHaveProperty("cause");
    });
  });

  it("goes terminal after a statement ends the whole transaction: nothing later lands", async () => {
    await database.exec("insert into item (id) values ('taken')");
    // SQLite rolls the transaction back and later statements would autocommit. Postgres keeps it
    // aborted and fails them.
    const fatal =
      engine === "sqlite"
        ? "insert or rollback into item (id) values ('taken')"
        : "insert into item (id) values ('taken')";
    let later: unknown;
    const outcome = database.port.transaction(async (session) => {
      await insertItem(session, "lost");
      await expect(
        session.execute({ sql: fatal, params: [], result: "affected-rows" }),
      ).rejects.toBeDefined();
      later = await insertItem(session, "later").catch((error: unknown) => error);
      return "returned";
    });
    if (engine === "sqlite") {
      expect(
        readDatabaseVehicleFailure(await outcome.catch((error: unknown) => error)),
      ).toMatchObject({
        kind: "unique-constraint",
        errcode: 1555,
      });
    } else {
      await outcome;
    }
    expect(readDatabaseVehicleFailure(later)).toBeDefined();
    expect(await ids()).toEqual(["taken"]);
    await database.port.transaction((session) => insertItem(session, "next"));
    expect(await ids()).toEqual(["next", "taken"]);
  });
});

describe.each(TEST_ENGINES)("a failed start on %s", (engine) => {
  it("rejects without running the callback", async () => {
    const database = await openTestEngineDatabase(engine);
    await database.close();
    let entered = false;
    const failure = await database.port
      .transaction(() => {
        entered = true;
      })
      .catch((error: unknown) => error);
    expect(entered).toBe(false);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({
      provider: engine,
      operation: engine === "pg" ? "connect" : "begin",
    });
    const read = await database.port.readStatement(selectItems).catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(read)).toMatchObject({ provider: engine });
  });
});

describe.each(TEST_ENGINES)("a binder write left unawaited on %s", (engine) => {
  const PROJECTION = projectShape([
    { stmt: "entity", name: "Owner", fields: { name: { type: { kind: "string" }, unique: true } } },
    {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        owner: { type: { kind: "reference", entity: "Owner" }, optional: true },
      },
    },
  ]);
  const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const SEED = [{ id: ID(1), title: "seed" }];
  const plain = createPhysicalDatabaseBinder(PROJECTION);
  const application = createApplicationPhysicalDatabaseBinder(PROJECTION);
  let database: TestEngineDatabase;
  const tasks = async () =>
    (await database.query("select id, title from task order by id")).rows.map((row) => ({
      ...row,
    }));
  const newTask = (n: number) => ({ id: ID(n), title: `task-${n}`, owner: null });

  beforeAll(async () => {
    database = await openTestEngineDatabase(engine, { hostTables: true });
    await createShapeDatabaseTransactionBinding(database.hostPort, PROJECTION).bootstrap();
  });
  afterAll(() => database.close());
  beforeEach(async () => {
    await database.exec("delete from task");
    await database.hostPort.transaction(async (session) => {
      await (await plain.bind(session)).insertEntity("Task", { ...SEED[0]!, owner: null });
    });
  });

  // Each write yields before its first statement, so the port sees nothing in flight when the
  // callback returns. The awaited absent delete first caches what a delete reads.
  it.each([
    ["an insert with no check to run", (physical) => physical.insertEntity("Task", newTask(9))],
    ["an update", (physical) => physical.updateEntity("Task", ID(1), { title: "late" })],
    ["a delete", (physical) => physical.deleteEntity("Task", ID(1))],
  ] satisfies [string, (physical: ProjectPhysicalDatabase) => Promise<unknown>][])(
    "%s finishes, then the transaction rolls back",
    async (_label, leave) => {
      let write!: Promise<unknown>;
      const refusal = await database.hostPort
        .transaction(async (session) => {
          const physical = await plain.bind(session);
          await physical.deleteEntity("Task", ID(2));
          write = leave(physical);
        })
        .catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(DatabasePortRefusal);
      expect(refusal).toMatchObject({ kind: "unawaited-operation" });
      await expect(write).resolves.toMatchObject({ affectedRows: 1 });
      expect(await tasks()).toEqual(SEED);
    },
  );

  it("one held at the image-shape guard finishes, then the transaction rolls back", async () => {
    const image = createApplicationPhysicalDatabaseBinder(
      PROJECTION,
      undefined,
      new Map([
        ["Owner", "owner-1"],
        ["Task", "task-1"],
      ]),
    );
    const lsn = engine === "sqlite" ? "0000000000000001" : "0/1";
    await database.hostPort.transaction(async (session) => {
      const physical = await plain.bind(session);
      await physical.recordShapeRegistry({
        entity: "Owner",
        ordinal: 1,
        contentId: "owner-1",
        lsn,
      });
      await physical.recordShapeRegistry({ entity: "Task", ordinal: 2, contentId: "task-1", lsn });
    });
    let write!: Promise<unknown>;
    const refusal = await database.hostPort
      .transaction(async (session) => {
        const physical = await image.bind(session);
        // The guard's read is cached by now, so the left write waits on it with no statement.
        await physical.insertEntity("Task", newTask(8));
        write = physical.insertEntity("Task", newTask(9));
      })
      .catch((error: unknown) => error);
    expect(refusal).toMatchObject({ kind: "unawaited-operation" });
    await expect(write).resolves.toMatchObject({ affectedRows: 1 });
    expect(await tasks()).toEqual(SEED);
  });

  it("an awaited write commits", async () => {
    await database.hostPort.transaction(async (session) => {
      const physical = await application.bind(session);
      await physical.rollbackBoundary(() => physical.insertEntity("Task", newTask(8)));
      await physical.insertEntity("Task", newTask(9));
    });
    expect((await tasks()).map((row) => row.id)).toEqual([ID(1), ID(8), ID(9)]);
  });

  it("one inside a rollback boundary finishes, then only the boundary rolls back", async () => {
    let write!: Promise<unknown>;
    await database.hostPort.transaction(async (session) => {
      const physical = await application.bind(session);
      await expect(
        physical.rollbackBoundary(() => {
          write = physical.insertEntity("Task", newTask(9));
        }),
      ).rejects.toMatchObject({ repair: { params: { reason: "session-refusal" } } });
      await physical.insertEntity("Task", newTask(8));
    });
    await expect(write).resolves.toMatchObject({ affectedRows: 1 });
    expect((await tasks()).map((row) => row.id)).toEqual([ID(1), ID(8)]);
  });
});
