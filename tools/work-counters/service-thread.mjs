/**
 * Which service thread a `NODE_OPTIONS` preload runs in. The preloads run in every process and
 * Worker thread; profilers and probes act only in the service's own threads and label their output
 * with this name: `main`, the service CLI's main thread (`tools/karst-source.mjs` or a release's
 * `dist/bin.js`), or `karst-authoring`, its authoring Worker in `worker` boundary mode
 * (`AUTHORING_WORKER_THREAD_NAME`, `serving-thread.ts`). Any other thread is `undefined`.
 */
import { isMainThread, threadName } from "node:worker_threads";

export const AUTHORING_THREAD = "karst-authoring";

export function serviceThread() {
  if (isMainThread)
    return /(\/tools\/karst-source\.mjs|\/dist\/bin\.js)$/u.test(process.argv[1] ?? "")
      ? "main"
      : undefined;
  return threadName === AUTHORING_THREAD ? AUTHORING_THREAD : undefined;
}

/** The service threads of a boundary mode: authoring has its own Worker only in `worker`. */
export const serviceThreadsOf = (boundaryMode) =>
  boundaryMode === "worker" ? ["main", AUTHORING_THREAD] : ["main"];
