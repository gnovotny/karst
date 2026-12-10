// Per-realm sandbox initialization before browser-node executes the original target.
// Mounted as /.browser-runtime/boot.cjs beside boot.json by the supervisor.
"use strict";
const { existsSync, readFileSync, statSync } = require("fs");
const { dirname, join } = require("path");

const RUNTIME = "/runtime/";
/** The project; the image lowers modules of its `starter/` copy for it (`src/lowering.ts`). */
const WORKSPACE = "/workspace/";
const STARTER = "starter/";
const config = JSON.parse(readFileSync(join(__dirname, "boot.json"), "utf8"));
const MODULE_BASE = config.moduleBase;
const manifest = JSON.parse(readFileSync("/runtime/browser/lowered.json", "utf8"));
const lowered = new Set(manifest.modules);
/** Image CommonJS files the build lexed: path -> offsets of their dynamic imports' `import` keywords. */
const dynamicImports = new Map(Object.entries(manifest.dynamicImports));
/** Image trees the build verified as byte-identical copies of lowered ones: copy prefix -> original prefix. */
const copies = Object.entries(manifest.copies ?? {});
/** The lowered tree's ES modules (the rest of `lowered` are CommonJS facades). */
const esModules = new Set(manifestField("esModules"));
/** Lowered ES module -> the lowered ES modules its static imports name. */
const staticImports = manifestField("staticImports");
/** Lowered ES module -> the lowered ES modules its literal dynamic imports name. */
const dynamicImportTargets = manifestField("dynamicImportTargets");
/** Lowered tree prefixes lowered in place: the lowered text is the file at the module's own path. */
const inPlace = manifestField("inPlace");
const importModule = (url) => import(new URL(url, location.href).href);
/**
 * A module written at runtime: this CommonJS module's `import()` of a `file:` URL is
 * browser-node's, so browser-node's own module system loads and parses it as any program.
 */
const runtimeImport = (href) => import(href);

/**
 * browser-node's event loop does not count a pending native import, a port or `Atomics.waitAsync`
 * as live work, so a process whose only outstanding work is one of those would exit. A timer holds
 * it until the promise settles.
 */
function pending(promise) {
  const hold = setInterval(() => {}, 1 << 30);
  return promise.finally(() => clearInterval(hold));
}

/** A field the image build always writes into the manifest; a manifest without it is refused, coded. */
function manifestField(key) {
  if (!Object.hasOwn(manifest, key)) throw refuse("image-manifest-field", key);
  return manifest[key];
}

function refuse(reason, subject) {
  const params = { component: "browser-node-layer", reason, subject };
  return Object.assign(
    new Error(
      "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide " +
        reason +
        " " +
        subject,
    ),
    {
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      fault: "system",
      params,
      repair: { id: "report-system-fault", params },
      metadata: { fault: "system", params, repair: { id: "report-system-fault", params } },
    },
  );
}

function fileUrl(specifier, parentUrl) {
  if (/^(?:\.{0,2}\/|file:)/u.test(specifier)) return new URL(specifier, parentUrl);
  return undefined;
}

/** Holds the event loop until the returned release is called. */
function holdLoop() {
  const hold = setInterval(() => {}, 1 << 30);
  return () => clearInterval(hold);
}

/** `node-modules.js`'s install record; a folder without one holds the image's tree. */
const INSTALL_RECORD = WORKSPACE + "node_modules/.karst-install.json";
const IMAGE_VERSION = config.imageVersion;
/** The held locations of the record last read, by its size and time; parsed once per change. */
let heldRecord;

