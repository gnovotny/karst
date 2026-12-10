import type { BuildOptions, Plugin } from "esbuild";
import type { CompilerOptions } from "@typescript/typescript6";

export function declarationCompilerOptions(): CompilerOptions;

/** The browser executables' aliases (platform, crypto, Pi library) and just-bash's network layer left out. */
export function browserPlatformAliasPlugin(): Plugin;

/** Bundles the census's production entries into `<staging>/dist`; returns the merged metafile. */
export function buildExecutables(
  staging: string,
  census: unknown,
  commit: string,
  extraDefines?: Readonly<Record<string, string>>,
  extraPlugins?: readonly Plugin[],
): Promise<{
  readonly inputs: BundleInputs["inputs"];
  readonly outputs: Readonly<Record<string, { readonly entryPoint?: string }>>;
}>;

/** just-bash's packages the release leaves out, each a module that throws naming it; `unshipped` maps a package to its use. */
export function justBashUnshippedPlugin(unshipped?: Readonly<Record<string, string>>): Plugin;

type BundleInputs = {
  readonly inputs: Readonly<
    Record<
      string,
      { readonly imports?: readonly { readonly path: string; readonly kind: string }[] }
    >
  >;
};

/** `patches/typescript@6.0.3.patch`'s scanner line: a compiler without it hangs on `/** a-*\/`. */
export const PATCHED_JSDOC_SCANNER_LOOP: string;
export const NODE_ESM_REQUIRE_BANNER: string;
export const NODE_EXECUTABLE_CONDITIONS: readonly string[];
export function exactExternalPlugin(census: unknown): Plugin;
export function assertBrowserPlatformBundled(metafile: BundleInputs): void;

/** Refuses an entry that reaches an auth package other than by the dynamic import in `project-auth-module.ts`. */
export function assertAuthLoadedLazily(
  metafile: BundleInputs & {
    readonly outputs: Readonly<Record<string, { readonly entryPoint?: string }>>;
  },
): void;

/** Refuses a build whose inputs hold an auth package. */
export function assertNoAuthPackages(owner: string, metafile: BundleInputs): void;

/** Ships a throwing `@opentelemetry/api` to `@better-auth/core`, which keeps its no-op tracer. */
export function betterAuthNoTracerPlugin(): Plugin;

export function emitDeclarationTexts(
  roots: readonly string[],
  checkState?: string,
): Promise<{
  readonly declarations: ReadonlyMap<string, string>;
  readonly inputs: readonly string[];
}>;

export function catalogDeclarationFiles(input: {
  readonly entry: string;
  readonly row: ProjectExportRow & {
    readonly declarations: string;
    readonly runtimeExports: readonly string[];
    readonly typeExports: readonly string[];
    readonly declarationOnlyExports?: readonly string[];
  };
  readonly declarations: ReadonlyMap<string, string>;
  readonly options: CompilerOptions;
  readonly sourceRoot?: string;
}): {
  readonly files: ReadonlyMap<string, string>;
  readonly references: readonly string[];
};

export function catalogDeclarationGraph(
  input: Parameters<typeof catalogDeclarationFiles>[0] & {
    readonly row: Parameters<typeof catalogDeclarationFiles>[0]["row"] & {
      readonly emittedPackageReferences: readonly string[];
    };
  },
): ReturnType<typeof catalogDeclarationFiles>;

interface ProjectExportRow {
  readonly specifier: string;
  readonly platform?: string;
  readonly output?: string;
  readonly server?: { readonly output?: string; readonly runtimeExports?: readonly string[] };
}

interface ProjectExportCensus {
  readonly projectExports: readonly ProjectExportRow[];
}

interface ExportMetafile {
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly outputs: Readonly<
    Record<
      string,
      {
        readonly imports: readonly {
          readonly path: string;
          readonly kind?: string;
          readonly external?: boolean;
        }[];
        readonly exports: readonly string[];
      }
    >
  >;
}

export function projectExportEntry(specifier: string): Promise<string>;

export function projectExportBuildOptions(
  census: ProjectExportCensus,
  row: ProjectExportRow,
  source: string,
  outfile: string,
  variant?: "node" | "browser",
): BuildOptions & { readonly metafile: true };

export function projectExportServerBuildOptions(
  census: ProjectExportCensus,
  row: ProjectExportRow & { readonly server: { readonly path: string; readonly output: string } },
  outfile: string,
  variant?: "node" | "browser",
): BuildOptions & { readonly metafile: true };

/** The Node release's Lucide assets directory, relative to the package root. */
export const LUCIDE_ASSETS_DIR: string;

/** Writes `core.mjs`, `icons.bin`, `generate.mjs` and `read.mjs` under `<staging>/frozen/lucide`. */
export function buildLucideAssets(
  staging: string,
  census?: unknown,
  cache?: unknown,
): Promise<void>;

export function assertProjectExportServerVariant(
  row: ProjectExportRow & {
    readonly runtimeExports: readonly string[];
    readonly server?: { readonly runtimeExports?: readonly string[] };
  },
  metafile: ExportMetafile,
): void;

export function createDistManifest(
  census: object,
  commit: string,
  files: readonly string[],
): { readonly exports: Readonly<Record<string, Readonly<Record<string, string>>>> };

export function assertProjectExportSelfReferences(
  census: ProjectExportCensus,
  row: ProjectExportRow,
  metafile: ExportMetafile,
): string[];

export function assertRuntimeExportRoster(
  specifier: string,
  expected: readonly string[],
  actual: readonly string[],
): void;

export function commentBrowserExecutableShebangs(
  staging: string,
  census?: { readonly productionEntries: readonly { readonly output: string }[] },
): Promise<void>;
