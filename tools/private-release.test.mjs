/** Which private release installs stay after a run uses one, and what a use marks. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { keepNewestReleases, markReleaseUsed } from "./private-release.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A root holding `names`, each used at the matching time of `at`, and an install in progress. */
async function installs(t, names, at) {
  const root = mkdtempSync(join(tmpdir(), "private-releases-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [index, name] of [...names, "v9.staging-abc"].entries()) {
    await fs.mkdir(join(root, name));
    const time = new Date(at[index] ?? at[0]);
    await fs.utimes(join(root, name), time, time);
  }
  return root;
}

void test("keepNewestReleases keeps the three installs used last and any install in progress", async (t) => {
  const old = Date.UTC(2026, 0, 1);
  const root = await installs(
    t,
    ["v1", "v2", "v3", "v4"],
    [old, old + DAY_MS, old + 2 * DAY_MS, old + 3 * DAY_MS],
  );
  // v1 is the oldest, but it is the one this run uses: it becomes the newest.
  await keepNewestReleases(join(root, "v1"));
  assert.deepEqual((await fs.readdir(root)).sort(), ["v1", "v3", "v4", "v9.staging-abc"]);
});

void test("keepNewestReleases keeps every install used within the last day", async (t) => {
  // A running live-brief run marks its arms' installs at each trial start; a peer's installs must
  // not remove them. v1 was used 23 hours ago, v2 25 hours ago.
  const now = Date.now();
  const root = await installs(
    t,
    ["v1", "v2", "v3", "v4", "v5"],
    [now - 23 * 3_600_000, now - 25 * 3_600_000, now - 60_000, now - 120_000, now - 180_000],
  );
  await keepNewestReleases(join(root, "v5"));
  assert.deepEqual((await fs.readdir(root)).sort(), ["v1", "v3", "v4", "v5", "v9.staging-abc"]);
});

void test("markReleaseUsed marks the install and its cached archive as just used", async (t) => {
  const old = Date.UTC(2026, 0, 1);
  const root = await installs(t, ["install", "cache"], [old, old]);
  await fs.mkdir(join(root, "install/bin"));
  // Adding `bin` moved the install's time; set it back.
  await fs.utimes(join(root, "install"), new Date(old), new Date(old));
  const before = Date.now() - 1_000;
  await markReleaseUsed({ bin: join(root, "install/bin"), cache: join(root, "cache") });
  for (const name of ["install", "cache"])
    assert.ok((await fs.stat(join(root, name))).mtimeMs >= before, name);
});
