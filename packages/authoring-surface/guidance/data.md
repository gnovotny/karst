# data — collections and durable operations

The schema and `karst/db` operations server functions use. Topic `server-operations` has server functions, actions and
HTTP route handlers.

## collection schema and durable operations

A `collection(name, fields)` call declares an inert schema value; the literal name identifies the collection across files.
Fields are optional unless `required: true`. A `default` fills an omitted create value, and adding a field with a `default`
fills every existing record with it. An optional third argument
`{ title: "<field>" }` names a text, number, boolean, date or enum field that labels a record: reads with `labels: true`
return it as `_label`, and other collections' relationships to this one as `_labels`, which `DataTable`, `RecordCards` and
`DetailList` show and link. An enum's optional `colors` maps values to palette hues (`blue`, `green`, `amber`, `purple`,
`teal`, `orange`, `pink`, `red`, `gray`), as in `status: { type: "enum", values: ["open", "done"], colors: { done: "green" } }`;
a value without one takes the next unused hue. A number's optional `decimals` (0 to 10) is the digits shown after the
decimal point: a bakery price, `price: { type: "number", decimals: 2 }`, shows 5.2 as 5.20, and its form input steps by
0.01. Titles, colors and decimals are display metadata and need no migration. Catalog templates fill enum colors and
number decimals; hand-written components show them only when given (`colors`, `color`, `optionColors`, `decimals`). A
date with `stampWhen` is set by collection writes, so write no code or form input that sets it. `createdAt: { type: "date",
stampWhen: "create" }` holds when the record was created, or the date its create gives, as an import of older records does;
an update's value for it is dropped. `resolvedAt: { type: "date", stampWhen: { status: "Resolved" } }` names one enum,
boolean or text field and a value: while `status` is `"Resolved"` it holds when `status` got there, else it is empty. Adding
either rule leaves existing records empty, and `data_update` refuses a `"create"` date. To date existing records, add the
field without `stampWhen`, fill each record with `data_update`, then add the rule: the records keep their dates. A `where`
on a date also takes `{ days: { from?, to? } }`, whole UTC days from today, or `{ months: { from?, to? } }`, whole UTC
calendar months from this one, both ends inclusive, an omitted end open: `{ resolvedAt: { days: { from: -6 } } }` is the
last seven days, today included; `{ spentOn: { months: { from: 0, to: 0 } } }` is this month. A record with no date
matches no window.

When a record can hold several choices from one fixed list, declare one field with `type: "enum"` and `multiple: true`.
It stores the selected choices as an array in the order declared in `values`. `required: true` requires at least one
choice. Forms show one checkbox per choice for up to six choices and a searchable picker beyond six. Lists show each
selected value as a badge in its color. In `where`, `{ includes: value }` matches records holding that value and
`{ includes_any: [values] }` records holding any of them. You cannot sort or group by this field or use it as the
record title. Check: each multi-select list has one `enum` field with `multiple: true` and all its choices in `values`.

A `collection()` under a `@template-instance` comment was created by the catalog: an edit here saves, and later catalog updates
keep it unless they change the same code. Pass `where` and `data` uncast, so the type check names a wrong field against the
collection's declaration. Operations use the collection name:

```tsx
// file: src/server/task.ts
import {collection} from "karst/db";

export const Task = collection("task", {
  title: {type: "text", required: true},
  done: {type: "boolean", required: true, default: false},
  createdAt: {type: "date", stampWhen: "create"},
}, {title: "title"});
// file: src/operations.tsx
import {GET} from "@solidjs/web/server-functions";
import {create, find, findById, remove, update} from "karst/db";

export const listTasks = GET(async (): Promise<readonly { id: string; title: string | null; done: boolean | null }[]> => {
  "use server";
  return find({
    collection: "task", select: {id: true, title: true, done: true},
    sort: [{createdAt: "asc"}], limit: null
  });
});

export const getTask = GET(async (id: string) => {
  "use server";
  return findById({collection: "task", id, select: {id: true, title: true, done: true}});
});

export async function addTask(title: string): Promise<boolean> {
  "use server";
  const trimmed = title.trim();
  if (trimmed.length === 0) return false;
  await create({collection: "task", data: {title: trimmed}});
  return true;
}

export async function completeTask(id: string): Promise<boolean> {
  "use server";
  await update({collection: "task", id, data: {done: true}});
  return true;
}

export async function removeTask(id: string): Promise<boolean> {
  "use server";
  await remove({collection: "task", id});
  return true;
}
```

