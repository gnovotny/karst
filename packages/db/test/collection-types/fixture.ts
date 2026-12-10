import {
  aggregate,
  collection,
  count,
  create,
  createMany,
  distinct,
  drizzle,
  find,
  findById,
  findOne,
  relationshipOptions,
  remove,
  removeMany,
  update,
  updateMany,
  type CollectionField,
  type CollectionTable,
  type PatchData,
  type UpdateData,
} from "../../src/index";
import { eq } from "drizzle-orm";
import type { FieldType } from "@karst/nf-core";

declare global {
  interface KarstCollectionRegistry {
    orders: {
      lines: { type: "json"; required: true };
      metadata: { type: "json" };
    };
    users: {
      name: { type: "text"; required: true };
      manager: { type: "relationship"; collection: "users" };
      reports: { type: "join"; collection: "users"; on: "manager" };
    };
    tasks: {
      title: { type: "text"; required: true };
      status: { type: "enum"; values: readonly ["open", "done"]; required: true; default: "open" };
      points: { type: "number" };
      due: { type: "date" };
      owner: { type: "relationship"; collection: "users"; required: true };
      reviewer: { type: "relationship"; collection: "users" };
      comments: { type: "join"; collection: "comments"; on: "task" };
      featured: { type: "join"; collection: "comments"; on: "featuredTask"; hasMany: false };
    };
    expenses: {
      title: { type: "text"; required: true; unique: false };
      sharedBy: {
        type: "enum";
        values: readonly ["Ana", "Ben", "Chloe"];
        multiple: true;
        required: true;
        unique: false;
        default: readonly ["Ana"];
      };
      tags: { type: "enum"; values: readonly ["food", "rent"]; multiple: true; required: false };
      payer: { type: "relationship"; collection: "users" };
      amount: { type: "number" };
    };
    invoices: {
      ownerId: { type: "text" };
      amount: { type: "number"; required: true };
    };
    lines: {
      body: { type: "text" };
      invoice: { type: "relationship"; collection: "invoices" };
    };
    comments: {
      body: { type: "text" };
      task: { type: "relationship"; collection: "tasks"; required: true };
      featuredTask: { type: "relationship"; collection: "tasks"; unique: true };
      author: { type: "relationship"; collection: "users"; required: true };
    };
  }
  interface KarstCollectionTitles {
    users: "name";
    tasks: "points";
  }
}

const Users = collection("users", {
  name: { type: "text", required: true },
  manager: { type: "relationship", collection: "users" },
  reports: { type: "join", collection: "users", on: "manager" },
});
const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "done"], required: true, default: "open" },
  due: { type: "date", default: 0 },
  owner: { type: "relationship", collection: "users", required: true },
  comments: { type: "join", collection: "comments", on: "task" },
});
void Users;
void Tasks;
// A collection title names one scalar field.
collection(
  "tasks",
  { title: { type: "text" }, status: { type: "enum", values: ["open"] } },
  { title: "status" },
);
collection(
  "tasks",
  { due: { type: "date" }, done: { type: "boolean" }, rank: { type: "number" } },
  { title: "due" },
);
collection("tasks", { title: { type: "text" } }, {});

collection("orders", { lines: { type: "json", required: true }, metadata: { type: "json" } });
create({ collection: "orders", data: { lines: [{ sku: "A", quantity: 2, note: null }] } });
update({ collection: "orders", id: "order-id", data: { metadata: null } });
find({
  collection: "orders",
  where: { lines: { in: [[{ sku: "A" }], null] } },
  select: { lines: true },
});
// @ts-expect-error required JSON document cannot be cleared
create({ collection: "orders", data: { lines: null } });
// @ts-expect-error host objects are not JSON documents
create({ collection: "orders", data: { lines: new Date() } });
// @ts-expect-error undefined document properties would be lost on persistence
create({ collection: "orders", data: { lines: { quantity: undefined } } });
// JSON literal defaults are part of the canonical descriptor.
collection("orders", { lines: { type: "json", default: [] } });
// @ts-expect-error JSON filters compare whole documents, not text fragments
find({ collection: "orders", where: { lines: { contains: "sku" } } });
// A date takes a window of days or of calendar months, one per field.
find({ collection: "tasks", where: { due: { months: { from: 0, to: 0 } } } });
// @ts-expect-error days and months together
find({ collection: "tasks", where: { due: { days: { from: 0 }, months: { from: 0 } } } });

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

