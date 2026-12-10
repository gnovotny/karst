// @vitest-environment jsdom
// Chat parts and the full assembly: `<Chat>` sends Steer or
// Follow-up as a send with `whileRunning` (the service joins a running Pi turn or routes it), shows
// Pi's queues with Clear queue, and Stop; a program chat's composer keeps its draft across program
// changes. `<CompactChat>`'s behavior is `conversations.test.tsx`'s.
import { render } from "@solidjs/web";
import { createSignal, flush, Show } from "solid-js";
import { describe, expect, test, vi } from "vitest";

import { Chat, ChatComposer, ChatRoot, ChatTranscript } from "../src/chat";
import { ChatProvider, type ChatController, type ChatSendResult } from "../src/chat-controller";
import { createClassifierFormInput } from "../src/classifier-question-form";
import type { PreparedFile, PreparedImage } from "../src/chat-attachments";
import { chatComposerStore, type ChatDraftKey } from "../src/composer-store";
import type { DictationWords } from "../src/dictation";
import type { HelmTreeEntryV1, HelmTreeV1, JsonValue } from "../src/protocol";
import { initialHelmState, type HelmState } from "../src/state";
import { Transcript } from "../src/transcript";
import { sourcesByHost, webSourcesByReply } from "../src/web-sources";
import { FakeFeed, USAGE, assistantStart, userMessage } from "./helpers/fake-helm-server";
import {
  askFeed,
  cleanup,
  formProvider,
  implementation,
  mount,
  opened,
  question,
  server,
  settled,
  useApplicationConversations,
} from "./helpers/application-conversations";
import { inputValue, typeInto } from "./helpers/composer-input";

useApplicationConversations();

function press(input: HTMLElement, init: KeyboardEventInit): void {
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
  );
  flush();
}

/** Answers every command ok; a send says it ran now. */
function answerOk(): void {
  server.reply((request) => ({
    status: 200,
    body: {
      id: request.id,
      ok: true,
      command: request.command.type,
      ...(request.command.type === "send" ? { data: { queued: false } } : {}),
    },
  }));
}

