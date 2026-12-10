// A long agent turn as Pi stdout records, for tests and measurements of what a streamed delta costs:
// `calls` finished tool calls in messages of `perMessage`, then one message that streams its
// thinking, a call's arguments and its reply text in `chunk`-character deltas.

import { decodePiOutputLine, type PiEvent } from "../../src/protocol";
import { initialHelmState, reduceHelm, type HelmState, type HelmStateInput } from "../../src/state";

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

const update = (assistantMessageEvent: Record<string, unknown>): HelmStateInput =>
  pi({ type: "message_update", usage, assistantMessageEvent });

function assistantRaw(content: unknown[], stopReason: string, timestamp: number) {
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

function chunks(value: string, size: number): string[] {
  const out: string[] = [];
  for (let at = 0; at < value.length; at += size) out.push(value.slice(at, at + size));
  return out;
}

/** A `bash` call's arguments of about `size` characters. */
function scriptOf(index: number, size: number): Record<string, unknown> {
  const line = `grep -rn "pattern${String(index)}" src | head -40\n`;
  return { script: line.repeat(Math.max(1, Math.ceil(size / line.length))).slice(0, size) };
}

export interface StreamedTurn {
  /** The state with the user's prompt, the finished calls and the open message's start. */
  readonly before: HelmState;
  /** The open message's deltas, each one record. */
  readonly deltas: readonly HelmStateInput[];
  /** What ends the open message and the run. */
  readonly after: readonly HelmStateInput[];
}

export function streamedTurn(options: {
  readonly calls: number;
  readonly perMessage?: number;
  readonly argsChars?: number;
  readonly streamedArgsChars?: number;
  readonly thinkingChars?: number;
  readonly replyChars?: number;
  readonly chunk?: number;
}): StreamedTurn {
  const perMessage = options.perMessage ?? 2;
  const argsChars = options.argsChars ?? 600;
  const chunk = options.chunk ?? 4;
  const inputs: HelmStateInput[] = [
    pi({ type: "agent_start" }),
    pi({ type: "message_start", message: { role: "user", content: "Build it", timestamp: 1 } }),
    pi({ type: "message_end", message: { role: "user", content: "Build it", timestamp: 1 } }),
  ];
  let time = 2;
  for (let first = 0; first < options.calls; first += perMessage) {
    const calls = [];
    for (let index = first; index < Math.min(first + perMessage, options.calls); index += 1)
      calls.push({
        type: "toolCall",
        id: `call_${String(index)}`,
        name: "bash",
        arguments: scriptOf(index, argsChars),
      });
    const content = [
      { type: "thinking", thinking: `Step ${String(first)}: look again.` },
      ...calls,
    ];
    const message = assistantRaw(content, "toolUse", (time += 1));
    inputs.push(
      pi({ type: "message_start", message: assistantRaw([], "pending", time) }),
      pi({ type: "message_end", message }),
    );
    for (const call of calls) {
      const result = {
        content: [{ type: "text", text: `ran ${call.id}` }],
        details: { exitCode: 0 },
      };
      inputs.push(
        pi({
          type: "tool_execution_start",
          toolCallId: call.id,
          toolName: "bash",
          args: call.arguments,
        }),
        pi({
          type: "tool_execution_end",
          toolCallId: call.id,
          toolName: "bash",
          result,
          isError: false,
        }),
      );
      const joined = {
        role: "toolResult",
        toolCallId: call.id,
        toolName: "bash",
        ...result,
        isError: false,
        timestamp: (time += 1),
      };
      inputs.push(
        pi({ type: "message_start", message: joined }),
        pi({ type: "message_end", message: joined }),
      );
    }
  }
  inputs.push(pi({ type: "message_start", message: assistantRaw([], "pending", (time += 1)) }));
  let before = initialHelmState;
  for (const input of inputs) before = reduceHelm(before, input);

  const thinking = "I will now write the page and check it. ".repeat(
    Math.ceil((options.thinkingChars ?? 200) / 40),
  );
  const args = JSON.stringify(scriptOf(options.calls, options.streamedArgsChars ?? 2000));
  const reply = "The page is written and shows the list. ".repeat(
    Math.ceil((options.replyChars ?? 200) / 40),
  );
  const deltas: HelmStateInput[] = [update({ type: "thinking_start", contentIndex: 0 })];
  for (const delta of chunks(thinking, chunk))
    deltas.push(update({ type: "thinking_delta", contentIndex: 0, delta }));
  deltas.push(update({ type: "thinking_end", contentIndex: 0, content: thinking }));
  const id = `call_${String(options.calls)}`;
  deltas.push(update({ type: "toolcall_start", contentIndex: 1, id, toolName: "bash" }));
  for (const delta of chunks(args, chunk))
    deltas.push(update({ type: "toolcall_delta", contentIndex: 1, delta }));
  const toolCall = { type: "toolCall", id, name: "bash", arguments: JSON.parse(args) as unknown };
  deltas.push(update({ type: "toolcall_end", contentIndex: 1, toolCall }));
  deltas.push(update({ type: "text_start", contentIndex: 2 }));
  for (const delta of chunks(reply, chunk))
    deltas.push(update({ type: "text_delta", contentIndex: 2, delta }));
  const final = assistantRaw(
    [{ type: "thinking", thinking }, toolCall, { type: "text", text: reply }],
    "stop",
    time,
  );
  return {
    before,
    deltas,
    after: [
      pi({ type: "message_end", message: final }),
      pi({ type: "agent_end", messages: [], willRetry: false }),
    ],
  };
}
