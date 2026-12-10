#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
  console.error("usage: node scripts/catalog.mjs [--check]");
  process.exit(2);
}
const check = args[0] === "--check";
// The typecheck step takes no `--check`: it checks blueprint modules against the generated slot
// types in both modes.
/** @type {[string, string, string[], { checkFlag?: boolean }?][]} */
const steps = [
  ["exports", "pnpm", ["exec", "tsx", "scripts/gen-catalog-exports.mts"]],
  ["vendor", process.execPath, ["scripts/solid-kernel-vendor.mjs", "sync"]],
  // Before the catalog generators: the knowledge they measure serves the copy text.
  ["composite copies", "pnpm", ["exec", "tsx", "scripts/gen-composite-copies.mts"]],
  // Fetches a font only for a family no checked-in theme holds; `--check` never fetches. Before
  // the catalog generators: Helm's UI stylesheet reads every theme's palette and font rules.
  ["themes", "pnpm", ["exec", "tsx", "scripts/gen-catalog-themes.mts"]],
  ["catalog generators", "pnpm", ["exec", "tsx", "scripts/catalog-generators.mts"]],
  ["lucide icons", process.execPath, ["scripts/gen-lucide-icons.mjs"]],
  ["templates", "pnpm", ["exec", "tsx", "scripts/gen-template-tables.mts"]],
  ["catalog typecheck", "pnpm", ["--filter", "@karst/catalog", "typecheck"], { checkFlag: false }],
  ["blueprints", "pnpm", ["exec", "tsx", "scripts/gen-blueprint-tables.mts"]],
  // Recipes read the blueprint records the step above writes.
  ["recipes", "pnpm", ["exec", "tsx", "scripts/gen-recipe-tables.mts"]],
  ["guidance", process.execPath, ["scripts/gen-guidance.mjs"]],
  ["census", process.execPath, ["scripts/gen-catalog-release-inputs.mjs"]],
];
let failed = false;
for (const [name, command, commandArgs, { checkFlag = true } = {}] of steps) {
  const started = performance.now();
  const result = spawnSync(command, [...commandArgs, ...(check && checkFlag ? ["--check"] : [])], {
    cwd: repo,
    stdio: "inherit",
  });
  console.log(
    `catalog: ${result.status === 0 ? "PASS" : "FAIL"} ${name} ${(performance.now() - started).toFixed(0)}ms`,
  );
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) {
    failed = true;
    if (!check) process.exit(result.status ?? 1);
  }
}
process.exitCode = failed ? 1 : 0;
