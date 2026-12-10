#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(SCRIPT_DIR, "..");
const SCRIPT_REPORT_PATH = join(REPO, ".vitest-reports", "test-scripts.json");
const RUNNER_SELF_TEST = "scripts/run-script-tests.test.mjs";

/** Default pool width. Matches the test-lane 50% posture on the 8-core reference host. */
export const DEFAULT_SCRIPT_TEST_CONCURRENCY = 4;

/** Keep broad scanners away from ordinary tests, which can create and remove live mutation files. */
const HEAVY_SCRIPT_TESTS = new Set([
  "scripts/lint-typecheck-coverage.test.mjs",
  "scripts/solid-kernel-vendor.test.mjs",
  // The prose census fails closed if rg races guidance mutation-file removal.
  "scripts/test-select.test.mjs",
]);
const MAX_HEAVY_SCRIPT_TEST_CONCURRENCY = 2;

/**
 * How many script self-tests run at once.
 *
 * Unset: min(4, CPUs). `KARST_SCRIPT_TEST_CONCURRENCY` is an explicit override (integer ≥ 1)
 * so a fixture can force serial order and an operator can raise the cap. Invalid values refuse —
 * a silent fallback to 1 would hide a typo as a serial run.
 */
export function scriptTestConcurrency(env = process.env, parallelism = availableParallelism()) {
  const raw = env.KARST_SCRIPT_TEST_CONCURRENCY;
  if (raw !== undefined && raw !== "") {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(
        `KARST_SCRIPT_TEST_CONCURRENCY must be an integer >= 1; got ${JSON.stringify(raw)}`,
      );
    }
    return parsed;
  }
  const cpus = Number(parallelism);
  if (!Number.isFinite(cpus) || cpus < 1) return 1;
  return Math.min(DEFAULT_SCRIPT_TEST_CONCURRENCY, Math.floor(cpus));
}

/** The trees whose `**\/*.test.mjs` self-tests the runner also runs (`listScriptTests`). */
const NESTED_TEST_ROOTS = ["deploy", "tools"];

/**
 * Repo-relative paths of `node:test`/plain-node self-tests outside the Vitest lanes: every
 * `scripts/*.test.mjs`, and every `tools/**\/*.test.mjs` and `deploy/**\/*.test.mjs` outside
 * `node_modules` (neither tree is a workspace package, so no other lane reaches them).
 */
