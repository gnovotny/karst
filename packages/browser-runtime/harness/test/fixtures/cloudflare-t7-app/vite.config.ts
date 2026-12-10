import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { PageFileSystemRouter, type ModuleRef, type RouteManifestEntry } from "filesystem-routing";
import { fileRoutes } from "filesystem-routing/vite";
import { fileURLToPath } from "node:url";
import { defineConfig, isRunnableDevEnvironment, type Plugin, type PluginOption, type ViteBuilder } from "vite";
import { commitModes } from "./karst/commit-modes";
import { lucideImports } from "./karst/lucide-imports";
import { karstDependencies } from "./karst/karst-dependencies";

// The pinned Solid dev endpoint loads its function module before its instrumented handler.
// Install the database first on that route too; the SSR runner owns module caching.
function databaseBeforeFunctions(): Plugin {
  return { name: "export-database-before-functions", configureServer(server) {
    server.middlewares.use(async (request, _response, next) => {
      try {
        if (request.url?.startsWith("/_server/")) {
          const ssr = server.environments.ssr;
          if (!isRunnableDevEnvironment(ssr)) throw new Error("The export requires a runnable SSR environment");
          await ssr.runner.import("/karst/db.server.ts");
        }
        next();
      } catch (error) { next(error); }
    });
  } };
}

// `--mode cloudflare` builds one Cloudflare Worker (README, Cloudflare). Its Vite plugin is
// installed on demand, and only that mode loads it.
async function cloudflareWorker(): Promise<PluginOption> {
  const name = "@cloudflare/vite-plugin";
  try {
    const { cloudflare } = (await import(name)) as { cloudflare(options: object): PluginOption };
    return cloudflare({ viteEnvironment: { name: "ssr" } });
  } catch (error) {
    if (!String((error as Error).message).includes(`'${name}'`)) throw error;
    throw new Error(`KST_CLOUDFLARE_VITE_PLUGIN_MISSING: the Cloudflare build needs ${name}; install it with \`pnpm add --save-dev --save-exact @cloudflare/vite-plugin@1.68.0 wrangler@4.157.0\``, { cause: error });
  }
}

const ROUTE_DIRECTORY = fileURLToPath(new URL("./src/routes", import.meta.url));

/** Pages only; HTTP method exports are served by karst/middleware.ts. One pick list per file. */
class OneInstancePageRouter extends PageFileSystemRouter {
  toRoute(src: string): RouteManifestEntry | undefined {
    const route = super.toRoute(src);
    if (route === undefined || route.page !== true || route.$component === undefined) return undefined;
    const component = route.$component as ModuleRef;
    const pick = [...new Set([...component.pick, ...(route.$$route === undefined ? [] : ["route"])])].sort();
    return { path: route.path, page: true, $component: { src, pick }, $$route: route.$$route === undefined ? undefined : { src, pick } };
  }
}

const ROUTE_MODULE = "\0karst-route-module:";
function isRouteModule(path: string): boolean {
  return path.startsWith(`${ROUTE_DIRECTORY}/`) && /\.(?:ts|tsx)$/.test(path);
}

/**
 * The server resolves a route file's pick ids to the whole module. A picked `$css` is a synthetic
 * name for the file's stylesheet imports; the browser module exports it as `undefined` so the
 * `route` reference, a named import, resolves.
 */
function oneInstancePerRouteFile(): Plugin[] {
  return [{
    name: "export-route-module-instances",
    enforce: "pre",
    resolveId(source) {
      if (this.environment.config.consumer !== "server") return undefined;
      const [path, query] = source.split("?");
      if (query === undefined || !isRouteModule(path!)) return undefined;
      const pick = new URLSearchParams(query).getAll("pick");
      return pick.length === 0 ? undefined : `${ROUTE_MODULE}${path}|${pick.join(",")}`;
    },
    load(id) {
      if (!id.startsWith(ROUTE_MODULE)) return undefined;
      const [path, names] = id.slice(ROUTE_MODULE.length).split("|");
      const picked = names!.split(",");
      const exported = picked.filter((name) => name !== "$css");
      return `export { ${exported.join(", ")} } from ${JSON.stringify(path)};\n` +
        (picked.includes("$css") ? "export const $css = undefined;\n" : "");
    },
  }, {
    name: "export-route-module-css-binding",
    enforce: "post",
    transform(code, id) {
      if (this.environment.config.consumer === "server") return undefined;
      const [path, query] = id.split("?");
      if (query === undefined || !isRouteModule(path!) || !new URLSearchParams(query).getAll("pick").includes("$css")) return undefined;
      return { code: `${code}\nexport const $css = undefined;\n`, map: null };
    },
  }];
}

const pages = new OneInstancePageRouter({ dir: ROUTE_DIRECTORY, extensions: ["ts", "tsx"], httpMethods: true });

export default defineConfig(async ({ mode }) => {
  const cloudflare = mode === "cloudflare";
  return {
    plugins: [lucideImports(), karstDependencies(), ...(cloudflare ? [] : [databaseBeforeFunctions()]), solid({ start: { app: "./karst/app.tsx", serverSetup: cloudflare ? "./karst/db.cloudflare.ts" : "./karst/db.server.ts", middleware: "./karst/middleware.ts", nodeServer: !cloudflare }, ssr: true, serverFunctions: { serverSetup: "./karst/server-config.ts" }, extensions: [".tsx"] }), commitModes(cloudflare), fileRoutes({ codeSplitting: false, routers: { client: pages, ssr: pages } }), ...oneInstancePerRouteFile(), tailwindcss(), ...(cloudflare ? [await cloudflareWorker()] : [])],
    resolve: {
      // The exported project owns its database schema.
      alias: [{
        find: /^karst\/db\/schema$/,
        replacement: fileURLToPath(new URL("./db/schema.ts", import.meta.url)),
      }, ...(cloudflare ? [{
        // The Worker's request scope comes from its database binding.
        find: /^karst\/db\/sqlite$/,
        replacement: fileURLToPath(new URL("./karst/db.cloudflare.ts", import.meta.url)),
      }] : [])],
    },
    // Dev pre-bundles the karst entries the source imports at startup, so a page first loads
    // them bundled rather than finding one late and reloading. Add an entry the source starts to import.
    optimizeDeps: { include: ["karst/catalog", "karst/chat", "karst/db"] },
    server: { port: 3000 },
    envPrefix: "PUBLIC_",
    build: {
      target: "esnext",
      assetsInlineLimit: 0,
    },
    // Each environment builds once; otherwise the client builds twice.
    ...(cloudflare ? { builder: { async buildApp(builder: ViteBuilder) {
      for (const environment of Object.values(builder.environments))
        if (!environment.isBuilt) await builder.build(environment);
    } } } : {}),
  };
});
