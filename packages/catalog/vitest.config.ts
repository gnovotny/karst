// packages/catalog/vitest.config.ts
// The jsdom environment is selected per file via a `// @vitest-environment jsdom` pragma.
//
// This config used to install a global `setupFiles` hook (test/setup.ts) that shimmed
// `ResizeObserver`/`CSS.escape` for the Zag-hosted floating machinery. The catalog cutover deleted the
// machinery tier, floating-ui and every Zag adapter with it, so nothing constructs a bare
// `ResizeObserver` any more and the hook and its file are gone with their subject.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transformAsync } from "@babel/core";
import { defineConfig } from "vitest/config";
import {
  sharedTest,
  solidForkDefines,
  solidForkTestAliases,
  solidEcosystemInline,
} from "../../vitest.shared";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Solid JSX for `.tsx`/`.jsx` (Babel). */
const solidJsx = {
  name: "karst-solid-jsx",
  enforce: "pre" as const,
  async transform(code: string, id: string) {
    const path = id.replace(/[?#].*$/, "");
    if (!/\.[jt]sx$/.test(path) || path.includes("/node_modules/")) return null;
    const out = await transformAsync(code, {
      filename: path,
      babelrc: false,
      configFile: false,
      sourceMaps: false,
      plugins: [["@solidjs/babel-plugin", { moduleName: "@solidjs/web", generate: "dom" }]],
      presets: [["@babel/preset-typescript", { isTSX: true, allExtensions: true }]],
    });
    return out?.code == null ? null : { code: out.code, map: null };
  },
};

export default defineConfig({
  root: HERE,
  plugins: [solidJsx],
  // WHY (measured 2026-08-15): the fork source reads undeclared `__DEV__`/`__TEST__` globals;
  // vitest transforms the aliased source, so define must supply them or TS/runtime both break.
  define: solidForkDefines,
  resolve: {
    // WHY (measured 2026-08-15): without `resolve.conditions` `@solidjs/web` resolves to
    // `dist/server.js` and throws "Client-only API called on the server side".
    conditions: ["browser", "import", "module", "default"],
    // WHY (measured 2026-08-15): alias points at fork **source** (vitest transforms it;
    // `define` supplies the fork's `__DEV__`/`__TEST__`). Catalog source still imports
    // the ecosystem names `solid-js` / `@solidjs/web`.
    alias: [
      {
        find: "@karst/solid-kernel/signals",
        replacement: resolve(HERE, "../solid-kernel/signals/src/index.ts"),
      },
      // As tsconfig `paths`: library templates import `hole` here; template tests mock it.
      {
        find: /^karst\/templates$/u,
        replacement: resolve(HERE, "../karst/src/exports/templates.ts"),
      },
      // Library templates load through these; template tests mock them.
      { find: /^karst\/db$/u, replacement: resolve(HERE, "../karst/src/exports/db.ts") },
      { find: /^karst\/auth$/u, replacement: resolve(HERE, "../karst/src/exports/auth.ts") },
      {
        find: /^karst\/reactive-data$/u,
        replacement: resolve(HERE, "../karst/src/exports/reactive-data/index.ts"),
      },
      // Library templates import catalog components and utilities from the public specifier.
      { find: /^karst\/catalog$/u, replacement: resolve(HERE, "src/solid/index.ts") },
      { find: /^karst\/catalog\/logic$/u, replacement: resolve(HERE, "src/logic/index.ts") },
      ...solidForkTestAliases,
    ],
  },
  test: {
    ...sharedTest,
    // A generous timeout: the remaining jsdom + Solid suites settle via real timer/frame ticks,
    // and under `pnpm -r test`'s full-parallel CPU contention those ticks are starved even though
    // they pass comfortably in isolation. It keeps the suite robust under parallel CI load WITHOUT
    // weakening any assertion.
    testTimeout: 20000,
    hookTimeout: 20000,
    // WHY (measured 2026-08-15): without `inline`, Node loads the third-party packages natively
    // and their `solid-js` import bypasses the alias.
    server: { deps: { inline: solidEcosystemInline } },
  },
});
