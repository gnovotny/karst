// `turnActivity` continued from its previous result equals a cold build (BUGS #6621): a reply's
// end, after replies whose stop line it words, and seeded random streams over every continued
// shape and the changes that build the turn again.
import { describe, expect, test } from "vitest";

import { turnActivity } from "../src/activity-model";
import {
  HELM_KARST_RETRY_CUSTOM_TYPE,
  HELM_RETRY_CUSTOM_TYPE,
  type HelmQuestion,
} from "../src/protocol";
import type { HelmMessage } from "../src/state";

type Message = Record<string, unknown> & { parts: readonly Record<string, unknown>[] };

const reply = { role: "assistant", provider: "test", model: "test" } as const;
const prompt = (key: string, words: string): Message => ({
  role: "user",
  key,
  timestamp: 1,
  parts: [{ kind: "text", key: `${key}:0`, text: words, final: true }],
});
const input = (messages: readonly object[], openQuestions: readonly HelmQuestion[] = []) => ({
  messages: messages as unknown as HelmMessage[],
  openQuestions,
  classifierWaiting: null,
  classifierTurn: null,
  running: true,
});

describe("a reply's end", () => {
  // A reply words its stop line from the next reply's stop reason: a warm turn kept "Retrying in
  // 2 s…" where a cold one says the retry worked.
  const record = (customType: string): Message => ({
    role: "custom",
    key: "r1",
    timestamp: 2500,
    parts: [],
    customType,
    display: false,
    details: {},
  });
  const failed = { ...reply, key: "a1", timestamp: 2000, parts: [] };
  test.each([
    [
      "a retried reply",
      [
        {
          ...failed,
          stopReason: "error",
          errorMessage: "socket hang up",
          retry: { attempt: 1, maxAttempts: 3, delayMs: 2000 },
        },
      ],
    ],
    [
      "a Karst key retry",
      [
        { ...failed, stopReason: "error", errorMessage: "boom" },
        record(HELM_KARST_RETRY_CUSTOM_TYPE),
      ],
    ],
    ["a person's Continue", [{ ...failed, stopReason: "aborted" }, record(HELM_RETRY_CUSTOM_TYPE)]],
  ] as const)("after %s, the next reply's end builds the turn again", (_name, before) => {
    const call = {
      kind: "tool",
      key: "a2:0",
      toolCallId: "c1",
      toolName: "bash",
      status: "pending",
      argsText: "",
    };
    const next = { ...reply, key: "a2", timestamp: 3000, parts: [call], stopReason: "pending" };
    const head = [prompt("u1", "go"), ...before];
    const previous = turnActivity(input([...head, next]));
    for (const stopReason of ["toolUse", "stop"]) {
      const messages = [...head, { ...next, stopReason }];
      expect(turnActivity(input(messages), previous)).toEqual(
        turnActivity(input(structuredClone(messages))),
      );
    }
  });
});

test("a streaming step's new label is the live title of a turn with no step done", () => {
  // A writer's label follows its streamed arguments: here, from none to its title.
  const args = JSON.stringify({
    target: { kind: "project" },
    metadata: { title: "Build the board" },
    files: [{ kind: "write", path: "src/a.tsx", source: "export default () => <main />;\n" }],
  });
  const open = (streamed: number) => ({
    ...reply,
    key: "a1",
    timestamp: 2,
    parts: [
      {
        kind: "tool",
        key: "a1:0",
        toolCallId: "c1",
        toolName: "source_edit",
        status: "pending",
        argsText: args.slice(0, streamed),
      },
    ],
    stopReason: "pending",
  });
  const go = prompt("u1", "go");
  const previous = turnActivity(input([go, open(10)]));
  const messages = [go, open(args.length - 5)];
  const warm = turnActivity(input(messages), previous);
  expect(warm[0]!.title).not.toBe(previous[0]!.title);
  expect(warm).toEqual(turnActivity(input(structuredClone(messages))));
});

const tasks = [
  { id: "0", text: "A", status: "in_progress" },
  { id: "1", text: "B", status: "pending" },
];
const planCall = (key: string, index: number, id: string) => ({
  kind: "tool",
  key: `${key}:${String(index)}`,
  toolCallId: id,
  toolName: "update_plan",
  status: "completed",
  argsText: "",
  args: {
    title: "T",
    todos: [
      { content: "A", status: "in_progress" },
      { content: "B", status: "pending" },
    ],
  },
  result: {
    content: [{ type: "text", text: "Plan updated." }],
    details: { revision: 2, title: "T", tasks },
  },
});

