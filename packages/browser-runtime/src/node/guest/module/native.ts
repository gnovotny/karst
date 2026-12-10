// The native loader: every ES module this Worker
// runs is loaded by the browser from a URL, never compiled from rewritten source. Its host sends
// `moduleBase`, a thread key and `builtinBase` in `ctl.init` (`moduleRoute()`).
//
// `importModule(specifier, parentUrl)` serves the entry import (`esmImport`), a CommonJS module's
// `import()` (`esmImportFrom`) and a lowered module's `import()`. It resolves through the Worker's
// `registerHooks` chain down to esm.ts's `defaultResolve`, and hands out one URL per resolved URL,
// fixed for the Worker's life (a file never changes URL in a Worker; the browser's module map is
// the only module cache):
// - `node:x`: the image's shim for the builtin, `<builtinBase><x>.js`. The shim takes the
//   builtin from this loader (`builtin`), so it works in any native Worker of that image;
// - a file the host has a lowered copy of (`redirectedUrl`): that copy (the image identity rule;
//   the host refuses a second instance of a lowered `/workspace` file there). Offered while no hook
//   is registered, for a URL without a query or fragment, and for an ES module by its metadata or,
//   with none, by its syntax. While a hook is registered the file loads through the route below, so
//   the hooks govern its imports, unless the host's lowered copy of it is already in this Worker
//   (`loweredInstance`): a copy known to have been evaluated is reused, as node reuses a module
//   loaded before the hook; one that may or may not have been loaded is refused by the host
//   (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `second-module-instance`), never served as a second instance;
// - any other `file:` URL: this thread's module route, after the host's check of every load from
//   bytes (`loweredInstance`), which refuses a file holding a module lowered in place (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE
//   `lowered-in-place`), whatever the URL's query, fragment or hooks: its bytes are lowered text,
//   not the module's original. The route is
//   `<moduleBase><thread>/<esm|cjs|json>/<path><query>`, the kind from the loaded format. A fragment
//   rides in the query (`?%23frag`), since a request has none;
// - an http(s), blob or data URL: itself, loaded by the browser.
//
// A route URL is handed out only for a module that loaded: its source through the hooks' `load`
// chain and, for an ES module, es-module-lexer's imports, or, for CommonJS, its export names. A
// module that fails to load, a target of its bare `export * from` that fails, and a specifier that
// does not resolve fail the import that asked for them: a dynamic import rejects with the original
// coded error, and a static import is pointed at an error module that throws it when evaluated and
// exports the names that import binds, at `<thread>/error/<id>`. A failed module stays failed
// for the Worker's life, as in node's module map.
//
// The image Service Worker relays a route request to this Worker (`ctl.lower`), which answers it
// from that preparation: for an ES module, the source with its static specifiers resolved (the
// importer as parent), its dynamic `import` keywords and `import.meta` replaced (lower.ts
// `runtimeRules`); for CommonJS, a facade over the module's `require.cache` record; for JSON, the JSON.

import { parse as lexModule } from "es-module-lexer/js";
import { parse as lexCommonJs } from "cjs-module-lexer";

import type { LowerKind, LowerRequest } from "../../shared/wire/control";
import internalModules from "../builtins";
import * as keepalive from "../keepalive";
import { nodeBuiltinName, unknownBuiltin } from "../builtins/builtin-names";
import { createRequire, loadCjs } from "./cjs";
import { nativeImport, nativeImportJson } from "./compile";
import { checkAttributeType, defaultLoad, defaultResolve, importAttributes } from "./esm";
import {
  hooksActive,
  IMPORT_CONDITIONS,
  runLoad,
  runResolve,
  sourceText,
  unknownFormat,
  type ResolveResult,
} from "./hooks";
import {
  commonJsFacade,
  errorModule,
  importedNames,
  isStarReexport,
  blankHashbang,
  lowerRuntimeModule,
  runtimeCommonJsLoad,
  withSourceUrl,
  type ImportAttributes,
  type RuntimeTarget,
} from "./lower";
import { moduleRoute, setLowerHandler, type LowerAnswer } from "./lower-handler";
import {
  BROWSER_URL,
  layerRefusal,
  loweredInstance,
  markEvaluated,
  markLoadedFromBytes,
  redirectedUrl,
} from "./redirect";
import {
  formatBySyntax,
  isRuntimeOnlyModule,
  readFileText,
  resolveSource,
  stripShebang,
} from "./resolve";

