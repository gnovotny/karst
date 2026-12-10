/**
 * The collection contract every engine answers the same: authored collection code served by a real
 * host, with no native Drizzle, whose SQL is Postgres's alone. `collection-contract.live.test.ts`
 * keeps the native half on Postgres.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectShape, renderKarstMetadataDdl, type ActivationInput } from "@karst/db/shape";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import { expect } from "vitest";

import { deriveProject } from "../../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../../authoring/src/publish.js";
import { renderApprovedKitBootstrap } from "../../../db/src/shape/kit-diff.js";
import { entityContentIdsFromArtifact } from "../../src/accepted-artifact-codec.js";
import { FsArtifactStore } from "../../src/artifact-store.js";
import type { VersionArtifact } from "../../src/artifact.js";
import { ServerHost, type HostConfig } from "../../src/host.js";
import { validateAnonymousPerimeterConfig } from "../../src/local-anonymous-perimeter.js";
import { runProductionProjectShapeLifecycle } from "../../src/shape-activation.js";
import {
  createShapeDatabaseTransactionBinding,
  resolveProjectServiceShapeActivationRefs,
} from "../../src/shape-database.js";
import {
  openTestEngineDatabase,
  type TestEngine,
  type TestEngineDatabase,
} from "./test-engine.js";

const SOURCE = `"use server";
import { aggregate, collection, create, createMany, distinct, drizzle, find, findById, findOne, count, update, remove, updateMany, removeMany, relationshipOptions, transaction } from "karst/db";
import { groups } from "karst/db/schema";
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
const Scores = collection("scores", {
  label: { type: "text" },
  rank: { type: "number", unique: true },
  kind: { type: "text", unique: true },
});
const Nodes = collection("nodes", {
  name: { type: "text", required: true },
  parent: { type: "relationship", collection: "nodes" },
  children: { type: "join", collection: "nodes", on: "parent" },
});
const Samples = collection("samples", {
  label: { type: "text", required: true },
  value: { type: "number" }, flag: { type: "boolean" }, at: { type: "date" }, doc: { type: "json" },
  group: { type: "relationship", collection: "groups" },
});
const Groups = collection("groups", {
  name: { type: "text", required: true },
  samples: { type: "join", collection: "samples", on: "group" },
});
const Slots = collection("slots", {
  starts: { type: "date", required: true },
  visits: { type: "join", collection: "visits", on: "slot" },
}, { title: "starts" });
const Visits = collection("visits", {
  who: { type: "text", required: true },
  slot: { type: "relationship", collection: "slots" },
});
const codeOf = async (attempt) => {
  try { await attempt(); return "ok"; }
  catch (error) { return error.code ?? error.cause?.code ?? "uncoded"; }
};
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
  // A json field's object stays data.
  const json = await update({ collection: "invoices", id, data: { meta: { $inc: 1 } }, select: { meta: true } });
  return { id, fromNull: fromNull.amount, withValue, counter, exhausted, missing, many, manyWithValue, manyNone, afterMany, json };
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
export async function jsonDefaults() {
  const ordinary = await create({ collection: "defaultOrders", data: {} });
  const changed = await update({ collection: "defaultOrders", id: ordinary.id,
    data: { lines: [{ sku: "override", note: null }], metadata: { edited: true } } });
  const fresh = await create({ collection: "defaultOrders", data: { lines: undefined, details: undefined, metadata: undefined } });
  return { ordinary, changed, fresh };
}
export async function jsonDocuments() {
  const lines = [{ sku: "A", quantity: 2, unitPrice: 3.5, note: null }, { sku: "B", quantity: 1, unitPrice: 4 }];
  const ordinary = await create({ collection: "orders", data: { lines, metadata: { note: "saved" } } });
  await create({ collection: "orders", data: { lines: [false, 0, "", null, { deep: [1, 2] }] } });
  const matched = await find({ collection: "orders", where: { lines: { equals: lines } }, select: { id: true } });
  const membership = await count({ collection: "orders", where: { lines: { in: [lines, []] } } });
  const excluded = await count({ collection: "orders", where: { lines: { not_in: [lines, null] } } });
  const changed = await update({ collection: "orders", id: ordinary.id, data: { metadata: null } });
  const absent = await count({ collection: "orders", where: { metadata: { equals: null } } });
  const exists = await count({ collection: "orders", where: { metadata: { exists: false } } });
  return { ordinary, matched, membership, excluded, changed, absent, exists };
}
export async function jsonRead() { return find({ collection: "orders", sort: [{ id: "asc" }] }); }
export async function jsonRollback() {
  await create({ collection: "orders", data: { lines: [{ sku: "rollback" }] } });
  await create({ collection: "orders", data: { lines: { quantity: undefined } } });
}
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
export async function labelledSort() {
  return find({ collection: "tasks", labels: true, select: { title: true, ownerId: true }, sort: [{ ownerId: "desc" }, { title: "asc" }] });
}
export async function ownerOptions() { return relationshipOptions({ collection: "tasks", field: "ownerId" }); }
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
export async function requiredNull() { return create({ collection: "tasks", data: { title: null } }); }
export async function invalidEnum() { return create({ collection: "tasks", data: { title: "bad", status: "outside" } }); }
export async function missingUpdate() { return update({ collection: "tasks", id: "00000000-0000-0000-0000-000000000000", data: { title: "missing" } }); }
export async function missingRemove() { return remove({ collection: "tasks", id: "00000000-0000-0000-0000-000000000000" }); }
export async function rollback() { await create({ collection: "tasks", data: { title: "Rollback" } }); throw new Error("rollback requested"); }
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
export async function restrictedDelete() {
  const ada = await findOne({ collection: "users", where: { name: { equals: "Ada" } } });
  return remove({ collection: "users", id: ada.id });
}
export async function duplicateUser() { return create({ collection: "users", data: { name: "Ada" } }); }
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
export async function nullOrder() {
  await createMany({ collection: "samples", data: [{ label: "low", value: 1 }, { label: "none" }, { label: "high", value: 2 }] });
  const asc = await find({ collection: "samples", sort: [{ value: "asc" }], select: { label: true } });
  const desc = await find({ collection: "samples", sort: [{ value: "desc" }], select: { label: true } });
  const distinctAsc = await distinct({ collection: "samples", field: "value" });
  const distinctDesc = await distinct({ collection: "samples", field: "value", sort: "desc" });
  return { asc: asc.map((row) => row.label), desc: desc.map((row) => row.label), distinctAsc, distinctDesc };
}
export async function uuidCase() {
  const group = await create({ collection: "groups", data: { name: "mixed" } });
  const mixed = group.id.toUpperCase();
  const byId = await findById({ collection: "groups", id: mixed, select: { name: true } });
  const byWhere = await count({ collection: "groups", where: { id: { equals: mixed } } });
  const byIn = await count({ collection: "groups", where: { id: { in: [mixed] } } });
  const sample = await create({ collection: "samples", data: { label: "cased", groupId: mixed } });
  const joined = await find({ collection: "groups", where: { id: { equals: mixed } }, select: { samples: { select: { label: true } } } });
  const byReference = await count({ collection: "samples", where: { groupId: { equals: mixed } } });
  const updated = await codeOf(() => update({ collection: "groups", id: mixed, data: { name: "renamed" } }));
  const named = await findById({ collection: "groups", id: group.id, select: { name: true } });
  const removed = await codeOf(() => remove({ collection: "groups", id: mixed }));
  const free = await create({ collection: "groups", data: { name: "free" } });
  const removedFree = await codeOf(() => remove({ collection: "groups", id: free.id.toUpperCase() }));
  const gone = await findById({ collection: "groups", id: free.id });
  return { lowered: sample.groupId === group.id, byId, byWhere, byIn, joined, byReference, updated, named, removed, removedFree, gone };
}
export async function malformedIds() {
  const group = await create({ collection: "groups", data: { name: "real" } });
  await update({ collection: "groups", id: group.id, data: { name: "real" } });
  await remove({ collection: "groups", id: group.id });
  await count({ collection: "samples" });
  const kept = await create({ collection: "groups", data: { name: "kept" } });
  const ABSENT_ID = "00000000-0000-8000-8000-000000000000";
  return {
    findById: await findById({ collection: "groups", id: "not-a-uuid" }),
    findOne: await findOne({ collection: "groups", where: { id: { equals: "not-a-uuid" } } }),
    where: await find({ collection: "groups", where: { id: { equals: "not-a-uuid" } } }),
    reference: await find({ collection: "samples", where: { groupId: { equals: "not-a-uuid" } } }),
    relation: await find({ collection: "samples", where: { groupId: { in: ["not-a-uuid"] } } }),
    nested: await find({ collection: "samples", where: { group: { id: { equals: "not-a-uuid" } } } }),
    notEquals: await count({ collection: "groups", where: { id: { not_equals: "not-a-uuid" } } }),
    notIn: await count({ collection: "groups", where: { id: { not_in: ["not-a-uuid"] } } }),
    inKeepsWellFormed: await count({ collection: "groups", where: { id: { in: ["not-a-uuid", kept.id] } } }),
    all: await count({ collection: "groups" }),
    update: await codeOf(() => update({ collection: "groups", id: "not-a-uuid", data: { name: "x" } })),
    updateMissing: await codeOf(() => update({ collection: "groups", id: ABSENT_ID, data: { name: "x" } })),
    remove: await codeOf(() => remove({ collection: "groups", id: "not-a-uuid" })),
    removeMissing: await codeOf(() => remove({ collection: "groups", id: ABSENT_ID })),
  };
}
export async function malformedReference() {
  return create({ collection: "samples", data: { label: "x", groupId: "not-a-uuid" } });
}
export async function nulText() {
  const row = await create({ collection: "samples", data: { label: "abc", doc: { key: "abc" } } });
  const n = (where) => count({ collection: "samples", where });
  return {
    created: await codeOf(() => create({ collection: "samples", data: { label: "a\\u0000b" } })),
    updated: await codeOf(() => update({ collection: "samples", id: row.id, data: { label: "a\\u0000b" } })),
    jsonValue: await codeOf(() => create({ collection: "samples", data: { label: "j", doc: { key: ["a\\u0000b"] } } })),
    jsonKey: await codeOf(() => create({ collection: "samples", data: { label: "j", doc: { ["a\\u0000b"]: 1 } } })),
    like: await codeOf(() => n({ label: { like: "abc\\u0000zzz" } })),
    contains: await codeOf(() => n({ label: { contains: "a\\u0000" } })),
    equals: await codeOf(() => n({ label: { equals: "abc\\u0000" } })),
    inList: await codeOf(() => n({ label: { in: ["abc", "abc\\u0000"] } })),
    jsonEquals: await codeOf(() => n({ doc: { equals: { key: "abc\\u0000" } } })),
    kept: await n({ label: { equals: "abc" } }),
  };
}
export async function unsortableFields() {
  return {
    top: await codeOf(() => find({ collection: "samples", sort: [{ doc: "asc" }] })),
    nested: await codeOf(() => find({ collection: "groups", select: { samples: { sort: [{ doc: "desc" }] } } })),
  };
}
const YEAR_100 = -59011459200000;
const YEAR_9999_END = 253402300799999;
export async function dateRange() {
  const first = await create({ collection: "samples", data: { label: "first", at: new Date(YEAR_100) } });
  const last = await create({ collection: "samples", data: { label: "last", at: new Date(YEAR_9999_END) } });
  const earlier = new Date(YEAR_100 - 1);
  const later = new Date(YEAR_9999_END + 1);
  return {
    first: first.at, last: last.at,
    earlier: await codeOf(() => create({ collection: "samples", data: { label: "x", at: earlier } })),
    later: await codeOf(() => create({ collection: "samples", data: { label: "x", at: later } })),
    updated: await codeOf(() => update({ collection: "samples", id: first.id, data: { at: later } })),
    filtered: await codeOf(() => count({ collection: "samples", where: { at: { greater_than: later } } })),
    matched: await count({ collection: "samples", where: { at: { in: [new Date(YEAR_100), new Date(YEAR_9999_END)] } } }),
  };
}
export async function largeIn(input) {
  const { labels, ids } = input.data;
  await createMany({ collection: "samples", data: [{ label: labels[0] }, { label: labels[labels.length - 1] }, { label: "outside" }] });
  const with_null = [null, ...labels];
  return {
    labels: await count({ collection: "samples", where: { label: { in: labels } } }),
    excluded: await count({ collection: "samples", where: { label: { not_in: labels } } }),
    ids: await count({ collection: "samples", where: { id: { in: ids } } }),
    groupsOfNull: await count({ collection: "samples", where: { groupId: { in: [null, ...ids] } } }),
    withNull: await count({ collection: "samples", where: { label: { in: with_null } } }),
    onlyNull: await count({ collection: "samples", where: { groupId: { in: [null] } } }),
    notOnlyNull: await count({ collection: "samples", where: { groupId: { not_in: [null] } } }),
    empty: await count({ collection: "samples", where: { label: { in: [] } } }),
  };
}
export async function relationJsonFilters() {
  const owner = await create({ collection: "groups", data: { name: "has doc" } });
  await create({ collection: "groups", data: { name: "no doc" } });
  await create({ collection: "samples", data: { label: "held", groupId: owner.id, doc: { b: [1, { y: 2, x: 1 }], a: null } } });
  const swapped = { a: null, b: [1, { x: 1, y: 2 }] };
  const names = async (where) => (await find({ collection: "groups", where, select: { name: true }, sort: [{ name: "asc" }] })).map((row) => row.name);
  return {
    some: await names({ samples: { some: { doc: { equals: swapped } } } }),
    none: await names({ samples: { none: { doc: { equals: swapped } } } }),
    listed: await names({ samples: { some: { doc: { in: [swapped, [1]] } } } }),
    up: await count({ collection: "samples", where: { group: { name: { equals: "has doc" } }, doc: { not_equals: {} } } }),
  };
}
export async function joinCounts() {
  const full = await create({ collection: "groups", data: { name: "counted full" } });
  const bare = await create({ collection: "groups", data: { name: "counted bare" } });
  await createMany({ collection: "samples", data: [{ label: "c1", groupId: full.id, at: new Date(172800000), flag: true }, { label: "c2", groupId: full.id, at: new Date(86400000) }] });
  return find({ collection: "groups", where: { id: { in: [full.id, bare.id] } }, select: { name: true }, rollups: { linked: { from: "samples", on: "groupId", count: true }, last: { from: "samples", on: "groupId", latest: "label", by: "at" }, firstAt: { from: "samples", on: "groupId", earliest: "at", by: "at" }, lastFlag: { from: "samples", on: "groupId", latest: "flag", by: "at" } }, sort: [{ name: "desc" }] });
}
export async function dateTitledLabels() {
  const late = await create({ collection: "slots", data: { starts: new Date(172800000) } });
  const early = await create({ collection: "slots", data: { starts: new Date(86400000) } });
  await create({ collection: "visits", data: { who: "late", slotId: late.id } });
  await create({ collection: "visits", data: { who: "early", slotId: early.id } });
  await create({ collection: "visits", data: { who: "none" } });
  const rows = await find({ collection: "visits", labels: true, select: { who: true, slotId: true }, sort: [{ slotId: "asc" }] });
  const options = await relationshipOptions({ collection: "visits", field: "slotId" });
  return {
    order: rows.map((row) => row.who),
    labels: rows.map((row) => row._labels.slotId?.label ?? null),
    labelDates: rows.map((row) => row._labels.slotId?.label instanceof Date),
    options: options.map((row) => row.label),
  };
}
export async function nativeRead() { return drizzle.select({ name: groups.name }).from(groups); }
export async function groupedWrites() {
  const kept = await transaction(async () => {
    await create({ collection: "customers", data: { name: "Group kept" } });
    await create({ collection: "users", data: { name: "Group unique" } });
    let outcome = "not caught";
    try { await create({ collection: "users", data: { name: "Group unique" } }); }
    catch (error) { outcome = error.cause?.code; }
    await create({ collection: "customers", data: { name: "Group kept after" } });
    return outcome;
  });
  let thrown = "not thrown";
  try {
    await transaction(async () => {
      await create({ collection: "customers", data: { name: "Group discarded" } });
      throw new Error("declined");
    });
  } catch (error) {
    thrown = error.message;
  }
  return { kept, thrown };
}
export async function groupedRollback() {
  await transaction(async () => { await create({ collection: "customers", data: { name: "Group of a failed call" } }); });
  throw new Error("rollback requested");
}
export async function groupedUnawaited() {
  void transaction(async () => { await create({ collection: "customers", data: { name: "Group unawaited" } }); });
  return "returned";
}
export async function failedReadUncaught() {
  return find({ collection: "samples", where: { label: { like: "%\\\\" } } });
}
export async function failedReadCaught() {
  try { await find({ collection: "samples", where: { label: { like: "%\\\\" } } }); return "read"; }
  catch (error) { return error.cause?.code ?? "no-cause"; }
}
export async function nonFiniteNumbers() {
  return {
    infinite: await codeOf(() => create({ collection: "samples", data: { label: "inf", value: Number.POSITIVE_INFINITY } })),
    notANumber: await codeOf(() => create({ collection: "samples", data: { label: "nan", value: Number.NaN } })),
  };
}
export async function jsonKeyOrder() {
  await create({ collection: "samples", data: { label: "doc", doc: { b: 2, a: { d: [1, { y: 1, x: 2 }], c: null } } } });
  const swapped = { a: { c: null, d: [1, { x: 2, y: 1 }] }, b: 2 };
  return {
    equals: await count({ collection: "samples", where: { doc: { equals: swapped } } }),
    inList: await count({ collection: "samples", where: { doc: { in: [swapped] } } }),
    notEquals: await count({ collection: "samples", where: { doc: { not_equals: swapped } } }),
    read: (await findOne({ collection: "samples", where: { label: { equals: "doc" } }, select: { doc: true } })).doc,
  };
}
export async function offsetWithoutLimit() {
  await createMany({ collection: "scores", data: [{ label: "a" }, { label: "b" }, { label: "c" }] });
  const rows = await find({ collection: "scores", sort: [{ label: "asc" }], offset: 1, limit: null, select: { label: true } });
  const none = await find({ collection: "scores", sort: [{ label: "asc" }], offset: 9, limit: null, select: { label: true } });
  return { rows: rows.map((row) => row.label), none };
}
export async function likeEscape() {
  for (const label of ["50% off", "50 percent off", "under_score", "underXscore", "back\\\\slash"])
    await create({ collection: "samples", data: { label } });
  const n = (where) => count({ collection: "samples", where: { label: where } });
  return {
    containsPercent: await n({ contains: "%" }),
    containsUnderscore: await n({ contains: "_" }),
    containsBackslash: await n({ contains: "\\\\" }),
    containsCase: await n({ contains: "OFF" }),
    likeEscapedPercent: await n({ like: "50\\\\% off" }),
    likeWildcard: await n({ like: "50% off" }),
    likeEscapedUnderscore: await n({ like: "under\\\\_score" }),
    likeUnderscore: await n({ like: "under_score" }),
    likeCase: await n({ like: "UNDER_SCORE" }),
    notLike: await n({ not_like: "50%" }),
    trailingEscape: await codeOf(() => n({ like: "50\\\\" })),
  };
}
const PRECISE = 0.1 + 0.2;
export async function relationJson() {
  const group = await create({ collection: "groups", data: { name: "values" } });
  await create({ collection: "samples", data: { label: "typed", groupId: group.id, value: PRECISE, flag: true, at: new Date(86400000), doc: { b: [1], a: "text" } } });
  await create({ collection: "samples", data: { label: "falsy", groupId: group.id, value: -1.5e300, flag: false, at: new Date(0), doc: "plain" } });
  await create({ collection: "samples", data: { label: "nulls", groupId: group.id } });
  const read = await findById({ collection: "groups", id: group.id, select: {
    samples: { sort: [{ label: "asc" }], select: { label: true, value: true, flag: true, at: true, doc: true } },
  } });
  const up = await findOne({ collection: "samples", where: { label: { equals: "typed" } }, select: { value: true, group: { select: { name: true } } } });
  return {
    samples: read.samples,
    dates: read.samples.map((row) => row.at instanceof Date),
    exact: read.samples.find((row) => row.label === "typed").value === PRECISE,
    topExact: up.value === PRECISE,
    up,
  };
}
export async function selfReference() {
  const root = await create({ collection: "nodes", data: { name: "root" } });
  const own = await update({ collection: "nodes", id: root.id, data: { parentId: root.id } });
  const child = await create({ collection: "nodes", data: { name: "child", parentId: root.id } });
  const missing = await codeOf(() => create({ collection: "nodes", data: { name: "orphan", parentId: "22222222-2222-4222-8222-222222222222" } }));
  const blocked = await codeOf(() => remove({ collection: "nodes", id: root.id }));
  await update({ collection: "nodes", id: child.id, data: { parentId: child.id } });
  const selfRemoved = await codeOf(() => remove({ collection: "nodes", id: child.id }));
  const nowFree = await codeOf(() => remove({ collection: "nodes", id: root.id }));
  return { own: own.parentId === root.id, missing, blocked, selfRemoved, nowFree };
}
export async function uniqueUpdates() {
  const first = await create({ collection: "scores", data: { kind: "first", rank: 1 } });
  const second = await create({ collection: "scores", data: { kind: "second", rank: 2 } });
  const ownValue = await codeOf(() => update({ collection: "scores", id: first.id, data: { kind: "first" } }));
  const taken = await codeOf(() => update({ collection: "scores", id: first.id, data: { kind: "second" } }));
  const guardFailed = await codeOf(() => update({ collection: "scores", id: first.id, where: { kind: { equals: "absent" } }, data: { kind: "second" } }));
  const missingRow = await codeOf(() => update({ collection: "scores", id: "00000000-0000-4000-8000-000000000000", data: { kind: "second" } }));
  const incTaken = await codeOf(() => update({ collection: "scores", id: first.id, data: { rank: { $inc: 1 } } }));
  const incFree = await codeOf(() => update({ collection: "scores", id: first.id, data: { rank: { $inc: 5 } } }));
  const incGuardFailed = await codeOf(() => update({ collection: "scores", id: second.id, where: { kind: { equals: "absent" } }, data: { rank: { $inc: 4 } } }));
  const row = await findById({ collection: "scores", id: first.id, select: { kind: true, rank: true } });
  return { ownValue, taken, guardFailed, missingRow, incTaken, incFree, incGuardFailed, row };
}
export async function caughtConstraints() {
  const owner = await create({ collection: "users", data: { name: "Keeper" } });
  const task = await create({ collection: "tasks", data: { title: "Kept", ownerId: owner.id } });
  const absent = "33333333-3333-4333-8333-333333333333";
  const codes = {
    unique: await codeOf(() => create({ collection: "users", data: { name: "Keeper" } })),
    target: await codeOf(() => create({ collection: "tasks", data: { title: "Lost", ownerId: absent } })),
    updateTarget: await codeOf(() => update({ collection: "tasks", id: task.id, data: { ownerId: absent } })),
    restrict: await codeOf(() => remove({ collection: "users", id: owner.id })),
  };
  const later = await create({ collection: "users", data: { name: "Keeper later" } });
  return { codes, later: later.name };
}
export async function largeNumbers() {
  const big = 9007199254740994;
  const row = await create({ collection: "samples", data: { label: "big", value: big } });
  const raised = await update({ collection: "samples", id: row.id, data: { value: { $inc: big } }, select: { value: true } });
  const fromNull = await create({ collection: "samples", data: { label: "bigNull" } });
  const set = await update({ collection: "samples", id: fromNull.id, data: { value: { $inc: 1152921504606846976 } }, select: { value: true } });
  return {
    stored: row.value === big,
    raised: raised.value === big * 2,
    fromNull: set.value === 1152921504606846976,
    matched: await count({ collection: "samples", where: { value: { equals: 1152921504606846976 } } }),
    summed: (await aggregate({ collection: "samples", where: { label: { equals: "bigNull" } }, measures: { total: { sum: "value" } } }))[0].total === 1152921504606846976,
  };
}
`;

/** What each engine's own database holds, spelled so a test reads it the same on all of them. */
const CHANGE_FACTS: Readonly<Record<TestEngine, string>> = {
  pglite: "karst.change_facts",
  pg: "karst.change_facts",
  sqlite: "karst_change_facts",
};

