/**
 * Program Helm journeys: Helm workspace and the application
 * mount of one program in a client-rendered project, through the real project service
 * (accepted history, program store, reconciler, activation owner, host child, gateway, generation
 * runner, Helm session set), the real Helm and `karst/programs` in the
 * installed `karst` package, the pinned Pi with its Karst MCP extension on a scripted
 * Responses provider, and headless Chrome.
 *
 * Generation is scripted: Pi's model is `startConversationProvider`, so each tool call is fixed
 * and nothing depends on model quality. Source edits go through the authoring engine; direct
 * program saves and exact qualified source previews through the service.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { appendFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { Page } from "playwright";
import { compile } from "tailwindcss";
import { virtualTailwindLoadStylesheet } from "../../style-engine/test/support/virtual-tailwind-loader";

import { assembleProgram, installedProgramDependencies } from "../src/program-assembly.js";
import {
  browserClient,
  lifecycleFixture,
  startRuntime,
  cleanupLifecycle,
  eligibleAt,
  saved,
  submitSource,
  waitForServed,
} from "./helpers/program-lifecycle.js";
import {
  assertProvider,
  chromium,
  cleanupSurfaces,
  deferred,
  embeddedPanel,
  ensureConversation,
  failFastOn,
  openTab,
  pagePost,
  poll,
  sendPrompt,
  startConversationProvider,
  startSurfacesRuntime,
  surfacesFixture,
  toolMount,
  toolPanel,
  untilReply,
  type ConversationProvider,
  type PwBrowser,
} from "./helpers/program-surfaces.js";

let browser: PwBrowser;
const pages: Awaited<ReturnType<PwBrowser["newPage"]>>[] = [];
let provider: ConversationProvider | undefined;
let closeRuntime: (() => Promise<void>) | undefined;
beforeAll(async () => {
  const shared = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  browser = {
    async newPage() {
      const page = await shared.newPage();
      pages.push(page);
      return page;
    },
    close: () => shared.close(),
  };
});
afterAll(async () => {
  await browser?.close();
}, 120_000);
// Each journey needs fresh project history and a distinct client/SSR delivery configuration.
afterEach(async () => {
  await Promise.all(pages.splice(0).map((page) => page.close()));
  await cleanupLifecycle();
  await closeRuntime?.();
  closeRuntime = undefined;
  await provider?.close();
  provider = undefined;
  await cleanupSurfaces();
}, 120_000);

// ---- sources ----

// Browser-global status probes belong to these compiled fixture applications.
const APP = `"use esm";
import { createSignal, Show } from "solid-js";
import { Program } from "karst/programs";

type Status = { readonly phase: string };
const record = globalThis as unknown as { __appStatus?: Status[] };

export default function App() {
  const [mounted, setMounted] = createSignal(false);
  return (
    <main>
      <h1 id="app-title">Orders</h1>
      <button id="app-mount-toggle" onClick={() => setMounted(!mounted())}>toggle</button>
      <section id="app-mount">
        <Show when={mounted()}>
          <Program id="orders" fallback={<p id="app-mount-fallback">loading</p>}
            onStatus={(status: Status) => { const log = record.__appStatus ?? []; record.__appStatus = log; log.push(status); }} />
        </Show>
      </section>
    </main>
  );
}
`;
const ORDERS_MODULE = `export interface Order { readonly id: string; readonly total: number }
export const FIRST_ORDER: Order = { id: "o1", total: 12 };
export const ORDERS: readonly Order[] = [FIRST_ORDER, { id: "o2", total: 30 }];
export function orderLabel(order: Order): string { return order.id + ":" + String(order.total); }
`;
/** The roster export `Badge` with its own signal; `present: false` renames it away. */
const SHARED = (present = true) => `import { createSignal } from "solid-js";
export function ${present ? "Badge" : "Tag"}(props: { label: string }) {
  const [n, setN] = createSignal(0);
  return <b data-o="badge"><span data-o="badge-text">{props.label}</span><button data-o="badge-inc" onClick={() => setN(n() + 1)}>{n()}</button></b>;
}
`;

const ORDERS_MAIN = "karst-programs/orders/Main.tsx";
/** The one declaration updates change: `text` labels it; `second` names its second signal. */
const PANEL = (text: string, second: string) => `function Panel() {
  const [count, setCount] = createSignal(0);
  const [${second}, set${second}] = createSignal("${second}-initial");
  return (
    <div data-o="panel">
      <span data-o="text">${text}</span>
      <button data-o="inc" onClick={() => setCount(count() + 1)}>{count()}</button>
      <span data-o="second">{${second}()}</span>
      <button data-o="second-set" onClick={() => set${second}("${second}-set")}>set</button>
    </div>
  );
}`;
/** The order-inspection tool: application exports, a new server query, local state. */
const ORDERS_TOOL = (
  text: string,
  second: string,
  options: { badge?: boolean } = {},
) => `import { createSignal } from "solid-js";
${options.badge === false ? "" : 'import { Badge } from "../../src/shared";\n'}import { FIRST_ORDER, orderLabel } from "../../src/orders";

export async function inspectOrder(id: string) { "use server"; return "inspected:" + id; }

function Keep() {
  const [k, setK] = createSignal(0, { equals: false });
  return <p data-o="keep"><button data-o="keep-inc" onClick={() => setK(k() + 1)}>{k()}</button></p>;
}

${PANEL(text, second)}

export default function Main() {
  const [reply, setReply] = createSignal("");
  let calls = 0;
  return (
    <div data-o="root">
      ${options.badge === false ? '<i data-o="badge">none</i>' : '<Badge label="orders" />'}
      <span data-o="first">{orderLabel(FIRST_ORDER)}</span>
      <input data-o="input" />
      <button data-o="call" onClick={() => { const call = ++calls; inspectOrder(FIRST_ORDER.id).then((value) => setReply(value + ":" + call)); }}>inspect</button>
      <span data-o="reply">{reply()}</span>
      <Panel />
      <Keep />
    </div>
  );
}
`;

