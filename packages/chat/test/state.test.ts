import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HELM_CONTENT_INDEX_MAX,
  HELM_JSON_MAX_DEPTH,
  HELM_MESSAGE_MAX_CHARS,
  HELM_NOTICES_MAX,
  decodePiOutputLine,
  ownHelmSseRecordV1,
  ownHelmStateV1,
  type HelmActionV1,
  type HelmSseRecordV1,
  type PiEvent,
} from "../src/protocol";
import {
  helmInputOfSseRecord,
  initialHelmState,
  reduceHelm,
  type HelmMessage,
  type HelmState,
  type HelmStateInput,
  type HelmToolPart,
} from "../src/state";
import { piLineInput, piTranscriptInputs, readPiTranscriptFile } from "./helpers/pi-transcript";

// ---------------------------------------------------------------------------------------------
// Builders: raw Pi stdout records, decoded by the service's lenient decoder.
// ---------------------------------------------------------------------------------------------

const usage = {
  input: 100,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 101,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function pi(raw: Record<string, unknown>): HelmStateInput {
  return { kind: "pi", event: decodePiOutputLine(JSON.stringify(raw)) as PiEvent };
}

function act(action: HelmActionV1): HelmStateInput {
  return { kind: "action", action };
}

function update(assistantMessageEvent: Record<string, unknown>): HelmStateInput {
  return pi({ type: "message_update", usage, assistantMessageEvent });
}

function helmRaw(
  content: unknown[],
  stopReason = "pending",
  timestamp = 2,
): Record<string, unknown> {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude",
    usage,
    stopReason,
    timestamp,
  };
}

function userRaw(text: string, timestamp = 1): Record<string, unknown> {
  return { role: "user", content: text, timestamp };
}

function toolResultRaw(
  toolCallId: string,
  text: string,
  isError = false,
  details: unknown = { exitCode: 0 },
): Record<string, unknown> {
  return {
    role: "toolResult",
    toolCallId,
    toolName: "bash",
    content: [{ type: "text", text }],
    details,
    isError,
    timestamp: 4,
  };
}

function reduceAll(
  inputs: readonly HelmStateInput[],
  from: HelmState = initialHelmState,
): HelmState {
  return inputs.reduce(reduceHelm, from);
}

function viaJson<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function unfrozenPath(value: unknown, path = "state"): string | null {
  if (value === null || typeof value !== "object") return null;
  if (!Object.isFrozen(value)) return path;
  for (const [key, item] of Object.entries(value)) {
    const found = unfrozenPath(item, `${path}.${key}`);
    if (found !== null) return found;
  }
  return null;
}

function toolPart(state: HelmState, toolCallId: string): HelmToolPart {
  for (const message of state.messages) {
    if (!("parts" in message)) continue;
    for (const part of message.parts)
      if (part.kind === "tool" && part.toolCallId === toolCallId) return part;
  }
  throw new Error(`no tool part ${toolCallId}`);
}

function message(state: HelmState, key: string): HelmMessage {
  const found = state.messages.find((item) => item.key === key);
  if (found === undefined) throw new Error(`no message ${key}`);
  return found;
}

/** Every prefix: codec round trip is exact, and snapshot-then-continue equals continuous application. */
function expectReplayable(inputs: readonly HelmStateInput[]): HelmState {
  const continuous = reduceAll(inputs);
  let state = initialHelmState;
  for (let index = 0; index <= inputs.length; index += 1) {
    const snapshot = ownHelmStateV1(viaJson(state));
    expect(snapshot).toStrictEqual(state);
    expect(reduceAll(inputs.slice(index), snapshot)).toStrictEqual(continuous);
    if (index < inputs.length) state = reduceHelm(state, inputs[index] as HelmStateInput);
  }
  return continuous;
}

// ---------------------------------------------------------------------------------------------
// A hand-built RPC run following Pi 0.87.1 `pi-coding-agent/docs/json.md`: prompt → streamed
// text → toolcall → tool execution → toolResult → final text → agent_settled. Pi stdout verbatim,
// with the extra fields Pi sends that the decoder drops.
// ---------------------------------------------------------------------------------------------

const toolCall = {
  type: "toolCall",
  id: "call_abc123",
  name: "bash",
  arguments: { command: "ls -la" },
};
const toolResultMessage = toolResultRaw("call_abc123", "complete output");
const finalFirst = helmRaw(
  [{ type: "text", text: "I'll check.", textSignature: "sig" }, toolCall],
  "toolUse",
);
const finalSecond = helmRaw([{ type: "text", text: "Two files." }], "stop", 5);

const RUN_TRANSCRIPT =
  [
    {
      id: "req-1",
      type: "response",
      command: "get_state",
      success: true,
      data: {
        model: { provider: "anthropic", id: "claude", name: "Claude", api: "anthropic-messages" },
        thinkingLevel: "medium",
        isStreaming: false,
        isCompacting: false,
        steeringMode: "all",
        followUpMode: "one-at-a-time",
        sessionFile: "/tmp/s.jsonl",
        sessionId: "abc123",
        autoCompactionEnabled: true,
        messageCount: 0,
        pendingMessageCount: 0,
      },
    },
    { id: "req-2", type: "response", command: "prompt", success: true },
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_start", message: userRaw("List the files") },
    { type: "message_end", message: userRaw("List the files") },
    { type: "message_start", message: helmRaw([]) },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "I'll " },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "chek." },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "I'll check." },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 1,
        id: "call_abc123",
        toolName: "bash",
      },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"command":' },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '"ls -la"}' },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "toolcall_end", contentIndex: 1, toolCall },
    },
    { type: "message_end", message: finalFirst },
    {
      type: "tool_execution_start",
      toolCallId: "call_abc123",
      toolName: "bash",
      args: { command: "ls -la" },
    },
    {
      type: "tool_execution_update",
      toolCallId: "call_abc123",
      toolName: "bash",
      args: { command: "ls -la" },
      partialResult: { content: [{ type: "text", text: "partial output" }], details: {} },
    },
    {
      type: "tool_execution_end",
      toolCallId: "call_abc123",
      toolName: "bash",
      result: { content: [{ type: "text", text: "complete output" }], details: {} },
      isError: false,
    },
    { type: "message_start", message: toolResultMessage },
    { type: "message_end", message: toolResultMessage },
    { type: "turn_end", message: finalFirst, toolResults: [toolResultMessage] },
    { type: "turn_start" },
    { type: "message_start", message: helmRaw([], "pending", 5) },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Two files." },
    },
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Two files." },
    },
    { type: "message_end", message: finalSecond },
    { type: "turn_end", message: finalSecond, toolResults: [] },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "agent_settled" },
  ]
    .map((record) => JSON.stringify(record))
    .join("\n") + "\n";

const keptUsage = {
  input: 100,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 101,
  cost: { total: 0 },
};

