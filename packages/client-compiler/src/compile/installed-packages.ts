/**
 * Installed packages as client builds read them: every esbuild and Rolldown
 * build of installed packages resolves through the `@karst/dependencies` resolver over a
 * `FileStore`, so the browser runtime's esbuild-wasm, which has no filesystem, builds the same graph as
 * local esbuild. This module records what a build reached (files, their bytes and the resolved
 * edges) for identities and the lockfile instances a binding names.
 */
import type * as esbuild from "esbuild";
import { init as initCjsLexer, parse as parseCjs } from "cjs-module-lexer";

import { dirnameOf, normalizePath, readText, type FileStore } from "@karst/dependencies/files";
import type { Lockfile } from "@karst/dependencies/lockfile";
import {
  resolveImport,
  type ImportKind,
  type InstalledPackage,
  type ManifestMemo,
} from "@karst/dependencies/resolver";
import { isUrlImport, VENDOR_DIRECTORY, type VendorLock } from "@karst/dependencies/vendor";

import { ClientCompileError } from "./contracts";
import type { LibraryPartitionExclusion } from "./library-partition";
import { jsxBackendTransform } from "./jsx-backend";

/** The JSX backend output for one installed file. */
export async function installedJsxTransform(source: string, filename: string): Promise<string> {
  return jsxBackendTransform(source, filename, "<ecosystem>");
}

/** Where installed packages are read: the store and the directory holding `node_modules`. */
export interface InstalledPackagesSource {
  readonly files: FileStore;
  /** Absolute path of the dependency root: `package.json`, the lockfile and `node_modules`. */
  readonly root: string;
  /** The vendored URL imports: a URL resolves to its file under `.karst/vendor/`. */
  readonly vendor?: VendorLock;
}

/**
 * The owner of every vendored file. Its name is no npm package name, so it never matches
 * a lockfile instance or a partition package.
 */
const VENDOR_PACKAGE_NAME = VENDOR_DIRECTORY;

/** Whether `pkg` is the vendor directory rather than an installed package. */
export function isVendorPackage(pkg: InstalledPackage): boolean {
  return pkg.name === VENDOR_PACKAGE_NAME;
}

/** One installed file a build reached. */
export interface InstalledFile {
  /**
   * The file's module identity: its real path relative to the dependency root (absolute outside
   * it). Two installed copies of one package version are two modules, as Node loads them.
   */
  readonly key: string;
  /**
   * `name@version:path`: what partition rules match on (a partition root, held root or Router
   * file is the same file in any installation of that package version). Not unique in a build.
   */
  readonly id: string;
  /** Real absolute path. */
  readonly path: string;
  /**
   * The file's path in a bundler graph, named by its key. It holds no `node_modules` segment, so
   * esbuild reports problems in installed code as it does in any other.
   */
  readonly bundlerPath: string;
  readonly package: InstalledPackage;
  /** Path inside the package, without a leading `./`. */
  readonly relative: string;
  /** False when the package's `sideEffects` field marks the file as free of side effects. */
  readonly sideEffects: boolean;
}

/** Why an edge cannot enter a browser build. */
type InstalledRefusalReason = "builtin" | "unresolved";

/**
 * A refused edge. `detail` names paths relative to the dependency root, as file keys do, so a
 * partition compiled under another root records the same text. `absentPackage`: a bare specifier
 * whose package no `node_modules` above holds.
 */
type InstalledRefusal = Readonly<{
  reason: InstalledRefusalReason;
  detail: string;
  absentPackage: boolean;
}>;

export type InstalledResolution =
  | { readonly kind: "file"; readonly file: InstalledFile }
  /** A `browser` field mapped the edge to `false`. */
  | { readonly kind: "empty" }
  | ({ readonly kind: "refused" } & InstalledRefusal);

/** One resolved edge. `target` is the target's key; null for an empty module or a refusal. */
export interface InstalledEdge {
  readonly specifier: string;
  readonly kind: ImportKind;
  readonly target: string | null;
  readonly refusal?: InstalledRefusal;
}

const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
/** A package root directly under `node_modules`, and its name there (`@scope/name` or `name`). */
const INSTALLED_ROOT = /\/node_modules\/((?:@[^/]+\/)?[^/@][^/]*)$/u;

