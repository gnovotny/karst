import { describe, expect, test } from "vitest";
import {
  decodePiMessage,
  decodePiOutput,
  ownHelmPiEventV1,
  ownHelmSseRecordV1,
  ownHelmStateV1,
  type PiMessage,
  type PiNestedToolCalls,
} from "../src/protocol";
import { initialHelmState, reduceHelm, type HelmState, type HelmToolPart } from "../src/state";

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { total: 0 },
};
const script: PiMessage = {
  role: "assistant",
  content: [{ type: "toolCall", id: "script", name: "codemode", arguments: { code: "return 1" } }],
  provider: "test",
  model: "test",
  usage,
  stopReason: "toolUse",
  timestamp: 1,
};
const summary: PiNestedToolCalls = {
  calls: [
    {
      id: "script/1",
      name: "source_read",
      arguments: { path: "src/App.tsx" },
      status: "ok",
      durationMs: 4,
    },
    {
      id: "script/2",
      name: "source_search",
      argumentsBytes: 9000,
      status: "error",
      error: "Read refused",
    },
    { id: "script/3", name: "read_history", arguments: {}, status: "unfinished" },
  ],
  complete: false,
};
function event(state: HelmState, value: unknown): HelmState {
  return reduceHelm(state, { kind: "pi", event: ownHelmPiEventV1(decodePiOutput(value)) });
}
function parent(state: HelmState): HelmToolPart {
  const message = state.messages[0]!;
  if (!("parts" in message) || message.parts[0]?.kind !== "tool")
    throw new Error("Expected script tool part");
  return message.parts[0];
}
function start(): HelmState {
  return event(initialHelmState, { type: "message_end", message: script });
}
function finish(state: HelmState, nestedCalls = summary): HelmState {
  return event(state, {
    type: "message_end",
    message: {
      role: "toolResult",
      toolCallId: "script",
      toolName: "codemode",
      content: [{ type: "text", text: "Script output" }],
      isError: false,
      timestamp: 2,
      nestedCalls,
    },
  });
}
function resumed(): HelmState {
  return reduceHelm(initialHelmState, {
    kind: "action",
    action: {
      type: "hydrate-messages",
      messages: [
        script,
        decodePiMessage({
          role: "toolResult",
          toolCallId: "script",
          toolName: "codemode",
          content: [{ type: "text", text: "Script output" }],
          isError: false,
          timestamp: 2,
          nestedCalls: summary,
        }),
      ],
    },
  });
}

