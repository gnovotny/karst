#!/usr/bin/env node
/**
 * Self-test for the test-job collection checker.
 *
 * Authority: evaluateTestLaneReports goes red on a planted miss. The CI job is
 * fail-fast, so this file — not `ci-local test` — is what proves the miss path.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { evaluateTestLaneReports, main } from "./assert-test-lane-ran.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
const check = (name, run) => {
  try {
    run();
    process.stdout.write(`  ok   ${name}\n`);
  } catch (error) {
    failures += 1;
    process.stderr.write(`  FAIL ${name}\n       ${error.message}\n`);
  }
};

const report = (files) => ({
  testResults: files.map((file) => ({ name: join(REPO, file) })),
});

const evaluate = ({
  expectedFiles,
  allFiles = [],
  slowFiles = [],
  browserFiles = [],
  allReport,
  slowReport,
  browserReport,
  repoRoot = REPO,
}) =>
  evaluateTestLaneReports({
    expectedFiles,
    allReport: allReport ?? report(allFiles),
    slowReport: slowReport ?? report(slowFiles),
    browserReport: browserReport ?? report(browserFiles),
    repoRoot,
  });

const A = "packages/a/test/a.test.ts";
const B = "packages/b/test/b.test.ts";
const C = "packages/c/test/c.test.ts";

check("empty reports refuse (not vacuous green)", () => {
  const actual = evaluate({ expectedFiles: [A, B], allFiles: [], slowFiles: [] });
  assert.ok(actual.problems.length > 0, "empty reports must refuse");
  assert.match(actual.problems.join("\n"), /empty/);
});

check("omitted expected file is named", () => {
  const actual = evaluate({ expectedFiles: [A, B], allFiles: [A], slowFiles: [] });
  assert.ok(actual.problems.length > 0, "omission must refuse");
  assert.match(actual.problems.join("\n"), /packages\/b\/test\/b\.test\.ts/);
  assert.match(actual.problems.join("\n"), /omitted|absent|NOT PRESENT|missing/i);
});

check("extra unexpected file is named", () => {
  const actual = evaluate({ expectedFiles: [A], allFiles: [A, C], slowFiles: [] });
  assert.ok(actual.problems.length > 0, "stale extra must refuse");
  assert.match(actual.problems.join("\n"), /packages\/c\/test\/c\.test\.ts/);
  assert.match(actual.problems.join("\n"), /extra|unexpected|stale/i);
});

check("default ∪ slow ∪ browser complete exits clean", () => {
  const actual = evaluate({
    expectedFiles: [A, B, C],
    allFiles: [A],
    slowFiles: [B],
    browserFiles: [C],
  });
  assert.deepEqual(actual.problems, []);
});

check("a browser member absent from the browser report is named", () => {
  const actual = evaluate({ expectedFiles: [A, B, C], allFiles: [A], slowFiles: [B] });
  assert.match(actual.problems.join("\n"), /packages\/c\/test\/c\.test\.ts\n\s+omitted/);
});

check("the same file in two lane reports refuses as a duplicate", () => {
  const actual = evaluate({ expectedFiles: [A], slowFiles: [A], browserFiles: [A] });
  assert.match(actual.problems.join("\n"), /duplicate/i);
});

check("CLI refuses without the browser report", () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const code = main(["--all", "all.json", "--slow", "slow.json"], {
      listFiles: () => {
        throw new Error("must refuse before listing");
      },
      repoRoot: REPO,
    });
    assert.equal(code, 2);
  } finally {
    console.error = originalError;
  }
});

check("duplicate path in one report refuses", () => {
  const actual = evaluate({
    expectedFiles: [A],
    allReport: report([A, A]),
    slowReport: report([]),
  });
  assert.ok(actual.problems.length > 0, "duplicate must refuse");
  assert.match(actual.problems.join("\n"), /packages\/a\/test\/a\.test\.ts/);
  assert.match(actual.problems.join("\n"), /duplicate/i);
});

check("path separator normalized to /", () => {
  const actual = evaluate({
    expectedFiles: [A],
    allReport: { testResults: [{ name: `${REPO}/${A}`.replaceAll("/", "\\") }] },
    slowReport: report([]),
  });
  assert.deepEqual(actual.problems, []);
});

check("an empty expected set refuses", () => {
  const actual = evaluate({ expectedFiles: [], allFiles: [], slowFiles: [] });
  assert.ok(actual.problems.length > 0, "empty expected set must refuse");
});

check("CLI planted omit exits non-zero and names the file", () => {
  const scratch = mkdtempSync(join(tmpdir(), "assert-test-lane-"));
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    const allPath = join(scratch, "all.json");
    const slowPath = join(scratch, "slow.json");
    const browserPath = join(scratch, "browser.json");
    writeFileSync(allPath, JSON.stringify(report([A])));
    writeFileSync(slowPath, JSON.stringify(report([])));
    writeFileSync(browserPath, JSON.stringify(report([])));
    const code = main(["--all", allPath, "--slow", slowPath, "--browser", browserPath], {
      listFiles: () => ({ files: new Set([A, B]), errors: [] }),
      repoRoot: REPO,
    });
    assert.notEqual(code, 0, "CLI must refuse a planted omit");
    assert.match(errors.join("\n"), /packages\/b\/test\/b\.test\.ts/);
  } finally {
    console.error = originalError;
    rmSync(scratch, { recursive: true, force: true });
  }
});

check("CLI complete reports exit 0", () => {
  const scratch = mkdtempSync(join(tmpdir(), "assert-test-lane-"));
  try {
    const allPath = join(scratch, "all.json");
    const slowPath = join(scratch, "slow.json");
    const browserPath = join(scratch, "browser.json");
    writeFileSync(allPath, JSON.stringify(report([A])));
    writeFileSync(slowPath, JSON.stringify(report([B])));
    writeFileSync(browserPath, JSON.stringify(report([C])));
    const code = main(["--all", allPath, "--slow", slowPath, "--browser", browserPath], {
      listFiles: () => ({ files: new Set([A, B, C]), errors: [] }),
      repoRoot: REPO,
    });
    assert.equal(code, 0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

check("ci.yml keeps delegated lanes and asserts their reports", () => {
  const workflow = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  const testBlock = workflow.split(/\n  test:\n/)[1]?.split(/\n  [a-z0-9-]+:\n/)[0] ?? "";
  assert.match(testBlock, /^\s+- run: pnpm test:all\s*$/m);
  // Unconditional, or `if: always()` so a red earlier lane does not skip it.
  assert.match(testBlock, /^\s+(?:- run|- if: always\(\)\n\s+run): pnpm test:slow\s*$/m);
  assert.match(testBlock, /^\s+(?:- run|- if: always\(\)\n\s+run): pnpm test:browser\s*$/m);
  const allAt = testBlock.indexOf("pnpm test:all");
  const slowAt = testBlock.indexOf("pnpm test:slow");
  const browserAt = testBlock.indexOf("pnpm test:browser");
  const assertAt = testBlock.indexOf("node scripts/assert-test-lane-ran.mjs");
  assert.ok(
    allAt >= 0 && slowAt >= 0 && browserAt >= 0 && assertAt >= 0,
    "test job missing a required step",
  );
  assert.ok(
    allAt < slowAt && slowAt < browserAt && browserAt < assertAt,
    "assert step must follow every lane",
  );
  assert.match(
    testBlock,
    /assert-test-lane-ran\.mjs --all \.vitest-reports\/test-all\.json --slow \.vitest-reports\/test-slow\.json --browser \.vitest-reports\/test-browser\.json/,
  );
});

check("test:slow and test:browser emit the json reports the checker consumes", () => {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  assert.match(pkg.scripts["test:slow"], /--reporter=json/);
  assert.match(pkg.scripts["test:slow"], /\.vitest-reports\/test-slow\.json/);
  assert.match(pkg.scripts["test:browser"], /-c vitest\.browser\.config\.ts/);
  assert.match(pkg.scripts["test:browser"], /--reporter=json/);
  assert.match(pkg.scripts["test:browser"], /\.vitest-reports\/test-browser\.json/);
});

process.stdout.write(
  failures === 0
    ? "assert-test-lane-ran.test: empty, omit, extra, complete, duplicate, slash-normalization, CLI, and wiring passed.\n"
    : `assert-test-lane-ran.test: ${failures} check(s) FAILED\n`,
);
process.exit(failures === 0 ? 0 : 1);
