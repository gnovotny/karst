// @vitest-environment jsdom
// A chat is not the page it sends: what the real chat parts portal to the body (tooltips, pickers,
// menus, dialogs and the select inside a classifier form) enters neither the page snapshot nor its
// incomplete count, and no pick lands on it. The same catalog overlays used outside a chat are the
// author's page, so they do enter it.
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import {
  capturePageContextV1,
  inPageCaptureExcludedRoot,
} from "@karst/client-runtime/page-capture";
import { createPageObservation } from "@karst/client-runtime/page-observation";
import { flush } from "solid-js";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { installCatalogDomShims } from "../../catalog/test/solid-harness";
import { Chat, ChatComposer, ChatRoot } from "../src/chat";
import type { Conversation } from "../src/conversations";
import { startElementPicker } from "../src/element-picker";
import { ChatModelPicker } from "../src/model-picker";
import { ChatRoutePicker } from "../src/route-picker";
import type { SettingsChannel } from "../src/settings-channel";
import type { SettingsSnapshotV1 } from "../src/settings-protocol";
import { FakeFeed } from "./helpers/fake-helm-server";
import {
  askFeed,
  cleanup,
  formProvider,
  mount,
  opened,
  question,
  settled,
  useApplicationConversations,
} from "./helpers/application-conversations";

useApplicationConversations();
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());

/** A real capture: the observation has no registrations, as a page whose output is not tracked. */
function capture(root: Element) {
  const observation = createPageObservation({ tracking: true });
  cleanup.push(() => observation.dispose());
  return capturePageContextV1({ observation, root, selections: [], automatic: true }).snapshot;
}

/** `content` inside an application mount, with the author's own text beside it. */
function application(content: () => unknown): Element {
  return mount(() => (
    <div data-project-application="">
      <p>Author page</p>
      {content() as never}
    </div>
  )).querySelector("[data-project-application]")!;
}

function press(element: Element): void {
  element.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
  );
  element.dispatchEvent(
    new PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }),
  );
  (element as HTMLElement).click();
  flush();
}

/** Whatever `surface` selects is open with text; capturing now equals capturing with it closed. */
async function expectOutOfSnapshot(
  root: Element,
  before: ReturnType<typeof capture>,
  surface: string,
): Promise<void> {
  await settled(() => expect(document.querySelector(surface)?.textContent).toBeTruthy());
  expect(capture(root)).toEqual(before);
  expect(inPageCaptureExcludedRoot(document.querySelector(surface)!)).toBe(true);
}

const SNAPSHOT: SettingsSnapshotV1 = {
  revision: 1,
  generation: "g1",
  providers: [
    { id: "p", label: "Provider", methods: ["api-key"], credential: "saved", kinds: ["agent"] },
  ],
  models: [
    {
      provider: "p",
      id: "m",
      name: "Model M",
      thinkingLevels: ["low", "high"],
    },
  ],
  defaults: {},
  effectiveDefaults: {},
  projectSelection: null,
  launchSelection: { model: "p/default", reasoning: "low" },
  running: { status: "stopped" },
  overrides: { defaultModel: false, thinking: false },
  route: { settings: "ok", requested: null },
  classifier: {
    settings: "ok",
    provider: "typesafe",
    model: "jev-latest",
    models: [],
    nextSteps: false,
    chatTitles: false,
    helpers: false,
    spellCheck: true,
    credential: "none",
  },
};

const settings: SettingsChannel = {
  conversation: () => null,
  read: async () => SNAPSHOT,
  readLaunch: async () => ({
    revision: 1,
    launchSelection: SNAPSHOT.launchSelection,
    route: "agent",
    classifier: null,
    instructionSets: { projectDefault: [], options: [], groups: [] },
  }),
  command: async () => {
    throw new Error("no settings commands in this file");
  },
  nextLogin: async () => {
    throw new Error("no login in this file");
  },
  answer: async () => undefined,
};

const OPTIONS = ["alpha", "bravo", "charlie", "delta", "echo"];

/** A classifier pick with more options than radios: its form opens a select that portals to the body. */
function classifierPick(feed: FakeFeed, turnId: string): void {
  feed.event({
    type: "message_end",
    message: {
      role: "custom",
      customType: "karst-classifier",
      content: [{ type: "text", text: "Classifier request: pick" }],
      display: true,
      details: {
        format: 3,
        startedAt: 0,
        turnId,
        mode: "chat",
        route: "classifier-only",
        request: "pick",
        runId: "run_1",
        outcome: { next: "pending", summary: "Asked" },
        pending: {
          question: "Which status?",
          state: {},
          form: {
            kind: "pick",
            options: OPTIONS.map((key) => ({ key, label: `Option ${key}` })),
          },
        },
        trace: {},
      },
      timestamp: 1,
    },
  } as unknown as Parameters<FakeFeed["event"]>[0]);
  feed.action({ type: "classifier-waiting", waiting: { runId: "run_1", turnId } });
}

