// What Helm's footer and Resources tab draw from a sample, the karstbox page's `ResourceSampleV1`
// or the Node route's `NodeResourceSampleV1`: each figure or its reason, the warning levels
// (karstbox: amber over 75 % of the per-isolate heap limit, red at `critical` pressure; Node: amber
// at 80 % and red at 90 % of machine memory used, on Linux only), staleness and the tab's in-memory
// history.
import type {
  Figure,
  KarstboxResourcesMode,
  Lateness,
  PressureLevel,
  ResourceSampleV1,
} from "@karst/client-runtime/karstbox-bridge";
import type { NodeResourceSampleV1 } from "../project-resources-protocol";

/** Either runtime's sample. */
export type ResourceSample = ResourceSampleV1 | NodeResourceSampleV1;
export type ResourceRow = ResourceSample["processes"][number];

/** Where samples come from: the karstbox page's bridge, or the Node route's poller. */
export interface ResourceSource {
  /**
   * `onMissed` hears each read that delivered no sample, and whether the server answered it; only
   * the Node poller reads, so the karstbox bridge never calls it.
   */
  watchResources(
    mode: KarstboxResourcesMode,
    listener: (sample: ResourceSample) => void,
    onMissed?: (reachable: boolean) => void,
  ): () => void;
}

/** A sample older than this is drawn as stale. */
const RESOURCE_STALE_MS = 6_000;
/** The Resources tab's charts keep this much history, in memory only. */
export const RESOURCE_HISTORY_MS = 10 * 60_000;
/** Amber when one process's memory passes this share of the sample's `jsHeapSizeLimit`. */
const MEMORY_AMBER_SHARE = 0.75;
/** Node: amber and red at these shares of machine memory used (Dyad's thresholds). */
const MACHINE_MEMORY_AMBER_SHARE = 0.8;
const MACHINE_MEMORY_RED_SHARE = 0.9;
const PRESSURE_LEVELS: readonly PressureLevel[] = ["nominal", "fair", "serious", "critical"];

export type ResourceLevel = "normal" | "amber" | "red";

const REASONS = {
  measuring: "Measuring",
  "not-reported": "Not reported",
  unavailable: "Unavailable",
  unsupported: "Unavailable (not in this browser)",
} as const;

/** The figure's value through `format`, or its reason spelled out. */
export function figureText<T>(figure: Figure<T>, format: (value: T) => string): string {
  if ("missing" in figure)
    return figure.detail === undefined
      ? REASONS[figure.missing]
      : `${REASONS[figure.missing]} (${figure.detail})`;
  return format(figure.value);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

/**
 * A lateness figure's text: `12 ms`, `3.1 s`, `≥ 2.4 s` for a silent guest's bound, `—` for a row
 * that runs no probe, or its reason.
 */
export function latenessText(figure: Figure<Lateness>): string {
  if ("missing" in figure && figure.missing === "not-reported") return "—";
  return figureText(figure, ({ ms, atLeast }) => {
    const text = ms < 1_000 ? `${String(Math.round(ms))} ms` : `${(ms / 1_000).toFixed(1)} s`;
    return atLeast ? `≥ ${text}` : text;
  });
}

/**
 * Whether a sample carries lateness: the karstbox page measures it only while the editor watches
 * `tab`; Node samples have none.
 */
export function sampleHasLateness(sample: ResourceSample): boolean {
  return sample.runtime === "karstbox" && sample.processes.some((row) => row.late !== undefined);
}

/**
 * Whether the browser has neither monitor API (outside Chromium): a karstbox sample whose pressure
 * and every memory figure, of at least one row, are `unsupported`. The footer then draws nothing,
 * and the tab an empty state.
 */
export function sampleUnsupported(sample: ResourceSample): boolean {
  const unsupported = (figure: Figure<unknown>) =>
    "missing" in figure && figure.missing === "unsupported";
  return (
    sample.runtime === "karstbox" &&
    unsupported(sample.machine.pressure) &&
    sample.processes.length > 0 &&
    sample.processes.every((row) => unsupported(row.memoryBytes))
  );
}

/**
 * `bridge`'s `mode` watch, ended after the first unsupported sample it delivers: the browser's APIs
 * do not change, so the page need not keep sampling (or run lateness probes) for a view that shows
 * none of it. Returns the stop.
 */
export function watchUntilUnsupported(
  bridge: ResourceSource,
  mode: KarstboxResourcesMode,
  listener: (sample: ResourceSample) => void,
  onMissed?: (reachable: boolean) => void,
): () => void {
  const stop = bridge.watchResources(
    mode,
    (sample) => {
      listener(sample);
      if (sampleUnsupported(sample)) stop();
    },
    onMissed,
  );
  return stop;
}

/** How old a figure measured at `at` is, coarsely. */
export function ageText(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 5) return "now";
  if (seconds < 120) return `${seconds} s ago`;
  return `${Math.round(seconds / 60)} min ago`;
}

