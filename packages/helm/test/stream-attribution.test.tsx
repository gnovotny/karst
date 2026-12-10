// @vitest-environment jsdom
// Which computations a streamed delta re-runs in the real Helm (BUGS #6621): a recorded Pi session
// (a replay run's `project/.karst/state/conversations/*.jsonl`) streamed again into `HelmRoot`
// through the fake conversations gateway, one event per stream read, its text and tool arguments
// cut into the replay provider's 4-character deltas (`deltasOf`, `DEFAULT_CHUNK_BYTES`). Solid's
// attribution records every re-run over the streaming span; each scope is named by its kind, its
// name and its nearest components. A measurement only: it runs when KARST_RECORD_MEASUREMENTS=1
// and KARST_STREAM_SESSION names the session file, prints the tables, and writes them to
// KARST_STREAM_OUT when set. jsdom has no layout and the dev build's times run high: the run
// counts and their ranking are the evidence, not the milliseconds.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OBSERVE } from "solid-js";
import { expect, test } from "vitest";

import type { PiEvent } from "@karst/chat/protocol";
import { readPiOutputLine } from "@karst/chat/state";
import { deltasOf } from "../../project-service/src/replay-responses";
import { mountHelmPage, ownersOf } from "./helpers/helm-page";

const RECORD = process.env.KARST_RECORD_MEASUREMENTS === "1";
const SESSION = process.env.KARST_STREAM_SESSION;
const CHUNK = 4;
// With KARST_STREAM_CAUSES=1, each top scope also lists the writes that set off its runs, by the
// first frames of each write's stack (slow: every write captures its stack).
const CAUSES = process.env.KARST_STREAM_CAUSES === "1";
// With KARST_STREAM_RATE=<records per second>, records arrive at that rate (the Pondr replay at 2x
// delivers about 400 a second), so a publish per animation frame shows as it would on a page.
const RATE =
  process.env.KARST_STREAM_RATE === undefined ? undefined : Number(process.env.KARST_STREAM_RATE);

interface Attribution {
  readonly attribution: {
    enable(options: { log: boolean; stacks?: boolean }): () => void;
    disable(): void;
  };
}

interface Change {
  readonly kind: string;
  readonly name: string;
  readonly stack?: readonly string[];
  readonly causes?: readonly Change[];
}

/** A stack frame without its URL's host, query and column. */
const frame = (line: string) =>
  line
    .replace(/^at /, "")
    .replace(/\S*\/packages\//, "")
    .replace(/\?[^:)]*/, "")
    .replace(/:\d+\)?$/, "");

/** The root writes behind a run's changed dependencies, each named by its stack's first frames. */
function writesOf(causes: readonly Change[], out: Set<string>): void {
  for (const cause of causes) {
    if (cause.causes !== undefined && cause.causes.length > 0) writesOf(cause.causes, out);
    else out.add(`${cause.kind} ${cause.name} @ ${(cause.stack ?? []).map(frame).join(" < ")}`);
  }
}
// Through a variable: the type checker does not resolve the kernel's dev-only entry.
const ATTRIBUTION: string = "solid-js/attribution";

type Json = Record<string, unknown>;

/** One Pi stdout line as the service decodes it; throws for a line Helm would not take. */
function piEvent(raw: Json): PiEvent {
  const input = readPiOutputLine(JSON.stringify(raw)).input;
  if (input?.kind !== "pi" || input.event.type === "unknown")
    throw new Error(`the session gave an event Helm does not read: ${String(raw.type)}`);
  return input.event;
}

/**
 * The session's user, assistant and tool result messages as the Pi events of their streaming:
 * each user turn runs from `agent_start` to `agent_settled`; an assistant message streams its
 * thinking, text and calls' arguments in deltas, and its calls run before their results land.
 */