async function chatPage(feed: FakeFeed): Promise<{
  readonly conversation: Conversation;
  readonly root: Element;
}> {
  const conversation = await opened(feed);
  const root = application(() => <Chat conversation={conversation} />);
  await settled(() => expect(root.querySelector("[data-conversation-input]")).not.toBeNull());
  return { conversation, root };
}

describe("a chat's overlays stay out of the page snapshot", () => {
  test("its tooltips, Additional settings popover and send menu", async () => {
    const feed = new FakeFeed("chat-1");
    feed.state = { ...feed.state, session: { id: "chat-1" } };
    feed.event({ type: "agent_start" });
    const { root } = await chatPage(feed);
    const before = capture(root);
    expect(JSON.stringify(before)).toContain("Author page");

    const action = (name: string) =>
      root.querySelector<HTMLElement>(`[data-conversation-action='${name}']`)!;
    action("select-element").dispatchEvent(
      new PointerEvent("pointerenter", { bubbles: true, pointerType: "mouse" }),
    );
    action("select-element").focus();
    await expectOutOfSnapshot(root, before, "[role='tooltip']");

    action("message-settings").click();
    flush();
    await expectOutOfSnapshot(root, before, "[data-conversation-message-settings]");
    action("message-settings").click();
    flush();
    await settled(() =>
      expect(document.querySelector("[data-conversation-message-settings]")).toBeNull(),
    );

    action("send-options").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    flush();
    await expectOutOfSnapshot(root, before, "[data-conversation-action='follow-up']");
  });

  test("its route and model pickers", async () => {
    const feed = new FakeFeed("chat-1");
    feed.state = { ...feed.state, session: { id: "chat-1" } };
    const conversation = await opened(feed);
    const root = application(() => (
      <ChatRoot conversation={conversation}>
        <ChatComposer
          toolbar={
            <>
              <ChatRoutePicker settings={settings} />
              <ChatModelPicker settings={settings} />
            </>
          }
        />
      </ChatRoot>
    ));
    const before = capture(root);
    const trigger = (name: string) =>
      root.querySelector<HTMLElement>(`[data-conversation-action='${name}']`)!;
    await settled(() => expect(trigger("model").textContent).toContain("default"));
    trigger("route").click();
    flush();
    await expectOutOfSnapshot(root, before, "[data-conversation-route-picker]");
    trigger("route").click();
    flush();
    trigger("model").click();
    flush();
    await expectOutOfSnapshot(root, before, "[data-conversation-model-picker]");
  });

  test("the activity dialog of a turn", async () => {
    formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("chat"));
    const { root } = await chatPage(feed);
    await settled(() => expect(root.querySelector("[data-activity-view]")).not.toBeNull());
    const before = capture(root);
    root.querySelector<HTMLElement>("[data-activity-view]")!.click();
    flush();
    await expectOutOfSnapshot(root, before, "[data-activity-dialog]");
  });

  test("a question dialog an opened conversation shows on the page", async () => {
    formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("dialog"));
    const root = application(() => null);
    const before = capture(root);
    await opened(feed);
    await expectOutOfSnapshot(root, before, "[data-question-dialog]");
  });

  test("the classifier dialog, and the select inside its form", async () => {
    const feed = new FakeFeed("chat-1");
    classifierPick(feed, "classifier_1");
    const root = application(() => null);
    const before = capture(root);
    await opened(feed);
    const dialog = "[data-classifier-question-dialog='classifier_1']";
    await expectOutOfSnapshot(root, before, dialog);
    // Karst's own dialog: an agent run's clear overlay (catalog `dialog.tsx`) leaves it modal.
    expect(document.querySelector(dialog)!.hasAttribute("data-helm-overlay")).toBe(true);
    press(document.querySelector(`${dialog} button[aria-haspopup='listbox']`)!);
    await expectOutOfSnapshot(root, before, "[role='listbox']");
    expect(document.querySelector("[role='listbox']")?.textContent).toContain("Option alpha");
  });

  test("the select of a classifier form in a chat's transcript", async () => {
    const feed = new FakeFeed("chat-1");
    feed.state = { ...feed.state, session: { id: "chat-1" } };
    classifierPick(feed, "classifier_1");
    const { root } = await chatPage(feed);
    const form = "[data-classifier-form-turn='classifier_1']";
    await settled(() => expect(root.querySelector(form)).not.toBeNull());
    const before = capture(root);
    press(root.querySelector(`${form} button[aria-haspopup='listbox']`)!);
    await expectOutOfSnapshot(root, before, "[role='listbox']");
  });
});