// @ts-expect-error unknown target has no fallback string overload
collection("unknown", { name: { type: "text" } });
// @ts-expect-error join source must point back through an authored relationship
collection("tasks", { wrong: { type: "join", collection: "comments", on: "author" } });
collection("tasks", {
  // @ts-expect-error reverse-one requires a unique source relationship
  wrong: { type: "join", collection: "comments", on: "task", hasMany: false },
});
// @ts-expect-error invalid enum default
collection("tasks", { status: { type: "enum", values: ["open", "done"], default: "missing" } });
// Enum colors name listed values and palette hues.
collection("tasks", {
  status: { type: "enum", values: ["open", "done"], colors: { done: "green" } },
});
collection("tasks", {
  // @ts-expect-error enum colors name only listed values
  status: { type: "enum", values: ["open", "done"], colors: { closed: "green" } },
});
collection("tasks", {
  // @ts-expect-error enum colors are palette hues
  status: { type: "enum", values: ["open", "done"], colors: { done: "lime" } },
});
// @ts-expect-error canonical date defaults are numeric epoch milliseconds
collection("tasks", { due: { type: "date", default: new Date() } });
// @ts-expect-error descriptor options are closed
collection("tasks", { title: { type: "text", indexed: true } });
// @ts-expect-error blob requires generated capability
collection("tasks", { attachment: { type: "blob" } });
// @ts-expect-error a title names a declared field
collection("tasks", { title: { type: "text" } }, { title: "missing" });
// An access rule is typed against the fields; an owner field is optional in create data.
collection(
  "invoices",
  {
    ownerId: { type: "text" },
    code: { type: "text", required: true },
    amount: { type: "number", required: true },
    status: { type: "enum", values: ["draft", "sent"] },
    team: { type: "relationship", collection: "users" },
    lines: { type: "join", collection: "lines", on: "invoice" },
  },
  {
    access: {
      ownerField: "ownerId",
      read: {
        any: [
          { role: ["staff", "author"] },
          { field: "ownerId", equals: "$userId" },
          { field: "amount", equals: 5 },
          { field: "status", equals: "sent" },
          { field: "teamId", equals: "00000000-0000-4000-8000-000000000000" },
          { field: "id", equals: "00000000-0000-4000-8000-000000000000" },
          { path: "team.members.user", contains: "$userId" },
          { path: "lines.body", contains: "literal" },
        ],
      },
      create: "authenticated",
      write: "owner",
      fields: { status: { write: { role: "staff" } }, teamId: { update: "none" } },
    },
  },
);
create({ collection: "invoices", data: { amount: 1 } });
create({ collection: "invoices", data: { amount: 1, ownerId: "user" } });
// @ts-expect-error an unknown rule key
collection("invoices", { code: { type: "text" } }, { access: { reed: "public" } });
// @ts-expect-error an unknown rule form
collection("invoices", { code: { type: "text" } }, { access: { read: "everyone" } });
collection(
  "invoices",
  { code: { type: "text" } },
  // @ts-expect-error a rule names a declared field
  { access: { read: { field: "x", equals: "a" } } },
);
collection(
  "invoices",
  { n: { type: "number" } },
  // @ts-expect-error a literal fits its field's type
  { access: { read: { field: "n", equals: "a" } } },
);
collection(
  "invoices",
  { n: { type: "number", required: true } },
  // @ts-expect-error a required field takes no null
  { access: { read: { field: "n", equals: null } } },
);
collection(
  "invoices",
  { n: { type: "number" } },
  // @ts-expect-error $userId is compared to text
  { access: { read: { field: "n", equals: "$userId" } } },
);
collection(
  "invoices",
  { code: { type: "text" } },
  // @ts-expect-error a path starts on a declared relationship or join
  { access: { read: { path: "team.user", contains: "$userId" } } },
);
collection(
  "invoices",
  { code: { type: "text", required: true } },
  // @ts-expect-error an owner field is optional
  { access: { ownerField: "code" } },
);
collection(
  "invoices",
  { code: { type: "text", default: "bob" } },
  // @ts-expect-error an owner field has no default
  { access: { ownerField: "code" } },
);
// @ts-expect-error an owner field is text
collection("invoices", { n: { type: "number" } }, { access: { ownerField: "n" } });
collection(
  "invoices",
  { code: { type: "text" } },
  // @ts-expect-error a field rule looks at the caller only
  { access: { fields: { code: { write: "owner" } } } },
);
collection(
  "invoices",
  { code: { type: "text" } },
  // @ts-expect-error a field rule names a stored field
  { access: { fields: { x: { write: "none" } } } },
);
// @ts-expect-error a title names a scalar field, not a relationship
collection("tasks", { owner: { type: "relationship", collection: "users" } }, { title: "owner" });
// @ts-expect-error a title is not a JSON document
collection("orders", { lines: { type: "json" } }, { title: "lines" });
// @ts-expect-error collection options are closed
collection("tasks", { title: { type: "text" } }, { label: "title" });

