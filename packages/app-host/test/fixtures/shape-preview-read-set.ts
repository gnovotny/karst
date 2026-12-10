/**
 * The shape preview read set: every read a server preview makes through the product binding
 * (`createPreviewDatabaseBinding`) equals the same read after the real save, on the engine the
 * caller opened. Each read runs as the Worker runs it: the collection runtime installed in process
 * with the candidate's schema and an access context, each statement a `["db", "query"]` packet
 * authorized by `moduleDatabaseCapabilityCall` and run by the snapshot's `executeAuthorized`.
 *
 * One accepted history per database, stepped in order: the main scenario (A0, A, B), the field and
 * entity rename, the removal, the rename onto a dropped retained column with a retained-field
 * rename, and the case-only entity rename. Engine-agnostic over a `TestEngineDatabase` opened with
 * `hostTables: true`, so the browser store tests run it too.
 */
import { isDeepStrictEqual } from "node:util";

import {
  installPreparedCollectionDatabase,
  prepareCollectionDatabaseInstall,
  runInstalledCollectionOperation,
  type CollectionMethod,
  type CollectionOperationPort,
} from "@karst/db/collection-runtime";
import type { AccessContext } from "@karst/db/collection-access";
import { collectionDialect as pgCollectionDialect } from "@karst/db/collection-dialect-pg";
import { collectionDialect as sqliteCollectionDialect } from "@karst/db/collection-dialect-sqlite";
import { projectShape, type ShapeRename, type ShapeRowRule } from "@karst/db/shape";
import type { ReleaseImageId } from "@karst/atlas";
import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { expect } from "vitest";

import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseImageBinding,
} from "../../src/application-database-binding.js";
import {
  admitWorkerDatabasePacketArgs,
  moduleDatabaseCapabilityCall,
  runtimeCollectionSchema,
  type ModuleDatabaseQuery,
} from "../../src/module-database.js";
import { createPreviewDatabaseBinding } from "../../src/preview-database-binding.js";
import { createQuerySnapshotRunner, type QuerySnapshotRunner } from "../../src/query-snapshot.js";
import { temporaryObjects } from "./preview-transaction-contract.js";
import {
  contentId,
  createProject,
  ID,
  write as writeRows,
  type TestDatabase,
} from "./shape-undo-project.js";
import type { TestEngineDatabase } from "./test-engine.js";

/** `createProject`'s tenant. */
const TENANT = "tenant-undo";

/**
 * Who the reads run as. `task-rule`: Task's read rule on a `COALESCE`d column, with a caller.
 * `path-rule`: Comment's read rule on `task.status`, a field B adds with a default, and Project's
 * on `tasks.status`, so a rule's join reads a view on rows that exist.
 */
export type ShapePreviewAccessMode = "off" | "task-rule" | "path-rule";
export const SHAPE_PREVIEW_ACCESS_MODES: readonly ShapePreviewAccessMode[] = [
  "off",
  "task-rule",
  "path-rule",
];

const CALLER: AccessContext = Object.freeze({
  caller: Object.freeze({ id: ID(900), roles: Object.freeze([]) }),
});
const contextOf = (mode: ShapePreviewAccessMode): AccessContext =>
  mode === "off" ? "off" : CALLER;

/** One read, as authored code calls the collection runtime. */
interface ShapePreviewRead {
  readonly name: string;
  readonly method: CollectionMethod | "relationshipOptions";
  readonly options: Readonly<Record<string, unknown>>;
  /**
   * The rows (a count's value) it returns: one number for every mode, or per mode as `off`,
   * `task-rule`, `path-rule`. Zero only for a new collection's empty view, where a mode's rule
   * excludes every row, or after a rule deletes every row; every other read returns rows, so it
   * cannot pass on an empty result.
   */
  readonly rows: number | readonly [number, number, number];
}

// ── Declarations ────────────────────────────────────────────────────────────────────────────

const S = { type: { kind: "string" } } as const satisfies FieldSpec;
const OPTIONAL_S = { type: { kind: "string" }, optional: true } as const satisfies FieldSpec;
const NUMBER = { type: { kind: "number" }, optional: true } as const satisfies FieldSpec;
const reference = (target: string, optional = true): FieldSpec =>
  optional
    ? { type: { kind: "reference", entity: target }, optional: true }
    : { type: { kind: "reference", entity: target } };
const relationship = (target: string, sourceField: string, required = false) =>
  ({ kind: "relationship", target, sourceField, targetField: "id", required, unique: false }) as const;
const join = (target: string, on: string, targetField: string) =>
  ({ kind: "join", target, on, sourceField: "id", targetField, hasMany: true }) as const;

const PRIORITY = { kind: "enum", values: ["low", "normal", "high"] } as const;
const STARTS_AT = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
const META = { b: [1, "x"], a: { z: null, y: true } };
const QUOTED = `it's "quoted"`;

const PROJECT: EntityStatement = {
  stmt: "entity",
  name: "Project",
  fields: { name: S, color: { type: { kind: "enum", values: ["red", "green", "blue"] }, optional: true } },
  relations: { tasks: join("Task", "project", "projectId") },
  title: "name",
};
const HOME: EntityStatement = { stmt: "entity", name: "Home", fields: { name: S }, title: "name" };

const TASK_A0: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: S,
    priority: { type: PRIORITY, default: "normal" },
    points: NUMBER,
    due: { type: { kind: "date" }, optional: true },
    done: { type: { kind: "boolean" }, optional: true },
    projectId: reference("Project"),
    legacyNote: OPTIONAL_S,
    legacyScore: NUMBER,
    cover: { type: { kind: "blob" }, optional: true },
  },
  relations: { project: relationship("Project", "projectId") },
  title: "title",
};
/** `legacyNote`, `legacyScore` and `cover` retained. */
const TASK_A: EntityStatement = {
  ...TASK_A0,
  fields: Object.fromEntries(
    Object.entries(TASK_A0.fields).filter(([name]) => !["legacyNote", "legacyScore", "cover"].includes(name)),
  ),
};
const GONE_A0: EntityStatement = {
  stmt: "entity",
  name: "Gone",
  fields: { label: S, weight: NUMBER },
  title: "label",
};
const TICKET_A0: EntityStatement = {
  stmt: "entity",
  name: "Ticket",
  fields: { state: S, status: NUMBER, memo: OPTIONAL_S },
};
/** `status` and `memo` retained. */
const TICKET_A: EntityStatement = { stmt: "entity", name: "Ticket", fields: { state: S } };

const A0 = [PROJECT, HOME, TASK_A0, GONE_A0, TICKET_A0];
const A = [PROJECT, HOME, TASK_A, TICKET_A];