let lexer: Promise<void> | undefined;

/** esbuild's and Rolldown's `require` edge kinds; every other edge resolves with `import` conditions. */
function importKindOf(kind: string): ImportKind {
  return kind === "require-call" || kind === "require-resolve" ? "require" : "import";
}

/**
 * One reading of the installed tree under a dependency root. Resolutions and reads are memoized;
 * `edges` and `loaded` record what every build through this instance reached.
 */
export class InstalledPackages {
  readonly files: FileStore;
  readonly root: string;
  readonly #byKey = new Map<string, InstalledFile>();
  readonly #byPath = new Map<string, InstalledFile>();
  readonly #filesAt = new Map<string, Promise<InstalledFile>>();
  readonly #manifests = new Map<string, Promise<Record<string, unknown> | undefined>>();
  readonly #owners = new Map<string, Promise<InstalledPackage | undefined>>();
  readonly #resolutions = new Map<string, Promise<InstalledResolution>>();
  readonly #edges = new Map<string, Map<string, InstalledEdge>>();
  readonly #loaded = new Map<string, Promise<Uint8Array>>();
  readonly #bytes = new Map<string, Uint8Array>();
  readonly #commonJs = new Map<string, Promise<boolean>>();
  readonly #resolverManifests: ManifestMemo = new Map();
  readonly vendor: VendorLock | undefined;
  readonly #vendorPackage: InstalledPackage;

