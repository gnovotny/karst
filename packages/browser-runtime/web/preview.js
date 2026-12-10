// The browser runtime's preview path. The preview Service Worker
// (`src/preview-service-worker.js`, unchanged) forwards guest requests to the route owner the
// page registered with `karst-preview:http-register`: `createPreviewForwarder`, which sends each request to
// the service process's serving over its own MessagePort (`requestOverPort`). The server records these
// requests' peer as `preview` (page-forwarded, never in-runtime).
//
// `createPreview` follows the runtime's `http-serve`/`http-unserve` events: the route exists
// exactly while something serves that port, and `close()` withdraws it on stop.
import { BROWSER_IMAGE_BASE, BROWSER_PREVIEW_ROOT } from "./browser-layout.js";
import { KARSTBOX_GUEST_COOKIES } from "./browser-storage.js";
import { connectLocalPreviewHost } from "./preview-host.js";
import { createCookieJar } from "./preview-http.js";
import { Request } from "./fetch-classes.js";
import { requestOverPort } from "./protocol.js";

/** The preview host's files in the image (`PREVIEW_ROOT`, `preview-host-files.ts`). */
const IMAGE_PREVIEW_ROOT = "host/preview/";
/** The port the service process's gateway serves (`karst start --port`). */
export const BROWSER_RUNTIME_SERVING_PORT = 3000;
/** Framing headers the forwarder replaces; `Host` comes from the page URL. */
const REQUEST_DROPPED = new Set(["host", "connection", "content-length", "transfer-encoding"]);
/** Hop-by-hop response headers the forwarder drops, and `set-cookie`, which the jar keeps. */
const RESPONSE_DROPPED = new Set([
  "set-cookie",
  "connection",
  "transfer-encoding",
  "trailer",
  "keep-alive",
  "upgrade",
]);
const NO_BODY = new Set([204, 205, 304]);

function describe(error) {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error?.code === "string"
      ? error.code
      : typeof error?.cause?.code === "string"
        ? error.cause.code
        : undefined;
  return code === undefined ? message : `${code}: ${message}`;
}

function malformed(what) {
  return new Error(`preview HTTP ${what} is malformed`);
}

/**
 * The request for one `karst-preview:http-request`: the page URL's Host, every other header, and the
 * jar's cookies for its path.
 */
function requestOf(message, jar, signal) {
  const url = new URL(message.url);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    typeof message.method !== "string" ||
    typeof message.path !== "string" ||
    !message.path.startsWith("/")
  ) {
    throw malformed("request");
  }
  const target = new URL(message.path, url.origin);
  if (target.origin !== url.origin) throw malformed("request");
  const headers = [];
  for (const entry of message.headers ?? []) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== "string" ||
      typeof entry[1] !== "string"
    ) {
      throw malformed("header");
    }
    if (!REQUEST_DROPPED.has(entry[0].toLowerCase())) headers.push([entry[0], entry[1]]);
  }
  headers.push(["host", url.host]);
  const body =
    message.body instanceof Uint8Array ? message.body : new Uint8Array(message.body ?? 0);
  return new Request(target, {
    method: message.method,
    headers: jar.apply(headers, target.pathname),
    signal,
    ...(body.byteLength > 0 ? { body } : {}),
  });
}

/**
 * The route owner's request handling for one registration: `http-request` → `requestOverPort` on a
 * port from `connect()`, the response → `http-headers`, each `http-pull` → one body read →
 * `http-chunk` or `http-end`, `http-cancel` → abort and cancel. Cookies go through `jar`: a
 * request waits for its stored cookies, and an answer's headers wait until its cookies are stored.
 */
