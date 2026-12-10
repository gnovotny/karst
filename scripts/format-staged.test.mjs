#!/usr/bin/env node
// Self-test for format-staged.mjs (auto-discovered by run-script-tests.mjs).
//
// The hook rewrites the shared index, so its failure mode is data loss: unstaged work pulled into
// a commit, or a working file overwritten. Each case runs the real oxfmt against a scratch repo
// and asserts the exact index and working-tree bytes afterwards.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatStaged } from "./format-staged.mjs";

const OXFMT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "node_modules",
  ".bin",
  "oxfmt",
);
const UGLY = "const a = {b:1}\n";
const PRETTY = "const a = { b: 1 };\n";

function scratchRepo() {
  const repo = mkdtempSync(join(tmpdir(), "format-staged-"));
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  writeFileSync(join(repo, ".oxfmtrc.json"), JSON.stringify({ ignorePatterns: ["ignored/"] }));
  git("add", ".oxfmtrc.json");
  git("commit", "-q", "-m", "init");
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  return {
    repo,
    git,
    write,
    read: (path) => readFileSync(join(repo, path), "utf8"),
    staged: (path) => git("show", `:${path}`),
  };
}

function withRepo(body) {
  const scratch = scratchRepo();
  try {
    body(scratch);
  } finally {
    rmSync(scratch.repo, { recursive: true, force: true });
  }
}

// 1 · A fully staged file is formatted in the index and in the working tree.
withRepo(({ repo, git, write, read, staged }) => {
  write("src/a.ts", UGLY);
  git("add", "src/a.ts");
  assert.deepEqual(formatStaged(repo, OXFMT), ["src/a.ts"]);
  assert.equal(staged("src/a.ts"), PRETTY);
  assert.equal(read("src/a.ts"), PRETTY);
});

// 2 · A partially staged file: only the staged bytes are formatted, and the working file keeps
//     its unstaged edit byte for byte. Formatting the working file would commit that edit.
withRepo(({ repo, git, write, read, staged }) => {
  write("src/a.ts", UGLY);
  git("add", "src/a.ts");
  const unstaged = `${UGLY}const c = {d:2}\n`;
  write("src/a.ts", unstaged);
  assert.deepEqual(formatStaged(repo, OXFMT), ["src/a.ts"]);
  assert.equal(staged("src/a.ts"), PRETTY);
  assert.equal(read("src/a.ts"), unstaged);
});

// 3 · ignorePatterns, unsupported extensions and already formatted files are left untouched.
withRepo(({ repo, git, write, staged }) => {
  write("ignored/a.ts", UGLY);
  write("notes.txt", UGLY);
  write("src/b.ts", PRETTY);
  git("add", "ignored/a.ts", "notes.txt", "src/b.ts");
  assert.deepEqual(formatStaged(repo, OXFMT), []);
  assert.equal(staged("ignored/a.ts"), UGLY);
  assert.equal(staged("notes.txt"), UGLY);
});

// 4 · A file oxfmt cannot parse fails the hook and leaves the index as it was.
withRepo(({ repo, git, write, staged }) => {
  write("src/a.ts", UGLY);
  write("src/broken.ts", "const = ;\n");
  git("add", "src/a.ts", "src/broken.ts");
  assert.throws(() => formatStaged(repo, OXFMT), /oxfmt cannot format src\/broken\.ts/);
  assert.equal(staged("src/a.ts"), UGLY);
});

// 5 · During a merge (or cherry-pick, revert, rebase) the operation owns the index.
withRepo(({ repo, git, write, staged }) => {
  write("src/a.ts", UGLY);
  git("add", "src/a.ts");
  writeFileSync(join(repo, ".git", "MERGE_HEAD"), `${git("rev-parse", "HEAD")}`);
  assert.deepEqual(formatStaged(repo, OXFMT), []);
  assert.equal(staged("src/a.ts"), UGLY);
});

// 6 · oxfmt is not idempotent on a long union return type: its first pass splits the parameter
//     list and its second joins it again. The hook stages the fixed point, which `--check` accepts.
withRepo(({ repo, git, write, staged }) => {
  const union =
    '{ readonly ok: true; readonly eol: "\\n" | "\\r\\n"; readonly terminal: boolean; readonly lines: readonly string[] }';
  write(
    "src/a.ts",
    `function f(source: string):\n  | ${union}\n  | Failure {\n  return source as never;\n}\n`,
  );
  git("add", "src/a.ts");
  formatStaged(repo, OXFMT);
  assert.match(staged("src/a.ts"), /^function f\(source: string\):\n/);
  execFileSync(OXFMT, ["--check", "src/a.ts"], { cwd: repo });
});

console.log("format-staged: 6 cases passed");
