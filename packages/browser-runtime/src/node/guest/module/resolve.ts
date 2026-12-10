import { sync as resolveSync } from "resolve";
import { nodePrimordials as nodeP } from "../node-primordials";
import { platformPrimordials as platform } from "../platform-primordials";
import { exports as exportsResolve, imports as importsResolve } from "resolve.exports";

import internalModules from "../builtins";
import { nodeBuiltinName, unknownBuiltin, unsupportedBuiltin } from "../builtins/builtin-names";
import { console_debug, console_warn } from "../console";
import { ctx, host } from "../builtins/fs/host";
import { fsGeneration } from "../builtins/fs/transport";
import { MAX_DEPTH, relDepth } from "../../shared/vfs/path";
import { LOAD_SET_NAME } from "../../shared/vfs/path";
import type { Listing } from "../../shared/vfs/entry";
import { containsModuleSyntax } from "./compile";

type TrustedBuiltins = {
  path: Pick<typeof internalModules.path, "join" | "dirname" | "parse" | "extname" | "isAbsolute">;
  fs: Pick<typeof internalModules.fs, "statSync" | "readFileSync">;
  fileURLToPath: typeof internalModules.url.fileURLToPath;
};
let trusted: TrustedBuiltins | undefined;

/** Snapshot builtin exports before program code can monkeypatch them. */
export function captureResolverBuiltins(): void {
  trusted = {
    path: {
      join: internalModules.path.join,
      dirname: internalModules.path.dirname,
      parse: internalModules.path.parse,
      extname: internalModules.path.extname,
      isAbsolute: internalModules.path.isAbsolute,
    },
    fs: {
      statSync: internalModules.fs.statSync,
      readFileSync: internalModules.fs.readFileSync,
    },
    fileURLToPath: internalModules.url.fileURLToPath,
  };
}

function trustedBuiltins(): TrustedBuiltins {
  if (!trusted) throw new platform.Error("module resolver used before initialization");
  return trusted;
}

export type ResolveCondition = "import" | "require";

type ResolvedSourceType = "esm" | "cjs" | "internal";

interface BaseResolvedSource {
  type: ResolvedSourceType;
  id: string;
}

export interface RuntimeResolvedSource extends BaseResolvedSource {
  type: "esm" | "cjs";
  path: string;
  dir: string;
  code: string;
  /** Data, whatever the file's name: a module hook said so (Karst patch). */
  json?: boolean;
  /**
   * Metadata names no format: CommonJS unless its CommonJS compile fails the way node's syntax
   * detection reads as an ES module (`compileErrorMeansModule`).
   */
  detect?: boolean;
}

interface InternalResolvedSource extends BaseResolvedSource {
  type: "internal";
  module: string;
  exports: any;
}

export type ResolvedSource = RuntimeResolvedSource | InternalResolvedSource;

let packageTypeCache: Map<string, "module" | "commonjs" | undefined> = new Map();

type StatKind = "file" | "dir" | "missing";

// `<dir>/node_modules` roots already attempted, successfully or not, and how many
// levels the attempt actually covered. Recorded before the request so a missing
// node_modules costs one 404, not one per package name probed at that level.
//
// The depth is what decides whether a probe needs its package pulled down in
// full: everything inside the seed is answerable from the filesystem cache the
// seed filled, and everything past it is not.
//
// These two are prefetch bookkeeping, not answers: a stale entry only means a
// prefetch is not re-issued, and the filesystem still answers correctly — one
// probe at a time instead of one listing for all of them.
let seededNodeModules: Map<string, number> = new Map();
// Package roots already walked at full depth. Once a package is hydrated a
// subsequent miss inside it is a real ENOENT and must not re-trigger.
let hydratedPackages: Set<string> = new Set();

const SEED_DEPTH = 3;
// Fallback for an install too big to seed at SEED_DEPTH. Just the package roots:
// enough to make `node_modules` itself complete, which is what kills
// findPackageJson's ancestor walk, at one page's worth of entries.
const SHALLOW_SEED_DEPTH = 1;
// Ceiling on one prefetch. Overrunning it means the listing comes back marked
// incomplete, which the filesystem cache stores as positives only — slower,
// never wrong.
const PREFETCH_MAX_ENTRIES = 20000;

function prefetch(root: string, depth: number): Listing {
  const generation = fsGeneration();
  let listing: Listing;
  try {
    listing = host.readdir(ctx("scandir", root), root, {
      recursive: true,
      depth,
      maxEntries: PREFETCH_MAX_ENTRIES,
    });
  } catch (_e) {
    let e = _e as any;
    // Not ENOTDIR: the root is then a file, which the mirror may already hold as one.
    if (e?.code === "ENOENT" && mirrorAt(generation)) {
      nodeP.MapPrototypeSet(mirror, root, "missing");
    }
    throw e;
  }
  if (mirrorAt(generation)) mirrorListing(root, depth, listing);
  return listing;
}

