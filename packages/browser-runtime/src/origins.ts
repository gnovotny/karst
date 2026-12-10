// Public launches use one loopback origin; the stricter option separates runtime and preview.
// Only embedding tests start the outer app origin. Ports are ephemeral by default so
// slow-lane files can run concurrently, each with its own origins and origin-scoped storage.
import {
  BROWSER_HOST_ROOT,
  BROWSER_IMAGE_BASE,
  BROWSER_IMAGE_DISCOVERY_PATH,
  BROWSER_IMAGE_WORKER_SCOPE,
  BROWSER_PREVIEW_ROOT,
  BROWSER_RELEASE_LIBRARY_DIR,
  BROWSER_RELEASE_MODULE_ROOT,
  BROWSER_SHELL_ASSET_DIR,
  BROWSER_SHELL_ASSET_KINDS,
  BROWSER_SHELL_ASSET_ROOT,
  browserRequestRefusal,
  isBrowserHostPath,
  STARTER_BUNDLE_ROUTE,
  type BrowserOriginMode,
  type BrowserRequestRefusalReason,
} from "@karst/os/browser-layout";
import { createSha256Stream } from "@karst/crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { gzip } from "node:zlib";

import { FFLATE_PATH } from "../web/export-project.js";
import { FZSTD_PATH } from "../web/runtime-image.js";
import type { ImageBootConfig } from "./image";
import { PAGE_VIEW_FILE, pageViewPreloadLinks } from "./page-view-preload";
import { PREVIEW_HOST_MODULE, PREVIEW_ROOT } from "./preview-host-files";
import {
  headerTable,
  OAUTH_RETURN_PAGE_PATH,
  unisolatedRow,
  type HeaderTable,
  type OriginRole,
  type OriginUrls,
  type SandboxConnectOrigins,
} from "./headers";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_ROOT = resolve(PACKAGE_ROOT, "web");
const OS_ROOT = resolve(PACKAGE_ROOT, "../os/src");
/** The catalog's Karst mark (`@karst/catalog/karst-mark`): the static screen draws and moves it. */
const MARK_ROOT = resolve(PACKAGE_ROOT, "../catalog/src/karst-mark");
const BROWSER_NODE_RUNTIME_ROOT = resolve(PACKAGE_ROOT, "src/node/shared");
/** project-service's page modules: the export stream codec (the service process, CLI, page) and the export zip (service, page). */
const CONTROL_STREAM_ROOT = resolve(PACKAGE_ROOT, "../project-service/src");
/** `@noble/hashes` as `@karst/crypto` resolves it: the page checks exported bytes with its BLAKE3. */
const NOBLE_HASHES_ROOT = resolve(PACKAGE_ROOT, "../crypto/node_modules/@noble/hashes");
const SOURCE_ROOT = resolve(PACKAGE_ROOT, "src");
/** Host assets sit directly beneath the root, beside the image and preview subroots. */
const HOST_ASSETS = `${BROWSER_HOST_ROOT}/`;
/** Host assets served from outside `web/`, by name beneath `HOST_ASSETS`: [root, file]. */
const HOST_ASSET_FILES: ReadonlyMap<string, readonly [string, string]> = new Map([
  ["browser-layout.js", [OS_ROOT, "browser-layout.js"]],
  ["browser-storage.js", [OS_ROOT, "browser-storage.js"]],
  ["shared-byte-channel.js", [OS_ROOT, "shared-byte-channel.js"]],
  ["karst-mark.js", [MARK_ROOT, "karst-mark.js"]],
  ["browser-node-runtime.js", [BROWSER_NODE_RUNTIME_ROOT, "shared.js"]],
  ["control-stream.js", [CONTROL_STREAM_ROOT, "control-stream.js"]],
  ["export-zip.js", [CONTROL_STREAM_ROOT, "export-zip.js"]],
  ["preview-host.js", [SOURCE_ROOT, "preview-host.js"]],
  ["preview-http.js", [SOURCE_ROOT, "preview-http.js"]],
]);
/** Beneath `HOST_ASSETS`, `NOBLE_HASHES_ROOT`'s files. */
const NOBLE_HASHES_ASSETS = "noble-hashes/";
/** Where the page view preload links go in `web/index.html`. */
const HEAD_END = "  </head>";
/** Beneath `HOST_ASSETS`, each page build's files: `b/<build>/<name>` (`pageSite`). */
const PAGE_BUILDS = "b/";
/** The page configuration's name in a page build. */
const PAGE_CONFIG = "config.json";
/** The launcher document: every top-level navigation to a guest route gets it. */
const LAUNCHER = `${HOST_ASSETS}index.html`;
/**
 * Host assets the static site serves outside every page build: the launcher's loader, which any
 * build's launcher document loads and which imports nothing, and what the other host documents load.
 */
