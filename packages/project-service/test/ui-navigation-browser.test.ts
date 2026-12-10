/**
 * Integration: the first real end-to-end trace of streamed navigation.
 *
 * Real: the checkout project service (`startNodeProjectService`) with its host child, render
 * Worker, PGlite database, gateway and levelled SSR document; the project browser shell and island
 * runtime it serves; headless Chrome. Nothing on the navigation path is faked. The project has
 * authored nested routes: a pathless app shell, a parameterized project layout with an
 * editable shared island, a database-backed leaf with its own island, a plain leaf, a leaf with a
 * held section and a leaf whose render throws.
 * The project also has a client layout between server levels: the pathless server shell, a client `Guarded`
 * layout whose authored `<Errored>` encloses its outlet, and two server leaves, one with an island
 * and one whose render throws. It hydrates from the levelled SSR document, stays live across
 * child-only navigation, and shows the authored fallback for the throwing leaf.
 * Router action islands in the shared layout and in the database leaf cover an action
 * during a slow navigation, one sent before its leaf departs, and a navigation while a kept layout
 * island's action is pending, each followed by exactly one refresh of the current destination.
 * Then come Back/Forward while a level is partially painted, a back-forward-cache restore, body
 * edits of the server query and action an island binds (each promotes in place and keeps the
 * island's state; the island's next action and query run against the successor), a
 * levelled promotion to a server-only successor, and exact URL/image recovery after an injected
 * post-application fault (a level response cut after its first painted records). The authored
 * level error runs on the promoted image; last, a failed image successor C is held while the
 * same-image failures before it hold nothing.
 * The trace records the PGlite-profile hold (a level's first bytes wait for a pending action's
 * commit), and the combined trace is its own case.
 * Runtime tracking is checked along the same trace (`observedNodes`): server-only
 * and hydrated island nodes resolve to their source through their uses after adoption, a level
 * painted before its terminal proof resolves while its section is held, a superseded level leaves
 * no node, and a server-only successor's level resolves under the successor release.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 * `S5_NAV_TRACE=<file>` records the observed request/DOM event log.
 */
import { createRequire } from "node:module";
import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, expect, it } from "vitest";

import {
  admitUiArtifactPieceV1,
  clientDataUrl,
  decodeUiPlanPartsV1,
  uiPlanPartIdsV1,
} from "@karst/atlas";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { validateProjectRoot } from "../src/project-root.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";
import { observedNodes } from "./helpers/page-observation-probe.js";

interface PwRequest {
  url(): string;
  method(): string;
  resourceType(): string;
  postData(): string | null;
  failure(): { errorText: string } | null;
  response(): Promise<{
    status(): number;
    text(): Promise<string>;
    headers(): Record<string, string>;
  } | null>;
}
interface PwRoute {
  request(): PwRequest;
  continue(): Promise<void>;
  fetch(): Promise<{
    status(): number;
    headers(): Record<string, string>;
    body(): Promise<Buffer>;
  }>;
  fulfill(response: {
    status: number;
    headers: Record<string, string>;
    body: string;
  }): Promise<void>;
}
interface PwPage {
  route(match: (url: URL) => boolean, handler: (route: PwRoute) => Promise<void>): Promise<void>;
  on(event: "pageerror", callback: (error: Error) => void): void;
  on(event: "console", callback: (message: { type(): string; text(): string }) => void): void;
  on(
    event: "request" | "requestfinished" | "requestfailed",
    callback: (request: PwRequest) => void,
  ): void;
  on(
    event: "response",
    callback: (response: {
      request(): PwRequest;
      status(): number;
      headers(): Record<string, string>;
    }) => void,
  ): void;
  exposeFunction(name: string, fn: (...args: never[]) => unknown): Promise<void>;
  addInitScript(fn: () => void): Promise<void>;
  goto(url: string): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  focus(selector: string): Promise<void>;
  keyboard: { type(text: string): Promise<void> };
  waitForFunction(
    fn: () => boolean,
    arg?: undefined,
    options?: { timeout?: number },
  ): Promise<unknown>;
  waitForFunction<A>(
    fn: (arg: A) => boolean,
    arg: A,
    options?: { timeout?: number },
  ): Promise<unknown>;
}
const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as {
  chromium: {
    launch(options: { channel: "chrome"; headless: true; args: readonly string[] }): Promise<{
      newContext(): Promise<{ newPage(): Promise<PwPage>; close(): Promise<void> }>;
      close(): Promise<void>;
    }>;
  };
};

/** `S5_NAV_TRACE=<file>` appends the recorded observations there. */
const trace = (label: string, value: unknown): void => {
  const file = process.env.S5_NAV_TRACE;
  if (file !== undefined)
    appendFileSync(
      file,
      `== ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 1)}\n`,
    );
};

let root: string | undefined;
let service: RunningNodeProjectService | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let context: Awaited<ReturnType<NonNullable<typeof browser>["newContext"]>> | undefined;
afterAll(async () => {
  await browser?.close();
});
afterEach(async () => {
  await context?.close();
  context = undefined;
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

const SCHEMA = `import { collection } from "karst/db";
export const Note = collection("note", { title: { type: "text", required: true } });
`;
const NOTES = (dir: string) => `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export const listNoteTitles = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "note", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
  return rows.map((row) => row.title).join(",");
});

/**
 * A durable write; with \`gate\`, it commits only once \`<gates>/<gate>\` exists (at most 4.5 s). The
 * write comes first because the transaction begins at the first database call, so the handler waits
 * inside its application write transaction; \`<gates>/<gate>.entered\` marks it waiting.
 */
export async function addNote(title: string, gate: string): Promise<string> {
  "use server";
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { existsSync(path: string): boolean; writeFileSync(path: string, data: string): void };
  const timers = node?.getBuiltinModule?.("node:timers/promises") as { setTimeout(ms: number): Promise<unknown> };
  await create({ collection: "note", data: { title }, select: { id: true } });
  if (gate !== "") fs.writeFileSync(${JSON.stringify(dir)} + "/" + gate + ".entered", "");
  for (let waited = 0; gate !== "" && !fs.existsSync(${JSON.stringify(dir)} + "/" + gate) && waited < 4_500; waited += 20) {
    await timers.setTimeout(20);
  }
  return title;
}
`;
/**
 * A server read the test releases: `holdGate(name)` answers once `<gates>/<name>` exists (the
 * permissive server tier has Node's `fs`), or after 4.5 s with `late`, inside the 5 s server
 * invocation deadline (KST_SERVER_DEADLINE_EXCEEDED). A non-empty gate file is appended to the answer (`<name> fail`).
 */
const gates = (dir: string) => `import { GET } from "@solidjs/web/server-functions";
export const holdGate = GET(async (name: string): Promise<string> => {
  "use server";
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { existsSync(path: string): boolean; readFileSync(path: string, encoding: "utf8"): string };
  const timers = node?.getBuiltinModule?.("node:timers/promises") as { setTimeout(ms: number): Promise<unknown> };
  const path = ${JSON.stringify(dir)} + "/" + name;
  let released = fs.existsSync(path);
  for (let waited = 0; !released && waited < 4_500; waited += 20) {
    await timers.setTimeout(20);
    released = fs.existsSync(path);
  }
  const content = released ? fs.readFileSync(path, "utf8") : "";
  return name + (!released ? " late" : content === "" ? " ready" : " " + content);
});
`;
/**
 * A Router action island in its own module: an island module's scope may hold only bindings the
 * browser reads (KST_ISLAND_MODULE_SCOPE_UNSUPPORTED \`unused-scope-binding\`). \`id\` names its button and
 * status; \`gate\` holds its commit.
 */
const ADDER = `import { action, useAction } from "@solidjs/router";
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
`;
/**
 * A server-only leaf in its own module. Its text is a server query's answer: the promotion step
 * edits that query's body (`SETTINGS_LABEL`), a server body edit that changes the read's query
 * version, to publish a certified server-only successor. The project stylesheet imports Tailwind,
 * so a text edit keeps the stylesheet (without one, every source byte change moves the compiled
 * stylesheet's path and the successor reloads).
 */
const SETTINGS = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { settingsLabel } from "./settings-label";

const label = query(settingsLabel, "settings-label");

export function Settings() {
  const text = createMemo(() => label());
  return <article id="settings-leaf"><p id="settings-text">{text()}</p></article>;
}
`;
const SETTINGS_LABEL = (label: string) => `import { GET } from "@solidjs/web/server-functions";
export const settingsLabel = GET(async (): Promise<string> => {
  "use server";
  return ${JSON.stringify(label)};
});
`;
/**
 * The tally island's server functions: a query the island reads (`label` names its body) and an
 * action it calls (`bumped` names its body). Each answer carries a bump count kept in
 * `<gates>/tally`, so a query answer after an action shows that the query ran again.
 */
const TALLY_OPS = (
  dir: string,
  label: string,
  bumped: string,
) => `import { GET } from "@solidjs/web/server-functions";
export const tallyLabel = GET(async (): Promise<string> => {
  "use server";
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { existsSync(path: string): boolean; readFileSync(path: string, encoding: "utf8"): string };
  const path = ${JSON.stringify(dir)} + "/tally";
  return ${JSON.stringify(label)} + " " + (fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "0");
});
export async function bumpTally(): Promise<string> {
  "use server";
  const node = (globalThis as { process?: { getBuiltinModule?(id: string): unknown } }).process;
  const fs = node?.getBuiltinModule?.("node:fs") as { existsSync(path: string): boolean; readFileSync(path: string, encoding: "utf8"): string; writeFileSync(path: string, data: string): void };
  const path = ${JSON.stringify(dir)} + "/tally";
  const next = String(Number(fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "0") + 1);
  fs.writeFileSync(path, next);
  return ${JSON.stringify(bumped)} + " " + next;
}
`;
/**
 * An island that binds a server query (an active-key read of its leaf) and a Router action, with
 * a typed draft as its own client state (KST_UI_PLAN_INVALID as for \`ADDER\`).
 */
const TALLY = `import { action, query, useAction } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { bumpTally, tallyLabel } from "./tally-ops";

const label = query(tallyLabel, "tally-label");
const bump = action(bumpTally, "bump-tally");

export function Tally() {
  const text = createMemo(() => label());
  const run = useAction(bump);
  const [draft, setDraft] = createSignal("");
  const [status, setStatus] = createSignal("idle");
  return (
    <span>
      <input id="tally-draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <output id="tally-echo">{draft()}</output>
      <output id="tally-text">{text()}</output>
      <button id="tally-bump" onClick={async () => {
        setStatus("sending");
        try { setStatus("saved " + await run()); }
        catch (error) { setStatus(error instanceof Error ? error.message : "failed"); }
      }}>bump</button>
      <output id="tally-status">{status()}</output>
    </span>
  );
}
`;
/** The combined trace's lifetime probe island, in its own module (KST_UI_PLAN_INVALID as for \`ADDER\`). */
const PROBE = `import { createSignal, onCleanup } from "solid-js";

/** A client island whose owner lifetime the trace records in \`__s5Life\`: \`mount:<name>\`, \`cleanup:<name>\`. */
export function LevelProbe(props: { name: string }) {
  const [clicks, setClicks] = createSignal(0);
  const probe = globalThis as { __s5Life?: string[]; document?: unknown };
  if (probe.document !== undefined) probe.__s5Life = [...(probe.__s5Life || []), "mount:" + props.name];
  onCleanup(() => {
    if (probe.document !== undefined) probe.__s5Life = [...(probe.__s5Life || []), "cleanup:" + props.name];
  });
  return <button id={props.name + "-probe"} onClick={() => setClicks(clicks() + 1)}>{clicks()}</button>;
}
`;
const APP = `import "./App.css";
import { createRouter, query, type RouteSectionProps } from "@solidjs/router";
import { Errored, Loading, createMemo, createSignal, onCleanup } from "solid-js";
import { listNoteTitles } from "./notes";
import { holdGate } from "./gates";
import { Adder } from "./adder";
import { Settings } from "./settings";
import { LevelProbe } from "./probe";
import { Tally } from "./tally";

const notes = query(listNoteTitles, "notes");
const gate = query(holdGate, "gate");

export function Shell(props: RouteSectionProps) {
  return (
    <div id="shell">
      <nav>
        <a id="to-tasks" href="/projects/7/tasks">tasks</a>
        <a id="to-settings" href="/projects/7/settings">settings</a>
        <a id="to-slow" href="/projects/7/slow">slow</a>
        <a id="to-other" href="/projects/8/tasks">other project</a>
        <a id="to-broken" href="/projects/7/broken">broken</a>
        <a id="to-guarded" href="/guarded/ok">guarded</a>
        <a id="to-partial" href="/projects/7/partial">partial</a>
        <a id="to-held" href="/projects/7/held">held</a>
        <a id="to-tally" href="/projects/7/tally">tally</a>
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
      <Adder id="layout-hold" title="epsilon" gate="hold" />
      <div id="leaf">{props.children}</div>
    </section>
  );
}

export function TasksProbe() {
  const [clicks, setClicks] = createSignal(0);
  onCleanup(() => {
    const probe = globalThis as { __s5Disposed?: string[]; document?: unknown };
    if (probe.document !== undefined) probe.__s5Disposed = [...(probe.__s5Disposed || []), "tasks-probe"];
  });
  return <button id="tasks-probe" onClick={() => setClicks(clicks() + 1)}>{clicks()}</button>;
}

export function Tasks() {
  const titles = createMemo(() => notes());
  return (
    <article id="tasks-leaf">
      <p id="notes">{titles()}</p>
      <TasksProbe />
      <Adder id="leaf-add" title="delta" gate="add" />
    </article>
  );
}

export function TallyLeaf() {
  return <article id="tally-leaf"><Tally /></article>;
}

export function Broken(props: RouteSectionProps) {
  if (props.params.id !== "never") throw new Error("authored broken");
  return <article id="broken-leaf">unreachable</article>;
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

/**
 * Combined-trace leaves: a head and an island paint first; the section waits on the gate of the same name.
 * A gate file reading \`fail\` makes the section's authored render throw after that first paint.
 */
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

export function GuardedHeld() {
  const held = createMemo(() => gate("guarded-held"));
  return (
    <article id="guarded-held">
      <p id="guarded-held-head">guarded held head</p>
      <Loading fallback={<i id="guarded-held-wait">waiting</i>}>
        <p id="guarded-held-body">{failOn(held(), "guarded-held")}</p>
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
      <a id="to-guarded-held" href="/guarded/held">held</a>
      <button id="guard-inc" onClick={() => setCount(count() + 1)}>inc</button>
      <em id="guard-count">{count()}</em>
      <Errored fallback={(error) => <p id="guard-errored">{String((error() as Error | undefined)?.message)}</p>}>
        <div id="guard-leaf">{props.children}</div>
      </Errored>
    </section>
  );
}

export function GuardProbe() {
  const [clicks, setClicks] = createSignal(0);
  return <button id="guard-probe" onClick={() => setClicks(clicks() + 1)}>{clicks()}</button>;
}

export function GuardedOk() {
  return <article id="guarded-ok"><p>guarded ok</p><GuardProbe /></article>;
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
    { path: "/broken", component: Broken },
    { path: "/partial", component: Partial },
    { path: "/held", component: Held },
    { path: "/tally", component: TallyLeaf },
  ] },
  { path: "/guarded", component: Guarded, children: [
    { path: "/ok", component: GuardedOk },
    { path: "/fail", component: GuardedFail },
    { path: "/held", component: GuardedHeld },
  ] },
] }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

