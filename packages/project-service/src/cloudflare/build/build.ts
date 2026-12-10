/**
 * The tab build ([Deploy](docs/specs/browser-runtime.md#deploy)): the exported SQLite app's
 * Cloudflare Worker, built without Vite from the exporter's tree and the accepted revision's facts,
 * as `vite build --mode cloudflare` builds it. Client: the generated start entry, each project
 * module through the export's Lucide transform, the `"use server"` pass on the revision's server
 * modules and Solid's JSX transform, each project and package module's named `karst/catalog`
 * imports onto the catalog chunks that define them (`catalog-imports.ts`; the export's Vite build
 * keeps the barrel), the revision's file pages, Vite's `import.meta.env` and `process.env` defines
 * over the preview's `PUBLIC_` values, the accepted stylesheet the preview serves (its asset URLs
 * served from the build) beside every other imported stylesheet (its relative `url()` files
 * emitted, then Vite's minify), the Vite-shaped manifest whose entry the handler finds by its key,
 * and the server-function client stamped with the build id. Worker: the
 * tree's `karst/worker.ts` with the generated handler, the export's commit-modes transform (its
 * KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE refusal included), and the configuration of
 * `wrangler.jsonc`. Not built: per-chunk CSS, pick-exports, source maps, the client-mode
 * `index.html` prerender (the Worker renders the same shell).
 */
// oxlint-disable typescript/no-explicit-any -- Babel's AST comes from the caller's @babel/core
import type { BrowserBundlerProvider } from "@karst/browser-runtime/providers";
import { joinPath, readText, type FileStore } from "@karst/dependencies/files";

import { CloudflareDeployError } from "../deploy-error.js";
import type { CloudflareBuildFileV1, CloudflareWorkerBuildV1 } from "../worker-build.js";
import { graphPlugin, type BuildTarget, type LoadedModule, type RefusalSink } from "./bundle.js";
import { catalogImports } from "./catalog-imports.js";
import { mayHaveAssetUrls, relativeAssetUrlsPlugin } from "./asset-urls.js";
import { buildDefines } from "./env.js";
import type { DeployBuildFactsV1 } from "./facts.js";
import {
  fileRoutesModuleCode,
  pageRoutesOf,
  pickModuleCode,
  PICK_PREFIX,
  type ModuleExport,
} from "./file-routes.js";
import { buildFault, buildUnsupported, isBuildRefusal } from "./refusal.js";
import { serverFunctionsPlugin, type ServerFunctionRecord } from "./server-functions.js";
import { cssUrlPath, replaceCssUrls } from "./css.js";
import {
  CLIENT_RUNTIME_ID,
  clientRuntimeCode,
  documentShellCode,
  DOCUMENT_ID,
  entryClientCode,
  entryServerCode,
  ENTRY_CLIENT_ID,
  ENTRY_SERVER_ID,
  errorBoundaryCode,
  ERROR_BOUNDARY_ID,
  handlerModuleCode,
  HANDLER_ID,
  HANDLER_IMPL_ID,
  MANIFEST_ID,
  serverFunctionHandlerCode,
  serverSetupHandlerCode,
  SERVER_FUNCTION_HANDLER_ID,
  SERVER_FUNCTION_MANIFEST_ID,
} from "./start-modules.js";
import { exportServerTransforms, lucideImports } from "./tree-plugins.js";
import { readWorkerConfig } from "./wrangler-config.js";

/** The compilers the build runs: the image's in the guest, the installed ones in Node. */
export interface TabBuildTools {
  readonly build: BrowserBundlerProvider["build"];
  /** `@babel/core`'s `transformAsync` and `parseSync`. */
  readonly babel: {
    transformAsync(code: string, options: object): Promise<{ code?: string | null } | null>;
    parseSync(code: string, options: object): { program: unknown } | null;
  };
  /** `@solidjs/babel-plugin`. Babel sees no TypeScript: esbuild strips it first. */
  readonly solidJsx: unknown;
  /** lightningcss's `transform` with `options` (beside `filename` and `code`), as text: Vite's minify. */
  viteCss(css: string, options: Readonly<Record<string, unknown>>): string;
}

