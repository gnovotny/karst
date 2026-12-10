#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function catalogVerificationSteps(browser = false) {
  /** @type {[string, string, string[]][]} */
  const steps = [
    ["catalog typecheck", "pnpm", ["--filter", "@karst/catalog", "typecheck"]],
    ["catalog Vitest", "pnpm", ["--filter", "@karst/catalog", "test"]],
    ["catalog:check", "pnpm", ["catalog:check"]],
    ["roster self-tests", process.execPath, ["scripts/gen-solid-catalog-roster.test.mjs"]],
    ["style self-tests", process.execPath, ["scripts/gen-catalog-style.test.mjs"]],
    ["census self-tests", process.execPath, ["scripts/gen-catalog-release-inputs.test.mjs"]],
    ["exports self-tests", process.execPath, ["scripts/gen-catalog-exports.test.mjs"]],
  ];
  if (browser) {
    steps.push(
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
    );
  }
  return steps;
}

export function verifyCatalog(
  browser = false,
  { run = spawnSync, now = () => performance.now(), log = console.log, error = console.error } = {},
) {
  for (const [name, command, args] of catalogVerificationSteps(browser)) {
    const started = now();
    const result = run(command, args, { cwd: repo, stdio: "inherit" });
    const passed = result.status === 0 && result.signal == null && result.error == null;
    log(
      `catalog:verify: ${passed ? "PASS" : "FAIL"} ${name} ${(Math.max(0, now() - started) / 1000).toFixed(2)}s`,
    );
    if (!passed) {
      if (result.error) error(result.error.message);
      if (result.signal) error(`catalog:verify: ${name} terminated by ${result.signal}`);
      return result.status || 1;
    }
  }
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--browser")) {
    console.error("usage: pnpm catalog:verify [--browser]");
    process.exitCode = 2;
  } else {
    process.exitCode = verifyCatalog(args[0] === "--browser");
  }
}
