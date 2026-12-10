/**
 * Test seam for the dependency state: write a project's dependency files and
 * installed packages under a root, then read them as a start does. Pass the result as
 * `projectDependencies` to `startNodeProjectService` or `createProjectSessionAuthorities`.
 */
import { createHash } from "node:crypto";
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  link,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { diskFileStore } from "@karst/dependencies/files-node";
import { pinnedTailwindInstalledInputs } from "@karst/style-engine/project-authority";
import { INSTALLED_TSRS_VERSION, stradaLspServerSourcePath } from "@karst/ts-checker";
import ts from "@typescript/typescript6";

import { TAG_HUES } from "../../catalog/src/tag-palette";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture";
import type { InstalledKarstRuntimeAuthority } from "../src/installed-runtime-authority.js";
import {
  ecosystemGraphIdentity,
  readProjectDependencies,
  type ProjectDependencies,
  type RunningReleaseDependencies,
} from "../src/project-dependencies.js";

export interface ProjectDependencyFiles {
  /** `package.json`; an object is written as JSON. Omitted writes none. */
  readonly manifest?: object | string;
  /** `package-lock.json`; an object is written as JSON. */
  readonly npmLock?: object | string;
  /** `pnpm-lock.yaml` text. */
  readonly pnpmLock?: string;
  /** Further files by path relative to the root, such as `node_modules/<name>/package.json`. */
  readonly files?: Readonly<Record<string, string | Uint8Array>>;
  /** The release to check against; null (the default) reads as a source checkout does. */
  readonly release?: RunningReleaseDependencies | null;
}

const text = (value: object | string) =>
  typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`;

export async function writeProjectDependencies(
  root: string,
  input: ProjectDependencyFiles,
): Promise<ProjectDependencies> {
  const files: Record<string, string | Uint8Array> = { ...input.files };
  if (input.manifest !== undefined) files["package.json"] = text(input.manifest);
  if (input.npmLock !== undefined) files["package-lock.json"] = text(input.npmLock);
  if (input.pnpmLock !== undefined) files["pnpm-lock.yaml"] = input.pnpmLock;
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return readProjectDependencies({ files: diskFileStore(), root, release: input.release ?? null });
}

/** A fixture root's dependency state, read from its dependency files as a source-checkout start reads it. */
export function testProjectDependencies(root: string): Promise<ProjectDependencies> {
  return readProjectDependencies({ files: diskFileStore(), root, release: null });
}

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const PROJECT_SERVICE_RUNTIME_FIXTURE = join(
  REPO_ROOT,
  ".karst/test-fixtures/project-service-runtime",
);
const TEST_TAILWIND = pinnedTailwindInstalledInputs();
const TEST_STYLE_NATIVE = styleCompileNativeAuthority();
// Every starter's entry calls `provideApp(app)`; the stand-in records nothing. The empty starter's
// root `Errored` falls back to `ErrorState`, which renders nothing here.
const TEST_CATALOG_RUNTIME =
  'export const catalogVersion = "installed-test";\nexport function provideApp() {}\n' +
  "export function ErrorState() {\n  return null;\n}\n";
/**
 * `karst/catalog`'s type exports (its census row's `typeExports`), declared as the release declares
 * them: a starter imports `AppConfig`, and a template checker verdict imports every type its
 * template's type context names (`RecordColors`), so a missing name leaves those verdicts
 * unanswered. A census name without a declaration here refuses.
 */
const TEST_CATALOG_TYPE_DECLARATIONS = (() => {
  const declarations: Readonly<Record<string, string>> = {
    AppConfig: [
      "export type AppConfig = {",
      "  readonly name?: string;",
      "  readonly title?: string;",
      "  readonly description?: string;",
      "};",
    ].join("\n"),
    RecordColors: [
      "export type RecordColors<T extends object = Readonly<Record<string, unknown>>> = readonly {",
      "  readonly key: keyof T & string;",
      "  readonly value: string;",
      `  readonly color: ${TAG_HUES.map((hue) => JSON.stringify(hue)).join(" | ")};`,
      "}[];",
    ].join("\n"),
  };
  const census = JSON.parse(
    readFileSync(join(REPO_ROOT, "packages/karst/release-input-census.json"), "utf8"),
  ) as {
    readonly projectExports: readonly {
      readonly specifier: string;
      readonly typeExports: readonly string[];
    }[];
  };
  const names = census.projectExports.find((row) => row.specifier === "karst/catalog")!.typeExports;
  if (JSON.stringify([...names].sort()) !== JSON.stringify(Object.keys(declarations).sort()))
    throw new TypeError(
      `the karst/catalog stand-in declares ${Object.keys(declarations).join(", ")}, ` +
        `but the release census lists ${names.join(", ")}`,
    );
  return Object.values(declarations).join("\n");
})();
const TEST_CATALOG_DECLARATION = [
  'export { catalogVersion } from "./version.js";',
  TEST_CATALOG_TYPE_DECLARATIONS,
  "export declare function provideApp(app: AppConfig): void;",
  "export declare function ErrorState(props: {",
  "  readonly error: unknown;",
  "  readonly onRetry?: () => void;",
  "  readonly class?: string;",
  "}): null;",
  "",
].join("\n");
const TEST_CATALOG_VERSION_DECLARATION = 'export declare const catalogVersion: "installed-test";\n';
const TEST_DB_RUNTIME = "export const DB = Object.freeze({});\n";
// Stand-in for the release `karst/helm` export, the generated root's entry point. It keeps
// the release's `karst/catalog` self-reference. It imports no Solid package because the fixture's
// `karst` lock row declares no Solid edges; the entry is a ClientRef and runs in its caller's frame.
// An SSR render loads the same module (no `node` condition), so server markup and the browser root
// agree; like the release server root, it names the entry it wraps for the renderer's routing.
const TEST_HELM_RUNTIME = [
  'import { catalogVersion } from "karst/catalog";',
  "export function createHelmRoot(entry) {",
  "  const root = (props) => {",
  '    globalThis.document?.documentElement.setAttribute("data-helm-root", catalogVersion);',
  "    return entry(props);",
  "  };",
  '  return Object.defineProperty(root, Symbol.for("karst.helm-root.routed-entry"), { value: entry });',
  "}",
  // An island document's runtime mounts the panel through this export.
  "export function mountEmbeddedHelmPanel() {",
  "  return () => undefined;",
  "}",
  "",
].join("\n");
// The release's `karst/helm/panel`, which the shell loads: here the same stand-in, or the release's
// panel `installTestHelmExport` installs.
const TEST_HELM_PANEL_RUNTIME = 'export * from "karst/helm";\n';
const TEST_HELM_DECLARATION =
  "export declare function createHelmRoot<P>(entry: (props: P) => unknown): (props: P) => unknown;\n" +
  "export declare function mountEmbeddedHelmPanel(document: Document): () => void;\n";
// Emit public types without following the implementation's installed runtime dependencies.
const TEST_DB_DECLARATION = (() => {
  const result = ts.transpileDeclaration(
    readFileSync(new URL("../../db/src/collection-authoring.ts", import.meta.url), "utf8"),
    {
      fileName: "collection-authoring.ts",
      reportDiagnostics: true,
      compilerOptions: { stripInternal: true },
    },
  );
  if ((result.diagnostics?.length ?? 0) > 0)
    throw new TypeError("collection fixture declaration emit failed");
  return result.outputText;
})();
/** Retained size of the emitted `karst/db` declaration; it changes with the db's public types. */
const TEST_TEMPLATES_DECLARATION = (() => {
  const result = ts.transpileDeclaration(
    readFileSync(new URL("../../catalog/src/templates/hole.ts", import.meta.url), "utf8"),
    { fileName: "index.ts", reportDiagnostics: true, compilerOptions: { stripInternal: true } },
  );
  if ((result.diagnostics?.length ?? 0) > 0)
    throw new TypeError("template fixture declaration emit failed");
  return result.outputText;
})();
const TEST_KARST_EXPORTS = {
  "./catalog": {
    import: "./dist/catalog/index.js",
    types: "./dist/catalog/index.d.ts",
  },
  "./catalog/logic": { import: "./dist/catalog/logic.js", types: "./dist/catalog/logic.d.ts" },
  "./catalog/theme.css": { style: "./dist/catalog/theme.css", default: "./dist/catalog/theme.css" },
  "./catalog/themes/*.css": {
    style: "./dist/catalog/themes/*.css",
    default: "./dist/catalog/themes/*.css",
  },
  "./db": { import: "./dist/db/index.js", types: "./dist/db/index.d.ts" },
  "./helm": { import: "./dist/helm/index.js", types: "./dist/helm/index.d.ts" },
  "./helm/panel": { import: "./dist/helm/panel.js", types: "./dist/helm/index.d.ts" },
  "./templates": { import: "./dist/templates/index.js", types: "./dist/templates/index.d.ts" },
  "./reactive-data": {
    import: "./dist/reactive-data/index.js",
    types: "./dist/reactive-data/index.d.ts",
  },
} as const;
/** The catalog theme the release ships as `karst/catalog/theme.css`. */
const TEST_CATALOG_THEME_CSS = readFileSync(
  new URL("../../catalog/src/theme.css", import.meta.url),
);
const TEST_CATALOG_THEMES = fileURLToPath(new URL("../../catalog/src/themes", import.meta.url));
const stableJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, member]) => `${JSON.stringify(key)}:${stableJson(member)}`)
    .join(",")}}`;
};
const TEST_SOLID_EXPORTS = {
  ".": {
    browser: {
      import: { types: "./types/index.d.ts", default: "./dist/solid.js" },
    },
    import: { types: "./types/index.d.ts", default: "./dist/solid.js" },
  },
  "./package.json": "./package.json",
};
const TEST_SIGNALS_EXPORTS = {
  ".": {
    import: { types: "./dist/types/index.d.ts", default: "./dist/signals.js" },
  },
  "./package.json": "./package.json",
};
const TEST_SOLID_PACKAGE_JSON =
  JSON.stringify({
    name: "solid-js",
    version: "2.0.0-rc.5",
    types: "types/index.d.ts",
    exports: TEST_SOLID_EXPORTS,
  }) + "\n";
