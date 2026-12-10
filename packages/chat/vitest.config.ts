// packages/chat/vitest.config.ts
// Solid JSX and fork aliases mirror packages/helm/vitest.config.ts; the transcript imports the catalog.
// The jsdom environment is selected per file via a `// @vitest-environment jsdom` pragma.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transformAsync } from "@babel/core";
import { defineConfig } from "vitest/config";
import {
  offDefaultUnder,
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
    // The browser-lane file runs with `vitest.browser.config.ts` only.
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/chat")],
  },
});
