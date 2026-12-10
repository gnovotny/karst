/**
 * The repository's one installed-release proof. Runs only under INSTALLED_PROOF=1 (CI job
 * `installed-proof`); both Vitest lanes collect and skip it. Every other product journey runs on
 * the checkout project service.
 *
 * One journey: `karst create` from the packed HEAD release (pnpm, the default manager), the
 * installed `karst agent` -> Pi -> production pi-mcp-extension authoring a `karst/catalog`
 * Dialog through a scripted Responses provider after composed read-only Codemode inspection,
 * direct working-draft edit/accept, admission and publication by the installed
 * checker/bundler, Chrome observing the Dialog in the normal document DOM, and an installed service
 * restart that keeps the accepted and published state, then the project's own `build` script
 * (collection types, Vite with the Solid and Tailwind plugins). The service
 * always runs with the checkout read-denied. It also owns the installed-artifact receipts: release
 * metadata, the pnpm lock entry for the packed archive, and the installed Solid graph versions.
 *
 * SSR qualification adds three SSR journeys on fresh
 * projects of the same release: the `delivery.ssr` setting lifecycle (omitted, false, true with
 * a configuration successor, false again) with hydration and a live edit in Chrome; a database
 * project whose query value is server-rendered, hydrated without refetch and refreshed after an
 * optimistic action, across a restart; and the pre-render failure document for a managed action during
 * render, reloading onto the fixed release, whose failed fragment recovers in the browser.
 *
 * Streamed-navigation qualification runs the nested-route fixture on one
 * SSR project: streamed navigation with shared layouts, supersession of held work, route-dependent
 * actions, queries and refresh, authored pending/error surfaces, exact recovery, the promotion
 * handoff and a restart, then the same authored bytes on a fresh CSR project. The server-owned-Frames route case
 * now runs as a levelled document.
 */
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Browser, Page, Route } from "playwright";

import type { inspectControlServer } from "../src/project/control-client.js";
import type { InstalledRelease } from "./helpers/installed-release.js";
import { streamMuxOpensOf } from "../../browser-shell/test/helpers/stream-mux-observer.js";

const ENABLED = process.env.INSTALLED_PROOF === "1";
const execFile = promisify(execFileCallback);
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const FULL_COMMIT = /^[0-9a-f]{40}$/u;
const KARST_DEPENDENCY = "file:.karst-release/karst.tgz";
/** The empty starter's home page; its `src/app.tsx` renders the file-pages Router. */
const HOME_PAGE_PATH = "src/routes/index.tsx";
const STARTER_HOME =
  'export default function Home() {\n  return <main class="min-h-screen" />;\n}\n';
const DIALOG_HOME = `import { Button, Dialog, DialogContent, DialogTrigger } from "karst/catalog";

export default function Home() {
  return (
    <Dialog>
      <DialogTrigger as={Button}>Open accepted</DialogTrigger>
      <DialogContent>Accepted Dialog</DialogContent>
    </Dialog>
  );
}
`;
/** This journey selects Patch plus Source Edit with drafts and explicit confirmations. */
const SCRIPTED_DRAFT_TOOLS = Object.freeze([
  "accept_draft",
  "application_read",
  "application_write",
  "apply_patch",
  "assembly_list",
  "assembly_read",
  "cleanup_database",
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
  "dependency_add",
  "dependency_remove",
  "dependency_update",
  "discard_draft",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_programs",
  "recover_write",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "set_program_profile",
  "source_edit",
  "source_list",
  "source_read",
  "source_search",
  "template_instance_list",
  "template_instance_read",
  "template_read",
  "template_search",
  "update_history",
  "update_plan",
  "view_revision",
] as const);
const AGENT_PROMPT =
  "Compose attached Karst reads with Codemode, then directly add and accept the catalog Dialog with the scripted approval. Stop afterwards.";
const AGENT_FINAL_TEXT = "Installed catalog Dialog journey complete.";
const PROVIDER_SECRET_NAMES = Object.freeze([
  "AI_GATEWAY_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "DEEPSEEK_API_KEY",
  "FIREWORKS_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "TOGETHER_API_KEY",
  "XAI_API_KEY",
] as const);

type InstalledProject = Readonly<{ projectPath: string; localBin: string }>;
type ServedReceipt = Readonly<{
  head: Readonly<{ sessionId: string; walEpoch: string; seq: number; projectId: string }>;
  publicationRef: string;
  versionId: string;
}>;
type InstalledRunning = Readonly<{
  child: { readonly pid?: number };
  project: InstalledProject;
  browserUrl: string;
  checkoutDenial: { readonly outcome: string } | null;
  opening: Readonly<{ receipt: ServedReceipt }>;
  log(): string;
}>;
type SourceFile = Readonly<{ path: string; source: string }>;
type Published = Readonly<{
  versionId: string;
  publicationRef: string;
  revisionDigest: string;
  stylesheetDigest: string;
  revisionBytes: Buffer;
  moduleBytes: Buffer;
  stylesheetBytes: Buffer;
}>;
type ServedEcosystem = Readonly<{ candidate: unknown; servedBytes: Buffer }>;
type StoredPublication = Readonly<{ receipt: unknown; material: { files: readonly unknown[] } }>;
interface InstalledHarness {
  startInstalledProjectService(input: {
    project: InstalledProject;
    repositoryRoot: string;
    denyCheckout: true;
    startupTimeoutMs?: number;
  }): Promise<InstalledRunning>;
  stopInstalledProjectService(running: InstalledRunning): Promise<void>;
  fetchPublishedProject(browserUrl: string): Promise<Published>;
  servedEcosystemModule(
    project: InstalledProject,
    browserUrl: string,
    published: Published,
  ): Promise<ServedEcosystem>;
  readInstalledPublications(
    projectPath: string,
    accepted: readonly Pick<ServedReceipt, "head" | "publicationRef">[],
  ): Promise<readonly StoredPublication[]>;
  assertEcosystemPublicationBytes(
    input: ServedEcosystem & {
      receipt: unknown;
      files: readonly unknown[];
      expectedSpecifiers: readonly string[];
    },
  ): Readonly<{ specifiers: readonly string[] }>;
  installedProjectProofFixture(kind: "database" | "no-database-server"): Readonly<{
    sources: readonly SourceFile[];
  }>;
  advanceInstalledRevision(
    running: InstalledRunning,
    prior: ServedReceipt,
    name: string,
    sources: readonly SourceFile[],
    deadline?: number,
  ): Promise<ServedReceipt>;
  writeInstalledProjectDelivery(projectPath: string, delivery: unknown): Promise<unknown>;
}

function spawnEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  // The test lanes select `direct`; the installed release runs its own default (`worker`).
  delete env.KARST_BOUNDARY_MODE;
  delete env.npm_config_registry;
  delete env.NPM_CONFIG_REGISTRY;
  return env;
}

/**
 * Whether a process at or under `root` runs a thread named `name`: Node gives a Worker's `name`
 * to its OS thread, and the service names its authoring Worker `karst-authoring`.
 */
async function processTreeHasThread(root: number, name: string): Promise<boolean> {
  const parents = new Map<number, number>();
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    const stat = await readFile(`/proc/${entry}/stat`, "utf8").catch(() => undefined);
    // `pid (comm) state ppid ...`: comm may hold spaces, so read after its last ')'.
    const ppid =
      stat === undefined ? NaN : Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    if (Number.isSafeInteger(ppid)) parents.set(Number(entry), ppid);
  }
  const tree = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of parents)
      if (tree.has(ppid) && !tree.has(pid)) {
        tree.add(pid);
        grew = true;
      }
  }
  for (const pid of tree) {
    const tasks = await readdir(`/proc/${pid}/task`).catch(() => [] as string[]);
    for (const task of tasks) {
      const comm = await readFile(`/proc/${pid}/task/${task}/comm`, "utf8").catch(() => "");
      if (comm.trim() === name) return true;
    }
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha512(bytes: Buffer): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

async function installedPackageVersion(projectPath: string, name: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(join(projectPath, "node_modules", ...name.split("/"), "package.json"), "utf8"),
  ) as { readonly name?: string; readonly version?: string };
  expect(manifest.name).toBe(name);
  if (typeof manifest.version !== "string") throw new Error(`installed ${name} has no version`);
  return manifest.version;
}

// ── SSR qualification: authored sources ─────────────────────────────────────────────────────

/**
 * An editable input, a callback and a module-scope probe. The probe appends to `marker` through
 * the test's {@link startFileProbe} only where there is no `document`, i.e. when the SSR render
 * worker evaluates the UI module; browsers skip it. Client code has no `process` (KST_CLIENT_READS_PROCESS), so the
 * probe is an ordinary `fetch`. An absent marker proves no authored server UI ran; its presence is
 * the positive control. Emitted module scope is evaluated lazily on first use, so `App` reads
 * `probe`.
 */
function settingApp(label: string, marker: string, fileProbe: string): string {
  return `import { createSignal } from "solid-js";
import "./app.css";

if (typeof document === "undefined")
  fetch(${JSON.stringify(fileProbe)} + "/append?path=" + encodeURIComponent(${JSON.stringify(marker)}) + "&text=" + encodeURIComponent("ui module scope evaluated\\n"));
const probe = "module-scope";

export function Editor() {
  const [draft, setDraft] = createSignal("draft");
  return (
    <label>
      <input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <output id="echo">{draft()}</output>
    </label>
  );
}

export default function App() {
  const [count, setCount] = createSignal(0);
  return (
    <section data-probe={probe}>
      <h1 id="label">${label}</h1>
      <Editor />
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <em id="count">{count()}</em>
    </section>
  );
}
`;
}

/**
 * Reads and writes over the database fixture's `todo` collection. Another module's `query(...)` reads
 * `listTodos`, so it is a `GET(...)` definition (data.md, KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION).
 */
const TODO_OPERATIONS: SourceFile = Object.freeze({
  path: "src/todos.ts",
  source: `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export const listTodos = GET(async (): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return find({ collection: "todo", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
});

export async function addTodo(title: string): Promise<{ id: string }> {
  "use server";
  return create({ collection: "todo", data: { title }, select: { id: true } });
}
`,
});

/** A Router-less app: the generated root renders it on every path. */
const ROUTERLESS_APP =
  'import "./app.css";\n\nexport default function App() {\n  return <main class="grid min-h-screen place-items-center text-8xl font-bold">BLANK</main>;\n}\n';

/** A page that uses no server module, so a later edit makes the first use of one. */
const OPENING_PAGE: SourceFile = Object.freeze({ path: "src/app.tsx", source: ROUTERLESS_APP });

/** A live query rendered through the managed optimistic view, and an optimistic action. */
const TODO_APP: SourceFile = Object.freeze({
  path: "src/app.tsx",
  source: `import { createSignal, For, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { addTodo, listTodos } from "./todos";
import "./app.css";

const todos = withLiveRefresh(query(listTodos, "todos"));
export const add = withOptimism(action(addTodo, "add"), { updates: [
  { query: todos, args: (_args) => [], predict: ([title]) => [
    { op: "insert", row: { title }, resultKey: (result) => result.id },
  ] },
] });

export function Todos() {
  const rows = createOptimisticView(todos, () => [], { key: "id" });
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return (
    <div>
      <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
      <button id="add" onClick={async () => {
        setStatus("submitting");
        try {
          await runAdd(title());
          setStatus("committed");
        } catch (error) {
          setStatus(error instanceof Error ? error.message : "failed");
        }
      }}>Add</button>
      <p id="status">{status()}</p>
      <Loading fallback={<p id="loading">Loading</p>}>
        <p id="pending">{String(rows.pending().length)}</p>
        <ul id="todos">
          <For each={rows.rows()} keyed={(row) => row.key}>
            {(row) => <li data-provisional={String((typeof row === "function" ? row() : row).provisional)}>{(typeof row === "function" ? row() : row).data.title}</li>}
          </For>
        </ul>
      </Loading>
    </div>
  );
}

export default function App() {
  return <section><h1 id="label">Todos</h1><Todos /></section>;
}
`,
});

const VISIT_OPERATIONS: SourceFile = Object.freeze({
  path: "src/visits.ts",
  source: `export async function recordVisit(label: string): Promise<string> {
  "use server";
  return label;
}
`,
});

/** Invokes a managed action while rendering: SSR must refuse it (KST_ACTION_DURING_RENDER) with the pre-render failure document. */
const REFUSED_RENDER_APP: SourceFile = Object.freeze({
  path: "src/app.tsx",
  source: `import { action } from "@solidjs/router";
import { recordVisit } from "./visits";
import "./app.css";

const record = action(recordVisit, "record");

export default function App() {
  void record("render");
  return <section><h1 id="label">Refused render</h1></section>;
}
`,
});

/**
 * The fix moves the action into an event handler (KST_ACTION_DURING_RENDER's repair) and adds a section that fails
 * only on the server and recovers in the browser.
 */
const RECOVERED_APP: SourceFile = Object.freeze({
  path: "src/app.tsx",
  source: `import { createMemo, Loading } from "solid-js";
import { action } from "@solidjs/router";
import { recordVisit } from "./visits";
import "./app.css";

const record = action(recordVisit, "record");

export function Flaky() {
  const value = createMemo(async () => {
    await Promise.resolve();
    if (typeof document === "undefined") throw new Error("server fragment failed");
    return "fresh";
  });
  return <p id="flaky">{value()}</p>;
}

export default function App() {
  return (
    <section>
      <h1 id="label">Recovered render</h1>
      <button id="visit" onClick={() => void record("click")}>visit</button>
      <Loading fallback={<i id="wait">wait</i>}><Flaky /></Loading>
    </section>
  );
}
`,
});

// ── Admitted server-owned Frames: authored sources ─────────────────────────────────────────

const S4_SERVER_SENTINEL = "S4_SERVER_IMPL_SENTINEL";

