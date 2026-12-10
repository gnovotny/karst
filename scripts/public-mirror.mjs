#!/usr/bin/env node
/**
 * scripts/public-mirror.mjs — the public Karst repository is a filtered snapshot of this one.
 *
 * This repository stays private and primary. Its history holds every private file (working
 * docs, agent memory, deployment config), so the public repository never receives that history:
 * each sync is one squashed commit of a filtered tree. `isPublic` is the one path boundary; the
 * export, its leak check and `lint-doc-citations` (a public doc never links a private path) read it.
 *
 * Private blocks: in a published Markdown file, the lines from a `<!-- private -->` line through
 * the next `<!-- /private -->` line are dropped from the export (`publicText`). They hold the
 * builder-agent orientation that names private docs, such as `AGENTS.md`'s NOW.md step.
 *
 * The export writes `.public-mirror` at its root. A check that governs private docs
 * (`lint-doc-mass`) reads it through `isPublicMirror` and stands down; this repository never has
 * the file.
 *
 * Usage:
 *   node scripts/public-mirror.mjs export <dir> [--rev <rev>]   # filtered tree into an empty <dir>
 *   node scripts/public-mirror.mjs check <dir>                 # no private path or block; gitleaks clean
 *   node scripts/public-mirror.mjs sync <public-clone> --message <text> [--rev <rev>]
 *       # export + check, replace the clone's tree and commit it with <text> plus a
 *       # `Source-Commit: <sha>` trailer. Never pushes. Refuses unless the clone's user.email is a
 *       # GitHub noreply address. Without --message it prints the source range since the last sync.
 *
 * `check` and `sync` refuse when `gitleaks` is not on PATH: a skipped secret scan is not a pass.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(SCRIPT_DIR, "..");

/** Present only at the root of an exported tree. */
export const PUBLIC_MIRROR_MARKER = ".public-mirror";

/** Private trees. A path under one is private unless a `PUBLIC_EXCEPTIONS` entry names it. */
export const PRIVATE_PATHS = ["docs/", ".claude/memory/", "deploy/", "tools/model-api/"];

/** Public paths inside a private tree. */
export const PUBLIC_EXCEPTIONS = [
  "docs/specs/",
  "docs/guides/",
  "docs/assets/",
  "docs/CONTEXT.md",
  "docs/ENVIRONMENT.md",
  "docs/THIRD-PARTY-LICENSES.md",
];

const PRIVATE_OPEN = /^\s*<!--\s*private\s*-->\s*$/;
const PRIVATE_CLOSE = /^\s*<!--\s*\/private\s*-->\s*$/;

const under = (path, prefix) =>
  prefix.endsWith("/") ? path === prefix.slice(0, -1) || path.startsWith(prefix) : path === prefix;

/** Whether a repo-relative path (file or directory) is published. */
export function isPublic(path) {
  const normalized = path.replace(/^\.\//, "").replace(/\/$/, "");
  if (PUBLIC_EXCEPTIONS.some((prefix) => under(normalized, prefix))) return true;
  // A directory that holds a public exception (`docs` itself) exists in the export.
  if (PUBLIC_EXCEPTIONS.some((prefix) => prefix.startsWith(`${normalized}/`))) return true;
  return !PRIVATE_PATHS.some((prefix) => under(normalized, prefix));
}

/** Whether `root` is an exported public tree. */
export function isPublicMirror(root) {
  return existsSync(join(root, PUBLIC_MIRROR_MARKER));
}

/**
 * The published text of a Markdown file: private blocks dropped. An unclosed or nested block
 * throws, so a typo cannot publish the rest of the file or drop it silently.
 */
export function publicText(text, path = "<text>") {
  const kept = [];
  let open = 0;
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (PRIVATE_OPEN.test(line)) {
      if (open !== 0) throw new Error(`${path}:${index + 1}: nested <!-- private --> block`);
      open = index + 1;
    } else if (PRIVATE_CLOSE.test(line)) {
      if (open === 0) throw new Error(`${path}:${index + 1}: <!-- /private --> without an opening`);
      open = 0;
    } else if (open === 0) kept.push(line);
  }
  if (open !== 0) throw new Error(`${path}:${open}: unclosed <!-- private --> block`);
  return kept.join("\n");
}

function git(args, cwd = REPO) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function gitConfig(cwd, key) {
  try {
    return git(["config", "--get", key], cwd).trim();
  } catch {
    return "";
  }
}

/** Every file path under `dir`, relative, skipping a root `.git`. */
function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" && dir === base) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(relative(base, full));
  }
  return out;
}

function removeEmptyDirs(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) removeEmptyDirs(join(dir, entry.name));
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
}

