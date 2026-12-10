#!/usr/bin/env node
// Self-test for lint-doc-mass.mjs (auto-discovered by run-script-tests.mjs).
//
// A budget checker fails in two directions and only one of them is visible in CI. It can be too
// tight — which announces itself immediately, in red. Or it can be VACUOUS: measuring nothing,
// deriving a budget from a broken denominator, or carrying a cap so loose that the corpus it was
// written to stop would sail straight past it. That second failure prints the same green tick as
// a healthy tree, forever. So the cases below are weighted toward proving the gate can still SEE
// each of its six failures, that its two derivations actually derive, and that every literal
// budget still sits above today's measured value with headroom rather than under it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isPublicMirror } from "./public-mirror.mjs";

import {
  BUDGETS,
  collect,
  countLines,
  declaredNowBudget,
  derivedDocsCeiling,
  enforcedNowCap,
  evaluate,
  longestLine,
  overLongLines,
  report,
} from "./lint-doc-mass.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");

/** A measurement that is comfortably inside every budget. Each case perturbs exactly one field. */
const GREEN = Object.freeze({
  now: { lines: 40, declared: 50 },
  planFiles: [{ path: "docs/plan/a.md", lines: 100 }],
  specFiles: [{ path: "docs/specs/a.md", lines: 100 }],
  worklog: { lines: 500 },
  longest: [{ path: "docs/plan/a.md", chars: 100, line: 3 }],
  docsFiles: 12,
  docsLines: 5_000,
  sourceFiles: 400,
  sourceLines: 300_000,
  archiveFiles: 2,
  measurementBytes: [{ path: "docs/receipts/a/README.md", bytes: 10_000 }],
  agentsFiles: [{ path: "AGENTS.md", bytes: 8_000 }],
  guidanceTopics: [{ path: "packages/authoring-surface/guidance/solid.md", bytes: 29_000 }],
});

/** GREEN with one field replaced. */
const withOnly = (patch) => ({ ...GREEN, ...patch });
const check = (patch) => evaluate(withOnly(patch), BUDGETS);
const only = (patch) => {
  const failures = check(patch);
  assert.equal(failures.length, 1, `expected exactly one failure, got:\n${failures.join("\n")}`);
  return failures[0];
};

// ---------------------------------------------------------------------------------------------
// 1 · Line counting matches `wc -l` on a newline-terminated file, and does not lose the last line
//     of a file that lacks one. Every line-based budget is denominated in this function.
assert.equal(countLines(""), 0);
assert.equal(countLines("a\n"), 1);
assert.equal(countLines("a"), 1, "a file with no trailing newline still has a last line");
assert.equal(countLines("a\nb\nc\n"), 3);
assert.equal(countLines("a\nb\nc"), 3);
assert.equal(countLines("\n\n"), 2, "blank lines are lines");

// 2 · The long-line detector reports the WIDEST line and its 1-based number — not the first over
//     a threshold, because the failure message names a line the reader has to go find.
assert.deepEqual(longestLine("ab\nabcd\nabc"), { chars: 4, line: 2 });
assert.deepEqual(longestLine(""), { chars: 0, line: 0 });
assert.deepEqual(longestLine("x".repeat(9) + "\r\ny"), { chars: 9, line: 1 }, "CR is not width");
//     Every line over the cap is reported, not only the widest: a second over-budget line in the
//     same file must not stay hidden until the first is fixed.
assert.deepEqual(overLongLines("abcd\nab\nabc\r\nabcde", 2), [
  { chars: 4, line: 1 },
  { chars: 3, line: 3 },
  { chars: 5, line: 4 },
]);
assert.deepEqual(overLongLines("ab\n", 2), []);