describe("a realistic RPC run", () => {
  const inputs = piTranscriptInputs(RUN_TRANSCRIPT);

  it("maps stdout records to inputs: events relayed, get_state hydrated, other responses consumed", () => {
    expect(inputs).toHaveLength(30);
    expect(inputs[0]).toStrictEqual(
      act({
        type: "hydrate-state",
        state: {
          model: { provider: "anthropic", id: "claude", api: "anthropic-messages" },
          thinkingLevel: "medium",
          isStreaming: false,
          isCompacting: false,
          sessionId: "abc123",
        },
      }),
    );
    expect(inputs[1]).toStrictEqual(pi({ type: "agent_start" }));
  });

  it("streams provisional parts, then replaces them authoritatively", () => {
    const afterDeltas = reduceAll(inputs.slice(0, 9));
    expect(afterDeltas.connection).toBe("running");
    expect(afterDeltas.openMessageKey).toBe("m1");
    expect(message(afterDeltas, "m1")).toMatchObject({
      role: "assistant",
      stopReason: "pending",
      parts: [{ kind: "text", key: "m1:0", text: "I'll chek.", final: false }],
    });
    const afterTextEnd = reduceAll(inputs.slice(0, 10));
    expect(message(afterTextEnd, "m1")).toMatchObject({
      parts: [{ kind: "text", text: "I'll check.", final: true }],
    });
    const afterArgs = reduceAll(inputs.slice(0, 13));
    expect(toolPart(afterArgs, "call_abc123")).toStrictEqual({
      kind: "tool",
      key: "m1:1",
      toolCallId: "call_abc123",
      toolName: "bash",
      status: "pending",
      argsText: '{"command":"ls -la"}',
    });
    const running = reduceAll(inputs.slice(0, 16));
    expect(running.openMessageKey).toBeNull();
    expect(toolPart(running, "call_abc123")).toMatchObject({
      status: "running",
      args: { command: "ls -la" },
    });
  });

  it("reaches the expected final state", () => {
    expect(reduceAll(inputs)).toStrictEqual({
      openQuestions: [],
      previewTypeErrors: [],
      appRequests: [],
      connection: "idle",
      attachment: "none",
      session: { id: "abc123" },
      contextToken: null,
      contextReady: true,
      tree: null,
      messages: [
        {
          role: "user",
          key: "m0",
          timestamp: 1,
          parts: [{ kind: "text", key: "m0:0", text: "List the files", final: true }],
        },
        {
          role: "assistant",
          key: "m1",
          timestamp: 2,
          provider: "anthropic",
          model: "claude",
          stopReason: "toolUse",
          usage: keptUsage,
          parts: [
            { kind: "text", key: "m1:0", text: "I'll check.", final: true },
            {
              kind: "tool",
              key: "m1:1",
              toolCallId: "call_abc123",
              toolName: "bash",
              status: "completed",
              argsText: '{"command":"ls -la"}',
              args: { command: "ls -la" },
              partialResult: { content: [{ type: "text", text: "partial output" }], details: {} },
              result: {
                content: [{ type: "text", text: "complete output" }],
                details: { exitCode: 0 },
              },
            },
          ],
        },
        {
          role: "assistant",
          key: "m2",
          timestamp: 5,
          provider: "anthropic",
          model: "claude",
          stopReason: "stop",
          usage: keptUsage,
          parts: [{ kind: "text", key: "m2:0", text: "Two files.", final: true }],
        },
      ],
      queue: { steering: [], followUp: [], host: [] },
      model: { provider: "anthropic", id: "claude", api: "anthropic-messages", thinking: "medium" },
      pendingUi: [],
      editorRequest: null,
      notices: [],
      nextMessageOrdinal: 3,
      openMessageKey: null,
      classifierTurn: null,
      classifierWaiting: null,
      programs: [],
      route: { requested: null, effective: null },
      nextSteps: [],
      contextUsage: null,
    });
  });

  it("is replayable from a snapshot at every prefix", () => {
    expectReplayable(inputs);
  });
});

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

describe("message keys", () => {
  it("mints m<ordinal> from the state counter, and part keys messageKey:contentIndex", () => {
    const state = reduceAll([
      pi({ type: "message_start", message: userRaw("a") }),
      pi({ type: "message_end", message: userRaw("a") }),
      pi({ type: "message_end", message: userRaw("b", 2) }),
    ]);
    expect(state.messages.map((item) => item.key)).toStrictEqual(["m0", "m1"]);
    expect(state.nextMessageOrdinal).toBe(2);
    expect(message(state, "m1")).toMatchObject({ parts: [{ key: "m1:0", text: "b" }] });
  });

  it("keeps minting past hydration, so keys are never reused", () => {
    const before = reduceAll([pi({ type: "message_end", message: userRaw("a") })]);
    const hydrated = reduceHelm(
      before,
      act({
        type: "hydrate-messages",
        messages: [
          { role: "user", content: [{ type: "text", text: "a" }], timestamp: 1 },
          { role: "compactionSummary", summary: "earlier", tokensBefore: 10, timestamp: 0 },
        ],
      }),
    );
    expect(hydrated.messages.map((item) => item.key)).toStrictEqual(["m1", "m2"]);
    expect(hydrated.messages[1]).toStrictEqual({
      role: "summary",
      key: "m2",
      timestamp: 0,
      source: "compaction",
      summary: "earlier",
    });
    expect(hydrated.nextMessageOrdinal).toBe(3);
  });
});

describe("streaming and authoritative replacement", () => {
  const start = [pi({ type: "agent_start" }), pi({ type: "message_start", message: helmRaw([]) })];

  it("replaces the whole partial message at message_end, dropping parts the final lacks", () => {
    const state = reduceAll([
      ...start,
      update({ type: "thinking_start", contentIndex: 0 }),
      update({ type: "thinking_delta", contentIndex: 0, delta: "hmm" }),
      update({ type: "text_delta", contentIndex: 1, delta: "Helo" }),
      update({ type: "text_delta", contentIndex: 2, delta: "stray" }),
      pi({
        type: "message_end",
        message: helmRaw(
          [
            { type: "thinking", thinking: "", redacted: true },
            { type: "text", text: "Hello" },
          ],
          "stop",
        ),
      }),
    ]);
    expect(state.messages).toStrictEqual([
      {
        role: "assistant",
        key: "m0",
        timestamp: 2,
        provider: "anthropic",
        model: "claude",
        stopReason: "stop",
        usage: keptUsage,
        parts: [
          { kind: "thinking", key: "m0:0", text: "", redacted: true, final: true },
          { kind: "text", key: "m0:1", text: "Hello", final: true },
        ],
      },
    ]);
    expect(state.openMessageKey).toBeNull();
  });

  it("orders parts by content index whatever order their events arrive in", () => {
    const state = reduceAll([
      ...start,
      update({ type: "text_start", contentIndex: 2 }),
      update({ type: "text_start", contentIndex: 0 }),
    ]);
    expect(message(state, "m0")).toMatchObject({ parts: [{ key: "m0:0" }, { key: "m0:2" }] });
  });

  it("records done/error stop reasons on the open message", () => {
    const state = reduceAll([...start, update({ type: "error", reason: "aborted", error: {} })]);
    expect(message(state, "m0")).toMatchObject({ stopReason: "aborted" });
  });

  it("does not duplicate a non-streamed message across message_start and message_end", () => {
    const state = reduceAll([
      pi({
        type: "message_start",
        message: { role: "custom", customType: "note", content: "x", display: true, timestamp: 1 },
      }),
      pi({
        type: "message_end",
        message: { role: "custom", customType: "note", content: "y", display: true, timestamp: 1 },
      }),
    ]);
    expect(state.messages).toStrictEqual([
      {
        role: "custom",
        key: "m0",
        timestamp: 1,
        customType: "note",
        display: true,
        parts: [{ kind: "text", key: "m0:0", text: "y", final: true }],
      },
    ]);
  });

  it("keeps unknown blocks and roles visible", () => {
    const state = reduceAll([
      pi({ type: "message_end", message: helmRaw([{ type: "citation", url: "x" }], "stop") }),
      pi({ type: "message_end", message: { role: "bashExecution", command: "ls", timestamp: 3 } }),
    ]);
    expect(message(state, "m0")).toMatchObject({
      parts: [{ kind: "unknown", key: "m0:0", rawType: "citation" }],
    });
    expect(message(state, "m1")).toStrictEqual({
      role: "other",
      key: "m1",
      rawRole: "bashExecution",
      timestamp: 3,
    });
  });

  it("surfaces deltas it cannot place as unmatched notices", () => {
    const orphan = reduceAll([update({ type: "text_delta", contentIndex: 0, delta: "x" })]);
    expect(orphan.messages).toStrictEqual([]);
    expect(orphan.notices).toStrictEqual([
      { kind: "unknown-pi-event", reason: "unmatched", rawType: "message_update" },
    ]);
    const mismatched = reduceAll([
      ...start,
      update({ type: "toolcall_start", contentIndex: 0, id: "c", toolName: "t" }),
      update({ type: "text_delta", contentIndex: 0, delta: "x" }),
    ]);
    expect(toolPart(mismatched, "c").argsText).toBe("");
    expect(mismatched.notices).toStrictEqual([
      {
        kind: "unknown-pi-event",
        reason: "unmatched",
        rawType: "assistantMessageEvent.text_delta",
      },
    ]);
  });

  it("surfaces an unrecognized stream event type", () => {
    const state = reduceAll([...start, update({ type: "citation_delta", contentIndex: 0 })]);
    expect(state.notices).toStrictEqual([
      {
        kind: "unknown-pi-event",
        reason: "unrecognized",
        rawType: "assistantMessageEvent.citation_delta",
      },
    ]);
  });
});

