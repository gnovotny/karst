// @vitest-environment jsdom
// Application conversations: the browser implementation
// behind `karst/chat`'s `conversations`, shown with `<CompactChat>`. The cases with the
// Helm panel on the same page are Helm's (`helm/test/conversations-panel.test.tsx`).
import { render } from "@solidjs/web";
import { createRoot, createSignal, createTrackedEffect, flush, onSettled, Show } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { describe, expect, test } from "vitest";

import { conversations, type Conversation } from "@karst/client-runtime/conversations";
import { CompactChat } from "../src/chat";
import { chatComposerStore } from "../src/composer-store";
import type { RunQuestion } from "@karst/client-runtime/programs/provider";
import { createConversationsChannel } from "../src/binding";
import { createApplicationConversations } from "../src/conversations";
import { claimApplicationQuestions } from "../src/questions";
import { transcriptReadiness } from "../src/transcript-gate";
import {
  FakeFeed,
  USAGE,
  assistantStart,
  textDelta,
  userMessage,
} from "./helpers/fake-helm-server";
import {
  CLIENT,
  IMPLEMENTATION,
  RUN,
  askFeed,
  changed,
  channel,
  cleanup,
  dialogIds,
  followed,
  formProvider,
  implementation,
  mount,
  opened,
  question,
  questions,
  runQuestion,
  runReads,
  runs,
  server,
  setChannel,
  settle,
  settled,
  slot,
  useApplicationConversations,
} from "./helpers/application-conversations";
import { inputValue, typeInto } from "./helpers/composer-input";

useApplicationConversations();