Row and form types follow the schema, and the gate type-checks them:

- Every field reads as its type or `null`, required fields included (raw SQL can leave them empty): `title: string | null`.
  Declare row types that way and render a fallback for `null`.
- A date field is a `Date`, never a string: format it for display, and convert an input's string to a `Date` before
  `create` or `update` (conversions below).
- An enum field is the union of its values, such as `"camera" | "lens"`. A form value is a `string`: narrow it with a
  type-guard function over the same values, such as `isCategory(value): value is Category` below, before an operation
  takes it. The guard's narrowing survives `const data = {name, category}`; an inline `===` chain's narrowing widens
  back to `string` there and the operation refuses (TS2322).

```ts
import {create} from "karst/db";

const CATEGORIES = ["camera", "lens", "audio", "lighting"] as const;
type Category = (typeof CATEGORIES)[number];
const isCategory = (value: string): value is Category => (CATEGORIES as readonly string[]).includes(value);

export async function addEquipment(name: string, category: string): Promise<boolean> {
  "use server";
  if (!isCategory(category)) return false;
  const data = {name, category};
  await create({collection: "equipment", data});
  return true;
}
```

Done when every row type, date and enum value you write matches these three rules.

Select only the fields the client needs. Omitted `select` returns stored fields, including relationship IDs, with no
automatic relationship loading. `find` returns at most 100 rows by default, starting at offset 0. Pass
`limit: n` for another cap, `limit: null` to read every match, and `offset` to page. Sorting appends `id` as a
tie-breaker. Record IDs are random, so `id`
order is not creation order: to list records in the order added, sort by a `stampWhen: "create"` date, as `listTasks`
does.

`findById` and `findOne` return a row or `null`; missing single updates and removals refuse `KST_WRITE_TARGET_STALE`. `updateMany` and
`removeMany` require `where` and return `{ count }`; use `where: {}` deliberately for all rows. On updates, omission preserves
a field and `null` clears an optional field. `count`, `aggregate` and `distinct` compute in the database without reading rows
into the server function. For a confirmed import, call `createMany({ collection: "task", data: rows })` once: it returns
`{ count }`, not IDs, and checks every row before writing; KST_BULK_CREATE_ROWS_INVALID's repair lists all invalid rows, each with its zero-based
`index`. Parse and preview CSV in the client before confirmation.

A date descriptor default is an epoch-millisecond number.

A `Date` stores an instant, while `<input type="date">` supplies a calendar date. Choose the same conversion for saving,
displaying and editing. For a date-only field represented by UTC midnight, pair these conversions; an empty input clears
the optional field:

```js
const dueDate = value ? new Date(`${value}T00:00:00.000Z`) : null;
const inputValue = dueDate ? dueDate.toISOString().slice(0, 10) : "";
```

Display `inputValue` for the same calendar date. Do not construct local midnight and then populate the edit input with a
UTC ISO slice: in some timezones that changes the day. Grouping or matching records by day follows the same rule: a
date-only value by its UTC date (`toISOString().slice(0, 10)`), an instant such as an appointment time by its local date
(`getFullYear()`, `getMonth()`, `getDate()`), with each day of a week grid keyed the same way. For appointments in a
displayed week, compute the week's first and last day in the page, in the person's time zone, and pass both days to the
query. A `datetime-local` input instead represents local wall time; construct its `Date` from local components and
format the edit value with local getters, rather than a UTC ISO slice.

To store a time of day as text, write it with a `TextFieldInput` of `type="time"`, which gives values such as
`"09:30"`, and read it with one shared parser wherever a check, list or grid uses that time.

