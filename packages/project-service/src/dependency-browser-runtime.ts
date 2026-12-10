/**
 * The browser runtime launch's dependency step: before the service
 * reads its dependency state, recover the accepted dependency files from history, then make
 * `/workspace/node_modules` match their lockfile with a frozen incremental install.
 *
 * `/workspace` starts as the image's starter at every launch; `node_modules` is the storage-backed
 * folder the page serves through `browser-runtime/web/node-modules.js`. That folder's install
 * record (`node_modules/.karst-install.json`) names the lock locations the image holds and the
 * lockfile the folder was installed from:
 * - no record: a fresh folder; the image holds its whole tree, installed from the image's lock;
 * - a record of this image with a lockfile: the installed state;
 * - a record of this image with lockfile null: an install from lockfile `from` to `to` stopped
 *   part-way, so `node_modules` lies between them. An install of either one compares
 *   against the other; any other lockfile installs everything the image does not hold;
 * - a record of another image, or one that does not parse: unknown, so everything the image does
 *   not hold is installed again.
 * An install writes the record with lockfile null before its first change and with the installed
 * lockfile after its last. A launch whose lockfile and held locations are unchanged writes nothing.
 *
 * The same installer serves the dependency transaction (`browserRuntimeDependencyInstaller`): its
 * resolution step writes the candidate files, and this install makes `node_modules` match them.
 *
 * Each package is written whole, as one pack at `BROWSER_RUNTIME_PACKS/<encoded location>`, which the
 * page's `node_modules` mount stores and serves as the package's files (browser-runtime
 * `web/node-modules.js`, `web/folder-packs.js`).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ProjectDependencyFileV1 } from "@karst/atlas";
import { canonicalBytewiseCompare } from "@karst/crypto";
import { RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import {
  dirnameOf,
  joinPath,
  normalizePath,
  type FileStore,
  type PackageFile,
  memoryFileStore,
} from "@karst/dependencies/files";
import { diskFileStore } from "@karst/dependencies/files-node";
import { DEPENDENCY_GROUPS } from "@karst/dependencies/lockfile";
import {
  clearPackage,
  installFrozen,
  resolveLockfile,
  type DependencyChange,
  type FrozenInstallResult,
  type PackageExtension,
  type ReleasePolicy,
} from "@karst/dependencies/installer";
import {
  readValidatedBrowserRuntimeProfile,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";

import {
  identifyDependencyFiles,
  type IdentifiedDependencyFilesV1,
  readProjectDependencyFiles,
  sameProjectDependencyFiles,
  writeProjectDependencyFiles,
} from "./dependency-files.js";
import { rebaseReleaseEntriesParsed, type DependencyInstaller } from "./dependency-transaction.js";
import { browserRuntimePnpmProject } from "./diagnostics.js";
import {
  runningReleaseDependencies,
  type RunningReleaseDependencies,
} from "./project-dependencies.js";
import { RELEASE_DIRECT_PACKAGES } from "./release-direct-packages.js";
import { readRunningReleaseV1 } from "./running-release.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import type { ProjectExportLockfileV1 } from "./source-export.js";

export const BROWSER_RUNTIME_INSTALL_RECORD = "node_modules/.karst-install.json";
const RECORD_SCHEMA = "karst.node-modules-install.v1";
/** The packs, one per installed lock location (browser-runtime `web/node-modules.js` `PACKS`). */
const BROWSER_RUNTIME_PACKS = "node_modules/.karst-packs";
export const browserRuntimePackPath = (location: string) =>
  `${BROWSER_RUNTIME_PACKS}/${encodeURIComponent(location)}`;

/**
 * A pack (browser-runtime `web/folder-packs.js`): a u32 big-endian header length, the JSON header
 * `{ "files": [[path, size], ...], "mtime": ms }`, then the files' bytes in header order.
 */
