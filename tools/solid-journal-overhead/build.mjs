// Bundle the measurement arms for measure.mjs: fork (tree, journal not imported), flagged and
// flagged-cert (tree + journal), all with __DEV__ compiled out.
// Output: dist/measure/dist-<arm>/index.js.
import { createRequire } from "node:module";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const DIST = join(HERE, "dist");
const TREE_PKG = join(REPO, "packages/solid-kernel");

const require = createRequire(new URL("../solid-ecosystem-diff/package.json", import.meta.url));
const esbuild = require("esbuild");

// The fork is the guarded tree (hooks in five core files, journal not imported).
const MEASURE_ARMS = ["fork", "flagged", "flagged-cert"];

const ALIASES = {
  "solid-js": join(TREE_PKG, "solid/src/index.ts"),
  "@solidjs/signals": join(TREE_PKG, "signals/src/index.ts"),
};

function entrySource(arm) {
  if (arm === "fork") {
    return `export * from "@solidjs/signals";\n`;
  }
  const journal = join(TREE_PKG, "signals/src/wiring/journal.ts");
  const stimulus = join(TREE_PKG, "signals/src/wiring/stimulus.ts");
  const walker = join(TREE_PKG, "signals/src/wiring/walker.ts");
  const instrument = join(TREE_PKG, "signals/src/core/instrument.ts");
  const journalConfig = `{
  limits: {
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024,
    settlingRounds: 100
  },
  canonicalInspection: {
    ownKeys(value, maximumKeys) {
      const keys = Reflect.ownKeys(value);
      return keys.length <= maximumKeys ? keys : __CANONICAL_BUDGET_EXCEEDED;
    },
    bigintToString(value, maximumCodeUnits) {
      const spelling = String(value);
      return spelling.length <= maximumCodeUnits ? spelling : __CANONICAL_BUDGET_EXCEEDED;
    }
  },
  emit: () => undefined
}`;
  // Production ownership made installation explicit. The flagged measurement arm owns
  // one session for the lifetime of the generated process.
  const lines = [
    `export * from "@solidjs/signals";`,
    `import { CANONICAL_BUDGET_EXCEEDED as __CANONICAL_BUDGET_EXCEEDED, installJournal as __installJournal } from ${JSON.stringify(journal)};`,
    `__installJournal(${journalConfig});`,
    `export {`,
    `  readJournal,`,
    `  resetJournal,`,
    `  journalRecordCount,`,
    `  journalBytes,`,
    `  wiringInstalled,`,
    `  installJournal,`,
    `  setCertificationMode`,
    `} from ${JSON.stringify(journal)};`,
    `export { withStimulus } from ${JSON.stringify(stimulus)};`,
    `export { walk } from ${JSON.stringify(walker)};`,
    `export { bindIdentity, cellIdentity, identityOf, isPermanentReactiveHalt, resetNodeIds, nextNodeId, nodeIdCount } from ${JSON.stringify(instrument)};`,
  ];
  if (arm === "flagged-cert") {
    lines.push(
      `import { setCertificationMode as __enableCert } from ${JSON.stringify(journal)};`,
      `__enableCert(true);`,
    );
  }
  return lines.join("\n") + "\n";
}

async function bundle(arm, outfile) {
  const entry = join(DIST, `.entry-${arm}.js`);
  writeFileSync(entry, entrySource(arm));
  const define = { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" };
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    treeShaking: true,
    conditions: ["import"],
    alias: ALIASES,
    define,
    logLevel: "warning",
    absWorkingDir: HERE,
  });
}

async function main() {
  mkdirSync(DIST, { recursive: true });

  const measureRoot = join(DIST, "measure");
  rmSync(measureRoot, { recursive: true, force: true });
  for (const arm of MEASURE_ARMS) {
    const outfile = join(measureRoot, `dist-${arm}`, "index.js");
    mkdirSync(dirname(outfile), { recursive: true });
    await bundle(arm, outfile);
    process.stdout.write(`${outfile}\n`);
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
