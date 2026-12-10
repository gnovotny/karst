/**
 * The uncounted warm-up run `live-edit.mjs --service release` makes before its counted run.
 *
 * Problem: the first invocation on a new release builds it (all cores, a minute or more), installs
 * it into the release prefix (`.karst/performance-work/release-prefix/<version>`, 42,000 files)
 * and then starts a service whose modules have no compile-cache entries: Node's cache is keyed by
 * module path, and `karst create` warms the project's own `node_modules/karst`, which this service
 * does not run. Later invocations do none of this. On 2026-11-25 such first runs took 1.1-1.7 s more
 * service CPU than their release's second run, and a candidate usually takes a new release's first
 * run (the live-edit warm-up receipt of 2026-11-25).
 *
 * Solution: after the build and install, one run of the same settings with `--runs 0`, its own
 * output and project and no profiling fills the cache and absorbs the build's after-effects. A
 * marker line in the prefix records the state it warmed under, and a run warms up again only when
 * its state is new. Part of the cold-cache cost is the product's own first start after an install
 * (PERFORMANCE.md queue item 15); the warm-up keeps it out of counted runs.
 */
import { readFileSync } from "node:fs";

/** Options that take no value in the warm-up's command line (`live-edit.mjs` `FLAGS`). */
const STANDALONE = new Set(["--stream", "--stream-split", "--stream-metadata", "--no-warmup"]);

/**
 * Options the warm-up drops: its output and run count are its own, it runs on a fresh project, and
 * profiles, memory samples and snapshots observe a run without changing what it compiles.
 */
const DROPPED = new Set([
  "--output",
  "--runs",
  "--reopen",
  "--crud-start",
  "--cpu-profile",
  "--allocation-profile",
  "--browser-profile",
  "--memory-every",
  "--snapshot-at",
  "--no-warmup",
]);

/**
 * The warm-up's `live-edit.mjs` arguments: the caller's settings with one edit per kind; the caller
 * adds its `--output`.
 */
export function warmUpArguments(argv) {
  const kept = [];
  for (let index = 0; index < argv.length;) {
    const name = argv[index];
    const value = argv[index + 1];
    const width = STANDALONE.has(name) && (value === undefined || value.startsWith("--")) ? 1 : 2;
    if (!DROPPED.has(name)) kept.push(...argv.slice(index, index + width));
    index += width;
  }
  return [...kept, "--runs", "0", "--no-warmup"];
}

/**
 * One line of the prefix's marker: what a warm compile cache depends on besides the release. The
 * boot (a reboot clears `/tmp`, where the cache lives by default), the Node build, `NODE_COMPILE_CACHE`
 * (which moves the cache) and the warm-up's arguments: `--service-flags` select a cache directory
 * of their own, and the executor, delivery and edit kinds select which modules a run loads.
 */
export function warmUpState(argv, env = process.env) {
  return JSON.stringify({
    boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    node: process.version,
    compileCache: env.NODE_COMPILE_CACHE ?? null,
    arguments: warmUpArguments(argv),
  });
}

/** Whether the prefix's marker holds `state`: a warm-up ran under it. */
export function warmedUnder(markerPath, state) {
  try {
    return readFileSync(markerPath, "utf8").split("\n").includes(state);
  } catch {
    return false;
  }
}
