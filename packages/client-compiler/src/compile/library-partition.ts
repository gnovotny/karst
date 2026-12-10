import { parseSync, types as t } from "@babel/core";
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import {
  clientModuleUrl,
  releaseModuleUrl,
  ecosystemLibraryIdsFromBytes,
  ecosystemLibraryIdsHeader,
  libraryBindingFromBytes,
  libraryLinkExports,
  libraryLinkLine,
  libraryLinkLimitsLine,
  libraryLinkWildcardLine,
  libraryLinkPreloadLine,
} from "@karst/atlas";
import type * as esbuild from "esbuild";
import type { OutputAsset, OutputChunk, Plugin, RolldownBuild } from "rolldown";
import { FILE_ROUTE_FLAGS_MODULE_SOURCE } from "@karst/nf-transform";

import {
  ClientCompileError,
  ClientInstalledPackageError,
  CLIENT_INSTALLED_PACKAGE_CODES,
  type EmittedModule,
  type LibraryPartitionBarrels,
} from "./contracts";
import {
  ecosystemSpecifiers,
  LUCIDE_CORE_SPECIFIER,
  notInstalledBrowserLibrary,
} from "./ecosystem-specifiers";
import { applyEdits, asciiLiteralEdits } from "./ascii-literals";
import {
  estreeLazyModuleDeclaration,
  lazyModuleDeclarations,
  type LazyModuleDeclaration,
} from "./lazy-module-assets";
import type { LibraryExtension, LibraryExtensionModule } from "./library-extension";
import {
  INSTALLED_NAMESPACE,
  InstalledPackages,
  installedJsxTransform,
  installedPackageCandidates,
  installedPackagesPlugin,
  SERVER_ONLY_PATTERN,
  SOLID_CORE_PATTERN,
  type InstalledFile,
  type InstalledPackagesSource,
} from "./installed-packages";
import { captureBundlerProvider, type BundlerProvider } from "./bundler-provider";
import { extractLucide, type LucideExtraction } from "./lucide-extract";
import { LUCIDE_GENERATOR_VERSION, type LucideBarrelEntry } from "./lucide-generator";
import {
  encodeLucideSection,
  isLucideBarrelEntry,
  isLucideIconRoot,
  LUCIDE_PACKAGE,
  LUCIDE_PLACEHOLDER,
  lucideBarrelRows,
  lucideRootSpecifierOf,
  lucideRows,
  readLucideSection,
  type LucideRows,
  type LucideSection,
} from "./lucide-partition";

export type { BundlerProvider };
export { LUCIDE_CORE_SPECIFIER };

/**
 * The release's packages load as one stable module partition, compiled at release time
 * (a source checkout compiles it in process). Module boundaries depend only on the installed
 * graph and the fixed root set, never on what the app imports, so a revision that imports one
 * more export loads more modules of the same partition. Project packages build as its extension
 * (`compileLibraryExtension`).
 */

/** The page shares one Router instance: Router is one eager bundle, never a partition root. */
const ROUTER = "@solidjs/router";
/** Router's file-routes adapter: one module graph with Router, so it ships in the Router bundle. */
const ROUTER_FS = "@solidjs/router/fs";
/**
 * Packages the base runtime supplies through its exact entries. Any other file of these packages,
 * such as `@solidjs/web/jsx-runtime` resolving to a second copy of `dist/web.js`, would be a
 * second, disconnected Solid instance.
 */
const SOLID_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/signals",
]);
/** Specifiers loaded as one namespace root whose static closure is one core group. */
const CORE_SPECIFIERS: ReadonlySet<string> = new Set(["karst/catalog"]);
/**
 * The release packages whose exports are partition roots; Router is the Router bundle. Lucide's
 * single-star `./icons/*` export expands to one root per icon file.
 */
const PARTITION_PACKAGES: readonly string[] = ["karst", "@lucide/solid", "@solidjs/meta"];
const GROUPING = "rolldown-strict-execution-order-core-lazy-resolver/3";

/**
 * A root's or held facade's Rolldown entry name, from its specifier or installed file alone: a
 * name by position would rename every later root when a root is added, and every later held facade
 * when the held set changes, and so change their bytes and URLs. Readable prefix, digest for
 * uniqueness; `compileLibraryPartition` refuses two equal names.
 */
