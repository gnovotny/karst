// packages/solid-kernel/vitest.config.ts — upstream's test conditions under the ONE lane (vitest.shared.ts).
// globals:true because the vendored suite uses ambient it/expect; pool:"threads" as upstream;
// the dev-tier compile flags as upstream's vite.config.ts; the aliases follow this package's exports (D2).
import { defineConfig } from "vitest/config";
import { sharedTest, solidForkDefines, solidForkTestAliases } from "../../vitest.shared";
export default defineConfig({
  root: import.meta.dirname,
  define: solidForkDefines,
  resolve: { alias: solidForkTestAliases },
  test: { ...sharedTest, globals: true, pool: "threads" },
});