const created = create({ collection: "tasks", data: { title: "Review", ownerId: "user-id" } });
type Created = Awaited<typeof created>;
declare const createdRow: Created;
const nullableTitle: string | null = createdRow.title;
const nullableOwnerId: string | null = createdRow.ownerId;
const nonnullableId: string = createdRow.id;
void nullableTitle;
void nullableOwnerId;
void nonnullableId;
type _TitleIsPhysicallyNullable = Expect<Equal<Created["title"], string | null>>;
type _IdIsNonnullable = Expect<Equal<Created["id"], string>>;
// The authored hue union is the palette the schema checks (`TagHue` through `FieldType`).
type EnumHue<D> = D extends { readonly colors?: infer C }
  ? NonNullable<C>[keyof NonNullable<C>]
  : never;
type _EnumHuesArePalette = Expect<
  Equal<
    NonNullable<EnumHue<Extract<CollectionField, { readonly type: "enum" }>>>,
    NonNullable<EnumHue<Extract<FieldType, { readonly kind: "enum" }>>>
  >
>;
type _EnumHuesAreNamed = Expect<
  Equal<
    "gray" extends EnumHue<Extract<CollectionField, { readonly type: "enum" }>> ? true : false,
    true
  >
>;
// @ts-expect-error omitted required title
create({ collection: "tasks", data: { ownerId: "user-id" } });
// @ts-expect-error required owner cannot be null
create({ collection: "tasks", data: { title: "Review", ownerId: null } });
// @ts-expect-error enum is closed
create({ collection: "tasks", data: { title: "Review", ownerId: "user-id", status: "pending" } });
// @ts-expect-error relation object is not a write input
create({ collection: "tasks", data: { title: "Review", owner: { id: "user-id" } } });
// @ts-expect-error no arbitrary collection name fallback
find({ collection: "other" });

update({ collection: "tasks", id: "task-id", data: { reviewerId: null, points: null } });
update({
  collection: "tasks",
  id: "task-id",
  where: {
    status: { equals: "open" },
    points: { greater_than: 0 },
    owner: { name: { equals: "Ada" } },
    comments: { some: { body: { contains: "x" } } },
  },
  data: { status: "done" },
});
update({ collection: "tasks", id: "task-id", data: { points: { $inc: -1 } } });
update({
  collection: "tasks",
  id: "task-id",
  where: { points: { greater_than: 0 } },
  data: { points: { $inc: -1 }, status: "done" },
});
updateMany({ collection: "tasks", where: {}, data: { points: { $inc: 1 } } });
const incrementData: UpdateData<"tasks"> = { points: { $inc: 1 }, status: "done" };
void incrementData;
// @ts-expect-error $inc is on number fields only
update({ collection: "tasks", id: "task-id", data: { title: { $inc: 1 } } });
// @ts-expect-error $inc takes a number
update({ collection: "tasks", id: "task-id", data: { points: { $inc: "1" } } });
// @ts-expect-error $inc takes exactly one key
update({ collection: "tasks", id: "task-id", data: { points: { $inc: 1, x: 2 } } });
// @ts-expect-error a number field takes no other object
update({ collection: "tasks", id: "task-id", data: { points: { add: 1 } } });
// @ts-expect-error create has no increment
create({ collection: "tasks", data: { title: "Review", points: { $inc: 1 } } });
// @ts-expect-error createMany has no increment
createMany({ collection: "tasks", data: [{ title: "Review", points: { $inc: 1 } }] });
// @ts-expect-error PatchData stays plain values, as template specialization relies on
const plainPatch: PatchData<"tasks"> = { points: { $inc: 1 } };
void plainPatch;
// @ts-expect-error a guard is on an identified row: id stays required
update({ collection: "tasks", where: { status: { equals: "open" } }, data: { status: "done" } });
// @ts-expect-error update's where takes the same fields as find's
update({ collection: "tasks", id: "task-id", where: { unknown: { equals: 1 } }, data: {} });
// @ts-expect-error update's where takes the same operators as find's
update({ collection: "tasks", id: "task-id", where: { title: { greater_than: "a" } }, data: {} });
// @ts-expect-error required title cannot be cleared
update({ collection: "tasks", id: "task-id", data: { title: null } });
// @ts-expect-error loaded relation is not patchable
update({ collection: "tasks", id: "task-id", data: { owner: { id: "user-id" } } });
// @ts-expect-error invalid enum patch
update({ collection: "tasks", id: "task-id", data: { status: "pending" } });

find({
  collection: "tasks",
  where: {
    title: { contains: "review", not_equals: null },
    points: { greater_than: 2 },
    status: { in: ["open", null] },
    comments: { every: { body: { exists: true } } },
    owner: { name: { equals: "Ada" } },
    and: [{ reviewerId: { equals: null } }],
  },
  sort: [{ title: "asc" }, { id: "desc" }],
  limit: null,
});
find({
  collection: "tasks",
  where: {
    comments: {
      some: { body: { exists: true } },
      none: { body: { equals: "blocked" } },
      every: { body: { not_equals: null } },
    },
  },
});
// @ts-expect-error numeric comparison rejects text
find({ collection: "tasks", where: { points: { greater_than: "2" } } });
// @ts-expect-error text does not have numeric ordering
find({ collection: "tasks", where: { title: { greater_than: "a" } } });
// @ts-expect-error invalid enum predicate
find({ collection: "tasks", where: { status: { equals: "pending" } } });
// @ts-expect-error date inputs use Date values
find({ collection: "tasks", where: { due: { less_than: "2026-09-22" } } });
// @ts-expect-error unknown filter key
find({ collection: "tasks", where: { mystery: { equals: 1 } } });
// @ts-expect-error unknown sort key
find({ collection: "tasks", sort: [{ mystery: "asc" }] });
// @ts-expect-error sort direction is closed
find({ collection: "tasks", sort: [{ title: "up" }] });
// @ts-expect-error many relation requires some/none/every
find({ collection: "tasks", where: { comments: { body: { equals: "x" } } } });

