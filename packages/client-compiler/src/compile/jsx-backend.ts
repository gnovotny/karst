import { transformAsync, type PluginItem } from "@babel/core";
import typescriptPresetModule from "@babel/preset-typescript";
import jsxPluginModule from "@solidjs/babel-plugin";

import { JSX_BACKEND_OPTIONS, ClientCompileError } from "./contracts";
import { compilerModuleDefault } from "./compiler-module";

const jsxPlugin = compilerModuleDefault(jsxPluginModule);
const typescriptPreset = compilerModuleDefault(typescriptPresetModule);

// Babel caches a plugin or preset instance by the identity of its `plugins` or `presets` array, so
// every transform passes one of these shared arrays and each is instantiated once per process.

/** The Solid JSX backend for each target. */
export const JSX_BACKEND_PLUGINS: Readonly<Record<"dom" | "ssr", PluginItem[]>> = {
  dom: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS, generate: "dom" }]],
  ssr: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS, generate: "ssr" }]],
};

/** TypeScript stripping for TSX sources. */
export const TSX_PRESETS: PluginItem[] = [[typescriptPreset, { isTSX: true, allExtensions: true }]];

/** TypeScript stripping that keeps `declare` class fields. */
export const TSX_DECLARE_FIELDS_PRESETS: PluginItem[] = [
  [typescriptPreset, { isTSX: true, allExtensions: true, allowDeclareFields: true }],
];

/** TypeScript stripping that removes only type-only imports. */
export const TSX_TYPE_IMPORTS_PRESETS: PluginItem[] = [
  [typescriptPreset, { isTSX: true, allExtensions: true, onlyRemoveTypeImports: true }],
];

/** Shared Solid JSX backend transform for one source file. */
export async function jsxBackendTransform(
  source: string,
  filename: string,
  slot = "<ecosystem>",
): Promise<string> {
  return nativeUiBackendTransform(source, filename, "dom", slot);
}

/**
 * Native UI code generation for one already selected projection. This function
 * does not infer placement or resolve dependencies from the ambient checkout.
 * The caller must admit emitted closure and occurrence evidence before publication.
 */
export async function nativeUiBackendTransform(
  source: string,
  filename: string,
  target: "dom" | "ssr",
  slot = "<ui-projection>",
): Promise<string> {
  const out = await transformNativeUiSource(source, filename, target);
  if (out?.code == null)
    throw new ClientCompileError(slot, "jsx", `jsx backend produced no code for ${filename}`);
  return out.code;
}

function transformNativeUiSource(source: string, filename: string, target: "dom" | "ssr") {
  return transformAsync(source, {
    filename,
    babelrc: false,
    configFile: false,
    presets: TSX_PRESETS,
    plugins: JSX_BACKEND_PLUGINS[target],
  });
}
