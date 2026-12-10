// The hosted WISP relay's configuration (`deploy/karstbox/wisp/epoxy-server.toml`),
// generated from the relay's one host list so the deployment admits exactly the hosts
// thin routing sends it (backlog #1039). `gen-epoxy-server-config.mts` writes it; a test fails
// when the checked-in file differs.
//
// epoxy-server blocks a CONNECT host that matches `block_hosts` and no `allow_hosts` pattern, so
// blocking every host and allowing the listed ones is its allow-list. Raw IPs, loopback,
// non-global and multicast addresses (checked after DNS resolution), UDP, legacy wsproxy and the
// v2 extensions are all off, and only port 443 is reachable. Each WISP connection (one page) is
// speed limited (the Dockerfile builds the `speed-limit` feature): the zone's rate rule counts only
// WebSocket upgrades. Only errors are logged: no hosts, addresses or contents.
import { GUEST_RELAY_HOSTS } from "../../web/guest-relay-hosts.js";

/** The checked-in configuration's path, from the repository root. */
export const EPOXY_SERVER_CONFIG_PATH = "deploy/karstbox/wisp/epoxy-server.toml";

/** The pattern admitting `name` and its subdomains (LDH labels only), as `relayAdmits` matches. */
export function hostPattern(name: string): string {
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(name))
    throw new TypeError(`not a lowercase hostname: ${name}`);
  return `^(?:[a-z0-9-]+\\.)*${name.replaceAll(".", "\\.")}$`;
}

/** epoxy-server's TOML for `hosts`, which must not be empty. */
export function epoxyServerConfig(hosts: readonly string[] = GUEST_RELAY_HOSTS): string {
  if (hosts.length === 0)
    throw new TypeError("the relay's host list is empty; an empty allow-list admits every host");
  const quoted = (value: string) => JSON.stringify(value);
  return [
    "# Generated from GUEST_RELAY_HOSTS (packages/browser-runtime/web/guest-relay-hosts.js) by",
    "# `pnpm --filter @karst/browser-runtime gen:epoxy-server-config`. Do not edit.",
    "",
    "[server]",
    "# Reached only by cloudflared in the same machine.",
    `bind = ["tcp", "127.0.0.1:4000"]`,
    `log_level = "error"`,
    "",
    "[wisp]",
    "# Upgrades are served at `/wisp/` only, so a path-only rate-limiting rule (Cloudflare Free) matches the relay alone.",
    `prefix = "/wisp"`,
    "allow_wsproxy = false",
    "extensions = []",
    "# Bytes per second for all streams of one connection: from upstream, then to upstream.",
    "read_limit = 4_000_000",
    "write_limit = 1_000_000",
    "",
    "[stream]",
    "allow_udp = false",
    "allow_direct_ip = false",
    "allow_loopback = false",
    "allow_multicast = false",
    "allow_non_global = false",
    "block_ports = [[1, 65535]]",
    "allow_ports = [[443, 443]]",
    `block_hosts = [".*"]`,
    "allow_hosts = [",
    ...hosts.map((host) => `  ${quoted(hostPattern(host))},`),
    "]",
    "",
  ].join("\n");
}