function entryName(kind: "r" | "h", value: string | readonly string[]): string {
  const readable = (typeof value === "string" ? value : value[0]!)
    .replace(/[^A-Za-z0-9_.-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  const digest = hashCanonicalId("b3:", encode(JSON.stringify([kind, value]))).slice(
    "b3:".length,
    "b3:".length + 12,
  );
  return `${kind}-${readable}-${digest}`;
}
/** The resolver binding a lazy edge calls; library extensions use it too. */
export const LAZY_BINDING = "__karst_lazy_url$";

/**
 * The fixed lazy resolver. A dynamic edge names its target by a key that depends on the target's
 * module identities, never its bytes, so a lazy chunk that statically imports its importer does
 * not make byte addressing cyclic. Import maps are refused, so the loader
 * registers the manifest's key-to-URL table here before importing any partition module.
 */
const LAZY_RESOLVER_SOURCE =
  "const table = new Map();\n" +
  "export function register(entries) { for (const [key, url] of entries) { const prior = table.get(key); " +
  'if (prior !== undefined && prior !== url) throw new Error("lazy module " + key + " names two URLs"); table.set(key, url); } }\n' +
  "export function lazyModuleUrl(key) { const url = table.get(key); " +
  'if (url === undefined) throw new Error("unregistered lazy module " + key); return url; }\n';

const encode = (text: string) => new TextEncoder().encode(text);

export const LIBRARY_LAZY_RESOLVER: EmittedModule = Object.freeze(
  (() => {
    const bytes = encode(LAZY_RESOLVER_SOURCE);
    const hash = hashCanonicalId("b3:", bytes);
    return { bytes, hash, url: releaseModuleUrl(hash), map: new Uint8Array() };
  })(),
);

/**
 * A module generated from Lucide's icon data instead of stored. An icon's range is in the compiled
 * partition's `lucide.data`. Encoding reads this tag to choose a row's form; a decoded row has none
 * and generates the same bytes on first read.
 */
export type LibraryPartitionGenerated =
  | Readonly<{ kind: "factory" }>
  | Readonly<{ kind: "icon"; name: string; offset: number; length: number }>
  | Readonly<{ kind: "barrel"; entry: LucideBarrelEntry }>;

export interface LibraryPartitionModule {
  readonly url: string;
  readonly hash: `b3:${string}`;
  readonly bytes: Uint8Array;
  readonly generated?: LibraryPartitionGenerated;
  /** Partition modules this one imports statically; the eager base and resolver are not listed. */
  readonly imports: readonly string[];
  /** Lazy keys of the modules this one imports dynamically, through the resolver. */
  readonly lazyImports: readonly `b3:${string}`[];
  /** Present on a module some partition module imports dynamically. */
  readonly lazyKey?: `b3:${string}`;
}

/**
 * One fixed root per specifier (a package entry or export subpath): a facade that re-exports every
 * export of it. A root per export would buy nothing: under strict execution order an export
 * reached through a barrel entry runs the barrel's initializer, which runs every module the barrel
 * imports, so it would load and run what the namespace root does.
 */
export interface LibraryPartitionRoot {
  readonly specifier: string;
  readonly url: string;
  /** A partition root's entry file (`name@version:path`): an extension import of it is this root. */
  readonly file?: string;
  /**
   * Present on an extension root that is a held root of the partition: the only names an import
   * of the specifier may take.
   */
  readonly exports?: readonly string[];
}

/**
 * A package entry the partition holds without a root of its own (`@floating-ui/dom`, imported by
 * `@kobalte/core`), as its own facade keyed by the installed file. A package added later that
 * resolves an import to this file links to this module, so the page keeps one instance.
 */
export interface LibraryPartitionHeldRoot {
  readonly file: string;
  readonly url: string;
  /**
   * Sorted: only the names the partition's own files take from the entry, so holding it keeps no
   * code the partition would otherwise drop. An import of any other name is refused.
   */
  readonly exports: readonly string[];
}

/** A candidate specifier left out of the partition or extension; importing it is refused with this reason. */
export interface LibraryPartitionExclusion {
  readonly specifier: string;
  /**
   * `commonjs`: the partition reaches CommonJS (an extension admits it). `partition-instance`: an
   * extension would hold its own copy of a release package or of a package instance the partition
   * holds (KST_DEPENDENCY_SECOND_INSTANCE). `partition-export`: an extension imports a name of a held entry that the
   * partition does not keep, or imports a held entry dynamically. `unresolved`: an import the
   * installation does not resolve. `builtin`: an import of a Node builtin without a `browser`
   * replacement (KST_DEPENDENCY_NODE_BUILTIN). `computed-require`: a `require` whose argument is not a string literal
   * (KST_DEPENDENCY_COMPUTED_REQUIRE). `not-locked`: an extension build reached a package the lockfile does not record
   * (KST_DEPENDENCY_NOT_LOCKED). `unresolved-import`: a file an extension build reaches imports a file or export its
   * installation lacks, or a name the base Solid library does not export (KST_DEPENDENCY_IMPORT_UNRESOLVED). `admission`: an export no browser import can load. `build`:
   * esbuild could not compile its closure.
   */
  readonly reason:
    | "commonjs"
    | "css"
    | "router-instance"
    | "solid-instance"
    | "partition-instance"
    | "partition-export"
    | "unresolved"
    | "builtin"
    | "computed-require"
    | "not-locked"
    | "unresolved-import"
    | "admission"
    | "build";
  readonly file: string;
  /**
   * The installed package a repair names, when the extension knows it: the specifier's own
   * package, or for `not-locked` the package the lockfile lacks.
   */
  readonly package?: Readonly<{ name: string; version: string }>;
}

export interface LibraryPartition {
  /** Binds the compiled files and edges, eager base, compiler, grouping, resolver and root set. */
  readonly identity: `b3:${string}`;
  /**
   * Every candidate specifier it was compiled from, sorted: roots, Router and exclusions. The
   * project's packages link as its extension (`compileLibraryExtension`).
   */
  readonly specifiers: readonly string[];
  readonly library: Readonly<{ url: string; hash: string }>;
  /** The eager Router bundle when Router is installed. */
  readonly router: EmittedModule | undefined;
  /** Entry files (`name@version:path`) of the specifiers the Router bundle exports, sorted. */
  readonly routerFiles: readonly string[];
  /** `name@version` of every package whose files the partition or its Router bundle holds, sorted. */
  readonly packages: readonly string[];
  /**
   * `name@version` of every package whose manifest the compile read, sorted, named as the resolver
   * names a package (`manifestsRead`): every entry of `packages`, and each package the build read
   * but dropped. A release pins these (`releaseClosurePins`), since each can move the identity.
   */
  readonly read: readonly string[];
  readonly resolver: EmittedModule;
  readonly modules: ReadonlyMap<string, LibraryPartitionModule>;
  /** Sorted by specifier. */
  readonly roots: readonly LibraryPartitionRoot[];
  /** Sorted by file, then kept names. */
  readonly held: readonly LibraryPartitionHeldRoot[];
  /**
   * Present on a compile whose Lucide modules are generated: the generator version and the icon
   * literals. A decoded partition is never encoded again, so it has neither this nor row tags.
   */
  readonly lucide?: Readonly<{ generator: number; data: Uint8Array }>;
  /** Sorted lazy key to URL table that the loader registers. */
  readonly lazy: readonly (readonly [`b3:${string}`, string])[];
  /** Source-owned lazy identities to the exact client module and its static closure. */
  readonly assets: Readonly<Record<string, readonly string[]>>;
  /** Binding identity of each specifier in the partition, Router included. */
  readonly libraryIds: Readonly<Record<string, `b3:${string}`>>;
  /**
   * Entry specifier to each export name another root's entry file defines, to that root and the
   * name it exports (`barrelTable`). Only roots that re-export another root have a row.
   */
  readonly barrels: LibraryPartitionBarrels;
  readonly exclusions: readonly LibraryPartitionExclusion[];
}

export interface LibraryPartitionInput {
  /** The installation holding the release packages. */
  readonly source: InstalledPackagesSource;
  /** Packages whose export subpaths are roots; `karst` unless a test names its own. */
  readonly packages?: readonly string[];
  readonly library: Readonly<{ url: string; hash: string }>;
  /** Builds the eager Router bundle; the partition itself always compiles with Rolldown. */
  readonly bundlerProvider?: BundlerProvider;
  /**
   * Identity of the compiler that transforms installed JSX (the running release, or a digest of
   * the source compiler); partition modules depend on its output.
   */
  readonly compiler: string;
}

type Rolldown = typeof import("rolldown");

const emittedExtensionModule = (row: LibraryExtensionModule): EmittedModule =>
  Object.freeze({ bytes: row.bytes, hash: row.hash, url: row.url, map: new Uint8Array() });

const fail = (phase: ClientCompileError["phase"], message: string, cause?: unknown): never => {
  throw new ClientCompileError("<ecosystem>", phase, message, cause);
};

/**
 * Identity of a binding the partition delivers. The release fixes these packages, so the
 * partition's compiled files and edges stand for the closure; a held root's `exports` are named.
 */
function releaseBindingId(
  specifier: string,
  content: `b3:${string}`,
  libraryUrl: string,
): `b3:${string}` {
  return hashCanonicalId(
    "b3:",
    encode(
      JSON.stringify({
        domain: "release-library-binding-v2",
        specifier,
        content,
        libraryUrl,
        dev: false,
      }),
    ),
  );
}

/**
 * The specifier URLs authored imports link through (see `rewriteSpecifiers`): each specifier's root,
 * and the Router bundle.
 */
/** The Router bundle also exports `@solidjs/router/fs` whenever the installed graph has it. */
function shipsRouterFs(partition: Pick<LibraryPartition, "router" | "specifiers">): boolean {
  return partition.router !== undefined && partition.specifiers.includes(ROUTER_FS);
}

export function libraryPartitionSpecifierUrls(
  partition: Pick<LibraryPartition, "roots" | "router" | "specifiers">,
): Map<string, string> {
  const urls = new Map<string, string>();
  for (const root of partition.roots) urls.set(root.specifier, root.url);
  if (partition.router !== undefined) {
    urls.set(ROUTER, partition.router.url);
    if (shipsRouterFs(partition)) urls.set(ROUTER_FS, partition.router.url);
  }
  return urls;
}

export interface LibraryPartitionLink {
  /**
   * The revision's installed-library module: the binding identity header, registration of the
   * lazy table with the resolver, and `export *` of each requested specifier's root. Interpreted
   * bindings read this one namespace.
   */
  readonly module: EmittedModule;
  /**
   * Every other module the revision may load: the resolver, the fixed eager Router bundle, the
   * static closure of the requested roots, and each lazy module reachable from it with its static
   * closure. Sorted by URL.
   */
  readonly closure: readonly EmittedModule[];
  /** Specifier to root URL, for authored imports. */
  readonly urls: ReadonlyMap<string, string>;
}

/**
 * Link the requested installed specifiers of one revision to the partition. A specifier outside
 * the partition is refused with its exclusion reason when it has one.
 */
export function libraryPartitionLink(
  partition: LibraryPartition,
  requested: readonly string[],
  extension?: LibraryExtension,
): LibraryPartitionLink {
  const specifiers = ecosystemSpecifiers(requested);
  if (extension !== undefined && extension.partition !== partition.identity) {
    fail("closure", "library extension was compiled against another partition");
  }
  const rootOf = new Map(
    [...partition.roots, ...(extension?.roots ?? [])].map((root) => [root.specifier, root.url]),
  );
  const exclusions = [...partition.exclusions, ...(extension?.exclusions ?? [])];
  const urls = new Map<string, string>();
  for (const specifier of specifiers) {
    const url =
      specifier === ROUTER || (specifier === ROUTER_FS && shipsRouterFs(partition))
        ? partition.router?.url
        : rootOf.get(specifier);
    if (url === undefined) {
      const excluded = exclusions.find((row) => row.specifier === specifier);
      if (
        excluded !== undefined &&
        Object.hasOwn(CLIENT_INSTALLED_PACKAGE_CODES, excluded.reason)
      ) {
        throw new ClientInstalledPackageError(
          specifier,
          excluded.reason as keyof typeof CLIENT_INSTALLED_PACKAGE_CODES,
          excluded.file,
          excluded.package,
        );
      }
      fail(
        "specifier",
        excluded === undefined
          ? notInstalledBrowserLibrary(specifier)
          : `${JSON.stringify(specifier)} cannot load in the browser (${excluded.reason}: ${excluded.file})`,
      );
    }
    urls.set(specifier, url!);
  }
  // Extension modules import partition roots, Router and the base library by URL, and their lazy
  // modules by key.
  const extended = new Set<string>();
  const externals = new Set<string>();
  const extensionLazy = new Map<`b3:${string}`, string>();
  const extensionByKey = new Map(extension?.lazy ?? []);
  const pendingExtension = [...urls.values()].filter((url) => extension?.modules.has(url) === true);
  while (pendingExtension.length > 0) {
    const url = pendingExtension.pop()!;
    if (extended.has(url)) continue;
    const row =
      extension!.modules.get(url) ??
      fail("closure", `${url} is not a module of the library extension`);
    extended.add(url);
    pendingExtension.push(...row.imports);
    for (const key of row.lazyImports) {
      const target =
        extensionByKey.get(key) ?? fail("closure", `extension lazy key ${key} has no module`);
      extensionLazy.set(key, target);
      pendingExtension.push(target);
    }
    for (const external of row.externals) externals.add(external);
  }
  const eager = libraryPartitionClosure(
    partition,
    [...urls.values(), ...externals].filter((url) => partition.modules.has(url)),
  );
  const { lazy, reached } = libraryPartitionLazyClosure(partition, eager);
  const lazyTable = [...lazy, ...extensionLazy].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const ids = Object.fromEntries(
    specifiers.map((specifier) => [
      specifier,
      partition.libraryIds[specifier] ??
        extension?.libraryIds[specifier] ??
        fail("closure", `${specifier} has no library identity`),
    ]),
  );
  const moduleOf = (text: string): EmittedModule => {
    const bytes = encode(text);
    const hash = hashCanonicalId("b3:", bytes);
    return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
  };
  // Imports evaluate in order and before the importer's body, so registration is its own module,
  // imported first: a root whose initializer calls `import()` finds its lazy target registered.
  const router = partition.router;
  const registration = moduleOf(
    `import { register } from ${JSON.stringify(partition.resolver.url)};\n` +
      (router === undefined
        ? ""
        : `import { _$installRouterRevalidate } from ${JSON.stringify(partition.library.url)};\n` +
          `import { revalidate, _$onHydrationAdopt } from ${JSON.stringify(router.url)};\n` +
          `_$installRouterRevalidate(revalidate, _$onHydrationAdopt);\n`) +
      `register(${JSON.stringify(lazyTable)});\n`,
  );
  const emitted = (row: LibraryPartitionModule): EmittedModule =>
    Object.freeze({ bytes: row.bytes, hash: row.hash, url: row.url, map: new Uint8Array() });
  // Router is fixed eager core even when no authored or program root imports it.
  const closure = [
    partition.resolver,
    registration,
    ...(router === undefined ? [] : [router]),
    ...[...reached].map((url) => emitted(partition.modules.get(url)!)),
    ...[...extended].map((url) => emittedExtensionModule(extension!.modules.get(url)!)),
  ].sort((left, right) => (left.url < right.url ? -1 : left.url > right.url ? 1 : 0));
  // Preload only static edges from selected roots. Full retention also includes lazy targets;
  // traversing that closure here would fetch charts/date-picker code before first render.
  const staticUrls = new Set([
    partition.resolver.url,
    registration.url,
    ...(router === undefined ? [] : [router.url]),
  ]);
  const staticPending = [...urls.values()];
  while (staticPending.length > 0) {
    const url = staticPending.pop()!;
    if (url === partition.library.url || staticUrls.has(url)) continue;
    staticUrls.add(url);
    const native = partition.modules.get(url);
    const added = extension?.modules.get(url);
    if (native !== undefined) {
      staticPending.push(...native.imports);
    } else if (added !== undefined) staticPending.push(...added.imports, ...added.externals);
    else if (url !== router?.url) fail("closure", `${url} is outside the library's static graph`);
  }
  const preload = closure
    .filter((row) => staticUrls.has(row.url))
    .map(({ url, hash }) => ({ url, hash }));
  const limits = new Map(
    (extension?.roots ?? []).flatMap((root) =>
      root.exports !== undefined && urls.get(root.specifier) === root.url
        ? [[root.url, root.exports] as const]
        : [],
    ),
  );
  // An interpreted binding of a barrel name reads the target root's namespace by that name.
  const aliases = barrelAliasesOf(partition.barrels);
  const aliased = [...urls.keys()].some((specifier) => aliases.has(specifier));
  const module = moduleOf(
    ecosystemLibraryIdsHeader(ids) +
      libraryLinkLine({
        partition: partition.identity,
        ...(extended.size === 0 ? {} : { extension: extension!.identity }),
      }) +
      libraryLinkPreloadLine(preload) +
      libraryLinkLimitsLine(limits) +
      `import ${JSON.stringify(registration.url)};\n` +
      libraryLinkExports([...urls.values()]) +
      [...urls]
        .map(
          ([, url], index) =>
            `import * as __karstLibraryNamespace${index} from ${JSON.stringify(url)};\n`,
        )
        .join("") +
      (aliased ? BARREL_VIEW_SOURCE : "") +
      `export const __karstEcosystemLibraryNamespacesV1 = Object.freeze({${[...urls]
        .map(([specifier], index) => {
          const names = aliases.get(specifier);
          const namespace = `__karstLibraryNamespace${index}`;
          return `${JSON.stringify(specifier)}: ${
            names === undefined
              ? namespace
              : `__karstBarrelView(${namespace}, ${JSON.stringify(names)})`
          }`;
        })
        .join(", ")}});\n` +
      libraryLinkWildcardLine(extension?.wildcard ?? []),
  );
  return Object.freeze({ module, closure: Object.freeze(closure), urls });
}

/**
 * A barrel target root's namespace for interpreted reads: its own exports, plus each barrel name
 * that resolves to it (`Bell` for `default` of `@lucide/solid/icons/bell`), all live. Barrel names
 * are not enumerable, so the view's `Object.keys` are the namespace's.
 */
const BARREL_VIEW_SOURCE =
  "const __karstBarrelView = (namespace, aliases) => { const view = Object.create(null); " +
  "for (const name of Object.keys(namespace)) Object.defineProperty(view, name, { enumerable: true, get: () => namespace[name] }); " +
  "for (const [alias, name] of aliases) Object.defineProperty(view, alias, { get: () => namespace[name] }); " +
  "return Object.freeze(view); };\n";
const BARREL_ALIASES = new WeakMap<LibraryPartitionBarrels, ReturnType<typeof barrelAliases>>();
const barrelAliasesOf = (barrels: LibraryPartitionBarrels) =>
  BARREL_ALIASES.get(barrels) ?? BARREL_ALIASES.set(barrels, barrelAliases(barrels)).get(barrels)!;

const PARTITION_CODEC = "library-partition-record-v8";
const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * A record's layout: one JSON index line, then the bytes its rows name by `offset` and `length`
 * from the first byte after the newline. The index and the bytes join here.
 */
export function joinLibraryRecord(index: unknown, parts: readonly Uint8Array[]): Uint8Array {
  const line = encode(`${JSON.stringify(index)}\n`);
  const record = new Uint8Array(parts.reduce((total, part) => total + part.length, line.length));
  record.set(line);
  let at = line.length;
  for (const part of parts) {
    record.set(part, at);
    at += part.length;
  }
  return record;
}

/** Hands out each part's offset as it is appended, in record order. */
export function libraryRecordParts(): Readonly<{
  parts: readonly Uint8Array[];
  append: (bytes: Uint8Array) => number;
}> {
  const parts: Uint8Array[] = [];
  let end = 0;
  return {
    parts,
    append(bytes) {
      const offset = end;
      parts.push(bytes);
      end += bytes.length;
      return offset;
    },
  };
}

/** The index and body of a record, or undefined for bytes with no JSON object on the first line. */
export function splitLibraryRecord(
  bytes: Uint8Array,
): Readonly<{ index: Record<string, unknown>; body: Uint8Array }> | undefined {
  const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const newline = view.indexOf(0x0a);
  if (newline < 0) return undefined;
  let index: unknown;
  try {
    index = JSON.parse(new TextDecoder().decode(view.subarray(0, newline)));
  } catch {
    return undefined;
  }
  return index === null || typeof index !== "object" || Array.isArray(index)
    ? undefined
    : { index: index as Record<string, unknown>, body: view.subarray(newline + 1) };
}

/**
 * A record's ranges in record order. Each must start where the previous ended, and `exact` says the
 * last ended at the end of the file: a truncated record has no such reading.
 */
export function libraryRecordRanges(body: Uint8Array): {
  /** Claims the next range: false unless it is in bounds and starts where the previous ended. */
  claim: (offset: unknown, length: unknown) => boolean;
  view: (offset: unknown, length: unknown) => Uint8Array | undefined;
  readonly exact: boolean;
} {
  let end = 0;
  const claim = (offset: unknown, length: unknown) => {
    if (
      offset !== end ||
      typeof length !== "number" ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      end + length > body.length
    )
      return false;
    end += length;
    return true;
  };
  return {
    claim,
    view: (offset, length) =>
      claim(offset, length) ? body.subarray(offset as number, end) : undefined,
    get exact() {
      return end === body.length;
    },
  };
}

/**
 * The barrel table as `[[entries, [[root, name, aliases]]]]`, sorted. Rows are grouped by target,
 * since most targets take several names (`Bell`, `BellIcon`, `LucideBell`), and entries with equal
 * tables share one group (`@lucide/solid` and `@lucide/solid/icons` name one file).
 */
function encodeBarrels(barrels: LibraryPartitionBarrels): unknown {
  const groups = new Map<string, string[]>();
  for (const [entry, table] of barrels) {
    const byTarget = new Map<string, string[]>();
    for (const [name, [target, as]] of table) {
      const key = JSON.stringify([target, as]);
      (byTarget.get(key) ?? byTarget.set(key, []).get(key)!).push(name);
    }
    const rows = JSON.stringify(
      [...byTarget]
        .sort(([left], [right]) => compare(left, right))
        .map(([key, names]) => [...(JSON.parse(key) as [string, string]), names.sort(compare)]),
    );
    (groups.get(rows) ?? groups.set(rows, []).get(rows)!).push(entry);
  }
  return [...groups]
    .map(([rows, entries]) => [entries.sort(compare), JSON.parse(rows) as unknown] as const)
    .sort(([left], [right]) => compare(left[0]!, right[0]!));
}

function decodeBarrels(
  value: unknown,
  roots: ReadonlySet<string>,
  invalid: (detail: string) => never,
): LibraryPartitionBarrels {
  const isString = (item: unknown): item is string => typeof item === "string";
  if (!Array.isArray(value)) return invalid("barrels");
  const barrels = new Map<string, ReadonlyMap<string, readonly [string, string]>>();
  for (const group of value as unknown[]) {
    const [entries, targets] = Array.isArray(group) ? group : [];
    if (
      !Array.isArray(entries) ||
      entries.length === 0 ||
      !entries.every((entry) => isString(entry) && roots.has(entry) && !barrels.has(entry)) ||
      !Array.isArray(targets)
    )
      return invalid("barrel entries");
    const table = new Map<string, readonly [string, string]>();
    for (const target of targets as unknown[]) {
      const [root, as, names] = Array.isArray(target) ? target : [];
      if (
        !isString(root) ||
        !roots.has(root) ||
        entries.includes(root) ||
        !isString(as) ||
        !Array.isArray(names) ||
        !names.every(isString)
      )
        return invalid(`barrel of ${String(entries[0])}`);
      const link = Object.freeze([root, as] as const);
      for (const name of names) {
        if (table.has(name)) return invalid(`barrel name ${name} of ${String(entries[0])}`);
        table.set(name, link);
      }
    }
    for (const entry of entries as string[]) barrels.set(entry, table);
  }
  return barrels;
}

/**
 * The partition as a release ships it: the index line, then each stored module, the Router bundle
 * and the icon literals, in that order. A generated row stores a hash and, for an icon, its literal's
 * range. Icon roots live in the Lucide section (`encodeLucideSection`), so `specifiers` holds only
 * those that are no root, and `roots`, `libraryIds` and `barrels` only the rest.
 */
export function encodeLibraryPartition(partition: LibraryPartition): Uint8Array {
  const { parts, append } = libraryRecordParts();
  const modules = [...partition.modules.values()]
    .filter((module) => module.generated === undefined)
    .map((module) => ({
      hash: module.hash,
      offset: append(module.bytes),
      length: module.bytes.length,
      imports: module.imports,
      lazyImports: module.lazyImports,
      ...(module.lazyKey === undefined ? {} : { lazyKey: module.lazyKey }),
    }));
  const router =
    partition.router === undefined
      ? null
      : [partition.router.hash, append(partition.router.bytes), partition.router.bytes.length];
  const generated = partition.lucide !== undefined;
  const lucide = generated ? encodeLucideSection(partition, append) : null;
  const inSection = (specifier: string) => generated && isLucideIconRoot(specifier);
  const rootSpecifiers = new Set(partition.roots.map((root) => root.specifier));
  return joinLibraryRecord(
    {
      codec: PARTITION_CODEC,
      identity: partition.identity,
      specifiers: partition.specifiers.filter((specifier) => !rootSpecifiers.has(specifier)),
      library: partition.library,
      router,
      routerFiles: partition.routerFiles,
      packages: partition.packages,
      read: partition.read,
      resolver: partition.resolver.hash,
      modules,
      lucide,
      roots: partition.roots
        .filter((root) => !inSection(root.specifier))
        .map((root) => [root.specifier, root.file, root.url]),
      held: partition.held,
      assets: partition.assets,
      libraryIds: Object.fromEntries(
        Object.entries(partition.libraryIds).filter(([specifier]) => !inSection(specifier)),
      ),
      barrels: encodeBarrels(
        new Map(
          [...partition.barrels].filter(([entry]) => !(generated && isLucideBarrelEntry(entry))),
        ),
      ),
      exclusions: partition.exclusions,
    },
    parts,
  );
}

/**
 * Decode shipped partition bytes. Each hash comes from its row and each URL from that hash: no
 * bytes are hashed and no generator runs here. Bounds that are not exact, another generator version,
 * and a root, import or lazy edge naming no module of the record are refused, never repaired.
 */
export function decodeLibraryPartition(bytes: Uint8Array): LibraryPartition {
  const invalid = (detail: string): never =>
    fail("closure", `shipped library partition is invalid: ${detail}`);
  const split = splitLibraryRecord(bytes);
  if (split === undefined) return fail("closure", "shipped library partition has no JSON index");
  const { index: record, body } = split;
  const strings = (value: unknown) =>
    Array.isArray(value) && value.every((item) => typeof item === "string");
  if (
    record.codec !== PARTITION_CODEC ||
    typeof record.identity !== "string" ||
    record.resolver !== LIBRARY_LAZY_RESOLVER.hash ||
    !strings(record.specifiers) ||
    !strings(record.routerFiles) ||
    !strings(record.packages) ||
    !strings(record.read)
  ) {
    invalid("codec, identity, specifiers, router files, packages, read or resolver");
  }
  const library = record.library as LibraryPartition["library"];
  if (
    typeof library?.url !== "string" ||
    typeof library.hash !== "string" ||
    releaseModuleUrl(library.hash) !== library.url
  ) {
    invalid("library");
  }
  const ranges = libraryRecordRanges(body);
  const stored = new Map<string, LibraryPartitionModule>();
  for (const row of (Array.isArray(record.modules) ? record.modules : invalid("modules")) as Record<
    string,
    unknown
  >[]) {
    const hash = row.hash;
    if (!isCanonicalId("b3:", hash)) return invalid("module hash");
    const url = releaseModuleUrl(hash);
    const moduleBytes = ranges.view(row.offset, row.length) ?? invalid(`bounds of ${url}`);
    if (!Array.isArray(row.imports) || !Array.isArray(row.lazyImports)) invalid(`edges of ${url}`);
    if (stored.has(url)) invalid(`two rows of ${url}`);
    stored.set(
      url,
      Object.freeze({
        url,
        hash,
        bytes: moduleBytes,
        imports: Object.freeze(row.imports as string[]),
        lazyImports: Object.freeze(row.lazyImports as `b3:${string}`[]),
        ...(row.lazyKey === undefined ? {} : { lazyKey: row.lazyKey as `b3:${string}` }),
      }),
    );
  }
  let router: EmittedModule | undefined;
  if (record.router !== null) {
    const [hash, offset, length] = (
      Array.isArray(record.router) ? record.router : invalid("router")
    ) as unknown[];
    if (!isCanonicalId("b3:", hash)) return invalid("router hash");
    router = Object.freeze({
      bytes: ranges.view(offset, length) ?? invalid("bounds of the Router bundle"),
      hash,
      url: releaseModuleUrl(hash),
      map: new Uint8Array(),
    });
  }
  if (!Array.isArray(record.roots)) invalid("roots");
  const listedRoots: LibraryPartitionRoot[] = [];
  for (const row of record.roots as unknown[]) {
    const [specifier, file, url] = (Array.isArray(row) ? row : invalid("root")) as unknown[];
    if (typeof specifier !== "string" || typeof file !== "string" || typeof url !== "string")
      return invalid("root");
    listedRoots.push(Object.freeze({ specifier, file, url }));
  }
  const listedBarrels = decodeBarrels(
    record.barrels,
    new Set(listedRoots.map((root) => root.specifier)),
    invalid,
  );
  let section: LucideSection | undefined;
  if (record.lucide !== null) {
    const value = record.lucide as Readonly<Record<string, unknown>> | undefined;
    if (value?.generator !== LUCIDE_GENERATOR_VERSION)
      invalid(`Lucide generator ${String(value?.generator)}, not ${LUCIDE_GENERATOR_VERSION}`);
    const core =
      listedRoots.find((root) => root.specifier === LUCIDE_CORE_SPECIFIER) ??
      invalid("no Lucide core root");
    section = readLucideSection(value!, {
      body,
      claim: ranges.claim,
      core,
      web: library.url,
      invalid,
    });
  }
  if (!ranges.exact) invalid("bounds: the last range does not end at the end of the file");
  const hasModule = (url: string) => stored.has(url) || section?.has(url) === true;
  const storedRows = [...stored.values()];
  const lazy = storedRows
    .flatMap((module) =>
      module.lazyKey === undefined ? [] : [Object.freeze([module.lazyKey, module.url] as const)],
    )
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const keys = new Set(lazy.map(([key]) => key));
  const held = (
    Array.isArray(record.held) ? record.held : invalid("held roots")
  ) as LibraryPartitionHeldRoot[];
  const assets = record.assets;
  if (
    assets === null ||
    typeof assets !== "object" ||
    Array.isArray(assets) ||
    Object.values(assets).some(
      (urls: unknown) =>
        !Array.isArray(urls) ||
        urls.length === 0 ||
        urls.some((url: unknown) => typeof url !== "string" || !hasModule(url)),
    )
  )
    invalid("lazy assets");
  // A generated row's edges come from the section's own rows, so only stored rows can name a
  // missing module.
  if (
    storedRows.some(
      (module) =>
        module.imports.some((url) => !hasModule(url)) ||
        module.lazyImports.some((key) => !keys.has(key)),
    ) ||
    listedRoots.some((root) => !hasModule(root.url)) ||
    held.some(
      (root) =>
        typeof root.file !== "string" ||
        !hasModule(root.url) ||
        !Array.isArray(root.exports) ||
        root.exports.some((name: unknown) => typeof name !== "string"),
    )
  ) {
    invalid("an edge or root names no module");
  }
  const edges = {
    get: (url: string) => {
      const imports = stored.get(url)?.imports ?? section?.importsOf(url);
      return imports === undefined ? undefined : { imports };
    },
  };
  for (const urls of Object.values(assets as Record<string, string[]>)) {
    const closure = libraryPartitionClosure({ modules: edges }, [urls[0]!]);
    if (urls.length !== closure.size || urls.some((url) => !closure.has(url)))
      invalid("lazy asset closure");
  }
  // What a link reads is built together on first read: most of a decode's work, and none of it is
  // needed until a session links.
  let tables:
    | Readonly<{
        modules: ReadonlyMap<string, LibraryPartitionModule>;
        roots: readonly LibraryPartitionRoot[];
        specifiers: readonly string[];
        libraryIds: Readonly<Record<string, `b3:${string}`>>;
      }>
    | undefined;
  const tablesOf = () => {
    if (tables !== undefined) return tables;
    const generated = section?.tables();
    const roots = Object.freeze(
      generated === undefined
        ? listedRoots
        : [...listedRoots, ...generated.roots].sort((left, right) =>
            compare(left.specifier, right.specifier),
          ),
    );
    const libraryIds = record.libraryIds as Record<string, `b3:${string}`>;
    for (const [specifier, id] of generated?.ids ?? []) libraryIds[specifier] = id;
    tables = {
      modules:
        generated === undefined
          ? stored
          : new Map<string, LibraryPartitionModule>([
              ...stored,
              ...generated.rows.map((row) => [row.url, row] as const),
            ]),
      roots,
      specifiers: Object.freeze(
        [...roots.map((root) => root.specifier), ...(record.specifiers as string[])].sort(),
      ),
      libraryIds: Object.freeze(libraryIds),
    };
    return tables;
  };
  return Object.freeze({
    identity: record.identity as `b3:${string}`,
    get specifiers() {
      return tablesOf().specifiers;
    },
    library: Object.freeze({ url: library.url, hash: library.hash }),
    router,
    routerFiles: Object.freeze(record.routerFiles as string[]),
    packages: Object.freeze(record.packages as string[]),
    read: Object.freeze(record.read as string[]),
    resolver: LIBRARY_LAZY_RESOLVER,
    get modules() {
      return tablesOf().modules;
    },
    get roots() {
      return tablesOf().roots;
    },
    held: Object.freeze(
      held.map((root) =>
        Object.freeze({
          file: root.file,
          url: root.url,
          exports: Object.freeze([...root.exports]),
        }),
      ),
    ),
    lazy: Object.freeze(lazy),
    assets: Object.freeze(
      Object.fromEntries(
        Object.entries(assets as Record<string, string[]>).map(([id, urls]) => [
          id,
          Object.freeze(urls),
        ]),
      ),
    ),
    get libraryIds() {
      return tablesOf().libraryIds;
    },
    barrels:
      section === undefined ? listedBarrels : new Map([...listedBarrels, ...section.barrels]),
    exclusions: Object.freeze(
      (record.exclusions as LibraryPartitionExclusion[]).map((row) => Object.freeze(row)),
    ),
  });
}

/**
 * Decode rebuilds Lucide's tables and bytes from the section's rows and hashes nothing, and serving
 * trusts the stored hashes, so a package whose tables the rows do not reproduce would serve one
 * icon's bytes under another's id. The compile is where that can be caught: it holds both forms.
 */
function assertRecordReproduces(partition: LibraryPartition): void {
  const decoded = decodeLibraryPartition(encodeLibraryPartition(partition));
  const differs = (what: string) =>
    fail("closure", `@lucide/solid: the decoded record differs from its compile in ${what}`);
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  const roots = ({ roots: rows }: LibraryPartition) =>
    rows.map(({ specifier, file, url }) => [specifier, file, url]);
  const ids = ({ libraryIds }: LibraryPartition) =>
    Object.entries(libraryIds).sort(([left], [right]) => compare(left, right));
  if (!same(encodeBarrels(decoded.barrels), encodeBarrels(partition.barrels))) differs("barrels");
  if (!same(roots(decoded), roots(partition))) differs("roots");
  if (!same(ids(decoded), ids(partition))) differs("library ids");
  if (decoded.modules.size !== partition.modules.size) differs("its module rows");
  for (const row of partition.modules.values()) {
    if (row.generated === undefined) continue;
    const read = decoded.modules.get(row.url) ?? differs(`the row of ${row.url}`);
    if (!same(read.imports, row.imports)) differs(`the imports of ${row.url}`);
    if (hashCanonicalId("b3:", read.bytes) !== row.hash) differs(`the bytes of ${row.url}`);
  }
}

/**
 * The modules a link module of this partition loads, re-derived from its identity table: the
 * link's bytes must be exactly what linking its specifiers produces now.
 */
export function libraryLinkModules(
  partition: LibraryPartition,
  link: EmittedModule,
  extension?: LibraryExtension,
): readonly EmittedModule[] {
  const binding = libraryBindingFromBytes(link.bytes);
  if (binding === undefined || binding.partition !== partition.identity) {
    return fail("closure", `library link ${link.url} was linked against another library partition`);
  }
  if (binding.extension !== undefined && binding.extension !== extension?.identity) {
    fail("closure", `library link ${link.url} was linked against another library extension`);
  }
  const relinked = libraryPartitionLink(
    partition,
    Object.keys(ecosystemLibraryIdsFromBytes(link.bytes)),
    extension,
  );
  if (relinked.module.hash !== link.hash || hashCanonicalId("b3:", link.bytes) !== link.hash)
    fail("closure", `library link ${link.url} does not re-derive from its partition`);
  return relinked.closure;
}

/** Only mappings whose complete client module closure this admitted link retains. */
export function libraryLinkAssets(
  partition: LibraryPartition,
  link: EmittedModule,
  extension?: LibraryExtension,
): Readonly<Record<string, readonly string[]>> {
  const retained = new Set(
    libraryLinkModules(partition, link, extension).map((module) => module.url),
  );
  return Object.freeze(
    Object.fromEntries(
      Object.entries(partition.assets).filter(([, urls]) => urls.every((url) => retained.has(url))),
    ),
  );
}

/** Static closure of `urls` within the partition, in no particular order. */
export function libraryPartitionClosure(
  partition: Readonly<{
    modules: Readonly<{
      get: (url: string) => Readonly<{ imports: readonly string[] }> | undefined;
    }>;
  }>,
  urls: Iterable<string>,
): ReadonlySet<string> {
  const reached = new Set<string>();
  const pending = [...urls];
  while (pending.length > 0) {
    const url = pending.pop()!;
    if (reached.has(url)) continue;
    const module = partition.modules.get(url);
    if (module === undefined) throw new TypeError(`${url} is not a module of this partition`);
    reached.add(url);
    pending.push(...module.imports);
  }
  return reached;
}

/**
 * The lazy modules a static closure of partition modules (`eager`) may load: each dynamic edge's
 * key and target URL, following each target's static closure and its dynamic edges in turn, and
 * every module reached, `eager` included. Registering `lazy` with the resolver lets any of
 * `reached` resolve its dynamic imports.
 */
export function libraryPartitionLazyClosure(
  partition: Pick<LibraryPartition, "modules" | "lazy">,
  eager: Iterable<string>,
): Readonly<{ lazy: ReadonlyMap<`b3:${string}`, string>; reached: ReadonlySet<string> }> {
  const byKey = new Map(partition.lazy.map(([key, url]) => [key, url]));
  const reached = new Set(eager);
  const lazy = new Map<`b3:${string}`, string>();
  const pending = [...reached];
  while (pending.length > 0) {
    for (const key of partition.modules.get(pending.pop()!)!.lazyImports) {
      if (lazy.has(key)) continue;
      const url = byKey.get(key) ?? fail("closure", `lazy key ${key} has no module`);
      lazy.set(key, url);
      for (const next of libraryPartitionClosure(partition, [url])) {
        if (!reached.has(next)) {
          reached.add(next);
          pending.push(next);
        }
      }
    }
  }
  return { lazy, reached };
}

interface GraphFacts {
  readonly packages: InstalledPackages;
  /** Entry files of the specifiers the Router bundle exports. */
  readonly routerFiles: ReadonlySet<string>;
  /**
   * Each installed file's module as the plugin loads it, by key. Every `generate` rescans the
   * graph, so without this each pass would repeat the JSX transform of every file it loads.
   */
  readonly loads: Map<string, Promise<InstalledModule>>;
  /** Each read file's byte digest, by key: binding identities hash overlapping closures. */
  readonly digests: Map<string, `b3:${string}`>;
  /**
   * The package root of `@lucide/solid` when its modules are generated. An edge into it from another
   * package ends at a generated module, so its files are neither built nor held.
   */
  readonly lucideRoot: string | undefined;
}

/** Whether `target` is reached across the boundary into generated Lucide. */
const entersLucide = (facts: GraphFacts, importer: InstalledFile, target: InstalledFile) =>
  target.package.root === facts.lucideRoot && importer.package.root !== facts.lucideRoot;

/**
 * The entry files of packages the closure of `starts` imports from another package by bare
 * specifier (`@floating-ui/dom` from `@kobalte/core`), sorted, over the edges a build resolved.
 * Solid, Router and the starts themselves are not held entries; CSS never enters the partition.
 */
function heldEntries(facts: GraphFacts, starts: readonly string[]): string[] {
  const { packages } = facts;
  const reached = new Set<string>();
  const held = new Set<string>();
  const pending = [...starts];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    const importer = packages.file(id)!;
    for (const { specifier, kind, target: targetFile } of packages.edgesFrom(id)) {
      if (kind !== "import" || targetFile === null) continue;
      const target = packages.file(targetFile)!;
      if (target.package.name === ROUTER || SOLID_PACKAGES.has(target.package.name)) continue;
      if (entersLucide(facts, importer, target)) continue;
      if (
        !/^[./#]/u.test(specifier) &&
        !specifier.includes(":") &&
        target.package.root !== importer.package.root &&
        !target.relative.endsWith(".css")
      )
        held.add(target.key);
      pending.push(target.key);
    }
  }
  for (const start of starts) held.delete(start);
  return [...held].sort();
}

type Names = ReadonlySet<string> | "*";
type Take = Readonly<{ names: Names } | { via: string }>;
/** An ESTree node read by field name: the walk reads a few fields of many node kinds. */
type Node = Readonly<Record<string, any>>;
/** A binding another module provides: the target file and the name it exports. */
type Link = readonly [target: string, name: string];

/** What one installed file's source says about its imports and exports. */
interface ModuleShape {
  /** What this file takes from each target. */
  readonly takes: readonly (readonly [target: string, take: Take])[];
  /** Exported name to local binding; `export default <expression>` is `*default*`. */
  readonly locals: ReadonlyMap<string, string>;
  /** Exported name to the binding it re-exports; `export * as ns` re-exports the namespace `*`. */
  readonly reexports: ReadonlyMap<string, Link>;
  readonly stars: readonly string[];
  /** Local import binding to the binding it imports. */
  readonly imports: ReadonlyMap<string, Link>;
  /** Top-level names the source declares. */
  readonly declared: ReadonlySet<string>;
  /** Its lazy module descriptors, read from this parse so the file is not parsed again. */
  readonly lazy: readonly LazyModuleDeclaration[];
}

const langOf = (path: string) =>
  /\.[cm]?ts$/u.test(path)
    ? "ts"
    : path.endsWith(".tsx")
      ? "tsx"
      : path.endsWith(".jsx")
        ? "jsx"
        : "js";
const exportName = (node: Node) => (node.name ?? node.value) as string;

function bindingNames(pattern: Node | null | undefined, into: Set<string>): void {
  if (pattern == null) return;
  if (pattern.type === "Identifier") into.add(pattern.name);
  else if (pattern.type === "ObjectPattern")
    for (const property of pattern.properties)
      bindingNames(property.value ?? property.argument, into);
  else if (pattern.type === "ArrayPattern")
    for (const element of pattern.elements) bindingNames(element, into);
  else if (pattern.type === "RestElement") bindingNames(pattern.argument, into);
  else if (pattern.type === "AssignmentPattern") bindingNames(pattern.left, into);
}

/** Names a declaration statement binds; type-only declarations bind none. */
function declaredNames(statement: Node): Set<string> {
  const names = new Set<string>();
  if (statement.type === "VariableDeclaration" && statement.declare !== true) {
    for (const declarator of statement.declarations) bindingNames(declarator.id, names);
  } else if (
    ["FunctionDeclaration", "ClassDeclaration", "TSEnumDeclaration"].includes(statement.type) &&
    statement.declare !== true &&
    statement.id != null
  ) {
    names.add(statement.id.name);
  }
  return names;
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child !== null && typeof child === "object" && typeof child.type === "string")
        walk(child as Node, visit);
    }
  }
}