const TEST_SIGNALS_PACKAGE_JSON =
  JSON.stringify({
    name: "@solidjs/signals",
    version: "2.0.0-rc.5",
    types: "dist/types/index.d.ts",
    exports: TEST_SIGNALS_EXPORTS,
  }) + "\n";
const TEST_SOLID_RUNTIME = "export const solid = true;\n";
const TEST_SOLID_DECLARATION = [
  'export type { Accessor } from "@solidjs/signals";',
  'import type { Accessor } from "@solidjs/signals";',
  "export declare function createSignal<T>(value: T): [Accessor<T>, (value: T) => T];",
  "export type RenderedElement = object & {",
  "  readonly call?: never;",
  "  readonly apply?: never;",
  "  readonly bind?: never;",
  "};",
  "export type Element =",
  "  | RenderedElement",
  "  | ArrayElement",
  "  | (string & {})",
  "  | number",
  "  | boolean",
  "  | null",
  "  | undefined;",
  "export interface ArrayElement extends Array<Element> {}",
  "",
].join("\n");
const TEST_SIGNALS_DECLARATION = "export type Accessor<T = unknown> = () => T;\n";
const TEST_WEB_EXPORTS = {
  ".": { types: "./types/index.d.ts", import: "./dist/web.js" },
  "./jsx-runtime": { types: "./jsx-runtime.d.ts" },
} as const;
const TEST_WEB_DECLARATION = [
  'import type { Element as SolidElement } from "solid-js";',
  'import type { Properties } from "csstype";',
  "export namespace JSX {",
  "  type Element = SolidElement;",
  "  interface IntrinsicElements { div: { class?: unknown; style?: Properties } }",
  "}",
  "",
].join("\n");
const TEST_KOBALTE_EXPORTS = {
  "./*": {
    types: "./dist/*/index.d.ts",
    solid: "./dist/*/index.jsx",
    default: "./dist/*/index.js",
  },
} as const;
const TEST_KOBALTE_PACKAGE_JSON =
  JSON.stringify({
    name: "@kobalte/core",
    version: "2.0.0-alpha.2",
    type: "module",
    types: "dist/index.d.ts",
    exports: TEST_KOBALTE_EXPORTS,
  }) + "\n";
const TEST_KOBALTE_RUNTIME = "export const Button = Symbol('Button');\n";
const TEST_KOBALTE_DECLARATION = [
  'export type { SharedButton } from "./shared.js";',
  'import type { Element } from "solid-js";',
  "export declare const Button: () => Element;",
  "",
].join("\n");
const TEST_KOBALTE_SHARED_DECLARATION = [
  'import type { JSX } from "@solidjs/web";',
  "export type SharedButton = JSX.Element;",
  "",
].join("\n");
const fixtureRequire = createRequire(new URL("../../karst/package.json", import.meta.url));
export interface ExactFixturePackage {
  readonly name: string;
  readonly version: string;
  readonly root: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}
const exactFixturePackage = (
  name: string,
  owner: NodeRequire = fixtureRequire,
  specifier = name,
): ExactFixturePackage => {
  let root = dirname(realpathSync(owner.resolve(specifier)));
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        readonly name?: unknown;
        readonly version?: unknown;
        readonly dependencies?: unknown;
        readonly peerDependencies?: unknown;
      };
      if (manifest.name === name && typeof manifest.version === "string") {
        return Object.freeze({
          name,
          version: manifest.version,
          root,
          ...(manifest.dependencies === undefined
            ? {}
            : {
                dependencies: Object.freeze({
                  ...(manifest.dependencies as Record<string, string>),
                }),
              }),
          ...(manifest.peerDependencies === undefined
            ? {}
            : {
                peerDependencies: Object.freeze({
                  ...(manifest.peerDependencies as Record<string, string>),
                }),
              }),
        });
      }
    } catch {
      // Continue to the enclosing package boundary.
    }
    const parent = dirname(root);
    if (parent === root) throw new TypeError(`test installed package is unavailable: ${name}`);
    root = parent;
  }
};
const TEST_ROUTER_PACKAGE = exactFixturePackage("@solidjs/router");
const routerRequire = createRequire(join(TEST_ROUTER_PACKAGE.root, "package.json"));
const TEST_WEB_PACKAGE = exactFixturePackage("@solidjs/web", routerRequire);
const TEST_SOLID_PACKAGE = exactFixturePackage("solid-js", routerRequire);
const solidRequire = createRequire(join(TEST_SOLID_PACKAGE.root, "package.json"));
const webRequire = createRequire(join(TEST_WEB_PACKAGE.root, "package.json"));
/** An npm package with a default export, for a project's `import clsx from "clsx"`. */
export const TEST_CLSX_PACKAGE = exactFixturePackage(
  "clsx",
  createRequire(new URL("../../catalog/package.json", import.meta.url)),
);
/** The release's Lucide (`@lucide/solid`), for a project's per-icon subpath imports. */
export const TEST_LUCIDE_PACKAGE = exactFixturePackage(
  "@lucide/solid",
  createRequire(new URL("../../catalog/package.json", import.meta.url)),
);
/** The release's `@solidjs/meta`, which a created project declares, for a project that imports it. */
export const TEST_META_PACKAGE = exactFixturePackage(
  "@solidjs/meta",
  createRequire(new URL("../../client-compiler/package.json", import.meta.url)),
);
const TEST_CSSTYPE_ROOT = realpathSync(
  join(import.meta.dirname, "../../../node_modules/.pnpm/csstype@3.2.3/node_modules/csstype"),
);
const TEST_CSSTYPE_PACKAGE_JSON = readFileSync(join(TEST_CSSTYPE_ROOT, "package.json"));
const TEST_CSSTYPE_DECLARATION = readFileSync(join(TEST_CSSTYPE_ROOT, "index.d.ts"));
const TEST_BROWSER_PACKAGE_CLOSURE: readonly ExactFixturePackage[] = Object.freeze([
  TEST_ROUTER_PACKAGE,
  TEST_WEB_PACKAGE,
  TEST_SOLID_PACKAGE,
  // A created project declares `@solidjs/meta`; every starter's entry imports it.
  TEST_META_PACKAGE,
  exactFixturePackage("@solidjs/signals", solidRequire),
  exactFixturePackage("seroval", webRequire),
  exactFixturePackage("seroval-plugins", webRequire, "seroval-plugins/web"),
  Object.freeze({
    name: "csstype",
    version: "3.2.3",
    root: TEST_CSSTYPE_ROOT,
  }),
]);
/**
 * `karst`'s Solid peer edges, which release exports that import Solid need; the `karst` lock row
 * always carries them.
 */
export const TEST_KARST_SOLID_PEER_EDGES = Object.freeze({
  peerDependencies: Object.freeze({
    "solid-js": TEST_SOLID_PACKAGE.version,
    "@solidjs/web": TEST_WEB_PACKAGE.version,
  }),
});
const TEST_KARST_REACTIVE_DATA_EDGES = Object.freeze({
  ...TEST_KARST_SOLID_PEER_EDGES,
  dependencies: Object.freeze({ "@solidjs/router": TEST_ROUTER_PACKAGE.version }),
});