const LAUNCH_SCRIPT = "launch.js";
/** The launcher's link preview image (`og:image`), 1200x630, at a stable path. */
const OG_IMAGE = "og-image.png";
const UNVERSIONED_ASSETS = [LAUNCH_SCRIPT, "page.css", "oauth-return.js", OG_IMAGE];
/**
 * The image's Service Worker and the preview Service Worker, beneath the image version, where a
 * page registers the ones of its own image. The separate preview origin serves the preview
 * Service Worker at `PREVIEW_SERVICE_WORKER`.
 */
const IMAGE_SERVICE_WORKER = "host/image-service-worker.js";
const IMAGE_PREVIEW_SERVICE_WORKER = `${PREVIEW_ROOT}/service-worker.js`;
const PREVIEW_SERVICE_WORKER = `${BROWSER_PREVIEW_ROOT}service-worker.js`;
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "public, max-age=0, must-revalidate";
/**
 * Where a browser that last visited before the host root moved holds its preview Service Worker.
 * That worker answers the launcher's scripts with a refusal, so the launcher can never replace it;
 * only its own update check can, and that fetches this URL. Answered for that check alone, so the
 * path otherwise belongs to the app.
 */
const LEGACY_PREVIEW_WORKER = "/.karst-preview/service-worker.js";
/** A release library module's file name beneath `BROWSER_RELEASE_MODULE_ROOT`. */
const RELEASE_MODULE_FILE = /^b3-[0-9a-f]{32}\.js$/u;
/** A shell asset's path beneath `BROWSER_SHELL_ASSET_ROOT`: `<kind>/b3:<hex>`. */
const SHELL_ASSET_PATH = /^([a-z]+)\/b3:([0-9a-f]{32})$/u;
/** A shell asset's file extension by path kind. */
const SHELL_ASSET_EXTENSIONS: ReadonlyMap<string, string> = new Map(
  Object.values(BROWSER_SHELL_ASSET_KINDS).map(({ kind, extension }) => [kind, extension]),
);
export interface RequestRecord {
  readonly role: OriginRole;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  /** Body bytes sent, from `content-length`; 0 when the response set none. */
  readonly bytes: number;
}

/** Returns true when it answered the request; otherwise the default routes run. */
export type RouteHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  origins: OriginUrls,
) => boolean | Promise<boolean>;

export interface OriginsOptions {
  readonly originMode?: BrowserOriginMode;
  /** Explicit discovery harness variant; public launches have no outer app frame. */
  readonly embedding?: boolean;
  /** The header table the caller expects, written independently of `headerTable`. */
  readonly expected: (origins: OriginUrls) => HeaderTable;
  /** Origins the sandbox CSP admits besides its own (providers, WISP relay, telemetry). */
  readonly connect?: SandboxConnectOrigins;
  /**
   * Directory served at `BROWSER_IMAGE_BASE<version>/` on the sandbox origin, including the
   * preview host's files (`PREVIEW_ROOT`), which the separate preview origin also serves at
   * `BROWSER_PREVIEW_ROOT`.
   */
  readonly imageDir?: string;
  /** Immutable identity selecting the image served beneath `BROWSER_IMAGE_BASE<version>/`. */
  readonly imageVersion?: string;
  /**
   * Each offered starter's bundle directory (`ensureStarterBundle`) by starter name, served beneath
   * `BROWSER_IMAGE_BASE<version>/starter-bundle/<name>/`; another name answers 404. Revalidated, not
   * immutable: another run of the same image may serve another build of a starter.
   */
  readonly starterBundles?: ReadonlyMap<string, string>;
  readonly ports?: Readonly<Partial<Record<OriginRole, number>>>;
  readonly routes?: Readonly<Partial<Record<OriginRole, RouteHandler>>>;
  /** Additional step/worker assets for the discovery harness, after the runtime's own assets. */
  readonly webRoots?: readonly string[];
  /**
   * karstbox mode: the sandbox origin serves the launcher document (`web/index.html`, naming its
   * page build) at `/host/index.html`, at every top-level guest route and, in separate mode, at
   * `/`; and that build's page modules and this configuration, given the origins, under
   * `/host/b/<build>/` (`pageSite`).
   */
  readonly karstbox?: (origins: OriginUrls) => Readonly<Record<string, unknown>>;
}

export interface Origins extends OriginUrls {
  readonly originMode: BrowserOriginMode;
  readonly headers: HeaderTable;
  readonly requests: readonly RequestRecord[];
  close(): Promise<void>;
}

export class HeaderMismatchError extends Error {}

const ROLES: readonly OriginRole[] = ["app", "sandbox", "preview"];