/**
 * Each installed file's import and export shape (`ModuleShape`), parsed once from the bytes a build
 * read; undefined for a file no build read or that is not a script.
 */
async function moduleShapes(
  packages: InstalledPackages,
): Promise<(file: string) => ModuleShape | undefined> {
  const { parseAst } = await import("rolldown/parseAst");
  const targetOf = importTargets(packages);
  const shapes = new Map<string, ModuleShape | undefined>();
  return (file) => {
    if (shapes.has(file)) return shapes.get(file);
    const installed = packages.file(file);
    const bytes = packages.bytesOf(file);
    if (
      installed === undefined ||
      bytes === undefined ||
      !/\.[cm]?[jt]sx?$/u.test(installed.relative)
    ) {
      return void shapes.set(file, undefined);
    }
    const text = new TextDecoder().decode(bytes);
    const program = parseAst(
      text,
      { lang: langOf(installed.relative), sourceType: "module" },
      installed.relative,
    ) as unknown as Node;
    const target = (source: unknown) =>
      typeof source === "string" ? targetOf.get(`${file}\0${source}`) : undefined;
    const takes: [string, Take][] = [];
    const locals = new Map<string, string>();
    const reexports = new Map<string, Link>();
    const stars: string[] = [];
    const imports = new Map<string, Link>();
    const declared = new Set<string>();
    const lazy: LazyModuleDeclaration[] = [];
    // `lazyModuleDeclarations` reads only a source that names `moduleUrl`.
    const describes = text.includes("moduleUrl");
    const take = (source: unknown, value: Take) => {
      const resolved = target(source);
      if (resolved !== undefined) takes.push([resolved, value]);
    };
    walk(program, (node) => {
      if (node.type === "ImportExpression") take(node.source?.value, { names: "*" });
      if (describes && node.type === "ObjectExpression") {
        const declaration = estreeLazyModuleDeclaration(node);
        if (declaration !== undefined) lazy.push(declaration);
      }
    });
    for (const statement of program.body as Node[]) {
      for (const name of declaredNames(statement.declaration ?? statement)) declared.add(name);
      const source = statement.source?.value as unknown;
      if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
        const names = new Set<string>();
        let all = false;
        for (const specifier of statement.specifiers as Node[]) {
          if (specifier.importKind === "type") continue;
          const imported =
            specifier.type === "ImportNamespaceSpecifier"
              ? "*"
              : specifier.type === "ImportDefaultSpecifier"
                ? "default"
                : exportName(specifier.imported);
          if (imported === "*") all = true;
          else names.add(imported);
          const resolved = target(source);
          if (resolved !== undefined) imports.set(specifier.local.name, [resolved, imported]);
        }
        take(source, { names: all ? "*" : names });
      } else if (statement.type === "ExportNamedDeclaration" && statement.exportKind !== "type") {
        const resolved = target(source);
        if (statement.declaration != null) {
          for (const name of declaredNames(statement.declaration)) locals.set(name, name);
        }
        const names = new Set<string>();
        for (const specifier of statement.specifiers as Node[]) {
          if (specifier.exportKind === "type") continue;
          const local = exportName(specifier.local);
          if (source === undefined) locals.set(exportName(specifier.exported), local);
          else {
            names.add(local);
            if (resolved !== undefined)
              reexports.set(exportName(specifier.exported), [resolved, local]);
          }
        }
        if (source !== undefined) take(source, { names });
      } else if (statement.type === "ExportAllDeclaration" && statement.exportKind !== "type") {
        const resolved = target(source);
        if (statement.exported == null) {
          take(source, { via: file });
          if (resolved !== undefined) stars.push(resolved);
        } else {
          take(source, { names: "*" });
          if (resolved !== undefined)
            reexports.set(exportName(statement.exported), [resolved, "*"]);
        }
      } else if (statement.type === "ExportDefaultDeclaration") {
        const declaration = statement.declaration as Node;
        const named =
          ["FunctionDeclaration", "ClassDeclaration"].includes(declaration.type) &&
          declaration.id != null;
        locals.set(
          "default",
          named
            ? declaration.id.name
            : declaration.type === "Identifier"
              ? declaration.name
              : "*default*",
        );
      }
    }
    const shape = { takes, locals, reexports, stars, imports, declared, lazy };
    shapes.set(file, shape);
    return shape;
  };
}