// A bare value is `equals`, as hand-written code writes it.
const ownerId = "user-id";
find({
  collection: "tasks",
  where: {
    ownerId,
    id: "task-id",
    title: "Review",
    status: "open",
    points: 2,
    due: new Date(0),
    reviewerId: null,
    owner: { name: "Ada", manager: { name: null } },
    comments: { some: { body: "x" }, none: { body: null } },
    featured: { body: "x" },
    or: [{ title: "a" }, { and: [{ points: 1 }] }],
  },
});
findOne({
  collection: "users",
  where: { name: "Ada" },
  select: { reports: { where: { name: "Bo" } } },
});
count({ collection: "tasks", where: { ownerId } });
distinct({ collection: "tasks", field: "status", where: { ownerId } });
update({ collection: "tasks", id: "task-id", where: { status: "open" }, data: { status: "done" } });
updateMany({ collection: "tasks", where: { ownerId }, data: { status: "done" } });
removeMany({ collection: "tasks", where: { ownerId, points: null } });
// @ts-expect-error a bare value has the field's type
find({ collection: "tasks", where: { points: "2" } });
// @ts-expect-error a bare enum value is one of its values
find({ collection: "tasks", where: { status: "pending" } });
// @ts-expect-error a bare date is a Date
find({ collection: "tasks", where: { due: "2026-09-22" } });
// @ts-expect-error a bare array is not `in`
find({ collection: "tasks", where: { title: ["a", "b"] } });
// @ts-expect-error a json field takes operators only: a bare object would read as one
find({ collection: "orders", where: { metadata: { sku: "A" } } });
// @ts-expect-error a json field takes operators only, for a bare scalar too
find({ collection: "orders", where: { metadata: "A" } });
// @ts-expect-error a json field takes operators only, for null too
find({ collection: "orders", where: { metadata: null } });
find({ collection: "orders", where: { metadata: { equals: { sku: "A" } } } });

const selected = find({
  collection: "tasks",
  select: {
    title: true,
    owner: { select: { name: true } },
    comments: { select: { body: true, author: { select: { name: true } } } },
    featured: { select: { body: true } },
  },
});
type SelectedRow = Awaited<typeof selected>[number];
declare const selectedRow: SelectedRow;
const selectedTitle: string | null = selectedRow.title;
const selectedOwner: string | null = selectedRow.owner?.name ?? null;
const selectedComment: string | null = selectedRow.comments[0]!.author?.name ?? null;
const selectedFeatured: string | null = selectedRow.featured?.body ?? null;
void selectedTitle;
void selectedOwner;
void selectedComment;
void selectedFeatured;
type _SelectedKeys = Expect<Equal<keyof SelectedRow, "title" | "owner" | "comments" | "featured">>;
type OneShape = { name: string | null } | null;
type ManyShape = { body: string | null; author: { name: string | null } | null }[];
type _OneRelationForward = Expect<SelectedRow["owner"] extends OneShape ? true : false>;
type _OneRelationReverse = Expect<OneShape extends SelectedRow["owner"] ? true : false>;
type _ManyRelationForward = Expect<SelectedRow["comments"] extends ManyShape ? true : false>;
type _ManyRelationReverse = Expect<ManyShape extends SelectedRow["comments"] ? true : false>;
// @ts-expect-error explicit selection contains no implicit id
selectedRow.id;
// @ts-expect-error unselected stored field is absent
selectedRow.status;
// @ts-expect-error nested selection contains no implicit id
selectedRow.owner?.id;

// @ts-expect-error invalid selected key
find({ collection: "tasks", select: { nonexistent: true } });
// @ts-expect-error a valid stored selection does not permit a sibling typo
find({ collection: "tasks", select: { id: true, typo: true } });
// @ts-expect-error invalid nested selected key
find({ collection: "tasks", select: { owner: { select: { nonexistent: true } } } });
// @ts-expect-error a valid nested selection does not permit a sibling typo
find({ collection: "tasks", select: { comments: { select: { body: true, typo: true } } } });
// @ts-expect-error explicit scalar selection is true only
find({ collection: "tasks", select: { title: false } });