export async function startOrigins(options: OriginsOptions): Promise<Origins> {
  const originMode = options.originMode ?? "single";
  const requests: RequestRecord[] = [];
  const servers = new Map<OriginRole, Server>();
  const urls: Partial<Record<OriginRole, string>> = {};
  let origins!: OriginUrls;
  let table!: HeaderTable;

  const previewRoot =
    options.imageDir === undefined ? undefined : resolve(options.imageDir, PREVIEW_ROOT);
  const releaseLibrary =
    options.imageDir === undefined
      ? undefined
      : resolve(options.imageDir, BROWSER_RELEASE_LIBRARY_DIR);
  const shellAssets =
    options.imageDir === undefined ? undefined : resolve(options.imageDir, BROWSER_SHELL_ASSET_DIR);
  /**
   * The page build the latest launcher document named. Each launcher document reads the page's
   * files again, so an edited page module takes effect at the next navigation; a build other than
   * the latest answers 404, as a site redeployed since.
   */
  let page: PageSite | undefined;
  const currentPage = async (): Promise<PageSite> =>
    (page = await pageSite(
      options.karstbox!(origins),
      options.imageDir === undefined || options.imageVersion === undefined
        ? undefined
        : { dir: options.imageDir, version: options.imageVersion },
    ));
  const launcher = async (response: ServerResponse): Promise<void> =>
    html(response, withCanonical((await currentPage()).document, origins.sandbox));

  try {
    const serverRoles: readonly OriginRole[] = [
      ...(options.embedding === true ? ["app" as const] : []),
      "sandbox",
      ...(originMode === "separate" ? ["preview" as const] : []),
    ];
    for (const role of serverRoles) {
      const server = createServer((request, response) => {
        const path = new URL(request.url ?? "/", "http://placeholder").pathname;
        response.on("finish", () => {
          requests.push({
            role,
            method: request.method ?? "GET",
            path,
            status: response.statusCode,
            bytes: Number(response.getHeader("content-length") ?? 0),
          });
        });
        const row =
          role === "sandbox" && path === OAUTH_RETURN_PAGE_PATH
            ? unisolatedRow(table[role])
            : table[role];
        for (const [name, value] of Object.entries(row)) response.setHeader(name, value);
        guardTableHeaders(response, row);
        handle(role, request, response, path).catch((error: unknown) => {
          if (!response.headersSent) response.writeHead(500);
          response.end(String(error));
        });
      });
      servers.set(role, server);
      await listen(server, options.ports?.[role] ?? 0);
      urls[role] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
    origins = {
      app: urls.app ?? urls.sandbox!,
      sandbox: urls.sandbox!,
      preview: urls.preview ?? urls.sandbox!,
    };
    table = headerTable(origins, options.connect, originMode);

    const expected = options.expected(origins);
    if (!isDeepStrictEqual(expected, table)) {
      throw new HeaderMismatchError(
        `origin header table disagrees with the expectation:\n${JSON.stringify({ table, expected }, null, 2)}`,
      );
    }
    await probeServedHeaders(origins, table);
  } catch (error) {
    await closeAll(servers);
    throw error;
  }

  async function handle(
    role: OriginRole,
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    const image = options.imageDir;
    if (role === "app" && path === "/") {
      if (await options.routes?.app?.(request, response, origins)) return;
      return html(response, appDocument(origins));
    }
    // A tab opened/refreshed at a guest route always starts the launcher. The same
    // path in the project iframe belongs to the service process; never serve launcher bytes there.
    if (
      role === "sandbox" &&
      options.karstbox !== undefined &&
      request.headers["sec-fetch-dest"] === "document" &&
      !isBrowserHostPath(path)
    ) {
      return launcher(response);
    }
    const remoteHost =
      originMode === "separate" &&
      role === "preview" &&
      path === `${BROWSER_PREVIEW_ROOT}host.html`;
    if (
      role !== "app" &&
      request.headers["sec-fetch-dest"] === "iframe" &&
      isBrowserHostPath(path) &&
      !remoteHost
    )
      return refusal(response, "host-navigation", path);
    if (role === "sandbox") {
      if (
        options.karstbox !== undefined &&
        (path === LAUNCHER || (path === "/" && originMode === "separate"))
      ) {
        return launcher(response);
      }
      if (options.karstbox !== undefined && path.startsWith(`${HOST_ASSETS}${PAGE_BUILDS}`)) {
        const rest = path.slice(`${HOST_ASSETS}${PAGE_BUILDS}`.length);
        const slash = rest.indexOf("/");
        const site = page ?? (await currentPage());
        if (slash === -1 || rest.slice(0, slash) !== site.build)
          return void response.writeHead(404).end();
        const name = rest.slice(slash + 1);
        if (name === PAGE_CONFIG) {
          response.setHeader("content-type", "application/json");
          response.setHeader("cache-control", IMMUTABLE);
          response.end(site.config);
          return;
        }
        const source = site.files.get(name);
        if (source === undefined) return void response.writeHead(404).end();
        return file(response, dirname(source), basename(source), request, site.build);
      }
      if (path === BROWSER_IMAGE_DISCOVERY_PATH && options.imageVersion !== undefined) {
        response.setHeader("content-type", "application/json");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify({ version: options.imageVersion }));
        return;
      }
      if (path === "/" && originMode === "separate") return html(response, SANDBOX_DOCUMENT);
      if (path.startsWith(BROWSER_IMAGE_BASE) && image !== undefined) {
        const prefix = `${BROWSER_IMAGE_BASE}${options.imageVersion}/`;
        if (options.imageVersion !== undefined && path.startsWith(prefix)) {
          if (path.startsWith(`${prefix}${STARTER_BUNDLE_ROUTE}`)) {
            const rest = path.slice(prefix.length + STARTER_BUNDLE_ROUTE.length);
            const slash = rest.indexOf("/");
            const bundle =
              slash === -1 ? undefined : options.starterBundles?.get(rest.slice(0, slash));
            if (bundle === undefined) return void response.writeHead(404).end();
            return file(response, bundle, rest.slice(slash + 1), request);
          }
          if (path === `${prefix}${IMAGE_SERVICE_WORKER}`)
            response.setHeader("service-worker-allowed", BROWSER_IMAGE_WORKER_SCOPE);
          if (path === `${prefix}${IMAGE_PREVIEW_SERVICE_WORKER}`)
            response.setHeader("service-worker-allowed", "/");
          return file(response, image, path.slice(prefix.length), request, options.imageVersion);
        }
      }
    }
    if (
      (role === "preview" || (originMode === "single" && role === "sandbox")) &&
      previewRoot !== undefined
    ) {
      // The separate preview origin's host document, its module and the preview Service Worker, at
      // fixed paths: this server serves one image. A single-origin page registers its image's
      // preview Service Worker beneath the image version instead (`createPreview`).
      if (role === "preview") {
        if (path === `${BROWSER_PREVIEW_ROOT}host.html`)
          return html(response, PREVIEW_HOST_DOCUMENT);
        if (path === `${BROWSER_PREVIEW_ROOT}service-worker-host.js`)
          return file(response, previewRoot, "service-worker-host.js", request);
        if (path === PREVIEW_HOST_MODULE)
          return file(response, previewRoot, "preview-host.js", request);
      }
      if (
        (role === "preview" && path === PREVIEW_SERVICE_WORKER) ||
        (path === LEGACY_PREVIEW_WORKER && request.headers["sec-fetch-dest"] === "serviceworker")
      ) {
        response.setHeader("service-worker-allowed", "/");
        return file(response, previewRoot, "service-worker.js", request);
      }
    }
    // Release library modules and shell assets, where the preview document and the launcher view
    // load them. Their path names their content, so they are immutable; the preview Service Worker
    // leaves them to this server.
    if (role === "preview" || role === "sandbox") {
      if (releaseLibrary !== undefined && path.startsWith(BROWSER_RELEASE_MODULE_ROOT)) {
        const name = path.slice(BROWSER_RELEASE_MODULE_ROOT.length);
        if (!RELEASE_MODULE_FILE.test(name)) return void response.writeHead(404).end();
        return file(response, releaseLibrary, name, request, name.slice(0, -".js".length));
      }
      if (shellAssets !== undefined && path.startsWith(BROWSER_SHELL_ASSET_ROOT)) {
        const match = SHELL_ASSET_PATH.exec(path.slice(BROWSER_SHELL_ASSET_ROOT.length));
        const extension = match === null ? undefined : SHELL_ASSET_EXTENSIONS.get(match[1]!);
        if (extension === undefined) return void response.writeHead(404).end();
        const hex = match![2]!;
        return file(response, shellAssets, `project.${hex}.${extension}`, request, hex);
      }
    }
    // After the image and preview subroots, which are not asset directories.
    if (role === "sandbox" && path.startsWith(HOST_ASSETS)) {
      const asset = path.slice(HOST_ASSETS.length);
      const source = HOST_ASSET_FILES.get(asset);
      if (source !== undefined) return file(response, source[0], source[1], request);
      if (asset.startsWith(NOBLE_HASHES_ASSETS)) {
        return file(response, NOBLE_HASHES_ROOT, asset.slice(NOBLE_HASHES_ASSETS.length), request);
      }
      return file(response, [WEB_ROOT, ...(options.webRoots ?? [])], asset, request);
    }
    // A reserved host path cannot be consumed by a guest catch-all, even in separate mode.
    if (!isBrowserHostPath(path)) {
      const custom = options.routes?.[role];
      if (custom && (await custom(request, response, origins))) return;
      if (role === "preview" || (role === "sandbox" && originMode === "single")) {
        return refusal(response, "route-unavailable", path);
      }
    }
    response.writeHead(404).end();
  }

  return {
    ...origins,
    originMode,
    headers: table,
    requests,
    close: () => closeAll(servers),
  };
}