/**
 * For each held entry, the names a held facade may re-export without keeping code the roots-only
 * build dropped: names the partition's rendered files take from it (a namespace import, a dynamic
 * import or a root takes every name, and `export *` passes on what its own importers take), whose
 * declaration still renders in that build. Type-only imports take none. A miss in this analysis
 * only drops a name; a name it wrongly keeps changes a laid-out module, which `generatePinned`
 * refuses.
 */
async function heldNames(
  facts: GraphFacts,
  layout: readonly OutputChunk[],
  rootFiles: ReadonlySet<string>,
  shapeOf: (file: string) => ModuleShape | undefined,
): Promise<(file: string, all: readonly string[]) => readonly string[]> {
  const { parseAst } = await import("rolldown/parseAst");
  const renderedCode = new Map(
    layout
      .flatMap((chunk) => Object.entries(chunk.modules))
      .flatMap(([id, module]) =>
        id.startsWith("\0inst:") ? [[id.slice("\0inst:".length), module.code ?? ""] as const] : [],
      ),
  );
  // A file takes from a target only over a resolved `import` edge, so only the rendered importers
  // of a file whose taken names are asked for are parsed.
  const importersOf = new Map<string, Set<string>>();
  for (const [importer, edge] of facts.packages.allEdges()) {
    if (
      edge.kind !== "import" ||
      edge.target === null ||
      importer === null ||
      !renderedCode.has(importer)
    )
      continue;
    (importersOf.get(edge.target) ?? importersOf.set(edge.target, new Set()).get(edge.target)!).add(
      importer,
    );
  }
  const takenBy = (file: string): Take[] =>
    [...(importersOf.get(file) ?? [])].flatMap((importer) =>
      (shapeOf(importer)?.takes ?? []).flatMap(([target, value]) =>
        target === file ? [value] : [],
      ),
    );
  const takenMemo = new Map<string, Names>();
  // The names a file must keep are the names its importers take plus those its `export *` importers
  // must keep. Those links can form a cycle, so every file the query reaches is solved together,
  // growing each set until none changes: the result does not depend on where the walk starts.
  const taken = (file: string): Names => {
    const known = takenMemo.get(file);
    if (known !== undefined) return known;
    const group = new Map<string, { names: Set<string> | "*"; via: string[] }>();
    const walk = (f: string): void => {
      if (group.has(f) || takenMemo.has(f) || rootFiles.has(f)) return;
      const entry = { names: new Set<string>() as Set<string> | "*", via: [] as string[] };
      group.set(f, entry);
      for (const value of takenBy(f)) {
        if ("via" in value) entry.via.push(value.via);
        else if (value.names === "*") entry.names = "*";
        else if (entry.names !== "*") for (const name of value.names) entry.names.add(name);
      }
      entry.via.forEach(walk);
    };
    const valueOf = (f: string): Names | undefined =>
      rootFiles.has(f) ? "*" : (takenMemo.get(f) ?? group.get(f)?.names);
    walk(file);
    for (let changed = true; changed;) {
      changed = false;
      for (const entry of group.values()) {
        for (const via of entry.via) {
          const more = valueOf(via)!;
          if (entry.names === "*") break;
          if (more === "*") {
            entry.names = "*";
            changed = true;
          } else
            for (const name of more)
              if (!entry.names.has(name)) {
                entry.names.add(name);
                changed = true;
              }
        }
      }
    }
    for (const [f, entry] of group) takenMemo.set(f, entry.names);
    return rootFiles.has(file) ? "*" : takenMemo.get(file)!;
  };
  const renderedMemo = new Map<string, ReadonlySet<string>>();
  /** Source names whose declaration still renders in `file`. */
  const rendered = (file: string, shape: ModuleShape): ReadonlySet<string> => {
    const known = renderedMemo.get(file);
    if (known !== undefined) return known;
    const names = new Set<string>();
    const code = renderedCode.get(file);
    if (code !== undefined) {
      for (const statement of (
        parseAst(code, { lang: "js", sourceType: "module" }) as unknown as Node
      ).body as Node[]) {
        // Rolldown deconflicts a source name `name` as `name$1`; the source may itself declare `name$1`.
        for (const name of declaredNames(statement)) {
          names.add(shape.declared.has(name) ? name : name.replace(/\$\d+$/u, ""));
        }
      }
    }
    renderedMemo.set(file, names);
    return names;
  };
  /** Whether the binding `file` exports as `name` still renders; `seen` stops `export *` cycles. */
  const live = (file: string, name: string, seen: Set<string> = new Set()): boolean => {
    if (seen.has(`${file}\0${name}`)) return false;
    seen.add(`${file}\0${name}`);
    const shape = shapeOf(file);
    if (shape === undefined) return false;
    if (name === "*") return renderedCode.has(file);
    const local = shape.locals.get(name);
    if (local !== undefined) {
      const imported = shape.imports.get(local);
      if (imported !== undefined) return live(imported[0], imported[1], seen);
      if (local === "*default*")
        return [...rendered(file, shape)].some((declaration) => declaration.endsWith("_default"));
      return rendered(file, shape).has(local);
    }
    const reexported = shape.reexports.get(name);
    if (reexported !== undefined) return live(reexported[0], reexported[1], seen);
    return name !== "default" && shape.stars.some((star) => live(star, name, seen));
  };
  return (file, all) => {
    const names = taken(file);
    return all.filter((name) => (names === "*" || names.has(name)) && live(file, name));
  };
}

