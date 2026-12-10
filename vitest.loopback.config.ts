// vitest.loopback.config.ts — the loopback lane: `pnpm test:loopback`, run by the CI `test` job.
// `LOOPBACK_TESTS` (`vitest.shared.ts`) says what it runs and why.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LOOPBACK_TESTS } from "./vitest.shared";
import { laneConfig } from "./vitest.lanes";

// This lane re-runs files and partitions nothing, so the lane census cannot see a member that
// moved or was deleted: the lane would run fewer files and still pass.
const ROOT = dirname(fileURLToPath(import.meta.url));
const missing = LOOPBACK_TESTS.filter((path) => !existsSync(join(ROOT, path)));
if (missing.length > 0)
  throw new Error(
    `vitest.loopback.config.ts: LOOPBACK_TESTS names missing files: ${missing.join(", ")}`,
  );

export default laneConfig({
  label: "loopback",
  tests: LOOPBACK_TESTS,
  first: [],
  env: { KARST_BOUNDARY_MODE: "loopback" },
});