const HANDLER_PINS = { programId: "program:handlers", activationId: "activation:handlers" };
const HANDLER_ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const DB_IMPORT = `import { create, transaction } from "karst/db";`;
const handlerSources = (directive: string, mode: string): Record<string, string> => ({
  [`app/routes/api/${mode}-discards.ts`]: `${DB_IMPORT}
export async function POST() {
  "${directive}";
  let thrown = "not thrown";
  try {
    await transaction(async () => {
      await create({ collection: "notes", data: { title: "${mode} discarded" } });
      throw new Error("declined");
    });
  } catch (error) { thrown = (error as Error).message; }
  await create({ collection: "notes", data: { title: "${mode} after" } });
  return Response.json({ thrown });
}
`,
  [`app/routes/api/${mode}-catches.ts`]: `${DB_IMPORT}
export async function POST() {
  "${directive}";
  const outcome = await transaction(async () => {
    await create({ collection: "notes", data: { title: "${mode} first" } });
    let code = "not caught";
    try { await create({ collection: "notes", data: { title: "${mode} first" } }); }
    catch (error) { code = String((error as { cause?: { code?: string } }).cause?.code); }
    await create({ collection: "notes", data: { title: "${mode} later" } });
    return code;
  });
  return Response.json({ outcome });
}
`,
  [`app/routes/api/${mode}-fails.ts`]: `${DB_IMPORT}
export async function POST() {
  "${directive}";
  await create({ collection: "notes", data: { title: "${mode} outer" } });
  await transaction(async () => {
    await create({ collection: "notes", data: { title: "${mode} inner" } });
    throw new Error("declined");
  });
}
`,
});

