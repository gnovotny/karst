// Node's own `lib/net.js`, over the `tcp_wrap` binding (../node-core/internal-binding/tcp_wrap.ts):
// loopback sockets and servers in this Worker, any other host over the guest relay.
// @ts-ignore - CJS upstream module, no types
import net from "node-core:net";

export default net as typeof import("node:net");