/** A call's arguments as they land: parsed, and the text they streamed as. */
const argued = (args: Record<string, string>) => ({ args, argsText: JSON.stringify(args) });

/** A linear congruential generator: the same seed gives the same sequence. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/**
 * A turn before the open reply, by `kind`: none, a plan set and answered in an earlier turn, an
 * answered call after thinking and text, or thinking then a plan.
 */
function history(kind: number, key: () => string): Message[] {
  if (kind === 1) {
    const a = key();
    return [
      { ...reply, key: a, timestamp: 2, parts: [planCall(a, 0, "p0")], stopReason: "toolUse" },
      { ...reply, key: key(), timestamp: 3, parts: [], stopReason: "stop" },
      prompt(key(), "more"),
    ];
  }
  if (kind === 2) {
    const a = key();
    return [
      {
        ...reply,
        key: a,
        timestamp: 2,
        parts: [
          { kind: "thinking", key: `${a}:0`, text: "hm", redacted: false, final: true },
          { kind: "text", key: `${a}:1`, text: "Intro", final: true },
          {
            kind: "tool",
            key: `${a}:2`,
            toolCallId: "z1",
            toolName: "bash",
            status: "completed",
            argsText: "",
            args: { script: "ls" },
            result: { content: [{ type: "text", text: "ok" }] },
          },
        ],
        stopReason: "toolUse",
      },
    ];
  }
  if (kind === 3) {
    const a = key();
    return [
      {
        ...reply,
        key: a,
        timestamp: 2,
        parts: [
          { kind: "thinking", key: `${a}:0`, text: "hm", redacted: false, final: true },
          planCall(a, 1, "p1"),
        ],
        stopReason: "toolUse",
      },
    ];
  }
  return [];
}

