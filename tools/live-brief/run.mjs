#!/usr/bin/env node
/**
 * Live brief trials: see README.md. Without `--confirm-model-spend` this prints what would run and
 * calls no model; `live.mjs` and everything that can reach Pi load only past that guard.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { selectBrief, validateBriefs } from "./helpers.mjs";
import {
  dispatchSchedule,
  loadGate,
  notRunRecords,
  parallelProblem,
  piVersionOf,
  pollLoad,
  readLoad,
  variantDirectory,
  variantHash,
} from "./host.mjs";
import {
  armInstructionSet,
  decideRun,
  expandSchedule,
  formatPlan,
  liveRunBlockers,
  parseManifest,
  SPEND_FLAG,
} from "./manifest.mjs";
import { createReportWriter, newReport, writeFileAtomically } from "./report.mjs";
import { startOf } from "./start.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = resolve(HERE, "../..");
const WORK_ROOT = join(REPOSITORY, ".karst/performance-work/live-brief");
const USAGE = `usage: node tools/live-brief/run.mjs --manifest <path> [--arm <id>]... [--brief <id>]... [--max-load <n>] [--min-free-gb <n>] [--parallel <n>] [--source] [${SPEND_FLAG}]`;
const LOAD_POLL_MS = 15_000;
const LOAD_WAIT_MS = 10 * 60_000;
const GIB = 1024 ** 3;

function git(...args) {
  return new Promise((done) => {
    execFile("git", args, { cwd: REPOSITORY, encoding: "utf8" }, (error, stdout) => {
      done(error === null ? stdout.trim() : null);
    });
  });
}

function gitBytes(...args) {
  return new Promise((done, fail) => {
    execFile(
      "git",
      args,
      { cwd: REPOSITORY, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 },
      (error, stdout) => (error === null ? done(stdout) : fail(error)),
    );
  });
}

/**
 * Each arm's options, the sha256 of their files (each under `<id>/`) and Pi's version, read from
 * git at the arm's commit: the bytes the arm's clean checkout holds.
 */
async function readArmFacts(manifest, armCommits) {
  const facts = {};
  for (const arm of manifest.arms) {
    const commit = armCommits[arm.id];
    const instructionSet = armInstructionSet(arm);
    if (commit == null) {
      facts[arm.id] = { instructionSet, variantSha256: null, piVersion: null };
      continue;
    }
    const files = [];
    for (const id of instructionSet) {
      const directory = variantDirectory(id);
      const paths = String(await gitBytes("ls-tree", "-r", "--name-only", commit, "--", directory))
        .split("\n")
        .filter((path) => path !== "");
      for (const path of paths) {
        files.push({
          path: `${id}/${path.slice(directory.length)}`,
          bytes: await gitBytes("show", `${commit}:${path}`),
        });
      }
    }
    facts[arm.id] = {
      instructionSet,
      variantSha256: variantHash(files),
      piVersion: piVersionOf(String(await gitBytes("show", `${commit}:pnpm-lock.yaml`))),
    };
  }
  return facts;
}

async function readGitFacts(manifest, manifestPath) {
  const path = relative(REPOSITORY, manifestPath);
  const [tracked, manifestStatus, toolStatus, head, toolTree, manifestCommit] = await Promise.all([
    git("ls-files", "--error-unmatch", "--", path),
    git("status", "--porcelain", "--", path),
    git("status", "--porcelain", "--", "tools/live-brief"),
    git("rev-parse", "HEAD"),
    git("rev-parse", "HEAD:tools/live-brief"),
    git("log", "-1", "--format=%H", "--", path),
  ]);
  const armCommits = {};
  for (const arm of manifest.arms) {
    armCommits[arm.id] = await git("rev-parse", "--verify", "--quiet", `${arm.ref}^{commit}`);
  }
  return {
    manifestTracked: tracked !== null && tracked !== "",
    manifestDirty: manifestStatus !== "",
    toolDirty: toolStatus !== "",
    armCommits,
    head,
    toolTree,
    manifestCommit,
  };
}