describe("tool parts", () => {
  const called = [
    pi({ type: "message_start", message: helmRaw([]) }),
    update({ type: "toolcall_start", contentIndex: 0, id: "c1", toolName: "bash" }),
    pi({ type: "message_end", message: helmRaw([{ ...toolCall, id: "c1" }], "toolUse") }),
  ];

  it("advances pending → running → completed and never regresses", () => {
    const pending = reduceAll(called);
    expect(toolPart(pending, "c1").status).toBe("pending");
    const done = reduceAll([
      ...called,
      pi({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash" }),
      pi({
        type: "tool_execution_end",
        toolCallId: "c1",
        toolName: "bash",
        result: { ok: true },
        isError: false,
      }),
      pi({
        type: "tool_execution_update",
        toolCallId: "c1",
        toolName: "bash",
        partialResult: { late: true },
      }),
      pi({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash" }),
    ]);
    expect(toolPart(done, "c1")).toMatchObject({
      status: "completed",
      result: { ok: true },
      partialResult: { late: true },
    });
  });

  it("marks an erroring execution error, and the joined toolResult is authoritative", () => {
    const failed = reduceAll([
      ...called,
      pi({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", isError: true }),
    ]);
    expect(toolPart(failed, "c1").status).toBe("error");
    const joined = reduceAll([
      ...called,
      pi({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", isError: false }),
      pi({
        type: "message_end",
        message: toolResultRaw("c1", "denied", true, { code: "KST_TEST_UNKNOWN" }),
      }),
    ]);
    expect(toolPart(joined, "c1")).toMatchObject({
      status: "error",
      result: {
        content: [{ type: "text", text: "denied" }],
        details: { code: "KST_TEST_UNKNOWN" },
      },
    });
    expect(joined.messages).toHaveLength(1);
  });

  it("keeps tool progress when message_end replaces the streamed call", () => {
    const state = reduceAll([
      pi({ type: "message_start", message: helmRaw([]) }),
      update({ type: "toolcall_start", contentIndex: 0, id: "c1", toolName: "bash" }),
      update({ type: "toolcall_delta", contentIndex: 0, delta: "{}" }),
      pi({ type: "message_end", message: helmRaw([{ ...toolCall, id: "c1" }], "toolUse") }),
    ]);
    expect(toolPart(state, "c1")).toMatchObject({
      argsText: "{}",
      args: { command: "ls -la" },
      status: "pending",
    });
  });

  it("keeps an unmatched toolResult as one message", () => {
    const raw = toolResultRaw("orphan", "out");
    const state = reduceAll([
      ...called,
      pi({ type: "message_start", message: raw }),
      pi({ type: "message_end", message: raw }),
    ]);
    expect(state.messages).toHaveLength(2);
    expect(message(state, "m1")).toStrictEqual({
      role: "toolResult",
      key: "m1",
      timestamp: 4,
      toolCallId: "orphan",
      toolName: "bash",
      isError: false,
      details: { exitCode: 0 },
      parts: [{ kind: "text", key: "m1:0", text: "out", final: true }],
    });
    expect(state.openMessageKey).toBeNull();
  });

  it("surfaces an execution event for an unknown tool call", () => {
    const state = reduceAll([
      pi({ type: "tool_execution_start", toolCallId: "nope", toolName: "bash" }),
    ]);
    expect(state.notices).toStrictEqual([
      { kind: "unknown-pi-event", reason: "unmatched", rawType: "tool_execution_start" },
    ]);
  });

  it("joins toolResults while hydrating", () => {
    const state = reduceAll([
      act({
        type: "hydrate-messages",
        messages: [
          {
            role: "assistant",
            content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }],
            provider: "p",
            model: "m",
            usage: keptUsage,
            stopReason: "toolUse",
            timestamp: 1,
          },
          {
            role: "toolResult",
            toolCallId: "c1",
            toolName: "bash",
            content: [],
            isError: false,
            timestamp: 2,
          },
        ],
      }),
    ]);
    expect(state.messages).toHaveLength(1);
    expect(toolPart(state, "c1")).toMatchObject({ status: "completed", result: { content: [] } });
  });
});

describe("run lifecycle and session", () => {
  it("replaces a conversation and all actionable conversation-local state together", () => {
    const before = reduceAll([
      act({
        type: "hydrate-state",
        state: { thinkingLevel: "low", isStreaming: false, isCompacting: false, sessionId: "old" },
      }),
      pi({ type: "message_start", message: helmRaw([]) }),
      pi({ type: "queue_update", steering: ["old steer"], followUp: ["old follow-up"] }),
      pi({ type: "extension_ui_request", id: "dialog", method: "input", title: "Old" }),
      pi({
        type: "extension_ui_request",
        id: "editor",
        method: "set_editor_text",
        text: "old text",
      }),
    ]);
    const tree = {
      leafId: "e2",
      entries: [
        {
          id: "e1",
          parentId: null,
          type: "message",
          timestamp: "2026-09-26T00:00:00Z",
          role: "user",
          preview: "new",
        },
        {
          id: "e2",
          parentId: "e1",
          type: "message",
          timestamp: "2026-09-26T00:00:01Z",
          role: "assistant",
          preview: "reply",
        },
      ],
    };
    const action: HelmActionV1 = {
      type: "replace-conversation",
      contextToken: "inc:2",
      state: {
        thinkingLevel: "high",
        isStreaming: false,
        isCompacting: false,
        sessionId: "new",
        sessionName: "New",
      },
      messages: [{ role: "user", content: [{ type: "text", text: "new" }], timestamp: 1 }],
      tree,
      editorRequest: { id: "fork", text: "recovered" },
    };
    const after = expectReplayable([act(action)]);
    const replaced = reduceHelm(before, act(action));
    expect(replaced).toMatchObject({
      session: { id: "new", name: "New" },
      contextToken: "inc:2",
      contextReady: true,
      tree,
      queue: { steering: [], followUp: [] },
      pendingUi: [],
      editorRequest: { id: "fork", text: "recovered" },
      openMessageKey: null,
    });
    expect(replaced.messages).toHaveLength(1);
    expect(replaced.messages[0]).toMatchObject({ role: "user", parts: [{ text: "new" }] });
    expect(replaced.messages.some((item) => item.role === "assistant")).toBe(false);
    expect(ownHelmStateV1(viaJson(replaced))).toStrictEqual(replaced);
    expect(after.tree).toStrictEqual(tree);
    expect(reduceHelm(replaced, act({ type: "context-invalidated" })).contextReady).toBe(false);
  });

  it("is running from agent_start until agent_settled, not agent_end", () => {
    const running = reduceAll([
      pi({ type: "agent_start" }),
      pi({ type: "agent_end", messages: [], willRetry: true }),
    ]);
    expect(running.connection).toBe("running");
    expect(reduceHelm(running, pi({ type: "agent_settled" })).connection).toBe("idle");
  });

  it("follows service connection actions and clears Pi-owned live state when Pi ends", () => {
    const live = reduceAll([
      act({ type: "starting" }),
      act({ type: "started" }),
      act({ type: "attachment", attachment: "browser" }),
      pi({ type: "agent_start" }),
      pi({ type: "queue_update", steering: ["also"], followUp: ["then"] }),
      pi({
        type: "extension_ui_request",
        id: "ui-1",
        method: "confirm",
        title: "Apply?",
        message: "sure",
      }),
      pi({ type: "message_start", message: helmRaw([]) }),
    ]);
    expect(live).toMatchObject({
      connection: "running",
      attachment: "browser",
      queue: { steering: ["also"], followUp: ["then"] },
      openMessageKey: "m0",
    });
    const ended = reduceHelm(live, act({ type: "ended", exitCode: 1, signal: null }));
    expect(ended).toMatchObject({
      connection: "ended",
      attachment: "browser",
      queue: { steering: [], followUp: [] },
      pendingUi: [],
      openMessageKey: null,
      notices: [{ kind: "session-ended", exitCode: 1, signal: null }],
    });
    expect(ended.messages).toHaveLength(1);
    expect(reduceHelm(ended, act({ type: "starting" })).connection).toBe("starting");
  });

  it("hydrates session and model, then tracks name and thinking changes", () => {
    const beforeHydrate = reduceAll([
      pi({ type: "thinking_level_changed", level: "high" }),
      pi({ type: "session_info_changed", name: "x" }),
    ]);
    expect(beforeHydrate).toBe(reduceAll([]));
    const state = reduceAll([
      act({
        type: "hydrate-state",
        state: {
          model: { provider: "anthropic", id: "claude" },
          thinkingLevel: "low",
          isStreaming: false,
          isCompacting: false,
          sessionId: "s1",
        },
      }),
      pi({ type: "thinking_level_changed", level: "high" }),
      pi({ type: "session_info_changed", name: "feature" }),
    ]);
    expect(state.session).toStrictEqual({ id: "s1", name: "feature" });
    expect(state.model).toStrictEqual({ provider: "anthropic", id: "claude", thinking: "high" });
    expect(reduceHelm(state, pi({ type: "session_info_changed" })).session).toStrictEqual({
      id: "s1",
    });
  });

  it("keeps the model's api Pi's state names, through a thinking level change", () => {
    const state = reduceAll([
      act({
        type: "hydrate-state",
        state: {
          model: {
            provider: "karst",
            id: "anthropic/claude-sonnet-5.5",
            api: "anthropic-messages",
          },
          thinkingLevel: "low",
          isStreaming: false,
          isCompacting: false,
          sessionId: "s1",
        },
      }),
      pi({ type: "thinking_level_changed", level: "high" }),
    ]);
    expect(state.model).toStrictEqual({
      provider: "karst",
      id: "anthropic/claude-sonnet-5.5",
      api: "anthropic-messages",
      thinking: "high",
    });
  });

  it("keeps a streaming message open across hydration", () => {
    const state = reduceAll([
      pi({ type: "message_start", message: helmRaw([]) }),
      update({ type: "text_delta", contentIndex: 0, delta: "Hel" }),
      act({
        type: "hydrate-messages",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 }],
      }),
      update({ type: "text_delta", contentIndex: 0, delta: "lo" }),
    ]);
    expect(state.messages.map((item) => item.key)).toStrictEqual(["m1", "m0"]);
    expect(message(state, "m0")).toMatchObject({ parts: [{ text: "Hello", final: false }] });
    expect(state.openMessageKey).toBe("m0");
  });
});

describe("notices and dialogs", () => {
  it("marks the failed message Pi retries, and a Stop during the wait, on the message itself", () => {
    const failed = (timestamp: number) => ({
      ...helmRaw([], "error", timestamp),
      errorMessage: "Connection error.",
    });
    const start = (attempt: number) =>
      pi({ type: "auto_retry_start", attempt, maxAttempts: 3, delayMs: 2000, errorMessage: "x" });
    const inputs = [
      pi({ type: "message_start", message: userRaw("go") }),
      pi({ type: "message_end", message: userRaw("go") }),
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: failed(2) }),
      start(1),
      pi({ type: "message_start", message: helmRaw([], "pending", 3) }),
      pi({ type: "message_end", message: failed(3) }),
      start(2),
      pi({ type: "auto_retry_end", success: false, attempt: 2, finalError: "Retry cancelled" }),
    ];
    const state = expectReplayable(inputs);
    expect(message(state, "m1")).toMatchObject({
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000 },
    });
    expect(message(state, "m1")).not.toHaveProperty("retry.outcome");
    // No attempt ran after the second retry was scheduled: the end cancelled it.
    expect(message(state, "m2")).toMatchObject({
      retry: { attempt: 2, maxAttempts: 3, delayMs: 2000, outcome: "cancelled" },
    });
    expect(state.notices).toStrictEqual([]);
  });

  it("marks a failed message Pi's run end says it will retry", () => {
    const failed = { ...helmRaw([], "error", 2), errorMessage: "x" };
    const base = [
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: failed }),
    ];
    const state = expectReplayable([...base, pi({ type: "agent_end", willRetry: true })]);
    expect(message(state, "m0")).toMatchObject({ willRetry: true });
    const final = reduceAll([...base, pi({ type: "agent_end", willRetry: false })]);
    expect(message(final, "m0")).not.toHaveProperty("willRetry");
  });

  it("a Stop before Pi schedules the retry it announced cancels it", () => {
    const failed = (count: number) => ({ ...helmRaw([], "error", count), errorMessage: "x" });
    // A first attempt: Pi sends no retry end, only the aborted settle.
    const first = expectReplayable([
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: failed(2) }),
      pi({ type: "agent_end", willRetry: true }),
      pi({ type: "agent_settled", aborted: true }),
    ]);
    expect(message(first, "m0")).toMatchObject({ willRetry: "cancelled" });
    // A later attempt: Pi's cancelled retry end names the attempt before it.
    const later = expectReplayable([
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: failed(2) }),
      pi({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "x",
      }),
      pi({ type: "message_start", message: helmRaw([], "pending", 3) }),
      pi({ type: "message_end", message: failed(3) }),
      pi({ type: "agent_end", willRetry: true }),
      pi({ type: "auto_retry_end", success: false, attempt: 1, finalError: "Retry cancelled" }),
    ]);
    expect(message(later, "m0")).not.toHaveProperty("retry.outcome");
    expect(message(later, "m1")).toMatchObject({ willRetry: "cancelled" });
    // A run that settles unaborted, or a Stop with no retry announced, cancels nothing.
    const settled = reduceAll([
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: failed(2) }),
      pi({ type: "agent_end", willRetry: true }),
      pi({ type: "agent_settled", aborted: false }),
    ]);
    expect(message(settled, "m0")).toMatchObject({ willRetry: true });
    const unannounced = reduceAll([
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: failed(2) }),
      pi({ type: "agent_end", willRetry: false }),
      pi({ type: "agent_settled", aborted: true }),
    ]);
    expect(message(unannounced, "m0")).not.toHaveProperty("willRetry");
  });

  it("an end after the retry's attempt ran marks nothing; one with no failed message is unmatched", () => {
    const ran = reduceAll([
      pi({ type: "message_start", message: helmRaw([], "pending", 2) }),
      pi({ type: "message_end", message: { ...helmRaw([], "error", 2), errorMessage: "x" } }),
      pi({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "x",
      }),
      pi({ type: "message_start", message: helmRaw([], "pending", 3) }),
      pi({ type: "message_end", message: helmRaw([], "stop", 3) }),
      pi({ type: "auto_retry_end", success: true, attempt: 1 }),
    ]);
    expect(message(ran, "m0")).toMatchObject({ retry: { attempt: 1 } });
    expect(message(ran, "m0")).not.toHaveProperty("retry.outcome");
    expect(message(ran, "m1")).not.toHaveProperty("retry");
    const none = reduceAll([
      pi({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "x",
      }),
    ]);
    expect(none.notices).toStrictEqual([
      { kind: "unknown-pi-event", reason: "unmatched", rawType: "auto_retry_start" },
    ]);
  });

  it("turns compaction and summarization retry events into notices", () => {
    const state = reduceAll([
      pi({ type: "compaction_start", reason: "threshold" }),
      pi({
        type: "compaction_end",
        reason: "threshold",
        result: { summary: "s", firstKeptEntryId: "e", tokensBefore: 150000 },
        aborted: false,
        willRetry: false,
      }),
      pi({ type: "compaction_end", reason: "manual", aborted: true, willRetry: false }),
      pi({
        type: "compaction_end",
        reason: "overflow",
        aborted: false,
        willRetry: false,
        errorMessage: "no model",
      }),
      pi({
        type: "summarization_retry_scheduled",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "terminated",
      }),
      pi({ type: "summarization_retry_attempt_start", source: "compaction", reason: "threshold" }),
      pi({ type: "summarization_retry_finished" }),
    ]);
    expect(state.notices).toStrictEqual([
      { kind: "compaction", reason: "threshold", outcome: "started" },
      { kind: "compaction", reason: "threshold", outcome: "completed", tokensBefore: 150000 },
      { kind: "compaction", reason: "manual", outcome: "aborted" },
      { kind: "compaction", reason: "overflow", outcome: "failed", errorMessage: "no model" },
      {
        kind: "retry",
        source: "summarization",
        outcome: "scheduled",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 2000,
        errorMessage: "terminated",
      },
      { kind: "retry", source: "compaction", outcome: "attempting" },
      { kind: "retry", source: "summarization", outcome: "finished" },
    ]);
  });

  it("records blocking dialogs and removes them when resolved", () => {
    const pending = reduceAll([
      pi({
        type: "extension_ui_request",
        id: "ui-1",
        method: "select",
        title: "Pick",
        options: ["a", "b"],
        timeout: 1000,
      }),
      pi({ type: "extension_ui_request", id: "ui-2", method: "input", title: "Name" }),
    ]);
    expect(pending.pendingUi.map((request) => request.id)).toStrictEqual(["ui-1", "ui-2"]);
    const resolved = reduceAll(
      [
        act({ type: "dialog-resolved", requestId: "ui-1", outcome: "cancelled" }),
        act({ type: "dialog-resolved", requestId: "ui-2", outcome: "answered" }),
        act({ type: "dialog-resolved", requestId: "ui-9", outcome: "cancelled" }),
      ],
      pending,
    );
    expect(resolved.pendingUi).toStrictEqual([]);
    expect(resolved.notices).toStrictEqual([
      { kind: "dialog-cancelled", requestId: "ui-1", method: "select", title: "Pick" },
    ]);
  });

  it("turns notify and extension errors into notices and leaves TUI chrome alone", () => {
    const state = reduceAll([
      pi({ type: "extension_ui_request", id: "n1", method: "notify", message: "saved" }),
      pi({
        type: "extension_ui_request",
        id: "n2",
        method: "notify",
        message: "careful",
        notifyType: "warning",
      }),
      pi({ type: "extension_error", extensionPath: "/x.ts", event: "tool_call", error: "boom" }),
    ]);
    expect(state.notices).toStrictEqual([
      { kind: "notify", level: "info", message: "saved" },
      { kind: "notify", level: "warning", message: "careful" },
      { kind: "extension-error", extensionPath: "/x.ts", event: "tool_call", error: "boom" },
    ]);
    const chrome = [
      pi({
        type: "extension_ui_request",
        id: "s",
        method: "setStatus",
        statusKey: "k",
        statusText: "t",
      }),
      pi({ type: "extension_ui_request", id: "t", method: "setTitle", title: "t" }),
      pi({ type: "turn_start" }),
      pi({
        type: "entry_appended",
        entry: { id: "e1", type: "custom", parentId: null, customType: "x", data: {} },
      }),
    ];
    expect(reduceAll(chrome, state).notices.slice(-2)).toStrictEqual([
      { kind: "extension-ui-unsupported", method: "setStatus", requestId: "s" },
      { kind: "extension-ui-unsupported", method: "setTitle", requestId: "t" },
    ]);
  });

  it("surfaces unrecognized and malformed records instead of dropping them", () => {
    const inputs = [
      piLineInput(JSON.stringify({ type: "bash_execution_update", id: "r", delta: "x" })),
      piLineInput(JSON.stringify({ type: "extension_ui_request", id: "u", method: "custom" })),
      piLineInput(JSON.stringify({ type: "tool_execution_end", toolCallId: 7 })),
      piLineInput("not json"),
    ] as HelmStateInput[];
    expect(reduceAll(inputs).notices).toStrictEqual([
      { kind: "unknown-pi-event", reason: "unrecognized", rawType: "bash_execution_update" },
      { kind: "unknown-pi-event", reason: "unrecognized", rawType: "extension_ui_request" },
      { kind: "unknown-pi-event", reason: "malformed", rawType: "tool_execution_end" },
      { kind: "unknown-pi-event", reason: "malformed", rawType: null },
    ]);
  });

  it("appends service notices and bounds the ring, dropping the oldest", () => {
    const inputs = Array.from({ length: HELM_NOTICES_MAX + 5 }, (_, index) =>
      act({
        type: "notice",
        notice: {
          kind: "activity",
          activityKind: "serving",
          level: "info",
          summary: `r${String(index)}`,
        },
      }),
    );
    const state = reduceAll(inputs);
    expect(state.notices).toHaveLength(HELM_NOTICES_MAX);
    expect(state.notices[0]).toMatchObject({ summary: "r5" });
    expect(state.notices.at(-1)).toMatchObject({ summary: `r${String(HELM_NOTICES_MAX + 4)}` });
    expect(ownHelmStateV1(viaJson(state))).toStrictEqual(state);
  });
});

