// What this runtime reports about memory, in one place.
//
// `process.memoryUsage()`, `v8.getHeapStatistics()` and `os.totalmem()/freemem()` are three views
// of the same question, and they have to agree: code routinely computes a used-memory *fraction*
// from a pair drawn across them.
//
// Reporting zero is the one thing worse than approximating. A zero total turns every such fraction
// into NaN or Infinity, and a low-memory guard that compares against it then either always fires or
// never does — silently, with no error to trace. So these return the best number available and a
// stable plausible one otherwise.
//
// The best number is the page's measurement (`measureUserAgentSpecificMemory`, the resource
// monitor in `web/resources.js`), pushed after each one to each booted guest the measurement
// names: `rss` the bytes of every Worker of this process, `heapUsed` this Worker's own,
// `heapLimit` the page's per-isolate `jsHeapSizeLimit`. Until the first push arrives the readers
// keep the fallback.

/** Chromium exposes a coarse heap readout; nothing else does. */
type HeapReadout = { used: number; total: number; limit: number };

/** The page's measured figure for this Worker (`setMeasuredMemory`). */
interface MeasuredMemory {
  readonly rss: number;
  readonly heapUsed: number;
  readonly heapLimit?: number;
}

const FALLBACK: HeapReadout = {
  used: 256 * 1024 * 1024,
  total: 512 * 1024 * 1024,
  limit: 2048 * 1024 * 1024,
};

let measured: MeasuredMemory | undefined;
let peakRss = 0;

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Takes the page's figure: `{ rss, heapUsed, heapLimit? }`, every value a positive byte count,
 * `heapUsed` within `rss` (the Worker is one of the process's). Anything else, an unknown key
 * included, is dropped and the previous figure stands.
 */
export function setMeasuredMemory(value: unknown): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  const figure = value as Record<string, unknown>;
  if (
    !Object.keys(figure).every((key) => key === "rss" || key === "heapUsed" || key === "heapLimit")
  )
    return;
  const { rss, heapUsed, heapLimit } = figure;
  if (!positive(rss) || !positive(heapUsed) || heapUsed > rss) return;
  if (heapLimit !== undefined && !positive(heapLimit)) return;
  measured = heapLimit === undefined ? { rss, heapUsed } : { rss, heapUsed, heapLimit };
  peakRss = Math.max(peakRss, rss);
}

/**
 * The heap as `v8` and `memoryUsage()` report it. Measured: `used` is the Worker's own bytes,
 * `total` the fallback's within the process's `rss` and at least `used`, and `limit` at least
 * `total`, so `used <= total <= rss` and `total <= limit`.
 */
export function heapReadout(): HeapReadout {
  if (measured !== undefined) {
    const total = Math.max(measured.heapUsed, Math.min(FALLBACK.total, measured.rss));
    return {
      used: measured.heapUsed,
      total,
      limit: Math.max(total, measured.heapLimit ?? FALLBACK.limit),
    };
  }
  const memory = (
    performance as unknown as {
      memory?: {
        usedJSHeapSize: number;
        totalJSHeapSize: number;
        jsHeapSizeLimit: number;
      };
    }
  ).memory;
  if (memory && typeof memory.totalJSHeapSize === "number" && memory.totalJSHeapSize > 0) {
    return {
      used: memory.usedJSHeapSize,
      total: memory.totalJSHeapSize,
      limit: memory.jsHeapSizeLimit,
    };
  }
  return FALLBACK;
}

/** `process.memoryUsage().rss`: the process's measured bytes, else the heap's total. */
export function residentSetSize(): number {
  return measured?.rss ?? heapReadout().total;
}

/** `process.memoryUsage()`. */
export function memoryUsage(): {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
} {
  const { used, total } = heapReadout();
  return { rss: residentSetSize(), heapTotal: total, heapUsed: used, external: 0, arrayBuffers: 0 };
}

/** `process.availableMemory()`: the heap's room below its limit. */
export function availableMemory(): number {
  const { used, limit } = heapReadout();
  return Math.max(0, limit - used);
}

/** `process.resourceUsage().maxRSS`, in KiB rounded up: the largest measured rss, else the heap's total. */
export function maxResidentSetKb(): number {
  return Math.ceil((measured === undefined ? heapReadout().total : peakRss) / 1024);
}

/**
 * What `os.totalmem()` reports.
 *
 * `navigator.deviceMemory` is the only device-level signal a browser gives, in GiB and deliberately
 * coarse (it buckets, and caps at 8). Absent it, 8 GiB is a defensible constant: the point is a
 * non-zero, stable denominator, not accuracy about hardware we cannot see. Never below the
 * process's rss, so `rss / totalmem()` stays within 1.
 */
export function totalMemory(): number {
  const gib = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory;
  const gigabytes = typeof gib === "number" && gib > 0 ? gib : 8;
  return Math.max(gigabytes * 1024 ** 3, residentSetSize());
}

/** What `os.freemem()` reports: the share of `totalMemory()` this process has not accounted for. */
export function freeMemory(): number {
  const { used, limit } = heapReadout();
  const total = totalMemory();
  const taken = measured?.rss ?? Math.min(used, limit);
  // Never zero and never above the total, so a fraction computed from the pair stays in [0, 1].
  return Math.max(1024 * 1024, total - Math.min(taken, total));
}
