# server-operations — server functions, actions and HTTP route handlers

Persist application data through server functions that await database writes. Declare collections with `collection` in a
module under `src/server/`, call named operations from `karst/db` in server functions, and connect the UI through Router
actions and queries.

## minimal durable setting

For one durable setting, a `unique` key keeps a single site-title row: the first save creates it, later saves update it.

Validate input in the UI for clear feedback, and on the server too. A server function's `throw new Error("…")` rejects
the page's call with that text as `error.message` and `error.code` `KST_UNCAUGHT_THROW`. Another uncoded exception, or a
thrown value other than an `Error`, answers system `KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN` with phase
`handler`, or `KST_INTERPRETED_FORM_UNSUPPORTED` for an interpreted module's runtime error such as a `TypeError`; the
page never receives its message. Call `read_server_failures` for the text, or read `.karst/logs/activity.log` from a
terminal, then fix the source. Return an expected refusal, such as a double booking, as a typed result value rather than
a throw.

```tsx
// file: src/server/site-title.ts
import {collection} from "karst/db";

export const SiteTitle = collection("site_title", {
  key: {type: "text", required: true, unique: true},
  value: {type: "text", required: true},
});
// file: src/operations.tsx
import {GET} from "@solidjs/web/server-functions";
import {create, findOne, update} from "karst/db";

export const loadSiteTitle = GET(async (): Promise<string> => {
  "use server";
  const row = await findOne({
    collection: "site_title", where: {key: {equals: "title"}},
    select: {value: true}
  });
  return row?.value ?? "Welcome";
});

export async function saveSiteTitle(value: string): Promise<boolean> {
  "use server";
  const title = value.trim();
  if (title.length === 0) return false;
  const row = await findOne({
    collection: "site_title", where: {key: {equals: "title"}},
    select: {id: true}
  });
  if (row) await update({collection: "site_title", id: row.id, data: {value: title}});
  else await create({collection: "site_title", data: {key: "title", value: title}});
  return true;
}

// file: src/routes/index.tsx
import {createMemo, createOptimistic, createSignal, Errored, Loading} from "solid-js";
import {action, query, useAction} from "@solidjs/router";
import {loadSiteTitle, saveSiteTitle} from "../operations";

const siteTitle = query(loadSiteTitle, "site-title");
export const saveTitle = action(saveSiteTitle);

export default function SiteTitleEditor() {
  const loadedTitle = createMemo(() => siteTitle());
  const runSave = useAction(saveTitle);
  const [draft, setDraft] = createSignal<string | undefined>(undefined);
  const [saving, setSaving] = createOptimistic(false);
  const [message, setMessage] = createSignal("");

  async function save() {
    if (saving()) return;
    const title = (draft() ?? loadedTitle()).trim();
    if (title.length === 0) {
      setMessage("Enter a site title.");
      return;
    }
    setSaving(true);
    try {
      const saved = await runSave(title);
      setMessage(saved ? "Saved." : "Enter a site title.");
    } catch {
      setMessage("Save failed.");
    }
  }

  return (
    <section>
      <Errored fallback={<p role="alert">Site title could not be loaded.</p>}>
        <Loading fallback={<p>Loading site title…</p>}>
          <label>
            Site title
            <input
              value={draft() ?? loadedTitle()}
              disabled={saving()}
              onInput={event => setDraft(event.currentTarget.value)}
            />
          </label>
          <button disabled={saving()} onClick={save}>
            {saving() ? "Saving…" : "Save"}
          </button>
        </Loading>
      </Errored>
      <p role="status">{saving() ? "" : message()}</p>
    </section>
  );
}
```

## server functions

Put `"use server"` first in the function body; it may mark a named function or an anonymous arrow or function expression. A
first-statement module directive instead registers each evaluated exported callable. Export each server function from
the top level, as a named function or, for a read another module queries, in the `GET(...)` form of section `actions,
queries and visible state`, and import it into the UI. Imports, mutable module state and local
helpers keep normal shared module semantics. An unexported top-level declaration that reads `karst/catalog`, such as a
`v.object(...)` schema, is left out of the server copy when no server code reads it; otherwise publication refuses KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE.

A module holding `import "server-only"`, such as `src/server/db.ts`, is never published to the browser. Read its exports
only inside `"use server"` functions or HTTP handlers; an import read anywhere else, or any `import()` of it, refuses
KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE. Only the marker keeps a module off the browser: an unmarked module that only `"use server"` bodies import is
still published.

