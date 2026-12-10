// vitest.shared.ts — the test options EVERY project shares.
//
// One definition, imported by all 27 per-package `vitest.config.ts` files. Vitest does not
// propagate root-level `test` options into projects (measured: a root `exclude`/`testTimeout` is
// silently ignored by every project), so "shared" has to mean *imported*, not *inherited*.
import { readFileSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { defaultExclude } from "vitest/config";

const REPOSITORY_ROOT = fileURLToPath(new URL(".", import.meta.url));

/**
 * Vitest 4's default `exclude` is ONLY `node_modules` and `.git` — `dist` is NOT excluded, and the
 * default `include` matches `.js` as well as `.ts`. So a `pnpm build` that emits test files into
 * `dist/` gets them collected and run a SECOND time against stale output, as failures belonging to
 * no source file. This repo carries 24 `dist/` directories of gitignored build output that nothing
 * consumes (every `@karst/*` export resolves to `src/`), so excluding it costs nothing and closes
 * the trap. `scripts/lint-test-gates.mjs` reports any collected-but-untracked file as a backstop.
 */
/**
 * The CPU share of the default project (`vitest.config.ts`) and the slow lane (`vitest.lanes.ts`).
 * A file is not always one process: heavy files start their own project service, host child,
 * Chrome or Pi. Uncapped, the slow lane ran `availableParallelism() - 1` workers, and on 2026-10-06
 * that load contributed to a host OOM.
 */
export const DEFAULT_CPU_SHARE = 0.75;

/**
 * Lane memory per default or slow worker. The slow lane's available memory fell from 18.0 GB to
 * 1.2 GB under 15 workers on 2026-09-24 (`KNOWN-SLOW.md`), about 1.1 GB per worker, while it
 * still held the Chrome files that later moved to the browser lane. The default lane is unmeasured.
 */
export const DEFAULT_WORKER_MEMORY = 2 ** 30;

/**
 * The browser lane's CPU share (HUMAN, 2026-10-22). Its runs at 75% and at 50% of 16 workers were
 * both stopped for memory pressure on a 27 GB host, so the memory cap below applies as well.
 */
export const BROWSER_CPU_SHARE = 0.5;

/**
 * Lane memory per browser worker. Measured 2026-10-22 (PSS, four workers): the lane peaked at
 * 14.3 GB, a worker itself at 1.6-2.1 GB; its Chrome, project-service and Pi children and the main
 * process make up the rest, about 3.6 GB per worker in all.
 */
export const BROWSER_WORKER_MEMORY = 3.5 * 2 ** 30;

/**
 * Lane workers: `cpuShare` of the cores, narrowed so each worker has `workerMemory` of the memory
 * available when the lane starts (Linux `MemAvailable`). At least one. A CPU-only cap lets a lane
 * whose files each take gigabytes run the host out of memory first. The load average is not used:
 * lanes run back to back, so it would still carry the previous lane's load (HUMAN, 2026-10-29).
 */
export function laneWorkerCount(
  cores: number,
  availableMemory: number,
  cpuShare: number,
  workerMemory: number,
): number {
  const cpuCap = Math.floor(cores * cpuShare);
  return Math.max(1, Math.min(cpuCap, Math.floor(availableMemory / workerMemory)));
}

const LANE_WORKERS = Symbol.for("karst.lane-workers");

/**
 * `laneWorkerCount` for this host, computed once per process. Vitest evaluates the config file again
 * for each `extends: true` project, and free memory moves between evaluations; projects that
 * disagree on `maxWorkers` make Vitest refuse the whole lane. A CLI `--maxWorkers` replaces it in
 * the off-default lanes.
 */
export function memoryCappedWorkers(cpuShare: number, workerMemory: number): number {
  const process = globalThis as { [LANE_WORKERS]?: number };
  return (process[LANE_WORKERS] ??= laneWorkerCount(
    availableParallelism(),
    freemem(),
    cpuShare,
    workerMemory,
  ));
}

/**
 * Console output of passing tests is dropped; a failing test's output is kept. Lane files print
 * measurement lines and failure dumps of tens of kilobytes, which the main process otherwise holds
 * for its reporters. Root-level only: a reporter option, read from the root config.
 */
export const ROOT_SILENT = "passed-only" as const;

/**
 * Node's module compile cache (V8 code caches on disk) for every lane's test workers and the host
 * children and Workers they start, which inherit it through their environment, as `karst start`
 * exports one (`enableReleaseCompileCache`, `packages/cli/src/bin.ts`). It persists across runs, in
 * this checkout's gitignored `.karst/`; a value already in the environment is kept. Node keys an
 * entry by module path and type under a subdirectory per Node version, architecture and user, and
 * rejects one whose source size or CRC-32 differs, so a stale entry costs a recompile, not stale
 * code. Node never prunes it; `scripts/test-compile-cache.setup.mjs` does.
 */
export const OWN_TEST_COMPILE_CACHE = resolve(
  REPOSITORY_ROOT,
  ".karst/test-fixtures/node-compile-cache",
);
export const TEST_COMPILE_CACHE = process.env.NODE_COMPILE_CACHE || OWN_TEST_COMPILE_CACHE;

/**
 * Global setup every project in every lane runs: the agent prompt module regenerated from its
 * Markdown (`scripts/prompt-fragments.setup.mjs`) and the compile cache pruned
 * (`scripts/test-compile-cache.setup.mjs`). A package config that sets its own `globalSetup` lists
 * these first.
 */
export const sharedGlobalSetup = [
  resolve(REPOSITORY_ROOT, "scripts/prompt-fragments.setup.mjs"),
  resolve(REPOSITORY_ROOT, "scripts/test-compile-cache.setup.mjs"),
];

export const sharedTest = {
  exclude: [...defaultExclude, "**/dist/**"],
  globalSetup: sharedGlobalSetup,
  // NF parity assert mode: the gate also normalizes every NF operation batch whose NF it keeps and
  // throws on a difference (`deriveProjectOperationsV1`, `@karst/authoring`). Reuse assert mode: a
  // batch create plan or catalog run kept from another plan (`@karst/project-service`
  // `catalogReuseAssertV1`), and an interpreted unit taken from the unit store (`@karst/authoring`
  // `interpreted-successor.ts`), is also computed afresh and compared. A config that sets its own
  // `env` spreads this one first; the slow and browser lanes set it in `vitest.lanes.ts`.
  // Boundary mode `direct`: the native service defaults to `worker`, but tests open the service in
  // their own thread and pass function test seams a Worker refuses, so they select `direct`
  // explicitly. A `worker` case names `boundaryMode: "worker"`. A mode set in the shell wins, but
  // only the `WORKER_TESTS` files run under `KARST_BOUNDARY_MODE=worker`: most in-process suites
  // pass function seams a Worker refuses, and `test/helpers/boundary-mode.ts` throws for `worker`.
  // The loopback and worker lanes override it; an installed release's service runs without it
  // (`tools/standalone-distribution/harness.mjs`). `NODE_COMPILE_CACHE`: `TEST_COMPILE_CACHE`.
  env: {
    KARST_NF_PARITY: "assert",
    KARST_REUSE_ASSERT: "assert",
    KARST_BOUNDARY_MODE: process.env.KARST_BOUNDARY_MODE || "direct",
    NODE_COMPILE_CACHE: TEST_COMPILE_CACHE,
  } as Readonly<Record<string, string>>,
  // An external CommonJS module imports as Node imports it. Vitest's default interop wraps it in a
  // Proxy, so every `ts.isX(...)` in source under test ran a trap (2026-11-09, normalizing a
  // 21-module project: ~365 ms with the Proxy, ~240 ms without, ~210 ms under plain Node).
  deps: { interopDefault: false },
};

/**
 * Setup files every project in every lane runs: a per-file PGlite template root, and under
 * `KARST_TEST_MEMORY_LOG` (set by `scripts/test-memory-sample.mjs`) the worker's file log.
 */
export const sharedSetupFiles = [
  resolve(REPOSITORY_ROOT, "scripts/test-pglite-template-root.ts"),
  ...(process.env.KARST_TEST_MEMORY_LOG
    ? [resolve(REPOSITORY_ROOT, "scripts/test-memory-log.ts")]
    : []),
];

/** Compile-time flags the fork source reads, at upstream's dev test tier (dev implies observe). */
export const solidForkDefines = { __DEV__: "true", __OBSERVE__: "true", __TEST__: "true" } as const;

// `solid-js` resolves to the copied workspace fork. Its upstream-shaped
// sources retain their `@solidjs/signals` imports, so every consuming test
// project must keep both edges inside Vite instead of depending on an accidental
// root-level registry symlink in a non-clean install. Every `solid-js` subpath is
// derived from the fork's package `exports`, so an upstream subpath needs one export line.
const SOLID_KERNEL_ROOT = resolve(REPOSITORY_ROOT, "packages/solid-kernel");
const solidKernelExports: Readonly<Record<string, string>> = JSON.parse(
  readFileSync(resolve(SOLID_KERNEL_ROOT, "package.json"), "utf8"),
).exports;
export const solidForkTestAliases = [
  {
    find: /^@solidjs\/signals$/u,
    replacement: resolve(SOLID_KERNEL_ROOT, solidKernelExports["./signals"]!),
  },
  {
    find: /^@solidjs\/signals\/attribution$/u,
    replacement: resolve(SOLID_KERNEL_ROOT, "signals/src/attribution.ts"),
  },
  ...Object.entries(solidKernelExports).map(([subpath, target]) => ({
    find: new RegExp(`^solid-js${subpath.slice(1).replaceAll("/", "\\/")}$`, "u"),
    replacement: resolve(SOLID_KERNEL_ROOT, target),
  })),
];

/**
 * Packages whose modules import `solid-js` or `@solidjs/*`. Loaded natively, Node resolves those
 * imports without the aliases above and reaches the fork's source without its `@solidjs/signals`
 * edge, so every test project inlines them. `solid-kernel` also matches pnpm store paths whose
 * peer is the fork.
 */
export const solidEcosystemInline = [
  /solid-kernel/u,
  /solid-js/u,
  /@solidjs\//u,
  /@kobalte\//u,
  /@solid-primitives\//u,
  // pnpm names a patched peer's dir by `patch_hash=`, not by `solid-js@packages+solid-kernel`.
  /cmdk-solid/u,
];

/** Raw Node/tsx children do not inherit Vite aliases or compile-time globals. */
export function solidForkChildEnvironment(tsconfigPath: string): Readonly<Record<string, string>> {
  const globals = pathToFileURL(
    resolve(REPOSITORY_ROOT, "packages/solid-kernel/test/runtime-globals.mjs"),
  ).href;
  const nodeOptions = [process.env.NODE_OPTIONS, `--import=${globals}`]
    .filter((value): value is string => value !== undefined && value.length > 0)
    .join(" ");
  return Object.freeze({
    NODE_OPTIONS: nodeOptions,
    TSX_TSCONFIG_PATH: tsconfigPath,
  });
}

/**
 * THE SLOW LANE (§②).
 *
 * A test file cannot split across workers or shards, so the slowest single file is a hard floor on
 * the whole suite: `fuel-calibration.test.ts` alone ran ~143s, which no worker count and no
 * `--shard` value can beat. The only way past a floor like that is to run the heavy files
 * CONCURRENTLY with the rest — hence a second lane with its own CI job, not a deletion.
 *
 * These are the measured >60s files (durations from a full instrumented run; see the worklog). All
 * are few-assertion integration work that had accumulated in the unit lane — 566s of wall for 51
 * assertions between them:
 *
 *   142.8s   6 cases   harness  test/fluency/fuel-calibration.test.ts
 *   136.0s   2 cases   harness  test/archetypes/taskly.e2e.test.ts
 *    98.2s  38 cases   server-host  test/tenant-group-provision.test.ts
 *    66.2s   1 case    harness  test/fluency/dealio-e2e.test.ts
 *    62.0s   3 cases   harness  test/fluency/telemetry.test.ts
 *    61.5s  31 cases   server-host  test/tenant-group-smoke.test.ts
 *
 * NOT a place to park anything inconvenient. Two rules keep it honest:
 *
 *   1. `scripts/lint-test-gates.mjs` proves the UNION of the default, slow and browser lanes collects every
 *      tracked `*.test.ts`. Moving a file here cannot reduce coverage — only reschedule it. A file
 *      that falls out of EVERY lane is a hard lint failure, exactly as before.
 *   2. Membership is MEASURED. `runtime-ui/test/control-flow.test.ts` was a candidate at 68.1s and
 *      is deliberately absent: once that package got `isolate: false` it dropped to 20.9s, so
 *      moving it would have been treating a number that no longer existed. Re-measure before
 *      adding, and re-measure before assuming an entry still belongs.
 *
 * THE CRITERION (amendment, 2026-08-08). Rule 2 says membership is measured but never said
 * measured AGAINST WHAT, so every entry was a judgement call. It is now **signal density**: a file
 * belongs here when it runs at **< 1.0 cases/second AND takes >= 30s**, unless an explicit HUMAN
 * ruling moves a measured integration cohort together. Duration alone is the wrong
 * test and would actively harm the inner loop — `graph/test/binding-admission.test.ts` is 52.0s,
 * which any duration threshold catches, but it carries 429 cases at 8.25 cases/s, five times denser
 * than anything else measured. Exiling it would remove the most signal per second in the repo from
 * the fast lane. Density keeps it, and keeps `control-flow` (1.73/s) and `local-launcher/launch`
 * (1.04/s, the closest call) as well.
 *
 * The 2026-08-08 additions. Durations are the per-file numbers vitest reports from a full PACKAGE
 * run on an 8-CPU host — i.e. the cost a file imposes under its own package's parallel load, which
 * is the quantity this lane exists to remove. They are NOT solo timings and are much larger than
 * them. Solo numbers are the wrong measure here precisely because a file only becomes a floor when
 * it contends:
 *
 *    32.3s   5 cases   local-launcher  test/v01-script.test.ts               0.15 cases/s
 *    67.4s  28 cases   server-host  test/tenant-group-proof-hygiene.test.ts  0.42 cases/s
 *    33.9s  28 cases   local-launcher  test/v01-subject-seam.test.ts         0.83 cases/s
 *
 * 2026-11-03 HUMAN ruling, one pass over the contended `35e6f6f28` `ci-local` lanes: default-lane files
 * at 30s or more moved here, and files under 20s here moved to the default lane. Five stayed: four
 * need the runtime fixture this lane prepares, and `agent-command` failed at startup, so it has no
 * real time. KNOWN-SLOW.md lists them.
 */
export const SLOW_TESTS = [
  // 2026-11-22 HUMAN ruling: the three slowest files of the `eada28eeb` default lane (contended
  // 324s, 153s and 94s). KNOWN-SLOW.md records their durations alone.
  "packages/app-host/test/host-preview-requests.test.ts",
  "packages/project-service/test/authoring-worker.test.ts",
  "packages/project-service/test/project-source-preview-lifecycle.test.ts",
  // 2026-11-03 HUMAN ruling: these start no browser, so they left the browser lane.
  // Dependency changes end to end: karst create, real pnpm/npm installs from the registry, and eight
  // dependency and source revisions through the agent's tools in one running service, then a restart.
  // The two journeys run concurrently; npm's `karst create` (about 25s) and its installs lead.
  // 2026-11-05: the npm journey keeps only its manager-specific steps; alone, back to back,
  // 117.8s -> 88.3s. 2026-11-22: it ships the library partition and closure pins as a release
  // does: about 43s (pnpm about 25s, npm about 38s).
  "packages/cli/test/dependency-reload.test.ts",
  // One real project runtime with installed checker through every template and blueprint path, then a
  // cold restart and an upgrade serve. 152.4s in the same lane; its one case passed 300s in both
  // slow-lane runs of 2026-10-12, which is why it had left this lane.
  "packages/project-service/test/project-template-gate.test.ts",
  // 2026-11-03 HUMAN ruling: move every file at 30s or more in the `35e6f6f28` default lane.
  // KNOWN-SLOW.md records the contended durations.
  "packages/project-service/test/application-write.test.ts",
  "packages/app-host/test/shape-transition-undo.test.ts",
  "packages/app-host/test/collection-contract-sqlite.test.ts",
  "packages/app-host/test/shape-renames.test.ts",
  "packages/app-host/test/shape-row-rules.test.ts",
  "packages/project-service/test/library-template-lists-wave-3.test.ts",
  "packages/project-service/test/agent-bash-real-pi.test.ts",
  "packages/app-host/test/collection-contract.live.test.ts",
  "packages/cli/test/dev-auth-start.test.ts",
  "packages/app-host/test/http-entry-dispatch.live.test.ts",
  // 2026-10-20 HUMAN ruling: move the three files above 30s in the default lane.
  // Real host activation, child-process Helm sessions and collection database operations.
  // KNOWN-SLOW.md records the parallel-lane observations and their limits.
  "packages/project-service/test/local-process-activation-row.test.ts",
  "packages/project-service/test/helm-session-set.test.ts",
  "packages/db/test/collection-runtime.test.ts",
  // 2026-10-14 HUMAN ruling: move the six files above 30s in the default lane.
  // Update KNOWN-SLOW.md from the next slow-lane run.
  "packages/project-service/test/project-template-fill.test.ts",
  "packages/project-service/test/collection-places.test.ts",
  "packages/ts-checker/test/installed-checker-lsp-verdict.test.ts",
  "packages/project-service/test/project-template-pages.test.ts",
  "packages/project-service/test/catalog-instance.test.ts",
  // 2026-09-24 slow-lane halving: files split out of former single-file floors. Each piece runs
  // concurrently; KNOWN-SLOW.md records the measured result.
  "packages/project-service/test/local-process-activation-adapter.test.ts",
  // Real host processes, PGlite and crash/restart recovery remain the work in this fixture.
  "packages/project-service/test/local-process-host-recovery.test.ts",
  "packages/project-service/test/local-process-pglite.test.ts",
  // 2026-09-15 HUMAN ruling: move every file measured above 20s in the exact 0b02d8d04 default
  // lane. KNOWN-SLOW.md records the per-file durations and purposes.
  "packages/authoring/test/project-revision-preparer.test.ts",
  "packages/app-host/test/query-refresh-recovery.live.test.ts",
  // 32s on 2026-10-11 (contended, 82 cases) after dropping redundant byte deep-equals; 818s before.
  "packages/authoring/test/ui-affected-owner-preparer.test.ts",
  // 2026-09-24 HUMAN ruling: the three files above 25s in the clean 322ef9f1c default lane.
  // KNOWN-SLOW.md records their durations.
  "packages/authoring/test/gate-c-history-preflight.test.ts",
  // 2026-09-25 HUMAN ruling: every file above 15s in the 849572888 default lane.
  // KNOWN-SLOW.md records their durations.
  "packages/app-host/test/nf-differential.test.ts",
  "packages/authoring/test/publish.test.ts",
  "packages/authoring/test/project-owner-provider.test.ts",
  "packages/app-host/test/serving-state.test.ts",
  // 2026-10-05 HUMAN ruling: every file above 60s in the 036f04694 default lane.
  // KNOWN-SLOW.md records their durations.
  "packages/project-service/test/configuration-style-recovery.test.ts",
  "packages/project-service/test/ssr-configuration-restart.test.ts",
  // One real runtime and a restart: HTTP entries through the native project URL.
  "packages/project-service/test/http-entry-project-url.test.ts",
  // A real SQLite runtime and a restart.
  "packages/project-service/test/sqlite-project.test.ts",
  "packages/project-service/test/program-template-fill.test.ts",
  "packages/project-service/test/program-activations.test.ts",
  // Split from project-template-gate so its process-global work counters see only its own runtime.
  "packages/project-service/test/interpreted-unit-publication.test.ts",
  "packages/project-service/test/project-template-warm-edit.test.ts",
  // Catalog assemblies A2, field edits F02 and multiple enum field adds: thirteen cases on one real
  // runtime, two cold restarts from accepted history, and server calls through the gateway.
  "packages/project-service/test/catalog-assembly-runtime.test.ts",
  // Two real project runtimes, two served saves each: writes that replace the starter's placeholder /.
  "packages/project-service/test/assembly-home-move-runtime.test.ts",
  "packages/project-service/test/record-route-removed-runtime.test.ts",
  "packages/app-host/test/program-server-runtime.test.ts",
  // 2026-10-06 HUMAN ruling: every file above 30s in the f084a8bd6 default lane.
  // KNOWN-SLOW.md records their durations.
  "packages/project-service/test/program-template-tools.test.ts",
  "packages/app-host/test/ui-frame-render-port.test.ts",
  // Real publishes and route calls: two tier projects of closure forms, one of the #1355 stored
  // functions, and one project per publish refusal (the opening reports only its first).
  // 2026-11-05: 404 -> 163 cases, 232s -> 102s back to back under the same peer load.
  "packages/app-host/test/capability-through-closure.test.ts",
  // One published project per case and configuration: top-level statements server code depends on.
  "packages/app-host/test/top-level-statement-reach.test.ts",
  "packages/app-host/test/interpreted-native-operation.live.test.ts",
  "packages/project-service/test/template-grammar-differential.test.ts",
  "packages/project-service/test/classifier-controller.test.ts",
  "packages/app-host/test/ui-frame-delivery-host.test.ts",
  "packages/project-service/test/project-ipc-paths.test.ts",
  // Programs Plan 3 L4: the durability/recovery matrix through the real project service,
  // host child and gateway. Its live-mount rows run in program-surfaces-browser.
  "packages/project-service/test/program-lifecycle-integration.test.ts",
  // 2026-10-09 HUMAN ruling: 31.6s in the `57a21c92b` default lane. Starts a real project runtime,
  // authors ephemeral programs through it, then restarts it to prove they are refused.
  "packages/project-service/test/program-ephemeral-runtime.test.ts",
  // Real installed checker and file history through the authoring host; commits need the
  // generated project-service runtime fixture that only this lane prepares.
  "packages/authoring/test/project-preparation-typecheck-order.test.ts",
  // 2026-09-22: the optimistic check targets are judged by the real retained checker
  // backend, so each case pays a compiler open/prepare. Measured 105.0s for 3 cases
  // (0.03 cases/s) on this tree.
  "packages/authoring/test/project-installed-checker-optimistic-check.test.ts",
  // T9S real history/eject/fresh checker admission, and real npm/pnpm lockfile resolution and frozen
  // installs of ejected trees (registry reads, Pi's agent core included): 15 cases, about 57s of
  // tests (88.6s wall) under peer load (load average 12) on 2026-12-08.
  "packages/cli/test/eject-v5.test.ts",
  // 2026-09-10 full default-lane observation and HUMAN ruling to keep the measured PGlite cohort
  // together. KNOWN-SLOW.md records durations, outcomes, and preliminary diagnoses.
  "packages/cli/test/agent-command.test.ts",
  "packages/cli/test/project-foundation.test.ts",
  // Helm over the pinned Pi in RPC mode on a real checkout service.
  "packages/project-service/test/helm-session-real-pi.test.ts",
  // Programs Plan 4 G5: generation runs through the pinned Pi on a real project runtime.
  "packages/project-service/test/program-generation-real-pi.test.ts",
  "packages/project-service/test/session-composition.test.ts",
  // History-sourced projects: history edits/restarts and live/stopped standalone export over the
  // real project runtime, PGlite and host child.
  "packages/project-service/test/history-sourced-runtime.test.ts",
  // A save's history write overlapping its host activation, over the real runtime and host child.
  "packages/project-service/test/history-commit-overlap.test.ts",
  // Real installed declaration closure acquisition and retained checker backend/source typing.
  "packages/project-service/test/installed-checker-authority.test.ts",
  "packages/project-service/test/pglite-transport.test.ts",
  "packages/project-service/test/project-authoring-host.test.ts",
  // Real installed checker and file history through the authoring host and invocation engine.
  "packages/project-service/test/project-reprint.test.ts",
  "packages/app-host/test/module-executor.test.ts",
  "packages/app-host/test/operation-ingress.test.ts",
  "packages/app-host/test/physical-change-journal.test.ts",
  "packages/app-host/test/query-snapshot-producer.test.ts",
  // 2026-09-25 S3 SSR render proofs (summed case time, run together): each case compiles a real UI
  // project; the server-host files also start a module-executor Worker (ui-render renders
  // in-process). ui-render 18 cases 55.2s (0.33/s), ui-render-worker
  // 9 cases 76.2s (0.12/s), ui-render-host 4 cases 57.4s (0.07/s), ui-render-database 2 cases 40.7s
  // (0.05/s). 2026-10-11: ui-render 61 cases, 14s alone (contended) with equal bundles built once.
  "packages/client-compiler/test/ui-render.test.ts",
  // 2026-10-08: equal UI sources compile once per file; distinct compiled projects and real
  // module-executor Worker render, cancellation and reuse journeys remain the slow work.
  "packages/app-host/test/ui-render-worker.test.ts",
  // 2026-09-06: 150 cases in 1,311s; keep slow-only until bootstrap costs are reduced.
  // 2026-09-08: reported excessively long or possibly nonterminating during full CI. A worker more
  // than 21 minutes old held this suite's ownership socket and a live child, but worker age does
  // not establish this file's runtime or a hang. Keep it slow-only while instrumenting the cases.
];

/**
 * THE BROWSER LANE. 2026-09-28 HUMAN ruling: every slow-lane file whose file duration exceeded
 * 180s in the `32c6dd648` slow lane, plus the three files still running when that run was stopped
 * at ~25 minutes. Ordered longest first; `vitest.browser.config.ts` starts them in this order.
 * KNOWN-SLOW.md records the run. Durations are lane-contended file wall time, and several
 * browser runtime harness files reached their explicit 180-840s case budgets rather than finishing.
 * 2026-09-29 HUMAN ruling: every test that opens the browser harness (`openHarness`) runs here.
 * 2026-10-06 HUMAN ruling: every slow-lane file that launches Chrome runs here too, so the slow lane
 * starts no browsers. Their durations are lane-contended file wall time in the `49a54a0d2` slow lane.
 * 2026-11-03 HUMAN ruling: the very-slow lane is now the browser lane, and every default-lane test that
 * launches Chrome runs here too. The two files left from the 180s rule that start no browser moved to
 * the slow lane.
 */
export const BROWSER_TESTS = [
  // Launches Chrome on CSR and served projects: an accepted edit after a thrown module statement or
  // component, compared with a reload.
  "packages/project-service/test/module-statement-repair-browser.test.ts",
  // Launches Chrome on one served project per configuration: top-level statements on each host.
  "packages/project-service/test/module-top-level-statements-browser.test.ts",
  // Launches Chrome on the browser image: the production SQLite Worker on OPFS, and the engine
  // contract with every statement crossing page.evaluate to that Worker, its crash matrix, and browser
  // hosts on a SQLite project (KNOWN-SLOW.md).
  "packages/browser-runtime/harness/test/sqlite-opfs-store.test.ts",
  // Launches Chrome on the browser image: the PGlite Worker on OPFS, and one browser host that
  // selects `pglite`.
  "packages/browser-runtime/harness/test/pglite-opfs-store.test.ts",
  "packages/browser-runtime/harness/test/starter-delivery.test.ts", // launches Chrome; uses this lane's pinned browser image
  "packages/browser-runtime/harness/test/karstbox-journey.test.ts", // opens the browser harness; its 10-min cases need KARST_BROWSER_QUALIFICATION=1
  // One harness, two service process runs (first visit, then a reopen with the runtime-program probes and the
  // running export). Absorbed export.test.ts on 2026-10-11 (82s + 33s in the contended 2026-10-10
  // lane); 20s contended after.
  "packages/browser-runtime/harness/test/runtime-qualification.test.ts",
  "packages/browser-runtime/test/browser-node-conformance.test.ts", // opens the browser harness
  "packages/browser-runtime/harness/test/peer-gone.test.ts", // opens the browser harness
  "packages/browser-runtime/harness/test/fetch-classes.test.ts", // opens the browser harness
  "packages/browser-runtime/harness/test/storage-folder-filesystem.test.ts", // opens the browser harness
  "packages/browser-runtime/harness/test/project-backup.test.ts", // opens the browser harness
  // One harness, two service process runs with the pinned Pi and a scripted model (the folders journey, then
  // the agent-bash Gate B session); 150s on 2026-10-28 including about 113s of image preparation
  // (load 2.9-3.3).
  "packages/browser-runtime/harness/test/pi-journey.test.ts",
  "packages/browser-runtime/harness/test/guest-relay.test.ts", // opens the browser harness
  // Opens the browser harness: Helm's Deploy in the guest against a fake api.cloudflare.com.
  "packages/browser-runtime/harness/test/cloudflare-deploy-journey.test.ts",
  // The agent's bash in the service process: one harness, three service process runs (allowlist, full, relay), a fourth for P02
  // under KARST_RECORD_MEASUREMENTS=1. 157s with all four on 2026-10-28 (load 1.4-3.8).
  "packages/browser-runtime/harness/test/agent-bash-journey.test.ts",
  "packages/browser-runtime/harness/test/fs-route.test.ts", // opens the browser harness
  "packages/browser-runtime/harness/test/image-script-cache.test.ts", // launches Chrome
  "packages/browser-runtime/harness/test/page-build.test.ts", // launches Chrome
  "packages/browser-runtime/harness/test/native-modules.test.ts", // opens the browser harness
  // One harness, two service process runs around one page reload under the karstbox default checker
  // (Strada): edit refusal and Strada recovery, a collection
  // row and one reaching the open page by live refresh. A second case boots one more harness for
  // interpreted server code. Absorbed corsa-p1-starter-verdict, collection-journey and placement-proof on
  // 2026-10-11 (344s together in the contended 2026-10-10 lane); 98s contended after. The browser
  // Corsa case left with browser Corsa.
  "packages/browser-runtime/harness/test/edit-journey.test.ts",
  // One harness, two service process runs of `ui-demo` in the default `worker` boundary mode:
  // authoring in a guest thread (an edit, a server call, Helm, a restart, an export, then its
  // deaths into a crash loop), and a run that recovers it; a second harness, the karstbox page,
  // kills the thread into a crash loop and clicks Helm's Restart.
  "packages/browser-runtime/harness/test/authoring-thread-journey.test.ts",
  // Skipped unless KARST_RECORD_MEASUREMENTS=1: the authoring split measured, `direct` against
  // `worker`, in fresh karstbox profiles (serving waits, visible latency, memory, clone cost,
  // CPU profiles, boot).
  "packages/browser-runtime/harness/test/authoring-split-measurements.test.ts",
  // One harness and service process: routes with a Router action on the default and `"use esm"`
  // clients, nested route params with a racing navigation, and a CRUD catalog template.
  "packages/browser-runtime/harness/test/router-action-journey.test.ts",
  // One harness, two service process runs around a reload of the page: password sign-in through the
  // preview forwarder's cookie jar over the OPFS account store.
  "packages/browser-runtime/harness/test/auth-journey.test.ts",
  "packages/project-service/test/final-runtime.test.ts", // about 135s alone on 2026-11-22 (313.1s before the 2026-10-11 trim); launches Chrome
  // Programs U4 and M06: three Chrome journeys (Helm workspace on the pinned Pi, SSR
  // application, style epochs), each on a fresh project runtime; one shared Chrome. 62s alone on
  // 2026-10-11 after the trim (648s in the contended 2026-10-10 browser lane before it).
  "packages/project-service/test/program-surfaces-browser.test.ts",
  // Attached programs Gate D running-table journey; launches Chrome (unmeasured, contended; KNOWN-SLOW.md).
  "packages/project-service/test/attached-program-running-table-browser.test.ts",
  // Starts no browser, but needs the browser image this lane's setup prepares. In the slow lane its
  // first case built the image: 292s on 2026-11-05, of which the bundles took about 15s.
  "packages/browser-runtime/harness/test/starter-bundles.test.ts",
  // Starts no browser; reads the browser image this lane's setup prepares (Cloudflare tab build packages).
  "packages/browser-runtime/harness/test/cloudflare-build-packages.test.ts",
  "packages/authoring/test/checker-catalog-service.test.ts", // 258.8s
  "packages/project-service/test/ui-navigation-browser.test.ts", // 222s in the 49a54a0d2 slow lane; launches Chrome
  "packages/authoring/test/checker-catalog-dialog-service.test.ts", // 220.3s
  // 220.2s before 2026-10-11, when three of its five cases began sharing one service; 28s alone after.
  "packages/cli/test/project-agent-product-vertical-attach-drafts.test.ts",
  "packages/project-service/test/local-process-t10-native.test.ts", // 198.1s
  // 180s in the 49a54a0d2 slow lane with four cases; three since 2026-10-11, sharing one Chrome: 47s alone.
  "packages/cli/test/managed-optimistic-product-pglite.test.ts",
  "packages/cli/test/client-todo-product.test.ts", // 141s in the 49a54a0d2 slow lane; launches Chrome
  // Unified auth Stage 1: admin link to sign-in and a restart on a LAN name; one start, one Chrome.
  "packages/cli/test/auth-browser.test.ts",
  // Unified auth Stage 2: two users, a signed-out visitor and a forged header on one SSR app, then one
  // user's sign-out; one start, one Chrome (KNOWN-SLOW.md).
  "packages/cli/test/auth-two-users-browser.test.ts",
  // Unified auth Stage 3: the gate on the assembled product, with the real Helm panel and a real Pi
  // on a scripted model; one start, one Chrome (KNOWN-SLOW.md).
  "packages/cli/test/auth-gate-browser.test.ts",
  // Unified auth Stage 4: non-authors' private programs on one named mount, with the real provider, chat
  // and a real Pi on a scripted model; one start, one Chrome (KNOWN-SLOW.md).
  "packages/cli/test/auth-member-programs-browser.test.ts",
  // Access rules on the assembled product: one start, one Chrome, five users' pages; 32s on 2026-11-04 (load 4).
  "packages/cli/test/auth-access-rules-browser.test.ts",
  // Unified auth authoring: a CSR app from SignIn, UserMenu and InviteMember with a ruled collection
  // and profile rows; one start, one Chrome, four people's pages.
  "packages/cli/test/auth-authoring-browser.test.ts",
  "packages/project-service/test/interpreted-application-browser.test.ts", // 123s in the 49a54a0d2 slow lane; launches Chrome
  // Production source argument streaming, ordinary preparation/gateway and trusted Chrome input;
  // optional matched queue-cost replay writes only with KARST_RECORD_MEASUREMENTS=1.
  "packages/project-service/test/partial-component-preview-browser.test.ts",
  // A streamed application_write's entries painted in Chrome mid-call; one stack, one page.
  "packages/project-service/test/application-write-preview-browser.test.ts",
  // Streamed writes previewed, followed and navigated in Chrome: a file-pages stack, then a
  // createRouter-table stack for the last case; one page per stack.
  "packages/project-service/test/route-preview-browser.test.ts",
  // Server previews in Chrome: a streamed CRUD application_write and an apply_patch adding a
  // collection and a query paint before the call ends and commit at the save; one stack, one page.
  "packages/project-service/test/server-preview-browser.test.ts",
  // Plan v1-nf-template-authoring T12, catalog waves 3-8, catalog instances, blueprints and
  // interpreter P08 File B: library template journeys in one shared Chrome on five real
  // project-service stacks (T12/wave 3, AppShell, CRUD, the board, P08 with one restart).
  // About 165s alone on 2026-11-22 (556s in the contended 2026-10-10 browser lane before its trim).
  "packages/project-service/test/program-templates-browser.test.ts",
  // One project-service stack and one Chrome: the record templates' HTML parity files, an open
  // record page and an open list across instance updates, and a 200-row render measure under
  // KARST_RECORD_MEASUREMENTS=1. About 35-60 s on the i7-1165G7 laptop under peer load.
  "packages/project-service/test/crud-composites-browser.test.ts",
  // One project-service stack and one Chrome: the coder instruction set's prompt example,
  // saved by source_edit, then a customer and an order added through its forms.
  "packages/project-service/test/coder-example-browser.test.ts",
  // await_program in the panel, a generate run's onAsk question, an application chat and a program chat
  // in Chrome on the pinned Pi with a scripted model; one project runtime restarted once. Replaced
  // four files on 2026-10-11 (panel question, application-chat, program-chat, generate-run-questions
  // browser; 576s together in the contended 2026-10-10 browser lane); 65s contended after.
  "packages/project-service/test/chat-and-question-browser.test.ts",
  // Render evidence: a saved write's `rendered` is what a real Chrome page subscribed to the
  // conversation reports (its mounted modules, failures, reloads); one project runtime with the
  // pinned Pi on a scripted model, one Chrome.
  "packages/project-service/test/render-evidence-browser.test.ts",
  // App observation: an `app_observe` call run by the sender's tab in a real Chrome. Three stacks
  // in turn, each with the pinned Pi on a scripted model and its own Chrome: a Router app for the
  // request itself (twelve cases: chat state, the Router moved in place, the tab id on the carrier,
  // a dropped carrier and a reload under an open request, the frame); a file-pages project with
  // the built catalog and CRUD pages for what a result carries (six cases: targets of catalog
  // markup on a real layout, the event log, the route a save names to observe); a `karst start`
  // with accounts on for the member's document (Helm withheld, the member's log). 80s alone on
  // 2026-11-21.
  "packages/project-service/test/app-observe-browser.test.ts",
  // Helm's look beside the whole catalog's utilities: one small project, one Chrome.
  "packages/project-service/test/helm-cascade-browser.test.ts",
  // App acting: an `app_act` call's steps run by the sender's tab in a real Chrome, on a file-pages
  // project with the built catalog and CRUD pages; one project runtime with the pinned Pi on a
  // scripted model, one Chrome (both traces of an act, native controls, refusals, a hovered row,
  // the person's input, a reload under a step, a fenced mount, focus); nine cases. 63s alone on
  // 2026-11-21.
  "packages/project-service/test/app-act-browser.test.ts",
  // Classifier questions S06: a new collection in the panel through forms, and a generate run's classifier
  // question placed by onAsk, in Chrome with a scripted classifier; one project runtime, restarted once
  // by its last case (a chat's question across the restart). Absorbed classifier-run-questions-browser
  // on 2026-10-11 and classifier-question-restart-runtime on 2026-10-29.
  "packages/project-service/test/classifier-questions-browser.test.ts",
  // Page-targeting P09: runtime tracking, picker, page context and the classifier's page tiers over compiled
  // SSR in Chrome with a scripted classifier; one runtime with tracking on (four ordered cases), then one
  // with it off. Unmeasured.
  "packages/project-service/test/page-targeting-browser.test.ts",
  // Composer references: @ picks a file and a catalog component in the panel, Pi receives them as
  // reference entries, the bubble draws chips; one runtime with scripted Pi, one Chrome.
  "packages/project-service/test/composer-references-browser.test.ts",
  "packages/project-service/test/formisch-browser.test.ts", // Shared Chrome: native/program forms, then isolated lazy-library mount and installed-partition restart.
  "packages/project-service/test/formisch-ssr-browser.test.ts", // One runtime/Chrome: catalog form hydration, then selected island library delivery in a fresh context.
  // Lucide stage 2: a project's per-icon subpath import type-checks and renders from the partition. Launches Chrome.
  "packages/project-service/test/lucide-icon-browser.test.ts",
  // 111s in the 49a54a0d2 slow lane; since 2026-10-11 the two confirmation cases share one service: 51s alone. Launches Chrome.
  "packages/cli/test/project-agent-product-vertical-filesystem-writer.test.ts",
  // 100s in the 49a54a0d2 slow lane; since 2026-10-11 two cases share one service: 21s alone. Launches Chrome.
  "packages/cli/test/project-agent-product-vertical-patch-surface.test.ts",
  // The same patch journey in `worker` boundary mode (B6): 9s alone. Launches Chrome.
  "packages/cli/test/authoring-worker-product.test.ts",
  // 32 cases on one Chrome (fresh context per case); each case starts its own in-process gateway
  // because it needs its own promotion records. Partition cases share installed library builds.
  // Before the partition cases: 19s alone on 2026-10-11, contended (84s in the
  // contended 2026-10-10 browser lane).
  "packages/client-compiler/test/ssr-bootstrap-browser.test.ts",
  "packages/client-compiler/test/catalog-kanban-calendar-browser.test.ts", // Launches Chrome: KanbanBoard drags, EventCalendar container layouts.
  "packages/client-compiler/test/catalog-tabs-browser.test.ts", // Launches Chrome: the Tabs pill in LTR and RTL locales.
  "packages/client-compiler/test/catalog-surface-states-browser.test.ts", // Launches Chrome: board, table and filter pill layout and hover states.
  // Launches Chrome on the transcript bench page: the window's layout cases (row sizes, anchoring).
  "packages/chat/test/transcript-window-browser.test.ts",
  // Launches Chrome: the composer editor's typing, IME, chip delete, undo, paste and copy.
  "packages/chat/test/composer-editor-browser.test.ts",
  // Launches Chrome: attachment images scaled, encoded as PNG or JPEG, and bounded.
  "packages/chat/test/chat-attachments-browser.test.ts",
  "packages/client-compiler/test/formisch-ssr.test.ts", // Catalog form hydration, lazy module loading and cancellation on one shared Chrome.
  "packages/project-service/test/gate-c-browser-history.test.ts", // 49s in the 49a54a0d2 slow lane; launches Chrome
  // Programs Plan 2 gate: 16 rows on one Chrome, each compiling its own application.
  // 15s on 2026-10-11, contended (38s in the contended 2026-10-10 browser lane).
  "packages/client-compiler/test/program-gate.test.ts",
  "packages/authoring/test/checker-integration-service.test.ts", // 114s isolated (4 services); launches Chrome
  // 13 cases on one Chrome with memoized compiles; 14s alone on 2026-10-11, contended (65s in the
  // contended 2026-10-10 browser lane).
  "packages/client-compiler/test/ssr-hydration-boot.test.ts",
  "packages/client-compiler/test/program-reactivity.test.ts", // 16s in the 49a54a0d2 slow lane; launches Chrome
  "packages/client-compiler/test/program-constructs.test.ts", // 13s in the 49a54a0d2 slow lane; launches Chrome
  "packages/client-compiler/test/program-lifetimes.test.ts", // 10s in the 49a54a0d2 slow lane; launches Chrome
  "packages/client-compiler/test/stock-managed-optimistic-product.test.ts", // 7s in the 49a54a0d2 slow lane; launches Chrome
  "packages/client-compiler/test/program-app-state.test.ts", // 6s in the 49a54a0d2 slow lane; launches Chrome
  "packages/client-compiler/test/differential.gate.test.ts", // Chrome legs skipped unless SOLID_DIFFERENTIAL=1; they launch Chrome
  "packages/client-compiler/test/program-cost.test.ts", // skipped in the slow lane unless KARST_MEASURE_PROGRAM=1; launches Chrome
  "packages/client-compiler/test/application-interpreter.test.ts", // starts Chrome for the interpreter differential
  "packages/project-service/test/file-routes-browser.test.ts", // R03 file pages journey; launches Chrome
  "packages/project-service/test/mounted-page-move-browser.test.ts", // a mounted page's move previewed; launches Chrome
  "packages/project-service/test/unmatched-path-browser.test.ts", // a path no route serves; launches Chrome
  "packages/project-service/test/dialect-forms-browser.test.ts", // three runtimes; launches Chrome
  // 2026-11-03 HUMAN ruling: every default-lane test that launches Chrome moved here. Unmeasured in
  // this lane, so they start last.
  "packages/authoring-surface/test/guidance-fences-conformance.test.ts",
  "packages/authoring/test/ui-plan-emission.test.ts",
  "packages/browser-shell/test/project-browser.test.ts",
  "packages/browser-shell/test/project-document-host.test.ts",
  "packages/cli/test/export-install.gate.test.ts",
  "packages/cli/test/installed-product.gate.test.ts",
  "packages/client-compiler/test/attachment-active-cost.test.ts",
  "packages/client-compiler/test/attachment-dormant-cost.test.ts",
  "packages/client-compiler/test/context-conformance.test.ts",
  "packages/client-compiler/test/for-fallback-conformance.test.ts",
  "packages/client-compiler/test/generic-constructor-conformance.test.ts",
  "packages/client-compiler/test/handler-authoring-conformance.test.ts",
  "packages/client-compiler/test/jsx-spread-browser.test.ts",
  "packages/client-compiler/test/lifted-dialect-forms-conformance.test.ts",
  "packages/client-compiler/test/native-class-style-conformance.test.ts",
  "packages/client-compiler/test/native-csv-capture-conformance.test.ts",
  "packages/client-compiler/test/native-intrinsic-conformance.test.ts",
  "packages/client-compiler/test/native-show-values-conformance.test.ts",
  "packages/client-compiler/test/non-null-assertion-conformance.test.ts",
  "packages/client-compiler/test/programs-specifier-hydration.test.ts",
  "packages/client-compiler/test/retained-closure-successor-lifecycle.test.ts",
  "packages/client-compiler/test/retained-compiled-closures-conformance.test.ts",
  "packages/client-compiler/test/runtime-native-list-install.test.ts",
  "packages/client-compiler/test/spread-conformance.test.ts",
  "packages/client-compiler/test/standalone-block-conformance.test.ts",
  "packages/client-compiler/test/todo-collection-conformance.test.ts",
  "packages/client-compiler/test/ui-ssr-backend.test.ts",
  "packages/karst/test/reactive-data-browser.test.ts",
  "packages/style-engine/test/helm-panel-cascade.test.ts",
];

/**
 * The loopback lane (`pnpm test:loopback`, `vitest.loopback.config.ts`): the boundary's suites
 * (plan `authoring-stage-2.md` B5: runtime composition, Helm conversations runtime, gateway,
 * attachments, program requests, and the program lifecycle's restarts) run again with
 * `KARST_BOUNDARY_MODE=loopback`, every member of the authoring-serving boundary crossing a real
 * `MessageChannel`. Members stay in their own lane too: this lane re-runs them in another mode and
 * partitions nothing. `vitest.loopback.config.ts` refuses a member that does not exist.
 */
export const LOOPBACK_TESTS = [
  "packages/project-service/test/attached-program-ephemeral-runtime.test.ts",
  "packages/project-service/test/helm-application-conversations-runtime.test.ts",
  "packages/project-service/test/program-lifecycle-integration.test.ts",
  "packages/project-service/test/program-requests.test.ts",
  "packages/project-service/test/project-browser-service.test.ts",
  "packages/project-service/test/runtime-composition.test.ts",
];

/**
 * The worker lane (`pnpm test:worker`, `vitest.worker.config.ts`): product journeys that start the
 * service through `startNodeProjectService` with data-only dependencies run again with
 * `KARST_BOUNDARY_MODE=worker`, the native default, authoring in its Worker. Members stay in their
 * own lane too. A suite that passes a function seam (a material resolver, a run manager) or
 * composes the runtime in process cannot join; `authoring-worker*.test.ts` name `worker` themselves.
 */
export const WORKER_TESTS = [
  "packages/cli/test/client-todo-product.test.ts",
  "packages/cli/test/dependency-reload.test.ts",
  "packages/cli/test/dev-restart-real.test.ts",
  "packages/cli/test/project-agent-product-vertical-attach-drafts.test.ts",
  "packages/cli/test/project-agent-product-vertical-filesystem-writer.test.ts",
];

for (const path of BROWSER_TESTS) {
  // A file in both lists would run twice and be counted twice; refuse rather than pick one.
  if (SLOW_TESTS.includes(path))
    throw new Error(`vitest.shared.ts: "${path}" is in SLOW_TESTS and BROWSER_TESTS.`);
}

/** The members of `tests` under `dir`, relative to it — the form per-project `include`/`exclude` expect. */
export const membersUnder = (tests: readonly string[], dir: string): string[] =>
  tests.filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1));

/**
 * Every off-default member under `dir` (slow and browser). A package config excludes exactly
 * these from the default lane, and the lane configs include the same lists, so they cannot drift.
 */
export const offDefaultUnder = (dir: string): string[] =>
  membersUnder([...SLOW_TESTS, ...BROWSER_TESTS], dir);
