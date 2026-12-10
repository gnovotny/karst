/**
 * Server previews in Chrome, on a real project runtime (service, host child, page): a streamed call
 * whose candidate changes interpreted server code or the data shape paints on the page before the
 * call ends, a write from the page refuses with the preview's message meanwhile (KST_PREVIEW_BLOCKS_DATA_ACCESS), and the
 * save commits what the preview ran. The Pi bridge is not run: the test writes its notifications
 * (`start`, deltas, the call, `settled` or `cancel`). Host counters and marks come from the host
 * child's work snapshots.
 *
 * One stack and one page; the cases run in order and each leaves the saved page as the next expects.
 * The fixture is the `empty` starter's shape (file pages, CSR, interpreted, SQLite) with a saved
 * collection `note`, a server function that writes it and a query the page reads (the page declares
 * both at module scope, the function through a Router `action`), and a saved `RecordList` of `note`,
 * so the saved server runs an interpreted record and a collection, and the page links the catalog
 * library. The Helm case's calls claim a Helm conversation without a Pi child, so a held shape asks
 * the person there and the test answers on its command route. The last cases share a stack of
 * their own on the unmodified `empty` starter, whose saved image runs no server; the two after its
 * first save project environment values through the Secrets route with the page open, the next
 * runs a mixed series of switches against a cold load of each, the next streams two previews
 * under a page that reads by a plain server-function call in its component body, the next
 * streams a component no page mounts whose effect calls a saved server function: the preview
 * overlay's instance sends nothing, while the page's own call writes. The last two change a
 * page query's parameters: no step paints a call its query's arity refuses, and a step that
 * throws after it moved the query reverts without stopping the page.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import type { WorkSinkV1 } from "@karst/crypto/work";
import { createProjectActivityBus } from "../src/activity.js";
import { diagnosticLogEntry } from "../src/render-evidence.js";
import type { AppLogEntryV1 } from "@karst/authoring-surface/app-tools-contract";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
  type Fixture,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import {
  SECRETS_COMMANDS_PATH,
  parseSecretsReplyV1,
  type SecretsStatusV1,
} from "@karst/helm/secrets-protocol";
import { openAgent, openHelmConversation } from "./helpers/ephemeral-runtime.js";
import { observeChildWorkCounters } from "./host-work-counters.js";
import { readStarter } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";

const ROUTER = `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`;
const APP = `import "./app.css";
import { Router } from "./router";
export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
const NOTES = `import { collection, create } from "karst/db";

export const Note = collection("note", { body: { type: "text" } });

export async function addNote(body: string): Promise<string> {
  "use server";
  await create({ collection: "note", data: { body }, select: { id: true } });
  return body;
}
`;
/**
 * A server query the page reads on a click; its body alone changes in the probe cases. Each read
 * passes a new argument, so the Router's query cache never answers it.
 */
const probeSource = (label: string) => `import { GET } from "@solidjs/web/server-functions";
import { find } from "karst/db";

export const probe = GET(async (read: number): Promise<string> => {
  "use server";
  void read;
  const rows = await find({ collection: "note", select: { id: true }, limit: null });
  return "${label} " + rows.length;
});
`;
/**
 * The home page. Its server references are module-scope declarations, as the guidance writes them:
 * a `query()` and a Router `action()`, which registers in the Router's action registry at load. A
 * preview that changes the route table updates the page in place over them.
 */
const HOME = `import { action, query, useAction } from "@solidjs/router";
import { createSignal } from "solid-js";
import { addNote } from "../server/notes";
import { probe } from "../server/probe";

const probed = query(probe, "probe");
const add = action(addNote, "add-note");

export default function Home() {
  const runAdd = useAction(add);
  let reads = 0;
  const [count, setCount] = createSignal(0);
  const [result, setResult] = createSignal("");
  const [probeResult, setProbeResult] = createSignal("");
  return <main>
    <h1 id="title">Saved title</h1>
    <button id="count" onClick={() => setCount(count() + 1)}>Count {count()}</button>
    <button id="add-note" onClick={async () => {
      try { await runAdd("a note"); setResult("saved"); }
      catch (error) { setResult(error instanceof Error ? error.message : "failed"); }
    }}>Add note</button>
    <output id="note-result">{result()}</output>
    <button id="probe" onClick={async () => {
      try { setProbeResult(await probed(++reads)); }
      catch (error) { setProbeResult(error instanceof Error ? error.message : "failed"); }
    }}>Probe</button>
    <output id="probe-result">{probeResult()}</output>
  </main>;
}
`;
const PREVIEW_REFUSAL = "a preview of an unsaved change to this app is in progress";
const HOME_JSX = {
  kind: "jsx",
  parent: { kind: "component", path: "src/routes/index.tsx", name: "Home" },
  placement: { kind: "last" },
};
const literal = (value: unknown) => ({ kind: "literal", value });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A CRUD assembly of `name` with one text field `title`. */
const crud = (name: string) => ({
  kind: "assembly.create",
  blueprint: "CRUD",
  params: {
    collection: name,
    titleField: "title",
    fields: [{ name: "title", type: "text", required: true }],
  },
});

let fixture: Fixture;
let lane: Lane;
let agent: Awaited<ReturnType<typeof openAgent>>;
let chat: Awaited<ReturnType<typeof openHelmConversation>> | undefined;
let host: Awaited<ReturnType<typeof observeChildWorkCounters>> | undefined;
let browser: Browser | undefined;
let page: Page;
const pageErrors: string[] = [];
const hostProcesses: number[] = [];
let invocation = 0x7400;
/** The accepted head's seq the page serves. */
let seq = 0;

/**
 * What the service counted for previews and database attaches (`project-service.preview*`,
 * `project-service.database-attach.*`), and the saves that adopted their call's candidate
 * (`call-session.adopted`, from the `call-session.saved` mark), from the start of the file.
 */
const counts: Record<string, number> = {};
const count = (name: string) => counts[`project-service.${name}`] ?? 0;
const counted = (name: string) =>
  name.startsWith("project-service.preview") || name.startsWith("project-service.database-attach.");
/** Preview faults the runtime logs (`source-preview` activity notes). */
const previewNotes: string[] = [];
/** The diagnostics the page reported (`browser-diagnostic` activity), as code and cause code. */
const browserDiagnostics: string[] = [];
/** The event log's entries for the `browser-diagnostic` activity (`diagnosticLogEntry`). */
const diagnosticEntries: AppLogEntryV1[] = [];
const workGlobal = globalThis as typeof globalThis & { __karstWorkSinkV1?: WorkSinkV1 };
const previousSink = workGlobal.__karstWorkSinkV1;
workGlobal.__karstWorkSinkV1 = {
  count(name, amount) {
    if (counted(name)) counts[name] = (counts[name] ?? 0) + amount;
  },
  span() {},
  mark(name, fields) {
    const key =
      name === "project-service.call-session.saved" && fields?.adopted === true
        ? "project-service.call-session.adopted"
        : name;
    if (counted(name) || key !== name) counts[key] = (counts[key] ?? 0) + 1;
  },
};

afterAll(async () => {
  if (previousSink === undefined) delete workGlobal.__karstWorkSinkV1;
  else workGlobal.__karstWorkSinkV1 = previousSink;
  agent?.close();
  chat?.close();
  await browser?.close();
  await cleanupLifecycle();
  await host?.close();
}, 120_000);

/** The host child's `server-host.*` counters. */
const hostCounts = async () => (await host!.counts()) as Record<string, number>;
const hostCount = async (name: string) => (await hostCounts())[`server-host.${name}`] ?? 0;
const text = (selector: string) => page.locator(selector).textContent({ timeout: 30_000 });
const path = () => page.evaluate(() => location.pathname);
/** Clicks `#probe` and reads its result: a click on a page still re-rendering may be lost. */
const probed = async () => {
  await page.locator("#probe").click();
  return text("#probe-result");
};
const titleOf = () => page.locator("#title").textContent();
/** A link to `href`: the AppShell's sidebar renders one per page (the not-found page links `/` too). */
const navLink = (href: string) => page.locator(`a[href="${href}"]`);
/** Whether an adopted sheet holds a rule for `selector`, at any layer or media depth. */
const hasRule = (selector: string) =>
  page.evaluate((wanted) => {
    const walk = (rules: CSSRuleList): boolean =>
      [...rules].some(
        (rule) =>
          (rule instanceof CSSStyleRule && rule.selectorText === wanted) ||
          ("cssRules" in rule && walk((rule as CSSGroupingRule).cssRules)),
      );
    return document.adoptedStyleSheets.some((sheet) => walk(sheet.cssRules));
  }, selector);
/** The CollectionPage's `<main>` max-width and `<h1>` font-weight. */
const collectionStyles = () =>
  page.evaluate(() => {
    const main = document.querySelector("main.max-w-screen-2xl");
    const heading = main?.querySelector("h1");
    return {
      maxWidth: main === null ? null : getComputedStyle(main).maxWidth,
      fontWeight: heading == null ? null : getComputedStyle(heading).fontWeight,
    };
  });
/** Keeps the page's adopted sheets, to compare identities later with {@link sameSheets}. */
const keepSheets = () =>
  page.evaluate(() => {
    (window as unknown as { __sheets: CSSStyleSheet[] }).__sheets = [
      ...document.adoptedStyleSheets,
    ];
  });
const sameSheets = () =>
  page.evaluate(() => {
    const kept = (window as unknown as { __sheets: CSSStyleSheet[] }).__sheets;
    const now = document.adoptedStyleSheets;
    return now.length === kept.length && now.every((sheet, index) => sheet === kept[index]);
  });
/** Navigates the page's Router to `to` in this document, as a history traversal does. */
const visit = (to: string) =>
  page.evaluate((target) => {
    history.pushState(null, "", target);
    dispatchEvent(new PopStateEvent("popstate"));
  }, to);
/**
 * The served Router's action registry (`_$actionRegistry`, from the `@solidjs/router` patch). The
 * page reaches it through the library link it imported (`/m/<hash>.js`; importing a loaded module
 * answers its instance). A string expression, so the test file's transform leaves `import()` alone.
 */
const REGISTRY = `(async () => {
  if (window.__registry === undefined) {
    const found = new Set();
    for (const { name } of performance.getEntriesByType("resource")) {
      const path = new URL(name).pathname;
      if (!path.includes("/m/") || !path.endsWith(".js")) continue;
      const roots = (await import(name)).__karstEcosystemLibraryNamespacesV1;
      const registry = roots?.["@solidjs/router"]?._$actionRegistry;
      if (registry instanceof Map) found.add(registry);
    }
    if (found.size !== 1) throw new Error("the page holds " + found.size + " Router action registries");
    window.__registry = [...found][0];
  }
  return window.__registry;
})()`;
/** Keeps the registry's entries, to compare later with {@link registry}. */
const keepRegistry = () =>
  page.evaluate(`${REGISTRY}.then((registry) => { window.__savedRegistry = new Map(registry); })`);
/** The registry's urls, and whether it still holds every entry {@link keepRegistry} kept. */
const registry = async () =>
  (await page.evaluate(
    `${REGISTRY}.then((registry) => ({
      urls: [...registry.keys()].sort(),
      kept: [...window.__savedRegistry].every(([url, action]) => registry.get(url) === action),
    }))`,
  )) as { urls: string[]; kept: boolean };

/** The application database's tables and each one's row count, through a connection of its own. */
function tables(): Record<string, number> {
  const database = new DatabaseSync(join(fixture.project.karstDirectory, "runtime", "sqlite"), {
    readOnly: true,
  });
  try {
    const names = database.prepare("select name from sqlite_schema where type = 'table'").all() as {
      name: string;
    }[];
    return Object.fromEntries(
      names.map(({ name }) => [
        name,
        (
          database.prepare(`select count(*) as n from "${name.replaceAll('"', '""')}"`).get() as {
            n: number;
          }
        ).n,
      ]),
    );
  } finally {
    database.close();
  }
}

/** The application database's column names of `table`, through a connection of its own. */
function columns(table: string): string[] {
  const database = new DatabaseSync(join(fixture.project.karstDirectory, "runtime", "sqlite"), {
    readOnly: true,
  });
  try {
    return (
      database.prepare("select name from pragma_table_info(?)").all(table) as { name: string }[]
    ).map((column) => column.name);
  } finally {
    database.close();
  }
}

/** What a preview must not move: the accepted head and the project's source on disk. */
async function durable() {
  const files: Record<string, string> = {};
  for (const name of ["src/app.tsx", "src/routes/index.tsx"])
    files[name] = await readFile(join(fixture.project.root, name), "utf8");
  return { accepted: lane.session.acceptedSnapshot(), files };
}