const completeRelations = find({
  collection: "tasks",
  select: {
    owner: true,
    comments: true,
    featured: true,
  },
});
type CompleteRelations = Awaited<typeof completeRelations>[number];
type _CompleteOwnerKeys = Expect<
  Equal<keyof NonNullable<CompleteRelations["owner"]>, "id" | "name" | "managerId">
>;
type _CompleteManyKeys = Expect<
  Equal<
    keyof CompleteRelations["comments"][number],
    "id" | "body" | "taskId" | "featuredTaskId" | "authorId"
  >
>;
type _CompleteReverseOne = Expect<
  Equal<CompleteRelations["featured"], CompleteRelations["comments"][number] | null>
>;
type _NoImplicitParentFields = Expect<
  Equal<keyof CompleteRelations, "owner" | "comments" | "featured">
>;
const nestedComplete = find({
  collection: "tasks",
  select: { comments: { select: { author: true } } },
});
type _NestedComplete = Expect<
  Equal<
    Awaited<typeof nestedComplete>[number]["comments"][number]["author"],
    CompleteRelations["owner"]
  >
>;
// @ts-expect-error relation selection does not accept false
find({ collection: "tasks", select: { owner: false } });
// @ts-expect-error true shorthand does not admit unknown sibling fields
find({ collection: "tasks", select: { owner: true, typo: true } });

// Labels: `_labels` keyed by stored key, `_label` keeps the title field's type or is the id.
const labeled = find({ collection: "tasks", labels: true });
type LabeledRow = Awaited<typeof labeled>[number];
type _LabeledKeys = Expect<Equal<keyof LabeledRow["_labels"], "ownerId" | "reviewerId">>;
type _LabeledOwner = Expect<
  Equal<
    LabeledRow["_labels"]["ownerId"],
    { label: string; collection: "users"; field?: "name" } | undefined
  >
>;
type _LabeledSelf = Expect<Equal<LabeledRow["_label"], number | string>>;
type _LabeledStored = Expect<Equal<LabeledRow["title"], string | null>>;
const labeledComment = findOne({
  collection: "comments",
  labels: true,
  select: { body: true, taskId: true },
});
type LabeledComment = NonNullable<Awaited<typeof labeledComment>>;
type _SelectedLabelKeys = Expect<Equal<keyof LabeledComment["_labels"], "taskId">>;
type _TitledTarget = Expect<
  Equal<NonNullable<LabeledComment["_labels"]["taskId"]>["label"], number | string>
>;
type _TitlelessSelf = Expect<Equal<LabeledComment["_label"], string>>;
const labeledUser = findById({ collection: "users", id: "id", labels: true });
type _SelfRelationship = Expect<
  Equal<
    NonNullable<Awaited<typeof labeledUser>>["_labels"]["managerId"],
    { label: string; collection: "users"; field?: "name" } | undefined
  >
>;
const unlabeled = find({ collection: "tasks", labels: false });
type _Unlabeled = Expect<
  Equal<Awaited<typeof unlabeled>[number], Awaited<ReturnType<typeof find<"tasks">>>[number]>
>;
declare const unlabeledRow: Awaited<typeof unlabeled>[number];
// @ts-expect-error rows read without labels have no _labels
unlabeledRow._labels;
// @ts-expect-error labels is a boolean flag
find({ collection: "tasks", labels: "yes" });
// @ts-expect-error count does not label
count({ collection: "tasks", labels: true });
// @ts-expect-error writes do not label
remove({ collection: "tasks", id: "id", labels: true });

// Rollups: `_rollups` holds one measure per name over the records linking to each row.
const counted = find({
  collection: "tasks",
  labels: true,
  rollups: { notes: { from: "comments", on: "taskId", count: true } },
});
type CountedRow = Awaited<typeof counted>[number];
type _CountedKeys = Expect<Equal<CountedRow["_rollups"], { notes: number }>>;
type _CountedLabels = Expect<Equal<keyof CountedRow["_labels"], "ownerId" | "reviewerId">>;
declare const uncountedRow: Awaited<typeof unlabeled>[number];
// findById takes the same rollups, for one record's page.
const countedOne = findById({
  collection: "tasks",
  id: "id",
  rollups: { notes: { from: "comments", on: "taskId", count: true } },
});
type _CountedOne = Expect<
  Equal<NonNullable<Awaited<typeof countedOne>>["_rollups"], { notes: number }>
>;
const rolled = find({
  collection: "users",
  rollups: {
    owned: { from: "tasks", on: "ownerId", count: true },
    open: { from: "tasks", on: "ownerId", sum: "points", where: { status: { equals: "open" } } },
    mean: { from: "tasks", on: "reviewerId", average: "points" },
    written: { from: "comments", on: "authorId", count: true },
    every: { from: "tasks", on: "ownerId", count: "all" },
  },
});
type RolledRow = Awaited<typeof rolled>[number];
type _RolledUp = Expect<
  Equal<
    RolledRow["_rollups"],
    { owned: number; open: number; mean: number | null; written: number; every: number }
  >
