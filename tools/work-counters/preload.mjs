/**
 * `NODE_OPTIONS=--import=<this file>` preload for `@karst/crypto/work` observation. With
 * `KARST_WORK_OUTPUT=<dir>`, every Node process and worker thread that loads it installs one sink
 * and appends a cumulative snapshot line to `<dir>/<pid>-<threadId>.ndjson` within 100 ms of any
 * change and at exit. Each line carries only the marks added since the previous line.
 *
 * Retained-memory probe: every thread also polls (250 ms, unref'd) the request file
 * `<dir>/heap-request`. On a request id it has not answered, it forces two full collections and
 * writes `<dir>/heap-<pid>.json`, or `<dir>/heap-<pid>-<threadId>.json` in a worker ({ requestId,
 * pid, argv1, execArgv, heapUsed, external, arrayBuffers, rss, ... }); the harness polls for the
 * files carrying its request id. Heap figures are the thread's own; `rss` is the whole process.
 * `KARST_WORK_COUNT_BUFFERS=1` adds `typedArrayCount` and `arrayBufferCount`.
 * `KARST_WORK_TRACK_WORKERS=1` makes the main thread's answer carry `liveWorkers`, the thread ids
 * of the Workers it has started and that have not exited (`live-edit.mjs --memory-every`).
 * These files are not `.ndjson`, so the work readers skip them.
 *
 * Heap snapshots: with `KARST_WORK_SNAPSHOT_SCRIPT=<path>`, the main thread of the process whose
 * script (`argv[1]`) is that path, and the authoring Worker (`karst-authoring`), also poll
 * `<dir>/snapshot-request`. On a name `<edit>.<thread>` (`main` or `karst-authoring`) it has not
 * answered, that thread forces two full collections, writes `<dir>/<name>.heapsnapshot` and then
 * `<dir>/snapshot-done-<name>` (`live-edit.mjs --snapshot-at`). Children inherit the variable, so
 * the script selects the one process. `KARST_WORK_SNAPSHOT_AT_SPAN` takes the authoring Worker's
 * snapshots inside a call instead, when a named span ends (below).
 *
 * Collections: every thread records each garbage collection pause of 0.2 ms or more as a `gc` mark
 * ({ kind: "minor" | "major" | "incremental" | "weak", startAtMs, durationMs }). The mark's own
 * time is when the observer ran; `startAtMs` is when the pause began. An `incremental` entry is the
 * start of incremental marking, not its steps; `gc-trace-preload.mjs` shows those.
 *
 * Span timeline: with `KARST_WORK_SPAN_MARKS=<regex>`, every span whose name matches also records a
 * `span` mark ({ name, startAtMs, ms }) when it ends.
 *
 * Call reads: with `KARST_WORK_CALL_READ_MARKS=1`, a main thread or the authoring Worker marks
 * `agent.call-read` when a socket it serves delivers a chunk holding an MCP `tools/call`.
 *
 * Asked measurements: `KARST_WORK_MEASURE=<name,...>` answers the product's `workMeasured(name)`
 * (`boundary-channel.clone`: a `boundary.clone` mark per boundary message). Event-loop delay:
 * `KARST_WORK_EVENT_LOOP=1` writes each service thread's 10 ms timer lateness to
 * `<dir>/eld-<pid>-<threadId>.txt` (not `.ndjson`, so the work readers skip it).
 */
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join } from "node:path";
import { PerformanceObserver, constants as performanceConstants } from "node:perf_hooks";
import { queryObjects, setFlagsFromString, writeHeapSnapshot } from "node:v8";
import { runInNewContext } from "node:vm";
import workerThreads, { threadId, threadName } from "node:worker_threads";

import { AUTHORING_THREAD } from "./service-thread.mjs";
import { installWorkSink } from "./sink.mjs";

