// `require('dns')` inside Node's own `lib/net.js`, which looks a host name up before it connects or
// listens. Not the `dns` builtin a program loads (`builtins/dns.ts`). There is no resolver: a loopback
// name resolves to 127.0.0.1 (::1 for family 6), an IP literal to itself, and any other name to a
// documentation address (RFC 5737, RFC 3849) that marks it unresolved. A connect to that address
// goes over the guest relay by the name (`socket._host`, internal-binding/tcp_wrap.ts); a listen
// on it fails EADDRNOTAVAIL, as on a machine with no such interface.
import internalNet from "internal/net";
import { UNRESOLVED_IPV4, UNRESOLVED_IPV6 } from "../internal-binding/tcp_wrap";

const { isIP } = internalNet;

export const ADDRCONFIG = 32;

export function lookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  } else if (typeof options === "number") {
    options = { family: options };
  }
  let address = hostname;
  let family = isIP(hostname);
  if (family === 0) {
    const name = String(hostname ?? "").toLowerCase();
    const local = name === "" || name === "localhost" || name.endsWith(".localhost");
    family = options?.family === 6 ? 6 : 4;
    if (family === 6) address = local ? "::1" : UNRESOLVED_IPV6;
    else address = local ? "127.0.0.1" : UNRESOLVED_IPV4;
  }
  if (options?.all) process.nextTick(callback, null, [{ address, family }]);
  else process.nextTick(callback, null, address, family);
  return {};
}

export default { ADDRCONFIG, lookup };