>;
// A pick is one field of the latest or earliest linked record by a number or date field, or null.
const picked = find({
  collection: "users",
  rollups: {
    lastTitle: { from: "tasks", on: "ownerId", latest: "title", by: "due" },
    firstStatus: { from: "tasks", on: "reviewerId", earliest: "status", by: "points" },
  },
});
type _Picked = Expect<
  Equal<
    Awaited<typeof picked>[number]["_rollups"],
    { lastTitle: string | null; firstStatus: "open" | "done" | null }
  >
>;
// @ts-expect-error a pick takes by
find({ collection: "users", rollups: { n: { from: "tasks", on: "ownerId", latest: "title" } } });
find({
  collection: "users",
  // @ts-expect-error a pick's by is a number or date field
  rollups: { n: { from: "tasks", on: "ownerId", latest: "title", by: "status" } },
});
find({
  collection: "users",
  // @ts-expect-error only a pick takes by
  rollups: { n: { from: "tasks", on: "ownerId", count: true, by: "due" } },
});
find({
  collection: "users",
  // @ts-expect-error an entry is a measure or a pick, not both
  rollups: { n: { from: "tasks", on: "ownerId", count: true, latest: "title", by: "due" } },
});
find({
  collection: "users",
  // @ts-expect-error an entry is a measure or a pick, not both
  rollups: { n: { from: "tasks", on: "ownerId", sum: "points", earliest: "title", by: "due" } },
});
find({
  collection: "users",
  // @ts-expect-error a measure takes no latest
  rollups: { n: { from: "tasks", on: "ownerId", count: true, latest: "title" } },
});
// @ts-expect-error rows read without rollups have no _rollups
uncountedRow._rollups;
// @ts-expect-error on is the stored key of a relationship to the listed collection
find({ collection: "users", rollups: { n: { from: "tasks", on: "owner", count: true } } });
// @ts-expect-error a collection with no relationship to the listed one has no rollup
find({ collection: "users", rollups: { n: { from: "invoices", on: "ownerId", count: true } } });
// @ts-expect-error sum takes a number field
find({ collection: "users", rollups: { n: { from: "tasks", on: "ownerId", sum: "title" } } });
// @ts-expect-error a rollup's count is true or "all"
find({ collection: "users", rollups: { n: { from: "tasks", on: "ownerId", count: "every" } } });
const owned = { from: "tasks", on: "ownerId", count: true } as const;
// @ts-expect-error a rollup's where takes no relation path
find({ collection: "users", rollups: { n: { ...owned, where: { owner: { name: {} } } } } });
// @ts-expect-error a rollup's where takes the from collection's enum values
find({ collection: "users", rollups: { n: { ...owned, where: { status: { equals: "x" } } } } });
find({
  collection: "users",
  rollups: { n: { ...owned, where: { status: "open", points: null } } },
});
// @ts-expect-error a rollup's bare where value takes the from collection's enum values
find({ collection: "users", rollups: { n: { ...owned, where: { status: "x" } } } });
// @ts-expect-error a rollup is not named as a field of the listed collection
find({ collection: "users", rollups: { name: { from: "tasks", on: "ownerId", count: true } } });
// @ts-expect-error a rollup is not named as a relation of the listed collection
find({ collection: "users", rollups: { reports: { from: "tasks", on: "ownerId", count: true } } });

const byId = findById({ collection: "tasks", id: "id", select: { title: true } });
const one = findOne({ collection: "tasks", where: {}, select: { title: true } });
const deleted = remove({ collection: "tasks", id: "id", select: { title: true } });
const matched = count({ collection: "tasks", where: {} });
const bulkUpdated = updateMany({ collection: "tasks", where: {}, data: { reviewerId: null } });
const bulkRemoved = removeMany({ collection: "tasks", where: {} });
declare const byIdResult: Awaited<typeof byId>;
declare const oneResult: Awaited<typeof one>;
declare const deletedResult: Awaited<typeof deleted>;
declare const countResult: Awaited<typeof matched>;
declare const bulkResult: Awaited<typeof bulkUpdated>;
const maybeId: string | null = byIdResult?.title ?? null;
const maybeOne: string | null = oneResult?.title ?? null;
const deletedTitle: string | null = deletedResult.title;
const numericCount: number = countResult;
const bulkCount: number = bulkResult.count;
void maybeId;
void maybeOne;
void deletedTitle;
void numericCount;
void bulkCount;
void bulkRemoved;
// @ts-expect-error bulk update must include explicit where
updateMany({ collection: "tasks", data: { title: "x" } });
// @ts-expect-error bulk remove must include explicit where
removeMany({ collection: "tasks" });

declare const tasksTable: CollectionTable<"tasks">;
const nativeResult = drizzle
  .select({ status: tasksTable.status })
  .from(tasksTable)
  .where(eq(tasksTable.status, "open"));
