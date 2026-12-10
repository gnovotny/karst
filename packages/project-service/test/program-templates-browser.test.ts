/**
 * Library templates filled into a durable program and
 * driven in headless Chrome through the real project service (accepted history, program store,
 * reconciler, activation owner, host child with PGlite, gateway, the shell's program controller
 * and `karst/programs`).
 *
 * Fills go through `ProgramService.fillTemplate` with the runtime's own template ports
 * (shipped library tables, catalog serving projection, installed checker for deferred slots). Rows
 * are seeded and read back through a second program, `probe`, whose one server entry is
 * called through the gateway as a page calls it; the runtime owns the PGlite directory while it
 * runs.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { createRequire } from "node:module";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { generateProjectCollectionTypings } from "@karst/authoring/project-collection-typings";
import { normalizeSource, type TemplateFillValue } from "@karst/nf-transform";
import {
  isCanonicalProjectModulePath,
  type JsonValue,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  ownHelmConversationRecordV1,
  ownHelmClassifierRecordV1,
  ownConversationCreateReplyV1,
} from "@karst/chat/protocol";
import type { HelmState } from "@karst/chat/state";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { PROGRAM_PATHS_V1 } from "@karst/browser-shell/program-protocol";

import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { CollectionSlotPlaceV1 } from "../src/collection-places.js";
import {
  collectionFieldAddListV1,
  type CollectionNewFieldV1,
} from "@karst/classifier/collection-questions";
import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import { libraryCreateFieldsV1 } from "../src/library-templates.js";
import type { ProgramRevisionId } from "../src/program-store.js";
import {
  createProjectTemplateFillerV1,
  type ProgramTemplateFillRequestV1,
  type ProgramTemplateFillResultV1,
} from "../src/program-template-fill.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import {
  browserClient,
  cleanupLifecycle,
  eligibleAt,
  classifierRuntime,
  lifecycleFixture,
  opened,
  returned,
  saved,
  scriptedClassifier,
  startRuntime,
  stop,
  submitSource,
  waitForServed,
  type Client,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { TEST_LUCIDE_PACKAGE } from "./project-dependencies-fixture.js";
import {
  addStreamMuxObserver,
  streamMuxOpensOf,
} from "../../browser-shell/test/helpers/stream-mux-observer.js";

interface PwLocator {
  click(options?: { timeout?: number }): Promise<void>;
  hover(options: { position: { x: number; y: number } }): Promise<void>;
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  textContent(): Promise<string | null>;
  inputValue(): Promise<string>;
  count(): Promise<number>;
  locator(selector: string, options?: { hasText?: string }): PwLocator;
  getByLabel(text: string, options?: { exact?: boolean }): PwLocator;
  getByRole(role: "link" | "button", options: { name: string; exact?: boolean }): PwLocator;
  getAttribute(name: string): Promise<string | null>;
  allTextContents(): Promise<string[]>;
  evaluate<T>(fn: (element: HTMLElement) => T): Promise<T>;
  first(): PwLocator;
  waitFor(options?: {
    state?: "attached" | "detached" | "visible" | "hidden";
    timeout?: number;
  }): Promise<void>;
  last(): PwLocator;
  nth(index: number): PwLocator;
  setInputFiles(file: { name: string; mimeType: string; buffer: Buffer }): Promise<void>;
}
interface PwPage {
  on(event: "pageerror", callback: (error: Error) => void): void;
  on(event: "console", callback: (message: { type(): string; text(): string }) => void): void;
  on(
    event: "response",
    callback: (response: {
      status(): number;
      url(): string;
      text(): Promise<string>;
      headers(): Record<string, string>;
      request(): { method(): string };
    }) => void,
  ): void;
  on(
    event: "request",
    callback: (request: { method(): string; url(): string; postData(): string | null }) => void,
  ): void;
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  addInitScript(fn: () => void): Promise<void>;
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  close(): Promise<void>;
  evaluate<T>(fn: () => T): Promise<T>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
  locator(selector: string, options?: { hasText?: string }): PwLocator;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg: A,
    options?: { timeout?: number; polling?: number },
  ): Promise<{ jsonValue(): Promise<unknown> }>;
  waitForEvent(
    event: "download",
  ): Promise<{ suggestedFilename(): string; path(): Promise<string | null> }>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>;
    down(): Promise<void>;
    up(): Promise<void>;
  };
  keyboard: { press(key: string): Promise<void> };
}
interface PwContext {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(options?: { viewport: { width: number; height: number } }): Promise<PwContext>;
  close(): Promise<void>;
}
const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as {
  chromium: {
    launch(options: {
      channel: "chrome";
      headless: true;
      args: readonly string[];
    }): Promise<PwBrowser>;
  };
};

/** One Chrome for the whole file, launched by the first case that opens a page; each case gets fresh contexts. */
let launched: Promise<PwBrowser> | undefined;
const sharedChrome = () =>
  (launched ??= chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] }));
/** The contexts `openPage` opened in the running case; closed after it. */
const contexts: PwContext[] = [];
/** Set while a describe owns the stack; its afterAll closes it. */
let sharedStack = false;
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async (context) => await context.close()));
  if (sharedStack) return;
  await cleanupLifecycle();
}, 120_000);
afterAll(async () => {
  await (await launched)?.close();
  launched = undefined;
}, 120_000);

/**
 * The host's journal poll interval: a refresh its wake did not send is sent within one cycle.
 * Production polls every 1,000 ms (`QUERY_REFRESH_RECOVERY_POLL_INTERVAL_MS`, app-host
 * query-refresh-recovery.ts); this file's host children read `KARST_QUERY_REFRESH_POLL_MS`, so a
 * case that waits one cycle for a stray refresh waits 100 ms instead of 1,000 ms.
 */
const QUERY_REFRESH_POLL_MS = 100;
const previousPoll = process.env.KARST_QUERY_REFRESH_POLL_MS;
process.env.KARST_QUERY_REFRESH_POLL_MS = String(QUERY_REFRESH_POLL_MS);
afterAll(() => {
  if (previousPoll === undefined) delete process.env.KARST_QUERY_REFRESH_POLL_MS;
  else process.env.KARST_QUERY_REFRESH_POLL_MS = previousPoll;
});

// ---- sources ----

const SCHEMA = `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
  meta: { type: "json" },
  photo: { type: "blob" },
}, { title: "title" });
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  project: { type: "relationship", collection: "projects", required: true },
});
`;

/** The release starter: a file-pages project, so a project of its files configures its routing. */
const STARTER = readStarter("empty", CHECKOUT_STARTERS);
const STARTER_SOURCES: Readonly<Record<string, string>> = Object.fromEntries(
  STARTER.files.map((file) => [file.path, file.content]),
);
const STARTER_ROUTING = { routing: STARTER.routing };

/**
 * The application imports `karst/catalog`: a program client may import only packages the
 * application's publication bundles (KST_PROGRAM_IMPORT_NOT_BINDABLE `client-package-unsupported` otherwise), and the
 * filled templates import the catalog.
 */
const APP = `import { createRouter } from "@solidjs/router";
import { Badge } from "karst/catalog";
import { Program } from "karst/programs";

type Status = { readonly phase: string };

function Home() {
  return (
    <main style={{ "padding-bottom": "200px" }}>
      <h1 id="app-title">Projects <Badge>app</Badge></h1>
      <section id="mount-board"><Program id="board" onStatus={(status: Status) => {
        const statuses = globalThis as unknown as { __program?: Record<string, Status[]> };
        statuses.__program = { ...statuses.__program, board: [...(statuses.__program?.board ?? []), status] };
      }} /></section>
    </main>
  );
}

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

const BOARD = "board";
const BOARD_MAIN = "karst-programs/board/Main.tsx";
/**
 * One slot component per list: a fill changes only the slot it is placed into, so an in-place
 * update re-runs that slot and leaves `Main` and the other slots (and their DOM) alone.
 */
const BOARD_SOURCE = `function SlotA() {
  return <div id="slot-a"></div>;
}

function SlotB() {
  return <div id="slot-b"></div>;
}

function SlotC() {
  return <div id="slot-c"></div>;
}

function SlotD() {
  return <div id="slot-d"></div>;
}

function SlotE() {
  return <div id="slot-e"></div>;
}

function SlotF() {
  return <div id="slot-f"></div>;
}

function SlotG() { return <div id="slot-g"></div>; }
function SlotH() { return <div id="slot-h"></div>; }
function SlotI() { return <div id="slot-i"></div>; }
function SlotJ() { return <div id="slot-j"></div>; }
function SlotK() { return <div id="slot-k"></div>; }
function SlotL() { return <div id="slot-l"></div>; }
function SlotM() { return <div id="slot-m"></div>; }
function SlotN() { return <div id="slot-n"></div>; }
function SlotO() { return <div id="slot-o"></div>; }

export default function Main() {
  return <div id="board-root"><h2 id="board-title">Board</h2><SlotA /><SlotB /><SlotC /><SlotD /><SlotE /><SlotF /><SlotG /><SlotH /><SlotI /><SlotJ /><SlotK /><SlotL /><SlotM /><SlotN /><SlotO /></div>;
}
`;

const PROBE = "probe";
const PROBE_MAIN = "karst-programs/probe/Main.tsx";
/** Seeds, reads and clears rows; never mounted. `Main` references `probe`, which makes it a cross-host entry. */
const PROBE_SOURCE = `import { create, find, remove } from "karst/db";

export async function probe(op: string, payload: string): Promise<string> {
  "use server";
  if (op === "reset") {
    for (const row of await find({ collection: "tasks", limit: null })) await remove({ collection: "tasks", id: row.id });
    for (const row of await find({ collection: "projects", limit: null })) await remove({ collection: "projects", id: row.id });
    return "null";
  }
  if (op === "seed-project") return JSON.stringify(await create({ collection: "projects", data: JSON.parse(payload) }));
  if (op === "seed-task") return JSON.stringify(await create({ collection: "tasks", data: JSON.parse(payload) }));
  if (op === "projects") return JSON.stringify(await find({ collection: "projects", limit: null }));
  if (op === "tasks") return JSON.stringify(await find({ collection: "tasks", limit: null }));
  throw new Error("unknown probe " + op);
}

export default function Main() {
  return <button onClick={() => probe("projects", "null")}>probe</button>;
}
`;

interface ProjectRow {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly photo: { readonly ref: string; readonly name?: string } | null;
}
interface TaskRow {
  readonly id: string;
  readonly label: string;
  readonly projectId: string;
}

interface MountStatus {
  readonly phase: "starting" | "running" | "stopped";
  readonly settledHead: string | null;
  readonly runningRevision: string | null;
  readonly error: readonly unknown[] | null;
  readonly resetSignals?: readonly string[];
}

// ---- the probe ----

function probeOf(lane: Lane) {
  let session: { client: Client; activationId: string; entryId: string } | undefined;
  const connect = async () => {
    const client = await browserClient(lane.runtime.browserUrl);
    const opening = await opened(client, PROBE);
    if (opening.entries.length !== 1)
      throw new Error(`probe has ${opening.entries.length} server entries`);
    session = { client, activationId: opening.activationId, entryId: opening.entries[0]! };
    return session;
  };
  const call = async (op: string, payload: JsonValue = null): Promise<unknown> => {
    for (let attempt = 0; ; attempt += 1) {
      const current = session ?? (await connect());
      const answer = await current.client.call(current.activationId, current.entryId, [
        op,
        JSON.stringify(payload),
      ]);
      if (answer.status === 200 && answer.body.kind === "returned")
        return JSON.parse(returned(answer)) as unknown;
      // A forgotten client or a released activation: open again once.
      if (attempt > 0) throw new Error(`probe ${op} failed: ${JSON.stringify(answer)}`);
      session = undefined;
    }
  };
  return {
    call,
    seedProject: async (title: string, status: string, priority?: number) =>
      (await call("seed-project", {
        title,
        status,
        ...(priority === undefined ? {} : { priority }),
      })) as ProjectRow,
    seedTask: async (label: string, projectId: string) =>
      (await call("seed-task", { label, projectId })) as TaskRow,
    projects: async () =>
      ((await call("projects")) as ProjectRow[])
        .map(({ id, title, status }) => ({ id, title, status }))
        .sort((left, right) => left.title.localeCompare(right.title)),
    /** The stored photo of the project titled `title`. */
    photo: async (title: string) =>
      ((await call("projects")) as ProjectRow[]).find((row) => row.title === title)?.photo,
    tasks: async () =>
      ((await call("tasks")) as TaskRow[])
        .map(({ id, label, projectId }) => ({ id, label, projectId }))
        .sort((left, right) => left.label.localeCompare(right.label)),
  };
}

// ---- fills ----

const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });

async function schemaFacts() {
  return generateProjectCollectionTypings(
    {
      files: [
        {
          path: "src/schema.ts",
          nf: await normalizeSource(SCHEMA, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          imports: [],
        },
      ],
    },
    createProjectCatalogServing().servingProjection,
  ).projection.collectionFacts;
}

function fillsFor(lane: Lane) {
  const tables = lane.programs.libraryTemplates();
  const child = (name: string, fills: Record<string, TemplateFillValue>): TemplateFillValue => {
    const table = tables.templates.get(name)?.table;
    if (table === undefined)
      throw new Error(
        `library template ${name} is not admitted: ${JSON.stringify(tables.diagnostics)}`,
      );
    return { kind: "child-list", items: [{ table, fills }] };
  };
  return {
    rowActions: (name: string, fills: Record<string, TemplateFillValue> = {}) =>
      child(name, { rowId: scope("rowId"), ...fills }),
    toolbarActions: (plan: ReturnType<typeof libraryCreateFieldsV1>) => {
      if (!plan.ok) throw new Error(`create plan refused: ${JSON.stringify(plan)}`);
      return child("CreateRecordAction", { fields: literal(plan.fields) });
    },
  };
}

/** A child a template instance records, and the same child as an update request names it: by its template, with its key. */
type Recorded = {
  key: string;
  item: string;
  fills: Record<string, Recorded & { kind: string; items?: Recorded[] }>;
};
const requestChild = (child: Recorded): Record<string, unknown> => ({
  key: child.key,
  template: { library: child.item.slice("library:".length) },
  fills: Object.fromEntries(
    Object.entries(child.fills).map(([slot, value]) => [
      slot,
      value.kind === "child-template"
        ? { kind: value.kind, ...requestChild(value) }
        : value.kind === "child-list"
          ? { kind: value.kind, items: value.items!.map(requestChild) }
          : value,
    ]),
  ),
});
/** `child` with the literal list `value` in the slot at `address` beneath it (`rowActions[0]/fields`). */
const recordedWith = (child: Recorded, address: string, value: JsonValue): Recorded => {
  const [head, ...rest] = address.split("/");
  if (rest.length === 0)
    return {
      ...child,
      fills: { ...child.fills, [head!]: literal(value) as unknown as Recorded["fills"][string] },
    };
  const [, slot, index] = /^(.+?)(?:\[(\d+)\])?$/u.exec(head!)!;
  const fill = child.fills[slot!]!;
  const inner = (row: Recorded) => recordedWith(row, rest.join("/"), value);
  return {
    ...child,
    fills: {
      ...child.fills,
      [slot!]:
        index === undefined
          ? { ...fill, ...inner(fill) }
          : {
              ...fill,
              items: fill.items!.map((row, position) =>
                position === Number(index) ? inner(row) : row,
              ),
            },
    },
  };
};

type Slot =
  | "SlotA"
  | "SlotB"
  | "SlotC"
  | "SlotD"
  | "SlotE"
  | "SlotF"
  | "SlotG"
  | "SlotH"
  | "SlotI"
  | "SlotJ"
  | "SlotK"
  | "SlotL"
  | "SlotM"
  | "SlotN"
  | "SlotO";
const SLOT_ID: Readonly<Record<Slot, string>> = {
  SlotA: "slot-a",
  SlotB: "slot-b",
  SlotC: "slot-c",
  SlotD: "slot-d",
  SlotE: "slot-e",
  SlotF: "slot-f",
  SlotG: "slot-g",
  SlotH: "slot-h",
  SlotI: "slot-i",
  SlotJ: "slot-j",
  SlotK: "slot-k",
  SlotL: "slot-l",
  SlotM: "slot-m",
  SlotN: "slot-n",
  SlotO: "slot-o",
};

/** Inserts `<Name />` into the slot component's element, beside the filled declaration. */
const into = (slot: Slot) =>
  ({
    kind: "jsx",
    path: BOARD_MAIN,
    parent: { kind: "component", path: BOARD_MAIN, name: slot },
    placement: { kind: "last" },
  }) as const satisfies ProgramTemplateFillRequestV1["placement"];

function filled(result: ProgramTemplateFillResultV1) {
  if (result.kind !== "saved")
    throw new Error(`fill did not save: ${JSON.stringify(result, null, 2)}`);
  return result;
}

// ---- the page ----

/** `init` runs in the page before any of its scripts. */
/** `observeMux` installs the stream mux observer, which `init` may then call. */
async function openPage(url: string, init?: () => void, observeMux = false, timezoneId?: string) {
  // A tall viewport and the app's bottom padding keep controls reachable beside the shell's
  // fixed corner controls; this fixture serves no application stylesheet.
  const context = await (
    await sharedChrome()
  ).newContext({ viewport: { width: 1280, height: 4000 }, ...(timezoneId ? { timezoneId } : {}) });
  contexts.push(context);
  const page = await context.newPage();
  if (observeMux) await addStreamMuxObserver(page);
  if (init !== undefined) await page.addInitScript(init);
  const errors: string[] = [];
  const consoleLines: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  // A refused gateway answer, with its diagnostics, for the failure dump.
  page.on("response", (response) => {
    if (response.status() >= 400)
      void response.text().then(
        (body) =>
          consoleLines.push(`${response.status()} ${new URL(response.url()).pathname}: ${body}`),
        () => undefined,
      );
  });
  await page.goto(url);
  const dump = async (): Promise<string> => {
    const dom = await page
      .evaluate(() => document.getElementById("mount-board")?.outerHTML ?? document.body.outerHTML)
      .catch(String);
    const dialogs = await page
      .evaluate(() =>
        [...document.querySelectorAll("[role=alertdialog]")].map((node) => node.outerHTML),
      )
      .catch(String);
    const program = await page
      .evaluate(() =>
        JSON.stringify((globalThis as unknown as { __program?: unknown }).__program ?? null),
      )
      .catch(String);
    return `${JSON.stringify({ errors, console: consoleLines.slice(-30) })}\nSTATUSES ${program}\nDOM ${dom}\nDIALOGS ${JSON.stringify(dialogs)}`;
  };
  const until = async (label: string, check: () => Promise<boolean>, timeout = 60_000) => {
    try {
      await expect.poll(check, { timeout, interval: 100 }).toBe(true);
    } catch (error) {
      throw new Error(`${label}: ${await dump()}`, { cause: error });
    }
  };
  const status = () =>
    page.evaluate(() => {
      const log =
        (globalThis as unknown as { __program?: Record<string, unknown[]> }).__program?.board ?? [];
      return (log.at(-1) ?? null) as MountStatus | null;
    });
  /** Text (first two cells) of each record, table row or card, of the list in `slot`, in order. */
  const records = (slot: Slot) =>
    page.evaluate((id) => {
      const section = document.querySelector(`#${id} section`);
      if (section === null) return null;
      const table = section.querySelector("tbody");
      const items =
        table !== null
          ? [...table.querySelectorAll(":scope > tr")]
          : [...section.querySelectorAll("[data-row-id]")];
      return items.map((item) =>
        [
          ...item.querySelectorAll(
            "td, h3, p, [data-slot=card-title], [data-slot=card-description]",
          ),
        ]
          .map((cell) => cell.textContent?.trim() ?? "")
          .filter((text) => text.length > 0)
          .slice(0, 2)
          .join("|"),
      );
    }, SLOT_ID[slot]);
  /**
   * The button `text` of the record in the list in `slot` that shows `item`: the largest ancestor of
   * the button that holds no other button with that text. Tagged so Playwright clicks that element.
   */
  const recordButton = async (slot: Slot, item: string, text: string) => {
    const tag = `${slot}-${item}-${text}`.replace(/[^A-Za-z0-9-]/gu, "_");
    const found = await page.evaluate(
      ([id, wanted, label, mark]) => {
        const section = document.querySelector(`#${id} section`);
        if (section === null) return false;
        const buttons = [...section.querySelectorAll("button")].filter(
          (button) => button.textContent?.trim() === label,
        );
        for (const button of buttons) {
          let scopeNode: Element = button;
          while (
            scopeNode.parentElement !== null &&
            scopeNode.parentElement !== section &&
            [...scopeNode.parentElement.querySelectorAll("button")].filter(
              (other) => other.textContent?.trim() === label,
            ).length === 1
          ) {
            scopeNode = scopeNode.parentElement;
          }
          if (scopeNode.textContent?.includes(wanted) === true) {
            button.setAttribute("data-t12", mark);
            return true;
          }
        }
        return false;
      },
      [SLOT_ID[slot], item, text, tag] as const,
    );
    if (found) return page.locator(`[data-t12="${tag}"]`);
    // A row action is an item of the row's "⋯" menu: open the menu whose row names the item.
    const trigger = await page.evaluate(
      ([id, wanted, mark]) => {
        const section = document.querySelector(`#${id} section`);
        if (section === null) return false;
        for (const button of section.querySelectorAll("[data-slot=action-menu] > button")) {
          let scopeNode: Element = button;
          while (
            scopeNode.parentElement !== null &&
            scopeNode.parentElement !== section &&
            scopeNode.parentElement.querySelectorAll("[data-slot=action-menu] > button").length ===
              1
          )
            scopeNode = scopeNode.parentElement;
          if (scopeNode.textContent?.includes(wanted) === true) {
            button.setAttribute("data-t12", mark);
            return true;
          }
        }
        return false;
      },
      [SLOT_ID[slot], item, `${tag}-menu`] as const,
    );
    if (!trigger) throw new Error(`no ${text} button for ${item} in ${slot}: ${await dump()}`);
    const menuItem = page.locator(`[role=menuitem]`, { hasText: text });
    if ((await menuItem.count()) === 0) await page.locator(`[data-t12="${tag}-menu"]`).click();
    await until(`the ${text} item of ${item}'s menu`, async () => (await menuItem.count()) > 0);
    return menuItem.first();
  };
  const dialog = () => page.locator("[role=alertdialog]");
  const dialogOpen = async () => (await dialog().count()) > 0;
  const answer = async (choice: "Cancel" | "Confirm") => {
    await until("confirmation dialog opens", dialogOpen);
    // The confirm button repeats the action's label and is the footer's last button.
    await (
      choice === "Cancel"
        ? dialog().locator(`button:has-text("Cancel")`)
        : dialog().locator("button").last()
    ).click();
    await until(`dialog closes after ${choice}`, async () => !(await dialogOpen()));
  };
  const mark = (selectors: readonly string[]) =>
    page.evaluate((list) => {
      (globalThis as unknown as { __t12Window?: string }).__t12Window = "kept";
      for (const selector of list)
        (document.querySelector(selector) as unknown as { __t12?: string }).__t12 = selector;
    }, selectors);
  /** The marked elements still in the document (not replaced), and whether the window survived. */
  const marked = (selectors: readonly string[]) =>
    page.evaluate(
      (list) => ({
        window: (globalThis as unknown as { __t12Window?: string }).__t12Window === "kept",
        elements: list.filter(
          (selector) =>
            (document.querySelector(selector) as unknown as { __t12?: string } | null)?.__t12 ===
            selector,
        ),
      }),
      selectors,
    );
  return { page, errors, dump, until, status, records, recordButton, dialog, answer, mark, marked };
}

type Page = Awaited<ReturnType<typeof openPage>>;

/** The create dialog's form selector: a collection page's New button opens it. */
const CREATE_FORM = "[role=dialog] form";

/**
 * Opens the create dialog with the New button inside `within` (the page's main by default) unless it
 * is open; returns its form.
 */
async function openCreate(on: Page, what = "the create dialog", within = "main") {
  const form = on.page.locator(CREATE_FORM);
  if ((await form.count()) === 0) {
    const button = on.page.locator(within).getByRole("button", { name: "New", exact: true });
    await on.until(`${what}: the page's New button`, async () => (await button.count()) > 0);
    await button.first().click();
  }
  await on.until(`${what} opens`, async () => (await form.count()) === 1);
  return form;
}

/** Pick `option` in the catalog `Select` labelled `label` in the open create dialog. */
async function choose(page: Page, label: string, option: string) {
  const section = page.page.locator(CREATE_FORM);
  await page.until(
    `select ${label} is rendered`,
    async () => (await section.locator(`button[aria-label="${label}"]`).count()) === 1,
  );
  await section.locator(`button[aria-label="${label}"]`).click();
  const item = page.page.locator(`[role=option]:has-text("${option}")`).first();
  await page.until(`option ${option} of ${label} is listed`, async () => (await item.count()) > 0);
  await item.click();
  await page.until(
    `${label} shows ${option}`,
    async () =>
      (await section.locator(`button[aria-label="${label}"]`).textContent())?.includes(option) ===
      true,
  );
}

// ---- the project agent surface, the classifier and Helm ----

/** Project agent tools; a fill must save and waits until its head is served. */
let projectToolInvocation = 0;
function projectTools(lane: Lane, key: string) {
  const context = {
    revision: 1 as const,
    transport: "mcp" as const,
    attachment: { revision: 1 as const, client: "pi" as const, key },
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await lane.runtime.agentComposition.surface.call(name, args, {
      ...context,
      invocationId: `ati1_b3:${(++projectToolInvocation).toString(16).padStart(32, "0")}`,
    });
    // oxlint-disable-next-line typescript/no-explicit-any -- the parsed result was untyped too.
    return (result as { structuredContent: any }).structuredContent;
  };
  /** One `application_write` entry; `metadata` and `confirmation` go in `top`, beside `operations`. */
  const write = (entry: Record<string, unknown>, top: Record<string, unknown> = {}) =>
    call("application_write", { operations: [entry], ...top });
  const fill = async (
    template: string,
    fills: Record<string, unknown>,
    placement: Record<string, unknown>,
  ) => {
    const result = await write({
      kind: "instance.create",
      template: { library: template },
      fills,
      placement,
    });
    expect(result.status, JSON.stringify(result)).toBe("saved");
    await waitForServed(lane, result.savedBasis.snapshot.head.seq);
    return result as { entries: [{ covered: boolean; unlinked?: readonly string[] }] };
  };
  return { call, write, fill };
}

/**
 * The project's source target as a host caller reaches it, for what no agent tool offers: the
 * catalog session's collection reads and an `application-write` batch save. Built from the runtime's session as
 * the runtime builds its own (and as catalog-assembly-runtime.test.ts does), except that a save is
 * not delivered: a history-sourced project serves the saved head on its next start.
 */
async function projectHost<T>(
  lane: Lane,
  use: (host: {
    readonly filler: ReturnType<typeof createProjectTemplateFillerV1>;
    readonly coordinator: ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>;
  }) => Promise<T>,
): Promise<T> {
  let result: T | undefined;
  await lane.session.useAuthoring(async (final) => {
    const filler = createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      history: lane.history,
      currentSnapshot: () => lane.session.acceptedSnapshot(),
      acceptedNormProject: (snapshot) =>
        readProjectAcceptedNormV1(
          { host: final.host, derivationContext: final.derivationContext },
          snapshot,
        ),
      normalize: (files) =>
        normalizeProjectSourcesForDerive(
          files.filter((file) => isCanonicalProjectModulePath(file.path)),
          {
            catalogRecords: NO_CATALOG_RECORDS_V1,
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
          },
        ),
    });
    try {
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: lane.history,
        derivationContext: final.derivationContext,
        deliver: async () => {},
        templates: filler,
      });
      result = await use({
        filler,
        coordinator: createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        }),
      });
    } finally {
      await filler.close();
    }
  });
  return result as T;
}