/** Server functions of both modes called directly, decided at their `commitBoundary`. */
const boundarySources: Record<string, string> = {
  "app/boundary.ts": `import { create } from "karst/db";
export async function keptNote(title: string) {
  "use server"; "use autocommit";
  return (await create({ collection: "notes", data: { title } })).title;
}
export async function wholeNotes() {
  "use server"; "use transaction";
  await create({ collection: "notes", data: { title: "boundary whole one" } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await create({ collection: "notes", data: { title: "boundary whole two" } });
  throw new Error("declined");
}
`,
  "app/routes/api/boundary-held.ts": `import { keptNote, wholeNotes } from "../../boundary";
export async function POST() {
  "use autocommit";
  const settled = await Promise.allSettled([
    wholeNotes(),
    (async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return keptNote("boundary kept");
    })(),
  ]);
  return Response.json(settled.map((result) => result.status));
}
`,
  "app/routes/api/boundary-refused.ts": `import { create } from "karst/db";
import { keptNote } from "../../boundary";
export async function POST() {
  "use transaction";
  await create({ collection: "notes", data: { title: "boundary caller" } });
  try { await keptNote("boundary refused"); } catch (error) { return Response.json({ code: (error as { code?: string }).code }); }
  return Response.json({ code: "not refused" });
}
`,
};

