#!/usr/bin/env node
// scripts/ci-local.test.mjs — snapshot/install tax reporting (Step 1 of local-CI speed).
//
// The copy and `pnpm install` sit outside the per-step timer, so they were invisible.
// These cases pin the labels and that prepareWorkspace reports what it actually copied.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  formatElapsed,
  formatReapLine,
  formatSnapshotLine,
  formatTaxLine,
  isInstallCommand,
  isRunRootLive,
  parseGithubEnvFile,
  planRunRootReaping,
  prepareWorkspace,
  readOwnerPid,
  reapRunRoots,
  removeRunRoot,
  runCombo,
  writeOwnerMarker,
} from "./ci-local.mjs";

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
};
const eq = (actual, expected, what) => {
  if (actual !== expected)
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};

const scratchGit = (files, { untracked = {}, links = {} } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "karst-ci-local-src-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.email", "ci-local@test"], { cwd: root });
  execFileSync("git", ["config", "user.name", "ci-local"], { cwd: root });
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  for (const [rel, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    symlinkSync(target, join(root, rel));
  }
  execFileSync("git", ["add", "-A"], { cwd: root });
  for (const [rel, body] of Object.entries(untracked)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
};

check("formatElapsed uses one decimal second", () => {
  eq(formatElapsed(0), "0.0s", "zero");
  eq(formatElapsed(1234), "1.2s", "1234ms");
});

check("isInstallCommand matches the CI install step and nothing else", () => {
  assert.equal(isInstallCommand("pnpm install --frozen-lockfile"), true);
  assert.equal(isInstallCommand("  pnpm install"), true);
  assert.equal(isInstallCommand("pnpm test:all"), false);
  assert.equal(isInstallCommand("pnpm --filter @karst/authoring-surface install"), false);
});

check("formatSnapshotLine names file count and whether .git was copied", () => {
  eq(
    formatSnapshotLine({ elapsedMs: 3800, fileCount: 3179, copiedGit: true }),
    "ci-local: snapshot  3.8s  (3179 files + .git)",
    "with git",
  );
  eq(
    formatSnapshotLine({ elapsedMs: 100, fileCount: 2, copiedGit: false }),
    "ci-local: snapshot  0.1s  (2 files)",
    "without git",
  );
});

check("formatTaxLine always reports snapshot and omits install when it did not run", () => {
  eq(
    formatTaxLine({ snapshotMs: 3800, installMs: 12100 }),
    "ci-local: tax — snapshot 3.8s; install 12.1s",
    "both",
  );
  eq(
    formatTaxLine({ snapshotMs: 3800, installMs: null }),
    "ci-local: tax — snapshot 3.8s",
    "snapshot only",
  );
});

check("prepareWorkspace copies tracked + untracked files and reports the count", () => {
  const repo = scratchGit(
    { "src/a.ts": "export {}\n" },
    { untracked: { "src/b.ts": "export {}\n" } },
  );
  const workspace = mkdtempSync(join(tmpdir(), "karst-ci-local-dst-"));
  try {
    const stats = prepareWorkspace(workspace, repo);
    assert.equal(existsSync(join(workspace, "src/a.ts")), true, "tracked");
    assert.equal(existsSync(join(workspace, "src/b.ts")), true, "untracked");
    eq(stats.fileCount, 2, "fileCount");
    assert.equal(stats.copiedGit, true, "copiedGit");
    assert.equal(Number.isFinite(stats.elapsedMs) && stats.elapsedMs >= 0, true, "elapsedMs");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

check("prepareWorkspace copies a relative symlink verbatim", () => {
  const repo = scratchGit({ "AGENTS.md": "agents\n" }, { links: { "CLAUDE.md": "AGENTS.md" } });
  const workspace = mkdtempSync(join(tmpdir(), "karst-ci-local-link-"));
  try {
    prepareWorkspace(workspace, repo);
    assert.equal(lstatSync(join(workspace, "CLAUDE.md")).isSymbolicLink(), true, "symlink");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

check("prepareWorkspace does not copy gitignored node_modules", () => {
  const repo = scratchGit({
    "keep.ts": "export {}\n",
    ".gitignore": "node_modules\n",
  });
  mkdirSync(join(repo, "node_modules"));
  writeFileSync(join(repo, "node_modules", "secret.js"), "no\n");
  const workspace = mkdtempSync(join(tmpdir(), "karst-ci-local-nm-"));
  try {
    const stats = prepareWorkspace(workspace, repo);
    assert.equal(existsSync(join(workspace, "keep.ts")), true, "source");
    assert.equal(existsSync(join(workspace, ".gitignore")), true, "gitignore");
    assert.equal(existsSync(join(workspace, "node_modules")), false, "node_modules");
    eq(stats.fileCount, 2, "fileCount excludes gitignored node_modules");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

check("job environment persists between steps without dirtying the release snapshot", () => {
  const repo = scratchGit({ "source.ts": "export {}\n" });
  const runRoot = mkdtempSync(join(tmpdir(), "karst-ci-local-env-"));
  const workspace = join(runRoot, "jobs", "release");
  try {
    execFileSync("git", ["commit", "-qm", "fixture"], { cwd: repo });
    prepareWorkspace(workspace, repo);
    const clean = 'test -z "$(git status --porcelain)"';
    assert.equal(
      runCombo(
        "release",
        {
          steps: [
            { run: `echo 'KARST_CI_FIXTURE=carried' >> "$GITHUB_ENV"\n${clean}` },
            { run: `test "$KARST_CI_FIXTURE" = carried\n${clean}` },
          ],
        },
        null,
        false,
        workspace,
        null,
      ),
      0,
    );
    assert.equal(existsSync(join(workspace, ".ci-local-github")), false);
    writeFileSync(join(workspace, "untracked.ts"), "export {}\n");
    assert.equal(
      runCombo(
        "release",
        {
          steps: [{ run: clean }],
        },
        null,
        false,
        workspace,
        null,
      ),
      1,
      "actual source dirt still refuses",
    );
    assert.equal(existsSync(join(workspace, "untracked.ts")), true);
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

const planOnly = (steps) => {
  const runRoot = mkdtempSync(join(tmpdir(), "karst-ci-local-plan-"));
  try {
    return runCombo("plan", { steps }, null, true, join(runRoot, "jobs", "plan"), null);
  } finally {
    rmSync(runRoot, { recursive: true, force: true });
  }
};
const cacheKey =
  "image-${{ runner.os }}-${{ hashFiles('packages/browser-runtime/image-pins.json') }}";

check("a skipped host action may carry expressions the replay does not model", () => {
  eq(
    planOnly([
      {
        uses: "actions/cache@v4",
        with: { path: ".karst/browser-runtime-image/downloads/", key: cacheKey },
      },
      { run: "true" },
    ]),
    0,
    "planned",
  );
});

check("steps the replay consumes still refuse an unmodelled expression", () => {
  assert.throws(
    () => planOnly([{ run: "echo ${{ runner.os }}" }]),
    /step 1 command still contains/,
  );
  assert.throws(
    () => planOnly([{ uses: "actions/upload-artifact@v4", with: { name: cacheKey, path: "out" } }]),
    /step 1 with\.name still contains/,
  );
});

// Run-root reclamation. The leak these pin cost this machine 18G in kept roots; the reaper's
// whole job is to take those without ever taking a peer session's live one.

const HOUR = 60 * 60 * 1000;
const NOW = 1_700_000_000_000;
const deadRoot = (path, ageMs) => ({ path, mtimeMs: NOW - ageMs, live: false });

check("planRunRootReaping keeps the newest five dead roots and reaps the older rest", () => {
  const roots = Array.from({ length: 8 }, (_, i) => deadRoot(`/tmp/root-${i}`, (i + 2) * HOUR));
  const plan = planRunRootReaping(roots, { now: NOW });
  eq(plan.reap.length, 3, "reaped");
  eq(plan.kept.length, 5, "kept");
  assert.deepEqual(
    plan.reap.map((r) => r.path),
    ["/tmp/root-5", "/tmp/root-6", "/tmp/root-7"],
    "oldest three go",
  );
  eq(plan.kept[0].path, "/tmp/root-0", "newest kept first");
});

check("planRunRootReaping never reaps a live root, however old or many", () => {
  const roots = [
    { path: "/tmp/live-old", mtimeMs: NOW - 500 * HOUR, live: true },
    ...Array.from({ length: 9 }, (_, i) => deadRoot(`/tmp/dead-${i}`, (i + 2) * HOUR)),
  ];
  const plan = planRunRootReaping(roots, { now: NOW });
  assert.equal(
    plan.reap.some((r) => r.path === "/tmp/live-old"),
    false,
    "live root not reaped",
  );
  assert.deepEqual(
    plan.live.map((r) => r.path),
    ["/tmp/live-old"],
    "reported live",
  );
  eq(plan.reap.length, 4, "only dead roots beyond the newest five");
});

check("planRunRootReaping keeps a dead root younger than the minimum age", () => {
  const roots = Array.from({ length: 7 }, (_, i) => deadRoot(`/tmp/fresh-${i}`, 10 * 60 * 1000));
  const plan = planRunRootReaping(roots, { now: NOW });
  eq(plan.reap.length, 0, "nothing an hour old yet");
  eq(plan.kept.length, 7, "all kept");
  eq(
    planRunRootReaping(roots, { now: NOW, minAgeMs: 0 }).reap.length,
    2,
    "reapable once the floor is lifted",
  );
});

check("reapRunRoots matches mkdtemp-shaped run roots only", () => {
  const dir = mkdtempSync(join(tmpdir(), "karst-ci-local-reap-"));
  try {
    for (const name of ["karst-ci-local-AAAAAA", "karst-ci-local-src-abc123", "unrelated"]) {
      mkdirSync(join(dir, name));
    }
    writeFileSync(join(dir, "karst-ci-local-ZZZZZZ"), "a file, not a run root\n");
    // `now` is stated, not defaulted: a directory's mtimeMs carries sub-millisecond precision that
    // Date.now() truncates, so `now - mtimeMs` can be fractionally negative for a fresh fixture.
    const summary = reapRunRoots({
      dir,
      keep: 0,
      minAgeMs: 0,
      now: Date.now() + 1000,
      isLive: () => false,
    });
    assert.deepEqual(summary.reaped, [join(dir, "karst-ci-local-AAAAAA")], "only the run root");
    assert.equal(
      existsSync(join(dir, "karst-ci-local-src-abc123")),
      true,
      "test fixture dir survives",
    );
    assert.equal(existsSync(join(dir, "karst-ci-local-ZZZZZZ")), true, "same-shaped file survives");
    assert.equal(existsSync(join(dir, "unrelated")), true, "unrelated dir survives");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Go's module cache shape: a read-only directory holding read-only entries.
const readOnlyTree = (root) => {
  const cache = join(root, "jobs", "test", "gomodcache", "example.com", "mod@v1.0.0");
  mkdirSync(join(cache, "internal"), { recursive: true });
  writeFileSync(join(cache, "internal", "mod.go"), "package mod\n");
  writeFileSync(join(cache, "go.mod"), "module example.com/mod\n");
  for (const path of [join(cache, "internal", "mod.go"), join(cache, "go.mod")])
    chmodSync(path, 0o444);
  for (const path of [join(cache, "internal"), cache]) chmodSync(path, 0o555);
};

check("removeRunRoot removes a root holding read-only directories", () => {
  const root = mkdtempSync(join(tmpdir(), "karst-ci-local-rm-"));
  readOnlyTree(root);
  assert.throws(
    () => rmSync(root, { recursive: true, force: true }),
    /EACCES|EPERM/,
    "plain rmSync refuses",
  );
  removeRunRoot(root);
  assert.equal(existsSync(root), false, "run root gone");
});

check("reapRunRoots reclaims a dead root holding read-only directories", () => {
  const dir = mkdtempSync(join(tmpdir(), "karst-ci-local-reap3-"));
  try {
    const dead = join(dir, "karst-ci-local-DEADro");
    mkdirSync(dead);
    readOnlyTree(dead);
    const summary = reapRunRoots({
      dir,
      keep: 0,
      minAgeMs: 0,
      now: Date.now() + 1000,
      isLive: () => false,
    });
    assert.deepEqual(summary.reaped, [dead], "reported reclaimed");
    assert.equal(existsSync(dead), false, "dead root gone");
  } finally {
    removeRunRoot(dir);
  }
});

check("reapRunRoots leaves a live root and reports what it did", () => {
  const dir = mkdtempSync(join(tmpdir(), "karst-ci-local-reap2-"));
  try {
    const live = join(dir, "karst-ci-local-LIVEaa");
    const dead = join(dir, "karst-ci-local-DEADaa");
    mkdirSync(live);
    mkdirSync(dead);
    const summary = reapRunRoots({
      dir,
      keep: 0,
      minAgeMs: 0,
      now: Date.now() + 1000,
      isLive: (path) => path === live,
    });
    assert.equal(existsSync(live), true, "live root untouched");
    assert.equal(existsSync(dead), false, "dead root reclaimed");
    assert.deepEqual(summary.live, [live], "live reported");
    eq(
      formatReapLine(summary),
      "ci-local: reclaimed 1 stale run root(s) (kept 0 recent, 1 live)",
      "line",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

check("the owner marker decides liveness: a gone pid is dead, a running ci-local is not", () => {
  const root = mkdtempSync(join(tmpdir(), "karst-ci-local-owner-"));
  try {
    eq(readOwnerPid(root), null, "no marker yet");
    writeOwnerMarker(root, 2 ** 31 - 1); // above any pid_max: nothing to find in /proc
    eq(readOwnerPid(root), 2 ** 31 - 1, "round-trip");
    assert.equal(isRunRootLive(root), false, "owner gone");

    // Wait until exec exposes the child command line before testing owner liveness.
    const pid = Number(
      execFileSync(
        "bash",
        [
          "-c",
          [
            "node -e 'setTimeout(() => {}, 30000)' ci-local.mjs >/dev/null 2>&1 & pid=$!",
            "for ((attempt=0; attempt<100; attempt++)); do",
            '  if grep -aq \'ci-local.mjs\' "/proc/$pid/cmdline"; then echo "$pid"; exit 0; fi',
            "  sleep 0.01",
            "done",
            "exit 1",
          ].join("\n"),
        ],
        {
          encoding: "utf8",
        },
      ).trim(),
    );
    try {
      writeOwnerMarker(root, pid);
      assert.equal(isRunRootLive(root), true, "owner alive");
    } finally {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }

    writeFileSync(join(root, ".ci-local-owner.json"), "{not json\n");
    eq(readOwnerPid(root), null, "malformed marker reads as no marker");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check(
  "a markerless root a live process sits in is left alone — that is a peer on the old code",
  () => {
    if (!existsSync("/proc/self")) return; // the process scan has no authority without /proc
    const dir = mkdtempSync(join(tmpdir(), "karst-ci-local-legacy-"));
    const older = join(dir, "karst-ci-local-OLDaaa");
    mkdirSync(older);
    // bash starts IN the root, so the forked child inherits that cwd immediately. `cd X && sleep &`
    // would race: the subshell forks first and cds after, leaving a window with the old cwd.
    const pid = Number(
      execFileSync("bash", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], {
        cwd: older,
        encoding: "utf8",
      }).trim(),
    );
    try {
      assert.equal(isRunRootLive(older), true, "referenced by a live process");
      const summary = reapRunRoots({ dir, keep: 0, minAgeMs: 0, now: Date.now() + 1000 });
      assert.equal(existsSync(older), true, "not reclaimed");
      assert.deepEqual(summary.reaped, [], "nothing reaped");
    } finally {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

check("GITHUB_ENV parser reads KEY=value, last assignment wins, and ignores blanks", () => {
  const env = parseGithubEnvFile(
    ["PGHOST=127.0.0.1", "", "PGPORT=54329", "PGUSER=spike", "PGPORT=54330"].join("\n"),
  );
  assert.deepEqual(env, {
    PGHOST: "127.0.0.1",
    PGPORT: "54330",
    PGUSER: "spike",
  });
});

check("GITHUB_ENV parser reads a heredoc block", () => {
  const env = parseGithubEnvFile(
    ["NOTE<<EOF", "line one", "line two", "EOF", "PGDATABASE=zu"].join("\n"),
  );
  assert.equal(env.NOTE, "line one\nline two");
  assert.equal(env.PGDATABASE, "zu");
});

check("GITHUB_ENV parser treats an empty file as no bindings", () => {
  assert.deepEqual(parseGithubEnvFile(""), {});
  assert.deepEqual(parseGithubEnvFile("\n\n"), {});
});

check("GITHUB_ENV parser skips lines without a key", () => {
  const env = parseGithubEnvFile("=novalue\nPGPASSWORD=secret\n");
  assert.deepEqual(env, { PGPASSWORD: "secret" });
});

check("release-qualification runs the pnpm-only standalone proof on dispatch", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("\n  release-qualification:");
  assert.notEqual(start, -1, "release-qualification job");
  const nextJobOffset = workflow.slice(start + 1).search(/\n  [A-Za-z0-9_-]+:/u);
  const job = workflow.slice(start, nextJobOffset === -1 ? undefined : start + 1 + nextJobOffset);
  assert.match(job, /if: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}/);
  assert.match(
    job,
    /node tools\/standalone-distribution\/run\.mjs [^\n]*--managers pnpm --installed-project-proof no-database-server\n/,
  );
  assert.doesNotMatch(job, /--managers [^\n]*npm,/);
});

check("installed-proof runs both gated installed-release files on routine events", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("\n  installed-proof:");
  assert.notEqual(start, -1, "installed-proof job");
  const nextJobOffset = workflow.slice(start + 1).search(/\n  [A-Za-z0-9_-]+:/u);
  const job = workflow.slice(start, nextJobOffset === -1 ? undefined : start + 1 + nextJobOffset);
  // Routine push and pull-request runs; only the public mirror gates it off (ci.yml header).
  assert.doesNotMatch(
    job,
    /\n    if: (?!\$\{\{ github\.event\.repository\.name != 'karst' \}\}\n)/u,
    "no event condition",
  );
  assert.match(job, /\n          INSTALLED_PROOF: "1"/);
  assert.match(job, /EXPORT_INSTALL_PROOF: "1"/);
  assert.match(
    job,
    /vitest run -c vitest\.browser\.config\.ts --project '@karst\/cli \(browser\)' \\\n\s+packages\/cli\/test\/installed-product\.gate\.test\.ts \\\n\s+packages\/cli\/test\/export-install\.gate\.test\.ts[\s\S]*--outputFile\.json=\.vitest-reports\/installed-proof\.json/,
  );
  for (const gate of ["INSTALLED_PROOF", "EXPORT_INSTALL_PROOF"]) {
    assert.match(
      job,
      new RegExp(
        `node scripts/assert-live-ran\\.mjs ${gate} \\.vitest-reports/installed-proof\\.json`,
      ),
    );
  }
});

if (failures > 0) {
  console.error(`ci-local.test: ${failures} failure(s)`);
  process.exitCode = 1;
} else {
  console.log("ci-local.test: snapshot/install tax reporting passed");
}
