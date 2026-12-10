// The browser runtime's `/workspace/node_modules`, page side (`docs/specs/browser-runtime.md#installed-packages`).
//
// The project's packages live in a storage-backed folder (`folders.js`, folder `node-modules`),
// so a written package survives the next launch, and a launch reads nothing up front but the
// folder's pack names. Each package the installer writes is one *pack* (`folder-packs.js`), which
// it writes as file `PACKS/<packName(location)>`: this mount serves the package's files from it,
// its listings and stats from the pack's index. Everything else (the install record, dot entries,
// files an archive bundles under its own `node_modules`) is the folder's own files. The bytes read
// from packs and from the folder are kept, least recently used dropped first, up to
// `NODE_MODULES_CACHE_BYTES`; every change through this mount drops what it changed, failed or
// not, and nothing else writes the folder (its Web Lock makes this runtime its only writer). Kept
// bytes and pack indexes are answered only while their source would answer (`check`): never
// after the folder Worker failed. Package files change only
// while the installer runs (the install record names an install in progress); otherwise they refuse
// EROFS, so `node_modules` is derived from the lockfile alone. Packages whose files the
// image already holds at the locked version are not installed again: their lock locations are
// *held*, and this mount serves them from the image's `starter/node_modules` bytes, read-only.
//
// The held locations are the folder's install record, `node_modules/.karst-install.json`, which
// the Karst installer in the service process writes before and after it changes the folder
// (project-service `dependency-browser-runtime.ts`). A folder without a record (a fresh one) holds
// nothing, so every image location is held: the image's tree as the starter installed it. A
// record of another image names that image's locations, and an unreadable record names none, so
// either holds nothing here; the installer then rewrites every location.
//
// Paths below are mount-local (`/a/index.js` is `/workspace/node_modules/a/index.js`).

/** The install record, mount-local. */
export const INSTALL_RECORD = "/.karst-install.json";
/** How many file bytes the mount keeps in memory at most. */
export const NODE_MODULES_CACHE_BYTES = 64 * 1024 * 1024;
/** The packs, mount-local: one file per packed lock location, named `packName(location)`. */
export const PACKS = "/.karst-packs";
/** The pack name of lock location `location`: one OPFS name, `/` escaped. */
export const packName = (location) => encodeURIComponent(location);

/** The lock location pack `name` holds, or undefined when the name is not one's. */
function packLocation(name) {
  let location;
  try {
    location = decodeURIComponent(name);
  } catch {
    return undefined;
  }
  if (!location.startsWith("node_modules/") || packName(location) !== name) return undefined;
  const place = packagePlace(`/${location.slice("node_modules/".length)}`);
  return place.kind === "package" && place.root && place.location === location
    ? location
    : undefined;
}

/** A package directory, mount-local, of lock location `location`. */
const packageDir = (location) => `/${location.slice("node_modules/".length)}`;
export const INSTALL_RECORD_SCHEMA = "karst.node-modules-install.v1";

/**
 * Where mount-local `path` sits in an npm tree. `modules`: a `node_modules` directory, `base` its
 * lock location (`node_modules`, `node_modules/a/node_modules`). `scope`: an `@scope` directory in
 * one. `record`: a dot entry of one (`.bin`, the install record), never a package. `package`: at
 * (`root`) or inside the package at lock location `location`, outside its own `node_modules`.
 */
export function packagePlace(path) {
  const segments = path.split("/").filter((segment) => segment !== "");
  let base = "node_modules";
  let index = 0;
  for (;;) {
    if (index === segments.length) return { kind: "modules", base };
    const first = segments[index];
    if (first.startsWith(".")) return { kind: "record", base };
    let name = first;
    if (first.startsWith("@")) {
      if (index + 1 === segments.length) return { kind: "scope", base, scope: first };
      name = `${first}/${segments[index + 1]}`;
      index += 2;
    } else {
      index += 1;
    }
    const location = `${base}/${name}`;
    if (segments[index] !== "node_modules")
      return { kind: "package", location, root: index === segments.length };
    base = `${location}/node_modules`;
    index += 1;
  }
}

/** The lock locations of an npm v3 `package-lock.json`, links excluded. */
export function lockLocations(bytes) {
  const lock = JSON.parse(new TextDecoder().decode(bytes));
  return new Set(
    Object.entries(lock.packages ?? {})
      .filter(([location, entry]) => location.startsWith("node_modules/") && entry?.link !== true)
      .map(([location]) => location),
  );
}

