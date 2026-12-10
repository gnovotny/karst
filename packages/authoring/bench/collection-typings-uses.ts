/**
 * Time of `collectionTypingsUsesV1` over a project's `karst/db` importers, per pass, outside
 * Vitest (which proxies `ts` and inflates walking code).
 *
 *   pnpm exec tsx packages/authoring/bench/collection-typings-uses.ts PROJECT_DIR [--rounds 200]
 *
 * PROJECT_DIR is a written project: `src/` modules and `karst.records.json`. The catalog-heavy page
 * is `NEW_DIR/project` after `node tools/write-ops-measure.mjs --output NEW_DIR --runs 1 --ops content`
 * (target: under 2 ms per pass unloaded).
 * Prints the importers and each one's fact, then the first, minimum and median pass time and the
 * load average at start and end.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { loadavg } from "node:os";
import { join, relative } from "node:path";
import { performance } from "node:perf_hooks";

import { splitCatalogRecordsFileV1, type CatalogRecordResolverV1 } from "@karst/nf-core";

import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import { collectionTypingsUsesV1 } from "../src/collection-typings-uses.js";
import { normalizeProjectSourcesForDerive } from "../src/project-derive.js";

const [root, flag, value] = process.argv.slice(2);
if (root === undefined || (flag !== undefined && flag !== "--rounds")) {
  throw new Error("usage: collection-typings-uses.ts PROJECT_DIR [--rounds 200]");
}
const rounds = Number(value ?? 200);
const load = () =>
  loadavg()
    .map((average) => average.toFixed(2))
    .join(" ");
const loadAtStart = load();

function modulePaths(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return modulePaths(path);
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

const recordsPath = join(root, "karst.records.json");
let catalogRecords: CatalogRecordResolverV1 = () => undefined;
if (existsSync(recordsPath)) {
  const split = splitCatalogRecordsFileV1(readFileSync(recordsPath, "utf8"));
  if (!split.ok) throw new Error(`karst.records.json: ${split.detail}`);
  const records = new Map(split.rows.map((row) => [row.digest, JSON.parse(row.text) as unknown]));
  catalogRecords = (digest) => records.get(digest);
}
const sources = modulePaths(join(root, "src"))
  .sort()
  .map((path) => ({ path: relative(root, path), source: readFileSync(path, "utf8") }));
const { files } = await normalizeProjectSourcesForDerive(sources, {
  catalogRecords,
  authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  nodeBuiltinImports: "admitted",
});
// The selection the caller makes: modules that name `karst/db` (resolution rows, D4).
const importers = files.filter((file) =>
  sources.find((source) => source.path === file.path)!.source.includes('"karst/db'),
);

for (const file of importers) {
  const fact = collectionTypingsUsesV1(file.nf);
  console.log(`${file.path}\t${fact === "all" ? "all" : [...fact].sort().join(",")}`);
}

const passes: number[] = [];
let sink = 0;
for (let round = 0; round < rounds; round += 1) {
  const start = performance.now();
  for (const file of importers) {
    const fact = collectionTypingsUsesV1(file.nf);
    sink += fact === "all" ? 1 : fact.size;
  }
  passes.push(performance.now() - start);
}
const first = passes[0]!;
passes.sort((left, right) => left - right);
console.log(
  `importers ${String(importers.length)} of ${String(files.length)} modules; ${String(rounds)} passes; ` +
    `min ${passes[0]!.toFixed(3)} ms, median ${passes[Math.floor(rounds / 2)]!.toFixed(3)} ms, ` +
    `first ${first.toFixed(3)} ms (sink ${String(sink)})`,
);
console.log(`load average at start ${loadAtStart}, at end ${load()}`);
