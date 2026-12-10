// Property: whatever Pi writes and whatever the service relays, the reducer's state always encodes
// as a snapshot. A state the snapshot codec refuses would end every new browser stream at its
// first record, so this is checked after every input over seeded adversarial runs.
//
// Each step mirrors the service (`helm-session.ts` `apply`): a Pi stdout line becomes an
// input through `readPiOutputLine`; a record the exact wire codec refuses is replaced by a
// `malformed` notice before it reaches the reducer.

import { describe, expect, it } from "vitest";

import {
  HELM_JSON_MAX_DEPTH,
  encodeHelmSseFrameV1,
  ownHelmSseRecordV1,
  ownHelmStateV1,
  type HelmActionV1,
  type HelmSseRecordV1,
} from "../src/protocol";
import {
  initialHelmState,
  readPiOutputLine,
  reduceHelm,
  type HelmState,
  type HelmStateInput,
} from "../src/state";

/** mulberry32: a small deterministic PRNG, so every failure reproduces from its seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Gen {
  readonly next: () => number;
  constructor(seed: number) {
    this.next = prng(seed);
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)] as T;
  }
  /** Text of adversarial length and content, including the codec's bounds and one past them. */
  text(): string {
    const roll = this.next();
    const length =
      roll < 0.1
        ? 0
        : roll < 0.75
          ? this.int(16)
          : roll < 0.92
            ? this.int(300)
            : this.pick([128, 129, 1024, 1025, 4095, 4096, 4097, 9000]);
    const alphabet = ["a", "b", " ", ":", " ", " ", "\n", "\r", "é", "😀", '"', "\\", "\u0000"];
    let out = "";
    while (out.length < length) out += this.pick(alphabet);
    return out.slice(0, length);
  }
  /** Identifier-shaped values: mostly a small pool that collides, sometimes out of bounds. */
  id(pool: readonly string[]): string {
    return this.chance(0.85)
      ? this.pick(pool)
      : this.pick(["", "x".repeat(1024), "x".repeat(1025), "a:b", this.text()]);
  }
  /** JSON nested to around the codec's depth bound. */
  deep(depth: number): unknown {
    let value: unknown = this.pick([null, 1, "leaf", true]);
    for (let level = 0; level < depth; level += 1)
      value = this.chance(0.5) ? [value] : { k: value };
    return value;
  }
  json(): unknown {
    if (this.chance(0.7))
      return this.pick([null, 0, 1.5, "s", false, { a: [1, { b: "c" }] }, [], {}]);
    const max = HELM_JSON_MAX_DEPTH;
    return this.deep(this.pick([1, 10, max - 4, max - 3, max - 2, max - 1, max, max + 1]));
  }
  contentIndex(): unknown {
    return this.chance(0.9)
      ? this.int(4)
      : this.pick([999_999_999, 1_000_000_000, 2 ** 40, -1, 1.5, "0"]);
  }
}

const TOOL_IDS = ["c1", "c2", "c3"];
const DIALOG_IDS = ["d1", "d2"];
const ROLES = [
  "user",
  "assistant",
  "toolResult",
  "custom",
  "branchSummary",
  "compactionSummary",
  "system",
  "",
  "other",
];
const STOP_REASONS = ["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"];
const TYPES_UNKNOWN = ["", "unknown", "bash_execution_update", "x".repeat(200)];

function usage(): Record<string, unknown> {
  return {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, total: 0 },
  };
}

function block(g: Gen): Record<string, unknown> {
  switch (g.int(6)) {
    case 0:
      return { type: "text", text: g.text() };
    case 1:
      return {
        type: "thinking",
        thinking: g.text(),
        ...(g.chance(0.3) ? { redacted: g.chance(0.5) } : {}),
      };
    case 2:
      return {
        type: "toolCall",
        id: g.id(TOOL_IDS),
        name: g.id(["bash", "read"]),
        arguments: g.json(),
      };
    case 3:
      return { type: "image", mimeType: g.id(["image/png"]), data: "AAAA" };
    default:
      return { type: g.pick(TYPES_UNKNOWN) };
  }
}

function content(g: Gen): unknown {
  if (g.chance(0.2)) return g.text();
  return Array.from({ length: g.int(4) }, () => block(g));
}

function message(g: Gen, role = g.pick(ROLES)): Record<string, unknown> {
  const timestamp = g.int(1000);
  switch (role) {
    case "user":
      return { role, content: content(g), timestamp };
    case "assistant":
      return {
        role,
        content: content(g),
        api: "x",
        provider: g.id(["p"]),
        model: g.id(["m"]),
        usage: usage(),
        stopReason: g.pick(STOP_REASONS),
        ...(g.chance(0.3) ? { errorMessage: g.text() } : {}),
        timestamp,
      };
    case "toolResult":
      return {
        role,
        toolCallId: g.id(TOOL_IDS),
        toolName: g.id(["bash"]),
        content: content(g),
        ...(g.chance(0.7) ? { details: g.json() } : {}),
        isError: g.chance(0.3),
        timestamp,
      };
    case "custom":
      return {
        role,
        customType: g.id(["note"]),
        content: content(g),
        display: g.chance(0.5),
        timestamp,
      };
    case "branchSummary":
      return { role, summary: g.text(), timestamp };
    case "compactionSummary":
      return { role, summary: g.text(), tokensBefore: g.int(10), timestamp };
    default:
      return { role, timestamp };
  }
}

