/**
 * The Karst installer's frozen install: `<root>/node_modules` made to match
 * `package-lock.json` v3, writing only what changed since the previous lockfile.
 */
import {
  DependencyRefusal,
  integrityMismatch,
  registryUnavailable,
  unsupportedArchiveEntry,
} from "./diagnostics.js";
import { dirnameOf, joinPath, type FileStore } from "./files.js";
import { NPM_REGISTRY, parseLockfile, type LockedInstance } from "./lockfile.js";
import {
  applyReleasePatch,
  checkIntegrity,
  gunzip,
  untar,
  type ArchiveFile,
  type ReleasePatch,
} from "./installer-archive.js";

/** The platform optional packages are matched against; absent in the browser runtime. */
export interface InstallHost {
  /** `process.platform` values: `linux`, `darwin`, `win32`. */
  readonly os: string;
  /** `process.arch` values: `x64`, `arm64`. */
  readonly cpu: string;
  /** `glibc` or `musl` on Linux. */
  readonly libc?: string;
}

export interface RegistryAccess {
  /** Registry base URL ending in `/`; defaults to `https://registry.npmjs.org/`. */
  readonly registry?: string;
  /** Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
}

export interface FrozenInstallInput extends RegistryAccess {
  /** The project root; packages go to `<root>/node_modules`. */
  readonly root: string;
  readonly files: FileStore;
  /** The `package-lock.json` bytes to install. */
  readonly lockfile: Uint8Array;
  /**
   * The lockfile `node_modules` was last installed from, or null to install everything. After a
   * failed install `node_modules` lies between `previous` and `lockfile`: some changed entries are
   * written or cleared, some dropped ones removed. Recovery runs the frozen install of the kept
   * lockfile with the failed (candidate) lockfile as `previous`, which rewrites every entry the two
   * differ in.
   */
  readonly previous: Uint8Array | null;
  /** Optional entries restricted by `os`/`cpu`/`libc` install only when they match. */
  readonly host?: InstallHost;
  /** Release-owned patches, applied to their exact `name@version` after unpacking. */
  readonly patches?: readonly ReleasePatch[];
  /**
   * Entries the caller already holds at the locked version (the browser runtime image's files), by
   * name, version and lock location: neither written nor removed.
   */
  readonly held?: (name: string, version: string, location: string) => boolean;
}

export interface FrozenInstallResult {
  /** Lock locations written, sorted. */
  readonly written: readonly string[];
  /** Lock locations removed, sorted. */
  readonly removed: readonly string[];
  /** Optional entries not installed because their platform does not match the host, sorted. */
  readonly skipped: readonly string[];
}

/** Archives fetched and unpacked at once; bounds memory and connections, not correctness. */
const CONCURRENCY = 16;

export const registryOf = (access: RegistryAccess): string => access.registry ?? NPM_REGISTRY;
export const fetchOf = (access: RegistryAccess): typeof fetch =>
  access.fetch ?? ((input, init) => fetch(input, init));

const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** npm-install-checks: `!value` excludes, positive entries must include the value. */
function allowed(list: readonly string[], value: string | undefined): boolean {
  if (list.length === 0) return true;
  if (value === undefined || list.includes(`!${value}`)) return false;
  const positive = list.filter((entry) => !entry.startsWith("!"));
  return positive.length === 0 || positive.includes(value);
}

function matchesHost(
  entry: {
    readonly os: readonly string[];
    readonly cpu: readonly string[];
    readonly libc: readonly string[];
  },
  host: InstallHost | undefined,
): boolean {
  if (entry.os.length === 0 && entry.cpu.length === 0 && entry.libc.length === 0) return true;
  return (
    host !== undefined &&
    allowed(entry.os, host.os) &&
    allowed(entry.cpu, host.cpu) &&
    allowed(entry.libc, host.libc)
  );
}

/**
 * Runs `task` over `items` in order with at most `limit` in flight. After a failure no item starts;
 * rejects with the first failing worker's error after all settle.
 */