Collection operations are the way to reach data: `karst create` writes a SQLite project
(`data.database.kind: "sqlite"`), which takes no SQL. There, importing `drizzle`, `karst/db/schema` or
`drizzle-orm` refuses KST_SQL_ON_SQLITE_PROJECT, and `drizzle` read through `import * as db` refuses KST_DRIZZLE_ON_SQLITE_AT_RUNTIME.

On Postgres, for queries collection operations do not express, import `drizzle` from `karst/db`, actual tables from
`karst/db/schema`, and operators such as `eq`, `count` and `sql` directly from `drizzle-orm`. The interpreted server has no
tagged templates (KST_EXECUTION_PROFILE_UNSUPPORTED), so a module that writes `` sql`...` `` takes `"use esm"`. Native queries use the
same request authority and transaction. Accounted builder writes retain logical validation; raw SQL retains physical and
authorization checks but bypasses required-field and enum validation. No connection is exposed, and
`drizzle.transaction` refuses KST_DRIZZLE_TRANSACTION_UNAVAILABLE: group writes with
`transaction`.

Include schema and dependent server and UI changes in the same project edit. A valid managed-action invocation is accepted
durably before execution; its awaited database writes commit with its successful result, and a later failure rolls them back.
Submitting again after a terminal outcome creates a new request, even with identical arguments.

## explicit relationships and aggregates

A stored `owner` relationship writes `ownerId`. Select `owner` only when the result needs its fields. The reverse
`tasks` join stores no column. Each nested list has its own filter, sorting and limit. Like `find`, a nested list
returns at most 100 rows unless it sets `limit`; `limit: null` returns all:

```tsx
// file: src/server/users.ts
import {collection} from "karst/db";

export const Users = collection("users", {
  name: {type: "text", required: true},
  tasks: {type: "join", collection: "tasks", on: "owner"},
});
export const Tasks = collection("tasks", {
  title: {type: "text", required: true},
  status: {type: "enum", values: ["open", "done"], default: "open"},
  owner: {type: "relationship", collection: "users"},
});
// file: src/team-operations.tsx
import {GET} from "@solidjs/web/server-functions";
import {aggregate, create, find, update, remove} from "karst/db";

export async function addOwnedTask(title: string, ownerId: string) {
  "use server";
  return create({collection: "tasks", data: {title, ownerId}, select: {id: true}});
}

export async function finishOwnedTask(id: string) {
  "use server";
  return update({collection: "tasks", id, data: {status: "done"}, select: {id: true}});
}

export async function removeOwnedTask(id: string) {
  "use server";
  return remove({collection: "tasks", id, select: {id: true}});
}

export const listUsersWithOpenTasks = GET(async () => {
  "use server";
  return find({
    collection: "users", select: {
      id: true,
      name: true,
      tasks: {
        where: {status: {equals: "open"}},
        sort: [{title: "asc"}], limit: 5, select: {id: true, title: true}
      },
    }
  });
});

export const taskCountsByOwner = GET(async () => {
  "use server";
  return aggregate({collection: "tasks", groupBy: ["ownerId"], measures: {count: {count: true}}});
});

// file: src/team-data.tsx
import {action, query} from "@solidjs/router";
import {withLiveRefresh} from "karst/reactive-data";
import {
  addOwnedTask, finishOwnedTask, removeOwnedTask,
  listUsersWithOpenTasks, taskCountsByOwner
} from "./team-operations";

export const addOwned = action(addOwnedTask);
export const finishOwned = action(finishOwnedTask);
export const removeOwned = action(removeOwnedTask);
export const teamUsers = withLiveRefresh(query(listUsersWithOpenTasks, "team-users"));
export const teamCounts = withLiveRefresh(query(taskCountsByOwner, "team-counts"));
```

The nested filter selects each user's returned tasks; it does not exclude users with no matching task. To restrict the
users too, add a root `where: { tasks: { some: { status: { equals: "open" } } } }`. Missing optional to-one selections
return `null`; empty to-many selections return `[]`.