function encodeBrowserRuntimePack(files: readonly PackageFile[], mtime = Date.now()): Uint8Array {
  const header = encoder.encode(
    JSON.stringify({ files: files.map((file) => [file.path, file.bytes.length]), mtime }),
  );
  const pack = new Uint8Array(
    4 + header.length + files.reduce((sum, file) => sum + file.bytes.length, 0),
  );
  new DataView(pack.buffer).setUint32(0, header.length);
  pack.set(header, 4);
  let offset = 4 + header.length;
  for (const file of files) {
    pack.set(file.bytes, offset);
    offset += file.bytes.length;
  }
  return pack;
}

/** Removes the package at `directory` under `root`: its pack and the folder's own files there. */
async function clearBrowserRuntimePackage(
  files: FileStore,
  root: string,
  directory: string,
): Promise<void> {
  await files.remove(
    joinPath(root, browserRuntimePackPath(directory.slice(normalizePath(root).length + 1))),
  );
  await clearPackage(files, directory);
}

/**
 * `files` writing each package as one pack, and removing a path's packs before its own files: the
 * page's mount refuses a change to one file of a packed package, and the guest's recursive `rm`
 * (node's rimraf) removes file by file. Files an archive carries under its own `node_modules` (npm
 * bundled dependencies, which the lock records as their own locations) are written one by one.
 */
function packedFileStore(root: string, files: FileStore): FileStore {
  const packs = joinPath(root, BROWSER_RUNTIME_PACKS);
  return {
    ...files,
    async remove(path) {
      const at = normalizePath(path).slice(normalizePath(root).length + 1);
      if ((await files.stat(packs))?.kind === "directory") {
        for (const entry of await files.list(packs)) {
          let location: string;
          try {
            location = decodeURIComponent(entry.name);
          } catch {
            continue;
          }
          if (location === at || location.startsWith(`${at}/`))
            await files.remove(joinPath(packs, entry.name));
        }
      }
      await files.remove(path);
    },
    async writePackage(directory, contents) {
      await clearBrowserRuntimePackage(files, root, directory);
      const bundled = (file: PackageFile) => file.path.startsWith("node_modules/");
      // An archive that repeats a path installs its last copy, as writing file by file does.
      const own = [
        ...new Map(
          contents.filter((file) => !bundled(file)).map((file) => [file.path, file]),
        ).values(),
      ];
      await files.mkdir(joinPath(root, BROWSER_RUNTIME_PACKS));
      await files.writeFile(
        joinPath(root, browserRuntimePackPath(directory.slice(normalizePath(root).length + 1))),
        encodeBrowserRuntimePack(own),
      );
      for (const file of contents.filter(bundled)) {
        const path = joinPath(directory, file.path);
        await files.mkdir(dirnameOf(path));
        await files.writeFile(path, file.bytes);
      }
    },
  };
}

interface InstallRecord {
  readonly schema: typeof RECORD_SCHEMA;
  readonly image: string;
  /** Lock locations the page serves from the image. */
  readonly held: readonly string[];
  /** The `package-lock.json` text `node_modules` was installed from; null while an install runs. */
  readonly lockfile: string | null;
  /** While an install runs: the lockfile it started from (null: unknown) and the one it installs. */
  readonly from?: string | null;
  readonly to?: string;
  /**
   * Each completed install's own: the record's bytes never repeat, so they identify the files one
   * install wrote (the resolvers' load set is keyed by them, browser-runtime `web/node-modules.js`).
   */
  readonly install?: string;
}

interface LockRow {
  readonly version?: string;
  readonly resolved?: string;
  readonly integrity?: string;
  readonly link?: boolean;
}

const encoder = new TextEncoder();

/** The rows of a lock's text, or of `parsed`, that text's parse when the caller holds it. */
function lockRows(text: string, parsed?: unknown): ReadonlyMap<string, LockRow> {
  const lock = (parsed ?? JSON.parse(text)) as { packages?: Record<string, LockRow> };
  return new Map(
    Object.entries(lock.packages ?? {}).filter(
      ([location, row]) => location.startsWith("node_modules/") && row.link !== true,
    ),
  );
}

