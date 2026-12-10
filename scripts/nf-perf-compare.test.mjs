#!/usr/bin/env node
// scripts/nf-perf-compare.test.mjs — self-test for the NF perf comparison and its cases entry.
//
// Collected by `run-script-tests.mjs` (`pnpm test:scripts`). Covers the gate's decision logic
// (alternation, medians, the 5% verdict, invalid installed reports) and the bench entry's corpus
// and argument handling. It does not prepare checkouts, build releases or time anything.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  benchmarkSourcePath,
  CASE_ITERATIONS,
  INTERP_CASES,
  INTERP_RELAXED_EXTENSION,
  INTERP_WORKLOAD,
  MICRO_CASES,
  microCorpus,
  parseBenchArgs,
} from "./nf-perf-compare-cases.mjs";
import {
  DEFAULT_RUNS,
  GROUPS,
  median,
  parseGateArgs,
  renderMarkdown,
  reusableBusySample,
  runOrder,
  sixtyFileValues,
  summarizeCase,
  summarizeRuns,
  swapNoiseP95Pct,
  UsageError,
} from "./nf-perf-compare.mjs";

let failures = 0;
let checks = 0;
const check = (name, fn) => {
  checks += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
};

check("median handles odd, even and empty inputs", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
});

check("runs alternate AB, BA and warmup runs follow the same schedule", () => {
  assert.deepEqual(runOrder(0), ["base", "head"]);
  assert.deepEqual(runOrder(1), ["head", "base"]);
  assert.deepEqual(runOrder(2), ["base", "head"]);
  assert.deepEqual(runOrder(-1), ["head", "base"]);
});

check(
  "a head median more than the threshold above base is a regression; at or below is not",
  () => {
    assert.equal(summarizeCase("x", [100, 100, 100], [105, 105, 105], 5).regression, false);
    const slower = summarizeCase("x", [100, 100, 100], [105.1, 106, 90], 5);
    assert.equal(slower.headMedianMs, 105.1);
    assert.ok(Math.abs(slower.diffPct - 5.1) < 1e-9);
    assert.equal(slower.regression, true);
    assert.equal(summarizeCase("x", [100, 102, 98], [80, 82, 81], 5).regression, false);
    assert.equal(summarizeCase("x", [], [1], 5).regression, true, "missing values never pass");
  },
);

check("spread reports range and median absolute deviation as percent of the median", () => {
  const row = summarizeCase("x", [90, 100, 110], [100, 100, 100], 5);
  assert.ok(Math.abs(row.baseSpread.rangePct - 20) < 1e-9);
  assert.ok(Math.abs(row.baseSpread.madPct - 10) < 1e-9);
  assert.equal(row.headSpread.rangePct, 0);
});

check("paired diff is the median per-run ratio; swap noise is zero for identical sides", () => {
  const pairs = [
    [100, 102],
    [110, 112.2],
    [90, 91.8],
  ];
  const row = summarizeCase(
    "x",
    pairs.map(([base]) => base),
    pairs.map(([, head]) => head),
    5,
    pairs,
  );
  assert.ok(Math.abs(row.pairedDiffPct - 2) < 1e-9);
  assert.equal(
    swapNoiseP95Pct([
      [100, 100],
      [120, 120],
    ]),
    0,
  );
  assert.equal(swapNoiseP95Pct([]), null);
});

check("swap noise covers the observed difference when the sides only drift together", () => {
  // Each run moves both sides together; a +3% split by side is within this run-to-run spread.
  const pairs = [
    [100, 103],
    [130, 125],
    [90, 95],
    [120, 118],
    [105, 104],
  ];
  const noise = swapNoiseP95Pct(pairs);
  const observed = summarizeCase(
    "x",
    pairs.map(([base]) => base),
    pairs.map(([, head]) => head),
    5,
    pairs,
  );
  assert.ok(noise >= Math.abs(observed.diffPct), `${noise} < ${observed.diffPct}`);
  assert.equal(swapNoiseP95Pct(pairs), noise, "deterministic");
  const many = Array.from({ length: 16 }, (_, i) => [100 + i, 101 + i]);
  assert.equal(swapNoiseP95Pct(many), swapNoiseP95Pct(many), "sampled branch is deterministic");
});