function s4Sources(valuePath: string, label: string, styleClass = ""): readonly SourceFile[] {
  return Object.freeze([
    Object.freeze({
      path: "src/s4-operations.ts",
      source: `import { GET } from "@solidjs/web/server-functions";

export const readValue = GET(async (_refreshProbe: string): Promise<string> => {
  "use server";
  const fs = (globalThis as { process?: { getBuiltinModule(id: string): unknown } }).process
    ?.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: string): string };
  return fs.readFileSync(${JSON.stringify(valuePath)}, "utf8").trim();
});

export async function writeValue(value: string): Promise<string> {
  "use server";
  const fs = (globalThis as { process?: { getBuiltinModule(id: string): unknown } }).process
    ?.getBuiltinModule("node:fs") as { writeFileSync(path: string, text: string): void };
  fs.writeFileSync(${JSON.stringify(valuePath)}, value + "\\n");
  return value;
}
`,
    }),
    Object.freeze({
      path: "src/s4-server.tsx",
      source: `export function Summary() {
  return <section class="${styleClass}" data-server-owner="${S4_SERVER_SENTINEL}">
    <h1 id="label">${label}</h1><p id="server-value">server ${label}</p>
  </section>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-editor.tsx",
      source: `import { createSignal } from "solid-js";
import { action, query, revalidate, useAction } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { readValue, writeValue } from "./s4-operations";

const value = withLiveRefresh(query(readValue, "s4-value"));
const write = action(writeValue, "s4-write");

export function Editor() {
  const [draft, setDraft] = createSignal("draft");
  const [result, setResult] = createSignal("idle");
  const [queryResult, setQueryResult] = createSignal("idle");
  const run = useAction(write);
  return <section id="island">
    <input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
    <output id="echo">{draft()}</output>
    <output id="query-value">{value("initial")}</output>
    <output id="action-result">{result()}</output>
    <output id="query-result">{queryResult()}</output>
    <button id="save" onClick={() => { void run(draft()).then(() => setResult("committed"),
      () => setResult("failed")); }}>save</button>
    <button id="refresh-query" onClick={() => {
      revalidate(value.key);
      void Promise.resolve(value("refresh-probe")).then(() => setQueryResult("refreshed"),
        () => setQueryResult("failed"));
    }}>refresh</button>
  </section>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-browser-only.tsx",
      source: `export function BrowserOnly() {
  return <p id="browser-only">{document.title}</p>;
}
`,
    }),
    Object.freeze({
      path: "src/app.tsx",
      source: `import { Summary } from "./s4-server";
import { Editor } from "./s4-editor";
import { BrowserOnly } from "./s4-browser-only";
import "./app.css";

export default function App() {
  return <main><Summary /><Editor /><BrowserOnly /></main>;
}
`,
    }),
  ]);
}

function s4DatabaseSources(label: string): readonly SourceFile[] {
  return Object.freeze([
    Object.freeze({
      path: "src/s4-server.tsx",
      source: `export function Summary() {
  return <section data-server-owner="${S4_SERVER_SENTINEL}"><h1 id="label">${label}</h1></section>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-todos.tsx",
      source: `import { createSignal, For, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { createOptimisticView, withLiveRefresh } from "karst/reactive-data";
import { addTodo, listTodos } from "./todos";

const todos = withLiveRefresh(query(listTodos, "s4-recovery-todos"));
const add = action(addTodo, "s4-recovery-add");

export function Todos() {
  const rows = createOptimisticView(todos, () => [], { key: "id" });
  const [title, setTitle] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  const run = useAction(add);
  return <section id="island">
    <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <button id="add" onClick={() => { void run(title()).then(() => setStatus("committed"),
      () => setStatus("failed")); }}>Add</button>
    <output id="status">{status()}</output>
    <Loading fallback={<p id="loading">Loading</p>}>
      <ul id="todos"><For each={rows.rows()} keyed={(row) => row.key}>
        {(row) => <li>{(typeof row === "function" ? row() : row).data.title}</li>}
      </For></ul>
    </Loading>
  </section>;
}
`,
    }),
    Object.freeze({
      path: "src/app.tsx",
      source: `import { Summary } from "./s4-server";
import { Todos } from "./s4-todos";
import "./app.css";

export default function App() {
  return <main><Summary /><Todos /></main>;
}
`,
    }),
  ]);
}

function s4AwaitingSources(valuePath: string, label: string): readonly SourceFile[] {
  return Object.freeze(
    s4Sources(valuePath, label).map((source): SourceFile => {
      if (source.path === "src/s4-operations.ts")
        return Object.freeze({
          path: source.path,
          source: `import { GET } from "@solidjs/web/server-functions";

export const readValue = GET(async (): Promise<number> => {
  "use server";
  const fs = (globalThis as { process?: { getBuiltinModule(id: string): unknown } }).process
    ?.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: string): string };
  return Number(fs.readFileSync(${JSON.stringify(valuePath)}, "utf8").trim());
});

export async function incrementValue(amount: number): Promise<number> {
  "use server";
  const fs = (globalThis as { process?: { getBuiltinModule(id: string): unknown } }).process
    ?.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: string): string;
      writeFileSync(path: string, text: string): void };
  const next = Number(fs.readFileSync(${JSON.stringify(valuePath)}, "utf8").trim()) + amount;
  fs.writeFileSync(${JSON.stringify(valuePath)}, String(next) + "\\n");
  return next;
}
`,
        });
      if (source.path === "src/s4-editor.tsx")
        return Object.freeze({
          path: source.path,
          source: `import { createSignal, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { incrementValue, readValue } from "./s4-operations";

const value = withLiveRefresh(query(readValue, "s4-awaiting-value"));
const increment = withOptimism(action(incrementValue, "s4-increment"), {
  updates: [{ query: value, args: (_args) => [], predict: ([amount]) => [{ op: "add", by: amount }] }],
});

export function Editor() {
  const [result, setResult] = createSignal("idle");
  const view = createOptimisticView(value, () => []);
  const run = useAction(increment);
  return <section id="island">
    <Loading fallback={<output id="query-loading">loading</output>}>
      <output id="query-value">{String(view.value())}</output>
      <output id="pending">{String(view.pending().length)}</output>
    </Loading>
    <output id="action-result">{result()}</output>
    <button id="save" onClick={() => { void run(1).then(() => setResult("committed"),
      () => setResult("failed")); }}>increment</button>
  </section>;
}
`,
        });
      return source;
    }),
  );
}

function s4RouteSources(homeLabel: string): readonly SourceFile[] {
  return Object.freeze([
    Object.freeze({
      path: "src/app.tsx",
      source: `import { createRouter } from "@solidjs/router";
import { Home } from "./s4-home";
import { About } from "./s4-about";
import { RedirectPage } from "./s4-redirect";
import "./app.css";

const Router = createRouter({ routes: [
  { path: "/", component: Home },
  { path: "/about", component: About },
  { path: "/redirect", component: RedirectPage },
] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-home.tsx",
      source: `import { Controls } from "./s4-nav";
export function Home() {
  return <main><h1 id="label">${homeLabel}</h1><section id="server-route">home server body</section>
    <a id="link-about" href="/about">about</a>
    <a id="link-redirect" href="/redirect">redirect</a>
    <Controls />
  </main>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-about.tsx",
      source: `import { Controls } from "./s4-nav";
export function About() {
  return <main><h1 id="label">About</h1><section id="server-route">about server body</section>
    <a id="link-home" href="/">home</a><Controls />
  </main>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-redirect.tsx",
      source: `import { Redirector } from "./s4-nav";
export function RedirectPage() {
  return <main><h1 id="label">Redirect</h1><section id="server-route">redirect server body</section>
    <Redirector />
  </main>;
}
`,
    }),
    Object.freeze({
      path: "src/s4-nav.tsx",
      source: `import { createSignal, onSettled } from "solid-js";
import { useNavigate } from "@solidjs/router";

export function Controls() {
  const navigate = useNavigate();
  const [count, setCount] = createSignal(0);
  return <div>
    <button id="navigate-about" onClick={() => navigate("/about")}>go to about</button>
    <button id="navigate-home" onClick={() => navigate("/")}>go home</button>
    <button id="nav-count" onClick={() => setCount(count() + 1)}>{count()}</button>
  </div>;
}

export function Redirector() {
  const navigate = useNavigate();
  onSettled(() => { navigate("/about"); });
  return <p>redirecting</p>;
}
`,
    }),
  ]);
}

// ── Streamed navigation: authored sources ───────────────────────────────────────────────────

const S5_SERVER_COMPONENT_SENTINEL = "S5_SERVER_COMPONENT_SENTINEL";
const S5_SERVER_ONLY_SENTINEL = "S5_SERVER_ONLY_SENTINEL";

/**
 * Nested routes over a real SQLite collection: a pathless server shell, a parameterized
 * server project layout with shared islands (an editable draft, a durable action, an optimistic
 * count), a database leaf, a plain server-only leaf in its own module (the promotion's edit), a
 * slow leaf, two gated leaves whose sections a gate holds and can fail, and a client layout whose
 * authored `<Errored>` owns a server leaf's error. The same bytes serve SSR on and off.
 */
function s5NavigationSources(gateDir: string, settingsLabel: string): readonly SourceFile[] {
  return Object.freeze([
    Object.freeze({
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const Note = collection("note", { title: { type: "text", required: true } });
`,
    }),
    Object.freeze({
      path: "src/notes.ts",
      source: `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export const listNoteTitles = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "note", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
  return rows.map((row) => row.title).join(",");
});

export const readTitles = GET(async (_probe: string): Promise<string> => {
  "use server";
  const rows = await find({ collection: "note", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
  return rows.map((row) => row.title).join(",");
});

export const countNotes = GET(async (): Promise<number> => {
  "use server";
  return (await find({ collection: "note", select: { id: true }, limit: null })).length;
});

/** A durable write; with \`gate\`, it commits only once \`<gates>/<gate>\` exists (at most 4.5 s). */
export async function addNote(title: string, gate: string): Promise<string> {
  "use server";
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { existsSync(path: string): boolean };
  const timers = node?.getBuiltinModule?.("node:timers/promises") as { setTimeout(ms: number): Promise<unknown> };
  for (let waited = 0; gate !== "" && !fs.existsSync(${JSON.stringify(gateDir)} + "/" + gate) && waited < 4_500; waited += 20) {
    await timers.setTimeout(20);
  }
  await create({ collection: "note", data: { title }, select: { id: true } });
  return title;
}

export async function bumpNotes(amount: number, title: string): Promise<number> {
  "use server";
  for (let index = 0; index < amount; index += 1) await create({ collection: "note", data: { title }, select: { id: true } });
  return (await find({ collection: "note", select: { id: true }, limit: null })).length;
}
`,
    }),
    Object.freeze({
      path: "src/gates.ts",
      source: `import { GET } from "@solidjs/web/server-functions";

/**
 * Answers once \`<gates>/<name>\` exists, or after 4.5 s with \`late\`; a non-empty file's text is
 * appended. Each answer is logged to \`<gates>.calls\`.
 */
export const holdGate = GET(async (name: string): Promise<string> => {
  "use server";
  if (name === ${JSON.stringify(S5_SERVER_ONLY_SENTINEL)}) return name;
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { existsSync(path: string): boolean;
    readFileSync(path: string, encoding: "utf8"): string; appendFileSync(path: string, text: string): void };
  const timers = node?.getBuiltinModule?.("node:timers/promises") as { setTimeout(ms: number): Promise<unknown> };
  const path = ${JSON.stringify(gateDir)} + "/" + name;
  let released = fs.existsSync(path);
  for (let waited = 0; !released && waited < 4_500; waited += 20) {
    await timers.setTimeout(20);
    released = fs.existsSync(path);
  }
  const content = released ? fs.readFileSync(path, "utf8") : "";
  const answer = name + (!released ? " late" : content === "" ? " ready" : " " + content);
  fs.appendFileSync(${JSON.stringify(gateDir + ".calls")}, Date.now() + " answer " + answer + "\\n");
  return answer;
});
`,
    }),
    Object.freeze({
      path: "src/adder.tsx",
      source: `import { action, useAction } from "@solidjs/router";
import { createSignal } from "solid-js";
import { addNote } from "./notes";

const add = action(addNote, "add-note");

export function Adder(props: { id: string; title: string; gate: string }) {
  const run = useAction(add);
  const [status, setStatus] = createSignal("idle");
  return (
    <span>
      <button id={props.id} onClick={async () => {
        setStatus("sending");
        try {
          await run(props.title, props.gate);
          setStatus("saved " + props.title);
        }
        catch (error) { setStatus(error instanceof Error ? error.message : "failed"); }
      }}>add</button>
      <output id={props.id + "-status"}>{status()}</output>
    </span>
  );
}
`,
    }),
    Object.freeze({
      path: "src/outbox.tsx",
      source: `import { action, query, useAction } from "@solidjs/router";
import { Loading, createSignal } from "solid-js";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { bumpNotes, countNotes } from "./notes";

const count = withLiveRefresh(query(countNotes, "note-count"));
const bump = withOptimism(action(bumpNotes, "bump-notes"), {
  updates: [{ query: count, args: (_args) => [], predict: ([amount]) => [{ op: "add", by: amount }] }],
});

export function Outbox() {
  const view = createOptimisticView(count, () => []);
  const run = useAction(bump);
  const [status, setStatus] = createSignal("idle");
  return (
    <div id="outbox">
      <Loading fallback={<output id="outbox-loading">loading</output>}>
        <output id="outbox-count">{String(view.value())}</output>
        <output id="outbox-pending">{String(view.pending().length)}</output>
      </Loading>
      <output id="outbox-status">{status()}</output>
      <button id="outbox-add" onClick={() => {
        setStatus("sending");
        void run(1, "zeta").then(() => setStatus("committed"), () => setStatus("failed"));
      }}>bump</button>
    </div>
  );
}
`,
    }),
    Object.freeze({
      path: "src/leaf-query.tsx",
      source: `import { query, revalidate } from "@solidjs/router";
import { createSignal } from "solid-js";
import { readTitles } from "./notes";

const titles = query(readTitles, "leaf-titles");

export function LeafQuery() {
  const [result, setResult] = createSignal("idle");
  return (
    <span>
      <button id="leaf-query" onClick={() => {
        setResult("reading");
        revalidate(titles.key);
        void Promise.resolve(titles("click")).then((value) => setResult("read " + value), () => setResult("failed"));
      }}>read</button>
      <output id="leaf-query-result">{result()}</output>
    </span>
  );
}
`,
    }),
    Object.freeze({
      path: "src/probe.tsx",
      source: `import { createSignal, onCleanup } from "solid-js";

/** A client island whose owner lifetime is recorded in \`__s5Life\`: \`mount:<name>\`, \`cleanup:<name>\`. */
export function LevelProbe(props: { name: string }) {
  const [clicks, setClicks] = createSignal(0);
  const probe = globalThis as { __s5Life?: string[]; document?: unknown };
  if (probe.document !== undefined) probe.__s5Life = [...(probe.__s5Life || []), "mount:" + props.name];
  onCleanup(() => {
    if (probe.document !== undefined) probe.__s5Life = [...(probe.__s5Life || []), "cleanup:" + props.name];
  });
  return <button id={props.name + "-probe"} onClick={() => setClicks(clicks() + 1)}>{clicks()}</button>;
}
`,
    }),
    Object.freeze({
      path: "src/settings.tsx",
      source: `export function Settings() {
  return <article id="settings-leaf"><p id="settings-text">${settingsLabel}</p></article>;
}
`,
    }),
    Object.freeze({
      path: "src/app.tsx",
      source: `import "./app.css";
import { createRouter, query, type RouteSectionProps } from "@solidjs/router";
import { Errored, Loading, createMemo, createSignal } from "solid-js";
import { listNoteTitles } from "./notes";
import { holdGate } from "./gates";
import { Adder } from "./adder";
import { Outbox } from "./outbox";
import { LeafQuery } from "./leaf-query";
import { Settings } from "./settings";
import { LevelProbe } from "./probe";

const notes = query(listNoteTitles, "notes");
const gate = query(holdGate, "gate");

export function Shell(props: RouteSectionProps) {
  return (
    <div id="shell" data-server-owner="${S5_SERVER_COMPONENT_SENTINEL}">
      <nav>
        <a id="to-tasks" href="/projects/7/tasks">tasks</a>
        <a id="to-settings" href="/projects/7/settings">settings</a>
        <a id="to-slow" href="/projects/7/slow">slow</a>
        <a id="to-partial" href="/projects/7/partial">partial</a>
        <a id="to-held" href="/projects/7/held">held</a>
        <a id="to-other" href="/projects/8/tasks">other project</a>
        <a id="to-guarded" href="/guarded/ok">guarded</a>
      </nav>
      {props.children}
    </div>
  );
}

export function Editor() {
  const [draft, setDraft] = createSignal("");
  const [count, setCount] = createSignal(0);
  return (
    <div id="editor">
      <input id="draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <output id="draft-echo">{draft()}</output>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <em id="count">{count()}</em>
    </div>
  );
}

export function Project(props: RouteSectionProps) {
  return (
    <section id="project">
      <h1 id="project-title">project {props.params.id}</h1>
      <Editor />
      <Adder id="layout-add" title="gamma" gate="" />
      <Outbox />
      <div id="leaf">{props.children}</div>
    </section>
  );
}

export function Tasks() {
  const titles = createMemo(() => notes());
  return (
    <article id="tasks-leaf">
      <p id="notes">{titles()}</p>
      <LevelProbe name="tasks" />
      <Adder id="leaf-add" title="delta" gate="add" />
      <LeafQuery />
    </article>
  );
}

export function Slow() {
  const held = createMemo(() => gate("slow"));
  return (
    <article id="slow-leaf">
      <p id="slow-head">slow head</p>
      <Loading fallback={<i id="slow-wait">waiting</i>}>
        <p id="slow-body">{held()}</p>
      </Loading>
    </article>
  );
}

/** An authored render error once a held read answers \`<name> fail\`. */
function failOn(value: string, name: string): string {
  if (value === name + " fail") throw new Error("authored late failure");
  return value;
}

export function Partial() {
  const held = createMemo(() => gate("partial"));
  return (
    <article id="partial-leaf">
      <p id="partial-head">partial head</p>
      <LevelProbe name="partial" />
      <Loading fallback={<i id="partial-wait">waiting</i>}>
        <p id="partial-body">{failOn(held(), "partial")}</p>
      </Loading>
    </article>
  );
}

export function Held() {
  const held = createMemo(() => gate("held"));
  return (
    <article id="held-leaf">
      <p id="held-head">held head</p>
      <LevelProbe name="held" />
      <Loading fallback={<i id="held-wait">waiting</i>}>
        <p id="held-body">{failOn(held(), "held")}</p>
      </Loading>
    </article>
  );
}

/** A client layout between the server shell and server leaves; its authored Errored encloses the outlet. */
export function Guarded(props: RouteSectionProps) {
  const [count, setCount] = createSignal(0);
  return (
    <section id="guarded">
      <a id="to-guarded-ok" href="/guarded/ok">ok</a>
      <a id="to-guarded-fail" href="/guarded/fail">fail</a>
      <button id="guard-inc" onClick={() => setCount(count() + 1)}>inc</button>
      <em id="guard-count">{count()}</em>
      <Errored fallback={(error) => <p id="guard-errored">{String((error() as Error | undefined)?.message)}</p>}>
        <div id="guard-leaf">{props.children}</div>
      </Errored>
    </section>
  );
}

export function GuardedOk() {
  return <article id="guarded-ok"><p>guarded ok</p><LevelProbe name="guard" /></article>;
}

export function GuardedFail(props: RouteSectionProps) {
  if (props.params.id !== "never") throw new Error("authored guarded failure");
  return <article id="guarded-fail">unreachable</article>;
}

const Router = createRouter({ routes: [{ component: Shell, children: [
  { path: "/projects/:id", component: Project, children: [
    { path: "/tasks", component: Tasks },
    { path: "/settings", component: Settings },
    { path: "/slow", component: Slow },
    { path: "/partial", component: Partial },
    { path: "/held", component: Held },
  ] },
  { path: "/guarded", component: Guarded, children: [
    { path: "/ok", component: GuardedOk },
    { path: "/fail", component: GuardedFail },
  ] },
] }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
    }),
  ]);
}

// ── Streamed delivery: authored sources ─────────────────────────────────────────────────────

/**
 * A server read the test releases: `waitForGate(name)` answers once `<gateDir>/<name>` exists
 * (the permissive server tier has Node's `fs`). The test deletes the files before each document
 * load, so each load's sections stay pending until the test creates them. Each call's start and
 * answer are appended to `<gateDir>.calls` for failure traces. A server invocation has a 5 s
 * deadline (KST_SERVER_DEADLINE_EXCEEDED), so a read not released within 4.5 s answers `<name> late` instead, which
 * every assertion treats as wrong. It sleeps through `node:timers/promises`:
 * the effects gate refuses `new Promise((resolve) => setTimeout(resolve, ms))` with KST_UNSUPPORTED_SOURCE_FORM
 * ("unknown future callback argument escaped").
 */
function gatesSource(gateDir: string): SourceFile {
  return Object.freeze({
    path: "src/gates.ts",
    source: `import { GET } from "@solidjs/web/server-functions";

export const waitForGate = GET(async (name: string): Promise<string> => {
  "use server";
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as {
    existsSync(path: string): boolean;
    appendFileSync(path: string, text: string): void;
  };
  const timers = node?.getBuiltinModule?.("node:timers/promises") as { setTimeout(ms: number): Promise<unknown> };
  const path = ${JSON.stringify(gateDir)} + "/" + name;
  const calls = ${JSON.stringify(gateDir + ".calls")};
  fs.appendFileSync(calls, Date.now() + " start " + name + "\\n");
  let released = fs.existsSync(path);
  for (let waited = 0; !released && waited < 4_500; waited += 20) {
    await timers.setTimeout(20);
    released = fs.existsSync(path);
  }
  fs.appendFileSync(calls, Date.now() + " answer " + name + "\\n");
  return name + (released ? " ready" : " late");
});
`,
  });
}

/**
 * Two sections the test releases separately, with no authored `Loading`: the gate derives a
 * boundary for each component call site under an intrinsic parent, whatever it reads.
 *
 * The slow first section must not hold the PGlite queue: every render-time
 * server read goes through the host's admitted query snapshot, and on PGlite every snapshot
 * passes one process-wide queue, so a held server read would also hold the second section's
 * read. The first section therefore waits inside the render worker itself (`renderGate`: it polls
 * the gate file through the test's {@link startFileProbe} with `fetch` and timers, at most 20 s,
 * under the 30 s render deadline) and never calls the host. Client code has no `process`
 * (KST_CLIENT_READS_PROCESS), so the worker is recognized by its missing `document`; in the browser `renderGate`
 * answers `first browser`, so a page showing `first ready` adopted the server's value. The second section is an ordinary live
 * query through `waitForGate`. The shell has a counter; the second section has its own input.
 */
function streamApp(gateDir: string, fileProbe: string, label = "Streamed sections"): SourceFile {
  return Object.freeze({
    path: "src/app.tsx",
    source: `import { query } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { waitForGate } from "./gates";
import "./app.css";

const section = withLiveRefresh(query(waitForGate, "section"));

async function probeFile(operation: string, path: string, text: string): Promise<string> {
  const response = await fetch(${JSON.stringify(fileProbe)} + "/" + operation + "?path=" + encodeURIComponent(path) + "&text=" + encodeURIComponent(text));
  return response.text();
}

async function renderGate(name: string): Promise<string> {
  if (typeof document !== "undefined") return name + " browser";
  const path = ${JSON.stringify(gateDir)} + "/" + name;
  const calls = ${JSON.stringify(gateDir + ".calls")};
  await probeFile("append", calls, Date.now() + " render-start " + name + "\\n");
  const deadline = Date.now() + 20_000;
  let released = (await probeFile("exists", path, "")) === "1";
  while (!released && Date.now() < deadline) {
    await new Promise((resume) => setTimeout(resume, 20));
    released = (await probeFile("exists", path, "")) === "1";
  }
  await probeFile("append", calls, Date.now() + " render-answer " + name + "\\n");
  return name + (released ? " ready" : " late");
}

export function First() {
  const value = createMemo(async () => renderGate("first"));
  return <p id="first">{value()}</p>;
}

export function Second() {
  const value = createMemo(() => section("second"));
  const [note, setNote] = createSignal("");
  return (
    <div>
      <p id="second">{value()}</p>
      <input id="note" value={note()} onInput={(event) => setNote(event.currentTarget.value)} />
      <output id="note-echo">{note()}</output>
    </div>
  );
}

export default function App() {
  const [count, setCount] = createSignal(0);
  return (
    <section>
      <h1 id="label">${label}</h1>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <em id="count">{count()}</em>
      <First />
      <Second />
    </section>
  );
}
`,
  });
}

/**
 * A delayed section that invokes a managed write during render (`refusing`), or reads only (the
 * fix). The page also shows the database row count, a managed action button and a Router link.
 */
function lateActionApp(label: string, refusing: boolean): SourceFile {
  return Object.freeze({
    path: "src/app.tsx",
    source: `import { action, createRouter, query, useAction } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { waitForGate } from "./gates";
import { addTodo, listTodos } from "./todos";
import "./app.css";

const section = withLiveRefresh(query(waitForGate, "section"));
const todos = withLiveRefresh(query(listTodos, "todos"));
const add = action(addTodo, "add");

export function Late() {
  const value = createMemo(async () => {
    const text = await section("late");${
      refusing
        ? `
    await add("written during render");`
        : ""
    }
    return text;
  });
  return <p id="late">{value()}</p>;
}

export function Rows() {
  const rows = createMemo(() => todos());
  return <p id="rows">{String(rows().length)}</p>;
}

export function Home() {
  const [count, setCount] = createSignal(0);
  const run = useAction(add);
  return (
    <main>
      <h1 id="label">${label}</h1>
      <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
      <em id="count">{count()}</em>
      <button id="save" onClick={() => { void run("clicked").catch(() => {}); }}>save</button>
      <a id="go" href="/about">about</a>
      <Rows />
      <Late />
    </main>
  );
}

export function About() {
  return <main><h1 id="label">about</h1></main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
  });
}

// ── SSR qualification: observation helpers ──────────────────────────────────────────────────

/**
 * Host query-scope and session material; none may reach browser-visible bytes. A
 * `QueryScopeId` is labelled `query-scope-N`; an `AnonymousSessionIncarnation` serializes as
 * `sessionId`/`incarnation` fields. Checks depend on the body kind:
 * - JavaScript: only the scope label and type name. Shell and library code legitimately name
 *   `sessionId` and `incarnation` fields (authoring heads, Helm session records).
 * - Data (JSON, CSS): also a numeric `incarnation` field, the session incarnation's shape. The
 *   history status's `incarnation` is a string id of the history service process, not session
 *   material. The client revision legitimately carries the authoring accepted head's `sessionId`.
 * - Documents: also a `sessionId` field. The change-journal stream id
 *   `project-changes-incarnation-2` in hydrated query metadata is a host constant, not a field.
 */
type ScannedKind = "document" | "javascript" | "data";
const SCOPE_MATERIAL: Readonly<Record<ScannedKind, readonly RegExp[]>> = (() => {
  const code = [/query-scope-/u, /QueryScope/u];
  const data = [...code, /\bincarnation["']?\s*:\s*\d/u];
  return Object.freeze({ javascript: code, data, document: [...data, /\bsessionId["']?\s*:/u] });
})();
const PENDING_ACTIVATION = /ssr pending activation: KST_SSR_ACTIVATION_PENDING /gu;
const SSR_ROOT = "data-ssr-root";

type ProjectDocument = Readonly<{
  status: number;
  contentLength: string | null;
  html: string;
  selection:
    | Readonly<{
        kind: string;
        grant?: { releaseImageId?: string };
        failure?: { diagnostic?: { code?: string } };
      }>
    | undefined;
  witness: Readonly<{ outcome?: string; failedBoundaries?: readonly unknown[] }> | undefined;
}>;

function jsonCarrier(html: string, attribute: string): unknown {
  const payload = new RegExp(
    `<script type="application/json" ${attribute}>([^<]*)</script>`,
    "u",
  ).exec(html)?.[1];
  return payload === undefined ? undefined : JSON.parse(payload);
}

/** Reads a complete document response; a streamed one therefore returns after its terminal record. */
async function fetchDocument(browserUrl: string): Promise<ProjectDocument> {
  const response = await fetch(browserUrl, {
    headers: { accept: "text/html", "sec-fetch-dest": "document" },
  });
  const html = await response.text();
  const bootstrap = jsonCarrier(html, "data-project-bootstrap") as
    | { selection?: ProjectDocument["selection"] }
    | undefined;
  return Object.freeze({
    status: response.status,
    contentLength: response.headers.get("content-length"),
    html,
    selection: bootstrap?.selection,
    witness: jsonCarrier(html, "data-bootstrap-witness") as ProjectDocument["witness"],
  });
}

type S4UiPlan = Readonly<{
  entry: { client: unknown };
  sites: readonly { placement: string }[];
  slots: readonly unknown[];
  modules: readonly { side: string; entryKey: string; digest: string }[];
}>;

/** The public island revision, fetched with the document's issued client identity. */
async function fetchS4Publication(browserUrl: string): Promise<
  Readonly<{
    release: Readonly<{
      versionId: string;
      stylesheet: { digest: string };
      revision: { path: string; digest: string };
    }>;
    cursor: Readonly<{ epoch: string; seq: number }>;
    revision: Readonly<{ revision: number; cold: null; uiPlanDataDigest: `b3:${string}` }>;
    uiPlan: S4UiPlan;
    clientModuleBytes: readonly Buffer[];
  }>
> {
  const document = await fetchDocument(browserUrl);
  const bootstrap = jsonCarrier(document.html, "data-project-bootstrap") as {
    browserClientId: string;
    paths: { snapshot: string };
  };
  const response = await fetch(new URL(bootstrap.paths.snapshot, browserUrl), {
    headers: { "x-karst-project-client": bootstrap.browserClientId },
  });
  expect(response.status).toBe(200);
  const snapshot = (await response.json()) as {
    release: {
      projectId: string;
      versionId: string;
      publicationRef: string;
      revision: { path: string; digest: string };
      stylesheet: { path: string; digest: string };
    };
    cursor: { epoch: string; seq: number };
  };
  const release = snapshot.release;
  const headers = {
    "x-karst-project-id": release.projectId,
    "x-karst-project-version": release.versionId,
    "x-karst-project-publication": release.publicationRef,
    "x-karst-project-revision": release.revision.digest,
    "x-karst-project-stylesheet": release.stylesheet.digest,
  };
  const revisionResponse = await fetch(new URL(release.revision.path, browserUrl), { headers });
  expect(revisionResponse.status).toBe(200);
  const revision = (await revisionResponse.json()) as {
    revision: number;
    cold: null;
    uiPlanDataDigest: `b3:${string}`;
  };
  const { admitUiArtifactPieceV1, clientDataUrl, decodeUiPlanPartsV1, uiPlanPartIdsV1 } =
    await import("@karst/atlas");
  const planResponse = await fetch(new URL(clientDataUrl(revision.uiPlanDataDigest), browserUrl), {
    headers,
  });
  expect(planResponse.status).toBe(200);
  const index = admitUiArtifactPieceV1({
    id: revision.uiPlanDataDigest,
    bytes: new Uint8Array(await planResponse.arrayBuffer()),
  });
  const parts = new Map(
    await Promise.all(
      uiPlanPartIdsV1(index).map(async (id) => {
        const response = await fetch(new URL(clientDataUrl(id), browserUrl), { headers });
        expect(response.status).toBe(200);
        return [id, { id, bytes: new Uint8Array(await response.arrayBuffer()) }] as const;
      }),
    ),
  );
  const uiPlan = decodeUiPlanPartsV1(index, (id) => parts.get(id));
  const clientModuleBytes = await Promise.all(
    uiPlan.modules
      .filter((module) => module.side === "client")
      .map(async (module) => {
        expect(module.entryKey).toMatch(/^assets\//u);
        const moduleResponse = await fetch(
          new URL(`/${module.entryKey.slice("assets/".length)}`, browserUrl),
        );
        expect(moduleResponse.status).toBe(200);
        return Buffer.from(await moduleResponse.arrayBuffer());
      }),
  );
  return Object.freeze({ release, cursor: snapshot.cursor, revision, uiPlan, clientModuleBytes });
}

/** The CSR shell: no selection, no server root, a deferred shell module and none of the authored text. */
function expectCsrDocument(served: ProjectDocument, label: string): void {
  expect(served.status).toBe(200);
  expect(served.selection).toBeUndefined();
  expect(served.html).not.toContain(SSR_ROOT);
  expect(served.html).not.toContain(label);
  expect(served.html).toMatch(
    /<script type="module" src="\/__karst\/project\/shell\/javascript\/[^"]+"><\/script>/u,
  );
  expect(served.html).not.toMatch(/<script type="module" async/u);
}

/**
 * A streamed SSR document: no content length, the async shell module in `<head>`, the
 * inert shell-end marker after the mount, then Solid's fragments and the terminal witness. Returns
 * the server-rendered body (root and streamed fragments) and asserts it carries `texts`.
 */
function expectSsrDocument(served: ProjectDocument, ...texts: readonly string[]): string {
  expect(served.status).toBe(200);
  expect(served.selection?.kind).toBe("ssr");
  expect(served.contentLength).toBeNull();
  const head = served.html.slice(0, served.html.indexOf("</head>"));
  expect(head).toMatch(
    /<script type="module" async src="\/__karst\/project\/shell\/javascript\/[^"]+"><\/script>/u,
  );
  const start = served.html.indexOf(`${SSR_ROOT}>`);
  const end = served.html.indexOf('<script type="application/json" data-bootstrap-witness>');
  if (start < 0 || end < start)
    throw new Error(`SSR document has no server root or witness: ${served.html.slice(0, 2000)}`);
  const body = served.html.slice(start + SSR_ROOT.length + 1, end);
  expect(body).toMatch(/<\/div><\/div><template data-shell-end><\/template>/u);
  for (const text of texts) expect(body).toContain(text);
  expect(served.witness?.outcome).toBe("complete");
  return body;
}

/**
 * A loopback file probe for authored client code in the SSR render worker, which has no `process`
 * (KST_CLIENT_READS_PROCESS): `GET /append?path&text` appends `text` to a file and `GET /exists?path` answers `1`
 * or `0`. Paths are confined to `root`.
 */
async function startFileProbe(
  root: string,
): Promise<Readonly<{ url: string; close(): Promise<void> }>> {
  const base = resolve(root);
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = resolve(url.searchParams.get("path") ?? "");
    const answer = (status: number, body: string) => {
      response.writeHead(status, { "content-type": "text/plain" });
      response.end(body);
    };
    if (!path.startsWith(base + sep)) return answer(403, "outside the probe root");
    const done =
      url.pathname === "/append"
        ? appendFile(path, url.searchParams.get("text") ?? "", "utf8").then(() => "ok")
        : url.pathname === "/exists"
          ? access(path).then(
              () => "1",
              () => "0",
            )
          : Promise.reject(new Error(`unknown probe ${url.pathname}`));
    done.then(
      (body) => answer(200, body),
      (error: unknown) => answer(500, String(error)),
    );
  });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ready);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("file probe has no port");
  return Object.freeze({
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((closed) => server.close(() => closed())),
  });
}

/** Gate files for `gatesSource`: removing them re-closes every gate for the next document load. */
function gates(gateDir: string) {
  return {
    async close(): Promise<void> {
      await rm(gateDir, { recursive: true, force: true });
      await mkdir(gateDir, { recursive: true });
    },
    open: (name: string): Promise<void> => writeFile(join(gateDir, name), "open\n", "utf8"),
  };
}

function occurrences(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

async function readActivityLog(projectPath: string): Promise<string> {
  return readFile(join(projectPath, ".karst", "logs", "activity.log"), "utf8").catch(
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return "";
      throw error;
    },
  );
}

async function markerText(marker: string): Promise<string | undefined> {
  return readFile(marker, "utf8").catch((error: { code?: string }) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function waitUntil<T>(
  label: string,
  probe: () => Promise<T | undefined> | T | undefined,
  context: () => string,
  timeoutMs = 180_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    await delay(250);
  }
  throw new Error(
    `${label} timed out${last instanceof Error ? `: ${last.message}` : ""}; ${context()}`,
  );
}

/** Collects browser-visible bytes and asserts none carries scope material. */
type Scanned = readonly [label: string, bytes: Buffer, kind: ScannedKind];

class ScopeScan {
  readonly #pending: Promise<Scanned | undefined>[] = [];

  add(label: string, bytes: Buffer | string, kind: ScannedKind): void {
    this.#pending.push(Promise.resolve([label, Buffer.from(bytes), kind] as const));
  }

  addPending(pending: Promise<Scanned | undefined>): void {
    this.#pending.push(pending);
  }

  async assertClean(): Promise<number> {
    const scanned = (await Promise.all(this.#pending)).filter((entry) => entry !== undefined);
    const found = scanned.flatMap(([label, bytes, kind]) => {
      const text = bytes.toString("utf8");
      return SCOPE_MATERIAL[kind].flatMap((pattern) => {
        const at = text.search(pattern);
        return at < 0
          ? []
          : [
              `${label} (${kind}) matches ${pattern}: ...${text.slice(Math.max(0, at - 80), at + 80)}...`,
            ];
      });
    });
    expect(found).toEqual([]);
    return scanned.length;
  }
}

type SeenRequest = Readonly<{ method: string; path: string; navigation: boolean }>;
type Observed = Readonly<{ requests: SeenRequest[]; errors: string[]; console: string[] }>;

/**
 * Records main-frame navigations, requests, page errors and console output. A virtual stream of the
 * page's stream mux (the feed, query refresh) is recorded as its inner request where its control
 * POST opens it. Every response body except the long-lived event streams (the mux carrier among
 * them) joins `scan`; the virtual streams' bodies travel inside the carrier. The init script
 * records the parser-inserted `#draft` before any module runs, so hydration can be checked to have
 * adopted that exact node.
 */
async function observePage(page: Page, scan: ScopeScan, label: string): Promise<Observed> {
  const observed: Observed = { requests: [], errors: [], console: [] };
  page.on("pageerror", (error) => observed.errors.push(error.message));
  page.on("console", (message) => observed.console.push(`${message.type()}: ${message.text()}`));
  page.on("request", (request) => {
    observed.requests.push(
      Object.freeze({
        method: request.method(),
        path: new URL(request.url()).pathname,
        navigation: request.isNavigationRequest() && request.frame() === page.mainFrame(),
      }),
    );
    for (const open of streamMuxOpensOf(request))
      observed.requests.push(
        Object.freeze({ method: open.method, path: open.path, navigation: false }),
      );
  });
  page.on("response", (response) => {
    const type = response.headers()["content-type"] ?? "";
    const path = new URL(response.url()).pathname;
    if (type.includes("text/event-stream") || type.includes("ndjson")) return;
    const kind: ScannedKind =
      response.request().resourceType() === "document"
        ? "document"
        : type.includes("javascript")
          ? "javascript"
          : "data";
    scan.addPending(
      response.body().then(
        (body) => [`${label} ${response.request().method()} ${path}`, body, kind] as const,
        () => undefined,
      ),
    );
  });
  await page.addInitScript(() => {
    const scope = globalThis as unknown as {
      __ssrDraft?: Element;
      __ssrNodes?: Record<string, Element>;
    };
    const nodes: Record<string, Element> = {};
    scope.__ssrNodes = nodes;
    new MutationObserver(() => {
      for (const id of ["draft", "note"]) {
        const node = document.getElementById(id);
        if (node !== null && nodes[id] === undefined) nodes[id] = node;
      }
      if (nodes.draft !== undefined) scope.__ssrDraft = nodes.draft;
    }).observe(document, { subtree: true, childList: true });
  });
  return observed;
}

/**
 * Same-image Frame terminal witnesses: the delivery ids the browser settled as `complete` and the
 * host accepted. The client settles `complete` only after it read the host's `delivery-complete`
 * record and applied every native record. DevTools response bodies are not used: Chrome can report
 * a fully read Frames response as `net::ERR_ABORTED`, and its body is then unavailable.
 */
function observeCompletedUiDeliveries(page: Page): string[] {
  const completed: string[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (new URL(request.url()).pathname !== "/__karst/ui/settle" || response.status() !== 200)
      return;
    try {
      const settled = JSON.parse(request.postData() ?? "null") as {
        deliveryId?: unknown;
        outcome?: unknown;
      } | null;
      if (settled?.outcome === "complete" && typeof settled.deliveryId === "string")
        completed.push(settled.deliveryId);
    } catch {
      /* a malformed settle body is not a witness */
    }
  });
  return completed;
}

/** Delay only the outer terminal line; native records still flow through the real browser apply. */
async function installS4FrameTerminalHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const scope = globalThis as typeof globalThis & {
      __s4FrameGate?: {
        arm(): void;
        held(): boolean;
        release(): void;
        corruptTerminal(): void;
      };
    };
    let armed = false;
    let held = false;
    let release: (() => void) | undefined;
    let corrupt = false;
    scope.__s4FrameGate = {
      arm: () => {
        armed = true;
        held = false;
        corrupt = false;
      },
      held: () => held,
      release: () => {
        release?.();
        release = undefined;
      },
      corruptTerminal: () => {
        corrupt = true;
        release?.();
        release = undefined;
      },
    };
    const original = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (
        !armed ||
        url.pathname !== "/__karst/ui/frames" ||
        response.body === null ||
        response.status !== 200
      ) {
        return response;
      }
      armed = false;
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let carry = "";
      const stopped = new Promise<void>((resolve) => {
        release = resolve;
      });
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            carry += decoder.decode(chunk, { stream: true });
            let end: number;
            while ((end = carry.indexOf("\n")) >= 0) {
              let line = carry.slice(0, end + 1);
              carry = carry.slice(end + 1);
              if (line.includes('"kind":"delivery-complete"')) {
                held = true;
                await stopped;
                if (corrupt) {
                  const record = JSON.parse(line) as { recordCount: number };
                  line = `${JSON.stringify({ ...record, recordCount: record.recordCount + 1 })}\n`;
                }
              }
              controller.enqueue(encoder.encode(line));
            }
          },
          flush(controller) {
            if (carry.length > 0) controller.enqueue(encoder.encode(carry));
          },
        }),
      );
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  });
}

