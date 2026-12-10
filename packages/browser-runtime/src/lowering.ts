// The release's ES modules, lowered once at image build for the thin
// layer. The browser then loads every module natively by URL; nothing parses JavaScript at runtime.
//
// The ES modules under an `IN_PLACE` prefix (`karst/dist/`) are lowered in place: the image holds
// the lowered text at the module's own path, so file reads of that path see the lowered text too.
// Every other lowered module is a twin under `browser/` beside its original, which file reads see.
// The build host's staging tree keeps every original, because host producers run it under native
// Node: in-place texts are returned to the image build (`substitutes`), which packs them in place of
// the originals, and are never written to staging. Every rewritten specifier is relative, so a
// lowered module does not depend on the image version that names its URL.
//
// Each module is rewritten as follows:
// - a literal specifier Node resolves to an ES module becomes the relative URL of its lowered module
//   (in place or twin);
//   to a CommonJS module, the URL of a facade that loads it through the layer's `require` (one
//   instance, Node's named exports by `cjs-module-lexer`); to JSON, the URL of the original file;
// - a builtin becomes the URL of its layer shim under `browser/layer/builtin/`; every builtin in
//   node-worker's list has one, used or not, so runtime code can share the image's instance;
// - a specifier Node cannot resolve becomes a stub that throws KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when it is evaluated;
// - `import.meta.url`, `.filename` and `.dirname` become constants for the module's guest path
//   (`guestPath`); `import.meta.resolve(...)` and computed `import(...)` call the layer with it.
//
// The per-module rewrite and the facade, shim and stub texts are node-worker's dependency-free
// `module/lower.ts` (`imageRules`); this file keeps the build's module graph, files and manifest.
//
// A module's guest path is where the runtime's filesystem holds it: `/runtime/<path>` (the lowered
// text when in place, else the original), except that the image's `starter/` tree is the project at
// `/workspace` (Pi's installed bundle runs from there).
//
// The layer contract, installed on `globalThis.__browserRuntime` before any lowered module runs:
//   builtin(name) -> { default, named }   named: every export name, or a KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE refusal
//   require(path)                         CommonJS load of an absolute guest path
//   import(specifier, parentUrl)          computed dynamic import from a lowered module
//   pending(promise)                      a literal dynamic import; the process stays alive
//                                         until it settles, as a pending load does in Node
//   resolve(specifier, parentUrl)         `import.meta.resolve` from a lowered module
//
// `browser/lowered.json` lists every lowered image path (ES modules and CommonJS facades), so the
// layer maps a computed import of `file:///runtime/<path>` to its lowered copy. Any other `file:`
// module was written at runtime and loads through browser-node's module system, which takes the
// lowered copy of each image file it reaches. Targets reached only through computed
// imports, such as sqlite-wasm's `dist/index.mjs`, are passed as extra entries.
//
// `copies` in the manifest names image trees that are byte-identical copies of lowered ones (copy
// prefix -> original prefix), verified here on the originals: the starter's installed `karst` release
// is the image's own. A copy of an in-place module holds the same lowered text in the image. The
// layer starts a process whose entry is such a copy's file on the original's lowered module.
//
// `inPlace` in the manifest lists the `IN_PLACE` prefixes. Every lowered module under one is an ES
// module, or the build fails: a CommonJS module's facade stays under `browser/`.
//
// `esModules` in the manifest lists the lowered ES modules (the other `modules` are CommonJS
// facades). `staticImports` and `dynamicImportTargets` map each lowered ES module to the lowered ES
// modules its static imports and its literal dynamic imports name. The layer follows them to know
// which lowered modules a Worker evaluated (the static graph of a start whose import settled), and
// which it may have loaded: a hooked import reuses the first and refuses the second, and a lowered
// module whose graph holds a file already loaded from its bytes is refused.
//
// A module's leading `#!` line is blanked to spaces before it is lexed and lowered
// (`blankHashbang`): es-module-lexer reads the line as code.
//
// `dynamicImports` in the manifest maps each image CommonJS file that browser-node's `import(`
// pre-filter matches to the offsets of its dynamic imports' `import` keywords (`dynamicImportOffsets`;
// `[]` for none). browser-node renames those keywords on every load, lexing the source to find them;
// the boot hands it these offsets instead while the file holds the image's bytes, so no image file is
// lexed at runtime. `typescript.js` (9 MB, matched on text inside a string, none) and pglite (real
// `import()` calls) are the cases that matter. Lowering runs after every other image file is staged,
// so the scan sees the whole image.
import { spawn } from "node:child_process";
import { sha256Hex } from "@karst/crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { init as initCjsLexer, parse as parseCjs } from "cjs-module-lexer";
import { init as initEsLexer, parse as parseEs } from "es-module-lexer";
// The build browser-node itself lexes with (`node/guest/module/cjs.ts`).
import { parse as parseEsJs } from "es-module-lexer/js";