export function sampleStale(sample: ResourceSample, now: number): boolean {
  return now - sample.at > RESOURCE_STALE_MS;
}

/**
 * A sum over rows. On Node, when some rows have no figure, `without` names them: the value is then
 * a lower bound.
 */
export type ResourceTotal = Figure<number> & { readonly without?: string };

/**
 * The sum of `figure` over `rows` that have one, with the oldest time among them. `lowerBound`: the
 * rows without a figure are named in `without`. Without any figure, the first row's reason.
 */
function sumRows<Row extends { readonly label: string }>(
  rows: readonly Row[],
  figure: (row: Row) => Figure<number> | undefined,
  lowerBound: boolean,
): ResourceTotal {
  let sum = 0;
  let at: number | undefined;
  const without: string[] = [];
  for (const row of rows) {
    const value = figure(row);
    if (value !== undefined && "value" in value) {
      sum += value.value;
      at = Math.min(at ?? Infinity, value.at);
    } else without.push(row.label);
  }
  if (at === undefined) return (rows[0] && figure(rows[0])) ?? { missing: "measuring" };
  return lowerBound && without.length > 0
    ? { value: sum, at, without: without.join(", ") }
    : { value: sum, at };
}

/**
 * The Karst total. In karstbox every row is its own Worker and the rows partition the measured
 * total, so the rows with a figure add up to the tab as last measured. On Node a process's figure
 * already holds its threads, so only `process` rows add up, and a process without a figure makes
 * the sum a lower bound. Without any figure, the total is the first row's reason.
 */
export function memoryTotal(sample: ResourceSample): ResourceTotal {
  if (sample.runtime === "node")
    return sumRows(
      sample.processes.filter((row) => row.kind === "process"),
      (row) => row.memoryBytes,
      true,
    );
  return sumRows(sample.processes, (row) => row.memoryBytes, false);
}

/** A total's value through `format`, as `≥ value (without ...)` when it is a lower bound. */
export function totalText(total: ResourceTotal, format: (value: number) => string): string {
  if ("value" in total && total.without !== undefined)
    return `≥ ${format(total.value)} (without ${total.without})`;
  return figureText(total, format);
}

/**
 * One row's memory level against the page's per-isolate heap limit, which the sample carries. A
 * process, thread or page row can warn; `other` kinds (SQLite, PGlite, the rest) never do.
 */
export function memoryLevel(sample: ResourceSample, row: ResourceRow): ResourceLevel {
  // Node warns on the machine, not per process.
  if (sample.runtime === "node") return "normal";
  const limit = sample.heapLimitBytes;
  if (row.kind === "other" || !("value" in limit) || !("value" in row.memoryBytes)) return "normal";
  return row.memoryBytes.value > limit.value * MEMORY_AMBER_SHARE ? "amber" : "normal";
}

/** The sample's memory level: karstbox, amber when any one row passes the share; Node, the machine's. */
export function sampleMemoryLevel(sample: ResourceSample): ResourceLevel {
  if (sample.runtime === "node") return machineMemoryLevel(sample);
  return sample.processes.some((row) => memoryLevel(sample, row) === "amber") ? "amber" : "normal";
}

/**
 * Node: machine memory used against R10's 80 % and 90 %, on Linux only. Elsewhere the figure is
 * total less free memory, which counts reclaimable caches as used, so it has no level.
 */
export function machineMemoryLevel(sample: NodeResourceSampleV1): ResourceLevel {
  const memory = sample.machine.memory;
  if (!("value" in memory) || memory.value.source === "fallback") return "normal";
  const share = memory.value.usedBytes / memory.value.totalBytes;
  return share >= MACHINE_MEMORY_RED_SHARE
    ? "red"
    : share >= MACHINE_MEMORY_AMBER_SHARE
      ? "amber"
      : "normal";
}

/** Node: the share of machine memory used, or its reason. */
export function machineMemoryText(sample: NodeResourceSampleV1): string {
  return figureText(
    sample.machine.memory,
    (memory) => `${formatPercent((memory.usedBytes / memory.totalBytes) * 100)} used`,
  );
}

/**
 * Node: Karst's processes' CPU as a share of the whole machine, 0 to 100, from the rows with a
 * figure; a lower bound when some process has none. Without any figure, the first process's reason.
 */
