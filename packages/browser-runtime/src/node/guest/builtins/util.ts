// Node's own `lib/util.js`, over the `util`, `types` and `uv` bindings.
// @ts-ignore resolved by the worker build.
import util from "node-core:util";

export default util as typeof import("node:util");
