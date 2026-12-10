#!/usr/bin/env node
// scripts/format-staged.mjs — the pre-commit formatter: oxfmt over the STAGED bytes of each file.
//
// Peer sessions share one index and one working tree, so the hook must never move unstaged work
// into a commit. Each staged blob is formatted through `oxfmt --stdin-filepath` (the same config
// and ignorePatterns as a batch run) and the result replaces its index entry. The working file is
// rewritten only when its bytes equal the staged bytes; a partially staged file keeps its unstaged
// remainder as an ordinary unstaged diff. A merge, cherry-pick, revert or rebase owns the index,
// so the hook leaves it alone while one is in progress.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Extensions oxfmt parses. Its stdin mode refuses any other file type. */
const FORMAT_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".css",
  ".html",
  ".yaml",
  ".yml",
  ".toml",
]);

const MAX_PASSES = 3;

const OPERATION_STATE = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "sequencer",
  "rebase-merge",
  "rebase-apply",
];

function git(repo, args, input) {
  const result = spawnSync("git", ["--literal-pathspecs", ...args], {
    cwd: repo,
    input,
    maxBuffer: 1 << 30,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString("utf8").trim()}`);
  }
  return result.stdout;
}

/** Staged regular files as { mode, oid, path }, from `git diff --cached --raw -z`. */
function stagedEntries(raw) {
  const fields = raw.toString("utf8").split("\0");
  const entries = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // ":<old mode> <new mode> <old oid> <new oid> <status>", then the path.
    const [, mode, , oid] = fields[i].split(" ");
    entries.push({ mode, oid, path: fields[i + 1] });
  }
  return entries.filter((entry) => entry.mode === "100644" || entry.mode === "100755");
}

/**
 * oxfmt is not idempotent: a second pass can re-collapse a parameter list that the first pass split
 * before a long return type. Repeat until the output stops changing, so the commit passes
 * `oxfmt --check`.
 */
function formatToFixedPoint(oxfmt, repo, path, bytes) {
  let current = bytes;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const result = spawnSync(oxfmt, [`--stdin-filepath=${path}`], {
      cwd: repo,
      input: current,
      maxBuffer: 1 << 30,
    });
    if (result.status !== 0) {
      throw new Error(
        `oxfmt cannot format ${path}:\n${result.stderr.toString("utf8")}${result.stdout.toString("utf8")}`,
      );
    }
    // A formatter that exits 0 with no output must not empty the file.
    if (result.stdout.length === 0 && current.length > 0) {
      throw new Error(`oxfmt returned no output for ${path}`);
    }
    if (result.stdout.equals(current)) return current;
    current = result.stdout;
  }
  throw new Error(`oxfmt output for ${path} did not stabilize after ${MAX_PASSES} passes`);
}

export function formatStaged(repo, oxfmt = join(repo, "node_modules", ".bin", "oxfmt")) {
  const gitDir = git(repo, ["rev-parse", "--absolute-git-dir"]).toString("utf8").trim();
  if (OPERATION_STATE.some((name) => existsSync(join(gitDir, name)))) return [];
  if (!existsSync(oxfmt)) throw new Error(`${oxfmt} is missing. Run pnpm install and retry.`);

  const raw = git(repo, [
    "diff",
    "--cached",
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-renames",
    "--diff-filter=ACM",
  ]);
  const updates = [];
  for (const { mode, oid, path } of stagedEntries(raw)) {
    if (!FORMAT_EXTENSIONS.has(extname(path))) continue;
    const staged = git(repo, ["cat-file", "blob", oid]);
    const formatted = formatToFixedPoint(oxfmt, repo, path, staged);
    if (formatted.equals(staged)) continue;
    const newOid = git(repo, ["hash-object", "-w", "--no-filters", "--stdin"], formatted)
      .toString("utf8")
      .trim();
    updates.push(`${mode} ${newOid}\t${path}\0`);
    const file = join(repo, path);
    if (existsSync(file) && readFileSync(file).equals(staged)) writeFileSync(file, formatted);
  }
  if (updates.length > 0) git(repo, ["update-index", "-z", "--index-info"], updates.join(""));
  return updates.map((line) => line.slice(line.indexOf("\t") + 1, -1));
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const repo = spawnSync("git", ["rev-parse", "--show-toplevel"]).stdout.toString("utf8").trim();
  try {
    for (const path of formatStaged(repo)) console.error(`[pre-commit] formatted ${path}`);
  } catch (error) {
    console.error(`[pre-commit] ${error.message}`);
    process.exit(1);
  }
}
