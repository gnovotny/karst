import { hashCanonicalId, sha256Hex } from "@karst/crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  compileLibraryExtension,
  decodeLibraryExtension,
  encodeLibraryExtension,
  libraryExtensionCandidates,
  libraryExtensionCandidatesFor,
  type LibraryExtension,
} from "@karst/client-compiler/library-extension";
import {
  compileLibraryPartition,
  decodeLibraryPartition,
  encodeLibraryPartition,
  type BundlerProvider,
  type LibraryPartition,
} from "@karst/client-compiler/library-partition";
import { ClientCompileError } from "@karst/client-compiler/session-compile";
import {
  fileError,
  joinPath,
  normalizePath,
  readText,
  type DirectoryEntry,
  type FileStat,
  type FileStore,
} from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";

import {
  retainedInstalledKarstRuntimeFileBytesV1,
  type InstalledKarstRuntimeAuthority,
} from "./installed-runtime-authority.js";
import type { ProjectDependencies } from "./project-dependencies.js";
import { RELEASE_DIRECT_PACKAGES } from "./release-direct-packages.js";

/** Where a release ships the partition its created projects install. */
export const SHIPPED_LIBRARY_PARTITION_PATH = "frozen/library-partition.bin";

/**
 * The encoded partition of the runtime, or `undefined` when it has none and the service compiles
 * it. A release ships one in its package (Rolldown never runs in a released service); a prepared
 * source runtime keeps one beside its package (`writeSourceRuntimeLibraryPartition`).
 */
export function shippedLibraryPartitionBytes(
  runtimeAuthority: InstalledKarstRuntimeAuthority,
  /** Whether a release runs: the start's read of it (`ProjectDependencies.release`). */
  released: boolean,
): Uint8Array | undefined {
  if (existsSync(join(runtimeAuthority.packageRoot, SHIPPED_LIBRARY_PARTITION_PATH))) {
    return retainedInstalledKarstRuntimeFileBytesV1(
      runtimeAuthority,
      SHIPPED_LIBRARY_PARTITION_PATH,
    );
  }
  const prepared = runtimeAuthority.libraryPartitionPath;
  if (prepared !== undefined && existsSync(prepared))
    return Uint8Array.from(readFileSync(prepared));
  if (released)
    throw new ClientCompileError(
      "<ecosystem>",
      "closure",
      "the installed release ships no library partition",
    );
  return undefined;
}

/** The libraries a swap replaces, by their directory in the `karst` package. */
export const SWAPPED_LIBRARY_DIRECTORIES = Object.freeze({
  helm: "dist/helm",
  catalog: "dist/catalog",
});
export type SwappedLibraryV1 = keyof typeof SWAPPED_LIBRARY_DIRECTORIES;

/**
 * `files` with the `karst` package at `karstRoot` (its real path) reading
 * {@link SWAPPED_LIBRARY_DIRECTORIES} from the same directories under `overlayRoot`. Each overlaid
 * directory is replaced whole; paths keep the package's names, so the partition compiles as it
 * does from the package. Writes are not overlaid: the partition compile writes nothing there.
 * Each overlaid file read is recorded in `reads`, by its path under the package (`dist/helm/…`):
 * the files the partition was compiled from.
 */
export function overlaidLibraryFileStore(
  files: FileStore,
  karstRoot: string,
  overlayRoot: string,
  reads?: Map<string, Uint8Array>,
): FileStore {
  const prefixes = Object.values(SWAPPED_LIBRARY_DIRECTORIES).map(
    (directory) =>
      [joinPath(karstRoot, directory), joinPath(overlayRoot, directory), directory] as const,
  );
  const overlaid = (
    path: string,
  ): { readonly target: string; readonly relative: string } | undefined => {
    const normalized = normalizePath(path);
    for (const [from, to, directory] of prefixes) {
      if (normalized === from || normalized.startsWith(`${from}/`)) {
        const rest = normalized.slice(from.length);
        return { target: `${to}${rest}`, relative: `${directory}${rest}` };
      }
    }
    return undefined;
  };
  return Object.freeze({
    stat: (path: string) => files.stat(overlaid(path)?.target ?? path),
    async realpath(path: string) {
      const target = overlaid(path)?.target;
      if (target === undefined) return files.realpath(path);
      if ((await files.stat(target)) === undefined) throw fileError("ENOENT", "realpath", path);
      return normalizePath(path);
    },
    async readFile(path: string) {
      const at = overlaid(path);
      if (at === undefined) return files.readFile(path);
      const bytes = await files.readFile(at.target);
      reads?.set(at.relative, bytes);
      return bytes;
    },
    list: (path: string) => files.list(overlaid(path)?.target ?? path),
    writeFile: (path: string, bytes: Uint8Array) => files.writeFile(path, bytes),
    mkdir: (path: string) => files.mkdir(path),
    remove: (path: string) => files.remove(path),
  });
}