import {
  blankHashbang,
  builtinShim,
  commonJsFacade,
  imageCommonJsLoad,
  imageRules,
  importedNames,
  lowerModule,
  unavailableStub,
} from "./node/guest/module/lower.js";
import { NODE_BUILTIN_EXPORTS } from "./node/guest/builtins/builtin-exports.js";
import { NODE_BUILTIN_MODULES } from "./node/guest/builtins/builtin-modules.js";

export const BROWSER_ROOT = "browser";
export const BROWSER_MANIFEST = `${BROWSER_ROOT}/lowered.json`;
/** Image path prefixes whose ES modules are lowered in place. */
const IN_PLACE: readonly string[] = Object.freeze(["karst/dist/"]);

/** The image path of lowered ES module `path`: its own path when in place, else its `browser/` twin. */
function loweredLocation(path: string): string {
  return IN_PLACE.some((prefix) => path.startsWith(prefix)) ? path : `${BROWSER_ROOT}/${path}`;
}
/** Guest path of the image root; `import.meta.url` constants name files under it. */
const RUNTIME_ROOT = "/runtime";
/** The image's starter tree, which the runtime mounts as the project. */
const STARTER = "starter/";
const WORKSPACE_ROOT = "/workspace";

/** The guest filesystem path of image path `path`. */
export function guestPath(path: string): string {
  return path.startsWith(STARTER)
    ? `${WORKSPACE_ROOT}/${path.slice(STARTER.length)}`
    : `${RUNTIME_ROOT}/${path}`;
}
const GRAPH_SCRIPT = fileURLToPath(new URL("../scripts/module-graph.mjs", import.meta.url));

interface GraphImport {
  readonly specifier: string;
  readonly path?: string;
  readonly builtin?: string;
  readonly external?: true;
  readonly unresolved?: string;
  /** A literal dynamic `import()`, not a static import. */
  readonly dynamic?: true;
}

interface GraphModule {
  readonly format: "module" | "commonjs" | "json" | "other";
  /** ESM only because an untyped `.js` file's syntax says so (Node's detection). */
  readonly bySyntax?: true;
  readonly imports: readonly GraphImport[];
}

export interface LoweringReport {
  readonly modules: number;
  readonly bytes: number;
  readonly builtins: readonly string[];
  readonly commonJsFacades: readonly string[];
  readonly unresolved: readonly { readonly module: string; readonly specifier: string }[];
  readonly computedImports: number;
  readonly metaResolve: number;
  /**
   * In-place lowered texts by image path, at each module's path and its copies' (`copies`). Staging
   * keeps the originals; the image packs these bytes in their place.
   */
  readonly substitutes: ReadonlyMap<string, Buffer>;
}

/**
 * Lowers every module reachable from `entries` (image paths): twins and layer files into
 * `<staging>/browser/`, in-place modules into the returned `substitutes`. `copies` maps an image
 * path prefix to the prefix of the tree it copies; every lowered module under the original prefix
 * must have a byte-identical file under the copy prefix, or the build fails.
 */
