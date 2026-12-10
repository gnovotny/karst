/**
 * The agent's `curl` over a host `fetch` (plan `agent-bash-protocol` P01, design
 * `agent-source-shell` §3.5): a just-bash `SecureFetch` that enforces an `AgentBashNetworkV1`
 * itself, passed to the runner as its `fetch`. It is for a host whose `fetch` cannot carry
 * just-bash's own network layer, which asks for `redirect: "manual"` and transports over
 * `guarded-fetch`: the browser runtime's service process, whose page `fetch` refuses a manual redirect (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE) and
 * whose release does not ship `guarded-fetch`. The native host uses just-bash's layer.
 *
 * - `off`: every request is refused.
 * - `full`: any URL and method (as just-bash's `dangerouslyAllowFullInternetAccess`), sent with
 *   `redirect: "follow"`. A request that asks not to follow (`followRedirects: false` or
 *   `maxRedirects: 0`, curl's `--max-redirs 0`) is sent with `redirect: "error"`: the page cannot
 *   return the redirect response itself.
 * - `allowlist`: GET and HEAD to a URL under a prefix, sent with `redirect: "error"`, since a
 *   followed redirect's target cannot be checked before it is sent. A prefix matches as just-bash
 *   matches `allowedUrlPrefixes` (3.6.0): the URL's origin (scheme, host and port) equals the
 *   prefix's; a prefix path ending in `/` matches by string prefix, any other by whole segments
 *   (`/v1` admits `/v1` and `/v1/x`, not `/v10`); a path-scoped prefix refuses a URL path with an
 *   encoded separator, `\`, `;` or a stray `%` within three decodings.
 *
 * A route that answers a redirect itself instead of applying `redirect` (the service process's loopback servings)
 * gets the same rules here: under `allowlist` the redirect is refused; under `full` it is followed
 * through `fetch` again, up to 20 hops or `maxRedirects`, with just-bash's method and credential
 * rules, or returned as is when not following.
 *
 * FILE / COMMENT (HRD-409): under `full` a `curl -X POST` to the loopback deploy route
 * (`/__karst/project/deploy`, `{kind: "status"}`) reads each live deploy's claim link, as Helm
 * does; whoever holds it can claim the temporary Cloudflare account. This is the chokepoint that
 * would refuse it.
 *
 * `denyPrivateRanges` wraps either mode ({@link agentBashPrivateRangesDeniedFetchV1}). It checks a
 * URL's text: this host cannot resolve a name, so a public name that resolves to a private address
 * is not refused, and it refuses every redirect, since a page `fetch` follows one without showing
 * the target first.
 *
 * Every refusal and failure rejects with an `Error` whose message curl prints on stderr; curl's
 * exit code follows the message: 7 for `Network access denied`, 3 for `HTTP method ... not
 * allowed`, 47 for `Too many redirects`, 28 for `aborted` (a timeout too), otherwise 1; with `-s`
 * and no `-S` it prints nothing. A failure names the host fetch's cause chain (in the service process the runtime
 * fetch's coded cause: CSP, CORS, a missing relay). A cancelled request rejects with the
 * caller signal's reason. Timeout (30 s, or less when asked) and the 10 MiB body ceiling are
 * just-bash's defaults.
 */
import type { SecureFetch } from "just-bash";
import type { AgentBashNetworkV1 } from "./agent-bash-runner.js";

/** The WHATWG `fetch` the agent's requests go to. */
export type AgentBashHostFetchV1 = (url: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
/** just-bash sends no body with these. */
const BODYLESS = new Set(["GET", "HEAD", "OPTIONS"]);
const ALLOWLIST_METHODS = ["GET", "HEAD"];
/** just-bash's redirect statuses and its default hop limit. */
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

function denied(url: string, reason: string): Error {
  return Object.assign(new Error(`Network access denied: ${reason}: ${url}`), {
    name: "NetworkAccessDeniedError",
  });
}

/** just-bash's ambiguous-separator check for a path-scoped prefix. */
function ambiguousPath(pathname: string): boolean {
  let text = pathname;
  for (let round = 0; round < 3; round += 1) {
    if (text.includes("\\") || text.includes(";") || /%(?![0-9a-f]{2})/iu.test(text)) return true;
    const lower = text.toLowerCase();
    if (["%2f", "%2e", "%5c", "%3b"].some((escape) => lower.includes(escape))) return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(text);
    } catch {
      return true;
    }
    if (decoded === text) return false;
    text = decoded;
  }
  return text.includes("%");
}
function parsed(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}
function underPrefix(url: URL, prefix: string): boolean {
  const entry = parsed(prefix);
  if (entry === undefined || url.origin !== entry.origin) return false;
  const path = entry.pathname;
  if (path === "/" || path === "") return true;
  if (ambiguousPath(url.pathname)) return false;
  return path.endsWith("/")
    ? url.pathname.startsWith(path)
    : url.pathname === path || url.pathname.startsWith(`${path}/`);
}