/**
 * Custom routes may add headers but never change a table header: a route that did would serve a
 * policy the startup probe never saw. Violations throw and the request answers 500.
 */
function guardTableHeaders(response: ServerResponse, row: Readonly<Record<string, string>>): void {
  const check = (name: string, value: unknown): void => {
    const expected = row[name.toLowerCase()];
    if (expected !== undefined && String(value) !== expected) {
      throw new HeaderMismatchError(
        `route tried to serve ${name}: ${String(value)}, table says ${expected}`,
      );
    }
  };
  const setHeader = response.setHeader.bind(response);
  response.setHeader = (name, value) => {
    check(name, value);
    return setHeader(name, value);
  };
  const removeHeader = response.removeHeader.bind(response);
  response.removeHeader = (name) => {
    check(name, undefined);
    removeHeader(name);
  };
  const writeHead = response.writeHead.bind(response) as (...args: unknown[]) => ServerResponse;
  response.writeHead = ((...args: unknown[]) => {
    const headers = args.find((arg, index) => index > 0 && typeof arg === "object" && arg !== null);
    if (Array.isArray(headers)) {
      for (let index = 0; index + 1 < headers.length; index += 2)
        check(String(headers[index]), headers[index + 1]);
    } else if (headers !== undefined) {
      for (const [name, value] of Object.entries(headers as Record<string, unknown>))
        check(name, value);
    }
    return writeHead(...args);
  }) as ServerResponse["writeHead"];
}

