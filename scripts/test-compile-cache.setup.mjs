// Vitest global setup of every project (`sharedGlobalSetup` in `vitest.shared.ts`): prune the test
// compile cache (`TEST_COMPILE_CACHE`). Node never removes an entry, and every entry of a module
// under a per-run temporary directory (an installed release, a project's generated chunks) is new:
// the `karst` processes' cache in the OS temporary directory, which tests used before, held 8 GB
// in 400,000 entries after three days. Node rewrites an entry only when it rejects it, so an
// entry's mtime is when it was written, not when it was last read: an entry older than a day is
// removed, and an entry still in use costs one recompile a day. A cache the environment named
// (`NODE_COMPILE_CACHE`) is not this checkout's and is left alone.
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { OWN_TEST_COMPILE_CACHE, TEST_COMPILE_CACHE } from "../vitest.shared.ts";

const STALE_MS = 24 * 60 * 60 * 1000;
const PRUNED = Symbol.for("karst.test-compile-cache-pruned");

/** Removes entries written more than `STALE_MS` ago from each Node version's subdirectory. */
export function pruneTestCompileCache(root, now = Date.now()) {
  let versions;
  try {
    versions = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const version of versions) {
    if (!version.isDirectory()) continue;
    const directory = join(root, version.name);
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      try {
        if (now - statSync(path).mtimeMs < STALE_MS) continue;
      } catch {
        continue;
      }
      rmSync(path, { force: true });
    }
  }
}

export default function setup() {
  // Every project of a lane runs this setup in the one main process; prune once.
  if (globalThis[PRUNED] || TEST_COMPILE_CACHE !== OWN_TEST_COMPILE_CACHE) return;
  globalThis[PRUNED] = true;
  pruneTestCompileCache(TEST_COMPILE_CACHE);
}
