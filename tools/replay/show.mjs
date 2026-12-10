/**
 * `show PROJECT [--conversation ID] [--transcript] [--prompt]`: the audit view of a finished run
 * (design 3.2). Starts nothing and writes nothing. README.md in this folder states the columns.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { table } from "./bytes.mjs";
import {
  deliveryOf,
  journalCounts,
  journalWindows,
  projectSettings,
  readActivityLog,
  readConversation,
  readJournal,
  readPrompts,
} from "./finished-run.mjs";

const clock = (ms) => new Date(ms).toISOString().slice(11, 24);
const clip = (text, limit) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}… (${String(text.length)} chars)`;
const oneLine = (text) => text.replaceAll(/\s+/gu, " ").trim();
/** Whole seconds from `from` to an activity-log line, whose stamp has whole seconds. */
const afterSeconds = (from, line) => {
  if (line === undefined) return "-";
  const seconds = Math.floor(line.at / 1000) - Math.floor(from / 1000);
  return `${seconds < 0 ? "" : "+"}${String(seconds)}s`;
};

/** The paths, node, topic or collection a call's arguments name, as one short cell. */
export function namesOf(args) {
  if (args === null || typeof args !== "object") return "";
  const names = [];
  const add = (value) => {
    if (typeof value === "string" && value !== "" && !names.includes(value)) names.push(value);
  };
  add(args.path);
  for (const list of [args.files, args.selections, args.paths])
    if (Array.isArray(list))
      for (const item of list) add(typeof item === "string" ? item : item?.path);
  add(args.node);
  if (typeof args.topic === "string")
    add(typeof args.section === "string" ? `${args.topic} § ${args.section}` : args.topic);
  add(args.collection);
  if (Array.isArray(args.groups)) add(args.groups.join(","));
  if (Array.isArray(args.todos)) add(`${String(args.todos.length)} todos`);
  const cell =
    names.length > 2
      ? `${names.slice(0, 2).join(", ")} +${String(names.length - 2)}`
      : names.join(", ");
  return cell.length > 48 ? `${cell.slice(0, 47)}…` : cell;
}

/** A `journalCounts` as text: `kind N` per kind, then `code N (callable N, ...)` per code. */
function journalSummary({ total, kinds, codes }) {
  if (total === 0) return "no rows";
  const byCount = (counts) => Object.entries(counts).sort((left, right) => right[1] - left[1]);
  const parts = byCount(kinds).map(([kind, n]) => `${kind} ${String(n)}`);
  const failed = Object.entries(codes)
    .sort((left, right) => right[1].total - left[1].total)
    .map(
      ([code, { total: n, callables }]) =>
        `${code} ${String(n)} (${byCount(callables)
          .map(([callable, k]) => `${callable} ${String(k)}`)
          .join(", ")})`,
    );
  return `${String(total)} ${total === 1 ? "row" : "rows"}: ${parts.join(", ")}${failed.length === 0 ? "" : `; ${failed.join("; ")}`}`;
}

/** `turn N`, with the kind of a turn the person did not start as a prompt. */
const turnName = (turn, index) =>
  `turn ${String(index + 1)}${turn.kind === "prompt" ? "" : ` (${String(turn.kind)})`}`;

const COLUMNS = [
  "call",
  "tool",
  "names",
  "status",
  "codes",
  "rendered",
  "ms",
  "model ms",
  "serving",
  "updated",
  "rejected",
];
/** The columns before `ms` are left-aligned. */
const LEFT = 6;

/**
 * A row of `COLUMNS` per call, each `{turn, cells}` (`turn` 0-based). A call's `rejected` cell
 * counts the rejected journal rows from its message's request to its result: the rows the page's
 * calls met while the call streamed and ran. `serving` and `updated` are whole seconds from a saved
 * write's result to the activity-log lines that delivered it.
 */
export function callRows(run, { activity, journal }) {
  const rows = journal.rows ?? [];
  return run.turns.flatMap((turn, index) =>
    turn.messages.flatMap((message) =>
      message.calls.map((call) => {
        const result = call.result;
        const recorded = result?.recorded;
        const rendered = recorded?.rendered;
        const { serving, updated } = deliveryOf(activity, result?.saved);
        const rejected =
          result === undefined
            ? 0
            : rows.filter(
                (row) => row.kind === "rejected" && row.at >= message.at && row.at <= result.at,
              ).length;
        return {
          turn: index,
          cells: [
            call.id,
            call.tool,
            namesOf(call.arguments),
            recorded?.status ?? "(no result)",
            recorded?.codes.join(",") ?? "",
            rendered === undefined
              ? ""
              : `${rendered.outcome}${rendered.reason === undefined ? "" : ` (${rendered.reason})`}`,
            result?.ms === undefined ? "" : String(result.ms),
            message.ms === undefined ? "" : String(message.ms),
            result?.saved === undefined ? "" : afterSeconds(result.at, serving),
            result?.saved === undefined ? "" : afterSeconds(result.at, updated),
            rejected === 0 ? "" : String(rejected),
          ],
        };
      }),
    ),
  );
}

/**
 * The instruction option selections the activity log's `agent attached` lines name for the
 * conversation, in first-seen order, each as its sorted ids joined with "+" (`default` for none);
 * none from a log written before the lines named them.
 */