// What the prefetched listings showed, so a probe they settle costs no round trip (Karst patch).
// The host's cache already answers these probes, but each answer was still one blocking round
// trip: about 400 of them to import octokit. Valid only while the page's count of changes to
// `node_modules` paths stands (`fsGeneration`): it counts every such change before the changing
// call answers, from any worker or the page itself.
type MirrorKind = "file" | "dir" | "link" | "missing";
let mirror: Map<string, MirrorKind> = new Map();
// Directories whose every child the mirror holds, so a name absent under them is missing.
let mirrorComplete: Set<string> = new Set();
let mirrorGeneration: number | undefined;

/** Whether the mirror may be used and filled, for a count read as `generation` before the read. */
function mirrorAt(generation: number | undefined): boolean {
  if (generation === undefined || fsGeneration() !== generation) return false;
  if (generation !== mirrorGeneration) {
    nodeP.MapPrototypeClear(mirror);
    nodeP.SetPrototypeClear(mirrorComplete);
    // It holds real paths the mirror vouched for; a changed path may now be a link.
    nodeP.MapPrototypeClear(statRealPaths);
    mirrorGeneration = generation;
  }
  return true;
}

/**
 * Record a recursive listing of `root` to `depth` levels. Only a listing of a real path: its
 * entries are then real paths, since a listing does not descend into links. A complete listing
 * holds every child of each directory it reached above its last level.
 */
function mirrorListing(root: string, depth: number, listing: Listing) {
  if (listing.real !== root) return;
  const { dirname } = trustedBuiltins().path;
  nodeP.MapPrototypeSet(mirror, root, "dir");
  if (listing.complete) nodeP.SetPrototypeAdd(mirrorComplete, root);
  for (const entry of listing.entries) {
    const kind = entry.isSymlink ? "link" : entry.isDir ? "dir" : "file";
    nodeP.MapPrototypeSet(mirror, entry.path, kind);
    if (kind === "dir" && listing.complete && relDepth(root, entry.path) < depth) {
      nodeP.SetPrototypeAdd(mirrorComplete, entry.path);
    }
  }
  // A mount deeper than a child of a listed directory contributes its contents without an entry
  // of its own (host/vfs/facade.ts): its directory exists, and nothing else is known of it.
  for (const entry of listing.entries) {
    for (
      let dir = dirname(entry.path);
      !nodeP.MapPrototypeHas(mirror, dir) && dirname(dir) !== dir;
      dir = dirname(dir)
    ) {
      nodeP.MapPrototypeSet(mirror, dir, "dir");
    }
  }
}

/** What the mirror knows `path` to be; undefined to ask the host. */
function mirrorKind(path: string): StatKind | undefined {
  if (!mirrorAt(fsGeneration())) return undefined;
  const kind = nodeP.MapPrototypeGet(mirror, path);
  if (kind !== undefined) return kind === "link" ? undefined : kind;
  // Not listed: missing below a file, a missing path or a directory listed in full.
  const { dirname } = trustedBuiltins().path;
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const above = nodeP.MapPrototypeGet(mirror, dir);
    if (above === "dir") return nodeP.SetPrototypeHas(mirrorComplete, dir) ? "missing" : undefined;
    if (above === "file" || above === "missing") return "missing";
    if (above === "link" || dirname(dir) === dir) return undefined;
  }
}

// The load set (Karst patch): what resolving and loading learned under one
// `node_modules` root, kept in a file there for the next process. Restarting a program that
// imports octokit otherwise costs about 290 blocking round trips (stats, listings, reads,
// realpaths), each waiting on the page's busy main thread; with the set it costs three. Valid for
// exactly one installed tree: it is keyed by the bytes of the install record, which the installer
// rewrites before its first change and after its last (with a fresh id), and the page refuses
// other changes under `node_modules` while no install runs. A record without a lockfile is an
// install in progress, and one of another image names files this runtime does not serve: no set.
// Held locations are served from the image, whose late packs add files after launch without a new
// record, so nothing at or under them is recorded, nor any merge directory with one beneath it.
interface LoadSetConfig {
  /** The `node_modules` directory whose package files the set holds. */
  root: string;
  /** The install record. */
  record: string;
  /** The running image's version, which the record must name. */
  image: string;
}
interface LoadSet {
  stamp: string;
  /** Lock locations the image serves. */
  held: Set<string>;
  kinds: Map<string, StatKind>;
  texts: Map<string, string>;
  /** Each resolved module's real path. */
  reals: Map<string, string>;
  /** Entries learned since the file was last written. */
  added: number;
}
const LOAD_SET_SCHEMA = "karst.node-modules-load-set.v1";
const INSTALL_RECORD_SCHEMA = "karst.node-modules-install.v1";
const LOAD_SET_FLUSH_MS = 500;
const STAT_KINDS = new Set(["file", "dir", "missing"]);
let loadSetConfig: LoadSetConfig | undefined;
/** undefined: not read at `loadSetChecked`; null: no installed tree to key a set by. */
let loadSet: LoadSet | null | undefined;
let loadSetChecked: number | undefined;
let loadSetTimer: ReturnType<typeof platform.setTimeout> | undefined;

export function configureLoadSet(config: LoadSetConfig | undefined): void {
  loadSetConfig = config;
  loadSet = undefined;
}

