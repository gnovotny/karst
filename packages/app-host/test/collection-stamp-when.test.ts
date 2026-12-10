/**
 * A date field's `stampWhen` rule (a watched value, or `"create"`) and a `days` window, through a
 * real host on each engine: every authored write (`create`, `createMany`, `update`, `updateMany`)
 * keeps the rule, and a count over a days window counts only dates inside it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  openCollectionContract,
  type CollectionContractHarness,
} from "./fixtures/collection-engine-contract.js";
import { SQL_TEST_ENGINES } from "./fixtures/test-engine.js";

const SOURCE = `"use server";
import { collection, count, create, createMany, find, findById, update, updateMany } from "karst/db";
const Tickets = collection("tickets", {
  title: { type: "text" },
  status: { type: "enum", values: ["Open", "Resolved"], default: "Open" },
  resolvedAt: { type: "date", stampWhen: { status: "Resolved" } },
});
const Chores = collection("chores", {
  done: { type: "boolean" },
  points: { type: "number" },
  doneAt: { type: "date", stampWhen: { done: true } },
});
const Notes = collection("notes", {
  body: { type: "text" },
  status: { type: "enum", values: ["open", "closed"], default: "open" },
  createdAt: { type: "date", stampWhen: "create" },
});
const DAY = 86400000;
const at = (row) => (row.resolvedAt === null ? null : row.resolvedAt.getTime());
async function stored(id) { return at(await findById({ collection: "tickets", id })); }
export async function lifecycle() {
  const before = Date.now();
  const open = await create({ collection: "tickets", data: { title: "a" } });
  const resolved = await create({ collection: "tickets", data: { title: "b", status: "Resolved", resolvedAt: null } });
  const backdated = await create({ collection: "tickets", data: { title: "c", status: "Resolved", resolvedAt: new Date(DAY) } });
  const openGiven = await create({ collection: "tickets", data: { title: "d", resolvedAt: new Date(DAY) } });
  // Each step: the row the write returned, then the row as stored.
  const step = async (data) => {
    const written = await update({ collection: "tickets", id: open.id, data });
    return [at(written), await stored(open.id)];
  };
  const reached = await step({ status: "Resolved" });
  // An edit form sends the status again, and an empty date input sends null: the stamp stays.
  const resent = await step({ title: "a2", status: "Resolved", resolvedAt: null });
  const titled = await step({ title: "a3" });
  const reopened = await step({ status: "Open", resolvedAt: new Date(DAY) });
  const many = await updateMany({ collection: "tickets", where: { title: { in: ["a3", "c"] } }, data: { status: "Resolved" } });
  return {
    before,
    after: Date.now(),
    created: { open: at(open), resolved: at(resolved), backdated: at(backdated), openGiven: at(openGiven) },
    reached,
    resent,
    titled,
    reopened,
    many: [many.count, await stored(open.id), await stored(backdated.id)],
  };
}
// A creation stamp: each insert path sets it, and no update changes or clears it.
export async function created() {
  const before = Date.now();
  const time = (row) => (row.createdAt === null ? null : row.createdAt.getTime());
  const stored = async (id) => time(await findById({ collection: "notes", id }));
  const plain = await create({ collection: "notes", data: { body: "a" } });
  const nulled = await create({ collection: "notes", data: { body: "b", createdAt: null } });
  const imported = await create({ collection: "notes", data: { body: "c", createdAt: new Date(DAY) } });
  await createMany({ collection: "notes", data: [{ body: "m1" }, { body: "m2", createdAt: new Date(2 * DAY) }] });
  const many = await find({ collection: "notes", where: { body: { in: ["m1", "m2"] } }, sort: [{ body: "asc" }] });
  const after = Date.now();
  const first = time(plain);
  const step = async (data) => {
    const written = await update({ collection: "notes", id: plain.id, data });
    return [time(written), await stored(plain.id)];
  };
  return {
    before,
    after,
    created: [first, time(nulled), time(imported), ...many.map(time)],
    closed: await step({ status: "closed" }),
    cleared: await step({ body: "a2", createdAt: null }),
    moved: await step({ createdAt: new Date(3 * DAY) }),
    updatedMany: [
      (await updateMany({ collection: "notes", where: { body: { in: ["m1", "m2"] } }, data: { createdAt: null, status: "closed" } })).count,
      ...(await find({ collection: "notes", where: { body: { in: ["m1", "m2"] } }, sort: [{ body: "asc" }] })).map(time),
    ],
  };
}
// A boolean watched field, with a guard and an increment on the same update.
export async function guarded() {
  const chore = await create({ collection: "chores", data: { done: false, points: 1 } });
  const refused = await update({ collection: "chores", id: chore.id, where: { points: { equals: 5 } }, data: { done: true } }).then(() => "written", (error) => error.code);
  const unstamped = (await findById({ collection: "chores", id: chore.id })).doneAt;
  const written = await update({ collection: "chores", id: chore.id, where: { points: { equals: 1 } }, data: { done: true, points: { $inc: 2 } } });
  const row = await findById({ collection: "chores", id: chore.id });
  return { refused, unstamped, written: [written.points, written.doneAt !== null], stored: [row.points, row.doneAt !== null] };
}
export async function windowCounts() {
  const now = Date.now();
  await createMany({ collection: "tickets", data: [
    { title: "w1", status: "Resolved", resolvedAt: new Date(now - 2 * DAY) },
    { title: "w2", status: "Resolved", resolvedAt: new Date(now - 30 * DAY) },
    { title: "w3", status: "Resolved" },
    { title: "w4", status: "Open", resolvedAt: new Date(now - DAY) },
  ] });
  const titled = { title: { in: ["w1", "w2", "w3", "w4"] } };
  async function counted(days) { return count({ collection: "tickets", where: { ...titled, resolvedAt: { days } } }); }
  return {
    lastWeek: await counted({ from: -6 }),
    beforeToday: await counted({ to: -1 }),
    today: await counted({ from: 0, to: 0 }),
    anyResolved: await count({ collection: "tickets", where: { ...titled, status: "Resolved" } }),
  };
}
export async function badWindow(input) {
  return count({ collection: "tickets", where: { resolvedAt: { days: input.data.days } } });
}
`;

describe.each(SQL_TEST_ENGINES)("a date's stamp rule on %s", (engine) => {
  let harness: CollectionContractHarness;
  beforeAll(async () => {
    harness = await openCollectionContract(engine, { source: SOURCE });
  }, 120_000);
  afterAll(() => harness?.close());

  it("stamps, keeps and clears the date through each authored write", async () => {
    const result = await harness.call("lifecycle", true);
    const now = (value: unknown) => {
      expect(typeof value).toBe("number");
      expect(value as number).toBeGreaterThanOrEqual(result.before);
      expect(value as number).toBeLessThanOrEqual(result.after);
      return value;
    };
    const DAY = 86_400_000;
    expect(result.created.open).toBeNull();
    now(result.created.resolved);
    // A date the write gives while the value holds is kept; while it does not, none is stored.
    expect(result.created.backdated).toBe(DAY);
    expect(result.created.openGiven).toBeNull();
    const stamp = now(result.reached[0]);
    expect(result.reached[1]).toBe(stamp);
    expect(result.resent).toEqual([stamp, stamp]);
    expect(result.titled).toEqual([stamp, stamp]);
    // Leaving the value clears the date, whatever the write gives for it.
    expect(result.reopened).toEqual([null, null]);
    // Each row keeps its own: a3 is stamped again, c keeps its date.
    expect(result.many[0]).toBe(2);
    now(result.many[1]);
    expect(result.many[2]).toBe(DAY);
  }, 60_000);

  it("stamps a creation date on each insert and keeps it through every update", async () => {
    const result = await harness.call("created", true);
    const DAY = 86_400_000;
    const now = (value: unknown) => {
      expect(typeof value).toBe("number");
      expect(value as number).toBeGreaterThanOrEqual(result.before);
      expect(value as number).toBeLessThanOrEqual(result.after);
      return value;
    };
    const [plain, nulled, imported, m1, m2] = result.created;
    now(plain);
    now(nulled);
    now(m1);
    // An insert that gives a date, such as an import of older records, keeps it.
    expect(imported).toBe(DAY);
    expect(m2).toBe(2 * DAY);
    // No update changes it: not a status change, not an empty date, not a new date.
    expect(result.closed).toEqual([plain, plain]);
    expect(result.cleared).toEqual([plain, plain]);
    expect(result.moved).toEqual([plain, plain]);
    expect(result.updatedMany).toEqual([2, m1, 2 * DAY]);
  }, 60_000);

  it("stamps on a boolean, after a guard that holds and beside an increment", async () => {
    expect(await harness.call("guarded", true)).toEqual({
      refused: "KST_WRITE_TARGET_STALE",
      unstamped: null,
      written: [3, true],
      stored: [3, true],
    });
  }, 60_000);

  it("counts only the dates inside a days window", async () => {
    // w2 is stale, w4 is open so has no date: neither counts in any window.
    expect(await harness.call("windowCounts", true)).toEqual({
      lastWeek: 2,
      beforeToday: 2,
      today: 1,
      anyResolved: 3,
    });
  }, 60_000);

  it("refuses a days window that is not whole days with from <= to", async () => {
    for (const days of [{}, { from: 1.5 }, { from: 2, to: 1 }, { from: -40_000 }, { since: 1 }])
      expect(
        await harness.call("badWindow", false, [{ days }]),
        JSON.stringify(days),
      ).toMatchObject({ code: "KST_COLLECTION_OPERATION_INVALID" });
  }, 60_000);
});
