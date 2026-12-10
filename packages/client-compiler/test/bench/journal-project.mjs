// Cost and composition of the wiring journal on the
// authorable 2a differential fixture. The fork already contains the guard
// sites; the flagged arm imports its in-tree journal. The default mode uses
// alternating arms, median/min and a bootstrap CI. --census instead injects a
// benchmark-only private tape reader and does not change the fork.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import { solidBuildTokensPlugin } from "../../../karst/scripts/solid-build-tokens.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "../..");
const REPO = join(PKG, "../..");
const FIXTURE = join(HERE, "../differential/fixture/main.tsx");
const DIST = join(HERE, "dist-journal");
const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const stringArg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const ROUNDS = arg("--rounds", 21);
const REPS = arg("--reps", 15);
const CENSUS = process.argv.includes("--census");
const TREE_ROOT = stringArg("--tree", REPO);
const SOURCE_HEAD = spawnSync("git", ["rev-parse", "HEAD"], {
  cwd: TREE_ROOT,
  encoding: "utf8",
}).stdout.trim();

const TREE_PKG = join(TREE_ROOT, "packages/solid-kernel");
const FORK_SOLID = join(TREE_PKG, "solid/src/index.ts");
const FORK_SIGNALS = join(TREE_PKG, "signals/src/index.ts");
const JOURNAL_SOURCE_FILE = join(TREE_PKG, "signals/src/wiring/journal.ts");
const JOURNAL_SOURCE_TEXT = readFileSync(JOURNAL_SOURCE_FILE, "utf8");
const JOURNAL_REQUIRES_HOST_CONFIG = JOURNAL_SOURCE_TEXT.includes(
  "export function installJournal(config:",
);
const JOURNAL_HAS_CANONICAL_INSPECTION = JOURNAL_SOURCE_TEXT.includes(
  "canonicalInspection: Object.freeze",
);

function aliases() {
  // Exact specifiers only — a file alias for "solid-js" would turn
  // "solid-js/web" into index.ts/web. Render comes from @solidjs/web.
  return {
    "solid-js": FORK_SOLID,
    "@solidjs/signals": FORK_SIGNALS,
  };
}

function authorableFixture() {
  // Catalog Button is stubbed to a native <button> so the bench measures the
  // project's Show/For/signals, not the catalog package.
  return readFileSync(FIXTURE, "utf8")
    .replace(/^\/\/ @ts-nocheck[^\n]*\n/, "")
    .replace(/import \{ Button \} from "@karst\/catalog\/solid";\n/, "")
    .replace(/\(props: \{\}\)/g, "(props)");
}

function entrySource(arm) {
  const fixture = authorableFixture();
  const journalConfig = `{
  limits: {
    closedTransactions: 10_000,
    retainedBytes: 8 * 1024 * 1024,
    activeTransactionBytes: 4 * 1024 * 1024
  }${
    JOURNAL_HAS_CANONICAL_INSPECTION
      ? `,
  canonicalInspection: {
    ownKeys(value, maximumKeys) {
      const keys = Reflect.ownKeys(value);
      return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
    },
    bigintToString(value, maximumCodeUnits) {
      const spelling = String(value);
      return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
    }
  }`
      : ""
  },
  emit: () => undefined
}`;
  const journal =
    arm !== "flagged"
      ? ""
      : JOURNAL_REQUIRES_HOST_CONFIG
        ? `import { ${JOURNAL_HAS_CANONICAL_INSPECTION ? "CANONICAL_BUDGET_EXCEEDED, " : ""}installJournal, resetJournal, __stage5Task0Census } from ${JSON.stringify(JOURNAL_SOURCE_FILE)};\ninstallJournal(${journalConfig});\n`
        : `import { resetJournal, __stage5Task0Census } from ${JSON.stringify(JOURNAL_SOURCE_FILE)};\n`;
  return `${journal}import { flush } from "solid-js";
import { render } from "@solidjs/web";
function Button(props) {
  return <button id={props.id} class={props.class} onClick={props.onClick}>{props.children}</button>;
}
${fixture}
export function drive(reps, census = false) {
  const host = globalThis.document.createElement("div");
  globalThis.document.body.appendChild(host);
  const dispose = render(() => TaskList({}), host);
  flush();
  ${arm === "flagged" ? "if (census) resetJournal();" : ""}
  const click = () => new globalThis.MouseEvent("click", { bubbles: true });
  const typeAlpha = host.querySelector("#type-alpha");
  const add = host.querySelector("#add");
  const insert = host.querySelector("#insert-first");
  const remove = host.querySelector("#remove-one");
  const toggle = host.querySelector("#toggle-show");
  if (typeAlpha == null || add == null || insert == null || remove == null || toggle == null) {
    throw new Error("fixture missing controls");
  }
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) {
    typeAlpha.dispatchEvent(click());
    flush();
    add.dispatchEvent(click());
    flush();
    if (i % 3 === 1) {
      toggle.dispatchEvent(click());
      flush();
      toggle.dispatchEvent(click());
      flush();
    }
    if (i % 4 === 2) {
      insert.dispatchEvent(click());
      flush();
    }
    if (i % 4 === 3) {
      remove.dispatchEvent(click());
      flush();
    }
  }
  const count = host.querySelector("#item-count");
  if (count == null || count.textContent === "0") {
    throw new Error("stimulus left the list empty; For never ran a row");
  }
  const ms = performance.now() - t0;
  dispose();
  ${arm === "flagged" ? "const composition = census ? __stage5Task0Census() : undefined;" : ""}
  host.remove();
  ${arm === "flagged" ? "return census ? { ms, composition } : ms;" : "return ms;"}
}
`;
}

