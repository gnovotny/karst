// `module.registerHooks` (Karst patch): node's synchronous module customization hooks.
//
// A program registers `resolve` and `load` functions; every `import`, dynamic `import()`, `require`
// and `require.resolve` then runs them before node-worker's own resolution and loading, which is
// the `next` the last hook in the chain calls. The chain is per thread, as in node: each Worker is
// its own instance of this module. With no hooks registered nothing here runs.
//
// The host's ES-module redirect (redirect.ts) applies only while no hook, `resolve` or `load`, is
// registered in the thread: a redirected module's own imports are resolved by the browser, out of
// the hooks' sight, so with hooks every file loads here and the hooks see the whole graph, as in
// node. A module loaded through the redirect before the first registration stays in the module map
// and is reused, as node reuses a loaded module: `resolve` hooks run for an import of it, `load`
// hooks do not. The same holds for a file whose lowered copy the Worker evaluated by another path,
// such as a lowered module's own static import: the native loader (native.ts) reuses that copy. A
// lowered copy the Worker may or may not have loaded (reachable only through a dynamic import that
// may not have run) is refused, KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `second-module-instance` (redirect.ts
// `setInstanceCheck`): there are never two silent instances of one file. A file whose bytes are an
// image module lowered in place (`karst/dist`) has no original for the hooks to see; unless the
// Worker evaluated it, it is refused, KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `lowered-in-place`. Once the last hook is
// deregistered, new loads are redirected again.
//
// Where node-worker still differs from node: an http(s), blob or data URL is loaded by the browser,
// which resolves that module's own imports.

export type ResolveContext = {
  conditions: string[];
  importAttributes: Record<string, string> | undefined;
  parentURL: string | undefined;
};
export type ResolveResult = {
  url: string;
  format?: string | null;
  importAttributes?: Record<string, string>;
  shortCircuit?: boolean;
};
export type LoadContext = {
  conditions: string[];
  format: string | null | undefined;
  importAttributes: Record<string, string> | undefined;
};
export type LoadResult = {
  format?: string | null;
  source?: unknown;
  responseURL?: string;
  shortCircuit?: boolean;
};

type ResolveHook = (specifier: string, context: ResolveContext, next: NextResolve) => ResolveResult;
type LoadHook = (url: string, context: LoadContext, next: NextLoad) => LoadResult;
type NextResolve = (specifier: string, context?: Partial<ResolveContext>) => ResolveResult;
type NextLoad = (url: string, context?: Partial<LoadContext>) => LoadResult;

/** node's conditions for each kind of request, in node's order. */
export const IMPORT_CONDITIONS = ["node", "import", "module-sync", "node-addons"];
export const REQUIRE_CONDITIONS = ["require", "node", "node-addons", "module-sync"];

/** Registered hooks, oldest first; the newest runs first. */
const chain: ModuleHooks[] = [];

/** What `registerHooks` returns: the hooks it registered, and `deregister()`. */
class ModuleHooks {
  resolve: ResolveHook | undefined;
  load: LoadHook | undefined;
  constructor(resolve: ResolveHook | undefined, load: LoadHook | undefined) {
    this.resolve = resolve;
    this.load = load;
  }
  deregister(): void {
    const at = chain.indexOf(this);
    if (at !== -1) chain.splice(at, 1);
  }
}

/** node's `determineSpecificType`, which its argument and return-value errors quote. */
function describe(value: unknown): string {
  if (value === undefined || value === null) return String(value);
  if (typeof value === "function")
    return `function ${(value as { name?: string }).name || "<anonymous>"}`;
  if (typeof value === "object") {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    return name ? `an instance of ${name}` : "[object]";
  }
  let shown =
    typeof value === "string"
      ? `'${value.length > 28 ? value.slice(0, 25) + "..." : value}'`
      : // Objects, functions, undefined and null returned above.
        String(value as bigint | boolean | number | symbol);
  return `type ${typeof value} (${shown})`;
}

function codedError(Ctor: ErrorConstructor, code: string, message: string): Error {
  return Object.assign(new Ctor(message), { code });
}

export function registerHooks(hooks: unknown): ModuleHooks {
  // Destructured as node's is: null or undefined throws a plain TypeError, anything else is read.
  const { resolve, load } = hooks as { resolve?: unknown; load?: unknown };
  for (const [name, hook] of [
    ["resolve", resolve],
    ["load", load],
  ] as const) {
    if (hook !== undefined && typeof hook !== "function")
      throw codedError(
        TypeError,
        "ERR_INVALID_ARG_TYPE",
        `The "hooks.${name}" property must be of type function. Received ${describe(hook)}`,
      );
  }
  const registered = new ModuleHooks(
    resolve as ResolveHook | undefined,
    load as LoadHook | undefined,
  );
  chain.push(registered);
  return registered;
}