const CREATE_PROMPT = "Build an order inspection tool that inspects an order on the server.";
const REPAIR_PROMPT = "Repair request for program orders.";

const at = (programId: string, part: string) => `${toolMount(programId)} [data-o="${part}"]`;
const appAt = (part: string) => `#app-mount [data-o="${part}"]`;
const action = (programId: string, name: string) =>
  `${toolPanel(programId)} [data-helm-action="${name}"]`;

let lastResult: unknown;

/** `U4_TIMINGS=<file>` appends each journey's per-row durations there (plan evidence). */
function recordTimings(journey: string, timings: Readonly<Record<string, number>>): void {
  const file = process.env.U4_TIMINGS;
  if (file !== undefined) appendFileSync(file, `${JSON.stringify({ journey, timings })}\n`);
}
const resultIs = (kind: string) => (result: Readonly<Record<string, unknown>>) => {
  lastResult = result;
  expect(result).toMatchObject({
    status: kind,
    target: { kind: "program", programId: "orders" },
  });
};

/** Every text the tool's `Panel` showed in this tab, including live preview delivery. */
function recordPanelTexts() {
  const seen = new Set<string>();
  (globalThis as unknown as { __panelTexts: Set<string> }).__panelTexts = seen;
  new MutationObserver(() => {
    for (const element of document.querySelectorAll(
      '[data-helm-workspace-tool-mount] [data-o="text"]',
    )) {
      if (element.textContent !== null) seen.add(element.textContent);
    }
  }).observe(document, { childList: true, subtree: true, characterData: true });
}

