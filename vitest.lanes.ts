// vitest.lanes.ts — the one builder behind the off-default lanes: `vitest.slow.config.ts`
// (`pnpm test:slow`) and `vitest.browser.config.ts` (`pnpm test:browser`), and the loopback
// and worker lanes `vitest.loopback.config.ts` (`pnpm test:loopback`) and `vitest.worker.config.ts`
// (`pnpm test:worker`), which run files again in another boundary mode rather than partitioning
// them.
//
// WHY LANES AT ALL. A test file cannot split across workers or shards, so the slowest single file
// is a hard floor on the entire suite: `fuel-calibration.test.ts` alone ran ~143s of a 1930s
// total, and no worker count and no `--shard` value beats it. Sharding divides *work*; it cannot
// divide a *file*. The only way past a floor is to run the heavy files in their own lane.
//
// NOTHING IS DROPPED. Members are listed once in `vitest.shared.ts` (`SLOW_TESTS`,
// `BROWSER_TESTS`); the default lane excludes exactly what these lanes include, from those same
// lists, so they cannot drift. `scripts/lint-test-gates.mjs` proves the UNION of all lanes still
// collects every tracked `*.test.ts` — a file that fell out of every lane would be a hard lint
// failure. A lane reschedules coverage; it does not reduce it.
//
// This is deliberately NOT a project-per-package glob like the root config. Only packages that
// own members appear, and each `include` is the exact file list rather than a pattern: a pattern
// would quietly adopt future files that nobody measured, and lane membership is a measured
// decision.
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import {
  DEFAULT_CPU_SHARE,
  DEFAULT_WORKER_MEMORY,
  memoryCappedWorkers,
  ROOT_SILENT,
  membersUnder,
  sharedSetupFiles,
  sharedGlobalSetup,
  sharedTest,
  solidEcosystemInline,
  solidForkChildEnvironment,
  solidForkTestAliases,
  solidForkDefines,
} from "./vitest.shared";

const ROOT = dirname(fileURLToPath(import.meta.url));

/** Directories whose package config sets `solidForkChildEnvironment`. */
const CHILD_ENVIRONMENT_DIRS = new Set([
  "packages/authoring-surface",
  "packages/client-compiler",
  "packages/client-runtime",
  "packages/app-host",
]);

/** Directories whose tests run the project-service runtime fixture (`project-dependencies-fixture.ts`, `product-shell.ts`). */
const PROJECT_SERVICE_FIXTURE_DIRS = new Set([
  "packages/app-host",
  "packages/authoring",
  "packages/browser-runtime",
  "packages/cli",
  "packages/client-compiler",
  "packages/project-service",
]);

/** The workspace directory that owns a member: `packages/<name>`. */
const ownerDir = (path: string): string => path.split("/").slice(0, 2).join("/");

