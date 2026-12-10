// Loaded only by the visit measurement driver, before the service process imports Karst.
const { channel } = require("node:diagnostics_channel");

const PREFIX = "T13_MEASUREMENT:";
const CHECKER_PREFIX = "C4_CHECKER_MEASUREMENT:";
const PGLITE_PREFIX = "C3_PGLITE_TRACE:";
// Edit latency attribution; a separate prefix keeps visit parsing unchanged.
const EDIT_PREFIX = "D6_EDIT_MEASUREMENT:";
const EDIT_KINDS = new Set([
  "edit-stage",
  "host-successor-disposition",
  "project-delivery-milestone",
  "delivery-started",
  "delivery-step",
  "browser-release-broadcast",
  "analysis-snapshot-flush",
]);
const SELECTED = new Set([
  "commands-import-complete",
  "host-launch",
  "host-readiness-channel",
  "dependency-epoch-work",
]);

function emit(value) {
  try {
    process.stdout.write(`${PREFIX}${JSON.stringify(value)}\n`);
  } catch {
    // The observer must never change product boot behavior.
  }
}

emit({
  kind: "preload-start",
  observedAtNs: process.hrtime.bigint().toString(),
  publisherProcessId: process.pid,
});

// `KARST_WORK_MEASURE=<name,...>` (the supervisor's harness-only `measure`): a work sink in this
// realm (the service process and its authoring thread) that answers `workMeasured` from the list
// and prints marks, the agent path's prepare and save spans and preview counts as wall-clock lines.
// `event-loop` adds a 10 ms timer whose lateness this realm prints each second.
const measure = new Set((process.env?.KARST_WORK_MEASURE ?? "").split(",").filter(Boolean));
if (measure.size > 0) {
  const { threadId } = require("node:worker_threads");
  const wall = () => performance.timeOrigin + performance.now();
  const work = (row) => {
    try {
      process.stdout.write(`C6_WORK:${JSON.stringify({ ...row, threadId, atMs: wall() })}\n`);
    } catch {
      /* The observer must never change product behavior. */
    }
  };
  const SPANS = /^project-service\.source-target\.(prepare|prepare-batch|save)$/u;
  globalThis.__karstWorkSinkV1 = {
    count: (name, amount) =>
      name.startsWith("project-service.preview.") && work({ count: name, amount }),
    span: (name, ms) => SPANS.test(name) && work({ span: name, ms }),
    mark: (name, fields) => work({ mark: name, fields }),
    measured: (name) => measure.has(name),
  };
  if (measure.has("event-loop")) {
    let last = performance.now();
    const late = [];
    setInterval(() => {
      const at = performance.now();
      late.push([
        +(performance.timeOrigin + at).toFixed(1),
        +Math.max(0, at - last - 10).toFixed(2),
      ]);
      last = at;
      if (late.length >= 100) work({ eventLoop: late.splice(0) });
    }, 10).unref();
  }
}

channel("karst.installed.measurement.v1").subscribe((event) => {
  if (event?.kind === "project-readiness") {
    try {
      process.stdout.write(
        `D7_READINESS_MEASUREMENT:${JSON.stringify({
          kind: event.kind,
          readinessIdentity: event.readinessIdentity,
          milestone: event.milestone,
          state: event.state,
          work: event.work,
          observedAtNs: event.observedAtNs,
          publisherProcessId: event.publisherProcessId,
          // A held milestone's coded diagnostics: why the visit cannot proceed.
          ...(event.diagnostics === undefined ? {} : { diagnostics: event.diagnostics }),
        })}\n`,
      );
    } catch {
      /* The observer must never change readiness. */
    }
    return;
  }
  if (EDIT_KINDS.has(event?.kind)) {
    try {
      process.stdout.write(
        `${EDIT_PREFIX}${JSON.stringify({
          kind: event.kind,
          phase: event.phase ?? event.milestone ?? event.executionDisposition ?? event.trigger,
          ...(event.outcome === undefined ? {} : { outcome: event.outcome }),
          ...(event.elapsedMs === undefined ? {} : { elapsedMs: event.elapsedMs }),
          observedAtNs: event.observedAtNs,
          publisherProcessId: event.publisherProcessId,
        })}\n`,
      );
    } catch {
      /* The observer must never change product behavior. */
    }
    return;
  }
  if (event?.kind === "checker-candidate-verdict") {
    try {
      process.stdout.write(
        `${CHECKER_PREFIX}${JSON.stringify({
          kind: event.kind,
          sourceManifestId: event.sourceManifestId,
          authorityId: event.authorityId,
          outcome: event.outcome,
          verdictOk: event.verdictOk,
          diagnosticCount: event.diagnosticCount,
          diagnosticResponses: event.diagnosticResponses,
          durationMs: event.durationMs,
          publisherProcessId: process.pid,
        })}\n`,
      );
    } catch {
      /* The observer must never change the verdict. */
    }
    return;
  }
  if (
    !event ||
    !SELECTED.has(event.kind) ||
    (event.kind === "dependency-epoch-work" && event.phase !== "service-ready")
  )
    return;
  emit({
    kind: event.kind,
    observedAtNs: event.observedAtNs,
    publisherProcessId: event.publisherProcessId,
    ...(event.hostProcessId === undefined ? {} : { hostProcessId: event.hostProcessId }),
    ...(event.phase === undefined ? {} : { phase: event.phase }),
  });
});

channel("karst.style.tailwind.measurement.v1").subscribe((event) => {
  if (event?.kind !== "tailwind-build-complete") return;
  try {
    process.stdout.write(
      `D7_TAILWIND_MEASUREMENT:${JSON.stringify({
        kind: event.kind,
        compileInputId: event.compileInputId,
        purpose: event.purpose,
        elapsedMs: event.elapsedMs,
        completedWallMs: event.completedWallMs,
        publisherProcessId: event.publisherProcessId,
      })}\n`,
    );
  } catch {
    /* The observer must never change compiled style output. */
  }
});

let pgliteOrdinary = 0;
let pgliteFailures = 0;
channel("karst.pglite.transport.trace.v1").subscribe((event) => {
  if (event?.kind !== "pglite-transport-trace") return;
  const failure =
    event.phase === "worker-unavailable" || /(?:error|failure|pending-failed)$/u.test(event.phase);
  if (failure ? pgliteFailures++ >= 16 : pgliteOrdinary++ >= 96) return;
  try {
    // Select fields again at the observer boundary. No SQL, parameters, token or row body enters stdout.
    process.stdout.write(
      `${PGLITE_PREFIX}${JSON.stringify({
        kind: event.kind,
        role: event.role,
        phase: event.phase,
        publisherProcessId: process.pid,
        ...(event.socketId === undefined ? {} : { socketId: event.socketId }),
        ...(event.bound === undefined ? {} : { bound: event.bound }),
        ...(event.requestKind === undefined ? {} : { requestKind: event.requestKind }),
        ...(event.requestId === undefined ? {} : { requestId: event.requestId }),
        ...(event.errorName === undefined ? {} : { errorName: event.errorName }),
        ...(event.errorCode === undefined ? {} : { errorCode: event.errorCode }),
        ...(event.frames === undefined ? {} : { frames: event.frames }),
      })}\n`,
    );
  } catch {
    /* The owned observer must not interrupt PGlite transport. */
  }
});