/**
 * The fixture's builds of release exports: the templates runtime, the Helm panel, programs, chat and
 * the catalog. Cold, the first fixture of a process built them for 0.4-4 s each (the catalog 3.5-4 s
 * per variant, Helm 2.3 s, chat 1.8 s). Each is reused across runs from
 * `.karst/test-fixtures/fixture-build-cache` through the release build cache on the working tree
 * (`release-build-cache.mjs`): a stored build is used while every file it read (its esbuild and
 * TypeScript inputs) and the directories holding them are unchanged, with the cache's shaping files
 * (manifests, lockfile, release scripts and census), the Node, pnpm and esbuild versions, and the
 * bytes of the code that runs the builds (`fixtureBuildParameters`). A build stores nothing when an
 * input changed while it ran. `project-dependencies-fixture.test.ts` compares cached and cold builds
 * byte for byte.
 */
const FIXTURE_BUILD_CACHE = join(REPO_ROOT, ".karst/test-fixtures/fixture-build-cache");
const FIXTURE_SOURCE = fileURLToPath(import.meta.url);
const RELEASE_BUILD_CACHE_MODULE = join(
  REPO_ROOT,
  "packages/karst/scripts/release-build-cache.mjs",
);

type EsbuildMetafile = import("esbuild").Metafile;
/** A build whose outputs stay in memory, with the metafile its cache key reads. */
type InMemoryBuild = import("esbuild").BuildOptions & {
  readonly metafile: true;
  readonly write: false;
};
type FixtureBuild<T> = Promise<Readonly<{ inputs: readonly string[]; value: T }>>;
interface FixtureBuildCache {
  memo<T>(unit: string, parameters: unknown, compute: () => FixtureBuild<T>): Promise<T>;
}
interface ReleaseBuildCacheModule {
  openWorkingTreeBuildCache(options: {
    directory: string;
    repository: string;
    staging: string;
    esbuild: typeof import("esbuild");
    toolchain: Readonly<{ node: string; npm: string; pnpm: string }>;
    untracked: readonly string[];
  }): Promise<FixtureBuildCache>;
  esbuildInputs(options: import("esbuild").BuildOptions, metafile: EsbuildMetafile): string[];
}
const releaseBuildCache = () =>
  import(RELEASE_BUILD_CACHE_MODULE) as Promise<ReleaseBuildCacheModule>;

async function openFixtureBuildCache(directory: string): Promise<FixtureBuildCache> {
  const modules = readFileSync(join(REPO_ROOT, "node_modules/.modules.yaml"), "utf8");
  const pnpm = /^\s*"?packageManager"?:\s*"?pnpm@([^"\s]+)"?/mu.exec(modules)?.[1];
  if (pnpm === undefined) throw new TypeError("the checkout's install records no pnpm version");
  return (await releaseBuildCache()).openWorkingTreeBuildCache({
    directory,
    repository: REPO_ROOT,
    // The units are values, with no output files to stage.
    staging: directory,
    esbuild: await import("esbuild"),
    // No npm runs in these builds.
    toolchain: { node: process.version, npm: "none", pnpm },
    untracked: [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "packages",
    ],
  });
}

/**
 * The code the builds run, by digest: this file, which holds their options (release assembly's
 * build options are the cache's shaping files). A build parameter rather than an input, so a file
 * added beside it (this directory gains test files often) keeps the builds: it is not resolved by
 * a build.
 */
export function fixtureBuildParameters(): Readonly<Record<string, string>> {
  return Object.freeze({
    fixture: createHash("sha256").update(readFileSync(FIXTURE_SOURCE)).digest("hex"),
  });
}

/**
 * An esbuild build's inputs. A glob import reads every match, and one added in a directory with no
 * match changes no input, so its build is not stored: the cache refuses to key an input that is
 * neither a checkout file nor installed, and the build is used uncached.
 */
async function esbuildFixtureInputs(
  options: import("esbuild").BuildOptions,
  metafile: EsbuildMetafile,
): Promise<string[]> {
  const globs = Object.values(metafile.inputs)
    .flatMap((input) => input.imports)
    .filter((row) => row.path.includes("*"))
    // No `/`: a path segment `node_modules` would make the cache key it as installed.
    .map((row) => `glob import ${row.path.replaceAll("/", "|")}`);
  return [...(await releaseBuildCache()).esbuildInputs(options, metafile), ...globs];
}

const releaseCensus = () =>
  JSON.parse(readFileSync(join(REPO_ROOT, "packages/karst/release-input-census.json"), "utf8")) as {
    readonly projectExports: readonly {
      readonly specifier: string;
      readonly runtimeExports: readonly string[];
      readonly sources: readonly { readonly path: string }[];
      readonly server?: {
        readonly path: string;
        readonly output: string;
        readonly runtimeExports?: readonly string[];
      };
    }[];
  };

/**
 * One project export row as release assembly builds it (`projectExportBuildOptions`, or the server
 * variant's options), in memory. Its external imports must be exactly `externals`.
 */
async function buildReleaseExport(
  specifier: string,
  externals: readonly string[],
  server = false,
): Promise<Readonly<{ inputs: readonly string[]; text: string }>> {
  const { build } = await import("esbuild");
  const { projectExportBuildOptions, projectExportServerBuildOptions } =
    await import("../../karst/scripts/assemble-release.mjs");
  const census = releaseCensus();
  const row = census.projectExports.find((candidate) => candidate.specifier === specifier);
  if (row === undefined || (server && row.server === undefined))
    throw new TypeError(`the release census has no ${specifier} row`);
  const options: InMemoryBuild = {
    ...(server
      ? projectExportServerBuildOptions(census, { ...row, server: row.server! }, "server.js")
      : projectExportBuildOptions(census, row, join(REPO_ROOT, row.sources[0]!.path), "index.js")),
    outfile: undefined,
    write: false,
    logLevel: "silent",
  };
  const result = await build(options);
  const outputs = Object.values(result.metafile.outputs);
  const imports = [
    ...new Set(
      outputs.flatMap((output) =>
        output.imports.filter((entry) => entry.external).map(({ path }) => path),
      ),
    ),
  ].sort();
  const runtimeExports = outputs.flatMap((output) => output.exports).sort();
  const roster = server ? (row.server!.runtimeExports ?? row.runtimeExports) : row.runtimeExports;
  if (
    result.outputFiles.length !== 1 ||
    stableJson(imports) !== stableJson([...externals].sort()) ||
    stableJson(runtimeExports) !== stableJson([...roster].sort())
  ) {
    throw new TypeError(
      `the test ${specifier}${server ? " server" : ""} export drifted from its release row: imports ${imports.join(",")}`,
    );
  }
  return {
    inputs: await esbuildFixtureInputs(options, result.metafile),
    text: result.outputFiles[0]!.text,
  };
}

async function buildTemplatesRuntime(): FixtureBuild<string> {
  const { inputs, text } = await buildReleaseExport("karst/templates", []);
  return { inputs, value: text };
}

/**
 * The release's Helm: `karst/helm` (the generated root, which loads the panel through
 * `import("karst/helm/panel")`), its server variant, and `karst/helm/panel`, which imports
 * `karst/catalog` and `karst/chat` instead of bundling them.
 */
async function buildHelmRuntime(): FixtureBuild<
  Readonly<{ index: string; server: string; panel: string }>
> {
  const solid = ["@solidjs/web", "solid-js"];
  const [index, server, panel] = await Promise.all([
    buildReleaseExport("karst/helm", [...solid, "karst/helm/panel"]),
    buildReleaseExport("karst/helm", ["solid-js"], true),
    buildReleaseExport("karst/helm/panel", [...solid, "karst/catalog", "karst/chat"]),
  ]);
  return {
    inputs: [...index.inputs, ...server.inputs, ...panel.inputs],
    value: { index: index.text, server: server.text, panel: panel.text },
  };
}

/**
 * Replace the `karst/helm` stand-in with the release's Helm, for tests that drive the browser
 * shell's Helm, History or Settings: the shell imports them from the library partition's
 * `karst/helm/panel` root. The panel imports `karst/catalog` and `karst/chat`, so this installs
 * them as well: the real chat export, and the built catalog unless one is installed already.
 * The exports import only Solid, which the `karst` lock row always declares.
 */
export async function installTestHelmExport(root: string): Promise<void> {
  const [helm] = await Promise.all([fixtureBuild("helm"), installTestChatExport(root)]);
  const packageRoot = join(root, "node_modules/karst");
  await Promise.all([
    writeFile(join(packageRoot, "dist/helm/index.js"), helm.index),
    writeFile(join(packageRoot, "dist/helm/server.js"), helm.server),
    writeFile(join(packageRoot, "dist/helm/panel.js"), helm.panel),
  ]);
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports: Record<string, unknown>;
  };
  manifest.exports["./helm"] = {
    types: "./dist/helm/index.d.ts",
    node: "./dist/helm/server.js",
    import: "./dist/helm/index.js",
  };
  await writeFile(manifestPath, JSON.stringify(manifest));
}

