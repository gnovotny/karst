/**
 * Work counters for measurement harnesses. Product code
 * reports named counts, timed spans and revision marks here; nothing is recorded unless a harness
 * has installed a sink on `globalThis.__karstWorkSinkV1` before the code runs. Without a sink each
 * call is one global property read. Not product telemetry: no sink ships in Karst, and the sink
 * owns aggregation and its bounds.
 *
 * It lives in `@karst/crypto` because the project service, server host, project service, client executor
 * and browser shell all depend on this package and its browser binding.
 */

/** The harness-installed receiver. Counts and spans aggregate by name; marks form a timeline. */
export interface WorkSinkV1 {
  count(name: string, amount: number): void;
  span(name: string, ms: number): void;
  mark(name: string, fields?: WorkMarkFieldsV1): void;
  /**
   * A differential test's receiver for retained results: `reused` is what the product used,
   * `rebuilt` the same result derived without the retained state. Only a sink with `audit` makes
   * the product pay for the rebuild.
   */
  audit?(name: string, reused: unknown, rebuilt: unknown): void;
  /**
   * Whether the harness asks for the named measurement that costs work of its own (the boundary
   * channel's clone timing). Only a sink that answers true makes the product pay for it.
   */
  measured?(name: string): boolean;
}

export type WorkMarkFieldsV1 = Readonly<Record<string, string | number | boolean | undefined>>;

const SINK = "__karstWorkSinkV1";

function sink(): WorkSinkV1 | undefined {
  return (globalThis as { [SINK]?: WorkSinkV1 })[SINK];
}

/** True when a harness observes work; use it to skip computing a count that costs work itself. */
export function workObserved(): boolean {
  return sink() !== undefined;
}

/**
 * Run `run` with no sink installed: an audit's own work is not the product's. `run` is
 * synchronous (a promise does not type-check), so the sink is back once it returns.
 */
export function workUnobserved<T>(
  run: () => T,
  ..._synchronous: T extends PromiseLike<unknown> ? [never] : []
): T {
  const global = globalThis as { [SINK]?: WorkSinkV1 };
  const installed = global[SINK];
  if (installed === undefined) return run();
  delete global[SINK];
  try {
    return run();
  } finally {
    global[SINK] = installed;
  }
}

/** True when the sink asks for the costly measurement `name` (`WorkSinkV1.measured`). */
export function workMeasured(name: string): boolean {
  return sink()?.measured?.(name) === true;
}

/** Add `amount` to the named counter. */
export function workCount(name: string, amount = 1): void {
  sink()?.count(name, amount);
}

/** Start a span: a clock reading when observed, otherwise `undefined` and no clock read. */
export function workStart(): number | undefined {
  return sink() === undefined ? undefined : performance.now();
}

/** End a span started by `workStart`, adding one call and its elapsed time to `name`. */
export function workEnd(name: string, start: number | undefined): void {
  if (start === undefined) return;
  sink()?.span(name, performance.now() - start);
}

/** Add one call of an already measured `ms` to `name` (for timers that keep their own clock). */
export function workSpan(name: string, ms: number): void {
  sink()?.span(name, ms);
}

/** Time one synchronous call. */
export function workTimed<T>(name: string, run: () => T): T {
  const start = workStart();
  try {
    return run();
  } finally {
    workEnd(name, start);
  }
}

/** Time one asynchronous call. */
export async function workTimedAsync<T>(name: string, run: () => Promise<T>): Promise<T> {
  const start = workStart();
  try {
    return await run();
  } finally {
    workEnd(name, start);
  }
}

/**
 * Report a result derived from retained state: when the sink audits, `rebuild` derives the same
 * result without that state and the sink receives both. Otherwise `rebuild` never runs.
 */
export function workAudit<T>(name: string, reused: T, rebuild: () => T): void {
  const receiver = sink();
  if (receiver?.audit !== undefined) receiver.audit(name, reused, rebuild());
}

/** Record one timeline point, correlated to a revision through `fields`. */
export function workMark(name: string, fields?: WorkMarkFieldsV1): void {
  sink()?.mark(name, fields);
}

/** The global a browser-lane page sets to `"assert"`: a page has no `process.env`. */
export const REUSE_ASSERT_GLOBAL = "__karstReuseAssertV1";

/**
 * Whether reuse audits run: each derives a retained result again without the retained state and
 * throws on a difference. On under `KARST_REUSE_ASSERT=assert` (every Vitest lane sets it; child
 * processes and Worker threads inherit it) or, in a page, `globalThis[REUSE_ASSERT_GLOBAL] ===
 * "assert"`. Off in the product.
 */
export function reuseAssertEnabled(): boolean {
  return (
    (typeof process !== "undefined" && process.env?.["KARST_REUSE_ASSERT"] === "assert") ||
    (globalThis as Record<string, unknown>)[REUSE_ASSERT_GLOBAL] === "assert"
  );
}
