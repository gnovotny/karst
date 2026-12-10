# solid — Solid 2 application guidance

Every API exists in `solid-js` unless noted. DOM APIs are in `@solidjs/web`.

Project configuration, rendering, hydration and server-function transport are managed. Retrieve `server-operations` for
Router actions and queries and `data` for database operations. The `action` below is Solid's client transaction API; Router's server
action API has a different signature.

Cheatsheet fences marked `tsx-sketch` are API fragments: names such as `api`, `props`, and `Row`
stand for application code. Supply their imports, types, and surrounding component/handler. The complete component
examples are executable source.

DOM types come from `@solidjs/web` too: `import type { JSX, ComponentProps } from "@solidjs/web"`.

## Routing and page navigation

The entry module is `src/app.tsx`, or the module `karst.config.json` names as `entry`. Its default export is the
application root; without a Router it renders on every path. Prefer kebab-case file names with PascalCase components:
`src/task-list.tsx` exports `TaskList`.

An app has one Router, a module-level `createRouter` const in any module that the entry's default export renders. Under
file pages its routes are the page files; otherwise they are its `routes` array. A new project's page at `/` is a
placeholder: decide what `/` shows for the request, and link every page you add so the user reaches it from `/`.

```tsx
import {createRouter} from "@solidjs/router";

function Home() {
  return <main><h1>Little Spoon</h1><a href="/recipes">Recipes</a></main>;
}

function Recipes() {
  return <main><h1>Recipes</h1><a href="/">Home</a></main>;
}

const Router = createRouter({
  routes: [
    {path: "/", component: Home},
    {path: "/recipes", component: Recipes},
  ],
});

export default function App() {
  return <Router>{props => props.children}</Router>;
}
```

A row may name `lazy(() => import("./pages/about"))` in the table's own module; Karst loads that page with the app. A
module that exports `paths` or wraps a row in `defineRoute(...)` needs a static import (KST_ROUTER_ROOT_CONFLICT `unread-rows`).

Create links with ordinary `<a>` elements; this Router version has no `A` component. The Router handles same-origin links
without a document reload; `target`, `download` or `rel="external"` opts a link out. With `preloadLinks: intentPreload()`
it preloads a link's route on hover, focus or touch; `preload="false"` opts a link out.

`export const { paths } = Router` in the Router's module builds links: `paths.users(2)` is `/users/2`, as is
`Router.paths.users(2)`. A page file exporting `route` that reads either while loading, not inside a function body,
refuses KST_ROUTE_EXPORTS_INVALID `paths-cycle`. File pages' `paths` is untyped. Under a table and the default interpreted client, a
page the table names cannot import its module (KST_EXECUTION_PROFILE_UNSUPPORTED `dependency-cycle`): write literal paths.

A page sets the document title, on the server render and after navigation, by rendering
`<Title>{pageTitle("Recipes")}</Title>`, with `Title` from `@solidjs/meta` and `pageTitle` from `karst/catalog`:
`Recipes - <app name>`, or `Recipes` when no app name is recorded. This version has no `MetaProvider`.

The browser tab shows the default favicon in the app's theme colors. To give the app its own icon, save the image under
`public/` and render `<Link rel="icon" type="image/svg+xml" href="/icon.svg" />` (`Link` from `@solidjs/meta`) in the
entry's default export; it replaces the default favicon. A PNG takes `type="image/png"`.

### File pages

With project facts `Routing: file pages`, each file under the route directory with a default export is a page; a
`createRouter` table or `defineRoutes` call beside them refuses KST_ROUTER_ROOT_CONFLICT. One module declares
`export const Router = createRouter({ routes: fileRoutes(pageRoutes), preloadLinks: intentPreload() })` with
`fileRoutes` from `@solidjs/router/fs` and `pageRoutes` from `virtual:file-routes`. Add, move or remove a page by its
file. A route directory with only HTTP handler files needs no Router; its first page requires one
(KST_ROUTER_ROOT_MISSING).