/** Observe coded local refusals while authored callback arguments remain opaque to the gate. */
async function installS4OperationRefusalCapture(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const scope = globalThis as typeof globalThis & { __s4OperationRefusals?: string[] };
    scope.__s4OperationRefusals = [];
    const originalThen = Promise.prototype.then as (
      this: Promise<unknown>,
      fulfilled?: ((value: unknown) => unknown) | null,
      rejected?: ((reason: unknown) => unknown) | null,
    ) => Promise<unknown>;
    const observedThen = function (
      this: Promise<unknown>,
      fulfilled?: ((value: unknown) => unknown) | null,
      rejected?: ((reason: unknown) => unknown) | null,
    ): Promise<unknown> {
      const observedRejection =
        rejected === undefined || rejected === null
          ? rejected
          : (reason: unknown) => {
              // Structured refusals can have a null prototype and cannot be coerced to a string.
              const message =
                reason !== null &&
                typeof reason === "object" &&
                "message" in reason &&
                typeof reason.message === "string"
                  ? reason.message
                  : String(reason);
              if (scope.__s4OperationRefusals!.length < 32)
                scope.__s4OperationRefusals!.push(message);
              return rejected(reason);
            };
      return originalThen.call(this, fulfilled, observedRejection);
    };
    Promise.prototype.then = observedThen as typeof Promise.prototype.then;
  });
}

/** Whether the element with `id` is still the node the parser inserted before any module ran. */
function parserNodeKept(page: Page, id: string): Promise<boolean> {
  return page.evaluate((target) => {
    const node = (globalThis as unknown as { __ssrNodes?: Record<string, Element> }).__ssrNodes?.[
      target
    ];
    return node !== undefined && node === document.getElementById(target);
  }, id);
}

const textOf = (page: Page, id: string): Promise<string | null> =>
  page.evaluate((target) => document.getElementById(target)?.textContent ?? null, id);

const noticeContains = (page: Page, code: string) =>
  page.waitForFunction(
    (expected) =>
      document.querySelector("output[data-project-diagnostic]")?.textContent?.includes(expected) ===
      true,
    code,
    { timeout: 60_000 },
  );

/**
 * The streamed shell is hydrated: the mount is no longer `inert`, the shell label is in place and
 * `#inc` carries its Solid delegated click handler (`_$$click`; a server node nothing hydrated has
 * none).
 */
const shellHydrated = (page: Page, label: string) =>
  page.waitForFunction(
    (expected) => {
      const inc = document.getElementById("inc");
      return (
        document.querySelector("div[data-project-application]:not([inert])") !== null &&
        document.getElementById("label")?.textContent === expected &&
        inc !== null &&
        Object.hasOwn(inc, "_$$click")
      );
    },
    label,
    { timeout: 60_000 },
  );

function navigations(observed: Observed): number {
  return observed.requests.filter((request) => request.navigation).length;
}

/** The shell leaves `inert` once the root is hydrated (or rendered) and installed. */
async function installed(page: Page, label: string): Promise<void> {
  try {
    await page.waitForFunction(
      (expected) => {
        const main = document.querySelector("div[data-project-application]");
        return (
          main !== null &&
          !main.hasAttribute("inert") &&
          document.getElementById("label")?.textContent === expected
        );
      },
      label,
      { timeout: 90_000 },
    );
  } catch (error) {
    const dump = await page
      .evaluate(() => ({
        main: document.querySelector("div[data-project-application]")?.outerHTML.slice(0, 2000),
        notice: document.querySelector("output[data-project-diagnostic]")?.textContent,
      }))
      .catch(() => undefined);
    throw new Error(`page did not install ${label}: ${JSON.stringify(dump)}`, { cause: error });
  }
}

async function pageState(page: Page) {
  return page.evaluate(() => {
    const scope = globalThis as unknown as { __ssrDraft?: Element };
    return {
      serverDraftSeen: scope.__ssrDraft !== undefined,
      draftKept:
        scope.__ssrDraft !== undefined && scope.__ssrDraft === document.getElementById("draft"),
      hosts: document.querySelectorAll("[data-app-host]").length,
      ssrRoots: document.querySelectorAll("[data-ssr-root]").length,
      notice: document.querySelector("output[data-project-diagnostic]")?.textContent ?? null,
    };
  });
}

// ── Streamed navigation: observation ─────────────────────────────────────────────────────────

type NavEvent = {
  readonly t: number;
  readonly kind: "request" | "response" | "finished" | "failed" | "mark";
  readonly seq?: number;
  readonly path?: string;
  readonly type?: string;
  readonly body?: string | null;
  readonly id?: string;
  readonly present?: boolean;
  detail?: string;
};

/**
 * One node-side event log of a page's requests, their completion and tracked DOM changes (the
 * installed-product port of `project-service/test/ui-navigation-browser.test.ts`'s `observe`).
 * UI control answers other than Frames keep their bodies, read once they finish; a Frames
 * response's `x-karst-ui-delivery-id` header names its delivery. Every wait is on an observed
 * event or DOM state, never on elapsed time.
 */
async function observeNavigation(page: Page, tracked: readonly string[]) {
  const t0 = Date.now();
  const events: NavEvent[] = [];
  const errors: string[] = [];
  const consoleLines: string[] = [];
  const sequence = new WeakMap<object, number>();
  let nextSeq = 0;
  const pathOf = (url: string) => new URL(url).pathname;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  page.on("request", (request) => {
    sequence.set(request, ++nextSeq);
    events.push({
      t: Date.now() - t0,
      kind: "request",
      seq: nextSeq,
      path: pathOf(request.url()),
      type: request.resourceType(),
      body: request.postData(),
    });
    // A virtual stream (the feed, query refresh) is its inner request, where its control POST
    // opens it; it has no completion event of its own.
    for (const open of streamMuxOpensOf(request))
      events.push({
        t: Date.now() - t0,
        kind: "request",
        seq: ++nextSeq,
        path: open.path,
        type: "fetch",
        body: open.body ?? null,
      });
  });
  page.on("response", (response) => {
    const request = response.request();
    events.push({
      t: Date.now() - t0,
      kind: "response",
      seq: sequence.get(request),
      path: pathOf(request.url()),
      detail: `${response.status()} ${response.headers()["x-karst-ui-delivery-id"] ?? ""}`,
    });
  });
  page.on("requestfinished", (request) => {
    const event: NavEvent = {
      t: Date.now() - t0,
      kind: "finished",
      seq: sequence.get(request),
      path: pathOf(request.url()),
    };
    events.push(event);
    if (event.path!.startsWith("/__karst/ui/") && event.path !== "/__karst/ui/frames") {
      void request
        .response()
        .then(async (response) => {
          event.detail = await response?.text();
        })
        .catch(() => undefined);
    }
  });
  page.on("requestfailed", (request) =>
    events.push({
      t: Date.now() - t0,
      kind: "failed",
      seq: sequence.get(request),
      path: pathOf(request.url()),
      detail: request.failure()?.errorText ?? "",
    }),
  );
  await page.exposeFunction("s5Mark", (id: string, present: boolean, text: string) => {
    events.push({ t: Date.now() - t0, kind: "mark", id, present, detail: text });
  });
  await page.addInitScript((ids: readonly string[]) => {
    const seen = new Map<string, string | null>();
    const check = (): void => {
      for (const id of ids) {
        const text = document.getElementById(id)?.textContent ?? null;
        if (seen.get(id) === text) continue;
        seen.set(id, text);
        void (
          globalThis as unknown as {
            s5Mark(id: string, present: boolean, text: string): Promise<void>;
          }
        ).s5Mark(id, text !== null, text ?? "");
      }
    };
    new MutationObserver(check).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, tracked);
  const dump = async (): Promise<string> => {
    const dom = await page
      .evaluate(
        () =>
          document.querySelector("[data-project-application]")?.outerHTML ??
          document.body.outerHTML,
      )
      .catch((error: unknown) => String(error));
    return `${dom.replace(/<script>[\s\S]*?<\/script>/gu, "<script/>").slice(0, 6000)}\nEVENTS\n${events
      .slice(-160)
      .map(
        (event) =>
          `${event.t} ${event.kind} #${event.seq ?? ""} ${event.path ?? event.id ?? ""} ${event.present ?? ""} ${event.body ?? ""} ${event.detail ?? ""}`,
      )
      .join("\n")}\nERRORS ${errors.join("; ")}\nCONSOLE ${consoleLines.slice(-40).join("\n")}`;
  };
  const now = () => Date.now() - t0;
  const waitUntil = async <A>(
    label: string,
    fn: (arg: A) => boolean,
    arg: A,
    timeout = 60_000,
  ): Promise<number> => {
    try {
      await page.waitForFunction(fn as (arg: unknown) => boolean, arg as unknown, { timeout });
    } catch (error) {
      throw new Error(`${label} did not happen\n${(await dump()).slice(-12_000)}`, {
        cause: error,
      });
    }
    return now();
  };
  const present = (id: string) =>
    waitUntil(`#${id}`, (selector) => document.getElementById(selector) !== null, id);
  const requestsOf = (path: string, from: number) =>
    events.filter((event) => event.kind === "request" && event.path === path && event.t >= from);
  const outcome = (event: NavEvent) =>
    events.find(
      (other) => other.seq === event.seq && (other.kind === "finished" || other.kind === "failed"),
    );
  const documents = () =>
    events.filter((event) => event.kind === "request" && event.type === "document").length;
  const eventually = async (
    label: string,
    condition: () => boolean | Promise<boolean>,
    timeout = 60_000,
  ): Promise<void> => {
    await expect
      .poll(condition, { timeout, interval: 50 })
      .toBe(true)
      .catch(async (error: unknown) => {
        throw new Error(`${label}\n${(await dump()).slice(-12_000)}`, { cause: error });
      });
  };
  /** Route receipts since `from`, answered: kind, pathname and image. */
  const receipts = (from: number) =>
    requestsOf("/__karst/ui/route-receipt", from).map((event) => {
      const answer = JSON.parse(outcome(event)?.detail ?? "{}") as {
        kind?: string;
        route?: { url: { pathname: string }; releaseImageId: string };
      };
      return {
        kind: answer.kind,
        path: answer.route?.url.pathname,
        image: answer.route?.releaseImageId,
        t: event.t,
      };
    });
  const receiptAfter = async (from: number) => {
    await eventually("route receipt", () => receipts(from).some((row) => row.kind !== undefined));
    return receipts(from).find((row) => row.kind !== undefined)!;
  };
  const deliveryOf = (request: NavEvent) =>
    events
      .find((event) => event.kind === "response" && event.seq === request.seq)
      ?.detail?.split(" ")[1];
  const settlesOf = (deliveryId: string, from = 0) =>
    requestsOf("/__karst/ui/settle", from)
      .filter((event) => event.body?.includes(deliveryId) === true)
      .map((event) => (JSON.parse(event.body!) as { outcome: string }).outcome);
  const levelOf = (event: NavEvent) => (JSON.parse(event.body!) as { routeId: string }).routeId;
  /** A refresh settles once: no navigation intent or level request follows its receipt for 1.5 s. */
  const quietAfter = async (from: number): Promise<void> => {
    await delay(1_500);
    expect(
      [...requestsOf("/__karst/ui/navigate", from), ...requestsOf("/__karst/ui/frames", from)].map(
        (event) => `${event.t} ${event.path} ${event.body}`,
      ),
    ).toEqual([]);
  };
  const life = () => page.evaluate(() => (globalThis as { __s5Life?: string[] }).__s5Life ?? []);
  const actionRequests = (text: string, from: number) =>
    events.filter(
      (event) =>
        event.kind === "request" &&
        event.path?.startsWith("/_server/") === true &&
        event.t >= from &&
        event.body?.includes(text) === true,
    );
  const faultDiagnostics = (from: number) =>
    requestsOf("/__karst/project/diagnostics", from)
      .map((event) => event.body ?? "")
      .filter((body) =>
        /KST_UI_DELIVERY_FAILED_AFTER_APPLY|KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY|KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(
          body,
        ),
      );
  /**
   * The latest document's bootstrap finished: its project event feed opened. The bootstrap enables
   * streamed navigation and then starts that feed, so a link followed earlier correctly takes the
   * document path and one followed after this streams.
   */
  const bootstrapped = async (): Promise<void> => {
    await eventually(
      "bootstrap installed",
      () => {
        const document = events
          .filter((event) => event.kind === "request" && event.type === "document")
          .at(-1);
        return (
          document !== undefined && requestsOf("/__karst/project/events", document.t).length > 0
        );
      },
      90_000,
    );
    await layoutHydrated(page);
  };
  return {
    t0,
    events,
    errors,
    consoleLines,
    dump,
    now,
    waitUntil,
    present,
    requestsOf,
    outcome,
    documents,
    eventually,
    receipts,
    receiptAfter,
    deliveryOf,
    settlesOf,
    levelOf,
    quietAfter,
    life,
    actionRequests,
    faultDiagnostics,
    bootstrapped,
  };
}

/** The shared layout's islands answer input: `#inc` raises `#count`. */
function layoutHydrated(page: Page): Promise<unknown> {
  return page.waitForFunction(
    () => {
      document.querySelector<HTMLButtonElement>("#inc")?.click();
      return (document.querySelector("#count")?.textContent ?? "0") !== "0";
    },
    undefined,
    { timeout: 90_000 },
  );
}

type ControlStatus = Extract<
  Awaited<ReturnType<typeof inspectControlServer>>,
  { readonly service: "running" }
>["status"];

async function loadHarness(): Promise<InstalledHarness> {
  return (await import(
    pathToFileURL(join(REPO, "tools/standalone-distribution/harness.mjs")).href
  )) as InstalledHarness;
}

/**
 * One installed project's service across restarts: checkout-denied start/stop, control status,
 * native source edits settled to the next served revision, and document requests.
 */