export interface TabBuildInput {
  /** The exporter's tree: path to bytes. */
  readonly tree: ReadonlyMap<string, Uint8Array>;
  /** Where the build reads the tree (at `root`) and its packages (the package view, or an install). */
  readonly files: FileStore;
  readonly root: string;
  readonly tools: TabBuildTools;
  /** The accepted revision's facts the tree was exported from. */
  readonly facts: DeployBuildFactsV1;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const PROJECT_SOURCE = /\.(?:[cm]?[jt]sx?)$/u;
const JSX_OPTIONS = {
  moduleName: "@solidjs/web",
  builtIns: [],
  wrapConditionals: true,
  contextToCustomElements: false,
  delegateEvents: true,
};
const SERVER_FUNCTIONS_RUNTIME = "@solidjs/web/server-functions";
/** Where the export holds the accepted stylesheet (`PORTABLE_EJECT_STYLESHEET_PATH`). */
const ACCEPTED_STYLESHEET = ".karst-export/accepted.css";
const STYLE_ASSET_URL = /\/__karst\/style\/[^/\s)'"]+\/([0-9a-f]+)/gu;

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function shortHash(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)))).slice(
    0,
    8,
  );
}

function randomHex(bytes: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** A TypeScript module as JavaScript, its JSX and directives kept (esbuild without bundling). */
export async function stripTypes(
  tools: Pick<TabBuildTools, "build">,
  source: string,
  path: string,
): Promise<string> {
  const result = await tools.build({
    stdin: { contents: source, loader: path.endsWith("x") ? "tsx" : "ts", sourcefile: path },
    bundle: false,
    write: false,
    format: "esm",
    target: "esnext",
    jsx: "preserve",
    charset: "utf8",
    legalComments: "inline",
    tsconfigRaw: {},
    logLevel: "silent",
  });
  return result.outputFiles![0]!.text;
}

/** The coded failure a commit-modes `this.error` message carries (`CODE: message`). */
function commitDirectiveRefusal(message: string, file: string): CloudflareDeployError {
  const [, code, text] = /^(KST_[A-Z_]+): ([\s\S]*)$/u.exec(message) ?? [];
  if (code === "KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE")
    return new CloudflareDeployError(code, "user", text!, {
      id: "remove-transaction-directive",
      params: {},
    });
  return new CloudflareDeployError(
    code ?? "KST_COMMIT_DIRECTIVE_INVALID",
    "user",
    text ?? message,
    {
      id: "fix-commit-directive",
      params: { file },
    },
  );
}

/** Vite's `import.meta.glob(pattern, { query: "?raw", import: "default", eager: true })`, the one form the export uses. */
const RAW_GLOB =
  /import\.meta\.glob\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*,\s*\{\s*query:\s*["']\?raw["'],\s*import:\s*["']default["'],\s*eager:\s*true,?\s*\}\s*\)/gu;

function globPattern(pattern: string): RegExp {
  const source = pattern
    .split("/")
    .map((segment) =>
      segment === "**"
        ? "(?:[^/]+/)*"
        : `${segment.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]*")}/`,
    )
    .join("");
  return new RegExp(`^${source.slice(0, -1)}$`, "u");
}

export async function buildCloudflareWorker(
  input: TabBuildInput,
): Promise<CloudflareWorkerBuildV1> {
  const { tree, files, root, tools, facts } = input;
  const read = (path: string) => tree.get(path);
  const text = (path: string) => {
    const bytes = read(path);
    return bytes === undefined ? undefined : decoder.decode(bytes);
  };
  const absolute = (path: string) => `${root}/${path}`;
  const relative = (path: string) =>
    path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;

  // The exporter writes these: one missing is Karst's fault.
  const wrangler = read("wrangler.jsonc");
  if (wrangler === undefined)
    throw buildFault("cloudflare-build", "the export has no wrangler.jsonc");
  const worker = readWorkerConfig(wrangler);
  const clientMode = !facts.ssr;
  for (const required of ["karst/app.tsx", "karst/worker.ts", "karst/db.cloudflare.ts"])
    if (!tree.has(required)) throw buildFault("cloudflare-build", `the export has no ${required}`);
  const app = absolute("karst/app.tsx");
  const middleware = tree.has("karst/middleware.ts") ? absolute("karst/middleware.ts") : undefined;
  const serverConfig = tree.has("karst/server-config.ts")
    ? absolute("karst/server-config.ts")
    : undefined;

  const sink: RefusalSink = {};
  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (sink.first !== undefined) throw sink.first;
      if (isBuildRefusal(error)) throw error;
      throw buildFault("cloudflare-build", (error as Error).message);
    }
  };
  // The export's own Vite transforms: commit modes and read grants (Worker), and Lucide's icon
  // imports (both).
  const serverTransforms = await exportServerTransforms(tools, text, commitDirectiveRefusal);
  // Without it, three icons imported from the `@lucide/solid` barrel cost a build 2.9 s more and
  // 400 KB more client JS (measured on a D1 export in Node): the barrel does not shake away.
  const lucideSource = text("karst/lucide-imports.ts");
  const lucide =
    lucideSource === undefined
      ? undefined
      : await run(() => lucideImports(tools, lucideSource, files, root));

  const exportsOf = (file: string): ModuleExport[] => {
    const parsed = tools.babel.parseSync(text(file)!, {
      babelrc: false,
      configFile: false,
      filename: absolute(file),
      sourceType: "module",
      parserOpts: { plugins: ["typescript", "jsx"] },
    }) as { program: { body: any[] } } | null;
    const found: ModuleExport[] = [];
    for (const statement of parsed?.program.body ?? []) {
      if (statement.type === "ExportDefaultDeclaration")
        found.push({ name: "default", local: false });
      if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
      const declaration = statement.declaration;
      if (declaration?.id?.name !== undefined && !declaration.declare)
        found.push({ name: declaration.id.name, local: true });
      for (const row of declaration?.declarations ?? [])
        if (row.id.type === "Identifier") found.push({ name: row.id.name, local: true });
      for (const specifier of statement.specifiers ?? []) {
        if (specifier.exportKind === "type") continue;
        const name = specifier.exported.name ?? specifier.exported.value;
        found.push({ name, local: (specifier.local?.name ?? name) === name });
      }
    }
    return found;
  };
  const routes = facts.pages === undefined ? undefined : pageRoutesOf(facts.pages, exportsOf);
  const env = facts.publicEnvironment;
  const serverModules = new Set(facts.serverModules);
  const nodejsCompat = worker.compatibilityFlags.includes("nodejs_compat");

  const buildId = randomHex(8);
  const secret = randomHex(32);
  const registry: ServerFunctionRecord[] = [];
  const hashes = new Map<string, Promise<string>>();
  const moduleHash = (path: string) => {
    let pending = hashes.get(path);
    if (pending === undefined) hashes.set(path, (pending = shortHash(path)));
    return pending;
  };

  const compile = async (
    source: string,
    path: string,
    target: BuildTarget,
    project: boolean,
  ): Promise<string> => {
    const tree = relative(path);
    const typescript = /\.tsx?$/u.test(path);
    const jsx = /\.[jt]sx$/u.test(path);
    const plugins: unknown[] = [];
    let refusal: CloudflareDeployError | undefined;
    // Solid's Vite plugin imports a relative JSX asset URL (`transformAssetUrls`); this build does not.
    if (jsx && mayHaveAssetUrls(source))
      plugins.push(
        relativeAssetUrlsPlugin(
          (site, url) =>
            (refusal = buildUnsupported(
              tree,
              `relative asset URL in ${site}`,
              `"${url}" is imported by Solid's Vite plugin, which this build does not run; import the file and use its URL, or serve it from public/ at a root URL`,
            )),
        ),
      );
    if (project && serverModules.has(tree)) {
      const hash = await moduleHash(tree);
      plugins.push(
        serverFunctionsPlugin(
          target,
          tree,
          hash,
          (detail) => (refusal = buildUnsupported(tree, "server function capture", detail)),
          (records) => {
            if (target === "client") registry.push(...records);
          },
        ),
      );
    }
    if (jsx)
      plugins.push([
        tools.solidJsx,
        { ...JSX_OPTIONS, hydratable: !clientMode, generate: target === "client" ? "dom" : "ssr" },
      ]);
    try {
      // esbuild strips the types and keeps JSX and every directive, so Babel reads JavaScript.
      const code = typescript ? await stripTypes(tools, source, path) : source;
      if (plugins.length === 0) return code;
      const result = await tools.babel.transformAsync(code, {
        filename: path,
        babelrc: false,
        configFile: false,
        sourceMaps: false,
        // Without source maps an input map is unused; reading one walks the AST twice per file.
        inputSourceMap: false,
        compact: false,
        parserOpts: { plugins: ["jsx"] },
        plugins,
      });
      return result?.code ?? "";
    } catch (error) {
      if (refusal !== undefined) throw refusal;
      throw buildFault("cloudflare-build", `${tree}: ${(error as Error).message}`);
    }
  };

  /**
   * Whether a module calls `solid-js`' `lazy`, which under SSR Solid's Vite plugin gives the
   * imported module's URL (its `transformLazy` pass) and this build does not.
   */
  const callsLazy = (source: string, path: string): boolean => {
    if (!source.includes("lazy") || !source.includes("solid-js")) return false;
    const parsed = tools.babel.parseSync(source, {
      babelrc: false,
      configFile: false,
      filename: path,
      sourceType: "module",
      parserOpts: { plugins: /\.[mc]?tsx?$/u.test(path) ? ["typescript", "jsx"] : ["jsx"] },
    }) as { program: { body: any[] } } | null;
    const locals = new Set<string>();
    for (const statement of parsed?.program.body ?? [])
      if (statement.type === "ImportDeclaration" && statement.source.value === "solid-js")
        for (const specifier of statement.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            (specifier.imported.name ?? specifier.imported.value) === "lazy"
          )
            locals.add(specifier.local.name);
    if (locals.size === 0) return false;
    let found = false;
    const walk = (node: any, visit: (node: any) => void): void => {
      if (node === null || typeof node !== "object" || found) return;
      if (typeof node.type === "string") visit(node);
      for (const [key, value] of Object.entries(node))
        if (key !== "loc" && key !== "extra" && value !== null && typeof value === "object")
          walk(value, visit);
    };
    walk(parsed!.program, (node) => {
      if (
        node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        locals.has(node.callee.name)
      )
        found = true;
    });
    return found;
  };

  const rawGlobs = (code: string, path: string): string => {
    const dir = path.slice(0, path.lastIndexOf("/"));
    const rewritten = code.replace(RAW_GLOB, (_, quoted: string) => {
      const pattern = JSON.parse(
        quoted.startsWith("'") ? `"${quoted.slice(1, -1).replaceAll('"', '\\"')}"` : quoted,
      ) as string;
      const matcher = globPattern(relative(joinPath(dir, pattern)));
      const entries = [...tree.keys()]
        .filter((file) => matcher.test(file))
        .sort()
        .map((file) => {
          const key = pattern.startsWith(".") ? relativeFrom(relative(dir), file) : `/${file}`;
          return `${JSON.stringify(key)}: ${JSON.stringify(text(file))}`;
        });
      return `{ ${entries.join(", ")} }`;
    });
    if (rewritten.includes("import.meta.glob"))
      throw buildUnsupported(
        relative(path),
        "import.meta.glob",
        "only a raw, eager, default-import glob builds for Cloudflare",
      );
    return rewritten;
  };

  const catalog = catalogImports(files);
  const emptiedStylesheets = new Set<string>();
  const isProjectStylesheet = (path: string) =>
    path.startsWith(`${root}/`) &&
    !path.includes("/node_modules/") &&
    !path.startsWith(`${root}/karst/`);
  const load =
    (target: BuildTarget, css: string[]) =>
    async (path: string, source: string, loader: string): Promise<LoadedModule | undefined> => {
      if (loader === "css") {
        // The accepted stylesheet holds every project stylesheet a client module imports.
        if (target === "server") return { contents: "", loader: "empty" };
        if (isProjectStylesheet(path)) {
          emptiedStylesheets.add(relative(path));
          return { contents: "", loader: "empty" };
        }
        css.push(path);
        return { contents: `/*! karst-css ${path} */`, loader: "css" };
      }
      const project = path.startsWith(`${root}/`) && !path.includes("/node_modules/");
      if (!PROJECT_SOURCE.test(path)) return undefined;
      if (!project && !path.endsWith(".jsx")) {
        // A package's JavaScript, `karst/chat`'s client module among them.
        if (target !== "client" || loader !== "js") return undefined;
        const code = await catalog(source, path);
        return code === source ? undefined : { contents: code, loader: "js" };
      }
      if (!clientMode && callsLazy(source, path))
        throw buildUnsupported(
          relative(path),
          "lazy() under SSR",
          "Solid's Vite plugin records the lazy module's URL for the server render's preloads; the Cloudflare build does not",
        );
      const authored = project && lucide !== undefined ? await lucide(source, path) : source;
      let code = await compile(authored, path, target, project);
      if (target === "client") code = await catalog(code, path);
      if (project && code.includes("import.meta.glob")) code = rawGlobs(code, path);
      // The tree-relative id, so a refusal names the file as the project does.
      if (project && target === "server") code = serverTransforms(code, relative(path));
      return { contents: code, loader: "js" };
    };

  const virtualJsx = async (
    code: string,
    id: string,
    target: BuildTarget,
  ): Promise<LoadedModule> => ({
    contents: await compile(
      code,
      `${root}/.karst-virtual/${id.replace(/[:/]/gu, "_")}`,
      target,
      false,
    ),
    loader: "js",
  });

  const aliases = (target: BuildTarget) =>
    new Map([
      ["karst/db/schema", absolute("db/schema.ts")],
      ...(target === "server"
        ? [["karst/db/sqlite", absolute("karst/db.cloudflare.ts")] as const]
        : []),
    ]);
  /**
   * The bundler's virtual lookup over `make`: an id `make` answers, as a loader the bundler calls
   * once it loads the module (resolving starts no work). `ids` are exact ids or `?`-ending prefixes.
   */
  const lazy =
    (
      make: (id: string) => LoadedModule | Promise<LoadedModule> | undefined,
      ids: readonly string[],
    ) =>
    (id: string) =>
      [
        ...ids,
        DOCUMENT_ID,
        ERROR_BOUNDARY_ID,
        ...(routes === undefined ? [] : ["virtual:file-routes", "filesystem-routing/flags"]),
      ].some((known) => (known.endsWith("?") ? id.startsWith(known) : id === known)) ||
      id.startsWith(PICK_PREFIX)
        ? () => make(id)!
        : undefined;
  const pickModule = (id: string): LoadedModule | undefined =>
    id.startsWith(PICK_PREFIX)
      ? { contents: pickModuleCode(id, absolute), loader: "js" }
      : undefined;

  // Client.
  const stylesheets: string[] = [];
  const clientModule = (id: string): LoadedModule | Promise<LoadedModule> | undefined => {
    if (id === ENTRY_CLIENT_ID) return virtualJsx(entryClientCode(clientMode, app), id, "client");
    if (id === DOCUMENT_ID) return virtualJsx(documentShellCode(clientMode), id, "client");
    if (id === ERROR_BOUNDARY_ID) return virtualJsx(errorBoundaryCode, id, "client");
    if (id === "virtual:file-routes")
      return { contents: fileRoutesModuleCode(routes!), loader: "js" };
    if (id === "filesystem-routing/flags")
      return { contents: "export const serverRoutes = false;", loader: "js" };
    if (id.startsWith(`${CLIENT_RUNTIME_ID}?`))
      return {
        contents: clientRuntimeCode(id.slice(CLIENT_RUNTIME_ID.length + 1), buildId),
        loader: "js",
      };
    return pickModule(id);
  };
  const client = await run(() =>
    tools.build({
      entryPoints: [ENTRY_CLIENT_ID],
      bundle: true,
      format: "esm",
      platform: "browser",
      splitting: true,
      minify: true,
      target: "esnext",
      outdir: "/out/client",
      publicPath: "/",
      entryNames: "assets/[name]-[hash]",
      chunkNames: "assets/[name]-[hash]",
      assetNames: "assets/[name]-[hash]",
      metafile: true,
      // Metafile paths are relative to it: from `/`, each is its absolute path without the slash.
      absWorkingDir: "/",
      write: false,
      legalComments: "inline",
      logLevel: "silent",
      define: buildDefines(env, "client", nodejsCompat),
      plugins: [
        graphPlugin(
          {
            files,
            root,
            target: "client",
            aliases: aliases("client"),
            virtual: lazy(clientModule, [ENTRY_CLIENT_ID, `${CLIENT_RUNTIME_ID}?`]),
            load: load("client", stylesheets),
            redirect: (specifier, importer) =>
              (specifier === SERVER_FUNCTIONS_RUNTIME ||
                specifier === `${SERVER_FUNCTIONS_RUNTIME}/client`) &&
              !importer.startsWith(CLIENT_RUNTIME_ID) &&
              !importer.includes("/@solidjs/web/")
                ? `${CLIENT_RUNTIME_ID}?${specifier}`
                : undefined,
          },
          sink,
        ),
      ],
    }),
  );

  // Stylesheets. The accepted stylesheet the preview serves, as it is but for its asset URLs; and
  // every other imported stylesheet (a package's, the export's font sheet) in import order through
  // Vite's URL pass, joined and minified once.
  const emitted: CloudflareBuildFileV1[] = [];
  const emittedPaths = new Map<string, string>();
  const emit = async (path: string, bytes: Uint8Array): Promise<string> => {
    let asset = emittedPaths.get(path);
    if (asset === undefined) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const dot = name.lastIndexOf(".");
      const digest = hex(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
      ).slice(0, 8);
      asset = `assets/${dot > 0 ? name.slice(0, dot) : name}-${digest}${dot > 0 ? name.slice(dot) : ""}`;
      emittedPaths.set(path, asset);
      emitted.push({ path: asset, bytes });
    }
    return asset;
  };
  const order = [
    ...new Set(
      client
        .outputFiles!.filter((file) => file.path.endsWith(".css"))
        .flatMap((file) =>
          [...file.text.matchAll(/karst-css (\S+) \*\//gu)].map((match) => match[1]!),
        ),
    ),
  ];
  const sheets: string[] = [];
  for (const path of order) {
    const css = await readText(files, path);
    if (/@import\b/u.test(css))
      throw buildUnsupported(
        relative(path),
        "@import in a stylesheet",
        "Vite inlines it with postcss-import, which this build does not run",
      );
    const directory = path.slice(0, path.lastIndexOf("/"));
    const urls = new Map<string, string>();
    replaceCssUrls(css, (url) => {
      if (url[0] !== "/") urls.set(cssUrlPath(directory, url), "");
      return url;
    });
    for (const file of urls.keys())
      if ((await files.stat(file))?.kind === "file")
        urls.set(file, await emit(file, await files.readFile(file)));
    sheets.push(
      replaceCssUrls(css, (url) => {
        if (url[0] === "/") return url;
        const asset = urls.get(cssUrlPath(directory, url));
        return asset ? `/${asset}${url.slice(url.search(/[?#]|$/u))}` : url;
      }),
    );
  }
  const cssText = sheets.join("\n");
  // Vite's CSS minify: its `build.cssTarget` (`esnext`) is no lightningcss target.
  const minified = cssText === "" ? "" : tools.viteCss(cssText, { minify: true, targets: {} });
  const cssFiles: CloudflareBuildFileV1[] = [];
  if (minified !== "")
    cssFiles.push({
      path: `assets/${ENTRY_CLIENT_ID.replace(/[:/]/gu, "_").replace(/\.tsx$/u, "")}-${await shortHash(minified)}.css`,
      bytes: encoder.encode(minified),
    });
  const accepted = text(ACCEPTED_STYLESHEET);
  // The exporter writes it whenever the revision has a stylesheet: never drop a project's rules.
  if (accepted === undefined && emptiedStylesheets.size > 0)
    throw buildFault(
      "cloudflare-build",
      `the export has no ${ACCEPTED_STYLESHEET}, which holds the rules of ${[...emptiedStylesheets].sort().join(", ")}`,
    );
  if (accepted !== undefined) {
    // A local asset's URL is `/__karst/style/<compile input>/<content hex>`; the build serves it
    // at its own asset path.
    const assetUrls = new Map<string, string>();
    for (const [url, contentHex] of accepted.matchAll(STYLE_ASSET_URL)) {
      if (assetUrls.has(url)) continue;
      const path = facts.styleAssets[contentHex!];
      const bytes = path === undefined ? undefined : read(path);
      if (bytes === undefined)
        throw buildFault(
          "cloudflare-build",
          `the accepted stylesheet's asset ${url} is not in the export`,
        );
      assetUrls.set(url, `/${await emit(absolute(path!), bytes)}`);
    }
    const sheet = accepted.replace(STYLE_ASSET_URL, (url) => assetUrls.get(url)!);
    cssFiles.push({
      path: `assets/accepted-${await shortHash(sheet)}.css`,
      bytes: encoder.encode(sheet),
    });
  }

  const outRelative = (path: string) => path.replace(/^\/?out\/client\//u, "");
  const assets: CloudflareBuildFileV1[] = [];
  for (const file of client.outputFiles!)
    if (!file.path.endsWith(".css"))
      assets.push({ path: outRelative(file.path), bytes: file.contents });
  assets.push(...emitted, ...cssFiles);
  for (const [path, bytes] of tree)
    if (path.startsWith("public/")) assets.push({ path: path.slice("public/".length), bytes });

  const outputs = client.metafile!.outputs;
  const [entryPath, entryOutput] = Object.entries(outputs).find(([, output]) =>
    output.entryPoint?.endsWith(ENTRY_CLIENT_ID),
  )!;
  const staticImports = (output: (typeof outputs)[string]) =>
    output.imports
      .filter((row) => row.kind === "import-statement")
      .map((row) => `_${outRelative(row.path)}`);
  const manifest: Record<string, unknown> = {
    [ENTRY_CLIENT_ID]: {
      file: outRelative(entryPath),
      isEntry: true,
      imports: staticImports(entryOutput),
      css: cssFiles.map((file) => file.path),
    },
    _base: "/",
    _entry: ENTRY_CLIENT_ID,
  };
  for (const [path, output] of Object.entries(outputs))
    if (output.entryPoint === undefined && path.endsWith(".js"))
      manifest[`_${outRelative(path)}`] = {
        file: outRelative(path),
        imports: staticImports(output),
      };

  // Worker.
  const functionModules = [...new Set(registry.map((record) => record.module))];
  const serverModule = (id: string): LoadedModule | Promise<LoadedModule> | undefined => {
    if (id === HANDLER_ID)
      return { contents: serverSetupHandlerCode(absolute("karst/db.cloudflare.ts")), loader: "js" };
    if (id === HANDLER_IMPL_ID)
      return { contents: handlerModuleCode(clientMode, middleware), loader: "js" };
    if (id === SERVER_FUNCTION_HANDLER_ID)
      return { contents: serverFunctionHandlerCode(secret, serverConfig, buildId), loader: "js" };
    if (id === SERVER_FUNCTION_MANIFEST_ID)
      return {
        contents: functionModules
          .map((module) => `import ${JSON.stringify(absolute(module))};`)
          .join("\n"),
        loader: "js",
      };
    if (id === ENTRY_SERVER_ID) return virtualJsx(entryServerCode(clientMode, app), id, "server");
    if (id === DOCUMENT_ID) return virtualJsx(documentShellCode(clientMode), id, "server");
    if (id === ERROR_BOUNDARY_ID) return virtualJsx(errorBoundaryCode, id, "server");
    if (id === MANIFEST_ID)
      return {
        contents: `const manifest = ${JSON.stringify(manifest)};\nexport default manifest;`,
        loader: "js",
      };
    if (id === "virtual:file-routes")
      return { contents: fileRoutesModuleCode(routes!), loader: "js" };
    if (id === "filesystem-routing/flags")
      return { contents: "export const serverRoutes = false;", loader: "js" };
    return pickModule(id);
  };
  const server = await run(() =>
    tools.build({
      entryPoints: [absolute("karst/worker.ts")],
      bundle: true,
      format: "esm",
      platform: "neutral",
      splitting: false,
      minify: true,
      target: "esnext",
      outdir: "/out/server",
      publicPath: "/",
      assetNames: "assets/[name]-[hash]",
      entryNames: "server",
      write: false,
      logLevel: "silent",
      define: buildDefines(env, "server", nodejsCompat),
      plugins: [
        graphPlugin(
          {
            files,
            root,
            target: "server",
            aliases: aliases("server"),
            virtual: lazy(serverModule, [
              HANDLER_ID,
              HANDLER_IMPL_ID,
              SERVER_FUNCTION_HANDLER_ID,
              SERVER_FUNCTION_MANIFEST_ID,
              ENTRY_SERVER_ID,
              MANIFEST_ID,
            ]),
            load: load("server", []),
          },
          sink,
        ),
      ],
    }),
  );
  const main = server.outputFiles!.find((file) => file.path === "/out/server/server.js");
  if (main === undefined)
    throw buildFault("cloudflare-build", "the Worker build wrote no server.js");
  return {
    worker,
    main: "server.js",
    modules: [{ path: "server.js", bytes: main.contents }],
    assets,
  };
}

/** `file` relative to the directory `from` (both tree-relative), with a leading `./` or `../`. */
function relativeFrom(from: string, file: string): string {
  const base = from === "" ? [] : from.split("/");
  const target = file.split("/");
  let shared = 0;
  while (shared < base.length && base[shared] === target[shared]) shared += 1;
  const up = base.length - shared;
  return `${up === 0 ? "./" : "../".repeat(up)}${target.slice(shared).join("/")}`;
}
