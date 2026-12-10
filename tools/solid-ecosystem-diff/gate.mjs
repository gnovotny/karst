// Three-assertion gate: reconstructed stock vs in-tree fork.
//   node tools/solid-ecosystem-diff/gate.mjs [--json] [--flagged <package-dir>]
// Exit 0 only when every present assertion holds.
import { mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildArm } from "./build.mjs";
import { diffTraces } from "./diff.mjs";
import { evaluateBaseline } from "./expect.mjs";

const HERE = import.meta.dirname;
const DIST = path.join(HERE, "dist");

function parseArgs(argv) {
  let json = false;
  let flaggedDir = null;
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--flagged") flaggedDir = argv[++i];
    else throw new Error(`unexpected argument: ${a}`);
  }
  return { json, flaggedDir };
}

function parseHtml(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

function spawnRun(arm) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HERE, "run.mjs"), arm], {
      cwd: HERE,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (!stdout) {
        reject(new Error(`run.mjs ${arm} exited ${code} with empty stdout\n${stderr}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(
          new Error(
            `run.mjs ${arm} produced non-JSON (exit ${code}): ${err.message}\n${stdout.slice(0, 400)}`,
          ),
        );
      }
    });
  });
}

export async function runGate({ flaggedDir = null } = {}) {
  mkdirSync(DIST, { recursive: true });

  const arms = ["stock", "fork"];
  if (flaggedDir) arms.push("flagged");

  let stockVerified = false;
  const traces = {};
  for (const arm of arms) {
    const built = await buildArm(arm, { flaggedDir });
    if (arm === "stock") stockVerified = built.stockVerified === true;
    const trace = await spawnRun(arm);
    writeFileSync(path.join(DIST, `trace-${arm}.json`), JSON.stringify(trace, null, 1));
    traces[arm] = trace;
  }

  const forkDiff = diffTraces(traces.stock, traces.fork);
  const flaggedDiff = flaggedDir ? diffTraces(traces.stock, traces.flagged) : null;
  const baseline = evaluateBaseline(traces.stock, parseHtml);

  const result = {
    steps: {
      stock: traces.stock.steps.length,
      fork: traces.fork.steps.length,
      ...(flaggedDir ? { flagged: traces.flagged.steps.length } : {}),
    },
    stockVerified,
    divergences: {
      forkVsStock: forkDiff.diffs,
      ...(flaggedDiff ? { flaggedVsStock: flaggedDiff.diffs } : {}),
    },
    liveness: {
      fork: { nodeIds: traces.fork.liveness?.nodeIds ?? 0 },
      ...(flaggedDir
        ? {
            flagged: {
              nodeIds: traces.flagged.liveness?.nodeIds ?? 0,
              journalRecords: traces.flagged.liveness?.journalRecords ?? 0,
            },
          }
        : {}),
    },
    baseline: {
      stepsPassed: baseline.stepsPassed,
      stepsTotal: baseline.stepsTotal,
      errors: baseline.errors,
    },
  };

  const ok =
    stockVerified &&
    result.divergences.forkVsStock === 0 &&
    result.liveness.fork.nodeIds >= 100 &&
    result.baseline.stepsPassed === result.baseline.stepsTotal &&
    result.baseline.errors.length === 0 &&
    (!flaggedDir ||
      (result.divergences.flaggedVsStock === 0 &&
        result.liveness.flagged.nodeIds >= 100 &&
        result.liveness.flagged.journalRecords > 0));

  return { ok, result, forkDiff, flaggedDiff, baseline };
}

function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  return import.meta.url === pathToFileURL(path.resolve(argv1)).href;
}

if (isMain()) {
  const { json, flaggedDir } = parseArgs(process.argv);
  const { ok, result, forkDiff, flaggedDiff, baseline } = await runGate({ flaggedDir });
  mkdirSync(DIST, { recursive: true });
  writeFileSync(path.join(DIST, "gate.json"), `${JSON.stringify(result, null, 2)}\n`);
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    console.log(JSON.stringify(result, null, 2));
    if (forkDiff.diffs) {
      console.log("\n=== fork vs stock ===");
      forkDiff.report.forEach((r) => console.log(r));
    }
    if (flaggedDiff?.diffs) {
      console.log("\n=== flagged vs stock ===");
      flaggedDiff.report.forEach((r) => console.log(r));
    }
    if (baseline.failures.length) {
      console.log("\n=== baseline failures ===");
      baseline.failures.forEach((l) => console.log(l));
    }
  }
  process.exit(ok ? 0 : 1);
}