describe("conversations.open and list", () => {
  test("open by name creates an app chat, follows its state as a store and sends and cancels by command", async () => {
    const feed = new FakeFeed("chat-1");
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-1" } }));
    const conversation = await conversations.open({
      name: "support",
      route: "classifier-then-agent",
      instructions: "Help with orders.",
      policy: "reduced",
    });
    cleanup.push(() => conversation.close());
    expect(server.createRequests).toEqual([
      {
        id: server.creates[0],
        kind: "app",
        name: "support",
        route: "classifier-then-agent",
        instructions: "Help with orders.",
        policy: "reduced",
      },
    ]);
    expect(conversation).toMatchObject({ id: "chat-1", name: "support" });
    expect(conversation.state).toMatchObject({
      id: "chat-1",
      name: "support",
      messages: [],
      running: false,
      queue: { steering: [], followUp: [], host: [] },
      questions: [],
      notices: [],
      programs: [],
      route: { requested: null, effective: null },
    });
    await settled(() => expect(server.subscribed()).toEqual(["chat-1"]));
    feed.action({ type: "route-updated", requested: "classifier-then-agent", effective: "agent" });
    server.stream().push(feed.snapshot());

    // The store is reactive: a rendered expression sees each record.
    const seen: string[] = [];
    await settled(() =>
      expect(conversation.state.route).toEqual({
        requested: "classifier-then-agent",
        effective: "agent",
      }),
    );
    const host = mount(() => (
      <p id="mirror">
        {conversation.state.messages.length}:{String(conversation.state.running)}:
        {conversation.state.queue.host.join(",")}:{conversation.state.programs.join(",")}
      </p>
    ));
    expect(host.textContent).toBe("0:false::");
    for (const record of [
      feed.event({ type: "agent_start" }),
      feed.event(userMessage("hello")),
      feed.action({ type: "host-queue-updated", messages: ["later"] }),
      feed.action({ type: "programs-updated", programIds: ["orders"] }),
    ]) {
      server.stream().push(record);
      seen.push(record.kind);
    }
    await settled(() => expect(host.textContent).toBe("1:true:later:orders"));
    expect(seen).toEqual(["event", "event", "action", "action"]);

    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "send" ? { data: { queued: true } } : {}),
      },
    }));
    expect(await conversation.send("next")).toEqual({ ok: true, queued: true });
    expect(await conversation.cancel()).toEqual({ ok: true });
    expect(
      server.commands.map((command) => [command.conversationId, command.request.command]),
    ).toEqual([
      ["chat-1", { type: "send", message: "next" }],
      ["chat-1", { type: "cancel" }],
    ]);
    expect(() => conversation.send("  ")).toThrow(TypeError);
  });

  test("open by id names the conversation; refusals reject coded and send refusals are data", async () => {
    const diagnostic = {
      code: "KST_APP_CONVERSATION_NOT_FOUND",
      fault: "user",
      message: "KST_APP_CONVERSATION_NOT_FOUND: not an application chat",
      repair: { id: "open-app-conversation", params: { id: "dev-1" } },
    };
    server.replyCreate(() => ({ status: 404, body: { ok: false, error: diagnostic } }));
    await expect(conversations.open({ id: "dev-1" })).rejects.toMatchObject({
      ok: false,
      code: "KST_APP_CONVERSATION_NOT_FOUND",
      reason: "open-app-conversation",
      diagnostic,
    });
    expect(server.createRequests.at(-1)).toEqual({
      id: server.creates.at(-1),
      kind: "app",
      conversationId: "dev-1",
    });

    server.replyCreate(() => ({ status: 502, body: "gateway down" }));
    await expect(conversations.open()).rejects.toMatchObject({
      ok: false,
      code: "KST_CONVERSATION_REQUEST_FAILED",
      reason: "transport",
      diagnostic: {
        fault: "system",
        repair: { id: "retry-conversation-request", params: { reason: "transport" } },
      },
    });
    expect(server.createRequests.at(-1)).toEqual({ id: server.creates.at(-1), kind: "app" });

    // Reopened by id: the reply names the chat.
    server.replyCreate(() => ({
      status: 200,
      body: { ok: true, conversationId: "chat-1", name: "support" },
    }));
    const byId = await conversations.open({ id: "chat-1" });
    cleanup.push(() => byId.close());
    expect(byId).toMatchObject({ id: "chat-1", name: "support" });
    expect(byId.state).toMatchObject({ id: "chat-1", name: "support" });

    const conversation = await opened(new FakeFeed("chat-1"));
    const busy = {
      code: "KST_PROGRAM_ENDED",
      fault: "user",
      message: "ended",
      repair: { id: "generate-fresh-program", params: { reason: "restart", programId: "p" } },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: busy } },
    }));
    expect(await conversation.send("hello")).toMatchObject({
      ok: false,
      code: "KST_PROGRAM_ENDED",
      reason: "restart",
    });
    server.reply(() => ({ status: 502, body: "gateway down" }));
    expect(await conversation.cancel()).toMatchObject({
      ok: false,
      code: "KST_CONVERSATION_REQUEST_FAILED",
      reason: "transport",
    });
  });

  test("send's whileRunning goes with the send command, also after close; the service's reply says whether it waits; anything else is a TypeError", async () => {
    const feed = new FakeFeed("chat-1");
    const conversation = await opened(feed);
    // The service decides on arrival: here only "idle" starts a turn.
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "send"
          ? { data: { queued: request.command.message !== "idle" } }
          : {}),
      },
    }));
    const last = () => server.commands.at(-1)?.request.command;
    expect(await conversation.send("idle", { whileRunning: "steer" })).toEqual({
      ok: true,
      queued: false,
    });
    expect(last()).toEqual({ type: "send", message: "idle", whileRunning: "steer" });
    expect(await conversation.send("then a table", { whileRunning: "follow-up" })).toEqual({
      ok: true,
      queued: true,
    });
    expect(last()).toEqual({ type: "send", message: "then a table", whileRunning: "follow-up" });
    expect(await conversation.send("queued", { whileRunning: "queue" })).toEqual({
      ok: true,
      queued: true,
    });
    expect(last()).toEqual({ type: "send", message: "queued" });
    expect(await conversation.send("queued", {})).toEqual({ ok: true, queued: true });
    expect(last()).toEqual({ type: "send", message: "queued" });
    const commands = server.commands.length;
    for (const options of [
      { whileRunning: "later" },
      { whileRunning: "follow_up" },
      { whileRunning: null },
      { mode: "steer" },
      null,
      "steer",
    ]) {
      expect(() => conversation.send("x", options as never)).toThrow(TypeError);
    }
    expect(server.commands).toHaveLength(commands);
    // A closed conversation's last delivered state does not decide either.
    conversation.close();
    expect(await conversation.send("after close", { whileRunning: "steer" })).toEqual({
      ok: true,
      queued: true,
    });
    expect(last()).toEqual({ type: "send", message: "after close", whileRunning: "steer" });

    // A program chat: before its program exists a send generates it; then it goes to the program's chat.
    server.replyCreate((_id, request) => ({
      status: 200,
      body: {
        ok: true,
        conversationId: request.kind === "program" ? `chat-of-${request.programId}` : "chat-1",
      },
    }));
    let programId: string | null = null;
    const generated: string[] = [];
    const program = implementation().programConversation({
      programId: () => programId,
      onProgramChange: () => () => {},
      generate: async (text) => {
        generated.push(text);
        return { ok: true, programId: "dash", runId: RUN };
      },
    });
    cleanup.push(() => program.close());
    expect(await program.send("make a dashboard", { whileRunning: "steer" })).toEqual({
      ok: true,
      queued: false,
    });
    expect(generated).toEqual(["make a dashboard"]);
    programId = "dash";
    await settled(() => expect(server.subscribed()).toContain("chat-of-dash"));
    expect(await program.send("add a filter", { whileRunning: "steer" })).toEqual({
      ok: true,
      queued: true,
    });
    expect(server.commands.at(-1)).toMatchObject({
      conversationId: "chat-of-dash",
      request: { command: { type: "send", message: "add a filter", whileRunning: "steer" } },
    });
    expect(() => program.send("x", { whileRunning: "now" } as never)).toThrow(TypeError);
  });

  test("open validates synchronously; an id the wire cannot carry is a TypeError too", () => {
    expect(() => conversations.open({ name: "a", id: "b" })).toThrow(TypeError);
    expect(() => conversations.open({ name: "" })).toThrow(TypeError);
    expect(() => conversations.open({ name: "é".repeat(65) })).toThrow(TypeError);
    expect(() => conversations.open({ instructions: "x".repeat(8 * 1024 + 1) })).toThrow(TypeError);
    expect(() => conversations.open({ route: "classifier" as never })).toThrow(TypeError);
    expect(() => conversations.open({ policy: "program" as never })).toThrow(TypeError);
    expect(() => conversations.open({ instruction: "typo" } as never)).toThrow(TypeError);
    expect(() => conversations.open({ id: ".." })).toThrow(TypeError);
    expect(server.creates).toEqual([]);
  });

  test("list reads application chats with their names", async () => {
    server.replyList(() => ({
      status: 200,
      body: {
        sessions: [
          {
            id: "chat-1",
            preview: "hello",
            created: "c",
            modified: "m",
            active: true,
            persisted: true,
            busy: true,
            policy: { refusedCommands: [] },
            owner: { kind: "application", name: "support" },
          },
          {
            id: "chat-2",
            preview: "",
            created: null,
            modified: null,
            active: false,
            persisted: true,
            policy: { refusedCommands: [] },
            owner: { kind: "application" },
          },
        ],
      },
    }));
    expect(await conversations.list()).toEqual([
      {
        id: "chat-1",
        name: "support",
        preview: "hello",
        created: "c",
        modified: "m",
        running: true,
      },
      { id: "chat-2", preview: "", created: null, modified: null, running: false },
    ]);
    expect(server.lists).toEqual(["/__karst/conversations?kind=app"]);
  });

  test("two conversations for one id share a subscription; closing one keeps the other following", async () => {
    const feed = new FakeFeed("chat-1");
    const first = await opened(feed);
    const second = await conversations.open({ name: "support" });
    cleanup.push(() => second.close());
    await settled(() => expect(second.state.id).toBe("chat-1"));
    expect(server.subscribed()).toEqual(["chat-1"]);
    const subscribes = server.subscriptions.filter(
      (entry) => entry.request.subscribe !== undefined,
    ).length;
    first.close();
    first.close();
    server.stream().push(feed.event(userMessage("still here")));
    await settled(() => expect(second.state.messages).toHaveLength(1));
    expect(first.state.messages).toHaveLength(0);
    expect(server.subscribed()).toEqual(["chat-1"]);
    second.close();
    await settled(() => expect(server.subscribed()).toEqual([]));
    expect(
      server.subscriptions.filter((entry) => entry.request.subscribe !== undefined),
    ).toHaveLength(subscribes);
  });

  test("the calling owner's cleanup closes the conversation, also when it ran before the open resolved", async () => {
    const feed = new FakeFeed("chat-1");
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-1" } }));
    let conversation: Conversation | undefined;
    const dispose = createRoot((done) => {
      void conversations.open({ name: "support" }).then((value) => {
        conversation = value;
      });
      return done;
    });
    await settled(() => expect(server.subscribed()).toEqual(["chat-1"]));
    server.stream().push(feed.snapshot());
    dispose();
    await settled(() => expect(server.subscribed()).toEqual([]));
    server.stream().push(feed.event(userMessage("after cleanup")));
    flush();
    expect(conversation?.state.messages).toHaveLength(0);

    // Disposed while the create is in flight: the conversation arrives closed and holds nothing.
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const fetch = server.fetch;
    channel.close();
    setChannel(
      createConversationsChannel({
        clientId: () => CLIENT,
        retry: { initialMs: 1, maxMs: 4 },
        fetch: async (input, init) => {
          if (input === "/__karst/conversations" && init.method === "POST") await answered;
          return fetch(input, init);
        },
      }),
    );
    const before = server.subscriptions.length;
    let late: Conversation | undefined;
    const disposeEarly = createRoot((done) => {
      void conversations.open({ name: "support" }).then((value) => {
        late = value;
      });
      return done;
    });
    disposeEarly();
    answer();
    await settled(() => expect(late).toBeDefined());
    await Promise.resolve();
    flush();
    expect(
      server.subscriptions.slice(before).filter((entry) => entry.request.subscribe !== undefined),
    ).toHaveLength(0);
    expect(late?.state.messages).toHaveLength(0);
    // The create pre-subscribed this tab on the service; the closed conversation releases it.
    await settled(() =>
      expect(
        server.subscriptions
          .slice(before)
          .some((entry) => entry.request.unsubscribe?.includes("chat-1") === true),
      ).toBe(true),
    );
  });

  test("a conversation opened in a tracked effect closes when the effect re-runs", async () => {
    server.replyCreate((_id, request) => ({
      status: 200,
      body: {
        ok: true,
        conversationId: `chat-${request.kind === "app" ? (request.name ?? "") : ""}`,
      },
    }));
    const [name, setName] = createSignal("a");
    const dispose = createRoot((done) => {
      createTrackedEffect(() => {
        void conversations.open({ name: name() });
      });
      return done;
    });
    flush();
    await settled(() => expect(server.subscribed()).toEqual(["chat-a"]));
    setName("b");
    flush();
    await settled(() => expect(server.subscribed()).toEqual(["chat-b"]));
    dispose();
    await settled(() => expect(server.subscribed()).toEqual([]));
  });
});

