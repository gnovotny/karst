import { describe, expect, it } from "vitest";

import type { JsonValue, PiEvent, PiStopReason } from "@karst/chat/protocol";

import {
  observeTurnEvent,
  startTurn,
  turnRecord,
  type RunningTurn,
} from "../src/helm-turn-metrics.js";

const newTurn = (): RunningTurn =>
  startTurn({ conversationId: "conversation-1", model: "selected/model", nowMs: 1000 });

function reply(
  stopReason: PiStopReason,
  usage: Partial<{ input: number; output: number; cacheRead: number; cacheWrite: number }> = {},
  extras: { errorMessage?: string; text?: string } = {},
): PiEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: extras.text ?? "reply" }],
      provider: "anthropic",
      model: "opus",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { total: 0.5 },
        ...usage,
      },
      stopReason,
      ...(extras.errorMessage === undefined ? {} : { errorMessage: extras.errorMessage }),
      timestamp: 1,
    },
  };
}

function mcpResult(domain: JsonValue): JsonValue {
  return {
    content: [],
    details: { mcpTool: "source_edit", result: { structuredContent: domain } },
  };
}

function toolCall(
  turn: RunningTurn,
  name: string,
  id: string,
  times: readonly [number, number],
  end: { readonly isError?: boolean; readonly result?: JsonValue } = {},
): void {
  observeTurnEvent(
    turn,
    { type: "tool_execution_start", toolCallId: id, toolName: name },
    times[0],
  );
  observeTurnEvent(
    turn,
    {
      type: "tool_execution_end",
      toolCallId: id,
      toolName: name,
      isError: end.isError ?? false,
      ...(end.result === undefined ? {} : { result: end.result }),
    },
    times[1],
  );
}

