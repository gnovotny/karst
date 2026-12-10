import { previewRequestHeaders } from "./preview-http.js";
import {
  BROWSER_GUEST_CACHE_PREFIX,
  BROWSER_PREVIEW_ROOT,
  BROWSER_RELEASE_MODULE_ROOT,
  BROWSER_SHELL_ASSET_ROOT,
  isBrowserHostPath,
  browserRequestRefusal,
} from "../../os/src/browser-layout.js";

// The preview HTTP service worker. The host document keeps
// the sandbox owner port across idle worker restarts; this worker streams each response by pull.
//
// One guest server at a time. Each route records its top launcher or remote hidden-host client
// that registered it. A registration while a route is active is refused while that owner is still a
// live client: a second live sandbox (karstbox's one-tab lock keeps a second tab from starting
// one). When the owner is gone, because the sandbox page was reloaded or closed without closing its
// server, nothing can answer on its route, and the new registration replaces it.
const scope = globalThis;
const REQUEST_TIMEOUT_MS = 300_000;
// While a route has requests in flight, how often the worker asks whether its owner is still open.
// A gone owner answers nothing, and Chrome holds a new worker version behind one with requests in
// flight even after skipWaiting, so a tab reloaded after a redeploy could not start.
const OWNER_CHECK_MS = 2_000;
// Names this running instance. A host tells an ask from the instance it already serves, which needs
// no new bridge, from an ask by a restarted one, which lost its bridge.
const instance = crypto.randomUUID();
let activeRoute;
let recovery;
let endRecovery;
const originMode = new URL(scope.location.href).searchParams.get("originMode") ?? "single";
/** The header every HTTP relay envelope carries (`http-relay-handler.js`). */
const RELAY_URL_HEADER = "x-karst-relay-url";
// Guest documents embed third-party images without CORP (GAPS #973). COEP `credentialless` loads
// them without credentials and keeps cross-origin isolation; WebKit does not implement it and would
// treat it as no COEP, which the isolated launcher refuses to embed, so WebKit keeps `require-corp`.
const embedderPolicy = isWebKit(scope.navigator?.userAgent ?? "")
  ? "require-corp"
  : "credentialless";
/** The header row this worker adds to every guest response (`receiveResponse`). */
const ADDED_HEADERS = [
  ["cross-origin-embedder-policy", embedderPolicy],
  ["cross-origin-opener-policy", "same-origin"],
  ["cross-origin-resource-policy", "cross-origin"],
];
// Guest responses whose URL names their bytes: the project's link, registration and extension
// modules and interpreted units (`/m/b3-<hex>.js|json`), its stylesheet and its style index. Every
// new document asks the guest for them again; the guest cache answers them instead. `/m/debug/` and
// every stable path stay out. 32 hex digits: `CANONICAL_DIGEST_HEX_LENGTH` (`@karst/crypto`).
const GUEST_CONTENT_PATH =
  /^\/(?:m\/b3-[0-9a-f]{32}\.(?:js|json)|__karst\/stylesheet\/[0-9a-f]{32}|assets\/style-index\.v\d+\.[0-9a-f]{32}\.json)$/u;
/**
 * Bump on any change to what is kept or to what a kept answer must hold (`keepable`, the stored
 * headers): the cache is renamed, and the first open in a worker's life deletes the old one.
 */
const GUEST_CACHE_FORMAT = "v1";
// The name also holds the added row, so a changed row misses instead of serving stale headers.
const GUEST_CACHE = `${BROWSER_GUEST_CACHE_PREFIX}${GUEST_CACHE_FORMAT}-${rowDigest(ADDED_HEADERS)}`;
/** Each edit adds entries; a write past this many deletes the oldest, down to `GUEST_CACHE_KEPT`. */
const GUEST_CACHE_ENTRIES = 1024;
/** Below the bound, so a trim's `keys()` runs about once per 256 writes. */
const GUEST_CACHE_KEPT = 768;
/** The guest cache, opened once per worker life (`guestCache`). */
let guestCacheOpen;
/** The guest cache's entries at its last count plus this worker's writes since; unset until counted. */
let guestEntries;
let guestTrim;
let guestTrimAgain = false;