const CENSUS_MARKER =
  "\n// ------------------------------------------------------------------ hashing (read side)";
const CENSUS_SOURCE = String.raw`

// Injected only into the benchmark bundle. It is not part of the fork or an authored API.
export function __stage5Task0Census() {
  const transactions = [];
  for (let r = 0; r < en; r++) {
    const b = r * EW;
    const start = env[b + E_START];
    const end = r + 1 < en ? env[b + EW + E_START] : open ? curStart : pos();
    const categories = {
      recomputes: 0,
      commits: 0,
      dependencyLists: 0,
      disposal: 0,
      transitions: 0,
      suspensions: 0,
      staleMarkers: 0,
      breach: 0,
      certificationReads: 0,
      padding: 0,
      envelope: EW * Int32Array.BYTES_PER_ELEMENT
    };
    let valueSlots = 0;
    let events = 0;
    for (let i = start; i < end; ) {
      const t = blocks[i >> SHIFT];
      const o = i & MASK;
      const op = t[o];
      const next = stepOp(i);
      const bytes = (next - i) * Int32Array.BYTES_PER_ELEMENT;
      if (op === OP_RECOMPUTE) categories.recomputes += bytes;
      else if (op === OP_LIST) categories.dependencyLists += bytes;
      else if (op === OP_COMMIT) {
        categories.commits += bytes;
        valueSlots++;
      } else if (op === OP_DISPOSED) categories.disposal += bytes;
      else if (op === OP_TRANSITION) categories.transitions += bytes;
      else if (op === OP_SUSPEND) categories.suspensions += bytes;
      else if (op === OP_STALE) categories.staleMarkers += bytes;
      else if (op === OP_QUARANTINE) categories.breach += bytes;
      else if (op === OP_READ) categories.certificationReads += bytes;
      else categories.padding += bytes;
      if (op !== OP_PAD) events++;
      i = next;
    }
    transactions.push({
      txnId: env[b + E_ID],
      cause: causeOf(env[b + E_KIND], env[b + E_ARG]),
      rounds: env[b + E_ROUNDS],
      tapeBytes: (end - start) * Int32Array.BYTES_PER_ELEMENT,
      envelopeBytes: categories.envelope,
      encodedBytes: (end - start) * Int32Array.BYTES_PER_ELEMENT + categories.envelope,
      events,
      valueSlots,
      categories
    });
  }
  let baseDependencyIds = 0;
  for (const ids of baseLists.values()) baseDependencyIds += ids.length;
  return {
    schema: 1,
    accounting: "used Int32 tape bytes plus used envelope bytes; value references and shared JS objects are counted separately",
    transactions,
    shared: {
      tapeUsedBytes: (pos() - liveStart) * Int32Array.BYTES_PER_ELEMENT,
      tapeAllocatedBytes: journalBytes().tape,
      envelopeUsedBytes: en * EW * Int32Array.BYTES_PER_ELEMENT,
      envelopeAllocatedBytes: env.byteLength,
      valueSlots: vcount,
      baseDependencyConsumers: baseLists.size,
      baseDependencyIds,
      lastListPositionBytes: lastListPos.byteLength,
      internedSites: typeof sites === "undefined" ? 0 : sites.length
    }
  };
}
`;

function censusProbePlugin(arm) {
  const journalPath = join(TREE_PKG, "signals/src/wiring/journal.ts");
  return {
    name: "stage5-task0-census",
    setup(build) {
      if (arm !== "flagged") return;
      build.onLoad({ filter: /signals\/src\/wiring\/journal\.ts$/ }, (args) => {
        if (args.path !== journalPath) return undefined;
        const source = readFileSync(args.path, "utf8");
        if (!source.includes(CENSUS_MARKER)) {
          throw new Error("journal census injection marker missing");
        }
        return {
          contents: source.replace(CENSUS_MARKER, `${CENSUS_SOURCE}${CENSUS_MARKER}`),
          loader: "ts",
        };
      });
    },
  };
}

