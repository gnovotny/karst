/**
 * Runtime tracking, the source-aware picker, Send-time page context and
 * the classifier's page tiers on the real stack, in headless Chrome.
 *
 * The project renders through compiled SSR with Router levels: `/` is a server-only `Orders` level
 * with two `InfoCard` uses (Orders, Customers) and one hydrated island (`Counter`); `/customers` is
 * a server-only level. Cases, in order, on one runtime and one Chrome:
 *
 * 1. Bootstrap: both server-only headings resolve to the one `<h3>` occurrence through their own
 *    use; the island resolves to its client instance, listed once; no evidence attribute remains.
 * 2. Two tabs capture their own pages: each Send's `pageContext` names its own route, rows and picks.
 * 3. A pick made stale by a live server-only update blocks Send and is never re-pointed; selected
 *    again on the Customers heading, the Send reaches the classifier, which saves only the Customers use.
 * 4. A pick restored after a reload, then a server-only edit that shifts its sites: Send is refused
 *    KST_PAGE_SELECTION_STALE by the host (server rows name the promotion cursor they were rendered at).
 * 5. Streamed navigation installs the next level's evidence and retires the previous level's.
 *
 * Then a second runtime for structure and value edits, its Orders level holding
 * elements to remove and move, the island counter and a program counter (`tally`) mounted with its
 * program chat: pick then remove; pick then move into another parent (the result says it starts
 * fresh); a start-value edit of the island's signal reloads this server-owned SSR document, so the
 * counter starts at the new value; the same edit in the program chat resets the program signal
 * (interpreter). Then a client-rendered runtime: the same island edit is patched in place and the
 * mounted counter keeps its running value until a fresh mount (ESM). Each result says what the running page does.
 *
 * Then a last runtime with `execution.runtimeTracking: false`: the served HTML and island code
 * carry no evidence or registration, a pick reports `tracking-off`, and classifier targets from project
 * source.
 *
 * Lower layers own the contracts (`compiled-observation`, `page-observation-server`, `context`,
 * `panel`, `page-context-host`, `project-classifier-controller`). Real: the project runtime, compiler,
 * SSR worker, gateway, browser shell, Helm panel and transport, the classifier controller, Pi (asked
 * nothing on the project route `classifier-only`) and Chrome. Scripted: the classifier's remote answers.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { afterAll, afterEach, describe, expect, test } from "vitest";
import type { Page, Route } from "playwright";
import type { ClassifierQuestion } from "@karst/classifier/client";
import {
  cleanupLifecycle,
  eligibleAt,
  saved,
  scriptedClassifier,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";
import {
  chromium,
  cleanupSurfaces,
  embeddedPanel,
  openTab,
  PANEL,
  sendIn,
  sendPrompt,
  typeAfterChips,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  untilComposer,
  type ConversationProvider,
  type PwBrowser,
  type Tab,
} from "./helpers/program-surfaces.js";
import { observedNodes, type ObservedPage } from "./helpers/page-observation-probe.js";

type Json = Record<string, any>;

const INFO_CARD = (detail: string) => `export function InfoCard(props: { title: string }) {
  return <section class="info-card"><h3>{props.title}</h3><p>${detail}</p></section>;
}
`;
/** InfoCard with an element before its `<h3>`: a server-only edit that shifts the `<h3>`'s positional site. */
const BADGED_INFO_CARD = `export function InfoCard(props: { title: string }) {
  return <section class="info-card"><span class="badge">new</span><h3>{props.title}</h3><p>Card details</p></section>;
}
`;
/** The island in its own module: an island module's scope holds only what the browser reads (KST_UI_PLAN_INVALID). */
const COUNTER = `import { createSignal } from "solid-js";

export function Counter() {
  const [count, setCount] = createSignal(0);
  return <button id="counter" onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`;
const ORDERS = `import { InfoCard } from "./info-card";
import { Counter } from "./counter";

export function Orders() {
  return <article id="orders">
    <h1 id="orders-title">Orders</h1>
    <InfoCard title="Orders" />
    <InfoCard title="Customers" />
    <Counter />
  </article>;
}
`;
const CUSTOMERS = `export function Customers() {
  return <article id="customers"><h1 id="customers-title">Customers</h1><p id="customers-text">Customer list</p></article>;
}
`;
const APP = `import "./App.css";
import { createRouter, type RouteSectionProps } from "@solidjs/router";
import { Orders } from "./orders";
import { Customers } from "./customers";

export function Shell(props: RouteSectionProps) {
  return <div id="shell"><nav><a id="to-orders" href="/">orders</a> <a id="to-customers" href="/customers">customers</a></nav>{props.children}</div>;
}

const Router = createRouter({ routes: [{ component: Shell, children: [
  { path: "/", component: Orders },
  { path: "/customers", component: Customers },
] }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
const SOURCES = {
  "src/app.tsx": APP,
  "src/orders.tsx": ORDERS,
  "src/customers.tsx": CUSTOMERS,
  "src/counter.tsx": COUNTER,
  "src/info-card.tsx": INFO_CARD("Details"),
  // A stylesheet keeps a text edit from moving the compiled stylesheet's path (a reload otherwise).
  "src/App.css": '@import "tailwindcss";\n',
};
const MESSAGE = 'make this say "Clients"';
const OFF_MESSAGE = 'make the Customers card say "Clients"';
const CARD_HEADINGS = "#orders .info-card h3";

/** Structure and value edits: an element to remove, one to move into the box, the ESM counter and a program counter with its program chat. */
const EDITS_PAGE = `import { Counter } from "./counter";
import { Tally } from "./tally";

export function Orders() {
  return <article id="orders">
    <h1 id="orders-title">Orders</h1>
    <aside id="note">Remove me</aside>
    <div id="from"><mark id="tag">Tag</mark></div>
    <section id="box"><h2 id="box-title">Box</h2></section>
    <Counter />
    <Tally />
  </article>;
}
`;
const TALLY_ISLAND = `import { createSignal } from "solid-js";
import { Program, type ProgramHandle } from "karst/programs";
import { CompactChat } from "karst/chat";

export function Tally() {
  const [handle, setHandle] = createSignal<ProgramHandle>();
  return <div id="tally">
    <div id="tally-mount"><Program id="tally" ref={setHandle} fallback={<p id="tally-fallback">loading</p>} /></div>
    <div id="tally-chat"><CompactChat conversation={handle()?.conversation} /></div>
  </div>;
}
`;
const TALLY_MAIN = "karst-programs/tally/Main.tsx";
const TALLY = `import { createSignal } from "solid-js";

