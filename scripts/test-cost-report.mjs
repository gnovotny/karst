#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(SCRIPT_DIR, "..");
const REPORT_DIR = join(REPO, ".vitest-reports");

function repoPath(path, repo) {
  const normalized = String(path).replaceAll("\\", "/");
  const root = resolve(repo).replaceAll("\\", "/").replace(/\/$/, "");
  if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1);
  for (const prefix of ["packages/", "scripts/", "tools/"]) {
    const at = normalized.indexOf(`/${prefix}`);
    if (at !== -1) return normalized.slice(at + 1);
  }
  return normalized.replace(/^\.\//, "");
}

function ownerOf(path) {
  const parts = path.split("/");
  if (parts[0] === "packages" && parts[1]) return `@karst/${parts[1]}`;
  return parts[0] || "unknown";
}

function descending(left, right, field) {
  return right[field] - left[field] || left.path.localeCompare(right.path);
}

function scriptRunSummary(report, repo, top) {
  const wallMs = report.wallMs;
  const concurrency = report.concurrency;
  if (!Number.isFinite(wallMs) || wallMs < 0)
    throw new Error("script timing report has invalid wallMs");
  if (!Number.isInteger(concurrency) || concurrency < 0) {
    throw new Error("script timing report has invalid concurrency");
  }

  const rows = report.testResults.map((result) => {
    const startedOffsetMs = result.startedOffsetMs;
    const endedOffsetMs = result.endedOffsetMs;
    const worker = result.worker;
    if (
      !Number.isFinite(startedOffsetMs) ||
      !Number.isFinite(endedOffsetMs) ||
      startedOffsetMs < 0 ||
      endedOffsetMs < startedOffsetMs ||
      endedOffsetMs > wallMs
    ) {
      throw new Error(`script timing row ${result.name} has invalid offsets`);
    }
    if (!Number.isInteger(worker) || worker < 0 || worker >= concurrency) {
      throw new Error(`script timing row ${result.name} has invalid worker`);
    }
    return {
      path: repoPath(result.name, repo),
      status: result.status ?? "unknown",
      durationMs: endedOffsetMs - startedOffsetMs,
      startedOffsetMs,
      endedOffsetMs,
      worker,
    };
  });

  if (rows.length === 0) {
    return {
      scope: report.scope,
      wallMs,
      concurrency,
      criticalWorker: null,
      tailPath: null,
      startupMs: wallMs,
      childMs: 0,
      gapMs: 0,
      teardownMs: 0,
      criticalPath: [],
      omittedCriticalFiles: 0,
    };
  }

  const tail = [...rows].sort(
    (left, right) =>
      right.endedOffsetMs - left.endedOffsetMs || left.path.localeCompare(right.path),
  )[0];
  const chain = rows
    .filter((row) => row.worker === tail.worker)
    .sort(
      (left, right) =>
        left.startedOffsetMs - right.startedOffsetMs || left.path.localeCompare(right.path),
    );
  let cursor = chain[0].startedOffsetMs;
  let gapMs = 0;
  let childMs = 0;
  for (const row of chain) {
    if (row.startedOffsetMs < cursor) {
      throw new Error(`script timing worker ${row.worker} overlaps at ${row.path}`);
    }
    gapMs += row.startedOffsetMs - cursor;
    childMs += row.durationMs;
    cursor = row.endedOffsetMs;
  }
  const criticalPath = chain.slice(-top);
  return {
    scope: report.scope,
    wallMs,
    concurrency,
    criticalWorker: tail.worker,
    tailPath: tail.path,
    startupMs: chain[0].startedOffsetMs,
    childMs,
    gapMs,
    teardownMs: wallMs - tail.endedOffsetMs,
    criticalPath,
    omittedCriticalFiles: chain.length - criticalPath.length,
  };
}