async function bundle(arm) {
  mkdirSync(DIST, { recursive: true });
  const entry = join(DIST, `entry-${arm}.js`);
  writeFileSync(entry, entrySource(arm));
  const outfile = join(DIST, `${arm}.js`);
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "esm",
    platform: "browser",
    treeShaking: true,
    conditions: ["import"],
    plugins: [
      solidBuildTokensPlugin(false),
      {
        name: "exact-solid-alias",
        setup(build) {
          const map = aliases();
          build.onResolve({ filter: /^solid-js$/ }, () => ({ path: map["solid-js"] }));
          build.onResolve({ filter: /^@solidjs\/signals$/ }, () => ({
            path: map["@solidjs/signals"],
          }));
        },
      },
      censusProbePlugin(arm),
      {
        name: "solid-jsx",
        setup(build) {
          const { transformSync } = require("@babel/core");
          const jsx = require("@solidjs/babel-plugin");
          const OPTS = {
            moduleName: "@solidjs/web",
            generate: "dom",
            builtIns: [],
            wrapConditionals: true,
            contextToCustomElements: false,
            delegateEvents: true,
          };
          build.onLoad({ filter: /\.js$/ }, (args) => {
            if (!args.path.startsWith(DIST)) return undefined;
            const source = readFileSync(args.path, "utf8");
            if (!source.includes("<")) return undefined;
            const out = transformSync(source, {
              filename: args.path,
              babelrc: false,
              configFile: false,
              parserOpts: { plugins: ["jsx"] },
              plugins: [[jsx, OPTS]],
            });
            return { contents: out?.code ?? source, loader: "js" };
          });
        },
      },
    ],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    logLevel: "warning",
    absWorkingDir: HERE,
    jsx: "preserve",
    loader: { ".js": "js" },
  });
  return outfile;
}

function med(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function min(xs) {
  return Math.min(...xs);
}
function pct(arm, base) {
  return ((arm / base - 1) * 100).toFixed(1) + "%";
}

function mulberry32(seed) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resample(xs, rng) {
  const out = [];
  for (let i = 0; i < xs.length; i++) out.push(xs[(rng() * xs.length) | 0]);
  return out;
}

function bootstrapMedianRatio(num, den, n = 4000, seed = 1) {
  const rng = mulberry32(seed);
  const ratios = [];
  for (let i = 0; i < n; i++) {
    ratios.push(med(resample(num, rng)) / med(resample(den, rng)) - 1);
  }
  ratios.sort((a, b) => a - b);
  const lo = ratios[Math.floor(0.025 * n)];
  const hi = ratios[Math.min(n - 1, Math.floor(0.975 * n))];
  return {
    lo,
    hi,
    lo_pct: (lo * 100).toFixed(1) + "%",
    hi_pct: (hi * 100).toFixed(1) + "%",
    includes_zero: lo <= 0 && hi >= 0,
    n,
  };
}

async function driveArm(file, reps, census) {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://fixture.local/",
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Event = dom.window.Event;
  globalThis.MouseEvent = dom.window.MouseEvent;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  const mod = await import(pathToFileURL(file).href);
  const result = mod.drive(reps, census);
  dom.window.close();
  process.stdout.write(census ? `${JSON.stringify(result)}\n` : `${result}\n`);
}

function runChild(file, reps) {
  const r = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--drive", file, "--reps", String(reps)],
    { encoding: "utf8" },
  );
  if (r.status !== 0) {
    process.stderr.write(r.stderr || r.stdout || `drive exited ${r.status}\n`);
    process.exit(r.status ?? 1);
  }
  const line = r.stdout.trim().split("\n").at(-1);
  const ms = Number(line);
  if (!Number.isFinite(ms)) {
    process.stderr.write(`drive produced no number: ${JSON.stringify(r.stdout)}\n`);
    process.exit(1);
  }
  return ms;
}

function runCensus(file, reps) {
  const r = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "--drive", file, "--reps", String(reps), "--census"],
    { encoding: "utf8" },
  );
  if (r.status !== 0) {
    process.stderr.write(r.stderr || r.stdout || `census drive exited ${r.status}\n`);
    process.exit(r.status ?? 1);
  }
  return JSON.parse(r.stdout.trim().split("\n").at(-1));
}

