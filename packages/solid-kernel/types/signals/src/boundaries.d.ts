import { type Transaction } from "./core/scheduler.js";
import type { Computed, Owner, Signal } from "./core/types.js";
import { type Accessor } from "./signals.js";
interface Boundary {
    /** STATUS_PENDING (loading) or STATUS_ERROR. */
    _type: number;
    _parent: Boundary | null;
    _owner: Owner;
    _tree: Computed<any>;
    /** Null during the output's first pass (its post-check decides then). */
    _output: Computed<any> | null;
    /** Frame readers under it carrying its status: caught, or (loading,
     * showing content) forwarded — the `on` re-arm collects those. Each maps
     * to what it waits on: itself, or (error) the source that threw. */
    _readers: Map<Computed<any>, Computed<any>>;
    /** Loading: has shown content. Fresh again after an `on` re-arm found
     * something pending. */
    _initialized: boolean;
    /** Loading: `on` changed this flush — collecting until the seam. */
    _armed: boolean;
    /** The lane the arming pass was work of (a display-ahead read in `on`:
     * `latest`, `isPending`): the swap it causes is that lane's — shown now,
     * beside the held frame — not the frame's. `_lane` is set when the arm
     * flips the boundary and consumed by the swap pass. */
    _armLane: Transaction | null;
    /** Next swap's lane. An error caught ahead carries the reader's lane;
     * recovery of that fallback stays in its output's lane until it ends. */
    _lane: Transaction | null;
    /** DEV: the arm was display-ahead (a lane) — the fallback shows now,
     * whatever holds the frame; no LOADING_ON_OUTSIDE_HOLD report. */
    _ahead?: boolean;
    /** The output's last pass chose the fallback: readers under it are off
     * screen (`hiddenBy`). */
    _fallback: boolean;
    /** User effects whose run came due behind the fallback: re-queued at the
     * reveal (`heldRun`). */
    _runs: Set<Computed<any>> | null;
    /** Karst: set on an error boundary disposed on its fallback or with held runs; a forwarder
     * that named it calls it when a later boundary reclaims that content (`releaseDisposed`). */
    _reclaimed?: () => void;
    /** Reveal order (reveal.ts): the controller that owns this slot until it
     * has shown content, and the state it forces — the fallback (`_gated`),
     * or nothing at all (`_collapsed`). */
    _reveal: object | null;
    _gated: boolean;
    _collapsed: boolean;
    _error: Signal<unknown> | null;
    _show: (b: Boundary) => unknown;
    /** The fallback's own computed, in its own scope like `Show`'s function
     * child: instantiated once per show and kept across the output's
     * re-derives while it shows (#3991). */
    _fb: Computed<unknown> | null;
    /** Karst (error only): answers true for an error this boundary does not
     * collect (`passesBy`). */
    _passThrough?: (error: unknown) => boolean;
}
/** Context key: the reveal controller a Loading boundary created here is a
 * slot of (reveal.ts); a boundary clears it for its content — only direct
 * children are slots. */
export declare const REVEAL: unique symbol;
/** Reveal order (reveal.ts), installed when something imports
 * `createRevealOrder`: a Loading boundary registers as a slot of the
 * controller in its context, tells it when its readiness changed, and
 * leaves it when it has shown content. */
export interface RevealHooks {
    _register(controller: object, b: Boundary): void;
    _unregister(controller: object, b: Boundary): void;
    _changed(controller: object): void;
}
export declare let revealHooks: RevealHooks | null;
export declare function setRevealHooks(h: RevealHooks): void;
export type { Boundary };
export declare function redraw(b: Boundary): void;
/** Karst: what `node` renders is behind a fallback the screen shows, exactly when `heldRun` holds
 * its runs, so a Portal under it can take its region off its mount (`web.js`) without a run
 * writing to a detached marker. A swap to the fallback still staged in a hold is not shown yet.
 * Portals ask again after each swap (`swapHook`) and at the commit of a swap a hold staged
 * (`heldSwapCommitted`). */
export declare function behindShownFallback(node: Owner): boolean;
export declare function setCaughtErrorHook(h: ((b: Boundary, error: unknown, thrower: Owner, held: boolean, reader: Owner) => void) | null): void;
/** Karst: hydration read `error` from the server's serialized data (a rejected record a node
 * adopts); the caught-error hook is told it is `held`. */
export declare function markServerError(error: unknown): void;
/** Karst: the live roots detached from every owner whose nodes may name a boundary by context
 * (the client runtime's retained children, list rows, library instances and `runOwned` roots). */