const sameEntry = (left: LockRow | undefined, right: LockRow | undefined) =>
  left !== undefined &&
  right !== undefined &&
  left.version === right.version &&
  left.resolved === right.resolved &&
  left.integrity === right.integrity;

/**
 * The folder's install record; `unknown` for one that does not parse, which (like another image's,
 * and as the page's mount reads it) holds nothing and names no installed lockfile.
 */
async function readRecord(path: string): Promise<InstallRecord | "unknown" | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const record = JSON.parse(text) as InstallRecord;
    if (
      record?.schema === RECORD_SCHEMA &&
      typeof record.image === "string" &&
      Array.isArray(record.held) &&
      (record.lockfile === null || typeof record.lockfile === "string")
    )
      return record;
  } catch {
    /* torn write */
  }
  return "unknown";
}

async function writeRecord(path: string, record: InstallRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(record)}\n`);
}

/** `files`, running `before` once ahead of its first change. */
function beforeFirstChange(files: FileStore, before: () => Promise<void>): FileStore {
  let started: Promise<void> | undefined;
  const first = () => (started ??= before());
  return {
    stat: (path) => files.stat(path),
    realpath: (path) => files.realpath(path),
    readFile: (path) => files.readFile(path),
    list: (path) => files.list(path),
    writeFile: async (path, bytes) => {
      await first();
      return files.writeFile(path, bytes);
    },
    mkdir: async (path) => {
      await first();
      return files.mkdir(path);
    },
    remove: async (path) => {
      await first();
      return files.remove(path);
    },
    ...(files.writePackage === undefined
      ? {}
      : {
          writePackage: async (directory, contents) => {
            await first();
            return files.writePackage!(directory, contents);
          },
        }),
  };
}

/**
 * With no installed lockfile to compare against, entries of any `node_modules` directory the lock
 * does not record are removed: a stray nested copy would shadow the locked one by Node lookup.
 * Held entries are in the lock, so only the folder's own files go.
 */
async function removeStrays(
  files: FileStore,
  root: string,
  locations: ReadonlySet<string>,
): Promise<void> {
  for (const base of [
    "node_modules",
    ...[...locations].map((location) => `${location}/node_modules`),
  ]) {
    const directory = joinPath(root, base);
    if ((await files.stat(directory))?.kind !== "directory") continue;
    for (const entry of await files.list(directory)) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name.startsWith("@") && entry.kind === "directory") {
        for (const scoped of await files.list(`${directory}/${entry.name}`)) {
          if (!locations.has(`${base}/${entry.name}/${scoped.name}`))
            await files.remove(`${directory}/${entry.name}/${scoped.name}`);
        }
      } else if (!locations.has(`${base}/${entry.name}`)) {
        await files.remove(`${directory}/${entry.name}`);
      }
    }
  }
}

/**
 * The starter's Solid compilers. The Cloudflare tab build compiles with the image's
 * (`cloudflare/build/guest.ts` `COMPILERS`) and refuses an export that locks another version, so
 * they follow the image as release packages do.
 */
const IMAGE_COMPILERS = ["@solidjs/babel-plugin", "@solidjs/compiler"] as const;

const RELEASE_NAMES = (profile: BrowserRuntimeProfile): ReadonlySet<string> =>
  new Set([
    "karst",
    ...Object.keys(RELEASE_DIRECT_PACKAGES),
    ...IMAGE_COMPILERS,
    ...Object.keys(profile.loweredPackages),
  ]);

/** The image's starter directory, which holds the dependency files the image installed. */
const starterOf = (profile: BrowserRuntimeProfile) =>
  join(dirname(profile.bootConfigPath), "starter");

/**
 * At launch (`rebaseReleaseEntries`), the project's release-package entries take the running
 * image's starter's, the image's lowered packages included. An accepted lock of an older image
 * names the older release archive's integrity. `found` is the root's files; returns them after,
 * with their parsed manifest and lock root and the image's starter lock bytes, each read once.
 */
async function rebaseBrowserRuntimeReleaseEntries(
  root: string,
  profile: BrowserRuntimeProfile,
  found: readonly ProjectDependencyFileV1[],
): Promise<
  ReturnType<typeof rebaseReleaseEntriesParsed> & Readonly<{ imageLock: Uint8Array | undefined }>
> {
  const starter = await readProjectDependencyFiles(starterOf(profile));
  const rebased = rebaseReleaseEntriesParsed(found, starter, RELEASE_NAMES(profile));
  if (rebased.files !== found) await writeProjectDependencyFiles(root, rebased.files, found);
  return Object.freeze({
    ...rebased,
    imageLock: starter.find((file) => file.path === "package-lock.json")?.bytes,
  });
}

/**
 * The latest accepted revision's dependency files, written over the project root's where they
 * differ, and the root's others removed; null (no history, or none recorded) writes nothing.
 * `found` is the root's files; returns them after.
 */
async function recoverBrowserRuntimeDependencyFiles(
  root: string,
  accepted: readonly ProjectDependencyFileV1[] | null,
  found: readonly ProjectDependencyFileV1[],
): Promise<readonly ProjectDependencyFileV1[]> {
  if (accepted === null || sameProjectDependencyFiles(found, accepted)) return found;
  await writeProjectDependencyFiles(root, accepted, found);
  return accepted;
}

/**
 * Makes `<root>/node_modules` match `<root>/package-lock.json`: entries the
 * image's starter lock records at the same location, version, archive and integrity are held (the
 * page serves them from the image), the others are installed into the storage-backed folder.
 * Returns null when nothing changed and nothing was written.
 */
export async function installBrowserRuntimeDependencies(
  input: Readonly<{
    root: string;
    profile: BrowserRuntimeProfile;
    fetch?: typeof fetch;
    /** Test seam: where the install writes; default the disk. */
    files?: FileStore;
    /** The root's `package-lock.json` text when the caller holds it; otherwise read from disk. */
    lockText?: string;
    /** The image's starter lock text when the caller holds it; otherwise read from disk. */
    imageLockText?: string;
    /** The caller's parses of `lockText` and `imageLockText`, so neither is parsed again. */
    parsedLock?: unknown;
    parsedImageLock?: unknown;
  }>,
): Promise<FrozenInstallResult | null> {
  // The caller completed the lockfile (`browserRuntimeDependencyInstaller`), or refused a pnpm project.
  const lockText =
    input.lockText ?? (await readFile(join(input.root, "package-lock.json"), "utf8"));
  const recordPath = join(input.root, BROWSER_RUNTIME_INSTALL_RECORD);
  const record = await readRecord(recordPath);
  const current =
    typeof record === "object" && record.image === input.profile.imageVersion ? record : undefined;
  // The folder holds this lockfile under this image, so the held set is the one recorded with it.
  if (current?.lockfile === lockText) return null;
  const imageLockText =
    input.imageLockText ??
    (await readFile(join(starterOf(input.profile), "package-lock.json"), "utf8"));
  const image = lockRows(
    imageLockText,
    input.imageLockText === undefined ? undefined : input.parsedImageLock,
  );
  const project = lockRows(lockText, input.lockText === undefined ? undefined : input.parsedLock);
  const held = [...project]
    .filter(([location, row]) => sameEntry(row, image.get(location)))
    .map(([location]) => location)
    .sort();
  // What the page serves from the image now, and the lockfile the folder was installed from.
  const heldBefore = record === undefined ? [...image.keys()] : (current?.held ?? []);
  const previous =
    record === undefined
      ? imageLockText
      : current === undefined
        ? null
        : current.lockfile !== null
          ? current.lockfile
          : // A stopped install: `node_modules` lies between `from` and `to`, so installing one of them
            // compares against the other (an entry they agree on is intact).
            lockText === current.to
            ? (current.from ?? null)
            : lockText === current.from
              ? (current.to ?? null)
              : null;
  const unchanged =
    previous === lockText &&
    heldBefore.length === held.length &&
    heldBefore.every((location) => held.includes(location));
  if (unchanged) return null;

  // Before the first change, and not before (a fetch that fails changes nothing): the record
  // that the install runs, and that the page serves from the image only what stays held, so
  // every write lands in the folder.
  const kept = heldBefore.filter((location) => held.includes(location));
  const base = input.files ?? diskFileStore();
  const files = beforeFirstChange(packedFileStore(input.root, base), () =>
    writeRecord(recordPath, {
      schema: RECORD_SCHEMA,
      image: input.profile.imageVersion,
      held: kept,
      lockfile: null,
      from: previous,
      to: lockText,
    }),
  );
  // Newly held locations: the folder's own copy there goes; its nested entries stay theirs.
  // Looked at first, so a launch with nothing to clear writes no record before its fetches.
  for (const location of held.filter((entry) => !heldBefore.includes(entry))) {
    const directory = joinPath(input.root, location);
    if (
      (await files.stat(joinPath(input.root, browserRuntimePackPath(location)))) === undefined &&
      (await files.stat(directory)) === undefined
    )
      continue;
    await clearBrowserRuntimePackage(files, input.root, directory);
  }
  const heldSet = new Set(held);
  const result = await installFrozen({
    root: input.root,
    files,
    lockfile: encoder.encode(lockText),
    previous: previous === null ? null : encoder.encode(previous),
    patches: RELEASE_PATCHES,
    held: (_name, _version, location) => heldSet.has(location),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
  if (previous === null) await removeStrays(files, input.root, new Set(project.keys()));
  await writeRecord(recordPath, {
    schema: RECORD_SCHEMA,
    image: input.profile.imageVersion,
    held,
    lockfile: lockText,
    install: globalThis.crypto.randomUUID(),
  });
  return result;
}

/**
 * A starter bundle's packages (browser-runtime `starter-bundles.ts`). `root` is a hard-linked copy
 * of the image's starter whose `package.json` declares the starter's packages: resolves its lock
 * from the image starter's under the running release, writes both files, and installs as plain
 * files every lock entry the image's lock does not record identically, so only the starter's
 * packages are fetched. Every write replaces a file rather than writing through a link, so the
 * image's tree is never changed.
 */
export async function installStarterPackages(
  input: Readonly<{
    root: string;
    profile: BrowserRuntimeProfile;
    release: RunningReleaseDependencies;
    fetch?: typeof fetch;
  }>,
): Promise<void> {
  const imageLockText = await readFile(join(starterOf(input.profile), "package-lock.json"), "utf8");
  const disk = diskFileStore();
  // Named member by member, with no `writePackage`: every package file reaches `writeFile`, which
  // unlinks before writing, whatever the disk store gains later.
  const files: FileStore = {
    stat: (path) => disk.stat(path),
    realpath: (path) => disk.realpath(path),
    readFile: (path) => disk.readFile(path),
    list: (path) => disk.list(path),
    mkdir: (path) => disk.mkdir(path),
    remove: (path) => disk.remove(path),
    writeFile: async (path, bytes) => {
      await disk.remove(path);
      return disk.writeFile(path, bytes);
    },
  };
  const access = input.fetch === undefined ? {} : { fetch: input.fetch };
  const resolved = await resolveLockfile({
    manifest: await readFile(join(input.root, "package.json")),
    lockfile: encoder.encode(imageLockText),
    release: releasePolicy(input.release),
    root: input.root,
    files,
    ...access,
  });
  await files.writeFile(join(input.root, "package.json"), resolved.manifest);
  await files.writeFile(join(input.root, "package-lock.json"), resolved.lockfile);
  const image = lockRows(imageLockText);
  const held = new Set(
    [...lockRows(new TextDecoder().decode(resolved.lockfile))]
      .filter(([location, row]) => sameEntry(row, image.get(location)))
      .map(([location]) => location),
  );
  await installFrozen({
    root: input.root,
    files,
    lockfile: resolved.lockfile,
    previous: encoder.encode(imageLockText),
    patches: RELEASE_PATCHES,
    held: (_name, _version, location) => held.has(location),
    ...access,
  });
}

/** The root an export's tree is resolved under; its `file:` archives are read below it. */
const EXPORT_ROOT = "/export";

/**
 * A native export's `package-lock.json` in the browser runtime, where no package manager runs: the
 * Karst resolver over the export's `package.json` and the accepted lock, as the browser runtime's
 * dependency changes resolve, with the tree's `file:` archives in memory. Locked entries that still
 * satisfy their ranges stay; the export's added packages are fetched from the registry.
 */
export function browserRuntimeExportLockfile(
  input: Readonly<{ release: RunningReleaseDependencies | null; fetch?: typeof fetch }>,
): ProjectExportLockfileV1 {
  return async ({ manifest, lockfile, archives }) => {
    if (input.release === null)
      throw new TypeError("the browser runtime resolves under its running release");
    const resolved = await resolveLockfile({
      manifest,
      lockfile,
      release: releasePolicy(input.release),
      root: EXPORT_ROOT,
      files: memoryFileStore(
        Object.fromEntries([...archives].map(([path, bytes]) => [`${EXPORT_ROOT}/${path}`, bytes])),
      ),
      ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    });
    return resolved.lockfile;
  };
}

/** Release-owned package extensions (pnpm `packageExtensions`; the npm starter's patch applier): PGlite's ws. */
const RELEASE_EXTENSIONS: readonly PackageExtension[] = Object.freeze([
  Object.freeze({
    name: "@electric-sql/pglite",
    version: "0.5.13",
    optionalDependencies: Object.freeze({ ws: "8.22.0" }),
  }),
]);

/** The resolution policy of the running release: its checked packages, pins, patches and extensions. */
function releasePolicy(release: RunningReleaseDependencies): ReleasePolicy {
  return Object.freeze({
    ...release.checked,
    patches: RELEASE_PATCHES,
    extensions: RELEASE_EXTENSIONS,
  });
}

/** Whether the lock's root entry declares what `package.json` declares (npm's check before a frozen install). */
function lockSatisfies(manifest: Uint8Array, lock: Uint8Array): boolean {
  const decoder = new TextDecoder();
  try {
    const declared = JSON.parse(decoder.decode(manifest)) as Record<string, unknown>;
    const root = (
      JSON.parse(decoder.decode(lock)) as { packages?: Record<string, Record<string, unknown>> }
    ).packages?.[""];
    return lockRootSatisfies(declared, root);
  } catch {
    return false;
  }
}

/** {@link lockSatisfies} of a parsed manifest and lock root entry. */
function lockRootSatisfies(
  declared: Record<string, unknown> | undefined,
  root: Record<string, unknown> | undefined,
): boolean {
  if (declared === undefined || root === undefined) return false;
  return DEPENDENCY_GROUPS.every(
    (group) => JSON.stringify(sorted(declared[group])) === JSON.stringify(sorted(root[group])),
  );
}

const sorted = (value: unknown) =>
  value === null || typeof value !== "object" || Array.isArray(value)
    ? {}
    : Object.fromEntries(
        Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
          left < right ? -1 : 1,
        ),
      );

/** The installer's change of a transaction operation; `declared` is what the files declare (an update without a name). */
function changeOf(
  operation: Parameters<DependencyInstaller["apply"]>[1],
  declared: ReadonlySet<string>,
  files: readonly ProjectDependencyFileV1[],
  release: ReadonlySet<string>,
): DependencyChange {
  if (operation.kind === "remove") return { kind: "remove", name: operation.name };
  if (operation.kind === "add") {
    return {
      kind: "add",
      name: operation.name!,
      ...(operation.range === undefined ? {} : { range: operation.range }),
      ...(operation.dev === true ? { dev: true } : {}),
    };
  }
  if (operation.range !== undefined) {
    // An update to a range keeps the dependency's group.
    const manifest = JSON.parse(
      new TextDecoder().decode(files.find((file) => file.path === "package.json")!.bytes),
    ) as { devDependencies?: Record<string, string> };
    return {
      kind: "add",
      name: operation.name!,
      range: operation.range,
      ...(manifest.devDependencies?.[operation.name!] === undefined ? {} : { dev: true }),
    };
  }
  return {
    kind: "update",
    names:
      operation.name === undefined
        ? [...declared].filter((name) => !release.has(name)).sort()
        : [operation.name],
  };
}

/**
 * The Karst installer as the dependency transaction's installer in the browser runtime: the
 * resolution step writes `package.json` and `package-lock.json`, and `installBrowserRuntimeDependencies`
 * installs them. A pnpm project refuses every step (KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED); a project without a lockfile has
 * one resolved.
 */
export function browserRuntimeDependencyInstaller(
  input: BrowserRuntimeInstallerInput,
): DependencyInstaller {
  return browserRuntimeInstaller(input).installer;
}

type BrowserRuntimeInstallerInput = Readonly<{
  root: string;
  profile: BrowserRuntimeProfile;
  release: RunningReleaseDependencies | null;
  fetch?: typeof fetch;
  /** Test seam: where installs write; default the disk. */
  files?: FileStore;
}>;

/** The launch's parse of the files it installs, and the image's starter lock it read. */
type LaunchParse = Readonly<{
  manifest: Record<string, unknown> | undefined;
  lock: Record<string, unknown> | undefined;
  lockRoot: Record<string, unknown> | undefined;
  /** The image's starter lock, its bytes and their parse. */
  imageLock: Uint8Array | undefined;
  currentLock: Record<string, unknown> | undefined;
}>;

function browserRuntimeInstaller(input: BrowserRuntimeInstallerInput): {
  readonly installer: DependencyInstaller;
  /**
   * `installAsFound`, answering the root's dependency files after it. `parsed` is the launch's
   * parse of `found`'s manifest and lock root, and the image's starter lock.
   */
  readonly installFound: (
    found: readonly ProjectDependencyFileV1[],
    parsed?: LaunchParse,
  ) => Promise<readonly ProjectDependencyFileV1[]>;
} {
  const release = input.release;
  const names = RELEASE_NAMES(input.profile);
  const files = input.files ?? diskFileStore();
  const access = input.fetch === undefined ? {} : { fetch: input.fetch };
  const check = (found: readonly ProjectDependencyFileV1[]) => {
    if (found.some((file) => file.path === "pnpm-lock.yaml"))
      throw browserRuntimePnpmProject("change");
  };
  const bytesOf = (found: readonly ProjectDependencyFileV1[], path: string) =>
    found.find((file) => file.path === path)?.bytes ?? null;
  /**
   * Resolve `change` (none: complete the lockfile) over the files on disk and write the candidate
   * files; answers the root's dependency files after.
   */
  const resolve = async (
    found: readonly ProjectDependencyFileV1[],
    change?: DependencyChange,
  ): Promise<readonly ProjectDependencyFileV1[]> => {
    check(found);
    const manifest = bytesOf(found, "package.json");
    if (manifest === null) throw new TypeError("the browser project has no package.json");
    if (release === null)
      throw new TypeError("the browser runtime resolves under its running release");
    const resolved = await resolveLockfile({
      manifest,
      lockfile: bytesOf(found, "package-lock.json"),
      release: releasePolicy(release),
      root: input.root,
      files,
      ...(change === undefined ? {} : { change }),
      ...access,
    });
    if (resolved.manifest !== manifest)
      await writeFile(join(input.root, "package.json"), resolved.manifest);
    await writeFile(join(input.root, "package-lock.json"), resolved.lockfile);
    const written = new Map([
      ["package.json", resolved.manifest],
      ["package-lock.json", resolved.lockfile],
    ]);
    return Object.freeze(
      [
        ...found.filter((file) => !written.has(file.path)),
        ...[...written].map(([path, bytes]) =>
          Object.freeze({ path, kind: "dependency" as const, bytes }),
        ),
      ].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
    );
  };
  const install = (
    texts: Readonly<{
      lockText?: string;
      imageLockText?: string;
      parsedLock?: unknown;
      parsedImageLock?: unknown;
    }> = {},
  ) =>
    installBrowserRuntimeDependencies({
      root: input.root,
      profile: input.profile,
      ...access,
      ...(input.files === undefined ? {} : { files: input.files }),
      ...texts,
    });
  const installFound = async (found: readonly ProjectDependencyFileV1[], parsed?: LaunchParse) => {
    check(found);
    const manifest = bytesOf(found, "package.json");
    const lock = bytesOf(found, "package-lock.json");
    const satisfied =
      lock !== null &&
      (manifest === null ||
        (parsed === undefined
          ? lockSatisfies(manifest, lock)
          : lockRootSatisfies(parsed.manifest, parsed.lockRoot)));
    const installed = satisfied ? found : await resolve(found);
    // The lock just written or found, and the image lock the launch read: neither is read again.
    const decoder = new TextDecoder();
    const lockText = bytesOf(installed, "package-lock.json");
    await install({
      ...(lockText === null ? {} : { lockText: decoder.decode(lockText) }),
      // A resolved lock is new bytes; the launch's parse is of the found ones.
      ...(installed === found && parsed?.lock !== undefined ? { parsedLock: parsed.lock } : {}),
      ...(parsed?.imageLock === undefined
        ? {}
        : {
            imageLockText: decoder.decode(parsed.imageLock),
            ...(parsed.currentLock === undefined ? {} : { parsedImageLock: parsed.currentLock }),
          }),
    });
    return installed;
  };
  return Object.freeze({
    installFound,
    installer: Object.freeze<DependencyInstaller>({
      check,
      installAsFound: async (found) => {
        await installFound(found);
      },
      resolveOnly: async (found, operation, declared) => {
        await resolve(
          found,
          operation === null ? undefined : changeOf(operation, declared, found, names),
        );
      },
      apply: async (found, operation, declared) => {
        await resolve(found, changeOf(operation, declared, found, names));
        await install();
      },
    }),
  });
}

/**
 * The launch order of a browser runtime project's dependencies: recover the accepted files, rebase their
 * release entries to the running image, install, then the caller reads the dependency state from
 * the answered files and activates. The root's files are read once. Nothing outside the
 * browser runtime (no browser runtime profile): undefined.
 */
export async function prepareBrowserRuntimeDependencies(
  project: ValidatedProjectRoot,
  /**
   * The head's dependency files with their content ids, from the full head load on the history
   * the service then opens on (`OpenedProjectServiceHistory.loadHeadDependencyFiles`); null
   * without a recorded head.
   */
  accepted: () => Promise<IdentifiedDependencyFilesV1 | null>,
  profile: BrowserRuntimeProfile | undefined = readValidatedBrowserRuntimeProfile(),
  fetchOverride?: typeof fetch,
  release: RunningReleaseDependencies | null = runningReleaseDependencies(readRunningReleaseV1()),
): Promise<IdentifiedDependencyFilesV1 | undefined> {
  if (profile === undefined) return undefined;
  const head = await accepted();
  const recovered = await recoverBrowserRuntimeDependencyFiles(
    project.root,
    head?.files ?? null,
    await readProjectDependencyFiles(project.root),
  );
  const rebased = await rebaseBrowserRuntimeReleaseEntries(project.root, profile, recovered);
  const found = rebased.files;
  if (found.some((file) => file.path === "pnpm-lock.yaml"))
    throw browserRuntimePnpmProject("launch");
  const installed = await browserRuntimeInstaller({
    root: project.root,
    profile,
    release,
    ...(fetchOverride === undefined ? {} : { fetch: fetchOverride }),
  }).installFound(found, rebased);
  // A file the launch left equal to the head's keeps the head's content id.
  return identifyDependencyFiles(installed, head);
}
