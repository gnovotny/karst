#!/usr/bin/env node
/**
 * coverage-lanes.mjs — run the default, slow and browser Vitest lanes with V8 coverage and merge
 * the three reports.
 *
 *   node scripts/coverage-lanes.mjs [--out <dir>] [--lanes default,slow,browser] [--subprocess]
 *                                   [--merge-only] [--dead] [-- <vitest arguments>]
 *
 * This is a sample for dead-code scans (PURGE.md), not test status. It counts only code
 * that runs inside a Vitest worker. Code that runs in a spawned Node process (the project service,
 * a host child) or in Chrome is reported as not executed even when a test drives it, so a zero is
 * a candidate to trace, never proof. `--subprocess` passes `--coverage.autoAttachSubprocess`,
 * which also counts spawned Node processes; a process that runs a bundled fixture built without
 * source maps still cannot be mapped back to `packages/<package>/src`.
 *
 * Lanes run one after another; a full run takes hours. A red lane still writes its report
 * (`--coverage.reportOnFailure`) and the next lane still runs. The script does not write the
 * `.vitest-reports` lane reports and does not advance the `pnpm test:all` marker.
 *
 * Writes `<dir>/<lane>/coverage-final.json` (Istanbul format, one per lane), `<dir>/merged.json`
 * and `<dir>/run.json` (per lane: commit, host, load, exit code and duration). `<dir>` defaults
 * to `.karst/performance-work/coverage-lanes-<date>`, which git ignores. Lanes can run in separate
 * invocations with the same `--out`: a run replaces only its own lanes' records in `run.json`, and
 * every run merges every lane report present in `<dir>`. The merge warns when those lanes ran at
 * different commits or on a dirty tree. `--merge-only` merges without running anything. Arguments
 * after `--` go to every lane's `vitest run`, for example a file filter for a trial. Exits 1 when a
 * lane it ran (or, with `--merge-only`, a lane `--lanes` names) has no report, otherwise 0.
 *
 * `--dead` also writes `<dir>/dead.json`: each function no merged lane ran whose name occurs once
 * in all tracked text files, at its definition. Nothing imports, calls, keys or tests it by name,
 * which knip misses for names a barrel re-exports and for class and object members. API that
 * code outside the repo calls (the emulated Node builtins, the catalog library) is skipped. A
 * platform entry (a handler the runtime calls by position) can still match; read a guard-shaped
 * one and the commit that removed its last caller before deleting it.
 *
 * NOT BUILT YET: collection outside the Vitest worker. Until both parts exist, the totals are a
 * lower bound and are not the suite's coverage.
 *
 *   1 · Child processes that run a bundle. The project-service test fixture
 *       (`.karst/test-fixtures/project-service-runtime`) is assembled with `sourcemap: false`
 *       (`packages/karst/scripts/assemble-release.mjs`). It needs a coverage-only build with
 *       source maps, so `--subprocess` (or `NODE_V8_COVERAGE`) can map a child's hits back to
 *       `packages/<package>/src`. A child that is killed instead of exiting writes no coverage.
 *   2 · Chrome. Start Playwright's `page.coverage.startJSCoverage()` where the tests launch
 *       Chromium and write what it returns at page close; it is the same V8 format. The browser
 *       bundles also need source maps (`packages/browser-shell/build.mjs` sets
 *       `sourceMaps: false`). The browser runtime's Node guest runs in Web Workers, which that
 *       API does not cover: each worker needs its own CDP `Profiler` session.
 *
 * Both produce raw V8 coverage. Convert it to the Istanbul format of `coverage-final.json`
 * (`ast-v8-to-istanbul`, which the provider already installs) and pass it to `mergeCoverage` as
 * further entries beside the lanes. `mergeCoverage` drops branch data; a merged branch figure needs
 * that added too.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, hostname, loadavg } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Each lane's Vitest config; the default lane uses the root `vitest.config.ts`. */
export const LANES = {
  default: undefined,
  slow: "vitest.slow.config.ts",
  browser: "vitest.browser.config.ts",
};