/**
 * One streamed `application_write` (its `operations`) or `source_edit` (its `files`), sent as the
 * Pi bridge sends it: `start`, the argument text in 4-byte deltas 5 ms apart, `arguments-end`, the
 * call, `settled`. `through(index)` returns once entry `index`'s closing brace is sent and nothing
 * after it; `throughText(marker)` once every byte before the first `marker` is sent.
 */
function streamed(
  entries: readonly object[],
  tool: "application_write" | "source_edit" = "application_write",
) {
  const id = ++invocation;
  const key = tool === "source_edit" ? "files" : "operations";
  const args = { target: { kind: "project" }, [key]: entries };
  const head = `{"target":{"kind":"project"},"${key}":[`;
  const ends: number[] = [];
  let source = head;
  for (const [index, entry] of entries.entries()) {
    source += (index === 0 ? "" : ",") + JSON.stringify(entry);
    ends.push(source.length);
  }
  source += "]}";
  expect(JSON.parse(source)).toEqual(args);
  let cursor = 0;
  const sendTo = async (end: number) => {
    while (cursor < end) {
      const next = Math.min(cursor + 4, end);
      agent.notify({ phase: "delta", delta: source.slice(cursor, next) }, id);
      cursor = next;
      await sleep(5);
    }
  };
  return {
    start: () => agent.notify({ phase: "start", toolName: tool }, id),
    through: (index: number) => sendTo(ends[index]!),
    throughText(marker: string) {
      const at = source.indexOf(marker);
      expect(at).toBeGreaterThan(cursor);
      return sendTo(at);
    },
    async rest() {
      await sendTo(source.length);
      agent.notify({ phase: "arguments-end" }, id);
    },
    call: () => agent.call(tool, args, id),
    settled: () => agent.notify({ phase: "settled" }, id),
    cancel: () => agent.notify({ phase: "cancel" }, id),
  };
}

/**
 * One streamed `apply_patch`: `opened()` sends every byte of the arguments but the closing brace
 * (the patch string is closed, the call is not), so the candidate is the whole patch.
 */
function patched(patch: string) {
  const id = ++invocation;
  const args = { target: { kind: "project" }, patch };
  return {
    opened() {
      agent.notify({ phase: "start", toolName: "apply_patch" }, id);
      agent.notify({ phase: "delta", delta: JSON.stringify(args).slice(0, -1) }, id);
    },
    async call() {
      agent.notify({ phase: "delta", delta: "}" }, id);
      agent.notify({ phase: "arguments-end" }, id);
      return agent.call("apply_patch", args, id);
    },
    settled: () => agent.notify({ phase: "settled" }, id),
    cancel: () => agent.notify({ phase: "cancel" }, id),
  };
}

/** A patch replacing each `[old, new]` line pair of `file`, one hunk per pair. */
const updateFile = (file: string, pairs: readonly (readonly [string, string])[]) =>
  `*** Update File: ${file}\n` +
  pairs
    .map(
      ([from, to]) =>
        `@@\n-${from}\n${to
          .split("\n")
          .map((line) => `+${line}`)
          .join("\n")}\n`,
    )
    .join("");
const addFile = (file: string, source: string) =>
  `*** Add File: ${file}\n${source
    .trimEnd()
    .split("\n")
    .map((line) => `+${line}`)
    .join("\n")}\n`;
const patchOf = (...parts: string[]) => `*** Begin Patch\n${parts.join("")}*** End Patch\n`;

/**
 * The title, the nav's task link, the CollectionPage heading, `#books` and `#mark-url`, every time
 * any changes, from now on.
 */
async function observe(): Promise<void> {
  await page.evaluate(() => {
    type Row = {
      title: string | null;
      tasks: number;
      heading: string | null;
      books: boolean;
      marks: boolean;
    };
    const seen: Row[] = [];
    const scope = window as unknown as { __seen: Row[]; __observer?: MutationObserver };
    scope.__observer?.disconnect();
    scope.__seen = seen;
    const read = (): Row => ({
      title: document.querySelector("#title")?.textContent ?? null,
      tasks: document.querySelectorAll('a[href="/tasks"]').length,
      heading: document.querySelector("main.max-w-screen-2xl h1")?.textContent ?? null,
      books: document.querySelector("#books") !== null,
      marks: document.querySelector("#mark-url") !== null,
    });
    let last = JSON.stringify(read());
    scope.__observer = new MutationObserver(() => {
      const now = read();
      const key = JSON.stringify(now);
      if (key === last) return;
      last = key;
      seen.push(now);
    });
    scope.__observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
}
const seen = () =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __seen: {
            title: string | null;
            tasks: number;
            heading: string | null;
            books: boolean;
            marks: boolean;
          }[];
        }
      ).__seen,
  );

