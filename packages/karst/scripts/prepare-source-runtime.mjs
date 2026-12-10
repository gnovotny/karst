#!/usr/bin/env node
/** Prepare the checkout-backed runtime and dependency authority used by tools/karst-source. */
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
  utimesSync,
} from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";
import { register as registerTsx } from "tsx/esm/api";

import {
  assertTrackedInputs,
  buildExecutables,
  buildFrozenAssets,
  buildLucideAssets,
  buildProjectExports,
  bundleClientExecutorRuntime,
  copySpellingData,
  createDistManifest,
  LUCIDE_ASSETS_DIR,
  produceReleaseModuleRuntime,
  RELEASE_MODULE_RUNTIME_DIR,
  transpileSolidKernel,
} from "./assemble-release.mjs";
import { openWorkingTreeBuildCache } from "./release-build-cache.mjs";
import {
  holdSourceRuntime,
  serviceSourceRuntimeKey,
  sourceRuntimeKey,
  sourceRuntimeStore,
  sweepSourceRuntimes,
} from "./source-runtime-store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SOURCE_CHECKOUT_ROOT = resolve(HERE, "../../..");
/** One runtime per exact source bytes (`source-runtime-store.mjs`). */
const SOURCE_RUNTIME_STORE = sourceRuntimeStore(SOURCE_CHECKOUT_ROOT);
export const SOURCE_RUNTIME_MARKER = ".karst-source-runtime.json";
/** The runtime's compiled library partition, beside its package so a packed package excludes it. */
export const SOURCE_LIBRARY_PARTITION = "library-partition.bin";
/** The checkout files the runtime's browser-shell assets were built from (`buildFrozenAssets`). */
export const SOURCE_SHELL_INPUTS = "browser-shell-inputs.json";
/** Reused build units for every runtime built from this checkout, whatever its target. */
const SOURCE_BUILD_CACHE_ROOT = join(SOURCE_CHECKOUT_ROOT, ".karst/source-build-cache");
/** The declaration type check's incremental state (`emitDeclarationTexts`). */
const SOURCE_DECLARATION_CHECK_ROOT = join(SOURCE_CHECKOUT_ROOT, ".karst/source-declaration-check");
const SOURCE_RUNTIME_SCHEMA = "karst.source-runtime.v2";
/** Where each authority package was copied from, so the next build knows which copies it may keep. */
const SOURCE_PACKAGE_ORIGINS = ".karst-source-package-origins.json";
/** The checkout paths whose bytes the runtime is built from. */
const SOURCE_INPUT_PATHSPECS = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "packages",
];
const SOURCE_CHILD_ENTRY_IDS = new Set([
  "shape-generation",
  "agent-mcp-proxy",
  "module-insert-preparation",
  "module-collection-runtime",
  "module-collection-dialect-pg",
  "module-collection-dialect-sqlite",
  "nf-worker-runtime",
  "ui-render-worker-runtime",
  "pi-mcp-extension",
  "pglite-worker",
  "project-service-host-child",
  "strada-lsp-server",
]);
const SOURCE_CHILD_EXTERNAL_PACKAGES = new Set([
  "@electric-sql/pglite",
  "@tailwindcss/oxide",
  "drizzle-kit",
  "drizzle-orm",
  "esbuild",
  "lightningcss",
  "pg",
  "tailwindcss",
]);
/**
 * The authority's direct packages: `karst` and the release's exact installed dependencies, which
 * include tsrs; Strada is the release's own `dist/typescript`. Drizzle Kit is a build input, not an
 * installed root.
 */
function sourceAuthorityRootPackages(census) {
  return [
    ...new Map(
      [
        { name: "karst" },
        ...census.exactInstalledDependencies.filter(({ name }) => name !== "drizzle-kit"),
      ].map((row) => [row.name, row]),
    ).values(),
  ].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}
// PGlite's Emscripten socket implementation requires ws without declaring it. The checkout
// runtime materializes this exact edge in its synthetic npm installation and lock.
const SOURCE_RUNTIME_DEPENDENCIES = Object.freeze({
  "@electric-sql/pglite@0.5.13": Object.freeze({ ws: "8.22.0" }),
});

const normalize = (path) => path.split(sep).join("/");

