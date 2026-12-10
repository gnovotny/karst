import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildOptions, Plugin } from "esbuild";
import { solidBuildTokensPlugin } from "../../karst/scripts/solid-build-tokens.mjs";

const KERNEL = fileURLToPath(new URL("../../solid-kernel/", import.meta.url));
const KERNEL_EXPORTS: Readonly<Record<string, string>> = JSON.parse(
  readFileSync(join(KERNEL, "package.json"), "utf8"),
).exports;

/**
 * `@solidjs/web` on the server is the kernel's copy of its server renderer, as in the worker's
 * Solid runtime build; the copy's dependencies resolve from the installed `@solidjs/web`.
 */
function kernelWebServer(): Plugin {
  const server = join(KERNEL, "web/server.js");
  const webRoot = dirname(dirname(createRequire(import.meta.url).resolve("@solidjs/web")));
  return {
    name: "kernel-web-server",
    setup(api) {
      api.onResolve({ filter: /^@solidjs\/web$/ }, () => ({ path: server }));
      api.onResolve({ filter: /^seroval(?:-plugins)?(?:\/.*)?$/ }, (args) =>
        args.importer === server
          ? api.resolve(args.path, { kind: args.kind, resolveDir: webRoot })
          : undefined,
      );
    },
  };
}

/**
 * Production esbuild options that resolve every fork specifier from source. Aliases derive from
 * the kernel's package `exports` (exact keys, so `solid-js/internal` never prefix-maps onto the
 * `solid-js` entry); `server` points bare `solid-js` at Solid's server entry and `@solidjs/web` at
 * the kernel's server renderer copy.
 */
export function solidForkEsbuild(
  side: "client" | "server",
): Required<Pick<BuildOptions, "alias" | "define" | "plugins">> {
  const alias: Record<string, string> = {
    "@solidjs/signals": join(KERNEL, "signals/src/index.ts"),
    "@solidjs/signals/attribution": join(KERNEL, "signals/src/attribution.ts"),
  };
  for (const [key, target] of Object.entries(KERNEL_EXPORTS)) {
    alias[key === "." ? "solid-js" : `solid-js/${key.slice(2)}`] = join(KERNEL, target);
  }
  if (side === "server") alias["solid-js"] = alias["solid-js/server"]!;
  return {
    alias,
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    plugins:
      side === "server"
        ? [solidBuildTokensPlugin(false), kernelWebServer()]
        : [solidBuildTokensPlugin(false)],
  };
}