function listScriptTests(repo) {
  const isTest = (entry) =>
    (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".test.mjs");
  const scripts = readdirSync(join(repo, "scripts"), { withFileTypes: true })
    .filter(isTest)
    .map((entry) => `scripts/${entry.name}`);
  const nested = NESTED_TEST_ROOTS.flatMap((root) => {
    try {
      return readdirSync(join(repo, root), { withFileTypes: true, recursive: true })
        .filter(isTest)
        .map((entry) => relative(repo, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
        .filter((path) => !path.split("/").includes("node_modules"));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      return [];
    }
  });
  return [...scripts, ...nested].sort();
}

const normalizeRepoPath = (path) => String(path).replaceAll("\\", "/").replace(/^\.\//, "");

/**
 * Every script and tool source that can participate in the small reverse dependency walk: root
 * scripts, and the files of each tool directory that holds a self-test.
 */
function readScriptSources(repo = REPO) {
  const isSource = (entry) =>
    (entry.isFile() || entry.isSymbolicLink()) && /\.(?:[cm]?[jt]s|json)$/.test(entry.name);
  const read = (dir) =>
    readdirSync(join(repo, dir), { withFileTypes: true })
      .filter(isSource)
      .map((entry) => [`${dir}/${entry.name}`, readFileSync(join(repo, dir, entry.name), "utf8")]);
  const toolDirs = [
    ...new Set(
      listScriptTests(repo)
        .filter((path) => !path.startsWith("scripts/"))
        .map((path) => posix.dirname(path)),
    ),
  ];
  return Object.fromEntries([read("scripts"), ...toolDirs.map(read)].flat());
}

function sourceNamesPath(source, path, sourcePath) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (source.includes(path)) return true;
  // Root inputs are commonly spelled as `join(REPO, "package.json")`, and scripts and tools import
  // siblings as `./foo.mjs`. A package's `src/index.ts` may only match by full path: basename
  // matching there selected almost every script test for unrelated product changes.
  return (
    (!path.includes("/") || posix.dirname(path) === posix.dirname(sourcePath)) &&
    source.includes(base)
  );
}

/**
 * Select script self-tests through a conservative textual reverse dependency closure.
 *
 * Root scripts use explicit relative imports and explicit file inputs. Matching both the
 * repository path and basename covers those forms without pretending to model JavaScript. A false
 * positive costs one small self-test; a missed dependent would make the subset dishonest. The full
 * `pnpm test:scripts` lane remains the integration authority.
 */
export function selectScriptTests(changed, sources) {
  const normalized = [...new Set(changed.map(normalizeRepoPath).filter(Boolean))];
  const entries = Object.entries(sources).map(([path, source]) => [
    normalizeRepoPath(path),
    source,
  ]);
  const sourcePaths = new Set(entries.map(([path]) => path));
  const affected = new Set();

  for (const path of normalized) {
    if (sourcePaths.has(path)) affected.add(path);
  }
  for (const [path, source] of entries) {
    if (normalized.some((changedPath) => sourceNamesPath(source, changedPath, path)))
      affected.add(path);
  }

  let moved = true;
  while (moved) {
    moved = false;
    for (const [path, source] of entries) {
      if (affected.has(path)) continue;
      if (![...affected].some((dependency) => sourceNamesPath(source, dependency, path))) continue;
      affected.add(path);
      moved = true;
    }
  }

  return [...affected].filter((path) => path.endsWith(".test.mjs")).sort();
}

export function scriptTestReport({
  results,
  inventory,
  subset,
  preRun = [],
  changed,
  startedAt,
  finishedAt,
  concurrency,
}) {
  return {
    schema: "karst.script-test-costs.v2",
    scope: subset ? "subset" : preRun.length > 0 ? "post-bootstrap" : "full",
    wallMs: Math.max(0, finishedAt - startedAt),
    concurrency,
    inventoryFiles: inventory.length,
    selectedFiles: results.length,
    preRunFiles: [...preRun],
    changed: [...new Set(changed.map(normalizeRepoPath).filter(Boolean))].sort(),
    testResults: results.map((result) => ({
      name: result.file,
      status: result.status === 0 && result.signal == null ? "passed" : "failed",
      elapsedMs: result.elapsedMs,
      startedOffsetMs: Math.max(0, result.startedAt - startedAt),
      endedOffsetMs: Math.max(0, result.finishedAt - startedAt),
      worker: result.worker,
      signal: result.signal,
    })),
  };
}

/** Prior child durations are scheduling hints only; malformed or stale reports have no authority. */
export function scriptTestDurationHints(report) {
  const hints = new Map();
  if (report?.schema !== "karst.script-test-costs.v2" || !Array.isArray(report.testResults)) {
    return hints;
  }
  for (const result of report.testResults) {
    const match = /^((?:scripts\/[^/]+|(?:tools|deploy)\/.+)\.test\.mjs)$/.exec(
      String(result.name),
    );
    const elapsedMs = Number(result.elapsedMs);
    if (match && Number.isFinite(elapsedMs) && elapsedMs >= 0) hints.set(match[1], elapsedMs);
  }
  return hints;
}

export function orderScriptTests(files, durationHints = new Map()) {
  return files
    .map((file, index) => ({ file, index, durationMs: durationHints.get(file) }))
    .sort((left, right) => {
      const leftKnown = Number.isFinite(left.durationMs);
      const rightKnown = Number.isFinite(right.durationMs);
      if (leftKnown !== rightKnown) return leftKnown ? 1 : -1;
      if (leftKnown && left.durationMs !== right.durationMs)
        return right.durationMs - left.durationMs;
      return left.index - right.index;
    });
}

function readScriptTestDurationHints() {
  try {
    return scriptTestDurationHints(JSON.parse(readFileSync(SCRIPT_REPORT_PATH, "utf8")));
  } catch {
    return new Map();
  }
}

function writeScriptTestReport(report) {
  mkdirSync(dirname(SCRIPT_REPORT_PATH), { recursive: true });
  writeFileSync(SCRIPT_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function workingTreePaths() {
  const git = (args) =>
    execFileSync("git", args, {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\n")
      .filter(Boolean);
  return [
    ...new Set([
      ...git(["diff", "--cached", "--name-only"]),
      ...git(["ls-files", "--other", "--modified", "--exclude-standard"]),
    ]),
  ].sort();
}

function runOne(repo, file, worker) {
  return new Promise((done) => {
    const startedAt = Date.now();
    const child = spawn(process.execPath, [join(repo, file)], {
      cwd: repo,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      const finishedAt = Date.now();
      done({
        file,
        status: 1,
        signal: null,
        stdout,
        stderr: `${stderr}${error.message}\n`,
        elapsedMs: finishedAt - startedAt,
        startedAt,
        finishedAt,
        worker,
      });
    });
    child.on("close", (status, signal) => {
      const finishedAt = Date.now();
      done({
        file,
        status,
        signal,
        stdout,
        stderr,
        elapsedMs: finishedAt - startedAt,
        startedAt,
        finishedAt,
        worker,
      });
    });
  });
}

/** Collect-all pool: a red file does not skip the rest. Results stay in inventory order. */
export async function runScriptTestPool(
  files,
  { repo, concurrency, onDone, durationHints = new Map() } = {},
) {
  const results = Array.from({ length: files.length });
  const scheduled = orderScriptTests(files, durationHints);
  const ordinary = scheduled.filter(({ file }) => !HEAVY_SCRIPT_TESTS.has(file));
  const heavy = scheduled.filter(({ file }) => HEAVY_SCRIPT_TESTS.has(file));
  const runPool = async (entries, width) => {
    let next = 0;
    const worker = async (workerIndex) => {
      while (true) {
        const scheduledIndex = next;
        next += 1;
        if (scheduledIndex >= entries.length) return;
        const { file, index } = entries[scheduledIndex];
        const result = await runOne(repo, file, workerIndex);
        results[index] = result;
        onDone?.(result);
      }
    };
    await Promise.all(Array.from({ length: width }, (_, workerIndex) => worker(workerIndex)));
  };
  await runPool(ordinary, Math.min(concurrency, ordinary.length));
  // Keep scanner-heavy children away from the ordinary pool, where their subprocess trees amplify
  // load. They use independent throwaway fixtures, so two may overlap instead of paying their
  // entire wall time serially. An explicit concurrency=1 override still forces a serial lane.
  await runPool(heavy, Math.min(concurrency, MAX_HEAVY_SCRIPT_TEST_CONCURRENCY, heavy.length));
  return results;
}

function failedLabel(result) {
  return result.signal == null ? result.file : `${result.file} (signal ${result.signal})`;
}

async function main(args = []) {
  const startedAt = Date.now();
  const inventory = listScriptTests(REPO);
  let tests = inventory;
  let subset = false;
  let preRun = [];
  let changed = [];

  if (args.length === 1 && args[0] === "--after-bootstrap") {
    if (!inventory.includes(RUNNER_SELF_TEST)) {
      console.error(
        `run-script-tests: expected bootstrap ${RUNNER_SELF_TEST} is absent from the inventory.`,
      );
      return 1;
    }
    preRun = [RUNNER_SELF_TEST];
    tests = inventory.filter((file) => file !== RUNNER_SELF_TEST);
    console.log(
      `run-script-tests: AFTER BOOTSTRAP — ${tests.length} of ${inventory.length} ` +
        "self-test file(s) remain; the caller owns the bootstrap verdict",
    );
  } else if (args.length > 0) {
    subset = true;
    if (args.length === 1 && args[0] === "--changed") {
      try {
        changed = workingTreePaths();
      } catch (error) {
        console.error(`run-script-tests: could not read git state (${error.message})`);
        return 2;
      }
    } else if (args[0] === "--files" && args.length > 1) {
      changed = args
        .slice(1)
        .flatMap((arg) => arg.split(","))
        .filter(Boolean);
    } else {
      console.error(
        "usage: node scripts/run-script-tests.mjs [--after-bootstrap | --changed | --files <path>…]",
      );
      return 2;
    }
    const selected = selectScriptTests(changed, readScriptSources());
    tests = selected;
    console.log(
      `run-script-tests: SUBSET — ${tests.length} of ${inventory.length} self-test file(s) selected ` +
        `from ${changed.length} changed path(s)`,
    );
    for (const path of changed.slice(0, 10)) console.log(`  changed: ${path}`);
    if (changed.length > 10) console.log(`  changed: (+${changed.length - 10} more)`);
    if (tests.length === 0) {
      writeScriptTestReport(
        scriptTestReport({
          results: [],
          inventory,
          subset,
          changed,
          startedAt,
          finishedAt: Date.now(),
          concurrency: 0,
        }),
      );
      console.log(
        "run-script-tests: nothing to run. This is not a green script lane; run the owning command " +
          "or `pnpm test:scripts` when whole-lane evidence is required.",
      );
      return 0;
    }
  }

  if (tests.length === 0 && preRun.length === 0) {
    console.error(
      "run-script-tests: script self-test inventory is empty; refusing to report green.",
    );
    return 1;
  }

  if (tests.length === 0) {
    writeScriptTestReport(
      scriptTestReport({
        results: [],
        inventory,
        subset,
        preRun,
        changed,
        startedAt,
        finishedAt: Date.now(),
        concurrency: 0,
      }),
    );
    console.log(
      "run-script-tests: no post-bootstrap files remain; the caller owns the bootstrap verdict.",
    );
    return 0;
  }

  let concurrency;
  try {
    concurrency = scriptTestConcurrency();
  } catch (error) {
    console.error(`run-script-tests: ${error.message}`);
    return 2;
  }

  console.log(`run-script-tests: ${tests.length} file(s), concurrency ${concurrency}`);
  const durationHints = readScriptTestDurationHints();
  const knownDurations = tests.filter((file) => durationHints.has(file)).length;
  if (knownDurations > 0) {
    console.log(
      `run-script-tests: scheduling ${knownDurations} known duration(s) longest-first; ` +
        `${tests.length - knownDurations} unknown file(s) first`,
    );
  }
  const results = await runScriptTestPool(tests, {
    repo: REPO,
    concurrency,
    durationHints,
    onDone: (result) => {
      const elapsed = `${(result.elapsedMs / 1000).toFixed(1)}s`;
      const ok = result.status === 0 && result.signal == null;
      console.log(`run-script-tests: ${ok ? "ok  " : "FAIL"} ${result.file}  ${elapsed}`);
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    },
  });
  writeScriptTestReport(
    scriptTestReport({
      results,
      inventory,
      subset,
      preRun,
      changed,
      startedAt,
      finishedAt: Date.now(),
      concurrency: Math.min(concurrency, tests.length),
    }),
  );
  console.log("run-script-tests: timing report .vitest-reports/test-scripts.json");

  const failed = results
    .filter((result) => result.status !== 0 || result.signal != null)
    .map(failedLabel);

  if (failed.length > 0) {
    console.error(`run-script-tests: failed: ${failed.join(", ")}`);
    return 1;
  }

  console.log(
    subset
      ? `run-script-tests: SUBSET PASSED — ${tests.length} script self-test(s); ${inventory.length - tests.length} not run.`
      : preRun.length > 0
        ? `run-script-tests: ${tests.length} post-bootstrap self-test(s) passed; ` +
          `the caller owns ${preRun.length} bootstrap verdict.`
        : `run-script-tests: ${tests.length} script self-test(s) passed.`,
  );
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
