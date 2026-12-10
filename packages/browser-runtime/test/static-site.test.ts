// The static single-origin site (`staticSite`) and its Worker routing (`routeSiteRequest`) answer as
// the origin server (`startOrigins`) does in single mode.
import {
  BROWSER_IMAGE_BASE,
  BROWSER_UNROUTED_FRAME_MARKER,
  isBrowserHostPath,
} from "@karst/os/browser-layout";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { expected113 } from "../harness/test/expected-headers";
import {
  pageBuild,
  startOrigins,
  staticSite,
  type Origins,
  type StaticSite,
  type StaticSiteOptions,
} from "../src/origins";
import { routeSiteRequest, SITE_RELAY_PATH, type SiteRoutes } from "../src/site-worker";

const VERSION = "a".repeat(64);
const IMMUTABLE = "public, max-age=31536000, immutable";
const PREFIX = `${BROWSER_IMAGE_BASE}${VERSION}/`;
const SHELL_HEX = "b".repeat(32);
const RELEASE_MODULE = `b3-${"c".repeat(32)}.js`;
const FONT = `/__karst/project/shell/font/b3:${"e".repeat(32)}`;
const KARSTBOX = { imageVersion: VERSION, originMode: "single", defaultStarter: "chat" };
const CONNECT = { providers: ["https://api.example.com"], wisp: "wss://relay.example.com" };
const REPLAY_LOGO = '<svg xmlns="http://www.w3.org/2000/svg"/>';
/** Cloudflare's `Cache-Control` for an asset no `_headers` rule sets it on. */
const ASSET_DEFAULT_CACHE = "public, max-age=0, must-revalidate";

let work: string;
let origins: Origins;
let site: StaticSite;
let siteOptions: StaticSiteOptions;

/** The page build path `site`'s launcher document names (`data-page-base`). */
function pageBase(of: StaticSite = site): string {
  return /data-page-base="([^"]+)"/u.exec(of.bodies.get("/host/index.html") ?? "")?.[1] ?? "";
}

/** A minimal image tree and one starter bundle. */
async function fakeImage(root: string): Promise<{ image: string; starter: string }> {
  const image = join(root, "image");
  const starter = join(root, "starter-chat");
  const files: Record<string, string> = {
    "boot.json": JSON.stringify({ version: VERSION, packs: [{ path: "packs/p.pack" }] }),
    "packs/p.pack": "pack",
    "host/page-view.js": "export {};",
    "host/page-view-preload.json": JSON.stringify({
      modules: [`/m/r/${RELEASE_MODULE}`],
      stylesheets: [`/__karst/project/shell/stylesheet/b3:${SHELL_HEX}`],
      font: FONT,
    }),
    "host/image-service-worker.js": "// image worker",
    "host/preview/service-worker.js": "// preview worker",
    "host/preview/service-worker-host.js": "// remote host",
    "host/preview/preview-host.js": "// preview host",
    "node_modules/fzstd/esm/index.mjs": "export {};",
    "node_modules/fflate/esm/browser.js": "export {};",
    "node_modules/unlisted/index.js": "export {};",
    [`release-library/${RELEASE_MODULE}`]: "export {};",
    [`shell-assets/project.${SHELL_HEX}.css`]: "a{}",
    [`shell-assets/project.${"e".repeat(32)}.woff2`]: "font",
  };
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(image, path)), { recursive: true });
    await writeFile(join(image, path), body);
  }
  await mkdir(starter, { recursive: true });
  await writeFile(join(starter, "bundle.json"), "{}");
  return { image, starter };
}