export default function Main() {
  const [count, setCount] = createSignal(0);
  return <button id="tally-count" onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`;
const EDITS_SOURCES = { ...SOURCES, "src/orders.tsx": EDITS_PAGE, "src/tally.tsx": TALLY_ISLAND };
const TALLY_CHAT = "#tally-chat [data-conversation-transcript]";
/** How the classifier's results word a move and a start-value edit. */
const MOVE_STARTS_FRESH =
  "It is rebuilt in its new place, so state it holds itself, such as an open menu, starts fresh.";
const ESM_START =
  "The new value applies when Counter next starts; a Counter already on the page may keep its current value until then.";
const INTERPRETER_RESETS = "The signal resets to the new value.";

// ---- the classifier, scripted ----

/** The 2nd `<InfoCard>` use (Customers) as a target question's criterion names it. */
const CUSTOMERS_CARD = /^JSX element <InfoCard> [^\n]*, the 2nd of 2 alike in source order/u;
const asked: { readonly id: string; readonly criteria: readonly string[] }[] = [];
/** The edit classifier reads in the request: the Customers use's title, or a structure or value edit case's. */
type Editing = "label" | "remove" | "move" | "value";
let editing: Editing = "label";
const CAPABILITY: Readonly<Record<Editing, string>> = {
  label: "edit-cap-label",
  remove: "edit-cap-remove",
  move: "edit-cap-move",
  value: "edit-cap-value",
};
/** The target each edit chooses: the Customers use, the picked `<aside>` or `<mark>`, the counter's signal. */
const TARGET: Readonly<Record<Editing, RegExp>> = {
  label: CUSTOMERS_CARD,
  remove: /^JSX element <aside> /u,
  move: /^JSX element <mark> /u,
  value: /^The signal count, setCount /u,
};
/**
 * The classifier's answers by question id: the page is the loaded one (or not listed, without one), the
 * target is `TARGET`'s, the change is `CAPABILITY`'s: the Customers use's `title` set to the quoted
 * text, a removal, a move into the box at its end, or a start value of 5. Other questions take the
 * scripted defaults (an edit, then nothing, none or the first option).
 */
const classifierClient = scriptedClassifier((question: ClassifierQuestion, id: string) => {
  const base = id.replace(/^(?:e\d+|i:[a-z0-9]+)-(?=edit-)/u, "");
  if (question.type === "noul") return base === CAPABILITY[editing];
  const criteria = question.criteria as Record<string, string>;
  asked.push({ id: base, criteria: Object.values(criteria) });
  const keys = Object.keys(criteria);
  const match = (pattern: RegExp) => keys.find((key) => pattern.test(criteria[key] ?? ""));
  switch (base) {
    case "edit-page":
      return keys.includes("loaded") ? "loaded" : "none";
    case "edit-target-selected":
    case "edit-target-on-page":
    case "edit-target":
      return match(TARGET[editing]);
    case "edit-label-site":
      return match(/^The property title/u);
    case "edit-label-text":
      return "s0";
    case "edit-move-position":
      return "elsewhere";
    case "edit-move-into-selected":
    case "edit-move-into-on-page":
    case "edit-move-into":
      return match(/^JSX element <section> /u);
    case "edit-move-at":
      return "last";
    case "edit-decl-value":
      return match(/^The number 5$/u);
    default:
      return "edit" in criteria && "new" in criteria ? "edit" : undefined;
  }
}, []);

// ---- the runtime and the page ----

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let closeRuntime: (() => Promise<void>) | undefined;

afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
}, 120_000);

/** One runtime on `sources` with `configuration`, served at sequence 0; the file's one Chrome. */
async function startStack(
  configuration: Readonly<Record<string, unknown>>,
  sources: Readonly<Record<string, string>> = SOURCES,
): Promise<Lane> {
  provider ??= await startConversationProvider();
  // These journeys prove compiled SSR/island tracking and ESM state retention.
  // Programs still use the interpreter; preserve runtimeTracking overrides in the last case.
  const fixture = await surfacesFixture(sources, {
    delivery: { ssr: true },
    ...configuration,
    execution: {
      defaultExecutor: "esm",
      ...(configuration.execution as Readonly<Record<string, unknown>> | undefined),
    },
  });
  const started = await startSurfacesRuntime(fixture, provider, { classifierClient });
  closeRuntime = started.close;
  await waitForServed(started.lane, 0);
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  return started.lane;
}

async function stopStack(): Promise<void> {
  await cleanupLifecycle();
  await closeRuntime?.();
  closeRuntime = undefined;
  await cleanupSurfaces();
}

const observed = (tab: Tab, selectors: readonly string[], all = false): Promise<ObservedPage> =>
  tab.page.evaluate(observedNodes, { selectors, all });
const runningVersion = (tab: Tab) =>
  tab.page.evaluate(
    () =>
      document.querySelector("[data-project-application]")?.getAttribute("data-project-version") ??
      null,
  );

/** The bodies of the panel's conversation commands from `tab`; with `abort`, none reaches the host. */
async function recordCommands(tab: Tab, abort: boolean): Promise<Json[]> {
  const bodies: Json[] = [];
  const page = tab.page as unknown as Page;
  await page.route(
    (url) => /^\/__karst\/conversations\/[^/]+\/commands$/u.test(url.pathname),
    async (route: Route) => {
      bodies.push(route.request().postDataJSON() as Json);
      if (abort) await route.abort();
      else await route.continue();
    },
  );
  return bodies;
}

/** Pick `target` with the panel's picker: it goes with its whole source chain. */
async function pick(tab: Tab, target: string, nth: number, reselect = false): Promise<void> {
  const page = tab.page as unknown as Page;
  const start = page.locator(
    `${PANEL} [data-helm-action="${reselect ? "reselect-element" : "context-element"}"]`,
  );
  await start.click();
  await page.locator(target).nth(nth).click();
  // "Select again" attaches directly; a new pick attaches from its popover, which ends the
  // selection the button started.
  if (reselect) return;
  await page.locator("[data-conversation-action='attach-element']").click();
}

/** Stop recording commands, and empty the composer: preserved sends, text and chips. */
async function clearComposer(tab: Tab): Promise<void> {
  const page = tab.page as unknown as Page;
  await page.unrouteAll();
  const panel = page.locator(PANEL);
  for (
    let preserved = panel.locator("[data-helm-preserved-send] button");
    (await preserved.count()) > 0;
  )
    await preserved.first().click();
  // The picks are chips in the input: emptying it removes them with the text.
  await panel.locator("[data-conversation-input]").fill("");
}

/** The text of every module script the page loaded whose source holds the `#counter` island. */
async function islandScripts(tab: Tab): Promise<string[]> {
  const urls = await tab.page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => new URL(name).pathname.endsWith(".js")),
  );
  const bodies = await Promise.all(urls.map(async (url) => await (await fetch(url)).text()));
  return bodies.filter((body) => /id=\\?["']?counter\b/u.test(body));
}

/** The running record's promotion cursor as the probe names it (`epoch:seq`). */
async function runningCursor(lane: Lane): Promise<string> {
  const status = (await lane.runtime.status()) as {
    readonly promotion: {
      readonly promotionCursor?: { readonly epoch: string; readonly seq: number };
    };
  };
  const cursor = status.promotion.promotionCursor;
  if (cursor === undefined) throw new Error("no promotion cursor");
  return `${cursor.epoch}:${String(cursor.seq)}`;
}

const previews = (tab: Tab) =>
  tab.page.evaluate(
    (at) =>
      [...document.querySelectorAll(`${at} [data-helm-context-preview]`)].map((row) => ({
        state: row.getAttribute("data-helm-pick-state"),
        text: row.querySelector("[data-helm-pick-detail]")?.textContent ?? "",
      })),
    PANEL,
  );

/** Wait until the panel's newest classifier record ended `done`. */
const classifierDone = (tab: Tab) =>
  tab.until(
    "the classifier turn never finished",
    (at) =>
      [...document.querySelectorAll(`${at} [data-helm-message="classifier"]`)]
        .at(-1)
        ?.getAttribute("data-classifier-next") === "done",
    PANEL,
    180_000,
  );

/** Run `send`, wait until the transcript at `at` holds one more classifier record and it ended `done`, and return its result text. */
async function classifierResult(tab: Tab, at: string, send: () => Promise<void>): Promise<string> {
  const records = `${at} [data-helm-message="classifier"]`;
  const before = await tab.count(records);
  await send();
  for (;;) {
    await tab.until(
      "the classifier turn never finished",
      ([selector, count]) => {
        const all = document.querySelectorAll(selector);
        return (
          all.length > count && all[all.length - 1]!.getAttribute("data-classifier-next") === "done"
        );
      },
      [records, before] as const,
      180_000,
    );
    try {
      return await tab.page.evaluate(
        (selector) =>
          [...document.querySelectorAll(`${selector} [data-classifier-outcome]`)].at(-1)
            ?.textContent ?? "",
        records,
      );
    } catch (error) {
      // A save that reloads the document can land between the record's end and this read; the
      // reloaded panel restores the record, so read it there.
      if (!String(error).includes("Execution context was destroyed")) throw error;
    }
  }
}

/** The top-level navigations of `tab` from now on: a document load or reload each. */
function navigations(tab: Tab): string[] {
  const seen: string[] = [];
  (tab.page as unknown as Page).on("framenavigated", (frame) => {
    if (frame.parentFrame() === null) seen.push(frame.url());
  });
  return seen;
}

/** Keep the node `#counter` now holds, so `sameCounter` tells a kept node (and document) from a new one. */
const keepCounter = (tab: Tab) =>
  tab.page.evaluate(() => {
    (globalThis as { __counter?: Element | null }).__counter = document.querySelector("#counter");
  });
const sameCounter = (tab: Tab) =>
  tab.page.evaluate(
    () =>
      (globalThis as { __counter?: Element | null }).__counter ===
      document.querySelector("#counter"),
  );
/** Wait until the page loaded island code whose counter starts at `start`. */
const islandStartsAt = async (tab: Tab, start: number) => {
  await expect
    .poll(
      async () =>
        (await islandScripts(tab)).some((body) => body.includes(`createSignal(${String(start)})`)),
      { timeout: 120_000 },
    )
    .toBe(true);
};

async function acceptedSource(lane: Lane, path: string): Promise<string> {
  const loaded = await lane.history.loadAcceptedRevision(lane.history.accepted()!);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const file = loaded.material.source.files.find((row) => row.path === path);
  if (file === undefined) throw new Error(`no accepted ${path}`);
  return new TextDecoder().decode(file.bytes);
}

describe("runtime tracking on (the default)", () => {
  let lane: Lane;
  let tab: Tab;

  test("bootstrap: server-only cards resolve through their own use, the hydrated island to one client instance", async () => {
    lane = await startStack({});
    const html = await (await fetch(lane.runtime.browserUrl)).text();
    // The server document carries the carrier attribute and its evidence tables.
    expect(html).toMatch(/<h3 data-tro="[^"]+"/u);
    expect(html).toContain("data-tro-table");
    tab = await openTab(browser!, lane.runtime.browserUrl);
    await embeddedPanel(tab);
    const page = tab.page as unknown as Page;
    await page.locator("#counter").click();
    await tab.untilText("#counter", "1");
    const version = await runningVersion(tab);
    expect(version).toMatch(/^b3:[0-9a-f]{32}$/u);

    const seen = await observed(
      tab,
      [CARD_HEADINGS, "#orders-title", "#counter", "#shell nav a"],
      true,
    );
    const [orders, customers] = [
      seen.nodes[`${CARD_HEADINGS} 0`]!,
      seen.nodes[`${CARD_HEADINGS} 1`]!,
    ];
    expect({ tracking: seen.tracking, attributes: seen.attributes, bases: seen.bases }).toEqual({
      tracking: true,
      attributes: 0,
      bases: [version],
    });
    // One <h3> occurrence, two uses of InfoCard in Orders: same source, different use. The package
    // Router places the route level (no authored use above Orders): the document's path ends
    // `use-unavailable` there, while the layout's own nodes reach the root.
    expect(orders).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic InfoCard\/s\d+$/u),
      basis: version,
      end: "use-unavailable",
      instance: true,
    });
    expect(customers).toMatchObject({
      kind: "exact",
      at: orders.at,
      basis: version,
      end: "use-unavailable",
      instance: true,
    });
    expect(seen.nodes["#shell nav a 0"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Shell\//u),
      uses: [],
      end: null,
    });
    expect(orders.uses).toHaveLength(1);
    expect(orders.uses![0]).toMatch(/^Orders\/s\d+$/u);
    expect(customers.uses).toHaveLength(1);
    expect(customers.uses![0]).not.toBe(orders.uses![0]);
    expect(seen.nodes["#orders-title 0"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Orders\//u),
      uses: [],
    });
    // The island: its claimed server node is the client registration, and its instance is listed once.
    expect(seen.nodes["#counter 0"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Counter\//u),
      basis: version,
      instance: true,
    });
    expect(seen.instances.filter((name) => name === "Counter")).toEqual(["Counter"]);
    expect(seen.instances.filter((name) => name === "InfoCard")).toHaveLength(2);
    // Server rows name the promotion cursor they were rendered at; the claimed island names none.
    const cursor = await runningCursor(lane);
    expect(seen.cursors).toEqual([cursor]);
    expect(orders.cursor).toBe(cursor);
    expect(seen.nodes["#counter 0"]!.cursor).toBeUndefined();
    // The island's compiled code registers its elements (the off case below has none).
    const island = await islandScripts(tab);
    expect(island.length).toBeGreaterThan(0);
    expect(island.some((body) => body.includes("_$track("))).toBe(true);
    expect(tab.errors).toEqual([]);
  }, 600_000);

  test("a comment on a picked element: cancelled it leaves the composer's caret in place, added it is the last line", async () => {
    const page = tab.page as unknown as Page;
    const input = page.locator(`${PANEL} [data-conversation-input]`);
    const popover = page.locator("[data-conversation-pick-popover]");
    const pickHeld = async (): Promise<void> => {
      await page.keyboard.down("Control");
      await page.locator(CARD_HEADINGS).nth(0).click();
      await page.keyboard.up("Control");
      await popover.locator("[data-conversation-action='comment-element']").click();
      await popover.locator("textarea").pressSequentially("shorter");
    };
    await input.click();
    await page.keyboard.type("fix this");
    for (let left = 0; left < 5; left += 1) await page.keyboard.press("ArrowLeft");
    await pickHeld();
    await page.keyboard.press("Escape");
    await expect.poll(() => popover.count()).toBe(0);
    await page.keyboard.type("X");
    expect(await input.textContent()).toBe("fixX this");
    await pickHeld();
    await page.keyboard.press("Enter");
    await expect.poll(() => popover.count()).toBe(0);
    expect(await input.innerText()).toMatch(/^fixX this\n[^]*shorter$/u);
    expect(await input.locator("[data-chat-chip]").count()).toBe(1);
    await clearComposer(tab);
    expect(tab.errors).toEqual([]);
  }, 120_000);

  test("two tabs each capture their own page: route, rows and picks never cross", async () => {
    const other = await openTab(browser!, new URL("/customers", lane.runtime.browserUrl).href);
    try {
      await embeddedPanel(other);
      await other.untilText("#customers-text", "Customer list");
      // Tab A holds a pick of the Orders card's use; tab B picks nothing.
      await pick(tab, CARD_HEADINGS, 0);
      expect(await previews(tab)).toEqual([
        { state: "live", text: expect.stringMatching(/on \/$/u) },
      ]);
      const sentA = await recordCommands(tab, true);
      const sentB = await recordCommands(other, true);
      // One send at a time: the first send of each tab starts its conversation.
      const prompts = (bodies: Json[]) => bodies.filter((body) => body.command?.type === "prompt");
      await sendPrompt(tab, "what is on this page?");
      await expect.poll(() => prompts(sentA).length, { timeout: 120_000 }).toBe(1);
      await sendPrompt(other, "what is on this page?");
      await expect.poll(() => prompts(sentB).length, { timeout: 120_000 }).toBe(1);
      const [a, b] = [
        prompts(sentA)[0]!.command.pageContext as Json,
        prompts(sentB)[0]!.command.pageContext as Json,
      ];
      const texts = (snapshot: Json) =>
        (snapshot.elements as Json[]).map((row) => row.text as string);
      expect({
        route: b.route,
        tracking: b.tracking,
        automatic: b.automatic,
        selections: b.selections,
      }).toEqual({
        route: "/customers",
        tracking: true,
        automatic: true,
        selections: [],
      });
      expect(texts(b)).toEqual(expect.arrayContaining(["Customers", "Customer list"]));
      expect(texts(b)).not.toContain("Orders");
      expect({
        route: a.route,
        selections: (a.selections as Json[]).map((row) => row.text),
      }).toEqual({ route: "/", selections: ["Orders"] });
      expect(texts(a)).toEqual(expect.arrayContaining(["Orders", "Customers", "Details"]));
      expect(texts(a)).not.toContain("Customer list");
      // Neither payload is incomplete on these fully tracked pages: the host's mount element and
      // the Frames boundaries are host structure, walked through without a row.
      for (const snapshot of [a, b]) expect(snapshot.incomplete ?? []).toEqual([]);
    } finally {
      await (other.page as unknown as Page).close();
      await clearComposer(tab);
    }
  }, 600_000);

  test("a live server-only update makes the pick stale and Send refuses it; picked again, the classifier saves only the Customers use", async () => {
    const page = tab.page as unknown as Page;
    await pick(tab, CARD_HEADINGS, 0);
    const before = await runningVersion(tab);
    const seq = lane.session.acceptedSnapshot().head.seq;
    await submitSource(lane, "card details", { "src/info-card.tsx": INFO_CARD("Card details") });
    await waitForServed(lane, seq + 1);
    await tab.until(
      "the server-only card never updated",
      (at) =>
        [...document.querySelectorAll(at)].every((p) => p.textContent === "Card details") &&
        document.querySelectorAll(at).length === 2,
      "#orders .info-card p",
      120_000,
    );
    // A server-only edit keeps the browser release; the refreshed server rows name the new
    // promotion cursor, so the source their sites index is told apart from the predecessor's.
    const after = await runningVersion(tab);
    expect(after).toBe(before);
    const updated = await observed(tab, [CARD_HEADINGS, "#counter"], true);
    expect(updated.attributes).toBe(0);
    expect(updated.bases).toEqual([after]);
    expect(updated.cursors).toEqual([await runningCursor(lane)]);
    for (const row of Object.values(updated.nodes))
      expect(row).toMatchObject({ kind: "exact", basis: after });
    // A level refresh ends a route level's path where the document did: the Router placed it.
    expect(updated.nodes[`${CARD_HEADINGS} 0`]).toMatchObject({
      cursor: await runningCursor(lane),
      end: "use-unavailable",
    });
    expect(await tab.text("#counter")).toBe("1");

    // The Orders pick no longer resolves to the source it was picked with: stale, Send disabled.
    await tab.until(
      "the pick never went stale",
      (at) =>
        document
          .querySelector(`${at} [data-helm-context-preview]`)
          ?.getAttribute("data-helm-pick-state") === "stale",
      PANEL,
      30_000,
    );
    const sent = await recordCommands(tab, false);
    await typeAfterChips(tab, MESSAGE);
    await tab.until(
      "the stale pick never asked to be selected again",
      (at) =>
        document.querySelector(`${at} [data-helm-pick-stale]`)?.textContent ===
        "Changed since it was picked: it now renders other source, or the program it was picked in changed. Select it again.",
      PANEL,
      30_000,
    );
    // Send refuses with KST_PAGE_SELECTION_STALE and posts no prompt. Typing may have posted Pi's start (Helm
    // starts Pi on the first keystroke while it is not attached).
    await page.locator(`${PANEL} [data-helm-action="send"]`).click();
    await tab.until(
      "Send never refused the stale pick",
      (at) =>
        [...document.querySelectorAll(`${at} [role="alert"]`)].some(
          (alert) =>
            alert.textContent ===
            "1 selected element(s) changed since they were picked; select them again.KST_PAGE_SELECTION_STALE",
        ),
      PANEL,
      30_000,
    );
    expect(sent.filter((body) => body.command?.type !== "start")).toEqual([]);

    // Select again: the Customers heading with its chain. Send carries that pick and the classifier saves its use.
    await pick(tab, CARD_HEADINGS, 1, true);
    expect(await previews(tab)).toEqual([
      { state: "live", text: expect.stringMatching(/^element \S+ in InfoCard"Customers"on \/$/u) },
    ]);
    await page.locator(`${PANEL} [data-helm-action="send"]`).click();
    await classifierDone(tab);
    await waitForServed(lane, seq + 2);
    const command = sent.find((body) => body.command?.type === "prompt")!.command as Json;
    expect({
      message: command.message,
      route: command.pageContext.route,
      picks: (command.pageContext.selections as Json[]).map((row) => row.text),
      // The chip's spelling: the <h3> is not InfoCard's root, so its own word.
    }).toEqual({ message: `@heading ${MESSAGE}`, route: "/", picks: ["Customers"] });
    // The classifier was offered the pick's own target, never its look-alike Orders use.
    const selected = asked.find((row) => row.id === "edit-target-selected");
    expect(selected?.criteria.filter((text) => text.startsWith("JSX element <InfoCard> "))).toEqual(
      [expect.stringMatching(CUSTOMERS_CARD)],
    );
    const orders = await acceptedSource(lane, "src/orders.tsx");
    expect(orders).toContain('<InfoCard title="Orders" />');
    expect(orders).toContain('<InfoCard title="Clients" />');
    expect(orders).not.toContain('title="Customers"');
    await tab.until(
      "the saved title never showed",
      (at) => document.querySelectorAll(at)[1]?.textContent === "Clients",
      CARD_HEADINGS,
      120_000,
    );
    const saved = await observed(tab, [CARD_HEADINGS], true);
    expect(saved.nodes[`${CARD_HEADINGS} 1`]).toMatchObject({
      kind: "exact",
      basis: await runningVersion(tab),
    });
    expect(tab.errors).toEqual([]);
  }, 600_000);

  test("a pick restored after a reload is refused KST_PAGE_SELECTION_STALE once a server-only edit moved the source it names", async () => {
    const page = tab.page as unknown as Page;
    await pick(tab, CARD_HEADINGS, 0);
    const picked = (await observed(tab, [CARD_HEADINGS])).nodes[CARD_HEADINGS]!;
    // A later page lifetime: the pick is restored from the composer's memory, its node gone.
    await page.reload();
    await embeddedPanel(tab);
    await tab.until(
      "the cards never rendered",
      (at) => document.querySelectorAll(at).length === 2,
      CARD_HEADINGS,
    );
    expect((await previews(tab)).map((row) => row.state)).toEqual(["detached"]);
    // A server-only edit that shifts InfoCard's positional sites: the release stays.
    const seq = lane.session.acceptedSnapshot().head.seq;
    await submitSource(lane, "card badge", { "src/info-card.tsx": BADGED_INFO_CARD });
    await waitForServed(lane, seq + 1);
    await tab.until(
      "the badge never showed",
      (at) => document.querySelectorAll(at).length === 2,
      "#orders .info-card .badge",
      120_000,
    );
    const moved = (await observed(tab, [CARD_HEADINGS])).nodes[CARD_HEADINGS]!;
    expect(moved).toMatchObject({ kind: "exact", basis: picked.basis });
    expect(moved.at).not.toBe(picked.at);
    expect(moved.cursor).not.toBe(picked.cursor);
    // Send: the host judges the restored pick stale and nothing reaches the classifier or the source.
    asked.length = 0;
    const source = await acceptedSource(lane, "src/orders.tsx");
    const refused = page.waitForResponse(
      async (response) =>
        response.request().method() === "POST" &&
        /\/__karst\/conversations\/[^/]+\/commands$/u.test(new URL(response.url()).pathname) &&
        ((await response.json()) as Json).failure !== undefined,
      { timeout: 60_000 },
    );
    await typeAfterChips(tab, MESSAGE);
    await page.locator(`${PANEL} [data-helm-action="send"]`).click();
    expect(((await (await refused).json()) as Json).failure).toMatchObject({
      kind: "diagnostic",
      diagnostic: {
        code: "KST_PAGE_SELECTION_STALE",
        repair: { id: "reselect-page-element", params: { selections: [0] } },
      },
    });
    // The user sees why: the pick is marked stale and the panel says so.
    const notice =
      "1 selected element(s) changed since they were picked; select them again.KST_PAGE_SELECTION_STALE";
    await tab.until(
      "the refusal was never shown",
      ([at, text]) =>
        [...document.querySelectorAll(`${at} [role="alert"]`)].some((row) =>
          (row.textContent ?? "").includes(text),
        ),
      [PANEL, notice],
      30_000,
    );
    expect((await previews(tab)).map((row) => row.state)).toEqual(["stale"]);
    expect(asked).toEqual([]);
    expect(await acceptedSource(lane, "src/orders.tsx")).toBe(source);
    await clearComposer(tab);
  }, 600_000);

  test("streamed navigation installs the next level's evidence and retires the previous level's", async () => {
    const page = tab.page as unknown as Page;
    const version = await runningVersion(tab);
    const heading = await page.evaluate((at) => {
      (globalThis as { __card?: Element }).__card = document.querySelector(at)!;
      return true;
    }, CARD_HEADINGS);
    expect(heading).toBe(true);
    await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-customers")!.click());
    await tab.untilText("#customers-text", "Customer list");
    const customers = await observed(tab, ["#customers-title", "#customers-text", CARD_HEADINGS]);
    expect(customers.nodes["#customers-title"]).toMatchObject({
      kind: "exact",
      at: expect.stringMatching(/^intrinsic Customers\//u),
      basis: version,
      uses: [],
    });
    expect(customers.nodes["#customers-text"]).toMatchObject({ kind: "exact", basis: version });
    expect(customers.nodes[CARD_HEADINGS]).toEqual({ kind: "missing" });
    expect(customers.attributes).toBe(0);
    // The departed level's node keeps no row.
    expect(
      await page.evaluate(() => {
        const card = (globalThis as { __card?: Element }).__card!;
        const runtime = (
          globalThis as unknown as Record<
            symbol,
            { resolve(node: Node): { kind: string; reason?: string } }
          >
        )[Symbol.for("karst.runtime-observation.page")]!;
        return { connected: card.isConnected, resolution: runtime.resolve(card) };
      }),
    ).toMatchObject({ connected: false, resolution: { kind: "unavailable" } });
    await page.evaluate(() => document.querySelector<HTMLAnchorElement>("#to-orders")!.click());
    await tab.until(
      "the Orders level never returned",
      (at) => document.querySelectorAll(at).length === 2,
      CARD_HEADINGS,
    );
    const back = await observed(tab, [CARD_HEADINGS], true);
    expect(Object.values(back.nodes).map((row) => row.kind)).toEqual(["exact", "exact"]);
    expect(back.nodes[`${CARD_HEADINGS} 0`]!.uses).not.toEqual(
      back.nodes[`${CARD_HEADINGS} 1`]!.uses,
    );
    expect(tab.errors).toEqual([]);
    await page.close();
    await stopStack();
  }, 600_000);
});