/**
 * Task in B: every kind of field the views present. New with a default (numbers at the printer's
 * edges, a date to the millisecond, JSON, quoted text, booleans, a reference), new without one,
 * kept, rebound from retained data (`legacyNote`, `cover` holding blob refs), rebound and made
 * required with a default (`legacyScore`, `COALESCE`d), and made required with a default
 * (`done`, `COALESCE`d).
 */
const TASK_B: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: S,
    priority: { type: PRIORITY, default: "normal" },
    points: NUMBER,
    due: { type: { kind: "date" }, optional: true },
    done: { type: { kind: "boolean" }, default: false },
    projectId: reference("Project"),
    legacyNote: OPTIONAL_S,
    legacyScore: { type: { kind: "number" }, default: 5 },
    cover: { type: { kind: "blob" }, optional: true },
    status: { type: { kind: "string" }, default: "open" },
    pinned: { type: { kind: "boolean" }, default: true },
    one: { type: { kind: "number" }, default: 1 },
    tenth: { type: { kind: "number" }, optional: true, default: 0.1 },
    third: { type: { kind: "number" }, default: 1 / 3 },
    seventeen: { type: { kind: "number" }, default: 0.1 + 0.2 },
    big: { type: { kind: "number" }, default: 1e21 },
    tiny: { type: { kind: "number" }, optional: true, default: 5e-324 },
    startsAt: { type: { kind: "date" }, default: STARTS_AT },
    meta: { type: { kind: "json" }, default: META },
    label: { type: { kind: "string" }, optional: true, default: QUOTED },
    ownerId: reference("Person"),
    homeId: { type: { kind: "reference", entity: "Home" }, optional: true, default: ID(21) },
  },
  relations: {
    project: relationship("Project", "projectId"),
    owner: relationship("Person", "ownerId"),
    home: relationship("Home", "homeId"),
  },
  title: "title",
};
/** The retained collection rebound: `weight` made required with a default, and a new field. */
const GONE_B: EntityStatement = {
  stmt: "entity",
  name: "Gone",
  fields: {
    label: S,
    weight: { type: { kind: "number" }, default: 2.5 },
    kind: { type: { kind: "string" }, default: "plain" },
  },
  title: "label",
};
const PERSON: EntityStatement = {
  stmt: "entity",
  name: "Person",
  fields: { name: S },
  relations: { tasks: join("Task", "owner", "ownerId") },
  title: "name",
};
const COMMENT: EntityStatement = {
  stmt: "entity",
  name: "Comment",
  fields: { body: S, taskId: reference("Task", false) },
  relations: { task: relationship("Task", "taskId", true) },
  title: "body",
};

const withAccess = (entity: EntityStatement, access: EntityStatement["access"]): EntityStatement => ({
  ...entity,
  access,
});

/** B under each access mode. Access has no physical effect: one save serves all three. */
function mainTarget(mode: ShapePreviewAccessMode): readonly EntityStatement[] {
  const task = mode === "task-rule" ? withAccess(TASK_B, { read: { field: "done", equals: false } }) : TASK_B;
  const project =
    mode === "path-rule" ? withAccess(PROJECT, { read: { path: "tasks.status", contains: "open" } }) : PROJECT;
  const comment =
    mode === "path-rule" ? withAccess(COMMENT, { read: { path: "task.status", contains: "open" } }) : COMMENT;
  return [project, HOME, task, GONE_B, TICKET_A, PERSON, comment];
}

// ── Rows ────────────────────────────────────────────────────────────────────────────────────

const P1 = ID(11);
const P2 = ID(12);
const P3 = ID(13);
const H1 = ID(21);
const H2 = ID(22);
const T = (n: number) => ID(100 + n);
const G = (n: number) => ID(200 + n);
const K = (n: number) => ID(300 + n);
const DUE_ONE = new Date("2026-01-05T06:07:08.009Z");
const DUE_FOUR = new Date("2026-01-05T06:07:08.010Z");
const DUE_THREE = new Date("2026-02-01T00:00:00.000Z");
const BLOB_ONE = `sha256-${"b".repeat(64)}`;
const BLOB_TWO = `sha256-${"c".repeat(64)}`;

type Insert = { readonly kind: "insert"; readonly entity: string; readonly rowId: string; readonly values: Readonly<Record<string, unknown>> };
const insert = (entity: string, rowId: string, values: Readonly<Record<string, unknown>>): Insert => ({
  kind: "insert",
  entity,
  rowId,
  values,
});

/** Written under A0: every retained or `COALESCE`d column gets both NULL and non-NULL values. */
const ROWS_A0: readonly Insert[] = [
  insert("Project", P1, { name: "Apollo", color: "red" }),
  insert("Project", P2, { name: "Borealis", color: "green" }),
  insert("Project", P3, { name: "Cygnus" }),
  insert("Home", H1, { name: "Harbor" }),
  insert("Home", H2, { name: "Hillside" }),
  insert("Task", T(1), {
    title: "Alpha",
    priority: "high",
    points: 1,
    due: DUE_ONE,
    projectId: P1,
    legacyNote: "kept note",
    legacyScore: 9,
    cover: { ref: BLOB_ONE },
  }),
  insert("Task", T(2), { title: "Beta", priority: "normal", points: 0.1, done: true, projectId: P1 }),
  insert("Task", T(3), {
    title: "Gamma",
    priority: "low",
    points: 1 / 3,
    due: DUE_THREE,
    done: false,
    projectId: P2,
    legacyNote: "o'brien",
    legacyScore: 0,
    cover: { ref: BLOB_TWO },
  }),
  insert("Gone", G(1), { label: "first" }),
  insert("Gone", G(2), { label: "second", weight: 4.25 }),
  insert("Gone", G(3), { label: "third", weight: 0 }),
  insert("Ticket", K(1), { state: "open", status: 3, memo: "first memo" }),
  insert("Ticket", K(2), { state: "closed" }),
];

/** Written under A, after the retention: the retained columns stay NULL in these rows. */
const ROWS_A: readonly Insert[] = [
  insert("Task", T(4), { title: "Delta", priority: "high", points: 1e21, due: DUE_FOUR, projectId: P2 }),
  insert("Task", T(5), { title: "Epsilon", priority: "normal", points: 5e-324, done: false }),
  insert("Task", T(6), { title: "Zeta", priority: "low", done: true, projectId: P1 }),
  insert("Ticket", K(3), { state: "open" }),
];

// ── Answered row rules ──────────────────────────────────────────────────────────────────────

