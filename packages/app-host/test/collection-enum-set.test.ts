/**
 * A multiple enum (`type: "enum", multiple: true`) through a real host on each engine: writes keep
 * the canonical set (values order, each once, empty as null), `includes`, `includes_any` and
 * `exists` filter it, and every other filter, a sort, a group and a distinct refuse naming the forms
 * it takes.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openCollectionContract,
  type CollectionContractHarness,
} from "./fixtures/collection-engine-contract.js";

const SOURCE = `"use server";
import { aggregate, collection, count, create, distinct, drizzle, find, findById, update } from "karst/db";
import { expenses } from "karst/db/schema";
import { eq } from "drizzle-orm";
const Flatmates = collection("flatmates", { name: { type: "text", required: true } });
const Expenses = collection("expenses", {
  title: { type: "text", required: true },
  sharedBy: { type: "enum", values: ["Ana", "Ben", "Chloe", "Dev"], multiple: true, required: true, default: ["Ana"] },
  tags: { type: "enum", values: ["food", "rent", "fun"], multiple: true },
  payer: { type: "relationship", collection: "flatmates" },
  amount: { type: "number" },
});
const titles = (rows) => rows.map((row) => row.title).sort();
export async function seed() {
  const ana = await create({ collection: "flatmates", data: { name: "Ana" } });
  const rent = await create({ collection: "expenses", data: { title: "rent", sharedBy: ["Dev", "Ana", "Dev"], tags: ["rent"], payerId: ana.id, amount: 4 } });
  await create({ collection: "expenses", data: { title: "pizza", sharedBy: ["Ben", "Chloe"], tags: [], payerId: ana.id, amount: 2 } });
  await create({ collection: "expenses", data: { title: "film", tags: ["fun", "food"], payerId: ana.id, amount: 1 } });
  const rows = await find({ collection: "expenses", sort: [{ title: "asc" }], select: { title: true, sharedBy: true, tags: true } });
  return { rent: [rent.sharedBy, rent.tags], rows, byId: (await findById({ collection: "expenses", id: rent.id })).sharedBy };
}
export async function filters() {
  const where = async (filter) => titles(await find({ collection: "expenses", where: filter }));
  return {
    includes: await where({ sharedBy: { includes: "Ana" } }),
    includesAny: await where({ sharedBy: { includes_any: ["Ben", "Dev"] } }),
    allOf: await where({ and: [{ sharedBy: { includes: "Ben" } }, { sharedBy: { includes: "Chloe" } }] }),
    none: await where({ tags: { exists: false } }),
    some: await where({ tags: { exists: true } }),
    nullNeither: await where({ tags: { includes_any: ["rent", "fun"] } }),
    count: await count({ collection: "expenses", where: { tags: { includes: "food" } } }),
    viaRelation: titles(await find({ collection: "expenses", where: { payer: { name: "Ana" }, sharedBy: { includes: "Chloe" } } })),
    picked: (await find({ collection: "flatmates", rollups: { largest: { from: "expenses", on: "payerId", latest: "sharedBy", by: "amount" } } }))[0]._rollups,
  };
}
export async function updates() {
  const [rent] = await find({ collection: "expenses", where: { title: "rent" } });
  const moved = await update({ collection: "expenses", id: rent.id, where: { sharedBy: { includes: "Dev" } }, data: { sharedBy: ["Chloe", "Ben"], tags: [] } });
  const guarded = await update({ collection: "expenses", id: rent.id, where: { sharedBy: { includes: "Dev" } }, data: { title: "x" } }).then(() => "written", (error) => error.code);
  return { moved: [moved.sharedBy, moved.tags], guarded };
}
// A raw Drizzle refusal is a DrizzleQueryError whose cause carries the code.
export async function rawUpdates() {
  const row = await create({ collection: "expenses", data: { title: "raw", sharedBy: ["Ana"] } });
  const read = async () => (await findById({ collection: "expenses", id: row.id })).sharedBy;
  await drizzle.update(expenses).set({ sharedBy: ["Dev", "Ana", "Dev"] }).where(eq(expenses.id, row.id));
  const unsorted = await read();
  await drizzle.update(expenses).set({ tags: [] }).where(eq(expenses.id, row.id));
  const emptied = (await findById({ collection: "expenses", id: row.id })).tags;
  const requiredEmpty = await drizzle.update(expenses).set({ sharedBy: [] }).where(eq(expenses.id, row.id)).then(() => "written", (error) => error.cause?.code);
  const unlisted = await drizzle.update(expenses).set({ sharedBy: ["Eve"] }).where(eq(expenses.id, row.id)).then(() => "written", (error) => error.cause?.code);
  return { unsorted, emptied, requiredEmpty, unlisted, after: await read() };
}
const refusal = (run) => run().then(() => "accepted", (error) => ({ code: error.code, message: error.message }));
export async function refusals() {
  const read = (options) => refusal(() => find({ collection: "expenses", ...options }));
  return {
    equals: await read({ where: { sharedBy: { equals: "Ana" } } }),
    bare: await read({ where: { sharedBy: "Ana" } }),
    bareArray: await read({ where: { sharedBy: ["Ana"] } }),
    in: await read({ where: { sharedBy: { in: ["Ana"] } } }),
    unlisted: await read({ where: { sharedBy: { includes: "Eve" } } }),
    emptyAny: await read({ where: { sharedBy: { includes_any: [] } } }),
    includesNull: await read({ where: { sharedBy: { includes: null } } }),
    includesArray: await read({ where: { sharedBy: { includes: ["Ana"] } } }),
    anyUnlisted: await read({ where: { sharedBy: { includes_any: ["Ana", "Eve"] } } }),
    sort: await read({ sort: [{ sharedBy: "asc" }] }),
    groupBy: await refusal(() => aggregate({ collection: "expenses", groupBy: ["sharedBy"], measures: { n: { count: true } } })),
    distinct: await refusal(() => distinct({ collection: "expenses", field: "tags" })),
  };
}
export async function writeRefusals() {
  const write = (data) => refusal(() => create({ collection: "expenses", data: { title: "bad", ...data } }));
  return {
    bareString: await write({ sharedBy: "Ana" }),
    unlisted: await write({ sharedBy: ["Ana", "Eve"] }),
    requiredEmpty: await write({ sharedBy: [] }),
    requiredNull: await write({ sharedBy: null }),
  };
}
`;

describe.each(["pglite", "sqlite"] as const)("a multiple enum on %s", (engine) => {
  let harness: CollectionContractHarness;
  beforeAll(async () => {
    harness = await openCollectionContract(engine, { source: SOURCE });
  }, 120_000);
  afterAll(() => harness?.close());

  it("stores each set once per value in values order, an empty one as null", async () => {
    const result = await harness.call("seed");
    expect(result.rent).toEqual([["Ana", "Dev"], ["rent"]]);
    expect(result.byId).toEqual(["Ana", "Dev"]);
    expect(result.rows).toEqual([
      // The required set took its default; the optional one keeps values order, not write order.
      { title: "film", sharedBy: ["Ana"], tags: ["food", "fun"] },
      { title: "pizza", sharedBy: ["Ben", "Chloe"], tags: null },
      { title: "rent", sharedBy: ["Ana", "Dev"], tags: ["rent"] },
    ]);
    const stored = await harness.query(`select "tags" from expenses where "title" = 'pizza'`);
    expect(stored.rows[0]!.tags).toBeNull();
  }, 60_000);

  it("filters by includes, includes_any and exists", async () => {
    expect(await harness.call("filters")).toEqual({
      includes: ["film", "rent"],
      includesAny: ["pizza", "rent"],
      allOf: ["pizza"],
      none: ["pizza"],
      some: ["film", "rent"],
      nullNeither: ["film", "rent"],
      count: 1,
      viaRelation: ["pizza"],
      // A rollup pick of a set returns its array.
      picked: { largest: ["Ana", "Dev"] },
    });
  }, 60_000);

  it("updates a set under a guard that reads it", async () => {
    expect(await harness.call("updates")).toEqual({
      moved: [["Ben", "Chloe"], null],
      guarded: "KST_WRITE_TARGET_STALE",
    });
  }, 60_000);

  // SQLite projects have no `drizzle` at runtime (KST_DRIZZLE_ON_SQLITE_AT_RUNTIME).
  it.runIf(engine === "pglite")(
    "puts a raw Drizzle update's set in canonical form, refusing what a collection update refuses",
    async () => {
      expect(await harness.call("rawUpdates")).toEqual({
        unsorted: ["Ana", "Dev"],
        emptied: null,
        requiredEmpty: "KST_REQUIRED_FIELD_MISSING",
        unlisted: "KST_ENUM_VALUE_INVALID",
        after: ["Ana", "Dev"],
      });
    },
    60_000,
  );

  it("refuses every other filter, a sort, a group and a distinct, naming the forms", async () => {
    const result = await harness.call("refusals");
    const filter = (at: string) =>
      `"sharedBy" of expenses is a multiple enum, holding several values (at ${at}). Filter it with includes (one value), includes_any (a list of values) or exists (true or false): { sharedBy: { includes: "Ana" } }.`;
    for (const name of ["equals", "bare", "bareArray", "in"])
      expect(result[name], name).toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        message: expect.stringContaining(filter("where.sharedBy")),
      });
    // A value includes or includes_any does not take names the forms too.
    for (const [name, at] of [
      ["unlisted", "where.sharedBy.includes"],
      ["includesNull", "where.sharedBy.includes"],
      ["includesArray", "where.sharedBy.includes"],
      ["emptyAny", "where.sharedBy.includes_any"],
      ["anyUnlisted", "where.sharedBy.includes_any.1"],
    ])
      expect(result[name!], name).toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        message: expect.stringContaining(filter(at!)),
      });
    expect(result.sort.message).toBe(
      '"sharedBy" of expenses is a multiple enum, holding several values (at sort.0.sharedBy). It cannot sort or group; count the records holding each value with where: { sharedBy: { includes: "Ana" } }.',
    );
    expect(result.groupBy.message).toContain("(at groupBy.0). It cannot sort or group");
    expect(result.distinct).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      message: expect.stringContaining('"tags" of expenses is a multiple enum'),
    });
  }, 60_000);

  it("refuses a write that is not a set of listed values, and an empty required set", async () => {
    const result = await harness.call("writeRefusals");
    expect(result.bareString).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH" });
    expect(result.bareString.message).toContain('write an array of its values, such as ["Ana"]');
    expect(result.unlisted).toMatchObject({ code: "KST_ENUM_VALUE_INVALID" });
    expect(result.requiredEmpty).toMatchObject({ code: "KST_REQUIRED_FIELD_MISSING" });
    expect(result.requiredNull).toMatchObject({ code: "KST_REQUIRED_FIELD_MISSING" });
  }, 60_000);
});