export function laneConfig(input: {
  /** Project-name suffix, e.g. `slow` gives `@karst/cli (slow)`. */
  readonly label: string;
  /** The lane's members, repo-relative. */
  readonly tests: readonly string[];
  /**
   * The long poles, started first, longest expected first. Lane wall is at least the longest file
   * plus its start offset, and Vitest's own `BaseSequencer` orders by PROJECT NAME before
   * duration: on 2026-09-24 the 590s `local-process-lifecycle` waited 219s for a worker because
   * `@karst/project-service` sorts after `cli`, `client-compiler` and `authoring`. The Vitest
   * duration cache cannot fix that either: ci-local runs in a fresh snapshot without it, and a
   * selected single-case run overwrites a file's cached duration. So the order is checked in.
   * Files not listed keep Vitest's order after these.
   */
  readonly first: readonly string[];
  /**
   * The lane's CPU share and the memory one member file takes (`memoryCappedWorkers`). Defaults to
   * `DEFAULT_CPU_SHARE` and `DEFAULT_WORKER_MEMORY`.
   */
  readonly workers?: { readonly cpuShare: number; readonly workerMemory: number };
  /** Environment the lane adds to every member (the loopback lane's boundary mode). */
  readonly env?: Readonly<Record<string, string>>;
}) {
  const {
    label,
    tests,
    first,
    workers = { cpuShare: DEFAULT_CPU_SHARE, workerMemory: DEFAULT_WORKER_MEMORY },
    env = {},
  } = input;
  for (const path of first) {
    if (!tests.includes(path)) {
      throw new Error(
        `vitest.lanes.ts: ${label} first-order entry "${path}" is not a ${label} lane member.`,
      );
    }
  }

  class LongestFirstSequencer extends BaseSequencer {
    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
      const rank = (spec: TestSpecification): number => {
        const index = first.indexOf(relative(ROOT, spec.moduleId));
        return index === -1 ? first.length : index;
      };
      // Array sort is stable, so unlisted files keep the base order.
      return (await super.sort(files)).sort((a, b) => rank(a) - rank(b));
    }
  }

  const dirs = [...new Set(tests.map(ownerDir))].sort();
  return defineConfig({
    test: {
      // The lane's shared pool cap. Set at the root rather than per project: every project
      // extends this config and inherits it, and a CLI `--maxWorkers` replaces it for all of
      // them, so ad hoc narrower runs keep working.
      maxWorkers: memoryCappedWorkers(workers.cpuShare, workers.workerMemory),
      sequence: { sequencer: LongestFirstSequencer },
      silent: ROOT_SILENT,
      projects: dirs.map((dir) => {
        const { name } = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
        return {
          // NOT `extends` the package's own config: that config EXCLUDES these very files, and
          // extending it would hand us an empty lane. The settings that matter for correctness
          // are re-stated instead. The lane root IS extended: under Vitest 5 a project that does
          // not extend it takes its own default `maxWorkers` (CPUs - 1), not the lane cap.
          extends: true,
          root: join(ROOT, dir),
          // The standalone lane projects do not inherit the package or root project config. Keep
          // the copied Solid fork's source aliases and build flags here as well, or its upstream
          // entry's @solidjs/signals import falls through to Node package resolution.
          // A copy per project: Vitest deletes each define key from the object it is given, so a
          // shared object leaves every later project without `__DEV__`.
          define: { ...solidForkDefines },
          resolve: { alias: solidForkTestAliases },
          test: {
            name: `${name} (${label})`,
            include: membersUnder(tests, dir),
            exclude: sharedTest.exclude,
            deps: sharedTest.deps,
            setupFiles: sharedSetupFiles,
            globalSetup: [
              ...sharedGlobalSetup,
              // Rebuild the project-service runtime fixture once when its sources changed, so a
              // directly selected file never runs bytes the checkout no longer has.
              ...(PROJECT_SERVICE_FIXTURE_DIRS.has(dir)
                ? [join(ROOT, "packages/project-service/test/project-service-runtime.setup.mjs")]
                : []),
              // Cold image assembly can rebuild the pinned release. Complete it once before
              // browser cases start their clocks, and surface a build refusal as setup failure.
              ...(label === "browser" && dir === "packages/browser-runtime"
                ? [join(ROOT, "packages/browser-runtime/harness/src/prepare-image.ts")]
                : []),
            ],
            // The shared environment, and for packages whose own config sets it the fork's: their
            // tsx children need its globals and runtime tsconfig, which this standalone project
            // does not inherit.
            env: {
              ...sharedTest.env,
              ...env,
              ...(CHILD_ENVIRONMENT_DIRS.has(dir)
                ? solidForkChildEnvironment(join(ROOT, dir, "tsconfig.runtime.json"))
                : {}),
            },
            // These lanes exist BECAUSE their members are heavy, and the slow lane once ran them
            // on vitest's 5s default — the setting sized for the unit lane it was split out of.
            // Under its own concurrency a case that measures 600-760ms standalone was killed at
            // 6226ms, reding the whole job for a reason that has nothing to do with the assertion.
            //
            // 60s is the lane's runner-level hang budget under concurrent heavy files. Cases that
            // measure a specific timing contract keep declaring it locally, and those explicit
            // budgets still win.
            testTimeout: 60_000,
            server: { deps: { inline: solidEcosystemInline } },
          },
        };
      }),
    },
  });
}