/** A module's source, through the hooks' `load` chain, and its format. */
interface Loaded {
  readonly format: string;
  readonly text: string;
}

/** A loaded module, ready to serve. */
interface Prepared extends Loaded {
  readonly format: "module" | "commonjs" | "json";
  /** An ES module's imports, as es-module-lexer gives them. */
  readonly imports?: ReturnType<typeof lexModule>[0];
  /** An ES module's bare star re-export targets, resolved while preparing it (`starKey`). */
  readonly stars?: ReadonlyMap<string, ResolveResult>;
  /** A CommonJS module's export names. */
  readonly names?: ReadonlySet<string>;
}

/** A file module this Worker handed out a route URL for. */
interface ModuleRecord {
  readonly resolvedUrl: string;
  /** The file, without the URL's query or fragment. */
  readonly path: string;
  readonly kind: LowerKind;
  /** The format and attributes `resolve` named, for a later load. */
  readonly resolveFormat: string | null | undefined;
  readonly importAttributes: Record<string, string>;
  /** The hand-out's preparation, taken by the first request; a later request prepares again. */
  prepared?: Prepared;
  /** CommonJS source served as a facade, for the facade's `cjs` call; dropped once evaluated. */
  commonJsSource?: string;
}

/** What an import of a resolved URL gets: its URL and its format (undefined: the browser decides), or its failure. */
type HandOut =
  | { readonly href: string; readonly format: string | null | undefined }
  | { readonly error: unknown };

const JAVASCRIPT = "text/javascript; charset=utf-8";

/** `<moduleBase><thread>/`. */
let routeBase = "";
/** The directory of the image's builtin shims. */
let builtinBase = "";
/** Resolved URL to what its imports get. */
const handedOut = new Map<string, HandOut>();
/** Resolved URLs being prepared: a star re-export cycle back to one of them is not followed. */
const preparing = new Set<string>();
/** Route records by request (`requestKey`) and by resolved URL. */
const byRequest = new Map<string, ModuleRecord>();
const byResolved = new Map<string, ModuleRecord>();
/** Error modules' errors and the names they export, by id. */
const errors: { readonly error: unknown; readonly names: readonly string[] }[] = [];
const metaObjects = new Map<string, object>();
const importers = new Map<string, (specifier: unknown, options?: unknown) => Promise<unknown>>();
/** The entry's resolved URL: `import.meta.main` is true only in that module. */
let mainUrl: string | undefined;

function codedError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** From `ctl.init`, after `setModuleRoute`: installs the loader's global and its lowering handler. */
export function enableNativeModules(): void {
  const route = moduleRoute();
  routeBase = `${route.moduleBase}${route.thread}/`;
  builtinBase = route.builtinBase;
  setLowerHandler(lower);
  Object.defineProperty(globalThis, "__browserNodeLoader", {
    value: Object.freeze({ importer, metas, cjs, error, builtin }),
    enumerable: false,
    writable: false,
    configurable: false,
  });
}

/**
 * `import(specifier, options)` from the module at `parentUrl` (undefined: the working directory).
 * Never throws synchronously, and holds the event loop until it settles, as node's pending load does.
 */
export function importModule(
  specifier: unknown,
  parentUrl: string | undefined,
  options?: unknown,
): Promise<unknown> {
  const release = keepalive.refOperation();
  return new Promise<unknown>((resolve) => {
    // ToString, as node's: a Symbol rejects.
    const id = `${specifier as string}`;
    const type = importAttributes(options).type;
    // oxlint-disable-next-line typescript/no-base-to-string -- ToString of the attribute, as node's
    const resolved = resolveImport(id, parentUrl, type === undefined ? {} : { type: String(type) });
    const { href } = attributeChecked(type, resolved);
    resolve(type === "json" ? nativeImportJson(href) : evaluate(href));
  }).finally(release);
}

/**
 * The process entry (`esmImport`). Its module is the one whose `import.meta.main` is true. An entry
 * that is CommonJS is required directly, as node's ESM loader runs a CommonJS entry, and its
 * namespace is `module.exports` as `default` and each own key.
 */
