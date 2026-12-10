# programs — program source, execution profiles and repair

A program is a child application saved and executed separately from the main application's source. It is a complete set of
TypeScript/TSX modules under `karst-programs/<programId>/`, for example
`karst-programs/order-summary/order-summary.tsx`. The Program ID is lowercase kebab-case, at most 64 bytes.

A complete program has:

- client modules: Solid components and client helpers;
- optional server functions: top-level functions whose body starts with `"use server"`, in any
  program module.

## Program targets

An omitted target is the conversation's default: the project, or in a program chat its program. Supply
`{ kind: "program", programId: "order-summary" }` to read and edit another program's source.

A source edit creates a program: target `{ kind: "program" }`, basis
`{ kind: "program", intent: "create", head: null }` and every path under one root
`karst-programs/<slug>/`. The slug is the new durable program's Program ID: a file
`karst-programs/order-summary/order-summary.tsx` creates `order-summary`. The result names the
`target`; use its `programId` for every later call. A target that names `programId` creates that
ID from the same basis. An ID that already has a program refuses KST_PROGRAM_HEAD_CONFLICT with reason `exists` and
its `currentHead`. An unsaved program adds `persistence` to the basis (Unsaved programs below).

Generation has a host-bound target and basis; omit both fields there.

`read_programs` with `{ query: { kind: "list" } }` also returns `mounts`: literal names in
accepted application source, their
`modulePath`, `propsExpression` and current `programId` (null when empty). Computed names are
absent. When asked to build a listed mount, read its module and props expression. If it has a
program, edit that Program ID. For an empty mount, create with target
`{ kind: "program", name: "dashboard" }` and the ephemeral create basis below. Use one
placeholder program root as for an unnamed create; the result names the host-minted ID. The mount
renders the program automatically. If the user asked to keep it, call `save_program`
after creation; its name stays bound across restart.

The complete candidate may contain at most 64 program modules. One `application_write` entry fills
a template into program source given the program target; `get_guidance` topic `application` section
One-entry writes describes it.

## Application chats

An application opens a chat with `conversations.open` from
`karst/chat` and shows it with a component from the same module. `<Chat>` has a summary card per
turn whose tool calls open in a dialog, Pi's queues and a composer that steers or follows up while
a turn runs. `<CompactChat>` shows one line per tool call, and each message waits its turn in the
host queue. Both fill a flex column parent with a bounded height (such as `flex h-dvh flex-col`),
scroll their own messages, and center the composer until the first message; in any other parent
they grow with their content. `<Chat>` also has
`<ChatRoutePicker>` and `<ChatModelPicker>`: a route given to `open` shows locked and the user
cannot override it, and a model the user picks before the chat's Pi started is set before the next
message. `<Chat>` also has `<ChatPicks>` and `<ChatPageContext>`. With `<ChatPicks>` the user picks
page elements (Select element, or hold Ctrl in the chat whose composer was focused last), and the
next message sends them. With `<ChatPageContext>` on (the default), each message sends the current
page: its route, its mounted components and their visible text. Chats are never picked or sent as
page content. Without a running project application, both parts are disabled and show why. With
`execution.runtimeTracking: false`, a pick sends its route and text without its source, and page
context sends only the route and title. `<ChatRoot>` with `<ChatTranscript>`, `<ChatComposer>`, `<ChatQueue>`, `<ChatStop>`, the two
pickers, `<ChatPicks>` and `<ChatPageContext>` arranges the same parts itself. While a turn runs, `send(text, { whileRunning })` decides: `"queue"` (the default) waits in
the host queue and runs as its own routed turn; `"steer"` and `"follow-up"` enter Pi's steering
and follow-up queues and skip classifier routing while Pi runs a chat turn, and otherwise (a
classifier turn, a program's generation run) wait in the host queue as `"queue"` does. While the
chat's chat-placement question is open, any of them answers it instead (the call returns
`replied`). The service decides when the message arrives. `queued` is true when the message waits
in either queue and false when it started a turn or answered the question. An application chat has the standard policy by
default: the standard tools, including `await_program`. `conversations.open({ policy: "reduced" })`
opens it with the reduced policy instead: project history, revision restore, database cleanup,
package dependency changes, program restore and program profile changes are not available and their
tools refuse KST_TOOL_OUTSIDE_CONVERSATION_GRANT; fork, rename, tree navigation and confirming an operation refuse KST_CONVERSATION_COMMAND_REFUSED.

- **Gather input with a form, not prose.** Ask simple choices with `ask_questions`. When you need
  structured values from the user, call `await_program` with an input template (`Form` or
  `Wizard`) as in topic `asking-the-user`. `"chat"` (the default) shows the form in the chat transcript, `"dialog"` as a
  modal in the application page, and `{ name: "checkout" }` in that named mount. `"workspace"`
  is available only for a message sent from Studio.
