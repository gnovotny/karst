#!/usr/bin/env node
// scripts/lint-source-parsers.test.mjs — self-test for the source-parser allowlist lint.
//
// Collected by `run-script-tests.mjs`. Fixtures run in a temp repo so no shared file is edited.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { main, scan, scanSource } from "./lint-source-parsers.mjs";

const whats = (source, file = "packages/x/src/a.ts") => scanSource(source, file).map((v) => v.what);

// 1 · Every import form of the TypeScript package is a violation, type-only included.
for (const source of [
  'import ts from "@typescript/typescript6";',
  'import type ts from "@typescript/typescript6";',
  'export { SyntaxKind } from "@typescript/typescript6";',
  'import ts = require("@typescript/typescript6");',
  'const ts = require("@typescript/typescript6");',
  'const ts = await import("@typescript/typescript6");',
  'let file: import("@typescript/typescript6").SourceFile;',
  'import x from "@typescript/typescript6/lib/tsserverlibrary";',
]) {
  assert.equal(whats(source).length, 1, `one violation in: ${source}`);
}

// 2 · The parse entry points are violations whatever their receiver or spelling.
assert.deepEqual(whats("ts.createSourceFile(p, t, 99);"), ["names createSourceFile"]);
assert.deepEqual(whats('lib["createScanner"](99);'), ["names createScanner"]);
assert.deepEqual(whats("const { preProcessFile } = lib;", "packages/x/src/a.js"), [
  "names preProcessFile",
]);

// 3 · Strings, comments and other packages are not readers.
assert.deepEqual(
  whats(
    [
      "// import ts from '@typescript/typescript6'; ts.createSourceFile()",
      'const note = "@typescript/typescript6 createScanner";',
      'import { parse } from "@babel/parser";',
    ].join("\n"),
  ),
  [],
);

// 4 · The tree: an unlisted reader fails, a listed one passes, a stale entry fails, and test
//     files, declaration files and files outside `src` are out of scope.
const repo = mkdtempSync(join(tmpdir(), "lint-source-parsers-"));
const write = (rel, text) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
};
try {
  const reader = 'import ts from "@typescript/typescript6";\n';
  write("packages/a/src/reader.ts", reader);
  write("packages/a/src/clean.ts", "export const x = 1;\n");
  write("packages/a/src/reader.test.ts", reader);
  write("packages/a/src/types.d.ts", reader);
  write("packages/a/test/reader.ts", reader);

  const listed = { "a/reader.ts": "keep §2(1): test" };
  assert.deepEqual(scan(repo, {}).violations, [
    "packages/a/src/reader.ts:1: imports @typescript/typescript6",
  ]);
  assert.deepEqual(scan(repo, listed), { violations: [], stale: [], scanned: 2 });
  const stale = { ...listed, "a/clean.ts": "port-now §4.1: ported", "a/gone.ts": "port-now: gone" };
  assert.deepEqual(scan(repo, stale).stale, ["a/clean.ts", "a/gone.ts"]);

  const { log, error } = console;
  console.log = console.error = () => {};
  try {
    assert.equal(main(repo, listed), 0);
    assert.equal(main(repo, {}), 1);
    assert.equal(main(repo, stale), 1);
  } finally {
    Object.assign(console, { log, error });
  }
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log(
  "lint-source-parsers tests: import forms, parse entry points, string and comment mentions, " +
    "tree scope and stale entries passed; the CI step owns the live-tree sweep.",
);