describe("<CompactChat>", () => {
  test("renders messages, one line per tool call without tool results, notices, the host queue and a small composer", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event(userMessage("hello"));
    feed.event(assistantStart());
    feed.event(textDelta("Hi there"));
    feed.event({
      type: "message_update",
      usage: USAGE,
      assistantMessageEvent: {
        type: "toolcall_end",
        contentIndex: 1,
        toolCall: {
          type: "toolCall",
          id: "t1",
          name: "template_search",
          arguments: { query: "wizard" },
        },
      },
    });
    feed.event({
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "template_search",
      result: { ok: true },
      isError: false,
    });
    feed.event({
      type: "message_end",
      message: {
        role: "toolResult",
        toolCallId: "t1",
        toolName: "template_search",
        content: [{ type: "text", text: "tool output text" }],
        isError: false,
        timestamp: 3,
      },
    });
    feed.action({
      type: "notice",
      notice: {
        kind: "notify",
        level: "error",
        message: "KST_CLASSIFIER_UNAVAILABLE: the classifier has no key",
      },
    });
    feed.action({ type: "host-queue-updated", messages: ["queued one"] });
    const conversation = await opened(feed);
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector('[data-helm-message="user"]')?.textContent).toContain("hello"),
    );
    expect(host.querySelector("[data-conversation-transcript='chat-1']")).not.toBeNull();
    expect(host.textContent).toContain("Hi there");
    const tool = host.querySelector('[data-conversation-tool="template_search"]')!;
    expect(tool.textContent).toBe("template_searchcompleted");
    expect(host.querySelector("[data-helm-tool]")).toBeNull();
    expect(host.querySelector('[data-helm-message="toolResult"]')).toBeNull();
    expect(host.textContent).not.toContain("tool output text");
    expect(host.querySelector('[data-helm-notice="notify"]')?.textContent).toBe(
      "KST_CLASSIFIER_UNAVAILABLE: the classifier has no key",
    );
    expect(host.querySelector("[data-conversation-queued]")?.textContent).toBe(
      "Queued: queued one",
    );
    // Not running, but a host-queued send waits (a program run holds the conversation): Stop clears it.
    expect(host.querySelector("[data-conversation-action='stop']")).not.toBeNull();

    // Send: Enter sends, the button is disabled while the input is empty and while sending, the
    // text clears on success.
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const send = host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!;
    expect(send.disabled).toBe(true);
    typeInto(input, "add a chart");
    expect(send.disabled).toBe(false);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
    expect(send.disabled).toBe(true);
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "send",
        message: "add a chart",
      }),
    );
    await settled(() => expect(chatComposerStore().get("chat-1").pending).toEqual([]));
    expect(inputValue(input)).toBe("");

    // A refusal stays visible as coded text.
    const ended = {
      code: "KST_PROGRAM_ENDED",
      fault: "user",
      message: "KST_PROGRAM_ENDED: ended",
      repair: { id: "generate-fresh-program", params: { reason: "restart" } },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: ended } },
    }));
    typeInto(input, "again");
    send.click();
    await settled(() =>
      expect(host.querySelector("[data-conversation-error='send']")?.textContent).toBe(
        "KST_PROGRAM_ENDED: ended",
      ),
    );
    expect(inputValue(input)).toBe("again");
  });

  test("composer={false} hides the composer; Stop shows while running and cancels", async () => {
    const feed = new FakeFeed("chat-1");
    const conversation = await opened(feed);
    const host = mount(() => <CompactChat conversation={conversation} composer={false} />);
    await settled(() =>
      expect(host.querySelector("[data-conversation-transcript]")).not.toBeNull(),
    );
    expect(host.querySelector("[data-conversation-composer]")).toBeNull();
    expect(host.querySelector("textarea")).toBeNull();
    server.stream().push(feed.event({ type: "agent_start" }));
    await settled(() =>
      expect(host.querySelector("[data-conversation-action='stop']")).not.toBeNull(),
    );
    host.querySelector<HTMLButtonElement>("[data-conversation-action='stop']")!.click();
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({ type: "cancel" }),
    );
    server.stream().push(feed.event({ type: "agent_settled" }));
    await settled(() => expect(host.querySelector("[data-conversation-action='stop']")).toBeNull());
  });

  test("text typed while a send is in flight stays in the composer", async () => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const fetch = server.fetch;
    channel.close();
    setChannel(
      createConversationsChannel({
        clientId: () => CLIENT,
        retry: { initialMs: 1, maxMs: 4 },
        fetch: async (input, init) => {
          if (
            input.startsWith("/__karst/conversations/") &&
            init.method === "POST" &&
            (init.body as string).includes('"send"')
          )
            await answered;
          return fetch(input, init);
        },
      }),
    );
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const conversation = await opened(new FakeFeed("chat-1"));
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() => expect(host.querySelector("[data-conversation-input]")).not.toBeNull());
    const input = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const type = (value: string): void => {
      typeInto(input, value);
    };
    type("first");
    host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() => expect(server.commands).toHaveLength(0));
    type("second");
    answer();
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({ type: "send", message: "first" }),
    );
    await settled(() =>
      expect(
        host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.disabled,
      ).toBe(false),
    );
    expect(inputValue(input)).toBe("second");
  });

  test("Stop shows while only host-queued sends wait", async () => {
    const feed = new FakeFeed("chat-1");
    const conversation = await opened(feed);
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector("[data-conversation-transcript]")).not.toBeNull(),
    );
    expect(host.querySelector("[data-conversation-action='stop']")).toBeNull();
    server
      .stream()
      .push(feed.action({ type: "host-queue-updated", messages: ["after the program run"] }));
    await settled(() =>
      expect(host.querySelector("[data-conversation-action='stop']")).not.toBeNull(),
    );
    expect(conversation.state.running).toBe(false);
    host.querySelector<HTMLButtonElement>("[data-conversation-action='stop']")!.click();
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({ type: "cancel" }),
    );
  });

  test("renders nothing without a conversation; without an installed implementation list refuses", async () => {
    const [chat, setChat] = createSignal<Conversation | undefined>(undefined);
    const host = mount(() => (
      <main>
        <CompactChat conversation={chat()} />
        <p id="after">after</p>
      </main>
    ));
    expect(host.innerHTML).toBe('<main><p id="after">after</p></main>');
    const conversation = await opened(new FakeFeed("chat-1"));
    setChat(conversation);
    await settled(() =>
      expect(host.querySelector("[data-conversation-transcript='chat-1']")).not.toBeNull(),
    );
    delete slot[IMPLEMENTATION];
    await expect(conversations.list()).rejects.toMatchObject({
      ok: false,
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
      reason: "open-conversation-on-client",
    });
  });

  test("the onSettled pattern opens after render and the component's cleanup releases the conversation", async () => {
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-1" } }));
    function App() {
      const [chat, setChat] = createSignal<Conversation>();
      onSettled(() => {
        void conversations.open({ name: "support" }).then(setChat);
      });
      return <Show when={chat()}>{(c) => <CompactChat conversation={c()} />}</Show>;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => <App />, host);
    await settled(() => expect(server.subscribed()).toEqual(["chat-1"]));
    server.stream().push(new FakeFeed("chat-1").snapshot());
    await settled(() =>
      expect(host.querySelector("[data-conversation-transcript='chat-1']")).not.toBeNull(),
    );
    dispose();
    await settled(() => expect(server.subscribed()).toEqual([]));
  });

  test("The classifier's open question: its conversation state, a form in the transcript answering by classifier_answer, a refused value's issues back in the form", async () => {
    const fields = {
      kind: "input",
      step: "fields",
      definition: {
        wrapped: false,
        nodes: [
          { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
          { kind: "text", parent: 0, name: "name", required: true, options: [], optionKinds: [] },
        ],
      },
      labels: [{ path: "name", label: "Collection name" }],
      optionLabels: [],
      values: { name: "tasks" },
    };
    const feed = new FakeFeed("chat-1");
    feed.event(
      classifierMessage(
        classifierDetails("classifier_1", {
          question: "Which collection?",
          state: {},
          form: fields,
        }),
      ),
    );
    const conversation = await opened(feed);
    expect(conversation.state.classifierQuestion).toEqual({
      turnId: "classifier_1",
      question: "Which collection?",
      kind: "input",
    });
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data: { accepted: false, issues: [{ path: ["name"], expected: "a name not taken" }] },
      },
    }));
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_1"] form')).not.toBeNull(),
    );
    host
      .querySelector('[data-classifier-form-turn="classifier_1"] form')!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "classifier_answer",
        turnId: "classifier_1",
        answer: { value: { name: "tasks" } },
      }),
    );
    await settled(() => expect(host.textContent).toContain("Expected a name not taken"));

    // An answer's record closes the question; a run's record stays closed while no run waits on it.
    server.stream().push(
      feed.event(
        classifierMessage({
          ...classifierDetails("classifier_2"),
          request: "Submitted the form",
          answer: { turnId: "classifier_1", answer: { value: { name: "todos" } } },
        }),
      ),
    );
    await settled(() => expect(conversation.state.classifierQuestion).toBeUndefined());
    expect(host.querySelector("[data-classifier-form-turn]")).toBeNull();
    server
      .stream()
      .push(
        feed.event(
          classifierMessage({ ...classifierDetails("classifier_3", PICK), runId: "run_1" }),
        ),
      );
    await settled(() =>
      expect(host.querySelector('[data-classifier-turn="classifier_3"]')).not.toBeNull(),
    );
    expect(conversation.state.classifierQuestion).toBeUndefined();
    expect(host.querySelector("[data-classifier-form-turn]")).toBeNull();
    // Open only while the host publishes that its run waits on it; another run's wait does not open it.
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: "run_2", turnId: "classifier_3" },
      }),
    );
    await Promise.resolve();
    flush();
    expect(conversation.state.classifierQuestion).toBeUndefined();
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: "run_1", turnId: "classifier_3" },
      }),
    );
    await settled(() =>
      expect(conversation.state.classifierQuestion).toEqual({
        turnId: "classifier_3",
        question: "Which status?",
        kind: "pick",
        runId: "run_1",
      }),
    );
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_3"]')).not.toBeNull(),
    );
    // No turn runs while the run waits, yet Stop shows: it cancels the run.
    expect(conversation.state.running).toBe(false);
    expect(host.querySelector("[data-conversation-action='stop']")).not.toBeNull();
    // The run was cancelled while asking: the form and Stop close.
    server.stream().push(feed.action({ type: "classifier-waiting", waiting: null }));
    await settled(() => expect(host.querySelector("[data-classifier-form-turn]")).toBeNull());
    expect(host.querySelector("[data-conversation-action='stop']")).toBeNull();
    expect(conversation.state.classifierQuestion).toBeUndefined();
    server.stream().push(feed.event(classifierMessage(classifierDetails("classifier_4", CONFIRM))));
    await settled(() =>
      expect(conversation.state.classifierQuestion).toEqual({
        turnId: "classifier_4",
        question: "Approve?",
        kind: "confirm",
      }),
    );
  });
});

