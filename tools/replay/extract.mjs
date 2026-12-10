/**
 * `extract PROJECT --output FILE [--conversation ID] [--rebase-start [--starter NAME]] [--curated
 * [--title TEXT --description TEXT]] [--bash-as-source]`: a finished run as a scenario file (design 3.3). Reads the
 * project and writes only FILE, which must not exist. README.md in this folder states what each
 * field is taken from, what `--rebase-start` skips, and what `--curated` refuses.
 */
import { existsSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import {
  conversationsOf,
  projectSettings,
  readConversation,
  readEnv,
  readFirstRevisionFiles,
  readJournalWrites,
  readRevisions,
} from "./finished-run.mjs";
import { bashWritesAsSource } from "./bash-as-source.mjs";
import {
  ACT_TOOL,
  checkScenario,
  heldCallFault,
  isActResult,
  isPhotoResult,
  isRowsResult,
  PHOTO_TOOLS,
  PREVIEW_NOTE,
  ROWS_TOOL,
  starterDiffering,
  translationsOf,
} from "../../packages/project-service/src/replay-responses.ts";
import { callId } from "./scenario.mjs";

/** Each `[where, text]` of the scenario's strings, object keys included; `where` names the place. */
function* textsOf(scenario) {
  function* leaves(value, where) {
    if (typeof value === "string") yield [where, value];
    else if (Array.isArray(value))
      for (const [index, item] of value.entries())
        yield* leaves(item, `${where}[${String(index)}]`);
    else if (value !== null && typeof value === "object")
      for (const [key, item] of Object.entries(value)) {
        yield [`${where} (a key)`, key];
        yield* leaves(item, `${where}.${key}`);
      }
  }
  yield* leaves(scenario.source, "source");
  for (const [path, text] of Object.entries(scenario.start.files ?? {})) {
    yield ["start.files (a path)", path];
    yield [`file ${path}`, text];
  }
  for (const [index, turn] of scenario.turns.entries()) {
    const at = `turn ${String(index + 1)}`;
    yield [`${at} prompt`, turn.prompt];
    if (turn.route !== undefined) yield [`${at} route`, turn.route];
    for (const [step, message] of turn.messages.entries()) {
      for (const field of ["text", "reasoning"])
        if (message[field] !== undefined)
          yield [`${at} message ${String(step + 1)} ${field}`, message[field]];
      for (const call of message.calls ?? []) {
        yield* leaves(call.arguments, `${call.id} arguments`);
        yield* leaves(call.answer, `${call.id} answer`);
        yield* leaves(call.result, `${call.id} result`);
      }
    }
  }
  for (const write of scenario.app ?? []) yield [`app ${write.invocationId} args`, write.args];
}

/** The tools whose calls act in the app's page: a journal row inside one's run is the agent's. */
const APP_TOOLS = new Set(["app_act", "app_observe", "read_page_context"]);

/**
 * A conversation file name's leading time (`2026-12-03T21-05-19-038Z_<uuid>.jsonl`) in ms, or
 * undefined for a name without one.
 */
const fileTime = (file) => {
  const stamp = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z_/u.exec(file);
  return stamp === null
    ? undefined
    : Date.parse(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z`);
};

/**
 * The person's writes through the app (design replay-fidelity 4.6), as the scenario's `app`
 * entries. The rows are the journal's writing rows (`readJournalWrites`) from the conversation's
 * start to the next conversation's (else the journal's end); the person's are those the journal
 * records as `person`, or, in a journal that records no requester, those no `app_act` or
 * `app_observe` call was running at. Each follows the last place (`places`, `{id, at}` in play
 * order: `start`, then per turn `t<N>` at its prompt and its calls at their results) at or before
 * it. A row with no terminal is warned about and not written; a row written while a call ran (its
 * place before or after that call is a guess), and each row after the last turn's end, are
 * written and warned about.
 */
function appWritesOf(project, run, places, warn) {
  const files = conversationsOf(project).map(({ file }) => file);
  const from = fileTime(run.file) ?? Number.NEGATIVE_INFINITY;
  const next = files[files.indexOf(run.file) + 1];
  const to = (next === undefined ? undefined : fileTime(next)) ?? Number.POSITIVE_INFINITY;
  const acting = run.turns.flatMap((turn) =>
    turn.messages.flatMap((message) =>
      message.calls
        .filter((call) => APP_TOOLS.has(call.tool) && call.result !== undefined)
        .map((call) => ({ from: call.result.at - (call.result.ms ?? 0), to: call.result.at })),
    ),
  );
  /** Every call's run, from its start to its result: a write inside one has a guessed place. */
  const running = run.turns.flatMap((turn) =>
    turn.messages.flatMap((message) =>
      message.calls
        .filter((call) => call.result !== undefined)
        .map((call) => ({
          id: call.id,
          from: call.result.at - (call.result.ms ?? 0),
          to: call.result.at,
        })),
    ),
  );
  const end = run.turns.at(-1)?.end ?? Number.NEGATIVE_INFINITY;
  const app = [];
  for (const row of readJournalWrites(project)) {
    if (!(row.at >= from && row.at < to)) continue;
    const person =
      row.requester === undefined
        ? !acting.some((window) => window.from <= row.at && row.at <= window.to)
        : row.requester === "person";
    if (!person) continue;
    const when = new Date(row.at).toISOString();
    if (row.kind === undefined) {
      warn(
        `the person's write ${row.meaning} at ${when} never settled (${row.phase}): not written`,
      );
      continue;
    }
    let after = "start";
    for (const place of places) if (place.at <= row.at) after = place.id;
    const during = running.find((window) => window.from < row.at && row.at < window.to);
    if (during !== undefined)
      warn(
        `the person's write ${row.meaning} at ${when} came while ${during.id} ran, so its place is a guess: written after ${after}`,
      );
    if (row.at > end)
      warn(
        `the person's write ${row.meaning} at ${when} came after the last turn ended: written after ${after}`,
      );
    app.push({
      after,
      invocationId: row.invocationId,
      callableId: row.callable,
      version: row.version,
      args: row.args,
      meaning: row.meaning,
      recorded: { terminalKind: row.kind, ...(row.code === undefined ? {} : { code: row.code }) },
    });
  }
  return app;
}

