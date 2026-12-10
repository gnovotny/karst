#!/usr/bin/env node
// Self-test for lint-doc-citations.mjs (auto-discovered by run-script-tests.mjs).
import assert from "node:assert/strict";

import {
  backtickedRepoPath,
  checkDocLinks,
  checkPublicLinks,
  checkPrivateCitations,
  checkSpec,
  checkText,
  headingAnchors,
  isLinkCheckedDoc,
  lint,
  slug,
} from "./lint-doc-citations.mjs";

// GitHub slugs: punctuation dropped, hyphens and underscores kept, spaces to `-`.
assert.equal(slug("State-preserving client update"), "state-preserving-client-update");
assert.equal(slug("Drizzle/PGlite and `refresh`"), "drizzlepglite-and-refresh");
assert.equal(slug("[Trust class](x.md) rules"), "trust-class-rules");
assert.equal(slug("snake_case name"), "snake_case-name");

// Repeated headings get numbered anchors; headings inside fences are not headings.
const anchors = headingAnchors("## Rules\n### Limits\n```\n## Fenced\n```\n## Rules\n");
assert.deepEqual([...anchors].sort(), ["limits", "rules", "rules-1"]);

const specs = new Map([["data.md", new Set(["refresh", "blobs"])]]);
const failures = (text) => checkText("src/a.ts", text, specs);

// A live spec heading resolves, with or without the `docs/` prefix.
assert.deepEqual(failures("// docs/specs/data.md#refresh\n// see ../specs/data.md"), []);

// A renamed heading, a missing spec and every retired form are each reported with their line.
assert.deepEqual(failures("ok\n// docs/specs/data.md#live-refresh"), [
  "src/a.ts:2: no heading #live-refresh in docs/specs/data.md",
]);
assert.deepEqual(failures("// docs/specs/profile.md"), [
  "src/a.ts:1: no spec docs/specs/profile.md",
]);
for (const retired of [
  "(Architecture 130 §9)",
  "arch 59 §3.4",
  "arch 59 ruling 11",
  "ADR-311 D2",
  "docs/architecture/x.md",
  "docs/decisions/0311.md",
  "SPECMAP row",
  "see DESIGN.md",
]) {
  assert.equal(failures(`// ${retired}`).length, 1, retired);
}

// Ordinary prose that merely resembles a retired form passes.
assert.deepEqual(failures("// x86 arch 64 build; architecture of the 2 host layers"), []);

// A spec states the current code: change-log markers are reported, runtime "no longer" is not.
for (const marker of [
  "As of this change",
  "ruled 2026-10-29",
  "`[HUMAN]` ruled",
  "formerly KST_AUTHORING_COORDINATION_FAILED",
  "as of this release",
  "Rejected: keeping Stage 1's basis",
  "see [plan](../plan/v1-x.md)",
  "receipt in [m](../receipts/x.md)",
]) {
  assert.equal(checkSpec("docs/specs/a.md", marker).length, 1, marker);
}
assert.deepEqual(
  checkSpec(
    "docs/specs/a.md",
    "A question that no longer applies refuses KST_CLASSIFIER_QUESTION_STALE.",
  ),
  [],
);

// Orientation docs are link-checked; records and nested plan archives are not.
for (const path of [
  "README.md",
  "AGENTS.md",
  "packages/authoring-surface/AGENTS.md",
  "docs/NOW.md",
  "docs/guides/testing.md",
  "docs/specs/data.md",
  "docs/plan/a.md",
]) {
  assert.ok(isLinkCheckedDoc(path), path);
}
for (const path of [
  "docs/plan/archive/a.md",
  "docs/receipts/a.md",
  "docs/research/a.md",
  "docs/KNOWN-SLOW.md",
  "packages/authoring-surface/README.md",
]) {
  assert.ok(!isLinkCheckedDoc(path), path);
}