export function importEntry(target: string): Promise<unknown> {
  const release = keepalive.refOperation();
  return new Promise<unknown>((resolve) => {
    if (BROWSER_URL.test(target)) {
      resolve(evaluate(target));
      return;
    }
    const resolved = resolveImport(target, undefined, {});
    mainUrl ??= resolved.url;
    const { href, format } = attributeChecked(undefined, resolved);
    const record = byResolved.get(resolved.url);
    if (format === "commonjs" && record !== undefined) {
      const exports = commonJsExports(record);
      const namespace: Record<string, unknown> = Object.create(null);
      if (exports !== null && (typeof exports === "object" || typeof exports === "function"))
        for (const key of Object.keys(exports))
          namespace[key] = (exports as Record<string, unknown>)[key];
      namespace.default = exports;
      resolve(namespace);
      return;
    }
    resolve(evaluate(href));
  }).finally(release);
}

/** The namespace of the module at `href`; an import that settles marks its graph evaluated (`markEvaluated`). */
function evaluate(href: string): Promise<unknown> {
  return nativeImport(href).then((namespace) => {
    if (BROWSER_URL.test(href)) markEvaluated(href);
    return namespace;
  });
}

/** Runs the hooks' `resolve` chain (not for a module of this runtime, as node never shows them one). */
function resolveImport(
  specifier: string,
  parentUrl: string | undefined,
  attributes: Record<string, string>,
): ResolveResult {
  const context = {
    conditions: [...IMPORT_CONDITIONS],
    importAttributes: attributes,
    parentURL: parentUrl,
  };
  return isRuntimeOnlyModule(specifier)
    ? defaultResolve(specifier, context)
    : runResolve(specifier, context, defaultResolve);
}

/**
 * `resolved` handed out for an import asking `type`, with node's attribute checks against the
 * module's format: an unsupported type before loading it, the rest once its format is known (a
 * browser URL whose format `resolve` left open is checked by the browser).
 */
function attributeChecked(
  type: unknown,
  resolved: ResolveResult,
): { href: string; format: string | null | undefined } {
  if (type !== undefined && type !== "json") checkAttributeType(type, resolved.url, false);
  const out = handOut(resolved);
  if (out.format != null) checkAttributeType(type, resolved.url, out.format === "json");
  return out;
}

/** What imports of `resolved` get, fixed at its first use (see the top of this file); a failure throws. */
function handOut(resolved: ResolveResult): { href: string; format: string | null | undefined } {
  const url = resolved.url;
  if (BROWSER_URL.test(url)) return { href: url, format: resolved.format };
  let known = handedOut.get(url);
  if (known === undefined) {
    try {
      if (url.startsWith("node:")) known = { href: builtinUrl(url, resolved), format: "builtin" };
      else if (url.startsWith("file:")) known = fileHandOut(url, resolved);
      else
        throw codedError(
          "ERR_UNSUPPORTED_ESM_URL_SCHEME",
          `Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. Received protocol '${new URL(url).protocol}'`,
        );
    } catch (error) {
      known = { error };
    }
    handedOut.set(url, known);
  }
  if ("error" in known) throw known.error;
  return known;
}

/** The image's shim for builtin `url`. */
function builtinUrl(url: string, resolved: ResolveResult): string {
  const name = nodeBuiltinName(url);
  if (name === undefined) {
    if (isRuntimeOnlyModule(url))
      throw codedError(
        "ERR_BROWSER_NODE_MODULE_BUILTIN",
        `${url} is a module of browser-node's CommonJS runtime only, with no ES module`,
      );
    throw unknownBuiltin(url);
  }
  // node's ESM loader offers a builtin to the `load` chain too; browser-node serves it only as itself.
  if (hooksActive()) {
    const loaded = runLoad(
      url,
      {
        conditions: [...IMPORT_CONDITIONS],
        format: resolved.format,
        importAttributes: resolved.importAttributes ?? {},
      },
      defaultLoad,
    );
    if (loaded.format !== "builtin")
      throw codedError(
        "ERR_BROWSER_NODE_MODULE_BUILTIN",
        `a load hook answered ${url} with format ${String(loaded.format)}; browser-node loads a builtin only as format builtin`,
      );
  }
  return new URL(`${name}.js`, builtinBase).href;
}