`aggregate` is one statement, and returns one row per `groupBy` group: the group fields, then each named measure. A
measure is `{ count: true }`, `{ sum: field }` or `{ average: field }` on a number field, or `{ min: field }` or
`{ max: field }` on a number or date field. `where` takes what `find`'s does. `sort` names a group field or a measure,
and `limit` works as in `find`, so at most 100 groups return by default. With no `groupBy` it returns exactly one row
and refuses `sort` and `limit`:
`const [{ total }] = await aggregate({ collection: "tasks", measures: { total: { sum: "points" } } })`. Measures skip
nulls. Over no records `count` is 0 and every other measure is `null`, so a total shown as a number needs `total ?? 0`.

`distinct({ collection, field, where, sort, limit })` returns a plain array of `field`'s values, a null counted once,
ordered by the value: `sort` is `"asc"` (the default) or `"desc"`, and `limit` works as in `find`. `groupBy` and `field`
take stored fields other than `json` and `blob`, so a relationship is named by its stored key, such as `ownerId`.

`relationshipOptions({ collection, field })` returns the options of a picker for a stored relationship: `field` is its
stored key, such as `ownerId` on `tasks`. It reads the target collection and returns `{ value, label }[]`, each value a
target id and each label its title (its id when the target declares none), sorted by title. It reads at most 501 targets
and refuses KST_RELATIONSHIP_OPTIONS_TOO_MANY above 500; a field that is not a stored to-one relationship of `collection` refuses KST_COLLECTION_OPERATION_INVALID. Its
static reads are the one target when `collection` and `field` are literals, and the target of every stored relationship
of `collection` when only `collection` is:

```tsx
// file: src/team-options.tsx
import {relationshipOptions} from "karst/db";

export async function ownerOptions() {
  "use server";
  return relationshipOptions({collection: "tasks", field: "ownerId"});
}
```

## counters and guarded updates

Store a counter only when no query can derive it. Places left is the capacity minus a `count` of confirmed sign-ups, so
it needs no field and cannot drift.

A rule on a collection's writes, such as no overlapping bookings or stock taken by a job, holds only when every write
runs it. Put the rule and the writes it governs in one server function, and route every form through it, including
scaffolded forms and a link collection's pages. Check: each `create`, `update` and `delete` of that collection in the
source is inside that function.

A counter that reads and then writes loses updates: two requests read `stock: 5` and both write 4.
`{ $inc: n }` on a number field of `update` or `updateMany` adds `n` in the write statement, so both count; a null
counts as 0. `update`'s optional `where` takes what `find`'s does and tests the row named by `id` in the same statement.
A second request waits for the first to commit, then tests `where`
against the committed row:

```tsx
// file: src/server/orders.ts
import {collection} from "karst/db";

export const Orders = collection("orders", {
  status: {type: "enum", values: ["pending", "paid"], default: "pending"},
  stock: {type: "number", default: 0},
});
// file: src/order-operations.tsx
import {update} from "karst/db";

export async function sellOne(id: string) {
  "use server";
  return update({
    collection: "orders", id,
    where: {stock: {greater_than: 0}}, data: {stock: {$inc: -1}}
  });
}

export async function markPaid(id: string) {
  "use server";
  return update({
    collection: "orders", id,
    where: {status: {equals: "pending"}}, data: {status: "paid"}
  });
}
```

When no row matches, because the row is gone or no longer matches `where`, `update` refuses `KST_WRITE_TARGET_STALE`
with repair `refresh-row-and-retry`. Caught, earlier writes of the invocation are kept; uncaught, the invocation rolls
back.

`where` settles a race on the written row only. A relation filter such as
`where: { owner: { active: { equals: true } } }` reads the statement's snapshot and does not hold the related row, so
the owner can change at the same moment.

`updateMany` reads matching ids first and then writes each row, testing `where` only at that read. Two
`updateMany` calls with `where: { stock: { greater_than: 0 } }` and `{ $inc: -1 }` can both read a stock of 1 and leave
-1. `update` with `id` and that `where` holds the floor.

A SQLite or PGlite database runs one transaction at a time, so it cannot show these races: while a request holds a
transaction, this host serves no other database request, reads included. On managed Postgres a row lock lasts until the
handler commits, so a slow await after a write holds up other writers of that row. Handlers that update the same
counters in opposite orders can deadlock: PostgreSQL aborts one (SQLSTATE `40P01`), which surfaces as the system fault
`KST_DATABASE_EXECUTION_FAILED` and rolls that invocation back.

