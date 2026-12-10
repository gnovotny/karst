import type * as esbuild from "esbuild";

import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { clientModuleUrl } from "@karst/atlas";
import { bindingIdentity } from "@karst/dependencies/identity";
import type { Lockfile } from "@karst/dependencies/lockfile";
import type { InstalledPackage } from "@karst/dependencies/resolver";

import { ClientCompileError } from "./contracts";
import {
  INSTALLED_NAMESPACE,
  InstalledPackages,
  installedPackageCandidates,
  installedPackagesPlugin,
  isVendorPackage,
  lockInstancesOf,
  SOLID_CORE_PATTERN,
  type InstalledFile,
  type InstalledPackageCandidates,
  type InstalledPackagesSource,
} from "./installed-packages";
import { applyEdits, asciiLiteralEdits } from "./ascii-literals";
import { captureBundlerProvider, type BundlerProvider } from "./bundler-provider";
import {
  LAZY_BINDING,
  joinLibraryRecord,
  libraryRecordParts,
  libraryRecordRanges,
  LIBRARY_LAZY_RESOLVER,
  literalEdges,
  parseChunk,
  splitLibraryRecord,
  type LibraryPartition,
  type LibraryPartitionExclusion,
  type LibraryPartitionHeldRoot,
  type LibraryPartitionRoot,
} from "./library-partition";

const ROUTER = "@solidjs/router";
const SOLID_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/signals",
]);
/**
 * Release packages besides Solid and Router: the partition holds `karst`,
 * and `drizzle-orm` runs on the server only. A browser copy of either is a second instance.
 */
const RELEASE_PACKAGES: ReadonlySet<string> = new Set(["karst", "drizzle-orm"]);
const OUT = "/karst-extension";
/** Resolved held entries load through a module that re-exports only the held root's names. */
const HELD = "held";
/** A Solid core edge loads through a module that re-exports only the base library's names. */
const BASE = "base";
/** A CommonJS root's ES module facade. */
const FACADE = "facade";
/** An edge the extension refuses: an empty CommonJS module, so the discovery build completes. */
const REFUSED = "refused";

/** One module of an extension: content-addressed, with its edges for closure walks. */
export interface LibraryExtensionModule {
  readonly url: string;
  readonly hash: `b3:${string}`;
  readonly bytes: Uint8Array;
  /** Extension modules this one imports statically. */
  readonly imports: readonly string[];
  /** Lazy keys of the extension modules this one imports dynamically, through the resolver. */
  readonly lazyImports: readonly `b3:${string}`[];
  /** Present on a module some extension module imports dynamically. */
  readonly lazyKey?: `b3:${string}`;
  /** Partition roots, the Router bundle and the base library this one imports by URL. */
  readonly externals: readonly string[];
}

/**
 * The project's packages, compiled with esbuild against the release's
 * partition: partition roots, held roots, the base runtime and Router are imports of
 * their URLs, so the page keeps one instance of each. Like the partition, static edges embed URLs
 * and dynamic edges name lazy keys.
 */
export interface LibraryExtension {
  /** The partition identity it links against. */
  readonly partition: `b3:${string}`;
  /** Digest of its roots and modules; a link that imports it names it. */
  readonly identity: `b3:${string}`;
  /** Sorted by specifier. */
  readonly roots: readonly LibraryPartitionRoot[];
  readonly modules: ReadonlyMap<string, LibraryExtensionModule>;
  /** Sorted lazy key to URL table, registered with the partition's resolver. */
  readonly lazy: readonly (readonly [`b3:${string}`, string])[];
  /** Binding identity of each root from the lockfile instances its build reached. */
  readonly libraryIds: Readonly<Record<string, `b3:${string}`>>;
  readonly exclusions: readonly LibraryPartitionExclusion[];
  /**
   * The wildcard-reached specifiers it was built for (its candidates' `wildcard`), admitted or
   * excluded, sorted. A link that binds this extension names them, so the link alone re-derives it.
   */
  readonly wildcard: readonly string[];
}

/** The extension specifiers of a project's packages, and the exports it cannot propose. */
export type LibraryExtensionCandidates = InstalledPackageCandidates;

/**
 * Extension candidates of the project's packages `names`: its direct dependencies other than
 * release packages.
 */
export const libraryExtensionCandidates = installedPackageCandidates;

/**
 * The candidates an extension builds for a revision importing `imported`: every explicit export
 * subpath, and a wildcard-reached specifier only when imported. `three` reaches about 1,500 files
 * through its wildcard exports; building them all took minutes.
 */
