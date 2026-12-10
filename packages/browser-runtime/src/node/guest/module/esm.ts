// The ES module entry points and node's default `resolve` and `load` steps. Every ES module is
// loaded natively by the browser (native.ts); this file holds what the CommonJS runtime and the
// hooks chain call into.

import { formatByMetadata, formatBySyntax, importedFile, readModuleBytes } from "./resolve";
import {
  type LoadContext,
  type LoadResult,
  type ResolveContext,
  type ResolveResult,
  sourceText,
} from "./hooks";
import { nodeBuiltinName } from "../builtins/builtin-names";
import { BROWSER_URL } from "./redirect";
import { CWD } from "../state";
import internalModules from "../builtins";
import { importEntry, importModule } from "./native";

/** A URL scheme, which a module id that is a path or a builtin's name never starts with. */
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/** The run's initializer or entry module (`main`: the entry, whose `import.meta.main` is true). */
export function esmImport(src: string, main = false) {
  return main ? importEntry(src) : importModule(src, undefined);
}

/**
 * `import(specifier)` from the CommonJS module at `parent`: resolved against it, through the same
 * module system as an ES module's `import()`, and pending work while it loads. As node's, it never
 * throws synchronously; a bad specifier rejects.
 */
export function esmImportFrom(
  specifier: unknown,
  parent: string,
  options?: unknown,
): Promise<unknown> {
  return importModule(specifier, parentUrlOf(parent), options);
}

function importAttributeError(code: string, message: string): Error {
  return Object.assign(new TypeError(message), { code });
}

/**
 * node's import attributes for `import(id, options)`: `options.with.type` must be `"json"` exactly
 * when the target is a JSON file, and is the only attribute with a meaning.
 */
export function importAttributes(options: unknown): { type?: unknown } {
  if (options === undefined) return {};
  if (options === null || typeof options !== "object")
    throw new TypeError("The second argument to import() must be an object");
  const attributes = (options as { with?: unknown }).with;
  if (attributes === undefined) return {};
  if (attributes === null || typeof attributes !== "object")
    throw new TypeError("The 'with' option must be an object");
  return { type: (attributes as { type?: unknown }).type };
}

/** node's rule: `type` must be `"json"` exactly when the module is JSON, and nothing else is known. */
export function checkAttributeType(type: unknown, url: string, json: boolean): void {
  if (type !== undefined && type !== "json")
    throw importAttributeError(
      "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
      // oxlint-disable-next-line typescript/no-base-to-string -- node's message quotes the value's ToString
      `Import attribute "type" with value "${String(type)}" is not supported in ${url}`,
    );
  if (json && type !== "json")
    throw importAttributeError(
      "ERR_IMPORT_ATTRIBUTE_MISSING",
      `Module "${url}" needs an import attribute of "type: json"`,
    );
  if (!json && type === "json")
    throw importAttributeError(
      "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE",
      `Module "${url}" is not of type "json"`,
    );
}

/** The file a file: URL names, its query and fragment dropped, or `id` itself for any other id. */
function filePathOf(id: string): string {
  return id.startsWith("file:") ? internalModules.url.fileURLToPath(id) : id;
}

/**
 * A relative, absolute or file: specifier split at its query or fragment, as node parses it as a URL;
 * the suffix is "" when there is none. A bare or `#` specifier has none.
 */
function splitUrlSuffix(specifier: string): [string, string] {
  if (specifier.startsWith("file:")) {
    const parsed = new URL(specifier);
    const suffix = parsed.search + parsed.hash;
    return suffix === "" ? [specifier, ""] : [internalModules.url.fileURLToPath(parsed), suffix];
  }
  if (!specifier.startsWith("./") && !specifier.startsWith("../") && !specifier.startsWith("/"))
    return [specifier, ""];
  const at = specifier.search(/[?#]/);
  return at === -1 ? [specifier, ""] : [specifier.slice(0, at), specifier.slice(at)];
}

function parentUrlOf(parent: string | undefined): string | undefined {
  if (parent === undefined) return undefined;
  return SCHEME.test(parent) ? parent : internalModules.url.pathToFileURL(parent).href;
}

/** node-worker's own resolution, as the last step of the hooks' `resolve` chain. */
export function defaultResolve(specifier: string, context: ResolveContext): ResolveResult {
  const importAttributes = context.importAttributes;
  if (BROWSER_URL.test(specifier)) return { url: specifier, format: undefined, importAttributes };
  const parent = context.parentURL;
  const basedir =
    parent !== undefined && parent.startsWith("file:")
      ? internalModules.path.dirname(internalModules.url.fileURLToPath(parent))
      : CWD;
  const [target, suffix] = splitUrlSuffix(specifier);
  const file = importedFile(target, basedir);
  if (file === null) {
    const bare = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
    return {
      url: "node:" + (nodeBuiltinName(specifier) ?? bare),
      format: undefined,
      importAttributes,
    };
  }
  return {
    url: internalModules.url.pathToFileURL(file).href + suffix,
    format: formatByMetadata(file),
    importAttributes,
  };
}

/** node-worker's own loading, as the last step of the hooks' `load` chain: the file's bytes. */
export function defaultLoad(url: string, context: LoadContext): LoadResult {
  if (url.startsWith("node:")) return { format: "builtin", source: null, responseURL: url };
  if (BROWSER_URL.test(url))
    return { format: context.format ?? "module", source: null, responseURL: url };
  if (!url.startsWith("file:"))
    throw Object.assign(
      new Error(
        `Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. Received protocol '${new URL(url).protocol}'`,
      ),
      { code: "ERR_UNSUPPORTED_ESM_URL_SCHEME" },
    );
  const path = filePathOf(url);
  const source = readModuleBytes(path);
  const format =
    context.format ?? formatByMetadata(path) ?? formatBySyntax(path, sourceText(source));
  return { format, source, responseURL: url };
}
