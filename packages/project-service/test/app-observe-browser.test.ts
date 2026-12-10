/**
 * App observation in Chrome ([App requests](../../../docs/specs/helm.md#app-requests)): an
 * `app_observe` call of a conversation's turn is run by the browser tab that sent the turn's
 * message, and answers what that tab shows. Each case opens its own tab in a fresh browser context
 * on its own conversation, and reads the result the model received. Three stacks, one after the
 * other, each with the pinned Pi on a scripted model and its own Chrome.
 *
 * The first, a small Router app, runs the request itself. Lower layers own the rest: the
 * registry's table on a fake clock (`app-requests.test.ts`), the sender of each message command
 * and the page commands on a fake channel (`helm-session.test.ts`,
 * `helm-application-conversations.test.ts`), the executor on a fake port
 * (`chat/test/app-executor.test.ts`), the page port on a fake document
 * (`browser-shell/test/project-page-port.test.ts`) and the tool row's words
 * (`chat/test/activity-model.test.ts`). These cases assert what only the assembled stack shows:
 * the request reaching the sender's document as chat state and its answer reaching the model, the
 * dispatched link moving the real Router in place, the capture after the release's install, the
 * tab id on the real carrier, a dropped carrier and a reload under an open request, and the frame's
 * layout over a real page.
 *
 * The second, a file-pages project with the built catalog and CRUD pages, reads what a result
 * carries: the targets of real catalog markup on a real layout (the walk's rules are
 * `client-runtime/test/page-targets.test.tsx`'s), the event log of a real document (the reporter's
 * are `browser-shell/test/project-page-events.test.ts`'s) and the route a save names to observe.
 *
 * The last case needs a member's document, where Helm is withheld: its own project with accounts
 * on, a real `karst start` reached at a non-loopback name. A member's chat is their own program's,
 * so the case generates one first.
 */
import { afterAll, afterEach, describe, expect, test } from "vitest";
import type { Page } from "playwright";

import { addStreamMuxObserver } from "../../browser-shell/test/helpers/stream-mux-observer.js";
import { startAuthProject, type AuthProject } from "../../cli/test/helpers/auth-project-start.js";
import { APP_REQUEST_DEADLINE_MS } from "../src/app-requests.js";
import {
  AGENT,
  COMMANDS,
  FRAME_BOX,
  PROJECT,
  address,
  buildCatalogProject,
  call,
  catalogFixture,
  holdCommand as holdShared,
  panelText,
  refusal,
  rowsOf,
  targetsOf,
  textRow,
  typesOf,
  untilFrameGone,
  watchedTab as watchedShared,
  type Json,
  type OpenTab,
  type TasksList,
} from "./helpers/app-request-browser.js";
import { cleanupLifecycle, waitForServed } from "./helpers/program-lifecycle.js";
import {
  PANEL,
  boundProgram,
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
  surfacesFixture,
  untilChatReply,
  untilComposer,
  untilReply,
  type ConversationProvider,
  type Deferred,
  type PwBrowser,
  type ScriptStep,
} from "./helpers/program-surfaces.js";

// ---- the project ----