/** `_headers` as Cloudflare applies it to `path`: each matching rule in order unsets, then sets. */
function staticHeaders(headers: string, path: string): Map<string, string> {
  const served = new Map<string, string>();
  for (const block of headers.split("\n\n")) {
    const [pattern, ...lines] = block.trim().split("\n");
    const matcher = new RegExp(
      `^${pattern!.replace(/[.?+^$()[\]{}|\\]/gu, "\\$&").replace("*", ".*")}$`,
      "u",
    );
    if (!matcher.test(path)) continue;
    for (const line of lines.map((line) => line.trim())) {
      if (line.startsWith("! ")) served.delete(line.slice(2));
      else served.set(line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2));
    }
  }
  return served;
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "static-site-"));
  const { image, starter } = await fakeImage(work);
  const starterBundles = new Map([["chat", starter]]);
  // A replays web root, as the local launcher's `--replays` writes it.
  const replays = join(work, "replays-root");
  await mkdir(join(replays, "replays/local"), { recursive: true });
  await writeFile(join(replays, "replays/local/bakery-0a.json"), "{}");
  await writeFile(join(replays, "replays/local/bakery-1b.svg"), REPLAY_LOGO);
  origins = await startOrigins({
    expected: (urls) => expected113(urls, CONNECT, "single"),
    connect: CONNECT,
    imageDir: image,
    imageVersion: VERSION,
    starterBundles,
    webRoots: [replays],
    karstbox: (urls) => ({ ...KARSTBOX, previewOrigin: urls.preview }),
  });
  siteOptions = {
    origin: origins.sandbox,
    connect: CONNECT,
    imageDir: image,
    starterBundles,
    karstbox: { ...KARSTBOX, previewOrigin: origins.sandbox },
  };
  site = await staticSite(siteOptions);
});

afterAll(async () => {
  await origins?.close();
  await rm(work, { recursive: true, force: true });
});

describe("static site", () => {
  it("sets headers.ts's single-mode row on every path, without isolation on the OAuth return page", () => {
    const headers = site.bodies.get("/_headers")!;
    const row = expected113(origins, CONNECT, "single").sandbox;
    expect(site.row).toEqual(row);
    expect(Object.fromEntries(staticHeaders(headers, "/host/launch.js"))).toEqual(row);
    const oauth = staticHeaders(headers, "/host/oauth-return.html");
    expect(oauth.has("cross-origin-opener-policy")).toBe(false);
    expect(oauth.has("cross-origin-embedder-policy")).toBe(false);
    expect(oauth.get("content-security-policy")).toBe(row["content-security-policy"]);
  });

  it("holds the files the origin server serves, with its bytes and headers", async () => {
    expect([...site.files.keys()]).toEqual(
      expect.arrayContaining([
        `${PREFIX}boot.json`,
        `${PREFIX}packs/p.pack`,
        `${PREFIX}host/page-view.js`,
        `${PREFIX}node_modules/fzstd/esm/index.mjs`,
        `${PREFIX}node_modules/fflate/esm/browser.js`,
        `${PREFIX}starter-bundle/chat/bundle.json`,
        `/m/r/${RELEASE_MODULE}`,
        `/__karst/project/shell/stylesheet/b3:${SHELL_HEX}`,
        `${PREFIX}host/preview/service-worker.js`,
        `${pageBase()}browser-layout.js`,
        `${pageBase()}noble-hashes/blake3.js`,
        "/host/launch.js",
      ]),
    );
    // Only what a manifest names: not every file of the image tree.
    expect(site.files.has(`${PREFIX}node_modules/unlisted/index.js`)).toBe(false);
    const headers = site.bodies.get("/_headers")!;
    const compared = ["cache-control", "service-worker-allowed", "content-type"];
    for (const [path, source] of [...site.files, ...site.bodies]) {
      if (path === "/_headers") continue;
      const response = await fetch(`${origins.sandbox}${path}`, {
        headers: { "accept-encoding": "identity" },
      });
      const body = Buffer.from(await response.arrayBuffer());
      expect(response.status, path).toBe(200);
      expect(body, path).toEqual(
        site.files.has(path) ? await readFile(source) : Buffer.from(source),
      );
      const served = staticHeaders(headers, path);
      if (site.files.has(path))
        served.set("cache-control", served.get("cache-control") ?? ASSET_DEFAULT_CACHE);
      for (const name of compared) {
        if (served.has(name))
          expect(response.headers.get(name), `${path} ${name}`).toBe(served.get(name));
      }
    }
    // The image's Service Worker scopes its workers' paths; the preview Service Worker, beneath
    // the same image version, scopes the whole origin.
    expect(
      staticHeaders(headers, `${PREFIX}host/image-service-worker.js`).get("service-worker-allowed"),
    ).toBe("/host/image-v/");
    expect(
      staticHeaders(headers, `${PREFIX}host/preview/service-worker.js`).get(
        "service-worker-allowed",
      ),
    ).toBe("/");
    const shell = staticHeaders(headers, `/__karst/project/shell/stylesheet/b3:${SHELL_HEX}`);
    expect(shell.has("content-type")).toBe(true);
    expect(staticHeaders(headers, `${PREFIX}packs/p.pack`).get("content-encoding")).toBe("zstd");
  });

  // An <img> of a logo served under `nosniff` with another type shows nothing.
  it("serves a replay's scenario and logo beneath /host/replays/ with their media types", async () => {
    const logo = await fetch(`${origins.sandbox}/host/replays/local/bakery-1b.svg`);
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/svg+xml");
    expect(await logo.text()).toBe(REPLAY_LOGO);
    const scenario = await fetch(`${origins.sandbox}/host/replays/local/bakery-0a.json`);
    expect(scenario.headers.get("content-type")).toBe("application/json");
  });
});

