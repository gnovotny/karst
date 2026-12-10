import type { BuildResult } from "esbuild";

export declare const browserShellBuildOptions: Readonly<{
  bundle: true;
  platform: "browser";
  format: "esm";
  target: "es2022";
  minify: true;
  metafile: true;
}>;

export declare const FORBIDDEN_RUNTIME_INPUTS: readonly string[];
export declare const FORBIDDEN_EMITTED_TEXT: readonly string[];
export declare const FORBIDDEN_EMITTED_IDENTIFIERS: readonly string[];
export declare const PROJECT_BROWSER_REQUIRED_INPUTS: readonly string[];

export declare function assertSolidOnlyCensus(
  result: BuildResult,
  emittedText: string,
  label: string,
): void;

export declare function buildBundle(): Promise<BuildResult>;

export declare function buildBootGuard(): Promise<BuildResult>;

export declare function assertProjectBrowserCensus(
  result: BuildResult,
  emittedText: string,
  label?: string,
): void;

export declare const UI_STYLESHEET: string;
export declare const SANS_FONT_PACKAGE: Readonly<{
  name: "@fontsource-variable/dm-sans";
  family: "DM Sans Variable";
}>;
export declare const SANS_FONT_EXPORT: Readonly<{
  directory: "sans-font";
  stylesheet: "dm-sans.css";
  license: "OFL.txt";
}>;
export declare function sansFontPackageRoot(): string;
export declare function solidSourcePlugin(): import("esbuild").Plugin;

export declare function buildHelmHighlighterBundle(): Promise<
  Readonly<{
    result: BuildResult;
    bytes: Uint8Array;
  }>
>;

export declare const PROJECTION_GRAPH_EXPORTS: readonly ["Graph"];

export declare function buildProjectionGraphBundle(): Promise<
  Readonly<{
    result: BuildResult;
    bytes: Uint8Array;
  }>
>;

export declare const PROGRAM_RUNTIME_EXPORTS: readonly ["mountProgramClient"];
export declare const PROGRAM_RUNTIME_REQUIRED_INPUTS: readonly string[];

export declare function assertProgramRuntimeCensus(
  result: BuildResult,
  emittedText: string,
  label?: string,
): void;

export declare function buildProgramRuntimeBundle(): Promise<
  Readonly<{
    result: BuildResult;
    bytes: Uint8Array;
  }>
>;

export declare function buildProjectBrowserBundle(
  options?: Readonly<{
    assetsDirectory?: string;
    manifestPath?: string;
  }>,
): Promise<
  Readonly<{
    result: BuildResult;
    highlighter: BuildResult;
    graph: BuildResult;
    programRuntime: BuildResult;
    manifest: Readonly<Record<string, unknown>>;
  }>
>;
