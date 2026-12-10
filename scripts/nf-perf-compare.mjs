#!/usr/bin/env node
// scripts/nf-perf-compare.mjs — times NF processing (normalize, hash, validate, codec, print), the
// interpreter and installed-project edits on two revisions and reports a head regression over base.
// Built as the timing gate for NF format changes; use it to check any change to those paths.
// Usage and option semantics: USAGE below (`--help`). Evidence for the defaults: "Shortened gate
// (2026-10-06)" in docs/receipts/nf-schema-gate/README.md.
//
// Each run executes base and head back to back in fresh processes; the order alternates (AB, BA,
// AB, ...). Warmup runs use the same schedule and are recorded but excluded. A head median more
// than `--threshold` percent above the base median is a regression.
//
// Case groups:
// - micro: normalize, hash, validateNode, codec (encode+decode) and print over a fixed source
//   corpus, from `nf-perf-compare-cases.mjs` in THIS checkout, run against a clean checkout of
//   each revision (`git clone --shared` plus `pnpm install --frozen-lockfile --ignore-scripts`).
//   Inputs are normalized from source on each side, never read from stored NF.
// - interp: the `interp-constructs-v2` workload under the strict and relaxed profiles, same entry.
// - sixty: the installed 60-file `panels` milestone runner (fresh, restart, first edit, steady
//   edit), from THIS checkout, against a release built from each revision with
//   `buildLocalRelease` and installed into its own npm prefix. Each side's project is created once
//   before any measurement; every run restores a never-started copy of it.
//
// Preparation (checkouts, release builds, prefix installs, project creation) runs for both sides
// concurrently and before any measurement; `buildLocalRelease` itself serializes the two builds.
//
// Writes `<out>/results.json` (per-run values, medians, spreads, host samples, verdict) and
// `<out>/results.md`; installed milestone reports go to `<out>/sixty/`. Verdicts: `invalid` (a run
// failed), `contaminated` (a run's host sample exceeded `--max-busy`), `regression`, `pass`.
// Exit code: 0 pass; 1 any other verdict; 2 usage error (bad arguments); 3 the gate itself failed
// before a verdict (checkout, install, release build or IO). Temporary work and project
// directories are removed on every exit path.
//
// The host must be otherwise idle. Before each measured process the gate needs a one-second
// whole-host CPU busy sample from /proc/stat at most `--max-busy` percent of all CPUs; the sample
// taken right after the previous process serves when it qualifies, otherwise the gate samples
// again every 10 s for up to `--idle-wait-min` minutes. It samples again after the process exits.
// Runs whose before or after sample exceeds the bound are contaminated, and any contaminated
// measured run makes the verdict `contaminated`: it never passes. The wait gives up after
// `--idle-wait-min` and measures anyway, so a host that stays busy ends in that verdict. One-minute
// load averages are recorded as well, but they lag and include the gate's own previous process.
import { execFile as execFileCallback, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  availableParallelism,
  cpus,
  loadavg,
  platform,
  release as osRelease,
  tmpdir,
  totalmem,
} from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(SCRIPT_DIR, "..");
const BENCH = join(SCRIPT_DIR, "nf-perf-compare-cases.mjs");
const MILESTONE_RUNNER = join(
  REPO,
  "docs/receipts/preparation-performance/edit-milestones-2026-09-13/probes/run.mjs",
);
const MILESTONE_OBSERVER = join(dirname(MILESTONE_RUNNER), "observer.mjs");
const execFile = promisify(execFileCallback);

export const GROUPS = Object.freeze({
  micro: Object.freeze(["normalize", "hash", "validateNode", "codec", "print"]),
  interp: Object.freeze(["interp-strict", "interp-relaxed"]),
  sixty: Object.freeze(["sixty-fresh", "sixty-restart", "sixty-first-edit", "sixty-steady-edit"]),
});
export const SIDES = Object.freeze(["base", "head"]);
/** Measured runs per group: the fewest even counts whose worst A/A difference stays at about 3% or less (README, 2026-10-06). */
export const DEFAULT_RUNS = Object.freeze({ micro: 6, interp: 6, sixty: 4 });

