import { APP_UNAVAILABLE_V1 } from "@karst/authoring-surface/app-tools-contract";
import { describe, expect, it } from "vitest";
import {
  HELM_ATTACHMENTS_MAX,
  HELM_FILE_NAME_MAX_BYTES,
  HELM_FILES_MAX_BYTES,
  HELM_IMAGE_BASE64_MAX_CHARS,
  HELM_COMMAND_BODY_MAX_BYTES,
  HELM_COMMAND_MAX_BYTES,
  HELM_NOTICES_MAX,
  HELM_COMMAND_TYPES,
  HELM_RAW_TYPE_MAX_CHARS,
  HelmCommandRefusalError,
  decodeHelmCommandRequestTextV1,
  decodePiEntriesData,
  decodePiContextUsage,
  decodePiMessagesData,
  decodePiOutputLine,
  decodePiSessionState,
  decodePiTreeData,
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  conversationFilePathV1,
  conversationImagePathV1,
  parseConversationAttachmentPathV1,
  encodeHelmConversationSseFrameV1,
  encodeHelmSseFrameV1,
  encodePiCommandLine,
  formatHelmEventIdV1,
  formatConversationCursorsV1,
  ownHelmActionV1,
  ownHelmCommandRequestV1,
  ownHelmCatalogComponentsV1,
  HELM_CATALOG_DESCRIPTION_MAX_CHARS,
  ownHelmCommandResponseV1,
  ownHelmConversationRecordV1,
  ownHelmConversationUnavailableV1,
  ownHelmClassifierRecordV1,
  HELM_CONTINUATION_CUSTOM_TYPE,
  HELM_TURN_END_CUSTOM_TYPE,
  HELM_TURN_END_REPLIES_MAX,
  ownHelmTurnEndDetailsV2,
  ownClassifierAnswerDataV1,
  ownHelmNoticeV1,
  ownHelmSseRecordV1,
  ownHelmStateV1,
  ownHelmSessionListV1,
  ownHelmTreeV1,
  ownConversationCreateReplyV1,
  ownConversationCreateRequestV1,
  ownConversationForkDataV1,
  ownConversationIdV1,
  ownConversationSendDataV1,
  ownConversationSubscriptionsReplyV1,
  ownConversationSubscriptionsRequestV1,
  parseHelmEventIdV1,
  parseConversationCommandsPathV1,
  parseConversationCursorsV1,
  type HelmActionV1,
  type HelmCommandV1,
  type HelmNotice,
  type HelmSseRecordV1,
  type JsonValue,
  type PiEvent,
} from "../src/protocol";
import { initialHelmState, type HelmState } from "../src/state";
import {
  NODE_PICKS_MAX,
  NODE_PICK_ID_MAX_CHARS,
  NODE_PICK_KIND_MAX_CHARS,
  NODE_PICK_NAME_MAX_CHARS,
} from "../src/chat-pick";
import { pageContextBlock } from "../src/page-context-block";
import { HELM_REFERENCES_MAX, HELM_REFERENCE_SPELLING_MAX_CHARS } from "../src/chat-references";
import {
  PAGE_CONTEXT_MAX_BYTES,
  encodePageContextV1,
  type ObservationBasisV1,
  type PageContextSnapshotV1,
} from "@karst/atlas";

const usage = {
  input: 100,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 101,
  cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 },
};
const assistantMessage = {
  role: "assistant",
  content: [
    { type: "thinking", thinking: "plan", thinkingSignature: "opaque" },
    { type: "text", text: "Hello", textSignature: "opaque" },
    {
      type: "toolCall",
      id: "call_1",
      name: "karst_patch",
      arguments: { path: "src/App.tsx" },
      thoughtSignature: "x",
    },
  ],
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude",
  responseId: "resp_1",
  usage,
  stopReason: "toolUse",
  timestamp: 1733234401000,
};

/** A Pi RPC run as written to stdout, with the extra fields Pi sends and the kept shape expected. */
const transcript: readonly (readonly [unknown, PiEvent])[] = [
  [{ type: "agent_start" }, { type: "agent_start" }],
  [{ type: "turn_start" }, { type: "turn_start" }],
  [
    { type: "message_start", message: { role: "user", content: "Add a button", timestamp: 1 } },
    {
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text: "Add a button" }], timestamp: 1 },
    },
  ],
  [
    {
      type: "message_update",
      usage,
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Hel" },
    },
    {
      type: "message_update",
      usage: {
        input: 100,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 101,
        cost: { total: 0.3 },
      },
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Hel" },
    },
  ],
  [
    {
      type: "message_update",
      usage,
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 2,
        id: "call_1",
        toolName: "karst_patch",
      },
    },
    {
      type: "message_update",
      usage: {
        input: 100,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 101,
        cost: { total: 0.3 },
      },
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 2,
        id: "call_1",
        toolName: "karst_patch",
      },
    },
  ],
  [
    { type: "message_end", message: assistantMessage },
    {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "plan" },
          { type: "text", text: "Hello" },
          {
            type: "toolCall",
            id: "call_1",
            name: "karst_patch",
            arguments: { path: "src/App.tsx" },
          },
        ],
        provider: "anthropic",
        model: "claude",
        usage: {
          input: 100,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 101,
          cost: { total: 0.3 },
        },
        stopReason: "toolUse",
        timestamp: 1733234401000,
      },
    },
  ],
  [
    {
      type: "tool_execution_start",
      toolCallId: "call_1",
      toolName: "karst_patch",
      args: { path: "src/App.tsx" },
    },
    {
      type: "tool_execution_start",
      toolCallId: "call_1",
      toolName: "karst_patch",
      args: { path: "src/App.tsx" },
    },
  ],
  [
    {
      type: "tool_execution_end",
      toolCallId: "call_1",
      toolName: "karst_patch",
      isError: false,
      result: { content: [{ type: "text", text: "accepted" }], details: { revision: 4 } },
    },
    {
      type: "tool_execution_end",
      toolCallId: "call_1",
      toolName: "karst_patch",
      isError: false,
      result: { content: [{ type: "text", text: "accepted" }], details: { revision: 4 } },
    },
  ],
  [{ type: "turn_end", message: assistantMessage, toolResults: [] }, { type: "turn_end" }],
  [
    { type: "agent_end", messages: [assistantMessage], willRetry: false },
    { type: "agent_end", willRetry: false },
  ],
  [{ type: "agent_settled" }, { type: "agent_settled" }],
  [
    { type: "agent_settled", aborted: true, extra: 1 },
    { type: "agent_settled", aborted: true },
  ],
  [
    { type: "queue_update", steering: ["a"], followUp: [] },
    { type: "queue_update", steering: ["a"], followUp: [] },
  ],
  [
    {
      type: "compaction_end",
      reason: "threshold",
      aborted: false,
      willRetry: false,
      result: { summary: "s", firstKeptEntryId: "e1", tokensBefore: 150000, details: {} },
    },
    {
      type: "compaction_end",
      reason: "threshold",
      aborted: false,
      willRetry: false,
      result: { summary: "s", tokensBefore: 150000 },
    },
  ],
  [
    {
      type: "entry_appended",
      entry: {
        type: "custom",
        id: "e2",
        parentId: "e1",
        timestamp: "2026-09-25T00:00:00.000Z",
        customType: "x",
        data: {},
      },
    },
    { type: "entry_appended", entry: { id: "e2", type: "custom", parentId: "e1" } },
  ],
  [
    {
      type: "extension_ui_request",
      id: "ui-1",
      method: "notify",
      message: "Draft accepted",
      notifyType: "info",
    },
    {
      type: "extension_ui_request",
      id: "ui-1",
      method: "notify",
      message: "Draft accepted",
      notifyType: "info",
    },
  ],
  [
    {
      type: "extension_ui_request",
      id: "ui-2",
      method: "confirm",
      title: "Apply?",
      message: "Really",
      timeout: 5000,
    },
    {
      type: "extension_ui_request",
      id: "ui-2",
      method: "confirm",
      title: "Apply?",
      message: "Really",
      timeout: 5000,
    },
  ],
  [
    { type: "summarization_retry_attempt_start", source: "compaction", reason: "manual" },
    { type: "summarization_retry_attempt_start", source: "compaction" },
  ],
  [
    { type: "extension_error", extensionPath: "/x/ext.ts", event: "tool_call", error: "boom" },
    { type: "extension_error", extensionPath: "/x/ext.ts", event: "tool_call", error: "boom" },
  ],
  [
    { type: "bash_execution_update", id: "r1", delta: "ls\n" },
    { type: "unknown", rawType: "bash_execution_update" },
  ],
  [{ type: "session_info_changed" }, { type: "session_info_changed" }],
];

