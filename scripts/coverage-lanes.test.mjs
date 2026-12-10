import assert from "node:assert/strict";

import {
  deadFunctions,
  driftWarnings,
  laneVitestArgs,
  mergeCoverage,
  summarize,
} from "./coverage-lanes.mjs";

// Lane arguments: the default lane takes the root config; the others name theirs.
const defaultArgs = laneVitestArgs("default", "/out/default");
assert.equal(defaultArgs[0], "run");
assert.ok(!defaultArgs.includes("-c"));
assert.ok(defaultArgs.includes("--coverage.reportsDirectory=/out/default"));
assert.ok(defaultArgs.includes("--coverage.reportOnFailure"));
assert.ok(defaultArgs.includes("--coverage.include=packages/*/src/**/*.{ts,tsx}"));
assert.ok(!defaultArgs.includes("--coverage.autoAttachSubprocess"));
assert.deepEqual(laneVitestArgs("browser", "/out/browser").slice(0, 3), [
  "run",
  "-c",
  "vitest.browser.config.ts",
]);
const trial = laneVitestArgs("slow", "/out/slow", { subprocess: true, extra: ["packages/os"] });
assert.ok(trial.includes("--coverage.autoAttachSubprocess"));
assert.equal(trial.at(-1), "packages/os");
assert.throws(() => laneVitestArgs("nightly", "/out"), /unknown lane/u);

// Two lanes over one file: `a` runs in the default lane only, `b` in the slow lane only, `c` in
// neither. A second file runs nowhere.
const position = (line, column) => ({ line, column });
const span = (line) => ({ start: position(line, 0), end: position(line, 10) });
const file = (statementHits, functionHits) => ({
  path: "/repo/packages/a/src/x.ts",
  statementMap: { 0: span(1), 1: span(5), 2: span(9) },
  fnMap: {
    0: { name: "a", decl: span(1), loc: span(1) },
    1: { name: "b", decl: span(5), loc: span(5) },
    2: { name: "c", decl: span(9), loc: span(9) },
  },
  s: statementHits,
  f: functionHits,
});
const unrun = {
  path: "/repo/packages/a/src/gone.ts",
  statementMap: { 0: span(1) },
  fnMap: { 0: { name: "gone", decl: span(1), loc: span(1) } },
  s: { 0: 0 },
  f: { 0: 0 },
};
const merged = mergeCoverage(
  {
    default: {
      "/repo/packages/a/src/x.ts": file({ 0: 3, 1: 0, 2: 0 }, { 0: 3, 1: 0, 2: 0 }),
      "/repo/packages/a/src/gone.ts": unrun,
    },
    slow: { "/repo/packages/a/src/x.ts": file({ 0: 0, 1: 1, 2: 0 }, { 0: 0, 1: 1, 2: 0 }) },
  },
  "/repo",
);
assert.deepEqual(merged["packages/a/src/x.ts"], {
  statements: { total: 3, hit: 2 },
  functions: { total: 3, hit: 2 },
  statementsHitByLane: { default: 1, slow: 1 },
  unhitFunctions: [{ name: "c", line: 9 }],
});
assert.deepEqual(merged["packages/a/src/gone.ts"].unhitFunctions, [{ name: "gone", line: 1 }]);
assert.deepEqual(summarize(merged), {
  "packages/a": {
    files: 2,
    unrunFiles: ["packages/a/src/gone.ts"],
    statements: 4,
    statementsHit: 2,
    functions: 4,
    functionsHit: 2,
  },
});

// A file whose locations differ between lanes changed between the runs.
const moved = mergeCoverage(
  {
    default: { "/repo/packages/a/src/x.ts": file({ 0: 1, 1: 1, 2: 1 }, { 0: 1, 1: 1, 2: 1 }) },
    slow: {
      "/repo/packages/a/src/x.ts": {
        ...file({ 0: 1, 1: 1, 2: 1 }, { 0: 1, 1: 1, 2: 1 }),
        statementMap: { 0: span(2), 1: span(5), 2: span(9) },
      },
    },
  },
  "/repo",
);
assert.equal(moved["packages/a/src/x.ts"].inconsistent, true);

// Lanes run in separate invocations must describe one tree.
const at = (commit, dirty = false) => ({ commit, dirty });
assert.deepEqual(driftWarnings({ default: at("a".repeat(40)), slow: at("a".repeat(40)) }), []);
assert.deepEqual(
  driftWarnings({
    default: at("a".repeat(40)),
    slow: at("b".repeat(40), true),
    browser: undefined,
  }),
  [
    "no run record for browser",
    "lanes ran at different commits: default aaaaaaaaa, slow bbbbbbbbb",
    "ran on a dirty tree: slow",
  ],
);

// Dead functions: unrun and named once. `c` is named elsewhere, `gone_2` is a provider suffix and
// `(anonymous_0)` has no name; `ran` ran.
const unrunFile = (names) => ({ unhitFunctions: names.map((name, line) => ({ name, line })) });
assert.deepEqual(
  deadFunctions(
    {
      "packages/a/src/x.ts": unrunFile(["lonely", "c", "gone_2", "(anonymous_0)"]),
      "packages/a/src/y.ts": { unhitFunctions: [] },
      "packages/catalog/src/solid/lib/utils.ts": unrunFile(["lonely"]),
    },
    new Map([
      ["lonely", 1],
      ["c", 3],
      ["gone_2", 1],
      ["ran", 1],
    ]),
  ),
  [{ file: "packages/a/src/x.ts", name: "lonely", line: 0 }],
);

console.log("coverage-lanes.test: ok");
