// A Router action on a project with an explicit `createRouter` table, in Chrome on the browser image. One project, one
// service process, one successor per case:
// - the default (interpreted) client, whose action answers single-flight: the response carries the
//   fresh data and no follow-up read runs;
// - on the default client, two identical reads, a value-role read and an optional call: each takes
//   the action's fresh data, with no follow-up read;
// - on the default client, a read no row binds (a child calls the query its parent passed): the
//   action answers directly, and the list refreshes by its own read;
// - a `"use esm"` client, which names its route in the single-flight request: the response carries the
//   fresh data and no follow-up read runs;
// - a read whose server function loops and awaits inside a `switch`, on the browser server runtime;
// - nested routes that name the same param: the mounted page hands every level's preload the merged
//   params, leaf last, and the host refreshes exactly that key; then a navigation between an
//   action's submit and its response;
// - a route whose optional param the URL omits, whose action still answers single-flight;
// - a CRUD catalog template applied through `application_write`, used through its own form.

import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  ACTIVE_QUERY_KEYS_HEADER,
  decodeActiveQueryKeyRequest,
} from "../../../server-operation/src/query/active-key.js";
import { ensureImage } from "../../src/image.js";
import { CHECKOUT_STARTERS, ensureStarterBundle } from "../../src/starter-bundles.js";
import { openHarness } from "../src/harness.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { expected113 } from "./expected-headers.js";
import { EMPTY_STARTER_PAGE } from "./starter-page.js";

const SCHEMA = `import { collection } from "karst/db";
export const Todo = collection("todo", { title: { type: "text", required: true } });
`;

// The `"use esm"` applications import it on the server, so it is an ES module too (an interpreted
// one refuses KST_EXECUTION_PROFILE_UNSUPPORTED `ownership-overlap`); `addTodoSlowly`'s `setTimeout` also needs ESM.
const OPS = `"use esm";
import { create, find } from "karst/db";
import { GET } from "@solidjs/web/server-functions";

export const listTodos = GET(async (): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return find({ collection: "todo", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
});

export async function addTodo(title: string): Promise<{ id: string }> {
  "use server";
  return create({ collection: "todo", data: { title }, select: { id: true } });
}

export async function addTodoSlowly(title: string): Promise<{ id: string }> {
  "use server";
  await new Promise((resolve) => setTimeout(() => resolve(undefined), 4_000));
  return create({ collection: "todo", data: { title }, select: { id: true } });
}

/** The value a page shows for one route param: which param, and how many rows it saw. */
export const countFor = GET(async (id: string): Promise<string> => {
  "use server";
  const rows = await find({ collection: "todo", select: { id: true }, limit: null });
  return id + ":" + rows.length;
});

export const countAll = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "todo", select: { id: true }, limit: null });
  return String(rows.length);
});

export const countOptional = GET(async (id?: string): Promise<string> => {
  "use server";
  const rows = await find({ collection: "todo", select: { id: true }, limit: null });
  return (id ?? "none") + ":" + rows.length;
});

/** A loop with a switch that awaits: each \`find\` needs the request after the previous await. */
export const tally = GET(async (kinds: string[]): Promise<string> => {
  "use server";
  let text = "";
  for (const kind of kinds) {
    switch (kind) {
      case "rows": {
        const rows = await find({ collection: "todo", select: { id: true }, limit: null });
        text += "rows=" + rows.length + ";";
        break;
      }
      default:
        text += (await Promise.resolve(kind)) + ";";
    }
  }
  return text;
});

/** Fails once a row titled \`title\` exists. */
export const failsOnceAdded = GET(async (title: string): Promise<string> => {
  "use server";
  const rows = await find({ collection: "todo", select: { title: true }, limit: null });
  if (rows.some((row) => row.title === title)) throw new Error("a row titled " + title + " exists");
  return "clear:" + title;
});
`;