  private constructor(files: FileStore, root: string, vendor: VendorLock | undefined) {
    this.files = files;
    this.root = root;
    this.vendor = vendor;
    this.#vendorPackage = Object.freeze({
      name: VENDOR_PACKAGE_NAME,
      version: "0.0.0",
      root: `${root}/${VENDOR_DIRECTORY}`,
    });
  }

  static async open(source: InstalledPackagesSource): Promise<InstalledPackages> {
    const root = await source.files.realpath(normalizePath(source.root));
    return new InstalledPackages(source.files, root, source.vendor);
  }

  /** The file with this key that a resolution returned. */
  file(key: string): InstalledFile | undefined {
    return this.#byKey.get(key);
  }

  /** The file at this real path or bundler path that a resolution returned. */
  fileAt(path: string): InstalledFile | undefined {
    return this.#byPath.get(path);
  }

  /** The file at `relative` inside `pkg`, known without an edge resolving to it. */
  packageFile(pkg: InstalledPackage, relative: string): Promise<InstalledFile> {
    return this.#fileAt(`${pkg.root}/${relative}`, pkg);
  }

  /** Edges resolved from `importer` (null: the dependency root), sorted by specifier and kind. */
  edgesFrom(importer: string | null): readonly InstalledEdge[] {
    return [...(this.#edges.get(importer ?? "")?.values() ?? [])].sort((left, right) =>
      order(`${left.specifier}\0${left.kind}`, `${right.specifier}\0${right.kind}`),
    );
  }

  /** Every recorded edge as `[importer, edge]`, sorted. */
  allEdges(): readonly (readonly [string | null, InstalledEdge])[] {
    return [...this.#edges.keys()]
      .sort(order)
      .flatMap((key) =>
        this.edgesFrom(key === "" ? null : key).map(
          (edge) => [key === "" ? null : key, edge] as const,
        ),
      );
  }

  /** Bytes a build read for the file `key`; undefined when no build read it. */
  bytesOf(key: string): Uint8Array | undefined {
    return this.#bytes.get(key);
  }

  /** Bytes of every file a build read, by key, sorted. */
  loaded(): ReadonlyMap<string, Uint8Array> {
    return new Map([...this.#bytes].sort(([left], [right]) => order(left, right)));
  }

  /**
   * `name@version` of every package whose manifest a resolution or file record read, sorted: each
   * file loaded or resolved belongs to one, and so does a package a refused resolution consulted.
   * A package root under `node_modules` is named as the resolver names it: by its directory when
   * the manifest has no `name`, with an empty version when it has no `version`. The dependency
   * root's own manifest is not a package of the tree.
   */
  async manifestsRead(): Promise<readonly string[]> {
    const read = new Set<string>();
    for (const [dir, manifest] of [...this.#resolverManifests, ...this.#manifests]) {
      if (dir === this.root) continue;
      const value = await manifest.catch(() => undefined);
      if (value === undefined) continue;
      const installedAs = INSTALLED_ROOT.exec(dir)?.[1];
      const name = typeof value.name === "string" ? value.name : installedAs;
      const version =
        typeof value.version === "string" ? value.version : installedAs === undefined ? null : "";
      if (name !== undefined && version !== null) read.add(`${name}@${version}`);
    }
    return [...read].sort(order);
  }

  /** Resolve `specifier` imported by `importer` (null: the dependency root) with the edge's kind. */
  resolve(
    specifier: string,
    importer: InstalledFile | null,
    kind: ImportKind,
  ): Promise<InstalledResolution> {
    const from = importer?.key ?? "";
    const key = `${from}\0${specifier}\0${kind}`;
    let resolved = this.#resolutions.get(key);
    if (resolved === undefined) {
      resolved = this.#resolve(specifier, importer, kind).then((resolution) => {
        const edges = this.#edges.get(from) ?? this.#edges.set(from, new Map()).get(from)!;
        edges.set(
          `${specifier}\0${kind}`,
          Object.freeze({
            specifier,
            kind,
            target: resolution.kind === "file" ? resolution.file.key : null,
            ...(resolution.kind === "refused"
              ? {
                  refusal: Object.freeze({
                    reason: resolution.reason,
                    detail: resolution.detail,
                    absentPackage: resolution.absentPackage,
                  }),
                }
              : {}),
          }),
        );
        return resolution;
      });
      this.#resolutions.set(key, resolved);
    }
    return resolved;
  }

  async #resolve(
    specifier: string,
    importer: InstalledFile | null,
    kind: ImportKind,
  ): Promise<InstalledResolution> {
    if (isUrlImport(specifier)) {
      const row = this.vendor?.modules.get(specifier);
      if (row === undefined || row.path.endsWith(".d.ts")) {
        return {
          kind: "refused",
          reason: "unresolved",
          detail: `not-vendored: ${specifier} is not in ${VENDOR_DIRECTORY}/lock.json`,
          absentPackage: false,
        };
      }
      return {
        kind: "file",
        file: await this.#fileAt(`${this.#vendorPackage.root}/${row.path}`, this.#vendorPackage),
      };
    }
    const from = importer === null ? this.root : dirnameOf(importer.path);
    const resolution = await resolveImport(
      this.files,
      specifier,
      from,
      kind,
      this.#resolverManifests,
    );
    if (resolution.kind === "empty") return { kind: "empty" };
    if (resolution.kind === "failure") {
      return {
        kind: "refused",
        reason: resolution.reason === "builtin" ? "builtin" : "unresolved",
        detail: `${resolution.reason}: ${resolution.detail}`
          .replaceAll(`${this.root}/`, "")
          .replaceAll(this.root, "."),
        absentPackage:
          resolution.reason === "not-found" && (await this.#packageAbsent(specifier, from)),
      };
    }
    return { kind: "file", file: await this.#fileAt(resolution.path, resolution.package) };
  }

  /** A bare specifier whose package directory is under no `node_modules` from `dir` up, as Node looks. */
  async #packageAbsent(specifier: string, dir: string): Promise<boolean> {
    if (/^(?:[./#]|[a-z][a-z0-9+.-]*:)/iu.test(specifier)) return false;
    const parts = specifier.split("/");
    const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
    for (let at = dir; ; at = dirnameOf(at)) {
      if (
        (await this.files.stat(`${at === "/" ? "" : at}/node_modules/${name}`))?.kind ===
        "directory"
      )
        return false;
      if (at === "/") return true;
    }
  }

  /** One record per real path, made once: concurrent resolutions of a path share it. */
  #fileAt(path: string, owner: InstalledPackage | undefined): Promise<InstalledFile> {
    let file = this.#filesAt.get(path);
    if (file === undefined) {
      file = this.#record(path, owner);
      this.#filesAt.set(path, file);
    }
    return file;
  }

  async #record(path: string, owner: InstalledPackage | undefined): Promise<InstalledFile> {
    // A vendored file's relative imports are vendored files too: the vendor directory owns them.
    const pkg = path.startsWith(`${this.#vendorPackage.root}/`)
      ? this.#vendorPackage
      : (owner ?? (await this.#ownerOf(dirnameOf(path))));
    if (pkg === undefined) {
      throw new ClientCompileError(
        "<ecosystem>",
        "specifier",
        `installed file ${path} belongs to no package with a name and version`,
      );
    }
    const relative = path.slice(pkg.root.length + 1);
    const key = path.startsWith(`${this.root}/`) ? path.slice(this.root.length + 1) : path;
    const file: InstalledFile = Object.freeze({
      key,
      id: `${pkg.name}@${pkg.version}:${relative}`,
      path,
      bundlerPath: `/__karst_installed__/${key.replace(/^\//u, "").replace(/(^|\/)node_modules\//gu, "$1~/")}`,
      package: pkg,
      relative,
      sideEffects: sideEffectsOf(await this.#manifest(pkg.root), relative),
    });
    this.#byPath.set(path, file);
    this.#byPath.set(file.bundlerPath, file);
    this.#byKey.set(key, file);
    return file;
  }

  /** A package outside `node_modules` (a linked workspace package): the nearest named, versioned manifest. */
  #ownerOf(dir: string): Promise<InstalledPackage | undefined> {
    let owner = this.#owners.get(dir);
    if (owner === undefined) {
      owner = this.#manifest(dir).then(async (manifest) => {
        if (typeof manifest?.name === "string" && typeof manifest.version === "string") {
          return Object.freeze({ name: manifest.name, version: manifest.version, root: dir });
        }
        return dir === "/" ? undefined : this.#ownerOf(dirnameOf(dir));
      });
      this.#owners.set(dir, owner);
    }
    return owner;
  }

  #manifest(dir: string): Promise<Record<string, unknown> | undefined> {
    let manifest = this.#manifests.get(dir);
    if (manifest === undefined) {
      const path = dir === "/" ? "/package.json" : `${dir}/package.json`;
      manifest = this.files.stat(path).then(async (stat) => {
        if (stat?.kind !== "file") return undefined;
        try {
          const value = JSON.parse(await readText(this.files, path)) as unknown;
          return value !== null && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : undefined;
        } catch {
          return undefined;
        }
      });
      this.#manifests.set(dir, manifest);
    }
    return manifest;
  }

  /** The package manifest at a package root. */
  manifestOf(root: string): Promise<Record<string, unknown> | undefined> {
    return this.#manifest(root);
  }

  /** The file's bytes; the read is recorded in `loaded`. */
  read(file: InstalledFile): Promise<Uint8Array> {
    let bytes = this.#loaded.get(file.key);
    if (bytes === undefined) {
      bytes = this.files.readFile(file.path).then((value) => {
        this.#bytes.set(file.key, value);
        return value;
      });
      this.#loaded.set(file.key, bytes);
    }
    return bytes;
  }

  async text(file: InstalledFile): Promise<string> {
    return new TextDecoder().decode(await this.read(file));
  }

  /**
   * Whether the file is CommonJS: `.cjs`, or JavaScript without ES module syntax that assigns
   * `module.exports` or `exports`, or calls `require`. esbuild decides the same way.
   */
  isCommonJs(file: InstalledFile): Promise<boolean> {
    let known = this.#commonJs.get(file.key);
    if (known === undefined) {
      known = (async () => {
        if (file.relative.endsWith(".cjs")) return true;
        if (!file.relative.endsWith(".js")) return false;
        const source = await this.text(file);
        await (lexer ??= initCjsLexer());
        let lexed: ReturnType<typeof parseCjs>;
        try {
          lexed = parseCjs(source);
        } catch {
          return false;
        }
        return (
          lexed.exports.length > 0 ||
          lexed.reexports.length > 0 ||
          /\b(?:module\.exports|exports\s*[.[]|require\s*\()/u.test(source)
        );
      })();
      this.#commonJs.set(file.key, known);
    }
    return known;
  }

  /**
   * Named exports of a CommonJS file as Node derives them: `cjs-module-lexer` over the file,
   * following re-exports through `require` resolution. `default` and `__esModule` are not names.
   */
  async commonJsNames(
    file: InstalledFile,
    seen: Set<string> = new Set(),
  ): Promise<ReadonlySet<string>> {
    const names = new Set<string>();
    if (seen.has(file.key)) return names;
    seen.add(file.key);
    await (lexer ??= initCjsLexer());
    const { exports, reexports } = parseCjs(await this.text(file));
    for (const name of exports) names.add(name);
    for (const specifier of reexports) {
      const target = await this.resolve(specifier, file, "require");
      if (target.kind !== "file" || !(await this.isCommonJs(target.file))) continue;
      for (const name of await this.commonJsNames(target.file, seen)) names.add(name);
    }
    names.delete("default");
    names.delete("__esModule");
    return names;
  }

  /**
   * Files (keys) and packages a build reached from the file `start` and the edges between the
   * packages, by package root. `enter` says whether the walk continues into a reached file; a
   * file it stops at still names its package and the edge to it.
   */
  closureOf(start: string, enter: (id: string) => boolean): InstalledClosure {
    const packages = new Map<string, InstalledPackage>();
    const edges = new Set<string>();
    const reached = new Set<string>();
    const pending = [start];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (reached.has(id)) continue;
      reached.add(id);
      const from = this.#byKey.get(id);
      if (from === undefined) continue;
      packages.set(from.package.root, from.package);
      if (id !== start && !enter(id)) continue;
      for (const edge of this.edgesFrom(id)) {
        if (edge.target === null) continue;
        const to = this.#byKey.get(edge.target)!;
        packages.set(to.package.root, to.package);
        if (to.package.root !== from.package.root)
          edges.add(JSON.stringify([from.package.root, to.package.name, to.package.root]));
        pending.push(edge.target);
      }
    }
    return Object.freeze({
      files: reached,
      packages,
      edges: [...edges].sort(order).map((row) => JSON.parse(row) as [string, string, string]),
    });
  }
}

export interface InstalledClosure {
  readonly files: ReadonlySet<string>;
  /** Package root to package. */
  readonly packages: ReadonlyMap<string, InstalledPackage>;
  /** `[from package root, dependency name, to package root]`, sorted. */
  readonly edges: readonly (readonly [string, string, string])[];
}

/** `sideEffects`: `false`, or a list of paths and globs (`*`, `**`) that keep theirs. */
function sideEffectsOf(manifest: Record<string, unknown> | undefined, relative: string): boolean {
  const field = manifest?.sideEffects;
  if (field === false) return false;
  if (!Array.isArray(field)) return true;
  return field.some(
    (pattern) => typeof pattern === "string" && sideEffectsPattern(pattern).test(relative),
  );
}

function sideEffectsPattern(pattern: string): RegExp {
  const path = pattern.replace(/^\.\//u, "");
  const source = path
    .split(/(\*\*\/?|\*)/u)
    .map((part) =>
      part === "**/" || part === "**"
        ? ".*"
        : part === "*"
          ? "[^/]*"
          : part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"),
    )
    .join("");
  // A pattern without a slash matches the file name in any directory, as bundlers read it.
  return new RegExp(path.includes("/") ? `^${source}$` : `(?:^|/)${source}$`, "u");
}

/**
 * The lockfile instances a closure reached and the edges between them, or the first
 * package the lockfile does not record. npm instances are lock locations, so a package maps by
 * its location under the dependency root. pnpm locations are links into the store, so a package
 * maps through its importer instance's lock edge, else through the one instance of its
 * `name@version`.
 */
export function lockInstancesOf(
  lockfile: Lockfile,
  dependencyRoot: string,
  rootPackage: InstalledPackage,
  closure: InstalledClosure,
):
  | Readonly<{
      root: string;
      instances: readonly string[];
      edges: readonly (readonly [string, string, string])[];
    }>
  | Readonly<{ missing: InstalledPackage }> {
  const matches = (key: string | undefined, pkg: InstalledPackage) => {
    const instance = key === undefined ? undefined : lockfile.instances.get(key);
    return instance !== undefined && instance.name === pkg.name && instance.version === pkg.version;
  };
  const unique = (pkg: InstalledPackage) => {
    const keys = [...lockfile.instances.values()].filter(
      (row) => row.name === pkg.name && row.version === pkg.version,
    );
    return keys.length === 1 ? keys[0]!.key : undefined;
  };
  const keyOf = new Map<string, string>();
  if (lockfile.manager === "npm") {
    for (const pkg of closure.packages.values()) {
      const location = pkg.root.startsWith(`${dependencyRoot}/`)
        ? pkg.root.slice(dependencyRoot.length + 1)
        : undefined;
      if (!matches(location, pkg)) return { missing: pkg };
      keyOf.set(pkg.root, location!);
    }
  } else {
    const direct = lockfile.root[rootPackage.name];
    const start = matches(direct, rootPackage) ? direct : unique(rootPackage);
    if (start === undefined) return { missing: rootPackage };
    keyOf.set(rootPackage.root, start);
    const pending = [rootPackage.root];
    while (pending.length > 0) {
      const from = pending.pop()!;
      const fromKey = keyOf.get(from)!;
      for (const [edgeFrom, name, to] of closure.edges) {
        if (edgeFrom !== from || keyOf.has(to)) continue;
        const pkg = closure.packages.get(to)!;
        const followed = lockfile.instances.get(fromKey)?.dependencies[name];
        const key = matches(followed, pkg) ? followed : unique(pkg);
        if (key === undefined) return { missing: pkg };
        keyOf.set(to, key);
        pending.push(to);
      }
    }
    for (const pkg of closure.packages.values()) {
      if (!keyOf.has(pkg.root)) {
        const key = unique(pkg);
        if (key === undefined) return { missing: pkg };
        keyOf.set(pkg.root, key);
      }
    }
  }
  return Object.freeze({
    root: keyOf.get(rootPackage.root)!,
    instances: Object.freeze([...new Set(keyOf.values())].sort(order)),
    edges: Object.freeze(
      [
        ...new Set(
          closure.edges.map(([from, name, to]) =>
            JSON.stringify([keyOf.get(from)!, name, keyOf.get(to)!]),
          ),
        ),
      ]
        .sort(order)
        .map((row) => Object.freeze(JSON.parse(row) as [string, string, string])),
    ),
  });
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const EXECUTABLE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/u;
const DECLARATION = /\.d\.[cm]?ts$/u;
const BROWSER_IMPORT_CONDITIONS: ReadonlySet<string> = new Set([
  "browser",
  "solid",
  "module",
  "import",
  "default",
]);

/** The `exports` target an import with browser conditions selects, before resolution. */
function selectedTarget(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const selected = selectedTarget(item);
      if (selected !== null) return selected;
    }
    return null;
  }
  if (!isObject(value)) return null;
  for (const [condition, target] of Object.entries(value)) {
    if (!BROWSER_IMPORT_CONDITIONS.has(condition)) continue;
    const selected = selectedTarget(target);
    if (selected !== null) return selected;
  }
  return null;
}

async function filesBelow(source: InstalledPackagesSource, root: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (directory: string, prefix: string): Promise<void> => {
    for (const entry of await source.files.list(directory)) {
      if (entry.name === "node_modules") continue;
      const path = `${directory}/${entry.name}`;
      const kind = entry.kind === "symlink" ? (await source.files.stat(path))?.kind : entry.kind;
      if (kind === "directory") await visit(path, `${prefix}${entry.name}/`);
      else if (kind === "file") files.push(`./${prefix}${entry.name}`);
    }
  };
  await visit(root, "");
  return files.sort(order);
}

/** Candidate specifiers of installed packages, and the exports no browser import can load. */
export interface InstalledPackageCandidates {
  /** Sorted. */
  readonly specifiers: readonly string[];
  /** The specifiers only a wildcard export subpath reaches (no explicit subpath names them). Sorted. */
  readonly wildcard: readonly string[];
  readonly exclusions: readonly LibraryPartitionExclusion[];
}

/**
 * Candidate specifiers of the packages `names` under the dependency root: each `exports` subpath
 * whose browser import target is executable, wildcard subpaths expanded over the package's files,
 * or the package entry when it has no `exports`. A build resolves and admits or refuses each.
 * Expanded wildcard subpaths are also listed in `wildcard`, so a build can keep only those imported.
 */
export async function installedPackageCandidates(
  source: InstalledPackagesSource,
  names: readonly string[],
): Promise<InstalledPackageCandidates> {
  const packages = await InstalledPackages.open(source);
  const specifiers = new Set<string>();
  const expanded = new Set<string>();
  const explicit = new Set<string>();
  const exclusions: LibraryPartitionExclusion[] = [];
  for (const name of [...new Set(names)].sort(order)) {
    let root: string;
    try {
      root = await source.files.realpath(`${packages.root}/node_modules/${name}`);
    } catch {
      exclusions.push({
        specifier: name,
        reason: "unresolved",
        file: `no node_modules/${name} under the dependency root`,
      });
      continue;
    }
    const manifest = await packages.manifestOf(root);
    const exportsField = manifest?.exports;
    // Without `exports` the package is its main entry, which resolution selects.
    if (exportsField === undefined) {
      specifiers.add(name);
      continue;
    }
    const rows: [string, unknown][] =
      isObject(exportsField) && Object.keys(exportsField).some((key) => key.startsWith("."))
        ? Object.entries(exportsField)
        : [[".", exportsField]];
    const specifierOf = (subpath: string) => (subpath === "." ? name : name + subpath.slice(1));
    let files: string[] | undefined;
    for (const [key, target] of rows) {
      const specifier = specifierOf(key);
      const selected = selectedTarget(target);
      const executable = (path: string) => EXECUTABLE.test(path) && !DECLARATION.test(path);
      if (selected === null || (!key.includes("*") && !executable(selected))) {
        exclusions.push({
          specifier,
          reason: "admission",
          file: `non-executable-export: ${selected ?? "no browser import target"}`,
        });
        continue;
      }
      if (!key.includes("*")) {
        specifiers.add(specifier);
        explicit.add(specifier);
        continue;
      }
      if (
        key.split("*").length !== 2 ||
        selected.split("*").length !== 2 ||
        !selected.startsWith("./")
      ) {
        exclusions.push({
          specifier,
          reason: "admission",
          file: `unsupported-wildcard-export: ${selected}`,
        });
        continue;
      }
      const [prefix, suffix] = selected.split("*") as [string, string];
      // A suffix that is a whole extension tail (`*.css`, `*.json`) decides executability alone, so
      // such a pattern matches no candidate and the package is not walked for it.
      if (suffix.startsWith(".") && !suffix.includes("/") && !executable(`x${suffix}`)) {
        exclusions.push({
          specifier,
          reason: "admission",
          file: `non-executable-export: ${selected}`,
        });
        continue;
      }
      files ??= await filesBelow(source, root);
      let matched = 0;
      for (const path of files) {
        // Each file the pattern matches is a candidate when it can execute (`./lib/*` matches `.d.ts` too).
        if (
          path.startsWith(prefix) &&
          path.endsWith(suffix) &&
          path.length >= prefix.length + suffix.length &&
          executable(path)
        ) {
          const reached = specifierOf(
            key.replace("*", path.slice(prefix.length, path.length - suffix.length)),
          );
          specifiers.add(reached);
          expanded.add(reached);
          matched += 1;
        }
      }
      if (matched === 0)
        exclusions.push({
          specifier,
          reason: "admission",
          file: `non-executable-export: ${selected}`,
        });
    }
  }
  return Object.freeze({
    specifiers: Object.freeze([...specifiers].sort(order)),
    wildcard: Object.freeze(
      [...expanded].filter((specifier) => !explicit.has(specifier)).sort(order),
    ),
    exclusions: Object.freeze(
      exclusions.sort((left, right) => order(left.specifier, right.specifier)),
    ),
  });
}

/** Loader of an installed file in esbuild. */
function installedLoader(relative: string): esbuild.Loader {
  return relative.endsWith(".json") ? "json" : /\.[cm]?ts$/u.test(relative) ? "ts" : "js";
}

/**
 * Solid core: the base library serves it, so every build imports it by the library URL.
 * `solid-js/internal` re-exports names of `solid-js` and `@solidjs/signals` (`sharedConfig`, the
 * merge view protocol), all of which the base library exports.
 */
export const SOLID_CORE_PATTERN =
  /^(?:solid-js(?:\/internal)?|@solidjs\/signals|@solidjs\/web(?:\/server-functions(?:\/client)?)?)$/u;
/**
 * Server entries an installed browser module reaches only behind `isServer`, such as Router's lazy
 * flash-cookie decoder: an empty module keeps the web server runtime out of the client graph, and
 * a call that did reach one fails on the missing export instead of running server code.
 */
export const SERVER_ONLY_PATTERN = /^@solidjs\/web\/server-functions\/server$/u;
export const INSTALLED_NAMESPACE = "installed";

/** One edge as the esbuild plugin sees it; `importer` is null for an entry. */
interface InstalledPluginEdge {
  readonly importer: InstalledFile | null;
  readonly specifier: string;
  readonly kind: esbuild.ImportKind;
}

export interface InstalledPluginOptions {
  readonly libraryUrl: string;
  /** Modules esbuild loads besides installed files, by specifier: generated sources. */
  readonly generated?: Readonly<Record<string, string>>;
  /** A resolved file: a result replaces loading it (an external URL, a facade, an error). */
  readonly route?: (
    file: InstalledFile,
    edge: InstalledPluginEdge,
  ) => esbuild.OnResolveResult | undefined;
  /** An edge the resolver refuses or maps to nothing: the default is a build error naming it. */
  readonly refuse?: (
    refusal: InstalledRefusal,
    edge: InstalledPluginEdge,
  ) => esbuild.OnResolveResult;
}

/**
 * The Karst resolver plugin: every import of an installed package, entries included,
 * resolves through `packages` and loads through its file store. Solid core is the base library
 * URL; a `browser: false` edge is an empty module; `.jsx`/`.tsx` files take the JSX transform.
 * Plugins that claim namespaces of their own run before this one.
 */
export function installedPackagesPlugin(
  packages: InstalledPackages,
  options: InstalledPluginOptions,
): esbuild.Plugin {
  const generated = new Map(Object.entries(options.generated ?? {}));
  return {
    name: "installed-packages",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (SOLID_CORE_PATTERN.test(args.path)) return { path: options.libraryUrl, external: true };
        if (SERVER_ONLY_PATTERN.test(args.path))
          return { path: args.path, namespace: "server-only" };
        if (generated.has(args.path)) return { path: args.path, namespace: "host-generated" };
        // Plugins listed first own their namespaces; an import from any other module resolves from the root.
        const importer =
          args.namespace === INSTALLED_NAMESPACE ? (packages.fileAt(args.importer) ?? null) : null;
        const edge: InstalledPluginEdge = { importer, specifier: args.path, kind: args.kind };
        const resolution = await packages.resolve(args.path, importer, importKindOf(args.kind));
        if (resolution.kind === "empty")
          return { path: `${importer?.key ?? ""}:${args.path}`, namespace: "empty" };
        if (resolution.kind === "refused") {
          return (
            options.refuse?.(resolution, edge) ?? {
              errors: [
                {
                  text: `${resolution.reason}: ${args.path} from ${importer?.key ?? "the dependency root"} (${resolution.detail})`,
                },
              ],
            }
          );
        }
        return (
          options.route?.(resolution.file, edge) ?? {
            path: resolution.file.bundlerPath,
            namespace: INSTALLED_NAMESPACE,
            sideEffects: resolution.file.sideEffects,
          }
        );
      });
      build.onLoad({ filter: /.*/, namespace: "server-only" }, () => ({
        contents: "export {};\n",
        loader: "js",
      }));
      // esbuild's own reading of `browser: false`: a module with no exports, whose names read as undefined.
      build.onLoad({ filter: /.*/, namespace: "empty" }, () => ({
        contents: "",
        loader: "js",
      }));
      build.onLoad({ filter: /.*/, namespace: "host-generated" }, (args) => ({
        contents: generated.get(args.path)!,
        loader: "js",
      }));
      build.onLoad({ filter: /.*/, namespace: INSTALLED_NAMESPACE }, async (args) => {
        const file =
          packages.fileAt(args.path) ?? fail(`no resolved installed file at ${args.path}`);
        const source = await packages.text(file);
        if (/\.[jt]sx$/u.test(file.relative))
          return { contents: await installedJsxTransform(source, file.bundlerPath), loader: "js" };
        return { contents: source, loader: installedLoader(file.relative) };
      });
    },
  };
}

const fail = (message: string): never => {
  throw new ClientCompileError("<ecosystem>", "closure", message);
};