const requestKey = (kind: string, path: string, query: string) => `${kind}\0${path}\0${query}`;
const kindOf = (format: Prepared["format"]): LowerKind =>
  format === "json" ? "json" : format === "commonjs" ? "cjs" : "esm";

/** A file's hand-out: the host's lowered copy, or a route URL for the module once it loaded. */
function fileHandOut(url: string, resolved: ResolveResult): HandOut {
  const parsed = new URL(url);
  const path = internalModules.url.fileURLToPath(parsed);
  const format = resolved.format;
  const attributes = resolved.importAttributes ?? {};
  // The image's identity rule concerns a file as itself: a query or fragment makes another module.
  const plain =
    parsed.search === "" &&
    parsed.hash === "" &&
    url === internalModules.url.pathToFileURL(path).href;
  const hooked = hooksActive();
  let loaded: Loaded | undefined;
  if (plain && !hooked && format !== "commonjs" && format !== "json") {
    // An ES module by its syntax counts.
    if (format == null) loaded = load(url, path, format, attributes);
    if ((loaded?.format ?? format) === "module") {
      const lowered = redirectedUrl(path);
      if (lowered !== undefined) return { href: lowered, format: "module" };
    }
  }
  // Every load from bytes asks the host first, decided on the file before any hook loads it: a
  // hooked plain load may reuse the host's evaluated lowered copy; the host refuses, coded, a file
  // holding a module's lowered text.
  const reused = loweredInstance(path, plain && hooked);
  if (reused !== undefined) return { href: reused, format: "module" };
  const prepared = prepare(url, path, loaded ?? load(url, path, format, attributes));
  const kind = kindOf(prepared.format);
  const route = new URL(`${routeBase}${kind}${path.split("/").map(encodeURIComponent).join("/")}`);
  route.search =
    parsed.search +
    (parsed.hash === ""
      ? ""
      : `${parsed.search === "" ? "?" : "&"}${encodeURIComponent(parsed.hash)}`);
  const key = requestKey(kind, path, route.search);
  const taken = byRequest.get(key);
  if (taken !== undefined)
    throw codedError(
      "ERR_BROWSER_NODE_MODULE_URL",
      `${url} and ${taken.resolvedUrl} would share the module URL ${route.href}`,
    );
  const record: ModuleRecord = {
    resolvedUrl: url,
    path,
    kind,
    resolveFormat: format,
    importAttributes: attributes,
    prepared,
  };
  byRequest.set(key, record);
  byResolved.set(url, record);
  if (plain) markLoadedFromBytes(path);
  return { href: route.href, format: prepared.format };
}

/** Records an error module's error and the names it exports; returns its id. */
function addError(error: unknown, names: Iterable<string>): number {
  errors.push({ error, names: [...names] });
  return errors.length - 1;
}

/** An error module's URL: evaluating it throws `error`; it exports `names`. */
function errorUrl(error: unknown, names: readonly string[]): string {
  return `${routeBase}error/${addError(error, names)}`;
}

/** The file's source through the hooks' `load` chain, and its format (node's detection when unnamed). */
function load(
  url: string,
  path: string,
  format: string | null | undefined,
  attributes: Record<string, string>,
): Loaded {
  if (!hooksActive()) {
    const text = readFileText(path);
    return { format: format ?? formatBySyntax(path, text), text };
  }
  const loaded = runLoad(
    url,
    { conditions: [...IMPORT_CONDITIONS], format, importAttributes: attributes },
    defaultLoad,
  );
  const text = loaded.source == null ? readFileText(path) : sourceText(loaded.source);
  return { format: loaded.format ?? formatBySyntax(path, text), text };
}

/** Key of a bare star re-export's resolution in `Prepared.stars`. */
const starKey = (specifier: string, statement: string) => `${specifier}\0${statement}`;

/**
 * `loaded`, ready to serve: an ES module lexed, its bare star re-export targets handed out (a target
 * that fails fails this module: an error module could not export the names it would re-export),
 * CommonJS with its export names. A source es-module-lexer rejects fails, coded.
 */