describe("<Chat>", () => {
  test("Enter sends with whileRunning steer, Alt+Enter or Follow-up with follow-up; the buttons say Steer while Pi runs", async () => {
    const feed = new FakeFeed("chat-1");
    const conversation = await opened(feed);
    answerOk();
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector("[data-chat] [data-conversation-input]")).not.toBeNull(),
    );
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const sendButton = () =>
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!;
    const sent = async (count: number): Promise<unknown> => {
      await settled(() => expect(server.commands).toHaveLength(count));
      await settled(() => expect(chatComposerStore().get("chat-1").pending).toEqual([]));
      return server.commands.at(-1)!.request.command;
    };
    expect(sendButton().getAttribute("aria-label")).toBe("Send");
    expect(host.querySelector("[data-conversation-action='send-options']")).toBeNull();
    typeInto(input, "add a chart");
    press(input, {});
    expect(await sent(1)).toEqual({ type: "send", message: "add a chart", whileRunning: "steer" });
    expect(inputValue(input)).toBe("");

    server.stream().push(feed.event({ type: "agent_start" }));
    await settled(() => expect(sendButton().getAttribute("aria-label")).toBe("Steer"));
    typeInto(input, "use bars");
    press(input, {});
    expect(await sent(2)).toEqual({ type: "send", message: "use bars", whileRunning: "steer" });
    typeInto(input, "then a table");
    press(input, { altKey: true });
    expect(await sent(3)).toEqual({
      type: "send",
      message: "then a table",
      whileRunning: "follow-up",
    });
    typeInto(input, "and a title");
    // Follow-up is also an item of the send button's menu. Its keyboard opening scrolls the
    // trigger into view, which jsdom lacks.
    Element.prototype.scrollIntoView ??= () => {};
    host
      .querySelector("[data-conversation-action='send-options']")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flush();
    await settled(() =>
      expect(document.querySelector("[data-conversation-action='follow-up']")).not.toBeNull(),
    );
    document
      .querySelector("[data-conversation-action='follow-up']")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flush();
    expect(await sent(4)).toEqual({
      type: "send",
      message: "and a title",
      whileRunning: "follow-up",
    });
    // Shift+Enter breaks the line.
    typeInto(input, "two");
    press(input, { shiftKey: true });
    expect(server.commands).toHaveLength(4);

    server.stream().push(feed.event({ type: "agent_settled" }));
    await settled(() => expect(sendButton().getAttribute("aria-label")).toBe("Send"));
    press(input, {});
    expect(await sent(5)).toEqual({ type: "send", message: "two\n", whileRunning: "steer" });
  });

  test("the composer sits in the middle of the chat until its first message; the log then takes the height", async () => {
    const feed = new FakeFeed("chat-1");
    const conversation = await opened(feed);
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    const controls = host.querySelector("[data-chat-controls]")!;
    const log = host.querySelector("[data-chat] [role='log']")!;
    expect(controls.classList.contains("my-auto")).toBe(true);
    expect(log.classList.contains("flex-1")).toBe(false);
    server.stream().push(feed.event(userMessage("hello")));
    await settled(() => expect(controls.classList.contains("my-auto")).toBe(false));
    expect(log.classList.contains("flex-1")).toBe(true);
  });

  test("while a classifier turn runs, the button says Send; the service decides what the message joins", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event({ type: "agent_start" });
    feed.action({
      type: "classifier-turn",
      turn: { turnId: "classifier_1", mode: "chat", stage: "running" },
    });
    const conversation = await opened(feed);
    answerOk();
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    const sendButton = host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!;
    expect(sendButton.getAttribute("aria-label")).toBe("Send");
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "then a table");
    press(input, {});
    await settled(() => expect(server.commands).toHaveLength(1));
    expect(server.commands[0]!.request.command).toEqual({
      type: "send",
      message: "then a table",
      whileRunning: "steer",
    });
    server.stream().push(feed.action({ type: "classifier-turn", turn: null }));
    await settled(() => expect(sendButton.getAttribute("aria-label")).toBe("Steer"));
  });

  test("a failed turn's card offers Retry, which re-runs its request in the same turn; an idea fills the draft without sending", async () => {
    const feed = new FakeFeed("chat-1");
    feed.state = { ...feed.state, contextReady: true };
    feed.event(userMessage("add a chart"));
    feed.event({ type: "agent_start" });
    feed.event({
      type: "message_end",
      message: { ...assistantStart().message, stopReason: "error", errorMessage: "overloaded" },
    } as Parameters<FakeFeed["event"]>[0]);
    feed.event({ type: "agent_settled" });
    const conversation = await opened(feed);
    const refused = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "helm command refused (transition-busy): a turn is running or waiting",
      repair: { id: "retry-helm-command", params: {} },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: refused } },
    }));
    const host = mount(() => <Chat conversation={conversation} />);
    const retry = () => host.querySelector<HTMLButtonElement>("[data-conversation-action='retry']");
    await settled(() => expect(retry()).not.toBeNull());
    // On the failed turn's card, not above the composer.
    expect(retry()!.closest("[data-activity-card]")?.getAttribute("data-activity-state")).toBe(
      "warning",
    );
    // A refusal shows under the line, and Retry stays.
    retry()!.click();
    await settled(() => expect(server.commands).toHaveLength(1));
    expect(server.commands[0]!.request.command).toEqual({ type: "retry" });
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='retry']")?.textContent).toBe(
        "KST_HELM_COMMAND_REFUSED: helm command refused (transition-busy): a turn is running or waiting",
      ),
    );
    expect(retry()?.disabled).toBe(false);

    // Answered: Retry hides before the stream shows the re-run.
    answerOk();
    retry()!.click();
    await settled(() => expect(server.commands).toHaveLength(2));
    expect(server.commands[1]!.request.command).toEqual({ type: "retry" });
    await settled(() => expect(retry()).toBeNull());
    expect(host.querySelector("[data-conversation-error='retry']")).toBeNull();
    // The re-run: the hidden record, then its reply in the same turn, with no new user message.
    for (const event of [
      {
        type: "message_end",
        message: {
          role: "custom",
          customType: "karst-retry",
          content: [],
          display: false,
          timestamp: 3,
        },
      },
      { type: "agent_start" },
      {
        type: "message_end",
        message: { ...assistantStart().message, stopReason: "stop", timestamp: 4 },
      },
      { type: "agent_settled" },
    ] as Parameters<FakeFeed["event"]>[0][])
      server.stream().push(feed.event(event));
    await settled(() =>
      expect(host.querySelector("[data-stop-note]")?.getAttribute("data-stop-note")).toBe(
        "recovered",
      ),
    );
    expect(host.querySelector("[data-stop-note]")?.textContent).toContain("Retried.");
    expect(host.querySelectorAll("[data-helm-message='user']")).toHaveLength(1);
    expect(retry()).toBeNull();

    server.stream().push(
      feed.action({
        type: "next-steps-updated",
        nextSteps: [{ label: "Add a legend", prompt: "Add a legend under the chart." }],
      }),
    );
    const idea = () =>
      host.querySelector<HTMLButtonElement>("[data-conversation-action='next-step']");
    await settled(() => expect(idea()?.textContent).toBe("Add a legend"));
    idea()!.click();
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    await settled(() => expect(inputValue(input)).toBe("Add a legend under the chart."));
    expect(idea()).toBeNull();
    expect(server.commands).toHaveLength(2);
  });

  test("a stopped turn's card offers Continue, which goes on in the same turn", async () => {
    const feed = new FakeFeed("chat-1");
    feed.state = { ...feed.state, contextReady: true };
    feed.event(userMessage("add a chart"));
    feed.event({ type: "agent_start" });
    feed.event({
      type: "message_end",
      message: { ...assistantStart().message, stopReason: "aborted" },
    } as Parameters<FakeFeed["event"]>[0]);
    feed.event({ type: "agent_settled", aborted: true });
    const conversation = await opened(feed);
    const host = mount(() => <Chat conversation={conversation} />);
    const action = () =>
      host.querySelector<HTMLButtonElement>("[data-conversation-action='continue']");
    await settled(() => expect(action()?.textContent).toBe("Continue"));
    expect(action()!.closest("[data-activity-card]")?.getAttribute("data-activity-state")).toBe(
      "stopped",
    );
    expect(host.querySelector("[data-conversation-action='retry']")).toBeNull();
    answerOk();
    action()!.click();
    await settled(() => expect(server.commands).toHaveLength(1));
    expect(server.commands[0]!.request.command).toEqual({ type: "retry" });
    await settled(() => expect(action()).toBeNull());
    for (const event of [
      {
        type: "message_end",
        message: {
          role: "custom",
          customType: "karst-retry",
          content: [],
          display: false,
          timestamp: 3,
        },
      },
      { type: "agent_start" },
      {
        type: "message_end",
        message: { ...assistantStart().message, stopReason: "stop", timestamp: 4 },
      },
      { type: "agent_settled" },
    ] as Parameters<FakeFeed["event"]>[0][])
      server.stream().push(feed.event(event));
    await settled(() =>
      expect(host.querySelector("[data-stop-note]")?.textContent).toBe("Stopped. Continued."),
    );
    expect(host.querySelectorAll("[data-helm-message='user']")).toHaveLength(1);
    expect(action()).toBeNull();
  });

  test("a dialog question shows as a modal form of the application chat", async () => {
    formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("dialog", "q1"));
    const conversation = await opened(feed);
    mount(() => <Chat conversation={conversation} />);
    await settled(() =>
      expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1),
    );
  });

  test("full tool cards, Pi's queues with Clear queue, the host queue, and Stop with its refusal", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event({ type: "agent_start" });
    feed.event(assistantStart());
    feed.event({
      type: "message_update",
      usage: USAGE,
      assistantMessageEvent: {
        type: "toolcall_end",
        contentIndex: 0,
        toolCall: {
          type: "toolCall",
          id: "t1",
          name: "template_search",
          arguments: { query: "wizard" },
        },
      },
    });
    feed.event({ type: "queue_update", steering: ["use bars"], followUp: ["then a table"] });
    feed.action({ type: "host-queue-updated", messages: ["from the app"] });
    const conversation = await opened(feed);
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector('[data-helm-tool="template_search"]')).not.toBeNull(),
    );
    expect(host.querySelector("[data-conversation-tool]")).toBeNull();
    expect(
      [...host.querySelectorAll("[data-conversation-queued]")].map((line) => [
        line.getAttribute("data-conversation-queued"),
        line.textContent,
      ]),
    ).toEqual([
      ["steer", "Steer: use bars"],
      ["follow-up", "Follow-up: then a table"],
      ["host", "Queued: from the app"],
    ]);

    const refused = {
      code: "KST_CLASSIFIER_TURN_BUSY",
      fault: "user",
      message: "KST_CLASSIFIER_TURN_BUSY: a classifier turn is running",
      repair: { id: "wait-for-classifier-turn", params: {} },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: refused } },
    }));
    host.querySelector<HTMLButtonElement>("[data-conversation-action='clear-queue']")!.click();
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='clear-queue']")?.textContent).toBe(
        "KST_CLASSIFIER_TURN_BUSY: a classifier turn is running",
      ),
    );
    expect(server.commands.at(-1)?.request.command).toEqual({ type: "clear_queue" });
    host.querySelector<HTMLButtonElement>("[data-conversation-action='stop']")!.click();
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='stop']")?.textContent).toBe(
        "KST_CLASSIFIER_TURN_BUSY: a classifier turn is running",
      ),
    );
    expect(server.commands.at(-1)?.request.command).toEqual({ type: "cancel" });

    answerOk();
    host.querySelector<HTMLButtonElement>("[data-conversation-action='clear-queue']")!.click();
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='clear-queue']")).toBeNull(),
    );
    server.stream().push(feed.event({ type: "queue_update", steering: [], followUp: [] }));
    await settled(() =>
      expect(host.querySelector("[data-conversation-action='clear-queue']")).toBeNull(),
    );
    // Clear queue leaves the host queue: those sends run in turn or leave through Stop.
    expect(
      [...host.querySelectorAll("[data-conversation-queued]")].map((line) => line.textContent),
    ).toEqual(["Queued: from the app"]);
    host.querySelector<HTMLButtonElement>("[data-conversation-action='stop']")!.click();
    await settled(() => expect(host.querySelector("[data-conversation-error='stop']")).toBeNull());
    expect(server.commands.at(-1)?.request.command).toEqual({ type: "cancel" });
  });
});