function sessionEvents(text: string): { events: PiEvent[]; deltas: Set<number> } {
  const messages = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Json)
    .filter((entry) => entry.type === "message")
    .map((entry) => entry.message as Json)
    .filter((message) => ["user", "assistant", "toolResult"].includes(String(message.role)));
  const raw: Json[] = [];
  const deltas = new Set<number>();
  const delta = (update: Json) => {
    deltas.add(raw.length);
    raw.push({ type: "message_update", usage: usage(), assistantMessageEvent: update });
  };
  let last: Json | undefined;
  const usage = () => last?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let open = false;
  const settle = () => {
    if (!open) return;
    raw.push({ type: "agent_end", willRetry: false }, { type: "agent_settled" });
    open = false;
  };
  for (const message of messages) {
    if (message.role === "user") {
      settle();
      raw.push({ type: "agent_start" });
      open = true;
      raw.push({ type: "message_start", message }, { type: "message_end", message });
      continue;
    }
    if (message.role === "toolResult") {
      raw.push({ type: "message_start", message }, { type: "message_end", message });
      continue;
    }
    last = message;
    const content = message.content as Json[];
    raw.push({ type: "message_start", message: { ...message, content: [] } });
    raw.push({ type: "message_update", usage: usage(), assistantMessageEvent: { type: "start" } });
    content.forEach((part, contentIndex) => {
      if (part.type === "thinking" || part.type === "text") {
        const kind = part.type;
        const body = String(part[kind === "thinking" ? "thinking" : "text"]);
        raw.push({
          type: "message_update",
          usage: usage(),
          assistantMessageEvent: { type: `${kind}_start`, contentIndex },
        });
        for (const piece of deltasOf(body, CHUNK))
          delta({ type: `${kind}_delta`, contentIndex, delta: piece });
        raw.push({
          type: "message_update",
          usage: usage(),
          assistantMessageEvent: { type: `${kind}_end`, contentIndex, content: body },
        });
      } else if (part.type === "toolCall") {
        raw.push({
          type: "message_update",
          usage: usage(),
          assistantMessageEvent: {
            type: "toolcall_start",
            contentIndex,
            id: part.id,
            toolName: part.name,
          },
        });
        for (const piece of deltasOf(JSON.stringify(part.arguments), CHUNK))
          delta({ type: "toolcall_delta", contentIndex, delta: piece });
        raw.push({
          type: "message_update",
          usage: usage(),
          assistantMessageEvent: { type: "toolcall_end", contentIndex, toolCall: part },
        });
      }
    });
    raw.push({ type: "message_end", message });
    for (const part of content) {
      if (part.type !== "toolCall") continue;
      raw.push({
        type: "tool_execution_start",
        toolCallId: part.id,
        toolName: part.name,
        args: part.arguments,
      });
    }
    // Each call's end comes with its result message (`toolResult`), next in the session.
    const results = messages.slice(messages.indexOf(message) + 1);
    for (const part of content) {
      if (part.type !== "toolCall") continue;
      const result = results.find(
        (entry) => entry.role === "toolResult" && entry.toolCallId === part.id,
      );
      raw.push({
        type: "tool_execution_end",
        toolCallId: part.id,
        toolName: part.name,
        isError: result?.isError === true,
        ...(result === undefined
          ? {}
          : {
              result: {
                content: result.content,
                ...(result.details === undefined ? {} : { details: result.details }),
              },
            }),
      });
    }
  }
  settle();
  return { events: raw.map(piEvent), deltas };
}

interface Scope {
  readonly key: string;
  readonly ids: Set<number>;
  runs: number;
  unchanged: number;
  selfMs: number;
  readonly writes: Map<string, number>;
}