/**
 * Test sources: Vitest's `*.test.*` / `*.spec.*` files and everything under a `test/` or `tests/`
 * directory (helpers, fixtures). No builder reads them: the runtime is built from esbuild and
 * declaration entries whose recorded inputs (`release-build-cache.mjs` unit records, the shell
 * inputs file) contain no such path, `transpileSolidKernel` walks only `solid/src` and
 * `signals/src`, and release staging refuses any `test`/`tests` path segment
 * (`FORBIDDEN_STAGE_SEGMENTS`). Editing a test therefore leaves the runtime current.
 */
const TEST_SOURCE = /(^|\/)tests?\/|\.(test|spec)\.[^/]+$/u;
/**
 * Configuration the builders read implicitly through module resolution (`package.json`, `tsconfig*.json`)
 * stays covered wherever it lives, as in the build cache's key.
 */
const CONFIG_FILE = /(^|\/)(package\.json|[tj]sconfig[^/]*\.json)$/u;

/** Whether the runtime's bytes can depend on `path`. */
export function isSourceInput(path) {
  return !TEST_SOURCE.test(path) || CONFIG_FILE.test(path);
}

function sourceInputs() {
  const output = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...SOURCE_INPUT_PATHSPECS,
    ],
    { cwd: SOURCE_CHECKOUT_ROOT, encoding: "buffer" },
  );
  return output
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "" && isSourceInput(path))
    .sort();
}

export async function sourceDigest() {
  const hash = createHash("sha256");
  for (const path of sourceInputs()) {
    const absolute = join(SOURCE_CHECKOUT_ROOT, path);
    let value;
    try {
      value = await readFile(absolute);
    } catch {
      continue;
    }
    hash.update(path).update("\0").update(value).update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

async function filesBelow(root) {
  const files = [];
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(normalize(relative(root, path)));
    }
  };
  await visit(root);
  return files.sort();
}

/**
 * The installed root of `name`: the copy Node resolves from `packages/karst`, else the virtual
 * store's hoisted link, where Node resolution from inside the store ends. The current install made
 * these links, so none names a store directory an earlier install left behind, and each names one
 * peer variant. A linked copy of another version refuses.
 */
export async function installedPackageRoot(name, version, checkout = SOURCE_CHECKOUT_ROOT) {
  for (const directory of [
    "packages/karst/node_modules",
    "node_modules",
    "node_modules/.pnpm/node_modules",
  ]) {
    const candidate = join(checkout, directory, name);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(candidate, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (manifest.version !== version)
      throw new TypeError(`source checkout installs ${name}@${manifest.version}, not ${version}`);
    return realpath(candidate);
  }
  throw new TypeError(`source checkout does not install ${name}@${version}`);
}

function dependencyGroups(manifest) {
  return {
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  };
}

/**
 * Materialize one package's files, without its nested installs. `held` is a tree that may already
 * hold these files: one with the same size and modification time is linked from there, and every
 * other file is copied with its modification time kept for the next build's comparison.
 */
async function materializePackageFiles(source, target, held) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    const prior = held === undefined ? undefined : join(held, entry.name);
    if (entry.isDirectory()) await materializePackageFiles(from, to, prior);
    else if (!entry.isFile())
      await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
    else {
      const info = statSync(from);
      const kept = prior === undefined ? undefined : lstatSync(prior, { throwIfNoEntry: false });
      if (
        kept?.isFile() &&
        kept.size === info.size &&
        Math.round(kept.mtimeMs) === Math.round(info.mtimeMs)
      ) {
        try {
          linkSync(prior, to);
          continue;
        } catch {
          // The held tree was replaced or cannot be linked from here; copy from the source.
        }
      }
      copyFileSync(from, to, constants.COPYFILE_FICLONE);
      utimesSync(to, info.atime, info.mtime);
      // Later runtimes link this file: a write through any of its names fails instead of changing all.
      if (held !== source) chmodSync(to, info.mode & 0o555);
    }
  }
}

async function resolvedDependencyRoot(packageRoot, dependencyName) {
  let cursor = packageRoot;
  while (true) {
    const candidate = join(cursor, "node_modules", dependencyName);
    try {
      if ((await stat(join(candidate, "package.json"))).isFile()) return realpath(candidate);
    } catch {
      // Continue with Node's next ancestor lookup location.
    }
    const parent = dirname(cursor);
    if (parent === cursor || !parent.startsWith(`${SOURCE_CHECKOUT_ROOT}${sep}`)) return undefined;
    cursor = parent;
  }
}