type NativeRow = Awaited<typeof nativeResult>[number];
declare const nativeRow: NativeRow;
const nullableNativeStatus: "open" | "done" | null = nativeRow.status;
void nullableNativeStatus;
type _NativeStatusNullable = Expect<Equal<NativeRow["status"], "open" | "done" | null>>;
type NativeInsert = typeof tasksTable.$inferInsert;
const nativePhysicalInsert: NativeInsert = { title: null, ownerId: null };
void nativePhysicalInsert;
// @ts-expect-error native facade does not expose transaction ownership
drizzle.transaction;
// @ts-expect-error native facade does not expose a session
drizzle.session;

const bulkCreated: Promise<{ count: number }> = createMany({
  collection: "tasks",
  data: [{ title: "Bulk", ownerId: "id" }] as const,
});
void bulkCreated;
// @ts-expect-error each row needs its required fields
createMany({ collection: "tasks", data: [{ title: "Missing owner" }] });
// @ts-expect-error bulk create does not accept selection
createMany({ collection: "tasks", data: [], select: { id: true } });

// Picker options: `field` is the stored key of a relationship of the collection.
const pickerOptions: Promise<readonly { value: string; label: string }[]> = relationshipOptions({
  collection: "tasks",
  field: "ownerId",
});
void pickerOptions;
relationshipOptions({ collection: "tasks", field: "reviewerId" });
// @ts-expect-error a scalar field is not a relationship
relationshipOptions({ collection: "tasks", field: "title" });
// @ts-expect-error the relationship's name is not its stored key
relationshipOptions({ collection: "tasks", field: "owner" });
// @ts-expect-error a join has no stored key
relationshipOptions({ collection: "tasks", field: "commentsId" });
// @ts-expect-error another collection's relationship
relationshipOptions({ collection: "users", field: "ownerId" });

// One row per group, typed from `groupBy` and `measures`.
const byOwner: Promise<
  { ownerId: string | null; open: number; points: number | null; mean: number | null }[]
> = aggregate({
  collection: "tasks",
  where: { status: { equals: "open" } },
  groupBy: ["ownerId"],
  measures: { open: { count: true }, points: { sum: "points" }, mean: { average: "points" } },
  sort: [{ open: "desc" }, { ownerId: "asc" }],
  limit: 100,
});
void byOwner;
void (async () => {
  const rows = await aggregate({
    collection: "tasks",
    groupBy: ["status", "due"],
    measures: { first: { min: "due" }, low: { min: "points" }, high: { max: "points" } },
    limit: null,
  });
  const status: "open" | "done" | null = rows[0]!.status;
  const due: Date | null = rows[0]!.due;
  const first: Date | null = rows[0]!.first;
  const low: number | null = rows[0]!.low;
  const high: number | null = rows[0]!.high;
  void [status, due, first, low, high];
  // @ts-expect-error a member no measure or group field names
  void rows[0]!.points;
  // With no group fields the result is exactly one row.
  const [single] = await aggregate({ collection: "tasks", measures: { all: { count: true } } });
  const all: number = single.all;
  void all;
  const [none] = await aggregate({
    collection: "tasks",
    groupBy: [],
    measures: { total: { sum: "points" } },
  });
  const total: number | null = none.total;
  void total;
})();
// @ts-expect-error measures are required
aggregate({ collection: "tasks", groupBy: ["status"] });
// @ts-expect-error a measure takes one operation
aggregate({ collection: "tasks", measures: { x: { count: true, sum: "points" } } });
// @ts-expect-error sum needs a number field
aggregate({ collection: "tasks", measures: { x: { sum: "title" } } });
// @ts-expect-error average needs a number field
aggregate({ collection: "tasks", measures: { x: { average: "due" } } });
// @ts-expect-error min needs a number or date field
aggregate({ collection: "tasks", measures: { x: { min: "title" } } });
// @ts-expect-error max needs a number or date field
aggregate({ collection: "tasks", measures: { x: { max: "status" } } });
// @ts-expect-error count takes no field
aggregate({ collection: "tasks", measures: { x: { count: "points" } } });
// @ts-expect-error only a rollup's count takes "all"
aggregate({ collection: "tasks", measures: { x: { count: "all" } } });
// @ts-expect-error a json field does not group
aggregate({ collection: "orders", groupBy: ["lines"], measures: { x: { count: true } } });
// @ts-expect-error a relation is grouped by its stored key
aggregate({ collection: "tasks", groupBy: ["owner"], measures: { x: { count: true } } });
// @ts-expect-error a measure may not repeat a group field's name
aggregate({ collection: "tasks", groupBy: ["status"], measures: { status: { count: true } } });
// @ts-expect-error sorting needs group fields
aggregate({ collection: "tasks", measures: { x: { count: true } }, sort: [{ x: "asc" }] });
// @ts-expect-error a limit needs group fields
aggregate({ collection: "tasks", measures: { x: { count: true } }, limit: 1 });
aggregate({
  collection: "tasks",
  groupBy: ["status"],
  measures: { x: { count: true } },
  // @ts-expect-error a sort names a group field or a measure
  sort: [{ title: "asc" }],
});
// @ts-expect-error an aggregate has no selection
aggregate({ collection: "tasks", measures: { x: { count: true } }, select: { id: true } });