const OPTIONAL_ENUM = (values: readonly string[]): FieldSpec => ({
  type: { kind: "enum", values: [...values] },
  optional: true,
});
const BIN: EntityStatement = {
  stmt: "entity",
  name: "Bin",
  fields: { name: S },
  relations: { lots: join("Lot", "bin", "binId") },
  title: "name",
};
/** Before the rules: every field a rule answers holds both NULL and non-NULL rows. */
const LOT_R0: EntityStatement = {
  stmt: "entity",
  name: "Lot",
  fields: {
    name: S,
    grade: OPTIONAL_ENUM(["a", "b", "x"]),
    color: OPTIONAL_ENUM(["red", "blue", "old"]),
    code: OPTIONAL_S,
    qty: NUMBER,
    note: OPTIONAL_S,
    binId: reference("Bin"),
  },
  relations: { bin: relationship("Bin", "binId") },
  title: "name",
};
const CRATE: EntityStatement = { stmt: "entity", name: "Crate", fields: { name: S } };
const BOX: EntityStatement = { stmt: "entity", name: "Box", fields: { label: S } };
const L = (n: number) => ID(400 + n);
const B1 = ID(451);
const B2 = ID(452);
const lot = (
  n: number,
  grade: string | null,
  color: string | null,
  code: string | null,
  qty: number | null,
  note: string | null,
  binId: string | null,
) =>
  insert("Lot", L(n), {
    name: `l${String(n).padStart(2, "0")}`,
    ...(grade === null ? {} : { grade }),
    ...(color === null ? {} : { color }),
    ...(code === null ? {} : { code }),
    ...(qty === null ? {} : { qty }),
    ...(note === null ? {} : { note }),
    ...(binId === null ? {} : { binId }),
  });
const ROWS_R0: readonly Insert[] = [
  insert("Bin", B1, { name: "first bin" }),
  insert("Bin", B2, { name: "second bin" }),
  lot(1, "a", "red", "c1", 1, "n1", B1),
  lot(2, "x", "old", null, null, null, B1),
  lot(3, null, null, null, 2, "n3", B2),
  lot(4, "x", "red", "c1", null, "n4", B2),
  lot(5, "b", null, null, 3, null, null),
  lot(6, null, "red", "none", null, "n6", B1),
  lot(7, "a", null, "c2", 5, "n7", null),
  lot(8, "b", "old", "c2", null, null, B2),
  lot(9, "a", "old", "none", null, "n9", B1),
  lot(10, null, null, "none", 4, "n10", B2),
  lot(11, "b", "red", "c1", null, "n11", null),
  ...[1, 2, 3].map((n) => insert("Crate", ID(470 + n), { name: `crate ${n}` })),
  ...[1, 2, 3].map((n) => insert("Box", ID(480 + n), { label: `box ${n}` })),
];

/**
 * A multiple enum over every case a set rule meets: several values, one, NULL, a value kept, and
 * sets no rule touches: kept values out of the target order, and a raw `[]` (`p9`, written by SQL).
 */
const shares = (values: readonly string[]): FieldSpec => ({
  type: { kind: "enum-set", values: [...values] },
  optional: true,
});
const PICK = (values: readonly string[]): EntityStatement => ({
  stmt: "entity",
  name: "Pick",
  fields: { name: S, shares: shares(values) },
  title: "name",
});
const ROWS_PICK: readonly Insert[] = [
  ["ana", "ben"],
  ["ben"],
  ["ben", "dev"],
  ["dev"],
  null,
  ["cy"],
  ["cy", "ana"],
  ["ana", "dev"],
  null,
].map((set, at) =>
  insert("Pick", ID(490 + at), { name: `p${at + 1}`, ...(set === null ? {} : { shares: set }) }),
);

// ── Reads ───────────────────────────────────────────────────────────────────────────────────

const read = (
  name: string,
  method: ShapePreviewRead["method"],
  options: Readonly<Record<string, unknown>>,
  rows: ShapePreviewRead["rows"],
): ShapePreviewRead => ({ name, method, options, rows });
const task = (where: Readonly<Record<string, unknown>>) => ({
  collection: "Task",
  where,
  sort: [{ title: "asc" }],
});
/** The rows `entry` returns under `mode`. */
const rowsUnder = (entry: ShapePreviewRead, mode: ShapePreviewAccessMode): number =>
  typeof entry.rows === "number" ? entry.rows : entry.rows[SHAPE_PREVIEW_ACCESS_MODES.indexOf(mode)]!;