describe("a run's classifier question across a reload", () => {
  test("the snapshot carries classifierWaiting: a reloaded page shows the waiting run's form, in the page host and then in a transcript", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event(classifierMessage({ ...classifierDetails("classifier_1", PICK), runId: "run_1" }));
    feed.action({
      type: "classifier-waiting",
      waiting: { runId: "run_1", turnId: "classifier_1" },
    });
    const conversation = await opened(feed);
    expect(conversation.state.classifierQuestion).toEqual({
      turnId: "classifier_1",
      question: "Which status?",
      kind: "pick",
      runId: "run_1",
    });
    await settled(() =>
      expect(
        document.querySelector('[data-classifier-question-dialog="classifier_1"]'),
      ).not.toBeNull(),
    );
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_1"]')).not.toBeNull(),
    );
    expect(document.querySelector("[data-classifier-question-dialog]")).toBeNull();
  });

  test("a run cancelled while asking: a reloaded page's snapshot leaves its record closed", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event(classifierMessage({ ...classifierDetails("classifier_1", PICK), runId: "run_1" }));
    feed.action({
      type: "classifier-waiting",
      waiting: { runId: "run_1", turnId: "classifier_1" },
    });
    feed.action({ type: "classifier-waiting", waiting: null });
    const conversation = await opened(feed);
    expect(conversation.state.classifierQuestion).toBeUndefined();
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(
        host
          .querySelector('[data-classifier-turn="classifier_1"] [data-classifier-question]')
          ?.hasAttribute("data-classifier-open"),
      ).toBe(false),
    );
    expect(document.querySelector("[data-classifier-form-turn]")).toBeNull();
    expect(document.querySelector("[data-classifier-question-dialog]")).toBeNull();
  });
});

/** A classifier record of `turnId`: pending with `pending`, else done. */
function classifierDetails(turnId: string, pending?: unknown): Record<string, unknown> {
  return {
    format: 3,
    startedAt: 0,
    turnId,
    mode: "chat",
    route: "classifier-only",
    request: `request ${turnId}`,
    outcome:
      pending === undefined
        ? { next: "done", summary: "Saved" }
        : { next: "pending", summary: "Asked" },
    ...(pending === undefined ? {} : { pending }),
    trace: {},
  };
}

function classifierMessage(details: Record<string, unknown>): Parameters<FakeFeed["event"]>[0] {
  return {
    type: "message_end",
    message: {
      role: "custom",
      customType: "karst-classifier",
      content: [{ type: "text", text: `Classifier request: ${String(details.request)}` }],
      display: true,
      details,
      timestamp: 1,
    },
  } as unknown as Parameters<FakeFeed["event"]>[0];
}