/** The served headers must equal the table on every origin, including error responses. */
async function probeServedHeaders(origins: OriginUrls, table: HeaderTable): Promise<void> {
  for (const role of ROLES) {
    const response = await fetch(`${origins[role]}/`, { redirect: "manual" });
    await response.arrayBuffer();
    for (const [name, value] of Object.entries(table[role])) {
      const served = response.headers.get(name);
      if (served !== value) {
        throw new HeaderMismatchError(
          `${role} origin serves ${name}: ${served}, table says ${value}`,
        );
      }
    }
  }
}

export interface StaticSiteOptions {
  /** The site's one origin. */
  readonly origin: string;
  readonly connect?: SandboxConnectOrigins;
  /** The image tree; its `boot.json` names the version and the packs. */
  readonly imageDir: string;
  /** As `OriginsOptions.starterBundles`. */
  readonly starterBundles: ReadonlyMap<string, string>;
  /** The page configuration, served in the page build (`/host/b/<build>/config.json`). */
  readonly karstbox: Readonly<Record<string, unknown>>;
}

export interface StaticSite {
  /** URL path to the file served there. */
  readonly files: ReadonlyMap<string, string>;
  /**
   * URL path to generated text: the launcher document, page config, image discovery, `_headers`.
   */
  readonly bodies: ReadonlyMap<string, string>;
  /** The single-mode row (`headerTable`), which `_headers` sets on every path. */
  readonly row: Readonly<Record<string, string>>;
}

/**
 * What `startOrigins` serves in single mode with `karstbox`, as files for a static host that
 * reads Cloudflare `_headers` rules. The page's modules and configuration are one page build under
 * `/host/b/<build>/`, which the launcher document names; only the launcher's loader and the other
 * host documents with what they load stay directly under `/host/`. Image files come from the image's
 * manifests: `boot.json`, its packs, `host/` (with the preview Service Worker, which a page
 * registers beneath its image's version) and the page-imported modules (`FZSTD_PATH`,
 * `FFLATE_PATH`). The rules carry the row, the OAuth return page's exception, `no-store`,
 * `immutable` for page build, image and content-named paths, the Service Worker scopes, packs'
 * stored zstd as their content coding and shell asset media types. The host serves `/host/index.html` for top-level guest navigations, 404 for other
 * misses and refuses host paths requested as iframe documents (`site-worker.ts`). Not carried: gzip,
 * pack coding by `Accept-Encoding`, and `LEGACY_PREVIEW_WORKER`.
 */
