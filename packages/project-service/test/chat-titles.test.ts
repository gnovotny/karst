// Chat titles (`docs/specs/helm.md#chat-titles`): the source text, the reply's cleanup and the
// never-throwing call over a fake port, and its log note. No test spends a model token.
import { describe, expect, test } from "vitest";

import { HELM_CLASSIFIER_CUSTOM_TYPE } from "@karst/chat/protocol";
import type { HelmMessage } from "@karst/chat/state";

import {
  askChatTitle,
  CHAT_TITLE_MAX,
  CHAT_TITLE_PROMPT,
  chatTitleNote,
  chatTitleSource,
  cleanChatTitle,
  type ChatTitleRequest,
} from "../src/chat-titles.js";
import { NEXT_STEP_MODELS, type NextStepsModels } from "../src/next-steps.js";

/** The cheap model the table names for Anthropic: the test follows the table, not a release. */
const ANTHROPIC_CHEAP = NEXT_STEP_MODELS.find((entry) => entry.provider === "anthropic")!.model;

let ordinal = 0;
const user = (text: string): HelmMessage => {
  const key = `m${String((ordinal += 1))}`;
  return {
    role: "user",
    key,
    timestamp: ordinal,
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  };
};
const classifier = (request: string): HelmMessage => {
  const key = `m${String((ordinal += 1))}`;
  return {
    role: "custom",
    key,
    timestamp: ordinal,
    parts: [],
    customType: HELM_CLASSIFIER_CUSTOM_TYPE,
    display: true,
    details: {
      format: 3,
      startedAt: 0,
      turnId: "t1",
      mode: "chat",
      route: "classifier-then-agent",
      request,
      outcome: { next: "handoff", summary: "Handed to the agent." },
      trace: null,
    },
  } as unknown as HelmMessage;
};

describe("chatTitleSource", () => {
  test("reads the first user message, collapsed", () => {
    expect(
      chatTitleSource([user("  build a\nmortgage   calculator "), user("then dark mode")]),
    ).toBe("build a mortgage calculator");
  });
  test("a classifier record before the handoff gives the person's words, not the packet", () => {
    expect(chatTitleSource([classifier("add a pricing page"), user("PACKET: …")])).toBe(
      "add a pricing page",
    );
  });
  test("is empty without a message and clipped for a long one", () => {
    expect(chatTitleSource([])).toBe("");
    expect(chatTitleSource([user("x".repeat(5_000))]).length).toBe(1_001);
  });
});

describe("cleanChatTitle", () => {
  test("keeps the first line without a label, quotes, emphasis or ending punctuation", () => {
    expect(cleanChatTitle('Title: "Mortgage calculator."\nmore')).toBe("Mortgage calculator");
    expect(cleanChatTitle("**Pricing page**")).toBe("Pricing page");
    expect(cleanChatTitle("\n\n“Dark mode toggle”!")).toBe("Dark mode toggle");
  });
  test("an empty reply is no title; a long one is cut at a word", () => {
    expect(cleanChatTitle("  \n ")).toBeNull();
    expect(cleanChatTitle('""')).toBeNull();
    const long = cleanChatTitle(`${"word ".repeat(30)}end`)!;
    expect(long.length).toBeLessThanOrEqual(CHAT_TITLE_MAX);
    expect(long.endsWith(" ")).toBe(false);
    expect(long.endsWith("word")).toBe(true);
  });
});

type Reply = Awaited<ReturnType<NextStepsModels["completeSimple"]>>;
const reply = (text: string, stopReason: Reply["stopReason"] = "stop"): Reply =>
  ({
    role: "assistant",
    content: [{ type: "text", text }],
    usage: {
      input: 90,
      output: 4,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 94,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.00001 },
    },
    stopReason,
    timestamp: 0,
  }) as unknown as Reply;

function fakePort(
  options: { readonly reply?: () => Promise<Reply>; readonly auth?: boolean } = {},
) {
  const calls: Parameters<NextStepsModels["completeSimple"]>[] = [];
  const port: NextStepsModels = {
    getModel: (async (provider: string, id: string) => ({ provider, id })) as never,
    checkAuth: (async () => (options.auth === false ? undefined : { type: "oauth" })) as never,
    completeSimple: (async (...args: Parameters<NextStepsModels["completeSimple"]>) => {
      calls.push(args);
      return (options.reply ?? (async () => reply("Mortgage calculator")))();
    }) as never,
  };
  return { port, calls };
}

const ask = (port: NextStepsModels, fields: Partial<ChatTitleRequest> = {}) =>
  askChatTitle({
    enabled: true,
    provider: "anthropic",
    source: "build a feature rich and beautiful mortgage calculator",
    signal: new AbortController().signal,
    models: async () => port,
    ...fields,
  });

describe("askChatTitle", () => {
  test("calls the provider's cheap model once with the message as data and returns the title", async () => {
    const fake = fakePort();
    const outcome = await ask(fake.port);
    expect(outcome).toMatchObject({
      reason: "titled",
      title: "Mortgage calculator",
      call: { provider: "anthropic", model: ANTHROPIC_CHEAP, stopReason: "stop" },
    });
    expect(fake.calls).toHaveLength(1);
    const [model, context, options] = fake.calls[0]!;
    expect(model).toEqual({ provider: "anthropic", id: ANTHROPIC_CHEAP });
    expect(context.systemPrompt).toBe(CHAT_TITLE_PROMPT);
    expect(context.messages).toMatchObject([
      { role: "user", content: "build a feature rich and beautiful mortgage calculator" },
    ]);
    expect(options).toMatchObject({ maxTokens: 30, maxRetries: 0, cacheRetention: "none" });
  });

  test("makes no call when off, without a message, a listed model or a credential", async () => {
    const fake = fakePort();
    expect((await ask(fake.port, { enabled: false })).reason).toBe("setting-off");
    expect((await ask(fake.port, { source: "" })).reason).toBe("no-message");
    expect((await ask(fake.port, { provider: "unlisted" })).reason).toBe("no-listed-model");
    expect((await ask(fake.port, { provider: undefined })).reason).toBe("no-listed-model");
    expect((await ask(fakePort({ auth: false }).port)).reason).toBe("missing-key");
    expect(fake.calls).toHaveLength(0);
  });

  test("a failed, cut-off, empty or aborted reply gives no title and never throws", async () => {
    const rejecting = fakePort({ reply: () => Promise.reject(new Error("network")) });
    expect(await ask(rejecting.port)).toMatchObject({ reason: "call-failed", title: null });
    const cut = fakePort({ reply: async () => reply("Mortgage", "length") });
    expect(await ask(cut.port)).toMatchObject({ reason: "call-failed", title: null });
    const empty = fakePort({ reply: async () => reply("  ") });
    expect(await ask(empty.port)).toMatchObject({ reason: "no-title", title: null });
    const controller = new AbortController();
    controller.abort();
    expect(await ask(fakePort().port, { signal: controller.signal })).toMatchObject({
      reason: "superseded",
      title: null,
    });
  });

  test("the log note holds the reason and counts, never the message or the title", async () => {
    const outcome = await ask(fakePort().port);
    const note = chatTitleNote(outcome)!;
    expect(note).toMatchObject({ component: "chat-titles", level: "info", message: "titled" });
    expect(JSON.stringify(note)).not.toContain("Mortgage");
    expect(chatTitleNote({ reason: "setting-off", title: null })).toBeNull();
    expect(chatTitleNote({ reason: "call-failed", title: null })?.level).toBe("warn");
  });
});
