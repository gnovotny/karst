// vitest.config.ts — the ONE test lane.
//
// Before this file, `pnpm test` was `pnpm -r test`: 26 independent vitest invocations, each
// sizing its OWN worker pool from `availableParallelism()`. pnpm runs several package scripts
// concurrently, so the machine saw roughly `concurrency × cores` workers on `cores` CPUs and
// thrashed. That was not a tuning nit — it was measured, and paid for twice:
//
//   · ENVIRONMENT.md records `fluency-gate.test.ts` at 5–8s idle but **53s under `pnpm -r`
//     worker contention**. A 7–10× penalty on wall-clock.
//   · Suites began timing out nondeterministically, and the fix each time was to raise a budget
//     (`catalog`'s 20s `testTimeout` names "full-parallel CPU contention" outright). Every such
//     raise converts a scheduling defect into a permanently weaker assertion.
//
// `projects` replaces the 26 pools with ONE. Two properties of Vitest (measured on 4.1.9, read
// from the 5.0 pool and config resolution) carry this config:
//
//   1. ONE GLOBAL QUEUE. Files from different projects interleave and peak concurrent files
//      equals `maxWorkers` exactly — the pool stays full without ever oversubscribing. Projects
//      share one queue only when they share `sequence.groupOrder` and `maxWorkers`; Vitest refuses
//      a group whose projects disagree on `maxWorkers`.
//   2. ROOT `test` OPTIONS DO NOT REACH THESE PROJECTS. Each extends its package's
//      `vitest.config.ts`, not this file, so a `test.exclude`, `test.testTimeout` or `test.silent`
//      set here is ignored by every project. (A Vitest 5 inline project with `extends: true`, the
//      default, inherits this file; the off-default lanes in `vitest.lanes.ts` rely on that.)
//      This is why the project list is GENERATED rather than written as the obvious
//      `projects: ["packages/*"]` glob: shared defaults have to be attached to each project entry,
//      and generating them keeps one definition instead of 26 copies drifting apart.
//
// COLLECTION IS DEFINED HERE AND IN PER-PACKAGE CONFIGS, NEVER IN package.json SCRIPTS. A second
// lane that collects a different file set than the one CI gates on is the exact silence
// `scripts/lint-test-gates.mjs` exists to abolish (leg ②): an uncollected file reports as
// neither passed nor skipped, but as nothing at all. So `lint-test-gates` check 3 asks vitest itself
// (`vitest list --filesOnly --json`) instead of regex-modelling a script string, and it compares
// that set against git BOTH ways — a file tracked but uncollected is a silence, and a file
// collected but untracked is a phantom (see `DIST_EXCLUDE` below).
//
// Per-package `test` scripts stay bare `vitest run`: `pnpm --filter <pkg> test` is still the
// right inner loop for one package, it now reads the same per-package config this lane extends,
// and the live CI jobs' `exec vitest run` bypass stays sound (lint-test-gates check 2 verifies that).
import { existsSync, globSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import {
  DEFAULT_CPU_SHARE,
  DEFAULT_WORKER_MEMORY,
  memoryCappedWorkers,
  ROOT_SILENT,
  sharedSetupFiles,
  solidForkTestAliases,
  solidForkDefines,
} from "./vitest.shared";

const ROOT = dirname(fileURLToPath(import.meta.url));
// A file is not always one runnable process: boundary and publication suites
// spawn lint/tsx/build children. Seven Vitest workers on the 8-CPU reference
// host therefore oversubscribed the machine and starved unchanged 5s contracts.
// Backlog #401 established one shared capped pool for the general lane, and
// #586 removed server-host's serial exception. The current disposable-local
// posture favors lane throughput: use 75% of available workers (`DEFAULT_CPU_SHARE`, shared with
// the slow lane), fewer when memory is short (`memoryCappedWorkers`), and give cases 60 seconds
// under that shared load before Vitest classifies them as hung.
const ROOT_TEST_TIMEOUT_MS = 60_000;
// Read once: every project must carry the same `maxWorkers` to share one queue.
const ROOT_MAX_WORKERS = memoryCappedWorkers(DEFAULT_CPU_SHARE, DEFAULT_WORKER_MEMORY);
const ROOT_INLINE_DEPS = [
  /solid-kernel/u,
  /@solidjs\/web/u,
  /@solidjs\/router/u,
  /@kobalte\//u,
  /@solid-primitives\//u,
] as const;

/**
 * Packages with their own lane instead of a project here. `@karst/solid-kernel` (the vendored Solid
 * fork and its upstream suite) runs as `pnpm test:solid-kernel`, explicitly when that package
 * changes (HUMAN, 2026-11-09).
 */
const OWN_LANE_DIRS = new Set([join("packages", "solid-kernel")]);

/** Every workspace package that declares a repository Vitest project. */
const projectDirs = [
  ...readdirSync(join(ROOT, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join("packages", entry.name))
    .sort(),
].filter(
  (dir) =>
    !OWN_LANE_DIRS.has(dir) &&
    existsSync(join(ROOT, dir, "package.json")) &&
    existsSync(join(ROOT, dir, "vitest.config.ts")),
);

// Isolation is the largest avoidable cost in an import-heavy package: `@karst/authoring` spent 37%
// of its lane reimporting one module graph per file. A package joins when every shared-worker case
// passes and the saving is measurable. Absent because shared workers fail them: client-compiler,
// client-runtime (hangs), browser-runtime, karst. Absent for no measurable saving: chat,
// browser-shell, db, atlas, style-engine, os. Absent because a 3s saving does not pay for a second
// project in the main process: helm, authoring-surface.
const SHARED_WORKER_DIRS = new Set(
  [
    "app-host",
    "authoring",
    "catalog",
    "cli",
    "nf-core",
    "nf-effects",
    "nf-interpreter",
    "nf-transform",
    "project-service",
    "server-operation",
  ].map((name) => join("packages", name)),
);
const NEEDS_OWN_WORKER = /\bvi\.(?:mock|doMock)\(|@isolated-worker\b/u;

/**
 * Test files under `dir` that cannot share a worker. A shared worker has already loaded the real
 * module when a file that replaces it starts, so the replacement never takes effect: a spy records
 * nothing and a fake never answers. Derived from the source so a new mock cannot land in a shared
 * worker by omission; `@isolated-worker` in a comment marks any other file, and states why.
 */
function filesNeedingOwnWorker(dir: string): string[] {
  const cwd = join(ROOT, dir);
  return globSync("**/*.{test,spec}.{ts,tsx}", { cwd, exclude: ["node_modules/**"] }).filter(
    (file) => NEEDS_OWN_WORKER.test(readFileSync(join(cwd, file), "utf8")),
  );
}

export default defineConfig({
  test: {
    silent: ROOT_SILENT,
    projects: projectDirs.flatMap((dir) => {
      // ABSOLUTE, never relative. Vitest resolves a relative `extends`/`root` against the invoking
      // CWD, not against this file — so `cd packages/nf-effects && vitest run` (which walks up to this
      // config) turned `packages/catalog/vitest.config.ts` into
      // `packages/nf-effects/packages/catalog/vitest.config.ts` and died at startup. Absolute paths
      // are invariant under every invocation.
      const own = join(ROOT, dir, "vitest.config.ts");
      // The project name drives reporter output and `--project=<name>` filtering. Vitest derives it
      // from package.json ONLY when a project entry supplies no inline `test` object; ours does, so
      // the name must be set explicitly or the projects render as `[0]`, `[1]`, … across 27 boxes.
      const { name } = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
      // Test-owning packages carry a `vitest.config.ts`, even when it adds nothing beyond
      // `vitest.shared.ts`. Ordinary generated application packages may be test-inert and are
      // excluded above. Package settings that matter for correctness live in this one file.
      // Root test options do not propagate into projects. Attach the measured worker posture to
      // every generated project — server-host INCLUDED, as of leg C. It used to be
      // the one exception (`sequence.groupOrder: 1` here, on top of the `maxWorkers: 1` its package
      // config sets) because its publication files spawn tsx/build children vitest cannot count as
      // workers (#401, #422).
      //
      // That exception was measured on a quiet box, root lane, built tree, and removed on the
      // evidence: it cost server-host's 120 files a 374s window for 41s of execution (11%), and
      // returning them to the shared pool left the FAILURE SET, the collected FILE SET and every
      // test count identical — 994 files · 18,600 passed · 597 skipped · 81 todo on both arms.
      // It was never a general rule either: 46 test files across 10 packages spawn children, and
      // the other 36 have always run in this pool — including harness's 18, which spawn whole
      // nested `vitest run` invocations, the heaviest child there is.
      //
      // The package config KEEPS `maxWorkers: 1`, and this entry overrides it for THIS lane only.
      // That is deliberate, not drift: package-local server-host runs still spawn publication and
      // boundary children that Vitest cannot count, while the root lane has one shared worker cap.
      //
      // Inline project options beat `extends` — asserted, not assumed. A CLI `--maxWorkers` is
      // silently ignored when a project sets one, so the arm was validated by computing peak
      // simultaneous server-host files from the JSON reporter: 1 (serial) -> 4 (pool width).
      const rootWorkerPosture = {
        maxWorkers: ROOT_MAX_WORKERS,
        testTimeout: ROOT_TEST_TIMEOUT_MS,
        silent: ROOT_SILENT,
      };
      const project = (test: {
        name: string;
        isolate?: false;
        include?: string[];
        exclude?: string[];
      }) => ({
        extends: own,
        root: join(ROOT, dir),
        define: solidForkDefines,
        resolve: { alias: solidForkTestAliases },
        test: {
          ...rootWorkerPosture,
          setupFiles: sharedSetupFiles,
          server: { deps: { inline: [...ROOT_INLINE_DEPS] } },
          ...test,
        },
      });
      if (!SHARED_WORKER_DIRS.has(dir)) return [project({ name })];
      const isolated = filesNeedingOwnWorker(dir);
      const shared = project({ name, isolate: false, exclude: isolated });
      if (isolated.length === 0) return [shared];
      return [shared, project({ name: `${name} (isolated)`, include: isolated })];
    }),
  },
});