/** A page whose second read fails once the action's row exists: the reviewer's case. */
const FAILING_READ_APP = `"use esm";
import { createMemo, createSignal, Errored, For, Loading } from "solid-js";
import { action, createRouter, query, useAction } from "@solidjs/router";
import { addTodo, failsOnceAdded, listTodos } from "./ops";
import "./app.css";

export const todos = query(listTodos, "todos");
export const fails = query(failsOnceAdded, "fails");
export const add = action(addTodo, "add");

export function Todos() {
  const rows = createMemo(() => todos());
  const probe = createMemo(() => fails("boom"));
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return <main>
    <h1 id="label">Failing read</h1>
    <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={async () => {
      setStatus("submitting");
      try { await runAdd(title()); setStatus("committed " + title()); }
      catch (error) { setStatus("failed " + (error instanceof Error ? error.message : "")); }
    }}>Add</button>
    <p id="status">{status()}</p>
    <Errored fallback={() => <p id="probe-error">read failed</p>}>
      <Loading fallback={<p>Loading</p>}><p id="probe">{probe()}</p></Loading>
    </Errored>
    <Loading fallback={<p id="loading">Loading</p>}>
      <ul id="todos"><For each={rows()}>{(row) => <li>{row.title}</li>}</For></ul>
    </Loading>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Todos }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** A page whose read runs server code with a loop and a switch that await. */
const LOOP_APP = `"use esm";
import { createMemo, Loading } from "solid-js";
import { createRouter, query } from "@solidjs/router";
import { tally } from "./ops";
import "./app.css";

export const tallies = query(tally, "tally");

export function Tally() {
  const text = createMemo(() => tallies(["rows", "a", "rows", "b"]));
  return <main>
    <h1 id="label">Tally</h1>
    <Loading fallback={<p>Loading</p>}><p id="tally">{text()}</p></Loading>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Tally }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** The reported failing project: routes and an action, with no directive on the client. */
const flatApp = (
  directive: string,
) => `${directive}import { createMemo, createSignal, For, Loading } from "solid-js";
import { action, createRouter, query, useAction } from "@solidjs/router";
import { addTodo, listTodos } from "./ops";
import "./app.css";

export const todos = query(listTodos, "todos");
export const add = action(addTodo, "add");

export function Todos() {
  const rows = createMemo(() => todos());
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return <main>
    <h1 id="label">Todos</h1>
    <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={async () => {
      setStatus("submitting");
      try { await runAdd(title()); setStatus("committed " + title()); }
      catch (error) { setStatus("failed " + (error instanceof Error ? error.message : "")); }
    }}>Add</button>
    <p id="status">{status()}</p>
    <Loading fallback={<p id="loading">Loading</p>}>
      <ul id="todos"><For each={rows()}>{(row) => <li>{row.title}</li>}</For></ul>
    </Loading>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Todos }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** The add control every default-client page shares. */
const ADD_CONTROL = `<input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={async () => {
      setStatus("submitting");
      try { await runAdd(title()); setStatus("committed " + title()); }
      catch (error) { setStatus("failed " + (error instanceof Error ? error.message : "")); }
    }}>Add</button>
    <p id="status">{status()}</p>`;

/** Every read form on the default client: two identical reads, a value-role read, an optional call. */
const READ_FORMS_APP = `import { createMemo, createSignal, latest, Loading } from "solid-js";
import { action, createRouter, query, useAction } from "@solidjs/router";
import { addTodo, countAll, listTodos } from "./ops";
import "./app.css";

export const todos = query(listTodos, "todos");
export const counts = query(countAll, "count-all");
export const add = action(addTodo, "add");

