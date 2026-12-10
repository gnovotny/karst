// packages/authoring-surface/vitest.config.ts — shared defaults only (`vitest.shared.ts`).
//
// Every package carries this file even when it adds nothing of its own. Without it, `vitest` run
// from inside the package finds no local config, walks UP, and captures the root `projects` config
// — which then resolves its project paths against the package directory and dies at startup. A
// local config stops the upward walk, so `pnpm --filter <pkg> test` collects exactly this package.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";
import {
  sharedTest,
  offDefaultUnder,
  solidForkChildEnvironment,
  solidForkTestAliases,
  solidForkDefines,
  solidEcosystemInline,
} from "../../vitest.shared";

const HERE = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: HERE,
  define: solidForkDefines,
  resolve: { alias: solidForkTestAliases },
  test: {
    ...sharedTest,
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/authoring-surface")],
    env: {
      ...sharedTest.env,
      ...solidForkChildEnvironment(resolve(HERE, "tsconfig.runtime.json")),
    },
    server: { deps: { inline: solidEcosystemInline } },
  },
});
