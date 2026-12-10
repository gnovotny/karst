// `node:perf_hooks` keeps only the browser's `performance`: no Karst run reaches the rest.
import { unavailableBuiltin } from "./unavailable-builtin";

export default unavailableBuiltin("perf_hooks", {
  performance: globalThis.performance,
}) as unknown as typeof import("node:perf_hooks");