it("creates an order tool from chat, updates it in place, streams to a mid-stream joiner, breaks compatibility and repairs it after the requesting tab closed", async () => {
  let repairSource = "";
  const repairHold = deferred();
  const repairHeld = deferred();
  provider = await startConversationProvider([
    {
      prompt: CREATE_PROMPT,
      steps: [
        {
          kind: "call",
          name: "source_edit",
          expectResult: resultIs("saved"),
          arguments: {
            target: { kind: "program", programId: "orders" },
            basis: { kind: "program", intent: "create", head: null },
            files: [{ kind: "write", path: ORDERS_MAIN, source: ORDERS_TOOL("v1", "label") }],
          },
        },
        { kind: "text", chunks: ["Saved ", "the orders ", "tool."] },
      ],
    },
    {
      // The helm-repair run's program conversation: held until the requesting tab has closed.
      prompt: REPAIR_PROMPT,
      steps: [
        {
          kind: "call",
          name: "source_edit",
          hold: repairHold,
          held: repairHeld,
          get arguments() {
            return {
              files: [
                {
                  kind: "replace",
                  path: ORDERS_MAIN,
                  replacements: [
                    {
                      oldText: repairSource,
                      newText: ORDERS_TOOL("v5", "caption", { badge: false }),
                    },
                  ],
                },
              ],
            };
          },
          expectResult: (result) => {
            lastResult = result;
            expect(result.status, JSON.stringify(result)).toBe("saved");
          },
        },
        { kind: "text", chunks: ["Repaired."] },
      ],
    },
  ]);
  failFastOn(() =>
    provider?.failure === undefined
      ? undefined
      : new Error(`${provider.failure.message}; last tool result ${JSON.stringify(lastResult)}`),
  );
  const fixture = await surfacesFixture(
    {
      "src/app.tsx": APP,
      "src/orders.ts": ORDERS_MODULE,
      "src/shared.tsx": SHARED(),
    },
    { agent: { protocols: ["source-edit"] } },
  );
  const started = await startSurfacesRuntime(fixture, provider);
  closeRuntime = started.close;
  const lane = started.lane;
  await waitForServed(lane, 0);

  const a = await openTab(browser, lane.runtime.browserUrl, recordPanelTexts);
  await a.untilText("#app-title", "Orders");
  await embeddedPanel(a);
  const timings: Record<string, number> = {};
  let mark = Date.now();
  const lap = (row: string) => {
    timings[row] = Date.now() - mark;
    mark = Date.now();
  };

  // ---- Row "helm asks for an order-inspection tool with a new server query" ----
  // The attached agent creates the program through standard target Source Edit; the tab saw the
  // create run in its selected conversation, so the tool opens in the workspace by itself.
  await ensureConversation(a);
  await sendPrompt(a, CREATE_PROMPT);
  await untilReply(a, "Saved the orders tool.");
  await a.untilText(at("orders", "first"), "o1:12", 120_000);
  const openTool =
    '[data-activity-card] [data-helm-program-save="orders"] [data-helm-action="open-tool"]';
  expect(await a.exists(openTool)).toBe(true);
  // The tool is open on the Other tab; the turn card's Open tool shows it there.
  await a.page.locator(openTool).click();
  const h1 = (await lane.programs.open("orders"))!.head.revisionId;
  await a.untilStatus("orders", "running", "running");
  expect((await a.status("orders", "head"))!.text).toContain(h1);
  expect((await a.status("orders", "running"))!.text).toContain(h1);
  // The new server query runs on the host.
  await a.page.locator(at("orders", "call")).click();
  await a.untilText(at("orders", "reply"), "inspected:o1:1");
  // Local state: Panel's count and second signal, Keep's count, a typed input.
  for (let i = 0; i < 3; i += 1) await a.page.locator(at("orders", "inc")).click();
  await a.page.locator(at("orders", "keep-inc")).click();
  await a.page.locator(at("orders", "second-set")).click();
  await a.page.focus(at("orders", "input"));
  await a.page.keyboard.type("typed");
  const NODES = [at("orders", "root"), at("orders", "panel"), at("orders", "keep")];
  /** An update re-runs only the changed `Panel`: the root and `Keep` keep their nodes. */
  const KEPT = [at("orders", "root"), at("orders", "keep")];
  await a.mark(NODES);
  const toolState = () =>
    a.page.evaluate(
      (mount) => ({
        count: document.querySelector(`${mount} [data-o="inc"]`)?.textContent,
        keep: document.querySelector(`${mount} [data-o="keep-inc"]`)?.textContent,
        second: document.querySelector(`${mount} [data-o="second"]`)?.textContent,
        input: (document.querySelector(`${mount} [data-o="input"]`) as HTMLInputElement | null)
          ?.value,
      }),
      toolMount("orders"),
    );
  expect(await toolState()).toEqual({ count: "3", keep: "1", second: "label-set", input: "typed" });
  lap("helm-tool");

  // ---- Row "saved update succeeds" ----
  // In place: Keep and the root keep their nodes; `count` keeps its value; the renamed signal
  // starts fresh and the status names it; saved and running both read the new revision.
  const h2 = (
    await saved(lane, "orders", [{ path: ORDERS_MAIN, source: ORDERS_TOOL("v2", "caption") }], h1)
  ).revision.revisionId;
  await a.untilText(at("orders", "text"), "v2");
  await a.until(
    "running never reached the update",
    ([field, revision]) => document.querySelector(field)?.textContent?.includes(revision) === true,
    [`${toolPanel("orders")} [data-program-status-field="running"]`, h2] as const,
  );
  expect(await a.marked(KEPT)).toEqual(KEPT);
  expect(await toolState()).toEqual({
    count: "3",
    keep: "1",
    second: "caption-initial",
    input: "typed",
  });
  expect((await a.status("orders", "head"))!.text).toContain(h2);
  expect(await a.status("orders", "reset")).toEqual({
    state: "reset",
    text: expect.stringMatching(/reset: .*#Panel:.*caption/u),
  });
  expect(await a.status("orders", "error")).toBeNull();
  lap("saved-update");

  // ---- Row "tool open while its generation streams" ----
  // A second tab opens the same tool from the program list. Both current browsers receive the
  // qualified preview; cancellation restores each browser's saved state and DOM.
  const b = await openTab(browser, lane.runtime.browserUrl, recordPanelTexts);
  await embeddedPanel(b);
  await b.page.locator('[data-helm-tab="programs"]').click();
  await b.page.locator('[data-helm-program="orders"] [data-helm-action="open-program"]').click();
  await b.untilText(at("orders", "text"), "v2");
  const requester = await a.clientId();
  expect(requester).not.toBeNull();
  expect(await b.clientId()).not.toBe(requester);
  const assembled = await assembleProgram(
    {
      programId: "orders",
      files: [{ path: ORDERS_MAIN, source: ORDERS_TOOL("streamed", "caption") }],
      selector: {
        acceptedRevisionId: lane.history.accepted()!.acceptedRevisionId,
        acceptedRecordId: lane.history.accepted()!.acceptedRecordId,
      },
    },
    {
      records: {
        program: { readCatalogRecords: async () => new Map() },
        project: { readCatalogRecords: () => new Map() },
      },
      history: lane.history,
      dependencies: installedProgramDependencies(fixture.installed),
    },
  );
  if (!assembled.ok) throw new Error(JSON.stringify(assembled));
  const begun = await lane.owner.streams.begin({ programId: "orders", expectedHead: h2 });
  if (!begun.ok) throw new Error(JSON.stringify(begun));
  type AppStatus = {
    readonly phase: string;
    readonly runningRevision: string | null;
    readonly streaming: boolean;
    readonly error:
      | readonly {
          readonly code: string;
          readonly repair: { readonly params?: Record<string, unknown> };
        }[]
      | null;
  };
  const appStatuses = (tab: typeof a) =>
    tab.page.evaluate(
      () =>
        ((globalThis as unknown as { __appStatus?: unknown[] }).__appStatus ?? []) as AppStatus[],
    );
  let joined: typeof a | undefined;
  try {
    const result = await lane.owner.streams.candidate({
      streamId: begun.streamId,
      material: assembled.material,
    });
    expect(result).toMatchObject({ ok: true, kind: "applied" });
    await a.untilText(at("orders", "text"), "streamed");
    await a.untilStatus("orders", "running", "streaming");
    expect((await a.status("orders", "head"))!.text).toContain(h2);
    expect(await a.marked(KEPT)).toEqual(KEPT);
    expect(await toolState()).toEqual({
      count: "3",
      keep: "1",
      second: "caption-initial",
      input: "typed",
    });
    await b.untilText(at("orders", "text"), "streamed");
    await b.untilStatus("orders", "running", "streaming");
    // A page that joins mid-stream mounts the saved head first, then receives the stream.
    joined = await openTab(browser, lane.runtime.browserUrl);
    await joined.untilText("#app-title", "Orders");
    await joined.page.locator("#app-mount-toggle").click();
    await joined.untilText(appAt("text"), "streamed");
    const joinedStatuses = await poll(
      "the joined mount reports the stream",
      () => appStatuses(joined!),
      (rows) => rows.some((row) => row.streaming),
    );
    const savedAt = joinedStatuses.findIndex((row) => row.runningRevision === h2 && !row.streaming);
    expect(savedAt, JSON.stringify(joinedStatuses)).toBeGreaterThanOrEqual(0);
    expect(joinedStatuses.findIndex((row) => row.streaming)).toBeGreaterThan(savedAt);
  } finally {
    expect(
      await lane.owner.streams.end({ streamId: begun.streamId, outcome: "abandoned" }),
    ).toMatchObject({ ok: true });
  }

  await a.untilText(at("orders", "text"), "v2");
  await a.untilStatus("orders", "running", "running");
  expect((await a.status("orders", "running"))!.text).toContain(h2);
  expect(await a.marked(KEPT)).toEqual(KEPT);
  expect((await toolState()).count).toBe("3");
  await b.untilText(at("orders", "text"), "v2");
  expect(
    await b.page.evaluate(() => [
      ...(globalThis as unknown as { __panelTexts: Set<string> }).__panelTexts,
    ]),
  ).toContain("streamed");
  await joined!.untilText(appAt("text"), "v2");
  await poll(
    "the joined mount returns to the saved head",
    () => appStatuses(joined!),
    (rows) => rows.at(-1)?.streaming === false && rows.at(-1)?.runningRevision === h2,
  );
  await joined!.page.close();
  lap("stream");

  // ---- Row "same program opened twice; source compatibility later breaks" ----
  // The application mounts the program too.
  await a.page.locator("#app-mount-toggle").click();
  await a.untilText(appAt("first"), "o1:12");
  await a.untilText(appAt("text"), "v2");
  // Mounts follow source updates before requalification. Renaming `Badge`
  // away is contained by its native slot; post-reveal rebind refuses the program's missing import
  // and stops its mounts. Each surface offers exactly one explicit Repair
  // (the application's notice, the workspace control; the workspace mount's own notice offers
  // none). Nothing repairs by itself.
  const broken = await submitSource(lane, "compatibility-break", {
    "src/shared.tsx": SHARED(false),
  });
  await a.until(
    "the application mount never stopped",
    () => document.querySelector("#app-mount [data-program-stopped]") !== null,
    undefined,
    120_000,
  );
  await a.untilStatus("orders", "running", "stopped");
  expect(
    await a.page.evaluate(() =>
      document
        .querySelector("#app-mount [data-program-stopped]")!
        .getAttribute("data-program-stopped"),
    ),
  ).toContain("KST_PROGRAM_SUSPENDED");
  expect((await a.status("orders", "error"))!.text).toContain("KST_PROGRAM_SUSPENDED");
  expect(await a.count("#app-mount [data-program-repair]")).toBe(1);
  expect(await a.count(`${toolMount("orders")} [data-program-repair]`)).toBe(0);
  expect(await a.count(action("orders", "repair-program"))).toBe(1);
  await b.untilStatus("orders", "running", "stopped");
  expect(await b.count(action("orders", "repair-program"))).toBe(1);
  // The stopped mount reports the suspension and its unresolved import.
  const stopped = await poll(
    "the application mount reports its stop",
    () => appStatuses(a),
    (rows) => rows.at(-1)?.phase === "stopped",
  );
  expect(stopped.at(-1)!.error).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "KST_PROGRAM_SUSPENDED" }),
      expect.objectContaining({ code: "KST_UNRESOLVED_IMPORT" }),
    ]),
  );
  // Rebind already qualified and suspended the program at the breaking revision, before a fresh
  // open requests activation. Status reads do not trigger qualification.
  await expect
    .poll(async () => (await lane.reconciler.status("orders"))?.eligibility, { timeout: 30_000 })
    .toBe("suspended");
  await expect
    .poll(async () => (await lane.reconciler.status("orders"))?.selector?.acceptedRecordId)
    .toBe(broken.acceptedRecordId);
  expect((await lane.reconciler.status("orders"))?.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "KST_PROGRAM_SUSPENDED" }),
      expect.objectContaining({ code: "KST_UNRESOLVED_IMPORT" }),
    ]),
  );
  const client = await browserClient(lane.runtime.browserUrl);
  const refusedOpen = await client.open("orders");
  expect(refusedOpen.status).toBe(409);
  // No run started without a click.
  expect(
    (await pagePost(a, "/__karst/program/generation", { programId: "orders" })).body.run,
  ).toBeNull();
  lap("compatibility-break");

  // ---- Row "tab closes during generation, then reopens" ----
  // The second tab's Repair starts an helm-repair run. The tab closes while Pi's
  // submission is held; the run continues service-side and saves h3 (no `Badge`), which reopens
  // both mounts in the first tab. A reopened tab discovers the saved result from the list.
  repairSource = (await lane.programs.open("orders"))!.head.material.modules.find(
    (module) => module.path === ORDERS_MAIN,
  )!.source;
  await b.page.locator(action("orders", "repair-program")).click();
  await repairHeld.promise;
  const running = (await pagePost(a, "/__karst/program/generation", { programId: "orders" })).body;
  expect(running.run).toMatchObject({ origin: "helm-repair", status: "running", expectedHead: h2 });
  await b.page.close();
  repairHold.resolve();
  const settled = await poll(
    "the repair run saves",
    async () => {
      assertProvider(provider!);
      return (await pagePost(a, "/__karst/program/generation", { programId: "orders" })).body;
    },
    (body) => body.run?.runId === running.run.runId && body.run.status !== "running",
    120_000,
  );
  expect(
    settled.run,
    JSON.stringify({
      settled,
      requests: provider!.requests,
      failure: provider!.failure?.message,
      lastResult,
    }),
  ).toMatchObject({ status: "settled" });
  const h3 = settled.head as string;
  expect(settled.run.settledRevisionId).toBe(h3);
  await eligibleAt(lane, "orders", await waitForServed(lane, 1), h3);
  // A new saved revision reopens both stopped mounts (head following).
  await a.untilText(appAt("badge"), "none", 120_000);
  await a.untilText(at("orders", "badge"), "none", 120_000);
  await a.untilStatus("orders", "running", "running");
  expect(await a.count("#app-mount [data-program-stopped]")).toBe(0);
  const reopened = await openTab(browser, lane.runtime.browserUrl);
  await embeddedPanel(reopened);
  await reopened.page.locator('[data-helm-tab="programs"]').click();
  await reopened.page
    .locator('[data-helm-program="orders"] [data-helm-action="open-program"]')
    .click();
  await reopened.untilText(at("orders", "badge"), "none");
  await reopened.untilStatus("orders", "generation", "settled");
  expect((await reopened.status("orders", "generation"))!.text).toContain(h3);
  expect((await reopened.status("orders", "head"))!.text).toContain(h3);
  expect(await reopened.count(action("orders", "cancel-run"))).toBe(0);
  lap("tab-close-reopen");

  assertProvider(provider);
  expect(a.errors).toEqual([]);
  recordTimings("assistant", timings);
}, 900_000);

