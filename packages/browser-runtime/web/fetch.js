// The browser runtime's process-wide `fetch`. Boot installs it in
// every process and thread before any program code, beside the Node-semantics classes.
//
// Problem: browser-node's own global `fetch` sends every request through its page-owned Epoxy/Wisp
// relay, which the browser runtime does not configure, so it reaches nothing; and Karst's servings
// (the gateway, the host application, the service process's model bridge) are runtime HTTP registrations, not sockets.
// Pi reaches its models only through `fetch` to the model bridge on loopback, and the
// bridge reaches providers through `self.fetch`, the browser's network.
//
// Solution: one `fetch` per process that routes by URL:
// - `http://` to a loopback host (`isLoopbackHost`: 127.0.0.0/8, `localhost` and `*.localhost`,
//   `::1`, IPv4-mapped 127.x, 0.0.0.0, `::`) goes to this runtime's serving at that port
//   (`http.connect`), as a loopback TCP connection would. Nothing serving refuses with
//   `ECONNREFUSED`; a loopback host with any other scheme refuses too, so no request leaves for the
//   machine running the browser.
// - With a guest network relay configured, `https:` to a subscription host (`relayRouted`,
//   `guest-relay-hosts.js`; a subscription bearer to api.anthropic.com or api.openai.com included) goes over it:
//   browser-node's own `fetch` (`relayFetch`), which the page sends over its HTTP relay, or whose TCP
//   and TLS run in epoxy on the page and reach the host through the WISP relay (`[HUMAN]` 2026-10-04,
//   second ruling). Without a relay such a request is refused (`ENETUNREACH`,
//   guest-network-unavailable), never sent through the page.
// - Other `http:`/`https:` URLs are answered by the page's own `fetch` (`fetch` broker op,
//   `pageFetch`), never cached: the browser network,
//   with its CORS and Content Security Policy. Its response is built by the browser, so Set-Cookie
//   is gone from it, as from every browser `fetch` (`[HUMAN]` 2026-10-04).
// Both go over a counted request pair with `requestOverPort`, so responses are the Node-semantics
// `Response` and stream their bodies one pull at a time. Failures reject as Node's `fetch` does:
// `TypeError("fetch failed")` with the coded cause.
//
// A second, relay-routed `fetch` (`relayEveryHost`) sends every non-loopback `http:`/`https:` request
// over the relay and loopback as above; without a relay it refuses those requests (`ENETUNREACH`,
// guest-network-unavailable). Boot exposes it as the layer's `relayFetch` for the service process's agent network
// (`agent.networkRelay`, plan agent-bash-protocol P01); no process's global `fetch` is it.
//
// A program may replace `fetch` and its classes, as in Node. The image's Pi build installs no undici
// `fetch` (its `http-dispatcher.js` is stubbed), so Pi's requests stay on the browser runtime's `fetch`.
import { Request, Response } from "./fetch-classes.js";
import { relayRouted } from "./guest-relay-hosts.js";
import { requestOverPort, setResponseLocation } from "./protocol.js";

/** The schemes the page's `fetch` answers for a guest process. */
const PAGE_SCHEMES = new Set(["http:", "https:"]);
/** A parsed URL's IPv4-mapped IPv6 host (`[::ffff:127.0.0.1]` parses to `[::ffff:7f00:1]`). */
const MAPPED_V4 = /^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/u;

/**
 * Whether a parsed URL's `hostname` names this runtime's loopback: all of 127.0.0.0/8 (the URL
 * parser already normalized `127.1` and the like), `localhost` and any `*.localhost`, with or
 * without a trailing dot, `[::1]`, IPv4-mapped 127.x, and the unspecified `0.0.0.0` and `[::]`,
 * which a connect also reaches locally.
 */
export function isLoopbackHost(hostname) {
  const name = String(hostname).toLowerCase().replace(/\.$/u, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(name)) return true;
  if (name === "0.0.0.0" || name === "[::1]" || name === "[::]") return true;
  const mapped = MAPPED_V4.exec(name);
  return mapped !== null && Number.parseInt(mapped[1], 16) >> 8 === 0x7f;
}
function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