const PROGRAMS_EXPORTS = ["programs"] as const;

/**
 * The export files re-export `@karst/client-runtime` modules by relative path, so their raw
 * declarations keep the source layout under `dist/`, relative to `packages/`.
 */
const DECLARATION_PACKAGES_ROOT = join(REPO_ROOT, "packages");
export const KARST_EXPORT_DECLARATIONS = "karst/src/exports";
export const CLIENT_RUNTIME_DECLARATION_ROOTS = ["src", "src/programs"].map((path) =>
  join(DECLARATION_PACKAGES_ROOT, "client-runtime", path),
);
export function declarationPath(source: string): string {
  return relative(DECLARATION_PACKAGES_ROOT, source).replace(/\.ts$/u, ".d.ts");
}

const DECLARATION_COMPILER_OPTIONS = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  declaration: true,
  emitDeclarationOnly: true,
  skipLibCheck: true,
  types: [],
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
};

/**
 * Declarations of `entries` by path under `dist/` (`declarationPath`), and the files the program
 * read. `sourceRoots` are the directories an emitted declaration's source may lie in.
 */
function emitFixtureDeclarations(
  entries: readonly string[],
  sourceRoots: readonly string[],
  owner: string,
): Readonly<{ inputs: readonly string[]; declarations: Readonly<Record<string, string>> }> {
  const declarations: Record<string, string> = {};
  const program = ts.createProgram(entries, DECLARATION_COMPILER_OPTIONS);
  const emitted = program.emit(
    undefined,
    (_path, text, _bom, _errors, sources) => {
      const source = sources?.[0]?.fileName;
      if (source === undefined || !sourceRoots.includes(dirname(source))) {
        throw new TypeError(`${owner} declaration has an unexpected source: ${String(source)}`);
      }
      declarations[declarationPath(source)] = text;
    },
    undefined,
    true,
  );
  if (emitted.emitSkipped) throw new TypeError(`${owner} declaration emit failed`);
  return {
    inputs: program.getSourceFiles().map((file) => file.fileName),
    declarations,
  };
}

async function buildProgramsDonor(): FixtureBuild<
  Readonly<{
    /** By export directory. */
    runtimes: Readonly<Record<string, string>>;
    /** By path under `dist/`. */
    declarations: Readonly<Record<string, string>>;
  }>
> {
  const exportsRoot = join(REPO_ROOT, "packages/karst/src/exports");
  const sourceRoots = PROGRAMS_EXPORTS.map((name) => join(exportsRoot, name));
  const { build } = await import("esbuild");
  const inputs: string[] = [];
  const runtimes: Record<string, string> = {};
  for (const name of PROGRAMS_EXPORTS) {
    const options: InMemoryBuild = {
      absWorkingDir: REPO_ROOT,
      entryPoints: [join(exportsRoot, name, "index.ts")],
      bundle: true,
      write: false,
      metafile: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      external: ["solid-js"],
      legalComments: "none",
      logLevel: "silent",
    };
    const runtime = await build(options);
    const externalImports = Object.values(runtime.metafile.outputs).flatMap((output) =>
      output.imports.filter((row) => row.external).map((row) => row.path),
    );
    if (
      externalImports.some((specifier) => specifier !== "solid-js") ||
      runtime.outputFiles.length !== 1
    ) {
      throw new TypeError("Programs fixture donor has an unexpected runtime dependency");
    }
    runtimes[name] = runtime.outputFiles[0]!.text;
    inputs.push(...(await esbuildFixtureInputs(options, runtime.metafile)));
  }
  const emitted = emitFixtureDeclarations(
    sourceRoots.map((sourceRoot) => join(sourceRoot, "index.ts")),
    [...sourceRoots, ...CLIENT_RUNTIME_DECLARATION_ROOTS],
    "Programs fixture",
  );
  for (const path of [
    `${KARST_EXPORT_DECLARATIONS}/programs/index.d.ts`,
    "client-runtime/src/programs/provider.d.ts",
    "client-runtime/src/conversations.d.ts",
  ]) {
    if (emitted.declarations[path] === undefined)
      throw new TypeError(`Programs fixture declaration emit has no ${path}`);
  }
  return {
    inputs: [...inputs, ...emitted.inputs],
    value: { runtimes, declarations: emitted.declarations },
  };
}

/**
 * The actual public mount API (`karst/programs`), built with the same external Solid
 * instance as its caller. Its handle's `conversation` type is `karst/chat`'s, whose declarations
 * come along; the chat runtime is the surfaces harness's (`helpers/program-surfaces.ts`).
 */
export async function installTestPrograms(root: string): Promise<void> {
  const donor = await fixtureBuild("programs");
  const packageRoot = join(root, "node_modules/karst");
  for (const name of PROGRAMS_EXPORTS)
    await mkdir(join(packageRoot, "dist", name), { recursive: true });
  for (const path of Object.keys(donor.declarations))
    await mkdir(dirname(join(packageRoot, "dist", path)), { recursive: true });
  await Promise.all([
    ...Object.entries(donor.runtimes).map(([name, text]) =>
      writeFile(join(packageRoot, "dist", name, "index.js"), text),
    ),
    ...Object.entries(donor.declarations).map(([path, text]) =>
      writeFile(join(packageRoot, "dist", path), text),
    ),
  ]);
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports: Record<string, unknown>;
  };
  for (const name of PROGRAMS_EXPORTS) {
    manifest.exports[`./${name}`] = {
      types: `./dist/${KARST_EXPORT_DECLARATIONS}/${name}/index.d.ts`,
      import: `./dist/${name}/index.js`,
    };
  }
  await writeFile(manifestPath, JSON.stringify({ ...manifest, ...TEST_KARST_SOLID_PEER_EDGES }));
}

async function buildChatDonor(): FixtureBuild<
  Readonly<{ browser: string; server: string; declarations: Readonly<Record<string, string>> }>
> {
  const exportsRoot = join(REPO_ROOT, "packages/karst/src/exports");
  const emitted = emitFixtureDeclarations(
    [join(exportsRoot, "chat/server.ts")],
    [join(exportsRoot, "chat"), ...CLIENT_RUNTIME_DECLARATION_ROOTS],
    "the test chat export",
  );
  if (emitted.declarations[`${KARST_EXPORT_DECLARATIONS}/chat/server.d.ts`] === undefined)
    throw new TypeError("the test chat export declaration emit failed");
  const [browser, server] = await Promise.all([
    buildReleaseExport("karst/chat", ["@solidjs/web", "karst/catalog", "solid-js"]),
    buildReleaseExport("karst/chat", ["solid-js"], true),
  ]);
  return {
    inputs: [...browser.inputs, ...server.inputs, ...emitted.inputs],
    value: { browser: browser.text, server: server.text, declarations: emitted.declarations },
  };
}

/**
 * The real `karst/chat` export, for projects that import it (the default `chat` starter). Built
 * as release assembly emits it (`projectExportBuildOptions`): Solid and `karst/catalog` external,
 * the `node` server variant for SSR renders, and the server variant's declarations, which carry the
 * public surface and import `programs` declarations (the handle's `conversation` type). The export
 * imports `karst/catalog`, so the built catalog is installed unless one is already.
 */
export async function installTestChatExport(root: string): Promise<void> {
  const packageRoot = join(root, "node_modules/karst");
  const catalog = readFileSync(join(packageRoot, "dist/catalog/index.js"), "utf8");
  const [donor] = await Promise.all([
    fixtureBuild("chat"),
    catalog === TEST_CATALOG_RUNTIME ? installTestBuiltCatalog(root) : undefined,
  ]);
  await mkdir(join(packageRoot, "dist/chat"), { recursive: true });
  for (const path of Object.keys(donor.declarations))
    await mkdir(dirname(join(packageRoot, "dist", path)), { recursive: true });
  await Promise.all([
    writeFile(join(packageRoot, "dist/chat/index.js"), donor.browser),
    writeFile(join(packageRoot, "dist/chat/server.js"), donor.server),
    ...Object.entries(donor.declarations).map(([path, text]) =>
      writeFile(join(packageRoot, "dist", path), text),
    ),
  ]);
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports: Record<string, unknown>;
  };
  manifest.exports["./chat"] = {
    types: `./dist/${KARST_EXPORT_DECLARATIONS}/chat/server.d.ts`,
    node: "./dist/chat/server.js",
    import: "./dist/chat/index.js",
  };
  await writeFile(manifestPath, JSON.stringify({ ...manifest, ...TEST_KARST_SOLID_PEER_EDGES }));
}