Give a decorated module export an explicit function type on the exported binding: Karst derives the wrapper's transport contract
from it. Other parameter and result annotations change nothing about transport, authority or execution.

By default the server interprets project modules. Interpreted server code sees exactly these globals: `AbortController`,
`AggregateError`, `Array`, `ArrayBuffer`, `BigInt`, `Blob`, `Boolean`, `DOMException`, `DataView`, `Date` (which reads
the clock), `Error`, `EvalError`, `File`, `FormData`, `Headers`, `Infinity`, `Intl`, `JSON`, `Map`, `Math`, `NaN`,
`Number`, `Object`, `Promise`, `RangeError`, `ReadableStream`, `ReferenceError`, `Reflect`, `RegExp`, `Request`,
`Response`, `Set`, `String`, `Symbol`, `SyntaxError`, `TextDecoder`, `TextEncoder`, `TypeError`, `URIError`, `URL`,
`URLSearchParams`, every typed array (`Uint8Array`, `Float64Array`, ...), `WeakMap`, `WeakRef`, `WeakSet`, `atob`,
`btoa`, `console`, `crypto`, `decodeURI`, `decodeURIComponent`, `encodeURI`, `encodeURIComponent`, `fetch`,
`globalThis`, `isFinite`, `isNaN`, `parseFloat`, `parseInt`, `process.env`, `structuredClone` and `undefined`. Any other
global, such as `setTimeout`, `queueMicrotask`, `Proxy` or `performance`, refuses at publication (KST_EXECUTION_PROFILE_UNSUPPORTED
`unknown-global`, or KST_AMBIENT_AUTHORITY_FORBIDDEN for a call). Write typed-array elements with `set` (`bytes.set([1], 0)`): an element
assignment (`bytes[0] = 1`) refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`. A tagged template, such as
Drizzle's `` sql`...` ``, refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`. Module-level `"use esm"` in
the directive prologue runs that module as an ES module on both hosts, with the full Web and ECMAScript global scope;
`"use interpreter"` forces interpretation. Interpreted code that reads a non-function `const` exported by a `"use esm"`
module refuses KST_EXECUTION_PROFILE_UNSUPPORTED. A project module that a `"use esm"` module imports on the server must be `"use esm"` too, or
publication refuses KST_EXECUTION_PROFILE_UNSUPPORTED `ownership-overlap` naming it and its importers. Imports of Node builtins refuse KST_NODE_BUILTIN_IMPORT
unless a human enables `execution.nodeBuiltinImports` on a native project; use `karst/db`, `karst/storage`, `karst/auth`,
packages the root `package.json` declares or Web APIs.

<!-- profile:begin InlineServerCallableDecl -->
**`InlineServerCallableDecl` — authored members** (a spelling absent from this list is not a member):

- `"use server"` — the function- or module-scoped directive
<!-- profile:end InlineServerCallableDecl -->

## actions, queries and visible state

A Router query wraps one admitted read-only server function, with a static, non-empty key. Two pages that read one
function either import one exported query declaration, or each declare their own with a distinct key, as
`query(listTasks, "tasks")` and `query(listTasks, "admin-tasks")`; a second declaration with the same function and key
refuses KST_ROUTER_QUERY_KEY_INVALID `duplicate-query`. A query reads with an HTTP GET, which Solid's own server accepts only after the function's module declared it, so a
source exported from another module is declared there as `export const f = GET(async () => { "use server"; ... })`,
with `GET` from `@solidjs/web/server-functions`, in a module without a module-level `"use server"`. A source declared in
the query's own module needs no `GET`. KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION names a source declared without it. Read
server data in a page through a query: a server function awaited in a component body into a signal gets no
`<Loading>` state, no refresh after an action and no live refresh. Export a query wrapper only when another module
imports it. An action wraps a server mutation declared without `GET`, since a `GET` function is called with a GET
request; KST_UNSUPPORTED_SOURCE_FORM names an action over one. Call `useAction` inside a Router-owned component, bind its result to a
`const` and call that result directly in the component; KST_ACTION_TRANSFER_UNSUPPORTED names the other transfers it admits. This entry uses
the schema and operations of topic `data`, section `collection schema and durable operations`:

