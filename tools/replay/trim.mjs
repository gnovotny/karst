/**
 * `trim FILE --output FILE [--cap-ms 300] [--reasoning-chars N] [--write-ms N]
 * [--shown-write-ms N --report FILE]`: the scenario with the recorded `ms` of its messages capped
 * and its reasoning shortened (design D11). README.md in this folder, "Trim", states the rules.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { TEXT_CHARS_PER_SECOND } from "../../packages/project-service/src/replay-responses.ts";
import { SOURCE_PREVIEW_TOOL_NAMES_V1 } from "../../packages/project-service/src/source-preview-tools.ts";
import { parseScenario } from "./scenario.mjs";

const DEFAULT_CAP_MS = 300;
const USAGE =
  "usage: trim FILE --output FILE [--cap-ms 300] [--reasoning-chars N] [--write-ms N] [--shown-write-ms N --report FILE]";

/**
 * `text` cut to at most `chars` characters: at the last sentence end (`.`, `!` or `?` before a
 * space or the cut) within them, else at `chars` with `…` added.
 */
export function shortenedReasoning(text, chars) {
  if (text.length <= chars) return text;
  const head = text.slice(0, chars);
  const ends = [...head.matchAll(/[.!?](?=\s|$)/gu)];
  return ends.length === 0
    ? `${head.trimEnd()}…`
    : head.slice(0, (ends.at(-1)?.index ?? 0) + 1).trimEnd();
}

/**
 * `scenario` with each message's `ms` above its cap lowered to it, and with each reasoning longer
 * than `reasoningChars` shortened (`shortenedReasoning`). A message that makes no
 * `source_edit`, `application_write` or `apply_patch` call is capped at `capMs`. One that makes
 * such a call is capped at `shownWriteMs` when one of its calls' ids is in `shown`, else at
 * `writeMs`; an absent cap leaves it as recorded. A message with no `ms` stays without. Returns
 * `{scenario, capped, shortened}`: per turn, in turn order, the count of messages whose `ms` and
 * whose reasoning changed.
 */
export function trimScenario(
  scenario,
  { capMs = DEFAULT_CAP_MS, reasoningChars, writeMs, shownWriteMs, shown = new Set() } = {},
) {
  const capped = [];
  const shortened = [];
  const turns = scenario.turns.map((turn) => {
    let cappedCount = 0;
    let shortenedCount = 0;
    const messages = turn.messages.map((message) => {
      const calls = message.calls ?? [];
      // A preview tool's argument stream paints the app.
      const cap = !calls.some((call) => SOURCE_PREVIEW_TOOL_NAMES_V1.has(call.tool))
        ? capMs
        : calls.some((call) => shown.has(call.id))
          ? shownWriteMs
          : writeMs;
      let next = message;
      if (message.ms !== undefined && cap !== undefined && message.ms > cap) {
        next = { ...next, ms: cap };
        cappedCount += 1;
      }
      if (
        message.reasoning !== undefined &&
        reasoningChars !== undefined &&
        message.reasoning.length > reasoningChars
      ) {
        next = { ...next, reasoning: shortenedReasoning(message.reasoning, reasoningChars) };
        shortenedCount += 1;
      }
      return next;
    });
    capped.push(cappedCount);
    shortened.push(shortenedCount);
    return { ...turn, messages };
  });
  return { scenario: { ...scenario, turns }, capped, shortened };
}

/**
 * The scenario's paced time at speed 1, in milliseconds: `messages`, the sum of its `ms`;
 * `reasoning` and `text`, their characters at `TEXT_CHARS_PER_SECOND`. The tools' own run time
 * is not in it.
 */
export function pacedTime(scenario) {
  const time = { messages: 0, reasoning: 0, text: 0 };
  for (const turn of scenario.turns)
    for (const message of turn.messages) {
      time.messages += message.ms ?? 0;
      time.reasoning += ((message.reasoning ?? "").length * 1000) / TEXT_CHARS_PER_SECOND;
      time.text += ((message.text ?? "").length * 1000) / TEXT_CHARS_PER_SECOND;
    }
  return time;
}

/** The ids of the calls a run's `report.json` shows rendered on the page (`rendered.outcome`). */
function shownCalls(path) {
  const report = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(report?.calls)) throw new Error(`${path} is not a run's report.json`);
  return new Set(
    report.calls.filter((call) => call?.rendered?.outcome === "shown").map((call) => call.id),
  );
}

function wholeMs(values, name) {
  if (values[name] === undefined) return undefined;
  const value = Number(values[name]);
  if (!(Number.isSafeInteger(value) && value >= 0))
    throw new Error(`--${name} takes a whole number`);
  return value;
}

/** Runs `trim` on `argv`; resolves to the exit code. A usage fault throws. */
export function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: "string" },
      "cap-ms": { type: "string" },
      "reasoning-chars": { type: "string" },
      "write-ms": { type: "string" },
      "shown-write-ms": { type: "string" },
      report: { type: "string" },
    },
  });
  if (positionals.length !== 1 || values.output === undefined) throw new Error(USAGE);
  if ((values["shown-write-ms"] === undefined) !== (values.report === undefined))
    throw new Error("--shown-write-ms and --report go together");
  const capMs = wholeMs(values, "cap-ms") ?? DEFAULT_CAP_MS;
  const reasoningChars = wholeMs(values, "reasoning-chars");
  if (reasoningChars === 0) throw new Error("--reasoning-chars takes a whole number over 0");
  const writeMs = wholeMs(values, "write-ms");
  const shownWriteMs = wholeMs(values, "shown-write-ms");
  const output = resolve(values.output);
  if (existsSync(output)) throw new Error(`${output} exists; trim never overwrites a file`);
  const shown = values.report === undefined ? new Set() : shownCalls(resolve(values.report));
  const { scenario, capped, shortened } = trimScenario(
    parseScenario(readFileSync(resolve(positionals[0]), "utf8")),
    { capMs, reasoningChars, writeMs, shownWriteMs, shown },
  );
  writeFileSync(output, `${JSON.stringify(scenario, null, 2)}\n`, { flag: "wx" });
  capped.forEach((count, index) => {
    const messages = String(scenario.turns[index].messages.length);
    const reasoning =
      reasoningChars === undefined
        ? ""
        : `, ${String(shortened[index])} reasonings cut to ${String(reasoningChars)} characters`;
    process.stdout.write(
      `turn ${String(index + 1)}: ${String(count)} of ${messages} messages capped${reasoning}\n`,
    );
  });
  const time = pacedTime(scenario);
  const minutes = (ms) => (ms / 60000).toFixed(1);
  process.stdout.write(
    `paced at speed 1: messages ${minutes(time.messages)} min, reasoning ${minutes(time.reasoning)} min, text ${minutes(time.text)} min, tools not counted\n`,
  );
  process.stdout.write(`wrote ${output}\n`);
  return 0;
}