describe("page build", () => {
  const paths = (of: StaticSite) => [...of.files.keys(), ...of.bodies.keys()];
  const bytes = async (of: StaticSite, path: string) =>
    of.files.has(path) ? await readFile(of.files.get(path)!) : Buffer.from(of.bodies.get(path)!);

  it("serves the page modules and configuration under the one build its launcher document names", async () => {
    const launcher = site.bodies.get("/host/index.html")!;
    const base = pageBase();
    expect(base).toMatch(/^\/host\/b\/[0-9a-f]{32}\/$/u);
    expect(launcher).toContain('<script type="module" src="/host/launch.js"></script>');
    expect(launcher).toContain(`href="${base}page.css"`);
    expect(launcher).toContain(`<link rel="modulepreload" href="${base}page.js" />`);
    const served = new Set(paths(site));
    for (const name of [
      "page.js",
      "page-launch.js",
      "page.css",
      "lifecycle.js",
      "supervisor.js",
      "boot.js",
      "browser-layout.js",
      "noble-hashes/blake3.js",
      "config.json",
    ])
      expect(served.has(`${base}${name}`), name).toBe(true);
    expect(served.has(`${base}launch.js`)).toBe(false);
    // The one page module outside every build imports nothing, so it cannot mix two builds.
    const loader = (await bytes(site, "/host/launch.js")).toString("utf8");
    expect(loader).not.toMatch(/^\s*import\b|\bimport\s*\(/mu);
    expect(loader).toContain("dataset.pageBase");
    expect(JSON.parse(site.bodies.get(`${base}config.json`)!)).toEqual(siteOptions.karstbox);
    // Outside a build or the image stay only the launcher's entry, the host documents and what
    // they load, and the launcher's link preview image. The preview host's files are the image's, beneath its version (BUGS #1588).
    expect(
      [...served]
        .filter((path) => path.startsWith("/host/") && !/^\/host\/(?:b|image)\//u.test(path))
        .sort(),
    ).toEqual([
      "/host/image.json",
      "/host/index.html",
      "/host/launch.js",
      "/host/oauth-return.html",
      "/host/oauth-return.js",
      "/host/og-image.png",
      "/host/page.css",
      "/host/privacy.html",
      "/host/terms.html",
    ]);
    const headers = site.bodies.get("/_headers")!;
    for (const name of ["page.js", "config.json"])
      expect(staticHeaders(headers, `${base}${name}`).get("cache-control"), name).toBe(IMMUTABLE);
  });

  it("preloads the launcher view's files when the configuration names the served image", async () => {
    const preloads = [
      `<link rel="modulepreload" href="${PREFIX}host/page-view.js" fetchpriority="low" />`,
      `<link rel="modulepreload" href="/m/r/${RELEASE_MODULE}" fetchpriority="low" />`,
      `<link rel="preload" as="style" href="/__karst/project/shell/stylesheet/b3:${SHELL_HEX}" />`,
      `<link rel="preload" as="font" type="font/woff2" href="${FONT}" crossorigin />`,
    ];
    const launcher = site.bodies.get("/host/index.html")!;
    const head = launcher.slice(0, launcher.indexOf("</head>"));
    for (const link of preloads) expect(head).toContain(link);
    // Every preloaded path is a file the site serves.
    const served = new Set(paths(site));
    for (const [, href] of head.matchAll(/rel="(?:modulepreload|preload)"[^>]*href="([^"]+)"/gu))
      expect(served.has(href!), href).toBe(true);
    // The origin server writes the same document.
    const response = await fetch(`${origins.sandbox}/host/index.html`);
    const served113 = await response.text();
    for (const link of preloads) expect(served113).toContain(link);
    // A configuration naming another image preloads nothing of this one.
    const other = await staticSite({
      ...siteOptions,
      karstbox: { ...siteOptions.karstbox, imageVersion: "f".repeat(64) },
    });
    expect(other.bodies.get("/host/index.html")).not.toContain('rel="preload"');
    expect(other.bodies.get("/host/index.html")).not.toContain("page-view.js");
  });

  it("names the site's root as the launcher's canonical page; the host's other pages stay unindexed", async () => {
    const launcher = site.bodies.get("/host/index.html")!;
    const head = launcher.slice(0, launcher.indexOf("</head>"));
    const root = `${siteOptions.origin}/`;
    expect(head).toContain(`<link rel="canonical" href="${root}" />`);
    expect(head).toContain(`<meta property="og:url" content="${root}" />`);
    expect(head).toContain(`<meta property="og:image" content="${root}host/og-image.png" />`);
    // The image is served at that stable path, as the origin server serves it.
    expect(site.files.get("/host/og-image.png")).toMatch(/web\/og-image\.png$/u);
    const image = await fetch(`${origins.sandbox}/host/og-image.png`);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(head).toContain("<title>Karstbox</title>");
    expect(head).toContain('<meta property="og:title" content="Karstbox" />');
    expect(head).not.toContain("noindex");
    for (const page of ["terms.html", "privacy.html", "oauth-return.html"]) {
      const text = await readFile(site.files.get(`/host/${page}`)!, "utf8");
      expect(text, page).toContain('<meta name="robots" content="noindex" />');
    }
  });

  // A rollout answers one tab's requests from both Worker versions. Two page builds (here they
  // differ by configuration; `pageBuild` below names another build for other module bytes) serve
  // their page files at disjoint paths, each under the base its launcher document names.
  it("serves two page builds' files at disjoint paths", async () => {
    const next = await staticSite({
      ...siteOptions,
      karstbox: { ...siteOptions.karstbox, defaultStarter: "other" },
    });
    expect(pageBase(next)).not.toBe(pageBase());
    for (const [built, base] of [
      [site, pageBase()],
      [next, pageBase(next)],
    ] as const) {
      const builds = paths(built).filter((path) => path.startsWith("/host/b/"));
      expect(builds.length).toBeGreaterThan(0);
      expect(builds.filter((path) => !path.startsWith(base))).toEqual([]);
    }
  });

  it("names another build when a page module's bytes differ", async () => {
    const dir = await mkdtemp(join(work, "page-"));
    const files = new Map([
      ["page.js", join(dir, "page.js")],
      ["lifecycle.js", join(dir, "lifecycle.js")],
    ]);
    await writeFile(files.get("page.js")!, "export {};");
    await writeFile(files.get("lifecycle.js")!, "export const a = 1;");
    const first = await pageBuild(files, "{}");
    expect(await pageBuild(files, "{}")).toBe(first);
    expect(await pageBuild(files, '{"debug":true}')).not.toBe(first);
    await writeFile(files.get("lifecycle.js")!, "export const a = 2;");
    expect(await pageBuild(files, "{}")).not.toBe(first);
  });
});

describe("site Worker routing", () => {
  function routes() {
    const assets = { fetch: vi.fn(async (_request: Request) => new Response("asset")) };
    const relay = vi.fn(async (_request: Request) => new Response("relayed", { status: 299 }));
    return { assets, relay, row: site.row } satisfies SiteRoutes;
  }
  const request = (path: string, destination?: string, init?: RequestInit): Request =>
    new Request(`https://karstbox.example${path}`, {
      ...init,
      headers: destination === undefined ? {} : { "sec-fetch-dest": destination },
    });

  it("delegates /relay to the relay handler", async () => {
    const route = routes();
    const relayed = request(SITE_RELAY_PATH, "empty", { method: "POST", body: "{}" });
    const response = await routeSiteRequest(relayed, route);
    expect(response.status).toBe(299);
    expect(route.relay).toHaveBeenCalledWith(relayed);
    expect(route.assets.fetch).not.toHaveBeenCalled();
  });

  it("answers /relay 404 when the site serves no HTTP relay", async () => {
    const { relay: _relay, ...route } = routes();
    const response = await routeSiteRequest(
      request(SITE_RELAY_PATH, "empty", { method: "POST", body: "{}" }),
      route,
    );
    expect(response.status).toBe(404);
    expect(route.assets.fetch).not.toHaveBeenCalled();
  });

  it("answers a top-level guest navigation with the launcher", async () => {
    const route = routes();
    const response = await routeSiteRequest(request("/projects/42?tab=1", "document"), route);
    expect(await response.text()).toBe("asset");
    const launcher = route.assets.fetch.mock.calls[0]![0] as Request;
    expect(launcher.url).toBe("https://karstbox.example/host/index.html");
    expect(launcher.headers.get("sec-fetch-dest")).toBe("document");
  });

  it("answers a crawler's page request, which sends no sec-fetch-dest, with the launcher", async () => {
    const route = routes();
    for (const [path, method] of [
      ["/", "GET"],
      ["/chat/reginald", "HEAD"],
    ] as const) {
      expect(
        await (await routeSiteRequest(request(path, undefined, { method }), route)).text(),
      ).toBe("asset");
    }
    expect(
      route.assets.fetch.mock.calls.map(
        ([launcher]) => new URL((launcher as Request).url).pathname,
      ),
    ).toEqual(["/host/index.html", "/host/index.html"]);
    // A file path, or another method, is no page.
    expect((await routeSiteRequest(request("/m/r/b3-absent.js"), route)).status).toBe(404);
    expect(
      (await routeSiteRequest(request("/", undefined, { method: "POST", body: "{}" }), route))
        .status,
    ).toBe(404);
    expect(route.assets.fetch).toHaveBeenCalledTimes(2);
  });

  it("answers another missed guest path 404 with the row", async () => {
    const route = routes();
    for (const destination of [undefined, "script", "empty"]) {
      const response = await routeSiteRequest(request("/m/r/b3-absent.js", destination), route);
      expect(response.status).toBe(404);
      expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    }
    expect(route.assets.fetch).not.toHaveBeenCalled();
  });

  // The preview Service Worker answers every guest frame navigation, so one reaching the Worker
  // bypassed it: Firefox skips it for every load of a page after a forced reload (Ctrl+Shift+R).
  it("answers a guest frame navigation that bypassed the Service Worker 404 with the unrouted marker", async () => {
    const route = routes();
    const response = await routeSiteRequest(request("/", "iframe"), route);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(await response.text()).toContain(`<meta name="${BROWSER_UNROUTED_FRAME_MARKER}">`);
    expect(route.assets.fetch).not.toHaveBeenCalled();
  });

  it("serves host paths from the assets, the assets' 404 included", async () => {
    const route = routes();
    route.assets.fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const missing = request("/host/absent.json", "document");
    expect((await routeSiteRequest(missing, route)).status).toBe(404);
    expect(route.assets.fetch).toHaveBeenCalledWith(missing);
    expect((await routeSiteRequest(request("/host/page.js", "script"), route)).status).toBe(200);
  });

  // `_headers` matches the request path, so the assets' 404 for a missing file under the image's
  // own prefix carries that prefix's `immutable` (seen live on a missing pack, 2026-11-23).
  it("answers an assets error no-store, keeping the row; a 304 keeps its caching", async () => {
    const route = routes();
    const immutable = "public, max-age=31536000, immutable";
    route.assets.fetch.mockResolvedValueOnce(
      new Response(null, {
        status: 404,
        headers: { ...site.row, "cache-control": immutable, etag: '"e"' },
      }),
    );
    const missing = await routeSiteRequest(request(`${PREFIX}packs/absent.pack`, "empty"), route);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(missing.headers.get("etag")).toBeNull();
    for (const [name, value] of Object.entries(site.row))
      expect(missing.headers.get(name), name).toBe(value);
    route.assets.fetch.mockResolvedValueOnce(
      new Response(null, { status: 304, headers: { "cache-control": immutable } }),
    );
    const unchanged = await routeSiteRequest(request(`${PREFIX}boot.json`, "empty"), route);
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get("cache-control")).toBe(immutable);
  });

  it("refuses a host path requested as an iframe document as the origin server does", async () => {
    const route = routes();
    for (const path of ["/host/index.html", "/host/page.js", "/host/absent", "/host"]) {
      expect(isBrowserHostPath(path)).toBe(true);
      const response = await routeSiteRequest(request(path, "iframe"), route);
      const local = await fetch(`${origins.sandbox}${path}`, {
        headers: { "sec-fetch-dest": "iframe" },
      });
      expect(response.status, path).toBe(local.status);
      expect(response.status, path).toBe(403);
      expect(await response.json()).toEqual(await local.json());
      for (const name of [...Object.keys(site.row), "content-type", "cache-control"])
        expect(response.headers.get(name), `${path} ${name}`).toBe(local.headers.get(name));
    }
    expect(route.assets.fetch).not.toHaveBeenCalled();
  });
});
