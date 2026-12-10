/** The comparison's statistics and pairing over synthetic per-trial rows. No run, no model. */
import assert from "node:assert/strict";
import test from "node:test";

import {
  compareRows,
  formatComparison,
  formatSummary,
  pairedStats,
  summarizeArm,
  tCritical,
  withinCellSd,
} from "./compare.mjs";

/** One counted trial's metrics row. */
const row = (arm, briefId, repetition, requests, extra = {}) => ({
  id: `${arm}.${briefId}.${String(repetition)}`,
  arm,
  briefId,
  repetition,
  block: null,
  position: null,
  status: "ok",
  requestsToFirstSave: requests,
  callsToFirstSave: requests + 1,
  includedFetches: arm === "default" ? 2 : 0,
  otherFetches: 1,
  refusals: 0,
  repeatRefusals: 0,
  questionsCancelled: 0,
  rendersFailed: 0,
  rendersNotServed: 0,
  journalFailures: 0,
  journalCodes: {},
  turnsByKind: { prompt: 2 },
  outputTokens: 10,
  contextTokens: 100,
  msToFirstSave: 1_000,
  promptDigests: [`sha256:${arm}-${briefId}-${String(repetition)}`],
  ...extra,
});

/** Five blocks whose candidate-minus-baseline differences are -1, -2, -3, -2, -2. */
const FIVE = [
  [1, "todo", 10, 9],
  [1, "tracker", 12, 10],
  [1, "bakery", 11, 8],
  [2, "todo", 9, 7],
  [2, "tracker", 13, 11],
].flatMap(([repetition, brief, base, candidate]) => [
  row("default", brief, repetition, base),
  row("guidance-inline", brief, repetition, candidate),
]);
const ARMS = { baseline: "default", candidate: "guidance-inline" };

void test("five blocks: the mean, the paired t interval and the exact sign-flip p", () => {
  const { blocks, dropped, primary } = compareRows(FIVE, ARMS);
  assert.deepEqual(
    blocks.map((block) => block.requests),
    [-1, -2, -3, -2, -2],
  );
  assert.deepEqual(dropped, []);
  assert.equal(primary.n, 5);
  assert.equal(primary.mean, -2);
  // By hand: deviations 1, 0, -1, 0, 0; SD sqrt(2 / 4) = 0.7071; t(0.975, 4) = 2.776;
  // half-width 2.776 * 0.7071 / sqrt(5) = 0.8779.
  assert.ok(Math.abs(primary.sd - Math.SQRT1_2) < 1e-12);
  assert.ok(Math.abs(primary.interval[0] - -2.8779) < 1e-4, String(primary.interval[0]));
  assert.ok(Math.abs(primary.interval[1] - -1.1221) < 1e-4, String(primary.interval[1]));
  // Only all-negative and all-positive signs reach |sum| 10: 2 of 32.
  assert.equal(primary.p, 2 / 32);
});

void test("a block with an invalid, missing or unpaired trial is dropped and listed", () => {
  const rows = [
    ...FIVE,
    row("default", "bakery", 2, 10),
    row("guidance-inline", "bakery", 2, 3, {
      status: "invalid",
      armCheck: "attached-set",
      reason: "logs reread: carries default | not guidance-inline",
    }),
    row("default", "todo", 3, 10),
    row("default", "tracker", 3, 10),
    row("guidance-inline", "tracker", 3, null),
    row("default", "bakery", 3, 10, { status: "not-run" }),
    row("guidance-inline", "bakery", 3, 10, { status: "not-run" }),
  ];
  const { blocks, dropped, primary, guardrails } = compareRows(rows, ARMS);
  assert.equal(blocks.length, 5);
  assert.equal(primary.p, 2 / 32);
  assert.deepEqual(dropped, [
    { repetition: 2, briefId: "bakery", reason: "candidate invalid" },
    { repetition: 3, briefId: "todo", reason: "no candidate trial" },
    { repetition: 3, briefId: "tracker", reason: "no build-step save: guidance-inline" },
    { repetition: 3, briefId: "bakery", reason: "baseline not-run" },
  ]);
  assert.equal(guardrails["guidance-inline"].invalid, 1);
  assert.equal(guardrails["guidance-inline"].notRun, 1);
  // Invalid and not-run trials are not counted.
  assert.equal(guardrails["guidance-inline"].trials, 6);
  // The unsaved trial leaves the primary but counts as a guardrail.
  assert.equal(guardrails["guidance-inline"].noBuildSave, 1);
  assert.equal(guardrails.default.noBuildSave, 0);
  const text = formatComparison({ runId: "r", rows, ...ARMS, result: compareRows(rows, ARMS) });
  assert.match(
    text,
    /Dropped: rep 2 bakery \(candidate invalid\); rep 3 todo \(no candidate trial\)/u,
  );
  // The receipt says why a trial is invalid; a pipe in the reason does not split the row.
  assert.match(
    text,
    /\| guidance-inline\.bakery\.2 \|.*\| invalid \| attached-set \| logs reread: carries default \\\| not guidance-inline \|/u,
  );
  assert.match(text, /rep 3 tracker \(no build-step save: guidance-inline\)/u);
  assert.match(text, /\| noBuildSave \| 0 \| 1 \|/u);
  assert.match(text, /exact sign-flip p \(two-sided, all 2\^5 sign assignments\): 0\.0625/u);
});