const loadSetFile = () => `${loadSetConfig!.root}/${LOAD_SET_NAME}`;

/**
 * Where `path` is in lockfile terms: the lock location holding it (`node_modules/a`), or for a
 * merge directory the lock path of the directory itself (`node_modules/a/node_modules`, an
 * `@scope`). Undefined outside the set's root and for dot entries, such as the set itself.
 */
function lockPlace(path: string): { lock: string; merge: boolean } | undefined {
  if (!loadSetConfig) return undefined;
  if (path === loadSetConfig.root) return { lock: "node_modules", merge: true };
  if (!nodeP.StringPrototypeStartsWith(path, `${loadSetConfig.root}/`)) return undefined;
  const segments = nodeP.StringPrototypeSplit(
    nodeP.StringPrototypeSlice(path, loadSetConfig.root.length + 1),
    "/",
  );
  let base = "node_modules";
  for (let index = 0; ;) {
    const first = segments[index];
    if (first === "" || nodeP.StringPrototypeStartsWith(first, ".")) return undefined;
    let name = first;
    if (nodeP.StringPrototypeStartsWith(first, "@")) {
      if (segments[index + 1] === undefined) return { lock: `${base}/${first}`, merge: true };
      name = `${first}/${segments[index + 1]}`;
      index += 2;
    } else {
      index += 1;
    }
    const location = `${base}/${name}`;
    if (segments[index] !== "node_modules") {
      for (let rest = index; rest < segments.length; rest++) {
        if (nodeP.StringPrototypeStartsWith(segments[rest], ".")) return undefined;
      }
      return { lock: location, merge: false };
    }
    base = `${location}/node_modules`;
    index += 1;
    if (segments[index] === undefined) return { lock: base, merge: true };
  }
}

/**
 * The set answering for `path`, or null when `path` is not recorded: outside the root, a dot
 * entry, at or under a held location, or a merge directory with a held location beneath it.
 */
function loadSetFor(path: string): LoadSet | null {
  const place = lockPlace(path);
  if (place === undefined) return null;
  const set = currentLoadSet();
  if (!set) return null;
  let served = false;
  nodeP.SetPrototypeForEach(set.held, (held) => {
    if (
      place.lock === held ||
      nodeP.StringPrototypeStartsWith(place.lock, `${held}/`) ||
      (place.merge && nodeP.StringPrototypeStartsWith(held, `${place.lock}/`))
    )
      served = true;
  });
  return served ? null : set;
}

function readHostText(path: string): string | undefined {
  try {
    return platform.textDecoderDecode(
      new platform.TextDecoder(),
      host.readFile(ctx("open", path), path),
    );
  } catch (_e) {
    const e = _e as any;
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return undefined;
    throw e;
  }
}

/** The set of the tree installed now; the record is read again whenever `node_modules` changed. */
function currentLoadSet(): LoadSet | null {
  const generation = fsGeneration();
  if (!loadSetConfig || generation === undefined) return null;
  const known = loadSet;
  if (known !== undefined && loadSetChecked === generation) return known;
  loadSetChecked = generation;
  let stamp: string | undefined;
  let held: Set<string> | undefined;
  try {
    stamp = readHostText(loadSetConfig.record);
    const record = stamp === undefined ? undefined : nodeP.JSONParse(stamp);
    if (
      record?.schema === INSTALL_RECORD_SCHEMA &&
      record.image === loadSetConfig.image &&
      typeof record.lockfile === "string" &&
      nodeP.ArrayIsArray(record.held)
    ) {
      held = new Set(record.held);
    }
  } catch (e) {
    // A torn or unreadable record: no set, and the resolver asks the filesystem as before.
    console_debug("[node-worker] [resolve] install record unreadable", e);
  }
  if (held === undefined) return (loadSet = null);
  if (known && known.stamp === stamp) return known;
  const set: LoadSet = {
    stamp: stamp!,
    held,
    kinds: new Map(),
    texts: new Map(),
    reals: new Map(),
    added: 0,
  };
  mergeLoadSetFile(set);
  return (loadSet = set);
}

/** Whether nothing under `node_modules` changed since the set was checked: what was just read may be recorded. */
const unchangedSinceCheck = () => fsGeneration() === loadSetChecked;

/**
 * Adds the entries of the set's file, when it was written for the same tree. A file that is not
 * whole and well formed adds nothing.
 */