export function libraryExtensionCandidatesFor(
  candidates: LibraryExtensionCandidates,
  imported: Iterable<string>,
): LibraryExtensionCandidates {
  const selected = new Set(imported);
  const wildcard = candidates.wildcard.filter((specifier) => selected.has(specifier));
  if (wildcard.length === candidates.wildcard.length) return candidates;
  const dropped = new Set(candidates.wildcard.filter((specifier) => !selected.has(specifier)));
  return Object.freeze({
    specifiers: Object.freeze(candidates.specifiers.filter((specifier) => !dropped.has(specifier))),
    wildcard: Object.freeze(wildcard),
    exclusions: candidates.exclusions,
  });
}

export interface LibraryExtensionInput {
  readonly partition: LibraryPartition;
  /** The project's dependency root. */
  readonly source: InstalledPackagesSource;
  /** The project's lockfile; null refuses every root (KST_DEPENDENCY_NOT_LOCKED). */
  readonly lockfile: Lockfile | null;
  readonly candidates: LibraryExtensionCandidates;
  /** The base library's export names: a Solid core import of another name refuses (KST_DEPENDENCY_IMPORT_UNRESOLVED). */
  readonly libraryExports: readonly string[];
  readonly bundlerProvider?: BundlerProvider;
}

const fail = (phase: ClientCompileError["phase"], message: string, cause?: unknown): never => {
  throw new ClientCompileError("<ecosystem>", phase, message, cause);
};
const order = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const encode = (text: string) => new TextEncoder().encode(text);

type Reason = LibraryPartitionExclusion["reason"];
type Target = Readonly<
  { external: string } | { exclusion: Reason; file: string } | { held: LibraryPartitionHeldRoot }
>;

interface PartitionFacts {
  /** Entry file of each partition root to the root's URL. */
  readonly rootOf: ReadonlyMap<string, string>;
  /** Installed file of each held root to the root. */
  readonly heldOf: ReadonlyMap<string, LibraryPartitionHeldRoot>;
  /** URL of each held root to the root. */
  readonly heldAt: ReadonlyMap<string, LibraryPartitionHeldRoot>;
  /** Entry files the Router bundle exports. */
  readonly routerFiles: ReadonlySet<string>;
  /** `name@version` of every package whose files the partition holds. */
  readonly packages: ReadonlySet<string>;
}

function partitionFacts(partition: LibraryPartition): PartitionFacts {
  return {
    rootOf: new Map(partition.roots.map((root) => [root.file!, root.url])),
    heldOf: new Map(partition.held.map((root) => [root.file, root])),
    heldAt: new Map(partition.held.map((root) => [root.url, root])),
    routerFiles: new Set(partition.routerFiles),
    packages: new Set(partition.packages),
  };
}

/**
 * Where an edge to `file` goes, keeping one instance of each release package. The partition's roots, held roots and
 * Router are their URLs; any other file of a release package, or of a package instance the
 * partition holds, would be a second instance. Solid core never reaches here: the plugin maps it
 * by specifier to the base library, since the JSX transform imports `@solidjs/web` unresolved.
 */
function targetOf(
  partition: LibraryPartition,
  facts: PartitionFacts,
  file: InstalledFile,
): Target | undefined {
  const name = file.package.name;
  if (name === ROUTER) {
    return facts.routerFiles.has(file.id) && partition.router !== undefined
      ? { external: partition.router.url }
      : { exclusion: "router-instance", file: file.id };
  }
  if (SOLID_PACKAGES.has(name)) return { exclusion: "solid-instance", file: file.id };
  const root = facts.rootOf.get(file.id);
  if (root !== undefined) return { external: root };
  const held = facts.heldOf.get(file.id);
  if (held !== undefined) return { held };
  if (RELEASE_PACKAGES.has(name) || facts.packages.has(`${name}@${file.package.version}`)) {
    return { exclusion: "partition-instance", file: file.id };
  }
  if (file.relative.endsWith(".css")) return { exclusion: "css", file: file.id };
  return undefined;
}

interface Root {
  readonly specifier: string;
  readonly file: InstalledFile;
  /** A CommonJS entry's named exports; its root is an ES module facade. */
  readonly commonJs?: readonly string[];
}

/** A refusal found while building, at the file (key) whose edge it refuses. */
type Refusal = Readonly<{ at: string; reason: Reason; file: string }>;

/**
 * Compile the extension specifiers of the project's packages. A specifier whose closure cannot
 * load beside the partition is excluded with its reason and refused when imported; the others
 * share one esbuild build. A build that fails is retried per specifier, so one package that does
 * not compile excludes only itself.
 */