void test("prompt digests decide nothing: equal or unrecorded, the block is kept", () => {
  const rows = [
    row("default", "todo", 1, 10, { promptDigests: ["sha256:same"] }),
    row("guidance-inline", "todo", 1, 9, { promptDigests: ["sha256:same"] }),
    row("default", "tracker", 1, 10, { promptDigests: [] }),
    row("guidance-inline", "tracker", 1, 8, { promptDigests: [] }),
  ];
  const { blocks, dropped } = compareRows(rows, ARMS);
  assert.deepEqual(
    blocks.map((block) => block.requests),
    [-1, -2],
  );
  assert.deepEqual(dropped, []);
});

void test("noCollection counts a records brief's trials with no karst/db collection", () => {
  // Rows without the records metrics (a run on site briefs) print no column and no row.
  const plain = formatComparison({
    runId: "r",
    rows: FIVE,
    ...ARMS,
    result: compareRows(FIVE, ARMS),
  });
  assert.doesNotMatch(plain, /collections|noCollection/u);

  const records = (collections, judged = true) => ({
    collections,
    recordsInCollection: judged ? collections > 0 : null,
    buildRevisions: 1,
  });
  const rows = [
    row("default", "todo", 1, 10, records(1)),
    row("guidance-inline", "todo", 1, 9, records(0)),
    row("default", "tracker", 1, 10, records(0)),
    row("guidance-inline", "tracker", 1, 8, records(0)),
    row("default", "bakery", 1, 10, records(0, false)),
    row("guidance-inline", "bakery", 1, 8, records(2, false)),
    // Not counted: an invalid trial is no evidence about its arm.
    row("guidance-inline", "todo", 2, 8, { ...records(0), status: "invalid" }),
  ];
  const result = compareRows(rows, ARMS);
  assert.equal(result.guardrails.default.noCollection, 1);
  assert.equal(result.guardrails["guidance-inline"].noCollection, 2);
  const text = formatComparison({ runId: "r", rows, ...ARMS, result });
  assert.match(text, /\| hand-edit files \| collections \|/u);
  assert.match(text, /\| guidance-inline\.todo\.1 \|.*\| 0 \(missing\) \|$/mu);
  assert.match(text, /\| default\.todo\.1 \|.*\| 1 \|$/mu);
  // A brief that keeps no records shows its count and is not judged.
  assert.match(text, /\| default\.bakery\.1 \|.*\| 0 \|$/mu);
  assert.match(text, /\| noBuildSave \| 0 \| 0 \|\n\| noCollection \| 1 \| 2 \|/u);
});

void test("noBuildSave and noCollection read delivered build revisions, not saved writes", () => {
  const none = { collections: 0, recordsInCollection: false };
  const unsaved = { callsToFirstSave: null, msToFirstSave: null };
  const rows = [
    // Built through bash: no saved write, a delivered revision, no collection: noCollection only.
    row("default", "todo", 1, null, { ...none, ...unsaved, buildRevisions: 1 }),
    // Delivered nothing: only noBuildSave.
    row("guidance-inline", "todo", 1, null, { ...none, ...unsaved, buildRevisions: 0 }),
    row("default", "tracker", 1, null, { ...none, ...unsaved, buildRevisions: null }),
    row("guidance-inline", "tracker", 1, 8, { ...none, buildRevisions: 2 }),
  ];
  const { guardrails } = compareRows(rows, ARMS);
  assert.deepEqual([guardrails.default.noBuildSave, guardrails.default.noCollection], [1, 1]);
  assert.deepEqual(
    [guardrails["guidance-inline"].noBuildSave, guardrails["guidance-inline"].noCollection],
    [1, 1],
  );
});

