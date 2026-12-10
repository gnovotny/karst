import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import {
  compileLibraryPartition,
  encodeLibraryPartition,
  type LibraryPartition,
} from "@karst/client-compiler/library-partition";
import { sha256Hex } from "@karst/crypto";
import { diskFileStore } from "@karst/dependencies/files-node";
import { npmClosurePinOverrides } from "@karst/dependencies/release";

export type Manifest = Readonly<{
  name: string;
  version: string;
  dependencies?: Readonly<Record<string, string>>;
  optionalDependencies?: Readonly<Record<string, string>>;
  peerDependencies?: Readonly<Record<string, string>>;
  peerDependenciesMeta?: Readonly<Record<string, { optional?: boolean }>>;
}>;

const readManifest = async (directory: string): Promise<Manifest> =>
  JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as Manifest;

/** The installed directory `name` resolves to from `from`, searching up through `node_modules`. */
async function locateInstalledPackage(name: string, from: string): Promise<string | undefined> {
  for (let directory = from; ; directory = dirname(directory)) {
    const candidate = join(directory, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpath(candidate);
    if (dirname(directory) === directory) return undefined;
  }
}

const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

/**
 * A ranged edge inside the partition's closure, held at the version the release compiled. The
 * closure is every package the compile read (`LibraryPartition.read`), not only those with code in
 * its output: a package the build reads and drops still moves the identity. A created project
 * installs the pin as a package-manager override, so the files its partition compile reads are the
 * release's files, not whatever the range resolves to on the day it is created: for pnpm scoped to
 * the exact parent (`parent@parentVersion>dependency`), for npm one top-level rule per dependency
 * (`npmClosurePinOverrides`).
 */
export interface ReleaseClosurePin {
  readonly parent: string;
  readonly parentVersion: string;
  readonly dependency: string;
  readonly version: string;
}

interface ReleaseLibraryPartitionInput {
  /** The staged `karst` package. */
  readonly karstRoot: string;
  /**
   * The installed directory of one of karst's exactly pinned requirements, or `undefined` for an
   * optional one this platform lacks. Their own dependencies resolve from where they are installed.
   */
  readonly locate: (name: string, version: string) => Promise<string | undefined>;
  /**
   * What a created project depends on besides `karst` (`create-templates.ts`
   * `starterDependencies`), exactly. Each is in karst's own closure; the compile refuses a
   * version that differs from the one it placed.
   */
  readonly starterDependencies: Readonly<Record<string, string>>;
  /**
   * Rewrites the copied installation (`node_modules`) the way the release's created projects ship
   * it, before compiling: the browser image collapses its measured ESM-cycle packages, and the
   * partition must be compiled from those bytes.
   */
  readonly prepareModules?: (nodeModulesRoot: string) => Promise<unknown>;
  /**
   * Runs once the partition is compiled, with the placed installation's `karst` directory, before
   * the installation is removed: release assembly produces the executor's runtime groups there.
   */
  readonly useInstallation?: (karstRoot: string) => Promise<unknown>;
  /**
   * Reuses the closure's packages other than `karst`, as copied and prepared, from `directory`.
   * An entry's key is `key` (what the copy and `prepareModules` depend on besides the packages) and
   * each package's installed directory, so an edit to the release keeps it. On reuse `check` runs
   * `prepareModules`'s checks on `node_modules/karst` alone. The directory keeps one entry.
   */
  readonly closureCache?: Readonly<{
    directory: string;
    key: string;
    check?: (nodeModulesRoot: string) => Promise<unknown>;
  }>;
  readonly library: Readonly<{ url: string; hash: string }>;
  readonly compiler: string;
}

const KARST = "node_modules/karst";
const PNPM_VIRTUAL_STORE = "/node_modules/.pnpm/";

/** A package directory as the key names it: its pnpm virtual store entry when it has one. */
const storeEntry = (directory: string) => {
  const at = directory.lastIndexOf(PNPM_VIRTUAL_STORE);
  return at < 0 ? directory : directory.slice(at + PNPM_VIRTUAL_STORE.length);
};

/** Where a cache entry lists the packages it holds: `[path, name, version]` rows. */
const CLOSURE_PACKAGES = "packages.json";

/**
 * Keep `nodeModules` less `karst` as the cache's only entry, with the packages it holds
 * (`prepareModules` may remove packages it made unreachable).
 */
async function saveClosure(
  nodeModules: string,
  entry: string,
  packages: readonly (readonly [string, string, string])[],
): Promise<void> {
  const directory = dirname(entry);
  await mkdir(directory, { recursive: true });
  const partial = await mkdtemp(join(directory, "partial-"));
  try {
    await promisify(execFile)("cp", ["-a", nodeModules, partial]);
    await rm(join(partial, KARST), { recursive: true });
    await writeFile(join(partial, CLOSURE_PACKAGES), JSON.stringify(packages));
    await rename(partial, entry);
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
  for (const name of await readdir(directory)) {
    if (join(directory, name) !== entry)
      await rm(join(directory, name), { recursive: true, force: true });
  }
}

/**
 * The library partition a project created from this release installs, compiled at
 * release time, and the pins that make a created project install the same closure. Its inputs
 * are the release's own files and its exactly pinned dependencies, laid out as npm installs them
 * in a throwaway directory and compiled through the Karst resolver, as a source checkout
 * compiles its own. The lockfile's release check holds a created project to
 * these versions.
 */
async function compileReleaseLibraryPartition(
  input: ReleaseLibraryPartitionInput,
): Promise<Readonly<{ partition: LibraryPartition; pins: readonly ReleaseClosurePin[] }>> {
  const root = await mkdtemp(join(tmpdir(), "release-partition-"));
  try {
    const karst = await readManifest(input.karstRoot);
    // npm's layout: a package is hoisted to the top when its name is free there, otherwise nested
    // under the package that requires it; resolution walks up from the requirer, as Node does.
    const placed = new Map<string, { directory: string; manifest: Manifest }>();
    const visible = (from: string, name: string) => visiblePackage(placed, from, name);
    placed.set("node_modules/karst", { directory: input.karstRoot, manifest: karst });
    // [name, optional, located directory, requirer path]; karst's own requirements are located exactly.
    const pending: [string, boolean, string | undefined, string][] = [];
    for (const [name, optional, version] of requirements(karst)) {
      const directory = await input.locate(name, version);
      if (directory !== undefined && (await readManifest(directory)).version !== version) {
        throw new TypeError(`release partition input ${name} is not karst's pinned ${version}`);
      }
      pending.push([name, optional, directory, "node_modules/karst"]);
    }
    while (pending.length > 0) {
      const [name, optional, directory, requirer] = pending.shift()!;
      if (directory === undefined) {
        // A platform package for another system; npm skips it the same way.
        if (optional) continue;
        throw new TypeError(`release partition input ${name} is not installed for ${requirer}`);
      }
      const manifest = await readManifest(directory);
      const seen = visible(requirer, name);
      if (seen !== undefined && placed.get(seen)!.manifest.version === manifest.version) continue;
      const path = !placed.has(`node_modules/${name}`)
        ? `node_modules/${name}`
        : `${requirer === "" ? "" : `${requirer}/`}node_modules/${name}`;
      if (placed.has(path))
        throw new TypeError(`release partition inputs need two versions of ${name} at ${path}`);
      placed.set(path, { directory, manifest });
      for (const [dependency, optionalDependency] of requirements(manifest)) {
        pending.push([
          dependency,
          optionalDependency,
          await locateInstalledPackage(dependency, directory),
          path,
        ]);
      }
    }
    for (const [name, version] of Object.entries(input.starterDependencies)) {
      if (placed.get(`node_modules/${name}`)?.manifest.version !== version) {
        throw new TypeError(
          `the starter's ${name}@${version} is not the version karst's closure installs`,
        );
      }
    }
    const rows = [...placed].sort(([left], [right]) => order(left, right));
    const cache = input.closureCache;
    // Packages placed under karst would leave with it, so such a closure is not cached.
    const entry =
      cache === undefined || rows.some(([path]) => path.startsWith(`${KARST}/`))
        ? undefined
        : join(
            cache.directory,
            sha256Hex(
              JSON.stringify({
                key: cache.key,
                rows: rows
                  .filter(([path]) => path !== KARST)
                  .map(([path, { directory }]) => [path, storeEntry(directory)]),
              }),
            ),
          );
    const reused = entry !== undefined && existsSync(entry);
    if (reused) await promisify(execFile)("cp", ["-a", join(entry, "node_modules"), root]);
    for (const [path, { directory }] of rows) {
      if (reused && path !== KARST) continue;
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await cp(directory, target, {
        recursive: true,
        dereference: true,
        filter: (source) => !source.slice(directory.length).split("/").includes("node_modules"),
      });
    }
    // The created project's manifest names karst; `prepareModules` walks the closure from it.
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ private: true, dependencies: { karst: karst.version } })}\n`,
    );
    // The package installed at a closure path. A reuse checks every package the entry lists, so a
    // misplaced copy refuses instead of compiling a smaller closure.
    const held = async (path: string) => {
      const manifest = await readManifest(join(root, path)).catch(() => undefined);
      return manifest === undefined
        ? undefined
        : ([path, manifest.name, manifest.version] as const);
    };
    if (reused) {
      const listed = JSON.parse(await readFile(join(entry, CLOSURE_PACKAGES), "utf8")) as [
        string,
        string,
        string,
      ][];
      for (const [path, name, version] of listed) {
        const found = await held(path);
        if (found?.[1] !== name || found[2] !== version) {
          throw new TypeError(`cached release closure lacks ${name}@${version} at ${path}`);
        }
      }
      await cache!.check?.(join(root, "node_modules"));
    } else {
      await input.prepareModules?.(join(root, "node_modules"));
      if (entry !== undefined) {
        const packages = [];
        for (const [path] of rows) {
          const found = path === KARST ? undefined : await held(path);
          if (found !== undefined) packages.push(found);
        }
        await saveClosure(join(root, "node_modules"), entry, packages);
      }
    }
    const partition = await compileLibraryPartition({
      source: { files: diskFileStore(), root },
      library: input.library,
      compiler: input.compiler,
    });
    await input.useInstallation?.(join(root, "node_modules/karst"));
    return Object.freeze({
      partition,
      pins: releaseClosurePins(
        new Map(rows.map(([path, { manifest }]) => [path, manifest])),
        new Set(partition.read),
      ),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The package Node resolves for `name` from the package at `from`, walking up the npm layout. */
function visiblePackage(
  placed: ReadonlyMap<string, unknown>,
  from: string,
  name: string,
): string | undefined {
  for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf("/node_modules/")))) {
    const path = `${at === "" ? "" : `${at}/`}node_modules/${name}`;
    if (placed.has(path)) return path;
    if (at === "") return undefined;
  }
}

/** A manifest's [name, optional, range] requirements, optional peers excluded, by name. */
function requirements(manifest: Manifest): [string, boolean, string][] {
  return [
    ...Object.entries(manifest.dependencies ?? {}).map(
      ([name, range]): [string, boolean, string] => [name, false, range],
    ),
    ...Object.entries(manifest.optionalDependencies ?? {}).map(
      ([name, range]): [string, boolean, string] => [name, true, range],
    ),
    ...Object.entries(manifest.peerDependencies ?? {})
      .filter(([name]) => manifest.peerDependenciesMeta?.[name]?.optional !== true)
      .map(([name, range]): [string, boolean, string] => [name, false, range]),
  ].sort(([left], [right]) => order(left, right));
}

/**
 * The pins for a placed npm layout (path to manifest): every ranged edge from a closure package
 * (`name@version` in `closure`) to the closure package it resolves to, scoped to the parent's
 * exact version. Exact edges and edges leaving the closure need none. A closure that holds one
 * dependency at two versions throws KST_RELEASE_PIN_CONFLICT: npm's top-level pin rules cannot hold both.
 *
 * Throws, too, for a closure package whose version a created project does not fix: neither the
 * root (`node_modules/karst`, installed at the exact release) nor the target of an exact edge or a
 * pin from a closure package. The resolver finds a package by walking `node_modules` up, declared
 * or not, so one only an undeclared import or a package outside the closure reaches would resolve
 * whatever version the day's install places, and move the partition identity.
 */
export function releaseClosurePins(
  placed: ReadonlyMap<string, Manifest>,
  closure: ReadonlySet<string>,
): readonly ReleaseClosurePin[] {
  const pins = new Map<string, ReleaseClosurePin>();
  const root = placed.get(KARST);
  const fixed = new Set(root === undefined ? [] : [`${root.name}@${root.version}`]);
  for (const [path, manifest] of placed) {
    if (!closure.has(`${manifest.name}@${manifest.version}`)) continue;
    for (const [dependency, , range] of requirements(manifest)) {
      const target = visiblePackage(placed, path, dependency);
      const version = target === undefined ? undefined : placed.get(target)!.version;
      if (version === undefined || !closure.has(`${dependency}@${version}`)) continue;
      fixed.add(`${dependency}@${version}`);
      if (EXACT_VERSION.test(range)) continue;
      const key = `${manifest.name}@${manifest.version}>${dependency}`;
      const prior = pins.get(key);
      if (prior !== undefined && prior.version !== version) {
        throw new TypeError(`release closure needs two versions of ${key}`);
      }
      pins.set(
        key,
        Object.freeze({
          parent: manifest.name,
          parentVersion: manifest.version,
          dependency,
          version,
        }),
      );
    }
  }
  const unfixed = [...closure].filter((id) => !fixed.has(id)).sort(order);
  if (unfixed.length > 0) {
    throw new TypeError(
      `release closure reads ${unfixed.join(", ")}, which no exact edge or pin from it holds`,
    );
  }
  const sorted = Object.freeze([...pins.keys()].sort(order).map((key) => pins.get(key)!));
  npmClosurePinOverrides(sorted);
  return sorted;
}

/** The encoded release partition, as `frozen/library-partition.bin` holds it, and its pins. */
export async function releaseLibraryPartitionRecord(
  input: ReleaseLibraryPartitionInput,
): Promise<Readonly<{ bytes: Uint8Array; pins: readonly ReleaseClosurePin[] }>> {
  const { partition, pins } = await compileReleaseLibraryPartition(input);
  return Object.freeze({ bytes: encodeLibraryPartition(partition), pins });
}