const steady = (values) =>
  values.map((serving, index) => ({ name: `steady-edit-${index + 1}`, milestonesMs: { serving } }));
const report = (overrides = {}) => ({
  exitCode: 0,
  phases: [
    { name: "initial", milestonesMs: { serving: 5000 }, authoringReady: { state: "ready" } },
    { name: "first-edit-after-startup", milestonesMs: { serving: 1500 } },
    { name: "restart", milestonesMs: { serving: 1800 }, authoringReady: { state: "ready" } },
    { name: "first-edit-after-restart", milestonesMs: { serving: 1900 } },
    ...steady([1000, 900, 1100]),
  ],
  ...overrides,
});

check("installed reports yield fresh, restart, first-edit and the run's steady median", () => {
  assert.deepEqual(sixtyFileValues(report()).values, {
    "sixty-fresh": 5000,
    "sixty-restart": 1800,
    "sixty-first-edit": 1900,
    "sixty-steady-edit": 1000,
  });
  assert.deepEqual(Object.keys(sixtyFileValues(report()).values), GROUPS.sixty);
});

check("failed or unready installed reports are invalid, never partial values", () => {
  assert.match(
    sixtyFileValues(report({ exitCode: 1, error: { message: "milestone timeout" } })).invalid,
    /exit 1/u,
  );
  const held = report();
  held.phases[2] = { ...held.phases[2], authoringReady: { state: "held" } };
  assert.match(sixtyFileValues(held).invalid, /restart authoring readiness held/u);
  const short = report();
  short.phases = short.phases.slice(0, -1);
  assert.match(sixtyFileValues(short).invalid, /sixty-steady-edit/u);
});