describe("an application chat's confirmation", () => {
  test("a row hold and a misfit card show their forms, which confirm through the chat's conversation", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event({ type: "agent_start" });
    feed.event(assistantStart());
    const held = {
      revision: 1,
      outcome: "confirmation-required",
      operationId: "dbc1_rows",
      preview: {
        projectRoot: "/project",
        database: { kind: "sqlite", identity: "db" },
        acceptedRevisionId: "r1",
        acceptedRecordId: "rr1",
        activeVersionId: "v1",
        activeManifestDigest: "d1",
        workspaceRevision: "w1",
        plan: {
          revision: 1,
          cleanupId: "rows-1",
          entity: "orders",
          scope: "row-remove",
          columns: [],
          collection: "orders",
          rows: [{ id: "c", cells: { status: "open" }, cut: [] }],
          labels: { fields: {}, references: {} },
          rowsDigest: "digest",
        },
        blockingRevisions: [],
        dataLossWarning: "Permanently deletes these rows. Undo and restore do not bring them back.",
      },
      diagnostics: [],
    };
    const hex = "0".repeat(32);
    const basis = {
      kind: "project",
      snapshot: {
        revision: 3,
        accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
        head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
        derivationContextId: `dc1_b3:${hex}`,
      },
    };
    const misfits = {
      revision: 1,
      target: { kind: "project" },
      basis,
      status: "confirmation-required",
      draft: { generation: 1, dirty: true, invalidated: false },
      diagnostics: [],
      confirmation: {
        operationId: `ati1_b3:${"1".repeat(32)}`,
        assessmentId: `aa2_b3:${"2".repeat(32)}`,
        reasons: [],
        misfits: [
          {
            id: "enum/todo/status/archived",
            kind: "enum",
            entity: "todo",
            field: "status",
            value: "archived",
            rows: 3,
            options: [{ action: "delete-rows", rows: 3 }],
          },
        ],
      },
    };
    const calls: readonly (readonly [string, string, JsonValue, JsonValue])[] = [
      ["t1", "data_remove", { collection: "orders", where: {} }, held],
      ["t2", "apply_patch", { patch: "" }, misfits],
    ];
    for (const [index, [id, name, args, value]] of calls.entries()) {
      feed.event({
        type: "message_update",
        usage: USAGE,
        assistantMessageEvent: {
          type: "toolcall_end",
          contentIndex: index,
          toolCall: { type: "toolCall", id, name, arguments: args },
        },
      });
      const content = [{ type: "text", text: JSON.stringify(value) }];
      feed.event({
        type: "tool_execution_end",
        toolCallId: id,
        toolName: name,
        result: {
          content,
          details: { mcpTool: name, result: { content, structuredContent: value } },
        },
        isError: false,
      });
    }
    const conversation = await opened(feed);
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data: { status: "saved", diagnostics: [] },
      },
    }));
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector("[data-helm-action='confirm-row-hold']")).not.toBeNull(),
    );
    expect(host.querySelector("[data-helm-action='confirm-misfits']")).not.toBeNull();
    // A click on the hold button asks again; the second step's Confirm sends.
    host.querySelector<HTMLButtonElement>("[data-helm-action='confirm-row-hold']")!.click();
    flush();
    host.querySelector<HTMLButtonElement>("[data-helm-action='confirm-row-hold-confirm']")!.click();
    await settled(() =>
      expect(host.querySelector("[data-helm-row-hold-outcome]")?.textContent).toBe(
        "Deleted 1 row.",
      ),
    );
    expect(server.commands.at(-1)?.request.command).toEqual({
      type: "confirm_operation",
      operationId: "dbc1_rows",
    });
  });
});

