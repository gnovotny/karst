/**
 * The tab build's file view of an exported tree and its packages, without an install. The tree's
 * files appear under `/build`; its lockfile decides which package instance each import reaches, as
 * pnpm lays them out: `/build/node_modules/<name>` links to the root's instance, and instance `n`
 * of the lock appears at `/i/<n>/node_modules/<name>` beside links to its own dependencies, and to
 * the hoisted instance of any other name, as npm and pnpm's hoisting let an undeclared import work. A
 * package's files come from the first source that holds its name and version (the tree's
 * `file:` archives, then in the browser runtime the image's `export` group, the project's installed
 * packages and the image's own, natively the project's installed packages and the npm registry;
 * `solid-js`, `@solidjs/web` and `@solidjs/router` are the image's or the project install's, with
 * Karst's patches); a package no source holds refuses KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE when
 * the build first reaches it. Only the reads `@karst/dependencies`' resolver and the bundler make
 * are served: `stat`, `realpath` and `readFile`.
 */
import { gunzip, untar } from "@karst/dependencies/installer-archive";
import {
  dirnameOf,
  fileError,
  memoryFileStore,
  normalizePath,
  type FileStat,
  type FileStore,
} from "@karst/dependencies/files";
import type { LockedInstance, Lockfile } from "@karst/dependencies/lockfile";

import { packageUnavailable } from "./refusal.js";

/** Where one package's files are: `dir` in `files` holds its `package.json` and files. */
export interface PackageDirectory {
  readonly files: FileStore;
  readonly dir: string;
}

/** The directory holding the instance's name and version, or undefined when this source has none. */
export type PackageSource = (instance: LockedInstance) => Promise<PackageDirectory | undefined>;

/** The tree root inside the view. */
export const BUILD_ROOT = "/build";

const decoder = new TextDecoder();

export async function versionAt(files: FileStore, dir: string): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(decoder.decode(await files.readFile(`${dir}/package.json`))) as {
      version?: unknown;
    };
    return typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/** Packages installed flat or hoisted under `nodeModules` (`<nodeModules>/<name>`), matched by version. */
export function installedPackages(files: FileStore, nodeModules: string): PackageSource {
  return async (instance) => {
    const dir = `${nodeModules}/${instance.name}`;
    return (await versionAt(files, dir)) === instance.version ? { files, dir } : undefined;
  };
}

/** The tree's `file:` package archives (the release runtime, `.karst-release/karst-runtime.tgz`). */
export function treeArchives(tree: ReadonlyMap<string, Uint8Array>): PackageSource {
  return async (instance) => {
    const path = instance.resolved?.startsWith("file:") ? instance.resolved.slice(5) : undefined;
    const archive = path === undefined ? undefined : tree.get(normalizePath(path).slice(1));
    if (archive === undefined) return undefined;
    const tar = await gunzip(archive);
    if (tar === null) return undefined;
    const files = untar(tar, instance.name, instance.version);
    const store = memoryFileStore(
      Object.fromEntries(files.map((file) => [`/package/${file.path}`, file.bytes])),
    );
    return (await versionAt(store, "/package")) === instance.version
      ? { files: store, dir: "/package" }
      : undefined;
  };
}

/**
 * `upper` over `lower`, read-only: a path `upper` lacks reads from `lower`. The image's `export`
 * group is its late pack's files over the boot files the guest already holds, since a file whose
 * bytes a boot file shares is packed only once, in the boot pack.
 */
export function layeredFiles(upper: FileStore, lower: FileStore): FileStore {
  const unsupported = (syscall: string) => (path: string) =>
    Promise.reject(fileError("EROFS", syscall, path));
  return {
    stat: async (path) => (await upper.stat(path)) ?? lower.stat(path),
    realpath: async (path) =>
      (await upper.stat(path)) === undefined ? lower.realpath(path) : path,
    readFile: async (path) =>
      (await upper.stat(path)) === undefined ? lower.readFile(path) : upper.readFile(path),
    list: async (path) => {
      const seen = new Map<string, Awaited<ReturnType<FileStore["list"]>>[number]>();
      for (const store of [lower, upper]) {
        const entries = await store.list(path).catch(() => []);
        for (const entry of entries) seen.set(entry.name, entry);
      }
      if (seen.size === 0) throw fileError("ENOENT", "scandir", path);
      return [...seen.values()];
    },
    writeFile: unsupported("open"),
    mkdir: unsupported("mkdir"),
    remove: unsupported("unlink"),
  };
}

type Located =
  | { readonly kind: "tree"; readonly path: string }
  | { readonly kind: "directory" }
  | { readonly kind: "package"; readonly instance: number; readonly rest: string };

/** Splits `segments[at...]` into a package name (one or two segments) and the rest. */
function packageName(
  segments: readonly string[],
  at: number,
): { name: string; rest: string[] } | { scope: string } | undefined {
  const first = segments[at];
  if (first === undefined) return undefined;
  if (!first.startsWith("@")) return { name: first, rest: segments.slice(at + 1) };
  const second = segments[at + 1];
  return second === undefined
    ? { scope: first }
    : { name: `${first}/${second}`, rest: segments.slice(at + 2) };
}

/**
 * The view over `tree` (paths relative to the tree root) and `lock`'s instances, each package read
 * from the first of `sources` that holds it.
 */
