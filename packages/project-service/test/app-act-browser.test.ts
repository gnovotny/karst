/**
 * Acting in the app in Chrome ([App requests](../../../docs/specs/helm.md#app-requests)): an
 * `app_act` call of a conversation's turn runs its steps in the tab that sent the turn's message,
 * through the page driver, and answers each step's outcome with a fresh observation. One stack: a
 * file-pages project with the built catalog and the CRUD pages, the pinned Pi on a scripted model
 * and one Chrome. Each case opens its own tab in a fresh browser context on its own conversation,
 * and reads the results the model received.
 *
 * Lower layers own the rules: the driver's event sequences, checks, settle wait and hover pass on
 * a DOM without layout (`client-runtime/test/page-driver.test.tsx`), the executor's run on a fake
 * port (`chat/test/app-executor.test.ts`), the registry's `app_step` and endings
 * (`app-requests.test.ts`) and the tool row's words (`chat/test/activity-model.test.ts`). These
 * cases assert what only a real browser shows: catalog components and native controls answering
 * synthetic events, layout (a covering element, the frame's Stop over the app, a hovered row's
 * background against a trusted hover's, the agent cursor over its target), the person's trusted
 * input, a reload under a step, a
 * fenced mount, and focus.
 */
import { afterAll, afterEach, describe, expect, test } from "vitest";

import { APP_REQUEST_DEADLINE_MS } from "../src/app-requests.js";
import {
  PROJECT,
  address,
  buildCatalogProject,
  call,
  catalogFixture,
  holdCommand,
  panelText,
  rowsOf,
  targetsOf,
  typesOf,
  untilFrameGone,
  watchedTab,
  type Json,
  type OpenTab,
} from "./helpers/app-request-browser.js";
import { cleanupLifecycle, waitForServed, type Lane } from "./helpers/program-lifecycle.js";
import {
  PANEL,
  chromium,
  cleanupSurfaces,
  deferred,
  embeddedPanel,
  ensureConversation,
  failFastOn,
  poll,
  sendIn,
  sendPrompt,
  startConversationProvider,
  startSurfacesRuntime,
  untilChatReply,
  untilComposer,
  untilReply,
  type ConversationProvider,
  type Deferred,
  type PwBrowser,
  type ScriptStep,
} from "./helpers/program-surfaces.js";

// ---- the project ----

/** The starter's root with a header that shows the display name `src/profile.ts` keeps. */
const APP = `import "./app.css";
import { Meta, Title } from "@solidjs/meta";
import { provideApp } from "karst/catalog";
import { Show } from "solid-js";
import { app } from "./app-config";
import { displayName } from "./profile";
import { Router } from "./router";

export default function App() {
  provideApp(app);
  return (
    <>
      <Title>{app.title ?? app.name}</Title>
      <Show when={app.description}>
        <Meta name="description" content={app.description} />
      </Show>
      <header id="header">Signed in as {displayName()}</header>
      <Router>{(props) => props.children}</Router>
    </>
  );
}
`;
const PROFILE = `import { createSignal } from "solid-js";
const KEY = "display-name";
export const [displayName, setDisplayName] = createSignal(localStorage.getItem(KEY) ?? "Guest");
export function saveDisplayName(name: string): void {
  localStorage.setItem(KEY, name);
  setDisplayName(name);
}
`;
/** The settings page; its Save stores the name only once `fixed`. */
const settings = (fixed: boolean) => `import { createSignal } from "solid-js";
import { displayName, saveDisplayName } from "../profile";
export default function Settings() {
  const [draft, setDraft] = createSignal(displayName());
  return (
    <main>
      <h1 id="title">Settings</h1>
      <label for="display">Display name</label>
      <input id="display" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <button id="save" type="button" onClick={() => ${fixed ? "saveDisplayName(draft())" : "setDraft(draft())"}}>Save</button>
    </main>
  );
}
`;
/** Native controls, a covered button, a link off the site, a button that reloads the document. */
const CONTROLS = (title: string) => `import { createSignal } from "solid-js";
export default function Controls() {
  const [notes, setNotes] = createSignal("");
  const [size, setSize] = createSignal("medium");
  const [color, setColor] = createSignal("red");
  const [presses, setPresses] = createSignal(0);
  const [count, setCount] = createSignal(0);
  const [paid, setPaid] = createSignal(false);
  const [label, setLabel] = createSignal("Rename me");
  const [under, setUnder] = createSignal(0);
  const [removed, setRemoved] = createSignal("");
  const remove = (what: string) => setRemoved(\`\${removed()} \${what}\`.trim());
  return (
    <main>
      <h1 id="title">${title}</h1>
      <label for="notes">Notes</label>
      <textarea id="notes" value={notes()} onInput={(event) => setNotes(event.currentTarget.value)} />
      <p id="notes-out">{notes()}</p>
      <label for="size">Size</label>
      <select id="size" onChange={(event) => setSize(event.currentTarget.value)}>
        <option value="small">Small</option>
        <option value="medium" selected>Medium</option>
        <option value="large">Large</option>
      </select>
      <p id="size-out">{size()}</p>
      <fieldset>
        <legend>Color</legend>
        {["red", "green", "blue"].map((value) => (
          <label>
            <input type="radio" name="color" value={value} checked={value === "red"} onChange={() => setColor(value)} />
            {value}
          </label>
        ))}
      </fieldset>
      <p id="color-out">{color()}</p>
      <button id="press" type="button" onClick={() => setPresses(presses() + 1)}>Press me</button>
      <p id="press-out">{presses()}</p>
      <button id="count" type="button" onClick={() => setCount(count() + 1)}>Count</button>
      <p id="count-out">{count()}</p>
      <div style="position: relative; display: inline-block">
        <button id="pay" type="button" onClick={() => setPaid(true)}>Pay</button>
        <div id="blocker" style="position: absolute; inset: 0; background: rgb(255 255 255 / 0.8)">Processing</div>
      </div>
      <p id="paid">{paid() ? "paid" : "unpaid"}</p>
      <button id="rename" type="button" onClick={() => setLabel("Renamed")}>{label()}</button>
      <a id="away" href="https://example.com/away">Leave the site</a>
      <button id="reload" type="button" onClick={() => location.reload()}>Reload the page</button>
      <button id="under" type="button" onClick={() => setUnder(under() + 1)}>Under the stop</button>
      <p id="under-out">{under()}</p>
      <section><h2>Fern</h2><button id="remove-fern" type="button" onClick={() => remove("fern")}>Remove</button></section>
      <section><h2>Moss</h2><button id="remove-moss" type="button" onClick={() => remove("moss")}>Remove</button></section>
      <p id="removed">{removed()}</p>
      <button id="dead" type="button">Does nothing</button>
      <button id="tips-open" type="button" popovertarget="tips">Tips</button>
      <div id="tips" popover style="inset: 0 auto auto 0; margin: 0">Water weekly</div>
    </main>
  );
}
`;
/** A chat mounted in the app; `?name=` names its conversation, so each case has its own. */
const CHAT_PAGE = `"use esm";
import { createSignal, onSettled, Show } from "solid-js";
import { conversations, CompactChat, type Conversation } from "karst/chat";
export default function ChatPage() {
  const [chat, setChat] = createSignal<Conversation>();
  const [pings, setPings] = createSignal(0);
  const name = new URLSearchParams(location.search).get("name") ?? "support";
  onSettled(() => { void conversations.open({ name, instructions: "You help with the tasks." }).then(setChat); });
  return <main><h1 id="title">Chat</h1><button id="ping" type="button" onClick={() => setPings(pings() + 1)}>Ping</button><p id="pings">{pings()}</p><section id="chat"><Show when={chat()}>{(c) => <CompactChat conversation={c()} />}</Show></section></main>;
}
`;
/** A catalog form with a segmented date field; Create shows the day it was given. */
const DUE = `import { createSignal } from "solid-js";
import { CreateRecordForm } from "karst/catalog";
export default function Due() {
  const [saved, setSaved] = createSignal("none");
  return (
    <main>
      <h1 id="title">Due</h1>
      <CreateRecordForm
        fields={[{ input: "date", label: "Due date", name: "dueDate", required: true }]}
        run={async (values) => {
          const due = values.dueDate;
          setSaved(due instanceof Date ? due.toISOString().slice(0, 10) : String(due));
        }}
      />
      <p id="saved">{saved()}</p>
    </main>
  );
}
`;
const PAGES: Readonly<Record<string, string>> = {
  "src/app.tsx": APP,
  "src/profile.ts": PROFILE,
  "src/routes/settings.tsx": settings(false),
  "src/routes/controls.tsx": CONTROLS("Controls"),
  "src/routes/chat.tsx": CHAT_PAGE,
  "src/routes/due.tsx": DUE,
};

