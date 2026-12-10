// packages/authoring/vitest.config.ts — shared defaults plus the browser renderer for client image code.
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
  solidForkTestAliases,
  solidForkDefines,
  solidEcosystemInline,
} from "../../vitest.shared";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT_IMAGE = resolve(HERE, "../client-runtime/src/image/");

/**
 * Client image code runs under jsdom here (`runtime-signal-seam`, `module-scope-instance`), but this
 * package has no `browser` condition, so its `@solidjs/web` import resolved to the server build
 * (`isServer === true`) beside the client `solid-js`. Bind it to the vendored browser build the
 * runtime ships, as `client-runtime/vitest.config.ts` does; other importers keep their resolution.
 */
const clientImageRenderer = {
  name: "karst-client-image-renderer",
  enforce: "pre" as const,
  resolveId(source: string, importer: string | undefined) {
    if (source !== "@solidjs/web" || importer?.startsWith(`${CLIENT_IMAGE}/`) !== true) return null;
    return resolve(HERE, "../solid-kernel/web/web.js");
  },
};

export default defineConfig({
  root: HERE,
  plugins: [clientImageRenderer],
  define: solidForkDefines,
  resolve: { alias: solidForkTestAliases },
  test: {
    ...sharedTest,
    server: { deps: { inline: solidEcosystemInline } },
    // This package owns slow-lane members (`legit-ts`, `checker-integration`). The exclude is NOT optional
    // bookkeeping: `lint-test-gates` proves the UNION of both lanes covers every tracked file, so a file
    // left in both lanes still passes that check while silently running TWICE. Adding to
    // SLOW_TESTS without this line reschedules nothing.
    exclude: [...sharedTest.exclude, ...offDefaultUnder("packages/authoring")],
  },
});