/**
 * HTTP handlers of both commit modes, each with an authored `transaction`, served by a real host. A
 * caught failure keeps a transaction's earlier writes, and a throwing callback saves nothing of its own.
 * Server functions called directly cross modes at run time (`boundarySources`). `effectsAnalysis`
 * false publishes with `admission.effectsAnalysis` off: every handler has the open authority.
 */
export async function checkHandlerTransactions(
  engine: TestEngine,
  effectsAnalysis = true,
): Promise<void> {
  const input: Record<string, string> = {
    "app/main.tsx": "export function App() { return <main />; }\n",
    "app/notes.ts": `"use server";
import { collection, create } from "karst/db";
const Notes = collection("notes", { title: { type: "text", required: true, unique: true } });
export async function createNote(title: string) {
  return (await create({ collection: "notes", data: { title } })).title;
}
`,
    ...handlerSources("use transaction", "whole"),
    ...handlerSources("use autocommit", "immediate"),
    ...boundarySources,
  };
  const sources = Object.entries(input).map(([path, source]) => ({ path, source }));
  const roots = sources
    .filter(({ path }) => path.startsWith("app/routes/"))
    .map(({ path }) => ({ modulePath: path, localName: "POST" }));
  const project = await deriveProject(sources, {
    artifactPins: HANDLER_PINS,
    httpRoots: roots,
    routing: HANDLER_ROUTING,
    effectsAnalysis,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing: HANDLER_ROUTING,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        HANDLER_ROUTING,
        file.path,
        file.module.nf,
      );
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  expect(inventory.diagnostics).toEqual([]);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing: HANDLER_ROUTING,
      ...(effectsAnalysis ? {} : { effectsAnalysis }),
    },
    project,
    tenantId: `handlers-${engine}`,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { modulePath: carrier.path, imports: carrier.imports },
    http: { projectScope: "project-http-entry", structure: inventory.http },
  });
  expect(artifact.effectsAnalysis).toBe(effectsAnalysis ? undefined : false);
  const root = await mkdtemp(join(tmpdir(), `karst-handlers-${engine}-`));
  await new FsArtifactStore(root).publish(artifact);
  const database = await prepareCollectionDatabase(engine, projectShape(artifact.entities ?? []));
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const perimeter = validateAnonymousPerimeterConfig({
    localAppId: `local-app:${artifact.tenantId}`,
    bindAddress: "127.0.0.1",
    advertisedBaseUrl: origin,
    origin,
    cors: { kind: "none" },
    zeroVehicle: "none",
  });
  if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
  const host = new ServerHost({
    tenantId: artifact.tenantId,
    artifactRoot: root,
    port,
    pg: {} as HostConfig["pg"],
    authToken: "handler-contract",
    anonymousPerimeter: perimeter.ok,
    anonymousPerimeterRecordSink() {},
    applicationDatabasePort: database.port,
    databaseEngine: engine === "sqlite" ? "sqlite" : "postgres",
    budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    artifactPins: HANDLER_PINS,
  });
  try {
    await host.listen();
    await host.activate(artifact.v);
    const post = (path: string) =>
      fetch(`${origin}/api/${path}`, { method: "POST", redirect: "manual" });
    const titles = async (mode: string): Promise<string[]> =>
      (
        await database.query(`select title from notes where title like '${mode} %' order by title`)
      ).rows.map((row) => String(row.title));
    for (const mode of ["whole", "immediate"]) {
      const discards = await post(`${mode}-discards`);
      expect(await discards.json(), mode).toEqual({ thrown: "declined" });
      expect(await titles(mode)).toEqual([`${mode} after`]);
      const catches = await post(`${mode}-catches`);
      expect(await catches.json(), mode).toEqual({ outcome: "KST_UNIQUE_FIELD_CONFLICT" });
      expect(await titles(mode)).toEqual([`${mode} after`, `${mode} first`, `${mode} later`]);
      expect((await post(`${mode}-fails`)).status, mode).not.toBe(200);
      // An immediate handler's earlier write committed by itself; a whole handler has one commit.
      expect(await titles(mode)).toEqual([
        `${mode} after`,
        `${mode} first`,
        `${mode} later`,
        ...(mode === "immediate" ? [`${mode} outer`] : []),
      ]);
    }
    // A transaction-mode callee of an immediate handler opens at its first write and then holds
    // the handler's database work: the immediate write issued while it is open lands after its
    // rollback, so on a one-session engine it is not inside the callee's transaction, and it
    // survives while neither of the callee's two writes does.
    const held = await post("boundary-held");
    expect(await held.json()).toEqual(["rejected", "fulfilled"]);
    expect(await titles("boundary")).toEqual(["boundary kept"]);
    // An immediate callee inside a transaction refuses at its first write, which never lands; the
    // caller's own write commits.
    const refused = await post("boundary-refused");
    expect(await refused.json()).toEqual({ code: "KST_COMMIT_MODE_CONFLICT" });
    expect(await titles("boundary")).toEqual(["boundary caller", "boundary kept"]);
  } finally {
    await host.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}

