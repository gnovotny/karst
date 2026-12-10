import * as fzstd from "../node_modules/fzstd/esm/index.mjs";
import { BROWSER_IMAGE_BASE, BROWSER_IMAGE_DISCOVERY_PATH } from "./browser-layout.js";
import {
  contentType,
  imageFileServer,
  imageRequestPath,
  IMAGE_RETIRED,
  IMAGE_WORKER_SCOPE,
  retiredImageReporter,
} from "./image-files.js";
import { answerFsClient, fsRouteResponse } from "./module-route.js";
import { BrowserImageError, servedPacks, runtimeImageBase } from "./runtime-image.js";

const INHERITED_HEADERS = [
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
  "content-security-policy",
];
const IMAGE_BASE = new URL(self.location.href).searchParams.get("base") ?? BROWSER_IMAGE_BASE;
/** Starts the name of every script cache (`scriptCache`), and selects what eviction deletes. */
const SCRIPT_CACHE_PREFIX = "karst-image-scripts-";
const providers = new Map();
const scriptCaches = new Map();
let server;
let headers;
let sequence = 0;
/**
 * Called for an image file that did not load. After a redeploy the site no longer serves a running
 * tab's image, and that tab's page stops its runtime with a coded refusal to reload
 * (`image-retired`, `lifecycle.js`). Every page of the origin hears it; each keeps its own version.
 * Each call goes under its fetch event's `waitUntil`, which keeps this Service Worker alive through
 * the confirmation wait.
 */
const reportRetired = retiredImageReporter({
  bootUrl: (version) =>
    new URL("boot.json", runtimeImageBase(version, IMAGE_BASE, self.location.href)),
  fetch: (url, init) => fetch(url, init),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  notify: (version) =>
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((pages) => {
        for (const page of pages) page.postMessage({ type: IMAGE_RETIRED, version });
      })
      .catch(() => undefined),
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  if (answerFsClient(event)) return;
  if (
    event.data?.type !== "image-ready" ||
    !/^[0-9a-f]{64}$/.test(event.data.version) ||
    !event.ports[0]
  )
    return;
  const port = event.ports[0];
  const pending = new Map();
  port.onmessage = ({ data }) => {
    if (data.type === "release") {
      if (providers.get(event.data.version)?.port === port) providers.delete(event.data.version);
      port.close();
      return;
    }
    const resolve = pending.get(data.id);
    if (resolve !== undefined) {
      pending.delete(data.id);
      resolve(data.bytes ?? null);
    }
  };
  providers.set(event.data.version, { clientId: event.source.id, port, pending });
  // The page's client id names its filesystem route (`FS_ROUTE`).
  port.postMessage({ type: "ready", clientId: event.source.id });
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(IMAGE_WORKER_SCOPE)) return;
  // The page's filesystem route, raw and module forms (module-route.js).
  event.respondWith(fsRouteResponse(event.request, url, originHeaders) ?? respond(event, url));
});

async function readyFile(version, path) {
  const provider = providers.get(version);
  if (provider === undefined) return undefined;
  if ((await self.clients.get(provider.clientId)) === undefined) {
    providers.delete(version);
    provider.port.close();
    return undefined;
  }
  const id = ++sequence;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      provider.pending.delete(id);
      resolve(undefined);
    }, 30_000);
    provider.pending.set(id, (bytes) => {
      clearTimeout(timer);
      resolve(bytes);
    });
    provider.port.postMessage({ id, path });
  });
}