describe("an author's use of the same catalog overlays is the page", () => {
  /** The innermost element holding exactly `text`. */
  const holding = (text: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>("body *")].find(
      (candidate) => candidate.children.length === 0 && candidate.textContent === text,
    )!;

  test("its tooltip, dialog and select enter the snapshot, count and can be picked", async () => {
    const root = application(() => (
      <>
        <Tooltip open>
          <TooltipTrigger>Hover</TooltipTrigger>
          <TooltipContent>Author tip</TooltipContent>
        </Tooltip>
        <Dialog open>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Author dialog</DialogTitle>
          </DialogContent>
        </Dialog>
        <Select
          open
          options={["Author option"]}
          itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
      </>
    ));
    const authored = ["Author tip", "Author dialog", "Author option"];
    await settled(() => {
      for (const text of authored) expect(holding(text)).toBeDefined();
    });
    const snapshot = capture(root);
    expect(snapshot.elements.map((row) => row.text)).toEqual(expect.arrayContaining(authored));
    const counted = snapshot.incomplete.find((row) => row.reason === "unregistered-node")?.count;
    expect(counted).toBeGreaterThan(authored.length);
    const select = vi.fn();
    const stop = startElementPicker(document, { select, cancel: vi.fn(), selectable: () => true });
    cleanup.push(stop);
    for (const text of authored) holding(text).click();
    expect(select.mock.calls.map(([element]) => (element as Element).textContent)).toEqual(
      authored,
    );
  });

  test("an author's dialog holding a chat: the dialog is the page, the chat and its tooltip are not", async () => {
    const feed = new FakeFeed("chat-1");
    const conversation = await opened(feed);
    const root = application(() => (
      <Dialog open>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Author dialog</DialogTitle>
          <button type="button">Author action</button>
          <Chat conversation={conversation} />
        </DialogContent>
      </Dialog>
    ));
    await settled(() =>
      expect(document.querySelector("[data-conversation-action='select-element']")).not.toBeNull(),
    );
    const before = capture(root);
    expect(before.elements.map((row) => row.text)).toContain("Author dialog");
    // An observation's targets follow the same line: the dialog's own control is one, in the
    // topmost layer; no control of the chat inside it is.
    const observation = createPageObservation({ tracking: true });
    cleanup.push(() => observation.dispose());
    const observed = capturePageContextV1({
      observation,
      root,
      selections: [],
      automatic: true,
      targets: true,
    });
    const action = observed.snapshot.targets.find((target) => target.name === "Author action")!;
    expect(action).toMatchObject({ role: "button", top: true });
    expect(observed.handles!.get(action.t)!.textContent).toBe("Author action");
    expect(observed.handles!.size).toBe(observed.snapshot.targets.length);
    for (const element of observed.handles!.values())
      expect(element.closest("[data-chat]")).toBeNull();
    expect(before.targets).toEqual([]);
    const pick = document.querySelector<HTMLElement>(
      "[data-conversation-action='select-element']",
    )!;
    pick.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true, pointerType: "mouse" }));
    pick.focus();
    await expectOutOfSnapshot(root, before, "[role='tooltip']");
  });
});

describe("a pick never lands on a chat's overlay", () => {
  test("the picker leaves a click in it to the chat", async () => {
    const feed = new FakeFeed("chat-1");
    feed.state = { ...feed.state, session: { id: "chat-1" } };
    const { root } = await chatPage(feed);
    root.querySelector<HTMLElement>("[data-conversation-action='message-settings']")!.click();
    flush();
    await settled(() =>
      expect(document.querySelector("[data-conversation-message-settings]")).not.toBeNull(),
    );
    const select = vi.fn();
    const stop = startElementPicker(document, { select, cancel: vi.fn(), selectable: () => true });
    cleanup.push(stop);
    document.querySelector<HTMLElement>("[data-conversation-message-settings] p")!.click();
    expect(select).not.toHaveBeenCalled();
    root.querySelector<HTMLElement>("p")!.click();
    expect(select).toHaveBeenCalledTimes(1);
  });
});
