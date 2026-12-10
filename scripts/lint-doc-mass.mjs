#!/usr/bin/env node
/**
 * scripts/lint-doc-mass.mjs — documentation mass is bounded, and the bound is EXECUTABLE.
 *
 * WHY THIS EXISTS. On 2026-08-12 a governance purge deleted ~301,000 lines across 670 files.
 * What it deleted was not documentation of the product; it was documentation of the process of
 * documenting the product. The measured shape of the thing it removed:
 *
 * grew 1,623 -> 41,600 lines in 38 days across 692 sessions — about
 *     1,050 lines/day, of which no later session read more than a grep hit.
 *   · 40 of every 60 commits touched only `docs/`.
 *   · `v1-charter.md` reached 132 KB with a single 16,114-character line; `v0.1-charter.md` had
 *     one of 50,878. Those were "state cells": a table cell that became an essay, so updating a
 *     status meant rewriting a paragraph, which is why the docs-only commit rate was what it was.
 * reached 141 files / 84,216 lines.
 *   · 307 ADRs accumulated in 41 days.
 *
 * WHY IT IS A SCRIPT AND NOT A PARAGRAPH. The pre-purge `CLAUDE.md` carried FOUR bullets that
 * said, in their own text, that they existed because earlier prose "did not bind" — an ADR asked
 * for test selection in prose and it did not bind; asked for restraint in prose and the
 * new-test-file ratio went 0.78 -> 1.42 anyway. The house's own repeated finding is that prose
 * rules do not bind and scripts do. today says "**Keep this file under ~50
 * lines.**" as prose. This checker is that sentence, executed — it literally reads the number out
 * of NOW.md's own text (see `declaredNowBudget`) and enforces it.
 *
 * WHY THE BUDGETS ARE DERIVED WHERE THEY CAN BE. A hand-written number sitting next to a rule is
 * itself a documented drift class here: the old `CLAUDE.md` hand-wrote a step count for the
 * `checks` job that went stale TWICE ("all 15 steps", then "18 of which 16 execute locally", while
 * the job printed 19/19). So two of the six budgets below are computed from the tree at run time:
 *
 *   · NOW.md's cap is read out of NOW.md's own prose.
 *   · The `docs/` ceiling is a RATIO against shipped source lines, so the corpus may grow when
 *     the product grows and may not grow when it does not. Today: 161,596 doc lines against
 *     315,936 source lines = 0.51. Before the purge that ratio was ~1.45 — a page and a half of
 *     prose per line of code.
 *
 * The rest are literals, because there is nothing in the tree to derive them from. They live in
 * ONE exported `BUDGETS` block with the measurement that justifies each, and they are RATCHETS:
 * every one sits well above today's value (so an ordinary week does not trip it) and well below
 * the pre-purge value (so regrowth trips it long before the old numbers return).
 *
 * WHAT IT DELIBERATELY DOES NOT DO.
 *
 *   · It does not count ADRs, plan-doc IDs, or any other markdown-against-markdown correspondence.
 *     The purge deleted `lint-adr-index` precisely because it hard-coded a 240-ADR floor that
 *     forbade the corpus SHRINKING. A gate that punishes deletion is worse than no gate.
 *   · It does not exempt fenced code blocks from the line-length cap. An exemption is a hole, and
 *     the offenders are not code: they are table cells (`| HRD-225 | ... 5,044 chars ... |`).
 *     A payload that genuinely needs one long line belongs in a fixture file, not in prose.
 *   · It does not judge content. Mass is the only thing it measures, because mass is the only
 *     thing that was measurably wrong and the only thing a script can see without opinion.
 *
 * Usage:
 *   node scripts/lint-doc-mass.mjs        # check, exit 1 on any budget exceeded
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isPublicMirror } from "./public-mirror.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "..");

const NOW_PATH = "docs/NOW.md";
const WORKLOG_PATH = "docs/plan/worklog.md";
const PLAN_PREFIX = "docs/plan/";
const SPECS_PREFIX = "docs/specs/";
const ARCHIVE_PREFIX = "docs/plan/archive/";
const RECEIPTS_PREFIX = "docs/receipts/";
const AGENTS_FILE = /(?:^|\/)AGENTS\.md$/;
const GUIDANCE_TOPIC = /^packages\/authoring-surface\/guidance\/[^/]+\.md$/;

/** Shipped source. Test directories are excluded: docs are bounded against the product. */
const SOURCE_PATH = /^packages\/.*\/src\/.*\.(?:ts|tsx|mts|cts)$/;