export function summarizeTestCosts({
  vitestReports = [],
  scriptReports = [],
  repo = REPO,
  top = 20,
}) {
  if (!Number.isInteger(top) || top < 1)
    throw new Error(`--top must be an integer >= 1; got ${top}`);

  const tests = new Map();
  for (const report of vitestReports) {
    if (!Array.isArray(report?.testResults))
      throw new Error("Vitest report has no testResults array");
    for (const result of report.testResults) {
      const path = repoPath(result.name, repo);
      const start = Number(result.startTime);
      const end = Number(result.endTime);
      const durationMs =
        Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
      const row = {
        path,
        owner: ownerOf(path),
        durationMs,
        cases: Array.isArray(result.assertionResults) ? result.assertionResults.length : 0,
        status: result.status ?? "unknown",
      };
      const previous = tests.get(path);
      if (!previous || row.durationMs > previous.durationMs) tests.set(path, row);
    }
  }

  const scripts = new Map();
  const scriptScopes = new Set();
  const scriptRuns = [];
  for (const report of scriptReports) {
    if (report?.schema !== "karst.script-test-costs.v2" || !Array.isArray(report.testResults)) {
      throw new Error("script timing report is not karst.script-test-costs.v2");
    }
    scriptScopes.add(report.scope);
    scriptRuns.push(scriptRunSummary(report, repo, top));
    for (const result of report.testResults) {
      const path = repoPath(result.name, repo);
      const row = {
        path,
        durationMs: Math.max(0, Number(result.elapsedMs) || 0),
        status: result.status ?? "unknown",
      };
      const previous = scripts.get(path);
      if (!previous || row.durationMs > previous.durationMs) scripts.set(path, row);
    }
  }

  const owners = new Map();
  for (const row of tests.values()) {
    const owner = owners.get(row.owner) ?? { owner: row.owner, files: 0, summedFileMs: 0 };
    owner.files += 1;
    owner.summedFileMs += row.durationMs;
    owners.set(row.owner, owner);
  }

  const testRows = [...tests.values()];
  const scriptRows = [...scripts.values()];
  return {
    totals: {
      testFiles: testRows.length,
      testCases: testRows.reduce((sum, row) => sum + row.cases, 0),
      scriptFiles: scriptRows.length,
      scriptScopes: [...scriptScopes].sort(),
    },
    slowestTests: testRows.sort((a, b) => descending(a, b, "durationMs")).slice(0, top),
    fileCountExposure: [...owners.values()]
      .sort(
        (a, b) =>
          b.files - a.files || b.summedFileMs - a.summedFileMs || a.owner.localeCompare(b.owner),
      )
      .slice(0, top),
    slowestScripts: scriptRows.sort((a, b) => descending(a, b, "durationMs")).slice(0, top),
    scriptRuns,
  };
}

function ms(value) {
  return `${Math.round(value).toString().padStart(7)}ms`;
}