/** Helm's browser endpoints as the panel uses them: commands and the classifier's recorded turns. */
async function assistantOf(lane: Lane) {
  const helmClient = await browserClient(lane.runtime.browserUrl);
  let conversation: string | undefined;
  const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: helmClient.clientId };
  /** A fresh snapshot of the conversation: each read opens the client's one stream anew. */
  const state = async (): Promise<HelmState> => {
    if (conversation === undefined) throw new Error("no Helm conversation yet");
    const response = await fetch(new URL(CONVERSATION_PATHS_V1.events, lane.runtime.browserUrl), {
      headers: {
        ...headers,
        accept: "text/event-stream",
        [CONVERSATION_CURSORS_HEADER]: `${encodeURIComponent(conversation)}=`,
      },
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    let framed = "";
    let data: string | undefined;
    while (data === undefined) {
      const next = await reader.read();
      if (next.done) break;
      framed += new TextDecoder().decode(next.value);
      for (
        let end = framed.indexOf("\n\n");
        end !== -1 && data === undefined;
        end = framed.indexOf("\n\n")
      ) {
        const frame = framed.slice(0, end).split("\n");
        framed = framed.slice(end + 2);
        if (!frame.includes("event: history"))
          data = frame.find((line) => line.startsWith("data: "));
      }
    }
    await reader.cancel();
    if (data === undefined) throw new Error("helm stream ended before a snapshot");
    const record = ownHelmConversationRecordV1(JSON.parse(data.slice(6)));
    if (record.kind !== "snapshot") throw new Error("helm stream did not begin with a snapshot");
    return record.state;
  };
  let commandId = 0;
  const post = (path: string, body: unknown) =>
    fetch(new URL(path, lane.runtime.browserUrl), {
      method: "POST",
      headers: {
        ...headers,
        origin: new URL(lane.runtime.browserUrl).origin,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const command = async (value: Record<string, unknown>) => {
    if (value.type === "start") {
      // Serving and browser rendering do not prove the native source/asset handoff is ready.
      // Status uses the same fresh synchronization query and exact saved/accepted pair as the agent writer.
      try {
        await expect
          .poll(() => lane.runtime.status(), { timeout: 90_000, interval: 100 })
          .toMatchObject({
            sourceSynchronization: { kind: "synchronized" },
            correspondence: "synchronized",
          });
      } catch (error) {
        throw new Error(
          `helm start did not synchronize accepted source/assets: ${JSON.stringify(await lane.runtime.status())}`,
          { cause: error },
        );
      }
      if (conversation === undefined) {
        // A new Helm conversation is created on the collection and starts its child.
        const reply = ownConversationCreateReplyV1(
          await (
            await post(CONVERSATION_PATHS_V1.collection, {
              id: `project-classifier-${++commandId}`,
              kind: "helm",
            })
          ).json(),
        );
        expect(reply.ok, JSON.stringify(reply)).toBe(true);
        if (reply.ok) conversation = reply.conversationId;
        return;
      }
    }
    const current = await state();
    const response = await post(conversationCommandsPathV1(conversation!), {
      id: `project-classifier-${++commandId}`,
      command: value,
      ...(current.contextToken === null ? {} : { expectedContextToken: current.contextToken }),
    });
    const result = await response.json();
    expect(result.ok, JSON.stringify(result)).toBe(true);
  };
  const classifierRecords = async () =>
    (await state()).messages.flatMap((message) =>
      message.role === "custom" && message.customType === "karst-classifier"
        ? [ownHelmClassifierRecordV1(message.details)]
        : [],
    );
  /** Sends `value` and returns the classifier turn it recorded, once no turn runs. */
  const classifierTurn = async (value: Record<string, unknown>) => {
    const before = (await classifierRecords()).length;
    await command(value);
    await expect
      .poll(
        async () =>
          (await state()).classifierTurn === null && (await classifierRecords()).length > before,
        { timeout: 90_000, interval: 100 },
      )
      .toBe(true);
    return (await classifierRecords()).at(-1)!;
  };
  return { command, classifierTurn };
}

/**
 * The lists case (slots A-C) and the detail journey (slots E-H) share one stack and one board, each
 * filling its own slots. The lists case runs first: its binding assertions need the board's first
 * fills. The detail case clears the rows the lists case left before it seeds its own.
 */
describe("library templates filled into the durable board", () => {
  let lane: Lane;
  let serving: Awaited<ReturnType<typeof waitForServed>>;
  let head: ProgramRevisionId;
  // Started by the first case to run: the lifecycle helpers poll with `expect.poll`, which runs only inside a test.
  let started: Promise<void> | undefined;
  const ready = () =>
    (started ??= (async () => {
      sharedStack = true;
      const selected = await lifecycleFixture(
        { "src/app.tsx": APP, "src/schema.ts": SCHEMA },
        {},
        [],
        { programs: true, builtCatalog: true },
      );
      lane = await startRuntime(selected);
      serving = await waitForServed(lane, 0);
      const probeSaved = await saved(lane, PROBE, [{ path: PROBE_MAIN, source: PROBE_SOURCE }]);
      head = (await saved(lane, BOARD, [{ path: BOARD_MAIN, source: BOARD_SOURCE }])).revision
        .revisionId;
      await eligibleAt(lane, PROBE, serving, probeSaved.revision.revisionId);
      await eligibleAt(lane, BOARD, serving, head);
    })());
  afterAll(async () => {
    sharedStack = false;
    await cleanupLifecycle();
  }, 120_000);

  /**
   * List A brings only the set-field row action (`ConfirmedAction`). Fill B (linked create on tasks)
   * adds the admitted client host binding `CreateRecordForm` without changing the execution policy
   * or existing bindings. Fill C (remove and create on projects) adds the server binding `remove`.
   * Both fills update in place and retain corresponding DOM.
   */
  it("fills library templates into a durable program, adds admitted bindings in place, and runs set-field, create, create with a link and remove through cancel and confirm", async () => {
    await ready();
    const probe = probeOf(lane);
    const alpha = await probe.seedProject("Alpha", "active");
    const beta = await probe.seedProject("Beta", "active");
    const gamma = await probe.seedProject("Gamma", "active");
    await probe.seedTask("Seeded task", alpha.id);
    expect(await probe.projects()).toEqual([
      { id: alpha.id, title: "Alpha", status: "active" },
      { id: beta.id, title: "Beta", status: "active" },
      { id: gamma.id, title: "Gamma", status: "active" },
    ]);

    const facts = await schemaFacts();
    const fills = fillsFor(lane);
    const fill = async (slot: Slot, fills: ProgramTemplateFillRequestV1["fills"]) => {
      const result = filled(
        await lane.programs.fillTemplate({
          programId: BOARD,
          expectedHead: head,
          template: { library: "RecordList" },
          placement: into(slot),
          fills,
        }),
      );
      head = result.revision.revisionId;
      return result;
    };

    // (a) Projects in a table: archive a row. The server Where literal goes through the
    // installed checker verdict before this fill may use the covered path.
    const listA = await fill("SlotA", {
      collection: literal("projects"),
      titleField: field("title"),
      detailField: field("status"),
      sortDescending: literal(false),
      presentation: literal("table"),
      where: literal({ status: { in: ["active", "archived"] } }),
      rowActions: fills.rowActions("SetFieldAction", {
        field: field("status"),
        value: literal("archived"),
        confirm: literal(true),
      }),
    });
    expect(listA).toMatchObject({
      covered: true,
      fastPath: true,
      slowPath: null,
      uncovered: [],
      isHead: true,
    });
    const clientA = listA.revision.material.sharedProfiles.client;
    expect(
      clientA.hostBindings.some(
        (row) => row.specifier === "karst/catalog" && row.exportName === "CreateRecordForm",
      ),
    ).toBe(false);
    await eligibleAt(lane, BOARD, serving, listA.revision.revisionId);

    const page = await openPage(lane.runtime.browserUrl);
    await page.until(
      "list A renders the seeded rows",
      async () =>
        JSON.stringify(await page.records("SlotA")) ===
        JSON.stringify(["Alpha|active", "Beta|active", "Gamma|active"]),
    );
    expect(await page.status()).toMatchObject({
      phase: "running",
      runningRevision: listA.revision.revisionId,
      error: null,
    });

    // (b) A second fill into the same program: tasks with a create holding a link, in slot B. Its create form
    // adds a qualified client host binding. The execution policy and existing bindings stay the
    // same, so the live mount updates slot B in place and keeps Main and slot A's DOM.
    const MARKED = ["#app-title", "#board-root", "#board-title", "#slot-a"];
    await page.mark(MARKED);
    const listB = await fill("SlotB", {
      collection: literal("tasks"),
      titleField: field("label"),
      detailField: field("projectId"),
      sortDescending: literal(false),
      presentation: literal("table"),
      toolbarActions: fills.toolbarActions(
        libraryCreateFieldsV1(facts.collections.tasks!, { links: true }),
      ),
    });
    expect(listB).toMatchObject({ covered: true, fastPath: true, slowPath: null, uncovered: [] });
    expect(listB.instanceKey).not.toBe(listA.instanceKey);
    const clientB = listB.revision.material.sharedProfiles.client;
    // List B's instance module joins the module profiles; every existing row stays.
    expect(clientB).toEqual({
      ...clientA,
      modules: clientB.modules,
      hostBindings: clientB.hostBindings,
    });
    expect(clientB.modules).toEqual(
      expect.arrayContaining([
        ...clientA.modules,
        { modulePath: `karst-programs/${BOARD}/tasks-record-list.tsx`, profile: "relaxed" },
      ]),
    );
    expect(clientB.modules).toHaveLength(clientA.modules.length + 1);
    expect(
      clientB.hostBindings.some(
        (row) => row.specifier === "karst/catalog" && row.exportName === "CreateRecordForm",
      ),
    ).toBe(true);
    expect(clientB.hostBindings).toEqual(expect.arrayContaining([...clientA.hostBindings]));
    // Projects declare a title, so the projectId column shows it.
    await page.until(
      "list B renders beside list A",
      async () =>
        JSON.stringify(await page.records("SlotB")) === JSON.stringify(["Seeded task|Alpha"]),
    );
    await page.until(
      "the mount runs the second fill",
      async () => (await page.status())?.runningRevision === listB.revision.revisionId,
    );
    expect(await page.status()).toMatchObject({ phase: "running", error: null, resetSignals: [] });
    expect(await page.marked(MARKED)).toEqual({ window: true, elements: MARKED });
    expect(await page.records("SlotA")).toEqual(["Alpha|active", "Beta|active", "Gamma|active"]);

    // (c) Set-field: cancel changes nothing; confirm writes the row. A program gets no live
    // refresh (its lists poll every 30 seconds), so each write below is read back through the probe.
    await (await page.recordButton("SlotA", "Alpha", 'Set status to "archived"')).click();
    await page.until(
      "set-field confirmation names the fill",
      async () =>
        (await page.dialog().textContent())?.includes(
          'Set status to "archived" on this record in projects',
        ) === true,
    );
    await page.answer("Cancel");
    expect((await probe.projects()).find((row) => row.id === alpha.id)?.status).toBe("active");
    expect(await page.records("SlotA")).toEqual(["Alpha|active", "Beta|active", "Gamma|active"]);
    await (await page.recordButton("SlotA", "Alpha", 'Set status to "archived"')).click();
    await page.answer("Confirm");
    await expect
      .poll(async () => (await probe.projects()).find((row) => row.id === alpha.id)?.status)
      .toBe("archived");

    // (f) Create on tasks, whose project relationship is required: list B's New opens the create
    // dialog, whose picker loads the projects by their collection title, and the created row
    // carries the selected id.
    const formB = await openCreate(page, "list B's create dialog", "#slot-b");
    await formB.getByLabel("Label", { exact: true }).fill("Write spec");
    await choose(page, "Project", "Beta");
    // Create writes at once, without a confirmation dialog, and closes the create dialog.
    await formB.locator('button[type="submit"]').click();
    await page.until("the create dialog closes", async () => (await formB.count()) === 0);
    expect(await page.dialog().count()).toBe(0);
    await expect
      .poll(async () => (await probe.tasks()).map(({ label, projectId }) => ({ label, projectId })))
      .toEqual([
        { label: "Seeded task", projectId: alpha.id },
        { label: "Write spec", projectId: beta.id },
      ]);

    // (d) Remove and create, in a third fill (projects as cards, slot C). It adds only a server
    // binding (`remove`); the create form's binding is already there. The live mount takes it in
    // place: same page, same activation, `Main`'s and slot A's DOM survive. List C's `createSignal(0)`
    // is the same interned call as list A's; each resolves by the declaration that lexically
    // contains it, so no signal is reported reset (#1033).
    await page.mark(MARKED);
    const listC = await fill("SlotC", {
      collection: literal("projects"),
      titleField: field("title"),
      detailField: field("status"),
      sortDescending: literal(false),
      presentation: literal("cards"),
      rowActions: fills.rowActions("RemoveRecordAction"),
      toolbarActions: fills.toolbarActions(libraryCreateFieldsV1(facts.collections.projects!)),
    });
    expect(listC).toMatchObject({ covered: true, fastPath: true, slowPath: null, uncovered: [] });
    await page.until(
      "list C renders",
      async () =>
        JSON.stringify(await page.records("SlotC")) ===
        JSON.stringify(["Alpha|archived", "Beta|active", "Gamma|active"]),
    );
    await page.until(
      "the mount runs the third fill",
      async () => (await page.status())?.runningRevision === listC.revision.revisionId,
    );
    expect(await page.status()).toMatchObject({ phase: "running", error: null, resetSignals: [] });
    expect(await page.marked(MARKED)).toEqual({ window: true, elements: MARKED });

    // (e) Create, from list C's New, writes the row.
    const formC = await openCreate(page, "list C's create dialog", "#slot-c");
    await formC.getByLabel("Title", { exact: true }).fill("Delta");
    await choose(page, "Status", "active");
    await formC.locator('button[type="submit"]').click();
    await expect
      .poll(async () => (await probe.projects()).map(({ title, status }) => `${title}:${status}`))
      .toEqual(["Alpha:archived", "Beta:active", "Delta:active", "Gamma:active"]);

    await (await page.recordButton("SlotC", "Gamma", "Delete")).click();
    await page.until(
      "remove confirmation names the fill",
      async () =>
        (await page.dialog().textContent())?.includes("Delete this record from projects") === true,
    );
    await page.answer("Cancel");
    expect((await probe.projects()).map((row) => row.title)).toEqual([
      "Alpha",
      "Beta",
      "Delta",
      "Gamma",
    ]);
    await (await page.recordButton("SlotC", "Gamma", "Delete")).click();
    await page.answer("Confirm");
    await expect
      .poll(async () => (await probe.projects()).map((row) => row.title))
      .toEqual(["Alpha", "Beta", "Delta"]);

    expect(page.errors).toEqual([]);
  }, 600_000);

  // Master-detail selection, one DataSource feeding two views and the derived DataTableElement's
  // columns, sort and search are proven over the mounted client in
  // client-compiler/test/program-template-selection.test.ts; the journey below keeps
  // the server-backed rows (EditRecordAction's confirmed write, filtered AggregateCard).
  it("runs detail sections, server search, dashboard charts, CSV download, confirmed file upload and form file fields", async () => {
    await ready();
    const probe = probeOf(lane);
    await probe.call("reset");
    const alpha = await probe.seedProject("Alpha", "active", 12);
    const beta = await probe.seedProject("Beta", "archived", 3);
    for (let index = 0; index < 53; index++) await probe.seedProject(`Extra ${index}`, "active", 1);
    await probe.seedTask("Alpha task", alpha.id);
    await probe.seedTask("Beta task", beta.id);
    const tables = lane.programs.libraryTemplates().templates;
    const child = (name: string, fills: Record<string, TemplateFillValue>): TemplateFillValue => ({
      kind: "child-template",
      table: tables.get(name)!.table,
      fills,
    });
    const children = (
      items: readonly { name: string; fills: Record<string, TemplateFillValue> }[],
    ): TemplateFillValue => ({
      kind: "child-list",
      items: items.map(({ name, fills }) => ({ table: tables.get(name)!.table, fills })),
    });
    const fill = async (template: string, slot: Slot, fills: Record<string, TemplateFillValue>) => {
      const result = filled(
        await lane.programs.fillTemplate({
          programId: BOARD,
          expectedHead: head,
          template: { library: template },
          placement: into(slot),
          fills,
        }),
      );
      expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
      head = result.revision.revisionId;
    };
    const list = {
      titleField: field("title"),
      detailField: field("status"),
      sortDescending: literal(false),
      presentation: literal("table"),
      pageSize: literal(100),
    };
    await fill("Selection", "SlotE", {
      collection: literal("projects"),
      list: child("RecordList", {
        ...list,
        detailField: field("photo"),
        toolbarActions: children([{ name: "CreateRecordAction", fills: {} }]),
        rowActions: children([
          { name: "OpenRecordAction", fills: { rowId: scope("rowId"), select: scope("select") } },
          {
            name: "UploadFileAction",
            fills: {
              field: field("photo"),
              accept: literal("image/png,image/jpeg,image/gif,image/webp,image/svg+xml"),
              rowId: scope("rowId"),
            },
          },
          { name: "EditRecordAction", fills: { rowId: scope("rowId") } },
        ]),
      }),
      detail: child("RecordDetail", {
        id: scope("selectedId"),
        sections: children([
          {
            name: "RelatedRecordList",
            fills: {
              relatedCollection: literal("tasks"),
              parentField: field("projectId"),
              columns: literal([{ key: "label", header: "Task" }]),
              id: scope("id"),
            },
          },
          {
            name: "InlineEditField",
            fills: { field: field("title"), id: scope("id"), record: scope("record") },
          },
        ]),
      }),
    });
    await fill("Filter", "SlotF", {
      collection: literal("projects"),
      content: child("RecordList", { ...list, query: scope("query"), searchField: field("title") }),
    });
    // The exact dashboard construction taught in the Templates guidance: Grid owns Col parts.
    await fill("GridElement", "SlotG", {
      cols: literal(3),
      children: children([
        {
          name: "ColElement",
          fills: {
            children: child("CountCard", {
              collection: literal("projects"),
              label: literal("Project count"),
            }),
          },
        },
        {
          name: "ColElement",
          fills: {
            children: child("AggregateCard", {
              collection: literal("projects"),
              valueField: field("priority"),
              label: literal("Priority total"),
            }),
          },
        },
        {
          name: "ColElement",
          fills: {
            children: child("CollectionChart", {
              collection: literal("projects"),
              groupField: field("status"),
              kind: literal("bar"),
              label: literal("Projects by status"),
            }),
          },
        },
        {
          name: "ColElement",
          fills: {
            children: child("AggregateCard", {
              collection: literal("projects"),
              valueField: field("priority"),
              label: literal("Active priority"),
              where: literal({ status: { equals: "active" } }),
            }),
          },
        },
      ]),
    });
    await fill("ExportCsvAction", "SlotH", {
      collection: literal("projects"),
      columns: literal([
        { key: "title", header: "Project" },
        { key: "status", header: "Status" },
      ]),
    });
    await eligibleAt(lane, BOARD, serving, head);
    const page = await openPage(lane.runtime.browserUrl);
    await page.until(
      "master list renders all 55 records",
      async () => (await page.page.locator("#slot-e tbody tr").count()) === 55,
    );
    await (await page.recordButton("SlotE", "Alpha", "Open")).click();
    await page.until("detail provides the parent id to its related list", async () =>
      page.page.evaluate(() => {
        const text = document.querySelector("#slot-e")?.textContent ?? "";
        return text.includes("Alpha task") && !text.includes("Beta task");
      }),
    );
    await page.page.locator('#slot-e button[aria-label="Edit Title"]').click();
    await page.page
      .locator("#slot-e form")
      .getByLabel("Title", { exact: true })
      .fill("Alpha edited");
    // Save writes at once, without a confirmation dialog.
    await page.page.locator('#slot-e button:has-text("Save")').click();
    await expect
      .poll(async () => (await probe.projects()).find((row) => row.id === alpha.id)?.title)
      .toBe("Alpha edited");
    // A program gets no live refresh: a write shows in its views at their 30-second poll,
    // so each check of a write below reloads instead.
    await page.page.reload();
    await page.until(
      "the reloaded master list renders all 55 records",
      async () => (await page.page.locator("#slot-e tbody tr").count()) === 55,
    );
    await (await page.recordButton("SlotE", "Alpha edited", "Open")).click();
    await page.until("the reopened detail and its editor show the save", async () =>
      page.page.evaluate(
        () =>
          [...document.querySelectorAll("#slot-e dd")].some(
            (node) => node.textContent === "Alpha edited",
          ) &&
          document.querySelector("#slot-e [data-inline-field-value]")?.textContent ===
            "Alpha edited",
      ),
    );

    await page.page.locator("#slot-f input").first().fill("Beta");
    await page.until("Filter reloads RecordList on the server", async () =>
      page.page.evaluate(
        () =>
          JSON.stringify(
            [...document.querySelectorAll("#slot-f tbody tr")].map((row) => row.textContent),
          ) === JSON.stringify(["Betaarchived"]),
      ),
    );
    await page.page.locator("#slot-f input").first().fill("");
    await page.until(
      "empty search restores all 55 rows",
      async () => (await page.page.locator("#slot-f tbody tr").count()) === 55,
    );
    await page.until("dashboard renders stats and a painted chart", async () =>
      page.page.evaluate(() => {
        // A Statistic's root is labelled by its label; the value follows the label.
        const shown = [...document.querySelectorAll("#slot-g [aria-labelledby]")].map((root) => {
          const label = document.getElementById(root.getAttribute("aria-labelledby")!);
          return [label?.textContent, label?.nextElementSibling?.textContent];
        });
        const stats = [
          ["Project count", "55"],
          ["Priority total", "68"],
          ["Active priority", "65"],
        ].every(([label, value]) =>
          shown.some(([shownLabel, shownValue]) => shownLabel === label && shownValue === value),
        );
        const canvas = document.querySelector<HTMLCanvasElement>("#slot-g canvas");
        return (
          stats &&
          canvas !== null &&
          canvas.width > 0 &&
          (canvas
            .getContext("2d")
            ?.getImageData(0, 0, canvas.width, canvas.height)
            .data.some((value) => value !== 0) ??
            false)
        );
      }),
    );

    // The export downloads at once, without a confirmation dialog.
    const downloadPromise = page.page.waitForEvent("download");
    await page.page.locator("#slot-h button").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("projects.csv");
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    const csv = (await readFile(downloadPath!, "utf8")).split("\r\n");
    expect(csv[0]).toBe("Project,Status");
    expect(csv.slice(1).filter(Boolean).sort()).toEqual(
      [
        "Alpha edited,active",
        "Beta,archived",
        ...Array.from({ length: 53 }, (_, index) => `Extra ${index},active`),
      ].sort(),
    );

    // Cancel before any file is sent; confirm then attaches one PNG through program server sites.
    await (await page.recordButton("SlotE", "Alpha", "Upload file")).click();
    await page.answer("Cancel");
    await (await page.recordButton("SlotE", "Alpha", "Upload file")).click();
    await page
      .dialog()
      .locator('input[type="file"]')
      .setInputFiles({
        name: "写真.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    await page.answer("Confirm");
    await page.page.reload();
    await page.until("the uploaded file becomes a table thumbnail", async () =>
      page.page.evaluate(() => {
        const image = document.querySelector<HTMLImageElement>("#slot-e tbody img");
        return image !== null && image.complete && image.naturalWidth === 1;
      }),
    );
    await (await page.recordButton("SlotE", "Alpha edited", "Open")).click();
    await page.until("RecordDetail renders the attached image", async () =>
      page.page.evaluate(() => {
        const image = document.querySelector<HTMLImageElement>("#slot-e dd img");
        return image !== null && image.complete && image.naturalWidth === 1;
      }),
    );

    // EditRecordAction: the dialog loads the current record; Save writes at once, and reopening
    // reloads the saved value.
    await (await page.recordButton("SlotE", "Beta", "Edit")).click();
    const edit = page.page.locator('[role="dialog"] form');
    await page.until("edit loads the current title", async () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')].some(
          (input) => input.value === "Beta",
        ),
      ),
    );
    await edit.getByLabel("Title", { exact: true }).fill("Beta edited");
    await edit.locator('button[type="submit"]').click();
    await expect
      .poll(async () => (await probe.projects()).find((row) => row.id === beta.id)?.title)
      .toBe("Beta edited");
    await page.page.reload();
    await page.until("the reloaded list shows the edit", async () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("#slot-e tbody tr")].some(
          (row) => row.textContent?.includes("Beta edited") === true,
        ),
      ),
    );
    await (await page.recordButton("SlotE", "Beta edited", "Edit")).click();
    await page.until("reopening edit reloads the current title", async () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')].some(
          (input) => input.value === "Beta edited",
        ),
      ),
    );
    await page.page.keyboard.press("Escape");

    // The forms' file fields: each submit grants by field name, uploads, then writes { ref, name }.
    /** A blank PNG `width` pixels wide, so each upload shows as its own thumbnail. */
    const png = (width: 2 | 3) =>
      Buffer.from(
        width === 2
          ? "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAAAAADRSSBWAAAAC0lEQVR4nGNgYAAAAAMAAbitOmMAAAAASUVORK5CYII="
          : "iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
        "base64",
      );
    const thumbnail = (title: string, width: number) =>
      page.until(`${title}'s row shows a ${width}-pixel-wide thumbnail`, async () =>
        page.page.evaluate(
          ([wanted, wide]) =>
            [...document.querySelectorAll("#slot-e tbody tr")].some((row) => {
              const image = row.querySelector<HTMLImageElement>("img");
              return (
                row.textContent?.includes(wanted) === true &&
                image !== null &&
                image.complete &&
                image.naturalWidth === wide
              );
            }),
          [title, width] as const,
        ),
      );
    // The edit form shows Alpha's uploaded photo; Remove and a new file replace it on Save.
    await (await page.recordButton("SlotE", "Alpha edited", "Edit")).click();
    const editForm = page.page.locator('[role="dialog"] form');
    await page.until("edit shows the stored photo", async () =>
      page.page.evaluate(
        () => document.querySelector('[role="dialog"] [data-slot="stored-file"]') !== null,
      ),
    );
    await editForm.locator('button[aria-label="Remove Photo"]').click();
    await editForm
      .locator('input[type="file"]')
      .setInputFiles({ name: "wide.png", mimeType: "image/png", buffer: png(2) });
    await editForm.locator('button[type="submit"]').click();
    await expect.poll(() => probe.photo("Alpha edited")).toMatchObject({ name: "wide.png" });
    // Create: the new record holds its file from the one submit.
    const createForm = await openCreate(page, "the projects create dialog", "#slot-e");
    await createForm.getByLabel("Title", { exact: true }).fill("Gamma");
    await choose(page, "Status", "active");
    await createForm
      .locator('input[type="file"]')
      .setInputFiles({ name: "wider.png", mimeType: "image/png", buffer: png(3) });
    await createForm.locator('button[type="submit"]').click();
    await expect.poll(() => probe.photo("Gamma")).toMatchObject({ name: "wider.png" });
    await page.page.reload();
    await thumbnail("Alpha edited", 2);
    await thumbnail("Gamma", 3);
    expect(page.errors).toEqual([]);
  }, 600_000);
});

/**
 * AppShell over a starter with a Tasks page and the
 * narrow-viewport menu. A later page adding its own link runs in the CRUD recipe journey; the
 * two-step create form's steps are proven in catalog confirming-composites.test.tsx. The starter's
 * entry and its empty `src/app-config.ts`: no document title, no description and an untitled nav,
 * until one source edit names the app and the open document takes the name in place.
 */