export function createPreviewForwarder({ connect, send, jar = createCookieJar() }) {
  const requests = new Map();
  let stopped = false;

  function close(state) {
    if (state.closed) return;
    state.closed = true;
    requests.delete(state.id);
    state.abort.abort();
    state.reader?.cancel().catch(() => {});
  }

  function sendFor(state, type, fields = {}) {
    if (state.closed || stopped) return;
    try {
      send({
        type: `karst-preview:http-${type}`,
        serverId: state.serverId,
        requestId: state.id,
        ...fields,
      });
    } catch {
      close(state);
    }
  }

  async function start(state, message) {
    try {
      await jar.ready;
      const request = requestOf(message, jar, state.abort.signal);
      const response = await requestOverPort(connect(), request, { signal: state.abort.signal });
      if (state.closed || stopped) {
        response.body?.cancel().catch(() => {});
        return;
      }
      const headers = [...response.headers];
      await jar.receive(headers, new URL(request.url).pathname);
      const noBody = request.method === "HEAD" || NO_BODY.has(response.status);
      state.reader = response.body?.getReader();
      state.headersReady = true;
      sendFor(state, "headers", {
        status: response.status,
        statusText: response.statusText,
        headers: headers.filter(([name]) => !RESPONSE_DROPPED.has(name.toLowerCase())),
        noBody,
      });
      if (noBody) {
        sendFor(state, "end");
        close(state);
      }
    } catch (error) {
      sendFor(state, "error", { error: describe(error) });
      close(state);
    }
  }

  async function pull(state) {
    try {
      const next = state.reader === undefined ? { done: true } : await state.reader.read();
      if (next.done) {
        sendFor(state, "end");
        close(state);
      } else {
        sendFor(state, "chunk", { body: next.value });
      }
    } catch (error) {
      sendFor(state, "error", { error: describe(error) });
      close(state);
    } finally {
      state.pulling = false;
    }
  }

  return Object.freeze({
    handle(message) {
      if (stopped || typeof message?.requestId !== "string") return;
      if (message.type === "karst-preview:http-request") {
        if (requests.has(message.requestId)) return;
        const state = {
          id: message.requestId,
          serverId: message.serverId,
          abort: new AbortController(),
          reader: undefined,
          closed: false,
          pulling: false,
          headersReady: false,
        };
        requests.set(state.id, state);
        void start(state, message);
      } else if (message.type === "karst-preview:http-pull") {
        const state = requests.get(message.requestId);
        if (!state || state.serverId !== message.serverId || !state.headersReady || state.pulling)
          return;
        state.pulling = true;
        void pull(state);
      } else if (message.type === "karst-preview:http-cancel") {
        const state = requests.get(message.requestId);
        if (state?.serverId === message.serverId) close(state);
      }
    },
    close() {
      stopped = true;
      for (const state of [...requests.values()]) close(state);
    },
  });
}

/**
 * The sandbox capabilities a preview frame gets by default. Helm renders in the frame, and its
 * sign-in links open provider pages that set COOP, which a still-sandboxed tab refuses; with
 * `allow-same-origin` and `allow-scripts` the sandbox confines nothing a popup could escape.
 */
const IFRAME_SANDBOX = Object.freeze([
  "allow-downloads",
  "allow-forms",
  "allow-modals",
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  "allow-same-origin",
  "allow-scripts",
]);

/**
 * A preview frame for `url`: `title`, `className`, and `sandbox` (capabilities, or `false` for none).
 */
export function createPreviewIframe(url, options = {}) {
  const iframe = document.createElement("iframe");
  iframe.src = url;
  iframe.title = options.title ?? "Karst preview";
  if (options.className !== undefined) iframe.className = options.className;
  const capabilities = options.sandbox === undefined ? IFRAME_SANDBOX : options.sandbox;
  if (capabilities !== false) for (const capability of capabilities) iframe.sandbox.add(capability);
  return iframe;
}

/** How long the separate preview origin's host document may take to load and connect. */
const REMOTE_HOST_TIMEOUT_MS = 30_000;

/**
 * The separate preview origin's route host: a hidden `BROWSER_PREVIEW_ROOT` `host.html` document of that origin
 * owns the routes and registers the preview Service Worker there; this page talks to it over one
 * MessagePort. The document stays for the page's lifetime.
 */