// ---- the stack ----

const CHAT = "#chat [data-conversation-transcript]";
const COMPOSER = `${PANEL} [data-conversation-input]`;
/** What a step on a fenced mount says (`app-executor.ts`). */
const FENCED = "The app is fenced while a save installs or is held; it takes no input.";
const ROWS = "main tbody tr";
const RECORDED = process.env.KARST_RECORD_MEASUREMENTS === "1";

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let closeRuntime: (() => Promise<void>) | undefined;
let lane: Lane | undefined;
let url = "";

let started: Promise<void> | undefined;
function ready(): Promise<void> {
  return (started ??= (async () => {
    provider = await startConversationProvider();
    failFastOn(() => provider?.failure);
    const runtime = await startSurfacesRuntime(await catalogFixture(PAGES), provider, {
      helmLaunch: { appRequestDeadlineMs: () => APP_REQUEST_DEADLINE_MS },
    });
    closeRuntime = runtime.close;
    lane = runtime.lane;
    await waitForServed(lane, 0);
    await buildCatalogProject(lane);
    url = lane.runtime.browserUrl;
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  })());
}

/** Holds released after each case, so a failed case leaves no call waiting. */
const holds: Deferred[] = [];

afterEach(() => {
  for (const hold of holds.splice(0)) hold.resolve();
  // Each turn's prompt is its own: a failed case's script and failure end with it.
  provider?.clear();
});

afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
}, 120_000);

/** A tab on `path` once `shown` is visible, subscribed to a new conversation of its panel. */
async function appTab(path: string, shown = "#title", init?: () => void): Promise<OpenTab> {
  await ready();
  const tab = await watchedTab(browser!, `${url}${path}`, init);
  await tab.pw.locator(shown).first().waitFor({ state: "visible", timeout: 120_000 });
  await embeddedPanel(tab);
  // A new chat: a tab with none selected opens the project's newest one (`fallbackOpening`).
  await ensureConversation(tab, false, true);
  return tab;
}

// ---- the script ----

/** One call of a turn and what the test does before the model sends it. */
interface Stage {
  readonly name: string;
  /** The arguments, or what makes them of the turn's earlier results when the model sends the call. */
  readonly args:
    | Readonly<Record<string, unknown>>
    | ((results: readonly Json[]) => Readonly<Record<string, unknown>>);
  /** Runs once the model asked for this call (the previous call's result arrived), before it. */
  readonly arrange?: () => Promise<void>;
}

/** Waits for a provider hold, or fails as soon as the scripted provider did. */
async function reached(gate: { readonly held: Deferred }, label: string): Promise<void> {
  let done = false;
  void gate.held.promise.then(() => {
    done = true;
  });
  await poll(label, async () => done || provider?.failure !== undefined, Boolean, 180_000);
  if (provider?.failure !== undefined) throw provider.failure;
}

let turns = 0;
/**
 * One turn that makes `stages`' calls in order, then replies; their results. `after` runs once the
 * last result reached the model, before its reply. `chat`: the turn is sent from the chat mounted
 * in the app, else from Helm's panel.
 */
async function turn(
  tab: OpenTab,
  stages: readonly Stage[],
  options: { readonly after?: () => Promise<void>; readonly chat?: boolean } = {},
): Promise<Json[]> {
  const results: Json[] = [];
  const n = ++turns;
  const prompt = `Use the app (${n}).`;
  const reply = `Used (${n}).`;
  const gates = [...stages, undefined].map(() => ({ hold: deferred(), held: deferred() }));
  holds.push(...gates.map((gate) => gate.hold));
  provider!.add({
    prompt,
    steps: [
      ...stages.map((stage, at): ScriptStep => {
        const { args } = stage;
        const sent = typeof args === "function" ? { toJSON: () => args(results) } : args;
        return { ...call(stage.name, sent, results), ...gates[at]! };
      }),
      { kind: "text", chunks: [reply], ...gates[stages.length]! },
    ],
  });
  if (options.chat === true) await sendIn(tab, CHAT, prompt);
  else await sendPrompt(tab, prompt);
  for (const [at, stage] of stages.entries()) {
    await reached(gates[at]!, `the model never asked for call ${at} of turn ${n}`);
    await stage.arrange?.();
    gates[at]!.hold.resolve();
  }
  await reached(gates[stages.length]!, `the model never asked for the reply of turn ${n}`);
  await options.after?.();
  gates[stages.length]!.hold.resolve();
  if (options.chat === true) await untilChatReply(tab, CHAT, reply);
  else await untilReply(tab, reply);
  expect(results).toHaveLength(stages.length);
  return results;
}

const observe = (
  args: Readonly<Record<string, unknown>> = {},
  arrange?: () => Promise<void>,
): Stage => ({
  name: "app_observe",
  args: { intent: "Look at the app", ...args },
  ...(arrange === undefined ? {} : { arrange }),
});

/**
 * An `app_act` of an observation, read when the model sends the call: the turn's result at index
 * `seen`, or what `seen()` answers. Its snapshot id, and the steps `steps` makes of its targets.
 */