/** `JSON.stringify(value)`, or its `[object Tag]` when it has no JSON text or cannot be serialized
 *  (a BigInt, a cycle, a throwing `toJSON`): building a diagnostic must never throw. */
function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? Object.prototype.toString.call(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/** `message: cause message: ...`, with each coded cause's code when its message omits it. */
function causeChain(error: unknown): string {
  const parts: string[] = [];
  for (
    let current = error, depth = 0;
    current !== undefined && current !== null && depth < 5;
    depth += 1
  ) {
    const { message, code, cause } = current as {
      message?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    const text =
      typeof message === "string" && message !== ""
        ? message
        : current instanceof Error
          ? current.name
          : typeof current === "string"
            ? current
            : jsonText(current);
    parts.push(typeof code === "string" && !text.includes(code) ? `${code}: ${text}` : text);
    current = cause;
  }
  return parts.join(": ");
}

/** Rejects with `onAbort()` once `signal` aborts. */
async function raced<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  onAbort: () => unknown,
): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    throw onAbort();
  }
  let listener: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    listener = () => reject(onAbort());
    signal.addEventListener("abort", listener, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", listener!);
  }
}

/**
 * just-bash's and guarded-fetch's ranges together: unspecified, private, loopback, CGNAT, link-local,
 * IETF, documentation, benchmarking, multicast and reserved.
 */
function privateIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}
/** `text` is a URL's serialized IPv6 host without brackets: lowercase hex, never dotted, no zone. */
function privateIpv6(text: string): boolean {
  const hextets = (part: string | undefined) =>
    part === undefined || part === "" ? [] : part.split(":").map((hex) => Number.parseInt(hex, 16));
  const [before, after] = text.split("::");
  const head = hextets(before);
  const tail = hextets(after);
  const [a, b, c, d, e, f, g, h] = [
    ...head,
    ...new Array<number>(8 - head.length - tail.length).fill(0),
    ...tail,
  ] as [number, number, number, number, number, number, number, number];
  const embedded = (high: number, low: number) => privateIpv4(high >> 8, high & 255, low >> 8);
  // ::/64: unspecified, loopback, IPv4-compatible and translated; only a mapped public IPv4 is public.
  if ((a | b | c | d) === 0) return !(e === 0 && f === 0xffff) || embedded(g, h);
  // NAT64 and 6to4 carry their IPv4; the NAT64 local-use prefix does not say where.
  if (a === 0x64 && b === 0xff9b) return (c | d | e | f) === 0 ? embedded(g, h) : c === 1;
  if (a === 0x2002) return embedded(b, c);
  return (
    (a === 0x100 && (b | c | d) === 0) ||
    (a === 0x2001 && (b < 0x200 || b === 0xdb8)) ||
    (a & 0xfe00) === 0xfc00 ||
    (a & 0xff80) === 0xfe80 ||
    (a & 0xff00) === 0xff00
  );
}
/**
 * Whether a URL's hostname names a private address by its text. The URL parser has already turned
 * decimal, hex and octal IPv4 into dotted form and compressed IPv6. A single label and these suffixes
 * resolve only on a local network, so refusing them costs no public request.
 */
function privateHostname(hostname: string): boolean {
  if (hostname.startsWith("[")) return privateIpv6(hostname.slice(1, -1));
  const name = hostname.replace(/\.+$/u, "");
  const ipv4 = /^(\d+)\.(\d+)\.(\d+)\.\d+$/u.exec(name);
  if (ipv4 !== null) return privateIpv4(Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]));
  return !name.includes(".") || /\.(?:localhost|local|internal|lan|home\.arpa)$/u.test(name);
}

/**
 * `fetch`, refusing a private or loopback URL before it is sent and any redirect a request would
 * follow. Each request goes out not following, which a page `fetch` sends as `redirect: "error"`,
 * so no unchecked hop is sent.
 */
export function agentBashPrivateRangesDeniedFetchV1(fetch: SecureFetch): SecureFetch {
  return async (url, options = {}) => {
    const target = parsed(url);
    if (
      target === undefined ||
      (target.protocol !== "http:" && target.protocol !== "https:") ||
      privateHostname(target.hostname)
    ) {
      throw denied(url, "private/loopback IP address blocked");
    }
    const answer = await fetch(target.href, { ...options, followRedirects: false });
    const location = REDIRECT_STATUS.has(answer.status) ? answer.headers["location"] : undefined;
    if (location !== undefined && options.followRedirects !== false && options.maxRedirects !== 0) {
      throw new Error(
        `Redirect not followed: ${url} answered ${answer.status} to ${location}; this conversation's private-network denial refuses redirects on this host`,
      );
    }
    return answer;
  };
}