/**
 * The lock integrity of the built `karst` package. Its manifest's `files` list names
 * content-hashed chunks, so hashing it whole would change the dependency identity on every catalog
 * edit, although the library partition identity already covers that content.
 */
export function sourceKarstIntegrity(manifest) {
  return `sha256-${createHash("sha256")
    .update(JSON.stringify({ ...manifest, files: undefined }))
    .digest("hex")}`;
}

function lockIntegrity(lock, name, version) {
  const row = lock.packages?.[`${name}@${version}`];
  if (typeof row?.resolution?.integrity !== "string") {
    throw new TypeError(`source lock omits integrity for ${name}@${version}`);
  }
  return row.resolution.integrity;
}

/** `previous` is an earlier runtime's authority; its unchanged package files are linked, not copied. */
async function materializeAuthority(staging, runtimePackage, census, npmVersion, previous) {
  const authority = join(staging, "authority");
  let previousOrigins = {};
  if (previous !== undefined) {
    try {
      previousOrigins = JSON.parse(await readFile(join(previous, SOURCE_PACKAGE_ORIGINS), "utf8"));
    } catch {
      // A runtime built before origins were recorded keeps none of its copies.
    }
  }
  const installedTree = join(authority, "node_modules");
  await mkdir(installedTree, { recursive: true });
  const lock = parseYaml(await readFile(join(SOURCE_CHECKOUT_ROOT, "pnpm-lock.yaml"), "utf8"));
  const roots = [];
  for (const expected of sourceAuthorityRootPackages(census)) {
    const requestedName = expected.name;
    const physical =
      requestedName === "karst"
        ? runtimePackage
        : await installedPackageRoot(requestedName, expected.version);
    roots.push({ requestedName, physical, location: `node_modules/${requestedName}` });
  }

  const rootByPhysical = new Map();
  for (const entry of roots) rootByPhysical.set(await realpath(entry.physical), entry);
  const rootByName = new Map(roots.map((entry) => [entry.requestedName, entry]));
  const rows = new Map();
  const materialized = new Map();
  const install = async (input, ancestors) => {
    const physical = await realpath(input.physical);
    const prior = materialized.get(input.location);
    if (prior !== undefined) {
      if (prior !== physical)
        throw new TypeError(`source dependency location is ambiguous: ${input.location}`);
      return;
    }
    materialized.set(input.location, physical);
    const target = join(authority, input.location);
    // The built `karst` package is on this filesystem already; an installed package is kept from
    // the previous authority when that copy came from the same store directory.
    await materializePackageFiles(
      physical,
      target,
      physical === runtimePackage
        ? physical
        : previousOrigins[input.location] === physical
          ? join(previous, input.location)
          : undefined,
    );
    const installedManifest = JSON.parse(await readFile(join(physical, "package.json"), "utf8"));
    const supplemental =
      SOURCE_RUNTIME_DEPENDENCIES[`${installedManifest.name}@${installedManifest.version}`];
    const manifest =
      supplemental === undefined
        ? installedManifest
        : {
            ...installedManifest,
            dependencies: { ...installedManifest.dependencies, ...supplemental },
          };
    const integrity =
      manifest.name === "karst"
        ? sourceKarstIntegrity(installedManifest)
        : lockIntegrity(lock, manifest.name, manifest.version);
    rows.set(input.location, {
      name: manifest.name,
      version: manifest.version,
      integrity,
      ...(manifest.dependencies === undefined ? {} : { dependencies: manifest.dependencies }),
      ...(manifest.optionalDependencies === undefined
        ? {}
        : { optionalDependencies: manifest.optionalDependencies }),
      ...(manifest.peerDependencies === undefined
        ? {}
        : { peerDependencies: manifest.peerDependencies }),
    });
    const nextAncestors = new Map(ancestors).set(physical, input.location);
    for (const dependencyName of Object.keys(dependencyGroups(manifest)).sort()) {
      const selectedPeer =
        manifest.peerDependencies?.[dependencyName] === undefined
          ? undefined
          : rootByName.get(dependencyName);
      const dependencyPhysical =
        supplemental?.[dependencyName] !== undefined
          ? await installedPackageRoot(dependencyName, supplemental[dependencyName])
          : selectedPeer === undefined
            ? await resolvedDependencyRoot(physical, dependencyName)
            : await realpath(selectedPeer.physical);
      if (dependencyPhysical === undefined) continue;
      if (nextAncestors.has(dependencyPhysical) || rootByPhysical.has(dependencyPhysical)) continue;
      const hoisted = rootByName.get(dependencyName);
      if (hoisted === undefined) {
        const root = {
          requestedName: dependencyName,
          physical: dependencyPhysical,
          location: `node_modules/${dependencyName}`,
        };
        rootByName.set(dependencyName, root);
        rootByPhysical.set(dependencyPhysical, root);
        await install(root, new Map());
        continue;
      }
      await install(
        {
          requestedName: dependencyName,
          physical: dependencyPhysical,
          location: `${input.location}/node_modules/${dependencyName}`,
        },
        nextAncestors,
      );
    }
  };
  for (const root of roots) await install(root, new Map());

  const dependencies = Object.fromEntries(
    roots.map((entry) => {
      const row = rows.get(entry.location);
      return [entry.requestedName, row.version];
    }),
  );
  const manifest = {
    name: "karst-source-authority",
    version: "0.0.0",
    private: true,
    engines: { node: ">=24.15.0 <25 || 26.x", npm: "11.x || 12.x" },
    karst: { createdWith: { packageManager: `npm@${npmVersion}` } },
    dependencies,
  };
  await writeFile(join(authority, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(
    join(authority, "package-lock.json"),
    `${JSON.stringify({
      name: manifest.name,
      version: manifest.version,
      lockfileVersion: 3,
      packages: Object.fromEntries([
        ["", { name: manifest.name, version: manifest.version, dependencies }],
        ...[...rows].sort(([left], [right]) => left.localeCompare(right)),
      ]),
    })}\n`,
  );
  await writeFile(
    join(authority, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(authority, SOURCE_PACKAGE_ORIGINS),
    `${JSON.stringify(
      Object.fromEntries(
        [...materialized]
          .filter(([, physical]) => physical !== runtimePackage)
          .sort(([left], [right]) => left.localeCompare(right)),
      ),
    )}\n`,
  );
  return Object.freeze(
    [...materialized.keys()].sort().map((location) => join(authority, location)),
  );
}

/** The pnpm that installed the checkout's `node_modules`, from the record pnpm keeps there. */
async function installingPnpmVersion() {
  const record = await readFile(join(SOURCE_CHECKOUT_ROOT, "node_modules/.modules.yaml"), "utf8");
  const version = /^\s*"?packageManager"?:\s*"?pnpm@([^"\s]+)"?/mu.exec(record)?.[1];
  if (version === undefined)
    throw new TypeError("source checkout install does not record its pnpm version");
  return version;
}

/**
 * The checkout's working-tree build cache, staging into `staging`. Opened now: each unit is keyed
 * on the checkout's files as they are at this point.
 */
export async function openSourceBuildCache(
  staging,
  npmVersion = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim(),
) {
  return openWorkingTreeBuildCache({
    directory: SOURCE_BUILD_CACHE_ROOT,
    repository: SOURCE_CHECKOUT_ROOT,
    staging,
    esbuild: createRequire(join(HERE, "../package.json"))("esbuild"),
    toolchain: { node: process.version, npm: npmVersion, pnpm: await installingPnpmVersion() },
    untracked: SOURCE_INPUT_PATHSPECS,
  });
}

async function buildRuntimePackage(staging, census, commit, cache, untrackedInputs) {
  const runtimePackage = join(staging, "package");
  await mkdir(runtimePackage, { recursive: true });
  const selected = {
    ...census,
    productionEntries: census.productionEntries.filter((entry) =>
      SOURCE_CHILD_ENTRY_IDS.has(entry.id),
    ),
    exactInstalledDependencies: census.exactInstalledDependencies.filter(({ name }) =>
      SOURCE_CHILD_EXTERNAL_PACKAGES.has(name),
    ),
    privateWorkspaceOrigins: [...census.privateWorkspaceOrigins, "solid-kernel"],
  };
  // The browser shell builds from the runtime modules alone, so it does not wait for the rest.
  const runtimeModules = Promise.all([
    transpileSolidKernel(runtimePackage),
    bundleClientExecutorRuntime(runtimePackage, cache),
  ]);
  const results = await Promise.allSettled([
    runtimeModules.then(() => buildFrozenAssets(runtimePackage)),
    buildExecutables(
      runtimePackage,
      selected,
      commit,
      { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
      [],
      cache,
      untrackedInputs,
    ),
    buildProjectExports(
      runtimePackage,
      census,
      commit,
      cache,
      SOURCE_DECLARATION_CHECK_ROOT,
      undefined,
      untrackedInputs,
    ),
  ]);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "source runtime package builders failed");
  await writeFile(
    join(staging, SOURCE_SHELL_INPUTS),
    `${JSON.stringify(results[0].value.inputs)}\n`,
  );
  await copySpellingData(runtimePackage);
  const files = await filesBelow(runtimePackage);
  await writeFile(
    join(runtimePackage, "package.json"),
    `${JSON.stringify(
      createDistManifest(census, commit, [
        ...files,
        "package.json",
        LUCIDE_ASSETS_DIR,
        RELEASE_MODULE_RUNTIME_DIR,
      ]),
      null,
      2,
    )}\n`,
  );
  await buildLucideAssets(runtimePackage, census, cache);
  return runtimePackage;
}

async function assertPrepared(root) {
  for (const path of [
    "package/dist/project-service-host-child.js",
    "package/dist/shape-generation.js",
    "package/dist/pglite-worker.js",
    "package/dist/agent-mcp-proxy-main.js",
    "package/dist/karst-mcp.js",
    "package/dist/strada-lsp-server.js",
    "package/node_modules/drizzle-orm/package.json",
    "package/frozen/frozen-manifest.json",
    "package/dist/spelling/en_US.trie",
    `package/${RELEASE_MODULE_RUNTIME_DIR}/node-async-local/worker/__karst/runtime.js`,
    `package/${LUCIDE_ASSETS_DIR}/generate.mjs`,
    `package/${LUCIDE_ASSETS_DIR}/read.mjs`,
    `authority/node_modules/karst/${RELEASE_MODULE_RUNTIME_DIR}/node-async-local/worker/__karst/runtime.js`,
    "authority/package.json",
    "authority/package-lock.json",
    "authority/tsconfig.json",
    "authority/node_modules/karst/package.json",
    SOURCE_SHELL_INPUTS,
  ]) {
    if (!(await stat(join(root, path))).isFile())
      throw new TypeError(`source runtime is missing ${path}`);
  }
}

async function currentMarker(root) {
  try {
    return JSON.parse(await readFile(join(root, SOURCE_RUNTIME_MARKER), "utf8"));
  } catch {
    return undefined;
  }
}

/** The store's most recently built runtime other than `key`: where a build finds packages to link. */
async function newestStoredRuntime(key) {
  let newest;
  for (const name of await readdir(SOURCE_RUNTIME_STORE).catch(() => [])) {
    if (name === key || name.startsWith(".")) continue;
    const builtAt = await stat(join(SOURCE_RUNTIME_STORE, name, SOURCE_RUNTIME_MARKER)).then(
      (info) => info.mtimeMs,
      () => undefined,
    );
    if (builtAt !== undefined && (newest === undefined || builtAt > newest.builtAt))
      newest = { name, builtAt };
  }
  return newest === undefined ? undefined : join(SOURCE_RUNTIME_STORE, newest.name);
}

/**
 * The stored runtime of the live process that hosts `project`'s service, now also used by this
 * process. Undefined when no source-mode process hosts it.
 */
export async function serviceSourceRuntime(project) {
  const key = await serviceSourceRuntimeKey(SOURCE_RUNTIME_STORE, project);
  if (key === undefined) return undefined;
  await holdSourceRuntime(SOURCE_RUNTIME_STORE, key);
  const root = join(SOURCE_RUNTIME_STORE, key);
  const marker = await currentMarker(root);
  if (marker?.schema !== SOURCE_RUNTIME_SCHEMA) return undefined;
  await assertPrepared(root);
  return Object.freeze({ root, sourceDigest: marker.sourceDigest, reused: true, kept: true });
}

/** Record that this process hosts `project`'s service on `runtime`, a stored runtime it prepared. */
export function hostServiceOnSourceRuntime(runtime, project) {
  return holdSourceRuntime(SOURCE_RUNTIME_STORE, basename(runtime.root), project);
}

let libraryPartitionStore;
/**
 * The service's partition store, from source. tsx's global hooks, not `tsImport`: its namespaced
 * loader cannot resolve the `node:` builtins Rolldown's native binding requires.
 */
function importLibraryPartitionStore() {
  if (libraryPartitionStore === undefined) {
    registerTsx();
    libraryPartitionStore = import("../../project-service/src/library-partition-store.ts");
  }
  return libraryPartitionStore;
}

/**
 * The runtime identity of the exact current checkout bytes and, when `output` already holds it, the
 * reused runtime. Without `target` this process is recorded as the store runtime's user first.
 * A runtime built from untracked files is refused as a build would refuse them, unless `untracked`.
 */
async function currentSourceRuntime(target, untracked) {
  const digest = await sourceDigest();
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: SOURCE_CHECKOUT_ROOT,
    encoding: "utf8",
  }).trim();
  const npmVersion = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
  const stored = target === undefined;
  const key = sourceRuntimeKey(digest, commit, npmVersion);
  const output = stored ? join(SOURCE_RUNTIME_STORE, key) : resolve(target);
  // Recorded before the runtime is looked at, so another process's sweep keeps it.
  if (stored) await holdSourceRuntime(SOURCE_RUNTIME_STORE, key);
  const marker = await currentMarker(output);
  let reused;
  if (
    marker?.schema === SOURCE_RUNTIME_SCHEMA &&
    marker.sourceDigest === digest &&
    marker.commit === commit &&
    marker.npmVersion === npmVersion
  ) {
    if (!untracked) assertTrackedInputs(marker.untrackedInputs, commit);
    await assertPrepared(output);
    if (stored) await sweepSourceRuntimes(SOURCE_RUNTIME_STORE, key);
    reused = Object.freeze({ root: output, sourceDigest: digest, reused: true, kept: true });
  }
  return { digest, commit, npmVersion, stored, key, output, reused };
}