// ---- the SSR application journey ----

const SALES_PROMPT = "Show a sales breakdown by region with a server function.";
const SALES_UPDATE_PROMPT = "Label the sales breakdown as the second version.";

/** The application's cart store and the function that changes it. */
const SSR_CART = `import { createStore } from "solid-js";
export const [cart, setCart] = createStore<{ items: string[] }>({ items: [] });
export function addToCart(item: string) { setCart((draft) => { draft.items.push(item); }); }
`;
const SSR_APP = `import { createSignal } from "solid-js";
import { Program, type ProgramHandle } from "karst/programs";
import { addToCart, cart } from "./cart";
import { FIRST_ORDER, orderLabel } from "./orders";

type Status = { readonly phase: string };
const record = globalThis as unknown as { __salesStatus?: Status[] };

export default function App() {
  let salesHandle: ProgramHandle | undefined = undefined;
  const [started, setStarted] = createSignal("");
  const request = (prompt: string) => {
    salesHandle?.generate(prompt, { persistence: "durable" }).then((result) => {
      setStarted(result.ok ? "started:" + result.programId : "refused:" + result.code);
    });
  };
  return (
    <main>
      <h1 id="app-title">Sales</h1>
      <p id="app-order">{orderLabel(FIRST_ORDER)}</p>
      <p id="app-cart">{cart.items.length}</p>
      <button id="app-add" onClick={() => addToCart("app")}>add</button>
      <button id="app-generate" onClick={() => request("${SALES_PROMPT}")}>generate</button>
      <button id="app-regenerate" onClick={() => request("${SALES_UPDATE_PROMPT}")}>regenerate</button>
      <span id="app-started">{started()}</span>
      <section id="sales-mount">
        <Program name="sales" ref={(handle) => { salesHandle = handle; }} props={{ region: "eu" }} fallback={<p id="sales-fallback">loading</p>}
          onStatus={(status: Status) => { const log = record.__salesStatus ?? []; record.__salesStatus = log; log.push(status); }} />
      </section>
    </main>
  );
}
`;
/** The generated sales screen with a new server function. */
const SALES = (label: string) => `import { createSignal } from "solid-js";

export async function salesBreakdown(region: string) { "use server"; return region + ":42"; }

export default function Main() {
  const [reply, setReply] = createSignal("");
  return (
    <div data-s="root">
      <span data-s="label">${label}</span>
      <button data-s="call" onClick={() => { salesBreakdown("eu").then(setReply); }}>breakdown</button>
      <span data-s="reply">{reply()}</span>
    </div>
  );
}
`;
const SIMPLE_ORDERS = `import { createSignal } from "solid-js";
import { FIRST_ORDER, orderLabel } from "../../src/orders";

export default function Main() {
  const [n, setN] = createSignal(0);
  return <div data-o="root"><span data-o="first">{orderLabel(FIRST_ORDER)}</span><button data-o="inc" onClick={() => setN(n() + 1)}>{n()}</button></div>;
}
`;