/** A `SecureFetch` enforcing `network` over `fetch`; see the module comment. */
export function agentBashFetchV1(
  network: AgentBashNetworkV1,
  fetch: AgentBashHostFetchV1,
): SecureFetch {
  const enforcing: SecureFetch = async (url, options = {}) => {
    let method = (options.method ?? "GET").toUpperCase();
    if (network.mode === "off") throw denied(url, "network access is off for this script");
    if (network.mode === "allowlist") {
      const target = parsed(url);
      if (target === undefined || !network.prefixes.some((prefix) => underPrefix(target, prefix))) {
        throw denied(url, "URL not under an agent.networkAllow prefix");
      }
      if (!ALLOWLIST_METHODS.includes(method)) {
        throw new Error(
          `HTTP method '${method}' not allowed. Allowed methods: ${ALLOWLIST_METHODS.join(", ")} (agent.network "allowlist")`,
        );
      }
    }
    const maxRedirects = Math.min(options.maxRedirects ?? MAX_REDIRECTS, MAX_REDIRECTS);
    const follows =
      network.mode === "full" && options.followRedirects !== false && maxRedirects > 0;
    const redirect: RequestRedirect = follows ? "follow" : "error";
    const timeoutMs = Math.min(options.timeoutMs ?? TIMEOUT_MS, TIMEOUT_MS);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal =
      options.signal === undefined
        ? timeout.signal
        : AbortSignal.any([options.signal, timeout.signal]);
    const stopped = () =>
      options.signal?.aborted === true
        ? options.signal.reason
        : new Error(
            `The operation was aborted: no complete answer from ${url} within ${timeoutMs} ms`,
          );
    try {
      let current = url;
      let body = options.body;
      let headers: Headers | undefined =
        options.headers === undefined ? undefined : new Headers(options.headers);
      const chain: { status: number; statusText: string; headers: Record<string, string> }[] = [];
      for (;;) {
        let response: Response;
        try {
          response = await raced(
            fetch(current, {
              method,
              redirect,
              signal,
              ...(headers === undefined ? {} : { headers }),
              ...(body === undefined || BODYLESS.has(method) ? {} : { body }),
            }),
            signal,
            stopped,
          );
        } catch (error) {
          if (signal.aborted) throw stopped();
          throw new Error(
            `Network request to ${current} failed: ${causeChain(error)}` +
              (redirect === "error"
                ? `; redirects are refused ${network.mode === "allowlist" ? 'under agent.network "allowlist"' : "when not following them"}`
                : ""),
          );
        }
        const location = REDIRECT_STATUS.has(response.status)
          ? response.headers.get("location")
          : null;
        // A host route that does not apply `redirect` itself (the service process's loopback servings) answers the
        // redirect: refused under allowlist, followed here under full, returned when not following.
        if (location === null || (network.mode === "full" && !follows))
          return await result(response, current, signal, stopped, chain);
        await response.body?.cancel().catch(() => {});
        const next = new URL(location, current).href;
        if (network.mode === "allowlist") {
          throw new Error(
            `Redirect not followed: ${current} answered ${response.status} to ${next}; agent.network "allowlist" refuses redirects`,
          );
        }
        if (chain.length >= maxRedirects)
          throw new Error(`Too many redirects (max: ${maxRedirects})`);
        chain.push({
          status: response.status,
          statusText: response.statusText,
          headers: headerRecord(response.headers),
        });
        // As just-bash: 301 and 302 turn a POST into a GET, 303 every method but HEAD; credentials stay on their origin.
        if (
          ((response.status === 301 || response.status === 302) && method === "POST") ||
          (response.status === 303 && method !== "GET" && method !== "HEAD")
        ) {
          method = "GET";
          body = undefined;
        }
        if (headers !== undefined && new URL(next).origin !== new URL(current).origin) {
          headers = new Headers(headers);
          headers.delete("authorization");
          headers.delete("cookie");
        }
        current = next;
      }
    } finally {
      clearTimeout(timer);
    }
  };
  return network.denyPrivateRanges === true
    ? agentBashPrivateRangesDeniedFetchV1(enforcing)
    : enforcing;
}

function headerRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = Object.create(null);
  headers.forEach((value, name) => {
    record[name.toLowerCase()] = value;
  });
  return record;
}

/** The response as just-bash's `FetchResult`, its body read whole up to the ceiling. */
async function result(
  response: Response,
  url: string,
  signal: AbortSignal,
  stopped: () => unknown,
  chain: readonly { status: number; statusText: string; headers: Record<string, string> }[],
) {
  const length = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  const tooLarge = () => new Error(`Response body too large (max: ${MAX_RESPONSE_BYTES} bytes)`);
  if (length > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body !== null) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await raced(reader.read(), signal, stopped);
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw tooLarge();
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    status: response.status,
    statusText: response.statusText,
    headers: headerRecord(response.headers),
    body,
    url: response.url === "" ? url : response.url,
    ...(chain.length === 0 ? {} : { redirectChain: [...chain] }),
  };
}