/** The catalog's browser and server modules by path under `dist/catalog`, unmarked. */
async function buildCatalogModules(
  externalLucide: boolean,
): FixtureBuild<Readonly<Record<string, string>>> {
  const { build } = await import("esbuild");
  const { projectExportBuildOptions, projectExportServerBuildOptions } =
    await import("../../karst/scripts/assemble-release.mjs");
  const census = releaseCensus();
  const row = census.projectExports.find((candidate) => candidate.specifier === "karst/catalog");
  if (row?.server === undefined)
    throw new TypeError("the release census has no karst/catalog server row");
  const solid = externalLucide
    ? /^(?:solid-js|@solidjs\/web|@lucide\/solid)(?:\/|$)/u
    : /^(?:solid-js|@solidjs\/web)(?:\/|$)/u;
  const outdir = join(REPO_ROOT, ".karst", "built-catalog-fixture");
  const catalogOptions = (
    options: import("esbuild").BuildOptions,
    server: boolean,
  ): InMemoryBuild => ({
    ...options,
    outfile: undefined,
    outdir,
    splitting: true,
    entryNames: server ? "server" : "index",
    chunkNames: server ? "server-chunks/[name]-[hash]" : "chunks/[name]-[hash]",
    write: false,
    logLevel: "silent",
    plugins: [
      // esbuild filters are Go regular expressions, which take no `u` flag.
      {
        name: "solid-external",
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) =>
            solid.test(args.path) ? { path: args.path, external: true } : undefined,
          );
        },
      },
      ...(options.plugins ?? []).filter(
        (plugin) => plugin.name !== "karst-release-exact-externals",
      ),
    ],
    metafile: true,
  });
  const browserOptions = catalogOptions(
    projectExportBuildOptions(
      census,
      row,
      join(REPO_ROOT, "packages/karst/src/exports/catalog.ts"),
      "catalog.js",
    ),
    false,
  );
  const serverOptions = catalogOptions(
    projectExportServerBuildOptions(census, { ...row, server: row.server }, "catalog.server.js"),
    true,
  );
  const [runtime, serverRuntime] = await Promise.all([build(browserOptions), build(serverOptions)]);
  const externalsOf = (result: typeof runtime) =>
    Object.values(result.metafile.outputs).flatMap((output) =>
      output.imports.filter((entry) => entry.external).map((entry) => entry.path),
    );
  // The server render resolves Node conditions, where `@karst/crypto` hashes with `node:crypto`.
  const externalImports = [
    ...externalsOf(runtime),
    ...externalsOf(serverRuntime).filter((specifier) => specifier !== "node:crypto"),
  ];
  if (externalImports.some((specifier) => !solid.test(specifier))) {
    throw new TypeError(
      `catalog fixture donor has an unexpected runtime dependency: ${externalImports.join(",")}`,
    );
  }
  return {
    inputs: [
      ...(await esbuildFixtureInputs(browserOptions, runtime.metafile)),
      ...(await esbuildFixtureInputs(serverOptions, serverRuntime.metafile)),
    ],
    value: Object.fromEntries(
      [...runtime.outputFiles, ...serverRuntime.outputFiles].map((file) => [
        file.path.slice(outdir.length + 1),
        file.text,
      ]),
    ),
  };
}

const FIXTURE_BUILDS = {
  templates: buildTemplatesRuntime,
  helm: buildHelmRuntime,
  programs: buildProgramsDonor,
  chat: buildChatDonor,
  catalog: () => buildCatalogModules(false),
  "catalog-external-lucide": () => buildCatalogModules(true),
} as const;
type FixtureBuildName = keyof typeof FIXTURE_BUILDS;
type FixtureBuildValue<K extends FixtureBuildName> = Awaited<
  ReturnType<(typeof FIXTURE_BUILDS)[K]>
>["value"];

let fixtureBuildCache: Promise<FixtureBuildCache> | undefined;
let fixtureBuildKeyParameters: Readonly<Record<string, string>> | undefined;
const fixtureBuildFlights = new Map<FixtureBuildName, Promise<unknown>>();

/** One fixture build per process, taken from the disk cache when its key matches. */
function fixtureBuild<K extends FixtureBuildName>(name: K): Promise<FixtureBuildValue<K>> {
  let flight = fixtureBuildFlights.get(name);
  if (flight === undefined) {
    flight = (async () =>
      (await (fixtureBuildCache ??= openFixtureBuildCache(FIXTURE_BUILD_CACHE))).memo(
        `fixture-${name}`,
        (fixtureBuildKeyParameters ??= fixtureBuildParameters()),
        FIXTURE_BUILDS[name] as () => FixtureBuild<unknown>,
      ))();
    fixtureBuildFlights.set(name, flight);
  }
  return flight as Promise<FixtureBuildValue<K>>;
}

/**
 * The fixture builds `names` through a build cache in `directory`, keyed with `parameters`: on a
 * miss a build runs cold and is stored, on a hit it is read. The warm = cold test's seam.
 */
export async function runFixtureBuilds(
  directory: string,
  names: readonly FixtureBuildName[] = Object.keys(FIXTURE_BUILDS) as FixtureBuildName[],
  parameters: Readonly<Record<string, string>> = fixtureBuildParameters(),
): Promise<Readonly<Partial<Record<FixtureBuildName, unknown>>>> {
  const cache = await openFixtureBuildCache(directory);
  const builds: Partial<Record<FixtureBuildName, unknown>> = {};
  for (const name of names)
    builds[name] = await cache.memo(
      `fixture-${name}`,
      parameters,
      FIXTURE_BUILDS[name] as () => FixtureBuild<unknown>,
    );
  return builds;
}

/**
 * The real `karst/catalog` runtime in place of the stand-in, for journeys that render catalog
 * components (the filled library templates). The release's own build options
 * (`projectExportBuildOptions`, with its Solid JSX transform), except that every package but Solid
 * is bundled, so the export needs only the Solid peer edges the programs donor also uses.
 * With `externalLucide`, `@lucide/solid` stays external as in the release, and the caller installs
 * it (`TEST_LUCIDE_PACKAGE`): the browser's partition and the server's Lucide variant then give
 * catalog and project icons one `LucideContext`. Without it the catalog bundles its own Lucide, so
 * a stand-in host that bundles the catalog's server file needs no Lucide server variant.
 * Declarations are loose (`any` per runtime export): the catalog's types are not under test. The
 * stand-in's `catalogVersion`, which Helm stand-in imports, is kept.
 */