it("wraps project pages in AppShell with client navigation and closes the narrow menu on navigation", async () => {
  // The release starter: its theme stylesheet compiles the catalog's responsive utilities, which
  // decide whether the wide sidebar or the narrow top bar shows.
  expect(STARTER_SOURCES["src/routes/index.tsx"]).toContain('<main class="min-h-screen" />');
  // A created project declares `@lucide/solid`; the shell's icon fill imports from it.
  const selected = await lifecycleFixture(STARTER_SOURCES, STARTER_ROUTING, [], {
    programs: true,
    builtCatalog: true,
    helm: true,
    packages: [TEST_LUCIDE_PACKAGE],
  });
  const lane = await startRuntime(selected);
  await waitForServed(lane, 0);
  const { fill } = projectTools(lane, "project-shell-journey");
  const listOf = (
    titleField: string,
    detailField: string,
    emptyText: string,
    extra: Record<string, unknown> = {},
  ) => ({
    kind: "child-template",
    template: { library: "RecordList" },
    fills: {
      titleField: field(titleField),
      detailField: field(detailField),
      sortDescending: literal(false),
      presentation: literal("table"),
      emptyText: literal(emptyText),
      ...extra,
    },
  });

  // (1) The starter, a Tasks preset and the shell, whose menu lists Home.
  await fill(
    "Tasks",
    { dueDate: literal(false), notes: literal(true), assignee: literal(false) },
    { kind: "new-module", path: "src/Tasks.ts" },
  );
  await fill(
    "AppShell",
    {
      navigation: {
        kind: "child-template",
        template: { library: "AppShellNav" },
        // Untitled: the nav shows the app's name from src/app-config.ts.
        fills: {
          items: literal([{ label: "Home", href: "/", icon: "house" }]),
        },
      },
    },
    { kind: "route", path: "src/AppShell.tsx" },
  );
  // (2) The Tasks page; its New button (a two-step create dialog) marks the page. Its create appends
  // the page's link to the shell's menu.
  const tasksPage = await fill(
    "CollectionPage",
    {
      collection: literal("task"),
      list: listOf("title", "status", "No tasks yet", {
        toolbarActions: {
          kind: "child-list",
          items: [
            {
              template: { library: "CreateRecordAction" },
              fills: {
                steps: literal([
                  { label: "Basics", fields: ["title"] },
                  { label: "Details", fields: ["status", "notes"] },
                ]),
              },
            },
          ],
        },
      }),
    },
    // The starter's pages are files under src/routes: a page takes its URL's route file.
    { kind: "route", path: "src/routes/task/index.tsx" },
  );
  // A batch create reports the static pages no navigation links as `unlinked`; the menu is read below.
  expect(tasksPage.entries[0]).not.toHaveProperty("unlinked");
  // The shell wraps the Router's outlet; the entry's head tags stay siblings before the Router.
  const accepted = await lane.history.loadAcceptedRevision(
    lane.session.acceptedSnapshot().accepted,
  );
  if (accepted.kind !== "loaded") throw new Error(JSON.stringify(accepted));
  const entry = new TextDecoder().decode(
    accepted.material.source.files.find((file) => file.path === "src/app.tsx")!.bytes,
  );
  expect(entry).toMatch(
    /provideApp\(app\);\s*return \(\s*<>\s*<Title>\{app\.title \?\? app\.name \?\? "Karst"\}<\/Title>\s*<Show[\s\S]*<\/Show>\s*<Router>\s*\{\(props\) => <AppShell>\s*<Errored fallback=\{\(error, reset\) => <ErrorState error=\{error\(\)\} onRetry=\{reset\} \/>\}>\s*\{props\.children\}\s*<\/Errored>\s*<\/AppShell>\}\s*<\/Router>\s*<\/>/u,
  );

  const page = await openPage(lane.runtime.browserUrl);
  const nav = () =>
    page.page.evaluate(() =>
      [...document.querySelectorAll<HTMLAnchorElement>('a[data-sidebar="menu-button"]')].map(
        (link) => ({
          label: link.textContent?.trim() ?? "",
          href: link.getAttribute("href"),
          current: link.getAttribute("aria-current") === "page",
        }),
      ),
    );
  const navIs = async (expected: readonly { label: string; href: string; current: boolean }[]) =>
    JSON.stringify(await nav()) === JSON.stringify(expected);
  /**
   * The page's `<main>` holding `text`, or the empty starter's empty `<main>` when null (the project
   * shell's application mount is a div), sits in the AppShell outlet, beside (not inside) the
   * navigation.
   */
  const inShell = (text: string | null) =>
    page.page.evaluate((wanted) => {
      const content = [...document.querySelectorAll("main")]
        .filter((main) =>
          wanted === null
            ? main.matches("main.min-h-screen:empty")
            : main.textContent?.includes(wanted) === true,
        )
        .at(-1);
      const outlet = content?.closest(".min-w-0.flex-1");
      const trigger = document.querySelector('[data-sidebar="trigger"]');
      return (
        outlet != null &&
        trigger !== null &&
        outlet.parentElement!.contains(trigger) &&
        !outlet.contains(trigger)
      );
    }, text);
  const pathname = () => page.page.evaluate(() => location.pathname);
  /** The document title, each description `<meta>`'s content and the wide nav's title text. */
  const appHead = () =>
    page.page.evaluate(() => [
      document.title,
      ...[...document.head.querySelectorAll('meta[name="description"]')].map((meta) =>
        meta.getAttribute("content"),
      ),
      document.querySelector('[data-sidebar="header"]')?.textContent ?? null,
    ]);
  const markWindow = () =>
    page.page.evaluate(() => {
      (globalThis as unknown as { __w4Window?: string }).__w4Window = "kept";
    });
  const windowKept = () =>
    page.page.evaluate(
      () => (globalThis as unknown as { __w4Window?: string }).__w4Window === "kept",
    );
  /** The task page's New button, which opens its two-step create dialog, marks the page. */
  const taskPageShown = () =>
    page.page.evaluate(() =>
      [...document.querySelectorAll("main button")].some(
        (node) => node.textContent?.trim() === "New",
      ),
    );

  await page.until("the shell lists Home and Tasks, Home current", async () =>
    navIs([
      { label: "Home", href: "/", current: true },
      { label: "Tasks", href: "/task", current: false },
    ]),
  );
  await page.until("the starter landing renders in the shell outlet", async () => inShell(null));
  // `app = {}`: the starter's fallback title, no description tag and an untitled nav.
  expect(await appHead()).toEqual(["Karst", ""]);
  // A source edit names the app: the entry re-runs in place, the nav reads the name and the
  // hand-written `/` takes it as its title; the window marker shows no reload.
  await markWindow();
  await submitSource(lane, "app name", {
    "src/app-config.ts": `import type { AppConfig } from "karst/catalog";\n\nexport const app: AppConfig = { name: "Task Tracker" };\n`,
  });
  await waitForServed(lane, lane.session.acceptedSnapshot().head.seq);
  await page.until(
    "the nav and the document title read the app's name",
    async () =>
      JSON.stringify(await appHead()) === JSON.stringify(["Task Tracker", "Task Tracker"]),
  );
  expect(await pathname()).toBe("/");
  expect(await windowKept()).toBe(true);
  // The Home link's icon fill renders its Lucide icon; the Tasks link has none.
  expect(
    await page.page.evaluate(() =>
      ["/", "/task"].map(
        (href) =>
          document.querySelector(`a[data-sidebar="menu-button"][href="${href}"] svg`) !== null,
      ),
    ),
  ).toEqual([true, false]);
  await markWindow();
  await page.page.locator('a[data-sidebar="menu-button"][href="/task"]').click();
  // The filled list page titles the document with its heading's text and the app's name.
  await page.until(
    "the task page is titled with its plural label and the app's name",
    async () =>
      (await pathname()) === "/task" &&
      (await page.page.evaluate(() => document.title)) === "Tasks - Task Tracker",
  );
  await page.until(
    "the Tasks link navigates to the task page",
    async () => (await pathname()) === "/task" && (await taskPageShown()),
  );
  expect(await windowKept()).toBe(true);
  expect(await nav()).toEqual([
    { label: "Home", href: "/", current: false },
    { label: "Tasks", href: "/task", current: true },
  ]);
  await page.until("the task page renders in the shell outlet", async () =>
    inShell("No tasks yet"),
  );
  // Still the page's title once the list has rendered: the entry's default did not replace it.
  expect(await page.page.evaluate(() => document.title)).toBe("Tasks - Task Tracker");
  await page.page.locator('a[data-sidebar="menu-button"][href="/"]').click();
  await page.until(
    "the Home link navigates back and the default title returns",
    async () =>
      (await pathname()) === "/" &&
      (await inShell(null)) &&
      (await page.page.evaluate(() => document.title)) === "Task Tracker",
  );
  expect(await windowKept()).toBe(true);
  expect((await nav()).map((link) => link.current)).toEqual([true, false]);

  // A page whose read fails shows the starter's ErrorState in the shell outlet, the nav beside it,
  // with the server function's thrown answer and no code; a later navigation renders the next page.
  await submitSource(
    lane,
    "failing page",
    {},
    {
      "src/routes/broken/index.tsx":
        'import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n\n' +
        'const loadReport = query(async () => {\n  "use server";\n  throw new Error("The report is not ready.");\n}, "report");\n\n' +
        "export default function Broken() {\n  const report = createMemo(async () => await loadReport());\n  return <main>{report()}</main>;\n}\n",
    },
  );
  await waitForServed(lane, lane.session.acceptedSnapshot().head.seq);
  // A client navigation: the Router takes a click on any same-origin link.
  await page.page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/broken";
    document.body.append(link);
    link.click();
    link.remove();
  });
  const failedInShell = () =>
    page.page.evaluate(() => {
      const failed = document.querySelector('[data-slot="error-state"]');
      const outlet = failed?.closest(".min-w-0.flex-1");
      const trigger = document.querySelector('[data-sidebar="trigger"]');
      return outlet != null && trigger !== null && !outlet.contains(trigger)
        ? failed!.textContent
        : null;
    });
  await page.until(
    "the failed page shows ErrorState in the shell outlet",
    async () =>
      (await failedInShell()) === "Something went wrong.The report is not ready.Try again",
  );
  expect((await nav()).map((link) => link.label)).toEqual(["Home", "Tasks"]);
  await page.page.locator('a[data-sidebar="menu-button"][href="/task"]').click();
  await page.until(
    "a later navigation renders the task page",
    async () =>
      (await pathname()) === "/task" &&
      (await taskPageShown()) &&
      (await page.page.evaluate(
        () => document.querySelector('[data-slot="error-state"]') === null,
      )),
  );
  await page.page.locator('a[data-sidebar="menu-button"][href="/"]').click();
  await page.until(
    "Home renders again",
    async () => (await pathname()) === "/" && (await inShell(null)),
  );

  // (3) Narrow: the menu is closed, the trigger opens it, and a link navigates and closes it.
  // Helm starts closed in a fresh tab, so its panel does not cover the narrow application.
  await page.page.locator('[data-helm-shell][data-state="closed"]').waitFor({ state: "attached" });
  await page.page.setViewportSize({ width: 390, height: 4000 });
  await page.until("the narrow layout hides the menu", async () => (await nav()).length === 0);
  await markWindow();
  await page.page.locator('[data-sidebar="trigger"]').click();
  await page.until("the trigger opens the menu", async () =>
    navIs([
      { label: "Home", href: "/", current: true },
      { label: "Tasks", href: "/task", current: false },
    ]),
  );
  await page.page.locator('a[data-sidebar="menu-button"][href="/task"]').click();
  await page.until(
    "choosing Task navigates and closes the menu",
    async () =>
      (await pathname()) === "/task" && (await taskPageShown()) && (await nav()).length === 0,
  );
  expect(await windowKept()).toBe(true);
  expect(page.errors).toEqual([]);
}, 600_000);

// ---- live refresh by read table ----

const WORK_PRELOAD = pathToFileURL(
  join(import.meta.dirname, "../../../tools/work-counters/preload.mjs"),
).href;

/**
 * One stack for the describe that calls it, over `sources` (the release starter by default),
 * started by its first case and closed after its last. The runtime's Node children, the host child
 * among them, load the work-counter preload and write their marks under `work`; the environment is
 * restored when the stack closes.
 */
function workCountedStack(
  configuration: Readonly<Record<string, unknown>>,
  sources: Readonly<Record<string, string>> = STARTER_SOURCES,
) {
  let started: Promise<{ readonly lane: Lane; readonly work: string }> | undefined;
  let restore: (() => Promise<void>) | undefined;
  afterAll(async () => {
    sharedStack = false;
    await cleanupLifecycle();
    await restore?.();
  }, 120_000);
  return () =>
    (started ??= (async () => {
      sharedStack = true;
      const selected = await lifecycleFixture(sources, configuration, [], {
        programs: true,
        builtCatalog: true,
      });
      const work = await mkdtemp(join(tmpdir(), "karst-query-work-"));
      const previous = {
        NODE_OPTIONS: process.env.NODE_OPTIONS,
        KARST_WORK_OUTPUT: process.env.KARST_WORK_OUTPUT,
      };
      restore = async () => {
        for (const [name, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await rm(work, { recursive: true, force: true });
      };
      // The host child inherits this environment (launchProjectServiceHostChild).
      process.env.NODE_OPTIONS = [previous.NODE_OPTIONS, `--import=${WORK_PRELOAD}`]
        .filter((option) => option !== undefined && option !== "")
        .join(" ");
      process.env.KARST_WORK_OUTPUT = work;
      const lane = await startRuntime(selected);
      await waitForServed(lane, 0);
      return { lane, work };
    })());
}

/** One committed query snapshot as the host marks it (`server-host.query-snapshot`). */
interface QuerySnapshotMark {
  readonly atMs: number;
  readonly path: "get" | "single-flight" | "render";
  readonly serverReferenceId: string;
  /** The binding's journal tables, comma-joined, or `unknown`. */
  readonly reads: string;
}

/** The query snapshot marks the preload has flushed under `work` (within 100 ms of each). */
async function querySnapshotMarks(work: string): Promise<QuerySnapshotMark[]> {
  const marks: QuerySnapshotMark[] = [];
  for (const file of (await readdir(work)).filter((name) => name.endsWith(".ndjson"))) {
    for (const line of (await readFile(join(work, file), "utf8")).split("\n")) {
      let snapshot: WorkSnapshot;
      // The last line may still be appending.
      try {
        snapshot = JSON.parse(line) as WorkSnapshot;
      } catch {
        continue;
      }
      for (const mark of snapshot.marks) {
        if (mark.name === "server-host.query-snapshot")
          marks.push({ atMs: mark.atMs, ...mark.fields } as unknown as QuerySnapshotMark);
      }
    }
  }
  return marks;
}

/** One poll cycle, and 200 ms for the refetch it sends to land. */
const onePollCycle = () =>
  new Promise((resolve) => setTimeout(resolve, QUERY_REFRESH_POLL_MS + 200));

/**
 * Waits until the host has marked a GET execution for every query GET in `sent` from `from` on, and
 * `singleFlight` single-flight executions (the preload flushes a mark within 100 ms). Returns that
 * moment with the marks from `from` - 50 ms until it.
 */
async function marksCovering(
  work: string,
  from: number,
  sent: readonly (readonly { readonly id: string; readonly atMs: number }[])[],
  singleFlight = 0,
): Promise<{ readonly ended: number; readonly marks: readonly QuerySnapshotMark[] }> {
  let ended = 0;
  let marks: QuerySnapshotMark[] = [];
  await expect
    .poll(
      async () => {
        ended = Date.now();
        marks = (await querySnapshotMarks(work)).filter(
          (mark) => mark.atMs >= from - 50 && mark.atMs <= ended,
        );
        const unmarked = new Map<string, number>();
        for (const get of sent.flat())
          if (get.atMs >= from && get.atMs <= ended)
            unmarked.set(get.id, (unmarked.get(get.id) ?? 0) + 1);
        for (const mark of marks)
          if (mark.path === "get")
            unmarked.set(mark.serverReferenceId, (unmarked.get(mark.serverReferenceId) ?? 0) - 1);
        return (
          [...unmarked.values()].every((count) => count <= 0) &&
          marks.filter((mark) => mark.path === "single-flight").length >= singleFlight
        );
      },
      { timeout: 30_000, interval: 50, message: "the host marks every query GET the pages sent" },
    )
    .toBe(true);
  return { ended, marks };
}

type CatalogView = "orders" | "customers";
interface CatalogViewRow {
  /** Query GETs by client. */
  readonly gets: { readonly a: number; readonly b: number };
  /** Host query executions by HTTP path. */
  readonly executions: Readonly<Record<QuerySnapshotMark["path"], number>>;
  /** Write to the view showing it, by client, for a view the write changes. */
  readonly visibleMs?: { readonly a: number; readonly b: number };
}
interface CatalogWriteRow {
  readonly write: string;
  readonly views: Readonly<Record<CatalogView, CatalogViewRow>>;
  /** Executions of any other query in the window. */
  readonly other: readonly QuerySnapshotMark[];
}

/**
 * In the page: the first `cells` cell texts of each row of the `index`th record table (null before
 * it renders). Given `wanted` (those rows as JSON), `Date.now()` once the rows equal it, else false.
 */
const recordTableRows = ([index, cells, wanted]: readonly [number, number, string | null]) => {
  const table = document.querySelectorAll("main table:not(form table)")[index];
  const rows =
    table === undefined
      ? null
      : [...table.querySelectorAll(":scope > tbody > tr")]
          .map((row) =>
            [...row.querySelectorAll(":scope > td")]
              .slice(0, cells)
              .map((cell) => cell.textContent?.trim() ?? "")
              .join("|"),
          )
          .filter((text) => text !== "No results." && !text.startsWith("No records yet."));
  if (wanted === null) return rows;
  return JSON.stringify(rows) === wanted ? Date.now() : false;
};

/**
 * Live refresh filtered by the admitted read tables of
 * generated catalog loaders. CRUD creates customers (titled) and orders with a relationship
 * to them, and no reverse join; the orders page also lists the customers. The orders list reads
 * orders and, for its customer labels, customers; the customers list reads customers alone. Two
 * clients, A and B, show that page. An order written in A, then in B, refreshes the orders list
 * in both and runs no customers-list query anywhere; a customer renamed in A refreshes both lists
 * in both. Per write and view: query GETs per client from the pages' requests, host executions per
 * HTTP path from the host's work marks, and write-to-visible time. Wake, poll and reconnect
 * recovery are proven in app-host query-refresh-recovery.live.test.ts.
 */
async function catalogLiveRefreshByTable(
  stack: { readonly lane: Lane; readonly work: string },
  key: string,
): Promise<readonly CatalogWriteRow[]> {
  const { lane, work } = stack;
  const { call, write, fill } = projectTools(lane, key);
  const settled = async (result: {
    status: string;
    savedBasis?: { snapshot: { head: { seq: number } } };
  }) => {
    expect(result.status, JSON.stringify(result)).toBe("saved");
    await waitForServed(lane, result.savedBasis!.snapshot.head.seq);
  };
  await settled(
    await write({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "customers",
        titleField: "name",
        fields: [{ name: "name", type: "text", required: true }],
      },
    }),
  );
  const orders = await write({
    kind: "assembly.create",
    blueprint: "CRUD",
    params: {
      collection: "orders",
      titleField: "item",
      fields: [
        { name: "item", type: "text", required: true },
        { name: "customer", type: "relationship", collection: "customers" },
      ],
    },
  });
  await settled(orders);
  const ordersMain = (
    (await call("template_instance_list", {})).instances as {
      path: string;
      name: string;
      assembly?: { id: string; part: string };
    }[]
  ).find(
    (row) =>
      row.assembly?.id === (orders.entries[0].assembly as { id: string }).id &&
      row.assembly.part === "main",
  )!;
  await fill(
    "RecordList",
    {
      collection: literal("customers"),
      titleField: field("name"),
      sortDescending: literal(false),
      presentation: literal("table"),
      rowActions: {
        kind: "child-list",
        items: [{ template: { library: "EditRecordAction" }, fills: { rowId: scope("rowId") } }],
      },
    },
    {
      kind: "jsx",
      parent: { kind: "component", path: ordersMain.path, name: ordersMain.name },
      placement: { kind: "last" },
    },
  );

  const rowsOf = async (on: Page, index: number, cells: number) =>
    (await on.page.evaluate(recordTableRows, [index, cells, null] as const)) as string[] | null;
  /** When `on` first shows `expected` in its `index`th record table (orders 0, customers 1). */
  const shownAt = async (on: Page, view: CatalogView, expected: readonly string[]) => {
    const [index, cells] = view === "orders" ? [0, 2] : [1, 1];
    try {
      return (await (
        await on.page.waitForFunction(
          recordTableRows,
          [index, cells, JSON.stringify(expected)] as const,
          { timeout: 60_000, polling: 20 },
        )
      ).jsonValue()) as number;
    } catch (error) {
      throw new Error(
        `the ${view} list shows ${JSON.stringify(expected)}: ${JSON.stringify(await rowsOf(on, index, cells))} ${await on.dump()}`,
        { cause: error },
      );
    }
  };
  type Get = { readonly id: string; readonly atMs: number };
  const track = (on: Page, gets: Get[]) =>
    on.page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() === "GET" && url.pathname.startsWith("/_server/data/")) {
        gets.push({
          id: decodeURIComponent(url.pathname.slice("/_server/data/".length)),
          atMs: Date.now(),
        });
      }
    });
  // Two customers, through the customers page's create dialog.
  const seeding = Date.now();
  const a = await openPage(new URL("/customers", lane.runtime.browserUrl).href);
  const seeded: Get[] = [];
  track(a, seeded);
  for (const name of ["Alice", "Bob"]) {
    const seed = await openCreate(a, "the customers page's create dialog");
    await seed.getByLabel("Name", { exact: true }).fill(name);
    await seed.locator('button[type="submit"]').click();
    await a.until(
      `the customers page lists ${name}`,
      async () => (await rowsOf(a, 0, 1))?.includes(name) === true,
    );
  }
  // A listed row arrives by the write's live GET; once every GET the customers page sent has
  // executed, no execution of its list is marked after `opened`.
  await marksCovering(work, seeding, [seeded]);

  const gets = { a: [] as Get[], b: [] as Get[] };
  track(a, gets.a);
  const opened = Date.now();
  await a.page.goto(new URL("/orders", lane.runtime.browserUrl).href);
  const b = await openPage(new URL("/orders", lane.runtime.browserUrl).href);
  track(b, gets.b);
  for (const on of [a, b]) {
    await shownAt(on, "orders", []);
    await shownAt(on, "customers", ["Alice", "Bob"]);
  }
  // Each page loads its two lists by GET; their executions are marked.
  await expect
    .poll(() => [gets.a, gets.b].every((list) => new Set(list.map((get) => get.id)).size >= 2), {
      timeout: 30_000,
      interval: 50,
      message: "each orders page has sent a GET for both of its lists",
    })
    .toBe(true);
  await marksCovering(work, opened, [gets.a, gets.b]);
  // The page's two list queries by reference, named by the tables their bindings read.
  const readsOf = new Map(
    (await querySnapshotMarks(work))
      .filter((mark) => mark.atMs >= opened)
      .map((mark) => [mark.serverReferenceId, mark.reads]),
  );
  const viewOf = new Map(
    [...readsOf].map(([id, reads]) => [
      id,
      reads.split(",").length > 1 ? ("orders" as const) : ("customers" as const),
    ]),
  );
  expect([...viewOf.values()].sort(), JSON.stringify([...readsOf])).toEqual([
    "customers",
    "orders",
  ]);
  const readsBy = Object.fromEntries(
    [...readsOf].map(([id, reads]) => [viewOf.get(id)!, reads]),
  ) as Record<CatalogView, string>;
  // Both loaders are bounded; the customers list's table is disjoint from orders.
  expect(readsBy.customers).not.toMatch(/^(unknown|disposed)$/u);
  expect(readsBy.orders.split(",")).toEqual(expect.arrayContaining([readsBy.customers]));
  expect(readsBy.orders.split(",")).toHaveLength(2);

  const rows: CatalogWriteRow[] = [];
  const measure = async (
    write: string,
    act: () => Promise<number>,
    expected: Partial<Record<CatalogView, readonly string[]>>,
  ) => {
    const started = await act();
    const shown = await Promise.all(
      Object.entries(expected).map(
        async ([view, wanted]) =>
          [
            view,
            await shownAt(a, view as CatalogView, wanted),
            await shownAt(b, view as CatalogView, wanted),
          ] as const,
      ),
    );
    // A shown list's rows arrived by GET in that client. A view the write leaves alone is asserted
    // untouched, which no condition proves: one poll cycle lets a stray refresh land in the window.
    if (Object.keys(expected).length < 2) await onePollCycle();
    const { ended, marks } = await marksCovering(work, started, [gets.a, gets.b]);
    const views = Object.fromEntries(
      (["orders", "customers"] as const).map((view) => {
        const ids = new Set([...viewOf].filter(([, name]) => name === view).map(([id]) => id));
        const within = (list: readonly Get[]) =>
          list.filter((get) => ids.has(get.id) && get.atMs >= started && get.atMs <= ended).length;
        const executions = { get: 0, "single-flight": 0, render: 0 };
        for (const mark of marks) if (ids.has(mark.serverReferenceId)) executions[mark.path] += 1;
        const visible = shown.find(([name]) => name === view);
        return [
          view,
          {
            gets: { a: within(gets.a), b: within(gets.b) },
            executions,
            ...(visible === undefined
              ? {}
              : { visibleMs: { a: visible[1] - started, b: visible[2] - started } }),
          },
        ];
      }),
    ) as Record<CatalogView, CatalogViewRow>;
    const row: CatalogWriteRow = {
      write,
      views,
      other: marks.filter((mark) => !viewOf.has(mark.serverReferenceId)),
    };
    rows.push(row);
    // The counters agree: every host GET execution is one client's GET.
    for (const view of ["orders", "customers"] as const) {
      expect(views[view].executions.get, `${write}: ${view} ${JSON.stringify(row)}`).toBe(
        views[view].gets.a + views[view].gets.b,
      );
    }
    return row;
  };
  /** Fills an order in `on`'s create dialog and returns the time of its submit. */
  const createOrder = (on: Page, item: string, customer: string) => async () => {
    const form = await openCreate(on, "the orders page's create dialog");
    await form.getByLabel("Item", { exact: true }).fill(item);
    const picker = form.locator('button[aria-label="Customer"]');
    await on.until("the customer picker is rendered", async () => (await picker.count()) === 1);
    await picker.click();
    const option = on.page.locator(`[role=option]:has-text("${customer}")`).first();
    await on.until(`option ${customer} is listed`, async () => (await option.count()) > 0);
    await option.click();
    await on.until(
      `the picker shows ${customer}`,
      async () => (await picker.textContent())?.includes(customer) === true,
    );
    const started = Date.now();
    await form.locator('button[type="submit"]').click();
    return started;
  };
  /** An order write leaves the customers list alone: no GET in either client and no host GET or render. */
  const untouched = (row: CatalogWriteRow) => {
    expect(row.views.customers, JSON.stringify(row)).toMatchObject({
      gets: { a: 0, b: 0 },
      executions: { get: 0, render: 0 },
    });
    expect(row.other, JSON.stringify(row)).toEqual([]);
  };

  untouched(
    await measure("order created in A", createOrder(a, "First order", "Alice"), {
      orders: ["First order|Alice"],
    }),
  );
  untouched(
    await measure("order created in B", createOrder(b, "Second order", "Bob"), {
      orders: ["First order|Alice", "Second order|Bob"],
    }),
  );
  const renamed = await measure(
    "customer renamed in A",
    async () => {
      // Edit is an item of the row's menu, whose trigger names the row.
      await a.page
        .locator("main table:not(form table)")
        .nth(1)
        .getByRole("button", { name: "Actions for Alice", exact: true })
        .click();
      const item = a.page.locator("[role=menuitem]", { hasText: "Edit" });
      await a.until("Alice's row menu opens", async () => (await item.count()) > 0);
      await item.first().click();
      const edit = a.page.locator('[role="dialog"] form');
      await a.until(
        "Edit loads the customer",
        async () =>
          (await edit.count()) === 1 &&
          (await edit.getByLabel("Name", { exact: true }).inputValue()) === "Alice",
      );
      await edit.getByLabel("Name", { exact: true }).fill("Alice Smith");
      const started = Date.now();
      await edit.locator('button[type="submit"]').click();
      return started;
    },
    { customers: ["Alice Smith", "Bob"], orders: ["First order|Alice Smith", "Second order|Bob"] },
  );
  // The observing client refetches both lists.
  expect(renamed.views.customers.gets.b, JSON.stringify(renamed)).toBeGreaterThan(0);
  expect(renamed.views.orders.gets.b, JSON.stringify(renamed)).toBeGreaterThan(0);
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
  console.log(
    `R05L ${key} reads ${JSON.stringify(readsBy)}\n${rows.map((row) => `R05L ${key} ${JSON.stringify(row)}`).join("\n")}`,
  );
  return rows;
}

/**
 * The release starter on the default executors (the interpreter, relaxed, on both hosts): the
 * CRUD recipe journey, live refresh by read table, a field addition under open drafts and an open
 * Dialog's edit. One stack: each case writes its own collections and pages, and the recipe runs
 * first, since it asserts the shell's complete menu.
 */