const PICK = {
  question: "Which status?",
  state: {},
  form: {
    kind: "pick",
    options: [
      { key: "active", label: "Active" },
      { key: "archived", label: "Archived" },
    ],
  },
};
const CONFIRM = {
  question: "Approve?",
  state: {},
  form: { kind: "confirm", summary: "Creates tasks", approve: "Approve", reject: "Reject" },
};

describe("Classifier questions on the page", () => {
  test("the page host's dialog returns a refused value's issues to its form and has no close control", async () => {
    const fields = {
      kind: "input",
      step: "fields",
      definition: {
        wrapped: false,
        nodes: [
          { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
          { kind: "text", parent: 0, name: "name", required: true, options: [], optionKinds: [] },
        ],
      },
      labels: [],
      optionLabels: [],
      values: { name: "tasks" },
    };
    const feed = new FakeFeed("chat-1");
    feed.event(
      classifierMessage(
        classifierDetails("classifier_1", {
          question: "Which collection?",
          state: {},
          form: fields,
        }),
      ),
    );
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data: { accepted: false, issues: [{ path: ["name"], expected: "a name not taken" }] },
      },
    }));
    await opened(feed);
    const dialog = () =>
      document.querySelector<HTMLElement>('[data-classifier-question-dialog="classifier_1"]');
    await settled(() => expect(dialog()?.getAttribute("role")).toBe("dialog"));
    dialog()!
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "classifier_answer",
        turnId: "classifier_1",
        answer: { value: { name: "tasks" } },
      }),
    );
    await settled(() => expect(dialog()?.textContent).toContain("Expected a name not taken"));
    expect(dialog()!.textContent).not.toContain("Close");
  });

  test("the transcript's composer sends the open input form's current values; application code's send carries none; stale values are dropped", async () => {
    const fields = (name: string) => ({
      question: "Which collection?",
      state: {},
      form: {
        kind: "input",
        step: "fields",
        definition: {
          wrapped: false,
          nodes: [
            { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
            { kind: "text", parent: 0, name: "name", required: true, options: [], optionKinds: [] },
          ],
        },
        labels: [{ path: "name", label: "Collection name" }],
        optionLabels: [],
        values: { name },
      },
    });
    const feed = new FakeFeed("chat-1");
    feed.event(classifierMessage(classifierDetails("classifier_1", fields("tasks"))));
    const conversation = await opened(feed);
    server.reply((request) => ({
      status: 200,
      body: { id: request.id, ok: true, command: request.command.type, data: { queued: false } },
    }));
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_1"] form')).not.toBeNull(),
    );
    const message = host.querySelector<HTMLElement>("[data-conversation-input]")!;
    const sendButton = host.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!;
    const sendMessage = async (text: string): Promise<unknown> => {
      const before = server.commands.length;
      typeInto(message, text);
      sendButton.click();
      await settled(() => expect(server.commands).toHaveLength(before + 1));
      await settled(() => expect(chatComposerStore().get("chat-1").pending).toEqual([]));
      return server.commands.at(-1)!.request.command;
    };
    const nameInput = () => {
      const label = [...host.querySelectorAll("label")].find(
        (item) => item.textContent?.trim() === "Collection name",
      )!;
      return document.getElementById(label.htmlFor) as HTMLInputElement;
    };
    expect(await sendMessage("add a due date")).toEqual({
      type: "send",
      message: "add a due date",
      classifierForm: { turnId: "classifier_1", values: { name: "tasks" } },
    });
    nameInput().value = "todos";
    nameInput().dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    expect(await sendMessage("and a priority")).toEqual({
      type: "send",
      message: "and a priority",
      classifierForm: { turnId: "classifier_1", values: { name: "todos" } },
    });
    await conversation.send("from code");
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "send",
        message: "from code",
      }),
    );

    // A newer question brings its own values; a pick form and a closed question attach nothing.
    server
      .stream()
      .push(feed.event(classifierMessage(classifierDetails("classifier_2", fields("notes")))));
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_2"] form')).not.toBeNull(),
    );
    expect(await sendMessage("one")).toEqual({
      type: "send",
      message: "one",
      classifierForm: { turnId: "classifier_2", values: { name: "notes" } },
    });
    server.stream().push(feed.event(classifierMessage(classifierDetails("classifier_3", PICK))));
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_3"]')).not.toBeNull(),
    );
    expect(await sendMessage("two")).toEqual({ type: "send", message: "two" });
    server.stream().push(feed.event(classifierMessage(classifierDetails("classifier_4"))));
    await settled(() => expect(host.querySelector("[data-classifier-form-turn]")).toBeNull());
    expect(await sendMessage("three")).toEqual({ type: "send", message: "three" });
  });

  test("without a transcript the page host shows the open classifier question as a modal; a transcript takes over; an application claim hides both", async () => {
    const feed = new FakeFeed("chat-1");
    feed.event(classifierMessage(classifierDetails("classifier_1", PICK)));
    await opened(feed);
    const dialog = () =>
      document.querySelector<HTMLElement>('[data-classifier-question-dialog="classifier_1"]');
    await settled(() => expect(dialog()?.getAttribute("role")).toBe("dialog"));
    expect(dialog()!.textContent).toContain("Which status?");
    dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="archived"]')!.click();
    dialog()!
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "classifier_answer",
        turnId: "classifier_1",
        answer: { option: "archived" },
      }),
    );
    await settled(() => expect(dialog()?.textContent).toContain("Answer sent."));

    // Another tab's answer arrives as a newer record: this copy closes.
    server
      .stream()
      .push(
        feed.event(
          classifierMessage({ ...classifierDetails("classifier_2", PICK), request: "Archived" }),
        ),
      );
    await settled(() => expect(dialog()).toBeNull());
    await settled(() =>
      expect(
        document.querySelector('[data-classifier-question-dialog="classifier_2"]'),
      ).not.toBeNull(),
    );

    const second = await conversations.open({ name: "support" });
    cleanup.push(() => second.close());
    const host = mount(() => <CompactChat conversation={second} />);
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_2"]')).not.toBeNull(),
    );
    expect(document.querySelectorAll("[data-classifier-question-dialog]")).toHaveLength(0);

    const claim = claimApplicationQuestions("chat-1");
    claim.cover("classifier_2");
    await settled(() => expect(host.querySelector("[data-classifier-form-turn]")).toBeNull());
    expect(
      host.querySelector('[data-classifier-turn="classifier_2"] [role=status]')?.textContent,
    ).toBe("Shown by the application on this page.");
    expect(document.querySelectorAll("[data-classifier-question-dialog]")).toHaveLength(0);
    claim.release();
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_2"]')).not.toBeNull(),
    );
  });
});