export function formatTestCostSummary(summary) {
  const lines = [
    `test-cost-report: ${summary.totals.testFiles} Vitest file(s), ${summary.totals.testCases} case(s), ` +
      `${summary.totals.scriptFiles} script self-test file(s)`,
  ];
  if (summary.inputs) {
    lines.push(`inputs: ${[...summary.inputs.vitest, ...summary.inputs.scripts].join(", ")}`);
  }
  lines.push("", "slowest test files — measured file wall:");
  if (summary.slowestTests.length === 0) lines.push("  (no Vitest timing report)");
  for (const row of summary.slowestTests) {
    const verdict = row.status === "passed" ? "" : `  ${String(row.status).toUpperCase()}`;
    lines.push(
      `  ${ms(row.durationMs)}  ${String(row.cases).padStart(5)} case(s)  ${row.path}${verdict}`,
    );
  }
  lines.push("", "file-count exposure by owner — import-cost proxy, not measured time:");
  if (summary.fileCountExposure.length === 0) lines.push("  (no Vitest timing report)");
  for (const row of summary.fileCountExposure) {
    lines.push(
      `  ${String(row.files).padStart(5)} file(s)  ${ms(row.summedFileMs)} summed spans  ${row.owner}`,
    );
  }
  lines.push("", "script runner critical path — measured timeline:");
  if (summary.scriptRuns.length === 0) lines.push("  (no script timing report)");
  for (const run of summary.scriptRuns) {
    if (run.tailPath === null) {
      lines.push(`  ${Math.round(run.wallMs)}ms wall · no executed script self-tests`);
      continue;
    }
    lines.push(
      `  ${Math.round(run.wallMs)}ms wall · concurrency ${run.concurrency} · ` +
        `tail ${run.tailPath} on worker ${run.criticalWorker}`,
      `    ${Math.round(run.startupMs)}ms startup + ${Math.round(run.childMs)}ms children + ` +
        `${Math.round(run.gapMs)}ms gaps + ${Math.round(run.teardownMs)}ms teardown`,
    );
    const omitted = run.omittedCriticalFiles > 0 ? `(+${run.omittedCriticalFiles}) → ` : "";
    lines.push(
      `    critical worker: ${omitted}${run.criticalPath
        .map((row) => `${row.path} (${Math.round(row.durationMs)}ms)`)
        .join(" → ")}`,
    );
  }
  const scope =
    summary.totals.scriptScopes.length > 0
      ? ` (${summary.totals.scriptScopes.join("+")} report)`
      : "";
  lines.push("", `slowest script self-tests — measured child wall${scope}:`);
  if (summary.slowestScripts.length === 0) lines.push("  (no script timing report)");
  for (const row of summary.slowestScripts) {
    const verdict = row.status === "passed" ? "" : `  ${String(row.status).toUpperCase()}`;
    lines.push(`  ${ms(row.durationMs)}  ${row.path}${verdict}`);
  }
  return `${lines.join("\n")}\n`;
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${label} ${path}: ${error.message}`);
  }
}

export function testCostArgs(argv) {
  const parsed = { top: 20, json: false, vitest: [], scripts: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--json") parsed.json = true;
    else if (arg === "--top") parsed.top = Number(argv[++index]);
    else if (arg === "--vitest") parsed.vitest.push(argv[++index]);
    else if (arg === "--scripts") parsed.scripts.push(argv[++index]);
    else
      throw new Error(
        "usage: node scripts/test-cost-report.mjs [--top N] [--json] [--vitest path] [--scripts path]",
      );
  }
  return parsed;
}

function defaultVitestPaths() {
  const combined = join(REPORT_DIR, "test-all.json");
  const paths = existsSync(combined) ? [combined] : [];
  for (const lane of ["test-slow.json", "test-browser.json"]) {
    const report = join(REPORT_DIR, lane);
    if (existsSync(report)) paths.push(report);
  }
  return paths;
}

export function main(argv = []) {
  try {
    const args = testCostArgs(argv);
    const vitestPaths =
      args.vitest.length > 0
        ? args.vitest.map((path) => resolve(REPO, path))
        : defaultVitestPaths();
    const defaultScripts = join(REPORT_DIR, "test-scripts.json");
    const scriptPaths =
      args.scripts.length > 0
        ? args.scripts.map((path) => resolve(REPO, path))
        : existsSync(defaultScripts)
          ? [defaultScripts]
          : [];
    if (vitestPaths.length === 0 && scriptPaths.length === 0) {
      throw new Error("no timing reports found under .vitest-reports");
    }
    const summary = summarizeTestCosts({
      top: args.top,
      vitestReports: vitestPaths.map((path) => readJson(path, "Vitest report")),
      scriptReports: scriptPaths.map((path) => readJson(path, "script report")),
    });
    summary.inputs = {
      vitest: vitestPaths.map((path) => repoPath(path, REPO)),
      scripts: scriptPaths.map((path) => repoPath(path, REPO)),
    };
    process.stdout.write(
      args.json ? `${JSON.stringify(summary, null, 2)}\n` : formatTestCostSummary(summary),
    );
    return 0;
  } catch (error) {
    console.error(`test-cost-report: ${error.message}`);
    return 2;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