## grouped writes

`transaction` from `karst/db` saves its callback's writes together:

```tsx
// file: src/server/accounts.ts
import {collection} from "karst/db";

export const Accounts = collection("accounts", {balance: {type: "number", default: 0}});
export const Transfers = collection("transfers", {
  fromId: {type: "text"},
  toId: {type: "text"},
  amount: {type: "number"},
});
// file: src/account-operations.tsx
import {create, transaction, update} from "karst/db";

export async function transfer(fromId: string, toId: string, amount: number) {
  "use server";
  return transaction(async () => {
    await update({collection: "accounts", id: fromId, data: {balance: {$inc: -amount}}});
    await update({collection: "accounts", id: toId, data: {balance: {$inc: amount}}});
    return create({collection: "transfers", data: {fromId, toId, amount}});
  });
}
```

A callback that returns keeps its writes, and `transaction` resolves to its value. One that throws saves none of them, and
`transaction` rejects with the throw. A failed operation the callback catches undoes only that operation. A nested `transaction`
rolls back alone.

In a single-transaction server function or HTTP handler the group is part of the request's transaction, so a later throw still
discards it. In a `"use autocommit"` function the group commits when the callback returns, and it is the one transaction held open
meanwhile: a SQLite or PGlite database then serves no other request, so call `fetch` before or after the group. Await every database
call in the callback, and `transaction` itself.

## starting data

The data tools act on the saved collections, so save the schema first. For `customers` and `orders`, where an order's
`customer` relationship targets `customers`:

```
data_schema {collection: "orders"}
  -> fields include {key: "customerId", type: "relationship", target: "customers", relation: "customer"}
data_count {collection: "customers"}
  -> count 0
data_create {collection: "customers", data: [{name: "Priya Natarajan"}, {name: "Elliot Moss"}]}
  -> ids ["<priya>", "<elliot>"]
data_create {collection: "orders", data: [{customerId: "<priya>", description: "Stoneware dinner set",
  status: "open", createdAt: "2026-11-04"}]}
  -> ids ["<order>"]
```

Values in `data`, for `data_create` and `data_update`:

- Text, enum, number and boolean as they are.
- A relationship: the referenced row's id under its stored key (`customerId`).
- `json`: any JSON value; a top-level `null` only on an optional field.
- `date`: `YYYY-MM-DD` is UTC midnight; a date-time needs `Z` or an offset (`2026-11-04T09:30:00+02:00`). A day that
  does not exist, or a time with no zone, refuses.
- The database assigns `id`. Blob fields take only uploads, so leave them out.

Undo and restore never remove added rows, and never bring back a value `data_update` overwrote or a row `data_remove`
deleted.

A `data_update` that only fills empty (null) values runs without asking, and so, in a chat, does a `data_update` or
`data_remove` whose every selected row this chat created with `data_create` since Karst last started; read its result
as the tool's description says. A row the app or `app_act` created is not this chat's; a row this chat created stays
its own after the app changes it. Any other `data_update` or `data_remove` changes
nothing until the person confirms. In a chat the call shows the rows on its card and waits for the answer:
`completed`, `declined` (nothing changed; `reply` holds a message they typed instead), `stale`, `not-eligible`, or `unknown` (the confirmation's reply was lost: read the rows with `data_find`; the person confirms
again on the card to finish it, and every other data change refuses until then); continue from it. Where no one can
answer in chat, it answers `confirmation-required`: stop, say what waits (`karst confirm <operationId>`), and on a later
turn check with `data_find`. One request waits at a time: while a call waits, another `data_remove`, `cleanup_database`
or overwriting `data_update` request refuses (a change that runs at once still runs); an unanswered `confirmation-required`
is replaced by the next request, and its `operationId` then refuses. Rows that changed before the confirmation make it `stale`, and
nothing is written. A delete that other rows reference is `not-eligible` and removes nothing; remove the referencing
rows first.

## shape changes

A save that changes `collection()` declarations changes the project database when it activates, in one transaction.
Undo, redo and `restore_revision` are such saves: the database moves forward to the restored declarations, and rows
written since are kept.