export const USAGE = `Usage: node scripts/nf-perf-compare.mjs [options]

  --base <rev>             base revision (default: git merge-base main HEAD)
  --head <rev>             head revision (default: HEAD)
  --cases <groups>         comma list of micro, interp, sixty (default: all three)
  --runs <n | group=n,...> measured base/head run pairs per case group (default:
                           micro=${DEFAULT_RUNS.micro},interp=${DEFAULT_RUNS.interp},sixty=${DEFAULT_RUNS.sixty}). A bare number sets every
                           group; group=n sets only the named groups.
  --warmup-runs <n>        discarded run pairs before the measured ones, per group (default: 0)
  --threshold <pct>        a head median more than this percent above the base median is a
                           regression (default: 5)
  --max-busy <pct>         host CPU busy bound for the one-second samples before and after each
                           measured process (default: 10)
  --idle-wait-min <min>    wait cap per measured process, in minutes, not a duration: before each
                           process the gate waits at most this long for a sample at or below
                           --max-busy, then measures anyway and the run counts as contaminated.
                           A quiet host waits 0 minutes. 0 never waits. (default: 20)
  --iteration-scale <s>    multiplies the bench's inner iterations per case (default: 1)
  --out <dir>              results directory (default: .karst/nf-perf-compare/<run-id>)
  --work <dir>             keep and reuse checkouts, release receipts and npm prefixes
                           (default: a temporary directory removed on exit)
  --help                   print this text
`;

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (sorted.length === 0) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Side order for run `index` (negative indexes are warmup runs): AB, BA, AB, ... */
export function runOrder(index) {
  return Math.abs(index) % 2 === 0 ? ["base", "head"] : ["head", "base"];
}

const percent = (value, reference) => (reference === 0 ? null : (value / reference) * 100);

function spread(values) {
  const center = median(values);
  if (center === null) return { rangePct: null, madPct: null };
  return {
    rangePct: percent(Math.max(...values) - Math.min(...values), center),
    madPct: percent(median(values.map((value) => Math.abs(value - center))), center),
  };
}

const medianDiffPct = (baseValues, headValues) => {
  const baseMedian = median(baseValues);
  const headMedian = median(headValues);
  return baseMedian === null || headMedian === null
    ? null
    : percent(headMedian - baseMedian, baseMedian);
};

/**
 * Noise reference for one case: the 95th percentile of |median difference| over every way of
 * swapping base and head within the same runs (all 2^n for n <= 12 runs, else 4096 seeded
 * draws). If base and head do not differ, the observed difference is one of these, so an A/A
 * run reads its noise from it and an A/B difference below it is within noise. Diagnostic only.
 */
export function swapNoiseP95Pct(pairs) {
  const n = pairs.length;
  if (n === 0) return null;
  const draws = n <= 12 ? 2 ** n : 4096;
  let seed = 0x2545f491;
  const nextBits = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const diffs = [];
  for (let draw = 0; draw < draws; draw++) {
    const mask = n <= 12 ? draw : nextBits();
    const base = [];
    const head = [];
    for (let i = 0; i < n; i++) {
      const swapped = ((mask >>> (i % 32)) & 1) === 1;
      base.push(swapped ? pairs[i][1] : pairs[i][0]);
      head.push(swapped ? pairs[i][0] : pairs[i][1]);
    }
    diffs.push(Math.abs(medianDiffPct(base, head)));
  }
  diffs.sort((left, right) => left - right);
  return diffs[Math.min(diffs.length - 1, Math.ceil(0.95 * diffs.length) - 1)];
}

/**
 * Compare one case's measured values. `diffPct` (head median against base median) is the gated
 * quantity. With `pairs` ([base, head] of the same run), also reports the median of per-run
 * ratios and the swap noise reference.
 */
