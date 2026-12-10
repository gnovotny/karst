/**
 * The preview transaction every engine answers the same, through a real port: temporary views read,
 * writes refuse through a view and to the table by name, and every way out rolls back and leaves no
 * temporary object. `database-port-contract.test.ts` runs it on each engine, and the browser store
 * test runs it with every statement in the SQLite Worker.
 */
import { expect } from "vitest";

import {
  readDatabaseVehicleFailure,
  type DatabasePreview,
  type DatabaseSession,
} from "../../src/database-port.js";
import type { TestEngineDatabase } from "./test-engine.js";

const select = (sql: string) => ({ sql, params: [], result: "rows" }) as const;

/** The table by its schema-qualified name, which no temporary view shadows. */
const tableByName = (database: TestEngineDatabase) =>
  database.engine === "sqlite" ? "main.preview_item" : "public.preview_item";

/** Every temporary object on the port's database, seen from the port's own connection. */
export async function temporaryObjects(database: TestEngineDatabase): Promise<readonly unknown[]> {
  const { rows } = await database.port.readStatement(
    select(
      database.engine === "sqlite"
        ? "select name from temp.sqlite_master"
        : "select relname as name from pg_catalog.pg_class where relpersistence = 't'",
    ),
  );
  return rows;
}

function previewOf(database: TestEngineDatabase, extra: Partial<DatabasePreview> = {}) {
  return {
    shapeLocks: ["PreviewItem"],
    temporary: [
      `create temp view preview_item as select id, 'shown' as label from ${tableByName(database)}`,
    ],
    ...extra,
  } satisfies DatabasePreview;
}

const failureOf = async (attempt: Promise<unknown>) =>
  readDatabaseVehicleFailure(await attempt.then(() => undefined, (error: unknown) => error));