// ---------------------------------------------------------------------------------------------
// DERIVATION 1 · NOW.md's cap is read out of NOW.md's own prose. This is the entire point of the
// checker: the sentence "Keep this file under ~50 lines" was decoration until it was parsed.
assert.equal(declaredNowBudget("**Keep this file under ~50 lines.** If a section needs more…"), 50);
assert.equal(declaredNowBudget("keep it under 40 lines"), 40, "the tilde is optional");
assert.equal(declaredNowBudget("# NOW\n\nno budget here\n"), null);
assert.equal(declaredNowBudget("under 0 lines"), null, "a zero budget is not a budget");

// It parses the REAL file, not just the shape of one. If NOW.md is reworded so the sentence stops
// matching, this assertion is the thing that says so — the checker would otherwise fall silently
// back to the hard cap.
if (!isPublicMirror(REPO)) {
  const nowText = readFileSync(join(REPO, "docs/NOW.md"), "utf8");
  assert.equal(
    declaredNowBudget(nowText),
    70,
    "docs/NOW.md no longer declares its own line budget in a form this checker can read",
  );
}

// The declared number is clamped by the hard cap in one direction and given its stated slack in
// the other, and a MISSING declaration must not buy a bigger budget than a present one.
assert.equal(enforcedNowCap(50), 60, "50 declared + 20% slack");
assert.equal(enforcedNowCap(null), BUDGETS.NOW_HARD_MAX_LINES);
assert.equal(enforcedNowCap(500), BUDGETS.NOW_HARD_MAX_LINES, "prose cannot vote itself a charter");
assert.ok(
  enforcedNowCap(null) >= enforcedNowCap(50),
  "deleting the sentence must not be a way to loosen the cap below what keeping it gives",
);

// DERIVATION 2 · The docs ceiling is a ratio against shipped source, so it moves with the product.
assert.equal(derivedDocsCeiling(100_000), 70_000);
assert.equal(derivedDocsCeiling(0), 0);
assert.ok(
  derivedDocsCeiling(400_000) > derivedDocsCeiling(300_000),
  "a bigger product earns a bigger corpus — that is why the ceiling is derived, not written down",
);

// ---------------------------------------------------------------------------------------------
// 3 · The green measurement produces NO failures. Without this, every case below could be passing
//     because `evaluate` returns a failure for everything.
assert.deepEqual(evaluate(GREEN, BUDGETS, new Map()), []);