/**
 * The swapped libraries whose files the partition read (`reads`, from
 * {@link overlaidLibraryFileStore}) differ from the same files under `basisRoot`, the root the
 * serving partition read them from. Files the partition does not read are not compared.
 */
export async function changedSwappedLibraries(
  files: FileStore,
  reads: ReadonlyMap<string, Uint8Array>,
  basisRoot: string,
): Promise<readonly SwappedLibraryV1[]> {
  const changed: SwappedLibraryV1[] = [];
  for (const [library, directory] of Object.entries(SWAPPED_LIBRARY_DIRECTORIES) as [
    SwappedLibraryV1,
    string,
  ][]) {
    for (const [relative, bytes] of reads) {
      if (!relative.startsWith(`${directory}/`)) continue;
      const before = await files.readFile(joinPath(basisRoot, relative)).catch(() => undefined);
      if (before === undefined || Buffer.compare(before, bytes) !== 0) {
        changed.push(library);
        break;
      }
    }
  }
  return Object.freeze(changed);
}

/** A project's installed browser libraries: the release's partition and the project's packages. */
export interface ProjectLibraryV1 {
  readonly partition: LibraryPartition;
  /** The partition and what its compile read, when this process compiled it (none was shipped). */
  readonly compiled?: CompiledLibraryPartitionV1;
  /** Specifiers the extension links or refuses with a reason: the project's packages. */
  readonly added: ReadonlySet<string>;
  /**
   * The project's packages compiled with esbuild against the partition for a revision importing
   * `imported`: every explicit export subpath, and each wildcard-reached one it imports (one build
   * per selection, cached). `undefined` when there are none.
   */
  readonly extension: (imported: readonly string[]) => Promise<LibraryExtension | undefined>;
}

/** Packages the release fixes; every other direct dependency is a project package. */
const RELEASE_NAMES: ReadonlySet<string> = new Set([
  "karst",
  ...Object.keys(RELEASE_DIRECT_PACKAGES),
]);

/**
 * Recent extension builds by dependency identity, partition, base library, specifier set and
 * imported wildcard-reached specifiers, so a restore to a recent lockfile reuses its build. They are kept in memory and, under a
 * release (whose digest the key names), in `.karst/state/library-extensions/` (in the
 * the browser runtime a storage-backed folder), so a later start reuses them too.
 */
const EXTENSION_CACHE_ENTRIES = 8;
export const LIBRARY_EXTENSION_CACHE = ".karst/state/library-extensions";
const extensions = new Map<string, Promise<LibraryExtension>>();

/** A stored build: its key, then its encoded bytes. A file of another key or codec is not a hit. */
async function storedExtension(
  files: FileStore,
  path: string,
  key: string,
  partition: LibraryPartition,
): Promise<LibraryExtension | undefined> {
  if ((await files.stat(path))?.kind !== "file") return undefined;
  const bytes = await files.readFile(path);
  const split = bytes.indexOf(0x0a);
  if (split < 0 || new TextDecoder().decode(bytes.subarray(0, split)) !== JSON.stringify(key))
    return undefined;
  return decodeLibraryExtension(bytes.subarray(split + 1), partition);
}

