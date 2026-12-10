// Application conversations test fixture: a fake conversations server, the page channel and the
// installed implementation, shared by the chat and the Helm panel tests of application chats.
// The bindings are live: each case reads the values its `beforeEach` set.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { encodeOperationResult } from "../../../server-operation/src/index";
import {
  conversations,
  type Conversation,
  type ConversationsImplementationV1,
} from "@karst/client-runtime/conversations";
import type { ProgramProps, RunQuestion } from "@karst/client-runtime/programs/provider";
import { createConversationsChannel, type ConversationsChannel } from "../../src/binding";
import { installApplicationConversations } from "../../src/conversations";
import type { QuestionChannel } from "../../src/program-question";
import type { HelmProgramQuestion } from "../../src/protocol";
import {
  FakeFeed,
  USAGE,
  assistantStart,
  fakeHelmServer,
  type FakeHelmServer,
} from "./fake-helm-server";

export const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
export const IMPLEMENTATION = Symbol.for("karst.conversations.v1");
const PROVIDER = Symbol.for("karst.programs.provider.v7");
export const slot = globalThis as Record<PropertyKey, unknown>;

export let server: FakeHelmServer;
export let channel: ConversationsChannel;
export let questions: {
  submit: ReturnType<typeof vi.fn<QuestionChannel["submit"]>>;
  cancel: ReturnType<typeof vi.fn<QuestionChannel["cancel"]>>;
  fail: ReturnType<typeof vi.fn<QuestionChannel["fail"]>>;
  skip: ReturnType<typeof vi.fn<QuestionChannel["skip"]>>;
};
/** The generation status read's answers by program; absent: the read failed. */
export let runs: Map<string, { readonly runId: string; readonly status: string } | null>;
export let runReads: string[];
export const cleanup: (() => void)[] = [];

/** Replaces the channel the installed implementation reads (a case with its own transport). */
export function setChannel(next: ConversationsChannel): void {
  channel = next;
}

/** Registers the per-case setup: a fake server, its channel and the installed implementation. */
export function useApplicationConversations(): void {
  beforeEach(() => {
    server = fakeHelmServer();
    channel = createConversationsChannel({
      fetch: server.fetch,
      clientId: () => CLIENT,
      retry: { initialMs: 1, maxMs: 4 },
    });
    questions = {
      submit: vi.fn(async () => ({ ok: true as const })),
      cancel: vi.fn(async () => undefined),
      fail: vi.fn(async () => undefined),
      skip: vi.fn(async () => undefined),
    };
    runs = new Map();
    runReads = [];
    installApplicationConversations({
      channel: () => channel,
      questions: () => questions,
      runStatus: () => async (programId) => {
        runReads.push(programId);
        return runs.get(programId);
      },
    });
  });

  afterEach(() => {
    for (const dispose of cleanup.splice(0)) dispose();
    channel.close();
    delete slot[IMPLEMENTATION];
    delete slot[PROVIDER];
    document.body.replaceChildren();
    sessionStorage.clear();
    // A new page per case: the composer store's page memory (flights, sent messages) goes too.
    delete (slot as Record<PropertyKey, unknown>)[Symbol.for("karst.chat.composer-store.v1")];
    vi.restoreAllMocks();
  });
}

export async function settled(assertion: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assertion();
  });
}

/** Opens `name` as `id` and delivers `feed`'s snapshot. */
export async function opened(feed: FakeFeed, name = "support"): Promise<Conversation> {
  server.replyCreate(() => ({
    status: 200,
    body: { ok: true, conversationId: feed.conversationId },
  }));
  const conversation = await conversations.open({ name });
  cleanup.push(() => conversation.close());
  await settled(() => expect(server.streams.length).toBeGreaterThan(0));
  await settled(() => expect(server.subscribed()).toContain(feed.conversationId));
  server.stream().push(feed.snapshot());
  await settled(() =>
    expect(cursorOf(feed.conversationId)).toEqual({ incarnation: feed.incarnation, seq: feed.seq }),
  );
  return conversation;
}

/** The cursor the channel holds for `conversationId`, read through a short-lived reference. */
function cursorOf(conversationId: string): unknown {
  const view = channel.subscribe(conversationId);
  const cursor = view.cursor();
  view.release();
  return cursor;
}

export function mount(element: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  cleanup.push(render(element as never, host));
  flush();
  return host;
}

export function encoded(value: unknown): string {
  const result = encodeOperationResult(value);
  if (!result.ok) throw new Error(result.failure.reason);
  return result.encoded;
}

export function question(
  placement: HelmProgramQuestion["placement"],
  id = "q1",
): HelmProgramQuestion {
  return {
    kind: "program",
    questionId: id,
    toolCallId: `call-${id}`,
    sessionId: "chat-1",
    programId: "form1",
    placement,
    propsEncoded: encoded({ amount: 1 }),
  };
}

/** A provider whose mounts are plain buttons, recorded by program id. */
export function formProvider(): ProgramProps[] {
  const mounted: ProgramProps[] = [];
  slot[PROVIDER] = {
    revision: 7,
    Program(props: ProgramProps) {
      mounted.push(props);
      return (
        <button type="button" data-form={props.id}>
          form
        </button>
      );
    },
  };
  return mounted;
}

/** One assistant tool call that asked `q`. */
export function askFeed(feed: FakeFeed, q: HelmProgramQuestion): void {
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
}

// Runs of program `dash`.

export const RUN = "mgr1_run";
export const implementation = (): ConversationsImplementationV1 =>
  slot[IMPLEMENTATION] as ConversationsImplementationV1;
export const runQuestion = (
  placement: HelmProgramQuestion["placement"],
  id: string,
  runId: string | undefined = RUN,
): HelmProgramQuestion => ({
  ...question(placement, id),
  sessionId: "chat-of-dash",
  toolCallId: "call-q1",
  ...(runId === undefined ? {} : { runId }),
});
export const changed = (detail: Record<string, string>): void => {
  document.dispatchEvent(new CustomEvent("host:program-changed", { detail }));
};
export const settle = (runId = RUN, status = "settled"): void =>
  changed({ kind: "program-generation-changed", programId: "dash", runId, status });
export const dialogIds = (): (string | null)[] =>
  [...document.querySelectorAll("[data-question-dialog]")].map((dialog) =>
    dialog.getAttribute("data-question-dialog"),
  );

/** Follows run RUN of program `dash` and delivers `feed`'s snapshot. */
export async function followed(
  feed: FakeFeed,
  onAsk?: (ask: RunQuestion) => void,
): Promise<() => void> {
  runs.set("dash", { runId: RUN, status: "running" });
  const release = implementation().followRun({
    programId: "dash",
    runId: RUN,
    ...(onAsk === undefined ? {} : { onAsk }),
  });
  cleanup.push(release);
  await settled(() => expect(server.subscribed()).toContain(feed.conversationId));
  server.stream().push(feed.snapshot());
  await settled(() =>
    expect(cursorOf(feed.conversationId)).toEqual({ incarnation: feed.incarnation, seq: feed.seq }),
  );
  return release;
}
