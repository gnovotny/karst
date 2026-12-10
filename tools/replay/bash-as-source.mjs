/**
 * `extract --bash-as-source`: each `bash` call that wrote project source, rewritten as the
 * `source_edit` call that makes the same change, so a replay streams it (a preview tool's argument
 * stream paints the app; a bash script is opaque until it runs). README.md in this folder, Extract,
 * `--bash-as-source`, states the rule.
 *
 * The draft is simulated call by call: the first revision's files, each bash script run again with
 * the agent's own runner over them, and after a saved call the history's head when its result
 * returned. A bash save checks every conversion since the last save: the simulated draft must equal
 * that head, else those calls stay bash; a save by another tool confirms none.
 */
import { outcomeOf } from "../../packages/chat/src/replay.ts";

/** A `/project` path bash may write on the project target (`protocols.md`, bash, Writes). */
const isProjectWrite = (path) =>
  /\.(?:ts|tsx|css)$/u.test(path) &&
  !path.endsWith(".module.css") &&
  !path.startsWith("karst-programs/");

/** The tools whose `drafted` result changes the draft in a way the simulation does not follow. */
const DRAFT_TOOLS = new Set([
  "source_edit",
  "apply_patch",
  "application_write",
  "accept_draft",
  "recover_write",
  "reprint",
  "restore_revision",
]);

let runner;
/** The agent's bash runner (`runAgentBashV1`), loaded once. */
async function loadRunner() {
  runner ??= import("tsx/esm/api").then(({ tsImport }) =>
    tsImport("../../packages/authoring-surface/src/agent-bash-runner.ts", import.meta.url),
  );
  return (await runner).runAgentBashV1;
}

const asFiles = (map) => Object.entries(map).map(([path, source]) => ({ path, source }));
const sameFiles = (left, right) =>
  Object.keys(left).length === Object.keys(right).length &&
  Object.entries(left).every(([path, text]) => right[path] === text);
const linesOf = (text) => text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
const occurrences = (text, part) => {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) count += 1;
  return count;
};

/** The longest common subsequence's matched line pairs of `a` and `b`, in order. */
function matchedLines(a, b) {
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      table[i][j] =
        a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;)
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  return pairs;
}

/** At most this many line pairs are compared; a larger file is written whole. */
const DIFF_CELLS = 4_000_000;

/**
 * The replacements that turn `before` into `after`, each `oldText` occurring once in `before` and
 * no two overlapping (`mode: "original"`), or undefined when none can be found (the file is then
 * written whole). Each changed run of lines is one replacement, widened by a context line on each
 * side until its `oldText` is unique and not empty; runs whose widened spans meet are merged.
 */
export function replacementsOf(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  if (a.length * b.length > DIFF_CELLS) return undefined;
  const hunks = [];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of [...matchedLines(a, b), [a.length, b.length]]) {
    if (mi > i || mj > j) hunks.push({ a0: i, a1: mi, b0: j, b1: mj });
    i = mi + 1;
    j = mj + 1;
  }
  const text = (lines, from, to) => lines.slice(from, to).join("");
  const spans = [];
  for (const hunk of hunks) {
    let span = { ...hunk };
    const previous = spans.at(-1);
    if (previous !== undefined && previous.a1 >= span.a0) {
      spans.pop();
      span = { a0: previous.a0, a1: span.a1, b0: previous.b0, b1: span.b1 };
    }
    for (let side = 0; ; side += 1) {
      const old = text(a, span.a0, span.a1);
      if (old !== "" && occurrences(before, old) === 1) break;
      const up = span.a0 > 0 && (side % 2 === 0 || span.a1 >= a.length);
      const down = span.a1 < a.length && !up;
      if (!up && !down) return undefined;
      span = up
        ? { ...span, a0: span.a0 - 1, b0: span.b0 - 1 }
        : { ...span, a1: span.a1 + 1, b1: span.b1 + 1 };
      const last = spans.at(-1);
      if (last !== undefined && last.a1 >= span.a0) {
        spans.pop();
        span = { a0: last.a0, a1: span.a1, b0: last.b0, b1: span.b1 };
      }
    }
    spans.push(span);
  }
  const replacements = spans.map((span) => ({
    oldText: text(a, span.a0, span.a1),
    newText: text(b, span.b0, span.b1),
  }));
  // The replacements must rebuild `after` exactly, or the file is written whole.
  let rebuilt = before;
  for (const { oldText, newText } of [...replacements].sort(
    (x, y) => before.indexOf(y.oldText) - before.indexOf(x.oldText),
  )) {
    const at = rebuilt.indexOf(oldText);
    rebuilt = rebuilt.slice(0, at) + newText + rebuilt.slice(at + oldText.length);
  }
  return rebuilt === after && replacements.length > 0 ? replacements : undefined;
}