export function packageView(
  tree: ReadonlyMap<string, Uint8Array>,
  lock: Lockfile,
  sources: readonly PackageSource[],
): FileStore {
  const keys = [...lock.instances.keys()];
  const index = new Map(keys.map((key, at) => [key, at]));
  const instances = [...lock.instances.values()];
  const treeDirectories = new Set<string>();
  for (const path of tree.keys())
    for (let dir = dirnameOf(`/${path}`); dir !== "/"; dir = dirnameOf(dir))
      treeDirectories.add(dir);
  const located = new Map<number, Promise<PackageDirectory>>();
  // A package that imports one it does not declare finds it where npm and pnpm hoist it: the root's
  // instance, or else the first of that name.
  const hoisted = new Map<string, string>(Object.entries(lock.root));
  for (const [key, locked] of lock.instances)
    if (!hoisted.has(locked.name)) hoisted.set(locked.name, key);

  const directory = (instance: number): Promise<PackageDirectory> => {
    let pending = located.get(instance);
    if (pending === undefined) {
      pending = (async () => {
        const locked = instances[instance]!;
        for (const source of sources) {
          const found = await source(locked);
          if (found !== undefined) return found;
        }
        throw packageUnavailable(locked.name, locked.version);
      })();
      located.set(instance, pending);
    }
    return pending;
  };

  /** Follows the view's links: the canonical place a path names, or undefined. */
  const locate = (path: string): Located | undefined => {
    const segments = normalizePath(path).split("/").slice(1);
    for (let hops = 0; hops < 64; hops += 1) {
      if (segments[0] === "build") {
        if (segments[1] !== "node_modules") {
          const relative = segments.slice(1).join("/");
          if (relative === "" || treeDirectories.has(`/${relative}`)) return { kind: "directory" };
          return tree.has(relative) ? { kind: "tree", path: relative } : undefined;
        }
        const named = packageName(segments, 2);
        if (named === undefined) return { kind: "directory" };
        if ("scope" in named)
          return Object.keys(lock.root).some((name) => name.startsWith(`${named.scope}/`))
            ? { kind: "directory" }
            : undefined;
        const key = lock.root[named.name];
        if (key === undefined) return undefined;
        segments.splice(
          0,
          segments.length,
          "i",
          String(index.get(key)),
          "node_modules",
          ...named.name.split("/"),
          ...named.rest,
        );
        continue;
      }
      if (segments[0] !== "i") return undefined;
      const instance = Number(segments[1]);
      const locked = instances[instance];
      if (locked === undefined || !/^\d+$/u.test(segments[1]!)) return undefined;
      if (segments.length === 2) return { kind: "directory" };
      if (segments[2] !== "node_modules") return undefined;
      const named = packageName(segments, 3);
      if (named === undefined) return { kind: "directory" };
      if ("scope" in named) {
        const names = [locked.name, ...Object.keys(locked.dependencies), ...hoisted.keys()];
        return names.some((name) => name.startsWith(`${named.scope}/`))
          ? { kind: "directory" }
          : undefined;
      }
      if (named.name === locked.name) {
        // The package's own nested node_modules are not the lock's layout: its dependencies are siblings.
        if (named.rest.includes("node_modules")) return undefined;
        return { kind: "package", instance, rest: named.rest.join("/") };
      }
      const key = locked.dependencies[named.name] ?? hoisted.get(named.name);
      if (key === undefined) return undefined;
      segments.splice(
        0,
        segments.length,
        "i",
        String(index.get(key)),
        "node_modules",
        ...named.name.split("/"),
        ...named.rest,
      );
    }
    return undefined;
  };

  const canonical = (place: Located): string => {
    if (place.kind === "tree") return `${BUILD_ROOT}/${place.path}`;
    if (place.kind === "package") {
      const name = instances[place.instance]!.name;
      return `/i/${place.instance}/node_modules/${name}${place.rest === "" ? "" : `/${place.rest}`}`;
    }
    throw new Error("a directory of the view has no single canonical path");
  };

  const stat = async (path: string): Promise<FileStat | undefined> => {
    const place = locate(path);
    if (place === undefined) return undefined;
    if (place.kind === "directory") return { kind: "directory", size: 0 };
    if (place.kind === "tree") return { kind: "file", size: tree.get(place.path)!.byteLength };
    const found = await directory(place.instance);
    return found.files.stat(place.rest === "" ? found.dir : `${found.dir}/${place.rest}`);
  };

  const readOnly = (syscall: string) => (path: string) =>
    Promise.reject(fileError("EROFS", syscall, path));
  return {
    stat,
    realpath: async (path) => {
      const place = locate(path);
      if (place === undefined || (await stat(path)) === undefined)
        throw fileError("ENOENT", "realpath", path);
      return place.kind === "directory" ? normalizePath(path) : canonical(place);
    },
    readFile: async (path) => {
      const place = locate(path);
      if (place === undefined || place.kind === "directory")
        throw fileError(place === undefined ? "ENOENT" : "EISDIR", "open", path);
      if (place.kind === "tree") return tree.get(place.path)!;
      const found = await directory(place.instance);
      return found.files.readFile(`${found.dir}/${place.rest}`);
    },
    list: (path) => Promise.reject(fileError("ENOTSUP", "scandir", path)),
    writeFile: readOnly("open"),
    mkdir: readOnly("mkdir"),
    remove: readOnly("unlink"),
  };
}