Keep `keyed={row => row.id}` with `row()` in the task list: the key selector makes the child row an accessor. A `<For>`
with no `keyed` passes the row value, read as `row.title`.

A query call returns a Promise: read it in the component as `const rows = createMemo(() => tasks())` and use `rows()`
in JSX inside `<Errored>`/`<Loading>`; `const rows = tasks()` holds the Promise itself.

```tsx
// file: src/routes/index.tsx
import {createMemo, createOptimistic, createSignal, Errored, For, Loading, Show} from "solid-js";
import {action, query, useAction} from "@solidjs/router";
import {withLiveRefresh} from "karst/reactive-data";
import {addTask, completeTask, listTasks, removeTask} from "../operations";

const tasks = withLiveRefresh(query(listTasks, "tasks"));
export const add = action(addTask);
export const complete = action(completeTask);
export const remove = action(removeTask);

export default function Tasks() {
  const rows = createMemo(() => tasks());
  const remaining = createMemo(() => rows().filter(row => !row.done).length);
  const runAdd = useAction(add);
  const finish = useAction(complete);
  const discard = useAction(remove);
  const [title, setTitle] = createSignal("");
  const [saving, setSaving] = createOptimistic(false);
  const [message, setMessage] = createSignal("");

  async function save() {
    if (saving()) return;
    const next = title().trim();
    if (next.length === 0) {
      setMessage("Enter a task title.");
      return;
    }
    setSaving(true);
    try {
      const saved = await runAdd(next);
      if (saved) setTitle("");
      setMessage(saved ? "Saved." : "Enter a task title.");
    } catch {
      setMessage("Save failed.");
    }
  }

  async function finishRow(id: string) {
    if (saving()) return;
    setSaving(true);
    try {
      await finish(id);
      setMessage("Completed.");
    } catch {
      setMessage("Change failed.");
    }
  }

  async function discardRow(id: string) {
    if (saving()) return;
    setSaving(true);
    try {
      await discard(id);
      setMessage("Removed.");
    } catch {
      setMessage("Change failed.");
    }
  }

  return (
    <section>
      <label>
        Task title
        <input value={title()} disabled={saving()}
               onInput={event => setTitle(event.currentTarget.value)}/>
      </label>
      <button disabled={saving()} onClick={save}>
        {saving() ? "Saving…" : "Add task"}
      </button>
      <p role="status">{saving() ? "" : message()}</p>
      <Errored fallback={<p role="alert">Tasks could not be loaded.</p>}>
        <Loading fallback={<p>Loading tasks…</p>}>
          <p>{remaining()} left to do</p>
          <Show when={rows().length === 0}><p>No tasks yet.</p></Show>
          <ul>
            <For each={rows()} keyed={row => row.id}>
              {row => <li>
                <a href={`/tasks/${row().id}`}>{row().title}</a>{row().done ? " (done)" : ""}
                <button disabled={saving() || row().done === true}
                        onClick={() => finishRow(row().id)}>Complete</button>
                <button disabled={saving()} onClick={() => discardRow(row().id)}>Remove</button>
              </li>}
            </For>
          </ul>
        </Loading>
      </Errored>
    </section>
  );
}
```

In a `createRouter` table, `Tasks` and `TaskPage` are rows instead: `{path: "/tasks/:id", component: TaskPage, info:
{record: "task"}}`.

The query returns a promise; Solid 2's `createMemo(() => tasks())` supplies the reactive accessor read through `rows()`.
`rows()` returns the settled array, never `undefined`; read it without optional chaining or a default value. A pending
read suspends to the nearest `Loading` boundary and a failed read reaches the nearest `Errored` boundary, so place every
read of `rows()` and of anything derived from it inside them. That includes counts such as `remaining()`, totals and
empty-state checks, not only the list. A derived memo may be created anywhere in the component; only its reads need the
boundary. Keep controls that do not read the query, such as the form, outside so they stay visible during a failed or
pending read.

An error or loading placeholder is distinct from an empty successful result, which the example reports as "No tasks yet."
To retry a failed read, call `revalidate(tasks.key)` and recreate the boundary: a `<Show when={attempt()} keyed>` around
it, with a signal incremented on retry, keeps the form and its draft.