function mergeLoadSetFile(set: LoadSet) {
  try {
    const text = readHostText(loadSetFile());
    if (text === undefined) return;
    const saved = nodeP.JSONParse(text);
    if (saved?.schema !== LOAD_SET_SCHEMA || saved.stamp !== set.stamp) return;
    const pairs = (value: unknown, valid: (entry: unknown) => boolean): [string, any][] => {
      if (!nodeP.ArrayIsArray(value)) throw new platform.Error("not a list");
      for (const pair of value as unknown[]) {
        if (
          !nodeP.ArrayIsArray(pair) ||
          typeof (pair as unknown[])[0] !== "string" ||
          !valid((pair as unknown[])[1])
        ) {
          throw new platform.Error("not a path pair");
        }
      }
      return value as [string, any][];
    };
    const kinds = pairs(saved.kinds, (kind) => nodeP.SetPrototypeHas(STAT_KINDS, kind as string));
    const texts = pairs(saved.texts, (text) => typeof text === "string");
    const reals = pairs(saved.reals, (real) => typeof real === "string");
    for (const [path, kind] of kinds)
      if (!nodeP.MapPrototypeHas(set.kinds, path)) nodeP.MapPrototypeSet(set.kinds, path, kind);
    for (const [path, text] of texts)
      if (!nodeP.MapPrototypeHas(set.texts, path)) nodeP.MapPrototypeSet(set.texts, path, text);
    for (const [path, real] of reals)
      if (!nodeP.MapPrototypeHas(set.reals, path)) nodeP.MapPrototypeSet(set.reals, path, real);
  } catch (e) {
    console_debug("[node-worker] [resolve] load set unreadable", e);
  }
}

/** Records an entry; written once nothing new was learned for a while, or at exit. */
function learned(set: LoadSet) {
  set.added++;
  if (loadSetTimer !== undefined) platform.clearTimeout(loadSetTimer);
  loadSetTimer = platform.setTimeout(flushLoadSet, LOAD_SET_FLUSH_MS);
}

/**
 * Writes what this process learned, merged with the file's entries for the same tree. Only while
 * that tree is still installed; a write that lands after an install began names the old record,
 * so no reader takes it. Not counted as a change under `node_modules` (the page skips the set's
 * file), so writing it costs no process its resolver's listings.
 */
export function flushLoadSet(): void {
  if (loadSetTimer !== undefined) platform.clearTimeout(loadSetTimer);
  loadSetTimer = undefined;
  const set = loadSet;
  if (!set || set.added === 0) return;
  try {
    if (currentLoadSet() !== set) return;
    mergeLoadSetFile(set);
    set.added = 0;
    const kinds: [string, StatKind][] = [];
    const texts: [string, string][] = [];
    const reals: [string, string][] = [];
    nodeP.MapPrototypeForEach(set.kinds, (kind, path) =>
      nodeP.ArrayPrototypePush(kinds, [path, kind]),
    );
    nodeP.MapPrototypeForEach(set.texts, (text, path) =>
      nodeP.ArrayPrototypePush(texts, [path, text]),
    );
    nodeP.MapPrototypeForEach(set.reals, (real, path) =>
      nodeP.ArrayPrototypePush(reals, [path, real]),
    );
    const bytes = platform.textEncoderEncode(
      new platform.TextEncoder(),
      nodeP.JSONStringify({ schema: LOAD_SET_SCHEMA, stamp: set.stamp, kinds, texts, reals }),
    );
    host.writeFile(ctx("open", loadSetFile()), loadSetFile(), bytes);
  } catch (e) {
    console_debug("[node-worker] [resolve] load set not written", e);
  }
}

/** How deep `nmPath` has been laid out, seeding it first if nobody has. */
function seededDepth(nmPath: string): number {
  let known = nodeP.MapPrototypeGet(seededNodeModules, nmPath);
  if (known !== undefined) return known;

  nodeP.MapPrototypeSet(seededNodeModules, nmPath, SEED_DEPTH);
  try {
    if (!prefetch(nmPath, SEED_DEPTH).complete) {
      // Too big to enumerate at SEED_DEPTH. A shallow seed still settles which
      // packages exist; the ones actually loaded then come in whole, one
      // hydratePackage at a time.
      nodeP.MapPrototypeSet(seededNodeModules, nmPath, SHALLOW_SEED_DEPTH);
      prefetch(nmPath, SHALLOW_SEED_DEPTH);
    }
  } catch (_e) {
    let e = _e as any;
    // No node_modules at this level, so no package inside it either — recorded
    // as covering everything, since there is nothing left to learn and a
    // hydration attempt would only repeat this 404. Nothing else to record: the
    // filesystem cache took the ENOENT from the same reply, so the ancestor
    // walk's probes are answered there for free.
    nodeP.MapPrototypeSet(seededNodeModules, nmPath, Infinity);
    if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") {
      console_warn("[node-worker] [resolve] node_modules prefetch failed", nmPath, e);
    }
  }
  return nodeP.MapPrototypeGet(seededNodeModules, nmPath)!;
}

function hydratePackage(pkgRoot: string) {
  nodeP.SetPrototypeAdd(hydratedPackages, pkgRoot);
  try {
    prefetch(pkgRoot, MAX_DEPTH);
  } catch (e) {
    console_warn("[node-worker] [resolve] package prefetch failed", pkgRoot, e);
  }
}