/** The main scenario: the spike's 67 reads and four more (a saved 1e21, saved dates, a 17-digit double). */
const MAIN_READS: readonly ShapePreviewRead[] = [
  // Get and list: every B field on Task.
  read("findById Task", "findById", { collection: "Task", id: T(1) }, 1),
  read("find Task sorted", "find", { collection: "Task", sort: [{ title: "asc" }] }, [6, 4, 6]),
  // Filters on Task: literal encoding per kind; to-one relation filters into a view.
  read("enum equals", "find", task({ priority: { equals: "high" } }), 2),
  read("text equals", "find", task({ title: { equals: "Gamma" } }), 1),
  read("rebound text equals", "find", task({ legacyNote: { equals: "kept note" } }), 1),
  read("rebound with default equals", "find", task({ legacyScore: { equals: 5 } }), [4, 2, 4]),
  read("coalesced boolean false", "find", task({ done: { equals: false } }), 4),
  read("coalesced boolean true", "find", task({ done: { equals: true } }), [2, 0, 2]),
  read("new boolean true", "find", task({ pinned: { equals: true } }), [6, 4, 6]),
  read("number 1", "find", task({ one: { equals: 1 } }), [6, 4, 6]),
  read("number 0.1", "find", task({ tenth: { equals: 0.1 } }), [6, 4, 6]),
  read("number 1/3", "find", task({ third: { equals: 1 / 3 } }), [6, 4, 6]),
  read("number 17 digits", "find", task({ seventeen: { equals: 0.1 + 0.2 } }), [6, 4, 6]),
  read("number 1e21", "find", task({ big: { equals: 1e21 } }), [6, 4, 6]),
  read("number 5e-324", "find", task({ tiny: { equals: 5e-324 } }), [6, 4, 6]),
  read("saved number 1e21", "find", task({ points: { equals: 1e21 } }), 1),
  read("number greater_than", "find", task({ points: { greater_than: 0.2 } }), 3),
  read("date equals default", "find", task({ startsAt: { equals: new Date(STARTS_AT) } }), [6, 4, 6]),
  read("date less_than default", "find", task({ startsAt: { less_than: new Date(STARTS_AT + 1) } }), [6, 4, 6]),
  read("saved date equals", "find", task({ due: { equals: DUE_ONE } }), 1),
  read("saved date less_than", "find", task({ due: { less_than: DUE_FOUR } }), 1),
  read("json equals default", "find", task({ meta: { equals: META } }), [6, 4, 6]),
  read(
    "json equals reordered keys",
    "find",
    task({ meta: { equals: { a: { y: true, z: null }, b: [1, "x"] } } }), [6, 4, 6]),
  read("in", "find", task({ priority: { in: ["low", "high"] } }), [4, 3, 4]),
  read("not_in", "find", task({ priority: { not_in: ["low"] } }), [4, 3, 4]),
  read("not_equals", "find", task({ title: { not_equals: "Alpha" } }), [5, 3, 5]),
  read("contains", "find", task({ title: { contains: "TA" } }), [3, 1, 3]),
  read("like", "find", task({ title: { like: "%a" } }), [5, 3, 5]),
  read("quoted text default", "find", task({ label: { equals: QUOTED } }), [6, 4, 6]),
  read("quoted saved text", "find", task({ legacyNote: { equals: "o'brien" } }), 1),
  read("reference equals", "find", task({ projectId: { equals: P1 } }), [3, 1, 3]),
  read("defaulted reference equals", "find", task({ homeId: { equals: H1 } }), [6, 4, 6]),
  read("exists optional", "find", task({ due: { exists: true } }), 3),
  read("exists reference", "find", task({ ownerId: { exists: false } }), [6, 4, 6]),
  read("exists blob", "find", task({ cover: { exists: true } }), 2),
  read("relation filter project.color", "find", task({ project: { color: { equals: "red" } } }), [3, 1, 3]),
  read("relation filter home.name", "find", task({ home: { name: { equals: "Harbor" } } }), [6, 4, 6]),
  // Sorts: ordering of view literals and NULLs.
  read("sort enum desc", "find", { collection: "Task", sort: [{ priority: "desc" }, { title: "asc" }] }, [6, 4, 6]),
  read("sort date then number", "find", { collection: "Task", sort: [{ due: "asc" }, { points: "desc" }] }, [6, 4, 6]),
  read(
    "sort two rebound columns",
    "find",
    { collection: "Task", sort: [{ legacyNote: "asc" }, { legacyScore: "desc" }] }, [6, 4, 6]),
  // Counts.
  read("count all", "count", { collection: "Task" }, [6, 4, 6]),
  read("count where", "count", { collection: "Task", where: { done: { equals: false } } }, 4),
  // Aggregates: grouping of literals.
  read(
    "aggregate by priority",
    "aggregate",
    {
      collection: "Task",
      groupBy: ["priority"],
      measures: {
        n: { count: true },
        total: { sum: "points" },
        mean: { average: "points" },
        earliest: { min: "startsAt" },
        latest: { max: "due" },
        thirds: { sum: "third" },
      },
      sort: [{ priority: "asc" }],
    }, 3),
  read(
    "aggregate by two columns",
    "aggregate",
    { collection: "Task", groupBy: ["priority", "done"], measures: { n: { count: true } } }, [5, 3, 5]),
  read(
    "aggregate totals",
    "aggregate",
    { collection: "Task", measures: { top: { max: "big" }, bottom: { min: "tiny" }, rated: { sum: "legacyScore" } } }, 1),
  // Distinct.
  read("distinct enum", "distinct", { collection: "Task", field: "priority" }, 3),
  read("distinct date", "distinct", { collection: "Task", field: "startsAt" }, 1),
  read("distinct boolean", "distinct", { collection: "Task", field: "done" }, [2, 1, 2]),
  read("distinct rebound text desc", "distinct", { collection: "Task", field: "legacyNote", sort: "desc" }, 3),
  read("distinct number", "distinct", { collection: "Task", field: "points" }, [6, 4, 6]),
  // Relationship options.
  read("options Task.ownerId", "relationshipOptions", { collection: "Task", field: "ownerId" }, 0),
  read("options Task.homeId", "relationshipOptions", { collection: "Task", field: "homeId" }, 2),
  read("options Comment.taskId", "relationshipOptions", { collection: "Comment", field: "taskId" }, [6, 4, 6]),
  // To-many filters: joins through views both ways.
  read("Project tasks some", "find", {
    collection: "Project",
    where: { tasks: { some: { priority: { equals: "high" } } } },
    sort: [{ name: "asc" }],
  }, 2),
  read("Project tasks none", "find", {
    collection: "Project",
    where: { tasks: { none: { done: { equals: true } } } },
    sort: [{ name: "asc" }],
  }, [2, 3, 1]),
  read("Project tasks every", "find", {
    collection: "Project",
    where: { tasks: { every: { pinned: { equals: true } } } },
    sort: [{ name: "asc" }],
  }, [3, 3, 2]),
  read("Project color", "find", { collection: "Project", where: { color: { equals: "red" } } }, 1),
  read("Person tasks some", "find", {
    collection: "Person",
    where: { tasks: { some: { status: { equals: "open" } } } },
  }, 0),
  // Relational loading: nested JSON rendering of literals.
  read("Project with tasks", "find", {
    collection: "Project",
    select: {
      id: true,
      name: true,
      tasks: { select: { title: true, startsAt: true, meta: true, big: true, done: true }, sort: [{ title: "asc" }] },
    },
    sort: [{ name: "asc" }],
  }, [3, 3, 2]),
  read("Task with project, owner, home", "find", {
    collection: "Task",
    select: {
      id: true,
      title: true,
      tiny: true,
      project: { select: { name: true, color: true } },
      owner: { select: { name: true } },
      home: { select: { name: true } },
    },
    sort: [{ title: "asc" }],
  }, [6, 4, 6]),
  read("Comment with task", "find", {
    collection: "Comment",
    select: { id: true, body: true, task: { select: { title: true, status: true } } },
  }, 0),
  read("Person with tasks", "find", {
    collection: "Person",
    select: { id: true, tasks: { select: { title: true } } },
  }, 0),
  // Labels: title reads of related views.
  read("Task labels", "find", { collection: "Task", labels: true, sort: [{ title: "asc" }] }, [6, 4, 6]),
  read("Comment labels", "find", { collection: "Comment", labels: true }, 0),
  // Linked-record counts.
  read("Project counts", "find", { collection: "Project", rollups: { n: { from: "Task", on: "projectId", count: true } }, sort: [{ name: "asc" }] }, [3, 3, 2]),
  read("Person counts", "find", { collection: "Person", rollups: { n: { from: "Task", on: "ownerId", count: true } } }, 0),
  // The retained collection rebound: a view over a retained table.
  read("Gone find", "find", { collection: "Gone", sort: [{ label: "asc" }] }, 3),
  read("Gone where new default", "find", { collection: "Gone", where: { kind: { equals: "plain" } } }, 3),
  read("Gone aggregate", "aggregate", {
    collection: "Gone",
    measures: { n: { count: true }, total: { sum: "weight" }, least: { min: "weight" } },
  }, 1),
  // New collections: empty views.
  read("Person find", "find", { collection: "Person" }, 0),
  read("Comment count", "count", { collection: "Comment" }, 0),
];

