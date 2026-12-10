#!/usr/bin/env node
// scripts/test-select.test.mjs — self-test for the default-lane selector.
//
// Collected by `run-script-tests.mjs` (`pnpm test:scripts`), which is outside vitest's collection by
// design — a selector that decides what the test lane runs cannot be gated only by the lane it
// selects.
//
// SO NEITHER `pnpm test` NOR `pnpm test:all` RUNS ANYTHING IN THIS FILE, and that has misled a
// session: a green `test:all` was read as covering the two `--project` checks at the bottom, which
// then had to be invoked by hand. The local command that runs them is
// `node scripts/test-select.test.mjs`. A full `node scripts/ci-local.mjs checks` replay also reaches
// it through `pnpm test:scripts`, but that broader CI-status claim is not required for an ordinary
// selector edit.
//
// THE CI-DELEGATION CHECK STAYS HERE; moving it into `lint-test-gates.mjs` was proposed twice and is
// declined on evidence, so it does not need proposing a third time:
//
//   1. IT CLOSES NOTHING. `lint-test-gates.mjs` (`ci.yml:803`) and `pnpm test:scripts` (`:826`) are both
//      steps of the SAME `checks` job (`:783`), and `pnpm test:all` runs neither. The move changes
//      no lane, in CI or locally — it is a cohesion move wearing a coverage rationale.
//   2. IT BREAKS THE HOUSE IDIOM RATHER THAN ESTABLISHING ONE. `run-script-tests.test.mjs:124` reads
//      `ci.yml` and asserts ITS OWN `checks`-job wiring (invoked once, unconditional, no
//      `continue-on-error`, repo root) — the same shape as the check below, in the same lane. A
//      self-test asserting its subject's CI wiring is the existing practice with two instances;
//      moving one of them leaves the pair inconsistent for no gain.
//
// What #490 argues is narrower than "this belongs in lint-test-gates": it says lint-test-gates CANNOT see a
// `--project` filter. The test job's `assert-test-lane-ran.mjs` report gate now proves the actual
// partition: a gap is an omitted file and an overlap is a duplicate report row. Re-running Vitest
// collection three times in this self-test duplicated that stronger runtime proof.
//
// VERIFIED IN THE FAIL-CLOSED DIRECTION, NOT ONLY THE SELECTING ONE. This selector's dangerous
// failure is not "ran too much"; it is "ran a subset and reported green". Every path that must
// widen to the full lane is exercised below, because a selector observed only in its happy case is
// indistinguishable from one whose safety predicate never fires.
//
// Driven through the pure `decide()` rather than by writing fixtures into the tree: concurrent
// sessions share ONE worktree here, so a temp file created mid-run can be swept into a neighbour's
// commit.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CORE_BRIDGE_PACKAGE_LAYOUTS,
  CORE_BRIDGE_PACKAGE_MODE,
  coreBridgePackageLayoutFailures,
  decide,
  formatDecisionMode,
  fullLaneVitestArgs,
  GRAPH_VISIBLE,
  hasExecutableFileReadReference,
  hasExecutableReference,
  inertTestProse,
  markerPayload,
  mayWriteMarker,
  planLanes,
  dispatchJobNotices,
  planMain,
  projectTestProse,
  readSlowTests,
  readBrowserTests,
  readerReachesVitest,
  selectionBase,
  summaryFromOutput,
  vitestReaderSeeds,
} from "./test-select.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
};
const eq = (actual, expected, what) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
};
const has = (haystack, needle, what) => {
  if (!String(haystack).includes(needle)) {
    throw new Error(
      `${what}: expected to contain ${JSON.stringify(needle)}, got ${JSON.stringify(haystack)}`,
    );
  }
};

const MARKER = { commit: "abc1234", files: 998 };
const base = (over = {}) => ({
  marker: MARKER,
  markerIsAncestor: true,
  changed: ["packages/crypto/src/normalize.ts"],
  forceFull: false,
  ...over,
});

console.log("test-select.test: core-bridge package layout modes");

const PRE_MOVE_PACKAGES = {
  "packages/ir": "@karst/ir",
};
const POST_MOVE_PACKAGES = {
  "packages/nf-core": "@karst/nf-core",
  "packages/nf-transform": "@karst/nf-transform",
  "packages/nf-interpreter": "@karst/nf-interpreter",
  "packages/atlas": "@karst/atlas",
};