describe("questions in application chats", () => {
  test("chat placement renders inline; dialog placement opens one modal in the page; a named question waits in its mount", async () => {
    const mounted = formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("chat", "q1"));
    feed.action({
      type: "question-opened",
      question: { ...question("dialog", "q2"), toolCallId: "call-q1" },
    });
    feed.action({
      type: "question-opened",
      question: { ...question({ name: "details" }, "q3"), toolCallId: "call-q1" },
    });
    const conversation = await opened(feed);
    expect(conversation.state.questions.map((row) => [row.questionId, row.placement])).toEqual([
      ["q1", "chat"],
      ["q2", "dialog"],
      ["q3", { name: "details" }],
    ]);
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() => expect(document.querySelectorAll("[data-form]")).toHaveLength(2));
    expect(mounted.every((props) => props.id === "form1")).toBe(true);
    expect(
      host.querySelector(
        '[data-conversation-tool="await_program"] [data-question="q1"] [data-form]',
      ),
    ).not.toBeNull();
    const dialogs = document.querySelectorAll("[data-question-dialog]");
    expect(
      [...dialogs].map((dialog) => [
        dialog.getAttribute("data-question-dialog"),
        dialog.getAttribute("role"),
      ]),
    ).toEqual([["q2", "dialog"]]);
    expect(host.textContent).toContain("Waiting in the form dialog.");
    expect(host.textContent).toContain("Waiting in application mount “details”");
    server
      .stream()
      .push(feed.action({ type: "question-resolved", questionId: "q2", placement: "dialog" }));
    await settled(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  test("without a transcript the page host shows chat and dialog questions as modals; each question shows once", async () => {
    formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("chat", "q1"));
    feed.action({
      type: "question-opened",
      question: { ...question("dialog", "q2"), toolCallId: "call-q1" },
    });
    feed.action({
      type: "question-opened",
      question: { ...question({ name: "details" }, "q3"), toolCallId: "call-q1" },
    });
    const conversation = await opened(feed);
    // A second object for the same chat claims behind the first: still one modal per question.
    const again = await conversations.open({ name: "support" });
    cleanup.push(() => again.close());
    await settled(() =>
      expect(
        [...document.querySelectorAll("[data-question-dialog]")].map((dialog) => [
          dialog.getAttribute("data-question-dialog"),
          dialog.getAttribute("role"),
        ]),
      ).toEqual([
        ["q1", "dialog"],
        ["q2", "dialog"],
      ]),
    );
    expect(document.querySelectorAll("[data-form]")).toHaveLength(2);
    // The named question waits in its mount; the host does not show it.
    expect(document.querySelector('[data-question="q3"]')).toBeNull();

    // A transcript mounted later takes over: the inline form and its own modal replace the host's.
    const host = mount(() => <CompactChat conversation={again} />);
    await settled(() => expect(host.querySelectorAll("[data-form]")).toHaveLength(1));
    expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1);
    expect(document.querySelectorAll("[data-form]")).toHaveLength(2);

    // The first object closes: the second still follows the chat, so its transcript keeps the forms.
    conversation.close();
    flush();
    expect(host.querySelectorAll("[data-form]")).toHaveLength(1);
    expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1);

    // Resolving removes the modal.
    server
      .stream()
      .push(feed.action({ type: "question-resolved", questionId: "q2", placement: "dialog" }));
    await settled(() => expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0));
  });
});