/** Prefixes the child's result line on its stdout (`prepareStoredSourceRuntimeInChild`). */
const CHILD_RESULT = "karst-source-runtime-result ";

/**
 * `prepareSourceRuntime()` for a long-lived process: a stored runtime for the current bytes is
 * reused here, and a build runs in a child process. A build loads the bundlers, their native
 * allocators and the build tools' modules, none of which a process can unload: in the service's own
 * process they stayed resident for its life (over 600 MiB of Rolldown's allocator alone).
 */
export async function prepareStoredSourceRuntimeInChild(onBuild, untracked = false) {
  const runtime = await currentSourceRuntime(undefined, untracked);
  if (runtime.reused !== undefined) return runtime.reused;
  onBuild?.(runtime.digest);
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx/esm"),
      fileURLToPath(import.meta.url),
      "--child",
      ...(untracked ? ["--untracked"] : []),
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const exited = new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
  let result;
  let buffered = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    buffered += text;
    for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      if (!line.startsWith(CHILD_RESULT)) {
        process.stderr.write(`${line}\n`);
        continue;
      }
      result = JSON.parse(line.slice(CHILD_RESULT.length));
      // The child holds the runtime until this process does, so no sweep removes it between.
      holdSourceRuntime(SOURCE_RUNTIME_STORE, basename(result.root)).then(
        () => child.stdin.end(),
        (error) => {
          result = error;
          child.stdin.end();
        },
      );
    }
  });
  const { code, signal } = await exited;
  if (result instanceof Error) throw result;
  if (result === undefined || code !== 0)
    throw new Error(`source runtime build failed (exit ${code ?? signal})`);
  return Object.freeze(result);
}

