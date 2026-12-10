/**
 * The page's guest network relays (`network` in the page configuration), each optional, at least one:
 * - `http`: the HTTP relay's same-origin path (karstbox's `/relay`). Every `net.fetch` goes over it,
 *   except to a `wisp.hosts` host.
 * - `wisp`: `{ url, hosts? }`, a `wss:` or `ws:` WISP relay. WISP CONNECT sends the hostname to the
 *   relay for resolution. It carries Node sockets, WebSockets and, with `http`, the `fetch` of
 *   `hosts` (each with its subdomains); without `http`, every `fetch`. `hosts` needs `http`.
 * With `http` and no `wisp`, sockets and WebSockets refuse at once (ERR_BROWSER_NODE_NETWORK_UNAVAILABLE).
 * Without a relay (`none`), the guest has virtual loopback and preview ingress only. The model
 * bridge's browser fetch routes work in every mode.
 */
export function sandboxNetworkPolicy(network) {
  if (network === undefined) return { mode: "none" };
  const invalid = () => new TypeError("sandbox network is invalid");
  const exactly = (value, allowed) =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.includes(key));
  if (!exactly(network, ["http", "wisp"]) || (network.http ?? network.wisp) === undefined)
    throw invalid();
  const { http, wisp } = network;
  if (http !== undefined) {
    let path;
    try {
      path = new URL(http, "https://page.invalid/");
    } catch {
      throw invalid();
    }
    if (typeof http !== "string" || !http.startsWith("/") || path.pathname !== http)
      throw invalid();
  }
  if (wisp === undefined) return { mode: "relay", http };
  if (!exactly(wisp, ["url", "hosts"])) throw invalid();
  let relay;
  try {
    relay = new URL(wisp.url);
  } catch {
    throw invalid();
  }
  if (
    (relay.protocol !== "wss:" && relay.protocol !== "ws:") ||
    relay.username ||
    relay.password ||
    relay.search ||
    relay.hash
  ) {
    throw invalid();
  }
  const hosts = wisp.hosts ?? [];
  if (
    !Array.isArray(hosts) ||
    (hosts.length > 0 && http === undefined) ||
    !hosts.every((host) => typeof host === "string" && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/u.test(host))
  )
    throw invalid();
  return {
    mode: "relay",
    ...(http === undefined ? {} : { http }),
    wisp: { url: relay.href, hosts: [...hosts] },
  };
}