describe("parts", () => {
  test("parts compose under ChatRoot, which renders one data-chat root; a part outside a root is a TypeError", async () => {
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = mount(() => (
      <main>
        <ChatRoot conversation={conversation}>
          <ChatComposer compact />
          <ChatTranscript />
        </ChatRoot>
      </main>
    ));
    await settled(() =>
      expect(
        host.querySelector("main > [data-chat][data-conversation-transcript='chat-1']"),
      ).not.toBeNull(),
    );
    const root = host.querySelector("[data-chat]")!;
    expect(root.firstElementChild?.matches("[data-conversation-composer]")).toBe(true);
    expect(root.querySelector('[role="log"]')).not.toBeNull();
    expect(root.querySelector("[data-conversation-action='stop']")).toBeNull();
    expect(() => mount(() => <ChatComposer />)).toThrow(TypeError);
  });

  test("dictated words cover the input after a copy of the draft, the last interim ones marked, each word's element kept while it changes", () => {
    const store = chatComposerStore();
    store.update("draft-dictation", () => ({ text: "Make it", pending: [], failed: [] }));
    const [words, setWords] = createSignal<DictationWords | null>(null, { ownedWrite: true });
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => null,
      connected: () => false,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: () => "draft-dictation",
      stoppable: () => false,
      submit: async () => ({ ok: true, queued: false }),
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer dictation={words} />
      </ChatProvider>
    ));
    flush();
    expect(host.querySelector(".composer-dictation")).toBeNull();
    setWords({ words: ["blue", "an"], interim: 1, final: false });
    flush();
    const cover = host.querySelector<HTMLElement>(".composer-dictation")!;
    expect(host.querySelector("[data-conversation-dictating]")).not.toBeNull();
    expect(cover.querySelector("[inert]")!.textContent).toBe("Make it");
    const spans = (): HTMLElement[] => [
      ...cover.querySelectorAll<HTMLElement>(".composer-dictation-word"),
    ];
    // The draft ends in a letter: the words follow it after a space.
    expect(spans().map((span) => span.textContent)).toEqual([" blue", " an"]);
    expect(spans().map((span) => span.hasAttribute("data-interim"))).toEqual([false, true]);
    const second = spans()[1];
    setWords({ words: ["blue", "and", "green"], interim: 0, final: true });
    flush();
    expect(spans().map((span) => span.textContent)).toEqual([" blue", " and", " green"]);
    expect(spans().some((span) => span.hasAttribute("data-interim"))).toBe(false);
    expect(spans()[1]).toBe(second);
    expect(cover.hasAttribute("data-final")).toBe(true);
    setWords(null);
    flush();
    expect(host.querySelector(".composer-dictation")).toBeNull();
  });

  test("a draft whose key changed while prepare waited is not sent; it stays under its own key", async () => {
    const store = chatComposerStore();
    store.update("draft-a", () => ({ text: "for a", pending: [], failed: [] }));
    const [key, setKey] = createSignal<ChatDraftKey>("draft-a", { ownedWrite: true });
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => null,
      connected: () => false,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: key,
      stoppable: () => false,
      submit,
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    let release!: () => void;
    const prepare = vi.fn(
      () =>
        new Promise<{}>((resolve) => {
          release = () => resolve({});
        }),
    );
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer prepare={prepare} />
      </ChatProvider>
    ));
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() => expect(prepare).toHaveBeenCalledOnce());
    setKey("draft-b");
    flush();
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(submit).not.toHaveBeenCalled();
    expect(store.get("draft-a")).toMatchObject({ text: "for a", pending: [] });
    expect(store.get("draft-b").pending).toEqual([]);
  });

  test("a refused send returns to the input only where a composer shows its draft; elsewhere it is a failed submission", async () => {
    const store = chatComposerStore();
    const [key, setKey] = createSignal<ChatDraftKey>("draft-a", { ownedWrite: true });
    const answers: ((result: ChatSendResult) => void)[] = [];
    const refusal = {
      ok: false as const,
      code: "KST_PROGRAM_ENDED",
      reason: "restart",
      message: "KST_PROGRAM_ENDED: ended",
    };
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => null,
      connected: () => false,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: key,
      stoppable: () => false,
      submit: () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(
      () => (
        <ChatProvider controller={controller}>
          <ChatComposer />
        </ChatProvider>
      ),
      host,
    );
    flush();
    const send = (text: string): void => {
      store.update(key(), (draft) => ({ ...draft, text }));
      flush();
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    };

    // Shown, empty, no failed submission: back into the input.
    send("first");
    await settled(() => expect(answers).toHaveLength(1));
    answers[0]!(refusal);
    await settled(() =>
      expect(store.get("draft-a")).toMatchObject({ text: "first", pending: [], failed: [] }),
    );

    // The user left the draft while its send was in flight: a failed submission, the input untouched.
    send("second");
    await settled(() => expect(answers).toHaveLength(2));
    setKey("draft-b");
    flush();
    answers[1]!(refusal);
    await settled(() =>
      expect(store.get("draft-a").failed.map((record) => record.text)).toEqual(["second"]),
    );
    expect(store.get("draft-a")).toMatchObject({ text: "", pending: [] });

    // No composer mounted: also a failed submission.
    send("third");
    await settled(() => expect(answers).toHaveLength(3));
    dispose();
    host.remove();
    answers[2]!(refusal);
    await settled(() =>
      expect(store.get("draft-b").failed.map((record) => record.text)).toEqual(["third"]),
    );
    expect(store.get("draft-b").text).toBe("");
  });

  test("with errors left to the host, a refused or thrown send hands the host its text", async () => {
    const store = chatComposerStore();
    const failures: string[] = [];
    let answer: () => Promise<ChatSendResult> = async () => ({
      ok: false,
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      reason: "held",
      message: "KST_AGENT_ATTACHMENT_REFUSED: held",
    });
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => null,
      connected: () => false,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: () => "draft-failed",
      stoppable: () => false,
      submit: () => answer(),
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(
      () => (
        <ChatProvider controller={controller}>
          <ChatComposer errors={false} onSendFailed={(text) => failures.push(text)} />
        </ChatProvider>
      ),
      host,
    );
    try {
      flush();
      const send = (text: string): void => {
        store.update("draft-failed", (draft) => ({ ...draft, text }));
        flush();
        host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
      };
      send("refused");
      await settled(() => expect(failures).toEqual(["KST_AGENT_ATTACHMENT_REFUSED: held"]));
      answer = async () => {
        throw new Error("the link closed");
      };
      send("thrown");
      await settled(() => expect(failures).toHaveLength(2));
      expect(failures[1]).toContain("the link closed");
      // The composer's own error line stays hidden.
      expect(host.querySelector('[role="alert"]')).toBeNull();
    } finally {
      dispose();
      host.remove();
    }
  });

  test("Enter while an attachment prepares sends nothing; a ready draft sends its images and files, and a refusal returns both", async () => {
    const store = chatComposerStore();
    const key = "draft-attachments";
    const photo: PreparedImage = {
      kind: "image",
      name: "shot.png",
      image: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
      width: 1,
      height: 1,
    };
    const notes: PreparedFile = {
      kind: "file",
      file: { name: "notes.md", text: "# Notes" },
      size: 7,
      budget: 9,
    };
    store.update(key, () => ({
      text: "fix this",
      pending: [],
      failed: [],
      attachments: [photo, notes],
    }));
    const answers: ((result: ChatSendResult) => void)[] = [];
    const submit = vi.fn<ChatController["submit"]>(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    const failures: string[] = [];
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => null,
      connected: () => false,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: () => key,
      stoppable: () => false,
      submit,
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    const [attachments, setAttachments] = createSignal(true, { ownedWrite: true });
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer attachments={attachments()} onSendFailed={(text) => failures.push(text)} />
      </ChatProvider>
    ));
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    expect(host.querySelectorAll("[data-conversation-attachment]")).toHaveLength(2);
    expect(host.querySelector("[data-conversation-attachment-notice]")).toBeNull();

    // Enter calls the send itself, so the gate is in `send`, not only on the buttons.
    const add = store.startAdd(key);
    press(input, {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(submit).not.toHaveBeenCalled();
    expect(failures).toEqual(["Wait for the attachments to finish preparing."]);
    add.done();

    // A composer that takes none sends none, rather than the text alone.
    setAttachments(false);
    flush();
    press(input, {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(submit).not.toHaveBeenCalled();
    expect(failures.at(-1)).toBe("Remove the attachments: this chat takes none.");
    setAttachments(true);
    flush();

    press(input, {});
    await settled(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit.mock.calls[0]![0]).toMatchObject({
      text: "fix this",
      images: [photo.image],
      files: [notes.file],
    });
    expect(store.get(key).attachments).toBeUndefined();
    expect(store.get(key).pending[0]?.attachments).toEqual([photo, notes]);

    answers[0]!({
      ok: false,
      code: "KST_HELM_ATTACHMENT_REFUSED",
      reason: "vision",
      message: "KST_HELM_ATTACHMENT_REFUSED: the model cannot see images",
    });
    await settled(() =>
      expect(store.get(key)).toMatchObject({
        text: "fix this",
        pending: [],
        failed: [],
        attachments: [photo, notes],
      }),
    );
  });

  test("a refused send whose attachments no longer fit stays a failed row; Restore refuses until they fit", async () => {
    const store = chatComposerStore();
    const key = "draft-restore-fit";
    const photo = (name: string): PreparedImage => ({
      kind: "image",
      name,
      image: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
      width: 1,
      height: 1,
    });
    const sent = photo("sent.png");
    store.update(key, () => ({ text: "fix this", pending: [], failed: [], attachments: [sent] }));
    const answers: ((result: ChatSendResult) => void)[] = [];
    const controller = attachmentController(key, {
      submit: () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    });
    const failures: string[] = [];
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer attachments onSendFailed={(text) => failures.push(text)} />
      </ChatProvider>
    ));
    press(host.querySelector<HTMLElement>("[data-conversation-input]")!, {});
    await settled(() => expect(answers).toHaveLength(1));
    // Four attached while the send waits: the refused one's image would make five.
    const four = ["a", "b", "c", "d"].map((name) => photo(`${name}.png`));
    store.update(key, (draft) => ({ ...draft, attachments: four }));
    answers[0]!({
      ok: false,
      code: "KST_HELM_COMMAND_REFUSED",
      reason: "refused",
      message: "KST_HELM_COMMAND_REFUSED: refused",
    });
    await settled(() => expect(store.get(key).failed).toHaveLength(1));
    expect(store.get(key)).toMatchObject({ text: "", pending: [], attachments: four });

    const restoreButton = () =>
      host.querySelector<HTMLButtonElement>("[data-conversation-action='restore']")!;
    restoreButton().click();
    flush();
    expect(failures.at(-1)).toBe("Remove attachments to restore this message.");
    expect(store.get(key)).toMatchObject({ text: "", attachments: four });
    expect(store.get(key).failed).toHaveLength(1);
    // With room again it restores the text and its image after the draft's.
    store.update(key, (draft) => ({ ...draft, attachments: four.slice(0, 3) }));
    restoreButton().click();
    flush();
    expect(store.get(key)).toMatchObject({
      text: "fix this",
      failed: [],
      attachments: [...four.slice(0, 3), sent],
    });
  });

  test("an add that starts while prepare waits holds the send", async () => {
    const store = chatComposerStore();
    const key = "draft-prepare-add";
    store.update(key, () => ({ text: "fix this", pending: [], failed: [] }));
    const submit = vi.fn<ChatController["submit"]>(async () => ({ ok: true, queued: false }));
    const controller = attachmentController(key, { submit });
    let release!: () => void;
    const failures: string[] = [];
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer
          attachments
          prepare={() =>
            new Promise((resolve) => {
              release = () => resolve({});
            })
          }
          onSendFailed={(text) => failures.push(text)}
        />
      </ChatProvider>
    ));
    press(host.querySelector<HTMLElement>("[data-conversation-input]")!, {});
    await settled(() => expect(release).toBeDefined());
    const add = store.startAdd(key);
    release();
    await settled(() =>
      expect(failures).toEqual(["Wait for the attachments to finish preparing."]),
    );
    expect(submit).not.toHaveBeenCalled();
    expect(store.get(key)).toMatchObject({ text: "fix this", pending: [] });
    add.done();
  });

  test("an add's notice stays with its draft: one that lands while another draft shows says so when its draft shows again", async () => {
    const store = chatComposerStore();
    const [key, setKey] = createSignal<ChatDraftKey>("notice-a", { ownedWrite: true });
    const note = (name: string): PreparedFile => ({
      kind: "file",
      file: { name, text: "x" },
      size: 1,
      budget: 3,
    });
    store.update("notice-a", () => ({ text: "", pending: [], failed: [] }));
    store.update("notice-b", () => ({ text: "", pending: [], failed: [] }));
    const controller: ChatController = {
      ...attachmentController("notice-a", { submit: async () => ({ ok: true, queued: false }) }),
      draftKey: key,
    };
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer attachments />
      </ChatProvider>
    ));
    const notice = () => host.querySelector("[data-conversation-attachment-notice]")?.textContent;
    // A file dropped in draft a; draft b shows while it prepares, and a fills up meanwhile.
    const drop = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
      dataTransfer: {
        types: ["Files"],
        files: [new File(["late"], "late.md", { type: "text/markdown" })],
      },
    });
    host.querySelector("form")!.dispatchEvent(drop);
    setKey("notice-b");
    store.update("notice-a", (draft) => ({
      ...draft,
      attachments: ["1.md", "2.md", "3.md", "4.md"].map(note),
    }));
    flush();
    await settled(() => expect(store.adding("notice-a")).toBe(false));
    flush();
    expect(notice()).toBeUndefined();
    setKey("notice-a");
    flush();
    expect(notice()).toBe("Attach up to 4 images or files a message.");
    expect(store.get("notice-a").attachments).toHaveLength(4);
  });

  test("the input shows its draft's text when it changes without typing and on a conversation switch; a hint describes it", async () => {
    const store = chatComposerStore();
    const [key, setKey] = createSignal<ChatDraftKey>("fit-a", { ownedWrite: true });
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => null,
      connected: () => false,
      unresolved: () => null,
      state: () => initialHelmState,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: key,
      stoppable: () => false,
      submit: async () => ({ ok: true, queued: false }),
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    store.update("fit-a", (draft) => ({ ...draft, text: "one\ntwo\nthree" }));
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <ChatComposer hint="Enter to send." />
      </ChatProvider>
    ));
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    await settled(() => expect(inputValue(input)).toBe("one\ntwo\nthree"));
    // A restore or an insert writes the store, not the input.
    store.update("fit-a", (draft) => ({ ...draft, text: `${draft.text}\nfour` }));
    await settled(() => expect(inputValue(input)).toBe("one\ntwo\nthree\nfour"));
    // A conversation switch shows another draft.
    store.update("fit-b", (draft) => ({ ...draft, text: "other" }));
    setKey("fit-b");
    await settled(() => expect(inputValue(input)).toBe("other"));
    typeInto(input, "short");
    expect(store.get("fit-b").text).toBe("short");
    const described = input.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(described.map((id) => document.getElementById(id)?.textContent).filter(Boolean)).toEqual(
      ["Enter to send."],
    );
  });

  test("a message sent while no turn runs shows as sent until its send is refused, whichever composer is mounted; one sent while a turn runs does not", async () => {
    const store = chatComposerStore();
    const [state, setState] = createSignal<HelmState>(initialHelmState, { ownedWrite: true });
    const [shown, setShown] = createSignal(true, { ownedWrite: true });
    const answers: ((result: ChatSendResult) => void)[] = [];
    const refusal = {
      ok: false as const,
      code: "KST_PROGRAM_ENDED",
      reason: "restart",
      message: "KST_PROGRAM_ENDED: ended",
    };
    const controller: ChatController = {
      log: () => undefined,
      conversationId: () => "sent-chat",
      connected: () => true,
      unresolved: () => null,
      state,
      queue: () => initialHelmState.queue,
      closed: () => false,
      draftKey: () => "sent-chat",
      stoppable: () => false,
      submit: () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
      stop: async () => ({ ok: true }),
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
      }),
      classifierInput: createClassifierFormInput(),
    };
    const host = mount(() => (
      <ChatProvider controller={controller}>
        <Show when={shown()}>
          <ChatComposer />
        </Show>
      </ChatProvider>
    ));
    const sent = () => store.sentIn("sent-chat").map((message) => [message.text, message.after]);
    const send = async (text: string): Promise<void> => {
      store.update("sent-chat", (draft) => ({ ...draft, text }));
      flush();
      const count = answers.length;
      host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
      await settled(() => expect(answers).toHaveLength(count + 1));
      flush();
    };

    // In flight: shown as sent with the log's count then, and no submission row; answered, still
    // shown, also after its composer unmounted.
    await send("first");
    expect(sent()).toEqual([["first", 0]]);
    expect(host.querySelector("[data-conversation-submission]")).toBeNull();
    setShown(false);
    flush();
    answers[0]!({ ok: true, queued: false });
    await settled(() => expect(store.get("sent-chat").pending).toEqual([]));
    expect(sent()).toEqual([["first", 0]]);
    store.logShows("sent-chat", 1, false);
    expect(sent()).toEqual([]);
    setShown(true);
    flush();

    // Refused: no longer shown as sent; the text returns to the input.
    await send("second");
    expect(sent()).toEqual([["second", 0]]);
    answers[1]!(refusal);
    await settled(() => expect(store.get("sent-chat").text).toBe("second"));
    expect(sent()).toEqual([]);

    // While a turn runs, a message waits in a queue, which shows it.
    setState({ ...initialHelmState, connection: "running" });
    flush();
    await send("third");
    expect(sent()).toEqual([]);
    answers[2]!({ ok: true, queued: true });
  });

  test("the transcript shows outgoing messages after the log, in place of the empty chat", () => {
    const host = mount(() => (
      <Transcript
        messages={[]}
        outgoing={[{ id: "s1", text: "add a chart", after: 0 }]}
        empty={() => <p data-empty="" />}
      />
    ));
    expect(host.querySelector("[data-empty]")).toBeNull();
    expect(host.querySelector("[data-chat-outgoing]")?.textContent).toBe("add a chart");
  });

  test("a closed conversation shows one closed notice in place of the composer and Stop", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event({ type: "agent_start" });
    const conversation = await opened(feed);
    const host = mount(() => <Chat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector("[data-conversation-action='stop']")).not.toBeNull(),
    );
    conversation.close();
    await settled(() =>
      expect(host.querySelectorAll("[data-conversation-closed]")).toHaveLength(1),
    );
    expect(host.querySelector("[data-conversation-composer]")).toBeNull();
    expect(host.querySelector("[data-conversation-action='stop']")).toBeNull();
  });
});