/** What the service counted, the runtime's preview notes and the page's diagnostics, for a failure. */
async function state(): Promise<string> {
  const shown = await page
    .locator("output[data-project-diagnostic]")
    .allTextContents()
    .catch(() => []);
  return JSON.stringify({
    counts,
    previewNotes,
    browserDiagnostics,
    shown,
    path: await path().catch(() => null),
  });
}
/** Polls `read` until it equals `expected`, failing with {@link state}. */
async function until<T>(read: () => Promise<T>, expected: T, timeout = 60_000): Promise<void> {
  try {
    await expect.poll(read, { timeout }).toEqual(expected);
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await state()}`, { cause: error });
  }
}

/** Expects a saved result and waits until the page serves its release. */
async function released(result: unknown): Promise<void> {
  expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
}

it("journey A: a streamed application_write's CRUD paints its nav, list and page before the call ends; page writes refuse meanwhile; the save commits the preview", async () => {
  fixture = await lifecycleFixture(
    {
      "src/app.css": '@import "tailwindcss";\n',
      "src/app.tsx": APP,
      "src/router.ts": ROUTER,
      "src/routes/index.tsx": HOME,
      "src/server/notes.ts": NOTES,
      "src/server/probe.ts": probeSource("saved"),
    },
    {
      delivery: { ssr: false },
      routing: { directory: "src/routes", pages: "files" },
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      agent: { protocols: ["patch"] },
    },
    [],
    { builtCatalog: true },
  );
  host = await observeChildWorkCounters("server-host.");
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "source-preview")
      previewNotes.push(event.message);
  });
  lane = await startRuntime(fixture, {
    activity,
    onHostProcessCreated: (processId) => hostProcesses.push(processId),
  });
  await waitForServed(lane, seq);
  agent = await openAgent(fixture.project);
  // The saved list of `note`: it links the catalog library and gives the saved server its reads.
  await released(
    await agent.call(
      "application_write",
      {
        operations: [
          {
            kind: "instance.create",
            template: { library: "RecordList" },
            fills: {
              collection: literal("note"),
              titleField: { kind: "field-path", path: ["body"] },
              presentation: literal("table"),
              emptyText: literal("No notes yet"),
            },
            placement: HOME_JSX,
          },
        ],
      },
      ++invocation,
    ),
  );
  const read = await agent.call(
    "application_read",
    { node: "decl:routes/index#Home", elements: true },
    ++invocation,
  );
  const title = (read.elements as readonly { head: { tag?: string }; address: string }[]).find(
    (site) => site.head.tag === "h1",
  )!.address;

  // A0: the saved page.
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(lane.runtime.browserUrl);
  await expect.poll(titleOf, { timeout: 60_000 }).toBe("Saved title");
  await expect.poll(() => page.getByText("No notes yet").count(), { timeout: 30_000 }).toBe(1);
  await page.locator("#count").click();
  await expect.poll(() => text("#count")).toBe("Count 1");
  await page.locator("#add-note").click();
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toBe("saved");
  await expect.poll(() => page.getByText("a note").count(), { timeout: 30_000 }).toBe(1);
  expect(tables()["note"]).toBe(1);
  // The linked catalog's sheet already holds the CollectionPage's classes.
  expect(await hasRule(".max-w-screen-2xl")).toBe(true);
  const sheets = await page.evaluate(() => document.adoptedStyleSheets.length);
  const before = await durable();
  const hostBefore = await hostCounts();
  const hostDelta = async () => {
    const now = await hostCounts();
    return (name: string) =>
      (now[`server-host.${name}`] ?? 0) - (hostBefore[`server-host.${name}`] ?? 0);
  };

  const call = streamed([
    crud("tasks"),
    {
      kind: "instance.create",
      template: { library: "RecordList" },
      fills: {
        collection: literal("tasks"),
        titleField: { kind: "field-path", path: ["title"] },
        presentation: literal("table"),
        emptyText: literal("No tasks yet"),
      },
      placement: HOME_JSX,
    },
    { kind: "jsx.content.set", target: title, content: { kind: "text", text: "Streamed title" } },
  ]);
  call.start();
  // A1: the CRUD's server applies provisionally, then its nav and list page paint, and the page
  // follows the stream to that page (`/tasks` is static). The person goes back home, which stops
  // following for the call; Home mounts again, so its count starts over, and its list shows the
  // saved note once its read answers.
  await call.through(0);
  await until(path, "/tasks");
  await until(() => text("main.max-w-screen-2xl h1"), "Tasks");
  expect(await page.locator("[data-agent-follow]").textContent()).toContain("/tasks");
  expect(await navLink("/tasks").textContent()).toBe("Tasks");
  // The host child writes its counters on an interval.
  await until(async () => (await hostDelta())("preview.applied"), 1);
  await navLink("/").first().click();
  await until(titleOf, "Saved title");
  expect(await page.locator("[data-agent-follow]").count()).toBe(0);
  expect(await text("#count")).toBe("Count 0");
  await until(() => page.getByText("a note").count(), 1);
  expect(await durable()).toEqual(before);
  expect(tables()).not.toHaveProperty("tasks");

  // A2: a write from the page refuses with the preview's message; nothing is written.
  await page.locator("#add-note").click();
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toContain(PREVIEW_REFUSAL);
  expect(await text("#note-result")).toContain("KST_PREVIEW_BLOCKS_DATA_ACCESS");
  expect(tables()["note"]).toBe(1);

  // A3: the next prefix replaces the applied server; the tasks list's empty state paints.
  await call.through(1);
  await until(() => page.getByText("No tasks yet").count(), 1);
  await until(async () => (await hostDelta())("preview.applied"), 2);
  expect((await hostDelta())("preview.aborted")).toBe(1);

  // A4: a client-only prefix: the host already runs its server, which stays applied.
  await call.through(2);
  await until(titleOf, "Streamed title");
  await until(async () => (await hostDelta())("preview.current"), 1);
  expect((await hostDelta())("preview.applied")).toBe(2);

  // A5: the previewed list page renders on navigation, styled by the candidate's sheet.
  await page.evaluate(() => {
    (window as unknown as { __document: boolean }).__document = true;
  });
  await navLink("/tasks").click();
  await expect.poll(path, { timeout: 30_000 }).toBe("/tasks");
  await until(() => text("main.max-w-screen-2xl h1"), "Tasks");
  expect(
    await page.evaluate(() => (window as unknown as { __document?: boolean }).__document),
  ).toBe(true);
  expect(await collectionStyles()).toEqual({ maxWidth: "1536px", fontWeight: "600" });

  // A6: the save adopts the call's last prefix and commits the applied preview; its release
  // replaces the preview with no flash.
  await observe();
  const adopted = count("call-session.adopted");
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  expect(count("call-session.adopted"), JSON.stringify(counts)).toBe(adopted + 1);
  await expect
    .poll(async () => (await hostDelta())("preview.committed"), { timeout: 30_000 })
    .toBe(1);
  await sleep(500);
  expect(await path()).toBe("/tasks");
  expect(await text("main.max-w-screen-2xl h1")).toBe("Tasks");
  expect(await collectionStyles()).toEqual({ maxWidth: "1536px", fontWeight: "600" });
  // The release updated the page in place over the home page's module-scope action: the document
  // A5 marked is still the page's (an exact reload would replace it).
  expect(
    await page.evaluate(() => (window as unknown as { __document?: boolean }).__document),
  ).toBe(true);
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(sheets);
  expect(
    (await seen()).filter((row) => row.tasks !== 1 || row.heading !== "Tasks"),
    "the release never showed a page without the nav or the list page",
  ).toEqual([]);
  const delta = await hostDelta();
  // No in-place update at activation: the save's record equals the applied one, which commits.
  expect(delta("interpreted-update")).toBe(0);
  expect(delta("preview.aborted")).toBe(1);
  expect(tables()).toHaveProperty("tasks", 0);
  const after = await durable();
  expect(after.accepted.head.seq).toBe(before.accepted.head.seq + 1);
  expect(after.files["src/routes/index.tsx"]).toContain("Streamed title");

  // A7: writes work again.
  await navLink("/").first().click();
  await expect.poll(titleOf, { timeout: 30_000 }).toBe("Streamed title");
  await page.locator("#add-note").click();
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toBe("saved");
  expect(tables()["note"]).toBe(2);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 900_000);

it("journey B: a streamed apply_patch adding a collection, a query and a list paints the list before the call ends; the save commits it", async () => {
  // B0: A's saved page at `/`.
  expect(await titleOf()).toBe("Streamed title");
  const before = await durable();
  const hostBefore = await hostCounts();
  const home = before.files["src/routes/index.tsx"];
  const patch = patchOf(
    addFile(
      "src/db/books.ts",
      'import { collection } from "karst/db";\n\nexport const Book = collection("book", { title: { type: "text", required: true } });\n',
    ),
    addFile(
      "src/books.server.ts",
      'import { GET } from "@solidjs/web/server-functions";\n' +
        'import { find } from "karst/db";\n\n' +
        "export const listBooks = GET(async () => {\n" +
        '  "use server";\n' +
        '  return find({ collection: "book", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });\n' +
        "});\n",
    ),
    updateFile("src/routes/index.tsx", [
      [
        'import { createSignal } from "solid-js";',
        'import { createMemo, createSignal } from "solid-js";\nimport { listBooks } from "../books.server";',
      ],
      [
        "  let reads = 0;",
        '  const books = query(listBooks, "books");\n  const bookList = createMemo(() => books());\n  let reads = 0;',
      ],
      [
        '    <h1 id="title">Streamed title</h1>',
        '    <h1 id="title">Streamed title</h1>\n    <ul id="books">{(bookList() ?? []).map((book) => <li>{book.title}</li>)}</ul>',
      ],
    ]),
  );
  expect(home).toContain('import { createSignal } from "solid-js";');
  await observe();
  // B1: the candidate at the patch string's close applies its server, then paints the list.
  const call = patched(patch);
  call.opened();
  await until(() => page.locator("#books").count(), 1);
  expect(await page.locator("#books li").count()).toBe(0);
  await until(
    async () => (await hostCounts())["server-host.preview.applied"],
    (hostBefore["server-host.preview.applied"] ?? 0) + 1,
  );
  expect(await durable()).toEqual(before);
  expect(tables()).not.toHaveProperty("book");

  // B2: a write from the page refuses with the preview's message.
  await page.locator("#add-note").click();
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toContain(PREVIEW_REFUSAL);
  expect(tables()["note"]).toBe(2);

  // B3: the save; the release replaces the preview with no flash.
  const result = await call.call();
  call.settled();
  await released(result);
  await expect
    .poll(async () => (await hostCounts())["server-host.preview.committed"], { timeout: 30_000 })
    .toBe((hostBefore["server-host.preview.committed"] ?? 0) + 1);
  await sleep(500);
  expect(await page.locator("#books").count()).toBe(1);
  expect((await seen()).filter((row) => !row.books)).toEqual([]);
  expect(tables()).toHaveProperty("book", 0);
  await page.locator("#add-note").click();
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toBe("saved");
  expect(tables()["note"]).toBe(3);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

it("a cancel after the page followed to a previewed CRUD page and the person chose to stay shows the saved not-found page and aborts the server", async () => {
  const before = await durable();
  const aborted = await hostCount("preview.aborted");
  await keepSheets();
  const call = streamed([crud("authors")]);
  call.start();
  await call.through(0);
  await until(() => navLink("/authors").count(), 1);
  // The page follows the stream to the new page; Stay here keeps it there past the cancel.
  await until(path, "/authors");
  await expect.poll(() => text("main.max-w-screen-2xl h1"), { timeout: 30_000 }).toBe("Authors");
  await page.locator("[data-agent-follow] button").click();
  expect(await page.locator("[data-agent-follow]").count()).toBe(0);
  call.cancel();
  await expect
    .poll(() => page.locator("[data-karst-not-found]").count(), { timeout: 60_000 })
    .toBe(1);
  expect(await text("[data-karst-not-found]")).toContain("/authors");
  expect(await path()).toBe("/authors");
  expect(await navLink("/authors").count()).toBe(0);
  expect(await navLink("/tasks").count()).toBe(1);
  await expect.poll(() => hostCount("preview.aborted"), { timeout: 30_000 }).toBe(aborted + 1);
  // The saved sheets, exactly: the candidate's sheet is no longer adopted.
  expect(await sameSheets()).toBe(true);
  expect(await durable()).toEqual(before);
  expect(tables()).not.toHaveProperty("authors");
  await navLink("/").first().click();
  await expect.poll(titleOf, { timeout: 30_000 }).toBe("Streamed title");
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a body edit of a saved server function: the page's call runs the candidate's body through the preview's views, and the saved body after the cancel", async () => {
  await page.locator("#probe").click();
  await expect.poll(() => text("#probe-result"), { timeout: 30_000 }).toBe("saved 3");
  const installs = (await host!.marks("server-host.worker-install")).length;
  const applies = (await host!.marks("server-host.preview.apply")).length;
  const call = patched(
    patchOf(
      updateFile("src/server/probe.ts", [
        ['  return "saved " + rows.length;', '  return "preview " + rows.length;'],
      ]),
    ),
  );
  call.opened();
  await expect
    .poll(async () => (await host!.marks("server-host.preview.apply")).length, { timeout: 60_000 })
    .toBe(applies + 1);
  const apply = (await host!.marks("server-host.preview.apply"))[applies]!;
  // The page's call reaches the provisional image (no KST_SERVER_OPERATION_INPUT_REFUSED) and reads the saved rows.
  await expect
    .poll(
      async () => {
        await page.locator("#probe").click();
        return text("#probe-result");
      },
      { timeout: 30_000, interval: 500 },
    )
    .toBe("preview 3");
  call.cancel();
  // Earlier cases aborted previews on this host too, and the host child writes its marks on an
  // interval: wait for this preview's own abort.
  const abortOf = async () =>
    (await host!.marks("server-host.preview.abort")).find((mark) => mark.imageId === apply.imageId);
  await expect.poll(abortOf, { timeout: 30_000 }).toBeDefined();
  await expect
    .poll(
      async () => {
        await page.locator("#probe").click();
        return text("#probe-result");
      },
      { timeout: 30_000, interval: 500 },
    )
    .toBe("saved 3");
  // The preview ran on the served generation: its apply and abort name its instance, and no
  // Worker was installed for it.
  const abort = (await abortOf())!;
  expect(apply.instanceId).toEqual(expect.any(String));
  expect(abort.instanceId).toBe(apply.instanceId);
  expect((await host!.marks("server-host.worker-install")).length).toBe(installs);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a collection-only call previews its server, and its save commits that preview with the schema applied in place", async () => {
  const schema = await hostCount("schema-update.applied");
  const applied = await hostCount("preview.applied");
  const committed = await hostCount("preview.committed");
  const installs = (await host!.marks("server-host.worker-install")).length;
  const call = streamed([
    {
      kind: "collection.create",
      name: "tag",
      fields: [{ name: "label", type: "text", required: true }],
      path: "src/server/tags.ts",
    },
  ]);
  call.start();
  await call.through(0);
  // A new collection changes the server execution: the host applies it before the page's preview.
  await until(() => hostCount("preview.applied"), applied + 1);
  const apply = (await host!.marks("server-host.preview.apply")).at(-1)!;
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => hostCount("preview.committed"), committed + 1);
  expect(await hostCount("schema-update.applied")).toBe(schema + 1);
  // The save's prepare reports the update in place on the preview's instance: no new Worker.
  expect((await host!.marks("server-host.worker-install")).slice(installs)).toEqual([
    expect.objectContaining({ disposition: "updated", instanceId: apply.instanceId }),
  ]);
  expect(tables()).toHaveProperty("tag", 0);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a host lost during an applied preview ends it: the page reverts, and the recovered host serves the saved body", async () => {
  const reverted = count("preview.reverted");
  const applied = await hostCount("preview.applied");
  const call = patched(
    patchOf(
      updateFile("src/server/probe.ts", [
        ['  return "saved " + rows.length;', '  return "lost " + rows.length;'],
      ]),
      updateFile("src/routes/index.tsx", [
        ['    <h1 id="title">Streamed title</h1>', '    <h1 id="title">Lost title</h1>'],
      ]),
    ),
  );
  call.opened();
  await until(titleOf, "Lost title");
  await until(() => hostCount("preview.applied"), applied + 1);
  const hosts = hostProcesses.length;
  process.kill(hostProcesses.at(-1)!, "SIGKILL");
  await expect.poll(titleOf, { timeout: 60_000 }).toBe("Streamed title");
  expect(count("preview.reverted")).toBeGreaterThan(reverted);
  await expect.poll(() => hostProcesses.length, { timeout: 60_000 }).toBe(hosts + 1);
  await expect
    .poll(
      async () => {
        await page.locator("#probe").click();
        return text("#probe-result");
      },
      { timeout: 60_000, interval: 1_000 },
    )
    .toBe("saved 3");
  call.cancel();
  expect(await durable()).toMatchObject({ accepted: { head: { seq: seq } } });
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a required field added to a populated collection asks in Helm during the preview; the person's set-value shows in the page and carries to the save", async () => {
  // From here the agent's calls claim a Helm conversation as their Pi (its id is the attachment
  // key), so a misfit the save would list asks on the call's conversation.
  agent.close();
  chat = await openHelmConversation(lane.runtime.browserUrl);
  const conversation = chat;
  agent = await openAgent(fixture.project, { client: "pi", key: conversation.id });
  await until(probed, "saved 3", 30_000);
  const before = await durable();
  const applied = await hostCount("preview.applied");
  expect(tables()["note"]).toBe(3);
  const call = patched(
    patchOf(
      updateFile("src/server/notes.ts", [
        [
          'export const Note = collection("note", { body: { type: "text" } });',
          'export const Note = collection("note", { body: { type: "text" }, topic: { type: "text", required: true } });',
        ],
        [
          '  await create({ collection: "note", data: { body }, select: { id: true } });',
          '  await create({ collection: "note", data: { body, topic: "general" }, select: { id: true } });',
        ],
      ]),
      updateFile("src/server/probe.ts", [
        [
          '  const rows = await find({ collection: "note", select: { id: true }, limit: null });',
          '  const rows = await find({ collection: "note", select: { id: true, topic: true }, limit: null });',
        ],
        [
          '  return "saved " + rows.length;',
          '  return "topics " + rows.map((row) => row.topic).join(",");',
        ],
      ]),
    ),
  );
  // The candidate's `topic` has no default and `note` holds 3 rows: the save would list a misfit,
  // so the preview holds and the call's tool row asks.
  call.opened();
  await expect.poll(() => conversation.previewQuestions().length, { timeout: 60_000 }).toBe(1);
  const [question] = conversation.previewQuestions();
  expect(question).toMatchObject({
    kind: "preview",
    sessionId: conversation.id,
    toolCallId: expect.stringMatching(/^call-/u),
    shape: {
      misfits: [
        expect.objectContaining({
          kind: "not-null",
          entity: "note",
          field: "topic",
          rows: 3,
          options: expect.arrayContaining([
            expect.objectContaining({ action: "set-value", input: "string" }),
          ]),
        }),
      ],
      prefilledChoices: {},
    },
  });
  expect(question!.admission).toBeUndefined();
  const misfit = (question!.shape as { misfits: readonly { id: string }[] }).misfits[0]!.id;
  // Held: no server applies, and the page's call still runs the saved body.
  await sleep(500);
  expect(await hostCount("preview.applied")).toBe(applied);
  await until(probed, "saved 3", 30_000);

  // The person sets every existing row's topic: the candidate applies with that row rule, and the
  // page's call reads the candidate's view of `note` before the call ends.
  const answered = await conversation.answer(question!.questionId, {
    choices: { [misfit]: { action: "set-value", value: "general" } },
  });
  expect(answered, JSON.stringify(answered)).toMatchObject({
    ok: true,
    command: "answer_preview",
    data: { status: "taken" },
  });
  await until(() => hostCount("preview.applied"), applied + 1);
  await until(probed, "topics general,general,general", 30_000);
  expect(conversation.previewQuestions()).toEqual([]);
  expect(await durable()).toEqual(before);
  expect(columns("note")).not.toContain("topic");
  expect(pageErrors).toEqual([]);

  // The save carries the choice: saved with KST_PREVIEW_ANSWERS_AT_SAVE `applied` recording it, nothing asked again.
  const result = await call.call();
  call.settled();
  expect(result.diagnostics, JSON.stringify(result)).toEqual([
    expect.objectContaining({
      code: "KST_PREVIEW_ANSWERS_AT_SAVE",
      repair: expect.objectContaining({
        params: expect.objectContaining({
          reason: "applied",
          choices: { [misfit]: { action: "set-value", value: "general" } },
        }),
      }),
    }),
  ]);
  await released(result);
  expect(conversation.previewQuestions()).toEqual([]);
  expect(columns("note")).toContain("topic");
  // The saved page writes under the saved shape, and its next read is the saved table's.
  await page.locator("#add-note").click();
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toBe("saved");
  await until(probed, "topics general,general,general,general", 30_000);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

/** A page whose module declares a client Router action at load. */
const MARKS = `import { action } from "@solidjs/router";

const mark = action(async (label: string) => label, "mark");

export default function Marks() {
  return <main>
    <h1>Marks</h1>
    <p id="mark-url">{mark.url}</p>
  </main>;
}
`;
const MARK = "https://action/mark";

it("a streamed page add whose module declares a module-scope action paints; a cancel restores the saved action registry; the save commits in place", async () => {
  const before = await durable();
  const notes = tables()["note"]!;
  await keepRegistry();
  const saved = (await registry()).urls;
  // The home page's add-note action registered at load.
  expect(saved.length).toBeGreaterThan(0);
  expect(saved).not.toContain(MARK);
  await page.evaluate(() => {
    (window as unknown as { __marks: boolean }).__marks = true;
  });
  const patch = patchOf(addFile("src/routes/marks.tsx", MARKS));
  const notFound = () => page.locator("[data-karst-not-found]").count();

  // M1: the candidate's page paints at its path before the call ends, its action registered.
  await visit("/marks");
  await until(notFound, 1);
  const first = patched(patch);
  first.opened();
  await until(() => page.locator("#mark-url").count(), 1);
  expect(await text("#mark-url")).toBe(MARK);
  expect(await registry()).toEqual({ urls: [...saved, MARK].sort(), kept: true });
  expect(await durable()).toEqual(before);

  // M2: a cancel restores the saved registry exactly; the home page's action posts to the saved
  // function.
  first.cancel();
  await until(notFound, 1);
  expect(await registry()).toEqual({ urls: saved, kept: true });
  await navLink("/").first().click();
  await expect.poll(titleOf, { timeout: 30_000 }).toBe("Streamed title");
  await page.locator("#add-note").click();
  // The home page mounted anew, so its result starts empty.
  await expect.poll(() => text("#note-result"), { timeout: 30_000 }).toBe("saved");
  expect(tables()["note"]).toBe(notes + 1);

  // M3: the same page streamed again and saved: the release commits it in place, with no flash.
  await visit("/marks");
  await until(notFound, 1);
  const second = patched(patch);
  second.opened();
  await until(() => page.locator("#mark-url").count(), 1);
  await observe();
  const result = await second.call();
  second.settled();
  await released(result);
  await sleep(500);
  expect(await text("#mark-url")).toBe(MARK);
  expect((await seen()).filter((row) => !row.marks)).toEqual([]);
  expect(
    await page.evaluate(() => (window as unknown as { __marks?: boolean }).__marks),
    "the release kept the document",
  ).toBe(true);
  expect(await registry()).toEqual({ urls: [...saved, MARK].sort(), kept: true });
  const after = await durable();
  expect(after.accepted.head.seq).toBe(before.accepted.head.seq + 1);
  expect(await readFile(join(fixture.project.root, "src/routes/marks.tsx"), "utf8")).toContain(
    'action(async (label: string) => label, "mark")',
  );
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

/** A form page that builds its valibot schema at module scope, as the catalog's guidance writes it. */
const CONTACT = `import { createForm, Form, FormischField, FormTextField, v } from "karst/catalog";

const requiredText = v.pipe(v.string(), v.trim(), v.nonEmpty("This field is required."));
const Schema = v.object({ name: requiredText, email: v.pipe(v.string(), v.email("Enter a valid email.")) });

export default function Contact() {
  const form = createForm({ schema: Schema });
  return <main>
    <h1 id="contact-title">Contact</h1>
    <Form of={form} onSubmit={() => {}}>
      <FormischField of={form} path={["name"]}>{(field) => <FormTextField field={field} label="Name" />}</FormischField>
    </Form>
  </main>;
}
`;

it("a streamed page add whose module declares a module-scope valibot schema and a createForm paints before the call ends; a cancel restores the saved page; the save commits in place", async () => {
  const before = await durable();
  await page.evaluate(() => {
    (window as unknown as { __contact: boolean }).__contact = true;
  });
  const patch = patchOf(addFile("src/routes/contact.tsx", CONTACT));
  const notFound = () => page.locator("[data-karst-not-found]").count();
  const form = () => page.locator("main input").count();

  // F1: the candidate's page paints at its path before the call ends, its form mounted.
  await visit("/contact");
  await until(notFound, 1);
  const first = patched(patch);
  first.opened();
  await until(form, 1);
  expect(await text("#contact-title")).toBe("Contact");
  expect(await durable()).toEqual(before);

  // F2: a cancel restores the saved page, which has no such path.
  first.cancel();
  await until(notFound, 1);
  expect(await form()).toBe(0);

  // F3: the same page streamed again and saved: the release commits it in place, with no flash.
  const second = patched(patch);
  second.opened();
  await until(form, 1);
  await page.evaluate(() => {
    const scope = window as unknown as { __formGone: boolean; __formObserver?: MutationObserver };
    scope.__formGone = false;
    scope.__formObserver = new MutationObserver(() => {
      if (document.querySelector("main input") === null) scope.__formGone = true;
    });
    scope.__formObserver.observe(document.body, { subtree: true, childList: true });
  });
  const result = await second.call();
  second.settled();
  await released(result);
  await sleep(500);
  expect(await form()).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __formGone: boolean }).__formGone)).toBe(
    false,
  );
  expect(
    await page.evaluate(() => (window as unknown as { __contact?: boolean }).__contact),
    "the release kept the document",
  ).toBe(true);
  expect((await durable()).accepted.head.seq).toBe(before.accepted.head.seq + 1);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

it("on the empty starter a streamed source_edit adding the first collection, a query and the list paints the empty list before the call ends; a page write refuses KST_PREVIEW_BLOCKS_DATA_ACCESS meanwhile; the save commits the preview in the same host", async () => {
  // A stack of its own: the unmodified `empty` starter (no collection, server function or record),
  // so the save of its first server has no Worker to update in place.
  agent?.close();
  chat?.close();
  chat = undefined;
  await page?.close();
  await cleanupLifecycle();
  pageErrors.length = 0;
  previewNotes.length = 0;
  seq = 0;
  const starter = readStarter("empty", CHECKOUT_STARTERS);
  fixture = await lifecycleFixture(
    Object.fromEntries(starter.files.map((file) => [file.path, file.content])),
    {
      delivery: { ssr: false },
      routing: starter.routing,
      // ESM server previews stay deferred: the provisional generation boots an interpreted record.
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      agent: { protocols: ["patch", "source-edit"] },
    },
  );
  host ??= await observeChildWorkCounters("server-host.");
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "source-preview")
      previewNotes.push(event.message);
    if (event.kind === "browser-diagnostic") {
      browserDiagnostics.push(`${event.diagnostic.code} ${String(event.params["causeCode"])}`);
      const entry = diagnosticLogEntry(event);
      if (entry !== undefined) diagnosticEntries.push(entry);
    }
  });
  lane = await startRuntime(fixture, {
    activity,
    onHostProcessCreated: (processId) => hostProcesses.push(processId),
  });
  await waitForServed(lane, seq);
  agent = await openAgent(fixture.project);
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(lane.runtime.browserUrl);
  await expect.poll(() => page.locator("main.min-h-screen").count(), { timeout: 60_000 }).toBe(1);
  const sqliteFile = join(fixture.project.karstDirectory, "runtime", "sqlite");
  expect(existsSync(sqliteFile)).toBe(false);
  const hosts = hostProcesses.length;
  const before = { ...counts };
  const delta = (name: string) =>
    (counts[`project-service.${name}`] ?? 0) - (before[`project-service.${name}`] ?? 0);
  const hostBefore = await hostCounts();
  const hostDelta = async (name: string) =>
    ((await hostCounts())[`server-host.${name}`] ?? 0) - (hostBefore[`server-host.${name}`] ?? 0);

  const call = streamed(
    [
      {
        kind: "write",
        path: "src/db/tasks.ts",
        source:
          'import { collection } from "karst/db";\n\nexport const Task = collection("tasks", {\n  title: { type: "text", required: true },\n});\n',
      },
      {
        kind: "write",
        path: "src/server/tasks.ts",
        source:
          'import { GET } from "@solidjs/web/server-functions";\n' +
          'import { create, find } from "karst/db";\n\n' +
          "export const listTasks = GET(async () => {\n" +
          '  "use server";\n' +
          '  return find({ collection: "tasks", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });\n' +
          "});\n\n" +
          "export async function countTasks(): Promise<number> {\n" +
          '  "use server";\n' +
          '  return (await find({ collection: "tasks", select: { id: true }, limit: null })).length;\n' +
          "}\n\n" +
          "export async function addTask(title: string): Promise<string> {\n" +
          '  "use server";\n' +
          '  await create({ collection: "tasks", data: { title }, select: { id: true } });\n' +
          "  return title;\n" +
          "}\n",
      },
      {
        kind: "write",
        path: "src/routes/index.tsx",
        source: `import { query } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { addTask, countTasks, listTasks } from "../server/tasks";

export default function Home() {
  const tasks = query(listTasks, "tasks");
  const list = createMemo(() => tasks());
  const [result, setResult] = createSignal("");
  const [counted, setCounted] = createSignal("");
  return <main>
    <ul id="tasks">{(list() ?? []).map((task) => <li>{task.title}</li>)}</ul>
    <p id="tasks-empty">{(list() ?? []).length === 0 ? "No tasks yet" : ""}</p>
    <button id="count-tasks" onClick={async () => {
      try { setCounted((await countTasks()) + " counted"); }
      catch (error) { setCounted(error instanceof Error ? error.message : "failed"); }
    }}>Count tasks</button>
    <output id="tasks-counted">{counted()}</output>
    <button id="add-task" onClick={async () => {
      try { await addTask("first"); setResult("saved"); }
      catch (error) { setResult(error instanceof Error ? error.message : "failed"); }
    }}>Add task</button>
    <output id="task-result">{result()}</output>
  </main>;
}
`,
      },
    ],
    "source_edit",
  );
  call.start();
  // The collection alone moves only the collection generation, with no authored server code on
  // either side: it publishes under the saved server, which the host keeps, and nothing attaches.
  await call.through(0);
  await until(async () => delta("preview-published"), 1);
  expect(
    Object.keys(counts).filter(
      (name) => name.includes(".held.") && counts[name] !== (before[name] ?? 0),
    ),
  ).toEqual([]);
  expect(delta("database-attach.preview")).toBe(0);
  expect(await hostDelta("preview.generation.applied")).toBe(0);
  // The query's file adds the record: the host attaches the database and boots the candidate as a
  // provisional generation.
  await call.through(1);
  await until(() => hostDelta("preview.generation.applied"), 1);
  expect(delta("database-attach.preview")).toBe(1);
  // The page's file closes: its list paints empty from the provisional generation, before the
  // call's arguments end.
  await call.through(2);
  await until(() => text("#tasks-empty"), "No tasks yet");
  expect(await page.locator("#tasks li").count()).toBe(0);
  // A plain call of a read-only function, which no \`query\` wraps, reads through the preview too.
  // The page's file was a partial preview while it streamed; with no fence a click may land on
  // that component just before the complete one replaces it, so the click repeats.
  const answers = new Set<string | null>();
  await until(async () => {
    await page.locator("#count-tasks").click();
    const counted = await text("#tasks-counted");
    answers.add(counted);
    return counted;
  }, "0 counted");
  // Only a click that landed on the partial component answers nothing: no retry passed a refusal.
  expect([...answers].filter((answer) => answer !== "" && answer !== "0 counted")).toEqual([]);
  expect(
    Object.keys(counts).filter((name) => name.includes(".held.database-unprovisioned")),
  ).toEqual([]);
  expect(lane.session.acceptedSnapshot().head.seq).toBe(0);

  // A write from the page refuses with the preview's message; nothing is written.
  await page.locator("#add-task").click();
  await expect.poll(() => text("#task-result"), { timeout: 30_000 }).toContain(PREVIEW_REFUSAL);
  expect(await text("#task-result")).toContain("KST_PREVIEW_BLOCKS_DATA_ACCESS");
  // The page's query wrote its invocation-journal row, the database's first write, which created
  // the file; the collection's table waits for the save.
  expect(existsSync(sqliteFile)).toBe(true);
  expect(tables()).not.toHaveProperty("tasks");
  const booted = await hostCounts();

  // The save: the provisional generation becomes the first server, in the same host process.
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => hostDelta("preview.generation.adopted"), 1);
  expect(hostProcesses.length).toBe(hosts);
  const boots = (all: Record<string, number>) =>
    Object.entries(all).filter(
      ([name]) =>
        name.startsWith("server-host.spare.taken.") ||
        name === "server-host.preview.generation.applied" ||
        name === "server-host.preview.generation.disposed",
    );
  expect(boots(await hostCounts())).toEqual(boots(booted));
  expect(delta("database-attach.save")).toBe(0);
  expect(delta("database-attach.failed")).toBe(0);
  expect(tables()).toHaveProperty("tasks", 0);
  await sleep(500);
  expect(await text("#tasks-empty")).toBe("No tasks yet");

  // Writes work on the adopted generation.
  await page.locator("#add-task").click();
  await expect.poll(() => text("#task-result"), { timeout: 30_000 }).toBe("saved");
  expect(tables()["tasks"]).toBe(1);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

it("while a partial component preview of the open page shows, with the fence off, the page's server write refuses KST_PREVIEW_BLOCKS_DATA_ACCESS and its read runs; after the cancel the write runs", async () => {
  const saved = await readFile(join(fixture.project.root, "src/routes/index.tsx"), "utf8");
  // The page's own component, its last element still arriving: client code only, so the host
  // applies nothing and only the partial preview refuses the write.
  const open = `${saved.slice(0, saved.indexOf("  </main>"))}    <p id="streaming">Stre`;
  const id = ++invocation;
  const args = JSON.stringify({
    target: { kind: "project" },
    files: [{ kind: "write", path: "src/routes/index.tsx", source: open }],
  });
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  agent.notify({ phase: "delta", delta: args.slice(0, -'"}]}'.length) }, id);
  await until(() => page.locator("#streaming").count(), 1);
  // No fence: the page takes the person's click.
  expect(
    await page.locator("#add-task").evaluate((element) => element.closest("[inert]") === null),
  ).toBe(true);
  // The result reads "saved" from the last case until this click answers.
  await page.locator("#add-task").click();
  await expect.poll(() => text("#task-result"), { timeout: 30_000 }).toContain(PREVIEW_REFUSAL);
  expect(await text("#task-result")).toContain("KST_PREVIEW_BLOCKS_DATA_ACCESS");
  expect(tables()["tasks"]).toBe(1);
  await page.locator("#count-tasks").click();
  await until(() => text("#tasks-counted"), "1 counted");

  agent.notify({ phase: "cancel" }, id);
  await until(() => page.locator("#streaming").count(), 0);
  await page.locator("#add-task").click();
  await expect.poll(() => text("#task-result"), { timeout: 30_000 }).toBe("saved");
  expect(tables()["tasks"]).toBe(2);
  // The stack's later cases count from one task: the test's own connection removes this one.
  const database = new DatabaseSync(join(fixture.project.karstDirectory, "runtime", "sqlite"));
  try {
    database.exec('delete from "tasks" where rowid = (select max(rowid) from "tasks")');
  } finally {
    database.close();
  }
  expect(tables()["tasks"]).toBe(1);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

const MOTTO = "sk_test_value_1";
/** How a save reaches running interpreted server code: which of the two is the host's decision. */
const APPLIED_TO_SERVER = [{ outcome: "in-place" }, { outcome: "generation" }];
/** This document: a reload starts another, with another time origin and no mark. */
const documentOf = () =>
  page.evaluate(() => ({
    origin: performance.timeOrigin,
    marked: (window as unknown as { __s4?: boolean }).__s4 === true,
  }));
/** One Secrets save through the gateway, as Helm sends it; no reply holds the secret value. */
async function saveSecret(
  name: string,
  value: string,
  /** Further names saved in the same apply. */
  more: readonly { readonly name: string; readonly value: string }[] = [],
): Promise<SecretsStatusV1["applied"]> {
  const client = await browserClient(lane.runtime.browserUrl);
  const post = async (command: unknown) => {
    const response = await fetch(new URL(SECRETS_COMMANDS_PATH, lane.runtime.browserUrl), {
      method: "POST",
      body: JSON.stringify(command),
      headers: {
        origin: new URL(lane.runtime.browserUrl).origin,
        "content-type": "application/json",
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
      },
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(body).not.toContain(MOTTO);
    return parseSecretsReplyV1(JSON.parse(body)) as SecretsStatusV1;
  };
  const basis = (await post({ kind: "status" })).digest;
  return (await post({ kind: "set", basis, changes: [{ name, value }, ...more] })).applied;
}

it("a Secrets save with the page open: an open live query whose server function reads the variable shows the new value with no database commit, in the same document, host child and signal state", async () => {
  // The stack of the case above: an interpreted server with the `tasks` collection (one row).
  const saved = streamed(
    [
      {
        kind: "write",
        path: "src/server/motto.ts",
        source:
          'import { GET } from "@solidjs/web/server-functions";\n' +
          'import { find } from "karst/db";\n\n' +
          "export const motto = GET(async (): Promise<string> => {\n" +
          '  "use server";\n' +
          '  const rows = await find({ collection: "tasks", select: { id: true }, limit: null });\n' +
          '  return (process.env.APP_S4_MOTTO ?? "no motto") + " / " + rows.length;\n' +
          "});\n",
      },
      {
        kind: "write",
        path: "src/routes/index.tsx",
        source: `import { query } from "@solidjs/router";
import { createMemo, createSignal } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { motto } from "../server/motto";
import { addTask } from "../server/tasks";

const read = withLiveRefresh(query(motto, "motto"));

export default function Home() {
  const shown = createMemo(() => read());
  const [count, setCount] = createSignal(0);
  return <main>
    <p id="site">{import.meta.env.PUBLIC_S4_SITE ?? "no site"}</p>
    <p id="motto">{shown() ?? ""}</p>
    <button id="count" onClick={() => setCount(count() + 1)}>Count {count()}</button>
    <button id="add-task" onClick={() => void addTask("second")}>Add task</button>
  </main>;
}
`,
      },
    ],
    "source_edit",
  );
  saved.start();
  await saved.rest();
  const result = await saved.call();
  saved.settled();
  await released(result);
  await until(() => text("#motto"), "no motto / 1");
  expect(await text("#site")).toBe("no site");
  // The query is open and live: a commit of a row it reads shows without a read of the page's own.
  await page.locator("#add-task").click();
  await until(() => text("#motto"), "no motto / 2");
  await page.locator("#count").click();
  await page.locator("#count").click();
  expect(await text("#count")).toBe("Count 2");
  await page.evaluate(() => {
    (window as unknown as { __s4?: boolean }).__s4 = true;
  });
  const opened = await documentOf();
  const hosts = hostProcesses.length;
  /** The collection's rows and the change facts live refresh reads: no commit moves neither. */
  const committed = () => {
    const { tasks, karst_change_facts: facts } = tables();
    return { tasks, facts };
  };
  const rows = committed();
  const head = lane.session.acceptedSnapshot();

  // A variable the server function reads: the running server code takes it in the same host
  // child (in place, or on a new generation), and the page's open query reads again. Nothing was
  // written to the database.
  expect(APPLIED_TO_SERVER).toContainEqual(await saveSecret("APP_S4_MOTTO", MOTTO));
  await until(() => text("#motto"), `${MOTTO} / 2`);
  expect(committed()).toEqual(rows);
  expect(lane.session.acceptedSnapshot()).toEqual(head);
  expect(hostProcesses.length).toBe(hosts);
  expect(await documentOf()).toEqual(opened);
  expect(await text("#count")).toBe("Count 2");
  expect(await text("#site")).toBe("no site");

  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

it("a Secrets save of a PUBLIC_ value with the page open: the page shows the new value in the same document, a signal keeping its state", async () => {
  // The page of the case above: its document is marked and its counter stands at 2.
  const opened = await documentOf();
  expect(opened.marked).toBe(true);
  expect(await text("#count")).toBe("Count 2");
  expect(await text("#site")).toBe("no site");
  const hosts = hostProcesses.length;
  const head = lane.session.acceptedSnapshot();
  // The served release is promoted again with the value, under a new cursor, in the same service
  // and host child; the page installs the value and updates what reads it in place.
  expect(APPLIED_TO_SERVER).toContainEqual(await saveSecret("PUBLIC_S4_SITE", "Demo"));
  await until(() => text("#site"), "Demo");
  expect(await text("#motto")).toBe(`${MOTTO} / 2`);
  expect(hostProcesses.length).toBe(hosts);
  expect(lane.session.acceptedSnapshot()).toEqual(head);
  expect(await documentOf()).toEqual(opened);
  expect(await text("#count")).toBe("Count 2");
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 600_000);

/** The board's server code: two queries the page reads live, one it reads plainly, and a write. */
const BOARD_SERVER = `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export async function addTask(title: string): Promise<string> {
  "use server";
  await create({ collection: "tasks", data: { title }, select: { id: true } });
  return title;
}

export const titles = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "tasks", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });
  return rows.map((row) => row.title).join(",");
});