export async function lowerReleaseForBrowser(
  staging: string,
  entries: readonly string[],
  copies: Readonly<Record<string, string>> = {},
): Promise<LoweringReport> {
  await Promise.all([initEsLexer, initCjsLexer()]);
  const graph = await moduleGraph(staging, entries);
  // browser-node redirects only files that are ES modules by metadata (`.mjs`, or `.js` under
  // `"type": "module"`) to their lowered copies. A lowered module that is ESM only by
  // syntax would load as a second instance when runtime code reaches it, so it fails the build.
  const bySyntax = Object.entries(graph)
    .filter(([, module]) => module.format === "module" && module.bySyntax === true)
    .map(([path]) => path)
    .sort();
  if (bySyntax.length > 0) {
    throw new TypeError(
      `browser lowering: ES modules without "type": "module" or .mjs: ${bySyntax.join(", ")}`,
    );
  }
  const notInPlace = Object.entries(graph)
    .filter(
      ([path, module]) =>
        module.format === "commonjs" && IN_PLACE.some((prefix) => path.startsWith(prefix)),
    )
    .map(([path]) => path)
    .sort();
  if (notInPlace.length > 0) {
    throw new TypeError(
      `browser lowering: CommonJS modules under an in-place prefix: ${notInPlace.join(", ")}`,
    );
  }
  const builtins = new Set<string>();
  const facades: string[] = [];
  const unresolved: { module: string; specifier: string }[] = [];
  const stubs = new Map<string, Set<string>>();
  const staticImports: Record<string, string[]> = {};
  const dynamicImportTargets: Record<string, string[]> = {};
  let bytes = 0;
  let computedImports = 0;
  let metaResolve = 0;
  const substitutes = new Map<string, Buffer>();

  const write = async (path: string, text: string): Promise<void> => {
    const target = join(staging, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
    bytes += Buffer.byteLength(text);
  };

  for (const [path, module] of Object.entries(graph)) {
    if (module.format === "commonjs") {
      await write(`${BROWSER_ROOT}/${path}`, await imageCommonJsFacade(staging, path));
      facades.push(path);
      continue;
    }
    if (module.format !== "module") continue;
    const esTargets = (dynamic: boolean) =>
      [
        ...new Set(
          module.imports.flatMap((entry) =>
            entry.path !== undefined &&
            (entry.dynamic === true) === dynamic &&
            graph[entry.path]?.format === "module"
              ? [entry.path]
              : [],
          ),
        ),
      ].sort();
    const statics = esTargets(false);
    const dynamics = esTargets(true).filter((target) => !statics.includes(target));
    if (statics.length > 0) staticImports[path] = statics;
    if (dynamics.length > 0) dynamicImportTargets[path] = dynamics;
    const source = blankHashbang(await readFile(join(staging, path), "utf8"));
    const byIndex = new Map<string, GraphImport>(
      module.imports.map((entry) => [entry.specifier, entry]),
    );
    const self = loweredLocation(path);
    const rules = imageRules(path, guestPath(path), (specifier, statement) => {
      const resolved = byIndex.get(specifier);
      if (resolved === undefined)
        throw new TypeError(`${path}: import ${specifier} is missing from the module graph`);
      let target: string;
      if (resolved.builtin !== undefined) {
        if (!SHIMMED_BUILTINS.has(resolved.builtin))
          throw new TypeError(`${path}: unknown builtin ${specifier}`);
        builtins.add(resolved.builtin);
        target = builtinShimPath(resolved.builtin);
      } else if (resolved.path !== undefined) {
        const kind = graph[resolved.path]?.format;
        target =
          kind === "module"
            ? loweredLocation(resolved.path)
            : kind === "commonjs"
              ? `${BROWSER_ROOT}/${resolved.path}`
              : resolved.path;
      } else if (resolved.external) {
        return undefined;
      } else {
        unresolved.push({ module: path, specifier });
        const names = stubs.get(specifier) ?? new Set<string>();
        for (const name of importedNames(statement)) names.add(name);
        stubs.set(specifier, names);
        target = `${BROWSER_ROOT}/layer/unavailable/${stubName(specifier)}.js`;
      }
      return relativeUrl(self, target);
    });
    const text = lowerModule(source, parseEs(source)[0], rules);
    if (self === path) {
      const lowered = Buffer.from(text);
      substitutes.set(path, lowered);
      bytes += lowered.length;
    } else await write(self, text);
    computedImports += rules.computedImports;
    metaResolve += rules.metaResolve;
  }

  // Every builtin has its shim: runtime code that reaches a builtin can share the image's instance.
  // Its names are the fixed list's, not this Node's, so every build writes the same shims.
  for (const id of NODE_BUILTIN_MODULES) {
    const names = NODE_BUILTIN_EXPORTS[id];
    if (names === undefined)
      throw new TypeError(`browser lowering: no export names for builtin ${id}`);
    await write(builtinShimPath(id.replace(/^node:/u, "")), builtinShim(id, names));
  }
  for (const [specifier, names] of stubs) {
    await write(
      `${BROWSER_ROOT}/layer/unavailable/${stubName(specifier)}.js`,
      unavailableStub(specifier, names),
    );
  }
  const lowered = Object.entries(graph)
    .filter(([, module]) => module.format === "module" || module.format === "commonjs")
    .map(([path]) => path)
    .sort();
  for (const [copy, original] of Object.entries(copies)) {
    for (const path of lowered) {
      if (!path.startsWith(original)) continue;
      const copied = copy + path.slice(original.length);
      const bytes = await readFile(join(staging, copied)).catch(() => undefined);
      if (bytes === undefined || !bytes.equals(await readFile(join(staging, path))))
        throw new TypeError(`browser lowering: ${copied} is not a copy of ${path}`);
      const text = substitutes.get(path);
      if (text !== undefined) substitutes.set(copied, text);
    }
  }
  const dynamicImports = await commonJsDynamicImports(staging);
  await write(
    BROWSER_MANIFEST,
    `${JSON.stringify({
      schema: "karst.browser-lowered.v1",
      modules: lowered,
      copies,
      inPlace: IN_PLACE,
      dynamicImports,
      esModules: lowered.filter((path) => graph[path]!.format === "module"),
      staticImports: sortedKeys(staticImports),
      dynamicImportTargets: sortedKeys(dynamicImportTargets),
    })}\n`,
  );
  return {
    modules: Object.values(graph).filter((module) => module.format === "module").length,
    bytes,
    builtins: [...builtins].sort(),
    commonJsFacades: facades.sort(),
    unresolved,
    computedImports,
    metaResolve,
    substitutes,
  };
}

/** `record` with its keys in code-unit order, so the manifest's bytes do not depend on visiting order. */
function sortedKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/**
 * browser-node's `import(` pre-filter (`node/guest/module/cjs.ts`): `import` followed by
 * a call or a comment. A CommonJS source it matches is lexed on every load.
 */
const IMPORT_CALL = /\bimport\s*(?:\(|\/[*/])/u;
/** es-module-lexer's `ImportType.Dynamic`. */
const DYNAMIC_IMPORT = 2;
type Scope = "module" | "commonjs" | "invalid";

/**
 * The CommonJS source browser-node renames `import()` in: the file's UTF-8 text (a BOM kept) with a
 * leading `#!` line dropped up to its line break (`stripShebang`, `node/guest/module/resolve.ts`).
 */
function runtimeSource(text: string): string {
  if (!text.startsWith("#!")) return text;
  let index = text.indexOf("\n", 2);
  if (index === -1) return "";
  if (text[index - 1] === "\r") index--;
  return text.slice(index);
}

/**
 * The offsets of the `import` keyword of each dynamic import in the CommonJS file text `text`, as
 * browser-node slices its source (UTF-16 indices into `runtimeSource(text)`), or undefined when the
 * pre-filter does not match it and browser-node never lexes it. Throws when es-module-lexer rejects
 * the source: browser-node refuses to load such a file, and offsets would skip that refusal.
 */
export function dynamicImportOffsets(text: string, path: string): number[] | undefined {
  const source = runtimeSource(text);
  if (!IMPORT_CALL.test(source)) return undefined;
  let imports;
  try {
    // As browser-node lexes it: a leading BOM becomes a space, so offsets stay the source's.
    imports = parseEsJs(source.charCodeAt(0) === 0xfeff ? ` ${source.slice(1)}` : source, path)[0];
  } catch (error) {
    throw new TypeError(
      `browser lowering: es-module-lexer rejects CommonJS file ${path}: ${(error as Error).message}`,
      { cause: error },
    );
  }
  return imports.filter((item) => item.t === DYNAMIC_IMPORT).map((item) => item.ss);
}

/**
 * `dynamicImportOffsets` for every image CommonJS file (`.cjs`, or `.js` outside a `"type": "module"`
 * package) the pre-filter matches, by image path, sorted. The lowered tree under `browser/` is native
 * ESM and is not scanned.
 */
async function commonJsDynamicImports(staging: string): Promise<Record<string, number[]>> {
  const scopes = new Map<string, Scope>();
  /** The `.js` format `dir`'s nearest `package.json` gives; Node refuses a `.js` under one that does not parse. */
  const scope = async (dir: string): Promise<Scope> => {
    const known = scopes.get(dir);
    if (known !== undefined) return known;
    let text: string | undefined;
    try {
      text = await readFile(join(dir, "package.json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let found: Scope;
    if (text === undefined) found = dir === staging ? "commonjs" : await scope(dirname(dir));
    else {
      try {
        found = (JSON.parse(text) as { type?: unknown }).type === "module" ? "module" : "commonjs";
      } catch {
        found = "invalid";
      }
    }
    scopes.set(dir, found);
    return found;
  };
  const found: [string, number[]][] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) {
        if (path !== BROWSER_ROOT) await walk(join(dir, entry.name), `${path}/`);
        continue;
      }
      if (
        !entry.isFile() ||
        !(
          entry.name.endsWith(".cjs") ||
          (entry.name.endsWith(".js") && (await scope(dir)) === "commonjs")
        )
      ) {
        continue;
      }
      const offsets = dynamicImportOffsets(await readFile(join(dir, entry.name), "utf8"), path);
      if (offsets !== undefined) found.push([path, offsets]);
    }
  };
  await walk(staging, "");
  return Object.fromEntries(found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function moduleGraph(
  staging: string,
  entries: readonly string[],
): Promise<Record<string, GraphModule>> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ["--experimental-import-meta-resolve", GRAPH_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", fail);
    child.on("close", (code) => {
      if (code !== 0) {
        fail(new Error(`browser module graph exited ${code}: ${stderr}`));
        return;
      }
      done(
        (
          JSON.parse(Buffer.concat(out).toString("utf8")) as {
            modules: Record<string, GraphModule>;
          }
        ).modules,
      );
    });
    child.stdin.end(JSON.stringify({ root: staging, entries }));
  });
}

/** `from` and `to` are image paths of modules; the result is a URL relative to `from`. */
export function relativeUrl(from: string, to: string): string {
  const path = posix.relative(posix.dirname(from), to);
  return path.startsWith("../") ? path : `./${path}`;
}

/**
 * ESM facade for an image CommonJS module: one instance through the layer's `require`, named exports
 * as Node derives them (`cjs-module-lexer`, following re-exports).
 */
async function imageCommonJsFacade(staging: string, path: string): Promise<string> {
  return commonJsFacade(
    imageCommonJsLoad(guestPath(path)),
    await commonJsNames(staging, join(staging, path), new Set()),
  );
}

async function commonJsNames(
  staging: string,
  file: string,
  seen: Set<string>,
): Promise<Set<string>> {
  const names = new Set<string>();
  if (seen.has(file)) return names;
  seen.add(file);
  const { exports, reexports } = parseCjs(await readFile(file, "utf8"));
  for (const name of exports) names.add(name);
  const require = createRequire(file);
  for (const specifier of reexports) {
    let target: string;
    try {
      target = require.resolve(specifier);
    } catch {
      continue;
    }
    if (!target.startsWith(staging) || !/\.c?js$/u.test(target)) continue;
    for (const name of await commonJsNames(staging, target, seen)) names.add(name);
  }
  return names;
}

/** The builtins with a shim, by name without the `node:` scheme. */
const SHIMMED_BUILTINS = new Set(NODE_BUILTIN_MODULES.map((id) => id.replace(/^node:/u, "")));

/** The image path of builtin `name`'s shim (`name` without the `node:` scheme, as the module graph gives it). */
function builtinShimPath(name: string): string {
  return `${BROWSER_ROOT}/layer/builtin/${name}.js`;
}

function stubName(specifier: string): string {
  return `${specifier.replace(/[^A-Za-z0-9._-]/gu, "_")}-${sha256Hex(specifier).slice(0, 8)}`;
}