/** The held locations now: all (null) without a record, none for another image or an unreadable record. */
function heldLocations() {
  let stat;
  try {
    stat = statSync(INSTALL_RECORD);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  if (heldRecord?.mtimeMs === stat.mtimeMs && heldRecord.size === stat.size) return heldRecord.held;
  let held;
  try {
    const record = JSON.parse(readFileSync(INSTALL_RECORD, "utf8"));
    held =
      record.image === IMAGE_VERSION && Array.isArray(record.held)
        ? new Set(record.held)
        : new Set();
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    // A record that does not parse holds nothing, as the page's mount treats it.
    if (!(error instanceof SyntaxError)) throw error;
    held = new Set();
  }
  heldRecord = { mtimeMs: stat.mtimeMs, size: stat.size, held };
  return held;
}

/** The lock location (`node_modules/a/node_modules/b`) of the package holding a `node_modules/` path. */
function packageLocation(relative) {
  const parts = relative.split("/");
  let location;
  for (let index = 0; parts[index] === "node_modules" && index + 1 < parts.length;) {
    const width = parts[index + 1].startsWith("@") ? 2 : 1;
    location = parts.slice(0, index + 1 + width).join("/");
    index += 1 + width;
  }
  return location;
}

/**
 * Whether the image's file at `/workspace/` path `path` is the one there: outside
 * `node_modules`, always; inside, when its package's lock location is held (a package installed or replaced at runtime is not the image's). A fresh folder has no record
 * and holds the image's tree.
 */
function imageHolds(path) {
  const relative = path.slice(WORKSPACE.length);
  if (!relative.startsWith("node_modules/")) return true;
  const held = heldLocations();
  return held === null || held.has(packageLocation(relative));
}

/**
 * The lowered tree's path for a `/runtime/` or `/workspace/` path, or undefined when the image has
 * none. A `/runtime/starter/` path has none: its lowered copy names `/workspace` as its location.
 * A `/workspace/node_modules/` file has one only while the image holds its package (`imageHolds`).
 */
function loweredPath(path) {
  let relative;
  if (path.startsWith(WORKSPACE)) relative = STARTER + path.slice(WORKSPACE.length);
  else if (path.startsWith(RUNTIME) && !path.startsWith(RUNTIME + STARTER))
    relative = path.slice(RUNTIME.length);
  else return undefined;
  if (!lowered.has(relative) || (path.startsWith(WORKSPACE) && !imageHolds(path))) return undefined;
  return relative;
}

/** The lowered module URL for a `/runtime/` or `/workspace/` path (`loweredPath`), or undefined. */
function loweredUrl(path) {
  const relative = loweredPath(path);
  return relative === undefined ? undefined : moduleUrl(relative);
}

function isInPlace(relative) {
  return inPlace.some((prefix) => relative.startsWith(prefix));
}

/** The module URL of lowered tree path `relative`: its own path when in place, else its twin under `browser/`. */
function moduleUrl(relative) {
  return MODULE_BASE + (isInPlace(relative) ? "" : "browser/") + relative;
}

/** The guest path of a lowered tree path. */
function guestPath(relative) {
  return relative.startsWith(STARTER)
    ? WORKSPACE + relative.slice(STARTER.length)
    : RUNTIME + relative;
}

/** The absolute URL of lowered tree path `relative`. */
function loweredHref(relative) {
  return new URL(moduleUrl(relative), location.href).href;
}

/** Lowered modules this Worker started (`startLowered`): tree path -> its URL and its static graph. */
const started = new Map();
/** Every lowered module a started one may have loaded: its static graph, and through literal dynamic imports. */
const reachable = new Set();

/**
 * Records that this Worker starts the lowered module `relative`. Refused, coded, when a module it
 * may load is a file browser-node already loaded from its bytes: that file would run twice.
 */
function startLowered(relative) {
  if (started.has(relative)) return;
  const loader = require("browser-node/loader");
  const reached = new Set();
  const queue = [relative];
  while (queue.length > 0) {
    const next = queue.pop();
    if (reachable.has(next) || reached.has(next)) continue;
    if (loader.loadedFromBytes(guestPath(next)))
      throw refuse("second-module-instance", guestPath(next));
    reached.add(next);
    queue.push(...(staticImports[next] ?? []), ...(dynamicImportTargets[next] ?? []));
  }
  for (const next of reached) reachable.add(next);
  const graph = new Set();
  for (const pending = [relative]; pending.length > 0;) {
    const next = pending.pop();
    if (graph.has(next)) continue;
    graph.add(next);
    pending.push(...(staticImports[next] ?? []));
  }
  started.set(relative, { href: loweredHref(relative), graph });
}

/** The layer's mount of the image's starter `node_modules` for the late packs (`supervisor.js`). */
const LATE_STARTER = join(__dirname, "late-starter") + "/";

/**
 * Whether the file at `path` holds the text of a module lowered in place: the release's module
 * under `/runtime/`, or a copy of it (`copies`) in the image's starter tree, under `/runtime/`, at
 * `/workspace/` while the image holds its package (`imageHolds`), or under the late-starter mount.
 */
function holdsInPlace(path) {
  let relative;
  if (path.startsWith(RUNTIME)) relative = path.slice(RUNTIME.length);
  else if (path.startsWith(WORKSPACE)) relative = STARTER + path.slice(WORKSPACE.length);
  else if (path.startsWith(LATE_STARTER)) relative = STARTER + path.slice(LATE_STARTER.length);
  else return false;
  const copy = copies.find(([prefix]) => relative.startsWith(prefix));
  if (copy !== undefined) relative = copy[1] + relative.slice(copy[0].length);
  if (!esModules.has(relative) || !isInPlace(relative)) return false;
  return !path.startsWith(WORKSPACE) || imageHolds(path);
}

/**
 * browser-node's instance check (`setInstanceCheck`), for a file it is about to load from its bytes.
 * `reusable` (a hooked import of the file as itself): its lowered copy, when the copy ran: it is in
 * the static graph of a started module whose import settled (`evaluated`), and is reused, as node
 * reuses a module loaded before a hook. A copy the Worker may have loaded otherwise (the graph of a
 * start still loading, or reached only through a dynamic import that may not have run) is refused,
 * coded. A file holding an in-place module's lowered text (`holdsInPlace`) is refused, coded: its
 * bytes are not the module's original. Undefined otherwise: the file loads from its bytes.
 */
function loweredInstance(path, reusable) {
  const relative = reusable ? loweredPath(path) : undefined;
  if (relative !== undefined && esModules.has(relative)) {
    const loader = require("browser-node/loader");
    for (const start of started.values()) {
      if (start.graph.has(relative) && loader.evaluated(start.href)) return loweredHref(relative);
    }
    if (reachable.has(relative)) throw refuse("second-module-instance", path);
  }
  if (holdsInPlace(path)) throw refuse("lowered-in-place", path);
  return undefined;
}

/**
 * The build's dynamic-import offsets for the file at `path` while it holds the image's bytes: any
 * listed `/runtime/` file, and a listed `/workspace/node_modules/` file while the image holds its
 * package (`imageHolds`). Project files outside `node_modules` are the project's to edit, so they are
 * never vouched for. browser-node renames the `import` keywords at those offsets without lexing the
 * CommonJS source; undefined lets it lex.
 */
function dynamicImportOffsets(path) {
  if (path.startsWith(RUNTIME)) return dynamicImports.get(path.slice(RUNTIME.length));
  if (!path.startsWith(WORKSPACE + "node_modules/")) return undefined;
  const offsets = dynamicImports.get(STARTER + path.slice(WORKSPACE.length));
  return offsets !== undefined && imageHolds(path) ? offsets : undefined;
}

/**
 * The lowered URL a process entry starts on: its own lowered copy, else, for a `/workspace/` file of
 * a copy of lowered image files (`copies`: the starter's installed `karst` is the image's release)
 * while the image holds its package, the original's. Entries only: a runtime-written module that
 * imports such a file keeps loading its bytes (`sharedImageUrl`).
 */
function entryUrl(path) {
  const relative = entryPath(path);
  return relative === undefined ? undefined : moduleUrl(relative);
}

/** `entryUrl`'s lowered tree path. */
function entryPath(path) {
  const own = loweredPath(path);
  if (own !== undefined || !path.startsWith(WORKSPACE)) return own;
  const relative = STARTER + path.slice(WORKSPACE.length);
  const copy = copies.find(([prefix]) => relative.startsWith(prefix));
  if (copy === undefined) return undefined;
  const original = copy[1] + relative.slice(copy[0].length);
  return lowered.has(original) && imageHolds(path) ? original : undefined;
}

/**
 * The lowered URL runtime-written modules load for an image file, so they share the image's
 * instances (the image identity rule). Only `/runtime/` is fixed. A `/workspace/` file the image
 * lowered from its starter (Pi's bundle) may have changed since, so its lowered copy is not
 * offered; loading its current bytes would make a second instance of a module the image already
 * runs, so that is refused instead. Other `/workspace/` files load from their current bytes.
 * browser-node asks only while no hook is registered; each lowered module it hands out is started
 * (`startLowered`).
 */
function sharedImageUrl(path) {
  const relative = loweredPath(path);
  if (relative === undefined) return undefined;
  if (!path.startsWith(RUNTIME)) throw refuse("second-module-instance", path);
  startLowered(relative);
  return loweredHref(relative);
}

/** The target an `imports` map gives `specifier`: exact key, else the longest matching `*` pattern. */
function importsTarget(imports, specifier) {
  if (Object.hasOwn(imports, specifier) && !specifier.includes("*")) return imports[specifier];
  let best;
  for (const key of Object.keys(imports)) {
    const star = key.indexOf("*");
    if (star < 0 || key.indexOf("*", star + 1) >= 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (
      specifier.length >= key.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      (best === undefined || prefix.length > best.slice(0, best.indexOf("*")).length)
    )
      best = key;
  }
  return best === undefined ? undefined : imports[best];
}

/**
 * `import.meta.resolve` of a package's own `#…` import. `require.resolve` names the file only for
 * a plain string target: a conditional (or fallback array) target would select `require`
 * conditions where Node's ESM resolution selects `import` ones, so it is refused.
 */
function resolvePackageImport(specifier, parentUrl) {
  const parent = require("url").fileURLToPath(parentUrl);
  for (let dir = dirname(parent); ; dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const imports = JSON.parse(readFileSync(manifest, "utf8")).imports;
      const target =
        imports !== null && typeof imports === "object"
          ? importsTarget(imports, specifier)
          : undefined;
      if (target !== undefined && typeof target !== "string")
        throw refuse("conditional-package-import", specifier);
      break;
    }
    if (dir === "/") break;
  }
  return require("url").pathToFileURL(require("module").createRequire(parent).resolve(specifier))
    .href;
}

function isBuiltin(specifier) {
  return specifier.startsWith("node:") || require("module").builtinModules.includes(specifier);
}

/**
 * A builtin's module namespace as `import()` yields it: its exports, and the module as `default`,
 * from browser-node's native loader, which refuses one it lacks with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
 */
function builtinNamespace(specifier) {
  const { default: module } = globalThis.__browserNodeLoader.builtin(specifier);
  const namespace = Object.create(null);
  for (const key of Object.keys(module)) namespace[key] = module[key];
  namespace.default = module;
  Object.defineProperty(namespace, Symbol.toStringTag, { value: "Module" });
  return Object.freeze(namespace);
}

const layer = {
  require(path) {
    return require(path);
  },
  import(specifier, parentUrl) {
    // A computed `import("node:fs")` (Pi's bundle has them) yields the builtin's namespace.
    if (isBuiltin(String(specifier)))
      return Promise.resolve().then(() => builtinNamespace(String(specifier)));
    const url = fileUrl(String(specifier), parentUrl);
    if (url === undefined || url.protocol !== "file:")
      return Promise.reject(refuse("unmapped-dynamic-import", String(specifier)));
    // With a hook registered, browser-node loads the file through the hooks (native.ts).
    const target =
      require("browser-node/loader").hooksActive() || url.search !== "" || url.hash !== ""
        ? undefined
        : loweredPath(decodeURIComponent(url.pathname));
    if (target === undefined) return pending(runtimeImport(url.href));
    try {
      startLowered(target);
    } catch (error) {
      return Promise.reject(error);
    }
    return pending(importModule(loweredHref(target)));
  },
  pending,
  resolve(specifier, parentUrl) {
    const url = fileUrl(String(specifier), parentUrl);
    if (url !== undefined) return url.href;
    // A package's own `#…` imports (the release's `#drizzle-orm`).
    if (String(specifier).startsWith("#"))
      return resolvePackageImport(String(specifier), parentUrl);
    throw refuse("unmapped-dynamic-import", String(specifier));
  },
};

// browser-sqlite copies storage onto navigator; an own writable value permits that copy.
Object.defineProperty(navigator, "storage", {
  value: navigator.storage,
  writable: true,
  configurable: true,
});

/** The image identity rules, exported for their test (`harness/test/boot-identity.test.ts`). */
exports.loweredUrl = loweredUrl;
exports.entryUrl = entryUrl;
exports.dynamicImportOffsets = dynamicImportOffsets;
exports.sharedImageUrl = sharedImageUrl;
exports.loweredInstance = loweredInstance;

exports.initialize = async function initialize({ identity, data, target: entry, module }) {
  require("browser-node/loader").setRedirect(sharedImageUrl);
  require("browser-node/loader").setInstanceCheck(loweredInstance);
  require("browser-node/loader").setDynamicImportOffsets(dynamicImportOffsets);
  // One module graph (fetch.js imports the other two): fetched together, not one after another.
  // None reads the installed fetch classes while it evaluates.
  const [fetchClasses, { createBrokerClient }, runtimeFetch] = await Promise.all([
    importModule(config.fetchClasses),
    importModule(config.runtimeProtocol),
    importModule(config.runtimeFetch),
  ]);
  fetchClasses.installFetchClasses();
  const broker = createBrokerClient(process.getBuiltinModule("browser-node/channel"));
  const relayFetch = runtimeFetch.installRuntimeFetch({
    broker,
    hold: holdLoop,
    relay: data.relay === true,
  });
  globalThis.__browserRuntime = Object.freeze({
    ...layer,
    broker,
    // Every non-loopback request over the guest network relay (`agent.networkRelay`); refuses without one.
    relayFetch,
    process: Object.freeze({
      pid: identity.pid,
      ppid: identity.ppid,
      startTime: identity.startTime,
      channels: data.channels,
      pidCounter: identity.pidCounter,
    }),
  });
  // Preload may install Node module hooks; choose the target only afterwards. It runs in the
  // service process and in its authoring thread (`worker` boundary mode).
  if (
    config.rootPreload !== undefined &&
    identity.pid === 1 &&
    (identity.kind === "process" || String(entry).endsWith("/karst/dist/authoring-worker.js"))
  )
    require(config.rootPreload);
  if (typeof entry !== "string" || !entry.startsWith("/"))
    throw refuse("unmapped-entry", String(entry));
  if (entry === join(__dirname, "agent-driver.cjs")) return { target: entry, module: "cjs" };
  // With a hook registered (a preload's), browser-node loads the entry through the hooks (native.ts).
  const loweredTarget =
    require("browser-node/loader").hooksActive() || /[?#]/u.test(entry)
      ? undefined
      : entryPath(entry);
  if (loweredTarget === undefined) return { target: entry, module };
  startLowered(loweredTarget);
  return { target: loweredHref(loweredTarget), module: "esm" };
};