export const total = GET(async (): Promise<string> => {
  "use server";
  const rows = await find({ collection: "tasks", select: { id: true }, limit: null });
  return (process.env.APP_S4_TALLY ?? "total") + " " + rows.length;
});
`;
/** Server code no query of the page reaches. */
const STAMP = `export async function stamp(): Promise<string> {
  "use server";
  return "stamp one";
}
`;
const BOARD_PAGE = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { motto } from "../server/motto";
import { addTask, titles, total } from "../server/tasks";

const titled = withLiveRefresh(query(titles, "titles"));
const mottoed = withLiveRefresh(query(motto, "motto"));
const counted = query(total, "total");

export default function Home() {
  const shownTitles = createMemo(() => titled());
  const shownMotto = createMemo(() => mottoed());
  const shownTotal = createMemo(() => counted());
  return <main>
    <h1 id="heading">Board</h1>
    <p id="titles">{shownTitles() ?? ""}</p>
    <p id="motto">{shownMotto() ?? ""}</p>
    <p id="total">{shownTotal() ?? ""}</p>
    <button id="add-task" onClick={() => void addTask("second")}>Add task</button>
  </main>;
}
`;
const SHOWN = ["#titles", "#motto", "#total"] as const;

it("a mixed series of saves, previews, an environment change and another session's writes: after each step the page shows what a cold load shows; a preview's apply and end read no carried list, and a save reads a live list once only when its server code or its answer can change", async () => {
  // The stack of the cases above: `tasks` with two rows, APP_S4_MOTTO set.
  const shownOn = (target: Page) =>
    target.evaluate(
      (selectors) =>
        selectors.map((selector) => document.querySelector(selector)?.textContent ?? ""),
      [...SHOWN],
    );
  /** What a fresh document of the served release shows, once every query has answered. */
  const cold = async (selector?: string): Promise<string[]> => {
    const fresh = await browser!.newPage();
    try {
      await fresh.goto(lane.runtime.browserUrl);
      await expect
        .poll(async () => (await shownOn(fresh)).every((value) => value !== ""), {
          timeout: 60_000,
        })
        .toBe(true);
      return selector === undefined
        ? await shownOn(fresh)
        : [(await fresh.locator(selector).textContent()) ?? ""];
    } finally {
      await fresh.close();
    }
  };
  /** One row written from another session: a page in a browser context of its own. */
  const writeFromAnotherSession = async () => {
    const context = await browser!.newContext();
    try {
      const other = await context.newPage();
      await other.goto(lane.runtime.browserUrl);
      await other.locator("#add-task").click();
      await expect.poll(() => tables()["tasks"], { timeout: 30_000 }).toBe(rows + 1);
      rows += 1;
    } finally {
      await context.close();
    }
  };
  /**
   * The page's `/_server` GETs by Router key name, since `reset`. A live read names its key; the
   * plain query's reads carry none (`unkeyed`).
   */
  let reads: Record<string, number> = {};
  page.on("request", (request) => {
    if (request.method() !== "GET" || !new URL(request.url()).pathname.includes("/_server")) return;
    const key = request.headers()["x-karst-query-key"];
    const name = key === undefined ? "unkeyed" : (/^[a-z]+/u.exec(key)?.[0] ?? key);
    reads[name] = (reads[name] ?? 0) + 1;
  });
  /** Runs one step, then waits until the page shows what a cold load shows and nothing more reads. */
  const step = async (name: string, run: () => Promise<void>) => {
    reads = {};
    const decisions = async () =>
      Object.entries(await hostCounts()).filter(([key]) =>
        /^server-host\.query-binding\.(carried|fenced\.)/u.test(key),
      );
    const before = new Map(await decisions());
    // The page's own work counters for the step: why each read and binding event happened.
    await page.evaluate(() => {
      const counted: Record<string, number> = {};
      (globalThis as { __stepCounts?: Record<string, number> }).__stepCounts = counted;
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string) => {
          if (/^client-runtime\.query-(read|binding)\./u.test(name))
            counted[name] = (counted[name] ?? 0) + 1;
        },
        span: () => undefined,
        mark: () => undefined,
      };
    });
    await run();
    const expected = await cold();
    try {
      await expect.poll(() => shownOn(page), { timeout: 30_000 }).toEqual(expected);
    } catch (error) {
      throw new Error(`${name}: ${(error as Error).message}\n${await state()}`, { cause: error });
    }
    // A fence's read waits for the next update to settle, else 1 s.
    await sleep(2_500);
    expect(await shownOn(page), name).toEqual(expected);
    const counted = { ...reads };
    // The host's carry decisions in the step, for the failure messages and the final log.
    all[`${name} host`] = Object.fromEntries(
      (await decisions())
        .map(
          ([key, value]) =>
            [
              key.slice("server-host.query-binding.".length),
              value - (before.get(key) ?? 0),
            ] as const,
        )
        .filter(([, value]) => value !== 0),
    );
    all[`${name} page`] = await page.evaluate(
      () => (globalThis as { __stepCounts?: Record<string, number> }).__stepCounts ?? {},
    );
    return { live: { titles: counted.titles ?? 0, motto: counted.motto ?? 0 }, counted };
  };
  const save = async (args: Record<string, unknown>, tool = "apply_patch") =>
    released(await agent.call(tool, { target: { kind: "project" }, ...args }, ++invocation));
  let rows = tables()["tasks"]!;
  const all: Record<string, Record<string, number>> = {};

  const board = await step("board saved", () =>
    save(
      {
        files: [
          { kind: "write", path: "src/server/tasks.ts", source: BOARD_SERVER },
          { kind: "write", path: "src/server/stamp.ts", source: STAMP },
          { kind: "write", path: "src/routes/index.tsx", source: BOARD_PAGE },
        ],
      },
      "source_edit",
    ),
  );
  all["board saved"] = board.counted;
  // The plain query's first read goes out in the reveal, under the release's table: it is the
  // switch's read. Each later switch reads it once.
  expect(board.counted.unkeyed).toBe(1);
  expect(rows).toBe(2);
  expect(await shownOn(page)).toEqual(["first,second", `${MOTTO} / 2`, "total 2"]);

  // A new collection, previewed then saved: the apply carries both live lists; the release
  // fences them, and each reads once.
  const collection = await step("new collection", async () => {
    const applied = await hostCount("preview.applied");
    const call = streamed(
      [
        {
          kind: "write",
          path: "src/db/tags.ts",
          source:
            'import { collection } from "karst/db";\n\nexport const Tag = collection("tags", {\n  label: { type: "text", required: true },\n});\n',
        },
      ],
      "source_edit",
    );
    call.start();
    await call.through(0);
    await until(() => hostCount("preview.applied"), applied + 1);
    await sleep(1_000);
    all["new collection applied"] = { ...reads };
    expect(reads.titles ?? 0, "apply").toBe(0);
    expect(reads.motto ?? 0, "apply").toBe(0);
    expect(reads.unkeyed ?? 0, "apply").toBe(1);
    await call.rest();
    const result = await call.call();
    call.settled();
    await released(result);
  });
  all["new collection"] = collection.counted;
  expect(collection.live, JSON.stringify(all)).toEqual({ titles: 1, motto: 1 });
  // One at the apply; the save ends the preview and releases within one pending switch.
  expect(collection.counted.unkeyed).toBe(2);

  await writeFromAnotherSession();
  await until(async () => (await shownOn(page))[1], `${MOTTO} / ${rows}`);

  // A field rename on the listed table moves the titles list's reference id. The release fences
  // both live lists and each reads once: `titles` by its changed source's read, which attaches its
  // binding, `motto` by its fence's.
  const rename = await step("field rename", () =>
    save({
      patch: patchOf(
        updateFile("src/db/tasks.ts", [
          [
            '  title: { type: "text", required: true },',
            '  name: { type: "text", required: true },',
          ],
        ]),
        updateFile("src/server/tasks.ts", [
          [
            '  await create({ collection: "tasks", data: { title }, select: { id: true } });',
            '  await create({ collection: "tasks", data: { name: title }, select: { id: true } });',
          ],
          [
            '  const rows = await find({ collection: "tasks", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });',
            '  const rows = await find({ collection: "tasks", select: { id: true, name: true }, sort: [{ name: "asc" }], limit: null });',
          ],
          [
            '  return rows.map((row) => row.title).join(",");',
            '  return rows.map((row) => row.name).join(",");',
          ],
        ]),
      ),
      fieldRenames: [{ entity: "tasks", from: "title", to: "name" }],
    }),
  );
  all["field rename"] = rename.counted;
  expect(rename.live).toEqual({ titles: 1, motto: 1 });
  expect(rename.counted.unkeyed).toBe(1);

  const body = await step("query body edit", () =>
    save({
      patch: patchOf(
        updateFile("src/server/tasks.ts", [
          [
            '  return rows.map((row) => row.name).join(",");',
            '  return rows.map((row) => row.name).join(" | ");',
          ],
        ]),
      ),
    }),
  );
  all["query body edit"] = body.counted;
  // `titles` reaches the edited body: its read is its changed source's; `motto` was read under
  // the old server record, so the release fences it (`server-code`) and it reads once.
  expect(body.live, JSON.stringify(all)).toEqual({ titles: 1, motto: 1 });
  expect(body.counted.unkeyed).toBe(1);
  expect((await shownOn(page))[0]).toContain(" | ");

  // A client-only edit, previewed then saved: neither switch moves the server side, so the plain
  // query reads nothing, and the host activates nothing, so both live lists are carried: the page
  // sends no `/_server` GET.
  const clientOnly = await step("client-only edit", async () => {
    const call = patched(
      patchOf(
        updateFile("src/routes/index.tsx", [
          ['    <h1 id="heading">Board</h1>', '    <h1 id="heading">Client board</h1>'],
        ]),
      ),
    );
    call.opened();
    await until(() => text("#heading"), "Client board");
    await sleep(1_000);
    all["client-only edit previewed"] = { ...reads };
    expect(reads, "preview").toEqual({});
    const result = await call.call();
    call.settled();
    await released(result);
  });
  all["client-only edit"] = clientOnly.counted;
  expect(clientOnly.counted, JSON.stringify(all)).toEqual({});

  // An environment change, with no edit: the live motto refreshes, and the host's renewed server
  // side reaches the page as the served release under a new cursor, a switch: the plain query,
  // whose server function reads a saved variable, reads once and shows its new value.
  all["environment change"] = (
    await step("environment change", async () => {
      expect(APPLIED_TO_SERVER).toContainEqual(
        await saveSecret("APP_S4_MOTTO", "motto two", [{ name: "APP_S4_TALLY", value: "tally" }]),
      );
      await until(async () => (await shownOn(page))[1], `motto two / ${rows}`);
      await until(async () => (await shownOn(page))[2], `tally ${rows}`);
    })
  ).counted;
  expect(all["environment change"]!.unkeyed ?? 0).toBe(1);

  // Another session's row: the live lists show it at once; the plain query shows it after the
  // next switch reads it.
  await writeFromAnotherSession();
  await until(async () => (await shownOn(page))[1], `motto two / ${rows}`);
  expect((await shownOn(page))[2]).toBe(`tally ${rows - 1}`);

  // A preview applied then reverted, of server code no list reaches: both live lists are carried
  // across the apply and the end and send nothing; the plain query reads at each.
  const reverted = await step("preview applied then reverted", async () => {
    const applied = await hostCount("preview.applied");
    const call = patched(
      patchOf(
        updateFile("src/server/stamp.ts", [['  return "stamp one";', '  return "stamp two";']]),
        updateFile("src/routes/index.tsx", [
          ['    <h1 id="heading">Client board</h1>', '    <h1 id="heading">Preview board</h1>'],
        ]),
      ),
    );
    call.opened();
    await until(() => text("#heading"), "Preview board");
    await until(() => hostCount("preview.applied"), applied + 1);
    call.cancel();
    await until(() => text("#heading"), "Client board");
  });
  all["preview applied then reverted"] = reverted.counted;
  expect(reverted.live, JSON.stringify(all)).toEqual({ titles: 0, motto: 0 });
  expect(reverted.counted.unkeyed).toBe(2);
  expect((await shownOn(page))[2]).toBe(`tally ${rows}`);

  // The page's text is a cold load's.
  expect(await page.locator("main").textContent()).toBe((await cold("main"))[0]);

  // An edit of server code neither list reaches, previewed then saved: the apply carries both
  // live lists, which send nothing; the release runs another interpreted server record than the
  // one their answers were read under, so it fences them (`server-code`) and each reads once,
  // after the update settles.
  const unrelated = await step("unrelated server edit", async () => {
    const applied = await hostCount("preview.applied");
    const call = streamed(
      [
        {
          kind: "write",
          path: "src/server/stamp.ts",
          source: STAMP.replace("stamp one", "stamp three"),
        },
      ],
      "source_edit",
    );
    call.start();
    await call.through(0);
    await until(() => hostCount("preview.applied"), applied + 1);
    await sleep(1_000);
    all["unrelated server edit applied"] = { ...reads };
    expect(reads.titles ?? 0, "apply").toBe(0);
    expect(reads.motto ?? 0, "apply").toBe(0);
    await call.rest();
    const result = await call.call();
    call.settled();
    await released(result);
  });
  all["unrelated server edit"] = unrelated.counted;
  expect(unrelated.live, JSON.stringify(all)).toEqual({ titles: 1, motto: 1 });
  const unrelatedHost = all["unrelated server edit host"] ?? {};
  expect(unrelatedHost["fenced.server-code"], JSON.stringify(all)).toBeGreaterThanOrEqual(2);
  // One at the apply; the save ends the preview and releases within one pending switch.
  expect(unrelated.counted.unkeyed).toBe(2);

  // A saved UI-only edit, with no preview: the release keeps the server side, so the plain query
  // reads nothing, and the host's image does not switch, so both live lists stay bound: the page
  // sends no `/_server` GET.
  const uiOnly = await step("UI-only release", async () => {
    await save({
      patch: patchOf(
        updateFile("src/routes/index.tsx", [
          ['    <h1 id="heading">Client board</h1>', '    <h1 id="heading">Saved board</h1>'],
        ]),
      ),
    });
    await until(() => text("#heading"), "Saved board");
  });
  all["UI-only release"] = uiOnly.counted;
  expect(uiOnly.counted, JSON.stringify(all)).toEqual({});
  expect(all["UI-only release host"], JSON.stringify(all)).toEqual({});
  expect(await page.locator("main").textContent()).toBe((await cold("main"))[0]);
  // Another session's row reaches both lists, live across both releases.
  await writeFromAnotherSession();
  await until(async () => (await shownOn(page))[1], `motto two / ${rows}`);
  expect((await shownOn(page))[0].split(" | ")).toHaveLength(rows);

  // The live lists show a cold load's; the plain query is not live.
  expect((await shownOn(page)).slice(0, 2)).toEqual((await cold()).slice(0, 2));
  console.info(`[mixed-series reads] ${JSON.stringify(all)}`);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 900_000);