export async function compileLibraryExtension(
  input: LibraryExtensionInput,
): Promise<LibraryExtension> {
  const { partition, lockfile } = input;
  const packages = await InstalledPackages.open(input.source);
  const facts = partitionFacts(partition);
  const exclusions: LibraryPartitionExclusion[] = [...input.candidates.exclusions];
  const exclude = (specifier: string, reason: Reason, file: string, pkg?: InstalledPackage) =>
    exclusions.push({
      specifier,
      reason,
      file,
      ...(pkg === undefined ? {} : { package: { name: pkg.name, version: pkg.version } }),
    });
  let admitted: Root[] = [];
  // A specifier that resolves to a held entry is that held root: nothing to compile.
  const aliases: Readonly<{
    specifier: string;
    file: InstalledFile;
    root: LibraryPartitionHeldRoot;
  }>[] = [];
  for (const specifier of input.candidates.specifiers) {
    const resolved = await packages.resolve(specifier, null, "import");
    if (resolved.kind !== "file") {
      exclude(
        specifier,
        resolved.kind === "refused" ? resolved.reason : "unresolved",
        resolved.kind === "refused" ? resolved.detail : `${specifier} maps to an empty module`,
      );
      continue;
    }
    const start = targetOf(partition, facts, resolved.file);
    if (start !== undefined && "held" in start)
      aliases.push({ specifier, file: resolved.file, root: start.held });
    else if (start !== undefined) {
      exclude(
        specifier,
        "exclusion" in start ? start.exclusion : "partition-instance",
        resolved.file.id,
        resolved.file.package,
      );
    } else {
      admitted.push(
        Object.freeze({
          specifier,
          file: resolved.file,
          ...((await packages.isCommonJs(resolved.file))
            ? {
                commonJs: Object.freeze(
                  [...(await packages.commonJsNames(resolved.file))].sort(order),
                ),
              }
            : {}),
        }),
      );
    }
  }
  const context: BuildContext = { input, packages, facts };
  let built: Built | undefined;
  while (admitted.length > 0) {
    const attempt = await settle(build(context, admitted));
    if ("error" in attempt) {
      // Find the specifiers that fail alone; a failure no single specifier reproduces is the build's.
      const failing: { specifier: string; message: string }[] = [];
      for (const row of admitted) {
        const alone = await settle(build(context, [row]));
        if ("error" in alone) failing.push({ specifier: row.specifier, message: alone.error });
      }
      if (failing.length === 0)
        return fail("transpile", `installed library extension did not build: ${attempt.error}`);
      for (const row of failing)
        exclude(
          row.specifier,
          row.message.includes(`"${HELD}:`)
            ? "partition-export"
            : row.message.includes(`"${BASE}:`)
              ? "unresolved-import"
              : "build",
          row.message,
        );
      admitted = admitted.filter(
        (row) => !failing.some((failed) => failed.specifier === row.specifier),
      );
      continue;
    }
    // A root whose closure holds a refused edge, or a package the lockfile does not record, is
    // excluded; the others build again without it.
    const refused = admitted.flatMap((row) => {
      const refusal = refusalOf(context, attempt.value, row);
      return refusal === undefined
        ? []
        : [{ specifier: row.specifier, root: row.file.package, ...refusal }];
    });
    if (refused.length === 0) {
      built = attempt.value;
      break;
    }
    for (const row of refused)
      exclude(row.specifier, row.reason, row.file, row.package ?? row.root);
    admitted = admitted.filter(
      (row) => !refused.some((refusal) => refusal.specifier === row.specifier),
    );
  }
  const modules = built?.modules ?? new Map<string, LibraryExtensionModule>();
  const roots: LibraryPartitionRoot[] = [
    ...admitted.map((row) =>
      Object.freeze({ specifier: row.specifier, url: built!.entries.get(entryPointOf(row))! }),
    ),
    ...aliases.map(({ specifier, root }) =>
      Object.freeze({ specifier, url: root.url, exports: root.exports }),
    ),
  ].sort((left, right) => order(left.specifier, right.specifier));
  const library = partition.library.url;
  const libraryIds: Record<string, `b3:${string}`> = {};
  for (const row of admitted)
    libraryIds[row.specifier] = bindingOf(context, row.file, row.specifier)!;
  for (const { specifier, file, root } of aliases) {
    const binding =
      lockfile === null
        ? undefined
        : lockInstancesOf(lockfile, packages.root, file.package, {
            files: new Set([file.key]),
            packages: new Map([[file.package.root, file.package]]),
            edges: [],
          });
    if (binding === undefined || "missing" in binding) {
      exclude(
        specifier,
        "not-locked",
        `${file.package.name}@${file.package.version}`,
        file.package,
      );
      roots.splice(
        roots.findIndex((row) => row.specifier === specifier),
        1,
      );
      continue;
    }
    libraryIds[specifier] = bindingIdentity(lockfile!, {
      specifier,
      root: binding.root,
      instances: binding.instances,
      edges: binding.edges,
      exports: root.exports,
      library,
      dev: false,
    });
  }
  return Object.freeze({
    partition: partition.identity,
    identity: hashCanonicalId(
      "b3:",
      encode(
        JSON.stringify([
          partition.identity,
          roots.map((root) => [root.specifier, root.url]),
          [...modules.keys()].sort(),
        ]),
      ),
    ) as `b3:${string}`,
    roots: Object.freeze(roots),
    modules,
    lazy: Object.freeze(
      [...modules.values()]
        .flatMap((module) =>
          module.lazyKey === undefined
            ? []
            : [Object.freeze([module.lazyKey, module.url] as const)],
        )
        .sort(([left], [right]) => order(left, right)),
    ),
    libraryIds: Object.freeze(
      Object.fromEntries(Object.entries(libraryIds).sort(([left], [right]) => order(left, right))),
    ),
    exclusions: Object.freeze(
      exclusions
        .sort((left, right) => order(left.specifier, right.specifier))
        .map((row) => Object.freeze(row)),
    ),
    wildcard: Object.freeze([...input.candidates.wildcard]),
  });
}