export async function inPool<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (!failed && next < items.length) {
        try {
          await task(items[next++]!);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure !== undefined) throw failure.reason;
}

interface Planned {
  /** Entries that belong on disk, by location. */
  readonly present: Map<string, LockedInstance>;
  readonly skipped: string[];
}

function plan(bytes: Uint8Array, registry: string, host: InstallHost | undefined): Planned {
  const lock = parseLockfile({ "package-lock.json": bytes }, { registry })!;
  const present = new Map<string, LockedInstance>();
  const skipped: string[] = [];
  for (const instance of lock.instances.values()) {
    if (instance.bundled) continue;
    if (instance.optional && !matchesHost(instance, host)) skipped.push(instance.key);
    else present.set(instance.key, instance);
  }
  return { present, skipped };
}

const identityOf = (instance: LockedInstance) =>
  `${instance.version}\0${instance.resolved}\0${instance.integrity}`;

/** The registry's archive URL for an entry that records none. */
const defaultTarball = (registry: string, name: string, version: string) =>
  `${registry}${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;

async function download(
  url: string,
  instance: LockedInstance,
  input: FrozenInstallInput,
): Promise<Uint8Array> {
  if (url.startsWith("file:")) {
    try {
      return await input.files.readFile(joinPath(input.root, url.slice("file:".length)));
    } catch {
      throw new DependencyRefusal(registryUnavailable(instance.name, url, "missing-file", null));
    }
  }
  let response: Response;
  try {
    response = await fetchOf(input)(url);
  } catch {
    throw new DependencyRefusal(registryUnavailable(instance.name, url, "network", null));
  }
  if (!response.ok)
    throw new DependencyRefusal(registryUnavailable(instance.name, url, "status", response.status));
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new DependencyRefusal(registryUnavailable(instance.name, url, "network", null));
  }
}

/** Downloads, verifies and unpacks one entry, with its release patch applied. */
async function unpack(
  instance: LockedInstance,
  input: FrozenInstallInput,
  registry: string,
): Promise<ArchiveFile[]> {
  const url = instance.resolved ?? defaultTarball(registry, instance.name, instance.version);
  const archive = await download(url, instance, input);
  const { ok, actual } = await checkIntegrity(archive, instance.integrity);
  if (!ok || instance.integrity === null) {
    throw new DependencyRefusal(
      integrityMismatch(
        instance.name,
        instance.version,
        instance.key,
        url,
        instance.integrity,
        actual,
      ),
    );
  }
  const tar = await gunzip(archive);
  if (tar === null)
    throw new DependencyRefusal(
      unsupportedArchiveEntry(instance.name, instance.version, "", "format"),
    );
  const files = untar(tar, instance.name, instance.version);
  const patch = input.patches?.find(
    (candidate) => candidate.name === instance.name && candidate.version === instance.version,
  );
  return patch === undefined ? files : applyReleasePatch(files, patch);
}

/**
 * Replaces a package directory's own files; its nested `node_modules` holds other entries, written
 * after it. A store that writes packages whole does it its own way.
 */
async function writePackage(
  files: FileStore,
  directory: string,
  contents: readonly ArchiveFile[],
): Promise<void> {
  if (files.writePackage !== undefined) return files.writePackage(directory, contents);
  await clearPackage(files, directory);
  const paths = contents.map((file) => joinPath(directory, file.path));
  for (const parent of new Set([directory, ...paths.map(dirnameOf)])) await files.mkdir(parent);
  for (const [index, file] of contents.entries()) await files.writeFile(paths[index]!, file.bytes);
}

/**
 * Removes a package directory's own files and keeps its nested `node_modules`. A file or a link at
 * the directory's path is removed itself, never the link's target.
 */
export async function clearPackage(files: FileStore, directory: string): Promise<void> {
  const stat = await files.stat(directory);
  const parent = dirnameOf(directory);
  const linked =
    stat !== undefined &&
    (await files.realpath(directory)) !==
      joinPath(await files.realpath(parent), directory.slice(parent.length + 1));
  if (stat?.kind === "file" || linked) {
    await files.remove(directory);
  } else if (stat !== undefined) {
    for (const entry of await files.list(directory)) {
      if (entry.name !== "node_modules") await files.remove(`${directory}/${entry.name}`);
    }
  }
}

/**
 * With no previous lockfile, every top-level package not held is removed before writing. Dot
 * entries (`.bin`, a manager's or the caller's own records) are not packages and stay.
 */
async function clearUnheld(
  files: FileStore,
  modules: string,
  keep: ReadonlySet<string>,
): Promise<void> {
  if ((await files.stat(modules))?.kind !== "directory") return;
  for (const entry of await files.list(modules)) {
    if (entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@") && entry.kind === "directory") {
      for (const scoped of await files.list(`${modules}/${entry.name}`)) {
        if (!keep.has(`node_modules/${entry.name}/${scoped.name}`))
          await files.remove(`${modules}/${entry.name}/${scoped.name}`);
      }
    } else if (!keep.has(`node_modules/${entry.name}`)) {
      await files.remove(`${modules}/${entry.name}`);
    }
  }
}

/**
 * Makes `<root>/node_modules` match `lockfile` exactly. Only entries added or changed since
 * `previous` (location, version, archive URL, integrity) are downloaded and written; dropped ones
 * are removed. Nothing is written until every needed archive has been fetched, verified and
 * unpacked. No metadata request, no range resolution, no lockfile write.
 */
export async function installFrozen(input: FrozenInstallInput): Promise<FrozenInstallResult> {
  const registry = registryOf(input);
  const current = plan(input.lockfile, registry, input.host);
  const before =
    input.previous === null ? null : plan(input.previous, registry, input.host).present;
  const isHeld = (instance: LockedInstance) =>
    input.held?.(instance.name, instance.version, instance.key) === true;
  const within = (location: string, parent: string) => location.startsWith(`${parent}/`);

  const removed =
    before === null
      ? []
      : [...before.values()]
          .filter((instance) => !current.present.has(instance.key) && !isHeld(instance))
          .map((instance) => instance.key)
          .sort(order);
  const changed = [...current.present.values()]
    .filter((instance) => {
      if (isHeld(instance)) return false;
      const prior = before?.get(instance.key);
      return (
        prior === undefined ||
        identityOf(prior) !== identityOf(instance) ||
        removed.some((location) => within(instance.key, location))
      );
    })
    .sort((left, right) => order(left.key, right.key));

  const unpacked = new Map<string, ArchiveFile[]>();
  await inPool(changed, CONCURRENCY, async (instance) => {
    unpacked.set(instance.key, await unpack(instance, input, registry));
  });

  const modules = joinPath(input.root, "node_modules");
  if (before === null) {
    const held = [...current.present.values()].filter(isHeld).map((instance) => instance.key);
    await clearUnheld(input.files, modules, new Set(held));
  }
  if (removed.length > 0 || changed.length > 0)
    await input.files.remove(`${modules}/.package-lock.json`);
  for (const location of removed) await input.files.remove(joinPath(input.root, location));
  // Parents before nested entries: a parent's replacement never races a nested writer.
  const depth = (location: string) => location.split("/node_modules/").length;
  for (const level of [...new Set(changed.map((instance) => depth(instance.key)))].sort(
    (left, right) => left - right,
  )) {
    await inPool(
      changed.filter((instance) => depth(instance.key) === level),
      CONCURRENCY,
      (instance) =>
        writePackage(input.files, joinPath(input.root, instance.key), unpacked.get(instance.key)!),
    );
  }

  return Object.freeze({
    written: Object.freeze(changed.map((instance) => instance.key)),
    removed: Object.freeze(removed),
    skipped: Object.freeze(current.skipped.sort(order)),
  });
}