check(
  "summaries exclude warmup runs; busy-host runs make the verdict contaminated, never pass",
  () => {
    const runs = [
      {
        group: "interp",
        run: -1,
        side: "head",
        warmup: true,
        values: { "interp-strict": 500, "interp-relaxed": 500 },
        load1Before: 9,
        load1After: 9,
        busyBeforePct: 90,
        busyAfterPct: 90,
      },
      {
        group: "interp",
        run: 0,
        side: "base",
        warmup: false,
        values: { "interp-strict": 10, "interp-relaxed": 20 },
        load1Before: 0.5,
        load1After: 0.6,
        busyBeforePct: 2,
        busyAfterPct: 3,
      },
      {
        group: "interp",
        run: 0,
        side: "head",
        warmup: false,
        values: { "interp-strict": 10.2, "interp-relaxed": 20.1 },
        load1Before: 0.6,
        load1After: 2.5,
        busyBeforePct: 2,
        busyAfterPct: 30,
      },
    ];
    const summary = summarizeRuns(runs, { groups: ["interp"], threshold: 5, maxBusy: 10 });
    assert.equal(summary.verdict, "contaminated");
    assert.deepEqual(summary.regressions, []);
    assert.equal(summary.cases.find((row) => row.case === "interp-strict").headMedianMs, 10.2);
    assert.equal(summary.maxLoad1, 2.5);
    assert.equal(summary.maxBusyPct, 30);
    assert.deepEqual(
      summary.contaminatedRuns.map((run) => [run.run, run.side]),
      [[0, "head"]],
    );
    const failed = summarizeRuns(
      [...runs, { group: "interp", run: 1, side: "base", warmup: false, invalid: "boom" }],
      { groups: ["interp"], threshold: 5, maxBusy: 10 },
    );
    assert.equal(failed.verdict, "invalid");
    const markdown = renderMarkdown({
      base: { rev: "a", commit: "1" },
      head: { rev: "b", commit: "2" },
      runs: { interp: 1 },
      warmupRuns: 1,
      threshold: 5,
      maxBusy: 10,
      host: { cpuModel: "cpu", parallelism: 8, node: "v0" },
      loadAverageAtStart: [0.1],
      loadAverageAtEnd: [0.2],
      summary,
    });
    assert.match(markdown, /^# NF perf comparison: contaminated/u);
    assert.match(markdown, /Measured runs per case: interp 1; 1 warmup run\(s\) per group/u);
    assert.match(markdown, /\| interp-strict \| 1 \| 10\.00 \| 10\.20 \| \+2\.00 \|/u);
    assert.match(markdown, /CONTAMINATED/u);
  },
);

check(
  "verdict precedence: invalid, then contaminated, then regression; quiet unchanged runs pass",
  () => {
    const run = (index, side, value, busy) => ({
      group: "interp",
      run: index,
      side,
      warmup: false,
      busyBeforePct: busy,
      busyAfterPct: busy,
      values: { "interp-strict": value, "interp-relaxed": value },
    });
    const options = { groups: ["interp"], threshold: 5, maxBusy: 10 };
    assert.equal(
      summarizeRuns([run(0, "base", 10, 1), run(0, "head", 10.1, 1)], options).verdict,
      "pass",
    );
    assert.equal(
      summarizeRuns([run(0, "base", 10, 1), run(0, "head", 11, 1)], options).verdict,
      "regression",
    );
    assert.equal(
      summarizeRuns([run(0, "base", 10, 1), run(0, "head", 11, 50)], options).verdict,
      "contaminated",
    );
    assert.equal(
      summarizeRuns(
        [
          run(0, "base", 10, 1),
          run(0, "head", 11, 50),
          { group: "interp", run: 1, side: "base", warmup: false, invalid: "boom" },
        ],
        options,
      ).verdict,
      "invalid",
    );
  },
);

check(
  "gate arguments default to all groups, per-group runs, no warmup and a 5% threshold; unknown groups refuse",
  () => {
    const options = parseGateArgs([]);
    assert.deepEqual(options.cases, ["micro", "interp", "sixty"]);
    assert.deepEqual(options.runs, { micro: 6, interp: 6, sixty: 4 });
    assert.deepEqual(options.runs, DEFAULT_RUNS);
    assert.equal(options.warmupRuns, 0);
    assert.equal(options.threshold, 5);
    assert.equal(options.idleWaitMin, 20);
    assert.equal(options.base, undefined);
    assert.equal(options.help, false);
    assert.deepEqual(parseGateArgs(["--cases", "interp,micro"]).cases, ["micro", "interp"]);
    assert.throws(
      () => parseGateArgs(["--cases", "types"]),
      (error) => error instanceof UsageError && /unknown case group/u.test(error.message),
    );
    assert.throws(() => parseGateArgs(["--runs", "0"]), /runs must be/u);
  },
);

check("--runs takes one count for every group or group=n for named groups", () => {
  assert.deepEqual(parseGateArgs(["--runs", "10"]).runs, { micro: 10, interp: 10, sixty: 10 });
  assert.deepEqual(parseGateArgs(["--runs", "sixty=6"]).runs, { micro: 6, interp: 6, sixty: 6 });
  assert.deepEqual(parseGateArgs(["--runs", "2", "--runs", "micro=8,interp=3"]).runs, {
    micro: 8,
    interp: 3,
    sixty: 2,
  });
  assert.throws(
    () => parseGateArgs(["--runs", "types=2"]),
    (error) => error instanceof UsageError && /unknown case group types/u.test(error.message),
  );
  assert.throws(() => parseGateArgs(["--runs", "sixty=0"]), /runs must be/u);
  assert.throws(() => parseGateArgs(["--runs", "sixty=1.5"]), /runs must be/u);
});

check("--help takes no value and may sit between other options", () => {
  const options = parseGateArgs(["--cases", "interp", "--help", "--runs", "1"]);
  assert.equal(options.help, true);
  assert.deepEqual(options.cases, ["interp"]);
  assert.equal(options.runs.interp, 1);
});

check(
  "a quiet after-sample serves as the next before-sample; a busy or missing one does not",
  () => {
    assert.equal(reusableBusySample(3.2, 10), 3.2);
    assert.equal(reusableBusySample(10, 10), 10);
    assert.equal(reusableBusySample(10.1, 10), undefined);
    assert.equal(reusableBusySample(undefined, 10), undefined);
    assert.equal(reusableBusySample(null, 10), undefined);
  },
);

check("bench case names match the gate's groups and every case has an iteration count", () => {
  assert.deepEqual(MICRO_CASES, GROUPS.micro);
  assert.deepEqual(INTERP_CASES, GROUPS.interp);
  assert.deepEqual(Object.keys(CASE_ITERATIONS).sort(), [...MICRO_CASES, ...INTERP_CASES].sort());
});

check("benchmark imports select package owners within each compared checkout", () => {
  const core = "packages/nf-core/src/index.ts";
  const schema = "packages/nf-schema/src/index.ts";
  const transform = "packages/nf-transform/src/index.ts";
  const nf = "packages/nf/src/index.ts";
  const current = fileURLToPath(new URL("../", import.meta.url));
  assert.equal(benchmarkSourcePath(current, core, schema), join(current, core));
  assert.equal(benchmarkSourcePath(current, transform, nf), join(current, transform));

  const historical = mkdtempSync(join(tmpdir(), "karst-nf-bench-owner-"));
  try {
    assert.throws(() => benchmarkSourcePath(historical, core, schema), /benchmark source missing/u);
    mkdirSync(join(historical, "packages/nf-schema/src"), { recursive: true });
    writeFileSync(join(historical, schema), "export {};\n");
    assert.equal(benchmarkSourcePath(historical, core, schema), join(historical, schema));
  } finally {
    rmSync(historical, { recursive: true, force: true });
  }

  const historicalTransform = mkdtempSync(join(tmpdir(), "karst-nf-bench-owner-"));
  try {
    assert.throws(
      () => benchmarkSourcePath(historicalTransform, transform, nf),
      /benchmark source missing/u,
    );
    mkdirSync(join(historicalTransform, "packages/nf/src"), { recursive: true });
    writeFileSync(join(historicalTransform, nf), "export {};\n");
    assert.equal(
      benchmarkSourcePath(historicalTransform, transform, nf),
      join(historicalTransform, nf),
    );
  } finally {
    rmSync(historicalTransform, { recursive: true, force: true });
  }
});

check("the micro corpus is the 60-file panels fixture plus the TODO fixture, deterministic", () => {
  const corpus = microCorpus();
  assert.equal(corpus.length, 61);
  assert.equal(corpus.filter((file) => file.path.startsWith("src/")).length, 60);
  assert.match(corpus[0].source, /import \{ Panel59 \} from "\.\/Panel59";/u);
  assert.match(corpus.at(-1).source, /No todos/u);
  assert.deepEqual(microCorpus(), corpus);
});

check("the interpreter workload exports run; expr! lives only in the relaxed extension", () => {
  assert.match(INTERP_WORKLOAD, /export function run\(n: number\)/u);
  assert.doesNotMatch(INTERP_WORKLOAD, /\]!/u);
  assert.match(INTERP_RELAXED_EXTENSION, /values\[i\]! \+ 1/u);
});

check("bench arguments require a root and group", () => {
  assert.throws(() => parseBenchArgs(["--group", "micro"]), /--root/u);
  assert.throws(() => parseBenchArgs(["--root", ".", "--group", "sixty"]), /--group/u);
  assert.equal(parseBenchArgs(["--root", ".", "--group", "interp"]).scale, 1);
  assert.equal(parseBenchArgs(["--root", ".", "--group", "interp", "--scale", "0.5"]).scale, 0.5);
  assert.throws(
    () => parseBenchArgs(["--root", ".", "--group", "interp", "--scale", "0"]),
    /--scale/u,
  );
});

console.log(`nf-perf-compare.test.mjs: ${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
