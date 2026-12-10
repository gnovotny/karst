/**
 * One Pi turn's cost as one record: pure counting over decoded Pi events, written by `HelmSession`
 * as one activity log line. Diagnostic output only: nothing reads a record back. Counts, ids, names
 * and timings only, never a prompt, source text, tool argument, tool result or provider error text.
 *
 * The idea is EmDash Build's `src/worker/turn-metrics.ts` (commit e072f0f92f35, MIT, Copyright 2026
 * Cloudflare, Inc.). Field names agree with the live brief harness (`tools/live-brief/helpers.mjs`).
 */
import type { SourceTargetRenderedV1 } from "@karst/authoring-surface/source-target-contract";
import type { JsonObject, JsonValue, PiEvent, PiStopReason } from "@karst/chat/protocol";

import { renderedOf } from "./render-evidence.js";

interface TurnTokens {
  /** Excludes `cacheRead` and `cacheWrite`, which Pi reports separately. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

interface TurnToolTotals {
  calls: number;
  /** Pi reported the call as an error: the host could not do it. */
  failures: number;
  /** The call succeeded and its result says `refused`: a gate rejection. */
  refused: number;
  /** The edit stayed a draft: the gate rejected it, or the turn is draft-only. */
  drafted: number;
  /** Sum over ended calls; parallel and nested calls overlap, so it can exceed the turn's time. */
  ms: number;
}

export type TurnOutcome =
  /** Settled after an assistant message that neither failed nor was aborted. */
  | "finished"
  /** Settled after a failed assistant message. */
  | "error"
  /** Settled after an aborted assistant message. */
  | "aborted"
  /** Settled without any assistant message. */
  | "no-reply"
  /** Pi exited before settling. */
  | "session-ended";

/** How Pi's exit ended the turn. */
export interface TurnExit {
  readonly exitCode: number | null;
  readonly signal: string | null;
  /** The service asked Pi to end (Stop, shutdown or a fault), rather than Pi ending by itself. */
  readonly requested: boolean;
  /** The code the service reported the exit under, when it reported one. */
  readonly diagnostic?: string;
}

export interface TurnRecord {
  readonly conversationId: string | null;
  /** `provider/id` of the last assistant message, else of the selection when the turn started. */
  readonly model: string | null;
  readonly outcome: TurnOutcome;
  readonly lastStopReason: PiStopReason | null;
  readonly exit?: TurnExit;
  readonly startedAt: number;
  readonly wallMs: number;
  /** The automatic continuation the turn ran (`plan-continuation.ts`), 1 to 3; 0 for none. */
  readonly continuation: number;
  /** Assistant messages, a retried failure included. */
  readonly steps: number;
  readonly tokens: Readonly<TurnTokens>;
  readonly costTotal: number;
  readonly retries: number;
  readonly compactions: number;
  readonly toolCalls: number;
  readonly toolFailures: number;
  readonly refusedCalls: number;
  readonly draftedCalls: number;
  readonly toolMs: number;
  /** By tool name. */
  readonly tools: Readonly<Record<string, Readonly<TurnToolTotals>>>;
  /** Saved results by their `rendered` outcome; a result without the field counts in none. */
  readonly renderedSaves: Readonly<Record<SourceTargetRenderedV1["outcome"], number>>;
  /** The conversation's render evidence waits for requests made during the turn, summed. */
  readonly evidenceWaitMs: number;
}

/** The counters of the turn in progress. */
export interface RunningTurn {
  readonly conversationId: string | null;
  readonly startedAt: number;
  model: string | null;
  steps: number;
  readonly tokens: TurnTokens;
  costTotal: number;
  lastStopReason: PiStopReason | null;
  retries: number;
  compactions: number;
  /** Tool names can be model-chosen, so no prototype keys like `__proto__`. */
  readonly tools: Record<string, TurnToolTotals>;
  /** Start time of each running call, by call id. */
  readonly openCalls: Map<string, number>;
  /** The automatic continuation this turn ran (`plan-continuation.ts`), from 1; undefined for none. */
  continuation?: number;
  readonly renderedSaves: Record<SourceTargetRenderedV1["outcome"], number>;
  /** Added by `HelmSession.renderEvidence` when a wait it began during the turn ends. */
  evidenceWaitMs: number;
}

