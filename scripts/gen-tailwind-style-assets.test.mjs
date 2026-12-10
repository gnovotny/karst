#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const GENERATOR = join(HERE, "gen-tailwind-style-assets.mjs");
const GENERATED = join(REPO, "packages/style-engine/src/tailwind-assets.gen.ts");

const clean = execFileSync(process.execPath, [GENERATOR, "--check"], {
  cwd: REPO,
  encoding: "utf8",
});
assert.match(clean, /4 pinned Tailwind assets up to date/);

const temp = mkdtempSync(join(tmpdir(), "karst-tailwind-assets-"));
try {
  const copied = join(temp, "tailwind-assets.gen.ts");
  copyFileSync(GENERATED, copied);
  const original = readFileSync(copied, "utf8");
  const mutated = original.replace("@layer theme", "@layer thfme");
  assert.notEqual(mutated, original, "mutation witness must change a generated asset byte");
  writeFileSync(copied, mutated);

  const drift = spawnSync(process.execPath, [GENERATOR, "--check", "--output", copied], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert.equal(drift.status, 1, `mutated generated asset unexpectedly passed:\n${drift.stdout}`);
  assert.match(drift.stderr, /tailwind-assets\.gen\.ts is stale/);
  assert.match(drift.stderr, /node scripts\/gen-tailwind-style-assets\.mjs --output/);
} finally {
  rmSync(temp, { recursive: true, force: true });
}

console.log(
  "gen-tailwind-style-assets tests: live check and copied one-byte drift rejection passed.",
);
