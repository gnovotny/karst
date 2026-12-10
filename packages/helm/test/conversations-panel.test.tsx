// @vitest-environment jsdom
// The Helm panel beside application conversations on one page: question claims between the panel
// and application transcripts, one stream for both. The application-only cases, and the
// `karst/chat` entry that installs the implementation, are `@karst/chat`'s.
import { flush } from "solid-js";
import { describe, expect, test } from "vitest";

import { conversations } from "@karst/client-runtime/conversations";
import { CompactChat } from "@karst/chat/chat";
import type { RunQuestion } from "@karst/client-runtime/programs/provider";
import { FakeFeed, userMessage } from "../../chat/test/helpers/fake-helm-server";
import {
  RUN,
  askFeed,
  channel,
  cleanup,
  dialogIds,
  followed,
  formProvider,
  mount,
  opened,
  question,
  questions,
  runQuestion,
  server,
  settle,
  settled,
  useApplicationConversations,
} from "../../chat/test/helpers/application-conversations";
import { HelmPanel, createConversationSelection } from "../src/panel";

useApplicationConversations();

describe("questions in application chats with the panel", () => {
  test("with the panel and two transcripts on one conversation, the first transcript alone shows the forms", async () => {
    formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("chat", "q1"));
    feed.action({
      type: "question-opened",
      question: { ...question("dialog", "q2"), toolCallId: "call-q1" },
    });
    const conversation = await opened(feed);
    const first = mount(() => <CompactChat conversation={conversation} />);
    const second = mount(() => <CompactChat conversation={conversation} composer={false} />);
    const panel = mount(() => (
      <HelmPanel
        channel={channel}
        selection={createConversationSelection("chat-1")}
        questions={questions}
        applicationAccess
      />
    ));
    await settled(() =>
      expect(panel.querySelector('[data-helm-tool="await_program"]')).not.toBeNull(),
    );
    await settled(() => expect(document.querySelectorAll("[data-form]")).toHaveLength(2));
    // The first transcript holds the inline form and the modal, which portals to the body.
    expect(first.querySelectorAll("[data-form]")).toHaveLength(1);
    expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1);
    expect(second.querySelectorAll("[data-form]")).toHaveLength(0);
    expect(second.textContent).toContain("Shown in another chat view on this page.");
    expect(panel.querySelectorAll("[data-form]")).toHaveLength(0);
    expect(panel.textContent).toContain("Shown in the application's chat on this page.");
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    // The first transcript leaves: the next one shows the forms. With none left, the open
    // conversation's page host shows both as modals; once it closes, the panel does.
    cleanup.splice(1, 1)[0]!();
    await settled(() => expect(second.querySelectorAll("[data-form]")).toHaveLength(1));
    expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1);
    cleanup.splice(1, 1)[0]!();
    await settled(() =>
      expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(2),
    );
    expect(panel.querySelectorAll("[data-form]")).toHaveLength(0);
    expect(panel.textContent).toContain("Shown in the application's chat on this page.");
    conversation.close();
    await settled(() => expect(panel.querySelectorAll("[data-form]")).toHaveLength(1));
    expect(document.querySelector("[data-conversation-questions]")).toBeNull();
    expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1);
    expect(questions.cancel).not.toHaveBeenCalled();
  });

  test("closing a conversation while its transcript is mounted releases its claim and says it is closed", async () => {
    formProvider();
    const feed = new FakeFeed("chat-1");
    askFeed(feed, question("chat", "q1"));
    const conversation = await opened(feed);
    const host = mount(() => <CompactChat conversation={conversation} />);
    const panel = mount(() => (
      <HelmPanel
        channel={channel}
        selection={createConversationSelection("chat-1")}
        questions={questions}
        applicationAccess
      />
    ));
    await settled(() => expect(host.querySelectorAll("[data-form]")).toHaveLength(1));
    expect(panel.querySelectorAll("[data-form]")).toHaveLength(0);
    conversation.close();
    await settled(() => expect(panel.querySelectorAll("[data-form]")).toHaveLength(1));
    expect(host.querySelectorAll("[data-form]")).toHaveLength(0);
    expect(host.querySelector("[data-conversation-closed]")?.textContent).toBe(
      "This chat view is closed.",
    );
    expect(host.textContent).toContain("This chat view is closed.");
    expect(host.querySelector("[data-conversation-composer]")).toBeNull();
    expect(document.querySelector("[data-conversation-questions]")).toBeNull();
    // A transcript created for the closed object claims nothing either.
    const late = mount(() => <CompactChat conversation={conversation} />);
    await settled(() => expect(late.querySelector("[data-conversation-closed]")).not.toBeNull());
    expect(panel.querySelectorAll("[data-form]")).toHaveLength(1);
  });
});