const output = process.env.KARST_WORK_OUTPUT;
if (output !== undefined && output !== "") {
  mkdirSync(output, { recursive: true });
  const file = join(output, `${process.pid}-${threadId}.ndjson`);
  const sink = installWorkSink();
  let flushedVersion = 0;
  let flushedMarks = 0;
  const flush = () => {
    // Asking for the new marks alone keeps a flush from copying the whole timeline every 100 ms.
    const snapshot = sink.snapshot(flushedMarks);
    if (snapshot.version === flushedVersion) return;
    flushedVersion = snapshot.version;
    flushedMarks += snapshot.marks.length;
    // `hrNs` pairs the sink clock with the monotonic clock V8 CPU profiles use, for alignment.
    appendFileSync(
      file,
      `${JSON.stringify({
        ...snapshot,
        pid: process.pid,
        threadId,
        threadName,
        argv1: process.argv[1] ?? null,
        hrNs: process.hrtime.bigint().toString(),
        hrAtMs: performance.timeOrigin + performance.now(),
      })}\n`,
    );
  };
  // Costly measurements the product makes only when asked (`workMeasured`): the comma-separated
  // names of `KARST_WORK_MEASURE`, e.g. `boundary-channel.clone` (the boundary channel's clone
  // timing, one `boundary.clone` mark per sent message).
  const measuredNames = new Set(
    (process.env.KARST_WORK_MEASURE ?? "").split(",").filter((name) => name !== ""),
  );
  if (measuredNames.size > 0) sink.measured = (name) => measuredNames.has(name);
  // Event-loop delay: with `KARST_WORK_EVENT_LOOP=1`, each thread of the service (its CLI's main
  // thread and the authoring Worker) runs a 10 ms interval timer and appends each tick's lateness
  // (ms past its due time) to `<dir>/eld-<pid>-<threadId>.txt` as `atMs lateMs` lines.
  let flushDelays = () => undefined;
  if (
    process.env.KARST_WORK_EVENT_LOOP === "1" &&
    /(dist\/bin\.js|karst-source\.mjs|authoring-worker\.(js|ts))$/u.test(process.argv[1] ?? "")
  ) {
    const delayFile = join(output, `eld-${process.pid}-${threadId}.txt`);
    let lines = [];
    let last = performance.now();
    setInterval(() => {
      const at = performance.now();
      lines.push(
        `${(performance.timeOrigin + at).toFixed(1)} ${Math.max(0, at - last - 10).toFixed(2)}`,
      );
      last = at;
    }, 10).unref();
    flushDelays = () => {
      if (lines.length === 0) return;
      appendFileSync(delayFile, `${lines.join("\n")}\n`);
      lines = [];
    };
  }
  setInterval(() => {
    flush();
    flushDelays();
  }, 100).unref();
  process.on("exit", () => {
    flush();
    flushDelays();
  });
  const gcKinds = new Map([
    [performanceConstants.NODE_PERFORMANCE_GC_MINOR, "minor"],
    [performanceConstants.NODE_PERFORMANCE_GC_MAJOR, "major"],
    [performanceConstants.NODE_PERFORMANCE_GC_INCREMENTAL, "incremental"],
    [performanceConstants.NODE_PERFORMANCE_GC_WEAKCB, "weak"],
  ]);
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.duration < 0.2) continue;
      sink.mark("gc", {
        kind: gcKinds.get(entry.detail?.kind) ?? "other",
        startAtMs: performance.timeOrigin + entry.startTime,
        durationMs: entry.duration,
      });
    }
  }).observe({ entryTypes: ["gc"] });
  // Span timeline: a span whose name matches `KARST_WORK_SPAN_MARKS` (a regular expression) also
  // marks `span` ({ name, startAtMs, ms }) when it ends, so a harness can order the calls of one span
  // name (`live-edit.mjs --stream`: each preparation, preview prefix or save).
  const spanMarks = process.env.KARST_WORK_SPAN_MARKS;
  if (spanMarks !== undefined && spanMarks !== "") {
    const selected = new RegExp(spanMarks, "u");
    const span = sink.span;
    sink.span = (name, ms) => {
      span(name, ms);
      if (selected.test(name)) {
        const endAtMs = performance.timeOrigin + performance.now();
        sink.mark("span", { name, startAtMs: endAtMs - ms, ms });
      }
    };
  }
  // Mid-call heap snapshots: with `KARST_WORK_SNAPSHOT_AT_SPAN=<span>#<k>[,<k>...][;<span>#...]`,
  // the authoring Worker forces two full collections and writes
  // `<dir>/span-<span>-<k>.heapsnapshot` when span `<span>` ends for the k-th time, inside the
  // code that ends it, so what that step holds is live. Measurement only: each takes seconds.
  const snapshotAtSpan = process.env.KARST_WORK_SNAPSHOT_AT_SPAN;
  if (snapshotAtSpan !== undefined && snapshotAtSpan !== "" && threadName === AUTHORING_THREAD) {
    const wanted = new Map(
      snapshotAtSpan.split(";").map((part) => {
        const [name, counts] = part.split("#");
        return [name, new Set(counts.split(",").map(Number))];
      }),
    );
    const seen = new Map();
    const span = sink.span;
    sink.span = (name, ms) => {
      span(name, ms);
      const counts = wanted.get(name);
      if (counts === undefined) return;
      const k = (seen.get(name) ?? 0) + 1;
      seen.set(name, k);
      if (!counts.has(k)) return;
      setFlagsFromString("--expose-gc");
      const gc = runInNewContext("gc");
      gc();
      gc();
      sink.mark("span-snapshot", { name, k });
      writeHeapSnapshot(join(output, `span-${name}-${k}.heapsnapshot`));
    };
  }
  // Call reads: with `KARST_WORK_CALL_READ_MARKS=1`, a main thread or the authoring Worker (which
  // serves `agent.sock` in `worker` boundary mode) marks `agent.call-read` when a connection of any
  // socket server it runs delivers a chunk holding an MCP `tools/call` frame: when the event loop
  // first sees an agent's call, before the service decodes and dispatches it (`live-edit.mjs
  // --stream`: the save's arrival). Only the agent socket carries those frames.
  if (
    (threadId === 0 || threadName === AUTHORING_THREAD) &&
    process.env.KARST_WORK_CALL_READ_MARKS === "1"
  ) {
    const emit = net.Server.prototype.emit;
    net.Server.prototype.emit = function (event, socket, ...rest) {
      if (event === "connection")
        socket.prependListener("data", (chunk) => {
          if (chunk.includes('"method":"tools/call"'))
            sink.mark("agent.call-read", { bytes: chunk.byteLength });
        });
      return emit.call(this, event, socket, ...rest);
    };
  }
  {
    const requestFile = join(output, "heap-request");
    let answered = "";
    // A subclass installed before the product imports `Worker` records which threads are alive;
    // `exit` fires after `terminate()` too.
    let liveWorkers;
    if (threadId === 0 && process.env.KARST_WORK_TRACK_WORKERS === "1") {
      liveWorkers = new Set();
      const Base = workerThreads.Worker;
      workerThreads.Worker = class Worker extends Base {
        constructor(...args) {
          super(...args);
          const id = this.threadId;
          liveWorkers.add(id);
          this.once("exit", () => liveWorkers.delete(id));
        }
      };
      syncBuiltinESMExports();
    }
    let gc;
    setInterval(() => {
      let requestId;
      try {
        requestId = readFileSync(requestFile, "utf8").trim();
      } catch {
        return;
      }
      if (requestId === "" || requestId === answered) return;
      answered = requestId;
      if (gc === undefined) {
        setFlagsFromString("--expose-gc");
        gc = runInNewContext("gc");
      }
      gc();
      gc();
      const memory = process.memoryUsage();
      const body = {
        requestId,
        pid: process.pid,
        threadId,
        // Main thread with `KARST_WORK_TRACK_WORKERS=1`: the Worker threads alive now, so the
        // harness can tell a Worker that did not answer from one that had already exited.
        ...(liveWorkers === undefined ? {} : { liveWorkers: [...liveWorkers] }),
        argv1: process.argv[1] ?? null,
        execArgv: process.execArgv,
        atMs: performance.timeOrigin + performance.now(),
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
        rss: memory.rss,
        // Exact live object counts: a typed array and its buffer cost memory besides their bytes.
        // Walking a 500 MB heap twice takes about 9 s, so this is asked for.
        ...(process.env.KARST_WORK_COUNT_BUFFERS === "1"
          ? {
              typedArrayCount: queryObjects(Uint8Array, { format: "count" }),
              arrayBufferCount: queryObjects(ArrayBuffer, { format: "count" }),
            }
          : {}),
      };
      // Rename keeps a half-written file from being read.
      const target = join(
        output,
        threadId === 0 ? `heap-${process.pid}.json` : `heap-${process.pid}-${threadId}.json`,
      );
      writeFileSync(`${target}.tmp`, JSON.stringify(body));
      renameSync(`${target}.tmp`, target);
    }, 250).unref();
  }
  // The service's threads: the main thread of the process whose script is the snapshot script, and
  // its authoring Worker, which in a Worker `argv[1]` does not name.
  const snapshotThread =
    process.env.KARST_WORK_SNAPSHOT_SCRIPT === undefined
      ? undefined
      : threadId === 0
        ? process.env.KARST_WORK_SNAPSHOT_SCRIPT === process.argv[1]
          ? "main"
          : undefined
        : threadName === AUTHORING_THREAD
          ? AUTHORING_THREAD
          : undefined;
  if (snapshotThread !== undefined) {
    const requestFile = join(output, "snapshot-request");
    let answered = "";
    setInterval(() => {
      let name;
      try {
        name = readFileSync(requestFile, "utf8").trim();
      } catch {
        return;
      }
      // A request names its thread: `<edit>.<thread>`.
      if (name === "" || name === answered || !name.endsWith(`.${snapshotThread}`)) return;
      answered = name;
      setFlagsFromString("--expose-gc");
      const gc = runInNewContext("gc");
      gc();
      gc();
      const started = performance.now();
      writeHeapSnapshot(join(output, `${name}.heapsnapshot`));
      writeFileSync(
        join(output, `snapshot-done-${name}`),
        JSON.stringify({ ms: performance.now() - started, ...process.memoryUsage() }),
      );
    }, 250).unref();
  }
  // Existing exact-installed events join the same timeline: delivery milestones become
  // `milestone.<name>` marks, everything else `measure.<kind>`, keeping only scalar fields.
  subscribe("karst.installed.measurement.v1", (event) => {
    if (typeof event?.kind !== "string") return;
    const fields = {};
    for (const [key, value] of Object.entries(event)) {
      if (["string", "number", "boolean"].includes(typeof value) && key !== "kind")
        fields[key] = value;
    }
    if (event.acceptedHead?.seq !== undefined) fields.seq = event.acceptedHead.seq;
    sink.mark(
      event.kind === "project-delivery-milestone"
        ? `milestone.${event.milestone}`
        : `measure.${event.kind}`,
      fields,
    );
  });
}