// ---------------------------------------------------------------------------------------------
// Purity, determinism, codec
// ---------------------------------------------------------------------------------------------

const MIXED: readonly HelmStateInput[] = [
  act({ type: "starting" }),
  act({ type: "started" }),
  act({ type: "attachment", attachment: "browser" }),
  ...piTranscriptInputs(RUN_TRANSCRIPT),
  pi({ type: "extension_ui_request", id: "ui-1", method: "editor", title: "Edit", prefill: "x" }),
  pi({ type: "queue_update", steering: [], followUp: ["next"] }),
  pi({ type: "agent_start" }),
  pi({ type: "message_start", message: helmRaw([], "pending", 9) }),
  update({ type: "thinking_delta", contentIndex: 0, delta: "mid-stream" }),
  update({ type: "toolcall_start", contentIndex: 1, id: "c9", toolName: "bash" }),
  pi({ type: "nonsense" }),
  act({ type: "notice", notice: { kind: "notify", level: "error", message: "x" } }),
];

describe("purity and determinism", () => {
  it("never mutates its inputs and returns deeply frozen state", () => {
    const inputs = deepFreeze(MIXED.map((input) => viaJson(input) as HelmStateInput));
    const before = JSON.stringify(inputs);
    let state = initialHelmState;
    for (const input of inputs) {
      const previous = JSON.stringify(state);
      const next = reduceHelm(state, input);
      expect(JSON.stringify(state)).toBe(previous);
      expect(unfrozenPath(next)).toBeNull();
      state = next;
    }
    expect(JSON.stringify(inputs)).toBe(before);
  });

  it("does not alias caller-owned JSON into held state", () => {
    const args = { command: "ls" };
    const state = reduceAll([
      pi({ type: "message_end", message: helmRaw([{ ...toolCall, id: "c1" }], "toolUse") }),
      {
        kind: "pi",
        event: { type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args },
      },
    ]);
    args.command = "rm";
    expect(toolPart(state, "c1").args).toStrictEqual({ command: "ls" });
  });

  it("gives the same state for the same inputs", () => {
    expect(reduceAll(MIXED)).toStrictEqual(
      reduceAll(MIXED.map((input) => viaJson(input) as HelmStateInput)),
    );
  });

  it("continues from a snapshot at any prefix to the continuous state", () => {
    const state = expectReplayable(MIXED);
    expect(state.openMessageKey).toBe("m3");
    expect(state.pendingUi).toHaveLength(1);
  });

  it("reaches the same state through SSE records as the service does directly", () => {
    const service = reduceAll(MIXED);
    const split = 12;
    const records: HelmSseRecordV1[] = [
      { kind: "snapshot", incarnation: "inc", seq: split, state: reduceAll(MIXED.slice(0, split)) },
      ...MIXED.slice(split).map((input, index): HelmSseRecordV1 =>
        input.kind === "pi"
          ? { kind: "event", incarnation: "inc", seq: split + index + 1, event: input.event }
          : { kind: "action", incarnation: "inc", seq: split + index + 1, action: input.action },
      ),
    ];
    let browser: HelmState | null = null;
    for (const record of records.map((item) => ownHelmSseRecordV1(viaJson(item)))) {
      const input = helmInputOfSseRecord(record);
      browser =
        input === null
          ? (record as Extract<HelmSseRecordV1, { kind: "snapshot" }>).state
          : reduceHelm(browser as HelmState, input);
    }
    expect(browser).toStrictEqual(service);
  });
});