function nearestRank(xs, q) {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

function summarizeComposition(composition) {
  const transactions = composition.transactions;
  const encoded = transactions.map((txn) => txn.encodedBytes);
  const categoryTotals = {};
  for (const txn of transactions) {
    for (const [category, bytes] of Object.entries(txn.categories)) {
      categoryTotals[category] = (categoryTotals[category] ?? 0) + bytes;
    }
  }
  const totalEncodedBytes = encoded.reduce((sum, bytes) => sum + bytes, 0);
  return {
    transactions: transactions.length,
    events: transactions.reduce((sum, txn) => sum + txn.events, 0),
    encodedBytes: {
      min: Math.min(...encoded),
      p50: nearestRank(encoded, 0.5),
      p90: nearestRank(encoded, 0.9),
      p95: nearestRank(encoded, 0.95),
      p99: nearestRank(encoded, 0.99),
      max: Math.max(...encoded),
      mean: totalEncodedBytes / encoded.length,
      total: totalEncodedBytes,
    },
    valueSlots: transactions.reduce((sum, txn) => sum + txn.valueSlots, 0),
    categoryTotals,
    memoryBytes:
      composition.shared.tapeAllocatedBytes +
      composition.shared.envelopeAllocatedBytes +
      composition.shared.valueSlots * 8,
    tapeBytes: composition.shared.tapeUsedBytes,
  };
}

async function main() {
  const driveIdx = process.argv.indexOf("--drive");
  if (driveIdx > 0) {
    await driveArm(process.argv[driveIdx + 1], REPS, CENSUS);
    return;
  }

  const loadStart = os.loadavg();
  if (CENSUS) {
    const flagged = await bundle("flagged");
    const first = runCensus(flagged, REPS);
    const second = runCensus(flagged, REPS);
    const deterministic = JSON.stringify(first.composition) === JSON.stringify(second.composition);
    if (!deterministic) {
      process.stderr.write("journal composition changed between identical census runs\n");
      process.exit(1);
    }
    const result = {
      commissionedBase: "c23a227e83c406caee7fa074daa752e5e98254cf",
      sourceHead: SOURCE_HEAD,
      fixture: "packages/client-compiler/test/differential/fixture/main.tsx",
      reps: REPS,
      deterministic,
      sample_ms: first.ms,
      summary: summarizeComposition(first.composition),
      composition: first.composition,
    };
    writeFileSync(join(HERE, "journal-project.last.json"), `${JSON.stringify(result, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const files = {
    guarded: await bundle("guarded"),
    flagged: await bundle("flagged"),
  };

  const acc = { guarded: [], flagged: [] };
  const ARMS = ["guarded", "flagged"];
  for (let r = 0; r < ROUNDS; r++) {
    const order = r % 2 ? [...ARMS].reverse() : ARMS;
    for (const arm of order) {
      acc[arm].push(runChild(files[arm], REPS));
    }
  }

  const guardedMed = med(acc.guarded);
  const flaggedMed = med(acc.flagged);
  const guardedMin = min(acc.guarded);
  const flaggedMin = min(acc.flagged);
  const load = os.loadavg();
  const flaggedVsGuarded = bootstrapMedianRatio(acc.flagged, acc.guarded, 4000, 1);
  const result = {
    client: "stage5a-real-project-fixture",
    fixture:
      "packages/client-compiler/test/differential/fixture/main.tsx (authorable 2a project; catalog Button stubbed to <button>)",
    stimulus: `${REPS} rounds of type-alpha + add, plus toggle-show every 3rd, insert-first / remove-one every 4th; ${ROUNDS} alternating arm rounds. List rows render (keyed + unkeyed For) and Show flips.`,
    note: "The guarded arm is the pinned in-tree fork without the journal import; flagged differs only by importing that journal.",
    node: process.version,
    host: {
      os: process.platform,
      arch: process.arch,
      nproc: os.availableParallelism?.() ?? os.cpus().length,
    },
    loadavg_start: { 1: loadStart[0], 5: loadStart[1], 15: loadStart[2] },
    loadavg: { 1: load[0], 5: load[1], 15: load[2] },
    rounds: ROUNDS,
    reps: REPS,
    guarded_median_ms: guardedMed,
    flagged_median_ms: flaggedMed,
    guarded_min_ms: guardedMin,
    flagged_min_ms: flaggedMin,
    flagged_vs_guarded: pct(flaggedMed, guardedMed),
    flagged_vs_guarded_min: pct(flaggedMin, guardedMin),
    bootstrap_95: {
      flagged_vs_guarded: flaggedVsGuarded,
    },
    samples: acc,
  };
  writeFileSync(join(HERE, "journal-project.last.json"), `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

await main();
