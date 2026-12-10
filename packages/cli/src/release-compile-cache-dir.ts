import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { constants, enableCompileCache } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The version in `root`'s `package.json`, or undefined when it has none. */
function installedVersion(root: string): string | undefined {
  try {
    const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/** The release this module belongs to: the nearest directory above it holding a `package.json`. */
function runningRelease(): { readonly root: string; readonly version: string } | undefined {
  for (let root = dirname(fileURLToPath(import.meta.url)); ; root = dirname(root)) {
    const version = installedVersion(root);
    if (version !== undefined) return { root, version };
    if (dirname(root) === root) return undefined;
  }
}

/** A cache directory's `release.json`: its release version and the roots that installed it. */
interface CompileCacheMarker {
  readonly version: string;
  readonly roots: readonly string[];
}

/** The directory's marker, or undefined when it is missing, unreadable or malformed. */
function readMarker(directory: string): CompileCacheMarker | undefined {
  try {
    const marker: unknown = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
    if (typeof marker !== "object" || marker === null) return undefined;
    const { version, roots } = marker as Record<string, unknown>;
    return typeof version === "string" &&
      Array.isArray(roots) &&
      roots.every((root) => typeof root === "string")
      ? { version, roots }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The marker's roots that still hold its version. */
function installedRoots(marker: CompileCacheMarker | undefined): readonly string[] {
  return marker === undefined
    ? []
    : marker.roots.filter((root) => installedVersion(root) === marker.version);
}

/**
 * Reuse V8 code caches of the release chunks across starts. Command modules load by dynamic
 * import below, so they are covered; exporting the directory covers the host child and workers,
 * which read `NODE_COMPILE_CACHE` at startup. Node rejects a cache entry whose source hash differs
 * and never removes one, so each release version gets its own directory under the temporary
 * directory, which a reboot clears: `<tmpdir>/karst-node-compile-cache/<version>`. A
 * version names one release, so `karst create` warms the directory its project's `start` reads.
 * Its `release.json` records the roots that ran the version; each run deletes every other
 * directory none of whose roots still holds its version, reading only the cache root's markers.
 * Housekeeping never fails the command: a directory it cannot delete is left for a later run.
 */
export function enableReleaseCompileCache(env: NodeJS.ProcessEnv = process.env): void {
  if (env.KARST_RUNTIME_PROFILE === "browser-runtime") return;
  // A cache set at process start (`NODE_COMPILE_CACHE`) or disabled is left as it is.
  if (env.NODE_COMPILE_CACHE !== undefined || env.NODE_DISABLE_COMPILE_CACHE !== undefined) return;
  const release = runningRelease();
  if (release === undefined) return;
  const cacheRoot = join(tmpdir(), "karst-node-compile-cache");
  const key = release.version.replace(/[^\w.+-]/gu, "_");
  const directory = join(cacheRoot, key);
  try {
    mkdirSync(directory, { recursive: true });
    const roots = installedRoots(readMarker(directory));
    if (!roots.includes(release.root)) {
      const marker: CompileCacheMarker = {
        version: release.version,
        roots: [...roots, release.root],
      };
      // Replaced whole, so a concurrent command never reads half a marker.
      const temporary = join(directory, `release.json.${process.pid}.tmp`);
      writeFileSync(temporary, JSON.stringify(marker));
      renameSync(temporary, join(directory, "release.json"));
    }
  } catch {
    // An unwritable cache root leaves the cache off; Node could not write to it either.
    return;
  }
  let names: readonly string[] = [];
  try {
    names = readdirSync(cacheRoot);
  } catch {
    // Listed again by the next run.
  }
  for (const name of names) {
    const other = join(cacheRoot, name);
    try {
      if (name !== key && installedRoots(readMarker(other)).length === 0)
        rmSync(other, { recursive: true, force: true });
    } catch {
      // Not deletable now (permissions, a process of that release still writing): a later run.
    }
  }
  const result = enableCompileCache(directory);
  if (result.status === constants.compileCacheStatus.ENABLED && result.directory !== undefined) {
    env.NODE_COMPILE_CACHE = result.directory;
  }
}
