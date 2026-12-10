// Build one arm of the probe bundle from source.
//   node build.mjs stock              -> reconstructed pin (headers stripped, change set reversed)
//   node build.mjs fork               -> in-tree @karst/solid-kernel
//   node build.mjs flagged --flagged <dir>
// Arms differ in exactly one input: the source root the aliases point at.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { transformAsync } from "@babel/core";
import solidBabelPlugin from "@solidjs/babel-plugin";
import { reconstruct } from "../../scripts/solid-kernel-vendor.mjs";

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, "../..");
const DIST = path.join(HERE, "dist");
const MANIFEST = path.join(REPO, "packages/solid-kernel/upstream/UPSTREAM.json");
const ARMS = new Set(["stock", "fork", "flagged"]);

export function hashesMatchPin(hashes) {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const files = manifest.files ?? {};
  const keys = Object.keys(files);
  if (keys.length === 0) return false;
  for (const rel of keys) {
    if (hashes[rel] !== files[rel].sha256) return false;
  }
  return true;
}

// Package-name keys alias only the exact specifier (esbuild treats a file-path alias
// target as a prefix substitution, not a directory to resolve into): "solid-js/internal"
// under a "solid-js" -> ".../index.ts" alias would resolve to ".../index.ts/internal",
// which does not exist. rc.9 @solidjs/web imports "solid-js/internal", so every arm needs
// its own exact "solid-js/internal" key alongside "solid-js". No arm's third-party surface
// currently imports "@solidjs/signals/attribution", but the same rule would apply.
function aliasesFor(arm, flaggedDir) {
  if (arm === "stock") {
    return {
      "solid-js": path.join(DIST, "pristine/solid/src/index.ts"),
      "solid-js/internal": path.join(DIST, "pristine/solid/src/internal.ts"),
      "@solidjs/signals": path.join(DIST, "pristine/signals/src/index.ts"),
      "@solidjs/signals/attribution": path.join(DIST, "pristine/signals/src/attribution.ts"),
    };
  }
  if (arm === "fork") {
    return {
      "solid-js": path.join(REPO, "packages/solid-kernel/solid/src/index.ts"),
      "solid-js/internal": path.join(REPO, "packages/solid-kernel/solid/src/internal.ts"),
      "@solidjs/signals": path.join(REPO, "packages/solid-kernel/signals/src/index.ts"),
      "@solidjs/signals/attribution": path.join(
        REPO,
        "packages/solid-kernel/signals/src/attribution.ts",
      ),
    };
  }
  if (!flaggedDir) throw new Error("build.mjs flagged requires --flagged <package-dir>");
  const root = path.resolve(flaggedDir);
  return {
    "solid-js": path.join(root, "solid/src/index.ts"),
    "solid-js/internal": path.join(root, "solid/src/internal.ts"),
    "@solidjs/signals": path.join(root, "signals/src/index.ts"),
    "@solidjs/signals/attribution": path.join(root, "signals/src/attribution.ts"),
  };
}

function instrumentPaths(arm, flaggedDir) {
  if (arm === "stock") return { instrument: null, journal: null };
  if (arm === "fork") {
    return {
      instrument: path.join(REPO, "packages/solid-kernel/signals/src/core/instrument.ts"),
      journal: null,
    };
  }
  const root = path.resolve(flaggedDir);
  return {
    instrument: path.join(root, "signals/src/core/instrument.ts"),
    journal: path.join(root, "signals/src/wiring/journal.ts"),
  };
}

function entrySource(arm, flaggedDir) {
  // Entry lives in dist/; reach the fixture by absolute path so this is not cwd-relative.
  const app = JSON.stringify(path.join(HERE, "app.jsx"));
  if (arm === "stock") {
    return `export * from ${app};\nexport const INST = null;\n`;
  }
  const { instrument, journal } = instrumentPaths(arm, flaggedDir);
  // Import from the same files the aliased tree loads so minify cannot drop
  // the counters as unused, and so INST reads the live module instance.
  const lines = [
    `export * from ${app};`,
    `import { nodeIdCount } from ${JSON.stringify(instrument)};`,
  ];
  if (journal) {
    const journalSource = readFileSync(journal, "utf8");
    if (journalSource.includes("export function installJournal(config:")) {
      lines.push(
        `import { CANONICAL_BUDGET_EXCEEDED, installJournal, journalRecordCount } from ${JSON.stringify(journal)};`,
      );
      lines.push(`installJournal({
  limits: {
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024,
    settlingRounds: 100
  },
  canonicalInspection: {
    ownKeys(value, maximumKeys) {
      const keys = Reflect.ownKeys(value);
      return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
    },
    bigintToString(value, maximumCodeUnits) {
      const spelling = String(value);
      return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
    }
  },
  emit: () => undefined
});`);
    } else {
      lines.push(`import { journalRecordCount } from ${JSON.stringify(journal)};`);
    }
  } else {
    lines.push(`const journalRecordCount = () => 0;`);
  }
  lines.push(`export const INST = { nodeIdCount, journalRecordCount };`);
  return lines.join("\n") + "\n";
}