// Locate the deepest `node_modules` on `path` and, within it, the package root
// (`<nm>/<pkg>` or `<nm>/@scope/<pkg>`). Returns null when `path` isn't inside a
// node_modules at all — the resolver only prefetches dependency trees, never the
// user's own source, which is the tree that actually changes underfoot.
function splitNodeModulesPath(path: string): { nm: string; pkg: string | null } | null {
  if (nodeP.StringPrototypeEndsWith(path, "/node_modules")) return { nm: path, pkg: null };

  let idx = nodeP.StringPrototypeLastIndexOf(path, "/node_modules/");
  if (idx === -1) return null;

  let nm = nodeP.StringPrototypeSlice(path, 0, idx + "/node_modules".length);
  let parts = nodeP.StringPrototypeSplit(
    nodeP.StringPrototypeSlice(path, idx + "/node_modules/".length),
    "/",
  );
  // Scoped packages are two segments; a bare `@scope` directory is not a
  // package and has no root of its own.
  let take = nodeP.StringPrototypeStartsWith(parts[0], "@") ? 2 : 1;
  if (parts.length < take) return { nm, pkg: null };
  return {
    nm,
    pkg: `${nm}/${nodeP.ArrayPrototypeJoin(nodeP.ArrayPrototypeSlice(parts, 0, take), "/")}`,
  };
}

// The real path of each file the resolver found, from the stat's own answer: the host names a
// stat by the path it reached, every link resolved (Karst patch). So `realModulePath` costs no
// request for a file the resolver probed, which is nearly every one.
let statRealPaths: Map<string, string> = new Map();

function rawStatKind(path: string, mirrored: boolean): StatKind {
  const known = mirrored ? mirrorKind(path) : undefined;
  if (known !== undefined) {
    if (known === "file") nodeP.MapPrototypeSet(statRealPaths, path, path);
    return known;
  }
  try {
    const entry = host.stat(ctx("stat", path), path);
    if (entry.isDir) return "dir";
    nodeP.MapPrototypeSet(statRealPaths, path, entry.path);
    return "file";
  } catch (_e) {
    let e = _e as any;
    if (!e || (e.code !== "ENOENT" && e.code !== "ENOTDIR")) throw e;
    return "missing";
  }
}

/**
 * What `path` is, with the prefetch that makes the *next* few hundred of these
 * free.
 *
 * The stat itself is one blocking round trip to the host, answered from its
 * cache when it can be. The prefetch is what fills that cache: a probe into a
 * dependency tree pulls the tree down in one recursive listing, so every
 * subsequent probe under it — including the misses, which are most of them — is
 * answered without leaving the browser. Tier 1 lays out the packages; tier 2
 * fills in the one package we are actually reaching into.
 *
 * Only inside a `node_modules`. The resolver never prefetches the user's own
 * source, which is the tree that actually changes underfoot.
 */
function statKind(path: string): StatKind {
  const set = loadSetFor(path);
  if (set) {
    const known = nodeP.MapPrototypeGet(set.kinds, path);
    if (known !== undefined) {
      if (known === "file") nodeP.MapPrototypeSet(statRealPaths, path, path);
      return known;
    }
  }
  const kind = probedKind(path);
  // A file reached through a link is not recorded: its kind is not its own path's.
  if (
    set &&
    unchangedSinceCheck() &&
    (kind !== "file" || nodeP.MapPrototypeGet(statRealPaths, path) === path)
  ) {
    nodeP.MapPrototypeSet(set.kinds, path, kind);
    learned(set);
  }
  return kind;
}

function probedKind(path: string): StatKind {
  let nm = splitNodeModulesPath(path);
  if (nm) {
    let covered = seededDepth(nm.nm);
    // Past the horizon the seed reached. The directories down here were never
    // listed, so this probe and every sibling of it would each be a request;
    // one listing of the package settles all of them. Triggered by *depth*
    // rather than by the probe missing, because a hit at this depth means the
    // misses around it — `x`, `x.js`, `x/index.js` — are coming next.
    if (
      nm.pkg &&
      !nodeP.SetPrototypeHas(hydratedPackages, nm.pkg) &&
      relDepth(nm.nm, path) > covered
    ) {
      hydratePackage(nm.pkg);
    }
  }
  return rawStatKind(path, nm !== null);
}

export function readFileText(path: string): string {
  const set = loadSetFor(path);
  const known = set ? nodeP.MapPrototypeGet(set.texts, path) : undefined;
  if (known !== undefined) return known;
  const text = trustedBuiltins().fs.readFileSync(path, "utf-8") as string;
  if (set && unchangedSinceCheck()) {
    nodeP.MapPrototypeSet(set.texts, path, text);
    learned(set);
  }
  return text;
}

/** A module file's bytes, as node's default `load` hands them to an `import`'s hooks (Karst patch). */
export function readModuleBytes(path: string): Uint8Array {
  return trustedBuiltins().fs.readFileSync(path) as Uint8Array;
}

/**
 * node's module format for the file at `path` by its metadata alone (Karst patch, module hooks):
 * the extension, then the nearest package.json's "type"; undefined when neither says.
 */
export function formatByMetadata(path: string): "module" | "commonjs" | "json" | undefined {
  const ext = trustedBuiltins().path.extname(path);
  if (ext === ".mjs") return "module";
  if (ext === ".cjs") return "commonjs";
  if (ext === ".json") return "json";
  return readPackageType(path);
}

/**
 * The format of the file at `path`: its metadata's (`.json` is CommonJS's to load), else its
 * source's, as node's syntax detection decides it.
 */