describe("questions from generate runs", () => {
  test("without onAsk the page host shows the run's questions as modals until the run settles", async () => {
    formProvider();
    const feed = new FakeFeed("chat-of-dash");
    askFeed(feed, runQuestion("dialog", "q1"));
    await followed(feed);
    await settled(() => expect(dialogIds()).toEqual(["q1"]));
    expect(document.querySelector('[role="dialog"] [data-form]')).not.toBeNull();
    // Another program's or an older run's change does not end it.
    changed({
      kind: "program-generation-changed",
      programId: "other",
      runId: RUN,
      status: "settled",
    });
    settle("mgr1_older", "failed");
    changed({ kind: "program-changed", programId: "dash" });
    flush();
    expect(server.subscribed()).toEqual(["chat-of-dash"]);
    settle();
    await settled(() => expect(server.subscribed()).toEqual([]));
    expect(document.querySelector("[data-conversation-questions]")).toBeNull();
  });

  test("a settlement before the follow began, one missed while the events stream reconnected, or a newer run ends the follow", async () => {
    const feed = new FakeFeed("chat-of-dash");
    // Settled before the watch: the status read at the start ends it.
    runs.set("dash", { runId: RUN, status: "failed" });
    implementation().followRun({ programId: "dash", runId: RUN });
    await settled(() => expect(runReads).toEqual(["dash"]));
    await settled(() => expect(server.subscribed()).toEqual([]));
    // A program with no run that can run (no record, or ended) ends it too.
    runs.set("dash", null);
    implementation().followRun({ programId: "dash", runId: RUN });
    await settled(() => expect(runReads).toEqual(["dash", "dash"]));
    await settled(() => expect(server.subscribed()).toEqual([]));

    // Missed while reconnecting: the next feed-open reads again.
    await followed(feed);
    runs.set("dash", { runId: RUN, status: "cancelled" });
    flush();
    expect(server.subscribed()).toEqual(["chat-of-dash"]);
    changed({ kind: "feed-open" });
    await settled(() => expect(server.subscribed()).toEqual([]));

    // A newer run of the program started: this one ended. A failed read changes nothing.
    await followed(feed);
    runs.delete("dash");
    changed({ kind: "feed-open" });
    await Promise.resolve();
    flush();
    expect(server.subscribed()).toEqual(["chat-of-dash"]);
    settle("mgr1_next", "running");
    await settled(() => expect(server.subscribed()).toEqual([]));

    // release ends it early.
    const release = await followed(feed);
    release();
    release();
    await settled(() => expect(server.subscribed()).toEqual([]));
    expect(() => implementation().followRun({ programId: "dash" } as never)).toThrow(TypeError);
  });

  test("a failed conversation lookup is asked again on the next change event naming the program and after a status read", async () => {
    const feed = new FakeFeed("chat-of-dash");
    askFeed(feed, runQuestion("dialog", "q1"));
    let failures = 2;
    server.replyCreate((_id, request) =>
      failures-- > 0
        ? { status: 502, body: "gateway down" }
        : {
            status: 200,
            body: {
              ok: true,
              conversationId: `chat-of-${request.kind === "program" ? request.programId : "?"}`,
            },
          },
    );
    // Each status read of the run answers "running" when the test lets it.
    let answerRead: (() => void) | undefined;
    slot[IMPLEMENTATION] = createApplicationConversations({
      channel: () => channel,
      questions: () => questions,
      runStatus: () => async () => {
        await new Promise<void>((resolve) => {
          answerRead = resolve;
        });
        return { runId: RUN, status: "running" };
      },
    });
    const asks: RunQuestion[] = [];
    cleanup.push(
      implementation().followRun({ programId: "dash", runId: RUN, onAsk: (ask) => asks.push(ask) }),
    );
    const lookups = async (count: number): Promise<void> => {
      await settled(() => expect(server.creates).toHaveLength(count));
      // The refusal reaches the follow.
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(server.creates).toHaveLength(count);
      expect(server.subscribed()).toEqual([]);
    };
    await lookups(1);
    // Another program's change asks nothing; this program's asks again (and fails once more).
    changed({ kind: "program-changed", programId: "other" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(server.creates).toHaveLength(1);
    changed({ kind: "program-changed", programId: "dash" });
    await lookups(2);
    // The status read that started with the follow says the run still runs: asked again, followed.
    answerRead!();
    await settled(() => expect(server.subscribed()).toEqual(["chat-of-dash"]));
    expect(server.creates).toHaveLength(3);
    server.stream().push(feed.snapshot());
    await settled(() => expect(asks.map((ask) => ask.questionId)).toEqual(["q1"]));
  });

  test("onAsk never gets a run's choices question: the page host shows its form in a modal and submits its answers", async () => {
    const feed = new FakeFeed("chat-of-dash");
    askFeed(feed, runQuestion("dialog", "q1"));
    feed.action({
      type: "question-opened",
      question: {
        kind: "choices",
        questionId: "q2",
        toolCallId: "call-q2",
        sessionId: "chat-of-dash",
        questions: [{ question: "Which direction?" }],
        placement: "chat",
        runId: RUN,
      },
    });
    const asks: RunQuestion[] = [];
    await followed(feed, (ask) => asks.push(ask));
    await settled(() => expect(asks.map((ask) => ask.questionId)).toEqual(["q1"]));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(asks.map((ask) => ask.questionId)).toEqual(["q1"]);
    // The application places q1; the page host shows only q2, with its form.
    await settled(() =>
      expect(
        [...document.querySelectorAll("[data-question-dialog]")].map((dialog) =>
          dialog.getAttribute("data-question-dialog"),
        ),
      ).toEqual(["q2"]),
    );
    const dialog = document.querySelector<HTMLElement>('[data-question-dialog="q2"]')!;
    const custom = dialog.querySelector<HTMLInputElement>("[data-choices-custom]")!;
    custom.value = "Warm";
    custom.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    [...dialog.querySelectorAll<HTMLButtonElement>("footer button")]
      .find((button) => button.textContent?.trim() === "Done")!
      .click();
    await settled(() =>
      expect(questions.submit).toHaveBeenCalledWith("q2", expect.any(String), [
        { question: "Which direction?", selected: [], custom: "Warm" },
      ]),
    );
    await settled(() => expect(dialog.querySelector("form")).toBeNull());
    expect(questions.skip).not.toHaveBeenCalled();
    server
      .stream()
      .push(feed.action({ type: "question-resolved", questionId: "q2", placement: "chat" }));
    await settled(() => expect(document.querySelector("[data-question-dialog]")).toBeNull());
  });

  test("questionMount mounts an issued question with its decoded props; it closes on answer here or elsewhere; a foreign object is a TypeError", async () => {
    const feed = new FakeFeed("chat-of-dash");
    askFeed(feed, runQuestion("dialog", "q1"));
    feed.action({ type: "question-opened", question: runQuestion("chat", "q2") });
    const asks: RunQuestion[] = [];
    await followed(feed, (ask) => asks.push(ask));
    await settled(() => expect(asks).toHaveLength(2));
    const mounted = implementation().questionMount(asks[0]!);
    if (mounted.kind !== "program") throw new Error("a program question mounts its form program");
    expect(mounted.programId).toBe("form1");
    expect(mounted.props.amount).toBe(1);
    expect(mounted.closed()).toBe(false);
    expect(
      await (mounted.props.submit as (value: unknown) => Promise<unknown>)({ amount: 2 }),
    ).toEqual({ ok: true });
    expect(questions.submit).toHaveBeenCalledWith("q1", expect.any(String), { amount: 2 });
    expect(mounted.closed()).toBe(true);
    // Another tab answered q2.
    const other = implementation().questionMount(asks[1]!);
    if (other.kind !== "program") throw new Error("a program question mounts its form program");
    server
      .stream()
      .push(feed.action({ type: "question-resolved", questionId: "q2", placement: "chat" }));
    await settled(() => expect(other.closed()).toBe(true));
    // A stopped form reports form-failed once.
    other.status({
      phase: "stopped",
      error: [
        {
          code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
          fault: "user",
          message: "crashed",
          repair: { id: "resubmit-program" },
        },
      ],
    });
    await settled(() => expect(questions.fail).toHaveBeenCalledTimes(1));
    expect(() => implementation().questionMount({ ...asks[0]! })).toThrow(TypeError);
    expect(() => implementation().questionMount(null as never)).toThrow(TypeError);
  });

  test("onAsk gets the run's classifier question while classifierWaiting names it; its claim hides the copies; questionMount renders and answers it", async () => {
    const feed = new FakeFeed("chat-of-dash");
    feed.event(classifierMessage({ ...classifierDetails("classifier_1", PICK), runId: RUN }));
    const asks: RunQuestion[] = [];
    await followed(feed, (ask) => asks.push(ask));
    // Asked but not waited on (the run has not started waiting, or it ended): nothing delivered.
    expect(asks).toEqual([]);
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: "mgr1_other", turnId: "classifier_1" },
      }),
    );
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: RUN, turnId: "classifier_1" },
      }),
    );
    await settled(() => expect(asks).toHaveLength(1));
    expect({ ...asks[0]! }).toEqual({
      kind: "classifier",
      questionId: "classifier_1",
      runId: RUN,
      placement: "chat",
      closed: asks[0]!.closed,
    });
    expect(Object.isFrozen(asks[0])).toBe(true);
    expect(asks[0]!.closed()).toBe(false);

    // The application placed it: a transcript defers to it and the page host opens no modal.
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-of-dash" } }));
    const conversation = await conversations.open({ name: "dash" });
    cleanup.push(() => conversation.close());
    const host = mount(() => <CompactChat conversation={conversation} />);
    await settled(() =>
      expect(
        host.querySelector('[data-classifier-turn="classifier_1"] [role=status]')?.textContent,
      ).toBe("Shown by the application on this page."),
    );
    expect(document.querySelector("[data-classifier-form-turn]")).toBeNull();
    expect(document.querySelector("[data-classifier-question-dialog]")).toBeNull();

    // The mount renders the question and its form, which answers with classifier_answer.
    const mounted = implementation().questionMount(asks[0]!);
    if (mounted.kind !== "classifier")
      throw new Error("a classifier question mounts the classifier's form");
    expect(mounted.closed()).toBe(false);
    const placed = mount(() => mounted.render());
    expect(
      placed.querySelector('[data-classifier-run-question="classifier_1"]')?.textContent,
    ).toContain("Which status?");
    placed.querySelector<HTMLInputElement>('input[type="radio"][value="archived"]')!.click();
    placed
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await settled(() =>
      expect(server.commands.at(-1)).toMatchObject({
        conversationId: "chat-of-dash",
        request: {
          command: {
            type: "classifier_answer",
            turnId: "classifier_1",
            answer: { option: "archived" },
          },
        },
      }),
    );
    // The run took the answer: the host stops publishing the wait and the question closes.
    server.stream().push(feed.action({ type: "classifier-waiting", waiting: null }));
    await settled(() => expect(asks[0]!.closed()).toBe(true));
    expect(mounted.closed()).toBe(true);

    // The run's next question is delivered once, also after a reconnect; settlement closes it.
    server.stream().push(
      feed.event(
        classifierMessage({
          ...classifierDetails("classifier_2", CONFIRM),
          runId: RUN,
          request: "Archived",
        }),
      ),
    );
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: RUN, turnId: "classifier_2" },
      }),
    );
    await settled(() =>
      expect(asks.map((ask) => ask.questionId)).toEqual(["classifier_1", "classifier_2"]),
    );
    const streams = server.streams.length;
    server.stream().end();
    await settled(() => expect(server.streams.length).toBeGreaterThan(streams));
    server.stream().push(feed.snapshot());
    await Promise.resolve();
    flush();
    expect(asks).toHaveLength(2);
    settle();
    await settled(() => expect(asks[1]!.closed()).toBe(true));
    // The claim ended with the follow: the transcript shows the still-waiting record's form.
    await settled(() =>
      expect(host.querySelector('[data-classifier-form-turn="classifier_2"]')).not.toBeNull(),
    );
  });

  test("a classifier question whose wait is published before its record arrives is delivered once the record arrives", async () => {
    const feed = new FakeFeed("chat-of-dash");
    // An older chat record that still asks is not the run's question.
    feed.event(classifierMessage(classifierDetails("classifier_0", PICK)));
    const asks: RunQuestion[] = [];
    await followed(feed, (ask) => asks.push(ask));
    server.stream().push(
      feed.action({
        type: "classifier-waiting",
        waiting: { runId: RUN, turnId: "classifier_1" },
      }),
    );
    await Promise.resolve();
    flush();
    expect(asks).toEqual([]);
    server
      .stream()
      .push(
        feed.event(classifierMessage({ ...classifierDetails("classifier_1", PICK), runId: RUN })),
      );
    await settled(() =>
      expect(asks.map((ask) => ({ kind: ask.kind, questionId: ask.questionId }))).toEqual([
        { kind: "classifier", questionId: "classifier_1" },
      ]),
    );
    expect(asks[0]!.closed()).toBe(false);
  });

  test("the questionMount classifier form keeps a refused value's issues in the form; a stale refusal shows, and the mount closes once the wait clears", async () => {
    const fields = {
      question: "Which collection?",
      state: {},
      form: {
        kind: "input",
        step: "fields",
        definition: {
          wrapped: false,
          nodes: [
            { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
            { kind: "text", parent: 0, name: "name", required: true, options: [], optionKinds: [] },
          ],
        },
        labels: [{ path: "name", label: "Collection name" }],
        optionLabels: [],
        values: { name: "tasks" },
      },
    };
    const feed = new FakeFeed("chat-of-dash");
    feed.event(classifierMessage({ ...classifierDetails("classifier_1", fields), runId: RUN }));
    feed.action({ type: "classifier-waiting", waiting: { runId: RUN, turnId: "classifier_1" } });
    const asks: RunQuestion[] = [];
    await followed(feed, (ask) => asks.push(ask));
    await settled(() => expect(asks).toHaveLength(1));
    const mounted = implementation().questionMount(asks[0]!);
    if (mounted.kind !== "classifier")
      throw new Error("a classifier question mounts the classifier's form");
    const placed = mount(() => <Show when={!mounted.closed()}>{mounted.render()}</Show>);
    const submit = (): void => {
      placed
        .querySelector("form")!
        .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    };

    // The host's check refused the value: no turn started, the issues show in the still-open form.
    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        data: { accepted: false, issues: [{ path: ["name"], expected: "a name not taken" }] },
      },
    }));
    submit();
    await settled(() => expect(placed.textContent).toContain("Expected a name not taken"));
    expect(placed.querySelector('[data-classifier-form-turn="classifier_1"] form')).not.toBeNull();
    expect(mounted.closed()).toBe(false);

    // The run ended meanwhile: the refusal shows, and the cleared wait closes the mount.
    const ended = {
      code: "KST_CLASSIFIER_ANSWER_REFUSED",
      fault: "user",
      message:
        "KST_CLASSIFIER_ANSWER_REFUSED: the generation run that asked this question no longer waits on it",
      repair: {
        id: "refresh-classifier-answer",
        params: { reason: "run-ended", turnId: "classifier_1" },
      },
    };
    server.reply((request) => ({
      status: 409,
      body: { id: request.id, ok: false, failure: { kind: "diagnostic", diagnostic: ended } },
    }));
    submit();
    await settled(() =>
      expect(
        placed.querySelector('[data-classifier-form-turn="classifier_1"] [role=alert]')
          ?.textContent,
      ).toContain("KST_CLASSIFIER_ANSWER_REFUSED"),
    );
    expect(mounted.closed()).toBe(false);
    server.stream().push(feed.action({ type: "classifier-waiting", waiting: null }));
    await settled(() => expect(mounted.closed()).toBe(true));
    expect(placed.querySelector("[data-classifier-run-question]")).toBeNull();
  });

  test("Stop shows while the program's run asks and sends cancel", async () => {
    const feed = new FakeFeed("chat-of-dash");
    feed.action({ type: "attachment", attachment: "browser" });
    askFeed(feed, runQuestion("dialog", "q1"));
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-of-dash" } }));
    const conversation = await opened(feed, "dash");
    // The run's Pi turn is running while its question waits: the conversation is running.
    expect(conversation.state.running).toBe(true);
    expect(conversation.state.questions).toEqual([
      {
        kind: "program",
        questionId: "q1",
        toolCallId: "call-q1",
        programId: "form1",
        placement: "dialog",
        runId: RUN,
      },
    ]);
    const host = mount(() => <CompactChat conversation={conversation} composer={false} />);
    await settled(() =>
      expect(host.querySelector("[data-conversation-action='stop']")).not.toBeNull(),
    );
    host.querySelector<HTMLButtonElement>("[data-conversation-action='stop']")!.click();
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({ type: "cancel" }),
    );
  });
});

