// @vitest-environment jsdom
import { render } from "@solidjs/web";
import { createSignal, flush, onCleanup } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { encodeOperationResult } from "../../server-operation/src/index";
import { createConversationsChannel } from "@karst/chat/binding";
import type { QuestionChannel } from "@karst/chat/program-question";
import { claimApplicationQuestions, claimQuestionForms } from "@karst/chat/questions";
import type { HelmProgramQuestion } from "@karst/chat/protocol";
import { HelmPanel, createConversationSelection } from "../src/panel";
import type { ProgramProps } from "@karst/client-runtime/programs/provider";
import {
  FakeFeed,
  fakeHelmServer,
  userMessage,
  assistantStart,
  USAGE,
} from "../../chat/test/helpers/fake-helm-server";

const PROVIDER = Symbol.for("karst.programs.provider.v7");
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  delete (globalThis as Record<PropertyKey, unknown>)[PROVIDER];
  document.body.replaceChildren();
  sessionStorage.clear();
  vi.restoreAllMocks();
});
const encoded = (value: unknown): string => {
  const result = encodeOperationResult(value);
  if (!result.ok) throw new Error(result.failure.reason);
  return result.encoded;
};
function question(placement: HelmProgramQuestion["placement"] = "chat"): HelmProgramQuestion {
  return {
    kind: "program",
    questionId: "q1",
    toolCallId: "call1",
    sessionId: "session1",
    programId: "form1",
    placement,
    propsEncoded: encoded({ start: new Date("2026-10-08T14:30:00Z") }),
  };
}
async function settled(assert: () => void) {
  await vi.waitFor(() => {
    flush();
    assert();
  });
}

async function fixture(q = question()) {
  const mounted: ProgramProps[] = [];
  let disposed = 0;
  (globalThis as Record<PropertyKey, unknown>)[PROVIDER] = {
    revision: 7,
    Program(props: ProgramProps) {
      mounted.push(props);
      onCleanup(() => {
        disposed += 1;
      });
      const [count, setCount] = createSignal(0);
      return (
        <button data-form="" onClick={() => setCount(count() + 1)}>
          {count()}
        </button>
      );
    },
  };
  const feed = new FakeFeed(q.sessionId);
  feed.action({ type: "attachment", attachment: "browser" });
  feed.action({
    type: "hydrate-state",
    state: { sessionId: q.sessionId, isStreaming: true, isCompacting: false, thinkingLevel: "off" },
  });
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
        id: q.toolCallId,
        name: "await_program",
        arguments: { programId: q.programId, result: "number" },
      },
    },
  });
  feed.event({ type: "tool_execution_start", toolName: "await_program", toolCallId: q.toolCallId });
  feed.action({ type: "question-opened", question: q });
  const submit = vi.fn<QuestionChannel["submit"]>(async () => ({
    ok: false,
    issues: [{ path: ["amount"], expected: "number" }],
  }));
  const cancel = vi.fn<QuestionChannel["cancel"]>(async () => undefined);
  const fail = vi.fn<QuestionChannel["fail"]>(async () => undefined);
  const skip = vi.fn<QuestionChannel["skip"]>(async () => undefined);
  const questions = { submit, cancel, fail, skip };
  async function tab() {
    const server = fakeHelmServer();
    const channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
    });
    const selection = createConversationSelection(feed.conversationId);
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(
      () => (
        <HelmPanel
          channel={channel}
          selection={selection}
          questions={questions}
          applicationAccess
        />
      ),
      host,
    );
    const view = channel.subscribe(feed.conversationId);
    cleanup.push(
      dispose,
      () => view.release(),
      () => channel.close(),
    );
    await settled(() => expect(server.streams).toHaveLength(1));
    server.stream().push(feed.snapshot());
    await settled(() => expect(view.state()?.openQuestions).toHaveLength(1));
    return { server, channel, host, dispose };
  }
  const first = await tab();
  return { ...first, tab, feed, mounted, submit, cancel, fail, disposed: () => disposed };
}

test("chat mounts survive appended messages; codec props, invalid submit and running-turn composer stay intact", async () => {
  const f = await fixture();
  await settled(() => expect(f.mounted).toHaveLength(1));
  const form = f.host.querySelector<HTMLButtonElement>("[data-form]")!;
  form.click();
  flush();
  expect(form.textContent).toBe("1");
  expect(f.mounted[0]!.props!.start).toEqual(new Date("2026-10-08T14:30:00Z"));
  f.server.stream().push(f.feed.event(userMessage("another message")));
  await settled(() => expect(f.host.textContent).toContain("another message"));
  expect(f.host.querySelector("[data-form]")).toBe(form);
  expect(f.mounted).toHaveLength(1);
  const input = f.host.querySelector<HTMLElement>("[data-conversation-input]")!;
  expect(input.getAttribute("contenteditable")).toBe("true");
  const submit = f.mounted[0]!.props!.submit as (value: unknown) => Promise<unknown>;
  expect(await submit({ amount: "bad" })).toEqual({
    ok: false,
    issues: [{ path: ["amount"], expected: "number" }],
  });
  flush();
  expect(form.isConnected).toBe(true);
  f.submit.mockResolvedValue({ ok: true });
  expect(await submit({ amount: 42 })).toEqual({ ok: true });
  await settled(() => expect(form.isConnected).toBe(false));
});

