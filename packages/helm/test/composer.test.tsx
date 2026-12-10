// @vitest-environment jsdom
// Helm's composer on the chat parts: the panel's chat controller maps a send onto Pi's commands,
// Helm's per-draft values round-trip through the store's `extra`, and the panel composer sends
// chat's picks and page context, starts Pi on typing, applies a held model, marks refused picks
// stale, inserts editor text (a rewound message's into an empty draft at once), creates a blank chat before its first send, shows the Change tool's
// text and sends a requested text (the held-start repair) as Send does.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { documentPageObservation } from "@karst/client-runtime/page-observation";
import { publishHeldStart } from "@karst/client-runtime/helm-document";
import {
  HELD_START_REPAIR_MESSAGE,
  startHeldRepair,
  type HeldRepairLatch,
} from "../src/held-start";
import { createConversationsChannel, type ConversationsChannel } from "@karst/chat/binding";
import { chatComposerStore, NEW_CHAT_DRAFT } from "@karst/chat/composer-store";
import { initialHelmState, type HelmState } from "@karst/chat/state";
import { CONVERSATION_PATHS_V1 } from "@karst/chat/protocol";
import { FakeFeed, fakeHelmServer } from "../../chat/test/helpers/fake-helm-server";
import { helmChatController, helmInput, STANDALONE_PAGE_REASON } from "../src/panel/chat-adapter";
import {
  askAboutNodes,
  composerPopover,
  pickerIdentity,
  helmDraftExtra,
  helmRecordExtra,
  helmStateRefusesSend,
  insertsRestoredText,
  prefillComposerDraft,
  requestComposerSend,
  storedDraftExtra,
} from "../src/panel/composer";
import { HELM_SHOW_TAB_EVENT, type HelmShowTabDetail } from "../src/panel/helm-shell";
import type { ChatPick } from "@karst/chat/chat-pick";
import { captureElementContext, stalePicksNotice } from "@karst/chat/page-picks";
import { HelmPanel, createConversationSelection } from "../src/panel";
import type { HelmBinding } from "../src/panel/use-helm";
import { CHIP_ATTRIBUTE, draftTextOf, selectionOffsets } from "@karst/chat/composer-dom";
import { composerErrorParts } from "@karst/chat/composer-error";

/** Each alert's lines (the message, then its code), joined as " · ". */
const alertLines = (host: Element): string[] =>
  [...host.querySelectorAll('[role="alert"]')].map((alert) =>
    [...alert.querySelectorAll("p")].map((line) => line.textContent).join(" · "),
  );
/** How the composer shows `message`: its text, then its code when it has one. */
const shownError = (message: string): string => {
  const { code, text } = composerErrorParts(message);
  return code === null ? text : `${text} · ${code}`;
};

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const PAGE_STORE = Symbol.for("karst.chat.composer-store.v1");
const PAGE_STARTUP = Symbol.for("karst.helm.composer-startup.v1");
const PAGE_SEND = Symbol.for("karst.helm.composer-send.v1");
const PAGE_OBSERVATION = Symbol.for("karst.runtime-observation.page");
const slot = globalThis as Record<PropertyKey, unknown>;
const cleanup: (() => void)[] = [];
/** A new page lifetime in the same tab: page memory is gone, tab storage stays. */
function reloadPage(): void {
  delete slot[PAGE_STORE];
  delete slot[PAGE_STARTUP];
  delete slot[PAGE_SEND];
}
beforeAll(() => {
  documentPageObservation(true);
});
afterAll(() => {
  delete slot[PAGE_OBSERVATION];
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  reloadPage();
  document.body.replaceChildren();
  sessionStorage.clear();
});
async function settled(assert: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assert();
  });
}