/**
 * A server function that only reads `tasks`. `extra` is a separate line so a second preview can
 * change the body with a span the first preview's replacements leave alone.
 */
const LISTED_READ = `import { find } from "karst/db";

export async function listNames(): Promise<string[]> {
  "use server";
  const extra = "";
  const rows = await find({ collection: "tasks", select: { id: true, name: true }, sort: [{ name: "asc" }], limit: null });
  return rows.map((row) => row.name + extra);
}
`;
/** The page loads its rows as the live run's page did: a plain call in the body, no `query`. */
const LISTED_PAGE = `import { createSignal } from "solid-js";
import { listNames } from "../server/listed";

export default function Listed() {
  const [rows, setRows] = createSignal<string[]>([]);
  const [failure, setFailure] = createSignal("");
  const refresh = async () => {
    try { setRows(await listNames()); setFailure(""); }
    catch (error) { setFailure(error instanceof Error ? error.message : "failed"); }
  };
  void refresh();
  return <main>
    <h1 id="listed-title">Listed</h1>
    <p id="listed-step">saved</p>
    <ul id="listed">{rows().map((row) => <li>{row}</li>)}</ul>
    <output id="listed-failure">{failure()}</output>
  </main>;
}
`;

/** Opens the application database read-only for `read`. */
function withDatabase<T>(read: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(join(fixture.project.karstDirectory, "runtime", "sqlite"), {
    readOnly: true,
  });
  try {
    return read(database);
  } finally {
    database.close();
  }
}
/** The invocation journal's terminal kinds of `callable`'s rows after `rowid`, oldest first. */
const journal = (callable: string, after: number) =>
  withDatabase((database) =>
    (
      database
        .prepare(
          `select "terminalKind" as kind from karst_invocation_journal where rowid > ? and instr("callableId", ?) > 0 order by rowid`,
        )
        .all(after, callable) as { kind: string | null }[]
    ).map((row) => row.kind),
  );