function act(
  seen: number | (() => Json | undefined),
  steps: (observation: Json) => readonly Json[],
  arrange?: () => Promise<void>,
): Stage {
  const args = (results: readonly Json[]) => {
    const observation = typeof seen === "number" ? results[seen] : seen();
    expect(observation?.page?.snapshotId, JSON.stringify(observation).slice(0, 2000)).toEqual(
      expect.any(String),
    );
    return {
      intent: "Use the app",
      snapshotId: observation!.page.snapshotId,
      steps: steps(observation!),
    };
  };
  return { name: "app_act", args, ...(arrange === undefined ? {} : { arrange }) };
}

/** An `app_act` whose steps name their targets by name: it names no observation. */
const named = (steps: readonly Json[]): Stage => ({
  name: "app_act",
  args: { intent: "Use the app", steps },
});

/** The handle of the target named `name` (a regular expression or the exact name) and `role`. */
function t(observation: Json, name: string | RegExp, role?: string): number {
  const targets = targetsOf(observation);
  const found = targets.find(
    (target) =>
      (role === undefined || target.role === role) &&
      (typeof name === "string" ? target.name === name : name.test(String(target.name))),
  );
  expect(found, `no target ${String(name)} in ${JSON.stringify(targets)}`).toBeDefined();
  return found!.t as number;
}

/** An act's result: an observation that ran to its end with `steps` outcomes. */
function acted(result: Json | undefined, steps: readonly Json[], ended = "completed"): void {
  expect(result, "the call's result never reached the model").toBeDefined();
  expect(result, JSON.stringify(result).slice(0, 3000)).toMatchObject({
    outcome: "ok",
    ended,
    page: { snapshotId: expect.any(String) },
  });
  // The release is current: the result leaves it out.
  expect(result).not.toHaveProperty("release");
  expect(result!.steps, JSON.stringify(result!.steps)).toEqual(steps);
}

/** The step lines of the panel's last `app_act` row, opened. */
async function stepLines(tab: OpenTab): Promise<string[]> {
  // A finished turn folds its rows: its card's view opens them in Helm's activity pane.
  await tab.pw.locator(`${PANEL} [data-activity-view]`).last().click();
  const row = tab.pw.locator('[data-helm-tool="app_act"]:visible').last();
  await row.waitFor({ state: "visible", timeout: 10_000 });
  await row.locator("button").first().click();
  const lines = row.locator("[data-helm-app-steps] li");
  await lines.first().waitFor({ state: "visible", timeout: 10_000 });
  return lines.allTextContents();
}

/** Whether the panel's composer has the document's focus. */
const composerFocused = (tab: OpenTab) =>
  tab.pw.evaluate(
    (at) =>
      document.activeElement !== null && document.activeElement === document.querySelector(at),
    COMPOSER,
  );

const text = async (tab: OpenTab, selector: string) => (await tab.text(selector)) ?? "";

/** What the agent cursor showed while a step waited to run (`watchCursor`). */
interface Pointed {
  readonly label: string;
  /** The frame bar's text. */
  readonly status: string | undefined;
  /** The id of the app element topmost at the cursor's point, or of its nearest ancestor with one. */
  readonly hit: string | undefined;
}

/**
 * Records, each time the agent cursor's tooltip shows a new step, what it says, the bar's text, and
 * the app element at the cursor's point; `pointed` reads the records. The tooltip changes in the
 * same task that moves the cursor, before the step's 300 ms pause, so the observer reads both
 * before the step runs. The point skips the frame's layer, as the driver's covered check does.
 */