export function summarizeCase(name, baseValues, headValues, threshold, pairs = []) {
  const baseMedian = median(baseValues);
  const headMedian = median(headValues);
  const diffPct = medianDiffPct(baseValues, headValues);
  return {
    case: name,
    runs: Math.min(baseValues.length, headValues.length),
    baseMedianMs: baseMedian,
    headMedianMs: headMedian,
    diffPct,
    baseSpread: spread(baseValues),
    headSpread: spread(headValues),
    pairedDiffPct: pairs.length
      ? median(pairs.map(([base, head]) => percent(head - base, base)))
      : null,
    swapNoiseP95Pct: swapNoiseP95Pct(pairs),
    regression: diffPct === null || diffPct > threshold,
  };
}

/** The four gated values of one installed milestone report, or the reason it is invalid. */
export function sixtyFileValues(report) {
  const phase = (name) => report?.phases?.find((row) => row.name === name);
  if (report?.exitCode !== 0)
    return { invalid: `runner exit ${report?.exitCode} ${JSON.stringify(report?.error ?? null)}` };
  for (const name of ["initial", "restart"]) {
    if (phase(name)?.authoringReady?.state !== "ready")
      return { invalid: `${name} authoring readiness ${phase(name)?.authoringReady?.state}` };
  }
  const steady = (report.phases ?? [])
    .filter((row) => row.name.startsWith("steady-edit-"))
    .map((row) => row.milestonesMs?.serving);
  const values = {
    "sixty-fresh": phase("initial")?.milestonesMs?.serving,
    "sixty-restart": phase("restart")?.milestonesMs?.serving,
    "sixty-first-edit": phase("first-edit-after-restart")?.milestonesMs?.serving,
    "sixty-steady-edit":
      steady.length === 3 && steady.every(Number.isFinite) ? median(steady) : undefined,
  };
  for (const [name, value] of Object.entries(values)) {
    if (!Number.isFinite(value)) return { invalid: `${name} has no serving milestone` };
  }
  return { values };
}

/** Medians, spreads and the verdict over every measured (non-warmup) run. */
export function summarizeRuns(runs, { groups, threshold, maxBusy }) {
  const measured = runs.filter((run) => !run.warmup);
  const cases = [];
  for (const group of groups) {
    for (const name of GROUPS[group]) {
      const rows = (side) =>
        measured.filter((run) => run.group === group && run.side === side && run.values);
      const values = (side) => rows(side).map((run) => run.values[name]);
      const pairs = rows("base").flatMap((base) => {
        const head = rows("head").find((run) => run.run === base.run);
        return head === undefined ? [] : [[base.values[name], head.values[name]]];
      });
      cases.push(summarizeCase(name, values("base"), values("head"), threshold, pairs));
    }
  }
  const invalidRuns = runs
    .filter((run) => run.invalid !== undefined)
    .map((run) => ({ group: run.group, run: run.run, side: run.side, invalid: run.invalid }));
  const loads = measured
    .flatMap((run) => [run.load1Before, run.load1After])
    .filter(Number.isFinite);
  const maxLoad1 = loads.length ? Math.max(...loads) : null;
  const busy = measured
    .flatMap((run) => [run.busyBeforePct, run.busyAfterPct])
    .filter(Number.isFinite);
  const contaminatedRuns = measured
    .filter((run) =>
      [run.busyBeforePct, run.busyAfterPct].some(
        (value) => Number.isFinite(value) && value > maxBusy,
      ),
    )
    .map((run) => ({
      group: run.group,
      run: run.run,
      side: run.side,
      busyBeforePct: run.busyBeforePct,
      busyAfterPct: run.busyAfterPct,
    }));
  const regressions = cases.filter((row) => row.regression).map((row) => row.case);
  return {
    cases,
    invalidRuns,
    regressions,
    maxLoad1,
    maxBusyPct: busy.length ? Math.max(...busy) : null,
    measuredRuns: measured.length,
    contaminatedRuns,
    verdict:
      invalidRuns.length > 0
        ? "invalid"
        : contaminatedRuns.length > 0
          ? "contaminated"
          : regressions.length > 0
            ? "regression"
            : "pass",
  };
}

