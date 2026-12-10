// Measure journal overhead (W1–W4 via inherited/workload.mjs) and memory per 1k
// cascade transactions. Writes dist/results.json.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MEASURE_ROOT = join(HERE, "dist/measure");
const FLAGGED_PROD = join(MEASURE_ROOT, "dist-flagged/index.js");
const RESULTS = join(HERE, "dist/results.json");

const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const min = (xs) => Math.min(...xs);
const pct = (arm, base) => ((arm / base - 1) * 100).toFixed(1) + "%";

// Alternate variants against inherited/workload.mjs over 21 rounds. Report medians and
// minimums: the deltas can be inside the run-to-run noise of a ~1.5 ms sample.
// The fork arm keeps the kernel hooks but does not import the journal.
const WORKLOAD = join(HERE, "inherited/workload.mjs");
const VARIANTS = ["fork", "flagged", "flagged-cert"];
const ROUNDS = 21;
const REPS = 15;
const acc = Object.fromEntries(VARIANTS.map((v) => [v, {}]));
for (let r = 0; r < ROUNDS; r++) {
  const order = r % 2 ? [...VARIANTS].reverse() : VARIANTS;
  for (const v of order) {
    const out = JSON.parse(
      spawnSync(
        process.execPath,
        [WORKLOAD, join(MEASURE_ROOT, `dist-${v}`, "index.js"), String(REPS)],
        { encoding: "utf8" },
      ).stdout,
    );
    for (const [k, ms] of Object.entries(out)) (acc[v][k] ??= []).push(ms);
  }
}

const journalOverhead = {};
const journalOverheadMin = {};
const certificationMode = {};
const WORKLOADS = [
  ["W1", "W1_update1to1"],
  ["W2", "W2_wideRead"],
  ["W3", "W3_deepChain"],
  ["W4", "W4_create1to1"],
];
const table = [];
for (const [short, key] of WORKLOADS) {
  const fork = med(acc.fork[key]);
  const flagged = med(acc.flagged[key]);
  const cert = med(acc["flagged-cert"][key]);
  const forkMin = min(acc.fork[key]);
  const flaggedMin = min(acc.flagged[key]);
  journalOverhead[short] = pct(flagged, fork);
  journalOverheadMin[short] = pct(flaggedMin, forkMin);
  certificationMode[short] = pct(cert, fork);
  table.push({
    workload: key,
    fork: +fork.toFixed(3),
    flagged: +flagged.toFixed(3),
    "flagged-cert": +cert.toFixed(3),
    flagged_vs_fork: journalOverhead[short],
    flagged_vs_fork_min: journalOverheadMin[short],
    cert_vs_fork: certificationMode[short],
    fork_min: +forkMin.toFixed(3),
    flagged_min: +flaggedMin.toFixed(3),
  });
}
console.table(table);

if (typeof global.gc !== "function") {
  process.stderr.write("measure: run with node --expose-gc\n");
  process.exit(1);
}

const S = await import(pathToFileURL(FLAGGED_PROD).href);
const {
  createRoot,
  createSignal,
  createEffect,
  flush,
  resetJournal,
  withStimulus,
  journalBytes,
  journalRecordCount,
} = S;

function cascadeShape(setA) {
  withStimulus("cascade", () => {
    setA(1);
    flush();
    setA(0);
    flush();
  });
}

global.gc();
const before = process.memoryUsage().heapUsed;
let setA;
createRoot(() => {
  const [a, set] = createSignal(0);
  const [b, setB] = createSignal(0);
  const [c, setC] = createSignal(0);
  setA = set;
  createEffect(
    () => a(),
    (v) => {
      setB(v);
    },
  );
  createEffect(
    () => b(),
    (v) => {
      setC(v);
    },
  );
  createEffect(
    () => c(),
    () => {},
  );
  flush();
});
resetJournal();
for (let i = 0; i < 1000; i++) cascadeShape(setA);
global.gc();
const after = process.memoryUsage().heapUsed;
const memoryPer1kTxn = after - before;
// The journal's own buffers are block-allocated (256 KB tape blocks), so heapUsed over 1k
// small transactions mostly measures the first block; report the buffer sizes and the
// per-transaction tape use alongside.
const bytes = journalBytes();
const records = journalRecordCount();
process.stdout.write(
  `memoryPer1kTxn ${memoryPer1kTxn} journalBytes ${JSON.stringify(bytes)} records ${records}\n`,
);

const measurements = {
  version: "v2",
  journalOverhead,
  journalOverheadMin,
  certificationMode,
  memoryPer1kTxn,
  journalBytesAfter1kTxn: bytes,
  recordsAfter1kTxn: records,
  medians: table,
  drive: { ROUNDS, REPS },
};
writeFileSync(RESULTS, `${JSON.stringify(measurements, null, 2)}\n`);
process.stdout.write(`${RESULTS}\n`);
