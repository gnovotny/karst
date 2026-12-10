/**
 * Error handoff from Karst's automatic per-component boundaries to authored `Errored`.
 *
 * Each project component renders inside an automatic error boundary (ESM `image/registry.ts`,
 * interpreted `shared-client-adapter.ts`). Stock Solid has none, so a child component's render
 * error reaches the nearest authored `Errored`. The automatic boundary keeps that behavior: its
 * kernel `passThrough` predicate (`solid-kernel` boundaries.ts) answers true when an authored
 * error boundary encloses it, and the authored boundary collects the error with its original
 * source, so its fallback heals after a fix and its `reset()` re-runs the component. Without one
 * the automatic boundary contains the error itself.
 *
 * The app's fallback shows, but the fault is still reported: when an app error boundary (authored
 * or rendered by a package) collects an error, the automatic boundary nearest the node that threw
 * publishes the report it would have published had it contained the error, with its slot, which
 * counts as failing until it runs clean (`reportAppCaughtError`). A package's `Errored` around
 * code a component passed it has no automatic boundary below it: the component that rendered the
 * package reports; state outside every component (a module's root) has none above it: the
 * component that read it reports. While a reveal propagates, the report records the failure in
 * the reveal instead, which rolls back, as the boundary's own fallback does. Of a managed read's
 * failure only a server code fault is reported here (`serverCodeFaultOf`): the read reports a host
 * or transport fault itself, and an answer the server function's author wrote is not reported.
 *
 * Authored is decided structurally: the first error boundary above that Karst did not create.
 * The application's interpreted view root hands errors on like a component boundary and counts
 * as automatic. Karst's other error boundaries (a program instance's view root, the attachment
 * activation boundary, the generated Helm root) are system boundaries and end the search with
 * false: they would turn a component error into an instance or application failure.
 */

import type { KernelBoundary } from "./claimant-boundary";

/** `Boundary._type` of an error boundary (`solid-kernel` `STATUS_ERROR`). */
const STATUS_ERROR = 1 << 1;

/**
 * Each automatic boundary, with its report of an error an app boundary collected for it: what its
 * own fallback would have done, true when it reported or recorded the error. The interpreted view
 * root reports none.
 */
const automatic = new WeakMap<object, ((error: unknown) => boolean) | undefined>();
/**
 * Failures an app boundary collected that were reported. The kernel collects one failure once per
 * reader; the node that threw records it as one `StatusError` per failed run, which a thrown
 * primitive also gets.
 */
const reportedAppCaught = new WeakSet<object>();
const system = new WeakSet<object>();
/** System boundaries identified by structure rather than marked (the ESM Helm root, `image/registry.ts`). */
let structurallySystem: ((boundary: KernelBoundary) => boolean) | undefined;

/** The kernel boundary record `owner` reports to under `key`, if any. */
export function kernelBoundaryOf(key: symbol, owner: object | null): KernelBoundary | undefined {
  if (owner === null) return undefined;
  const record = (owner as { readonly _context?: Record<PropertyKey, unknown> })._context?.[key];
  return typeof record === "object" && record !== null ? (record as KernelBoundary) : undefined;
}

/**
 * Records the automatic component boundary `record`: skipped by the search. `report` publishes an
 * error an app boundary collected for it (`reportAppCaughtError`).
 */
export function markAutomaticErrorBoundary(
  record: KernelBoundary | undefined,
  report?: (error: unknown) => boolean,
): KernelBoundary | undefined {
  if (record !== undefined) automatic.set(record, report);
  return record;
}

/** Records a Karst system error boundary: the search ends at it with false. */
export function markSystemErrorBoundary(record: KernelBoundary | undefined): void {
  if (record !== undefined) system.add(record);
}

/** Installs the structural system-boundary test (the ESM registry's Helm root check). */
export function setStructuralSystemErrorBoundary(
  test: (boundary: KernelBoundary) => boolean,
): void {
  structurallySystem = test;
}

/**
 * Whether the nearest error boundary at or above `start` that is not automatic is authored: an
 * error thrown under `start` reaches an authored `Errored` before any system boundary.
 */
export function authoredErrorBoundaryAt(start: KernelBoundary | null): boolean {
  for (let b = start; b !== null; b = b._parent) {
    if ((b._type & STATUS_ERROR) === 0 || automatic.has(b)) continue;
    return !system.has(b) && structurallySystem?.(b) !== true;
  }
  return false;
}

/**
 * Whether the error boundary `record` is the app's: authored, or rendered by a package. Not
 * automatic (what it contains is a component fault) and not a system boundary.
 */
export function isAppErrorBoundary(record: KernelBoundary): boolean {
  return (
    (record._type & STATUS_ERROR) !== 0 &&
    !automatic.has(record) &&
    !system.has(record) &&
    structurallySystem?.(record) !== true
  );
}

/** Whether an authored `Errored` encloses the automatic boundary `record` (see {@link authoredErrorBoundaryAt}). */
export function authoredErrorBoundaryEncloses(record: KernelBoundary): boolean {
  return authoredErrorBoundaryAt(record._parent);
}

/**
 * The report of the nearest automatic boundary at or above `start`; null when a system boundary
 * comes first, undefined when neither does.
 */
function reportAt(start: KernelBoundary | null): ((error: unknown) => boolean) | null | undefined {
  for (let b = start; b !== null; b = b._parent) {
    if (automatic.has(b)) {
      const report = automatic.get(b);
      if (report !== undefined) return report;
    } else if (
      (b._type & STATUS_ERROR) !== 0 &&
      (system.has(b) || structurallySystem?.(b) === true)
    )
      return null;
  }
  return undefined;
}

/**
 * An app error boundary collected `error`, thrown by `thrower`, whose nearest boundary is
 * `thrownAt`, and read by a node whose nearest boundary is `readAt`: the nearest automatic
 * boundary at or above `thrownAt` reports the error as if it had contained it. A system boundary
 * on the way ends the search: what threw is not a component of the app (a program instance's).
 * State outside every component (a module's root) reaches neither: the reader's component
 * reports. Each failure is reported once.
 */
export function reportAppCaughtError(
  thrower: object,
  thrownAt: KernelBoundary | null,
  readAt: KernelBoundary | null,
  error: unknown,
): void {
  const recorded = (thrower as { readonly _x?: { readonly _error?: unknown } | null })._x?._error;
  const failure = typeof recorded === "object" && recorded !== null ? recorded : error;
  const once = typeof failure === "object" && failure !== null;
  if (once && reportedAppCaught.has(failure)) return;
  let report = reportAt(thrownAt);
  if (report === undefined) report = reportAt(readAt);
  if (report?.(error) === true && once) reportedAppCaught.add(failure);
}
