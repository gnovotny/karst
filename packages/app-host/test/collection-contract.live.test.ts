import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectShape, renderKarstMetadataDdl } from "@karst/db/shape";
import { renderApprovedKitBootstrap } from "../../db/src/shape/kit-diff.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import {} from "../src/database-port.js";
import { ServerHost } from "../src/host.js";
import {
  checkAuthoredTransaction,
  checkCollectionContract,
  checkEngineParity,
  checkHandlerTransactions,
  checkLargeIn,
  checkRetainedReferenceDelete,
  openCollectionContract,
  type CollectionContractHarness,
} from "./fixtures/collection-engine-contract.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";

const SOURCE = `"use server";
import { aggregate, collection, create, createMany, distinct, find, findById, findOne, count, update, remove, updateMany, removeMany, relationshipOptions, drizzle, transaction } from "karst/db";
import { tasks, users, orders, defaultOrders } from "karst/db/schema";
import { and, count as sqlCount, eq, gt, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
const Users = collection("users", {
  name: { type: "text", required: true, unique: true },
  tasks: { type: "join", collection: "tasks", on: "owner" },
  profile: { type: "join", collection: "profiles", on: "user", hasMany: false },
}, { title: "name" });
const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "done"], default: "open" },
  amount: { type: "number" },
  done: { type: "boolean", default: false },
  due: { type: "date", default: 0 },
  owner: { type: "relationship", collection: "users" },
  notes: { type: "join", collection: "notes", on: "task" },
});
const Notes = collection("notes", {
  body: { type: "text" }, task: { type: "relationship", collection: "tasks", required: true },
});
const Profiles = collection("profiles", {
  bio: { type: "text" }, user: { type: "relationship", collection: "users", unique: true, required: true },
});
const Orders = collection("orders", {
  lines: { type: "json", required: true }, metadata: { type: "json" },
});
const DefaultOrders = collection("defaultOrders", {
  lines: { type: "json", required: true, default: [] },
  details: { type: "json", required: true, default: { flags: [false, "", null, -2.5], constructor: "own", ["__proto__"]: { saved: true } } },
  metadata: { type: "json", default: null },
});
const Bookings = collection("bookings", {
  title: { type: "text", required: true },
  seriesId: { type: "text" }, occurrenceKey: { type: "text" }, recurrenceEnd: { type: "date" },
  timezone: { type: "text", required: true, default: "UTC" },
  done: { type: "boolean", default: false },
});
const Customers = collection("customers", {
  name: { type: "text", required: true },
  invoices: { type: "join", collection: "invoices", on: "customer" },
});
const Invoices = collection("invoices", {
  status: { type: "enum", values: ["pending", "paid"], default: "pending" },
  amount: { type: "number" }, due: { type: "date" }, meta: { type: "json" },
  customer: { type: "relationship", collection: "customers" },
});
async function guardedAttempt(collection, id, where, data) {
  try { await update({ collection, id, where, data }); return "updated"; }
  catch (error) { return error.code ?? error.cause?.code; }
}
export async function guardedUpdates() {
  const customer = await create({ collection: "customers", data: { name: "Acme" } });
  const invoice = await create({ collection: "invoices", data: {
    amount: 10, due: new Date(86400000), meta: { a: 1 }, customerId: customer.id,
  } });
  const id = invoice.id;
  const paid = await update({ collection: "invoices", id, where: { status: { equals: "pending" } }, data: { status: "paid" } });
  const again = await guardedAttempt("invoices", id, { status: { equals: "pending" } }, { status: "paid" });
  const missingRow = await guardedAttempt("invoices", "00000000-0000-0000-0000-000000000000", { status: { equals: "paid" } }, { amount: 1 });
  const amount = { amount: 11 };
  const relation = {
    match: await guardedAttempt("invoices", id, { customer: { name: { equals: "Acme" } } }, amount),
    miss: await guardedAttempt("invoices", id, { customer: { name: { equals: "Other" } } }, amount),
    many: await guardedAttempt("customers", customer.id, { invoices: { some: { status: { equals: "paid" } } } }, { name: "Acme Ltd" }),
    manyMiss: await guardedAttempt("customers", customer.id, { invoices: { none: { status: { equals: "paid" } } } }, { name: "Lost" }),
  };
  const operators = {
    date: await guardedAttempt("invoices", id, { due: { equals: new Date(86400000) } }, amount),
    dateMiss: await guardedAttempt("invoices", id, { due: { greater_than: new Date(86400000) } }, amount),
    json: await guardedAttempt("invoices", id, { meta: { equals: { a: 1 } } }, amount),
    jsonMiss: await guardedAttempt("invoices", id, { meta: { equals: { a: 2 } } }, amount),
    number: await guardedAttempt("invoices", id, { amount: { greater_than: 10 } }, amount),
    or: await guardedAttempt("invoices", id, { or: [{ amount: { less_than: 0 } }, { status: { equals: "paid" } }] }, amount),
    empty: await guardedAttempt("invoices", id, {}, amount),
  };
  const selected = await update({ collection: "invoices", id, where: { status: { equals: "paid" } },
    data: { status: "pending" }, select: { status: true, customer: { select: { name: true } } } });
  const unchanged = await update({ collection: "invoices", id, where: { status: { equals: "pending" } },
    data: {}, select: { status: true, amount: true } });
  const unchangedMiss = await guardedAttempt("invoices", id, { status: { equals: "paid" } }, {});
  return { paid, again, missingRow, relation, operators, selected, unchanged, unchangedMiss };
}
export async function guardedCaught() {
  const invoice = await create({ collection: "invoices", data: { amount: 1 } });
  const earlier = await update({ collection: "invoices", id: invoice.id, data: { amount: 2 } });
  const code = await guardedAttempt("invoices", invoice.id, { amount: { equals: 1 } }, { amount: 3 });
  const later = await update({ collection: "invoices", id: invoice.id, data: { status: "paid" } });
  return { id: invoice.id, earlier: earlier.amount, code, later: later.status };
}
export async function guardedUncaught(input) {
  await update({ collection: "invoices", id: input.data, data: { amount: 100 } });
  await update({ collection: "invoices", id: input.data, where: { amount: { equals: 7 } }, data: { amount: 200 } });
}
export async function guardedMissOnly(input) {
  try { await update({ collection: "invoices", id: input.data, where: { amount: { equals: 7 } }, data: { amount: 200 } }); }
  catch (error) { return error.code ?? error.cause?.code; }
}
export async function guardedDeniedRelation(input) {
  return update({ collection: "invoices", id: input.data, where: { customer: { name: { equals: "Acme" } } }, data: { amount: 300 } });
}
export async function guardedWide(input) {
  await drizzle.execute(sql\`select 1\`);
  return update({ collection: "invoices", id: input.data, where: { status: { equals: "paid" } }, data: { amount: 42 }, select: { amount: true } });
}
async function incrementAttempt(id, data) {
  try { await update({ collection: "invoices", id, data }); return "updated"; }
  catch (error) { return error.code ?? error.cause?.code; }
}
export async function increments() {
  const blank = await create({ collection: "invoices", data: {} });
  const id = blank.id;
  const fromNull = await update({ collection: "invoices", id, data: { amount: { $inc: 3 } } });
  const withValue = await update({ collection: "invoices", id, data: { amount: { $inc: 2 }, status: "paid" }, select: { amount: true, status: true } });
  // The guard tests the field the write changes: the return read must not retest it.
  const counter = await update({ collection: "invoices", id, where: { amount: { greater_than: 4 } }, data: { amount: { $inc: -5 } }, select: { amount: true } });
  let exhausted;
  try { await update({ collection: "invoices", id, where: { amount: { greater_than: 0 } }, data: { amount: { $inc: -1 } } }); }
  catch (error) { exhausted = error.code ?? error.cause?.code; }
  const missing = await incrementAttempt("00000000-0000-0000-0000-000000000000", { amount: { $inc: 1 } });
  const other = await create({ collection: "invoices", data: { amount: 10, status: "pending" } });
  const many = await updateMany({ collection: "invoices", where: { status: { equals: "pending" } }, data: { amount: { $inc: 1 } } });
  const manyWithValue = await updateMany({ collection: "invoices", where: { id: { equals: other.id } }, data: { amount: { $inc: 1 }, status: "paid" } });
  const manyNone = await updateMany({ collection: "invoices", where: { id: { equals: "00000000-0000-0000-0000-000000000000" } }, data: { amount: { $inc: 1 } } });
  const afterMany = await findById({ collection: "invoices", id: other.id, select: { amount: true, status: true } });
  const refusals = {
    text: await incrementAttempt(id, { status: { $inc: 1 } }),
    object: await incrementAttempt(id, { amount: { add: 1 } }),
    extra: await incrementAttempt(id, { amount: { $inc: 1, x: 2 } }),
    string: await incrementAttempt(id, { amount: { $inc: "1" } }),
  };
  let created;
  try { await create({ collection: "invoices", data: { amount: { $inc: 1 } } }); }
  catch (error) { created = error.code ?? error.cause?.code; }
  let createdMany;
  try { await createMany({ collection: "invoices", data: [{ amount: { $inc: 1 } }] }); }
  catch (error) { createdMany = error.code ?? error.cause?.code; }
  // A json field's object stays data.
  const json = await update({ collection: "invoices", id, data: { meta: { $inc: 1 } }, select: { meta: true } });
  return { id, fromNull: fromNull.amount, withValue, counter, exhausted, missing, many, manyWithValue, manyNone, afterMany, refusals, created, createdMany, json };
}
export async function incrementOnly(input) {
  return update({ collection: "invoices", id: input.data, data: { amount: { $inc: 1 } }, select: { amount: true } });
}
export async function incrementOverflow() {
  const row = await create({ collection: "invoices", data: { amount: 1e308 } });
  return update({ collection: "invoices", id: row.id, data: { amount: { $inc: 1e308 } } });
}
export async function optionalCreate() {
  const omitted = await create({ collection: "bookings", data: {
    title: "Nonrecurring booking", seriesId: undefined, occurrenceKey: undefined,
    recurrenceEnd: undefined, timezone: undefined, done: undefined,
  } });
  const explicit = await create({ collection: "bookings", data: {
    title: "", seriesId: "", occurrenceKey: null, recurrenceEnd: null, timezone: "", done: false,
  } });
  return { omitted, explicit };
}
export async function optionalCreateRead() { return find({ collection: "bookings", sort: [{ title: "asc" }] }); }
export async function requiredUndefined() { return create({ collection: "tasks", data: { title: undefined } }); }
export async function jsonDefaults() {
  const ordinary = await create({ collection: "defaultOrders", data: {} });
  const native = await drizzle.insert(defaultOrders).values({}).returning();
  const changed = await update({ collection: "defaultOrders", id: ordinary.id,
    data: { lines: [{ sku: "override", note: null }], metadata: { edited: true } } });
  const fresh = await create({ collection: "defaultOrders", data: { lines: undefined, details: undefined, metadata: undefined } });
  return { ordinary, native, changed, fresh };
}
export async function jsonDefaultRead() { return find({ collection: "defaultOrders", sort: [{ id: "asc" }] }); }
export function jsonDefaultFacts() { return DefaultOrders.fields.details.default; }
export async function jsonDefaultNull() { return create({ collection: "defaultOrders", data: { lines: null } }); }
export async function jsonDocuments() {
  const lines = [{ sku: "A", quantity: 2, unitPrice: 3.5, note: null }, { sku: "B", quantity: 1, unitPrice: 4 }];
  const ordinary = await create({ collection: "orders", data: { lines, metadata: { note: "saved" } } });
  const native = await drizzle.insert(orders).values({ lines: [false, 0, "", null, { deep: [1, 2] }] })
    .returning({ id: orders.id, lines: orders.lines });
  const matched = await find({ collection: "orders", where: { lines: { equals: lines } }, select: { id: true } });
  const membership = await count({ collection: "orders", where: { lines: { in: [lines, []] } } });
  const excluded = await count({ collection: "orders", where: { lines: { not_in: [lines, null] } } });
  const changed = await update({ collection: "orders", id: ordinary.id, data: { metadata: null } });
  const absent = await count({ collection: "orders", where: { metadata: { equals: null } } });
  const exists = await count({ collection: "orders", where: { metadata: { exists: false } } });
  return { ordinary, native, matched, membership, excluded, changed, absent, exists };
}
export async function jsonRead() { return find({ collection: "orders", sort: [{ id: "asc" }] }); }
export async function jsonRollback() {
  await create({ collection: "orders", data: { lines: [{ sku: "rollback" }] } });
  await create({ collection: "orders", data: { lines: { quantity: undefined } } });
}
export async function jsonNativeInvalid() { return drizzle.insert(orders).values({ lines: { quantity: undefined } }); }
export async function jsonRequiredNull() { return create({ collection: "orders", data: { lines: null } }); }
export async function seedRows() {
  const ada = await create({ collection: "users", data: { name: "Ada" } });
  const grace = await create({ collection: "users", data: { name: "Grace" } });
  await create({ collection: "profiles", data: { userId: ada.id, bio: "engineer" } });
  const a = await create({ collection: "tasks", data: { title: "A", ownerId: ada.id, amount: 1 } });
  const b = await create({ collection: "tasks", data: { title: "B", ownerId: ada.id, amount: 2 } });
  const c = await create({ collection: "tasks", data: { title: "C", amount: null, status: null } });
  const d = await create({ collection: "tasks", data: { title: "D", ownerId: grace.id, amount: 4 } });
  await create({ collection: "notes", data: { taskId: a.id, body: "review" } });
  await create({ collection: "notes", data: { taskId: b.id, body: null } });
  await create({ collection: "notes", data: { taskId: c.id, body: "review" } });
  await create({ collection: "notes", data: { taskId: c.id, body: null } });
  return { ada, grace, a, b, c, d };
}
export async function relations() {
  return {
    every: await find({ collection: "tasks", where: { notes: { every: { body: { equals: "review" } } } }, select: { title: true }, sort: [{ title: "asc" }] }),
    some: await find({ collection: "tasks", where: { notes: { some: { body: { equals: "review" } } } }, select: { title: true }, sort: [{ title: "asc" }] }),
    none: await find({ collection: "tasks", where: { notes: { none: { body: { equals: "review" } } } }, select: { title: true }, sort: [{ title: "asc" }] }),
    count: await count({ collection: "tasks", where: { notes: { some: {} } } }),
    missingOwner: await count({ collection: "tasks", where: { owner: {} } }),
    nested: await find({ collection: "users", select: { name: true, profile: { select: { bio: true } },
      tasks: { select: { title: true }, sort: [{ title: "desc" }], limit: 1 } }, sort: [{ name: "asc" }] }),
    rootAndChild: await find({ collection: "users", where: { tasks: { some: { title: { equals: "B" } } } },
      select: { name: true, tasks: { where: { title: { equals: "A" } }, select: { title: true } } } }),
    optional: await findOne({ collection: "tasks", where: { title: { equals: "C" } }, select: { owner: { select: { name: true } } } }),
  };
}
export async function labelledRead() {
  return find({ collection: "tasks", labels: true, select: { title: true, ownerId: true }, sort: [{ title: "asc" }] });
}
export async function ownerOptions() { return relationshipOptions({ collection: "tasks", field: "ownerId" }); }
export async function computedOptions(input) { return relationshipOptions({ collection: "tasks", field: input.data as never }); }
export async function scalarFilters() {
  return {
    negativeNull: await count({ collection: "tasks", where: { status: { not_equals: "open" } } }),
    notIn: await count({ collection: "tasks", where: { status: { not_in: ["open", null] } } }),
    inEmpty: await count({ collection: "tasks", where: { status: { in: [] } } }),
    notInEmpty: await count({ collection: "tasks", where: { status: { not_in: [] } } }),
    exists: await count({ collection: "tasks", where: { amount: { exists: false } } }),
    compare: await count({ collection: "tasks", where: { amount: { greater_than: 1, less_than_equal: 4 } } }),
    date: await count({ collection: "tasks", where: { due: { equals: new Date(0) } } }),
    boolean: await count({ collection: "tasks", where: { done: { equals: false } } }),
    contains: await count({ collection: "tasks", where: { title: { contains: "a" } } }),
    literalWildcard: await count({ collection: "tasks", where: { title: { contains: "%" } } }),
    like: await count({ collection: "tasks", where: { title: { like: "_" } } }),
    notLikeNull: await count({ collection: "notes", where: { body: { not_like: "%review%" } } }),
    orEmpty: await count({ collection: "tasks", where: { or: [] } }),
    andEmpty: await count({ collection: "tasks", where: { and: [] } }),
    logical: await count({ collection: "tasks", where: { or: [{ title: { equals: "A" } }, { title: { equals: "B" } }], amount: { greater_than: 1 } } }),
  };
}
export async function changeRows() {
  const a = await findOne({ collection: "tasks", where: { title: { equals: "A" } } });
  const changed = await update({ collection: "tasks", id: a.id, data: { ownerId: null, amount: null }, select: { title: true, ownerId: true, amount: true } });
  const bulk = await updateMany({ collection: "tasks", where: { notes: { every: { body: { equals: "review" } } } }, data: { status: "done" } });
  const noMatches = await updateMany({ collection: "tasks", where: { title: { equals: "missing" } }, data: { status: "done" } });
  const transient = await create({ collection: "tasks", data: { title: "Temporary" } });
  const removed = await remove({ collection: "tasks", id: transient.id, select: { title: true } });
  const missing = await findById({ collection: "tasks", id: transient.id });
  const removedNotes = await removeMany({ collection: "notes", where: { body: { equals: null } } });
  return { changed, bulk, noMatches, removed, missing, removedNotes };
}
export async function pagination() {
  const pager = await create({ collection: "users", data: { name: "Pager" } });
  for (const i of [${Array.from({ length: 102 }, (_, i) => i).join(", ")}]) await create({ collection: "tasks", data: { title: "Paged", ownerId: pager.id } });
  const defaultRows = await find({ collection: "tasks", select: { id: true } });
  const allRows = await find({ collection: "tasks", select: { id: true }, limit: null });
  const repeated = await find({ collection: "tasks", select: { id: true }, limit: null });
  const page = await find({ collection: "tasks", select: { title: true }, sort: [{ title: "asc" }], offset: 1, limit: 2 });
  const nested = await findById({ collection: "users", id: pager.id, select: { tasks: { select: { id: true } } } });
  const nestedAll = await findById({ collection: "users", id: pager.id, select: { tasks: { select: { id: true }, limit: null } } });
  return { defaultRows, allRows, repeated, page, nested: nested.tasks.length, nestedAll: nestedAll.tasks.length };
}
export async function nativeRead() {
  return drizzle.select({ status: tasks.status, total: sqlCount() }).from(tasks).groupBy(tasks.status).orderBy(tasks.status);
}
export async function nativeHaving() {
  return drizzle.select({ status: tasks.status, total: sqlCount() }).from(tasks)
    .groupBy(tasks.status).having(gt(sqlCount(), 1));
}
export async function nativeOwnedJoin() {
  return drizzle.select({ title: tasks.title, owner: users.name })
    .from(tasks).innerJoin(users, eq(tasks.ownerId, users.id)).orderBy(tasks.title);
}
export async function nativeSelfJoin() {
  const peer = alias(tasks, "peer");
  return drizzle.select({ left: tasks.title, right: peer.title })
    .from(tasks).innerJoin(peer, and(eq(tasks.status, peer.status), ne(tasks.id, peer.id)))
    .orderBy(tasks.title, peer.title);
}
export function nativeSchemaMutation() {
  return {
    columnChanged: Reflect.set(tasks.title, "name", "status"),
    tableChanged: Reflect.set(tasks, "title", tasks.status),
    titleColumn: tasks.title.name,
  };
}
export async function deniedOrdinary() {
  return find({ collection: "tasks", select: { title: true } });
}
export async function deniedNative() {
  return drizzle.select({ title: tasks.title }).from(tasks);
}
export async function nativeAdvancedReads() {
  const totals = drizzle.$with("totals").as(
    drizzle.select({ status: tasks.status, total: sqlCount().as("total") }).from(tasks).groupBy(tasks.status)
  );
  const cte = await drizzle.with(totals).select({ status: totals.status, total: totals.total })
    .from(totals).orderBy(totals.status);
  const prepared = drizzle.select({ title: tasks.title }).from(tasks)
    .where(eq(tasks.title, sql.placeholder("title"))).prepare("by_title");
  return { cte, prepared: await prepared.execute({ title: "A" }) };
}
export async function nativeWrites() {
  const inserted = await drizzle.insert(tasks).values({ title: "Native", due: new Date(86400000) })
    .returning({ id: tasks.id, title: tasks.title, due: tasks.due });
  const changed = await drizzle.update(tasks).set({ done: true }).where(eq(tasks.id, inserted[0].id))
    .returning({ done: tasks.done });
  const removed = await drizzle.delete(tasks).where(eq(tasks.id, inserted[0].id))
    .returning({ title: tasks.title, due: tasks.due });
  return { inserted, changed, removed };
}
export async function rawException() {
  await drizzle.execute(sql\`update \${tasks} set title = null, status = 'outside' where title = 'B'\`);
  return find({ collection: "tasks", where: { title: { equals: null } }, select: { title: true, status: true } });
}
export async function bulkCreate(input) { return createMany({ collection: "tasks", data: input.data }); }
export async function bulkTransaction() {
  const before = await create({ collection: "tasks", data: { title: "Bulk before" }, select: { id: true } });
  const batch = await createMany({ collection: "tasks", data: [{ title: "Bulk A" }, { title: "Bulk B", status: "done" }] });
  const after = await create({ collection: "tasks", data: { title: "Bulk after" }, select: { id: true } });
  return { batch, different: before.id !== after.id };
}
export async function bulkRollback() {
  await create({ collection: "tasks", data: { title: "Bulk rolled back before" } });
  await createMany({ collection: "tasks", data: [{ title: "Bulk rolled back batch" }] });
  throw new Error("rollback requested");
}
export async function bulkCaught() {
  await create({ collection: "tasks", data: { title: "Bulk preserved before" } });
  try { await createMany({ collection: "tasks", data: [{ title: "must not insert" }, {}, { title: "bad", status: "outside" }] }); }
  catch (error) { return error.repair; }
}
export async function requiredNull() { return create({ collection: "tasks", data: { title: null } }); }
export async function invalidEnum() { return create({ collection: "tasks", data: { title: "bad", status: "outside" } }); }
export async function nativeRequiredNull() { return drizzle.insert(tasks).values({ title: null }); }
export async function nativeInvalidEnum() { return drizzle.insert(tasks).values({ title: "bad", status: "outside" }); }
export async function missingUpdate() { return update({ collection: "tasks", id: "00000000-0000-0000-0000-000000000000", data: { title: "missing" } }); }
export async function missingRemove() { return remove({ collection: "tasks", id: "00000000-0000-0000-0000-000000000000" }); }
export async function rollback() { await create({ collection: "tasks", data: { title: "Rollback" } }); throw new Error("rollback requested"); }
export async function taskCountsByOwner() {
  return aggregate({ collection: "tasks", groupBy: ["ownerId"], measures: { count: { count: true } } });
}
export async function taskCountsByOwnerNative() {
  return drizzle.select({ ownerId: tasks.ownerId, count: sqlCount() }).from(tasks).groupBy(tasks.ownerId);
}
export async function taskMeasures() {
  const grouped = await aggregate({
    collection: "tasks",
    where: { owner: { name: { in: ["Ada", "Grace"] } } },
    groupBy: ["status"],
    measures: {
      tasks: { count: true }, total: { sum: "amount" }, mean: { average: "amount" },
      low: { min: "amount" }, high: { max: "amount" }, first: { min: "due" }, last: { max: "due" },
    },
    sort: [{ tasks: "desc" }],
  });
  const [all] = await aggregate({ collection: "tasks", measures: { total: { sum: "amount" }, mean: { average: "amount" } } });
  const [none] = await aggregate({
    collection: "tasks", where: { title: { equals: "No such task" } },
    measures: { tasks: { count: true }, total: { sum: "amount" }, mean: { average: "amount" }, first: { min: "due" } },
  });
  return { grouped, dates: grouped.map((row) => row.first instanceof Date),
    numbers: [typeof all.total, typeof all.mean], all, none };
}
export async function taskValues() {
  const statuses = await distinct({ collection: "tasks", field: "status" });
  const owners = await distinct({ collection: "tasks", field: "ownerId", where: { owner: { name: { equals: "Ada" } } } });
  const newest = await distinct({ collection: "tasks", field: "due", sort: "desc", limit: 1 });
  return { statuses, owners: owners.length, limited: await distinct({ collection: "tasks", field: "status", limit: 1 }),
    newest: newest[0] instanceof Date };
}
export async function invalidMeasure() {
  return aggregate({ collection: "tasks", measures: { total: { sum: "title" } } });
}
export async function invalidDistinct() {
  return distinct({ collection: "orders", field: "lines" });
}
export async function restrictedDelete() {
  const ada = await findOne({ collection: "users", where: { name: { equals: "Ada" } } });
  return remove({ collection: "users", id: ada.id });
}
export async function duplicateUser() { return create({ collection: "users", data: { name: "Ada" } }); }
export async function nativeDuplicateRows() {
  return drizzle.insert(users).values([{ name: "Fresh" }, { name: "Ada" }]);
}
export async function caughtDuplicate() {
  const before = await create({ collection: "users", data: { name: "Caught before" } });
  const codes = [];
  try { await create({ collection: "users", data: { name: "Ada" } }); } catch (error) { codes.push(error.cause?.code); }
  try { await createMany({ collection: "users", data: [{ name: "Caught prefix" }, { name: "Ada" }] }); } catch (error) { codes.push(error.cause?.code); }
  const after = await create({ collection: "users", data: { name: "Caught after" } });
  return { codes, before: before.name, after: after.name };
}
export async function caughtPartial() {
  // The first update succeeds and the second violates the unique name, so the
  // operation fails after writing users; its rollback must undo that write.
  let failed = false;
  try { await updateMany({ collection: "users", where: { name: { in: ["Caught after", "Caught before"] } }, data: { name: "Collide" } }); }
  catch { failed = true; }
  const task = await findOne({ collection: "tasks", where: { title: { equals: "A" } } });
  await create({ collection: "notes", data: { taskId: task.id, body: "review" } });
  return failed;
}
export async function uncaughtDuplicate() {
  await create({ collection: "users", data: { name: "Uncaught before" } });
  await create({ collection: "users", data: { name: "Ada" } });
}
export async function groupedWrites() {
  const kept = await transaction(async () => {
    await create({ collection: "users", data: { name: "Group kept" } });
    let outcome = "not caught";
    try { await create({ collection: "users", data: { name: "Group kept" } }); } catch { outcome = "caught"; }
    await create({ collection: "users", data: { name: "Group kept after" } });
    return outcome;
  });
  let thrown = "not thrown";
  try {
    await transaction(async () => {
      await create({ collection: "users", data: { name: "Group discarded" } });
      throw new Error("declined");
    });
  } catch (error) {
    thrown = error.message;
  }
  return { kept, thrown };
}
export async function groupedChangeScope() {
  const task = await findOne({ collection: "tasks", where: { title: { equals: "A" } } });
  await create({ collection: "notes", data: { taskId: task.id, body: "Group scope" } });
  let outcome = "not thrown";
  try {
    await transaction(async () => {
      await create({ collection: "users", data: { name: "Group discarded" } });
      throw new Error("declined");
    });
  } catch (error) {
    outcome = error.message;
  }
  return outcome;
}
export async function groupedRollback() {
  await transaction(async () => { await create({ collection: "users", data: { name: "Group of a failed call" } }); });
  throw new Error("rollback requested");
}
export async function groupedUnawaited() {
  void transaction(async () => { await create({ collection: "users", data: { name: "Group unawaited" } }); });
  return "returned";
}
export async function nativeCaughtRows() {
  try {
    await drizzle.insert(users).values([{ name: "Caught" }, { name: "Ada" }]);
  } catch {
    return "caught";
  }
  return "inserted";
}
`;

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