test.each(["workspace", "dialog"] as const)(
  "%s placement recovers from snapshots in another tab and closes in all copies",
  async (placement) => {
    const q = question(placement);
    const f = await fixture(q);
    await settled(() => expect(f.mounted).toHaveLength(1));
    const other = await f.tab();
    await settled(() => expect(f.mounted).toHaveLength(2));
    if (placement === "dialog") {
      expect(document.querySelector("[data-question-dialog]")?.getAttribute("role")).toBe("dialog");
      expect(document.querySelector('[data-question-dialog] [aria-label="Close"]')).toBeNull();
      expect(document.querySelector("[data-question-dialog]")?.textContent).not.toContain("Close");
    } else expect(f.host.querySelector("[data-question-workspace] [data-form]")).not.toBeNull();
    const resolved = f.feed.action({
      type: "question-resolved",
      questionId: q.questionId,
      placement,
    });
    f.server.stream().push(resolved);
    other.server.stream().push(resolved);
    await settled(() => expect(document.querySelectorAll("[data-form]")).toHaveLength(0));
    expect(f.cancel).not.toHaveBeenCalled();
    expect(f.fail).not.toHaveBeenCalled();
  },
);

test("concurrent questions for one form mount fresh state and resolving one preserves the other instance", async () => {
  const first = question("workspace");
  const f = await fixture(first);
  await settled(() => expect(f.mounted).toHaveLength(1));
  const firstForm = f.host.querySelector<HTMLButtonElement>("[data-form]")!;
  firstForm.click();
  flush();
  expect(firstForm.textContent).toBe("1");
  const second = { ...first, questionId: "q2", toolCallId: "call2" };
  f.server.stream().push(f.feed.action({ type: "question-opened", question: second }));
  await settled(() => expect(f.mounted).toHaveLength(2));
  const secondForm = f.host.querySelector<HTMLButtonElement>('[data-question="q2"] [data-form]')!;
  expect(secondForm.textContent).toBe("0");
  expect(f.mounted.map((row) => row.id)).toEqual([first.programId, first.programId]);
  f.server.stream().push(
    f.feed.action({
      type: "question-resolved",
      questionId: first.questionId,
      placement: "workspace",
    }),
  );
  await settled(() => expect(firstForm.isConnected).toBe(false));
  expect(f.host.querySelector('[data-question="q2"] [data-form]')).toBe(secondForm);
  expect(f.mounted).toHaveLength(2);
  expect(f.disposed()).toBe(1);
  secondForm.click();
  flush();
  expect(secondForm.textContent).toBe("1");
  expect(f.fail).not.toHaveBeenCalled();
  expect(f.cancel).not.toHaveBeenCalled();
});

test("reload and conversation disposal leave a question open; only a stopped mount reports failure once", async () => {
  const f = await fixture();
  await settled(() => expect(f.mounted).toHaveLength(1));
  f.dispose();
  flush();
  expect(f.fail).not.toHaveBeenCalled();
  expect(f.cancel).not.toHaveBeenCalled();
  await f.tab();
  await settled(() => expect(f.mounted).toHaveLength(2));
  expect(f.mounted[1]!.props!.start).toEqual(new Date("2026-10-08T14:30:00Z"));
  const status = {
    phase: "stopped",
    error: [
      {
        code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
        fault: "user",
        message: "crashed",
        repair: { id: "resubmit-program" },
      },
    ],
  };
  f.mounted[1]!.onStatus!(status);
  f.mounted[1]!.onStatus!(status);
  await settled(() => expect(f.fail).toHaveBeenCalledTimes(1));
});

test("a named question shows its waiting location even with no mounted application slot", async () => {
  const f = await fixture(question({ name: "details" }));
  await settled(() =>
    expect(f.host.textContent).toContain("Waiting in application mount “details”"),
  );
  expect(f.mounted).toHaveLength(0);
  expect(f.cancel).not.toHaveBeenCalled();
});

