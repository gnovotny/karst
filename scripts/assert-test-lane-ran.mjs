#!/usr/bin/env node
/**
 * Runtime half of the test-job collection census. lint-test-gates proves the lane
 * configs *would* collect the tree. This proves *this run* collected the `test` job's files.
 *
 * Usage: node scripts/assert-test-lane-ran.mjs --all <json> --slow <json> --browser <json>
 *
 * Not assert-live-ran: that tool is env-gate occupancy (pass/skip counts), not
 * collection coverage.
 */
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { listCollectedTestFiles } from "./lint-test-gates.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE =
  "usage: node scripts/assert-test-lane-ran.mjs --all <json> --slow <json> --browser <json>";

/** Repo-relative posix path. Backslashes become `/` so Windows report rows match lint-test-gates. */
export function normalizeReportPath(name, repoRoot) {
  const asPosix = String(name).replaceAll("\\", "/");
  const root = String(repoRoot).replaceAll("\\", "/").replace(/\/$/, "");
  if (asPosix === root) return "";
  if (asPosix.startsWith(`${root}/`)) return asPosix.slice(root.length + 1);
  if (!asPosix.startsWith("/") && !/^[A-Za-z]:\//.test(asPosix)) {
    return asPosix.replace(/^\.\//, "");
  }
  return relative(repoRoot, name).replaceAll("\\", "/");
}

function rowsOf(report) {
  return Array.isArray(report?.testResults) ? report.testResults : [];
}

export function evaluateTestLaneReports({
  expectedFiles,
  allReport,
  slowReport,
  browserReport,
  repoRoot,
}) {
  const problems = [];
  const expected = [...(expectedFiles ?? [])];
  if (expected.length === 0) {
    return {
      problems: ["lint-test-gates collection set is empty; refusing vacuous green"],
      collected: [],
    };
  }

  const expectedSet = new Set(expected);
  const seen = new Set();
  const allRows = rowsOf(allReport);
  const slowRows = rowsOf(slowReport);
  const browserRows = rowsOf(browserReport);

  if (allRows.length === 0 && slowRows.length === 0 && browserRows.length === 0) {
    return {
      problems: ["every lane report is empty; refusing vacuous green"],
      collected: [],
    };
  }

  for (const row of [...allRows, ...slowRows, ...browserRows]) {
    if (typeof row?.name !== "string" || row.name.length === 0) {
      problems.push("a testResults row has no name");
      continue;
    }
    const file = normalizeReportPath(row.name, repoRoot);
    if (seen.has(file)) {
      problems.push(`${file}\n    duplicate report row`);
      continue;
    }
    seen.add(file);
  }

  for (const file of [...expectedSet].sort()) {
    if (!seen.has(file)) {
      problems.push(
        `${file}\n    omitted — listed by lint-test-gates, absent from every lane report`,
      );
    }
  }
  for (const file of [...seen].sort()) {
    if (!expectedSet.has(file)) {
      problems.push(`${file}\n    extra — present in a report, not listed by any lane`);
    }
  }

  return { problems, collected: [...seen].sort() };
}

export function parseLaneReportArgs(argv) {
  const paths = {};
  const keys = { "--all": "allPath", "--slow": "slowPath", "--browser": "browserPath" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (Object.hasOwn(keys, flag)) {
      if (value === undefined || value.startsWith("--")) {
        return { error: USAGE };
      }
      paths[keys[flag]] = value;
      i += 1;
      continue;
    }
    return { error: `unknown argument ${flag}` };
  }
  if (!paths.allPath || !paths.slowPath || !paths.browserPath) return { error: USAGE };
  return paths;
}

function readReport(path) {
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} is not a vitest JSON report object`);
  }
  return parsed;
}

export function main(
  argv = process.argv.slice(2),
  {
    // The `test` job's lanes only: the solid-kernel lane runs in its own job.
    listFiles = (repo) => listCollectedTestFiles(repo, { job: "test" }),
    repoRoot = REPO,
    readReportFile = readReport,
  } = {},
) {
  const parsed = parseLaneReportArgs(argv);
  if (parsed.error) {
    console.error(parsed.error);
    return 2;
  }

  const listed = listFiles(repoRoot);
  if (listed.errors.length > 0 || listed.files === null) {
    for (const message of listed.errors) console.error(`assert-test-lane-ran: ${message}`);
    return 1;
  }

  let allReport;
  let slowReport;
  let browserReport;
  try {
    allReport = readReportFile(parsed.allPath);
    slowReport = readReportFile(parsed.slowPath);
    browserReport = readReportFile(parsed.browserPath);
  } catch (error) {
    console.error(`assert-test-lane-ran: cannot read report: ${error.message}`);
    return 1;
  }

  const result = evaluateTestLaneReports({
    expectedFiles: [...listed.files],
    allReport,
    slowReport,
    browserReport,
    repoRoot,
  });
  if (result.problems.length > 0) {
    console.error(`\nassert-test-lane-ran: ${result.problems.length} collection problem(s):\n`);
    for (const problem of result.problems) console.error(`  · ${problem}\n`);
    console.error(
      "lint-test-gates says these files would be collected. This run's reports do not match that set.",
    );
    return 1;
  }

  console.log(
    `assert-test-lane-ran: ${result.collected.length} file(s) collected; matches lint-test-gates union.`,
  );
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
