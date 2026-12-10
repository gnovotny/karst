// `node:dns` is a name only: no Karst run reaches it.
import { unavailableBuiltin } from "./unavailable-builtin";

export default unavailableBuiltin("dns") as unknown as typeof import("node:dns");
export const dnsPromises = unavailableBuiltin(
  "dns/promises",
) as unknown as typeof import("node:dns/promises");
