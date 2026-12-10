// oxlint-disable-next-line typescript/triple-slash-reference -- ambient module declarations must reach programs that compile this source from another package
/// <reference path="../compiler-modules.d.ts" />

import type { PluginItem } from "@babel/core";

type CompilerModuleExport = PluginItem | Readonly<{ default: PluginItem }>;

/** Normalize the two CJS default shapes produced by native ESM and bundled loading. */
export function compilerModuleDefault(module: CompilerModuleExport): PluginItem {
  if (
    typeof module === "object" &&
    module !== null &&
    !Array.isArray(module) &&
    "default" in module
  ) {
    return module.default;
  }
  return module;
}
