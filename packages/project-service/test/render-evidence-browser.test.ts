/**
 * Render evidence in Chrome ([Render evidence](../../../docs/specs/helm.md#render-evidence)): a saved
 * project write in a conversation answers with `rendered`, what the pages subscribed to that
 * conversation showed of it. One project runtime, the pinned Pi on a scripted model, and one Chrome
 * for the file; each case opens its own tab in a fresh browser context on its own conversation, and
 * reads the `rendered` the model received.
 *
 * Lower layers own the rest: the outcome table, the bounds and the wait on a fake clock
 * (`render-evidence.test.ts`, `helm-session.test.ts`), the result's framing and the server-failure
 * merge on a fake surface (`render-evidence-result.test.ts`), the page's report on a fake transport
 * (`browser-shell/test/project-render-report.test.ts`). This file asserts what only a real page
 * shows: its mounted module paths against the save's paths in each write tool's form, its failure
 * report racing the save's result, a server function failing or throwing on its read, a reload's
 * replacement answering, that a closed tab or a held delivery adds no wait, and that a page busy
 * across a save reports its busy time with the late install.
 *
 * Under `KARST_RECORD_MEASUREMENTS=1` each case prints a `RENDER_EVIDENCE` line with its timings and
 * bytes (plan S7), and two measurement cases run: a table of 1,000 row components, on this project
 * and on a server-rendered one (its own runtime, started after this one closes).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { Page } from "playwright";

import { createProjectActivityBus, type ProjectActivityEventV1 } from "../src/activity.js";
import { RENDER_EVIDENCE_WAIT_MS } from "../src/render-evidence.js";
import {
  cleanupLifecycle,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";
import {
  chromium,
  cleanupSurfaces,
  deferred,
  embeddedPanel,
  ensureConversation,
  failFastOn,
  openTab,
  PANEL,
  poll,
  sendIn,
  sendPrompt,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  untilChatReply,
  untilComposer,
  untilReply,
  type ConversationProvider,
  type Deferred,
  type PwBrowser,
  type ScriptStep,
  type Tab,
} from "./helpers/program-surfaces.js";

type Json = Record<string, any>;

const MEASURE = process.env.KARST_RECORD_MEASUREMENTS === "1";

// ---- the project ----

const CSS = '@import "tailwindcss";\n';
const APP = `import "./App.css";
import { createRouter } from "@solidjs/router";
import { ChatPage } from "./chat-page";
import { Home } from "./home";
import { Other } from "./other";
import { Table } from "./table";
const Router = createRouter({
  routes: [
    { path: "/", component: Home },
    { path: "/other", component: Other },
    { path: "/chat", component: ChatPage },
    { path: "/table", component: Table },
  ],
});
export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
const HOME = `import { Board } from "./board";
import { Model } from "./model";
export function Home() {
  return <main><h1 id="title">Home</h1><p id="model">{new Model().label}</p><Board /><input id="memo" aria-label="Memo" /></main>;
}
`;
/** Throws in the interpreter (KST_INTERPRETED_FORM_UNSUPPORTED); the cast passes the gate. */
const THROW = "  const v = undefined as unknown as () => void;\n  v();\n";
const board = (text: string, body = "") =>
  `export function Board() {\n${body}  return <p id="board">${text}</p>;\n}\n`;
