#!/usr/bin/env node
/** Build the installed Karst runtime fixture used by project-service integration tests. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  buildFrozenAssets,
  buildLucideAssets,
  bundleClientExecutorRuntime,
  buildExecutables,
  buildProjectExports,
  transpileSolidKernel,
  copySpellingData,
  LUCIDE_ASSETS_DIR,
  produceReleaseModuleRuntime,
  RELEASE_MODULE_RUNTIME_DIR,
  releasePackageImports,
} from "./assemble-release.mjs";
import { isSourceInput } from "./prepare-source-runtime.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
export const PROJECT_SERVICE_TEST_FIXTURE = join(
  REPO,
  ".karst/test-fixtures/project-service-runtime",
);
export const FIXTURE_MARKER = ".karst-project-service-test-fixture.json";
const FIXTURE_SCHEMA = "karst.project-service-test-fixture.v1";
const FIXTURE_SOURCE_PATHSPECS = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "packages",
];

/**
 * The checkout's fixture inputs, tracked and untracked, as their bytes stand now. Test sources are
 * left out by the source runtime's rule (`isSourceInput`): the fixture runs the same builders.
 */
export function fixtureSourceDigest() {
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...FIXTURE_SOURCE_PATHSPECS,
    ],
    { cwd: REPO, encoding: "buffer" },
  )
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "" && isSourceInput(path))
    .sort();
  const hash = createHash("sha256");
  for (const path of paths) {
    let bytes;
    try {
      bytes = readFileSync(join(REPO, path));
    } catch {
      // A tracked file deleted in the working tree.
      continue;
    }
    hash.update(path).update("\0").update(bytes).update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

/** The source digest a fixture's marker records; undefined when it has no recognized marker. */
async function builtSourceDigest(target) {
  try {
    const marker = JSON.parse(await readFile(join(target, FIXTURE_MARKER), "utf8"));
    return marker?.schema === FIXTURE_SCHEMA ? marker.sourceDigest : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The fixture, rebuilt unless its marker names the checkout's current sources: a stale one would
 * run code the tree no longer has. Test global setup calls this once per run.
 */
export async function ensureProjectServiceTestFixture(target = PROJECT_SERVICE_TEST_FIXTURE) {
  if ((await builtSourceDigest(target)) === fixtureSourceDigest()) return resolve(target);
  return prepareProjectServiceTestFixture(target);
}

const SOURCE_TREE_CHILD_EXTERNAL_PACKAGES = new Set([
  "@electric-sql/pglite",
  "@tailwindcss/oxide",
  "drizzle-kit",
  "drizzle-orm",
  "esbuild",
  "lightningcss",
  "pg",
  "tailwindcss",
]);

async function buildProjectServiceHostChild(staging) {
  const census = JSON.parse(
    await readFile(join(REPO, "packages/karst/release-input-census.json"), "utf8"),
  );
  const entries = [
    "project-service-host-child",
    "shape-generation",
    "pglite-worker",
    "module-insert-preparation",
    "module-collection-runtime",
    "module-collection-dialect-pg",
    "module-collection-dialect-sqlite",
    "nf-worker-runtime",
    "ui-render-worker-runtime",
    "client-transform-worker",
  ].map((entryId) => {
    const entry = census.productionEntries.find(({ id }) => id === entryId);
    if (entry === undefined) throw new TypeError(`release inputs are missing ${entryId}`);
    return entry;
  });
  // This fixture exercises the source-tree composition, not an installed release. Keep the
  // child runtime's DB/compiler seams external, while bundling workspace Solid/browser peers
  // that are installed as release peers but cannot execute directly from the checkout graph.
  const exactInstalledDependencies = census.exactInstalledDependencies.filter(({ name }) =>
    SOURCE_TREE_CHILD_EXTERNAL_PACKAGES.has(name),
  );
  const privateWorkspaceOrigins = [...census.privateWorkspaceOrigins, "solid-kernel"];
  await buildExecutables(
    staging,
    { ...census, productionEntries: entries, exactInstalledDependencies, privateWorkspaceOrigins },
    "project-service test fixture",
    { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
  );
}

/** The release exports test projects install as built: `karst/reactive-data` and the catalog helpers. */
const FIXTURE_PROJECT_EXPORTS = ["karst/reactive-data", "karst/catalog/logic"];

async function buildFixtureProjectExports(staging) {
  const census = JSON.parse(
    await readFile(join(REPO, "packages/karst/release-input-census.json"), "utf8"),
  );
  const projectExports = census.projectExports.filter(({ specifier }) =>
    FIXTURE_PROJECT_EXPORTS.includes(specifier),
  );
  if (projectExports.length !== FIXTURE_PROJECT_EXPORTS.length)
    throw new TypeError(`release inputs must select ${FIXTURE_PROJECT_EXPORTS.join(" and ")}`);
  await buildProjectExports(staging, { ...census, projectExports });
}

async function assertReplaceable(target) {
  if (!existsSync(target)) return;
  let marker;
  try {
    marker = JSON.parse(await readFile(join(target, FIXTURE_MARKER), "utf8"));
  } catch (error) {
    throw new TypeError(`refusing to replace unrecognized test fixture at ${target}`, {
      cause: error,
    });
  }
  if (marker?.schema !== FIXTURE_SCHEMA) {
    throw new TypeError(`refusing to replace unrecognized test fixture at ${target}`);
  }
}

async function assertFixture(target) {
  for (const path of [
    "package.json",
    "frozen/frozen-manifest.json",
    "frozen/client-library.json",
    "dist/project-service-host-child.js",
    `${RELEASE_MODULE_RUNTIME_DIR}/node-async-local/worker/__karst/runtime.js`,
    `${LUCIDE_ASSETS_DIR}/generate.mjs`,
    `${LUCIDE_ASSETS_DIR}/read.mjs`,
    "dist/shape-generation.js",
    "dist/pglite-worker.js",
    "dist/drizzle/index.js",
    "dist/drizzle/pg-core.js",
    "dist/client-transform-worker.js",
    "dist/module-insert-preparation.js",
    "dist/module-collection-runtime.js",
    "dist/module-collection-dialect-pg.js",
    "dist/module-collection-dialect-sqlite.js",
    "dist/nf-worker-runtime.js",
    "dist/ui-render-worker-runtime.js",
    "dist/runtime/client-executor.js",
    "dist/spelling/en_US.trie",
    "dist/runtime/solid-kernel/solid/src/index.js",
    "dist/runtime/solid-kernel/signals/src/index.js",
    "dist/runtime/solid-kernel/web/web.js",
    "dist/runtime/solid-kernel/web/server.js",
    "dist/reactive-data/index.js",
    "dist/reactive-data/index.d.ts",
    "dist/catalog/logic.js",
    "dist/catalog/logic.d.ts",
  ]) {
    if (!(await stat(join(target, path))).isFile()) {
      throw new TypeError(`project-service test fixture is missing ${path}`);
    }
  }
}

/** Replace only a marker-owned fixture after a complete successor has been built. */
export async function prepareProjectServiceTestFixture(target = PROJECT_SERVICE_TEST_FIXTURE) {
  const output = resolve(target);
  await assertReplaceable(output);
  // Before the build: a source edited while it runs leaves the marker naming the older tree.
  const sourceDigest = fixtureSourceDigest();
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  // Stage beside the output: the final rename must not cross a mount (EXDEV from os.tmpdir()).
  const staging = await mkdtemp(join(parent, ".project-service-runtime-staging-"));
  let previous;
  try {
    await symlink(
      join(REPO, "packages/app-host/node_modules"),
      join(staging, "node_modules"),
      "dir",
    );
    const builds = await Promise.allSettled([
      transpileSolidKernel(staging),
      bundleClientExecutorRuntime(staging),
      buildProjectServiceHostChild(staging),
      buildFixtureProjectExports(staging),
      // The packaged executor generates Lucide from these release assets, like a Node release's.
      buildLucideAssets(staging),
    ]);
    // Finish sibling writes before cleaning staging after a failed build.
    for (const result of builds) {
      if (result.status === "rejected") throw result.reason;
    }
    await buildFrozenAssets(staging);
    await copySpellingData(staging);
    // Match the installed Karst package's module mode so Node loads the
    // generated .js entry directly instead of reparsing the large bundle, and its
    // shared drizzle-orm subpath imports and spell-check data.
    await writeFile(
      join(staging, "package.json"),
      `${JSON.stringify({ private: true, type: "module", imports: releasePackageImports() })}\n`,
      "utf8",
    );
    // The packaged executor copies its runtime groups instead of building them per generation.
    await produceReleaseModuleRuntime(staging, join(staging, RELEASE_MODULE_RUNTIME_DIR));
    await assertFixture(staging);
    await writeFile(
      join(staging, FIXTURE_MARKER),
      `${JSON.stringify({ schema: FIXTURE_SCHEMA, sourceDigest })}\n`,
      "utf8",
    );
    if (existsSync(output)) {
      previous = await mkdtemp(join(parent, ".project-service-runtime-previous-"));
      await rm(previous, { recursive: true });
      await rename(output, previous);
    }
    try {
      await rename(staging, output);
    } catch (error) {
      if (previous !== undefined && !existsSync(output)) await rename(previous, output);
      throw error;
    }
    if (previous !== undefined) await rm(previous, { recursive: true, force: true });
    process.stdout.write(`prepared project-service test fixture at ${output}\n`);
    return output;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  await prepareProjectServiceTestFixture();
}
