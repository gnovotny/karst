#!/usr/bin/env node
/**
 * Compares two arms of one live-brief run (design `archive/prompt-variant-evals.md` §6) and prints
 * Markdown: a per-trial table, the per-block differences, the primary's mean paired difference
 * with its 95% paired t interval and exact sign-flip p, guardrail counts per arm, the primary's
 * within-cell SD, and storage and scaffold totals per arm with a line per trial. With `--arm`, it
 * summarizes one arm of one or more runs instead, unpaired: a trial table with a run column, and
 * totals, cost and host per run.
 *
 *     node tools/live-brief/compare.mjs --run <id> --baseline <arm> --candidate <arm> [--runs <dir>]
 *     node tools/live-brief/compare.mjs --run <id> [--run <id> ...] --arm <arm> [--runs <dir>]
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { trialMetrics } from "./metrics.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNS = join(HERE, "../../.karst/performance-work/live-brief/runs");
const USAGE = [
  "usage: node tools/live-brief/compare.mjs --run <id> --baseline <arm> --candidate <arm> [--runs <dir>]",
  "       node tools/live-brief/compare.mjs --run <id> [--run <id> ...] --arm <arm> [--runs <dir>]",
].join("\n");

/** Two-sided 95% Student t quantiles for df 1-30; above 30 a Cornish-Fisher expansion. */
const T_975 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
];
export function tCritical(df) {
  if (df <= T_975.length) return T_975[df - 1];
  const z = 1.959964;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => sum(values) / values.length;
const squares = (values) => {
  const center = mean(values);
  return sum(values.map((value) => (value - center) ** 2));
};

/**
 * The paired statistics of block differences: mean, SD, the 95% paired t interval and the exact
 * two-sided sign-flip p, the share of all 2^n sign assignments whose |sum| is at least the
 * observed one (no seed, no sampling).
 */
export function pairedStats(differences) {
  const n = differences.length;
  if (n === 0) return { n, mean: null, sd: null, interval: null, p: null };
  const average = mean(differences);
  const sd = n > 1 ? Math.sqrt(squares(differences) / (n - 1)) : null;
  const half = sd === null ? null : (tCritical(n - 1) * sd) / Math.sqrt(n);
  const observed = Math.abs(sum(differences)) - 1e-9;
  let extreme = 0;
  for (let signs = 0; signs < 2 ** n; signs += 1) {
    let total = 0;
    for (let index = 0; index < n; index += 1) {
      total += signs & (1 << index) ? -differences[index] : differences[index];
    }
    if (Math.abs(total) >= observed) extreme += 1;
  }
  return {
    n,
    mean: average,
    sd,
    interval: half === null ? null : [average - half, average + half],
    p: extreme / 2 ** n,
  };
}

/**
 * The primary's within-cell SD: a cell is one (arm, brief), its trials the repetitions. Per arm
 * and pooled, sqrt(sum of within-cell squares / sum of (n - 1)), over cells of 2 or more.
 */
export function withinCellSd(rows) {
  const cells = new Map();
  for (const row of rows) {
    if (row.requestsToFirstSave === null) continue;
    const key = `${row.arm}\0${row.briefId}`;
    cells.set(key, [...(cells.get(key) ?? []), row]);
  }
  const pool = (selected) => {
    let total = 0;
    let df = 0;
    for (const cell of selected) {
      if (cell.length < 2) continue;
      total += squares(cell.map((row) => row.requestsToFirstSave));
      df += cell.length - 1;
    }
    return { sd: df === 0 ? null : Math.sqrt(total / df), df };
  };
  const byArm = {};
  for (const arm of new Set(rows.map((row) => row.arm))) {
    byArm[arm] = pool([...cells.values()].filter((cell) => cell[0].arm === arm));
  }
  return { byArm, pooled: pool([...cells.values()]) };
}

const UNCOUNTED = new Set(["invalid", "not-run"]);

/** `{key: n}` summed over `rows` by `pick(row)`. */
const tallyRows = (rows, pick) => {
  const totals = {};
  for (const row of rows) {
    for (const [key, count] of Object.entries(pick(row))) totals[key] = (totals[key] ?? 0) + count;
  }
  return totals;
};

/** Guardrail counts of one arm's counted trials (design §3). */
function guardrails(rows) {
  const counted = rows.filter((row) => !UNCOUNTED.has(row.status) && row.error === undefined);
  const trials = (test) => counted.filter(test).length;
  const codes = {};
  for (const row of counted) {
    for (const code of Object.keys(row.journalCodes ?? {})) codes[code] = (codes[code] ?? 0) + 1;
  }
  return {
    trials: counted.length,
    invalid: rows.filter((row) => row.status === "invalid").length,
    notRun: rows.filter((row) => row.status === "not-run").length,
    refusalsPerTrial: counted.length === 0 ? null : mean(counted.map((row) => row.refusals)),
    repeatRefusals: sum(counted.map((row) => row.repeatRefusals)),
    cancelledQuestion: trials((row) => row.questionsCancelled > 0),
    failedRender: trials((row) => row.rendersFailed + row.rendersNotServed > 0),
    failedJournalRow: trials((row) => (row.journalFailures ?? 0) > 0),
    // A build step that delivered no revision, however written (a bash save delivers one); with
    // no revision count, no saved write. Such a trial's block also leaves the primary, so an arm
    // that often saves nothing would look no worse there.
    noBuildSave: trials((row) =>
      typeof row.buildRevisions === "number"
        ? row.buildRevisions === 0
        : row.requestsToFirstSave === null,
    ),
    // A records brief's app whose final source declares no karst/db collection (metrics.mjs).
    // Only trials whose build step delivered a revision, however written (a bash-built app
    // counts); one that delivered nothing counts under noBuildSave instead.
    noCollection: trials(
      (row) => row.recordsInCollection === false && (row.buildRevisions ?? 0) > 0,
    ),
    journalCodes: codes,
    // Calls, not trials: each refused or erroring write's codes (metrics.mjs `refusalCodes`).
    refusalCodes: tallyRows(counted, (row) => row.refusalCodes ?? {}),
    ok: trials((row) => row.status === "ok"),
    failed: trials((row) => row.status === "failed"),
    inconclusive: trials((row) => row.status === "inconclusive"),
  };
}

/**
 * Storage and scaffold totals (metrics.mjs) of one arm's counted trials that have them: trials by
 * `storage` label, trials with `localStorage`, trials whose `seedRows` hold of those with seeds,
 * `structuralOps` summed by kind and code, the `editedScaffold`, `unclassifiedEdits`, `handEdits`
 * (with its build and follow-up parts), `handEditFiles` (each trial's distinct files) and
 * `templateCalls` sums, the `scaffolded` files and the trials with any, and trials `searchedFirst`.
 */
export function storageAndScaffold(rows) {
  const counted = rows.filter(
    (row) =>
      !UNCOUNTED.has(row.status) && row.error === undefined && row.structuralOps !== undefined,
  );
  const trials = (test) => counted.filter(test).length;
  const tally = (pick) => tallyRows(counted, pick);
  return {
    trials: counted.length,
    storage: tally((row) => (row.storage === null ? {} : { [row.storage]: 1 })),
    localStorage: trials((row) => row.localStorage),
    seedRows: trials((row) => row.seedRows === true),
    seeded: trials((row) => row.seedRows !== null),
    savedOps: tally((row) => row.structuralOps.saved),
    refusedOps: tally((row) => row.structuralOps.refused),
    editedScaffold: sum(counted.map((row) => row.editedScaffold)),
    unclassifiedEdits: sum(counted.map((row) => row.unclassifiedEdits)),
    handEdits: sum(counted.map((row) => row.handEdits)),
    handEditsBuild: sum(counted.map((row) => row.handEditsByStep.build)),
    handEditsFollowUp: sum(counted.map((row) => row.handEditsByStep.followUp)),
    handEditFiles: sum(counted.map((row) => row.handEditFiles.length)),
    scaffoldedFiles: sum(counted.map((row) => row.scaffolded.length)),
    scaffoldedTrials: trials((row) => row.scaffolded.length > 0),
    templateCalls: sum(counted.map((row) => row.templateCalls)),
    searchedFirst: trials((row) => row.searchedFirst),
  };
}

/**
 * Pairs `baseline` and `candidate` per block, one (repetition, brief), from per-trial rows
 * (`trialMetrics`, or `{arm, briefId, repetition, status, error?}` for a trial without one). A
 * block is dropped, with its reason, when a trial is missing, `invalid`, `not-run` or unreadable,
 * or saved nothing in its build step (the reason names each arm that did not).
 */
export function compareRows(rows, { baseline, candidate }) {
  const blocks = new Map();
  for (const row of rows) {
    if (row.arm !== baseline && row.arm !== candidate) continue;
    const key = `${String(row.repetition)}\0${row.briefId}`;
    const block = blocks.get(key) ?? { repetition: row.repetition, briefId: row.briefId };
    block[row.arm === baseline ? "baseline" : "candidate"] = row;
    blocks.set(key, block);
  }
  const kept = [];
  const dropped = [];
  for (const block of blocks.values()) {
    const why = (() => {
      for (const side of ["baseline", "candidate"]) {
        const row = block[side];
        if (row === undefined) return `no ${side} trial`;
        if (UNCOUNTED.has(row.status)) return `${side} ${row.status}`;
        if (row.error !== undefined) return `${side} unreadable: ${row.error}`;
      }
      const unsaved = [block.baseline, block.candidate]
        .filter((row) => row.requestsToFirstSave === null)
        .map((row) => row.arm);
      return unsaved.length === 0 ? undefined : `no build-step save: ${unsaved.join(", ")}`;
    })();
    if (why === undefined) {
      const difference = (field) => block.candidate[field] - block.baseline[field];
      kept.push({
        ...block,
        requests: difference("requestsToFirstSave"),
        calls: difference("callsToFirstSave"),
        included: difference("includedFetches"),
        other: difference("otherFetches"),
      });
    } else dropped.push({ repetition: block.repetition, briefId: block.briefId, reason: why });
  }
  const arms = [baseline, candidate];
  return {
    blocks: kept,
    dropped,
    primary: pairedStats(kept.map((block) => block.requests)),
    guardrails: Object.fromEntries(
      arms.map((arm) => [arm, guardrails(rows.filter((row) => row.arm === arm))]),
    ),
    scaffold: Object.fromEntries(
      arms.map((arm) => [arm, storageAndScaffold(rows.filter((row) => row.arm === arm))]),
    ),
    sd: withinCellSd(
      rows.filter(
        (row) => arms.includes(row.arm) && !UNCOUNTED.has(row.status) && row.error === undefined,
      ),
    ),
  };
}

const cell = (value, digits = 0) =>
  value === null || value === undefined
    ? "-"
    : typeof value === "number"
      ? value.toFixed(digits)
      : String(value);
/** Free text in a table cell: no pipe or line break splits the row. */
const prose = (value) =>
  value === null || value === undefined || value === ""
    ? "-"
    : String(value).replace(/\|/gu, "\\|").replace(/\s+/gu, " ");
const table = (headers, rows) =>
  [
    `| ${headers.join(" | ")} |`,
    `|${headers.map(() => "---").join("|")}|`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
/** `{key: n}` as `key n, ...`, or `-`. */
const counts = (value) =>
  Object.entries(value)
    .map(([key, count]) => `${key} ${String(count)}`)
    .join(", ") || "-";
const yes = (value) => (value === null ? "-" : value ? "yes" : "no");

/** A trial's collections; `0 (missing)` when its brief keeps records. */
const collectionsCell = (row) =>
  row.collections === undefined
    ? "-"
    : row.recordsInCollection === false
      ? `${String(row.collections)} (missing)`
      : String(row.collections);
/** A trial's hand edits as `total (build/follow-up)`. */
const handEditsCell = (row) =>
  row.handEdits === undefined
    ? "-"
    : `${String(row.handEdits)} (${String(row.handEditsByStep.build)}/${String(row.handEditsByStep.followUp)})`;

/**
 * A trial's follow-up steps as `ran/planned: revisions, ...`, each step's revisions with its
 * confirmed data changes and mapped misfits (`0+1 confirmed`, `1+1 mapped`); `-` for a row without
 * them.
 */
const followUpsCell = (row) => {
  const steps = row.followUpSteps;
  if (steps === undefined) return "-";
  const counts = `${String(steps.ran.length)}/${cell(steps.planned)}`;
  if (steps.ran.length === 0) return counts;
  const each = steps.ran.map(
    ({ revisions, dataConfirmations, misfitsMapped = 0 }) =>
      `${cell(revisions)}${dataConfirmations > 0 ? `+${String(dataConfirmations)} confirmed` : ""}${misfitsMapped > 0 ? `+${String(misfitsMapped)} mapped` : ""}`,
  );
  return `${counts}: ${each.join(", ")}`;
};

/**
 * A trial's `ask_questions` calls as `answered/asked`, then, when it answered any, its questions'
 * answers as `(recommended/first/free text)`; `-` for a row without them.
 */
const questionsCell = (row) => {
  const asked = row.questions;
  if (asked === undefined || asked === null) return "-";
  const counts = `${String(asked.answered)}/${String(asked.asked)}`;
  if (asked.answered === 0) return counts;
  return `${counts} (${String(asked.recommended)}/${String(asked.firstOption)}/${String(asked.freeText)})`;
};

/** Whether any of `rows` has a brief that keeps records. */
const hasRecords = (rows) => rows.some((row) => typeof row.recordsInCollection === "boolean");

/** The trial-table columns after a trial's identity, verdict and reason, by header. */
const METRIC_COLUMNS = [
  ["requests to save", (row) => cell(row.requestsToFirstSave)],
  ["calls to save", (row) => cell(row.callsToFirstSave)],
  ["included fetches", (row) => cell(row.includedFetches)],
  ["other fetches", (row) => cell(row.otherFetches)],
  [
    "refusals (repeat)",
    (row) =>
      row.refusals === undefined ? "-" : `${String(row.refusals)} (${String(row.repeatRefusals)})`,
  ],
  ["questions cancelled", (row) => cell(row.questionsCancelled)],
  ["questions answered/asked (recommended/first/free text)", questionsCell],
  ["data confirmed", (row) => cell(row.dataConfirmations)],
  ["misfits mapped", (row) => cell(row.misfitsMapped)],
  ["follow-ups run (revisions)", followUpsCell],
  [
    "renders failed/not-served",
    (row) =>
      row.rendersFailed === undefined
        ? "-"
        : `${String(row.rendersFailed)}/${String(row.rendersNotServed)}`,
  ],
  ["journal failures", (row) => cell(row.journalFailures)],
  ["turns", (row) => (row.turnsByKind === undefined ? "-" : counts(row.turnsByKind))],
  ["output tokens", (row) => cell(row.outputTokens)],
  ["context tokens", (row) => cell(row.contextTokens)],
  ["s to save", (row) => cell(row.msToFirstSave === null ? null : row.msToFirstSave / 1000, 1)],
  ["hand edits (build/follow-up)", handEditsCell],
  ["hand-edit files", (row) => cell(row.handEditFiles?.length)],
];
const metricHeaders = METRIC_COLUMNS.map(([header]) => header);
const metricCells = (row) => METRIC_COLUMNS.map(([, format]) => format(row));

/**
 * Guardrail table rows, one column per entry of `list` (`guardrails` results). `noCollection`
 * only when `records`.
 */
function guardrailLines(list, records) {
  const guard = (field, digits = 0) => [
    field,
    ...list.map((totals) => cell(totals[field], digits)),
  ];
  return [
    guard("trials"),
    guard("invalid"),
    guard("notRun"),
    guard("refusalsPerTrial", 2),
    guard("repeatRefusals"),
    ["refusalCodes", ...list.map((totals) => counts(totals.refusalCodes))],
    guard("cancelledQuestion"),
    guard("failedRender"),
    guard("failedJournalRow"),
    guard("noBuildSave"),
    ...(records ? [guard("noCollection")] : []),
    ["journalCodes", ...list.map((totals) => counts(totals.journalCodes))],
    guard("ok"),
    guard("failed"),
    guard("inconclusive"),
  ];
}

/**
 * Storage and scaffold table rows, one column per entry of `list` (`storageAndScaffold` results):
 * a sum with its mean per trial in parentheses.
 */
function scaffoldLines(list) {
  const line = (label, format) => [label, ...list.map(format)];
  const perTrial = (total, totals) =>
    `${String(total)} (${cell(totals.trials === 0 ? null : total / totals.trials, 2)})`;
  const opsCell = (tallied, totals) =>
    `${perTrial(sum(Object.values(tallied)), totals)}: ${counts(tallied)}`;
  return [
    line("trials", (totals) => String(totals.trials)),
    line("storage (records trials)", (totals) => counts(totals.storage)),
    line("localStorage", (totals) => String(totals.localStorage)),
    line("seedRows (of seeded)", (totals) => `${String(totals.seedRows)}/${String(totals.seeded)}`),
    line("structuralOps saved", (totals) => opsCell(totals.savedOps, totals)),
    line("structuralOps refused", (totals) => opsCell(totals.refusedOps, totals)),
    line("editedScaffold", (totals) => perTrial(totals.editedScaffold, totals)),
    line("unclassifiedEdits", (totals) => perTrial(totals.unclassifiedEdits, totals)),
    line(
      "handEdits (build/follow-up)",
      (totals) =>
        `${perTrial(totals.handEdits, totals)}: ${String(totals.handEditsBuild)}/${String(totals.handEditsFollowUp)}`,
    ),
    line("handEditFiles", (totals) => perTrial(totals.handEditFiles, totals)),
    line(
      "scaffolded files (trials)",
      (totals) =>
        `${perTrial(totals.scaffoldedFiles, totals)} in ${String(totals.scaffoldedTrials)}`,
    ),
    line("templateCalls", (totals) => perTrial(totals.templateCalls, totals)),
    line("searchedFirst", (totals) => String(totals.searchedFirst)),
  ];
}

const SCAFFOLD_NOTE =
  "Trials unless named a sum; a sum's mean per trial in parentheses. Invalid, not-run and unreadable trials are not counted.";

/** A trial's storage and scaffold metrics on one line. */
const scaffoldLine = (row) =>
  `- ${row.id}: storage ${cell(row.storage)}; localStorage ${yes(row.localStorage)}; seedRows ${yes(row.seedRows)}; saved ops ${counts(row.structuralOps.saved)}; refused ops ${counts(row.structuralOps.refused)}; editedScaffold ${String(row.editedScaffold)}; unclassifiedEdits ${String(row.unclassifiedEdits)}; handEdits ${handEditsCell(row)}; handEditFiles ${row.handEditFiles.join(", ") || "-"}; scaffolded ${row.scaffolded.join(", ") || "-"}; templateCalls ${String(row.templateCalls)}; searchedFirst ${yes(row.searchedFirst)}`;

/**
 * The comparison as Markdown. The `collections` column and the `noCollection` guardrail appear
 * only when a trial's brief keeps records, so a run without one prints as it did before them.
 */
export function formatComparison({ runId, rows, baseline, candidate, result }) {
  const compared = rows.filter((row) => row.arm === baseline || row.arm === candidate);
  const records = hasRecords(compared);
  const recordsOnly = (items) => (records ? items : []);
  const trialRows = compared.map((row) => [
    row.id,
    row.arm,
    row.briefId,
    cell(row.repetition),
    row.block === null || row.block === undefined
      ? "-"
      : `${String(row.block)}.${String(row.position)}`,
    cell(row.loadAtStart, 2),
    row.status,
    cell(row.armCheck),
    prose(row.error === undefined ? row.reason : `unreadable: ${row.error}`),
    ...metricCells(row),
    ...recordsOnly([collectionsCell(row)]),
  ]);
  const { primary, sd } = result;
  return [
    `# ${candidate} vs ${baseline}, run ${runId}`,
    "",
    "## Trials",
    "",
    table(
      [
        "trial",
        "arm",
        "brief",
        "rep",
        "block.pos",
        "load",
        "verdict",
        "arm check",
        "reason",
        ...metricHeaders,
        ...recordsOnly(["collections"]),
      ],
      trialRows,
    ),
    "",
    `## Blocks (${candidate} minus ${baseline})`,
    "",
    table(
      ["rep", "brief", "requests to save", "calls to save", "included fetches", "other fetches"],
      result.blocks.map((block) => [
        cell(block.repetition),
        block.briefId,
        cell(block.requests),
        cell(block.calls),
        cell(block.included),
        cell(block.other),
      ]),
    ),
    "",
    result.dropped.length === 0
      ? "No block dropped."
      : `Dropped: ${result.dropped.map((block) => `rep ${String(block.repetition)} ${block.briefId} (${block.reason})`).join("; ")}.`,
    "",
    "## Primary: model requests to the first saved write",
    "",
    `- blocks: ${String(primary.n)}`,
    `- mean paired difference: ${cell(primary.mean, 2)}`,
    `- 95% paired t interval: ${primary.interval === null ? "-" : `[${cell(primary.interval[0], 2)}, ${cell(primary.interval[1], 2)}]`}`,
    `- exact sign-flip p (two-sided, all 2^${String(primary.n)} sign assignments): ${cell(primary.p, 4)}`,
    "",
    "## Guardrails",
    "",
    table(
      ["count", baseline, candidate],
      guardrailLines([result.guardrails[baseline], result.guardrails[candidate]], records),
    ),
    "",
    "Counts of trials unless named per trial; thresholds are fixed in a full run's manifest.",
    "",
    "## Within-cell SD of the primary (cell: arm and brief)",
    "",
    table(
      ["arm", "SD", "df"],
      [
        ...[baseline, candidate].map((arm) => [
          arm,
          cell(sd.byArm[arm]?.sd, 2),
          cell(sd.byArm[arm]?.df),
        ]),
        ["pooled", cell(sd.pooled.sd, 2), cell(sd.pooled.df)],
      ],
    ),
    "",
    ...formatScaffold({ compared, baseline, candidate, result }),
  ].join("\n");
}

/**
 * The storage and scaffold section: per-arm totals (`storageAndScaffold`) and a line per trial.
 * Empty when no compared row has the metrics, so rows without them print as before.
 */
function formatScaffold({ compared, baseline, candidate, result }) {
  const withMetrics = compared.filter((row) => row.structuralOps !== undefined);
  if (withMetrics.length === 0) return [];
  return [
    "## Storage and scaffold",
    "",
    table(
      ["count", baseline, candidate],
      scaffoldLines([result.scaffold[baseline], result.scaffold[candidate]]),
    ),
    "",
    SCAFFOLD_NOTE,
    "",
    ...withMetrics.map(scaffoldLine),
    "",
  ];
}

/** `values`' distinct strings, joined; `-` for none. */
const distinct = (values) =>
  [...new Set(values.filter((value) => value !== undefined && value !== null))].join(", ") || "-";

/**
 * One arm of each of `runs` (`{runId, report, rows}`, `readRun`), unpaired: its rows with their
 * run, and per run the trials' model, reasoning, the host, what the arm's trials spent
 * (`totals.costTotal`, output tokens and tool calls summed over the report's trials, whatever
 * their verdict) and their `catalogOperations`, with `guardrails` and `storageAndScaffold` totals.
 */
export function summarizeArm(runs, arm) {
  for (const { runId, report } of runs) {
    if (!report.trials.some((trial) => trial.arm.id === arm)) {
      throw new Error(`run ${runId} has no trial of arm ${arm}`);
    }
  }
  return {
    arm,
    rows: runs.flatMap(({ rows }) => rows.filter((row) => row.arm === arm)),
    runs: runs.map(({ runId, report, rows }) => {
      const trials = report.trials.filter((trial) => trial.arm.id === arm);
      const armRows = rows.filter((row) => row.arm === arm);
      const spent = (pick) => sum(trials.map((trial) => pick(trial) ?? 0));
      return {
        runId,
        model: distinct(trials.map((trial) => trial.model)),
        reasoning: distinct(trials.map((trial) => trial.reasoning)),
        host:
          report.host === undefined
            ? "-"
            : `${String(report.host.hostname)} (${String(report.host.cpuModel)})`,
        trials: trials.length,
        cost: spent((trial) => trial.totals?.costTotal),
        outputTokens: spent((trial) => trial.totals?.tokens?.output),
        toolCalls: spent((trial) => trial.totals?.toolCalls),
        catalogOperations: spent((trial) => trial.catalogOperations),
        guardrails: guardrails(armRows),
        scaffold: storageAndScaffold(armRows),
      };
    }),
  };
}

/**
 * One arm over one or more runs as Markdown (`summarizeArm`): a trial table with a run column,
 * then a totals table with a column per run.
 */
export function formatSummary({ arm, rows, runs }) {
  const records = hasRecords(rows);
  const recordsOnly = (items) => (records ? items : []);
  const scaffolded = rows.some((row) => row.structuralOps !== undefined);
  const column = (label, pick) => [label, ...runs.map(pick)];
  return [
    `# Arm ${arm}, runs ${runs.map((run) => run.runId).join(", ")}`,
    "",
    "## Trials",
    "",
    table(
      [
        "run",
        "trial",
        "brief",
        "rep",
        "load",
        "verdict",
        "reason",
        ...metricHeaders,
        "refusal codes",
        "edited scaffold",
        "unclassified edits",
        "template calls",
        "catalog operations",
        "storage",
        ...recordsOnly(["collections"]),
        "cost",
        "tool calls",
      ],
      rows.map((row) => [
        row.run,
        row.id,
        row.briefId,
        cell(row.repetition),
        cell(row.loadAtStart, 2),
        row.status,
        prose(row.error === undefined ? row.reason : `unreadable: ${row.error}`),
        ...metricCells(row),
        row.refusalCodes === undefined ? "-" : counts(row.refusalCodes),
        cell(row.editedScaffold),
        cell(row.unclassifiedEdits),
        cell(row.templateCalls),
        cell(row.catalogOperations),
        cell(row.storage),
        ...recordsOnly([collectionsCell(row)]),
        cell(row.costTotal, 4),
        cell(row.toolCalls),
      ]),
    ),
    "",
    "## Totals per run",
    "",
    table(
      ["count", ...runs.map((run) => run.runId)],
      [
        column("model", (run) => run.model),
        column("reasoning", (run) => run.reasoning),
        column("host", (run) => run.host),
        column("cost", (run) => cell(run.cost, 4)),
        column("output tokens", (run) => cell(run.outputTokens)),
        column("tool calls", (run) => cell(run.toolCalls)),
        column("catalogOperations", (run) => cell(run.catalogOperations)),
        ...guardrailLines(
          runs.map((run) => run.guardrails),
          records,
        ),
        // The guardrails' `trials` already counts them.
        ...(scaffolded
          ? scaffoldLines(runs.map((run) => run.scaffold)).filter(([label]) => label !== "trials")
          : []),
      ],
    ),
    "",
    `Cost, output tokens, tool calls and catalogOperations sum every trial of the arm. ${SCAFFOLD_NOTE}`,
    "",
  ].join("\n");
}

/**
 * One run's `report.json` and its per-trial rows: `trialMetrics`, or, for a trial without them,
 * `{arm, briefId, repetition, status, error?}`. Each row also carries its `run`, and the report's
 * `catalogOperations`, `costTotal` and `toolCalls` for it.
 */
export function readRun(runsDir, runId) {
  const runDir = join(resolve(runsDir), runId);
  const report = JSON.parse(readFileSync(join(runDir, "report.json"), "utf8"));
  // The arms whose sets and markers metrics rechecks the logs against; a run recorded before
  // reports held them checks each trial's own arm.
  const arms =
    report.arms === undefined
      ? undefined
      : Object.entries(report.arms).map(([id, arm]) => ({
          id,
          instructionSet: arm.instructionSet,
          ...(arm.promptMarker === undefined ? {} : { promptMarker: arm.promptMarker }),
        }));
  const rows = report.trials.map((trial) => {
    const base = {
      id: trial.id,
      arm: trial.arm.id,
      briefId: trial.briefId,
      repetition: trial.repetition,
      block: trial.block ?? null,
      position: trial.position ?? null,
      status: trial.status,
      armCheck: trial.armCheck ?? null,
      reason: trial.reason ?? null,
      loadAtStart: trial.load?.start?.load1 ?? null,
    };
    const spent = {
      run: runId,
      catalogOperations: trial.catalogOperations ?? null,
      costTotal: trial.totals?.costTotal ?? null,
      toolCalls: trial.totals?.toolCalls ?? null,
    };
    if (trial.status === "not-run") return { ...base, ...spent };
    try {
      return {
        ...trialMetrics(join(runDir, trial.id), trial, arms),
        loadAtStart: base.loadAtStart,
        ...spent,
      };
    } catch (error) {
      return { ...base, ...spent, error: error instanceof Error ? error.message : String(error) };
    }
  });
  return { runId, report, rows };
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string", multiple: true },
      arm: { type: "string" },
      baseline: { type: "string" },
      candidate: { type: "string" },
      runs: { type: "string", default: RUNS },
    },
  });
  const runIds = values.run ?? [];
  if (values.arm !== undefined) {
    if (runIds.length === 0 || values.baseline || values.candidate) throw new Error(USAGE);
    const summary = summarizeArm(
      runIds.map((runId) => readRun(values.runs, runId)),
      values.arm,
    );
    process.stdout.write(formatSummary(summary));
    return;
  }
  if (runIds.length !== 1 || !values.baseline || !values.candidate) throw new Error(USAGE);
  const [runId] = runIds;
  const { report, rows } = readRun(values.runs, runId);
  for (const arm of [values.baseline, values.candidate]) {
    if (!report.trials.some((trial) => trial.arm.id === arm)) {
      throw new Error(`run ${runId} has no trial of arm ${arm}`);
    }
  }
  const arms = { baseline: values.baseline, candidate: values.candidate };
  const result = compareRows(rows, arms);
  process.stdout.write(formatComparison({ runId, rows, ...arms, result }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`compare: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