export declare function setDetachedRootsHook(h: (() => Iterable<object>) | null): void;
/** Drop the readers that settled or died. Settled: a loading reader no
 * longer pending; an error's source neither errored nor in flight, or no
 * longer read by the reader that caught it (D-41, #4644). A held reader is
 * not settled: the content reveals at the commit. A reader pending again
 * after the source that threw answered has no new answer yet: the error
 * stays the display (D-41), unless a loading boundary under the error one
 * catches it (`caughtBelow`, #4627).
 *
 * `pass` 0: a reader clearing asks whether it was the last (`catchStatus`).
 * The first kept reader ends the walk, so a recovery of N readers walks
 * each once (#4526). */
export declare function prune(b: Boundary, pass?: boolean | 0): number;
/** Reveal order: a slot is ready when its content can show — it has shown
 * content, or nothing under it is unready (the tree neither pending nor
 * born held, no reader waited on). */
export declare function ready(b: Boundary): boolean;
/**
 * Lower-level primitive that backs the `<Loading>` flow control. Catches
 * pending async reads inside `fn` and renders `fallback` until they settle.
 *
 * App code should use `<Loading fallback={...}>` instead — reach for this only
 * when authoring custom boundary components.
 *
 * @param fn the tracked subtree
 * @param fallback the fallback shown while async reads in `fn` are unresolved
 * @param options `on` — a dependency list: a tracked function whose reads
 *   re-arm the boundary. Its return value is irrelevant (never compared);
 *   what matters is what it reads. Without `on`, a boundary that has shown
 *   content keeps it through a refetch (the pending holds with the
 *   transaction). With `on`, a write to anything it reads makes the boundary
 *   fresh again: it stops waiting on its current content, and if something
 *   under it is pending it shows `fallback` until the new content is ready;
 *   if nothing is pending, the notification is a no-op. The fallback lands
 *   with the same frame as the change that caused it — now, when nothing
 *   else holds that frame; together with the rest of the new page during a
 *   held navigation, not before it. If the same data is also read outside
 *   the boundary, the frame waits on it and the fallback can never be seen
 *   (DEV warns `LOADING_ON_OUTSIDE_HOLD`); the fix is structural — move the
 *   outside read under the boundary so one hold owns the data. A frame held
 *   past the content's landing by something else (the write's action, other
 *   pending data) also shows no fallback; that is a race the fallback may
 *   lose, a legitimate outcome, and not reported. A display-ahead read in
 *   `on` (`latest()`) shows the fallback now, beside the held frame; that
 *   is a capability, not the recommended shape. Optimistic writes and a
 *   source going pending notify like any other. The children are not
 *   re-created — they stay alive behind the fallback.
 *
 * @example
 * ```tsx
 * // Custom boundary component built on top of the primitive.
 * function MyLoading(props: { fallback: JSX.Element; children: JSX.Element }) {
 *   return createLoadingBoundary(
 *     () => props.children,
 *     () => props.fallback
 *   ) as unknown as JSX.Element;
 * }
 * ```
 */
export declare function createLoadingBoundary<T, U>(fn: () => T, fallback: () => U, options?: {
    on?: () => any;
}): Accessor<T | U>;
/**
 * Lower-level primitive that backs the `<Errored>` flow control. Catches
 * thrown errors inside `fn` and invokes `fallback(error, reset)` instead.
 * `error` is an accessor for the latest captured error; `reset()` recomputes
 * the failing sources so the boundary can attempt to recover.
 *
 * App code should use `<Errored fallback={...}>` instead — reach for this only
 * when authoring custom boundary components.
 *
 * `transparent` is renderer infrastructure: every internal owner shares the
 * parent's hydration id so a client-only boundary does not shift native SSR
 * claims. It does not change error capture or disposal.
 *
 * `passThrough` (Karst) is asked, with the unwrapped error, before the
 * boundary collects an error: true leaves it to the enclosing boundaries with
 * its original source, so theirs is the fallback that heals and `reset`s.
 * It may run more than once per error, inside a tracked pass: it reads no
 * signal and has no effect beyond idempotent bookkeeping.
 *
 * @example
 * ```tsx
 * // Custom boundary that wraps the primitive and adds telemetry.
 * function TracedErrored(props: { fallback: (e: () => unknown) => JSX.Element; children: JSX.Element }) {
 *   return createErrorBoundary(
 *     () => props.children,
 *     (err, reset) => {
 *       reportError(err());
 *       return props.fallback(err);
 *     }
 *   ) as unknown as JSX.Element;
 * }
 * ```
 */
export declare function createErrorBoundary<T, U>(fn: () => T, fallback: (error: Accessor<unknown>, reset: () => void) => U, options?: {
    readonly transparent?: boolean;
    readonly passThrough?: (error: unknown) => boolean;
}): Accessor<T | U>;