// A plain array of the field's values, a null included.
const statuses: Promise<("open" | "done" | null)[]> = distinct({
  collection: "tasks",
  field: "status",
  where: { title: { contains: "a" } },
  sort: "desc",
  limit: 10,
});
void statuses;
const ids: Promise<string[]> = distinct({ collection: "tasks", field: "id" });
void ids;
const owners: Promise<(string | null)[]> = distinct({ collection: "tasks", field: "ownerId" });
void owners;
// @ts-expect-error a json field has no distinct values
distinct({ collection: "orders", field: "lines" });
// @ts-expect-error a relation is named by its stored key
distinct({ collection: "tasks", field: "owner" });
// @ts-expect-error another collection's field
distinct({ collection: "users", field: "points" });
// @ts-expect-error sort is a direction on the field itself
distinct({ collection: "tasks", field: "status", sort: [{ status: "asc" }] });

// A template names its collection and measure at fill time, so it casts them, as with `find`.
declare const anyCollection: "tasks" | "users";
void (async () => {
  const [typed] = (await aggregate({
    collection: anyCollection,
    measures: { value: { sum: "x" } } as never,
  })) as unknown as [{ value: number | null }];
  const value: number | null = typed.value;
  void value;
})();

// A multiple enum holds an array of its values, filters with includes, includes_any and exists, and
// neither sorts nor groups.
collection("expenses", {
  title: { type: "text", required: true },
  sharedBy: { type: "enum", values: ["Ana", "Ben", "Chloe"], multiple: true, default: ["Ana"] },
  tags: { type: "enum", values: ["food", "rent"], multiple: true },
});
collection("expenses", {
  // @ts-expect-error a multiple enum's default is an array of its values
  tags: { type: "enum", values: ["food"], multiple: true, default: "food" },
});
// @ts-expect-error a multiple enum is not unique
collection("expenses", { tags: { type: "enum", values: ["food"], multiple: true, unique: true } });
collection(
  "expenses",
  { tags: { type: "enum", values: ["food"], multiple: true } },
  // @ts-expect-error a multiple enum is no title
  { title: "tags" },
);
create({ collection: "expenses", data: { title: "rent", sharedBy: ["Ana", "Ben"], tags: null } });
update({ collection: "expenses", id: "expense-id", data: { tags: ["food"] } });
// A readonly array is a set too.
const pair = ["Ana", "Ben"] as const;
update({ collection: "expenses", id: "expense-id", data: { sharedBy: pair } });
// @ts-expect-error a set is an array, not one value
create({ collection: "expenses", data: { title: "rent", sharedBy: "Ana" } });
// @ts-expect-error each member is a listed value
update({ collection: "expenses", id: "expense-id", data: { sharedBy: ["Eve"] } });
void (async () => {
  const [row] = await find({
    collection: "expenses",
    where: {
      sharedBy: { includes: "Ana" },
      tags: { includes_any: ["food", "rent"], exists: true },
      and: [{ sharedBy: { includes: "Ben" } }],
    },
    sort: [{ title: "asc" }],
  });
  const shared: readonly ("Ana" | "Ben" | "Chloe")[] | null = row!.sharedBy;
  void shared;
})();
// @ts-expect-error equals compares one value, and a multiple enum holds several
find({ collection: "expenses", where: { sharedBy: { equals: "Ana" } } });
// @ts-expect-error a bare value is equals
find({ collection: "expenses", where: { sharedBy: "Ana" } });
// @ts-expect-error in compares one value
count({ collection: "expenses", where: { tags: { in: ["food"] } } });
// @ts-expect-error includes takes a listed value
find({ collection: "expenses", where: { sharedBy: { includes: "Eve" } } });
// @ts-expect-error a multiple enum does not sort
find({ collection: "expenses", sort: [{ sharedBy: "asc" }] });
// @ts-expect-error a multiple enum does not group
aggregate({ collection: "expenses", groupBy: ["tags"], measures: { n: { count: true } } });
// @ts-expect-error a multiple enum has no distinct values
distinct({ collection: "expenses", field: "sharedBy" });
// A rollup's pick of a set is its array.
void (async () => {
  const [user] = await find({
    collection: "users",
    rollups: { last: { from: "expenses", on: "payerId", latest: "sharedBy", by: "amount" } },
  });
  const last: readonly ("Ana" | "Ben" | "Chloe")[] | null = user!._rollups.last;
  void last;
})();