describe("production collection contract on postgres", () => {
  it("preserves selection, predicates, pagination and transaction semantics on the real adapter", async () => {
    // Analysis on: the denied routes' exact reads below are the derived envelope.
    const project = await deriveProject([{ path: "app/main.ts", source: SOURCE }], {
      routing: undefined,
      effectsAnalysis: true,
    });
    const file = project.files[0]!;
    const published = await buildPartitionedVersionArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId: "collection-postgres",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: file.imports, modulePath: file.path },
    });
    const deniedNames = new Set(["app/main.ts/deniedOrdinary", "app/main.ts/deniedNative"]);
    const tasksEntity = published.serverTableEntities?.["public.tasks"];
    if (!tasksEntity) throw new Error("published task table has no entity authority");
    for (const route of published.routes.filter((entry) => deniedNames.has(entry.path))) {
      expect(route.envelope.effects).toContainEqual({
        kind: "reads",
        subject: tasksEntity,
        tier: "exact",
      });
    }
    const artifact = {
      ...published,
      routes: published.routes.map((route) =>
        deniedNames.has(route.path)
          ? { ...route, envelope: { ...route.envelope, effects: [] } }
          : route.path === "app/main.ts/guardedDeniedRelation"
            ? {
                ...route,
                envelope: {
                  ...route.envelope,
                  effects: route.envelope.effects.filter(
                    (effect) => effect.subject !== "customers",
                  ),
                },
              }
            : route,
      ),
    };
    expect(
      artifact.routes
        .filter((route) => deniedNames.has(route.path))
        .map((route) => route.path)
        .sort(),
    ).toEqual([...deniedNames].sort());
    const projection = projectShape(artifact.entities ?? []);
    const bootstrap =
      renderKarstMetadataDdl() + "\n" + (await renderApprovedKitBootstrap(projection));
    const root = await mkdtemp(join(tmpdir(), "karst-contract-postgres-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const store = new FsArtifactStore(root);
    await store.publish(artifact);
    const postgres = await openPostgresTestDatabase();
    cleanup.push(() => postgres.close());
    let observeDenial = false;
    const denialSql: string[] = [];
    await postgres.exec(bootstrap);
    const port = postgres.port((sql) => {
      if (observeDenial) denialSql.push(sql);
    });
    const query = (sql: string, params?: readonly unknown[]) => postgres.query(sql, params);
    const host = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port: 0,
      pg: postgres.config,
      authToken: "collection-contract",
      applicationDatabasePort: port,
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    });
    cleanup.push(() => host.close());
    await host.listen();
    await host.activate(artifact.v);
    const call = async (route: string, success = true, args: unknown[] = []): Promise<any> => {
      const response = await fetch(`http://127.0.0.1:${host.port()}/app/main.ts/${route}`, {
        method: "POST",
        headers: {
          authorization: "Bearer collection-contract",
          "content-type": "application/json",
        },
        body: JSON.stringify(args.length ? { data: args[0] } : {}),
      });
      const body = await response.json();
      if (success)
        expect(
          { status: response.status, body },
          `${route}: ${JSON.stringify(body)}`,
        ).toMatchObject({ status: 200, body: { ok: true } });
      else expect(response.status, `${route}: ${JSON.stringify(body)}`).not.toBe(200);
      return success ? body.value : body;
    };
    const seeded = await call("seedRows");
    expect(Object.keys(seeded.a).sort()).toEqual([
      "amount",
      "done",
      "due",
      "id",
      "ownerId",
      "status",
      "title",
    ]);
    expect(seeded.a).toMatchObject({
      title: "A",
      status: "open",
      done: false,
      due: "1970-01-01T00:00:00.000Z",
    });
    expect(seeded.c.status).toBeNull();
    expect(await call("relations")).toEqual({
      every: [{ title: "A" }, { title: "D" }],
      some: [{ title: "A" }, { title: "C" }],
      none: [{ title: "B" }, { title: "D" }],
      count: 3,
      missingOwner: 3,
      nested: [
        { name: "Ada", profile: { bio: "engineer" }, tasks: [{ title: "B" }] },
        { name: "Grace", profile: null, tasks: [{ title: "D" }] },
      ],
      rootAndChild: [{ name: "Ada", tasks: [{ title: "A" }] }],
      optional: { owner: null },
    });
    // `taskCountsByOwner` from the guidance returns the same rows in both spellings.
    const byOwner = (rows: { ownerId: string | null; count: number }[]) =>
      [...rows].sort((a, b) => String(a.ownerId).localeCompare(String(b.ownerId)));
    const counted = await call("taskCountsByOwner");
    expect(counted.length).toBeGreaterThan(1);
    expect(byOwner(counted)).toEqual(byOwner(await call("taskCountsByOwnerNative")));
    const reads = (name: string) =>
      artifact.routes.find((route) => route.path === `app/main.ts/${name}`)!.envelope.effects;
    expect(reads("taskMeasures")).toContainEqual({
      kind: "reads",
      subject: published.serverTableEntities?.["public.users"],
      tier: "exact",
    });
    expect(reads("taskCountsByOwner").filter((effect) => effect.kind === "writes")).toEqual([]);
    const epoch = "1970-01-01T00:00:00.000Z";
    expect(await call("taskMeasures")).toEqual({
      grouped: [
        {
          status: "open",
          tasks: 3,
          total: 7,
          mean: 7 / 3,
          low: 1,
          high: 4,
          first: epoch,
          last: epoch,
        },
      ],
      dates: [true],
      numbers: ["number", "number"],
      all: { total: 7, mean: 7 / 3 },
      none: { tasks: 0, total: null, mean: null, first: null },
    });
    expect(await call("taskValues")).toEqual({
      statuses: ["open", null],
      owners: 1,
      limited: ["open"],
      newest: true,
    });
    expect(await call("invalidMeasure", false)).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
    });
    expect(await call("invalidDistinct", false)).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
    });
    // A labelled read joins users in the same statement; the route envelope admits it.
    const usersEntity = published.serverTableEntities?.["public.users"];
    expect(
      artifact.routes.find((route) => route.path === "app/main.ts/labelledRead")!.envelope.effects,
    ).toContainEqual({ kind: "reads", subject: usersEntity, tier: "exact" });
    expect(await call("labelledRead")).toEqual([
      {
        title: "A",
        ownerId: seeded.ada.id,
        _label: seeded.a.id,
        _labels: { ownerId: { label: "Ada", collection: "users", field: "name" } },
      },
      {
        title: "B",
        ownerId: seeded.ada.id,
        _label: seeded.b.id,
        _labels: { ownerId: { label: "Ada", collection: "users", field: "name" } },
      },
      { title: "C", ownerId: null, _label: seeded.c.id, _labels: {} },
      {
        title: "D",
        ownerId: seeded.grace.id,
        _label: seeded.d.id,
        _labels: { ownerId: { label: "Grace", collection: "users", field: "name" } },
      },
    ]);
    // relationshipOptions reads only the target (users, titled): the worker's physical reach passes
    // the route's exact envelope for a literal pair and for a computed field.
    for (const route of ["ownerOptions", "computedOptions"]) {
      expect(
        artifact.routes
          .find((entry) => entry.path === `app/main.ts/${route}`)!
          .envelope.effects.filter((effect) => effect.kind === "reads"),
        route,
      ).toEqual([{ kind: "reads", subject: usersEntity, tier: "exact" }]);
    }
    const ownerOptions = [
      { value: seeded.ada.id, label: "Ada" },
      { value: seeded.grace.id, label: "Grace" },
    ];
    expect(await call("ownerOptions")).toEqual(ownerOptions);
    expect(await call("computedOptions", true, ["ownerId"])).toEqual(ownerOptions);
    const touchesTasks = (sql: string): boolean =>
      /\b(?:from|join)\s+(?:(?:"public"|public)\.)?(?:"tasks"|tasks)(?=\s|$)/iu.test(sql);
    observeDenial = true;
    expect(await call("scalarFilters")).toEqual({
      negativeNull: 1,
      notIn: 0,
      inEmpty: 0,
      notInEmpty: 4,
      exists: 1,
      compare: 2,
      date: 4,
      boolean: 4,
      contains: 1,
      literalWildcard: 0,
      like: 4,
      notLikeNull: 2,
      orEmpty: 0,
      andEmpty: 4,
      logical: 1,
    });
    expect(denialSql.some(touchesTasks), "adapter observer must see an admitted task read").toBe(
      true,
    );
    denialSql.length = 0;
    for (const route of ["deniedOrdinary", "deniedNative"]) {
      expect(await call(route, false), route).toMatchObject({
        code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      });
    }
    observeDenial = false;
    expect(denialSql.filter(touchesTasks)).toEqual([]);
    const changeCount = async (): Promise<number> =>
      Number((await query("select count(*)::int as n from karst.change_facts")).rows[0]!.n);
    const beforeRefusals = await changeCount();
    expect(beforeRefusals).toBeGreaterThan(0);
    for (const route of [
      "requiredNull",
      "requiredUndefined",
      "invalidEnum",
      "nativeRequiredNull",
      "nativeInvalidEnum",
      "missingUpdate",
      "missingRemove",
      "rollback",
      "restrictedDelete",
      "duplicateUser",
    ]) {
      const refused = await call(route, false);
      const expectedCodes: Record<string, string> = {
        requiredNull: "KST_FIELD_TYPE_MISMATCH",
        invalidEnum: "KST_ENUM_VALUE_INVALID",
        nativeRequiredNull: "KST_FIELD_TYPE_MISMATCH",
        requiredUndefined: "KST_COLLECTION_OPERATION_INVALID",
        nativeInvalidEnum: "KST_ENUM_VALUE_INVALID",
        missingUpdate: "KST_WRITE_TARGET_STALE",
        missingRemove: "KST_WRITE_TARGET_STALE",
      };
      if (expectedCodes[route]) expect(refused.code, route).toBe(expectedCodes[route]);
      expect((await query("select count(*)::int as n from tasks")).rows).toEqual([{ n: 4 }]);
      expect(await changeCount(), `${route} must leave no committed change fact`).toBe(
        beforeRefusals,
      );
    }
    // A later row's unique violation fails the whole row list, even when authored code catches it.
    for (const route of ["nativeDuplicateRows", "nativeCaughtRows"]) {
      await call(route, false);
      expect((await query("select name from users order by name")).rows, route).toEqual([
        { name: "Ada" },
        { name: "Grace" },
      ]);
      expect(await changeCount(), `${route} must leave no committed change fact`).toBe(
        beforeRefusals,
      );
    }
    // Each collection operation runs under its own savepoint: a caught unique violation
    // (single row or a row list) undoes only that operation, and the other writes commit.
    const caughtDuplicate = await call("caughtDuplicate");
    expect(caughtDuplicate).toMatchObject({ before: "Caught before", after: "Caught after" });
    expect(caughtDuplicate.codes).toHaveLength(2);
    expect(caughtDuplicate.codes[0]).toEqual(expect.any(String));
    expect(caughtDuplicate.codes[1]).toBe(caughtDuplicate.codes[0]);
    expect((await query("select name from users order by name")).rows).toEqual([
      { name: "Ada" },
      { name: "Caught after" },
      { name: "Caught before" },
      { name: "Grace" },
    ]);
    const afterCaught = await changeCount();
    expect(afterCaught).toBeGreaterThan(beforeRefusals);
    expect(await call("uncaughtDuplicate", false)).toMatchObject({
      code: caughtDuplicate.codes[0],
    });
    expect((await query("select name from users order by name")).rows).toEqual([
      { name: "Ada" },
      { name: "Caught after" },
      { name: "Caught before" },
      { name: "Grace" },
    ]);
    expect(await changeCount(), "uncaughtDuplicate must leave no committed change fact").toBe(
      afterCaught,
    );
    // A rolled-back operation's table leaves the invocation's recorded change scope.
    expect(await call("caughtPartial")).toBe(true);
    expect((await query("select name from users order by name")).rows).toEqual([
      { name: "Ada" },
      { name: "Caught after" },
      { name: "Caught before" },
      { name: "Grace" },
    ]);
    expect(
      (
        await query(`select scope from karst.change_facts
      where position = (select max(position) from karst.change_facts) order by ordinal`)
      ).rows,
    ).toEqual([{ scope: "notes" }]);
    // A `transaction` in a server function: a savepoint in the request's transaction.
    expect(await call("groupedWrites")).toEqual({ kept: "caught", thrown: "declined" });
    const groupedNames = async (): Promise<string[]> =>
      (await query("select name from users where name like 'Group%' order by name")).rows.map(
        (row) => String(row.name),
      );
    expect(await groupedNames()).toEqual(["Group kept", "Group kept after"]);
    expect(await call("groupedRollback", false)).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    expect(await groupedNames()).toEqual(["Group kept", "Group kept after"]);
    expect(await call("groupedUnawaited", false)).toMatchObject({
      code: "KST_CAPABILITY_USED_AFTER_RETURN",
    });
    expect(await groupedNames()).toEqual(["Group kept", "Group kept after"]);
    // A discarded `transaction` leaves the invocation's recorded change scope too.
    expect(await call("groupedChangeScope")).toBe("declined");
    expect(
      (
        await query(`select scope from karst.change_facts
      where position = (select max(position) from karst.change_facts) order by ordinal`)
      ).rows,
    ).toEqual([{ scope: "notes" }]);
    await query("delete from users where name like 'Group%'");
    await query("delete from notes where body = 'Group scope'");
    expect(await call("changeRows")).toEqual({
      changed: { title: "A", ownerId: null, amount: null },
      bulk: { count: 2 },
      noMatches: { count: 0 },
      removed: { title: "Temporary" },
      missing: null,
      removedNotes: { count: 2 },
    });
    const native = await call("nativeWrites");
    expect(native.inserted).toEqual([
      { id: expect.any(String), title: "Native", due: "1970-01-02T00:00:00.000Z" },
    ]);
    expect(native.changed).toEqual([{ done: true }]);
    expect(native.removed).toEqual([{ title: "Native", due: "1970-01-02T00:00:00.000Z" }]);
    expect(await call("nativeRead")).toEqual([
      { status: "done", total: 2 },
      { status: "open", total: 1 },
      { status: null, total: 1 },
    ]);
    expect(await call("nativeHaving")).toEqual([{ status: "done", total: 2 }]);
    expect(await call("nativeOwnedJoin")).toEqual([
      { title: "B", owner: "Ada" },
      { title: "D", owner: "Grace" },
    ]);
    expect(await call("nativeSelfJoin")).toEqual([
      { left: "A", right: "D" },
      { left: "D", right: "A" },
    ]);
    expect(await call("nativeSchemaMutation")).toEqual({
      columnChanged: false,
      tableChanged: false,
      titleColumn: "title",
    });
    expect(await call("nativeAdvancedReads")).toEqual({
      cte: [
        { status: "done", total: 2 },
        { status: "open", total: 1 },
        { status: null, total: 1 },
      ],
      prepared: [{ title: "A" }],
    });
    const guarded = await call("guardedUpdates");
    expect(guarded).toMatchObject({
      // The return read drops the guard: this row no longer matches `pending`.
      paid: { status: "paid", amount: 10 },
      again: "KST_WRITE_TARGET_STALE",
      missingRow: "KST_WRITE_TARGET_STALE",
      relation: {
        match: "updated",
        miss: "KST_WRITE_TARGET_STALE",
        many: "updated",
        manyMiss: "KST_WRITE_TARGET_STALE",
      },
      operators: {
        date: "updated",
        dateMiss: "KST_WRITE_TARGET_STALE",
        json: "updated",
        jsonMiss: "KST_WRITE_TARGET_STALE",
        number: "updated",
        or: "updated",
        empty: "updated",
      },
      selected: { status: "pending", customer: { name: "Acme Ltd" } },
      unchanged: { status: "pending", amount: 11 },
      unchangedMiss: "KST_WRITE_TARGET_STALE",
    });
    // A caught miss keeps the operation's earlier and later writes, and records a change fact.
    const beforeCaught = await changeCount();
    const caughtGuard = await call("guardedCaught");
    expect(caughtGuard).toMatchObject({
      earlier: 2,
      code: "KST_WRITE_TARGET_STALE",
      later: "paid",
    });
    expect(
      (await query("select amount, status from invoices where id = $1", [caughtGuard.id])).rows,
    ).toEqual([{ amount: 2, status: "paid" }]);
    expect(await changeCount()).toBe(beforeCaught + 1);
    // An uncaught miss rolls the invocation back; a caught miss alone writes no change fact.
    const afterGuardedCaught = await changeCount();
    expect(await call("guardedUncaught", false, [caughtGuard.id])).toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      repair: {
        id: "refresh-row-and-retry",
        params: { op: "update", entity: "invoices", id: caughtGuard.id },
      },
    });
    expect(await call("guardedMissOnly", true, [caughtGuard.id])).toBe("KST_WRITE_TARGET_STALE");
    expect(
      (await query("select amount from invoices where id = $1", [caughtGuard.id])).rows,
    ).toEqual([{ amount: 2 }]);
    expect(await changeCount()).toBe(afterGuardedCaught);
    // The related table in a guard needs its own read grant, and a db.* route states db.*.
    expect(await call("guardedDeniedRelation", false, [caughtGuard.id])).toMatchObject({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    });
    expect(await call("guardedWide", true, [caughtGuard.id])).toEqual({ amount: 42 });
    const incremented = await call("increments");
    expect(incremented).toMatchObject({
      fromNull: 3,
      withValue: { amount: 5, status: "paid" },
      counter: { amount: 0 },
      exhausted: "KST_WRITE_TARGET_STALE",
      missing: "KST_WRITE_TARGET_STALE",
      manyNone: { count: 0 },
      manyWithValue: { count: 1 },
      afterMany: { amount: 12, status: "paid" },
      refusals: {
        text: "KST_COLLECTION_OPERATION_INVALID",
        object: "KST_COLLECTION_OPERATION_INVALID",
        extra: "KST_COLLECTION_OPERATION_INVALID",
        string: "KST_COLLECTION_OPERATION_INVALID",
      },
      created: "KST_COLLECTION_OPERATION_INVALID",
      createdMany: "KST_BULK_CREATE_ROWS_INVALID",
      json: { meta: { $inc: 1 } },
    });
    expect(incremented.many.count).toBeGreaterThan(0);
    // An increment alone has no plain values, and it still writes and records a change fact.
    const beforeIncrement = await changeCount();
    expect(await call("incrementOnly", true, [incremented.id])).toEqual({ amount: 1 });
    expect(
      (await query("select amount from invoices where id = $1", [incremented.id])).rows,
    ).toEqual([{ amount: 1 }]);
    expect(await changeCount()).toBe(beforeIncrement + 1);
    expect(
      (
        await query(`select scope from karst.change_facts
      where position = (select max(position) from karst.change_facts) order by ordinal`)
      ).rows,
    ).toEqual([{ scope: "invoices" }]);
    // Overflow is not silent: PostgreSQL refuses it and the author sees the system fault.
    const beforeOverflow = await changeCount();
    expect(await call("incrementOverflow", false)).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
    });
    expect(await changeCount()).toBe(beforeOverflow);
    const beforeRaw = await changeCount();
    expect(await call("rawException")).toEqual([{ title: null, status: "outside" }]);
    expect(await changeCount()).toBeGreaterThan(beforeRaw);
    const paged = await call("pagination");
    expect(paged.defaultRows).toHaveLength(100);
    expect(paged.allRows).toHaveLength(106);
    expect(paged.defaultRows).toEqual(paged.allRows.slice(0, 100));
    expect(paged.allRows).toEqual(paged.repeated);
    expect(paged.page).toEqual([{ title: "C" }, { title: "D" }]);
    expect(paged).toMatchObject({ nested: 100, nestedAll: 102 });
    const documents = await call("jsonDocuments");
    const lines = [
      { sku: "A", quantity: 2, unitPrice: 3.5, note: null },
      { sku: "B", quantity: 1, unitPrice: 4 },
    ];
    expect(documents.ordinary).toMatchObject({ lines, metadata: { note: "saved" } });
    expect(documents.native).toEqual([
      { id: expect.any(String), lines: [false, 0, "", null, { deep: [1, 2] }] },
    ]);
    expect(documents.matched).toEqual([{ id: documents.ordinary.id }]);
    expect(documents).toMatchObject({
      membership: 1,
      excluded: 1,
      absent: 2,
      exists: 2,
      changed: { id: documents.ordinary.id, lines, metadata: null },
    });
    const savedDocuments = await call("jsonRead");
    expect(savedDocuments).toHaveLength(2);
    for (const route of ["jsonRollback", "jsonNativeInvalid", "jsonRequiredNull"]) {
      await call(route, false);
      expect(await call("jsonRead"), `${route} must preserve every committed document`).toEqual(
        savedDocuments,
      );
    }
    expect(
      (await query("select lines, metadata is null as cleared from orders order by id")).rows,
    ).toEqual(
      savedDocuments.map((row: { lines: unknown }) => ({ lines: row.lines, cleared: true })),
    );
    const defaulted = await call("jsonDefaults");
    const details = JSON.parse(
      '{"flags":[false,"",null,-2.5],"constructor":"own","__proto__":{"saved":true}}',
    );
    const nativeFacts = await call("jsonDefaultFacts");
    expect(nativeFacts).toEqual(details);
    expect(Object.hasOwn(nativeFacts, "__proto__")).toBe(true);
    for (const row of [defaulted.ordinary, defaulted.native[0], defaulted.fresh]) {
      expect(row).toMatchObject({ lines: [], details, metadata: null });
      expect(Object.hasOwn(row.details, "__proto__")).toBe(true);
      expect(Object.hasOwn(row.details, "constructor")).toBe(true);
    }
    expect(defaulted.changed).toMatchObject({
      id: defaulted.ordinary.id,
      lines: [{ sku: "override", note: null }],
      metadata: { edited: true },
      details,
    });
    const savedDefaults = await call("jsonDefaultRead");
    expect(savedDefaults).toHaveLength(3);
    expect(await call("jsonDefaultNull", false)).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH" });
    expect(await call("jsonDefaultRead")).toEqual(savedDefaults);
    expect(
      (await query('select lines, details, metadata from "defaultorders" order by id')).rows,
    ).toEqual(
      savedDefaults.map((row: { lines: unknown; details: unknown; metadata: unknown }) => ({
        lines: row.lines,
        details: row.details,
        metadata: row.metadata,
      })),
    );
    const optional = await call("optionalCreate");
    expect(optional.omitted).toMatchObject({
      title: "Nonrecurring booking",
      seriesId: null,
      occurrenceKey: null,
      recurrenceEnd: null,
      timezone: "UTC",
      done: false,
    });
    expect(optional.explicit).toMatchObject({
      title: "",
      seriesId: "",
      occurrenceKey: null,
      recurrenceEnd: null,
      timezone: "",
      done: false,
    });
    const savedBookings = await call("optionalCreateRead");
    expect(savedBookings).toEqual([optional.explicit, optional.omitted]);
    expect(
      (
        await query(
          'select title, "seriesId", "occurrenceKey", "recurrenceEnd", timezone, done from bookings order by title',
        )
      ).rows,
    ).toEqual(
      savedBookings.map(
        ({
          title,
          seriesId,
          occurrenceKey,
          recurrenceEnd,
          timezone,
          done,
        }: Record<string, unknown>) => ({
          title,
          seriesId,
          occurrenceKey,
          recurrenceEnd,
          timezone,
          done,
        }),
      ),
    );
    const beforeBulk = Number((await query("select count(*)::int as n from tasks")).rows[0]!.n);
    expect(await call("bulkCreate", true, [[]])).toEqual({ count: 0 });
    for (const [data, indexes, codes] of [
      [[{ title: "valid" }, {}], [1], ["KST_REQUIRED_FIELD_MISSING"]],
      [
        [{ title: "valid" }, {}, { title: "bad", status: "outside" }, { typo: 1 }, { title: null }],
        [1, 2, 3, 4],
        [
          "KST_REQUIRED_FIELD_MISSING",
          "KST_ENUM_VALUE_INVALID",
          "KST_COLLECTION_OPERATION_INVALID",
          "KST_FIELD_TYPE_MISMATCH",
        ],
      ],
    ] as const) {
      const refused = await call("bulkCreate", false, [data]);
      expect(refused).toMatchObject({
        code: "KST_BULK_CREATE_ROWS_INVALID",
        repair: {
          id: "correct-create-rows",
          params: {
            errors: indexes.map((index, offset) => ({
              index,
              diagnostic: { code: codes[offset], fault: "user" },
            })),
          },
        },
      });
      expect((await query("select count(*)::int as n from tasks")).rows).toEqual([
        { n: beforeBulk },
      ]);
    }
    await call("bulkRollback", false);
    expect((await query("select count(*)::int as n from tasks")).rows).toEqual([{ n: beforeBulk }]);
    const caught = await call("bulkCaught");
    expect(caught.params.errors.map((row: { index: number }) => row.index)).toEqual([1, 2]);
    expect((await query("select title from tasks where title = 'must not insert'")).rows).toEqual(
      [],
    );
    expect(await call("bulkTransaction")).toEqual({ batch: { count: 2 }, different: true });
    expect(
      (
        await query(
          "select title,status,done from tasks where title in ('Bulk A','Bulk B') order by title",
        )
      ).rows,
    ).toEqual([
      { title: "Bulk A", status: "open", done: false },
      { title: "Bulk B", status: "done", done: false },
    ]);
    expect(
      (await query("select count(*)::int as n, count(distinct id)::int as ids from tasks")).rows,
    ).toEqual([{ n: beforeBulk + 5, ids: beforeBulk + 5 }]);
    await host.close();
    const reopened = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port: 0,
      pg: postgres.config,
      authToken: "collection-contract",
      applicationDatabasePort: port,
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    });
    cleanup.push(() => reopened.close());
    await reopened.listen();
    await reopened.activate(artifact.v);
    const afterRestart = await fetch(`http://127.0.0.1:${reopened.port()}/app/main.ts/jsonRead`, {
      method: "POST",
      headers: { authorization: "Bearer collection-contract", "content-type": "application/json" },
      body: "{}",
    });
    expect(afterRestart.status).toBe(200);
    expect(await afterRestart.json()).toMatchObject({ ok: true, value: savedDocuments });
    const defaultsAfterRestart = await fetch(
      `http://127.0.0.1:${reopened.port()}/app/main.ts/jsonDefaultRead`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer collection-contract",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    expect(defaultsAfterRestart.status).toBe(200);
    expect(await defaultsAfterRestart.json()).toMatchObject({ ok: true, value: savedDefaults });
    const bookingsAfterRestart = await fetch(
      `http://127.0.0.1:${reopened.port()}/app/main.ts/optionalCreateRead`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer collection-contract",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    expect(bookingsAfterRestart.status).toBe(200);
    expect(await bookingsAfterRestart.json()).toMatchObject({ ok: true, value: savedBookings });
    const afterRestartWrite = await fetch(
      `http://127.0.0.1:${reopened.port()}/app/main.ts/jsonDocuments`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer collection-contract",
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    const afterRestartBody = await afterRestartWrite.json();
    expect({ status: afterRestartWrite.status, body: afterRestartBody }).toMatchObject({
      status: 200,
      body: {
        ok: true,
        value: {
          native: [{ lines: [false, 0, "", null, { deep: [1, 2] }] }],
          ordinary: { lines, metadata: { note: "saved" } },
          changed: { lines, metadata: null },
        },
      },
    });
  }, 120_000);
});

describe("the engine contract on pg", () => {
  let harness: CollectionContractHarness | undefined;

  afterEach(async () => {
    await harness?.close().catch(() => {});
    harness = undefined;
  });

  it("answers ordinary collection work", async () => {
    harness = await openCollectionContract("pg");
    await checkCollectionContract(harness);
  }, 120_000);

  it("answers what engines differ on the same", async () => {
    harness = await openCollectionContract("pg");
    await checkEngineParity(harness);
  }, 120_000);

  it(
    "refuses a delete a retained reference still needs",
    () => checkRetainedReferenceDelete("pg"),
    120_000,
  );

  it("answers a large in", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract("pg");
    await checkLargeIn(harness, 5_000);
  });

  it("keeps an authored transaction's rules", { timeout: 120_000 }, async () => {
    harness = await openCollectionContract("pg");
    await checkAuthoredTransaction(harness);
    await checkHandlerTransactions("pg");
  });
});