describe("CRUD on the release starter", () => {
  const stack = workCountedStack(STARTER_ROUTING);

  /**
   * The CRUD recipe journey over the release starter (a fresh project): the list page in a
   * centered container under its collection heading, a create form in authored field order with
   * readable labels and a text area for a multiline field, writing without a confirmation; the record
   * page with the title heading, readable fields in authored order without internal keys, a back link
   * and Edit; a visible Delete label; an OpenRouteAction row link to a second page with one
   * parameter, added by instance.update without diverging; and the AppShell menu gaining the
   * list page's link.
   *
   * Last, a fresh title-only Issues assembly holds one row and an unsent
   * create-form title while one assembly.update adds five optional fields. The open document
   * takes the update in place (the live run's KST_UNCAUGHT_REACTIVE_ERROR): the list shows the
   * new columns and the same row, the create form keeps the unsent title and shows the new fields,
   * the list's and the record page's Edit forms show all six with the row's values, the record route
   * still opens the row, and the assembly and its parts keep their ids. Which fills each part
   * receives is proven in project-template-fill.test.ts; here only the running page and the tool reads.
   */
  it("builds the CRUD recipe app: ordered readable forms, record page, route row link and menu link, then adds optional fields to a mounted title-only Issues assembly", async () => {
    const { lane } = await stack();
    const { call, write, fill } = projectTools(lane, "recipe-journey");
    const settled = async (result: {
      status: string;
      savedBasis?: { snapshot: { head: { seq: number } } };
    }) => {
      expect(result.status, JSON.stringify(result)).toBe("saved");
      await waitForServed(lane, result.savedBasis!.snapshot.head.seq);
    };

    // (1) The shell first, so the recipe list page adds its own menu link.
    await fill(
      "AppShell",
      {
        navigation: {
          kind: "child-template",
          template: { library: "AppShellNav" },
          fills: { title: literal("Recipes") },
        },
      },
      { kind: "route", path: "src/AppShell.tsx" },
    );
    // (2) CRUD with an ordered field list; instructions is multiline.
    const created = await write({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "recipe",
        titleField: "name",
        fields: [
          { name: "name", type: "text", required: true },
          { name: "prepMinutes", type: "number" },
          { name: "instructions", type: "text", multiline: true },
          { name: "cuisine", type: "enum", values: ["italian", "thai"] },
        ],
      },
    });
    await settled(created);
    const mainId = (created.entries[0].assembly.parts as Record<string, { id: string }>).main!.id;
    // (3) A second page with one parameter: a record page at /cook/:id.
    await fill(
      "RecordPage",
      {
        collection: literal("recipe"),
        detail: {
          kind: "child-template",
          template: { library: "RecordDetail" },
          fills: { id: scope("id") },
        },
      },
      { kind: "route", path: "src/routes/cook/[id].tsx", routePath: "/cook/:id" },
    );
    // (4) OpenRouteAction joins the list's row actions through the instance's own update.
    const route = await call("template_read", { template: { library: "OpenRouteAction" } });
    expect(JSON.stringify(route)).toContain("/cook/:id");
    const list = (await call("template_instance_read", { id: mainId })).instance.record.fills
      .list as Recorded & { kind: string };
    const listRequest = requestChild(list) as { fills: Record<string, { items: unknown[] }> };
    // A new child names a fresh stable key of its own.
    listRequest.fills.rowActions!.items.push({
      key: "c:cook",
      template: { library: "OpenRouteAction" },
      fills: { label: literal("Cook"), route: literal("/cook/:id"), rowId: scope("rowId") },
    });
    const refused = await write({
      kind: "instance.update",
      id: mainId,
      changes: {
        fills: {
          list: {
            kind: "child-template",
            ...listRequest,
            fills: {
              ...listRequest.fills,
              rowActions: {
                kind: "child-list",
                items: [
                  ...listRequest.fills.rowActions!.items.slice(0, -1),
                  {
                    key: "c:cook",
                    template: { library: "OpenRouteAction" },
                    fills: {
                      label: literal("Cook"),
                      route: literal("/cook/:slug"),
                      rowId: scope("rowId"),
                    },
                  },
                ],
              },
            },
          },
        },
      },
    });
    expect(refused, JSON.stringify(refused)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" }],
    });
    await settled(
      await write({
        kind: "instance.update",
        id: mainId,
        changes: { fills: { list: { kind: "child-template", ...listRequest } } },
      }),
    );
    expect((await call("template_instance_read", { id: mainId })).instance.status.integrity).toBe(
      "clean",
    );

    const page = await openPage(new URL("/recipe", lane.runtime.browserUrl).href);
    const pathname = () => page.page.evaluate(() => location.pathname);
    /** The form's labels in document order and which of its fields is a text area. */
    const formShape = (root: string) =>
      page.page.evaluate((selector) => {
        const scope = document.querySelector(selector)!;
        return {
          labels: [...scope.querySelectorAll("label")]
            .map((label) => label.textContent?.trim() ?? "")
            .filter((text) => text !== ""),
          textareas: [...scope.querySelectorAll("textarea")].map(
            (area) => area.getAttribute("aria-label") ?? area.id,
          ),
        };
      }, root);
    await page.until("the list page renders its container, heading and New button", async () =>
      page.page.evaluate(() => {
        const main = [...document.querySelectorAll("main")].find((node) =>
          node.classList.contains("mx-auto"),
        );
        return (
          main !== undefined &&
          main.classList.contains("max-w-screen-2xl") &&
          main.querySelector("h1")?.textContent === "Recipes" &&
          [...main.querySelectorAll("button")].some((node) => node.textContent?.trim() === "New")
        );
      }),
    );
    // Menu: AppShellNav lists Home, and the CRUD list page added its own link.
    expect(
      await page.page.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>('a[data-sidebar="menu-button"]')].map(
          (link) => link.getAttribute("href"),
        ),
      ),
    ).toEqual(["/", "/recipe"]);
    const form = await openCreate(page);
    const createShape = await formShape(CREATE_FORM);
    expect(createShape.labels.slice(0, 4)).toEqual([
      "Name",
      "Prep minutes",
      "Instructions",
      "Cuisine",
    ]);
    expect(createShape.textareas).toHaveLength(1);
    await form.getByLabel("Name", { exact: true }).fill("Pad thai");
    await form.getByLabel("Prep minutes", { exact: true }).fill("25");
    await form.locator("textarea").fill("Soak noodles.\nFry.");
    await form.locator('button[type="submit"]').click();
    expect(await page.dialog().count()).toBe(0);
    await page.until("the created recipe is listed", async () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("main tbody tr")].some(
          (row) => row.textContent?.includes("Pad thai") === true,
        ),
      ),
    );
    // Delete is the row menu's last item, in danger text.
    const rowMenu = page.page.locator("main tbody [data-slot=action-menu] > button").first();
    await rowMenu.click();
    const deleteItem = page.page.locator("[role=menuitem]", { hasText: "Delete" });
    await page.until("the row menu lists Delete", async () => (await deleteItem.count()) === 1);
    const destructive = await deleteItem.evaluate((button) => {
      const probe = document.body.appendChild(document.createElement("span"));
      probe.className = "text-destructive";
      const red = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(button);
      return { color: style.color, background: style.backgroundColor, red };
    });
    expect(destructive.color).not.toBe(destructive.background);
    expect(destructive.color).toBe(destructive.red);
    // The route row link, the menu's Cook item, opens /cook/<id>.
    const cook = page.page.locator('main tbody a[href^="/cook/"]');
    await page.until("the Cook row link is hydrated", async () => (await cook.count()) === 1);
    expect(await cook.getAttribute("href")).toMatch(/^\/cook\/[^/]+$/u);
    const id = (await cook.getAttribute("href"))!.slice("/cook/".length);
    await page.page.locator("[role=menuitem]", { hasText: "Cook" }).click();
    await page.until(
      "Cook opens the second page for the row",
      async () =>
        (await pathname()) === `/cook/${id}` &&
        (await page.page.evaluate(() =>
          [...document.querySelectorAll("dd")].some((node) => node.textContent === "Pad thai"),
        )),
    );
    // The record page: heading, readable labels in authored order, no internal keys, the path
    // head's parent link, Edit.
    const detail = () =>
      page.page.evaluate(() => ({
        heading: document.querySelector("main h1")?.textContent?.trim(),
        terms: [...document.querySelectorAll("main dt")].map((node) => node.textContent?.trim()),
        back: (() => {
          const link = document.querySelector<HTMLAnchorElement>("main a");
          return link === null ? null : [link.textContent?.trim(), link.getAttribute("href")];
        })(),
        container: [...document.querySelectorAll("main")].some(
          (node) => node.classList.contains("mx-auto") && node.classList.contains("max-w-5xl"),
        ),
      }));
    // The second record page, at /cook/:id, links back to the list page its route table names.
    await page.until(
      "the /cook record page links back to the recipe list",
      async () => JSON.stringify((await detail()).back) === JSON.stringify(["Recipes", "/recipe"]),
    );
    await page.page.goto(new URL(`/recipe/${id}`, lane.runtime.browserUrl).href);
    await page.until(
      "the record page renders the recipe",
      async () => (await detail()).heading === "Pad thai",
    );
    expect(await detail()).toEqual({
      heading: "Pad thai",
      terms: ["Name", "Prep minutes", "Instructions", "Cuisine"],
      back: ["Recipes", "/recipe"],
      container: true,
    });
    await page.page.locator('main button:text-is("Edit")').click();
    const edit = page.page.locator('[role="dialog"] form');
    await page.until(
      "Edit loads the recipe",
      async () =>
        (await edit.count()) === 1 &&
        (await edit.getByLabel("Name", { exact: true }).inputValue()) === "Pad thai",
    );
    const editShape = await formShape('[role="dialog"] form');
    expect(editShape.labels.slice(0, 4)).toEqual([
      "Name",
      "Prep minutes",
      "Instructions",
      "Cuisine",
    ]);
    expect(editShape.textareas).toHaveLength(1);
    await edit.getByLabel("Prep minutes", { exact: true }).fill("30");
    await edit.locator('button[type="submit"]').click();
    await page.until("Edit saves at once and the record page shows the new value", async () =>
      page.page.evaluate(
        () =>
          document.querySelector('[role="dialog"]') === null &&
          [...document.querySelectorAll("main dd")].some((node) => node.textContent === "30"),
      ),
    );
    await page.page.locator("main a").first().click();
    await page.until(
      "the back link returns to the list",
      async () => (await pathname()) === "/recipe",
    );
    expect(page.errors).toEqual([]);

    // ---- Optional fields added once to a mounted Issues assembly ----
    // The live transcript's descriptors: an optional title, then the five optional fields.
    const ISSUE_TITLE = { name: "title", type: "text" };
    const ISSUE_FIELDS = [
      ISSUE_TITLE,
      { name: "status", type: "enum", values: ["open", "closed"] },
      { name: "priority", type: "enum", values: ["low", "high"] },
      { name: "estimate", type: "number" },
      { name: "dueDate", type: "date" },
      { name: "description", type: "text", multiline: true },
    ];
    const ISSUE_LABELS = ["Title", "Status", "Priority", "Estimate", "Due date", "Description"];
    // (6) A fresh title-only Issues assembly. Its save adds a collection and two routes: the open
    // document would reload itself onto that release, and a navigation racing the reload can fail
    // its bootstrap, so the page leaves the application first.
    await page.page.goto("about:blank");
    const issues = await write({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "issues", titleField: "title", fields: [ISSUE_TITLE] },
    });
    await settled(issues);
    const issuesId = (issues.entries[0].assembly as { id: string }).id;
    /** The assembly record and its parts' template instances, as the catalog tools read them. */
    const issuesRead = async () => {
      const assembly = (await call("assembly_read", { id: issuesId })).assembly as {
        id: string;
        path: string;
        blueprint: unknown;
        integrity: string;
        params: Record<string, unknown>;
        parts: Record<string, { state: string; instance?: string }>;
        borrowed: unknown;
      };
      const instances = (
        (await call("template_instance_list", {})).instances as {
          id: string;
          path: string;
          name: string;
          status: { integrity: string };
          assembly?: { id: string; part: string };
        }[]
      )
        .filter((row) => row.assembly?.id === issuesId)
        .map((row) => ({
          part: row.assembly!.part,
          id: row.id,
          path: row.path,
          name: row.name,
          integrity: row.status.integrity,
        }))
        .sort((left, right) => left.part.localeCompare(right.part));
      return { assembly, instances };
    };
    await page.page.goto(new URL("/issues", lane.runtime.browserUrl).href);
    /** Record-table headers, excluding tables inside forms and the sort arrow. */
    const issueHeaders = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("main table:not(form table) > thead > tr > th")].map((cell) =>
          (cell.textContent ?? "").replace(/[↑↓]/gu, "").trim(),
        ),
      );
    const issueCells = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("main table:not(form table) > tbody > tr")].map((row) =>
          [...row.querySelectorAll(":scope > td")].map((cell) => cell.textContent?.trim() ?? ""),
        ),
      );
    /** The issue fields a form labels, in document order. A select or a date picker may hold further labels of its own. */
    const issueLabels = async (root: string) =>
      (await formShape(root)).labels.filter((label) => ISSUE_LABELS.includes(label));
    /** Diagnostics the project shell shows beside the application; a contained reactive error (KST_UNCAUGHT_REACTIVE_ERROR) is reported there, not as a page error. */
    const notices = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("output[data-project-diagnostic]")].map(
          (node) => node.textContent ?? "",
        ),
      );
    // (7) One row through the page's create dialog, then a title typed into it and not sent.
    const issueForm = await openCreate(page, "the issues create dialog");
    await issueForm.getByLabel("Title", { exact: true }).fill("First issue");
    await issueForm.locator('button[type="submit"]').click();
    await page.until(
      "the title-only list shows the created issue",
      async () =>
        JSON.stringify(await issueHeaders()) === JSON.stringify(["Title", ""]) &&
        JSON.stringify((await issueCells()).map((row) => row.slice(0, 1))) ===
          JSON.stringify([["First issue"]]),
    );
    // The row's title links to its record page.
    const openIssue = page.page.locator('main tbody a[href^="/issues/"]');
    await page.until("the issue's title is a link", async () => (await openIssue.count()) === 1);
    // The row's record id is the last segment of its record route.
    const issuePath = (await openIssue.getAttribute("href"))!;
    expect(issuePath).toMatch(/^\/issues\/[^/]+$/u);
    const draft = await openCreate(page, "the issues create dialog");
    await draft.getByLabel("Title", { exact: true }).fill("Unsent draft");
    expect(await draft.getByLabel("Title", { exact: true }).inputValue()).toBe("Unsent draft");

    // (8) One assembly update adds the optional fields, with the complete ordered list. The window
    // marker shows the open document takes it without a reload.
    const issuesBefore = await issuesRead();
    expect(issuesBefore.assembly).toMatchObject({
      id: issuesId,
      integrity: "clean",
      params: { collection: "issues", fields: [ISSUE_TITLE] },
    });
    expect(
      Object.fromEntries(
        Object.entries(issuesBefore.assembly.parts).map(([part, row]) => [part, row.instance]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(issues.entries[0].assembly.parts as Record<string, { id: string }>).map(
          ([part, row]) => [part, row.id],
        ),
      ),
    );
    expect(issuesBefore.instances.map((row) => `${row.part} ${row.integrity}`)).toEqual([
      "collection clean",
      "main clean",
      "record clean",
    ]);
    await page.mark([]);
    const widened = await write({
      kind: "assembly.update",
      id: issuesId,
      changes: { params: { fields: ISSUE_FIELDS } },
    });
    await settled(widened);
    expect(widened).toMatchObject({ entries: [{ index: 0, outcome: "changed" }] });

    // (9) The mounted list: the new columns, the same row with the same record id, and no reactive
    // crash. The open create dialog shows the new fields and still holds the unsent title.
    await page.until(
      "the mounted list shows the new columns and the create dialog the new fields, around the same row",
      async () =>
        JSON.stringify(await issueHeaders()) === JSON.stringify([...ISSUE_LABELS, ""]) &&
        JSON.stringify((await issueCells()).map((row) => row.slice(0, 6))) ===
          JSON.stringify([["First issue", "", "", "", "", ""]]) &&
        JSON.stringify(await issueLabels(CREATE_FORM)) === JSON.stringify(ISSUE_LABELS),
    );
    expect((await page.marked([])).window, "the update replaced the open document").toBe(true);
    expect(await notices()).toEqual([]);
    expect(page.errors).toEqual([]);
    expect(await openIssue.getAttribute("href")).toBe(issuePath);
    expect(
      await draft.getByLabel("Title", { exact: true }).inputValue(),
      "the create form lost its unsent title",
    ).toBe("Unsent draft");
    expect((await formShape(CREATE_FORM)).textareas).toHaveLength(1);
    await page.page.keyboard.press("Escape");
    await page.until("the create dialog closes", async () => (await draft.count()) === 0);

    // (10) The assembly and every part's template instance are the ones read before the update.
    const issuesAfter = await issuesRead();
    expect(issuesAfter.instances).toEqual(issuesBefore.instances);
    expect(issuesAfter.assembly).toMatchObject({
      integrity: "clean",
      params: { collection: "issues", fields: ISSUE_FIELDS },
    });
    expect({ ...issuesAfter.assembly, params: null }).toEqual({
      ...issuesBefore.assembly,
      params: null,
    });

    // (11) The list's Edit form, the row menu's Edit, loads the row into all six fields; it writes two of the new ones.
    await page.page.locator("main tbody [data-slot=action-menu] > button").first().click();
    await page.page.locator("[role=menuitem]", { hasText: "Edit" }).click();
    await page.until(
      "the list's Edit loads the issue",
      async () =>
        (await edit.count()) === 1 &&
        (await edit.getByLabel("Title", { exact: true }).inputValue()) === "First issue",
    );
    expect(await issueLabels('[role="dialog"] form')).toEqual(ISSUE_LABELS);
    expect((await formShape('[role="dialog"] form')).textareas).toHaveLength(1);
    expect(await edit.locator("textarea").inputValue()).toBe("");
    await edit.getByLabel("Estimate", { exact: true }).fill("3");
    await edit.locator("textarea").fill("Details");
    await edit.locator('button[type="submit"]').click();
    await page.until(
      "the list's Edit saves and the row shows the new values",
      async () =>
        (await page.page.evaluate(() => document.querySelector('[role="dialog"]') === null)) &&
        JSON.stringify((await issueCells()).map((row) => row.slice(0, 6))) ===
          JSON.stringify([["First issue", "", "", "3", "", "Details"]]),
    );
    expect(await openIssue.getAttribute("href")).toBe(issuePath);

    // (12) The record route still opens the row, client-side: the detail shows the six fields and its values.
    await openIssue.click();
    await page.until(
      "Open shows the issue's record page with the new fields",
      async () =>
        (await pathname()) === issuePath &&
        (await detail()).heading === "First issue" &&
        JSON.stringify(
          await page.page.evaluate(() =>
            [...document.querySelectorAll("main dd")].map((node) => node.textContent ?? ""),
          ),
        ) === JSON.stringify(["First issue", "", "", "3", "", "Details"]),
    );
    expect((await detail()).terms).toEqual(ISSUE_LABELS);
    expect((await page.marked([])).window, "Open replaced the document").toBe(true);

    // (13) The record page's Edit form loads the same row into all six fields.
    await page.page.locator('main button:text-is("Edit")').click();
    await page.until(
      "the record page's Edit loads the issue",
      async () =>
        (await edit.count()) === 1 &&
        (await edit.getByLabel("Title", { exact: true }).inputValue()) === "First issue",
    );
    expect(await issueLabels('[role="dialog"] form')).toEqual(ISSUE_LABELS);
    expect((await formShape('[role="dialog"] form')).textareas).toHaveLength(1);
    expect(await edit.locator("textarea").inputValue()).toBe("Details");

    // (14) Clearing the saved optional Description with the keyboard and saving stores no value: the
    // detail shows it empty, also after a reload.
    await edit.locator("textarea").press("ControlOrMeta+a");
    await edit.locator("textarea").press("Backspace");
    await edit.locator('button[type="submit"]').click();
    const issueValues = () =>
      page.page.evaluate(() =>
        JSON.stringify(
          [...document.querySelectorAll("main dd")].map((node) => node.textContent ?? ""),
        ),
      );
    const cleared = JSON.stringify(["First issue", "", "", "3", "", ""]);
    await page.until(
      "the record page's Edit clears Description",
      async () =>
        (await page.page.evaluate(() => document.querySelector('[role="dialog"]') === null)) &&
        (await issueValues()) === cleared,
    );
    await page.page.reload();
    await page.until(
      "the reloaded record page shows Description empty",
      async () => (await detail()).heading === "First issue" && (await issueValues()) === cleared,
    );
    expect(await notices()).toEqual([]);
    expect(page.errors).toEqual([]);

    // (15) A MasterDetail placed last on the list page, as the classifier placed it in a live run. An
    // edit through its Edit shows in both lists and in the selected detail without reselecting. Another
    // client's edit reaching these lists is the catalog live-refresh case below.
    const issuesMain = issuesAfter.instances.find((row) => row.part === "main")!;
    await page.page.goto("about:blank");
    await settled(
      await write({
        kind: "assembly.create",
        blueprint: "MasterDetail",
        params: { collection: "issues", titleField: "title", detailField: "description" },
        placements: {
          main: {
            kind: "jsx",
            parent: { kind: "component", path: issuesMain.path, name: issuesMain.name },
            placement: { kind: "last" },
          },
        },
      }),
    );
    await page.page.goto(new URL("/issues", lane.runtime.browserUrl).href);
    const lists = page.page.locator("main table:not(form table)");
    await page.until("the list page shows both lists", async () => (await lists.count()) === 2);
    const masterRow = lists.nth(1).locator('tbody tr:has-text("First issue")');
    const shownHeading = () =>
      page.page.evaluate(() => document.querySelector("main h2")?.textContent?.trim());
    const masterMenu = async (item: string) => {
      await masterRow.locator("[data-slot=action-menu] > button").click();
      await page.page.locator("[role=menuitem]", { hasText: item }).click();
    };
    await masterMenu("Open");
    await page.until(
      "Open shows the issue's detail",
      async () => (await shownHeading()) === "First issue",
    );
    await masterMenu("Edit");
    await page.until(
      "the MasterDetail Edit loads the issue",
      async () =>
        (await edit.count()) === 1 &&
        (await edit.getByLabel("Title", { exact: true }).inputValue()) === "First issue",
    );
    await edit.getByLabel("Title", { exact: true }).fill("First issue edited");
    await edit.locator('button[type="submit"]').click();
    const firstTitles = (on: Page) =>
      on.page.evaluate(() =>
        [...document.querySelectorAll("main table:not(form table)")].map(
          (table) => table.querySelector("tbody tr td")?.textContent?.trim() ?? "",
        ),
      );
    const shownOn = (on: Page, title: string) => async () =>
      (await on.page.evaluate(() => document.querySelector('[role="dialog"]') === null)) &&
      JSON.stringify(await firstTitles(on)) === JSON.stringify([title, title]) &&
      (await on.page.evaluate(() => document.querySelector("main h2")?.textContent?.trim())) ===
        title;
    await page.until(
      "both lists and the selected detail show the edit",
      shownOn(page, "First issue edited"),
    );
    expect(await notices()).toEqual([]);
    expect(page.errors).toEqual([]);
  }, 900_000);

  it("refreshes a generated catalog page by read table across two clients: an order write runs no customers-list query, a customer write refreshes both lists", async () => {
    await catalogLiveRefreshByTable(await stack(), "catalog-live-default");
  }, 600_000);

  /**
   * The live run's project runs its source through the interpreter (the default executor). A
   * field added to its mounted CRUD keeps the list page's unsent create title and the record
   * page's open Edit dialog with its unsent title, in two tabs. Its collection, `tickets`, is its
   * own beside the recipe's `issues`.
   */
  it("an interpreted CRUD keeps an unsent create title and an open record page Edit across a field addition; the saved edit reaches the list tab", async () => {
    const { lane } = await stack();
    const { write } = projectTools(lane, "interpreted-draft-journey");
    const settled = async (result: {
      status: string;
      savedBasis?: { snapshot: { head: { seq: number } } };
    }) => {
      expect(result.status, JSON.stringify(result)).toBe("saved");
      await waitForServed(lane, result.savedBasis!.snapshot.head.seq);
    };
    const TITLE = { name: "title", type: "text" };
    const tickets = await write({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "tickets", titleField: "title", fields: [TITLE] },
    });
    await settled(tickets);

    const list = await openPage(new URL("/tickets", lane.runtime.browserUrl).href);
    const created = await openCreate(list, "the tickets create dialog");
    await created.getByLabel("Title", { exact: true }).fill("First issue");
    await created.locator('button[type="submit"]').click();
    const open = list.page.locator('main tbody a[href^="/tickets/"]');
    await list.until("the created issue's title links", async () => (await open.count()) === 1);
    const issuePath = (await open.getAttribute("href"))!;
    const form = await openCreate(list, "the tickets create dialog");
    await form.getByLabel("Title", { exact: true }).fill("Unsent draft");

    const record = await openPage(new URL(issuePath, lane.runtime.browserUrl).href);
    const editButton = record.page.locator('main button:text-is("Edit")');
    await record.until(
      "the record page renders its Edit action",
      async () => (await editButton.count()) === 1,
    );
    await editButton.click();
    const edit = record.page.locator('[role="dialog"] form');
    await record.until(
      "Edit loads the issue",
      async () =>
        (await edit.count()) === 1 &&
        (await edit.getByLabel("Title", { exact: true }).inputValue()) === "First issue",
    );
    await edit.getByLabel("Title", { exact: true }).fill("Unsent edit");

    await list.mark([]);
    await record.mark([]);
    await settled(
      await write({
        kind: "assembly.update",
        id: (tickets.entries[0].assembly as { id: string }).id,
        changes: { params: { fields: [TITLE, { name: "notes", type: "text" }] } },
      }),
    );
    await list.until(
      "the create form shows Notes",
      async () => (await form.getByLabel("Notes", { exact: true }).count()) === 1,
    );
    await record.until(
      "the record page shows Notes",
      async () =>
        await record.page.evaluate(() =>
          [...document.querySelectorAll("main dt")].some(
            (node) => node.textContent?.trim() === "Notes",
          ),
        ),
    );
    expect((await list.marked([])).window, "the update reloaded the list page").toBe(true);
    expect((await record.marked([])).window, "the update reloaded the record page").toBe(true);
    expect(
      await form.getByLabel("Title", { exact: true }).inputValue(),
      "the create form lost its unsent title",
    ).toBe("Unsent draft");
    await record.until(
      "the open Edit shows Notes",
      async () => (await edit.getByLabel("Notes", { exact: true }).count()) === 1,
    );
    expect(
      await edit.getByLabel("Title", { exact: true }).inputValue(),
      "the record page's Edit lost its unsent title",
    ).toBe("Unsent edit");
    // The record page's save reaches the list tab through live refresh alone.
    await edit.locator('button[type="submit"]').click();
    await list.until(
      "the list tab shows the record page's edit",
      async () =>
        await list.page.evaluate(() =>
          [...document.querySelectorAll("main tbody tr")].some(
            (row) => row.textContent?.includes("Unsent edit") === true,
          ),
        ),
    );
    expect(list.errors).toEqual([]);
    expect(record.errors).toEqual([]);
  }, 600_000);

  /**
   * The plant-watering brief's follow-up (luna trials 2026-11-27): one instance.update appends a
   * SetCurrentDateAction to the CRUD list's rowButtons. Each row shows "Watered today" as a button
   * beside its "⋯" menu, and a press stores the viewer's day as a Date, which a date-only column
   * shows as that day.
   */
  it("a rowButtons SetCurrentDateAction is a visible row button whose press sets the row's date to the viewer's today", async () => {
    const { lane } = await stack();
    const { write } = projectTools(lane, "watered-today-journey");
    const settled = async (result: {
      status: string;
      savedBasis?: { snapshot: { head: { seq: number } } };
    }) => {
      expect(result.status, JSON.stringify(result)).toBe("saved");
      await waitForServed(lane, result.savedBasis!.snapshot.head.seq);
    };
    const plants = await write({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "plants",
        titleField: "name",
        fields: [
          { name: "name", type: "text", required: true },
          { name: "lastWatered", type: "date", required: true },
        ],
      },
    });
    await settled(plants);
    const main = (plants.entries[0].assembly.parts as Record<string, { id: string }>).main!.id;
    await settled(
      await write({
        kind: "instance.update",
        id: main,
        changes: {
          append: {
            template: { library: "RecordList" },
            slot: "rowButtons",
            children: [
              {
                template: { library: "SetCurrentDateAction" },
                fills: {
                  field: { kind: "field-path", path: ["lastWatered"] },
                  label: literal("Watered today"),
                },
              },
            ],
          },
        },
      }),
    );
    // A data tool's result is the result itself, not structured content.
    const data = (name: string, args: Record<string, unknown>) =>
      lane.runtime.agentComposition.surface.call(name, args, {
        revision: 1,
        transport: "mcp",
        attachment: { revision: 1, client: "pi", key: "watered-today-journey" },
        invocationId: `ati1_b3:${(++projectToolInvocation).toString(16).padStart(32, "0")}`,
      });
    const created = await data("data_create", {
      collection: "plants",
      data: [{ name: "Monstera", lastWatered: "2026-11-23" }],
    });
    expect(created).toMatchObject({ outcome: "created" });
    // UTC+14: for most of each day the viewer's date is not the UTC date.
    const page = await openPage(
      new URL("/plants", lane.runtime.browserUrl).href,
      undefined,
      false,
      "Pacific/Kiritimati",
    );
    const button = page.page.locator('main tbody tr button:text-is("Watered today")');
    await page.until("the row shows Watered today", async () => (await button.count()) === 1);
    // A button of its own, visible without opening the row's menu, before that menu's trigger.
    expect(await button.evaluate((node) => node.checkVisibility())).toBe(true);
    expect(
      await button.evaluate((node) => {
        const trigger = node.closest("tr")!.querySelector("button[aria-label^='Actions for']")!;
        return (node.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      }),
    ).toBe(true);
    const today = await page.page.evaluate(() => {
      const now = new Date();
      return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString();
    });
    await button.click();
    const stored = async () =>
      JSON.stringify(await data("data_find", { collection: "plants" })).includes(today);
    await page.until("the press stores the viewer's today", stored);
    expect(page.errors).toEqual([]);
  }, 600_000);

  it("an interpreted page keeps an open catalog Dialog and its unsent input across an edit of the dialog's own elements", async () => {
    const { lane } = await stack();
    const { call } = projectTools(lane, "interpreted-dialog-journey");
    // A page of its own, added by one patch before the page opens.
    const DIALOG_PAGE = `import { Dialog, DialogContent, DialogTitle, DialogTrigger, TextField, TextFieldInput, TextFieldLabel } from "karst/catalog";

export default function DialogPage() {
  return <main><Dialog><DialogTrigger>Open</DialogTrigger><DialogContent class="max-w-md"><DialogTitle>Edit</DialogTitle><TextField><TextFieldLabel>Draft</TextFieldLabel><TextFieldInput /></TextField></DialogContent></Dialog></main>;
}
`;
    const added = await call("apply_patch", {
      target: { kind: "project" },
      patch: `*** Begin Patch\n*** Add File: src/routes/dialog.tsx\n${DIALOG_PAGE.split("\n")
        .slice(0, -1)
        .map((row) => `+${row}\n`)
        .join("")}*** End Patch\n`,
    });
    expect(added.status, JSON.stringify(added)).toBe("saved");
    await waitForServed(lane, added.savedBasis.snapshot.head.seq);
    const page = await openPage(new URL("/dialog", lane.runtime.browserUrl).href);
    const trigger = page.page.locator('main button:text-is("Open")');
    await page.until(
      "the page renders the dialog trigger",
      async () => (await trigger.count()) === 1,
    );
    await trigger.click();
    const dialog = page.page.locator('[role="dialog"]');
    await page.until("the dialog opens", async () => (await dialog.count()) === 1);
    await dialog.getByLabel("Draft", { exact: true }).fill("Unsent");

    await page.mark([]);
    // The Dialog, its content and its title are edited in place: each keeps its site.
    const line = DIALOG_PAGE.split("\n").find((row) => row.includes("<DialogTitle>"))!;
    const edited = await call("apply_patch", {
      target: { kind: "project" },
      patch: `*** Begin Patch\n*** Update File: src/routes/dialog.tsx\n@@\n-${line}\n+${line.replace(">Edit<", ">Edit task<").replace("max-w-md", "max-w-lg")}\n*** End Patch\n`,
    });
    expect(edited.status, JSON.stringify(edited)).toBe("saved");
    await waitForServed(lane, edited.savedBasis.snapshot.head.seq);
    await page.until(
      "the open dialog shows the edited title",
      async () => (await dialog.locator(':text-is("Edit task")').count()) > 0,
    );
    expect((await page.marked([])).window, "the update reloaded the page").toBe(true);
    expect(await dialog.count(), "the update closed the dialog").toBe(1);
    expect(
      await dialog.getByLabel("Draft", { exact: true }).inputValue(),
      "the dialog lost its unsent input",
    ).toBe("Unsent");
    expect(page.errors).toEqual([]);
  }, 600_000);
});

// ---- action revalidation selections beside live refresh ----

const ACTION_SCHEMA = `import { collection } from "karst/db";
export const Customers = collection("customers", { name: { type: "text", required: true } }, { title: "name" });
export const Orders = collection("orders", {
  item: { type: "text", required: true },
  customer: { type: "text", required: true },
}, { title: "item" });
`;

