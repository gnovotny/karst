import { parse as lexModule } from "es-module-lexer/js";
import { ProcessExit } from "../exit";
import { layerRefusal } from "../layer-refusal";
import { CWD } from "../state";
// Installs the Node-only globals (Buffer, process, timers, …) onto globalThis —
// CJS modules read them from there rather than via wrapper parameters (see
// CJS_HARNESS below).
import "./globals";
import { compileErrorMeansModule, compileModuleFunctionWith } from "./compile";
import {
  formatByMetadata,
  isBuiltinRequest,
  isRuntimeOnlyModule,
  readFileText,
  resolveRequest,
  resolveSource,
} from "./resolve";
import {
  hooksActive,
  REQUIRE_CONDITIONS,
  type LoadContext,
  type LoadResult,
  type ResolveContext,
  type ResolveResult,
  runLoad,
  runResolve,
  sourceText,
  unknownFormat,
  unsupportedUrl,
} from "./hooks";
import { nodeBuiltinName } from "../builtins/builtin-names";
import { esmImportFrom } from "./esm";
import { hostDynamicImportOffsets } from "./redirect";
import type { RuntimeResolvedSource } from "./resolve";
import path from "../builtins/path";
import url from "../builtins/url";
import { nodePrimordials as p } from "../node-primordials";
import { platformPrimordials as platform } from "../platform-primordials";

let trustedExtname: typeof path.extname;
let trustedDirname: typeof path.dirname;
let trustedResolve: typeof path.resolve;
let trustedFileURLToPath: typeof url.fileURLToPath;
let trustedPathToFileURL: typeof url.pathToFileURL;

/** Capture the builtin exports after module initialization, before program code. */
export function captureCjsBuiltins(): void {
  trustedExtname = path.extname;
  trustedDirname = path.dirname;
  trustedResolve = path.resolve;
  trustedFileURLToPath = url.fileURLToPath;
  trustedPathToFileURL = url.pathToFileURL;
}