/** The journal's last rowid. */
const journalEnd = () =>
  withDatabase(
    (database) =>
      (
        database
          .prepare("select coalesce(max(rowid), 0) as n from karst_invocation_journal")
          .get() as { n: number }
      ).n,
  );

it("a page whose component body calls a read-only server function shows each streamed preview's candidate rows, across a preview replacement, with no rejected call", async () => {
  // The stack of the cases above: `tasks` (field `name`) holds rows before the stream.
  await released(
    await agent.call(
      "source_edit",
      {
        target: { kind: "project" },
        files: [
          { kind: "write", path: "src/server/listed.ts", source: LISTED_READ },
          { kind: "write", path: "src/routes/listed.tsx", source: LISTED_PAGE },
        ],
      },
      ++invocation,
    ),
  );
  const names = withDatabase(
    (database) =>
      database.prepare("select name from tasks order by name").all() as { name: string }[],
  ).map((row) => row.name);
  expect(names.length).toBeGreaterThan(0);
  const listed = () => page.locator("#listed li").allTextContents();
  await visit("/listed");
  await until(listed, names);
  // The `/_server` answers the host refuses from here on. A refusal writes no journal row, and one
  // answered before the candidate's own call leaves `#listed-failure` empty.
  const refused: string[] = [];
  const onResponse = (response: { status(): number; url(): string }): void => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname.startsWith("/_server"))
      refused.push(`${response.status()} ${decodeURIComponent(pathname)}`);
  };
  page.on("response", onResponse);
  const head = lane.session.acceptedSnapshot();
  const start = journalEnd();
  const applied = await hostCount("preview.applied");

  // Preview one adds a field and reads it; preview two adds a collection and reads it too. Each
  // ends on a page edit, which re-runs the page's body; its call can show the new output only
  // through that candidate's views and body.
  const call = streamed(
    [
      {
        kind: "replace",
        path: "src/db/tasks.ts",
        replacements: [
          {
            oldText: '  name: { type: "text", required: true },\n',
            newText:
              '  name: { type: "text", required: true },\n  done: { type: "boolean", required: true, default: false },\n',
          },
        ],
      },
      {
        kind: "replace",
        path: "src/server/listed.ts",
        replacements: [
          {
            oldText: "select: { id: true, name: true }",
            newText: "select: { id: true, name: true, done: true }",
          },
          {
            oldText: "row.name + extra",
            newText: 'row.name + " done=" + String(row.done) + extra',
          },
        ],
      },
      {
        kind: "replace",
        path: "src/routes/listed.tsx",
        replacements: [
          {
            oldText: '<h1 id="listed-title">Listed</h1>',
            newText: '<h1 id="listed-title">Listed one</h1>',
          },
        ],
      },
      {
        kind: "write",
        path: "src/db/labels.ts",
        source:
          'import { collection } from "karst/db";\n\nexport const Label = collection("labels", {\n  text: { type: "text", required: true },\n});\n',
      },
      {
        kind: "replace",
        path: "src/server/listed.ts",
        replacements: [
          {
            oldText: '  const extra = "";',
            newText:
              '  const extra = " labels=" + (await find({ collection: "labels", select: { id: true }, limit: null })).length;',
          },
        ],
      },
      {
        kind: "replace",
        path: "src/routes/listed.tsx",
        replacements: [
          {
            oldText: '<p id="listed-step">saved</p>',
            newText: '<p id="listed-step">two</p>',
          },
        ],
      },
    ],
    "source_edit",
  );
  call.start();
  await call.through(2);
  await until(() => text("#listed-title"), "Listed one");
  await until(
    listed,
    names.map((name) => `${name} done=false`),
  );
  // The host child writes its counters on an interval.
  await expect
    .poll(() => hostCount("preview.applied"), { timeout: 30_000 })
    .toBeGreaterThan(applied);
  const first = await hostCount("preview.applied");
  expect(await text("#listed-failure")).toBe("");
  expect(refused).toEqual([]);
  const one = journal("listNames", start);
  expect(one).toContain("succeeded");
  expect(one).not.toContain("rejected");

  await call.through(5);
  await until(() => text("#listed-step"), "two");
  await until(
    listed,
    names.map((name) => `${name} done=false labels=0`),
  );
  await expect.poll(() => hostCount("preview.applied"), { timeout: 30_000 }).toBeGreaterThan(first);
  expect(await text("#listed-failure")).toBe("");
  // A preview replacing the open one runs no saved body, so no call carries a saved reference.
  expect(refused).toEqual([]);
  const stream = journal("listNames", start);
  expect(stream.slice(one.length)).toContain("succeeded");
  expect(stream).not.toContain("rejected");
  expect(lane.session.acceptedSnapshot()).toEqual(head);
  expect(columns("tasks")).not.toContain("done");
  expect(tables()).not.toHaveProperty("labels");

  // The save commits the applied preview; the release re-runs the page's body, whose call reads
  // the saved tables and succeeds.
  const committed = await hostCount("preview.committed");
  const saving = journalEnd();
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => hostCount("preview.committed"), committed + 1);
  expect(columns("tasks")).toContain("done");
  expect(tables()).toHaveProperty("labels", 0);
  await expect.poll(() => journal("listNames", saving), { timeout: 30_000 }).toContain("succeeded");
  expect(journal("listNames", saving)).not.toContain("rejected");
  expect(await listed()).toEqual(names.map((name) => `${name} done=false labels=0`));
  expect(await text("#listed-failure")).toBe("");
  page.off("response", onResponse);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