async function settle<T>(promise: Promise<T>): Promise<{ value: T } | { error: string }> {
  try {
    return { value: await promise };
  } catch (error) {
    if (!(error instanceof ClientCompileError)) throw error;
    return { error: error.message };
  }
}

interface BuildContext {
  readonly input: LibraryExtensionInput;
  readonly packages: InstalledPackages;
  readonly facts: PartitionFacts;
}

interface Built {
  readonly modules: ReadonlyMap<string, LibraryExtensionModule>;
  /** esbuild entry point (`namespace:path`) to its entry module URL. */
  readonly entries: ReadonlyMap<string, string>;
  /** Refused edges by importing file key. */
  readonly refusals: ReadonlyMap<string, readonly Refusal[]>;
  /** Keys of files whose edges end at a partition URL: a closure walk stops there. */
  readonly externalFiles: ReadonlySet<string>;
}

const entryPointOf = (row: Root) =>
  row.commonJs === undefined
    ? `${INSTALLED_NAMESPACE}:${row.file.bundlerPath}`
    : `${FACADE}:${row.specifier}`;

/** The first refusal the root's build closure reaches, or the first package the lockfile lacks. */
function refusalOf(
  context: BuildContext,
  built: Built,
  row: Root,
): (Omit<Refusal, "at"> & { readonly package?: InstalledPackage }) | undefined {
  const closure = context.packages.closureOf(row.file.key, (key) => !built.externalFiles.has(key));
  for (const key of [...closure.files].sort(order)) {
    const refusal = built.refusals.get(key)?.[0];
    if (refusal !== undefined) return { reason: refusal.reason, file: refusal.file };
  }
  return bindingOf(context, row.file, row.specifier) === undefined
    ? { reason: "not-locked", ...notLocked(context, row.file) }
    : undefined;
}

/** The package of `file`'s closure the lockfile does not record. */
function notLocked(
  context: BuildContext,
  file: InstalledFile,
): { file: string; package?: InstalledPackage } {
  const { lockfile } = context.input;
  if (lockfile === null) return { file: "the project has no lockfile" };
  const located = lockInstancesOf(
    lockfile,
    context.packages.root,
    file.package,
    context.packages.closureOf(file.key, () => true),
  );
  return "missing" in located
    ? {
        file: `${located.missing.name}@${located.missing.version} at ${located.missing.root}`,
        package: located.missing,
      }
    : { file: file.id };
}

/** Binding identity of a root from the lock instances its build reached, or undefined. */
function bindingOf(
  context: BuildContext,
  file: InstalledFile,
  specifier: string,
): `b3:${string}` | undefined {
  const { lockfile, partition } = context.input;
  if (lockfile === null) return undefined;
  const closure = context.packages.closureOf(file.key, (key) => {
    const target = context.packages.file(key);
    return target === undefined || targetOf(partition, context.facts, target) === undefined;
  });
  if (isVendorPackage(file.package)) return vendorBindingOf(context, lockfile, closure, specifier);
  const located = lockInstancesOf(lockfile, context.packages.root, file.package, closure);
  if ("missing" in located) return undefined;
  return bindingIdentity(lockfile, {
    specifier,
    root: located.root,
    instances: located.instances,
    edges: located.edges,
    library: partition.library.url,
    dev: false,
  });
}

/**
 * The binding identity of a vendored URL root: the vendored files its build reached, by
 * the sha384 the vendor lock records for each, and the `name@version` of every package they reach,
 * which the lockfile must record. Undefined when one is not recorded.
 */
