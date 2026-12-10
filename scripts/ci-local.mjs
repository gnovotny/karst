#!/usr/bin/env node
/**
 * ci-local.mjs — replay a CI job graph on this machine.
 *
 * The point is fidelity: jobs, dependencies, steps and artifact coordinates are DERIVED from
 * `.github/workflows/ci.yml`, never transcribed. A hand-copied replay drifts from the workflow the
 * moment someone edits the YAML, and then it lies about what CI does — the same failure class #111
 * exists to kill (a check that reports on something other than what it claims to check).
 *
 *   node scripts/ci-local.mjs --list
 *   node scripts/ci-local.mjs installed-proof --dry-run
 *   node scripts/ci-local.mjs installed-proof
 *   node scripts/ci-local.mjs installed-proof --keep      # keep the run root even on success
 *
 * THE RUN ROOT SURVIVES A FAILURE, ALWAYS. It used to be deleted in a `finally`,
 * which removed the evidence at exactly the moment it became worth having: a
 * failed job's workspace holds the vitest reports, the published evidence
 * bundles and the job's own scratch, and a replay that deletes them leaves a
 * scrollback excerpt as the only record. Diagnosis then costs another full
 * replay — and for an intermittent failure, several. Success still cleans up,
 * because a passing run's workspace is disposable; `--keep` overrides that too.
 * Either way the path is printed, so it is never hunted for.
 *
 * KEPT ROOTS ARE RECLAIMED LATER, BY OWNERSHIP. Nothing used to remove them
 * ever, so they accumulated until the disk did (see `reapRunRoots`). Each run
 * now stamps its own pid, and a later run reclaims the roots whose owner is
 * gone — never a peer's live one, and never the newest few, which are the
 * evidence. `--reap` does it without replaying a job.
 *
 * Semantics honoured: `needs:` order and failed-needs skipping; `working-directory`; job and step
 * `env`; `GITHUB_ENV` appends from earlier `run` steps (the same job-scoped file Actions provides);
 * `continue-on-error`; `${{ matrix.* }}` and `${{ github.workspace }}`; `if: always()` at
 * step and job level; and upload/download-artifact v4 through a run-local artifact store. Other
 * `uses:` steps remain reported as skipped host prerequisites: `actions/checkout`,
 * `actions/setup-node` and `actions/cache` have no honest local equivalent. Since they never run,
 * their inputs may use expression contexts the replay does not model.
 *
 * WHAT THIS DOES NOT PROVE. Each job gets a distinct snapshot of the current working tree, not the
 * fresh checkout GitHub Actions supplies; a dirty or changing local tree can therefore differ from
 * the commit a hosted runner would check out. Nor does this prove the runner image: whether
 * `ubuntu-latest` ships `docker compose` or `openssl`, setup-node's pnpm-cache behaviour, and cold
 * image-pull timing remain host properties. Artifact transfer itself IS replayed locally.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = join(REPO, ".github/workflows/ci.yml");

const tty = process.stdout.isTTY;
const c = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c(1, s);
const dim = (s) => c(2, s);
const red = (s) => c(31, s);
const green = (s) => c(32, s);
const yellow = (s) => c(33, s);

const usage = `${bold("ci-local")} — replay a CI job graph locally

  node scripts/ci-local.mjs --list
  node scripts/ci-local.mjs <job> [--dry-run]
  node scripts/ci-local.mjs <job> --skip <regex>   # run all but the matching steps
  node scripts/ci-local.mjs <job> --only <regex>   # run only the matching steps
  node scripts/ci-local.mjs --reap                 # reclaim run roots whose owner is gone

  Kept run roots (a failed job's, or --keep) are reclaimed by a later run: those whose owning
  process is gone, minus the newest few and anything under an hour old. A peer's live root is
  never touched. \`--reap\` does the same without replaying a job.

  --only/--skip SELECT from the steps derived from ci.yml; they never restate them, so they
  cannot drift. A filtered run prints SUBSET and is NOT exit evidence — only a full replay is.
  Each step prints its elapsed time, so the expensive ones are visible. The workspace snapshot
  (before step 1) prints immediately; snapshot + \`pnpm install\` are repeated on a
  \`ci-local: tax\` line so the local-only overhead is greppable.
  Measured on checks: 'pnpm test:scripts' is ~221s of a ~250s job (~88%); every other step is
  seconds. So the doc-only recipe is one skip, and it is the script LANE you skip, not the
  linters:
      node scripts/ci-local.mjs checks --skip 'test:scripts'     # ~30s
  Run the full job whenever you touch a script under scripts/, since that lane holds their
  self-tests — and always before claiming a job green.
  node scripts/ci-local.mjs test --matrix=shard=2      # one combination of a matrix target

Dependencies named by \`needs:\` run first. A matrix job replays EVERY combination in sequence
unless narrowed with --matrix (CI runs them in parallel). \`\${{ matrix.* }}\` and
\`\${{ github.workspace }}\` are substituted; other expression contexts refuse.
`;

/** Run one step's script the way the runner does: bash, fail-fast, inherited stdio. */
const runStep = (cmd, cwd, env) =>
  spawnSync("bash", ["-euo", "pipefail", "-c", cmd], { cwd, env, stdio: "inherit" }).status ?? 1;