/**
 * The barrel table: for each root, every export name whose definition is another root's entry
 * file, to that root and the name its entry exports it as. The definition follows the static
 * re-export graph (`export *`, `export { a as b } from`, `import x from` then `export { x as b }`)
 * to the file that declares the binding; a namespace is not followed. A name the target root
 * already exports under another meaning is left out, so an interpreted read of the target root's
 * link namespace (`libraryPartitionLink`) has exactly one meaning per name.
 */
function barrelTable(
  roots: readonly Readonly<{ specifier: string; file: string }>[],
  exportsOf: (file: string) => readonly string[],
  shapeOf: (file: string) => ModuleShape | undefined,
): LibraryPartitionBarrels {
  // Roots are sorted, so the first root of a shared entry file names it.
  const rootOf = new Map<string, string>();
  for (const root of roots) if (!rootOf.has(root.file)) rootOf.set(root.file, root.specifier);
  const memo = new Map<string, Link | undefined>();
  /** The file and export name that declare what `file` exports as `name`. */
  const definition = (file: string, name: string, seen: Set<string>): Link | undefined => {
    const key = `${file}\0${name}`;
    if (memo.has(key)) return memo.get(key);
    if (name === "*" || seen.has(key)) return undefined;
    seen.add(key);
    const shape = shapeOf(file);
    let found: Link | undefined;
    if (shape !== undefined) {
      const local = shape.locals.get(name);
      const reexported = shape.reexports.get(name);
      if (local !== undefined) {
        const imported = shape.imports.get(local);
        found = imported === undefined ? [file, name] : definition(...imported, seen);
      } else if (reexported !== undefined) {
        found = definition(...reexported, seen);
      } else if (name !== "default") {
        // `export *` passes on a name exactly one star provides; two meanings provide none.
        const provided = shape.stars.flatMap((star) => {
          const link = definition(star, name, seen);
          return link === undefined ? [] : [link];
        });
        if (provided.every(([at, as]) => at === provided[0]![0] && as === provided[0]![1]))
          found = provided[0];
      }
    }
    memo.set(key, found);
    return found;
  };
  const tables = new Map<string, Map<string, readonly [string, string]>>();
  /** Target root to alias name to its export name; `null` where two meanings collide. */
  const aliases = new Map<string, Map<string, string | null>>();
  for (const root of roots) {
    const table = new Map<string, readonly [string, string]>();
    for (const name of exportsOf(root.file)) {
      const found = definition(root.file, name, new Set());
      if (found === undefined || found[0] === root.file) continue;
      const target = rootOf.get(found[0]);
      if (target === undefined || !exportsOf(found[0]).includes(found[1])) continue;
      table.set(name, [target, found[1]]);
      if (name === found[1]) continue;
      const own = aliases.get(target) ?? aliases.set(target, new Map()).get(target)!;
      const prior = own.get(name);
      own.set(
        name,
        exportsOf(found[0]).includes(name) || (prior !== undefined && prior !== found[1])
          ? null
          : found[1],
      );
    }
    if (table.size > 0) tables.set(root.specifier, table);
  }
  return new Map(
    [...tables].flatMap(([entry, table]) => {
      const kept = [...table].filter(
        ([name, [target, as]]) => name === as || aliases.get(target)!.get(name) !== null,
      );
      return kept.length === 0 ? [] : [[entry, new Map(kept)] as const];
    }),
  );
}

/** Target root to the barrel names its link namespace also answers, each with its own export. */
function barrelAliases(
  barrels: LibraryPartitionBarrels,
): ReadonlyMap<string, readonly (readonly [alias: string, name: string])[]> {
  const aliases = new Map<string, Map<string, string>>();
  for (const table of barrels.values())
    for (const [name, [target, as]] of table)
      if (name !== as)
        (aliases.get(target) ?? aliases.set(target, new Map()).get(target)!).set(name, as);
  return new Map(
    [...aliases].map(([target, names]) => [
      target,
      [...names].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    ]),
  );
}

/** `importer\0specifier` to the file an `import` edge resolved to. */
function importTargets(packages: InstalledPackages): ReadonlyMap<string, string> {
  return new Map(
    packages
      .allEdges()
      .flatMap(([importer, edge]) =>
        edge.kind === "import" && edge.target !== null
          ? [[`${importer}\0${edge.specifier}`, edge.target] as const]
          : [],
      ),
  );
}

type InstalledModule = Readonly<{ code: string; moduleType: "js" | "ts" | "json" }>;

/** An installed file as the partition builds load it: JSX through the Karst backend, the rest by extension. */
async function installedModule(
  packages: InstalledPackages,
  file: InstalledFile,
): Promise<InstalledModule> {
  const text = await packages.text(file);
  if (/\.[jt]sx$/u.test(file.relative))
    return { code: await installedJsxTransform(text, file.bundlerPath), moduleType: "js" };
  return {
    code: text,
    moduleType: file.relative.endsWith(".json")
      ? "json"
      : /\.[cm]?ts$/u.test(file.relative)
        ? "ts"
        : "js",
  };
}

/**
 * Resolves installed edges through the Karst resolver. `badModule` names the reason
 * a resolved file cannot be part of the partition; discovery loads such a file as an empty module
 * and excludes every specifier that reaches it, and the partition build refuses it.
 */
function installedPlugin(
  facts: GraphFacts,
  library: LibraryPartitionInput["library"],
  routerUrl: string | undefined,
  rootSource: (id: string) => string | undefined,
  onBad: ((file: string, reason: LibraryPartitionExclusion["reason"]) => void) | undefined,
): Plugin {
  const { packages } = facts;
  const bad = (file: string, reason: LibraryPartitionExclusion["reason"]) => {
    if (onBad === undefined) {
      return fail(
        "closure",
        `installed file ${JSON.stringify(file)} cannot enter the partition (${reason})`,
      );
    }
    onBad(file, reason);
    return { id: `\0bad:${file}`, moduleSideEffects: false };
  };
  return {
    name: "installed-partition",
    async resolveId(specifier, importer, extra) {
      if (specifier.startsWith("\0")) return specifier;
      if (SOLID_CORE_PATTERN.test(specifier)) return { id: library.url, external: true };
      if (SERVER_ONLY_PATTERN.test(specifier)) return "\0server-only";
      let file: InstalledFile;
      if (importer !== undefined && rootSource(importer) !== undefined) {
        // A root facade names its specifier; a held facade names the held file.
        const held = packages.file(specifier);
        const resolved =
          held === undefined ? await packages.resolve(specifier, null, "import") : undefined;
        if (resolved !== undefined && resolved.kind !== "file")
          return fail("specifier", `unresolved root import ${JSON.stringify(specifier)}`);
        file = held ?? (resolved as Extract<typeof resolved, { kind: "file" }>).file;
      } else {
        const from =
          importer?.startsWith("\0inst:") === true
            ? packages.file(importer.slice("\0inst:".length))
            : undefined;
        if (from === undefined)
          return fail(
            "specifier",
            `import ${JSON.stringify(specifier)} outside the installed packages`,
          );
        // A refusal of the edge, not of its target: the target may also be imported as ESM, and a
        // guarded `require` of an absent package has no target.
        if (extra.kind === "require-call")
          return bad(`${from.id} requires ${specifier}`, "commonjs");
        const resolved = await packages.resolve(specifier, from, "import");
        if (resolved.kind === "empty") return { id: "\0empty", moduleSideEffects: false };
        if (resolved.kind === "refused")
          return bad(`${from.id} imports ${specifier}: ${resolved.detail}`, resolved.reason);
        file = resolved.file;
        if (entersLucide(facts, from, file)) {
          const root =
            lucideRootSpecifierOf(file.relative) ??
            fail("closure", `${from.id} imports ${file.id}, which no Lucide root exports`);
          return { id: `${LUCIDE_PLACEHOLDER}${root}`, external: true, moduleSideEffects: false };
        }
      }
      if (file.package.name === ROUTER) {
        if (!facts.routerFiles.has(file.id) || routerUrl === undefined)
          return bad(file.id, "router-instance");
        return { id: routerUrl, external: true };
      }
      if (SOLID_PACKAGES.has(file.package.name)) return bad(file.id, "solid-instance");
      if (file.relative.endsWith(".css")) return bad(file.id, "css");
      return { id: `\0inst:${file.key}`, moduleSideEffects: file.sideEffects };
    },
    async load(id) {
      if (id === "\0server-only" || id.startsWith("\0bad:"))
        return { code: "export {};\n", moduleType: "js" };
      if (id === "\0empty") return { code: "", moduleType: "js" };
      const root = rootSource(id);
      if (root !== undefined) return { code: root, moduleType: "js" };
      if (!id.startsWith("\0inst:")) return undefined;
      const key = id.slice("\0inst:".length);
      const loaded =
        facts.loads.get(key) ??
        facts.loads.set(key, installedModule(packages, packages.file(key)!)).get(key)!;
      return { ...(await loaded) };
    },
    moduleParsed(info) {
      if (info.inputFormat === "cjs" && info.id.startsWith("\0inst:"))
        bad(info.id.slice("\0inst:".length), "commonjs");
    },
  };
}

const inputOptions = {
  platform: "browser",
  logLevel: "silent",
  // Required by named groups that do not pull in dependencies.
  preserveEntrySignatures: "allow-extension",
  // Rolldown's chunk optimization moves modules into entry chunks; grouping is by root signature only.
  experimental: { chunkOptimization: false },
  transform: { define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" } },
} as const;
const outputOptions = {
  format: "es",
  minify: true,
  strictExecutionOrder: true,
  entryFileNames: "[name].js",
  chunkFileNames: "chunk-[hash].js",
} as const;

async function rolldownBuild(
  rolldown: Rolldown["rolldown"],
  options: Parameters<Rolldown["rolldown"]>[0],
): Promise<RolldownBuild> {
  try {
    return await rolldown(options);
  } catch (error) {
    if (error instanceof ClientCompileError) throw error;
    // Rolldown aggregates plugin errors; surface the first one the plugin raised.
    const cause = (error as { errors?: readonly unknown[] }).errors
      ?.map((row) => (row as { cause?: unknown }).cause ?? row)
      .find((row) => row instanceof ClientCompileError);
    if (cause !== undefined) throw cause;
    return fail("transpile", error instanceof Error ? error.message : String(error), error);
  }
}

async function generate(
  bundle: RolldownBuild,
  options: Parameters<RolldownBuild["generate"]>[0],
): Promise<OutputChunk[]> {
  let output: readonly (OutputChunk | OutputAsset)[];
  try {
    output = (await bundle.generate(options)).output;
  } catch (error) {
    return fail("transpile", error instanceof Error ? error.message : String(error), error);
  }
  if (output.some((item) => item.type !== "chunk"))
    fail("transpile", "library partition emitted an asset");
  return output as OutputChunk[];
}

type Refusal = Readonly<{ reason: LibraryPartitionExclusion["reason"]; file: string }>;

/**
 * Discovery: the export names of each candidate entry file, and for each file whose browser
 * closure holds a file the partition refuses, that refusal. Entries are the installed files
 * themselves; this output is discarded, so their chunking does not matter.
 */
async function discover(
  rolldown: Rolldown["rolldown"],
  input: LibraryPartitionInput,
  facts: GraphFacts,
  routerUrl: string | undefined,
  files: readonly string[],
): Promise<
  Readonly<{
    exports: ReadonlyMap<string, readonly string[]>;
    refused: ReadonlyMap<string, Refusal>;
  }>
> {
  if (files.length === 0) return { exports: new Map(), refused: new Map() };
  const badFiles = new Map<string, LibraryPartitionExclusion["reason"]>();
  const edges = new Map<string, readonly string[]>();
  const plugin = installedPlugin(
    facts,
    input.library,
    routerUrl,
    () => undefined,
    (file, reason) => {
      badFiles.set(file, reason);
    },
  );
  const bundle = await rolldownBuild(rolldown, {
    ...inputOptions,
    preserveEntrySignatures: "strict",
    // A refused file loads as an empty module; its importers' names resolve to shims here only.
    shimMissingExports: true,
    input: Object.fromEntries(files.map((file, index) => [`d${index}`, `\0inst:${file}`])),
    plugins: [
      plugin,
      {
        name: "partition-edges",
        moduleParsed(info) {
          edges.set(info.id, [...info.importedIds, ...info.dynamicallyImportedIds]);
        },
      },
    ],
  });
  try {
    const output = await generate(bundle, { format: "es", entryFileNames: "[name].js" });
    const exportsOf = new Map(
      output
        .filter((chunk) => chunk.isEntry)
        .map((chunk) => [files[Number(chunk.name.slice(1))]!, [...chunk.exports].sort()]),
    );
    const refusals = new Map<string, Refusal>();
    const exports = new Map<string, readonly string[]>();
    for (const file of files) {
      const reached = new Set<string>();
      const pending = [`\0inst:${file}`];
      let refused: string | undefined;
      while (pending.length > 0 && refused === undefined) {
        const id = pending.pop()!;
        if (reached.has(id)) continue;
        reached.add(id);
        const own = id.startsWith("\0inst:")
          ? id.slice("\0inst:".length)
          : id.startsWith("\0bad:")
            ? id.slice("\0bad:".length)
            : undefined;
        if (own !== undefined && badFiles.has(own)) refused = own;
        pending.push(...(edges.get(id) ?? []));
      }
      if (refused !== undefined)
        refusals.set(file, {
          reason: badFiles.get(refused)!,
          file: facts.packages.file(refused)?.id ?? refused,
        });
      else
        exports.set(
          file,
          exportsOf.get(file) ?? fail("transpile", `no discovery output for ${file}`),
        );
    }
    return { exports, refused: refusals };
  } finally {
    await bundle.close();
  }
}

/** One named group per shared chunk of the automatic pass, plus one core group per core root. */
function groupsOf(
  first: readonly OutputChunk[],
  coreEntries: readonly string[],
): ReadonlyMap<string, string> {
  const byName = new Map(first.map((chunk) => [chunk.fileName, chunk]));
  const isRuntime = (id: string) => id.includes("rolldown/runtime");
  const shared = first.filter(
    (chunk) =>
      !chunk.isEntry && !chunk.isDynamicEntry && chunk.moduleIds.some((id) => !isRuntime(id)),
  );
  const names = new Map<string, string>();
  for (const chunk of shared)
    for (const id of chunk.moduleIds) if (!isRuntime(id)) names.set(id, `g-${chunk.fileName}`);
  // A core group is the static closure of one root: downward closed, so contracting it cannot
  // form a static cycle, and it is not an entry chunk, so linking it runs none of its own code.
  for (const entry of coreEntries) {
    const pending = [...byName.get(entry)!.imports];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const name = pending.pop()!;
      // Every non-entry chunk of the static closure, a statically imported dynamic entry included,
      // so the core group is downward closed.
      if (seen.has(name) || byName.get(name)?.isEntry !== false) continue;
      seen.add(name);
      for (const id of byName.get(name)!.moduleIds) {
        if (isRuntime(id)) continue;
        if (names.get(id)?.startsWith("core-")) fail("closure", `core groups overlap at ${id}`);
        names.set(id, `core-${entry}`);
      }
      pending.push(...byName.get(name)!.imports);
    }
  }
  return names;
}