export async function staticSite(options: StaticSiteOptions): Promise<StaticSite> {
  const image = options.imageDir;
  const boot = JSON.parse(await readFile(resolve(image, "boot.json"), "utf8")) as Pick<
    ImageBootConfig,
    "version" | "packs"
  >;
  const prefix = `${BROWSER_IMAGE_BASE}${boot.version}/`;
  const files = new Map<string, string>();
  const page = await pageSite(options.karstbox, { dir: image, version: boot.version });
  for (const [name, source] of page.files) files.set(`${page.base}${name}`, source);
  for (const name of await treeFiles(WEB_ROOT)) {
    if (name.endsWith(".html") && `${HOST_ASSETS}${name}` !== LAUNCHER)
      files.set(`${HOST_ASSETS}${name}`, resolve(WEB_ROOT, name));
  }
  for (const name of UNVERSIONED_ASSETS)
    files.set(`${HOST_ASSETS}${name}`, resolve(WEB_ROOT, name));
  const imageFiles = [
    "boot.json",
    ...boot.packs.map((pack) => pack.path),
    ...(await treeFiles(resolve(image, "host"))).map((name) => `host/${name}`),
    FZSTD_PATH,
    FFLATE_PATH,
  ];
  for (const name of imageFiles) files.set(`${prefix}${name}`, resolve(image, name));
  for (const [starter, dir] of options.starterBundles) {
    for (const name of await treeFiles(dir))
      files.set(`${prefix}${STARTER_BUNDLE_ROUTE}${starter}/${name}`, resolve(dir, name));
  }
  const releaseLibrary = resolve(image, BROWSER_RELEASE_LIBRARY_DIR);
  for (const name of await treeFiles(releaseLibrary)) {
    if (RELEASE_MODULE_FILE.test(name))
      files.set(`${BROWSER_RELEASE_MODULE_ROOT}${name}`, resolve(releaseLibrary, name));
  }
  const shellAssets = resolve(image, BROWSER_SHELL_ASSET_DIR);
  const shellKinds = new Map([...SHELL_ASSET_EXTENSIONS].map(([kind, ext]) => [ext, kind]));
  for (const name of await treeFiles(shellAssets)) {
    const match = /^project\.([0-9a-f]{32})\.([a-z0-9]+)$/u.exec(name);
    const kind = match === null ? undefined : shellKinds.get(match[2]!);
    if (kind !== undefined)
      files.set(`${BROWSER_SHELL_ASSET_ROOT}${kind}/b3:${match![1]}`, resolve(shellAssets, name));
  }

  // `boot.json`, or `host/*` for every file beneath `host/`.
  const topEntry = (name: string): string =>
    name.includes("/") ? `${name.slice(0, name.indexOf("/"))}/*` : name;
  const packEntries = new Set(boot.packs.map((pack) => topEntry(pack.path)));
  const row = headerTable(
    { app: options.origin, sandbox: options.origin, preview: options.origin },
    options.connect,
    "single",
  ).sandbox;
  const rules: [string, string[]][] = [
    ["/*", Object.entries(row).map(([name, value]) => `${name}: ${value}`)],
    [
      OAUTH_RETURN_PAGE_PATH,
      Object.keys(row)
        .filter((name) => !(name in unisolatedRow(row)))
        .map((name) => `! ${name}`),
    ],
    [BROWSER_IMAGE_DISCOVERY_PATH, ["cache-control: no-store"]],
    // Every page build's files, its configuration included.
    [`${HOST_ASSETS}${PAGE_BUILDS}*`, [`cache-control: ${IMMUTABLE}`]],
    // Every image file but the starter bundles, which revalidate.
    ...[...new Set(imageFiles.map(topEntry))].map((entry): [string, string[]] => [
      `${prefix}${entry}`,
      [
        `cache-control: ${IMMUTABLE}`,
        ...(packEntries.has(entry) ? ["content-encoding: zstd"] : []),
      ],
    ]),
    [`${prefix}${IMAGE_SERVICE_WORKER}`, [`service-worker-allowed: ${BROWSER_IMAGE_WORKER_SCOPE}`]],
    [`${prefix}${IMAGE_PREVIEW_SERVICE_WORKER}`, ["service-worker-allowed: /"]],
    [`${BROWSER_RELEASE_MODULE_ROOT}*`, [`cache-control: ${IMMUTABLE}`]],
    [`${BROWSER_SHELL_ASSET_ROOT}*`, [`cache-control: ${IMMUTABLE}`]],
    ...[...SHELL_ASSET_EXTENSIONS].map(([kind, ext]): [string, string[]] => [
      `${BROWSER_SHELL_ASSET_ROOT}${kind}/*`,
      [`content-type: ${contentType(`file.${ext}`)}`],
    ]),
  ];
  const headers = rules
    .map(([path, lines]) => `${path}\n${lines.map((line) => `  ${line}\n`).join("")}`)
    .join("\n");
  return {
    files,
    bodies: new Map([
      [LAUNCHER, withCanonical(page.document, options.origin)],
      [`${page.base}${PAGE_CONFIG}`, page.config],
      [BROWSER_IMAGE_DISCOVERY_PATH, JSON.stringify({ version: boot.version })],
      ["/_headers", headers],
    ]),
    row,
  };
}

/**
 * The launcher document names its origin's root as its canonical page and link preview URL (every
 * guest path serves the same document), and its preview image by absolute URL, as link previews
 * need.
 */