/** Package source. With an include pattern, a file no test loads is reported with zero hits. */
const INCLUDE = ["packages/*/src/**/*.{ts,tsx}"];
/** Declarations and the vendored trees (the same trees `knip.ts` calls opaque). */
const EXCLUDE = [
  "**/*.d.ts",
  "packages/solid-kernel/**",
  "packages/browser-runtime/src/node/guest/node-core/**",
  "packages/catalog/src/solid/vendor/**",
];
// The same main-process heap `scripts/test-select.mjs` gives a full lane.
const LANE_HEAP_MB = 8192;

/** The `vitest` arguments of one lane's coverage run. */
export function laneVitestArgs(lane, reportsDirectory, { subprocess = false, extra = [] } = {}) {
  if (!Object.hasOwn(LANES, lane)) throw new TypeError(`unknown lane ${JSON.stringify(lane)}`);
  const config = LANES[lane];
  return [
    "run",
    ...(config === undefined ? [] : ["-c", config]),
    "--coverage.enabled",
    "--coverage.provider=v8",
    "--coverage.reporter=json",
    "--coverage.reportOnFailure",
    `--coverage.reportsDirectory=${reportsDirectory}`,
    ...INCLUDE.map((pattern) => `--coverage.include=${pattern}`),
    ...EXCLUDE.map((pattern) => `--coverage.exclude=${pattern}`),
    ...(subprocess ? ["--coverage.autoAttachSubprocess"] : []),
    ...extra,
  ];
}

const at = (position) => `${position.line}:${position.column}`;

/**
 * Merge Istanbul reports, one per lane, by source location. A statement or function is hit when
 * any lane ran it. `reports` maps a lane name to its parsed `coverage-final.json`; `root` makes the
 * file keys relative.
 *
 * Returns, per file: statement and function totals and hits, the statements each lane hit, and
 * the functions no lane ran (`name`, `line`). A file whose lanes disagree on its statement or
 * function locations (it changed between lane runs) has `inconsistent: true`.
 */
export function mergeCoverage(reports, root = REPO) {
  const files = new Map();
  for (const [lane, report] of Object.entries(reports)) {
    for (const [path, entry] of Object.entries(report)) {
      const key = relative(root, path).replaceAll("\\", "/");
      const file =
        files.get(key) ??
        files
          .set(key, { statements: new Map(), functions: new Map(), byLane: {}, lanes: 0 })
          .get(key);
      const statementsBefore = file.statements.size;
      const functionsBefore = file.functions.size;
      let laneHits = 0;
      for (const [id, location] of Object.entries(entry.statementMap ?? {})) {
        const where = `${at(location.start)}-${at(location.end)}`;
        const hits = entry.s?.[id] ?? 0;
        if (hits > 0) laneHits += 1;
        file.statements.set(where, (file.statements.get(where) ?? 0) + hits);
      }
      for (const [id, fn] of Object.entries(entry.fnMap ?? {})) {
        const start = (fn.decl ?? fn.loc).start;
        const where = at(start);
        const known = file.functions.get(where) ?? { name: fn.name, line: start.line, hits: 0 };
        known.hits += entry.f?.[id] ?? 0;
        file.functions.set(where, known);
      }
      if (
        file.lanes > 0 &&
        (file.statements.size !== statementsBefore || file.functions.size !== functionsBefore)
      ) {
        file.inconsistent = true;
      }
      file.lanes += 1;
      file.byLane[lane] = laneHits;
    }
  }
  const merged = {};
  for (const [key, file] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const functions = [...file.functions.values()];
    merged[key] = {
      statements: {
        total: file.statements.size,
        hit: [...file.statements.values()].filter((hits) => hits > 0).length,
      },
      functions: { total: functions.length, hit: functions.filter((fn) => fn.hits > 0).length },
      statementsHitByLane: file.byLane,
      unhitFunctions: functions
        .filter((fn) => fn.hits === 0)
        .map((fn) => ({ name: fn.name, line: fn.line }))
        .sort((a, b) => a.line - b.line),
      ...(file.inconsistent ? { inconsistent: true } : {}),
    };
  }
  return merged;
}

