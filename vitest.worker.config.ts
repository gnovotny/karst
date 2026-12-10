// vitest.worker.config.ts — the worker lane: `pnpm test:worker`, run by the CI `test` job.
// `WORKER_TESTS` (`vitest.shared.ts`) says what it runs and why.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BROWSER_CPU_SHARE, BROWSER_WORKER_MEMORY, WORKER_TESTS } from "./vitest.shared";
import { laneConfig } from "./vitest.lanes";

// As the loopback lane: it re-runs files and partitions nothing, so the lane census cannot see a
// member that moved or was deleted.
const ROOT = dirname(fileURLToPath(import.meta.url));
const missing = WORKER_TESTS.filter((path) => !existsSync(join(ROOT, path)));
if (missing.length > 0)
  throw new Error(
    `vitest.worker.config.ts: WORKER_TESTS names missing files: ${missing.join(", ")}`,
  );

export default laneConfig({
  label: "worker",
  tests: WORKER_TESTS,
  first: [],
  // Members launch Chrome; size the pool as the browser lane does.
  workers: { cpuShare: BROWSER_CPU_SHARE, workerMemory: BROWSER_WORKER_MEMORY },
  env: { KARST_BOUNDARY_MODE: "worker" },
});
