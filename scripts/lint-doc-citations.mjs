#!/usr/bin/env node
/**
 * scripts/lint-doc-citations.mjs — doc citations resolve to a live spec heading, and specs carry
 * no change log.
 *
 * The contract lives in `docs/specs/*.md`; architecture docs, ADRs, `DESIGN.md` and `SPECMAP.md`
 * are deleted. A comment that cites one of them points at nothing, and a comment that cites a spec
 * heading that was renamed points at the wrong place. Example: `// see docs/specs/data.md#refresh`
 * after `### Refresh` became `### Live refresh` sends the reader to the top of the file.
 *
 * WHAT IT GATES, over tracked and unignored text files outside `docs/` and `.claude/memory/`:
 *
 *   1 · Every `specs/<name>.md` reference names an existing spec, and its `#anchor`, if any, is
 *       the GitHub slug of a heading in that spec.
 *   2 · No reference to a retired doc form: `Architecture NN`, `arch NN §…`, `ADR-NNN`,
 *       `docs/architecture/`, `docs/decisions/`, `SPECMAP`, `DESIGN.md`.
 *
 *   3 · A spec in `docs/specs/` carries no change-log markers: dates, ruling tags, "formerly",
 *       "as of", stage or phase numbers, links into plans or receipts. A spec states the
 *       current code; history goes in the commit message.
 *
 *   4 · In the orientation docs (`README.md`, every `AGENTS.md`, `docs/*.md`, and the top level
 *       of `docs/guides/`, `docs/specs/`, `docs/plan/`), every relative Markdown link names an
 *       existing path, its `#anchor` is a heading there, and every backticked repo path exists.
 *       A backticked token is a repo path when it contains `/` and its first segment is a
 *       top-level tracked entry (`docs/`, `packages/`, `.github/`, …); a token with whitespace, a
 *       glob or placeholder character, or a URL is not one, nor is a path git ignores (a build
 *       output). Records (`docs/receipts/`, `docs/research/`, archives, `KNOWN-SLOW.md`) are
 *       out of scope: they cite the tree as it was. Cite a removed file as `<commit>:<path>`, and
 *       a path in another repository with a placeholder root (`<solid-repo>/packages/solid`).
 *
 *   5 · A published orientation doc (`isPublic` in `public-mirror.mjs`) links or backticks no
 *       private path outside its `<!-- private -->` blocks: the public mirror drops those paths,
 *       so the link would 404 there. Name a private ledger in prose (`HARDENING.md`, BUGS #12)
 *       or put the line in a private block.
 *
 *   6 · A published file outside `docs/` cites no private doc path (`docs/plan/…`, `docs/NOW.md`,
 *       `<commit>:docs/receipts/…`): the mirror lacks it. State the rule in the comment and cite the
 *       owning spec, or drop the citation. Item ids in prose (`BACKLOG #1039`, `HRD-409`) are fine.
 *       `PRIVATE_PATH_USERS` lists files that name private paths as data, not as citations.
 *
 * It does not judge whether a citation is needed; a comment should state the rule it relies on.
 *
 * Usage:
 *   node scripts/lint-doc-citations.mjs        # check, exit 1 on any unresolved citation
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isPublic, publicText } from "./public-mirror.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "..");
const SPECS_DIR = "docs/specs";

/** Docs carry their own links; agent memory records history, not code comments. */
const OUT_OF_SCOPE = /^(?:docs|\.claude\/memory)\//;

/** These spell retired forms or name made-up specs on purpose: this checker, its self-test, fixtures. */
const SELF = new Set([
  "scripts/lint-doc-citations.mjs",
  "scripts/lint-doc-citations.test.mjs",
  "scripts/lint-doc-mass.test.mjs",
]);

/**
 * Files whose private `docs/` paths are data: checker fixtures, ignore and exclude lists, the census
 * that skips receipts, a test that commits a scratch `docs/NOW.md` into a fixture repository, the
 * benchmark runner kept with its receipt, and a frozen manifest whose hash a receipt records.
 */
const PRIVATE_PATH_USERS = new Set([
  ".gitignore",
  "tsconfig.json",
  "scripts/lint-doc-mass.mjs",
  "scripts/lint-test-gates.mjs",
  "scripts/lint-typecheck-coverage.mjs",
  "scripts/nf-perf-compare.mjs",
  "scripts/nf-perf-compare-cases.mjs",
  "tools/live-brief/manifests/first-server-previews-live-2026-11-13.json",
  "scripts/public-mirror.test.mjs",
  "scripts/test-select.test.mjs",
  "packages/browser-runtime/harness/test/build-payload-policy.test.ts",
]);

/** Vendored upstream trees: their `docs/…` citations name the upstream repository's docs. */
const VENDORED = /^packages\/solid-kernel\//;

