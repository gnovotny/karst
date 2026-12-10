/**
 * The release warm-up's command line and marker: the warm-up keeps the settings that select what a
 * run compiles, drops what it owns or only observes, and a marker line matches only its own state.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { warmUpArguments, warmUpState, warmedUnder } from "./release-warm-up.mjs";

void test("the warm-up keeps the run's settings, one edit per kind, and drops output, runs and observers", () => {
  const argv = [
    "--service",
    "release",
    "--release-commit",
    "abc",
    "--source-mode",
    "history",
    "--executor",
    "interpreter",
    "--delivery",
    "csr",
    "--pages",
    "64",
    "--edits",
    "helper,client,page,server",
    "--runs",
    "6",
    "--output",
    "/tmp/run",
    "--stream",
    "--stream-chunks",
    "3",
    "--cpu-profile",
    "1",
    "--memory-every",
    "2",
    "--snapshot-at",
    "1,2",
    "--allocation-profile",
    "1",
    "--browser-profile",
    "1",
    "--reopen",
    "/tmp/old",
    "--crud-start",
    "4",
    "--service-flags",
    "--max-semi-space-size=64",
  ];
  assert.deepEqual(warmUpArguments(argv), [
    "--service",
    "release",
    "--release-commit",
    "abc",
    "--source-mode",
    "history",
    "--executor",
    "interpreter",
    "--delivery",
    "csr",
    "--pages",
    "64",
    "--edits",
    "helper,client,page,server",
    "--stream",
    "--stream-chunks",
    "3",
    "--service-flags",
    "--max-semi-space-size=64",
    "--runs",
    "0",
    "--no-warmup",
  ]);
});

void test("a standalone flag is one argument, its explicit value two", () => {
  assert.deepEqual(warmUpArguments(["--stream-split", "--no-warmup", "--stream", "1"]), [
    "--stream-split",
    "--stream",
    "1",
    "--runs",
    "0",
    "--no-warmup",
  ]);
});

void test("the marker holds a state only after a warm-up under it; runs and output do not change it", () => {
  const directory = mkdtempSync(join(tmpdir(), "release-warm-up-"));
  try {
    const marker = join(directory, ".live-edit-warm-up");
    const state = warmUpState(["--service", "release", "--runs", "6", "--output", "/tmp/a"], {});
    assert.equal(warmedUnder(marker, state), false);
    writeFileSync(marker, `${state}\n`);
    assert.equal(
      warmedUnder(
        marker,
        warmUpState(["--service", "release", "--runs", "2", "--output", "/tmp/b"], {}),
      ),
      true,
    );
    assert.equal(
      warmedUnder(marker, warmUpState(["--service", "release", "--executor", "esm"], {})),
      false,
    );
    assert.equal(
      warmedUnder(marker, warmUpState(["--service", "release"], { NODE_COMPILE_CACHE: "/tmp/c" })),
      false,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