export function formatBySyntax(path: string, code: string): "module" | "commonjs" {
  const format = formatByMetadata(path);
  if (format !== undefined) return format === "module" ? "module" : "commonjs";
  return containsModuleSyntax(stripShebang(code)) ? "module" : "commonjs";
}

function readPackageType(filePath: string): "module" | "commonjs" | undefined {
  let dir = trustedBuiltins().path.dirname(filePath);
  let root = trustedBuiltins().path.parse(dir).root;

  // Walk once, remembering every directory we touch so siblings hit the cache
  // on their first call.
  let visited: string[] = [];
  let result: "module" | "commonjs" | undefined;

  while (true) {
    let cached = nodeP.MapPrototypeGet(packageTypeCache, dir);
    if (cached !== undefined || nodeP.MapPrototypeHas(packageTypeCache, dir)) {
      result = cached;
      break;
    }
    visited.push(dir);

    let packageJsonPath = trustedBuiltins().path.join(dir, "package.json");
    if (statKind(packageJsonPath) === "file") {
      let parsed = nodeP.JSONParse(readFileText(packageJsonPath));
      if (parsed && typeof parsed.type === "string") {
        if (parsed.type === "module") result = "module";
        else if (parsed.type === "commonjs") result = "commonjs";
      }
      break;
    }

    let parent = trustedBuiltins().path.dirname(dir);
    if (dir === root || parent === root || parent === dir) {
      result = undefined;
      break;
    }
    dir = parent;
  }

  for (let v of visited) nodeP.MapPrototypeSet(packageTypeCache, v, result);
  return result;
}

// `(condition, basedir, target)` → resolved path. Skips the entire node_modules
// walk on repeat lookups (very common: every file in a package re-requires its
// peers). Condition is part of the key because exports/imports can map the
// same specifier to different files under `import` vs `require`.
let resolvePathCache: Map<string, string> = new Map();

// Split a bare specifier into its package name and the requested subpath.
// "ws" → { pkgName: "ws", subpath: "." }
// "ws/lib/foo" → { pkgName: "ws", subpath: "./lib/foo" }
// "@scope/pkg/sub" → { pkgName: "@scope/pkg", subpath: "./sub" }
function splitBareSpecifier(target: string): {
  pkgName: string;
  subpath: string;
} {
  let parts = nodeP.StringPrototypeSplit(target, "/");
  let pkgEnd = nodeP.StringPrototypeStartsWith(target, "@") ? 2 : 1;
  let pkgName = nodeP.ArrayPrototypeJoin(nodeP.ArrayPrototypeSlice(parts, 0, pkgEnd), "/");
  let rest = nodeP.ArrayPrototypeJoin(nodeP.ArrayPrototypeSlice(parts, pkgEnd), "/");
  return { pkgName, subpath: rest ? `./${rest}` : "." };
}

// Walk up from basedir looking for `<dir>/node_modules/<pkgName>/package.json`
// (the standard node_modules resolution algorithm). Returns the package.json
// path or null.
function findPackageJson(pkgName: string, basedir: string): string | null {
  let dir = basedir;
  let root = trustedBuiltins().path.parse(dir).root;
  while (true) {
    let candidate = trustedBuiltins().path.join(dir, "node_modules", pkgName, "package.json");
    if (statKind(candidate) === "file") return candidate;

    let parent = trustedBuiltins().path.dirname(dir);
    if (dir === root || parent === root || parent === dir) return null;
    dir = parent;
  }
}

// Resolve a bare specifier via the package's `exports` (or `imports` for
// `#`-prefixed specifiers) field, honoring the caller's condition. Returns
// the resolved absolute file path, or null if the package has no exports
// field or the specifier doesn't match. Throws if exports is present but
// the subpath is explicitly not exported.
function resolveViaExportsField(
  target: string,
  basedir: string,
  condition: ResolveCondition,
): string | null {
  // Imports field (`#foo`) is resolved relative to the importer's nearest
  // package.json, not via node_modules walking.
  if (nodeP.StringPrototypeStartsWith(target, "#")) {
    let dir = basedir;
    let root = trustedBuiltins().path.parse(dir).root;
    while (true) {
      let pjsonPath = trustedBuiltins().path.join(dir, "package.json");
      if (statKind(pjsonPath) === "file") {
        let pkg = nodeP.JSONParse(readFileText(pjsonPath));
        if (pkg && pkg.imports) {
          let matched = importsResolve(pkg, target, {
            conditions: ["node"],
            require: condition === "require",
          });
          if (matched && matched.length > 0) {
            let pkgDir = trustedBuiltins().path.dirname(pjsonPath);
            let first = matched[0];
            if (nodeP.StringPrototypeStartsWith(first, ".")) {
              return trustedBuiltins().path.join(pkgDir, first);
            }
            // Imports can map to an external package; recurse via
            // the normal resolver against that package.
            return null;
          }
        }
        return null;
      }
      let parent = trustedBuiltins().path.dirname(dir);
      if (dir === root || parent === root || parent === dir) return null;
      dir = parent;
    }
  }

  let { pkgName, subpath } = splitBareSpecifier(target);
  let pjsonPath = findPackageJson(pkgName, basedir);
  if (!pjsonPath) return null;

  let pkg = nodeP.JSONParse(readFileText(pjsonPath));
  if (!pkg || !pkg.exports) return null;

  let matched = exportsResolve(pkg, subpath, {
    conditions: ["node"],
    require: condition === "require",
  });
  if (!matched || matched.length === 0) {
    throw new platform.Error(
      `Package "${pkgName}" has no "${subpath}" export under condition "${condition}"`,
    );
  }
  let pkgDir = trustedBuiltins().path.dirname(pjsonPath);
  return trustedBuiltins().path.join(pkgDir, matched[0]);
}

