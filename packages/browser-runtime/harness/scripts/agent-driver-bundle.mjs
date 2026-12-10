// `test/agent-driver-guest.ts` as one program for the runtime's supervisor, shared by the Chrome
// journeys and `node-sdk-p1-check.mjs`. `@karst/os/node` resolves to that runtime's own
// replacement, as in its release, so every channel is that runtime's.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** One CommonJS program the browser supervisor mounts beside boot. */
export async function bundleAgentDriver() {
  const built = await build({
    entryPoints: [join(REPOSITORY, "packages/browser-runtime/harness/test/agent-driver-guest.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    write: false,
    logLevel: "error",
    // Bundled CommonJS (TypeScript's lib) reads require and __filename, which ESM does not define;
    // bundled ESM reads import.meta.url, which CommonJS does not define.
    banner: {
      js: "var __driverImportMetaUrl = require('node:url').pathToFileURL(__filename).href;",
    },
    define: { "import.meta.url": "__driverImportMetaUrl" },
    // Exact match: esbuild's `alias` would also rewrite `@karst/os/node/<subpath>`, which the
    // replacement itself imports.
    plugins: [
      {
        name: "browser-platform",
        setup(api) {
          api.onResolve({ filter: /^@karst\/os\/node$/ }, () => ({
            path: join(REPOSITORY, "packages/browser-runtime/src/platform.ts"),
          }));
        },
      },
    ],
  });
  const text = built.outputFiles[0]?.text;
  if (text === undefined) throw new Error("agent driver bundle was not emitted");
  return text;
}