describe("Classifier structure and value edits on the page", () => {
  let lane: Lane;
  let tab: Tab | undefined;
  afterAll(async () => {
    editing = "label";
    await (tab?.page as unknown as Page | undefined)?.close();
    await stopStack();
  }, 120_000);

  test("pick then remove: the classifier removes the picked element and the page no longer shows it", async () => {
    lane = await startStack({}, EDITS_SOURCES);
    const served = await waitForServed(lane, 0);
    const tally = await saved(lane, "tally", [{ path: TALLY_MAIN, source: TALLY }]);
    await eligibleAt(lane, "tally", served, tally.revision.revisionId);
    tab = await openTab(browser!, lane.runtime.browserUrl);
    await embeddedPanel(tab);
    await tab.untilText("#note", "Remove me");
    // The panel on New chat selects the tally chat once its transcript shows. That chat writes the
    // program, so a page pick sent there is refused (KST_PAGE_SELECTION_OUTSIDE_CHAT); these edits go from the panel's own
    // project chat, so New chat is chosen after the selection.
    const page = tab.page as unknown as Page;
    await tab.until(
      "the panel never selected the tally chat",
      ([chat, sessions]) => {
        const id = document.querySelector(chat)?.getAttribute("data-conversation-transcript");
        return (
          id !== undefined &&
          id !== null &&
          id !== "" &&
          document.querySelector(sessions)?.getAttribute("data-helm-active-conversation") === id
        );
      },
      [TALLY_CHAT, `${PANEL} [data-helm-action="sessions"]`] as const,
      120_000,
    );
    // New is on the chat picker's search row.
    await page.locator(`${PANEL} [data-helm-action="sessions"]`).click();
    await page.locator('[data-helm-action="new-session"]').click();
    await expect
      .poll(() =>
        page
          .locator(`${PANEL} [data-helm-action="sessions"]`)
          .getAttribute("data-helm-active-conversation"),
      )
      .toBe("");
    editing = "remove";
    asked.length = 0;
    await pick(tab, "#note", 0);
    expect((await previews(tab)).map((row) => row.state)).toEqual(["live"]);
    const seq = lane.session.acceptedSnapshot().head.seq;
    const result = await classifierResult(tab, PANEL, () => sendPrompt(tab!, "remove this"));
    expect(result).toBe('Changed "Remove me" <aside> in Orders (src/orders.tsx): removed');
    // The classifier chose among the picks: the picked element's own target.
    expect(asked.find((row) => row.id === "edit-target-selected")?.criteria).toEqual(
      expect.arrayContaining([expect.stringMatching(TARGET.remove)]),
    );
    await waitForServed(lane, seq + 1);
    expect(await acceptedSource(lane, "src/orders.tsx")).not.toContain("<aside");
    await tab.until(
      "the removed element still shows",
      () => document.querySelector("#note") === null,
      null,
      120_000,
    );
    expect(await tab.text("#orders-title")).toBe("Orders");
    expect(tab.errors).toEqual([]);
  }, 600_000);

  test("pick then move: the classifier moves the picked element into another parent, the page shows it there, and the result says it starts fresh", async () => {
    editing = "move";
    asked.length = 0;
    await pick(tab!, "#tag", 0);
    const seq = lane.session.acceptedSnapshot().head.seq;
    const result = await classifierResult(tab!, PANEL, () =>
      sendPrompt(tab!, "move this into the box"),
    );
    expect(result).toBe(
      `Changed "Tag" <mark> in Orders (src/orders.tsx): moved into "Box" <section> in Orders (src/orders.tsx), at its end. ${MOVE_STARTS_FRESH}`,
    );
    expect(asked.find((row) => row.id === "edit-target-selected")?.criteria).toEqual(
      expect.arrayContaining([expect.stringMatching(TARGET.move)]),
    );
    await waitForServed(lane, seq + 1);
    expect(await acceptedSource(lane, "src/orders.tsx")).toMatch(
      /<section id="box">\s*<h2 id="box-title">\s*Box\s*<\/h2>\s*<mark id="tag">\s*Tag\s*<\/mark>\s*<\/section>/u,
    );
    await tab!.until(
      "the moved element never showed in the box",
      () =>
        document.querySelector("#box > #tag")?.textContent === "Tag" &&
        document.querySelector("#from")?.childElementCount === 0,
      null,
      120_000,
    );
    expect(tab!.errors).toEqual([]);
  }, 600_000);

  test("a start-value edit of an island on a server-owned SSR page reloads the document, and the counter starts at the new value", async () => {
    editing = "value";
    asked.length = 0;
    const page = tab!.page as unknown as Page;
    for (let click = 0; click < 3; click += 1) await page.locator("#counter").click();
    await tab!.untilText("#counter", "3");
    await keepCounter(tab!);
    const navigated = navigations(tab!);
    const seq = lane.session.acceptedSnapshot().head.seq;
    const result = await classifierResult(tab!, PANEL, () =>
      sendPrompt(tab!, "start the counter at 5"),
    );
    expect(result).toBe(
      `Changed the start value of count, setCount in Counter (src/counter.tsx) from 0 to 5. ${ESM_START}`,
    );
    await waitForServed(lane, seq + 1);
    expect(await acceptedSource(lane, "src/counter.tsx")).toContain("createSignal(5)");
    // A client-module change on a server-owned SSR document reloads it: no signal is carried, so the counter starts at 5.
    await tab!.untilText("#counter", "5", 120_000);
    await islandStartsAt(tab!, 5);
    expect(navigated).toHaveLength(1);
    expect(await sameCounter(tab!)).toBe(false);
    await embeddedPanel(tab!);
    expect(tab!.errors).toEqual([]);
  }, 600_000);

  test("a start-value edit in a program's chat resets the mounted signal to the new start", async () => {
    editing = "value";
    asked.length = 0;
    const page = tab!.page as unknown as Page;
    await tab!.untilText("#tally-count", "0", 120_000);
    for (let click = 0; click < 3; click += 1) await page.locator("#tally-count").click();
    await tab!.untilText("#tally-count", "3");
    // The page's own counter: unchanged by the program edit unless the page reloads.
    await page.locator("#counter").click();
    await tab!.untilText("#counter", "6");
    await untilComposer(tab!, TALLY_CHAT);
    const head = (await lane.programs.open("tally" as never))!.head.revisionId;
    const seq = lane.session.acceptedSnapshot().head.seq;
    const result = await classifierResult(tab!, TALLY_CHAT, () =>
      sendIn(tab!, TALLY_CHAT, "start the counter at 5"),
    );
    expect(result).toBe(
      `Changed the start value of count, setCount in Main (${TALLY_MAIN}) from 0 to 5. ${INTERPRETER_RESETS}`,
    );
    const program = (await lane.programs.open("tally" as never))!.head;
    expect(program.revisionId).not.toBe(head);
    expect(program.material.modules.find((module) => module.path === TALLY_MAIN)!.source).toContain(
      "createSignal(5)",
    );
    expect(lane.session.acceptedSnapshot().head.seq).toBe(seq);
    await tab!.untilText("#tally-count", "5", 120_000);
    expect(await tab!.text("#counter")).toBe("6");
    expect(tab!.errors).toEqual([]);
  }, 600_000);
});

