/**
 * The SQL a multiple enum's row rules lower to (`ENUM_SET_SQL`), run on PGlite and SQLite over a
 * column stored as each engine stores a set: whether a set holds a value, and the set with one value
 * replaced or dropped, each value once, in the target order, NULL when empty.
 */
import { DatabaseSync } from "node:sqlite";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ENUM_SET_SQL } from "../../src/shape/enum-set-sql";

/** Each case's stored set, named by its column `value`, which the SQL's own aliases must not capture. */
const ROWS: readonly (readonly string[] | null)[] = [
  ["ana", "ben"],
  ["ben"],
  ["ben", "dev"],
  ["dev"],
  null,
  ["o'neil", "ben"],
  // Sets without `ben`: a rewrite leaves them as stored, out of target order or empty.
  ["ana", "dev"],
  [],
];

interface Engine {
  readonly name: "postgres" | "sqlite";
  /** The column `value` of each row in id order, after `expression` over it. */
  select(expression: (column: string) => string): Promise<readonly unknown[]>;
  close(): Promise<void>;
}

async function openPostgres(): Promise<Engine> {
  const pg = new PGlite();
  await pg.exec(`create table t (id integer primary key, "value" jsonb)`);
  for (const [index, row] of ROWS.entries())
    await pg.query(`insert into t values ($1, $2::jsonb)`, [
      index,
      row === null ? null : JSON.stringify(row),
    ]);
  return {
    name: "postgres",
    select: async (expression) =>
      (
        await pg.query<{ v: unknown }>(
          `select ${expression(`karst_row."value"`)} as v from t as karst_row order by id`,
        )
      ).rows.map((row) => row.v),
    close: () => pg.close(),
  };
}

async function openSqlite(): Promise<Engine> {
  const db = new DatabaseSync(":memory:");
  db.exec(`create table t (id integer primary key, "value" text) strict`);
  const insert = db.prepare(`insert into t values (?, ?)`);
  for (const [index, row] of ROWS.entries())
    insert.run(index, row === null ? null : JSON.stringify(row));
  return {
    name: "sqlite",
    select: async (expression) =>
      db
        .prepare(`select ${expression(`karst_row."value"`)} as v from t as karst_row order by id`)
        .all()
        .map((row) => {
          const value = (row as { v: unknown }).v;
          // SQLite hands back a set as its JSON text, and a holds test as 0 or 1.
          return typeof value === "string" ? JSON.parse(value) : value;
        }),
    close: async () => db.close(),
  };
}

describe.each([
  ["postgres", openPostgres],
  ["sqlite", openSqlite],
] as const)("%s multiple enum SQL", (name, open) => {
  let engine: Engine;
  beforeAll(async () => {
    engine = await open();
  });
  afterAll(async () => {
    await engine?.close();
  });
  const sql = ENUM_SET_SQL[name];
  const truth = (cell: unknown) => cell === true || cell === 1;

  it("finds the sets that hold any of the values; NULL holds none", async () => {
    expect((await engine.select((column) => sql.holds(column, ["ben"]))).map(truth)).toEqual([
      true,
      true,
      true,
      false,
      false,
      true,
      false,
      false,
    ]);
    expect(
      (await engine.select((column) => sql.holds(column, ["dev", "o'neil"]))).map(truth),
    ).toEqual([false, false, true, true, false, true, true, false]);
  });

  it("replaces a value once, in the target order", async () => {
    const order = ["dev", "ana", "o'neil"];
    expect(await engine.select((column) => sql.rewrite(column, "ben", "dev", order))).toEqual([
      ["dev", "ana"],
      ["dev"],
      ["dev"],
      ["dev"],
      null,
      ["dev", "o'neil"],
      ["ana", "dev"],
      [],
    ]);
  });

  it("drops a value in the target order, a set left empty as NULL", async () => {
    expect(
      await engine.select((column) => sql.rewrite(column, "ben", undefined, ["dev", "ana"])),
    ).toEqual([["ana"], null, ["dev"], ["dev"], null, ["o'neil"], ["ana", "dev"], []]);
  });
});