/** Reads of orders, customers, both, and one customer's orders; `addCustomer` seeds. */
const ACTION_OPERATIONS = `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export const listOrders = GET(async () => {
  "use server";
  return find({ collection: "orders", select: { item: true, customer: true }, sort: [{ item: "asc" }], limit: null });
});

export const listCustomers = GET(async () => {
  "use server";
  return find({ collection: "customers", select: { name: true }, sort: [{ name: "asc" }], limit: null });
});

export const readSummary = GET(async (): Promise<string> => {
  "use server";
  const orders = await find({ collection: "orders", select: { id: true }, limit: null });
  const customers = await find({ collection: "customers", select: { id: true }, limit: null });
  return orders.length + " orders, " + customers.length + " customers";
});

export const listByCustomer = GET(async (customer: string) => {
  "use server";
  return find({ collection: "orders", where: { customer: { equals: customer } }, select: { item: true }, sort: [{ item: "asc" }], limit: null });
});

export async function addCustomer(name: string): Promise<boolean> {
  "use server";
  await create({ collection: "customers", data: { name } });
  return true;
}
`;

const ACTION_QUERIES = `import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { listByCustomer, listCustomers, listOrders, readSummary } from "./operations";

export const orders = withLiveRefresh(query(listOrders, "orders"));
export const customers = withLiveRefresh(query(listCustomers, "customers"));
export const summary = withLiveRefresh(query(readSummary, "summary"));
export const byCustomer = withLiveRefresh(query(listByCustomer, "byCustomer"));
`;

/** One order write per selection: a named family, none, Solid's default, and one instance. */
const ACTION_ACTIONS = `import { reload, respond } from "@solidjs/web";
import { create } from "karst/db";
import { byCustomer, orders } from "./queries";

export async function placeNamed(item: string, customer: string) {
  "use server";
  await create({ collection: "orders", data: { item, customer } });
  return reload({ revalidate: orders.key });
}

export async function placeEmpty(item: string, customer: string) {
  "use server";
  await create({ collection: "orders", data: { item, customer } });
  return reload({ revalidate: [] });
}

export async function placeOmitted(item: string, customer: string): Promise<boolean> {
  "use server";
  await create({ collection: "orders", data: { item, customer } });
  return true;
}

export async function placeInstance(item: string, customer: string) {
  "use server";
  const row = await create({ collection: "orders", data: { item, customer }, select: { id: true } });
  return respond(row.id, { revalidate: byCustomer.keyFor(customer) });
}
`;

const ACTION_APP = `import { createMemo, createSignal, Loading } from "solid-js";
import { action, createRouter, useAction } from "@solidjs/router";
import { addCustomer } from "./operations";
import { byCustomer, customers, orders, summary } from "./queries";
import { placeEmpty, placeInstance, placeNamed, placeOmitted } from "./actions";

const add = action(addCustomer, "add-customer");
const named = action(placeNamed, "place-named");
const empty = action(placeEmpty, "place-empty");
const omitted = action(placeOmitted, "place-omitted");
const instance = action(placeInstance, "place-instance");

export function OrdersPage() {
  const orderRows = createMemo(() => orders());
  const customerRows = createMemo(() => customers());
  const summaryText = createMemo(() => summary());
  const aliceRows = createMemo(() => byCustomer("Alice"));
  const bobRows = createMemo(() => byCustomer("Bob"));
  const runAdd = useAction(add);
  const runNamed = useAction(named);
  const runEmpty = useAction(empty);
  const runOmitted = useAction(omitted);
  const runInstance = useAction(instance);
  const [item, setItem] = createSignal("");
  const [customer, setCustomer] = createSignal("");
  const [result, setResult] = createSignal("");
  return <main>
    <input id="item" value={item()} onInput={(event) => setItem(event.currentTarget.value)} />
    <input id="customer" value={customer()} onInput={(event) => setCustomer(event.currentTarget.value)} />
    <button id="add-customer" onClick={async () => { const name = customer(); try { setResult("add:" + name + ":" + String(await runAdd(name))); } catch (error) { setResult("add:" + name + ":failed " + String((error as { code?: unknown }).code)); } }}>Add customer</button>
    <button id="place-named" onClick={async () => { const placed = item(); try { setResult("named:" + placed + ":" + String(await runNamed(placed, customer()))); } catch (error) { setResult("named:" + placed + ":failed " + String((error as { code?: unknown }).code)); } }}>Named</button>
    <button id="place-empty" onClick={async () => { const placed = item(); try { setResult("empty:" + placed + ":" + String(await runEmpty(placed, customer()))); } catch (error) { setResult("empty:" + placed + ":failed " + String((error as { code?: unknown }).code)); } }}>Empty</button>
    <button id="place-omitted" onClick={async () => { const placed = item(); try { setResult("omitted:" + placed + ":" + String(await runOmitted(placed, customer()))); } catch (error) { setResult("omitted:" + placed + ":failed " + String((error as { code?: unknown }).code)); } }}>Omitted</button>
    <button id="place-instance" onClick={async () => { const placed = item(); try { setResult("instance:" + placed + ":" + String(await runInstance(placed, customer()))); } catch (error) { setResult("instance:" + placed + ":failed " + String((error as { code?: unknown }).code)); } }}>Instance</button>
    <output id="result">{result()}</output>
    <Loading fallback={<p>Loading orders</p>}><p id="orders">{orderRows().map((row) => row.item + "|" + row.customer).join(";")}</p></Loading>
    <Loading fallback={<p>Loading customers</p>}><p id="customers">{customerRows().map((row) => row.name).join(";")}</p></Loading>
    <Loading fallback={<p>Loading summary</p>}><p id="summary">{summaryText()}</p></Loading>
    <Loading fallback={<p>Loading Alice</p>}><p id="alice">{aliceRows().map((row) => row.item).join(";")}</p></Loading>
    <Loading fallback={<p>Loading Bob</p>}><p id="bob">{bobRows().map((row) => row.item).join(";")}</p></Loading>
  </main>;
}

const Router = createRouter({ routes: [{ path: "/", component: OrdersPage }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

const ACTION_PROJECT: Readonly<Record<string, string>> = {
  "src/schema.ts": ACTION_SCHEMA,
  "src/operations.ts": ACTION_OPERATIONS,
  "src/queries.ts": ACTION_QUERIES,
  "src/actions.ts": ACTION_ACTIONS,
  "src/app.tsx": ACTION_APP,
};

/**
 * Runs in a program's page before its scripts: while held, each program call's answer (a server
 * function's, the board's update) waits for release, though the host has already acted on it.
 */
function holdableProgramCalls() {
  const scope = globalThis as unknown as { fetch: typeof fetch; __calls?: unknown };
  const original = scope.fetch.bind(scope);
  const waiting: (() => void)[] = [];
  const calls = {
    held: false,
    count: 0,
    hold() {
      calls.held = true;
    },
    release() {
      calls.held = false;
      for (const resume of waiting.splice(0)) resume();
    },
  };
  scope.__calls = calls;
  scope.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await original(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (calls.held && new URL(url, location.href).pathname === "/__karst/program/call") {
      calls.count += 1;
      await new Promise<void>((resume) => waiting.push(resume));
    }
    return response;
  };
}

/**
 * Runs in the submitting page before its scripts, after the stream mux observer: gates its
 * query-refresh streams (the live wake) and its server-action answers. `__r05a.wake` holds every
 * refresh-stream `data` frame that arrives while held (the observer holds it in the carrier);
 * `__r05a.answer` holds an action answer the host has already sent. Release delivers them.
 */
function holdableFetch() {
  type Gate = { held: boolean; readonly waiting: (() => void)[] };
  const scope = globalThis as unknown as {
    fetch: typeof fetch;
    __r05a?: unknown;
    __karstStreamMux: { held: number; hold(path: string): void; release(path: string): void };
  };
  const original = scope.fetch.bind(scope);
  const mux = scope.__karstStreamMux;
  const answer: Gate = { held: false, waiting: [] };
  const state = {
    get heldWake() {
      return mux.held;
    },
    heldAnswers: 0,
    hold(gate: "wake" | "answer") {
      if (gate === "wake") mux.hold("/_server/query-refresh");
      else answer.held = true;
    },
    release(gate: "wake" | "answer") {
      if (gate === "wake") return mux.release("/_server/query-refresh");
      answer.held = false;
      for (const resume of answer.waiting.splice(0)) resume();
    },
  };
  scope.__r05a = state;
  const pass = (gate: Gate) =>
    new Promise<void>((resume) => {
      gate.waiting.push(resume);
    });
  scope.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await original(input, init);
    const path = new URL(input instanceof Request ? input.url : String(input), location.href)
      .pathname;
    if (
      (init?.method ?? "GET") === "POST" &&
      path.startsWith("/_server/data/") &&
      response.headers.has("x-karst-invocation-id") &&
      answer.held
    ) {
      state.heldAnswers += 1;
      await pass(answer);
    }
    return response;
  };
}

type ActionView = "orders" | "customers" | "summary" | "alice" | "bob";
const ACTION_VIEWS = ["orders", "customers", "summary", "alice", "bob"] as const;
type QueryFamily = "orders" | "customers" | "summary" | "byCustomer";
const QUERY_FAMILIES = ["orders", "customers", "summary", "byCustomer"] as const;
const familyOfView = (view: ActionView): QueryFamily =>
  view === "alice" || view === "bob" ? "byCustomer" : view;
/** The view a Router cache key names: `orders[]`, `byCustomer["Alice"]`, ... */
const keyOfView = (view: ActionView): string =>
  view === "alice" ? 'byCustomer["Alice"]' : view === "bob" ? 'byCustomer["Bob"]' : `${view}[]`;
const viewOfKey = (key: string): ActionView =>
  key === 'byCustomer["Alice"]'
    ? "alice"
    : key === 'byCustomer["Bob"]'
      ? "bob"
      : (key.slice(0, key.indexOf("[")) as ActionView);

interface ActionViewRow {
  /**
   * Query GETs by client in the write's window: live-triggered, plus, in A, a settlement's
   * post-commit read and Router's revalidation of a direct answer's selection.
   */
  readonly gets: { readonly a: number; readonly b: number };
  /** Whether the action's single-flight data (client A) carried this view's key. */
  readonly collected: boolean;
  /** Whether Router revalidates this view in A from a direct answer's selection (no flight data). */
  readonly routerSelected: boolean;
  /** Submit to the view showing the write, by client, for a view the write changes. */
  readonly visibleMs?: { readonly a: number; readonly b: number };
}
interface ActionWriteRow {
  readonly write: string;
  /** How A's action answer arrived: with flight data, or as a direct answer Router revalidates after. */
  readonly delivery: "single-flight" | "direct";
  /** The action answer's `X-Revalidate`; null when absent (Solid's default). */
  readonly revalidate: string | null;
  /** The keys of the answer's single-flight data. */
  readonly collectedKeys: readonly string[];
  readonly views: Readonly<Record<ActionView, ActionViewRow>>;
  /** Host query executions by family and HTTP path; `byCustomer` counts both instances. */
  readonly executions: Readonly<
    Record<QueryFamily, Readonly<Record<QuerySnapshotMark["path"], number>>>
  >;
  /** Executions of any other query in the window. */
  readonly other: readonly QuerySnapshotMark[];
  /** Controlled ordering facts in client A. */
  readonly ordering?: Readonly<Record<string, number>>;
  /** Every server call A made in the write's window, by kind, in order. */
  readonly requestsA: readonly ("POST" | "GET" | "stream")[];
}

/**
 * Authored action revalidation selections beside table-
 * filtered live refresh. The page lists orders, customers, a summary reading both, and the orders
 * of Alice and of Bob (`byCustomer.keyFor(name)`); every query is wrapped in `withLiveRefresh`.
 * Clients A and B show it; A writes an order per selection: `reload({ revalidate: orders.key })`,
 * `reload({ revalidate: [] })`, an omitted selection, and `respond(id, { revalidate:
 * byCustomer.keyFor("Bob") })`. Then the named write in A under controlled ordering: its refresh
 * stream held until flight data shows the order (single-flight only), and its action answer held
 * until the live GET shows it. Holding the stream also holds new bindings' attachment answers. Per write and
 * view: the answer's selection and collected keys, GETs per client, host executions per family and
 * path, and submit-to-visible time. The compiled and the interpreted client both answer an action
 * with single-flight data; `delivery: "direct"` is the answer whose `X-Revalidate` Router follows by
 * GET.
 *
 * Lower layers prove the matcher, collection, X-Revalidate emission, direct responses, Date keys,
 * durable replay and the excluded-optimistic refresh (app-host native-single-flight-query-identity
 * and operation-ingress, client-compiler native-single-flight-database, client-runtime
 * managed-optimism and single-flight-record-keys, server-operation async-execution).
 */
async function actionRevalidationJourney(
  stack: { readonly lane: Lane; readonly work: string },
  key: string,
  delivery: ActionWriteRow["delivery"],
): Promise<readonly ActionWriteRow[]> {
  const flight = delivery === "single-flight";
  const { lane, work } = stack;
  const url = new URL("/", lane.runtime.browserUrl).href;
  const opened = Date.now();
  const a = await openPage(url, holdableFetch, true);
  const b = await openPage(url);
  const text = (on: Page, id: string) =>
    on.page.evaluate((element) => document.getElementById(element)?.textContent ?? null, id);
  /** When `on` first shows `expected` in `view`. */
  const shownAt = async (on: Page, view: ActionView, expected: string, timeout = 60_000) => {
    try {
      return (await (
        await on.page.waitForFunction(
          ([id, wanted]) =>
            document.getElementById(id)?.textContent === wanted ? Date.now() : false,
          [view, expected] as const,
          { timeout, polling: 20 },
        )
      ).jsonValue()) as number;
    } catch (error) {
      throw new Error(
        `the ${view} view shows ${JSON.stringify(expected)}: ${JSON.stringify(await text(on, view))} ${await on.dump()}`,
        { cause: error },
      );
    }
  };
  type Get = { readonly id: string; readonly args: string; readonly atMs: number };
  const gets = { a: [] as Get[], b: [] as Get[] };
  for (const [on, list] of [
    [a, gets.a],
    [b, gets.b],
  ] as const) {
    on.page.on("request", (request) => {
      const target = new URL(request.url());
      if (request.method() === "GET" && target.pathname.startsWith("/_server/data/")) {
        list.push({
          id: decodeURIComponent(target.pathname.slice("/_server/data/".length)),
          args: target.searchParams.get("args") ?? "",
          atMs: Date.now(),
        });
      }
    });
  }
  const requestsA: ("POST" | "GET" | "stream")[] = [];
  a.page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/_server/data/")) requestsA.push(request.method() as "POST" | "GET");
    // A refresh stream is a virtual stream: it counts where its control POST opens it.
    for (const open of streamMuxOpensOf(request))
      if (open.path === "/_server/query-refresh") requestsA.push("stream");
  });
  type Answer = {
    readonly revalidate: string | null;
    readonly singleFlight: boolean;
    readonly keys: readonly string[];
  };
  const answers: Promise<Answer>[] = [];
  a.page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    const headers = response.headers();
    if (
      response.request().method() !== "POST" ||
      headers["x-karst-invocation-id"] === undefined ||
      !path.startsWith("/_server/data/")
    )
      return;
    // A direct answer's body can be gone by the time it is read; it carries no flight data.
    answers.push(
      response
        .text()
        .catch(() => "")
        .then((body) => ({
          revalidate: headers["x-revalidate"] ?? null,
          singleFlight: headers["x-single-flight"] === "true",
          keys: Object.keys(
            (body === "" ? {} : (JSON.parse(body) as { data?: object })).data ?? {},
          ).sort(),
        })),
    );
  });
  const gate = (on: Page, action: "hold" | "release", which: "wake" | "answer") =>
    on.page.evaluate(
      ([verb, name]) =>
        (
          globalThis as unknown as { __r05a: Record<"hold" | "release", (gate: string) => void> }
        ).__r05a[verb](name),
      [action, which] as const,
    );
  const held = (on: Page) =>
    on.page.evaluate(() => {
      const state = (globalThis as unknown as { __r05a: { heldWake: number; heldAnswers: number } })
        .__r05a;
      return { wake: state.heldWake, answers: state.heldAnswers };
    });

  // The model the views show.
  const placed: { item: string; customer: string }[] = [];
  const expectedOf = (view: ActionView): string =>
    view === "orders"
      ? placed.map((row) => `${row.item}|${row.customer}`).join(";")
      : view === "customers"
        ? "Alice;Bob"
        : view === "summary"
          ? `${placed.length} orders, 2 customers`
          : placed
              .filter((row) => row.customer === (view === "alice" ? "Alice" : "Bob"))
              .map((row) => row.item)
              .join(";");

  await a.until(
    "the page renders its customers view",
    async () => (await text(a, "customers")) !== null,
  );
  for (const [index, name] of ["Alice", "Bob"].entries()) {
    await a.page.locator("#customer").fill(name);
    await a.page.locator("#add-customer").click();
    await shownAt(a, "customers", ["Alice", "Bob"].slice(0, index + 1).join(";"));
    await a.until(
      `adding ${name} reports its result`,
      async () => (await text(a, "result"))?.startsWith(`add:${name}:`) === true,
    );
    expect.soft(await text(a, "result"), `add ${name} result`).toBe(`add:${name}:true`);
  }
  for (const on of [a, b])
    for (const view of ACTION_VIEWS) await shownAt(on, view, expectedOf(view));
  // The first write's window asserts no customers GET, which no condition proves: one poll cycle
  // lets the seeding's last refetches land before it (A's live refetch can follow what A shows).
  await onePollCycle();

  /**
   * The family of each query reference: the summary reads two tables, the customers list the
   * table no other single-table read shares, and of the two orders readers `byCustomer` is the one
   * whose GETs carry a customer argument. Known once a write has live-refreshed both clients.
   */
  let familyById: Map<string, QueryFamily> | undefined;
  const classify = async () => {
    const readsById = new Map<string, Set<string>>();
    for (const mark of await querySnapshotMarks(work)) {
      if (mark.atMs < opened || mark.reads === "disposed") continue;
      readsById.set(
        mark.serverReferenceId,
        new Set([...(readsById.get(mark.serverReferenceId) ?? []), mark.reads]),
      );
    }
    const reads = new Map(
      [...readsById].map(([id, values]) => {
        expect([...values], `one read set per reference ${id}`).toHaveLength(1);
        return [id, [...values][0]!] as const;
      }),
    );
    expect([...reads.values()], JSON.stringify([...reads])).not.toContain("unknown");
    const singles = [...reads.values()].filter((value) => !value.includes(","));
    const ordersTable = singles.find(
      (value) => singles.filter((other) => other === value).length === 2,
    );
    const withArgs = new Set(
      [...gets.a, ...gets.b].filter((get) => /Alice|Bob/u.test(get.args)).map((get) => get.id),
    );
    const families = new Map(
      [...reads].map(([id, value]) => [
        id,
        value.includes(",")
          ? ("summary" as const)
          : value !== ordersTable
            ? ("customers" as const)
            : withArgs.has(id)
              ? ("byCustomer" as const)
              : ("orders" as const),
      ]),
    );
    expect([...families.values()].sort(), JSON.stringify([...reads])).toEqual(
      [...QUERY_FAMILIES].sort(),
    );
    return families;
  };

  const rows: ActionWriteRow[] = [];
  /** `act` submits in A and returns the submit time with any ordering facts; `item` goes to `customer`. */
  const measure = async (
    write: string,
    item: string,
    customer: string,
    act: () => Promise<{ readonly started: number; readonly ordering?: Record<string, number> }>,
  ) => {
    const answered = answers.length;
    requestsA.length = 0;
    placed.push({ item, customer });
    const changed = ACTION_VIEWS.filter(
      (view) =>
        view !== "customers" &&
        (view === "orders" || view === "summary" || (view === "alice") === (customer === "Alice")),
    );
    const { started, ordering } = await act();
    const shown = await Promise.all(
      changed.map(
        async (view) =>
          [
            view,
            await shownAt(a, view, expectedOf(view)),
            await shownAt(b, view, expectedOf(view)),
          ] as const,
      ),
    );
    await expect
      .poll(() => answers.length > answered, {
        timeout: 30_000,
        interval: 50,
        message: `${write}: A's action answer arrives`,
      })
      .toBe(true);
    // Every view is asserted unchanged or not refetched in some client, which no condition proves:
    // one poll cycle lets a stray refresh land in the window.
    await onePollCycle();
    // The first write's classification reads its window's marks too.
    await marksCovering(work, started, [gets.a, gets.b]);
    for (const on of [a, b])
      for (const view of ACTION_VIEWS)
        expect(await text(on, view), `${write}: ${view}`).toBe(expectedOf(view));
    const sent = await Promise.all(answers.slice(answered));
    expect(sent, write).toHaveLength(1);
    const answer = sent[0]!;
    expect(answer.singleFlight, `${write} ${JSON.stringify(answer)}`).toBe(flight);
    // Router's stock rule for a direct answer: absent selects all, else prefix match on its pieces.
    const routerSelects = (view: ActionView) =>
      !flight &&
      (answer.revalidate === null ||
        answer.revalidate
          .split(",")
          .some((prefix) => prefix !== "" && keyOfView(view).startsWith(prefix)));
    familyById ??= await classify();
    const viewOfGet = (get: Get): ActionView | undefined => {
      const family = familyById!.get(get.id);
      return family === undefined
        ? undefined
        : family !== "byCustomer"
          ? family
          : get.args.includes("Alice")
            ? "alice"
            : "bob";
    };
    // Each client has refetched every view the write changes, except what A's flight data carried,
    // and A every view a direct answer's selection names.
    const refetched = (list: readonly Get[], view: ActionView) =>
      list.some((get) => get.atMs >= started && viewOfGet(get) === view);
    await expect
      .poll(
        () =>
          changed.every(
            (view) =>
              (answer.keys.some((entry) => viewOfKey(entry) === view) || refetched(gets.a, view)) &&
              refetched(gets.b, view),
          ) && ACTION_VIEWS.every((view) => !routerSelects(view) || refetched(gets.a, view)),
        {
          timeout: 30_000,
          interval: 50,
          message: `${write}: the clients refetch the changed views`,
        },
      )
      .toBe(true);
    const { ended, marks } = await marksCovering(
      work,
      started,
      [gets.a, gets.b],
      answer.keys.length,
    );
    const executions = Object.fromEntries(
      QUERY_FAMILIES.map((family) => {
        const counted = { get: 0, "single-flight": 0, render: 0 };
        for (const mark of marks)
          if (familyById!.get(mark.serverReferenceId) === family) counted[mark.path] += 1;
        return [family, counted];
      }),
    ) as Record<QueryFamily, Record<QuerySnapshotMark["path"], number>>;
    const views = Object.fromEntries(
      ACTION_VIEWS.map((view) => {
        const within = (list: readonly Get[]) =>
          list.filter((get) => viewOfGet(get) === view && get.atMs >= started && get.atMs <= ended)
            .length;
        const visible = shown.find(([name]) => name === view);
        return [
          view,
          {
            gets: { a: within(gets.a), b: within(gets.b) },
            collected: answer.keys.some((entry) => viewOfKey(entry) === view),
            routerSelected: routerSelects(view),
            ...(visible === undefined
              ? {}
              : { visibleMs: { a: visible[1] - started, b: visible[2] - started } }),
          },
        ];
      }),
    ) as Record<ActionView, ActionViewRow>;
    const row: ActionWriteRow = {
      write,
      delivery,
      revalidate: answer.revalidate,
      collectedKeys: answer.keys,
      views,
      executions,
      other: marks.filter((mark) => !familyById!.has(mark.serverReferenceId)),
      ...(ordering === undefined ? {} : { ordering }),
      requestsA: [...requestsA],
    };
    rows.push(row);
    console.log(`R05A ${key} ${JSON.stringify(row)}`);
    const context = `${write}: ${JSON.stringify(row)}`;
    // Server collection is the answer's data: one single-flight execution per collected key.
    for (const family of QUERY_FAMILIES) {
      expect(executions[family]["single-flight"], context).toBe(
        answer.keys.filter((entry) => familyOfView(viewOfKey(entry)) === family).length,
      );
      // Every host GET execution is one client's GET.
      expect(executions[family].get, context).toBe(
        ACTION_VIEWS.filter((view) => familyOfView(view) === family).reduce(
          (sum, view) => sum + views[view].gets.a + views[view].gets.b,
          0,
        ),
      );
      expect(executions[family].render, context).toBe(0);
    }
    expect(row.other, context).toEqual([]);
    // An order write never refetches the customers list through live refresh; only a direct
    // answer whose selection names it makes Router refetch it in A.
    expect(views.customers.gets.b, context).toBe(0);
    if (routerSelects("customers")) expect(views.customers.gets.a, context).toBeGreaterThan(0);
    else expect(views.customers.gets.a, context).toBe(0);
    // The observing client's order readers refresh through live refresh alone.
    for (const view of changed) expect(views[view].gets.b, context).toBeGreaterThan(0);
    return row;
  };
  const fillOrder = async (item: string, customer: string) => {
    await a.page.locator("#item").fill(item);
    await a.page.locator("#customer").fill(customer);
  };
  const submit = (button: string, item: string, customer: string) => async () => {
    await fillOrder(item, customer);
    const started = Date.now();
    await a.page.locator(`#place-${button}`).click();
    return { started };
  };
  const resultOf = async (mode: string, item: string) => {
    await a.until(
      `the ${mode} action for ${item} reports its result`,
      async () => (await text(a, "result"))?.startsWith(`${mode}:${item}:`) === true,
    );
    return (await text(a, "result"))!.slice(`${mode}:${item}:`.length);
  };

  const named = await measure(
    "reload orders.key",
    "Order 1",
    "Alice",
    submit("named", "Order 1", "Alice"),
  );
  expect(named, JSON.stringify(named)).toMatchObject({
    revalidate: "orders",
    collectedKeys: flight ? ["orders[]"] : [],
  });
  expect.soft(await resultOf("named", "Order 1"), "reload orders.key result").toBe("undefined");

  const empty = await measure("reload []", "Order 2", "Bob", submit("empty", "Order 2", "Bob"));
  expect(empty, JSON.stringify(empty)).toMatchObject({ revalidate: ",", collectedKeys: [] });
  expect.soft(await resultOf("empty", "Order 2"), "reload [] result").toBe("undefined");
  // Live refresh still brings the order to both clients.
  expect(empty.views.orders.gets, JSON.stringify(empty)).toEqual({ a: 1, b: 1 });

  const omitted = await measure(
    "omitted",
    "Order 3",
    "Alice",
    submit("omitted", "Order 3", "Alice"),
  );
  expect(omitted, JSON.stringify(omitted)).toMatchObject({
    revalidate: null,
    collectedKeys: flight
      ? ['byCustomer["Alice"]', 'byCustomer["Bob"]', "customers[]", "orders[]", "summary[]"]
      : [],
  });
  expect.soft(await resultOf("omitted", "Order 3"), "omitted result").toBe("true");
  // The answer carries every view and its binding, so A sends the write and one replacement stream.
  if (flight) expect(omitted.requestsA, JSON.stringify(omitted)).toEqual(["POST", "stream"]);
  // A direct answer carries no view, so Router reads each one, once, and no refresh reads it again.
  else {
    expect(
      omitted.requestsA.filter((request) => request === "GET"),
      JSON.stringify(omitted),
    ).toHaveLength(ACTION_VIEWS.length);
  }

  const instance = await measure(
    "respond keyFor(Bob)",
    "Order 4",
    "Bob",
    submit("instance", "Order 4", "Bob"),
  );
  expect(instance, JSON.stringify(instance)).toMatchObject({
    revalidate: 'byCustomer["Bob"]',
    collectedKeys: flight ? ['byCustomer["Bob"]'] : [],
  });
  expect
    .soft(await resultOf("instance", "Order 4"), "respond keyFor(Bob) result")
    .toMatch(/^(?!failed)\S+$/u);

  // (A) Flight data applied before the live wake: A's refresh stream is held until flight data shows
  // the order. A direct answer carries no flight data, so a direct journey skips this write.
  if (flight) {
    const flightFirst = await measure(
      "reload orders.key, flight data before the wake",
      "Order 5",
      "Alice",
      async () => {
        await gate(a, "hold", "wake");
        const { started } = await submit("named", "Order 5", "Alice")();
        const answerAt = await shownAt(a, "orders", expectedOf("orders"));
        await a.until("A's live wake arrives and is held", async () => (await held(a)).wake > 0);
        const ordersGetsBeforeWake = gets.a.filter(
          (get) => get.atMs >= started && familyById!.get(get.id) === "orders",
        ).length;
        await gate(a, "release", "wake");
        return { started, ordering: { answerVisibleMs: answerAt - started, ordersGetsBeforeWake } };
      },
    );
    expect
      .soft(await resultOf("named", "Order 5"), "flight-first reload orders.key result")
      .toBe("undefined");
    // The flight data's binding replaces the one whose wake is held, so that wake reads nothing.
    expect(flightFirst.ordering, JSON.stringify(flightFirst)).toMatchObject({
      ordersGetsBeforeWake: 0,
    });
    expect.soft(flightFirst.views.orders.gets.a, JSON.stringify(flightFirst)).toBe(0);
  }

  // (B) Live wake before flight data: A's action answer is held until the live GET shows the order.
  // On a flight the wake waits for the answer, so this GET comes when that hold expires.
  const wakeFirst = await measure(
    "reload orders.key, wake before flight data",
    "Order 6",
    "Bob",
    async () => {
      await gate(a, "hold", "answer");
      const { started } = await submit("named", "Order 6", "Bob")();
      const liveAt = await shownAt(a, "orders", expectedOf("orders"));
      const ordersGetsBeforeAnswer = gets.a.filter(
        (get) => get.atMs >= started && familyById!.get(get.id) === "orders",
      ).length;
      expect((await held(a)).answers, "A's action answer is held").toBe(1);
      expect(
        await text(a, "result"),
        "the action reported before its answer was released",
      ).not.toMatch(/^named:Order 6:/u);
      await gate(a, "release", "answer");
      expect
        .soft(await resultOf("named", "Order 6"), "wake-first reload orders.key result")
        .toBe("undefined");
      return { started, ordering: { liveVisibleMs: liveAt - started, ordersGetsBeforeAnswer } };
    },
  );
  expect(wakeFirst.ordering, JSON.stringify(wakeFirst)).toMatchObject({
    ordersGetsBeforeAnswer: 1,
  });
  if (flight) expect.soft(wakeFirst.views.orders.gets.a, JSON.stringify(wakeFirst)).toBe(1);

  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
  return rows;
}