/** Store a build, newest first in `index.json`, and keep `EXTENSION_CACHE_ENTRIES` of them. */
async function storeExtension(
  files: FileStore,
  directory: string,
  name: string,
  key: string,
  extension: LibraryExtension,
): Promise<void> {
  await files.mkdir(directory);
  await files.writeFile(
    joinPath(directory, name),
    Buffer.concat([Buffer.from(`${JSON.stringify(key)}\n`), encodeLibraryExtension(extension)]),
  );
  const indexPath = joinPath(directory, "index.json");
  let index: string[] = [];
  if ((await files.stat(indexPath))?.kind === "file") {
    try {
      index = (JSON.parse(await readText(files, indexPath)) as unknown[]).filter(
        (entry): entry is string => typeof entry === "string",
      );
    } catch {
      index = [];
    }
  }
  const next = [name, ...index.filter((entry) => entry !== name)];
  await files.writeFile(
    indexPath,
    new TextEncoder().encode(JSON.stringify(next.slice(0, EXTENSION_CACHE_ENTRIES))),
  );
  for (const entry of await files.list(directory)) {
    if (
      entry.name !== "index.json" &&
      !next.slice(0, EXTENSION_CACHE_ENTRIES).includes(entry.name)
    ) {
      await files.remove(joinPath(directory, entry.name));
    }
  }
}

function cachedExtension(
  /** Where builds are stored; undefined keeps them in memory only. */
  files: FileStore | undefined,
  root: string,
  key: string,
  partition: LibraryPartition,
  compile: () => Promise<LibraryExtension>,
): Promise<LibraryExtension> {
  const known = extensions.get(key);
  if (known !== undefined) {
    extensions.delete(key);
    extensions.set(key, known);
    return known;
  }
  const directory = joinPath(root, LIBRARY_EXTENSION_CACHE);
  const name = `${sha256Hex(key)}.bin`;
  const built = (async () => {
    if (files === undefined) return compile();
    const stored = await storedExtension(files, joinPath(directory, name), key, partition);
    if (stored !== undefined) return stored;
    const extension = await compile();
    // The stored copy only saves a later start's build; failing to write it (a full quota) changes nothing else.
    await storeExtension(files, directory, name, key, extension).catch(() => undefined);
    return extension;
  })();
  built.catch(() => {
    if (extensions.get(key) === built) extensions.delete(key);
  });
  extensions.set(key, built);
  while (extensions.size > EXTENSION_CACHE_ENTRIES)
    extensions.delete(extensions.keys().next().value!);
  return built;
}

/**
 * A partition this process compiled, with every answer its file store gave the compile, `op\0path`
 * to the answer (`answered`). The compile reads the installed tree only through that store and is
 * deterministic, so a tree that gives each of these answers again compiles to the same partition.
 * `reads` is undefined, and the partition never reused, when the compile wrote or one question got
 * two answers (the tree moved while it compiled).
 */
export interface CompiledLibraryPartitionV1 {
  readonly partition: LibraryPartition;
  readonly root: string;
  readonly library: Readonly<{ url: string; hash: string }>;
  readonly reads: ReadonlyMap<string, string> | undefined;
}

type ReadOperation = "stat" | "realpath" | "readFile" | "list";

/** `files`' answer to `op` on `path`. */
function ask(files: FileStore, op: ReadOperation, path: string): Promise<unknown> {
  return op === "stat"
    ? files.stat(path)
    : op === "realpath"
      ? files.realpath(path)
      : op === "readFile"
        ? files.readFile(path)
        : files.list(path);
}

/** An answer as a string: a file's bytes by digest, a rejection by its code and message. */
function answered(op: ReadOperation, value: unknown): string {
  switch (op) {
    case "stat": {
      const stat = value as FileStat | undefined;
      return stat === undefined ? "-" : `${stat.kind}:${stat.size}`;
    }
    case "realpath":
      return `=${value as string}`;
    case "readFile":
      return hashCanonicalId("b3:", value as Uint8Array);
    case "list":
      return JSON.stringify(
        (value as readonly DirectoryEntry[]).map((entry) => `${entry.kind}:${entry.name}`).sort(),
      );
  }
}
const refused = (error: unknown): string => {
  const { code, message } = error as { code?: unknown; message?: unknown };
  return `!${String(code)}:${String(message)}`;
};

