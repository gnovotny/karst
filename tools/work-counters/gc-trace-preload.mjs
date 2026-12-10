/**
 * V8's collector trace and young-generation samples for a `live-edit.mjs` run, loaded with
 * `LIVE_EDIT_EXTRA_NODE_OPTIONS=--import=<this file>`. Measurement only; not latency evidence.
 *
 * 1. `--trace-gc --trace-gc-nvp` in the service process, set from its main thread because V8 flags
 *    are process-wide and a Worker refuses them in `execArgv`, which the source launcher copies from
 *    the process: `live-edit.mjs --service-flags --trace-gc` cannot start in `worker` boundary mode.
 *    V8 prints one line per collection of every isolate (the authoring Worker's included) to
 *    `service.log`, which `gc-report.mjs` matches to threads. Only the service process: other Node
 *    children print output their parents parse.
 * 2. Every thread of the service and the host child appends its young generation every 500 ms to
 *    `<KARST_WORK_OUTPUT>/heapspace-<pid>-<threadId>.txt` (not `.ndjson`, so the work readers skip
 *    it), tab-separated: epoch ms, `new_space` size and physical size, `new_large_object_space`
 *    size, the heap's committed and physical size, `heap_size_limit`, the thread's
 *    `resourceLimits.maxYoungGenerationSizeMb` (Node reports V8's resolved default when unset), the
 *    thread name and `argv[1]`.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { getHeapSpaceStatistics, getHeapStatistics, setFlagsFromString } from "node:v8";
import { isMainThread, resourceLimits, threadId, threadName } from "node:worker_threads";

import { AUTHORING_THREAD } from "./service-thread.mjs";

const service = /(\/tools\/karst-source\.mjs|\/dist\/bin\.js)$/u.test(process.argv[1] ?? "");
if (isMainThread && service && process.argv[2] === "start") {
  setFlagsFromString("--trace-gc");
  setFlagsFromString("--trace-gc-nvp");
}
const output = process.env.KARST_WORK_OUTPUT;
const observed =
  (service && (process.argv[2] === "start" || !isMainThread)) ||
  /host-child|app-host|client-transform|authoring-worker|worker-bootstrap/u.test(
    process.argv[1] ?? "",
  ) ||
  threadName === AUTHORING_THREAD;
if (output !== undefined && output !== "" && observed) {
  const file = join(output, `heapspace-${process.pid}-${threadId}.txt`);
  const sample = () => {
    const spaces = getHeapSpaceStatistics();
    const young = spaces.find((space) => space.space_name === "new_space");
    const large = spaces.find((space) => space.space_name === "new_large_object_space");
    const heap = getHeapStatistics();
    try {
      appendFileSync(
        file,
        `${Date.now()}\t${young.space_size}\t${young.physical_space_size}\t${large.space_size}\t${heap.total_heap_size}\t${heap.total_physical_size}\t${heap.heap_size_limit}\t${resourceLimits.maxYoungGenerationSizeMb ?? ""}\t${threadName}\t${process.argv[1] ?? ""}\n`,
      );
    } catch {}
  };
  sample();
  setInterval(sample, 500).unref();
}