export async function connectRemotePreviewHost(origin, timeoutMs = REMOTE_HOST_TIMEOUT_MS) {
  if (!globalThis.document?.body)
    throw new Error(
      "KST_PREVIEW_HOST_UNAVAILABLE: the preview host needs this page's document body",
    );
  const iframe = document.createElement("iframe");
  const url = new URL(`${BROWSER_PREVIEW_ROOT}host.html`, origin);
  url.searchParams.set("parentOrigin", location.origin);
  iframe.src = url.href;
  iframe.hidden = true;
  iframe.tabIndex = -1;
  iframe.setAttribute("aria-hidden", "true");
  let timer;
  const bounded = (promise, what) =>
    Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`KST_PREVIEW_HOST_UNAVAILABLE: the preview host at ${origin} ${what}`),
            ),
          timeoutMs,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  const loaded = new Promise((resolve, reject) => {
    iframe.addEventListener("load", () => resolve(), { once: true });
    iframe.addEventListener(
      "error",
      () =>
        reject(
          new Error(`KST_PREVIEW_HOST_UNAVAILABLE: the preview host at ${origin} failed to load`),
        ),
      { once: true },
    );
  });
  document.body.append(iframe);
  try {
    await bounded(loaded, "did not load");
    if (!iframe.contentWindow)
      throw new Error(`KST_PREVIEW_HOST_UNAVAILABLE: the preview host at ${origin} has no window`);
    const channel = new MessageChannel();
    const ready = new Promise((resolve, reject) => {
      channel.port1.addEventListener("message", ({ data }) => {
        if (data?.type === "karst-preview:http-host-ready") resolve();
        else if (data?.type === "karst-preview:http-host-error") {
          reject(
            new Error(
              `KST_PREVIEW_HOST_UNAVAILABLE: ${typeof data.error === "string" ? data.error : "the preview host failed"}`,
            ),
          );
        }
      });
      channel.port1.start();
    });
    iframe.contentWindow.postMessage({ type: "karst-preview:http-host-connect" }, origin, [
      channel.port2,
    ]);
    await bounded(ready, "did not connect");
    return {
      origin,
      worker: {
        postMessage: (message, transfer = []) => channel.port1.postMessage(message, transfer),
      },
    };
  } catch (error) {
    iframe.remove();
    throw error;
  }
}

/** One host document per separate preview origin for the page's lifetime; a failed one is not kept. */
const remoteHosts = new Map();

/**
 * This page's own origin is served by the local host, which registers the preview Service Worker
 * beneath `previewRoot`; any other origin by its host document.
 */
function connectPreviewHost(origin, previewRoot) {
  if (origin === globalThis.location?.origin) return connectLocalPreviewHost(origin, previewRoot);
  let host = remoteHosts.get(origin);
  if (host === undefined) {
    host = connectRemotePreviewHost(origin);
    remoteHosts.set(origin, host);
    host.catch(() => {
      if (remoteHosts.get(origin) === host) remoteHosts.delete(origin);
    });
  }
  return host;
}

/** The guest's cookies with an expiry, in IndexedDB `KARSTBOX_GUEST_COOKIES` on the page origin. */
function indexedDbCookieStore(indexedDB) {
  const transaction = (mode, work) =>
    new Promise((resolve, reject) => {
      const opening = indexedDB.open(KARSTBOX_GUEST_COOKIES, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore("cookies");
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const database = opening.result;
        const done = (settle) => {
          database.close();
          settle();
        };
        const tx = database.transaction("cookies", mode);
        const request = work(tx.objectStore("cookies"));
        tx.oncomplete = () => done(() => resolve(request.result));
        tx.onerror = tx.onabort = () => done(() => reject(tx.error));
      };
    });
  return Object.freeze({
    load: () => transaction("readonly", (store) => store.get("jar")).then((jar) => jar ?? []),
    save: (cookies) => transaction("readwrite", (store) => store.put(cookies, "jar")),
  });
}

/** The page's one guest cookie jar, shared by every route it opens; Reset forgets it. */
let pageCookieJar;
function guestCookieJar() {
  pageCookieJar ??= createCookieJar(indexedDbCookieStore(globalThis.indexedDB));
  return pageCookieJar;
}