/**
 * Prepare or reuse the runtime for the exact current checkout bytes. Without `target` it is the
 * store's runtime for those bytes: this process is recorded as its user, and runtimes no live
 * process uses are removed. `target` names a directory of the caller's instead, which must be
 * absent or already hold this runtime. `onBuild` is told the digest before a build starts.
 *
 * `kept` is false when the checkout changed during the build: the runtime mixes two source states,
 * so it is stored under a name no later build reuses.
 *
 * `untracked` (`start --watch`) builds from untracked files Git does not ignore and names them on
 * stderr; the marker records them, so a caller without it refuses to reuse the runtime until they
 * are tracked.
 */
export async function prepareSourceRuntime(target, onBuild, untracked = false) {
  const runtime = await currentSourceRuntime(target, untracked);
  if (runtime.reused !== undefined) return runtime.reused;
  const { digest, commit, npmVersion, stored, key, output } = runtime;
  if (
    await lstat(output).then(
      () => true,
      () => false,
    )
  ) {
    throw new TypeError(`refusing to replace unrecognized source runtime at ${output}`);
  }
  onBuild?.(digest);
  await mkdir(dirname(output), { recursive: true });
  // Staged on the output's filesystem, so the final rename cannot fail EXDEV, and outside the store,
  // whose sweep removes any directory no live process holds.
  const staging = await mkdtemp(
    join(dirname(stored ? SOURCE_RUNTIME_STORE : output), ".source-runtime-staging-"),
  );
  try {
    const census = JSON.parse(
      await readFile(
        join(SOURCE_CHECKOUT_ROOT, "packages/karst/release-input-census.json"),
        "utf8",
      ),
    );
    // Build units are reused from the last build while their inputs, as they are on disk now, are
    // unchanged.
    const cache = await openSourceBuildCache(join(staging, "package"), npmVersion);
    const untrackedInputs = untracked ? new Set() : undefined;
    const runtimePackage = await buildRuntimePackage(
      staging,
      census,
      commit,
      cache,
      untrackedInputs,
    );
    const untrackedPaths = [...(untrackedInputs ?? [])].sort();
    if (untrackedPaths.length > 0)
      process.stderr.write(
        `source: built with untracked files, which a release refuses: ${untrackedPaths.join(", ")}\n`,
      );
    const previous = stored ? await newestStoredRuntime(key) : undefined;
    await materializeAuthority(
      staging,
      runtimePackage,
      census,
      npmVersion,
      previous === undefined ? undefined : join(previous, "authority"),
    );
    await rm(join(runtimePackage, "node_modules"), { recursive: true, force: true });
    await symlink("../authority/node_modules", join(runtimePackage, "node_modules"), "dir");
    // The executor's runtime groups, built once by the packaged host child through the authority's
    // packages; the authority's `karst` is a copy of the package taken before they existed.
    await produceReleaseModuleRuntime(
      runtimePackage,
      join(runtimePackage, RELEASE_MODULE_RUNTIME_DIR),
    );
    await cp(
      join(runtimePackage, RELEASE_MODULE_RUNTIME_DIR),
      join(staging, "authority/node_modules/karst", RELEASE_MODULE_RUNTIME_DIR),
      { recursive: true },
    );
    // Compile the partition once, so a start on this runtime decodes it instead of compiling. It
    // reads the authority's installed release packages, so it follows their install.
    const { writeSourceRuntimeLibraryPartition } = await importLibraryPartitionStore();
    await writeSourceRuntimeLibraryPartition(
      join(staging, "authority"),
      runtimePackage,
      join(staging, SOURCE_LIBRARY_PARTITION),
    );
    await writeFile(
      join(staging, SOURCE_RUNTIME_MARKER),
      `${JSON.stringify({
        schema: SOURCE_RUNTIME_SCHEMA,
        sourceDigest: digest,
        commit,
        npmVersion,
        untrackedInputs: untrackedPaths,
      })}\n`,
    );
    await assertPrepared(staging);
    // The builders read the checkout while other sessions edit it.
    const kept = (await sourceDigest()) === digest;
    let root = output;
    if (stored && !kept) {
      root = join(SOURCE_RUNTIME_STORE, `${key}-changed-${globalThis.crypto.randomUUID()}`);
      await holdSourceRuntime(SOURCE_RUNTIME_STORE, basename(root));
    }
    try {
      await rename(staging, root);
    } catch (error) {
      // Another process built the same bytes first; its runtime is the one to use.
      if (!stored || (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST")) throw error;
      await assertPrepared(root);
    }
    if (stored) await sweepSourceRuntimes(SOURCE_RUNTIME_STORE, basename(root));
    return Object.freeze({ root, sourceDigest: digest, reused: false, kept });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const prepared = await prepareSourceRuntime(
    undefined,
    undefined,
    process.argv.includes("--untracked"),
  );
  if (process.argv[2] === "--child") {
    // The parent ends stdin once it holds the runtime.
    process.stdout.write(`${CHILD_RESULT}${JSON.stringify(prepared)}\n`);
    process.stdin.resume();
    await new Promise((resolveEnd) => process.stdin.once("end", resolveEnd));
  } else {
    process.stdout.write(
      `${prepared.reused ? "reused" : "prepared"} source runtime ${prepared.sourceDigest}\n`,
    );
  }
}
