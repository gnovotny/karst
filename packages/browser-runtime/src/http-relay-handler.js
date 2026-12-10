// The HTTP relay's handler (`POST /relay`): the guest's HTTPS calls to subscription hosts, for a page
// whose `network.http` names this path (docs/specs/browser-runtime.md, Network). karstbox's Worker
// serves it; the local dogfood launcher and the relay journey serve it from Node
// (`harness/src/http-relay.ts`). It runs in a Worker: no Node APIs.
//
// Problem: subscription logins and their model calls refuse browser origins (CORS), so the page
// cannot send them itself, and a Worker cannot carry the WISP relay's raw TCP.
// Solution: the page sends each request as an envelope and the Worker sends it, never following a
// redirect, and answers 200 with the upstream answer in an envelope:
//   request:  x-karst-relay-url, x-karst-relay-method, x-karst-relay-headers (JSON [name, value][]),
//             the body as the request's body;
//   response: x-karst-relay-status, x-karst-relay-status-text, x-karst-relay-headers (JSON, with
//             `location` and `set-cookie`), the upstream body streamed through unread.
// The relay admits only `GUEST_RELAY_HOSTS` over `https:` on 443. It refuses, coded as JSON:
// 403 `relay-host-refused`, 403 `relay-origin-refused` (an `Origin` other than its own), 400
// `relay-request-invalid`, 405 `relay-method-refused`, 502 `relay-upstream-failed`.
// It sees plaintext and never logs headers or bodies.
import { relayAdmits } from "../web/guest-relay-hosts.js";

/** Headers the relay never forwards: hop-by-hop ones, and those its own fetch sets. */
const DROPPED_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
]);
/**
 * Upstream headers the envelope leaves out: the coded body's, which the outer response carries
 * instead, and hop-by-hop ones (workerd passes `connection` and `transfer-encoding` on).
 */
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-connection",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function refuse(status, code, message) {
  return Response.json({ code, message }, { status, headers: { "cache-control": "no-store" } });
}

/** The upstream URL when the relay admits it: `https:`, port 443, a listed host, no userinfo. */
export function admittedTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname.endsWith(".") ||
    !relayAdmits(url.hostname)
  )
    return undefined;
  return url;
}

/** The guest's headers from the envelope, without the ones the relay never forwards. */
function forwardedHeaders(value) {
  const list = JSON.parse(value ?? "[]");
  if (!Array.isArray(list)) throw new TypeError("headers must be a list");
  const headers = new Headers();
  for (const entry of list) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new TypeError("header must be a pair");
    const [name, text] = entry;
    if (!DROPPED_REQUEST_HEADERS.has(String(name).toLowerCase()))
      headers.append(String(name), String(text));
  }
  return headers;
}

/**
 * Handles one `POST /relay`. `upstream` is the `fetch` that reaches the host (tests inject one);
 * `env` is the Worker's and is unused.
 */
export async function handleRelay(request, _env, upstream = fetch) {
  if (request.method !== "POST")
    return refuse(405, "relay-method-refused", "the relay accepts only POST");
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return refuse(403, "relay-origin-refused", "the relay answers only its own origin's pages");
  const rawUrl = request.headers.get("x-karst-relay-url");
  const target = rawUrl === null ? undefined : admittedTarget(rawUrl);
  if (target === undefined) {
    let host = "";
    try {
      host = new URL(rawUrl ?? "").host;
    } catch {}
    return refuse(
      403,
      "relay-host-refused",
      `the relay refuses ${host || "this URL"}: it admits only https: on port 443 to its listed hosts`,
    );
  }
  const method = request.headers.get("x-karst-relay-method") ?? "GET";
  let init;
  try {
    const bodyless = method === "GET" || method === "HEAD";
    init = new Request(target, {
      method,
      headers: forwardedHeaders(request.headers.get("x-karst-relay-headers")),
      redirect: "manual",
      signal: request.signal,
      ...(bodyless ? {} : { body: await request.arrayBuffer() }),
    });
  } catch (error) {
    return refuse(400, "relay-request-invalid", `the relay envelope is invalid: ${error.message}`);
  }
  let answer;
  try {
    answer = await upstream(init);
  } catch (error) {
    if (request.signal.aborted) throw error;
    return refuse(
      502,
      "relay-upstream-failed",
      `the relay could not reach ${target.host}: ${error?.message ?? String(error)}`,
    );
  }
  // Each Set-Cookie on its own: workerd's iteration joins them with commas, which Expires contains.
  const inner = [
    ...[...answer.headers].filter(
      ([name]) => name !== "set-cookie" && !DROPPED_RESPONSE_HEADERS.has(name),
    ),
    ...answer.headers.getSetCookie().map((cookie) => ["set-cookie", cookie]),
  ];
  const headers = new Headers({
    "content-type": "application/octet-stream",
    "cache-control": "no-store",
    "x-karst-relay-status": String(answer.status),
    "x-karst-relay-status-text": answer.statusText,
    "x-karst-relay-headers": JSON.stringify(inner),
  });
  // The body stays coded as it came; the browser decodes it by this header.
  const encoding = answer.headers.get("content-encoding");
  if (encoding !== null) headers.set("content-encoding", encoding);
  return new Response(answer.body, { status: 200, headers });
}