const sales = (part: string) => `#sales-mount [data-s="${part}"]`;

/** Keeps the first `#app-title` the parser inserted: the server-rendered node, before hydration. */
function recordServerTitle() {
  const held = globalThis as unknown as { __ssrTitle?: Element };
  new MutationObserver((_records, observer) => {
    const title = document.getElementById("app-title");
    if (title === null) return;
    held.__ssrTitle = title;
    observer.disconnect();
  }).observe(document, { childList: true, subtree: true });
}

it("hydrates an SSR application with the panel without mismatch, opens a tool there, and mounts an application-generated screen once its pending reservation saves", async () => {
  let salesSource = "";
  let salesId = "";
  const salesMain = () => `karst-programs/${salesId}/Main.tsx`;
  const salesHold = deferred();
  const salesHeld = deferred();
  provider = await startConversationProvider([
    {
      // The application's generation run, in the program's own Pi conversation; the submission is
      // held until the mount was seen waiting for the pending reservation.
      prompt: SALES_PROMPT,
      steps: [
        {
          kind: "call",
          name: "source_edit",
          hold: salesHold,
          held: salesHeld,
          get arguments() {
            return { files: [{ kind: "write", path: salesMain(), source: SALES("v1") }] };
          },
          expectResult: (result) => {
            lastResult = result;
            expect(result.status, JSON.stringify(result)).toBe("saved");
          },
        },
        { kind: "text", chunks: ["Saved the sales screen."] },
      ],
    },
    {
      prompt: SALES_UPDATE_PROMPT,
      steps: [
        {
          kind: "call",
          name: "source_edit",
          get arguments() {
            return {
              files: [
                {
                  kind: "replace",
                  path: salesMain(),
                  replacements: [{ oldText: salesSource, newText: SALES("v2") }],
                },
              ],
            };
          },
          expectResult: (result) => {
            lastResult = result;
            expect(result.status, JSON.stringify(result)).toBe("saved");
          },
        },
        { kind: "text", chunks: ["Updated the sales screen."] },
      ],
    },
  ]);
  failFastOn(() =>
    provider?.failure === undefined
      ? undefined
      : new Error(`${provider.failure.message}; last tool result ${JSON.stringify(lastResult)}`),
  );
  const fixture = await surfacesFixture(
    {
      "src/app.tsx": SSR_APP,
      "src/cart.ts": SSR_CART,
      "src/orders.ts": ORDERS_MODULE,
    },
    {
      execution: { defaultExecutor: "esm" },
      delivery: { ssr: true },
      agent: { protocols: ["source-edit"] },
    },
  );
  const started = await startSurfacesRuntime(fixture, provider);
  closeRuntime = started.close;
  const lane = started.lane;
  const s0 = await waitForServed(lane, 0);
  const orders = await saved(lane, "orders", [{ path: ORDERS_MAIN, source: SIMPLE_ORDERS }]);
  await eligibleAt(lane, "orders", s0, orders.revision.revisionId);

  const timings: Record<string, number> = {};
  let mark = Date.now();
  const lap = (row: string) => {
    timings[row] = Date.now() - mark;
    mark = Date.now();
  };

  // ---- Row "same tool in an SSR project" ----
  // The server renders the application without the panel; hydration claims the server nodes in
  // place; the panel appears after hydration; the tool reads application exports.
  const html = await (await fetch(lane.runtime.browserUrl)).text();
  expect(html).toContain('<h1 id="app-title"');
  expect(html).not.toContain("data-helm-panel");
  const c = await openTab(browser, lane.runtime.browserUrl, recordServerTitle);
  await embeddedPanel(c);
  const hydrationIdentity = await c.page.evaluate(() => {
    const held = (globalThis as unknown as { __ssrTitle?: Element }).__ssrTitle;
    return {
      captured: held !== undefined,
      same: held === document.getElementById("app-title"),
      connected: held?.isConnected ?? false,
    };
  });
  expect(hydrationIdentity, JSON.stringify({ errors: c.errors, console: c.consoleLines })).toEqual({
    captured: true,
    same: true,
    connected: true,
  });
  expect(await c.text("#app-order")).toBe("o1:12");
  await c.page.locator("#app-add").click();
  await c.untilText("#app-cart", "1");
  await c.page.locator('[data-helm-tab="programs"]').click();
  await c.page.locator('[data-helm-program="orders"] [data-helm-action="open-program"]').click();
  await c.untilText(at("orders", "first"), "o1:12");
  expect(c.errors).toEqual([]);
  expect(c.consoleLines.filter((line) => /hydrat|mismatch/iu.test(line))).toEqual([]);
  lap("ssr-tool");

  // ---- Row "application asks for a sales breakdown" ----
  // The application calls its mount handle; `<Program>` waits while the reservation is
  // pending, then mounts the saved screen, whose server function answers.
  await c.page.locator("#app-generate").click();
  await salesHeld.promise;
  await c.until(
    "generate() never started",
    () => document.getElementById("app-started")?.textContent?.startsWith("started:") === true,
    undefined,
  );
  const waiting = await c.page.evaluate(
    () => (globalThis as unknown as { __salesStatus?: { phase: string }[] }).__salesStatus ?? [],
  );
  expect(waiting.length).toBeGreaterThan(0);
  expect(waiting.every((status) => status.phase === "starting")).toBe(true);
  expect(await c.exists(sales("root"))).toBe(false);
  salesId = (await c.text("#app-started"))!.slice("started:".length);
  salesHold.resolve();
  await c.untilText(sales("label"), "v1", 120_000);
  expect(
    await c.page.evaluate(() =>
      ((globalThis as unknown as { __salesStatus?: { phase: string }[] }).__salesStatus ?? []).some(
        (status) => status.phase === "stopped",
      ),
    ),
  ).toBe(false);
  await c.page.locator(sales("call")).click();
  await c.untilText(sales("reply"), "eu:42");
  // A dedicated program conversation, reused by the next run.
  const listed = async () =>
    (
      (await pagePost(c, "/__karst/program/programs", {})).body.programs as {
        programId: string;
        conversation: { sessionId: string } | null;
      }[]
    ).find((row) => row.programId === salesId);
  const conversation = (await listed())?.conversation?.sessionId;
  expect(conversation).toEqual(expect.any(String));
  // The save shows before the run ends: the run ends with its Pi turn, which still validates the
  // tool result and writes its reply, and a generate before that refuses KST_PROGRAM_GENERATION_REFUSED `busy`.
  await poll(
    "the sales run ends with its turn",
    async () => {
      assertProvider(provider!);
      return (await pagePost(c, "/__karst/program/generation", { programId: salesId })).body;
    },
    (body) => body.run !== null && body.run.status !== "running",
    120_000,
  );
  lap("application-generation");
  salesSource = (await lane.programs.open(salesId as never))!.head.material.modules.find(
    (module) => module.path === salesMain(),
  )!.source;
  await c.page.locator("#app-regenerate").click();
  await c.untilText(sales("label"), "v2", 120_000);
  expect((await listed())?.conversation?.sessionId).toBe(conversation);
  expect(c.errors).toEqual([]);
  lap("application-regeneration");

  assertProvider(provider);
  recordTimings("ssr-application", timings);
}, 600_000);