// Overrides handed to `resolve` so its internal isFile/isDirectory/realpath/
// readFile calls share our cache. realpath is identity here because
// `resolveFilePath` resolves links once, on the file it settles on.
let resolveSyncOpts = {
  isFile(file: string) {
    return statKind(file) === "file";
  },
  isDirectory(dir: string) {
    return statKind(dir) === "dir";
  },
  realpathSync(x: string) {
    return x;
  },
  readFileSync(file: string) {
    return readFileText(file);
  },
  // paths: [] disables resolve's home-directory defaults
  // (~/.node_modules, ~/.node_libraries), which would call
  // path.join with a null homedir.
  paths: [] as string[],
};

// node 11 code or something
export function stripShebang(content: string): string {
  if (content.charAt(0) === "#" && content.charAt(1) === "!") {
    let index = nodeP.StringPrototypeIndexOf(content, "\n", 2);
    if (index === -1) return "";
    if (content.charAt(index - 1) === "\r") index--;
    content = nodeP.StringPrototypeSlice(content, index);
  }
  return content;
}

// A failed resolve is not automatically a problem: probing for an optional
// dependency and falling back is a normal pattern in real packages — `debug`
// does `try { humanize = require("ms") } catch { humanize = ownImpl }`, `ws`
// does it for `bufferutil`/`utf-8-validate`, `chokidar` for `fsevents` — so
// warning here shouted about four working fallbacks on every vite run. The
// throw is the whole report; whoever ends up handling it decides whether it
// mattered. `console_debug` keeps a trace at devtools' Verbose level for when
// a resolve fails and you want to know why.
//
// The error must also carry node's `code`, because the other half of that
// pattern is `catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e }` — the
// old `new Error("Unknown target x")` wrapper dropped the `code` that
// `resolve` sets, turning an expected miss into a rethrown crash.
function moduleNotFound(
  target: string,
  basedir: string,
  condition: ResolveCondition,
  cause: unknown,
): Error {
  console_debug("[node-worker] [resolve] resolve failed", cause);
  let err = new platform.Error(`Cannot find module '${target}' from '${basedir}'`, {
    cause,
  }) as Error & { code: string };
  // `require` and `import` fail under different codes upstream.
  err.code = condition === "require" ? "MODULE_NOT_FOUND" : "ERR_MODULE_NOT_FOUND";
  return err;
}

export function resolveSource(
  target: string,
  basedir: string,
  condition: ResolveCondition = "require",
): ResolvedSource {
  if (nodeP.StringPrototypeStartsWith(target, "node:")) {
    const bare = nodeP.StringPrototypeSlice(target, "node:".length);
    if (nodeP.ObjectHasOwn(internalModules, bare)) {
      return {
        type: "internal",
        id: bare,
        module: bare,
        exports: (internalModules as any)[bare],
      };
    }
    throw nodeBuiltinName(target) === undefined
      ? unknownBuiltin(target)
      : unsupportedBuiltin(target);
  }

  if (nodeP.ObjectHasOwn(internalModules, target)) {
    return {
      type: "internal",
      id: target,
      module: target,
      exports: (internalModules as any)[target],
    };
  }
  // A node builtin this runtime lacks is still a builtin: never a package of the same name.
  if (nodeBuiltinName(target) !== undefined) throw unsupportedBuiltin(target);

  // `import()` takes a file: URL as readily as a path, and for a path computed at runtime
  // the URL is the *idiomatic* form — `await import(pathToFileURL(p).href)` is how you load
  // one without a bare specifier being assumed. It is how vite loads every `vite.config.ts`:
  // the config is bundled to a temp `.mjs` and imported by URL, so without this no project
  // with a config file can start.
  //
  // Converted here, at the edge, because module ids on this side are paths — only
  // `import.meta.url` is a URL (see native.ts `meta`). `require` is deliberately left
  // out: node's CJS loader takes no URLs either.
  if (condition === "import" && nodeP.StringPrototypeStartsWith(target, "file:")) {
    target = trustedBuiltins().fileURLToPath(target);
  }

  let path = resolveFilePath(target, basedir, condition);
  let code = stripShebang(readFileText(path));

  // As node's `Module._extensions[".js"]`: the extension, then the nearest package.json's `type`.
  // A file neither names is decided by compiling it (`detect`); its source is not scanned first.
  const format = formatByMetadata(path);
  return {
    type: format === "module" ? "esm" : "cjs",
    id: path,
    dir: trustedBuiltins().path.dirname(path),
    path,
    code,
    ...(format === undefined ? { detect: true } : {}),
  };
}