describe("a reply's web search sources", () => {
  const SOURCES = [
    { url: "https://www.npmjs.com/package/solid-js", title: "solid-js - npm" },
    { url: "https://github.com/solidjs/solid" },
  ];
  /** User message `u<n>` at timestamp 2n-1 and its reply `a<n>` at 2n, one turn each. */
  function turns(feed: FakeFeed, count: number): void {
    for (let turn = 1; turn <= count; turn += 1) {
      feed.event(userMessage(`question ${String(turn)}`, turn * 2 - 1));
      feed.event({ type: "agent_start" });
      feed.event({
        type: "message_end",
        message: {
          ...assistantStart().message,
          content: [{ type: "text", text: `answer ${String(turn)}` }],
          stopReason: "stop",
          timestamp: turn * 2,
        },
      } as Parameters<FakeFeed["event"]>[0]);
      feed.event({ type: "agent_settled" });
    }
  }
  /** The tree's path u1, a1, u2, a2, then a search record per reply timestamp in `searched`. */
  function tree(searched: readonly number[]): HelmTreeV1 {
    const entries: HelmTreeEntryV1[] = [];
    let parentId: string | null = null;
    const add = (entry: Omit<HelmTreeEntryV1, "parentId" | "timestamp">): void => {
      entries.push({ ...entry, parentId, timestamp: "2026-11-30T00:00:00Z" });
      parentId = entry.id;
    };
    for (const turn of [1, 2]) {
      add({
        id: `u${String(turn)}`,
        type: "message",
        role: "user",
        messageTimestamp: turn * 2 - 1,
      });
      add({
        id: `a${String(turn)}`,
        type: "message",
        role: "assistant",
        messageTimestamp: turn * 2,
      });
      if (searched.includes(turn * 2))
        add({
          id: `w${String(turn)}`,
          type: "custom",
          webSources: SOURCES,
          webSourcesReply: turn * 2,
        });
    }
    return { leafId: parentId, entries };
  }
  const rows = (root: Element): HTMLElement[] => [
    ...root.querySelectorAll<HTMLElement>("[data-helm-web-sources]"),
  ];

  test("a reply's record shows its Sources row under that turn's answer, from the opened tree and after a settle's tree update", async () => {
    const feed = new FakeFeed("chat-1");
    // A snapshot's session is its conversation.
    feed.state = { ...feed.state, session: { id: "chat-1" } };
    turns(feed, 2);
    feed.state = { ...feed.state, tree: tree([4]) };
    const conversation = await opened(feed);
    const host = mount(() => <Chat conversation={conversation} />);
    const turn = (index: number) =>
      host.querySelectorAll<HTMLElement>("[data-activity-turn]")[index]!;
    await settled(() => expect(host.querySelectorAll("[data-activity-turn]")).toHaveLength(2));
    expect(rows(turn(0))).toEqual([]);
    const [row] = rows(turn(1));
    expect(row!.previousElementSibling?.matches("[data-helm-final-answer]")).toBe(true);
    expect(row!.firstElementChild?.textContent).toBe("Sources");
    const links = [...row!.querySelectorAll("a")];
    expect(
      links.map((link) => [
        link.textContent,
        link.getAttribute("href"),
        link.getAttribute("target"),
        link.getAttribute("rel"),
        link.getAttribute("title"),
      ]),
    ).toEqual([
      ["npmjs.com", SOURCES[0]!.url, "_blank", "noopener noreferrer", "solid-js - npm"],
      ["github.com", SOURCES[1]!.url, "_blank", "noopener noreferrer", SOURCES[1]!.url],
    ]);

    // A run's settle refreshes the tree; a record it appended shows under its reply.
    server
      .stream()
      .push(feed.action({ type: "tree-updated", sessionId: "chat-1", tree: tree([2, 4]) }));
    await settled(() => expect(rows(turn(0))).toHaveLength(1));
    expect(rows(turn(1))).toHaveLength(1);
  });

  test("only records on the current path count: none on a sibling branch or below the leaf", () => {
    const entry = (id: string, parentId: string | null, record = false): HelmTreeEntryV1 => ({
      id,
      parentId,
      type: record ? "custom" : "message",
      timestamp: "t",
      ...(record ? { webSources: SOURCES, webSourcesReply: 2 } : {}),
    });
    // a1 has two children: the record w1 and the user message u2 the leaf follows.
    const entries = [entry("u1", null), entry("a1", "u1"), entry("w1", "a1", true)];
    const branched = [...entries, entry("u2", "a1"), entry("a2", "u2")];
    expect(webSourcesByReply({ leafId: "w1", entries: branched }).get(2)).toBe(SOURCES);
    expect(webSourcesByReply({ leafId: "a2", entries: branched }).size).toBe(0);
    // The leaf on the record's parent (a rewind's cut) leaves the record below it.
    expect(webSourcesByReply({ leafId: "a1", entries }).size).toBe(0);
  });

  test("the row links each host once, to its first source", () => {
    const shown = sourcesByHost([
      { url: "https://www.npmjs.com/package/solid-js", title: "solid-js - npm" },
      { url: "https://npmjs.com/package/solid-js/v/1.9.9", title: "solid-js - npm" },
      { url: "https://github.com/solidjs/solid/releases" },
      { url: "https://www.npmjs.com/package/solid-js?activeTab=versions" },
    ]);
    expect(shown.map((source) => source.url)).toEqual([
      "https://www.npmjs.com/package/solid-js",
      "https://github.com/solidjs/solid/releases",
    ]);
  });

  test("a compact transcript shows the row inside the reply the record names", () => {
    const feed = new FakeFeed("chat-1");
    turns(feed, 2);
    const host = mount(() => (
      <Transcript compact messages={feed.state.messages} tree={tree([2])} />
    ));
    const replies = host.querySelectorAll('[data-helm-message="assistant"]');
    expect(replies).toHaveLength(2);
    expect(rows(replies[0]!)).toHaveLength(1);
    expect(rows(replies[1]!)).toEqual([]);
    expect(rows(host)).toHaveLength(1);
  });
});