function vendorBindingOf(
  context: BuildContext,
  lockfile: Lockfile,
  closure: ReturnType<InstalledPackages["closureOf"]>,
  specifier: string,
): `b3:${string}` | undefined {
  const recorded = new Map(
    [...(context.packages.vendor?.modules.values() ?? [])].map((row) => [row.path, row.file]),
  );
  const files: string[] = [];
  for (const key of [...closure.files].sort(order)) {
    const file = context.packages.file(key);
    if (file === undefined || !isVendorPackage(file.package)) continue;
    const hash = recorded.get(file.relative);
    if (hash === undefined) return undefined;
    files.push(`${file.relative}\0${hash}`);
  }
  const packages: string[] = [];
  for (const pkg of closure.packages.values()) {
    if (isVendorPackage(pkg)) continue;
    if (
      ![...lockfile.instances.values()].some(
        (row) => row.name === pkg.name && row.version === pkg.version,
      )
    )
      return undefined;
    packages.push(`${pkg.name}@${pkg.version}`);
  }
  return hashCanonicalId(
    "b3:",
    encode(
      JSON.stringify([
        "vendored-binding-v1",
        specifier,
        files,
        [...new Set(packages)].sort(order),
        context.input.partition.library.url,
      ]),
    ),
  ) as `b3:${string}`;
}

/**
 * An ES module facade for a CommonJS root, as Node's `import` of CommonJS reads it (the server
 * loads it natively): default is `module.exports` itself, whatever `__esModule` says,
 * and the named exports are the lexer's names read off it.
 */
function facadeSource(row: Root): string {
  const lines = [`const m = require(${JSON.stringify(row.specifier)});`, "export default m;"];
  row.commonJs!.forEach((name, index) => {
    lines.push(
      `const e${index} = m[${JSON.stringify(name)}];`,
      `export { e${index} as ${JSON.stringify(name)} };`,
    );
  });
  return `${lines.join("\n")}\n`;
}