A Router action runs as a Solid transition, which holds ordinary signal writes made in the same tick until the action
settles. Hold pending state in `createOptimistic(false)` and set it to `true`
immediately before calling the action. The flag renders at once and reverts by itself when the action settles, on
success or failure. Derive anything else that changes during the pending interval from that flag, as the status line
does. When every caller of one action should share the pending state, write the flag from `add.onSubmit(() => ...)`
inside the component instead. Disable duplicate submission and editing while the flag is true, retain the draft after
failure, and clear it only after success. A `createSignal` flag set to `true` before the call and back to
`false` after it refuses **KST_ACTION_PENDING_SIGNAL_UNSUPPORTED**.
`useSubmissions(add)` reads the retained settled results and errors of that action, each record with `clear()` and
`retry()`; it does not represent pending state. Router forms, `.with`, `.onSubmit` and `.onSettled` remain available.

After an action succeeds, Router revalidates every active query by default. A server action selects which by returning
`reload({ revalidate })` or `respond(value, { revalidate })` from `@solidjs/web`; `revalidate` takes `tasks.key`, `tasks.keyFor(id)`,
an array of keys, `[]` or `"*"`, and keys match by prefix. A server action that throws `redirect(path)` from `@solidjs/web` discards
every write it made, and Router then navigates to `path`; give an absolute path. The selection does not affect live refresh: other
clients still refresh queries whose tables the action wrote.

## record pages

A record page reads its route parameter with `useParams()`. The result is a reactive object, not an accessor: read
`params.id`, not `params().id`. Its value is decoded: a link to
`` `/tasks/${encodeURIComponent(id)}` `` reads back `id`. Its type is `string | undefined`; a route component cannot
declare narrower props such as `props: { params: { id: string } }` (KST_TYPE_ERROR). Narrow it before the query call, with an
early return as below or with
`params.id === undefined ? null : task(params.id)`. After an action that leaves the page, call `navigate` from
`useNavigate()`: a thrown `redirect` discards the action's writes, and assigning `window.location.href` reloads the whole
document. The task list above links each title here:

```tsx
// file: src/routes/tasks/[id].tsx
import {createMemo, Errored, Loading, Show} from "solid-js";
import {action, query, useAction, useNavigate, useParams} from "@solidjs/router";
import {getTask, removeTask} from "../../operations";

export const route = {info: {record: "task"}};
const task = query(getTask, "task");
export const removeHere = action(removeTask);

export default function TaskPage() {
  const params = useParams();
  const navigate = useNavigate();
  const discard = useAction(removeHere);
  const row = createMemo(() => {
    const id = params.id;
    if (id === undefined) return null;
    return task(id);
  });
  return (
    <Errored fallback={<p role="alert">Task could not be loaded.</p>}>
      <Loading fallback={<p>Loading task…</p>}>
        <Show when={row()} fallback={<p>Task not found.</p>}>
          {current => <article>
            <h1>{current().title}</h1>
            <button onClick={async () => {
              await discard(current().id);
              navigate("/");
            }}>Remove
            </button>
          </article>}
        </Show>
      </Loading>
    </Errored>
  );
}
```

## live refresh

Wrap a Router query with `withLiveRefresh(queryRef, options?)` from `karst/reactive-data` when other clients should see
committed changes. Karst's refresh provider requests a fresh server read after a committed change to a table the query
reads, derived from its admitted read effects. A query whose reads widen to `db.*` refreshes after every committed
write. Router owns the values and cache; refresh notifications carry no new query data.

Without a Karst provider, the wrapper polls while its query call has an owning Solid scope. The optional
`pollIntervalMs` defaults to `30_000` milliseconds. Polling stops on disposal; it is not started when the provider
handles the query. Create the wrapper once, then call the wrapped query inside a reactive read, as in
`createMemo(() => tasks())` above.

## optimistic task lists

Use `withOptimism` and `createOptimisticView` from the same `karst/reactive-data` entry to show a predicted change while
an action runs. The server function remains the only durable writer. This example inserts a task without choosing a
client entity ID; the server returns its ID after the write. In managed mode, a later read can normalize the title while
retaining the row's UI owner.