describe("the panel's chat controller", () => {
  test("a send is a prompt while Pi is idle and joins a running turn as steer or follow_up; only a prompt carries the classifier form", () => {
    const classifierForm = { turnId: "classifier_1", values: { status: "active" } };
    const pageContext = { kind: "page" } as never;
    expect(
      helmInput({ text: "add a chart", whileRunning: "steer", classifierForm, pageContext }, false),
    ).toEqual({ kind: "prompt", message: "add a chart", classifierForm, pageContext });
    expect(
      helmInput({ text: "use bars", whileRunning: "steer", classifierForm, pageContext }, true),
    ).toEqual({ kind: "steer", message: "use bars", pageContext });
    expect(helmInput({ text: "then a table", whileRunning: "follow-up" }, true)).toEqual({
      kind: "follow_up",
      message: "then a table",
    });
    const applicationNodes = [{ id: "route:/orders", kind: "route", name: "Orders" }];
    expect(helmInput({ text: "rename", whileRunning: "queue", applicationNodes }, false)).toEqual({
      kind: "prompt",
      message: "rename",
      applicationNodes,
    });
    expect(helmInput({ text: "rename", whileRunning: "steer", applicationNodes }, true)).toEqual({
      kind: "steer",
      message: "rename",
      applicationNodes,
    });
  });

  test("each of the three commands carries appUse: false when the switch was off and noApp from a panel without the app; nothing otherwise", () => {
    const off = { appUse: false as const };
    expect(helmInput({ text: "a", whileRunning: "queue", ...off }, false)).toEqual({
      kind: "prompt",
      message: "a",
      appUse: false,
    });
    expect(helmInput({ text: "b", whileRunning: "steer", ...off }, true, true)).toEqual({
      kind: "steer",
      message: "b",
      appUse: false,
      noApp: true,
    });
    expect(helmInput({ text: "c", whileRunning: "follow-up" }, true, true)).toEqual({
      kind: "follow_up",
      message: "c",
      noApp: true,
    });
    expect(helmInput({ text: "d", whileRunning: "follow-up" }, true, false)).toEqual({
      kind: "follow_up",
      message: "d",
    });
  });

  test("each of the three commands carries the draft's images and files", () => {
    const images = [{ type: "image" as const, mimeType: "image/png" as const, data: "iVBORw==" }];
    const files = [{ name: "notes.md", text: "# Notes" }];
    expect(helmInput({ text: "a", whileRunning: "steer", images, files }, false)).toEqual({
      kind: "prompt",
      message: "a",
      images,
      files,
    });
    expect(helmInput({ text: "b", whileRunning: "steer", images }, true)).toEqual({
      kind: "steer",
      message: "b",
      images,
    });
    expect(helmInput({ text: "c", whileRunning: "follow-up", files }, true)).toEqual({
      kind: "follow_up",
      message: "c",
      files,
    });
  });

  test("a standalone panel's controller marks every message noApp; one with application access does not", async () => {
    const submit = vi.fn(async (_input: unknown) => ({
      ok: true as const,
      response: { id: "r1", ok: true as const, command: "prompt" },
    }));
    const binding = {
      conversationId: () => "chat-1",
      state: () => initialHelmState,
      submit,
    } as unknown as HelmBinding;
    const questions = { open: () => [], channel: {} as never, deferred: () => null };
    await helmChatController(binding, { ...questions, applicationAccess: false }).submit({
      text: "standalone",
      whileRunning: "queue",
      appUse: false,
    });
    await helmChatController(binding, { ...questions, applicationAccess: true }).submit({
      text: "embedded",
      whileRunning: "queue",
    });
    expect(submit.mock.calls.map(([input]) => input)).toEqual([
      { kind: "prompt", message: "standalone", appUse: false, noApp: true },
      { kind: "prompt", message: "embedded" },
    ]);
  });

  test("the draft key is the selected conversation or the new chat's; refusals are data; Stop interrupts", async () => {
    let selected: string | null = null;
    const refused = {
      kind: "diagnostic" as const,
      requestId: "r1",
      command: "prompt",
      diagnostic: {
        code: "KST_CLASSIFIER_TURN_BUSY",
        fault: "user" as const,
        message: "KST_CLASSIFIER_TURN_BUSY: a classifier turn is running",
        repair: { id: "wait-for-classifier-turn", params: {} },
      },
    };
    const binding = {
      conversationId: () => selected,
      state: (): HelmState => initialHelmState,
      submit: vi.fn(async () => ({ ok: false as const, failure: refused })),
      interrupt: vi.fn(async () => ({
        ok: true as const,
        response: { id: "r2", ok: true as const, command: "abort" },
      })),
    } as unknown as HelmBinding;
    const controller = helmChatController(binding, {
      open: () => [],
      applicationAccess: false,
      channel: {} as never,
      deferred: () => null,
    });
    expect(controller.draftKey()).toBe(NEW_CHAT_DRAFT);
    const blank = controller.log();
    selected = "chat-1";
    expect(controller.draftKey()).toBe("chat-1");
    expect(controller.log()).not.toBe(blank);
    expect(controller.log()).toBe(controller.log());
    expect(controller.log()?.dialogs).toBe(false);
    expect(await controller.submit({ text: "hi", whileRunning: "steer" })).toMatchObject({
      ok: false,
      code: "KST_CLASSIFIER_TURN_BUSY",
    });
    expect(await controller.stop()).toEqual({ ok: true });
    expect(binding.interrupt).toHaveBeenCalledOnce();
  });

  test("a Steer and a Follow-up into a running turn each send their own message and answer queued, unless it answered the open question; a prompt does not", async () => {
    let state: HelmState = { ...initialHelmState, connection: "running" };
    let data: unknown;
    const submit = vi.fn(async (_input: unknown) => ({
      ok: true as const,
      response: { id: "r1", ok: true as const, command: "steer", data },
    }));
    const binding = {
      conversationId: () => "chat-1",
      state: () => state,
      submit,
    } as unknown as HelmBinding;
    const controller = helmChatController(binding, {
      open: () => [],
      applicationAccess: false,
      channel: {} as never,
      deferred: () => null,
    });
    expect(await controller.submit({ text: "use bars", whileRunning: "steer" })).toEqual({
      ok: true,
      queued: true,
    });
    expect(await controller.submit({ text: "then a table", whileRunning: "follow-up" })).toEqual({
      ok: true,
      queued: true,
    });
    data = { disposition: "handled" };
    expect(await controller.submit({ text: "weekly", whileRunning: "steer" })).toEqual({
      ok: true,
      queued: false,
    });
    data = undefined;
    state = initialHelmState;
    expect(await controller.submit({ text: "add a chart", whileRunning: "steer" })).toEqual({
      ok: true,
      queued: false,
    });
    expect(submit.mock.calls.map(([input]) => input)).toEqual([
      { kind: "steer", message: "use bars", noApp: true },
      { kind: "follow_up", message: "then a table", noApp: true },
      { kind: "steer", message: "weekly", noApp: true },
      { kind: "prompt", message: "add a chart", noApp: true },
    ]);
  });
});

describe("Helm's draft values", () => {
  test("defaults are stored as nothing; a malformed field reads as its default; a read keeps its identity", () => {
    expect(storedDraftExtra(helmDraftExtra(undefined))).toBeUndefined();
    const malformed = { view: "nonsense", insertedEditorIdentity: 3 };
    const read = helmDraftExtra(malformed);
    expect(read).toEqual({ view: "default" });
    expect(helmDraftExtra(malformed)).toBe(read);
    expect(storedDraftExtra({ view: "draft", insertedEditorIdentity: "e1" })).toEqual({
      view: "draft",
      insertedEditorIdentity: "e1",
    });
    expect(helmRecordExtra({ conversationId: "chat-1", conversationName: 3 })).toEqual({
      conversationId: "chat-1",
    });
  });

  test("a standalone panel reads no page: its chat says why", () => {
    const binding = { conversationId: () => null } as unknown as HelmBinding;
    const questions = { open: () => [], channel: {} as never, deferred: () => null };
    expect(
      helmChatController(binding, { ...questions, applicationAccess: false }).pageUnavailable,
    ).toBe(STANDALONE_PAGE_REASON);
    expect(
      helmChatController(binding, { ...questions, applicationAccess: true }).pageUnavailable,
    ).toBeUndefined();
  });
});

describe("restored text", () => {
  test("a rewound or forked message's text fills only an empty draft; an extension's never", () => {
    expect(insertsRestoredText({ id: "transition-2" }, "")).toBe(true);
    expect(insertsRestoredText({ id: "transition-2" }, "unsent")).toBe(false);
    expect(insertsRestoredText({ id: "e1" }, "")).toBe(false);
  });
});