const message = (error) => (error instanceof Error ? error.message : String(error));

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      manifest: { type: "string" },
      arm: { type: "string", multiple: true, default: [] },
      brief: { type: "string", multiple: true, default: [] },
      "max-load": { type: "string", default: "10" },
      "min-free-gb": { type: "string", default: "8" },
      parallel: { type: "string", default: "1" },
      source: { type: "boolean", default: false },
      "confirm-model-spend": { type: "boolean", default: false },
    },
  });
  const start = startOf(values.source);
  if (values.manifest === undefined) throw new Error(USAGE);
  const limits = {
    maxLoad: Number(values["max-load"]),
    minFreeBytes: Number(values["min-free-gb"]) * GIB,
  };
  if (!(limits.maxLoad > 0) || !(limits.minFreeBytes >= 0)) {
    throw new Error(`--max-load must be positive and --min-free-gb non-negative\n${USAGE}`);
  }

  const briefs = JSON.parse(readFileSync(join(HERE, "briefs.json"), "utf8"));
  const briefProblems = validateBriefs(briefs);
  if (briefProblems.length > 0) throw new Error(`invalid briefs: ${briefProblems.join("; ")}`);
  const manifestPath = resolve(values.manifest);
  const manifestBytes = readFileSync(manifestPath);
  const manifest = parseManifest(manifestBytes.toString("utf8"), Object.keys(briefs));
  const schedule = expandSchedule(manifest, { arms: values.arm, briefs: values.brief });
  if (schedule.length === 0) throw new Error("the selection names no trial");
  const parallel = Number(values.parallel);
  const parallelRefusal = parallelProblem(schedule, parallel);
  if (parallelRefusal !== undefined) throw new Error(`${parallelRefusal}\n${USAGE}`);

  const facts = await readGitFacts(manifest, manifestPath);
  const decision = decideRun({
    confirmSpend: values["confirm-model-spend"],
    blockers: liveRunBlockers(manifest, facts),
  });
  const armFacts = await readArmFacts(manifest, facts.armCommits);
  process.stdout.write(
    `${formatPlan({ manifestPath, manifest, schedule, armCommits: facts.armCommits, armFacts, decision, parallel, start })}\n`,
  );
  if (decision.kind === "dry-run") return 0;
  if (decision.kind === "refused") return 2;

  const { createLiveEnvironment } = await import("./live.mjs");
  const { runTrial } = await import("./trial.mjs");
  const runId = `${new Date().toISOString().replace(/[-:.]/gu, "")}-${randomBytes(3).toString("hex")}`;
  const runDir = join(WORK_ROOT, "runs", runId);
  await mkdir(runDir, { recursive: true });
  const reportPath = join(runDir, "report.json");
  const report = newReport({
    runId,
    manifestPath: relative(REPOSITORY, manifestPath),
    manifestBytes,
    manifest,
    facts,
    armFacts,
    selection: { arms: values.arm, briefs: values.brief },
    limits,
    parallel,
    start,
  });
  const stop = new AbortController();
  const interrupted = (name) => stop.abort(new Error(`interrupted by ${name}`));
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  const log = (text) => process.stderr.write(`live-brief: ${text}\n`);
  const writer = createReportWriter({
    report,
    write: (text) => writeFileAtomically(reportPath, text),
    onError: (error) => {
      log(`stopping: report.json could not be written: ${message(error)}`);
      stop.abort(error);
    },
  });
  let environment;
  let outcome = { gaveUp: false, threw: false };
  try {
    // Every arm's start (its release, or its checkout and source runtime) is prepared here, before
    // any trial starts. A run stopped here records every trial `not-run`.
    try {
      environment = await createLiveEnvironment({
        repository: REPOSITORY,
        runDir,
        workRoot: WORK_ROOT,
        manifest,
        commits: schedule.map(({ arm }) => facts.armCommits[arm.id]),
        start,
        signal: stop.signal,
        log,
      });
      for (const arm of Object.values(report.arms))
        arm.release = environment.releases.get(arm.commit) ?? null;
    } catch (error) {
      const interruptedHere = stop.signal.aborted;
      writer.record(
        notRunRecords(
          schedule,
          interruptedHere ? "interrupted while preparing" : `preparing: ${message(error)}`,
        ),
      );
      if (!interruptedHere) throw error;
    }
    // Interrupted or stopped: `dispatchSchedule` records every trial it does not start `not-run`.
    if (environment !== undefined) {
      outcome = await dispatchSchedule({
        schedule,
        parallel,
        signal: stop.signal,
        // Each block starts on a quiet machine: a starved service misses render and serve waits.
        admit: async () => {
          const gate = await loadGate(
            pollLoad(LOAD_POLL_MS, stop.signal),
            limits,
            Date.now() + LOAD_WAIT_MS,
          );
          if (gate.admitted || stop.signal.aborted) return gate;
          const reason = `load gate: load ${gate.reading.load1.toFixed(2)} and ${(gate.reading.availableBytes / GIB).toFixed(1)} GiB available after ${LOAD_WAIT_MS / 60_000} minutes`;
          log(`stopping: ${reason}`);
          return { admitted: false, reason };
        },
        run: async (scheduled, reading) => {
          log(`trial ${scheduled.id}`);
          const trial = {
            ...scheduled,
            arm: { ...scheduled.arm, commit: facts.armCommits[scheduled.arm.id] },
          };
          const deps = await environment.depsFor(trial);
          const result = await runTrial({
            trial,
            brief: selectBrief(briefs, scheduled.briefId),
            manifest,
            deps,
            signal: stop.signal,
          });
          await deps.flush();
          log(
            `${scheduled.id}: ${result.status}${result.reason ? `: ${String(result.reason)}` : ""}`,
          );
          const load = { start: reading, end: readLoad() };
          return { ...result, load, raw: relative(REPOSITORY, deps.rawDirectory) };
        },
        // After every trial: a later trial's crash must not lose what this one spent.
        onRecord: writer.record,
      });
    }
  } finally {
    report.finishedAt = new Date().toISOString();
    await writer.save();
    await environment?.close();
  }
  if (writer.error !== undefined) throw writer.error;
  process.stdout.write(`${JSON.stringify(report.summary)}\nreport: ${reportPath}\n`);
  if (stop.signal.aborted) return 130;
  if (outcome.threw) {
    log("a trial threw outside its state machine; its record names the error");
    return 1;
  }
  return outcome.gaveUp ? 3 : 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`live-brief: ${message(error)}\n`);
    process.exitCode = 1;
  },
);