export function Home() {
  const first = createMemo(() => todos());
  const second = createMemo(() => todos());
  // A value-role read: \`createMemo(counts)\` would pass the memo's previous value, which a
  // zero-parameter query refuses to type, so a library callee passes it instead.
  const total = createMemo(() => latest(counts));
  const optional = createMemo(() => todos?.());
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return <main>
    <h1 id="label">Read forms</h1>
    ${ADD_CONTROL}
    <Loading fallback={<p>Loading</p>}>
      <p id="first">{first().length}</p>
      <p id="second">{second().length}</p>
      <p id="total">{total()}</p>
      <p id="optional">{optional()?.length}</p>
    </Loading>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** A read no row binds: the child calls the query its parent passed as a prop. */
const UNBOUND_APP = `import { createMemo, createSignal, For, Loading } from "solid-js";
import { action, createRouter, query, useAction } from "@solidjs/router";
import { addTodo, listTodos } from "./ops";
import "./app.css";

export const todos = query(listTodos, "todos");
export const add = action(addTodo, "add");

function Rows(props: { read: () => Promise<readonly { id: string; title: string | null }[]> }) {
  const rows = createMemo(() => props.read());
  return <ul id="todos"><For each={rows()}>{(row) => <li>{row.title}</li>}</For></ul>;
}

export function Home() {
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return <main>
    <h1 id="label">Unbound</h1>
    ${ADD_CONTROL}
    <Loading fallback={<p id="loading">Loading</p>}><Rows read={todos} /></Loading>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

const NESTED_APP = `"use esm";
import { createMemo, createSignal, Loading } from "solid-js";
import type { JSX } from "@solidjs/web";
import { action, createRouter, query, useAction, useParams } from "@solidjs/router";
import { addTodo, addTodoSlowly, countFor, countOptional } from "./ops";
import "./app.css";

export const counts = query(countFor, "counts");
export const optionalCounts = query(countOptional, "optional-counts");
export const add = action(addTodo, "add");
export const addSlowly = action(addTodoSlowly, "add-slowly");

export function Home() {
  return <main><a id="to-nested" href="/lists/alpha/items/beta">Open</a></main>;
}

// No component read. The id shown is the params object this level's preload received.
export function List(props: { params: { id?: string }; children?: JSX.Element }) {
  return <main><p id="outer-param">{props.params.id}</p>{props.children}</main>;
}

export function Opt() {
  const params = useParams();
  const count = createMemo(() => optionalCounts(params.id));
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return <section>
    <Loading fallback={<p>Loading</p>}><p id="optional">{count()}</p></Loading>
    <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={async () => {
      const sent = title();
      setStatus("submitting " + sent);
      try { await runAdd(sent); setStatus("committed " + sent); }
      catch (error) { setStatus("failed " + (error instanceof Error ? error.message : "")); }
    }}>Add</button>
    <p id="status">{status()}</p>
  </section>;
}

export function Item() {
  const params = useParams();
  const count = createMemo(() => counts(params.id!));
  const runAdd = useAction(add);
  const runAddSlowly = useAction(addSlowly);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return <section>
    <Loading fallback={<p>Loading</p>}><p id="inner">{count()}</p></Loading>
    <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={async () => {
      const sent = title();
      setStatus("submitting " + sent);
      try { await runAdd(sent); setStatus("committed " + sent); }
      catch (error) { setStatus("failed " + (error instanceof Error ? error.message : "")); }
    }}>Add</button>
    <button id="add-slowly" onClick={async () => {
      const sent = title();
      setStatus("submitting " + sent);
      try { await runAddSlowly(sent); setStatus("committed " + sent); }
      catch (error) { setStatus("failed " + (error instanceof Error ? error.message : "")); }
    }}>Add slowly</button>
    <a id="to-gamma" href="/lists/alpha/items/gamma">Gamma</a>
    <a id="to-opt" href="/opt">Optional</a>
    <p id="status">{status()}</p>
  </section>;
}

const Router = createRouter({ routes: [
  { path: "/", component: Home },
  { path: "/lists/:id", component: List, preload: ({ params }) => counts(params.id!), children: [
    { path: "/items/:id", component: Item, preload: ({ params }) => counts(params.id!) },
  ] },
  { path: "/opt/:id?", component: Opt, preload: ({ params }) => optionalCounts(params.id) },
] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

interface ServerExchange {
  readonly method: string;
  readonly singleFlight: boolean;
  readonly activeKeys: string | null;
  readonly status: number;
  /** The response carried flight data. */
  readonly answeredFlight: boolean;
  readonly body: string;
}

/** The opening app: the empty starter's home page in an explicit table. */
const OPENING_APP = `import { createRouter } from "@solidjs/router";
import Home from "./home";
import "./app.css";

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** The one starter the journey serves, and so the one its start names. */
const TABLE_STARTER = "router-action-table";

/**
 * The bundle of a starter that opens on `OPENING_APP`. The empty starter opens as file pages, which
 * an explicit table in `src/app.tsx` competes with, and a workspace override cannot delete its
 * Router module; a starter outside the file-pages set gets no `routing`.
 */
async function explicitTableStarter(image: Awaited<ReturnType<typeof ensureImage>>) {
  const starters = await mkdtemp(join(tmpdir(), "karst-router-action-starter-"));
  try {
    const source = join(starters, TABLE_STARTER, "src");
    await mkdir(source, { recursive: true });
    await cp(join(CHECKOUT_STARTERS, "empty/src/app.css"), join(source, "app.css"));
    await cp(join(CHECKOUT_STARTERS, "empty/src/routes/index.tsx"), join(source, "home.tsx"));
    await writeFile(join(source, "app.tsx"), OPENING_APP);
    await writeFile(
      join(starters, TABLE_STARTER, "starter.json"),
      JSON.stringify({ title: "Router action table", description: "The journey's opening." }),
    );
    return (await ensureStarterBundle(image, TABLE_STARTER, starters)).dir;
  } finally {
    await rm(starters, { recursive: true, force: true });
  }
}

function sources(app: string) {
  return [
    { path: "src/schema.ts", source: SCHEMA },
    { path: "src/ops.ts", source: OPS },
    { path: "src/app.tsx", source: app },
  ];
}

it("publishes and runs routes with an action on either client, and a CRUD template", async () => {
  const image = await ensureImage();
  const driver = await bundleAgentDriver();
  const harness = await openHarness({
    expected: expected113,
    image: true,
    starterBundles: new Map([[TABLE_STARTER, await explicitTableStarter(image)]]),
  });
  const page = harness.page;
  // Every `/_server` exchange on the preview origin, in response order.
  const exchanges: ServerExchange[] = [];
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (url.origin !== harness.origins.preview) return;
    if (url.pathname !== "/_server" && !url.pathname.startsWith("/_server/")) return;
    const sent = await response
      .request()
      .allHeaders()
      .catch(() => ({}) as Record<string, string>);
    exchanges.push({
      method: response.request().method(),
      singleFlight: sent["x-single-flight"] !== undefined,
      activeKeys: sent[ACTIVE_QUERY_KEYS_HEADER.toLowerCase()] ?? null,
      status: response.status(),
      answeredFlight: response.headers()["x-single-flight"] !== undefined,
      body: await response.text().catch(() => ""),
    });
  });
  const preview = () => page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
  const edit = <T>(input: unknown) => harness.run<T>("phase-c-c4-edit.js", input);
  /** The release the preview runs; null before an application mounts. */
  const running = () =>
    preview()
      .locator("[data-project-application]")
      .first()
      .getAttribute("data-project-version", { timeout: 1_000 })
      .catch(() => null);
  /**
   * Saves `app` and waits until the preview runs its release. A write returns at acceptance, before
   * delivery; text the predecessor also shows does not tell the two apart, and input typed before
   * the successor applies is lost to its state reset (KST_SIGNAL_STATE_REINITIALIZED).
   */
  const write = async (app: string, step: string) => {
    const before = await running();
    const row = await edit<{ outcome: string; codes: string[] }>({
      action: "write",
      files: sources(app),
    });
    expect(row.outcome, `${step}: ${JSON.stringify(row)}`).toBe("accepted");
    await expect
      .poll(running, { timeout: 180_000, message: `${step}: the preview runs its release` })
      .not.toBe(before);
  };
  const add = async (title: string, control = "#add") => {
    await preview().locator("#title").fill(title);
    await preview().locator(control).click();
  };
  const committed = (title: string) =>
    preview()
      .locator("#status", { hasText: `committed ${title}` })
      .waitFor({ state: "visible", timeout: 90_000 });
  let started = false;
  try {
    const sandbox = await (await page.waitForSelector("iframe#sandbox")).contentFrame();
    if (sandbox === null) throw new Error("the sandbox frame is unavailable");
    await (
      await page.waitForSelector("iframe#sandbox")
    ).evaluate((element) => {
      element.style.width = "1000px";
      element.style.height = "680px";
    });
    await sandbox.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
    await edit({
      action: "start",
      starter: TABLE_STARTER,
      imageVersion: image.boot.version,
      previewOrigin: harness.origins.preview,
      driver,
    });
    started = true;
    await preview().locator(EMPTY_STARTER_PAGE).waitFor({ timeout: 180_000 });

    // The default client: the reported project publishes, and the action's response carries the
    // fresh rows, so no read follows.
    await write(flatApp(""), "default client");
    await preview().getByText("Todos", { exact: true }).waitFor({ timeout: 180_000 });
    // Helm starts closed in a fresh tab, leaving the narrow preview to the application.
    await preview()
      .locator('[data-helm-shell][data-state="closed"]')
      .waitFor({ state: "attached", timeout: 60_000 });
    /**
     * One action's exchanges: one single-flight POST that carries `token`, and no read after it
     * except of a key in `rereads`. A page's opening read may land after `since`, before the POST.
     */
    const singleFlight = async (token: string, since: number, rereads: readonly string[] = []) => {
      const rows = exchanges.slice(since);
      const posts = rows.filter((row) => row.method === "POST");
      expect(posts, JSON.stringify(rows)).toHaveLength(1);
      const post = posts[0]!;
      expect(
        rows
          .slice(rows.indexOf(post) + 1)
          .filter((row) => !rereads.some((key) => row.body.includes(`"queryKey":"${key}"`))),
        JSON.stringify(rows),
      ).toEqual([]);
      expect(post).toMatchObject({ singleFlight: true, status: 200 });
      const keys = decodeActiveQueryKeyRequest(post.activeKeys);
      if (!keys.ok) throw new Error(`no active keys: ${JSON.stringify(post)}`);
      expect(keys.request.matches.at(-1)?.routeId).toBe(keys.request.leafRouteId);
      expect(keys.request.keys.length).toBeGreaterThan(0);
      expect(post.body).toContain(token);
      return post;
    };
    await preview().locator("#todos").waitFor({ state: "attached", timeout: 90_000 });
    const interpretedToken = `interpreted-${globalThis.crypto.randomUUID()}`;
    const beforeInterpreted = exchanges.length;
    await add(interpretedToken);
    await committed(interpretedToken);
    await preview()
      .locator("#todos li", { hasText: interpretedToken })
      .waitFor({ state: "visible", timeout: 90_000 });
    await singleFlight(interpretedToken, beforeInterpreted);

    // Every read form on the default client takes the action's fresh data, with no follow-up read.
    await write(READ_FORMS_APP, "read forms");
    await preview().locator("#total", { hasText: /^\d+$/u }).waitFor({ timeout: 180_000 });
    const rowsBefore = Number(await preview().locator("#total").textContent());
    const formsToken = `forms-${globalThis.crypto.randomUUID()}`;
    const beforeForms = exchanges.length;
    await add(formsToken);
    await committed(formsToken);
    for (const id of ["#first", "#second", "#total", "#optional"]) {
      await preview()
        .locator(id, { hasText: new RegExp(`^${rowsBefore + 1}$`, "u") })
        .waitFor({ timeout: 90_000 });
    }
    // Two more reads of `todos[]` follow, as on the compiled client: a site that shares its key
    // with another site reads again after the flight. `count-all[]` is not read again.
    const forms = await singleFlight(formsToken, beforeForms, ["todos[]"]);
    expect(decodeActiveQueryKeyRequest(forms.activeKeys)).toMatchObject({
      ok: true,
      request: { keys: { length: 4 } },
    });
    expect(Object.values(JSON.parse(forms.body).data)).toContain(String(rowsBefore + 1));

    // A read no row binds: the action answers directly, and the list comes from a read after it.
    await write(UNBOUND_APP, "unbound read");
    await preview()
      .locator("#todos li", { hasText: formsToken })
      .waitFor({ state: "visible", timeout: 180_000 });
    const directToken = `direct-${globalThis.crypto.randomUUID()}`;
    const beforeDirect = exchanges.length;
    await add(directToken);
    await committed(directToken);
    await preview()
      .locator("#todos li", { hasText: directToken })
      .waitFor({ state: "visible", timeout: 90_000 });
    const direct = exchanges.slice(beforeDirect);
    const directPost = direct.find((row) => row.method === "POST");
    expect(directPost, JSON.stringify(direct)).toMatchObject({
      singleFlight: false,
      activeKeys: null,
      status: 200,
    });
    // The action's answer holds no read; the list came from a read after it.
    expect(directPost!.body).not.toContain(directToken);
    const directAnswered = direct.indexOf(directPost!);
    expect(
      direct
        .slice(directAnswered + 1)
        .some((row) => row.method === "GET" && row.body.includes(directToken)),
      JSON.stringify(direct),
    ).toBe(true);

    // The ESM client: the response carries the fresh rows, so no read follows.
    await write(flatApp('"use esm";\n'), "esm client");
    await preview()
      .locator("#todos li", { hasText: directToken })
      .waitFor({ state: "visible", timeout: 180_000 });
    const flightToken = `flight-${globalThis.crypto.randomUUID()}`;
    const beforeFlight = exchanges.length;
    await add(flightToken);
    await committed(flightToken);
    await preview()
      .locator("#todos li", { hasText: flightToken })
      .waitFor({ state: "visible", timeout: 90_000 });
    await singleFlight(flightToken, beforeFlight);

    // Server code that loops and awaits inside a switch keeps its request after every await: each
    // `find` reads through it, so a lost request would fail the read.
    await write(LOOP_APP, "loop and switch");
    await preview()
      .locator("#tally", { hasText: /^rows=(\d+);a;rows=\1;b;$/u })
      .waitFor({ timeout: 180_000 });

    // A read that fails once the action's row exists: the write committed, so the action succeeds
    // with its result alone, the page reads again, and only the failing read shows its failure.
    await write(FAILING_READ_APP, "failing read");
    await preview()
      .locator("#probe", { hasText: "clear:boom" })
      .waitFor({ state: "visible", timeout: 180_000 });
    await preview()
      .locator("#todos li", { hasText: flightToken })
      .waitFor({ state: "visible", timeout: 90_000 });
    const beforeFailing = exchanges.length;
    await add("boom");
    await committed("boom");
    await preview()
      .locator("#todos li", { hasText: /^boom$/u })
      .waitFor({ state: "visible", timeout: 90_000 });
    // The failing read is read again and fails on its own read, not as the action's answer.
    await expect
      .poll(
        () =>
          exchanges
            .slice(beforeFailing)
            .some(
              (row) =>
                row.method === "GET" &&
                row.status === 400 &&
                row.body.includes("KST_UNCAUGHT_THROW"),
            ),
        { timeout: 90_000 },
      )
      .toBe(true);
    expect(
      await preview()
        .locator("#todos li", { hasText: /^boom$/u })
        .count(),
    ).toBe(1);
    expect(await preview().locator("#status").textContent()).toBe("committed boom");
    const failing = exchanges.slice(beforeFailing);
    const failingPosts = failing.filter((row) => row.method === "POST");
    expect(failingPosts, JSON.stringify(failing)).toHaveLength(1);
    expect(failingPosts[0]).toMatchObject({
      singleFlight: true,
      answeredFlight: false,
      status: 200,
    });
    // The list came from a read after the answer.
    expect(
      failing
        .slice(failing.indexOf(failingPosts[0]!) + 1)
        .some((row) => row.method === "GET" && row.body.includes('"boom"')),
      JSON.stringify(failing),
    ).toBe(true);

    // Nested routes naming the same param: Router hands every mounted level the merged params, leaf
    // last, so the list level's preload reads "beta" too.
    await write(NESTED_APP, "nested routes");
    await preview().locator("#to-nested").click({ timeout: 180_000 });
    await preview()
      .locator("#inner", { hasText: /^beta:/u })
      .waitFor({ timeout: 90_000 });
    expect(await preview().locator("#outer-param").textContent()).toBe("beta");
    const startingRows = Number((await preview().locator("#inner").textContent())!.split(":")[1]);
    const nestedToken = `nested-${globalThis.crypto.randomUUID()}`;
    const beforeNested = exchanges.length;
    await add(nestedToken);
    await committed(nestedToken);
    await preview()
      .locator("#inner", { hasText: `beta:${startingRows + 1}` })
      .waitFor({ timeout: 90_000 });
    const nested = exchanges.slice(beforeNested);
    expect(nested.map((row) => row.method)).toEqual(["POST"]);
    const nestedKeys = decodeActiveQueryKeyRequest(nested[0]!.activeKeys);
    if (!nestedKeys.ok) throw new Error(`no active keys: ${JSON.stringify(nested[0])}`);
    // The request names each level's own match, root to leaf; the host merges them as Router does.
    expect(nestedKeys.request.matches.map((row) => row.params.id).filter(Boolean)).toEqual([
      "alpha",
      "beta",
    ]);
    // Exactly the key the mounted page reads: both preloads and the leaf's component read "beta".
    expect(JSON.parse(nested[0]!.body).data).toEqual({
      'counts["beta"]': `beta:${startingRows + 1}`,
    });

    // A navigation between submit and response: the response names the route it was sent from, and
    // its data lands under that route's keys, so the page shows the route it navigated to.
    const raceToken = `race-${globalThis.crypto.randomUUID()}`;
    const beforeRace = exchanges.length;
    const posted = page.waitForRequest(
      (request) =>
        request.method() === "POST" && new URL(request.url()).pathname.startsWith("/_server"),
    );
    await add(raceToken, "#add-slowly");
    await posted;
    await preview().locator("#to-gamma").click();
    await preview()
      .locator("#inner", { hasText: /^gamma:/u })
      .waitFor({ timeout: 90_000 });
    // The action's delay outlasts the navigation, so this is the race and not a settled action.
    expect(exchanges.slice(beforeRace).some((row) => row.method === "POST")).toBe(false);
    await expect
      .poll(() => exchanges.slice(beforeRace).some((row) => row.method === "POST"), {
        timeout: 90_000,
      })
      .toBe(true);
    const raced = exchanges.slice(beforeRace).find((row) => row.method === "POST")!;
    const racedKeys = decodeActiveQueryKeyRequest(raced.activeKeys);
    if (!racedKeys.ok) throw new Error(`no active keys: ${JSON.stringify(raced)}`);
    expect(racedKeys.request.matches.map((row) => row.params.id).filter(Boolean)).toEqual([
      "alpha",
      "beta",
    ]);
    expect(JSON.parse(raced.body).data).toEqual({
      'counts["beta"]': `beta:${startingRows + 2}`,
    });
    // The gamma page ends on gamma, with the committed count; beta's data never lands on it.
    await preview()
      .locator("#inner", { hasText: `gamma:${startingRows + 2}` })
      .waitFor({ timeout: 90_000 });
    expect(await preview().locator("#inner").textContent()).toBe(`gamma:${startingRows + 2}`);

    // An optional param the URL omits: the preload reads it as undefined, and the action answers
    // single-flight with that read's fresh value.
    await preview().locator("#to-opt").click();
    await preview()
      .locator("#optional", { hasText: `none:${startingRows + 2}` })
      .waitFor({ timeout: 90_000 });
    const optionalToken = `optional-${globalThis.crypto.randomUUID()}`;
    const beforeOptional = exchanges.length;
    await add(optionalToken);
    await committed(optionalToken);
    await preview()
      .locator("#optional", { hasText: `none:${startingRows + 3}` })
      .waitFor({ timeout: 90_000 });
    const optional = exchanges.slice(beforeOptional);
    expect(optional.map((row) => row.method)).toEqual(["POST"]);
    expect(optional[0]).toMatchObject({ singleFlight: true, status: 200 });
    expect(Object.values(JSON.parse(optional[0]!.body).data)).toEqual([`none:${startingRows + 3}`]);

    // A CRUD template: it publishes and its form writes a row.
    const crud = await edit<{ status?: string; outcome?: string }>({
      action: "tool",
      tool: "application_write",
      toolArguments: {
        operations: [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            params: {
              collection: "recipe",
              fields: [{ name: "name", type: "text", required: true }],
              titleField: "name",
              withRemove: true,
              withRecordPage: true,
            },
            placements: {
              main: { kind: "route", path: "src/Recipes.tsx", routePath: "/recipes" },
              record: { kind: "route", path: "src/Recipe.tsx", routePath: "/recipes/:id" },
            },
          },
        ],
        metadata: { title: "Recipes", description: "A recipe collection." },
      },
    });
    expect(crud.status, JSON.stringify(crud)).toBe("saved");
    await preview().getByRole("link", { name: "Recipes" }).click({ timeout: 180_000 });
    const recipeToken = `recipe-${globalThis.crypto.randomUUID()}`;
    // The page head's New button opens the create dialog.
    await preview().getByRole("button", { name: "New", exact: true }).click({ timeout: 90_000 });
    const dialog = preview().getByRole("dialog");
    await dialog.getByLabel(/name/iu).first().fill(recipeToken);
    await dialog.getByRole("button", { name: /^create$/iu }).click();
    await preview().getByText(recipeToken).first().waitFor({ timeout: 90_000 });
  } catch (error) {
    console.error(
      "ROUTER_ACTION_JOURNEY_FAILURE",
      JSON.stringify({
        error: error instanceof Error ? error.stack : String(error),
        exchanges: exchanges.slice(-8).map((row) => ({ ...row, body: row.body.slice(0, 600) })),
        text: await preview()
          .locator("body")
          .innerText({ timeout: 1_000 })
          .catch(() => null),
        log: harness.log.slice(-40),
      }),
    );
    throw error;
  } finally {
    try {
      if (started) expect(await edit({ action: "stop" })).toEqual({ stopped: true });
    } finally {
      await harness.close();
    }
  }
}, 600_000);