export async function installTestBuiltCatalog(
  root: string,
  options: { readonly externalLucide?: boolean } = {},
): Promise<void> {
  const modules = await fixtureBuild(
    options.externalLucide === true ? "catalog-external-lucide" : "catalog",
  );
  const row = releaseCensus().projectExports.find(
    (candidate) => candidate.specifier === "karst/catalog",
  )!;
  const declaration = [
    ...row.runtimeExports.map((name) => `export declare const ${name}: any;`),
    'export { catalogVersion } from "./version.js";',
    TEST_CATALOG_TYPE_DECLARATIONS,
    "",
  ].join("\n");
  const packageRoot = join(root, "node_modules/karst");
  await Promise.all([
    ...Object.entries(modules).map(async ([name, source]) => {
      const path = join(packageRoot, "dist/catalog", name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(
        path,
        ["index.js", "server.js"].includes(name)
          ? `${source}\nexport const catalogVersion = "installed-test";\n`
          : source,
      );
    }),
    writeFile(join(packageRoot, "dist/catalog/index.d.ts"), declaration),
  ]);
  const manifestPath = join(packageRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports: Record<string, unknown>;
  };
  manifest.exports["./catalog"] = {
    types: "./dist/catalog/index.d.ts",
    node: "./dist/catalog/server.js",
    import: "./dist/catalog/index.js",
  };
  await writeFile(manifestPath, JSON.stringify({ ...manifest, ...TEST_KARST_SOLID_PEER_EDGES }));
}
const dbRequire = createRequire(new URL("../../db/package.json", import.meta.url));
const TEST_DRIZZLE_PACKAGE = exactFixturePackage("drizzle-orm", dbRequire);
const TEST_JSX_RUNTIME_DECLARATION = [
  "export namespace JSX {",
  "  interface IntrinsicElements { [name: string]: Record<string, unknown>; }",
  '  type Element = import("solid-js").Element;',
  "}",
  "export declare function jsx(type: unknown, props: unknown, key?: unknown): JSX.Element;",
  "export { jsx as jsxs, jsx as jsxDEV };",
  "",
].join("\n");
const lockedPackage = (name: string, version: string, integrity = `sha512-test-${name}`) =>
  Object.freeze({ name, version, integrity });

// Roots whose drizzle-orm installTestReleasePackages already linked; installTestDependencies reuses it.
const drizzleCopiedRoots = new Set<string>();

/**
 * Read-only copies of the installed packages the fixture installs, shared by every process and
 * run, under the temporary directory where fixture roots live (a hard link cannot cross into the
 * checkout's file system). A template is keyed by its source tree as `stat` sees it: each entry's
 * path, and each file's device, inode, size and modification time. An edit to any source file makes
 * a new template, and checkouts whose package stores hard-link the same files share one.
 */
const PACKAGE_TEMPLATES = join(tmpdir(), "karst-test-package-templates");
const PACKAGE_TEMPLATE_SCHEMA = "karst.test-package-template.v2";
/**
 * Templates and abandoned staging copies untouched this long are removed. Every link touches its
 * template; a root's links keep their bytes after the template goes, and a process whose template
 * was removed under it builds it again.
 */
const PACKAGE_TEMPLATE_STALE_MS = 60 * 60 * 1000;
type PackageTemplate = Readonly<{
  path: string;
  /** Relative to `path`, each after its parent. */
  directories: readonly string[];
  files: readonly string[];
}>;
/**
 * By source directory and nested flag: a process reads each source tree once (a walk of drizzle-orm
 * and tsrs costs about 50 ms, more than linking them), so a source edit reaches the next process.
 */
const packageTemplates = new Map<string, Promise<PackageTemplate>>();
let packageTemplatesPruned = false;

/** Read every source tree again, as a new process does. */
export function forgetPackageTemplates(): void {
  packageTemplates.clear();
}

function pruneStalePackageTemplates(): void {
  for (const entry of readdirSync(PACKAGE_TEMPLATES)) {
    const path = join(PACKAGE_TEMPLATES, entry);
    try {
      if (Date.now() - statSync(path).mtimeMs < PACKAGE_TEMPLATE_STALE_MS) continue;
      rmSync(path, { recursive: true, force: true });
    } catch {
      // Another process removed or touched it first.
    }
  }
}

/** `source` (without nested `node_modules` unless `nested`) as a shared read-only template. */
function packageTemplate(source: string, nested: boolean): Promise<PackageTemplate> {
  const real = realpathSync(source);
  const memo = `${real}\0${String(nested)}`;
  let template = packageTemplates.get(memo);
  if (template === undefined) {
    template = (async () => {
      mkdirSync(PACKAGE_TEMPLATES, { recursive: true });
      if (!packageTemplatesPruned) {
        packageTemplatesPruned = true;
        pruneStalePackageTemplates();
      }
      const directories: string[] = [];
      const files: string[] = [];
      const hash = createHash("sha256").update(`${PACKAGE_TEMPLATE_SCHEMA}\0${String(nested)}\n`);
      for (const entry of readdirSync(real, { recursive: true, withFileTypes: true })) {
        const name = relative(real, join(entry.parentPath, entry.name));
        if (!nested && name.split("/").includes("node_modules")) continue;
        if (entry.isDirectory()) {
          directories.push(name);
          hash.update(`${name}/\n`);
        } else {
          const info = lstatSync(join(real, name));
          files.push(name);
          hash.update(
            `${name}\0${String(info.dev)}\0${String(info.ino)}\0${String(info.size)}\0${String(info.mtimeMs)}\n`,
          );
        }
      }
      const path = join(PACKAGE_TEMPLATES, hash.digest("hex").slice(0, 32));
      const listed = Object.freeze({ path, directories: directories.sort(), files });
      if (existsSync(path)) return listed;
      const staging = await mkdtemp(join(PACKAGE_TEMPLATES, ".staging-"));
      try {
        const copy = join(staging, "package");
        await cp(real, copy, {
          recursive: true,
          filter: (entry) =>
            nested || !entry.slice(real.length).split("/").includes("node_modules"),
        });
        // A write through any root's link fails instead of changing every root's bytes.
        await Promise.all(
          files.map(async (file) => {
            const mode = (await stat(join(copy, file))).mode;
            await chmod(join(copy, file), mode & ~0o222);
          }),
        );
        try {
          await rename(copy, path);
        } catch (error) {
          // Another process filed the same template first.
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
        }
        return listed;
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    })();
    packageTemplates.set(memo, template);
  }
  return template;
}

/**
 * Install the package at `source` as `target`: its own directories, with each file a hard link to a
 * shared read-only template. Copying drizzle-orm and tsrs (about 5,600 files) took 430-480 ms per
 * root; linking them takes about 30 ms. A caller that edits an installed package file replaces it
 * (removes the link, then writes); a write in place fails with EACCES.
 */
export async function linkInstalledPackage(
  source: string,
  target: string,
  nested = true,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const template = await packageTemplate(source, nested);
    try {
      const now = new Date();
      await utimes(template.path, now, now);
      await rm(target, { recursive: true, force: true });
      await mkdir(target, { recursive: true });
      for (const directory of template.directories) await mkdir(join(target, directory));
      await Promise.all(
        template.files.map((file) => link(join(template.path, file), join(target, file))),
      );
      return;
    } catch (error) {
      // Another process pruned the template this process read: build it again, once.
      if (attempt > 0 || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      packageTemplates.delete(`${realpathSync(source)}\0${String(nested)}`);
    }
  }
}

/**
 * The release's packages as a created project installs them, under `root/node_modules`: `karst`
 * with stand-in exports, tsrs, Solid, drizzle-orm and a Kobalte stand-in. `installTestDependencies`
 * writes the dependency files that name them.
 */
export async function installTestReleasePackages(root: string): Promise<void> {
  const packageRoot = join(root, "node_modules/karst");
  const solidWebRoot = join(root, "node_modules/@solidjs/web");
  const kobalteRoot = join(root, "node_modules/@kobalte/core");
  const solidRoot = join(root, "node_modules/solid-js");
  const signalsRoot = join(root, "node_modules/@solidjs/signals");
  const csstypeRoot = join(root, "node_modules/csstype");
  const drizzleRoot = join(root, "node_modules/drizzle-orm");
  const solidSignalsLink = join(solidRoot, "node_modules/@solidjs/signals");
  // A root installed before (a restart installs again) holds `installTestDependencies`'s linked
  // packages where the stand-ins go; writing a stand-in through a link would fail.
  await Promise.all(
    [solidRoot, solidWebRoot, signalsRoot, csstypeRoot, kobalteRoot].map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
  await Promise.all([
    mkdir(join(packageRoot, "dist/catalog"), { recursive: true }),
    mkdir(join(packageRoot, "dist/db"), { recursive: true }),
    mkdir(join(packageRoot, "dist/helm"), { recursive: true }),
    mkdir(join(packageRoot, "dist/templates"), { recursive: true }),
    mkdir(join(packageRoot, "dist/reactive-data"), { recursive: true }),
    mkdir(join(root, "node_modules/@solidjs"), { recursive: true }),
    mkdir(solidWebRoot, { recursive: true }),
    mkdir(join(solidWebRoot, "types"), { recursive: true }),
    mkdir(join(kobalteRoot, "dist/button"), { recursive: true }),
    mkdir(join(solidRoot, "types"), { recursive: true }),
    mkdir(join(solidRoot, "dist"), { recursive: true }),
    mkdir(join(solidRoot, "node_modules/@solidjs"), { recursive: true }),
    mkdir(join(signalsRoot, "dist/types"), { recursive: true }),
    mkdir(csstypeRoot, { recursive: true }),
  ]);
  // Settle every writer before rejecting so the caller can safely remove its fixture root.
  const installed = await Promise.allSettled([
    writeFile(join(packageRoot, "dist/catalog/index.js"), TEST_CATALOG_RUNTIME),
    writeFile(join(packageRoot, "dist/catalog/index.d.ts"), TEST_CATALOG_DECLARATION),
    writeFile(join(packageRoot, "dist/catalog/theme.css"), TEST_CATALOG_THEME_CSS),
    // The catalog themes the release ships as `karst/catalog/themes/<id>.css`.
    cp(TEST_CATALOG_THEMES, join(packageRoot, "dist/catalog/themes"), { recursive: true }),
    writeFile(join(packageRoot, "dist/catalog/version.d.ts"), TEST_CATALOG_VERSION_DECLARATION),
    writeFile(join(packageRoot, "dist/db/index.js"), TEST_DB_RUNTIME),
    writeFile(join(packageRoot, "dist/db/index.d.ts"), TEST_DB_DECLARATION),
    writeFile(join(packageRoot, "dist/helm/index.js"), TEST_HELM_RUNTIME),
    writeFile(join(packageRoot, "dist/helm/panel.js"), TEST_HELM_PANEL_RUNTIME),
    writeFile(join(packageRoot, "dist/helm/index.d.ts"), TEST_HELM_DECLARATION),
    fixtureBuild("templates").then((runtime) =>
      writeFile(join(packageRoot, "dist/templates/index.js"), runtime),
    ),
    writeFile(join(packageRoot, "dist/templates/index.d.ts"), TEST_TEMPLATES_DECLARATION),
    // The release's own `karst/reactive-data`: the library templates' live queries import it.
    // And its `karst/catalog/logic`, which template server code may call.
    ...[
      "reactive-data/index.js",
      "reactive-data/index.d.ts",
      "catalog/logic.js",
      "catalog/logic.d.ts",
    ].map((name) =>
      copyFile(
        join(PROJECT_SERVICE_RUNTIME_FIXTURE, "dist", name),
        join(packageRoot, "dist", name),
      ),
    ),
    writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({
        name: "karst",
        version: "0.0.0-test",
        type: "module",
        exports: TEST_KARST_EXPORTS,
        ...TEST_KARST_REACTIVE_DATA_EDGES,
      }),
    ),
    writeFile(join(solidRoot, "package.json"), TEST_SOLID_PACKAGE_JSON),
    writeFile(join(solidRoot, "types/index.d.ts"), TEST_SOLID_DECLARATION),
    writeFile(join(solidRoot, "dist/solid.js"), TEST_SOLID_RUNTIME),
    writeFile(join(signalsRoot, "package.json"), TEST_SIGNALS_PACKAGE_JSON),
    writeFile(join(signalsRoot, "dist/types/index.d.ts"), TEST_SIGNALS_DECLARATION),
    writeFile(join(csstypeRoot, "package.json"), TEST_CSSTYPE_PACKAGE_JSON),
    writeFile(join(csstypeRoot, "index.d.ts"), TEST_CSSTYPE_DECLARATION),
    installTestTsrsInputs(root),
    linkInstalledPackage(TEST_DRIZZLE_PACKAGE.root, drizzleRoot),
    symlink(signalsRoot, solidSignalsLink).catch((error: unknown) => {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
    }),
    writeFile(join(solidWebRoot, "jsx-runtime.d.ts"), TEST_JSX_RUNTIME_DECLARATION),
    writeFile(join(solidWebRoot, "types/index.d.ts"), TEST_WEB_DECLARATION),
    writeFile(
      join(solidWebRoot, "package.json"),
      JSON.stringify({
        name: "@solidjs/web",
        version: "2.0.0-rc.5",
        type: "module",
        types: "types/index.d.ts",
        exports: TEST_WEB_EXPORTS,
      }),
    ),
    writeFile(join(kobalteRoot, "package.json"), TEST_KOBALTE_PACKAGE_JSON),
    writeFile(join(kobalteRoot, "dist/button/index.js"), TEST_KOBALTE_RUNTIME),
    writeFile(join(kobalteRoot, "dist/button/index.d.ts"), TEST_KOBALTE_DECLARATION),
    writeFile(join(kobalteRoot, "dist/button/shared.d.ts"), TEST_KOBALTE_SHARED_DECLARATION),
    writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
        },
      }),
      { flag: "wx" },
    ).catch((error: unknown) => {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
    }),
  ]);
  const failed = installed.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
  drizzleCopiedRoots.add(root);
}