/** The held locations an install record names for `imageVersion`, or null when it names another image. */
export function recordHeld(bytes, imageVersion) {
  let record;
  try {
    record = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    record = undefined;
  }
  if (
    record?.schema !== INSTALL_RECORD_SCHEMA ||
    typeof record.image !== "string" ||
    !Array.isArray(record.held) ||
    !record.held.every(
      (location) => typeof location === "string" && location.startsWith("node_modules/"),
    ) ||
    (record.lockfile !== null && typeof record.lockfile !== "string")
  ) {
    return undefined;
  }
  return record.image === imageVersion ? new Set(record.held) : null;
}

/** Whether install record `bytes` names an install in progress (no lockfile yet). */
const recordInstalling = (bytes) => {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))?.lockfile === null;
  } catch {
    return false;
  }
};

/**
 * The provider for `/workspace/node_modules`. `image` serves the image's `starter/node_modules`
 * tree (a memory provider, read-only here), `folder` the storage-backed folder, `packs` that
 * folder's packs, `imageLocations` the image lock's locations. Writes inside a
 * held location refuse EROFS. Package files are the installer's alone: they
 * change only while the install record names an install in progress, and refuse EROFS otherwise, so
 * the record's bytes identify the installed files (the resolvers' load set, node-worker
 * `module/resolve.ts`, relies on it). A packed package changes only by its pack.
 */
