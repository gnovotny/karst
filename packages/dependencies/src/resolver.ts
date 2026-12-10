/**
 * The installed-package resolver, over the installer's file interface (`files.ts`). It resolves
 * one import edge the way a bundler does: `node_modules` lookup walking up from the importer (pnpm
 * links followed to their real directory), `exports` and `imports` with a condition set, the
 * `browser` field in both forms when the set holds `browser`, `module`/`main`, and extension and
 * `index` probing. The default sets are a browser build's (`IMPORT_CONDITIONS`,
 * `REQUIRE_CONDITIONS`); a Cloudflare Worker build passes `WORKER_IMPORT_CONDITIONS`. It is
 * independent of esbuild; the client build wraps it as a plugin and maps failures to diagnostic
 * codes.
 *
 * Paths are absolute POSIX paths. Resolved paths are real (no links) when `resolveDir` is: a
 * package directory is resolved through `realpath`, and everything under it is reached by plain
 * joins. Pass the directory of a file this resolver returned, or a directory outside any link.
 */
import { exports as matchExports, imports as matchImports } from "resolve.exports";

import { dirnameOf, joinPath, normalizePath, readText, type FileStore } from "./files.js";

/** `import`: static and dynamic `import`; `require`: `require()` calls. */
export type ImportKind = "import" | "require";

/** The installed package a resolved file belongs to. `root` is its real directory. */
export interface InstalledPackage {
  readonly name: string;
  readonly version: string;
  readonly root: string;
}

export type ResolveFailureReason =
  /** No file, directory or package answers the specifier. */
  | "not-found"
  /** The package's `exports` or `imports` has no entry for the subpath under the edge's conditions. */
  | "no-matching-export"
  /** A Node builtin with no `browser` replacement and no installed package of that name. */
  | "builtin"
  /** A `package.json` on the path is not valid JSON, or its `browser` map holds a value that is neither a path nor `false`. */
  | "invalid-package-json";

export interface ResolveFailure {
  readonly kind: "failure";
  readonly reason: ResolveFailureReason;
  readonly specifier: string;
  readonly resolveDir: string;
  /** The package whose manifest the failure concerns, when there is one. */
  readonly package?: InstalledPackage;
  readonly detail: string;
}

export type Resolution =
  | { readonly kind: "file"; readonly path: string; readonly package: InstalledPackage | undefined }
  /** A `browser` field mapped the edge to `false`: the importer gets an empty module. */
  | { readonly kind: "empty"; readonly package: InstalledPackage | undefined }
  | ResolveFailure;

export const IMPORT_CONDITIONS: readonly string[] = [
  "browser",
  "solid",
  "module",
  "import",
  "default",
];
export const REQUIRE_CONDITIONS: readonly string[] = ["browser", "require", "default"];
/**
 * A Cloudflare Worker's server build: `@cloudflare/vite-plugin` 1.68.0's set (`workerd`, `worker`,
 * `module`, `browser`, `production`) and the Solid plugin's `solid`. Its `browser` is a condition
 * only: a server environment applies no `browser` field (`browserField: false`).
 */
export const WORKER_IMPORT_CONDITIONS: readonly string[] = [
  "solid",
  "workerd",
  "worker",
  "module",
  "browser",
  "production",
  "import",
  "default",
];
export const WORKER_REQUIRE_CONDITIONS: readonly string[] = [
  "workerd",
  "worker",
  "module",
  "browser",
  "production",
  "require",
  "default",
];

const MAIN_FIELDS: Readonly<Record<ImportKind, readonly string[]>> = {
  import: ["browser", "module", "main"],
  require: ["browser", "main"],
};
const EXTENSIONS = [".js", ".mjs", ".cjs", ".json", ".jsx"];