scope.addEventListener("install", (event) => event.waitUntil(scope.skipWaiting()));
scope.addEventListener("activate", (event) => event.waitUntil(scope.clients.claim()));
scope.addEventListener("message", (event) => {
  const message = event.data;
  if (message?.type !== "karst-preview:http-register") return;
  const port = event.ports[0];
  if (!port || typeof message.serverId !== "string") return;
  const owner = typeof event.source?.id === "string" ? event.source.id : undefined;
  event.waitUntil(
    (async () => {
      // A route this instance forgot is not looked for here: the one-tab lock keeps other tabs from
      // holding one, the registering host refuses a second server of its own, and asking would wait
      // out any tab that cannot answer (no listener yet, on the lock screen, frozen).
      const checked = activeRoute;
      // A registration that arrived during the owner check replaced the route checked: refuse, so
      // two registrations racing for a gone owner's route do not replace each other in turn.
      if ((checked && (await ownerLive(checked))) || activeRoute !== checked) {
        port.postMessage({
          type: "karst-preview:http-error",
          serverId: message.serverId,
          error: "this service worker already exposes another guest server",
        });
        port.close();
        return;
      }
      if (checked) closeRoute(checked.id);
      registerRoute(message.serverId, port, owner);
    })(),
  );
});

/** A route with no recorded owner counts as live: only an owner proven gone releases its route. */
async function ownerLive(route) {
  if (route.owner === undefined) return true;
  return (await scope.clients.get(route.owner)) !== undefined;
}

function registerRoute(id, port, owner) {
  const route = { id, port, owner, pending: new Map(), ownerWatch: undefined };
  activeRoute = route;
  port.addEventListener("message", (event) => receiveResponse(route, event.data));
  port.start();
  port.postMessage({ type: "karst-preview:http-ready", serverId: id, worker: instance });
  endRecovery?.();
  return route;
}

/**
 * The route for a request that found none. It settles as soon as a route exists, whoever supplied
 * it, or once no host can supply one: a tab that never answers delays only a request no route serves.
 */
function recoverRoute() {
  if (activeRoute) return Promise.resolve(activeRoute);
  recovery ??= new Promise((resolve) => {
    const end = () => {
      if (endRecovery === end) recovery = endRecovery = undefined;
      resolve(activeRoute);
    };
    endRecovery = end;
    askHosts().then(end, end);
  });
  return recovery;
}

async function askHosts() {
  const clients = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  const hosts = clients.filter((client) => {
    const path = new URL(client.url).pathname;
    return originMode === "single"
      ? client.frameType === "top-level" && !isBrowserHostPath(path)
      : path === `${BROWSER_PREVIEW_ROOT}host.html`;
  });
  await Promise.all(
    hosts.map(
      (client) =>
        new Promise((resolve) => {
          const channel = new MessageChannel();
          const finish = () => {
            clearTimeout(timer);
            channel.port1.close();
            resolve();
          };
          const timer = setTimeout(finish, 5_000);
          channel.port1.onmessage = (event) => {
            const port = event.ports[0];
            if (port && typeof event.data?.serverId === "string") {
              if (!activeRoute) registerRoute(event.data.serverId, port, client.id);
              else port.close();
            }
            finish();
          };
          client.postMessage({ type: "karst-preview:http-recover", worker: instance }, [
            channel.port2,
          ]);
        }),
    ),
  );
}

scope.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== scope.location.origin) return;
  // Root scope also controls the launcher and its blob Workers. Reserve host and verified image
  // requests before respondWith or asynchronous route discovery.
  const document = event.request.destination === "document";
  const frame = event.request.destination === "iframe";
  const host = isBrowserHostPath(url.pathname);
  // A warm separate-origin launch navigates this preview host document under an existing
  // preview controller. It is a host endpoint, never an admitted project document.
  const remoteHost =
    originMode === "separate" && url.pathname === `${BROWSER_PREVIEW_ROOT}host.html`;
  // Top-level guest paths are launcher entry points. Leave their network response
  // to the host server, even while another tab owns a live project route.
  if (originMode === "single" && document && !host) return;
  if (frame && host && !remoteHost) {
    event.respondWith(requestRefusal("host-navigation", url.pathname));
    return;
  }
  if (host) return;
  // The page's HTTP relay envelopes (`src/node/host/http-relay.ts`, at the page configuration's
  // `network.http` path) are the host server's: the guest serves no relay.
  if (event.request.headers.has(RELAY_URL_HEADER)) return;
  // Release library modules and shell assets are immutable files the host serves from the image.
  // Left to the network, they get the HTTP cache and the code cache, which a synthetic Response
  // never gets.
  if (
    url.pathname.startsWith(BROWSER_RELEASE_MODULE_ROOT) ||
    url.pathname.startsWith(BROWSER_SHELL_ASSET_ROOT)
  )
    return;
  const content = event.request.method === "GET" && GUEST_CONTENT_PATH.test(url.pathname);
  event.respondWith(
    (async () => {
      // Straight from `match()`: Chrome gives a rewrapped response no code cache. A failed read only
      // loses the saving.
      const hit = content
        ? await guestCache(event)
            .then((cache) => cache?.match(url.href))
            .catch(() => undefined)
        : undefined;
      if (hit !== undefined) return hit;
      const route = activeRoute ?? (await recoverRoute());
      if (!route) return requestRefusal("route-unavailable", url.pathname);
      const response = await forwardRequest(route, event.request, url, event.clientId);
      // `put` consumes its Response, so the write reads a clone. A failed write only loses the saving.
      if (content && keepable(response))
        event.waitUntil(
          keepGuestResponse(event, url.href, response.clone()).catch(() => undefined),
        );
      return response;
    })(),
  );
});