- **Place results in development targets.** Call `read_programs` with
  `{ query: { kind: "list" } }` and choose a literal name from its `mounts`. Create with target
  `{ kind: "program", name: "dashboard" }` and the ephemeral create basis, as in Program
  targets above. The application's `<Program name="dashboard">` renders the
  program. Edit that mount's current `programId` when it already has one. Other programs you
  create appear in the chat's `state.programs`; the application decides whether to show them.
- **Persistence.** The chat's transcript survives reloads and restarts. An ephemeral program ends at
  a service restart, and its mount shows its fallback again. Call `save_program` only when
  the user asks to keep the program.

## Unsaved programs

A program is durable (the default) or ephemeral: unsaved, held only in memory.
Choose by what the user asked for:

- A one-off question about the application's data, or a temporary view (a quick chart, table or
  figure), for example "which customers churned last month?": an ephemeral program. Do not edit
  application source for it.
- A tool or view the user says they will keep using, mount in the application or attach: a durable
  program (the default).
- A request to change or add to the application itself: application source.
- A plain question about the code or schema: no program; answer from source reads.

When a request reads as one-off, choose ephemeral: the user can save it later without regenerating it.

Create an ephemeral program with one source edit. Omit `programId` from the target, use the
ephemeral create basis, and put every path under one placeholder root `karst-programs/<slug>/`,
where `<slug>` is a valid Program ID. For example, call `source_edit` with target
`{ "kind": "program" }`, basis
`{ "kind": "program", "intent": "create", "head": null, "persistence": "ephemeral" }` and
a file `{ "kind": "write", "path": "karst-programs/churn/main.tsx", "source": "…" }`.
The host mints the Program ID from the slug, for example `churn-1f0c…`, moves every path under the
root to `karst-programs/<programId>/`, and saves in the same call. The result names the minted
`target` and `rebasedRoot: { from, to }`. Use that `programId` for every later call. Keep
program-internal imports relative (`./card`): an import that names the placeholder root does not
resolve after the move. Naming a Program ID in an ephemeral create refuses KST_PROGRAM_PERSISTENCE_REFUSED. The same call
without `persistence` creates a durable program whose Program ID is the slug itself (`churn`).

Program results report `persistence`, `settledHead` (the latest admitted revision) and `savedHead`
(null while ephemeral). On an ephemeral program, status `saved` means settled in memory: the
program is live and other conversations can read, edit and save it, but its source is never
written to disk. Edits keep its persistence. `read_programs` lists live ephemeral programs
project-wide with `persistence: "ephemeral"`. Its program read also reports `runningRevisions`: the distinct
revisions open browser mounts of the program run now, empty when none is mounted. That is an
observation, not proof that anything rendered.

To keep an ephemeral program, call `save_program` with its `programId` and `expectedHead`
set to its settled head (the last result's `settledHead`, or the head `read_programs`
reports). Save only when the user asks to keep it. The same Program ID and revision IDs become
durable, with the unsaved edits in history. Nothing regenerates or remounts, and later edits are
durable. A stale head refuses KST_PROGRAM_HEAD_CONFLICT with `currentHead`. KST_PROGRAM_SAVE_REFUSED reports `already-durable`
or `incompatible` and leaves the program and its source as they were. KST_PROGRAM_SAVE_UNSETTLED is a failed or
uncertain write: call save again, which resolves it from the durable store.

An ephemeral program ends when the user clicks Discard in the Studio workspace, the
application calls its mount handle's `release()`, or the service restarts. A program the
application generated (a mount handle's `generate`) also ends 10 minutes after no page has it open:
no mount shows it, Helm does not show it, and no page waits on its running generation. A reload or
a second tab within those 10 minutes keeps it. A program you create with a source edit never ends
this way. You have no tool that ends it. Ending one program never ends another, and a saved program
is not affected. KST_PROGRAM_ENDED (`program-ended`) means the program no longer exists; its
`reason` is `discarded`, `released`, `closed` (the 10 minutes passed) or `restart`. Its source is
gone and cannot be recovered; its conversation transcript does not rebuild it. Application data it wrote remains. Do not retry the old ID: create
a fresh program.

## Execution selection

Program modules always use interpretation. A module's `"use strict-profile"` or `"use relaxed"` directive overrides the saved program
profile, then the project profile, then the relaxed default; a profile stays fixed for a module. A helper used on both hosts has one
client instance and one server instance. Strict interpreted execution has only injected authority; relaxed interpretation binds its
exact admitted host table, whose client table holds the browser globals compiled client code sees.

Programs show their SSR fallback and mount in the browser after shell hydration.

## Imports

- **Program modules:** relative paths, such as `./summary`.
- **Application exports:** relative paths from the program file to the declaring module, such as `../../src/account`, with named
  imports only. Components, contexts, stores, signal accessors, setters, constants and functions bind to the application's live export,
  not to a copy. These imports form the program's roster: an application edit that removes or incompatibly changes a roster export
  suspends the program until a new revision qualifies. Read its saved source and the current application source, then repair the link
  with a source edit.
- **Server code** may import only from application modules the accepted server image loads, such
  as `"use server"` modules and the modules they import. Another target refuses (KST_PROGRAM_LINK_REFUSED
  `wrong-projection`). **Client code** may not import `"use server"` module state.
- **Native packages:** imports bind to the installed dependencies and exports the current host admits. A package the project lacks is
  added to the application's `package.json` by the development agent (KST_PROGRAM_PACKAGE_NOT_PROVIDED's repair); program tools change no dependencies.