/**
 * The authored orders page compiled and interpreted (relaxed). Each executor is project
 * configuration, so each has its own stack; the page, schema and actions are its initial source.
 */
describe("authored action selections on the compiled executor", () => {
  const stack = workCountedStack({ execution: { defaultExecutor: "esm" } }, ACTION_PROJECT);
  it("applies authored action revalidation selections beside table-filtered live refresh across two clients", async () => {
    await actionRevalidationJourney(await stack(), "action-compiled", "single-flight");
  }, 600_000);
});

describe("authored action selections on the interpreted executor", () => {
  const stack = workCountedStack({ execution: { defaultExecutor: "interpreter" } }, ACTION_PROJECT);
  it("applies interpreted authored action revalidation selections beside table-filtered live refresh across two clients", async () => {
    await actionRevalidationJourney(await stack(), "action-interpreted", "single-flight");
  }, 600_000);
});

/** Seeds an owner and reads the pets as stored; never mounted. */
const PETS_PROBE_SOURCE = `import { create, find } from "karst/db";

export async function probe(op: string, payload: string): Promise<string> {
  "use server";
  if (op === "seed-owner") return JSON.stringify(await create({ collection: "owners", data: JSON.parse(payload) }));
  if (op === "pets") return JSON.stringify(await find({ collection: "pets", limit: null }));
  throw new Error("unknown probe " + op);
}

export default function Main() {
  return <button onClick={() => probe("pets", "null")}>probe</button>;
}
`;

/**
 * The forms a field request extends run. A `pets` collection
 * instance has a page whose create form and edit form store their field lists. The save has the
 * shape the classifier's controller submits for "add nick, an owner, a rank and a seen on date to pets": one
 * change set of the collection's write and the page's update, each form's list being the value the
 * host read of the places (`collectionFieldPlacesV1`) gives it. The list stays on its default columns,
 * as the review offers it. Then in Chrome the create form takes a text, a link picked by title and
 * a date, and stores them with the default of the required field it does not ask for; the edit form
 * loads a record stored before the fields existed, with that default, and stores a text, a link and
 * a number. Which value each place takes is proven in collection-places.test.ts, and the
 * controller's own entries in classifier-controller.test.ts; here only that the saved forms run.
 *
 * Its own stack, history-sourced: no agent tool saves this batch, so the test saves it on the
 * runtime's session without delivering, and a history-sourced project serves that head on its
 * next start. Live delivery of this save to an open page is not shown here.
 */
it("field edits: a create form and an edit form extended with a collection's new fields take a text, a link, a number and a date and store them", async () => {
  const selected = await lifecycleFixture(
    { ".karst/opening.json": starterOpeningText(STARTER) },
    // A history-sourced first start opens the starter's file pages; the configuration declares them.
    { ...STARTER_ROUTING, authoring: { nativeFilesystem: false } },
    [],
    { programs: true, builtCatalog: true },
  );
  let lane = await startRuntime(selected);
  await waitForServed(lane, 0);
  const { fill } = projectTools(lane, "field-edits-forms");
  const named = { name: { type: "text", required: true } };
  await fill(
    "Collection",
    { name: literal("owners"), fields: literal(named), title: literal("name") },
    { kind: "new-module", path: "src/Owners.ts" },
  );
  await fill(
    "Collection",
    { name: literal("pets"), fields: literal(named), title: literal("name") },
    { kind: "new-module", path: "src/Pets.ts" },
  );
  // Both forms leave `fields` out, so the fill stores each list; the list leaves `columns` out.
  await fill(
    "CollectionPage",
    {
      collection: literal("pets"),
      list: {
        kind: "child-template",
        template: { library: "RecordList" },
        fills: {
          sortDescending: literal(false),
          presentation: literal("table"),
          toolbarActions: {
            kind: "child-list",
            items: [{ template: { library: "CreateRecordAction" }, fills: {} }],
          },
          rowActions: {
            kind: "child-list",
            items: [
              { template: { library: "EditRecordAction" }, fills: { rowId: scope("rowId") } },
            ],
          },
        },
      },
    },
    { kind: "route", path: "src/routes/pets/index.tsx", routePath: "/pets" },
  );

  const LABELS = ["Name", "Nick", "Owner", "Rank", "Seen on"];
  /** The pet fields a form labels, in document order; a picker or a date picker may hold further labels of its own. */
  const labels = (shown: Page, root: string) =>
    shown.page.evaluate(
      ([selector, known]) =>
        [...document.querySelector(selector)!.querySelectorAll("label")]
          .map((label) => label.textContent?.trim() ?? "")
          .filter((text) => known.includes(text)),
      [root, LABELS] as const,
    );
  const listed = (shown: Page) =>
    shown.page.evaluate(() =>
      [...document.querySelectorAll("main table:not(form table) > tbody > tr")]
        .map((row) => row.querySelector("td")?.textContent?.trim() ?? "")
        .filter(
          (text) => text !== "" && text !== "No results." && !text.startsWith("No records yet."),
        ),
    );
  /** Opens the labelled picker of a form and picks an option by its title. */
  const pick = async (shown: Page, form: string, label: string, option: string) => {
    const trigger = shown.page.locator(`${form} button[aria-label="${label}"]`);
    await shown.until(`picker ${label} is rendered`, async () => (await trigger.count()) === 1);
    await trigger.click();
    const item = shown.page.locator(`[role=option]:has-text("${option}")`).first();
    await shown.until(
      `option ${option} of ${label} is listed`,
      async () => (await item.count()) > 0,
    );
    await item.click();
    await shown.until(
      `${label} shows ${option}`,
      async () => (await trigger.textContent())?.includes(option) === true,
    );
  };

  // (1) Before the request: the create form asks for the name alone, and stores one pet.
  const first = await openPage(new URL("/pets", lane.runtime.browserUrl).href);
  const firstForm = await openCreate(first, "the pets create dialog");
  expect(await labels(first, CREATE_FORM)).toEqual(["Name"]);
  await firstForm.getByLabel("Name", { exact: true }).fill("Rex");
  await firstForm.locator('button[type="submit"]').click();
  await first.until(
    "the list shows the pet stored before the request",
    async () => JSON.stringify(await listed(first)) === JSON.stringify(["Rex"]),
  );
  expect(first.errors).toEqual([]);
  await first.page.close();

  // (2) The request's rows as the add-fields form gives them, and what each place of pets does with them.
  const rows: readonly CollectionNewFieldV1[] = [
    { name: "nick", kind: "text" },
    { name: "owner", kind: "link:owners" },
    { name: "rank", kind: "number", required: true, default: 3 },
    { name: "seenOn", kind: "date" },
  ];
  const fields = collectionFieldAddListV1(rows);
  const nick = { name: "nick", label: "Nick", input: "text", required: false };
  // A link's entry names its stored key and its target.
  const owner = {
    name: "ownerId",
    label: "Owner",
    input: "relationship",
    required: false,
    collection: "owners",
  };
  const rank = { name: "rank", label: "Rank", input: "number" };
  const seenOn = { name: "seenOn", label: "Seen on", input: "date", required: false };
  const head = lane.session.acceptedSnapshot().head.seq;
  await projectHost(lane, async ({ filler, coordinator }) => {
    const reading = async () => {
      const catalog = await filler.catalog({
        kind: "project",
        snapshot: lane.session.acceptedSnapshot(),
      });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = catalog.collections();
      if (read.kind !== "collections") throw new Error(JSON.stringify(read));
      const pets = read.collections.find((row) => row.name === "pets")!;
      if (pets.fields === "unreadable") throw new Error("pets is unreadable");
      const judged = catalog.collectionFieldPlaces(pets, fields);
      return {
        pets,
        declared: pets.fields.map((field) => field.name),
        judged,
        places: pets.places.filter(
          (place): place is CollectionSlotPlaceV1 => place.class !== "hand-written",
        ),
      };
    };
    const { pets, declared, judged } = await reading();
    if (judged.kind !== "places") throw new Error(JSON.stringify(judged));
    const taken = judged.places.flatMap((row) =>
      row.verdict === "takes" && row.place.class !== "hand-written"
        ? [{ place: row.place, value: row.value }]
        : [],
    );
    expect(judged.places).toHaveLength(3);
    expect(
      taken.map((row) => `${row.place.address} ${row.place.source} ${row.place.class}`).sort(),
    ).toEqual([
      "list/columns row-keys default-list",
      "list/rowActions[0]/fields edit-fields stored",
      "list/toolbarActions[0]/fields create-fields stored",
    ]);
    const create = taken.find((row) => row.place.source === "create-fields")!,
      edit = taken.find((row) => row.place.source === "edit-fields")!;
    // The create form asks for a field only when it is required and has no default; the edit form states `required` as declared.
    expect(create.value).toEqual([
      ...(create.place.entries as readonly JsonValue[]),
      nick,
      owner,
      { ...rank, required: false },
      seenOn,
    ]);
    expect(edit.value).toEqual([
      ...(edit.place.entries as readonly JsonValue[]),
      nick,
      owner,
      { ...rank, required: true },
      seenOn,
    ]);

    // (3) The save: the collection's write, an update of its instance's fields slot in declared order,
    // then one update of the page with both forms' values in its recorded `list`. The default list stays off.
    if (pets.owner.kind !== "instance") throw new Error(JSON.stringify(pets.owner));
    const { instance, slot, recorded } = pets.owner;
    expect(edit.place.instance).toBe(create.place.instance);
    const record = (
      await coordinator.instances("field-edits-forms", { kind: "read", id: create.place.instance })
    ).result;
    if (record.kind !== "read") throw new Error(JSON.stringify(record));
    let list = (record.instance.record.fills as unknown as { readonly list: Recorded }).list;
    for (const { place, value } of [create, edit])
      list = recordedWith(list, place.address.slice("list/".length), value);
    const entries = [
      {
        kind: "instance.update",
        id: instance,
        changes: {
          fills: {
            [slot]: literal(
              Object.fromEntries([
                ...declared.map((name) => [name, recorded[name]!] as const),
                ...fields.map(({ name, ...field }) => [name, field] as const),
              ]),
            ),
          },
        },
      },
      {
        kind: "instance.update",
        id: create.place.instance,
        changes: { fills: { list: { kind: "child-template", ...requestChild(list) } } },
      },
    ];
    const result = await coordinator.mutate({
      operation: "application-write",
      applicationWrite: { operations: entries as never },
      attachmentKey: "field-edits-forms",
      invocationId: `ati1_b3:${(++projectToolInvocation).toString(16).padStart(32, "0")}`,
    });
    expect(result.status, JSON.stringify(result)).toBe("saved");
    expect(result.application?.entries).toEqual([
      { index: 0, outcome: "changed" },
      { index: 1, outcome: "changed" },
    ]);
    // One revision. The saved source holds the fields and exactly the values read for the two forms.
    expect(lane.session.acceptedSnapshot().head.seq).toBe(head + 1);
    const after = await reading();
    expect(after.declared).toEqual(["name", "nick", "owner", "rank", "seenOn"]);
    expect(
      Object.fromEntries(
        after.places.map((place) => [place.address, [place.class, place.entries]]),
      ),
    ).toEqual({
      "list/columns": ["default-list", undefined],
      "list/toolbarActions[0]/fields": ["stored", create.value],
      "list/rowActions[0]/fields": ["stored", edit.value],
    });
  });

  // (4) The next start serves the saved head. An owner to link to, and the pets as stored.
  await stop();
  lane = await startRuntime(selected);
  const served = await waitForServed(lane, head + 1);
  const probeSaved = await saved(lane, PROBE, [{ path: PROBE_MAIN, source: PETS_PROBE_SOURCE }]);
  await eligibleAt(lane, PROBE, served, probeSaved.revision.revisionId);
  const probe = probeOf(lane);
  const ada = (await probe.call("seed-owner", { name: "Ada" })) as { readonly id: string };
  const stored = async () =>
    Object.fromEntries(
      ((await probe.call("pets")) as { readonly name: string }[]).map((row) => [row.name, row]),
    );
  // The pet stored before the request reads back with the default of the required field.
  expect(await stored()).toMatchObject({
    Rex: { nick: null, ownerId: null, rank: 3, seenOn: null },
  });

  // (5) The create form: the stored field, then the four new ones. It takes a text, a link and a date; Rank is left empty.
  const page = await openPage(new URL("/pets", lane.runtime.browserUrl).href);
  const form = await openCreate(page, "the pets create dialog");
  await page.until(
    "the create form shows the new fields",
    async () => JSON.stringify(await labels(page, CREATE_FORM)) === JSON.stringify(LABELS),
  );
  await form.getByLabel("Name", { exact: true }).fill("Mia");
  await form.getByLabel("Nick", { exact: true }).fill("Mimi");
  await pick(page, CREATE_FORM, "Owner", "Ada");
  // The first day of the month the calendar opens on.
  await form.locator('button[aria-label="Open Seen on calendar"]').click();
  const day = page.page
    .locator(
      '[role="dialog"] [role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])',
    )
    .first();
  await page.until("the calendar lists its days", async () => (await day.count()) > 0);
  await day.click();
  await page.until(
    "the date segments show the picked day",
    async () =>
      (await form
        .locator('[role="spinbutton"][data-type="year"]')
        .getAttribute("aria-valuetext")) !== "Empty",
  );
  await form.locator('button[type="submit"]').click();
  await page.until(
    "the list shows the created pet",
    async () => JSON.stringify((await listed(page)).sort()) === JSON.stringify(["Mia", "Rex"]),
  );
  const mia = {
    name: "Mia",
    nick: "Mimi",
    ownerId: ada.id,
    rank: 3,
    seenOn: expect.stringMatching(/^\d{4}-\d{2}-01T00:00:00\.000Z$/u),
  };
  expect(await stored()).toMatchObject({
    Mia: mia,
    Rex: { nick: null, ownerId: null, rank: 3, seenOn: null },
  });

  // (6) The edit form loads the earlier pet into the same fields, its rank the default, and stores a text, a link and a number.
  await page.page.locator('main tbody tr:has-text("Rex") [data-slot=action-menu] > button').click();
  await page.page.locator("[role=menuitem]", { hasText: "Edit" }).click();
  const dialog = '[role="dialog"] form';
  const edit = page.page.locator(dialog);
  await page.until(
    "Edit loads the pet stored before the request",
    async () =>
      (await edit.count()) === 1 &&
      (await edit.getByLabel("Name", { exact: true }).inputValue()) === "Rex" &&
      (await edit.getByLabel("Rank", { exact: true }).inputValue()) === "3" &&
      (await page.page.locator(`${dialog} button[aria-label="Owner"]`).count()) === 1,
  );
  expect(await labels(page, dialog)).toEqual(LABELS);
  expect(await edit.getByLabel("Nick", { exact: true }).inputValue()).toBe("");
  await edit.getByLabel("Nick", { exact: true }).fill("Rexy");
  await pick(page, dialog, "Owner", "Ada");
  await edit.getByLabel("Rank", { exact: true }).fill("7");
  await page.page.locator('[role="dialog"] button:has-text("Save")').click();
  await page.until(
    "Edit saves and closes",
    async () => (await page.page.locator('[role="dialog"]').count()) === 0,
  );
  expect(await stored()).toMatchObject({
    Mia: mia,
    Rex: { name: "Rex", nick: "Rexy", ownerId: ada.id, rank: 7, seenOn: null },
  });
  expect(page.errors).toEqual([]);
}, 900_000);

// ---- board template journeys ----

const BOARD_SCHEMA = `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  due: { type: "date" },
}, { title: "title" });
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  status: { type: "enum", values: ["todo", "doing", "done"], required: true },
  points: { type: "number" },
  estimate: { type: "number" },
  assignee: { type: "text" },
  due: { type: "date" },
  project: { type: "relationship", collection: "projects", required: true },
});
`;

/** Seeds projects and tasks (ISO strings become dates) and reads tasks back; never mounted. */
const BOARD_PROBE_SOURCE = `import { create, find } from "karst/db";

export async function probe(op: string, payload: string): Promise<string> {
  "use server";
  const data = JSON.parse(payload);
  if (op === "seed-project") return JSON.stringify(await create({ collection: "projects", data: { ...data, due: new Date(data.due) } }));
  if (op === "seed-task") return JSON.stringify(await create({ collection: "tasks", data: { ...data, due: new Date(data.due) } }));
  if (op === "tasks") return JSON.stringify(await find({ collection: "tasks", limit: null }));
  throw new Error("unknown probe " + op);
}

export default function Main() {
  return <button onClick={() => probe("tasks", "null")}>probe</button>;
}
`;

/** The probe once CRUD has created people and todos. */
const PEOPLE_PROBE_SOURCE = `import { create, find, update } from "karst/db";

export async function probe(op: string, payload: string): Promise<string> {
  "use server";
  const data = JSON.parse(payload);
  if (op === "people") return JSON.stringify(await find({ collection: "people", limit: null }));
  if (op === "seed-person") return JSON.stringify(await create({ collection: "people", data }));
  if (op === "rename-person") return JSON.stringify(await update({ collection: "people", id: data.id, data: { name: data.name } }));
  if (op === "seed-todo") return JSON.stringify(await create({ collection: "todos", data }));
  throw new Error("unknown probe " + op);
}

export default function Main() {
  return <button onClick={() => probe("people", "null")}>probe</button>;
}
`;

/**
 * Server functions of the authored todo board; the write waits so the predicted row shows first.
 * The wait's `setTimeout` is an ES module global, absent on the interpreted server.
 */
const TODO_OPERATIONS_SOURCE = `"use esm";
import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export const listTodos = GET(async () => {
  "use server";
  return find({ collection: "todos", select: { id: true, title: true, ownerId: true }, limit: null, labels: true });
});

export async function addTodo(title: string, ownerId: string): Promise<{ id: string }> {
  "use server";
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return create({ collection: "todos", data: { title, ownerId }, select: { id: true } });
}
`;

/**
 * An authored page that creates todos optimistically and lists them in a catalog DataTable. A
 * labelled read's rows require `_labels` and `_label`, so the insert predicts them: no label entry,
 * so the predicted Owner shows the stored id.
 */
const TODO_BOARD_SOURCE = `import { createSignal, Loading } from "solid-js";
import { action, query, useAction } from "@solidjs/router";
import { DataTable } from "karst/catalog";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
import { addTodo, listTodos } from "./todo-operations";

const todos = withLiveRefresh(query(listTodos, "todos"));
export const add = withOptimism(action(addTodo, "add-todo"), { updates: [
  { query: todos, args: (_args) => [], predict: ([title, ownerId]) => [
    { op: "insert", row: { title, ownerId, _labels: {}, _label: title }, resultKey: (result) => result.id },
  ] },
] });

export function TodoBoard() {
  const rows = createOptimisticView(todos, () => [], { key: "id" });
  const runAdd = useAction(add);
  const [title, setTitle] = createSignal("");
  const [owner, setOwner] = createSignal("");
  return <section id="todo-board">
    <input id="todo-title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
    <input id="todo-owner" value={owner()} onInput={(event) => setOwner(event.currentTarget.value)} />
    <button id="todo-add" onClick={() => runAdd(title(), owner())}>Add</button>
    <Loading fallback={<p>Loading</p>}>
      <DataTable data={rows.rows().map((row) => ({ ...row.data, id: row.key }))} getRowId={(row) => row.id}
        columns={[{ key: "title", header: "Title" }, { key: "ownerId", header: "Owner" }]} />
    </Loading>
  </section>;
}
`;

/**
 * Records the text each canvas paints since its last full clear: the labels a chart draws, which the
 * DOM does not carry. Runs in the page before its scripts.
 */
function recordCanvasText() {
  const painted = new WeakMap<HTMLCanvasElement, string[]>();
  const positions = new WeakMap<HTMLCanvasElement, Map<string, { x: number; y: number }>>();
  (
    globalThis as unknown as {
      __paintedPosition: (
        canvas: HTMLCanvasElement,
        label: string,
      ) => { x: number; y: number } | undefined;
    }
  ).__paintedPosition = (canvas, label) => positions.get(canvas)?.get(label);
  (
    globalThis as unknown as { __painted: (canvas: HTMLCanvasElement) => readonly string[] }
  ).__painted = (canvas) => painted.get(canvas) ?? [];
  const proto = CanvasRenderingContext2D.prototype;
  const { clearRect, fillText } = proto;
  proto.clearRect = function (x, y, width, height) {
    if (x <= 0 && y <= 0 && width >= this.canvas.width && height >= this.canvas.height) {
      painted.set(this.canvas, []);
      positions.set(this.canvas, new Map());
    }
    clearRect.call(this, x, y, width, height);
  };
  proto.fillText = function (text, x, y, maxWidth) {
    painted.set(this.canvas, [...(painted.get(this.canvas) ?? []), text]);
    const transform = this.getTransform();
    const labels = positions.get(this.canvas) ?? new Map<string, { x: number; y: number }>();
    labels.set(text, {
      x: transform.a * x + transform.c * y + transform.e,
      y: transform.b * x + transform.d * y + transform.f,
    });
    positions.set(this.canvas, labels);
    if (maxWidth === undefined) fillText.call(this, text, x, y);
    else fillText.call(this, text, x, y, maxWidth);
  };
}

/**
 * Board template journeys, catalog instance edits and upgrades, and a blueprint over a hand-made
 * collection. The comments thread is proven below the browser (catalog comments.test.tsx,
 * library-template-owner.test.ts, client-runtime program-template-selection), and a catalog
 * instance's record, divergence and detach in catalog-instance.test.ts and
 * program-template-tools.test.ts. The journeys need no fresh state: they share one stack, schema, seeded
 * rows and board, and each fills its own slot (a fresh page per case). Fills are scripted. A case
 * that writes rows changes only rows no earlier case reads; the project pages cases (last: their
 * route fills rewrite the application) read task ownership back from the store.
 */