const fixed = (value, digits = 1) =>
  value === null || value === undefined ? "n/a" : value.toFixed(digits);
const signed = (value) =>
  value === null || value === undefined ? "n/a" : `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;

export function renderMarkdown(result) {
  const { summary } = result;
  const lines = [
    `# NF perf comparison: ${summary.verdict}`,
    "",
    `Base \`${result.base.commit}\` (${result.base.rev}); head \`${result.head.commit}\` (${result.head.rev}).`,
    `Measured runs per case: ${Object.entries(result.runs)
      .map(([group, runs]) => `${group} ${runs}`)
      .join(", ")}; ` +
      `${result.warmupRuns} warmup run(s) per group; alternating order; threshold +${result.threshold}%.`,
    `Host: ${result.host.cpuModel}, ${result.host.parallelism} CPUs, Node ${result.host.node}. ` +
      `Load average (1 min) at start ${fixed(result.loadAverageAtStart[0], 2)}, at end ${fixed(result.loadAverageAtEnd?.[0], 2)}, ` +
      `highest per-run ${fixed(summary.maxLoad1, 2)}.`,
    `Host CPU busy outside measured processes: highest sample ${fixed(summary.maxBusyPct)}% (bound ${result.maxBusy}%); ` +
      `${summary.contaminatedRuns.length} of ${summary.measuredRuns} measured processes above the bound` +
      `${summary.contaminatedRuns.length > 0 ? ": CONTAMINATED" : ""}.`,
    "Diff % is gated. Paired diff % is the median per-run ratio; swap noise p95 % is the 95th percentile of |Diff %| " +
      "over all base/head swaps within runs (the A/A noise reference). Both are diagnostics.",
    "",
    "| Case | Runs | Median base (ms) | Median head (ms) | Diff % | Paired diff % | Swap noise p95 % | Base range % / MAD % | Head range % / MAD % | Result |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ...summary.cases.map(
      (row) =>
        `| ${row.case} | ${row.runs} | ${fixed(row.baseMedianMs, 2)} | ${fixed(row.headMedianMs, 2)} | ` +
        `${signed(row.diffPct)} | ${signed(row.pairedDiffPct)} | ${fixed(row.swapNoiseP95Pct, 2)} | ` +
        `${fixed(row.baseSpread.rangePct)} / ${fixed(row.baseSpread.madPct)} | ` +
        `${fixed(row.headSpread.rangePct)} / ${fixed(row.headSpread.madPct)} | ${row.regression ? "REGRESSION" : "ok"} |`,
    ),
  ];
  if (summary.invalidRuns.length > 0) {
    lines.push(
      "",
      "Invalid runs:",
      ...summary.invalidRuns.map(
        (run) => `- ${run.group} run ${run.run} ${run.side}: ${run.invalid}`,
      ),
    );
  }
  if (result.reported !== undefined && Object.keys(result.reported).length > 0) {
    lines.push(
      "",
      "Reported, not gated:",
      ...SIDES.map((side) => `- ${side}: ${JSON.stringify(result.reported[side] ?? null)}`),
    );
  }
  return `${lines.join("\n")}\n`;
}

export class UsageError extends Error {}

function parseRuns(value, runs) {
  if (!value.includes("="))
    return Object.fromEntries(Object.keys(GROUPS).map((group) => [group, Number(value)]));
  const parsed = { ...runs };
  for (const entry of value.split(",")) {
    const [group, count] = entry.split("=");
    if (!Object.hasOwn(GROUPS, group))
      throw new UsageError(
        `unknown case group ${group} in --runs; expected micro, interp or sixty`,
      );
    parsed[group] = Number(count);
  }
  return parsed;
}