/**
 * Each `{key, where}` at which a non-empty value of `env` appears in the scenario's text. The
 * finding names the key and the place, never the value.
 */
export function envFindings(scenario, env) {
  const values = [...(env ?? [])].filter(([, value]) => value !== "");
  if (values.length === 0) return [];
  const findings = [];
  for (const [where, text] of textsOf(scenario))
    for (const [key, value] of values) if (text.includes(value)) findings.push({ key, where });
  return findings;
}

/** The streamed saves whose preview can ask the person (a misfit question). */
const SAVES = new Set(["source_edit", "application_write", "apply_patch"]);
/** The row requests that can hold rows for the person (a row confirmation). */
const ROW_HOLDS = new Set(["data_update", "data_remove"]);
/**
 * The warnings of a row request that ran without a hold: a fill of empty values, and a change to
 * rows the calling chat created (`project-database-cleanup.ts`).
 */
const WRITTEN_AT_ONCE = new Set([
  "Fills empty values only; no stored value is overwritten.",
  "Changes only rows this chat created.",
  "Deletes only rows this chat created.",
]);
/** The `_meta` key of an `await_program` result's codec bytes (`AWAIT_PROGRAM_RESULT_CODEC_META`). */
const AWAIT_PROGRAM_CODEC = "io.karst/await-program-result";
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * A streamed save's preview answers, from its result's PREVIEW_NOTE: `{answer: {preview}}` with the
 * note's `consent`, `choices` and `renames`; `{fault}` for a note that names no answer (recorded
 * before notes held them); `undefined` with no note (the preview asked nothing).
 */
function previewAnswer(call) {
  const diagnostics = call.result.structured.diagnostics;
  const note = Array.isArray(diagnostics)
    ? diagnostics.find((row) => isRecord(row) && row.code === PREVIEW_NOTE)
    : undefined;
  if (note === undefined) return undefined;
  const params = isRecord(note.repair?.params) ? note.repair.params : {};
  const preview = {
    ...(typeof params.consent === "boolean" ? { consent: params.consent } : {}),
    ...(isRecord(params.choices) ? { choices: params.choices } : {}),
    ...(isRecord(params.renames) ? { renames: params.renames } : {}),
  };
  return Object.keys(preview).length === 0
    ? { fault: `has a ${PREVIEW_NOTE} note that records no answers` }
    : { answer: { preview } };
}

