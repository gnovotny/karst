// `node:v8` keeps only `getHeapStatistics()`, upstream node-worker's member (`src/worker/node/v8.ts`
// at 8d0ab87f): its heap numbers come from ./memory.ts, which is also what `process.memoryUsage()`
// reports, so the two agree. Every other member refuses (`unavailable-builtin.ts`).
import { heapReadout } from "./memory";
import { unavailableBuiltin } from "./unavailable-builtin";

export default unavailableBuiltin("v8", {
  getHeapStatistics() {
    const { used, total, limit } = heapReadout();
    return {
      total_heap_size: total,
      total_heap_size_executable: 0,
      total_physical_size: total,
      total_available_size: Math.max(0, limit - used),
      used_heap_size: used,
      heap_size_limit: limit,
      malloced_memory: 0,
      peak_malloced_memory: 0,
      does_zap_garbage: 0,
      number_of_native_contexts: 1,
      number_of_detached_contexts: 0,
      total_global_handles_size: 0,
      used_global_handles_size: 0,
      external_memory: 0,
    };
  },
}) as unknown as typeof import("node:v8");