/** Statuses whose response has no body (a body given with one is refused by `Response`). */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

/**
 * One request over the relay: `relayFetch` is browser-node's `fetch`, which takes its own realm's
 * classes, so the request goes as a URL and plain init and its answer comes back as the
 * Node-semantics `Response` with its final URL. The body is read whole first, as for the page.
 */
async function overRelay(relayFetch, request) {
  const bodyless = request.method === "GET" || request.method === "HEAD";
  const body = bodyless ? undefined : await request.arrayBuffer();
  const headers = [...request.headers];
  // As Node's fetch (undici): `user-agent: node` unless the caller set one. Without it epoxy sends a
  // desktop Chrome User-Agent, which platform.claude.com's token endpoint answers 429
  // rate_limit_error, so Claude Pro/Max sign-in never finished.
  if (!request.headers.has("user-agent")) headers.push(["user-agent", "node"]);
  const answer = await relayFetch(request.url, {
    method: request.method,
    headers,
    redirect: request.redirect,
    signal: request.signal,
    ...(body === undefined ? {} : { body }),
  });
  const response = new Response(NULL_BODY_STATUS.has(answer.status) ? null : answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: [...answer.headers],
  });
  return setResponseLocation(response, answer.url || request.url, answer.redirected === true);
}

/**
 * The process-wide fetch uses the same sandbox facade as every other runtime seam. With
 * `relayEveryHost`, every non-loopback `http:`/`https:` request takes the relay route.
 */
export function createRuntimeFetch({ broker, hold, relayFetch, relayEveryHost = false }) {
  return async function fetch(input, init) {
    // As in Node, a pending request keeps the process alive until its answer arrives: the relay
    // path's body read and send hold nothing of their own. The answer's body holds on its own.
    const release = hold();
    try {
      return await send(input, init);
    } finally {
      release();
    }
  };

  async function send(input, init) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const { signal } = request;
    if (signal.aborted) throw signal.reason;
    const loopback = isLoopbackHost(url.hostname);
    if (loopback && url.protocol !== "http:") {
      throw new TypeError("fetch failed", {
        cause: coded(
          "ECONNREFUSED",
          `the browser runtime serves only http:// on loopback, not ${url.protocol}//${url.host}`,
        ),
      });
    }
    const bearer = /^bearer\s+(.*)$/isu.exec(request.headers.get("authorization") ?? "")?.[1];
    // The relay refuses trailing dots. A dotted spelling of a relay-only host must refuse here
    // too: falling through to the page would send the same request outside its required route.
    if (
      url.protocol === "https:" &&
      url.hostname.endsWith(".") &&
      relayRouted(url.hostname.replace(/\.+$/u, ""), { bearer, path: url.pathname })
    ) {
      throw new TypeError("fetch failed", {
        cause: coded(
          "EACCES",
          `connect EACCES ${url.host}: ` + "the guest network relay refuses trailing-dot hostnames",
        ),
      });
    }
    const everyHost = relayEveryHost && !loopback && PAGE_SCHEMES.has(url.protocol);
    if (everyHost && url.hostname.endsWith(".")) {
      throw new TypeError("fetch failed", {
        cause: coded(
          "EACCES",
          `connect EACCES ${url.host}: ` + "the guest network relay refuses trailing-dot hostnames",
        ),
      });
    }
    if (
      everyHost ||
      (url.protocol === "https:" && relayRouted(url.hostname, { bearer, path: url.pathname }))
    ) {
      // A relay-only request never goes through the page's `fetch`: without a relay it is not sent.
      if (relayFetch === undefined) {
        throw new TypeError("fetch failed", {
          cause: coded(
            "ENETUNREACH",
            `connect ENETUNREACH ${url.host}: ` +
              `guest-network-unavailable: ${everyHost ? "this request is routed" : "this host requires"} over the guest ` +
              "network relay, which this runtime does not have",
          ),
        });
      }
      try {
        return await overRelay(relayFetch, request);
      } catch (error) {
        // As Node: an aborted fetch rejects with its signal's reason (the page's abort error
        // crossed a port and is another object).
        if (signal.aborted) throw signal.reason;
        throw new TypeError("fetch failed", { cause: error });
      }
    }
    let end;
    try {
      // Every loopback name reaches the one interface the page keys servings by.
      end = loopback
        ? await broker.request("http.connect", {
            host: "127.0.0.1",
            port: url.port === "" ? 80 : Number(url.port),
          })
        : await broker.request("fetch", { redirect: request.redirect });
    } catch (error) {
      throw new TypeError("fetch failed", { cause: error });
    }
    const link = {
      port: end.port,
      counts: end.counts,
      watch: (onGone) => broker.watchPeer(end.peer, onGone),
    };
    try {
      const response = await requestOverPort(link, request, { signal, hold });
      // A serving's answer is at the URL asked for; the page's carries its own final URL.
      return response.url === "" ? setResponseLocation(response, request.url, false) : response;
    } catch (error) {
      if (signal.aborted && error === signal.reason) throw error;
      throw new TypeError("fetch failed", { cause: error });
    }
  }
}