| File (route directory `src/routes`) | Path |
|---|---|
| `index.tsx` | `/` |
| `about.tsx` | `/about` |
| `people/[id].tsx` | `/people/:id` |
| `docs/[[page]].tsx` | `/docs/:page?` |
| `files/[...rest].tsx` | `/files/*rest` |
| `(shop)/cart.tsx` | `/cart` (a `(group)` folder adds no segment) |

A file beside a folder of the same name, such as `people.tsx` beside `people/`, is the layout of the pages inside it and
renders `props.children`; `people/index.tsx` is the page at `/people`. A page file may also export
`const route = { preload, search, info, matchFilters }` as an object literal. A layout around every page is the Router's
render-prop child, which runs inside Router context:
`<Router>{(props) => <Shell>{props.children}</Shell>}</Router>`.

## Signals & memos

```tsx-sketch
const [count, setCount] = createSignal(0);
count(); // read (call it!)
setCount(1); // queues; read returns last committed until flush
setCount(c => c + 1); // updater form

// Readonly derived
const doubled = createMemo(() => count() * 2);
doubled();

// Writable derived ("writable memo")
const [value, setValue] = createSignal(() => props.initial);

// Options
createSignal(0, { ownedWrite: true }); // allow writes from inside owned scope
createSignal(0, { unobserved: () => cleanup() }); // fires when no subscribers
createMemo(fn, { lazy: true }); // defer first compute until read; autodispose when unobserved
createMemo(fn, { equals: (a, b) => a.id === b.id });
```

**Reads update only after flush.** `setX(v); x()` returns the _previous_ value until the next microtask or `flush()`.

## Effects

```tsx-sketch
// Two-arg form is the only form. Compute tracks; apply runs side effects.
createEffect(
  () => count(), // compute (tracks)
  (value, prev) => {
    // apply (untracked)
    el.title = value;
    return () => {
      /* cleanup */
    }; // optional cleanup
  }
);

// With error handling
createEffect(() => fetchData(id()), {
  effect: data => { displayData(data); },
  error: (err, cleanup) => console.error(err)
});

// Run on next change only (skip initial)
createEffect(
  () => count(),
  v => log(v),
  { defer: true }
);

// Once after the current activity settles (replaces 1.x onMount).
onSettled(() => {
  const id = setInterval(tick, 1000);
  return () => clearInterval(id);
});
```

`onSettled` works in component bodies (after first reactive settle) **and** in event handlers (defer work until the
triggered transition settles). For component-level setup-and-teardown, **use `onSettled` with a returned cleanup, not
`onCleanup` directly** — `onCleanup` is reserved for reactive cleanup inside computations (see Advanced).

Do not call a setter, store setter, `refresh` or an action inside `onCleanup`; Solid throws
REACTIVE_WRITE_IN_OWNED_SCOPE. Return the cleanup from `onSettled(() => { ...; return () => setOpen(false); })` or from
an effect instead. Example: `onSettled(() => () => { if (!isOpen()) removeToast(); })`.

### Cleanup and tracked values

Compute returns the values that apply needs. Read store fields in compute, or use
`createEffect(() => deep(settings), value => { persist(value); })` for a tracked deep copy.
`snapshot(settings)` copies without subscribing. Passing the store proxy itself into apply does not track fields read
there. Apply returns cleanup or nothing; use braces around assignments.

In a handler or other unowned scope, use `onSettled` only for one-shot work: returned cleanup has no owner and is
rejected in development. Create primitives before entering `onSettled`; return cleanup from its callback.

## Stores

```tsx-sketch
const [store, setStore] = createStore({ user: { name: "A" }, list: [] });

// Draft-first setter (canonical)
setStore(s => {
  s.user.name = "B";
  s.list.push("x");
});

// Return a value when mutation is awkward (filter/remove most often).
// Arrays replace by index + length; objects shallow-diff at the top level.
// No keyed reconciliation here — for that, use createProjection / createStore(fn).
setStore(s => { s.list = s.list.filter(x => x !== "x"); });
setStore(s => ({ ...s, list: [] }));

// Reconcile new data into a sub-tree (preserve identity)
setStore(s => {
  reconcile(serverTodos, "id")(s.todos);
});

// Derived stores (mirror signal/memo split)
const items = createProjection(async () => api.list(), [], { key: "id" }); // readonly
const [cache, setCache] = createStore(
  draft => {
    draft.x = compute();
  },
  { x: 0 }
); // writable
```