```tsx
// file: src/server/optimistic-task.ts
import {collection} from "karst/db";

export const Task = collection("task", {title: {type: "text", required: true}});
// file: src/optimistic-operations.tsx
import {GET} from "@solidjs/web/server-functions";
import {create, find} from "karst/db";

export const listTasks = GET(async (): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return find({collection: "task", select: {id: true, title: true}, limit: null});
});

export async function createTask(title: string): Promise<{ id: string }> {
  "use server";
  return create({
    collection: "task", data: {title: title.trim().toUpperCase()},
    select: {id: true}
  });
}

// file: src/routes/index.tsx
import {createSignal, For, Loading} from "solid-js";
import {action, query, useAction} from "@solidjs/router";
import {createOptimisticView, withLiveRefresh, withOptimism} from "karst/reactive-data";
import {createTask, listTasks} from "../optimistic-operations";

const tasks = withLiveRefresh(query(listTasks, "tasks"));
export const create = withOptimism(action(createTask, "create"), {
  updates: [
    {
      query: tasks, args: (_args) => [], predict: ([title]) => [
        {op: "insert", row: {title}, resultKey: result => result.id},
      ]
    },
  ]
});

export default function OptimisticTasks() {
  const rows = createOptimisticView(tasks, () => [], {key: "id"});
  const runCreate = useAction(create);
  const [title, setTitle] = createSignal("");
  return <main>
    <input value={title()} onInput={event => setTitle(event.currentTarget.value)}/>
    <button onClick={() => runCreate(title())}>Create</button>
    <Loading fallback={<p>Loading tasks…</p>}>
      <ul><For each={rows.rows()} keyed={row => row.key}>
        {row => <li><span>{(typeof row === "function" ? row() : row).data.title}</span>
          <input aria-label="Task draft"/></li>}
      </For></ul>
      <p>{rows.pending().map(record => record.status).join(", ")}</p>
      <p>{rows.fault()?.message}</p>
    </Loading>
  </main>;
}
```

Render list rows by `row.key`; it stays stable when a provisional insert is associated with the server's canonical row.
Use `row.id` only after it exists when calling an action that changes that entity. A provisional row has no editable
entity ID. `row.data` is the displayed value;
`rows.pending()` and `rows.fault()` report submission status and prediction faults separately.

Without Karst's managed provider, the same source uses native Solid optimism and `withLiveRefresh` polling; overlapping actions
can settle differently. `outcome-unknown` means the response was lost: treat it as unresolved rather than as a rejection, and
dispatch no fresh action to resolve it. These helpers do not resolve conflicting edits or replay actions offline.

## HTTP route handlers

A project with a `routing` configuration serves HTTP handlers from route files under its route directory (the project
facts name it), with explicit or file pages alike. A route file exports one or more of `GET`, `HEAD`, `POST`, `PUT`,
`PATCH`, `DELETE` and `OPTIONS` as top-level `function`
declarations, without `"use server"`. Its path follows the file name as for file pages:
`src/routes/api/notes/[id].ts` serves `/api/notes/:id`, `[...rest]` is a catch-all, `(group)`
folders add no segment, and an optional `[[param]]` is refused for handlers (KST_HTTP_ROUTE_PATTERN_UNSUPPORTED).

```tsx
// file: src/server/note.ts
import {collection} from "karst/db";

export const Note = collection("note", {
  title: {type: "text", required: true},
});
// file: src/routes/api/notes/[id].ts
import {findById, update} from "karst/db";

export async function GET(event: { params: { id: string } }) {
  const note = await findById({collection: "note", id: event.params.id, select: {id: true, title: true}});
  return note ?? new Response("Not found", {status: 404});
}

export async function PUT(event: { request: Request; params: { id: string } }) {
  const body = (await event.request.json()) as { title?: unknown };
  if (typeof body.title !== "string" || body.title.trim() === "") {
    return new Response("title is required", {status: 400});
  }
  await update({collection: "note", id: event.params.id, data: {title: body.title.trim()}});
  return new Response(null, {status: 204});
}
```

A handler receives `{ request, params }`. `params` values are percent-encoded as in the request path, unlike a page's decoded
`useParams()`. `request.url` is the public URL, and the request keeps its `cookie` and `authorization` headers. The body is
buffered before the handler runs, up to 8 MiB. A handler returns a `Response`, a string (a text body) or another value (a JSON
body). A `GET` returning `undefined` answers 404; any other method returning `undefined` fails with 500. `HEAD` without its own
export runs `GET` and sends no body. A request no handler serves gets 404, while a page navigation gets the document.