const STYLE_APP = `"use esm";
import { Program } from "karst/programs";
import { StyleClasses } from "./StyleClasses";
import "./styles.css";
type StyleStatus = { readonly runningRevision: string | null; readonly streaming: boolean };
const record = globalThis as unknown as { __styleStatus?: StyleStatus };
export default function App() { return <main><StyleClasses /><Program id="style-probe" onStatus={(status: StyleStatus) => { record.__styleStatus = status; }} /></main>; }
`;
const STYLE_CLASSES = (classes: string) =>
  `export function StyleClasses() { return <div id="project-classes" class="${classes}" />; }`;
const STYLE_PROGRAM_PATH = "karst-programs/style-probe/Main.tsx";
/**
 * Release keys and program keys come from different parse states. The release index is computed when
 * a release is published, from the selectors of its sheet (here `md:` and `lg:` only); the program's
 * entries are compiled later by the same per-epoch compiler after it has parsed the program-only
 * variants below (the project imports no catalog, so no catalog keys pre-parse them). Dense
 * `getVariantOrder()` ranks would then disagree: `lg` ranks just above `md` in the release state,
 * while `md` ranks higher once `hover`, `group-hover` and `max-md` are parsed, so a rank-keyed
 * `md:w-24` could land after the release's `lg:w-auto` and win at 1280px (stock: `lg:w-auto`).
 */