/**
 * A file page whose list reads through a server query declared in the component, as the CRUD
 * template writes it; the stream below rewrites it under another component name.
 */
const MENU_SAVED = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { find } from "karst/db";

function MenuList() {
  const load = query(async () => {
    "use server";
    return (await find({ collection: "tasks", select: { id: true }, limit: null })).length;
  }, "menu-saved");
  const rows = createMemo(() => load());
  return <p id="menu-count">{rows()} saved</p>;
}

export default function MenuPage() {
  return <main><h1 id="menu-title">Saved menu</h1><MenuList /></main>;
}
`;
const MENU_REWRITTEN = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { find } from "karst/db";

const count = query(async () => {
  "use server";
  return (await find({ collection: "tasks", select: { id: true }, limit: null })).length;
}, "menu-new");

export default function Menu() {
  const rows = createMemo(() => count());
  return <main><h1 id="menu-title">Menu one</h1><p id="menu-count">{rows()} new</p></main>;
}
`;

it("a streamed write renaming a page's component, followed to that page, paints each partial preview with no saved body between: no call carries the saved query the server preview dropped", async () => {
  await released(
    await agent.call(
      "source_edit",
      {
        target: { kind: "project" },
        files: [{ kind: "write", path: "src/routes/menu.tsx", source: MENU_SAVED }],
      },
      ++invocation,
    ),
  );
  const rows = withDatabase(
    (database) => (database.prepare("select count(*) as n from tasks").get() as { n: number }).n,
  );
  // The page waits elsewhere, past the Router's preload window: the preview's follower opens the
  // menu, so the Router has no fresh answer of the saved query to give.
  await visit("/listed");
  await until(path, "/listed");
  await sleep(6_000);
  const refused: string[] = [];
  const onResponse = (response: { status(): number; url(): string }): void => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname.startsWith("/_server"))
      refused.push(`${response.status()} ${decodeURIComponent(pathname)}`);
  };
  page.on("response", onResponse);
  browserDiagnostics.length = 0;
  const applied = await hostCount("preview.applied");
  const published = count("preview-published");
  const call = streamed(
    [{ kind: "write", path: "src/routes/menu.tsx", source: MENU_REWRITTEN }],
    "source_edit",
  );
  call.start();
  await call.through(0);
  await until(() => text("#menu-title"), "Menu one");
  expect(await path()).toBe("/menu");
  await until(() => text("#menu-count"), `${rows} new`);
  await expect
    .poll(() => hostCount("preview.applied"), { timeout: 30_000 })
    .toBeGreaterThan(applied);
  // The component streamed as partial previews, each replacing the last and adding its slot.
  expect(count("preview-published") - published).toBeGreaterThan(1);
  await sleep(1_000);
  expect(refused).toEqual([]);
  expect(browserDiagnostics).toEqual([]);
  // The save shows the rewritten page.
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => text("#menu-title"), "Menu one");
  await until(() => text("#menu-count"), `${rows} new`);
  page.off("response", onResponse);
  expect(refused).toEqual([]);
  expect(browserDiagnostics).toEqual([]);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a cancel of a streamed write that renamed the open page's component and dropped its query: the reverted page's read of the saved query runs on the saved server, though the server preview's abort comes after the page's revert", async () => {
  await released(
    await agent.call(
      "source_edit",
      {
        target: { kind: "project" },
        files: [{ kind: "write", path: "src/routes/menu.tsx", source: MENU_SAVED }],
      },
      ++invocation,
    ),
  );
  const rows = withDatabase(
    (database) => (database.prepare("select count(*) as n from tasks").get() as { n: number }).n,
  );
  // As in the case above, the page waits elsewhere past the Router's preload window and follows
  // the stream to the menu, so the reverted page has no fresh answer of the saved query.
  await visit("/listed");
  await until(path, "/listed");
  await sleep(6_000);
  const refused: string[] = [];
  const onResponse = (response: { status(): number; url(): string }): void => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname.startsWith("/_server"))
      refused.push(`${response.status()} ${decodeURIComponent(pathname)}`);
  };
  page.on("response", onResponse);
  browserDiagnostics.length = 0;
  const applied = await hostCount("preview.applied");
  const aborted = await hostCount("preview.aborted");
  const call = streamed(
    [{ kind: "write", path: "src/routes/menu.tsx", source: MENU_REWRITTEN }],
    "source_edit",
  );
  call.start();
  await call.through(0);
  await until(() => text("#menu-title"), "Menu one");
  expect(await path()).toBe("/menu");
  await until(() => text("#menu-count"), `${rows} new`);
  await expect
    .poll(() => hostCount("preview.applied"), { timeout: 30_000 })
    .toBeGreaterThan(applied);
  // Stay here keeps the page on the menu past the cancel.
  await page.locator("[data-agent-follow] button").click();
  // The page reverts as the cancel arrives, rendering the saved page, whose list reads the saved
  // query; the server preview's abort is sent after the revert.
  call.cancel();
  await until(() => text("#menu-title"), "Saved menu");
  await until(() => text("#menu-count"), `${rows} saved`);
  expect(await path()).toBe("/menu");
  expect(refused).toEqual([]);
  expect(browserDiagnostics).toEqual([]);
  await expect
    .poll(() => hostCount("preview.aborted"), { timeout: 30_000 })
    .toBeGreaterThan(aborted);
  page.off("response", onResponse);
  expect(refused).toEqual([]);
  expect(browserDiagnostics).toEqual([]);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a streamed write renaming the component of the open page paints its preview on that page, and the save shows the rewritten page there", async () => {
  // The cancel case above leaves the saved menu saved; run alone, this saves it.
  const setup = await agent.call(
    "source_edit",
    {
      target: { kind: "project" },
      files: [{ kind: "write", path: "src/routes/menu.tsx", source: MENU_SAVED }],
    },
    ++invocation,
  );
  if ((setup as { status?: unknown }).status !== "unchanged") await released(setup);
  const rows = withDatabase(
    (database) => (database.prepare("select count(*) as n from tasks").get() as { n: number }).n,
  );
  // The page shows the menu the stream rewrites: the Router's page for /menu is the saved
  // component the candidate no longer declares.
  await visit("/menu");
  await until(() => text("#menu-title"), "Saved menu");
  await until(() => text("#menu-count"), `${rows} saved`);
  const refused: string[] = [];
  const onResponse = (response: { status(): number; url(): string }): void => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname.startsWith("/_server"))
      refused.push(`${response.status()} ${decodeURIComponent(pathname)}`);
  };
  page.on("response", onResponse);
  browserDiagnostics.length = 0;
  const published = count("preview-published");
  const call = streamed(
    [{ kind: "write", path: "src/routes/menu.tsx", source: MENU_REWRITTEN }],
    "source_edit",
  );
  call.start();
  await call.through(0);
  await until(() => text("#menu-title"), "Menu one");
  await until(() => text("#menu-count"), `${rows} new`);
  expect(await path()).toBe("/menu");
  expect(count("preview-published") - published).toBeGreaterThan(1);
  expect(refused).toEqual([]);
  expect(browserDiagnostics).toEqual([]);
  // The save shows the rewritten page in place.
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => text("#menu-title"), "Menu one");
  await until(() => text("#menu-count"), `${rows} new`);
  expect(await path()).toBe("/menu");
  page.off("response", onResponse);
  expect(refused).toEqual([]);
  expect(browserDiagnostics).toEqual([]);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

