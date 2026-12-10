// The page's resource monitor: what Helm's footer and Resources tab show in karstbox. Memory per
// guest Worker comes from `performance.measureUserAgentSpecificMemory()`, with one measurement in
// flight while the project runs and the page is visible, and each guest gets its process's figure
// after each measurement; machine load from one Compute Pressure observer; each guest's event-loop
// lateness only while the editor subscribes `tab`. The editor subscribes over the bridge
// (`resources`); a figure the page cannot read carries its reason and is never shown as zero, and
// one whose API the browser lacks (outside Chromium) is `unsupported`.

/** A pressure level older than this is `unavailable`. */
export const PRESSURE_STALE_MS = 2_000;
/** The subscription's clock: pressure staleness, and the `tab` cadence. */
export const TICK_MS = 1_000;
/** `tab`: one sample this often. */
export const TAB_INTERVAL_MS = 2_000;
/** `footer` posts a changed sample at once, and an unchanged one when the last post is this old. */
export const FOOTER_REPEAT_MS = 3_000;
/** A guest's lateness timer period and report cadence (`src/node/guest/lateness.ts`). */
export const LATENESS_INTERVAL_MS = 50;
export const LATENESS_REPORT_MS = 2_000;
/** A guest whose report is this much overdue shows the lateness its silence proves. */
export const LATENESS_OVERDUE_MS = 2_000;

const OWN_WORKERS = new Map([
  ["sqlite-worker.mjs", "sqlite"],
  ["pglite-worker.mjs", "pglite"],
]);
const MEASURED_ROWS = Object.freeze({
  page: { kind: "page", label: "Page" },
  sqlite: { kind: "other", label: "SQLite" },
  pglite: { kind: "other", label: "PGlite" },
  other: { kind: "other", label: "Other" },
});
const GUEST_TAG = /^(\d+(?:\.t\d+)?)$/u;

/**
 * The sample key one attribution names: a guest Worker of runtime `generation` by its URL fragment
 * (`#pid=N&g=G`, `#pid=N.tT&g=G`), `page` for a window or the cross-origin preview frame, `sqlite`
 * and `pglite` for those Workers, and `other` for anything else (folders, image Workers, the app's
 * own Workers, a guest of an earlier runtime).
 */