/**
 * THE ONLY LITERAL BUDGETS. Each carries today's measured value and the pre-purge value it is
 * meant to fire long before. Raise one only in the same commit as the measurement that justifies
 * it — a budget edited to make a red run green is the whole failure mode this file is about.
 */
export const BUDGETS = {
  /**
   * Ceiling on NOW.md regardless of what NOW.md's own prose claims — otherwise the prose could be
   * edited to "under ~500 lines" and the board would be a charter again. Today: 70 lines, so the
   * declared budget and this ceiling coincide. The deleted charters it replaced were 132 KB and
   * 200 KB.
   */
  NOW_HARD_MAX_LINES: 70,
  /**
   * NOW.md says "under ~70 lines" — the "~" is the author's own slack, so the enforced cap is the
   * declared number plus 20% (50 -> 60), never above NOW_HARD_MAX_LINES (70 -> 70). Tight enough
   * that a doubling fails; loose enough that a week's edit does not.
   */
  NOW_DECLARED_SLACK: 1.2,
  /**
   * Any single top-level plan doc. Today's largest (excluding the worklog) is 4,052 lines
   * (`v1-unified-server-callables-kernel-bridge.md`), so this is ~2x headroom. A plan past 8,000
   * lines is a book: its checkbox list no longer reads in one pass, so it accretes instead of
   * closing.
   */
  PLAN_FILE_MAX_LINES: 8_000,
  /**
   * Any single spec. A spec states the current code and is rewritten in place when the code
   * changes; one that grows past this is accreting a change log or implementation narration.
   * Today's largest is 1,319 lines (`authoring-surface.md`), so growth past ~14% forces pruning.
   */
  SPEC_FILE_MAX_LINES: 1_800,
  /**
   * The worklog gets its own budget because it is the only append-only file in the repo — every
   * other plan doc is expected to be trimmed or archived, which is why it is excluded from
   * PLAN_FILE_MAX_LINES. Today: 5,485 lines (2.2x headroom). Pre-purge: 41,600, so this fires at
   * 29% of the old peak, i.e. after ~6 days at the old 1,050 lines/day.
   */
  WORKLOG_MAX_LINES: 12_000,
  /**
   * One markdown line. ~3,000 characters is already ~35 reflowed lines of prose crammed into one,
   * but it is 19% of the charter's 16,114-character line and 6% of the 50,878-character one, and
   * every doc file is under it. There are no per-file exceptions.
   */
  MAX_LINE_CHARS: 3_000,
  /**
   * `docs/` markdown lines per line of shipped source. Today: 0.51 (161,596 / 315,936), so 0.70
   * leaves ~59,000 lines of headroom. Pre-purge the ratio was ~1.45, so this fires at under half
   * of it. Note the direction this cuts: deleting a package lowers the ceiling, because the docs
   * for deleted code should go with it.
   */
  DOCS_TO_SOURCE_RATIO: 0.7,
  /**
   * Non-vacuity floor. A derived ceiling is only as trustworthy as its denominator; if the source
   * census collapses, this checker must go red rather than compute a tiny or enormous budget from
   * a broken measurement. Today's denominator is 315,936.
   */
  MIN_PLAUSIBLE_SOURCE_LINES: 50_000,
  /**
   * Any single tracked file under docs/receipts/. Raw run output (per-run reports, profiles,
   * trace dumps) stays in the ignored `.karst/performance-work/`; a receipt commits its summary.
   * Git history holds 2,945 JSON blobs under docs/measurements/ (294 MB): 840 over 100 KB, the
   * largest 4.9 MB. Today's largest file is 204,519 bytes; one installed milestone report is about
   * 120 KB, so this stops any single dump of the old size, not a directory of small ones.
   */
  MEASUREMENT_FILE_MAX_BYTES: 262_144,
  /**
   * Any single tracked AGENTS.md. The root file is in every agent's context on every turn, so each
   * byte is paid per turn whether or not it applies. Today's largest is the root at 10,502 bytes,
   * pruned from 12,364 by moving its invariant list behind a pointer and area procedure into scoped
   * AGENTS.md files; this leaves ~14% headroom and fires before the file regrows to its unpruned
   * size.
   */
  AGENTS_FILE_MAX_BYTES: 12_000,
  /**
   * Any single guidance topic. A product agent reads topics through `get_guidance`, and a long topic
   * is long because it copied what the catalog and coded refusals already say. Measured 2026-11-08:
   * the largest was 87 KB before cuts and splits; today's largest is `solid` at 29,209 bytes.
   */
  GUIDANCE_TOPIC_MAX_BYTES: 30_720,
};