export function nodeModulesProvider({
  image,
  folder,
  packs,
  imageLocations,
  imageVersion,
  fsError,
  prefix,
  events,
  cacheBytes = NODE_MODULES_CACHE_BYTES,
}) {
  const full = (local) => (local === "/" ? prefix : prefix + local);
  const refuse = (code, ctx) => fsError(code, { syscall: ctx.syscall, reportPath: ctx.reportPath });
  const missing = (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR";
  /** Held locations. A fresh folder holds the image's whole tree. */
  let held = new Set(imageLocations);
  /** Packed locations: lock location -> pack name. */
  const packed = new Map();
  /** Lock location -> its pack's index, while that pack stands. */
  const indexes = new Map();
  /** Mount-local path -> the bytes read from its pack or the folder; least recently used first. */
  const contents = new Map();
  let contentBytes = 0;
  const recall = (path) => {
    const bytes = contents.get(path);
    if (bytes !== undefined) {
      contents.delete(path);
      contents.set(path, bytes);
    }
    return bytes;
  };
  const keep = (path, bytes) => {
    if (bytes.length > cacheBytes) return;
    contentBytes -= contents.get(path)?.length ?? 0;
    contents.delete(path);
    contents.set(path, bytes);
    contentBytes += bytes.length;
    for (const [old, kept] of contents) {
      if (contentBytes <= cacheBytes) break;
      contents.delete(old);
      contentBytes -= kept.length;
    }
  };
  /** Drops the bytes kept for `path` and everything under it. */
  const drop = (path) => {
    for (const [kept, bytes] of contents) {
      if (path === "/" || kept === path || kept.startsWith(`${path}/`)) {
        contents.delete(kept);
        contentBytes -= bytes.length;
      }
    }
  };
  /** Whether the install record names an install in progress. */
  let installing = false;
  const loaded = (async () => {
    for (const name of await packs.list({ syscall: "scandir", reportPath: full(PACKS) })) {
      const location = packLocation(name);
      if (location !== undefined) packed.set(location, name);
    }
    let bytes;
    try {
      bytes = await folder.readFile(
        { syscall: "open", reportPath: full(INSTALL_RECORD) },
        INSTALL_RECORD,
      );
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    // Another image's record, or one that does not parse (a torn write): the folder's state is
    // unknown, so nothing is held and the installer rewrites every location.
    held = recordHeld(bytes, imageVersion) ?? new Set();
    installing = recordInstalling(bytes);
  })();
  const ready = () => loaded;
  /** Whether lock location `location`, or one under it, is held. */
  const holds = (location) => {
    if (held.has(location)) return true;
    for (const entry of held) if (entry.startsWith(`${location}/`)) return true;
    return false;
  };
  /** Whether `place` is inside a package served from its pack. */
  const isPacked = (place) =>
    place.kind === "package" && !held.has(place.location) && packed.has(place.location);
  /** Packed locations, not held, whose package directory is `path` or under it. */
  const packedUnder = (path) =>
    [...packed.keys()].filter((location) => {
      if (held.has(location)) return false;
      const dir = packageDir(location);
      return path === "/" || dir === path || dir.startsWith(`${path}/`);
    });
  const isPacks = (path) => path === PACKS || path.startsWith(`${PACKS}/`);
  /** The lock location a directory entry named `name` in merge directory `place` stands for. */
  const childLocation = (place, name) =>
    place.kind === "scope" ? `${place.base}/${place.scope}/${name}` : `${place.base}/${name}`;
  const merged = (place) => place.kind === "modules" || place.kind === "scope";

  /** A stat of a pack's file or directory, or of a directory standing for packs under it. */
  function entry(path, isDir, size, mtime) {
    return {
      path,
      name: path === "/" ? "/" : path.slice(path.lastIndexOf("/") + 1),
      uid: `folder:node-modules:${path}`,
      isDir,
      isSymlink: false,
      size,
      modifiedMs: mtime,
      createdMs: mtime,
      accessedMs: mtime,
      changedMs: mtime,
    };
  }

  /** The index of packed `location`'s pack: its files' places and its directories' entries. */
  function indexOf(ctx, location) {
    packs.check(ctx);
    let index = indexes.get(location);
    if (index !== undefined) return index;
    const name = packed.get(location);
    index = packs.index(ctx, name).then((header) => {
      const files = new Map();
      const dirs = new Map([["", new Map()]]);
      let offset = header.dataOffset;
      for (const [path, size] of header.files) {
        files.set(path, { offset, size });
        offset += size;
        const parts = path.split("/");
        for (let at = 0; at < parts.length; at++) {
          const dir = parts.slice(0, at).join("/");
          if (!dirs.has(dir)) dirs.set(dir, new Map());
          dirs.get(dir).set(parts[at], at < parts.length - 1);
        }
      }
      return { name, files, dirs, mtime: header.mtime, size: offset };
    });
    indexes.set(location, index);
    index.catch(() => {
      if (indexes.get(location) === index) indexes.delete(location);
    });
    return index;
  }
  const relative = (location, path) =>
    path === packageDir(location) ? "" : path.slice(packageDir(location).length + 1);
  /** ENOTDIR when a parent of `rel` is a file of the pack, else ENOENT. */
  const absent = (index, rel) => {
    const parts = rel.split("/");
    for (let at = 1; at < parts.length; at++)
      if (index.files.has(parts.slice(0, at).join("/"))) return "ENOTDIR";
    return "ENOENT";
  };
  /** Forgets what was read from `location`'s pack. */
  function forget(location) {
    indexes.delete(location);
    drop(packageDir(location));
  }

  /**
   * Reads `length` bytes at `offset` of the pack `pending` indexes; undefined when that pack was
   * replaced or dropped meanwhile, since its offsets then name another pack's bytes or none.
   */
  async function readPack(ctx, location, pending, offset, length) {
    const { name } = await pending;
    try {
      const bytes = await packs.read(ctx, name, offset, length);
      return indexes.get(location) === pending ? bytes : undefined;
    } catch (error) {
      // The Worker answers in order, so a drop that beat this read has already been forgotten.
      if (indexes.get(location) !== pending) return undefined;
      throw error;
    }
  }

  /** The bytes of `path` in packed `location`; undefined when its pack changed while they were read. */
  async function packedBytes(ctx, location, path) {
    packs.check(ctx);
    const known = recall(path);
    if (known !== undefined) return known;
    const pending = indexOf(ctx, location);
    const index = await pending;
    const rel = relative(location, path);
    const file = index.files.get(rel);
    if (file === undefined) throw refuse(index.dirs.has(rel) ? "EISDIR" : absent(index, rel), ctx);
    const bytes = await readPack(ctx, location, pending, file.offset, file.size);
    if (bytes !== undefined) keep(path, bytes);
    return bytes;
  }

  /** The packed side, for paths inside a packed package; its bytes come from `packedBytes`. */
  const packSide = {
    async stat(ctx, path) {
      const { location } = packagePlace(path);
      const index = await indexOf(ctx, location);
      const rel = relative(location, path);
      if (index.dirs.has(rel)) return entry(path, true, 0, index.mtime);
      const file = index.files.get(rel);
      if (file === undefined) throw refuse(absent(index, rel), ctx);
      return entry(path, false, file.size, index.mtime);
    },
    async readdir(ctx, path) {
      const { location } = packagePlace(path);
      const index = await indexOf(ctx, location);
      const rel = relative(location, path);
      const children = index.dirs.get(rel);
      if (children === undefined)
        throw refuse(index.files.has(rel) ? "ENOTDIR" : absent(index, rel), ctx);
      const entries = [];
      for (const [name, isDir] of children) {
        const child = rel === "" ? name : `${rel}/${name}`;
        entries.push(
          entry(`${path}/${name}`, isDir, isDir ? 0 : index.files.get(child).size, index.mtime),
        );
      }
      return { entries, complete: true };
    },
  };
  const sideOf = (place) =>
    place.kind !== "package"
      ? folder
      : held.has(place.location)
        ? image
        : packed.has(place.location)
          ? packSide
          : folder;

  /** Stores pack `name`, written to `PACKS/<name>`: its location is served from it. */
  async function storePack(ctx, name, data) {
    const location = name.includes("/") ? undefined : packLocation(name);
    if (location === undefined) throw refuse("EINVAL", ctx);
    if (held.has(location) || !installing) throw refuse("EROFS", ctx);
    // Forgotten whether or not the write is acknowledged: a failed one may have moved into place.
    try {
      await packs.write(ctx, name, data);
      packed.set(location, name);
    } finally {
      forget(location);
    }
    events?.remove(full(packageDir(location)));
    events?.add(full(packageDir(location)));
  }

  async function dropPacks(ctx, locations) {
    for (const location of locations) {
      try {
        await packs.remove(ctx, packed.get(location));
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      } finally {
        forget(location);
      }
      packed.delete(location);
      events?.remove(full(packageDir(location)));
    }
  }

  /**
   * Before a change at `path`: a removal of a package or merge directory drops the packs it removes
   * (and returns whether it dropped any); any other change inside a packed package is refused.
   */
  async function beforeChange(ctx, path, removal = false, recursive = false) {
    const place = packagePlace(path);
    if (removal && (merged(place) || (place.kind === "package" && place.root))) {
      const doomed = packedUnder(path);
      if (doomed.length > 0 && !recursive) throw refuse("ENOTEMPTY", ctx);
      await dropPacks(ctx, doomed);
      return doomed.length > 0;
    }
    if (isPacked(place)) throw refuse("EROFS", ctx);
    return false;
  }

  /** `PACKS` itself, as a directory of the pack files. */
  const packFiles = {
    async stat(ctx, path) {
      if (path === PACKS) return entry(PACKS, true, 0, 0);
      const location = packLocation(path.slice(PACKS.length + 1));
      if (location === undefined || !packed.has(location)) throw refuse("ENOENT", ctx);
      const index = await indexOf(ctx, location);
      return entry(path, false, index.size, index.mtime);
    },
    async readdir(ctx, path) {
      if (path !== PACKS)
        throw refuse((await packFiles.stat(ctx, path)) ? "ENOTDIR" : "ENOENT", ctx);
      const entries = [];
      for (const name of packed.values())
        entries.push(await packFiles.stat(ctx, `${PACKS}/${name}`));
      return entries;
    },
    async readFile(ctx, path) {
      if (path === PACKS) throw refuse("EISDIR", ctx);
      for (;;) {
        const location = packLocation(path.slice(PACKS.length + 1));
        if (location === undefined || !packed.has(location)) throw refuse("ENOENT", ctx);
        const pending = indexOf(ctx, location);
        const bytes = await readPack(ctx, location, pending, 0, (await pending).size);
        if (bytes !== undefined) return bytes;
      }
    },
    async rm(ctx, path, opts) {
      if (!installing) throw refuse("EROFS", ctx);
      if (path === PACKS) {
        if (!opts.recursive) throw refuse("EPERM", ctx);
        await dropPacks(ctx, [...packed.keys()]);
        return;
      }
      const location = packLocation(path.slice(PACKS.length + 1));
      if (location === undefined || !packed.has(location)) {
        if (opts.force) return;
        throw refuse("ENOENT", ctx);
      }
      await dropPacks(ctx, [location]);
    },
  };

  async function listing(side, ctx, path) {
    try {
      return (await side.readdir(ctx, path)).entries;
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  /** A merge directory's entries: held image entries, the folder's others, and directories of packs. */
  async function mergedEntries(ctx, path, place) {
    const fromImage = (await listing(image, ctx, path)) ?? [];
    const fromFolder = await listing(folder, ctx, path);
    const entries = new Map();
    for (const entry of fromImage) {
      if (entry.name.startsWith(".")) continue;
      const location = childLocation(place, entry.name);
      const scope = place.kind === "modules" && entry.name.startsWith("@");
      if (scope ? holds(location) : held.has(location)) entries.set(entry.name, entry);
    }
    for (const entry of fromFolder ?? []) {
      const scope = place.kind === "modules" && entry.name.startsWith("@");
      if (
        entries.has(entry.name) ||
        (!scope && !entry.name.startsWith(".") && held.has(childLocation(place, entry.name)))
      )
        continue;
      entries.set(entry.name, entry);
    }
    for (const location of packedUnder(path)) {
      const name = packageDir(location)
        .slice(path === "/" ? 1 : path.length + 1)
        .split("/")[0];
      if (!entries.has(name))
        entries.set(name, entry(path === "/" ? `/${name}` : `${path}/${name}`, true, 0, 0));
    }
    if (path === "/" && packed.size > 0 && !entries.has(PACKS.slice(1)))
      entries.set(PACKS.slice(1), entry(PACKS, true, 0, 0));
    if (fromFolder === undefined && entries.size === 0) throw refuse("ENOENT", ctx);
    return [...entries.values()];
  }

  /** Whether `place` is a package root the folder lacks but packs under it stand for. */
  const standsFor = (error, place, path) =>
    missing(error) &&
    place.kind === "package" &&
    place.root &&
    sideOf(place) === folder &&
    packedUnder(path).length > 0;

  /** A package directory's entries: its side's, with `node_modules` when that merge directory exists. */
  async function packageEntries(ctx, path, place) {
    let own;
    try {
      own = (await sideOf(place).readdir(ctx, path)).entries;
    } catch (error) {
      if (!standsFor(error, place, path)) throw error;
      own = [];
    }
    const entries = own.filter((entry) => entry.name !== "node_modules");
    const nested = await stat(ctx, `${path}/node_modules`).catch((error) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (nested !== undefined) entries.push(nested);
    return entries;
  }

  async function stat(ctx, path) {
    await ready();
    if (isPacks(path)) return packFiles.stat(ctx, path);
    const place = packagePlace(path);
    if (!merged(place)) {
      try {
        return await sideOf(place).stat(ctx, path);
      } catch (error) {
        if (!standsFor(error, place, path)) throw error;
        return entry(path, true, 0, 0);
      }
    }
    try {
      return await folder.stat(ctx, path);
    } catch (error) {
      if (!missing(error)) throw error;
      const location = place.kind === "scope" ? `${place.base}/${place.scope}` : place.base;
      if (path !== "/" && holds(location)) return image.stat(ctx, path);
      if (packedUnder(path).length > 0) return entry(path, true, 0, 0);
      throw error;
    }
  }

  async function readdir(ctx, path, opts) {
    await ready();
    const place = packagePlace(path);
    const direct = isPacks(path)
      ? await packFiles.readdir(ctx, path)
      : place.kind === "record"
        ? (await folder.readdir(ctx, path)).entries
        : merged(place)
          ? await mergedEntries(ctx, path, place)
          : await packageEntries(ctx, path, place);
    if (opts?.recursive !== true) return { entries: direct, complete: true };
    const depth = opts.depth ?? Infinity;
    const entries = [...direct];
    if (depth > 1) {
      for (const entry of direct) {
        if (!entry.isDir) continue;
        const child = path === "/" ? `/${entry.name}` : `${path}/${entry.name}`;
        entries.push(...(await readdir(ctx, child, { recursive: true, depth: depth - 1 })).entries);
      }
    }
    return { entries, complete: true };
  }

  async function readFile(ctx, path) {
    await ready();
    if (isPacks(path)) return packFiles.readFile(ctx, path);
    for (;;) {
      const place = packagePlace(path);
      if (isPacked(place)) {
        const bytes = await packedBytes(ctx, place.location, path);
        if (bytes !== undefined) return bytes;
        continue;
      }
      const side = sideOf(place);
      if (side !== folder) return side.readFile(ctx, path);
      folder.check(ctx);
      const known = recall(path);
      if (known !== undefined) return known;
      const bytes = await folder.readFile(ctx, path);
      keep(path, bytes);
      return bytes;
    }
  }

  /**
   * Refuses a change at or under a held location, or to a merge directory holding one, and any
   * change but to a dot entry while no install runs.
   */
  function writable(ctx, path, removal = false) {
    const place = packagePlace(path);
    if (place.kind === "package" && held.has(place.location)) throw refuse("EROFS", ctx);
    if (!installing && place.kind !== "record") throw refuse("EROFS", ctx);
    if (removal && merged(place)) {
      const location = place.kind === "scope" ? `${place.base}/${place.scope}` : place.base;
      if (path === "/" || holds(location)) throw refuse("EROFS", ctx);
    }
    // A package not held whose nested `node_modules` holds image entries cannot be removed whole.
    if (removal && place.kind === "package" && place.root && holds(place.location))
      throw refuse("EROFS", ctx);
  }

  /** Adopts a written or removed install record; locations that change sides are reported moved. */
  function adopt(next) {
    const before = held;
    held = next;
    for (const location of new Set([...before, ...next])) {
      if (before.has(location) === next.has(location)) continue;
      const path = full(`/${location.slice("node_modules/".length)}`);
      events?.remove(path);
      events?.add(path);
    }
  }

  return {
    name: "karst-node-modules",
    stat,
    readdir,
    readFile,
    async readRange(ctx, path, offset, length) {
      await ready();
      const side = sideOf(packagePlace(path));
      if (!isPacks(path) && side === image && image.readRange !== undefined)
        return image.readRange(ctx, path, offset, length);
      return (await readFile(ctx, path)).subarray(offset, offset + length);
    },
    async writeFile(ctx, path, data, mode) {
      await ready();
      if (isPacks(path)) {
        if (path === PACKS) throw refuse("EISDIR", ctx);
        return storePack(ctx, path.slice(PACKS.length + 1), data);
      }
      writable(ctx, path);
      await beforeChange(ctx, path);
      const next = path === INSTALL_RECORD ? recordHeld(data, imageVersion) : undefined;
      if (path === INSTALL_RECORD && (next === undefined || next === null))
        throw refuse("EINVAL", ctx);
      // Dropped after the write, failed or not: a failed one may have written part of it.
      try {
        await folder.writeFile(ctx, path, data, mode);
      } finally {
        drop(path);
      }
      if (path !== INSTALL_RECORD) return;
      installing = recordInstalling(data);
      adopt(next);
    },
    async mkdir(ctx, path, opts) {
      await ready();
      // `mkdir -p` of a directory that is there changes nothing, installing or not.
      if (!installing && opts.recursive && packagePlace(path).kind !== "record" && !isPacks(path)) {
        const at = await stat(ctx, path).catch((error) => {
          if (missing(error)) return undefined;
          throw error;
        });
        if (at?.isDir) return undefined;
      }
      if (isPacks(path)) {
        if (path === PACKS && opts.recursive) return undefined;
        throw refuse(path === PACKS ? "EEXIST" : "EPERM", ctx);
      }
      writable(ctx, path);
      const place = packagePlace(path);
      if (isPacked(place)) {
        const at = await packSide.stat(ctx, path).catch((error) => {
          if (missing(error)) return undefined;
          throw error;
        });
        if (at?.isDir && opts.recursive) return undefined;
        if (at !== undefined) throw refuse("EEXIST", ctx);
      }
      await beforeChange(ctx, path);
      return folder.mkdir(ctx, path, opts);
    },
    async rm(ctx, path, opts) {
      await ready();
      if (isPacks(path)) return packFiles.rm(ctx, path, opts);
      writable(ctx, path, true);
      const dropped = await beforeChange(ctx, path, true, opts.recursive);
      try {
        await folder.rm(ctx, path, dropped ? { ...opts, force: true } : opts);
      } finally {
        drop(path);
      }
      if (path === INSTALL_RECORD) {
        installing = false;
        adopt(new Set(imageLocations));
      }
    },
    async rename(ctx, from, to) {
      await ready();
      if (isPacks(from) || isPacks(to)) throw refuse("EPERM", ctx);
      writable(ctx, from, true);
      writable(ctx, to, true);
      if (from === INSTALL_RECORD || to === INSTALL_RECORD) throw refuse("EINVAL", ctx);
      for (const path of [from, to]) {
        const place = packagePlace(path);
        if (isPacked(place) || packedUnder(path).length > 0) throw refuse("EROFS", ctx);
      }
      try {
        return await folder.rename(ctx, from, to);
      } finally {
        drop(from);
        drop(to);
      }
    },
    async utimes(ctx, path, atimeMs, mtimeMs) {
      await ready();
      if (isPacks(path)) throw refuse("EPERM", ctx);
      writable(ctx, path);
      await beforeChange(ctx, path);
      return folder.utimes(ctx, path, atimeMs, mtimeMs);
    },
  };
}