async function build(context: BuildContext, roots: readonly Root[]): Promise<Built> {
  const { input, packages, facts } = context;
  const { partition } = input;
  // The `solid-js` base module lists the library's names once; the other core specifiers
  // re-export it, so an extension carries one list.
  const base = `export { ${input.libraryExports
    .map((name) => JSON.stringify(name))
    .join(", ")} } from ${JSON.stringify(partition.library.url)};\n`;
  const refusals = new Map<string, Refusal[]>();
  const externalFiles = new Set<string>();
  const refuse = (
    at: InstalledFile | null,
    reason: Reason,
    file: string,
  ): esbuild.OnResolveResult => {
    const key = at?.key ?? "";
    (refusals.get(key) ?? refusals.set(key, []).get(key)!).push({ at: key, reason, file });
    return { path: `${key}:${file}`, namespace: REFUSED };
  };
  const facades = new Map(
    roots.filter((row) => row.commonJs !== undefined).map((row) => [row.specifier, row]),
  );
  const extensionPlugin: esbuild.Plugin = {
    name: "library-extension",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point" && args.path.startsWith(`${FACADE}:`)) {
          return { path: args.path.slice(FACADE.length + 1), namespace: FACADE };
        }
        if (args.namespace === HELD) return { path: args.path, external: true };
        if (args.namespace === BASE)
          return args.path === "solid-js"
            ? { path: args.path, namespace: BASE }
            : { path: partition.library.url, external: true };
        // Solid core is the base library, by specifier: the JSX transform imports `@solidjs/web`
        // unresolved. esbuild checks each import against the base module's names, as for held.
        if (SOLID_CORE_PATTERN.test(args.path)) return { path: args.path, namespace: BASE };
        // The facade's one `require` is its root's file, resolved with `import` conditions as Node's `import` is.
        if (args.namespace === FACADE) {
          const { file } = facades.get(args.importer)!;
          return {
            path: file.bundlerPath,
            namespace: INSTALLED_NAMESPACE,
            sideEffects: file.sideEffects,
          };
        }
        return undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: FACADE }, (args) => ({
        contents: facadeSource(facades.get(args.path)!),
        loader: "js",
      }));
      builder.onLoad({ filter: /.*/, namespace: REFUSED }, () => ({
        contents: "module.exports = {};\n",
        loader: "js",
      }));
      builder.onLoad({ filter: /.*/, namespace: BASE }, (args) => ({
        loader: "js",
        contents: args.path === "solid-js" ? base : 'export * from "solid-js";\n',
      }));
      // esbuild checks imports of this module against its export list, so a name the held root
      // does not keep fails the build instead of the browser's link.
      builder.onLoad({ filter: /.*/, namespace: HELD }, (args) => ({
        loader: "js",
        contents: `export { ${facts.heldAt
          .get(args.path)!
          .exports.map((name) => JSON.stringify(name))
          .join(", ")} } from ${JSON.stringify(args.path)};\n`,
      }));
    },
  };
  const installed = installedPackagesPlugin(packages, {
    libraryUrl: partition.library.url,
    route(file, edge) {
      const target = targetOf(partition, facts, file);
      if (target === undefined) return undefined;
      if (edge.importer !== null) externalFiles.add(file.key);
      if ("exclusion" in target) return refuse(edge.importer, target.exclusion, target.file);
      if ("held" in target) {
        // A namespace from `import()` can be read by any name, so it cannot be checked.
        if (edge.kind === "dynamic-import") {
          return {
            errors: [
              {
                text: `"${HELD}:${target.held.file}" is imported dynamically (from ${edge.importer?.key})`,
              },
            ],
          };
        }
        return { path: target.held.url, namespace: HELD };
      }
      return { path: target.external, external: true };
    },
    refuse(refusal, edge) {
      // A `require` of a package that is not installed stays a runtime `require`, which throws
      // where a guarded optional dependency expects it to (follow-redirects' `debug`). Any other
      // edge that does not resolve is a missing file or export of an installed package.
      if (refusal.absentPackage && edge.kind === "require-call")
        return { path: edge.specifier, external: true };
      return refuse(
        edge.importer,
        refusal.reason === "builtin" ? "builtin" : "unresolved-import",
        `${edge.importer?.key ?? "<root>"} imports ${edge.specifier} (${refusal.detail})`,
      );
    },
  });
  let result: esbuild.BuildResult & {
    metafile: esbuild.Metafile;
    outputFiles: esbuild.OutputFile[];
  };
  try {
    const bundler =
      input.bundlerProvider === undefined
        ? await import("esbuild")
        : captureBundlerProvider(input.bundlerProvider);
    result = (await bundler.build({
      entryPoints: [
        ...new Set(
          roots.map((row) =>
            row.commonJs === undefined ? row.specifier : `${FACADE}:${row.specifier}`,
          ),
        ),
      ],
      bundle: true,
      splitting: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "browser",
      minify: true,
      treeShaking: true,
      outdir: OUT,
      entryNames: "e-[hash]",
      chunkNames: "c-[hash]",
      define: {
        __DEV__: "false",
        __OBSERVE__: "false",
        __TEST__: "false",
        "process.env.NODE_ENV": JSON.stringify("production"),
        global: "globalThis",
      },
      plugins: [extensionPlugin, installed],
      logLevel: "silent",
      // esbuild leaves `require(expr)` a runtime call that no bundled module answers, and reports
      // it only at debug level. It expands a glob-shaped `require("./b" + n)` or `import(`./${n}`)`
      // over the real file system only, so through the resolver the glob matches nothing.
      logOverride: { "unsupported-require-call": "warning", "empty-glob": "warning" },
    })) as typeof result;
  } catch (error) {
    if (error instanceof ClientCompileError) throw error;
    const cause = (error as { errors?: readonly { detail?: unknown }[] }).errors
      ?.map((row) => row.detail)
      .find((detail) => detail instanceof ClientCompileError);
    if (cause !== undefined) throw cause;
    return fail("transpile", error instanceof Error ? error.message : String(error), error);
  }
  // A namespace member the held root lacks is only a warning: the read would be `undefined`, and
  // the held root decides what it keeps, so the build fails. A namespace member the base library
  // lacks reads `undefined`, as on stock Solid; only a named import of it fails.
  const fileOf = (warning: esbuild.Message) => {
    const at = warning.location?.file ?? "";
    const file = packages.fileAt(
      at.startsWith(`${INSTALLED_NAMESPACE}:`) ? at.slice(INSTALLED_NAMESPACE.length + 1) : at,
    );
    return { key: file?.key ?? at, at: `${file?.id ?? at}:${warning.location?.line ?? 0}` };
  };
  const undefinedHeld = result.warnings.find((warning) => warning.text.includes(`"${HELD}:`));
  if (undefinedHeld !== undefined)
    fail("transpile", `${fileOf(undefinedHeld).at}: ${undefinedHeld.text}`);
  for (const warning of result.warnings) {
    if (warning.id !== "unsupported-require-call" && warning.id !== "empty-glob") continue;
    const { key, at } = fileOf(warning);
    (refusals.get(key) ?? refusals.set(key, []).get(key)!).push({
      at: key,
      reason: "computed-require",
      file: `${at}: ${warning.location?.lineText.trim() ?? warning.text}`,
    });
  }
  const keyOfInput = (input: string) =>
    input.startsWith(`${INSTALLED_NAMESPACE}:`)
      ? (packages.fileAt(input.slice(INSTALLED_NAMESPACE.length + 1))?.key ?? input)
      : input;
  const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const metaOf = new Map(
    Object.entries(result.metafile.outputs).map(([path, meta]) => [baseName(path), meta]),
  );
  const chunks = new Map<string, { text: string; meta: esbuild.Metafile["outputs"][string] }>();
  for (const file of result.outputFiles) {
    const name = baseName(file.path);
    const meta = metaOf.get(name);
    if (meta === undefined || !name.endsWith(".js"))
      fail("transpile", `installed library extension emitted ${name}`);
    if (file.text.includes(LAZY_BINDING))
      fail("closure", `${name} already uses the lazy resolver binding`);
    chunks.set(name, { text: file.text, meta: meta! });
  }
  const resolveChunk = (from: string, value: string) =>
    value.startsWith("./") && chunks.has(value.slice(2))
      ? value.slice(2)
      : fail("closure", `${from} imports unknown ${value}`);
  const files = new Map([...chunks].map(([name, chunk]) => [name, parseChunk(chunk.text, name)]));
  const edgesOf = new Map(
    [...chunks].map(([name, chunk]) => [
      name,
      literalEdges(chunk.text, name, files.get(name)!.program),
    ]),
  );
  const staticTargets = (name: string) =>
    new Set(
      edgesOf
        .get(name)!
        .filter((edge) => !edge.dynamic && edge.value.startsWith("."))
        .map((edge) => resolveChunk(name, edge.value)),
    );
  const lazyTargets = new Set(
    [...chunks.keys()].flatMap((name) =>
      edgesOf
        .get(name)!
        .filter((edge) => edge.dynamic && edge.value.startsWith("."))
        .map((edge) => resolveChunk(name, edge.value))
        .filter((target) => !staticTargets(name).has(target)),
    ),
  );
  // A dynamic edge names its target by the modules it holds, never its bytes, so a lazy chunk
  // that statically imports its importer does not make byte addressing cyclic. The key omits the
  // partition identity, which extension bytes would otherwise change with; the tag keeps it apart
  // from every partition key.
  const lazyKey = (name: string) =>
    hashCanonicalId(
      "b3:",
      encode(
        JSON.stringify([
          "extension",
          [...new Set(Object.keys(chunks.get(name)!.meta.inputs).map(keyOfInput))].sort(),
        ]),
      ),
    ) as `b3:${string}`;
  const modules = new Map<string, LibraryExtensionModule>();
  const urls = new Map<string, string>();
  const visiting = new Set<string>();
  const finish = (name: string): string => {
    const known = urls.get(name);
    if (known !== undefined) return known;
    if (visiting.has(name))
      fail(
        "closure",
        `installed library extension chunks import each other statically in a cycle through ${name}`,
      );
    visiting.add(name);
    const chunk = chunks.get(name)!;
    const statics = staticTargets(name);
    const imports: string[] = [];
    const externals: string[] = [];
    const lazyImports: `b3:${string}`[] = [];
    const edits = edgesOf.get(name)!.flatMap((edge) => {
      if (!edge.value.startsWith(".")) {
        externals.push(edge.value);
        return [];
      }
      const target = resolveChunk(name, edge.value);
      if (edge.dynamic && !statics.has(target)) {
        lazyImports.push(lazyKey(target));
        return [
          {
            start: edge.start,
            end: edge.end,
            text: `${LAZY_BINDING}(${JSON.stringify(lazyKey(target))})`,
          },
        ];
      }
      const url = finish(target);
      imports.push(url);
      return [{ start: edge.start, end: edge.end, text: JSON.stringify(url) }];
    });
    // Import specifiers are the edges' to replace; every other literal is written in ASCII.
    edits.push(...asciiLiteralEdits(chunk.text, files.get(name)!, edgesOf.get(name)!));
    let text = applyEdits(chunk.text, edits, name);
    if (lazyImports.length > 0) {
      text = `import { lazyModuleUrl as ${LAZY_BINDING} } from ${JSON.stringify(LIBRARY_LAZY_RESOLVER.url)};\n${text}`;
    }
    // The header names the chunk, so two chunks never share bytes and a URL.
    const bytes = encode(`// library-extension ${name}\n${text}`);
    const hash = hashCanonicalId("b3:", bytes) as `b3:${string}`;
    const url = clientModuleUrl(hash);
    visiting.delete(name);
    urls.set(name, url);
    modules.set(
      url,
      Object.freeze({
        url,
        hash,
        bytes,
        imports: Object.freeze([...new Set(imports)].sort()),
        lazyImports: Object.freeze([...new Set(lazyImports)].sort()),
        ...(lazyTargets.has(name) ? { lazyKey: lazyKey(name) } : {}),
        externals: Object.freeze([...new Set(externals)].sort()),
      }),
    );
    return url;
  };
  for (const name of [...chunks.keys()].sort()) finish(name);
  const entries = new Map<string, string>();
  for (const [name, chunk] of chunks) {
    if (chunk.meta.entryPoint !== undefined) entries.set(chunk.meta.entryPoint, urls.get(name)!);
  }
  for (const row of roots)
    if (!entries.has(entryPointOf(row)))
      fail("closure", `installed library extension has no entry for ${row.specifier}`);
  return { modules, entries, refusals, externalFiles };
}