`undefined` is a real value in `merge` / setters — it overrides, not "skip".

### Store reads and identity

A store is a proxy: read `store.list` or an array store's `rows.length`, not `rows()`. Use braces for draft mutation:
`setRows(rows => { rows.push(next); })`; returning `push`'s number is not a replacement array. Type empty arrays for
their future elements.
`createProjection` is readonly; its compute callback may mutate its own backing draft.

`reconcile(next, "id")` preserves matching nested identities. A derived store can replace its root; keep an in-flight
edit in separate optimistic state when source snapshots replace rows. With `{ shallow: true }`, replace a changed nested
record by reference. Native `Map`/`Date`
objects remain raw: replace their store slot to notify readers. `deep(store)` copies and tracks nested values;
`snapshot(store)` copies without tracking. `merge` preserves getters and its rightmost source wins, including
`undefined`; `omit` keeps remaining property reads reactive.

## Props

**Props are reactive values, not accessors.**

```tsx-sketch
const [count, setCount] = createSignal(0);

// 1. At the call site: pass the VALUE. Call accessors at the JSX boundary.
<Counter value={count()} />            // correct
<Counter value={count} />              // incorrect child receives a function, not a number

// 2. In the child: read via `props.x`. The *property access* is what tracks.
function Counter(props) {
  return <div>{props.value}</div>;     // JSX tracks changes to props.value
}
function Counter({ value }) {          // incorrect destructure unwraps once, reactivity is dead
  return <div>{value}</div>;
}
```

To forward a getter (render props, lazy slots), pass `getValue={() => count()}`. Default to values.

### Helpers

```tsx-sketch
const merged = merge(defaults, props, overrides); // replaces mergeProps
const rest = omit(props, "class", "style"); // replaces splitProps
```

## Async

```tsx-sketch
// Async is just "any computation that returns a Promise / AsyncIterable"
const user = createMemo(() => fetchUser(id()));
// Reading user() is not ready at first; wrap in <Loading>.

// True while a value CHANGE is in flight for this read (e.g. id() changed and
// the refetch hasn't landed). Place under the Loading boundary that owns it.
<Loading fallback={<Spinner />}>{isPending(() => user()) ? "Updating..." : user()}</Loading>;
// isPending can live outside Loading when it only reads upstream state that cannot be not ready.

// Peek at the in-flight value during a transition
latest(id);

// Force recompute of a derived read after a server write.
// Action: call from handlers/effects/actions, not pure reads.
// A bare refresh() re-asks the SAME question — it is quiet (isPending stays
// false; the fresh value reveals silently). To make a reload read as pending,
// declare it:
const reloadUser = action(function* () {
  affects(user);
  yield refresh(user);
});
```

### Async lifetime and first paint

A Promise-returning memo exposes the resolved value through its accessor. An AsyncIterable publishes each yielded value.
Register cancellation with `onCleanup` synchronously in compute, before its first await/yield. Superseded results are
discarded, but external work needs its own abort/close. A parked iterator also needs cancellation that wakes its pending
read; `finally`
alone cannot stop a silent socket.

Use `createMemo(fetchValue, { loadingValue: null })` or a derived store's
`{ seedLoadingValue: true }` when a provisional first value is intended. That value does not suspend `Loading`; render
initial progress from the declared placeholder. Keep ordinary async reads under their owning `Loading` boundary.

## Actions & optimistic

```tsx-sketch
const [todos, setOptimisticTodos] = createOptimisticStore(() => api.list(), []);

const addTodo = action(function* (todo) {
  setOptimisticTodos(s => {
    s.push(todo);
  }); // optimistic write; never reads as pending itself
  yield api.add(todo); // async work
  yield refresh(todos); // reconcile with source of truth (quiet — same question)
});

// Declare data the in-flight work WILL change (reads as pending until settle):
const rename = action(function* (todo, text) {
  setOptimisticTodos(() => {
    todo.text = text;
  });
  affects(todo, "updatedAt"); // server changes this slot too — pend it
  yield api.rename(todo.id, text);
  yield refresh(todos);
});

// Optimistic signal
const [name, setName] = createOptimistic("Alice");
```