test("a panel on a new chat selects the application chat a transcript shows; New chat afterwards stays", async () => {
  const server = fakeHelmServer();
  const channel = createConversationsChannel({
    fetch: server.fetch,
    clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
  });
  const selection = createConversationSelection(null);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => <HelmPanel channel={channel} selection={selection} applicationAccess />,
    host,
  );
  cleanup.push(dispose, () => channel.close());
  // A page host claim is an open conversation, not a shown transcript.
  const opened = claimQuestionForms("app-chat", "host");
  flush();
  expect(selection.current()).toBeNull();
  const transcript = claimQuestionForms("app-chat", "transcript");
  await settled(() => expect(selection.current()).toBe("app-chat"));
  selection.select(null);
  flush();
  expect(selection.current()).toBeNull();
  transcript.release();
  opened.release();
});

test("the panel shows the open classifier question's form until an application view on the page claims it", async () => {
  const feed = new FakeFeed("chat-1");
  feed.action({ type: "attachment", attachment: "browser" });
  feed.event({
    type: "message_end",
    message: {
      role: "custom",
      customType: "karst-classifier",
      content: [{ type: "text", text: "Classifier request" }],
      display: true,
      timestamp: 1,
      details: {
        format: 3,
        startedAt: 0,
        turnId: "classifier_1",
        mode: "chat",
        route: "classifier-only",
        request: "status field",
        outcome: { next: "pending", summary: "Asked" },
        pending: {
          question: "Which status?",
          state: {},
          form: { kind: "pick", options: [{ key: "active", label: "Active" }] },
        },
        trace: {},
      },
    },
  });
  const server = fakeHelmServer();
  const channel = createConversationsChannel({
    fetch: server.fetch,
    clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
  });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <HelmPanel
        channel={channel}
        selection={createConversationSelection("chat-1")}
        applicationAccess
      />
    ),
    host,
  );
  cleanup.push(dispose, () => channel.close());
  await settled(() => expect(server.streams).toHaveLength(1));
  server.stream().push(feed.snapshot());
  await settled(() =>
    expect(host.querySelector('[data-classifier-form-turn="classifier_1"]')).not.toBeNull(),
  );
  const claim = claimApplicationQuestions("chat-1");
  claim.cover("classifier_1");
  await settled(() => expect(host.querySelector("[data-classifier-form-turn]")).toBeNull());
  expect(
    host.querySelector('[data-classifier-turn="classifier_1"] [role=status]')?.textContent,
  ).toBe("Shown in the application's chat on this page.");
  claim.release();
  await settled(() =>
    expect(host.querySelector('[data-classifier-form-turn="classifier_1"]')).not.toBeNull(),
  );
});

test("the panel shows a run's classifier question only while the host publishes that its run waits on it", async () => {
  const feed = new FakeFeed("chat-1");
  feed.action({ type: "attachment", attachment: "browser" });
  feed.event({
    type: "message_end",
    message: {
      role: "custom",
      customType: "karst-classifier",
      content: [{ type: "text", text: "Classifier request" }],
      display: true,
      timestamp: 1,
      details: {
        format: 3,
        startedAt: 0,
        turnId: "classifier_1",
        mode: "generation",
        route: "classifier-only",
        request: "a task tracker",
        outcome: { next: "pending", summary: "Asked" },
        pending: {
          question: "Which status?",
          state: {},
          form: { kind: "pick", options: [{ key: "active", label: "Active" }] },
        },
        trace: {},
        runId: "mgr1_run",
      },
    },
  });
  const server = fakeHelmServer();
  const channel = createConversationsChannel({
    fetch: server.fetch,
    clientId: () => "pbc1_0123456789abcdef0123456789abcdef",
  });
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(
    () => (
      <HelmPanel
        channel={channel}
        selection={createConversationSelection("chat-1")}
        applicationAccess
      />
    ),
    host,
  );
  cleanup.push(dispose, () => channel.close());
  await settled(() => expect(server.streams).toHaveLength(1));
  server.stream().push(feed.snapshot());
  await settled(() =>
    expect(host.querySelector('[data-classifier-turn="classifier_1"]')).not.toBeNull(),
  );
  expect(host.querySelector("[data-classifier-form-turn]")).toBeNull();
  server.stream().push(
    feed.action({
      type: "classifier-waiting",
      waiting: { runId: "mgr1_run", turnId: "classifier_1" },
    }),
  );
  await settled(() =>
    expect(host.querySelector('[data-classifier-form-turn="classifier_1"]')).not.toBeNull(),
  );
  // The run was cancelled while asking.
  server.stream().push(feed.action({ type: "classifier-waiting", waiting: null }));
  await settled(() => expect(host.querySelector("[data-classifier-form-turn]")).toBeNull());
});