function prepare(url: string, path: string, loaded: Loaded): Prepared {
  const { format } = loaded;
  // es-module-lexer reads a `#!` line as code; the module is lexed and served with it blanked.
  const text = format === "module" ? blankHashbang(loaded.text) : loaded.text;
  if (format === "json") return { format, text };
  if (format === "commonjs") return { format, text, names: commonJsNames(path, text, new Set()) };
  if (format !== "module") throw unknownFormat(format, url);
  let imports: ReturnType<typeof lexModule>[0];
  try {
    // V8 reads a leading BOM as whitespace and the lexer does not; a space keeps the offsets.
    imports = lexModule(text.charCodeAt(0) === 0xfeff ? ` ${text.slice(1)}` : text, path)[0];
  } catch (cause) {
    throw Object.assign(
      new SyntaxError(
        `browser-node cannot lex the ES module ${url}: ${(cause as Error)?.message ?? cause}`,
        { cause },
      ),
      { code: "ERR_BROWSER_NODE_ESM_LEX" },
    );
  }
  const stars = new Map<string, ResolveResult>();
  preparing.add(url);
  try {
    for (const entry of imports) {
      if (entry.d !== -1 || entry.n === undefined) continue;
      const statement = text.slice(entry.ss, entry.se);
      if (!isStarReexport(statement)) continue;
      const type = entry.at?.find(([key]) => key === "type")?.[1];
      const target = resolveImport(entry.n, url, type === undefined ? {} : { type });
      stars.set(starKey(entry.n, statement), target);
      if (!preparing.has(target.url)) attributeChecked(type, target);
    }
  } finally {
    preparing.delete(url);
  }
  return { format, text, imports, stars };
}

const javascript = (body: string): LowerAnswer => ({ status: 200, contentType: JAVASCRIPT, body });

/** Answers one relayed module request of this thread (`ctl.lower`). */
function lower(request: LowerRequest): LowerAnswer {
  if (request.kind === "error") {
    const id = /^\/(\d+)$/u.exec(request.path);
    const entry = id === null || request.query !== "" ? undefined : errors[Number(id[1])];
    if (entry === undefined) throw unknownRequest(request);
    return javascript(errorModule(Number(id![1]), entry.names));
  }
  const record = byRequest.get(requestKey(request.kind, request.path, request.query));
  if (record === undefined) throw unknownRequest(request);
  const url = record.resolvedUrl;
  // Another realm fetching the URL again gets the module's current source.
  const prepared =
    record.prepared ??
    prepare(
      url,
      record.path,
      load(url, record.path, record.resolveFormat, record.importAttributes),
    );
  record.prepared = undefined;
  if (kindOf(prepared.format) !== record.kind)
    throw codedError(
      "ERR_BROWSER_NODE_MODULE_CHANGED",
      `${url} is now ${prepared.format}; it was handed out as ${record.kind}`,
    );
  if (prepared.format === "json")
    return { status: 200, contentType: "application/json", body: prepared.text };
  if (prepared.format === "commonjs") {
    record.commonJsSource = prepared.text;
    return javascript(
      withSourceUrl(commonJsFacade(runtimeCommonJsLoad(url), prepared.names!), url),
    );
  }
  return javascript(
    withSourceUrl(
      lowerRuntimeModule(
        prepared.text,
        prepared.imports!,
        url,
        (specifier, statement, attributes) =>
          staticTarget(prepared, url, specifier, statement, attributes),
      ),
      url,
    ),
  );
}

function unknownRequest(request: LowerRequest): Error {
  return codedError(
    "ERR_BROWSER_NODE_LOWER_UNKNOWN",
    `no module of this Worker has the URL ${request.kind}${request.path}${request.query}`,
  );
}

/** Where a static import of `specifier` from the module at `url` goes; an error module when it cannot load. */
function staticTarget(
  prepared: Prepared,
  url: string,
  specifier: string,
  statement: string,
  attributes: ImportAttributes,
): RuntimeTarget {
  const type = attributes?.find(([key]) => key === "type")?.[1];
  try {
    const resolved =
      prepared.stars?.get(starKey(specifier, statement)) ??
      resolveImport(specifier, url, type === undefined ? {} : { type });
    return { url: attributeChecked(type, resolved).href };
  } catch (error) {
    return { url: errorUrl(error, importedNames(statement)), dropAttributes: attributes !== null };
  }
}