test("seeded random streams: every step's continued turns equal a cold build", () => {
  // Each sequence opens a reply after a history and changes it at random: parts added (text,
  // thinking, sometimes redacted, calls, images), grown, finished, calls run, the reply ending for
  // its calls or failing, its calls finishing, and the next reply opening; sometimes under an
  // open question.
  for (let seed = 1; seed <= 1000; seed++) {
    const random = seeded(seed);
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    let count = 0;
    let calls = 0;
    const key = () => `k${String(++count)}`;
    const opened = (): Message => ({
      ...reply,
      key: key(),
      timestamp: 2 + count,
      parts: [],
      stopReason: "pending",
    });
    let messages: Message[] = [prompt(key(), "go"), ...history(seed % 4, key)];
    messages.push(opened());
    const asking = (id: string) => [
      { toolCallId: id, kind: "questions" } as unknown as HelmQuestion,
    ];
    let questions: readonly HelmQuestion[] = random() < 0.3 ? asking("c2") : [];
    let previous = turnActivity(input(messages, questions));
    const steps: string[] = [];
    for (let step = 0; step < 40; step++) {
      const at = messages.length - 1;
      const last = messages[at]!;
      const setLast = (message: Message) => {
        messages = [...messages.slice(0, at), message];
      };
      const ops: string[] =
        last.stopReason === "pending"
          ? [
              ...["add", "add", "grow", "grow", "grow", "grow", "final", "run", "toolUse"],
              ...["error", "redact", "nest", "args", "stopped", "ask"],
            ]
          : last.stopReason === "toolUse"
            ? ["finish", "open"]
            : last.stopReason === "error"
              ? ["open", "grow", "add"]
              : [];
      if (ops.length === 0) break;
      const op = pick(ops);
      steps.push(op);
      const tools = last.parts.filter((part) => part.kind === "tool");
      if (op === "ask") {
        // An open question on one of the reply's calls comes or goes.
        const call = tools.length === 0 ? undefined : pick(tools);
        questions =
          questions.length > 0 || call === undefined ? [] : asking(String(call.toolCallId));
      } else if (op === "redact" || op === "nest" || op === "args" || op === "stopped") {
        const index = Math.floor(random() * Math.max(1, last.parts.length));
        const part = last.parts[index];
        let changed: Record<string, unknown> | undefined;
        if (op === "redact" && part?.kind === "thinking")
          changed = { ...part, redacted: part.redacted !== true };
        else if (op === "nest" && part?.kind === "tool")
          changed = {
            ...part,
            nestedCalls: [
              {
                kind: "tool",
                key: `${String(part.key)}/n`,
                toolCallId: `${String(part.toolCallId)}/n${String(++calls)}`,
                toolName: "bash",
                status: "running",
                argsText: "",
                parentToolCallId: part.toolCallId,
              },
            ],
          };
        else if (op === "args" && part?.kind === "tool" && part.status === "running")
          changed = {
            ...part,
            ...argued({
              script: pick(["ls", "pwd"]),
              topic: pick(["x", "y"]),
              path: pick(["a.ts", "b.ts"]),
            }),
          };
        else if (op === "stopped" && part?.kind === "tool")
          changed = { ...part, status: "unfinished" };
        if (changed === undefined) continue;
        setLast({ ...last, parts: last.parts.map((each, j) => (j === index ? changed : each)) });
      } else if (op === "add") {
        const kind = pick(["text", "text", "thinking", "tool", "tool", "image"]);
        const partKey = `${String(last.key)}:${String(last.parts.length)}`;
        const part =
          kind === "text"
            ? { kind, key: partKey, text: pick(["", " ", "Hi"]), final: false }
            : kind === "thinking"
              ? {
                  kind,
                  key: partKey,
                  text: pick(["", "hm"]),
                  redacted: random() < 0.15,
                  final: false,
                }
              : kind === "image"
                ? { kind, key: partKey, mimeType: "image/png", data: "" }
                : {
                    kind,
                    key: partKey,
                    toolCallId: `c${String(++calls)}`,
                    toolName: pick(["bash", "source_read", "update_plan", "get_guidance"]),
                    status: "pending",
                    argsText: "",
                  };
        // A new call sometimes arrives with a nested call already.
        const nested =
          part.kind === "tool" && random() < 0.2
            ? {
                nestedCalls: [
                  {
                    kind: "tool",
                    key: `${partKey}/n`,
                    toolCallId: `${String(part.toolCallId)}/n`,
                    toolName: "bash",
                    status: "running",
                    argsText: "",
                    parentToolCallId: part.toolCallId,
                  },
                ],
              }
            : {};
        setLast({ ...last, parts: [...last.parts, { ...part, ...nested }] });
      } else if (op === "grow" || op === "final" || op === "run") {
        if (last.parts.length === 0) continue;
        const index = Math.floor(random() * last.parts.length);
        const part = last.parts[index]!;
        let changed: Record<string, unknown> = part;
        if (op === "grow")
          changed =
            part.kind === "tool"
              ? { ...part, argsText: `${String(part.argsText)}{` }
              : part.kind === "image"
                ? part
                : { ...part, text: String(part.text) + pick([" ", "x", "**H**\n"]) };
        else if (op === "final")
          changed =
            part.kind === "text" || part.kind === "thinking" ? { ...part, final: true } : part;
        else if (part.kind === "tool" && part.status === "pending")
          changed = {
            ...part,
            status: "running",
            ...argued({ script: "ls", topic: "x", path: "src/a.ts" }),
          };
        if (changed === part) continue;
        setLast({ ...last, parts: last.parts.map((each, j) => (j === index ? changed : each)) });
      } else if (op === "toolUse") setLast({ ...last, stopReason: "toolUse" });
      else if (op === "error")
        setLast({
          ...last,
          stopReason: "error",
          errorMessage: "socket hang up",
          retry: { attempt: 1, maxAttempts: 3, delayMs: 1000 },
        });
      else if (op === "finish")
        setLast({
          ...last,
          parts: last.parts.map((part) =>
            part.kind === "tool" && part.status !== "completed"
              ? {
                  ...part,
                  status: "completed",
                  args: part.args ?? {},
                  result: { content: [{ type: "text", text: "ok" }] },
                }
              : part,
          ),
        });
      else messages = [...messages, opened()];
      const warm = turnActivity(input(messages, questions), previous);
      expect(warm, `seed ${String(seed)}: ${steps.join(", ")}`).toEqual(
        turnActivity(input(structuredClone(messages), questions)),
      );
      previous = warm;
    }
  }
});
