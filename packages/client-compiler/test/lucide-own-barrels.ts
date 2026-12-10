/**
 * Lucide's own barrels, derived from its installed source and not from extraction or `icons.bin`:
 * the independent answer to what the generated barrels must export.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";

export const LUCIDE_PACKAGE_ROOT = realpathSync(
  fileURLToPath(new URL("../../catalog/node_modules/@lucide/solid", import.meta.url)),
);
export const LUCIDE_SOURCE = `${LUCIDE_PACKAGE_ROOT}/dist/source`;

export async function evaluateModule(bytes: Uint8Array): Promise<Record<string, any>> {
  return import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(bytes).toString("base64")}`
  );
}

export type LucideOwnBarrels = { root: Record<string, any>; index: Record<string, any> };
let ownBarrels: Promise<LucideOwnBarrels> | undefined;
export const lucideOwnBarrels = (): Promise<LucideOwnBarrels> => (ownBarrels ??= buildOwnBarrels());

/** Lucide's source graph evaluated with a stand-in core, so each export shows the data it renders. */
async function buildOwnBarrels(): Promise<LucideOwnBarrels> {
  const standIn: Plugin = {
    name: "lucide-core-stand-in",
    setup(api) {
      api.onLoad({ filter: /[\\/]Icon\.jsx$/ }, () => ({
        loader: "js",
        contents: "export default (props) => props;",
      }));
      api.onLoad({ filter: /[\\/]context\.jsx$/ }, () => ({
        loader: "js",
        contents:
          'export const LucideContext = "context"; export const LucideProvider = "provider";',
      }));
    },
  };
  const built = await build({
    stdin: {
      contents: `export * as root from ${JSON.stringify(`${LUCIDE_SOURCE}/lucide-solid.jsx`)};
        export * as index from ${JSON.stringify(`${LUCIDE_SOURCE}/icons/index.jsx`)};`,
      resolveDir: LUCIDE_SOURCE,
      loader: "js",
    },
    bundle: true,
    format: "esm",
    platform: "neutral",
    loader: { ".jsx": "jsx" },
    jsx: "transform",
    jsxFactory: "karstJsx",
    banner: { js: "const karstJsx = (component, props) => component(props);" },
    plugins: [standIn],
    write: false,
    logLevel: "silent",
  });
  return (await evaluateModule(built.outputFiles[0]!.contents)) as never;
}