The `karst/db` operations of one request share one transaction. It begins at the first database operation and is held until the
handler returns; it commits before the response is sent. A thrown error rolls back every write, and a caught failed operation
leaves the earlier writes to commit. Call `fetch` and other external services before the first database operation, and await
every database call: one that outlives the handler fails and rolls back (KST_CAPABILITY_USED_OUTSIDE_REQUEST, KST_CAPABILITY_USED_AFTER_RETURN). An uncoded error answers KST_UNCODED_INTERNAL_ERROR
`internal error`; its text is in `read_server_failures`.

To save as the function goes, make `"use autocommit"` the first statement of the body of an HTTP handler or a server function.
Each operation then commits when it resolves, so a `fetch` may sit between them, and a later failure leaves the earlier writes
saved. The `data.database.commit` setting makes `"autocommit"` the project's default, and `"use transaction"` keeps one function
on the single transaction. A query always reads in one snapshot, a program's server function always runs in one transaction, and
`withOptimism` refuses an immediate server function. To save some writes together in either mode, see topic `data`, section `grouped writes`.

An immediate server function has no rollback: if it fails, what it saved stays and the caller gets the failure, so check with a
read before repeating the work. A repeated submission joins the same run. A run can end with no recorded answer (KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN, or a
submission that stays `outcome-unknown`): read the data to see what saved. An immediate server function that writes refuses inside
a transaction (KST_COMMIT_MODE_CONFLICT).

Handlers, server functions and pages are served to any caller that reaches the project's browser port. Karst turns none of them
away; the application's own code decides what each may do, for example with an API key stored in a collection, or a provider's
signature. Server code reads secrets from `process.env`. Interpreted server code reads only the names the project `.env` file
defines, so a variable set only in the shell reads `undefined`; `"use esm"` code reads the whole server environment. In a program,
`env` is empty, and a strict-interpreted module reads none.
Client code has no `process`; public values that client and server code both read are `import.meta.env.PUBLIC_NAME`. The user stores
values in the Studio Settings Secrets section, which lists the names code reads that it does not hold. A save applies to the running
app without a restart: server code reads the value at its next request. A few platform names need a restart, which the panel offers.

A provider signs the raw request body, which `await request.text()` returns; Web Crypto verifies the signature.
Providers redeliver events. A `create` that repeats a `unique` value rejects with KST_UNIQUE_FIELD_CONFLICT on the error's `cause`, and
catching it keeps the request's other writes.

```tsx
// file: src/server/webhook-event.ts
import {collection} from "karst/db";

export const WebhookEvent = collection("webhookEvent", {
  eventId: {type: "text", required: true, unique: true},
  type: {type: "text", required: true},
});
// file: src/routes/api/webhook.ts
import {create} from "karst/db";

const hexBytes = (hex: string) =>
  Uint8Array.from({length: hex.length / 2}, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));

export async function POST(event: { request: Request }) {
  const body = await event.request.text();
  const secret = process.env.PROVIDER_WEBHOOK_SECRET;
  if (secret === undefined) return new Response("webhook secret is not set", {status: 503});
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    {name: "HMAC", hash: "SHA-256"}, false, ["verify"]);
  const signature = hexBytes(event.request.headers.get("x-signature") ?? "");
  if (!(await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(body)))) {
    return new Response(null, {status: 401});
  }
  const payload = JSON.parse(body) as { id: string; type: string };
  try {
    await create({collection: "webhookEvent", data: {eventId: payload.id, type: payload.type}});
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code !== "KST_UNIQUE_FIELD_CONFLICT") throw error;
  }
  return new Response(null, {status: 204});
}
```

A `Response` with a `ReadableStream` body streams to the client as the client reads it; its chunks are `Uint8Array`s. Reads after
the commit that touch the database cut the connection, and the committed writes stay.

Client modules import no handler; code both use belongs in a module that runs no handler. Under file pages, one route file may
export a page and handlers: its `GET` returning `undefined` renders that file's page, and such a file runs as an ES module, so it
needs `"use esm"`, as does each project module its handlers reach, directly or through other modules (otherwise KST_HTTP_HANDLER_PROFILE_UNSUPPORTED
`handler-dependency`). Handlers and server rendering run in separate module instances, so state both read belongs in a
collection.

## native exports

`karst eject --native` exports the accepted base app with the same `karst/db` operations and a generated PostgreSQL schema,
without its rows, retained storage or programs. Set `DATABASE_URL` and run the generated `pnpm db:migrate`; server startup
runs no migrations. In an export, `karst/auth` and `karst/storage` calls remain coded refusals and blob fields stay null.
Keep authored project imports on `karst/db`.