describe("the composer's picker", () => {
  const input = (text: string, caret: number | null, focused = true) => ({
    text,
    focused,
    mention: null,
    caret,
  });

  test("opens for a lone /command with the caret after the /, not at the start", () => {
    expect(composerPopover(input("/", 1))).toEqual({ kind: "command", query: "" });
    expect(composerPopover(input("/compact", 8))).toEqual({ kind: "command", query: "compact" });
    // Prompt recall leaves a recalled /command with the caret at the start: it stays text.
    expect(composerPopover(input("/compact", 0))).toEqual({ kind: "closed" });
    expect(composerPopover(input("/compact", null))).toEqual({ kind: "closed" });
    expect(composerPopover(input("/compact", 8, false))).toEqual({ kind: "closed" });
    expect(composerPopover(input("/compact now", 12))).toEqual({ kind: "closed" });
  });

  test("a dismissal holds for the same /command wherever the caret goes, until its query changes", () => {
    // Escape on `/foo`, then Home and End: the same identity, so the picker stays closed.
    expect([0, 4, null].map((caret) => pickerIdentity(input("/foo", caret)))).toEqual([
      "foo",
      "foo",
      "foo",
    ]);
    expect(pickerIdentity(input("/fo", 3))).toBe("fo");
    expect(pickerIdentity(input("plain", 5))).toBeNull();
    expect(
      pickerIdentity({ ...input("use @bu", 7), mention: { start: 4, end: 7, query: "bu" } }),
    ).toBe("4:bu");
  });

  test("opens for an @ query", () => {
    const mention = { start: 4, end: 7, query: "bu" };
    expect(composerPopover({ ...input("use @bu", 7), mention })).toEqual({
      kind: "mention",
      ...mention,
    });
  });
});

describe("the composer's send refusal", () => {
  test("only an unready context or a running classifier turn refuses a send; a terminal agent's attachment does not", () => {
    const ready: HelmState = { ...initialHelmState, contextReady: true };
    expect(helmStateRefusesSend(ready)).toBe(false);
    expect(helmStateRefusesSend({ ...ready, attachment: "terminal-held" })).toBe(false);
    expect(helmStateRefusesSend({ ...ready, contextReady: false })).toBe(true);
    expect(
      helmStateRefusesSend({ ...ready, classifierTurn: {} as HelmState["classifierTurn"] }),
    ).toBe(true);
  });
});

/** The running project application's mount. */
function application(): HTMLElement {
  const mount = document.createElement("main");
  mount.setAttribute("data-project-application", "");
  mount.setAttribute("data-project-version", "version-1");
  document.body.append(mount);
  return mount;
}

/** A pick of a new `<p>` with `text` in `mount`. */
function pickIn(mount: HTMLElement, text: string): ChatPick {
  const element = document.createElement("p");
  element.textContent = text;
  mount.append(element);
  return captureElementContext(document, new URL("http://localhost/"), true, element)!;
}

/** Replaces the composer input's text with `value` after its chips, the caret at its end. */
function typeInto(input: HTMLElement, value: string): void {
  input.focus();
  const chips = [...input.childNodes].filter(
    (node) => node.nodeType === 1 && (node as Element).hasAttribute(CHIP_ATTRIBUTE),
  );
  const text = document.createTextNode(value);
  input.replaceChildren(...chips, text);
  document.getSelection()!.collapse(text, value.length);
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  flush();
}

/** The composer input's text as the draft holds it (a chip as U+FFFC). */
const inputValue = (input: Element): string => draftTextOf(input);

function pressEnter(input: HTMLElement): void {
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  flush();
}