/**
 * A row request's answer, from its result (`DatabaseCleanupResultV1`): `{confirm}` for a
 * `completed` one that held rows (an operation id, and not one written at once with no hold);
 * `{decline}` for a `declined` one, unless the person declined by typing a message (`reply`), a
 * `{fault}`; `undefined` for any other outcome, which held nothing or cannot be told from a refusal
 * before a hold.
 */
function rowAnswer(call) {
  const { outcome, operationId, preview, reply } = call.result.structured;
  if (outcome === "declined")
    return reply === undefined
      ? { answer: { decline: true } }
      : { fault: "was declined by a typed message (a reply)" };
  if (
    outcome === "completed" &&
    typeof operationId === "string" &&
    !WRITTEN_AT_ONCE.has(preview?.dataLossWarning)
  )
    return { answer: { confirm: true } };
  return undefined;
}

/**
 * The recorded answer of a call that waits for the person, from its result's `structuredContent`
 * (`ScenarioAnswer`, the replay core): `{answer}`; `{fault}` when the result holds no answer a
 * replay can give (a typed reply, a cancel the person did not make, no result); `undefined` for a
 * call that holds nothing for the person: an argument refusal or a tool error (no question was
 * opened). A streamed save's answer is its preview's (`previewAnswer`), a row request's its hold's
 * (`rowAnswer`). An answered `await_program` keeps its result's codec bytes (`_meta`) as `encoded`:
 * they hold what the JSON `value` loses (a Date as text, an `undefined` field dropped).
 */
export function heldAnswer(call) {
  if (SAVES.has(call.tool))
    return call.result === undefined || call.result.isError ? undefined : previewAnswer(call);
  if (ROW_HOLDS.has(call.tool))
    return call.result === undefined || call.result.isError ? undefined : rowAnswer(call);
  if (call.tool !== "ask_questions" && call.tool !== "await_program") return undefined;
  if (call.result === undefined) return { fault: "has no result" };
  if (call.result.isError) return undefined;
  const { status, outcome, reason } = call.result.structured;
  if (outcome === "refused" || status === "refused") return undefined;
  if (status === "replied") return { fault: "was answered by a typed message (replied)" };
  if (call.tool === "ask_questions") {
    if (status === "answered") return { answer: { answers: call.result.structured.answers } };
    if (status === "skipped") return { answer: { skipped: true } };
  } else {
    if (status === "answered") {
      const encoded = call.result.meta?.[AWAIT_PROGRAM_CODEC];
      return {
        answer: {
          value: call.result.structured.value,
          ...(typeof encoded === "string" ? { encoded } : {}),
        },
      };
    }
    if (status === "cancelled" && reason === "user") return { answer: { cancelled: true } };
    if (status === "cancelled")
      return { fault: `was cancelled (${String(reason)}), not by the person` };
  }
  const ended = status ?? outcome;
  return { fault: ended === undefined ? "ended with no status" : `ended ${JSON.stringify(ended)}` };
}

/**
 * A photo call's `structuredContent`, which a replay answers it with in place of a search; undefined
 * for another tool, a tool error, or a result of another shape (`heldCallFault` then refuses it).
 */
function photoResult(call) {
  if (!PHOTO_TOOLS.has(call.tool) || call.result === undefined || call.result.isError)
    return undefined;
  return isPhotoResult(call.result.structured) ? call.result.structured : undefined;
}

/**
 * A `data_create` call's recorded ids (`{ids}`), which a replay writes in place of new ones (R4);
 * undefined for another tool, a tool error, or a result that created no rows.
 */
function rowsResult(call) {
  if (call.tool !== ROWS_TOOL || call.result === undefined || call.result.isError) return undefined;
  const result = { ids: call.result.structured.ids };
  return isRowsResult(result) ? result : undefined;
}