describe("a program chat's composer", () => {
  /** A mount handle's conversation whose program a test changes. */
  function programChat(initial: string | null) {
    let programId: string | null = initial;
    const listeners = new Set<() => void>();
    const conversation = implementation().programConversation({
      programId: () => programId,
      onProgramChange: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      generate: async () => {
        throw new Error("no generate in this case");
      },
    });
    cleanup.push(() => conversation.close());
    return {
      conversation,
      show: (next: string | null) => {
        programId = next;
        for (const listener of listeners) listener();
      },
    };
  }

  test("a mount switching program keeps the composer's draft; it moves to the program shown", async () => {
    const chat = programChat("a");
    const store = chatComposerStore();
    const host = mount(() => <Chat conversation={chat.conversation} />);
    await settled(() => expect(server.subscribed()).toContain("chat-of-a"));
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    typeInto(input, "half typed");
    expect(store.get("chat-of-a").text).toBe("half typed");
    chat.show("b");
    await settled(() => expect(server.subscribed()).toContain("chat-of-b"));
    await settled(() => expect(store.get("chat-of-b").text).toBe("half typed"));
    expect(store.get("chat-of-a").text).toBe("");
    expect(inputValue(host.querySelector<HTMLElement>("[data-conversation-input]")!)).toBe(
      "half typed",
    );
    typeInto(host.querySelector<HTMLElement>("[data-conversation-input]")!, "half typed, more");
    expect(store.get("chat-of-b").text).toBe("half typed, more");
  });

  test("text typed before the program exists is under the program's id once it arrives, with no view mounted", async () => {
    const chat = programChat(null);
    const store = chatComposerStore();
    const first = document.createElement("div");
    document.body.append(first);
    const dispose = render(() => <Chat conversation={chat.conversation} />, first);
    flush();
    await settled(() => expect(first.querySelector("[data-conversation-input]")).not.toBeNull());
    typeInto(first.querySelector<HTMLElement>("[data-conversation-input]")!, "before the program");
    dispose();
    first.remove();
    chat.show("a");
    await settled(() => expect(store.get("chat-of-a").text).toBe("before the program"));
    const host = mount(() => <Chat conversation={chat.conversation} />);
    await settled(() =>
      expect(inputValue(host.querySelector<HTMLElement>("[data-conversation-input]")!)).toBe(
        "before the program",
      ),
    );
  });
});

/** A controller with no conversation over draft `key`, for composer tests that only send. */
function attachmentController(
  key: ChatDraftKey,
  overrides: Pick<ChatController, "submit">,
): ChatController {
  return {
    log: () => undefined,
    conversationId: () => null,
    connected: () => false,
    unresolved: () => null,
    state: () => initialHelmState,
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: () => false,
    stop: async () => ({ ok: true }),
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "none" },
    }),
    classifierInput: createClassifierFormInput(),
    ...overrides,
  };
}