describe("turn record", () => {
  it("sums each assistant message's usage and keeps the last model and stop reason", () => {
    const turn = newTurn();
    observeTurnEvent(
      turn,
      { type: "message_end", message: { role: "user", content: [], timestamp: 1 } },
      1100,
    );
    observeTurnEvent(turn, reply("toolUse", { input: 10, output: 2, cacheRead: 5 }), 1200);
    observeTurnEvent(turn, reply("stop", { input: 1, output: 3, cacheWrite: 7 }), 1300);

    expect(turnRecord(turn, 1500)).toMatchObject({
      conversationId: "conversation-1",
      model: "anthropic/opus",
      outcome: "finished",
      lastStopReason: "stop",
      startedAt: 1000,
      wallMs: 500,
      steps: 2,
      tokens: { input: 11, output: 5, cacheRead: 5, cacheWrite: 7 },
      costTotal: 1,
    });
  });

  it("keeps the selected model while no assistant message finished", () => {
    expect(turnRecord(newTurn(), 1000).model).toBe("selected/model");
  });

  it("separates host failures, refused results and drafted results, and sums tool time per tool", () => {
    const turn = newTurn();
    toolCall(turn, "source_edit", "a", [1000, 1040], {
      result: mcpResult({ outcome: "refused" }),
    });
    toolCall(turn, "source_edit", "b", [1040, 1050], { result: mcpResult({ status: "refused" }) });
    toolCall(turn, "source_edit", "c", [1050, 1060], { result: mcpResult({ outcome: "drafted" }) });
    toolCall(turn, "source_read", "d", [1060, 1061], { isError: true });
    toolCall(turn, "read", "e", [1061, 1062], { result: { content: [] } });
    // An argument refusal the Pi bridge answers before MCP (`argumentRefusal`): a non-error result.
    const argumentsRefused = {
      revision: 1,
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    };
    const text = [{ type: "text", text: JSON.stringify(argumentsRefused) }];
    toolCall(turn, "application_read", "f", [1062, 1063], {
      result: {
        content: text,
        details: {
          mcpTool: "application_read",
          result: { content: text, structuredContent: argumentsRefused },
        },
        structuredContent: argumentsRefused,
      },
    });
    observeTurnEvent(
      turn,
      { type: "tool_execution_start", toolCallId: "open", toolName: "read" },
      1062,
    );

    const record = turnRecord(turn, 1100);
    expect(record).toMatchObject({
      toolCalls: 7,
      toolFailures: 1,
      refusedCalls: 3,
      draftedCalls: 1,
      toolMs: 63,
    });
    expect(record.tools).toEqual({
      source_edit: { calls: 3, failures: 0, refused: 2, drafted: 1, ms: 60 },
      source_read: { calls: 1, failures: 1, refused: 0, drafted: 0, ms: 1 },
      read: { calls: 2, failures: 0, refused: 0, drafted: 0, ms: 1 },
      application_read: { calls: 1, failures: 0, refused: 1, drafted: 0, ms: 1 },
    });
  });

  it("counts saved results by their rendered outcome, in each result shape", () => {
    const turn = newTurn();
    const saved = (outcome?: string) => ({
      status: "saved",
      ...(outcome === undefined ? {} : { rendered: { outcome } }),
    });
    toolCall(turn, "source_edit", "a", [1000, 1001], { result: mcpResult(saved("shown")) });
    toolCall(turn, "application_write", "b", [1001, 1002], { result: mcpResult(saved("shown")) });
    toolCall(turn, "bash", "c", [1002, 1003], {
      result: mcpResult({ rows: [{ edit: saved("failed") }] }),
    });
    toolCall(turn, "recover_write", "d", [1003, 1004], {
      result: mcpResult({ outcome: "recovered", result: saved("not-observed") }),
    });
    // No field, a draft, an unknown outcome and a host failure count in no outcome.
    toolCall(turn, "source_edit", "e", [1004, 1005], { result: mcpResult(saved()) });
    toolCall(turn, "source_edit", "f", [1005, 1006], {
      result: mcpResult({ status: "drafted", rendered: { outcome: "shown" } }),
    });
    toolCall(turn, "source_edit", "g", [1006, 1007], { result: mcpResult(saved("toString")) });
    toolCall(turn, "source_edit", "h", [1007, 1008], { isError: true });

    expect(turnRecord(turn, 1010)).toMatchObject({
      renderedSaves: { shown: 2, "partly-shown": 0, failed: 1, "not-observed": 1 },
      evidenceWaitMs: 0,
    });
  });

  it("counts a model-chosen tool name like any other", () => {
    const turn = newTurn();
    toolCall(turn, "__proto__", "a", [1000, 1001], { isError: true });
    const record = turnRecord(turn, 1001);
    expect(record.toolFailures).toBe(1);
    expect(JSON.parse(JSON.stringify(record)).tools).toHaveProperty(["__proto__"], {
      calls: 1,
      failures: 1,
      refused: 0,
      drafted: 0,
      ms: 1,
    });
  });

  it("counts retries and compactions", () => {
    const turn = newTurn();
    observeTurnEvent(
      turn,
      {
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 1,
        errorMessage: "overloaded",
      },
      1001,
    );
    observeTurnEvent(turn, { type: "compaction_start", reason: "threshold" }, 1002);
    expect(turnRecord(turn, 1003)).toMatchObject({ retries: 1, compactions: 1 });
  });

  it.each([
    ["stop", "finished"],
    ["length", "finished"],
    ["toolUse", "finished"],
    ["error", "error"],
    ["aborted", "aborted"],
  ] as const)("reads a turn settled after stop reason %s as %s", (stopReason, outcome) => {
    const turn = newTurn();
    observeTurnEvent(turn, reply(stopReason), 1001);
    expect(turnRecord(turn, 1002).outcome).toBe(outcome);
  });

  it("does not call a settled turn with no reply finished", () => {
    expect(turnRecord(newTurn(), 1000)).toMatchObject({
      outcome: "no-reply",
      lastStopReason: null,
    });
  });

  it("reads Pi's exit as session-ended whatever the last message said", () => {
    const turn = newTurn();
    observeTurnEvent(turn, reply("stop"), 1001);
    const exit = {
      exitCode: 1,
      signal: null,
      requested: false,
      diagnostic: "KST_HELM_SESSION_ENDED",
    };
    expect(turnRecord(turn, 1002, exit)).toMatchObject({
      outcome: "session-ended",
      lastStopReason: "stop",
      exit,
    });
  });

  it("carries no prompt, reply, argument, result or provider error text", () => {
    const turn = newTurn();
    observeTurnEvent(
      turn,
      {
        type: "message_end",
        message: {
          role: "user",
          content: [{ type: "text", text: "SECRET-PROMPT" }],
          timestamp: 1,
        },
      },
      1000,
    );
    observeTurnEvent(
      turn,
      reply("error", {}, { text: "SECRET-REPLY", errorMessage: "SECRET-ERROR" }),
      1001,
    );
    observeTurnEvent(
      turn,
      {
        type: "tool_execution_start",
        toolCallId: "a",
        toolName: "read",
        args: { path: "SECRET-ARG" },
      },
      1002,
    );
    observeTurnEvent(
      turn,
      {
        type: "tool_execution_end",
        toolCallId: "a",
        toolName: "read",
        result: { content: [{ type: "text", text: "SECRET-RESULT" }] },
        isError: false,
      },
      1003,
    );
    expect(JSON.stringify(turnRecord(turn, 1004))).not.toContain("SECRET");
  });
});
