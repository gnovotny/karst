/** Only the browser's real URL and a verified same-origin POST client may supply hidden headers. */
export async function previewRequestHeaders(request, url, clientId, lookupClient) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  // Fetch keeps Referer on Request.referrer, outside Request.headers. The guest
  // needs the same-origin page URL to validate Solid's single-flight target.
  if (!headers.has("referer") && typeof request.referrer === "string") {
    try {
      const referrer = new URL(request.referrer);
      if (referrer.origin === url.origin) headers.set("referer", referrer.href);
    } catch {
      /* about:client and no-referrer requests have no target to forward. */
    }
  }
  if (!headers.has("origin") && request.method === "POST" && clientId) {
    const client = await lookupClient(clientId);
    if (client) {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin === url.origin) headers.set("origin", clientUrl.origin);
    }
  }
  return [...headers.entries()];
}

/** RFC 6265 default-path: the request path up to its last `/`, or `/`. */
function defaultPath(path) {
  const last = path.lastIndexOf("/");
  return last <= 0 ? "/" : path.slice(0, last);
}

/** RFC 6265 path-match. */
function pathMatches(requestPath, cookiePath) {
  return (
    requestPath === cookiePath ||
    (requestPath.startsWith(cookiePath) &&
      (cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/"))
  );
}

/** One `Set-Cookie` line as `{ name, value, path, expires }`, or undefined when it names nothing. */
function parseSetCookie(line, requestPath, now) {
  const [pair, ...attributes] = line.split(";");
  const separator = pair.indexOf("=");
  if (separator < 0) return undefined;
  const name = pair.slice(0, separator).trim();
  if (name === "") return undefined;
  let path;
  let expires = null;
  let maxAge;
  for (const attribute of attributes) {
    const equals = attribute.indexOf("=");
    const key = (equals < 0 ? attribute : attribute.slice(0, equals)).trim().toLowerCase();
    const value = equals < 0 ? "" : attribute.slice(equals + 1).trim();
    if (key === "path") path = value.startsWith("/") ? value : undefined;
    else if (key === "max-age" && /^-?\d+$/u.test(value)) {
      const seconds = Number(value);
      maxAge = seconds <= 0 ? -Infinity : now + seconds * 1000;
    } else if (key === "expires") {
      const at = Date.parse(value);
      if (!Number.isNaN(at)) expires = at;
    }
  }
  return {
    name,
    value: pair.slice(separator + 1).trim(),
    path: path ?? defaultPath(requestPath),
    // Max-Age wins over Expires.
    expires: maxAge ?? expires,
  };
}

/**
 * The guest's cookie jar, kept by the page's forwarder. Synthetic Service Worker answers cannot set
 * cookies and Fetch hides `Cookie` from the worker's requests, so the forwarder holds the guest's
 * cookies for its one origin: by name and `Path`, dropped at `Expires`/`Max-Age`. `Domain`,
 * `Secure`, `HttpOnly` and `SameSite` are not read. Cookies with an expiry go to `store` and come
 * back from it when the jar is made; cookies without one live as long as the jar.
 */
export function createCookieJar(store) {
  /** `name\npath` → `{ name, value, path, expires }`; insertion order is creation order. */
  const cookies = new Map();
  const ready =
    store === undefined
      ? Promise.resolve()
      : store.load().then((stored) => {
          for (const cookie of stored) cookies.set(`${cookie.name}\n${cookie.path}`, cookie);
        });
  // Each request that waits on it reports the failure; a jar no request used reports nothing.
  ready.catch(() => undefined);
  // Writes run in call order, and each writes the jar as it stands then.
  let saved = Promise.resolve();
  const persist = () => {
    const write = saved.then(() =>
      store.save([...cookies.values()].filter((cookie) => cookie.expires !== null)),
    );
    saved = write.catch(() => undefined);
    return write;
  };
  const dropExpired = (now) => {
    for (const [key, cookie] of cookies)
      if (cookie.expires !== null && cookie.expires <= now) cookies.delete(key);
  };
  return Object.freeze({
    ready,
    apply(headers, path, now = Date.now()) {
      dropExpired(now);
      const matched = [...cookies.values()]
        .filter((cookie) => pathMatches(path, cookie.path))
        .sort((a, b) => b.path.length - a.path.length);
      if (matched.length === 0) return headers;
      const names = new Set(matched.map((cookie) => cookie.name));
      const kept = [];
      const sent = [];
      for (const [name, value] of headers) {
        if (name.toLowerCase() !== "cookie") kept.push([name, value]);
        else
          for (const part of value.split(";")) {
            const item = part.trim();
            const separator = item.indexOf("=");
            const itemName = (separator < 0 ? item : item.slice(0, separator)).trim();
            if (item !== "" && !names.has(itemName)) sent.push(item);
          }
      }
      for (const cookie of matched) sent.push(`${cookie.name}=${cookie.value}`);
      kept.push(["cookie", sent.join("; ")]);
      return kept;
    },
    receive(headers, path, now = Date.now()) {
      let durable = false;
      for (const [name, line] of headers) {
        if (name.toLowerCase() !== "set-cookie") continue;
        const cookie = parseSetCookie(line, path, now);
        if (cookie === undefined) continue;
        const key = `${cookie.name}\n${cookie.path}`;
        durable ||= cookie.expires !== null || (cookies.get(key)?.expires ?? null) !== null;
        if (cookie.expires !== null && cookie.expires <= now) cookies.delete(key);
        else cookies.set(key, cookie);
      }
      return durable && store !== undefined ? persist() : Promise.resolve();
    },
  });
}