/**
 * The guest cache, or undefined when it cannot be opened, opened once per worker life. A Reset that
 * deletes it meanwhile leaves this worker its handle: hits still give the bytes their URL names, and
 * writes are lost until the worker restarts. The first open deletes every other guest cache (another
 * format's or header row's), after that open and without holding up the answer.
 */
function guestCache(event) {
  if (guestCacheOpen === undefined) {
    const cache = scope.caches.open(GUEST_CACHE).catch(() => undefined);
    guestCacheOpen = cache;
    event.waitUntil(
      cache
        .then(() => scope.caches.keys())
        .then((names) =>
          Promise.all(
            names
              .filter((name) => name.startsWith(BROWSER_GUEST_CACHE_PREFIX) && name !== GUEST_CACHE)
              .map((name) => scope.caches.delete(name)),
          ),
        )
        .catch(() => undefined),
    );
  }
  return guestCacheOpen;
}

/**
 * Only a 200 the guest marked immutable and none of private, no-store and no-cache, so a response
 * the gate holds per caller (`/m/debug/` with auth on is `private, no-store`) never answers a later
 * caller.
 */
function keepable(response) {
  if (response.status !== 200) return false;
  const directives = (response.headers.get("cache-control") ?? "")
    .toLowerCase()
    .split(",")
    .map((directive) => directive.trim());
  return (
    directives.includes("immutable") &&
    !directives.includes("private") &&
    !directives.includes("no-store") &&
    !directives.includes("no-cache")
  );
}

async function keepGuestResponse(event, key, response) {
  const cache = await guestCache(event);
  if (cache === undefined) return;
  await cache.put(key, response);
  if (guestEntries !== undefined) guestEntries += 1;
  if (guestTrim !== undefined) guestTrimAgain = true;
  else if (guestEntries === undefined || guestEntries > GUEST_CACHE_ENTRIES)
    await trimGuestCache(cache);
}

/**
 * Counts the entries and, past `GUEST_CACHE_ENTRIES`, deletes the oldest down to `GUEST_CACHE_KEPT`
 * (`keys()` lists them in the order they were written). One trim runs at a time; a write that lands
 * during it runs it again, so the count never misses a write.
 */
function trimGuestCache(cache) {
  guestTrim = (async () => {
    do {
      guestTrimAgain = false;
      const keys = await cache.keys();
      const excess = keys.length > GUEST_CACHE_ENTRIES ? keys.length - GUEST_CACHE_KEPT : 0;
      if (excess > 0) await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
      guestEntries = keys.length - excess;
    } while (guestTrimAgain);
  })().finally(() => {
    guestTrim = undefined;
  });
  return guestTrim;
}

/** FNV-1a: it tells this worker's rows apart, and nothing depends on it resisting a forged row. */
function rowDigest(row) {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(row)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Safari, and every iOS browser: WebKit engines report AppleWebKit without a Chrome/Chromium token. */
function isWebKit(userAgent) {
  return /AppleWebKit\//u.test(userAgent) && !/(?:Chrome|Chromium)\//u.test(userAgent);
}

function requestRefusal(reason, path) {
  return new Response(JSON.stringify(browserRequestRefusal(reason, path)), {
    status: reason === "route-unavailable" ? 503 : 403,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cross-origin-embedder-policy": embedderPolicy,
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "cross-origin",
    },
  });
}

function failResponse(error) {
  return new Response(error instanceof Error ? error.message : String(error), {
    status: 502,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cross-origin-embedder-policy": embedderPolicy,
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "cross-origin",
    },
  });
}

function armTimeout(route, state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    fail(route, state, new Error(`guest HTTP request was idle for ${REQUEST_TIMEOUT_MS}ms`));
    route.port.postMessage({
      type: "karst-preview:http-cancel",
      serverId: route.id,
      requestId: state.id,
    });
  }, REQUEST_TIMEOUT_MS);
}

function finish(route, state) {
  clearTimeout(state.timer);
  state.request?.signal.removeEventListener("abort", state.abort);
  route.pending.delete(state.id);
}