/** Writes the public tree of `rev` into the empty directory `dir`; returns the full commit id. */
export function exportTree(dir, rev = "HEAD") {
  const sha = git(["rev-parse", "--verify", `${rev}^{commit}`]).trim();
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
  execFileSync(
    "sh",
    ["-c", 'mkdir -p "$2" && git archive --format=tar "$1" | tar -x -C "$2"', "sh", sha, dir],
    {
      cwd: REPO,
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  for (const path of walk(dir)) {
    const full = join(dir, path);
    if (!isPublic(path)) rmSync(full);
    else if (path.endsWith(".md") && !lstatSync(full).isSymbolicLink()) {
      const text = readFileSync(full, "utf8");
      const published = publicText(text, path);
      if (published !== text) writeFileSync(full, published);
    }
  }
  removeEmptyDirs(dir);
  writeFileSync(join(dir, PUBLIC_MIRROR_MARKER), `${sha}\n`);
  return sha;
}

/** Failures for an exported tree: a private path, a private block, and gitleaks findings. */
export function checkTree(dir, { secretScan = true } = {}) {
  const failures = [];
  for (const path of walk(dir)) {
    if (!isPublic(path)) failures.push(`private path in export: ${path}`);
    else if (path.endsWith(".md")) {
      const text = readFileSync(join(dir, path), "utf8");
      if (text.split("\n").some((line) => PRIVATE_OPEN.test(line) || PRIVATE_CLOSE.test(line))) {
        failures.push(`private block in export: ${path}`);
      }
    }
  }
  if (!secretScan) return failures;
  try {
    execFileSync("gitleaks", ["version"], { stdio: "ignore" });
  } catch {
    failures.push(
      "gitleaks is not on PATH; install it before publishing (a skipped scan is not a pass)",
    );
    return failures;
  }
  try {
    execFileSync(
      "gitleaks",
      ["dir", dir, "--no-banner", "--redact", "--config", join(REPO, "scripts/gitleaks.toml")],
      { stdio: "inherit" },
    );
  } catch {
    failures.push("gitleaks reported findings (above)");
  }
  return failures;
}

/** Trailer naming the source commit of a public commit. */
export const SOURCE_TRAILER = "Source-Commit";

/** The public commit message: the caller's summary, then the source commit trailer. */
export function commitMessage(message, sha) {
  const summary = message.trim();
  if (summary === "") throw new Error("the commit message is empty");
  return `${summary}\n\n${SOURCE_TRAILER}: ${sha.slice(0, 12)}\n`;
}

/** The source commit of `clone`'s last sync, or "" before the first. */
export function lastSource(clone) {
  try {
    return execFileSync(
      "git",
      ["log", "-1", `--format=%(trailers:key=${SOURCE_TRAILER},valueonly)`],
      { cwd: clone, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return "";
  }
}

/** Replaces `clone`'s tree with the public tree of `rev` and commits it there. Never pushes. */
export function sync(clone, message, rev = "HEAD") {
  commitMessage(message, "");
  if (!existsSync(join(clone, ".git"))) throw new Error(`${clone} is not a git checkout`);
  if (git(["status", "--porcelain"], clone).trim() !== "") {
    throw new Error(`${clone} has uncommitted changes`);
  }
  // Commit metadata is published too: a personal address there leaks as surely as one in a file.
  const email = gitConfig(clone, "user.email");
  if (!email.endsWith("@users.noreply.github.com")) {
    throw new Error(
      `${clone}: user.email is ${JSON.stringify(email)}; set the GitHub noreply address ` +
        "(`git -C <clone> config user.email <id>+<login>@users.noreply.github.com`)",
    );
  }
  const staging = mkdtempSync(join(tmpdir(), "karst-public-"));
  try {
    const sha = exportTree(staging, rev);
    const failures = checkTree(staging);
    if (failures.length > 0) throw new Error(failures.join("\n"));
    for (const entry of readdirSync(clone)) {
      if (entry !== ".git") rmSync(join(clone, entry), { recursive: true, force: true });
    }
    for (const entry of readdirSync(staging)) {
      cpSync(join(staging, entry), join(clone, entry), { recursive: true, verbatimSymlinks: true });
    }
    git(["add", "--all"], clone);
    if (git(["status", "--porcelain"], clone).trim() === "") {
      console.log(`public-mirror: no change at ${sha.slice(0, 12)}`);
      return sha;
    }
    execFileSync("git", ["commit", "--quiet", "--cleanup=verbatim", "-F", "-"], {
      cwd: clone,
      input: commitMessage(message, sha),
    });
    console.log(`public-mirror: committed ${sha.slice(0, 12)} in ${clone}; not pushed`);
    return sha;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function main(argv) {
  const [command, target, ...rest] = argv;
  const option = (...names) => {
    const index = rest.findIndex((arg) => names.includes(arg));
    return index === -1 ? null : rest[index + 1];
  };
  const rev = option("--rev") ?? "HEAD";
  const message = option("--message", "-m");
  if (target === undefined || !["export", "check", "sync"].includes(command)) {
    console.error(
      "usage: public-mirror.mjs export|check <dir> [--rev <rev>]\n" +
        "       public-mirror.mjs sync <clone> --message <text> [--rev <rev>]",
    );
    return 2;
  }
  const dir = resolve(target);
  if (command === "export") {
    const sha = exportTree(dir, rev);
    console.log(`public-mirror: exported ${sha.slice(0, 12)} to ${dir}`);
    return 0;
  }
  if (command === "check") {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      console.error(`${dir} is not a directory`);
      return 2;
    }
    const failures = checkTree(dir);
    if (failures.length > 0) {
      console.error(failures.join("\n"));
      return 1;
    }
    console.log("public-mirror: check ok");
    return 0;
  }
  if (message === null || message === undefined || message.trim() === "") {
    const last = lastSource(dir);
    console.error(
      "sync needs --message <text>: a summary of the published changes, no private doc content.\n" +
        (last === ""
          ? "No earlier sync in this clone."
          : `Changes since the last sync: git log --stat ${last}..${rev}`),
    );
    return 2;
  }
  sync(dir, message, rev);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