/** `source_edit`'s cap on one call's replacements (`SOURCE_EDIT_LIMITS_V1.replacements`). */
const MAX_REPLACEMENTS = 128;

/**
 * The `source_edit` arguments of a bash write set `writes` (the runner's `request.files`) over the
 * draft `before`: a new file is written whole, a changed one is a `replace` entry (`replacementsOf`)
 * or, when none rebuilds it, written whole; a delete stays a delete. Over the call's replacement
 * cap, the files with the most replacements are written whole until the rest fit.
 */
export function sourceEditOf(writes, before) {
  const files = writes.map((write) => {
    if (write.kind !== "write" || before[write.path] === undefined) return write;
    const replacements = replacementsOf(before[write.path], write.source);
    return replacements === undefined ? write : { kind: "replace", path: write.path, replacements };
  });
  let count = files.reduce((n, file) => n + (file.replacements?.length ?? 0), 0);
  for (const index of files
    .map((_, i) => i)
    .filter((i) => files[i].kind === "replace")
    .sort((x, y) => files[y].replacements.length - files[x].replacements.length)) {
    if (count <= MAX_REPLACEMENTS) break;
    count -= files[index].replacements.length;
    files[index] = writes[index];
  }
  return files.some((file) => file.kind === "replace") ? { mode: "original", files } : { files };
}

/** A script naming a mount the offline rerun lacks. */
const READS_MOUNT = /(^|[^\w./-])\/(app|guidance|attachments)(?![\w.-])/m;

/** The edit a bash result carries (`rows[0].edit`), or undefined. */
const editOf = (structured) => structured?.rows?.[0]?.edit;
/** A call's result status as the tool stated it (`drafted` stays `drafted`), a bash call's its edit's. */
const statusOf = (call) =>
  call.tool === "bash"
    ? editOf(call.result?.structured)?.status
    : (call.result?.structured?.status ?? call.result?.recorded?.status);

/**
 * `scenario` with each convertible bash write rewritten as a `source_edit` call. `rawOf` maps a
 * scenario call id to the finished run's call (its `result.structured`); `revisions` are the
 * project's accepted revisions (`readRevisions`); `answerOf` gives a rewritten call's preview answer
 * (`heldAnswer`); `warn` takes each one-line note. Returns `{scenario, converted}`, `converted` the
 * rewritten call ids.
 */
