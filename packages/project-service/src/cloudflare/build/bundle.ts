/**
 * The tab build's bundler plugin: every import resolves through `@karst/dependencies`' resolver
 * over the package view (`packages.ts`) under the target's conditions, and every file loads from
 * it. The client takes Vite's client set (`module`, `browser`, `production`) and `solid`, with the
 * `browser` field; the Worker takes `@cloudflare/vite-plugin`'s set and `solid`, without it, and
 * leaves Node builtins and `cloudflare:` modules to the Worker runtime (`nodejs_compat`). A
 * resolved script file inside a package carries its package's `sideEffects` (esbuild's semantics),
 * which esbuild does not read itself for a plugin's result.
 */
import type { BrowserBundlerProvider } from "@karst/browser-runtime/providers";
import { joinPath, normalizePath, readText, type FileStore } from "@karst/dependencies/files";
import {
  WORKER_IMPORT_CONDITIONS,
  WORKER_REQUIRE_CONDITIONS,
  resolveImport,
  type ManifestMemo,
} from "@karst/dependencies/resolver";

import type { CloudflareDeployError } from "../deploy-error.js";
import { buildUnsupported, isBuildRefusal } from "./refusal.js";

export type BuildTarget = "client" | "server";
type BuildOptions = Parameters<BrowserBundlerProvider["build"]>[0];
export type BundlerPlugin = NonNullable<BuildOptions["plugins"]>[number];
type Loader = "js" | "jsx" | "ts" | "tsx" | "json" | "css" | "file" | "empty" | "text";

/** Vite 8's client conditions in a production build, and the Solid plugin's `solid`. */
const CLIENT_IMPORT_CONDITIONS = ["solid", "module", "browser", "production", "import", "default"];
const CLIENT_REQUIRE_CONDITIONS = ["module", "browser", "production", "require", "default"];
export const CONDITIONS: Readonly<
  Record<BuildTarget, Readonly<Record<"import" | "require", readonly string[]>>>
> = {
  client: { import: CLIENT_IMPORT_CONDITIONS, require: CLIENT_REQUIRE_CONDITIONS },
  server: { import: WORKER_IMPORT_CONDITIONS, require: WORKER_REQUIRE_CONDITIONS },
};

const LOADERS: Readonly<Record<string, Loader>> = {
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".json": "json",
  ".css": "css",
};
const ASSET = /\.(?:woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico|wasm)$/u;

export function loaderFor(path: string): Loader | undefined {
  const extension = /\.[^./]+$/u.exec(path)?.[0];
  if (extension !== undefined && Object.hasOwn(LOADERS, extension)) return LOADERS[extension];
  return ASSET.test(path) ? "file" : undefined;
}

/** A loaded module: its text or bytes and the loader that reads it. */
export interface LoadedModule {
  readonly contents: string | Uint8Array;
  readonly loader: Loader;
}

export interface GraphOptions {
  readonly files: FileStore;
  /** The tree's root in `files` (`/build` in the package view). */
  readonly root: string;
  readonly target: BuildTarget;
  /** Bare specifiers the tree maps to its own files (the exporter's `resolve.alias`), to view paths. */
  readonly aliases: ReadonlyMap<string, string>;
  /** A virtual module's loader by id, or undefined when `id` is not one; resolving never loads. */
  readonly virtual: (id: string) => (() => LoadedModule | Promise<LoadedModule>) | undefined;
  /** Rewrites a file the default load reads; undefined keeps it. */
  readonly load?: (path: string, text: string, loader: Loader) => Promise<LoadedModule | undefined>;
  /** Rewrites one resolved specifier (Solid's client build-stamp runtime); undefined keeps it. */
  readonly redirect?: (specifier: string, importer: string) => string | undefined;
}

const VIRTUAL = "karst-virtual";
/** Every path. The bundler reads filters as Go regular expressions, which take no `u` flag. */
// oxlint-disable-next-line eslint/require-unicode-regexp -- Go regular expression syntax
const ANY = /.*/;

/**
 * Where a graph plugin keeps the first coded refusal it met: the bundler reports a plugin's throw
 * as text, so the build rethrows this one when the bundler fails.
 */
export interface RefusalSink {
  first?: CloudflareDeployError;
}

