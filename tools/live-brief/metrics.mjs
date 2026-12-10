/**
 * Per-trial metrics of a prompt-variant comparison (design `archive/prompt-variant-evals.md` §3), read from
 * the trial's project through `tools/replay/finished-run.mjs` and from its report entry.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  journalCounts,
  projectSettings,
  readConversation,
  readJournal,
  withAppDatabase,
} from "../replay/finished-run.mjs";

import { containsText, seedRowsVerdict } from "./helpers.mjs";
import { armLogProblem } from "./trial.mjs";

const BRIEFS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "briefs.json"), "utf8"),
);

/** The mutations whose first `saved` or `refused` result is a write; `bash` is not one. */
const WRITE_TOOLS = new Set(["source_edit", "apply_patch", "application_write"]);
const SOURCE_EDITS = new Set(["source_edit", "apply_patch"]);
/**
 * The journal's settled kinds other than `succeeded` (`invocation-journal-pg.ts`). A row still
 * `accepted`, `attempting` or `committed` when the trial's service stopped has not failed.
 */
const FAILED_KINDS = new Set(["failed", "rejected", "kept-writes", "outcome-unknown"]);

/**
 * The guidance `guidance-inline` puts in the prompt: solid's footgun section, and the whole of
 * topics `gaps-and-restrictions` and `design`.
 */
export function isIncludedGuidance({ topic, section } = {}) {
  if (topic === "gaps-and-restrictions" || topic === "design") return true;
  return (
    topic === "solid" &&
    typeof section === "string" &&
    section.trim().toLowerCase() === "what changed from 1.x (the ai footgun list)"
  );
}

/** The trial's project: the directory under `trialDir` that holds `.karst/state/conversations`. */
export function trialProject(trialDir) {
  const found = readdirSync(trialDir, { withFileTypes: true }).filter(
    (entry) =>
      entry.isDirectory() && existsSync(join(trialDir, entry.name, ".karst/state/conversations")),
  );
  if (found.length !== 1) {
    throw new Error(`${trialDir} holds ${String(found.length)} projects with conversations`);
  }
  return join(trialDir, found[0].name);
}