/** Thousands separators without ICU, so the message text is byte-identical everywhere. */
function n(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Lines in a file, counted the way `wc -l` counts when the file ends in a newline: a trailing
 * empty segment is not a line.
 *
 * @param {string} text
 * @returns {number}
 */
export function countLines(text) {
  if (text.length === 0) return 0;
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.length;
}

/**
 * The longest line in a file, and its 1-based number. A trailing CR is not a character the reader
 * sees, so CRLF files are measured the same as LF ones.
 *
 * @param {string} text
 * @returns {{chars: number, line: number}}
 */
export function longestLine(text) {
  let chars = 0;
  let line = 0;
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    const width = raw.endsWith("\r") ? raw.length - 1 : raw.length;
    if (width > chars) {
      chars = width;
      line = i + 1;
    }
  }
  return { chars, line };
}

/**
 * Every line wider than `maxChars`, with its 1-based number, in file order. The longest line alone
 * hides a second over-budget line in the same file until the first is fixed.
 *
 * @param {string} text
 * @param {number} maxChars
 * @returns {{chars: number, line: number}[]}
 */
export function overLongLines(text, maxChars) {
  const found = [];
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    const width = raw.endsWith("\r") ? raw.length - 1 : raw.length;
    if (width > maxChars) found.push({ chars: width, line: i + 1 });
  }
  return found;
}

/**
 * The budget NOW.md declares for itself, in its own prose ("**Keep this file under ~70 lines.**").
 * This is the point of the whole checker: the sentence that was decoration becomes the rule.
 *
 * @param {string} text
 * @returns {number | null}
 */