export async function prepareCollectionDatabase(
  engine: TestEngine,
  projection: ReturnType<typeof projectShape>,
): Promise<TestEngineDatabase> {
  const database = await openTestEngineDatabase(engine, { hostTables: true });
  if (engine === "sqlite") {
    await createShapeDatabaseTransactionBinding(database.port, projection).bootstrap();
  } else {
    await database.exec(
      `${renderKarstMetadataDdl()}\n${await renderApprovedKitBootstrap(projection)}`,
    );
  }
  return database;
}

export interface CollectionContractHarness {
  readonly call: (route: string, success?: boolean, args?: unknown[]) => Promise<any>;
  readonly query: (
    sql: string,
    params?: readonly unknown[],
  ) => Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  readonly count: (table: string) => Promise<number>;
  readonly changeCount: () => Promise<number>;
  readonly latestChangeScope: () => Promise<readonly unknown[]>;
  readonly host: ServerHost;
  readonly database: TestEngineDatabase;
  /** The host again, over the same database and artifact. */
  readonly reopen: () => Promise<CollectionContractHarness>;
  readonly close: () => Promise<void>;
}

/** The collection project served by a real host on `engine`. */
export async function openCollectionContract(
  engine: TestEngine,
  options: { readonly databaseEngine?: "postgres" | "sqlite"; readonly source?: string } = {},
): Promise<CollectionContractHarness> {
  const project = await deriveProject([{ path: "app/main.ts", source: options.source ?? SOURCE }]);
  const file = project.files[0]!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: `collection-${engine}`,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: file.imports, modulePath: file.path },
  });
  const projection = projectShape(artifact.entities ?? []);
  const root = await mkdtemp(join(tmpdir(), `karst-contract-${engine}-`));
  const store = new FsArtifactStore(root);
  await store.publish(artifact);
  const database = await prepareCollectionDatabase(engine, projection);
  return serveCollectionArtifact(
    artifact,
    root,
    database,
    options.databaseEngine ?? (engine === "sqlite" ? "sqlite" : "postgres"),
  );
}