export function karstCpuShare(sample: NodeResourceSampleV1): ResourceTotal {
  const total = sumRows(
    sample.processes.filter((row) => row.kind === "process"),
    (row) => row.cpuPercentOfCore,
    true,
  );
  if (!("value" in total)) return total;
  return { ...total, value: Math.min(100, total.value / sample.machine.logicalCores) };
}

/** The tip's machine load and memory figures; one the sample lacks is absent. */
function footerFigures(sample: ResourceSample): {
  readonly load?: string;
  readonly memory?: string;
} {
  if (sample.runtime === "node") {
    const { cpuPercent, memory } = sample.machine;
    const gigabytes = (bytes: number) => (bytes / 1e9).toFixed(1);
    return {
      ...("value" in cpuPercent ? { load: `CPU ${formatPercent(cpuPercent.value)}` } : {}),
      ...("value" in memory
        ? {
            memory: `${gigabytes(memory.value.usedBytes)} of ${gigabytes(memory.value.totalBytes)} GB`,
          }
        : {}),
    };
  }
  const { pressure } = sample.machine;
  const total = memoryTotal(sample);
  return {
    // Critical pressure is already named as the concern.
    ...("value" in pressure && pressure.value !== "critical"
      ? { load: `Machine load ${pressure.value}` }
      : {}),
    ...("value" in total ? { memory: formatBytes(total.value) } : {}),
  };
}

/**
 * The footer icon's state: the worst level among machine load and memory, and a short tip. The tip
 * names each concern (karstbox: critical pressure, a process past the memory share; Node: machine
 * memory), then the figures (Node: the machine's CPU and memory; karstbox: machine load and the
 * Karst total). A stale sample's figures are left out for why none are newer: `reachable` false
 * when the last read got no answer from the server.
 */
export function footerState(
  sample: ResourceSample,
  stale: boolean,
  reachable = true,
): { readonly level: ResourceLevel; readonly tip: string } {
  const load = sample.runtime === "node" ? "normal" : pressureLevel(sample.machine.pressure);
  const memory = sampleMemoryLevel(sample);
  const parts: string[] = [];
  if (load === "red") parts.push("Heavy machine load");
  if (memory !== "normal") parts.push(memory === "red" ? "Memory nearly full" : "Memory high");
  if (stale) parts.push(reachable ? "No recent figures" : "Server not reachable");
  else {
    const figures = footerFigures(sample);
    if (figures.load !== undefined) parts.push(figures.load);
    if (figures.memory !== undefined)
      parts.push(memory === "normal" ? `Memory ${figures.memory}` : figures.memory);
  }
  const levels = [load, memory];
  const level = levels.includes("red") ? "red" : levels.includes("amber") ? "amber" : "normal";
  return { level, tip: parts.length === 0 ? "Resources" : parts.join(" · ") };
}

/** Node: a row's CPU, `38%` of a core for a process and `21% busy` of its event loop for a thread. */
export function cpuText(row: ResourceRow): string | undefined {
  if ("cpuPercentOfCore" in row && row.cpuPercentOfCore !== undefined)
    return figureText(row.cpuPercentOfCore, formatPercent);
  if ("busyPercent" in row && row.busyPercent !== undefined)
    return figureText(row.busyPercent, (value) => `${formatPercent(value)} busy`);
  return undefined;
}

export function formatPercent(value: number): string {
  return `${value.toFixed(0)}%`;
}

export function pressureLevel(pressure: Figure<PressureLevel>): ResourceLevel {
  return "value" in pressure && pressure.value === "critical" ? "red" : "normal";
}

/** Steps of the footer's four-step band: 1 nominal to 4 critical, 0 without a level. */
export function pressureSteps(pressure: Figure<PressureLevel>): number {
  return "value" in pressure ? PRESSURE_LEVELS.indexOf(pressure.value) + 1 : 0;
}

export interface HistoryPoint {
  readonly at: number;
  /** The Karst total in bytes, when the sample had one and it was not a lower bound. */
  readonly memory?: number;
  /** 1 to 4, when the sample had a current pressure level. */
  readonly pressure?: number;
  /** Node: machine CPU, 0 to 100, when the sample had it. */
  readonly cpu?: number;
}

/** Appends `sample` to `history` and drops points older than `RESOURCE_HISTORY_MS`. */
export function appendHistory(
  history: readonly HistoryPoint[],
  sample: ResourceSample,
): HistoryPoint[] {
  const total = memoryTotal(sample);
  const steps = sample.runtime === "node" ? 0 : pressureSteps(sample.machine.pressure);
  const cpu = sample.runtime === "node" ? sample.machine.cpuPercent : undefined;
  const point: HistoryPoint = {
    at: sample.at,
    // A lower bound is no point: storing it would draw a drop as if memory were freed.
    ...("value" in total && total.without === undefined ? { memory: total.value } : {}),
    ...(steps === 0 ? {} : { pressure: steps }),
    ...(cpu !== undefined && "value" in cpu ? { cpu: cpu.value } : {}),
  };
  return [...history.filter((entry) => sample.at - entry.at <= RESOURCE_HISTORY_MS), point];
}