export function parseGateArgs(argv) {
  const options = {
    base: undefined,
    head: "HEAD",
    cases: ["micro", "interp", "sixty"],
    runs: { ...DEFAULT_RUNS },
    warmupRuns: 0,
    threshold: 5,
    out: undefined,
    work: undefined,
    maxBusy: 10,
    idleWaitMin: 20,
    iterationScale: 1,
    help: false,
  };
  const numeric = new Map([
    ["--warmup-runs", "warmupRuns"],
    ["--threshold", "threshold"],
    ["--max-busy", "maxBusy"],
    ["--idle-wait-min", "idleWaitMin"],
    ["--iteration-scale", "iterationScale"],
  ]);
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (flag === "--help") {
      options.help = true;
      i -= 1;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === "--base") options.base = value;
    else if (flag === "--head") options.head = value;
    else if (flag === "--cases") options.cases = value.split(",");
    else if (flag === "--runs") options.runs = parseRuns(value, options.runs);
    else if (flag === "--out") options.out = resolve(value);
    else if (flag === "--work") options.work = resolve(value);
    else if (numeric.has(flag)) options[numeric.get(flag)] = Number(value);
    else throw new UsageError(`unknown argument ${flag}`);
  }
  for (const group of options.cases) {
    if (!Object.hasOwn(GROUPS, group))
      throw new UsageError(`unknown case group ${group}; expected micro, interp or sixty`);
  }
  options.cases = Object.keys(GROUPS).filter((group) => options.cases.includes(group));
  if (!Object.values(options.runs).every((runs) => Number.isSafeInteger(runs) && runs >= 1))
    throw new UsageError("runs must be an integer >= 1");
  if (!Number.isSafeInteger(options.warmupRuns) || options.warmupRuns < 0)
    throw new UsageError("warmup-runs must be an integer >= 0");
  if (!Number.isFinite(options.iterationScale) || options.iterationScale <= 0)
    throw new UsageError("iteration-scale must be > 0");
  if (!Number.isFinite(options.threshold) || options.threshold <= 0)
    throw new UsageError("threshold must be > 0");
  if (!Number.isFinite(options.maxBusy) || options.maxBusy <= 0)
    throw new UsageError("max-busy must be > 0");
  if (!Number.isFinite(options.idleWaitMin) || options.idleWaitMin < 0)
    throw new UsageError("idle-wait-min must be >= 0");
  return options;
}

// ---------------------------------------------------------------------------------------------
// Side preparation and measurement (not exercised by the self-test).

function cpuTimes() {
  try {
    const fields = readFileSync("/proc/stat", "utf8")
      .split("\n", 1)[0]
      .trim()
      .split(/\s+/u)
      .slice(1)
      .map(Number);
    // user nice system idle iowait irq softirq steal: idle time is idle + iowait.
    const total = fields.slice(0, 8).reduce((sum, value) => sum + value, 0);
    return { total, idle: fields[3] + fields[4] };
  } catch {
    return null;
  }
}

/** Whole-host CPU busy percent over `ms`, or null where /proc/stat is unavailable. */
async function hostBusyPct(ms = 1000) {
  const before = cpuTimes();
  if (before === null) return null;
  await delay(ms);
  const after = cpuTimes();
  const total = after.total - before.total;
  return total <= 0 ? null : (1 - (after.idle - before.idle) / total) * 100;
}

/**
 * The before sample of the next measured process. The sample taken right after the previous
 * process covers the same second, so it serves when it is within the bound; otherwise the gate
 * samples again and waits.
 */
export function reusableBusySample(previousAfterPct, maxBusy) {
  return Number.isFinite(previousAfterPct) && previousAfterPct <= maxBusy
    ? previousAfterPct
    : undefined;
}

/** Wait until the host is quiet, up to `idleWaitMin` minutes; returns the last sample and the wait. */
async function waitForQuietHost(options, log, previousAfterPct) {
  const reused = reusableBusySample(previousAfterPct, options.maxBusy);
  if (reused !== undefined) return { busy: reused, waitedMs: 0 };
  const started = performance.now();
  for (;;) {
    const busy = await hostBusyPct();
    const waitedMs = performance.now() - started;
    if (busy === null || busy <= options.maxBusy || waitedMs >= options.idleWaitMin * 60_000)
      return { busy, waitedMs };
    if (waitedMs < 1500) log(`host busy ${busy.toFixed(1)}%, waiting for <= ${options.maxBusy}%`);
    await delay(9_000);
  }
}