void test("the trial table shows the follow-up steps run of those planned, with each one's revisions", () => {
  const steps = (planned, ...ran) => ({ followUpSteps: { planned, ran } });
  const step = (revisions, dataConfirmations = 0, misfitsMapped = 0) => ({
    revisions,
    dataConfirmations,
    misfitsMapped,
    servedLatest: true,
  });
  const rows = [
    row("default", "todo", 1, 10, steps(1, step(1))),
    row("guidance-inline", "todo", 1, 9, {
      ...steps(4, step(2), step(0, 1), step(1, 0, 2), step(null)),
      status: "failed",
    }),
    // A row without the metric (another source) prints a dash.
    row("default", "tracker", 1, 10),
    row("guidance-inline", "tracker", 1, 9, steps(1)),
  ];
  const text = formatComparison({ runId: "r", rows, ...ARMS, result: compareRows(rows, ARMS) });
  assert.match(text, /\| follow-ups run \(revisions\) \|/u);
  assert.match(text, /^\| default\.todo\.1 \|.*\| 1\/1: 1 \|/mu);
  assert.match(
    text,
    /^\| guidance-inline\.todo\.1 \|.*\| 4\/4: 2, 0\+1 confirmed, 1\+2 mapped, - \|/mu,
  );
  assert.match(text, /^\| guidance-inline\.tracker\.1 \|.*\| 0\/1 \|/mu);
  assert.doesNotMatch(text, /^\| default\.tracker\.1 \|.*\d+\/\d+:/mu);
});

void test("the trial table shows the ask_questions calls answered of those asked, and how", () => {
  const questions = (asked, answered, recommended, firstOption, freeText) => ({
    questions: { asked, answered, recommended, firstOption, freeText },
  });
  const rows = [
    row("default", "todo", 1, 10, questions(2, 2, 1, 2, 1)),
    row("guidance-inline", "todo", 1, 9, questions(0, 0, 0, 0, 0)),
    // A row without the metric (a report before questions were answered) prints a dash.
    row("default", "tracker", 1, 10),
    row("guidance-inline", "tracker", 1, 9, { ...questions(1, 0, 0, 0, 0), questionsCancelled: 1 }),
  ];
  const text = formatComparison({ runId: "r", rows, ...ARMS, result: compareRows(rows, ARMS) });
  assert.match(text, /\| questions answered\/asked \(recommended\/first\/free text\) \|/u);
  assert.match(text, /^\| default\.todo\.1 \|.*\| 2\/2 \(1\/2\/1\) \|/mu);
  assert.match(text, /^\| guidance-inline\.todo\.1 \|.*\| 0\/0 \|/mu);
  assert.match(text, /^\| guidance-inline\.tracker\.1 \|.*\| 1 \| 0\/1 \|/mu);
  assert.match(text, /^\| default\.tracker\.1 \|.*\| 0 \| - \|/mu);
});

/** A row's storage and scaffold metrics (metrics.mjs), no hand edits unless `extra` names them. */
const scaffold = (storage, extra = {}) => ({
  storage,
  localStorage: storage === "localStorage",
  seedRows: storage === null ? null : storage === "collection-with-rows",
  structuralOps: { saved: {}, refused: {} },
  editedScaffold: 0,
  unclassifiedEdits: 0,
  handEdits: 0,
  handEditsByStep: { build: 0, followUp: 0 },
  handEditFiles: [],
  scaffolded: [],
  templateCalls: 0,
  searchedFirst: false,
  ...extra,
});
/** `build` and `followUp` hand edits touching `files`. */
const hand = (build, followUp, files) => ({
  handEdits: build + followUp,
  handEditsByStep: { build, followUp },
  handEditFiles: files,
});