function fail(route, state, error) {
  if (!route.pending.has(state.id)) return;
  finish(route, state);
  if (state.controller) state.controller.error(error);
  else state.reject(error);
}

async function forwardRequest(route, request, url, clientId) {
  const requestId = crypto.randomUUID();
  let body;
  let headers;
  try {
    [body, headers] = await Promise.all([
      request.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
      previewRequestHeaders(request, url, clientId, (id) => scope.clients.get(id)),
    ]);
  } catch (error) {
    return failResponse(error);
  }
  if (activeRoute !== route) return failResponse(new Error("the preview server was closed"));
  if (request.signal.aborted) return failResponse(new Error("preview HTTP request was cancelled"));
  const response = new Promise((resolve, reject) => {
    const state = {
      id: requestId,
      request,
      resolve,
      reject,
      controller: undefined,
      awaiting: false,
      timer: undefined,
      abort: undefined,
    };
    state.abort = () => {
      fail(route, state, new Error("preview HTTP request was cancelled"));
      route.port.postMessage({ type: "karst-preview:http-cancel", serverId: route.id, requestId });
    };
    request.signal.addEventListener("abort", state.abort, { once: true });
    route.pending.set(requestId, state);
    armTimeout(route, state);
    watchOwner(route);
  });
  route.port.postMessage(
    {
      type: "karst-preview:http-request",
      serverId: route.id,
      requestId,
      method: request.method,
      path: url.pathname + url.search,
      url: request.url,
      headers,
      body,
    },
    [body.buffer],
  );
  try {
    return await response;
  } catch (error) {
    return failResponse(error);
  }
}

function receiveResponse(route, message) {
  if (message?.type === "karst-preview:http-close" && message.serverId === route.id) {
    closeRoute(route.id);
    return;
  }
  if (message?.serverId !== route.id || typeof message.requestId !== "string") return;
  const state = route.pending.get(message.requestId);
  if (!state) return;
  armTimeout(route, state);
  if (message.type === "karst-preview:http-error") {
    fail(route, state, new Error(message.error));
    return;
  }
  if (message.type === "karst-preview:http-headers") {
    if (state.controller || !Number.isInteger(message.status)) {
      fail(route, state, new Error("preview HTTP response headers are malformed"));
      return;
    }
    const status = message.status;
    const bodyAllowed =
      status >= 200 &&
      status !== 204 &&
      status !== 205 &&
      status !== 304 &&
      state.request.method !== "HEAD";
    const headers = new Headers(message.headers);
    for (const [name, value] of ADDED_HEADERS) headers.set(name, value);
    if (!bodyAllowed) {
      finish(route, state);
      state.resolve(new Response(null, { status, statusText: message.statusText, headers }));
      return;
    }
    const stream = new ReadableStream({
      start(controller) {
        state.controller = controller;
      },
      pull() {
        if (state.awaiting || !route.pending.has(state.id)) return;
        state.awaiting = true;
        route.port.postMessage({
          type: "karst-preview:http-pull",
          serverId: route.id,
          requestId: state.id,
        });
      },
      cancel() {
        finish(route, state);
        route.port.postMessage({
          type: "karst-preview:http-cancel",
          serverId: route.id,
          requestId: state.id,
        });
      },
    });
    state.resolve(new Response(stream, { status, statusText: message.statusText, headers }));
    return;
  }
  if (message.type === "karst-preview:http-chunk") {
    if (!state.controller || !state.awaiting || !(message.body instanceof Uint8Array)) {
      fail(route, state, new Error("preview HTTP response chunk is malformed"));
      return;
    }
    state.awaiting = false;
    state.controller.enqueue(message.body);
    return;
  }
  if (message.type === "karst-preview:http-end") {
    finish(route, state);
    state.controller?.close();
  }
}

/**
 * Closes `route` once its recorded owner is no longer a client, checking every `OWNER_CHECK_MS`
 * while requests are in flight on it, so a gone page's requests end and the worker goes idle.
 */
function watchOwner(route) {
  if (route.owner === undefined || route.ownerWatch !== undefined) return;
  route.ownerWatch = setInterval(() => {
    if (route.pending.size === 0) {
      clearInterval(route.ownerWatch);
      route.ownerWatch = undefined;
    } else
      void ownerLive(route).then((live) => {
        if (!live) closeRoute(route.id);
      });
  }, OWNER_CHECK_MS);
}

function closeRoute(id) {
  const route = activeRoute;
  if (!route || route.id !== id) return;
  activeRoute = undefined;
  clearInterval(route.ownerWatch);
  for (const state of route.pending.values())
    fail(route, state, new Error("the preview server was closed"));
  route.port.close();
}