function streamEvent(g: Gen): Record<string, unknown> {
  const contentIndex = g.contentIndex();
  switch (g.int(12)) {
    case 0:
      return { type: "start" };
    case 1:
      return { type: "text_start", contentIndex };
    case 2:
      return { type: "text_delta", contentIndex, delta: g.text() };
    case 3:
      return { type: "text_end", contentIndex, content: g.text() };
    case 4:
      return { type: "thinking_start", contentIndex };
    case 5:
      return { type: "thinking_delta", contentIndex, delta: g.text() };
    case 6:
      return { type: "thinking_end", contentIndex, content: g.text() };
    case 7:
      return { type: "toolcall_start", contentIndex, id: g.id(TOOL_IDS), toolName: g.id(["bash"]) };
    case 8:
      return { type: "toolcall_delta", contentIndex, delta: g.text() };
    case 9:
      return { type: "toolcall_end", contentIndex, toolCall: block(g) };
    case 10:
      return { type: g.pick(["done", "error"]), reason: g.pick(STOP_REASONS) };
    default:
      return { type: g.pick(TYPES_UNKNOWN), contentIndex };
  }
}

/** One Pi stdout record: session events, dialogs, and hydration responses. */
function piRecord(g: Gen): Record<string, unknown> {
  switch (g.int(22)) {
    case 0:
      return { type: "agent_start" };
    case 1:
      return { type: "agent_settled", ...(g.chance(0.5) ? { aborted: g.chance(0.5) } : {}) };
    case 2:
    case 3:
      return {
        type: "message_start",
        message: message(g, g.chance(0.6) ? "assistant" : g.pick(ROLES)),
      };
    case 4:
    case 5:
    case 6:
    case 7:
      return { type: "message_update", usage: usage(), assistantMessageEvent: streamEvent(g) };
    case 8:
    case 9:
      return {
        type: "message_end",
        message: message(g, g.chance(0.5) ? "assistant" : g.pick(ROLES)),
      };
    case 10:
      return {
        type: "tool_execution_start",
        toolCallId: g.id(TOOL_IDS),
        toolName: "bash",
        ...(g.chance(0.5) ? { args: g.json() } : {}),
      };
    case 11:
      return {
        type: "tool_execution_update",
        toolCallId: g.id(TOOL_IDS),
        toolName: "bash",
        partialResult: g.json(),
      };
    case 12:
      return {
        type: "tool_execution_end",
        toolCallId: g.id(TOOL_IDS),
        toolName: "bash",
        result: g.json(),
        isError: g.chance(0.3),
      };
    case 13: {
      const method = g.pick([
        "select",
        "confirm",
        "input",
        "editor",
        "notify",
        "setTitle",
        "bogus",
      ]);
      return {
        type: "extension_ui_request",
        id: g.id(DIALOG_IDS),
        method,
        title: g.text(),
        message: g.text(),
        options: [g.text()],
        ...(g.chance(0.3) ? { notifyType: g.pick(["info", "warning", "error", "loud"]) } : {}),
      };
    }
    case 14:
      return { type: "queue_update", steering: [g.text()], followUp: [] };
    case 15:
      return { type: "session_info_changed", ...(g.chance(0.5) ? { name: g.text() } : {}) };
    case 16:
      return {
        type: "compaction_end",
        reason: "manual",
        aborted: g.chance(0.5),
        willRetry: false,
        errorMessage: g.text(),
      };
    case 17:
      return {
        type: "auto_retry_start",
        attempt: g.int(3),
        maxAttempts: 3,
        delayMs: 10,
        errorMessage: g.text(),
      };
    case 18:
      return { type: "extension_error", extensionPath: g.text(), event: g.text(), error: g.text() };
    case 19:
      return {
        id: "karst-1",
        type: "response",
        command: "get_state",
        success: true,
        data: {
          model: { provider: g.id(["p"]), id: g.id(["m"]) },
          thinkingLevel: "low",
          isStreaming: false,
          isCompacting: false,
          sessionId: g.id(["s1"]),
          sessionName: g.text(),
        },
      };
    case 20:
      return {
        id: "karst-2",
        type: "response",
        command: "get_messages",
        success: true,
        data: { messages: Array.from({ length: g.int(4) }, () => message(g)) },
      };
    default:
      return { type: g.pick(TYPES_UNKNOWN), payload: g.json() };
  }
}

