#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { checkScriptTestLane } from "./script-test-wiring.mjs";
import {
  DEFAULT_SCRIPT_TEST_CONCURRENCY,
  orderScriptTests,
  scriptTestReport,
  scriptTestConcurrency,
  scriptTestDurationHints,
  selectScriptTests,
} from "./run-script-tests.mjs";
import { formatTestCostSummary, summarizeTestCosts, testCostArgs } from "./test-cost-report.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = join(SCRIPT_DIR, "..");
const RUNNER_SOURCE = join(SCRIPT_DIR, "run-script-tests.mjs");

function runFixture(files, directories = [], links = [], env = {}, history = null) {
  const root = mkdtempSync(join(tmpdir(), "karst-script-tests-"));
  try {
    const scripts = join(root, "scripts");
    mkdirSync(scripts);
    cpSync(RUNNER_SOURCE, join(scripts, "run-script-tests.mjs"));
    for (const [name, source] of files) {
      // A `tools/…` or `deploy/…` name is repo-relative; any other name is a root script.
      const path = /^(?:tools|deploy)\//.test(name) ? join(root, name) : join(scripts, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source, "utf8");
    }
    for (const name of directories) {
      mkdirSync(join(scripts, name));
    }
    for (const [name, target] of links) {
      symlinkSync(target, join(scripts, name));
    }
    if (history !== null) {
      const reportDir = join(root, ".vitest-reports");
      mkdirSync(reportDir, { recursive: true });
      writeFileSync(
        join(reportDir, "test-scripts.json"),
        `${JSON.stringify(history, null, 2)}\n`,
        "utf8",
      );
    }
    const result = spawnSync(process.execPath, [join(scripts, "run-script-tests.mjs")], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        KARST_SCRIPT_TEST_CONCURRENCY: "1",
        ...env,
      },
    });
    const reportPath = join(root, ".vitest-reports", "test-scripts.json");
    result.report = existsSync(reportPath)
      ? JSON.parse(readFileSync(reportPath, "utf8"))
      : undefined;
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runLaneFixture(command, files) {
  const root = mkdtempSync(join(tmpdir(), "karst-script-test-wiring-"));
  try {
    const scripts = join(root, "scripts");
    mkdirSync(scripts);
    cpSync(RUNNER_SOURCE, join(scripts, "run-script-tests.mjs"));
    for (const [name, source] of files) {
      writeFileSync(join(scripts, name), source, "utf8");
    }
    const result = spawnSync(command, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      shell: true,
    });
    const reportPath = join(root, ".vitest-reports", "test-scripts.json");
    result.report = existsSync(reportPath)
      ? JSON.parse(readFileSync(reportPath, "utf8"))
      : undefined;
    return result;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const zero = runFixture([]);
assert.equal(zero.status, 1);
assert.match(zero.stderr, /script self-test inventory is empty/);

const allPass = runFixture(
  [
    ["b.test.mjs", 'process.stdout.write("B-second\\n");\n'],
    ["a.test.mjs", 'process.stdout.write("A-first\\n");\n'],
    ["linked-target.mjs", 'process.stdout.write("LINKED-RAN\\n");\n'],
    ["ignored.mjs", 'throw new Error("non-test file ran");\n'],
  ],
  ["directory.test.mjs"],
  [["linked.test.mjs", "linked-target.mjs"]],
);
assert.equal(allPass.status, 0, allPass.stderr);
assert.ok(
  allPass.stdout.indexOf("A-first") < allPass.stdout.indexOf("B-second"),
  `script self-tests did not run in sorted order:\n${allPass.stdout}`,
);
assert.match(allPass.stdout, /LINKED-RAN/);
assert.doesNotMatch(allPass.stderr, /non-test file ran/);

const toolTests = runFixture([
  ["a.test.mjs", 'process.stdout.write("SCRIPT-RAN\\n");\n'],
  ["tools/proof/harness.test.mjs", 'process.stdout.write("TOOL-RAN\\n");\n'],
  ["tools/proof/nested/deep.test.mjs", 'process.stdout.write("NESTED-TOOL-RAN\\n");\n'],
  ["tools/proof/node_modules/dep/dep.test.mjs", 'throw new Error("dependency test ran");\n'],
  ["deploy/site/build.test.mjs", 'process.stdout.write("DEPLOY-RAN\\n");\n'],
]);
assert.equal(toolTests.status, 0, toolTests.stderr);
assert.match(toolTests.stdout, /SCRIPT-RAN/);
assert.match(toolTests.stdout, /TOOL-RAN/);
assert.match(toolTests.stdout, /NESTED-TOOL-RAN/);
assert.match(toolTests.stdout, /DEPLOY-RAN/);
assert.doesNotMatch(toolTests.stderr, /dependency test ran/);
assert.deepEqual(
  toolTests.report.testResults.map((row) => row.name),
  [
    "deploy/site/build.test.mjs",
    "scripts/a.test.mjs",
    "tools/proof/harness.test.mjs",
    "tools/proof/nested/deep.test.mjs",
  ],
  "tool and deploy self-tests outside node_modules join the inventory by repo-relative path",
);

assert.equal(scriptTestConcurrency({}, 8), DEFAULT_SCRIPT_TEST_CONCURRENCY);
assert.equal(scriptTestConcurrency({}, 2), 2);
assert.equal(scriptTestConcurrency({}, 1), 1);
assert.equal(scriptTestConcurrency({ KARST_SCRIPT_TEST_CONCURRENCY: "3" }, 8), 3);
assert.equal(scriptTestConcurrency({ KARST_SCRIPT_TEST_CONCURRENCY: "8" }, 2), 8);
assert.throws(
  () => scriptTestConcurrency({ KARST_SCRIPT_TEST_CONCURRENCY: "0" }, 8),
  /integer >= 1/,
);
assert.throws(
  () => scriptTestConcurrency({ KARST_SCRIPT_TEST_CONCURRENCY: "nope" }, 8),
  /integer >= 1/,
);

const durationHints = scriptTestDurationHints({
  schema: "karst.script-test-costs.v2",
  testResults: [
    { name: "scripts/a.test.mjs", elapsedMs: 60 },
    { name: "scripts/c.test.mjs", elapsedMs: 160 },
    { name: "packages/outside.test.mjs", elapsedMs: 10_000 },
    { name: "scripts/invalid.test.mjs", elapsedMs: "unknown" },
    { name: "tools/proof/harness.test.mjs", elapsedMs: 100 },
  ],
});
assert.deepEqual(
  orderScriptTests(
    [
      "scripts/a.test.mjs",
      "scripts/b.test.mjs",
      "scripts/c.test.mjs",
      "tools/proof/harness.test.mjs",
    ],
    durationHints,
  ).map((entry) => entry.file),
  [
    "scripts/b.test.mjs",
    "scripts/c.test.mjs",
    "tools/proof/harness.test.mjs",
    "scripts/a.test.mjs",
  ],
  "unknown tests run first, then known durations longest-first, tool self-tests included",
);
assert.deepEqual(
  [...scriptTestDurationHints({ schema: "old", testResults: [] })],
  [],
  "an incompatible timing report has no scheduling authority",
);

const selectionSources = {
  "scripts/direct.test.mjs": 'import "./direct.mjs";\n',
  "scripts/direct.mjs": "export const direct = true;\n",
  "scripts/transitive.test.mjs": 'import { value } from "./consumer.mjs";\n',
  "scripts/consumer.mjs": 'export { value } from "./shared.mjs";\n',
  "scripts/shared.mjs": "export const value = 1;\n",
  "scripts/workflow.test.mjs": 'readFileSync(join(REPO, ".github/workflows/ci.yml"));\n',
  "scripts/unrelated.test.mjs": 'import "./unrelated.mjs";\n',
  "scripts/unrelated.mjs": "export const unrelated = true;\n",
  "tools/proof/harness.test.mjs": 'import { check } from "./harness.mjs";\n',
  "tools/proof/harness.mjs": "export const check = true;\n",
  "tools/other/direct.test.mjs": 'import "./other.mjs";\n',
  "tools/other/other.mjs": "export const other = true;\n",
};

assert.deepEqual(
  selectScriptTests(["scripts/direct.test.mjs"], selectionSources),
  ["scripts/direct.test.mjs"],
  "a changed self-test selects itself",
);
assert.deepEqual(
  selectScriptTests(["scripts/direct.mjs"], selectionSources),
  ["scripts/direct.test.mjs"],
  "a changed script selects its importing self-test",
);
assert.deepEqual(
  selectScriptTests(["scripts/shared.mjs"], selectionSources),
  ["scripts/transitive.test.mjs"],
  "selection follows script imports transitively",
);
assert.deepEqual(
  selectScriptTests([".github/workflows/ci.yml"], selectionSources),
  ["scripts/workflow.test.mjs"],
  "a non-script input selects the self-test that names it",
);
assert.deepEqual(
  selectScriptTests(["docs/guides/unrelated.md"], selectionSources),
  [],
  "an unrelated path selects no script self-test",
);
assert.deepEqual(
  selectScriptTests(["packages/example/src/direct.mjs"], selectionSources),
  [],
  "a package file does not match an unrelated script by basename alone",
);
assert.deepEqual(
  selectScriptTests(["scripts/shared.mjs", "scripts/direct.mjs"], selectionSources),
  ["scripts/direct.test.mjs", "scripts/transitive.test.mjs"],
  "multiple roots return a stable sorted union without unrelated tests",
);
assert.deepEqual(
  selectScriptTests(["tools/proof/harness.mjs"], selectionSources),
  ["tools/proof/harness.test.mjs"],
  "a changed tool source selects its sibling self-test",
);
assert.deepEqual(
  selectScriptTests(["tools/other/direct.mjs"], selectionSources),
  [],
  "a tool file does not match another directory's test by basename alone",
);

const scriptReport = scriptTestReport({
  results: [
    {
      file: "scripts/b.test.mjs",
      status: 0,
      signal: null,
      elapsedMs: 250,
      startedAt: 110,
      finishedAt: 360,
      worker: 0,
    },
    {
      file: "scripts/a.test.mjs",
      status: 1,
      signal: null,
      elapsedMs: 50,
      startedAt: 150,
      finishedAt: 200,
      worker: 1,
    },
  ],
  inventory: ["scripts/a.test.mjs", "scripts/b.test.mjs", "scripts/c.test.mjs"],
  subset: true,
  changed: ["scripts/shared.mjs"],
  startedAt: 100,
  finishedAt: 400,
  concurrency: 2,
});
assert.equal(scriptReport.schema, "karst.script-test-costs.v2");
assert.equal(scriptReport.scope, "subset");
assert.equal(scriptReport.wallMs, 300);
assert.equal(scriptReport.concurrency, 2);
assert.deepEqual(
  scriptReport.testResults.map(
    ({ name, status, elapsedMs, startedOffsetMs, endedOffsetMs, worker }) => ({
      name,
      status,
      elapsedMs,
      startedOffsetMs,
      endedOffsetMs,
      worker,
    }),
  ),
  [
    {
      name: "scripts/b.test.mjs",
      status: "passed",
      elapsedMs: 250,
      startedOffsetMs: 10,
      endedOffsetMs: 260,
      worker: 0,
    },
    {
      name: "scripts/a.test.mjs",
      status: "failed",
      elapsedMs: 50,
      startedOffsetMs: 50,
      endedOffsetMs: 100,
      worker: 1,
    },
  ],
);

const costSummary = summarizeTestCosts({
  repo: "/repo",
  top: 2,
  vitestReports: [
    {
      testResults: [
        {
          name: "/repo/packages/alpha/test/slow.test.ts",
          status: "passed",
          startTime: 100,
          endTime: 1100,
          assertionResults: [{}, {}],
        },
        {
          name: "/repo/packages/alpha/test/fast.test.ts",
          status: "passed",
          startTime: 100,
          endTime: 200,
          assertionResults: [{}],
        },
        {
          name: "/repo/packages/beta/test/medium.test.ts",
          status: "passed",
          startTime: 100,
          endTime: 600,
          assertionResults: [{}],
        },
      ],
    },
  ],
  scriptReports: [scriptReport],
});
assert.deepEqual(
  costSummary.slowestTests.map((row) => row.path),
  ["packages/alpha/test/slow.test.ts", "packages/beta/test/medium.test.ts"],
);
assert.deepEqual(
  costSummary.fileCountExposure.map(({ owner, files }) => ({ owner, files })),
  [
    { owner: "@karst/alpha", files: 2 },
    { owner: "@karst/beta", files: 1 },
  ],
);
assert.deepEqual(
  costSummary.slowestScripts.map((row) => row.path),
  ["scripts/b.test.mjs", "scripts/a.test.mjs"],
);
assert.equal(costSummary.scriptRuns.length, 1);
assert.deepEqual(
  {
    wallMs: costSummary.scriptRuns[0].wallMs,
    concurrency: costSummary.scriptRuns[0].concurrency,
    criticalWorker: costSummary.scriptRuns[0].criticalWorker,
    tailPath: costSummary.scriptRuns[0].tailPath,
    startupMs: costSummary.scriptRuns[0].startupMs,
    childMs: costSummary.scriptRuns[0].childMs,
    gapMs: costSummary.scriptRuns[0].gapMs,
    teardownMs: costSummary.scriptRuns[0].teardownMs,
  },
  {
    wallMs: 300,
    concurrency: 2,
    criticalWorker: 0,
    tailPath: "scripts/b.test.mjs",
    startupMs: 10,
    childMs: 250,
    gapMs: 0,
    teardownMs: 40,
  },
);
assert.deepEqual(
  costSummary.scriptRuns[0].criticalPath.map((row) => row.path),
  ["scripts/b.test.mjs"],
);
assert.match(formatTestCostSummary(costSummary), /measured file wall/i);
assert.match(formatTestCostSummary(costSummary), /file-count exposure.*not measured time/i);
assert.match(
  formatTestCostSummary(costSummary),
  /script runner critical path.*measured timeline/is,
);
assert.match(formatTestCostSummary(costSummary), /40ms teardown/);
assert.throws(
  () =>
    summarizeTestCosts({
      scriptReports: [
        {
          ...scriptReport,
          testResults: scriptReport.testResults.map((row, index) =>
            index === 0 ? { ...row, endedOffsetMs: scriptReport.wallMs + 1 } : row,
          ),
        },
      ],
    }),
  /invalid offsets/,
  "an impossible timeline must not produce a critical-path claim",
);
assert.equal(testCostArgs(["--", "--top", "3"]).top, 3, "pnpm's argument separator is inert");

const failureCollect = runFixture(
  [
    [
      "a.test.mjs",
      "await new Promise((resolve) => setTimeout(resolve, 80));\nthrow new Error('deliberate-red');\n",
    ],
    ["b.test.mjs", "process.exit(2);\n"],
    ["c.test.mjs", 'process.kill(process.pid, "SIGTERM");\n'],
    [
      "d.test.mjs",
      "await new Promise((resolve) => setTimeout(resolve, 160));\n" +
        "process.stdout.write('D-AFTER-PROCESS-REDS\\n');\n",
    ],
  ],
  [],
  [],
  { KARST_SCRIPT_TEST_CONCURRENCY: "2" },
  {
    schema: "karst.script-test-costs.v2",
    testResults: [
      { name: "scripts/a.test.mjs", elapsedMs: 80 },
      { name: "scripts/b.test.mjs", elapsedMs: 20 },
      { name: "scripts/c.test.mjs", elapsedMs: 10 },
      { name: "scripts/d.test.mjs", elapsedMs: 160 },
    ],
  },
);
assert.equal(failureCollect.status, 1);
assert.match(`${failureCollect.stdout}\n${failureCollect.stderr}`, /deliberate-red/);
assert.match(failureCollect.stdout, /D-AFTER-PROCESS-REDS/);
assert.match(
  failureCollect.stderr,
  /failed: scripts\/a\.test\.mjs, scripts\/b\.test\.mjs, scripts\/c\.test\.mjs \(signal SIGTERM\)/,
);
assert.match(failureCollect.stdout, /concurrency 2/);
assert.equal(failureCollect.report.schema, "karst.script-test-costs.v2");
assert.equal(failureCollect.report.concurrency, 2);
assert.deepEqual(
  failureCollect.report.testResults.map((row) => row.name),
  ["scripts/a.test.mjs", "scripts/b.test.mjs", "scripts/c.test.mjs", "scripts/d.test.mjs"],
  "history changes launch order, never stable result order",
);
const failureRows = Object.fromEntries(
  failureCollect.report.testResults.map((row) => [row.name, row]),
);
assert.ok(
  failureRows["scripts/d.test.mjs"].startedOffsetMs <
    failureRows["scripts/b.test.mjs"].startedOffsetMs,
  "the longest known child must launch in the first worker wave",
);
assert.ok(
  failureRows["scripts/d.test.mjs"].startedOffsetMs <
    failureRows["scripts/a.test.mjs"].endedOffsetMs,
  "the first worker wave must overlap",
);
assert.notEqual(failureRows["scripts/a.test.mjs"].worker, failureRows["scripts/d.test.mjs"].worker);
assert.ok(
  failureCollect.report.wallMs >=
    Math.max(...failureCollect.report.testResults.map((row) => row.endedOffsetMs)),
);

const heavyCollect = runFixture(
  [
    ["a.test.mjs", "await new Promise((resolve) => setTimeout(resolve, 80));\n"],
    [
      "lint-typecheck-coverage.test.mjs",
      "await new Promise((resolve) => setTimeout(resolve, 80));\n",
    ],
    ["b.test.mjs", "await new Promise((resolve) => setTimeout(resolve, 80));\n"],
    ["solid-kernel-vendor.test.mjs", "await new Promise((resolve) => setTimeout(resolve, 80));\n"],
  ],
  [],
  [],
  { KARST_SCRIPT_TEST_CONCURRENCY: "2" },
);
assert.equal(heavyCollect.status, 0, heavyCollect.stderr);
const heavyRows = Object.fromEntries(heavyCollect.report.testResults.map((row) => [row.name, row]));
assert.ok(
  heavyRows["scripts/lint-typecheck-coverage.test.mjs"].startedOffsetMs >=
    Math.max(
      heavyRows["scripts/a.test.mjs"].endedOffsetMs,
      heavyRows["scripts/b.test.mjs"].endedOffsetMs,
    ),
  "a scanner-heavy test must start only after the ordinary pool drains",
);
assert.ok(
  heavyRows["scripts/lint-typecheck-coverage.test.mjs"].startedOffsetMs <
    heavyRows["scripts/solid-kernel-vendor.test.mjs"].endedOffsetMs &&
    heavyRows["scripts/solid-kernel-vendor.test.mjs"].startedOffsetMs <
      heavyRows["scripts/lint-typecheck-coverage.test.mjs"].endedOffsetMs,
  "the two scanner-heavy tests should overlap after the ordinary pool drains",
);
assert.notEqual(
  heavyRows["scripts/lint-typecheck-coverage.test.mjs"].worker,
  heavyRows["scripts/solid-kernel-vendor.test.mjs"].worker,
);

const rootPackage = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
const workflow = parse(readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8"));

const bootstrapPasses = runLaneFixture(rootPackage.scripts["test:scripts"], [
  ["run-script-tests.test.mjs", 'process.stdout.write("BOOTSTRAP-ONCE\\n");\n'],
  ["zz-later.test.mjs", 'process.stdout.write("LATER-AFTER-BOOTSTRAP-GREEN\\n");\n'],
]);
assert.equal(bootstrapPasses.status, 0, bootstrapPasses.stderr);
assert.equal(
  bootstrapPasses.stdout.match(/BOOTSTRAP-ONCE/g)?.length,
  1,
  `the green lane repeated its runner bootstrap:\n${bootstrapPasses.stdout}`,
);
assert.match(bootstrapPasses.stdout, /LATER-AFTER-BOOTSTRAP-GREEN/);
assert.equal(bootstrapPasses.report.scope, "post-bootstrap");
assert.deepEqual(bootstrapPasses.report.preRunFiles, ["scripts/run-script-tests.test.mjs"]);
assert.deepEqual(
  bootstrapPasses.report.testResults.map((row) => row.name),
  ["scripts/zz-later.test.mjs"],
);

const bootstrapFails = runLaneFixture(rootPackage.scripts["test:scripts"], [
  [
    "run-script-tests.test.mjs",
    'process.stderr.write("BOOTSTRAP-RED\\n"); process.exitCode = 1;\n',
  ],
  ["zz-later.test.mjs", 'process.stdout.write("LATER-AFTER-BOOTSTRAP-RED\\n");\n'],
]);
assert.equal(bootstrapFails.status, 1);
assert.match(bootstrapFails.stderr, /BOOTSTRAP-RED/);
assert.match(bootstrapFails.stdout, /LATER-AFTER-BOOTSTRAP-RED/);

function validWiringInput() {
  return {
    rootPackage: structuredClone(rootPackage),
    workflow: structuredClone(workflow),
    scriptTests: ["scripts/example.test.mjs", "scripts/gen-guidance.test.mjs"],
  };
}

function expectWiringFailure(label, mutate, expected) {
  const input = validWiringInput();
  mutate(input);
  const errors = checkScriptTestLane(input);
  assert.notEqual(errors.length, 0, `${label} unexpectedly passed`);
  assert.match(errors.join("\n"), expected, `${label} failed opaquely`);
  process.stdout.write(`${label}: ${errors.join(" | ")}\n`);
}

assert.deepEqual(checkScriptTestLane(validWiringInput()), []);

expectWiringFailure(
  "empty inventory",
  (input) => {
    input.scriptTests = [];
  },
  /script self-test inventory is empty/,
);

expectWiringFailure(
  "missing package command",
  (input) => {
    delete input.rootPackage.scripts["test:scripts"];
  },
  /root package.*test:scripts/,
);

expectWiringFailure(
  "non-canonical package command",
  (input) => {
    input.rootPackage.scripts["test:scripts"] = "node scripts/one.test.mjs";
  },
  /canonical runner/,
);

expectWiringFailure(
  "runner self-test is not bootstrapped",
  (input) => {
    input.rootPackage.scripts["test:scripts"] = "node scripts/run-script-tests.mjs";
  },
  /bootstrap.*runner self-test/,
);

expectWiringFailure(
  "missing checks step",
  (input) => {
    input.workflow.jobs.checks.steps = input.workflow.jobs.checks.steps.filter(
      (step) => step.run !== "pnpm test:scripts",
    );
  },
  /checks.*exactly once/,
);

expectWiringFailure(
  "duplicate checks step",
  (input) => {
    input.workflow.jobs.checks.steps.push({ run: "pnpm test:scripts" });
  },
  /checks.*exactly once/,
);

expectWiringFailure(
  "missing live generator self-test",
  (input) => {
    input.scriptTests = input.scriptTests.filter(
      (file) => file !== "scripts/gen-guidance.test.mjs",
    );
  },
  /gen-guidance\.test\.mjs.*live.*gen-guidance.*check/i,
);

expectWiringFailure(
  "duplicate live generator check",
  (input) => {
    input.workflow.jobs.checks.steps.push({
      run: "node scripts/gen-guidance.mjs --check",
    });
  },
  /gen-guidance\.mjs --check.*already owned.*gen-guidance\.test\.mjs/i,
);

expectWiringFailure(
  "standalone self-test duplicates the lane",
  (input) => {
    input.workflow.jobs.checks.steps.push({
      run: "node scripts/example.test.mjs",
    });
  },
  /example\.test\.mjs.*duplicates.*test:scripts/i,
);

expectWiringFailure(
  "checks step ignores failure",
  (input) => {
    const step = input.workflow.jobs.checks.steps.find(
      (candidate) => candidate.run === "pnpm test:scripts",
    );
    step["continue-on-error"] = true;
  },
  /must gate the job/,
);

expectWiringFailure(
  "checks step is conditional",
  (input) => {
    const step = input.workflow.jobs.checks.steps.find(
      (candidate) => candidate.run === "pnpm test:scripts",
    );
    step.if = "false";
  },
  /must be unconditional/,
);

expectWiringFailure(
  "checks step changes working directory",
  (input) => {
    const step = input.workflow.jobs.checks.steps.find(
      (candidate) => candidate.run === "pnpm test:scripts",
    );
    step["working-directory"] = "scripts";
  },
  /repository root/,
);

expectWiringFailure(
  "checks job ignores failure",
  (input) => {
    input.workflow.jobs.checks["continue-on-error"] = true;
  },
  /checks.*job.*must gate/,
);

expectWiringFailure(
  "checks job is conditional",
  (input) => {
    input.workflow.jobs.checks.if = "false";
  },
  /checks.*job.*unconditional/,
);

expectWiringFailure(
  "checks job changes working directory",
  (input) => {
    input.workflow.jobs.checks.defaults = {
      run: { "working-directory": "scripts" },
    };
  },
  /checks.*job.*repository root/,
);

expectWiringFailure(
  "workflow changes working directory",
  (input) => {
    input.workflow.defaults = {
      run: { "working-directory": "scripts" },
    };
  },
  /workflow.*repository root/,
);

expectWiringFailure(
  "inventory contains an out-of-scope path",
  (input) => {
    input.scriptTests = ["packages/example.test.mjs"];
  },
  /outside `scripts\/\*\.test\.mjs`/,
);

process.stdout.write(
  "run-script-tests: discovery, continuation, and fail-closed wiring tests passed\n",
);