/** Whether any hook is registered; nothing else here runs otherwise. */
export function hooksActive(): boolean {
  return chain.length > 0;
}

function returnError(hook: string, message: string): Error {
  return codedError(
    TypeError,
    "ERR_INVALID_RETURN_PROPERTY_VALUE",
    `Expected ${message} from the "${hook}" hook but got`,
  );
}

/** node's checks, in node's order: `shortCircuit` first, whatever the hook returned. */
function checkResult(hook: "resolve" | "load", result: unknown, calledNext: boolean): void {
  if (
    !calledNext &&
    (result as { shortCircuit?: unknown } | null | undefined)?.shortCircuit !== true
  ) {
    const err = returnError(hook, `true to be returned for the "shortCircuit"`);
    err.message += ` ${describe((result as { shortCircuit?: unknown } | null | undefined)?.shortCircuit)}.`;
    throw err;
  }
  if (result === null || typeof result !== "object")
    throw codedError(
      TypeError,
      "ERR_INVALID_RETURN_VALUE",
      `Expected an object to be returned from the "${hook}" hook but got ${describe(result)}.`,
    );
  const r = result as ResolveResult & LoadResult;
  if (hook === "resolve" && typeof r.url !== "string") {
    const err = returnError(hook, `a URL string to be returned for the "url"`);
    err.message += ` ${describe(r.url)}.`;
    throw err;
  }
  if (
    hook === "load" &&
    r.source !== undefined &&
    r.source !== null &&
    typeof r.source !== "string" &&
    !ArrayBuffer.isView(r.source) &&
    !(r.source instanceof ArrayBuffer)
  ) {
    const err = returnError(
      hook,
      `a string, an ArrayBuffer, or a TypedArray to be returned for the "source"`,
    );
    err.message += ` ${describe(r.source)}.`;
    throw err;
  }
}

/**
 * Runs the chain from the newest hook down to `last`, node-worker's own step. A hook's `next`
 * takes a partial context, merged over the one the hook was given.
 */
function run<C extends object, R>(
  hook: "resolve" | "load",
  input: string,
  context: C,
  last: (input: string, context: C) => R,
): R {
  const step = (index: number, value: string, ctx: C): R => {
    let at = index;
    let fn: ((value: string, ctx: C, next: unknown) => R) | undefined;
    while (at >= 0 && fn === undefined) {
      fn = chain[at][hook] as typeof fn;
      at--;
    }
    if (fn === undefined) return last(value, ctx);
    let calledNext = false;
    const next = (nextValue: string, partial?: Partial<C>): R => {
      calledNext = true;
      return step(at, nextValue, partial === undefined ? ctx : ({ ...ctx, ...partial } as C));
    };
    const result = fn(value, ctx, next);
    checkResult(hook, result, calledNext);
    return result;
  };
  return step(chain.length - 1, input, context);
}

export function runResolve(
  specifier: string,
  context: ResolveContext,
  defaultResolve: (specifier: string, context: ResolveContext) => ResolveResult,
): ResolveResult {
  return run("resolve", specifier, context, defaultResolve);
}

export function runLoad(
  url: string,
  context: LoadContext,
  defaultLoad: (url: string, context: LoadContext) => LoadResult,
): LoadResult {
  return run("load", url, context, defaultLoad);
}

/** A loaded source as text, as node decodes one: a string as is, bytes as UTF-8. */
export function sourceText(source: unknown): string {
  if (typeof source === "string") return source;
  const bytes =
    source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : new Uint8Array(
          (source as ArrayBufferView).buffer,
          (source as ArrayBufferView).byteOffset,
          (source as ArrayBufferView).byteLength,
        );
  return new TextDecoder().decode(bytes);
}

export function unknownFormat(format: unknown, url: string): Error {
  return codedError(
    RangeError,
    "ERR_UNKNOWN_MODULE_FORMAT",
    `Unknown module format: ${String(format)} for URL ${url}`,
  );
}

/** A module URL `require` cannot load here: a scheme other than file: or node:. */
export function unsupportedUrl(url: string): Error {
  return codedError(
    Error,
    "ERR_BROWSER_NODE_UNSUPPORTED_MODULE_URL",
    `node-worker cannot load ${url}: a module hook may name a file: or node: URL, or for import() an http(s), blob or data URL`,
  );
}