/** A real host serving `artifact`, which `root` holds, over `database`. Closing it closes all three. */
function serveCollectionArtifact(
  artifact: VersionArtifact,
  root: string,
  database: TestEngineDatabase,
  databaseEngine: "postgres" | "sqlite",
): Promise<CollectionContractHarness> {
  const { engine } = database;
  const closeDatabase = async () => {
    await database.close();
    await rm(root, { recursive: true, force: true });
  };
  const open = async (): Promise<CollectionContractHarness> => {
    const host = new ServerHost({
      tenantId: artifact.tenantId,
      artifactRoot: root,
      port: 0,
      // Unused: the application database port below carries every statement.
      pg: {} as HostConfig["pg"],
      authToken: "collection-contract",
      applicationDatabasePort: database.port,
      databaseEngine,
      budgets: { allocPerRequest: 100_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    });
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
      if (success) {
        expect(
          { status: response.status, body },
          `${route}: ${JSON.stringify(body)}`,
        ).toMatchObject({ status: 200, body: { ok: true } });
      } else {
        expect(response.status, `${route}: ${JSON.stringify(body)}`).not.toBe(200);
      }
      return success ? body.value : body;
    };
    const count = async (table: string): Promise<number> =>
      Number((await database.query(`select count(*) as n from ${table}`)).rows[0]!.n);
    return {
      call,
      query: database.query,
      count,
      changeCount: () => count(CHANGE_FACTS[engine]),
      latestChangeScope: async () =>
        (
          await database.query(`select scope from ${CHANGE_FACTS[engine]}
            where position = (select max(position) from ${CHANGE_FACTS[engine]}) order by ordinal`)
        ).rows.map((row) => row.scope),
      host,
      database,
      reopen: async () => {
        await host.close();
        return open();
      },
      close: async () => {
        await host.close();
        await closeDatabase();
      },
    };
  };
  return open();
}

const RETAINED_SOURCE = (reference: string): string => `"use server";
import { collection, remove } from "karst/db";
const Users = collection("users", { name: { type: "text", required: true } });
const Tasks = collection("tasks", { title: { type: "text" }, ${reference} });
export async function removeUser(input) { return remove({ collection: "users", id: input.data }); }
`;

/**
 * A delete a retained reference still needs: the project drops a reference through its real shape
 * lifecycle with a row in it, and the host then serves the version without it. The row in the retained
 * column is what refuses, on every engine, and it answers the same code.
 */
export async function checkRetainedReferenceDelete(engine: TestEngine): Promise<void> {
  const tenantId = `collection-retained-${engine}`;
  const artifacts = await Promise.all(
    ['owner: { type: "relationship", collection: "users" }', ""].map(async (reference) => {
      const project = await deriveProject([
        { path: "app/main.ts", source: RETAINED_SOURCE(reference) },
      ]);
      const file = project.files[0]!;
      return buildPartitionedVersionArtifact({
        project,
        tenantId,
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: { imports: file.imports, modulePath: file.path },
      });
    }),
  );
  const [referencing, retained] = artifacts as [VersionArtifact, VersionArtifact];
  const root = await mkdtemp(join(tmpdir(), `karst-retained-${engine}-`));
  const store = new FsArtifactStore(root);
  for (const artifact of artifacts) await store.publish(artifact);
  const database = await openTestEngineDatabase(engine, { hostTables: true });
  const first = projectShape(referencing.entities ?? []);
  if (engine === "sqlite") {
    await createShapeDatabaseTransactionBinding(database.port, first).bootstrap();
  } else {
    await database.exec(`${renderKarstMetadataDdl()}\n${await renderApprovedKitBootstrap(first)}`);
  }
  const USER = "11111111-1111-4111-8111-111111111111";
  let prior: ActivationInput | undefined;
  for (const [index, artifact] of artifacts.entries()) {
    const hex = (index + 1).toString(16).padStart(32, "0");
    const entities = artifact.entities ?? [];
    const contentIds = entityContentIdsFromArtifact(artifact);
    const input: ActivationInput = {
      tenantId,
      moduleId: artifact.v,
      acceptedSelector: {
        head: {
          sessionId: "retained",
          walEpoch: "epoch",
          seq: index + 1,
          projectId: "npr2_b3:00000000000000000000000000000001",
        },
        acceptedRevisionId: `apr2_b3:${hex}`,
        acceptedRecordId: `aprr3_b3:${hex}`,
      },
      ...(prior === undefined
        ? {}
        : {
            expectedPriorActivation: {
              moduleId: prior.moduleId,
              acceptedSelector: prior.acceptedSelector,
            },
          }),
      shapes: await resolveProjectServiceShapeActivationRefs(
        database.port,
        entities,
        [...contentIds].map(([entity, contentId]) => ({ entity, contentId })),
      ),
    };
    await runProductionProjectShapeLifecycle({
      port: database.port,
      projection: projectShape(entities),
      tenantId,
      activeVersion: artifact.v,
      readVersionEntities: async (version) =>
        artifacts.find((candidate) => candidate.v === version)?.entities,
      activationInput: input,
    });
    prior = input;
    if (artifact === referencing) {
      await database.query(`insert into users (id, name) values ($1, 'Ada')`, [USER]);
      await database.query(`insert into tasks (id, title, "ownerId") values ($1, 't', $2)`, [
        "22222222-2222-4222-8222-222222222222",
        USER,
      ]);
    }
  }
  const harness = await serveCollectionArtifact(
    retained,
    root,
    database,
    engine === "sqlite" ? "sqlite" : "postgres",
  );
  try {
    const refused = await harness.call("removeUser", false, [USER]);
    expect(refused).toMatchObject({ code: "KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE", fault: "user" });
    expect(await harness.count("users")).toBe(1);
  } finally {
    await harness.close();
  }
}

const EPOCH = "1970-01-01T00:00:00.000Z";