/**
 * node's `require.resolve(request)` from `basedir`: a builtin answers with the request as given
 * (`"fs"`, `"node:fs"`), anything else with the file `require` would load, without reading it.
 */
/**
 * A module of this runtime that is not node's (`browser-node/loader`): never offered to module
 * hooks (Karst patch), which node would never show it to.
 */
export function isRuntimeOnlyModule(target: string): boolean {
  return nodeBuiltinName(target) === undefined && nodeP.ObjectHasOwn(internalModules, target);
}

export function isBuiltinRequest(target: string): boolean {
  return nodeBuiltinName(target) !== undefined || nodeP.ObjectHasOwn(internalModules, target);
}

export function resolveRequest(target: string, basedir: string): string {
  // A builtin, implemented here or not, answers with its own name, as node's does.
  if (isBuiltinRequest(target)) return target;
  // As node's `require.resolve`: an unknown builtin is a module that cannot be found.
  if (nodeP.StringPrototypeStartsWith(target, "node:"))
    throw nodeP.ObjectAssign(new platform.Error(`Cannot find module '${target}'`), {
      code: "MODULE_NOT_FOUND",
    });
  return resolveFilePath(target, basedir, "require");
}

/**
 * The file `import(target)` from `basedir` loads, or null for a builtin, without reading it.
 * Throws as `resolveSource` does for a target that cannot be found.
 */
export function importedFile(target: string, basedir: string): string | null {
  if (isBuiltinRequest(target)) return null;
  if (nodeP.StringPrototypeStartsWith(target, "node:")) throw unknownBuiltin(target);
  if (nodeP.StringPrototypeStartsWith(target, "file:"))
    target = trustedBuiltins().fileURLToPath(target);
  return resolveFilePath(target, basedir, "import");
}

function resolveFilePath(target: string, basedir: string, condition: ResolveCondition): string {
  // No special case for injected sources any more. They are real files in the
  // in-memory overlay mounted over "/" (see builtins/fs/vfs/virtual.ts), so they
  // resolve, stat and read through exactly this path — which is also what makes a
  // relative `require("./x")` inside one resolve against its own directory rather
  // than against the root, and lets `formatByMetadata` find the enclosing
  // package.json the ordinary way.
  let path: string;
  let cacheKey = condition + "\0" + basedir + "\0" + target;
  let cachedPath = nodeP.MapPrototypeGet(resolvePathCache, cacheKey);
  if (cachedPath !== undefined) {
    path = cachedPath;
  } else {
    // Bare specifiers (and `#`-imports) may need exports/imports field
    // resolution, which `resolve` v1.x doesn't do. Try that first; on
    // miss (no exports field, or relative/absolute specifier) fall
    // through to the legacy main-field walk.
    let viaExports: string | null = null;
    let isBare =
      !nodeP.StringPrototypeStartsWith(target, ".") &&
      !nodeP.StringPrototypeStartsWith(target, "/") &&
      !trustedBuiltins().path.isAbsolute(target);
    if (isBare) {
      try {
        viaExports = resolveViaExportsField(target, basedir, condition);
      } catch (e) {
        console_warn("[node-worker] [resolve] exports resolution failed", e);
        throw e;
      }
    }
    if (viaExports !== null) {
      path = viaExports;
    } else {
      try {
        path = resolveSync(target, { ...resolveSyncOpts, basedir });
      } catch (e) {
        // No retry here any more. This used to stat the candidate one more
        // time, because a directory listed in full *before* the program wrote
        // a file into it answered "nothing there" forever — vite hits that on
        // every start, bundling its config into `node_modules/.vite-temp/`
        // inside a tree listed while resolving vite itself. The negative comes
        // from the host cache now, and a write through this filesystem drops it
        // as it happens, so the first attempt already sees the file.
        throw moduleNotFound(target, basedir, condition, e);
      }
    }
    path = realModulePath(path);
    nodeP.MapPrototypeSet(resolvePathCache, cacheKey, path);
  }
  return path;
}

/**
 * The resolved file's real path, every symbolic link resolved (Karst patch): a module's
 * identity, as node's without --preserve-symlinks. A package linked into two places is one
 * module, its own requires resolve from where it really is, and `import.meta.url` and the ESM
 * loader redirect see the real path. A file that is not there is left for the read to report.
 */
function realModulePath(path: string): string {
  const known = nodeP.MapPrototypeGet(statRealPaths, path);
  if (known !== undefined) return known;
  const set = loadSetFor(path);
  const recorded = set ? nodeP.MapPrototypeGet(set.reals, path) : undefined;
  if (recorded !== undefined) return recorded;
  try {
    const real = host.realpath(ctx("realpath", path), path);
    if (set && unchangedSinceCheck()) {
      nodeP.MapPrototypeSet(set.reals, path, real);
      learned(set);
    }
    return real;
  } catch (_e) {
    let e = _e as any;
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return path;
    throw e;
  }
}
