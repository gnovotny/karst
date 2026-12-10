// The Cloudflare tab build run in Node over an installed export, on the export's own compilers
// where its Vite build has them (the guest runs the image's, at the versions it checks against the
// lockfile): Babel as the Solid plugin loads it, Solid's JSX plugin and Vite's lightningcss;
// esbuild is the checkout's.
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

import { publicEnvironmentOf } from "@karst/nf-core/public-environment";
import {
  nodeProjectRootFileSystem,
  openProjectAcceptedHistoryReadOnly,
  validateProjectRoot,
} from "@karst/project-service";

import { memoryFileStore } from "../../../dependencies/src/files.js";
import { diskFileStore } from "../../../dependencies/src/files-node.js";
import {
  buildCloudflareWorker,
  type TabBuildTools,
} from "../../../project-service/src/cloudflare/build/build.js";
import {
  deployBuildFactsV1,
  type DeployBuildFactsV1,
} from "../../../project-service/src/cloudflare/build/facts.js";
import { layeredFiles } from "../../../project-service/src/cloudflare/build/packages.js";
import type {
  CloudflareWorkerBuildV1,
  CloudflareWorkerConfigV1,
} from "../../../project-service/src/cloudflare/worker-build.js";

const PACKAGES = fileURLToPath(new URL("../../../", import.meta.url));

/** `require` from the package `name` that `from` reaches through its `node_modules` lookup. */
function requireFrom(from: NodeJS.Require, name: string): NodeJS.Require {
  const directory = (from.resolve.paths(name) ?? [])
    .map((nodeModules) => join(nodeModules, name))
    .find((candidate) => existsSync(join(candidate, "package.json")));
  if (directory === undefined) throw new Error(`${name} is not installed`);
  return createRequire(join(realpathSync(directory), "package.json"));
}

export function nodeTabBuildTools(app: string): TabBuildTools {
  const compiler = createRequire(join(PACKAGES, "client-compiler/package.json"));
  const esbuild = compiler("esbuild") as Pick<TabBuildTools, "build">;
  const exported = createRequire(join(app, "package.json"));
  const solidVite = requireFrom(exported, "@solidjs/vite-plugin");
  type Lightning = { transform(options: object): { code: Uint8Array } };
  return {
    build: esbuild.build,
    babel: solidVite("@babel/core") as TabBuildTools["babel"],
    solidJsx: exported("@solidjs/babel-plugin"),
    viteCss: (css, options) =>
      new TextDecoder().decode(
        (requireFrom(exported, "vite")("lightningcss") as Lightning).transform({
          ...options,
          filename: "app.css",
          code: new TextEncoder().encode(css),
        }).code,
      ),
  };
}

/** The export's tree as the exporter hands it over: every file but installs and build output. */
export async function exportTree(app: string): Promise<Map<string, Uint8Array>> {
  const tree = new Map<string, Uint8Array>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (prefix === "" && ["node_modules", "dist", "dist-tab", ".wrangler"].includes(entry.name))
        continue;
      if (entry.isDirectory()) await walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile())
        tree.set(`${prefix}${entry.name}`, await readFile(join(dir, entry.name)));
    }
  };
  await walk(app, "");
  return tree;
}

/**
 * The deploy facts of the stopped project's current accepted revision, as Helm's Deploy reads them,
 * with the `PUBLIC_` values of the project's `.env` (the preview's, without inherited ones).
 */
export async function deployFacts(projectPath: string): Promise<DeployBuildFactsV1> {
  const project = await validateProjectRoot(projectPath, nodeProjectRootFileSystem);
  const history = await openProjectAcceptedHistoryReadOnly(project);
  try {
    const selector = history.currentSelector();
    if (selector === null) throw new Error(`${projectPath} has no accepted revision`);
    const loaded = await history.loadAcceptedRevisionMaterial(selector);
    const dotenv = await readFile(join(projectPath, ".env"), "utf8").catch(() => "");
    return deployBuildFactsV1(loaded, publicEnvironmentOf(parseEnv(dotenv)));
  } finally {
    await history.close();
  }
}

/**
 * Builds `tree` (default: the export's own) with `facts` over the export's install, timing it and
 * sampling its peak RSS. The build reads the tree from its file store at the root, so a given tree
 * lies over the export's files there.
 */
export async function tabBuild(
  app: string,
  facts: DeployBuildFactsV1,
  tree?: ReadonlyMap<string, Uint8Array>,
): Promise<{ build: CloudflareWorkerBuildV1; ms: number; peakRssMB: number }> {
  const root = await realpath(app);
  const tools = nodeTabBuildTools(root);
  let peak = process.memoryUsage().rss;
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 10);
  const started = performance.now();
  try {
    const files =
      tree === undefined
        ? diskFileStore()
        : layeredFiles(
            memoryFileStore(
              Object.fromEntries([...tree].map(([path, bytes]) => [`${root}/${path}`, bytes])),
            ),
            diskFileStore(),
          );
    const build = await buildCloudflareWorker({
      tree: tree ?? (await exportTree(root)),
      files,
      root,
      tools,
      facts,
    });
    return {
      build,
      ms: Math.round(performance.now() - started),
      peakRssMB: Math.round(peak / 2 ** 20),
    };
  } finally {
    clearInterval(sampler);
  }
}

/**
 * The `wrangler.json` for a build's server folder, in the shape `@cloudflare/vite-plugin` writes
 * `dist/server/wrangler.json`: the configuration with `main` its one module, no bundling, and the
 * client folder as the Worker's assets. Production deploys through API metadata instead.
 */
function deployedWranglerJson(
  worker: CloudflareWorkerConfigV1,
  main: string,
): Record<string, unknown> {
  return {
    name: worker.name,
    main,
    compatibility_date: worker.compatibilityDate,
    compatibility_flags: [...worker.compatibilityFlags],
    no_bundle: true,
    rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
    assets: { directory: "../client" },
    ...(worker.d1Databases.length === 0
      ? {}
      : {
          d1_databases: worker.d1Databases.map((row) => ({
            binding: row.binding,
            database_name: row.databaseName,
          })),
        }),
    ...(worker.durableObjects.length === 0
      ? {}
      : {
          durable_objects: {
            bindings: worker.durableObjects.map((row) => ({
              name: row.name,
              class_name: row.className,
            })),
          },
        }),
    ...(worker.migrations.length === 0
      ? {}
      : {
          migrations: worker.migrations.map((row) => ({
            tag: row.tag,
            new_sqlite_classes: [...row.newSqliteClasses],
          })),
        }),
  };
}

/** Writes a build as `wrangler dev` reads it: `<out>/client/`, `<out>/server/` and its `wrangler.json`. */
export async function writeTabBuild(build: CloudflareWorkerBuildV1, out: string): Promise<string> {
  await rm(out, { recursive: true, force: true });
  for (const file of build.assets) {
    await mkdir(dirname(join(out, "client", file.path)), { recursive: true });
    await writeFile(join(out, "client", file.path), file.bytes);
  }
  await mkdir(join(out, "server"), { recursive: true });
  for (const file of build.modules) await writeFile(join(out, "server", file.path), file.bytes);
  const config = join(out, "server/wrangler.json");
  await writeFile(config, JSON.stringify(deployedWranglerJson(build.worker, build.main), null, 2));
  return config;
}
