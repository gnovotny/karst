import type { WorkerOptions } from "node:worker_threads";

import type {
  ClientTransformChunkScanMessageV1,
  ClientTransformReply,
  ClientTransformRequest,
} from "./client-transform-port";

/**
 * Parent to worker: one op request under a pool-assigned id, stamped with its send time (epoch
 * ms) so the worker can count the requests an idle scan delayed.
 */
export type ClientTransformWorkerRequest = Readonly<{
  kind: "request";
  id: number;
  sentAt: number;
  request: ClientTransformRequest;
}>;

/**
 * Parent to worker: whether a caller holds the idle chunk scans (`holdIdleScans`), sent when the
 * pool's hold count leaves or reaches zero and to a worker started while held.
 */
export type ClientTransformWorkerIdleScansHold = Readonly<{ kind: "idle-scans"; held: boolean }>;

/**
 * Worker to parent: `ready` once the op closure is loaded, then one reply per request id, and
 * unrequested `chunk-scan` messages: the idle scan of a chunk the worker compiled.
 */
export type ClientTransformWorkerMessage =
  | Readonly<{ kind: "ready" }>
  | Readonly<{ kind: "reply"; id: number; reply: ClientTransformReply }>
  | (Readonly<{ kind: "chunk-scan" }> & ClientTransformChunkScanMessageV1);

/**
 * Where the client transform worker entry is and how to start it. Source-tree
 * execution reaches this module through Vite/tsx, but a Worker is a fresh Node
 * realm that inherits neither, so that branch installs the tsx loader. The
 * assembled release starts the adjacent bundled JavaScript entry without one.
 */
export function clientTransformWorkerLaunch(): Readonly<{ url: URL; options: WorkerOptions }> {
  const runsFromTypeScript = import.meta.url.endsWith(".ts");
  const source = runsFromTypeScript
    ? "./client-transform-worker.ts"
    : "./client-transform-worker.js";
  return Object.freeze({
    url: new URL(source, import.meta.url),
    options: runsFromTypeScript ? { execArgv: ["--import", import.meta.resolve("tsx")] } : {},
  });
}