/** One service action, some of which the exact action codec refuses. */
function serviceAction(g: Gen): HelmActionV1 {
  switch (g.int(12)) {
    case 11:
      return { type: "preview-type-errors", toolCallId: g.id(TOOL_IDS), count: g.int(3) };
    case 10:
      // A compaction point past the window is refused.
      return {
        type: "context-usage-updated",
        usage: g.chance(0.3)
          ? null
          : {
              tokens: g.int(300_000),
              contextWindow: 200_000,
              autoCompactAt: g.pick([183_616, 250_000, "off", "unknown"] as const),
            },
      };
    case 7:
      // Item counts and lengths straddle the codec's bounds, so some updates are refused.
      return {
        type: "next-steps-updated",
        nextSteps: Array.from({ length: g.int(5) }, () => ({
          label: g.chance(0.7) ? `Idea ${String(g.int(9))}` : g.text(),
          prompt: g.chance(0.7) ? `Add idea ${String(g.int(9))}.` : g.text(),
        })),
      };
    case 8:
      return {
        type: "classifier-turn",
        turn: g.chance(0.3) ? null : { turnId: g.id(["t1", "t2"]), mode: "chat", stage: "running" },
      };
    case 0:
      return { type: g.pick(["starting", "started"] as const) };
    case 1:
      return {
        type: "ended",
        exitCode: g.pick([0, 1, null]),
        signal: g.pick([null, "SIGTERM"]),
        ...(g.chance(0.5)
          ? {
              diagnostic: {
                code: "KST_HELM_SESSION_ENDED",
                fault: "user",
                message: g.text(),
                repair: { id: "restart-helm-session", params: {} },
              },
            }
          : {}),
      } as HelmActionV1;
    case 2:
      return {
        type: "attachment",
        attachment: g.pick(["none", "browser", "terminal-held"] as const),
      };
    case 3:
      return {
        type: "dialog-resolved",
        requestId: g.id(DIALOG_IDS),
        outcome: g.pick(["answered", "cancelled"] as const),
      };
    case 4:
      return {
        type: "notice",
        notice: { kind: "activity", activityKind: "serving", level: "info", summary: g.text() },
      };
    case 5:
      return {
        type: "notice",
        notice: {
          kind: "unknown-pi-event",
          reason: "malformed",
          rawType: g.chance(0.5) ? null : g.text(),
        },
      };
    default:
      return {
        type: "notice",
        notice: {
          kind: "command-refused",
          requestId: g.id(["r1"]),
          diagnostic: {
            code: "KST_HELM_COMMAND_REFUSED",
            fault: "user",
            message: g.text(),
            repair: { id: "send-allowlisted-helm-command", params: {} },
          },
        },
      };
  }
}

function recordOf(input: HelmStateInput, seq: number): HelmSseRecordV1 {
  return input.kind === "pi"
    ? { kind: "event", incarnation: "prop", seq, event: input.event }
    : { kind: "action", incarnation: "prop", seq, action: input.action };
}

/** The service's relay rule: a record the wire codec refuses becomes a malformed notice. */
function relayed(input: HelmStateInput, seq: number): HelmStateInput {
  try {
    ownHelmSseRecordV1(recordOf(input, seq));
    return input;
  } catch {
    return {
      kind: "action",
      action: {
        type: "notice",
        notice: {
          kind: "unknown-pi-event",
          reason: "malformed",
          rawType:
            input.kind === "pi"
              ? input.event.type === "unknown"
                ? input.event.rawType
                : input.event.type
              : `action:${input.action.type}`,
        },
      },
    };
  }
}

const SEEDS = Array.from({ length: 24 }, (_, index) => 0x5eed + index * 7919);
const STEPS = 300;

describe("reducer output is snapshot-valid by construction", () => {
  let heldNextSteps = 0;
  it.each(SEEDS)("seed %i: every state after every relayed input encodes as a snapshot", (seed) => {
    const g = new Gen(seed);
    let state: HelmState = initialHelmState;
    let seq = 0;
    for (let step = 0; step < STEPS; step += 1) {
      const raw: HelmStateInput | null = g.chance(0.85)
        ? readPiOutputLine(JSON.stringify(piRecord(g))).input
        : { kind: "action", action: serviceAction(g) };
      if (raw === null) continue;
      seq += 1;
      const input = relayed(raw, seq);
      state = reduceHelm(state, input);
      if (state.nextSteps.length > 0) heldNextSteps += 1;
      try {
        encodeHelmSseFrameV1({ kind: "snapshot", incarnation: "prop", seq, state });
      } catch (error) {
        throw new Error(
          `seed ${String(seed)} step ${String(step)}: snapshot refused after ` +
            `${JSON.stringify(input).slice(0, 400)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    // The run exercised the codec's decode path end to end, not only encoding.
    expect(ownHelmStateV1(JSON.parse(JSON.stringify(state)))).toBeDefined();
  });

  it("the runs held next steps in some states", () => {
    expect(heldNextSteps).toBeGreaterThan(0);
  });
});
