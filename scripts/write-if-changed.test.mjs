#!/usr/bin/env node
// Self-test for write-if-changed.mjs (auto-discovered by run-script-tests.mjs).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeFileIfChanged } from "./write-if-changed.mjs";

const dir = mkdtempSync(join(tmpdir(), "write-if-changed-"));
try {
  const file = join(dir, "nested", "out.txt");

  // A missing file (and its directory) is created.
  assert.equal(writeFileIfChanged(file, "one\n"), true);
  assert.equal(readFileSync(file, "utf8"), "one\n");

  // Equal bytes leave the file untouched: the mtime does not move.
  utimesSync(file, 1000, 1000);
  assert.equal(writeFileIfChanged(file, "one\n"), false);
  assert.equal(statSync(file).mtimeMs, 1000 * 1000);

  // Different bytes replace it, and no temp file stays behind.
  assert.equal(writeFileIfChanged(file, "two\n"), true);
  assert.equal(readFileSync(file, "utf8"), "two\n");
  assert.deepEqual(readdirSync(join(dir, "nested")), ["out.txt"]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("write-if-changed.test: all checks passed");
