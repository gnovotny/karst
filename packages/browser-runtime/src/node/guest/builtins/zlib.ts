// `node:zlib` keeps only its constants (no Karst run reaches the rest); every function
// and class refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
import bindingConstants from "../node-core/internal-binding/constants";
import { unavailableBuiltin } from "./unavailable-builtin";

const constants = Object.freeze({ ...bindingConstants.zlib });
const zlib = unavailableBuiltin("zlib", { constants });
// node's legacy aliases: each non-Brotli constant on the module itself, not enumerable.
for (const [key, value] of Object.entries(constants)) {
  if (!key.startsWith("BROTLI"))
    Object.defineProperty(zlib, key, { value, enumerable: false, writable: false });
}

export default zlib as unknown as typeof import("node:zlib");