// A backticked token is a repo path only when it looks like one under a top-level entry.
const topLevel = new Set(["docs", "packages", "scripts", ".github", "README.md"]);
assert.equal(
  backtickedRepoPath("packages/authoring-surface/src/a.ts:~151", topLevel),
  "packages/authoring-surface/src/a.ts",
);
assert.equal(backtickedRepoPath("./docs/plan/", topLevel), "docs/plan");
for (const ignored of [
  "packages/*/test",
  "docs/receipts/**/*.gz",
  "packages/<pkg>/src",
  "packages/helm/test/{a,b}.test.ts",
  "https://example.com/docs/x",
  "node scripts/ci-local.mjs test",
  "specs/data.md",
  "@karst/authoring-surface",
  "a7385c796:packages/daemon/src/session.ts",
  "<solid-repo>/packages/solid",
  "README.md",
]) {
  assert.equal(backtickedRepoPath(ignored, topLevel), null, ignored);
}

// Links resolve from the doc's own directory; backticked paths from the repo root.
const files = new Map([
  ["docs/specs/data.md", new Set(["refresh"])],
  ["docs/NOW.md", new Set()],
  ["packages/authoring-surface/src/a.ts", null],
]);
const repo = {
  exists: (path) =>
    files.has(path) || path === "docs/specs" || path === "packages/authoring-surface",
  anchors: (path) => files.get(path),
};
const docLinks = (text, path = "docs/plan/p.md") => checkDocLinks(path, text, topLevel, repo);
assert.deepEqual(
  docLinks(
    "[d](../specs/data.md#refresh) [n](../NOW.md) [s](../specs/) [web](https://x.y/z.md) [h](#top)\n" +
      "`packages/authoring-surface/src/a.ts:12` and `docs/specs/data.md`\n" +
      "[root](/packages/authoring-surface)\n" +
      "[ref]: ../NOW.md",
  ),
  [],
);
assert.deepEqual(docLinks("see [old](archive/BACKLOG-ARCHIVE.md)", "docs/BACKLOG.md"), [
  "docs/BACKLOG.md:1: no path docs/archive/BACKLOG-ARCHIVE.md (link archive/BACKLOG-ARCHIVE.md)",
]);
assert.deepEqual(docLinks("ok\nin `docs/ENHANCEMENTS.md` today"), [
  "docs/plan/p.md:2: no path docs/ENHANCEMENTS.md",
]);
assert.deepEqual(docLinks("[d](../specs/data.md#live-refresh)"), [
  "docs/plan/p.md:1: no heading #live-refresh in docs/specs/data.md",
]);
assert.deepEqual(docLinks("[up](../../../outside.md)"), [
  "docs/plan/p.md:1: no path ../outside.md (link ../../../outside.md)",
]);
// Fenced code and link syntax inside a code span are not references.
assert.deepEqual(docLinks("```\n[x](gone.md) `docs/gone.md`\n```\n`[x](gone.md)`"), []);

// A published orientation doc names no private path outside its private blocks.
assert.deepEqual(
  checkPublicLinks(
    "docs/specs/a.md",
    "[h](../HARDENING.md) `docs/plan/x.md`\n<!-- private -->\n[b](../BUGS.md)\n<!-- /private -->\n" +
      "[g](../CONTEXT.md) `docs/guides/testing.md`",
    topLevel,
  ),
  [
    "docs/specs/a.md:1: names private docs/plan/x.md in a published doc",
    "docs/specs/a.md:1: names private docs/HARDENING.md in a published doc",
  ],
);
assert.deepEqual(checkPublicLinks("docs/NOW.md", "[h](HARDENING.md)", topLevel), []);
assert.throws(() => checkPublicLinks("README.md", "<!-- private -->\nx", topLevel), /unclosed/);

// A published file outside docs/ cites no private doc path; upstream-relative and public paths pass.
assert.deepEqual(
  checkPrivateCitations(
    "packages/a/src/x.ts",
    "// see docs/plan/p.md and c3e9512716:docs/receipts/r.json\n" +
      "// docs/specs/data.md, solid-docs/docs/intro.md, BACKLOG #12",
  ),
  [
    "packages/a/src/x.ts:1: cites private docs/plan/p.md",
    "packages/a/src/x.ts:1: cites private docs/receipts/r.json",
  ],
);
assert.deepEqual(checkPrivateCitations("packages/solid-kernel/src/a.ts", "docs/plan/x.md"), []);
assert.deepEqual(checkPrivateCitations("docs/NOW.md", "docs/plan/x.md"), []);

// The tree itself is clean.
assert.deepEqual(lint(), []);

console.log("lint-doc-citations.test: ok");