/** Second pass: verifies Rolldown emitted exactly the requested groups. */
async function generateGrouped(
  bundle: RolldownBuild,
  coreEntries: readonly string[],
): Promise<OutputChunk[]> {
  const first = await generate(bundle, outputOptions);
  const names = groupsOf(first, coreEntries);
  const second = await generate(bundle, {
    ...outputOptions,
    codeSplitting: {
      groups: [
        {
          name: (id: string) => names.get(id) ?? null,
          includeDependenciesRecursively: false,
        },
      ],
    },
  });
  const isRuntime = (id: string) => id.includes("rolldown/runtime");
  const expected = new Map<string, Set<string>>();
  for (const [id, group] of names)
    (expected.get(group) ?? expected.set(group, new Set()).get(group)!).add(id);
  const membership = (chunk: OutputChunk) =>
    JSON.stringify(chunk.moduleIds.filter((id) => !isRuntime(id)).sort());
  const firstEntries = new Map(
    first.filter((chunk) => chunk.isEntry).map((chunk) => [chunk.fileName, membership(chunk)]),
  );
  const firstDynamic = new Set(
    first.filter((chunk) => chunk.isDynamicEntry && !chunk.isEntry).map(membership),
  );
  for (const chunk of second) {
    if (chunk.isEntry) {
      if (firstEntries.get(chunk.fileName) !== membership(chunk))
        fail("closure", `${chunk.fileName} changed membership`);
      continue;
    }
    const modules = chunk.moduleIds.filter((id) => !isRuntime(id));
    if (chunk.isDynamicEntry && modules.every((id) => !names.has(id))) {
      if (!firstDynamic.has(membership(chunk)))
        fail("closure", `${chunk.fileName} changed dynamic-entry membership`);
      continue;
    }
    const groups = new Set(modules.map((id) => names.get(id)));
    if (groups.size === 0) continue;
    const [group] = groups;
    if (
      groups.size !== 1 ||
      group === undefined ||
      membership(chunk) !== JSON.stringify([...expected.get(group)!].sort())
    ) {
      fail("closure", `${chunk.fileName} differs from its requested group`);
    }
  }
  return second;
}

/**
 * Held facades join after the roots' layout is fixed: every module keeps the chunk the roots-only
 * build gave it, so a held facade is one more entry chunk and moves no boundary.
 */
async function generatePinned(
  bundle: RolldownBuild,
  layout: readonly OutputChunk[],
): Promise<OutputChunk[]> {
  const isRuntime = (id: string) => id.includes("rolldown/runtime");
  // A group capturing an entry module becomes a plain chunk behind a new facade entry chunk, so
  // only shared chunks are pinned; held facades reach no module of an entry chunk.
  const names = new Map<string, string>();
  for (const chunk of layout) {
    if (chunk.isEntry || chunk.isDynamicEntry) continue;
    for (const id of chunk.moduleIds) if (!isRuntime(id)) names.set(id, `p-${chunk.fileName}`);
  }
  const output = await generate(bundle, {
    ...outputOptions,
    codeSplitting: {
      groups: [
        {
          name: (id: string) => names.get(id) ?? null,
          includeDependenciesRecursively: false,
        },
      ],
    },
  });
  // The facade names a chunk that holds no module of its own: the Rolldown helpers' chunk and a
  // dynamic entry's facade, whose module a pinned group holds, have equal module lists.
  const membership = (chunk: OutputChunk) =>
    JSON.stringify([chunk.facadeModuleId, chunk.moduleIds.filter((id) => !isRuntime(id)).sort()]);
  const produced = new Map(output.map((chunk) => [membership(chunk), chunk]));
  for (const chunk of layout) {
    const pinned = produced.get(membership(chunk));
    if (
      pinned === undefined ||
      pinned.isEntry !== chunk.isEntry ||
      pinned.isDynamicEntry !== chunk.isDynamicEntry
    ) {
      fail("closure", `held roots moved the boundary of ${chunk.fileName}`);
    }
  }
  // More modules in one scope deconflict names differently (`isString$1`); minification renames
  // them again, so a suffix is not a change.
  const undeconflicted = (code: string | null) => (code ?? "").replace(/\$\d+\b/gu, "");
  // A held name can keep code the roots-only build dropped. Whole modules it keeps stay outside
  // the layout's chunks, which no existing page loads; a laid-out module must render unchanged.
  const laidModules = new Map(layout.flatMap((chunk) => Object.entries(chunk.modules)));
  const changed = output
    .flatMap((chunk) => Object.entries(chunk.modules))
    .filter(
      ([id, module]) =>
        !isRuntime(id) &&
        laidModules.has(id) &&
        undeconflicted(laidModules.get(id)!.code) !== undeconflicted(module.code),
    );
  if (changed.length > 0) {
    fail(
      "closure",
      `held roots change ${changed.length} laid-out modules, first ${changed[0]![0]}`,
    );
  }
  const laid = new Set(layout.map(membership));
  for (const chunk of output) {
    if (laid.has(membership(chunk))) continue;
    const moved = chunk.moduleIds.find((id) => !isRuntime(id) && laidModules.has(id));
    if (moved !== undefined) fail("closure", `held roots moved ${moved} into ${chunk.fileName}`);
  }
  return output;
}

type Literal = { value: string; start: number; end: number; dynamic: boolean };

export function parseChunk(code: string, name: string): t.File {
  const ast = parseSync(code, { babelrc: false, configFile: false, sourceType: "module" });
  return ast ?? fail("transpile", `library chunk ${name} did not parse`);
}

/** Import sources in emitted chunk code, static and dynamic. Only literal dynamic imports link. */
export function literalEdges(
  code: string,
  name: string,
  program: t.Program = parseChunk(code, name).program,
): Literal[] {
  const found: Literal[] = [];
  const add = (node: t.Node, value: string, dynamic: boolean) =>
    found.push({ value, start: node.start!, end: node.end!, dynamic });
  const visit = (node: t.Node): void => {
    if (
      (t.isImportDeclaration(node) ||
        t.isExportNamedDeclaration(node) ||
        t.isExportAllDeclaration(node)) &&
      node.source
    ) {
      add(node.source, node.source.value, false);
    }
    if (t.isCallExpression(node) && t.isImport(node.callee)) {
      const target = node.arguments[0];
      // Rolldown prints chunk imports as template literals without substitutions.
      if (t.isStringLiteral(target)) add(target, target.value, true);
      else if (
        t.isTemplateLiteral(target) &&
        target.expressions.length === 0 &&
        target.quasis[0]!.value.cooked != null
      ) {
        add(target, target.quasis[0]!.value.cooked, true);
      } else {
        fail(
          "specifier",
          `non-literal dynamic import in library chunk ${name}: ${code.slice(node.start!, node.end!).slice(0, 120)}`,
        );
      }
    }
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const value = (node as unknown as Record<string, unknown>)[key];
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child !== null && typeof child === "object" && "type" in child) visit(child as t.Node);
      }
    }
  };
  visit(program);
  return found;
}

