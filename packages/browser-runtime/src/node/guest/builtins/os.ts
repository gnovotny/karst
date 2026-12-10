// Node's own `lib/os.js`, over the `os`, `credentials` and `constants` bindings.
// @ts-ignore resolved by the worker build.
import os from "node-core:os";

export default os as typeof import("node:os");
