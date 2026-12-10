#!/usr/bin/env node
// Self-test for scripts/public-mirror.mjs: the path boundary, private blocks and the export check.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  checkTree,
  commitMessage,
  isPublic,
  isPublicMirror,
  publicText,
} from "./public-mirror.mjs";

for (const path of [
  "packages/cli/src/index.ts",
  "README.md",
  "docs",
  "docs/",
  "docs/specs/data.md",
  "docs/guides/testing.md",
  "docs/assets/karst-banner.svg",
  "docs/CONTEXT.md",
  "docs/THIRD-PARTY-LICENSES.md",
  ".claude/skills",
  "tools/live-brief/driver.mjs",
  "deployment.md",
]) {
  assert.ok(isPublic(path), path);
}
for (const path of [
  "docs/NOW.md",
  "docs/plan/a.md",
  "docs/receipts/x/y.json",
  "docs/specsheet.md",
  ".claude/memory/MEMORY.md",
  "deploy",
  "deploy/karstbox/wisp/fly.toml",
  "tools/model-api/README.md",
]) {
  assert.ok(!isPublic(path), path);
}

assert.equal(
  publicText("a\n<!-- private -->\nsecret\n<!-- /private -->\nb\n"),
  "a\nb\n",
  "a private block is dropped with its marker lines",
);
assert.equal(publicText("a `<!-- private -->` inline\n"), "a `<!-- private -->` inline\n");
assert.throws(() => publicText("<!-- private -->\nx\n", "f.md"), /f\.md:1: unclosed/);
assert.throws(() => publicText("<!-- /private -->\n", "f.md"), /without an opening/);
assert.throws(() => publicText("<!-- private -->\n<!-- private -->\n"), /nested/);

assert.equal(
  commitMessage("  Add multi-value enums\n\nDetails.\n", "0123456789abcdef0123"),
  "Add multi-value enums\n\nDetails.\n\nSource-Commit: 0123456789ab\n",
  "the summary keeps its body and gains the source trailer",
);
assert.throws(() => commitMessage(" \n", "0123456789ab"), /empty/);

const dir = mkdtempSync(join(tmpdir(), "public-mirror-test-"));
try {
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put("docs/specs/data.md", "ok\n");
  put(".public-mirror", "x\n");
  assert.ok(isPublicMirror(dir));
  assert.deepEqual(checkTree(dir, { secretScan: false }), []);
  put("docs/NOW.md", "now\n");
  put("README.md", "<!-- private -->\n");
  assert.deepEqual(checkTree(dir, { secretScan: false }).sort(), [
    "private block in export: README.md",
    "private path in export: docs/NOW.md",
  ]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("public-mirror.test: ok");
