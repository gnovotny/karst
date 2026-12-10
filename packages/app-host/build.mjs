// Serve-time bundle. Inlines the @karst/* source graph reachable from
// src/main.ts into one ESM file; keeps packages that require runtime-local assets
// external. esbuild's JavaScript API locates its native binary relative to its own
// installed package and therefore cannot be embedded in this bundle. esbuild resolves the
// repo's TypeScript-style `./foo.js` imports to `./foo.ts` and honors each workspace
// package's `exports: "./src/index.ts"`, so no per-package dist build is needed.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { solidBuildTokensPlugin } from "../karst/scripts/solid-build-tokens.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  conditions: ["node", "import"],
  alias: {
    "@solidjs/signals": join(here, "..", "solid-kernel", "signals", "src", "index.ts"),
  },
  define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
  plugins: [solidBuildTokensPlugin(false)],
  metafile: true,
  sourcemap: true, // keep readable stacks (errorTaming:"unsafe") for coded diagnostics
  // esbuild's ESM output uses a __require shim that throws on dynamic require of an
  // external CJS module (e.g. pg-logical-replication's load-time `require("pg")`).
  // Rebind `require` to a real createRequire so external CJS requires resolve; also
  // supply __filename/__dirname, which inlined CJS deps (e.g. typescript) read at
  // load time and which are undefined in ESM scope.
  banner: {
    js:
      "import { createRequire as __karstCreateRequire } from 'node:module';" +
      "import { fileURLToPath as __karstFileURLToPath } from 'node:url';" +
      "import { dirname as __karstDirname } from 'node:path';" +
      "const require = __karstCreateRequire(import.meta.url);" +
      "const __filename = __karstFileURLToPath(import.meta.url);" +
      "const __dirname = __karstDirname(__filename);",
  },
  logLevel: "info",
};

export async function buildBundle() {
  const insertPreparation = await build({
    ...shared,
    entryPoints: [join(here, "src", "module-insert-preparation.ts")],
    outfile: join(here, "dist", "module-insert-preparation.js"),
  });
  const activation = await build({
    ...shared,
    entryPoints: [join(here, "src", "shape-activation.ts")],
    outfile: join(here, "dist", "shape-activation.js"),
    // Kit stays a runtime import of the activation chunk. Inlining it
    // pulls optional driver peers the serving image does not install.
    external: [
      "esbuild",
      "pg",
      "drizzle-kit",
      "drizzle-kit/api-postgres",
      "drizzle-kit/payload/sqlite",
    ],
  });
  const serving = await build({
    ...shared,
    entryPoints: [join(here, "src", "main.ts")],
    outfile: join(here, "dist", "main.js"),
    external: ["esbuild", "pg"],
    plugins: [
      ...shared.plugins,
      {
        name: "external-shape-activation",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /shape-activation\.js$/ }, () => ({
            path: "./shape-activation.js",
            external: true,
          }));
        },
      },
    ],
  });
  return { ...serving, activation, insertPreparation };
}

// Allow `node build.mjs` as a CLI (the `bundle` script) and `import { buildBundle }` from tests.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildBundle().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