/** A Board whose render reads the server function `stats` (a Router query). */
const BOARD_READS = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { stats } from "./server/stats";
const read = query(stats, "stats");
export function Board() {
  const value = createMemo(() => read());
  return <p id="board">Board {value()}</p>;
}
`;
/** A Board whose render awaits the server function `stats` directly, with no Router query. */
const BOARD_CALLS = `import { createMemo } from "solid-js";
import { stats } from "./server/stats";
export function Board() {
  const value = createMemo(() => stats());
  return <p id="board">Board {value()}</p>;
}
`;
const other = (text: string) =>
  `export function Other() {\n  return <main><h1 id="title">Other</h1><p id="other">${text}</p><input id="note" aria-label="Note" /></main>;\n}\n`;
/** A module scope that declares a class: an edit to it reloads the page (Reload continuity). */
const model = (label: string) =>
  `"use esm";\nexport class Model {\n  label = ${JSON.stringify(label)};\n}\n`;
/**
 * A server function. The failing ones are ES modules: the host records a module handler's uncoded
 * failure for `read_server_failures` (`moduleUncodedFailureText`). An authored `throw new Error()`
 * is coded instead (KST_UNCAUGHT_THROW, its text to the caller), as is an interpreted handler's failure.
 */
const stats = (body: string, esm = false) =>
  `${esm ? '"use esm";\n' : ""}import { GET } from "@solidjs/web/server-functions";\n` +
  `export const stats = GET(async (): Promise<string> => {\n  "use server";\n${body}});\n`;
/** A native TypeError, not an authored throw: the host records it uncoded. */
const STATS_UNCODED = `  const counted = undefined as unknown as { total: () => string };\n  return counted.total();\n`;
/** An authored throw: the host answers the page KST_UNCAUGHT_THROW with its text, and records nothing. */
const STATS_THROWS = '  throw new Error("stats exploded on purpose");\n';
const items = (field: string) =>
  `import { collection } from "karst/db";\n\nexport const Item = collection("item", {\n  ${field}: { type: "text" },\n  note: { type: "text" },\n});\n`;
const CHAT_PAGE = `"use esm";
import { createSignal, onSettled, Show } from "solid-js";
import { conversations, CompactChat, type Conversation } from "karst/chat";
export function ChatPage() {
  const [chat, setChat] = createSignal<Conversation>();
  onSettled(() => { void conversations.open({ name: "support", instructions: "You help with the board." }).then(setChat); });
  return <main><h1 id="title">Chat</h1><section id="chat"><Show when={chat()}>{(c) => <CompactChat conversation={c()} />}</Show></section></main>;
}
`;

/** The measurement cases' page: 1,000 mounted row components. */
const table = (caption: string) => `const ROWS = Array.from({ length: 1000 }, (_, index) => index);
function Row(props: { readonly index: number }) {
  return <tr><td>{props.index}</td><td>row {props.index}</td></tr>;
}
export function Table() {
  return <main><h1 id="title">Table</h1><p id="caption">${caption}</p><table><tbody>{ROWS.map((index) => <Row index={index} />)}</tbody></table></main>;
}
`;

/** The files a case may change; {@link restore} puts back the ones that differ. */
const BASELINE: Readonly<Record<string, string>> = {
  "src/home.tsx": HOME,
  "src/board.tsx": board("Board 0"),
  "src/other.tsx": other("Other 0"),
  "src/model.ts": model("model 0"),
  "src/server/stats.ts": stats('  return "stats ok";\n'),
  "src/table.tsx": table("Rows 0"),
};

// ---- the stack ----

const PROJECT = { kind: "project" } as const;
const RENDER_REPORT = "/__karst/project/render-report";
const CLIENT_STATE = "/__karst/project/client-state";
const CHAT = "#chat [data-conversation-transcript]";
/**
 * How long a case waits for the model's reply. A reply takes under 1 s alone and under 5 s in a
 * loaded lane; a prompt that never reached the model (BUGS #1564) fails here with its report
 * instead of after the helpers' 180 s.
 */
const REPLY_MS = 60_000;

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let lane: Lane | undefined;
let closeRuntime: (() => Promise<void>) | undefined;
let url = "";
let restores = 0;
/** Runs after each publication activation; the held case makes one throw. */
let fault: () => Promise<void> = async () => undefined;

/** Every activity event, stamped on arrival. */
const activity: { readonly at: number; readonly event: ProjectActivityEventV1 }[] = [];
/** The first activity row of the running case. */
let caseActivity = 0;
beforeEach(() => {
  caseActivity = activity.length;
});

let started: Promise<void> | undefined;
/** The next stack serves documents server-rendered (the measurement's second project). */
let serverRendered = false;
function ready(): Promise<void> {
  return (started ??= (async () => {
    provider = await startConversationProvider();
    failFastOn(() => provider?.failure);
    const fixture = await surfacesFixture(
      {
        "src/app.tsx": APP,
        "src/App.css": CSS,
        "src/chat-page.tsx": CHAT_PAGE,
        "src/server/items.ts": items("title"),
        ...BASELINE,
      },
      {
        agent: { protocols: ["patch", "source-edit"] },
        // Server rendering runs ES modules only.
        ...(serverRendered
          ? { delivery: { ssr: true }, execution: { defaultExecutor: "esm" } }
          : {}),
      },
    );
    const bus = createProjectActivityBus();
    bus.subscribe((event) => {
      activity.push({ at: Date.now(), event });
    });
    const runtime = await startSurfacesRuntime(fixture, provider, {
      activity: bus,
      deliveryFaults: { afterPublicationActivation: () => fault() },
    });
    closeRuntime = runtime.close;
    lane = runtime.lane;
    await waitForServed(lane, 0);
    url = lane.runtime.browserUrl;
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  })());
}

/** Holds released after each case, so a failed case leaves no call waiting. */
const holds: Deferred[] = [];

afterEach(() => {
  for (const hold of holds.splice(0)) hold.resolve();
  fault = async () => undefined;
});

/** Closes the stack; a later {@link ready} starts a new one. */
async function stop(): Promise<void> {
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
  browser = provider = lane = closeRuntime = started = undefined;
  activity.length = 0;
}

afterAll(stop, 120_000);

/** Puts back every {@link BASELINE} file a case changed, outside any conversation, and waits for it to serve. */
async function restore(): Promise<void> {
  await ready();
  const snapshot = lane!.session.acceptedSnapshot();
  const loaded = await lane!.history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const text = new Map(
    loaded.material.source.files.map((file) => [file.path, new TextDecoder().decode(file.bytes)]),
  );
  const changed = Object.fromEntries(
    Object.entries(BASELINE).filter(([path, source]) => text.get(path) !== source),
  );
  if (Object.keys(changed).length === 0) return;
  restores += 1;
  await submitSource(lane!, `render evidence restore ${String(restores)}`, changed);
  await waitForServed(lane!, lane!.session.acceptedSnapshot().head.seq);
}

// ---- pages ----

interface Posted {
  readonly at: number;
  readonly path: string;
  readonly body: Json | undefined;
  /** A render report's body bytes, kept under measurement. */
  readonly bytes?: number;
}

type OpenTab = Tab & { readonly pw: Page; readonly posted: Posted[] };

/** A tab on `path` with its title rendered; it keeps every render report and client-state post. */
async function open(path: string, title: string): Promise<OpenTab> {
  await ready();
  const tab = await openTab(browser!, `${url}${path}`);
  const pw = tab.page as unknown as Page;
  const posted: Posted[] = [];
  pw.on("request", (request) => {
    const at = new URL(request.url()).pathname;
    if (at !== RENDER_REPORT && at !== CLIENT_STATE) return;
    let body: Json | undefined;
    try {
      body = request.postDataJSON() as Json;
    } catch {
      body = undefined;
    }
    posted.push({
      at: Date.now(),
      path: at,
      body,
      ...(MEASURE && at === RENDER_REPORT
        ? { bytes: Buffer.byteLength(request.postData() ?? "") }
        : {}),
    });
  });
  // The page's server calls, answered: when a failing read's answer reached it.
  pw.on("response", (response) => {
    const at = new URL(response.url()).pathname;
    if (!at.startsWith("/_server")) return;
    const row = { at: Date.now(), path: at, body: { status: response.status() } as Json };
    posted.push(row);
    if (response.status() >= 400)
      void response.text().then(
        (text) => {
          row.body.text = text.slice(0, 400);
        },
        () => undefined,
      );
  });
  await tab.untilText("#title", title, 120_000);
  return Object.assign(tab, { pw, posted });
}

/** A tab on `path` whose panel holds a new, started Helm conversation: the page is subscribed to it. */
async function subscribed(path: string, title: string): Promise<OpenTab> {
  const tab = await open(path, title);
  await embeddedPanel(tab);
  // A new chat: a tab with none selected opens the project's newest one (`fallbackOpening`).
  await ensureConversation(tab, false, true);
  return tab;
}

// ---- the script ----

interface Saved {
  /** The tool result the model received (its first text block). */
  readonly result: Json;
  /** When the model's provider received it. */
  readonly at: number;
  /** The accepted record the save made: nothing else saves meanwhile, so it is the head. */
  readonly record: string | undefined;
  /** Under measurement: when the provider sent the call. */
  readonly calledAt?: number;
}

/** A call whose result the case reads afterwards; the provider only records it. */
function call(
  name: string,
  args: Readonly<Record<string, unknown>>,
  into: Saved[],
  hold?: { readonly hold: Deferred; readonly held: Deferred },
): ScriptStep {
  // Under measurement every call passes a hold, released at once unless the case holds it, to
  // time when the provider sends it.
  let calledAt: number | undefined;
  const timed = MEASURE && hold === undefined ? { hold: deferred(), held: deferred() } : hold;
  if (MEASURE) {
    if (hold === undefined) timed!.hold.resolve();
    void timed!.held.promise
      .then(() => timed!.hold.promise)
      .then(() => {
        calledAt = Date.now();
      });
  }
  return {
    kind: "call",
    name,
    arguments: args,
    expectResult: (result) => {
      into.push({
        result,
        at: Date.now(),
        record: lane!.history.accepted()?.acceptedRecordId,
        ...(calledAt === undefined ? {} : { calledAt }),
      });
    },
    ...timed,
  };
}

const write = (files: Readonly<Record<string, string>>) => ({
  target: PROJECT,
  files: Object.entries(files).map(([path, source]) => ({ kind: "write", path, source })),
});

/** One prompt: `steps` then the reply `reply`. */
function script(prompt: string, reply: string, ...steps: ScriptStep[]): void {
  provider!.add({ prompt, steps: [...steps, { kind: "text", chunks: [reply] }] });
}

/**
 * Waits for the panel's reply `text` to `prompt`. When it never comes, the failure adds what the
 * page's dump leaves out: the panel's link and composer (its input, pending sends, alerts), the
 * model requests the prompt made, and the case's activity.
 */
async function replied(tab: OpenTab, prompt: string, text: string): Promise<void> {
  try {
    await untilReply(tab, text, false, REPLY_MS);
  } catch (error) {
    const panel = await tab.pw
      .evaluate((at) => {
        const root = document.querySelector(at);
        if (root === null) return null;
        const texts = (selector: string) =>
          [...root.querySelectorAll(selector)].map((row) => (row.textContent ?? "").slice(0, 300));
        return {
          link: root.getAttribute("data-link"),
          connection: root.getAttribute("data-connection"),
          attachment: root.getAttribute("data-attachment"),
          conversation:
            root
              .querySelector("[data-helm-active-conversation]")
              ?.getAttribute("data-helm-active-conversation") ?? null,
          input: root.querySelector("[data-conversation-input]")?.textContent ?? null,
          sendDisabled: root.querySelector('[data-helm-action="send"]')?.hasAttribute("disabled"),
          pending: texts("[data-helm-preserved-send]"),
          alerts: texts('[role="alert"]'),
          notices: texts("[data-helm-notice]"),
        };
      }, PANEL)
      .catch(String);
    const requests = provider!.requests
      .filter((row) => row.prompt === prompt)
      .map((row) => row.step);
    const events = activity.slice(caseActivity).map(({ at, event }) => {
      const row = event as Json;
      const diagnostic = row.diagnostic as Json | undefined;
      const detail = [
        row.acceptedRecordId,
        row.step,
        row.stage,
        row.editing,
        row.outcome,
        row.message,
        diagnostic?.message,
        ((diagnostic?.repair as Json | undefined)?.params as Json | undefined)?.reason,
      ]
        .filter((value) => value !== undefined)
        .map((value) => String(value).slice(0, 120));
      return [String(at % 100_000), row.kind as string, ...detail].join(" ");
    });
    throw new Error(
      `${(error as Error).message}\nPANEL ${JSON.stringify(panel)}\nMODEL STEPS ${JSON.stringify(requests)}\nACTIVITY ${JSON.stringify(events)}`,
      { cause: error },
    );
  }
}

/** The `rendered` of a saved result, wherever the mutation sits. */
function renderedOf(saved: Saved | undefined): Json | undefined {
  expect(saved, "the call's result never reached the model").toBeDefined();
  return saved!.result.rendered as Json | undefined;
}

// ---- activity and timing ----

function servingOf(record: string | undefined) {
  const row = activity.find(
    ({ event }) => event.kind === "serving" && event.acceptedRecordId === record,
  );
  return row?.event.kind === "serving"
    ? { at: row.at, cursor: row.event.promotionCursor }
    : undefined;
}

function heldOf(record: string | undefined) {
  const row = activity.find(
    ({ event }) => event.kind === "delivery-held" && event.acceptedRecordId === record,
  );
  return row?.event.kind === "delivery-held" ? { at: row.at, event: row.event } : undefined;
}

/**
 * The page's render-report pass (`renderedModules`, `project-browser-client.ts`), run again in the
 * page with the module list's encoding: its instance count, a first run, and the mean of 50 more.
 * The pass the page ran for its report is not timed itself.
 */
function reportPass(tab: OpenTab) {
  return tab.pw.evaluate(() => {
    const slot = globalThis as unknown as Record<symbol, any>;
    const page =
      slot[Symbol.for("karst.runtime-observation.page")] ??
      slot[Symbol.for("karst.runtime-observation.page-off")];
    if (page?.tracking !== true) return null;
    let instances = 0;
    const pass = () => {
      const paths = new Set<string>();
      instances = 0;
      for (const row of page.instances()) {
        instances += 1;
        if (row.component.basis.kind === "project") paths.add(row.component.declaration.modulePath);
      }
      return JSON.stringify([...paths]);
    };
    let at = performance.now();
    pass();
    const firstMs = performance.now() - at;
    at = performance.now();
    for (let run = 0; run < 50; run += 1) pass();
    return { instances, firstMs, meanMs: (performance.now() - at) / 50 };
  });
}

/**
 * The case's evidence for a failure's report: the result's `rendered`, its arrival after `serving`,
 * and each post the page made from `serving` on, timed from it, with the plan's S7 measures (call to
 * `serving`, `serving` to result, the report's pass, its bytes and the `rendered` bytes); printed
 * only when measurements are recorded.
 */
async function trace(label: string, saved: Saved, tab?: OpenTab): Promise<void> {
  if (!MEASURE) return;
  const served = servingOf(saved.record);
  // A held delivery settles at its hold; the record can be served later, under a new cursor.
  const held = heldOf(saved.record);
  const settled =
    held !== undefined && (served === undefined || held.at < served.at) ? "held" : "serving";
  const from = settled === "held" ? held?.at : served?.at;
  const reports = (tab?.posted ?? []).filter(
    (post) => post.path === RENDER_REPORT && from !== undefined && post.at >= from - 50,
  );
  const report = reports.at(-1);
  const measure = {
    settled,
    callToServingMs:
      saved.calledAt === undefined || from === undefined ? null : from - saved.calledAt,
    servingToResultMs: from === undefined ? null : saved.at - from,
    reportAfterServingMs: report === undefined || from === undefined ? null : report.at - from,
    reportBytes: reports.map((post) => post.bytes),
    renderedBytes:
      saved.result.rendered === undefined
        ? null
        : Buffer.byteLength(JSON.stringify(saved.result.rendered)),
    pass: tab === undefined || tab.pw.isClosed() ? null : await reportPass(tab),
  };
  const posts = (tab?.posted ?? [])
    .filter((post) => from !== undefined && post.at >= from - 50)
    .map(({ at, path, body }) => ({
      dt: from === undefined ? null : at - from,
      path:
        path === RENDER_REPORT ? "render-report" : path === CLIENT_STATE ? "client-state" : path,
      ...(path.startsWith("/_server")
        ? body
        : path === RENDER_REPORT
          ? {
              state: body?.state,
              cursor: body?.cursor,
              reloadedFrom: body?.reloadedFrom,
              page: body?.page,
              modules: body?.modules,
              loading: body?.loading,
              diagnostics: (body?.diagnostics as Json[] | undefined)?.map((row) => ({
                code: row.code,
                slot: row.params?.slot,
                causeCode: row.params?.causeCode,
              })),
            }
          : { kind: body?.kind, outcome: body?.outcome, reason: body?.reason }),
    }));
  process.stderr.write(
    `\nRENDER_EVIDENCE ${JSON.stringify({
      label,
      cursor: served?.cursor,
      measure,
      paths: saved.result.paths,
      modules: (saved.result.modules as Json[] | undefined)?.map((row) => row.path),
      rendered: saved.result.rendered,
      posts,
      // The server failures the ring recorded (each is an activity note), timed as the posts are.
      serverNotes: activity.flatMap(({ at, event }) =>
        from !== undefined && at >= from && event.kind === "note" && event.component === "server"
          ? [{ dt: at - from, message: event.message.slice(0, 200) }]
          : [],
      ),
    })}\n`,
  );
}

// ---- the cases ----

describe("render evidence in Chrome", () => {
  test("application_write: a rename across two modules mounted on the page answers shown, each saved path as the page's module path", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Rename the board component to Panel.";
    script(
      prompt,
      "Renamed the board.",
      call(
        "application_write",
        {
          target: PROJECT,
          operations: [{ kind: "rename", target: "decl:board#Board", name: "Panel" }],
        },
        saves,
      ),
    );
    const tab = await subscribed("", "Home");
    try {
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "Renamed the board.");
      await trace("shown", saves[0]!, tab);
      expect(saves[0]!.result, JSON.stringify(saves[0]!.result)).toMatchObject({ status: "saved" });
      // The model reads the changed modules in text blocks after the JSON, not in it.
      expect(saves[0]!.result).not.toHaveProperty("modules");
      const rendered = renderedOf(saves[0]);
      expect(rendered, JSON.stringify(rendered)).toEqual({
        outcome: "shown",
        pages: [{ route: "/", update: "in-place", shows: expect.any(Array), failures: [] }],
      });
      // The exact strings of the result's `modules[].path`: a page path in another form than the
      // save's would read not-shown.
      expect((rendered!.pages[0].shows as string[]).slice().sort()).toEqual([
        "src/board.tsx",
        "src/home.tsx",
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("apply_patch: a mounted and an unmounted file answer partly-shown, with the unmounted one in notShown", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Patch the board and the other page.";
    script(
      prompt,
      "Patched both pages.",
      call(
        "apply_patch",
        {
          target: PROJECT,
          patch: [
            "*** Begin Patch",
            "*** Update File: src/board.tsx",
            "@@",
            '-  return <p id="board">Board 0</p>;',
            '+  return <p id="board">Board 2</p>;',
            "*** Update File: src/other.tsx",
            "@@",
            '-  return <main><h1 id="title">Other</h1><p id="other">Other 0</p><input id="note" aria-label="Note" /></main>;',
            '+  return <main><h1 id="title">Other</h1><p id="other">Other 2</p><input id="note" aria-label="Note" /></main>;',
            "*** End Patch",
          ].join("\n"),
        },
        saves,
      ),
    );
    const tab = await subscribed("", "Home");
    try {
      // The save's focus is the other page; an edited control keeps the page on the home page, so
      // the evidence never reads a page the follow is moving to (Source previews).
      await tab.pw.locator("#memo").fill("a draft");
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "Patched both pages.");
      await trace("partly-shown", saves[0]!, tab);
      expect(saves[0]!.result, JSON.stringify(saves[0]!.result)).toMatchObject({ status: "saved" });
      expect((saves[0]!.result.paths as string[]).slice().sort()).toEqual([
        "src/board.tsx",
        "src/other.tsx",
      ]);
      expect(renderedOf(saves[0])).toEqual({
        outcome: "partly-shown",
        pages: [{ route: "/", update: "in-place", shows: ["src/board.tsx"], failures: [] }],
        notShown: ["src/other.tsx"],
        // The sender's tab could show the rest; this project keeps no route for the file.
        observe: { routes: [] },
      });
      await tab.untilText("#board", "Board 2");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("accept_draft: a save no component of the page's route mounts answers not-observed, not-shown", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Rename the item title to name and update the board.";
    script(
      prompt,
      "Renamed the field.",
      // The field rename asks for confirmation: nothing is saved, so the result has no evidence.
      call(
        "source_edit",
        write({ "src/server/items.ts": items("name"), "src/board.tsx": board("Board 3") }),
        saves,
      ),
      call(
        "accept_draft",
        { fieldRenames: [{ entity: "item", from: "title", to: "name" }] },
        saves,
      ),
    );
    const tab = await subscribed("other", "Other");
    try {
      // A save of the board, which the home page mounts, follows a page there (the release's
      // `follow`), but never leaves a page whose control the person edited (Source previews).
      await tab.pw.locator("#note").fill("a draft");
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "Renamed the field.");
      expect(saves[0]!.result, JSON.stringify(saves[0]!.result)).toMatchObject({
        status: "confirmation-required",
      });
      expect(saves[0]!.result).not.toHaveProperty("rendered");
      await trace("not-shown", saves[1]!, tab);
      expect(saves[1]!.result, JSON.stringify(saves[1]!.result)).toMatchObject({ status: "saved" });
      const paths = (saves[1]!.result.paths as string[]).slice().sort();
      expect(paths).toEqual(["src/board.tsx", "src/server/items.ts"]);
      const rendered = renderedOf(saves[1]);
      // The collection module declares no component: only the board counts.
      expect(rendered, JSON.stringify(rendered)).toEqual({
        outcome: "not-observed",
        reason: "not-shown",
        pages: [{ route: "/other", update: "in-place", shows: [], failures: [] }],
        notShown: ["src/board.tsx"],
        observe: { routes: [] },
      });
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("source_edit: a save that throws in a mounted component answers failed in the same call, naming the component", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Make the board count its words.";
    script(
      prompt,
      "Saved the board.",
      call("source_edit", write({ "src/board.tsx": board("Board 4", THROW) }), saves),
    );
    const tab = await subscribed("", "Home");
    try {
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "Saved the board.");
      await trace("failed: component", saves[0]!, tab);
      const rendered = renderedOf(saves[0]);
      expect(rendered, JSON.stringify(rendered)).toMatchObject({
        outcome: "failed",
        pages: [
          {
            route: "/",
            failures: [expect.objectContaining({ component: "src/board.tsx#Board" })],
          },
        ],
      });
      expect(rendered).not.toHaveProperty("reason");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  /**
   * Saves `stats` with `body` and a board that reads it on mount; the save's `rendered`. An
   * interpreted board's boundary reports KST_AUTHORED_CODE_FAILED, an ESM board's KST_UNCAUGHT_REACTIVE_ERROR.
   */
  async function failingRead(
    label: string,
    body: string,
    esm = false,
    boardSource = BOARD_READS,
  ): Promise<Json | undefined> {
    await restore();
    const saves: Saved[] = [];
    const prompt = `Show the stats on the board (${label}).`;
    script(
      prompt,
      "The board shows the stats.",
      call(
        "source_edit",
        write({
          "src/server/stats.ts": stats(body, true),
          "src/board.tsx": `${esm ? '"use esm";\n' : ""}${boardSource}`,
        }),
        saves,
      ),
    );
    const tab = await subscribed("", "Home");
    try {
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "The board shows the stats.");
      await trace(label, saves[0]!, tab);
      const rendered = renderedOf(saves[0]);
      // The page's own report: the component that read the failing query.
      expect(rendered, JSON.stringify(rendered)).toMatchObject({
        outcome: "failed",
        pages: [
          {
            route: "/",
            failures: expect.arrayContaining([
              expect.objectContaining({
                code: esm ? "KST_UNCAUGHT_REACTIVE_ERROR" : "KST_AUTHORED_CODE_FAILED",
                component: "src/board.tsx#Board",
              }),
            ]),
          },
        ],
      });
      return rendered;
    } finally {
      await tab.pw.close();
    }
  }

  test("source_edit: a server function failing uncoded on the page's read answers failed with its text", async () => {
    const rendered = await failingRead("failed: server uncoded", STATS_UNCODED);
    // The host's ring row, read since the call began.
    expect(rendered!.serverFailures, JSON.stringify(rendered)).toEqual([
      { entry: expect.any(String), text: expect.stringContaining("TypeError") },
    ]);
  }, 600_000);

  test.each([
    { executor: "interpreted", esm: false, code: "KST_AUTHORED_CODE_FAILED" },
    { executor: "ESM", esm: true, code: "KST_UNCAUGHT_REACTIVE_ERROR" },
  ])(
    "source_edit: a server function's authored throw on an $executor board's read answers failed with its code and text",
    async ({ executor, esm, code }) => {
      const rendered = await failingRead(`failed: server throws (${executor})`, STATS_THROWS, esm);
      // The page's own report carries the server's answer; the host recorded no failure.
      expect(rendered!.pages[0].failures, JSON.stringify(rendered)).toContainEqual({
        component: "src/board.tsx#Board",
        code,
        cause: "KST_UNCAUGHT_THROW",
        message: expect.stringContaining("stats exploded on purpose"),
      });
      expect(rendered).not.toHaveProperty("serverFailures");
    },
    600_000,
  );

  test.each([
    { executor: "interpreted", esm: false, code: "KST_AUTHORED_CODE_FAILED" },
    { executor: "ESM", esm: true, code: "KST_UNCAUGHT_REACTIVE_ERROR" },
  ])(
    "source_edit: an $executor board awaiting a throwing server function directly answers failed naming it",
    async ({ executor, esm, code }) => {
      const rendered = await failingRead(
        `failed: direct call throws (${executor})`,
        STATS_THROWS,
        esm,
        BOARD_CALLS,
      );
      // The server's coded answer reaches the boundary as itself; it reports for its component.
      expect(rendered!.pages[0].failures, JSON.stringify(rendered)).toContainEqual({
        component: "src/board.tsx#Board",
        code,
        cause: "KST_UNCAUGHT_THROW",
        message: expect.stringContaining("stats exploded on purpose"),
      });
    },
    600_000,
  );

  test("source_edit: a save that reloads the page answers from the replacement document", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Relabel the model and the board.";
    script(
      prompt,
      "Relabelled the model.",
      call(
        "source_edit",
        write({ "src/model.ts": model("model 6"), "src/board.tsx": board("Board 6") }),
        saves,
      ),
    );
    const tab = await subscribed("", "Home");
    try {
      const before = await tab.clientId();
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "Relabelled the model.");
      await trace("reload", saves[0]!, tab);
      await tab.untilText("#model", "model 6");
      expect(await tab.clientId()).not.toBe(before);
      const rendered = renderedOf(saves[0]);
      // The model module declares no component, so it is not counted: the board is all of it.
      expect(rendered, JSON.stringify(rendered)).toEqual({
        outcome: "shown",
        pages: [{ route: "/", update: "reloaded", shows: ["src/board.tsx"], failures: [] }],
      });
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("source_edit: with no page open the save answers no-page and adds no wait", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Change the board while nobody looks.";
    const hold = { hold: deferred(), held: deferred() };
    holds.push(hold.hold);
    script(
      prompt,
      "Changed the board.",
      call("source_edit", write({ "src/board.tsx": board("Board 7") }), saves, hold),
    );
    const tab = await subscribed("", "Home");
    await sendPrompt(tab, prompt);
    // The tab closes before the call: its client stays subscribed for a while, but off the feed.
    await hold.held.promise;
    await tab.pw.close();
    hold.hold.resolve();
    await poll(
      "the call's result never reached the model",
      async () => saves.length,
      (count) => count > 0,
      REPLY_MS,
    );
    await trace("no-page", saves[0]!);
    expect(renderedOf(saves[0])).toEqual({ outcome: "not-observed", reason: "no-page" });
    const served = servingOf(saves[0]!.record);
    expect(served).toBeDefined();
    expect(saves[0]!.at - served!.at).toBeLessThan(RENDER_EVIDENCE_WAIT_MS);
  }, 600_000);

  test("source_edit: a save whose delivery is held answers not-served with the hold's code and message and adds no wait", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Change the board on a held delivery.";
    script(
      prompt,
      "The board change was held.",
      call("source_edit", write({ "src/board.tsx": board("Board 8") }), saves),
    );
    const tab = await subscribed("", "Home");
    try {
      fault = async () => {
        fault = async () => undefined;
        throw new Error("injected activation failure");
      };
      await sendPrompt(tab, prompt);
      await replied(tab, prompt, "The board change was held.");
      await trace("not-served", saves[0]!, tab);
      const held = heldOf(saves[0]!.record);
      expect(held, "no delivery-held event for the save").toBeDefined();
      expect(renderedOf(saves[0])).toEqual({
        outcome: "not-observed",
        reason: "not-served",
        held: { code: held!.event.diagnostic.code, message: expect.any(String) },
      });
      expect(held!.event.diagnostic.code).toMatch(/^KST_[A-Z0-9_]+$/u);
      expect(saves[0]!.result.rendered.held.message).toBe(
        held!.event.diagnostic.message.slice(0, 240),
      );
      expect(saves[0]!.at - held!.at).toBeLessThan(RENDER_EVIDENCE_WAIT_MS);
      // The turn's end leaves the agent writer, and the retry redelivers the pending revision at
      // once (`createAcceptedDeliveryRetryV1`), so it serves shortly after the answer. The page ran
      // nothing while it was held: it installs only after that serving.
      const served = await poll(
        "the held revision was never redelivered",
        async () => servingOf(saves[0]!.record),
        (row) => row !== undefined,
        REPLY_MS,
      );
      expect(served!.at).toBeGreaterThan(held!.at);
      const clientId = await tab.clientId();
      const installedAt = () =>
        activity.flatMap(({ at, event }) =>
          event.kind === "browser-client-state" &&
          event.browserClientId === clientId &&
          event.outcome === "installed" &&
          at >= held!.at
            ? [at]
            : [],
        );
      await tab.untilText("#board", "Board 8");
      await poll(
        "the page's installed report",
        async () => installedAt(),
        (at) => at.length > 0,
      );
      expect(installedAt().every((at) => at >= served!.at)).toBe(true);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a page whose thread is busy across a save installs it late, and its client updated event carries the busy time", async () => {
    await restore();
    const tab = await open("", "Home");
    try {
      const clientId = await tab.clientId();
      const installs = () =>
        activity.flatMap(({ event }) =>
          event.kind === "browser-client-state" &&
          event.browserClientId === clientId &&
          event.outcome === "installed"
            ? [event]
            : [],
        );
      const installed = (count: number) =>
        poll(
          "the page's installed report",
          async () => installs(),
          (events) => events.length >= count,
        );
      // Chrome reports long animation frames, so the attach carries the number too.
      const [attach] = await installed(1);
      expect(attach!.blockedBeforeReceivedMs).toEqual(expect.any(Number));
      // The page's thread is busy for 2 s from just before the save's release is broadcast.
      fault = async () => {
        fault = async () => undefined;
        await tab.pw.evaluate(() => {
          setTimeout(() => {
            const end = performance.now() + 2_000;
            while (performance.now() < end);
          }, 0);
        });
      };
      await submitSource(lane!, "render evidence busy page", {
        "src/board.tsx": board("Board busy"),
      });
      await tab.untilText("#board", "Board busy", 60_000);
      const update = (await installed(2)).at(-1)!;
      // The install is late by the page's own busy time: the frame that ran until the page took
      // the cursor, which its receive stamp cannot show.
      expect(update.blockedBeforeReceivedMs, JSON.stringify(update)).toBeGreaterThanOrEqual(1_500);
      expect(update.issuedToInstalledMs, JSON.stringify(update)).toBeGreaterThanOrEqual(500);
      expect(update.receivedToAppliedMs, JSON.stringify(update)).toBeLessThan(
        update.issuedToInstalledMs!,
      );
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("source_edit in an application chat carries rendered (O1)", async () => {
    await restore();
    const saves: Saved[] = [];
    const prompt = "Retitle the board from the chat.";
    script(
      prompt,
      "Retitled the board from the chat.",
      call("source_edit", write({ "src/board.tsx": board("Board 9") }), saves),
    );
    const tab = await open("chat", "Chat");
    try {
      await untilComposer(tab, CHAT);
      await sendIn(tab, CHAT, prompt);
      await untilChatReply(tab, CHAT, "Retitled the board from the chat.", REPLY_MS);
      await trace("application chat", saves[0]!, tab);
      expect(saves[0]!.result, JSON.stringify(saves[0]!.result)).toMatchObject({ status: "saved" });
      // The chat's page is on /chat: it shows no file the save wrote.
      expect(renderedOf(saves[0])).toEqual({
        outcome: "not-observed",
        reason: "not-shown",
        pages: [{ route: "/chat", update: "in-place", shows: [], failures: [] }],
        notShown: ["src/board.tsx"],
        observe: { routes: [] },
      });
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test.runIf(MEASURE)(
    "measure: a save on a page of 1,000 row components",
    async () => {
      await tableSave("table 1000");
    },
    600_000,
  );
});

/**
 * Saves the table's caption with the table open and subscribed; asserts only that the page saw it,
 * so its report ran the pass the measure line times.
 */
async function tableSave(label: string): Promise<void> {
  await restore();
  const saves: Saved[] = [];
  const prompt = `Recaption the table (${label}).`;
  script(
    prompt,
    "Recaptioned the table.",
    call("source_edit", write({ "src/table.tsx": table("Rows 1") }), saves),
  );
  const tab = await subscribed("table", "Table");
  try {
    if (serverRendered)
      expect(
        await (await fetch(`${url}table`, { headers: { accept: "text/html" } })).text(),
        "not server-rendered",
      ).toContain("data-ssr-root");
    await sendPrompt(tab, prompt);
    await replied(tab, prompt, "Recaptioned the table.");
    await trace(label, saves[0]!, tab);
    expect(renderedOf(saves[0]), JSON.stringify(saves[0]!.result)).toMatchObject({
      outcome: "shown",
    });
  } finally {
    await tab.pw.close();
  }
}

describe.runIf(MEASURE)("render evidence on a server-rendered page (measure)", () => {
  // A new project with `delivery.ssr`: the stack above closes first.
  beforeAll(async () => {
    await stop();
    serverRendered = true;
  }, 120_000);

  test("measure: a save on a server-rendered page of 1,000 row components", async () => {
    await tableSave("table 1000 ssr");
  }, 600_000);
});