describe("interrupted runs leave nothing pending", () => {
  const twoCalls = [
    pi({ type: "agent_start" }),
    pi({ type: "message_start", message: helmRaw([]) }),
    update({ type: "toolcall_start", contentIndex: 0, id: "c1", toolName: "bash" }),
    update({ type: "toolcall_start", contentIndex: 1, id: "c2", toolName: "bash" }),
  ];
  const calls = [
    { ...toolCall, id: "c1" },
    { ...toolCall, id: "c2" },
  ];

  it.each([
    ["aborted", "message-aborted"],
    ["error", "message-error"],
  ] as const)(
    "moves pending and running tool parts to error when the message ends %s",
    (stopReason, interruption) => {
      const state = expectReplayable([
        ...twoCalls,
        pi({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash" }),
        pi({ type: "message_end", message: helmRaw(calls, stopReason) }),
      ]);
      expect(toolPart(state, "c1")).toMatchObject({ status: "error", interruption });
      expect(toolPart(state, "c2")).toMatchObject({ status: "error", interruption });
      // A result Pi still delivers is authoritative and clears the interruption.
      const joined = reduceHelm(
        state,
        pi({ type: "message_end", message: toolResultRaw("c1", "done") }),
      );
      expect(toolPart(joined, "c1")).toMatchObject({ status: "completed" });
      expect(toolPart(joined, "c1")).not.toHaveProperty("interruption");
    },
  );

  it("leaves tool parts of a message that ends toolUse to run", () => {
    const state = reduceAll([
      ...twoCalls,
      pi({ type: "message_end", message: helmRaw(calls, "toolUse") }),
    ]);
    expect(toolPart(state, "c1")).toMatchObject({ status: "pending" });
    expect(toolPart(state, "c1")).not.toHaveProperty("interruption");
  });

  it("closes the open message and interrupts every running tool when Pi ends", () => {
    const state = expectReplayable([
      ...twoCalls,
      pi({ type: "message_end", message: helmRaw(calls, "toolUse") }),
      pi({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash" }),
      pi({ type: "message_start", message: helmRaw([]) }),
      update({ type: "text_delta", contentIndex: 0, delta: "Half" }),
      update({ type: "thinking_delta", contentIndex: 1, delta: "hmm" }),
      act({ type: "ended", exitCode: null, signal: "SIGKILL" }),
    ]);
    expect(state.openMessageKey).toBeNull();
    expect(message(state, "m1")).toMatchObject({
      role: "assistant",
      stopReason: "aborted",
      errorMessage: "Pi exited before this message finished",
      parts: [
        { kind: "text", text: "Half", final: true },
        { kind: "thinking", text: "hmm", final: true },
      ],
    });
    expect(toolPart(state, "c1")).toMatchObject({ status: "error", interruption: "session-ended" });
    expect(toolPart(state, "c2")).toMatchObject({ status: "error", interruption: "session-ended" });
  });

  it("keeps a completed message and a finished tool unchanged when Pi ends", () => {
    const done = reduceAll([
      ...twoCalls,
      pi({ type: "message_end", message: helmRaw(calls, "toolUse") }),
      pi({ type: "message_end", message: toolResultRaw("c1", "ok") }),
      pi({ type: "message_end", message: toolResultRaw("c2", "no", true) }),
    ]);
    const ended = reduceHelm(done, act({ type: "ended", exitCode: 0, signal: null }));
    expect(ended.messages).toStrictEqual(done.messages);
  });
});

describe("snapshot bounds and kind guards", () => {
  const start = [pi({ type: "message_start", message: helmRaw([]) })];

  it("refuses text_start or thinking_start over a part of another kind with a notice", () => {
    const state = reduceAll([
      ...start,
      update({ type: "toolcall_start", contentIndex: 0, id: "c", toolName: "t" }),
      update({ type: "text_start", contentIndex: 0 }),
      update({ type: "thinking_start", contentIndex: 0 }),
    ]);
    expect(toolPart(state, "c").kind).toBe("tool");
    expect(state.notices).toStrictEqual([
      {
        kind: "unknown-pi-event",
        reason: "unmatched",
        rawType: "assistantMessageEvent.text_start",
      },
      {
        kind: "unknown-pi-event",
        reason: "unmatched",
        rawType: "assistantMessageEvent.thinking_start",
      },
    ]);
  });

  it("cuts a cancelled dialog's title to the notice bound", () => {
    const title = "t".repeat(HELM_MESSAGE_MAX_CHARS + 10);
    const state = expectReplayable([
      pi({ type: "extension_ui_request", id: "d", method: "input", title }),
      act({ type: "dialog-resolved", requestId: "d", outcome: "cancelled" }),
    ]);
    expect(state.notices).toStrictEqual([
      {
        kind: "dialog-cancelled",
        requestId: "d",
        method: "input",
        title: title.slice(0, HELM_MESSAGE_MAX_CHARS),
      },
    ]);
  });

  it("refuses a content index beyond the part-key bound as malformed", () => {
    expect(() =>
      decodePiOutputLine(
        JSON.stringify({
          type: "message_update",
          usage,
          assistantMessageEvent: {
            type: "text_delta",
            contentIndex: HELM_CONTENT_INDEX_MAX + 1,
            delta: "x",
          },
        }),
      ),
    ).toThrow(/content index bound/u);
    const state = expectReplayable([
      ...start,
      update({ type: "text_delta", contentIndex: HELM_CONTENT_INDEX_MAX, delta: "x" }),
    ]);
    expect(message(state, "m0")).toMatchObject({
      parts: [{ key: `m0:${String(HELM_CONTENT_INDEX_MAX)}` }],
    });
  });

  it("leaves depth for a joined tool result's details and a tool call inside its content", () => {
    const nest = (depth: number): unknown => {
      let value: unknown = "leaf";
      for (let level = 0; level < depth; level += 1) value = { k: value };
      return value;
    };
    // `details` sits at depth 1 of the joined `result`, so its own depth may be one less.
    expect(() =>
      decodePiOutputLine(
        JSON.stringify({
          type: "message_end",
          message: toolResultRaw("c", "x", false, nest(HELM_JSON_MAX_DEPTH)),
        }),
      ),
    ).toThrow(/depth bound/u);
    const called = [
      ...start,
      pi({ type: "message_end", message: helmRaw([{ ...toolCall, id: "c" }], "toolUse") }),
    ];
    const deepDetails = pi({
      type: "message_end",
      message: toolResultRaw("c", "x", false, nest(HELM_JSON_MAX_DEPTH - 1)),
    });
    expect(toolPart(expectReplayable([...called, deepDetails]), "c").status).toBe("completed");
    // A toolCall block's arguments may end up at `result.content[i].arguments` (depth 3).
    const deepCall = {
      type: "toolCall",
      id: "x",
      name: "n",
      arguments: nest(HELM_JSON_MAX_DEPTH - 3),
    };
    const nestedCall = pi({
      type: "message_end",
      message: {
        role: "toolResult",
        toolCallId: "c",
        toolName: "bash",
        content: [deepCall],
        isError: false,
        timestamp: 4,
      },
    });
    expect(toolPart(expectReplayable([...called, nestedCall]), "c").status).toBe("completed");
    expect(() =>
      decodePiOutputLine(
        JSON.stringify({
          type: "message_end",
          message: helmRaw([{ ...deepCall, arguments: nest(HELM_JSON_MAX_DEPTH - 2) }], "stop"),
        }),
      ),
    ).toThrow(/depth bound/u);
  });

  it("carries an empty Pi type as the empty string, in the relayed record and the notice", () => {
    const input = piLineInput(JSON.stringify({ type: "" }));
    expect(input).toStrictEqual({ kind: "pi", event: { type: "unknown", rawType: "" } });
    const record = ownHelmSseRecordV1({
      kind: "event",
      incarnation: "inc",
      seq: 1,
      event: (input as { event: PiEvent }).event,
    });
    expect(record).toMatchObject({ event: { type: "unknown", rawType: "" } });
    const state = expectReplayable([input as HelmStateInput]);
    expect(state.notices).toStrictEqual([
      { kind: "unknown-pi-event", reason: "unrecognized", rawType: "" },
    ]);
    expect(piLineInput(JSON.stringify({ type: "", nope: 1 }))).toMatchObject({ kind: "pi" });
    expect(
      piLineInput(JSON.stringify({ type: "message_end", message: { role: "", timestamp: 1 } })),
    ).toMatchObject({
      kind: "pi",
      event: { message: { role: "other", rawRole: "" } },
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Recorded transcripts (Pi RPC stdout recordings)
// ---------------------------------------------------------------------------------------------

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const recorded = existsSync(FIXTURES)
  ? readdirSync(FIXTURES)
      .filter((name) => name.endsWith(".jsonl"))
      .sort()
  : [];

describe.skipIf(recorded.length === 0)("recorded Pi RPC transcripts", () => {
  it.each(recorded)("%s reduces without unmapped records and replays from every prefix", (name) => {
    const inputs = readPiTranscriptFile(join(FIXTURES, name));
    const state = expectReplayable(inputs);
    expect(state.notices.filter((notice) => notice.kind === "unknown-pi-event")).toStrictEqual([]);
    expect(state.connection).toBe("idle");
  });
});

describe("Classifier turns", () => {
  it("holds the running turn until cleared or Pi ends, and keeps karst-classifier record details", () => {
    const running = reduceHelm(initialHelmState, {
      kind: "action",
      action: {
        type: "classifier-turn",
        turn: { turnId: "classifier_1", mode: "chat", stage: "running" },
      },
    });
    expect(running.classifierTurn).toEqual({
      turnId: "classifier_1",
      mode: "chat",
      stage: "running",
    });
    expect(Object.isFrozen(running.classifierTurn)).toBe(true);
    expect(
      reduceHelm(running, { kind: "action", action: { type: "classifier-turn", turn: null } })
        .classifierTurn,
    ).toBeNull();
    expect(
      reduceHelm(running, { kind: "action", action: { type: "ended", exitCode: 0, signal: null } })
        .classifierTurn,
    ).toBeNull();
    // A run's waiting question is held until the service clears it.
    const waiting = reduceHelm(running, {
      kind: "action",
      action: {
        type: "classifier-waiting",
        waiting: { runId: "mgr1_run", turnId: "classifier_1" },
      },
    });
    expect(waiting.classifierWaiting).toEqual({ runId: "mgr1_run", turnId: "classifier_1" });
    expect(Object.isFrozen(waiting.classifierWaiting)).toBe(true);
    expect(
      reduceHelm(waiting, { kind: "action", action: { type: "classifier-waiting", waiting: null } })
        .classifierWaiting,
    ).toBeNull();
    const details = { format: 1, turnId: "classifier_1", request: "r" };
    const recorded = reduceHelm(running, {
      kind: "pi",
      event: {
        type: "message_end",
        message: {
          role: "custom",
          customType: "karst-classifier",
          content: [{ type: "text", text: "Classifier request: r" }],
          display: true,
          details,
          timestamp: 1,
        },
      },
    });
    expect(recorded.messages.at(-1)).toMatchObject({
      role: "custom",
      customType: "karst-classifier",
      details,
    });
    expect(ownHelmStateV1(JSON.parse(JSON.stringify(recorded)))).toStrictEqual(recorded);
  });
});

describe("application chat state", () => {
  it("starts with an empty host queue, no programs and an unknown route", () => {
    expect(initialHelmState).toMatchObject({
      queue: { host: [] },
      programs: [],
      route: { requested: null, effective: null },
    });
    expect(Object.isFrozen(initialHelmState.route)).toBe(true);
  });

  it("holds host queue, programs and route from service actions, frozen and snapshot-round-trippable", () => {
    const state = reduceAll([
      act({ type: "host-queue-updated", messages: ["one", "two"] }),
      act({ type: "programs-updated", programIds: ["orders"] }),
      act({ type: "route-updated", requested: "classifier-then-agent", effective: "agent" }),
    ]);
    expect(state).toMatchObject({
      queue: { steering: [], followUp: [], host: ["one", "two"] },
      programs: ["orders"],
      route: { requested: "classifier-then-agent", effective: "agent" },
    });
    for (const held of [state.queue, state.queue.host, state.programs, state.route])
      expect(Object.isFrozen(held)).toBe(true);
    expect(ownHelmStateV1(viaJson(state))).toStrictEqual(state);
    expect(
      reduceAll([act({ type: "host-queue-updated", messages: [] })], state).queue.host,
    ).toStrictEqual([]);
    // An application's own route is marked fixed; a later request without the mark clears it.
    const fixed = reduceAll(
      [act({ type: "route-updated", requested: "agent", effective: null, fixed: true })],
      state,
    );
    expect(fixed.route).toStrictEqual({ requested: "agent", effective: null, fixed: true });
    expect(ownHelmStateV1(viaJson(fixed))).toStrictEqual(fixed);
    expect(
      reduceAll([act({ type: "route-updated", requested: "agent", effective: null })], fixed).route,
    ).toStrictEqual({ requested: "agent", effective: null });
    expectReplayable([
      act({ type: "host-queue-updated", messages: ["one"] }),
      pi({ type: "queue_update", steering: ["s"], followUp: [] }),
      act({ type: "programs-updated", programIds: ["orders"] }),
      act({ type: "route-updated", requested: "agent", effective: "agent" }),
    ]);
  });

  it("keeps the service's host queue across Pi queue updates, Pi's end and a rehydration; Pi's queues end with Pi", () => {
    const queued = reduceAll([
      act({ type: "host-queue-updated", messages: ["later"] }),
      pi({ type: "queue_update", steering: ["s"], followUp: ["f"] }),
    ]);
    expect(queued.queue).toStrictEqual({ steering: ["s"], followUp: ["f"], host: ["later"] });
    expect(
      reduceAll([act({ type: "ended", exitCode: 0, signal: null })], queued).queue,
    ).toStrictEqual({ steering: [], followUp: [], host: ["later"] });
    const replaced = reduceAll(
      [
        act({
          type: "replace-conversation",
          contextToken: "inc:2",
          state: { thinkingLevel: "off", isStreaming: false, isCompacting: false, sessionId: "n" },
          messages: [],
          tree: { leafId: null, entries: [] },
        }),
      ],
      queued,
    );
    expect(replaced.queue).toStrictEqual({ steering: [], followUp: [], host: ["later"] });
    expect(Object.isFrozen(replaced.queue)).toBe(true);
    // Only the service's explicit update empties it (cancel, Stop, or the last send dequeued).
    expect(
      reduceAll([act({ type: "host-queue-updated", messages: [] })], replaced).queue.host,
    ).toStrictEqual([]);
  });

  it("holds next steps from the service, clears them on a classifier turn start and on every conversation replacement", () => {
    const steps = [{ label: "Add a footer", prompt: "Add a footer with the contact links." }];
    const state = reduceAll([act({ type: "next-steps-updated", nextSteps: steps })]);
    expect(state.nextSteps).toStrictEqual(steps);
    expect(Object.isFrozen(state.nextSteps)).toBe(true);
    expect(Object.isFrozen(state.nextSteps[0])).toBe(true);
    expect(ownHelmStateV1(viaJson(state))).toStrictEqual(state);
    expect(initialHelmState.nextSteps).toStrictEqual([]);
    expect(Object.isFrozen(initialHelmState.nextSteps)).toBe(true);
    // Pi's own events and a classifier turn ending leave them alone.
    expect(
      reduceAll(
        [
          pi({ type: "agent_start" }),
          pi({ type: "agent_settled" }),
          act({ type: "classifier-turn", turn: null }),
        ],
        state,
      ).nextSteps,
    ).toStrictEqual(steps);
    expect(
      reduceAll([act({ type: "next-steps-updated", nextSteps: [] })], state).nextSteps,
    ).toStrictEqual([]);
    const started = reduceAll(
      [
        act({
          type: "classifier-turn",
          turn: { turnId: "classifier_1", mode: "chat", stage: "running" },
        }),
      ],
      state,
    );
    expect(started.nextSteps).toStrictEqual([]);
    expect(Object.isFrozen(started.nextSteps)).toBe(true);
    // A tree navigation and a re-hydration reach the reducer as replace-conversation with no send.
    const replaced = reduceAll(
      [
        act({
          type: "replace-conversation",
          contextToken: "inc:2",
          state: { thinkingLevel: "off", isStreaming: false, isCompacting: false, sessionId: "n" },
          messages: [],
          tree: { leafId: null, entries: [] },
        }),
      ],
      state,
    );
    expect(replaced.nextSteps).toStrictEqual([]);
    expect(Object.isFrozen(replaced.nextSteps)).toBe(true);
    expectReplayable([
      act({ type: "next-steps-updated", nextSteps: steps }),
      act({ type: "classifier-turn", turn: { turnId: "c1", mode: "chat", stage: "running" } }),
    ]);
  });

  it("holds Pi's context usage from the service through a turn and Pi's exit, and drops it on a conversation replacement", () => {
    const usage = { tokens: 41_200, contextWindow: 200_000, autoCompactAt: 183_616 } as const;
    expect(initialHelmState.contextUsage).toBeNull();
    const state = reduceAll([act({ type: "context-usage-updated", usage })]);
    expect(state.contextUsage).toStrictEqual(usage);
    expect(Object.isFrozen(state.contextUsage)).toBe(true);
    expect(ownHelmStateV1(viaJson(state))).toStrictEqual(state);
    // Pi's events change it only through the service's next answer.
    expect(
      reduceAll(
        [
          pi({ type: "agent_start" }),
          pi({ type: "compaction_start", reason: "manual" }),
          pi({ type: "agent_settled" }),
          act({ type: "ended", exitCode: 0, signal: null }),
        ],
        state,
      ).contextUsage,
    ).toStrictEqual(usage);
    expect(
      reduceAll([act({ type: "context-usage-updated", usage: null })], state).contextUsage,
    ).toBeNull();
    // Another branch or conversation has another count.
    const replaced = reduceAll(
      [
        act({
          type: "replace-conversation",
          contextToken: "inc:2",
          state: { thinkingLevel: "off", isStreaming: false, isCompacting: false, sessionId: "n" },
          messages: [],
          tree: { leafId: null, entries: [] },
        }),
      ],
      state,
    );
    expect(replaced.contextUsage).toBeNull();
    expectReplayable([
      act({ type: "context-usage-updated", usage }),
      act({
        type: "context-usage-updated",
        usage: { tokens: 199_000, contextWindow: 200_000, autoCompactAt: "off" },
      }),
    ]);
  });

  it("holds a streamed call's preview type errors until 0, its result or Pi's exit", () => {
    const count = (toolCallId: string, value: number) =>
      act({ type: "preview-type-errors", toolCallId, count: value });
    const state = reduceAll([count("c1", 2), count("c2", 1), count("c1", 3)]);
    expect(state.previewTypeErrors).toStrictEqual([
      { toolCallId: "c2", count: 1 },
      { toolCallId: "c1", count: 3 },
    ]);
    expect(ownHelmStateV1(viaJson(state))).toStrictEqual(state);
    // A clean paint drops it; a 0 for a call with none changes nothing.
    expect(reduceAll([count("c1", 0)], state).previewTypeErrors).toStrictEqual([
      { toolCallId: "c2", count: 1 },
    ]);
    expect(reduceHelm(state, count("c9", 0))).toBe(state);
    // The call's result drops it.
    expect(
      reduceAll(
        [pi({ type: "tool_execution_end", toolCallId: "c2", toolName: "edit", isError: false })],
        state,
      ).previewTypeErrors,
    ).toStrictEqual([{ toolCallId: "c1", count: 3 }]);
    expect(
      reduceAll([act({ type: "ended", exitCode: 0, signal: null })], state).previewTypeErrors,
    ).toStrictEqual([]);
    expectReplayable([count("c1", 2), count("c1", 0)]);
  });

  it("changes no state on a continuation decision", () => {
    const state = reduceAll([pi({ type: "agent_start" }), pi({ type: "agent_settled" })]);
    for (const action of [
      { type: "continuation", outcome: "none" },
      {
        type: "continuation",
        outcome: "starting",
        details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      },
      { type: "continuation", outcome: "not-started", error: "start-failed" },
    ] as const)
      expect(reduceHelm(state, act(action))).toBe(state);
  });

  it("keeps programs and route when Pi ends", () => {
    const state = reduceAll([
      act({ type: "programs-updated", programIds: ["orders"] }),
      act({ type: "route-updated", requested: "agent", effective: "agent" }),
      act({ type: "ended", exitCode: 0, signal: null }),
    ]);
    expect(state).toMatchObject({
      programs: ["orders"],
      route: { requested: "agent", effective: "agent" },
    });
  });
});

describe("App requests", () => {
  const first = {
    requestId: "app-1",
    clientId: "client-a",
    kind: "observe" as const,
    intent: "Look at the page",
  };
  const second = {
    requestId: "app-2",
    clientId: "client-a",
    kind: "observe" as const,
    intent: "List the orders",
    route: "/orders",
    cursor: { epoch: "e1", seq: 3 },
  };

  it("holds each open request through snapshots and other actions until its close", () => {
    const opened = reduceAll([
      act({ type: "app-request-opened", request: first }),
      act({ type: "app-request-opened", request: second }),
    ]);
    const restored = ownHelmStateV1(JSON.parse(JSON.stringify(opened)));
    expect(restored.appRequests).toEqual([first, second]);
    const appended = reduceHelm(restored, act({ type: "hydrate-messages", messages: [] }));
    expect(appended.appRequests).toBe(restored.appRequests);
    expect(
      reduceHelm(
        appended,
        act({ type: "app-request-closed", requestId: "another", reason: "completed" }),
      ).appRequests,
    ).toEqual([first, second]);
    expect(
      reduceHelm(
        appended,
        act({
          type: "app-request-closed",
          requestId: first.requestId,
          reason: "stopped-by-user",
          steps: [{ kind: "click", target: "Save", outcome: "ok" }],
        }),
      ).appRequests,
    ).toEqual([second]);
  });

  it("replaces an open request opened again under its id: another target document", () => {
    const retargeted = { ...first, clientId: "client-b" };
    const state = reduceAll([
      act({ type: "app-request-opened", request: first }),
      act({ type: "app-request-opened", request: second }),
      act({ type: "app-request-opened", request: retargeted }),
    ]);
    expect(state.appRequests).toEqual([second, retargeted]);
  });
});

describe("Program questions", () => {
  it("retains open questions through snapshots and message appends, and resolves only the named question", () => {
    const question = {
      kind: "program" as const,
      questionId: "question-1",
      toolCallId: "tool-1",
      sessionId: "session-1",
      programId: "refund-form",
      propsEncoded: "codec-props",
      placement: "chat" as const,
    };
    const opened = reduceHelm(initialHelmState, {
      kind: "action",
      action: { type: "question-opened", question },
    });
    const restored = ownHelmStateV1(JSON.parse(JSON.stringify(opened)));
    expect(restored.openQuestions).toEqual([question]);
    const appended = reduceHelm(restored, {
      kind: "action",
      action: { type: "hydrate-messages", messages: [] },
    });
    expect(appended.openQuestions).toBe(restored.openQuestions);
    expect(
      reduceHelm(appended, {
        kind: "action",
        action: { type: "question-resolved", questionId: "another", placement: "chat" },
      }).openQuestions,
    ).toEqual([question]);
    expect(
      reduceHelm(appended, {
        kind: "action",
        action: { type: "question-resolved", questionId: question.questionId, placement: "chat" },
      }).openQuestions,
    ).toEqual([]);
  });
});