/**
 * An `app_act` call's recorded step results (`{steps}`) when one of them was refused: a replay
 * answers that step with its recorded result and does not run it. Undefined for another tool, a tool
 * error, or an act whose steps all ran.
 */
function actResult(call) {
  if (call.tool !== ACT_TOOL || call.result === undefined || call.result.isError) return undefined;
  const result = { steps: call.result.structured.steps };
  return isActResult(result) && result.steps.some((step) => step.outcome !== "ok")
    ? result
    : undefined;
}

/** A result's text as the model read it: its text blocks joined with a newline, as Pi sends them. */
const modelText = (content) =>
  (content ?? [])
    .filter((block) => block?.type === "text")
    .map((block) => block.text)
    .join("\n");

/** Stop reasons of a message that ended as a model step ends. */
const STOPPED = new Set(["toolUse", "stop"]);
const plural = (n, word) => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

/**
 * The scenario of the project's conversation `conversation` (or its only one). `firstFiles`
 * resolves to the first accepted revision's source files as path → text; `warn` takes each
 * one-line warning, named by `show`'s turn and call numbers:
 *
 * - not written: a turn with no assistant message, a message with no text, reasoning or call
 *   (except a turn's last one stopped `stop`, written empty, unwarned), a prompt's images,
 *   redacted reasoning;
 * - refused: an automatic continuation with no recorded details;
 * - written: a steer (sent while the run went on; it replays as an ordinary turn), a call with no
 *   result, a message whose stop reason is neither `toolUse` nor `stop`, a call that sends values a
 *   service minted (`unreplayable`) that no earlier result returned.
 *
 * A call that sends minted values an earlier result returned gets `translate` (`translationsOf`, the
 * replay core), and a `data_create` its created `ids` as `result`.
 *
 * An automatic continuation is written as a `continuation` turn with its recorded note as `prompt`
 * and its record's `details`, both as recorded. A turn whose last message is empty and stopped
 * `aborted` (the person's Stop) and that no continuation follows gets `stopped: true`; that empty
 * message is not written and not warned about. Call ids are `callId(turn, step)` of the scenario's
 * own turns, so they equal `show`'s until a turn is left out.
 *
 * `rebase` (`{starter?}`, `--rebase-start`, design D24) writes a bare start of the starter
 * `.karst/starter.json` records, else of `rebase.starter`: no `files`. A named starter other than
 * the recorded one, none at all, or one `starterFiles` cannot read from this checkout throws. It
 * warns that the start was rebased, and how revision 0 compares with the starter's files today
 * (`rebaseNote`); a history store that does not open only skips that comparison.
 *
 * `bashAsSource` rewrites each bash call that wrote project source as the `source_edit` call making
 * the same change (`bashWritesAsSource`, over the history `revisions` resolves to), warning about
 * each it leaves as bash.
 */