export function declaredNowBudget(text) {
  const match = /under\s+~?\s*([0-9]+)\s+lines/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The cap actually enforced on NOW.md: the declared number plus its slack, never above the hard
 * cap. When the declaration is missing the hard cap applies — deleting the sentence must not buy
 * a bigger budget than keeping it.
 *
 * @param {number | null} declared
 * @returns {number}
 */
export function enforcedNowCap(declared, budgets = BUDGETS) {
  if (declared === null || !Number.isFinite(declared)) return budgets.NOW_HARD_MAX_LINES;
  return Math.min(budgets.NOW_HARD_MAX_LINES, Math.ceil(declared * budgets.NOW_DECLARED_SLACK));
}

/**
 * The `docs/` line ceiling, derived from the size of the thing being documented.
 *
 * @param {number} sourceLines
 * @returns {number}
 */
export function derivedDocsCeiling(sourceLines, budgets = BUDGETS) {
  return Math.floor(sourceLines * budgets.DOCS_TO_SOURCE_RATIO);
}

/**
 * Measure the tree. Reads only — this runs concurrently with test lanes and must never write.
 *
 * @param {string} [repoRoot]
 * @returns {{
 *   now: {lines: number, declared: number | null} | null,
 *   planFiles: {path: string, lines: number}[],
 *   specFiles: {path: string, lines: number}[],
 *   worklog: {lines: number} | null,
 *   longest: {path: string, chars: number, line: number}[],  each file's longest line, plus every
 *     other line over MAX_LINE_CHARS
 *   docsFiles: number, docsLines: number,
 *   sourceFiles: number, sourceLines: number,
 *   archiveFiles: number,
 *   measurementBytes: {path: string, bytes: number}[],  the largest tracked file under
 *     docs/receipts/, plus every other one over MEASUREMENT_FILE_MAX_BYTES
 *   agentsFiles: {path: string, bytes: number}[],  every tracked AGENTS.md, largest first
 *   guidanceTopics: {path: string, bytes: number}[],  every tracked guidance topic, largest first
 * }}
 */
export function collect(repoRoot = DEFAULT_REPO_ROOT, budgets = BUDGETS) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, maxBuffer: 64 << 20 })
    .toString("utf8")
    .split("\0")
    .filter((path) => path.length > 0);

  const read = (path) => {
    try {
      return readFileSync(resolve(repoRoot, path), "utf8");
    } catch {
      return null; // deleted between ls-files and read
    }
  };

  let now = null;
  let worklog = null;
  const planFiles = [];
  const specFiles = [];
  const longest = [];
  let docsFiles = 0;
  let docsLines = 0;

  for (const path of tracked) {
    if (!path.startsWith("docs/") || !path.endsWith(".md")) continue;
    const text = read(path);
    if (text === null) continue;
    const lines = countLines(text);
    docsFiles += 1;
    docsLines += lines;
    const widest = longestLine(text);
    longest.push({ path, ...widest });
    for (const entry of overLongLines(text, budgets.MAX_LINE_CHARS)) {
      if (entry.line !== widest.line) longest.push({ path, ...entry });
    }

    if (path === NOW_PATH) {
      now = { lines, declared: declaredNowBudget(text) };
    } else if (path === WORKLOG_PATH) {
      worklog = { lines };
    } else if (path.startsWith(PLAN_PREFIX) && !path.slice(PLAN_PREFIX.length).includes("/")) {
      planFiles.push({ path, lines });
    } else if (path.startsWith(SPECS_PREFIX) && !path.slice(SPECS_PREFIX.length).includes("/")) {
      specFiles.push({ path, lines });
    }
  }

  let sourceFiles = 0;
  let sourceLines = 0;
  for (const path of tracked) {
    if (!SOURCE_PATH.test(path)) continue;
    const text = read(path);
    if (text === null) continue;
    sourceFiles += 1;
    sourceLines += countLines(text);
  }

  const archiveFiles = tracked.filter((path) => path.startsWith(ARCHIVE_PREFIX)).length;

  /** @type {{path: string, bytes: number}[]} */
  const measurementSizes = [];
  for (const path of tracked) {
    if (!path.startsWith(RECEIPTS_PREFIX)) continue;
    try {
      measurementSizes.push({ path, bytes: statSync(resolve(repoRoot, path)).size });
    } catch {
      // deleted between ls-files and stat
    }
  }
  measurementSizes.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const measurementBytes = measurementSizes.filter(
    (entry, index) => index === 0 || entry.bytes > budgets.MEASUREMENT_FILE_MAX_BYTES,
  );

  /** @type {{path: string, bytes: number}[]} */
  const agentsFiles = [];
  for (const path of tracked) {
    if (!AGENTS_FILE.test(path)) continue;
    try {
      agentsFiles.push({ path, bytes: statSync(resolve(repoRoot, path)).size });
    } catch {
      // deleted between ls-files and stat
    }
  }
  agentsFiles.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));

  /** @type {{path: string, bytes: number}[]} */
  const guidanceTopics = [];
  for (const path of tracked) {
    if (!GUIDANCE_TOPIC.test(path)) continue;
    try {
      guidanceTopics.push({ path, bytes: statSync(resolve(repoRoot, path)).size });
    } catch {
      // deleted between ls-files and stat
    }
  }
  guidanceTopics.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));

  longest.sort((a, b) => b.chars - a.chars || a.path.localeCompare(b.path));
  planFiles.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  specFiles.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  return {
    now,
    planFiles,
    specFiles,
    worklog,
    longest,
    docsFiles,
    docsLines,
    sourceFiles,
    sourceLines,
    archiveFiles,
    measurementBytes,
    agentsFiles,
    guidanceTopics,
  };
}

/**
 * Every budget that a measurement exceeds, as a ready-to-print failure. Pure: the checks are
 * testable without a tree.
 *
 * @returns {string[]}
 */