/** A saved server function that writes a row, and a page that calls it on a click. */
const SEEN = `import { create } from "karst/db";

export async function markSeen(text: string): Promise<string> {
  "use server";
  await create({ collection: "labels", data: { text }, select: { id: true } });
  return text;
}
`;
const SEEN_PAGE = `import { createSignal } from "solid-js";
import { markSeen } from "../server/seen";

export default function Seen() {
  const [state, setState] = createSignal("idle");
  let marks = 0;
  return <main>
    <h1 id="seen-title">Seen</h1>
    <button id="seen-mark" onClick={async () => {
      try { setState("marked " + (await markSeen("by the page")) + " " + String(++marks)); }
      catch (error) { setState(error instanceof Error ? error.message : "failed"); }
    }}>Mark</button>
    <output id="seen-state">{state()}</output>
  </main>;
}
`;
/**
 * A component no page mounts, whose effect writes with the props it is given: once showing the
 * answer, once with nobody handling it. Its cleanup throws.
 */
const SEEN_BADGE = `import { createEffect, createSignal, onCleanup } from "solid-js";
import { markSeen } from "./server/seen";

export function SeenBadge(props: { label: string }) {
  const [state, setState] = createSignal("pending");
  createEffect(
    () => props.label,
    (label) => {
      markSeen(label).then(
        () => setState("written"),
        (error) => setState(error instanceof Error ? error.message : "failed"),
      );
      markSeen(label + " again");
    },
  );
  onCleanup(() => {
    throw new Error("no badge to clean up");
  });
  return <p id="badge-state">{state()}</p>;
}
`;

it("a streamed component whose effect calls a saved server function shows in the overlay and sends nothing: its calls reject in its own instance, unreported, while the page's own call writes", async () => {
  // The stack of the cases above: `labels` (field `text`) is a saved collection.
  await released(
    await agent.call(
      "source_edit",
      {
        target: { kind: "project" },
        files: [
          { kind: "write", path: "src/server/seen.ts", source: SEEN },
          { kind: "write", path: "src/routes/seen.tsx", source: SEEN_PAGE },
        ],
      },
      ++invocation,
    ),
  );
  await visit("/seen");
  await until(() => text("#seen-title"), "Seen");
  const rows = () => tables().labels;
  const before = rows() ?? 0;
  // The saved function writes when the page calls it.
  await page.locator("#seen-mark").click();
  await until(() => text("#seen-state"), "marked by the page 1");
  expect(rows()).toBe(before + 1);

  // Every call the page sends that is not a read, from here on.
  const sent: string[] = [];
  const onRequest = (request: { method(): string; url(): string }): void => {
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET" && pathname.startsWith("/_server")) sent.push(pathname);
  };
  page.on("request", onRequest);
  // What the page's event log would hear: an uncaught error, a rejection nobody handled.
  await page.evaluate(() => {
    const heard: string[] = [];
    (window as unknown as { overlayHeard: string[] }).overlayHeard = heard;
    window.addEventListener("error", (event) => heard.push(`error ${event.message}`));
    window.addEventListener("unhandledrejection", (event) =>
      heard.push(
        `rejection ${String((event.reason as Error | undefined)?.message ?? event.reason)}`,
      ),
    );
  });
  const heard = () =>
    page.evaluate(() => (window as unknown as { overlayHeard: string[] }).overlayHeard);
  const shown = await page.locator("output[data-project-diagnostic]").allTextContents();
  const start = journalEnd();
  const applied = await hostCount("preview.applied");
  const typed = count("preview.focus-props.typed");
  // The file changes no server code: its preview runs against the saved server, which would write.
  const call = streamed(
    [
      { kind: "write", path: "src/seen-badge.tsx", source: SEEN_BADGE },
      {
        kind: "replace",
        path: "src/seen-badge.tsx",
        replacements: [{ oldText: '"pending"', newText: '"waiting"' }],
      },
    ],
    "source_edit",
  );
  call.start();
  await call.through(0);
  // The props are typed after the first paint of the component; the next paint carries them.
  await expect.poll(() => count("preview.focus-props.typed"), { timeout: 60_000 }).toBe(typed + 1);
  await call.through(1);
  const badge = () => page.locator("[data-agent-overlay] #badge-state").allTextContents();
  try {
    await expect
      .poll(badge, { timeout: 60_000 })
      .toEqual(["a preview overlay sends no server operation"]);
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await state()}`, { cause: error });
  }
  // Nothing was sent, so nothing ran and nothing was written.
  expect(sent).toEqual([]);
  expect(journal("markSeen", start)).toEqual([]);
  expect(rows()).toBe(before + 1);
  expect(await hostCount("preview.applied")).toBe(applied);
  // The refusals answered the overlay's calls only: no client diagnostic, no unhandled rejection.
  expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual(shown);
  expect(await heard()).toEqual([]);

  // The page's own call, while the overlay is open over it, is sent and writes. The click is the
  // script's: the page under the panel takes none of the person's.
  await page.evaluate(() => document.querySelector<HTMLElement>("#seen-mark")!.click());
  await until(() => text("#seen-state"), "marked by the page 2");
  expect(rows()).toBe(before + 2);
  expect(sent).toHaveLength(1);
  expect(journal("markSeen", start)).toEqual(["succeeded"]);
  expect(await badge()).toEqual(["a preview overlay sends no server operation"]);

  // The overlay's cleanup throws: the cancel still reverts the preview.
  call.cancel();
  await until(() => page.locator("[data-agent-overlay]").count(), 0);
  await page.locator("#seen-mark").click();
  await until(() => text("#seen-state"), "marked by the page 3");
  expect(rows()).toBe(before + 3);
  expect(await heard()).toEqual([]);
  expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual(shown);
  page.off("request", onRequest);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

/** A file page whose count reads through a module-scope server query that takes no argument. */
const ARITY_SAVED = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { find } from "karst/db";

const counted = query(async () => {
  "use server";
  return String((await find({ collection: "tasks", select: { id: true }, limit: null })).length);
}, "arity-count");

export default function Arity() {
  const rows = createMemo(() => counted());
  return <main><h1 id="arity-title">Arity</h1><p id="arity-count">{rows()} rows</p></main>;
}
`;

it("a streamed replace adding a parameter to a page's query, then passing it at the call site, paints no step whose call breaks the query's arity: no page failure is reported", async () => {
  await released(
    await agent.call(
      "source_edit",
      {
        target: { kind: "project" },
        files: [{ kind: "write", path: "src/routes/arity.tsx", source: ARITY_SAVED }],
      },
      ++invocation,
    ),
  );
  const rows = withDatabase(
    (database) => (database.prepare("select count(*) as n from tasks").get() as { n: number }).n,
  );
  await visit("/arity");
  await until(() => text("#arity-count"), `${rows} rows`);
  browserDiagnostics.length = 0;
  // The declaration's replacement closes before the call site's: the step holding only the first
  // calls a one-parameter query with none, which the transport contract refuses (tuple-arity).
  const call = streamed(
    [
      {
        kind: "replace",
        path: "src/routes/arity.tsx",
        replacements: [
          {
            oldText: "const counted = query(async () => {",
            newText: "const counted = query(async (label: string) => {",
          },
          { oldText: "  return String(", newText: '  return label + " " + String(' },
          { oldText: "createMemo(() => counted())", newText: 'createMemo(() => counted("one"))' },
          {
            oldText: '<h1 id="arity-title">Arity</h1>',
            newText: '<h1 id="arity-title">Arity one</h1>',
          },
        ],
      },
    ],
    "source_edit",
  );
  call.start();
  // The stream stops with the declaration's replacements closed and the call site's not begun, so
  // the step that breaks the query's arity is the call's newest: it has time to prepare and paint.
  await call.throughText('{"oldText":"createMemo');
  await sleep(5_000);
  expect(browserDiagnostics).toEqual([]);
  expect(await text("#arity-title")).toBe("Arity");
  expect(await text("#arity-count")).toBe(`${rows} rows`);
  await call.through(0);
  await until(() => text("#arity-title"), "Arity one");
  await until(() => text("#arity-count"), `one ${rows} rows`);
  await sleep(1_000);
  expect(browserDiagnostics).toEqual([]);
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => text("#arity-title"), "Arity one");
  await until(() => text("#arity-count"), `one ${rows} rows`);
  expect(browserDiagnostics).toEqual([]);
  expect(previewNotes).toEqual([]);
  expect(pageErrors).toEqual([]);
}, 300_000);

it("a streamed step whose page throws after it moved the page's query fails in place and reverts to the saved page in the same document; the next step paints", async () => {
  // The case above leaves the page saved with `counted("one")` over a one-parameter query.
  const rows = withDatabase(
    (database) => (database.prepare("select count(*) as n from tasks").get() as { n: number }).n,
  );
  await visit("/arity");
  await until(() => text("#arity-count"), `one ${rows} rows`);
  const opened = await documentOf();
  browserDiagnostics.length = 0;
  diagnosticEntries.length = 0;
  // Entry 0 moves the query (a second parameter) and ends on a body that throws; entry 1 drops the
  // throw. The failed step reverts with the saved query's row current again: the saved body's read
  // finds it, and the instance keeps running for the next step.
  const call = streamed(
    [
      {
        kind: "replace",
        path: "src/routes/arity.tsx",
        replacements: [
          {
            oldText: "query(async (label: string) => {",
            newText: "query(async (label: string, mark: string) => {",
          },
          {
            oldText: 'return label + " " + String(',
            newText: 'return label + mark + " " + String(',
          },
          { oldText: 'counted("one")', newText: 'counted("two", "!")' },
          {
            oldText: "export default function Arity() {\n",
            newText:
              'export default function Arity() {\n  const fault: boolean = true;\n  if (fault) throw new Error("a step that throws");\n',
          },
        ],
      },
      {
        kind: "replace",
        path: "src/routes/arity.tsx",
        replacements: [
          {
            oldText: '  if (fault) throw new Error("a step that throws");\n',
            newText: "  void fault;\n",
          },
          {
            oldText: '<h1 id="arity-title">Arity one</h1>',
            newText: '<h1 id="arity-title">Arity two</h1>',
          },
        ],
      },
    ],
    "source_edit",
  );
  call.start();
  await call.through(0);
  // The reverted page's read of the saved query waits on the host while the call's server preview
  // stays applied, so the saved page shows only once a later step or the save answers it.
  await expect.poll(() => browserDiagnostics.length, { timeout: 60_000 }).toBeGreaterThan(0);
  await call.through(1);
  await until(() => text("#arity-title"), "Arity two");
  await until(() => text("#arity-count"), `two! ${rows} rows`);
  expect(await documentOf()).toEqual(opened);
  // The throwing step's own failure only: no stopped instance, so no refused later step.
  expect(new Set(browserDiagnostics)).toEqual(new Set(["KST_APP_CLIENT_UPDATE_FAILED undefined"]));
  // The agent's log marks it: it is the unsaved step's failure, not the saved page's.
  expect(diagnosticEntries.length).toBeGreaterThan(0);
  for (const entry of diagnosticEntries)
    expect(entry).toMatchObject({
      kind: "page-failure",
      code: "KST_APP_CLIENT_UPDATE_FAILED",
      component: "src/routes/arity.tsx#Arity",
      preview: true,
    });
  await call.rest();
  const result = await call.call();
  call.settled();
  await released(result);
  await until(() => text("#arity-count"), `two! ${rows} rows`);
  expect(new Set(browserDiagnostics)).toEqual(new Set(["KST_APP_CLIENT_UPDATE_FAILED undefined"]));
  expect(previewNotes).toEqual([]);
  // With no step shown, a failure of saved code is the save's: its entry carries no mark.
  diagnosticEntries.length = 0;
  await released(
    await agent.call(
      "source_edit",
      {
        target: { kind: "project" },
        files: [
          {
            kind: "replace",
            path: "src/routes/arity.tsx",
            replacements: [
              {
                oldText: "  void fault;\n",
                newText: '  if (fault) throw new Error("saved code that throws");\n',
              },
            ],
          },
        ],
      },
      ++invocation,
    ),
  );
  await expect.poll(() => diagnosticEntries.length, { timeout: 60_000 }).toBeGreaterThan(0);
  for (const entry of diagnosticEntries) expect(entry).not.toHaveProperty("preview");
}, 300_000);