check("pre-move recognizes the current IR owner", () => {
  eq(coreBridgePackageLayoutFailures(PRE_MOVE_PACKAGES, "pre-move"), [], "pre-move layout");
});

check("pre-move knows final package names but keeps them inert", () => {
  eq(
    Object.keys(CORE_BRIDGE_PACKAGE_LAYOUTS["post-move"].required).sort(),
    ["packages/atlas", "packages/nf-core", "packages/nf-interpreter", "packages/nf-transform"],
    "known final paths",
  );
  const failures = coreBridgePackageLayoutFailures(
    { ...PRE_MOVE_PACKAGES, "packages/atlas": "@karst/atlas" },
    "pre-move",
  );
  has(failures.join("\n"), "inactive package path packages/atlas", "half-move failure");
  has(
    coreBridgePackageLayoutFailures(
      { ...PRE_MOVE_PACKAGES, "packages/program": "@karst/program" },
      "pre-move",
    ).join("\n"),
    "inactive package path packages/program",
    "former owner before move",
  );
  has(
    coreBridgePackageLayoutFailures(
      { ...PRE_MOVE_PACKAGES, "packages/nf-core": "@karst/nf-core" },
      "pre-move",
    ).join("\n"),
    "inactive package path packages/nf-core",
    "new core owner before move",
  );
  has(
    coreBridgePackageLayoutFailures(
      { ...PRE_MOVE_PACKAGES, "packages/nf-schema": "@karst/nf-schema" },
      "pre-move",
    ).join("\n"),
    "inactive package path packages/nf-schema",
    "retired schema owner before move",
  );
  has(
    coreBridgePackageLayoutFailures(
      { ...PRE_MOVE_PACKAGES, "packages/nf-transform": "@karst/nf-transform" },
      "pre-move",
    ).join("\n"),
    "inactive package path packages/nf-transform",
    "transform owner before move",
  );
  has(
    coreBridgePackageLayoutFailures(
      { ...PRE_MOVE_PACKAGES, "packages/nf-interpreter": "@karst/nf-interpreter" },
      "pre-move",
    ).join("\n"),
    "inactive package path packages/nf-interpreter",
    "interpreter owner before move",
  );
});

check("post-move requires every final owner", () => {
  eq(coreBridgePackageLayoutFailures(POST_MOVE_PACKAGES, "post-move"), [], "post-move layout");
  has(
    coreBridgePackageLayoutFailures(
      { ...POST_MOVE_PACKAGES, "packages/atlas": undefined },
      "post-move",
    ).join("\n"),
    "packages/atlas/package.json",
    "missing final owner",
  );
  has(
    coreBridgePackageLayoutFailures(
      { ...POST_MOVE_PACKAGES, "packages/nf-interpreter": undefined },
      "post-move",
    ).join("\n"),
    "packages/nf-interpreter/package.json",
    "missing interpreter owner",
  );
});

check("post-move refuses the old program package path", () => {
  has(
    coreBridgePackageLayoutFailures(
      { ...POST_MOVE_PACKAGES, "packages/program": "@karst/program" },
      "post-move",
    ).join("\n"),
    "inactive package path packages/program",
    "old program owner",
  );
});

check("post-move rejects an old active IR owner", () => {
  has(
    coreBridgePackageLayoutFailures(
      { ...POST_MOVE_PACKAGES, "packages/ir": "@karst/ir" },
      "post-move",
    ).join("\n"),
    "inactive package path packages/ir",
    "old active owner",
  );
});

check("post-move refuses the retired schema package path", () => {
  has(
    coreBridgePackageLayoutFailures(
      { ...POST_MOVE_PACKAGES, "packages/nf-schema": "@karst/nf-schema" },
      "post-move",
    ).join("\n"),
    "inactive package path packages/nf-schema",
    "retired schema owner",
  );
});

check("post-move refuses the retired NF package path", () => {
  has(
    coreBridgePackageLayoutFailures(
      { ...POST_MOVE_PACKAGES, "packages/nf": "@karst/nf" },
      "post-move",
    ).join("\n"),
    "inactive package path packages/nf",
    "retired NF owner",
  );
});

