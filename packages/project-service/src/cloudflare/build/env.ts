/**
 * The tab build's `import.meta.env` and `process.env` replacements, as `vite build --mode cloudflare`
 * defines them for the export (`envPrefix: "PUBLIC_"`): Vite 8.1's define plugin (`vite:define`) on
 * the client, `@cloudflare/vite-plugin` 1.68.0's `getProcessEnvReplacements` on the Worker. The
 * `PUBLIC_` values are the ones the preview serves (`DeployBuildFactsV1.publicEnvironment`); the
 * export carries no `.env`.
 */

const MODE = "cloudflare";

/**
 * The build's defines: `process.env` as Vite's client build or the Cloudflare plugin's Worker
 * (`nodejs_compat` keeps `process.env` but its `NODE_ENV`), and `import.meta.env` as a whole
 * object (an unknown key reads `undefined`) and key by key.
 */
export function buildDefines(
  env: Readonly<Record<string, string>>,
  target: "client" | "server",
  nodejsCompat: boolean,
): Record<string, string> {
  const nodeEnv = JSON.stringify("production");
  const keepProcessEnv = target === "server" && nodejsCompat;
  const defines: Record<string, string> = {
    ...(keepProcessEnv
      ? {}
      : { "process.env": "{}", "global.process.env": "{}", "globalThis.process.env": "{}" }),
    "process.env.NODE_ENV": nodeEnv,
    "global.process.env.NODE_ENV": nodeEnv,
    "globalThis.process.env.NODE_ENV": nodeEnv,
    "import.meta.hot": "undefined",
  };
  const meta: Record<string, string | boolean> = {
    ...env,
    BASE_URL: "/",
    MODE,
    DEV: false,
    PROD: true,
    SSR: target === "server",
  };
  for (const [key, value] of Object.entries(meta))
    defines[`import.meta.env.${key}`] = JSON.stringify(value);
  // Vite's `serializeDefine` writes the object's keys sorted.
  defines["import.meta.env"] = JSON.stringify(
    Object.fromEntries(Object.entries(meta).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
  return defines;
}