const git = (...args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function childEnv() {
  const env = { ...process.env, NO_COLOR: "1" };
  for (const name of Object.keys(env)) {
    if (
      /^WATCHMAN(?:_|$)/iu.test(name) ||
      ["NODE_OPTIONS", "NODE_PATH", "FORCE_COLOR"].includes(name)
    )
      delete env[name];
  }
  return env;
}

async function prepareCheckout(work, side, commit, log) {
  const checkout = join(work, `checkout-${side}`);
  if (existsSync(checkout)) {
    const present = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: checkout,
      encoding: "utf8",
    }).trim();
    if (present !== commit)
      throw new Error(`${checkout} holds ${present}, not ${commit}; use a new --work`);
    log(`reuse checkout ${side} ${commit}`);
    return checkout;
  }
  const { prepareSelectedCommitCheckout } = await import(
    pathToFileURL(join(REPO, "packages/karst/scripts/setup-local-release.mjs")).href
  );
  log(`checkout ${side} ${commit}`);
  await prepareSelectedCommitCheckout({ checkout, commit });
  return checkout;
}

async function prepareRelease(work, commit, log) {
  const receipt = join(work, `release-${commit.slice(0, 12)}.json`);
  if (existsSync(receipt)) {
    log(`reuse release ${commit}`);
    return receipt;
  }
  const { buildLocalRelease, npmGlobalReleaseInstallArguments } = await import(
    pathToFileURL(join(REPO, "packages/karst/scripts/setup-local-release.mjs")).href
  );
  log(`build release ${commit}`);
  const built = await buildLocalRelease({ commit });
  log(`install release ${commit}`);
  const prefix = join(work, `prefix-${commit.slice(0, 12)}`);
  mkdirSync(prefix, { recursive: true });
  await execFile("npm", [...npmGlobalReleaseInstallArguments(built), "--prefix", prefix], {
    env: childEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  const bootstrap = join(prefix, "bin/karst");
  const version = (
    await execFile(bootstrap, ["create", "--version"], { encoding: "utf8", env: childEnv() })
  ).stdout.trim();
  if (version !== built.version) throw new Error(`installed ${version}, expected ${built.version}`);
  writeFileSync(
    receipt,
    `${JSON.stringify({ version: built.version, integrity: built.integrity, bootstrap }, null, 2)}\n`,
  );
  return receipt;
}

/**
 * Create the side's 60-file project once, as the milestone runner would, and keep it never started
 * as `<scratch>/pristine`; every measured run restores `<scratch>/app` from it
 * (KARST_MILESTONE_TEMPLATE_SCRATCH). The scratch stays in the temporary directory, like the
 * runner's own, so the project's socket paths keep the same length and location.
 */
async function prepareSixtyProject(receipt, side, scratches, log) {
  const { bootstrap } = JSON.parse(readFileSync(receipt, "utf8"));
  const scratch = mkdtempSync(join(tmpdir(), "karst-edit-milestones-"));
  scratches.push(scratch);
  log(`create sixty project ${side} in ${scratch}`);
  await execFile(bootstrap, ["create", "app"], {
    cwd: scratch,
    env: childEnv(),
    timeout: 180_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  renameSync(join(scratch, "app"), join(scratch, "pristine"));
  return scratch;
}

function measureBenchGroup(group, checkout, options) {
  const tsx = import.meta.resolve("tsx");
  const stdout = execFileSync(
    process.execPath,
    [
      "--expose-gc",
      "--import",
      tsx,
      BENCH,
      "--root",
      checkout,
      "--group",
      group,
      "--scale",
      String(options.iterationScale),
    ],
    {
      cwd: checkout,
      env: childEnv(),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 600_000,
    },
  );
  const output = JSON.parse(stdout.trim().split("\n").at(-1));
  return {
    values: Object.fromEntries(
      Object.entries(output.cases).map(([name, row]) => [name, row.medianMs]),
    ),
    detail: output.cases,
    reported: output.reported,
  };
}

function measureSixty(target, output) {
  try {
    execFileSync(
      process.execPath,
      [MILESTONE_RUNNER, target.receipt, output, "events", "csr", "panels"],
      {
        cwd: REPO,
        stdio: "ignore",
        timeout: 900_000,
        env: {
          ...childEnv(),
          KARST_MILESTONE_TEMPLATE_SCRATCH: target.sixtyScratch,
          KARST_MILESTONE_RELEASE_IPC: "1",
        },
      },
    );
  } catch {
    // The report records the failure; a missing report is handled below.
  } finally {
    // The run's project state (about 50 MB besides hard-linked node_modules) is not kept.
    rmSync(join(target.sixtyScratch, "app"), { recursive: true, force: true });
  }
  let report;
  try {
    report = JSON.parse(readFileSync(output, "utf8"));
  } catch (error) {
    return { invalid: `no report: ${error.message}` };
  }
  return { ...sixtyFileValues(report), report: output };
}

async function main(options) {
  const startedAt = new Date();
  const runId = startedAt.toISOString().replace(/[^0-9TZ]/gu, "");
  const base = {
    rev: options.base ?? "merge-base main HEAD",
    commit:
      options.base === undefined
        ? git("merge-base", "main", "HEAD")
        : git("rev-parse", `${options.base}^{commit}`),
  };
  const head = { rev: options.head, commit: git("rev-parse", `${options.head}^{commit}`) };
  const out = options.out ?? join(REPO, ".karst/nf-perf-compare", runId);
  const work = options.work ?? mkdtempSync(join(tmpdir(), "karst-nf-perf-compare-"));
  const scratches = [];
  try {
    await measureAll(options, { startedAt, runId, base, head, out, work, scratches });
  } finally {
    if (options.work === undefined) rmSync(work, { recursive: true, force: true });
    for (const scratch of scratches) rmSync(scratch, { recursive: true, force: true });
  }
}

async function measureAll(options, { startedAt, base, head, out, work, scratches }) {
  mkdirSync(out, { recursive: true });
  mkdirSync(work, { recursive: true });
  if (options.cases.includes("sixty")) mkdirSync(join(out, "sixty"), { recursive: true });
  const logPath = join(out, "gate.log");
  const log = (line) => {
    const text = `${new Date().toISOString()} ${line}`;
    writeFileSync(logPath, `${text}\n`, { flag: "a" });
    process.stderr.write(`${text}\n`);
  };
  const result = {
    schema: "karst.nf-perf-compare.v1",
    startedAt: startedAt.toISOString(),
    base,
    head,
    gateCheckout: {
      root: REPO,
      head: git("rev-parse", "HEAD"),
      benchSha256: sha256File(BENCH),
      gateSha256: sha256File(fileURLToPath(import.meta.url)),
      milestoneRunnerSha256: sha256File(MILESTONE_RUNNER),
      milestoneObserverSha256: sha256File(MILESTONE_OBSERVER),
    },
    cases: options.cases,
    runs: Object.fromEntries(options.cases.map((group) => [group, options.runs[group]])),
    warmupRuns: options.warmupRuns,
    threshold: options.threshold,
    maxBusy: options.maxBusy,
    idleWaitMin: options.idleWaitMin,
    iterationScale: options.iterationScale,
    host: {
      cpuModel: cpus()[0]?.model ?? "unknown",
      parallelism: availableParallelism(),
      totalMemoryBytes: totalmem(),
      platform: platform(),
      osRelease: osRelease(),
      node: process.version,
    },
    work,
    loadAverageAtStart: loadavg(),
    runRecords: [],
  };
  const save = () =>
    writeFileSync(join(out, "results.json"), `${JSON.stringify(result, null, 2)}\n`);
  log(
    `base ${base.commit} head ${head.commit} cases ${options.cases.join(",")} runs ${JSON.stringify(result.runs)} out ${out} work ${work}`,
  );
  save();

  // Nothing is measured during preparation, so both sides prepare concurrently. Equal commits
  // (an A/A run) share one release and prefix.
  const preparedAt = performance.now();
  const releases = new Map();
  const release = (commit) => {
    if (!releases.has(commit)) releases.set(commit, prepareRelease(work, commit, log));
    return releases.get(commit);
  };
  const prepareSide = async (side, commit) => {
    const target = {};
    if (options.cases.includes("micro") || options.cases.includes("interp"))
      target.checkout = await prepareCheckout(work, side, commit, log);
    if (options.cases.includes("sixty")) {
      target.receipt = await release(commit);
      target.sixtyScratch = await prepareSixtyProject(target.receipt, side, scratches, log);
    }
    return target;
  };
  // Settle both sides before failing, so cleanup never races a side still preparing.
  const prepared = await Promise.allSettled([
    prepareSide("base", base.commit),
    prepareSide("head", head.commit),
  ]);
  const failed = prepared.find((outcome) => outcome.status === "rejected");
  if (failed !== undefined) throw failed.reason;
  const targets = { base: prepared[0].value, head: prepared[1].value };
  result.preparationMs = performance.now() - preparedAt;
  log(`prepared in ${(result.preparationMs / 1000).toFixed(1)} s`);
  result.reported = {};
  let previousAfterPct;
  for (const group of options.cases) {
    for (let index = -options.warmupRuns; index < options.runs[group]; index++) {
      for (const side of runOrder(index)) {
        const quiet = await waitForQuietHost(options, log, previousAfterPct);
        const load1Before = loadavg()[0];
        const started = performance.now();
        let measured;
        try {
          measured =
            group === "sixty"
              ? measureSixty(targets[side], join(out, "sixty", `${side}-run${index}.json`))
              : measureBenchGroup(group, targets[side].checkout, options);
        } catch (error) {
          measured = { invalid: String(error.message ?? error).slice(0, 2000) };
        }
        const durationMs = performance.now() - started;
        const load1After = loadavg()[0];
        previousAfterPct = await hostBusyPct();
        const record = {
          group,
          run: index,
          side,
          warmup: index < 0,
          durationMs,
          load1Before,
          load1After,
          busyBeforePct: quiet.busy,
          idleWaitMs: quiet.waitedMs,
          busyAfterPct: previousAfterPct,
          ...measured,
        };
        if (group === "micro" && measured.reported !== undefined)
          result.reported[side] ??= measured.reported;
        delete record.reported;
        result.runRecords.push(record);
        log(
          `${group} run ${index} ${side} ${record.invalid ?? JSON.stringify(record.values)} busy ${record.busyBeforePct?.toFixed(1)}/${record.busyAfterPct?.toFixed(1)}%`,
        );
        save();
      }
    }
  }
  result.finishedAt = new Date().toISOString();
  result.loadAverageAtEnd = loadavg();
  result.summary = summarizeRuns(result.runRecords, {
    groups: options.cases,
    threshold: options.threshold,
    maxBusy: options.maxBusy,
  });
  save();
  writeFileSync(join(out, "results.md"), renderMarkdown(result));
  log(`verdict ${result.summary.verdict} ${join(out, "results.json")}`);
  process.exitCode = result.summary.verdict === "pass" ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseGateArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`nf-perf-compare: ${error.message}\n`);
    process.exitCode = error instanceof UsageError ? 2 : 3;
  }
  if (options === undefined) process.stderr.write(USAGE);
  else if (options.help) process.stdout.write(USAGE);
  else {
    main(options).catch((error) => {
      process.stderr.write(`nf-perf-compare: ${error.stack ?? error}\n`);
      process.exitCode = 3;
    });
  }
}