const babelSolid = {
  name: "babel-solid",
  setup(build) {
    build.onLoad({ filter: /\.jsx$/ }, async (args) => {
      const src = await readFile(args.path, "utf8");
      const out = await transformAsync(src, {
        filename: args.path,
        babelrc: false,
        configFile: false,
        plugins: [[solidBabelPlugin, { moduleName: "@solidjs/web", generate: "dom" }]],
      });
      return { contents: out.code, loader: "js" };
    });
  },
};

// Upstream rollup replaces the literal "_SOLID_DEV_" and "_SOLID_OBSERVE_". Unreplaced,
// each is a truthy string: the client half boots in dev mode, and IS_OBSERVE gates
// stay permanently on.
const solidDevReplace = {
  name: "solid-dev-replace",
  setup(build) {
    build.onLoad({ filter: /\.[cm]?tsx?$/ }, async (args) => {
      const src = await readFile(args.path, "utf8");
      if (!src.includes('"_SOLID_DEV_"') && !src.includes('"_SOLID_OBSERVE_"')) return;
      const loader = args.path.endsWith("tsx") ? "tsx" : "ts";
      const replaced = src
        .replaceAll('"_SOLID_DEV_"', "false")
        .replaceAll('"_SOLID_OBSERVE_"', "false");
      return { contents: replaced, loader };
    });
  },
};

export async function buildArm(arm, opts = {}) {
  if (!ARMS.has(arm)) throw new Error(`usage: build.mjs stock|fork|flagged [--flagged <dir>]`);
  const flaggedDir = opts.flaggedDir ?? null;
  mkdirSync(DIST, { recursive: true });

  let stockVerified = null;
  if (arm === "stock") {
    // reconstruct() runs `git apply -R` with cwd=outDir. Inside this worktree
    // git finds the repo and skips every hunk (exit 0). A temp dir outside
    // the worktree is a real apply, then we copy the result in.
    const tmp = mkdtempSync(path.join(tmpdir(), "solid-ecosystem-diff-pristine-"));
    try {
      const { hashes } = reconstruct(REPO, tmp);
      stockVerified = hashesMatchPin(hashes);
      const outDir = path.join(DIST, "pristine");
      rmSync(outDir, { recursive: true, force: true });
      mkdirSync(path.dirname(outDir), { recursive: true });
      cpSync(tmp, outDir, { recursive: true });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  const alias = aliasesFor(arm, flaggedDir);
  const entry = path.join(DIST, `.entry-${arm}.js`);
  writeFileSync(entry, entrySource(arm, flaggedDir));

  const define = { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" };
  if (arm === "flagged") define.__KARST_WIRING__ = "true";

  const result = await esbuild.build({
    entryPoints: [entry],
    outfile: path.join(DIST, `bundle-${arm}.js`),
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    treeShaking: true,
    // No "solid" condition: third-party stays on its pre-compiled default output.
    conditions: ["import", "browser"],
    alias,
    define,
    plugins: [solidDevReplace, babelSolid],
    logLevel: "warning",
    metafile: true,
    absWorkingDir: HERE,
  });

  const outKey = Object.keys(result.metafile.outputs)[0];
  const bytes = result.metafile.outputs[outKey].bytes;
  return { arm, stockVerified, bundleBytes: bytes, alias };
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return import.meta.url === pathToFileURL(path.resolve(argv1)).href;
}

if (isMain()) {
  const arm = process.argv[2];
  let flaggedDir = null;
  for (let i = 3; i < process.argv.length; i++) {
    if (process.argv[i] === "--flagged") flaggedDir = process.argv[++i];
  }
  const info = await buildArm(arm, { flaggedDir });
  console.log(JSON.stringify(info));
}