export async function bashWritesAsSource(scenario, rawOf, { revisions, answerOf, warn }) {
  const runBash = await loadRunner();
  /** The history's head when `at`: its latest revision accepted then. */
  const headAt = (at) => revisions.filter((revision) => revision.acceptedAt <= at).at(-1);
  let accepted = revisions.find((revision) => revision.sequence === 0)?.files;
  if (accepted === undefined)
    throw new Error("--bash-as-source: the history has no first revision");
  /** The simulated draft, or undefined once a call changed it in a way not followed. */
  let draft = accepted;
  /** Conversions since the last save, confirmed or dropped by the next one. */
  let pending = [];
  const confirmed = new Map();
  const drop = (reason) => {
    for (const { id } of pending) warn(`${id} bash stays bash: ${reason}`);
    pending = [];
  };
  for (const turn of scenario.turns)
    for (const message of turn.messages)
      for (const call of message.calls ?? []) {
        const raw = rawOf.get(call.id);
        if (raw?.result === undefined || raw.result.isError) continue;
        const status = statusOf(raw);
        if (call.tool === "bash") {
          const edit = editOf(raw.result.structured);
          if (edit === undefined) continue;
          if (call.arguments.target !== undefined && call.arguments.target.kind !== "project") {
            warn(`${call.id} bash wrote a program: stays bash`);
            continue;
          }
          if (draft === undefined) {
            warn(`${call.id} bash ran over a draft the simulation lost: stays bash`);
          } else if (READS_MOUNT.test(call.arguments.script)) {
            // The rerun mounts no /app, /guidance or /attachments: it would write other content.
            warn(`${call.id} bash reads /app, /guidance or /attachments: stays bash`);
            drop(`the simulation lost the draft at ${call.id}`);
            draft = undefined;
          } else {
            const run = await runBash({
              script: call.arguments.script,
              files: asFiles(draft),
              acceptedFiles: asFiles(accepted),
              writable: true,
              allowsWrite: isProjectWrite,
              network: { mode: "off" },
            });
            const paths =
              run.outcome === "submit" ? run.request.files.map((file) => file.path).sort() : [];
            const recordedPaths = [...(edit.paths ?? [])].sort();
            if (run.outcome !== "submit" || paths.join("\n") !== recordedPaths.join("\n")) {
              warn(
                `${call.id} bash ran again to ${run.outcome === "submit" ? `writes at ${paths.join(", ")}` : run.outcome}, not the recorded writes at ${recordedPaths.join(", ")}: stays bash`,
              );
              drop(`the simulation lost the draft at ${call.id}`);
              draft = undefined;
            } else {
              const next = { ...draft };
              for (const file of run.request.files)
                if (file.kind === "delete") delete next[file.path];
                else next[file.path] = file.source;
              pending.push({
                id: call.id,
                arguments: sourceEditOf(run.request.files, draft),
                edit,
              });
              draft = next;
            }
          }
        } else if (call.tool === "discard_draft" && status !== undefined && status !== "refused") {
          drop(`${call.id} discarded the draft`);
          draft = accepted;
        } else if (DRAFT_TOOLS.has(call.tool) && status === "drafted") {
          drop(`${call.id} ${call.tool} changed the draft in a way the simulation does not follow`);
          draft = undefined;
        }
        if (status !== "saved") continue;
        const head = headAt(raw.result.at);
        if (head === undefined) {
          drop(`the history has no revision before the save at ${call.id}`);
          draft = undefined;
          continue;
        }
        if (pending.length > 0) {
          if (call.tool !== "bash" || pending.at(-1).id !== call.id)
            drop(`${call.id} ${call.tool} saved changes the simulation does not follow`);
          else if (!sameFiles(draft, head.files))
            drop(`the simulated draft differs from accepted revision ${String(head.sequence)}`);
          else for (const conversion of pending) confirmed.set(conversion.id, conversion);
        }
        pending = [];
        accepted = head.files;
        draft = head.files;
      }
  drop("no save after it confirmed the simulated draft");
  const turns = scenario.turns.map((turn) => ({
    ...turn,
    messages: turn.messages.map((message) =>
      message.calls === undefined
        ? message
        : {
            ...message,
            calls: message.calls.map((call) => {
              const conversion = confirmed.get(call.id);
              if (conversion === undefined) return call;
              const answer = answerOf({
                tool: "source_edit",
                result: { isError: false, structured: conversion.edit },
              })?.answer;
              const { answer: _answer, ...rest } = call;
              return {
                ...rest,
                tool: "source_edit",
                arguments: conversion.arguments,
                recorded: outcomeOf({ isError: false, structuredContent: conversion.edit }),
                ...(answer === undefined ? {} : { answer }),
              };
            }),
          },
    ),
  }));
  return { scenario: { ...scenario, turns }, converted: [...confirmed.keys()] };
}