const isAlways = (condition) => String(condition ?? "").includes("always()");
const isModelledAlwaysExpression = (condition) =>
  typeof condition === "string" && /^\s*\$\{\{\s*always\(\)\s*\}\}\s*$/.test(condition);
const isContinueOnError = (value) => value === true || String(value).toLowerCase() === "true";
const needsOf = (job) =>
  job.needs === undefined ? [] : Array.isArray(job.needs) ? job.needs : [job.needs];
const comboLabel = (combo) =>
  Object.entries(combo)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");

function listJobs(jobs) {
  console.log(bold(`jobs in ${WORKFLOW.slice(REPO.length + 1)}`));
  for (const [name, job] of Object.entries(jobs)) {
    const runs = (job.steps ?? []).filter((step) => step.run !== undefined).length;
    const needs = needsOf(job);
    const dependency = needs.length ? dim(`  [needs: ${needs.join(", ")}]`) : "";
    const gate = job.if ? "  " + yellow(`[if: ${job.if}]`) : "";
    console.log(`  ${name.padEnd(22)} ${runs} run-step(s)${dependency}${gate}`);
  }
}

/**
 * Expand `strategy.matrix` into the list of combinations the runner would launch in parallel.
 *
 * `include`/`exclude` are deliberately NOT implemented: silently ignoring them would make the
 * replay diverge from CI, which is the exact lie this file exists to prevent. They throw instead.
 */
function expandMatrix(job) {
  const matrix = job.strategy?.matrix;
  if (!matrix) return [null];
  for (const unsupported of ["include", "exclude"]) {
    if (matrix[unsupported]) {
      throw new Error(
        `ci-local: strategy.matrix.${unsupported} is not modelled, so a replay would silently ` +
          `diverge from CI. Teach expandMatrix() before using it.`,
      );
    }
  }
  let combos = [{}];
  for (const [key, values] of Object.entries(matrix)) {
    if (!Array.isArray(values)) throw new Error(`ci-local: strategy.matrix.${key} is not a list`);
    combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [key]: String(value) })));
  }
  return combos;
}

/** Substitute `${{ matrix.key }}` (any inner spacing) throughout a string. */
function substituteMatrix(text, combo) {
  if (!combo || typeof text !== "string") return text;
  return text.replace(/\$\{\{\s*matrix\.([A-Za-z_][\w-]*)\s*\}\}/g, (whole, key) =>
    Object.hasOwn(combo, key) ? combo[key] : whole,
  );
}

/** Apply the combination to every field of a step the replay consumes. */
function applyCombo(raw, combo) {
  if (!combo) return raw;
  const out = { ...raw };
  for (const field of ["run", "name", "uses", "working-directory"]) {
    if (typeof out[field] === "string") out[field] = substituteMatrix(out[field], combo);
  }
  for (const field of ["env", "with"]) {
    if (out[field]) {
      out[field] = Object.fromEntries(
        Object.entries(out[field]).map(([key, value]) => [
          key,
          substituteMatrix(String(value), combo),
        ]),
      );
    }
  }
  return out;
}

/** Expand the one non-matrix Actions expression context this replay models. */
function expandWorkspace(text, workspace) {
  if (typeof text !== "string") return text;
  return text.replace(/\$\{\{\s*github\.workspace\s*\}\}/g, workspace);
}

function expandedEntries(values, workspace) {
  return Object.fromEntries(
    Object.entries(values ?? {}).map(([key, value]) => [
      key,
      expandWorkspace(String(value), workspace),
    ]),
  );
}