async function fixture() {
  root = await mkdtemp(join(tmpdir(), "karst-s5-navigation-"));
  const gateDir = join(root, "gates");
  await mkdir(gateDir);
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      delivery: { ssr: true },
      // These journeys prove streamed native SSR and island hydration.
      execution: { defaultExecutor: "esm" },
      // The project's sources are the src/ folder (KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT otherwise).
      authoring: { nativeFilesystem: true },
    }),
  );
  await writeFile(join(root, "src/app.tsx"), APP);
  await writeFile(join(root, "src/adder.tsx"), ADDER);
  await writeFile(join(root, "src/probe.tsx"), PROBE);
  await writeFile(join(root, "src/settings.tsx"), SETTINGS);
  await writeFile(join(root, "src/settings-label.ts"), SETTINGS_LABEL("settings"));
  await writeFile(join(root, "src/tally.tsx"), TALLY);
  await writeFile(join(root, "src/tally-ops.ts"), TALLY_OPS(gateDir, "label a", "bumped a"));
  await writeFile(join(root, "src/App.css"), '@import "tailwindcss";\n');
  await writeFile(join(root, "src/gates.ts"), gates(gateDir));
  await writeFile(join(root, "src/schema.ts"), SCHEMA);
  await writeFile(join(root, "src/notes.ts"), NOTES(gateDir));
  await installTestReleasePackages(root);
  const installed = await installTestDependencies(root);
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const dependencies = {
    projectDependencies: installed,
    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs: 120_000,
  };
  return { project, dependencies, gates: gateDir, browserPort: await reserveLoopbackPort() };
}

interface TraceEvent {
  readonly t: number;
  readonly kind: "request" | "response" | "finished" | "failed" | "mark";
  readonly seq?: number;
  readonly path?: string;
  readonly type?: string;
  readonly body?: string | null;
  readonly id?: string;
  readonly present?: boolean;
  detail?: string;
}

/** The fixture's project service, restarted once after the seed rows alpha and beta were written. */
async function startSeeded() {
  // Each trace needs fresh seeded rows, gates and history; Chrome is shared across traces.
  const selected = await fixture();
  // First start admits the collection; the rows are then written while the service is stopped.
  service = await startNodeProjectService(
    selected.project,
    { browserPort: selected.browserPort },
    selected.dependencies,
  );
  expect(await service.status()).toMatchObject({
    promotion: { kind: "served", availability: "active" },
  });
  await service.close();
  service = undefined;
  const database = new PGlite(join(selected.project.karstDirectory, "runtime", "pglite"));
  try {
    await database.query("insert into public.note (id, title) values ($1, $2), ($3, $4)", [
      "81818181-8181-4181-8181-818181818181",
      "alpha",
      "82828282-8282-4282-8282-828282828282",
      "beta",
    ]);
  } finally {
    await database.close();
  }
  service = await startNodeProjectService(
    selected.project,
    { browserPort: selected.browserPort },
    selected.dependencies,
  );
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  context = await browser.newContext();
  return { selected, base: service.browserUrl, page: await context.newPage() };
}

/** One node-side event log of the page's requests and tracked DOM changes, and the waits over it. */
async function observe(page: PwPage) {
  // One node-side clock orders requests, their completion and DOM changes the page reports.
  const t0 = Date.now();
  const events: TraceEvent[] = [];
  const errors: string[] = [];
  const consoleLines: string[] = [];
  const sequence = new WeakMap<PwRequest, number>();
  let nextSeq = 0;
  const pathOf = (request: PwRequest) => new URL(request.url()).pathname;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  const kept = new Map<string, PwRequest>();
  page.on("request", (request) => {
    sequence.set(request, ++nextSeq);
    if (!kept.has(pathOf(request))) kept.set(pathOf(request), request);
    events.push({
      t: Date.now() - t0,
      kind: "request",
      seq: nextSeq,
      path: pathOf(request),
      type: request.resourceType(),
      body: request.postData(),
    });
  });
  page.on("response", (response) => {
    const request = response.request();
    events.push({
      t: Date.now() - t0,
      kind: "response",
      seq: sequence.get(request),
      path: pathOf(request),
      detail: `${response.status()} ${response.headers()["x-karst-ui-delivery-id"] ?? ""}`,
    });
  });
  page.on("requestfinished", (request) => {
    const event: TraceEvent = {
      t: Date.now() - t0,
      kind: "finished",
      seq: sequence.get(request),
      path: pathOf(request),
    };
    events.push(event);
    if (event.path!.startsWith("/__karst/ui/") && event.path !== "/__karst/ui/frames") {
      // A document navigation (exact recovery) discards bodies the page has not read yet.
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
      path: pathOf(request),
      detail: request.failure()?.errorText ?? "",
    }),
  );
  await page.exposeFunction("s5Mark", (id: string, present: boolean, text: string) => {
    events.push({ t: Date.now() - t0, kind: "mark", id, present, detail: text });
  });
  await page.addInitScript(() => {
    // Every document's pageshow, and how it was reached, across documents of this tab.
    addEventListener("pageshow", (event) => {
      const entry = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const log = JSON.parse(sessionStorage.getItem("s5-pageshow") ?? "[]") as unknown[];
      log.push({ persisted: event.persisted, type: entry?.type ?? null, path: location.pathname });
      sessionStorage.setItem("s5-pageshow", JSON.stringify(log));
    });
    const ids = [
      "tasks-leaf",
      "settings-leaf",
      "slow-leaf",
      "slow-head",
      "slow-wait",
      "slow-body",
      "notes",
      "settings-text",
      "partial-head",
      "partial-wait",
      "partial-body",
      "held-head",
      "held-wait",
      "held-body",
      "guarded-held-body",
      "guard-errored",
    ];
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
  });
  const dump = async (): Promise<string> => {
    const dom = await page
      .evaluate(
        () =>
          document.querySelector("[data-project-application]")?.outerHTML ??
          document.body.outerHTML,
      )
      .catch((error: unknown) => String(error));
    return `${dom.replace(/<script>[\s\S]*?<\/script>/gu, "<script/>")}\nEVENTS\n${events
      .map(
        (event) =>
          `${event.t} ${event.kind} #${event.seq ?? ""} ${event.path ?? event.id ?? ""} ${event.present ?? ""} ${event.body ?? ""} ${event.detail ?? ""}`,
      )
      .join("\n")}\nERRORS ${errors.join("; ")}\nCONSOLE ${consoleLines.join("\n")}`;
  };
  const waitUntil = async <A>(
    label: string,
    fn: (arg: A) => boolean,
    arg: A,
    timeout = 30_000,
  ): Promise<number> => {
    try {
      await page.waitForFunction(fn, arg, { timeout });
    } catch (error) {
      const text = await dump();
      trace(`FAILED ${label}`, text);
      throw new Error(`${label} did not happen\n${text.slice(-8000)}`, { cause: error });
    }
    return Date.now() - t0;
  };
  const present = (id: string) =>
    waitUntil(`#${id}`, (selector) => document.getElementById(selector) !== null, id);
  const requestsOf = (path: string, from: number) =>
    events.filter((event) => event.kind === "request" && event.path === path && event.t >= from);
  const outcome = (event: TraceEvent) =>
    events.find(
      (other) => other.seq === event.seq && (other.kind === "finished" || other.kind === "failed"),
    );
  const documents = () =>
    events.filter((event) => event.kind === "request" && event.type === "document").length;
  const settled = async (
    label: string,
    request: () => TraceEvent | undefined,
  ): Promise<TraceEvent> => {
    await expect
      .poll(
        () => {
          const found = request();
          return found === undefined ? undefined : outcome(found)?.detail;
        },
        { timeout: 30_000, interval: 50 },
      )
      .toBeDefined()
      .catch(async (error: unknown) => {
        throw new Error(`${label}\n${(await dump()).slice(-8000)}`, { cause: error });
      });
    return outcome(request()!)!;
  };
  const eventually = async (
    label: string,
    condition: () => boolean | Promise<boolean>,
  ): Promise<void> => {
    await expect
      .poll(condition, { timeout: 30_000, interval: 50 })
      .toBe(true)
      .catch(async (error: unknown) => {
        const text = await dump();
        trace(`FAILED ${label}`, text);
        throw new Error(`${label}\n${text.slice(-8000)}`, { cause: error });
      });
  };
  const receiptAfter = (from: number) =>
    settled("route receipt", () => requestsOf("/__karst/ui/route-receipt", from)[0]);
  /** A refresh settles once: no navigation intent or level request follows its receipt for a while. */
  const quietAfter = async (receipt: TraceEvent): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(
      [
        ...requestsOf("/__karst/ui/navigate", receipt.t),
        ...requestsOf("/__karst/ui/frames", receipt.t),
      ].map((event) => `${event.t} ${event.path} ${event.body}`),
    ).toEqual([]);
  };
  return {
    t0,
    events,
    errors,
    consoleLines,
    kept,
    dump,
    waitUntil,
    present,
    requestsOf,
    outcome,
    documents,
    eventually,
    receiptAfter,
    quietAfter,
  };
}