const STRADA_COMPILER_ROOT = dirname(
  createRequire(fixtureRequire.resolve("@typescript/typescript6")).resolve(
    "typescript/package.json",
  ),
);

/**
 * The release's Strada inputs: its patched `typescript@6.0.3` at `karst/dist/typescript` and
 * `karst/dist/strada-lsp-server.js`, which here runs the checkout server source under Node type
 * stripping.
 */
async function installTestStradaInputs(root: string): Promise<void> {
  const compiler = join(root, "node_modules/karst/dist/typescript");
  await rm(compiler, { recursive: true, force: true });
  await mkdir(dirname(compiler), { recursive: true });
  await cp(STRADA_COMPILER_ROOT, compiler, { recursive: true, mode: constants.COPYFILE_FICLONE });
  await writeFile(
    join(root, "node_modules/karst/dist/strada-lsp-server.js"),
    `import ${JSON.stringify(pathToFileURL(stradaLspServerSourcePath()).href)};\n`,
  );
}

const TSRS_PACKAGE_ROOT = dirname(fixtureRequire.resolve("tsrs/package.json"));
/** The fixture installs the linux-x64 glibc build, as it installs the style engine's linux-x64 bindings. */
export const TEST_TSRS_PLATFORM_PACKAGE = "@tsrs/linux-x64-gnu";
const TSRS_PLATFORM_ROOT = dirname(
  createRequire(join(TSRS_PACKAGE_ROOT, "package.json")).resolve(
    `${TEST_TSRS_PLATFORM_PACKAGE}/package.json`,
  ),
);

/** The release's `tsrs` package and its host platform package, which holds the executable. */
async function installTestTsrsInputs(root: string): Promise<void> {
  await Promise.all(
    (
      [
        ["tsrs", TSRS_PACKAGE_ROOT],
        [TEST_TSRS_PLATFORM_PACKAGE, TSRS_PLATFORM_ROOT],
      ] as const
    ).map(([name, source]) =>
      linkInstalledPackage(source, join(root, "node_modules", name), false),
    ),
  );
}

/**
 * Install the fixture's packages under `root` and write the `package.json` and npm
 * `package-lock.json` naming them, then read the dependency state as a source-checkout start does.
 * Call `installTestReleasePackages` first for the release's packages.
 */