/** After Reset deleted `KARSTBOX_GUEST_COOKIES`: the next route reads an empty jar. */
export function forgetGuestCookies() {
  pageCookieJar = undefined;
}

/**
 * The preview route for one browser runtime. Feed it the runtime's events (`observe`): an
 * `http-serve` on `port` registers the route with the preview host's Service Worker; its
 * `http-unserve` (also reported when the serving process exits or the runtime stops) withdraws it
 * with `karst-preview:http-close`. `connectHttp` is the runtime's; `origin` is the preview origin,
 * this page's own (single origin) or a separate one. On this page's own origin the preview Service
 * Worker is the runtime image's (`imageVersion` beneath `imageBase`), at a URL naming that image, so
 * neither a rollout nor a later redeploy can hand this page another image's worker.
 */
export function createPreview({
  connectHttp,
  imageVersion,
  imageBase = BROWSER_IMAGE_BASE,
  origin = globalThis.location?.origin,
  port = BROWSER_RUNTIME_SERVING_PORT,
  connectHost = (origin) =>
    connectPreviewHost(origin, `${imageBase}${imageVersion}/${IMAGE_PREVIEW_ROOT}`),
  onEvent = () => {},
  jar = guestCookieJar(),
}) {
  if (typeof imageVersion !== "string" || imageVersion === "")
    throw new TypeError("createPreview needs the runtime's imageVersion");
  const report = (event) => {
    try {
      onEvent(event);
    } catch {
      /* observer only */
    }
  };
  let route;

  function open(event) {
    const channel = new MessageChannel();
    const state = {
      serverId: event.serverId,
      id: `thin-${crypto.randomUUID()}`,
      channel,
      closed: false,
    };
    state.forwarder = createPreviewForwarder({
      connect: () => connectHttp(event.host, port),
      send: (message) => channel.port1.postMessage(message),
      jar,
    });
    channel.port1.addEventListener("message", (message) => {
      const data = message.data;
      if (state.closed) return;
      if (data?.type === "karst-preview:http-ready" && data.serverId === state.id) {
        report({ type: "preview-ready", serverId: state.serverId, routeId: state.id });
      } else if (data?.type === "karst-preview:http-error" && typeof data.requestId !== "string") {
        // The Service Worker refused the registration; the host already dropped the route.
        report({ type: "preview-error", serverId: state.serverId, error: String(data.error) });
        if (route === state) route = undefined;
        drop(state);
      } else {
        state.forwarder.handle(data);
      }
    });
    channel.port1.start();
    state.registered = (async () => {
      try {
        const host = await connectHost(origin);
        if (state.closed) return;
        host.worker.postMessage({ type: "karst-preview:http-register", serverId: state.id }, [
          channel.port2,
        ]);
      } catch (error) {
        report({
          type: "preview-error",
          serverId: state.serverId,
          error: describe(error),
          // The preview Service Worker's script, an image file, did not load (`preview-host.js`).
          ...(error?.workerScriptUnavailable === true ? { workerScriptUnavailable: true } : {}),
        });
        if (route === state) route = undefined;
        drop(state);
      }
    })();
    return state;
  }

  function drop(state) {
    state.closed = true;
    state.forwarder.close();
    state.channel.port1.close();
  }

  function withdraw() {
    const state = route;
    if (state === undefined) return;
    route = undefined;
    state.closed = true;
    state.forwarder.close();
    try {
      state.channel.port1.postMessage({ type: "karst-preview:http-close", serverId: state.id });
    } catch {
      /* the host is gone */
    }
    // Let the host relay `http-close` before the owner port closes.
    setTimeout(() => state.channel.port1.close(), 0);
  }

  return Object.freeze({
    observe(event) {
      if (event?.type === "http-serve" && event.port === port && route === undefined)
        route = open(event);
      else if (
        event?.type === "http-unserve" &&
        route !== undefined &&
        event.serverId === route.serverId
      )
        withdraw();
    },
    /** Settles once the current route's registration was posted or failed. */
    registered: () => route?.registered ?? Promise.resolve(),
    close: withdraw,
  });
}