export function instructionSetsOf(activity, conversationId) {
  return [
    ...new Set(
      activity
        .filter(
          (line) =>
            line.message.startsWith("agent attached") &&
            line.detail?.conversation === conversationId &&
            Array.isArray(line.detail.instructionSet),
        )
        .map((line) =>
          line.detail.instructionSet.length === 0
            ? "default"
            : [...line.detail.instructionSet].sort().join("+"),
        ),
    ),
  ];
}

/**
 * The table of design 3.2: the call rows; under each turn the journal rows of the turn (its
 * prompt to its end) and, when there are any, those after it up to the next prompt
 * (`journalWindows`); and the totals. The header names the conversation's instruction set when
 * the activity log does.
 */
export function showLines(run, { activity, journal }) {
  const rows = journal.rows ?? [];
  const windows = journalWindows(run, rows);
  const calls = callRows(run, { activity, journal });
  const placed = calls.map(({ turn }) => turn);
  const cells = [COLUMNS, ...calls.map((row) => row.cells)];
  const aligned = table(cells, LEFT);
  const sets = instructionSetsOf(activity, run.id);
  const lines = [
    `conversation ${run.file}  project ${run.project}  model ${run.model}${sets.length === 0 ? "" : `  instructionSet ${sets.join(",")}`}`,
    "",
    aligned[0],
  ];
  run.turns.forEach((turn, index) => {
    lines.push(
      "",
      `${turnName(turn, index)}  ${clock(turn.at)} to ${clock(turn.end)}  route ${turn.route ?? "-"}  ${JSON.stringify(clip(oneLine(turn.prompt), 80))}`,
    );
    aligned.slice(1).forEach((line, row) => {
      if (placed[row] === index) lines.push(line);
    });
    if (journal.rows === undefined) return;
    const window = windows.turns[index];
    lines.push(`  journal ${journalSummary(window.in)}`);
    if (window.after.total > 0)
      lines.push(`  journal after turn ${String(index + 1)}: ${journalSummary(window.after)}`);
  });

  const byTool = new Map();
  for (const {
    cells: [, tool],
  } of calls)
    byTool.set(tool, (byTool.get(tool) ?? 0) + 1);
  lines.push(
    "",
    `totals  ${String(calls.length)} calls in ${String(run.turns.length)} turns: ${[...byTool]
      .sort((left, right) => right[1] - left[1])
      .map(([tool, n]) => `${tool} ${String(n)}`)
      .join(", ")}`,
  );
  if (journal.rows === undefined) lines.push(`  ${journal.note}`);
  else {
    lines.push(`  journal ${journalSummary(journalCounts(rows))}`);
    if (windows.before.total > 0)
      lines.push(`  journal before turn 1: ${journalSummary(windows.before)}`);
  }
  return lines;
}

/** The conversation as text: prompts, assistant text and reasoning, each call and its result. */
export function transcriptLines(run) {
  const lines = [`conversation ${run.file}  project ${run.project}  model ${run.model}`];
  run.turns.forEach((turn, index) => {
    lines.push(
      "",
      `== ${turnName(turn, index)}  ${clock(turn.at)}  route ${turn.route ?? "-"}`,
      `${turn.kind === "continuation" ? "karst" : "user"}: ${clip(turn.prompt, 600)}`,
    );
    for (const message of turn.messages) {
      lines.push(
        `assistant ${clock(message.at)}  ${message.ms === undefined ? "" : `${String(message.ms)} ms  `}${String(message.stopReason)}`,
      );
      if (message.reasoning !== undefined)
        lines.push(`  reasoning: ${clip(message.reasoning, 600)}`);
      if (message.text !== undefined) lines.push(`  ${clip(message.text, 600)}`);
      for (const call of message.calls) {
        lines.push(`  -> ${call.id} ${call.tool} ${clip(JSON.stringify(call.arguments), 200)}`);
        const result = call.result;
        if (result === undefined) lines.push("     <- (no result)");
        else {
          const { status, codes, rendered } = result.recorded;
          lines.push(
            `     <- ${status}${codes.length === 0 ? "" : ` ${codes.join(",")}`}${rendered === undefined ? "" : ` rendered ${rendered.outcome}${rendered.reason === undefined ? "" : ` (${rendered.reason})`}`}${result.ms === undefined ? "" : `  ${String(result.ms)} ms`}`,
          );
        }
      }
    }
  });
  return lines;
}

/** Each grant's system prompt, under its digest. */
export function promptLines(prompts, conversationId) {
  if (prompts.length === 0)
    return [`no system prompt recorded for conversation ${conversationId} in activity.log`];
  return prompts.flatMap(({ digest, text }) => [
    `== system prompt ${digest}`,
    text ?? "(its file under .karst/logs/agent-prompts/ is missing)",
  ]);
}

/** Runs `show` on `argv`; resolves to the exit code. A usage fault throws. */
export async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      conversation: { type: "string" },
      transcript: { type: "boolean", default: false },
      prompt: { type: "boolean", default: false },
    },
  });
  if (positionals.length !== 1)
    throw new Error("usage: show PROJECT [--conversation ID] [--transcript] [--prompt]");
  const project = resolve(positionals[0]);
  const run = readConversation(project, values.conversation);
  const activity = readActivityLog(project);
  const lines = [];
  if (values.transcript) lines.push(...transcriptLines(run));
  if (values.prompt) {
    if (lines.length > 0) lines.push("");
    lines.push(...promptLines(readPrompts(project, run.id, activity), run.id));
  }
  if (!values.transcript && !values.prompt)
    lines.push(
      ...showLines(run, { activity, journal: readJournal(project, projectSettings(project)) }),
    );
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}