/**
 * The export names node gives a CommonJS module's namespace: cjs-module-lexer's, following each
 * re-export through this Worker's `require` resolution. A source the lexer rejects has none.
 */
function commonJsNames(path: string, text: string, seen: Set<string>): Set<string> {
  const names = new Set<string>();
  if (seen.has(path)) return names;
  seen.add(path);
  let lexed;
  try {
    lexed = lexCommonJs(text);
  } catch {
    return names;
  }
  for (const name of lexed.exports) names.add(name);
  const require = createRequire(path);
  for (const specifier of lexed.reexports) {
    let target: string;
    try {
      target = require.resolve(specifier);
    } catch {
      continue;
    }
    if (!target.startsWith("/") || !/\.c?js$/u.test(target)) continue;
    for (const name of commonJsNames(target, readFileText(target), seen)) names.add(name);
  }
  return names;
}

/** The exports of the CommonJS module served as a facade: its one `require.cache` record. */
function commonJsExports(record: ModuleRecord): unknown {
  const code =
    record.commonJsSource ??
    record.prepared?.text ??
    load(record.resolvedUrl, record.path, record.resolveFormat, record.importAttributes).text;
  record.commonJsSource = undefined;
  const dir = internalModules.path.dirname(record.path);
  return loadCjs(
    { type: "cjs", id: record.path, path: record.path, dir, code: stripShebang(code) },
    null,
  );
}

// ------------------------------------------------------------- `__browserNodeLoader`

/** `import()` from the lowered module resolved as `url`. */
function importer(url: string): (specifier: unknown, options?: unknown) => Promise<unknown> {
  let fn = importers.get(url);
  if (fn === undefined) {
    fn = (specifier, options) => importModule(specifier, url, options);
    importers.set(url, fn);
  }
  return fn;
}

/** `import.meta` of each lowered module, by its resolved URL: `metas[url]` (lower.ts). */
const metas: Readonly<Record<string, object>> = new Proxy(
  Object.create(null) as Record<string, object>,
  {
    get: (_target, url) => (typeof url === "string" ? meta(url) : undefined),
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  },
);

/** `import.meta` of the lowered module resolved as `url`: one object per module, made on its first read. */
function meta(url: string): object {
  let value = metaObjects.get(url);
  if (value !== undefined) return value;
  const filename = internalModules.url.fileURLToPath(url);
  value = Object.assign(Object.create(null) as object, {
    url,
    filename,
    dirname: internalModules.path.dirname(filename),
    main: url === mainUrl,
    /** node's `import.meta.resolve`: synchronous, through the hooks, the URL it resolves to. */
    resolve: (specifier: unknown) => resolveImport(`${specifier as string}`, url, {}).url,
  });
  metaObjects.set(url, value);
  return value;
}

/** A CommonJS facade's module: the `require.cache` record's exports. */
function cjs(url: string): unknown {
  const record = byResolved.get(url);
  if (record === undefined)
    throw codedError(
      "ERR_BROWSER_NODE_LOWER_UNKNOWN",
      `no CommonJS module of this Worker is ${url}`,
    );
  return commonJsExports(record);
}

/**
 * The builtin `id` (bare, or `node:`) for its image shim (lower.ts `builtinShim`): the module as
 * `default`, and `named`, whose members are the module's, a missing one a function that refuses
 * with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when called. A builtin browser-node lacks refuses the shim with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
 */
function builtin(id: string): { default: unknown; named: object } {
  const name = nodeBuiltinName(id);
  let module: object;
  try {
    if (name === undefined) throw unknownBuiltin(id);
    const source = resolveSource(`node:${name}`, "/", "import");
    if (source.type !== "internal") throw unknownBuiltin(id);
    module = source.exports as object;
  } catch (cause) {
    throw layerRefusal("module-unavailable", id, cause);
  }
  const named = new Proxy(module, {
    get(target, key) {
      if (typeof key !== "string" || key in target)
        return (target as Record<PropertyKey, unknown>)[key];
      return () => {
        throw layerRefusal("member-unavailable", `${id}.${key}`);
      };
    },
  });
  return { default: module, named };
}

/** An error module's error. */
function error(id: number): unknown {
  return errors[id]?.error;
}
