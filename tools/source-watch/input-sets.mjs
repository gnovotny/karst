#!/usr/bin/env node
/**
 * The checkout inputs of what a source runtime runs. Run in a fresh process, so the build scripts
 * and bundle options it reads are the checkout's current ones; `node input-sets.mjs <runtimeRoot>`
 * prints one JSON object of checkout-relative path lists:
 *
 * - `units`: each build cache unit's recorded inputs (`units.mjs`), by unit name;
 * - `service`: the import closure of `tools/karst-source.mjs`, dynamic imports included, so a
 *   module the service has not loaded yet still restarts it (the `start` child reports what it loaded);
 * - `shell`: the runtime's browser-shell inputs, as `buildFrozenAssets` recorded them at prepare;
 * - `tooling`: the modules of the runtime build itself, as this process loaded them;
 * - `generators`: the import closures of the catalog chain and the UI stylesheet generator.
 */
import { readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { UI_STYLESHEET } from "./classify.mjs";
import { EXPECTED_UNITS, readUnitInputs, sourceInputs } from "./units.mjs";

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const loaded = new Set();
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) loaded.add(fileURLToPath(url.replace(/\?.*$/u, "")));
    return nextLoad(url, context);
  },
});

/** The catalog chain (`scripts/catalog.mjs`) and the UI stylesheet generator. */
const CATALOG_CHAIN_ENTRIES = [
  "scripts/catalog.mjs",
  "scripts/gen-catalog-exports.mts",
  "scripts/solid-kernel-vendor.mjs",
  "scripts/gen-composite-copies.mts",
  "scripts/catalog-generators.mts",
  "scripts/gen-template-tables.mts",
  "scripts/gen-blueprint-tables.mts",
  "scripts/gen-recipe-tables.mts",
  "scripts/gen-guidance.mjs",
  "scripts/gen-catalog-release-inputs.mjs",
];
const UI_ENTRIES = ["scripts/gen-ui-style.mts"];
/**
 * Where a generator's own logic lives: its scripts and the style engine it compiles with (the
 * classifier adds the trees it reads). The rest of an import closure (`@karst/atlas`, Helm's
 * protocol) does not decide generated output, and counting it would run the catalog chain on most
 * restarts.
 */
const GENERATOR_PREFIXES = ["scripts/", "packages/style-engine/"];

const checkoutPath = (path) => relative(CHECKOUT, path);

/** The checkout modules an entry's import closure reaches; installed packages stay outside it. */
async function closure(entries, options = {}) {
  const { build } = createRequire(join(CHECKOUT, "packages/karst/package.json"))("esbuild");
  const result = await build({
    absWorkingDir: CHECKOUT,
    entryPoints: entries.map((entry) => join(CHECKOUT, entry)),
    bundle: true,
    write: false,
    metafile: true,
    outdir: join(CHECKOUT, ".karst/source-watch-closure"),
    platform: "node",
    format: "esm",
    logLevel: "silent",
    ...options,
    plugins: [
      {
        name: "installed-external",
        setup(api) {
          api.onResolve({ filter: /^[^./]/ }, (args) =>
            args.path.startsWith("@karst/") ? undefined : { path: args.path, external: true },
          );
        },
      },
    ],
  });
  return sourceInputs(Object.keys(result.metafile.inputs));
}

const generatorClosure = async (entries) =>
  (await closure(entries)).filter((path) =>
    GENERATOR_PREFIXES.some((prefix) => path.startsWith(prefix)),
  );

/** The runtime's recorded browser-shell inputs; the swap serves the UI stylesheet among them. */
async function shellInputs(runtimeRoot) {
  const { SOURCE_SHELL_INPUTS } = await import(
    pathToFileURL(join(CHECKOUT, "packages/karst/scripts/prepare-source-runtime.mjs")).href
  );
  const inputs = JSON.parse(await readFile(join(runtimeRoot, SOURCE_SHELL_INPUTS), "utf8"));
  return inputs.filter((path) => path !== UI_STYLESHEET);
}

const runtimeRoot = process.argv[2];
if (runtimeRoot === undefined) {
  process.stderr.write("usage: node tools/source-watch/input-sets.mjs <runtimeRoot>\n");
  process.exit(2);
}
const [units, service, catalog, ui] = await Promise.all([
  readUnitInputs(CHECKOUT),
  // Splitting keeps a dynamic import's closure in the metafile without inlining it.
  closure(["tools/karst-source.mjs"], {
    splitting: true,
    loader: { ".wasm": "file", ".node": "file", ".sql": "text", ".css": "text" },
  }),
  generatorClosure(CATALOG_CHAIN_ENTRIES),
  generatorClosure(UI_ENTRIES),
]);
// Imports `prepare-source-runtime.mjs`, whose loaded modules are the tooling set.
const shell = await shellInputs(runtimeRoot);
const tooling = sourceInputs([...loaded].map(checkoutPath));
process.stdout.write(
  `${JSON.stringify({
    units,
    missing: EXPECTED_UNITS.filter((unit) => units[unit] === undefined),
    service,
    shell,
    tooling,
    generators: { catalog, ui },
  })}\n`,
);