/** Totals per package (`packages/<name>`), with the files in which no statement ran. */
export function summarize(merged) {
  const packages = new Map();
  for (const [path, file] of Object.entries(merged)) {
    const name = path.split("/").slice(0, 2).join("/");
    const row =
      packages.get(name) ??
      packages
        .set(name, {
          files: 0,
          unrunFiles: [],
          statements: 0,
          statementsHit: 0,
          functions: 0,
          functionsHit: 0,
        })
        .get(name);
    row.files += 1;
    if (file.statements.hit === 0) row.unrunFiles.push(path);
    row.statements += file.statements.total;
    row.statementsHit += file.statements.hit;
    row.functions += file.functions.total;
    row.functionsHit += file.functions.hit;
  }
  return Object.fromEntries([...packages].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Warnings for lane reports that do not describe one tree: `runs` maps a merged lane to its
 * `run.json` record (absent when unknown).
 */
export function driftWarnings(runs) {
  const warnings = [];
  const known = Object.entries(runs).filter(([, run]) => run !== undefined);
  const unknown = Object.keys(runs).filter((lane) => runs[lane] === undefined);
  if (unknown.length > 0) warnings.push(`no run record for ${unknown.join(", ")}`);
  if (new Set(known.map(([, run]) => run.commit)).size > 1) {
    const commits = known.map(([lane, run]) => `${lane} ${run.commit.slice(0, 9)}`).join(", ");
    warnings.push(`lanes ran at different commits: ${commits}`);
  }
  const dirty = known.filter(([, run]) => run.dirty).map(([lane]) => lane);
  if (dirty.length > 0) warnings.push(`ran on a dirty tree: ${dirty.join(", ")}`);
  return warnings;
}

/** Tracked files the name count reads; binary and lock files hold no references. */
const COUNTED = /\.(?:[cm]?[jt]sx?|json|md|ya?ml|html|css)$/u;

/** How often each identifier-shaped word occurs across the tracked text files. */
export function wordCounts(root = REPO) {
  const counts = new Map();
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => COUNTED.test(path) && !path.endsWith("pnpm-lock.yaml"));
  for (const path of files) {
    let text;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue; // deleted in the worktree
    }
    for (const word of text.match(/[A-Za-z_$][\w$]*/gu) ?? []) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * API that code outside the repo calls by name: the Node builtins the browser guest emulates for
 * guest programs, and the catalog library and generator inputs authored projects use
 * (PURGE.md, known false positives).
 */
const EXTERNAL_SURFACES = [
  /^packages\/browser-runtime\/src\/node\/guest\/builtins\//u,
  /^packages\/catalog\/src\/(?:solid|recipes|blueprints|templates|stubs)\//u,
];

/**
 * Functions of `merged` that no lane ran and whose name `counts` sees exactly once, outside
 * `EXTERNAL_SURFACES`. The coverage
 * provider suffixes a repeated name (`release_2`); such a name and an anonymous one are skipped.
 */
export function deadFunctions(merged, counts) {
  const dead = [];
  for (const [file, entry] of Object.entries(merged)) {
    if (EXTERNAL_SURFACES.some((surface) => surface.test(file))) continue;
    for (const fn of entry.unhitFunctions) {
      if (!/^[A-Za-z_$][\w$]*$/u.test(fn.name) || /_\d+$/u.test(fn.name)) continue;
      if (counts.get(fn.name) === 1) dead.push({ file, name: fn.name, line: fn.line });
    }
  }
  return dead;
}

function runLane(lane, reportsDirectory, options) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(
      join(REPO, "node_modules", ".bin", "vitest"),
      laneVitestArgs(lane, reportsDirectory, options),
      {
        cwd: REPO,
        stdio: "inherit",
        env: {
          ...process.env,
          NODE_OPTIONS: [process.env.NODE_OPTIONS, `--max-old-space-size=${LANE_HEAP_MB}`]
            .filter(Boolean)
            .join(" "),
        },
      },
    );
    const finish = (exit) =>
      done({ lane, exit, seconds: Math.round((Date.now() - started) / 1000) });
    child.on("error", () => finish(1));
    child.on("close", (code) => finish(code ?? 1));
  });
}

