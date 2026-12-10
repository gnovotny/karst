import { parentPort } from "node:worker_threads";

import {
  createClientTransformIdleScansV1,
  encodeClientTransformError,
  type ClientTransformReply,
} from "./client-transform-port";
import { warmDeclarationCompilers } from "./declaration-job";
import type {
  ClientTransformWorkerIdleScansHold,
  ClientTransformWorkerMessage,
  ClientTransformWorkerRequest,
} from "./client-transform-worker-launch";

const port = parentPort;
if (port === null) throw new TypeError("client transform worker requires a parent port");

const post = (message: ClientTransformWorkerMessage): void => port.postMessage(message);

// Node delivers every request already queued on the port before an immediate runs, so an idle
// scan starts only when no request is waiting, and each scan yields to requests sent meanwhile.
// None starts while a caller holds the scans: the hold arrives before the requests sent after it.
const idleScans = createClientTransformIdleScansV1();
let idleScheduled = false;
const scheduleIdleScan = (): void => {
  if (idleScheduled || !idleScans.pending()) return;
  idleScheduled = true;
  setImmediate(scanIdle);
};
const scanIdle = (): void => {
  idleScheduled = false;
  try {
    const scanned = idleScans.next();
    if (scanned !== undefined) post({ kind: "chunk-scan", ...scanned });
  } catch {
    // The scan is dropped; the caller scans the chunk itself. In-flight requests are unaffected.
  }
  scheduleIdleScan();
};

port.on("message", (message: ClientTransformWorkerRequest | ClientTransformWorkerIdleScansHold) => {
  if (message?.kind === "idle-scans") {
    idleScans.hold(message.held === true);
    scheduleIdleScan();
    return;
  }
  const id = message?.id;
  const reply = idleScans.handle(message?.request, id, message?.sentAt);
  try {
    post({ kind: "reply", id, reply });
  } catch (error) {
    // The reply is validated clone data, so this is a codec defect; answer it as one.
    const failed: ClientTransformReply = { ok: false, error: encodeClientTransformError(error) };
    post({ kind: "reply", id, reply: failed });
  }
  scheduleIdleScan();
});

// Babel, the TypeScript preset and the Solid JSX plugin load and initialize while the pool warms,
// before `ready`, never on the first job. A warm-up failure leaves the jobs to fail as coded
// faults; a bundled module whose load threw is cached half-initialized, so their message may be
// a secondary error rather than this one.
try {
  warmDeclarationCompilers();
} catch {
  // Reported by the jobs.
}
post({ kind: "ready" });