describe("client-rendered delivery", () => {
  afterAll(async () => {
    editing = "label";
    await stopStack();
  }, 120_000);

  test("a start-value edit keeps the mounted ESM counter's running value in place, and a fresh mount starts at the new value", async () => {
    editing = "value";
    asked.length = 0;
    const lane = await startStack({ delivery: { ssr: false } });
    const tab = await openTab(browser!, lane.runtime.browserUrl);
    const page = tab.page as unknown as Page;
    try {
      await embeddedPanel(tab);
      await tab.untilText("#counter", "0", 120_000);
      for (let click = 0; click < 3; click += 1) await page.locator("#counter").click();
      await tab.untilText("#counter", "3");
      await keepCounter(tab);
      const navigated = navigations(tab);
      const seq = lane.session.acceptedSnapshot().head.seq;
      const result = await classifierResult(tab, PANEL, () =>
        sendPrompt(tab, "start the counter at 5"),
      );
      expect(result).toBe(
        `Changed the start value of count, setCount in Counter (src/counter.tsx) from 0 to 5. ${ESM_START}`,
      );
      await waitForServed(lane, seq + 1);
      expect(await acceptedSource(lane, "src/counter.tsx")).toContain("createSignal(5)");
      // The in-place ESM patch: the new code runs, the mounted counter keeps its node and its running value, the document stays.
      await islandStartsAt(tab, 5);
      expect(await tab.text("#counter")).toBe("3");
      expect(await sameCounter(tab)).toBe(true);
      expect(navigated).toEqual([]);
      // A fresh mount starts at the new value.
      await page.reload();
      await embeddedPanel(tab);
      await tab.untilText("#counter", "5", 120_000);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);
});

describe("Edit on a picked element", () => {
  afterAll(stopStack, 120_000);

  test("types over the text on the page: Esc restores, Enter or a press on the page saves one revision, and the application hears none of it", async () => {
    const lane = await startStack(
      {},
      {
        ...SOURCES,
        "src/orders.tsx": ORDERS.replace("<Counter />", '<button id="plain">Send it</button>'),
      },
    );
    const tab = await openTab(browser!, lane.runtime.browserUrl);
    const page = tab.page as unknown as Page;
    const edit = async (selector: string): Promise<void> => {
      await page.locator(`${PANEL} [data-helm-action="context-element"]`).click();
      await page.locator(selector).click();
      await page.locator("[data-conversation-action='edit-element']").click();
      await page.locator(`${selector}[contenteditable="plaintext-only"]`).waitFor();
      // The caret is in the text, at its end.
      expect(
        await page.evaluate((at) => {
          const selection = document.getSelection()!;
          const element = document.querySelector(at)!;
          const before = document.createRange();
          before.selectNodeContents(element);
          before.setEnd(selection.focusNode!, selection.focusOffset);
          return [
            document.activeElement === element,
            selection.isCollapsed,
            before.toString() === element.textContent,
          ];
        }, selector),
      ).toEqual([true, true, true]);
    };
    const showChat = (): Promise<void> =>
      page.evaluate(() => {
        document.dispatchEvent(new CustomEvent("host:helm-show-tab", { detail: { tab: "chat" } }));
      });
    const seq = (): number => lane.session.acceptedSnapshot().head.seq;
    try {
      await embeddedPanel(tab);
      await page.evaluate(() => {
        const heard: string[] = [];
        (globalThis as { __heard?: string[] }).__heard = heard;
        const app = document.querySelector("#shell")!;
        for (const type of ["keydown", "keyup", "input", "focusin", "focusout", "click"])
          app.addEventListener(type, () => heard.push(type));
      });
      const first = seq();
      await edit("#orders-title");
      await page.keyboard.type(" and more");
      expect(await tab.text("#orders-title")).toBe("Orders and more");
      await page.keyboard.press("Escape");
      expect(await tab.text("#orders-title")).toBe("Orders");
      expect(await page.locator("[contenteditable='plaintext-only']#orders-title").count()).toBe(0);
      expect(seq()).toBe(first);
      await showChat();
      await edit("#orders-title");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("My orders");
      await page.keyboard.press("Enter");
      await waitForServed(lane, first + 1);
      expect(await acceptedSource(lane, "src/orders.tsx")).toMatch(/>\s*My orders\s*<\/h1>/u);
      await tab.untilText("#orders-title", "My orders", 120_000);
      // A button's own Space and click stay with the text; a press on the page saves.
      await showChat();
      await edit("#plain");
      await page.keyboard.type(" now");
      expect(await tab.text("#plain")).toBe("Send it now");
      await page.locator("#orders .info-card p").first().click();
      await waitForServed(lane, first + 2);
      expect(await acceptedSource(lane, "src/orders.tsx")).toMatch(/>\s*Send it now\s*<\/button>/u);
      await tab.untilText("#plain", "Send it now", 120_000);
      expect(seq()).toBe(first + 2);
      expect(await page.evaluate(() => (globalThis as { __heard?: string[] }).__heard)).toEqual([]);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);
});

describe("Edit on a repeated element", () => {
  afterAll(stopStack, 120_000);

  test("on the interpreter, a list row is typed over after Edit definition and saves one revision", async () => {
    const lane = await startStack(
      { delivery: { ssr: false }, execution: { defaultExecutor: "interpreter" } },
      {
        ...SOURCES,
        "src/orders.tsx": `import { For } from "solid-js";

export function Orders() {
  return <ul id="orders"><For each={["a", "b"]}>{(key) => <li data-key={key}>Row</li>}</For></ul>;
}
`,
      },
    );
    const tab = await openTab(browser!, lane.runtime.browserUrl);
    const page = tab.page as unknown as Page;
    const row = "#orders [data-key='a']";
    try {
      await embeddedPanel(tab);
      const first = lane.session.acceptedSnapshot().head.seq;
      await page.locator(`${PANEL} [data-helm-action="context-element"]`).click();
      await page.locator(row).click();
      await page.locator("[data-conversation-action='edit-element']").click();
      const consent = page.locator("[data-projection-definition-button]:not([disabled])").first();
      await consent.waitFor();
      expect(await page.locator(`${row}[contenteditable]`).count()).toBe(0);
      await consent.click();
      await page.locator(`${row}[contenteditable="plaintext-only"]`).waitFor();
      // Helm's own late focus must not end it.
      await page.waitForTimeout(200);
      expect(
        await page.evaluate((at) => document.activeElement === document.querySelector(at), row),
      ).toBe(true);
      await page.keyboard.type(" one");
      await page.keyboard.press("Enter");
      await waitForServed(lane, first + 1);
      expect(await acceptedSource(lane, "src/orders.tsx")).toMatch(/>\s*Row one\s*<\/li>/u);
      await tab.untilText("#orders [data-key='b']", "Row one", 120_000);
      expect(lane.session.acceptedSnapshot().head.seq).toBe(first + 1);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);
});

describe("The drag handle of Edit", () => {
  afterAll(stopStack, 120_000);

  test("on the interpreter, a drag from it saves one move and it follows the element; a refused place and Esc save nothing", async () => {
    const lane = await startStack(
      { delivery: { ssr: false }, execution: { defaultExecutor: "interpreter" } },
      {
        ...SOURCES,
        "src/orders.tsx": `export function Orders() {
  return <section id="orders" style={{ padding: "40px" }}><p id="one">One</p><p id="two">Two</p><p id="three">Three</p></section>;
}
`,
      },
    );
    const tab = await openTab(browser!, lane.runtime.browserUrl);
    const page = tab.page as unknown as Page;
    const grip = page.locator("[data-projection-page-handle]");
    const order = (): Promise<string[]> =>
      page.evaluate(() => [...document.querySelectorAll("#orders > p")].map((node) => node.id));
    const middle = async (selector: string): Promise<{ x: number; y: number; height: number }> => {
      const box = (await page.locator(selector).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, height: box.height };
    };
    const beside = async (selector: string): Promise<number> =>
      Math.abs((await middle("[data-projection-page-handle]")).y - (await middle(selector)).y);
    const press = async (): Promise<void> => {
      const from = await middle("[data-projection-page-handle]");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
    };
    const label = (text: string) =>
      page.locator('[data-helm-element-picker="drag"]').getByText(text, { exact: false });
    try {
      await embeddedPanel(tab);
      const first = lane.session.acceptedSnapshot().head.seq;
      await page.locator(`${PANEL} [data-helm-action="context-element"]`).click();
      await page.locator("#three").click();
      await page.locator("[data-conversation-action='edit-element']").click();
      await page.locator('#three[contenteditable="plaintext-only"]').waitFor();
      await grip.waitFor();
      expect(await beside("#three")).toBeLessThan(10);
      await page.evaluate(() => {
        const heard: string[] = [];
        (globalThis as { __heard?: string[] }).__heard = heard;
        for (const type of [
          "pointerdown",
          "pointerup",
          "mousedown",
          "mouseup",
          "click",
          "focusin",
          "focusout",
        ])
          document.addEventListener(type, () => heard.push(type));
        // Moves off the handle before a press are the application's.
        for (const type of ["pointermove", "mousemove", "keyup"])
          document.addEventListener(type, () => {
            if ((globalThis as { __pressed?: boolean }).__pressed === true) heard.push(type);
          });
      });
      const pressed = (on: boolean): Promise<void> =>
        page.evaluate((value) => {
          (globalThis as { __pressed?: boolean }).__pressed = value;
        }, on);
      const one = await middle("#one");

      // A paragraph goes into no paragraph.
      await press();
      await pressed(true);
      expect(await page.locator("[contenteditable]#three").count()).toBe(0);
      await page.mouse.move(one.x, one.y, { steps: 5 });
      await label("HTML does not allow it there").waitFor();
      await page.mouse.up();
      await pressed(false);
      await page.locator("[data-projection-structure-drag-notice]").waitFor();

      // Esc, then the release over an element of the application.
      await press();
      await pressed(true);
      await page.mouse.move(one.x, one.y - one.height / 2 + 1, { steps: 5 });
      await label("Before <p>").waitFor();
      await page.keyboard.press("Escape");
      await page.mouse.move(one.x, one.y, { steps: 3 });
      await page.mouse.up();
      await pressed(false);
      expect(await grip.isVisible()).toBe(true);
      expect(await order()).toEqual(["one", "two", "three"]);
      expect(lane.session.acceptedSnapshot().head.seq).toBe(first);

      await press();
      await pressed(true);
      await page.mouse.move(one.x, one.y - one.height / 2 + 1, { steps: 5 });
      await label("Before <p>").waitFor();
      await page.mouse.up();
      await pressed(false);
      await waitForServed(lane, first + 1);
      await tab.until(
        "the page never showed the move",
        () => document.querySelector("#orders > p")?.id === "three",
        undefined,
        120_000,
      );
      expect(await order()).toEqual(["three", "one", "two"]);
      expect(await acceptedSource(lane, "src/orders.tsx")).toMatch(/Three[^]*One[^]*Two/u);
      expect(lane.session.acceptedSnapshot().head.seq).toBe(first + 1);
      expect(await page.evaluate(() => (globalThis as { __heard?: string[] }).__heard)).toEqual([]);
      // Beside the moved element's new node.
      await grip.waitFor();
      await expect.poll(() => beside("#three"), { timeout: 30_000 }).toBeLessThan(10);
      await page.keyboard.press("Escape");
      await grip.waitFor({ state: "hidden" });

      // An Edit right after a drop waits for the move's release.
      const pickEdit = async (selector: string): Promise<void> => {
        await page.evaluate(() => {
          document.dispatchEvent(
            new CustomEvent("host:helm-show-tab", { detail: { tab: "chat" } }),
          );
        });
        await page.locator(`${PANEL} [data-helm-action="context-element"]`).click();
        await page.locator(selector).click();
        await page.locator("[data-conversation-action='edit-element']").click();
      };
      await pickEdit("#two");
      await page.locator('#two[contenteditable="plaintext-only"]').waitFor();
      await grip.waitFor();
      const top = await middle("#three");
      await press();
      await page.mouse.move(top.x, top.y - top.height / 2 + 1, { steps: 5 });
      await label("Before <p>").waitFor();
      await page.mouse.up();
      await pickEdit("#one");
      await page.locator('#one[contenteditable="plaintext-only"]').waitFor();
      await waitForServed(lane, first + 2);
      expect(await order()).toEqual(["two", "three", "one"]);
      await page.keyboard.press("Escape");
      expect(lane.session.acceptedSnapshot().head.seq).toBe(first + 2);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);
});

describe("Edit on client-rendered ESM", () => {
  afterAll(stopStack, 120_000);

  test("a saved text stays when its selection is left at once, and the handle hides with its element in a scroll container", async () => {
    const lane = await startStack(
      { delivery: { ssr: false } },
      {
        ...SOURCES,
        "src/orders.tsx": `export function Orders() {
  return (
    <section id="orders">
      <h1 id="title">Title</h1>
      <p id="turned" style={{ transform: "rotate(20deg)", width: "300px" }}>Turned</p>
      <div id="box" style={{ height: "80px", "overflow-y": "auto" }}>
        <p id="first">First</p>
        <p id="second">Second</p>
        <div style={{ height: "600px" }} />
      </div>
    </section>
  );
}
`,
      },
    );
    const tab = await openTab(browser!, lane.runtime.browserUrl);
    const page = tab.page as unknown as Page;
    const edit = async (selector: string): Promise<void> => {
      await page.evaluate(() => {
        document.dispatchEvent(new CustomEvent("host:helm-show-tab", { detail: { tab: "chat" } }));
      });
      await page.locator(`${PANEL} [data-helm-action="context-element"]`).click();
      await page.locator(selector).click();
      await page.locator("[data-conversation-action='edit-element']").click();
      await page.locator(`${selector}[contenteditable="plaintext-only"]`).waitFor();
    };
    try {
      await embeddedPanel(tab);
      const first = lane.session.acceptedSnapshot().head.seq;
      await edit("#title");
      await page.keyboard.type(" y");
      await page.locator('[data-projection-structure-row][aria-selected="false"]').first().click();
      await waitForServed(lane, first + 1);
      expect(await acceptedSource(lane, "src/orders.tsx")).toMatch(/>\s*Title y\s*<\/h1>/u);
      // The old text came back 130 to 200 ms after the reply.
      await page.waitForTimeout(1_500);
      expect(await tab.text("#title")).toBe("Title y");
      await edit("#first");
      await page.keyboard.press("Escape");
      const handle = page.locator("[data-projection-page-handle]");
      await handle.waitFor({ state: "visible" });
      const scroll = (top: number): Promise<void> =>
        page.evaluate((at) => {
          document.querySelector("#box")!.scrollTop = at;
        }, top);
      await scroll(300);
      await handle.waitFor({ state: "hidden" });
      await scroll(0);
      await handle.waitFor({ state: "visible" });
      // A transform is no clip.
      await edit("#turned");
      await page.keyboard.press("Escape");
      await handle.waitFor({ state: "visible" });
      expect(lane.session.acceptedSnapshot().head.seq).toBe(first + 1);
      expect(tab.errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 600_000);
});

describe("Edit while a save is on its way", () => {
  afterEach(stopStack, 120_000);

  test.each(["interpreter", "esm"] as const)(
    "on the %s, an Edit made before or while the previous one's release arrives starts by itself on the picked element",
    async (executor) => {
      const lane = await startStack(
        { delivery: { ssr: false }, execution: { defaultExecutor: executor } },
        {
          ...SOURCES,
          "src/orders.tsx": ORDERS.replace("<Counter />", '<button id="plain">Send it</button>'),
        },
      );
      const tab = await openTab(browser!, lane.runtime.browserUrl);
      const page = tab.page as unknown as Page;
      const pickEdit = async (selector: string): Promise<void> => {
        await page.evaluate(() => {
          document.dispatchEvent(
            new CustomEvent("host:helm-show-tab", { detail: { tab: "chat" } }),
          );
        });
        await page.locator(`${PANEL} [data-helm-action="context-element"]`).click();
        await page.locator(selector).click();
        await page.locator("[data-conversation-action='edit-element']").click();
      };
      try {
        await embeddedPanel(tab);
        const first = lane.session.acceptedSnapshot().head.seq;
        await pickEdit("#orders-title");
        await page.locator('#orders-title[contenteditable="plaintext-only"]').waitFor();
        await page.keyboard.type(" and more");
        await page.keyboard.press("Enter");
        // Right after it: the release is on its way or has just replaced the page's nodes.
        await pickEdit("#plain");
        await page.locator('#plain[contenteditable="plaintext-only"]').waitFor();
        // Before it: the write is held until Edit has been chosen on the node the page has now.
        let go!: () => void;
        const chosen = new Promise<void>((resolve) => {
          go = resolve;
        });
        await page.route("**/__karst/application/write", async (route) => {
          await chosen;
          await route.continue();
        });
        await page.keyboard.type(" now");
        await page.keyboard.press("Enter");
        const before = await page.evaluateHandle(() => document.querySelector("#orders-title"));
        await pickEdit("#orders-title");
        await page.getByText("Waiting for the page to update").waitFor();
        expect(await page.locator("#orders-title[contenteditable]").count()).toBe(0);
        go();
        await page.locator('#orders-title[contenteditable="plaintext-only"]').waitFor();
        expect(await before.evaluate((node) => node?.isConnected)).toBe(executor === "esm");
        await page.keyboard.type("!");
        await page.keyboard.press("Enter");
        await waitForServed(lane, first + 3);
        const source = await acceptedSource(lane, "src/orders.tsx");
        expect(source).toMatch(/>\s*Orders and more!\s*<\/h1>/u);
        expect(source).toMatch(/>\s*Send it now\s*<\/button>/u);
        await tab.untilText("#orders-title", "Orders and more!", 120_000);
        expect(lane.session.acceptedSnapshot().head.seq).toBe(first + 3);
        expect(tab.errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
    600_000,
  );
});

describe("execution.runtimeTracking: false", () => {
  test("no evidence or registration reaches the page, a pick reports tracking-off, and classifier targets from project source", async () => {
    asked.length = 0;
    const lane = await startStack({ execution: { runtimeTracking: false } });
    const html = await (await fetch(lane.runtime.browserUrl)).text();
    expect(html).toContain("<h3");
    expect(html).not.toContain("data-tro");
    const tab = await openTab(browser!, lane.runtime.browserUrl);
    const page = tab.page as unknown as Page;
    await embeddedPanel(tab);
    await page.locator("#counter").click();
    await tab.untilText("#counter", "1");
    // The island's compiled code registers nothing: no tracking table is emitted.
    const island = await islandScripts(tab);
    expect(island.length).toBeGreaterThan(0);
    expect(island.filter((body) => body.includes("_$track("))).toEqual([]);
    const seen = await observed(tab, [CARD_HEADINGS, "#counter"], true);
    expect({
      tracking: seen.tracking,
      attributes: seen.attributes,
      instances: seen.instances,
    }).toEqual({ tracking: false, attributes: 0, instances: [] });
    for (const row of Object.values(seen.nodes))
      expect(row).toEqual({ kind: "unavailable", reason: "tracking-off" });

    // A pick is page-context-free: no source; Send still carries route, title and the pick.
    await pick(tab, CARD_HEADINGS, 1);
    expect(await previews(tab)).toEqual([
      { state: "live", text: expect.stringContaining("Source unavailable (tracking-off)") },
    ]);
    const sent = await recordCommands(tab, false);
    const seq = lane.session.acceptedSnapshot().head.seq;
    await sendPrompt(tab, OFF_MESSAGE);
    // No page tier narrows the two <InfoCard> uses and the request's words do not tell them apart:
    // The classifier's choice is the user's look-alike form; the user switches on the Customers card.
    const form = `${PANEL} [data-classifier-question][data-classifier-open] [data-classifier-form-turn]`;
    await tab.until(
      "the look-alike form never opened",
      (at) => document.querySelector(`${at} form`) !== null,
      form,
      180_000,
    );
    await page
      .locator(form)
      .locator("label")
      .filter({ hasText: /the 2nd of 2 alike/u })
      .click();
    await page.locator(form).getByRole("button", { name: "Submit", exact: true }).click();
    await classifierDone(tab);
    await waitForServed(lane, seq + 1);
    const snapshot = sent.find((body) => body.command?.type === "prompt")!.command
      .pageContext as Json;
    expect({
      route: snapshot.route,
      tracking: snapshot.tracking,
      elements: snapshot.elements ?? [],
      instances: snapshot.instances ?? [],
    }).toEqual({ route: "/", tracking: false, elements: [], instances: [] });
    expect((snapshot.selections as Json[]).map((row) => [row.text, row.resolution])).toEqual([
      ["Customers", { kind: "unavailable", reason: "tracking-off" }],
    ]);
    // No page tier: the classifier chose among project-wide source candidates.
    expect(asked.map((row) => row.id)).not.toContain("edit-target-selected");
    expect(asked.map((row) => row.id)).not.toContain("edit-target-on-page");
    expect(asked.find((row) => row.id === "edit-target")?.criteria).toEqual(
      expect.arrayContaining([expect.stringMatching(CUSTOMERS_CARD)]),
    );
    const orders = await acceptedSource(lane, "src/orders.tsx");
    expect(orders).toContain('<InfoCard title="Orders" />');
    expect(orders).toContain('<InfoCard title="Clients" />');
    expect(tab.errors).toEqual([]);
    await page.close();
  }, 600_000);
});