describe("nested Pi execution", () => {
  test("joins live children under their actual caller and retains their output through the parent summary and reconnect", () => {
    let state = start();
    for (const id of ["script/1", "script/2", "script/3"])
      state = event(state, {
        type: "tool_execution_start",
        toolCallId: id,
        parentToolCallId: "script",
        toolName: "source_read",
        args: { path: "src/App.tsx" },
      });
    state = event(state, {
      type: "tool_execution_update",
      toolCallId: "script/1",
      parentToolCallId: "script",
      toolName: "source_read",
      partialResult: { content: [{ type: "text", text: "partial source" }] },
    });
    state = event(state, {
      type: "tool_execution_end",
      toolCallId: "script/1",
      parentToolCallId: "script",
      toolName: "source_read",
      result: { content: [{ type: "text", text: "Live child body" }] },
      isError: false,
    });
    state = event(state, {
      type: "tool_execution_end",
      toolCallId: "script/2",
      parentToolCallId: "script",
      toolName: "source_search",
      result: { content: [{ type: "text", text: "Read refused" }] },
      isError: true,
    });
    const snapshot = ownHelmSseRecordV1({
      kind: "snapshot",
      incarnation: "service",
      seq: 9,
      state,
    });
    if (snapshot.kind !== "snapshot") throw new Error("Expected snapshot");
    const after = finish(state);
    expect(finish(snapshot.state)).toEqual(after);
    expect(after.messages).toHaveLength(1);
    expect(parent(after).status).toBe("completed");
    expect(parent(after).nestedCalls?.map((child) => child.status)).toEqual([
      "completed",
      "error",
      "unfinished",
    ]);
    expect(parent(after).nestedCalls?.[0]?.result).toEqual({
      content: [{ type: "text", text: "Live child body" }],
    });
    expect(parent(after).nestedCalls?.[0]?.summaryOnly).toBeUndefined();
    expect(ownHelmStateV1(after)).toEqual(after);
    expect(finish(after)).toEqual(after);
  });

  test("retains grandchild ownership across live events and persisted resume", () => {
    let state = start();
    for (const [id, caller] of [
      ["script/1", "script"],
      ["script/1/1", "script/1"],
    ])
      state = event(state, {
        type: "tool_execution_start",
        toolCallId: id,
        parentToolCallId: caller,
        toolName: "source_read",
        args: {},
      });
    const nestedCalls: PiNestedToolCalls = {
      complete: true,
      calls: [
        { id: "script/1", name: "source_read", status: "ok", arguments: {} },
        {
          id: "script/1/1",
          name: "source_read",
          status: "error",
          arguments: {},
          error: "Nested failure",
        },
      ],
    };
    state = finish(state, nestedCalls);
    expect(parent(state).nestedCalls).toHaveLength(1);
    expect(parent(state).nestedCalls?.[0]?.nestedCalls?.[0]?.parentToolCallId).toBe("script/1");
    expect(parent(state).nestedCalls?.[0]?.nestedCalls?.[0]?.status).toBe("error");
    expect(ownHelmStateV1(state)).toEqual(state);
  });

  test("message hydration preserves running children and retained live results in the current conversation", () => {
    let state = event(start(), {
      type: "tool_execution_start",
      toolCallId: "script/1",
      parentToolCallId: "script",
      toolName: "source_read",
      args: { path: "src/App.tsx" },
    });
    const hydrate = (held: HelmState, messages: readonly PiMessage[]) =>
      reduceHelm(held, {
        kind: "action",
        action: { type: "hydrate-messages", messages },
      });
    state = hydrate(state, [script]);
    expect(parent(state).nestedCalls?.[0]).toMatchObject({
      status: "running",
      args: { path: "src/App.tsx" },
    });
    state = event(state, {
      type: "tool_execution_end",
      toolCallId: "script/1",
      parentToolCallId: "script",
      toolName: "source_read",
      isError: false,
      result: { content: [{ type: "text", text: "Retained live source" }] },
    });
    const result: PiMessage = decodePiMessage({
      role: "toolResult",
      toolCallId: "script",
      toolName: "codemode",
      content: [{ type: "text", text: "Script output" }],
      isError: false,
      timestamp: 2,
      nestedCalls: { complete: true, calls: [summary.calls[0]] },
    });
    state = event(state, { type: "message_end", message: result });
    const child = parent(state).nestedCalls?.[0];
    state = hydrate(state, [script, result]);
    expect(state.messages).toHaveLength(1);
    expect(parent(state).nestedCalls).toEqual([child]);
    expect(ownHelmStateV1(state)).toEqual(state);
  });

  test("an earlier unfinished parent summary cannot downgrade a child that completed live", () => {
    let state = start();
    const nestedCalls: PiNestedToolCalls = {
      complete: false,
      calls: [{ id: "script/1", name: "source_read", status: "unfinished", arguments: {} }],
    };
    state = finish(state, nestedCalls);
    state = event(state, {
      type: "tool_execution_end",
      toolCallId: "script/1",
      parentToolCallId: "script",
      toolName: "source_read",
      isError: true,
      result: { content: [{ type: "text", text: "Read aborted" }] },
    });
    expect(parent(state).nestedCalls?.[0]?.status).toBe("error");
    state = finish(state, nestedCalls);
    expect(parent(state).nestedCalls?.[0]).toMatchObject({
      status: "error",
      result: { content: [{ type: "text", text: "Read aborted" }] },
    });
    expect(ownHelmStateV1(state)).toEqual(state);
  });

  test("Stop closes running children without changing a child's completed result", () => {
    let state = start();
    for (const id of ["script/1", "script/2"])
      state = event(state, {
        type: "tool_execution_start",
        toolCallId: id,
        parentToolCallId: "script",
        toolName: "source_read",
        args: {},
      });
    state = event(state, {
      type: "tool_execution_end",
      toolCallId: "script/1",
      parentToolCallId: "script",
      toolName: "source_read",
      result: { value: "done" },
      isError: false,
    });
    state = reduceHelm(state, {
      kind: "action",
      action: { type: "ended", exitCode: 0, signal: null },
    });
    expect(parent(state).nestedCalls?.map((child) => [child.status, child.interruption])).toEqual([
      ["completed", undefined],
      ["error", "session-ended"],
    ]);
    expect(ownHelmStateV1(state)).toEqual(state);
  });

  test("persisted summaries retain unfinished/error statuses, omitted arguments, and no result bodies", () => {
    const state = resumed();
    expect(state.messages).toHaveLength(1);
    expect(parent(state).nestedCalls?.map((child) => child.status)).toEqual([
      "completed",
      "error",
      "unfinished",
    ]);
    expect(
      parent(state).nestedCalls?.every(
        (child) =>
          child.result === undefined && child.partialResult === undefined && child.summaryOnly,
      ),
    ).toBe(true);
    expect(parent(state).nestedCalls?.[1]?.argumentsBytes).toBe(9000);
    expect(ownHelmStateV1(state)).toEqual(state);
    const replaced = reduceHelm(state, {
      kind: "action",
      action: {
        type: "replace-conversation",
        contextToken: "branch-b",
        state: {
          thinkingLevel: "off",
          isStreaming: false,
          isCompacting: false,
          sessionId: "other",
        },
        messages: [],
        tree: { entries: [], leafId: null },
      },
    });
    expect(replaced.messages).toEqual([]);
  });

  test("unmatched child events surface a notice and never create an assistant message", () => {
    const state = event(initialHelmState, {
      type: "tool_execution_start",
      toolCallId: "missing/1",
      parentToolCallId: "missing",
      toolName: "source_read",
      args: {},
    });
    expect(state.messages).toEqual([]);
    expect(state.notices).toEqual([
      { kind: "unknown-pi-event", reason: "unmatched", rawType: "tool_execution_start" },
    ]);
    expect(() =>
      ownHelmPiEventV1({
        type: "tool_execution_start",
        toolCallId: "child",
        toolName: "source_read",
        parentToolCallId: 1,
      }),
    ).toThrow();
    expect(() =>
      decodePiMessage({
        role: "toolResult",
        toolCallId: "script",
        toolName: "codemode",
        content: [],
        timestamp: 1,
        isError: false,
        nestedCalls: {
          complete: true,
          calls: [{ id: "another/1", name: "source_read", status: "ok" }],
        },
      }),
    ).toThrow(/recorded parent/);
  });
});