const EXTENSION_CODEC = "library-extension-record-v3";

/** The extension for a build cache: the index line, then each module's bytes in record order. */
export function encodeLibraryExtension(extension: LibraryExtension): Uint8Array {
  const { parts, append } = libraryRecordParts();
  const modules = [...extension.modules.values()].map((module) => ({
    hash: module.hash,
    offset: append(module.bytes),
    length: module.bytes.length,
    imports: module.imports,
    lazyImports: module.lazyImports,
    ...(module.lazyKey === undefined ? {} : { lazyKey: module.lazyKey }),
    externals: module.externals,
  }));
  return joinLibraryRecord(
    {
      codec: EXTENSION_CODEC,
      partition: extension.partition,
      identity: extension.identity,
      roots: extension.roots,
      modules,
      libraryIds: extension.libraryIds,
      exclusions: extension.exclusions,
      wildcard: extension.wildcard,
    },
    parts,
  );
}

/**
 * Decode cached extension bytes for `partition`. Each hash comes from its row; the identity is
 * recomputed from the roots and module URLs. Bounds that are not exact (a truncated write) or
 * anything else malformed returns undefined: the caller builds again.
 */
export function decodeLibraryExtension(
  bytes: Uint8Array,
  partition: LibraryPartition,
): LibraryExtension | undefined {
  const split = splitLibraryRecord(bytes);
  if (split === undefined) return undefined;
  const { index: record, body } = split;
  if (
    record.codec !== EXTENSION_CODEC ||
    record.partition !== partition.identity ||
    !Array.isArray(record.modules) ||
    !Array.isArray(record.roots) ||
    !Array.isArray(record.exclusions) ||
    !Array.isArray(record.wildcard) ||
    record.wildcard.some((specifier: unknown) => typeof specifier !== "string") ||
    typeof record.libraryIds !== "object" ||
    record.libraryIds === null
  )
    return undefined;
  const ranges = libraryRecordRanges(body);
  const modules = new Map<string, LibraryExtensionModule>();
  for (const row of record.modules as Record<string, unknown>[]) {
    const hash = row.hash;
    if (
      !isCanonicalId("b3:", hash) ||
      !Array.isArray(row.imports) ||
      !Array.isArray(row.lazyImports) ||
      !Array.isArray(row.externals)
    )
      return undefined;
    const moduleBytes = ranges.view(row.offset, row.length);
    if (moduleBytes === undefined) return undefined;
    const url = clientModuleUrl(hash);
    modules.set(
      url,
      Object.freeze({
        url,
        hash,
        bytes: moduleBytes,
        imports: Object.freeze([...(row.imports as string[])]),
        lazyImports: Object.freeze([...(row.lazyImports as `b3:${string}`[])]),
        ...(typeof row.lazyKey === "string" ? { lazyKey: row.lazyKey as `b3:${string}` } : {}),
        externals: Object.freeze([...(row.externals as string[])]),
      }),
    );
  }
  if (!ranges.exact) return undefined;
  const roots = (record.roots as LibraryPartitionRoot[]).map((root) => Object.freeze({ ...root }));
  if (
    [...modules.values()].some((module) => module.imports.some((url) => !modules.has(url))) ||
    roots.some(
      (root) =>
        typeof root.specifier !== "string" ||
        typeof root.url !== "string" ||
        (!modules.has(root.url) && !partition.modules.has(root.url)),
    )
  )
    return undefined;
  const identity = hashCanonicalId(
    "b3:",
    encode(
      JSON.stringify([
        partition.identity,
        roots.map((root) => [root.specifier, root.url]),
        [...modules.keys()].sort(),
      ]),
    ),
  );
  if (identity !== record.identity) return undefined;
  return Object.freeze({
    partition: partition.identity,
    identity: identity as `b3:${string}`,
    roots: Object.freeze(roots),
    modules,
    lazy: Object.freeze(
      [...modules.values()]
        .flatMap((module) =>
          module.lazyKey === undefined
            ? []
            : [Object.freeze([module.lazyKey, module.url] as const)],
        )
        .sort(([left], [right]) => order(left, right)),
    ),
    libraryIds: Object.freeze({ ...(record.libraryIds as Record<string, `b3:${string}`>) }),
    exclusions: Object.freeze(
      (record.exclusions as LibraryPartitionExclusion[]).map((row) => Object.freeze({ ...row })),
    ),
    wildcard: Object.freeze([...(record.wildcard as string[])]),
  });
}
