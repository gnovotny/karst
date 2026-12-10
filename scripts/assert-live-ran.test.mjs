#!/usr/bin/env node

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateLiveReports } from "./assert-live-ran.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = (name, run) => {
  run();
  process.stdout.write(`  ok   ${name}\n`);
};
const absolute = (file) => join(REPO, file);
const result = ({
  gate = "SHAPE_LIVE_PG",
  expectedFiles = ["packages/a/test/a.live.test.ts"],
  testResults = [],
}) =>
  evaluateLiveReports({
    gate,
    expectedFiles,
    reports: [{ testResults }],
    repoRoot: REPO,
  });
const row = (file, statuses) => ({
  name: absolute(file),
  assertionResults: statuses.map((status) => ({ status })),
});
const scenarios = [
  {
    name: "a collected file with zero passes fails",
    run: () => result({ testResults: [row("packages/a/test/a.live.test.ts", [])] }),
    pattern: /0 passing cases/,
  },
  {
    name: "any skipped case fails",
    run: () =>
      result({
        testResults: [row("packages/a/test/a.live.test.ts", ["passed", "pending"])],
      }),
    pattern: /1 skipped case/,
  },
  {
    name: "a duplicate file row fails",
    run: () =>
      evaluateLiveReports({
        gate: "SHAPE_LIVE_PG",
        expectedFiles: ["packages/a/test/a.live.test.ts"],
        reports: [
          { testResults: [row("packages/a/test/a.live.test.ts", ["passed"])] },
          { testResults: [row("packages/a/test/a.live.test.ts", ["passed"])] },
        ],
        repoRoot: REPO,
      }),
    pattern: /duplicate report row/,
  },
  {
    name: "an unknown gate fails",
    run: () =>
      evaluateLiveReports({
        gate: "UNKNOWN_GATE",
        expectedFiles: undefined,
        reports: [],
        repoRoot: REPO,
      }),
    pattern: /no test file.*UNKNOWN_GATE/,
  },
  {
    name: "a discovered file absent from all reports fails",
    run: () => result({ testResults: [] }),
    pattern: /NOT PRESENT in any report/,
  },
  {
    name: "a failed assertion prevents an evidence row",
    run: () =>
      result({
        testResults: [row("packages/a/test/a.live.test.ts", ["passed", "failed"])],
      }),
    pattern: /1 failed case/,
  },
];

for (const scenario of scenarios) {
  check(scenario.name, () => {
    const actual = scenario.run();
    assert.ok(actual.problems.length > 0, `${scenario.name}: expected a refusal`);
    assert.match(actual.problems.join("\n"), scenario.pattern, scenario.name);
  });
}

check("separate reports contribute one tally per expected file", () => {
  const first = "packages/a/test/a.live.test.ts";
  const second = "packages/b/test/b.live.test.ts";
  const success = evaluateLiveReports({
    gate: "SHAPE_LIVE_PG",
    expectedFiles: [first, second],
    reports: [
      { testResults: [row(first, ["passed", "passed"])] },
      { testResults: [row(second, ["passed"])] },
    ],
    repoRoot: REPO,
  });
  assert.deepEqual(success.problems, []);
  assert.deepEqual(
    success.rows.filter((entry) => entry.file === first),
    [
      {
        kind: "assert-live-ran-file-v1",
        gate: "SHAPE_LIVE_PG",
        file: first,
        passing: 2,
        skipped: 0,
      },
    ],
  );
  assert.deepEqual(
    success.rows.filter((entry) => entry.file === second),
    [
      {
        kind: "assert-live-ran-file-v1",
        gate: "SHAPE_LIVE_PG",
        file: second,
        passing: 1,
        skipped: 0,
      },
    ],
  );
  assert.equal(success.rows.length, 2);
});

check("successful rows are path-sorted and machine-readable", () => {
  const success = evaluateLiveReports({
    gate: "SHAPE_LIVE_PG",
    expectedFiles: ["packages/z/test/z.live.test.ts", "packages/a/test/a.live.test.ts"],
    reports: [
      {
        testResults: [
          row("packages/z/test/z.live.test.ts", ["passed"]),
          row("packages/a/test/a.live.test.ts", ["passed", "passed"]),
        ],
      },
    ],
    repoRoot: REPO,
  });
  assert.deepEqual(success.problems, []);
  assert.deepEqual(success.rows, [
    {
      kind: "assert-live-ran-file-v1",
      gate: "SHAPE_LIVE_PG",
      file: "packages/a/test/a.live.test.ts",
      passing: 2,
      skipped: 0,
    },
    {
      kind: "assert-live-ran-file-v1",
      gate: "SHAPE_LIVE_PG",
      file: "packages/z/test/z.live.test.ts",
      passing: 1,
      skipped: 0,
    },
  ]);
  assert.equal(success.total, 3);
});

process.stdout.write("assert-live-ran.test: live-family evidence mutations passed.\n");
