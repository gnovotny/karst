#!/usr/bin/env node
/**
 * Runtime half of the skipped-is-not-green guard. For a gate owned by the
 * current job, every discovered gated file must appear exactly once in the
 * supplied Vitest JSON reports with at least one pass and zero skips.
 *
 * Usage: node scripts/assert-live-ran.mjs <GATE_NAME> <report.json> [report.json …]
 */
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverGates } from "./lint-test-gates.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function evaluateLiveReports({ gate, expectedFiles, reports, repoRoot }) {
  if (expectedFiles === undefined) {
    return {
      problems: [
        `no test file in the tree is gated on ${gate}; discovery is empty or the gate is unknown`,
      ],
      rows: [],
      total: 0,
    };
  }
  if (expectedFiles.length === 0) {
    return {
      problems: [`gate ${gate} discovered zero test files`],
      rows: [],
      total: 0,
    };
  }

  const seen = new Map();
  const problems = [];
  for (const report of reports) {
    for (const testResult of report?.testResults ?? []) {
      const file = relative(repoRoot, testResult.name).split(sep).join("/");
      if (seen.has(file)) {
        problems.push(
          `${file}\n    duplicate report row; one file must contribute exactly one evidence tally`,
        );
        continue;
      }
      const tally = { passed: 0, skipped: 0, failed: 0 };
      for (const assertion of testResult.assertionResults ?? []) {
        if (assertion.status === "passed") tally.passed += 1;
        else if (assertion.status === "failed") tally.failed += 1;
        else tally.skipped += 1;
      }
      seen.set(file, tally);
    }
  }

  const rows = [];
  for (const file of [...expectedFiles].sort()) {
    const tally = seen.get(file);
    if (tally === undefined) {
      problems.push(
        `${file}\n    NOT PRESENT in any report — the job never collected it. ` +
          "Check the job's package filter, or the package's test-script name filter.",
      );
      continue;
    }
    if (tally.passed === 0) {
      problems.push(
        `${file}\n    0 passing cases (${tally.skipped} skipped, ${tally.failed} failed). ` +
          `${gate} was set, but this file's gated suite did not actually execute.`,
      );
      continue;
    }
    if (tally.skipped > 0) {
      problems.push(
        `${file}\n    ${tally.skipped} skipped case${tally.skipped === 1 ? "" : "s"} alongside ${tally.passed} passing. ` +
          "A skip inside a live block is silence with extra steps — remove it or move it out.",
      );
      continue;
    }
    if (tally.failed > 0) {
      problems.push(
        `${file}\n    ${tally.failed} failed case${tally.failed === 1 ? "" : "s"} alongside ${tally.passed} passing; ` +
          "a failing file cannot produce success evidence.",
      );
      continue;
    }
    rows.push({
      kind: "assert-live-ran-file-v1",
      gate,
      file,
      passing: tally.passed,
      skipped: 0,
    });
  }
  return {
    problems,
    rows,
    total: rows.reduce((sum, row) => sum + row.passing, 0),
  };
}

export function main(argv = process.argv.slice(2)) {
  const [gate, ...reportPaths] = argv;
  if (!gate || reportPaths.length === 0) {
    console.error("usage: node scripts/assert-live-ran.mjs <GATE_NAME> <report.json> [...]");
    return 2;
  }

  const gates = discoverGates();
  const entry = gates.get(gate);
  const reports = [];
  for (const reportPath of reportPaths) {
    try {
      reports.push(JSON.parse(readFileSync(reportPath, "utf8")));
    } catch (error) {
      console.error(`assert-live-ran: cannot read report ${reportPath}: ${error.message}`);
      return 1;
    }
  }

  const result = evaluateLiveReports({
    gate,
    expectedFiles: entry === undefined ? undefined : [...entry.files],
    reports,
    repoRoot: REPO,
  });
  if (result.problems.length > 0) {
    console.error(
      `\nassert-live-ran: ${gate} — ${result.problems.length} gated file problem(s):\n`,
    );
    for (const problem of result.problems) console.error(`  · ${problem}\n`);
    console.error(
      `The job set ${gate}, so these suites were supposed to run for real.\n` +
        "A green job here would mean the admission clause resting on this family is resting on nothing.",
    );
    return 1;
  }

  for (const row of result.rows) console.log(JSON.stringify(row));
  console.log(
    `assert-live-ran: ${gate} — ${result.rows.length} gated file(s) executed, ` +
      `${result.total} passing, 0 skipped.`,
  );
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
