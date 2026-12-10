// packages/app-host/vitest.config.ts
// `maxWorkers: 1` below no longer governs the DEFAULT lane: the root config overrides it
// per project, because #586 leg C measured the serial posture costing 120 files a 374s
// window for 41s of execution and returning them to the shared pool left the failure set,
// the file set and every test count identical. It is kept here because this file is also
// what the remaining LIVE lanes read and their publication/boundary suites spawn child
// processes that Vitest cannot count as workers.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";
import {
  sharedTest,
  offDefaultUnder,
  solidForkChildEnvironment,
  solidForkDefines,
  solidForkTestAliases,
  solidEcosystemInline,
} from "../../vitest.shared";

const HERE = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: HERE,
  define: solidForkDefines,
  resolve: {
    conditions: ["node", "import", "module", "default"],
    alias: [...solidForkTestAliases],
  },
  test: {
    ...sharedTest,
    env: {
      ...sharedTest.env,
      ...solidForkChildEnvironment(resolve(HERE, "tsconfig.runtime.json")),
    },
    server: { deps: { inline: solidEcosystemInline } },
    // SLOW_TESTS members run in the slow lane (`vitest.slow.config.ts`), which runs as its own
    // CONCURRENT CI job — rescheduled, not dropped: `lint-test-gates` proves the union of both lanes
    // still collects every tracked file (§②).
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/app-host")],
    // Publication and boundary files spawn tsx/build children that Vitest
    // cannot count as workers. Keep the package-local lane aligned with the
    // root #401 posture instead of oversubscribing it with parallel files.
    maxWorkers: 1,
  },
});