/**
 * SVG paths over `history` in a `width` x `height` box from `RESOURCE_HISTORY_MS` ago to `now`:
 * the `line` through the points that have `field`, and the `area` between it and the baseline.
 * `step` holds each value until the next point, and the last until now (a level such as pressure);
 * otherwise points join straight. Undefined without a point.
 */
export function chartPath(
  history: readonly HistoryPoint[],
  field: "memory" | "pressure" | "cpu",
  options: {
    readonly now: number;
    readonly width: number;
    readonly height: number;
    readonly max: number;
    readonly step: boolean;
  },
): { readonly line: string; readonly area: string } | undefined {
  const { now, width, height, max, step } = options;
  const points = history
    .filter((point) => point[field] !== undefined)
    .map((point) => ({
      x: Math.max(0, width - ((now - point.at) / RESOURCE_HISTORY_MS) * width).toFixed(1),
      y: (height - (Math.min(point[field]!, max) / max) * height).toFixed(1),
    }));
  const [first] = points;
  if (first === undefined) return undefined;
  const last = points.at(-1)!;
  const base = height.toFixed(1);
  if (step) {
    const path = points
      .slice(1)
      .map((point) => ` H${point.x} V${point.y}`)
      .join("");
    const end = ` H${width.toFixed(1)}`;
    return {
      line: `M${first.x},${first.y}${path}${end}`,
      area: `M${first.x},${base} V${first.y}${path}${end} V${base} Z`,
    };
  }
  const path = points.map((point) => `${point.x},${point.y}`);
  return {
    line: `M${path.join(" L")}`,
    area: `M${first.x},${base} L${path.join(" L")} L${last.x},${base} Z`,
  };
}

/** Each row's memory against the largest figure in the sample, 0 to 1; rows without one are absent. */
export function rowShares(sample: ResourceSample): Map<string, number> {
  const values = sample.processes.flatMap((row) =>
    "value" in row.memoryBytes ? [[row.key, row.memoryBytes.value] as const] : [],
  );
  const largest = Math.max(0, ...values.map(([, value]) => value));
  return new Map(values.map(([key, value]) => [key, largest > 0 ? value / largest : 0]));
}

/**
 * The tab's one status line: the charts' window and when memory was last measured, or, past
 * `RESOURCE_STALE_MS`, how long no sample has come; `reachable` as in `footerState`.
 */
export function statusLine(
  sample: ResourceSample,
  now: number,
  reachable = true,
): { readonly text: string; readonly stale: boolean } {
  if (sampleStale(sample, now))
    return {
      text: `${reachable ? "No new figures" : "Server not reachable"} for ${ageText(sample.at, now).replace(/ ago$/u, "")}`,
      stale: true,
    };
  const total = memoryTotal(sample);
  if (!("value" in total)) return { text: "Last 10 minutes", stale: false };
  const age = ageText(total.at, now);
  return {
    text: `Last 10 minutes · measured ${age === "now" ? "just now" : age}`,
    stale: false,
  };
}

/** The pressure level capitalised, or its reason. */
export function pressureText(pressure: Figure<PressureLevel>): string {
  return figureText(pressure, (level) => level[0]!.toUpperCase() + level.slice(1));
}

/**
 * What a view holds while `on`: `start()`'s watch, started once when `on` turns true and stopped
 * when it turns false. Returns the stop function now held.
 */
export function holdWhile(
  on: boolean,
  held: (() => void) | undefined,
  start: () => () => void,
): (() => void) | undefined {
  if (on) return held ?? start();
  held?.();
  return undefined;
}

export interface ResourceTimers {
  setInterval(callback: () => void, ms: number): number;
  clearInterval(id: number): void;
}

/**
 * The Resources tab's watch: `tab` samples and the 1 s clock of their ages, started and stopped
 * together; both end after an unsupported sample.
 */
export function watchTab(
  bridge: ResourceSource,
  timers: ResourceTimers,
  onSample: (sample: ResourceSample) => void,
  onTick: () => void,
  onMissed?: (reachable: boolean) => void,
): () => void {
  const clock = timers.setInterval(onTick, 1_000);
  const stop = watchUntilUnsupported(
    bridge,
    "tab",
    (sample) => {
      onSample(sample);
      if (sampleUnsupported(sample)) timers.clearInterval(clock);
    },
    onMissed,
  );
  onTick();
  return () => {
    stop();
    timers.clearInterval(clock);
  };
}