function assertNoExpressions(step, n) {
  const fields = [
    ["command", step.cmd],
    ["condition", isModelledAlwaysExpression(step.condition) ? null : step.condition],
    ["action", step.action],
    ["working-directory", step.wd],
    ...Object.entries(step.envDecl ?? {}).map(([key, value]) => [`env.${key}`, value]),
    ...Object.entries(step.with ?? {}).map(([key, value]) => [`with.${key}`, value]),
  ];
  const unexpanded = fields.find(([, value]) => typeof value === "string" && value.includes("${{"));
  if (!unexpanded) return;
  const [field, value] = unexpanded;
  const boundary =
    field === "condition"
      ? "  Only the exact `always()` form is modelled for step conditions. Model this condition before replaying this job."
      : "  Only `matrix.*` and `github.workspace` are substituted. Model the context before replaying this job.";
  throw new Error(
    `ci-local: step ${n} ${field} still contains an unexpanded \`\${{ … }}\` expression:\n` +
      `  ${value
        .split("\n")
        .find((line) => line.includes("${{"))
        ?.trim()}\n` +
      boundary,
  );
}

/** Normalize a step into the part of Actions this replay understands. */
function planStep(raw, n, workspace, jobEnv, jobName) {
  if (raw.run !== undefined && typeof raw.run !== "string") {
    const label = typeof raw.name === "string" && raw.name ? ` ('${raw.name}')` : "";
    const actual = raw.run === null ? "null" : Array.isArray(raw.run) ? "array" : typeof raw.run;
    throw new Error(
      `ci-local: job '${jobName}' step ${n}${label} has invalid \`run\`: ` +
        `expected a string, received ${actual}`,
    );
  }

  const envDecl = {
    ...expandedEntries(jobEnv, workspace),
    ...expandedEntries(raw.env, workspace),
  };
  const common = {
    label: raw.name ?? raw.run?.split("\n")[0] ?? raw.uses,
    always: isAlways(raw.if),
    continueOnError: isContinueOnError(raw["continue-on-error"]),
    env: { ...process.env, ...envDecl, GITHUB_WORKSPACE: workspace },
    envDecl: Object.keys(envDecl).length ? envDecl : null,
    with: expandedEntries(raw.with, workspace),
    condition: raw.if,
  };

  let step;
  if (raw.run !== undefined) {
    const wd = expandWorkspace(raw["working-directory"] ?? "", workspace) || null;
    step = {
      ...common,
      kind: "run",
      cmd: expandWorkspace(raw.run, workspace),
      wd,
      cwd: wd ? resolve(workspace, wd) : workspace,
    };
  } else if (raw.uses !== undefined) {
    const action = expandWorkspace(String(raw.uses), workspace);
    const kind = action.startsWith("actions/upload-artifact@")
      ? "upload"
      : action.startsWith("actions/download-artifact@")
        ? "download"
        : "host";
    step = { ...common, kind, action, cmd: null, wd: null, cwd: workspace };
  } else {
    throw new Error(`ci-local: step ${n} has neither \`run\` nor \`uses\``);
  }

  // A host step is reported skipped and never executed, so nothing it carries (for example an
  // `actions/cache` key built from `runner.os` and `hashFiles()`) can change the replay.
  if (step.kind !== "host") assertNoExpressions(step, n);
  return step;
}

/** One decimal second, the same unit the per-step timer already prints. */
export function formatElapsed(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** True for the CI install step (`pnpm install --frozen-lockfile`), not `pnpm --filter … install`. */
export function isInstallCommand(cmd) {
  return typeof cmd === "string" && /^\s*pnpm install\b/.test(cmd);
}

export function formatSnapshotLine({ elapsedMs, fileCount, copiedGit }) {
  const git = copiedGit ? " + .git" : "";
  return `ci-local: snapshot  ${formatElapsed(elapsedMs)}  (${fileCount} files${git})`;
}

export function formatTaxLine({ snapshotMs, installMs }) {
  const parts = [`snapshot ${formatElapsed(snapshotMs)}`];
  if (installMs != null) parts.push(`install ${formatElapsed(installMs)}`);
  return `ci-local: tax — ${parts.join("; ")}`;
}

/**
 * Copy the current tracked/unignored working-tree state into a job-specific workspace.
 *
 * This is intentionally a snapshot, not `actions/checkout`: modified and untracked source is
 * retained so the command tests what the developer is looking at. Ignored build/test residue and
 * node_modules are excluded. A fixture without `.git` uses the same exclusion rules recursively.
 *
 * Symlinks are copied verbatim (`verbatimSymlinks`). Node's default `cpSync` rewrites a relative
 * link to an absolute path at the source tree, which makes the snapshot differ from the worktree.
 */
export function prepareWorkspace(workspace, repo = REPO) {
  const startedAt = Date.now();
  mkdirSync(workspace, { recursive: true });
  const listed = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: repo, encoding: "utf8" },
  );

  let fileCount = 0;
  let copiedGit = false;

  if (listed.status === 0) {
    for (const file of listed.stdout.split("\0").filter(Boolean)) {
      const source = join(repo, file);
      if (!existsSync(source)) continue;
      const destination = join(workspace, file);
      mkdirSync(dirname(destination), { recursive: true });
      cpSync(source, destination, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
      });
      fileCount += 1;
    }
    const gitEntry = join(repo, ".git");
    if (existsSync(gitEntry)) {
      cpSync(gitEntry, join(workspace, ".git"), { recursive: true });
      copiedGit = true;
    }
    return { fileCount, copiedGit, elapsedMs: Date.now() - startedAt };
  }

  for (const entry of readdirSync(repo)) {
    if (entry === ".git" || entry === "node_modules") continue;
    cpSync(join(repo, entry), join(workspace, entry), {
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      filter: (source) =>
        relative(repo, source)
          .split(sep)
          .every((part) => part !== "node_modules"),
    });
    fileCount += 1;
  }
  return { fileCount, copiedGit, elapsedMs: Date.now() - startedAt };
}