export function evaluate(measured, budgets = BUDGETS) {
  /** @type {string[]} */
  const failures = [];

  // 0 · Non-vacuity. A census that found nothing must go red, not green: "no doc exceeds its
  //     budget" and "no docs were measured" print the same tick otherwise.
  if (measured.docsFiles === 0) {
    failures.push(
      "docs/: the markdown census found 0 files. Either the corpus is gone or `git ls-files` " +
        "returned nothing.\n    Fix: run this from a checkout of the repo; a green tick over an " +
        "empty population is not evidence.",
    );
    return failures;
  }
  if (measured.sourceLines < budgets.MIN_PLAUSIBLE_SOURCE_LINES) {
    failures.push(
      `source census: ${n(measured.sourceLines)} lines in ${n(measured.sourceFiles)} files, ` +
        `below the ${n(budgets.MIN_PLAUSIBLE_SOURCE_LINES)}-line plausibility floor.\n` +
        "    The docs ceiling is DERIVED from this number, so a broken denominator would invent a " +
        "budget rather than fail.\n    Fix: repair the source census before trusting any doc " +
        "budget below it.",
    );
    return failures;
  }

  // 1 · NOW.md exists and is under the cap it declares for itself.
  if (measured.now === null) {
    failures.push(
      `${NOW_PATH}: missing. It is the one board every session reads, and its absence is how a ` +
        "corpus\n    regrows — with nowhere to put a status, every status becomes its own " +
        "document.\n    Fix: restore a short NOW.md that declares its own budget " +
        '("Keep this file under ~50 lines").',
    );
  } else {
    const cap = enforcedNowCap(measured.now.declared, budgets);
    const basis =
      measured.now.declared === null
        ? `hard cap; the file no longer declares its own budget, so no slack applies`
        : `its own "under ~${n(measured.now.declared)} lines" + ` +
          `${Math.round((budgets.NOW_DECLARED_SLACK - 1) * 100)}% slack`;
    if (measured.now.lines > cap) {
      failures.push(
        `${NOW_PATH}: ${n(measured.now.lines)} lines, budget ${n(cap)} (${basis}).\n` +
          "    The board is read at the start of every session; past ~70 lines it stops being read " +
          "and the\n    week's goal stops being visible. It replaced two charters that reached " +
          "132 KB and 200 KB.\n    Fix: move the section that grew into a plan doc under " +
          "docs/plan/ and leave one line pointing at it.",
      );
    }
  }

  // 2 · No single top-level plan doc is a book. The worklog is excluded — it is append-only by
  //     construction and carries its own budget in check 4.
  for (const file of measured.planFiles) {
    if (file.lines <= budgets.PLAN_FILE_MAX_LINES) continue;
    failures.push(
      `${file.path}: ${n(file.lines)} lines, budget ${n(budgets.PLAN_FILE_MAX_LINES)}.\n` +
        "    A plan past this length no longer reads in one pass, so it accretes instead of " +
        "closing — which is\n    how 40 of every 60 commits came to touch only docs/.\n" +
        "    Fix: delete the landed sections (git log keeps them) and leave the open tasks.",
    );
  }

  // 2b · No spec is a change log. A spec is rewritten in place, so its length tracks the contract.
  for (const file of measured.specFiles) {
    if (file.lines <= budgets.SPEC_FILE_MAX_LINES) continue;
    failures.push(
      `${file.path}: ${n(file.lines)} lines, budget ${n(budgets.SPEC_FILE_MAX_LINES)}.\n` +
        "    A spec past this length is accreting history or implementation narration.\n" +
        "    Fix: rewrite the grown sections to the current rules (docs/specs/README.md, Writing a spec).",
    );
  }

  // 3 · No markdown line anywhere in docs/ is an essay. This is the charter failure, and it is the
  //     cheapest of the six to detect unambiguously.
  for (const entry of measured.longest) {
    if (entry.chars <= budgets.MAX_LINE_CHARS) continue;
    failures.push(
      `${entry.path} line ${n(entry.line)}: ${n(entry.chars)} characters, budget ${n(budgets.MAX_LINE_CHARS)}.\n` +
        "    This is the defect that killed v1-charter.md (one 16,114-character line) and " +
        "v0.1-charter.md\n    (50,878): a table cell that became an essay, so updating a status " +
        "meant rewriting a paragraph.\n" +
        "    Fix: cut the line to a claim plus a link, and put the prose under a heading below the " +
        "table.",
    );
  }
  // 4 · The worklog. The single largest measured contributor to the pre-purge corpus.
  if (measured.worklog !== null && measured.worklog.lines > budgets.WORKLOG_MAX_LINES) {
    failures.push(
      `${WORKLOG_PATH}: ${n(measured.worklog.lines)} lines, budget ` +
        `${n(budgets.WORKLOG_MAX_LINES)}.\n` +
        "    It grew 1,623 -> 41,600 lines in 38 days across 692 sessions (~1,050 lines/day) of " +
        "prose that no\n    later session read end to end.\n" +
        "    Fix: delete the entries older than the current milestone — git log is the session " +
        "archive.",
    );
  }

  // 5 · Total mass, against a ceiling derived from the product rather than written down.
  const ceiling = derivedDocsCeiling(measured.sourceLines, budgets);
  if (measured.docsLines > ceiling) {
    const ratio = (measured.docsLines / measured.sourceLines).toFixed(2);
    failures.push(
      `docs/: ${n(measured.docsLines)} markdown lines in ${n(measured.docsFiles)} files, budget ` +
        `${n(ceiling)}\n    (${budgets.DOCS_TO_SOURCE_RATIO} x ${n(measured.sourceLines)} lines of ` +
        `shipped source). Current ratio ${ratio} lines of prose per line of code.\n` +
        "    The ceiling is derived, not declared: the corpus may grow when the product grows. " +
        "Before the purge\n    this ratio was ~1.45 and ~301,000 lines of it were deleted without " +
        "the product noticing.\n" +
        "    Fix: delete a doc whose work has landed instead of appending a note to it.",
    );
  }

  // 6 · No measurement file is a raw dump. Gitignore cannot tell a 120 KB receipt from a 4.9 MB
  //     report by name, so the bound is on bytes.
  for (const entry of measured.measurementBytes) {
    if (entry.bytes <= budgets.MEASUREMENT_FILE_MAX_BYTES) continue;
    failures.push(
      `${entry.path}: ${n(entry.bytes)} bytes, budget ${n(budgets.MEASUREMENT_FILE_MAX_BYTES)}.\n` +
        "    Raw run output reached 294 MB of JSON in docs/measurements/ history, files up to " +
        "4.9 MB, read\n    afterwards only through the summary next to them.\n" +
        "    Fix: keep the raw output in .karst/performance-work/ and commit its summary in the " +
        "receipt.",
    );
  }

  // 7 · No AGENTS.md outgrows its budget. The root one is loaded into every agent turn.
  for (const entry of measured.agentsFiles) {
    if (entry.bytes <= budgets.AGENTS_FILE_MAX_BYTES) continue;
    failures.push(
      `${entry.path}: ${n(entry.bytes)} bytes, budget ${n(budgets.AGENTS_FILE_MAX_BYTES)}.\n` +
        "    An agent instructions file is read on every turn; text that restates a spec, a config " +
        "or another\n    doc costs that read each time and goes stale beside its source.\n" +
        "    Fix: replace restated material with a pointer, and move area procedure into the " +
        "nearest scoped AGENTS.md.",
    );
  }

  // 8 · No guidance topic outgrows its budget.
  for (const entry of measured.guidanceTopics) {
    if (entry.bytes <= budgets.GUIDANCE_TOPIC_MAX_BYTES) continue;
    failures.push(
      `${entry.path}: ${n(entry.bytes)} bytes, budget ${n(budgets.GUIDANCE_TOPIC_MAX_BYTES)}.\n` +
        "    A topic this long copies what template_read and coded refusals already say, or holds " +
        "branches only\n    some readers reach.\n" +
        "    Fix: cut the copies, then move a branch into its own topic behind a prompt pointer.",
    );
  }

  return failures;
}