const ORDER_CLASSES = "w-13 md:w-24 lg:w-auto max-md:w-20 hover:w-40 group-hover:w-44 h-4 @md:h-9";
const PROJECT_CLASSES = "md:w-auto lg:w-auto";
const STYLE_PROGRAM = (rotated: boolean) =>
  `export default function Main() { return <div><div id="style-probe" class="w-13 md:w-auto${rotated ? " rotate-12" : ""}">${rotated ? "rotated" : "saved"}</div><div class="group @container"><div id="order-probe" class="${ORDER_CLASSES}" /></div></div>; }`;

it("inserts streamed rules, restores abandoned classes, deduplicates a class edit and refreshes one theme epoch", async () => {
  // Fresh history isolates this style epoch and its request counts from the long Helm journeys.
  const fixture = await lifecycleFixture(
    {
      "src/app.tsx": STYLE_APP,
      "src/StyleClasses.tsx": STYLE_CLASSES(PROJECT_CLASSES),
      "src/styles.css": '@import "tailwindcss";',
    },
    {},
    [],
    { programs: true },
  );
  const lane = await startRuntime(fixture);
  const s0 = await waitForServed(lane, 0);
  const initial = await saved(lane, "style-probe", [
    { path: STYLE_PROGRAM_PATH, source: STYLE_PROGRAM(false) },
  ]);
  await eligibleAt(lane, "style-probe", s0, initial.revision.revisionId);
  const tab = await openTab(browser, lane.runtime.browserUrl);
  const page = tab.page as unknown as Page;
  await tab.untilText("#style-probe", "saved");
  const requests: string[] = [];
  const artifacts: string[] = [];
  page.on("response", async (response) => {
    if (new URL(response.url()).pathname.startsWith("/__karst/stylesheet/") && response.ok())
      artifacts.push(await response.text());
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.startsWith("/__karst/program/")) requests.push(path);
  });
  const countRotate = () =>
    page.evaluate(() => {
      const rules = (list: CSSRuleList): number =>
        [...list].reduce(
          (count, rule) =>
            count +
            (rule instanceof CSSStyleRule && rule.selectorText === ".rotate-12" ? 1 : 0) +
            ("cssRules" in rule ? rules((rule as CSSGroupingRule).cssRules) : 0),
          0,
        );
      return document.adoptedStyleSheets.reduce((count, sheet) => count + rules(sheet.cssRules), 0);
    });
  const stockClasses = [
    "w-13",
    "md:w-auto",
    "rotate-12",
    "group",
    "@container",
    ...PROJECT_CLASSES.split(" "),
    ...ORDER_CLASSES.split(" "),
  ];
  const stockBuild = async (css: string) =>
    (await compile(css, virtualTailwindLoadStylesheet())).build(stockClasses);
  const stock = await stockBuild('@import "tailwindcss";');
  const compare = async (css: string) => {
    for (const width of [500, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      const { probeWidth, orderWidth, ...observed } = await page.evaluate(() => {
        const probe = document.querySelector("#style-probe")!,
          order = document.querySelector("#order-probe")!;
        const probeCss = getComputedStyle(probe),
          orderCss = getComputedStyle(order);
        return {
          probe: { width: probeCss.width, rotate: probeCss.rotate },
          order: { width: orderCss.width, height: orderCss.height },
          probeWidth: probe.parentElement!.clientWidth,
          orderWidth: order.parentElement!.clientWidth,
        };
      });
      const { viewport, ...expected } = await page.evaluate(
        async ({ css, width, probeWidth, orderWidth, orderClasses }) => {
          const frame = document.createElement("iframe");
          frame.style.width = `${width}px`;
          frame.style.border = "0";
          // The shell body is a flex container. Keep the stock reference outside that layout.
          frame.style.position = "fixed";
          document.body.append(frame);
          const doc = frame.contentDocument!;
          doc.open();
          doc.write(
            `<style>${css}</style><main style="width:${probeWidth}px"><div id="p" class="w-13 md:w-auto rotate-12"></div>` +
              `<div class="group @container" style="width:${orderWidth}px"><div id="o" class="${orderClasses}"></div></div></main>`,
          );
          doc.close();
          // Resolve the iframe viewport before evaluating its responsive rules.
          frame.getBoundingClientRect();
          const probe = frame.contentWindow!.getComputedStyle(doc.querySelector("#p")!);
          const order = frame.contentWindow!.getComputedStyle(doc.querySelector("#o")!);
          const value = {
            viewport: frame.contentWindow!.innerWidth,
            probe: { width: probe.width, rotate: probe.rotate },
            order: { width: order.width, height: order.height },
          };
          frame.remove();
          return value;
        },
        { css, width, probeWidth, orderWidth, orderClasses: ORDER_CLASSES },
      );
      expect(viewport, "stock reference viewport").toBe(width);
      expect(observed, `Program rules at ${width}`).toEqual(expected);
    }
  };
  const stream = async () => {
    const accepted = lane.history.accepted()!;
    const assembled = await assembleProgram(
      {
        programId: "style-probe",
        files: [{ path: STYLE_PROGRAM_PATH, source: STYLE_PROGRAM(true) }],
        selector: {
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        },
      },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history: lane.history,
        dependencies: installedProgramDependencies(fixture.installed),
      },
    );
    if (!assembled.ok) throw new Error(JSON.stringify(assembled));
    const begun = await lane.owner.streams.begin({
      programId: "style-probe",
      expectedHead: initial.revision.revisionId,
    });
    if (!begun.ok) throw new Error(JSON.stringify(begun));
    expect(
      await lane.owner.streams.candidate({
        streamId: begun.streamId,
        material: assembled.material,
      }),
    ).toMatchObject({ ok: true, kind: "applied" });
    await tab.untilText("#style-probe", "rotated");
    await compare(stock);
    expect(await countRotate()).toBe(1);
    return begun.streamId;
  };
  const abandoned = await stream();
  expect(await lane.owner.streams.end({ streamId: abandoned, outcome: "abandoned" })).toMatchObject(
    { ok: true },
  );
  await tab.untilText("#style-probe", "saved");
  await expect.poll(countRotate).toBe(0);
  const admitted = await stream();
  const settled = await saved(
    lane,
    "style-probe",
    [{ path: STYLE_PROGRAM_PATH, source: STYLE_PROGRAM(true) }],
    initial.revision.revisionId,
  );
  await lane.owner.streams.end({ streamId: admitted, outcome: "admitted" });
  await tab.untilText("#style-probe", "rotated");
  await expect
    .poll(() =>
      page.evaluate(() => (globalThis as unknown as { __styleStatus?: unknown }).__styleStatus),
    )
    .toMatchObject({ runningRevision: settled.revision.revisionId, streaming: false });
  await compare(stock);
  requests.length = 0;
  await submitSource(lane, "style-class-only", {
    "src/StyleClasses.tsx": STYLE_CLASSES(`${PROJECT_CLASSES} rotate-12`),
  });
  await waitForServed(lane, 1);
  await expect
    .poll(() => page.locator("#project-classes").getAttribute("class"))
    .toBe(`${PROJECT_CLASSES} rotate-12`);
  await expect.poll(() => artifacts.some((css) => css.includes(".rotate-12"))).toBe(true);
  expect(await countRotate()).toBe(1);
  // Ordinary image succession retains its existing verdict/rebind lifecycle. Style deduplication
  // itself fetches no program or rules and never contributes a rebind.
  expect(requests.filter((path) => /\/(?:styles|open|update|stream)$/.test(path))).toEqual([]);
  requests.length = 0;
  const themedCss = '@import "tailwindcss"; @theme { --spacing: 5px; }';
  await submitSource(lane, "style-theme", { "src/styles.css": themedCss });
  await waitForServed(lane, 2);
  await expect.poll(() => requests.filter((path) => path.endsWith("/styles")).length).toBe(1);
  await page.setViewportSize({ width: 500, height: 720 });
  await expect
    .poll(() => page.locator("#style-probe").evaluate((node) => getComputedStyle(node).width))
    .toBe("65px");
  // Settled on the new epoch: the batch stayed one request, and refreshed entries order like stock.
  expect(requests.filter((path) => path.endsWith("/styles"))).toHaveLength(1);
  await compare(await stockBuild(themedCss));
  expect(requests.filter((path) => path.endsWith("/styles"))).toHaveLength(1);
  expect(await countRotate()).toBe(1);
  expect(tab.errors).toEqual([]);
}, 300_000);
