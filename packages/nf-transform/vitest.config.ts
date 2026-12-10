// packages/nf-transform/vitest.config.ts — shared defaults only (`vitest.shared.ts`).
//
// Every package carries this file even when it adds nothing of its own. Without it, `vitest` run
// from inside the package finds no local config, walks UP, and captures the root `projects` config
// — which then resolves its project paths against the package directory and dies at startup. A
// local config stops the upward walk, so `pnpm --filter <pkg> test` collects exactly this package.
import { defineConfig } from "vitest/config";
import {
  sharedTest,
  offDefaultUnder,
  solidForkTestAliases,
  solidForkDefines,
} from "../../vitest.shared";

export default defineConfig({
  root: import.meta.dirname,
  define: solidForkDefines,
  resolve: { alias: solidForkTestAliases },
  test: {
    ...sharedTest,
    server: { deps: { inline: [/solid-kernel/u] } },
    // Adding to SLOW_TESTS without this exclude reschedules nothing: lint-test-gates only
    // proves the union, so a file left in both lanes still runs twice.
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/nf-transform")],
  },
});
