// Stock arm: the authored fixture through esbuild + the bare JSX plugin and
// The client's JSX_BACKEND_OPTIONS. Not babel-preset-solid.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { transformAsync } from "@babel/core";
import esbuild from "esbuild";

import { loadBackendOptions } from "./backend.mjs";
import { DIST, FIXTURES, HERE, PKG, REPO } from "./paths.mjs";

const require = createRequire(import.meta.url);
const BARE_JSX_SPEC = "@solidjs/babel-plugin";
const BARE_JSX = require(BARE_JSX_SPEC);
const PIN_PATH = path.join(HERE, "stock-babel.sha256");

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function pluginOf(entry) {
  return Array.isArray(entry) ? entry[0] : entry;
}

function pluginName(entry) {
  const plugin = pluginOf(entry);
  if (plugin === require(BARE_JSX_SPEC)) return BARE_JSX_SPEC;
  if (typeof plugin === "string") return plugin;
  if (plugin && typeof plugin === "object") {
    return plugin.file?.request ?? plugin.name ?? String(plugin);
  }
  return String(plugin);
}

function presetName(entry) {
  const preset = Array.isArray(entry) ? entry[0] : entry;
  if (typeof preset === "string") return preset;
  if (preset && typeof preset === "object") {
    return preset.file?.request ?? preset.name ?? String(preset);
  }
  return String(preset);
}