async function openService(project: InstalledProject) {
  const [
    { nodeProjectRootFileSystem, validateProjectRoot },
    { nodeDuplexChannel },
    { inspectControlServer: inspectControl, exportControl },
    harness,
  ] = await Promise.all([
    import("@karst/project-service"),
    import("@karst/os/node"),
    import("../src/project/control-client.js"),
    loadHarness(),
  ]);
  const found = await validateProjectRoot(project.projectPath, nodeProjectRootFileSystem);
  let running: InstalledRunning | undefined;
  let served: ServedReceipt | undefined;
  const current = (): InstalledRunning => {
    if (running === undefined) throw new Error("installed project service is stopped");
    return running;
  };
  const service = {
    get url(): string {
      return current().browserUrl;
    },
    log: (): string => running?.log() ?? "stopped",
    async start(): Promise<void> {
      // A PGlite worker retries its 15 s launch-ownership window under host load; allow several.
      running = await harness
        .startInstalledProjectService({
          project,
          repositoryRoot: REPO,
          denyCheckout: true,
          startupTimeoutMs: 420_000,
        })
        .catch(async (error: unknown) => {
          // The activity log keeps each line's diagnostic detail, which the terminal omits.
          const activity = (await readActivityLog(project.projectPath))
            .split("\n")
            .slice(-40)
            .join("\n");
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}\nactivity.log tail:\n${activity}`,
            { cause: error },
          );
        });
      expect(running.checkoutDenial).toMatchObject({ outcome: "ENOENT" });
      // The release's default boundary mode runs authoring in its Worker (dist/authoring-worker.js).
      const pid = running.child.pid;
      expect(pid !== undefined && (await processTreeHasThread(pid, "karst-authoring"))).toBe(true);
      served = running.opening.receipt;
    },
    async stop(): Promise<void> {
      const stopping = running;
      running = undefined;
      if (stopping !== undefined) await harness.stopInstalledProjectService(stopping);
    },
    async restart(): Promise<void> {
      await service.stop();
      await service.start();
    },
    async inspect(): Promise<ControlStatus> {
      const inspected = await inspectControl(found, nodeDuplexChannel);
      if (inspected.service !== "running") throw new Error("installed project service is stopped");
      return inspected.status;
    },
    /** The control `export` of the accepted head (the release's dist/karst-export.js port). */
    export: (name: string) => exportControl(found, nodeDuplexChannel, { name }),
    /** Saves `sources` and returns the next served revision's receipt. */
    async edit(name: string, sources: readonly SourceFile[]): Promise<ServedReceipt> {
      if (served === undefined) throw new Error("installed project service has no served revision");
      served = await harness.advanceInstalledRevision(
        current(),
        served,
        name,
        sources,
        Date.now() + 300_000,
      );
      return served;
    },
    document: (): Promise<ProjectDocument> =>
      fetchDocument(current().browserUrl).catch(async (error: unknown) => {
        const activity = (await readActivityLog(project.projectPath))
          .split("\n")
          .slice(-30)
          .join("\n");
        throw new Error(
          `document request failed: ${error instanceof Error ? error.message : String(error)}\n` +
            `service log=${service.log()}\nactivity.log tail:\n${activity}`,
          { cause: error },
        );
      }),
    waitFor<T>(label: string, probe: () => Promise<T | undefined> | T | undefined): Promise<T> {
      return waitUntil(label, probe, () => `service log=${service.log()}`);
    },
  };
  return service;
}

describe.skipIf(!ENABLED)("installed release product proof", { timeout: 1_800_000 }, () => {
  const roots: string[] = [];
  let head: string;
  let release: InstalledRelease;
  let project: InstalledProject;
  let browser: Browser;

  /**
   * Each journey needs fresh accepted history, configuration and database state.
   * Native continuity and SSR select ESM explicitly; other journeys use the product default.
   */
  async function createStarterProject(executor?: "esm"): Promise<InstalledProject> {
    const { createInstalledProject } = await import("./helpers/installed-release.js");
    const parent = await mkdtemp(join(tmpdir(), "karst-installed-proof-"));
    roots.push(parent);
    const env = spawnEnv();
    env.PATH = `${join(REPO, "node_modules", ".bin")}:${env.PATH ?? ""}`;
    const projectPath = await createInstalledProject(release, parent, env);
    if (executor !== undefined) {
      const configPath = join(projectPath, "karst.config.json");
      const config = JSON.parse(await readFile(configPath, "utf8"));
      await writeFile(
        configPath,
        `${JSON.stringify(
          { ...config, execution: { ...config.execution, defaultExecutor: executor } },
          null,
          2,
        )}\n`,
        "utf8",
      );
    }
    return Object.freeze({ projectPath, localBin: join(projectPath, "node_modules/.bin/karst") });
  }

  /**
   * A created project without file pages, for the journeys that author a whole `src/app.tsx`: a
   * Router-less app or one rendering its own `createRouter` table. The configuration drops
   * `routing`, the starter's Router module and home page go, and `src/app.tsx` is Router-less.
   */
  async function createProject(executor?: "esm"): Promise<InstalledProject> {
    const project = await createStarterProject(executor);
    const configPath = join(project.projectPath, "karst.config.json");
    const { routing: _routing, ...config } = JSON.parse(await readFile(configPath, "utf8")) as {
      readonly routing?: unknown;
    };
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    await rm(join(project.projectPath, "src/router.ts"));
    await rm(join(project.projectPath, "src/routes"), { recursive: true });
    await writeFile(join(project.projectPath, "src/app.tsx"), ROUTERLESS_APP, "utf8");
    return project;
  }

  // Imports stay inside the gate so both lanes collect this file at no cost.
  beforeAll(async () => {
    const { prepareInstalledRelease } = await import("./helpers/installed-release.js");
    head = (await execFile("git", ["rev-parse", "HEAD"], { cwd: REPO })).stdout.trim();
    expect(head).toMatch(FULL_COMMIT);
    release = await prepareInstalledRelease(head);
    project = await createStarterProject();
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  }, 1_800_000);

  afterAll(async () => {
    await browser?.close();
    await Promise.all(
      roots.splice(0).map(async (root) => {
        await execFile("chmod", ["-R", "u+rwx", root]).catch(() => undefined);
        await rm(root, { recursive: true, force: true });
      }),
    );
  }, 120_000);

  it("installs the exact packed release into a pnpm project", async () => {
    const version = `0.0.0-dev.g${head}`;
    const metadata = release.metadata as {
      readonly version: string;
      readonly commit: string;
      readonly externals: {
        readonly dependencies: readonly { readonly name: string; readonly version: string }[];
      };
    };
    expect(release.version).toBe(version);
    expect(metadata).toMatchObject({ version, commit: head });

    const { projectPath, localBin } = project;
    const manifest = JSON.parse(await readFile(join(projectPath, "package.json"), "utf8")) as {
      readonly dependencies: Readonly<Record<string, string>>;
      readonly karst: { readonly createdWith: { readonly packageManager: string } };
    };
    expect(manifest.dependencies.karst).toBe(KARST_DEPENDENCY);
    expect(manifest.karst.createdWith.packageManager).toMatch(/^pnpm@/u);
    expect(sha512(await readFile(join(projectPath, ".karst-release/karst.tgz")))).toBe(
      release.integrity,
    );
    await expect(readFile(join(projectPath, "package-lock.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const installPolicy = await readFile(join(projectPath, "pnpm-workspace.yaml"), "utf8");
    expect(installPolicy).toContain("  protobufjs: true\n");
    expect(installPolicy).toContain("  '@google/genai': false\n");
    expect(installPolicy).toContain(
      "packageExtensions:\n  '@electric-sql/pglite@0.5.13':\n    optionalDependencies:\n      ws: 8.22.0\n",
    );

    const lock = await readFile(join(projectPath, "pnpm-lock.yaml"), "utf8");
    const { parse } = await import("yaml");
    const parsedLock = parse(lock) as {
      snapshots: Record<string, { optionalDependencies?: { ws?: string } }>;
    };
    const pglite = Object.entries(parsedLock.snapshots).find(
      ([key]) =>
        key === "@electric-sql/pglite@0.5.13" || key.startsWith("@electric-sql/pglite@0.5.13("),
    );
    expect(pglite?.[1].optionalDependencies?.ws).toMatch(/^8\.22\.0(?:\(|$)/u);
    expect(lock).toMatch(
      /\n {6}karst:\n {8}specifier: file:\.karst-release\/karst\.tgz\n {8}version: file:\.karst-release\/karst\.tgz[(\n]/u,
    );
    const locked =
      /\n {2}karst@file:\.karst-release\/karst\.tgz:\n {4}resolution: \{integrity: (\S+), tarball: file:\.karst-release\/karst\.tgz\}\n {4}version: (\S+)\n/u.exec(
        lock,
      );
    expect(locked?.slice(1)).toEqual([release.integrity, version]);

    expect(await installedPackageVersion(projectPath, "karst")).toBe(version);
    const expected = new Map(
      metadata.externals.dependencies.map((row) => [row.name, row.version] as const),
    );
    for (const name of ["solid-js", "@solidjs/web", "@solidjs/signals"]) {
      const installed = await installedPackageVersion(projectPath, name);
      expect(installed, name).toBe(manifest.dependencies[name]);
      if (expected.has(name)) expect(installed, name).toBe(expected.get(name));
    }
    expect(expected.get("solid-js")).toBe(manifest.dependencies["solid-js"]);

    // The Pi that `karst` resolves runs the patched agent loop: a `prepareArguments` that throws a
    // `toolResult` answers the call with it (ENVIRONMENT.md D48).
    const piCodingAgent = await realpath(
      join(
        await realpath(join(projectPath, "node_modules/karst")),
        "../@earendil-works/pi-coding-agent",
      ),
    );
    const piAgentCorePackage = createRequire(join(piCodingAgent, "package.json")).resolve(
      "@earendil-works/pi-agent-core/package.json",
    );
    const { RELEASE_PATCHES } = await import("@karst/catalog/solid-ecosystem");
    const pi = RELEASE_PATCHES.find((patch) => patch.name === "@earendil-works/pi-agent-core")!;
    expect(
      (JSON.parse(await readFile(piAgentCorePackage, "utf8")) as { version: string }).version,
    ).toBe(pi.version);
    expect(installPolicy).toContain(`  '${pi.name}@${pi.version}': ${pi.path}\n`);
    expect(await readFile(join(projectPath, pi.path), "utf8")).toBe(pi.content);
    const piPatch = pi.content;
    const agentLoopHunk = piPatch.slice(0, piPatch.indexOf("diff --git a/dist/types.d.ts"));
    const added = agentLoopHunk
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .map((line) => line.slice(1))
      .join("\n");
    expect(added).toContain("error.toolResult");
    expect(
      await readFile(join(dirname(piAgentCorePackage), "dist/agent-loop.js"), "utf8"),
    ).toContain(added);

    const reported = await execFile(localBin, ["create", "--version"], {
      cwd: projectPath,
      env: spawnEnv(),
    });
    expect(reported.stdout.trim()).toBe(version);
  });

  it("composes reads, directly edits and accepts a draft, publishes, and restarts a catalog Dialog through the installed agent and service", async () => {
    const [
      { nodeProjectRootFileSystem, validateProjectRoot },
      { nodeDuplexChannel },
      { inspectControlServer },
      { startScriptedPiResponsesServer },
      {
        createScriptedPiResponsesProvider,
        SCRIPTED_PI_RESPONSES_MODEL,
        SCRIPTED_PI_RESPONSES_MODEL_REF,
        spawnInstalledKarstAgent,
      },
    ] = await Promise.all([
      import("@karst/project-service"),
      import("@karst/os/node"),
      import("../src/project/control-client.js"),
      import("../../../tools/replay/scripted-provider.mjs"),
      import("./helpers/scripted-pi-responses-provider.js"),
    ]);
    type Status = Extract<
      Awaited<ReturnType<typeof inspectControlServer>>,
      { readonly service: "running" }
    >["status"];
    const harness = (await import(
      pathToFileURL(join(REPO, "tools/standalone-distribution/harness.mjs")).href
    )) as InstalledHarness;
    const { projectPath, localBin } = project;
    const found = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
    const inspect = async (): Promise<Status> => {
      const inspected = await inspectControlServer(found, nodeDuplexChannel);
      if (inspected.service !== "running") throw new Error("installed project service is stopped");
      return inspected.status;
    };
    const waitFor = async <T>(label: string, probe: () => Promise<T | undefined>): Promise<T> => {
      const deadline = Date.now() + 180_000;
      let last: unknown;
      while (Date.now() < deadline) {
        try {
          const value = await probe();
          if (value !== undefined) return value;
        } catch (error) {
          last = error;
        }
        await delay(100);
      }
      throw new Error(
        `${label} timed out${last instanceof Error ? `: ${last.message}` : ""}; ` +
          `service log=${running?.log() ?? "stopped"}`,
      );
    };
    const served = (seq: number) =>
      waitFor(`accepted seq ${seq} served`, async () => {
        const status = await inspect();
        return status.session.kind === "accepted" &&
          status.session.head.seq === seq &&
          status.sourceSynchronization.kind === "synchronized" &&
          status.delivery.kind === "served" &&
          status.delivery.acceptedHead.seq === seq &&
          status.application.kind === "active" &&
          status.application.acceptedHead.seq === seq &&
          status.promotion.kind === "served" &&
          status.promotion.availability === "active" &&
          status.promotion.acceptedHead.seq === seq &&
          status.promotion.publicationRef === status.application.publicationRef
          ? status
          : undefined;
      });
    const start = async (): Promise<InstalledRunning> => {
      const started = await harness.startInstalledProjectService({
        project,
        repositoryRoot: REPO,
        denyCheckout: true,
      });
      expect(started.checkoutDenial).toMatchObject({ outcome: "ENOENT" });
      return started;
    };

    // Keep the pending change observable until the next explicit direct accept_draft call.
    const configPath = join(projectPath, "karst.config.json");
    const originalConfig = await readFile(configPath, "utf8");
    const config = JSON.parse(originalConfig) as Record<string, unknown>;
    const approvalMarker = "src/approval-marker.ts";
    // Its explicit removal makes this disposable change require approval, even for a small App edit.
    await writeFile(
      join(projectPath, approvalMarker),
      "export const approvalMarker = true;\n",
      "utf8",
    );
    await writeFile(
      configPath,
      `${JSON.stringify(
        {
          ...config,
          agent: {
            ...(config.agent as Record<string, unknown>),
            protocols: ["patch", "source-edit"],
          },
          admission: { confirmations: { enabled: true, removals: true } },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    let running: InstalledRunning | undefined;
    const context = await browser.newContext();
    try {
      running = await start();
      const opening = await inspect();
      if (opening.session.kind !== "accepted") throw new Error("expected an accepted bootstrap");
      expect(opening.application.kind).toBe("active");
      expect(opening.promotion).toMatchObject({ kind: "served", availability: "active" });
      const dialogSeq = opening.session.head.seq + 1;

      const acceptArguments: Record<string, unknown> = {};
      const server = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_MODEL,
        userPrompt: AGENT_PROMPT,
        expectedToolNames: [...SCRIPTED_DRAFT_TOOLS, "codemode"],
        finalAssistantText: AGENT_FINAL_TEXT,
        turns: [
          {
            call: {
              id: "fc_composed_reads",
              callId: "call_composed_reads",
              name: "codemode",
              arguments: {
                code: `
const [listed, searched] = await Promise.all([
  tools.source_list({ pathPrefix: "src/" }),
  tools.source_search({ query: "export default function Home", pathPrefix: "src/" }),
]);
if (listed.outcome !== "listed" || searched.outcome !== "searched") {
  throw new Error("installed composed source discovery did not succeed");
}
const path = searched.rows[0]?.path;
if (path !== "src/routes/index.tsx" || !listed.rows.some(file => file.path === path)) {
  throw new Error("installed composed discovery selected the wrong source");
}
const read = await tools.source_read({ selections: [{ path }] });
if (read.outcome !== "read") throw new Error("installed dependent source read did not succeed");
text({ listed: listed.outcome, searched: searched.outcome, read });
`,
              },
            },
            textResult: true,
            expectResult: (output) => {
              expect(typeof output.text).toBe("string");
              const text = String(output.text);
              // Upstream Pi prepends completion and timing before the script's text output.
              const header = /^Script completed\nWall time \d+\.\d+ seconds\nOutput:\n/u.exec(text);
              if (header === null) throw new Error(`installed Codemode did not complete: ${text}`);
              expect(JSON.parse(text.slice(header[0].length).trim())).toMatchObject({
                listed: "listed",
                searched: "searched",
                read: {
                  outcome: "read",
                  rows: [{ path: HOME_PAGE_PATH, text: STARTER_HOME }],
                },
              });
            },
          },
          {
            call: {
              id: "fc_source_edit",
              callId: "call_source_edit",
              name: "source_edit",
              arguments: {
                files: [
                  {
                    kind: "replace",
                    path: HOME_PAGE_PATH,
                    replacements: [{ oldText: STARTER_HOME, newText: DIALOG_HOME }],
                  },
                  { kind: "delete", path: approvalMarker },
                ],
              },
            },
            expectResult: (draft) => {
              expect(draft, JSON.stringify(draft)).toMatchObject({
                revision: 1,
                status: "confirmation-required",
                target: { kind: "project" },
                confirmation: { assessmentId: expect.any(String), reasons: expect.any(Array) },
              });
              // The model's text leaves the basis and draft envelope to structuredContent.
              expect(draft).not.toHaveProperty("basis");
              expect(draft).not.toHaveProperty("draft");
              // Scripted human approval relays the host's exact opaque assessment.
              const confirmation = draft.confirmation as {
                assessmentId: string;
                reasons: string[];
              };
              acceptArguments.confirmation = {
                assessmentId: confirmation.assessmentId,
                reasons: confirmation.reasons,
              };
            },
            afterResult: async () => {
              expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(STARTER_HOME);
              expect(await readFile(join(projectPath, approvalMarker), "utf8")).toBe(
                "export const approvalMarker = true;\n",
              );
              expect((await inspect()).session).toEqual(opening.session);
            },
          },
          {
            call: {
              id: "fc_accept_draft",
              callId: "call_accept_draft",
              name: "accept_draft",
              arguments: acceptArguments,
            },
            // The saved head is checked as served below; the model's text carries no basis.
            expectResult: (accepted) => {
              expect(accepted, JSON.stringify(accepted)).toMatchObject({
                revision: 1,
                status: "saved",
                target: { kind: "project" },
              });
              expect(accepted).not.toHaveProperty("savedBasis");
            },
          },
        ],
      });
      let agent: ReturnType<typeof spawnInstalledKarstAgent> | undefined;
      try {
        const provider = await createScriptedPiResponsesProvider({
          baseUrl: server.baseUrl,
          path: spawnEnv().PATH,
        });
        roots.push(provider.root);
        const env = spawnEnv();
        for (const name of PROVIDER_SECRET_NAMES) delete env[name];
        agent = spawnInstalledKarstAgent({
          localBin,
          projectPath,
          model: SCRIPTED_PI_RESPONSES_MODEL_REF,
          reasoning: "low",
          env: {
            ...env,
            ...provider.environmentOverlay,
            KARST_PI_PRESENTATION_PROFILE: "codemode",
          },
          prompt: AGENT_PROMPT,
        });
        const running = agent;
        const exited = await Promise.race([
          running.wait,
          delay(600_000).then(() => {
            throw new Error(
              `karst agent timed out\nstdout=${running.stdout()}\nstderr=${running.stderr()}`,
            );
          }),
        ]);
        if (server.failure !== undefined) {
          throw new Error(`${server.failure.message}\nstderr=${running.stderr()}`, {
            cause: server.failure,
          });
        }
        expect(exited, `stdout=${running.stdout()}\nstderr=${running.stderr()}`).toEqual({
          code: 0,
          signal: null,
        });
        server.assertComplete();
        expect(server.calls.map((call) => call.name)).toEqual([
          "codemode",
          "source_edit",
          "accept_draft",
        ]);
        expect(running.stdout()).toContain(AGENT_FINAL_TEXT);
      } finally {
        agent?.child.kill("SIGTERM");
        await agent?.wait.catch(() => undefined);
        await server.close().catch(() => undefined);
      }

      const live = await served(dialogSeq);
      expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(DIALOG_HOME);
      await expect(readFile(join(projectPath, approvalMarker), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
      const published = await harness.fetchPublishedProject(running.browserUrl);
      if (live.application.kind !== "active" || live.session.kind !== "accepted")
        throw new Error("Dialog revision is not active");
      expect(published.versionId).toBe(live.application.versionId);
      expect(published.publicationRef).toBe(live.application.publicationRef);
      expect(published.stylesheetBytes.toString("utf8")).toMatch(/\.fixed\s*\{/u);
      expect(published.stylesheetBytes.toString("utf8")).toMatch(/\.bg-background(?:,|\s*\{)/u);
      // A CSR project's entry is wrapped in the generated `karst/helm` root.
      const specifiers = [
        "@solidjs/meta",
        "@solidjs/router",
        "@solidjs/router/fs",
        "karst/catalog",
        "karst/helm",
      ];
      const servedEcosystem = await harness.servedEcosystemModule(
        project,
        running.browserUrl,
        published,
      );

      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(running.browserUrl, { waitUntil: "domcontentloaded" });
      // Helm starts closed in a fresh tab, so the authored controls are clear.
      const trigger = page.getByRole("button", { name: "Open accepted" });
      await trigger.waitFor({ timeout: 60_000 });
      await page.locator("[data-helm-shell][data-state=closed]").waitFor({ state: "attached" });
      await trigger.click({ timeout: 60_000 });
      await page.waitForFunction(
        () =>
          document.querySelector('[role="dialog"]')?.textContent?.includes("Accepted Dialog") ===
          true,
      );
      const observed = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!(dialog instanceof HTMLElement)) throw new Error("installed Dialog did not render");
        return {
          rootIsDocument: dialog.getRootNode() === document,
          anyShadow: [...document.querySelectorAll("*")].some(
            (element) => element.shadowRoot !== null,
          ),
          // The catalog overlay is fixed over the page and centres the content inside it.
          overlayPosition:
            dialog.parentElement === null ? null : getComputedStyle(dialog.parentElement).position,
          backgroundColor: getComputedStyle(dialog).backgroundColor,
        };
      });
      expect(observed).toMatchObject({
        rootIsDocument: true,
        anyShadow: false,
        overlayPosition: "fixed",
      });
      expect(observed.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(pageErrors).toEqual([]);
      await page.close();

      await waitFor("agent attachment released", async () =>
        (await inspect()).agent.kind === "none" ? true : undefined,
      );
      const stopping = running;
      running = undefined;
      await harness.stopInstalledProjectService(stopping);
      running = await start();
      const restarted = await inspect();
      expect(restarted.session).toEqual(live.session);
      expect(restarted.promotion).toMatchObject({
        kind: "served",
        availability: "active",
        versionId: published.versionId,
        publicationRef: published.publicationRef,
      });
      expect(await readFile(join(projectPath, HOME_PAGE_PATH), "utf8")).toBe(DIALOG_HOME);
      expect(await harness.fetchPublishedProject(running.browserUrl)).toEqual(published);
      const stopped = running;
      running = undefined;
      await harness.stopInstalledProjectService(stopped);
      // Stopped, so the history read can take the lease: the acquired candidate, the accepted
      // publication and the served bytes are one ecosystem module requested by these specifiers.
      const [publication] = await harness.readInstalledPublications(projectPath, [
        { head: live.session.head, publicationRef: published.publicationRef },
      ]);
      harness.assertEcosystemPublicationBytes({
        receipt: publication!.receipt,
        files: publication!.material.files,
        ...servedEcosystem,
        expectedSpecifiers: specifiers,
      });

      // The generated build script on the authored Dialog: `karst types` regenerates the
      // collection types, then the Vite build (Solid and Tailwind plugins) runs. Those plugins exist
      // only in installed projects; the checkout path cannot run them.
      for (const script of ["build"]) {
        const result = await execFile("pnpm", ["run", script], {
          cwd: projectPath,
          env: spawnEnv(),
          timeout: 300_000,
          maxBuffer: 16 * 1024 * 1024,
        }).catch((error: { code?: unknown; stdout?: string; stderr?: string }) => {
          throw new Error(
            `pnpm run ${script} exited ${String(error.code)}\n${error.stdout}\n${error.stderr}`,
          );
        });
        expect(result.stdout, script).toContain("karst-env.d.ts");
      }
      await expect(readFile(join(projectPath, "karst-env.d.ts"), "utf8")).resolves.not.toBe("");
      await expect(
        readFile(join(projectPath, "dist/client/index.html"), "utf8"),
      ).resolves.toContain("<");
      expect(
        (await readdir(join(projectPath, "dist/client/assets"))).some((name) =>
          name.endsWith(".js"),
        ),
      ).toBe(true);
    } finally {
      await context.close();
      if (running !== undefined)
        await harness.stopInstalledProjectService(running).catch(() => undefined);
      await writeFile(configPath, originalConfig, "utf8");
      await rm(join(projectPath, approvalMarker), { force: true });
    }
  });

  // ── SSR qualification ───────────────────────────────────────────────────────────────────────

  it("native For occurrences preserve independent drafts through installed edits and restart", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const app = (label: string, rows: readonly string[], asynchronous = false): SourceFile => ({
      path: "src/app.tsx",
      source: `import { createSignal, createMemo, For, Loading } from "solid-js";
import "./app.css";
export function Row(props: { label: string }) {
  const [draft, setDraft] = createSignal("");
  const first = draft();
  const ready = createMemo(${asynchronous ? "async " : ""}() => "${asynchronous ? "ready" : "before"}");
  return <div><input data-row={props.label} data-first={first} value={draft()}
    onInput={event => setDraft(event.currentTarget.value)} /><span data-ready>{ready()}</span></div>;
}
export default function App() {
  return <section><h1 id="label">${label}</h1>
    <Loading fallback={<b>loading</b>}>
      <For each={${JSON.stringify(rows)}} keyed={row => row}>{row => <Row label={row()} />}</For>
    </Loading>
  </section>;
}
`,
    });
    await writeFile(
      join(project.projectPath, "src/app.tsx"),
      app("Rows before", ["a", "b", "c"]).source,
    );
    const service = await openService(project);
    const context = await browser.newContext();
    const values = (page: Page) =>
      page.locator("input[data-row]").evaluateAll((nodes) =>
        nodes.map((node) => ({
          label: node.getAttribute("data-row"),
          first: node.getAttribute("data-first"),
          value: (node as HTMLInputElement).value,
        })),
      );
    const fill = async (page: Page) => {
      for (const [index, value] of ["A", "B", "C"].entries())
        await page.locator("input[data-row]").nth(index).fill(value);
    };
    try {
      await service.start();
      let page = await context.newPage();
      const errors: string[] = [];
      let loads = 0;
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads++;
      });
      await page.goto(service.url);
      await installed(page, "Rows before");
      await fill(page);
      await service.edit("async native row reorder", [app("Rows after", ["c", "a", "d"], true)]);
      await installed(page, "Rows after");
      await expect
        .poll(() => page.locator("[data-ready]").allTextContents(), { timeout: 30_000 })
        .toEqual(["ready", "ready", "ready"]);
      expect(await values(page)).toEqual([
        { label: "c", first: "C", value: "C" },
        { label: "a", first: "A", value: "A" },
        { label: "d", first: "", value: "" },
      ]);
      expect(loads).toBe(1);
      await page.close();

      await service.edit("duplicate rows", [app("Duplicates before", ["a", "a", "b"])]);
      page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(service.url);
      await installed(page, "Duplicates before");
      await fill(page);
      const successor = app("Duplicates after", ["b", "a", "a"]);
      await service.edit("duplicate row reorder", [successor]);
      await installed(page, "Duplicates after");
      expect((await values(page)).map((row) => [row.first, row.value])).toEqual([
        ["C", "C"],
        ["A", "A"],
        ["B", "B"],
      ]);
      await page.locator("input[data-row]").nth(1).fill("independent");
      expect((await values(page)).map((row) => row.value)).toEqual(["C", "independent", "B"]);
      expect(errors).toEqual([]);
      const published = await harness.fetchPublishedProject(service.url);
      await page.close();
      await service.restart();
      expect(await readFile(join(project.projectPath, successor.path), "utf8")).toBe(
        successor.source,
      );
      expect(await harness.fetchPublishedProject(service.url)).toEqual(published);
      const restarted = await context.newPage();
      restarted.on("pageerror", (error) => errors.push(error.message));
      await restarted.goto(service.url);
      await installed(restarted, "Duplicates after");
      expect(await values(restarted)).toEqual([
        { label: "b", first: "", value: "" },
        { label: "a", first: "", value: "" },
        { label: "a", first: "", value: "" },
      ]);
      await fill(restarted);
      expect((await values(restarted)).map((row) => row.value)).toEqual(["A", "B", "C"]);
      expect(errors).toEqual([]);
      // The authoring Worker loads the release's export port by module URL and streams the tree.
      const exported = await service.export("rows");
      if (exported === "stopped" || exported.outcome !== "exported")
        throw new Error(`installed export refused: ${JSON.stringify(exported)}`);
      expect(new TextDecoder().decode(exported.files.get(successor.path))).toBe(successor.source);
    } finally {
      await context.close();
      await service.stop();
    }
  });

  it("installs library imports in place and loads only their modules", async () => {
    const project = await createProject();
    // One root per specifier: DatePicker adds no specifier and loads its lazy catalog part on first
    // render; the first `karst/programs` import (the Counter-tab incident) links a new
    // roster against the same partition.
    const app = (
      label: string,
      input: { readonly datePicker?: boolean; readonly program?: boolean } = {},
    ): SourceFile => ({
      path: "src/app.tsx",
      source: `import { createSignal, Show } from "solid-js";
import { Button${input.datePicker ? ", DatePicker" : ""} } from "karst/catalog";
${input.program ? 'import { Program } from "karst/programs";\n' : ""}import "./app.css";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <section><h1 id="label">${label}</h1>
    <Button onClick={() => setCount(count() + 1)}>Increment</Button>
    <output id="count">{count()}</output>${
      input.datePicker
        ? `
    <DatePicker label="Due" />`
        : ""
    }
    <Show when={count() < 0}>${input.program ? '<Program name="counter" />' : "<span />"}</Show>
  </section>;
}
`,
    });
    await writeFile(join(project.projectPath, "src/app.tsx"), app("Button only").source);
    const service = await openService(project);
    const context = await browser.newContext();
    type Fetched = Readonly<{ url: string; kind: "partition" | "link" | "extension" | "other" }>;
    try {
      await service.start();
      const page = await context.newPage();
      const errors: string[] = [];
      const fetched: Promise<Fetched>[] = [];
      let loads = 0;
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads++;
      });
      page.on("response", (response) => {
        if (!/\/m\/(?:r\/)?b3-[0-9a-f]+\.js$/u.test(new URL(response.url()).pathname)) return;
        fetched.push(
          response.body().then((body) => {
            const head = body.subarray(0, 400).toString("utf8");
            return {
              url: response.url(),
              kind: head.includes("// library-module ")
                ? "partition"
                : head.includes("// library-link ")
                  ? "link"
                  : head.includes("// library-extension ")
                    ? "extension"
                    : "other",
            };
          }),
        );
      });
      /** The modules fetched since the last call. */
      let seen = 0;
      const phase = async (): Promise<Fetched[]> => {
        // The page holds its event stream open, so `networkidle` never settles: wait for a quiet second.
        for (let size = -1; size !== fetched.length;) {
          size = fetched.length;
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        const rows = await Promise.all(fetched.slice(seen));
        seen = rows.length + seen;
        return rows;
      };
      const count = () => page.locator("#count").textContent();
      const increment = async (times: number) => {
        for (let index = 0; index < times; index++)
          await page.getByRole("button", { name: "Increment" }).click();
      };
      const library = (rows: readonly Fetched[]) => rows.filter((row) => row.kind !== "other");

      await page.goto(service.url);
      await installed(page, "Button only");
      await increment(3);
      expect(await count()).toBe("3");
      const cold = await phase();
      const coldUrls = new Set(cold.map((row) => row.url));
      expect(library(cold).some((row) => row.kind === "link")).toBe(true);

      await service.edit("add DatePicker", [app("Date picker", { datePicker: true })]);
      await installed(page, "Date picker");
      await expect
        .poll(() => page.getByRole("button", { name: "Open Due calendar" }).count(), {
          timeout: 30_000,
        })
        .toBe(1);
      const dated = await phase();
      // Selective loading: the Button page never fetched the date picker's library modules.
      const datePicker = library(dated);
      expect(datePicker.length).toBeGreaterThan(0);
      expect(datePicker.every((row) => row.kind === "partition" && !coldUrls.has(row.url))).toBe(
        true,
      );
      expect(await count()).toBe("3");

      await service.edit("first programs import", [
        app("Program", { datePicker: true, program: true }),
      ]);
      await installed(page, "Program");
      const program = await phase();
      // A new roster links in place: one new link, and the modules only its new root needs.
      expect(library(program).filter((row) => row.kind === "link")).toHaveLength(1);
      expect(await count()).toBe("3");
      await increment(1);
      expect(await count()).toBe("4");
      expect(await page.getByRole("button", { name: "Open Due calendar" }).count()).toBe(1);

      await service.edit("remove programs import", [app("Removed", { datePicker: true })]);
      await installed(page, "Removed");
      await service.edit("re-add programs import", [
        app("Re-added", { datePicker: true, program: true }),
      ]);
      await installed(page, "Re-added");
      // Removing and re-adding the import loads nothing new: every library module is evaluated.
      expect(library(await phase())).toEqual([]);
      expect(await count()).toBe("4");

      expect(loads).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await service.stop();
    }
  });

  it("binds a direct import of a partition-held package to its held root, in place", async () => {
    const { decodeLibraryPartition, libraryPartitionClosure } =
      await import("../../client-compiler/src/compile/library-partition.js");
    const project = await createProject();
    // The catalog reaches `@floating-ui/dom` through Kobalte; the shipped partition holds it with
    // the names the catalog uses (`computePosition`), not `detectOverflow`.
    const partition = decodeLibraryPartition(
      await readFile(join(project.projectPath, "node_modules/karst/frozen/library-partition.bin")),
    );
    const held = partition.held.find((row) => row.file.startsWith("@floating-ui/dom@"));
    if (held === undefined) throw new Error("the shipped partition holds no @floating-ui/dom root");
    expect(held.exports).toContain("computePosition");
    expect(held.exports).not.toContain("detectOverflow");
    const version = held.file.slice("@floating-ui/dom@".length, held.file.indexOf(":"));
    // A dependency is added by stopping the service, running the package manager and restarting.
    await execFile("pnpm", ["add", "--save-exact", "--offline", `@floating-ui/dom@${version}`], {
      cwd: project.projectPath,
      env: spawnEnv(),
      timeout: 300_000,
    });
    const app = (label: string, imported?: "computePosition" | "detectOverflow"): SourceFile => ({
      path: "src/app.tsx",
      source: `import { createSignal } from "solid-js";
import { Button } from "karst/catalog";
${imported === undefined ? "" : `import { ${imported} } from "@floating-ui/dom";\n`}import "./app.css";
export default function App() {
  const [count, setCount] = createSignal(0);
  const [placement, setPlacement] = createSignal("none");
  return <section><h1 id="label">${label}</h1>
    <Button onClick={() => setCount(count() + 1)}>Increment</Button>
    <output id="count">{count()}</output>
    <span id="anchor">anchor</span><div id="tip" style={{ position: "absolute" }}>tip</div>${
      imported === "computePosition"
        ? `
    <button id="place" onClick={() => void computePosition(document.getElementById("anchor")!, document.getElementById("tip")!)
      .then((position) => setPlacement(position.placement))}>Place</button>`
        : imported === "detectOverflow"
          ? `
    <output id="overflow">{typeof detectOverflow}</output>`
          : ""
    }
    <output id="placement">{placement()}</output>
  </section>;
}
`,
    });
    await writeFile(join(project.projectPath, "src/app.tsx"), app("Button only").source);
    const service = await openService(project);
    const context = await browser.newContext();
    type Fetched = Readonly<{ url: string; kind: "partition" | "link" | "extension" | "other" }>;
    try {
      await service.start();
      const page = await context.newPage();
      const errors: string[] = [];
      const fetched: Promise<Fetched>[] = [];
      let loads = 0;
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads++;
      });
      page.on("response", (response) => {
        if (!/\/m\/(?:r\/)?b3-[0-9a-f]+\.js$/u.test(new URL(response.url()).pathname)) return;
        fetched.push(
          response.body().then((body) => {
            const head = body.subarray(0, 400).toString("utf8");
            return {
              url: new URL(response.url()).pathname,
              // Generated Lucide modules carry no header, so the partition decides.
              kind: partition.modules.has(new URL(response.url()).pathname)
                ? "partition"
                : head.includes("// library-link ")
                  ? "link"
                  : head.includes("// library-extension ")
                    ? "extension"
                    : "other",
            };
          }),
        );
      });
      let seen = 0;
      const phase = async (): Promise<Fetched[]> => {
        for (let size = -1; size !== fetched.length;) {
          size = fetched.length;
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        const rows = await Promise.all(fetched.slice(seen));
        seen = rows.length + seen;
        return rows;
      };
      const count = () => page.locator("#count").textContent();
      const library = (rows: readonly Fetched[]) => rows.filter((row) => row.kind !== "other");

      await page.goto(service.url);
      await installed(page, "Button only");
      for (let index = 0; index < 3; index++)
        await page.getByRole("button", { name: "Increment" }).click();
      expect(await count()).toBe("3");
      const evaluated = new Set(library(await phase()).map((row) => row.url));

      await service.edit("import computePosition", [app("Held", "computePosition")]);
      await installed(page, "Held");
      const added = library(await phase());
      // One new link; the partition modules are the held root and what of its closure the page
      // had not loaded. Nothing compiles: no extension module.
      expect(added.filter((row) => row.kind === "link")).toHaveLength(1);
      expect(added.some((row) => row.kind === "extension")).toBe(false);
      const partitionRows = added
        .filter((row) => row.kind === "partition")
        .map((row) => row.url)
        .sort();
      expect(partitionRows).toEqual(
        [...libraryPartitionClosure(partition, [held.url])]
          .filter((url) => !evaluated.has(url))
          .sort(),
      );
      expect(partitionRows).toContain(held.url);
      await page.locator("#place").click();
      await expect
        .poll(() => page.locator("#placement").textContent(), { timeout: 10_000 })
        .toBe("bottom");
      expect(await count()).toBe("3");

      // A name the held root does not keep refuses with a coded diagnostic; the page keeps running.
      const before = (await readActivityLog(project.projectPath)).length;
      await writeFile(
        join(project.projectPath, "src/app.tsx"),
        app("Unkept", "detectOverflow").source,
      );
      const refusal = await waitUntil(
        "KST_HELD_LIBRARY_EXPORT_UNAVAILABLE refusal",
        async () =>
          (await readActivityLog(project.projectPath))
            .slice(before)
            .split("\n")
            .find((line) =>
              line.includes("workspace save refused: KST_HELD_LIBRARY_EXPORT_UNAVAILABLE "),
            ),
        () => `service log=${service.log()}`,
        120_000,
      ).catch(async (error: unknown) => {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}\nactivity.log since edit:\n` +
            (await readActivityLog(project.projectPath))
              .slice(before)
              .split("\n")
              .slice(-60)
              .join("\n"),
          { cause: error },
        );
      });
      expect(refusal).toContain('import of "detectOverflow" of "@floating-ui/dom"');
      expect(refusal).toContain('"repair":{"id":"remove-import"');
      expect(await page.locator("#label").textContent()).toBe("Held");
      expect(await count()).toBe("3");

      expect(loads).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
      await service.stop();
    }
  });

  it("delivery.ssr omitted, false, true and false again; configuration successors activate at restart and SSR takes live edits", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const { projectPath } = project;
    const marker = join(dirname(projectPath), "ssr-module-scope.log");
    const fileProbe = await startFileProbe(dirname(projectPath));
    const app = (label: string): SourceFile => ({
      path: "src/app.tsx",
      source: settingApp(label, marker, fileProbe.url),
    });
    await writeFile(join(projectPath, "src/app.tsx"), app("Setting v1").source, "utf8");
    // New projects default off: the scaffold carries no delivery setting at all.
    expect(
      JSON.parse(await readFile(join(projectPath, "karst.config.json"), "utf8")),
    ).not.toHaveProperty("delivery");

    const service = await openService(project);
    const scan = new ScopeScan();
    const pendingInActivity = async () =>
      occurrences(await readActivityLog(projectPath), PENDING_ACTIVATION);
    const context = await browser.newContext();
    try {
      // Omitted: the CSR shell; no authored UI module evaluated on the server.
      await service.start();
      const opening = await service.inspect();
      if (opening.session.kind !== "accepted") throw new Error("expected accepted opening");
      expectCsrDocument(await service.document(), "Setting v1");

      // Explicit false resolves exactly like omitted, so the configuration digest does not move.
      await harness.writeInstalledProjectDelivery(projectPath, { ssr: false });
      expect((await service.inspect()).configuration.state).toBe("current");
      await service.restart();
      expect((await service.inspect()).session).toEqual(opening.session);
      expectCsrDocument(await service.document(), "Setting v1");

      // A changed admission configuration accepts one successor before serving unchanged source.
      await harness.writeInstalledProjectDelivery(projectPath, { ssr: true });
      expect((await service.inspect()).configuration).toMatchObject({ state: "restart-required" });
      await service.restart();
      const enabled = await service.inspect();
      expect(enabled.configuration.state).toBe("current");
      expect(enabled.session).toMatchObject({
        kind: "accepted",
        head: { seq: opening.session.head.seq + 1 },
      });
      expect(await readFile(join(projectPath, "src/app.tsx"), "utf8")).toBe(
        app("Setting v1").source,
      );
      expectSsrDocument(await service.document(), "Setting v1");
      // The worker's module-scope probe is a fetch the render does not await.
      await waitUntil(
        "ssr module-scope marker",
        async () =>
          (await markerText(marker))?.includes("ui module scope evaluated") ? true : undefined,
        () => `marker=${marker}`,
        10_000,
      );
      expect(occurrences(service.log(), PENDING_ACTIVATION)).toBe(0);
      expect(await pendingInActivity()).toBe(0);
      await service.restart();
      expect((await service.inspect()).session).toEqual(enabled.session);
      expectSsrDocument(await service.document(), "Setting v1");

      // An authored successor retains SSR with the rendered text and its witness.
      await service.edit("ssr successor", [app("Setting v2")]);
      const ssrDocument = await service.document();
      expect(expectSsrDocument(ssrDocument, "Setting v2", 'id="draft"')).toContain("Setting v2");
      // The worker's module-scope probe is a fetch the render does not await.
      await waitUntil(
        "ssr module-scope marker",
        async () =>
          (await markerText(marker))?.includes("ui module scope evaluated") ? true : undefined,
        () => `marker=${marker}`,
        10_000,
      );
      scan.add("setting ssr document", ssrDocument.html, "document");
      const published = await harness.fetchPublishedProject(service.url);
      scan.add("setting revision", published.revisionBytes, "data");
      scan.add("setting module", published.moduleBytes, "javascript");
      scan.add("setting stylesheet", published.stylesheetBytes, "data");

      // Chrome adopts the server nodes: the parser-inserted input is the hydrated input.
      const page = await context.newPage();
      const seen = await observePage(page, scan, "setting");
      const response = await page.goto(service.url, { waitUntil: "domcontentloaded" });
      expect(response?.status()).toBe(200);
      await installed(page, "Setting v2");
      expect(await pageState(page)).toEqual({
        serverDraftSeen: true,
        draftKept: true,
        hosts: 1,
        ssrRoots: 1,
        notice: null,
      });
      await page.locator("#draft").fill("typed");
      await page.waitForFunction(() => document.getElementById("echo")?.textContent === "typed");
      await page.locator("#inc").click();
      await page.waitForFunction(() => document.getElementById("count")?.textContent === "1");

      // After hydration the page is an ordinary CSR root: a live edit installs in place.
      await service.edit("live edit", [app("Setting v3")]);
      await installed(page, "Setting v3");
      expect(await page.locator("#draft").inputValue()).toBe("typed");
      expect((await pageState(page)).notice).toBeNull();
      expect(navigations(seen)).toBe(1);
      expect(seen.errors, seen.console.join("\n")).toEqual([]);
      const activity = await readActivityLog(projectPath);
      for (const code of ["KST_SSR_DOCUMENT_NOT_ACCEPTED", "KST_HYDRATION_FAILED"]) {
        expect(service.log()).not.toContain(code);
        expect(activity).not.toContain(code);
      }
      await page.close();
      expect(await pendingInActivity()).toBe(0);

      // Off again: another configuration successor serves CSR immediately.
      const beforeDisable = await service.inspect();
      if (beforeDisable.session.kind !== "accepted")
        throw new Error("expected accepted SSR successor");
      await harness.writeInstalledProjectDelivery(projectPath, { ssr: false });
      expect((await service.inspect()).configuration).toMatchObject({ state: "restart-required" });
      await service.restart();
      expect((await service.inspect()).session).toMatchObject({
        kind: "accepted",
        head: { seq: beforeDisable.session.head.seq + 1 },
      });
      expect(await readFile(join(projectPath, "src/app.tsx"), "utf8")).toBe(
        app("Setting v3").source,
      );
      const markerBefore = await markerText(marker);
      expectCsrDocument(await service.document(), "Setting v3");
      await delay(1_000);
      expect(occurrences(service.log(), PENDING_ACTIVATION)).toBe(0);
      expect(await pendingInActivity()).toBe(0);
      expect(await markerText(marker)).toBe(markerBefore);
      expect(await scan.assertClean()).toBeGreaterThan(4);
    } finally {
      await context.close();
      await service.stop().catch(() => undefined);
      await fileProbe.close();
    }
  });

  it("a streamed database query hydrates without refetch; an optimistic action predicts in its own lifetime, refreshes both and survives restart", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const { projectPath } = project;
    // The server operations open unused; the first edit makes their first use.
    for (const file of [
      ...harness.installedProjectProofFixture("database").sources,
      TODO_OPERATIONS,
      OPENING_PAGE,
    ]) {
      await writeFile(join(projectPath, file.path), file.source, "utf8");
    }
    await harness.writeInstalledProjectDelivery(projectPath, { ssr: true });

    const service = await openService(project);
    const scan = new ScopeScan();
    const context = await browser.newContext();
    // The second client needs its own cookies as well as its own page lifetime.
    const otherContext = await browser.newContext();
    const todos = (page: Page) => page.locator("#todos li").allInnerTexts();
    const add = async (page: Page, title: string) => {
      await page.locator("#title").fill(title);
      await page.locator("#add").click();
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent === "committed",
        undefined,
        { timeout: 60_000 },
      );
    };
    try {
      await service.start();
      await service.edit("query page", [TODO_APP]);
      expectSsrDocument(await service.document(), "Todos", 'id="todos"');

      // Seed one row through the page's own action.
      const seeding = await context.newPage();
      const seeded = await observePage(seeding, scan, "seeding");
      await seeding.goto(service.url, { waitUntil: "domcontentloaded" });
      await installed(seeding, "Todos");
      await add(seeding, "alpha");
      await waitUntil(
        "seeded row",
        async () => ((await todos(seeding)).includes("alpha") ? true : undefined),
        () => service.log(),
        60_000,
      );
      expect(seeded.errors, seeded.console.join("\n")).toEqual([]);
      await seeding.close();

      // The query value is in the server-rendered HTML.
      const ssrDocument = await service.document();
      expect(expectSsrDocument(ssrDocument, "alpha")).toMatch(/<li[^>]*>alpha<\/li>/u);
      scan.add("database ssr document", ssrDocument.html, "document");

      // A fresh page reuses the hydrated value: no query fetch, exactly one refresh attachment.
      const page = await context.newPage();
      const seen = await observePage(page, scan, "database");
      await page.goto(service.url, { waitUntil: "domcontentloaded" });
      await installed(page, "Todos");
      expect(await todos(page)).toEqual(["alpha"]);
      const attachments = () =>
        seen.requests.filter(
          (request) => request.method === "POST" && request.path === "/_server/query-refresh",
        );
      const queryFetches = () =>
        seen.requests.filter(
          (request) => request.method === "GET" && request.path.startsWith("/_server/"),
        );
      await waitUntil(
        "query refresh attachment",
        () => (attachments().length > 0 ? true : undefined),
        () => JSON.stringify(seen.requests),
        60_000,
      );
      await delay(2_000);
      expect(attachments()).toHaveLength(1);
      expect(queryFetches()).toEqual([]);

      // A second browser lifetime hydrates the same streamed document beside it.
      const other = await otherContext.newPage();
      const otherSeen = await observePage(other, scan, "database other");
      await other.goto(service.url, { waitUntil: "domcontentloaded" });
      await installed(other, "Todos");
      expect(await todos(other)).toEqual(["alpha"]);
      const projection = (target: Page) =>
        target.evaluate(() => ({
          pending: document.getElementById("pending")?.textContent ?? null,
          provisional: String(document.querySelectorAll("#todos li[data-provisional=true]").length),
          titles: [...document.querySelectorAll("#todos li")].map((row) => row.textContent),
        }));

      // After hydration the optimistic action predicts its row in its own page only. The write is
      // held at the network until both pages have been observed.
      let releaseWrite!: () => void;
      const writeHeld = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      let writeReached!: () => void;
      const writeSent = new Promise<void>((resolve) => {
        writeReached = resolve;
      });
      await page.route("**/_server/data/**", async (route) => {
        if (route.request().method() === "POST") {
          writeReached();
          await writeHeld;
        }
        await route.continue();
      });
      await page.locator("#title").fill("beta");
      await page.locator("#add").click();
      await writeSent;
      await page.waitForFunction(
        () => document.querySelectorAll("#todos li[data-provisional=true]").length === 1,
        undefined,
        { timeout: 30_000 },
      );
      expect(await projection(page)).toEqual({
        pending: "1",
        provisional: "1",
        titles: ["alpha", "beta"],
      });
      expect(await projection(other)).toEqual({
        pending: "0",
        provisional: "0",
        titles: ["alpha"],
      });
      releaseWrite();
      await page.waitForFunction(
        () => document.getElementById("status")?.textContent === "committed",
        undefined,
        { timeout: 60_000 },
      );
      // The commit replaces the prediction and the live query refreshes both lifetimes once.
      const settledProjection = { pending: "0", provisional: "0", titles: ["alpha", "beta"] };
      for (const target of [page, other]) {
        await waitUntil(
          "refreshed rows",
          async () =>
            JSON.stringify(await projection(target)) === JSON.stringify(settledProjection)
              ? true
              : undefined,
          () => JSON.stringify(seen.requests),
          60_000,
        );
      }
      expect(
        seen.requests.filter(
          (request) => request.method === "POST" && request.path.startsWith("/_server/data/"),
        ),
      ).toHaveLength(1);
      expect(
        otherSeen.requests.filter(
          (request) => request.method === "POST" && request.path.startsWith("/_server/data/"),
        ),
      ).toEqual([]);
      expect(navigations(seen)).toBe(1);
      expect(navigations(otherSeen)).toBe(1);
      expect(seen.errors, seen.console.join("\n")).toEqual([]);
      expect(otherSeen.errors, otherSeen.console.join("\n")).toEqual([]);
      await page.close();
      await other.close();

      // Restart with SSR on: the plan stays bound (no KST_SSR_ACTIVATION_PENDING pending-activation observation) and the rows persist.
      const pendingBefore = occurrences(await readActivityLog(projectPath), PENDING_ACTIVATION);
      await service.restart();
      const restarted = await service.document();
      expect(expectSsrDocument(restarted, "Todos")).toMatch(
        /<li[^>]*>alpha<\/li>.*<li[^>]*>beta<\/li>/su,
      );
      scan.add("database restarted document", restarted.html, "document");
      // The todo page is server-owned with a client island: no whole-page module.
      const published = await fetchS4Publication(service.url);
      expect(published.revision.cold).toBeNull();
      scan.add("database revision", JSON.stringify(published.revision), "data");
      for (const [index, bytes] of published.clientModuleBytes.entries())
        scan.add(`database module ${index}`, bytes, "javascript");
      const again = await context.newPage();
      const reloaded = await observePage(again, scan, "database restarted");
      await again.goto(service.url, { waitUntil: "domcontentloaded" });
      await installed(again, "Todos");
      expect(await todos(again)).toEqual(["alpha", "beta"]);
      // A new lifetime after the restart adopts no earlier submission.
      expect(await projection(again)).toEqual({
        pending: "0",
        provisional: "0",
        titles: ["alpha", "beta"],
      });
      expect(reloaded.errors, reloaded.console.join("\n")).toEqual([]);
      await again.close();
      expect(occurrences(service.log(), PENDING_ACTIVATION)).toBe(0);
      expect(occurrences(await readActivityLog(projectPath), PENDING_ACTIVATION)).toBe(
        pendingBefore,
      );
      expect(await scan.assertClean()).toBeGreaterThan(4);
    } finally {
      await context.close();
      await otherContext.close();
      await service.stop().catch(() => undefined);
    }
  });

  it("a SQLite collection changes shape through the packaged planner and keeps its rows across restart", async () => {
    const project = await createProject("esm");
    const { projectPath } = project;
    const configPath = join(projectPath, "karst.config.json");
    const config = JSON.parse(await readFile(configPath, "utf8")) as {
      data: { database: { kind: string } };
    };
    expect(config.data.database.kind).toBe("sqlite");
    await writeFile(
      configPath,
      `${JSON.stringify({ ...config, routing: { directory: "src/routes", pages: "explicit" } }, null, 2)}\n`,
      "utf8",
    );
    const notes = (fields: string): SourceFile => ({
      path: "src/notes.ts",
      source: `"use server";
import { collection, find } from "karst/db";
const Note = collection("note", { ${fields} });
export async function listed() {
  return find({ collection: "note", sort: [{ title: "asc" }], limit: null });
}
`,
    });
    const TITLE = 'title: { type: "text", required: true }';
    const route: SourceFile = {
      path: "src/routes/api/notes.ts",
      source: `import { create } from "karst/db";
import { listed } from "../../notes";
export async function GET() { return { rows: await listed() }; }
export async function POST(event: { request: Request }) {
  await create({ collection: "note", data: await event.request.json() });
  return { rows: await listed() };
}
`,
    };
    await mkdir(join(projectPath, "src/routes/api"), { recursive: true });
    for (const file of [notes(TITLE), route]) {
      await writeFile(join(projectPath, file.path), file.source, "utf8");
    }

    const service = await openService(project);
    const headers = { accept: "application/json", "content-type": "application/json" };
    const endpoint = () => new URL("/api/notes", service.url).href;
    const add = async (data: unknown): Promise<void> => {
      const response = await fetch(endpoint(), {
        method: "POST",
        headers,
        body: JSON.stringify(data),
      });
      expect(response.status, await response.clone().text()).toBe(200);
    };
    const rows = async () => {
      const response = await fetch(endpoint(), { headers });
      expect(response.status, await response.clone().text()).toBe(200);
      const { rows: read } = (await response.json()) as {
        rows: Array<{ title: string; done?: boolean | null }>;
      };
      return read.map((row) => [row.title, row.done ?? null]);
    };
    try {
      await service.start();
      await add({ title: "alpha" });

      // Kit loads only when a shape changes, so this is the release bundle's planner.
      await service.edit("add a field", [notes(`${TITLE}, done: { type: "boolean" }`)]);
      await add({ title: "beta", done: true });
      expect(await rows()).toEqual([
        ["alpha", null],
        ["beta", true],
      ]);

      await service.restart();
      expect(await rows()).toEqual([
        ["alpha", null],
        ["beta", true],
      ]);
    } finally {
      await service.stop().catch(() => undefined);
    }
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(join(projectPath, ".karst", "runtime", "sqlite"), {
      readOnly: true,
    });
    try {
      const columns = database.prepare("select name from pragma_table_info('note')").all();
      expect(columns.map((column) => column.name)).toContain("done");
    } finally {
      database.close();
    }
  });

  it("a managed action during render serves the pre-render failure document, which reloads onto the fix", async () => {
    const { decodeLibraryPartition } =
      await import("../../client-compiler/src/compile/library-partition.js");
    const { shellPanelLibraryV1 } =
      await import("../../project-service/src/shell-panel-library.js");
    const harness = await loadHarness();
    const project = await createProject("esm");
    const { projectPath } = project;
    const partition = decodeLibraryPartition(
      await readFile(join(projectPath, "node_modules/karst/frozen/library-partition.bin")),
    );
    // The base runtime, the resolver, the Helm entry with its lazy-table registration, and the
    // `karst/helm/panel` static closure. The base's bytes are not read for the URL list.
    const shellModules = [
      ...shellPanelLibraryV1(partition, {
        ...partition.library,
        bytes: new Uint8Array(),
        map: new Uint8Array(),
      }).preloads,
    ];
    await harness.writeInstalledProjectDelivery(projectPath, { ssr: true });

    const service = await openService(project);
    const context = await browser.newContext();
    const failureLine = /ssr failed; served the failure document: KST_ACTION_DURING_RENDER /u;
    try {
      await service.start();
      // The server module arrives with its first use.
      await service.edit("render-time action", [VISIT_OPERATIONS, REFUSED_RENDER_APP]);
      const failure = await service.document();
      expect(failure.status).toBe(500);
      expect(failure.selection).toMatchObject({
        kind: "failure",
        failure: { diagnostic: { code: "KST_ACTION_DURING_RENDER" } },
      });
      expect(failure.html).toMatch(
        /<p data-bootstrap-failure>KST_ACTION_DURING_RENDER referenceId=[^<]+<\/p>/u,
      );
      expect(failure.html).not.toContain(SSR_ROOT);
      expect(failure.html).not.toContain("Refused render");
      await service.waitFor("failure line in the terminal", () =>
        failureLine.test(service.log()) ? true : undefined,
      );
      await service.waitFor("failure line in the activity log", async () =>
        failureLine.test(await readActivityLog(projectPath)) ? true : undefined,
      );

      // The failure page loads only the shipped shell's Helm closure, never the
      // authored application or its assets, and reloads when the fix promotes.
      const page = await context.newPage();
      const seen = await observePage(page, new ScopeScan(), "failure");
      const response = await page.goto(service.url, { waitUntil: "domcontentloaded" });
      expect(response?.status()).toBe(500);
      await page.waitForFunction(
        () =>
          document
            .querySelector("[data-bootstrap-failure]")
            ?.textContent?.includes("KST_ACTION_DURING_RENDER") === true,
      );
      await delay(1_000);
      const beforeFix = seen.requests.length;
      expect(
        seen.requests
          .filter((request) => request.path.startsWith("/m/"))
          .map((request) => request.path)
          .sort(),
      ).toEqual(shellModules.sort());
      expect(seen.requests.filter((request) => request.path.startsWith("/assets/"))).toEqual([]);

      await service.edit("render fix", [RECOVERED_APP]);
      await installed(page, "Recovered render");
      await page.waitForFunction(() => document.getElementById("flaky")?.textContent === "fresh");
      expect(navigations(seen)).toBe(2);
      expect(seen.requests.length).toBeGreaterThan(beforeFix);
      expect(await pageState(page)).toMatchObject({ hosts: 1, ssrRoots: 1, notice: null });
      // The fixed release's document: the server-only section failed at its boundary.
      const fixed = await service.document();
      const fixedRoot = expectSsrDocument(fixed, "Recovered render");
      const witness =
        /<script type="application\/json" data-bootstrap-witness>([^<]*)<\/script>/u.exec(
          fixed.html,
        )?.[1];
      expect(
        {
          failedBoundaries: (JSON.parse(witness ?? "{}") as { failedBoundaries?: unknown[] })
            .failedBoundaries?.length,
          serverRenderedFresh: fixedRoot.includes("fresh"),
        },
        `fixed release root=${fixedRoot}`,
      ).toEqual({ failedBoundaries: 1, serverRenderedFresh: false });
      // The server-only fragment failure and its browser recovery are separate lines in both sinks.
      const fragmentFailed = /ssr fragment \S+@\S+ failed on the server: KST_SSR_RENDER_FAILED /u;
      const recovered = /ssr fragment \S+@\S+ recovered in the browser/u;
      await service.waitFor("fragment failure lines", async () =>
        fragmentFailed.test(service.log()) &&
        fragmentFailed.test(await readActivityLog(projectPath))
          ? true
          : undefined,
      );
      await service.waitFor("browser-confirmed recovery lines", async () =>
        recovered.test(service.log()) && recovered.test(await readActivityLog(projectPath))
          ? true
          : undefined,
      );
      // Seroval's redacted rejection of the failed fragment is the only page error.
      expect(
        seen.errors.every((message) => message === "Internal Server Error"),
        seen.errors.join("\n"),
      ).toBe(true);
    } finally {
      await context.close();
      await service.stop().catch(() => undefined);
    }
  });

  // ── Streamed delivery ───────────────────────────────────────────────────────────────────────

  it("the shell and a ready section hydrate and take input before the slowest section; the input survives", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const { projectPath } = project;
    const gateDir = join(dirname(projectPath), "gates");
    const gate = gates(gateDir);
    const fileProbe = await startFileProbe(dirname(projectPath));
    await gate.close();
    for (const name of ["first", "second"]) await gate.open(name);
    // The server read opens unused; the edit makes its first use.
    for (const file of [gatesSource(gateDir), OPENING_PAGE])
      await writeFile(join(projectPath, file.path), file.source, "utf8");
    await harness.writeInstalledProjectDelivery(projectPath, { ssr: true });

    const service = await openService(project);
    const scan = new ScopeScan();
    const context = await browser.newContext();
    try {
      await service.start();
      await service.edit("streamed sections", [streamApp(gateDir, fileProbe.url)]);
      const complete = await service.document();
      expectSsrDocument(complete, "Streamed sections", "first ready", "second ready", 'id="note"');
      scan.add("streamed document", complete.html, "document");

      // The first section waits in the render worker (at most 20 s); the second section's
      // query read (at most 4.5 s) never waits behind it (see `streamApp`).
      await gate.close();
      const page = await context.newPage();
      const seen = await observePage(page, scan, "streamed");
      const loadStart = Date.now();
      const navigation = page.goto(service.url, { waitUntil: "commit" });
      expect((await navigation)?.status()).toBe(200);
      // The document is still streaming (the browser removes the terminal witness once read, so
      // the open stream is the observable; the served witness is checked on `complete`).
      const midStream = () =>
        page.evaluate(() => ({
          loading: document.readyState === "loading",
          first: document.getElementById("first")?.textContent ?? null,
        }));

      // The second section arrives while the first is pending.
      await gate.open("second");
      await page
        .waitForFunction(
          () => document.getElementById("second")?.textContent === "second ready",
          undefined,
          { timeout: 10_000 },
        )
        .catch(async (error: unknown) => {
          const dom = await page.evaluate(() => ({
            loading: document.readyState,
            main: document.querySelector("div[data-project-application]")?.outerHTML.slice(0, 3000),
            tail: document.body.innerHTML.slice(-3000),
          }));
          const calls = await readFile(`${gateDir}.calls`, "utf8").catch(() => "none");
          throw new Error(
            `second section did not arrive: calls=\n${calls}\ndom=${JSON.stringify(dom)}\n` +
              `activity=${(await readActivityLog(projectPath)).slice(-3000)}`,
            { cause: error },
          );
        });
      expect(await midStream()).toEqual({ loading: true, first: null });
      // The shell and the second section are hydrated and take input on the server's own nodes.
      await shellHydrated(page, "Streamed sections");
      await page.locator("#inc").click();
      await page.waitForFunction(() => document.getElementById("count")?.textContent === "1");
      await page.locator("#note").fill("typed while first pending");
      await page.waitForFunction(
        () => document.getElementById("note-echo")?.textContent === "typed while first pending",
      );
      expect(await midStream()).toEqual({ loading: true, first: null });
      expect(await parserNodeKept(page, "note")).toBe(true);

      // The first section arrives and hydrates; the typed input and the shell state survive.
      await gate.open("first");
      await page.waitForFunction(
        () => document.getElementById("first")?.textContent === "first ready",
        undefined,
        { timeout: 30_000 },
      );
      await page.waitForFunction(() => document.readyState !== "loading");
      // This load's calls: the second read answered while the first was held. The two sections
      // start concurrently, so either start may be logged first.
      const calls = (await readFile(`${gateDir}.calls`, "utf8"))
        .trim()
        .split("\n")
        .filter((line) => Number(line.split(" ")[0]) >= loadStart)
        .map((line) => line.split(" ").slice(1).join(" "));
      expect([...calls].sort(), JSON.stringify(calls)).toEqual([
        "answer second",
        "render-answer first",
        "render-start first",
        "start second",
      ]);
      expect(calls.indexOf("render-start first"), JSON.stringify(calls)).toBeLessThan(
        calls.indexOf("answer second"),
      );
      expect(calls.indexOf("answer second"), JSON.stringify(calls)).toBeLessThan(
        calls.indexOf("render-answer first"),
      );
      expect(await page.locator("#note").inputValue()).toBe("typed while first pending");
      expect(await textOf(page, "note-echo")).toBe("typed while first pending");
      expect(await textOf(page, "count")).toBe("1");
      expect(await parserNodeKept(page, "note")).toBe(true);
      await page.locator("#inc").click();
      await page.waitForFunction(() => document.getElementById("count")?.textContent === "2");
      expect(await pageState(page)).toMatchObject({ hosts: 1, ssrRoots: 1, notice: null });
      // Hydrated values: no browser query fetch; one live-refresh attachment for the query.
      await delay(2_000);
      expect(
        seen.requests.filter(
          (request) => request.method === "GET" && request.path.startsWith("/_server/"),
        ),
      ).toEqual([]);
      expect(navigations(seen)).toBe(1);
      expect(seen.errors, seen.console.join("\n")).toEqual([]);
      const activity = await readActivityLog(projectPath);
      for (const code of [
        "KST_SSR_DOCUMENT_NOT_ACCEPTED",
        "KST_HYDRATION_FAILED",
        "KST_SSR_REFUSED_AFTER_SHELL",
        "KST_SSR_RENDER_TIMEOUT",
      ]) {
        expect(service.log()).not.toContain(code);
        expect(activity).not.toContain(code);
      }
      await page.close();
      expect(await scan.assertClean()).toBeGreaterThan(3);
    } finally {
      await gate.open("first").catch(() => undefined);
      await gate.open("second").catch(() => undefined);
      await context.close();
      await service.stop().catch(() => undefined);
      await fileProbe.close();
    }
  });

  it("a managed write in a delayed section refuses after the shell; nothing is written and the page reloads onto the fix", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const { projectPath } = project;
    const gateDir = join(dirname(projectPath), "gates");
    const gate = gates(gateDir);
    await gate.close();
    await gate.open("late");
    // The server modules open unused; the edit makes their first use, with the render write.
    for (const file of [
      ...harness.installedProjectProofFixture("database").sources,
      TODO_OPERATIONS,
      gatesSource(gateDir),
      OPENING_PAGE,
    ]) {
      await writeFile(join(projectPath, file.path), file.source, "utf8");
    }
    await harness.writeInstalledProjectDelivery(projectPath, { ssr: true });

    const service = await openService(project);
    const context = await browser.newContext();
    const refusedLine = /ssr bootstrap refused after the shell: KST_SSR_REFUSED_AFTER_SHELL /gu;
    /**
     * Loads `/` with the late section held, releases it once the shell is hydrated (or after the
     * gate's 4.5 s bound), and waits for the refusal; the shell stays interactive after it.
     */
    const refusedPage = async () => {
      await gate.close();
      const page = await context.newPage();
      const seen = await observePage(page, new ScopeScan(), "refused");
      expect((await page.goto(service.url, { waitUntil: "commit" }))?.status()).toBe(200);
      await shellHydrated(page, "Refusing writer");
      await gate.open("late");
      await noticeContains(page, "KST_SSR_REFUSED_AFTER_SHELL");
      expect(await textOf(page, "late")).toBeNull();
      await page.locator("#inc").click();
      await page.waitForFunction(() => document.getElementById("count")?.textContent === "1");
      return { page, seen };
    };
    try {
      await service.start();
      const refusing = await service.edit("render-time write", [
        lateActionApp("Refusing writer", true),
      ]);
      expect(refusing.head.seq).toBeGreaterThan(0);

      // Refused after the shell: the code shows, the held section never renders, the rest stays live.
      const first = await refusedPage();
      await first.page.locator("#inc").click();
      await first.page.waitForFunction(() => document.getElementById("count")?.textContent === "2");
      await delay(2_000);
      expect(await textOf(first.page, "late")).toBeNull();
      // The browser never runs the held section, so its write never leaves the page.
      expect(
        first.seen.requests.filter(
          (request) => request.method === "POST" && request.path.startsWith("/_server/data/"),
        ),
      ).toEqual([]);
      // The refusal is reported once for this attempt, in both sinks, with its cause.
      await service.waitFor("refusal line", async () =>
        occurrences(service.log(), refusedLine) === 1 &&
        occurrences(await readActivityLog(projectPath), refusedLine) === 1
          ? true
          : undefined,
      );
      const refusal =
        (await readActivityLog(projectPath)).split("\n").find((line) => refusedLine.test(line)) ??
        "";
      refusedLine.lastIndex = 0;
      expect(refusal).toContain('"cause":"KST_ACTION_DURING_RENDER"');
      // A Router link on the refused page is a document navigation; the server renders `/about`.
      await first.page.locator("#go").click();
      await first.page.waitForFunction(
        () => document.getElementById("label")?.textContent === "about",
        undefined,
        { timeout: 60_000 },
      );
      expect(new URL(first.page.url()).pathname).toBe("/about");
      expect(
        first.seen.requests.filter((request) => request.navigation).map((request) => request.path),
      ).toEqual(["/", "/about"]);
      expect(first.seen.errors, first.seen.console.join("\n")).toEqual([]);
      await first.page.close();

      // The raw document ends with the refusal record in place of a witness (the page removes both
      // carriers once read). This load is a second refused attempt.
      await gate.close();
      const loading = service.document();
      await delay(1_000);
      await gate.open("late");
      const raw = await loading;
      expect(raw.status).toBe(200);
      expect(raw.selection?.kind).toBe("ssr");
      expect(raw.witness).toBeUndefined();
      expect(raw.html).toMatch(/<\/div><template data-shell-end><\/template>/u);
      expect(jsonCarrier(raw.html, "data-bootstrap-refusal")).toMatchObject({
        kind: "bootstrap-refusal",
        diagnostic: {
          code: "KST_SSR_REFUSED_AFTER_SHELL",
          params: { cause: "KST_ACTION_DURING_RENDER" },
        },
      });
      expect(raw.html).not.toContain('id="late"');

      // A third refused page reloads onto the fix when it is published.
      const second = await refusedPage();
      await service.edit("render fix", [lateActionApp("Fixed reader", false)]);
      await installed(second.page, "Fixed reader");
      await second.page.waitForFunction(
        () => document.getElementById("late")?.textContent === "late ready",
        undefined,
        { timeout: 60_000 },
      );
      expect(second.seen.requests.filter((request) => request.navigation)).toHaveLength(2);
      expect(await pageState(second.page)).toMatchObject({ hosts: 1, ssrRoots: 1, notice: null });
      // The database never received the refused write: the fixed page reads zero rows.
      expect(await textOf(second.page, "rows")).toBe("0");
      expect(
        second.seen.requests.filter(
          (request) => request.method === "POST" && request.path.startsWith("/_server/data/"),
        ),
      ).toEqual([]);
      expect(second.seen.errors, second.seen.console.join("\n")).toEqual([]);
      await second.page.close();
      const fixed = await service.document();
      expectSsrDocument(fixed, "Fixed reader", "late ready");
      // One refusal line per refused attempt (three), never a recovery or completion for them.
      const activity = await readActivityLog(projectPath);
      expect(occurrences(activity, refusedLine)).toBe(3);
      expect(
        new Set(
          activity
            .split("\n")
            .filter((line) => /ssr bootstrap refused after the shell/u.test(line))
            .map((line) => /"attempt":"([^"]+)"/u.exec(line)?.[1]),
        ).size,
      ).toBe(3);
      expect(activity).not.toMatch(/recovered in the browser/u);
    } finally {
      await gate.open("late").catch(() => undefined);
      await context.close();
      await service.stop().catch(() => undefined);
    }
  });

  it("installed mixed Frames preserve the island through refresh and a server-only successor, then reload for CSS", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const valuePath = join(dirname(project.projectPath), "s4-value.txt");
    await writeFile(valuePath, "initial\n", "utf8");
    const opening = s4Sources(valuePath, "Opening");
    for (const source of opening)
      await writeFile(join(project.projectPath, source.path), source.source, "utf8");
    await harness.writeInstalledProjectDelivery(project.projectPath, { ssr: true });

    const service = await openService(project);
    const context = await browser.newContext();
    const scan = new ScopeScan();
    try {
      await service.start();
      const a = await service.edit("S4 admitted A", [s4Sources(valuePath, "A")[1]!]);
      const documentA = await service.document();
      expectSsrDocument(documentA, 'id="server-value"', "server A");
      expect(documentA.html).not.toContain('id="browser-only"');
      scan.add("S4 document A", documentA.html, "document");

      const publicationA = await fetchS4Publication(service.url);
      expect(publicationA.release.versionId).toBe(a.versionId);
      expect(publicationA.revision).toMatchObject({ revision: 6, cold: null });
      expect(publicationA.uiPlan.entry.client).toBeNull();
      expect(publicationA.uiPlan.sites.map((site) => site.placement)).toContain("server");
      expect(publicationA.uiPlan.sites.map((site) => site.placement)).toContain("client");
      expect(publicationA.uiPlan.slots.length).toBeGreaterThanOrEqual(2);
      expect(publicationA.clientModuleBytes.length).toBeGreaterThanOrEqual(2);
      for (const bytes of publicationA.clientModuleBytes) {
        expect(bytes.toString("utf8")).not.toContain(S4_SERVER_SENTINEL);
        scan.add("S4 projected client module", bytes, "javascript");
      }

      const page = await context.newPage();
      await installS4FrameTerminalHold(page);
      await installS4OperationRefusalCapture(page);
      const seen = await observePage(page, scan, "S4 mixed");
      const clientStates: unknown[] = [];
      const completedDeliveries = observeCompletedUiDeliveries(page);
      page.on("request", (request) => {
        if (
          new URL(request.url()).pathname !== "/__karst/project/client-state" ||
          request.method() !== "POST"
        )
          return;
        try {
          clientStates.push(JSON.parse(request.postData() ?? "null") as unknown);
        } catch {
          /* malformed is caught below */
        }
      });
      await page.goto(service.url, { waitUntil: "domcontentloaded" });
      await installed(page, "A");
      await page.waitForFunction(() => document.getElementById("browser-only") !== null);
      expect(await textOf(page, "server-value")).toBe("server A");
      await waitUntil(
        "initial S4 query value",
        async () => ((await textOf(page, "query-value")) === "initial" ? true : undefined),
        () =>
          JSON.stringify({ requests: seen.requests, errors: seen.errors, console: seen.console }),
        60_000,
      );
      expect(await textOf(page, "query-value")).toBe("initial");
      expect(await parserNodeKept(page, "draft")).toBe(true);
      expect(
        await page.evaluate(() => ({
          hosts: document.querySelectorAll("[data-app-host]").length,
          frames: document.querySelectorAll("solid-frame[data-fid='tr-ui-root']").length,
          server: document.querySelectorAll("#server-value").length,
          island: document.querySelectorAll("#island").length,
          browserOnly: document.querySelectorAll("#browser-only").length,
        })),
      ).toEqual({ hosts: 1, frames: 1, server: 1, island: 1, browserOnly: 1 });
      const input = await page.locator("#draft").elementHandle();
      expect(input).not.toBeNull();

      // The durable action triggers a same-image Frame while its query updates the island. The
      // parser node, signal, focus and selection remain under the original island owner.
      await page.locator("#draft").fill("from A");
      await page.locator("#save").click();
      await page.waitForFunction(
        () => document.getElementById("query-value")?.textContent === "from A",
        undefined,
        { timeout: 60_000 },
      );
      await waitUntil(
        "same-image Frame completion",
        () => (completedDeliveries.length > 0 ? true : undefined),
        () => JSON.stringify(seen.requests),
        60_000,
      );
      expect(await textOf(page, "server-value")).toBe("server A");
      expect(navigations(seen)).toBe(1);
      expect(seen.requests.some((request) => request.path === "/__karst/ui/frames")).toBe(true);
      expect((await pageState(page)).notice).toBeNull();
      await page.locator("#draft").fill("unsaved B draft");
      await page.locator("#draft").evaluate((element: HTMLInputElement) => {
        element.focus();
        element.setSelectionRange(3, 7);
      });

      // Only server source changes. B's Frame paints in place and rotates the retained island's
      // action and query authority together with the installed release/cursor.
      await page.evaluate(() =>
        (
          globalThis as typeof globalThis & {
            __s4FrameGate: { arm(): void };
          }
        ).__s4FrameGate.arm(),
      );
      const b = await service.edit("S4 server-only B", [s4Sources(valuePath, "B")[1]!]);
      await page.waitForFunction(
        () => {
          const gate = (globalThis as typeof globalThis & { __s4FrameGate?: { held(): boolean } })
            .__s4FrameGate;
          return gate?.held() === true && document.getElementById("label")?.textContent === "B";
        },
        undefined,
        { timeout: 60_000 },
      );
      expect(
        await page.locator("div[data-project-application]").getAttribute("data-project-version"),
      ).toBe(a.versionId);
      // Both retained island operations meet the local transition gate while B's native paint
      // is visible but its terminal witness is withheld. Neither attempt reaches the host.
      const hostOperations = () =>
        seen.requests.filter((request) => request.path.startsWith("/_server/"));
      const beforeHeldOperations = hostOperations();
      await page.evaluate(() => (document.getElementById("save") as HTMLButtonElement).click());
      await page.waitForFunction(
        () => document.getElementById("action-result")?.textContent === "failed",
        undefined,
        { timeout: 60_000 },
      );
      const refusalsAfterAction = await page.evaluate(
        () =>
          (globalThis as typeof globalThis & { __s4OperationRefusals?: string[] })
            .__s4OperationRefusals ?? [],
      );
      expect(
        refusalsAfterAction.some(
          (message) =>
            message.includes("KST_IMAGE_TRANSITION_PENDING") &&
            message.includes("transition is pending"),
        ),
        JSON.stringify(refusalsAfterAction),
      ).toBe(true);
      expect(hostOperations()).toEqual(beforeHeldOperations);
      await page.evaluate(() =>
        (document.getElementById("refresh-query") as HTMLButtonElement).click(),
      );
      await page.waitForFunction(
        () => document.getElementById("query-result")?.textContent === "failed",
        undefined,
        { timeout: 60_000 },
      );
      const refusalsAfterQuery = await page.evaluate(
        () =>
          (globalThis as typeof globalThis & { __s4OperationRefusals?: string[] })
            .__s4OperationRefusals ?? [],
      );
      expect(refusalsAfterQuery.length).toBeGreaterThan(refusalsAfterAction.length);
      expect(
        refusalsAfterQuery
          .slice(refusalsAfterAction.length)
          .some(
            (message) =>
              message.includes("KST_IMAGE_TRANSITION_PENDING") &&
              message.includes("transition is pending"),
          ),
        JSON.stringify(refusalsAfterQuery),
      ).toBe(true);
      expect(hostOperations()).toEqual(beforeHeldOperations);
      expect(await markerText(valuePath)).toBe("from A\n");
      await page.evaluate(() =>
        (
          globalThis as typeof globalThis & {
            __s4FrameGate: { release(): void };
          }
        ).__s4FrameGate.release(),
      );
      await installed(page, "B");
      const publicationB = await fetchS4Publication(service.url);
      expect(publicationB.release.versionId).toBe(b.versionId);
      expect(publicationB.release.stylesheet.digest).toBe(publicationA.release.stylesheet.digest);
      expect(publicationB.uiPlan.modules.filter((module) => module.side === "client")).toEqual(
        publicationA.uiPlan.modules.filter((module) => module.side === "client"),
      );
      expect(navigations(seen)).toBe(1);
      expect(
        await page.evaluate((original) => original === document.getElementById("draft"), input),
      ).toBe(true);
      expect(await page.locator("#draft").inputValue()).toBe("unsaved B draft");
      expect(await page.locator("#server-value").count()).toBe(1);
      expect(await page.locator("#island").count()).toBe(1);
      expect((await pageState(page)).notice).toContain("KST_IMAGE_TRANSITION_PENDING");
      expect(
        await page.locator("#draft").evaluate((element: HTMLInputElement) => ({
          focused: document.activeElement === element,
          start: element.selectionStart,
          end: element.selectionEnd,
        })),
      ).toEqual({ focused: true, start: 3, end: 7 });
      await page.waitForFunction(
        (version) =>
          document
            .querySelector("div[data-project-application]")
            ?.getAttribute("data-project-version") === version,
        b.versionId,
      );
      await service.waitFor("B installed client state", () =>
        clientStates.some((state) => {
          const row = state as { kind?: string; versionId?: string; cursor?: unknown };
          return row.kind === "installed" &&
            row.versionId === b.versionId &&
            JSON.stringify(row.cursor) === JSON.stringify(publicationB.cursor)
            ? true
            : undefined;
        })
          ? true
          : undefined,
      );

      await page.locator("#draft").fill("from B");
      await page.locator("#save").click();
      await page.waitForFunction(
        () => document.getElementById("query-value")?.textContent === "from B",
        undefined,
        { timeout: 60_000 },
      );
      const refreshedQuery = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname.startsWith("/_server/data/"),
        { timeout: 60_000 },
      );
      await page.locator("#refresh-query").click();
      expect((await refreshedQuery).status()).toBe(200);
      await page.waitForFunction(
        () => document.getElementById("query-value")?.textContent === "from B",
        undefined,
        { timeout: 60_000 },
      );
      await page.waitForFunction(
        () => document.getElementById("action-result")?.textContent === "committed",
        undefined,
        { timeout: 60_000 },
      );
      expect(await markerText(valuePath)).toBe("from B\n");
      expect((await pageState(page)).notice).not.toContain("KST_UI_DELIVERY_FAILED_AFTER_APPLY");
      expect(navigations(seen)).toBe(1);

      // A Tailwind class in server-only source changes the published stylesheet, even though the
      // browser projection stays byte-identical. The live page must take an exact document reload.
      const c = await service.edit("S4 stylesheet C", [
        s4Sources(valuePath, "C", "text-blue-500")[1]!,
      ]);
      const publicationC = await fetchS4Publication(service.url);
      expect(publicationC.release.versionId).toBe(c.versionId);
      expect(publicationC.release.stylesheet.digest).not.toBe(
        publicationB.release.stylesheet.digest,
      );
      expect(publicationC.uiPlan.modules.filter((module) => module.side === "client")).toEqual(
        publicationB.uiPlan.modules.filter((module) => module.side === "client"),
      );
      await installed(page, "C");
      expect(navigations(seen)).toBe(2);
      expect(await page.locator("#draft").inputValue()).not.toBe("from B");
      expect(seen.errors, seen.console.join("\n")).toEqual([]);
      await page.close();

      // The immutable archive reads again after a process restart and still boots the mixed page.
      await service.restart();
      const restarted = await service.document();
      expectSsrDocument(restarted, "server C", 'id="server-value"');
      const fresh = await context.newPage();
      const freshSeen = await observePage(fresh, scan, "S4 restarted");
      await fresh.goto(service.url, { waitUntil: "domcontentloaded" });
      await installed(fresh, "C");
      await waitUntil(
        "restarted S4 query value",
        async () => ((await textOf(fresh, "query-value")) === "from B" ? true : undefined),
        () =>
          JSON.stringify({
            requests: freshSeen.requests,
            errors: freshSeen.errors,
            console: freshSeen.console,
          }),
        60_000,
      );
      expect(await textOf(fresh, "query-value")).toBe("from B");
      expect(freshSeen.errors, freshSeen.console.join("\n")).toEqual([]);
      await fresh.close();

      // A fresh project with the same authored sources and SSR off admits an ordinary CSR
      // publication. The already accepted SSR-shaped revision above remains immutable.
      await service.stop();
      const csrProject = await createProject("esm");
      for (const source of opening) {
        await writeFile(join(csrProject.projectPath, source.path), source.source, "utf8");
      }
      await harness.writeInstalledProjectDelivery(csrProject.projectPath, { ssr: false });
      const csrService = await openService(csrProject);
      try {
        await csrService.start();
        await csrService.edit("S4 CSR C", [s4Sources(valuePath, "C", "text-blue-500")[1]!]);
        const csrDocument = await csrService.document();
        expectCsrDocument(csrDocument, "server C");
        const csrBootstrap = jsonCarrier(csrDocument.html, "data-project-bootstrap") as {
          browserClientId: string;
          paths: { snapshot: string };
        };
        const snapshotResponse = await fetch(new URL(csrBootstrap.paths.snapshot, csrService.url), {
          headers: { "x-karst-project-client": csrBootstrap.browserClientId },
        });
        expect(snapshotResponse.status).toBe(200);
        const snapshot = (await snapshotResponse.json()) as {
          release: {
            projectId: string;
            versionId: string;
            publicationRef: string;
            revision: { path: string; digest: string };
            stylesheet: { digest: string };
          };
        };
        const csrRevision = await fetch(new URL(snapshot.release.revision.path, csrService.url), {
          headers: {
            "x-karst-project-id": snapshot.release.projectId,
            "x-karst-project-version": snapshot.release.versionId,
            "x-karst-project-publication": snapshot.release.publicationRef,
            "x-karst-project-revision": snapshot.release.revision.digest,
            "x-karst-project-stylesheet": snapshot.release.stylesheet.digest,
          },
        });
        expect(csrRevision.status).toBe(200);
        expect(await csrRevision.json()).toMatchObject({
          revision: 9,
          cold: { url: expect.any(String) },
        });
        const csr = await context.newPage();
        await csr.goto(csrService.url, { waitUntil: "domcontentloaded" });
        await installed(csr, "C");
        expect(await textOf(csr, "server-value")).toBe("server C");
        await csr.close();
      } finally {
        await csrService.stop().catch(() => undefined);
      }
      expect(await scan.assertClean()).toBeGreaterThan(5);
    } finally {
      await context.close();
      await service.stop().catch(() => undefined);
    }
  });

  /**
   * Streamed-navigation re-qualification of the server-owned-Frames route fixture. Each top-level route is a server level under the
   * generated outlet root, so `uiLevelledRouteChainV1` returns a two-level chain and the page is a
   * levelled document (no client level, so no `client-route` coarsening). Router links,
   * `navigate()`, Back/Forward and an island's redirect stream the destination's level in place:
   * no document load, one Frames request per changed level, a route receipt for each completed
   * destination, and the departed level's island disposed. A raw `history.pushState` that bypasses
   * Router keeps the guarded document path.
   */
  it("server-owned-Frames routes as levelled documents: links, navigate(), redirects and history stream each route level without a document load", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    for (const source of s4RouteSources("Opening")) {
      await writeFile(join(project.projectPath, source.path), source.source, "utf8");
    }
    await harness.writeInstalledProjectDelivery(project.projectPath, { ssr: true });
    const service = await openService(project);
    const context = await browser.newContext();
    try {
      await service.start();
      await service.edit("S4 routes", [s4RouteSources("Home")[1]!]);
      const home = await service.document();
      expectSsrDocument(home, "home server body");
      // A levelled document: one native Frame for the Home server level, no root Frame.
      expect(home.html).not.toContain('data-fid="tr-ui-root"');
      expect([
        ...home.html.matchAll(/<solid-frame data-fid="(trr1_[^"]+)" style="display:contents">/gu),
      ]).toHaveLength(1);
      const page = await context.newPage();
      const scan = new ScopeScan();
      const seen = await observePage(page, scan, "S4 routes");
      const nav = await observeNavigation(page, ["server-route"]);
      const assertRoute = async (pathname: string, body: string, absent: string): Promise<void> => {
        await nav.waitUntil(
          `route ${pathname}`,
          (expected) =>
            location.pathname === expected.pathname &&
            document.getElementById("server-route")?.textContent === expected.body &&
            document.querySelector("div[data-project-application]:not([inert])") !== null,
          { pathname, body },
        );
        expect(new URL(page.url()).pathname).toBe(pathname);
        expect(await textOf(page, "server-route")).toBe(body);
        expect(await page.locator("#server-route").count()).toBe(1);
        expect(await page.getByText(absent, { exact: true }).count()).toBe(0);
      };
      /** The streamed destination: exactly one level request and a confirmed receipt for `pathname`. */
      const streamed = async (from: number, pathname: string): Promise<void> => {
        const receipt = await nav.receiptAfter(from);
        expect(receipt).toMatchObject({ kind: "route-confirmed", path: pathname });
        expect(
          nav.requestsOf("/__karst/ui/frames", from).filter((event) => event.t <= receipt.t),
        ).toHaveLength(1);
      };
      try {
        await page.goto(service.url, { waitUntil: "domcontentloaded" });
        await assertRoute("/", "home server body", "about server body");
        await nav.eventually(
          "bootstrap installed",
          () => nav.requestsOf("/__karst/project/events", 0).length > 0,
          90_000,
        );
        await page.waitForFunction(
          () => {
            document.querySelector<HTMLButtonElement>("#nav-count")?.click();
            return (document.querySelector("#nav-count")?.textContent ?? "0") !== "0";
          },
          undefined,
          { timeout: 90_000 },
        );
        // The adopted bootstrap level: no level or intent request.
        expect(nav.requestsOf("/__karst/ui/frames", 0)).toEqual([]);
        expect(nav.requestsOf("/__karst/ui/navigate", 0)).toEqual([]);

        let from = nav.now();
        await page.locator("#link-about").click();
        await assertRoute("/about", "about server body", "home server body");
        await streamed(from, "/about");
        // Home's level departed with its island; About's own Controls island starts fresh.
        expect(await textOf(page, "nav-count")).toBe("0");
        await page.locator("#nav-count").click();
        await page.waitForFunction(() => document.getElementById("nav-count")?.textContent === "1");
        // The control calls Router navigate(); the old server-owned route leaves in place.
        from = nav.now();
        await page.locator("#navigate-home").click();
        await assertRoute("/", "home server body", "about server body");
        await streamed(from, "/");
        expect(await textOf(page, "nav-count")).toBe("0");

        from = nav.now();
        await page.evaluate(() => history.back());
        await assertRoute("/about", "about server body", "home server body");
        await streamed(from, "/about");
        from = nav.now();
        await page.evaluate(() => history.forward());
        await assertRoute("/", "home server body", "about server body");
        await streamed(from, "/");
        expect(navigations(seen)).toBe(1);

        // A mounted client slot redirects from its own route on mount. The redirecting route's
        // server content cannot remain under /about after Router changes the address.
        from = nav.now();
        await page.locator("#link-redirect").click();
        await assertRoute("/about", "about server body", "redirect server body");
        await nav.eventually("redirect destination confirmed", () =>
          nav.receipts(from).some((row) => row.kind === "route-confirmed" && row.path === "/about"),
        );
        expect(
          nav
            .receipts(from)
            .filter((row) => row.kind !== undefined)
            .at(-1),
        ).toMatchObject({ path: "/about" });
        expect(navigations(seen)).toBe(1);

        // Raw history bypasses Router: the guard takes the document path.
        await page.evaluate(() => history.pushState(null, "", "/"));
        await assertRoute("/", "home server body", "about server body");
        expect(
          seen.requests.filter((request) => request.navigation).map((request) => request.path),
        ).toEqual(["/", "/"]);
        expect(seen.errors, seen.console.join("\n")).toEqual([]);
        expect(await scan.assertClean()).toBeGreaterThan(5);
      } finally {
        await page.close();
      }
    } finally {
      await context.close();
      await service.stop().catch(() => undefined);
    }
  });

  it("a durable A action with query coverage held does not stall B's binding transition", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const valuePath = join(dirname(project.projectPath), "s4-awaiting-value.txt");
    await writeFile(valuePath, "0\n", "utf8");
    for (const source of s4AwaitingSources(valuePath, "Opening")) {
      await writeFile(join(project.projectPath, source.path), source.source, "utf8");
    }
    await harness.writeInstalledProjectDelivery(project.projectPath, { ssr: true });
    const service = await openService(project);
    const context = await browser.newContext();
    let heldQuery: Route | undefined;
    let actionSubmitted = false;
    let released = false;
    try {
      await service.start();
      await service.edit("S4 awaiting A", [s4AwaitingSources(valuePath, "A")[1]!]);
      expectSsrDocument(await service.document(), "server A", 'id="query-value"');
      const page = await context.newPage();
      const seen = await observePage(page, new ScopeScan(), "S4 awaiting");
      const completedDeliveries = observeCompletedUiDeliveries(page);
      // Hold the action's paired managed query after the durable write. The host action outcome
      // exists, but its client submission must still await the checked query value.
      await page.route("**/_server/data/**", (route) => {
        if (actionSubmitted && route.request().method() === "GET" && heldQuery === undefined) {
          heldQuery = route;
          return;
        }
        void route.continue();
      });
      try {
        await page.goto(service.url, { waitUntil: "domcontentloaded" });
        await installed(page, "A");
        expect(await textOf(page, "query-value")).toBe("0");
        actionSubmitted = true;
        await page.locator("#save").click();
        await waitUntil(
          "durable A write",
          async () => ((await markerText(valuePath))?.trim() === "1" ? true : undefined),
          () => service.log(),
          60_000,
        );
        await waitUntil(
          "held A paired query",
          () => (heldQuery === undefined ? undefined : true),
          () => JSON.stringify(seen.requests),
          60_000,
        );
        await waitUntil(
          "A Frame terminal witness",
          () => (completedDeliveries.length > 0 ? true : undefined),
          () => JSON.stringify(seen.requests),
          60_000,
        );
        expect(await textOf(page, "pending")).toBe("1");
        expect(await textOf(page, "query-value")).toBe("1");
        expect(await textOf(page, "action-result")).toBe("committed");

        const b = await service.edit("S4 awaiting B", [s4AwaitingSources(valuePath, "B")[1]!]);
        await installed(page, "B");
        expect(navigations(seen)).toBe(1);
        await page.waitForFunction(
          (version) =>
            document
              .querySelector("div[data-project-application]")
              ?.getAttribute("data-project-version") === version,
          b.versionId,
          { timeout: 60_000 },
        );
        // B's new query binding completes the A submission even while A's old query is held.
        await page.waitForFunction(
          () =>
            document.getElementById("query-value")?.textContent === "1" &&
            document.getElementById("pending")?.textContent === "0",
          undefined,
          { timeout: 90_000 },
        );
        released = true;
        await heldQuery!.continue().catch(() => undefined);

        // A's late request may now finish or be refused as stale. It cannot rewind B's view.
        await delay(500);
        expect(await textOf(page, "query-value")).toBe("1");
        expect(await textOf(page, "pending")).toBe("0");
        expect(await markerText(valuePath)).toBe("1\n");
        expect(navigations(seen)).toBe(1);
        const completedFrames = completedDeliveries.length;
        await page.locator("#save").click();
        await waitUntil(
          "durable B write",
          async () => ((await markerText(valuePath))?.trim() === "2" ? true : undefined),
          () => service.log(),
          60_000,
        );
        await page.waitForFunction(
          () =>
            document.getElementById("query-value")?.textContent === "2" &&
            document.getElementById("pending")?.textContent === "0",
          undefined,
          { timeout: 90_000 },
        );
        await waitUntil(
          "B same-image Frame terminal witness",
          () => (completedDeliveries.length > completedFrames ? true : undefined),
          () => JSON.stringify(seen.requests),
          60_000,
        );
        expect(await textOf(page, "server-value")).toBe("server B");
        expect(navigations(seen)).toBe(1);
        expect(seen.errors, seen.console.join("\n")).toEqual([]);
      } finally {
        if (!released) await heldQuery?.abort().catch(() => undefined);
        await page.close();
      }
    } finally {
      await context.close();
      await service.stop().catch(() => undefined);
    }
  });

  it("a bad terminal witness after B paints reloads exact A and holds B", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    for (const source of [
      ...harness.installedProjectProofFixture("database").sources,
      TODO_OPERATIONS,
      ...s4DatabaseSources("Opening"),
    ]) {
      await writeFile(join(project.projectPath, source.path), source.source, "utf8");
    }
    await harness.writeInstalledProjectDelivery(project.projectPath, { ssr: true });
    const service = await openService(project);
    const context = await browser.newContext();
    try {
      await service.start();
      const a = await service.edit("S4 recovery A", [s4DatabaseSources("A")[0]!]);
      const page = await context.newPage();
      await installS4FrameTerminalHold(page);
      const seen = await observePage(page, new ScopeScan(), "S4 recovery");
      const documentBodies: Promise<string>[] = [];
      page.on("response", (response) => {
        if (
          response.request().isNavigationRequest() &&
          response.request().frame() === page.mainFrame()
        ) {
          documentBodies.push(response.text().catch(() => ""));
        }
      });
      try {
        await page.goto(service.url, { waitUntil: "domcontentloaded" });
        await installed(page, "A");
        await page.locator("#title").fill("survivor");
        await page.locator("#add").click();
        await page.waitForFunction(
          () =>
            document.getElementById("status")?.textContent === "committed" &&
            [...document.querySelectorAll("#todos li")].some(
              (row) => row.textContent === "survivor",
            ),
          undefined,
          { timeout: 60_000 },
        );
        expect(expectSsrDocument(await service.document(), "A", "survivor")).toMatch(
          /<li[^>]*>survivor<\/li>/u,
        );
        await page.evaluate(() =>
          (
            globalThis as typeof globalThis & {
              __s4FrameGate: { arm(): void };
            }
          ).__s4FrameGate.arm(),
        );
        const b = await service.edit("S4 recovery B", [s4DatabaseSources("B")[0]!]);
        await page.waitForFunction(
          () => {
            const gate = (globalThis as typeof globalThis & { __s4FrameGate?: { held(): boolean } })
              .__s4FrameGate;
            return gate?.held() === true && document.getElementById("label")?.textContent === "B";
          },
          undefined,
          { timeout: 60_000 },
        );
        expect(
          await page.locator("div[data-project-application]").getAttribute("data-project-version"),
        ).toBe(a.versionId);
        expect(b.publicationRef).not.toBe(a.publicationRef);
        // The native B paint has happened. Corrupt only the outer terminal witness in transit.
        await page.evaluate(() =>
          (
            globalThis as typeof globalThis & {
              __s4FrameGate: { corruptTerminal(): void };
            }
          ).__s4FrameGate.corruptTerminal(),
        );
        await page.waitForFunction(
          (version) =>
            document.getElementById("label")?.textContent === "A" &&
            document
              .querySelector("div[data-project-application]")
              ?.getAttribute("data-project-version") === version,
          a.versionId,
          { timeout: 90_000 },
        );
        expect(navigations(seen)).toBe(2);
        await delay(1_000);
        expect(await textOf(page, "label")).toBe("A");
        expect(navigations(seen)).toBe(2);
        expect(documentBodies).toHaveLength(2);
        const recoveredBootstrap = jsonCarrier(
          await documentBodies[1]!,
          "data-project-bootstrap",
        ) as {
          selection?: { kind?: string; grant?: { release?: { publicationRef?: string } } };
        };
        expect(recoveredBootstrap.selection?.kind).toBe("ssr");
        expect(recoveredBootstrap.selection?.grant?.release?.publicationRef).toBe(a.publicationRef);
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll("#todos li")].some(
              (row) => row.textContent === "survivor",
            ),
          undefined,
          { timeout: 60_000 },
        );

        const c = await service.edit("S4 recovery C", [s4DatabaseSources("C")[0]!]);
        await installed(page, "C");
        await page.waitForFunction(
          (version) =>
            document
              .querySelector("div[data-project-application]")
              ?.getAttribute("data-project-version") === version,
          c.versionId,
          { timeout: 90_000 },
        );
        expect(await textOf(page, "label")).toBe("C");
        expect(await page.locator("#todos li").allInnerTexts()).toContain("survivor");
        expect(seen.errors, seen.console.join("\n")).toEqual([]);
      } finally {
        await page
          .evaluate(() =>
            (
              globalThis as typeof globalThis & {
                __s4FrameGate?: { release(): void };
              }
            ).__s4FrameGate?.release(),
          )
          .catch(() => undefined);
        await page.close();
      }
      await service.restart();
      expect(expectSsrDocument(await service.document(), "C", "survivor")).toMatch(
        /<li[^>]*>survivor<\/li>/u,
      );
      const fresh = await context.newPage();
      try {
        await fresh.goto(service.url, { waitUntil: "domcontentloaded" });
        await installed(fresh, "C");
        expect(await fresh.locator("#todos li").allInnerTexts()).toContain("survivor");
      } finally {
        await fresh.close();
      }
    } finally {
      await context.close();
      await service.stop().catch(() => undefined);
    }
  });

  // ── Streamed navigation ─────────────────────────────────────────────────────────────────────────

  /**
   * One immutable SSR project of the installed release with the nested-route fixture, real SQLite
   * rows and shared layout islands, driven in Chrome through actual admission, publication,
   * bootstrap, native Router navigation, server Frames and recovery. Items: (1) levelled SSR and
   * adoption, sibling navigation and Back/Forward without a document load, shared owner/draft/focus,
   * single disposal; (2) B held after first paint, C (the database leaf) completes while B's server
   * read is held, late B output inert; (3) optimistic prediction across a navigation, a departing
   * leaf's action, a late query for a disposed leaf, a shared-layout action during a slow
   * navigation, and a partially painted current-route refresh preempted by navigation; (4) authored
   * pending/error surfaces, active failure recovery to the exact URL/image, and the promotion
   * handoff; (5) restart, server-only code absent from browser bytes, and CSR from the same bytes.
   */
  it("installed nested navigation — shared layouts, supersession, route operations, recovery, promotion handoff, restart and CSR", async () => {
    const harness = await loadHarness();
    const project = await createProject("esm");
    const { projectPath } = project;
    const gateDir = join(dirname(projectPath), "s5-gates");
    const calls = `${gateDir}.calls`;
    await mkdir(gateDir, { recursive: true });
    const gate = async (name: string, content = "") => {
      const target = join(gateDir, name);
      const temporary = `${target}.next`;
      // holdGate reads as soon as the target exists; publish its contents with it.
      await writeFile(temporary, content, "utf8");
      await rename(temporary, target);
    };
    const shut = (name: string) => rm(join(gateDir, name), { force: true });
    const sources = (label: string) => s5NavigationSources(gateDir, label);
    const settingsSource = (label: string) =>
      sources(label).find((source) => source.path === "src/settings.tsx")!;
    for (const source of sources("settings"))
      await writeFile(join(projectPath, source.path), source.source, "utf8");
    await harness.writeInstalledProjectDelivery(projectPath, { ssr: true });
    const service = await openService(project);
    const scan = new ScopeScan();
    const context = await browser.newContext();
    const at = (path: string) => new URL(path, service.url).href;
    const tracked = [
      "tasks-leaf",
      "settings-leaf",
      "slow-wait",
      "slow-body",
      "notes",
      "settings-text",
      "partial-body",
      "held-body",
      "guard-errored",
      "outbox-count",
      "outbox-pending",
      "leaf-query-result",
    ];
    const boundariesOf = (html: string) =>
      [...html.matchAll(/<solid-frame data-fid="([^"]+)" style="display:contents">/gu)].map(
        (match) => match[1]!,
      );
    const noServerCode = (label: string, bytes: Buffer) => {
      const text = bytes.toString("utf8");
      expect(
        text.includes(S5_SERVER_COMPONENT_SENTINEL),
        `${label} carries the server component`,
      ).toBe(false);
      expect(
        text.includes(S5_SERVER_ONLY_SENTINEL),
        `${label} carries the server function body`,
      ).toBe(false);
    };
    /** Route ids from the published plan: each named component's server-placed route. */
    const routeIds = async (url: string) => {
      const publication = await fetchS4Publication(url);
      const plan = publication.uiPlan as unknown as {
        routes: Array<{ routeId: string; render: string; component: unknown }>;
        sites: Array<{
          site: unknown;
          placement: string;
          server: { declarationSlot: string } | null;
        }>;
      };
      const routeOf = (module: string, name: string): string => {
        const site = plan.sites.find((row) => row.server?.declarationSlot === `${module}#${name}`);
        const route = plan.routes.find(
          (row) => JSON.stringify(row.component) === JSON.stringify(site?.site),
        );
        if (site?.placement !== "server" || route?.render !== "server") {
          throw new Error(`${name} is not a server route level: ${JSON.stringify(plan.routes)}`);
        }
        return route.routeId;
      };
      return {
        publication,
        Shell: routeOf("src/app.tsx", "Shell"),
        Project: routeOf("src/app.tsx", "Project"),
        Tasks: routeOf("src/app.tsx", "Tasks"),
        Settings: routeOf("src/settings.tsx", "Settings"),
        Slow: routeOf("src/app.tsx", "Slow"),
        GuardedFail: routeOf("src/app.tsx", "GuardedFail"),
      };
    };
    /** The final authored bytes, compared across restarts and the CSR run. */
    const authored = async () =>
      Object.fromEntries(
        await Promise.all(
          sources("settings B").map(
            async (source) =>
              [source.path, await readFile(join(projectPath, source.path), "utf8")] as const,
          ),
        ),
      );
    /** Writes note rows directly into a stopped project's SQLite database. */
    const seed = async (root: string, titles: readonly string[]): Promise<void> => {
      const { DatabaseSync } = await import("node:sqlite");
      const database = new DatabaseSync(join(root, ".karst", "runtime", "sqlite"));
      try {
        const insert = database.prepare("insert into note (id, title) values (?, ?)");
        for (const [index, title] of titles.entries()) {
          insert.run(
            `8${index}${index}${index}${index}${index}${index}${index}-8181-4181-8181-818181818181`,
            title,
          );
        }
      } finally {
        database.close();
      }
    };
    let page: Page | undefined;
    let csrService: Awaited<ReturnType<typeof openService>> | undefined;
    try {
      await service.start();
      // The next accepted revision binds the UI plan (KST_SSR_ACTIVATION_PENDING pending activation on a fresh project).
      await service.edit("S5 image A", [settingsSource("settings A")]);
      // Seed two rows with the service stopped; the first start admitted the collection.
      await service.stop();
      await seed(projectPath, ["alpha", "beta"]);
      await service.start();

      // ------------------------------------------------------------ (1) levelled SSR document
      const ssrTasks = await fetchDocument(at("/projects/7/tasks"));
      expect(ssrTasks.status).toBe(200);
      expect(ssrTasks.selection?.kind).toBe("ssr");
      expect(ssrTasks.witness?.outcome).toBe("complete");
      expect(ssrTasks.html).not.toContain('data-fid="tr-ui-root"');
      const boundaries = boundariesOf(ssrTasks.html);
      // One boundary per server level (Shell, Project, Tasks), each nested in its parent's slot.
      expect(boundaries).toHaveLength(3);
      expect(boundaries.every((fid) => fid.startsWith("trr1_"))).toBe(true);
      const nesting = [
        ssrTasks.html.indexOf(`data-fid="${boundaries[0]}"`),
        ssrTasks.html.indexOf("<!--slot:children:start-->"),
        ssrTasks.html.indexOf(`data-fid="${boundaries[1]}"`),
        ssrTasks.html.indexOf(
          "<!--slot:children:start-->",
          ssrTasks.html.indexOf(`data-fid="${boundaries[1]}"`),
        ),
        ssrTasks.html.indexOf(`data-fid="${boundaries[2]}"`),
      ];
      expect([...nesting].sort((left, right) => left - right)).toEqual(nesting);
      expect(ssrTasks.html).toMatch(/<p id="notes"[^>]*>(?:<!--[^>]*-->)*alpha,beta<\/p>/u);
      scan.add("S5 levelled document", ssrTasks.html, "document");
      const route = await routeIds(at("/projects/7/tasks"));
      expect(route.publication.revision.cold).toBeNull();
      for (const [index, bytes] of route.publication.clientModuleBytes.entries()) {
        noServerCode(`S5 client module ${index}`, bytes);
        scan.add(`S5 client module ${index}`, bytes, "javascript");
      }
      const releaseA = route.publication.release.versionId;

      page = await context.newPage();
      const seen = await observePage(page, scan, "S5");
      const nav = await observeNavigation(page, tracked);
      const {
        now,
        waitUntil,
        present,
        requestsOf,
        outcome,
        documents,
        eventually,
        receipts,
        receiptAfter,
        deliveryOf,
        settlesOf,
        levelOf,
        quietAfter,
        life,
        actionRequests,
        faultDiagnostics,
      } = nav;
      const count = (entries: readonly string[], entry: string) =>
        entries.filter((row) => row === entry).length;
      const tag = (selector: string, value: string) =>
        page!.evaluate(
          ([target, mark]) => {
            (document.querySelector(target!) as unknown as { __s5: string }).__s5 = mark!;
          },
          [selector, value] as const,
        );
      const tagged = (selector: string, value: string) =>
        page!.evaluate(
          ([target, mark]) =>
            (document.querySelector(target!) as unknown as { __s5?: string } | null)?.__s5 === mark,
          [selector, value] as const,
        );
      const sidebar = () =>
        page!.evaluate(() => ({
          same:
            (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 ===
            "t8",
          value: document.querySelector<HTMLInputElement>("#draft")?.value,
          echo: document.querySelector("#draft-echo")?.textContent,
          focused: document.activeElement?.id,
          count: document.querySelector("#count")?.textContent,
        }));
      const click = (id: string) =>
        page!.evaluate((target) => document.getElementById(target)!.click(), id);
      const answered = (name: string, from: number) =>
        readFile(calls, "utf8").then(
          (text) =>
            text
              .split("\n")
              .some(
                (line) => Number(line.split(" ")[0]) >= from && line.includes(` answer ${name} `),
              ),
          () => false,
        );

      // Network holds: the optimistic write and the departing leaf's query.
      let holdBump = false;
      let bumpReached = false;
      let releaseBump!: () => void;
      const bumpHeld = new Promise<void>((resolve) => {
        releaseBump = resolve;
      });
      let holdQuery = false;
      let heldQuery: Route | undefined;
      await page.route(
        (url) => url.pathname.startsWith("/_server/"),
        async (intercepted) => {
          const request = intercepted.request();
          if (
            holdBump &&
            request.method() === "POST" &&
            request.postData()?.includes("zeta") === true
          ) {
            holdBump = false;
            bumpReached = true;
            await bumpHeld;
          } else if (holdQuery && request.method() === "GET") {
            holdQuery = false;
            heldQuery = intercepted;
            return;
          }
          await intercepted.continue();
        },
      );
      // Recovery answers: kept (their bodies are gone once the recovery document loads) and holdable.
      const recoverAnswers: string[] = [];
      let recoveryHeld: Promise<void> | undefined;
      await page.route(
        (url) => url.pathname === "/__karst/ui/recover",
        async (intercepted) => {
          await recoveryHeld;
          const response = await intercepted.fetch();
          const body = (await response.body()).toString("utf8");
          recoverAnswers.push(body);
          await intercepted.fulfill({
            status: response.status(),
            headers: response.headers(),
            body,
          });
        },
      );

      await page.goto(at("/projects/7/tasks"), { waitUntil: "domcontentloaded" });
      await nav.bootstrapped();
      expect(await parserNodeKept(page, "draft")).toBe(true);
      await waitUntil(
        "seeded rows",
        () => document.getElementById("notes")?.textContent === "alpha,beta",
        undefined,
      );
      await page.click("#tasks-probe");
      await waitUntil(
        "leaf island",
        () => document.querySelector("#tasks-probe")?.textContent === "1",
        undefined,
      );
      await waitUntil(
        "layout count",
        () => document.getElementById("outbox-count")?.textContent === "2",
        undefined,
      );
      // Adopted: no level or intent request, one document.
      expect(requestsOf("/__karst/ui/frames", 0)).toEqual([]);
      expect(requestsOf("/__karst/ui/navigate", 0)).toEqual([]);
      expect(documents()).toBe(1);

      // ------------------------------------------------------------ (1) sibling navigation keeps the layout
      await tag("#draft", "t8");
      await page.focus("#draft");
      await page.keyboard.type("hello");
      const typed = {
        same: true,
        value: "hello",
        echo: "hello",
        focused: "draft",
        count: await page.evaluate(() => document.querySelector("#count")!.textContent),
      };
      expect(await sidebar()).toEqual(typed);
      const siblingAt = now();
      // `click()` in the page keeps focus in the input; Router intercepts the anchor natively.
      await click("to-settings");
      await present("settings-leaf");
      await waitUntil(
        "tasks departed",
        () => document.getElementById("tasks-leaf") === null,
        undefined,
      );
      const siblingReceipt = await receiptAfter(siblingAt);
      expect(siblingReceipt).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/settings",
      });
      const imageA = siblingReceipt.image!;
      expect(await textOf(page, "settings-text")).toBe("settings A");
      expect(await sidebar()).toEqual(typed);
      // Only the changed leaf level streamed; the retained layouts were never requested.
      expect(requestsOf("/__karst/ui/frames", siblingAt).map(levelOf)).toEqual([route.Settings]);
      let lifetimes = await life();
      expect([count(lifetimes, "mount:tasks"), count(lifetimes, "cleanup:tasks")]).toEqual([1, 1]);

      // Back and Forward stream too; the layout's owner, draft and focus stay.
      const backAt = now();
      await page.evaluate(() => history.back());
      await waitUntil(
        "Back to tasks",
        () =>
          location.pathname === "/projects/7/tasks" &&
          document.getElementById("settings-leaf") === null &&
          document.getElementById("notes")?.textContent === "alpha,beta",
        undefined,
      );
      expect(await receiptAfter(backAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/tasks",
        image: imageA,
      });
      expect(requestsOf("/__karst/ui/frames", backAt).map(levelOf)).toEqual([route.Tasks]);
      const forwardAt = now();
      await page.evaluate(() => history.forward());
      await waitUntil(
        "Forward to settings",
        () =>
          location.pathname === "/projects/7/settings" &&
          document.getElementById("tasks-leaf") === null &&
          document.getElementById("settings-text")?.textContent === "settings A",
        undefined,
      );
      expect(await receiptAfter(forwardAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/settings",
      });
      expect(await sidebar()).toEqual(typed);
      lifetimes = await life();
      expect([count(lifetimes, "mount:tasks"), count(lifetimes, "cleanup:tasks")]).toEqual([2, 2]);
      expect(documents()).toBe(1);

      // ------------------------------------------------------------ (2) B held after first paint; C completes
      await shut("partial");
      const bAt = now();
      await click("to-partial");
      await present("partial-head");
      await present("partial-wait");
      await eventually("B's island hydrated", async () => (await life()).includes("mount:partial"));
      const bFrames = requestsOf("/__karst/ui/frames", bAt);
      expect(bFrames).toHaveLength(1);
      expect(outcome(bFrames[0]!)).toBeUndefined();
      const bDelivery = deliveryOf(bFrames[0]!)!;
      expect(bDelivery).toMatch(/^udd1_/u);
      expect(receipts(bAt)).toEqual([]);
      // C is the database leaf; B's server read stays held in the host throughout.
      const cAt = now();
      await click("to-tasks");
      await waitUntil(
        "C's rows",
        () => document.getElementById("notes")?.textContent === "alpha,beta",
        undefined,
      );
      const cReceipt = await receiptAfter(cAt);
      const bRead = await answered("partial", 0);
      expect({
        cReceipt: { kind: cReceipt.kind, path: cReceipt.path },
        bReadAnswered: bRead,
      }).toEqual({
        cReceipt: { kind: "route-confirmed", path: "/projects/7/tasks" },
        bReadAnswered: false,
      });
      // B was retired without waiting for any B terminal proof, EOF or abort acknowledgement.
      expect(outcome(bFrames[0]!)?.kind).toBe("failed");
      expect(settlesOf(bDelivery)).toEqual(["superseded"]);
      lifetimes = await life();
      expect([count(lifetimes, "mount:partial"), count(lifetimes, "cleanup:partial")]).toEqual([
        1, 1,
      ]);
      expect(await sidebar()).toEqual(typed);
      // Late B: its held read now answers with an authored failure. Nothing of B paints, settles,
      // faults or recovers, and C stays current.
      const lateAt = now();
      const lateWall = Date.now();
      await gate("partial", "fail");
      await eventually("B's held read answered", () => answered("partial", lateWall));
      await quietAfter(lateAt);
      expect({
        leaf: await page.evaluate(() => document.getElementById("partial-leaf") !== null),
        notes: await textOf(page, "notes"),
        path: await page.evaluate(() => location.pathname),
        settles: settlesOf(bDelivery),
        recover: requestsOf("/__karst/ui/recover", lateAt).length,
        diagnostics: faultDiagnostics(lateAt),
        receipts: receipts(lateAt),
      }).toEqual({
        leaf: false,
        notes: "alpha,beta",
        path: "/projects/7/tasks",
        settles: ["superseded"],
        recover: 0,
        diagnostics: [],
        receipts: [],
      });
      expect(
        nav.events.some(
          (event) => event.kind === "mark" && event.id === "partial-body" && event.present === true,
        ),
      ).toBe(false);
      expect(await life()).toEqual(lifetimes);

      // ------------------------------------------------------------ (3) one optimistic prediction across a navigation
      await tag("#outbox", "outbox");
      holdBump = true;
      const bumpAt = now();
      await click("outbox-add");
      await eventually("bump sent and held", () => bumpReached);
      await waitUntil(
        "layout prediction",
        () =>
          document.getElementById("outbox-pending")?.textContent === "1" &&
          document.getElementById("outbox-count")?.textContent === "3",
        undefined,
      );
      const predictedAt = now();
      await click("to-settings");
      await present("settings-leaf");
      expect(await receiptAfter(predictedAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/settings",
      });
      // The shared layout's view kept its owner and its one outstanding prediction.
      expect({
        same: await tagged("#outbox", "outbox"),
        pending: await textOf(page, "outbox-pending"),
        count: await textOf(page, "outbox-count"),
      }).toEqual({ same: true, pending: "1", count: "3" });
      releaseBump();
      await waitUntil(
        "prediction retired by coverage",
        () =>
          document.getElementById("outbox-status")?.textContent === "committed" &&
          document.getElementById("outbox-pending")?.textContent === "0" &&
          document.getElementById("outbox-count")?.textContent === "3",
        undefined,
      );
      // Applied exactly once: never shown twice, one durable request.
      expect(
        nav.events
          .filter(
            (event) => event.kind === "mark" && event.id === "outbox-count" && event.t >= bumpAt,
          )
          .map((event) => event.detail)
          .filter((text) => text !== "3" && text !== "2" && text !== ""),
      ).toEqual([]);
      expect(actionRequests("zeta", bumpAt)).toHaveLength(1);
      expect(await tagged("#outbox", "outbox")).toBe(true);
      await eventually(
        "refresh of the destination after the commit",
        () => requestsOf("/__karst/ui/navigate", predictedAt).length === 2,
      );
      const bumpRefresh = requestsOf("/__karst/ui/navigate", predictedAt)[1]!;
      expect(JSON.parse(bumpRefresh.body!)).toMatchObject({
        url: { pathname: "/projects/7/settings" },
      });
      await receiptAfter(bumpRefresh.t);
      await quietAfter(now());

      // ------------------------------------------------------------ (3) a departing leaf's action settles
      const tasksAt = now();
      await click("to-tasks");
      await waitUntil(
        "tasks with the committed prediction",
        () => document.getElementById("notes")?.textContent === "alpha,beta,zeta",
        undefined,
      );
      await receiptAfter(tasksAt);
      await shut("add");
      const leafActionAt = now();
      await click("leaf-add");
      await eventually(
        "leaf action sent",
        () => actionRequests("delta", leafActionAt).length === 1,
      );
      const departAt = now();
      await click("to-settings");
      // The destination's level is requested before the action commits.
      await eventually(
        "settings level requested",
        () => requestsOf("/__karst/ui/frames", departAt).length > 0,
      );
      await gate("add");
      await eventually(
        "leaf action outcome",
        () => outcome(actionRequests("delta", leafActionAt)[0]!) !== undefined,
      );
      await present("settings-leaf");
      // The commit refreshes the current destination (settings), never the departed tasks route.
      await eventually(
        "refresh after the departed leaf's commit",
        () => requestsOf("/__karst/ui/navigate", departAt).length === 2,
      );
      const leafRefresh = requestsOf("/__karst/ui/navigate", departAt)[1]!;
      const leafRefreshReceipt = await receiptAfter(leafRefresh.t);
      expect(JSON.parse(leafRefresh.body!)).toMatchObject({
        url: { pathname: "/projects/7/settings" },
      });
      expect(leafRefreshReceipt).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/settings",
      });
      expect(
        requestsOf("/__karst/ui/frames", leafRefresh.t)
          .filter((event) => event.t < leafRefreshReceipt.t)
          .map(levelOf)
          .sort(),
      ).toEqual([route.Shell, route.Project, route.Settings].sort());
      await quietAfter(now());
      // One request, one commit: navigation never retried the action.
      expect(actionRequests("delta", leafActionAt)).toHaveLength(1);

      // ------------------------------------------------------------ (3) a late query for the departed leaf
      const queryLeafAt = now();
      await click("to-tasks");
      await waitUntil(
        "tasks with the departed leaf's commit",
        () => document.getElementById("notes")?.textContent === "alpha,beta,delta,zeta",
        undefined,
      );
      await receiptAfter(queryLeafAt);
      holdQuery = true;
      await click("leaf-query");
      await eventually("leaf query held", () => heldQuery !== undefined);
      const cleanupsBefore = count(await life(), "cleanup:tasks");
      const queryDepartAt = now();
      await click("to-settings");
      await present("settings-leaf");
      await receiptAfter(queryDepartAt);
      expect(count(await life(), "cleanup:tasks")).toBe(cleanupsBefore + 1);
      const releaseAt = now();
      const lateQuery = page.waitForResponse(
        (response) => response.request() === heldQuery!.request(),
        { timeout: 60_000 },
      );
      await heldQuery!.continue();
      expect((await lateQuery).status()).toBe(200);
      await quietAfter(releaseAt);
      expect({
        leaf: await page.evaluate(() => document.getElementById("tasks-leaf") !== null),
        result: await textOf(page, "leaf-query-result"),
        path: await page.evaluate(() => location.pathname),
        settings: await textOf(page, "settings-text"),
        cleanups: count(await life(), "cleanup:tasks"),
        errors: nav.errors,
      }).toEqual({
        leaf: false,
        result: null,
        path: "/projects/7/settings",
        settings: "settings A",
        cleanups: cleanupsBefore + 1,
        errors: [],
      });
      expect(
        nav.events.some(
          (event) =>
            event.kind === "mark" &&
            event.id === "leaf-query-result" &&
            event.t >= queryDepartAt &&
            event.present === true,
        ),
      ).toBe(false);

      // ------------------------------------------------------------ (3)/(4) shared-layout action during a slow navigation
      await shut("slow");
      const slowAt = now();
      await click("to-slow");
      // The authored pending surface: the level's head and its Loading fallback before terminal proof.
      await present("slow-head");
      await present("slow-wait");
      const slowFrames = requestsOf("/__karst/ui/frames", slowAt);
      expect(slowFrames.map(levelOf)).toEqual([route.Slow]);
      expect(outcome(slowFrames[0]!)).toBeUndefined();
      const layoutActionAt = now();
      await click("layout-add");
      await waitUntil(
        "layout action",
        () => document.getElementById("layout-add-status")?.textContent === "saved gamma",
        undefined,
      );
      expect(
        await page.evaluate(() => ({
          wait: document.getElementById("slow-wait") !== null,
          path: location.pathname,
        })),
      ).toEqual({ wait: true, path: "/projects/7/slow" });
      expect(actionRequests("gamma", layoutActionAt)).toHaveLength(1);
      await gate("slow");
      await waitUntil(
        "slow body",
        () => document.getElementById("slow-body")?.textContent === "slow ready",
        undefined,
      );
      const slowReceipt = await receiptAfter(slowAt);
      expect(slowReceipt).toMatchObject({ kind: "route-confirmed", path: "/projects/7/slow" });
      // Once B is current, one coalesced refresh re-issues the levels whose content predates the commit.
      await eventually(
        "coalesced refresh",
        () => requestsOf("/__karst/ui/navigate", slowReceipt.t).length === 1,
      );
      const slowRefresh = requestsOf("/__karst/ui/navigate", slowReceipt.t)[0]!;
      expect(JSON.parse(slowRefresh.body!)).toMatchObject({
        kind: "navigation-intent",
        url: { pathname: "/projects/7/slow" },
      });
      await receiptAfter(slowRefresh.t);
      await quietAfter(now());

      // ------------------------------------------------------------ (3) a partially painted refresh is preempted
      // A durable change on the current route: its refresh re-renders every level. The slow level's
      // section is held again, so the refresh paints its layouts and stays open.
      await shut("slow");
      const secondActionAt = now();
      await click("layout-add");
      await eventually("second layout action", () => {
        const sent = actionRequests("gamma", secondActionAt);
        return sent.length === 1 && outcome(sent[0]!) !== undefined;
      });
      await eventually(
        "refresh intent",
        () => requestsOf("/__karst/ui/navigate", secondActionAt).length === 1,
      );
      const refreshIntent = requestsOf("/__karst/ui/navigate", secondActionAt)[0]!;
      expect(JSON.parse(refreshIntent.body!)).toMatchObject({
        url: { pathname: "/projects/7/slow" },
      });
      const refreshFrames = () => requestsOf("/__karst/ui/frames", refreshIntent.t);
      const refreshSlow = () => refreshFrames().find((event) => levelOf(event) === route.Slow);
      await eventually("refresh painted its layouts; its slow level is open", () => {
        const project = refreshFrames().find((event) => levelOf(event) === route.Project);
        const projectDelivery = project === undefined ? undefined : deliveryOf(project);
        const slow = refreshSlow();
        return (
          projectDelivery !== undefined &&
          settlesOf(projectDelivery).includes("complete") &&
          slow !== undefined &&
          deliveryOf(slow) !== undefined &&
          outcome(slow) === undefined
        );
      });
      const refreshSlowDelivery = deliveryOf(refreshSlow()!)!;
      const preemptAt = now();
      await click("to-settings");
      await present("settings-leaf");
      const preemptReceipt = await receiptAfter(preemptAt);
      expect(preemptReceipt).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/settings",
      });
      // Retired without waiting for the refresh: its open level aborted and settled `superseded`.
      expect(outcome(refreshSlow()!)?.kind).toBe("failed");
      expect(settlesOf(refreshSlowDelivery)).toEqual(["superseded"]);
      expect(receipts(refreshIntent.t).filter((row) => row.path === "/projects/7/slow")).toEqual(
        [],
      );
      expect(await sidebar()).toMatchObject({ same: true, value: "hello", echo: "hello" });
      expect(await tagged("#outbox", "outbox")).toBe(true);
      await gate("slow");
      await quietAfter(now());

      // ------------------------------------------------------------ (4) client layout Errored owns a server level error
      const guardedAt = now();
      await click("to-guarded");
      await present("guarded-ok");
      expect(await receiptAfter(guardedAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/guarded/ok",
      });
      await tag("#guard-inc", "guard");
      await page.click("#guard-inc");
      await waitUntil(
        "client layout live",
        () => document.getElementById("guard-count")?.textContent === "1",
        undefined,
      );
      const failAt = now();
      const failDocuments = documents();
      await click("to-guarded-fail");
      await present("guard-errored");
      const failFrames = requestsOf("/__karst/ui/frames", failAt);
      expect(failFrames.map(levelOf)).toEqual([route.GuardedFail]);
      const failDelivery = deliveryOf(failFrames[0]!)!;
      await eventually("errored level settled", () => settlesOf(failDelivery).length > 0);
      await quietAfter(now());
      expect({
        fallback: (await textOf(page, "guard-errored")) !== "",
        same: await tagged("#guard-inc", "guard"),
        count: await textOf(page, "guard-count"),
        path: await page.evaluate(() => location.pathname),
        settles: settlesOf(failDelivery),
        recover: requestsOf("/__karst/ui/recover", failAt).length,
        receipts: receipts(failAt),
        diagnostics: faultDiagnostics(failAt),
        documents: documents(),
      }).toEqual({
        fallback: true,
        same: true,
        count: "1",
        path: "/guarded/fail",
        settles: ["complete"],
        recover: 0,
        receipts: [],
        diagnostics: [],
        documents: failDocuments,
      });
      const okAt = now();
      await click("to-guarded-ok");
      await present("guarded-ok");
      expect(await receiptAfter(okAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/guarded/ok",
      });
      expect({
        errored: await page.evaluate(() => document.getElementById("guard-errored") !== null),
        same: await tagged("#guard-inc", "guard"),
        count: await textOf(page, "guard-count"),
      }).toEqual({ errored: false, same: true, count: "1" });

      // ------------------------------------------------------------ (4) active failure recovers the exact URL and image
      const finalRows = "alpha,beta,delta,gamma,gamma,zeta";
      const confirmedAt = now();
      await click("to-tasks");
      await waitUntil(
        "A'",
        (rows) => document.getElementById("notes")?.textContent === rows,
        finalRows,
      );
      expect(await receiptAfter(confirmedAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/tasks",
        image: imageA,
      });
      await shut("held");
      const heldAt = now();
      await click("to-held");
      await present("held-head");
      await present("held-wait");
      const heldFrames = requestsOf("/__karst/ui/frames", heldAt);
      expect(heldFrames).toHaveLength(1);
      expect(outcome(heldFrames[0]!)).toBeUndefined();
      const heldDelivery = deliveryOf(heldFrames[0]!)!;
      let releaseRecovery!: () => void;
      recoveryHeld = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      const faultAt = now();
      await gate("held", "fail");
      await eventually(
        "fault observed",
        () => requestsOf("/__karst/ui/recover", faultAt).length === 1,
      );
      const halted = await page.evaluate(() => ({
        inert: document.querySelector<HTMLElement>("div[data-project-application]")?.inert === true,
        path: location.pathname,
      }));
      expect({ halted, settles: settlesOf(heldDelivery), receipts: receipts(heldAt) }).toEqual({
        halted: { inert: true, path: "/projects/7/held" },
        settles: ["terminal"],
        receipts: [],
      });
      expect(
        requestsOf("/__karst/project/diagnostics", faultAt).some(
          (event) => event.body?.includes("KST_UI_DELIVERY_FAILED_AFTER_APPLY") === true,
        ),
      ).toBe(true);
      const recoveryDocuments = documents();
      releaseRecovery();
      await eventually("recovery document", () => documents() === recoveryDocuments + 1);
      recoveryHeld = undefined;
      const recoveryDocument = nav.events
        .filter((event) => event.kind === "request" && event.type === "document")
        .at(-1)!;
      expect(recoveryDocument.path).toBe("/projects/7/tasks");
      expect(JSON.parse(recoverAnswers.at(-1)!)).toMatchObject({
        kind: "reload-target-reserved",
        url: { pathname: "/projects/7/tasks", search: "" },
      });
      await waitUntil(
        "recovered A' with committed data",
        (expected) =>
          document
            .querySelector("div[data-project-application]")
            ?.getAttribute("data-project-version") === expected.release &&
          document.getElementById("notes")?.textContent === expected.rows,
        { release: releaseA, rows: finalRows },
      );
      await nav.bootstrapped();
      const afterRecoveryAt = now();
      await click("to-settings");
      await present("settings-leaf");
      expect(await receiptAfter(afterRecoveryAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/settings",
        image: imageA,
      });

      // ------------------------------------------------------------ (4) navigation during promoted-image application
      // Current route: the slow leaf, confirmed. A server-only edit publishes B; the promotion
      // re-streams every level of the current URL under B. Its layouts apply (B applied) while the
      // slow level's section is held; the next navigation takes the host's target-URL handoff.
      const slowAgainAt = now();
      await click("to-slow");
      await waitUntil(
        "slow ready",
        () => document.getElementById("slow-body")?.textContent === "slow ready",
        undefined,
      );
      await receiptAfter(slowAgainAt);
      await shut("slow");
      const editAt = now();
      const promoted = service.edit("S5 image B", [settingsSource("settings B")]);
      const promotionIntent = () =>
        requestsOf("/__karst/ui/navigate", editAt).find((event) =>
          event.body?.includes('"promotion"'),
        );
      await eventually("promotion intent", () => promotionIntent() !== undefined, 300_000);
      const promotionEpoch = (JSON.parse(promotionIntent()!.body!) as { epoch: number }).epoch;
      const promotionFrames = () =>
        requestsOf("/__karst/ui/frames", promotionIntent()!.t).filter(
          (event) => (JSON.parse(event.body!) as { epoch?: number }).epoch === promotionEpoch,
        );
      await eventually("B applied while its slow level is open", () => {
        const applied = promotionFrames().some((event) => {
          const delivery = deliveryOf(event);
          return (
            levelOf(event) !== route.Slow &&
            delivery !== undefined &&
            settlesOf(delivery).includes("complete")
          );
        });
        const slow = promotionFrames().find((event) => levelOf(event) === route.Slow);
        return applied && slow !== undefined && outcome(slow) === undefined;
      });
      expect(receipts(promotionIntent()!.t)).toEqual([]);
      const handoffAt = now();
      const handoffDocuments = documents();
      await click("to-tasks");
      await eventually("handoff document", () => documents() === handoffDocuments + 1);
      const b = await promoted;
      const handoffRequests = requestsOf("/__karst/ui/recover", handoffAt);
      expect(handoffRequests.map((event) => JSON.parse(event.body!) as unknown)).toEqual([
        expect.objectContaining({
          kind: "handoff",
          url: expect.objectContaining({ pathname: "/projects/7/tasks" }),
        }),
      ]);
      expect(JSON.parse(recoverAnswers.at(-1)!)).toMatchObject({
        kind: "reload-target-reserved",
        url: { pathname: "/projects/7/tasks", search: "" },
      });
      const handoffDocument = nav.events
        .filter((event) => event.kind === "request" && event.type === "document")
        .at(-1)!;
      expect(handoffDocument.path).toBe("/projects/7/tasks");
      await waitUntil(
        "the handed-off document runs B",
        (expected) =>
          document
            .querySelector("div[data-project-application]")
            ?.getAttribute("data-project-version") === expected.release &&
          document.getElementById("notes")?.textContent === expected.rows,
        { release: b.versionId, rows: finalRows },
      );
      await nav.bootstrapped();
      const onBAt = now();
      await click("to-settings");
      await waitUntil(
        "settings on B",
        () => document.getElementById("settings-text")?.textContent === "settings B",
        undefined,
      );
      const onB = await receiptAfter(onBAt);
      expect(onB).toMatchObject({ kind: "route-confirmed", path: "/projects/7/settings" });
      const imageB = onB.image!;
      expect(imageB).not.toBe(imageA);
      expect(receipts(promotionIntent()!.t).filter((row) => row.t < handoffAt)).toEqual([]);
      await gate("slow");
      expect(nav.errors).toEqual([]);
      expect(
        nav.consoleLines.some((line) =>
          /REACTIVITY_HALTED|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(
            line,
          ),
        ),
      ).toBe(false);
      expect(seen.errors, seen.console.join("\n")).toEqual([]);
      await page.close();
      page = undefined;

      // ------------------------------------------------------------ (5) restart: data, source, history, served image
      const routeB = await routeIds(at("/projects/7/settings"));
      expect(routeB.publication.release.versionId).toBe(b.versionId);
      for (const [index, bytes] of routeB.publication.clientModuleBytes.entries()) {
        noServerCode(`S5 B client module ${index}`, bytes);
        scan.add(`S5 B client module ${index}`, bytes, "javascript");
      }
      const sourceBefore = await authored();
      expect(sourceBefore).toEqual(
        Object.fromEntries(sources("settings B").map((source) => [source.path, source.source])),
      );
      const statusBefore = await service.inspect();
      await service.restart();
      const statusAfter = await service.inspect();
      expect(statusAfter.session).toEqual(statusBefore.session);
      expect(await authored()).toEqual(sourceBefore);
      const routeRestarted = await routeIds(at("/projects/7/settings"));
      expect(routeRestarted.publication.release).toEqual(routeB.publication.release);
      const restartedDocument = await fetchDocument(at("/projects/7/tasks"));
      expect(restartedDocument.selection?.kind).toBe("ssr");
      expect(boundariesOf(restartedDocument.html)).toHaveLength(3);
      expect(restartedDocument.html).toContain(finalRows);
      scan.add("S5 restarted document", restartedDocument.html, "document");
      const fresh = await context.newPage();
      page = fresh;
      const freshSeen = await observePage(fresh, scan, "S5 restarted");
      const freshNav = await observeNavigation(fresh, tracked);
      await fresh.goto(at("/projects/7/settings"), { waitUntil: "domcontentloaded" });
      await freshNav.bootstrapped();
      expect(await textOf(fresh, "settings-text")).toBe("settings B");
      await freshNav.waitUntil(
        "restarted count",
        () => document.getElementById("outbox-count")?.textContent === "6",
        undefined,
      );
      const restartedAt = freshNav.now();
      await fresh.evaluate(() => document.getElementById("to-tasks")!.click());
      await freshNav.waitUntil(
        "restarted rows",
        (rows) => document.getElementById("notes")?.textContent === rows,
        finalRows,
      );
      expect(await freshNav.receiptAfter(restartedAt)).toMatchObject({
        kind: "route-confirmed",
        path: "/projects/7/tasks",
        image: imageB,
      });
      expect(freshNav.documents()).toBe(1);
      expect(freshSeen.errors, freshSeen.console.join("\n")).toEqual([]);
      await fresh.close();
      page = undefined;

      // ------------------------------------------------------------ (5) the same bytes with SSR omitted
      // A fresh project of the same release with the identical authored bytes and no delivery
      // setting, seeded with the same rows, takes the CSR path. (Turning SSR off on the project
      // above leaves its accepted island-shaped image served without a bootstrap grant: KST_CLIENT_REVISION_ADMISSION_REFUSED,
      // reported separately; the accepted SSR revisions stay immutable.)
      await service.stop();
      const csrProject = await createProject("esm");
      expect(
        JSON.parse(await readFile(join(csrProject.projectPath, "karst.config.json"), "utf8")),
      ).not.toHaveProperty("delivery");
      for (const source of sources("settings B")) {
        await writeFile(join(csrProject.projectPath, source.path), source.source, "utf8");
      }
      csrService = await openService(csrProject);
      await csrService.start();
      await csrService.stop();
      await seed(csrProject.projectPath, finalRows.split(","));
      await csrService.start();
      const csrAt = (path: string) => new URL(path, csrService!.url).href;
      expect(
        Object.fromEntries(
          await Promise.all(
            sources("settings B").map(
              async (source) =>
                [
                  source.path,
                  await readFile(join(csrProject.projectPath, source.path), "utf8"),
                ] as const,
            ),
          ),
        ),
      ).toEqual(sourceBefore);
      const csrDocument = await fetchDocument(csrAt("/projects/7/tasks"));
      expectCsrDocument(csrDocument, finalRows);
      scan.add("S5 CSR document", csrDocument.html, "document");
      const csr = await context.newPage();
      page = csr;
      const csrSeen = await observePage(csr, scan, "S5 CSR");
      const csrNav = await observeNavigation(csr, tracked);
      await csr.goto(csrAt("/projects/7/tasks"), { waitUntil: "domcontentloaded" });
      await csrNav.waitUntil(
        "CSR rows",
        (rows) => document.getElementById("notes")?.textContent === rows,
        finalRows,
        90_000,
      );
      await csrNav.bootstrapped();
      await csrNav.waitUntil(
        "CSR count",
        () => document.getElementById("outbox-count")?.textContent === "6",
        undefined,
      );
      await csr.evaluate(() => {
        (document.querySelector("#draft") as unknown as { __s5: string }).__s5 = "t8";
      });
      await csr.focus("#draft");
      await csr.keyboard.type("hello");
      const csrTyped = await csr.evaluate(() => ({
        same:
          (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 === "t8",
        value: document.querySelector<HTMLInputElement>("#draft")?.value,
        focused: document.activeElement?.id,
      }));
      await csr.evaluate(() => document.getElementById("to-settings")!.click());
      await csrNav.waitUntil(
        "CSR settings",
        () =>
          document.getElementById("settings-text")?.textContent === "settings B" &&
          document.getElementById("tasks-leaf") === null,
        undefined,
      );
      expect(
        await csr.evaluate(() => ({
          same:
            (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 ===
            "t8",
          value: document.querySelector<HTMLInputElement>("#draft")?.value,
          focused: document.activeElement?.id,
        })),
      ).toEqual(csrTyped);
      expect(csrTyped).toEqual({ same: true, value: "hello", focused: "draft" });
      const csrLife = await csr.evaluate(
        () => (globalThis as { __s5Life?: string[] }).__s5Life ?? [],
      );
      expect([count(csrLife, "mount:tasks"), count(csrLife, "cleanup:tasks")]).toEqual([1, 1]);
      await csr.evaluate(() => history.back());
      await csrNav.waitUntil(
        "CSR Back",
        (rows) =>
          location.pathname === "/projects/7/tasks" &&
          document.getElementById("notes")?.textContent === rows,
        finalRows,
      );
      await csr.evaluate(() => document.getElementById("to-guarded")!.click());
      await csrNav.waitUntil(
        "CSR guarded",
        () => document.getElementById("guarded-ok") !== null,
        undefined,
      );
      await csr.evaluate(() => document.getElementById("to-guarded-fail")!.click());
      // In CSR the leaf runs as a client component. Its automatic boundary hands the throw to the
      // layout's authored Errored, as stock Solid does, and still reports it once as the leaf's
      // contained KST_UNCAUGHT_REACTIVE_ERROR (`reportAppCaughtError`).
      await csrNav.waitUntil(
        "CSR authored fallback",
        () => document.getElementById("guard-errored")?.textContent === "authored guarded failure",
        undefined,
      );
      expect(
        await csr.evaluate(() => document.querySelector("[data-component-error]") === null),
      ).toBe(true);
      await csr.evaluate(() => document.getElementById("guard-inc")!.click());
      await csrNav.waitUntil(
        "CSR layout remains live",
        () => document.getElementById("guard-count")?.textContent === "1",
        undefined,
      );
      await csr.evaluate(() => document.getElementById("to-guarded-ok")!.click());
      await csrNav.waitUntil(
        "CSR leaves failed component",
        () =>
          document.getElementById("guarded-ok") !== null &&
          document.getElementById("guard-errored") === null,
        undefined,
      );
      expect(await textOf(csr, "guard-count")).toBe("1");
      const appCaughtReports = () =>
        csrNav
          .requestsOf("/__karst/project/diagnostics", 0)
          .filter((event) => event.body?.includes("KST_UNCAUGHT_REACTIVE_ERROR") === true);
      await expect.poll(() => appCaughtReports().length).toBe(1);
      expect(appCaughtReports()[0]!.body).toContain('"slot":"src/app.tsx#GuardedFail"');
      expect(appCaughtReports()[0]!.body).toContain("authored guarded failure");
      // Plain client Router navigation: no document load and no UI delivery request.
      expect(csrNav.documents()).toBe(1);
      expect(
        csrNav.events.filter(
          (event) => event.kind === "request" && event.path?.startsWith("/__karst/ui/") === true,
        ),
      ).toEqual([]);
      expect(csrSeen.errors, csrSeen.console.join("\n")).toEqual([]);
      await csr.close();
      page = undefined;
      expect(await scan.assertClean()).toBeGreaterThan(8);
    } finally {
      await page?.close().catch(() => undefined);
      for (const name of ["partial", "held", "slow", "add"])
        await gate(name).catch(() => undefined);
      await context.close();
      await service.stop().catch(() => undefined);
      await csrService?.stop().catch(() => undefined);
    }
  });
});