const CSS = '@import "tailwindcss";\n';
const APP = `import "./App.css";
import { createRouter } from "@solidjs/router";
import { ChatPage } from "./chat-page";
import { Home } from "./home";
import { Settings } from "./settings";
import { Tasks } from "./tasks";
const Router = createRouter({
  routes: [
    { path: "/", component: Home },
    { path: "/tasks", component: Tasks },
    { path: "/settings", component: Settings },
    { path: "/chat", component: ChatPage },
  ],
});
export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
const HOME = `export function Home() {
  return <main><h1 id="title">Home</h1></main>;
}
`;
const TASKS = `const TASKS = ["Call the bank", "Water the plants", "File the report"];
export function Tasks() {
  return <main><h1 id="title">Tasks</h1><p id="user">Guest</p><ul>{TASKS.map((task) => <li>{task}</li>)}</ul></main>;
}
`;
/**
 * The settings page shows a text module's value. A save of that module alone has no page to follow
 * to: a module declaring no component gives its release's `follow` no focus (Source previews).
 */
const SETTINGS = `import { SETTINGS_TEXT } from "./settings-text";
export function Settings() {
  return <main><h1 id="title">Settings</h1><p id="settings">{SETTINGS_TEXT}</p></main>;
}
`;
const settingsText = (text: string) => `export const SETTINGS_TEXT = ${JSON.stringify(text)};\n`;
/** A chat mounted in the app; `?name=` names its conversation, so each case has its own. */
const CHAT_PAGE = `"use esm";
import { createSignal, onSettled, Show } from "solid-js";
import { conversations, CompactChat, type Conversation } from "karst/chat";
export function ChatPage() {
  const [chat, setChat] = createSignal<Conversation>();
  const name = new URLSearchParams(location.search).get("name") ?? "support";
  onSettled(() => { void conversations.open({ name, instructions: "You help with the tasks." }).then(setChat); });
  return <main><h1 id="title">Chat</h1><section id="chat"><Show when={chat()}>{(c) => <CompactChat conversation={c()} />}</Show></section></main>;
}
`;

// ---- the stack ----

const CHAT = "#chat [data-conversation-transcript]";
const FEED = "/__karst/project/events";
const SNAPSHOT = "/__karst/project/snapshot";
const TAB_ID_KEY = "karst.tab-id.v1";
/** The tab ids the gateway accepts (`gateway/stream-mux.ts`). */
const HOST_TAB_ID = /^[A-Za-z0-9._:-]{1,128}$/u;

let browser: PwBrowser | undefined;
let provider: ConversationProvider | undefined;
let closeRuntime: (() => Promise<void>) | undefined;
let url = "";
/** An app request's time limit; the unanswered case shortens it. */
let deadlineMs: number | undefined;

const FILES: Readonly<Record<string, string>> = {
  "src/app.tsx": APP,
  "src/App.css": CSS,
  "src/home.tsx": HOME,
  "src/tasks.tsx": TASKS,
  "src/settings.tsx": SETTINGS,
  "src/settings-text.ts": settingsText("Settings 0"),
  "src/chat-page.tsx": CHAT_PAGE,
};

/** Which project {@link ready} starts: the Router app above, or the catalog project further down. */
let project: "router" | "catalog" = "router";

let started: Promise<void> | undefined;
function ready(): Promise<void> {
  return (started ??= (async () => {
    provider = await startConversationProvider();
    failFastOn(() => provider?.failure);
    const fixture =
      project === "router"
        ? await surfacesFixture(FILES, { agent: AGENT })
        : await catalogFixture(CATALOG_PAGES);
    const runtime = await startSurfacesRuntime(fixture, provider, {
      helmLaunch: { appRequestDeadlineMs: () => deadlineMs ?? APP_REQUEST_DEADLINE_MS },
    });
    closeRuntime = runtime.close;
    await waitForServed(runtime.lane, 0);
    if (project === "catalog") tasksList = await buildCatalogProject(runtime.lane);
    url = runtime.lane.runtime.browserUrl;
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  })());
}

/** Holds released after each case, so a failed case leaves no call waiting. */
const holds: Deferred[] = [];

afterEach(() => {
  for (const hold of holds.splice(0)) hold.resolve();
  deadlineMs = undefined;
});

/** Closes the stack; a later {@link ready} starts a new one. */
async function stop(): Promise<void> {
  await browser?.close();
  await cleanupLifecycle();
  await closeRuntime?.();
  await provider?.close();
  await cleanupSurfaces();
  failFastOn(undefined);
  browser = provider = closeRuntime = started = undefined;
}

afterAll(stop, 120_000);

// ---- pages ----

/** A tab on `address` from the file's Chrome in a fresh context, or from `from`. */
const watchedTab = (
  at: string,
  init?: () => void,
  prepare?: (page: Page) => Promise<void>,
  from: { newPage(): Promise<unknown> } = browser!,
): Promise<OpenTab> => watchedShared(from, at, init, prepare);

/** A tab on `path` with its title rendered. */
async function open(path: string, title: string, init?: () => void): Promise<OpenTab> {
  await ready();
  const tab = await watchedTab(`${url}${path}`, init);
  await tab.untilText("#title", title, 120_000);
  return tab;
}

/** A tab on `path` whose panel holds a new, started Helm conversation: the page is subscribed to it. */
async function subscribed(path: string, title: string, init?: () => void): Promise<OpenTab> {
  const tab = await open(path, title, init);
  await embeddedPanel(tab);
  // A new chat: a tab with none selected opens the project's newest one (`fallbackOpening`).
  await ensureConversation(tab, false, true);
  return tab;
}

/** Holds the tab's next `type` command at the network (`holdCommand`); the case's cleanup releases it. */
const holdCommand = (tab: OpenTab, type: string) => holdShared(tab, type, holds);

/** Marks the document, so a later read tells the same document from a new one. */
const markDocument = (tab: OpenTab) =>
  tab.pw.evaluate(() => {
    (globalThis as { __sameDocument?: true }).__sameDocument = true;
  });
const sameDocument = (tab: OpenTab) =>
  tab.pw.evaluate(() => (globalThis as { __sameDocument?: true }).__sameDocument === true);

const tabId = (tab: OpenTab) => tab.pw.evaluate((key) => sessionStorage.getItem(key), TAB_ID_KEY);

/** What the frame shows and what it lets through, measured in the page; null while it is hidden. */
function frameOf(tab: OpenTab) {
  return tab.pw.evaluate((selector) => {
    const box = document.querySelector<HTMLElement>(selector);
    const mount = document.querySelector<HTMLElement>("[data-project-application]");
    if (box === null || mount === null) return null;
    const rect = (element: Element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [left, top, width, height].map(Math.round);
    };
    const centre = (element: Element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return document.elementFromPoint(left + width / 2, top + height / 2);
    };
    const stop = box.querySelector("button")!;
    const label = box.querySelector('[role="status"]')!;
    const inLayer = (element: Element | null) => element?.closest("[data-agent-frame]") != null;
    const { left, top, width, height } = mount.getBoundingClientRect();
    // Points across the mount: its centre and two corners just inside the frame's border.
    const through = [
      [left + width / 2, top + height / 2],
      [left + 4, top + 4],
      [left + width - 4, top + height - 4],
    ].map(([x, y]) => inLayer(document.elementFromPoint(x!, y!)));
    const style = getComputedStyle(box);
    const bar = box.querySelector(":scope > div");
    const dockStop = document.querySelector('[data-helm-dock] [data-helm-dock-action="stop"]');
    return {
      box: rect(box),
      mount: rect(mount),
      label: label.textContent,
      border: style.borderTopWidth,
      shown: style.display !== "none" && style.visibility === "visible",
      /** Whether a point over the app hits the frame's layer. */
      through,
      labelHit: inLayer(centre(label)),
      /** The frame's bar (its label and Stop) shows; the dock hides it while it shows. */
      barShown: bar !== null && getComputedStyle(bar).display !== "none",
      stopHit: centre(stop) === stop,
      /** The dock's line, and whether its Stop takes a click at its centre; null without a dock. */
      dockLine: document.querySelector("[data-helm-dock] [role=status]")?.textContent ?? null,
      dockStopHit: dockStop === null ? null : centre(dockStop) === dockStop,
      helm: document.querySelector("[data-helm]") !== null,
    };
  }, FRAME_BOX);
}

/**
 * The frame while a request runs: around the app mount, and nothing of it takes pointer input but
 * Stop. `helm`: whether the document has Helm's panel beside the app; then the dock shows beside
 * Studio, hides the frame's bar, and its own line reads the intent with its Stop.
 */
async function expectFrame(tab: OpenTab, expected: { readonly helm: boolean }): Promise<void> {
  const frame = await frameOf(tab);
  expect(frame, "no frame while the request runs").not.toBeNull();
  expect(frame).toMatchObject({
    // The bar reads the call's intent.
    label: "Look at the app",
    shown: true,
    border: "3px",
    helm: expected.helm,
    through: [false, false, false],
    labelHit: false,
    ...(expected.helm
      ? { barShown: false, stopHit: false, dockLine: "Look at the app", dockStopHit: true }
      : { barShown: true, stopHit: true, dockLine: null, dockStopHit: null }),
  });
  expect(frame!.box).toEqual(frame!.mount);
  expect(frame!.mount[2]).toBeGreaterThan(0);
  expect(frame!.mount[3]).toBeGreaterThan(0);
}

// ---- the script ----

/** One prompt: `steps` then the reply `reply`. */
function script(prompt: string, reply: string, ...steps: ScriptStep[]): void {
  provider!.add({ prompt, steps: [...steps, { kind: "text", chunks: [reply] }] });
}

// ---- the cases ----

describe("app observation in Chrome", () => {
  test("after a save, app_observe of another route answers that route's rows at the new release; the Router moved in place and Back returns", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Fix the settings page and check it.";
    script(
      prompt,
      "The settings page shows the fix.",
      call(
        "source_edit",
        {
          target: PROJECT,
          files: [
            { kind: "write", path: "src/settings-text.ts", source: settingsText("Settings saved") },
          ],
        },
        results,
      ),
      call("app_observe", { intent: "Look at the app", route: "/settings" }, results),
    );
    const tab = await subscribed("tasks", "Tasks");
    try {
      await markDocument(tab);
      const client = await tab.clientId();
      const entries = await tab.pw.evaluate(() => history.length);
      // The page's first word waits at the network: its run has begun and shows the frame.
      const answer = await holdCommand(tab, "app_started");
      await sendPrompt(tab, prompt);
      await answer.held;
      await expectFrame(tab, { helm: true });
      answer.release();
      await untilReply(tab, "The settings page shows the fix.");
      await untilFrameGone(tab);

      const [saved, observed] = results;
      expect(saved, JSON.stringify(saved)).toMatchObject({
        status: "saved",
        // The saved module declares no component: the page stays on /tasks and counts nothing.
        rendered: { outcome: "not-observed", reason: "no-component" },
      });
      expect(observed, JSON.stringify(observed).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/tasks",
        page: { route: "/settings", snapshotId: expect.any(String) },
      });
      // A current release, a visible tab and a valid page are the defaults it leaves out.
      expect(
        Object.keys(observed!).filter((key) => ["release", "visibility"].includes(key)),
      ).toEqual([]);
      expect(observed!.page).not.toHaveProperty("status");
      // The rows of the saved release: a capture before its install would hold "Settings 0", and
      // one whose rows receipt dropped would hold nothing.
      const rows = rowsOf(observed);
      expect(rows).toContain("Settings saved");
      expect(rows).not.toContain("Settings 0");
      expect(rows).not.toContain("Call the bank");
      // `app_started` came first and once, then the result.
      expect(typesOf(tab)).toEqual(["app_started", "app_result"]);

      // The tab stays where the agent finished, in the same document, one history entry on.
      expect(await address(tab)).toBe("/settings");
      expect(await tab.text("#settings")).toBe("Settings saved");
      expect(await sameDocument(tab)).toBe(true);
      expect(await tab.clientId()).toBe(client);
      expect(await tab.pw.evaluate(() => history.length)).toBe(entries + 1);
      // The chat's tool row, done.
      expect(await panelText(tab)).toMatch(/Look at the app\s*\/settings/u);

      await tab.pw.goBack();
      await tab.untilText("#title", "Tasks");
      expect(await address(tab)).toBe("/tasks");
      expect(await sameDocument(tab)).toBe(true);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("with no save before, on a freshly loaded page, app_observe answers at once with release current; the carrier names the tab", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Look at the tasks page.";
    script(
      prompt,
      "The page lists three tasks.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await subscribed("tasks", "Tasks");
    try {
      await sendPrompt(tab, prompt);
      await untilReply(tab, "The page lists three tasks.");
      expect(results[0], JSON.stringify(results[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/tasks",
        page: { route: "/tasks" },
      });
      expect(rowsOf(results[0])).toEqual(
        expect.arrayContaining(["Tasks", "Guest", "Call the bank", "File the report"]),
      );
      // No release to wait for: the page answers well inside the release wait (2 s).
      const [began, answered] = tab.commands.filter((command) => command.type.startsWith("app_"));
      expect([began?.type, answered?.type]).toEqual(["app_started", "app_result"]);
      expect(began!.body.from).toBe("/tasks");
      expect(answered!.at - began!.at).toBeLessThan(2_000);
      expect(await address(tab)).toBe("/tasks");
      expect(await panelText(tab)).toMatch(/Look at the app\s*\/tasks/u);

      // The tab id the document minted is one the gateway accepts, and its carrier carried it.
      const id = await tabId(tab);
      expect(id).toMatch(HOST_TAB_ID);
      expect(tab.carriers.length).toBeGreaterThan(0);
      expect(new Set(tab.carriers)).toEqual(new Set([id]));
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a chat mounted in the app observes the same way; typing in it does not end the request, and its document stays a page of the turn after the chat unmounts", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Check the chat page and then the settings.";
    script(
      prompt,
      "Both pages look right.",
      call("app_observe", { intent: "Look at the app" }, results),
      // Leaves the chat's page: the chat unmounts.
      call("app_observe", { intent: "Look at the app", route: "/settings" }, results),
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await open("chat?name=observe", "Chat");
    try {
      await untilComposer(tab, CHAT);
      await markDocument(tab);
      const answer = await holdCommand(tab, "app_started");
      await sendIn(tab, CHAT, prompt);
      await answer.held;
      // Trusted keys in the chat while its request is open.
      await tab.pw.locator(CHAT).getByLabel("Message", { exact: true }).click();
      await tab.pw.keyboard.type("are you still looking?");
      expect(await frameOf(tab)).toMatchObject({ shown: true });
      answer.release();

      await poll(
        "the turn never reached its reply",
        async () => results.length,
        (count) => count === 3,
        180_000,
      );
      expect(results[0], JSON.stringify(results[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/chat?name=observe",
        page: { route: "/chat?name=observe" },
      });
      // The chat is not the page it sends: its own text is no row.
      const chatRows = rowsOf(results[0]);
      expect(chatRows).toContain("Chat");
      expect(chatRows.join("\n")).not.toContain(prompt);
      expect(chatRows.join("\n")).not.toContain("are you still looking?");
      expect(results[1], JSON.stringify(results[1]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/chat?name=observe",
        page: { route: "/settings" },
      });
      expect(rowsOf(results[1])).toContain("Settings");
      // The chat unmounted with its page; the document is still a page of the conversation.
      expect(results[2], JSON.stringify(results[2]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/settings",
        page: { route: "/settings" },
      });
      expect(await address(tab)).toBe("/settings");
      expect(await tab.exists(CHAT)).toBe(false);
      expect(await sameDocument(tab)).toBe(true);

      // Back returns to the chat, which shows the turn it ran.
      await tab.pw.goBack();
      await untilChatReply(tab, CHAT, "Both pages look right.");
      expect(await address(tab)).toBe("/chat?name=observe");
      expect(await sameDocument(tab)).toBe(true);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("the switch off refuses app-use-off, and no request reaches the page", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Look at the page with the app switched off.";
    script(
      prompt,
      "I could not look at the app.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await subscribed("tasks", "Tasks");
    try {
      await tab.pw.locator(`${PANEL} [data-conversation-action="message-settings"]`).click();
      const control = tab.pw.locator("[data-conversation-app-use]");
      await control.waitFor({ state: "visible" });
      await control.getByText("Agent can use the app", { exact: true }).click();
      await expect
        .poll(() => control.getByRole("switch").isChecked(), { timeout: 10_000 })
        .toBe(false);
      await tab.pw.keyboard.press("Escape");
      await sendPrompt(tab, prompt);
      await untilReply(tab, "I could not look at the app.");
      expect(refusal(results[0])).toBe("app-use-off");
      expect(typesOf(tab)).toEqual([]);
      expect(await panelText(tab)).toContain("Could not use the app: turned off for this chat");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a second conversation's request during the first refuses tab-busy", async () => {
    await ready();
    const first: Json[] = [];
    const second: Json[] = [];
    const panelPrompt = "Look at the page from the panel.";
    const chatPrompt = "Look at the page from the chat.";
    script(
      panelPrompt,
      "The panel saw the page.",
      call("app_observe", { intent: "Look at the app" }, first),
    );
    script(
      chatPrompt,
      "The tab is busy.",
      call("app_observe", { intent: "Look at the app" }, second),
    );
    // One document, two conversations: Helm's and the chat mounted in the app. The chat becomes
    // the selection of a panel that has none as it appears (`helm-panel.tsx`), so the panel's own
    // conversation is made after it did.
    const tab = await open("chat?name=busy", "Chat");
    try {
      await embeddedPanel(tab);
      await untilComposer(tab, CHAT);
      await ensureConversation(tab, false, true);
      const answer = await holdCommand(tab, "app_result");
      await sendPrompt(tab, panelPrompt);
      await answer.held;
      await sendIn(tab, CHAT, chatPrompt);
      await untilChatReply(tab, CHAT, "The tab is busy.");
      expect(refusal(second[0])).toBe("tab-busy");
      // The first request was not disturbed.
      expect(first).toEqual([]);
      answer.release();
      await untilReply(tab, "The panel saw the page.");
      expect(first[0], JSON.stringify(first[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        page: { route: "/chat?name=busy" },
      });
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a request nobody answers ends app-timeout at the host's deadline and the frame hides", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Look at a page that never answers.";
    script(
      prompt,
      "The tab did not answer.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await subscribed("tasks", "Tasks");
    try {
      deadlineMs = 1_500;
      // The page's first word never reaches the host.
      const silence = await holdCommand(tab, "app_started");
      await sendPrompt(tab, prompt);
      await silence.held;
      expect(await frameOf(tab)).toMatchObject({ shown: true });
      await untilReply(tab, "The tab did not answer.");
      expect(refusal(results[0])).toBe("app-timeout");
      // The request closed in the chat's state: the page stops and hides the frame.
      await untilFrameGone(tab);
      silence.release();
      expect(await panelText(tab)).toContain(
        "Could not use the app: the tab did not answer in time",
      );
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  // The cancelled call also releases its response fence on the agent's socket: with it held, this
  // stack's close would never return.
  test("the composer's Stop ends the turn and its request with it: the tool call's signal reaches the tab", async () => {
    await ready();
    const stopped: Json[] = [];
    const results: Json[] = [];
    const prompt = "Look at the page until I stop the turn.";
    const again = "Look at the page once more.";
    script(prompt, "Never said.", call("app_observe", { intent: "Look at the app" }, stopped));
    script(
      again,
      "The page answered after the stop.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await subscribed("tasks", "Tasks");
    try {
      const silence = await holdCommand(tab, "app_started");
      await sendPrompt(tab, prompt);
      await silence.held;
      expect(await frameOf(tab)).toMatchObject({ shown: true });
      await tab.pw.locator(`${PANEL} [data-helm-action="abort"]`).click();
      // Well inside the request's own deadline (60 s): the abort closed it, not the clock.
      await tab.until(
        "the frame never hid after the composer's Stop",
        (selector) => document.querySelector(selector) === null,
        FRAME_BOX,
        20_000,
      );
      silence.release();
      await tab.until(
        "the turn never ended",
        (at) => document.querySelector(at)?.getAttribute("data-connection") !== "running",
        PANEL,
      );
      // The cancelled call answers nobody: its row claims no timeout.
      expect(await panelText(tab)).not.toContain("the tab did not answer in time");
      // Nothing is left open: the conversation's next request runs at once.
      await sendPrompt(tab, again);
      await untilReply(tab, "The page answered after the stop.");
      expect(results[0], JSON.stringify(results[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        page: { route: "/tasks" },
      });
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a carrier dropped and reopened by the same document does not end the request", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Look at the page across a dropped connection.";
    script(
      prompt,
      "The page answered after the drop.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await subscribed("tasks", "Tasks", carrierDropper);
    try {
      const client = await tab.clientId();
      const answer = await holdCommand(tab, "app_started");
      await sendPrompt(tab, prompt);
      await answer.held;
      const carriers = tab.carriers.length;
      await tab.pw.evaluate(() => (globalThis as { __dropCarrier?: () => void }).__dropCarrier!());
      await poll(
        "the page never reopened its carrier",
        async () => tab.carriers.length,
        (count) => count > carriers,
      );
      // The chat's stream is back on the new carrier.
      await embeddedPanel(tab);
      await tab.until(
        "the chat never resumed its turn",
        (at) => document.querySelector(at)?.getAttribute("data-connection") === "running",
        PANEL,
      );
      expect(await frameOf(tab)).toMatchObject({ shown: true });
      answer.release();
      await untilReply(tab, "The page answered after the drop.");
      expect(results[0], JSON.stringify(results[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/tasks",
        page: { route: "/tasks" },
      });
      // The same document, which ran the request once.
      expect(await tab.clientId()).toBe(client);
      expect(typesOf(tab)).toEqual(["app_started", "app_result"]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a reload during a request ends it document-replaced with the new document's observation; the tab id survives", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Look at the page across a reload.";
    script(
      prompt,
      "The reloaded page answered.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const tab = await subscribed("tasks", "Tasks");
    try {
      const client = await tab.clientId();
      const id = await tabId(tab);
      // The first document's answer never arrives: it reloads under the open request. Nor does
      // the one more post it makes of an answer lost in transport, if it lives to make it.
      const answered = deferred();
      await tab.pw.route(COMMANDS, async (route) => {
        const posted = route.request();
        const mine = posted.headers()["x-karst-project-client"] === client;
        if (!mine || !(posted.postData() ?? "").includes('"app_result"')) return route.fallback();
        answered.resolve();
      });
      await sendPrompt(tab, prompt);
      await answered.promise;
      await tab.pw.reload();
      await untilReply(tab, "The reloaded page answered.");
      expect(results[0], JSON.stringify(results[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "document-replaced",
        // Of the first document's `app_started`.
        from: "/tasks",
        page: { route: "/tasks" },
      });
      expect(rowsOf(results[0])).toContain("Call the bank");
      expect(await tab.clientId()).not.toBe(client);
      // Both documents named the same tab: that is how the host followed the reload.
      expect(await tabId(tab)).toBe(id);
      expect(new Set(tab.carriers)).toEqual(new Set([id]));
      // The old document started and answered into the hold, once more when it lived to see that
      // post fail; the new one started and answered.
      const types = typesOf(tab);
      expect(types.filter((type, at) => type !== "app_result" || at !== 2)).toEqual([
        "app_started",
        "app_result",
        "app_started",
        "app_result",
      ]);
      expect([4, 5]).toContain(types.length);
      expect(await panelText(tab)).toMatch(/Look at the app\s*\/tasks\s*page replaced/u);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a turn steered from a second page still observes the first page", async () => {
    await ready();
    const before: Json[] = [];
    const results: Json[] = [];
    const prompt = "Look at my page and wait for more.";
    const steer = "Now look again, as steered from elsewhere.";
    // The model's first answer waits until the steer is queued behind it.
    const thinking = { hold: deferred(), held: deferred() };
    holds.push(thinking.hold);
    provider!.add({
      prompt,
      steps: [{ ...call("app_observe", { intent: "Look at the app" }, before), ...thinking }],
    });
    script(
      steer,
      "Both looks saw the first page.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    const first = await subscribed("tasks", "Tasks");
    const second = await open("settings", "Settings");
    try {
      const conversationId = await first.pw.evaluate(() =>
        sessionStorage.getItem("karst.helm.selected-session.v1"),
      );
      await sendPrompt(first, prompt);
      await thinking.held.promise;
      // The second page opens the same conversation and steers its running turn.
      await embeddedPanel(second);
      await second.pw.evaluate((id) => {
        (globalThis as unknown as Record<symbol, { select(id: string): void }>)[
          Symbol.for("karst.helm.page-selection.v1")
        ]!.select(id!);
      }, conversationId);
      await second.until(
        "the second page never showed the running turn",
        (at) => document.querySelector(at)?.getAttribute("data-connection") === "running",
        PANEL,
      );
      const steered = second.pw.waitForResponse(
        (response) =>
          COMMANDS.test(new URL(response.url()).pathname) &&
          (response.request().postDataJSON() as Json | null)?.command?.type === "steer",
      );
      await sendPrompt(second, steer);
      expect((await steered).status()).toBe(200);
      thinking.hold.resolve();
      await untilReply(first, "Both looks saw the first page.");
      expect(results[0], JSON.stringify(results[0]).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/tasks",
        page: { route: "/tasks" },
      });
      expect(rowsOf(results[0])).toContain("Call the bank");
      // Only the first page ran requests: one before the steer, one after.
      expect(typesOf(first)).toEqual(["app_started", "app_result", "app_started", "app_result"]);
      expect(typesOf(second)).toEqual([]);
      expect(await address(second)).toBe("/settings");
    } finally {
      await first.pw.close();
      await second.pw.close();
    }
  }, 600_000);

  test("the standalone panel refuses app-detached: its page shows no app", async () => {
    await ready();
    const results: Json[] = [];
    const prompt = "Look at the app from a page without one.";
    script(
      prompt,
      "There is no app on this page.",
      call("app_observe", { intent: "Look at the app" }, results),
    );
    // This document reads no release (its snapshot request fails and its feed stays silent), so no
    // application mounts and the shell shows its own panel. It links no release stylesheet, as a
    // project without an active release serves it: a document that links one holds the standalone
    // panel while its client waits for that release. It is connected and on the feed, so only what
    // its message says of the app refuses the call.
    const tab = await watchedTab(`${url}tasks`, undefined, async (page) => {
      await page.route(
        (at) => at.pathname === "/tasks",
        async (route) => {
          if (route.request().resourceType() !== "document") return route.fallback();
          const response = await route.fetch();
          const html = await response.text();
          const unlinked = html.replace(
            /<link rel="stylesheet" data-release-stylesheet [^>]*>/u,
            "",
          );
          if (unlinked === html) throw new Error("the document links no release stylesheet");
          await route.fulfill({ response, body: unlinked });
        },
      );
      await page.route(
        (at) => at.pathname === SNAPSHOT,
        (route) => route.abort("connectionrefused"),
      );
      await addStreamMuxObserver(page);
      await page.addInitScript((feed) => {
        (
          globalThis as unknown as { __karstStreamMux: { hold(path: string): void } }
        ).__karstStreamMux.hold(feed);
      }, FEED);
    });
    const standalone = "[data-helm-standalone] [data-helm-panel]";
    try {
      await tab.until(
        "the standalone panel never connected",
        (at) => document.querySelector(at)?.getAttribute("data-link") === "open",
        standalone,
        60_000,
      );
      await ensureConversation(tab, true);
      await sendPrompt(tab, prompt, true);
      await untilReply(tab, "There is no app on this page.", true);
      expect(refusal(results[0])).toBe("app-detached");
      expect(results[0]!.diagnostics[0].message).toContain("a page that shows no app");
      expect(typesOf(tab)).toEqual([]);
      expect(await panelText(tab, standalone)).toContain(
        "Could not use the app: no tab with the app",
      );
    } finally {
      await tab.pw.close();
    }
  }, 600_000);
});

// ---- the catalog project ----

/** Throws in the interpreter (KST_INTERPRETED_FORM_UNSUPPORTED); the cast passes the gate. */
const THROW = "const v = undefined as unknown as () => void;\n      v();";
const catalogSettings = (text: string) => `import { createSignal } from "solid-js";
export default function Settings() {
  const [name, setName] = createSignal("Ada Lovelace");
  return (
    <main>
      <h1 id="title">Settings</h1>
      <p id="settings">${text}</p>
      <label for="display">Display name</label>
      <input id="display" value={name()} onInput={(event) => setName(event.currentTarget.value)} />
      <label for="secret">Password</label>
      <input id="secret" type="password" value="hunter2" />
      <input id="nickname" aria-label="Nickname" />
      <button id="save" onClick={() => setName("Saved")}>Save settings</button>
    </main>
  );
}
`;
/** A switch, a radio group and 100 rows with a checkbox each, all from the catalog. */
const CHECKS_PAGE = `import {
  Checkbox,
  RadioGroup,
  RadioGroupItem,
  RadioGroupItemLabel,
  SwitchControl,
  SwitchLabel,
  SwitchRoot,
  SwitchThumb,
} from "karst/catalog";
const ROWS = Array.from({ length: 100 }, (_, index) => index + 1);
export default function Checks() {
  return (
    <main>
      <h1 id="title">Checks</h1>
      <SwitchRoot class="flex items-center gap-2" defaultChecked>
        <SwitchControl>
          <SwitchThumb />
        </SwitchControl>
        <SwitchLabel>Notifications</SwitchLabel>
      </SwitchRoot>
      <RadioGroup defaultValue="weekly" aria-label="Digest">
        {["daily", "weekly"].map((value) => (
          <RadioGroupItem value={value}>
            <RadioGroupItemLabel>{value}</RadioGroupItemLabel>
          </RadioGroupItem>
        ))}
      </RadioGroup>
      <table>
        <tbody>
          {ROWS.map((row) => (
            <tr>
              <td>
                <Checkbox aria-label={\`Select row \${row}\`} defaultChecked={row === 2} />
              </td>
              <td>Row {row}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
`;
/** A catalog table of 40 plants on one page; the second has no supplier. */
const PLANTS_PAGE = `import { DataTable } from "karst/catalog";
const PLANTS = Array.from({ length: 40 }, (_, index) => ({
  name: \`Plant \${index + 1}\`,
  pot: \`\${4 + 2 * (index % 3)} inch\`,
  supplier: index === 1 ? "" : "Kew",
}));
export default function Plants() {
  return (
    <main>
      <h1 id="title">Plants</h1>
      <DataTable
        data={PLANTS}
        pageSize={40}
        columns={[
          { key: "name", header: "Name" },
          { key: "pot", header: "Pot size" },
          { key: "supplier", header: "Supplier" },
        ]}
      />
    </main>
  );
}
`;
/** A table composed in project source from the catalog's parts; a project component renders each row. */
const STOCK_PAGE = `import { For } from "solid-js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "karst/catalog";
const STOCK = [
  { name: "Fern", pot: "6 inch", supplier: "" },
  { name: "Ivy", pot: "4 inch", supplier: "Kew" },
];
function StockRow(props: { plant: (typeof STOCK)[number] }) {
  return (
    <TableRow>
      <TableCell>{props.plant.name}</TableCell>
      <TableCell>{props.plant.pot}</TableCell>
      <TableCell>{props.plant.supplier}</TableCell>
    </TableRow>
  );
}
export default function Stock() {
  return (
    <main>
      <h1 id="title">Stock</h1>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Pot size</TableHead>
            <TableHead>Supplier</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <For each={STOCK}>{(plant) => <StockRow plant={plant} />}</For>
        </TableBody>
      </Table>
    </main>
  );
}
`;
/** What a page can do wrong, each on a button; the fragile part throws in an effect. */
const FAULTS_PAGE = `import { createEffect, createSignal, Show } from "solid-js";
function Fragile() {
  createEffect(
    () => true,
    () => {
      ${THROW}
    },
  );
  return <p id="fragile">Fragile part</p>;
}
export default function Faults() {
  const [fragile, setFragile] = createSignal(false);
  return (
    <main>
      <h1 id="title">Faults</h1>
      <button id="effect" onClick={() => setFragile(true)}>Mount the fragile part</button>
      <button id="console" onClick={() => console.error("the console said no", 7)}>Log an error</button>
      <a id="deep" href="/settings?tab=profile#name">Profile settings</a>
      <Show when={fragile()}>
        <Fragile />
      </Show>
    </main>
  );
}
`;
/** A page whose render reads a server function that fails. */
const STATS_PAGE = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { stats } from "../server/stats";
const read = query(stats, "stats");
export default function Stats() {
  const value = createMemo(() => read());
  return <main><h1 id="title">Stats</h1><p id="stats">Total {value()}</p></main>;
}
`;
/**
 * An ES module whose handler fails with a native TypeError: the host records such a failure for a
 * chat that can read server failures. An authored `throw` would be coded and recorded nowhere.
 */
const STATS_SERVER = `"use esm";
import { GET } from "@solidjs/web/server-functions";
export const stats = GET(async (): Promise<string> => {
  "use server";
  const counted = undefined as unknown as { total: () => string };
  return counted.total();
});
`;
/** What a page says of that crash: the query's Router name and a fixed text, nothing of the server's. */
const STATS_CRASH =
  'query "stats": the server function this query calls failed, not this component';
/** A page whose own `Errored` catches what its list throws, unless `fixed`. */
const boardPage = (fixed: boolean) => `import { Errored } from "solid-js";
const cards = (): string[] => ${fixed ? '["Plan the launch"]' : '{\n  throw new Error("The board data is missing");\n}'};
export default function Board() {
  return (
    <main>
      <h1 id="title">Board</h1>
      <Errored fallback={<p id="board-failed">The board could not be loaded.</p>}>
        <ul>{cards().map((card) => <li class="card">{card}</li>)}</ul>
      </Errored>
    </main>
  );
}
`;
const CATALOG_PAGES: Readonly<Record<string, string>> = {
  "src/routes/index.tsx": `export default function Home() {\n  return <main><h1 id="title">Home</h1><a href="/tasks">Tasks</a><input id="note" aria-label="Note" /></main>;\n}\n`,
  "src/routes/settings.tsx": catalogSettings("Settings 0"),
  "src/routes/checks.tsx": CHECKS_PAGE,
  "src/routes/plants.tsx": PLANTS_PAGE,
  "src/routes/stock.tsx": STOCK_PAGE,
  "src/routes/faults.tsx": FAULTS_PAGE,
  "src/routes/stats.tsx": STATS_PAGE,
  "src/server/stats.ts": STATS_SERVER,
  "src/routes/board.tsx": boardPage(false),
  "src/routes/chat.tsx": CHAT_PAGE.replace(
    "export function ChatPage",
    "export default function ChatPage",
  ).replace(
    '<h1 id="title">Chat</h1>',
    '<h1 id="title">Chat</h1><button id="ping" onClick={() => undefined}>Ping</button>',
  ),
};

/** The task list page's `CollectionPage` instance and the key of its `RecordList` child. */
let tasksList: TasksList | undefined;

/** A tab of the catalog project on `path` once `shown` is visible, subscribed to a new conversation. */
async function catalogTab(path: string, shown = "#title", init?: () => void): Promise<OpenTab> {
  if (project !== "catalog") {
    await stop();
    project = "catalog";
  }
  await ready();
  const tab = await watchedTab(`${url}${path}`, init);
  await tab.pw.locator(shown).first().waitFor({ state: "visible", timeout: 120_000 });
  await embeddedPanel(tab);
  await ensureConversation(tab, false, true);
  return tab;
}

/** One `app_observe` of a turn: its arguments, and what the test does to the page before it. */
interface Look {
  readonly args?: Readonly<Record<string, unknown>>;
  /**
   * Runs once the model's request for this call arrived and before the call. An overlay opened
   * before the turn would close on the click that sends the message, and a modal one keeps the
   * pointer from Helm's composer.
   */
  readonly arrange?: () => Promise<void>;
}

let turns = 0;
/** One turn of the tab's Helm conversation that calls `app_observe` once per look; the results. */
async function looks(tab: OpenTab, ...stages: readonly Look[]): Promise<Json[]> {
  const results: Json[] = [];
  const n = ++turns;
  const prompt = `Look at the app (${n}).`;
  const gates = stages.map(() => ({ hold: deferred(), held: deferred() }));
  holds.push(...gates.map((gate) => gate.hold));
  provider!.add({
    prompt,
    steps: [
      ...stages.map((stage, at) => ({
        ...call("app_observe", { intent: "Look at the app", ...stage.args }, results),
        ...gates[at]!,
      })),
      { kind: "text", chunks: [`Seen (${n}).`] },
    ],
  });
  await sendPrompt(tab, prompt);
  for (const [at, stage] of stages.entries()) {
    await gates[at]!.held.promise;
    await stage.arrange?.();
    gates[at]!.hold.resolve();
  }
  await untilReply(tab, `Seen (${n}).`);
  expect(results).toHaveLength(stages.length);
  return results;
}

/** A turn with one `app_observe`; its result. */
const look = async (
  tab: OpenTab,
  args: Readonly<Record<string, unknown>> = {},
  arrange?: () => Promise<void>,
): Promise<Json> => (await looks(tab, { args, ...(arrange === undefined ? {} : { arrange }) }))[0]!;

/** How many targets each role has. */
function roleCounts(targets: readonly Json[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { role } of targets) counts[role as string] = (counts[role as string] ?? 0) + 1;
  return counts;
}

const named = (targets: readonly Json[], role: string) =>
  targets.filter((target) => target.role === role).map((target) => String(target.name));

/** The targets of the page itself: the CRUD pages' shell puts its links before them. */
const own = (targets: readonly Json[]) =>
  targets.filter((target) => !String(target.source).includes("src/components/app-shell.tsx"));

/** A target row without its handle, source site and use. */
const plain = ({ t: _t, source: _source, uses: _uses, ...row }: Json): Json => row;

const ROW_MENU = "main tbody [data-slot=action-menu] > button";
const DIALOG_FORM = "[role=dialog] form";
const ASSIGNEE = `${DIALOG_FORM} button[aria-label="Assignee"]`;
const OPTION = "[role=listbox] [role=option]";

describe("what app_observe reports of a catalog project in Chrome", () => {
  test("a save of a page no tab shows names the route to observe, from source_edit and from application_write; the observation lists the page's fields with their values and nothing of Helm", async () => {
    const tab = await catalogTab("");
    try {
      const results: Json[] = [];
      const prompt = "Change the settings page and the task list, then check the settings.";
      script(
        prompt,
        "The settings page shows the change.",
        call(
          "source_edit",
          {
            target: PROJECT,
            files: [
              {
                kind: "write",
                path: "src/routes/settings.tsx",
                source: catalogSettings("Settings saved"),
              },
            ],
          },
          results,
        ),
        call(
          "application_write",
          {
            operations: [
              {
                kind: "instance.update",
                id: tasksList!.id,
                changes: {
                  fills: {
                    list: {
                      kind: "child-template",
                      key: tasksList!.childKey,
                      template: { library: "RecordList" },
                      fills: { emptyText: { kind: "literal", value: "Nothing planned yet." } },
                    },
                  },
                },
              },
            ],
          },
          results,
        ),
        call("app_observe", { intent: "Look at the app", route: "/settings" }, results),
      );
      // A page whose control the person edited is never left, so neither save's release follows
      // the tab to the page it changed (Source previews).
      await tab.pw.locator("#note").fill("a draft");
      await sendPrompt(tab, prompt);
      await untilReply(tab, "The settings page shows the change.");
      const [saved, written, observed] = results;
      // The tab on / mounts neither page: each save names the route of the page it changed.
      expect(saved, JSON.stringify(saved)).toMatchObject({
        status: "saved",
        rendered: { outcome: "not-observed", observe: { routes: ["/settings"] } },
      });
      expect(written, JSON.stringify(written)).toMatchObject({
        status: "saved",
        rendered: { outcome: "not-observed", observe: { routes: ["/tasks"] } },
      });
      expect(observed, JSON.stringify(observed).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        ended: "completed",
        from: "/",
        page: { route: "/settings" },
      });
      expect(rowsOf(observed)).toContain("Settings saved");

      const targets = targetsOf(observed);
      expect(targets.map((target) => target.t)).toEqual(targets.map((_, index) => index + 1));
      // A field carries its value, a secret one only that it is filled, an empty one neither. A
      // label beside its field is no row.
      expect(own(targets).map(plain)).toEqual([
        { role: "textbox", name: "Display name", value: "Ada Lovelace", inViewport: true },
        { role: "textbox", name: "Password", type: "password", filled: true, inViewport: true },
        { role: "textbox", name: "Nickname", inViewport: true },
        { role: "button", name: "Save settings", inViewport: true },
      ]);
      expect(JSON.stringify(observed)).not.toContain("hunter2");
      // The rest is the app's own shell: nothing of Helm's panel, which is open beside it.
      const shell = targets.filter((target) => !own(targets).includes(target));
      expect(roleCounts(shell)).toEqual({ link: shell.length });
      expect(await tab.exists(`${PANEL} button`)).toBe(true);
      // A target's source is the site of its element row.
      const button = targets.find((target) => target.name === "Save settings")!;
      const row = (observed!.page.text as string[])
        .map(textRow)
        .find((element) => element.text === "Save settings")!;
      expect(button.source).toBe(row.source);
      expect(button.source).toMatch(/^src\/routes\/settings\.tsx#\w+:\w+$/u);
      // The tool row decodes a result that carries targets and a log.
      expect(await panelText(tab)).toMatch(/\/settings/u);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a CRUD list, its create dialog, a select opened in the dialog and a row menu: each control once, and only those of the open layer", async () => {
    const tab = await catalogTab("tasks", 'main tbody tr a[href^="/tasks/"]');
    try {
      const list = targetsOf(await look(tab));
      // One checkbox per row and the header's; each row's link and menu once.
      expect(named(list, "checkbox")).toEqual([
        "Select all rows",
        expect.stringMatching(/^Select row /u),
        expect.stringMatching(/^Select row /u),
        expect.stringMatching(/^Select row /u),
      ]);
      expect(named(own(list), "link")).toEqual([
        "Draft the plan",
        "Review the design",
        "Write the tests",
      ]);
      expect(named(list, "button")).toEqual([
        "New",
        "todo",
        "doing",
        "done",
        "Assignee",
        "Title",
        "Status",
        "Priority",
        "Actions for Draft the plan",
        "Actions for Review the design",
        "Actions for Write the tests",
      ]);
      expect(roleCounts(own(list))).toEqual({ button: 11, searchbox: 1, checkbox: 4, link: 3 });
      expect(own(list).every((target) => target.inViewport === true)).toBe(true);
      expect(list.some((target) => "top" in target)).toBe(false);

      const [dialog, select, menu] = (
        await looks(
          tab,
          {
            arrange: async () => {
              await tab.pw.locator('main button:text-is("New")').first().click();
              await tab.pw.locator(ASSIGNEE).waitFor({ state: "visible", timeout: 60_000 });
            },
          },
          {
            arrange: async () => {
              await tab.pw.locator(ASSIGNEE).click();
              await tab.pw.locator(OPTION).first().waitFor({ state: "visible" });
              await expect
                .poll(() => tab.pw.locator(OPTION).allTextContents(), { timeout: 60_000 })
                .toContain("Linus Torvalds");
            },
          },
          {
            arrange: async () => {
              // Each layer closes with its own exit: the next key waits for it.
              await tab.pw.keyboard.press("Escape");
              await tab.pw.locator("[role=listbox]").waitFor({ state: "detached" });
              await tab.pw.keyboard.press("Escape");
              await tab.pw.locator(DIALOG_FORM).waitFor({ state: "detached" });
              await tab.pw.locator(ROW_MENU).first().click();
              await tab.pw.locator("[role=menuitem]").first().waitFor({ state: "visible" });
            },
          },
        )
      ).map(targetsOf);
      // The modal dialog: nothing behind it, its controls once each and on top. Neither the
      // overlay nor the dialog itself is a row.
      expect(dialog!.map(plain)).toEqual(
        [
          { role: "textbox", name: "Title" },
          { role: "button", name: "Status Select...", expanded: false },
          { role: "button", name: "Priority Select...", expanded: false },
          { role: "button", name: "Assignee Select...", expanded: false },
          { role: "button", name: "Cancel" },
          { role: "button", name: "Create" },
          { role: "button", name: "Dismiss" },
        ].map((row) => ({ ...row, inViewport: true, top: true })),
      );
      // The select's options are the open layer, after the dialog's controls. The list does not
      // hide the dialog from assistive technology, so its controls stay rows, no longer on top;
      // the trigger reads expanded.
      expect(select!.map(plain)).toEqual([
        ...dialog!
          .map(plain)
          .map(({ top: _top, ...row }) =>
            row.name === "Assignee Select..." ? { ...row, expanded: true } : row,
          ),
        ...["Ada Lovelace", "Grace Hopper", "Linus Torvalds"].map((name) => ({
          role: "option",
          name,
          inViewport: true,
          top: true,
        })),
      ]);
      expect(menu!.map(plain)).toEqual(
        ["Mark done", "Edit", "Delete"].map((name) => ({
          role: "menuitem",
          name,
          inViewport: true,
          top: true,
        })),
      );
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("100 catalog checkboxes are 100 targets beside one per switch and radio; in viewport is read off the layout", async () => {
    const tab = await catalogTab("checks");
    try {
      const result = await look(tab);
      const targets = own(targetsOf(result));
      expect(roleCounts(targets)).toEqual({ switch: 1, radio: 2, checkbox: 100 });
      expect(targets.slice(0, 3).map(plain)).toEqual([
        { role: "switch", name: "Notifications", checked: true, inViewport: true },
        { role: "radio", name: "daily", inViewport: true },
        { role: "radio", name: "weekly", checked: true, inViewport: true },
      ]);
      const boxes = targets.slice(3);
      expect(boxes.map((target) => target.name)).toEqual(
        Array.from({ length: 100 }, (_, index) => `Select row ${index + 1}`),
      );
      expect(
        boxes.filter((target) => target.checked === true).map((target) => target.name),
      ).toEqual(["Select row 2"]);
      // The window shows the first rows and not the last: the page is taller than it.
      const shown = boxes.map((target) => target.inViewport === true);
      const visible = shown.lastIndexOf(true) + 1;
      expect(visible).toBeGreaterThan(5);
      expect(visible).toBeLessThan(100);
      expect(shown).toEqual(boxes.map((_, index) => index < visible));
      // Nothing of the target list was cut.
      expect(
        ((result.page.incomplete ?? []) as Json[]).map((row) => row.reason),
        JSON.stringify(result.page.incomplete),
      ).not.toContain("targets-bound");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a catalog table reads as one line per row, cells apart and an empty one kept: its first 30 rows and a count of the rest", async () => {
    const tab = await catalogTab("plants");
    try {
      const result = await look(tab);
      const text = result.page.text as string[];
      const first = text.indexOf("  Name | Pot size | Supplier");
      // The table is one row of the capture, its use in the page, with no text outside its rows.
      expect(text[first - 1], JSON.stringify(text)).toMatch(
        /^@ src\/routes\/plants\.tsx#Plants:s\d+$/u,
      );
      // The header is a row as any other: 41 rows, 30 kept.
      expect(text.slice(first, text.indexOf("  +11 rows") + 1)).toEqual([
        "  Name | Pot size | Supplier",
        ...Array.from(
          { length: 29 },
          (_, index) =>
            `  Plant ${index + 1} | ${4 + 2 * (index % 3)} inch | ${index === 1 ? "" : "Kew"}`,
        ),
        "  +11 rows",
      ]);
      expect(result.page.incomplete).toContainEqual({ reason: "rows-bound", count: 11 });
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a table composed of the catalog's row and cell components reads as one region at the Table's use, each cell still a row of its own", async () => {
    const tab = await catalogTab("stock");
    try {
      const result = await look(tab);
      const text = result.page.text as string[];
      const first = text.indexOf("  Name | Pot size | Supplier");
      // The lines stand under the row of the `<Table>` use, header and body rows in order.
      expect(text[first - 1], JSON.stringify(text)).toMatch(
        /^@ src\/routes\/stock\.tsx#Stock:s\d+$/u,
      );
      expect(text.slice(first + 1, first + 3)).toEqual([
        "  Fern | 6 inch | ",
        "  Ivy | 4 inch | Kew",
      ]);
      expect(text[first + 3]).not.toMatch(/^ {2}/u);
      // Each cell with text is also the row of its use in the row component.
      const cells = text.flatMap(
        (row) => /^"(.+)" @ src\/routes\/stock\.tsx#StockRow:s\d+/u.exec(row)?.[1] ?? [],
      );
      expect(cells).toEqual(["Fern", "6 inch", "Ivy", "4 inch", "Kew"]);
      expect(
        ((result.page.incomplete ?? []) as Json[]).map((row) => row.reason),
        JSON.stringify(result.page.incomplete),
      ).not.toContain("rows-bound");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("a chat mounted in the app gives no targets", async () => {
    const tab = await catalogTab("chat?name=targets");
    try {
      await untilComposer(tab, CHAT);
      expect(await tab.pw.locator(`${CHAT} button`).count()).toBeGreaterThan(0);
      const result = await look(tab);
      expect(own(targetsOf(result)).map(plain)).toEqual([
        { role: "button", name: "Ping", inViewport: true },
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("the log: a console error, a component that throws in an effect (once), the Router's moves with their whole address, and a server function that fails during the call", async () => {
    const tab = await catalogTab("faults");
    try {
      // The first log of the conversation holds nothing: the result leaves it out, and the
      // `since` marker waits for the first log a result carries.
      expect(await look(tab)).not.toHaveProperty("log");

      // No save in this turn, on the page as it loaded.
      await tab.pw.locator("#console").click();
      await tab.pw.locator("#deep").click();
      await tab.untilText("#title", "Settings");
      expect(await address(tab)).toBe("/settings?tab=profile#name");
      await tab.pw.goBack();
      await tab.untilText("#title", "Faults");
      // Last, since the starter's Errored catches the effect's throw and shows ErrorState in the
      // page's place: the page's links are gone until a navigation.
      await tab.pw.locator("#effect").click();
      await tab.pw.locator('#app-content [data-slot="error-state"]').waitFor();
      // The Errored takes the throw: the browser raises no uncaught error for it.
      expect(tab.errors).toEqual([]);
      const second = await look(tab);
      expect(second.log, JSON.stringify(second.log)).toEqual({
        entries: [
          { kind: "console", level: "error", text: "the console said no 7" },
          { kind: "route", address: "/settings?tab=profile#name" },
          { kind: "route", address: "/faults" },
          // The effect's throw is the page failure its diagnostic reports.
          expect.objectContaining({
            kind: "page-failure",
            code: "KST_AUTHORED_CODE_FAILED",
            cause: "KST_INTERPRETED_FORM_UNSUPPORTED",
            component: "src/routes/faults.tsx#Fragile",
            text: "v is not a function",
          }),
        ],
        since: "agent-start",
      });

      // The page's read of a failing server function, during the call: the starter's Errored
      // shows ErrorState for it, the reading component reports the server function's crash as its
      // page failure, by the query's Router name, and the server's own row reports the error to a
      // chat that can read server failures.
      const third = await look(tab, { route: "/stats" });
      expect(third, JSON.stringify(third).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        from: "/faults",
        page: { route: "/stats" },
      });
      expect(rowsOf(third)).toContain("Something went wrong. Try again");
      // The fallback is the Stats read's, not the Fragile one shown before the navigation.
      expect(
        ((third.page.notices ?? []) as Json[]).find(
          (notice) => notice.code === "KST_ERROR_BOUNDARY_CAUGHT",
        ),
        JSON.stringify(third.page),
      ).toMatchObject({
        params: {
          route: "/stats",
          component: "src/routes/stats.tsx#Stats",
          // The notice names the read's cause, for a chat that subscribed after the report.
          message: STATS_CRASH,
        },
      });
      expect(third.log, JSON.stringify(third.log)).toEqual({
        entries: [
          // The Router commits the address once the route's read ended, here in failure. The
          // entry was recorded in the task that settled the page: the answer waited for its post.
          { kind: "route", address: "/stats" },
          // The committed route then renders Stats, whose read of the failed query throws.
          {
            kind: "page-failure",
            code: "KST_AUTHORED_CODE_FAILED",
            cause: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
            component: "src/routes/stats.tsx#Stats",
            text: STATS_CRASH,
          },
        ],
        serverFailures: [{ entry: "stats", text: expect.stringContaining("TypeError") }],
      });

      // Try again reads the query again, and the server function crashes again: the same failure,
      // which the component reports once.
      const [crashed] = await Promise.all([
        tab.pw.waitForResponse(
          (response) => response.url().includes("/_server/") && response.status() >= 500,
        ),
        tab.pw.locator('#app-content [data-slot="error-state"] button').click(),
      ]);
      await crashed.finished();
      await tab.pw.locator('#app-content [data-slot="error-state"]').waitFor();
      const fourth = await look(tab);
      expect(rowsOf(fourth)).toContain("Something went wrong. Try again");
      expect(fourth, JSON.stringify(fourth.log)).not.toHaveProperty("log");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("the log: an error logged just before a reload, and one logged as the document goes, are in the first result after it", async () => {
    // Registered before the shell's own listener, so what it logs is queued when the page's
    // reporter sends its last post: only a post that outlives the document can carry it.
    const tab = await catalogTab("faults", "#title", () => {
      addEventListener("pagehide", () => console.error("logged as the page went away"));
    });
    try {
      await look(tab);
      await Promise.all([
        tab.pw.waitForEvent("load"),
        tab.pw
          .evaluate(() => {
            console.error("logged just before the reload");
            location.reload();
          })
          // The reload may end the evaluation before it answers.
          .catch(() => undefined),
      ]);
      await tab.untilText("#title", "Faults", 120_000);
      await embeddedPanel(tab);
      const after = await look(tab);
      // Both documents are the tab's: the old one's last entries, then the new document.
      expect(
        (after.log.entries as Json[]).filter((entry) => entry.kind !== "release"),
        JSON.stringify([after.log, tab.events]),
      ).toEqual([
        { kind: "console", level: "error", text: "logged just before the reload" },
        { kind: "console", level: "error", text: "logged as the page went away" },
        { kind: "document", address: "/faults" },
      ]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("an observe that opens a list waits for its live reads: it lists the rows, not the loading fallback", async () => {
    const tab = await catalogTab("");
    try {
      const seen = await look(tab, { route: "/tasks" });
      const rows = rowsOf(seen).join(" ");
      expect(seen.settled, JSON.stringify(seen.pending)).toBeUndefined();
      expect(rows).toContain("Draft the plan");
      expect(rows).not.toContain("Loading");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("an observe right after a data tool write lists the written row", async () => {
    const tab = await catalogTab("tasks", 'main tbody tr a[href^="/tasks/"]');
    try {
      const results: Json[] = [];
      const prompt = "Add a task and look.";
      script(
        prompt,
        "Added.",
        call("load_tools", { groups: ["data"] }, results),
        call(
          "data_create",
          {
            collection: "task",
            data: [{ title: "Aardvark audit", status: "todo", priority: "low" }],
          },
          results,
        ),
        call("app_observe", { intent: "Look at the tasks" }, results),
      );
      await sendPrompt(tab, prompt);
      await untilReply(tab, "Added.");
      expect(results[1]).toMatchObject({ outcome: "created" });
      expect(rowsOf(results[2]).join(" ")).toContain("Aardvark audit");
    } finally {
      await tab.pw.close();
    }
  }, 600_000);

  test("an error the page's own Errored catches is a notice of the observation until a save fixes it", async () => {
    const tab = await catalogTab("board", "#board-failed");
    try {
      const caught = (result: Json | undefined): Json[] =>
        ((result?.page?.notices ?? []) as Json[]).filter(
          (notice) => notice.code === "KST_ERROR_BOUNDARY_CAUGHT",
        );
      const [broken] = await looks(tab, {});
      expect(broken, JSON.stringify(broken).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        page: { route: "/board" },
      });
      // The fallback is the page's own: no page failure, and the notice names what threw.
      expect(JSON.stringify(broken!.log ?? {})).not.toContain("page-failure");
      expect(caught(broken)).toMatchObject([
        {
          fault: "user",
          params: {
            route: "/board",
            component: "src/routes/board.tsx#Board",
            boundary: "src/routes/board.tsx#Board",
            message: "The board data is missing",
          },
        },
      ]);
      expect(caught(broken)[0]!.message).toContain(
        'On /board, Board (src/routes/board.tsx) threw "The board data is missing", and its own error boundary shows its fallback instead of its content.',
      );

      const results: Json[] = [];
      const prompt = "Fix the board and check it.";
      script(
        prompt,
        "The board shows its cards.",
        call(
          "source_edit",
          {
            target: PROJECT,
            files: [{ kind: "write", path: "src/routes/board.tsx", source: boardPage(true) }],
          },
          results,
        ),
        call("app_observe", { intent: "Check the board" }, results),
      );
      await sendPrompt(tab, prompt);
      await untilReply(tab, "The board shows its cards.");
      const [saved, fixed] = results;
      expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
      expect(rowsOf(fixed)).toContain("Plan the launch");
      expect(caught(fixed)).toEqual([]);
    } finally {
      await tab.pw.close();
    }
  }, 600_000);
});

// ---- a member's document ----

const MOUNT_NAME = "board";
/**
 * The member's project: the same app with one page that mounts a program and its chat and can
 * throw, and one whose render reads the failing server function. The app's own `Errored` shows its
 * fallback for a page that fails.
 */
const MEMBER_FILES: Readonly<Record<string, string>> = {
  ...FILES,
  "src/app.tsx": APP.replace(
    'import { Home } from "./home";',
    'import { Errored } from "solid-js";\nimport { Board } from "./board";\nimport { Home } from "./home";\nimport { Stats } from "./stats";',
  )
    .replace(
      '{ path: "/chat", component: ChatPage },',
      '{ path: "/chat", component: ChatPage },\n    { path: "/board", component: Board },\n    { path: "/stats", component: Stats },',
    )
    .replace(
      "{(props) => props.children}",
      '{(props) => <Errored fallback={<p id="page-failed">This page could not be shown.</p>}>{props.children}</Errored>}',
    ),
  "src/stats.tsx": STATS_PAGE.replace('"../server/stats"', '"./server/stats"').replace(
    "export default function Stats",
    "export function Stats",
  ),
  "src/server/stats.ts": STATS_SERVER,
  "src/board.tsx": `"use esm";
import { createSignal } from "solid-js";
import { Program, type ProgramHandle } from "karst/programs";
import { CompactChat } from "karst/chat";
export function Board() {
  const [handle, setHandle] = createSignal<ProgramHandle>();
  return <main>
    <h1 id="title">Board</h1>
    <button id="generate" onClick={() => { void handle()?.generate("Build my own board.", { persistence: "durable" }); }}>Generate</button>
    <button id="throw" onClick={() => { throw new Error("the board threw on purpose"); }}>Throw</button>
    <section id="board"><Program name="${MOUNT_NAME}" ref={setHandle} fallback={<p id="board-empty">No board yet</p>} /></section>
    <section id="chat"><CompactChat conversation={handle()?.conversation} /></section>
  </main>;
}
`,
};
const BOARD_PROGRAM = `export default function Main() {
  return <span id="board-label">member board</span>;
}
`;

describe("app observation in a member's document", () => {
  const LAN_NAME = "lan-o.test";
  const passwordOf = (email: string) => `a long password for ${email}`;

  test("with Helm withheld the frame shows, and its Stop ends the request stopped-by-user while the turn continues; the member's log has the page's errors without a source site or a server row", async () => {
    // A project with accounts on: a member's document carries no Helm, and a member's chat is
    // their own program's. The first stack closes.
    await stop();
    const results: Json[] = [];
    const prompt = "Look at my page until I stop you.";
    const reply = "Stopped, as you asked.";
    const statsPrompt = "Look at the stats page.";
    let programId = "";
    const scripted = await startConversationProvider([
      // The member's generation run fills the program the mount bound for it.
      {
        prompt: "Build my own board.",
        steps: [
          boundProgram(MOUNT_NAME, (id) => {
            programId = id;
          }),
          {
            kind: "call",
            name: "source_edit",
            get arguments() {
              return {
                files: [
                  {
                    kind: "write",
                    path: `karst-programs/${programId}/Main.tsx`,
                    source: BOARD_PROGRAM,
                  },
                ],
              };
            },
            expectResult: (result) => expect(result.status, JSON.stringify(result)).toBe("saved"),
          },
          { kind: "text", chunks: ["Your board is ready."] },
        ],
      },
      {
        prompt,
        steps: [
          call("app_observe", { intent: "Look at the app" }, results),
          { kind: "text", chunks: [reply] },
        ],
      },
      {
        prompt: statsPrompt,
        steps: [
          call("app_observe", { intent: "Look at the app", route: "/stats" }, results),
          { kind: "text", chunks: ["The stats page failed."] },
        ],
      },
    ]);
    failFastOn(() => scripted.failure);
    let project: AuthProject | undefined;
    try {
      const fixture = await surfacesFixture(MEMBER_FILES, {
        agent: AGENT,
        auth: { enabled: true, signup: "open" },
      });
      project = await startAuthProject({ fixture, provider: scripted, lanName: LAN_NAME });
      const { origin } = project;
      const submit = async (page: Page, email: string): Promise<void> => {
        await page.fill('#password-form input[name="email"]', email);
        await page.fill('#password-form input[name="password"]', passwordOf(email));
        await page.click("#password-submit");
        await page.waitForURL(`${origin}/`);
      };
      // The first account, through the admin link; then a member through the open sign-up.
      const link = project.output.find((line) => line.startsWith("admin link: "));
      expect(link, project.output.join("\n")).toBeDefined();
      const printed = new URL(link!.slice("admin link: ".length));
      const admin = await project.browser.newContext();
      const adminPage = await admin.newPage();
      await adminPage.goto(`${origin}${printed.pathname}${printed.search}`);
      await submit(adminPage, "admin@example.test");
      await admin.close();

      const member = await project.browser.newContext();
      const tab = await watchedTab(`${origin}/__karst/sign-in`, undefined, undefined, member);
      await tab.pw.click('[data-mode="sign-up"]');
      await submit(tab.pw, "member@example.test");
      await tab.pw.goto(`${origin}/board`);
      await tab.untilText("#title", "Board", 120_000);
      expect(await tab.exists("[data-helm-shell], [data-helm]")).toBe(false);
      await tab.untilText("#board-empty", "No board yet", 60_000);
      await tab.pw.click("#generate");
      await tab.untilText("#board-label", "member board", 180_000);
      await untilComposer(tab, CHAT);

      const silence = await holdCommand(tab, "app_started");
      await sendIn(tab, CHAT, prompt);
      await silence.held;
      await expectFrame(tab, { helm: false });
      // A real click: Stop is the one part of the frame that takes it.
      await tab.pw.locator(`${FRAME_BOX} button`).click();
      await untilFrameGone(tab);
      silence.release();
      await untilChatReply(tab, CHAT, reply);
      expect(refusal(results[0])).toBe("stopped-by-user");
      expect(typesOf(tab)).toEqual(["app_started", "app_stop"]);

      // The member's page throws, then the agent opens a page whose read fails on the server. The
      // route leaves the chat's page, so the result is read where the model received it.
      await tab.pw.locator("#throw").click();
      await sendIn(tab, CHAT, statsPrompt);
      await poll(
        "the stats observation never reached the model",
        async () => results.length,
        (count) => count === 2,
        180_000,
      );
      const observed = results[1]!;
      expect(observed, JSON.stringify(observed).slice(0, 2000)).toMatchObject({
        outcome: "ok",
        from: "/board",
        page: { route: "/stats" },
      });
      const entries = observed.log.entries as Json[];
      expect(entries, JSON.stringify(observed.log)).toContainEqual({
        kind: "error",
        text: "Error: the board threw on purpose",
      });
      // The app's `Errored` shows its fallback for the failed read, and the page failure is in the
      // log all the same: its code, the query's Router name and a fixed text, and nothing of the
      // project's source (no component, no location). The server's own row, with the error's
      // text, is for a chat that can read server failures.
      expect(rowsOf(observed)).toContain("This page could not be shown.");
      const failures = entries.filter((entry) => entry.kind === "page-failure");
      expect(failures, JSON.stringify(observed.log)).toEqual([
        {
          kind: "page-failure",
          code: "KST_AUTHORED_CODE_FAILED",
          cause: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          text: STATS_CRASH,
        },
      ]);
      expect(observed.log).not.toHaveProperty("serverFailures");
      expect(JSON.stringify(observed.log)).not.toContain("src/");
      // The caught-error notice names the same cause. Nothing the server holds is in the result:
      // not the error's class or message, the handler's module or its export's call.
      expect(
        ((observed.page.notices ?? []) as Json[])
          .filter((notice) => notice.code === "KST_ERROR_BOUNDARY_CAUGHT")
          .map((notice) => notice.params.message),
        JSON.stringify(observed.page),
      ).toEqual([STATS_CRASH]);
      expect(JSON.stringify(observed)).not.toMatch(/TypeError|Cannot read|server\/stats|total\(/u);
      await member.close();
    } finally {
      await project?.stop();
      await scripted.close();
      await cleanupSurfaces();
      failFastOn(undefined);
    }
  }, 600_000);
});

/**
 * Init script: wraps `fetch` before the shell binds it, so the test can end the document's carrier
 * (`globalThis.__dropCarrier`) as a lost connection does: the page's read fails and the gateway
 * sees the request go.
 */
function carrierDropper(): void {
  const scope = globalThis as unknown as { fetch: typeof fetch; __dropCarrier?: () => void };
  const original = scope.fetch.bind(scope);
  scope.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await original(input, init);
    const at = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (
      (init?.method ?? "GET").toUpperCase() !== "GET" ||
      at.pathname !== "/__karst/mux" ||
      response.body === null
    )
      return response;
    const reader = response.body.getReader();
    let drop: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        drop = () => {
          if (!open) return;
          open = false;
          const error = new TypeError("the test dropped the carrier");
          controller.error(error);
          void reader.cancel(error).catch(() => undefined);
        };
        void (async () => {
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              if (open) controller.enqueue(value);
            }
            if (open) controller.close();
          } catch (error) {
            if (open) controller.error(error);
          }
          open = false;
        })();
      },
      cancel: (reason) => reader.cancel(reason),
    });
    scope.__dropCarrier = () => drop();
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