Optimistic writes revert when the transition completes. Division of labor: optimistic writes _show_ the expected value,
`affects` _pends_ data you know is changing but can't show yet, and process affordances ("saving…") are a co-written
`createOptimistic(false)` flag — not `isPending`.

### Completion and failure

Optimistic overlays end on success as well as failure. Persist through the server operation and wait for authoritative
confirmation before the action finishes: `yield refresh(source)` for a refetch, or
`yield until(() => confirmedPredicate(), { timeout: 5000 })` for a live source.
`until` waits for a truthy authoritative value; `resolve` accepts a settled value even when it is false, zero, or
undefined. A derived source refresh is quiet unless the action marks it with
`affects`. Ordinary action rejection removes optimism and rejects the returned Promise; handle that Promise at the event
boundary.

Use `yield` for transaction-safe suspension. In an async generator, after an internal `await`, perform a bare `yield`
before further reactive writes. Keep a saving indicator in optimistic state. For database writes and durable
confirmation, follow `server-operations` rather than implementing a second transport or acknowledgment protocol.

## Control-flow components

```tsx-sketch
// List, keyed by identity (default)
<For each={items()}>
  {(item, i) => <Row item={item} index={i()} />}
</For>

// List, non-keyed (replaces <Index>)
// item is an accessor: read it in JSX / a memo, not at the top of the
// callback — the callback body is an owner, not a tracking scope.
<For each={items()} keyed={false}>
  {(item, i) => <Row item={item()} index={i} />}
</For>

// List with custom key
<For each={items()} keyed={t => t.id} fallback={<Empty />}>
  {item => <Row todo={item()} />}
</For>

// Range / count (no diffing) — i is a plain number, not an accessor
<Repeat count={store.items.length} fallback={<Empty />}>
  {i => <Row name={store.items[i].name} />}
</Repeat>

// Conditional (function child receives narrowed accessor — call it!)
<Show when={user()} fallback={<Login />}>
  {u => <Profile user={u()} />}
</Show>

// Branching
<Switch fallback={<NotFound />}>
  <Match when={route() === "home"}><Home /></Match>
  <Match when={route() === "profile"}>{() => <Profile />}</Match>
</Switch>

// Async boundary (replaces <Suspense>)
<Loading fallback={<Spinner />} on={id()}>
  <Profile />
</Loading>

// Error boundary (replaces <ErrorBoundary>). Wrap each section that loads data.
<Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
  <Orders />
</Errored>

// Coordinate sibling Loadings (replaces <SuspenseList>).
// Default order is "sequential" — siblings reveal in registration order
// as each resolves. `collapsed` (sequential only) suppresses tail-sibling
// fallbacks past the frontier. Other orders: "together" | "natural".
<Reveal collapsed>
  <Loading fallback={<S/>}><A/></Loading>
  <Loading fallback={<S/>}><B/></Loading>
</Reveal>

// Dynamic component — factory form (canonical). Stable Component identity;
// composes with lazy(), routing, polymorphic patterns.
import { dynamic } from "@solidjs/web";

const Active = dynamic(() => isEditing() ? Editor : Viewer);
return <Active value={value()} />;

// JSX-wrapper convenience form. Use when the source is inline and you don't
// need to capture the component identity.
import { Dynamic } from "@solidjs/web";
<Dynamic component={isEditing() ? Editor : Viewer} value={value()} />
```

`<Show>`, `<For>`, `<Switch>`, `<Loading>` and `<Errored>` always render the Solid controls. A binding of one of those
names other than its same-name import from `solid-js` or `@solidjs/web`
refuses `KST_RESERVED_BINDING_NAME`.

### Examples