export function attributionKey(attribution, generation) {
  if (attribution?.scope === "Window" || attribution?.scope === "cross-origin-aggregated")
    return "page";
  const url = String(attribution?.url ?? "");
  const hash = url.indexOf("#");
  if (hash >= 0) {
    const tag = new URLSearchParams(url.slice(hash + 1));
    const pid = GUEST_TAG.exec(tag.get("pid") ?? "")?.[1];
    if (pid !== undefined && tag.get("g") === String(generation)) return `g${generation}:p${pid}`;
  }
  const file = url.split(/[?#]/u, 1)[0].split("/").at(-1);
  return OWN_WORKERS.get(file) ?? "other";
}

/**
 * Bytes by sample key over a measurement's breakdown. An entry shared by attributions with
 * different keys, or with none (shared and DOM memory), is `other`, so the keys add up to the
 * measured total.
 */
export function attributeMemory(result, generation) {
  const bytes = new Map();
  for (const entry of result.breakdown) {
    const keys = new Set(entry.attribution.map((one) => attributionKey(one, generation)));
    const key = keys.size === 1 ? [...keys][0] : "other";
    bytes.set(key, (bytes.get(key) ?? 0) + entry.bytes);
  }
  return bytes;
}

/**
 * A started guest's lateness figure at `at` (`runtime.js` `lateness()`): `measuring` until its
 * first report, then that report's worst. A report overdue by more than `LATENESS_OVERDUE_MS`
 * means the guest's loop has not run its timer: one due by `LATENESS_REPORT_MS` +
 * `LATENESS_INTERVAL_MS` after its last report (or its start) is still pending, so it is at least
 * that much late now.
 */
export function latenessFigure(entry, at) {
  if (entry === undefined) return { missing: "measuring" };
  const last = entry.at ?? entry.since;
  if (at - last > LATENESS_REPORT_MS + LATENESS_OVERDUE_MS)
    return {
      value: { ms: at - last - LATENESS_REPORT_MS - LATENESS_INTERVAL_MS, atLeast: true },
      at,
    };
  return entry.at === undefined
    ? { missing: "measuring" }
    : { value: { ms: entry.worstMs, atLeast: false }, at: entry.at };
}

/** What a figure says, without its time: a changed key is a changed figure. */
const said = (figure) =>
  figure === undefined
    ? "-"
    : "missing" in figure
      ? `${figure.missing}:${figure.detail ?? ""}`
      : String(figure.value);

/**
 * The page's monitor. `runtime()` returns the running runtime's monitor face (`RuntimeGuests`,
 * `supervisor.js` `runningGuests()`), or undefined; `post(sample)` sends one to the subscribed
 * editor.
 */
export function createResourceMonitor({
  runtime,
  post,
  // Undefined outside Chromium (Firefox, Safari): every memory figure is then `unsupported`.
  measure = globalThis.performance?.measureUserAgentSpecificMemory?.bind(globalThis.performance),
  Pressure = globalThis.PressureObserver,
  document = globalThis.document,
  now = () => Date.now(),
  heapLimit = () => globalThis.performance?.memory?.jsHeapSizeLimit,
}) {
  let running = false;
  let inFlight = false;
  /** The latest measurement of the running runtime: `{ generation, at, bytes }`. */
  let memory;
  const memoryUnsupported = typeof measure !== "function";
  const pressureUnsupported = typeof Pressure !== "function";
  /** The rejection that stopped the loop, by name; no measurement starts again before a reload. */
  let refused;
  let pressure;
  let pressureSince;
  let pressureMissing;
  let observer;
  let mode = "off";
  let timer;
  let lastPost = { said: undefined, at: -Infinity };

  function measureNext() {
    if (
      memoryUnsupported ||
      refused !== undefined ||
      inFlight ||
      !running ||
      document.visibilityState !== "visible"
    )
      return;
    const current = runtime();
    if (current === undefined) return;
    const { generation } = current;
    inFlight = true;
    Promise.resolve()
      .then(measure)
      .then(
        (result) => {
          inFlight = false;
          // A measurement that began under an earlier runtime is dropped.
          const live = runtime();
          const fresh = live?.generation === generation;
          if (fresh) memory = { generation, at: now(), bytes: attributeMemory(result, generation) };
          changed();
          measureNext();
          // Last, so a push that throws can never stop the next measurement.
          if (fresh) live.pushMemory(memory.bytes, heapLimit());
        },
        (error) => {
          inFlight = false;
          refused = typeof error?.name === "string" ? error.name : "Error";
          changed();
        },
      );
  }

  function observePressure() {
    if (pressureUnsupported || observer !== undefined || pressureMissing !== undefined) return;
    pressureSince = now();
    try {
      observer = new Pressure(
        (records) => {
          const last = records.at(-1);
          if (last === undefined) return;
          const before = said(pressureFigure());
          pressure = { state: last.state, at: now() };
          if (said(pressureFigure()) !== before) changed();
        },
        { sampleInterval: 1000 },
      );
      Promise.resolve(observer.observe("cpu")).catch((error) => {
        pressureMissing = typeof error?.name === "string" ? error.name : "Error";
        changed();
      });
    } catch (error) {
      pressureMissing = typeof error?.name === "string" ? error.name : "Error";
    }
  }

  function pressureFigure() {
    if (pressureUnsupported) return { missing: "unsupported" };
    if (pressureMissing !== undefined) return { missing: "unavailable", detail: pressureMissing };
    const at = now();
    if (pressure !== undefined && at - pressure.at <= PRESSURE_STALE_MS)
      return { value: pressure.state, at: pressure.at };
    if (
      pressure === undefined &&
      pressureSince !== undefined &&
      at - pressureSince <= PRESSURE_STALE_MS
    )
      return { missing: "measuring" };
    return { missing: "unavailable", detail: "no level in 2 s" };
  }

  /** Lateness runs while the editor watches `tab` and the project runs on a visible page. */
  function syncLateness() {
    runtime()?.setLateness(mode === "tab" && running && document.visibilityState === "visible");
  }

  /** The current `ResourceSampleV1`. */
  function sample() {
    const current = runtime();
    const at = now();
    const lateness = current?.lateness;
    const own =
      current !== undefined && memory?.generation === current.generation ? memory : undefined;
    const figure = (bytes) =>
      memoryUnsupported
        ? { missing: "unsupported" }
        : refused !== undefined
          ? { missing: "unavailable", detail: refused }
          : bytes === undefined
            ? { missing: "measuring" }
            : bytes === null
              ? { missing: "not-reported" }
              : { value: bytes, at: own.at };
    const processes = [];
    const live = new Set();
    for (const guest of current?.guests ?? []) {
      live.add(guest.key);
      processes.push({
        key: guest.key,
        kind: guest.kind,
        label: guest.label,
        memoryBytes: figure(own?.bytes.get(guest.key)),
        ...(lateness === undefined ? {} : { late: latenessFigure(lateness.get(guest.key), at) }),
      });
    }
    // Measured bytes of no live guest (one that has since exited) count as `other`.
    const rest = new Map();
    for (const [key, bytes] of own?.bytes ?? [])
      if (!live.has(key)) {
        const row = key in MEASURED_ROWS ? key : "other";
        rest.set(row, (rest.get(row) ?? 0) + bytes);
      }
    // The page's own row shows `measuring` until the runtime's first measurement, and
    // `not-reported` when a measurement had no window entry.
    if (current !== undefined && !rest.has("page"))
      rest.set("page", own === undefined ? undefined : null);
    // The page, SQLite, PGlite and the rest run no lateness probe.
    for (const [key, bytes] of rest)
      processes.push({
        key,
        ...MEASURED_ROWS[key],
        memoryBytes: figure(bytes),
        ...(lateness === undefined ? {} : { late: { missing: "not-reported" } }),
      });
    const limit = heapLimit();
    return {
      at,
      runtime: "karstbox",
      machine: { pressure: pressureFigure() },
      // The page's per-isolate heap limit, which Helm's 75 % rule compares each row with.
      heapLimitBytes:
        typeof limit === "number" && limit > 0 ? { value: limit, at } : { missing: "not-reported" },
      processes,
    };
  }

  function send(force) {
    const next = sample();
    const key = [
      said(next.machine.pressure),
      ...next.processes.map((row) => {
        const { memoryBytes } = row;
        return `${row.key}=${said(memoryBytes)}@${"at" in memoryBytes ? memoryBytes.at : ""}`;
      }),
    ].join("|");
    const due =
      force ||
      key !== lastPost.said ||
      next.at - lastPost.at >= (mode === "tab" ? TAB_INTERVAL_MS : FOOTER_REPEAT_MS);
    if (!due) return;
    lastPost = { said: key, at: next.at };
    post(next);
  }

  function changed() {
    if (mode !== "off") send(false);
  }

  document.addEventListener?.("visibilitychange", () => {
    syncLateness();
    measureNext();
  });

  return Object.freeze({
    /** The lifecycle screen is `running` (true) or not. */
    running(on) {
      if (on === running) return;
      running = on;
      syncLateness();
      if (on) {
        observePressure();
        measureNext();
      }
    },
    /** The editor's subscription: `footer`, `tab` or `off`; a reset binding is `off`. */
    subscribe(next) {
      mode = next === "footer" || next === "tab" ? next : "off";
      clearInterval(timer);
      timer = undefined;
      syncLateness();
      if (mode === "off") return;
      // Each tick also starts lateness on a runtime that replaced the last one (a Restart).
      timer = setInterval(() => {
        syncLateness();
        send(false);
      }, TICK_MS);
      send(true);
    },
    sample,
  });
}