const resolveChunk = (from: string, source: string) => {
  const parts = from.split("/").slice(0, -1);
  for (const part of source.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
};

/**
 * Strict-order invariant on the emitted code: a chunk that another chunk statically imports runs
 * no module code when it links (only imports, exports, declarations and calls of Rolldown's
 * helpers at top level); an entry or dynamic-entry chunk starts exactly one initializer. A module
 * with top-level await would appear as an async initializer and is refused. Generated Lucide
 * modules are not emitted chunks and do run when they link: an icon's top level calls its factory,
 * whose import of the core root starts that root's initializer.
 */
function assertLazyLinking(
  chunks: ReadonlyMap<string, OutputChunk>,
  programOf: (name: string) => t.Program,
): void {
  const runtime = [...chunks.values()].filter((chunk) =>
    chunk.moduleIds.some((id) => id.includes("rolldown/runtime")),
  );
  const imported = new Set([...chunks.values()].flatMap((chunk) => chunk.imports));
  // With one chunk using them, Rolldown inlines its helpers into that entry chunk. Nothing links
  // it from another chunk, so it runs exactly where its importer imports it.
  if (
    runtime.length === 1 &&
    runtime[0]!.isEntry &&
    !imported.has(runtime[0]!.fileName) &&
    chunks.size === 1
  )
    return;
  if (
    runtime.length > 1 ||
    runtime.some((chunk) => chunk.moduleIds.length !== 1 || chunk.isEntry || chunk.isDynamicEntry)
  ) {
    fail("closure", "the Rolldown runtime is not one helper-only chunk");
  }
  for (const chunk of chunks.values()) {
    if (chunk === runtime[0]) continue;
    const body = programOf(chunk.fileName).body;
    const helpers = new Set(
      body.flatMap((statement) =>
        t.isImportDeclaration(statement) &&
        resolveChunk(chunk.fileName, statement.source.value) === runtime[0]?.fileName
          ? statement.specifiers.map((specifier) => specifier.local.name)
          : [],
      ),
    );
    const helperCall = (node: t.Node | null | undefined): boolean =>
      t.isCallExpression(node) &&
      t.isIdentifier(node.callee) &&
      helpers.has(node.callee.name) &&
      node.arguments.every((argument) => !(t.isFunction(argument) && argument.async));
    let starts = 0;
    for (const outer of body) {
      const statement =
        t.isExportNamedDeclaration(outer) && outer.declaration ? outer.declaration : outer;
      if (
        t.isImportDeclaration(statement) ||
        t.isExportNamedDeclaration(statement) ||
        t.isExportAllDeclaration(statement)
      )
        continue;
      if (t.isFunctionDeclaration(statement)) continue;
      if (
        t.isVariableDeclaration(statement) &&
        statement.declarations.every(
          (declarator) =>
            declarator.init == null ||
            t.isLiteral(declarator.init) ||
            t.isFunction(declarator.init) ||
            helperCall(declarator.init),
        )
      )
        continue;
      if (t.isExpressionStatement(statement) && helperCall(statement.expression)) continue;
      const expression = t.isExpressionStatement(statement) ? statement.expression : undefined;
      if (
        t.isCallExpression(expression) &&
        expression.arguments.length === 0 &&
        (t.isIdentifier(expression.callee) || helperCall(expression.callee))
      ) {
        starts++;
        continue;
      }
      fail(
        "closure",
        `${chunk.fileName} runs top-level code: ${chunk.code.slice(statement.start!, statement.start! + 120)}`,
      );
    }
    const expected = imported.has(chunk.fileName)
      ? 0
      : chunk.isEntry || chunk.isDynamicEntry
        ? 1
        : 0;
    if (starts !== expected)
      fail("closure", `${chunk.fileName} starts ${starts} initializers; expected ${expected}`);
  }
}

/**
 * Every chunk's import sources become final URLs, bottom-up over the acyclic static graph. With
 * `generated`, the named chunk finishes first, since generated modules import its URL; `urls` then
 * gives each placeholder's generated URL for the chunks that import them. The first chunk's closure
 * has no such URL to take, so a placeholder there is refused. `moduleName` names a Rolldown module
 * id in a lazy key without its install location.
 */
function emit(
  output: readonly OutputChunk[],
  externals: ReadonlySet<string>,
  moduleName: (id: string) => string,
  generated?: Readonly<{
    first: string;
    urls: (first: LibraryPartitionModule) => ReadonlyMap<string, string>;
  }>,
): Map<string, LibraryPartitionModule & { readonly name: string }> {
  const chunks = new Map(output.map((chunk) => [chunk.fileName, chunk]));
  const files = new Map<string, t.File>();
  const fileOf = (name: string) =>
    files.get(name) ?? files.set(name, parseChunk(chunks.get(name)!.code, name)).get(name)!;
  const programOf = (name: string) => fileOf(name).program;
  assertLazyLinking(chunks, programOf);
  const edgesOf = new Map(
    [...chunks].map(([name, chunk]) => [name, literalEdges(chunk.code, name, programOf(name))]),
  );
  // Rolldown's `dynamicImports` can name the chunk holding a module rather than the facade chunk
  // the emitted `import()` loads, so lazy targets come from the emitted literals.
  const lazyTargets = new Set(
    [...chunks].flatMap(([name, chunk]) =>
      edgesOf
        .get(name)!
        .filter((edge) => edge.dynamic && edge.value.startsWith("."))
        .map((edge) => resolveChunk(name, edge.value))
        .filter((target) => !chunk.imports.includes(target)),
    ),
  );
  // Module identities only: a document registers only tables of one partition (its shell's Helm and
  // its links'), so the partition is implied.
  const lazyKey = (chunk: OutputChunk) =>
    hashCanonicalId(
      "b3:",
      encode(
        JSON.stringify([
          "partition",
          chunk.facadeModuleId == null
            ? chunk.moduleIds.map(moduleName).sort()
            : moduleName(chunk.facadeModuleId),
        ]),
      ),
    );
  const emitted = new Map<string, LibraryPartitionModule & { readonly name: string }>();
  const visiting = new Set<string>();
  let placeholders: ReadonlyMap<string, string> | undefined;
  const finish = (name: string): LibraryPartitionModule => {
    const prior = emitted.get(name);
    if (prior !== undefined) return prior;
    if (visiting.has(name))
      fail("closure", `static library chunk graph has a cycle through ${name}`);
    visiting.add(name);
    const chunk = chunks.get(name)!;
    if (chunk.code.includes(LAZY_BINDING))
      fail("closure", `${name} already uses the lazy resolver binding`);
    // The name keeps two chunks of equal text distinct within the partition. Across partitions,
    // equal bytes are the same module: static edges embed their targets' URLs.
    const header = `// library-module ${name}\n`;
    const imports: string[] = [];
    const lazyImports: `b3:${string}`[] = [];
    let lazy = false;
    const edits = edgesOf.get(name)!.flatMap((edge) => {
      if (externals.has(edge.value)) return [];
      if (edge.value.startsWith(LUCIDE_PLACEHOLDER)) {
        if (placeholders === undefined)
          fail("closure", `the Lucide core's chunk ${name} imports ${edge.value}`);
        if (edge.dynamic) fail("closure", `${name} imports ${edge.value} dynamically`);
        const url =
          placeholders!.get(edge.value) ??
          fail("closure", `${name} imports ${edge.value}, which has no generated module`);
        imports.push(url);
        return [{ start: edge.start, end: edge.end, text: JSON.stringify(url) }];
      }
      if (!edge.value.startsWith("."))
        return fail("specifier", `unmapped chunk import ${JSON.stringify(edge.value)} in ${name}`);
      const target = resolveChunk(name, edge.value);
      const targetChunk =
        chunks.get(target) ??
        fail("closure", `chunk import ${edge.value} in ${name} has no output`);
      // A dynamic edge to a chunk this chunk also imports statically embeds its URL like the static edge.
      if (edge.dynamic && !chunk.imports.includes(target)) {
        lazy = true;
        lazyImports.push(lazyKey(targetChunk));
        return [
          {
            start: edge.start,
            end: edge.end,
            text: `${LAZY_BINDING}(${JSON.stringify(lazyKey(targetChunk))})`,
          },
        ];
      }
      const url = finish(target).url;
      imports.push(url);
      return [{ start: edge.start, end: edge.end, text: JSON.stringify(url) }];
    });
    // Import specifiers are the edges' to replace; every other literal is written in ASCII.
    edits.push(...asciiLiteralEdits(chunk.code, fileOf(name), edgesOf.get(name)!));
    let text = applyEdits(chunk.code, edits, name);
    if (lazy)
      text = `import { lazyModuleUrl as ${LAZY_BINDING} } from ${JSON.stringify(LIBRARY_LAZY_RESOLVER.url)};\n${text}`;
    const bytes = encode(header + text);
    const hash = hashCanonicalId("b3:", bytes);
    const row = Object.freeze({
      name,
      url: releaseModuleUrl(hash),
      hash,
      bytes,
      imports: Object.freeze([...new Set(imports)].sort()),
      lazyImports: Object.freeze([...new Set(lazyImports)].sort()),
      ...(lazyTargets.has(name) ? { lazyKey: lazyKey(chunk) } : {}),
    });
    visiting.delete(name);
    emitted.set(name, row);
    return row;
  };
  if (generated !== undefined) placeholders = generated.urls(finish(generated.first));
  for (const name of [...chunks.keys()].sort()) finish(name);
  return emitted;
}

/** What `compiledContent` reads of an installation. */
export interface ContentFacts {
  readonly packages: Pick<
    InstalledPackages,
    "file" | "loaded" | "allEdges" | "bytesOf" | "edgesFrom"
  >;
  readonly digests: Map<string, `b3:${string}`>;
}

/**
 * What builds through `packages` compiled of the files `keys` (all it read when omitted): each
 * file's bytes and pruning fact, and the edges it resolved. Files are named by id and each list is
 * the sorted set of its serialized rows, so neither where the installation placed a file nor the
 * order its paths sort in reaches the digest. A closure's content costs its own files and edges,
 * and its rows are the whole installation's rows of those files.
 */
export function compiledContent(facts: ContentFacts, keys?: ReadonlySet<string>): `b3:${string}` {
  const { packages, digests } = facts;
  const idOf = (key: string | null) => (key === null ? null : packages.file(key)!.id);
  const digestOf = (key: string, bytes: Uint8Array) =>
    digests.get(key) ?? digests.set(key, hashCanonicalId("b3:", bytes)).get(key)!;
  const files =
    keys === undefined
      ? [...packages.loaded()]
      : [...keys].flatMap((key) => {
          const bytes = packages.bytesOf(key);
          return bytes === undefined ? [] : [[key, bytes] as const];
        });
  const edges =
    keys === undefined
      ? packages.allEdges()
      : [...keys].flatMap((key) => packages.edgesFrom(key).map((edge) => [key, edge] as const));
  return hashCanonicalId(
    "b3:",
    encode(
      JSON.stringify({
        domain: "library-partition-content-v2",
        files: files
          .map(([key, bytes]) =>
            JSON.stringify([idOf(key), digestOf(key, bytes), packages.file(key)!.sideEffects]),
          )
          .sort(),
        edges: edges
          .map(([importer, edge]) =>
            JSON.stringify([
              idOf(importer),
              edge.specifier,
              edge.kind,
              idOf(edge.target),
              edge.refusal?.reason ?? null,
            ]),
          )
          .sort(),
      }),
    ),
  ) as `b3:${string}`;
}

/** The content of the closure of the file `key`: a root's binding changes only with what it reaches. */
const closureContent = (facts: GraphFacts, key: string) =>
  compiledContent(facts, facts.packages.closureOf(key, () => true).files);

/**
 * The eager Router bundle: `@solidjs/router` and, when installed, `@solidjs/router/fs`, one module
 * graph with the base library external. Its identity header is added once the partition's binding
 * identities are known.
 */
async function buildRouterBundle(
  packages: InstalledPackages,
  specifiers: readonly string[],
  library: LibraryPartitionInput["library"],
  bundlerProvider: BundlerProvider | undefined,
): Promise<
  Readonly<{ code: string; /** Keys of the files it holds. */ files: ReadonlySet<string> }>
> {
  let result: esbuild.BuildResult & {
    metafile: esbuild.Metafile;
    outputFiles: esbuild.OutputFile[];
  };
  try {
    const bundler =
      bundlerProvider === undefined
        ? await import("esbuild")
        : captureBundlerProvider(bundlerProvider);
    result = (await bundler.build({
      stdin: {
        contents: specifiers
          .map(
            (specifier, index) => `export * from ${JSON.stringify(specifier)}; // eco-${index}\n`,
          )
          .join(""),
        sourcefile: "client-ecosystem-entry.js",
        loader: "js",
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      minify: true,
      treeShaking: true,
      define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
      // Router `/fs` reads the file-routes plugin's generated flags module; Karst generates it.
      plugins: [
        installedPackagesPlugin(packages, {
          libraryUrl: library.url,
          generated: { "filesystem-routing/flags": FILE_ROUTE_FLAGS_MODULE_SOURCE },
        }),
      ],
      metafile: true,
      logLevel: "silent",
    })) as typeof result;
  } catch (error) {
    if (error instanceof ClientCompileError) throw error;
    return fail("transpile", error instanceof Error ? error.message : String(error), error);
  }
  const text =
    result.outputFiles[0]?.text ?? fail("transpile", "the Router bundle produced no output");
  for (const output of Object.values(result.metafile.outputs)) {
    for (const row of output.imports) {
      if (
        row.kind === "dynamic-import" ||
        (row.kind === "import-statement" && row.path !== library.url)
      ) {
        fail("specifier", `the Router bundle imports ${JSON.stringify(row.path)}`);
      }
    }
  }
  const files = new Set(
    Object.keys(result.metafile.inputs).flatMap((path) => {
      const file = path.startsWith(`${INSTALLED_NAMESPACE}:`)
        ? packages.fileAt(path.slice(INSTALLED_NAMESPACE.length + 1))
        : undefined;
      return file === undefined ? [] : [file.key];
    }),
  );
  return { code: text.replace(/export default client =>/g, "export default (client) =>"), files };
}

/**
 * Compile the partition of the release packages under `source`: a root per export subpath of
 * `karst`, and the Router bundle. A specifier whose browser closure holds CommonJS, CSS or a
 * second Router instance is excluded and reported. Deterministic: the same files and base
 * produce the same bytes.
 */
export async function compileLibraryPartition(
  input: LibraryPartitionInput,
): Promise<LibraryPartition> {
  const { rolldown, VERSION } = (await import("rolldown")) as Rolldown;
  const { library } = input;
  if (releaseModuleUrl(library.hash) !== library.url)
    fail("transpile", "base library hash and release URL authority are required");
  const packages = await InstalledPackages.open(input.source);
  const candidates = await installedPackageCandidates(
    input.source,
    input.packages ?? PARTITION_PACKAGES,
  );
  const routerSpecifiers: string[] = [];
  const routerEntries: InstalledFile[] = [];
  for (const specifier of [ROUTER, ROUTER_FS]) {
    const resolved = await packages.resolve(specifier, null, "import");
    if (resolved.kind !== "file" || (specifier === ROUTER_FS && routerSpecifiers.length === 0))
      continue;
    routerSpecifiers.push(specifier);
    routerEntries.push(resolved.file);
  }
  const routerFiles = routerEntries.map((file) => file.id);
  // Lucide's modules are generated when its package is one this partition compiles.
  let lucideRoot: string | undefined;
  let extraction: LucideExtraction | undefined;
  if (candidates.specifiers.includes(LUCIDE_PACKAGE)) {
    lucideRoot = await input.source.files.realpath(
      `${packages.root}/node_modules/${LUCIDE_PACKAGE}`,
    );
    extraction = await extractLucide(input.source.files, lucideRoot);
  }
  const facts: GraphFacts = {
    packages,
    routerFiles: new Set(routerFiles),
    loads: new Map(),
    digests: new Map(),
    lucideRoot,
  };
  // Built first, so the Router's binding identities cover only what its bundle reads.
  const routerBuild =
    routerSpecifiers.length === 0
      ? undefined
      : await buildRouterBundle(packages, routerSpecifiers, library, input.bundlerProvider);
  const routerIds = Object.fromEntries(
    routerSpecifiers.map((specifier, index) => [
      specifier,
      releaseBindingId(specifier, closureContent(facts, routerEntries[index]!.key), library.url),
    ]),
  );
  const router =
    routerBuild === undefined
      ? undefined
      : (() => {
          const bytes = encode(ecosystemLibraryIdsHeader(routerIds) + routerBuild.code);
          const hash = hashCanonicalId("b3:", bytes);
          return Object.freeze({ bytes, hash, url: releaseModuleUrl(hash), map: new Uint8Array() });
        })();
  const entryExclusions: LibraryPartitionExclusion[] = [...candidates.exclusions];
  const entries = new Map<string, InstalledFile>();
  for (const specifier of candidates.specifiers) {
    const resolved = await packages.resolve(specifier, null, "import");
    if (resolved.kind !== "file") {
      entryExclusions.push({
        specifier,
        reason: resolved.kind === "refused" ? resolved.reason : "unresolved",
        file:
          resolved.kind === "refused" ? resolved.detail : `${specifier} maps to an empty module`,
      });
      continue;
    }
    const file = resolved.file;
    const reason = SOLID_PACKAGES.has(file.package.name)
      ? "solid-instance"
      : file.package.name === ROUTER
        ? "router-instance"
        : undefined;
    if (reason !== undefined) entryExclusions.push({ specifier, reason, file: file.id });
    else entries.set(specifier, file);
  }
  /** The Lucide specifiers whose roots are generated; none is a Rolldown input. */
  const lucideSpecifiers =
    extraction === undefined
      ? []
      : [...entries.keys()]
          .filter((specifier) => entries.get(specifier)!.package.root === lucideRoot)
          .sort();
  const lucideSet = new Set(lucideSpecifiers);
  let lucideCoreFacade: string | undefined;
  if (extraction !== undefined) {
    const { package: pkg } =
      entries.get(LUCIDE_PACKAGE) ?? fail("closure", `${LUCIDE_PACKAGE} does not resolve`);
    const [icon, context] = await Promise.all(
      extraction.coreFiles.map((relative) => packages.packageFile(pkg, relative)),
    );
    entries.set(LUCIDE_CORE_SPECIFIER, icon!);
    lucideCoreFacade =
      `export { default as Icon } from ${JSON.stringify(icon!.key)};\n` +
      `export { LucideContext, LucideProvider } from ${JSON.stringify(context!.key)};\n`;
  }
  const buildable = [...entries.keys()].filter((specifier) => !lucideSet.has(specifier)).sort();
  // Inside the build a file is its key; records name files by id, which partition rules match.
  const idOf = (key: string) => packages.file(key)!.id;
  const rootFiles = (specifiers: readonly string[]) =>
    specifiers.map((specifier) => entries.get(specifier)!.key);
  const firstDiscovery = await discover(
    rolldown,
    input,
    facts,
    router?.url,
    [...new Set(rootFiles(buildable))].sort(),
  );
  const discoveryExclusions: LibraryPartitionExclusion[] = [];
  const roots = buildable
    .filter((specifier) => {
      const refused = firstDiscovery.refused.get(entries.get(specifier)!.key);
      if (refused !== undefined) discoveryExclusions.push({ specifier, ...refused });
      return refused === undefined;
    })
    .sort()
    .map((specifier) => ({ specifier, file: entries.get(specifier)!.key }));
  // Held only through an admitted root, so a held root adds no file the partition would not hold.
  const heldCandidates = heldEntries(facts, rootFiles(roots.map((root) => root.specifier)));
  const heldDiscovery = await discover(
    rolldown,
    input,
    facts,
    router?.url,
    heldCandidates.filter((file) => !firstDiscovery.exports.has(file)),
  );
  const discoveredExports = new Map([...firstDiscovery.exports, ...heldDiscovery.exports]);
  // The core root's entry file is `Icon.jsx`; the root exports the names of its own facade.
  if (extraction !== undefined)
    discoveredExports.set(entries.get(LUCIDE_CORE_SPECIFIER)!.key, [
      "Icon",
      "LucideContext",
      "LucideProvider",
    ]);
  let held = heldCandidates.filter((file) => discoveredExports.has(file));
  // `export *` omits `default`; a root carries every export of its target.
  const facade = (target: string, file: string) =>
    `export * from ${JSON.stringify(target)};\n` +
    (discoveredExports.get(file)!.includes("default")
      ? `export { default } from ${JSON.stringify(target)};\n`
      : "");
  // A held root carries only the names the partition's files take, so it keeps no code the
  // roots-only build drops.
  const heldExports = new Map<string, readonly string[]>();
  // Entry names and virtual ids name a root by its specifier and a held facade by its file, never
  // by position (`entryName`); the virtual id is a lazy key's facade id.
  if (extraction !== undefined && !roots.some((root) => root.specifier === LUCIDE_CORE_SPECIFIER)) {
    const refused = discoveryExclusions.find((row) => row.specifier === LUCIDE_CORE_SPECIFIER);
    fail("closure", `@lucide/solid: the core root is refused: ${JSON.stringify(refused)}`);
  }
  const rootNames = roots.map((root) => entryName("r", root.specifier));
  const rootByName = new Map(roots.map((root, index) => [rootNames[index]!, root]));
  if (rootByName.size !== roots.length)
    fail("closure", "two partition roots have the same entry name");
  /** Held file (key) to its entry name, once the held set is final. */
  let heldEntryNames = new Map<string, string>();
  let heldByName = new Map<string, string>();
  const rootSource = (id: string): string | undefined => {
    if (id.startsWith("\0held:")) {
      const file =
        heldByName.get(id.slice("\0held:".length)) ??
        fail("closure", `no held facade ${id.slice(1)}`);
      const names = heldExports
        .get(file)!
        .map((name) => (/^[A-Za-z_$][\w$]*$/u.test(name) ? name : JSON.stringify(name)));
      return `export { ${names.join(", ")} } from ${JSON.stringify(file)};\n`;
    }
    if (!id.startsWith("\0root:")) return undefined;
    const { specifier, file } =
      rootByName.get(id.slice("\0root:".length)) ??
      fail("closure", `no partition root ${id.slice(1)}`);
    return specifier === LUCIDE_CORE_SPECIFIER ? lucideCoreFacade! : facade(specifier, file);
  };
  let output: OutputChunk[] = [];
  let barrels: LibraryPartitionBarrels = new Map();
  const staticEdges = new Map<string, readonly string[]>();
  let shapeOf: ((file: string) => ModuleShape | undefined) | undefined;
  const build = async <T>(
    withHeld: boolean,
    use: (bundle: RolldownBuild) => Promise<T>,
  ): Promise<T> => {
    const bundle = await rolldownBuild(rolldown, {
      ...inputOptions,
      input: Object.fromEntries([
        ...rootNames.map((name) => [name, `\0root:${name}`]),
        ...(withHeld ? [...heldByName.keys()].map((name) => [name, `\0held:${name}`]) : []),
      ]),
      plugins: [
        installedPlugin(facts, library, router?.url, rootSource, undefined),
        {
          name: "partition-static-edges",
          moduleParsed(info) {
            staticEdges.set(info.id, info.importedIds);
          },
        },
      ],
    });
    try {
      return await use(bundle);
    } finally {
      await bundle.close();
    }
  };
  if (roots.length > 0) {
    const coreEntries = roots.flatMap((root, index) =>
      CORE_SPECIFIERS.has(root.specifier) ? [`${rootNames[index]}.js`] : [],
    );
    output = await build(false, (bundle) => generateGrouped(bundle, coreEntries));
    // A held facade that statically reaches a module of an entry or lazy entry chunk would split
    // that chunk; such an entry stays without a root, and a direct import of it is refused.
    const own = new Set(
      output
        .filter((chunk) => chunk.isEntry || chunk.isDynamicEntry)
        .flatMap((chunk) => chunk.moduleIds),
    );
    held = held.filter((file) => {
      const reached = new Set<string>();
      const pending = [`\0inst:${file}`];
      while (pending.length > 0) {
        const id = pending.pop()!;
        if (own.has(id)) return false;
        if (reached.has(id)) continue;
        reached.add(id);
        pending.push(...(staticEdges.get(id) ?? []));
      }
      return true;
    });
    shapeOf = await moduleShapes(packages);
    barrels = barrelTable(roots, (file) => discoveredExports.get(file)!, shapeOf);
    if (extraction !== undefined) barrels = new Map([...barrels, ...lucideBarrelRows(extraction)]);
    const namesOf = await heldNames(
      facts,
      output,
      new Set(rootFiles(roots.map((root) => root.specifier))),
      shapeOf,
    );
    for (const file of held) heldExports.set(file, namesOf(file, discoveredExports.get(file)!));
    // Ordered by what the rows name, not by install location: held facades are Rolldown inputs in
    // this order, and the identity and record list them so.
    const heldRow = (file: string) => JSON.stringify([idOf(file), heldExports.get(file)]);
    held = held
      .filter((file) => heldExports.get(file)!.length > 0)
      .sort((left, right) => compare(heldRow(left), heldRow(right)) || compare(left, right));
    if (held.length > 0) {
      // Two installed copies of one package version share an id; only those also name their key.
      const ids = held.map(idOf);
      heldEntryNames = new Map(
        held.map((file, index) => [
          file,
          entryName(
            "h",
            ids.indexOf(ids[index]!) === ids.lastIndexOf(ids[index]!)
              ? ids[index]!
              : [ids[index]!, file],
          ),
        ]),
      );
      heldByName = new Map([...heldEntryNames].map(([file, name]) => [name, file]));
      if (heldByName.size !== held.length)
        fail("closure", "two held facades have the same entry name");
      const layout = output;
      output = await build(true, (bundle) => generatePinned(bundle, layout));
    }
  }
  const loaded = packages.loaded();
  const content = compiledContent(facts);
  const renderedFiles = new Set(output.flatMap((chunk) => chunk.moduleIds));
  // A rendered installed file is named by its id; only two rendered copies of one package version
  // also name their install location, as held entry names do.
  const copies = new Map<string, number>();
  for (const id of renderedFiles)
    if (id.startsWith("\0inst:")) {
      const fileId = idOf(id.slice("\0inst:".length));
      copies.set(fileId, (copies.get(fileId) ?? 0) + 1);
    }
  const moduleName = (id: string) => {
    if (!id.startsWith("\0inst:")) return id;
    const key = id.slice("\0inst:".length);
    const fileId = idOf(key);
    return copies.get(fileId) === 1 ? fileId : JSON.stringify([fileId, key]);
  };
  const externals = new Set([library.url, ...(router === undefined ? [] : [router.url])]);
  let lucide: LucideRows | undefined;
  const coreIndex = roots.findIndex((root) => root.specifier === LUCIDE_CORE_SPECIFIER);
  const emitted = emit(
    output,
    externals,
    moduleName,
    extraction === undefined
      ? undefined
      : {
          first: `${rootNames[coreIndex]}.js`,
          urls(core) {
            lucide = lucideRows(extraction, lucideSpecifiers, {
              core: core.url,
              web: library.url,
            });
            return new Map(
              [...lucide.bySpecifier].map(([specifier, row]) => [
                `${LUCIDE_PLACEHOLDER}${specifier}`,
                row.url,
              ]),
            );
          },
        },
  );
  const chunkModules = new Map(
    [...emitted.values()].map(({ name: _name, ...module }) => [module.url, Object.freeze(module)]),
  );
  if (chunkModules.size !== emitted.size) fail("closure", "two library chunks have the same bytes");
  const modules = new Map<string, LibraryPartitionModule>([
    ...chunkModules,
    ...(lucide?.rows ?? []).map((row) => [row.url, row] as const),
  ]);
  const allRoots = [
    ...roots.map((root, index) => ({
      specifier: root.specifier,
      file: idOf(root.file),
      url: emitted.get(`${rootNames[index]}.js`)!.url,
    })),
    ...lucideSpecifiers.map((specifier) => ({
      specifier,
      file: entries.get(specifier)!.id,
      url: lucide!.bySpecifier.get(specifier)!.url,
    })),
  ].sort((left, right) => compare(left.specifier, right.specifier));
  /**
   * A chunk root's content, with the hash of each generated module its installed closure reaches,
   * dynamic edges included: those modules' files are not read, so their content is their hash.
   */
  const rootContent = (key: string): `b3:${string}` => {
    const closure = packages.closureOf(key, () => true).files;
    const own = compiledContent(facts, closure);
    if (lucide === undefined) return own;
    const generated = new Set<string>();
    for (const reached of closure) {
      const file = packages.file(reached);
      if (file?.package.root !== lucideRoot) continue;
      const specifier = lucideRootSpecifierOf(file!.relative);
      if (specifier !== undefined) generated.add(lucide.bySpecifier.get(specifier)!.hash);
    }
    return generated.size === 0
      ? own
      : hashCanonicalId(
          "b3:",
          encode(JSON.stringify(["library-closure-generated-v1", own, [...generated].sort()])),
        );
  };
  const libraryIds = Object.fromEntries(
    [
      ...roots.map((root) => [
        root.specifier,
        releaseBindingId(root.specifier, rootContent(root.file), library.url),
      ]),
      ...lucideSpecifiers.map((specifier) => [
        specifier,
        releaseBindingId(specifier, lucide!.bySpecifier.get(specifier)!.hash, library.url),
      ]),
      ...Object.entries(routerIds),
    ].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
  const identity = hashCanonicalId(
    "b3:",
    encode(
      JSON.stringify({
        domain: "library-partition-v5",
        content,
        library: library.hash,
        router: router?.hash ?? null,
        rolldown: VERSION,
        compiler: input.compiler,
        grouping: GROUPING,
        asciiLiterals: 1,
        inputOptions,
        outputOptions,
        resolver: LIBRARY_LAZY_RESOLVER.url,
        roots: allRoots.map((root) => ({ specifier: root.specifier, file: root.file })),
        held: held.map((file) => [idOf(file), heldExports.get(file)]),
        barrels: encodeBarrels(barrels),
        lucide:
          lucide === undefined
            ? null
            : {
                generator: LUCIDE_GENERATOR_VERSION,
                data: hashCanonicalId("b3:", lucide.data),
              },
      }),
    ),
  );
  const targetOf = importTargets(packages);
  const assetTargets = new Map<string, string>();
  for (const [id, bytes] of loaded) {
    if (!renderedFiles.has(`\0inst:${id}`)) continue;
    const source = new TextDecoder().decode(bytes);
    if (!source.includes("moduleUrl")) continue;
    // A script's descriptors come from its shape's parse, which the barrel and held names read.
    const descriptors =
      shapeOf?.(id)?.lazy ?? lazyModuleDeclarations(source, packages.file(id)!.relative);
    for (const descriptor of descriptors) {
      const target = targetOf.get(`${id}\0${descriptor.specifier}`);
      if (target == null)
        fail("closure", `lazy module ${descriptor.moduleUrl} has no admitted import edge`);
      const previous = assetTargets.get(descriptor.moduleUrl);
      if (previous !== undefined && previous !== target) {
        fail("closure", `lazy module ${descriptor.moduleUrl} names two targets`);
      }
      assetTargets.set(descriptor.moduleUrl, target!);
    }
  }
  const assets: Record<string, readonly string[]> = {};
  for (const [id, target] of [...assetTargets].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // A dynamic facade exports the target namespace, including the names lazy() selects.
    // A chunk merely containing the target's initializer is not that namespace.
    const chunk = output.find((chunk) => chunk.facadeModuleId === `\0inst:${target}`);
    if (chunk === undefined) fail("closure", `lazy module ${id} has no client namespace facade`);
    const url = emitted.get(chunk!.fileName)!.url;
    assets[id] = Object.freeze([
      url,
      ...[...libraryPartitionClosure({ modules }, [url])]
        .filter((dependency) => dependency !== url)
        .sort(),
    ]);
  }
  const heldPackages = new Set(
    [...renderedFiles, ...(routerBuild?.files ?? []).values()].flatMap((id) => {
      const file = packages.file(id.startsWith("\0inst:") ? id.slice("\0inst:".length) : id);
      return file === undefined ? [] : [`${file.package.name}@${file.package.version}`];
    }),
  );
  const partition: LibraryPartition = Object.freeze({
    identity,
    specifiers: Object.freeze(
      [
        ...new Set([
          ...candidates.specifiers,
          ...candidates.exclusions.map((row) => row.specifier),
          ...routerSpecifiers,
          ...(extraction === undefined ? [] : [LUCIDE_CORE_SPECIFIER]),
        ]),
      ].sort(),
    ),
    library: Object.freeze({ url: library.url, hash: library.hash }),
    router,
    routerFiles: Object.freeze([...routerFiles].sort()),
    packages: Object.freeze([...heldPackages].sort()),
    // Every held package is a read one, a vendored one too, whose manifest no build reads.
    read: Object.freeze(
      [...new Set([...(await packages.manifestsRead()), ...heldPackages])].sort(),
    ),
    resolver: LIBRARY_LAZY_RESOLVER,
    modules,
    roots: Object.freeze(allRoots.map((root) => Object.freeze(root))),
    held: Object.freeze(
      held.map((file) =>
        Object.freeze({
          file: idOf(file),
          url: emitted.get(`${heldEntryNames.get(file)}.js`)!.url,
          exports: Object.freeze([...heldExports.get(file)!]),
        }),
      ),
    ),
    ...(lucide === undefined
      ? {}
      : { lucide: Object.freeze({ generator: LUCIDE_GENERATOR_VERSION, data: lucide.data }) }),
    lazy: Object.freeze(
      [...modules.values()]
        .flatMap((module) =>
          module.lazyKey === undefined
            ? []
            : [Object.freeze([module.lazyKey, module.url] as const)],
        )
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    ),
    assets: Object.freeze(assets),
    libraryIds: Object.freeze(libraryIds),
    barrels,
    exclusions: Object.freeze(
      [...entryExclusions, ...discoveryExclusions]
        .sort((left, right) =>
          left.specifier < right.specifier ? -1 : left.specifier > right.specifier ? 1 : 0,
        )
        .map((row) => Object.freeze(row)),
    ),
  });
  if (partition.lucide !== undefined) assertRecordReproduces(partition);
  return partition;
}
