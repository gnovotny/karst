// Upstream Solid's rollup string tokens. Unreplaced, each is a truthy string: a build with
// `__DEV__: false` then runs dev/observe branches against an undefined `DEV`/`OBSERVE`, and since
// rc.11 both solid-js entries install the dev console footer at import and crash. Every esbuild
// build that compiles `@karst/solid-kernel` source (or its transpiled runtime) uses this plugin
// with the same value it defines for `__DEV__`. Upgrade notes: docs/guides/solid-upgrade.md.
import { readFile } from "node:fs/promises";

export const SOLID_BUILD_TOKENS = Object.freeze(['"_SOLID_DEV_"', '"_SOLID_OBSERVE_"']);

/** Exact double-quoted tokens to the boolean literal; observe follows dev. */
export function replaceSolidBuildTokens(source, dev) {
  let out = source;
  for (const token of SOLID_BUILD_TOKENS) out = out.replaceAll(token, dev ? "true" : "false");
  return out;
}

/** Kernel `.ts`/`.js` files only; other plugins' loaders keep precedence when listed first. */
export function solidBuildTokensPlugin(dev) {
  return {
    name: "solid-build-tokens",
    setup(api) {
      api.onLoad({ filter: /[\\/]solid-kernel[\\/].*\.[cm]?[jt]s$/ }, async (args) => {
        const source = await readFile(args.path, "utf8");
        if (!SOLID_BUILD_TOKENS.some((token) => source.includes(token))) return undefined;
        return {
          loader: /\.[cm]?ts$/.test(args.path) ? "ts" : "js",
          contents: replaceSolidBuildTokens(source, dev),
        };
      });
    },
  };
}