function hasArtifactFiles(path) {
  if (!existsSync(path)) return false;
  if (!lstatSync(path).isDirectory()) return true;
  return readdirSync(path).some((entry) => hasArtifactFiles(join(path, entry)));
}

function assertLiteralArtifactPath(path, action) {
  if (!path || path.includes("\n") || /[*?[\]]/.test(path)) {
    throw new Error(
      `ci-local: ${action} path '${path}' is not a single literal path; glob and multi-path ` +
        "selection are not modelled",
    );
  }
}

function copyArtifactContents(source, destination) {
  mkdirSync(destination, { recursive: true });
  if (!lstatSync(source).isDirectory()) {
    cpSync(source, join(destination, basename(source)), { preserveTimestamps: true });
    return;
  }
  for (const entry of readdirSync(source)) {
    cpSync(join(source, entry), join(destination, entry), {
      recursive: true,
      preserveTimestamps: true,
    });
  }
}

class ArtifactStore {
  constructor(root) {
    this.root = root;
    this.artifacts = new Map();
  }

  upload(step, workspace) {
    const name = step.with.name;
    const rawPath = step.with.path;
    if (!name || !rawPath) {
      throw new Error("ci-local: upload-artifact requires derived `with.name` and `with.path`");
    }
    assertLiteralArtifactPath(rawPath, "upload-artifact");
    if (this.artifacts.has(name)) {
      throw new Error(`ci-local: artifact '${name}' was uploaded more than once`);
    }

    const source = isAbsolute(rawPath) ? rawPath : resolve(workspace, rawPath);
    if (!hasArtifactFiles(source)) {
      const policy = step.with["if-no-files-found"] ?? "warn";
      if (!["error", "warn", "ignore"].includes(policy)) {
        throw new Error(
          `ci-local: upload-artifact has unknown if-no-files-found value '${policy}'`,
        );
      }
      if (policy === "error") {
        throw new Error(
          `ci-local: artifact '${name}' refused: no files were found at '${rawPath}' ` +
            "(`if-no-files-found: error`)",
        );
      }
      if (policy === "warn") {
        console.log(yellow(`! artifact '${name}': no files were found at '${rawPath}'`));
      }
      return;
    }

    const destination = join(this.root, String(this.artifacts.size + 1));
    copyArtifactContents(source, destination);
    this.artifacts.set(name, destination);
    console.log(green(`✓ uploaded artifact '${name}' from ${rawPath}`));
  }

  download(step, workspace) {
    const name = step.with.name;
    const rawPath = step.with.path;
    if (!name || !rawPath) {
      throw new Error("ci-local: download-artifact requires derived `with.name` and `with.path`");
    }
    assertLiteralArtifactPath(rawPath, "download-artifact");
    const source = this.artifacts.get(name);
    if (!source) {
      throw new Error(
        `ci-local: artifact '${name}' was not uploaded; refusing download to '${rawPath}'`,
      );
    }

    const destination = isAbsolute(rawPath) ? rawPath : resolve(workspace, rawPath);
    copyArtifactContents(source, destination);
    console.log(green(`✓ downloaded artifact '${name}' to ${rawPath}`));
  }
}

/**
 * Parse a GitHub Actions `GITHUB_ENV` file. Later assignments win. Heredoc
 * blocks use `KEY<<DELIMITER` and end on a line that is exactly DELIMITER.
 */