describe("catalog templates on the board", () => {
  let lane: Lane;
  let serving: Awaited<ReturnType<typeof waitForServed>>;
  let head: ProgramRevisionId;
  let probe: ReturnType<typeof probeOf>;
  let projects: Readonly<Record<"alpha" | "beta" | "gamma", ProjectRow>>;
  const template = (name: string, fills: Record<string, TemplateFillValue>): TemplateFillValue => ({
    kind: "child-template",
    table: lane.programs.libraryTemplates().templates.get(name)!.table,
    fills,
  });
  const templates = (
    items: readonly { name: string; fills: Record<string, TemplateFillValue> }[],
  ): TemplateFillValue => ({
    kind: "child-list",
    items: items.map(({ name, fills }) => ({
      table: lane.programs.libraryTemplates().templates.get(name)!.table,
      fills,
    })),
  });
  /** Fills `name` into `slot` over the current head, then opens a page once the board runs the new head. `fills` reads the started stack's tables. */
  const fillAndOpen = async (
    name: string,
    slot: Slot,
    fills: () => Record<string, TemplateFillValue>,
    init?: () => void,
  ) => {
    await ready();
    const result = filled(
      await lane.programs.fillTemplate({
        programId: BOARD,
        expectedHead: head,
        template: { library: name },
        placement: into(slot),
        fills: fills(),
      }),
    );
    expect(result).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    head = result.revision.revisionId;
    await eligibleAt(lane, BOARD, serving, head);
    const page = await openPage(lane.runtime.browserUrl, init);
    await page.until(
      "the board runs the fill",
      async () => (await page.status())?.runningRevision === head,
    );
    return page;
  };

  // Started by the first case to run: the lifecycle helpers poll with `expect.poll`, which runs only inside a test.
  let started: Promise<void> | undefined;
  const classifierQuestions: string[] = [];
  const ready = () =>
    (started ??= (async () => {
      sharedStack = true;
      const selected = await lifecycleFixture(
        {
          "src/app.tsx": APP,
          "src/schema.ts": BOARD_SCHEMA,
          "src/catalog-counter.tsx":
            'import { createSignal } from "solid-js"; import { hole } from "karst/templates";\nexport function CatalogCounter() { const [count, setCount] = createSignal(hole<number>("initial")); return <button id="catalog-upgrade" onClick={() => setCount(count() + 1)}>Version one: {count()}</button>; }\n',
        },
        {},
        [],
        { programs: true, builtCatalog: true },
      );
      lane = await startRuntime(
        selected,
        await classifierRuntime(
          selected,
          scriptedClassifier((question) => {
            if (question.type === "noul") return false;
            if (question.instructions === "What is the latest message doing?") return "edit";
            const wanted = question.instructions.startsWith(
              "Which existing collection, template instance or element",
            )
              ? /^ClassifierRecords /u
              : question.instructions.startsWith("Which slot of the template instance")
                ? /^rowActions\[0\]\/value /u
                : /The value the field is set to/u.test(question.instructions)
                  ? /archived/u
                  : undefined;
            return wanted === undefined
              ? undefined
              : Object.entries(question.criteria).find(([, criterion]) =>
                  wanted.test(criterion ?? ""),
                )?.[0];
          }, classifierQuestions),
        ),
      );
      serving = await waitForServed(lane, 0);
      const probeSaved = await saved(lane, PROBE, [
        { path: PROBE_MAIN, source: BOARD_PROBE_SOURCE },
      ]);
      head = (await saved(lane, BOARD, [{ path: BOARD_MAIN, source: BOARD_SOURCE }])).revision
        .revisionId;
      await eligibleAt(lane, PROBE, serving, probeSaved.revision.revisionId);
      probe = probeOf(lane);
      const seed = async (title: string, status: string, due: string) =>
        (await probe.call("seed-project", { title, status, due })) as ProjectRow;
      projects = {
        alpha: await seed("Alpha", "active", "2026-01-15T12:00:00Z"),
        beta: await seed("Beta", "archived", "2026-02-10T12:00:00Z"),
        gamma: await seed("Gamma", "active", "2026-03-05T12:00:00Z"),
      };
      // The RouteParam case reads each project's tasks back.
      await probe.call("seed-task", {
        label: "Draft plan",
        status: "doing",
        points: 2,
        due: "2026-01-20T12:00:00Z",
        projectId: projects.alpha.id,
      });
      await probe.call("seed-task", {
        label: "Ship release",
        status: "done",
        points: 8,
        due: "2099-03-01T12:00:00Z",
        projectId: projects.beta.id,
      });
    })());
  afterAll(async () => {
    sharedStack = false;
    await cleanupLifecycle();
  }, 120_000);

  // Seeded lazily, so each of these journeys can run alone; `wave8Where` keeps the board's other
  // tasks out. The cases share these rows; only the first label is edited.
  let wave8Seeded: Promise<TaskRow> | undefined;
  const wave8Rows = () =>
    (wave8Seeded ??= (async () => {
      await ready();
      const seed = async (label: string, status: string, estimate: number, projectId: string) =>
        (await probe.call("seed-task", {
          label,
          status,
          estimate,
          projectId,
          assignee: "initial-owner",
          due: "2099-06-01T12:00:00Z",
        })) as TaskRow;
      const first = await seed("Wave 8 alpha low", "todo", 2, projects.alpha.id);
      await seed("Wave 8 alpha high", "todo", 6, projects.alpha.id);
      await seed("Wave 8 beta todo", "todo", 10, projects.beta.id);
      await seed("Wave 8 beta doing", "doing", 20, projects.beta.id);
      return first;
    })());
  const wave8Where = () => literal({ assignee: { equals: "initial-owner" } });

  it("the sheet keeps its grouped toned list and focus after an inline save, closes, and after a reload reopens the edited task", async () => {
    const first = await wave8Rows();
    const page = await fillAndOpen("Selection", "SlotG", () => ({
      collection: literal("tasks"),
      open: literal("sheet"),
      title: literal("Task detail"),
      list: template("RecordList", {
        titleField: field("label"),
        detailField: field("status"),
        sortDescending: literal(false),
        presentation: literal("table"),
        where: wave8Where(),
        groupField: field("status"),
        tones: literal([
          { key: "status", value: "todo", tone: "warning" },
          { key: "status", value: "doing", tone: "success" },
        ]),
        rowActions: templates([
          { name: "OpenRecordAction", fills: { rowId: scope("rowId"), select: scope("select") } },
        ]),
      }),
      detail: template("RecordDetail", {
        id: scope("selectedId"),
        sections: templates([
          {
            name: "InlineEditField",
            fills: {
              field: field("label"),
              id: scope("id"),
              record: scope("record"),
            },
          },
        ]),
      }),
    }));
    await page.until("schema-ordered groups and matching badge tones render", async () =>
      page.page.evaluate(() => {
        const groups = [...document.querySelectorAll("#slot-g tr[data-group]")].map((row) =>
          row.textContent?.trim(),
        );
        const badges = [
          ...document.querySelectorAll("#slot-g tbody .bg-warning, #slot-g tbody .bg-success"),
        ];
        return (
          JSON.stringify(groups) === JSON.stringify(["todo (3)", "doing (1)"]) &&
          badges.length === 4 &&
          badges
            .filter((badge) => badge.textContent === "todo")
            .every((badge) => badge.className.includes("bg-warning")) &&
          badges
            .find((badge) => badge.textContent === "doing")
            ?.className.includes("bg-success") === true
        );
      }),
    );
    await (await page.recordButton("SlotG", first.label, "Open")).click();
    await page.until("sheet shows the selected task", async () =>
      page.page.evaluate(
        () =>
          document.querySelector('[role="dialog"]')?.textContent?.includes("Wave 8 alpha low") ===
          true,
      ),
    );
    await page.page.locator('[role="dialog"] button[aria-label="Edit Label"]').click();
    await page.page
      .locator('[role="dialog"] form')
      .getByLabel("Label", { exact: true })
      .fill("Wave 8 alpha edited");
    await page.page.locator('[role="dialog"] button:has-text("Save")').click();
    await page.until(
      "the save writes without a confirmation, the sheet stays open and focus stays inside it",
      async () => {
        const stored = ((await probe.call("tasks")) as TaskRow[]).find(
          (row) => row.id === first.id,
        )?.label;
        return (
          stored === "Wave 8 alpha edited" &&
          (await page.page.evaluate(() => {
            const sheet = document.querySelector('[role="dialog"]');
            return (
              sheet !== null &&
              sheet.contains(document.activeElement) &&
              document.querySelector('[role="alertdialog"]') === null
            );
          }))
        );
      },
    );
    await page.page.locator('[role="dialog"] button:has-text("Close")').click();
    await page.until(
      "sheet close clears the selection",
      async () => (await page.page.locator('[role="dialog"]').count()) === 0,
    );
    // A program gets no live refresh: its list and detail show the edit after their poll, or a reload.
    await page.page.reload();
    await page.until(
      "the reloaded list shows the edited label",
      async () =>
        (await page.records("SlotG"))?.some((record) => record.includes("Wave 8 alpha edited")) ===
        true,
    );
    await (await page.recordButton("SlotG", "Wave 8 alpha edited", "Open")).click();
    await page.until("selecting that same row reopens its current detail", async () =>
      page.page.evaluate(
        () =>
          document
            .querySelector('[role="dialog"]')
            ?.textContent?.includes("Wave 8 alpha edited") === true,
      ),
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  // Wave 5 (the kanban and the calendar), scripted rather than agent-authored: each case fills its
  // template through the program service as an agent's fill lands. `wave5Where` keeps other tasks out.
  let wave5Seeded: Promise<readonly [TaskRow, TaskRow]> | undefined;
  /** This month in the viewer's zone, where the calendar opens; the board runs on this machine. */
  const wave5Month = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  })();
  const wave5Rows = () =>
    (wave5Seeded ??= (async () => {
      await ready();
      // A date field holds days: UTC midnight, as a date input stores it.
      const seed = async (label: string, status: string, day: string) =>
        (await probe.call("seed-task", {
          label,
          status,
          projectId: projects.alpha.id,
          assignee: "wave5-owner",
          due: `${wave5Month}-${day}T00:00:00Z`,
        })) as TaskRow;
      return [
        await seed("Wave 5 brief", "todo", "10"),
        await seed("Wave 5 launch", "doing", "20"),
      ] as const;
    })());
  const wave5Where = () => literal({ assignee: { equals: "wave5-owner" } });

  it("a RecordKanban mouse drag sets one task's status, holds the card while it saves, and keeps it after a reload", async () => {
    const [brief] = await wave5Rows();
    // The update's answer waits behind a gate, so the test sees the card while it saves.
    const page = await fillAndOpen(
      "RecordKanban",
      "SlotJ",
      () => ({
        collection: literal("tasks"),
        statusField: field("status"),
        titleField: field("label"),
        cardFields: literal([{ key: "assignee", header: "Assignee" }]),
        where: wave5Where(),
      }),
      holdableProgramCalls,
    );
    const calls = (verb: "hold" | "release") =>
      page.page.evaluate(
        (name) =>
          (globalThis as unknown as { __calls: Record<"hold" | "release", () => void> }).__calls[
            name
          ](),
        verb,
      );
    const columns = () =>
      page.page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>("#slot-j [data-column]")].map((column) => [
            column.dataset.column,
            [...column.querySelectorAll<HTMLElement>("[data-card] [data-card-handle]")].map(
              (handle) => handle.textContent,
            ),
          ]),
        ),
      );
    await page.until(
      "the board shows a column per status in schema order",
      async () =>
        JSON.stringify(await columns()) ===
        JSON.stringify({ todo: ["Wave 5 brief"], doing: ["Wave 5 launch"], done: [] }),
    );
    // The Accessibility plugin marks each handle a frame after mount.
    await page.until("the card's handle is a draggable", async () =>
      page.page.evaluate(
        (id) =>
          document
            .querySelector(`#slot-j [data-card="${id}"] [data-card-handle]`)
            ?.getAttribute("aria-roledescription") === "draggable",
        brief.id,
      ),
    );
    const points = await page.page.evaluate((id) => {
      const handle = document
        .querySelector(`#slot-j [data-card="${id}"] [data-card-handle]`)!
        .getBoundingClientRect();
      const done = document.querySelector('#slot-j [data-column="done"]')!.getBoundingClientRect();
      return {
        from: { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 },
        to: { x: done.left + done.width / 2, y: done.top + done.height / 2 },
      };
    }, brief.id);
    await calls("hold");
    await page.page.mouse.move(points.from.x, points.from.y);
    await page.page.mouse.down();
    await page.page.mouse.move(points.to.x, points.to.y, { steps: 12 });
    // The sensor needs a frame over the column before the drop, as the composite test waits.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await page.page.mouse.up();
    await page.until("the update stored done on that task only", async () => {
      const stored = (await probe.call("tasks")) as (TaskRow & { readonly status: string })[];
      return (
        stored.find((row) => row.id === brief.id)?.status === "done" &&
        stored.find((row) => row.label === "Wave 5 launch")?.status === "doing"
      );
    });
    await page.until("the update's answer is held", async () =>
      page.page.evaluate(
        () => (globalThis as unknown as { __calls: { count: number } }).__calls.count > 0,
      ),
    );
    // Pending: the card holds done (once the drop animation's placeholder is gone).
    await page.until(
      "the card sits in done while the update is pending",
      async () =>
        JSON.stringify(await columns()) ===
        JSON.stringify({ todo: [], doing: ["Wave 5 launch"], done: ["Wave 5 brief"] }),
    );
    await calls("release");
    await page.until(
      "the card stays in done once the update and the reload land",
      async () =>
        JSON.stringify(await columns()) ===
        JSON.stringify({ todo: [], doing: ["Wave 5 launch"], done: ["Wave 5 brief"] }),
    );
    await page.page.reload();
    await page.until(
      "after a reload the card is still in done",
      async () =>
        JSON.stringify(await columns()) ===
        JSON.stringify({ todo: [], doing: ["Wave 5 launch"], done: ["Wave 5 brief"] }),
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("a RecordCalendar in a Selection places tasks on their days and selects one into the detail", async () => {
    const [, launch] = await wave5Rows();
    const page = await fillAndOpen("Selection", "SlotL", () => ({
      collection: literal("tasks"),
      open: literal("beside"),
      list: template("RecordCalendar", {
        dateField: field("due"),
        titleField: field("label"),
        where: wave5Where(),
        select: scope("select"),
        selectedId: scope("selectedId"),
      }),
      detail: template("RecordDetail", { id: scope("selectedId") }),
    }));
    const onDay = (day: string) =>
      page.page.evaluate(
        (selector) =>
          [...document.querySelectorAll<HTMLElement>(selector)].map((event) => event.textContent),
        `#slot-l [data-day="${wave5Month}-${day}"] [data-event]`,
      );
    await page.until(
      "each task sits on its own day",
      async () =>
        JSON.stringify([await onDay("10"), await onDay("20")]) ===
        JSON.stringify([["Wave 5 brief"], ["Wave 5 launch"]]),
    );
    // A date-only event names its day, without a time.
    expect(
      await page.page.evaluate(
        (selector) => document.querySelector(selector)?.getAttribute("aria-label"),
        `#slot-l [data-event="${launch.id}"]`,
      ),
    ).toBe("Wave 5 launch");
    await page.page.locator(`#slot-l [data-event="${launch.id}"]`).click();
    await page.until("the detail beside the calendar shows the selected task", async () =>
      page.page.evaluate(
        (id) =>
          document.querySelector(`#slot-l [data-event="${id}"]`)?.getAttribute("aria-current") ===
            "true" &&
          [...document.querySelectorAll("#slot-l .bg-card")].some(
            (panel) =>
              !panel.closest("[data-slot=event-calendar]") &&
              panel.textContent?.includes("Wave 5 launch") === true,
          ),
        launch.id,
      ),
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("a RecordCalendar opens on this week, steps a week and switches to the month, each read for its own days", async () => {
    await wave5Rows();
    // Days in the viewer's zone (the board runs on this machine), stored as UTC midnight.
    const isoDay = (at: Date) =>
      `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    const now = new Date();
    const today = isoDay(now);
    const nextWeek = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
    for (const [label, day] of [
      ["Class this week", today],
      ["Class next week", nextWeek],
    ])
      await probe.call("seed-task", {
        label,
        status: "todo",
        projectId: projects.alpha.id,
        assignee: "calendar-week-owner",
        due: `${day}T00:00:00Z`,
      });
    const page = await fillAndOpen("RecordCalendar", "SlotO", () => ({
      collection: literal("tasks"),
      dateField: field("due"),
      titleField: field("label"),
      where: literal({ assignee: { equals: "calendar-week-owner" } }),
      defaultView: literal("week"),
    }));
    const shown = () =>
      page.page.evaluate(() => ({
        heading: document.querySelector("#slot-o h2[aria-live]")?.textContent,
        days: document.querySelectorAll("#slot-o li[data-day]").length,
        events: Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>("#slot-o [data-event]")].map((event) => [
            event.textContent,
            event.closest<HTMLElement>("[data-day]")?.dataset.day,
          ]),
        ),
      }));
    const press = (name: string) =>
      page.page.locator(`#slot-o [data-slot="event-calendar"] button`, { hasText: name }).first();
    await page.until("the calendar opens on this week with this week's class", async () => {
      const now = await shown();
      return (
        now.heading?.startsWith("Week of") === true &&
        now.days === 7 &&
        JSON.stringify(now.events) === JSON.stringify({ "Class this week": today })
      );
    });
    await page.page.locator('#slot-o button[aria-label="Next week"]').click();
    await page.until("the next week reads its own class", async () => {
      const now = await shown();
      return JSON.stringify(now.events) === JSON.stringify({ "Class next week": nextWeek });
    });
    await press("Today").click();
    await press("Month").click();
    await page.until("the month shows this month's grid with this week's class", async () => {
      const now = await shown();
      return (
        now.heading?.startsWith("Week of") === false &&
        now.days >= 28 &&
        now.events["Class this week"] === today &&
        (nextWeek.slice(0, 7) !== today.slice(0, 7) || now.events["Class next week"] === nextWeek)
      );
    });
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("the project filter changes the average chart while a fixed-where max card stays unchanged", async () => {
    await wave8Rows();
    const card = filled(
      await lane.programs.fillTemplate({
        programId: BOARD,
        expectedHead: head,
        template: { library: "AggregateCard" },
        placement: into("SlotI"),
        fills: {
          collection: literal("tasks"),
          valueField: field("estimate"),
          aggregate: literal("max"),
          where: wave8Where(),
          label: literal("Fixed maximum"),
        },
      }),
    );
    expect(card).toMatchObject({ covered: true, fastPath: true, uncovered: [] });
    head = card.revision.revisionId;
    const page = await fillAndOpen(
      "FieldFilter",
      "SlotH",
      () => ({
        collection: literal("tasks"),
        fields: literal([]),
        relationship: literal(true),
        relationshipField: field("projectId"),
        content: template("DataSource", {
          where: wave8Where(),
          filters: scope("filters"),
          views: templates([
            {
              name: "RowsChart",
              fills: {
                rows: scope("rows"),
                groupField: field("status"),
                valueField: field("estimate"),
                aggregate: literal("average"),
                kind: literal("bar"),
                label: literal("Average estimate"),
              },
            },
          ]),
        }),
      }),
      recordCanvasText,
    );
    const chart = () =>
      page.page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("#slot-h canvas");
        const text =
          canvas === null
            ? []
            : (
                globalThis as unknown as {
                  __painted: (canvas: HTMLCanvasElement) => readonly string[];
                }
              ).__painted(canvas);
        return {
          labels: text.filter((label) => ["todo", "doing", "done"].includes(label)),
          painted:
            canvas !== null &&
            canvas.width > 0 &&
            (canvas
              .getContext("2d")
              ?.getImageData(0, 0, canvas.width, canvas.height)
              .data.some((value) => value !== 0) ??
              false),
        };
      });
    const maximum = () =>
      page.page.evaluate(() => {
        const label = [...document.querySelectorAll("#slot-i [aria-labelledby]")]
          .map((root) => document.getElementById(root.getAttribute("aria-labelledby")!))
          .find((node) => node?.textContent === "Fixed maximum");
        return label?.nextElementSibling?.textContent ?? null;
      });
    const plottedValue = async (group: string, expected: number) => {
      // Hover the bar at the category label's painted x coordinate. The canvas transform
      // gives backing pixels; Playwright uses CSS pixels. A point just above the label is
      // inside these positive bars, including todo's initial 6 on the chart's 20 scale.
      const position = await page.page.evaluate((label) => {
        const canvas = document.querySelector<HTMLCanvasElement>("#slot-h canvas")!;
        const point = (
          globalThis as unknown as {
            __paintedPosition: (
              canvas: HTMLCanvasElement,
              label: string,
            ) => { x: number; y: number } | undefined;
          }
        ).__paintedPosition(canvas, label);
        if (point === undefined) throw new Error(`Chart did not paint ${label}`);
        const bounds = canvas.getBoundingClientRect();
        return {
          x: (point.x * bounds.width) / canvas.width,
          y: (point.y * bounds.height) / canvas.height - 40,
        };
      }, group);
      await page.page.locator("#slot-h canvas").hover({ position });
      await page.until(`${group}'s plotted average is ${expected}`, async () =>
        page.page.evaluate(
          ([label, value]) => {
            const tooltip = document.getElementById("chartjs-tooltip");
            return (
              tooltip !== null &&
              tooltip.style.opacity === "1" &&
              // The tooltip (Stage 2b): the label, then a row of mark, series name and value.
              tooltip.querySelector("strong")?.textContent === label &&
              tooltip.querySelector(".grid")?.textContent?.trim() === `Average estimate${value}`
            );
          },
          [group, expected] as const,
        ),
      );
    };
    await page.until("all projects show two aggregate groups and the fixed maximum", async () => {
      const shown = await chart();
      return (
        JSON.stringify(shown.labels) === JSON.stringify(["todo", "doing"]) &&
        shown.painted &&
        (await maximum()) === "20"
      );
    });
    await plottedValue("todo", 6);
    await plottedValue("doing", 20);
    // The relationship filter is a chip whose popover holds the options.
    await page.page.locator('#slot-h [data-filter-field="projectId"]').click();
    const alpha = page.page.locator('[data-filter-panel="projectId"] button:has-text("Alpha")');
    await alpha.click();
    // The filter popover is modal: Escape closes it, keeping the pick, before pointing at the chart.
    await alpha.press("Escape");
    await page.until(
      "Alpha's group replaces the full chart while fixed maximum remains twenty",
      async () => {
        const shown = await chart();
        return (
          JSON.stringify(shown.labels) === JSON.stringify(["todo"]) &&
          shown.painted &&
          (await maximum()) === "20"
        );
      },
    );
    await plottedValue("todo", 4);
    expect(await maximum()).toBe("20");
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("an embedded bar chart paints two datasets and their labels", async () => {
    const page = await fillAndOpen(
      "DataChart",
      "SlotK",
      () => ({
        kind: literal("bar"),
        title: literal("Embedded comparison"),
        data: literal({
          labels: ["April", "May"],
          datasets: [
            { label: "Plan", data: [3, 5] },
            { label: "Actual", data: [2, 4] },
          ],
        }),
      }),
      recordCanvasText,
    );
    await page.until("the embedded chart paints both dataset legends and labels", async () =>
      page.page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("#slot-k canvas");
        const painted =
          canvas === null
            ? []
            : (
                globalThis as unknown as {
                  __painted: (canvas: HTMLCanvasElement) => readonly string[];
                }
              ).__painted(canvas);
        return (
          document.querySelector("#slot-k h2")?.textContent === "Embedded comparison" &&
          ["April", "May", "Plan", "Actual"].every((label) => painted.includes(label)) &&
          canvas !== null &&
          canvas.width > 0 &&
          (canvas
            .getContext("2d")
            ?.getImageData(0, 0, canvas.width, canvas.height)
            .data.some((value) => value !== 0) ??
            false)
        );
      }),
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("a catalog instance keeps table selection while adding a column", async () => {
    await ready();
    const { call, write } = projectTools(lane, "catalog-instances-b");
    const target = { kind: "program", programId: BOARD };
    const created = await write(
      {
        kind: "instance.create",
        name: "UpdatableRecords",
        template: { library: "RecordList" },
        fills: {
          collection: literal("projects"),
          titleField: field("title"),
          detailField: field("status"),
          presentation: literal("table"),
          sortDescending: literal(false),
          bulkAction: {
            kind: "child-template",
            key: "c:bulk",
            template: { library: "BulkRemoveAction" },
            fills: { selectedIds: scope("selectedIds") },
          },
        },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: BOARD_MAIN, name: "SlotM" },
          placement: { kind: "last" },
        },
      },
      { target },
    );
    expect(created.status, JSON.stringify(created)).toBe("saved");
    head = created.savedBasis.head;
    await eligibleAt(lane, BOARD, serving, head);
    const listed = await call("template_instance_list", { target });
    const id = listed.instances.find((row: { name: string }) => row.name === "UpdatableRecords").id;
    const page = await openPage(lane.runtime.browserUrl);
    await page.until(
      "the updateable list renders selectable rows",
      async () =>
        (await page.page.locator('#slot-m input[aria-label^="Select row"]').count()) === 3,
    );
    await page.page.locator('#slot-m tbody [id$="-control"]').first().click();
    await page.until(
      "Alpha is selected",
      async () =>
        (await page.page.locator('#slot-m tr[data-state="selected"]').textContent())?.includes(
          "Alpha",
        ) === true,
    );
    await page.page.locator("#slot-m thead button").first().click();
    await page.until(
      "the selected table is sorted descending",
      async () =>
        (await page.page.locator('#slot-m th[aria-sort="descending"]').textContent())?.includes(
          "title",
        ) === true,
    );
    const updated = await write(
      {
        kind: "instance.update",
        id,
        changes: {
          fills: {
            columns: literal([
              { key: "title", header: "Project" },
              { key: "status", header: "Status" },
              { key: "due", header: "Due date" },
            ]),
          },
        },
      },
      { target },
    );
    expect(updated.status, JSON.stringify(updated)).toBe("saved");
    head = updated.savedBasis.head;
    await page.until(
      "the added column renders and Alpha remains selected",
      async () =>
        (await page.status())?.runningRevision === head &&
        (await page.page.locator("#slot-m thead").textContent())?.includes("Due date") === true &&
        (await page.page.locator('#slot-m th[aria-sort="descending"]').textContent())?.includes(
          "Project",
        ) === true &&
        (await page.page.locator('#slot-m tr[data-state="selected"]').textContent())?.includes(
          "Alpha",
        ) === true,
    );
    expect(await call("template_instance_read", { target, id })).toMatchObject({
      instance: { record: { id }, status: { integrity: "clean" } },
    });
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("a catalog instance upgrades a changed project template and resets its client state once", async () => {
    await ready();
    const { call, write } = projectTools(lane, "catalog-instances-c");
    const target = { kind: "program", programId: BOARD };
    const created = await write(
      {
        kind: "instance.create",
        name: "VersionedCounter",
        template: { project: { path: "src/catalog-counter.tsx", export: "CatalogCounter" } },
        fills: { initial: literal(0) },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: BOARD_MAIN, name: "SlotN" },
          placement: { kind: "last" },
        },
      },
      { target },
    );
    expect(created.status, JSON.stringify(created)).toBe("saved");
    head = created.savedBasis.head;
    await eligibleAt(lane, BOARD, serving, head);
    const listed = await call("template_instance_list", { target });
    const id = listed.instances.find((row: { name: string }) => row.name === "VersionedCounter").id;
    const page = await openPage(lane.runtime.browserUrl);
    await page.until(
      "the first version renders",
      async () => (await page.page.locator("#catalog-upgrade").textContent()) === "Version one: 0",
    );
    await page.page.locator("#catalog-upgrade").click();
    await page.until(
      "the first version has live state",
      async () => (await page.page.locator("#catalog-upgrade").textContent()) === "Version one: 1",
    );
    const templateLine =
      'export function CatalogCounter() { const [count, setCount] = createSignal(hole<number>("initial")); return <button id="catalog-upgrade" onClick={() => setCount(count() + 1)}>Version one: {count()}</button>; }';
    const edited = await call("apply_patch", {
      target: { kind: "project" },
      patch: `*** Begin Patch\n*** Update File: src/catalog-counter.tsx\n@@\n-${templateLine}\n+${templateLine.replace("Version one:", "Version two:")}\n*** End Patch\n`,
    });
    expect(edited.status, JSON.stringify(edited)).toBe("saved");
    serving = await waitForServed(lane, edited.savedBasis.snapshot.head.seq);
    await eligibleAt(lane, BOARD, serving, head);
    expect(await call("template_instance_read", { target, id })).toMatchObject({
      instance: { status: { upgrade: "available" } },
    });
    const normal = await write({ kind: "instance.update", id, changes: {} }, { target });
    expect(normal).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_VERSION_UNAVAILABLE" }],
    });
    const upgraded = await write(
      {
        kind: "instance.update",
        id,
        changes: { repair: { kind: "upgrade", versions: "current" } },
      },
      { target },
    );
    expect(upgraded.status, JSON.stringify(upgraded)).toBe("saved");
    head = upgraded.savedBasis.head;
    await page.until(
      "the upgrade renders new code with fresh state",
      async () =>
        (await page.status())?.runningRevision === head &&
        (await page.page.locator("#catalog-upgrade").textContent()) === "Version two: 0",
    );
    expect((await page.status())?.resetSignals?.length).toBeGreaterThan(0);
    expect(await call("template_instance_read", { target, id })).toMatchObject({
      instance: { status: { integrity: "clean", item: "resolved", upgrade: "none" } },
    });
    await page.page.locator("#catalog-upgrade").click();
    await page.until(
      "the upgraded instance runs after its one reset",
      async () => (await page.page.locator("#catalog-upgrade").textContent()) === "Version two: 1",
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  it("a catalog instance edits a keyed row-action slot through the scripted classifier conversation and renders its new item", async () => {
    await ready();
    const { call, write } = projectTools(lane, "catalog-instances-classifier");
    const target = { kind: "project" };
    const created = await write(
      {
        kind: "instance.create",
        name: "ClassifierRecords",
        template: { library: "RecordList" },
        fills: {
          collection: literal("projects"),
          titleField: field("title"),
          detailField: field("status"),
          presentation: literal("table"),
          sortDescending: literal(false),
          rowActions: {
            kind: "child-list",
            items: [
              {
                key: "c:status",
                template: { library: "SetFieldAction" },
                fills: {
                  rowId: scope("rowId"),
                  field: field("status"),
                  value: literal("active"),
                },
              },
            ],
          },
        },
        placement: {
          kind: "jsx",
          // Home is the `/` page of App's Router table.
          parent: { kind: "component", path: "src/app.tsx", name: "Home" },
          placement: { kind: "last" },
        },
      },
      { target },
    );
    expect(created.status, JSON.stringify(created)).toBe("saved");
    serving = await waitForServed(lane, created.savedBasis.snapshot.head.seq);
    const listed = await call("template_instance_list", { target });
    const id = listed.instances.find(
      (row: { name: string }) => row.name === "ClassifierRecords",
    ).id;
    const before = await call("template_instance_read", { target, id });
    const page = await openPage(lane.runtime.browserUrl);
    const list = "main > section:not(#mount-board)";
    /** The items of the first row's "⋯" menu. */
    const rowItems = async () => {
      await page.page.locator(`${list} tbody [data-slot=action-menu] > button`).first().click();
      const items = page.page.locator("[role=menuitem]");
      await page.until("the row menu opens", async () => (await items.count()) > 0);
      const texts = (await items.allTextContents()).map((text) => text.trim());
      await page.page.keyboard.press("Escape");
      return texts;
    };
    await page.until(
      "the classifier list shows its rows",
      async () => (await page.page.locator(`${list} tbody tr`).count()) === 3,
    );
    expect(await rowItems()).toEqual(['Set status to "active"']);
    const helm = await assistantOf(lane);
    await helm.command({ type: "start" });
    const revision = lane.session.acceptedSnapshot().head.seq;
    const done = await helm.classifierTurn({
      type: "prompt",
      message: "Make the row action in ClassifierRecords archive the project.",
    });
    expect(done, JSON.stringify(done)).toMatchObject({ outcome: { next: "done" } });
    expect(lane.session.acceptedSnapshot().head.seq).toBe(revision + 1);
    serving = await waitForServed(lane, revision + 1);
    const after = await call("template_instance_read", { target, id });
    expect(after.instance).toMatchObject({
      record: {
        id,
        fills: {
          rowActions: { items: [{ key: "c:status", fills: { value: literal("archived") } }] },
        },
      },
      status: { integrity: "clean" },
    });
    expect(after.instance.root).toEqual(before.instance.root);
    expect(classifierQuestions).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Which slot of the template instance/u)]),
    );
    await page.until(
      "the classifier's slot update renders the new item",
      async () => JSON.stringify(await rowItems()) === JSON.stringify(['Set status to "archived"']),
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  // Last: its route fills make the application a router, which the board's landing survives.
  it("opens /projects/:id/tasks by URL: RouteParam's RecordDetail shows that project and only its tasks", async () => {
    await ready();
    const { fill } = projectTools(lane, "w7-project-pages");
    await fill(
      "RecordPage",
      {
        collection: literal("projects"),
        detail: {
          kind: "child-template",
          template: { library: "RecordDetail" },
          fills: {
            id: scope("id"),
          },
        },
      },
      { kind: "route", path: "src/ProjectRecord.tsx" },
    );
    await fill(
      "RouteParam",
      {
        name: literal("id"),
        content: {
          kind: "child-list",
          items: [
            {
              template: { library: "RecordDetail" },
              fills: {
                collection: literal("projects"),
                id: scope("id"),
                sections: {
                  kind: "child-list",
                  items: [
                    {
                      template: { library: "RelatedRecordList" },
                      fills: {
                        relatedCollection: literal("tasks"),
                        parentField: field("projectId"),
                        id: scope("id"),
                        columns: literal([{ key: "label", header: "Task" }]),
                      },
                    },
                  ],
                },
              },
            },
          ],
        },
      },
      { kind: "route", path: "src/ProjectTasks.tsx", routePath: "/projects/:id/tasks" },
    );
    /** The detail's values that are project titles, and the related table's task labels, sorted. */
    const shown = (page: Page) =>
      page.page.evaluate(() => ({
        titles: [...document.querySelectorAll("dd")]
          .map((node) => node.textContent ?? "")
          .filter((text) => ["Alpha", "Beta", "Gamma"].includes(text)),
        tasks: [...document.querySelectorAll("tbody tr")]
          .map((row) => row.textContent?.trim() ?? "")
          .sort(),
      }));
    const owned = async (project: ProjectRow) =>
      ((await probe.call("tasks")) as TaskRow[])
        .filter((row) => row.projectId === project.id)
        .map((row) => row.label)
        .sort();
    const alpha = { titles: ["Alpha"], tasks: await owned(projects.alpha) };
    const page = await openPage(
      new URL(`/projects/${projects.alpha.id}/tasks`, lane.runtime.browserUrl).href,
    );
    await page.until(
      "the URL's project and its tasks render",
      async () => JSON.stringify(await shown(page)) === JSON.stringify(alpha),
    );
    const beta = { titles: ["Beta"], tasks: await owned(projects.beta) };
    expect(beta.tasks.length).toBeGreaterThan(0);
    await page.page.goto(
      new URL(`/projects/${projects.beta.id}/tasks`, lane.runtime.browserUrl).href,
    );
    await page.until(
      "a second project shows its own tasks",
      async () => JSON.stringify(await shown(page)) === JSON.stringify(beta),
    );
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 300_000);

  /**
   * `CRUD` over a hand-made, titled `people` collection
   * borrows it: one save, the collection's module untouched, and its list page creates a record.
   * `todos` (another CRUD) relate to `people`; Owner
   * shows the person's title, linked to its record page, in the list and on an authored optimistic
   * page, and sorts by title. CRUD's own collection, readable columns and record links run
   * in the CRUD recipe journey; `withRemove` and `withRecordPage` are proven at expansion
   * (catalog-blueprint.test.ts) and in the client (client-runtime program-template-record-links);
   * relationship labels in record pages and cards in program-template-record-links, and link
   * pickers in the field edits journey above and program-template-selection.
   * Last: its route fills rewrite the application. Its collections are new, so no earlier case reads them.
   */
  it("a blueprint borrows a titled hand-made collection with CRUD and labels relationships to it", async () => {
    await ready();
    const { call, write, fill } = projectTools(lane, "blueprints-b-project");
    const accepted = async () => {
      const loaded = await lane.history.loadAcceptedRevision(
        lane.session.acceptedSnapshot().accepted,
      );
      if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
      return new Map(
        loaded.material.source.files.map((file) => [
          file.path,
          new TextDecoder().decode(file.bytes),
        ]),
      );
    };
    const settled = async (result: {
      status: string;
      savedBasis?: { snapshot: { head: { seq: number } } };
    }) => {
      expect(result.status, JSON.stringify(result)).toBe("saved");
      await waitForServed(lane, result.savedBasis!.snapshot.head.seq);
    };
    const fields = { name: { type: "text", required: true }, email: { type: "text" } };
    // The blueprint's fields parameter is the same fields as an ordered list.
    const fieldList = Object.entries(fields).map(([name, declaration]) => ({
      name,
      ...declaration,
    }));

    // (1) A collection by hand: the Collection template in a module of its own, titled by name.
    await fill(
      "Collection",
      { name: literal("people"), fields: literal(fields), title: literal("name") },
      { kind: "new-module", path: "src/People.ts" },
    );
    let files = await accepted();
    expect(files.get("src/People.ts")).toContain('collection("people", {');
    expect(files.get("src/People.ts")).toContain('title: "name"');
    const peopleModule = files.get("src/People.ts")!;

    // (2) CRUD over it at other route paths: the collection part is borrowed.
    const beforeBorrow = lane.session.acceptedSnapshot().head.seq;
    const borrowed = await write({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "people", fields: fieldList, titleField: "name" },
      placements: {
        main: { kind: "route", path: "src/PeopleDirectory.tsx", routePath: "/directory" },
        record: {
          kind: "route",
          path: "src/PeopleDirectoryRecord.tsx",
          routePath: "/directory/:id",
        },
      },
    });
    await settled(borrowed);

    // (3) Borrowing: one save, no collection created, the people module unchanged, the list renders.
    expect(lane.session.acceptedSnapshot().head.seq).toBe(beforeBorrow + 1);
    const borrowedParts = borrowed.entries[0].assembly.parts as Record<string, unknown>;
    expect(borrowedParts.collection).toEqual({ state: "borrowed", collection: "people" });
    expect(Object.keys(borrowedParts).sort()).toEqual(["collection", "main", "record"]);
    files = await accepted();
    expect(files.get("src/People.ts")).toBe(peopleModule);
    expect(files.get("src/app.tsx")).toContain('path: "/directory"');
    expect(files.get("src/app.tsx")).toContain('path: "/directory/:id"');
    const borrowedRecord = await call("assembly_read", {
      id: (borrowed.entries[0].assembly as { id: string }).id,
    });
    // The module names its record by digest; the record holds the borrowed part.
    expect(files.get(borrowedRecord.assembly.path)).toMatch(
      new RegExp(`^/\\*\\* @assembly ${borrowedRecord.assembly.id} r:[0-9a-f]{32} \\*/`, "mu"),
    );
    expect(borrowedRecord.assembly.parts.collection).toMatchObject({ state: "borrowed" });
    const page = await openPage(new URL("/directory", lane.runtime.browserUrl).href);
    const open = async (path: string) => {
      await page.page.goto(new URL(path, lane.runtime.browserUrl).href);
    };
    /**
     * Leaves the application before a save that changes its client: the open document would reload
     * itself onto the new release, and a navigation racing that reload can fail its bootstrap
     * (KST_RELOAD_TARGET_UNAVAILABLE `terminal`) or abort an operation in flight (KST_SERVER_TRANSPORT_UNAVAILABLE).
     */
    const park = async () => {
      await page.page.goto("about:blank");
    };
    /** The records listed: the table's rows without its empty placeholder. */
    const rows = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("main tbody tr")]
          .map((row) => row.textContent?.trim() ?? "")
          .filter((text) => text !== "No results." && !text.startsWith("No records yet.")),
      );
    /** A row's actions: the items of its "⋯" menu. */
    const rowMenuItems = async () => {
      await page.page.locator("main tbody [data-slot=action-menu] > button").first().click();
      const items = await page.page.locator("[role=menuitem]").allTextContents();
      await page.page.keyboard.press("Escape");
      return items.map((text) => text.trim());
    };
    await page.until(
      "the borrowed collection's list page renders empty",
      async () => (await rows()).length === 0,
    );
    // The page's create dialog writes at once.
    const form = await openCreate(page, "the people create dialog");
    for (const [label, value] of Object.entries({
      Name: "Grace Hopper",
      Email: "grace@example.test",
    }))
      await form.getByLabel(label, { exact: true }).fill(value);
    await form.locator('button[type="submit"]').click();
    await page.until(
      "the list over the borrowed collection shows the created person",
      async () =>
        JSON.stringify((await rows()).map((row) => row.includes("Grace Hopper"))) === "[true]",
    );
    expect(await rowMenuItems()).toEqual(["Edit", "Delete"]);
    expect(page.errors).toEqual([]);

    // ---- relationship labels ----
    // (4) CRUD creates todos with an optional owner relationship to the titled people
    // collection. People's record page is the borrowed CRUD's /directory/:id: owner links
    // come from that route's info.record, not from the collection's name.
    expect(files.get("src/app.tsx")).toMatch(
      /\{ path: "\/directory\/:id", component: \w+, info: \{ record: "people" \} \}/u,
    );
    await park();
    await settled(
      await write({
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "todos",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "owner", type: "relationship", collection: "people" },
          ],
          titleField: "title",
        },
      }),
    );
    files = await accepted();

    // (5) A probe over people and todos. A second person is named so that ordering people by name
    // is the reverse of ordering them by id.
    const probeRevision = await saved(
      lane,
      PROBE,
      [{ path: PROBE_MAIN, source: PEOPLE_PROBE_SOURCE }],
      (await lane.programs.open(PROBE))!.head.revisionId,
    );
    await eligibleAt(
      lane,
      PROBE,
      await waitForServed(lane, lane.session.acceptedSnapshot().head.seq),
      probeRevision.revision.revisionId,
    );
    const peopleProbe = probeOf(lane);
    const listPeople = async () =>
      (await peopleProbe.call("people")) as { id: string; name: string }[];
    const grace = (await listPeople()).find((person) => person.name === "Grace Hopper")!;
    expect(grace).toBeDefined();
    const second = (await peopleProbe.call("seed-person", { name: "Second person" })) as {
      id: string;
    };
    const secondName = second.id < grace.id ? "Zoe Zimmer" : "Alan Turing";
    await peopleProbe.call("rename-person", { id: second.id, name: secondName });
    const [earlier, later] =
      secondName === "Alan Turing" ? [second.id, grace.id] : [grace.id, second.id];
    expect(later < earlier, "the person first by name is last by id").toBe(true);
    // Titles in the reverse order of their owners' names: sorting by owner reverses the list.
    const titleOf = (ownerId: string) => (ownerId === earlier ? "Zeta todo" : "Alpha todo");
    await peopleProbe.call("seed-todo", { title: titleOf(second.id), ownerId: second.id });

    // (6) An authored page creates a todo optimistically. Its read passes labels: true; the
    // predicted row has no label entry, so Owner shows the stored id until the committed read replaces it.
    const app = files.get("src/app.tsx")!;
    const directoryRoute = app.match(
      /\{ path: "\/directory", component: \w+(?:, info: \{ list: "people" \})? \}/u,
    )?.[0];
    expect(directoryRoute, app).toBeDefined();
    const routesLine = app.split("\n").find((line) => line.includes(directoryRoute!))!;
    const importLine = app.split("\n").find((line) => line.startsWith("import "))!;
    await park();
    const board = await call("apply_patch", {
      target: { kind: "project" },
      patch: [
        "*** Begin Patch",
        "*** Add File: src/todo-operations.ts",
        ...TODO_OPERATIONS_SOURCE.trimEnd()
          .split("\n")
          .map((line) => `+${line}`),
        "*** Add File: src/TodoBoard.tsx",
        ...TODO_BOARD_SOURCE.trimEnd()
          .split("\n")
          .map((line) => `+${line}`),
        "*** Update File: src/app.tsx",
        "@@",
        `-${importLine}`,
        `+${importLine}`,
        '+import { TodoBoard } from "./TodoBoard";',
        "@@",
        `-${routesLine}`,
        `+${routesLine.replace(directoryRoute!, `{ path: "/todo-board", component: TodoBoard }, ${directoryRoute!}`)}`,
        "*** End Patch",
        "",
      ].join("\n"),
    });
    await settled(board);
    await open("/todo-board");
    /** Each todo board row as title|owner, and the owner link's href. */
    const boardRows = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("#todo-board tbody tr")]
          .map((row) => {
            const cells = [...row.querySelectorAll(":scope > td")];
            return `${cells[0]?.textContent?.trim() ?? ""}|${cells[1]?.textContent?.trim() ?? ""}|${cells[1]?.querySelector("a")?.getAttribute("href") ?? ""}`;
          })
          .filter((text) => text !== "No results.||" && !text.startsWith("No records yet.")),
      );
    const secondRow = `${titleOf(second.id)}|${secondName}|/directory/${second.id}`;
    await page.until(
      "the board lists the seeded todo with its owner's title and link",
      async () => JSON.stringify(await boardRows()) === JSON.stringify([secondRow]),
    );
    const graceTitle = titleOf(grace.id);
    // Record every distinct Owner text the new row shows, from before the click to the end.
    await page.page.evaluate((title) => {
      const seen: string[] = [];
      (globalThis as unknown as { __ownerSeen: string[] }).__ownerSeen = seen;
      const record = () => {
        for (const row of document.querySelectorAll("#todo-board tbody tr")) {
          const cells = row.querySelectorAll(":scope > td");
          if (cells[0]?.textContent?.trim() !== title) continue;
          const owner = cells[1]?.textContent?.trim() ?? "";
          if (seen.at(-1) !== owner) seen.push(owner);
        }
      };
      new MutationObserver(record).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }, graceTitle);
    await page.page.locator("#todo-title").fill(graceTitle);
    await page.page.locator("#todo-owner").fill(grace.id);
    await page.page.locator("#todo-add").click();
    const graceRow = `${graceTitle}|Grace Hopper|/directory/${grace.id}`;
    await page.until(
      "the committed read shows the new todo's owner by title",
      async () =>
        JSON.stringify((await boardRows()).sort()) === JSON.stringify([graceRow, secondRow].sort()),
    );
    const seen = await page.page.evaluate(
      () => (globalThis as unknown as { __ownerSeen: string[] }).__ownerSeen,
    );
    // The server write waits, so the predicted row (owner id) shows first, then the label; nothing else.
    expect(seen).toEqual([grace.id, "Grace Hopper"]);
    expect(page.errors).toEqual([]);

    // (7) The CRUD list: Owner shows each title linked to the person's record page, and
    // its header sorts by title, not by stored id.
    await open("/todos");
    /** Header texts without the sort arrow DataTable appends to the sorted column. */
    const headers = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("main thead th")].map((cell) =>
          (cell.textContent ?? "").replace(/[↑↓]/gu, "").trim(),
        ),
      );
    const listed = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("main tbody tr")].map((row) => {
          const cells = [...row.querySelectorAll(":scope > td")];
          return `${cells[0]?.textContent?.trim() ?? ""}|${cells[1]?.textContent?.trim() ?? ""}|${cells[1]?.querySelector("a")?.getAttribute("href") ?? ""}`;
        }),
      );
    const byTitle = [graceRow, secondRow].sort();
    await page.until(
      "the todos list shows owners by title, ordered by todo title",
      async () =>
        JSON.stringify(await headers()) === JSON.stringify(["Title", "Owner", ""]) &&
        JSON.stringify(await listed()) === JSON.stringify(byTitle),
    );
    await page.page.locator('main thead button:has-text("Owner")').click();
    await page.until(
      "the Owner header sorts by the owners' titles",
      async () =>
        JSON.stringify(await listed()) === JSON.stringify([...byTitle].reverse()) &&
        (await page.page.locator('main th[aria-sort="ascending"]').textContent())?.includes(
          "Owner",
        ) === true,
    );
    // The owner link navigates client-side to the person's record page.
    const ownerLink = page.page
      .locator("main tbody")
      .getByRole("link", { name: "Grace Hopper", exact: true });
    await page.until(
      "Grace's owner cell is a hydrated link",
      async () => (await ownerLink.count()) === 1,
    );
    const pathname = () => page.page.evaluate(() => location.pathname);
    const values = () =>
      page.page.evaluate(() =>
        [...document.querySelectorAll("dd")].map((node) => node.textContent ?? ""),
      );
    await page.mark([]);
    await ownerLink.click();
    await page.until(
      "the owner link opens Grace's record page",
      async () =>
        (await pathname()) === `/directory/${grace.id}` &&
        (await values()).includes("Grace Hopper"),
    );
    // The todos CRUD listed its records on the people's record page: Grace's todo, under Todos (1).
    await page.until("Grace's record page lists her todo under Todos", async () =>
      page.page.evaluate((title) => {
        const section = [...document.querySelectorAll("main section")].find((node) =>
          node.querySelector("h3")?.textContent?.startsWith("Todos"),
        );
        return (
          section?.querySelector("h3")?.textContent === "Todos (1)" &&
          section.querySelector("tbody")?.textContent?.includes(title) === true
        );
      }, graceTitle),
    );
    expect((await page.marked([])).window).toBe(true);
    expect(page.errors).toEqual([]);
    await page.page.close();
  }, 1_200_000);
});

