// The host's loader settings, `require("browser-node/loader")`. Not a node builtin, and spelled so
// nobody could think it is (as `browser-node/channel`). Each is set once per worker: it is part of
// how the process was booted, not something a program may swap later.
//
// - `setRedirect(fn)`: a host that has a browser-loadable copy of a module — an image's lowered
//   module, in place or a twin under `browser/` — names its URL for the file's path, and the native
//   loader (native.ts) hands out that URL instead of the file's module route, while no hook is
//   registered (`hooksActive`, the predicate the host's own choices of a lowered copy use as well).
// - `setInstanceCheck(fn)`: before every load of a `file:` module from its bytes, whatever its
//   query, fragment or hooks, the native loader asks `fn(path, reusable)`. `reusable` is true for a
//   hooked load of the file as itself (no query or fragment); only then may the host answer the URL
//   of its lowered copy of the file in this Worker, when the copy is known to have been evaluated,
//   which is reused (node reuses a module loaded before a hook was registered). Otherwise it answers
//   undefined, and the file loads from its bytes, or throws its coded refusal: when the copy may
//   have been loaded (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `second-module-instance`), or when the file's bytes are a module's
//   lowered text, not its original (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `lowered-in-place`). To know which, the host reads
//   `evaluated(url)`: whether an import of that browser URL in this Worker settled, so its static
//   graph ran. Before it starts a lowered module it reads `loadedFromBytes(path)`: whether the
//   native loader handed out the file at `path` from its bytes (a route URL, whatever format a hook
//   reported), so that file must not run as a lowered copy too.
// - `setDynamicImportOffsets(fn)`: a host that lexed a CommonJS file at build answers, for its path
//   while the file holds those bytes, the offsets of its dynamic imports' `import` keywords (`[]`
//   for none), and the CommonJS loader renames them without lexing the source (see cjs.ts).

import { hooksActive } from "./hooks";
import { layerRefusal } from "../layer-refusal";

export { layerRefusal };
import { nodePrimordials as p } from "../node-primordials";

type Redirect = (path: string) => string | undefined;

let redirect: Redirect | undefined;

/** URLs only the browser's loader can fetch: node refuses these schemes, a host page serves them. */
export const BROWSER_URL = /^(?:https?|blob|data):/i;

function loaderError(code: string, message: string): Error {
  return Object.assign(new TypeError(message), { code });
}

export function setRedirect(fn: unknown): void {
  if (typeof fn !== "function")
    throw loaderError(
      "ERR_INVALID_ARG_TYPE",
      `The "redirect" argument must be of type function. Received type ${typeof fn}`,
    );
  if (redirect !== undefined)
    throw loaderError(
      "ERR_BROWSER_NODE_LOADER_REDIRECT_SET",
      "node-worker's ES-module redirect is already set",
    );
  redirect = fn as Redirect;
}

let dynamicImportOffsets: ((path: string) => unknown) | undefined;

export function setDynamicImportOffsets(fn: unknown): void {
  if (typeof fn !== "function")
    throw loaderError(
      "ERR_INVALID_ARG_TYPE",
      `The "offsets" argument must be of type function. Received type ${typeof fn}`,
    );
  if (dynamicImportOffsets !== undefined)
    throw loaderError(
      "ERR_BROWSER_NODE_LOADER_DYNAMIC_IMPORT_OFFSETS_SET",
      "node-worker's dynamic-import offsets are already set",
    );
  dynamicImportOffsets = fn as (path: string) => unknown;
}

/**
 * The offsets of the dynamic imports' `import` keywords the host names for the CommonJS source at
 * `path`, or undefined to lex the source. Anything else is refused, coded; cjs.ts checks each offset.
 */
export function hostDynamicImportOffsets(path: string): readonly unknown[] | undefined {
  if (dynamicImportOffsets === undefined) return undefined;
  const offsets = dynamicImportOffsets(path);
  if (offsets === undefined || p.ArrayIsArray(offsets))
    return offsets as readonly unknown[] | undefined;
  throw loaderError(
    "ERR_BROWSER_NODE_CJS_IMPORT_OFFSETS",
    `node-worker's dynamic-import offsets for ${path} are ${typeof offsets}; expected an array or undefined`,
  );
}

/**
 * The browser URL the host names for the ES module at `path`, or undefined to load it from the file.
 */
export function redirectedUrl(path: string): string | undefined {
  if (redirect === undefined) return undefined;
  const url = redirect(path);
  if (url === undefined) return undefined;
  if (typeof url !== "string" || !BROWSER_URL.test(url))
    throw loaderError(
      "ERR_BROWSER_NODE_LOADER_REDIRECT",
      `node-worker's ES-module redirect named ${String(url)} for ${path}; expected an http(s), blob or data URL or undefined`,
    );
  return url;
}

let instanceCheck: ((path: string, reusable: boolean) => unknown) | undefined;
/** Browser URLs whose import settled in this Worker. */
const evaluatedUrls = new Set<string>();
/** Files the native loader handed out from their bytes, by a URL without a query or fragment. */
const fromBytes = new Set<string>();

export function markEvaluated(url: string): void {
  evaluatedUrls.add(url);
}

export function evaluated(url: unknown): boolean {
  return evaluatedUrls.has(String(url));
}

export function markLoadedFromBytes(path: string): void {
  fromBytes.add(path);
}

function loadedFromBytes(path: unknown): boolean {
  return fromBytes.has(String(path));
}

function setInstanceCheck(fn: unknown): void {
  if (typeof fn !== "function")
    throw loaderError(
      "ERR_INVALID_ARG_TYPE",
      `The "check" argument must be of type function. Received type ${typeof fn}`,
    );
  if (instanceCheck !== undefined)
    throw loaderError(
      "ERR_BROWSER_NODE_LOADER_INSTANCE_CHECK_SET",
      "node-worker's instance check is already set",
    );
  instanceCheck = fn as (path: string, reusable: boolean) => unknown;
}

/**
 * Asked before the file at `path` loads from its bytes (`setInstanceCheck`): the URL of the host's
 * evaluated lowered copy of it to reuse, only when `reusable`; undefined to load the file from its
 * bytes. The host throws its refusal itself; any other answer is refused, coded.
 */
export function loweredInstance(path: string, reusable: boolean): string | undefined {
  if (instanceCheck === undefined) return undefined;
  const url = instanceCheck(path, reusable);
  if (url === undefined) return undefined;
  if (!reusable || typeof url !== "string" || !BROWSER_URL.test(url))
    throw loaderError(
      "ERR_BROWSER_NODE_LOADER_INSTANCE_CHECK",
      // oxlint-disable-next-line typescript/no-base-to-string -- names whatever the misconfigured hook returned
      `node-worker's instance check named ${String(url)} for ${path}; expected ${reusable ? "an http(s), blob or data URL or undefined" : "undefined"}`,
    );
  return url;
}

export const loaderModule = {
  setRedirect,
  setDynamicImportOffsets,
  setInstanceCheck,
  hooksActive,
  evaluated,
  loadedFromBytes,
};
