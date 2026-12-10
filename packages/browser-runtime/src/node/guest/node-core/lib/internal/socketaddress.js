// `net.SocketAddress` needs the `socket_address` binding, which browser-node leaves out.
import { unavailableMember } from "../../../builtins/unavailable-builtin";

export const SocketAddress = unavailableMember("net.SocketAddress");

export default { SocketAddress };