test.skipIf(!RECORD || SESSION === undefined)(
  "what each streamed delta re-runs in Helm, on a recorded session",
  async () => {
    const { events, deltas } = sessionEvents(readFileSync(SESSION!, "utf8"));
    const page = await mountHelmPage();

    const { attribution } = (await import(ATTRIBUTION)) as Attribution;
    const scopes = new Map<string, Scope>();
    let streaming = false;
    // Flushes that re-ran anything: one per publish of Helm's view, whatever record it carries.
    let flushes = 0;
    let all = 0;
    let inFlush = false;
    const stop = OBSERVE!.records.subscribe("rerun", (event, live) => {
      all += 1;
      if (!inFlush) {
        flushes += 1;
        inFlush = true;
        queueMicrotask(() => {
          inFlush = false;
        });
      }
      if (!streaming) return;
      const key = `${ownersOf(live)} | ${event.nodeKind} ${event.nodeName}`;
      const scope = scopes.get(key) ?? {
        key,
        ids: new Set(),
        runs: 0,
        unchanged: 0,
        selfMs: 0,
        writes: new Map(),
      };
      if (CAUSES) {
        const writes = new Set<string>();
        writesOf(event.causes, writes);
        for (const write of writes) scope.writes.set(write, (scope.writes.get(write) ?? 0) + 1);
      }
      scope.ids.add(event.nodeId);
      scope.runs += 1;
      if (!event.changed) scope.unchanged += 1;
      scope.selfMs += event.selfMs;
      scopes.set(key, scope);
    });
    attribution.enable({ log: false, stacks: CAUSES });
    const started = performance.now();
    let streamed = 0;
    for (const [index, event] of events.entries()) {
      // Paced at RATE records a second (the replay's delivery rate), else as fast as the page reads.
      if (RATE !== undefined) {
        const due = started + (index * 1000) / RATE;
        const wait = due - performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
      streaming = deltas.has(index);
      if (streaming) streamed += 1;
      await page.push(event);
    }
    const wallMs = performance.now() - started;
    attribution.disable();
    stop();
    const dock = page.dockHost.childElementCount > 0;
    page.dispose();

    const rows = [...scopes.values()];
    const table = (by: (scope: Scope) => number, title: string) =>
      [
        `${title}`,
        "  runs/delta  self ms  unchanged  instances  scope",
        ...rows
          .sort((a, b) => by(b) - by(a))
          .slice(0, 40)
          .map(
            (scope) =>
              `  ${(scope.runs / streamed).toFixed(2).padStart(10)}  ${scope.selfMs.toFixed(0).padStart(7)}  ${String(scope.unchanged).padStart(9)}  ${String(scope.ids.size).padStart(9)}  ${scope.key}`,
          ),
      ].join("\n");
    const causes = CAUSES
      ? [
          "writes behind the top scopes (runs each write set off)",
          ...rows
            .sort((a, b) => b.runs - a.runs)
            .slice(0, 40)
            .map((scope) =>
              [
                `  ${scope.key}`,
                ...[...scope.writes]
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 4)
                  .map(([write, runs]) => `      ${String(runs).padStart(8)}  ${write}`),
              ].join("\n"),
            ),
        ].join("\n")
      : "";
    const total = rows.reduce((sum, scope) => sum + scope.runs, 0);
    const report = [
      `session ${SESSION!} · ${String(events.length)} events, ${String(streamed)} deltas · ${(wallMs / 1000).toFixed(0)} s · dock ${String(dock)}`,
      `re-runs during deltas: ${String(total)}, ${(total / streamed).toFixed(1)} per delta; all re-runs ${String(all)}, ${(all / streamed).toFixed(1)} per delta`,
      `flushes: ${String(flushes)}, ${(flushes / (wallMs / 1000)).toFixed(1)} per second, ${(flushes / events.length).toFixed(2)} per record${RATE === undefined ? "" : ` · paced at ${String(RATE)} records/s`}`,
      table((scope) => scope.runs, "by runs"),
      table((scope) => scope.selfMs, "by self ms"),
      causes,
    ]
      .filter((part) => part !== "")
      .join("\n\n");
    console.log(report);
    const out = process.env.KARST_STREAM_OUT;
    if (out !== undefined) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "stream-attribution.txt"), `${report}\n`);
      writeFileSync(
        join(out, "stream-attribution.json"),
        JSON.stringify(
          rows.map(({ ids, writes, ...scope }) => ({
            ...scope,
            instances: ids.size,
            writes: Object.fromEntries(writes),
          })),
          null,
          1,
        ),
      );
    }
    expect(streamed).toBeGreaterThan(0);
  },
  3_600_000,
);