const watchCursor = (tab: OpenTab) =>
  tab.pw.evaluate(() => {
    const seen: Pointed[] = [];
    (globalThis as unknown as { __pointed: Pointed[] }).__pointed = seen;
    let last = "";
    new MutationObserver(() => {
      const cursor = document.querySelector<HTMLElement>("[data-agent-cursor]");
      const label = cursor?.querySelector<HTMLElement>("[data-agent-cursor-label]");
      if (cursor == null || label == null || label.hidden) return;
      const shown = `${label.textContent}\n${cursor.style.transform}`;
      if (shown === last) return;
      last = shown;
      const [, x, y] =
        /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/u.exec(cursor.style.transform) ?? [];
      const hit = document
        .elementsFromPoint(Number(x), Number(y))
        .find((element) => element.closest("[data-agent-frame]") === null);
      seen.push({
        label: label.textContent,
        status: document.querySelector("[data-agent-frame-box] [role=status]")?.textContent,
        hit: hit?.closest("[id]")?.id,
      });
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  });

const pointed = (tab: OpenTab) =>
  tab.pw.evaluate(() => (globalThis as unknown as { __pointed: Pointed[] }).__pointed);

/** A trusted click with the pointer on the first `selector`: `at` px into its box, else its middle. */
async function clickOn(
  tab: OpenTab,
  selector: string,
  at?: { readonly x: number; readonly y: number },
): Promise<void> {
  const box = await tab.pw.locator(selector).first().boundingBox();
  expect(box, `${selector} has no box`).not.toBeNull();
  await tab.pw.mouse.click(box!.x + (at?.x ?? box!.width / 2), box!.y + (at?.y ?? box!.height / 2));
}

/** Studio's selected tab. */
const STUDIO_TAB = "[data-helm-tab][data-selected]";

/** Whether the app's dialog is open and the document's focus is in Helm. */
const dialogAndFocus = (tab: OpenTab) =>
  tab.pw.evaluate(() => ({
    open: document.querySelectorAll('[role="dialog"]').length === 1,
    focused:
      document.activeElement?.closest(
        "[data-helm-shell], [data-helm-pane], [data-helm], [data-helm-dock], [data-helm-overlay]",
      ) != null,
  }));

// ---- the cases ----

describe("app_act in Chrome", () => {
  test("a fix checked in the app: the save, then the settings filled and saved by steps, and the header observed on /tasks", async () => {
    const tab = await appTab("tasks", `${ROWS} a[href^="/tasks/"]`);
    try {
      expect(await text(tab, "#header")).toBe("Signed in as Guest");
      const [saved, observed, used, header] = await turn(tab, [
        {
          name: "source_edit",
          args: {
            target: PROJECT,
            files: [{ kind: "write", path: "src/routes/settings.tsx", source: settings(true) }],
          },
        },
        observe({ route: "/settings" }),
        act(
          1,
          (seen) => [
            { kind: "fill", t: t(seen, "Display name", "textbox"), text: "Ada" },
            { kind: "click", t: t(seen, "Save", "button") },
          ],
          () => watchCursor(tab),
        ),
        observe({ route: "/tasks" }),
      ]);
      // The tab followed the save to where its change shows, whether or not a streamed preview of
      // the call painted before it.
      expect(saved, JSON.stringify(saved)).toMatchObject({
        status: "saved",
        rendered: { outcome: "shown", pages: [{ route: "/settings", update: "in-place" }] },
      });
      expect(observed, JSON.stringify(observed).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        from: "/settings",
        page: { route: "/settings" },
      });
      acted(used, [
        { kind: "fill", target: "Display name", outcome: "ok" },
        { kind: "click", target: "Save", outcome: "ok" },
      ]);
      expect(used).toMatchObject({ from: "/settings", page: { route: "/settings" } });
      expect(used).not.toHaveProperty("settled");
      // The new observation reads the filled field and is the one the next act names.
      expect(targetsOf(used).find((row) => row.name === "Display name")).toMatchObject({
        value: "Ada",
      });
      expect(used!.page.snapshotId).not.toBe(observed!.page.snapshotId);
      expect(header, JSON.stringify(header).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/settings",
        page: { route: "/tasks" },
      });
      expect(rowsOf(header)).toContain("Signed in as Ada");
      expect(rowsOf(header)).not.toContain("Signed in as Guest");
      expect(await text(tab, "#header")).toBe("Signed in as Ada");
      // Each step announced before it ran, between the act's start and its answer.
      expect(typesOf(tab)).toEqual([
        "app_started",
        "app_result",
        "app_started",
        "app_step",
        "app_step",
        "app_result",
        "app_started",
        "app_result",
      ]);
      // The tool row lists each step with its target and outcome.
      expect(await panelText(tab)).toMatch(/Use the app\s*\/settings/u);
      expect(await stepLines(tab)).toEqual(['Fill "Display name": done', 'Click "Save": done']);
      // Before each step ran, the cursor pointed at its target under the call's intent; the fill's
      // tooltip names the field, not the text. The steps ran `ok` above: the cursor covers nothing.
      expect(await pointed(tab)).toEqual([
        { label: 'Typing in "Display name"', status: "Use the app", hit: "display" },
        { label: 'Clicking "Save"', status: "Use the app", hit: "save" },
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("work in the app: a task added through the create dialog with no edit, no save before and nothing confirmed; focus stays in the composer while the dialog focuses its field", async () => {
    const tab = await appTab("tasks", `${ROWS} a[href^="/tasks/"]`);
    try {
      // Where focus is once each act answered: the composer, or the open listbox.
      const focus: string[] = [];
      const checkFocus = async () => {
        focus.push(
          (await composerFocused(tab))
            ? "composer"
            : await tab.pw.evaluate(() => document.activeElement?.getAttribute("role") ?? "other"),
        );
      };
      const [list, opened, picking, picked, created] = await turn(tab, [
        observe(),
        act(
          0,
          (seen) => [{ kind: "click", t: t(seen, "New", "button") }],
          // The person types in the composer meanwhile.
          () => tab.pw.locator(COMPOSER).focus(),
        ),
        act(
          1,
          (seen) => [
            { kind: "fill", t: t(seen, "Title", "textbox"), text: "Call the bank" },
            { kind: "click", t: t(seen, /^Priority/u, "button") },
          ],
          checkFocus,
        ),
        // The trigger is named by its field's label and the value it shows: choosing a value
        // changes its name, and a step on it later in the same list still runs.
        act(
          2,
          (seen) => [
            { kind: "click", t: t(seen, /^high$/iu, "option") },
            { kind: "click", t: t(seen, /^Priority/u, "button") },
          ],
          checkFocus,
        ),
        act(3, (seen) => [
          { kind: "click", t: t(seen, /^high$/iu, "option") },
          { kind: "click", t: t(seen, "Create", "button") },
        ]),
      ]);
      expect(list, JSON.stringify(list).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        page: { route: "/tasks" },
      });
      acted(opened, [{ kind: "click", target: "New", outcome: "ok" }]);
      // The dialog opened and focused its first field; the composer kept the person's focus.
      expect(targetsOf(opened).map((row) => row.name)).toContain("Create");
      acted(picking, [
        { kind: "fill", target: "Title", outcome: "ok" },
        { kind: "click", target: expect.stringMatching(/^Priority/u), outcome: "ok" },
      ]);
      const trigger = targetsOf(picking).find(
        (row) => row.role === "button" && String(row.name).startsWith("Priority"),
      )!;
      acted(picked, [
        { kind: "click", target: expect.stringMatching(/^high$/iu), outcome: "ok" },
        { kind: "click", target: trigger.name, outcome: "ok" },
      ]);
      // The trigger's name now shows the chosen value.
      expect(targetsOf(picked).map((row) => row.name)).toContainEqual(
        expect.stringMatching(/^Priority.*high/iu),
      );
      expect(trigger.name).not.toMatch(/high/iu);
      acted(created, [
        { kind: "click", target: expect.stringMatching(/^high$/iu), outcome: "ok" },
        { kind: "click", target: "Create", outcome: "ok" },
      ]);
      // The list shows the new row once the act settled: its link is a target of the result.
      expect(created).not.toHaveProperty("settled");
      expect(rowsOf(created).join("\n")).toContain("Call the bank");
      expect(targetsOf(created)).toContainEqual(
        expect.objectContaining({ role: "link", name: "Call the bank" }),
      );
      expect(targetsOf(created).map((row) => row.name)).not.toContain("Create");
      expect(await tab.pw.locator(`${ROWS} a`, { hasText: "Call the bank" }).count()).toBe(1);
      // The dialog focused its field after the click: the composer got the focus back. The open
      // listbox keeps it: taking it out would close the list the step opened.
      expect(focus).toEqual(["composer", "listbox"]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a dialog an act opens: no dim, no blur and no pointer on its overlay while the frame shows; a click in Helm (its composers, the dock, a Studio tab, its panel) neither closes it nor ends the run and Helm keeps the focus; a page control behind it refuses; once the frame hides it is modal again, under Helm, which a click still reaches", async () => {
    const tab = await appTab("tasks", `${ROWS} a[href^="/tasks/"]`);
    try {
      // The open catalog dialog's overlay (the parent of its content) as the person sees it.
      const overlay = () =>
        tab.pw.evaluate(() => {
          const at = document.querySelector('[role="dialog"]')?.parentElement;
          if (at == null) return null;
          const style = getComputedStyle(at);
          return {
            background: style.backgroundColor,
            backdrop: style.backdropFilter,
            pointer: style.pointerEvents,
          };
        });
      // Whether a Helm composer (the panel's or the dock's) has the focus.
      const helmFocused = () =>
        tab.pw.evaluate(
          () =>
            document.activeElement?.matches("[data-conversation-input]") === true &&
            document.activeElement.closest('[role="dialog"]') === null,
        );
      let during: Awaited<ReturnType<typeof overlay>> | undefined;
      const helm: { open: boolean; focused: boolean }[] = [];
      let checked: Promise<void> | undefined;
      let kept: { open: boolean; focused: boolean } | undefined;
      // Whether the dialog stayed open after a click on Studio's panel body.
      let bodyKept: boolean | undefined;
      const [, used] = await turn(
        tab,
        [
          observe(),
          act(
            0,
            (seen) => [
              { kind: "click", t: t(seen, "New", "button") },
              // A page control the dialog now covers, by a handle of the observation before it.
              { kind: "click", t: t(seen, "Draft the plan", "link") },
            ],
            async () => {
              const gate = await holdCommand(tab, "app_step", holds, (body) => body.index === 1);
              checked = gate.held.then(async () => {
                await tab.pw.locator('[role="dialog"]').waitFor({ state: "visible" });
                during = await overlay();
                const look = async () => {
                  helm.push({
                    open: (await tab.count('[role="dialog"]')) === 1,
                    focused: await helmFocused(),
                  });
                };
                // The person clicks Studio's selected tab, which takes the focus, and a point of
                // its section's body (near its bottom right), which may not.
                await clickOn(tab, STUDIO_TAB);
                helm.push(await dialogAndFocus(tab));
                const section = (await tab.pw
                  .locator('[data-helm-shell] > [role="tabpanel"]:not([hidden])')
                  .boundingBox())!;
                await tab.pw.mouse.click(
                  section.x + section.width - 8,
                  section.y + section.height - 8,
                );
                bodyKept = (await dialogAndFocus(tab)).open;
                // Then Helm's composer with the pointer, near its top left (its controls float
                // over its lower part), then the dock's mark.
                await tab.pw
                  .locator(COMPOSER)
                  .click({ position: { x: 12, y: 8 }, timeout: 10_000 });
                await look();
                const mark = (await tab.pw
                  .locator("[data-helm-dock] [data-helm-dock-mark]")
                  .boundingBox())!;
                await tab.pw.mouse.click(mark.x + mark.width / 2, mark.y + mark.height / 2);
                // The dock's card opens and focuses its own composer a moment later.
                helm.push({
                  open: (await tab.count('[role="dialog"]')) === 1,
                  focused: await poll(
                    "the dock's composer never took the focus",
                    helmFocused,
                    Boolean,
                  ),
                });
                gate.release();
              });
            },
          ),
        ],
        {
          after: async () => {
            kept = {
              open: (await tab.count('[role="dialog"]')) === 1,
              focused: await helmFocused(),
            };
          },
        },
      );
      await checked;
      expect(during).toEqual({ background: "rgba(0, 0, 0, 0)", backdrop: "none", pointer: "none" });
      expect(helm).toEqual([
        { open: true, focused: true },
        { open: true, focused: true },
        { open: true, focused: true },
      ]);
      expect(bodyKept).toBe(true);
      // The run went on: the covered control refused, naming the dialog, and moved nothing.
      expect(used!.steps).toEqual([
        { kind: "click", target: "New", outcome: "ok" },
        {
          kind: "click",
          target: "Draft the plan",
          outcome: "target-covered",
          detail: expect.stringContaining("role=dialog"),
        },
      ]);
      expect(used).toMatchObject({ ended: "completed", page: { route: "/tasks" } });
      expect(kept).toEqual({ open: true, focused: true });
      // The frame hid with the dialog open: the dialog is the person's, dimmed and modal again
      // once its overlay's transition (its `duration-220`) ends.
      await untilFrameGone(tab);
      expect(
        await poll("the overlay never dimmed again", overlay, (at) => at?.backdrop === "blur(3px)"),
      ).toEqual({ background: "oklab(0 0 0 / 0.12)", backdrop: "blur(3px)", pointer: "auto" });
      // Outside a run Helm stacks above the dialog's overlay: a click on the dock's composer and
      // on Studio's tab reaches Helm, the dialog stays open, and the focus is Helm's.
      const outside: { open: boolean; focused: boolean }[] = [];
      await clickOn(tab, "[data-helm-dock] [data-conversation-input]", { x: 12, y: 8 });
      outside.push(await dialogAndFocus(tab));
      await clickOn(tab, STUDIO_TAB);
      outside.push(await dialogAndFocus(tab));
      expect(outside).toEqual([
        { open: true, focused: true },
        { open: true, focused: true },
      ]);
      // Escape in Helm closes Studio's activity panel, not the app's dialog, which keeps the key
      // from its own layer only.
      await clickOn(tab, `${PANEL} [data-activity-view]`);
      const side = '[data-helm-side-panel][data-state="open"]';
      await tab.pw.locator(side).waitFor({ state: "visible", timeout: 10_000 });
      // Off Studio's tab, so its tooltip does not take the key.
      await tab.pw.mouse.move(1, 1);
      await tab.pw.keyboard.press("Escape");
      await poll(
        "Escape never closed the activity panel",
        () => tab.count(side),
        (n) => n === 0,
      );
      expect(await dialogAndFocus(tab)).toEqual({ open: true, focused: true });
      // Helm's own modal dialog (the act row's Technical details) stacks above Studio and the
      // dock: the point of Studio's tab is under its overlay, and its own controls take a click.
      await clickOn(tab, `${PANEL} [data-activity-view]`);
      const row = tab.pw.locator(`${side} [data-helm-tool="app_act"]`).last();
      await row.waitFor({ state: "visible", timeout: 10_000 });
      const details = row.locator('[data-helm-technical] button[aria-haspopup="dialog"]');
      if (!(await details.isVisible())) await row.locator("button").first().click();
      await details.waitFor({ state: "visible", timeout: 10_000 }).catch(async () => {
        throw new Error(`no Technical details in ${await row.evaluate((at) => at.outerHTML)}`);
      });
      await details.click();
      const technical = "[data-helm-technical-dialog]";
      await tab.pw.locator(technical).waitFor({ state: "visible", timeout: 10_000 });
      const tabBox = (await tab.pw.locator(STUDIO_TAB).boundingBox())!;
      expect(
        await tab.pw.evaluate(
          ([x, y, at]) =>
            document
              .elementFromPoint(x!, y!)
              ?.closest("[data-catalog-overlay]")
              ?.querySelector(at!) != null,
          [tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2, technical] as const,
        ),
      ).toBe(true);
      const output = `${technical} [role="tab"]:not([data-selected])`;
      await clickOn(tab, output);
      expect(await tab.count(`${technical} [role="tab"][data-selected]`)).toBe(1);
      expect(
        await tab.pw.evaluate(
          (at) => document.querySelector(`${at} [role="tab"][data-selected]`)?.textContent,
          technical,
        ),
      ).not.toBe("Input");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("work in one call: a task created by steps that name their targets, with no observation first; each step finds what the one before it opened", async () => {
    const tab = await appTab("tasks", `${ROWS} a[href^="/tasks/"]`);
    try {
      const [created] = await turn(tab, [
        named([
          { kind: "click", name: "New" },
          { kind: "fill", name: "Title", text: "Water the fern" },
          { kind: "click", name: "Create", role: "button" },
        ]),
      ]);
      acted(created, [
        { kind: "click", target: "New", outcome: "ok" },
        { kind: "fill", target: "Title", outcome: "ok" },
        { kind: "click", target: "Create", outcome: "ok" },
      ]);
      expect(rowsOf(created).join("\n")).toContain("Water the fern");
      expect(await tab.pw.locator(`${ROWS} a`, { hasText: "Water the fern" }).count()).toBe(1);
      expect(await stepLines(tab)).toEqual([
        'Click "New": done',
        'Fill "Title": done',
        'Click "Create": done',
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("names: a button that does nothing reads reactionSeen: false and the list goes on; a name two buttons share refuses with each one's handle, and each handle then acts", async () => {
    const tab = await appTab("controls");
    try {
      // What the page shows after the first act, read before the next act moves it.
      const shown: Record<string, string> = {};
      const [shared, removed, tips, missing] = await turn(tab, [
        named([
          { kind: "click", name: "Does nothing" },
          { kind: "click", name: "Count", role: "button" },
          { kind: "click", name: "Remove" },
          { kind: "click", name: "Count" },
        ]),
        act(
          0,
          (seen) =>
            Array.from(String(seen.steps[2].detail).matchAll(/(\d+) button "Remove"/gu), (m) => ({
              kind: "click",
              t: Number(m[1]),
            })),
          async () => {
            for (const at of ["count-out", "removed"]) shown[at] = await text(tab, `#${at}`);
          },
        ),
        // A popover opening writes no record: the toggle event is the app's reaction.
        named([{ kind: "click", name: "Tips" }]),
        named([{ kind: "click", name: "Remove", role: "link" }]),
      ]);
      acted(shared, [
        { kind: "click", target: "Does nothing", outcome: "ok", reactionSeen: false },
        { kind: "click", target: "Count", outcome: "ok" },
        {
          kind: "click",
          target: "Remove",
          outcome: "target-ambiguous",
          detail: expect.stringMatching(
            /^2 targets have this name: \d+ button "Remove"; \d+ button "Remove"\. /u,
          ),
        },
      ]);
      // The list stopped at the shared name: the last Count did not run.
      expect(shown).toEqual({ "count-out": "1", removed: "" });
      // Each listed handle is a "Remove" button of the result's own observation.
      const handles = Array.from(
        String(shared!.steps[2].detail).matchAll(/(\d+) button "Remove"/gu),
        (m) => Number(m[1]),
      );
      expect(new Set(handles).size).toBe(2);
      for (const handle of handles)
        expect(targetsOf(shared).find((row) => row.t === handle)).toMatchObject({
          role: "button",
          name: "Remove",
        });
      acted(removed, [
        { kind: "click", target: "Remove", outcome: "ok" },
        { kind: "click", target: "Remove", outcome: "ok" },
      ]);
      expect(await text(tab, "#removed")).toBe("fern moss");
      acted(tips, [{ kind: "click", target: "Tips", outcome: "ok" }]);
      expect(
        await tab.pw.evaluate(() => document.querySelector("#tips")!.matches(":popover-open")),
      ).toBe(true);
      expect(missing!.steps).toEqual([
        {
          kind: "click",
          outcome: "target-not-found",
          detail:
            'No target on the page is named "Remove" with role link. ' +
            "Take the name from this result's page.targets.",
        },
      ]);
      expect(await stepLines(tab)).toEqual(['Click "Remove": no target by that name']);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a catalog date field: a fill of each segment enters the day and Create submits it; a fill the segment does not take reads reactionSeen: false; a number outside a segment's range refuses", async () => {
    const tab = await appTab("due");
    try {
      const [entered, untaken, month, day] = await turn(tab, [
        named([
          { kind: "fill", name: "month Due date", text: "12" },
          { kind: "fill", name: "day Due date", text: "05" },
          { kind: "fill", name: "year Due date", text: "2026" },
          { kind: "click", name: "Create", role: "button" },
        ]),
        named([{ kind: "fill", name: "month Due date", text: "December" }]),
        // Taken whole, month 13 would roll over to next January and day 45 into the next month
        // (BUGS #6537). A refused step ends its list.
        named([
          { kind: "fill", name: "month Due date", text: "13" },
          { kind: "fill", name: "day Due date", text: "05" },
        ]),
        named([{ kind: "fill", name: "day Due date", text: "45" }]),
      ]);
      acted(entered, [
        { kind: "fill", target: "month Due date", outcome: "ok" },
        { kind: "fill", target: "day Due date", outcome: "ok" },
        { kind: "fill", target: "year Due date", outcome: "ok" },
        { kind: "click", target: "Create", outcome: "ok" },
      ]);
      expect(await text(tab, "#saved")).toBe("2026-12-05");
      // The segment takes digits only: the step ran, and no change was seen.
      acted(untaken, [
        { kind: "fill", target: "month Due date", outcome: "ok", reactionSeen: false },
      ]);
      acted(month, [
        {
          kind: "fill",
          target: "month Due date",
          outcome: "step-invalid",
          detail: "13 is outside this field's range, 1 to 12",
        },
      ]);
      // The field still holds a December day: its day segment runs to 31.
      acted(day, [
        {
          kind: "fill",
          target: "day Due date",
          outcome: "step-invalid",
          detail: "45 is outside this field's range, 1 to 31",
        },
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("native controls: a textarea, a select and a radio answer their steps; Enter and Space on a focused button do not press it; back and forward move through the tab's history", async () => {
    const tab = await appTab("controls");
    try {
      // What the page shows after the controls' steps, read before the next act moves it.
      const shown: Record<string, string> = {};
      const read = async () => {
        for (const at of ["notes", "size", "color", "press"])
          shown[at] = await text(tab, `#${at}-out`);
      };
      const [, filled, moved, returned] = await turn(tab, [
        observe(),
        act(0, (at) => [
          { kind: "fill", t: t(at, "Notes", "textbox"), text: "first line\nsecond line" },
          { kind: "select", t: t(at, "Size"), option: "Large" },
          { kind: "check", t: t(at, "green", "radio"), checked: true },
          { kind: "press", t: t(at, "Press me", "button"), key: "Enter" },
          { kind: "press", t: t(at, "Press me", "button"), key: "Space" },
        ]),
        act(1, () => [{ kind: "navigate", route: "/settings" }, { kind: "back" }], read),
        act(2, () => [{ kind: "forward" }]),
      ]);
      acted(filled, [
        { kind: "fill", target: "Notes", outcome: "ok" },
        { kind: "select", target: "Size", outcome: "ok" },
        { kind: "check", target: "green", outcome: "ok" },
        { kind: "press", target: "Press me", outcome: "ok", reactionSeen: false },
        { kind: "press", target: "Press me", outcome: "ok", reactionSeen: false },
      ]);
      // A dispatched key has no default action: the button's activation is the browser's.
      expect(shown).toEqual({
        notes: "first line\nsecond line",
        size: "large",
        color: "green",
        press: "0",
      });
      acted(moved, [
        { kind: "navigate", outcome: "ok" },
        { kind: "back", outcome: "ok" },
      ]);
      expect(moved!.page.route).toBe("/controls");
      acted(returned, [{ kind: "forward", outcome: "ok" }]);
      expect(returned!.page.route).toBe("/settings");
      expect(await address(tab)).toBe("/settings");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("refusals: a list of an older observation, a covered button, a renamed button and a link off the site each refuse and move nothing; the frame's Stop covers nothing", async () => {
    const tab = await appTab("controls");
    try {
      let stop: Promise<void> | undefined;
      const [first, second, stale, covered, renamed, away, under] = await turn(tab, [
        observe(),
        observe(),
        act(0, (seen) => [{ kind: "click", t: t(seen, "Count", "button") }]),
        act(2, (seen) => [
          { kind: "click", t: t(seen, "Pay", "button") },
          { kind: "click", t: t(seen, "Count", "button") },
        ]),
        act(3, (seen) => [
          { kind: "click", t: t(seen, "Rename me", "button") },
          { kind: "click", t: t(seen, "Rename me", "button") },
        ]),
        act(4, (seen) => [{ kind: "click", t: t(seen, "Leave the site", "link") }]),
        act(
          5,
          (seen) => [{ kind: "click", t: t(seen, "Under the stop", "button") }],
          async () => {
            // Once the run shows its frame, the button moves under the frame's Stop.
            const gate = await holdCommand(tab, "app_step", holds);
            stop = gate.held.then(async () => {
              await tab.pw.evaluate(() => {
                const { left, top, width, height } = document
                  .querySelector('[data-helm-dock] [data-helm-dock-action="stop"]')!
                  .getBoundingClientRect();
                const button = document.querySelector<HTMLElement>("#under")!;
                button.style.cssText = `position: fixed; z-index: 10; left: ${left + width / 2 - 60}px; top: ${top + height / 2 - 15}px; width: 120px; height: 30px`;
              });
              gate.release();
            });
          },
        ),
      ]);
      await stop;
      expect(second!.page.snapshotId).not.toBe(first!.page.snapshotId);
      // The list named an older observation: nothing ran, and a new observation came back.
      acted(stale, [
        {
          kind: "click",
          outcome: "target-stale",
          detail: "The snapshotId is not this tab's latest observation; no step ran.",
        },
      ]);
      expect(await text(tab, "#count-out")).toBe("0");
      // The covering element is named; the list stopped there.
      expect(covered!.steps).toEqual([
        {
          kind: "click",
          target: "Pay",
          outcome: "target-covered",
          detail: expect.stringContaining("div#blocker"),
        },
      ]);
      expect(covered!.steps[0].detail).toContain('"Processing"');
      expect(await text(tab, "#paid")).toBe("unpaid");
      // The same element under another name is not the target the observation named.
      acted(renamed, [
        { kind: "click", target: "Rename me", outcome: "ok" },
        {
          kind: "click",
          target: "Rename me",
          outcome: "target-stale",
          detail: 'Its name is now "Renamed".',
        },
      ]);
      acted(away, [{ kind: "click", target: "Leave the site", outcome: "navigate-refused" }]);
      expect(away!.page.route).toBe("/controls");
      // Under the Stop, the button is still the element a click reaches.
      acted(under, [{ kind: "click", target: "Under the stop", outcome: "ok" }]);
      expect(await text(tab, "#under-out")).toBe("1");
      expect(await address(tab)).toBe("/controls");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a hovered row has a trusted hover's background and loses it at the next step", async () => {
    // The hover pass's time at each hover step: from its read of the sheets to the first element
    // it marks.
    const tab = await appTab("tasks", `${ROWS} a[href^="/tasks/"]`, () => {
      const scope = globalThis as unknown as { __hoverPasses: number[] };
      scope.__hoverPasses = [];
      let began: number | undefined;
      const sheets = Object.getOwnPropertyDescriptor(Document.prototype, "styleSheets")!;
      Object.defineProperty(Document.prototype, "styleSheets", {
        configurable: true,
        get(this: Document) {
          began = performance.now();
          return sheets.get!.call(this) as StyleSheetList;
        },
      });
      const setAttribute = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
        if (name === "data-karst-hover" && began !== undefined) {
          scope.__hoverPasses.push(performance.now() - began);
          began = undefined;
        }
        setAttribute.call(this, name, value);
      };
    });
    try {
      // The row of the task named `title`: earlier cases add tasks, which sort before these.
      const row = (title: string) => tab.pw.locator(ROWS, { hasText: title });
      const background = (title: string) =>
        row(title).evaluate((element) => getComputedStyle(element).backgroundColor);
      const resting = await background("Draft the plan");
      await row("Draft the plan").hover();
      const hovered = await background("Draft the plan");
      await tab.pw.mouse.move(0, 0);
      expect(await background("Draft the plan")).toBe(resting);
      expect(hovered, "the catalog row has no hover background").not.toBe(resting);

      const seenAt: { first: string; second: string; marked: number }[] = [];
      const look = async () => {
        seenAt.push({
          first: await background("Draft the plan"),
          second: await background("Review the design"),
          marked: await tab.count("[data-karst-hover]"),
        });
      };
      let watched: Promise<void> | undefined;
      const [, used] = await turn(tab, [
        observe(),
        act(
          0,
          (seen) => [
            { kind: "hover", t: t(seen, "Draft the plan", "link") },
            { kind: "hover", t: t(seen, "Review the design", "link") },
            { kind: "scroll", t: t(seen, "Write the tests", "link") },
          ],
          async () => {
            const second = await holdCommand(tab, "app_step", holds, (body) => body.index === 1);
            const third = await holdCommand(tab, "app_step", holds, (body) => body.index === 2);
            watched = (async () => {
              await second.held;
              await look();
              second.release();
              await third.held;
              await look();
              third.release();
            })();
          },
        ),
      ]);
      await watched;
      acted(used, [
        { kind: "hover", target: "Draft the plan", outcome: "ok" },
        { kind: "hover", target: "Review the design", outcome: "ok" },
        { kind: "scroll", target: "Write the tests", outcome: "ok" },
      ]);
      expect(seenAt).toEqual([
        { first: hovered, second: resting, marked: expect.any(Number) },
        { first: resting, second: hovered, marked: expect.any(Number) },
      ]);
      expect(seenAt[0]!.marked).toBeGreaterThan(3);
      // The request ended: nothing is marked.
      expect(await tab.count("[data-karst-hover]")).toBe(0);

      const passes = await tab.pw.evaluate(
        () => (globalThis as unknown as { __hoverPasses: number[] }).__hoverPasses,
      );
      expect(passes).toHaveLength(2);
      if (RECORDED) {
        const sheets = await tab.pw.evaluate(() => {
          let rules = 0;
          let twinned = 0;
          const walk = (list: CSSRuleList): void => {
            for (const rule of Array.from(list)) {
              rules += 1;
              const selector = (rule as Partial<CSSStyleRule>).selectorText;
              if (selector?.includes("[data-karst-hover]") === true) twinned += 1;
              const nested = (rule as Partial<CSSGroupingRule>).cssRules;
              if (nested !== undefined) walk(nested);
            }
          };
          for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets])
            try {
              walk(sheet.cssRules);
            } catch {
              /* another origin */
            }
          return {
            sheets: document.styleSheets.length,
            adopted: document.adoptedStyleSheets.length,
            rules,
            twinned,
          };
        });
        console.info(
          `app_act hover pass on /tasks: ${JSON.stringify({ passesMs: passes, ...sheets })}`,
        );
      }
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("the person's trusted click in the app ends the run after the current step", async () => {
    const tab = await appTab("controls");
    try {
      let clicked: Promise<void> | undefined;
      const [, used] = await turn(tab, [
        observe(),
        act(
          0,
          (at) => [1, 2, 3].map(() => ({ kind: "click", t: t(at, "Count", "button") })),
          async () => {
            const gate = await holdCommand(tab, "app_step", holds, (body) => body.index === 1);
            clicked = gate.held.then(async () => {
              // A press on a page target interrupts; one on plain text does not.
              const box = (await tab.pw.locator("#press").boundingBox())!;
              await tab.pw.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
              gate.release();
            });
          },
        ),
      ]);
      await clicked;
      // The step that was starting ran; the third did not.
      acted(
        used,
        [
          { kind: "click", target: "Count", outcome: "ok" },
          { kind: "click", target: "Count", outcome: "ok" },
        ],
        "interrupted-by-user",
      );
      expect(await text(tab, "#count-out")).toBe("2");
      expect(await text(tab, "#press-out")).toBe("1");
      expect(await panelText(tab)).toMatch(/Use the app\s*\/controls/u);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("the person's click on the page behind an app dialog's clear overlay is their press in the app: it ends the run after the current step", async () => {
    const tab = await appTab("tasks", `${ROWS} a[href^="/tasks/"]`);
    try {
      let clicked: Promise<void> | undefined;
      const [, used] = await turn(tab, [
        observe(),
        act(
          0,
          (seen) => [
            { kind: "click", t: t(seen, "New", "button") },
            { kind: "hover", t: t(seen, "New", "button") },
            { kind: "hover", t: t(seen, "New", "button") },
          ],
          async () => {
            const gate = await holdCommand(tab, "app_step", holds, (body) => body.index === 1);
            clicked = gate.held.then(async () => {
              await tab.pw.locator('[role="dialog"]').waitFor({ state: "visible" });
              // The page's top right, away from the dialog: under the overlay, which takes no
              // pointer while the frame shows, the press reaches no element of the page.
              const { width } = tab.pw.viewportSize()!;
              await tab.pw.mouse.click(width - 12, 12);
              gate.release();
            });
          },
        ),
      ]);
      await clicked;
      // The step that was starting ran; the third did not. The press also closed the dialog, as
      // a press outside it does.
      acted(
        used,
        [
          { kind: "click", target: "New", outcome: "ok" },
          { kind: "hover", target: "New", outcome: "ok" },
        ],
        "interrupted-by-user",
      );
      expect(await tab.count('[role="dialog"]')).toBe(0);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("typing in a chat mounted in the app does not end its run, and the chat's composer keeps focus", async () => {
    await ready();
    const tab = await watchedTab(browser!, `${url}chat?name=act`);
    try {
      await untilComposer(tab, CHAT);
      const composer = tab.pw.locator(CHAT).getByLabel("Message", { exact: true });
      let typed: Promise<void> | undefined;
      let focused: boolean | undefined;
      const [, used] = await turn(
        tab,
        [
          observe(),
          act(
            0,
            (at) => [1, 2].map(() => ({ kind: "click", t: t(at, "Ping", "button") })),
            async () => {
              const gate = await holdCommand(tab, "app_step", holds, (body) => body.index === 1);
              typed = gate.held.then(async () => {
                await composer.click();
                await tab.pw.keyboard.type("are you done?");
                gate.release();
              });
            },
          ),
        ],
        {
          chat: true,
          after: async () => {
            focused = await composer.evaluate((element) => element === document.activeElement);
          },
        },
      );
      await typed;
      acted(used, [
        { kind: "click", target: "Ping", outcome: "ok" },
        { kind: "click", target: "Ping", outcome: "ok" },
      ]);
      expect(await text(tab, "#pings")).toBe("2");
      expect(focused).toBe(true);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a step that reloads the document ends the act document-replaced, naming that step; later steps do not run", async () => {
    const tab = await appTab("controls");
    try {
      const [seen, used] = await turn(tab, [
        observe(),
        act(0, (at) => [
          { kind: "click", t: t(at, "Count", "button") },
          { kind: "click", t: t(at, "Reload the page", "button") },
          { kind: "click", t: t(at, "Count", "button") },
        ]),
      ]);
      expect(used, JSON.stringify(used).slice(0, 3000)).toMatchObject({
        outcome: "ok",
        ended: "document-replaced",
        from: "/controls",
        page: { route: "/controls" },
        steps: [{ kind: "click", target: "Count", outcome: "ok" }],
        stepRunning: 1,
      });
      // The new document ran no step.
      expect(await text(tab, "#count-out")).toBe("0");
      expect(await stepLines(tab)).toEqual([
        'Click "Count": done',
        "Click target " +
          String(t(seen!, "Reload the page", "button")) +
          ": the page reloaded during it",
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  // The shell fences the app mount with `inert` while a cold or held document installs a release
  // (`elementProjectDocumentFence`). A running page cannot be brought there from a test: it stays
  // interactive while it prepares the next release, its fenced commit is too short to hold at the
  // network, and a patch that fails is held with the last good release still interactive. So the
  // case sets the attribute the fence sets, which is what the page port reads.
  test("on a fenced mount a step refuses with the fence; an act waits for a fence that lifts", async () => {
    const tab = await appTab("controls");
    try {
      const fence = (on: boolean) =>
        tab.pw.evaluate((inert) => {
          const mount = document.querySelector<HTMLElement>("[data-project-application]")!;
          mount.inert = inert;
          if (inert) mount.setAttribute("inert", "");
          else mount.removeAttribute("inert");
        }, on);
      let lifted = 0;
      let started = 0;
      const [, refused, , waited] = await turn(tab, [
        observe(),
        act(
          0,
          (at) => [{ kind: "click", t: t(at, "Count", "button") }],
          () => fence(true),
        ),
        observe({}, () => fence(false)),
        act(
          2,
          (at) => [{ kind: "click", t: t(at, "Count", "button") }],
          async () => {
            await fence(true);
            const gate = await holdCommand(tab, "app_started", holds);
            void gate.held.then(async () => {
              started = Date.now();
              gate.release();
              await new Promise((resolve) => setTimeout(resolve, 1_000));
              lifted = Date.now();
              await fence(false);
            });
          },
        ),
      ]);
      // A fence that stays refuses the step, after the act waited for it as long as a settle.
      expect(refused, JSON.stringify(refused).slice(0, 3000)).toMatchObject({
        outcome: "ok",
        steps: [{ kind: "click", target: "Count", outcome: "target-disabled", detail: FENCED }],
        settled: false,
        pending: expect.arrayContaining(["fenced"]),
      });
      // The fence lifted a second into the act: the step ran after it.
      acted(waited, [{ kind: "click", target: "Count", outcome: "ok" }]);
      const step = tab.commands.filter((command) => command.type === "app_step").at(-1)!;
      expect(started).toBeGreaterThan(0);
      expect(step.at).toBeGreaterThan(lifted);
      expect(await text(tab, "#count-out")).toBe("1");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);
});