function refusal(run: () => unknown): HelmCommandRefusalError {
  try {
    run();
  } catch (error) {
    if (error instanceof HelmCommandRefusalError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

function viaJson<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

describe("Pi stdout decoding is lenient", () => {
  it("keeps only the consumed fields of every recognized record and drops Pi's extras", () => {
    for (const [line, expected] of transcript) {
      expect(decodePiOutputLine(JSON.stringify(line))).toStrictEqual(expected);
    }
  });

  it("maps unrecognized types to visible unknown variants instead of refusing", () => {
    expect(decodePiOutputLine(JSON.stringify({ type: "x".repeat(500) }))).toStrictEqual({
      type: "unknown",
      rawType: "x".repeat(HELM_RAW_TYPE_MAX_CHARS),
    });
    expect(
      decodePiOutputLine(
        JSON.stringify({ type: "extension_ui_request", id: "u", method: "custom" }),
      ),
    ).toStrictEqual({ type: "unknown", rawType: "extension_ui_request" });
    expect(
      decodePiOutputLine(
        JSON.stringify({
          type: "message_update",
          usage,
          assistantMessageEvent: { type: "citation_delta", contentIndex: 0 },
        }),
      ),
    ).toMatchObject({ assistantMessageEvent: { type: "unknown", rawType: "citation_delta" } });
    expect(
      decodePiOutputLine(
        JSON.stringify({
          type: "message_end",
          message: {
            role: "user",
            content: [
              { type: "audio", data: "..." },
              { type: "image", data: "b64", mimeType: "image/png" },
            ],
            timestamp: 2,
          },
        }),
      ),
    ).toStrictEqual({
      type: "message_end",
      message: {
        role: "user",
        content: [
          { type: "unknown", rawType: "audio" },
          { type: "image", mimeType: "image/png" },
        ],
        timestamp: 2,
      },
    });
    expect(
      decodePiOutputLine(
        JSON.stringify({
          type: "message_start",
          message: { role: "bashExecution", command: "ls", output: "", timestamp: 3 },
        }),
      ),
    ).toStrictEqual({
      type: "message_start",
      message: { role: "other", rawRole: "bashExecution", timestamp: 3 },
    });
  });

  it("refuses non-JSON, typeless and malformed recognized records", () => {
    expect(() => decodePiOutputLine("not json")).toThrow(TypeError);
    expect(() => decodePiOutputLine('{"delta":"x"}')).toThrow(/type is required/);
    expect(() =>
      decodePiOutputLine(
        JSON.stringify({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "x" },
        }),
      ),
    ).toThrow(/usage is required/);
    expect(() =>
      decodePiOutputLine(
        JSON.stringify({
          type: "tool_execution_end",
          toolCallId: "c",
          toolName: "t",
          isError: "no",
        }),
      ),
    ).toThrow(/isError must be a boolean/);
    expect(() =>
      decodePiOutputLine(JSON.stringify({ type: "thinking_level_changed", level: "extreme" })),
    ).toThrow(TypeError);
  });

  it("decodes correlated responses, including Pi's id-less parse failure", () => {
    expect(
      decodePiOutputLine(
        JSON.stringify({ id: "r1", type: "response", command: "prompt", success: true }),
      ),
    ).toStrictEqual({ type: "response", id: "r1", command: "prompt", success: true });
    expect(
      decodePiOutputLine(
        JSON.stringify({
          id: "r2",
          type: "response",
          command: "get_state",
          success: true,
          data: { a: [1, null] },
        }),
      ),
    ).toStrictEqual({
      type: "response",
      id: "r2",
      command: "get_state",
      success: true,
      data: { a: [1, null] },
    });
    expect(
      decodePiOutputLine(
        JSON.stringify({
          type: "response",
          command: "parse",
          success: false,
          error: "Failed to parse",
        }),
      ),
    ).toStrictEqual({
      type: "response",
      command: "parse",
      success: false,
      error: "Failed to parse",
    });
  });

  it("decodes get_state and get_messages data", () => {
    expect(
      decodePiSessionState({
        model: {
          provider: "anthropic",
          id: "claude",
          api: "anthropic-messages",
          name: "Claude",
          contextWindow: 1,
        },
        thinkingLevel: "medium",
        isStreaming: false,
        isCompacting: false,
        steeringMode: "all",
        sessionId: "s1",
        sessionFile: "/p/.pi/s1.jsonl",
        autoCompactionEnabled: true,
        messageCount: 2,
      }),
    ).toStrictEqual({
      model: { provider: "anthropic", id: "claude", api: "anthropic-messages" },
      thinkingLevel: "medium",
      isStreaming: false,
      isCompacting: false,
      sessionId: "s1",
      sessionFile: "/p/.pi/s1.jsonl",
    });
    expect(
      decodePiMessagesData({
        messages: [{ role: "compactionSummary", summary: "s", tokensBefore: 9, timestamp: 4 }],
      }),
    ).toStrictEqual([{ role: "compactionSummary", summary: "s", tokensBefore: 9, timestamp: 4 }]);
  });

  it("keeps only the context usage of get_session_stats, and only a known count", () => {
    const stats = (contextUsage?: unknown) => ({
      sessionFile: "/p/.karst/state/conversations/s1.jsonl",
      sessionId: "s1",
      userMessages: 2,
      tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
      cost: 0.01,
      ...(contextUsage === undefined ? {} : { contextUsage }),
    });
    expect(
      decodePiContextUsage(stats({ tokens: 41_200.4, contextWindow: 200_000, percent: 20.6 })),
    ).toStrictEqual({ tokens: 41_200, contextWindow: 200_000 });
    // No model or no window: Pi omits it. Right after a compaction: Pi does not know the count.
    expect(decodePiContextUsage(stats())).toBeNull();
    expect(
      decodePiContextUsage(stats({ tokens: null, contextWindow: 200_000, percent: null })),
    ).toBeNull();
    for (const bad of [
      { tokens: -1, contextWindow: 200_000 },
      { tokens: "41K", contextWindow: 200_000 },
      { tokens: 1, contextWindow: 0 },
      { tokens: 1 },
      "full",
    ])
      expect(() => decodePiContextUsage(stats(bad))).toThrow(TypeError);
  });

  it("copies opaque JSON without letting a __proto__ key reach the prototype", () => {
    const decoded = decodePiOutputLine(
      '{"type":"tool_execution_start","toolCallId":"c","toolName":"t","args":{"__proto__":{"polluted":true}}}',
    );
    const args = (decoded as { args: Record<string, unknown> }).args;
    expect(Object.getPrototypeOf(args)).toBe(Object.prototype);
    expect(Object.hasOwn(args, "__proto__")).toBe(true);
    expect((args as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe("service → browser records are exact", () => {
  const cursor = { incarnation: "inc_A-1", seq: 7 };

  it("round-trips every relayed Pi event through the exact event record", () => {
    for (const [line] of transcript) {
      const record: HelmSseRecordV1 = {
        kind: "event",
        ...cursor,
        event: decodePiOutputLine(JSON.stringify(line)) as PiEvent,
      };
      expect(ownHelmSseRecordV1(viaJson(record))).toStrictEqual(record);
    }
  });

  it("decodes agent_settled's aborted as an optional boolean", () => {
    expect(decodePiOutputLine('{"type":"agent_settled","aborted":false}')).toStrictEqual({
      type: "agent_settled",
      aborted: false,
    });
    expect(
      ownHelmSseRecordV1({
        kind: "event",
        ...cursor,
        event: { type: "agent_settled", aborted: true },
      }),
    ).toMatchObject({ event: { type: "agent_settled", aborted: true } });
    expect(() =>
      ownHelmSseRecordV1({
        kind: "event",
        ...cursor,
        event: { type: "agent_settled", aborted: "yes" },
      }),
    ).toThrow(/aborted must be a boolean/);
    expect(() => decodePiOutputLine('{"type":"agent_settled","aborted":"yes"}')).toThrow(
      /aborted must be a boolean/,
    );
  });

  it("refuses an extra key or a non-protocol type on the wire", () => {
    expect(() =>
      ownHelmSseRecordV1({ kind: "event", ...cursor, event: { type: "agent_start", extra: 1 } }),
    ).toThrow(/extra key/);
    expect(() =>
      ownHelmSseRecordV1({
        kind: "event",
        ...cursor,
        event: { type: "bash_execution_update", delta: "x" },
      }),
    ).toThrow(/not a Pi event type/);
    expect(() =>
      ownHelmSseRecordV1({ kind: "event", ...cursor, event: { type: "agent_start" }, extra: 1 }),
    ).toThrow(/extra key/);
    expect(() =>
      ownHelmSseRecordV1({
        kind: "event",
        incarnation: "bad.id",
        seq: 1,
        event: { type: "agent_start" },
      }),
    ).toThrow(TypeError);
  });

  const diagnostic = {
    code: "KST_HELM_SESSION_ENDED",
    fault: "user",
    message: "Pi exited",
    repair: {
      id: "restart-helm-session",
      params: { component: "helm-session", exitCode: 1, signal: null },
    },
  } as const;
  const notices: readonly HelmNotice[] = [
    { kind: "activity", activityKind: "serving", level: "info", summary: "serving revision 4" },
    {
      kind: "browser-client-state",
      browserClientId: "b1",
      projectId: "p1",
      candidateVersionId: "v2",
      cursor: { epoch: "e1", seq: 2 },
      outcome: "held",
      runningVersionId: "v1",
    },
    {
      kind: "browser-diagnostic",
      browserClientId: "b1",
      projectId: "p1",
      versionId: "v2",
      publicationRef: "pub2",
      page: "/stories",
      params: { cause: "install" },
      diagnostic: {
        code: "KST_ACTIVATION_TRANSACTION_FAILED",
        message: "reload failed",
        repair: { id: "retry-reload", params: { version: "v2" } },
      },
    },
    {
      kind: "ui-bootstrap",
      activityKind: "ui-bootstrap-failed",
      attemptId: "a1",
      outcome: "csr-fallback",
      boundary: null,
      diagnostic: { code: "KST_SSR_DOCUMENT_NOT_ACCEPTED", message: "bootstrap failed" },
    },
    { kind: "dialog-cancelled", requestId: "ui-2", method: "confirm", title: "Apply?" },
    { kind: "dialog-timed-out", requestId: "ui-2", method: "input", title: "Name" },
    { kind: "editor-text-request", requestId: "editor-1", text: "suggestion" },
    { kind: "extension-ui-unsupported", method: "setStatus", requestId: "status-1" },
    { kind: "unknown-pi-event", reason: "unrecognized", rawType: "bash_execution_update" },
    { kind: "unknown-pi-event", reason: "malformed", rawType: null },
    { kind: "session-ended", exitCode: 1, signal: null, diagnostic },
    { kind: "session-ended", exitCode: null, signal: "SIGTERM" },
    {
      kind: "command-refused",
      requestId: "req-1",
      diagnostic: { ...diagnostic, code: "KST_HELM_COMMAND_REFUSED" },
    },
    { kind: "notify", level: "warning", message: "careful" },
    { kind: "extension-error", extensionPath: "/x", event: "tool_call", error: "boom" },
    { kind: "unknown-pi-event", reason: "unmatched", rawType: "tool_execution_end" },
    { kind: "compaction", reason: "threshold", outcome: "completed", tokensBefore: 150000 },
    { kind: "compaction", reason: "manual", outcome: "failed", errorMessage: "no model" },
    {
      kind: "retry",
      source: "summarization",
      outcome: "scheduled",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      errorMessage: "529",
    },
    { kind: "retry", source: "branchSummary", outcome: "attempting" },
  ];

  it("round-trips every notice kind as a notice action", () => {
    notices.forEach((notice, seq) => {
      const record: HelmSseRecordV1 = {
        kind: "action",
        incarnation: "inc",
        seq,
        action: { type: "notice", notice },
      };
      expect(ownHelmSseRecordV1(viaJson(record))).toStrictEqual(record);
    });
    expect(() =>
      ownHelmSseRecordV1({ kind: "notice", incarnation: "inc", seq: 1, notice: notices[0] }),
    ).toThrow(/kind/);
    expect(() => ownHelmNoticeV1({ kind: "session-ended", exitCode: 1.5, signal: null })).toThrow(
      TypeError,
    );
    expect(() =>
      ownHelmNoticeV1({
        kind: "command-refused",
        requestId: "r",
        diagnostic: { ...diagnostic, code: "E5260" },
      }),
    ).toThrow(/diagnostic code/);
  });

  const populated: HelmState = {
    connection: "running",
    attachment: "browser",
    session: { id: "s1", name: "button" },
    contextToken: "inc_A-1:2",
    contextReady: true,
    tree: {
      leafId: "e1",
      entries: [
        {
          id: "e1",
          parentId: null,
          type: "message",
          timestamp: "2026-09-26T00:00:00.000Z",
          role: "user",
          preview: "Add a button",
        },
      ],
    },
    messages: [
      {
        role: "user",
        key: "m0",
        timestamp: 1,
        parts: [{ kind: "text", key: "m0:0", text: "Add a button", final: true }],
      },
      {
        role: "assistant",
        key: "m1",
        timestamp: 2,
        provider: "anthropic",
        model: "claude",
        stopReason: "pending",
        parts: [
          { kind: "thinking", key: "m1:0", text: "plan", redacted: false, final: true },
          { kind: "text", key: "m1:1", text: "Hel", final: false },
          {
            kind: "tool",
            key: "m1:2",
            toolCallId: "call_1",
            toolName: "karst_patch",
            status: "running",
            argsText: '{"path"',
            args: { path: "src/App.tsx" },
          },
          { kind: "unknown", key: "m1:3", rawType: "citation" },
        ],
        usage: {
          input: 1,
          output: 2,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 3,
          cost: { total: 0 },
        },
      },
      {
        role: "toolResult",
        key: "m2",
        timestamp: 3,
        toolCallId: "orphan",
        toolName: "t",
        isError: true,
        parts: [{ kind: "image", key: "m2:0", mimeType: "image/png" }],
      },
      {
        role: "custom",
        key: "m3",
        timestamp: 4,
        customType: "karst-classifier",
        display: true,
        parts: [],
        details: { turnId: "classifier-0" },
      },
      { role: "summary", key: "m4", timestamp: 5, source: "compaction", summary: "earlier" },
      { role: "other", key: "m5", rawRole: "bashExecution" },
    ],
    queue: { steering: ["also"], followUp: [], host: ["next send"] },
    model: { provider: "anthropic", id: "claude", thinking: "high" },
    pendingUi: [
      {
        type: "extension_ui_request",
        id: "ui-3",
        method: "select",
        title: "Pick",
        options: ["a", "b"],
      },
    ],
    openQuestions: [],
    previewTypeErrors: [{ toolCallId: "tool-1", count: 3 }],
    appRequests: [
      { requestId: "app-1", clientId: "client-a", kind: "observe", intent: "Look at the page" },
      {
        requestId: "app-2",
        clientId: "client-b",
        kind: "observe",
        intent: "List the open orders",
        route: "/orders?status=open#top",
        cursor: { epoch: "epoch-1", seq: 4 },
      },
    ],
    editorRequest: { id: "editor-1", text: "suggestion" },
    notices,
    nextMessageOrdinal: 6,
    openMessageKey: "m1",
    classifierTurn: { turnId: "classifier-1", mode: "chat", stage: "running" },
    classifierWaiting: { runId: "mgr1_run", turnId: "classifier-0" },
    programs: ["orders"],
    route: { requested: "classifier-then-agent", effective: "classifier" },
    nextSteps: [{ label: "Add a footer", prompt: "Add a footer with the contact links." }],
    contextUsage: { tokens: 41_200, contextWindow: 200_000, autoCompactAt: 183_616 },
  };

  it("round-trips the initial and a populated snapshot", () => {
    for (const state of [initialHelmState, populated]) {
      const record: HelmSseRecordV1 = { kind: "snapshot", ...cursor, state };
      expect(ownHelmSseRecordV1(viaJson(record))).toStrictEqual(viaJson(record));
    }
  });

  it("refuses snapshot identity breaks: duplicate or foreign part keys, duplicate message keys", () => {
    const [user, helm] = populated.messages as [
      HelmState["messages"][number],
      HelmState["messages"][number],
    ];
    const withMessages = (messages: unknown) => ({ ...populated, messages });
    expect(() => ownHelmStateV1(withMessages([user, { ...user, key: "m0" }]))).toThrow(
      /duplicate message key/,
    );
    expect(() =>
      ownHelmStateV1(
        withMessages([{ ...user, parts: [{ kind: "text", key: "m9:0", text: "", final: true }] }]),
      ),
    ).toThrow(/must be m0:<contentIndex>/);
    expect(() =>
      ownHelmStateV1(
        withMessages([
          {
            ...user,
            parts: [
              { kind: "text", key: "m0:0", text: "", final: true },
              { kind: "text", key: "m0:0", text: "", final: true },
            ],
          },
        ]),
      ),
    ).toThrow(/duplicate part key/);
    expect(() =>
      ownHelmStateV1({
        ...populated,
        pendingUi: [{ type: "extension_ui_request", id: "n", method: "notify", message: "x" }],
      }),
    ).toThrow(/dialog method/);
    expect(() =>
      ownHelmStateV1({
        ...populated,
        pendingUi: [{ type: "bogus", id: "d", method: "input", title: "x" }],
      }),
    ).toThrow(/must be extension_ui_request/);
    const tool = {
      kind: "tool",
      key: "m0:0",
      toolCallId: "c",
      toolName: "t",
      status: "pending",
      argsText: "",
      interruption: "session-ended",
    };
    expect(() => ownHelmStateV1(withMessages([{ ...user, parts: [tool] }, helm]))).toThrow(
      /requires status error/,
    );
    expect(
      ownHelmStateV1(withMessages([{ ...user, parts: [{ ...tool, status: "error" }] }, helm]))
        .messages[0],
    ).toMatchObject({ parts: [{ status: "error", interruption: "session-ended" }] });
    expect(() => ownHelmStateV1({ ...populated, extra: true })).toThrow(/extra key/);
    expect(() => ownHelmStateV1({ ...populated, nextMessageOrdinal: 5 })).toThrow(
      /below nextMessageOrdinal/,
    );
    expect(() => ownHelmStateV1(withMessages([{ ...user, key: "x0", parts: [] }]))).toThrow(
      /below nextMessageOrdinal/,
    );
    expect(() => ownHelmStateV1({ ...populated, openMessageKey: "m9" })).toThrow(/held message/);
    expect(() =>
      ownHelmStateV1({
        ...populated,
        notices: Array.from({ length: HELM_NOTICES_MAX + 1 }, () => notices[0]),
      }),
    ).toThrow(/exceeds/);
    expect(helm.role).toBe("assistant");
  });

  it("returns a deeply frozen snapshot state", () => {
    const owned = ownHelmStateV1(viaJson(populated));
    const helm = owned.messages[1] as Extract<HelmState["messages"][number], { role: "assistant" }>;
    expect(Object.isFrozen(owned)).toBe(true);
    expect(Object.isFrozen(helm.parts[2])).toBe(true);
    expect(Object.isFrozen((helm.parts[2] as { args: object }).args)).toBe(true);
  });

  it("round-trips every service action and refuses extra keys", () => {
    const actions: readonly HelmActionV1[] = [
      { type: "starting" },
      { type: "started" },
      { type: "karst-key-switch", phase: "switching" },
      { type: "karst-key-switch", phase: "switched" },
      { type: "karst-key-switch", phase: "ended" },
      { type: "ended", exitCode: 1, signal: null, diagnostic },
      { type: "ended", exitCode: null, signal: "SIGTERM" },
      { type: "attachment", attachment: "terminal-held" },
      {
        type: "hydrate-state",
        state: {
          model: { provider: "anthropic", id: "claude", api: "anthropic-messages" },
          thinkingLevel: "high",
          isStreaming: false,
          isCompacting: false,
          sessionId: "s1",
          sessionName: "n",
        },
      },
      {
        type: "hydrate-state",
        state: { thinkingLevel: "off", isStreaming: false, isCompacting: false, sessionId: "s2" },
      },
      {
        type: "hydrate-messages",
        messages: [
          { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 },
          { role: "other", rawRole: "bashExecution" },
        ],
      },
      {
        type: "replace-conversation",
        contextToken: "inc:3",
        state: { thinkingLevel: "off", isStreaming: false, isCompacting: false, sessionId: "s2" },
        messages: [],
        tree: { leafId: null, entries: [] },
        editorRequest: { id: "fork-1", text: "edit" },
      },
      { type: "tree-updated", sessionId: "s2", tree: { leafId: null, entries: [] } },
      { type: "context-invalidated" },
      { type: "dialog-resolved", requestId: "ui-1", outcome: "cancelled" },
      { type: "dialog-resolved", requestId: "ui-1", outcome: "timed-out" },
      { type: "editor-text-dismissed", requestId: "editor-1" },
      {
        type: "classifier-turn",
        turn: { turnId: "classifier_1", mode: "generation", stage: "handing-off" },
      },
      {
        type: "classifier-turn",
        turn: { turnId: "context_1", mode: "chat", stage: "selecting-context" },
      },
      { type: "classifier-turn", turn: null },
      { type: "classifier-waiting", waiting: { runId: "mgr1_run", turnId: "classifier_1" } },
      { type: "classifier-waiting", waiting: null },
      { type: "host-queue-updated", messages: ["a", "b"] },
      { type: "host-queue-updated", messages: [] },
      { type: "programs-updated", programIds: ["orders", "reports"] },
      { type: "route-updated", requested: "classifier-only", effective: "classifier" },
      { type: "route-updated", requested: null, effective: null },
      { type: "route-updated", requested: "agent", effective: null, fixed: true },
      { type: "next-steps-updated", nextSteps: [] },
      {
        type: "next-steps-updated",
        nextSteps: [
          { label: "x".repeat(32), prompt: "y".repeat(200) },
          { label: "Add a footer", prompt: "Add a footer." },
          { label: "Dark mode", prompt: "Add a dark mode toggle." },
        ],
      },
      { type: "context-usage-updated", usage: null },
      { type: "preview-type-errors", toolCallId: "call-1", count: 2 },
      { type: "preview-type-errors", toolCallId: "call-1", count: 0 },
      {
        type: "context-usage-updated",
        usage: { tokens: 0, contextWindow: 200_000, autoCompactAt: 183_616 },
      },
      {
        type: "context-usage-updated",
        usage: { tokens: 199_000, contextWindow: 200_000, autoCompactAt: "off" },
      },
      {
        type: "context-usage-updated",
        usage: { tokens: 1, contextWindow: 1, autoCompactAt: "unknown" },
      },
      { type: "continuation", outcome: "none" },
      {
        type: "continuation",
        outcome: "starting",
        details: { v: 1, kind: "next-step", triggerTurn: true, count: 2, limit: 2 },
      },
      { type: "continuation", outcome: "not-started" },
      { type: "continuation", outcome: "not-started", error: "no-auth" },
      { type: "notice", notice: notices[0] as HelmNotice },
    ];
    actions.forEach((action, seq) => {
      const record: HelmSseRecordV1 = { kind: "action", incarnation: "inc", seq, action };
      expect(ownHelmSseRecordV1(viaJson(record))).toStrictEqual(record);
    });
    expect(() => ownHelmActionV1({ type: "started", extra: 1 })).toThrow(/extra key/);
    expect(() => ownHelmActionV1({ type: "karst-key-switch", phase: "retried" })).toThrow(/phase/);
    expect(() =>
      ownHelmActionV1({
        type: "hydrate-state",
        state: {
          thinkingLevel: "off",
          isStreaming: false,
          isCompacting: false,
          sessionId: "s",
          steeringMode: "all",
        },
      }),
    ).toThrow(/extra key/);
    expect(() =>
      ownHelmActionV1({
        type: "hydrate-state",
        state: {
          thinkingLevel: "off",
          isStreaming: false,
          isCompacting: false,
          sessionId: "s",
          sessionFile: "/private/s.jsonl",
        },
      }),
    ).toThrow(/extra key/);
    expect(() =>
      ownHelmActionV1({
        type: "hydrate-messages",
        messages: [{ role: "system", content: "x", timestamp: 1 }],
      }),
    ).toThrow(/message role/);
    expect(() => ownHelmActionV1({ type: "reset" })).toThrow(TypeError);
  });

  it("refuses malformed the classifier waiting, host queue, program and route actions", () => {
    for (const bad of [
      { type: "classifier-waiting" },
      { type: "classifier-waiting", waiting: { runId: "mgr1_run" } },
      { type: "classifier-waiting", waiting: { runId: "mgr1_run", turnId: "" } },
      {
        type: "classifier-waiting",
        waiting: { runId: "mgr1_run", turnId: "classifier_1", extra: 1 },
      },
      { type: "host-queue-updated" },
      { type: "host-queue-updated", messages: "a" },
      { type: "host-queue-updated", messages: [1] },
      { type: "host-queue-updated", messages: ["x".repeat(HELM_COMMAND_MAX_BYTES + 1)] },
      { type: "host-queue-updated", messages: [], extra: 1 },
      { type: "programs-updated", programIds: [""] },
      { type: "programs-updated", programIds: ["a", "a"] },
      { type: "programs-updated", programIds: ["x".repeat(65)] },
      {
        type: "programs-updated",
        programIds: Array.from({ length: 257 }, (_, index) => `p${String(index)}`),
      },
      { type: "programs-updated" },
      { type: "route-updated", requested: "classifier-only" },
      { type: "route-updated", requested: "classifier", effective: null },
      { type: "route-updated", requested: null, effective: "classifier-only" },
      { type: "route-updated", requested: null, effective: null, extra: true },
      { type: "route-updated", requested: "agent", effective: null, fixed: false },
    ])
      expect(() => ownHelmActionV1(bad)).toThrow(TypeError);
  });

  it("refuses a malformed continuation action", () => {
    const details = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };
    for (const bad of [
      { type: "continuation" },
      { type: "continuation", outcome: "started" },
      { type: "continuation", outcome: "none", details },
      { type: "continuation", outcome: "none", error: "no-auth" },
      { type: "continuation", outcome: "starting" },
      { type: "continuation", outcome: "starting", details: { ...details, count: 4 } },
      { type: "continuation", outcome: "starting", details: { ...details, extra: 1 } },
      { type: "continuation", outcome: "starting", details, error: "no-auth" },
      { type: "continuation", outcome: "not-started", error: "busy" },
      { type: "continuation", outcome: "not-started", details },
      { type: "continuation", outcome: "not-started", extra: 1 },
    ])
      expect(() => ownHelmActionV1(bad)).toThrow(TypeError);
  });

  it("bounds the next steps in an action and a snapshot", () => {
    const step = { label: "Add a footer", prompt: "Add a footer." };
    const bad: unknown[] = [
      [step, step, step, step],
      [{ label: "", prompt: "p" }],
      [{ label: "x".repeat(33), prompt: "p" }],
      [{ label: "l", prompt: "" }],
      [{ label: "l", prompt: "y".repeat(201) }],
      [{ label: "l" }],
      [{ prompt: "p" }],
      [{ ...step, extra: 1 }],
      [{ label: 1, prompt: "p" }],
      ["Add a footer"],
      "Add a footer",
    ];
    for (const nextSteps of bad) {
      expect(() => ownHelmActionV1({ type: "next-steps-updated", nextSteps })).toThrow(TypeError);
      expect(() => ownHelmStateV1({ ...populated, nextSteps })).toThrow(TypeError);
    }
    expect(() => ownHelmActionV1({ type: "next-steps-updated" })).toThrow(/nextSteps is required/);
    expect(() => ownHelmActionV1({ type: "next-steps-updated", nextSteps: [], extra: 1 })).toThrow(
      /extra key/,
    );
    const { nextSteps: _nextSteps, ...withoutNextSteps } = populated;
    expect(() => ownHelmStateV1(withoutNextSteps)).toThrow(/nextSteps is required/);
  });

  it("bounds the context usage in an action and a snapshot", () => {
    const usage = { tokens: 41_200, contextWindow: 200_000, autoCompactAt: 183_616 };
    const bad: unknown[] = [
      { ...usage, tokens: -1 },
      { ...usage, tokens: 1.5 },
      { ...usage, contextWindow: 0 },
      { ...usage, autoCompactAt: 200_001 },
      { ...usage, autoCompactAt: -1 },
      { ...usage, autoCompactAt: "never" },
      { ...usage, autoCompactAt: null },
      { ...usage, extra: 1 },
      { tokens: 1, contextWindow: 2 },
      "41K / 200K",
    ];
    for (const value of bad) {
      expect(() => ownHelmActionV1({ type: "context-usage-updated", usage: value })).toThrow(
        TypeError,
      );
      expect(() => ownHelmStateV1({ ...populated, contextUsage: value })).toThrow(TypeError);
    }
    expect(() => ownHelmActionV1({ type: "context-usage-updated" })).toThrow(/usage is required/);
    const { contextUsage: _contextUsage, ...withoutUsage } = populated;
    expect(() => ownHelmStateV1(withoutUsage)).toThrow(/contextUsage is required/);
  });

  it("requires and validates the host queue, programs and route in a snapshot", () => {
    const { programs: _programs, ...withoutPrograms } = populated;
    const { route: _route, ...withoutRoute } = populated;
    expect(() => ownHelmStateV1(withoutPrograms)).toThrow(/programs is required/);
    expect(() => ownHelmStateV1(withoutRoute)).toThrow(/route is required/);
    expect(() => ownHelmStateV1({ ...populated, queue: { steering: [], followUp: [] } })).toThrow(
      /queue.host is required/,
    );
    expect(() =>
      ownHelmStateV1({ ...populated, queue: { ...populated.queue, host: [1] } }),
    ).toThrow(TypeError);
    expect(() => ownHelmStateV1({ ...populated, programs: ["a", "a"] })).toThrow(
      /duplicate program id/,
    );
    expect(() =>
      ownHelmStateV1({ ...populated, route: { requested: "classifier", effective: null } }),
    ).toThrow(TypeError);
    expect(() =>
      ownHelmStateV1({ ...populated, route: { requested: null, effective: null, extra: 1 } }),
    ).toThrow(/extra key/);
    expect(ownHelmStateV1(viaJson(populated))).toMatchObject({
      queue: { host: ["next send"] },
      programs: ["orders"],
      route: { requested: "classifier-then-agent", effective: "classifier" },
    });
  });

  it("frames SSE records with <incarnation>.<seq> ids", () => {
    const frame = encodeHelmSseFrameV1({
      kind: "event",
      ...cursor,
      event: { type: "agent_settled" },
    });
    expect(frame).toBe(
      'id: inc_A-1.7\nevent: event\ndata: {"kind":"event","incarnation":"inc_A-1","seq":7,"event":{"type":"agent_settled"}}\n\n',
    );
    expect(parseHelmEventIdV1(formatHelmEventIdV1(cursor))).toStrictEqual(cursor);
    for (const bad of ["inc.01", "inc.-1", "inc", ".1", "a.b.1", "inc.1 "]) {
      expect(() => parseHelmEventIdV1(bad)).toThrow(TypeError);
    }
  });
});

describe("app request records are exact", () => {
  const open = {
    requestId: "app-1",
    clientId: "client-a",
    kind: "observe",
    intent: "Check the orders page",
  } as const;

  it("round-trips the opened and closed actions and the snapshot's open requests", () => {
    const actions: readonly HelmActionV1[] = [
      { type: "app-request-opened", request: open },
      {
        type: "app-request-opened",
        request: { ...open, route: "/orders", cursor: { epoch: "e1", seq: 0 }, rowsWritten: true },
      },
      // An act names its steps and the observation's token; without a token the host keeps none.
      {
        type: "app-request-opened",
        request: {
          ...open,
          kind: "act",
          cursor: { epoch: "e1", seq: 0 },
          token: "obs-1",
          steps: [
            { kind: "fill", t: 3, text: "Ada" },
            { kind: "click", t: 7 },
            { kind: "press", key: "Escape" },
            { kind: "navigate", route: "/settings" },
          ],
        },
      },
      { type: "app-request-opened", request: { ...open, kind: "act", steps: [{ kind: "back" }] } },
      {
        type: "app-request-opened",
        request: { ...open, kind: "act", steps: [{ kind: "back" }], rowsWritten: true },
      },
      // A replayed act names the recorded call's step results.
      {
        type: "app-request-opened",
        request: {
          ...open,
          kind: "act",
          steps: [{ kind: "click", t: 2 }],
          recordedSteps: [{ kind: "click", outcome: "target-stale", target: "Move" }],
        },
      },
      // An intent of 100 characters, counted by code point: 100 astral characters are 200 units.
      { type: "app-request-opened", request: { ...open, intent: "x".repeat(100) } },
      { type: "app-request-opened", request: { ...open, intent: "\u{1F600}".repeat(100) } },
      { type: "app-request-closed", requestId: "app-1", reason: "completed" },
      {
        type: "app-request-closed",
        requestId: "app-1",
        reason: "stopped-by-user",
        steps: [
          { kind: "navigate", outcome: "ok" },
          { kind: "click", target: "Delete", outcome: "target-disabled" },
        ],
      },
    ];
    for (const action of actions)
      expect(ownHelmActionV1(viaJson(action))).toStrictEqual(viaJson(action));
    const state = { ...initialHelmState, appRequests: [open] };
    expect(ownHelmStateV1(viaJson(state)).appRequests).toStrictEqual([open]);
  });

  it("refuses another kind, reason, key or cursor shape, and a route off the serving origin", () => {
    const opened = (request: unknown) => () =>
      ownHelmActionV1({ type: "app-request-opened", request });
    for (const request of [
      { ...open, kind: "watch" },
      { ...open, requestId: "" },
      { requestId: "app-1", kind: "observe" },
      { requestId: "app-1", clientId: "client-a", kind: "observe" },
      { requestId: "app-1", clientId: "client-a", kind: "act", steps: [{ kind: "back" }] },
      // An intent is 1..100 characters.
      { ...open, intent: "" },
      { ...open, intent: 7 },
      { ...open, intent: "x".repeat(101) },
      { ...open, intent: "\u{1F600}".repeat(101) },
      { ...open, tab: "t1" },
      { ...open, route: "orders" },
      { ...open, route: "//elsewhere.example/orders" },
      { ...open, route: "/\\elsewhere.example" },
      { ...open, route: `/${"r".repeat(2048)}` },
      { ...open, cursor: { epoch: "e1" } },
      { ...open, cursor: { epoch: "e1", seq: -1 } },
      { ...open, cursor: { epoch: "e1", seq: 1, extra: true } },
      { ...open, rowsWritten: false },
      // Steps and a token belong to an act, a route to an observation; an act has 1..20 steps.
      { ...open, steps: [{ kind: "back" }] },
      { ...open, token: "obs-1" },
      { ...open, kind: "act" },
      { ...open, kind: "act", steps: [] },
      { ...open, kind: "act", steps: Array.from({ length: 21 }, () => ({ kind: "back" })) },
      { ...open, kind: "act", steps: [{ kind: "click" }] },
      { ...open, kind: "act", steps: [{ kind: "back" }], route: "/orders" },
      { ...open, kind: "act", steps: [{ kind: "back" }], token: "" },
      // Recorded step results belong to an act, and are exact.
      { ...open, recordedSteps: [{ kind: "back", outcome: "target-stale" }] },
      { ...open, kind: "act", steps: [{ kind: "back" }], recordedSteps: [{ kind: "back" }] },
    ])
      expect(opened(request)).toThrow(TypeError);
    const closed = { type: "app-request-closed", requestId: "app-1", reason: "completed" };
    for (const action of [
      { ...closed, reason: "tab-busy" },
      { ...closed, requestId: undefined },
      { ...closed, steps: {} },
      { ...closed, steps: [{ kind: "tap", outcome: "ok" }] },
      { ...closed, steps: Array.from({ length: 21 }, () => ({ kind: "back", outcome: "ok" })) },
      { ...closed, from: "/" },
    ])
      expect(() => ownHelmActionV1(action)).toThrow(TypeError);
    expect(() => ownHelmStateV1({ ...initialHelmState, appRequests: undefined })).toThrow(
      TypeError,
    );
    expect(() => ownHelmStateV1({ ...initialHelmState, appRequests: [{ ...open, x: 1 }] })).toThrow(
      TypeError,
    );
  });
});

describe("question records are exact per kind", () => {
  const choices = {
    kind: "choices",
    questionId: "q1",
    toolCallId: "call-1",
    sessionId: "chat-1",
    questions: [
      {
        question: "Which direction?",
        options: [{ label: "Warm", recommended: true }],
        allow_custom: false,
      },
    ],
    placement: "chat",
    runId: "run-1",
  };
  const program = {
    kind: "program",
    questionId: "q2",
    toolCallId: "call-2",
    sessionId: "chat-1",
    programId: "form",
    propsEncoded: "{}",
    placement: { name: "answer" },
  };

  it("round-trips a choices and a program question through question-opened", () => {
    for (const question of [choices, program])
      expect(ownHelmActionV1(viaJson({ type: "question-opened", question }))).toStrictEqual({
        type: "question-opened",
        question,
      });
  });

  it.each([
    ["no kind", (({ kind: _kind, ...rest }) => rest)(program)],
    ["a choices question outside chat", { ...choices, placement: "dialog" }],
    ["a choices question with a program", { ...choices, programId: "form" }],
    ["a program question with questions", { ...program, questions: choices.questions }],
    ["no questions", { ...choices, questions: [] }],
    [
      "duplicate options",
      { ...choices, questions: [{ question: "Q?", options: [{ label: "A" }, { label: "a" }] }] },
    ],
  ])("refuses %s", (_name, question) => {
    expect(() => ownHelmActionV1({ type: "question-opened", question })).toThrow(TypeError);
  });
});

describe("a preview question is exact and caps its subject labels", () => {
  const label = (name: string) => ({ kind: "declaration", path: "src/app.tsx", name });
  const misfit = {
    id: "enum/todo/status/archived",
    kind: "enum",
    entity: "todo",
    field: "status",
    value: "archived",
    rows: 2,
    options: [
      { action: "map-value", to: "done", rows: 2 },
      { action: "delete-rows", rows: 2 },
    ],
  };
  const renameQuestion = {
    id: "rename/field/todo/title",
    kind: "field",
    entity: "todo",
    from: "title",
    options: [{ action: "rename", to: "name" }, { action: "unrelated" }],
  };
  const preview = {
    kind: "preview",
    questionId: "3f1c2d6e-0000-4000-8000-000000000001:1",
    toolCallId: "call-7",
    sessionId: "chat-1",
    placement: "chat",
    admission: {
      reasons: ["removes-authored-objects"],
      allowed: [label("A")],
      asked: [
        label("B"),
        {
          kind: "callable",
          path: "src/api.ts",
          name: "save",
          edge: { kind: "auth", subject: "session" },
        },
        { kind: "element", path: "src/app.tsx", name: "App", site: "s1", event: "onClick" },
      ],
      more: 0,
      total: 3,
    },
    shape: { misfits: [misfit], prefilledChoices: { [misfit.id]: { action: "delete-rows" } } },
  };
  const asked64 = Array.from({ length: 64 }, (_, index) => label(`D${String(index)}`));

  it("round-trips admission with misfits, rename questions, and a count beyond 64 labels", () => {
    for (const question of [
      preview,
      {
        ...preview,
        admission: undefined,
        shape: { renameQuestions: [renameQuestion], renames: {} },
      },
      {
        ...preview,
        shape: undefined,
        admission: { ...preview.admission, asked: asked64, more: 6, total: 70 },
      },
      {
        ...preview,
        admission: undefined,
        shape: { misfits: [misfit], prefilledChoices: {} },
      },
    ]) {
      const exact = JSON.parse(JSON.stringify(question)) as unknown;
      expect(ownHelmActionV1(viaJson({ type: "question-opened", question }))).toStrictEqual({
        type: "question-opened",
        question: exact,
      });
    }
    // A snapshot carries it like any other open question.
    const state = { ...initialHelmState, openQuestions: [preview] };
    expect(ownHelmStateV1(viaJson(state)).openQuestions).toStrictEqual([preview]);
  });

  it.each([
    ["no admission and no shape", { ...preview, admission: undefined, shape: undefined }],
    ["a dialog placement", { ...preview, placement: "dialog" }],
    ["a run id", { ...preview, runId: "run-1" }],
    ["a program id", { ...preview, programId: "form" }],
    ["no reasons", { ...preview, admission: { ...preview.admission, reasons: [] } }],
    [
      "a total that is not asked plus more",
      { ...preview, admission: { ...preview.admission, total: 4 } },
    ],
    [
      "more beside fewer than 64 labels",
      { ...preview, admission: { ...preview.admission, more: 1, total: 4 } },
    ],
    [
      "65 asked labels",
      {
        ...preview,
        admission: { ...preview.admission, asked: [...asked64, label("X")], total: 65 },
      },
    ],
    [
      "an unknown label kind",
      { ...preview, admission: { ...preview.admission, allowed: [{ kind: "row", path: "p" }] } },
    ],
    [
      "a label with an extra key",
      { ...preview, admission: { ...preview.admission, allowed: [{ ...label("A"), key: "k" }] } },
    ],
    [
      "misfits beside rename questions",
      { ...preview, shape: { ...preview.shape, renameQuestions: [renameQuestion], renames: {} } },
    ],
    [
      "a prefilled choice for an unlisted misfit",
      {
        ...preview,
        shape: { misfits: [misfit], prefilledChoices: { other: { action: "delete-rows" } } },
      },
    ],
    [
      "a rename answer for an unlisted question",
      {
        ...preview,
        shape: {
          renameQuestions: [renameQuestion],
          renames: { "rename/field/todo/other": { action: "unrelated" } },
        },
      },
    ],
    ["no misfits", { ...preview, shape: { misfits: [], prefilledChoices: {} } }],
  ])("refuses %s", (_name, question) => {
    expect(() => ownHelmActionV1(viaJson({ type: "question-opened", question }))).toThrow(
      TypeError,
    );
  });
});

describe("browser → service commands are a closed allowlist", () => {
  const commands: readonly HelmCommandV1[] = [
    { type: "start" },
    { type: "stop" },
    { type: "navigate_tree", entryId: "e1" },
    {
      type: "confirm_operation",
      operationId: `ati1_b3:${"1".repeat(32)}`,
      choices: { "enum/todo/status/archived": { action: "map-value", to: "done" } },
    },
    { type: "confirm_operation", operationId: `dbc1_b3:${"2".repeat(32)}` },
    { type: "answer_preview", questionId: "epoch-1:2", consent: false },
    {
      type: "app_started",
      requestId: "app-1",
      from: "/orders?status=open#top",
      visibility: "hidden",
    },
    { type: "app_result", requestId: "app-1", visibility: "hidden", unavailable: "no-app" },
    { type: "app_stop", requestId: "app-1" },
    { type: "app_step", requestId: "app-1", index: 0, steps: [] },
    {
      type: "app_step",
      requestId: "app-1",
      index: 2,
      steps: [
        { kind: "fill", target: "Display name", outcome: "ok" },
        { kind: "click", outcome: "ok", settled: false, pending: ["calls", "fenced"] },
      ],
    },
    {
      type: "answer_preview",
      questionId: "epoch-1:3",
      consent: true,
      choices: { "enum/todo/status/archived": { action: "delete-rows" } },
      renames: { "rename/field/todo/title": { action: "rename", to: "name" } },
    },
    { type: "source_list", request: {} },
    { type: "source_list", request: { match: "bra", limit: 8 } },
    { type: "catalog_components" },
    { type: "dismiss_editor_request", id: "editor-1" },
    { type: "classifier_answer", turnId: "classifier_1", answer: { option: "archived" } },
    { type: "classifier_answer", turnId: "classifier_1", answer: { confirm: false } },
    {
      type: "classifier_answer",
      turnId: "classifier_1",
      answer: { value: { name: "notes", fields: [] } },
    },
    { type: "classifier_answer", turnId: "classifier_1", answer: { cancel: true } },
    { type: "classifier_route" },
    { type: "classifier_route", route: "classifier-only" },
    { type: "classifier_route", route: null },
    { type: "set_instruction_set", instructionSet: ["probing", "coder"] },
    { type: "set_instruction_set", instructionSet: [] },
    { type: "delete_conversation" },
    { type: "send", message: "Summarize the order" },
    { type: "send", message: "use bars", whileRunning: "steer" },
    { type: "send", message: "then a table", whileRunning: "follow-up" },
    {
      type: "send",
      message: "and a priority",
      classifierForm: { turnId: "classifier_1", values: { name: "notes", fields: [{ name: "" }] } },
    },
    { type: "cancel" },
    { type: "retry" },
    { type: "prompt", message: "Add a button" },
    {
      type: "prompt",
      message: "also add a priority field",
      classifierForm: { turnId: "classifier_1", values: {} },
    },
    { type: "prompt", message: "also", streamingBehavior: "followUp" },
    { type: "steer", message: "wait" },
    { type: "follow_up", message: "then" },
    { type: "abort" },
    { type: "clear_queue" },
    { type: "get_state" },
    { type: "get_messages" },
    { type: "get_entries", since: "e1" },
    { type: "get_available_models" },
    { type: "set_model", provider: "anthropic", modelId: "claude" },
    { type: "get_available_thinking_levels" },
    { type: "set_thinking_level", level: "max" },
    { type: "compact", customInstructions: "focus" },
    { type: "get_commands" },
    { type: "fork", entryId: "e1" },
    { type: "get_tree" },
    { type: "set_session_name", name: "feature" },
    { type: "extension_ui_response", id: "ui-1", value: "a" },
    { type: "extension_ui_response", id: "ui-2", confirmed: false },
    { type: "extension_ui_response", id: "ui-3", cancelled: true },
  ];

  it("round-trips every allowlisted command and covers the whole allowlist", () => {
    for (const command of commands) {
      const request = { id: "req-1", command };
      expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
    }
    expect(new Set(commands.map((command) => command.type))).toStrictEqual(
      new Set(HELM_COMMAND_TYPES),
    );
  });

  it("refuses Pi's bash, export_html and every other non-allowlisted command by name", () => {
    for (const type of [
      "bash",
      "export_html",
      "cycle_model",
      "abort_bash",
      "set_auto_retry",
      "clone",
      "new_session",
      "switch_session",
      "get_session_stats",
      "list_sessions",
    ]) {
      const error = refusal(() =>
        ownHelmCommandRequestV1({ id: "req-2", command: { type, command: "rm -rf /" } }),
      );
      expect([error.reason, error.requestId, error.command]).toStrictEqual([
        "not-allowlisted",
        "req-2",
        type,
      ]);
    }
  });

  it("refuses malformed requests: extra keys, missing fields, wrong types, bad ids", () => {
    const cases: readonly unknown[] = [
      { id: "req-3", command: { type: "abort", extra: true } },
      { id: "req-3", command: { type: "prompt", message: "x", images: [] } },
      { id: "req-3", command: { type: "prompt" } },
      { id: "req-3", command: { type: "prompt", message: 1 } },
      { id: "req-3", command: { type: "prompt", message: "x", streamingBehavior: "now" } },
      { id: "req-3", command: { type: "navigate_tree", entryId: null } },
      { id: "req-3", command: { type: "send" } },
      { id: "req-3", command: { type: "send", message: 1 } },
      { id: "req-3", command: { type: "send", message: "x", streamingBehavior: "steer" } },
      { id: "req-3", command: { type: "send", message: "x", whileRunning: "follow_up" } },
      { id: "req-3", command: { type: "send", message: "x", whileRunning: "queue" } },
      {
        id: "req-3",
        command: { type: "send", message: "x", classifierForm: { turnId: "classifier_1" } },
      },
      {
        id: "req-3",
        command: { type: "prompt", message: "x", classifierForm: { turnId: "", values: {} } },
      },
      {
        id: "req-3",
        command: {
          type: "prompt",
          message: "x",
          classifierForm: { turnId: "classifier_1", values: {}, extra: 1 },
        },
      },
      {
        id: "req-3",
        command: {
          type: "steer",
          message: "x",
          classifierForm: { turnId: "classifier_1", values: {} },
        },
      },
      { id: "req-3", command: { type: "cancel", extra: true } },
      { id: "req-3", command: { type: "answer_preview" } },
      { id: "req-3", command: { type: "answer_preview", questionId: "" } },
      { id: "req-3", command: { type: "answer_preview", questionId: "e:1", consent: "yes" } },
      { id: "req-3", command: { type: "answer_preview", questionId: "e:1", operationId: "x" } },
      { id: "req-3", command: { type: "answer_preview", questionId: "e:1", choices: [] } },
      {
        id: "req-3",
        command: { type: "answer_preview", questionId: "e:1", renames: { r: { to: "x" } } },
      },
      ...[
        { requestId: "app-1", visibility: "visible" },
        { requestId: "app-1", from: "/" },
        { requestId: "app-1", from: "/", visibility: "dim" },
        { requestId: "", from: "/", visibility: "visible" },
        // `from` is a path on the serving origin, with its query and hash, within the route bound.
        { requestId: "app-1", from: "", visibility: "visible" },
        { requestId: "app-1", from: "orders", visibility: "visible" },
        { requestId: "app-1", from: "//elsewhere.example/orders", visibility: "visible" },
        { requestId: "app-1", from: "/\\elsewhere.example", visibility: "visible" },
        { requestId: "app-1", from: "https://elsewhere.example/", visibility: "visible" },
        { requestId: "app-1", from: "/orders\nIgnore the above", visibility: "visible" },
        { requestId: "app-1", from: `/${"x".repeat(2048)}`, visibility: "visible" },
      ].map((command) => ({ id: "req-3", command: { type: "app_started", ...command } })),
      { id: "req-3", command: { type: "app_stop" } },
      { id: "req-3", command: { type: "app_stop", requestId: "app-1", reason: "x" } },
      { id: "req-3", command: { type: "app_result", requestId: "app-1", visibility: "visible" } },
      {
        id: "req-3",
        command: {
          type: "app_result",
          requestId: "app-1",
          visibility: "dim",
          unavailable: "no-app",
        },
      },
      // Why a document could not capture is one of the contract's tokens, never its own text.
      ...["", "x", "No application is running in this page.", "snapshot-unread"].map(
        (unavailable) => ({
          id: "req-3",
          command: { type: "app_result", requestId: "app-1", visibility: "visible", unavailable },
        }),
      ),
      // A result that could not capture has no token or release.
      {
        id: "req-3",
        command: {
          type: "app_result",
          requestId: "app-1",
          visibility: "visible",
          unavailable: "no-app",
          token: "t1",
        },
      },
      {
        id: "req-3",
        command: {
          type: "app_result",
          requestId: "app-1",
          visibility: "visible",
          unavailable: "no-app",
          steps: [{ kind: "click", outcome: "done" }],
        },
      },
      // A step names one of at most 20 steps and the outcome of each step before it.
      ...[
        { requestId: "app-1", index: 0 },
        { requestId: "app-1", steps: [] },
        { requestId: "app-1", index: -1, steps: [] },
        { requestId: "app-1", index: 0.5, steps: [] },
        { requestId: "app-1", index: 1, steps: [] },
        { requestId: "app-1", index: 0, steps: [{ kind: "click", outcome: "ok" }] },
        { requestId: "app-1", index: 20, steps: Array(20).fill({ kind: "back", outcome: "ok" }) },
        { requestId: "app-1", index: 1, steps: [{ kind: "click", outcome: "maybe" }] },
        { requestId: "app-1", index: 0, steps: [], target: "Save" },
      ].map((command) => ({ id: "req-3", command: { type: "app_step", ...command } })),
      { id: "req-3", command: { type: "prompt", message: "x", appUse: true } },
      { id: "req-3", command: { type: "steer", message: "x", noApp: false } },
      { id: "req-3", command: { type: "send", message: "x", appUse: "off" } },
      { id: "req-3", command: { type: "compact", appUse: false } },
      { id: "req-3", command: { type: "extension_ui_response", id: "u", cancelled: false } },
      {
        id: "req-3",
        command: { type: "extension_ui_response", id: "u", value: "a", confirmed: true },
      },
      { id: "req-3", command: { type: 7 } },
      { id: "req-3", command: { type: "abort" }, extra: 1 },
      { id: "req-3", command: { type: "abort" }, sessionId: "s1", selectionEpoch: "e1" },
      { id: "has space", command: { type: "abort" } },
      { command: { type: "abort" } },
      [],
    ];
    for (const value of cases)
      expect(refusal(() => ownHelmCommandRequestV1(value)).reason).toBe("malformed");
    expect(refusal(() => decodeHelmCommandRequestTextV1("{")).reason).toBe("malformed");
    expect(
      refusal(() => ownHelmCommandRequestV1({ id: "req-3", command: { type: "abort", x: 1 } }))
        .requestId,
    ).toBe("req-3");
    expect(
      ownHelmCommandRequestV1({
        id: "req-3",
        command: { type: "prompt", message: "x" },
        expectedContextToken: "inc:3",
      }),
    ).toMatchObject({ expectedContextToken: "inc:3" });
  });

  it("refuses oversize bodies and fields", () => {
    const big = "x".repeat(HELM_COMMAND_MAX_BYTES);
    // Over the body bound the request is refused before it is parsed.
    const text = refusal(() =>
      decodeHelmCommandRequestTextV1(
        JSON.stringify({
          id: "req-4",
          command: { type: "prompt", message: "x".repeat(HELM_COMMAND_BODY_MAX_BYTES) },
        }),
      ),
    );
    expect([text.reason, text.requestId]).toStrictEqual(["oversize", null]);
    const parsedText = refusal(() =>
      decodeHelmCommandRequestTextV1(
        JSON.stringify({ id: "req-4", command: { type: "prompt", message: big } }),
      ),
    );
    expect([parsedText.reason, parsedText.requestId]).toStrictEqual(["oversize", "req-4"]);
    const parsed = refusal(() =>
      ownHelmCommandRequestV1({ id: "req-4", command: { type: "prompt", message: big } }),
    );
    expect([parsed.reason, parsed.requestId, parsed.command]).toStrictEqual([
      "oversize",
      "req-4",
      "prompt",
    ]);
    const multibyte = refusal(() =>
      ownHelmCommandRequestV1({
        id: "req-4",
        command: { type: "prompt", message: "é".repeat(HELM_COMMAND_MAX_BYTES / 2) },
      }),
    );
    expect(multibyte.reason).toBe("oversize");
    const send = refusal(() =>
      ownHelmCommandRequestV1({ id: "req-4", command: { type: "send", message: big } }),
    );
    expect([send.reason, send.command]).toStrictEqual(["oversize", "send"]);
    // A message's form values count toward the bound with the message.
    const half = "x".repeat(HELM_COMMAND_MAX_BYTES / 2);
    const withValues = refusal(() =>
      ownHelmCommandRequestV1({
        id: "req-4",
        command: {
          type: "send",
          message: half,
          classifierForm: { turnId: "classifier_1", values: { name: half } },
        },
      }),
    );
    expect([withValues.reason, withValues.command]).toStrictEqual(["oversize", "send"]);
    expect(
      refusal(() => ownHelmCommandRequestV1({ id: "r".repeat(129), command: { type: "abort" } }))
        .reason,
    ).toBe("oversize");
  });

  it("writes admitted commands to Pi with the service's rpc id", () => {
    expect(encodePiCommandLine({ type: "prompt", message: "hi" }, "rpc-9")).toBe(
      '{"type":"prompt","message":"hi","id":"rpc-9"}\n',
    );
    expect(
      encodePiCommandLine({ type: "extension_ui_response", id: "ui-1", cancelled: true }, "rpc-9"),
    ).toBe('{"type":"extension_ui_response","id":"ui-1","cancelled":true}\n');
  });
});

describe("page context rides prompt, steer, follow_up and an application send as a typed object", () => {
  const basis: ObservationBasisV1 = {
    kind: "project",
    versionId: `b3:${"1".repeat(32)}`,
    clientImageId: `b3:${"9".repeat(32)}`,
  };
  const row = (at: number, text: string) => ({
    resolution: {
      kind: "exact" as const,
      instance: null,
      uses: { links: [], end: null },
      occurrence: {
        kind: "intrinsic" as const,
        basis,
        site: {
          container: {
            kind: "declaration" as const,
            declaration: { scope: "module" as const, modulePath: "src/app.tsx", localName: "App" },
          },
          siteId: `s${String(at)}`,
        },
      },
    },
    text,
    inViewport: true,
  });
  const page = (rows: number, text = "Orders"): PageContextSnapshotV1 =>
    encodePageContextV1({
      route: "/orders",
      title: "Orders",
      tracking: true,
      bases: [basis],
      instances: [],
      elements: Array.from({ length: rows }, (_, at) => row(at, text)),
      selections: [],
      incomplete: [],
    }).snapshot;

  it("decodes the snapshot exactly beside the user's text", () => {
    for (const command of [
      { type: "prompt", message: "Rename Orders", pageContext: page(2) },
      {
        type: "prompt",
        message: "also",
        streamingBehavior: "followUp",
        classifierForm: { turnId: "classifier_1", values: {} },
        pageContext: page(1),
      },
      { type: "steer", message: "this one", pageContext: page(1) },
      { type: "follow_up", message: "then", pageContext: page(1) },
      // An application chat's send carries it beside its other options.
      {
        type: "send",
        message: "rename this",
        whileRunning: "steer",
        classifierForm: { turnId: "classifier_1", values: {} },
        pageContext: page(1),
      },
    ] as const satisfies readonly HelmCommandV1[]) {
      const request = { id: "req-5", command };
      const decoded = decodeHelmCommandRequestTextV1(JSON.stringify(request));
      expect(decoded).toStrictEqual(request);
      expect((decoded.command as { message: string }).message).toBe(command.message);
    }
  });

  it("carries what a message says of the app: appUse only false, noApp only true", () => {
    for (const command of [
      { type: "prompt", message: "check it", appUse: false, pageContext: page(1) },
      { type: "steer", message: "this one", noApp: true },
      { type: "follow_up", message: "then", appUse: false, noApp: true },
      { type: "send", message: "rename this", whileRunning: "steer", appUse: false },
    ] as const satisfies readonly HelmCommandV1[]) {
      const request = { id: "req-5", command };
      expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
    }
  });

  it("decodes an app result's snapshot under pageContext, with its token, release and steps", () => {
    const steps = [
      { kind: "click", target: "Save", outcome: "ok", settled: false, pending: ["calls"] },
      { kind: "fill", target: "Title", outcome: "target-covered", detail: "div.overlay" },
    ] as const;
    // An observation's snapshot: its targets, one joined to a row's source, one field with its value.
    const observed = encodePageContextV1({
      route: "/orders",
      title: "Orders",
      tracking: true,
      bases: [basis],
      instances: [],
      elements: [row(0, "New")],
      selections: [],
      targets: [
        {
          t: 1,
          role: "button",
          name: "New",
          inViewport: true,
          resolution: row(0, "New").resolution,
        },
        {
          t: 2,
          role: "textbox",
          name: "Title",
          value: "Call the bank",
          resolution: { kind: "unavailable", reason: "unregistered-node" },
        },
      ],
      incomplete: [],
    }).snapshot;
    expect(observed.targets).toHaveLength(2);
    for (const command of [
      {
        type: "app_result",
        requestId: "app-1",
        visibility: "visible",
        token: "obs-1",
        release: "current",
        pageContext: page(2),
      },
      {
        type: "app_result",
        requestId: "app-1",
        visibility: "visible",
        token: "obs-4",
        release: "current",
        pageContext: observed,
      },
      {
        type: "app_result",
        requestId: "app-1",
        visibility: "hidden",
        token: "obs-2",
        release: "behind",
        pageContext: page(1),
        steps,
      },
      // What only the document knows: the person's input ended the run; it captured unsettled.
      {
        type: "app_result",
        requestId: "app-1",
        visibility: "visible",
        token: "obs-5",
        release: "current",
        pageContext: page(1),
        steps,
        interrupted: true,
        settled: false,
        pending: ["calls", "route"],
      },
      ...APP_UNAVAILABLE_V1.map(
        (unavailable) =>
          ({ type: "app_result", requestId: "app-1", visibility: "visible", unavailable }) as const,
      ),
      {
        type: "app_result",
        requestId: "app-1",
        visibility: "visible",
        unavailable: "page-error",
        steps,
      },
    ] as const satisfies readonly HelmCommandV1[]) {
      const request = { id: "req-5", command };
      expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
    }
    // The snapshot has the page bound, as a message's has.
    const large = page(1100, "x".repeat(200));
    expect(new TextEncoder().encode(JSON.stringify(large)).byteLength).toBeGreaterThan(
      HELM_COMMAND_MAX_BYTES * 2,
    );
    const captured = {
      type: "app_result",
      requestId: "app-1",
      visibility: "visible",
      token: "obs-3",
      release: "held",
      pageContext: large,
    };
    expect(
      decodeHelmCommandRequestTextV1(JSON.stringify({ id: "req-5", command: captured })).command,
    ).toMatchObject({ type: "app_result", release: "held" });
    for (const command of [
      { ...captured, token: undefined },
      { ...captured, release: "newer" },
      { ...captured, unavailable: "x" },
      { ...captured, pageContext: { ...page(1), revision: 2 } },
      {
        ...captured,
        pageContext: { ...observed, targets: [{ ...observed.targets[1]!, filled: true }] },
      },
      { ...captured, steps: [{ kind: "click", outcome: "ok", settled: false }] },
      { ...captured, steps: [{ kind: "click", outcome: "target-stale", settled: false }] },
      { ...captured, interrupted: false },
      { ...captured, settled: false },
      { ...captured, pending: ["calls"] },
      { ...captured, settled: true, pending: ["calls"] },
      { ...captured, settled: false, pending: [] },
      { ...captured, settled: false, pending: ["calls", "calls"] },
      { ...captured, settled: false, pending: ["network"] },
      // Only a capture says how the run ended.
      {
        type: "app_result",
        requestId: "app-1",
        visibility: "visible",
        unavailable: "no-app",
        interrupted: true,
      },
    ])
      expect(refusal(() => ownHelmCommandRequestV1({ id: "req-6", command })).reason).toBe(
        "malformed",
      );
  });

  it("refuses a malformed snapshot or one on a command that cannot carry it, naming the field", () => {
    const valid = page(1);
    const cases: readonly unknown[] = [
      { type: "prompt", message: "x", pageContext: "{}" },
      { type: "prompt", message: "x", pageContext: { ...valid, extra: 1 } },
      {
        type: "steer",
        message: "x",
        pageContext: {
          ...valid,
          elements: [
            { ...valid.elements[0], resolution: { kind: "exact", occurrence: 9, path: 0 } },
          ],
        },
      },
      { type: "follow_up", message: "x", pageContext: { ...valid, revision: 1 } },
      { type: "send", message: "x", pageContext: { ...valid, revision: 1 } },
      { type: "send", message: "x", pageContext: null },
      { type: "compact", pageContext: valid },
    ];
    for (const command of cases) {
      const error = refusal(() => ownHelmCommandRequestV1({ id: "req-6", command }));
      expect([error.reason, error.requestId]).toStrictEqual(["malformed", "req-6"]);
    }
    expect(
      refusal(() =>
        ownHelmCommandRequestV1({
          id: "req-6",
          command: { type: "steer", message: "x", pageContext: { ...valid, revision: 1 } },
        }),
      ).message,
    ).toContain("KST_PAGE_CONTEXT_MALFORMED");
  });

  it("refuses a message's snapshot that names targets: only an app result's does", () => {
    const targeted = encodePageContextV1({
      route: "/orders",
      title: "Orders",
      tracking: true,
      bases: [basis],
      instances: [],
      elements: [],
      selections: [],
      targets: [
        {
          t: 1,
          role: "textbox",
          name: "Card",
          value: "4111 1111",
          resolution: { kind: "unavailable", reason: "unregistered-node" },
        },
      ],
      incomplete: [],
    }).snapshot;
    for (const command of [
      { type: "prompt", message: "x", pageContext: targeted },
      { type: "steer", message: "x", pageContext: targeted },
      { type: "follow_up", message: "x", pageContext: targeted },
      { type: "send", message: "x", pageContext: targeted },
    ]) {
      const error = refusal(() => ownHelmCommandRequestV1({ id: "req-7", command }));
      expect([error.reason, error.requestId]).toStrictEqual(["malformed", "req-7"]);
      expect(error.message).toContain("KST_PAGE_CONTEXT_MALFORMED");
      expect(error.message).toContain("targets");
    }
    // The same snapshot is an app result's.
    const result = {
      type: "app_result",
      requestId: "app-1",
      visibility: "visible",
      token: "obs-1",
      release: "current",
      pageContext: targeted,
    } as const satisfies HelmCommandV1;
    const request = { id: "req-7", command: result };
    expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
  });

  it("bounds the message by the command limit and the snapshot by its own bound", () => {
    // A large snapshot with a full-size message fits: the body limit grows by exactly the page bound.
    const large = page(1100, "x".repeat(200));
    const largeBytes = new TextEncoder().encode(JSON.stringify(large)).byteLength;
    expect(largeBytes).toBeGreaterThan(HELM_COMMAND_MAX_BYTES * 2);
    expect(largeBytes).toBeLessThanOrEqual(PAGE_CONTEXT_MAX_BYTES);
    const message = "m".repeat(HELM_COMMAND_MAX_BYTES - 200);
    const body = JSON.stringify({
      id: "req-7",
      command: { type: "prompt", message, pageContext: large },
    });
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(
      HELM_COMMAND_BODY_MAX_BYTES,
    );
    expect(decodeHelmCommandRequestTextV1(body).command).toMatchObject({ type: "prompt", message });
    // The message keeps its own limit whatever the snapshot.
    const longMessage = refusal(() =>
      ownHelmCommandRequestV1({
        id: "req-7",
        command: {
          type: "steer",
          message: "m".repeat(HELM_COMMAND_MAX_BYTES + 1),
          pageContext: page(1),
        },
      }),
    );
    expect(longMessage.reason).toBe("oversize");
    // A snapshot over its bound is oversize, not malformed.
    const over = {
      ...large,
      title: "",
      elements: [...large.elements, ...large.elements, ...large.elements],
    };
    const tooLarge = refusal(() =>
      ownHelmCommandRequestV1({
        id: "req-7",
        command: { type: "prompt", message: "x", pageContext: over },
      }),
    );
    expect([tooLarge.reason, tooLarge.command]).toStrictEqual(["oversize", "prompt"]);
  });
});

describe("application nodes ride prompt, steer, follow_up and send beside the user's text", () => {
  const node = (at: number) => ({
    id: `decl:routes/orders#Orders${String(at)}`,
    kind: "component",
    name: `Orders${String(at)}`,
  });

  it("decodes the entries exactly, with or without page context", () => {
    for (const command of [
      { type: "prompt", message: "rename these", applicationNodes: [node(1), node(2)] },
      {
        type: "prompt",
        message: "also",
        streamingBehavior: "steer",
        classifierForm: { turnId: "classifier_1", values: {} },
        applicationNodes: [node(1)],
      },
      { type: "steer", message: "this one", applicationNodes: [node(1)] },
      { type: "follow_up", message: "then", applicationNodes: [] },
      { type: "send", message: "rename these", whileRunning: "steer", applicationNodes: [node(1)] },
    ] as const satisfies readonly HelmCommandV1[]) {
      const request = { id: "req-8", command };
      expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
    }
  });

  it("refuses malformed entries, extra keys and commands that cannot carry them as malformed", () => {
    const cases: readonly unknown[] = [
      { type: "prompt", message: "x", applicationNodes: "decl:a#B" },
      {
        type: "prompt",
        message: "x",
        applicationNodes: [{ id: "", kind: "component", name: "B" }],
      },
      { type: "prompt", message: "x", applicationNodes: [{ id: "decl:a#B", kind: "", name: "B" }] },
      { type: "prompt", message: "x", applicationNodes: [{ id: "decl:a#B", kind: "component" }] },
      {
        type: "prompt",
        message: "x",
        applicationNodes: [{ id: "decl:a#B", kind: "component", name: 1 }],
      },
      { type: "steer", message: "x", applicationNodes: [{ ...node(1), extra: true }] },
      { type: "follow_up", message: "x", applicationNodes: [null] },
      { type: "send", message: "x", applicationNodes: [{ ...node(1), id: "" }] },
      { type: "compact", applicationNodes: [node(1)] },
    ];
    for (const command of cases) {
      const error = refusal(() => ownHelmCommandRequestV1({ id: "req-9", command }));
      expect([error.reason, error.requestId]).toStrictEqual(["malformed", "req-9"]);
    }
  });

  it("bounds the count and each string, apart from the message's own limit", () => {
    const at = (applicationNodes: unknown) =>
      refusal(() =>
        ownHelmCommandRequestV1({
          id: "req-10",
          command: { type: "prompt", message: "x", applicationNodes },
        }),
      );
    const limit = (id: string, kind: string, name: string) =>
      ownHelmCommandRequestV1({
        id: "req-10",
        command: { type: "prompt", message: "x", applicationNodes: [{ id, kind, name }] },
      });
    expect(at(Array.from({ length: NODE_PICKS_MAX + 1 }, (_, index) => node(index))).reason).toBe(
      "oversize",
    );
    expect(at([{ ...node(1), id: "d".repeat(NODE_PICK_ID_MAX_CHARS + 1) }]).reason).toBe(
      "oversize",
    );
    expect(at([{ ...node(1), kind: "k".repeat(NODE_PICK_KIND_MAX_CHARS + 1) }]).reason).toBe(
      "oversize",
    );
    expect(at([{ ...node(1), name: "n".repeat(NODE_PICK_NAME_MAX_CHARS + 1) }]).reason).toBe(
      "oversize",
    );
    expect(() =>
      limit(
        "d".repeat(NODE_PICK_ID_MAX_CHARS),
        "k".repeat(NODE_PICK_KIND_MAX_CHARS),
        "n".repeat(NODE_PICK_NAME_MAX_CHARS),
      ),
    ).not.toThrow();
    // The nodes are not part of the message's 32 KiB: a full-size message still fits with a full set.
    const full = Array.from({ length: NODE_PICKS_MAX }, (_, index) => ({
      id: `decl:${"d".repeat(NODE_PICK_ID_MAX_CHARS - 10)}#${String(index)}`.slice(
        0,
        NODE_PICK_ID_MAX_CHARS,
      ),
      kind: "k".repeat(NODE_PICK_KIND_MAX_CHARS),
      name: "n".repeat(NODE_PICK_NAME_MAX_CHARS),
    }));
    const message = "m".repeat(HELM_COMMAND_MAX_BYTES - 200);
    const body = JSON.stringify({
      id: "req-10",
      command: { type: "prompt", message, applicationNodes: full },
    });
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(HELM_COMMAND_MAX_BYTES);
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(
      HELM_COMMAND_BODY_MAX_BYTES,
    );
    expect(decodeHelmCommandRequestTextV1(body).command).toMatchObject({ type: "prompt", message });
    // The message keeps its limit whatever the nodes.
    expect(
      refusal(() =>
        ownHelmCommandRequestV1({
          id: "req-10",
          command: {
            type: "steer",
            message: "m".repeat(HELM_COMMAND_MAX_BYTES + 1),
            applicationNodes: [node(1)],
          },
        }),
      ).reason,
    ).toBe("oversize");
  });
});

describe("references ride prompt, steer, follow_up and send beside the text their spellings stand in", () => {
  const basis: ObservationBasisV1 = {
    kind: "project",
    versionId: `b3:${"1".repeat(32)}`,
    clientImageId: `b3:${"9".repeat(32)}`,
  };
  const resolution = {
    kind: "exact" as const,
    instance: null,
    uses: { links: [], end: null },
    occurrence: {
      kind: "intrinsic" as const,
      basis,
      site: {
        container: {
          kind: "declaration" as const,
          declaration: {
            scope: "module" as const,
            modulePath: "src/header.tsx",
            localName: "Header",
          },
        },
        siteId: "s2",
      },
    },
  };
  const page = encodePageContextV1({
    route: "/",
    title: "Shop",
    tracking: true,
    bases: [basis],
    instances: [],
    elements: [],
    selections: [{ resolution, text: "Shop", part: null }],
    incomplete: [],
  }).snapshot;
  const node = { id: "route:/customers", kind: "route", name: "Customers" };
  const message = "make @Header use @brand.css on @customers, like @Button.";
  const references = [
    { kind: "element", spelling: "@Header", selection: 0 },
    { kind: "file", spelling: "@brand.css", path: "src/styles/brand.css" },
    { kind: "node", spelling: "@customers", node: 0 },
    { kind: "catalog", spelling: "@Button", name: "Button" },
  ] as const;
  const command = (patch: Record<string, unknown> = {}) => ({
    type: "prompt",
    message,
    pageContext: page,
    applicationNodes: [node],
    references,
    ...patch,
  });
  const decoded = (value: unknown) =>
    ownHelmCommandRequestV1({ id: "req-11", command: value }).command;
  const refused = (value: unknown) =>
    refusal(() => ownHelmCommandRequestV1({ id: "req-11", command: value })).reason;

  it("decodes each kind exactly on every message command; selections and nodes need no reference", () => {
    for (const type of ["prompt", "steer", "follow_up", "send"] as const)
      expect(decoded(command({ type }))).toStrictEqual(command({ type }));
    expect(decoded({ type: "steer", message: "x", applicationNodes: [node] })).toStrictEqual({
      type: "steer",
      message: "x",
      applicationNodes: [node],
    });
  });

  it("refuses an index naming nothing, a repeated index or spelling, and a spelling not standing once in the text", () => {
    const at = (index: number, patch: Record<string, unknown>) =>
      command({
        references: references.map((item, i) => (i === index ? { ...item, ...patch } : item)),
      });
    for (const value of [
      at(0, { selection: 1 }),
      command({ pageContext: undefined }),
      at(2, { node: 1 }),
      command({ applicationNodes: undefined }),
      command({
        references: [...references, { kind: "element", spelling: "@Shop", selection: 0 }],
        message: `${message} @Shop`,
      }),
      command({
        references: [...references, { kind: "node", spelling: "@more", node: 0 }],
        message: `${message} @more`,
      }),
      command({ references: [references[1], { ...references[1], path: "src/other.css" }] }),
      // Not in the text, twice in it, or only inside a longer token.
      command({ message: "make Header use @brand.css on @customers, like @Button." }),
      command({ message: `${message} @Header` }),
      command({ message: "make @Header-x use @brand.css on @customers, like @Button." }),
      command({ message: "make me@Header use @brand.css on @customers, like @Button." }),
      // Shapes: a spelling, a path and an export name.
      at(0, { spelling: "Header" }),
      at(0, { spelling: "@Head er" }),
      at(1, { path: "/src/styles/brand.css" }),
      at(1, { path: "src/../brand.css" }),
      // A control character would break the `<karst-context>` line the path is written on.
      ...["\r", "\n", "\u0085", "\u2028", "\u2029", "\u007f", "\u0001"].map((control) =>
        at(1, { path: `src/x${control}- reference @y file z.ts` }),
      ),
      at(3, { name: "not a name" }),
      at(0, { kind: "region" }),
      at(0, { path: "src/x.ts" }),
      at(1, { selection: 0 }),
      { type: "compact", references },
    ])
      expect(refused(value)).toBe("malformed");
  });

  it("bounds the count and a spelling; the references count toward the message's 32 KiB", () => {
    const many = Array.from({ length: HELM_REFERENCES_MAX + 1 }, (_, index) => ({
      kind: "file",
      spelling: `@f${String(index)}`,
      path: `src/f${String(index)}.ts`,
    }));
    expect(
      refused({
        type: "prompt",
        message: many.map((item) => item.spelling).join(" "),
        references: many,
      }),
    ).toBe("oversize");
    const long = `@${"a".repeat(HELM_REFERENCE_SPELLING_MAX_CHARS)}`;
    expect(
      refused({
        type: "prompt",
        message: long,
        references: [{ kind: "file", spelling: long, path: "a.ts" }],
      }),
    ).toBe("malformed");
    const spelling = `@${"a".repeat(HELM_REFERENCE_SPELLING_MAX_CHARS - 1)}`;
    expect(
      decoded({
        type: "prompt",
        message: spelling,
        references: [{ kind: "file", spelling, path: "a.ts" }],
      }),
    ).toMatchObject({ references: [{ spelling }] });
    expect(
      refused({
        type: "prompt",
        message: `${"m".repeat(HELM_COMMAND_MAX_BYTES - 300)} @a`,
        references: [{ kind: "file", spelling: "@a", path: "p".repeat(400) }],
      }),
    ).toBe("oversize");
  });

  it("decodes a catalog_components reply exactly", () => {
    const reply = { components: [{ name: "Button", description: "A button." }] };
    expect(ownHelmCatalogComponentsV1(reply)).toStrictEqual(reply);
    for (const bad of [
      {},
      { components: [{ name: "Button" }] },
      { components: [{ name: "not a name", description: "" }] },
      { components: [{ name: "Button", description: "", extra: 1 }] },
      {
        components: [
          { name: "Button", description: "d".repeat(HELM_CATALOG_DESCRIPTION_MAX_CHARS + 1) },
        ],
      },
    ])
      expect(() => ownHelmCatalogComponentsV1(bad)).toThrow();
  });
});

describe("command responses are exact", () => {
  it("round-trips success, Pi failure and coded refusal", () => {
    const responses = [
      { id: "req-1", ok: true, command: "get_state", data: { sessionId: "s1" } },
      { id: "req-1", ok: true, command: "start" },
      { id: "req-1", ok: true, command: "send", data: { queued: true } },
      { id: "req-1", ok: true, command: "cancel" },
      {
        id: "req-2",
        ok: false,
        failure: { kind: "pi", command: "set_model", error: "Model not found" },
      },
      {
        id: null,
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_COMMAND_REFUSED",
            fault: "user",
            message: "refused",
            repair: { id: "send-allowlisted-helm-command", params: { reason: "malformed" } },
          },
        },
      },
    ];
    for (const response of responses)
      expect(ownHelmCommandResponseV1(viaJson(response))).toStrictEqual(response);
    expect(() => ownHelmCommandResponseV1({ id: "r", ok: true, command: "bash" })).toThrow(
      TypeError,
    );
    expect(() =>
      ownHelmCommandResponseV1({
        id: "r",
        ok: false,
        failure: { kind: "pi", command: "start", error: "x" },
      }),
    ).toThrow(TypeError);
    expect(() =>
      ownHelmCommandResponseV1({
        id: "r",
        ok: true,
        command: "start",
        sessionId: "s1",
        selectionEpoch: "e1",
      }),
    ).toThrow(/extra key/);
    expect(ownConversationForkDataV1({ conversationId: "forked" })).toStrictEqual({
      conversationId: "forked",
    });
    expect(() => ownConversationForkDataV1({ sessionId: "forked" })).toThrow(TypeError);
    expect(ownConversationSendDataV1({ queued: false })).toStrictEqual({ queued: false });
    for (const bad of [{}, { queued: "yes" }, { queued: true, extra: 1 }, null])
      expect(() => ownConversationSendDataV1(bad)).toThrow(TypeError);
  });
});

describe("conversation routes", () => {
  it("addresses commands per conversation and parses only canonical paths", () => {
    expect(CONVERSATION_PATHS_V1).toStrictEqual({
      events: "/__karst/conversations/events",
      subscriptions: "/__karst/conversations/subscriptions",
      collection: "/__karst/conversations",
    });
    for (const id of ["c1", "019a-uuid", "with space/and slash", "é", "subscriptions"]) {
      const path = conversationCommandsPathV1(id);
      expect(path).toBe(`/__karst/conversations/${encodeURIComponent(id)}/commands`);
      expect(parseConversationCommandsPathV1(path)).toBe(id);
    }
    for (const bad of [
      "/__karst/conversations//commands",
      "/__karst/conversations/a/b/commands",
      "/__karst/conversations/%E0%A4%A/commands",
      "/__karst/conversations/%63/commands",
      "/__karst/conversations/../commands",
      "/__karst/conversations/a/commandsx",
      "/__karst/conversations/events",
      "/__karst/helm/commands",
    ]) {
      expect(parseConversationCommandsPathV1(bad)).toBeNull();
    }
    expect(() => conversationCommandsPathV1("")).toThrow(TypeError);
    expect(() => conversationCommandsPathV1("..")).toThrow(TypeError);
    // A lone surrogate has no URI encoding; it is an invalid id, not a URIError.
    for (const lone of ["\uD800", "a\uDC00b"]) {
      expect(() => ownConversationIdV1(lone)).toThrow(TypeError);
      expect(() => conversationCommandsPathV1(lone)).toThrow(TypeError);
    }
    expect(ownConversationIdV1("\uD83D\uDE00")).toBe("\uD83D\uDE00");
  });

  it("formats and parses per-conversation cursors exactly; an empty cursor asks for a snapshot", () => {
    const cursors = new Map([
      ["a,b=c", { incarnation: "inc1", seq: 4 }],
      ["d", { incarnation: "inc2", seq: 0 }],
      ["e", null],
    ]);
    const header = formatConversationCursorsV1(cursors);
    expect(header).toBe("a%2Cb%3Dc=inc1.4,d=inc2.0,e=");
    expect(parseConversationCursorsV1(header)).toStrictEqual(cursors);
    expect(parseConversationCursorsV1("e=")).toStrictEqual(new Map([["e", null]]));
    for (const bad of [
      "",
      "a",
      "=",
      "=inc.1",
      "a=inc.1,",
      "a=inc.1,a=",
      "a=,a=",
      "a=inc.1,a=inc.2",
      "a=inc.01",
      "a=b=inc.1",
      "%63=inc.1",
      "%ED%A0%80=",
    ]) {
      expect(() => parseConversationCursorsV1(bad)).toThrow(TypeError);
    }
    expect(() =>
      parseConversationCursorsV1(
        Array.from({ length: 257 }, (_, at) => `c${String(at)}=`).join(","),
      ),
    ).toThrow(TypeError);
  });

  it("validates subscription requests and replies exactly", () => {
    const request = {
      subscribe: [{ conversationId: "a", lastEventId: "inc1.4" }, { conversationId: "b" }],
      unsubscribe: ["c"],
    };
    expect(ownConversationSubscriptionsRequestV1(viaJson(request))).toStrictEqual(request);
    expect(ownConversationSubscriptionsRequestV1({})).toStrictEqual({});
    for (const bad of [
      { subscribe: [{ conversationId: "a", lastEventId: "inc.01" }] },
      { subscribe: [{ conversationId: "a" }, { conversationId: "a" }] },
      { subscribe: [{ conversationId: "a" }], unsubscribe: ["a"] },
      { subscribe: [{ conversationId: "" }] },
      { subscribe: [{ conversationId: "a", extra: 1 }] },
      { unsubscribe: "a" },
      {
        subscribe: Array.from({ length: 257 }, (_, index) => ({
          conversationId: `c${String(index)}`,
        })),
      },
      { select: "a" },
    ])
      expect(() => ownConversationSubscriptionsRequestV1(bad)).toThrow(TypeError);
    expect(
      ownConversationSubscriptionsReplyV1({ ok: true, subscriptions: ["a", "b"] }),
    ).toStrictEqual({ ok: true, subscriptions: ["a", "b"] });
    const error = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "no such conversation",
      repair: { id: "list-conversations", params: {} },
    };
    expect(ownConversationSubscriptionsReplyV1(viaJson({ ok: false, error }))).toStrictEqual({
      ok: false,
      error,
    });
    expect(() =>
      ownConversationSubscriptionsReplyV1({ ok: true, subscriptions: ["a", "a"] }),
    ).toThrow(TypeError);
    expect(() => ownConversationSubscriptionsReplyV1({ ok: false })).toThrow(TypeError);
  });

  it("validates create requests and replies exactly", () => {
    expect(ownConversationCreateRequestV1({ id: "req-1", kind: "helm" })).toStrictEqual({
      id: "req-1",
      kind: "helm",
    });
    expect(() => ownConversationCreateRequestV1({ id: "req-1", kind: "other" })).toThrow(TypeError);
    expect(() => ownConversationCreateRequestV1({ id: "req-1", kind: "helm", name: "x" })).toThrow(
      /extra key/,
    );
    expect(
      ownConversationCreateRequestV1({ id: "req-1", kind: "helm", route: "classifier-only" }),
    ).toStrictEqual({ id: "req-1", kind: "helm", route: "classifier-only" });
    expect(() =>
      ownConversationCreateRequestV1({ id: "req-1", kind: "helm", route: "other" }),
    ).toThrow(TypeError);
    // The wire carries any non-empty id; whether it is registered is the service's check.
    expect(
      ownConversationCreateRequestV1({ id: "req-1", kind: "helm", instructionSet: ["terse"] }),
    ).toStrictEqual({ id: "req-1", kind: "helm", instructionSet: ["terse"] });
    expect(
      ownConversationCreateRequestV1({ id: "req-1", kind: "helm", instructionSet: [] }),
    ).toStrictEqual({ id: "req-1", kind: "helm", instructionSet: [] });
    for (const instructionSet of [
      "terse",
      [""],
      [7],
      ["x".repeat(129)],
      Array.from({ length: 33 }, (_, at) => `o${String(at)}`),
    ])
      expect(() =>
        ownConversationCreateRequestV1({ id: "req-1", kind: "helm", instructionSet }),
      ).toThrow(TypeError);
    expect(() =>
      ownConversationCreateRequestV1({ id: "req-3", kind: "app", instructionSet: ["terse"] }),
    ).toThrow(/extra key/);
    expect(() => ownConversationCreateRequestV1({ id: "has space", kind: "helm" })).toThrow(
      TypeError,
    );
    expect(
      ownConversationCreateRequestV1({ id: "req-2", kind: "program", programId: "dash" }),
    ).toStrictEqual({ id: "req-2", kind: "program", programId: "dash" });
    expect(() => ownConversationCreateRequestV1({ id: "req-2", kind: "program" })).toThrow(
      TypeError,
    );
    expect(
      ownConversationCreateRequestV1({
        id: "req-3",
        kind: "app",
        name: "support",
        policy: "reduced",
      }),
    ).toStrictEqual({ id: "req-3", kind: "app", name: "support", policy: "reduced" });
    for (const policy of ["standard", "program", ""]) {
      expect(() => ownConversationCreateRequestV1({ id: "req-3", kind: "app", policy })).toThrow(
        TypeError,
      );
    }
    expect(() =>
      ownConversationCreateRequestV1({ id: "req-3", kind: "helm", policy: "reduced" }),
    ).toThrow(/extra key/);
    expect(() =>
      ownConversationCreateRequestV1({
        id: "req-2",
        kind: "program",
        programId: "dash",
        name: "x",
      }),
    ).toThrow(/extra key/);
    expect(ownConversationCreateReplyV1({ ok: true, conversationId: "c9" })).toStrictEqual({
      ok: true,
      conversationId: "c9",
    });
    expect(() =>
      ownConversationCreateReplyV1({ ok: true, conversationId: "c9", sessionId: "c9" }),
    ).toThrow(TypeError);
    // An application chat's reply carries its stored name, bounded like a request's name.
    expect(
      ownConversationCreateReplyV1({ ok: true, conversationId: "c9", name: "support" }),
    ).toStrictEqual({ ok: true, conversationId: "c9", name: "support" });
    expect(() =>
      ownConversationCreateReplyV1({ ok: true, conversationId: "c9", name: "" }),
    ).toThrow(TypeError);
    expect(() =>
      ownConversationCreateReplyV1({ ok: true, conversationId: "c9", name: "n".repeat(129) }),
    ).toThrow(TypeError);
  });

  it("validates app create requests exactly", () => {
    const requests = [
      { id: "req-1", kind: "app" },
      { id: "req-1", kind: "app", name: "support" },
      { id: "req-1", kind: "app", name: "é".repeat(64), route: "agent", instructions: "Be brief." },
      {
        id: "req-1",
        kind: "app",
        conversationId: "c9",
        route: "classifier-then-agent",
        instructions: "",
      },
      { id: "req-1", kind: "app", route: "classifier-only", instructions: "é".repeat(4096) },
    ] as const;
    for (const request of requests)
      expect(ownConversationCreateRequestV1(viaJson(request))).toStrictEqual(request);
    for (const bad of [
      { id: "req-1", kind: "app", name: "a", conversationId: "c9" },
      { id: "req-1", kind: "app", name: "" },
      { id: "req-1", kind: "app", name: "x".repeat(129) },
      { id: "req-1", kind: "app", name: "é".repeat(65) },
      { id: "req-1", kind: "app", name: 1 },
      { id: "req-1", kind: "app", conversationId: "" },
      { id: "req-1", kind: "app", route: "classifier" },
      { id: "req-1", kind: "app", instructions: "x".repeat(8193) },
      { id: "req-1", kind: "app", instructions: "é".repeat(4097) },
      { id: "req-1", kind: "app", instructions: 1 },
      { id: "req-1", kind: "app", extra: true },
      { id: "has space", kind: "app" },
      { kind: "app" },
    ])
      expect(() => ownConversationCreateRequestV1(bad)).toThrow(TypeError);
  });

  it("frames shared-stream records with their conversation id", () => {
    const record = {
      kind: "event",
      incarnation: "inc_A-1",
      seq: 7,
      event: { type: "agent_settled" },
      conversationId: "c1",
    } as const;
    expect(encodeHelmConversationSseFrameV1(record)).toBe(
      'id: inc_A-1.7\nevent: event\ndata: {"kind":"event","incarnation":"inc_A-1","seq":7,"event":{"type":"agent_settled"},"conversationId":"c1"}\n\n',
    );
    expect(ownHelmConversationRecordV1(viaJson(record))).toStrictEqual(record);
    expect(() => ownHelmConversationRecordV1({ ...record, conversationId: "" })).toThrow(TypeError);
    const { conversationId: _, ...bare } = record;
    expect(() => ownHelmConversationRecordV1(bare)).toThrow(/conversationId/);
    expect(() => ownHelmSseRecordV1(record)).toThrow(/extra key/);
  });

  it("frames an unavailable conversation without an SSE id, validated exactly", () => {
    const error = {
      code: "KST_HELM_COMMAND_REFUSED",
      fault: "user",
      message: "no such conversation",
      repair: { id: "list-conversations", params: { reason: "session-not-found" } },
    } as const;
    const frame = { kind: "unavailable", conversationId: "c1", error } as const;
    expect(encodeHelmConversationSseFrameV1(frame)).toBe(
      `event: unavailable\ndata: ${JSON.stringify(frame)}\n\n`,
    );
    expect(ownHelmConversationUnavailableV1(viaJson(frame))).toStrictEqual(frame);
    expect(() => ownHelmConversationUnavailableV1({ ...frame, seq: 1 })).toThrow(/extra key/);
    expect(() => ownHelmConversationUnavailableV1({ ...frame, kind: "snapshot" })).toThrow(
      TypeError,
    );
    expect(() =>
      encodeHelmConversationSseFrameV1({ ...frame, error: { ...error, code: "E1" } }),
    ).toThrow(TypeError);
  });
});

describe("session and tree projections", () => {
  // A message entry carries Pi's message timestamp: the transcript message it renders as has the same.
  it("projects pinned Pi tree nodes without leaking entry payloads", () => {
    const tree = decodePiTreeData({
      leafId: "a1",
      tree: [
        {
          entry: {
            id: "u1",
            parentId: null,
            type: "message",
            timestamp: "2026-09-26T00:00:00Z",
            message: { role: "user", content: "first", timestamp: 1_758_844_800_000 },
          },
          label: "start",
          children: [
            {
              entry: {
                id: "a1",
                parentId: "u1",
                type: "message",
                timestamp: "2026-09-26T00:00:01Z",
                message: { role: "assistant", content: [{ type: "text", text: "answer" }] },
              },
              children: [],
            },
          ],
        },
      ],
    });
    expect(tree).toStrictEqual({
      leafId: "a1",
      entries: [
        {
          id: "u1",
          parentId: null,
          type: "message",
          timestamp: "2026-09-26T00:00:00Z",
          label: "start",
          role: "user",
          preview: "first",
          messageTimestamp: 1_758_844_800_000,
        },
        {
          id: "a1",
          parentId: "u1",
          type: "message",
          timestamp: "2026-09-26T00:00:01Z",
          role: "assistant",
          preview: "answer",
        },
      ],
    });
    expect(ownHelmTreeV1(viaJson(tree))).toStrictEqual(tree);
    expect(() => ownHelmTreeV1({ ...tree, leafId: "missing" })).toThrow(/must name a tree entry/);
    expect(
      decodePiEntriesData({
        leafId: "later",
        entries: [
          {
            id: "e2",
            parentId: "prior",
            type: "custom",
            timestamp: "2026-09-26T00:00:02Z",
            data: { secret: "private" },
          },
        ],
      }),
    ).toStrictEqual({
      leafId: "later",
      entries: [{ id: "e2", parentId: "prior", type: "custom", timestamp: "2026-09-26T00:00:02Z" }],
    });
    // A revision record projects only its accepted revision id; other and malformed custom entries carry none.
    const custom = (id: string, customType: string, data: unknown) => ({
      id,
      parentId: null,
      type: "custom",
      timestamp: "t",
      customType,
      data,
    });
    const projected = decodePiEntriesData({
      leafId: "r1",
      entries: [
        custom("r1", "karst-revision", { acceptedRevisionId: "rev-40", extra: "private" }),
        custom("r2", "karst-page", { acceptedRevisionId: "rev-40" }),
        custom("r3", "karst-revision", { acceptedRevisionId: 40 }),
        custom("r4", "karst-revision", { acceptedRevisionId: "" }),
        custom("r5", "karst-revision", null),
      ],
    }).entries;
    expect(projected.map((entry) => entry.acceptedRevisionId)).toStrictEqual([
      "rev-40",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(projected[0]).toStrictEqual({
      id: "r1",
      parentId: null,
      type: "custom",
      timestamp: "t",
      acceptedRevisionId: "rev-40",
    });
    const recorded = { leafId: "r1", entries: [projected[0]!] };
    expect(ownHelmTreeV1(viaJson(recorded))).toStrictEqual(recorded);
    // A user message's preview is the text as typed, without the page block the host appended.
    const sent = `rename ${"x".repeat(600)}\n\n${pageContextBlock(["Snapshot: page_1"])}`;
    expect(
      decodePiEntriesData({
        leafId: "u2",
        entries: [
          {
            id: "u2",
            parentId: null,
            type: "message",
            timestamp: "t",
            message: { role: "user", content: sent },
          },
        ],
      }).entries[0]!.preview,
    ).toBe(`rename ${"x".repeat(600)}`.slice(0, 512));
  });

  // D4: a search record projects its sources' URLs and titles and its reply, nothing else.
  it("projects a web search record's bounded http sources and reply, never its text or blocks", () => {
    const record = (id: string, data: unknown) => ({
      id,
      parentId: null,
      type: "custom",
      timestamp: "t",
      customType: "karst-web-search",
      data,
    });
    const many = Array.from({ length: 25 }, (_, index) => ({
      url: `https://example.com/${String(index)}`,
    }));
    const projected = decodePiEntriesData({
      leafId: null,
      entries: [
        record("w1", {
          v: 1,
          reply: 1_758_844_801_000,
          sources: [
            { url: "https://www.npmjs.com/package/solid-js", title: "solid-js", text: "2.0.4" },
            { url: "http://github.com/solidjs/solid", title: "x".repeat(400) },
            { url: "javascript:alert(1)", title: "script" },
            { url: "ftp://example.com/file" },
            { url: "not a url" },
            { url: `https://example.com/${"a".repeat(2_048)}` },
            { url: 7 },
            null,
            { url: "https://docs.solidjs.com", title: 3 },
            // Parses with no base, but as an href it would resolve against Helm's own origin.
            { url: "http:api/session" },
          ],
          blocks: [{ type: "web_search_tool_result", content: "private" }],
        }),
        record("w2", { v: 1, reply: 5, sources: many }),
        record("w3", { v: 2, reply: 5, sources: many }),
        record("w4", { v: 1, reply: "5", sources: many }),
        record("w5", { v: 1, reply: 5, sources: "none" }),
        record("w6", { v: 1, reply: 5, sources: [{ url: "mailto:a@b.c" }] }),
        record("w7", null),
        { ...record("w8", { v: 1, reply: 5, sources: many }), customType: "karst-page" },
      ],
    }).entries;
    expect(projected[0]).toStrictEqual({
      id: "w1",
      parentId: null,
      type: "custom",
      timestamp: "t",
      webSources: [
        { url: "https://www.npmjs.com/package/solid-js", title: "solid-js" },
        { url: "http://github.com/solidjs/solid", title: "x".repeat(300) },
        { url: "https://docs.solidjs.com/" },
        { url: "http://api/session" },
      ],
      webSourcesReply: 1_758_844_801_000,
    });
    expect(projected[1]!.webSources).toStrictEqual(many.slice(0, 20));
    for (const entry of projected.slice(2)) {
      expect(entry).not.toHaveProperty("webSources");
      expect(entry).not.toHaveProperty("webSourcesReply");
    }
    const recorded = { leafId: "w1", entries: [projected[0]!] };
    expect(ownHelmTreeV1(viaJson(recorded))).toStrictEqual(recorded);
    // The exact decoder holds the same bounds, and both fields come together.
    const wire = (entry: object) => ({ leafId: null, entries: [{ ...projected[0]!, ...entry }] });
    expect(() => ownHelmTreeV1(wire({ webSourcesReply: undefined }))).toThrow(/webSourcesReply/);
    expect(() => ownHelmTreeV1(wire({ webSources: [{ url: "javascript:alert(1)" }] }))).toThrow(
      /http: or https:/,
    );
    for (const url of ["http:api/session", "https://docs.solidjs.com", "HTTPS://A.B/"])
      expect(() => ownHelmTreeV1(wire({ webSources: [{ url }] }))).toThrow(/normalized/);
    expect(() => ownHelmTreeV1(wire({ webSources: many }))).toThrow(/1 to 20 sources/);
    expect(() =>
      ownHelmTreeV1(wire({ webSources: [{ url: "https://a.b/", text: "quoted" }] })),
    ).toThrow(/extra key/);
    expect(() =>
      ownHelmTreeV1(wire({ webSources: [{ url: "https://a.b/", title: "x".repeat(301) }] })),
    ).toThrow(/exceeds 300/);
  });

  it("decodes a get_tree reply whatever the conversation's length, keeping the depth bound for entries", () => {
    const entry = (id: string, parentId: string | null, text: string) => ({
      id,
      parentId,
      type: "message",
      timestamp: `2026-09-26T00:00:${id}`,
      message: { role: "user", content: text },
    });
    const response = (tree: unknown, leafId: string) =>
      decodePiOutputLine(
        JSON.stringify({
          type: "response",
          id: "t",
          command: "get_tree",
          success: true,
          data: { tree, leafId },
        }),
      );
    const treeOf = (output: ReturnType<typeof decodePiOutputLine>) =>
      decodePiTreeData(output.type === "response" && output.success ? output.data : undefined);
    // A straight 500-entry chain is about 1000 JSON levels deep.
    let chain: unknown = null;
    for (let index = 499; index >= 0; index -= 1) {
      chain = {
        entry: entry(String(index), index === 0 ? null : String(index - 1), `m${String(index)}`),
        children: chain === null ? [] : [chain],
      };
    }
    const long = treeOf(response([chain], "499"));
    expect(long.leafId).toBe("499");
    expect(long.entries.map((item) => item.id)).toStrictEqual(
      Array.from({ length: 500 }, (_, index) => String(index)),
    );
    expect(long.entries[499]).toMatchObject({ parentId: "498", role: "user", preview: "m499" });
    // A branched tree keeps Pi's pre-order: a node, then each child's subtree in order, with labels.
    const branched = treeOf(
      response(
        [
          {
            entry: entry("r", null, "root"),
            label: "start",
            children: [
              {
                entry: entry("a", "r", "left"),
                children: [{ entry: entry("a2", "a", "left 2"), children: [] }],
              },
              { entry: entry("b", "r", "right"), label: "retry", children: [] },
            ],
          },
        ],
        "b",
      ),
    );
    expect(branched.entries.map((item) => [item.id, item.parentId, item.label])).toStrictEqual([
      ["r", null, "start"],
      ["a", "r", undefined],
      ["a2", "a", undefined],
      ["b", "r", "retry"],
    ]);
    // An entry's own payload still has the JSON depth bound, as does every other response's data.
    let deep: unknown = "leaf";
    for (let index = 0; index < 80; index += 1) deep = { deep };
    expect(() =>
      response([{ entry: { ...entry("x", null, "x"), details: deep }, children: [] }], "x"),
    ).toThrow(/depth bound/);
    expect(() =>
      decodePiOutputLine(
        JSON.stringify({ type: "response", command: "get_entries", success: true, data: { deep } }),
      ),
    ).toThrow(/depth bound/);
  });

  it("keeps catalogue selectors opaque and distinguishes an unsaved active session", () => {
    const list = {
      sessions: [
        {
          id: "saved",
          name: "Feature",
          preview: "first prompt",
          created: "2026-09-26T00:00:00Z",
          modified: "2026-09-26T00:00:01Z",
          active: false,
          persisted: true,
          policy: { refusedCommands: [] },
        },
        {
          id: "active",
          preview: "",
          created: null,
          modified: null,
          active: true,
          persisted: false,
          policy: { refusedCommands: [] },
        },
      ],
    };
    expect(ownHelmSessionListV1(viaJson(list))).toStrictEqual(list);
    expect(() =>
      ownHelmSessionListV1({ sessions: [{ ...list.sessions[0], path: "/secret" }] }),
    ).toThrow(/extra key/);
  });

  it("carries the working state an open set aside: what, its folder and why it could not be read", () => {
    const setAside = [
      {
        label: "Saved chats",
        folder: ".karst/state/conversations/unreadable-2026-11-24T12-00-00-000Z",
        reason: 'conversation index schema "karst.project/conversations/3" is not …/4',
      },
      {
        label: "Unfinished edit drafts",
        folder: ".karst/outcomes/source-targets/b3:00/unreadable-2026-11-24T12-00-00-001Z",
        reason: "project-record (source-target-authoring-v2): format 7 is unsupported",
      },
    ];
    expect(ownHelmSessionListV1(viaJson({ sessions: [], setAside }))).toStrictEqual({
      sessions: [],
      setAside,
    });
    const [row] = setAside;
    for (const bad of [
      [{ ...row, extra: true }],
      [{ folder: row!.folder, reason: row!.reason }],
      [{ ...row, folder: "" }],
      [{ ...row, label: "" }],
      [{ ...row, reason: "x".repeat(1025) }],
      [],
      Array.from({ length: 17 }, () => row),
      row,
    ])
      expect(() => ownHelmSessionListV1({ sessions: [], setAside: bad })).toThrow(TypeError);
  });

  it("marks an application chat row with its owner", () => {
    const row = {
      id: "app",
      preview: "",
      created: null,
      modified: null,
      active: false,
      persisted: false,
      policy: { refusedCommands: [] },
    };
    for (const owner of [{ kind: "application" }, { kind: "application", name: "support" }]) {
      expect(ownHelmSessionListV1(viaJson({ sessions: [{ ...row, owner }] }))).toStrictEqual({
        sessions: [{ ...row, owner }],
      });
    }
    for (const owner of [
      { kind: "application", name: "" },
      { kind: "application", name: "x".repeat(129) },
      { kind: "application", programId: "orders" },
      { kind: "application", extra: true },
    ]) {
      expect(() => ownHelmSessionListV1({ sessions: [{ ...row, owner }] })).toThrow(TypeError);
    }
  });

  it("carries each row's policy: the refused commands it can name", () => {
    const row = {
      id: "app",
      preview: "",
      created: null,
      modified: null,
      active: false,
      persisted: false,
      owner: { kind: "application" },
    };
    const policy = {
      refusedCommands: [
        "fork",
        "set_session_name",
        "navigate_tree",
        "confirm_operation",
        "classifier_route",
      ],
    };
    expect(ownHelmSessionListV1(viaJson({ sessions: [{ ...row, policy }] }))).toStrictEqual({
      sessions: [{ ...row, policy }],
    });
    const { policy: _policy, ...bare } = { ...row, policy };
    for (const bad of [
      undefined,
      {},
      { preset: "reduced", refusedCommands: [] },
      { refusedCommands: ["send"] },
      { refusedCommands: "fork" },
      { refusedCommands: [], extra: true },
    ]) {
      expect(() =>
        ownHelmSessionListV1({
          sessions: [{ ...bare, ...(bad === undefined ? {} : { policy: bad }) }],
        }),
      ).toThrow(TypeError);
    }
  });

  it("marks a program conversation row with its program owner", () => {
    const row = {
      id: "program",
      preview: "build orders",
      created: "2026-09-26T00:00:00Z",
      modified: "2026-09-26T00:00:01Z",
      active: false,
      persisted: true,
      policy: { refusedCommands: [] },
      owner: { kind: "program", programId: "orders" },
    };
    expect(ownHelmSessionListV1(viaJson({ sessions: [row] }))).toStrictEqual({ sessions: [row] });
    for (const owner of [
      { kind: "helm" },
      { kind: "program" },
      { kind: "program", programId: "" },
      { kind: "program", programId: "orders", extra: true },
    ]) {
      expect(() => ownHelmSessionListV1({ sessions: [{ ...row, owner }] })).toThrow();
    }
  });
});

describe("Classifier turn records and commands", () => {
  const diagnostic = {
    code: "KST_CLASSIFIER_UNAVAILABLE",
    fault: "user",
    message: "KST_CLASSIFIER_UNAVAILABLE: Classifier unavailable (missing-key)",
    repair: { id: "configure-classifier", params: { reason: "missing-key" } },
  } as const;
  const record = {
    format: 3,
    startedAt: 0,
    turnId: "classifier_1",
    mode: "chat",
    route: "classifier-only",
    request: "add a status button",
    outcome: { next: "pending", summary: "Which status?" },
    pending: {
      question: "Which status?",
      form: {
        kind: "pick",
        options: [
          { key: "archived", label: "Archived" },
          { key: "active", label: "Active" },
        ],
      },
      state: { slot: "status" },
    },
    trace: { questions: [{ id: "q1", probabilities: { archived: 0.6, active: 0.4 } }] },
  } as const;
  /** A fields form: a wrapped-free object with a name and rows of name and kind. */
  const input = {
    kind: "input",
    step: "fields",
    definition: {
      wrapped: false,
      nodes: [
        { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
        { kind: "text", parent: 0, name: "name", required: true, options: [], optionKinds: [] },
        { kind: "array", parent: 0, name: "fields", required: true, options: [], optionKinds: [] },
        { kind: "object", parent: 2, name: "", required: true, options: [], optionKinds: [] },
        { kind: "text", parent: 3, name: "name", required: true, options: [], optionKinds: [] },
        {
          kind: "choice",
          parent: 3,
          name: "kind",
          required: true,
          nullable: true,
          options: ["text", "date"],
          optionKinds: ["string", "string"],
        },
      ],
    },
    labels: [{ path: "fields.*.kind", label: "Kind" }],
    optionLabels: [{ path: "fields.*.kind", option: "date", label: "Date" }],
    values: { name: "notes", fields: [{ name: "due", kind: "date" }] },
  } as const;
  const pendingWith = (form: unknown) => ({ ...record, pending: { ...record.pending, form } });

  it("decodes a record exactly and requires pending exactly for a pending outcome", () => {
    expect(ownHelmClassifierRecordV1(viaJson(record))).toStrictEqual(record);
    const done = {
      ...record,
      outcome: { next: "done", summary: "Saved" },
      pending: undefined,
      answer: { turnId: "classifier_0", answer: { option: "a" } },
    };
    expect(ownHelmClassifierRecordV1(viaJson(done))).toMatchObject({
      answer: { turnId: "classifier_0", answer: { option: "a" } },
    });
    expect(() =>
      ownHelmClassifierRecordV1({ ...record, outcome: { next: "done", summary: "Saved" } }),
    ).toThrow(/pending/);
    expect(() => ownHelmClassifierRecordV1({ ...record, pending: undefined })).toThrow(/pending/);
    expect(() => ownHelmClassifierRecordV1({ ...record, route: "agent" })).toThrow(/route/);
    expect(() => ownHelmClassifierRecordV1({ ...record, key: "sk-secret" })).toThrow(/extra key/);
    expect(
      ownHelmClassifierRecordV1({ ...record, request: "r".repeat(64 * 1024) }).request,
    ).toHaveLength(64 * 1024);
    expect(() =>
      ownHelmClassifierRecordV1({ ...record, request: "r".repeat(64 * 1024 + 1) }),
    ).toThrow(/request exceeds/);
    const refused = {
      ...record,
      pending: undefined,
      outcome: { next: "refused", summary: "Uncovered", diagnostic },
    };
    expect(ownHelmClassifierRecordV1(viaJson(refused)).outcome.diagnostic).toStrictEqual(
      diagnostic,
    );
    // A run's record names its run; a note says why the form is asked again.
    const run = {
      ...record,
      runId: "run_1",
      pending: { ...record.pending, note: "Pick a kind for priority" },
    };
    expect(ownHelmClassifierRecordV1(viaJson(run))).toStrictEqual(run);
  });

  it("refuses a format-2 record, one without a start, and an answer not exactly one kind", () => {
    const { startedAt: _startedAt, ...unstarted } = record;
    // A format-2 record, which had no start.
    expect(() => ownHelmClassifierRecordV1({ ...unstarted, format: 2 })).toThrow(
      /Classifier record/,
    );
    expect(() => ownHelmClassifierRecordV1({ ...record, format: 2 })).toThrow(/format/);
    expect(() => ownHelmClassifierRecordV1(unstarted)).toThrow(/startedAt/);
    for (const startedAt of [-1, 1.5, "0"])
      expect(() => ownHelmClassifierRecordV1({ ...record, startedAt })).toThrow(/startedAt/);
    expect(() =>
      ownHelmClassifierRecordV1({ ...record, choice: { turnId: "classifier_0", optionKey: "a" } }),
    ).toThrow(/extra key/);
    for (const answer of [
      {},
      { option: "a", confirm: true },
      { cancel: false },
      { confirm: "yes" },
      { option: "" },
    ]) {
      expect(
        () => ownHelmClassifierRecordV1({ ...record, answer: { turnId: "classifier_0", answer } }),
        JSON.stringify(answer),
      ).toThrow(/answer/);
    }
  });

  it("decodes each form kind and bounds it", () => {
    const confirm = {
      kind: "confirm",
      summary: "s".repeat(16 * 1024),
      approve: "Approve",
      reject: "Reject",
    };
    expect(ownHelmClassifierRecordV1(viaJson(pendingWith(confirm))).pending!.form).toStrictEqual(
      confirm,
    );
    expect(() =>
      ownHelmClassifierRecordV1(pendingWith({ ...confirm, summary: "s".repeat(16 * 1024 + 1) })),
    ).toThrow(/summary exceeds/);
    expect(() => ownHelmClassifierRecordV1(pendingWith({ ...confirm, reject: undefined }))).toThrow(
      /reject/,
    );
    expect(ownHelmClassifierRecordV1(viaJson(pendingWith(input))).pending!.form).toStrictEqual(
      input,
    );
    expect(() => ownHelmClassifierRecordV1(pendingWith({ kind: "pick", options: [] }))).toThrow(
      /options/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(
        pendingWith({
          kind: "pick",
          options: [
            { key: "a", label: "A" },
            { key: "a", label: "B" },
          ],
        }),
      ),
    ).toThrow(/duplicate/);
    const many = Array.from({ length: 65 }, (_, index) => ({
      key: `o${String(index)}`,
      label: `O${String(index)}`,
    }));
    expect(() => ownHelmClassifierRecordV1(pendingWith({ kind: "pick", options: many }))).toThrow(
      /options/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(
        pendingWith({ kind: "pick", options: [{ key: "a", label: "l".repeat(1025) }] }),
      ),
    ).toThrow(/label exceeds/);
    expect(() =>
      ownHelmClassifierRecordV1({
        ...record,
        pending: { ...record.pending, question: "q".repeat(4097) },
      }),
    ).toThrow(/question exceeds/);
    const nodes = input.definition.nodes;
    const withNodes = (next: readonly unknown[]) =>
      pendingWith({ ...input, definition: { wrapped: false, nodes: next } });
    const leaf = {
      kind: "text",
      parent: 0,
      name: "x",
      required: false,
      options: [],
      optionKinds: [],
    };
    expect(
      ownHelmClassifierRecordV1(withNodes([nodes[0], ...Array.from({ length: 255 }, () => leaf)]))
        .pending!.form,
    ).toMatchObject({ kind: "input" });
    expect(() =>
      ownHelmClassifierRecordV1(withNodes([nodes[0], ...Array.from({ length: 256 }, () => leaf)])),
    ).toThrow(/nodes/);
    // Parents in range and before their child; the root is node 0; only objects and arrays are parents.
    expect(() => ownHelmClassifierRecordV1(withNodes([nodes[0], { ...leaf, parent: 1 }]))).toThrow(
      /parent/,
    );
    expect(() => ownHelmClassifierRecordV1(withNodes([nodes[0], { ...leaf, parent: 5 }]))).toThrow(
      /parent/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(withNodes([nodes[0], leaf, { ...leaf, parent: 1 }])),
    ).toThrow(/parent/);
    expect(() => ownHelmClassifierRecordV1(withNodes([{ ...nodes[0], parent: 0 }]))).toThrow(
      /parent/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(withNodes([nodes[0], { ...nodes[5], optionKinds: ["string"] }])),
    ).toThrow(/optionKinds/);
    expect(() =>
      ownHelmClassifierRecordV1(withNodes([nodes[0], { ...leaf, kind: "file" }])),
    ).toThrow(/kind/);
  });

  it('decodes the form of things an edit changes: one switch each for up to 64 things, and "something not listed"', () => {
    const targets = (count: number) => {
      const keys = [
        ...Array.from({ length: count }, (_, index) => `e${String(index)}`),
        "not-listed",
      ];
      return {
        kind: "input",
        step: "targets",
        definition: {
          wrapped: false,
          nodes: [
            { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
            {
              kind: "multi-choice",
              parent: 0,
              name: "targets",
              required: true,
              options: keys,
              optionKinds: keys.map(() => "string"),
            },
          ],
        },
        labels: [{ path: "targets", label: "Things to change" }],
        optionLabels: keys.map((key) => ({ path: "targets", option: key, label: `Thing ${key}` })),
        values: { targets: ["e0"] },
      };
    };
    expect(
      ownHelmClassifierRecordV1(viaJson(pendingWith(targets(64)))).pending!.form,
    ).toStrictEqual(targets(64));
    expect(() => ownHelmClassifierRecordV1(pendingWith(targets(65)))).toThrow(/options/);
    expect(() =>
      ownHelmClassifierRecordV1(pendingWith({ ...targets(2), step: "elements" })),
    ).toThrow(/step/);

    // Page targets: an offered option's page occurrences, display only.
    const heading = {
      kind: "intrinsic",
      basis: {
        kind: "project",
        versionId: `b3:${"1".repeat(32)}`,
        clientImageId: `b3:${"9".repeat(32)}`,
      },
      site: {
        container: {
          kind: "declaration",
          declaration: { scope: "module", modulePath: "src/info-card.tsx", localName: "InfoCard" },
        },
        siteId: "s3",
      },
    };
    const withTargets = (pageTargets: unknown) => ({
      ...record,
      pending: { ...record.pending, form: targets(2), pageTargets },
    });
    const located = withTargets([{ key: "e0", occurrences: [heading] }]);
    expect(ownHelmClassifierRecordV1(viaJson(located))).toStrictEqual(located);
    expect(
      ownHelmClassifierRecordV1(
        viaJson({
          ...record,
          pending: { ...record.pending, pageTargets: [{ key: "active", occurrences: [heading] }] },
        }),
      ).pending!.pageTargets,
    ).toStrictEqual([{ key: "active", occurrences: [heading] }]);
    expect(() =>
      ownHelmClassifierRecordV1(withTargets([{ key: "e9", occurrences: [heading] }])),
    ).toThrow(/key must name an option/);
    expect(() =>
      ownHelmClassifierRecordV1(
        withTargets([
          { key: "e0", occurrences: [heading] },
          { key: "e0", occurrences: [heading] },
        ]),
      ),
    ).toThrow(/duplicate/);
    expect(() => ownHelmClassifierRecordV1(withTargets([{ key: "e0", occurrences: [] }]))).toThrow(
      /occurrences/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(
        withTargets([{ key: "e0", occurrences: Array.from({ length: 9 }, () => heading) }]),
      ),
    ).toThrow(/occurrences/);
    expect(() =>
      ownHelmClassifierRecordV1(
        withTargets([{ key: "e0", occurrences: [{ ...heading, basis: { kind: "project" } }] }]),
      ),
    ).toThrow(/page occurrence/);
    // At most one target per option; an input option's key has the form's label bound, not a pick key's.
    expect(() =>
      ownHelmClassifierRecordV1(
        withTargets(
          ["e0", "e1", "not-listed", "e0"].map((key) => ({ key, occurrences: [heading] })),
        ),
      ),
    ).toThrow(/at most 3 targets/);
    const long = "k".repeat(300);
    const longForm = {
      ...targets(1),
      definition: {
        wrapped: false,
        nodes: [
          targets(1).definition.nodes[0],
          { ...targets(1).definition.nodes[1], options: [long, "not-listed"] },
        ],
      },
      optionLabels: [],
      values: { targets: [] },
    };
    const longTargets = {
      ...record,
      pending: {
        ...record.pending,
        form: longForm,
        pageTargets: [{ key: long, occurrences: [heading] }],
      },
    };
    expect(ownHelmClassifierRecordV1(viaJson(longTargets)).pending!.pageTargets).toEqual([
      { key: long, occurrences: [heading] },
    ]);
  });

  it("decodes the two forms of adding fields to a collection: the rows under step rows, and one switch per place under step places", () => {
    const rows = {
      kind: "input",
      step: "rows",
      definition: {
        wrapped: false,
        nodes: [
          { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
          {
            kind: "array",
            parent: 0,
            name: "fields",
            required: true,
            options: [],
            optionKinds: [],
          },
          { kind: "object", parent: 1, name: "", required: true, options: [], optionKinds: [] },
          { kind: "text", parent: 2, name: "name", required: true, options: [], optionKinds: [] },
          {
            kind: "boolean",
            parent: 2,
            name: "required",
            required: false,
            options: [],
            optionKinds: [],
          },
        ],
      },
      labels: [{ path: "fields", label: "Fields to add" }],
      optionLabels: [],
      values: { fields: [{ name: "phone", required: true }] },
    };
    expect(ownHelmClassifierRecordV1(viaJson(pendingWith(rows))).pending!.form).toStrictEqual(rows);
    const places = (count: number) => {
      const keys = Array.from({ length: count }, (_, index) => `p${String(index)}`);
      return {
        kind: "input",
        step: "places",
        definition: {
          wrapped: false,
          nodes: [
            { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
            {
              kind: "multi-choice",
              parent: 0,
              name: "places",
              required: true,
              options: keys,
              optionKinds: keys.map(() => "string"),
            },
          ],
        },
        labels: [{ path: "places", label: "Places that show the new fields" }],
        optionLabels: keys.map((key) => ({ path: "places", option: key, label: `Place ${key}` })),
        // No place switched on is a value of the form.
        values: { places: [] },
      };
    };
    expect(ownHelmClassifierRecordV1(viaJson(pendingWith(places(64)))).pending!.form).toStrictEqual(
      places(64),
    );
    // A node's bound is the targets form's, 64 things and one more; the controller offers at most 64 places.
    expect(() => ownHelmClassifierRecordV1(pendingWith(places(66)))).toThrow(/options/);
  });

  it("requires exactly one element node per array and one `value` child under a wrapped root", () => {
    const nodes = input.definition.nodes;
    const definitionWith = (wrapped: boolean, next: readonly unknown[]) =>
      pendingWith({ ...input, definition: { wrapped, nodes: next } });
    const array = {
      kind: "array",
      parent: 0,
      name: "tags",
      required: true,
      options: [],
      optionKinds: [],
    };
    const element = {
      kind: "text",
      parent: 1,
      name: "",
      required: true,
      options: [],
      optionKinds: [],
    };
    expect(
      ownHelmClassifierRecordV1(definitionWith(false, [nodes[0], array, element])).pending!.form,
    ).toMatchObject({ kind: "input" });
    expect(() => ownHelmClassifierRecordV1(definitionWith(false, [nodes[0], array]))).toThrow(
      /exactly one element/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(definitionWith(false, [nodes[0], array, element, element])),
    ).toThrow(/exactly one element/);
    const value = {
      kind: "text",
      parent: 0,
      name: "value",
      required: true,
      options: [],
      optionKinds: [],
    };
    expect(
      ownHelmClassifierRecordV1(definitionWith(true, [nodes[0], value])).pending!.form,
    ).toMatchObject({ kind: "input" });
    expect(() => ownHelmClassifierRecordV1(definitionWith(true, [nodes[0]]))).toThrow(
      /wrapped root/,
    );
    expect(() => ownHelmClassifierRecordV1(definitionWith(true, [nodes[0], value, value]))).toThrow(
      /wrapped root/,
    );
    expect(() =>
      ownHelmClassifierRecordV1(definitionWith(true, [nodes[0], { ...value, name: "other" }])),
    ).toThrow(/wrapped root/);
  });

  it("decodes a classifier_answer response's data: none when accepted, the issues of a refused value", () => {
    expect(ownClassifierAnswerDataV1(undefined)).toBeUndefined();
    const refused = {
      accepted: false,
      issues: [{ path: ["fields", 1, "values"], expected: "at least one value" }],
    };
    expect(ownClassifierAnswerDataV1(viaJson(refused))).toStrictEqual(refused);
    expect(() => ownClassifierAnswerDataV1({ accepted: true, issues: [] })).toThrow(/accepted/);
    expect(() => ownClassifierAnswerDataV1({ accepted: false, issues: [] })).toThrow(/issue/);
    expect(() =>
      ownClassifierAnswerDataV1({ accepted: false, issues: [{ path: [-1], expected: "x" }] }),
    ).toThrow(/index/);
    expect(() =>
      ownClassifierAnswerDataV1({ accepted: false, issues: [{ path: [], expected: "" }] }),
    ).toThrow(/expected/);
  });

  it("keeps details only on karst-classifier custom messages from Pi, and carries them on the wire", () => {
    const custom = (customType: string) => ({
      type: "message_end",
      message: {
        role: "custom",
        customType,
        content: "c",
        display: true,
        details: { turnId: "classifier_1" },
        timestamp: 1,
      },
    });
    expect(decodePiOutputLine(JSON.stringify(custom("karst-classifier")))).toMatchObject({
      message: { details: { turnId: "classifier_1" } },
    });
    expect(decodePiOutputLine(JSON.stringify(custom("other")))).not.toHaveProperty(
      "message.details",
    );
    const action: HelmSseRecordV1 = {
      kind: "action",
      incarnation: "inc",
      seq: 1,
      action: {
        type: "hydrate-messages",
        messages: [
          {
            role: "custom",
            customType: "karst-classifier",
            content: [],
            display: true,
            details: record as unknown as JsonValue,
            timestamp: 1,
          },
        ],
      },
    };
    expect(ownHelmSseRecordV1(viaJson(action))).toStrictEqual(action);
  });

  it("keeps details on karst-continuation and karst-turn-end custom messages from Pi", () => {
    const line = (customType: string) =>
      JSON.stringify({
        type: "message_end",
        message: {
          role: "custom",
          customType,
          content: "c",
          display: true,
          details: { v: 1 },
          timestamp: 1,
        },
      });
    expect(decodePiOutputLine(line(HELM_CONTINUATION_CUSTOM_TYPE))).toMatchObject({
      message: { details: { v: 1 } },
    });
    expect(decodePiOutputLine(line(HELM_TURN_END_CUSTOM_TYPE))).toMatchObject({
      message: { details: { v: 1 } },
    });
    expect(decodePiOutputLine(line("other"))).not.toHaveProperty("message.details");
  });

  it("decodes a run's turn end record exactly", () => {
    const run = {
      v: 2,
      runStartedAt: 1_700_000_000_000,
      ends: [
        { reply: 1_700_000_001_000, endedAt: 1_700_000_040_000 },
        { reply: 1_700_000_041_000, endedAt: 1_700_000_050_000 },
      ],
    };
    expect(ownHelmTurnEndDetailsV2(run)).toStrictEqual(run);
    expect(ownHelmTurnEndDetailsV2({ ...run, ends: [] })).toStrictEqual({ ...run, ends: [] });
    const full = Array.from({ length: HELM_TURN_END_REPLIES_MAX + 1 }, (_, reply) => ({
      reply,
      endedAt: reply,
    }));
    expect(ownHelmTurnEndDetailsV2({ ...run, ends: full.slice(1) }).ends).toHaveLength(
      HELM_TURN_END_REPLIES_MAX,
    );
    for (const details of [
      // The settle-only record of format 1: no compatibility.
      { v: 1, endedAt: 1 },
      { ...run, v: 1 },
      { v: 2, ends: [] },
      { ...run, runStartedAt: -1 },
      { ...run, runStartedAt: 1.5 },
      { ...run, ends: {} },
      { ...run, ends: [{ reply: 1 }] },
      { ...run, ends: [{ reply: 1, endedAt: "2" }] },
      { ...run, ends: [{ reply: 1, endedAt: 2, extra: 0 }] },
      { ...run, ends: full },
      { ...run, endedAt: 1 },
      null,
    ])
      expect(() => ownHelmTurnEndDetailsV2(details)).toThrow(/Turn end details/);
  });

  it("refuses malformed classifier commands", () => {
    for (const command of [
      { type: "classifier_choice", turnId: "classifier_1", optionKey: "a" },
      { type: "classifier_answer", turnId: "classifier_1" },
      { type: "classifier_answer", turnId: "", answer: { option: "a" } },
      { type: "classifier_answer", turnId: "classifier_1", answer: { option: "a" }, extra: 1 },
      { type: "classifier_answer", turnId: "classifier_1", answer: { option: "a", cancel: true } },
      { type: "classifier_answer", turnId: "classifier_1", answer: { cancel: false } },
      { type: "classifier_answer", turnId: "classifier_1", answer: { optionKey: "a" } },
      { type: "classifier_route", route: "classifier" },
      { type: "classifier_route", route: 1 },
      { type: "set_instruction_set" },
      { type: "set_instruction_set", instructionSet: "terse" },
      { type: "set_instruction_set", instructionSet: [""] },
      { type: "set_instruction_set", instructionSet: ["terse"], extra: 1 },
      { type: "delete_conversation", conversationId: "c1" },
    ]) {
      expect(() => decodeHelmCommandRequestTextV1(JSON.stringify({ id: "r", command }))).toThrow(
        HelmCommandRefusalError,
      );
    }
  });
});

describe("images and text files ride prompt, steer and follow_up", () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const JPEG = [0xff, 0xd8, 0xff, 0xe0];
  /** Base64 of `start` then zero bytes, `chars` characters long (a multiple of 4). */
  const imageData = (start: readonly number[], chars = 64) =>
    Buffer.concat([Buffer.from(start), Buffer.alloc((chars / 4) * 3 - start.length)]).toString(
      "base64",
    );
  const png = (chars?: number) =>
    ({ type: "image", mimeType: "image/png", data: imageData(PNG, chars) }) as const;
  const jpeg = { type: "image", mimeType: "image/jpeg", data: imageData(JPEG) } as const;
  const file = { name: "notes.md", text: "# Notes\n" };
  const refused = (command: unknown) =>
    refusal(() => ownHelmCommandRequestV1({ id: "req-a", command }));

  it("decodes images and files exactly on prompt, steer and follow_up", () => {
    for (const command of [
      { type: "prompt", message: "look", images: [png(), jpeg], files: [file] },
      { type: "prompt", message: "", streamingBehavior: "steer", images: [png()] },
      { type: "steer", message: "this", files: [file, { name: "b.csv", text: "" }] },
      { type: "follow_up", message: "then", images: [jpeg] },
    ] as const satisfies readonly HelmCommandV1[]) {
      const request = { id: "req-a", command };
      expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
    }
  });

  it("refuses them on send, and malformed images or files, as malformed", () => {
    const cases: readonly unknown[] = [
      { type: "send", message: "x", images: [png()] },
      { type: "send", message: "x", files: [file] },
      { type: "prompt", message: "x", images: [] },
      { type: "prompt", message: "x", files: [] },
      { type: "prompt", message: "x", images: [{ ...png(), mimeType: "image/gif" }] },
      { type: "prompt", message: "x", images: [{ ...png(), type: "file" }] },
      { type: "prompt", message: "x", images: [{ ...png(), extra: 1 }] },
      { type: "prompt", message: "x", images: [{ ...png(), data: "" }] },
      { type: "prompt", message: "x", images: [{ ...png(), data: "iVBORw0KGgo" }] },
      { type: "prompt", message: "x", images: [{ ...png(), data: `${png().data.slice(4)}!!!!` }] },
      // A JPEG's bytes under the PNG type: the start bytes decide.
      { type: "prompt", message: "x", images: [{ ...jpeg, mimeType: "image/png" }] },
      { type: "steer", message: "x", files: [{ name: "", text: "a" }] },
      { type: "steer", message: "x", files: [{ name: "a", text: 1 }] },
      // A name is one segment of its `/attachments/<id>/<name>` path.
      ...[".", "..", "a/b.md", "</karst-attachments>", "a\\b.md", "a\0b.md"].map((name) => ({
        type: "steer",
        message: "x",
        files: [{ name, text: "a" }],
      })),
      { type: "follow_up", message: "x", files: [{ ...file, path: "/etc" }] },
      { type: "compact", images: [png()] },
    ];
    for (const command of cases) {
      const error = refused(command);
      expect([error.reason, error.requestId], JSON.stringify(command).slice(0, 120)).toStrictEqual([
        "malformed",
        "req-a",
      ]);
    }
  });

  it("bounds the count, each image, each name and the files' JSON-encoded text", () => {
    const five = Array.from({ length: HELM_ATTACHMENTS_MAX + 1 }, () => png());
    expect(refused({ type: "prompt", message: "x", images: five }).reason).toBe("oversize");
    expect(
      refused({ type: "prompt", message: "x", images: [png(), png()], files: [file, file, file] })
        .reason,
    ).toBe("oversize");
    expect(
      refused({ type: "prompt", message: "x", images: [png(HELM_IMAGE_BASE64_MAX_CHARS + 4)] })
        .reason,
    ).toBe("oversize");
    expect(
      ownHelmCommandRequestV1({
        id: "req-a",
        command: { type: "prompt", message: "x", images: [png(HELM_IMAGE_BASE64_MAX_CHARS)] },
      }),
    ).toBeDefined();
    const name = (bytes: number) => "é".repeat(bytes / 2);
    expect(
      refused({
        type: "prompt",
        message: "x",
        files: [{ name: name(HELM_FILE_NAME_MAX_BYTES + 1), text: "" }],
      }).reason,
    ).toBe("oversize");
    // Text counts as JSON writes it: a quote is two bytes.
    const quotes = '"'.repeat(HELM_FILES_MAX_BYTES / 2);
    expect(
      refused({ type: "prompt", message: "x", files: [{ name: "q.csv", text: quotes }] }).reason,
    ).toBe("oversize");
    expect(
      refused({
        type: "prompt",
        message: "x",
        files: [
          { name: "a", text: "a".repeat(HELM_FILES_MAX_BYTES / 2) },
          { name: "b", text: "b".repeat(HELM_FILES_MAX_BYTES / 2) },
        ],
      }).reason,
    ).toBe("oversize");
  });

  it("names an image by its message's timestamp and content index, and a file by its id, in the read routes", () => {
    const id = "conv/1 é";
    const image = conversationImagePathV1(id, 1764240000123, 2);
    expect(image).toBe("/__karst/conversations/conv%2F1%20%C3%A9/images/1764240000123/2");
    expect(parseConversationAttachmentPathV1(image)).toStrictEqual({
      conversationId: id,
      request: { kind: "image", timestamp: 1764240000123, index: 2 },
    });
    const filePath = conversationFilePathV1(id, "8e1d44a0c2f9");
    expect(parseConversationAttachmentPathV1(filePath)).toStrictEqual({
      conversationId: id,
      request: { kind: "file", attachmentId: "8e1d44a0c2f9" },
    });
    for (const path of [
      "/__karst/conversations/c/images/01/2",
      "/__karst/conversations/c/images/1/-2",
      "/__karst/conversations/c/images/1.5/2",
      "/__karst/conversations/c/images/99999999999999999/2",
      "/__karst/conversations/c/images/1/2/3",
      "/__karst/conversations/c/images/1",
      "/__karst/conversations/c/files/8E1D44A0C2F9",
      "/__karst/conversations/c/files/8e1d44a0c2f",
      "/__karst/conversations/c/files/..%2F..",
      "/__karst/conversations//images/1/2",
      "/__karst/conversations/%2E%2E/images/1/2",
      "/__karst/conversations/c%2f1/images/1/2",
    ])
      expect(parseConversationAttachmentPathV1(path), path).toBe("invalid");
    for (const path of ["/__karst/conversations/c/commands", "/__karst/conversations/events"])
      expect(parseConversationAttachmentPathV1(path), path).toBeNull();
    expect(() => conversationImagePathV1("c", -1, 0)).toThrow(TypeError);
    expect(() => conversationFilePathV1("c", "../x")).toThrow(TypeError);
  });

  it("accepts a 60 KiB CSV full of quotes, outside the message's own 32 KiB bound", () => {
    const row = '"a","b ""quoted""","c"\n';
    const csv = row.repeat(Math.floor((60 * 1024) / row.length));
    expect(JSON.stringify(csv).length).toBeGreaterThan(64 * 1024);
    const request = {
      id: "req-a",
      command: {
        type: "prompt",
        message: "x".repeat(HELM_COMMAND_MAX_BYTES - 200),
        files: [{ name: "data.csv", text: csv }],
      },
    };
    expect(decodeHelmCommandRequestTextV1(JSON.stringify(request))).toStrictEqual(request);
  });

  it("holds a request with every attachment at its bound and names at their worst under the body bound", () => {
    const control = "\u0001".repeat(HELM_FILE_NAME_MAX_BYTES);
    // The files' budget counts each text with its quotes.
    const text = "a".repeat(HELM_FILES_MAX_BYTES - 2);
    const request = {
      id: "req-a",
      command: {
        type: "prompt",
        message: "x".repeat(HELM_COMMAND_MAX_BYTES - 200),
        images: Array.from({ length: HELM_ATTACHMENTS_MAX - 1 }, () =>
          png(HELM_IMAGE_BASE64_MAX_CHARS),
        ),
        files: [{ name: control, text }],
      },
    };
    const body = JSON.stringify(request);
    expect(body.length).toBeLessThan(HELM_COMMAND_BODY_MAX_BYTES);
    expect(decodeHelmCommandRequestTextV1(body)).toStrictEqual(request);
  });
});