export function startTurn(input: {
  readonly conversationId: string | null;
  readonly model: string | null;
  readonly nowMs: number;
}): RunningTurn {
  return {
    conversationId: input.conversationId,
    startedAt: input.nowMs,
    model: input.model,
    steps: 0,
    tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    costTotal: 0,
    lastStopReason: null,
    retries: 0,
    compactions: 0,
    tools: Object.create(null) as Record<string, TurnToolTotals>,
    openCalls: new Map(),
    renderedSaves: { shown: 0, "partly-shown": 0, failed: 0, "not-observed": 0 },
    evidenceWaitMs: 0,
  };
}

function toolTotals(turn: RunningTurn, name: string): TurnToolTotals {
  return (turn.tools[name] ??= { calls: 0, failures: 0, refused: 0, drafted: 0, ms: 0 });
}

function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)[key]
    : undefined;
}

/**
 * A refused or drafted MCP call is a successful tool result: the Pi bridge keeps the MCP result under
 * `details.result`, whose `structuredContent` is the whole domain object.
 */
function domainStatus(result: JsonValue | undefined): JsonValue | undefined {
  const domain = field(field(field(result, "details"), "result"), "structuredContent");
  return field(domain, "status") ?? field(domain, "outcome");
}

/** One Pi event's effect on the turn; events it does not count cost one switch. */
export function observeTurnEvent(turn: RunningTurn, event: PiEvent, nowMs: number): void {
  switch (event.type) {
    case "message_end": {
      const message = event.message;
      if (message.role !== "assistant") return;
      turn.steps += 1;
      turn.model = `${message.provider}/${message.model}`;
      turn.tokens.input += message.usage.input;
      turn.tokens.cacheRead += message.usage.cacheRead;
      turn.tokens.cacheWrite += message.usage.cacheWrite;
      turn.tokens.output += message.usage.output;
      turn.costTotal += message.usage.cost.total;
      turn.lastStopReason = message.stopReason;
      return;
    }
    case "tool_execution_start":
      toolTotals(turn, event.toolName).calls += 1;
      turn.openCalls.set(event.toolCallId, nowMs);
      return;
    case "tool_execution_end": {
      const tool = toolTotals(turn, event.toolName);
      if (event.isError) tool.failures += 1;
      else {
        const status = domainStatus(event.result);
        if (status === "refused") tool.refused += 1;
        else if (status === "drafted") tool.drafted += 1;
        const outcome = renderedOf(field(field(event.result, "details"), "result"))?.outcome;
        if (typeof outcome === "string" && Object.hasOwn(turn.renderedSaves, outcome))
          turn.renderedSaves[outcome as SourceTargetRenderedV1["outcome"]] += 1;
      }
      const started = turn.openCalls.get(event.toolCallId);
      if (started !== undefined) {
        tool.ms += nowMs - started;
        turn.openCalls.delete(event.toolCallId);
      }
      return;
    }
    case "auto_retry_start":
      turn.retries += 1;
      return;
    case "compaction_start":
      turn.compactions += 1;
      return;
    default:
  }
}

function settledOutcome(stopReason: PiStopReason | null): TurnOutcome {
  if (stopReason === null) return "no-reply";
  if (stopReason === "error" || stopReason === "aborted") return stopReason;
  return "finished";
}

/** The finished record: `exit` when Pi ended before settling the turn. */
export function turnRecord(turn: RunningTurn, nowMs: number, exit?: TurnExit): TurnRecord {
  const tools = Object.values(turn.tools);
  const sum = (key: keyof TurnToolTotals) => tools.reduce((total, tool) => total + tool[key], 0);
  return {
    conversationId: turn.conversationId,
    model: turn.model,
    outcome: exit === undefined ? settledOutcome(turn.lastStopReason) : "session-ended",
    lastStopReason: turn.lastStopReason,
    ...(exit === undefined ? {} : { exit }),
    startedAt: turn.startedAt,
    wallMs: nowMs - turn.startedAt,
    continuation: turn.continuation ?? 0,
    steps: turn.steps,
    tokens: turn.tokens,
    costTotal: turn.costTotal,
    retries: turn.retries,
    compactions: turn.compactions,
    toolCalls: sum("calls"),
    toolFailures: sum("failures"),
    refusedCalls: sum("refused"),
    draftedCalls: sum("drafted"),
    toolMs: sum("ms"),
    tools: turn.tools,
    renderedSaves: turn.renderedSaves,
    evidenceWaitMs: turn.evidenceWaitMs,
  };
}