const KARST_DB_IMPORT = /\bfrom\s*["']karst\/db["']/u;
const COLLECTION_CALL = /(?<![\w$.])collection\s*\(/gu;
const NAMESPACE_IMPORT = /\bimport\s*\*\s*as\s+([\w$]+)\s+from\s*["']karst\/db["']/gu;

/** `X.collection(` calls for each `import * as X from "karst/db"` in `text`. */
function namespaceCollections(text) {
  let count = 0;
  for (const [, name] of text.matchAll(NAMESPACE_IMPORT)) {
    const escaped = name.replace(/\$/gu, "\\$");
    count +=
      text.match(new RegExp(`(?<![\\w$.])${escaped}\\s*\\.\\s*collection\\s*\\(`, "gu"))?.length ??
      0;
  }
  return count;
}

/**
 * Each `src/**\/*.{js,jsx,ts,tsx}` file of `project` outside `node_modules`, as `{path, text}`;
 * `path` is relative to the project, with `/`.
 */
export function sourceFiles(project) {
  const source = join(project, "src");
  if (!existsSync(source)) return [];
  return readdirSync(source, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.[jt]sx?$/u.test(entry.name) &&
        !entry.parentPath.split(/[\\/]/u).includes("node_modules"),
    )
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return {
        path: relative(project, path).split(sep).join("/"),
        text: readFileSync(path, "utf8"),
      };
    });
}

/**
 * The `collection(` declarations in the `.ts` and `.tsx` files of `files` (`sourceFiles`) that
 * import from `"karst/db"`: bare `collection(` calls, and `X.collection(` calls when the file has
 * `import * as X from "karst/db"`, the two forms Karst lowers. A heuristic text scan of the
 * project's final source, not an analysis: it counts every such call in such a file, also one in a
 * comment or a string, and misses an aliased import (`collection as c`). Whether the app reads and
 * writes the collection is not checked.
 */
export function countCollections(files) {
  let count = 0;
  for (const { path, text } of files) {
    if (!/\.tsx?$/u.test(path) || !KARST_DB_IMPORT.test(text)) continue;
    count += (text.match(COLLECTION_CALL)?.length ?? 0) + namespaceCollections(text);
  }
  return count;
}

/**
 * Whether every one of `seeds` is a string value, matched as whole words (`containsText`), in a
 * row of an app table (any table but `karst_*` and `sqlite_*`) of the project's SQLite database.
 * False when the database file is absent; null when the project's database is not SQLite or its
 * file cannot be read.
 */
export function seedRowsOf(project, seeds) {
  const kind = projectSettings(project).config?.data?.database?.kind ?? "sqlite";
  if (kind !== "sqlite") return null;
  const found = new Set();
  try {
    withAppDatabase(project, (database) => {
      const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      for (const { name } of tables) {
        if (/^(?:karst_|sqlite_)/u.test(String(name))) continue;
        const quoted = `"${String(name).replaceAll('"', '""')}"`;
        const rows = database.prepare(`SELECT * FROM ${quoted}`);
        // An integer above 2^53 would throw on a number read; seeds are strings.
        rows.setReadBigInts(true);
        for (const row of rows.all()) {
          for (const value of Object.values(row)) {
            if (typeof value !== "string") continue;
            for (const seed of seeds) if (containsText(value, seed)) found.add(seed);
          }
        }
      }
    });
  } catch {
    // A corrupt or unopenable file proves neither way.
    return null;
  }
  return found.size === seeds.length;
}

/**
 * Where a records brief's app keeps its records: `collection-with-rows` (a collection, and the
 * brief's seeds are rows), `collection-without-rows`, `collection` (a brief with no seeds, or a
 * database other than SQLite or unreadable), else `localStorage` when `src` names it, else `component-state`.
 */
export function storageLabel({ collections, seedRows, localStorage }) {
  if (collections > 0) {
    if (seedRows === null) return "collection";
    return seedRows ? "collection-with-rows" : "collection-without-rows";
  }
  return localStorage ? "localStorage" : "component-state";
}

/** The template tools. */
const TEMPLATE_CALL = /^(?:template_|assembly_)/u;
const PATCH_TARGET = /^\*\*\* (?:Update|Delete) File: (.+)$/gmu;
const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gmu;
const TEMPLATE_MARKER = /@template-instance(?:-member)?\b/u;
const list = (value) => (Array.isArray(value) ? value : []);
const modulePath = (path) =>
  String(path)
    .trim()
    .replace(/^\.?\//u, "");
const increment = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/**
 * The module paths a `source_edit` (`files[].path`) or `apply_patch` (`*** Add|Update|Delete
 * File:` and `*** Move to:` headers) call names.
 */
const editedFiles = (call) =>
  (call.tool === "source_edit"
    ? list(call.arguments?.files).map((file) => file?.path)
    : [...String(call.arguments?.patch ?? "").matchAll(PATCH_FILE)].map((match) => match[1])
  )
    .filter((path) => path !== undefined)
    .map(modulePath);

/**
 * The index of the turn that opens the first follow-up step: a person's next message, `prompt` or
 * `steer` (a run recorded before turn ends were), after the brief's. -1 when there is none.
 */
const followUpIndex = (run) =>
  run.turns.findIndex((turn, index) => index > 0 && turn.kind !== "continuation");

/**
 * Scaffold metrics (design `scaffold-first.md` §3) over every call of the conversation `run`
 * (`readConversation`):
 *
 * - `structuralOps`: `{saved, refused}`. `saved` counts the operations of saved
 *   `application_write` calls by `kind`; `refused` counts refused or erroring calls by diagnostic
 *   code, once per code per call (`error` for an erroring call with no code).
 * - `editedScaffold`: the paths of saved `source_edit` calls (`files[].path`) and the `*** Update
 *   File:` and `*** Delete File:` headers of saved `apply_patch` calls that name a module an
 *   earlier saved `application_write` reported (its result's `paths` and `modules[].path`).
 * - `unclassifiedEdits`: `bash` calls whose edit was saved, after the first saved
 *   `application_write`.
 * - `handEdits`: saved `source_edit` and `apply_patch` calls and `bash` calls whose edit was saved,
 *   over the whole conversation; `handEditsByStep` splits them into `build` (the brief's message
 *   and its continuations) and `followUp` (every follow-up step). `handEditFiles`: the distinct
 *   paths those `source_edit`
 *   (`files[].path`) and `apply_patch` (`*** Add|Update|Delete File:` and `*** Move to:` headers)
 *   calls name, sorted; a `bash` edit names none. A saved `accept_draft` counts once, in its
 *   step, when the draft holds a drafted `source_edit` or `apply_patch` made since the last saved
 *   write or `discard_draft`, and adds those calls' files; a draft only `application_write` made
 *   counts nothing.
 * - `templateCalls`: calls of the template tools (`template_*`, `assembly_*`); `searchedFirst`,
 *   whether `template_search` ran before the first write call (`source_edit`, `apply_patch` or
 *   `application_write`, whatever its result).
 */
export function scaffoldMetrics(run) {
  const structuralOps = { saved: {}, refused: {} };
  const scaffold = new Set();
  let applied = false;
  let wrote = false;
  let editedScaffold = 0;
  let unclassifiedEdits = 0;
  let templateCalls = 0;
  let searchedFirst = false;
  const handEditsByStep = { build: 0, followUp: 0 };
  const handEditFiles = new Set();
  // The files of each drafted source_edit or apply_patch since the last save or discard.
  let pendingDraft = [];
  const followUp = followUpIndex(run);
  const calls = run.turns.flatMap((turn, index) =>
    turn.messages.flatMap((item) =>
      item.calls.map((call) => ({
        call,
        step: followUp >= 0 && index >= followUp ? "followUp" : "build",
      })),
    ),
  );
  for (const { call, step } of calls) {
    if (TEMPLATE_CALL.test(call.tool)) templateCalls += 1;
    if (call.tool === "template_search" && !wrote) searchedFirst = true;
    if (WRITE_TOOLS.has(call.tool)) wrote = true;
    if (call.result === undefined) continue;
    const { recorded, structured } = call.result;
    // A draft's raw status: `outcomeOf` reads a draft with diagnostics as `refused`.
    if (SOURCE_EDITS.has(call.tool) && structured.status === "drafted") {
      pendingDraft.push(editedFiles(call));
    } else if (call.tool === "accept_draft" && recorded.status === "saved") {
      if (pendingDraft.length > 0) {
        handEditsByStep[step] += 1;
        for (const path of pendingDraft.flat()) handEditFiles.add(path);
      }
      pendingDraft = [];
    } else if (call.tool === "discard_draft") {
      pendingDraft = [];
    } else if (WRITE_TOOLS.has(call.tool) && recorded.status === "saved") {
      pendingDraft = [];
    }
    if (call.tool === "application_write") {
      if (recorded.status === "saved") {
        applied = true;
        for (const operation of list(call.arguments?.operations))
          increment(structuralOps.saved, String(operation?.kind));
        for (const change of list(structured.modules)) scaffold.add(modulePath(change?.path));
      } else if (recorded.status === "refused" || recorded.status === "error") {
        for (const code of recorded.codes.length > 0 ? recorded.codes : [recorded.status])
          increment(structuralOps.refused, code);
      }
    } else if (recorded.status === "saved" && SOURCE_EDITS.has(call.tool)) {
      const patch = String(call.arguments?.patch ?? "");
      const paths =
        call.tool === "source_edit"
          ? list(call.arguments?.files).map((file) => file?.path)
          : [...patch.matchAll(PATCH_TARGET)].map((match) => match[1]);
      editedScaffold += paths.filter((path) => scaffold.has(modulePath(path))).length;
      handEditsByStep[step] += 1;
      for (const path of editedFiles(call)) handEditFiles.add(path);
    } else if (call.tool === "bash" && list(structured.rows)[0]?.edit?.status === "saved") {
      handEditsByStep[step] += 1;
      if (applied) unclassifiedEdits += 1;
    }
  }
  return {
    structuralOps,
    editedScaffold,
    unclassifiedEdits,
    handEdits: handEditsByStep.build + handEditsByStep.followUp,
    handEditsByStep,
    handEditFiles: [...handEditFiles].sort(),
    templateCalls,
    searchedFirst,
  };
}

/**
 * Every design §3 metric of one trial. `trialReport` is its entry in the run's `report.json`;
 * `arms` the run's arms as `{id, instructionSet, promptMarker?}` (the report's `arms`).
 *
 * - Arm check: `armLogProblem` reruns over the finished project's activity log and saved prompts,
 *   so every attach counts, also those the trial did not check (after a send that threw, during
 *   the follow-up's audit, a run no turn waited for). A failure makes `status` `invalid`, with
 *   `armCheck` and `reason`; a trial already `invalid` keeps its own.
 * - Seed rows: an `ok` trial whose brief has `seeds` is re-scored by `seedRowsVerdict` over the
 *   final database (`seedRows`): `failed` when a seed is in no app row, `inconclusive` when the
 *   database is not read, with `reason` `rows reread: ...`.
 *
 * - Primary: `requestsToFirstSave` (assistant messages up to and including the one whose call
 *   came back `saved` first) and `callsToFirstSave` (tool calls up to and including that call),
 *   in the build step: the brief's message and its automatic continuations, up to the person's
 *   next message. Null when the build step saved nothing.
 * - Mechanism and skipped reading: `includedFetches` and `otherFetches`, `get_guidance` calls in
 *   the whole conversation.
 * - Guardrails: `refusals` (write results `refused` or `error`; `repeatRefusals` those marked as
 *   repeating the previous refusal; `refusalCodes` those calls by diagnostic code, once per code per
 *   call, `refused` or `error` for one with no code), `questionsCancelled`, `questions` (the
 *   `ask_questions` calls asked and answered and how each question was answered, `emptyQuestions`
 *   in helpers.mjs; `buildQuestions` the build step's; null in a report recorded before the harness
 *   answered them), `dataConfirmations` (held
 *   row changes the follow-up steps confirmed, `confirmData` steps only), `misfitsMapped` (misfits
 *   those steps answered as their `mapMisfits` names them), `rendersFailed` (saves whose
 *   `rendered.outcome` is `failed`) and `rendersNotServed` (`not-observed` for reason
 *   `not-served`), `journalFailures` and `journalCodes` (rows settled other than `succeeded`, by
 *   code; null when the journal is not SQLite), `status` (the verdict).
 * - Descriptive: `turnsByKind`, `outputTokens`, `contextTokens` (input, cache read and cache
 *   write summed over requests), `msToFirstSave` (the build step's start to the first save's
 *   result) and the conversation's `promptDigests`.
 * - Records: `collections` (`countCollections` over the final project) and `recordsInCollection`,
 *   for a brief marked `records` in `briefs.json` whether `collections` is above 0, else null.
 *   An app that keeps its records in signals or `localStorage` has none. `buildRevisions`, the
 *   report's `build.revisions` (revisions the build step delivered; null when not reached).
 * - Follow-up steps: `followUpSteps`, `{planned, ran}`: `planned` the brief's step count in
 *   `briefs.json` (null for a brief no longer there), `ran` each step the report records, in order,
 *   as `{revisions, dataConfirmations, servedLatest, questions}`. A trial runs fewer steps than planned when a
 *   step fails or its build does.
 * - Storage: `localStorage` (whether a `sourceFiles` file names it), `seedRows` (`seedRowsOf` the
 *   brief's `seeds`; null when it has none) and, for a `records` brief, `storage`
 *   (`storageLabel`; else null).
 * - Scaffold: `scaffoldMetrics`, and `scaffolded`, the `sourceFiles` paths that carry a
 *   `@template-instance` or `@template-instance-member` marker.
 */
export function trialMetrics(trialDir, trialReport, arms = [trialReport.arm]) {
  const project = trialProject(trialDir);
  const run = readConversation(project, trialReport.conversationId ?? undefined);
  const arm = arms.find((item) => item.id === trialReport.arm.id) ?? trialReport.arm;
  const check = armLogProblem({ project, conversationId: run.id, arm, arms });
  const invalidated = trialReport.status !== "invalid" && check.problem !== undefined;
  const followUp = followUpIndex(run);
  const build = followUp < 0 ? run.turns : run.turns.slice(0, followUp);

  let requests = 0;
  let calls = 0;
  let firstSave;
  search: for (const turn of build) {
    for (const message of turn.messages) {
      requests += 1;
      for (const call of message.calls) {
        calls += 1;
        if (WRITE_TOOLS.has(call.tool) && call.result?.recorded.status === "saved") {
          firstSave = { requests, calls, ms: call.result.at - build[0].at };
          break search;
        }
      }
    }
  }

  const counts = {
    includedFetches: 0,
    otherFetches: 0,
    refusals: 0,
    repeatRefusals: 0,
    rendersFailed: 0,
    rendersNotServed: 0,
  };
  const refusalCodes = {};
  const turnsByKind = {};
  for (const turn of run.turns) {
    turnsByKind[turn.kind] = (turnsByKind[turn.kind] ?? 0) + 1;
    for (const call of turn.messages.flatMap((message) => message.calls)) {
      if (call.tool === "get_guidance") {
        counts[isIncludedGuidance(call.arguments) ? "includedFetches" : "otherFetches"] += 1;
      }
      const recorded = call.result?.recorded;
      if (!WRITE_TOOLS.has(call.tool) || recorded === undefined) continue;
      if (recorded.status === "refused" || recorded.status === "error") {
        counts.refusals += 1;
        if (call.result.repeat === true) counts.repeatRefusals += 1;
        for (const code of recorded.codes.length > 0 ? recorded.codes : [recorded.status])
          increment(refusalCodes, code);
      }
      if (recorded.status === "saved" && recorded.rendered?.outcome === "failed")
        counts.rendersFailed += 1;
      if (
        recorded.status === "saved" &&
        recorded.rendered?.outcome === "not-observed" &&
        recorded.rendered.reason === "not-served"
      )
        counts.rendersNotServed += 1;
    }
  }

  const journal = readJournal(project);
  const codes =
    journal.rows === undefined
      ? null
      : Object.fromEntries(
          Object.entries(
            journalCounts(journal.rows.filter((row) => FAILED_KINDS.has(row.kind))).codes,
          ).map(([code, { total }]) => [code, total]),
        );
  const tokens = trialReport.totals?.tokens ?? {};
  const files = sourceFiles(project);
  const collections = countCollections(files);
  const brief = Object.hasOwn(BRIEFS, trialReport.briefId) ? BRIEFS[trialReport.briefId] : {};
  const records = brief.records === true;
  const localStorage = files.some(({ text }) => /\blocalStorage\b/u.test(text));
  const seedRows = brief.seeds === undefined ? null : seedRowsOf(project, brief.seeds);
  const rows =
    !invalidated && trialReport.status === "ok"
      ? seedRowsVerdict(brief.seeds, seedRows)
      : undefined;
  return {
    id: trialReport.id,
    arm: trialReport.arm.id,
    briefId: trialReport.briefId,
    repetition: trialReport.repetition,
    block: trialReport.block ?? null,
    position: trialReport.position ?? null,
    status: invalidated ? "invalid" : (rows?.status ?? trialReport.status),
    armCheck: invalidated ? check.problem.check : (trialReport.armCheck ?? null),
    reason: invalidated
      ? `logs reread: ${check.problem.message}`
      : rows === undefined
        ? (trialReport.reason ?? null)
        : `rows reread: ${rows.reason}`,
    requestsToFirstSave: firstSave?.requests ?? null,
    callsToFirstSave: firstSave?.calls ?? null,
    ...counts,
    refusalCodes,
    questionsCancelled: trialReport.questionsCancelled ?? 0,
    questions: trialReport.questions ?? null,
    buildQuestions: trialReport.build?.questions ?? null,
    dataConfirmations: trialReport.dataConfirmations ?? 0,
    misfitsMapped: trialReport.misfitChoices?.length ?? 0,
    journalFailures:
      codes === null ? null : Object.values(codes).reduce((sum, count) => sum + count, 0),
    journalCodes: codes,
    turnsByKind,
    outputTokens: tokens.output ?? 0,
    contextTokens: (tokens.input ?? 0) + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0),
    msToFirstSave: firstSave?.ms ?? null,
    promptDigests: check.digests,
    collections,
    recordsInCollection: records ? collections > 0 : null,
    buildRevisions: trialReport.build?.revisions ?? null,
    followUpSteps: {
      planned: Array.isArray(brief.followUps) ? brief.followUps.length : null,
      ran: (trialReport.followUps ?? []).map((step) => ({
        revisions: step.revisions ?? null,
        dataConfirmations: step.dataConfirmations ?? 0,
        misfitsMapped: step.misfitChoices?.length ?? 0,
        servedLatest: step.servedLatest ?? null,
        questions: step.questions ?? null,
      })),
    },
    localStorage,
    seedRows,
    storage: records ? storageLabel({ collections, seedRows, localStorage }) : null,
    ...scaffoldMetrics(run),
    scaffolded: files.filter(({ text }) => TEMPLATE_MARKER.test(text)).map(({ path }) => path),
  };
}