Removing a field keeps its column and values; removing a collection keeps its table and rows. Declaring the same name
again with the same type gets them back, so undoing a removal restores the values. Rows created while a field was
removed hold `null` in it. A retained reference field still prevents deleting the rows it names (KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE). Retained
storage stays until the person confirms a cleanup (`karst db cleanup`, or a `cleanup_database` request), which drops one
collection's retained columns or one retained collection; a name declared after its cleanup starts empty.

`data.database.removedData` in `karst.config.json` is `"retain"` by default and is read at startup. With `"delete"`,
removing a field that holds values or a collection that holds rows asks the person (a `removed-data` misfit), and the
storage is dropped once the previous version stops serving. Empty removed storage is dropped without a question.

A new field that sorts existing records, such as a category or a status, needs each record's own value. Add it without a
`default`, fill each record with `data_update` with the value the record or the user's request implies (filling an empty
value runs at once; ask the user when neither implies one), then add the `default` for new records. Check: the page the
field feeds, such as a report by category, shows each record under that value.

Changing a field's type or reference target refuses KST_FIELD_TYPE_CHANGE_UNSUPPORTED. A field under a new name can hold the new type: add it
optional, then copy each record's value into it with `data_update` (step 2 below); the old column stays retained.

Before accepting a change, admission reads the project database and lists the rows the new declarations reject as
misfits, each with its options:

| kind | rows | options |
|---|---|---|
| `enum` | hold a removed choice | map it to a listed choice · remove it (`multiple: true` only) · delete those rows |
| `not-null` | hold `null` in a field that becomes required without a `default`; every row for a new field | set a value (not for blob or reference fields) · delete those rows |
| `unique` | share a value of a field that becomes `unique` | keep the lowest-id row of each value and delete the rest |
| `retained-collision` | hold values in a retained column of another type under a declared field's name | drop the retained column; the field starts empty |
| `removed-data` | hold values of removed storage under `removedData: "delete"` | delete the removed storage |

A required field with a `default` fills its `null`s from the default without a misfit. A change with misfits is
`confirmation-required` even when `admission.confirmations` is off, and only the person answers it: in Studio (the change
card, Undo and Redo, History), with `karst confirm <operationId>
--choices`, or with `karst restore --confirm-choices`. A delete option that references would block is left out, and
`blockedBy` names those references. The chosen option applies at activation to every row that matches then.

`set-value` gives every row the same value. To give each row its own value in a field that becomes required, such as a
number `potLitres` replacing the text `potSize`:

1. Edit the change so `potLitres` has no `required: true` and `potSize` is still declared (put it back if the
   change removed it). That save asks nothing.
2. Load group `data` with `load_tools`. Once the save is live, `data_find` lists every row with its id; rows without
   a value show `potLitres: null` (if none shows `potLitres` yet, call it again). Call `data_update` once per row: `where: {id: {equals: "<the row's id>"}}`, `data: {potLitres: 2}`. Filling an
   empty value runs at once. Rows that take the same value can share a call: `where: {potSize: {equals: "2 L"}}`
   or `{id: {in: [...]}}` (at most 50 rows).
3. Save `potLitres` with `required: true` and remove `potSize`. Check: this save returns `saved`, with no misfit (with
   `data.database.removedData: "delete"` it first asks to delete `potSize`'s values).

A `confirmation-required` result with such a misfit lists these steps as KST_REQUIRED_FIELD_ROW_VALUES.

A removed field and an added field of the same type are unrelated unless the save renames one to the other: the old one
stays retained and the new one starts empty. Rename questions cover only names the previous version declared; retained
storage moves only through a declared rename. A collection name that changes only in letter case is always a rename.
Undo, redo and restore repeat or reverse the renames of the revisions they cross, so values follow the names. When a
name was reused in between, the restore drops that rename with warning KST_RENAME_ANSWERS_INVALID `composed-rename-dropped`, and `keptAs`
names where the values stay retained. A save from an editor, or through the invocation engine, cannot answer rename
questions and refuses KST_RENAME_ANSWERS_INVALID `unanswered-rename-questions`.