void test("storage and scaffold: per-arm totals and means, and a line per trial", () => {
  // Rows without the metrics (rows of another source) print no section.
  const plain = formatComparison({
    runId: "r",
    rows: FIVE,
    ...ARMS,
    result: compareRows(FIVE, ARMS),
  });
  assert.doesNotMatch(plain, /Storage and scaffold/u);

  const rows = [
    row(
      "default",
      "todo",
      1,
      10,
      scaffold("collection-with-rows", {
        structuralOps: {
          saved: { "collection.create": 1, "instance.create": 2 },
          refused: { DIAG5408: 1 },
        },
        editedScaffold: 2,
        ...hand(3, 2, ["src/books.ts", "src/home.tsx", "src/new.tsx"]),
        scaffolded: ["src/books.ts", "src/home.tsx"],
        templateCalls: 3,
        searchedFirst: true,
      }),
    ),
    row(
      "default",
      "bakery",
      1,
      10,
      scaffold(null, { unclassifiedEdits: 1, templateCalls: 1, ...hand(1, 0, []) }),
    ),
    row("guidance-inline", "todo", 1, 9, scaffold("localStorage")),
    row("guidance-inline", "bakery", 1, 9, scaffold(null)),
    // Not counted in the totals, still listed.
    row("guidance-inline", "todo", 2, 9, { ...scaffold("component-state"), status: "invalid" }),
  ];
  const result = compareRows(rows, ARMS);
  assert.deepEqual(result.scaffold.default, {
    trials: 2,
    storage: { "collection-with-rows": 1 },
    localStorage: 0,
    seedRows: 1,
    seeded: 1,
    savedOps: { "collection.create": 1, "instance.create": 2 },
    refusedOps: { DIAG5408: 1 },
    editedScaffold: 2,
    unclassifiedEdits: 1,
    handEdits: 6,
    handEditsBuild: 4,
    handEditsFollowUp: 2,
    handEditFiles: 3,
    scaffoldedFiles: 2,
    scaffoldedTrials: 1,
    templateCalls: 4,
    searchedFirst: 1,
  });
  assert.deepEqual(result.scaffold["guidance-inline"].storage, { localStorage: 1 });
  const text = formatComparison({ runId: "r", rows, ...ARMS, result });
  assert.match(
    text,
    /\| structuralOps saved \| 3 \(1\.50\): collection\.create 1, instance\.create 2 \| 0 \(0\.00\): - \|/u,
  );
  assert.match(text, /\| templateCalls \| 4 \(2\.00\) \| 0 \(0\.00\) \|/u);
  assert.match(text, /\| scaffolded files \(trials\) \| 2 \(1\.00\) in 1 \| 0 \(0\.00\) in 0 \|/u);
  assert.match(
    text,
    /\| handEdits \(build\/follow-up\) \| 6 \(3\.00\): 4\/2 \| 0 \(0\.00\): 0\/0 \|/u,
  );
  assert.match(text, /\| handEditFiles \| 3 \(1\.50\) \| 0 \(0\.00\) \|/u);
  assert.match(
    text,
    /^- default\.todo\.1: storage collection-with-rows; localStorage no; seedRows yes; saved ops collection\.create 1, instance\.create 2; refused ops DIAG5408 1; editedScaffold 2; unclassifiedEdits 0; handEdits 5 \(3\/2\); handEditFiles src\/books\.ts, src\/home\.tsx, src\/new\.tsx; scaffolded src\/books\.ts, src\/home\.tsx; templateCalls 3; searchedFirst yes$/mu,
  );
  // The trial table's columns: hand edits with their build/follow-up split, and their files.
  assert.match(text, /\| hand edits \(build\/follow-up\) \| hand-edit files \|/u);
  assert.match(text, /^\| default\.todo\.1 \|.*\| 5 \(3\/2\) \| 3 \|$/mu);
  assert.match(plain, /^\| default\.todo\.1 \|.*\| - \| - \|$/mu);
  assert.match(text, /^- guidance-inline\.todo\.2: storage component-state;/mu);
});