```tsx
import {For} from "solid-js";

export function Rows(props: { rows: readonly { id: string; label: string }[] }) {
  return (
    <div>
      <For each={props.rows} fallback={<p>No rows</p>}>
        {(row, index) => <p>{index()}: {row.label}</p>}
      </For>
      <For each={props.rows} keyed={false}>
        {(row, index) => <p>{index}: {row().label}</p>}
      </For>
      <For each={props.rows} keyed={row => row.id}>
        {(row, index) => <p>{index()}: {row().label}</p>}
      </For>
    </div>
  );
}
```

```tsx
import {Show} from "solid-js";

export function Selection(props: { selected: { label: string } | null }) {
  return (
    <div>
      <Show when={props.selected} fallback={<span>Choose an item</span>}>
        {item => <span>{item().label}</span>}
      </Show>
      <Show when={props.selected} keyed>
        {item => <span>{item.label}</span>}
      </Show>
    </div>
  );
}
```

## Context, components, lazy

Context is for state scoped to a subtree of the component tree. Module-scope state is shared within that module's
execution; keep per-user or per-request state in an owned instance/context when code can execute on the server. The
default-less context form requires a Provider.

```tsx-sketch
// Default-less — the canonical form. No Provider → ContextNotFoundError.
type TodosCtx = readonly [Store<Todo[]>, TodoActions];
const TodosContext = createContext<TodosCtx>();

function App() {
  return (
    <TodosContext value={createTodos()}>
      {" "}
      {/* the context IS the provider */}
      <TodoList />
    </TodosContext>
  );
}

function TodoList() {
  const [todos, { addTodo }] = useContext(TodosContext); // typed as TodosCtx
  // ...
}
```

```tsx-sketch
// Default form — only for primitive fallbacks (theme, locale, frozen config).
// Outside any Provider, useContext returns the default.
const Theme = createContext<"light" | "dark">("light");

function Page() {
  const theme = useContext(Theme); // "light" | "dark"
  return <div class={theme}>...</div>;
}
```

`useContext` of a default-less context throws without a Provider and is typed `T`, so it needs no wrapper that rethrows.

A context created in one module can be provided and read in any other, interpreted or `"use esm"`. The provider stores
`value` once, when it mounts: `<Count value={count}>` passes the accessor, and a reader that calls it follows updates;
`<Count value={count()}>` keeps the first value.

Without a Provider, a default-less read throws `ContextNotFoundError` to the nearest `Errored`, also from a child
project component; without one, the component shows its own fallback (see `Errored` above).

```tsx-sketch
// Resolve children once
const list = children(() => props.children);
list.toArray();

// Async component. A project module is imported by named export; `export` names the one to load.
const Heavy = lazy(() => import("./heavy"), { export: "Heavy" });
```

Name helpers that create owned state `createX`; use `useX` for access to existing shared state. Choose state lifetime
explicitly, including request isolation for user data rendered on the server.

Component types:

```tsx-sketch
import type { Component, VoidComponent, ParentComponent, FlowComponent } from "solid-js";

type Basic = Component<P>; // no implicit children
type Empty = VoidComponent<P>; // forbids children
type WithChildren = ParentComponent<P>; // optional renderer-neutral Element children
type Flow = FlowComponent<P, C>; // requires children of type C
```

Declare a component as `function Card(props: P) { … }` or `const Card = (props: P) => …`, with its types on the props
parameter and result. Do not annotate the declarator with these types (`const Card: Component<P> = …`), and do not
declare a component with a function expression,
`let` or `var`. A capitalized name makes a module-scope function a component, so name ordinary helpers in lowercase.

## DOM elements, refs, and classes

Use ordinary native HTML and SVG. Preserve SVG spellings such as `viewBox` and `foreignObject`.
`Portal` renders children under `document.body` or its `mount` element with their surrounding owner. The application
root is managed; author components rather than calling `render` or `hydrate`.

### Class composition and dynamic styles

`import { cn } from "karst/catalog"` composes classes: `class={cn("p-4", active() && "bg-primary")}`.
`className` is an input alias for `class`; use one spelling per element.

For dynamic CSS, use Solid style values: `style={{ "background-color": color(), "--gap": "8px" }}`
or `style={makeStyle()}`. Use CSS property names and Solid-compatible values; numbers do not imply px. Call helpers to
use their results; passing the function itself does not invoke it.