export async function buildStock({ version = "v1" } = {}) {
  const fixture = FIXTURES[version];
  if (fixture === undefined) throw new Error(`unknown stock fixture version: ${version}`);
  const options = await loadBackendOptions();
  const fixtureSource = readFileSync(fixture, "utf8");
  const fixtureHash = sha256(fixtureSource);
  const pluginsRan = [];
  const presetsRan = [];
  let fixtureBabelHash = null;

  const outDir = path.join(DIST, "stock", version);
  mkdirSync(outDir, { recursive: true });

  const entry = path.join(outDir, "entry.jsx");
  writeFileSync(
    entry,
    `import { render } from "@solidjs/web";
import {
  createComponent,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createSlotNode,
  Errored,
  flush,
  getOwner,
  latest,
  resetErrorHalt,
  slotAccessor,
  swapSlotBody,
} from "solid-js";
import { TaskList } from ${JSON.stringify(fixture)};

export {
  createComponent,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createSlotNode,
  Errored,
  flush,
  getOwner,
  latest,
  render,
  resetErrorHalt,
  slotAccessor,
  swapSlotBody,
};

export function mount(el) {
  globalThis.__KARST_FX = [];
  globalThis.__KARST_ERRORS = [];
  globalThis.__KARST_FLUSH = flush;
  return render(() => {
    const owner = getOwner();
    if (typeof globalThis.__KARST_CAPTURE_OWNER === "function") {
      globalThis.__KARST_CAPTURE_OWNER(owner);
    }
    return TaskList({});
  }, el);
}
`,
  );

  const catalogSolid = path.join(REPO, "packages/catalog/src/solid");
  const catalogPublic = path.join(REPO, "packages/catalog/src/index.ts");
  const forkRoot = path.join(REPO, "packages/solid-kernel");
  const forkExports = JSON.parse(readFileSync(path.join(forkRoot, "package.json"), "utf8")).exports;
  const forkAliases = Object.fromEntries(
    Object.entries(forkExports).map(([key, target]) => [
      key === "." ? "solid-js" : `solid-js/${key.slice(2)}`,
      path.join(forkRoot, target),
    ]),
  );
  const webJs = path.join(PKG, "node_modules/@solidjs/web/dist/web.js");

  function existingFile(base) {
    const candidates = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.jsx`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
      path.join(base, "index.js"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return undefined;
  }

  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: true,
    format: "esm",
    platform: "browser",
    outfile: path.join(outDir, "app.js"),
    minify: true,
    treeShaking: true,
    conditions: ["import", "browser"],
    absWorkingDir: REPO,
    nodePaths: [
      path.join(REPO, "node_modules"),
      path.join(REPO, "packages/catalog/node_modules"),
      path.join(PKG, "node_modules"),
    ],
    resolveExtensions: [".tsx", ".ts", ".jsx", ".js", ".mjs"],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    alias: {
      ...forkAliases,
      "@solidjs/signals": forkAliases["solid-js/signals"],
      "@solidjs/web": webJs,
      "karst/catalog": catalogPublic,
    },
    plugins: [
      {
        name: "catalog-tilde",
        setup(build) {
          build.onResolve({ filter: /^~\// }, (args) => {
            const found = existingFile(path.join(catalogSolid, args.path.slice(2)));
            if (found === undefined) return undefined;
            return { path: found };
          });
          build.onResolve({ filter: /^\.\.?\// }, (args) => {
            if (args.importer === undefined || args.importer === "") return undefined;
            const found = existingFile(path.resolve(path.dirname(args.importer), args.path));
            if (found === undefined) return undefined;
            return { path: found };
          });
        },
      },
      {
        name: "solid-dev-replace",
        setup(build) {
          build.onLoad({ filter: /\.[cm]?tsx?$/ }, async (args) => {
            const fs = await import("node:fs/promises");
            const src = await fs.readFile(args.path, "utf8");
            if (!src.includes('"_SOLID_DEV_"') && !src.includes('"_SOLID_OBSERVE_"')) return;
            const loader = args.path.endsWith("tsx") ? "tsx" : "ts";
            return {
              contents: src
                .replaceAll('"_SOLID_DEV_"', "false")
                .replaceAll('"_SOLID_OBSERVE_"', "false"),
              loader,
            };
          });
        },
      },
      {
        name: "jsx-backend",
        setup(build) {
          build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => {
            const fs = await import("node:fs/promises");
            const src = await fs.readFile(args.path, "utf8");
            const pluginEntry = [BARE_JSX, { ...options }];
            const presetEntry = ["@babel/preset-typescript", { isTSX: true, allExtensions: true }];
            pluginsRan.push(pluginEntry);
            presetsRan.push(presetEntry);
            const out = await transformAsync(src, {
              filename: args.path,
              cwd: PKG,
              babelrc: false,
              configFile: false,
              comments: false,
              presets: [presetEntry],
              plugins: [pluginEntry],
            });
            if (out?.code == null) throw new Error(`jsx backend produced no code for ${args.path}`);
            if (path.resolve(args.path) === path.resolve(fixture)) {
              fixtureBabelHash = sha256(out.code);
            }
            return { contents: out.code, loader: "js" };
          });
        },
      },
    ],
    logLevel: "silent",
  });

  const actualBare = require(BARE_JSX_SPEC);
  const usedBarePlugin =
    pluginsRan.length > 0 && pluginsRan.every((entry) => pluginOf(entry) === actualBare);
  const usedPreset = [...presetsRan, ...pluginsRan].some((entry) => {
    const name = presetsRan.includes(entry) ? presetName(entry) : pluginName(entry);
    return String(name).includes("babel-preset-solid");
  });
  const pin = existsSync(PIN_PATH) ? readFileSync(PIN_PATH, "utf8").trim() : "";
  const compiledHash = sha256(readFileSync(path.join(outDir, "app.js")));
  const backendVerified =
    usedBarePlugin === true &&
    usedPreset === false &&
    typeof fixtureBabelHash === "string" &&
    fixtureBabelHash.length === 64;
  const pinVerified = version === "v1" && fixtureBabelHash === pin;
  const stockVerified = backendVerified && (version !== "v1" || pinVerified);
  return {
    arm: "stock",
    version,
    fixtureHash,
    fixtureBabelHash,
    compiledHash,
    options,
    usedBarePlugin,
    usedPreset,
    backendVerified,
    pinVerified,
    stockVerified,
    outfile: path.join(outDir, "app.js"),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const built = await buildStock();
  process.stdout.write(
    `${JSON.stringify(
      {
        stockVerified: built.stockVerified,
        usedBarePlugin: built.usedBarePlugin,
        usedPreset: built.usedPreset,
        fixtureBabelHash: built.fixtureBabelHash,
        compiledHash: built.compiledHash,
      },
      null,
      2,
    )}\n`,
  );
}
