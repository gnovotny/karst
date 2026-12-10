/**
 * Concurrent requests on one row, on real PostgreSQL: PGlite runs one transaction at a time and
 * could not show the race. The first request holds its row lock by waiting on a row this test has
 * locked, and each wait is observed in `pg_stat_activity`, so the order is forced, not timed.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import pg from "pg";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import { renderApprovedKitBootstrap } from "../../db/src/shape/kit-diff.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost } from "../src/host.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

/**
 * The body of the server function CreateLinkedRecordAction prints with totalField
 * (`create-linked.tsx`): a count of every linked record, the row's lock through a no-change
 * increment, a recount, then the create. `asSystem` is placed only in server bodies, so each entry repeats it.
 */
const BOOK = `
  const counted = async () =>
    await findById({ collection: "classes", id: parent, select: { capacity: true }, rollups: { taken: { from: "bookings", on: "classId", count: "all" } } });
  const before = await counted();
  if (before === null) return false;
  const capacity = before.capacity;
  if (typeof capacity === "number") {
    if (before._rollups.taken >= capacity) return false;
    await asSystem(() =>
      update({ collection: "classes", id: parent, where: { capacity: { equals: capacity } }, data: { capacity: { $inc: 0 } } }),
    );
    const after = await counted();
    if (after === null || after._rollups.taken >= capacity) return false;
  }
  await create({ collection: "bookings", data: { classId: parent } });
  return true;
`;