describe("questions from generate runs with the panel", () => {
  test("onAsk gets each chat and dialog question of its run once, also after a reconnect, never a named one; its claim hides only those copies", async () => {
    formProvider();
    const feed = new FakeFeed("chat-of-dash");
    askFeed(feed, runQuestion("chat", "q1"));
    feed.action({ type: "question-opened", question: runQuestion("dialog", "q2") });
    feed.action({ type: "question-opened", question: runQuestion({ name: "details" }, "q3") });
    // A question of another run (or a chat turn) on the same conversation is not this claim's.
    feed.action({ type: "question-opened", question: runQuestion("dialog", "q4", "mgr1_other") });
    const asks: RunQuestion[] = [];
    await followed(feed, (ask) => asks.push(ask));
    expect(asks.map((ask) => ({ ...ask }))).toEqual([
      {
        kind: "program",
        questionId: "q1",
        runId: RUN,
        programId: "form1",
        placement: "chat",
        closed: asks[0]!.closed,
      },
      {
        kind: "program",
        questionId: "q2",
        runId: RUN,
        programId: "form1",
        placement: "dialog",
        closed: asks[1]!.closed,
      },
    ]);
    expect(Object.isFrozen(asks[0])).toBe(true);
    expect(asks.map((ask) => ask.closed())).toEqual([false, false]);
    // The follow's page host shows only the other run's question.
    await settled(() => expect(dialogIds()).toEqual(["q4"]));

    // A transcript of the same conversation defers the run's questions to the application.
    server.replyCreate(() => ({ status: 200, body: { ok: true, conversationId: "chat-of-dash" } }));
    const conversation = await conversations.open({ name: "dash" });
    cleanup.push(() => conversation.close());
    const host = mount(() => <CompactChat conversation={conversation} />);
    const panel = mount(() => (
      <HelmPanel
        channel={channel}
        selection={createConversationSelection("chat-of-dash")}
        questions={questions}
        applicationAccess
      />
    ));
    await settled(() =>
      expect(host.querySelector('[data-question-card="q1"]')?.textContent).toBe(
        "Shown by the application on this page.",
      ),
    );
    await settled(() => expect(dialogIds()).toEqual(["q4"]));
    expect(document.querySelectorAll('[role="dialog"] [data-form]')).toHaveLength(1);
    expect(document.querySelectorAll("[data-form]")).toHaveLength(1);
    await settled(() =>
      expect(panel.textContent).toContain("Shown in the application's chat on this page."),
    );
    expect(panel.querySelectorAll("[data-form]")).toHaveLength(0);

    // A reconnected stream's snapshot delivers nothing again; a new question of the run is delivered.
    server.stream().end();
    await settled(() => expect(server.streams.length).toBeGreaterThan(1));
    server.stream().push(feed.snapshot());
    server
      .stream()
      .push(feed.action({ type: "question-opened", question: runQuestion("chat", "q5") }));
    await settled(() => expect(asks.map((ask) => ask.questionId)).toEqual(["q1", "q2", "q5"]));
    await Promise.resolve();
    flush();
    expect(asks).toHaveLength(3);

    // Answered elsewhere: closed() turns true for that question only.
    server
      .stream()
      .push(feed.action({ type: "question-resolved", questionId: "q1", placement: "chat" }));
    await settled(() => expect(asks.map((ask) => ask.closed())).toEqual([true, false, false]));

    // Settlement ends the follow and its claim: every issued question closes, the transcript shows
    // what is still open, and a later chat-turn question shows in it as usual.
    settle();
    await settled(() => expect(asks.map((ask) => ask.closed())).toEqual([true, true, true]));
    await settled(() =>
      expect(host.querySelector('[data-question="q5"] [data-form]')).not.toBeNull(),
    );
    expect(dialogIds().sort()).toEqual(["q2", "q4"]);
    server
      .stream()
      .push(
        feed.action({ type: "question-opened", question: runQuestion("chat", "q6", undefined) }),
      );
    await settled(() =>
      expect(host.querySelector('[data-question="q6"] [data-form]')).not.toBeNull(),
    );
    expect(asks).toHaveLength(3);
  });
});

describe("the panel on an application chat", () => {
  test("a message sent from the panel appears in the app transcript, and the reverse, over one stream", async () => {
    const feed = new FakeFeed("chat-1");
    feed.action({ type: "attachment", attachment: "browser" });
    feed.action({ type: "route-updated", requested: "agent", effective: "agent" });
    const conversation = await opened(feed);
    const transcript = mount(() => <CompactChat conversation={conversation} />);
    const panel = mount(() => (
      <HelmPanel channel={channel} selection={createConversationSelection("chat-1")} />
    ));
    await settled(() =>
      expect(transcript.querySelector("[data-conversation-transcript='chat-1']")).not.toBeNull(),
    );

    const panelInput = panel.querySelector<HTMLElement>("[data-conversation-input]")!;
    panelInput.textContent = "from the panel";
    panelInput.dispatchEvent(
      new InputEvent("input", { bubbles: true, data: "from the panel", inputType: "insertText" }),
    );
    flush();
    panelInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "prompt",
        message: "from the panel",
        noApp: true,
      }),
    );
    server.stream().push(feed.event(userMessage("from the panel")));
    await settled(() => expect(transcript.textContent).toContain("from the panel"));

    server.reply((request) => ({
      status: 200,
      body: {
        id: request.id,
        ok: true,
        command: request.command.type,
        ...(request.command.type === "send" ? { data: { queued: false } } : {}),
      },
    }));
    const appInput = transcript.querySelector<HTMLElement>("[data-conversation-input]")!;
    appInput.textContent = "from the app";
    appInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    transcript.querySelector<HTMLButtonElement>("[data-conversation-action='send']")!.click();
    await settled(() =>
      expect(server.commands.at(-1)?.request.command).toEqual({
        type: "send",
        message: "from the app",
      }),
    );
    server.stream().push(feed.event(userMessage("from the app", 2)));
    await settled(() =>
      expect(panel.querySelector("[data-helm-log]")?.textContent).toContain("from the app"),
    );
    expect(server.streams).toHaveLength(1);
    expect(new Set(server.commands.map((command) => command.conversationId))).toEqual(
      new Set(["chat-1"]),
    );
  });
});