/** `import` followed by a call or a comment: what can be a dynamic `import()`. */
const IMPORT_CALL = /\bimport\s*(?:\(|\/[*/])/;

/** The wrapper binding a CommonJS module's `import()` calls are renamed to (see CJS_HARNESS). */
const CJS_IMPORT = "__nw_import";

/** es-module-lexer's `ImportType.Dynamic`: an `import(…)` expression. */
const DYNAMIC_IMPORT = 2;

// A CommonJS module's `import()` loads through this module system, as in node, not the
// browser's: the `import` keyword of each dynamic import becomes `CJS_IMPORT`, which the
// wrapper binds per module. Strings, comments and everything else stay byte-identical, so
// `await` is not wrapped. The pre-filter skips the lexer for a source with no `import(`
// (the common case). For a file the host lexed at build (`setDynamicImportOffsets`), the host
// names the keywords' offsets and the source is not lexed: `typescript.js` matches the pre-filter
// on text in a string and has none, pglite has real ones. Only the file's own bytes are vouched
// for, so the host is not asked while module hooks are registered, since a `load` hook may return
// another source for the path. Each offset must start an ascending, non-overlapping `import` in
// this source; any other is refused, coded, rather than renaming the wrong text.
//
// A source the lexer rejects fails the load, coded and naming the file: running it as written
// would send its `import()` to the browser's loader, resolving the wrong way and holding
// nothing open.
function rewriteCjsImports(id: string, code: string): string {
  if (p.RegExpPrototypeExec(IMPORT_CALL, code) === null) return code;
  const offsets =
    (hooksActive() ? undefined : hostDynamicImportOffsets(id)) ?? lexedDynamicImports(id, code);
  let out = "";
  let at = 0;
  for (let i = 0; i < offsets.length; i++) {
    const offset = offsets[i];
    if (
      typeof offset !== "number" ||
      !p.NumberIsInteger(offset) ||
      offset < at ||
      p.StringPrototypeSlice(code, offset, offset + 6) !== "import"
    )
      throw p.ObjectAssign(
        new platform.Error(
          `node-worker could not prepare the CommonJS module ${id}: dynamic-import offset ${String(offset)} does not start an \`import\` keyword after offset ${at}`,
        ),
        { code: "ERR_BROWSER_NODE_CJS_IMPORT_OFFSETS" },
      );
    out += p.StringPrototypeSlice(code, at, offset) + CJS_IMPORT;
    at = offset + 6; // past `import`
  }
  return offsets.length === 0 ? code : out + p.StringPrototypeSlice(code, at);
}

/** The offsets of the `import` keyword of each dynamic import in `code`, by es-module-lexer. */
function lexedDynamicImports(id: string, code: string): number[] {
  let imports;
  try {
    // V8 reads a leading BOM as whitespace and the lexer does not; a space keeps the offsets.
    let lexed =
      p.StringPrototypeCharCodeAt(code, 0) === 0xfeff
        ? " " + p.StringPrototypeSlice(code, 1)
        : code;
    imports = lexModule(lexed, id)[0];
  } catch (err) {
    throw p.ObjectAssign(
      new platform.Error(
        `node-worker could not prepare the CommonJS module ${id}: ${(err as Error)?.message ?? err}`,
        {
          cause: err,
        },
      ),
      { code: "ERR_BROWSER_NODE_CJS_REWRITE" },
    );
  }
  const offsets: number[] = [];
  for (let i = 0; i < imports.length; i++)
    if (imports[i].t === DYNAMIC_IMPORT) p.ArrayPrototypePush(offsets, imports[i].ss);
  return offsets;
}

export interface CJSModule {
  children: CJSModule[];
  exports: any;
  filename: string | null;
  id: string;
  loaded: boolean;
  path: string;
  paths?: string[];
  parent?: CJSModule;
  require(id: string): any;
}

// Off the record, as node keeps it: a module's own keys are its six fields. The methods are bound
// now, so a program replacing `WeakMap.prototype.get` cannot reach this table.
const parents = new WeakMap<object, unknown>();
const getParent = p.FunctionPrototypeBind(WeakMap.prototype.get, parents) as (
  key: object,
) => unknown;
const setParent = p.FunctionPrototypeBind(WeakMap.prototype.set, parents) as (
  key: object,
  value: unknown,
) => void;

/**
 * node's `Module`: `new Module(id, parent)` is a module record with no source yet — `{ id, path,
 * exports: {}, filename: null, loaded: false, children: [] }`, listed in `parent.children` — and
 * every module this loader evaluates is one, with `filename` and `paths` set. Loaders built on
 * node's (jiti, which compiles each module into one it constructed) depend on that shape.
 */
export function Module(this: CJSModule, id: string = "", parent?: CJSModule): void {
  this.id = id;
  this.path = trustedDirname(id);
  this.exports = {};
  this.filename = null;
  this.loaded = false;
  this.children = [];
  setParent(this, parent);
  if (parent && p.ArrayIsArray(parent.children) && !p.ArrayPrototypeIncludes(parent.children, this))
    p.ArrayPrototypePush(parent.children, this);
}
p.ObjectDefineProperties(Module.prototype, {
  // Deprecated in node, and still read.
  parent: {
    get(this: object) {
      return getParent(this);
    },
    set(this: object, value: unknown) {
      setParent(this, value);
    },
    configurable: true,
  },
  isPreloading: { get: () => false, configurable: true },
  require: {
    value: function (this: CJSModule, id: string) {
      return requireWithBasedir(id, this.path, this);
    },
    writable: true,
    configurable: true,
  },
});

/** node's `Module._nodeModulePaths`: the `node_modules` directories a bare `require` from `from` searches. */
export function nodeModulePaths(from: string): string[] {
  from = trustedResolve(from);
  if (from === "/") return ["/node_modules"];
  const out: string[] = [];
  // Walks back over `from`, adding `<prefix>/node_modules` at each separator unless the segment
  // just passed is itself `node_modules`.
  let last = from.length;
  for (let i = from.length - 1; i >= 0; i--) {
    if (p.StringPrototypeCharCodeAt(from, i) !== 47) continue;
    if (p.StringPrototypeSlice(from, i + 1, last) !== "node_modules")
      p.ArrayPrototypePush(out, p.StringPrototypeSlice(from, 0, last) + "/node_modules");
    last = i;
  }
  p.ArrayPrototypePush(out, "/node_modules");
  return out;
}

/** node's `Module.globalPaths`: `$HOME/.node_modules`, `$HOME/.node_libraries`, `<prefix>/lib/node`. */
function globalPaths(): string[] {
  const proc = (globalThis as any).process;
  const home = proc?.env?.HOME;
  const prefix = trustedResolve(platform.String(proc?.execPath ?? "/"), "..", "..");
  const out: string[] = [];
  if (home) {
    p.ArrayPrototypePush(out, trustedResolve(home, ".node_modules"));
    p.ArrayPrototypePush(out, trustedResolve(home, ".node_libraries"));
  }
  p.ArrayPrototypePush(out, trustedResolve(prefix, "lib", "node"));
  return out;
}

function isRelativeRequest(request: string): boolean {
  return (
    request === "." ||
    request === ".." ||
    p.StringPrototypeStartsWith(request, "./") ||
    p.StringPrototypeStartsWith(request, "../")
  );
}

// Match Node's real CJS module wrapper: only `require`, `module`, `exports`,
// `__dirname`, `__filename` are injected as parameters. Node globals (Buffer,
// process, timers, …) live on globalThis (installed by ./globals), NOT as
// wrapper params. Injecting them as params breaks any module that declares a
// top-level lexical binding of the same name — e.g. undici's
// `const Buffer = require('node:buffer').Buffer` throws
// "Identifier 'Buffer' has already been declared". As globals, such a
// declaration simply shadows the global within the module scope, as in Node.
//
// `this` is the receiver, not a parameter: upstream invokes the wrapper as
// `compiledWrapper.call(module.exports, …)`, so a module's top-level `this` is
// its own exports object. Binding `null` instead handed sloppy-mode code
// `globalThis`, which quietly breaks the (common in transpiler output and
// hand-written CJS shims) `this.foo = …` / `Object.assign(this, …)` form of
// export: the assignment landed on the global object and `module.exports`
// stayed empty. Note the binding captures the *initial* exports object — a
// later `module.exports = x` doesn't retarget `this`, which is also how Node
// behaves.
let CJS_HARNESS = (code: string, module: CJSModule, require: RequireFn) => {
  const filename = module.filename as string;
  const wrapper = compileModuleFunctionWith(
    CJS_IMPORT,
    ["require", "module", "exports", "__dirname", "__filename"],
    code,
    filename,
  )((specifier: unknown, options?: unknown) => esmImportFrom(specifier, filename, options));
  return p.FunctionPrototypeBind(
    wrapper,
    module.exports,
    require,
    module,
    module.exports,
    module.path,
    filename,
  ) as () => void;
};

/**
 * node's `Module._extensions[".json"]`: the file is data, and the module's exports are
 * the value it parses to.
 *
 * Without this the text was compiled as JavaScript, and the two JSON shapes failed in
 * different ways — an object is a syntax error (`{ "name": … }` is a block, then a string
 * followed by a colon), while an array is a *valid* expression statement that evaluates
 * and exports nothing. The second is the worse one, because it looks like a successful
 * load: `@babel/traverse` does
 * `require("@babel/helper-globals/data/builtin-lower.json")` and got `{}` back, which
 * surfaced much later and much further away as "globalsBuiltinLower is not iterable".
 */
function parseJsonModule(filename: string, code: string): unknown {
  // A BOM is legal in a JSON file and `JSON.parse` rejects it, so node strips it here.
  let text =
    p.StringPrototypeCharCodeAt(code, 0) === 0xfeff ? p.StringPrototypeSlice(code, 1) : code;
  try {
    return p.JSONParse(text);
  } catch (e) {
    // node names the file in the message; a bare "Unexpected token }" from
    // somewhere inside a dependency tree is close to unactionable.
    let err = e as Error;
    err.message = `${filename}: ${err.message}`;
    throw err;
  }
}

function createCjsModule(
  resolvedSource: RuntimeResolvedSource,
  parent: CJSModule | null | undefined,
  main: boolean,
): [CJSModule, () => void] {
  let module = new (Module as any)(resolvedSource.path, parent) as CJSModule;
  module.filename = resolvedSource.path;
  module.paths = nodeModulePaths(resolvedSource.dir);
  const require = createRequireFor(module);

  if (resolvedSource.json || trustedExtname(resolvedSource.path) === ".json") {
    module.exports = parseJsonModule(resolvedSource.path, resolvedSource.code);
    return [
      module,
      () => {
        module.loaded = true;
      },
    ];
  }

  let harness: () => void;
  try {
    harness = CJS_HARNESS(
      rewriteCjsImports(resolvedSource.path, resolvedSource.code),
      module,
      require,
    );
  } catch (error) {
    // node's syntax detection: an ambiguous file is an ES module when this compile says so.
    if (resolvedSource.detect && compileErrorMeansModule(error, resolvedSource.code))
      throw requiredModule(resolvedSource.path, parent, main);
    throw error;
  }
  return [
    module,
    () => {
      harness();
      module.loaded = true;
    },
  ];
}

/** Thrown for the entry when it is an ES module: `requireMain` imports it instead. */
class EntryIsModule {
  constructor(readonly filename: string) {}
}

/**
 * `require` of an ES module. Node 26 links and evaluates it synchronously; the browser evaluates
 * an ES module only asynchronously (native.ts), so it is refused under the code of node's
 * `require` that cannot load an ES module, which loaders answer with `import()`, and KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
 * The entry is no `require`: node runs it through the ES module loader (`requireMain`).
 */
function requiredModule(
  filename: string,
  parent: CJSModule | null | undefined,
  main: boolean,
): Error | EntryIsModule {
  if (main) return new EntryIsModule(filename);
  const from = parent?.filename;
  const refusal = layerRefusal("require-esm", filename);
  return p.ObjectAssign(refusal, {
    message: `require() of ES Module ${filename}${from ? ` from ${from}` : ""} not supported; use import(). ${refusal.message}`,
    code: "ERR_REQUIRE_ESM",
  });
}

/** node's `require.cache`: module records by filename, so a program may read, delete or plant one. */
let REQUIRE_CACHE: Record<string, CJSModule> = {};
(Module as unknown as { _cache: unknown })._cache = REQUIRE_CACHE;

/**
 * `parent` is the requiring module: `null` for the entry, as node's main module has. `main`: the
 * process entry, which is not refused for being an ES module (`requireMain`).
 */
function requireWithBasedir(
  target: string,
  basedir: string,
  parent: CJSModule | null | undefined,
  main = false,
): any {
  if (hooksActive() && !isRuntimeOnlyModule(target))
    return requireHooked(target, basedir, parent, main);
  let resolvedSource = resolveSource(target, basedir, "require");

  if (resolvedSource.type === "internal") {
    return resolvedSource.exports;
  }
  return loadCjs(resolvedSource, parent, main);
}

/**
 * A CommonJS file's exports, evaluating it once: `require` and `import()` of the same file share
 * this record in `require.cache`, as in node. A module required again is listed in the new
 * requirer's `children` too, as node lists it; its `parent` stays the first.
 */
export function loadCjs(
  resolvedSource: RuntimeResolvedSource,
  parent?: CJSModule | null,
  main = false,
): any {
  if (p.ObjectHasOwn(REQUIRE_CACHE, resolvedSource.path)) {
    const cached = REQUIRE_CACHE[resolvedSource.path];
    if (
      parent &&
      p.ArrayIsArray(parent.children) &&
      !p.ArrayPrototypeIncludes(parent.children, cached)
    )
      p.ArrayPrototypePush(parent.children, cached);
    return cached.exports;
  }

  try {
    if (resolvedSource.type === "esm") throw requiredModule(resolvedSource.path, parent, main);
    let [module, fn] = createCjsModule(resolvedSource, parent, main);

    // Cached before it runs, so a cycle back into it sees its partial exports.
    REQUIRE_CACHE[resolvedSource.path] = module;
    fn();

    return module.exports;
  } catch (e) {
    // `process.exit` unwinds by throwing, so it passes through here on its way out
    // of every module on the stack. It is control flow, not a failed load.
    if (e instanceof ProcessExit) throw e;
    // As node does: a module whose evaluation threw is not cached, so the next `require`
    // evaluates it again rather than returning its partial exports, and the module's own
    // error reaches the caller unwrapped, with its `code`.
    delete REQUIRE_CACHE[resolvedSource.path];
    throw e;
  }
}

interface RequireFn {
  (target: string): any;
  cache: Record<string, CJSModule>;
  resolve: ((request: string, options?: { paths?: string[] }) => string) & {
    paths(request: string): string[] | null;
  };
}

function notFound(request: string): Error {
  return p.ObjectAssign(new platform.Error(`Cannot find module '${request}'`), {
    code: "MODULE_NOT_FOUND",
  });
}

/** node's `require` for `module`: resolves from its directory, and it is the parent of what it loads. */
function createRequireFor(module: CJSModule): RequireFn {
  const basedir = module.path;
  let fn: RequireFn = ((target: string) => requireWithBasedir(target, basedir, module)) as any;
  fn.cache = REQUIRE_CACHE;
  // node's `require.resolve`: the file `require(request)` would load, without loading it; with
  // `options.paths`, the first of those directories to resolve it.
  const resolve = (request: string, options?: { paths?: string[] }): string => {
    if (typeof request !== "string")
      throw p.ObjectAssign(
        new platform.TypeError(
          `The "request" argument must be of type string. Received type ${typeof request}`,
        ),
        { code: "ERR_INVALID_ARG_TYPE" },
      );
    const hooked = hooksActive() && !isRuntimeOnlyModule(request);
    const bases = options?.paths;
    if (bases === undefined)
      return hooked ? resolveHooked(request, basedir, module) : resolveRequest(request, basedir);
    for (let i = 0; i < bases.length; i++) {
      try {
        // A relative entry is against the working directory, as in node.
        const base = trustedResolve(bases[i]);
        return hooked ? resolveHooked(request, base, module) : resolveRequest(request, base);
      } catch (e) {
        if ((e as { code?: string })?.code !== "MODULE_NOT_FOUND") throw e;
      }
    }
    throw notFound(request);
  };
  fn.resolve = p.ObjectAssign(resolve, {
    // node's `require.resolve.paths`: null for a builtin, the requiring directory for a
    // relative request, else the `node_modules` chain and the global folders.
    paths(request: string): string[] | null {
      if (isBuiltinRequest(request)) return null;
      if (isRelativeRequest(request)) return [basedir];
      const out = nodeModulePaths(basedir);
      const globals = globalPaths();
      for (let i = 0; i < globals.length; i++) p.ArrayPrototypePush(out, globals[i]);
      return out;
    },
  });
  return fn;
}

export function createRequire(filename: string | URL): RequireFn {
  let pathname =
    filename instanceof platform.URL ||
    p.StringPrototypeStartsWith(platform.String(filename), "file:")
      ? trustedFileURLToPath(filename as any)
      : platform.String(filename);
  // As node's: a module record stands for `filename` (a directory names a file inside it), and
  // is the parent of what the function loads.
  if (p.StringPrototypeEndsWith(pathname, "/")) pathname = trustedResolve(pathname, "noop.js");
  const module = new (Module as any)(pathname) as CJSModule;
  module.filename = pathname;
  module.paths = nodeModulePaths(module.path);
  return createRequireFor(module);
}

/** A run's initializer: its `parent` is `null`, as node's main module's is. */
export function require(target: string): any {
  return requireWithBasedir(target, CWD, null);
}

/**
 * node's `executeUserEntryPoint` for an entry the host did not name an ES module (`.mjs`): the file
 * runs as CommonJS unless its metadata (`"type": "module"`) or its CommonJS compile makes it an ES
 * module, which node runs as the entry through the ES module loader. Returns that file, for the
 * caller to import; undefined once the file ran as CommonJS.
 */
export function requireMain(target: string): string | undefined {
  try {
    requireWithBasedir(target, CWD, null, true);
    return undefined;
  } catch (e) {
    if (e instanceof EntryIsModule) return e.filename;
    throw e;
  }
}

// ------------------------------------------------------------- module hooks (Karst patch)

/** The hooks' `resolve` context for a `require` from `parent`. */
function requireContext(parent: CJSModule | null | undefined): ResolveContext {
  const filename = parent?.filename;
  return {
    conditions: p.ArrayPrototypeSlice(REQUIRE_CONDITIONS),
    importAttributes: undefined,
    parentURL: typeof filename === "string" ? trustedPathToFileURL(filename).href : undefined,
  };
}

/** node-worker's own `require` resolution from `basedir`, as the last step of the `resolve` chain. */
function requireDefaultResolve(specifier: string, basedir: string): ResolveResult {
  if (isBuiltinRequest(specifier)) {
    const name = nodeBuiltinName(specifier);
    if (name === undefined) throw notFound(specifier);
    return { url: "node:" + name, format: undefined, importAttributes: undefined };
  }
  const file = resolveRequest(specifier, basedir);
  return { url: trustedPathToFileURL(file).href, format: undefined, importAttributes: undefined };
}

/** node-worker's own loading for `require`: the file's text, and its format where its metadata names one. */
function requireDefaultLoad(href: string, context: LoadContext): LoadResult {
  if (p.StringPrototypeStartsWith(href, "node:")) return { format: "builtin", source: null };
  const filename = filenameOf(href);
  return { format: context.format ?? formatByMetadata(filename), source: readFileText(filename) };
}

/**
 * The file a hook's file: URL names, its query and fragment dropped as node's `require` drops them
 * (one record per file); any other URL is beyond what `require` loads here.
 */
function filenameOf(href: string): string {
  if (!p.StringPrototypeStartsWith(href, "file:")) throw unsupportedUrl(href);
  return trustedFileURLToPath(href);
}

/** `require.resolve(request)` through the hooks: the file, or a builtin's name as asked. */
function resolveHooked(request: string, basedir: string, module: CJSModule): string {
  const resolved = runResolve(request, requireContext(module), (specifier) =>
    requireDefaultResolve(specifier, basedir),
  );
  if (p.StringPrototypeStartsWith(resolved.url, "node:"))
    return isBuiltinRequest(request) ? request : resolved.url;
  return filenameOf(resolved.url);
}

/**
 * `require(target)` through the hooks: `resolve`, then — unless the module is already in
 * `require.cache` — `load`, whose source and format replace the file's.
 */
/**
 * node's relative resolve cache: what a `require(request)` from a directory loaded, so a repeat whose
 * module is still in `require.cache` is answered without resolving — and without the hooks seeing it.
 */
const relativeResolveCache = new Map<string, string>();

function requireHooked(
  target: string,
  basedir: string,
  parent: CJSModule | null | undefined,
  main: boolean,
): any {
  const relative = parent ? parent.path + "\x00" + target : undefined;
  if (relative !== undefined) {
    const known = p.MapPrototypeGet(relativeResolveCache, relative);
    if (known !== undefined) {
      if (p.ObjectHasOwn(REQUIRE_CACHE, known))
        return loadCjs({ type: "cjs", id: known, path: known, dir: "", code: "" }, parent);
      p.MapPrototypeDelete(relativeResolveCache, relative);
    }
  }
  const resolved = runResolve(target, requireContext(parent), (specifier) =>
    requireDefaultResolve(specifier, basedir),
  );
  const href = resolved.url;
  const builtin = p.StringPrototypeStartsWith(href, "node:");
  let filename = "";
  if (!builtin) {
    filename = filenameOf(href);
    if (relative !== undefined) p.MapPrototypeSet(relativeResolveCache, relative, filename);
    if (p.ObjectHasOwn(REQUIRE_CACHE, filename))
      return loadCjs({ type: "cjs", id: filename, path: filename, dir: "", code: "" }, parent);
  }
  // node names the format its metadata gives, whatever `resolve` answered.
  const context: LoadContext = {
    conditions: p.ArrayPrototypeSlice(REQUIRE_CONDITIONS),
    format: builtin ? "builtin" : (resolved.format ?? formatByMetadata(filename)),
    importAttributes: undefined,
  };
  const loaded = runLoad(href, context, requireDefaultLoad);
  let format = loaded.format;
  if (format === "builtin") {
    if (!builtin) throw unknownFormat(format, href);
    const source = resolveSource(href, basedir, "require");
    if (source.type !== "internal") throw unknownFormat(format, href);
    return source.exports;
  }
  if (builtin) throw unknownFormat(format, href);
  const code =
    loaded.source === undefined || loaded.source === null
      ? readFileText(filename)
      : sourceText(loaded.source);
  if (format === undefined || format === null) format = formatByMetadata(filename);
  const dir = trustedDirname(filename);
  // Named by neither: decided when it compiles, as node's syntax detection decides it.
  if (format === undefined)
    return loadCjs(
      { type: "cjs", id: filename, path: filename, dir, code, detect: true },
      parent,
      main,
    );
  if (format === "commonjs")
    return loadCjs({ type: "cjs", id: filename, path: filename, dir, code }, parent);
  if (format === "json")
    return loadCjs({ type: "cjs", id: filename, path: filename, dir, code, json: true }, parent);
  // Loading an ES module synchronously is beyond this runtime, with or without hooks.
  if (format === "module")
    return loadCjs({ type: "esm", id: filename, path: filename, dir, code }, parent, main);
  throw unknownFormat(format, href);
}