export async function scenarioOf(
  project,
  {
    conversation,
    firstFiles = readFirstRevisionFiles,
    starterFiles = readStarterFiles,
    warn = () => {},
    rebase,
    bashAsSource = false,
    revisions = readRevisions,
  } = {},
) {
  const run = readConversation(project, conversation);
  const { config, starter: record } = projectSettings(project);
  const recorded = typeof record?.starter === "string" ? record.starter : undefined;
  if (rebase?.starter !== undefined && recorded !== undefined && rebase.starter !== recorded)
    throw new Error(
      `--starter ${rebase.starter}: the project records the ${recorded} starter (.karst/starter.json)`,
    );
  const starter = recorded ?? rebase?.starter;
  if (rebase !== undefined && starter === undefined)
    throw new Error(
      "--rebase-start: the project records no starter (.karst/starter.json); name it with --starter NAME",
    );
  if (rebase !== undefined) {
    let own;
    try {
      own = await starterFiles(starter);
    } catch (error) {
      throw new Error(
        `--rebase-start: the ${starter} starter does not read from this checkout's catalog (${String(error?.message)})`,
      );
    }
    warn(
      `start rebased onto the bare ${starter} starter: the release check compares only each call's status, codes and answer`,
    );
    warn(await rebaseNote(project, starter, own, firstFiles));
  }
  const env = readEnv(project);
  const turns = [];
  /** Where a person's write can follow, in play order (`appWritesOf`). */
  const places = [];
  /** Each written call's id and result text, in call order: what a later minted value is found in. */
  const earlier = [];
  /** The finished run's call of each written call id. */
  const rawOf = new Map();
  for (const [index, turn] of run.turns.entries()) {
    const name = `turn ${String(index + 1)}`;
    const continuation = turn.kind === "continuation";
    if (continuation && turns.length === 0) {
      warn(`${name} is an automatic continuation with no turn before it: not written`);
      continue;
    }
    // The service sends a continuation turn with its recorded details; without them none can be sent.
    if (continuation && turn.details === undefined)
      throw new Error(
        `${name} is an automatic continuation with no recorded details (no karst-continuation entry): a replay cannot send it, so no scenario is written`,
      );
    // The person's Stop: an empty message Pi records `aborted`, with no continuation after it.
    const lastMessage = turn.messages.at(-1);
    const stopped =
      lastMessage !== undefined &&
      lastMessage.stopReason === "aborted" &&
      lastMessage.calls.length === 0 &&
      lastMessage.text === undefined &&
      lastMessage.reasoning === undefined &&
      run.turns[index + 1]?.kind !== "continuation";
    if (turn.kind === "steer")
      warn(`${name} was sent while the run went on (a steer): written as an ordinary turn`);
    if (turn.images !== undefined)
      warn(`${name}'s prompt carried ${plural(turn.images, "image")}: not written`);
    const number = turns.length + 1;
    const messages = [];
    for (const [step, message] of turn.messages.entries()) {
      const at = `${name} message ${String(step + 1)}`;
      if (message.redacted !== undefined)
        warn(`${at} has ${plural(message.redacted, "redacted reasoning part")}: not written`);
      const empty =
        message.calls.length === 0 && message.text === undefined && message.reasoning === undefined;
      // A turn's empty final answer is written: the replay answers the turn's last request with it,
      // so the turn ends as recorded and a continuation after it follows.
      if (empty && message === lastMessage && message.stopReason === "stop") {
        messages.push(message.ms === undefined ? {} : { ms: message.ms });
        continue;
      }
      if (empty) {
        if (stopped && message === lastMessage) continue;
        warn(
          `${at} has no text, reasoning or call (stop reason ${String(message.stopReason)}): not written`,
        );
        continue;
      }
      if (!STOPPED.has(message.stopReason))
        warn(`${at} stopped with ${String(message.stopReason)}: written`);
      const translations = new Map();
      for (const call of message.calls) {
        if (call.result === undefined)
          warn(`${call.id} ${call.tool} has no result: written with no recorded`);
        const { translate, missed } = translationsOf(call.tool, call.arguments, earlier);
        if (translate.length > 0) translations.set(call, translate);
        if (missed.length > 0)
          warn(
            `${call.id} ${call.tool} sends values minted per project that no earlier result returned (or that need two sources), so it is unreplayable: ${missed.join(", ")}`,
          );
      }
      const written = message.calls.map((call) => {
        const held = call.result === undefined ? undefined : heldAnswer(call);
        const result = photoResult(call) ?? rowsResult(call) ?? actResult(call);
        const translate = translations.get(call);
        if (held?.fault !== undefined)
          warn(`${call.id} ${call.tool} ${held.fault}: written with no answer`);
        rawOf.set(callId(number, call.step), call);
        return {
          id: callId(number, call.step),
          tool: call.tool,
          arguments: call.arguments,
          ...(call.result === undefined ? {} : { recorded: call.result.recorded }),
          ...(held?.answer === undefined ? {} : { answer: held.answer }),
          ...(result === undefined ? {} : { result }),
          ...(translate === undefined ? {} : { translate }),
        };
      });
      // The model read these results before its next message: a later call may send their values.
      for (const [index, call] of message.calls.entries())
        if (call.result !== undefined)
          earlier.push({ id: written[index].id, text: modelText(call.result.content) });
      messages.push({
        ...(message.ms === undefined ? {} : { ms: message.ms }),
        ...(message.text === undefined ? {} : { text: message.text }),
        ...(message.reasoning === undefined ? {} : { reasoning: message.reasoning }),
        ...(message.calls.length === 0 ? {} : { calls: written }),
      });
    }
    if (messages.length === 0) {
      warn(`${name} has no assistant message: not written`);
      continue;
    }
    places.push({ id: `t${String(number)}`, at: turn.at });
    for (const message of turn.messages)
      for (const call of message.calls)
        if (call.result !== undefined)
          places.push({ id: callId(number, call.step), at: call.result.at });
    turns.push(
      continuation
        ? {
            kind: "continuation",
            prompt: turn.prompt,
            details: turn.details ?? {},
            ...(stopped ? { stopped: true } : {}),
            messages,
          }
        : {
            prompt: turn.prompt,
            ...(turn.route === undefined ? {} : { route: turn.route }),
            ...(stopped ? { stopped: true } : {}),
            messages,
          },
    );
  }
  const database = config?.data?.database?.kind;
  const app = appWritesOf(project, run, places, warn);
  const converted = bashAsSource
    ? (
        await bashWritesAsSource({ turns }, rawOf, {
          revisions: await revisions(project),
          answerOf: heldAnswer,
          warn,
        })
      ).scenario.turns
    : turns;
  return {
    source: {
      project: run.project,
      model: run.model,
      ...(run.name === undefined ? {} : { name: run.name }),
    },
    start: {
      ...(starter === undefined ? {} : { starter }),
      ...(rebase === undefined ? { files: await firstFiles(project) } : {}),
      ...(typeof database === "string" ? { database } : {}),
      ...(config?.authoring?.nativeFilesystem === true ? { sourceMode: "folder" } : {}),
      ...(env === undefined ? {} : { envKeys: [...new Set(env.map(([key]) => key))] }),
    },
    turns: converted,
    ...(app.length === 0 ? {} : { app }),
  };
}