## Discover what to import

Find application interfaces in source before writing code. With your source-reading tools, look
for `createContext` (contexts), `createStore` and `createSignal` (stores and signals), and
`"use server"` (server functions). Read the declaring file to learn exact export names, argument
shapes and return shapes. Private locals inside a component cannot be imported. Use an exported
context, store or function instead.

`useContext` resolves at the mount's actual position. A program mounted inside the application's
provider reads that provider's value. A program opened in the Studio workspace does not
inherit page providers. There a context without a default throws, and a context with a default
returns its default.

## Mounting a program

Application source shows a program where it renders `<Program>`. Import `Program`
and the `ProgramHandle` type from `karst/programs`. An application that already has its own
`Program` binding imports it under another name, for example
`import { Program as ProgramMount } from "karst/programs"`; the alias mounts the same way.
A mount takes exactly one of `id` (a Program ID: a literal such as
`<Program id="order-summary" />`, or a value kept as application data) or `name` (a
project-wide name of 1–128 UTF-8 bytes). A durable and an unsaved program mount the same way.
Rendering an empty mount shows `fallback` and starts no run.

Every exported client component is a mount entry. Without an explicit `entry`, the mount renders
the program's default-exported client component. Declare the main component with
`export default function CounterApp() { ... }`; a named export alone can save successfully but
an ID mount without `entry` then refuses KST_PROGRAM_CLIENT_ENTRY_INVALID `no-default-entry`. Repair it by adding `default`
and saving the program again. A program may have at most one default export, and it must be a
client component (KST_PROGRAM_CLIENT_ENTRY_INVALID).

```tsx
let dashboard: ProgramHandle | undefined = undefined;
<Program name="dashboard" props={{ title: "Recent orders" }}
  ref={(handle) => dashboard = handle} fallback={<p>Choose an action</p>} />
<button onClick={() => dashboard?.generate("Show order totals")}>Generate</button>
```

The handle offers `generate(prompt, { persistence?, interactive?, onAsk? })`, `status()`, `cancel()`, `repair(problem?)`, `save()`,
`release()` and `reset()`. Generation defaults to ephemeral on creation and edits the existing program on later calls. `generate`
resolves `{ ok: true, programId, runId }`, plus `joined: true` when another caller was already creating the mount's program, so its own
prompt was not run. Reload reattaches by name; save keeps that binding across service restart. An unsaved generated program lives while
a page has it open: a reload or a second tab keeps it, and 10 minutes after the last page closed it ends (KST_PROGRAM_ENDED `closed`)
and frees its name. Call `save()` for a program the user keeps. `reset()` frees a name, ending an unsaved program or detaching a saved
one. An ID mount cannot reset.

In the browser the handle also carries `conversation`, the chat of the mount's program. To show it
with `<Chat>` (from `karst/chat`), keep the handle in a signal:

```tsx
const [dash, setDash] = createSignal<ProgramHandle>();
<Program name="dashboard" fallback={<p>Choose an action</p>} ref={setDash} />
<Chat conversation={dash()?.conversation} />
```

A named mount's conversation follows its current program. Before the mount has a program, a
message sent there runs `generate` with its text, and that run may ask the user in the transcript.