/**
 * Installs the browser runtime's `fetch` on `target` (boot, before program code) as an ordinary
 * writable global. With `relay` (the runtime has a guest network relay) the `fetch` it replaces,
 * browser-node's own over the relay, answers `relayRouted` hosts. Returns the relay-routed `fetch`
 * (`relayEveryHost`), which refuses every non-loopback request when there is no relay.
 */
export function installRuntimeFetch({ broker, hold, relay = false, target = globalThis }) {
  const relayFetch = relay ? target.fetch : undefined;
  target.fetch = createRuntimeFetch({ broker, hold, relayFetch });
  return createRuntimeFetch({ broker, hold, relayFetch, relayEveryHost: true });
}

/**
 * The page's side of the `fetch` op: one request through the page's own `fetch`. It refuses, coded,
 * what a guest process must not reach through the page: a scheme other than `http:`/`https:`
 * (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE), a loopback host or the page's own origin (`ECONNREFUSED`). The body is read whole
 * first, as the browser refuses a streamed upload over HTTP/1.1; the request is credential-free,
 * as Node's `fetch` has no cookie jar, and never cached, as Node's has no cache. `manual` is refused
 * (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE) before anything is sent: the browser hides a redirect's status and Location (an opaque
 * redirect), so it cannot give the response Node would. A rejected browser `fetch` is coded
 * `page-fetch-failed`, naming what the browser refuses.
 */
export async function pageFetch(
  request,
  redirect,
  { nativeFetch = globalThis.fetch, pageOrigin } = {},
) {
  const url = new URL(request.url);
  if (redirect === "manual") {
    throw coded(
      "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide a manual redirect's response for ${url.href}: ` +
        "the browser hides its status and Location",
    );
  }
  if (!PAGE_SCHEMES.has(url.protocol)) {
    throw coded(
      "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser runtime cannot provide fetch of a ${url.protocol} URL`,
    );
  }
  if (isLoopbackHost(url.hostname) || url.origin === pageOrigin) {
    throw coded(
      "ECONNREFUSED",
      `connect ECONNREFUSED ${url.host}: the browser runtime does not reach ` +
        (url.origin === pageOrigin ? "the page's own origin" : "the browser machine's loopback"),
    );
  }
  const bodyless = request.method === "GET" || request.method === "HEAD";
  const body = bodyless ? undefined : await request.arrayBuffer();
  try {
    return await nativeFetch(request.url, {
      method: request.method,
      headers: [...request.headers],
      redirect,
      credentials: "omit",
      cache: "no-store",
      signal: request.signal,
      ...(body === undefined ? {} : { body }),
    });
  } catch (error) {
    if (request.signal.aborted) throw error;
    // The browser names no cause (`Failed to fetch`); these are the ones a guest can act on.
    throw coded(
      "page-fetch-failed",
      `the page's fetch of ${url.href} failed (${error?.message ?? String(error)}): ` +
        "the browser refuses a host the sandbox CSP (connect-src) does not admit and a cross-origin response without CORS" +
        (redirect === "error" ? ", and this request refuses any redirect" : ""),
    );
  }
}