export function parseGithubEnvFile(contents) {
  const env = {};
  const lines = String(contents).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line === "") continue;
    const heredoc = line.match(/^([A-Za-z_][A-Za-z0-9_]*)<<(.*)$/);
    if (heredoc) {
      const key = heredoc[1];
      const delimiter = heredoc[2];
      const block = [];
      index += 1;
      while (index < lines.length && lines[index] !== delimiter) {
        block.push(lines[index]);
        index += 1;
      }
      env[key] = block.join("\n");
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    env[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return env;
}

function printStepPlan(step) {
  if (step.kind === "run") {
    if (step.envDecl) {
      console.log(
        dim(
          `  env: ${Object.entries(step.envDecl)
            .map(([key, value]) => `${key}=${value}`)
            .join(" ")}`,
        ),
      );
    }
    for (const line of step.cmd.trim().split("\n")) console.log(dim(`  | ${line}`));
    return;
  }
  if (step.kind === "host") {
    console.log(dim(`  skip (host prereq): ${step.action}`));
    return;
  }
  console.log(
    dim(
      `  ${step.kind} artifact '${step.with.name}' ${step.kind === "upload" ? "from" : "to"} ${step.with.path}`,
    ),
  );
}

function executeStep(step, artifacts, workspace) {
  if (step.kind === "run") return runStep(step.cmd, step.cwd, step.env);
  if (step.kind === "host") {
    console.log(dim(`  skip (host prereq): ${step.action}`));
    return 0;
  }
  try {
    if (step.kind === "upload") artifacts.upload(step, workspace);
    else artifacts.download(step, workspace);
    return 0;
  } catch (error) {
    console.error(red(error instanceof Error ? error.message : String(error)));
    return 2;
  }
}

/** Replay one job, or one matrix combination of it. Returns 0 on success. */
/**
 * Step filters. These SELECT from the steps derived from ci.yml — they never restate them, so they
 * cannot drift the way a hand-written step list does. Any filtered run is reported as SUBSET and is
 * explicitly not exit evidence; only a full job replay is.
 */
let stepFilter = null;

export function setStepFilter(filter) {
  stepFilter = filter;
}

export function stepIsSelected(step, filter = stepFilter) {
  if (!filter) return true;
  const text = `${step.label ?? ""} ${step.action ?? ""}`;
  if (filter.only && !filter.only.test(text)) return false;
  if (filter.skip && filter.skip.test(text)) return false;
  return true;
}

export function runCombo(jobName, job, combo, dryRun, workspace, artifacts, snapshot = null) {
  const steps = (job.steps ?? []).map((raw) => applyCombo(raw, combo));
  const jobEnv = job.env ?? {};
  // Runner state must not dirty the source snapshot inspected by release assembly.
  const githubDir = join(dirname(workspace), ".ci-local-github", basename(workspace));
  mkdirSync(githubDir, { recursive: true });
  const githubEnvFile = join(githubDir, "GITHUB_ENV");
  writeFileSync(githubEnvFile, "");
  const githubEnv = {};
  let failedAt = null;
  let filtered = 0;
  let installMs = null;

  for (const [index, raw] of steps.entries()) {
    const n = index + 1;
    const step = planStep(raw, n, workspace, jobEnv, jobName);
    if (!stepIsSelected(step)) {
      console.log(dim(`[${n}/${steps.length}] skip (filtered): ${step.label}`));
      filtered += 1;
      continue;
    }
    if (failedAt !== null && !step.always) {
      console.log(dim(`[${n}/${steps.length}] skip (job already failed): ${step.label}`));
      continue;
    }

    const suffix = step.always ? dim("  (if: always())") : "";
    const cwd = step.wd ? dim(`  (cwd: ${step.wd})`) : "";
    console.log(`\n${bold(`[${n}/${steps.length}] ${step.label}`)}${cwd}${suffix}`);
    step.env.GITHUB_ENV = githubEnvFile;
    Object.assign(step.env, githubEnv);
    if (dryRun) {
      printStepPlan(step);
      continue;
    }

    const startedAt = Date.now();
    const status = executeStep(step, artifacts, workspace);
    Object.assign(githubEnv, parseGithubEnvFile(readFileSync(githubEnvFile, "utf8")));
    const elapsedMs = Date.now() - startedAt;
    if (step.kind === "run" && isInstallCommand(step.cmd)) {
      installMs = (installMs ?? 0) + elapsedMs;
    }
    const elapsed = formatElapsed(elapsedMs);
    if (status === 0) {
      if (step.kind === "run") console.log(green(`✓ step ${n}`) + dim(`  ${elapsed}`));
      continue;
    }
    if (step.continueOnError) {
      console.log(yellow(`! step ${n} failed (exit ${status}; continue-on-error)`));
      continue;
    }
    console.log(red(`✗ step ${n} failed (exit ${status})`));
    if (failedAt === null) failedAt = n;
  }

  if (!dryRun) {
    const which = combo ? `${jobName} [${comboLabel(combo)}]` : jobName;
    if (failedAt) {
      console.log(`\n${red(`JOB FAILED — ${which} (step ${failedAt})`)}`);
    } else if (filtered > 0) {
      console.log(
        `\n${yellow(`SUBSET PASSED — ${which} (${filtered} of ${steps.length} step(s) filtered out)`)}`,
      );
      console.log(
        yellow(
          "This is NOT exit evidence. Only a full job replay is; re-run without --only/--skip.",
        ),
      );
    } else {
      console.log(`\n${green(`JOB PASSED — ${which}`)}`);
    }
    if (snapshot) {
      console.log(dim(formatTaxLine({ snapshotMs: snapshot.elapsedMs, installMs })));
    }
  }
  return failedAt === null ? 0 : 1;
}

function jobWorkspace(runRoot, jobName, combo) {
  const suffix = combo ? `--${comboLabel(combo)}` : "";
  return join(runRoot, "jobs", `${jobName}${suffix}`.replace(/[^A-Za-z0-9_.=-]+/g, "_"));
}

function replayGraph(jobs, targetName, matrixFilter, dryRun, runRoot) {
  const outcomes = new Map();
  const visiting = [];
  const artifacts = new ArtifactStore(join(runRoot, "artifacts"));

  const replayJob = (jobName) => {
    if (outcomes.has(jobName)) return;
    const job = jobs[jobName];
    if (!job) {
      const parent = visiting.at(-1);
      throw new Error(
        parent
          ? `ci-local: job '${parent}' needs unknown job '${jobName}'`
          : `ci-local: no job '${jobName}' — try --list`,
      );
    }
    if (visiting.includes(jobName)) {
      throw new Error(`ci-local: needs cycle: ${[...visiting, jobName].join(" -> ")}`);
    }

    visiting.push(jobName);
    const needs = needsOf(job).map(String);
    for (const dependency of needs) replayJob(dependency);
    visiting.pop();

    const failedNeeds = needs.filter((dependency) => outcomes.get(dependency) !== "success");
    if (failedNeeds.length && !isAlways(job.if)) {
      console.log(
        `\n${yellow(`JOB SKIPPED — ${jobName} (failed need: ${failedNeeds.join(", ")})`)}`,
      );
      outcomes.set(jobName, "skipped");
      return;
    }

    console.log(`\n${bold(`══ job: ${jobName} ══`)}`);
    if (job.if) {
      console.log(
        yellow(
          `note: job is gated \`if: ${job.if}\` — replaying${failedNeeds.length ? " after failed needs" : ""}`,
        ),
      );
    }

    const filter = jobName === targetName ? matrixFilter : {};
    const combos = expandMatrix(job).filter((combo) =>
      Object.entries(filter).every(([key, value]) => !combo || combo[key] === value),
    );
    if (combos.length === 0) {
      throw new Error(`ci-local: --matrix filter matched no combination of job '${jobName}'`);
    }

    let failed = 0;
    for (const combo of combos) {
      if (combo) {
        console.log(
          `\n${bold(`── matrix: ${comboLabel(combo)}`)} ` +
            dim(`(${combos.length} combination(s) this replay; CI runs them in PARALLEL)`),
        );
      }
      const workspace = jobWorkspace(runRoot, jobName, combo);
      let snapshot = null;
      if (!dryRun) {
        snapshot = prepareWorkspace(workspace);
        console.log(dim(formatSnapshotLine(snapshot)));
      }
      if (runCombo(jobName, job, combo, dryRun, workspace, artifacts, snapshot) !== 0) failed += 1;
    }
    if (!dryRun && combos.length > 1) {
      console.log(
        failed
          ? `\n${red(`JOB FAILED — ${jobName} (${failed}/${combos.length} combinations)`)}`
          : `\n${green(`JOB PASSED — ${jobName} (all ${combos.length} combinations)`)}`,
      );
    }
    outcomes.set(jobName, failed ? "failure" : "success");
  };

  replayJob(targetName);
  return [...outcomes.values()].some((outcome) => outcome !== "success") ? 1 : 0;
}

/*
 * Run-root reclamation.
 *
 * A failed replay keeps its run root on purpose (see the header). Nothing ever removed those roots
 * again, so they only accumulated: this machine reached 109 of them, ~18G, and the symptom was not
 * a disk error but every tool failing at once — `checks` exited 2 and the harness could not write
 * tool stdout, which blocks even running `df` to see why.
 *
 * The test is OWNERSHIP, not age. Each run stamps its own pid; a root is live only while that pid
 * is alive AND still a ci-local process (a recycled pid is not the owner). "Some process has its
 * cwd inside" is deliberately NOT the test, because an aborted run leaks children that outlive it:
 * measured on this box 2026-08-16, all six surviving roots were still referenced — by an abandoned
 * author-host lease holder (`setInterval` forever) or an esbuild service — hours after the replay
 * that spawned them was gone. Those roots are exactly the garbage a reaper exists to take.
 *
 * A root with no marker predates this mechanism (or belongs to another tool). There the process
 * scan is the ONLY signal available, so it is used and unreferenced is the only reapable state:
 * deleting a peer session's live run root is the one failure here that costs somebody else their
 * work, and a markerless root may be a peer still running the older code.
 *
 * Evidence still survives a reap: the newest KEEP_RECENT_ROOTS dead roots are kept, and so is
 * anything younger than REAP_MIN_AGE_MS, so an investigation in progress is never swept out from
 * under itself. That age floor also covers the one race here — a peer that has just called
 * `mkdtempSync` but not yet written its marker looks markerless and unreferenced for a few
 * microseconds, and a root that young is never a candidate.
 */

/** `mkdtempSync` appends exactly six random characters — the test fixtures' longer, hyphenated
 *  names (`karst-ci-local-src-…`) must never match. */
const RUN_ROOT_NAME = /^karst-ci-local-[A-Za-z0-9]{6}$/;
const OWNER_MARKER = ".ci-local-owner.json";
const KEEP_RECENT_ROOTS = 5;
const REAP_MIN_AGE_MS = 60 * 60 * 1000;

export function writeOwnerMarker(runRoot, pid = process.pid) {
  const marker = { pid, startedAt: new Date().toISOString(), argv: process.argv.slice(2) };
  writeFileSync(join(runRoot, OWNER_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
}

/** The owning pid, or null when there is no readable marker — which means "cannot tell", not "dead". */
export function readOwnerPid(runRoot) {
  try {
    const { pid } = JSON.parse(readFileSync(join(runRoot, OWNER_MARKER), "utf8"));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function commandLineOf(pid) {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
  } catch {
    return null;
  }
}

function livePids() {
  try {
    return readdirSync("/proc").filter((entry) => /^[0-9]+$/.test(entry));
  } catch {
    return null; // no /proc to consult: no authority to declare anything dead
  }
}

/** True while the owning replay is still running — and whenever liveness cannot be established. */
export function isRunRootLive(runRoot) {
  const owner = readOwnerPid(runRoot);
  if (owner !== null) return (commandLineOf(owner) ?? "").includes("ci-local.mjs");

  const pids = livePids();
  if (pids === null) return true;
  for (const pid of pids) {
    let cwd = null;
    try {
      cwd = readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      // exited mid-scan, or another user's process: not ours to reason about
    }
    if (cwd === runRoot || (cwd !== null && cwd.startsWith(runRoot + sep))) return true;
    if ((commandLineOf(pid) ?? "").includes(runRoot)) return true;
  }
  return false;
}

/** Pure split of `[{ path, mtimeMs, live }]` into what may go and what stays, and why it stays. */
export function planRunRootReaping(
  roots,
  { now = Date.now(), keep = KEEP_RECENT_ROOTS, minAgeMs = REAP_MIN_AGE_MS } = {},
) {
  const live = roots.filter((root) => root.live);
  const dead = roots.filter((root) => !root.live).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const older = dead.slice(keep);
  return {
    reap: older.filter((root) => now - root.mtimeMs >= minAgeMs),
    kept: [...dead.slice(0, keep), ...older.filter((root) => now - root.mtimeMs < minAgeMs)],
    live,
  };
}

function restoreDirectoryWrite(dir) {
  chmodSync(dir, lstatSync(dir).mode | 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) restoreDirectoryWrite(join(dir, entry.name));
  }
}

/**
 * Remove a run root, including directories a job left without owner write permission. Go writes
 * its module cache that way and a native build can leave one in the workspace;
 * `rmSync` cannot unlink entries inside such a directory, so a passed `test` job exited 1 here and
 * the reaper could never reclaim the root.
 */
export function removeRunRoot(runRoot) {
  try {
    rmSync(runRoot, { recursive: true, force: true });
  } catch (error) {
    if (error?.code !== "EACCES" && error?.code !== "EPERM") throw error;
    restoreDirectoryWrite(runRoot);
    rmSync(runRoot, { recursive: true, force: true });
  }
}

export function reapRunRoots({
  dir = tmpdir(),
  now = Date.now(),
  keep = KEEP_RECENT_ROOTS,
  minAgeMs = REAP_MIN_AGE_MS,
  isLive = isRunRootLive,
  remove = removeRunRoot,
} = {}) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return { reaped: [], kept: [], live: [] };
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const roots = [];
  for (const entry of entries) {
    if (!RUN_ROOT_NAME.test(entry)) continue;
    const path = join(dir, entry);
    let stats;
    try {
      stats = lstatSync(path);
    } catch {
      continue;
    }
    if (!stats.isDirectory()) continue;
    if (uid !== null && stats.uid !== uid) continue; // another user's root
    roots.push({ path, mtimeMs: stats.mtimeMs, live: isLive(path) });
  }

  const plan = planRunRootReaping(roots, { now, keep, minAgeMs });
  const reaped = [];
  for (const root of plan.reap) {
    try {
      remove(root.path);
      reaped.push(root.path);
    } catch {
      // a peer may be removing the same root; losing that race is not an error
    }
  }
  return {
    reaped,
    kept: plan.kept.map((root) => root.path),
    live: plan.live.map((root) => root.path),
  };
}

export function formatReapLine({ reaped, kept, live }) {
  return `ci-local: reclaimed ${reaped.length} stale run root(s) (kept ${kept.length} recent, ${live.length} live)`;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) return (console.log(usage), 0);
  if (args.includes("--reap")) return (console.log(formatReapLine(reapRunRoots())), 0);

  const dryRun = args.includes("--dry-run");
  // `actions/setup-node` pins `.nvmrc` on a hosted runner; the replay has no equivalent, and a
  // replay on another Node fails the browser-node conformance oracle as if it were a code red.
  const pinned = `v${readFileSync(join(REPO, ".nvmrc"), "utf8").trim()}`;
  if (!dryRun && process.version !== pinned) {
    console.error(
      `ci-local: Node ${process.version} is not the .nvmrc pin ${pinned}; run with that Node first on PATH ` +
        `(e.g. PATH=$HOME/.nvm/versions/node/${pinned}/bin:$PATH).`,
    );
    return 2;
  }
  const keepAlways = args.includes("--keep");
  const flagValue = (name) => {
    const inline = args.find((arg) => arg.startsWith(`${name}=`));
    if (inline) return inline.slice(name.length + 1);
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const only = flagValue("--only");
  const skip = flagValue("--skip");
  if (only !== undefined || skip !== undefined) {
    try {
      setStepFilter({
        only: only === undefined ? null : new RegExp(only, "i"),
        skip: skip === undefined ? null : new RegExp(skip, "i"),
      });
    } catch (error) {
      console.error(`ci-local: bad --only/--skip pattern: ${error.message}`);
      return 2;
    }
  }
  const matrixFilter = Object.fromEntries(
    args
      .filter((arg) => arg.startsWith("--matrix="))
      .map((arg) => arg.slice("--matrix=".length).split("="))
      .filter(([key, value]) => key && value !== undefined),
  );
  const jobName = args.find((arg) => !arg.startsWith("--"));
  const { jobs = {} } = parse(readFileSync(WORKFLOW, "utf8"));

  if (args.includes("--list") || !jobName) {
    listJobs(jobs);
    if (!jobName) {
      console.log(dim("\nreplay one:  node scripts/ci-local.mjs <job> [--dry-run] [--keep]"));
    }
    return 0;
  }

  if (!dryRun) {
    const reclaimed = reapRunRoots();
    if (reclaimed.reaped.length > 0) console.log(dim(formatReapLine(reclaimed)));
  }

  const runRoot = mkdtempSync(join(tmpdir(), "karst-ci-local-"));
  writeOwnerMarker(runRoot);
  let status = 2;
  try {
    status = replayGraph(jobs, jobName, matrixFilter, dryRun, runRoot);
    return status;
  } catch (error) {
    console.error(red(error instanceof Error ? error.message : String(error)));
    status = 2;
    return status;
  } finally {
    // Keep it whenever there is something to look at. A failed replay's run root
    // is the only durable record of WHY it failed — the evidence bundles, the
    // vitest reports and each job's workspace all live under it — and deleting
    // it forced every diagnosis to start with another full replay.
    if (keepAlways || status !== 0) {
      console.log(
        `\nci-local: run root kept at ${runRoot}` + (status === 0 ? " (--keep)" : " (job failed)"),
      );
    } else {
      removeRunRoot(runRoot);
    }
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) process.exit(main());