void test("single-arm summary: the trials of several runs in one table, totals and cost per run", () => {
  const spent = (id, costTotal, output, toolCalls, catalogOperations) => ({
    id,
    arm: { id: id.split(".")[0] },
    model: "openai-codex/gpt-6-luna",
    reasoning: id.startsWith("a.") ? "low" : "high",
    catalogOperations,
    totals: { costTotal, tokens: { output }, toolCalls },
  });
  const host = (hostname) => ({ hostname, cpuModel: "CPU" });
  const metrics = (run, extra) => ({ run, refusalCodes: {}, ...scaffold(null), ...extra });
  const runs = [
    {
      runId: "r1",
      report: {
        host: host("h1"),
        trials: [
          spent("a.todo.1", 0.25, 100, 10, 3),
          spent("a.todo.2", 0.5, 200, 20, 0),
          spent("b.todo.1", 8, 900, 90, 9),
        ],
      },
      rows: [
        row(
          "a",
          "todo",
          1,
          5,
          metrics("r1", {
            ...hand(2, 1, ["src/a.ts"]),
            refusals: 3,
            refusalCodes: { DIAG1: 2, refused: 1 },
          }),
        ),
        row("a", "todo", 2, null, metrics("r1", { status: "failed", reason: "out of budget" })),
        row("b", "todo", 1, 5, metrics("r1", hand(9, 9, ["src/b.ts"]))),
      ],
    },
    {
      runId: "r2",
      report: { host: host("h2"), trials: [spent("a.todo.1", 0.125, 50, 5, 1)] },
      rows: [
        row(
          "a",
          "todo",
          1,
          7,
          metrics("r2", { ...hand(0, 4, ["src/b.ts", "src/c.ts"]), refusalCodes: { DIAG1: 1 } }),
        ),
      ],
    },
  ];
  const summary = summarizeArm(runs, "a");
  assert.deepEqual(
    summary.runs.map((run) => [
      run.runId,
      run.model,
      run.reasoning,
      run.host,
      run.trials,
      run.cost,
      run.outputTokens,
      run.toolCalls,
      run.catalogOperations,
    ]),
    [
      ["r1", "openai-codex/gpt-6-luna", "low", "h1 (CPU)", 2, 0.75, 300, 30, 3],
      ["r2", "openai-codex/gpt-6-luna", "low", "h2 (CPU)", 1, 0.125, 50, 5, 1],
    ],
  );
  assert.deepEqual(summary.runs[0].guardrails.refusalCodes, { DIAG1: 2, refused: 1 });
  assert.equal(summary.runs[0].scaffold.handEdits, 3);
  assert.deepEqual(
    summary.rows.map((item) => `${item.run}/${item.id}`),
    ["r1/a.todo.1", "r1/a.todo.2", "r2/a.todo.1"],
  );

  const text = formatSummary(summary);
  assert.match(text, /^# Arm a, runs r1, r2$/mu);
  assert.match(text, /^\| run \| trial \| brief \| rep \| load \| verdict \| reason \|/mu);
  assert.match(
    text,
    /^\| r1 \| a\.todo\.1 \| todo \| 1 \|.*\| 3 \(2\/1\) \| 1 \| DIAG1 2, refused 1 \|/mu,
  );
  assert.match(text, /^\| r1 \| a\.todo\.2 \| todo \| 2 \| - \| failed \| out of budget \|/mu);
  assert.match(text, /^\| r2 \| a\.todo\.1 \|/mu);
  assert.doesNotMatch(text, /b\.todo\.1/u);
  assert.match(text, /^\| count \| r1 \| r2 \|$/mu);
  assert.match(text, /^\| host \| h1 \(CPU\) \| h2 \(CPU\) \|$/mu);
  assert.match(text, /^\| cost \| 0\.7500 \| 0\.1250 \|$/mu);
  assert.match(text, /^\| refusalCodes \| DIAG1 2, refused 1 \| DIAG1 1 \|$/mu);
  assert.match(
    text,
    /^\| handEdits \(build\/follow-up\) \| 3 \(1\.50\): 2\/1 \| 4 \(4\.00\): 0\/4 \|$/mu,
  );
  assert.match(text, /^\| ok \| 1 \| 1 \|$/mu);
  assert.throws(() => summarizeArm(runs, "b"), /run r2 has no trial of arm b/u);
});

void test("the within-cell SD per arm and pooled", () => {
  // default: todo 8, 10 (squares 2); tracker 5, 9, 7 (squares 8). guidance-inline: todo 4, 7
  // (squares 4.5); bakery 6 alone (no df).
  const rows = [
    row("default", "todo", 1, 8),
    row("default", "todo", 2, 10),
    row("default", "tracker", 1, 5),
    row("default", "tracker", 2, 9),
    row("default", "tracker", 3, 7),
    row("guidance-inline", "todo", 1, 4),
    row("guidance-inline", "todo", 2, 7),
    row("guidance-inline", "bakery", 1, 6),
    row("guidance-inline", "bakery", 2, null),
  ];
  const { byArm, pooled } = withinCellSd(rows);
  assert.deepEqual(byArm.default, { sd: Math.sqrt(10 / 3), df: 3 });
  assert.deepEqual(byArm["guidance-inline"], { sd: Math.sqrt(4.5 / 1), df: 1 });
  assert.deepEqual(pooled, { sd: Math.sqrt(14.5 / 4), df: 4 });
});

void test("t quantiles: the table, and the expansion past 30 df", () => {
  assert.equal(tCritical(4), 2.776);
  assert.equal(tCritical(30), 2.042);
  assert.ok(Math.abs(tCritical(40) - 2.021) < 0.001);
  assert.ok(Math.abs(tCritical(120) - 1.98) < 0.001);
  assert.deepEqual(pairedStats([]), { n: 0, mean: null, sd: null, interval: null, p: null });
  // One block: a mean, no interval; both signs reach it.
  assert.deepEqual(pairedStats([-3]), { n: 1, mean: -3, sd: null, interval: null, p: 1 });
});