// 4 · Each of the six budgets fails when it is exceeded, and the message names the file, the
//     measured value, the budget, and one action.
/** @type {[string, object, RegExp, RegExp][]} */
const cases = [
  ["NOW.md missing", { now: null }, /NOW\.md: missing/, /Fix: restore a short NOW\.md/],
  [
    "NOW.md over its declared cap",
    { now: { lines: 61, declared: 50 } },
    /NOW\.md: 61 lines, budget 60 \(its own "under ~50 lines" \+ 20% slack\)/,
    /Fix: move the section that grew into a plan doc/,
  ],
  [
    "NOW.md over the hard cap with no declaration",
    { now: { lines: 71, declared: null } },
    /budget 70 \(hard cap; the file no longer declares its own budget/,
    /Fix: move the section/,
  ],
  [
    "a plan doc became a book",
    { planFiles: [{ path: "docs/plan/big.md", lines: 8_001 }] },
    /docs\/plan\/big\.md: 8,001 lines, budget 8,000/,
    /Fix: delete the landed sections/,
  ],
  [
    "a spec became a change log",
    { specFiles: [{ path: "docs/specs/big.md", lines: BUDGETS.SPEC_FILE_MAX_LINES + 1 }] },
    /docs\/specs\/big\.md: [\d,]+ lines, budget [\d,]+\./,
    /Fix: rewrite the grown sections/,
  ],
  [
    "a state cell became an essay",
    { longest: [{ path: "docs/plan/v1-charter.md", chars: 16_114, line: 42 }] },
    /v1-charter\.md line 42: 16,114 characters, budget 3,000\./,
    /Fix: cut the line to a claim plus a link/,
  ],
  [
    "the worklog regrew",
    { worklog: { lines: 41_600 } },
    /worklog\.md: 41,600 lines, budget 12,000/,
    /Fix: delete the entries older than the current milestone/,
  ],
  [
    "total docs mass over the derived ceiling",
    { docsLines: 456_600, sourceLines: 315_936 },
    /docs\/: 456,600 markdown lines in 12 files, budget 221,155/,
    /Fix: delete a doc whose work has landed/,
  ],
  [
    "a raw run dump landed in docs/receipts/",
    { measurementBytes: [{ path: "docs/receipts/x/receipt.json", bytes: 4_899_877 }] },
    /docs\/receipts\/x\/receipt\.json: 4,899,877 bytes, budget 262,144\./,
    /Fix: keep the raw output in \.karst\/performance-work\//,
  ],
  [
    "an AGENTS.md regrew",
    { agentsFiles: [{ path: "AGENTS.md", bytes: 12_364 }] },
    /AGENTS\.md: 12,364 bytes, budget 12,000\./,
    /Fix: replace restated material with a pointer/,
  ],
];
for (const [name, patch, valueMatch, actionMatch] of cases) {
  const failure = only(patch);
  assert.match(failure, valueMatch, `${name}: measured value vs budget`);
  assert.match(failure, actionMatch, `${name}: the one action that fixes it`);
}

// 5 · Each budget also PASSES at its own boundary — a check that fires one line early is a check
//     that gets waived, and a waived check protects nothing.
assert.deepEqual(check({ now: { lines: 60, declared: 50 } }), []);
assert.deepEqual(check({ planFiles: [{ path: "docs/plan/b.md", lines: 8_000 }] }), []);
assert.deepEqual(
  check({ specFiles: [{ path: "docs/specs/b.md", lines: BUDGETS.SPEC_FILE_MAX_LINES }] }),
  [],
);
assert.deepEqual(check({ longest: [{ path: "docs/x.md", chars: 3_000, line: 1 }] }), []);
assert.deepEqual(check({ worklog: { lines: 12_000 } }), []);
assert.deepEqual(check({ docsLines: 210_000, sourceLines: 300_000 }), []);
assert.deepEqual(
  check({ measurementBytes: [{ path: "docs/receipts/y.json", bytes: 262_144 }] }),
  [],
);
assert.match(
  check({
    guidanceTopics: [{ path: "packages/authoring-surface/guidance/application.md", bytes: 87_000 }],
  }).join("\n"),
  /application\.md: 87,000 bytes, budget 30,720/,
);
assert.deepEqual(
  check({
    guidanceTopics: [{ path: "packages/authoring-surface/guidance/solid.md", bytes: 30_720 }],
  }),
  [],
);
assert.deepEqual(check({ agentsFiles: [{ path: "docs/AGENTS.md", bytes: 12_000 }] }), []);
assert.deepEqual(check({ worklog: null }), [], "an absent worklog is not a failure");
assert.deepEqual(check({ measurementBytes: [] }), [], "no measurement files is not a failure");

// 6 · The worklog is exempt from the per-plan-doc cap (it has its own, looser budget) and is not
//     silently counted twice. A 9,000-line worklog is inside WORKLOG_MAX but over PLAN_FILE_MAX.
assert.deepEqual(
  check({ worklog: { lines: 9_000 }, planFiles: [] }),
  [],
  "the append-only worklog must not be judged by the plan-doc cap",
);

// 7 · Non-vacuity. Both of these print the same green tick as a healthy tree if they are not
//     checked, which is exactly how a checker rots into decoration.
assert.match(
  only({ docsFiles: 0 }),
  /the markdown census found 0 files.*not evidence/s,
  "an empty population must go red, not green",
);
const brokenDenominator = check({ sourceLines: 1_000, docsLines: 50 });
assert.equal(brokenDenominator.length, 1);
assert.match(
  brokenDenominator[0],
  /source census: 1,000 lines in 400 files, below the 50,000-line plausibility floor/,
);
assert.match(
  brokenDenominator[0],
  /a broken denominator would invent a\s+budget rather than fail/,
  "the derived ceiling must refuse a denominator it cannot trust",
);

// ---------------------------------------------------------------------------------------------
// 8 · `collect` classifies paths correctly. `evaluate` is pure and therefore cannot catch a
//     classification bug: a NOW.md counted as an ordinary plan doc, or an archived file counted as
//     a live one, would leave every budget green while measuring the wrong thing. Built in a
//     throwaway git repo under the OS temp dir — this lane runs beside vitest and must not write
//     into the working tree.
const fixture = mkdtempSync(join(tmpdir(), "lint-doc-mass-"));
try {
  const put = (rel, text) => {
    mkdirSync(dirname(join(fixture, rel)), { recursive: true });
    writeFileSync(join(fixture, rel), text);
  };
  put("docs/NOW.md", "# NOW\n\nKeep this file under ~9 lines.\n");
  put("docs/plan/worklog.md", "a\nb\nc\nd\n");
  put("docs/plan/live-plan.md", "x".repeat(120) + "\nshort\n" + "w".repeat(110) + "\n");
  put("docs/plan/archive/old-a.md", "gone\n");
  put("docs/plan/archive/v0/old-b.md", "gone\n");
  put("docs/design/1-thing.md", "one\ntwo\n");
  put("docs/specs/data.md", "rule\n");
  put("docs/specs/nested/x.md", "not a spec\n");
  put("docs/not-markdown.txt", "ignored\n");
  put("packages/crypto/src/index.ts", "const a = 1;\nexport { a };\n");
  put("packages/x/src/deep/nested.tsx", "export const b = <div />;\n");
  put("packages/crypto/test/index.test.ts", "// tests are not shipped source\n");
  put("README.md", "not under docs/\n");
  put("docs/receipts/r/summary.json", "x".repeat(40));
  put("docs/receipts/r/raw-a.json", "x".repeat(30));
  put("docs/receipts/r/raw-b.json", "x".repeat(20));
  put("docs/receipts/r/small.json", "x".repeat(5));
  put("AGENTS.md", "x".repeat(12));
  put("packages/x/AGENTS.md", "x".repeat(7));
  put("packages/x/NOT-AGENTS.md", "x".repeat(50));
  execFileSync("git", ["init", "-q"], { cwd: fixture });
  execFileSync("git", ["add", "-A"], { cwd: fixture });

  const m = collect(fixture);
  assert.deepEqual(m.now, { lines: 3, declared: 9 }, "NOW.md is read for its own declaration");
  assert.deepEqual(m.worklog, { lines: 4 }, "the worklog is measured separately");
  assert.deepEqual(
    m.planFiles.map((f) => f.path),
    ["docs/plan/live-plan.md"],
    "planFiles is TOP-LEVEL docs/plan only: not NOW.md, not the worklog, not the archive",
  );
  assert.deepEqual(
    m.specFiles.map((f) => f.path),
    ["docs/specs/data.md"],
    "specFiles is top-level docs/specs only",
  );
  assert.equal(m.archiveFiles, 2, "the archive is counted recursively");
  assert.equal(m.docsFiles, 8, "docs/*.md only — .txt and root README.md are not doc mass");
  assert.equal(m.docsLines, 3 + 4 + 3 + 1 + 1 + 2 + 1 + 1);
  assert.equal(m.sourceFiles, 2, "shipped src/ only — packages/*/test/ is not the denominator");
  assert.equal(m.sourceLines, 3);
  assert.equal(m.longest[0].path, "docs/plan/live-plan.md");
  assert.deepEqual({ chars: m.longest[0].chars, line: m.longest[0].line }, { chars: 120, line: 1 });
  assert.deepEqual(
    collect(fixture, { ...BUDGETS, MAX_LINE_CHARS: 100 })
      .longest.filter((entry) => entry.path === "docs/plan/live-plan.md")
      .map((entry) => entry.line),
    [1, 3],
    "both over-budget lines of one file are collected",
  );
  assert.deepEqual(
    m.measurementBytes,
    [{ path: "docs/receipts/r/summary.json", bytes: 40 }],
    "under the cap only the largest measurement file is kept, for the green report",
  );
  assert.deepEqual(
    collect(fixture, { ...BUDGETS, MEASUREMENT_FILE_MAX_BYTES: 10 }).measurementBytes.map(
      (entry) => entry.path,
    ),
    ["docs/receipts/r/summary.json", "docs/receipts/r/raw-a.json", "docs/receipts/r/raw-b.json"],
    "every measurement file over the cap is collected, largest first",
  );
  assert.deepEqual(
    m.agentsFiles,
    [
      { path: "AGENTS.md", bytes: 12 },
      { path: "packages/x/AGENTS.md", bytes: 7 },
    ],
    "every tracked AGENTS.md is measured in bytes, root and scoped, and nothing else",
  );

  // The fixture's own numbers flow through the real budgets: 6 docs lines against 3 source lines
  // is a ratio of 4.3, far over 0.70 — but the plausibility floor fires FIRST, because a ceiling
  // derived from three lines of source is not a ceiling.
  assert.match(evaluate(m)[0], /source census: 3 lines in 2 files, below the 50,000-line/);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------
// 9 · A green report names every budget and measured value. The standalone CI step owns the
//      live-tree sweep; repeating it here would scan the same tree twice in one job.
const output = report(GREEN);
assert.match(output, /^lint-doc-mass: ok — [\d,]+ markdown files under docs\/ within budget/);
for (const label of [
  "NOW.md",
  "largest plan doc",
  "largest spec",
  "worklog",
  "longest doc line",
  "docs total",
  "archive",
  "largest measurement",
  "largest AGENTS.md",
]) {
  assert.ok(output.includes(label), `the green banner must report ${label}`);
}

// 10 · The synthetic green control has strict headroom at every literal boundary. The live gate
//      separately proves today's tree remains inside those boundaries.
const live = GREEN;
const headroom = [
  ["NOW.md lines", live.now.lines, enforcedNowCap(live.now.declared)],
  ["largest plan doc", live.planFiles[0].lines, BUDGETS.PLAN_FILE_MAX_LINES],
  ["largest spec", live.specFiles[0].lines, BUDGETS.SPEC_FILE_MAX_LINES],
  ["worklog lines", live.worklog?.lines ?? 0, BUDGETS.WORKLOG_MAX_LINES],
  ["docs total lines", live.docsLines, derivedDocsCeiling(live.sourceLines)],
  ["largest measurement bytes", live.measurementBytes[0].bytes, BUDGETS.MEASUREMENT_FILE_MAX_BYTES],
  ["largest AGENTS.md bytes", live.agentsFiles[0].bytes, BUDGETS.AGENTS_FILE_MAX_BYTES],
];
for (const [label, actual, budget] of headroom) {
  assert.ok(actual < budget, `${label}: ${actual} must be strictly under its budget ${budget}`);
}
assert.ok(
  live.sourceLines >= BUDGETS.MIN_PLAUSIBLE_SOURCE_LINES * 2,
  "the source denominator must sit well clear of its plausibility floor",
);
assert.match(report(live), /lint-doc-mass: ok/);

console.log(
  `lint-doc-mass tests: 6 budgets each failing and passing at their boundary, both derivations ` +
    `(NOW.md's own prose -> ${enforcedNowCap(live.now.declared)} lines; ` +
    `${BUDGETS.DOCS_TO_SOURCE_RATIO} x ${live.sourceLines} source lines -> ` +
    `${derivedDocsCeiling(live.sourceLines)}), non-vacuity in both directions, ` +
    "and path classification over a fixture repo all passed; CI owns the live-tree sweep.",
);