const SOURCE = `"use server";
import { asSystem } from "karst/auth";
import { collection, create, findById, update } from "karst/db";
const Orders = collection("orders", {
  status: { type: "enum", values: ["pending", "paid"], default: "pending" },
  receipt: { type: "blob" },
});
const Gates = collection("gates", { hits: { type: "number" } });
const Plain = collection("plain", {
  status: { type: "enum", values: ["pending", "paid"], default: "pending" },
});
const Stocks = collection("stocks", { stock: { type: "number" } });
const Classes = collection("classes", { capacity: { type: "number" } });
const Bookings = collection("bookings", { class: { type: "relationship", collection: "classes" } });
export async function seed() {
  return {
    lastSpot: await create({ collection: "classes", data: { capacity: 1 } }),
    order: await create({ collection: "orders", data: {} }),
    plain: await create({ collection: "plain", data: {} }),
    gate: await create({ collection: "gates", data: { hits: 0 } }),
    stock: await create({ collection: "stocks", data: { stock: 2 } }),
    lastStock: await create({ collection: "stocks", data: { stock: 1 } }),
  };
}
export async function decrementHolding(input) {
  const row = await update({ collection: "stocks", id: input.data.id, data: { stock: { $inc: -1 } } });
  await update({ collection: "gates", id: input.data.gate, data: { hits: 1 } });
  return row;
}
export async function decrement(input) {
  return update({ collection: "stocks", id: input.data.id, data: { stock: { $inc: -1 } } });
}
export async function decrementInStockHolding(input) {
  const row = await update({ collection: "stocks", id: input.data.id, where: { stock: { greater_than: 0 } }, data: { stock: { $inc: -1 } } });
  await update({ collection: "gates", id: input.data.gate, data: { hits: 1 } });
  return row;
}
export async function decrementInStock(input) {
  return update({ collection: "stocks", id: input.data.id, where: { stock: { greater_than: 0 } }, data: { stock: { $inc: -1 } } });
}
const pending = { status: { equals: "pending" } };
const paid = { status: "paid" };
export async function payOrdersHolding(input) {
  const row = await update({ collection: "orders", id: input.data.id, where: pending, data: paid });
  await update({ collection: "gates", id: input.data.gate, data: { hits: 1 } });
  return row;
}
export async function payPlainHolding(input) {
  const row = await update({ collection: "plain", id: input.data.id, where: pending, data: paid });
  await update({ collection: "gates", id: input.data.gate, data: { hits: 1 } });
  return row;
}
export async function payOrders(input) {
  return update({ collection: "orders", id: input.data.id, where: pending, data: paid });
}
export async function payPlain(input) {
  return update({ collection: "plain", id: input.data.id, where: pending, data: paid });
}
export async function bookHolding(input) {
  const booked = await (async (parent) => {${BOOK}})(input.data.id);
  await update({ collection: "gates", id: input.data.gate, data: { hits: 1 } });
  return booked;
}
export async function bookSpot(input) {
  return (async (parent) => {${BOOK}})(input.data.id);
}
`;

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** A host on its own database, its rows seeded, and a way to hold the winner on a locked gate. */
async function raceHost(tenantId: string) {
  const root = await mkdtemp(join(tmpdir(), "karst-guard-race-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const database = await openPostgresTestDatabase();
  cleanup.push(() => database.close());
  const project = await deriveProject([{ path: "app/main.ts", source: SOURCE }]);
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: project.files[0]!.imports, modulePath: "app/main.ts" },
  });
  await database.exec(
    `${renderKarstMetadataDdl()}\n${await renderApprovedKitBootstrap(
      projectShape(artifact.entities ?? []),
    )}\n${STORAGE_DDL}`,
  );
  await new FsArtifactStore(root).publish(artifact);
  const host = new ServerHost({
    tenantId,
    artifactRoot: root,
    port: 0,
    pg: database.config,
    authToken: "guard-race",
    applicationDatabasePort: database.port(),
    budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
  });
  cleanup.push(() => host.close());
  await host.listen();
  await host.activate(artifact.v);
  const post = async (route: string, data?: unknown): Promise<any> => {
    const response = await fetch(`http://127.0.0.1:${host.port()}/app/main.ts/${route}`, {
      method: "POST",
      headers: { authorization: "Bearer guard-race", "content-type": "application/json" },
      body: JSON.stringify(data === undefined ? {} : { data }),
    });
    return { status: response.status, body: await response.json() };
  };
  const seeded = (await post("seed")).body.value;
  const waiting = async (statement: RegExp): Promise<void> => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const { rows } = await database.query<{ query: string }>(
        `select query from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid()
            and wait_event_type = 'Lock'`,
      );
      if (rows.some((row) => statement.test(row.query))) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no session waited on ${statement}`);
  };
  /**
   * The winner's second write waits on a gate this test locked, so it keeps its lock on the row
   * while the loser queues behind it. Both waits are observed before the gate opens.
   */
  const race = async (
    winnerRoute: string,
    loserRoute: string,
    id: string,
    loserStatement: RegExp,
  ) => {
    const holder = new pg.Client(database.config);
    await holder.connect();
    cleanup.push(() => holder.end());
    await holder.query("begin");
    await holder.query(`select id from public.gates where id = $1 for update`, [seeded.gate.id]);
    const winner = post(winnerRoute, { id, gate: seeded.gate.id });
    await waiting(/^update "gates"/iu);
    const loser = post(loserRoute, { id });
    await waiting(loserStatement);
    await holder.query("rollback");
    return { winner: await winner, loser: await loser };
  };
  return { database, seeded, race };
}

const refused = (entity: string, id: string) => ({
  status: 409,
  body: {
    ok: false,
    code: "KST_WRITE_TARGET_STALE",
    fault: "user",
    repair: { id: "refresh-row-and-retry", params: { op: "update", entity, id } },
  },
});

it.each([
  ["no blob field", "plain", "Plain", /^update "plain"/iu],
  // Blob planning locks the row first, so the loser waits there and its guard then finds no match.
  ["a blob field", "orders", "Orders", /^select .* from "orders" .* for update/iu],
] as const)(
  "one of two updates where a status is still pending wins, on a collection with %s",
  async (_label, collection, route, loserStatement) => {
    const { database, seeded, race } = await raceHost(`guard-race-${collection}`);
    const id = seeded[collection === "orders" ? "order" : "plain"].id as string;
    const changeFacts = async () =>
      (await database.query(`select scope from karst.change_facts where scope = $1`, [collection]))
        .rows.length;
    const factsBefore = await changeFacts();
    const { winner, loser } = await race(`pay${route}Holding`, `pay${route}`, id, loserStatement);
    expect(winner).toMatchObject({
      status: 200,
      body: { ok: true, value: { id, status: "paid" } },
    });
    expect(loser).toMatchObject(refused(collection, id));
    expect((await database.query(`select status from public."${collection}"`)).rows).toEqual([
      { status: "paid" },
    ]);
    expect((await changeFacts()) - factsBefore).toBe(1);
  },
  120_000,
);

it("counts both of two concurrent decrements of one row", async () => {
  const { database, seeded, race } = await raceHost("guard-race-decrement");
  const id = seeded.stock.id as string;
  const { winner, loser } = await race("decrementHolding", "decrement", id, /^update "stocks"/iu);
  expect(winner).toMatchObject({ status: 200, body: { ok: true, value: { id, stock: 1 } } });
  expect(loser).toMatchObject({ status: 200, body: { ok: true, value: { id, stock: 0 } } });
  expect(
    (await database.query(`select stock from public.stocks where id = $1`, [id])).rows,
  ).toEqual([{ stock: 0 }]);
}, 120_000);

it("lets one of two decrements take the last unit when where tests the counter", async () => {
  const { database, seeded, race } = await raceHost("guard-race-counter");
  const id = seeded.lastStock.id as string;
  const { winner, loser } = await race(
    "decrementInStockHolding",
    "decrementInStock",
    id,
    /^update "stocks"/iu,
  );
  expect(winner).toMatchObject({ status: 200, body: { ok: true, value: { id, stock: 0 } } });
  expect(loser).toMatchObject(refused("stocks", id));
  expect(
    (await database.query(`select stock from public.stocks where id = $1`, [id])).rows,
  ).toEqual([{ stock: 0 }]);
}, 120_000);

// Without the lock, the loser counts no booking while the winner's insert is uncommitted and books
// a second spot in a class of one.
it("books the last spot of a class once when two bookings race", async () => {
  const { database, seeded, race } = await raceHost("guard-race-capacity");
  const id = seeded.lastSpot.id as string;
  const { winner, loser } = await race("bookHolding", "bookSpot", id, /^update "classes"/iu);
  expect(winner).toMatchObject({ status: 200, body: { ok: true, value: true } });
  expect(loser).toMatchObject({ status: 200, body: { ok: true, value: false } });
  expect(
    (
      await database.query(`select count(*)::int as n from public.bookings where "classId" = $1`, [
        id,
      ])
    ).rows,
  ).toEqual([{ n: 1 }]);
}, 120_000);