### Refs and directives

```tsx-sketch
// Element access
<Button ref={el => (myButton = el)} />

// Directive factory (replaces use:)
<TextField ref={autofocus} />
<Button ref={tooltip({ content: "Save" })} />

// Compose multiple
<Button ref={[autofocus, tooltip({ content: "Save" })]} />
```

Two-phase directive (recommended):

```tsx-sketch
function titleDirective(source) {
  // Setup phase (owned): create primitives.
  let el;
  createEffect(source, value => {
    if (el) el.title = value;
  });
  // Apply phase (unowned): DOM writes only.
  return nextEl => {
    el = nextEl;
    el.title = source();
  };
}
```

### Attributes

```tsx-sketch
<video muted={true} />              // boolean = presence/absence
<video muted={false} />
<some-element enabled="true" />     // when platform requires the string
```

Lowercase HTML attribute names. No `attr:` / `bool:` / `on:` / `oncapture:` namespaces. Event handlers stay camelCase
(`onClick`).

For native listener options, use a ref callback:

```tsx-sketch
const on = (type, handler, options) => el => el.addEventListener(type, handler, options);

<Button ref={on("click", handleClick, { capture: true })} />;
```

### Conditional classes — always use the array/object form

```tsx-sketch
<div class="special" />                                          // static string
<div class={{ active: isActive(), invalid: !valid() }} />     // object: toggle by truthiness
<div class={["special", props.class, { active: isActive() }]} /> // array: merge entries
```

Array entries are always-on (or further nested arrays/objects). Object entries toggle by truthiness. There is no
`classList` prop — the array+object form replaces it.

Compose conditions with the array+object form, in place of string concatenation, template literals and `.join(" ")`.

## Environment variables

Client code reads public values as `import.meta.env.PUBLIC_NAME`, typed `string | undefined`. Only names that start with
`PUBLIC_` are present: a static read of any other name refuses with KST_IMPORT_META_ENV_ACCESS_INVALID, and a computed read of one is `undefined`.
Every browser that loads the app receives these values. Client code has no `process` (KST_CLIENT_READS_PROCESS); a secret stays in
server code, which reads `process.env`
(retrieve `server-operations`). A strict-interpreted module reads no environment variable (KST_STRICT_MODULE_READS_ENV). The user sets
values in the Studio Settings Secrets section; a save applies to the running app without a restart, and open pages show a changed
`PUBLIC_` value without reloading.

## Advanced / escape hatches

Reach for these only when the named situation applies.

```tsx-sketch
// Reactive cleanup inside a computation — runs before the next compute and
// on disposal. For component-level setup-and-teardown, use onSettled and
// return a cleanup. Use onCleanup when cleanup is tied to a reactive run
// or owned helper setup.
onCleanup(() => disposeReactiveResource());

// DOM measurement/binding before user effects; same compute/apply split.
createRenderEffect(() => props.title, value => { el.title = value; });

// Owned helper lifetime. A child root disposes with its parent.
createRoot(dispose => {
  const [count, setCount] = createSignal(0);
  // Retain dispose only if this helper needs earlier explicit teardown.
});

// Capture an active owner for an integration callback; do not reuse disposed owners.
const owner = getOwner();
runWithOwner(owner, () => { /* create owned work */ });

// Wait for a reactive expression to settle (imperative code / tests).
const v = await resolve(() => user());
```

## What changed from 1.x (the AI footgun list)

If your training data is 1.x, these are the corrections.

### Imports moved

- `solid-js/web` → `@solidjs/web`
- `solid-js/store` → `solid-js` (store APIs moved into core)

### Renames

| 1.x | 2.0 |
|---|---|
| `Suspense` | `Loading` |
| `SuspenseList` | `Reveal` |
| `ErrorBoundary` | `Errored` |
| `mergeProps` | `merge` |
| `splitProps` | `omit` |
| `unwrap` | `snapshot` |
| `onMount` | `onSettled` |
| `createSelector` | `createProjection` (or `createStore(fn)`) |
| `equalFn` | `isEqual` |
| `getListener` | `getObserver` |
| `Context.Provider` | `<Context value={...}>` (context value _is_ the provider) |
| `classList={{...}}` | `class={{...}}` (object/array forms) |