/**
 * The green line: every budget with its measured value, so the headroom is visible BEFORE a run
 * goes red. A gate you only hear from when it fails teaches nothing about the trend it guards.
 *
 * @returns {string}
 */
export function report(measured, budgets = BUDGETS) {
  const nowCap =
    measured.now === null
      ? budgets.NOW_HARD_MAX_LINES
      : enforcedNowCap(measured.now.declared, budgets);
  const biggestPlan = measured.planFiles[0];
  const biggestSpec = measured.specFiles[0];
  const worstLine = measured.longest[0];
  const ceiling = derivedDocsCeiling(measured.sourceLines, budgets);
  const rows = [
    ["NOW.md", `${n(measured.now?.lines ?? 0)} / ${n(nowCap)} lines`],
    [
      "largest plan doc",
      biggestPlan === undefined
        ? "none"
        : `${n(biggestPlan.lines)} / ${n(budgets.PLAN_FILE_MAX_LINES)} lines  (${biggestPlan.path})`,
    ],
    [
      "largest spec",
      biggestSpec === undefined
        ? "none"
        : `${n(biggestSpec.lines)} / ${n(budgets.SPEC_FILE_MAX_LINES)} lines  (${biggestSpec.path})`,
    ],
    [
      "worklog",
      measured.worklog === null
        ? "absent"
        : `${n(measured.worklog.lines)} / ${n(budgets.WORKLOG_MAX_LINES)} lines`,
    ],
    [
      "longest doc line",
      worstLine === undefined
        ? "none"
        : `${n(worstLine.chars)} / ${n(budgets.MAX_LINE_CHARS)} chars  (${worstLine.path}:${worstLine.line})`,
    ],
    [
      "docs total",
      `${n(measured.docsLines)} / ${n(ceiling)} lines  (${budgets.DOCS_TO_SOURCE_RATIO} x ` +
        `${n(measured.sourceLines)} source lines in ${n(measured.sourceFiles)} files)`,
    ],
    ["archive", `${n(measured.archiveFiles)} files`],
    [
      "largest measurement",
      measured.measurementBytes.length === 0
        ? "none"
        : `${n(measured.measurementBytes[0].bytes)} / ${n(budgets.MEASUREMENT_FILE_MAX_BYTES)} bytes  ` +
          `(${measured.measurementBytes[0].path})`,
    ],
    [
      "largest AGENTS.md",
      measured.agentsFiles.length === 0
        ? "none"
        : `${n(measured.agentsFiles[0].bytes)} / ${n(budgets.AGENTS_FILE_MAX_BYTES)} bytes  ` +
          `(${measured.agentsFiles[0].path})`,
    ],
    [
      "largest guidance topic",
      measured.guidanceTopics.length === 0
        ? "none"
        : `${n(measured.guidanceTopics[0].bytes)} / ${n(budgets.GUIDANCE_TOPIC_MAX_BYTES)} bytes  ` +
          `(${measured.guidanceTopics[0].path})`,
    ],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  return [
    `lint-doc-mass: ok — ${n(measured.docsFiles)} markdown files under docs/ within budget`,
    ...rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`),
  ].join("\n");
}

function main() {
  // The public mirror drops the working docs this checker governs (`public-mirror.mjs`).
  if (isPublicMirror(DEFAULT_REPO_ROOT)) {
    console.log("lint-doc-mass: public mirror; the governed docs are private");
    return 0;
  }
  const measured = collect();
  const failures = evaluate(measured);

  if (failures.length > 0) {
    console.error(`lint-doc-mass: ${failures.length} budget(s) exceeded\n`);
    for (const failure of failures) console.error(`  ${failure}\n`);
    console.error(
      "Documentation mass is a build cost, not a free good: the pre-purge corpus cost ~301,000\n" +
        "lines and two thirds of the commit stream to maintain, and the product did not notice its\n" +
        "removal. Every budget above is a ratchet. Raising one is a real decision — do it in\n" +
        "scripts/lint-doc-mass.mjs's BUDGETS block, with the measurement that justifies it, in the\n" +
        "same commit as the doc change. Do not raise one to turn a red run green.\n",
    );
    return 1;
  }

  console.log(report(measured));
  return 0;
}

if (resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