// ── One step: preview, save, compare ──────────────────────────────────────────────────────

/** A schema-qualified project table or a CTE: either would bypass or shadow the views. */
const QUALIFIED = /(?:^|[^\w."])"?(?:public|main)"?\s*\.\s*"?[A-Za-z_]/i;
const CTE = /\bwith\s+(?:recursive\s+)?"?[A-Za-z_]\w*"?\s*(?:\([^)]*\)\s*)?as\s*\(/i;

interface Outcome {
  readonly value?: unknown;
  readonly error?: unknown;
  readonly statements: readonly string[];
}

const physicalOf = (entities: readonly EntityStatement[]) =>
  Object.freeze(
    Object.fromEntries(projectShape(entities).physicalToEntity.map((row) => [row.physical, row.entity])),
  );

function sizeOf(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "number") return value;
  return value === null || value === undefined ? 0 : 1;
}

function failureOf(error: unknown): unknown {
  const coded = error as { readonly code?: unknown; readonly message?: unknown } | null;
  return { code: coded?.code, message: String(coded?.message ?? error) };
}

let releaseOrdinal = 0;
const nextReleaseImageId = () => {
  releaseOrdinal += 1;
  return `b3:${releaseOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId;
};

/**
 * Runs reads as the Worker does, over one image: its collection schema installed in process, and
 * each statement a packet the image's authority admits, run by the open snapshot.
 */
function collectionReader(
  engine: TestEngineDatabase["engine"],
  image: ApplicationDatabaseImageBinding,
  entities: readonly EntityStatement[],
) {
  const dialect = engine === "sqlite" ? sqliteCollectionDialect : pgCollectionDialect;
  const schema = runtimeCollectionSchema(image.projection.collectionFacts);
  const packets = image.modulePackets;
  if (packets === undefined) throw new Error("the image has no packet authority");
  const physicalTable = (entity: string) => {
    const matches = Object.values(schema.collections).filter((row) => row.entity === entity);
    if (matches.length !== 1) throw new Error(`no physical table for ${entity}`);
    return matches[0]!.physicalTable;
  };
  const envelope = Object.freeze({
    name: "previewRead",
    effects: entities.map((entity) => ({
      kind: "reads" as const,
      subject: entity.name,
      tier: "entity" as const,
    })),
  });
  let active:
    | {
        readonly call: ReturnType<typeof moduleDatabaseCapabilityCall>;
        readonly statements: string[];
        readonly context: AccessContext;
      }
    | undefined;
  const refused = (): Promise<never> => Promise.reject(new Error("a read issued a write"));
  const port: CollectionOperationPort = {
    transaction: (run) => run(port),
    async query(statement) {
      const state = active;
      if (state === undefined) throw new Error("a statement outside its snapshot");
      state.statements.push(statement.sql);
      const packet: ModuleDatabaseQuery = {
        sql: statement.sql,
        params: statement.params,
        method: statement.method,
        reach: {
          reads: statement.reach.reads.map(physicalTable).sort(),
          writes: statement.reach.writes.map(physicalTable).sort(),
        },
        operation: statement.operation,
        collectionGeneration: statement.generation,
        collectionEngine: dialect.engine,
      };
      const answer = (await state.call(
        ["db", "query"],
        admitWorkerDatabasePacketArgs(["db", "query"], [packet], true),
      )) as { readonly rows: readonly unknown[] };
      // The Worker receives the host's frozen rows as a structured clone, which its reader decodes
      // in place (a date inside relation JSON).
      return structuredClone(answer.rows);
    },
    insert: refused,
    insertMany: refused,
    update: refused,
    remove: refused,
  };
  const prepared = prepareCollectionDatabaseInstall({
    schema,
    entities,
    tables: dialect.tablesOf(schema),
    dialect,
    port,
    accessContext: () => active?.context ?? "off",
  });
  return async (
    runner: QuerySnapshotRunner,
    entry: ShapePreviewRead,
    context: AccessContext,
  ): Promise<Outcome> => {
    const statements: string[] = [];
    try {
      const value = await runner.snapshot(async (snapshot) => {
        const executeAuthorized = snapshot.query.executeAuthorized;
        if (executeAuthorized === undefined) throw new Error("the snapshot has no packet authority");
        active = {
          statements,
          context,
          call: moduleDatabaseCapabilityCall({
            version: "v-shape-preview",
            route: { envelope },
            serverTableEntities: packets.serverTableEntities,
            ...(packets.moduleAuthority === undefined ? {} : { moduleAuthority: packets.moduleAuthority }),
            collectionGeneration: schema.generation,
            query: executeAuthorized,
          }),
        };
        try {
          installPreparedCollectionDatabase(prepared);
          return await runInstalledCollectionOperation(entry.method, entry.options);
        } finally {
          active = undefined;
        }
      });
      return { value, statements };
    } catch (error) {
      return { error: failureOf(error), statements };
    }
  };
}

interface ShapePreviewStep {
  readonly name: string;
  /** The candidate under each access mode; `off`'s is the one saved. */
  readonly target: (mode: ShapePreviewAccessMode) => readonly EntityStatement[];
  readonly reads: readonly ShapePreviewRead[];
  readonly modes: readonly ShapePreviewAccessMode[];
  readonly renames?: readonly ShapeRename[];
  readonly rowRules?: readonly ShapeRowRule[];
}

export interface ShapePreviewStepReport {
  readonly step: string;
  /** Reads compared, over every mode. */
  readonly reads: number;
  /** Views the preview created per transaction. */
  readonly views: number;
}

/** What the step found wrong; every list must end empty. */
interface Findings {
  readonly differences: unknown[];
  readonly failures: unknown[];
  readonly counts: unknown[];
  readonly sql: unknown[];
  readonly leftovers: unknown[];
  /** Access modes whose rule changed no read: the rule would prove nothing. */
  readonly inert: unknown[];
}

/**
 * The read set over one database. Steps run in order, each from the shape the last one saved:
 * `main` first on a fresh database; `removal` after `rename`; `caseOnlyRename` after
 * `renameOntoDropped`. Those two touch only Ticket, so they follow `main` with or without the q7
 * steps. A step whose history is missing refuses before it touches the database.
 */
export function createShapePreviewReadSet(database: TestEngineDatabase) {
  const vehicle: TestDatabase = {
    vehicle: database.engine === "pg" ? "PostgreSQL" : database.engine === "pglite" ? "PGlite" : "SQLite",
    query: async (sql, params) => (await database.query(sql, params)).rows,
    exec: (sql) => database.exec(sql),
    port: () => database.port,
    restart: () => Promise.reject(new Error("the read set does not restart its database")),
    close: () => database.close(),
  };
  const project = createProject(vehicle);
  const write = (entities: readonly EntityStatement[], rows: readonly Insert[]) =>
    writeRows(vehicle, entities, rows);
  /** Two pending storage objects the blob refs attach. */
  const seedStorage = async () => {
    const table = (name: string) => (database.engine === "sqlite" ? `karst_${name}` : `karst.${name}`);
    for (const hash of [BLOB_ONE, BLOB_TWO]) {
      await database.exec(
        `insert into ${table("storage_object")} (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt")
           values ('${hash}', 1, 'application/octet-stream', 'owner', 'pending', '2026-01-01T00:00:00.000Z')`,
      );
    }
    await database.exec(`insert into ${table("storage_pending")} (principal, "pendingBytes") values ('owner', 2)`);
  };

  const runStep = async (step: ShapePreviewStep): Promise<ShapePreviewStepReport> => {
    const saved = {
      entities: project.current(),
      acceptedRecordId: project.last().acceptedSelector.acceptedRecordId,
    };
    const findings: Findings = {
      differences: [],
      failures: [],
      counts: [],
      sql: [],
      leftovers: [],
      inert: [],
    };
    const previews = new Map<ShapePreviewAccessMode, readonly Outcome[]>();
    let views = 0;
    for (const mode of step.modes) {
      const target = step.target(mode);
      const result = await createPreviewDatabaseBinding({
        port: database.port,
        tenantId: TENANT,
        saved,
        candidate: {
          releaseImageId: nextReleaseImageId(),
          entities: target,
          serverTableEntities: physicalOf(target),
        },
        ...(step.renames === undefined ? {} : { renames: step.renames }),
        ...(step.rowRules === undefined ? {} : { rowRules: step.rowRules }),
      });
      if (!result.ok) throw result.refusal;
      const { binding } = result;
      views = binding.inputs().temporary.length;
      const reader = collectionReader(database.engine, binding.image, target);
      const outcomes: Outcome[] = [];
      try {
        for (const entry of step.reads) {
          outcomes.push(await reader(binding.queryRunner, entry, contextOf(mode)));
          const left = await temporaryObjects(database);
          if (left.length > 0) findings.leftovers.push({ mode, read: entry.name, left });
        }
      } finally {
        binding.queryAssembly.recovery.dispose();
        binding.queryAssembly.producer.disposeAll();
      }
      previews.set(mode, outcomes);
    }

    const saveEntities = step.target("off");
    await project.step(saveEntities, undefined, undefined, step.rowRules, step.renames);
    const shapes = new Map(saveEntities.map((entity) => [entity.name, contentId(entity)]));
    for (const mode of step.modes) {
      const target = step.target(mode);
      const image = createApplicationDatabaseBindingCache().getOrCreate({
        releaseImageId: nextReleaseImageId(),
        entities: target,
        serverTableEntities: physicalOf(target),
        shapes,
      });
      const runner = createQuerySnapshotRunner(database.port, image.snapshotBinder);
      const reader = collectionReader(database.engine, image, target);
      const before = previews.get(mode)!;
      for (const [index, entry] of step.reads.entries()) {
        const preview = before[index]!;
        const after = await reader(runner, entry, contextOf(mode));
        const at = { step: step.name, mode, read: entry.name };
        if (preview.error !== undefined || after.error !== undefined) {
          findings.failures.push({ ...at, preview: preview.error, saved: after.error });
          continue;
        }
        if (!isDeepStrictEqual(preview.value, after.value)) {
          findings.differences.push({ ...at, preview: preview.value, saved: after.value });
        }
        const size = sizeOf(preview.value);
        const expected = rowsUnder(entry, mode);
        if (size !== expected) findings.counts.push({ ...at, rows: size, expected });
        if (!isDeepStrictEqual(preview.statements, after.statements) || preview.statements.length === 0) {
          findings.sql.push({ ...at, preview: preview.statements, saved: after.statements });
        }
        for (const sql of preview.statements) {
          if (QUALIFIED.test(sql) || CTE.test(sql)) findings.sql.push({ ...at, bypass: sql });
        }
      }
    }
    const off = previews.get("off");
    for (const [mode, outcomes] of previews) {
      if (mode === "off" || off === undefined) continue;
      if (outcomes.every((outcome, index) => isDeepStrictEqual(outcome.value, off[index]!.value))) {
        findings.inert.push(mode);
      }
    }
    expect(findings).toEqual({
      differences: [],
      failures: [],
      counts: [],
      sql: [],
      leftovers: [],
      inert: [],
    });
    // A preview's success is not proof the store is healthy: it still serves a statement.
    await expect(
      database.port.readStatement({ sql: "select 1 as one", params: [], result: "rows" }),
    ).resolves.toMatchObject({ rows: [{ one: 1 }] });
    completed.add(step.name);
    return Object.freeze({ step: step.name, reads: step.reads.length * step.modes.length, views });
  };

  /** The steps whose comparison passed: each later step starts from the shape one of them saved. */
  const completed = new Set<string>();
  const requireHistory = (step: string, needs: readonly string[]) => {
    const missing = needs.filter((name) => !completed.has(name));
    if (missing.length > 0 || (needs.length === 0 && completed.size > 0)) {
      throw new Error(
        `shape preview read set: "${step}" ${needs.length === 0 ? "must run first on a fresh database" : `needs ${missing.map((name) => `"${name}"`).join(", ")} to have passed first`}; the steps share one accepted history and run in order`,
      );
    }
  };
  const current = () => project.current();
  const replace = (entity: EntityStatement) =>
    current().map((existing) => (existing.name === entity.name ? entity : existing));
  const named = (name: string) => current().find((entity) => entity.name === name)!;

  return Object.freeze({
    /**
     * A0 with rows, A retaining `Gone`, `Task.legacy*`, `Task.cover` and `Ticket.status`/`memo`,
     * more rows, then B: every main read per access mode.
     */
    async main(
      modes: readonly ShapePreviewAccessMode[] = SHAPE_PREVIEW_ACCESS_MODES,
    ): Promise<ShapePreviewStepReport> {
      requireHistory("main", []);
      await project.step(A0);
      await seedStorage();
      await write(A0, ROWS_A0);
      await project.step(A);
      await write(A, ROWS_A);
      return runStep({ name: "main", target: mainTarget, reads: MAIN_READS, modes });
    },

    /** q7: a field rename (`points` to `score`) and an entity rename with a new defaulted field. */
    async rename(): Promise<ShapePreviewStepReport> {
      requireHistory("rename", ["main"]);
      const taskBefore = named("Task");
      const { points, ...fields } = taskBefore.fields;
      const taskAfter: EntityStatement = { ...taskBefore, fields: { ...fields, score: points! } };
      const gone = named("Gone");
      const thing: EntityStatement = {
        ...gone,
        name: "Thing",
        fields: { ...gone.fields, size: { type: { kind: "number" }, default: 7 } },
      };
      const target = current().map((entity) =>
        entity.name === "Task" ? taskAfter : entity.name === "Gone" ? thing : entity,
      );
      return runStep({
        name: "rename",
        target: () => target,
        modes: ["off"],
        renames: [
          { kind: "entity", from: "Gone", to: "Thing" },
          { kind: "field", entity: "Task", from: "points", to: "score" },
        ],
        reads: [
          read("Task renamed field", "find", { collection: "Task", select: { id: true, score: true }, sort: [{ title: "asc" }] }, 6),
          read("Task where renamed", "find", task({ score: { greater_than: 0.2 } }), 3),
          read("Task sort renamed", "find", { collection: "Task", sort: [{ score: "desc" }, { title: "asc" }] }, 6),
          read("Task aggregate renamed", "aggregate", {
            collection: "Task",
            groupBy: ["priority"],
            measures: { total: { sum: "score" }, most: { max: "score" } },
          }, 3),
          read("Task distinct renamed", "distinct", { collection: "Task", field: "score" }, 6),
          read("Thing find", "find", { collection: "Thing", sort: [{ label: "asc" }] }, 3),
          read("Thing count new default", "count", { collection: "Thing", where: { size: { equals: 7 } } }, 3),
        ],
      });
    },

    /** q7: a field removed from Task and Thing, and the Comment collection removed: no view. */
    async removal(): Promise<ShapePreviewStepReport> {
      requireHistory("removal", ["rename"]);
      const without = (entity: EntityStatement, field: string): EntityStatement => ({
        ...entity,
        fields: Object.fromEntries(Object.entries(entity.fields).filter(([name]) => name !== field)),
      });
      const target = current()
        .filter((entity) => entity.name !== "Comment")
        .map((entity) =>
          entity.name === "Task"
            ? without(entity, "legacyNote")
            : entity.name === "Thing"
              ? without(entity, "weight")
              : entity,
        );
      return runStep({
        name: "removal",
        target: () => target,
        modes: ["off"],
        reads: [
          read("Task find", "find", { collection: "Task", sort: [{ title: "asc" }] }, 6),
          read("Task count", "count", { collection: "Task" }, 6),
          read("Thing find", "find", { collection: "Thing", sort: [{ label: "asc" }] }, 3),
        ],
      });
    },

    /**
     * `state` renamed to `status` while the retained `status` of another type is dropped by a
     * `delete-retained-column` rule, and the retained `memo` renamed to `note`.
     */
    async renameOntoDropped(): Promise<ShapePreviewStepReport> {
      requireHistory("rename onto dropped", ["main"]);
      const ticket: EntityStatement = { stmt: "entity", name: "Ticket", fields: { status: S, note: OPTIONAL_S } };
      const target = replace(ticket);
      return runStep({
        name: "rename onto dropped",
        target: () => target,
        modes: ["off"],
        renames: [
          { kind: "field", entity: "Ticket", from: "memo", to: "note" },
          { kind: "field", entity: "Ticket", from: "state", to: "status" },
        ],
        rowRules: [{ misfit: "retained-collision/Ticket/status", action: "delete-retained-column" }],
        reads: [
          read("Ticket renamed onto dropped", "find", { collection: "Ticket", sort: [{ status: "asc" }, { note: "asc" }] }, 3),
          read("Ticket where renamed onto dropped", "find", { collection: "Ticket", where: { status: { equals: "open" } } }, 2),
          read("Ticket retained-field rename", "find", { collection: "Ticket", select: { id: true, note: true } }, 3),
          read("Ticket where retained-field rename", "find", { collection: "Ticket", where: { note: { equals: "first memo" } } }, 1),
        ],
      });
    },

    /**
     * One step per answered row rule kind, each previewed and then saved, over collections added
     * after `main`: an enum `delete-rows` beside NULLs (Bin's joins read the filtered Lot), an
     * existing column's `set-value` with a `delete-removed`, a `delete-rows` of NULLs on a renamed
     * field, a `map-value` then a `keep-one` on one field, a `keep-one` with a default over NULLs
     * and rows holding it, a `keep-one` on a new column with a default, a `set-value` on a new unique
     * column over its one row, a `set-value` on a new column beside a new defaulted one, and a
     * `delete-rows` of every row.
     */
    async rowRules(): Promise<readonly ShapePreviewStepReport[]> {
      requireHistory("row rules", ["main"]);
      const base = current().filter((entity) => !["Bin", "Lot", "Crate", "Box"].includes(entity.name));
      const lotWith = (fields: Readonly<Record<string, FieldSpec>>, drop: readonly string[] = []) => {
        const before = named("Lot");
        return {
          ...before,
          fields: Object.fromEntries(
            [...Object.entries(before.fields), ...Object.entries(fields)].filter(([name]) => !drop.includes(name)),
          ),
        };
      };
      const step = (
        name: string,
        entity: EntityStatement,
        rowRules: readonly ShapeRowRule[],
        reads: readonly ShapePreviewRead[],
        renames?: readonly ShapeRename[],
      ) => {
        const target = replace(entity);
        return runStep({
          name,
          target: () => target,
          modes: ["off"],
          rowRules,
          reads,
          ...(renames === undefined ? {} : { renames }),
        });
      };
      const lots = (rows: number) => read("Lot find", "find", { collection: "Lot", sort: [{ name: "asc" }] }, rows);
      const binCounts = read("Bin lot counts", "find", { collection: "Bin", rollups: { n: { from: "Lot", on: "binId", count: true } }, sort: [{ name: "asc" }] }, 2);
      await project.step([...base, BIN, LOT_R0, CRATE, BOX]);
      await write([...base, BIN, LOT_R0, CRATE, BOX], ROWS_R0);
      const reports: ShapePreviewStepReport[] = [];
      reports.push(
        await step(
          "enum delete-rows",
          lotWith({ grade: OPTIONAL_ENUM(["a", "b"]) }),
          [{ misfit: "enum/Lot/grade/x", action: "delete-rows" }],
          [
            lots(9),
            read("Lot count", "count", { collection: "Lot" }, 9),
            read("Lot grade missing", "find", { collection: "Lot", where: { grade: { exists: false } } }, 3),
            binCounts,
            read("Bin with lots", "find", {
              collection: "Bin",
              select: { id: true, lots: { select: { name: true, grade: true }, sort: [{ name: "asc" }] } },
              sort: [{ name: "asc" }],
            }, 2),
          ],
        ),
      );
      reports.push(
        await step(
          "set-value and delete-removed",
          lotWith({ qty: { type: { kind: "number" } } }, ["grade"]),
          [
            { misfit: "not-null/Lot/qty", action: "set-value", value: 0 },
            { misfit: "removed-data/Lot/grade", action: "delete-removed" },
          ],
          [
            lots(9),
            read("Lot qty zero", "find", { collection: "Lot", where: { qty: { equals: 0 } } }, 4),
            read("Lot qty total", "aggregate", { collection: "Lot", measures: { total: { sum: "qty" } } }, 1),
          ],
        ),
      );
      reports.push(
        await step(
          "delete-rows of NULLs on a renamed field",
          lotWith({ remark: S }, ["note"]),
          [{ misfit: "not-null/Lot/remark", action: "delete-rows" }],
          [
            lots(7),
            read("Lot remark equals", "find", { collection: "Lot", where: { remark: { equals: "n9" } } }, 1),
            binCounts,
          ],
          [{ kind: "field", entity: "Lot", from: "note", to: "remark" }],
        ),
      );
      reports.push(
        await step(
          "map-value then keep-one",
          lotWith({ color: { ...OPTIONAL_ENUM(["red", "blue"]), unique: true } }),
          [
            { misfit: "enum/Lot/color/old", action: "map-value", to: "blue" },
            { misfit: "unique/Lot/color", action: "keep-one" },
          ],
          [
            lots(5),
            read("Lot color blue", "find", { collection: "Lot", where: { color: { equals: "blue" } } }, 1),
            read("Lot color missing", "find", { collection: "Lot", where: { color: { exists: false } } }, 3),
          ],
        ),
      );
      reports.push(
        await step(
          "keep-one with a default",
          lotWith({ code: { type: { kind: "string" }, unique: true, default: "none" } }),
          [{ misfit: "unique/Lot/code", action: "keep-one" }],
          [
            lots(3),
            read("Lot code default", "find", { collection: "Lot", where: { code: { equals: "none" } } }, 1),
            binCounts,
          ],
        ),
      );
      reports.push(
        await step(
          "keep-one on a new column with a default",
          { ...CRATE, fields: { ...CRATE.fields, slot: { type: { kind: "string" }, unique: true, default: "s" } } },
          [{ misfit: "unique/Crate/slot", action: "keep-one" }],
          [
            read("Crate find", "find", { collection: "Crate", sort: [{ name: "asc" }] }, 1),
            read("Crate slot", "count", { collection: "Crate", where: { slot: { equals: "s" } } }, 1),
          ],
        ),
      );
      reports.push(
        await step(
          "set-value on a unique field with one NULL row",
          {
            ...named("Crate"),
            fields: { ...named("Crate").fields, code: { type: { kind: "string" }, unique: true } },
          },
          [{ misfit: "not-null/Crate/code", action: "set-value", value: "c-1" }],
          [
            read("Crate find", "find", { collection: "Crate", sort: [{ name: "asc" }] }, 1),
            read("Crate code", "count", { collection: "Crate", where: { code: { equals: "c-1" } } }, 1),
          ],
        ),
      );
      const owned: EntityStatement = {
        ...BOX,
        fields: { ...BOX.fields, owner: S, size: { type: { kind: "number" }, default: 4 } },
      };
      reports.push(
        await step(
          "set-value on a new column",
          owned,
          [{ misfit: "not-null/Box/owner", action: "set-value", value: "ann" }],
          [
            read("Box find", "find", { collection: "Box", sort: [{ label: "asc" }] }, 3),
            read("Box owner", "count", { collection: "Box", where: { owner: { equals: "ann" } } }, 3),
          ],
        ),
      );
      reports.push(
        await step(
          "delete-rows of every row",
          { ...owned, fields: { ...owned.fields, tag: S } },
          [{ misfit: "not-null/Box/tag", action: "delete-rows" }],
          [
            read("Box count", "count", { collection: "Box" }, 0),
            read("Box find", "find", { collection: "Box" }, 0),
          ],
        ),
      );
      return Object.freeze(reports);
    },

    /**
     * A multiple enum's removed values, each previewed and then saved: `ben` mapped to `dev` beside
     * `cy` dropped, with the values reordered, then `dev`'s rows deleted.
     */
    async multipleEnum(): Promise<readonly ShapePreviewStepReport[]> {
      requireHistory("multiple enum", ["main"]);
      const base = current().filter((entity) => entity.name !== "Pick");
      await project.step([...base, PICK(["ana", "ben", "cy", "dev"])]);
      await write([...base, PICK(["ana", "ben", "cy", "dev"])], ROWS_PICK);
      await database.exec(`update pick set shares = '[]' where name = 'p9'`);
      const step = (name: string, values: readonly string[], rowRules: readonly ShapeRowRule[], reads: readonly ShapePreviewRead[]) => {
        const target = replace(PICK(values));
        return runStep({ name, target: () => target, modes: ["off"], rowRules, reads });
      };
      const picks = (rows: number) => read("Pick find", "find", { collection: "Pick", sort: [{ name: "asc" }] }, rows);
      const holding = (value: string, rows: number) =>
        read(`Pick includes ${value}`, "find", { collection: "Pick", where: { shares: { includes: value } }, sort: [{ name: "asc" }] }, rows);
      const empty = read("Pick none", "count", { collection: "Pick", where: { shares: { exists: false } } }, 2);
      return Object.freeze([
        await step(
          "multiple enum map-value and remove-value",
          ["dev", "ana"],
          [
            { misfit: "enum/Pick/shares/ben", action: "map-value", to: "dev" },
            { misfit: "enum/Pick/shares/cy", action: "remove-value" },
          ],
          [picks(9), holding("dev", 5), holding("ana", 3), empty],
        ),
        await step(
          "multiple enum delete-rows",
          ["ana"],
          [{ misfit: "enum/Pick/shares/dev", action: "delete-rows" }],
          [picks(4), holding("ana", 1), empty],
        ),
      ]);
    },

    /** Ticket renamed to TICKET: a view over its own table. */
    async caseOnlyRename(): Promise<ShapePreviewStepReport> {
      requireHistory("case-only rename", ["rename onto dropped"]);
      const ticket = named("Ticket");
      const target = current().map((entity) => (entity === ticket ? { ...ticket, name: "TICKET" } : entity));
      return runStep({
        name: "case-only rename",
        target: () => target,
        modes: ["off"],
        renames: [{ kind: "entity", from: "Ticket", to: "TICKET" }],
        reads: [
          read("TICKET find", "find", { collection: "TICKET", sort: [{ status: "asc" }] }, 3),
          read("TICKET where", "find", { collection: "TICKET", where: { status: { equals: "open" } } }, 2),
        ],
      });
    },
  });
}

export { MAIN_READS as SHAPE_PREVIEW_MAIN_READS };
