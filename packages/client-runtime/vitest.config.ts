// packages/client-runtime/vitest.config.ts — shared defaults plus Solid JSX for `.tsx` tests.
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { transformAsync, type PluginItem } from "@babel/core";
import { defineConfig } from "vitest/config";

import {
  sharedTest,
  offDefaultUnder,
  solidForkChildEnvironment,
  solidForkDefines,
  solidForkTestAliases,
  solidEcosystemInline,
} from "../../vitest.shared";
import { JSX_BACKEND_OPTIONS } from "../client-compiler/src/compile/contracts";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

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
      presets: [["@babel/preset-typescript", { isTSX: true, allExtensions: true }]],
      plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
    });
    return out?.code == null ? null : { code: out.code, map: null };
  },
};

export default defineConfig({
  root: HERE,
  plugins: [solidJsx],
  define: solidForkDefines,
  resolve: {
    conditions: ["browser", "import", "module", "default"],
    alias: [
      ...solidForkTestAliases,
      // Test the exact browser renderer artifact shipped inside the Karst runtime.
      { find: /^@solidjs\/web$/, replacement: resolve(HERE, "../solid-kernel/web/web.js") },
    ],
  },
  test: {
    ...sharedTest,
    env: {
      ...sharedTest.env,
      ...solidForkChildEnvironment(resolve(HERE, "tsconfig.runtime.json")),
    },
    server: { deps: { inline: solidEcosystemInline } },
    // Adding to SLOW_TESTS without this exclude reschedules nothing: lint-test-gates only
    // proves the union, so a file left in both lanes still runs twice.
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/client-runtime")],
  },
});