async function respond(event, url) {
  const inherited = await originHeaders();
  const row = new Headers(inherited);
  const target = imageRequestPath(url.pathname);
  if (event.request.method !== "GET" || target === undefined)
    return new Response(null, { status: 404, headers: row });
  try {
    // Host scripts (the pack bridge, browser-node) belong to the immutable host tree, outside runtime
    // mounts. A Worker started from one under this scope is controlled by this Service Worker.
    if (target.path.startsWith("host/")) {
      const source = await fetch(
        new URL(target.path, runtimeImageBase(target.imageVersion, IMAGE_BASE, self.location.href)),
      );
      if (source.status === 404) event.waitUntil(reportRetired(target.imageVersion));
      // Preserve the requested Worker URL in this scope; forwarding source.url would change its base.
      return new Response(source.body, {
        status: source.status,
        statusText: source.statusText,
        headers: source.headers,
      });
    }
    const scripts =
      /\.m?js$/.test(target.path) && !target.path.startsWith("packs/")
        ? await scriptCache(event, target.imageVersion, inherited)
        : undefined;
    // Straight from `match()`: Chrome gives a rewrapped response no code cache
    // (`CachedMetadataSender::Create`), and the code cache is most of what this cache saves. Under
    // load Chrome cancels some Worker module loads answered this way; the page starts such a start
    // again (`failedModuleFetch`, `lifecycle.js`). A hit's bytes are not checked: code on this origin
    // can write this cache, inside the browser-origin boundary (Runtime image, Limits). A failed read
    // only loses the saving.
    const hit = await scripts?.match(url.href).catch(() => undefined);
    if (hit !== undefined) return hit;
    const image = await fileServer();
    const bytes = target.path.startsWith("packs/")
      ? await image.rawPack(target.imageVersion, target.path)
      : await image.file(target.imageVersion, target.path);
    if (bytes === undefined) return new Response(null, { status: 404, headers: row });
    row.set("content-type", contentType(target.path));
    // `put` consumes its Response, so the write gets its own. A failed write only loses the saving.
    if (scripts !== undefined)
      event.waitUntil(
        scripts.put(url.href, new Response(bytes, { headers: row })).catch(() => undefined),
      );
    return new Response(bytes, { headers: row });
  } catch (error) {
    // A file of the image did not load: its `boot.json` or a pack, maybe gone with a redeploy.
    event.waitUntil(reportRetired(target.imageVersion));
    const reason = error instanceof BrowserImageError ? error.params.reason : "pack-unreadable";
    row.set("x-karst-error", `KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID ${reason}`);
    return new Response(
      `KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID: browser runtime profile ${reason}`,
      {
        status: 500,
        headers: row,
      },
    );
  }
}

/**
 * The Cache Storage cache of `version`'s JavaScript files, or undefined when it cannot be opened. Its
 * name holds the two things a stored response commits to besides its URL: the image version, under
 * which a file's bytes never change, and the header row, so a changed row misses instead of serving
 * stale headers. `row` is one value for a Service Worker's life (`originHeaders`), so the name is
 * built once per version.
 *
 * The first open in a Service Worker's life then deletes every other script cache, so an old image's
 * copies do not accumulate. It starts after the open, so no response waits behind a delete, and
 * nothing waits for it.
 */
function scriptCache(event, version, row) {
  let cache = scriptCaches.get(version);
  if (cache !== undefined) return cache;
  const name = `${SCRIPT_CACHE_PREFIX}${version}-${rowDigest(row)}`;
  cache = caches.open(name).catch(() => undefined);
  if (scriptCaches.size === 0)
    event.waitUntil(cache.then(() => evictScriptCaches(name)).catch(() => undefined));
  scriptCaches.set(version, cache);
  return cache;
}

async function evictScriptCaches(kept) {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(SCRIPT_CACHE_PREFIX) && name !== kept)
      .map((name) => caches.delete(name)),
  );
}

/** FNV-1a: it tells this server's rows apart, and nothing depends on it resisting a forged row. */
function rowDigest(row) {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(row)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * The origin's header row, as it answers image discovery: a path every deploy serves, unlike this
 * Service Worker's own script, which a redeploy removes with its image.
 */
function originHeaders() {
  headers ??= (async () => {
    const response = await fetch(BROWSER_IMAGE_DISCOVERY_PATH, { cache: "no-store" });
    await response.body?.cancel();
    const row = INHERITED_HEADERS.map((name) => [name, response.headers.get(name)]);
    if (!response.ok || row.some(([, value]) => value === null))
      throw new Error("sandbox header row is unavailable");
    return row;
  })();
  headers.catch(() => {
    headers = undefined;
  });
  return headers;
}

function fileServer() {
  server ??= (async () => {
    const read = async (version, path) => {
      const response = await fetch(
        new URL(path, runtimeImageBase(version, IMAGE_BASE, self.location.href)),
      );
      if (!response.ok) throw new BrowserImageError("pack-unreadable");
      return new Uint8Array(await response.arrayBuffer());
    };
    return imageFileServer({
      origin: self.location.origin,
      imageBase: IMAGE_BASE,
      readBoot: (version) => read(version, "boot.json"),
      readyFile,
      readPack: (pack, version) =>
        servedPacks(
          (path) => read(version, path),
          (bytes) => fzstd.decompress(bytes),
        )(pack),
    });
  })();
  server.catch(() => {
    server = undefined;
  });
  return server;
}