A `generate` run cannot ask the user unless the application opts in. With `{ interactive: true }`
its questions, an agent's `await_program` forms and the classifier's questions, appear in a modal (or inline in a
transcript showing the program's chat). With `{ onAsk }` the application places them itself:

```tsx
const [ask, setAsk] = createSignal<RunQuestion>();
<Button onClick={() => dash()?.generate("A refund form for this order", { onAsk: setAsk })}>Create</Button>
<Show when={ask()}>{(a) => <Program question={a()} />}</Show>
```

A `RunQuestion` has a `kind`: `"program"` is an agent's `await_program` form and carries its `programId`; `"classifier"` is a question
the classifier asks and has none. Narrow on `kind` before reading `programId`. `<Program question={ask} />` mounts either kind, wires
`submit` and `cancel`, renders nothing once the question closes, and takes no `name`, `id`, `props`, `entry`, `repair` or `ref`. Keep the
placement mounted until the question closes. A run waiting for an answer keeps its deadline paused, and `status()` reports `asking: true`.
After a reload `onAsk` is not called again; the question shows wherever the program's conversation is shown.

An application generation message includes the mount's module and props expression. Read them and follow imports for exact types and
application interfaces.

The entry component receives explicit bindings as ordinary live Solid props. Match the supplied
props expression. Give optional props fallbacks when a mount may omit them; no props checker
enforces those names. A named mount without an entry shows fallback; an ID mount reports KST_PROGRAM_CLIENT_ENTRY_INVALID.

## Server functions

Declare each server function at the top level of a program module:
`export async function name(args) { "use server"; ... }`. An inline server function inside a
component is a server entry too, for example
`run={() => (async (id: string) => { "use server"; await remove({ collection: "projects", id }); })(props.rowId)}`.
It cannot capture component locals (KST_SERVER_FUNCTION_INVALID): pass them as arguments. Router `query`/`action`
declarations, and inline server functions inside them, are not program server entries (KST_EXECUTION_PROFILE_UNSUPPORTED
`unsupported-server-form`). Client code calls a server function as an ordinary async call; the host
supplies the ordinary server transport.

- **Values:** ordinary transport supports plain data and finite `Date` snapshots, top-level native
  `FormData` with string entries and `URLSearchParams`, and a unit (`undefined`) result. An own
  object property may hold `undefined`; an array element may not. `Map`, other class instances,
  functions and FormData files refuse (KST_PROGRAM_CALL_VALUE_NOT_JSON).
- **Ownership:** a shared helper is separately instantiated on the client and server from its
  one source definition. Each host must admit all the helper's own bindings.
- **No JSX on the server.** JSX inside a server function refuses (KST_JSX_IN_SERVER_CODE), and so does JSX in a
  helper a server function calls (KST_EXECUTION_PROFILE_UNSUPPORTED).
- **Globals in the relaxed profile:** client code has the browser's globals, as compiled
  client code does (`window`, `document`, `FormData`, `HTMLFormElement`, `Event`, timers,
  `localStorage`, ...). Server code has the standard globals (`Math`, `JSON`, `Date`, `Intl`,
  `Promise`, `Map`, `Set`, `WeakMap`, `Reflect`, typed arrays, `URL`, `fetch`, `crypto`,
  `console`, ...) and `Request`, `Response`, `Headers`, `ReadableStream`, `Blob`, `File` and
  `FormData`; it has no DOM, no timers and no `Proxy`. Server `process.env` is empty: a
  secret or other value the program needs comes from an application server function it imports.
  `import.meta.env.PUBLIC_NAME` reads public values. Any other free name refuses (KST_EXECUTION_PROFILE_UNSUPPORTED
  `unknown-global`). Strict execution has only its injected bindings and no ambient authority.
- **Await:** `await` works in any expression of an async function except a `new` callee, an
  assignment or `++` target, a `switch` test, a destructuring default and JSX, which refuse
  (KST_EXECUTION_PROFILE_UNSUPPORTED `await-position`; hoist it: `const v = await f();`). `for await` runs; generators refuse.
- **Module state:** a server `let` belongs to one server instance and is shared by all its callers.
  It is not per tab and is not persisted.

Types, interfaces and `as` are erased.

## Request identity

<!-- capability: requires authEnabled -->

Program server functions can import `currentUser` from `karst/auth` even when application
server code does not import it. It synchronously returns the signed-in request user as
`{ id, name, email }`, or `null` signed out; `name` is `""` when the person left it blank. Use `id`
for owner filters and owner stamping; do not accept a caller-supplied user id as identity.
`asSystem` refuses KST_AS_SYSTEM_REFUSED in a program a user owns and in a strict program. Client capability
imports refuse KST_PROGRAM_IMPORT_NOT_BINDABLE.

## Server storage

<!-- capability: requires storageEnabled -->

Relaxed program server functions can import `Storage` from `karst/storage` independently of application imports; topic
storage has the rest. Client storage imports refuse KST_PROGRAM_IMPORT_NOT_BINDABLE.

## After a save

A saved source result does not assert that a browser activated or rendered that revision. Each
compatible mount updates transactionally. State survives only proved source-site and runtime-instance
correspondence. Ambiguous or replaced state resets with a code; names and creation order do not
authorize reuse. A failed update keeps the actual running predecessor while the successor stays
saved. A profile change requires fresh execution.