export async function installTestDependencies(
  root: string,
  /**
   * Further lock edges of the `karst` row. The row always carries the Solid peers and Router
   * dependency its `karst/reactive-data` build imports.
   */
  karstLockEdges?: Readonly<{
    dependencies?: Readonly<Record<string, string>>;
    peerDependencies?: Readonly<Record<string, string>>;
  }>,
  /** Opt into Strada inputs or real packages referenced by installed declarations. */
  options: Readonly<{
    strada?: boolean;
    declarationPackages?: readonly ExactFixturePackage[];
  }> = {},
): Promise<ProjectDependencies> {
  const strada = options.strada === true;
  if (strada) await installTestStradaInputs(root);
  const browserPackageByName = new Map(
    [
      ...TEST_BROWSER_PACKAGE_CLOSURE,
      TEST_DRIZZLE_PACKAGE,
      ...(options.declarationPackages ?? []),
    ].map((row) => [row.name, row]),
  );
  const packageByName = new Map(
    [
      lockedPackage("karst", "0.0.0-test"),
      lockedPackage("@kobalte/core", "2.0.0-alpha.2"),
      lockedPackage(TEST_TAILWIND.name, TEST_TAILWIND.version, TEST_TAILWIND.integrity),
      lockedPackage("tw-animate-css", "1.2.8"),
      ...(["oxide", "lightningcss"] as const).flatMap((role) => [
        lockedPackage(
          TEST_STYLE_NATIVE[role].wrapper.name,
          TEST_STYLE_NATIVE[role].wrapper.version,
          TEST_STYLE_NATIVE[role].wrapper.integrity,
        ),
        lockedPackage(
          TEST_STYLE_NATIVE[role].binding.name,
          TEST_STYLE_NATIVE[role].binding.version,
          TEST_STYLE_NATIVE[role].binding.integrity,
        ),
      ]),
      ...[
        ...TEST_BROWSER_PACKAGE_CLOSURE,
        TEST_DRIZZLE_PACKAGE,
        ...(options.declarationPackages ?? []),
      ].map((row) => lockedPackage(row.name, row.version)),
    ].map((row) => [row.name, row]),
  );
  const required = [
    ...[
      ...new Set([
        "karst",
        "solid-js",
        "@solidjs/signals",
        "@solidjs/web",
        "@solidjs/router",
        "@solidjs/meta",
        "seroval",
        "seroval-plugins",
        "csstype",
        "drizzle-orm",
        "@kobalte/core",
        TEST_TAILWIND.name,
        "tw-animate-css",
        TEST_STYLE_NATIVE.oxide.wrapper.name,
        TEST_STYLE_NATIVE.oxide.binding.name,
        TEST_STYLE_NATIVE.lightningcss.wrapper.name,
        TEST_STYLE_NATIVE.lightningcss.binding.name,
        ...(options.declarationPackages?.map((row) => row.name) ?? []),
      ]),
    ].map((name) => {
      const row = packageByName.get(name);
      if (row === undefined) throw new TypeError(`test installed package is unavailable: ${name}`);
      return row;
    }),
  ];
  const packageRoot = (name: string) => join(root, "node_modules", name);
  const pnpmPackageRoot = (name: string, version: string) =>
    join(
      REPO_ROOT,
      "node_modules/.pnpm",
      `${name.replace("/", "+")}@${version}`,
      "node_modules",
      name,
    );
  const installStorePackage = (
    name: string,
    version: string,
    source = pnpmPackageRoot(name, version),
  ): Promise<void> => linkInstalledPackage(source, packageRoot(name));
  await Promise.all([
    ...(options.declarationPackages ?? []).map((row) =>
      installStorePackage(row.name, row.version, row.root),
    ),
    ...TEST_BROWSER_PACKAGE_CLOSURE.map((row) =>
      installStorePackage(row.name, row.version, row.root),
    ),
    ...(drizzleCopiedRoots.has(root) &&
    existsSync(join(packageRoot(TEST_DRIZZLE_PACKAGE.name), "package.json"))
      ? []
      : [
          installStorePackage(
            TEST_DRIZZLE_PACKAGE.name,
            TEST_DRIZZLE_PACKAGE.version,
            TEST_DRIZZLE_PACKAGE.root,
          ),
        ]),
    installStorePackage(TEST_TAILWIND.name, TEST_TAILWIND.version),
    installStorePackage("tw-animate-css", "1.2.8"),
    installStorePackage(
      TEST_STYLE_NATIVE.oxide.binding.name,
      TEST_STYLE_NATIVE.oxide.binding.version,
    ),
    installStorePackage(
      TEST_STYLE_NATIVE.lightningcss.binding.name,
      TEST_STYLE_NATIVE.lightningcss.binding.version,
    ),
  ]);
  const writeWrapper = async (
    name: string,
    version: string,
    platformName: string,
    platformVersion: string,
  ): Promise<void> => {
    const target = packageRoot(name);
    await mkdir(target, { recursive: true });
    await Promise.all([
      writeFile(join(target, "index.js"), "module.exports = {};\n"),
      writeFile(
        join(target, "package.json"),
        JSON.stringify({
          name,
          version,
          main: "index.js",
          dependencies: { [platformName]: platformVersion },
        }),
      ),
    ]);
  };
  await Promise.all([
    writeWrapper(
      TEST_STYLE_NATIVE.oxide.wrapper.name,
      TEST_STYLE_NATIVE.oxide.wrapper.version,
      TEST_STYLE_NATIVE.oxide.binding.name,
      TEST_STYLE_NATIVE.oxide.binding.version,
    ),
    writeWrapper(
      TEST_STYLE_NATIVE.lightningcss.wrapper.name,
      TEST_STYLE_NATIVE.lightningcss.wrapper.version,
      TEST_STYLE_NATIVE.lightningcss.binding.name,
      TEST_STYLE_NATIVE.lightningcss.binding.version,
    ),
  ]);
  if (!options.declarationPackages?.some((row) => row.name === "@kobalte/core")) {
    await mkdir(join(packageRoot("@kobalte/core"), "dist/button"), { recursive: true });
    await writeFile(
      join(packageRoot("@kobalte/core"), "dist/button/index.jsx"),
      TEST_KOBALTE_RUNTIME,
    );
  }
  const dependencies = Object.fromEntries(required.map((row) => [row.name, row.version]));
  const manifest = {
    name: "karst-installed-checker-test",
    version: "0.0.0",
    dependencies,
  };
  const declarationNames = new Set(options.declarationPackages?.map((row) => row.name) ?? []);
  const lockedNames = new Set(required.map((row) => row.name));
  const browserLockEdges = (name: string) => {
    // Every release's `karst/reactive-data` build imports Solid and the Router, which it declares.
    // The release declares tsrs.
    if (name === "karst")
      return {
        ...karstLockEdges,
        dependencies: {
          ...karstLockEdges?.dependencies,
          ...TEST_KARST_REACTIVE_DATA_EDGES.dependencies,
          tsrs: INSTALLED_TSRS_VERSION,
        },
        peerDependencies: {
          ...karstLockEdges?.peerDependencies,
          ...TEST_KARST_REACTIVE_DATA_EDGES.peerDependencies,
        },
      };
    const row = browserPackageByName.get(name);
    if (row === undefined) return undefined;
    // A declaration package is copied for its declarations; its lock row names only the
    // dependencies this fixture installs, as the lockfile has no entry for the others.
    const dependencies =
      declarationNames.has(name) && row.dependencies !== undefined
        ? Object.fromEntries(
            Object.entries(row.dependencies).filter(([dependency]) => lockedNames.has(dependency)),
          )
        : row.dependencies;
    return {
      ...(dependencies === undefined ? {} : { dependencies }),
      ...(row.peerDependencies === undefined ? {} : { peerDependencies: row.peerDependencies }),
    };
  };
  await writeFile(join(root, "package.json"), JSON.stringify(manifest));
  await writeFile(
    join(root, "package-lock.json"),
    JSON.stringify({
      name: manifest.name,
      version: manifest.version,
      lockfileVersion: 3,
      packages: Object.fromEntries([
        ["", { name: manifest.name, version: manifest.version, dependencies }],
        ...required.map((row) => [
          `node_modules/${row.name}`,
          {
            name: row.name,
            version: row.version,
            integrity: row.integrity,
            ...(browserLockEdges(row.name) ??
              (row.name === TEST_STYLE_NATIVE.oxide.wrapper.name
                ? {
                    dependencies: {
                      [TEST_STYLE_NATIVE.oxide.binding.name]:
                        TEST_STYLE_NATIVE.oxide.binding.version,
                    },
                  }
                : row.name === TEST_STYLE_NATIVE.lightningcss.wrapper.name
                  ? {
                      dependencies: {
                        [TEST_STYLE_NATIVE.lightningcss.binding.name]:
                          TEST_STYLE_NATIVE.lightningcss.binding.version,
                      },
                    }
                  : {})),
          },
        ]),
        [
          "node_modules/tsrs",
          {
            name: "tsrs",
            version: INSTALLED_TSRS_VERSION,
            integrity: "sha512-test-tsrs",
            optionalDependencies: { [TEST_TSRS_PLATFORM_PACKAGE]: INSTALLED_TSRS_VERSION },
          },
        ],
        [
          `node_modules/${TEST_TSRS_PLATFORM_PACKAGE}`,
          {
            name: TEST_TSRS_PLATFORM_PACKAGE,
            version: INSTALLED_TSRS_VERSION,
            integrity: `sha512-test-${TEST_TSRS_PLATFORM_PACKAGE}`,
            optional: true,
          },
        ],
      ]),
    }),
  );
  return testProjectDependencies(root);
}

/** The `karst` package a test service runs: the prepared project-service runtime fixture. */
export const TEST_RUNTIME_PACKAGE_ROOT = PROJECT_SERVICE_RUNTIME_FIXTURE;

/**
 * The runtime fixture ships no library partition: a test start takes one from the partition store
 * (`library-partition-test-store.ts`), which compiles each distinct installed tree once.
 */
export const TEST_LIBRARY_PARTITION_STORE = pathToFileURL(
  join(dirname(FIXTURE_SOURCE), "library-partition-test-store.ts"),
).href;

/** The runtime fixture as the installed `karst` of a dependency state. */
export function testRuntimeAuthority(
  dependencies: Pick<ProjectDependencies, "identity">,
): InstalledKarstRuntimeAuthority {
  return Object.freeze({
    installedGraphIdentity: ecosystemGraphIdentity(dependencies.identity, []),
    packageRoot: PROJECT_SERVICE_RUNTIME_FIXTURE,
    libraryPartitionStore: TEST_LIBRARY_PARTITION_STORE,
  });
}

/** The runtime fixture with no dependency state, for tests that read only its frozen files. */
export const TEST_INSTALLED_RUNTIME_AUTHORITY: InstalledKarstRuntimeAuthority = Object.freeze({
  installedGraphIdentity: `b3:${"0".repeat(32)}`,
  packageRoot: PROJECT_SERVICE_RUNTIME_FIXTURE,
});

export const TEST_NODE_PROJECT_SERVICE_DEPENDENCIES = Object.freeze({
  installedRuntimePackageRoot: PROJECT_SERVICE_RUNTIME_FIXTURE,
  installedLibraryPartitionStore: TEST_LIBRARY_PARTITION_STORE,
  serverHostChildEntryPath: join(
    PROJECT_SERVICE_RUNTIME_FIXTURE,
    "dist/project-service-host-child.js",
  ),
  pgliteWorkerEntryPath: join(PROJECT_SERVICE_RUNTIME_FIXTURE, "dist/pglite-worker.js"),
  localProcessReadinessTimeoutMs: 30_000,
});

/**
 * A checker acquisition's dependency state and file-pages bit for a fixture installation:
 * `installedTypeCheckerAuthority(...testCheckerInputs(dependencies), dialect, checker)`.
 */
export function testCheckerInputs(
  dependencies: ProjectDependencies,
  fileRoutes = false,
): readonly [ProjectDependencies, boolean] {
  return [dependencies, fileRoutes] as const;
}