/** The rows and refusals of ordinary collection work, ported from the Postgres contract. */
export async function checkCollectionContract(opened: CollectionContractHarness): Promise<void> {
  let harness = opened;
  const { call, count, changeCount, latestChangeScope, query } = harness;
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
  expect(seeded.a).toMatchObject({ title: "A", status: "open", done: false, due: EPOCH });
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
  expect(await call("taskMeasures")).toEqual({
    grouped: [
      {
        status: "open",
        tasks: 3,
        total: 7,
        mean: 7 / 3,
        low: 1,
        high: 4,
        first: EPOCH,
        last: EPOCH,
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
  expect(await call("ownerOptions")).toEqual([
    { value: seeded.ada.id, label: "Ada" },
    { value: seeded.grace.id, label: "Grace" },
  ]);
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
  const beforeRefusals = await changeCount();
  expect(beforeRefusals).toBeGreaterThan(0);
  const expectedCodes: Record<string, string> = {
    requiredNull: "KST_FIELD_TYPE_MISMATCH",
    invalidEnum: "KST_ENUM_VALUE_INVALID",
    missingUpdate: "KST_WRITE_TARGET_STALE",
    missingRemove: "KST_WRITE_TARGET_STALE",
    restrictedDelete: "KST_REFERENCE_CONSTRAINT_VIOLATED",
    duplicateUser: "KST_UNIQUE_FIELD_CONFLICT",
  };
  for (const route of [...Object.keys(expectedCodes), "rollback"]) {
    const refused = await call(route, false);
    if (expectedCodes[route]) expect(refused.code, route).toBe(expectedCodes[route]);
    expect(await count("tasks")).toBe(4);
    expect(await changeCount(), `${route} must leave no committed change fact`).toBe(
      beforeRefusals,
    );
  }
  const names = async () => (await query("select name from users order by name")).rows;
  const caughtDuplicate = await call("caughtDuplicate");
  expect(caughtDuplicate).toMatchObject({
    before: "Caught before",
    after: "Caught after",
    codes: ["KST_UNIQUE_FIELD_CONFLICT", "KST_UNIQUE_FIELD_CONFLICT"],
  });
  const kept = [
    { name: "Ada" },
    { name: "Caught after" },
    { name: "Caught before" },
    { name: "Grace" },
  ];
  expect(await names()).toEqual(kept);
  const afterCaught = await changeCount();
  expect(afterCaught).toBeGreaterThan(beforeRefusals);
  expect(await call("uncaughtDuplicate", false)).toMatchObject({ code: "KST_UNIQUE_FIELD_CONFLICT" });
  expect(await names()).toEqual(kept);
  expect(await changeCount()).toBe(afterCaught);
  // A rolled-back operation's table leaves the invocation's recorded change scope.
  expect(await call("caughtPartial")).toBe(true);
  expect(await names()).toEqual(kept);
  expect(await latestChangeScope()).toEqual(["notes"]);
  expect(await call("changeRows")).toEqual({
    changed: { title: "A", ownerId: null, amount: null },
    bulk: { count: 2 },
    noMatches: { count: 0 },
    removed: { title: "Temporary" },
    missing: null,
    removedNotes: { count: 2 },
  });
  expect(await call("guardedUpdates")).toMatchObject({
    // The return read drops the guard: this row no longer matches `pending`.
    paid: { status: "paid", amount: 10 },
    again: "KST_WRITE_TARGET_STALE",
    missingRow: "KST_WRITE_TARGET_STALE",
    relation: { match: "updated", miss: "KST_WRITE_TARGET_STALE", many: "updated", manyMiss: "KST_WRITE_TARGET_STALE" },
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
  const beforeCaught = await changeCount();
  const caughtGuard = await call("guardedCaught");
  expect(caughtGuard).toMatchObject({ earlier: 2, code: "KST_WRITE_TARGET_STALE", later: "paid" });
  const invoice = async (id: string) =>
    (await query("select amount, status from invoices where id = $1", [id])).rows;
  expect(await invoice(caughtGuard.id)).toEqual([{ amount: 2, status: "paid" }]);
  expect(await changeCount()).toBe(beforeCaught + 1);
  const afterGuardedCaught = await changeCount();
  expect(await call("guardedUncaught", false, [caughtGuard.id])).toMatchObject({
    code: "KST_WRITE_TARGET_STALE",
    repair: {
      id: "refresh-row-and-retry",
      params: { op: "update", entity: "invoices", id: caughtGuard.id },
    },
  });
  expect(await call("guardedMissOnly", true, [caughtGuard.id])).toBe("KST_WRITE_TARGET_STALE");
  expect(await invoice(caughtGuard.id)).toEqual([{ amount: 2, status: "paid" }]);
  expect(await changeCount()).toBe(afterGuardedCaught);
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
    json: { meta: { $inc: 1 } },
  });
  expect(incremented.many.count).toBeGreaterThan(0);
  const beforeIncrement = await changeCount();
  expect(await call("incrementOnly", true, [incremented.id])).toEqual({ amount: 1 });
  expect(await changeCount()).toBe(beforeIncrement + 1);
  expect(await latestChangeScope()).toEqual(["invoices"]);
  // Overflow is not silent: the author sees the system fault, and nothing lands.
  const beforeOverflow = await changeCount();
  expect(await call("incrementOverflow", false)).toMatchObject({
    code: "KST_DATABASE_EXECUTION_FAILED",
    fault: "system",
  });
  expect(await changeCount()).toBe(beforeOverflow);
  const paged = await call("pagination");
  expect(paged.defaultRows).toHaveLength(100);
  expect(paged.allRows).toHaveLength(106);
  expect(paged.defaultRows).toEqual(paged.allRows.slice(0, 100));
  expect(paged.allRows).toEqual(paged.repeated);
  expect(paged.page).toEqual([{ title: "B" }, { title: "C" }]);
  expect(paged).toMatchObject({ nested: 100, nestedAll: 102 });
  const documents = await call("jsonDocuments");
  const lines = [
    { sku: "A", quantity: 2, unitPrice: 3.5, note: null },
    { sku: "B", quantity: 1, unitPrice: 4 },
  ];
  expect(documents.ordinary).toMatchObject({ lines, metadata: { note: "saved" } });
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
  for (const route of ["jsonRollback", "jsonRequiredNull"]) {
    await call(route, false);
    expect(await call("jsonRead"), route).toEqual(savedDocuments);
  }
  const defaulted = await call("jsonDefaults");
  const details = JSON.parse(
    '{"flags":[false,"",null,-2.5],"constructor":"own","__proto__":{"saved":true}}',
  );
  for (const row of [defaulted.ordinary, defaulted.fresh]) {
    expect(row).toMatchObject({ lines: [], details, metadata: null });
    expect(Object.hasOwn(row.details, "__proto__")).toBe(true);
  }
  expect(defaulted.changed).toMatchObject({
    id: defaulted.ordinary.id,
    lines: [{ sku: "override", note: null }],
    metadata: { edited: true },
    details,
  });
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
  const beforeBulk = await count("tasks");
  expect(await call("bulkCreate", true, [[]])).toEqual({ count: 0 });
  const refused = await call("bulkCreate", false, [[{ title: "valid" }, {}]]);
  expect(refused).toMatchObject({
    code: "KST_BULK_CREATE_ROWS_INVALID",
    repair: {
      id: "correct-create-rows",
      params: { errors: [{ index: 1, diagnostic: { code: "KST_REQUIRED_FIELD_MISSING", fault: "user" } }] },
    },
  });
  await call("bulkRollback", false);
  expect(await count("tasks")).toBe(beforeBulk);
  expect(await call("bulkTransaction")).toEqual({ batch: { count: 2 }, different: true });
  expect(await count("tasks")).toBe(beforeBulk + 4);
  // The same database and artifact under a new host.
  harness = await harness.reopen();
  expect(await harness.call("jsonRead")).toEqual(savedDocuments);
  expect(await harness.call("optionalCreateRead")).toEqual(savedBookings);
  await harness.close();
}

/** A list past where one SQL `or` per value overflows SQLite's expression depth. */
export async function checkLargeIn(harness: CollectionContractHarness, size: number): Promise<void> {
  const ids = Array.from(
    { length: size },
    (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  );
  const labels = ids.map((_, n) => `label ${n}`);
  expect(await harness.call("largeIn", true, [{ labels, ids }])).toEqual({
    labels: 2,
    excluded: 1,
    ids: 0,
    groupsOfNull: 3,
    withNull: 2,
    onlyNull: 3,
    notOnlyNull: 0,
    empty: 0,
  });
}

/** A `transaction` in a server function, its savepoint in the request's transaction. */
export async function checkAuthoredTransaction(harness: CollectionContractHarness): Promise<void> {
  const { call, query } = harness;
  const names = async (prefix: string): Promise<string[]> =>
    (
      await query(`select name from customers where name like '${prefix}%' order by name`)
    ).rows.map((row) => String(row.name));
  expect(await call("groupedWrites")).toEqual({ kept: "KST_UNIQUE_FIELD_CONFLICT", thrown: "declined" });
  expect(await names("Group")).toEqual(["Group kept", "Group kept after"]);
  expect(await call("groupedRollback", false)).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
  expect(await names("Group")).toEqual(["Group kept", "Group kept after"]);
  expect(await call("groupedUnawaited", false)).toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
  expect(await names("Group")).toEqual(["Group kept", "Group kept after"]);
}

/** Each is a place a straightforward port to another engine answers differently, or silently. */
export async function checkEngineParity(harness: CollectionContractHarness): Promise<void> {
  const { call } = harness;
  expect(await call("nullOrder")).toEqual({
    asc: ["low", "high", "none"],
    desc: ["none", "high", "low"],
    distinctAsc: [1, 2, null],
    distinctDesc: [null, 2, 1],
  });
  expect(await call("uuidCase")).toEqual({
    lowered: true,
    byId: { name: "mixed" },
    byWhere: 1,
    byIn: 1,
    joined: [{ samples: [{ label: "cased" }] }],
    byReference: 1,
    updated: "ok",
    named: { name: "renamed" },
    removed: "KST_REFERENCE_CONSTRAINT_VIOLATED",
    removedFree: "ok",
    gone: null,
  });
  const malformed = (await call("malformedIds")) as Readonly<Record<string, unknown>>;
  expect(malformed).toMatchObject({
    findById: null,
    findOne: null,
    where: [],
    reference: [],
    relation: [],
    nested: [],
    notEquals: malformed.all,
    notIn: malformed.all,
    inKeepsWellFormed: 1,
    update: "KST_WRITE_TARGET_STALE",
    updateMissing: "KST_WRITE_TARGET_STALE",
    remove: "KST_WRITE_TARGET_STALE",
    removeMissing: "KST_WRITE_TARGET_STALE",
  });
  expect(await call("malformedReference", false)).toMatchObject({ code: "KST_FIELD_TYPE_MISMATCH" });
  expect(await call("nulText")).toEqual({
    created: "KST_FIELD_TYPE_MISMATCH",
    updated: "KST_FIELD_TYPE_MISMATCH",
    jsonValue: "KST_FIELD_TYPE_MISMATCH",
    jsonKey: "KST_FIELD_TYPE_MISMATCH",
    like: "KST_COLLECTION_OPERATION_INVALID",
    contains: "KST_COLLECTION_OPERATION_INVALID",
    equals: "KST_COLLECTION_OPERATION_INVALID",
    inList: "KST_COLLECTION_OPERATION_INVALID",
    jsonEquals: "KST_COLLECTION_OPERATION_INVALID",
    kept: 1,
  });
  expect(await call("unsortableFields")).toEqual({ top: "KST_COLLECTION_OPERATION_INVALID", nested: "KST_COLLECTION_OPERATION_INVALID" });
  expect(await call("failedReadUncaught", false)).toMatchObject({
    code: "KST_DATABASE_EXECUTION_FAILED",
    repair: { params: { reason: "vehicle-failure" } },
  });
  expect(await call("failedReadCaught")).toBe("KST_DATABASE_EXECUTION_FAILED");
  expect(await call("nonFiniteNumbers")).toEqual({
    infinite: "KST_COLLECTION_OPERATION_INVALID",
    notANumber: "KST_COLLECTION_OPERATION_INVALID",
  });
  expect(await call("jsonKeyOrder")).toEqual({
    equals: 1,
    inList: 1,
    notEquals: 5,
    read: { a: { c: null, d: [1, { x: 2, y: 1 }] }, b: 2 },
  });
  expect(await call("offsetWithoutLimit")).toEqual({ rows: ["b", "c"], none: [] });
  expect(await call("likeEscape")).toEqual({
    containsPercent: 1,
    containsUnderscore: 1,
    containsBackslash: 1,
    containsCase: 2,
    likeEscapedPercent: 1,
    likeWildcard: 2,
    likeEscapedUnderscore: 1,
    likeUnderscore: 2,
    likeCase: 2,
    notLike: 9,
    trailingEscape: "KST_DATABASE_EXECUTION_FAILED",
  });
  expect(await call("relationJson")).toEqual({
    samples: [
      {
        label: "falsy",
        value: -1.5e300,
        flag: false,
        at: EPOCH,
        doc: "plain",
      },
      { label: "nulls", value: null, flag: null, at: null, doc: null },
      {
        label: "typed",
        value: 0.1 + 0.2,
        flag: true,
        at: "1970-01-02T00:00:00.000Z",
        doc: { a: "text", b: [1] },
      },
    ],
    dates: [true, false, true],
    exact: true,
    topExact: true,
    up: { value: 0.1 + 0.2, group: { name: "values" } },
  });
  expect(await call("selfReference")).toEqual({
    own: true,
    missing: "KST_REFERENCE_CONSTRAINT_VIOLATED",
    blocked: "KST_REFERENCE_CONSTRAINT_VIOLATED",
    selfRemoved: "ok",
    nowFree: "ok",
  });
  expect(await call("uniqueUpdates")).toEqual({
    ownValue: "ok",
    taken: "KST_UNIQUE_FIELD_CONFLICT",
    guardFailed: "KST_WRITE_TARGET_STALE",
    missingRow: "KST_WRITE_TARGET_STALE",
    incTaken: "KST_UNIQUE_FIELD_CONFLICT",
    incFree: "ok",
    incGuardFailed: "KST_WRITE_TARGET_STALE",
    row: { kind: "first", rank: 6 },
  });
  expect(await call("caughtConstraints")).toEqual({
    codes: {
      unique: "KST_UNIQUE_FIELD_CONFLICT",
      target: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      updateTarget: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      restrict: "KST_REFERENCE_CONSTRAINT_VIOLATED",
    },
    later: "Keeper later",
  });
  expect((await harness.query("select name from users where name like 'Keeper%' order by name")).rows).toEqual(
    [{ name: "Keeper" }, { name: "Keeper later" }],
  );
  expect(await call("dateRange")).toEqual({
    first: "0100-01-01T00:00:00.000Z",
    last: "9999-12-31T23:59:59.999Z",
    earlier: "KST_FIELD_TYPE_MISMATCH",
    later: "KST_FIELD_TYPE_MISMATCH",
    updated: "KST_FIELD_TYPE_MISMATCH",
    filtered: "KST_COLLECTION_OPERATION_INVALID",
    matched: 2,
  });
  expect(await call("relationJsonFilters")).toEqual({
    some: ["has doc"],
    none: expect.arrayContaining(["no doc"]),
    listed: ["has doc"],
    up: 1,
  });
  expect(await call("joinCounts")).toEqual([
    { name: "counted full", _rollups: { linked: 2, last: "c1", firstAt: "1970-01-02T00:00:00.000Z", lastFlag: true } },
    { name: "counted bare", _rollups: { linked: 0, last: null, firstAt: null, lastFlag: null } },
  ]);
  expect(await call("dateTitledLabels")).toEqual({
    order: ["early", "late", "none"],
    labels: ["1970-01-02T00:00:00.000Z", "1970-01-03T00:00:00.000Z", null],
    labelDates: [true, true, false],
    options: ["1970-01-02T00:00:00.000Z", "1970-01-03T00:00:00.000Z"],
  });
  expect(await call("largeNumbers")).toEqual({
    stored: true,
    raised: true,
    fromNull: true,
    matched: 1,
    summed: true,
  });
}