const BUILTINS = new Set([
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "sys",
  "timers",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

interface Manifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly exports?: unknown;
  readonly imports?: unknown;
  readonly browser?: unknown;
  readonly [field: string]: unknown;
}

/** A package scope: the package root under `node_modules`, or the nearest `package.json` outside it. */
interface Scope {
  readonly root: string;
  readonly manifest: Manifest;
  /** Set when the scope is a package under `node_modules`. */
  readonly installed: InstalledPackage | undefined;
}

/** The nearest `package.json` with a `browser` object, at or below its package root. Keys are relative to `root`. */
interface BrowserScope {
  readonly root: string;
  readonly map: Readonly<Record<string, unknown>>;
  readonly scope: Scope;
}

type Resolved = Exclude<Resolution, ResolveFailure>;

class Failure extends Error {
  readonly reason: ResolveFailureReason;
  readonly scope: Scope | undefined;

  constructor(reason: ResolveFailureReason, detail: string, scope?: Scope) {
    super(detail);
    this.reason = reason;
    this.scope = scope;
  }
}

/**
 * Parsed `package.json` files by directory, for resolutions over one unchanging reading of the
 * tree. Every resolution reads the manifests of its scopes, so a graph of many edges would parse
 * the same large manifests once per edge.
 */
export type ManifestMemo = Map<string, Promise<Readonly<Record<string, unknown>> | undefined>>;

/**
 * Resolves `specifier` imported from a file in `resolveDir` with the edge's `kind`. `manifests`
 * shares manifest reads between resolutions while the caller holds the tree unchanged.
 * `conditions` replaces the kind's browser set; `default` always matches. The `browser` field and
 * main field apply when `browserField` (by default, when the set holds `browser`).
 */
export async function resolveImport(
  files: FileStore,
  specifier: string,
  resolveDir: string,
  kind: ImportKind,
  manifests: ManifestMemo = new Map(),
  conditions: readonly string[] = kind === "import" ? IMPORT_CONDITIONS : REQUIRE_CONDITIONS,
  browserField: boolean = conditions.includes("browser"),
): Promise<Resolution> {
  const dir = normalizePath(resolveDir);
  const resolver = new Resolver(files, kind, manifests, conditions, browserField);
  try {
    return await resolver.resolve(specifier, dir);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return {
      kind: "failure",
      reason: error.reason,
      specifier,
      resolveDir: dir,
      detail: error.message,
      ...(error.scope?.installed === undefined ? {} : { package: error.scope.installed }),
    };
  }
}

class Resolver {
  readonly files: FileStore;
  readonly kind: ImportKind;
  readonly #conditions: readonly string[];
  readonly #browser: boolean;
  readonly #mainFields: readonly string[];
  readonly #manifests: ManifestMemo;

  constructor(
    files: FileStore,
    kind: ImportKind,
    manifests: ManifestMemo,
    conditions: readonly string[],
    browserField: boolean,
  ) {
    this.files = files;
    this.kind = kind;
    this.#manifests = manifests;
    this.#conditions = conditions.filter((c) => c !== "default");
    this.#browser = browserField;
    this.#mainFields = MAIN_FIELDS[kind].filter((field) => this.#browser || field !== "browser");
  }

  async resolve(specifier: string, dir: string): Promise<Resolved> {
    if (
      specifier.startsWith("./") ||
      specifier.startsWith("../") ||
      specifier === "." ||
      specifier === ".." ||
      specifier.startsWith("/")
    ) {
      const path = joinPath(dir, specifier);
      return (
        (await this.#loadPath(path)) ??
        fail("not-found", `no file at ${path}`, await this.#scopeOf(dir))
      );
    }
    const browser = await this.#browserScopeOf(dir);
    if (browser !== undefined && Object.hasOwn(browser.map, specifier)) {
      return this.#replacement(browser.map[specifier], browser, specifier);
    }
    const importer = await this.#scopeOf(dir);
    if (specifier.startsWith("#")) return this.#resolveImports(specifier, importer);
    return this.#resolveBare(specifier, dir, importer);
  }

  /** The scope of `dir`: the package root under the last `node_modules`, else the nearest `package.json`. */
  async #scopeOf(dir: string): Promise<Scope | undefined> {
    const marker = "/node_modules/";
    const index = `${dir}/`.lastIndexOf(marker);
    if (index >= 0) {
      const rest = `${dir}/`.slice(index + marker.length).split("/");
      const parts = rest[0]!.startsWith("@") ? 2 : 1;
      if (rest.length <= parts || rest.slice(0, parts).some((part) => part === ""))
        return undefined;
      const root = `${dir.slice(0, index)}${marker}${rest.slice(0, parts).join("/")}`;
      const manifest = await this.#readManifest(root);
      if (manifest === undefined) return undefined;
      const name =
        typeof manifest.name === "string" ? manifest.name : rest.slice(0, parts).join("/");
      const version = typeof manifest.version === "string" ? manifest.version : "";
      return { root, manifest, installed: { name, version, root } };
    }
    for (let current = dir; ; current = dirnameOf(current)) {
      const manifest = await this.#readManifest(current);
      if (manifest !== undefined) return { root: current, manifest, installed: undefined };
      if (current === "/") return undefined;
    }
  }

  /** The `browser` object governing files in `dir`: the nearest `package.json` with one, up to the package root. */
  async #browserScopeOf(dir: string): Promise<BrowserScope | undefined> {
    if (!this.#browser) return undefined;
    const scope = await this.#scopeOf(dir);
    if (scope === undefined) return undefined;
    for (let current = dir; ; current = dirnameOf(current)) {
      const manifest = current === scope.root ? scope.manifest : await this.#readManifest(current);
      const browser = manifest?.browser;
      if (typeof browser === "object" && browser !== null && !Array.isArray(browser)) {
        return { root: current, map: browser as Record<string, unknown>, scope };
      }
      if (current === scope.root || current === "/") return undefined;
    }
  }

  async #resolveBare(
    specifier: string,
    dir: string,
    importer: Scope | undefined,
  ): Promise<Resolved> {
    if (specifier.startsWith("node:"))
      throw new Failure("builtin", `${specifier} is a Node builtin`);
    const segments = specifier.split("/");
    const name = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0]!;
    const subpath = specifier.slice(name.length);
    if (
      importer !== undefined &&
      importer.manifest.name === name &&
      importer.manifest.exports !== undefined
    ) {
      return this.#viaExports(importer, subpath);
    }
    for (let current = dir; ; current = dirnameOf(current)) {
      if (!current.endsWith("/node_modules")) {
        const candidate = joinPath(current, `node_modules/${name}`);
        if ((await this.files.stat(candidate))?.kind === "directory") {
          const root = await this.files.realpath(candidate);
          return this.#packageEntry(root, await this.#scopeOf(root), subpath);
        }
      }
      if (current === "/") break;
    }
    if (BUILTINS.has(segments[0]!)) throw new Failure("builtin", `${specifier} is a Node builtin`);
    throw new Failure("not-found", `no package ${name} in node_modules above ${dir}`);
  }

  async #packageEntry(root: string, scope: Scope | undefined, subpath: string): Promise<Resolved> {
    const own = scope?.root === root ? scope : undefined;
    if (own !== undefined && own.manifest.exports !== undefined)
      return this.#viaExports(own, subpath);
    const file =
      subpath === ""
        ? await this.#loadDirectory(root, own?.manifest)
        : await this.#loadPath(joinPath(root, `.${subpath}`));
    return (
      file ??
      fail(
        "not-found",
        `no file for ${subpath === "" ? "the entry" : `.${subpath}`} in ${root}`,
        scope,
      )
    );
  }

  async #viaExports(scope: Scope, subpath: string): Promise<Resolved> {
    const entry = `.${subpath}`;
    const targets = this.#match(scope, () =>
      matchExports(scope.manifest, entry, { conditions: this.#conditions, unsafe: true }),
    );
    for (const target of targets) {
      const found = await this.#loadExact(joinPath(scope.root, target));
      if (found !== undefined) return found;
    }
    throw new Failure(
      "not-found",
      `exports of ${scope.root} map ${entry} to ${targets.join(", ")}, which does not exist`,
      scope,
    );
  }

  async #resolveImports(specifier: string, scope: Scope | undefined): Promise<Resolved> {
    if (scope === undefined || scope.manifest.imports === undefined) {
      throw new Failure("not-found", `no package.json with "imports" governs ${specifier}`, scope);
    }
    const targets = this.#match(scope, () =>
      matchImports(scope.manifest, specifier, { conditions: this.#conditions, unsafe: true }),
    );
    for (const target of targets) {
      if (!target.startsWith(".") && !target.startsWith("/"))
        return this.#resolveBare(target, scope.root, undefined);
      const found = await this.#loadExact(joinPath(scope.root, target));
      if (found !== undefined) return found;
    }
    throw new Failure(
      "not-found",
      `imports of ${scope.root} map ${specifier} to ${targets.join(", ")}, which does not exist`,
      scope,
    );
  }

  #match(scope: Scope, match: () => readonly string[] | void): readonly string[] {
    try {
      const targets = match();
      if (targets !== undefined && targets.length > 0) return targets;
    } catch (error) {
      throw new Failure(
        "no-matching-export",
        `${scope.root}: ${(error as Error).message} (conditions ${this.#conditions.join(", ")}, default)`,
        scope,
      );
    }
    throw new Failure(
      "no-matching-export",
      `${scope.root}: no target (conditions ${this.#conditions.join(", ")}, default)`,
      scope,
    );
  }

  /**
   * File replacement, checked on the path before probing, in esbuild's order: `./p`, `./p` with
   * each extension, then `./p/index` with each extension. A key may omit the leading `./`.
   */
  async #mapped(path: string): Promise<Resolved | undefined> {
    const browser = await this.#browserScopeOf(dirnameOf(path));
    if (browser === undefined || !path.startsWith(`${browser.root === "/" ? "" : browser.root}/`))
      return undefined;
    const relative = path.slice(browser.root === "/" ? 1 : browser.root.length + 1);
    const candidates = [
      relative,
      ...EXTENSIONS.map((e) => `${relative}${e}`),
      ...EXTENSIONS.map((e) => `${relative}/index${e}`),
    ];
    for (const candidate of candidates) {
      for (const key of [`./${candidate}`, candidate]) {
        if (Object.hasOwn(browser.map, key))
          return this.#replacement(browser.map[key], browser, key);
      }
    }
    return undefined;
  }

  /** A `browser` map value: `false` empties the edge, a path replaces it as is, a bare name resolves from the package. */
  async #replacement(value: unknown, browser: BrowserScope, key: string): Promise<Resolved> {
    if (value === false) return { kind: "empty", package: browser.scope.installed };
    if (typeof value !== "string" || value === "") {
      throw new Failure(
        "invalid-package-json",
        `browser field of ${browser.root} maps ${key} to ${JSON.stringify(value)}`,
        browser.scope,
      );
    }
    if (value.startsWith(".") || value.startsWith("/")) {
      const path = joinPath(browser.root, value);
      const file = (await this.#probeFile(path)) ?? (await this.#probeIndex(path));
      if (file === undefined)
        throw new Failure(
          "not-found",
          `browser field of ${browser.root} maps ${key} to ${value}, which does not exist`,
          browser.scope,
        );
      return this.#fileResult(file);
    }
    return this.#resolveBare(value, browser.root, undefined);
  }

  /** An `exports` or `imports` target: the browser map, then the exact file. */
  async #loadExact(path: string): Promise<Resolved | undefined> {
    const mapped = await this.#mapped(path);
    if (mapped !== undefined) return mapped;
    return (await this.files.stat(path))?.kind === "file" ? this.#fileResult(path) : undefined;
  }

  /** A path import: the browser map, then the file with extensions, then the directory. */
  async #loadPath(path: string): Promise<Resolved | undefined> {
    const mapped = await this.#mapped(path);
    if (mapped !== undefined) return mapped;
    const file = await this.#probeFile(path);
    if (file !== undefined) return this.#fileResult(file);
    return this.#loadDirectory(path);
  }

  async #loadDirectory(dir: string, known?: Manifest): Promise<Resolved | undefined> {
    if (known === undefined && (await this.files.stat(dir))?.kind !== "directory") return undefined;
    const manifest = known ?? (await this.#readManifest(dir));
    const main =
      manifest === undefined
        ? undefined
        : this.#mainFields
            .map((field) => manifest[field])
            .find((value) => typeof value === "string" && value !== "");
    if (typeof main === "string") {
      const path = joinPath(dir, main);
      const mapped = await this.#mapped(path);
      if (mapped !== undefined) return mapped;
      const file = (await this.#probeFile(path)) ?? (await this.#probeIndex(path));
      if (file !== undefined) return this.#fileResult(file);
    }
    const index = await this.#probeIndex(dir);
    return index === undefined ? undefined : this.#fileResult(index);
  }

  async #probeFile(path: string): Promise<string | undefined> {
    for (const candidate of [path, ...EXTENSIONS.map((extension) => `${path}${extension}`)]) {
      if ((await this.files.stat(candidate))?.kind === "file") return candidate;
    }
    return undefined;
  }

  async #probeIndex(dir: string): Promise<string | undefined> {
    for (const extension of EXTENSIONS) {
      const path = `${dir}/index${extension}`;
      if ((await this.files.stat(path))?.kind === "file") return path;
    }
    return undefined;
  }

  async #fileResult(path: string): Promise<Resolved> {
    return { kind: "file", path, package: (await this.#scopeOf(dirnameOf(path)))?.installed };
  }

  #readManifest(dir: string): Promise<Manifest | undefined> {
    let manifest = this.#manifests.get(dir);
    if (manifest === undefined) {
      manifest = this.#parseManifest(dir);
      this.#manifests.set(dir, manifest);
    }
    return manifest;
  }

  async #parseManifest(dir: string): Promise<Manifest | undefined> {
    const path = dir === "/" ? "/package.json" : `${dir}/package.json`;
    if ((await this.files.stat(path))?.kind !== "file") return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readText(this.files, path));
    } catch (error) {
      throw new Failure("invalid-package-json", `${path}: ${(error as Error).message}`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Failure("invalid-package-json", `${path} is not a JSON object`);
    }
    return parsed as Manifest;
  }
}

function fail(reason: ResolveFailureReason, detail: string, scope: Scope | undefined): never {
  throw new Failure(reason, detail, scope);
}