check("post-move refuses both retired interpreter package paths", () => {
  const failures = coreBridgePackageLayoutFailures(
    {
      ...POST_MOVE_PACKAGES,
      "packages/interp": "@karst/interp",
      "packages/linked-nf": "@karst/linked-nf",
    },
    "post-move",
  ).join("\n");
  has(failures, "inactive package path packages/interp", "retired evaluator owner");
  has(failures, "inactive package path packages/linked-nf", "retired NF record owner");
});

check("an unknown layout mode fails closed", () => {
  has(coreBridgePackageLayoutFailures({}, "future").join("\n"), "unknown", "unknown mode");
});

check("a layout mismatch widens selection to the full lane", () => {
  const d = decide(base({ packageLayoutFailures: ["half-moved package"] }));
  eq(d.mode, "full", "mode");
  has(d.reason, "half-moved package", "layout reason");
});

check("the live tree matches the commissioned pre/post switch", () => {
  const manifests = {};
  for (const packagePath of new Set(
    Object.values(CORE_BRIDGE_PACKAGE_LAYOUTS).flatMap((layout) => [
      ...Object.keys(layout.required),
      ...layout.absent,
    ]),
  )) {
    const manifestPath = join(REPO, packagePath, "package.json");
    try {
      manifests[packagePath] = JSON.parse(readFileSync(manifestPath, "utf8")).name;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  eq(
    coreBridgePackageLayoutFailures(manifests, CORE_BRIDGE_PACKAGE_MODE),
    [],
    `live ${CORE_BRIDGE_PACKAGE_MODE} layout`,
  );
});

console.log("test-select.test: the selecting direction");

check("a source-only change selects, and carries the marker as its base", () => {
  const d = decide(base());
  eq([d.mode, d.since], ["selected", "abc1234"], "mode/since");
});

check("test files under test/ select too, including a brand-new one", () => {
  const d = decide(
    base({
      changed: ["packages/crypto/test/normalize.test.ts", "packages/crypto/test/new.test.ts"],
    }),
  );
  eq(d.mode, "selected", "mode");
});

check("worktree selection uses HEAD even when the last-full marker is stale", () => {
  eq(
    selectionBase({
      head: "head1234",
      marker: { commit: "stale1234", files: 946 },
      markerIsAncestor: true,
      sinceFull: false,
    }),
    {
      marker: { commit: "head1234" },
      markerIsAncestor: true,
      includeCommitted: false,
      scope: "worktree",
    },
    "worktree base",
  );
});

check("explicit last-full selection preserves the stored marker", () => {
  eq(
    selectionBase({
      head: "head1234",
      marker: { commit: "whole1234", files: 998 },
      markerIsAncestor: true,
      sinceFull: true,
    }),
    {
      marker: { commit: "whole1234", files: 998 },
      markerIsAncestor: true,
      includeCommitted: true,
      scope: "last-full",
    },
    "last-full base",
  );
});

check("unreferenced agent-memory prose does not widen a package change", () => {
  const changed = [".claude/memory/a-local-note.md", "packages/crypto/src/normalize.ts"];
  const inertPaths = inertTestProse(changed, () => false);
  eq(inertPaths, [".claude/memory/a-local-note.md"], "inert prose");
  const d = decide(base({ changed, inertPaths }));
  eq(d.mode, "selected", "mode");
  eq(d.changed, ["packages/crypto/src/normalize.ts"], "selected paths");
});

check("prose read by a test input remains live and widens", () => {
  const changed = ["docs/specs/dialect.md"];
  const inertPaths = inertTestProse(changed, () => true);
  eq(inertPaths, [], "live prose");
  eq(decide(base({ changed, inertPaths })).mode, "full", "mode");
});

check("a standalone script reader does not arm Vitest", () => {
  eq(
    readerReachesVitest(["scripts/doc-gate.mjs"], () => []),
    false,
    "standalone script",
  );
});

check("comment-only path mentions are not executable reader edges", () => {
  eq(
    hasExecutableReference(
      "// scripts/doc-gate.mjs\n/* scripts/doc-gate.mjs */\n * doc-gate.mjs\n",
      ["scripts/doc-gate.mjs", "doc-gate.mjs"],
    ),
    false,
    "comments",
  );
  eq(
    hasExecutableReference('const gate = join(REPO, "scripts", "doc-gate.mjs");\n', [
      "scripts/doc-gate.mjs",
      "doc-gate.mjs",
    ]),
    true,
    "code reference",
  );
});

check("file reads are distinguished from same-named labels", () => {
  eq(
    hasExecutableFileReadReference(
      'assertNoProfileMarkup("catalog.md", source);\n',
      "docs/specs/catalog.md",
      "catalog.md",
    ),
    false,
    "fixture label",
  );
  eq(
    hasExecutableFileReadReference(
      'const SPEC = join(REPO, "docs", "specs", "diagnostics.md");\nconst text = readFileSync(SPEC, "utf8");\n',
      "docs/specs/diagnostics.md",
      "diagnostics.md",
    ),
    true,
    "bound file read",
  );
});

check("a script reader reached from a package test still arms Vitest", () => {
  const callers = new Map([
    ["scripts/doc-gate.mjs", ["tools/gate-wrapper.mjs"]],
    ["tools/gate-wrapper.mjs", ["packages/example/test/gate.test.ts"]],
  ]);
  eq(
    readerReachesVitest(["scripts/doc-gate.mjs"], (reader) => callers.get(reader) ?? []),
    true,
    "transitive package reader",
  );
});

check("Vitest prose readers become graph-visible related-file seeds", () => {
  const callers = new Map([["scripts/doc-gate.mjs", ["packages/example/test/gate.test.ts"]]]);
  eq(
    vitestReaderSeeds(["scripts/doc-gate.mjs"], (reader) => callers.get(reader) ?? []),
    ["packages/example/test/gate.test.ts"],
    "reader seeds",
  );
  eq(
    vitestReaderSeeds(["packages/example/vitest.config.ts"], () => []),
    undefined,
    "off-graph reader refuses narrowing",
  );
});

check("mapped prose readers replace prose before the graph decision", () => {
  const changed = ["docs/specs/catalog.md", "docs/specs/diagnostics.md"];
  const prose = projectTestProse(changed, (path) =>
    path.endsWith("diagnostics.md") ? ["packages/example/test/diagnostics.test.ts"] : [],
  );
  eq(
    prose,
    {
      handledPaths: changed,
      inertPaths: ["docs/specs/catalog.md"],
      relatedPaths: ["packages/example/test/diagnostics.test.ts"],
    },
    "prose projection",
  );
  const d = decide(
    base({
      changed,
      inertPaths: prose.inertPaths,
      handledProsePaths: prose.handledPaths,
      relatedPaths: prose.relatedPaths,
    }),
  );
  eq(d.mode, "selected", "mode");
  eq(d.changed, ["packages/example/test/diagnostics.test.ts"], "related inputs");
});

check("NOW.md readers belong only to non-Vitest lanes in the live tree", () => {
  eq(inertTestProse(["docs/NOW.md"]), ["docs/NOW.md"], "live NOW.md census");
});

check("a fixture label that shares a prose basename is not a file-reader edge", () => {
  eq(
    inertTestProse(["docs/specs/catalog.md"]),
    ["docs/specs/catalog.md"],
    "live catalog.md census",
  );
});

console.log("test-select.test: the fail-closed direction");

check("--full always wins, even when a subset would have been legal", () => {
  const d = decide(base({ forceFull: true }));
  eq(d.mode, "full", "mode");
});

check("last-full selection with no marker has no trustworthy base, so the full lane runs", () => {
  const d = decide(base({ marker: null }));
  eq(d.mode, "full", "mode");
  has(d.reason, "no lane marker", "reason");
});

check("a marker that is NOT an ancestor of HEAD runs the full lane", () => {
  // vitest resolves `--changed <ref>` with `git diff <ref>...HEAD`, the MERGE-BASE form. A marker
  // left behind by another branch would silently diff against a common ancestor and under-select.
  const d = decide(base({ markerIsAncestor: false }));
  eq(d.mode, "full", "mode");
  has(d.reason, "not an ancestor", "reason");
});

check("a changed vitest config runs the full lane — it is a .ts, and that is the trap", () => {
  const d = decide(base({ changed: ["packages/crypto/vitest.config.ts"] }));
  eq(d.mode, "full", "mode");
  has(d.reason, "packages/crypto/vitest.config.ts", "reason names the offending path");
});

check("a changed fixture runs the full lane — 26% of test files read files", () => {
  const d = decide(
    base({ changed: ["packages/app-host/test/fixtures/dynamic-collection-booking/App.tsx.txt"] }),
  );
  eq(d.mode, "full", "mode");
});

check("a changed doc runs the full lane — 62 test files reference docs/plan", () => {
  const d = decide(base({ changed: ["docs/HARDENING.md"] }));
  eq(d.mode, "full", "mode");
});

check("a package-root helper is not src/ or test/, so it runs the full lane", () => {
  const d = decide(base({ changed: ["packages/app-host/build.d.mts"] }));
  eq(d.mode, "full", "mode");
});

check("one off-graph path among many source files still widens to the full lane", () => {
  const d = decide(
    base({ changed: ["packages/crypto/src/a.ts", "packages/ir/src/b.ts", "pnpm-lock.yaml"] }),
  );
  eq(d.mode, "full", "mode");
  has(d.reason, "pnpm-lock.yaml", "reason names the offender, not the source files");
});

check("nothing changed since the last green full run reports NONE, never a silent green", () => {
  const d = decide(base({ changed: [] }));
  eq(d.mode, "none", "mode");
});

console.log("test-select.test: which runs may advance the lane marker");

check("an unfiltered full lane advances the marker", () => {
  eq(decide(base({ forceFull: true })).advancesMarker, true, "advancesMarker");
});

check("a FILTERED full lane does not advance the marker, though its mode is still full", () => {
  // `pnpm test:all -- packages/crypto` reports mode `full` and runs one file. Advancing on that
  // would licence every later run to narrow against a base nothing verified.
  const d = decide(base({ forceFull: true, explicitArgs: true }));
  eq([d.mode, d.advancesMarker], ["full", false], "mode/advancesMarker");
});

check("a selected run never advances the marker, however green it is", () => {
  eq(decide(base()).advancesMarker, false, "advancesMarker");
});

check("a NONE run never advances the marker either", () => {
  eq(decide(base({ changed: [] })).advancesMarker, false, "advancesMarker");
});

console.log("test-select.test: the marker records LAST SEEN, not last green");

const COMPLETE_RED =
  "\n Test Files  1 failed | 922 passed | 75 skipped (998)\n      Tests  8 failed | 18680 passed | 597 skipped\n";
const COMPLETE_GREEN =
  "\n Test Files  922 passed | 75 skipped (998)\n      Tests  18680 passed | 597 skipped\n";
const COMPLETE_SUITE_RED =
  "\n Test Files  1 failed | 921 passed | 75 skipped (998)\n      Tests  18680 passed | 597 skipped\n";

check("a summary is parsed for file count AND failing files and tests", () => {
  eq(
    summaryFromOutput(COMPLETE_RED),
    { files: 998, failedFiles: 1, failedTests: 8 },
    "red summary",
  );
});

check("a green summary reports zero failures, not a missing field", () => {
  eq(
    summaryFromOutput(COMPLETE_GREEN),
    { files: 998, failedFiles: 0, failedTests: 0 },
    "green summary",
  );
});

check("a file that failed outside any test still counts as failing", () => {
  // A beforeAll timeout fails the suite and leaves the Tests line with no failures.
  eq(
    summaryFromOutput(COMPLETE_SUITE_RED),
    { files: 998, failedFiles: 1, failedTests: 0 },
    "suite red summary",
  );
});

check("no summary line means the lane did not finish", () => {
  eq(summaryFromOutput("RUN v4.1.9\nsome crash\n"), undefined, "incomplete run");
});

check("a RED but COMPLETE full lane DOES advance the marker", () => {
  // The point of the change. This lane carries filed long-lived reds (#339, #360, #605), so a
  // green-only rule would leave the selector permanently inert and every run would be the full lane.
  eq(
    mayWriteMarker(decide(base({ forceFull: true })), summaryFromOutput(COMPLETE_RED)),
    true,
    "red+complete",
  );
});

check("a lane that never printed a summary does NOT advance the marker", () => {
  eq(mayWriteMarker(decide(base({ forceFull: true })), undefined), false, "incomplete");
});

check("a filtered or selected run still never advances it, complete or not", () => {
  const filtered = decide(base({ forceFull: true, explicitArgs: true }));
  const selected = decide(base());
  eq(
    [
      mayWriteMarker(filtered, summaryFromOutput(COMPLETE_GREEN)),
      mayWriteMarker(selected, summaryFromOutput(COMPLETE_GREEN)),
    ],
    [false, false],
    "filtered/selected",
  );
});

check("the payload records the head the run STARTED from, never the head it ended at", () => {
  // Commits can land during an 11-minute lane — they did on the first real run, and the marker
  // named two commits the lane never tested. A marker ahead of what ran silently skips that work.
  const p = markerPayload(
    "startsha",
    { files: 998, failedFiles: 1, failedTests: 8 },
    "2026-08-05T00:00:00.000Z",
  );
  eq(
    p,
    {
      commit: "startsha",
      files: 998,
      failedFiles: 1,
      failedTests: 8,
      at: "2026-08-05T00:00:00.000Z",
    },
    "payload",
  );
});

console.log("test-select.test: the visibility predicate itself");

check(
  "GRAPH_VISIBLE admits src/test(s) TypeScript, one segment deep, and rejects everything else",
  () => {
    const admits = [
      "packages/crypto/src/normalize.ts",
      "packages/client-runtime/test/deep/nested.test.tsx",
      "packages/solid-kernel/signals/tests/createSignal.test.ts",
      "packages/solid-kernel/solid/src/client/core.ts",
      "packages/crypto/tests/x.test.ts",
    ];
    const rejects = [
      "packages/crypto/vitest.config.ts",
      "packages/crypto/package.json",
      "packages/crypto/fixtures/x.txt",
      "docs/BACKLOG.md",
      "scripts/lint-test-gates.mjs",
      "vitest.shared.ts",
      "packages/crypto/src/notes.md",
      "packages/solid-kernel/vitest.config.ts",
      "packages/solid-kernel/upstream/change-set.patch",
      "packages/solid-kernel/README.md",
      "packages/solid-kernel/signals/src/globals.d.ts",
      "packages/solid-kernel/solid/test/signals.type-tests.ts",
      "packages/solid-kernel/signals/tests/core/reactivity.bench.ts",
    ];
    eq(
      admits.filter((p) => !GRAPH_VISIBLE.test(p)),
      [],
      "admitted paths",
    );
    eq(
      rejects.filter((p) => GRAPH_VISIBLE.test(p)),
      [],
      "rejected paths",
    );
  },
);

// The predicate above is a string test; this pins the CONSEQUENCE of a rejection, which is the
// property that actually protects the lane. Every off-graph class must reach the full lane through
// `decide()`, not merely fail a regex — a later widening that re-admits one of these would keep the
// case above green only by also changing it, and would keep this one green not at all.
check("every off-graph class widens decide() to the full lane", () => {
  for (const path of [
    "packages/catalog/test/jsdom.d.ts",
    "packages/solid-kernel/solid/test/signals.type-tests.ts",
    "packages/solid-kernel/signals/tests/core/reactivity.bench.ts",
  ]) {
    const d = decide(base({ changed: [path] }));
    eq(d.mode, "full", `mode for ${path}`);
    has(d.reason, path, `reason names ${path}`);
  }
});

console.log("test-select.test: the full lane");

check(
  "ci.yml DELEGATES the full lane to `pnpm test:all`, so CI and the local lane cannot drift",
  () => {
    // `lint-test-gates` proves a job's PACKAGE FILTER covers a gate and cannot see a step narrowing it
    // further (#490). A `--project` filter in ci.yml is invisible to it for the same reason, so the
    // wiring is asserted here: ci.yml invokes `pnpm test:all`, and the lane definition exists only in
    // `fullLaneVitestArgs`.
    const workflow = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8").replaceAll(
      "'",
      "",
    );
    if (!/^\s*-\s*run:\s*pnpm test:all\s*$/m.test(workflow)) {
      // Deliberately does NOT echo the haystack.
      throw new Error("ci.yml has no `- run: pnpm test:all` step — the full lane is not delegated");
    }
    if (/--project=/.test(workflow)) {
      throw new Error(
        "ci.yml spells out a --project filter. The lane definition belongs to fullLaneVitestArgs in " +
          "test-select.mjs; a second copy in YAML is exactly the drift this check exists to prevent.",
      );
    }
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
    eq(
      pkg.scripts["test:all"],
      "node scripts/test-select.mjs --full",
      "test:all still owns the lane",
    );
  },
);

check("the unfiltered full lane is one unpartitioned run that writes the collection report", () => {
  // `pnpm test:all -- --reporter=json` is NOT how this is wired: extra args replace the lane with a
  // plain `vitest run`. The reporters live on the lane itself.
  const args = fullLaneVitestArgs();
  if (args.some((arg) => arg.startsWith("--project"))) {
    throw new Error(`the full lane must not filter projects: ${args.join(" ")}`);
  }
  if (!args.includes("--reporter=json"))
    throw new Error(`missing --reporter=json: ${args.join(" ")}`);
  const output = args.find((arg) => arg.startsWith("--outputFile.json="));
  if (!output || !output.endsWith(".vitest-reports/test-all.json")) {
    throw new Error(`json path is wrong: ${args.join(" ")}`);
  }
});

console.log("test-select.test: #837 lane planner");

const SLOW_MEMBER = "packages/project-service/test/project-authoring-host.test.ts";
const DEFAULT_MEMBER = "packages/crypto/src/index.ts";
const BROWSER_MEMBER = "packages/browser-runtime/harness/test/edit-journey.test.ts";
const liveSource = readFileSync(join(REPO, "vitest.shared.ts"), "utf8");
const liveSlow = readSlowTests(liveSource);
const liveLanes = { slow: liveSlow, browser: readBrowserTests(liveSource) };

check("readBrowserTests parses the live BROWSER_TESTS list, disjoint from SLOW_TESTS", () => {
  if (!liveLanes.browser.includes(BROWSER_MEMBER)) {
    throw new Error(`live BROWSER_TESTS does not include ${BROWSER_MEMBER}`);
  }
  const both = liveLanes.browser.filter((path) => liveSlow.includes(path));
  eq(both, [], "members of both lists");
});

check("readSlowTests parses the live SLOW_TESTS list, including a known slow member", () => {
  if (!liveSlow.includes(SLOW_MEMBER)) {
    throw new Error(`live SLOW_TESTS does not include ${SLOW_MEMBER}`);
  }
  if (liveSlow.length < 2)
    throw new Error(`SLOW_TESTS is too small to be real: ${liveSlow.length}`);
});

check("readSlowTests refuses a missing or empty array", () => {
  let missing = null;
  try {
    readSlowTests("export const OTHER = 1;");
  } catch (err) {
    missing = err.message;
  }
  if (!missing || !/not found/.test(missing)) throw new Error(`missing block: ${missing}`);
  let empty = null;
  try {
    readSlowTests("export const SLOW_TESTS = [\n];");
  } catch (err) {
    empty = err.message;
  }
  if (!empty || !/empty/.test(empty)) throw new Error(`empty block: ${empty}`);
});

check("a SLOW_TESTS member is slow-only — the planted-red control", () => {
  const plan = planLanes([SLOW_MEMBER], liveLanes);
  eq(plan.slow, [SLOW_MEMBER], "slow");
  eq(plan.default, [], "default");
  eq(plan.cover, ["pnpm test:slow"], "cover");
});

check("a BROWSER_TESTS member is browser-only", () => {
  const plan = planLanes([BROWSER_MEMBER], liveLanes);
  eq(plan.browser, [BROWSER_MEMBER], "browser");
  eq(plan.slow, [], "slow");
  eq(plan.default, [], "default");
  eq(plan.cover, ["pnpm test:browser"], "cover");
});

check("an ordinary source path is default-only", () => {
  const plan = planLanes([DEFAULT_MEMBER], liveLanes);
  eq(plan.default, [DEFAULT_MEMBER], "default");
  eq(plan.slow, [], "slow");
  eq(plan.cover, ["pnpm test:all"], "cover");
});

check("a mixed set requires every lane command", () => {
  const plan = planLanes([DEFAULT_MEMBER, SLOW_MEMBER, BROWSER_MEMBER], liveLanes);
  eq(plan.cover, ["pnpm test:all", "pnpm test:slow", "pnpm test:browser"], "cover");
});

check("a solid-kernel test is solid-kernel-only; its source also reaches default consumers", () => {
  const test = "packages/solid-kernel/signals/tests/createSignal.test.ts";
  const source = "packages/solid-kernel/solid/src/client/core.ts";
  const testOnly = planLanes([test], liveLanes);
  eq(testOnly.solidKernel, [test], "solidKernel");
  eq(testOnly.default, [], "default");
  eq(testOnly.cover, ["pnpm test:solid-kernel"], "cover");
  const withSource = planLanes([source], liveLanes);
  eq(withSource.solidKernel, [source], "solidKernel");
  eq(withSource.cover, ["pnpm test:all", "pnpm test:solid-kernel"], "cover");
});

check("test-inert prose arms no Vitest lane", () => {
  const plan = planLanes(["docs/NOW.md"], liveLanes, ["docs/NOW.md"]);
  eq(plan.default, [], "default");
  eq(plan.slow, [], "slow");
  eq(plan.inert, ["docs/NOW.md"], "inert");
  eq(plan.cover, [], "cover");
});

check("FULL banner names the default project and the slow lane", () => {
  const label = formatDecisionMode("full");
  if (!/default project/.test(label)) throw new Error(`missing default-project scope: ${label}`);
  if (!/test:slow/.test(label)) throw new Error(`missing slow lane: ${label}`);
  if (!/test:browser/.test(label)) throw new Error(`missing browser lane: ${label}`);
  if (!/test:solid-kernel/.test(label)) throw new Error(`missing solid-kernel lane: ${label}`);
  eq(formatDecisionMode("selected"), "SELECTED", "selected stays uppercase");
});

check("planMain refuses an empty file list and an unknown flag", () => {
  const empty = planMain([]);
  eq(empty, 1, "empty");
  const unknown = planMain(["--wat", SLOW_MEMBER]);
  eq(unknown, 1, "unknown flag");
});

check("CLI plan reports a planted slow file and does not say test:all covers it", () => {
  const output = execFileSync(
    process.execPath,
    [join(REPO, "scripts/test-select.mjs"), "plan", "--files", SLOW_MEMBER],
    {
      cwd: REPO,
      encoding: "utf8",
    },
  );
  if (!output.includes(SLOW_MEMBER)) throw new Error(`slow file not named:\n${output}`);
  if (!/slow\s+1/.test(output)) throw new Error(`slow count missing:\n${output}`);
  if (!output.includes("pnpm test:slow")) throw new Error(`cover missing test:slow:\n${output}`);
  if (output.trim().endsWith("To cover this set: pnpm test:all")) {
    throw new Error(`claimed test:all alone covers a slow file:\n${output}`);
  }
});

check("CLI plan does not tell agents to run Vitest for live inert prose", () => {
  const output = execFileSync(
    process.execPath,
    [join(REPO, "scripts/test-select.mjs"), "plan", "--files", "docs/NOW.md"],
    { cwd: REPO, encoding: "utf8" },
  );
  if (!/inert\s+1/.test(output)) throw new Error(`inert count missing:\n${output}`);
  if (!output.includes("To cover this set: nothing — empty set")) {
    throw new Error(`inert cover is not empty:\n${output}`);
  }
});

check("dispatchJobNotices names each dispatch-only job whose paths changed, once", () => {
  eq(
    dispatchJobNotices(["packages/crypto/src/normalize.ts", "docs/NOW.md"]),
    [],
    "unrelated paths",
  );
  const kernel = dispatchJobNotices([
    "packages/solid-kernel/solid/src/client/core.ts",
    "tools/solid-ecosystem-diff/gate.mjs",
  ]);
  eq(kernel.length, 1, "one solid-kernel notice");
  has(kernel[0], "2 @karst/solid-kernel or ecosystem-diff path(s)", "kernel count");
  has(kernel[0], "node scripts/ci-local.mjs solid-kernel", "kernel command");
  const oracle = dispatchJobNotices([
    "packages/style-engine/src/oracle.ts",
    "tools/tailwind-vite-oracle/gate.mjs",
    "packages/nf-transform/src/print-project.ts",
    "packages/nf-transform/src/printer-notes.ts",
  ]);
  eq(oracle.length, 1, "one oracle notice");
  has(oracle[0], "3 Tailwind scan", "oracle count excludes a non-printer nf-transform file");
  has(oracle[0], "node scripts/ci-local.mjs css-vite-oracle", "oracle command");
  eq(
    dispatchJobNotices([
      ".\\packages\\solid-kernel\\README.md",
      "packages/style-engine/package.json",
    ]).length,
    2,
    "both jobs, Windows-style path normalized",
  );
});

console.log(failures === 0 ? `\nall checks passed` : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
