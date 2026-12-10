import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { catalogVerificationSteps, verifyCatalog } from "./catalog-verify.mjs";

const rootPackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(rootPackage.scripts["catalog:verify"], "node scripts/catalog-verify.mjs");

const calls = [];
const summaries = [];
let clock = 0;
assert.equal(
  verifyCatalog(false, {
    run: (command, args, options) => {
      calls.push([command, args]);
      assert.equal(options.stdio, "inherit");
      assert.equal(options.cwd, new URL("../", import.meta.url).pathname.replace(/\/$/u, ""));
      return { status: 0, signal: null };
    },
    now: () => {
      clock += 250;
      return clock;
    },
    log: (line) => summaries.push(line),
  }),
  0,
);
assert.deepEqual(calls, [
  ["pnpm", ["--filter", "@karst/catalog", "typecheck"]],
  ["pnpm", ["--filter", "@karst/catalog", "test"]],
  ["pnpm", ["catalog:check"]],
  ...["solid-catalog-roster", "catalog-style", "catalog-release-inputs", "catalog-exports"].map(
    (name) => [process.execPath, [`scripts/gen-${name}.test.mjs`]],
  ),
]);
assert.equal(summaries.length, 7);
for (const [index, name] of [
  "catalog typecheck",
  "catalog Vitest",
  "catalog:check",
  "roster self-tests",
  "style self-tests",
  "census self-tests",
  "exports self-tests",
].entries()) {
  assert.equal(summaries[index], `catalog:verify: PASS ${name} 0.25s`);
}

const browserSteps = catalogVerificationSteps(true);
assert.deepEqual(browserSteps.slice(0, -2), catalogVerificationSteps());
assert.deepEqual(browserSteps.slice(-2), [
  ["project-service runtime fixture", "pnpm", ["test:fixture:project-service-runtime"]],
  [
    "catalog Chrome",
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      "-c",
      "vitest.browser.config.ts",
      "packages/authoring/test/checker-catalog-service.test.ts",
    ],
  ],
]);

for (const failure of [
  { status: 7, signal: null },
  { status: null, signal: "SIGTERM" },
  { status: null, error: new Error("pnpm was not found") },
]) {
  let ran = 0;
  const output = [];
  assert.equal(
    verifyCatalog(true, {
      run: () => {
        ran += 1;
        return ran === 3 ? failure : { status: 0 };
      },
      log: (line) => output.push(line),
      error: (line) => output.push(line),
    }),
    failure.status || 1,
  );
  assert.equal(ran, 3, "a failed step must skip self-tests and browser preparation");
  assert.match(output[2], /FAIL catalog:check \d+\.\d{2}s$/u);
  if (failure.error) assert.equal(output.at(-1), "pnpm was not found");
  if (failure.signal) assert.match(output.at(-1), /terminated by SIGTERM/u);
}

const invalid = spawnSync(
  process.execPath,
  [new URL("./catalog-verify.mjs", import.meta.url).pathname, "--check"],
  {
    encoding: "utf8",
  },
);
assert.equal(invalid.status, 2);
assert.match(invalid.stderr, /usage: pnpm catalog:verify \[--browser\]/u);
console.log(
  "catalog verification: ordered steps, durations, browser fixture, failure propagation and CLI usage passed",
);
