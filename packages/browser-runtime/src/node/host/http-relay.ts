// The guest's redirect mode, applied on the page one hop at a time (`followRedirects`), and the HTTP
// relay's hop (`relayHop`; its handler is `src/http-relay-handler.js`): one `POST <relay>` envelope.
// Neither relay follows a redirect for the guest, so each hop is sent, and admitted, on its own.

/** The guest request a relay fetch sends; the body is read whole, as the page's `fetch` does. */
export interface RelayRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly redirect: RequestRedirect;
  readonly body: ArrayBuffer | undefined;
}

/** One request on the wire: the guest's, or a redirect hop as the redirect rules left it. */
export interface Hop {
  readonly url: string;
  readonly method: string;
  readonly headers: [string, string][];
  readonly body: ArrayBuffer | undefined;
}

/** One hop's response, before the redirect mode applies. */
export interface HopAnswer {
  readonly status: number;
  readonly statusText: string;
  readonly headers: [string, string][];
  /** epoxy's raw headers (each name to every value), for a hop sent over WISP. */
  readonly rawHeaders?: unknown;
  readonly body: ReadableStream<Uint8Array> | null;
}

export interface RelayAnswer extends HopAnswer {
  readonly url: string;
  readonly redirected: boolean;
}

/** Request headers that never follow a redirect to another origin (as undici). */
const CROSS_ORIGIN_DROPPED = new Set(["authorization", "cookie", "proxy-authorization"]);

/** As the fetch standard: more than 20 redirects is a network error. */
const MAX_REDIRECTS = 20;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
/** Statuses whose response has no body (`Response` refuses one with them). */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);
/** Request headers that describe the body, dropped with it when a redirect turns the method into GET. */
const BODY_HEADERS = new Set([
  "content-encoding",
  "content-language",
  "content-location",
  "content-type",
]);

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * A relay refusal as the guest sees it: a refused host is `EACCES`, as on the WISP relay, and a 429
 * (the rate rule in front of the relay, which answers no envelope) is `relay-rate-limited`.
 */
async function refusal(answer: Response, url: URL, relay: string): Promise<Error> {
  let body: { code?: unknown; message?: unknown } = {};
  try {
    body = await answer.json();
  } catch {}
  const message = typeof body.message === "string" ? body.message : `HTTP ${answer.status}`;
  if (body.code === "relay-host-refused")
    return coded("EACCES", `connect EACCES ${url.host}: ${message}`);
  return coded(
    answer.status === 429
      ? "relay-rate-limited"
      : typeof body.code === "string"
        ? body.code
        : "relay-failed",
    `the HTTP relay at ${relay} answered ${answer.status} for ${url.host}: ${message}`,
  );
}

/** Sends `hop` over the HTTP relay at `relay` as one envelope; `send` is the page's `fetch`. */
export async function relayHop(
  relay: string,
  hop: Hop,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<HopAnswer> {
  const answer = await send(relay, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-karst-relay-url": hop.url,
      "x-karst-relay-method": hop.method,
      "x-karst-relay-headers": JSON.stringify(hop.headers),
    },
    ...(hop.body === undefined ? {} : { body: hop.body }),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  const status = Number(answer.headers.get("x-karst-relay-status"));
  if (answer.status !== 200 || !Number.isInteger(status) || status < 200 || status > 599)
    throw await refusal(answer, new URL(hop.url), relay);
  return {
    status,
    statusText: answer.headers.get("x-karst-relay-status-text") ?? "",
    headers: JSON.parse(answer.headers.get("x-karst-relay-headers") ?? "[]") as [string, string][],
    body: answer.body,
  };
}

/**
 * Sends `request` one hop at a time with `send`, which chooses each hop's relay, and applies its
 * redirect mode: `manual` answers the 3xx, `error` refuses it, `follow` sends the next hop.
 */
export async function followRedirects(
  request: RelayRequest,
  send: (hop: Hop) => Promise<HopAnswer>,
): Promise<RelayAnswer> {
  let url = new URL(request.url);
  let method = request.method;
  let headers = request.headers.map(([name, value]) => [name, value] as [string, string]);
  let body = request.body;
  for (let hop = 0; ; hop++) {
    const answer = await send({ url: url.href, method, headers, body });
    const { status } = answer;
    const location = answer.headers.find(([name]) => name.toLowerCase() === "location")?.[1];
    if (!REDIRECT_STATUS.has(status) || location === undefined || request.redirect === "manual") {
      const empty = NULL_BODY_STATUS.has(status) || method === "HEAD";
      if (empty) void answer.body?.cancel().catch(() => {});
      return { ...answer, url: url.href, redirected: hop > 0, body: empty ? null : answer.body };
    }
    void answer.body?.cancel().catch(() => {});
    if (request.redirect === "error")
      throw coded("redirect-refused", `unexpected redirect from ${url.host}: redirect is "error"`);
    if (hop + 1 > MAX_REDIRECTS)
      throw coded("redirect-limit", `more than ${MAX_REDIRECTS} redirects from ${request.url}`);
    const next = new URL(location, url);
    if (
      ((status === 301 || status === 302) && method === "POST") ||
      (status === 303 && method !== "GET" && method !== "HEAD")
    ) {
      method = "GET";
      body = undefined;
      headers = headers.filter(([name]) => !BODY_HEADERS.has(name.toLowerCase()));
    }
    // A credential never follows a redirect to another origin.
    if (next.origin !== url.origin)
      headers = headers.filter(([name]) => !CROSS_ORIGIN_DROPPED.has(name.toLowerCase()));
    url = next;
  }
}
