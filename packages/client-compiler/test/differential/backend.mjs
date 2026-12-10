// Both arms import the same JSX_BACKEND_OPTIONS constant. optionsEqual is a
// regression guard against re-introducing babel-preset-solid on one side,
// not a measurement of two independent toolchains.
import { createRequire } from "node:module";
import { tsImport } from "tsx/esm/api";

import { PKG } from "./paths.mjs";

const require = createRequire(import.meta.url);

export async function loadBackendOptions() {
  const mod = await tsImport("../../src/compile/contracts.ts", import.meta.url);
  return { ...mod.JSX_BACKEND_OPTIONS };
}

export function backendPluginVersion() {
  const pkg = require(
    require.resolve("@solidjs/babel-plugin/package.json", {
      paths: [PKG],
    }),
  );
  return pkg.version;
}

export function backendReport(stockOptions, clientOptions) {
  const version = backendPluginVersion();
  const optionsEqual = JSON.stringify(stockOptions) === JSON.stringify(clientOptions);
  return {
    version,
    optionsEqual,
    options: stockOptions,
  };
}