// ---- program live edits and application exports ----

interface ProgramWorkloads {
  programApplicationFiles(revision: { readonly "app-export": number }): Record<string, string>;
  programFiles(
    programId: string,
    units: number,
    revision: Readonly<Record<"plain" | "helper" | "server", number>>,
    settings: { readonly data: boolean; readonly lifetime: boolean },
  ): Record<string, string>;
  PROGRAM_ROOT(programId: string): string;
  PROGRAM: Readonly<
    Record<
      "plain" | "helper" | "server" | "app-export",
      { readonly selector: string; text(revision: number): string }
    >
  >;
}
interface WorkSnapshot {
  readonly atMs: number;
  readonly counts: Record<string, number>;
  readonly marks: readonly {
    readonly name: string;
    readonly atMs: number;
    readonly fields?: Record<string, unknown>;
  }[];
}
interface ChromePage {
  on(event: "pageerror", callback: (error: Error) => void): void;
  on(event: "console", callback: (message: { type(): string; text(): string }) => void): void;
  on(event: "request", callback: (request: { url(): string }) => void): void;
  on(
    event: "response",
    callback: (response: { status(): number; url(): string; text(): Promise<string> }) => void,
  ): void;
  goto(url: string): Promise<unknown>;
  close(): Promise<void>;
  evaluate<T>(fn: () => T): Promise<T>;
  locator(selector: string): { click(): Promise<void>; textContent(): Promise<string | null> };
}
interface ChromeBrowser {
  newContext(): Promise<{
    addInitScript(script: { content: string }): Promise<void>;
    newPage(): Promise<ChromePage>;
    close(): Promise<void>;
  }>;
  close(): Promise<void>;
}

/**
 * Program live edits: the interpreter measurement's program workload (u=2, durable, a Note
 * write/read in `s0`, a lifetime counter in `C0`) generated by `tools/work-counters/interpreter-workloads.mjs`,
 * under an ESM application whose `src/labels.ts` export the program imports. Every edit is the attached
 * agent's MCP call. The cases run in order on one stack and one page; each continues from the state
 * the previous one left. `#mcounter0` is primed to 1 once: a case that loses client state shows 0.
 * Work counters are read from the page's sink and the test process's sink (the service runs in it).
 */
describe("Program live edits and application exports", () => {
  const PROGRAM_ID = "tool";
  const UNITS = 2;
  const SETTINGS = { data: true, lifetime: true } as const;
  const programRevision = { plain: 0, helper: 0, server: 0 };
  let workloads: ProgramWorkloads;
  let fixture: Awaited<ReturnType<typeof lifecycleFixture>>;
  let lane: Lane;
  let agent: Awaited<ReturnType<typeof openAgent>>;
  let context: Awaited<ReturnType<ChromeBrowser["newContext"]>> | undefined;
  let page: ChromePage;
  let serviceSink: { snapshot(): WorkSnapshot } | undefined;
  let invocation = 0;
  let appRuns = 0;
  const errors: string[] = [];
  const consoleLines: string[] = [];
  const failed: { url: string; status: number; body: Promise<string> }[] = [];
  /** Paths of the page's program gateway requests, in order. */
  const requests: string[] = [];
  /** Cross-host calls the gateway answered 200. */
  let answered = 0;
  /** `installWorkSink`'s source, injected into every page before its scripts. */
  let pageSink: string;
  const call = (name: string, args: Record<string, unknown>) =>
    agent.call(name, args, ++invocation, "p08-file-b");
  const pageWork = () =>
    page.evaluate(() =>
      (
        globalThis as unknown as { __karstWorkSinkV1: { snapshot(): WorkSnapshot } }
      ).__karstWorkSinkV1.snapshot(),
    );
  const delta = (before: WorkSnapshot, after: WorkSnapshot, prefix: string) =>
    Object.fromEntries(
      Object.entries(after.counts)
        .filter(([name, value]) => name.startsWith(prefix) && value !== (before.counts[name] ?? 0))
        .map(([name, value]) => [name, value - (before.counts[name] ?? 0)]),
    );
  const opens = () => requests.filter((path) => path === PROGRAM_PATHS_V1.open).length;
  const text = async (selector: string) => (await page.locator(selector).textContent()) ?? "";
  const dump = async () =>
    JSON.stringify({
      errors,
      console: consoleLines.slice(-20),
      failed: await Promise.all(
        failed.slice(-10).map(async (row) => ({ ...row, body: (await row.body).slice(0, 1500) })),
      ),
      programRequests: requests.slice(-20),
      dom: await page
        .evaluate(() => document.getElementById("program")?.outerHTML ?? document.body.outerHTML)
        .catch(String),
    });
  const until = async (label: string, check: () => Promise<boolean>, timeout = 60_000) => {
    try {
      await expect.poll(check, { timeout, interval: 100 }).toBe(true);
    } catch (error) {
      throw new Error(`${label}: ${await dump()}`, { cause: error });
    }
  };
  const shows = (selector: string, wanted: string) =>
    until(`${selector} shows ${wanted}`, async () => (await text(selector)).includes(wanted));
  const counterIsOne = async () => expect(await text("#mcounter0"), await dump()).toBe("1");
  const head = async () => (await lane.programs.open(PROGRAM_ID))!.head.revisionId;
  const programFile = (kind: "plain" | "helper" | "server") => {
    const path = `${workloads.PROGRAM_ROOT(PROGRAM_ID)}/${kind === "plain" ? "c0.tsx" : kind === "helper" ? "shared.ts" : "s0.ts"}`;
    return {
      path,
      source: workloads.programFiles(PROGRAM_ID, UNITS, programRevision, SETTINGS)[path]!,
    };
  };
  const programWrite = async (kind: "plain" | "helper" | "server") => {
    programRevision[kind]++;
    const file = programFile(kind);
    const result = await call("source_edit", {
      target: { kind: "program", programId: PROGRAM_ID },
      files: [{ kind: "write", ...file }],
    });
    expect(result.status, JSON.stringify(result)).toBe("saved");
    return result.savedBasis.head as string;
  };
  /** Resolves once the page's program controller reports `revision` applied (`browser.program-revision-applied`). */
  const applied = (revision: string) =>
    until(`the mount applies ${revision}`, async () =>
      (await pageWork()).marks.some(
        (mark) =>
          mark.name === "browser.program-revision-applied" &&
          mark.fields?.programId === PROGRAM_ID &&
          mark.fields.revision === revision,
      ),
    );
  /** Clicks `button` and resolves once the gateway answered that cross-host call 200. */
  const serverCall = async (button: string) => {
    const before = answered;
    await page.locator(button).click();
    await until(`${button}'s server call answers`, async () => answered > before);
  };
  /** The distinct Note titles `read0` returns, sorted. */
  const notesRead = async () => {
    await serverCall("#mread0");
    await until("read0 renders its answer", async () => (await text("#mreadreply0")) !== "idle");
    return [...new Set((await text("#mreadreply0")).split("\n"))].sort();
  };

  /** A fresh context and page with the work sink, once `#mtext0` shows `visible`. */
  async function openChrome(visible: string) {
    await context?.close();
    context = await ((await sharedChrome()) as unknown as ChromeBrowser).newContext();
    await context.addInitScript({ content: pageSink });
    page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/__karst/program/")) requests.push(path);
    });
    page.on("response", (response) => {
      if (response.status() === 200 && new URL(response.url()).pathname === PROGRAM_PATHS_V1.call)
        answered++;
      if (response.status() >= 400)
        failed.push({
          url: new URL(response.url()).pathname,
          status: response.status(),
          body: response.text().catch(() => ""),
        });
    });
    await page.goto(lane.runtime.browserUrl);
    await shows("#mtext0", visible);
  }

  let started: Promise<void> | undefined;
  const ready = () =>
    (started ??= (async () => {
      sharedStack = true;
      workloads = (await import(
        pathToFileURL(
          join(import.meta.dirname, "../../../tools/work-counters/interpreter-workloads.mjs"),
        ).href
      )) as ProgramWorkloads;
      const { installWorkSink } = (await import(
        pathToFileURL(join(import.meta.dirname, "../../../tools/work-counters/sink.mjs")).href
      )) as { installWorkSink(target?: object): { snapshot(): WorkSnapshot } };
      serviceSink = installWorkSink(globalThis);
      pageSink = `(${installWorkSink.toString()})();`;
      const application = workloads.programApplicationFiles({ "app-export": 0 });
      // One authored line makes an App re-run observable without product instrumentation.
      application["src/app.tsx"] = application["src/app.tsx"]!.replace(
        "export default function App() {\n",
        "export default function App() {\n  (globalThis as unknown as { __appRuns?: number }).__appRuns = ((globalThis as unknown as { __appRuns?: number }).__appRuns ?? 0) + 1;\n",
      );
      expect(application["src/app.tsx"]).toContain("__appRuns");
      fixture = await lifecycleFixture(
        { ...application, "src/App.css": "#shell { margin: 0; }\n" },
        {
          agent: {
            protocols: ["patch", "source-edit"],
          },
          delivery: { ssr: false, authoredSourceMaps: false },
          execution: { previews: true },
        },
        [],
        { programs: true },
      );
      lane = await startRuntime(fixture);
      const serving = await waitForServed(lane, 0);
      agent = await openAgent(fixture.project);
      const created = await call("source_edit", {
        target: { kind: "program", programId: PROGRAM_ID },
        basis: { kind: "program", intent: "create", head: null },
        files: Object.entries(
          workloads.programFiles(PROGRAM_ID, UNITS, programRevision, SETTINGS),
        ).map(([path, source]) => ({ kind: "write", path, source })),
      });
      expect(created.status, JSON.stringify(created)).toBe("saved");
      await eligibleAt(lane, PROGRAM_ID, serving, created.savedBasis.head);
      await openChrome("component 0 h0-0");
    })());
  afterAll(async () => {
    sharedStack = false;
    agent?.close();
    await context?.close();
    context = undefined;
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    await cleanupLifecycle();
  }, 120_000);

  it("opens the program with one program open and primes its counter", async () => {
    await ready();
    await page.locator("#mincrement0").click();
    await shows("#mcounter0", "1");
    expect(opens()).toBe(1);
    appRuns = await page.evaluate(
      () => (globalThis as unknown as { __appRuns?: number }).__appRuns ?? 0,
    );
    expect(appRuns).toBe(1);
    expect(errors).toEqual([]);
  }, 300_000);

  it("applies a plain component edit in place and installs only the changed unit", async () => {
    await ready();
    const before = await pageWork();
    const revision = await programWrite("plain");
    await shows(
      workloads.PROGRAM.plain.selector,
      workloads.PROGRAM.plain.text(programRevision.plain),
    );
    await applied(revision);
    await counterIsOne();
    const browser = delta(before, await pageWork(), "nf.qualify-unit-host.");
    expect(browser["nf.qualify-unit-host.checked"], JSON.stringify(browser)).toBe(1);
    expect(opens()).toBe(1);
    expect(errors).toEqual([]);
  }, 300_000);

  // `shared.ts` belongs to both projections of the program: one unit each, not the 3u+2 the earlier baseline visited.
  it("applies a shared helper edit with one prepared unit per projection", async () => {
    await ready();
    const before = serviceSink!.snapshot();
    const revision = await programWrite("helper");
    await shows(
      workloads.PROGRAM.helper.selector,
      workloads.PROGRAM.helper.text(programRevision.helper),
    );
    await applied(revision);
    await counterIsOne();
    const prepared = delta(before, serviceSink!.snapshot(), "service.interpreted.units-prepared.");
    expect(prepared, JSON.stringify(prepared)).toEqual({
      "service.interpreted.units-prepared.client": 1,
      "service.interpreted.units-prepared.server": 1,
    });
    expect(errors).toEqual([]);
  }, 300_000);

  it("answers the edited server function with its Note write and reads every marker revision", async () => {
    await ready();
    await serverCall("#mcall0");
    await until("the opening server reply", async () => (await text("#mreply0")) === "c server 0");
    const revision = await programWrite("server");
    await applied(revision);
    await serverCall("#mcall0");
    await until(
      "the changed server reply",
      async () =>
        (await text("#mreply0")) === `c ${workloads.PROGRAM.server.text(programRevision.server)}`,
    );
    expect(await notesRead()).toEqual(["c program-revision 0", "c program-revision 1"]);
    await counterIsOne();
    expect(errors).toEqual([]);
  }, 300_000);

  it("fills the project Banner template into C0 on the covered path", async () => {
    await ready();
    const filledResult = await call("application_write", {
      target: { kind: "program", programId: PROGRAM_ID },
      operations: [
        {
          kind: "instance.create",
          template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
          fills: { text: { kind: "literal", value: "program fill" } },
          placement: {
            kind: "jsx",
            parent: {
              kind: "component",
              path: `${workloads.PROGRAM_ROOT(PROGRAM_ID)}/c0.tsx`,
              name: "C0",
            },
            placement: { kind: "last" },
          },
        },
      ],
    });
    expect(filledResult.status, JSON.stringify(filledResult)).toBe("saved");
    expect(filledResult.entries).toMatchObject([{ index: 0, outcome: "changed", covered: true }]);
    await shows("#m0", "program fill");
    await counterIsOne();
    // Restore C0 outside the fill's assertions.
    const restored = await call("source_edit", {
      target: { kind: "program", programId: PROGRAM_ID },
      files: [{ kind: "write", ...programFile("plain") }],
    });
    expect(restored.status, JSON.stringify(restored)).toBe("saved");
    await until("the banner is gone", async () => !(await text("#m0")).includes("program fill"));
    await counterIsOne();
    expect(errors).toEqual([]);
  }, 300_000);

  it("shows a streamed preview and reverts it on cancel without saving", async () => {
    await ready();
    const saved = await head();
    const path = programFile("plain").path;
    const next = workloads.programFiles(
      PROGRAM_ID,
      UNITS,
      { ...programRevision, plain: programRevision.plain + 1 },
      SETTINGS,
    )[path]!;
    const previewText = workloads.PROGRAM.plain.text(programRevision.plain + 1);
    const preview = ++invocation;
    const target = { kind: "program", programId: PROGRAM_ID };
    agent.notify({ phase: "start", toolName: "source_edit" }, preview, "p08-file-b");
    agent.notify(
      {
        phase: "delta",
        delta: JSON.stringify({ target, files: [{ kind: "write", path, source: next }] }),
      },
      preview,
      "p08-file-b",
    );
    agent.notify({ phase: "arguments-end" }, preview, "p08-file-b");
    await shows("#mtext0", previewText);
    await counterIsOne();
    agent.notify({ phase: "cancel" }, preview, "p08-file-b");
    await until("the preview reverts", async () => !(await text("#mtext0")).includes(previewText));
    expect(await text("#mtext0")).toContain(workloads.PROGRAM.plain.text(programRevision.plain));
    expect(await head()).toBe(saved);
    await counterIsOne();
    expect(errors).toEqual([]);
  }, 300_000);

  it("takes an application export edit without remounting the program or re-running App", async () => {
    await ready();
    const origin = await page.evaluate(() => performance.timeOrigin);
    const failedBefore = failed.length;
    const consoleBefore = consoleLines.length;
    const result = await call("source_edit", {
      target: { kind: "project" },
      files: [
        {
          kind: "write",
          path: "src/labels.ts",
          source: workloads.programApplicationFiles({ "app-export": 1 })["src/labels.ts"]!,
        },
      ],
    });
    expect(result.status, JSON.stringify(result)).toBe("saved");
    await waitForServed(lane, result.savedBasis.snapshot.head.seq);
    await shows(workloads.PROGRAM["app-export"].selector, workloads.PROGRAM["app-export"].text(1));
    // The server route followed the new application image: the next call answers.
    await serverCall("#mcall0");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    await counterIsOne();
    expect(opens(), await dump()).toBe(1);
    expect(
      await page.evaluate(() => (globalThis as unknown as { __appRuns?: number }).__appRuns),
    ).toBe(appRuns);
    const bodies = await Promise.all(
      failed.slice(failedBefore).map(async (row) => `${row.status} ${row.url} ${await row.body}`),
    );
    const pending = /KST_PROGRAM_ACTIVATION_NOT_READY|KST_PROGRAM_IMAGE_NOT_CURRENT/u;
    expect(bodies.filter((body) => pending.test(body))).toEqual([]);
    expect(consoleLines.slice(consoleBefore).filter((line) => pending.test(line))).toEqual([]);
    expect(errors).toEqual([]);
  }, 300_000);

  it("reopens the durable program at its head after a restart, reads every marker, then applies a plain edit", async () => {
    await ready();
    const saved = await head();
    const markers = await notesRead();
    await page.close();
    await stop();
    lane = await startRuntime(fixture);
    await waitForServed(lane, lane.session.acceptedSnapshot().head.seq);
    expect(await head()).toBe(saved);
    agent.close();
    agent = await openAgent(fixture.project);
    await openChrome(workloads.PROGRAM.plain.text(programRevision.plain));
    expect(await notesRead()).toEqual(markers);
    await page.locator("#mincrement0").click();
    await shows("#mcounter0", "1");
    const revision = await programWrite("plain");
    await shows(
      workloads.PROGRAM.plain.selector,
      workloads.PROGRAM.plain.text(programRevision.plain),
    );
    await applied(revision);
    await counterIsOne();
    expect(errors).toEqual([]);
  }, 300_000);
});