/** The fields of a `package.json` that list packages to install. */
const DEPENDENCY_LISTS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
];

/**
 * `files` as the partition compile reads the tree under `root`: the root's own `package.json`
 * without its dependency lists, so a project's dependency change is no input of the release's
 * partition. Its other fields (a `name`, `exports`, `imports` or `browser` a root resolution reads)
 * stay; a manifest that is not a JSON object stays as it is.
 */
async function partitionFiles(files: FileStore, root: string): Promise<FileStore> {
  const manifests = new Set([
    joinPath(root, "package.json"),
    joinPath(await files.realpath(root).catch(() => root), "package.json"),
  ]);
  const manifest = async (path: string): Promise<Uint8Array> => {
    const bytes = await files.readFile(path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return bytes;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return bytes;
    const kept = { ...(parsed as Record<string, unknown>) };
    for (const field of DEPENDENCY_LISTS) delete kept[field];
    return new TextEncoder().encode(JSON.stringify(kept));
  };
  return Object.freeze({
    async stat(path: string) {
      const stat = await files.stat(path);
      return manifests.has(path) && stat?.kind === "file"
        ? Object.freeze({ kind: "file" as const, size: (await manifest(path)).length })
        : stat;
    },
    realpath: (path: string) => files.realpath(path),
    readFile: (path: string) => (manifests.has(path) ? manifest(path) : files.readFile(path)),
    list: (path: string) => files.list(path),
    writeFile: (path: string, bytes: Uint8Array) => files.writeFile(path, bytes),
    mkdir: (path: string) => files.mkdir(path),
    remove: (path: string) => files.remove(path),
  });
}

/** The partition of the release packages installed under `root`, compiled as a source checkout compiles it. */
function compileInstalledLibraryPartition(
  files: FileStore,
  root: string,
  library: Readonly<{ url: string; hash: string }>,
): Promise<LibraryPartition> {
  return compileLibraryPartition({
    source: Object.freeze({ files, root }),
    library,
    compiler: "source-checkout",
  });
}

/** Compile the partition through a store that records each answer it gives the compile. */
async function compileRecordedLibraryPartition(
  installed: FileStore,
  root: string,
  library: Readonly<{ url: string; hash: string }>,
): Promise<CompiledLibraryPartitionV1> {
  const files = await partitionFiles(installed, root);
  const reads = new Map<string, string>();
  let stable = true;
  const record = (op: ReadOperation, path: string, answer: string) => {
    const key = `${op}\0${path}`;
    if ((reads.get(key) ?? answer) !== answer) stable = false;
    reads.set(key, answer);
  };
  const recorded = <T>(op: ReadOperation, path: string): Promise<T> =>
    (ask(files, op, path) as Promise<T>).then(
      (value) => {
        record(op, path, answered(op, value));
        return value;
      },
      (error: unknown) => {
        record(op, path, refused(error));
        throw error;
      },
    );
  const unstable =
    <A extends unknown[]>(run: (...args: A) => Promise<void>) =>
    (...args: A) => {
      stable = false;
      return run(...args);
    };
  const recording: FileStore = Object.freeze({
    stat: (path: string) => recorded<FileStat | undefined>("stat", path),
    realpath: (path: string) => recorded<string>("realpath", path),
    readFile: (path: string) => recorded<Uint8Array>("readFile", path),
    list: (path: string) => recorded<readonly DirectoryEntry[]>("list", path),
    writeFile: unstable((path: string, bytes: Uint8Array) => files.writeFile(path, bytes)),
    mkdir: unstable((path: string) => files.mkdir(path)),
    remove: unstable((path: string) => files.remove(path)),
  });
  const partition = await compileInstalledLibraryPartition(recording, root, library);
  return Object.freeze({
    partition,
    root,
    library: Object.freeze({ url: library.url, hash: library.hash }),
    reads: stable ? reads : undefined,
  });
}

/** Whether `files` gives every recorded answer again, so a compile now would give the same partition. */
export async function answersUnchanged(
  installed: FileStore,
  root: string,
  reads: ReadonlyMap<string, string>,
): Promise<boolean> {
  const files = await partitionFiles(installed, root);
  const checks = [...reads].map(([key, answer]) => {
    const split = key.indexOf("\0");
    const op = key.slice(0, split) as ReadOperation;
    return ask(files, op, key.slice(split + 1)).then(
      (value) => answered(op, value) === answer,
      (error: unknown) => refused(error) === answer,
    );
  });
  return (await Promise.all(checks)).every(Boolean);
}

/**
 * The installed release packages' partition under `root`: `predecessor` (else `store`'s
 * candidate) when its root, base library and every answer its compile read are unchanged, else a
 * new compile, which `store` keeps when it is stable.
 */
export async function compiledLibraryPartitionV1(
  files: FileStore,
  root: string,
  library: Readonly<{ url: string; hash: string }>,
  predecessor?: CompiledLibraryPartitionV1,
  store?: LibraryPartitionStoreV1,
): Promise<CompiledLibraryPartitionV1> {
  const before = predecessor ?? (await store?.candidate(root, library));
  if (
    before?.reads !== undefined &&
    before.root === root &&
    before.library.url === library.url &&
    before.library.hash === library.hash &&
    (await answersUnchanged(files, root, before.reads))
  )
    return before;
  const compiled = await compileRecordedLibraryPartition(files, root, library);
  if (store !== undefined && compiled.reads !== undefined) await store.keep(compiled);
  return compiled;
}

/**
 * A store of partitions compiled earlier, which a test runtime names by module URL (the runtime
 * authority's `libraryPartitionStore`). `candidate` picks one that may be the tree's partition;
 * the caller reuses it only while every answer its compile read holds under `root`. `keep` is
 * given each stable partition compiled where none was reused.
 */
export interface LibraryPartitionStoreV1 {
  candidate(
    root: string,
    library: Readonly<{ url: string; hash: string }>,
  ): Promise<CompiledLibraryPartitionV1 | undefined>;
  keep(compiled: CompiledLibraryPartitionV1): Promise<void>;
}

/** The store the runtime authority's test seam names, or `undefined` without one. */
export async function libraryPartitionStoreV1(
  runtimeAuthority: InstalledKarstRuntimeAuthority,
): Promise<LibraryPartitionStoreV1 | undefined> {
  if (runtimeAuthority.libraryPartitionStore === undefined) return undefined;
  return (
    (await import(runtimeAuthority.libraryPartitionStore)) as {
      readonly libraryPartitionStore: LibraryPartitionStoreV1;
    }
  ).libraryPartitionStore;
}

/**
 * Compile a prepared source runtime's partition once and write it to `path`, outside the package
 * (a packed source runtime installs as a release, which compiles against its own install), so
 * each service started on that runtime decodes it instead of compiling. The runtime's files never
 * change after preparation, so the bytes stay the partition of its authority's packages.
 */
export async function writeSourceRuntimeLibraryPartition(
  authorityRoot: string,
  packageRoot: string,
  path: string,
): Promise<void> {
  const library = JSON.parse(
    await readFile(join(packageRoot, "frozen/client-library.json"), "utf8"),
  ) as Readonly<{ url: string; hash: string }>;
  // Nothing reuses a prepared partition's reads, so none are recorded.
  const partition = await compileInstalledLibraryPartition(
    await partitionFiles(diskFileStore(), authorityRoot),
    authorityRoot,
    Object.freeze({ url: library.url, hash: library.hash }),
  );
  await writeFile(path, encodeLibraryPartition(partition));
}

/**
 * From a source checkout the dependency root is the source runtime's authority, which declares
 * every package `karst` depends on, as a created project does not. Those the partition does not
 * hold are the runtime's server packages (PGlite, pg, tsrs, esbuild, …), not project packages:
 * compiling them for the browser took about 11 s on each start whose link needed the extension.
 */
async function sourceRuntimeServerPackages(
  files: FileStore,
  root: string,
  partition: LibraryPartition,
): Promise<ReadonlySet<string>> {
  const path = joinPath(root, "node_modules/karst/package.json");
  if ((await files.stat(path))?.kind !== "file") return new Set();
  const { dependencies = {} } = JSON.parse(await readText(files, path)) as {
    dependencies?: Readonly<Record<string, string>>;
  };
  const held = new Set(partition.packages.map((id) => id.slice(0, id.lastIndexOf("@"))));
  return new Set(Object.keys(dependencies).filter((name) => !held.has(name)));
}

/**
 * The project's library partition and extension. A release ships the partition, compiled
 * from its own packages; the lockfile's release check holds the project to the same
 * versions. A runtime that ships none compiles it from the installed release packages, or takes
 * a partition compiled earlier (`predecessor`, else `store`'s candidate) when the root, base library
 * and every answer its compile read are unchanged; a stable compile goes to `store`. The project's
 * direct dependencies besides release packages (and, from a
 * source checkout, besides the runtime's server packages) link as the extension.
 */
export async function projectLibraryPartitionV1(
  dependencies: Pick<
    ProjectDependencies,
    "root" | "manifest" | "lockfile" | "identity" | "release" | "vendor"
  >,
  files: FileStore,
  library: Readonly<{ url: string; hash: string; exports: readonly string[] }>,
  shippedBytes: Uint8Array | undefined,
  bundlerProvider?: () => Promise<BundlerProvider | undefined>,
  predecessor?: CompiledLibraryPartitionV1,
  /** Without a predecessor, a candidate from here, and where a stable compile goes. */
  store?: LibraryPartitionStoreV1,
): Promise<ProjectLibraryV1> {
  const source = Object.freeze({ files, root: dependencies.root });
  const compiled =
    shippedBytes !== undefined
      ? undefined
      : await compiledLibraryPartitionV1(files, dependencies.root, library, predecessor, store);
  const partition = compiled?.partition ?? decodeLibraryPartition(shippedBytes!);
  if (partition.library.hash !== library.hash || partition.library.url !== library.url) {
    throw new ClientCompileError(
      "<ecosystem>",
      "closure",
      "the shipped library partition links a different base library",
    );
  }
  const runtimeServer =
    dependencies.release === null
      ? await sourceRuntimeServerPackages(files, dependencies.root, partition)
      : new Set<string>();
  const installed = await libraryExtensionCandidates(
    source,
    Object.keys(dependencies.manifest.dependencies).filter(
      (name) => !RELEASE_NAMES.has(name) && !runtimeServer.has(name),
    ),
  );
  // Vendored URL imports link as extension roots too; declaration rows are types only.
  const vendored = [...dependencies.vendor.modules]
    .filter(([, row]) => !row.path.endsWith(".d.ts"))
    .map(([url]) => url);
  const candidates = Object.freeze({
    ...installed,
    specifiers: Object.freeze([...installed.specifiers, ...vendored].sort()),
  });
  const added = new Set([
    ...candidates.specifiers,
    ...candidates.exclusions.map((row) => row.specifier),
  ]);
  const keyPrefix = [dependencies.identity, partition.identity, library.hash, [...added].sort()];
  return Object.freeze({
    partition,
    ...(compiled === undefined ? {} : { compiled }),
    added,
    extension: async (imported: readonly string[]) => {
      if (added.size === 0) return undefined;
      const selected = libraryExtensionCandidatesFor(candidates, imported);
      return cachedExtension(
        // A source checkout's key names no compiler build, so an edited extension compiler would
        // be served its old builds: those stay in memory.
        dependencies.release === null ? undefined : files,
        dependencies.root,
        JSON.stringify([...keyPrefix, selected.wildcard]),
        partition,
        async () => {
          const provider = await bundlerProvider?.();
          return compileLibraryExtension({
            partition,
            source: Object.freeze({ ...source, vendor: dependencies.vendor }),
            lockfile: dependencies.lockfile(),
            candidates: selected,
            // The key's library hash fixes these names.
            libraryExports: library.exports,
            ...(provider === undefined ? {} : { bundlerProvider: provider }),
          });
        },
      );
    },
  });
}
