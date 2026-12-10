/**
 * The serving prober of `live-edit.mjs --probe-serving 1`.
 * `startServingProber` runs it as a Worker thread of the driver, so the driver's own polling
 * never delays a send or a read.
 *
 * Open loop: each set sends its next request (round-robin over its probes) every `everyMs`
 * whether or not earlier ones answered, so a request that arrives while the service is blocked
 * waits as any page request would; a late tick sends at once and keeps the schedule. A probe is
 * `{ kind, method, path, headers, body?, release?, opens?, activation? }`: `release` merges the
 * newest release headers (`headers(...)`) into the request; the first `opens` answer's activation id
 * replaces `{activationId}` in every later body, and each later one is released at once (untimed);
 * an `activation` probe waits for that id. Each request yields `{ kind, set, sentAtMs, lateMs,
 * headersMs, doneMs, status, bytes, answer?, error? }`, `doneMs` being send to last byte and
 * `answer` the first 300 bytes of a refusal (status 400 or more).
 *
 * `probeSummary` folds the results and the service threads' event-loop delay into per-phase
 * percentiles.
 */
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const now = () => performance.timeOrigin + performance.now();

/** `{ n, p50, p95, max }` of `values` (nearest rank), or `{ n: 0 }`. */
export function percentiles(values) {
  if (values.length === 0) return { n: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  const rank = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  return { n: sorted.length, p50: rank(0.5), p95: rank(0.95), max: sorted.at(-1) };
}

/**
 * Per set and kind, each request's wait while an edit was in flight (`edit`: inside one of
 * `flights`) and in the `idle` stretches; a request sent in neither is left out. `failed` counts
 * answers of 400 or more and transport errors. `eventLoop` maps a thread name to its timer lateness
 * text (`atMs lateMs` lines, `preload.mjs`), summarized in the same phases.
 */
export function probeSummary(idle, flights, results, eventLoop = {}) {
  const phaseOf = (atMs) =>
    flights.some(([from, to]) => atMs >= from && atMs <= to)
      ? "edit"
      : idle.some(([from, to]) => atMs >= from && atMs <= to)
        ? "idle"
        : undefined;
  const waits = {};
  for (const row of results) {
    const phase = phaseOf(row.sentAtMs);
    if (phase === undefined) continue;
    const entry = (waits[`${row.set} ${row.kind}`] ??= {
      edit: [],
      idle: [],
      failed: { edit: 0, idle: 0 },
    });
    entry[phase].push(row.doneMs);
    if (row.error !== undefined || row.status >= 400) entry.failed[phase] += 1;
  }
  const delays = {};
  for (const [thread, text] of Object.entries(eventLoop)) {
    const phases = { edit: [], idle: [] };
    for (const line of text.split("\n")) {
      if (line === "") continue;
      const [atMs, lateMs] = line.split(" ").map(Number);
      const phase = Number.isFinite(atMs) ? phaseOf(atMs) : undefined;
      if (phase !== undefined) phases[phase].push(lateMs);
    }
    delays[thread] = { edit: percentiles(phases.edit), idle: percentiles(phases.idle) };
  }
  return {
    waits: Object.fromEntries(
      Object.entries(waits).map(([kind, entry]) => [
        kind,
        { edit: percentiles(entry.edit), idle: percentiles(entry.idle), failed: entry.failed },
      ]),
    ),
    eventLoop: delays,
  };
}

/**
 * Starts the prober Worker against `origin`. `headers(release)` sets the release headers later
 * `release` probes carry; `start(sets)` starts each `{ name, everyMs, probes }`; `stop()` stops
 * sending, waits up to 30 s for requests in flight and resolves `{ results, unanswered }`.
 */
export function startServingProber(origin) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { servingProber: true, origin },
  });
  return {
    headers: (release) => worker.postMessage({ type: "headers", headers: release }),
    start: (sets) => worker.postMessage({ type: "start", sets }),
    async stop() {
      const answered = new Promise((done) => worker.once("message", done));
      worker.postMessage({ type: "stop" });
      const { results, unanswered } = await answered;
      await worker.terminate();
      return { results, unanswered };
    },
    terminate: () => worker.terminate(),
  };
}

if (!isMainThread && workerData?.servingProber === true) {
  const { origin } = workerData;
  const results = [];
  let fresh = {};
  let activationId;
  let stopped = false;
  const timers = [];
  const inFlight = new Set();

  const send = (set, probe, dueAtMs) => {
    if (probe.activation === true && activationId === undefined) return;
    const sentAtMs = now();
    const row = { kind: probe.kind, set, sentAtMs, lateMs: +(sentAtMs - dueAtMs).toFixed(2) };
    const headers = { ...probe.headers, ...(probe.release === true ? fresh : {}) };
    const request = (async () => {
      try {
        const response = await fetch(`${origin}${probe.path}`, {
          method: probe.method,
          headers,
          ...(probe.body === undefined
            ? {}
            : { body: probe.body.replaceAll("{activationId}", activationId ?? "{activationId}") }),
        });
        row.headersMs = +(now() - sentAtMs).toFixed(2);
        const bytes = new Uint8Array(await response.arrayBuffer());
        row.doneMs = +(now() - sentAtMs).toFixed(2);
        row.status = response.status;
        row.bytes = bytes.byteLength;
        if (!response.ok) row.answer = new TextDecoder().decode(bytes.subarray(0, 300));
        const id =
          probe.opens === true && response.ok
            ? /"activationId":"([^"]+)"/u.exec(new TextDecoder().decode(bytes))?.[1]
            : undefined;
        if (id !== undefined && activationId === undefined) activationId = id;
        else if (id !== undefined)
          void fetch(`${origin}/__karst/program/release`, {
            method: "POST",
            headers,
            body: JSON.stringify({ revision: 1, activationIds: [id] }),
          }).catch(() => undefined);
      } catch (error) {
        row.doneMs = +(now() - sentAtMs).toFixed(2);
        row.error = String(error?.cause?.code ?? error?.message ?? error);
      }
      results.push(row);
    })();
    inFlight.add(request);
    void request.finally(() => inFlight.delete(request));
  };

  const startSet = ({ name, everyMs, probes }) => {
    if (probes.length === 0) return;
    let index = 0;
    let dueAtMs = now() + everyMs;
    const tick = () => {
      if (stopped) return;
      send(name, probes[index % probes.length], dueAtMs);
      index += 1;
      dueAtMs += everyMs;
      if (dueAtMs < now()) dueAtMs = now() + everyMs;
      timers.push(setTimeout(tick, Math.max(0, dueAtMs - now())));
    };
    timers.push(setTimeout(tick, everyMs));
  };

  const stop = async () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    await Promise.race([
      Promise.allSettled([...inFlight]),
      new Promise((done) => setTimeout(done, 30_000)),
    ]);
    parentPort.postMessage({ type: "results", results, unanswered: inFlight.size });
  };

  parentPort.on("message", (message) => {
    if (message.type === "start") for (const set of message.sets) startSet(set);
    else if (message.type === "headers") fresh = message.headers;
    else if (message.type === "stop") void stop();
  });
}