function withCanonical(document: string, origin: string): string {
  if (document.split(HEAD_END).length !== 2)
    throw new Error(`web/index.html must hold ${HEAD_END} once`);
  const tags = [
    `<link rel="canonical" href="${origin}/" />`,
    `<meta property="og:url" content="${origin}/" />`,
    `<meta property="og:image" content="${origin}${HOST_ASSETS}${OG_IMAGE}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="Karst" />`,
  ];
  return document.replace(HEAD_END, `${tags.map((tag) => `    ${tag}\n`).join("")}${HEAD_END}`);
}

/**
 * One build of the launcher page: its modules and stylesheet (`web/` but the host documents,
 * TypeScript and `launch.js`; `HOST_ASSET_FILES` and `@noble/hashes`) by name, its configuration, the build that
 * names them and the launcher document that loads them. A site serves them under `base`, so one
 * page load reads one build's page however the site's versions mix during a rollout.
 */
interface PageSite {
  readonly build: string;
  /** `/host/b/<build>/`. */
  readonly base: string;
  /** Source path by name beneath `base`. */
  readonly files: ReadonlyMap<string, string>;
  /** The page configuration as served at `base` `config.json`. */
  readonly config: string;
  /**
   * `web/index.html` naming `base` (`data-page-base`), its stylesheet and its entry module, and
   * preloading the launcher view's files when the configuration names the served image.
   */
  readonly document: string;
}

/**
 * `image` is the image the site serves: when the configuration's `imageVersion` names it, the
 * document preloads its launcher view (`pageViewPreloadLinks`).
 */
async function pageSite(
  karstbox: Readonly<Record<string, unknown>>,
  image?: { readonly dir: string; readonly version: string },
): Promise<PageSite> {
  const files = new Map<string, string>();
  for (const name of await treeFiles(WEB_ROOT)) {
    if (
      !/\.(?:tsx?|html)$/u.test(name) &&
      !name.startsWith(NOBLE_HASHES_ASSETS) &&
      name !== LAUNCH_SCRIPT &&
      name !== OG_IMAGE
    )
      files.set(name, resolve(WEB_ROOT, name));
  }
  for (const [asset, [root, name]] of HOST_ASSET_FILES) files.set(asset, resolve(root, name));
  for (const name of await treeFiles(NOBLE_HASHES_ROOT)) {
    if (name.endsWith(".js"))
      files.set(`${NOBLE_HASHES_ASSETS}${name}`, resolve(NOBLE_HASHES_ROOT, name));
  }
  const config = JSON.stringify(karstbox);
  const build = await pageBuild(files, config);
  const base = `${HOST_ASSETS}${PAGE_BUILDS}${build}/`;
  let document = await readFile(resolve(WEB_ROOT, "index.html"), "utf8");
  for (const [from, to] of [
    [`data-page-base="${HOST_ASSETS}"`, `data-page-base="${base}"`],
    [`href="${HOST_ASSETS}page.css"`, `href="${base}page.css"`],
    [`href="${HOST_ASSETS}page.js"`, `href="${base}page.js"`],
  ] as const) {
    if (document.split(from).length !== 2) throw new Error(`web/index.html must hold ${from} once`);
    document = document.replace(from, to);
  }
  if (image !== undefined && karstbox.imageVersion === image.version) {
    const imageBase = karstbox.imageBase ?? BROWSER_IMAGE_BASE;
    if (typeof imageBase !== "string" || !/^\/[\w./-]*\/$/u.test(imageBase))
      throw new TypeError("page config imageBase must be an absolute path ending in /");
    const links = await pageViewPreloadLinks(
      image.dir,
      `${imageBase}${image.version}/${PAGE_VIEW_FILE}`,
    );
    if (document.split(HEAD_END).length !== 2)
      throw new Error(`web/index.html must hold ${HEAD_END} once`);
    document = document.replace(HEAD_END, `${links}${HEAD_END}`);
  }
  return { build, base, files, config, document };
}

/**
 * A page build's name: 32 hex digits of SHA-256 over each file's `name · 0x00 · bytes · 0x00` in
 * name order, then the configuration's. A change to any page module or to the configuration names
 * another build.
 */
export async function pageBuild(
  files: ReadonlyMap<string, string>,
  config: string,
): Promise<string> {
  const hash = createSha256Stream();
  const utf8 = new TextEncoder();
  for (const name of [...files.keys()].sort()) {
    hash.update(utf8.encode(`${name}\0`));
    hash.update(await readFile(files.get(name)!));
    hash.update(utf8.encode("\0"));
  }
  hash.update(utf8.encode(`${PAGE_CONFIG}\0${config}\0`));
  return hash.digest().slice(0, 32);
}

