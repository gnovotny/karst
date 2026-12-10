import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

import {
  sharedTest,
  offDefaultUnder,
  solidForkDefines,
  solidForkTestAliases,
} from "../../vitest.shared";

const HERE = dirname(fileURLToPath(import.meta.url));
const RELEASE_QUALIFICATION_TESTS = ["test/release-assembly.test.mjs"];

export default defineConfig({
  root: HERE,
  define: solidForkDefines,
  resolve: {
    conditions: ["browser", "import", "module", "default"],
    alias: [
      ...solidForkTestAliases,
      { find: /^@solidjs\/web$/, replacement: resolve(HERE, "../solid-kernel/web/web.js") },
      {
        find: /^@solidjs\/router$/,
        replacement: resolve(HERE, "../client-compiler/node_modules/@solidjs/router"),
      },
    ],
  },
  test: {
    ...sharedTest,
    server: { deps: { inline: [/@solidjs\/router/, /@solidjs\/web/] } },
    exclude: [
      ...sharedTest.exclude,
      ...offDefaultUnder("packages/karst"),
      ...(process.env.RELEASE_QUALIFICATION === "1" ? [] : RELEASE_QUALIFICATION_TESTS),
    ],
  },
});