it("streams nested route levels over the real service: SSR adoption, sibling retention, progressive paint, supersession, a database leaf and route-dependent actions", async () => {
  const { selected, base, page } = await startSeeded();
  const {
    t0,
    events,
    errors,
    consoleLines,
    kept,
    dump,
    waitUntil,
    present,
    requestsOf,
    outcome,
    documents,
    eventually,
    receiptAfter,
    quietAfter,
  } = await observe(page);
  type Event = TraceEvent;

  // ---------------------------------------------------------------- bootstrap: levelled SSR and adoption
  await page.goto(new URL("/projects/7/tasks", base).href);
  await waitUntil(
    "island hydration",
    () => {
      document.querySelector<HTMLButtonElement>("#inc")?.click();
      return (document.querySelector("#count")?.textContent ?? "0") !== "0";
    },
    undefined,
  );
  const html = await (await kept.get("/projects/7/tasks")!.response())!.text();
  const revision = JSON.parse(
    await (await kept.get("/assets/client-revision.json")!.response())!.text(),
  ) as {
    uiPlanDataDigest: `b3:${string}`;
  };
  const planResponse = await fetch(new URL(clientDataUrl(revision.uiPlanDataDigest), base));
  expect(planResponse.status).toBe(200);
  const index = admitUiArtifactPieceV1({
    id: revision.uiPlanDataDigest,
    bytes: new Uint8Array(await planResponse.arrayBuffer()),
  });
  const parts = new Map(
    await Promise.all(
      uiPlanPartIdsV1(index).map(async (id) => {
        const response = await fetch(new URL(clientDataUrl(id), base));
        expect(response.status).toBe(200);
        return [id, { id, bytes: new Uint8Array(await response.arrayBuffer()) }] as const;
      }),
    ),
  );
  const uiPlan = decodeUiPlanPartsV1(index, (id) => parts.get(id));
  const routeOf = (name: string): string => {
    const module = name === "Settings" ? "src/settings.tsx" : "src/app.tsx";
    const site = uiPlan.sites.find((row) => row.server?.declarationSlot === `${module}#${name}`)!;
    expect(site.placement, name).toBe("server");
    return uiPlan.routes!.find(
      (route) => JSON.stringify(route.component) === JSON.stringify(site.site),
    )!.routeId;
  };
  const levelIds = ["Shell", "Project", "Tasks", "Settings", "Slow", "Broken"].map(
    (name) => [name, routeOf(name)] as const,
  );
  const route = Object.fromEntries(levelIds) as Record<string, string>;
  const boundaries = [
    ...html.matchAll(/<solid-frame data-fid="([^"]+)" style="display:contents">/gu),
  ].map((match) => match[1]);
  // The levelled document: one boundary per server level of the chain, nested root to leaf inside
  // each parent's children slot, and no island root Frame.
  expect(html).not.toContain('data-fid="tr-ui-root"');
  expect(boundaries).toHaveLength(3);
  expect(boundaries.every((fid) => fid!.startsWith("trr1_"))).toBe(true);
  const nesting = [
    html.indexOf(`data-fid="${boundaries[0]}"`),
    html.indexOf("<!--slot:children:start-->"),
    html.indexOf(`data-fid="${boundaries[1]}"`),
    html.indexOf("<!--slot:children:start-->", html.indexOf(`data-fid="${boundaries[1]}"`)),
    html.indexOf(`data-fid="${boundaries[2]}"`),
  ];
  expect([...nesting].sort((a, b) => a - b)).toEqual(nesting);
  // Runtime tracking (on by default) adds the evidence attribute to authored elements.
  expect(html).toMatch(
    /<p (?:id="notes" data-tro="[^"]+"|data-tro="[^"]+" id="notes")><!--!\$-->alpha,beta<\/p>/u,
  );
  // Adoption: the island is interactive, and no level was fetched again.
  await page.click("#tasks-probe");
  await waitUntil(
    "leaf island",
    () => document.querySelector("#tasks-probe")?.textContent === "1",
    undefined,
  );
  expect(requestsOf("/__karst/ui/frames", 0)).toEqual([]);
  expect(requestsOf("/__karst/ui/navigate", 0)).toEqual([]);
  expect(documents()).toBe(1);
  trace("bootstrap", { boundaries, route });
  // Runtime tracking: the server-only levels and both islands resolve to their own source
  // through their uses; each island is one client instance; no evidence attribute remains. The
  // package Router places each level (no authored use above it), so their paths end there.
  const adopted = await page.evaluate(observedNodes, {
    selectors: ["#project-title", "#notes", "#tasks-probe", "#draft"],
  });
  expect({ tracking: adopted.tracking, attributes: adopted.attributes }).toEqual({
    tracking: true,
    attributes: 0,
  });
  expect(adopted.nodes["#project-title"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic Project\//u),
    uses: [],
    end: "use-unavailable",
  });
  expect(adopted.nodes["#notes"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic Tasks\//u),
    uses: [],
    end: "use-unavailable",
  });
  expect(adopted.nodes["#tasks-probe"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic TasksProbe\//u),
    uses: [expect.stringMatching(/^Tasks\//u)],
    end: "use-unavailable",
    instance: true,
  });
  expect(adopted.nodes["#draft"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic Editor\//u),
    uses: [expect.stringMatching(/^Project\//u)],
    end: "use-unavailable",
    instance: true,
  });
  expect(
    adopted.instances.filter((name) => name === "TasksProbe" || name === "Editor").sort(),
  ).toEqual(["Editor", "TasksProbe"]);

  // ---------------------------------------------------------------- sibling navigation keeps the layout island
  await page.evaluate(() => {
    const draft = document.querySelector<HTMLInputElement>("#draft")!;
    (draft as unknown as { __s5: string }).__s5 = "draft-1";
  });
  await page.focus("#draft");
  await page.keyboard.type("hello");
  const count = await page.evaluate(() => document.querySelector("#count")!.textContent);
  const siblingAt = Date.now() - t0;
  // `click()` in the page keeps focus in the input; Router intercepts the anchor natively.
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-settings")!.click());
  await present("settings-leaf");
  await waitUntil(
    "tasks leaf departed",
    () => document.getElementById("tasks-leaf") === null,
    undefined,
  );
  const siblingReceipt = await receiptAfter(siblingAt);
  const sibling = await page.evaluate(() => ({
    same:
      (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 === "draft-1",
    value: document.querySelector<HTMLInputElement>("#draft")!.value,
    echo: document.querySelector("#draft-echo")!.textContent,
    focused: document.activeElement?.id,
    count: document.querySelector("#count")!.textContent,
    disposed: (globalThis as { __s5Disposed?: string[] }).__s5Disposed ?? [],
    path: location.pathname,
  }));
  const siblingFrames = requestsOf("/__karst/ui/frames", siblingAt);
  trace("sibling", {
    sibling,
    frames: siblingFrames.map((event) => event.body),
    receipt: siblingReceipt.detail,
  });
  expect(sibling).toEqual({
    same: true,
    value: "hello",
    echo: "hello",
    focused: "draft",
    count,
    disposed: ["tasks-probe"],
    path: "/projects/7/settings",
  });
  expect(documents()).toBe(1);
  // Only the changed leaf level streamed; the retained layouts were never requested.
  expect(siblingFrames.map((event) => JSON.parse(event.body!) as unknown)).toEqual([
    { revision: 1, kind: "navigation", epoch: 1, routeId: route.Settings },
  ]);
  expect(JSON.parse(siblingReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    epoch: 1,
    route: { url: { pathname: "/projects/7/settings", search: "" } },
  });

  // ---------------------------------------------------------------- progressive paint before terminal proof
  const slowAt = Date.now() - t0;
  await page.click("#to-slow");
  const headAt = await present("slow-head");
  await present("slow-wait");
  const slowFrames = requestsOf("/__karst/ui/frames", slowAt);
  expect(slowFrames).toHaveLength(1);
  // While the section is held, the painted head already resolves to its source (no stream barrier).
  const painted = await page.evaluate(observedNodes, { selectors: ["#slow-head", "#slow-wait"] });
  expect(painted.nodes["#slow-head"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic Slow\//u),
  });
  expect(painted.nodes["#slow-wait"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic Slow\//u),
  });
  expect(painted.attributes).toBe(0);
  // The level's response is still open and no receipt was sent: the head painted before terminal proof.
  expect(outcome(slowFrames[0]!)).toBeUndefined();
  expect(requestsOf("/__karst/ui/route-receipt", slowAt)).toEqual([]);
  await writeFile(join(selected.gates, "slow"), "");
  const bodyAt = await waitUntil(
    "held section",
    () => document.getElementById("slow-body")?.textContent === "slow ready",
    undefined,
  );
  const slowReceipt = await receiptAfter(slowAt);
  const slowDelivery = events
    .find((event) => event.kind === "response" && event.seq === slowFrames[0]!.seq)!
    .detail!.split(" ")[1];
  const slowSettlement = requestsOf("/__karst/ui/settle", slowAt).find(
    (event) => (JSON.parse(event.body!) as { deliveryId: string }).deliveryId === slowDelivery,
  )!;
  // The decoder cancels its reader after consuming the terminal proof. Chrome may report
  // ERR_ABORTED for that transport close; the exact delivery's settlement proves completion.
  expect(JSON.parse(slowSettlement.body!)).toMatchObject({
    deliveryId: slowDelivery,
    outcome: "complete",
  });
  trace("progressive", {
    headAt,
    bodyAt,
    settled: slowSettlement.t,
    receipt: slowReceipt.t,
    detail: slowReceipt.detail,
  });
  expect(headAt).toBeLessThan(slowSettlement.t);
  expect(JSON.parse(requestsOf("/__karst/ui/route-receipt", slowAt)[0]!.body!)).toMatchObject({
    deliveries: [slowDelivery],
  });
  expect(JSON.parse(slowReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    epoch: 2,
    route: { url: { pathname: "/projects/7/slow" } },
  });

  // ---------------------------------------------------------------- the database leaf renders current data
  const tasksAt = Date.now() - t0;
  await page.click("#to-tasks");
  await waitUntil(
    "notes",
    () => document.getElementById("notes")?.textContent === "alpha,beta",
    undefined,
  );
  const tasksReceipt = await receiptAfter(tasksAt);
  expect(JSON.parse(tasksReceipt.detail!)).toMatchObject({ kind: "route-confirmed", epoch: 3 });

  // ---------------------------------------------------------------- A -> B (held after first paint) -> C
  await rm(join(selected.gates, "slow"));
  const bAt = Date.now() - t0;
  await page.click("#to-slow");
  await present("slow-head");
  await present("slow-wait");
  const cAt = Date.now() - t0;
  await page.click("#to-settings");
  const cPainted = await present("settings-leaf");
  const cReceipt = await receiptAfter(cAt);
  const bFrames = requestsOf("/__karst/ui/frames", bAt).filter((event) => event.t < cAt);
  trace("supersession", {
    cPainted,
    cReceipt: cReceipt.detail,
    bFrames: bFrames.map((event) => [event.body, outcome(event)]),
  });
  expect(JSON.parse(cReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    epoch: 5,
    route: { url: { pathname: "/projects/7/settings" } },
  });
  // Nothing of superseded B stays selectable; C's level resolves to its source.
  const superseded = await page.evaluate(observedNodes, {
    selectors: ["#settings-text", "#slow-head"],
  });
  expect(superseded.nodes["#settings-text"]).toMatchObject({
    kind: "exact",
    at: expect.stringMatching(/^intrinsic Settings\//u),
  });
  expect(superseded.nodes["#slow-head"]).toEqual({ kind: "missing" });
  expect(bFrames).toHaveLength(1);
  // B was retired without waiting: its fetch was aborted and its settle reports `superseded`.
  expect(outcome(bFrames[0]!)?.kind).toBe("failed");
  const bDelivery = events
    .find((event) => event.kind === "response" && event.seq === bFrames[0]!.seq)!
    .detail!.split(" ")[1];
  const bSettle = requestsOf("/__karst/ui/settle", bAt).find((event) =>
    event.body?.includes(bDelivery!),
  );
  expect(JSON.parse(bSettle!.body!)).toMatchObject({
    outcome: "superseded",
    deliveryId: bDelivery,
  });
  // A database-backed level right after, while B's held read is still pending in the host.
  const dAt = Date.now() - t0;
  await page.click("#to-tasks");
  const dPainted = await waitUntil(
    "notes after supersession",
    () => document.getElementById("notes")?.textContent === "alpha,beta",
    undefined,
  );
  const dReceipt = await receiptAfter(dAt);
  trace("database after retired hold", {
    dAt,
    dPainted,
    receipt: dReceipt.t,
    detail: dReceipt.detail,
  });
  // A retired level's late output painting nothing is the combined trace's "late B" step.

  // ---------------------------------------------------------------- a layout param change streams two levels
  const otherAt = Date.now() - t0;
  await page.click("#to-other");
  await waitUntil(
    "project 8",
    () =>
      document.getElementById("project-title")?.textContent === "project 8" &&
      document.getElementById("notes")?.textContent === "alpha,beta",
    undefined,
  );
  const otherReceipt = await receiptAfter(otherAt);
  const otherFrames = requestsOf("/__karst/ui/frames", otherAt);
  const other = await page.evaluate(() => ({
    draft: document.querySelector<HTMLInputElement>("#draft")!.value,
    same:
      (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 === "draft-1",
    path: location.pathname,
  }));
  trace("layout param", {
    other,
    frames: otherFrames.map((event) => [
      event.t,
      JSON.parse(event.body!).routeId,
      outcome(event)?.t,
    ]),
    receipt: otherReceipt.detail,
  });
  // Both changed levels were requested at acceptance, before either finished.
  expect(
    otherFrames.map((event) => (JSON.parse(event.body!) as { routeId: string }).routeId).sort(),
  ).toEqual([route.Project, route.Tasks].sort());
  expect(Math.max(...otherFrames.map((event) => event.t))).toBeLessThan(
    Math.min(...otherFrames.map((event) => outcome(event)!.t)),
  );
  expect(JSON.parse(otherReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    epoch: 7,
    route: { url: { pathname: "/projects/8/tasks" } },
  });
  expect(other.path).toBe("/projects/8/tasks");
  expect(documents()).toBe(1);

  // ---------------------------------------------------------------- An action from the shared layout during slow navigation
  // Away from the bootstrap leaf, so the action's view names the live route, not the issued one.
  const settingsAt = Date.now() - t0;
  await page.click("#to-settings");
  await present("settings-leaf");
  await receiptAfter(settingsAt);
  await rm(join(selected.gates, "slow"), { force: true });
  const slow2At = Date.now() - t0;
  await page.click("#to-slow");
  await present("slow-wait");
  const actionAt = Date.now() - t0;
  await page.click("#layout-add");
  const savedAt = await waitUntil(
    "layout action",
    () => document.getElementById("layout-add-status")?.textContent === "saved gamma",
    undefined,
  );
  const layoutAction = events.filter(
    (event) =>
      event.kind === "request" &&
      event.path?.startsWith("/_server/") === true &&
      event.t >= actionAt,
  );
  // The durable action reached its outcome while B's held section was still pending; nothing was
  // refreshed or retried under the pending navigation. Router already presents B (its Loading
  // fallback settled the transition), so the action's view is B's live leaf, not the bootstrap one.
  const duringSlow = await page.evaluate(() => ({
    wait: document.getElementById("slow-wait") !== null,
    path: location.pathname,
  }));
  const framesWhilePending = requestsOf("/__karst/ui/frames", actionAt);
  await writeFile(join(selected.gates, "slow"), "");
  await waitUntil(
    "slow body after action",
    () => document.getElementById("slow-body")?.textContent === "slow ready",
    undefined,
  );
  const slow2Receipt = await receiptAfter(slow2At);
  // The commit moved the data under B's held read: the host ended that level as superseded and the
  // browser re-issued it in B's own attempt, at the new head (never an action replay). Once B is
  // current, one coalesced refresh re-issues the kept levels whose content predates the commit.
  await eventually(
    "coalesced refresh",
    () => requestsOf("/__karst/ui/navigate", slow2Receipt.t).length === 1,
  );
  const refreshIntent = requestsOf("/__karst/ui/navigate", slow2Receipt.t)[0]!;
  const refreshReceipt = await receiptAfter(refreshIntent.t);
  const refreshFrames = requestsOf("/__karst/ui/frames", refreshIntent.t).filter(
    (event) => event.t < refreshReceipt.t,
  );
  trace("layout action during slow navigation", {
    savedAt,
    duringSlow,
    framesWhilePending: framesWhilePending.length,
    action: layoutAction.map((event) => event.path),
    refresh: refreshIntent.body,
    frames: refreshFrames.map((event) => event.body),
    receipt: refreshReceipt.detail,
  });
  expect(duringSlow).toEqual({ wait: true, path: "/projects/7/slow" });
  expect(framesWhilePending).toEqual([]);
  expect(layoutAction).toHaveLength(1);
  expect(errors).toEqual([]);
  expect(JSON.parse(refreshIntent.body!)).toMatchObject({
    kind: "navigation-intent",
    url: { pathname: "/projects/7/slow" },
  });
  const levelOf = (event: Event) => (JSON.parse(event.body!) as { routeId: string }).routeId;
  expect(
    refreshFrames
      .map(levelOf)
      .filter((id) => id !== route.Slow)
      .sort(),
  ).toEqual([route.Shell, route.Project].sort());
  // Every level of the current destination rendered again after the commit, B's slow level included.
  expect(
    requestsOf("/__karst/ui/frames", savedAt).filter((event) => levelOf(event) === route.Slow)
      .length,
  ).toBeGreaterThan(0);
  expect(JSON.parse(refreshReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/slow" } },
  });
  await quietAfter(refreshReceipt);
  const tasks2At = Date.now() - t0;
  await page.click("#to-tasks");
  await waitUntil(
    "committed layout note",
    () => document.getElementById("notes")?.textContent === "alpha,beta,gamma",
    undefined,
  );
  await receiptAfter(tasks2At);

  // ---------------------------------------------------------------- An action sent before its leaf departs
  await rm(join(selected.gates, "add"), { force: true });
  const leafActionAt = Date.now() - t0;
  await page.click("#leaf-add");
  // Solid holds the island's own writes inside the action's transition; the request is the witness.
  await eventually("leaf action sent", () =>
    events.some(
      (event) =>
        event.kind === "request" &&
        event.path?.startsWith("/_server/") === true &&
        event.t >= leafActionAt &&
        event.body?.includes("delta") === true,
    ),
  );
  const departAt = Date.now() - t0;
  await page.click("#to-settings");
  // The destination's level is requested before the action commits, so its snapshot predates it.
  await eventually(
    "settings level requested",
    () => requestsOf("/__karst/ui/frames", departAt).length > 0,
  );
  const commitAt = Date.now() - t0;
  await writeFile(join(selected.gates, "add"), "");
  const leafRequest = events.find(
    (event) =>
      event.kind === "request" &&
      event.path?.startsWith("/_server/") === true &&
      event.t >= leafActionAt &&
      event.body?.includes("delta") === true,
  )!;
  await eventually("leaf action outcome", () => outcome(leafRequest) !== undefined);
  const leafResponse = outcome(leafRequest)!;
  const departedAt = await present("settings-leaf");
  // The commit refreshes the current destination (settings), never the departed tasks route.
  await eventually(
    "refresh after the departed leaf's commit",
    () => requestsOf("/__karst/ui/navigate", departAt).length === 2,
  );
  const leafRefresh = requestsOf("/__karst/ui/navigate", departAt)[1]!;
  const leafRefreshReceipt = await receiptAfter(leafRefresh.t);
  const leafRefreshFrames = requestsOf("/__karst/ui/frames", leafRefresh.t).filter(
    (event) => event.t < leafRefreshReceipt.t,
  );
  const leafActions = events.filter(
    (event) =>
      event.kind === "request" &&
      event.path?.startsWith("/_server/") === true &&
      event.t >= leafActionAt &&
      event.body?.includes("delta") === true,
  );
  const settingsShown = events.find(
    (event) =>
      event.kind === "mark" &&
      event.id === "settings-leaf" &&
      event.present === true &&
      event.t >= departAt,
  )!;
  trace("leaf action before departure", {
    departAt,
    commitAt,
    actionSettled: leafResponse.t,
    presented: departedAt,
    shown: settingsShown.t,
    refresh: leafRefresh.body,
    frames: leafRefreshFrames.map((event) => event.body),
    actions: leafActions.length,
  });
  expect(JSON.parse(leafRefresh.body!)).toMatchObject({
    url: { pathname: "/projects/7/settings" },
  });
  expect(leafRefreshFrames.map(levelOf).sort()).toEqual(
    [route.Shell, route.Project, route.Settings].sort(),
  );
  expect(JSON.parse(leafRefreshReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/settings" } },
  });
  await quietAfter(leafRefreshReceipt);
  // One request, one commit: navigation never retried the action.
  expect(leafActions).toHaveLength(1);
  const tasks3At = Date.now() - t0;
  await page.click("#to-tasks");
  await waitUntil(
    "committed leaf note once",
    () => document.getElementById("notes")?.textContent === "alpha,beta,delta,gamma",
    undefined,
  );
  await receiptAfter(tasks3At);

  // ---------------------------------------------------------------- Navigation while a kept island's action is pending
  // PGlite profile: the action's handler waits on its gate inside its application write
  // transaction. Router accepts the navigation and the host answers its intent at once, but the
  // destination level's accepted-head snapshot queues behind that open transaction on PGlite's one
  // connection, so the level's first bytes (\`delivery-open\`, the frames response) follow the
  // commit. PostgreSQL reads the committed head at once (query-snapshot-producer.test.ts). Stable
  // either way: one action request, and exactly one refresh of the destination after it.
  await rm(join(selected.gates, "hold"), { force: true });
  await rm(join(selected.gates, "hold.entered"), { force: true });
  const holdAt = Date.now() - t0;
  await page.click("#layout-hold");
  await eventually("layout action sent", () =>
    events.some(
      (event) =>
        event.kind === "request" &&
        event.path?.startsWith("/_server/") === true &&
        event.t >= holdAt &&
        event.body?.includes("epsilon") === true,
    ),
  );
  await eventually(
    "layout action inside its write transaction",
    async () =>
      await readFile(join(selected.gates, "hold.entered")).then(
        () => true,
        () => false,
      ),
  );
  const holdNavAt = Date.now() - t0;
  await page.click("#to-settings");
  await eventually(
    "held-action navigation level requested",
    () => requestsOf("/__karst/ui/frames", holdNavAt).length > 0,
  );
  const heldLevel = requestsOf("/__karst/ui/frames", holdNavAt)[0]!;
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const heldIntent = requestsOf("/__karst/ui/navigate", holdNavAt)[0]!;
  const whileOpen = {
    intentAnswered: outcome(heldIntent)?.kind,
    levelOpened: events.some((event) => event.kind === "response" && event.seq === heldLevel.seq),
    shown: await page.evaluate(() => document.getElementById("settings-leaf") !== null),
  };
  const holdCommitAt = Date.now() - t0;
  await writeFile(join(selected.gates, "hold"), "");
  const holdSavedAt = await waitUntil(
    "held layout action",
    () => document.getElementById("layout-hold-status")?.textContent === "saved epsilon",
    undefined,
  );
  await present("settings-leaf");
  // The navigation's own intent, then one refresh of the current destination for the commit.
  await eventually(
    "refresh after the held action",
    () => requestsOf("/__karst/ui/navigate", holdNavAt).length === 2,
  );
  const holdRefresh = requestsOf("/__karst/ui/navigate", holdNavAt)[1]!;
  const holdRefreshReceipt = await receiptAfter(holdRefresh.t);
  const holdShown = events.find(
    (event) =>
      event.kind === "mark" &&
      event.id === "settings-leaf" &&
      event.present === true &&
      event.t >= holdNavAt,
  );
  const levelOpenedAt = events.find(
    (event) => event.kind === "response" && event.seq === heldLevel.seq,
  )?.t;
  trace("navigation while a kept island's action is pending", {
    holdAt,
    holdNavAt,
    whileOpen,
    holdCommitAt,
    holdSavedAt,
    levelOpenedAt,
    shown: holdShown?.t,
    refresh: holdRefresh.t,
    receipt: holdRefreshReceipt.detail,
  });
  // Admitted at once; the level's delivery-open waited for the commit; nothing presented before it.
  expect(whileOpen).toEqual({ intentAnswered: "finished", levelOpened: false, shown: false });
  expect(levelOpenedAt).toBeGreaterThanOrEqual(holdCommitAt);
  expect(holdShown!.t).toBeGreaterThanOrEqual(holdCommitAt);
  expect(JSON.parse(holdRefresh.body!)).toMatchObject({
    url: { pathname: "/projects/7/settings" },
  });
  expect(JSON.parse(holdRefreshReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/settings" } },
  });
  await quietAfter(holdRefreshReceipt);
  expect(
    events.filter(
      (event) =>
        event.kind === "request" &&
        event.path?.startsWith("/_server/") === true &&
        event.t >= holdAt &&
        event.body?.includes("epsilon") === true,
    ),
  ).toHaveLength(1);
  expect(documents()).toBe(1);

  // ---------------------------------------------------------------- Back/Forward while a level is partially painted
  // The previous entry is the settings destination of the action steps.
  await rm(join(selected.gates, "slow"));
  const partialAt = Date.now() - t0;
  await page.click("#to-slow");
  await present("slow-head");
  await present("slow-wait");
  const partialFrames = requestsOf("/__karst/ui/frames", partialAt);
  expect(partialFrames).toHaveLength(1);
  expect(outcome(partialFrames[0]!)).toBeUndefined();
  const backAt = Date.now() - t0;
  await page.evaluate(() => history.back());
  await waitUntil(
    "Back during partial paint",
    () =>
      location.pathname === "/projects/7/settings" &&
      document.getElementById("slow-leaf") === null &&
      document.getElementById("settings-leaf") !== null,
    undefined,
  );
  const backReceipt = await receiptAfter(backAt);
  // The partially painted level was retired at once (its response aborted), never awaited.
  expect(outcome(partialFrames[0]!)?.kind).toBe("failed");
  expect(JSON.parse(requestsOf("/__karst/ui/navigate", backAt)[0]!.body!)).toMatchObject({
    url: { pathname: "/projects/7/settings" },
  });
  expect(JSON.parse(backReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/settings" } },
  });
  const forwardAt = Date.now() - t0;
  await page.evaluate(() => history.forward());
  await present("slow-wait");
  await writeFile(join(selected.gates, "slow"), "");
  await waitUntil(
    "Forward re-streams the held level",
    () => document.getElementById("slow-body")?.textContent === "slow ready",
    undefined,
  );
  const forwardReceipt = await receiptAfter(forwardAt);
  trace("back/forward during partial paint", {
    back: backReceipt.detail,
    forward: forwardReceipt.detail,
  });
  expect(JSON.parse(forwardReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/slow" } },
  });
  expect(documents()).toBe(1);

  // ---------------------------------------------------------------- Back-forward cache restore
  // A persisted (bfcache) restore is fenced and reloaded by the document guard; a document Chrome
  // did not keep is loaded fresh. Either way no JS realm of the left document keeps running.
  await page.evaluate(() => {
    (globalThis as { __s5Left?: boolean }).__s5Left = true;
    sessionStorage.removeItem("s5-pageshow");
  });
  await page.goto(new URL("/projects/8/settings", base).href);
  await present("settings-leaf");
  const bfcacheAt = Date.now() - t0;
  await page.evaluate(() => history.back()).catch(() => undefined);
  const inspect = () =>
    page
      .evaluate(() => ({
        path: location.pathname,
        left: (globalThis as { __s5Left?: boolean }).__s5Left === true,
        hydrated:
          document.querySelector("#count") !== null &&
          (() => {
            document.querySelector<HTMLButtonElement>("#inc")!.click();
            return document.querySelector("#count")!.textContent !== "0";
          })(),
        log: JSON.parse(sessionStorage.getItem("s5-pageshow") ?? "[]") as Array<{
          persisted: boolean;
          type: string | null;
          path: string;
        }>,
      }))
      .catch(() => undefined);
  let restored: Awaited<ReturnType<typeof inspect>>;
  await eventually("restored document", async () => {
    restored = await inspect();
    return restored?.hydrated === true && restored.path === "/projects/7/slow" && !restored.left;
  });
  const shows = restored!.log.filter((row) => row.path === "/projects/7/slow");
  trace("bfcache", {
    shows,
    documents: events
      .filter(
        (event) => event.kind === "request" && event.type === "document" && event.t >= bfcacheAt,
      )
      .map((event) => event.path),
  });
  if (shows.some((row) => row.persisted)) {
    // Restored from the cache: the guard reloaded it, so the running document is a fresh load.
    expect(shows.at(-1)).toMatchObject({ persisted: false, type: "reload" });
  } else {
    expect(shows.at(-1)).toMatchObject({ persisted: false, type: "back_forward" });
  }
  await waitUntil(
    "restored slow body",
    () => document.getElementById("slow-body")?.textContent === "slow ready",
    undefined,
  );
  const restoredDocuments = documents();

  // ---------------------------------------------------------------- Server body edits behind an island's query and action
  // The tally island binds a "use server" query (an active-key read of its leaf, served by the
  // island's native query adapter) and a Router action. A body edit of either changes only
  // per-release identities (the query's version and source reference, the action's reference),
  // so the island bytes stay: the document promotes in place, the island keeps its typed draft,
  // and its next action and the query refreshed with it run against the successor's identities.
  /** The levelled promotion published after `from`: its receipt, then the installed release. */
  const promotionAfter = async (label: string, from: number) => {
    const intentOf = () =>
      requestsOf("/__karst/ui/navigate", from).find((event) => event.body?.includes('"promotion"'));
    await expect
      .poll(() => intentOf() !== undefined, { timeout: 180_000, interval: 100 })
      .toBe(true)
      .catch(async (error: unknown) => {
        throw new Error(`${label}: no promotion intent\n${(await dump()).slice(-8000)}`, {
          cause: error,
        });
      });
    const receipt = await receiptAfter(intentOf()!.t);
    const report = () =>
      requestsOf("/__karst/project/client-state", receipt.t).find((event) =>
        event.body?.includes('"kind":"installed"'),
      );
    await eventually(`${label}: installed report`, () => report() !== undefined);
    const release = (JSON.parse(report()!.body!) as { versionId: string }).versionId;
    await waitUntil(
      `${label}: installed`,
      (version) =>
        document
          .querySelector("div[data-project-application]")
          ?.getAttribute("data-project-version") === version,
      release,
    );
    return (JSON.parse(receipt.detail!) as { route: { releaseImageId: string } }).route
      .releaseImageId;
  };
  const tallyIsland = () =>
    page.evaluate(() => ({
      same:
        (document.querySelector("#tally-draft") as unknown as { __s5?: string } | null)?.__s5 ===
        "tally-1",
      draft: document.getElementById("tally-echo")?.textContent,
      text: document.getElementById("tally-text")?.textContent,
      status: document.getElementById("tally-status")?.textContent,
    }));
  /** One action from the island: the host accepts it, and its single-flight answer refreshes the query. */
  const bump = async (label: string, status: string, text: string) => {
    const at = Date.now() - t0;
    await page.click("#tally-bump");
    await waitUntil(
      label,
      ([wanted, read]) =>
        document.getElementById("tally-status")?.textContent === wanted &&
        document.getElementById("tally-text")?.textContent === read,
      [status, text] as const,
    );
    // A query read (the retained read's refresh after a commit) carries no body; the action posts
    // its arguments. Every server request since the click succeeded, and the action was sent once.
    const sent = events.filter(
      (event) =>
        event.kind === "request" && event.path?.startsWith("/_server/") === true && event.t >= at,
    );
    trace(
      label,
      sent.map((event) => [event.path, event.body, outcome(event)?.kind]),
    );
    expect(sent.filter((event) => event.body !== null)).toHaveLength(1);
    expect(sent.map((event) => outcome(event)?.kind)).toEqual(sent.map(() => "finished"));
  };
  const tallyAt = Date.now() - t0;
  await page.click("#to-tally");
  await waitUntil(
    "tally island",
    () => document.getElementById("tally-text")?.textContent === "label a 0",
    undefined,
  );
  const tallyImage = (
    JSON.parse((await receiptAfter(tallyAt)).detail!) as { route: { releaseImageId: string } }
  ).route.releaseImageId;
  await page.evaluate(() => {
    (document.querySelector("#tally-draft") as unknown as { __s5: string }).__s5 = "tally-1";
  });
  await page.focus("#tally-draft");
  await page.keyboard.type("kept");
  await waitUntil(
    "tally draft",
    () => document.getElementById("tally-echo")?.textContent === "kept",
    undefined,
  );
  // The query's body: the island's retained read is refreshed under the successor's identities.
  const queryEditAt = Date.now() - t0;
  await writeFile(
    join(selected.project.root, "src/tally-ops.ts"),
    TALLY_OPS(selected.gates, "label b", "bumped a"),
  );
  const queryEditImage = await promotionAfter("query body edit", queryEditAt);
  await waitUntil(
    "query body edit: refreshed read",
    () => document.getElementById("tally-text")?.textContent === "label b 0",
    undefined,
  );
  expect(queryEditImage).not.toBe(tallyImage);
  expect(await tallyIsland()).toEqual({
    same: true,
    draft: "kept",
    text: "label b 0",
    status: "idle",
  });
  expect(documents()).toBe(restoredDocuments);
  await bump("query body edit: action on B", "saved bumped a 1", "label b 1");
  // The action's body: its next call carries the successor's action reference.
  const actionEditAt = Date.now() - t0;
  await writeFile(
    join(selected.project.root, "src/tally-ops.ts"),
    TALLY_OPS(selected.gates, "label b", "bumped c"),
  );
  const actionEditImage = await promotionAfter("action body edit", actionEditAt);
  expect(actionEditImage).not.toBe(queryEditImage);
  expect(await tallyIsland()).toEqual({
    same: true,
    draft: "kept",
    text: "label b 1",
    status: "saved bumped a 1",
  });
  await bump("action body edit: action on B", "saved bumped c 2", "label b 2");
  expect(errors).toEqual([]);
  expect(documents()).toBe(restoredDocuments);

  // ---------------------------------------------------------------- A levelled promotion to a server-only successor
  // The successor edits a server query's body: its read's query version changes, the island image
  // does not, and the document promotes in place.
  const toSettingsAt = Date.now() - t0;
  await page.click("#to-settings");
  await present("settings-leaf");
  const imageA = (
    JSON.parse((await receiptAfter(toSettingsAt)).detail!) as { route: { releaseImageId: string } }
  ).route.releaseImageId;
  await page.evaluate(() => {
    (document.querySelector("#draft") as unknown as { __s5: string }).__s5 = "draft-2";
  });
  await page.focus("#draft");
  // A back_forward load may restore the form value typed earlier in this entry.
  const draftBefore = await page.evaluate(
    () => document.querySelector<HTMLInputElement>("#draft")!.value,
  );
  await page.keyboard.type("kept");
  const editAt = Date.now() - t0;
  await writeFile(
    join(selected.project.root, "src/settings-label.ts"),
    SETTINGS_LABEL("project settings"),
  );
  await waitUntil(
    "promoted settings level",
    () => document.getElementById("settings-text")?.textContent === "project settings",
    undefined,
    180_000,
  );
  const promotionIntent = requestsOf("/__karst/ui/navigate", editAt).find((event) =>
    event.body?.includes('"promotion"'),
  );
  if (promotionIntent === undefined) trace("FAILED promotion intent", await dump());
  expect(promotionIntent, "a promotion intent").toBeDefined();
  const promotionReceipt = await receiptAfter(promotionIntent!.t);
  const imageB = (JSON.parse(promotionReceipt.detail!) as { route: { releaseImageId: string } })
    .route.releaseImageId;
  // B's installed report after its route confirmation: the release the document now runs.
  const installedReport = () =>
    requestsOf("/__karst/project/client-state", promotionReceipt.t).find((event) =>
      event.body?.includes('"kind":"installed"'),
    );
  await eventually("B installed report", () => installedReport() !== undefined);
  const installed = JSON.parse(installedReport()!.body!) as { versionId: string; cursor: unknown };
  const releaseB = installed.versionId;
  await waitUntil(
    "B installed",
    (version) =>
      document
        .querySelector("div[data-project-application]")
        ?.getAttribute("data-project-version") === version,
    releaseB,
  );
  const promoted = await page.evaluate(() => ({
    same:
      (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 === "draft-2",
    value: document.querySelector<HTMLInputElement>("#draft")!.value,
    path: location.pathname,
  }));
  trace("levelled promotion", {
    intent: promotionIntent!.body,
    receipt: promotionReceipt.detail,
    frames: requestsOf("/__karst/ui/frames", promotionIntent!.t).map((event) => event.body),
  });
  expect(imageB).not.toBe(imageA);
  // B's release and cursor were committed together, at the promotion's cursor.
  expect(installed.cursor).toEqual(
    (JSON.parse(promotionIntent!.body!) as { promotion: unknown }).promotion,
  );
  expect(JSON.parse(promotionReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/settings" } },
  });
  expect(
    requestsOf("/__karst/ui/frames", promotionIntent!.t)
      .filter((event) => event.t < promotionReceipt.t)
      .map(levelOf)
      .sort(),
  ).toEqual([route.Shell, route.Project, route.Settings].sort());
  expect(promoted).toEqual({
    same: true,
    value: `${draftBefore}kept`,
    path: "/projects/7/settings",
  });
  // The server-only successor's level and the kept island both resolve under B's release.
  const promotedNodes = await page.evaluate(observedNodes, {
    selectors: ["#settings-text", "#project-title", "#draft"],
  });
  expect(promotedNodes.bases).toEqual([releaseB]);
  for (const row of Object.values(promotedNodes.nodes))
    expect(row).toMatchObject({ kind: "exact", basis: releaseB });
  expect(documents()).toBe(restoredDocuments);
  // B is navigable in place.
  const onBAt = Date.now() - t0;
  await page.click("#to-tasks");
  await waitUntil(
    "tasks on B",
    () => document.getElementById("notes")?.textContent === "alpha,beta,delta,epsilon,gamma",
    undefined,
  );
  expect(JSON.parse((await receiptAfter(onBAt)).detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/tasks" }, releaseImageId: imageB },
  });
  // A single-flight action after the promotion: the island runs B's server identities, so the host
  // accepts it (a refusal such as KST_LIVE_QUERY_ATTACHMENT_REFUSED `active-key-version-mismatch` rejects `run` with its
  // message, which the Adder shows as its status) and its committed note reaches the leaf.
  await quietAfter(await receiptAfter(onBAt));
  const onBActionAt = Date.now() - t0;
  await page.click("#layout-add");
  await waitUntil(
    "action on B",
    () =>
      document.getElementById("layout-add-status")?.textContent === "saved gamma" &&
      document.getElementById("notes")?.textContent === "alpha,beta,delta,epsilon,gamma,gamma",
    undefined,
  ).catch(async (error: unknown) => {
    const status = await page.evaluate(
      () => document.getElementById("layout-add-status")?.textContent,
    );
    throw new Error(`action on B: status ${String(status)}`, { cause: error });
  });
  const onBActions = events.filter(
    (event) =>
      event.kind === "request" &&
      event.path?.startsWith("/_server/") === true &&
      event.t >= onBActionAt,
  );
  trace(
    "action on B",
    onBActions.map((event) => [event.path, outcome(event)?.kind]),
  );
  expect(onBActions).toHaveLength(1);
  expect(errors).toEqual([]);
  expect(documents()).toBe(restoredDocuments);

  // ---------------------------------------------------------------- Exact URL/image recovery after a post-application fault
  // The settings level's response is cut after its first painted records: no terminal proof.
  let armed = true;
  await page.route(
    (url) => url.pathname === "/__karst/ui/frames",
    async (intercepted) => {
      const body = JSON.parse(intercepted.request().postData() ?? "{}") as { routeId?: string };
      if (!armed || body.routeId !== route.Settings) {
        await intercepted.continue();
        return;
      }
      armed = false;
      const response = await intercepted.fetch();
      const kept: string[] = [];
      let natives = 0;
      for (const line of (await response.body())
        .toString("utf8")
        .split("\n")
        .filter((row) => row !== "")) {
        kept.push(`${line}\n`);
        if ((JSON.parse(line) as { kind: string }).kind === "native-record" && ++natives === 2)
          break;
      }
      await intercepted.fulfill({
        status: response.status(),
        headers: response.headers(),
        body: kept.join(""),
      });
    },
  );
  // The recovery answer's body is gone once the recovery document loads: keep it here.
  let recoverAnswer: string | undefined;
  await page.route(
    (url) => url.pathname === "/__karst/ui/recover",
    async (intercepted) => {
      const response = await intercepted.fetch();
      recoverAnswer = (await response.body()).toString("utf8");
      await intercepted.fulfill({
        status: response.status(),
        headers: response.headers(),
        body: recoverAnswer,
      });
    },
  );
  const faultAt = Date.now() - t0;
  await page.click("#to-settings");
  await eventually("recovery document", () =>
    events.some(
      (event) => event.kind === "request" && event.type === "document" && event.t >= faultAt,
    ),
  );
  expect(requestsOf("/__karst/ui/recover", faultAt)).toHaveLength(1);
  const recoveryDocument = events.find(
    (event) => event.kind === "request" && event.type === "document" && event.t >= faultAt,
  )!;
  await eventually("recovered document", async () => {
    restored = await inspect();
    return restored?.hydrated === true && restored.path === "/projects/7/tasks";
  });
  // Committed data is intact in the recovered document.
  await waitUntil(
    "recovered release and data",
    (version) =>
      document
        .querySelector("div[data-project-application]")
        ?.getAttribute("data-project-version") === version &&
      document.getElementById("notes")?.textContent === "alpha,beta,delta,epsilon,gamma,gamma",
    releaseB,
  );
  // The recovered document runs B's exact host image: its next admission names it.
  const afterAt = Date.now() - t0;
  await page.click("#to-settings");
  await waitUntil(
    "settings on the recovered image",
    () => document.getElementById("settings-text")?.textContent === "project settings",
    undefined,
  );
  const afterReceipt = await receiptAfter(afterAt);
  trace("exact recovery", {
    recover: recoverAnswer,
    document: recoveryDocument.path,
    after: afterReceipt.detail,
  });
  expect(armed).toBe(false);
  // The host selected the last confirmed route (tasks on B), not the faulted destination.
  expect(JSON.parse(recoverAnswer!)).toMatchObject({
    kind: "reload-target-reserved",
    url: { pathname: "/projects/7/tasks", search: "" },
  });
  // B's exact release and promotion cursor, as the host reserves them for a reload onto B.
  const { release: reservedB, cursor: cursorB } = JSON.parse(recoverAnswer!) as {
    release: unknown;
    cursor: unknown;
  };
  expect(recoveryDocument.path).toBe("/projects/7/tasks");
  expect(JSON.parse(afterReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/projects/7/settings" }, releaseImageId: imageB },
  });

  // ---------------------------------------------------------------- An authored level render error
  // The Worker closes the level's delivery with the level's own error record and the terminal
  // witness (never `render-failed`). The confirmed route is the recovery step's settings destination on the
  // promoted image. No live authored <Errored> encloses the level in the browser (a server
  // component's Errored is server-only markup), so it is an application fault after application:
  // the document halts and recovers the confirmed route exactly, never a halted root.
  const brokenAt = Date.now() - t0;
  const confirmedDocuments = documents();
  await page.click("#to-broken");
  await eventually("exact recovery document", () => documents() === confirmedDocuments + 1);
  await present("settings-leaf");
  const brokenFrames = requestsOf("/__karst/ui/frames", brokenAt);
  expect(brokenFrames.map(levelOf)).toEqual([route.Broken]);
  const brokenDelivery = events
    .find((event) => event.kind === "response" && event.seq === brokenFrames[0]!.seq)!
    .detail!.split(" ")[1];
  const brokenSettles = requestsOf("/__karst/ui/settle", brokenAt)
    .filter((event) => event.body?.includes(brokenDelivery!) === true)
    .map((event) => (JSON.parse(event.body!) as { outcome: string }).outcome);
  const recovery = requestsOf("/__karst/ui/recover", brokenAt);
  const reloaded = events.filter(
    (event) => event.kind === "request" && event.type === "document" && event.t >= brokenAt,
  );
  const brokenDiagnostics = requestsOf("/__karst/project/diagnostics", brokenAt).map(
    (event) => event.body ?? "",
  );
  // The fault retires the level at once: its fetch may be aborted before the terminal witness lands.
  trace("authored level error", {
    outcome: outcome(brokenFrames[0]!)?.kind,
    settles: brokenSettles,
    recovery: recovery.length,
    reloaded: reloaded.map((event) => event.path),
    diagnostics: brokenDiagnostics,
  });
  expect(brokenSettles).toContain("terminal");
  expect(recovery).toHaveLength(1);
  expect(reloaded.map((event) => event.path)).toEqual(["/projects/7/settings"]);
  expect(JSON.parse(recoverAnswer!)).toMatchObject({
    kind: "reload-target-reserved",
    url: { pathname: "/projects/7/settings", search: "" },
  });
  expect(
    brokenDiagnostics.some((body) => body.includes("KST_UI_DELIVERY_FAILED_AFTER_APPLY")),
  ).toBe(true);
  expect(requestsOf("/__karst/ui/route-receipt", brokenAt)).toEqual([]);
  expect(consoleLines.some((line) => line.includes("REACTIVITY_HALTED"))).toBe(false);
  expect(await page.evaluate(() => location.pathname)).toBe("/projects/7/settings");

  // ---------------------------------------------------------------- Only a failed image successor is held
  // Both failures above were same-image failures on B, so the recovered document still takes the
  // next release C as a levelled promotion. C's settings level is cut after its first painted
  // records: a failed image transition. The document recovers B's confirmed route and holds C.
  // C is a server body edit that re-imports into B's Worker, so the recovered B document's
  // settings query runs the Worker's current code and answers C's label.
  let promotionEpoch: number | undefined;
  await page.route(
    (url) => url.pathname === "/__karst/ui/navigate",
    async (intercepted) => {
      const body = JSON.parse(intercepted.request().postData() ?? "{}") as {
        epoch?: number;
        promotion?: unknown;
      };
      if (body.promotion !== undefined) promotionEpoch = body.epoch;
      await intercepted.continue();
    },
  );
  let cutC = false;
  await page.route(
    (url) => url.pathname === "/__karst/ui/frames",
    async (intercepted) => {
      const body = JSON.parse(intercepted.request().postData() ?? "{}") as {
        epoch?: number;
        routeId?: string;
      };
      if (
        cutC ||
        promotionEpoch === undefined ||
        body.epoch !== promotionEpoch ||
        body.routeId !== route.Settings
      ) {
        await intercepted.continue();
        return;
      }
      cutC = true;
      const response = await intercepted.fetch();
      const kept: string[] = [];
      let natives = 0;
      for (const line of (await response.body())
        .toString("utf8")
        .split("\n")
        .filter((row) => row !== "")) {
        kept.push(`${line}\n`);
        if ((JSON.parse(line) as { kind: string }).kind === "native-record" && ++natives === 2)
          break;
      }
      await intercepted.fulfill({
        status: response.status(),
        headers: response.headers(),
        body: kept.join(""),
      });
    },
  );
  const heldDocuments = documents();
  const publishCAt = Date.now() - t0;
  await writeFile(
    join(selected.project.root, "src/settings-label.ts"),
    SETTINGS_LABEL("project settings C"),
  );
  await expect
    .poll(() => cutC, { timeout: 180_000, interval: 100 })
    .toBe(true)
    .catch(async (error: unknown) => {
      throw new Error(`C's promotion level was not requested\n${(await dump()).slice(-8000)}`, {
        cause: error,
      });
    });
  await eventually("held recovery document", () => documents() === heldDocuments + 1);
  await waitUntil(
    "recovered on B",
    (version) =>
      document
        .querySelector("div[data-project-application]")
        ?.getAttribute("data-project-version") === version &&
      document.getElementById("settings-text")?.textContent === "project settings C",
    releaseB,
  );
  const heldRecovery = requestsOf("/__karst/ui/recover", publishCAt);
  const heldReceipts = requestsOf("/__karst/ui/route-receipt", publishCAt);
  // C is held off the recovered document's feed: no promotion follows while nothing newer publishes.
  const heldAt = Date.now() - t0;
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  const laterPromotions = requestsOf("/__karst/ui/navigate", heldAt).filter((event) =>
    event.body?.includes('"promotion"'),
  );
  trace("held image successor", {
    recover: recoverAnswer,
    receipts: heldReceipts.length,
    later: laterPromotions.length,
  });
  expect(heldRecovery).toHaveLength(1);
  // The reload targets B's exact release and cursor, not C's.
  expect(JSON.parse(recoverAnswer!)).toMatchObject({
    kind: "reload-target-reserved",
    url: { pathname: "/projects/7/settings", search: "" },
    release: reservedB,
    cursor: cursorB,
  });
  expect(heldReceipts).toEqual([]);
  expect(laterPromotions).toEqual([]);
  expect(
    await page.evaluate(() =>
      document.querySelector("div[data-project-application]")?.getAttribute("data-project-version"),
    ),
  ).toBe(releaseB);
  expect(errors).toEqual([]);

  // ---------------------------------------------------------------- A client layout between server levels
  // Streamed: the server project level departs; the client layout mounts between the shell and a
  // server leaf with an island.
  const guardedAt = Date.now() - t0;
  const guardedDocuments = documents();
  await page.click("#to-guarded");
  await present("guarded-ok");
  const guardedReceipt = await receiptAfter(guardedAt);
  expect(JSON.parse(guardedReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/guarded/ok" } },
  });
  expect(requestsOf("/__karst/ui/frames", guardedAt).map(levelOf)).toEqual([routeOf("GuardedOk")]);
  expect(documents()).toBe(guardedDocuments);

  // Levelled SSR with the client level: server shell -> client Guarded -> server GuardedOk.
  const ssrAt = Date.now() - t0;
  await page.goto(new URL("/guarded/ok", base).href);
  const guardedHtml = await (await kept.get("/guarded/ok")!.response())!.text();
  const guardedBoundaries = [
    ...guardedHtml.matchAll(/<solid-frame data-fid="([^"]+)" style="display:contents">/gu),
  ].map((match) => match[1]);
  // One boundary per server level (shell, leaf); the client layout renders natively between them.
  expect(guardedBoundaries).toHaveLength(2);
  expect(guardedHtml.indexOf(`data-fid="${guardedBoundaries[0]}"`)).toBeLessThan(
    guardedHtml.indexOf('id="guarded"'),
  );
  expect(guardedHtml.indexOf('id="guarded"')).toBeLessThan(
    guardedHtml.indexOf(`data-fid="${guardedBoundaries[1]}"`),
  );
  await waitUntil(
    "client layout hydration",
    () => {
      document.querySelector<HTMLButtonElement>("#guard-inc")?.click();
      return (document.querySelector("#guard-count")?.textContent ?? "0") !== "0";
    },
    undefined,
  );
  await page.click("#guard-probe");
  await waitUntil(
    "island below the client layout",
    () => document.querySelector("#guard-probe")?.textContent === "1",
    undefined,
  );
  const guardCount = await page.evaluate(() => document.querySelector("#guard-count")!.textContent);
  const ssrFrames = requestsOf("/__karst/ui/frames", ssrAt);
  const ssrDiagnostics = requestsOf("/__karst/project/diagnostics", ssrAt).map(
    (event) => event.body ?? "",
  );
  trace("client layout SSR", {
    guardCount,
    frames: ssrFrames.length,
    diagnostics: ssrDiagnostics,
    boundaries: guardedBoundaries,
  });
  // Adopted without any level request; nothing claimed one stable host twice or halted.
  expect(ssrFrames).toEqual([]);
  expect(requestsOf("/__karst/ui/navigate", ssrAt)).toEqual([]);
  expect(
    ssrDiagnostics.filter((body) =>
      /KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED|KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY|KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY/u.test(
        body,
      ),
    ),
  ).toEqual([]);
  expect(
    consoleLines.some((line) =>
      /REACTIVITY_HALTED|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(line),
    ),
  ).toBe(false);

  // Child-only navigation to a server leaf whose render throws: Router keeps the client layout and
  // its authored Errored shows the level's authored error, with no document, recovery or receipt.
  await page.evaluate(() => {
    (document.querySelector("#guard-inc") as unknown as { __s5: string }).__s5 = "guard-1";
  });
  const failAt = Date.now() - t0;
  const failDocuments = documents();
  await page.click("#to-guarded-fail");
  await present("guard-errored");
  const failFrames = requestsOf("/__karst/ui/frames", failAt);
  expect(failFrames.map(levelOf)).toEqual([routeOf("GuardedFail")]);
  const failDelivery = events
    .find((event) => event.kind === "response" && event.seq === failFrames[0]!.seq)!
    .detail!.split(" ")[1];
  await eventually("errored level settled", () =>
    requestsOf("/__karst/ui/settle", failAt).some(
      (event) => event.body?.includes(failDelivery!) === true,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const failed = await page.evaluate(() => ({
    fallback: document.getElementById("guard-errored")?.textContent ?? null,
    same:
      (document.querySelector("#guard-inc") as unknown as { __s5?: string } | null)?.__s5 ===
      "guard-1",
    count: document.querySelector("#guard-count")?.textContent,
    path: location.pathname,
  }));
  const failSettles = requestsOf("/__karst/ui/settle", failAt)
    .filter((event) => event.body?.includes(failDelivery!) === true)
    .map((event) => (JSON.parse(event.body!) as { outcome: string }).outcome);
  const failDiagnostics = requestsOf("/__karst/project/diagnostics", failAt).map(
    (event) => event.body ?? "",
  );
  trace("client layout Errored", { failed, settles: failSettles, diagnostics: failDiagnostics });
  expect(failed).toMatchObject({ same: true, count: guardCount, path: "/guarded/fail" });
  expect(failed.fallback).not.toBe("");
  expect(failSettles).toEqual(["complete"]);
  expect(documents()).toBe(failDocuments);
  expect(requestsOf("/__karst/ui/recover", failAt)).toEqual([]);
  expect(requestsOf("/__karst/ui/route-receipt", failAt)).toEqual([]);
  expect(
    failDiagnostics.filter((body) =>
      /KST_UI_DELIVERY_FAILED_AFTER_APPLY|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(
        body,
      ),
    ),
  ).toEqual([]);

  // The retained layout stays live: a sibling leaf replaces the fallback and confirms.
  const okAt = Date.now() - t0;
  await page.click("#to-guarded-ok");
  await present("guarded-ok");
  const okReceipt = await receiptAfter(okAt);
  const recovered = await page.evaluate(() => ({
    errored: document.getElementById("guard-errored") !== null,
    same:
      (document.querySelector("#guard-inc") as unknown as { __s5?: string } | null)?.__s5 ===
      "guard-1",
    count: document.querySelector("#guard-count")?.textContent,
  }));
  trace("client layout after the error", { recovered, receipt: okReceipt.detail });
  expect(recovered).toEqual({ errored: false, same: true, count: guardCount });
  expect(JSON.parse(okReceipt.detail!)).toMatchObject({
    kind: "route-confirmed",
    route: { url: { pathname: "/guarded/ok" } },
  });
  expect(documents()).toBe(failDocuments);
  expect(
    consoleLines.some((line) =>
      /REACTIVITY_HALTED|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(line),
    ),
  ).toBe(false);
  expect(errors).toEqual([]);
  trace("EVENTS", await dump());
}, 900_000);

/**
 * One combined trace on the real service and Chrome. A completes with a typed sidebar
 * draft in the shared project layout; B paints its head and an island, its section held; C
 * supersedes B while B's response is open; a layout action commits and B's held read then answers
 * with an injected authored failure; C alone completes. Then the same late authored failure under a
 * client layout's authored `<Errored>` is valid error UI, and in a separate replay an active C fault
 * after first paint and before terminal proof recovers confirmed A's exact URL and image.
 *
 * Race orders: B's late failure after retirement is inert here (the host dropped it; the browser had
 * aborted B). A fault observed before any retirement keeps the terminal policy: the halted document is
 * fenced, so a later click cannot retire C. The coordinator-level orders (a newer intent after the
 * fault; a late fault callback after retirement) are in client-executor `ui-route-navigation.test.tsx`.
 */
it("combined trace: shared-layout draft across partial paint and supersession, late B work inert, C alone completes, exact recovery of A", async () => {
  const { selected, base, page } = await startSeeded();
  const {
    t0,
    events,
    errors,
    consoleLines,
    waitUntil,
    present,
    requestsOf,
    outcome,
    documents,
    eventually,
    receiptAfter,
    quietAfter,
    dump,
  } = await observe(page);
  const now = () => Date.now() - t0;
  const gate = (name: string, content = "") => writeFile(join(selected.gates, name), content);
  const deliveryOf = (request: TraceEvent) =>
    events
      .find((event) => event.kind === "response" && event.seq === request.seq)
      ?.detail?.split(" ")[1];
  const settlesOf = (deliveryId: string, from = 0) =>
    requestsOf("/__karst/ui/settle", from)
      .filter((event) => event.body?.includes(deliveryId) === true)
      .map((event) => (JSON.parse(event.body!) as { outcome: string }).outcome);
  /** Route receipts since `from`, answered: `<result> <pathname> <image>`. */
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
  const life = () => page.evaluate(() => (globalThis as { __s5Life?: string[] }).__s5Life ?? []);
  const count = (entries: readonly string[], entry: string) =>
    entries.filter((row) => row === entry).length;
  const sidebar = () =>
    page.evaluate(() => ({
      same:
        (document.querySelector("#draft") as unknown as { __s5?: string } | null)?.__s5 ===
        "gate-b",
      value: document.querySelector<HTMLInputElement>("#draft")?.value,
      echo: document.querySelector("#draft-echo")?.textContent,
      focused: document.activeElement?.id,
      count: document.querySelector("#count")?.textContent,
    }));
  const actionRequests = (title: string, from: number) =>
    events.filter(
      (event) =>
        event.kind === "request" &&
        event.path?.startsWith("/_server/") === true &&
        event.t >= from &&
        event.body?.includes(title) === true,
    );
  const faultDiagnostics = (from: number) =>
    requestsOf("/__karst/project/diagnostics", from)
      .map((event) => event.body ?? "")
      .filter((body) =>
        /KST_UI_DELIVERY_FAILED_AFTER_APPLY|KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY|KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(
          body,
        ),
      );

  await page.goto(new URL("/projects/7/settings", base).href);
  await waitUntil(
    "island hydration",
    () => {
      document.querySelector<HTMLButtonElement>("#inc")?.click();
      return (document.querySelector("#count")?.textContent ?? "0") !== "0";
    },
    undefined,
  );

  // ---------------------------------------------------------------- A completes with a sidebar draft
  const aAt = now();
  await page.click("#to-tasks");
  await waitUntil(
    "A",
    () => document.getElementById("notes")?.textContent === "alpha,beta",
    undefined,
  );
  await receiptAfter(aAt);
  const [aReceipt] = receipts(aAt);
  expect(aReceipt).toMatchObject({ kind: "route-confirmed", path: "/projects/7/tasks" });
  const imageA = aReceipt!.image!;
  await page.evaluate(() => {
    (document.querySelector("#draft") as unknown as { __s5: string }).__s5 = "gate-b";
  });
  await page.focus("#draft");
  await page.keyboard.type("sidebar");
  const countA = (await sidebar()).count;
  const typed = { same: true, value: "sidebar", echo: "sidebar", focused: "draft", count: countA };
  expect(await sidebar()).toEqual(typed);

  // ---------------------------------------------------------------- B partially paints
  await rm(join(selected.gates, "partial"), { force: true });
  await rm(join(selected.gates, "held"), { force: true });
  const bAt = now();
  // `click()` in the page keeps focus in the draft; Router intercepts the anchor natively.
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-partial")!.click());
  await present("partial-head");
  await present("partial-wait");
  await eventually("B's island hydrated", async () => (await life()).includes("mount:partial"));
  const bFrames = requestsOf("/__karst/ui/frames", bAt);
  expect(bFrames).toHaveLength(1);
  expect(outcome(bFrames[0]!)).toBeUndefined();
  const bDelivery = deliveryOf(bFrames[0]!)!;
  expect(bDelivery).toMatch(/^udd1_/u);
  expect(receipts(bAt)).toEqual([]);
  expect(await sidebar()).toEqual(typed);

  // ---------------------------------------------------------------- C supersedes B while B's response is open
  const cAt = now();
  expect(outcome(bFrames[0]!)).toBeUndefined();
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-held")!.click());
  await present("held-head");
  await present("held-wait");
  await waitUntil("B departed", () => document.getElementById("partial-leaf") === null, undefined);
  await eventually("B's settle", () => settlesOf(bDelivery).length > 0);
  const cFrames = requestsOf("/__karst/ui/frames", cAt);
  const cLife = await life();
  trace("gate B: C supersedes B", {
    bFrames: bFrames.map((event) => [event.body, outcome(event)]),
    cFrames: cFrames.map((event) => event.body),
    life: cLife,
    settles: settlesOf(bDelivery),
  });
  // Retired at once, without waiting: B's fetch aborted, `superseded`, its island disposed exactly once.
  expect(outcome(bFrames[0]!)?.kind).toBe("failed");
  expect(settlesOf(bDelivery)).toEqual(["superseded"]);
  expect(cFrames).toHaveLength(1);
  expect([count(cLife, "mount:partial"), count(cLife, "cleanup:partial")]).toEqual([1, 1]);
  expect(receipts(cAt)).toEqual([]);
  expect(await sidebar()).toEqual(typed);

  // ---------------------------------------------------------------- a layout action commits while C is pending
  const actionAt = now();
  await page.evaluate(() => document.querySelector<HTMLButtonElement>("#layout-add")!.click());
  await waitUntil(
    "layout action",
    () => document.getElementById("layout-add-status")?.textContent === "saved gamma",
    undefined,
  );
  expect(receipts(cAt)).toEqual([]);

  // ---------------------------------------------------------------- late B: its held read answers after retirement
  // With an authored failure: B's render was retired (its read cancelled, its output revoked), so the
  // late answer can neither paint, fail the document nor settle anything.
  const lateAt = now();
  await gate("partial", "fail");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const late = {
    leaf: await page.evaluate(() => document.getElementById("partial-leaf") !== null),
    life: await life(),
    settles: settlesOf(bDelivery),
    recover: requestsOf("/__karst/ui/recover", lateAt).length,
    diagnostics: faultDiagnostics(lateAt),
    receipts: receipts(lateAt),
  };
  trace("gate B: late B", late);
  expect(late).toEqual({
    leaf: false,
    life: cLife,
    settles: ["superseded"],
    recover: 0,
    diagnostics: [],
    receipts: [],
  });
  expect(
    events.some(
      (event) => event.kind === "mark" && event.id === "partial-body" && event.present === true,
    ),
  ).toBe(false);

  // ---------------------------------------------------------------- C alone completes
  await gate("held");
  await waitUntil(
    "C's section",
    () => document.getElementById("held-body")?.textContent === "held ready",
    undefined,
  );
  await eventually("C's receipt", () =>
    receipts(cAt).some((row) => row.kind === "route-confirmed"),
  );
  const cReceipt = receipts(cAt).find((row) => row.kind === "route-confirmed")!;
  // The commit owes one refresh of C's kept layouts once C is current.
  await eventually(
    "coalesced refresh",
    () => requestsOf("/__karst/ui/navigate", cReceipt.t).length === 1,
  );
  const refreshIntent = requestsOf("/__karst/ui/navigate", cReceipt.t)[0]!;
  await eventually("refresh receipt", () =>
    receipts(refreshIntent.t).some((row) => row.kind !== undefined),
  );
  const refreshReceipt = requestsOf("/__karst/ui/route-receipt", refreshIntent.t)[0]!;
  await quietAfter(refreshReceipt);
  const done = {
    life: await life(),
    sidebar: await sidebar(),
    receipts: receipts(bAt).map((row) => `${row.kind} ${row.path}`),
    cFrames: requestsOf("/__karst/ui/frames", cAt)
      .filter((event) => event.t < refreshIntent.t)
      .map((event) => `${JSON.parse(event.body!).routeId} ${outcome(event)?.kind}`),
    actions: actionRequests("gamma", actionAt).length,
    bSettles: settlesOf(bDelivery),
  };
  trace("gate B: C completes", { ...done, cReceipt, refresh: refreshIntent.body });
  // C is the only completed destination; B was never confirmed; the refresh confirms C's URL again.
  expect(cReceipt).toMatchObject({ path: "/projects/7/held", image: imageA });
  expect(done.receipts).toEqual([
    "route-confirmed /projects/7/held",
    "route-confirmed /projects/7/held",
  ]);
  expect(JSON.parse(refreshIntent.body!)).toMatchObject({ url: { pathname: "/projects/7/held" } });
  // The shared layout's island and its typed draft, focus and state survived B, C and the refresh.
  expect(done.sidebar).toEqual(typed);
  // B's island mounted and was disposed once; C's island is live (one more mount than cleanups).
  expect([count(done.life, "mount:partial"), count(done.life, "cleanup:partial")]).toEqual([1, 1]);
  expect(count(done.life, "mount:held") - count(done.life, "cleanup:held")).toBe(1);
  expect(done.actions).toBe(1);
  expect(done.bSettles).toEqual(["superseded"]);
  expect(documents()).toBe(1);

  // ---------------------------------------------------------------- valid authored error UI (client layout Errored)
  // The same late authored failure under a client layout whose authored <Errored> encloses the level
  // is the level's own error UI: the delivery completes, nothing recovers and nothing is confirmed.
  await rm(join(selected.gates, "guarded-held"), { force: true });
  const guardedAt = now();
  await page.click("#to-guarded");
  await present("guarded-ok");
  await receiptAfter(guardedAt);
  await page.evaluate(() => {
    (document.querySelector("#guard-inc") as unknown as { __s5: string }).__s5 = "guard-b";
  });
  await page.click("#guard-inc");
  const guardCount = await page.evaluate(() => document.querySelector("#guard-count")!.textContent);
  const ownedAt = now();
  await page.click("#to-guarded-held");
  await present("guarded-held-head");
  await present("guarded-held-wait");
  const ownedFrames = requestsOf("/__karst/ui/frames", ownedAt);
  expect(ownedFrames).toHaveLength(1);
  expect(outcome(ownedFrames[0]!)).toBeUndefined();
  const ownedDelivery = deliveryOf(ownedFrames[0]!)!;
  await gate("guarded-held", "fail");
  await present("guard-errored");
  await eventually("owned error settled", () => settlesOf(ownedDelivery).length > 0);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const owned = await page.evaluate(() => ({
    fallback: document.getElementById("guard-errored") !== null,
    same:
      (document.querySelector("#guard-inc") as unknown as { __s5?: string } | null)?.__s5 ===
      "guard-b",
    count: document.querySelector("#guard-count")?.textContent,
    path: location.pathname,
  }));
  trace("gate B: authored error UI", {
    owned,
    settles: settlesOf(ownedDelivery),
    diagnostics: faultDiagnostics(ownedAt),
  });
  expect(owned).toEqual({ fallback: true, same: true, count: guardCount, path: "/guarded/held" });
  expect(settlesOf(ownedDelivery)).toEqual(["complete"]);
  expect(requestsOf("/__karst/ui/recover", ownedAt)).toEqual([]);
  expect(receipts(ownedAt)).toEqual([]);
  expect(faultDiagnostics(ownedAt)).toEqual([]);
  expect(documents()).toBe(1);

  // ---------------------------------------------------------------- replay: an active C fault after first paint
  // A' is the database leaf with the committed action; B' partially paints and C' supersedes it; C'
  // paints its head and island, then its held section fails with the same authored error. No
  // authored <Errored> encloses C' in the browser, so this is an application fault of the current
  // delivery after application: halt and recover the host's last confirmed route, A'.
  const a2At = now();
  await page.click("#to-tasks");
  await waitUntil(
    "A'",
    () => document.getElementById("notes")?.textContent === "alpha,beta,gamma",
    undefined,
  );
  await receiptAfter(a2At);
  expect(receipts(a2At)[0]).toMatchObject({
    kind: "route-confirmed",
    path: "/projects/7/tasks",
    image: imageA,
  });
  const releaseA = await page.evaluate(() =>
    document.querySelector("div[data-project-application]")?.getAttribute("data-project-version"),
  );
  await rm(join(selected.gates, "partial"), { force: true });
  await rm(join(selected.gates, "held"), { force: true });
  const b2At = now();
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-partial")!.click());
  await present("partial-head");
  await present("partial-wait");
  const c2At = now();
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-held")!.click());
  await present("held-head");
  await present("held-wait");
  const b2Delivery = deliveryOf(requestsOf("/__karst/ui/frames", b2At)[0]!)!;
  const c2Frames = requestsOf("/__karst/ui/frames", c2At);
  expect(c2Frames).toHaveLength(1);
  expect(outcome(c2Frames[0]!)).toBeUndefined();
  const c2Delivery = deliveryOf(c2Frames[0]!)!;
  await eventually("B' superseded", () => settlesOf(b2Delivery).length > 0);
  // Hold the host's recovery answer so the halted document can be observed before it reloads.
  let recoverAnswer: string | undefined;
  let releaseRecovery!: () => void;
  const recoveryHeld = new Promise<void>((resolve) => {
    releaseRecovery = resolve;
  });
  await page.route(
    (url) => url.pathname === "/__karst/ui/recover",
    async (intercepted) => {
      await recoveryHeld;
      const response = await intercepted.fetch();
      recoverAnswer = (await response.body()).toString("utf8");
      await intercepted.fulfill({
        status: response.status(),
        headers: response.headers(),
        body: recoverAnswer,
      });
    },
  );
  const faultAt = now();
  await gate("held", "fail");
  await eventually(
    "C' fault observed",
    () => requestsOf("/__karst/ui/recover", faultAt).length === 1,
  );
  // Fault before retirement: C' settled terminal, and the halted document is fenced, so a later click
  // cannot begin a newer navigation that would retire C' and relabel its fault as supersession.
  const halted = await page.evaluate(() => ({
    inert: document.querySelector<HTMLElement>("div[data-project-application]")?.inert === true,
    path: location.pathname,
  }));
  const blockedAt = now();
  const blocked = await page.click("#to-settings", { timeout: 1_000 }).then(
    () => "clicked",
    () => "blocked",
  );
  const afterFault = {
    halted,
    blocked,
    c2Settles: settlesOf(c2Delivery),
    b2Settles: settlesOf(b2Delivery),
    intents: requestsOf("/__karst/ui/navigate", blockedAt).length,
    frames: requestsOf("/__karst/ui/frames", blockedAt).length,
  };
  trace("gate B replay: fault observed", afterFault);
  expect(afterFault).toEqual({
    halted: { inert: true, path: "/projects/7/held" },
    blocked: "blocked",
    c2Settles: ["terminal"],
    b2Settles: ["superseded"],
    intents: 0,
    frames: 0,
  });
  expect(
    requestsOf("/__karst/project/diagnostics", faultAt).some(
      (event) => event.body?.includes("KST_UI_DELIVERY_FAILED_AFTER_APPLY") === true,
    ),
  ).toBe(true);
  const recoveryDocuments = documents();
  releaseRecovery();
  await eventually("recovery document", () => documents() === recoveryDocuments + 1);
  const recoveryDocument = events
    .filter((event) => event.kind === "request" && event.type === "document")
    .at(-1)!;
  await waitUntil(
    "recovered A' with committed data",
    (version) =>
      document
        .querySelector("div[data-project-application]")
        ?.getAttribute("data-project-version") === version &&
      document.getElementById("notes")?.textContent === "alpha,beta,gamma",
    releaseA,
  );
  await waitUntil(
    "recovered document hydrated",
    () => {
      document.querySelector<HTMLButtonElement>("#inc")?.click();
      return (document.querySelector("#count")?.textContent ?? "0") !== "0";
    },
    undefined,
  );
  // The recovered document runs A's exact image: its next admission names it.
  const afterAt = now();
  await page.click("#to-settings");
  await present("settings-leaf");
  await receiptAfter(afterAt);
  trace("gate B replay: recovered", {
    recover: recoverAnswer,
    document: recoveryDocument.path,
    after: receipts(afterAt),
  });
  // The host selected A' (last confirmed), never B' (partly painted) or C' (faulted).
  expect(JSON.parse(recoverAnswer!)).toMatchObject({
    kind: "reload-target-reserved",
    url: { pathname: "/projects/7/tasks", search: "" },
  });
  expect(recoveryDocument.path).toBe("/projects/7/tasks");
  expect(receipts(b2At).filter((row) => row.t < afterAt)).toEqual([]);
  expect(receipts(afterAt)[0]).toMatchObject({
    kind: "route-confirmed",
    path: "/projects/7/settings",
    image: imageA,
  });
  expect(
    consoleLines.some((line) =>
      /REACTIVITY_HALTED|KST_SITE_IDENTITY_CORRESPONDENCE_INVALID|KST_HYDRATION_FAILED/u.test(line),
    ),
  ).toBe(false);
  expect(errors).toEqual([]);
  trace("EVENTS", await dump());
}, 600_000);