/** A `docs/` path at the start of a token (not `solid-docs/docs/…`), possibly after `<commit>:`. */
const DOCS_PATH = /(?<![\w./-])docs\/[\w./-]*[\w/-]/g;

const SPEC_REFERENCE = /\bspecs\/([a-z0-9-]+\.md)(?:#([A-Za-z0-9_%-]+))?/g;

const RETIRED = [
  /\bArchitecture\s+\d{2,3}\b/i,
  /\barch\.?\s+\d{2,3}\s*(?:§|ruling\b)/i,
  /\bADR-\d{3}\b/,
  /\bdocs\/(?:architecture|decisions)\//,
  /\bSPECMAP\b/,
  /\bDESIGN\.md\b/,
];

const CHANGE_LOG = [
  /\b20\d{2}-\d{2}-\d{2}\b/,
  /\bHUMAN\b/,
  /\bformerly\b/i,
  /\bas of\b/i,
  /\b(?:Stage|Phase) \d+\b/,
  /\]\(\.\.\/(?:plan|receipts)\//,
];

/**
 * Orientation docs whose links and backticked paths must resolve. `KNOWN-SLOW.md` is a dated log of
 * lane measurements; like `docs/receipts/`, it names the files each run measured.
 */
export function isLinkCheckedDoc(path) {
  return (
    path === "README.md" ||
    /(?:^|\/)AGENTS\.md$/.test(path) ||
    (/^docs\/(?:(?:guides|specs|plan)\/)?[^/]+\.md$/.test(path) && path !== "docs/KNOWN-SLOW.md")
  );
}

const CODE_SPAN = /(`+)(.+?)\1/g;
const INLINE_LINK = /\]\(\s*(<[^>]*>|[^\s)]+)/g;
const REFERENCE_LINK = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)/;

/**
 * The repo path a backticked token names, or null when it is not one: no `/`, whitespace (a
 * command line), glob or placeholder characters, a URL, or a first segment that is not a
 * top-level tracked entry. A trailing `:line` (`:12`, `:~151`, `:3-9`) or `#anchor` is dropped.
 */
export function backtickedRepoPath(token, topLevel) {
  if (!token.includes("/") || token.includes("://") || /[\s*?[\]{}<>$|"'()…]|\.\.\./.test(token)) {
    return null;
  }
  const path = token
    .replace(/^\.\//, "")
    .replace(/(?::~?\d+(?:[-:]\d+)*|#.*)$/, "")
    .replace(/\/$/, "");
  return topLevel.has(path.split("/")[0]) ? path : null;
}

/**
 * The repo targets one orientation doc names, outside fenced code: backticked repo paths and
 * relative Markdown links, each with its `where`, resolved `path`, link `target` (links only) and
 * `anchor`.
 */
export function docTargets(path, text, topLevel) {
  const targets = [];
  const lines = text.split("\n");
  let fenced = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const where = `${path}:${index + 1}`;
    for (const [, , token] of line.matchAll(CODE_SPAN)) {
      const target = backtickedRepoPath(token.trim(), topLevel);
      if (target !== null) targets.push({ where, path: target, target: null, anchor: "" });
    }
    const prose = line.replace(CODE_SPAN, "");
    const links = [...prose.matchAll(INLINE_LINK)].map((match) => match[1]);
    const reference = REFERENCE_LINK.exec(prose);
    if (reference !== null) links.push(reference[1]);
    for (const raw of links) {
      const target = raw.replace(/^<|>$/g, "");
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
      const hash = target.indexOf("#");
      const file = decodeURIComponent(hash === -1 ? target : target.slice(0, hash));
      const anchor = hash === -1 ? "" : decodeURIComponent(target.slice(hash + 1));
      const resolved = posix
        .normalize(file.startsWith("/") ? file.slice(1) : posix.join(posix.dirname(path), file))
        .replace(/\/$/, "");
      targets.push({ where, path: resolved, target, anchor });
    }
  }
  return targets;
}

/**
 * Failures in one orientation doc. `repo` answers `exists(path)` for a repo-relative path and
 * `anchors(path)` with a Markdown file's heading anchors.
 */
export function checkDocLinks(path, text, topLevel, repo) {
  const failures = [];
  for (const { where, path: resolved, target, anchor } of docTargets(path, text, topLevel)) {
    if (target === null) {
      if (!repo.exists(resolved)) failures.push(`${where}: no path ${resolved}`);
    } else if (resolved.startsWith("..") || !repo.exists(resolved)) {
      failures.push(`${where}: no path ${resolved} (link ${target})`);
    } else if (anchor !== "" && resolved.endsWith(".md") && !repo.anchors(resolved).has(anchor)) {
      failures.push(`${where}: no heading #${anchor} in ${resolved}`);
    }
  }
  return failures;
}

/** Private paths a published orientation doc names outside its private blocks. */
export function checkPublicLinks(path, text, topLevel) {
  if (!isPublic(path)) return [];
  return docTargets(path, publicText(text, path), topLevel)
    .filter(({ path: resolved }) => !resolved.startsWith("..") && !isPublic(resolved))
    .map(({ where, path: resolved }) => `${where}: names private ${resolved} in a published doc`)
    .filter((failure, index, all) => all.indexOf(failure) === index);
}

/** GitHub heading slug: inline markup dropped, lowercased, punctuation removed, spaces to `-`. */
export function slug(heading) {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}

/** Anchors of every ATX heading outside fenced code; repeated slugs get `-1`, `-2`, … as on GitHub. */
export function headingAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const match = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (match === null) continue;
    const base = slug(match[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

/**
 * Failures in one file. `specs` maps a spec file name (`data.md`) to its heading anchors.
 */
export function checkText(path, text, specs) {
  const failures = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const where = `${path}:${index + 1}`;
    for (const pattern of RETIRED) {
      const match = pattern.exec(line);
      if (match !== null) failures.push(`${where}: cites a retired doc (${match[0]})`);
    }
    for (const [, file, anchor] of line.matchAll(SPEC_REFERENCE)) {
      const anchors = specs.get(file);
      if (anchors === undefined) failures.push(`${where}: no spec ${SPECS_DIR}/${file}`);
      else if (anchor !== undefined && !anchors.has(decodeURIComponent(anchor))) {
        failures.push(`${where}: no heading #${anchor} in ${SPECS_DIR}/${file}`);
      }
    }
  }
  return failures;
}

/** Private doc paths a published file outside `docs/` cites (rule 6). */
export function checkPrivateCitations(path, text) {
  if (!isPublic(path) || PRIVATE_PATH_USERS.has(path) || VENDORED.test(path)) return [];
  const published = path.endsWith(".md") ? publicText(text, path) : text;
  const failures = [];
  const lines = published.split("\n");
  for (let index = 0; index < lines.length; index++) {
    for (const [match] of lines[index].matchAll(DOCS_PATH)) {
      const cited = match.replace(/\/$/, "");
      if (!isPublic(cited)) failures.push(`${path}:${index + 1}: cites private ${cited}`);
    }
  }
  return failures;
}

/** Change-log markers in one spec. */
export function checkSpec(path, text) {
  const failures = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    for (const pattern of CHANGE_LOG) {
      const match = pattern.exec(lines[index]);
      if (match !== null)
        failures.push(`${path}:${index + 1}: change-log marker in a spec (${match[0]})`);
    }
  }
  return failures;
}

export function loadSpecs(root) {
  const specs = new Map();
  for (const name of readdirSync(join(root, SPECS_DIR))) {
    if (name.endsWith(".md")) specs.set(name, readFileSync(join(root, SPECS_DIR, name), "utf8"));
  }
  return specs;
}

/** A path git ignores names a build or run output, which a fresh checkout lacks by design. */
function ignored(root, path) {
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function lint(root = DEFAULT_REPO_ROOT) {
  const specTexts = loadSpecs(root);
  const specs = new Map([...specTexts].map(([name, text]) => [name, headingAnchors(text)]));
  const listed = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter((path) => path !== "");
  const tracked = listed.filter((path) => !OUT_OF_SCOPE.test(path) && !SELF.has(path));
  const failures = [];
  const topLevel = new Set(listed.map((path) => path.split("/")[0]));
  const exists = new Map();
  const anchors = new Map();
  const repo = {
    exists(path) {
      if (!exists.has(path)) exists.set(path, existsSync(join(root, path)) || ignored(root, path));
      return exists.get(path);
    },
    anchors(path) {
      if (!anchors.has(path))
        anchors.set(path, headingAnchors(readFileSync(join(root, path), "utf8")));
      return anchors.get(path);
    },
  };
  for (const path of listed.filter(isLinkCheckedDoc)) {
    let text;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue;
    }
    failures.push(...checkDocLinks(path, text, topLevel, repo));
    try {
      failures.push(...checkPublicLinks(path, text, topLevel));
    } catch (error) {
      failures.push(error.message);
    }
  }
  for (const path of tracked) {
    let text;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue; // deleted in the worktree, or a dangling link
    }
    if (text.includes("\0")) continue;
    failures.push(...checkText(path, text, specs));
    try {
      failures.push(...checkPrivateCitations(path, text));
    } catch (error) {
      failures.push(error.message);
    }
  }
  for (const [name, text] of specTexts) {
    // The index's "Writing a spec" section quotes a change-log sentence as its counter-example.
    if (name !== "README.md") failures.push(...checkSpec(`${SPECS_DIR}/${name}`, text));
  }
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = lint();
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    console.error(`lint-doc-citations: ${failures.length} unresolved doc citation(s)`);
    process.exit(1);
  }
  console.log("lint-doc-citations: ok");
}