describe("the panel composer", () => {
  function panel(
    selected: string | null,
    options: {
      readonly server?: ReturnType<typeof fakeHelmServer>;
      readonly channel?: ConversationsChannel;
      readonly applicationAccess?: boolean;
    } = {},
  ) {
    const server = options.server ?? fakeHelmServer();
    const channel =
      options.channel ??
      createConversationsChannel({ fetch: server.fetch, clientId: () => CLIENT });
    const selection = createConversationSelection(selected);
    const host = document.createElement("div");
    document.body.append(host);
    const unmount = render(
      () => (
        <HelmPanel
          channel={channel}
          selection={selection}
          applicationAccess={options.applicationAccess}
        />
      ),
      host,
    );
    let mounted = true;
    const dispose = (): void => {
      if (mounted) {
        mounted = false;
        unmount();
        host.remove();
      }
    };
    cleanup.push(dispose);
    if (options.channel === undefined) cleanup.push(() => channel.close());
    const input = () => host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const prompts = () =>
      server.commands
        .filter((command) => command.request.command.type === "prompt")
        .map((command) => command.request.command);
    return { server, channel, selection, host, input, prompts, dispose };
  }

  /**
   * Delivers `id`'s hydrated context to `server`'s latest stream once the panel subscribed, and
   * waits until `channel` applied it: before that the panel's composer neither starts nor sends.
   */
  async function hydrate(
    {
      server,
      channel,
    }: {
      readonly server: ReturnType<typeof fakeHelmServer>;
      readonly channel: ConversationsChannel;
    },
    id: string,
  ): Promise<FakeFeed> {
    await settled(() => expect(server.subscribed()).toContain(id));
    const feed = new FakeFeed(id);
    feed.action({
      type: "hydrate-state",
      state: { sessionId: id, isStreaming: false, isCompacting: false, thinkingLevel: "off" },
    });
    server.stream().push(feed.snapshot());
    const delivered = channel.subscribe(id);
    try {
      await settled(() => expect(delivered.state()).not.toBeNull());
    } finally {
      delivered.release();
    }
    flush();
    return feed;
  }

  test("a send carries the draft's picks and the page context beside the text; the picks leave the draft", async () => {
    const mount = application();
    const pick = pickIn(mount, "Orders");
    chatComposerStore().update("chat-1", (draft) => ({ ...draft, picks: [pick] }));
    const view = panel("chat-1", { applicationAccess: true });
    await hydrate(view, "chat-1");
    await settled(() =>
      expect(view.host.querySelectorAll("[data-helm-context-preview]")).toHaveLength(1),
    );
    typeInto(view.input(), "rename this");
    pressEnter(view.input());
    await settled(() => expect(view.prompts()).toHaveLength(1));
    // The pick is a chip before the typed text; its spelling stands in the message.
    expect(view.prompts()[0]).toMatchObject({
      type: "prompt",
      message: "@text rename this",
      pageContext: {
        selections: [{ text: "Orders" }],
        elements: expect.arrayContaining([expect.objectContaining({ text: "Orders" })]),
      },
      references: [{ kind: "element", spelling: "@text", selection: 0 }],
    });
    await settled(() =>
      expect(chatComposerStore().get("chat-1")).toMatchObject({
        text: "",
        pending: [],
        failed: [],
      }),
    );
    expect(chatComposerStore().get("chat-1").picks).toBeUndefined();
  });

  test("text typed while the selected chat loads starts its Pi once the snapshot arrives", async () => {
    const view = panel("chat-1");
    const starts = () =>
      view.server.commands.filter((command) => command.request.command.type === "start");
    await settled(() => expect(view.server.subscribed()).toContain("chat-1"));
    typeInto(view.input(), "hello");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(starts()).toHaveLength(0);
    await hydrate(view, "chat-1");
    await settled(() => expect(starts()).toHaveLength(1));
    expect(starts()[0]!.conversationId).toBe("chat-1");
  });

  test("text typed while a chat loads starts nothing when the chat is refused as gone", async () => {
    const server = fakeHelmServer();
    server.replySubscriptions(() => ({
      status: 404,
      body: {
        ok: false,
        error: {
          code: "KST_HELM_COMMAND_REFUSED",
          fault: "user",
          message: "helm command refused (session-not-found)",
          repair: { id: "list-conversations", params: { reason: "session-not-found" } },
        },
      },
    }));
    const channel = createConversationsChannel({ fetch: server.fetch, clientId: () => CLIENT });
    cleanup.push(() => channel.close());
    // Open before the panel subscribes, so the subscribe is a POST the fake refuses.
    channel.connect();
    await settled(() => expect(channel.link().link).toBe("open"));
    const view = panel("chat-1", { server, channel });
    await settled(() => expect(view.input()).not.toBeNull());
    typeInto(view.input(), "hello");
    const gone = channel.subscribe("chat-1");
    cleanup.push(() => gone.release());
    await settled(() => expect(gone.refused()).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(server.commands.map((command) => command.request.command.type)).toEqual([]);
  });

  test("typing in a chat whose Pi is not attached starts it once; Send then prompts without another start; a later stop starts it again on typing", async () => {
    const view = panel("chat-1");
    const feed = await hydrate(view, "chat-1");
    const sent = () =>
      view.server.commands
        .map((command) => command.request.command.type)
        .filter((type) => type === "start" || type === "prompt");
    typeInto(view.input(), "f");
    await settled(() => expect(sent()).toEqual(["start"]));
    typeInto(view.input(), "fi");
    typeInto(view.input(), "first");
    pressEnter(view.input());
    await settled(() => expect(sent()).toEqual(["start", "prompt"]));
    await settled(() => expect(inputValue(view.input())).toBe(""));
    // Pi attached, then stopped: typing in the next not-attached period starts it again, once.
    const conversation = view.channel.subscribe("chat-1");
    cleanup.push(() => conversation.release());
    const attachment = async (next: "browser" | "none"): Promise<void> => {
      view.server.stream().push(feed.action({ type: "attachment", attachment: next }));
      await settled(() => expect(conversation.state()?.attachment).toBe(next));
    };
    await attachment("browser");
    typeInto(view.input(), "s");
    await attachment("none");
    typeInto(view.input(), "se");
    typeInto(view.input(), "sec");
    await settled(() => expect(sent()).toEqual(["start", "prompt", "start"]));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent()).toEqual(["start", "prompt", "start"]);
  });

  test("typing in a blank chat creates it once, moves the draft there and starts Pi once its context arrived; Send sends in that chat", async () => {
    const view = panel(null);
    const { server, selection, input } = view;
    await settled(() => expect(input()).not.toBeNull());
    typeInto(input(), "he");
    typeInto(input(), "hello");
    await settled(() => expect(selection.current()).toBe("created-1"));
    expect(server.creates).toHaveLength(1);
    expect(chatComposerStore().get(NEW_CHAT_DRAFT).text).toBe("");
    expect(chatComposerStore().get("created-1").text).toBe("hello");
    // The move keeps what the input shows and its caret.
    flush();
    expect(inputValue(input())).toBe("hello");
    expect(selectionOffsets(input())?.focus).toBe(5);
    const types = () => server.commands.map((command) => command.request.command.type);
    expect(types()).not.toContain("start");
    await hydrate(view, "created-1");
    await settled(() => expect(types()).toContain("start"));
    typeInto(input(), "hello there");
    pressEnter(input());
    await settled(() =>
      expect(view.prompts()).toEqual([{ type: "prompt", message: "hello there", noApp: true }]),
    );
    expect(server.creates).toHaveLength(1);
    expect(types().filter((type) => type === "start")).toHaveLength(1);
  });

  test("the @ list in a blank chat waits for the chat typing creates: no refused request, then it lists there; a refused create says why", async () => {
    for (const refused of [false, true]) {
      const server = fakeHelmServer();
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (refused)
        server.replyCreate(() => ({
          status: 409,
          body: {
            ok: false,
            error: {
              code: "KST_HELM_COMMAND_REFUSED",
              kind: "not-allowlisted",
              message: "chats are full",
              command: "create",
            },
          },
        }));
      const channel = createConversationsChannel({
        clientId: () => CLIENT,
        fetch: async (path, init) => {
          if (init.method === "POST" && path === CONVERSATION_PATHS_V1.collection) await held;
          return server.fetch(path, init);
        },
      });
      cleanup.push(() => channel.close());
      const view = panel(null, { server, channel });
      await settled(() => expect(view.input()).not.toBeNull());
      view.input().focus();
      typeInto(view.input(), "@");
      await settled(() => expect(document.body.textContent).toContain("Loading…"));
      // Past the file list's 120 ms pause: neither list asked, so neither was refused.
      await new Promise((resolve) => setTimeout(resolve, 200));
      flush();
      expect(document.body.textContent).not.toContain("no conversation is selected");
      expect(server.commands).toEqual([]);
      release();
      if (refused) {
        await settled(() => expect(document.body.textContent).toContain("chats are full"));
        expect(document.body.textContent).not.toContain("Loading…");
        expect(document.body.textContent).not.toContain("no conversation is selected");
        expect(server.commands).toEqual([]);
      } else {
        await settled(() => {
          const asked = server.commands.map((command) => [
            command.conversationId,
            command.request.command.type,
          ]);
          expect(asked).toContainEqual(["created-1", "catalog_components"]);
          expect(asked).toContainEqual(["created-1", "source_list"]);
        });
        expect(server.creates).toHaveLength(1);
      }
      view.dispose();
      reloadPage();
    }
  });

  test("Send while typing's create is still running joins it: one chat, sent once its context arrived", async () => {
    const server = fakeHelmServer();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const channel = createConversationsChannel({
      clientId: () => CLIENT,
      fetch: async (path, init) => {
        if (init.method === "POST" && path === CONVERSATION_PATHS_V1.collection) await held;
        return server.fetch(path, init);
      },
    });
    cleanup.push(() => channel.close());
    const view = panel(null, { server, channel });
    const { selection, input } = view;
    await settled(() => expect(input()).not.toBeNull());
    typeInto(input(), "hello");
    pressEnter(input());
    release();
    await settled(() => expect(selection.current()).toBe("created-1"));
    await hydrate(view, "created-1");
    await settled(() =>
      expect(view.prompts()).toEqual([{ type: "prompt", message: "hello", noApp: true }]),
    );
    expect(server.creates).toHaveLength(1);
  });

  test("a held model is set once before the first prompt and then leaves the draft", async () => {
    const model = { provider: "p", modelId: "m", thinkingLevel: "low" } as const;
    chatComposerStore().update("chat-1", (draft) => ({ ...draft, model }));
    const view = panel("chat-1");
    await hydrate(view, "chat-1");
    // Pi's start, model and turn commands, in order (the route picker's reads left out). Typing
    // runs the start and model commands; Send shares that attempt, so none is sent twice.
    const sent = () =>
      view.server.commands
        .map((command) => command.request.command)
        .filter((command) =>
          ["start", "set_model", "set_thinking_level", "prompt"].includes(command.type),
        );
    typeInto(view.input(), "first");
    pressEnter(view.input());
    await settled(() => expect(view.prompts()).toHaveLength(1));
    expect(sent()).toEqual([
      { type: "start" },
      { type: "set_model", provider: "p", modelId: "m" },
      { type: "set_thinking_level", level: "low" },
      { type: "prompt", message: "first", noApp: true },
    ]);
    expect(chatComposerStore().get("chat-1").model).toBeUndefined();
    await settled(() => expect(inputValue(view.input())).toBe(""));
    typeInto(view.input(), "second");
    pressEnter(view.input());
    await settled(() => expect(view.prompts()).toHaveLength(2));
    expect(sent().slice(4)).toEqual([{ type: "prompt", message: "second", noApp: true }]);
  });

  test("a reselect-page-element refusal marks the refused picks stale where they are shown now, and Send then asks to select them again", async () => {
    const mount = application();
    const refusedPick = pickIn(mount, "Orders");
    const addedPick = pickIn(mount, "Customers");
    const store = chatComposerStore();
    store.update("chat-1", (draft) => ({
      ...draft,
      includePageContext: false,
      picks: [refusedPick],
    }));
    // The prompt is answered when the test says so.
    const server = fakeHelmServer();
    let release: (() => void) | undefined;
    const channel = createConversationsChannel({
      clientId: () => CLIENT,
      fetch: async (input, init) => {
        if (typeof init.body === "string" && init.body.includes('"prompt"'))
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return server.fetch(input, init);
      },
    });
    cleanup.push(() => channel.close());
    const diagnostic = {
      code: "KST_PAGE_SELECTION_STALE",
      fault: "user",
      message: stalePicksNotice([0]),
      repair: { id: "reselect-page-element", params: { selections: [0] } },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic } },
    }));
    const view = panel("chat-1", { server, channel, applicationAccess: true });
    await hydrate(view, "chat-1");
    typeInto(view.input(), "rename this");
    pressEnter(view.input());
    await settled(() => expect(release).toBeDefined());
    // A pick added while the send is in flight comes first; the refused message's chips after it.
    store.update("chat-1", (draft) => ({ ...draft, picks: [addedPick] }));
    release!();
    await settled(() =>
      expect(store.get("chat-1")).toMatchObject({
        text: "\uFFFC\n\uFFFCrename this",
        pending: [],
        failed: [],
      }),
    );
    expect(store.get("chat-1").picks).toEqual([addedPick, refusedPick]);
    const states = () =>
      [...view.host.querySelectorAll("[data-helm-context-preview]")].map(
        (badge) => badge.getAttribute("data-helm-pick-state") === "stale",
      );
    await settled(() => expect(states()).toEqual([false, true]));
    expect(alertLines(view.host)).toContain(shownError(stalePicksNotice([1])));

    // The stale pick is never resent as is.
    pressEnter(view.input());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(view.prompts()).toHaveLength(1);
    expect(store.get("chat-1").text).toBe("\uFFFC\n\uFFFCrename this");
  });

  test("a refused send shows its coded refusal beside the composer and puts the text back; the next send clears it", async () => {
    // BUGS #1564: a send whose turn could not take the agent writer said nothing in the panel.
    const server = fakeHelmServer();
    const diagnostic = {
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      fault: "user",
      message: "project agent attachment refused (held): the folder is not synchronized",
      repair: { id: "release-or-wait-for-agent-attachment", params: { reason: "held" } },
    };
    let refuse = true;
    server.reply((request) =>
      refuse && request.command.type === "prompt"
        ? {
            status: 409,
            body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic } },
          }
        : { status: 200, body: { id: request.id, ok: true, command: request.command.type } },
    );
    const view = panel("chat-1", { server });
    await hydrate(view, "chat-1");
    typeInto(view.input(), "change the board");
    pressEnter(view.input());
    const alerts = () => alertLines(view.host);
    await settled(() =>
      expect(alerts()).toContain(
        "Project agent attachment refused (held): the folder is not synchronized · KST_AGENT_ATTACHMENT_REFUSED",
      ),
    );
    expect(inputValue(view.input())).toBe("change the board");
    refuse = false;
    pressEnter(view.input());
    await settled(() => expect(view.prompts()).toHaveLength(2));
    await settled(() => expect(alerts()).toEqual([]));
  });

  test("a submission the application's chat recorded names the selected chat", async () => {
    chatComposerStore().update("chat-1", (draft) => ({
      ...draft,
      failed: [{ id: "s1", text: "from the app" }],
    }));
    const view = panel("chat-1");
    await settled(() => expect(view.server.subscribed()).toContain("chat-1"));
    const feed = new FakeFeed("chat-1");
    feed.action({
      type: "hydrate-state",
      state: {
        sessionId: "chat-1",
        sessionName: "Orders chat",
        isStreaming: false,
        isCompacting: false,
        thinkingLevel: "off",
      },
    });
    view.server.stream().push(feed.snapshot());
    await settled(() =>
      expect(view.host.querySelector("[data-helm-preserved-send]")?.textContent).toContain(
        "in Orders chat",
      ),
    );
  });

  test("Insert copies an extension's editor text into the draft once and dismisses the request", async () => {
    const view = panel("chat-1");
    const feed = await hydrate(view, "chat-1");
    typeInto(view.input(), "before");
    view.server.stream().push(
      feed.event({
        type: "extension_ui_request",
        id: "e1",
        method: "set_editor_text",
        text: "from the editor",
      }),
    );
    await settled(() =>
      expect(view.host.querySelector("[data-helm-editor-request]")).not.toBeNull(),
    );
    const insert = () =>
      [...view.host.querySelectorAll<HTMLButtonElement>("[data-helm-editor-request] button")].find(
        (button) => button.textContent === "Insert",
      )!;
    insert().click();
    await settled(() => expect(inputValue(view.input())).toBe("before\nfrom the editor"));
    const dismissals = () =>
      view.server.commands
        .filter((command) => command.request.command.type === "dismiss_editor_request")
        .map((command) => command.request.command);
    await settled(() =>
      expect(dismissals()).toEqual([{ type: "dismiss_editor_request", id: "e1" }]),
    );
    // The request stays until the service says it was dismissed: a second Insert adds nothing.
    await settled(() => expect(insert().disabled).toBe(false));
    insert().click();
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(inputValue(view.input())).toBe("before\nfrom the editor");
    expect(dismissals()).toHaveLength(1);
  });

  test("restored text fills an empty draft once, with no offer, and is dismissed", async () => {
    const view = panel("chat-1");
    const feed = await hydrate(view, "chat-1");
    view.server.stream().push(
      feed.event({
        type: "extension_ui_request",
        id: "transition-1",
        method: "set_editor_text",
        text: "sample data",
      }),
    );
    await settled(() => expect(inputValue(view.input())).toBe("sample data"));
    const dismissals = () =>
      view.server.commands.filter(
        (command) => command.request.command.type === "dismiss_editor_request",
      );
    await settled(() => expect(dismissals()).toHaveLength(1));
    expect(view.host.querySelector("[data-helm-editor-request]")).toBeNull();
    expect(inputValue(view.input())).toBe("sample data");
  });

  test("a blank chat's startup survives a panel replacement in the page and is not replayed after a reload", async () => {
    const start = async () => {
      const server = fakeHelmServer();
      const channel = createConversationsChannel({ fetch: server.fetch, clientId: () => CLIENT });
      cleanup.push(() => channel.close());
      const first = panel(null, { server, channel });
      await settled(() => expect(first.input()).not.toBeNull());
      typeInto(first.input(), "hello");
      pressEnter(first.input());
      await settled(() => expect(first.selection.current()).toBe("created-1"));
      first.dispose();
      return { server, channel };
    };

    // Replaced within the page: the new panel sends once the created chat's context arrived.
    const replaced = await start();
    const second = panel("created-1", replaced);
    await hydrate(replaced, "created-1");
    await settled(() =>
      expect(second.prompts()).toEqual([{ type: "prompt", message: "hello", noApp: true }]),
    );
    await settled(() => expect(inputValue(second.input())).toBe(""));
    second.dispose();

    // After a reload the draft is back in the created chat, unsent.
    sessionStorage.clear();
    reloadPage();
    const reloaded = await start();
    reloadPage();
    const third = panel("created-1", reloaded);
    await hydrate(reloaded, "created-1");
    await settled(() => expect(inputValue(third.input())).toBe("hello"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(third.prompts()).toEqual([]);
  });

  test("a blank chat's Send creates the chat, moves the draft to it and sends it once the chat's context arrived", async () => {
    const { server, selection, input } = panel(null);
    await settled(() => expect(input()).not.toBeNull());
    typeInto(input(), "hello");
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await settled(() => expect(selection.current()).toBe("created-1"));
    expect(chatComposerStore().get(NEW_CHAT_DRAFT).text).toBe("");
    expect(chatComposerStore().get("created-1").text).toBe("hello");
    expect(server.commands.filter((command) => command.request.command.type === "prompt")).toEqual(
      [],
    );
    await settled(() => expect(server.subscribed()).toEqual(["created-1"]));
    const feed = new FakeFeed("created-1");
    feed.action({
      type: "hydrate-state",
      state: {
        sessionId: "created-1",
        isStreaming: false,
        isCompacting: false,
        thinkingLevel: "off",
      },
    });
    server.stream().push(feed.snapshot());
    await settled(() =>
      expect(
        server.commands
          .filter((command) => command.request.command.type === "prompt")
          .map((command) => [command.conversationId, command.request.command]),
      ).toEqual([["created-1", { type: "prompt", message: "hello", noApp: true }]]),
    );
    await settled(() => expect(inputValue(input())).toBe(""));
  });

  test("Ask about this puts node chips in the shown chat's draft (the new chat's with none), shows the Chat tab, and Send carries them", async () => {
    const tabs: string[] = [];
    const listen = (event: Event): void => {
      tabs.push((event as CustomEvent<HelmShowTabDetail>).detail.tab);
    };
    document.addEventListener(HELM_SHOW_TAB_EVENT, listen);
    cleanup.push(() => document.removeEventListener(HELM_SHOW_TAB_EVENT, listen));
    const nodes = [
      { id: "route:/orders", kind: "route", name: "Orders" },
      { id: "decl:routes/orders#OrderList", kind: "component", name: "OrderList" },
    ];
    const view = panel("chat-1");
    await hydrate(view, "chat-1");
    expect(askAboutNodes({ conversationId: view.selection.current }, nodes)).toBe(0);
    expect(askAboutNodes({ conversationId: view.selection.current }, [nodes[0]!])).toBe(0);
    expect(tabs).toEqual(["chat", "chat"]);
    await settled(() =>
      expect(view.host.querySelectorAll("[data-conversation-pick-node]")).toHaveLength(2),
    );
    typeInto(view.input(), "rename these");
    pressEnter(view.input());
    await settled(() => expect(view.prompts()).toHaveLength(1));
    expect(view.prompts()[0]).toEqual({
      type: "prompt",
      message: "@orders @OrderList rename these",
      noApp: true,
      applicationNodes: nodes,
      references: [
        { kind: "node", spelling: "@orders", node: 0 },
        { kind: "node", spelling: "@OrderList", node: 1 },
      ],
    });
    await settled(() =>
      expect(chatComposerStore().get("chat-1")).toMatchObject({ text: "", pending: [] }),
    );
    expect(chatComposerStore().get("chat-1").picks).toBeUndefined();
    askAboutNodes({ conversationId: () => null }, nodes);
    expect(chatComposerStore().get(NEW_CHAT_DRAFT).picks).toHaveLength(2);
  });

  test("under an @ query the best file match is the active row: Enter or Tab inserts its chip, not the element picker", async () => {
    application();
    const view = panel("chat-1", { applicationAccess: true });
    view.server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "source_list"
          ? {
              data: {
                outcome: "listed",
                files: [{ path: "src/styles/brand.css" }, { path: "src/styles/brand-dark.css" }],
              },
            }
          : {}),
      },
    }));
    await hydrate(view, "chat-1");
    const store = chatComposerStore();
    const listed = (): number =>
      view.server.commands.filter((command) => command.request.command.type === "source_list")
        .length;
    // The file the first one attached is not offered again.
    for (const [typed, key, path] of [
      ["@brand", "Enter", "src/styles/brand.css"],
      [" @brand", "Tab", "src/styles/brand-dark.css"],
    ] as const) {
      const before = listed();
      typeInto(view.input(), typed);
      await settled(() => expect(listed()).toBeGreaterThan(before));
      await settled(() =>
        expect(view.host.querySelector(`[data-option-key='file:${path}']`)).not.toBeNull(),
      );
      view
        .input()
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      flush();
    }
    await settled(() =>
      expect(store.get("chat-1").picks).toEqual([
        { kind: "file", path: "src/styles/brand.css" },
        { kind: "file", path: "src/styles/brand-dark.css" },
      ]),
    );
    expect(store.get("chat-1").text).toBe("\uFFFC \uFFFC ");
  });

  test("an @ query before the sources listed shows Searching… with no active row: Enter or a hover chooses nothing, an arrow reaches the element row; then the top file", async () => {
    application();
    const view = panel("chat-1", { applicationAccess: true });
    view.server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "source_list"
          ? { data: { outcome: "listed", files: [{ path: "src/styles/brand.css" }] } }
          : {}),
      },
    }));
    await hydrate(view, "chat-1");
    const selecting = () =>
      view.host
        .querySelector("[data-conversation-action='select-element']")
        ?.getAttribute("aria-pressed");
    typeInto(view.input(), "@brand");
    const element = () => view.host.querySelector<HTMLElement>("[data-option-key='element']");
    const searchingRow = () =>
      [...view.host.querySelectorAll("[data-conversation-picker] [role='status']")].some(
        (status) => status.textContent === "Searching…",
      );
    expect(element()).not.toBeNull();
    // One live region for the picker's life: it mounts empty, takes its text a frame later and
    // keeps its node as the text changes (a screen reader may skip a status mounted already
    // filled, as when a pasted query opens the picker searching).
    const statuses = () => [
      ...view.host.querySelectorAll<HTMLElement>("[data-conversation-picker] [role='status']"),
    ];
    expect(statuses()).toHaveLength(1);
    const status = statuses()[0]!;
    expect(status.textContent).toBe("");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    flush();
    expect(statuses()).toEqual([status]);
    // Shown searching: the element row is not active, the input names none, Enter does nothing.
    expect(searchingRow()).toBe(true);
    expect(element()!.getAttribute("aria-selected")).toBe("false");
    expect(view.input().hasAttribute("aria-activedescendant")).toBe(false);
    pressEnter(view.input());
    expect(selecting()).not.toBe("true");
    expect(inputValue(view.input())).toBe("@brand");
    // Hovering it does not make it active either; an arrow does.
    element()!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    flush();
    expect(element()!.getAttribute("aria-selected")).toBe("false");
    pressEnter(view.input());
    expect(selecting()).not.toBe("true");
    view
      .input()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
    flush();
    expect(element()!.getAttribute("aria-selected")).toBe("true");
    expect(searchingRow()).toBe(false);
    expect(statuses()).toEqual([status]);
    expect(status.textContent).toBe("");
    await settled(() =>
      expect(
        view.host.querySelector("[data-option-key='file:src/styles/brand.css']"),
      ).not.toBeNull(),
    );
    pressEnter(view.input());
    await settled(() =>
      expect(chatComposerStore().get("chat-1").picks).toEqual([
        { kind: "file", path: "src/styles/brand.css" },
      ]),
    );
  });

  test("the @ list closes once the input lost focus for the editor's grace, the input naming it no more; a click on a row still inserts", async () => {
    const view = panel("chat-1");
    view.server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "source_list"
          ? {
              data: {
                outcome: "listed",
                files: [{ path: "src/styles/brand.css" }, { path: "src/styles/brand-dark.css" }],
              },
            }
          : {}),
      },
    }));
    await hydrate(view, "chat-1");
    const row = (path = "src/styles/brand.css") =>
      view.host.querySelector<HTMLElement>(`[data-option-key='file:${path}']`);
    typeInto(view.input(), "@brand");
    await settled(() => expect(row()).not.toBeNull());
    // A press on a row: its pointerdown keeps the focus in a browser; should the input still lose
    // it, the list waits the editor's grace (150 ms) before it closes, so the click that follows
    // inserts.
    const press = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    row()!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    view.input().blur();
    // The click arrives in a later task, after the panel has drawn the blur.
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    row()!.click();
    flush();
    await settled(() =>
      expect(chatComposerStore().get("chat-1").picks).toEqual([
        { kind: "file", path: "src/styles/brand.css" },
      ]),
    );
    typeInto(view.input(), " @brand");
    await settled(() => expect(row("src/styles/brand-dark.css")).not.toBeNull());
    expect(row()).toBeNull();
    expect(view.input().getAttribute("aria-controls")).not.toBeNull();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    elsewhere.focus();
    // Past the editor's 150 ms grace.
    await new Promise((resolve) => setTimeout(resolve, 200));
    flush();
    expect(view.host.querySelector("[data-conversation-picker]")).toBeNull();
    expect(view.input().hasAttribute("aria-controls")).toBe(false);
    expect(view.input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  test("the / list closes once the input lost focus for the editor's grace, as the @ list does", async () => {
    const view = panel("chat-1");
    await hydrate(view, "chat-1");
    const picker = () => view.host.querySelector("[data-conversation-picker]");
    typeInto(view.input(), "/");
    await settled(() => expect(picker()).not.toBeNull());
    expect(view.input().hasAttribute("aria-controls")).toBe(true);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    elsewhere.focus();
    // Past the editor's 150 ms grace.
    await new Promise((resolve) => setTimeout(resolve, 200));
    flush();
    expect(picker()).toBeNull();
    expect(view.input().hasAttribute("aria-controls")).toBe(false);
  });

  test("typing an @ query asks source_list once it pauses; a listed file row stays the same row while the next query lists", async () => {
    const view = panel("chat-1");
    view.server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "source_list"
          ? { data: { outcome: "listed", files: [{ path: "src/styles/brand.css" }] } }
          : {}),
      },
    }));
    await hydrate(view, "chat-1");
    const asked = () =>
      view.server.commands.flatMap((command) =>
        command.request.command.type === "source_list" ? [command.request.command.request] : [],
      );
    const row = () =>
      view.host.querySelector<HTMLElement>("[data-option-key='file:src/styles/brand.css']");
    for (const typed of ["@b", "@br", "@bra"]) typeInto(view.input(), typed);
    await settled(() => expect(row()).not.toBeNull());
    expect(asked()).toEqual([{ match: "bra", limit: 50 }]);
    const shown = row();
    typeInto(view.input(), "@bran");
    expect(row()).toBe(shown);
    await settled(() => expect(asked()).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    flush();
    expect(row()).toBe(shown);
  });

  test("a send request sends its text in the open chat as Send does, once, as the person's message", async () => {
    const view = panel("chat-1");
    await hydrate(view, "chat-1");
    requestComposerSend("chat-1", "Repair the held start.");
    await settled(() =>
      expect(view.prompts()).toEqual([
        { type: "prompt", message: "Repair the held start.", noApp: true },
      ]),
    );
    await settled(() => expect(inputValue(view.input())).toBe(""));
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(view.prompts()).toHaveLength(1);
  });

  test("a send request for the new chat creates it and sends the text there once its context arrived", async () => {
    const view = panel(null);
    await settled(() => expect(view.input()).not.toBeNull());
    requestComposerSend(NEW_CHAT_DRAFT, "Repair the held start.");
    await settled(() => expect(view.selection.current()).toBe("created-1"));
    await hydrate(view, "created-1");
    await settled(() =>
      expect(
        view.server.commands
          .filter((command) => command.request.command.type === "prompt")
          .map((command) => [command.conversationId, command.request.command]),
      ).toEqual([
        ["created-1", { type: "prompt", message: "Repair the held start.", noApp: true }],
      ]),
    );
  });

  test("a repair press with chat-1's messages shown creates a new chat and sends the message there once; a later press only shows it", async () => {
    const view = panel("chat-1");
    await hydrate(view, "chat-1");
    const latch: HeldRepairLatch = { value: undefined };
    const store = chatComposerStore();
    const binding = {
      view: () => ({
        conversationId: view.selection.current(),
        loading: false,
        state: { messages: view.selection.current() === "chat-1" ? [{}, {}] : [] },
      }),
      select: (conversationId: string | null) => view.selection.select(conversationId),
      exists: (conversationId: string) => ["chat-1", "created-1"].includes(conversationId),
      unsent: (conversationId: string) =>
        store.get(conversationId).pending.length + store.sentIn(conversationId).length,
      // The sent repair message shows as a bubble until the (fake) agent's log grows.
      busy: (conversationId: string) => binding.unsent(conversationId) > 0,
    };
    const sentPrompts = () =>
      view.server.commands
        .filter((command) => command.request.command.type === "prompt")
        .map((command) => [command.conversationId, command.request.command]);
    expect(startHeldRepair(binding, requestComposerSend, latch)).toBe(true);
    await settled(() => expect(view.selection.current()).toBe("created-1"));
    // The create answered: the press latched the created chat, and a press now only shows it.
    expect(latch.value).toEqual({ kind: "sent", conversationId: "created-1" });
    expect(startHeldRepair(binding, requestComposerSend, latch)).toBe(true);
    await hydrate(view, "created-1");
    await settled(() =>
      expect(sentPrompts()).toEqual([
        ["created-1", { type: "prompt", message: HELD_START_REPAIR_MESSAGE, noApp: true }],
      ]),
    );
    view.selection.select("chat-1");
    flush();
    expect(startHeldRepair(binding, requestComposerSend, latch)).toBe(true);
    expect(view.selection.current()).toBe("created-1");
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(sentPrompts()).toHaveLength(1);
  });

  test("a new chat's repair request that no send takes releases its latch, and the person's later blank-chat send does not land in it", async () => {
    const view = panel(null);
    await settled(() => expect(view.input()).not.toBeNull());
    // An attachment still preparing holds every send of the blank draft.
    const add = chatComposerStore().startAdd(NEW_CHAT_DRAFT);
    const landed: (string | null)[] = [];
    requestComposerSend(NEW_CHAT_DRAFT, "Repair the held start.", (id) => landed.push(id));
    await settled(() => expect(landed).toEqual([null]));
    add.done();
    chatComposerStore().update(NEW_CHAT_DRAFT, (draft) => ({ ...draft, text: "my own question" }));
    flush();
    pressEnter(view.input());
    await settled(() => expect(view.selection.current()).toBe("created-1"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(landed).toEqual([null]);
  });

  test("a send request's text replaces the draft's text, picks and attachments", () => {
    chatComposerStore().update("chat-2", (draft) => ({
      ...draft,
      text: "earlier",
      attachments: [{ kind: "text", name: "notes.txt" } as never],
    }));
    requestComposerSend("chat-2", "Repair the held start.");
    const draft = chatComposerStore().get("chat-2");
    expect(draft.text).toBe("Repair the held start.");
    expect(draft.picks ?? []).toEqual([]);
    expect(draft.attachments).toBeUndefined();
  });

  test("a send request no composer took is dropped when the hold clears", async () => {
    const view = panel("chat-1");
    await hydrate(view, "chat-1");
    publishHeldStart(document, [
      {
        code: "KST_STARTUP_UPGRADE_HELD",
        fault: "user",
        message: "held",
        repair: {
          id: "repair-held-source",
          params: { reason: "installed-dependencies", sourceMode: "history" },
        },
      },
    ]);
    requestComposerSend("chat-2", "Repair the held start.");
    publishHeldStart(document, null);
    view.selection.select("chat-2");
    await hydrate(view, "chat-2");
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(view.prompts()).toEqual([]);
  });

  test("the Change tool's text joins the selected chat's draft and shows at once", async () => {
    const { input } = panel("chat-1");
    await settled(() => expect(input()).not.toBeNull());
    prefillComposerDraft("chat-1", "Change program orders: ");
    await settled(() => expect(inputValue(input())).toBe("Change program orders: "));
    prefillComposerDraft("chat-1", "and this");
    await settled(() => expect(inputValue(input())).toBe("Change program orders: \n\nand this"));
    prefillComposerDraft("chat-2", "elsewhere");
    expect(chatComposerStore().get("chat-2").text).toBe("elsewhere");
  });
});