/**
 * How the project's revision 0 (`firstFiles`) compares with the starter `name`'s files today
 * (`own`): the differing paths, or that none differ, so an unneeded rebase shows. A missing or
 * unopenable history store says the comparison was skipped.
 */
async function rebaseNote(project, name, own, firstFiles) {
  const skipped = `revision 0 is not compared with today's ${name} starter`;
  if (!existsSync(join(project, ".karst", "state", "accepted-history")))
    return `the project has no history store: ${skipped}`;
  let first;
  try {
    first = await firstFiles(project);
  } catch {
    return `the history store does not open here: ${skipped}`;
  }
  const differing = starterDiffering(first, own);
  return differing.length === 0
    ? `revision 0 equals today's ${name} starter: no file differs, so the rebase changes nothing`
    : `revision 0 differs from today's ${name} starter at ${differing.join(", ")}`;
}

/** The starter `name`'s own source files as path → text, read from this checkout's catalog. */
export async function readStarterFiles(name) {
  const { register } = await import("tsx/esm/api");
  register();
  const { readStarter, startersDirectory } = await import(
    new URL("../../packages/catalog/src/starters.ts", import.meta.url).href
  );
  return Object.fromEntries(
    readStarter(name, startersDirectory()).files.map((file) => [file.path, file.content]),
  );
}

/**
 * The curated form of a `scenario` `scenarioOf` extracted (design section 4): no `source.project`, no `files`
 * (the start is its starter's, bare), no empty `envKeys`, and `replay` (`{title, description}`)
 * when given. Throws listing each fault: a start that is not a bare starter (no `starter`, or
 * `files` other than `starterFiles(starter)` resolves to), a `.env` key, and each call no replay
 * can answer (`heldCallFault`, the replay core: a held call with no `answer`, a typed reply, an
 * `await_program` with a minted `programId`).
 */