/** Every file beneath `root`, as `/`-separated relative paths. */
async function treeFiles(root: string): Promise<string[]> {
  return (await readdir(root, { withFileTypes: true, recursive: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, resolve(entry.parentPath, entry.name)).split(sep).join("/"));
}

function refusal(
  response: ServerResponse,
  reason: BrowserRequestRefusalReason,
  path: string,
): void {
  response.setHeader("content-type", "application/json");
  response.setHeader("cache-control", "no-store");
  response.writeHead(reason === "route-unavailable" ? 503 : 403);
  response.end(JSON.stringify(browserRequestRefusal(reason, path)));
}

function appDocument(origins: OriginUrls): string {
  return `<!doctype html><meta charset="utf-8"><title>discovery app origin</title>
<iframe id="sandbox" src="${origins.sandbox}/" allow="cross-origin-isolated"></iframe>`;
}

const SANDBOX_DOCUMENT = `<!doctype html><meta charset="utf-8"><title>discovery sandbox origin</title>
<script type="module" src="${HOST_ASSETS}sandbox.js"></script>`;

const PREVIEW_HOST_DOCUMENT = `<!doctype html><script type="module" src="${BROWSER_PREVIEW_ROOT}service-worker-host.js"></script>`;

function html(response: ServerResponse, body: string): void {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(body);
}

async function file(
  response: ServerResponse,
  roots: string | readonly string[],
  relative: string,
  request: IncomingMessage,
  immutableIdentity?: string,
): Promise<void> {
  for (const root of typeof roots === "string" ? [roots] : roots) {
    const target = resolve(root, decodeURIComponent(relative));
    if (!target.startsWith(`${root}${sep}`)) {
      response.writeHead(403).end();
      return;
    }
    const info = await stat(target).catch(() => undefined);
    if (!info?.isFile()) continue;
    // A pack is one stored zstd frame. Sent as its content coding to a client that accepts zstd
    // (Chrome on HTTPS and loopback), the browser's network stack decodes it off the page's main
    // thread; any other client gets the frame itself and decodes it with fzstd. Text the packs do
    // not already compress (host assets and supervisor modules) is gzip-coded for a client that
    // accepts gzip.
    const accepted = String(request.headers["accept-encoding"] ?? "");
    const zstdFrame = ZSTD_FRAMES.test(target);
    const compressible = COMPRESSIBLE.test(target);
    const coding =
      request.method !== "GET"
        ? undefined
        : zstdFrame && /\bzstd\b/u.test(accepted)
          ? "zstd"
          : compressible && /\bgzip\b/u.test(accepted)
            ? "gzip"
            : undefined;
    // Every answer that another coding could have changed, a 304 included, varies by it.
    if (zstdFrame || compressible) response.setHeader("vary", "accept-encoding");
    if (request.method === "GET") {
      // Image versions and generated companion names select immutable bytes. Other assets
      // revalidate. Each content coding of the same bytes has its own validator.
      const suffix = coding === undefined ? "" : `-${coding}`;
      const etag =
        immutableIdentity === undefined
          ? fileEtag(info, suffix)
          : `"${immutableIdentity}${suffix}"`;
      response.setHeader("cache-control", immutableIdentity === undefined ? REVALIDATE : IMMUTABLE);
      response.setHeader("etag", etag);
      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304).end();
        return;
      }
    }
    response.setHeader("content-type", contentType(target));
    if (coding === "zstd") response.setHeader("content-encoding", "zstd");
    if (coding === "gzip") {
      // The cache holds the last gzip bytes per file, keyed by the file's own validator.
      const version = fileEtag(info);
      let cached = gzipped.get(target);
      if (cached?.etag !== version) {
        cached = { etag: version, bytes: await gzipAsync(await readFile(target), { level: 9 }) };
        gzipped.set(target, cached);
      }
      response.setHeader("content-encoding", "gzip");
      response.setHeader("content-length", cached.bytes.length);
      response.end(cached.bytes);
      return;
    }
    response.setHeader("content-length", info.size);
    await new Promise<void>((done, fail) => {
      createReadStream(target).on("error", fail).on("end", done).pipe(response);
    });
    return;
  }
  response.writeHead(404).end();
}

const gzipAsync = promisify(gzip);
/** Packs already carry zstd compression. */
const COMPRESSIBLE = /\.(?:m?js|cjs|json|wasm|html|css)$/u;
const ZSTD_FRAMES = /\.pack$/u;
const gzipped = new Map<string, { etag: string; bytes: Buffer }>();

function fileEtag(info: { size: number; mtimeMs: number; ctimeMs: number }, suffix = ""): string {
  return `"${info.size}-${info.mtimeMs}-${info.ctimeMs}${suffix}"`;
}

function contentType(path: string): string {
  switch (extname(path)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json";
    case ".wasm":
      return "application/wasm";
    case ".css":
      return "text/css";
    case ".woff2":
      return "font/woff2";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    default:
      return "application/octet-stream";
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => done());
  });
}

async function closeAll(servers: Map<OriginRole, Server>): Promise<void> {
  await Promise.all(
    [...servers.values()].map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    ),
  );
}