/** Runs a plugin callback, keeping a coded refusal in `sink` and answering the bundler with its text. */
function guarded<A, R>(sink: RefusalSink, callback: (args: A) => Promise<R>) {
  return async (args: A): Promise<R | { errors: { text: string }[] }> => {
    try {
      return await callback(args);
    } catch (error) {
      if (!isBuildRefusal(error)) throw error;
      sink.first ??= error;
      return { errors: [{ text: error.message }] };
    }
  };
}

/** The bundler plugin that resolves and loads the whole graph from the view. */
export function graphPlugin(options: GraphOptions, sink: RefusalSink): BundlerPlugin {
  const manifests: ManifestMemo = new Map();
  const sideEffectFree = sideEffectsOf(options.files, manifests);
  /** A file result: a package's script file the package declares free of side effects is marked so. */
  const file = async (path: string) =>
    (await sideEffectFree(path)) ? { path, sideEffects: false } : { path };
  return {
    name: "karst-cloudflare-build",
    setup(build) {
      build.onResolve(
        { filter: ANY },
        guarded(sink, async (args) => {
          const specifier = options.redirect?.(args.path, args.importer) ?? args.path;
          if (options.virtual(specifier) !== undefined)
            return { path: specifier, namespace: VIRTUAL };
          const alias = options.aliases.get(specifier);
          if (alias !== undefined) return { path: alias };
          if (specifier.startsWith("cloudflare:")) {
            if (options.target === "server") return { path: specifier, external: true };
            throw buildUnsupported(
              args.importer,
              `import ${specifier}`,
              "a Worker module reached the client build",
            );
          }
          const dir = args.resolveDir === "" ? options.root : args.resolveDir;
          // A stylesheet's URL to a scheme, a fragment or the site root stays as written.
          if (args.kind === "url-token" && /^(?:[a-z]+:|#|\/)/u.test(specifier))
            return { path: specifier, external: true };
          if (args.kind === "import-rule" && /^[a-z]+:/u.test(specifier))
            return { path: specifier, external: true };
          if (
            /^\.{0,2}\//u.test(specifier) &&
            (dir === options.root || dir.startsWith(`${options.root}/`)) &&
            !dir.includes("/node_modules/")
          ) {
            const own = await treeFile(options.files, joinPath(dir, specifier));
            if (own !== undefined) return file(own);
          }
          const kind =
            args.kind === "require-call" || args.kind === "require-resolve" ? "require" : "import";
          const resolved = await resolveImport(
            options.files,
            specifier,
            dir,
            kind,
            manifests,
            CONDITIONS[options.target][kind],
            options.target === "client",
          );
          if (resolved.kind === "file") return file(resolved.path);
          if (resolved.kind === "empty") return { path: specifier, namespace: "karst-empty" };
          if (resolved.reason === "builtin" && options.target === "server")
            return {
              path: specifier.startsWith("node:") ? specifier : `node:${specifier}`,
              external: true,
            };
          throw buildUnsupported(
            displayPath(options.root, args.importer),
            `import ${specifier}`,
            `it does not resolve for the ${options.target === "client" ? "browser" : "Worker"} (${resolved.detail})`,
          );
        }),
      );
      build.onLoad({ filter: ANY, namespace: "karst-empty" }, () => ({
        contents: "",
        loader: "js",
      }));
      build.onLoad(
        { filter: ANY, namespace: VIRTUAL },
        guarded(sink, async (args) => {
          const loaded = await options.virtual(args.path)!();
          return { contents: loaded.contents, loader: loaded.loader, resolveDir: options.root };
        }),
      );
      build.onLoad(
        { filter: ANY },
        guarded(sink, async (args) => {
          const loader = loaderFor(args.path);
          if (loader === undefined)
            throw buildUnsupported(
              displayPath(options.root, args.path),
              "a file of this type",
              "the build has no loader for it",
            );
          if (loader === "file")
            return { contents: await options.files.readFile(args.path), loader };
          const text = await readText(options.files, args.path);
          const loaded = await options.load?.(args.path, text, loader);
          return loaded ?? { contents: text, loader };
        }),
      );
    },
  };
}

/** The loaders a package's `sideEffects` governs; a stylesheet or asset is always kept, as Vite keeps it. */
const SCRIPT_LOADERS = new Set<Loader | undefined>(["js", "jsx", "ts", "tsx"]);

/**
 * Whether a file is a package's script file its `package.json` `sideEffects` declares free of side
 * effects. The field reads as esbuild reads it (`internal/resolver/package_json.go`, after
 * webpack): `false` marks every file; an array lists the files that have side effects and marks
 * every other, each entry a path relative to the package directory (one without `/` matches at any
 * depth) with `?` (one character), `*` (within a segment) and `**` (a whole segment: any number of
 * segments) as wildcards; `true`, an absent field or another value marks none, and so does an
 * array with a brace or a class, which Vite expands and esbuild does not. The package is the
 * directory under the path's last `node_modules`, as Vite finds it (esbuild takes the nearest
 * `package.json`); a tree file has none. Each manifest is read once.
 */
export function sideEffectsOf(
  files: FileStore,
  manifests: ManifestMemo = new Map(),
): (path: string) => Promise<boolean> {
  const packages = new Map<string, Promise<((path: string) => boolean) | undefined>>();
  const free = async (root: string) => {
    const manifest: unknown = await (
      manifests.get(root) ?? readText(files, `${root}/package.json`).then(JSON.parse)
    ).catch(() => undefined);
    const field = (manifest as { sideEffects?: unknown } | null | undefined)?.sideEffects;
    if (field === false) return () => true;
    if (!Array.isArray(field)) return undefined;
    const entries = field.filter((entry): entry is string => typeof entry === "string");
    // Vite expands braces and classes, esbuild reads them literally: such a package marks nothing.
    if (entries.some((entry) => /[{[]/u.test(entry))) return undefined;
    const patterns = entries.map((entry) =>
      globRegExp(normalizePath(`${root}/${entry.includes("/") ? entry : `**/${entry}`}`)),
    );
    return (path: string) => !patterns.some((pattern) => pattern.test(path));
  };
  return async (path) => {
    const root = packageRootOf(path);
    if (root === undefined || !SCRIPT_LOADERS.has(loaderFor(path))) return false;
    let pending = packages.get(root);
    if (pending === undefined) packages.set(root, (pending = free(root)));
    return (await pending)?.(path) ?? false;
  };
}

/** The package directory under a path's last `node_modules` (`/i/3/node_modules/@s/p`), or undefined. */
function packageRootOf(path: string): string | undefined {
  const marker = "/node_modules/";
  const at = path.lastIndexOf(marker);
  if (at < 0) return undefined;
  const rest = path.slice(at + marker.length).split("/");
  const parts = rest[0]!.startsWith("@") ? 2 : 1;
  if (rest.length <= parts || rest.slice(0, parts).includes("")) return undefined;
  return `${path.slice(0, at)}${marker}${rest.slice(0, parts).join("/")}`;
}

/**
 * esbuild's `globstarToEscapedRegexp`: `?` is any one character, a run of `*` within a segment
 * stays within it, a `**` segment with its `/` matches any number of whole segments, and every
 * other character is literal.
 */
function globRegExp(glob: string): RegExp {
  let source = "^";
  for (let at = 0; at < glob.length; at += 1) {
    const char = glob[at]!;
    if (char === "?") source += ".";
    else if (char !== "*") source += /[\\^$.+|()[\]{}]/u.test(char) ? `\\${char}` : char;
    else {
      const start = at;
      while (glob[at + 1] === "*") at += 1;
      const before = glob[start - 1];
      const after = glob[at + 1];
      if (
        at > start &&
        (before === undefined || before === "/") &&
        (after === undefined || after === "/")
      ) {
        source += "(?:[^/]*(?:/|$))*";
        at += 1;
      } else source += "[^/]*";
    }
  }
  return new RegExp(`${source}$`, "u");
}

/** Vite's `resolve.extensions`, in its order, tried on a tree module's relative import. */
const TREE_EXTENSIONS = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];

/** The tree file a relative import names, as Vite finds it (`./a` is `./a.ts` before `./a.tsx`; `./a.js` may be `./a.ts`). */
async function treeFile(files: FileStore, path: string): Promise<string | undefined> {
  const stem = path.replace(/\.[cm]?js$/u, "");
  const candidates = [
    path,
    ...TREE_EXTENSIONS.map((extension) => `${stem}${extension}`),
    ...TREE_EXTENSIONS.map((extension) => `${path}/index${extension}`),
  ];
  for (const candidate of candidates)
    if ((await files.stat(candidate))?.kind === "file") return candidate;
  return undefined;
}

/** A path as the tree names it (`src/app.tsx`), or the package path. */
export function displayPath(root: string, path: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}