/** Leaves the database as it found it apart from the `preview_item` table, which it drops. */
export async function checkPreviewTransaction(database: TestEngineDatabase): Promise<void> {
  const { engine } = database;
  await database.exec("drop table if exists preview_item");
  await database.exec("create table preview_item (id text primary key)");
  await database.exec("insert into preview_item (id) values ('saved')");
  const write = (session: DatabaseSession, sql: string) =>
    session.execute({ sql, params: [], result: "affected-rows" });
  const ids = async () =>
    (await database.port.readStatement(select("select id from preview_item order by id"))).rows;
  const unchanged = async () => {
    expect(await temporaryObjects(database)).toEqual([]);
    // `query_only` and the rollback ended with the preview: the next transaction writes.
    await database.port.transaction((session) =>
      write(session, "insert into preview_item (id) values ('written')"),
    );
    expect(await ids()).toEqual([{ id: "saved" }, { id: "written" }]);
    await database.port.transaction((session) =>
      write(session, "delete from preview_item where id = 'written'"),
    );
  };

  // The read sees the view; a write through it, one to the table by name and dropping the view
  // all refuse. One preview each: on Postgres the first failure aborts the transaction.
  const failures = [];
  for (const sql of [
    "insert into preview_item (id) values ('through-view')",
    `insert into ${tableByName(database)} (id) values ('by-name')`,
    "drop view preview_item",
  ]) {
    failures.push(
      await failureOf(
        database.port.previewSnapshot(previewOf(database), async (session) => {
          const read = await session.execute(select("select id, label from preview_item"));
          expect(read.rows).toEqual([{ id: "saved", label: "shown" }]);
          await write(session, sql);
        }),
      ),
    );
  }
  // SQLite refuses a write to a view itself (errcode 1); `query_only` refuses the rest (errcode 8).
  expect(failures).toEqual([
    engine === "sqlite"
      ? expect.objectContaining({ kind: "vehicle-fault", errcode: 1 })
      : expect.objectContaining({ kind: "read-only-transaction" }),
    expect.objectContaining({ kind: "read-only-transaction" }),
    expect.objectContaining({ kind: "read-only-transaction" }),
  ]);
  await unchanged();

  // A write the setup made before read-only rolls back with the views, though the callback returned.
  await expect(
    database.port.previewSnapshot(
      previewOf(database, {
        temporary: [
          ...previewOf(database).temporary,
          `insert into ${tableByName(database)} (id) values ('setup')`,
        ],
      }),
      async (session) => (await session.execute(select("select id from preview_item"))).rows,
    ),
  ).resolves.toEqual([{ id: "saved" }, { id: "setup" }]);
  await unchanged();

  // A DDL statement that fails after another succeeded, at the callback's first statement: the
  // statement fails, the first view goes with the rollback, and the preview fails though the
  // callback caught the failure and returned.
  let caught: unknown;
  const ddlFailure = await failureOf(
    database.port.previewSnapshot(
      previewOf(database, {
        temporary: [...previewOf(database).temporary, ...previewOf(database).temporary],
      }),
      async (session) => {
        caught = await failureOf(session.execute(select("select id from preview_item")));
        return "returned";
      },
    ),
  );
  expect(caught).toMatchObject({ operation: "statement" });
  expect(ddlFailure).toMatchObject({ operation: "statement" });
  await unchanged();

  // The views come at the callback session's first statement. Reads on `metadata` before it see
  // the saved table and no temporary object; after it both sessions see the view, and the
  // transaction is read-only. A callback that reads only on `metadata` creates nothing.
  const temporaryCatalog = select(
    engine === "sqlite"
      ? "select name from temp.sqlite_master"
      : "select relname as name from pg_catalog.pg_class where relpersistence = 't'",
  );
  const onDemand = await database.port.previewSnapshot(
    previewOf(database),
    async (session, metadata) => {
      const before = (await metadata.execute(temporaryCatalog)).rows;
      const saved = (await metadata.execute(select("select * from preview_item"))).rows;
      const viewed = (await session.execute(select("select id, label from preview_item"))).rows;
      const through = (await metadata.execute(select("select id, label from preview_item"))).rows;
      const after = (await metadata.execute(temporaryCatalog)).rows;
      // Last: on Postgres the refusal aborts the transaction.
      const refused = await failureOf(
        write(session, `insert into ${tableByName(database)} (id) values ('late')`),
      );
      return { before, saved, viewed, through, after, refused };
    },
  );
  expect(onDemand).toEqual({
    before: [],
    saved: [{ id: "saved" }],
    viewed: [{ id: "saved", label: "shown" }],
    through: [{ id: "saved", label: "shown" }],
    after: [{ name: "preview_item" }],
    refused: expect.objectContaining({ kind: "read-only-transaction" }),
  });
  await unchanged();
  await expect(
    database.port.previewSnapshot(previewOf(database), async (_session, metadata) => ({
      read: (await metadata.execute(select("select * from preview_item"))).rows,
      temporary: (await metadata.execute(temporaryCatalog)).rows,
    })),
  ).resolves.toEqual({ read: [{ id: "saved" }], temporary: [] });
  await unchanged();

  // A callback that throws.
  await expect(
    database.port.previewSnapshot(previewOf(database), async (session) => {
      await session.execute(select("select id from preview_item"));
      throw new Error("callback failed");
    }),
  ).rejects.toThrow("callback failed");
  await unchanged();

  // A check that refuses: no temporary DDL runs, and the callback does not.
  const ran: string[] = [];
  await expect(
    database.port.previewSnapshot(
      previewOf(database, {
        check: async (session) => {
          ran.push("check");
          const { rows } = await session.execute(
            select(`select count(*) as n from ${tableByName(database)}`),
          );
          expect(Number((rows[0] as { n: unknown }).n)).toBe(1);
          throw new Error("saved shape moved");
        },
      }),
      () => {
        ran.push("callback");
      },
    ),
  ).rejects.toThrow("saved shape moved");
  expect(ran).toEqual(["check"]);
  await unchanged();

  // An opening that refuses: no statement runs, the check and the callback included. `pg` takes
  // shape locks instead and never calls it.
  ran.length = 0;
  const refusedOpening = database.port.previewSnapshot(
    previewOf(database, {
      opening: () => {
        ran.push("opening");
        throw new Error("a save is activating");
      },
      check: async (session) => {
        await session.execute(select("select id from preview_item"));
        ran.push("check");
      },
    }),
    () => {
      ran.push("callback");
    },
  );
  if (engine === "pg") {
    await refusedOpening;
    expect(ran).toEqual(["check", "callback"]);
  } else {
    await expect(refusedOpening).rejects.toThrow("a save is activating");
    expect(ran).toEqual(["opening"]);
  }
  await unchanged();

  // Cancelled while the callback holds the transaction.
  const abort = new AbortController();
  let entered!: () => void;
  const opened = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let late: unknown;
  const cancelled = database.port.previewSnapshot(
    previewOf(database),
    async (session) => {
      await session.execute(select("select id from preview_item"));
      entered();
      await held;
      late = await session
        .execute(select("select id from preview_item"))
        .catch((error: unknown) => error);
    },
    abort.signal,
  );
  await opened;
  abort.abort();
  await expect(cancelled).rejects.toMatchObject({ kind: "snapshot-cancelled" });
  await unchanged();
  release();
  await expect.poll(() => late).toMatchObject({ kind: expect.any(String) });
  await database.exec("drop table preview_item");
}