const git = (...args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();

async function main(argv) {
  const split = argv.indexOf("--");
  const own = split === -1 ? argv : argv.slice(0, split);
  const extra = split === -1 ? [] : argv.slice(split + 1);
  const value = (flag) => {
    const index = own.indexOf(flag);
    return index === -1 ? undefined : own[index + 1];
  };
  const lanes = (value("--lanes") ?? Object.keys(LANES).join(",")).split(",").filter(Boolean);
  const unknown = lanes.filter((lane) => !Object.hasOwn(LANES, lane));
  if (unknown.length > 0 || lanes.length === 0) {
    console.error(
      `coverage-lanes: unknown lanes ${unknown.join(", ")}; known: ${Object.keys(LANES).join(", ")}`,
    );
    return 2;
  }
  const out = resolve(
    REPO,
    value("--out") ??
      join(".karst", "performance-work", `coverage-lanes-${new Date().toISOString().slice(0, 10)}`),
  );
  const subprocess = own.includes("--subprocess");
  const mergeOnly = own.includes("--merge-only");
  const findDead = own.includes("--dead");
  mkdirSync(out, { recursive: true });

  const runPath = join(out, "run.json");
  const records = existsSync(runPath) ? JSON.parse(readFileSync(runPath, "utf8")).lanes : {};
  const runs = [];
  if (!mergeOnly) {
    const tree = {
      commit: git("rev-parse", "HEAD"),
      dirty: git("status", "--porcelain") !== "",
      host: hostname(),
      cpus: cpus().length,
      node: process.version,
      subprocess,
      vitestArguments: extra,
    };
    for (const lane of lanes) {
      console.error(`coverage-lanes: ${lane} lane, report in ${join(out, lane)}`);
      const loadAtStart = loadavg();
      const result = await runLane(lane, join(out, lane), { subprocess, extra });
      runs.push(result);
      records[lane] = {
        ...tree,
        exit: result.exit,
        seconds: result.seconds,
        loadAtStart,
        loadAtEnd: loadavg(),
      };
      writeFileSync(runPath, `${JSON.stringify({ lanes: records }, null, 2)}\n`);
    }
  }

  const reports = {};
  for (const lane of Object.keys(LANES)) {
    const path = join(out, lane, "coverage-final.json");
    if (existsSync(path)) reports[lane] = JSON.parse(readFileSync(path, "utf8"));
  }
  const missing = lanes.filter((lane) => !Object.hasOwn(reports, lane));
  const merged = mergeCoverage(reports);
  const packages = summarize(merged);
  writeFileSync(
    join(out, "merged.json"),
    `${JSON.stringify({ lanes: Object.keys(reports), packages, files: merged }, null, 1)}\n`,
  );
  const warnings = driftWarnings(
    Object.fromEntries(Object.keys(reports).map((lane) => [lane, records[lane]])),
  );

  const percent = (hit, total) =>
    total === 0 ? "   -" : `${Math.round((100 * hit) / total)}%`.padStart(4);
  console.log(`\nlanes merged: ${Object.keys(reports).join(", ") || "none"}`);
  for (const run of runs) console.log(`  ${run.lane}: exit ${run.exit}, ${run.seconds} s`);
  console.log(
    "\npackage                      files  unrun  statements  functions  functions never run",
  );
  for (const [name, row] of Object.entries(packages)) {
    console.log(
      `${name.padEnd(28)} ${String(row.files).padStart(5)}  ${String(row.unrunFiles.length).padStart(5)}  ` +
        `${percent(row.statementsHit, row.statements).padStart(10)}  ${percent(row.functionsHit, row.functions).padStart(9)}  ` +
        `${String(row.functions - row.functionsHit).padStart(19)}`,
    );
  }
  console.log(
    `\n${relative(REPO, join(out, "merged.json"))} lists each file's functions that no lane ran.`,
  );
  if (findDead) {
    const dead = deadFunctions(merged, wordCounts());
    writeFileSync(join(out, "dead.json"), `${JSON.stringify(dead, null, 1)}\n`);
    console.log(`\n${dead.length} functions no lane ran are named only at their definition:`);
    for (const fn of dead) console.log(`  ${fn.file}:${fn.line} ${fn.name}`);
  }
  for (const warning of warnings) console.error(`coverage-lanes: warning: ${warning}`);
  if (missing.length > 0) {
    console.error(`coverage-lanes: no report for ${missing.join(", ")}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