### Removed (with replacements)

| Removed | Use instead |
|---|---|
| `batch` | Default microtask batching; `flush()` to apply now |
| `createComputed` | `createMemo` / split `createEffect` / function-form `createSignal` |
| `createResource` | Async computations + `<Loading>` (`createMemo(() => fetchX(id()))`) |
| `startTransition`, `useTransition` | Built-in transitions; `isPending` / `<Loading>` / optimistic APIs |
| `on(...)` helper | Split effects (compute phase = explicit deps) |
| `onError` / `catchError` | `<Errored>` or effect `error` option |
| `produce` | Default — store setters are draft-first |
| `createMutable` / `modifyMutable` | `createStore` with draft setters |
| `from` / `observable` | Async iterables in computations / `createEffect` to push out |
| `Index` | `<For keyed={false}>` |
| `indexArray` | `mapArray` (handles non-keyed too) |
| `use:foo={x}` directives | `ref={foo(x)}` (or array `ref={[a, b(x)]}`) |
| `attr:` / `bool:` namespaces | Standard attribute behavior |
| `on:` / `oncapture:` | `onClick` for Solid events; ref callbacks for native listener opts |
| `resetErrorBoundaries` | Boundaries heal automatically |

### Behavior changes

- **`createEffect` takes `(compute, apply)`.** The single-argument form is an error.
- **Setters queue.** Reads show the new value after the microtask, or `flush()`.
- **Writes belong in event handlers or `onSettled`.** A signal or store write inside a memo, effect compute or component
  body throws in dev, under `untrack` too: the guard follows the owner. `{ ownedWrite: true }` opts in for internal state.
- **Read reactive values in JSX, a memo or `untrack`.** A read at the top of a component body warns.
- **Props are values.** Call accessors at the call site (`<X v={count()} />`) and read `props.name` in the child;
  destructuring reads once and warns.
- **`<For>` callback arguments follow keying.** Default: a plain item and an index accessor. `keyed={false}`: an item
  accessor and a plain index. `keyed={fn}`: both accessors. `<Show>` and `<Match>` function children receive an accessor,
  or the raw value when keyed.
- **Those callback bodies are owners, not tracking scopes.** An accessor read at the top of one freezes at its initial
  value (dev warns `STRICT_READ_UNTRACKED`); read it in JSX, a memo or an effect.
- **Store setters take a draft callback.** Mutate the draft in place. A returned value is shallow (array index-replace,
  object top-level diff), which suits filter and remove; keyed reconcile belongs to projection functions.
- **`undefined` is a real value in `merge`:** it overrides.
- **Async lives in computations.** Return a Promise or AsyncIterable from `createMemo`, `createStore(fn)` or
  `createProjection`; pending reads reach `<Loading>`, and async errors reach `<Errored>` or the effect's `error`.
- **`Loading` covers unresolved branches.** Rendered content stays visible through revalidation; `<Loading on={key}>`
  shows the fallback again on a key change.
- **`isPending` differs from 1.x `.loading`.** It holds while a value change is in flight (an input changed, or
  `affects()` declared one). A bare `refresh()` or poll is silent. A reload that reads as pending is
  `action(function* () { affects(x); yield refresh(x); })()`; a "saving…" affordance is a co-written optimistic flag.
- **`createRoot` is owned by its parent.** `runWithOwner(null, fn)` detaches it.
- **Refs are functions:** `ref={el => ...}`, composed as `ref={[a, b]}`. A bare `let el` is assigned only as the single
  `ref`.
- **Attributes are lowercase:** `tabindex`, `readonly`, `for`. A boolean is presence or absence. Event handlers stay
  camelCase (`onClick`); a function on lowercase `onclick` or `on:click` refuses `KST_LOWERCASE_EVENT_ATTRIBUTE`, whose repair names the
  spelling.
- **Event handlers bind once.** `onClick={cond() ? a : b}` picks at mount; decide inside a stable handler:
  `onClick={e => (cond() ? a : b)(e)}`.