describe("the implementation object", () => {
  test("delegation reads the installed implementation at call time", async () => {
    delete slot[IMPLEMENTATION];
    await expect(conversations.open({ name: "support" })).rejects.toMatchObject({
      code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
    });
    const implementation = createApplicationConversations({
      channel: () => channel,
      questions: () => questions,
      runStatus: () => async () => undefined,
    });
    slot[IMPLEMENTATION] = implementation;
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-9" } }));
    const conversation = await conversations.open({ name: "support" });
    cleanup.push(() => conversation.close());
    expect(conversation.id).toBe("chat-9");
    expect(server.createRequests.at(-1)).toMatchObject({ kind: "app", name: "support" });
  });
});

describe("transcript readiness", () => {
  test("each transcript waits for the hydration in progress at its creation, with no Helm root", async () => {
    const saved = {
      hydrating: sharedConfig.hydrating,
      isClaiming: sharedConfig.isClaiming,
      onHydrationEnd: sharedConfig.onHydrationEnd,
    };
    const ends: (() => void)[] = [];
    const end = async (): Promise<void> => {
      for (const callback of ends.splice(0)) callback();
      await Promise.resolve();
      flush();
    };
    try {
      expect(transcriptReadiness()()).toBe(true);
      sharedConfig.hydrating = true;
      sharedConfig.isClaiming = () => true;
      sharedConfig.onHydrationEnd = (callback) => {
        ends.push(callback);
      };
      // Created while the document hydrates: ready once Solid's hydration ended.
      const inDocument = transcriptReadiness();
      expect(inDocument()).toBe(false);
      expect(ends).toHaveLength(1);
      await end();
      expect(inDocument()).toBe(true);
      // Created during a later claim (a Solid Frame): waits for that claim, not for the document's.
      const inFrame = transcriptReadiness();
      expect(inFrame()).toBe(false);
      await end();
      expect(inFrame()).toBe(true);
    } finally {
      Object.assign(sharedConfig, saved);
    }
  });
});
