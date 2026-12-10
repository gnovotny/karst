#!/usr/bin/env node
// Self-test for the test compile cache prune (`scripts/test-compile-cache.setup.mjs`, auto-discovered
// by run-script-tests.mjs): an entry written more than a day ago goes, a newer one and an entry
// Node is still writing stay, and a missing cache is no error.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pruneTestCompileCache } from "./test-compile-cache.setup.mjs";

const root = mkdtempSync(join(tmpdir(), "karst-test-compile-cache-"));
try {
  const now = Date.now();
  const write = (relative, ageMs) => {
    const path = join(root, relative);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "entry");
    const at = new Date(now - ageMs);
    utimesSync(path, at, at);
    return path;
  };
  const hour = 60 * 60 * 1000;
  const stale = write("v26.13.0-x64-aaaa-1000/0a1b2c3d", 25 * hour);
  const otherVersion = write("v26.8.1-x64-bbbb-1000/0a1b2c3d", 30 * hour);
  const fresh = write("v26.13.0-x64-aaaa-1000/1a2b3c4d", 23 * hour);
  const writing = write("v26.13.0-x64-aaaa-1000/1a2b3c4d.Xy12Zw", 0);

  pruneTestCompileCache(root, now);

  assert.equal(existsSync(stale), false, "an entry written more than a day ago is removed");
  assert.equal(existsSync(otherVersion), false, "another Node version's entries age out too");
  assert.equal(existsSync(fresh), true);
  assert.equal(existsSync(writing), true, "a temporary file being written is kept");

  pruneTestCompileCache(join(root, "absent"), now);
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("test-compile-cache.setup: ok");