export async function curate(scenario, { starterFiles = readStarterFiles, replay } = {}) {
  const faults = [];
  const { files, envKeys, ...start } = scenario.start;
  if (start.starter === undefined) faults.push("start names no starter");
  else if (files !== undefined) {
    const differing = starterDiffering(files, await starterFiles(start.starter));
    if (differing.length > 0)
      faults.push(
        `start is not the bare ${start.starter} starter: ${differing.join(", ")} differ from its own files`,
      );
  }
  if ((envKeys ?? []).length > 0)
    faults.push(`the project's .env holds ${plural(envKeys.length, "key")}: ${envKeys.join(", ")}`);
  for (const turn of scenario.turns)
    for (const message of turn.messages)
      for (const call of message.calls ?? []) {
        const fault = heldCallFault(call);
        if (fault !== undefined) faults.push(fault);
      }
  if (faults.length > 0)
    throw new Error(
      `the run cannot be curated:\n${faults.map((fault) => `  ${fault}`).join("\n")}`,
    );
  const source = { ...scenario.source };
  delete source.project;
  return {
    ...(replay === undefined ? {} : { replay }),
    source,
    start,
    turns: scenario.turns,
    ...(scenario.app === undefined ? {} : { app: scenario.app }),
  };
}

/**
 * The checked scenario of `project`: `scenarioOf`, curated when `options.curated` gives `curate`'s
 * options, refused when it carries a value of the project's `.env`. `pnpm spawn --replay PROJECT`
 * plays it without writing a file.
 */
export async function checkedScenarioOf(project, options = {}) {
  const extracted = await scenarioOf(project, options);
  const scenario =
    options.curated === undefined ? extracted : await curate(extracted, options.curated);
  const findings = envFindings(scenario, readEnv(project));
  if (findings.length > 0)
    throw new Error(
      `a value of the project's .env appears in the scenario, so it is not written:\n${findings
        .map(({ key, where }) => `  ${key} in ${where}`)
        .join("\n")}`,
    );
  checkScenario(scenario);
  return scenario;
}

/**
 * Writes the scenario of `project` (`checkedScenarioOf`) to `output`, which must not exist and must
 * lie outside the project. Resolves to `{turns, calls, files}` counts.
 */
export async function extractTo(project, output, options = {}) {
  const inside = relative(resolve(project), resolve(output));
  if (!(inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)))
    throw new Error(`${output} is inside the project; extract writes nothing into it`);
  if (existsSync(output)) throw new Error(`${output} exists; extract never overwrites a file`);
  const scenario = await checkedScenarioOf(project, options);
  writeFileSync(output, `${JSON.stringify(scenario, null, 2)}\n`, { flag: "wx" });
  return {
    turns: scenario.turns.length,
    calls: scenario.turns.reduce(
      (sum, turn) =>
        sum + turn.messages.reduce((n, message) => n + (message.calls?.length ?? 0), 0),
      0,
    ),
    files: Object.keys(scenario.start.files ?? {}).length,
  };
}

/** Runs `extract` on `argv`; resolves to the exit code. A usage fault throws. */
export async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: "string" },
      conversation: { type: "string" },
      curated: { type: "boolean" },
      "rebase-start": { type: "boolean" },
      starter: { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      "bash-as-source": { type: "boolean" },
    },
  });
  const usage =
    "usage: extract PROJECT --output FILE [--conversation ID] [--rebase-start [--starter NAME]] [--curated [--title TEXT --description TEXT]] [--bash-as-source]";
  if (positionals.length !== 1 || values.output === undefined) throw new Error(usage);
  if (values.starter !== undefined && values["rebase-start"] !== true)
    throw new Error(`--starter goes with --rebase-start; ${usage}`);
  const head = [values.title, values.description];
  if (
    head.some((text) => text !== undefined) &&
    (values.curated !== true || head.includes(undefined))
  )
    throw new Error(`--title and --description go together, with --curated; ${usage}`);
  const output = resolve(values.output);
  const { turns, calls, files } = await extractTo(resolve(positionals[0]), output, {
    conversation: values.conversation,
    bashAsSource: values["bash-as-source"] === true,
    warn: (line) => process.stderr.write(`extract: ${line}\n`),
    ...(values["rebase-start"] === true
      ? { rebase: values.starter === undefined ? {} : { starter: values.starter } }
      : {}),
    ...(values.curated === true
      ? {
          curated:
            values.title === undefined
              ? {}
              : { replay: { title: values.title, description: values.description } },
        }
      : {}),
  });
  process.stdout.write(
    `wrote ${output}: ${String(turns)} turns, ${String(calls)} calls, ${String(files)} start files\n`,
  );
  return 0;
}
