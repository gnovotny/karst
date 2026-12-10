import { createRenderEffect as coreRenderEffect, createEffect as coreEffect, type Accessor, type ComputeFunction, type MemoOptions, type NoFn, type NoInfer, type Owner, type ProjectionOptions, type Refreshable, type Signal, type SignalOptions, type SourceAccessor, type Store, type StoreOptions, type StoreSetter, type RevealOrder, createRoot as coreRoot, type Context } from "../../../signals/src/index.js";
import type { Element as SolidElement } from "../types.js";
type HydrationSsrFields = {
    /**
     * Defer the SSR stream flush until this primitive's first value is
     * resolved. Lets late-resolving sources hold the document open
     * rather than forcing the surrounding `<Loading>` boundary to render
     * its fallback into the HTML. Server-only; ignored on the client.
     */
    deferStream?: boolean;
    /**
     * Hydration policy. Decides what initial value the client uses and
     * whether the compute re-runs.
     *
     * - `"server"` *(default)*: client uses the serialized server value
     *   as initial state. Compute does **not** re-run for the initial
     *   value — the serialized result is authoritative. Choose this when
     *   the compute is deterministic from server-available inputs.
     * - `"hybrid"`: client uses the serialized server value first; then,
     *   for a compute that returns an **async iterable**, the client
     *   continues the stream from it (the server consumed exactly one
     *   yield; the client's first yield duplicates it and is discarded,
     *   later yields update the node). For a sync or promise-shaped
     *   compute, `"hybrid"` is identical to `"server"`: the serialized
     *   value is adopted and the compute does not re-run until a
     *   dependency changes or `refresh()`. Choose this for streaming
     *   sources the client should keep consuming after hydration.
     * - `"client"`: skip the server value entirely. Compute is deferred
     *   until hydration completes, then runs as if first-mounted.
     *   Choose this for client-only state where serialization is
     *   meaningless. Two forms decide what the pre-compute window
     *   renders: **bare** (structural) — the source suspends on the
     *   server as a final hole and the nearest `<Loading>` boundary
     *   renders its fallback, handing the position to the client; or a
     *   **declared commit #0** (value) — `loadingValue` on signal-family
     *   sources (`loadingValue: undefined` is a valid declaration),
     *   `seedLoadingValue: true` on store-family sources — which renders
     *   provisional data with no boundary involvement.
     */
    ssrSource?: "server" | "hybrid" | "client";
};
declare module "@solidjs/signals" {
    interface MemoOptions<T> extends HydrationSsrFields {
    }
    interface SignalOptions<T> extends HydrationSsrFields {
    }
    interface EffectOptions extends HydrationSsrFields {
    }
    interface ProjectionOptions extends HydrationSsrFields {
    }
}
/**
 * Options for `createProjection`, `createStore(fn, ...)`, and
 * `createOptimisticStore(fn, ...)`.
 *
 * `ssrSource` controls what initial value the client uses and whether
 * the projection's compute re-runs:
 *
 * - `"server"` *(default)*: client uses the serialized server value
 *   as initial state.
 * - `"hybrid"`: serialized value first; for an async-iterable derive
 *   the client then continues the stream from it. For a sync or
 *   promise-shaped derive, identical to `"server"`.
 * - `"client"`: skip serialization; compute runs only after hydration
 *   completes. Bare = suspends on the server (nearest `<Loading>`
 *   renders its fallback and hands the position to the client);
 *   `seedLoadingValue: true` = the seed is the declared commit #0 and
 *   renders instead.
 *
 * See {@link HydrationSsrFields} for the fuller explanation.
 */
type HydrationMemoOptions<T> = MemoOptions<T>;
type HydrationSignalOptions<T> = SignalOptions<T> & MemoOptions<T>;
type HydrationProjectionOptions = ProjectionOptions;
export type HydrationContext = {};
/**
 * Internal context flag set by `<NoHydration>` to disable hydration for its
 * subtree. Cross-package wiring; not part of the user-facing API.
 *
 * @internal
 */
export declare const NoHydrateContext: Context<boolean>;
type SharedConfig = {
    hydrating: boolean;
    resources?: {
        [key: string]: any;
    };
    load?: (id: string) => Promise<any> | any;
    has?: (id: string) => boolean;
    gather?: (key: string) => void;
    /**
     * Per-boundary capture of the root-scoped registry/gather pair, installed
     * by the DOM runtime's hydrate(). Boundary registration stores the current
     * pair keyed by the full boundary id; the resume path swaps it in for its
     * synchronous window so a late resume claims against the root it
     * registered under, not whichever root hydrated last (#2917). Entries are
     * removed when the boundary's pending count releases.
     */
    boundaryScopes?: Map<string, {
        registry?: Map<string, object>;
        gather?: (key: string) => void;
    }>;
    captureBoundaryScope?: (id: string) => void;
    cleanupFragment?: (id: string) => void;
    loadModuleAssets?: (mapping: Record<string, string>) => Promise<void> | undefined;
    /**
     * Karst fork (stable-library SSR): installed by the host's hydration session. A boundary that
     * would claim server DOM but whose module preload failed calls it instead of rendering its
     * content fresh; the server DOM stays and the boundary releases its pending count.
     */
    refuseBoundaryAssets?: (id: string, err: unknown) => void;
    registry?: Map<string, object>;
    completed?: WeakSet<object> | null;
    events?: any[] | null;
    verifyHydration?: () => void;
    done: boolean;
    getNextContextId?: () => string;
    /**
     * Dev builds only (assigned by enableHydration() under the dev gate): the
     * id `getNextContextId()` would hand out next, read without consuming it
     * (`undefined` outside an id-carrying tree). The web runtime brackets an
     * unscoped hole's evaluation with it to detect one that took ids from the
     * enclosing counter (`UNSCOPED_HOLE_ALLOCATED_IDS`). Callers gate on
     * `_SOLID_DEV_`; prod and observe builds never carry it.
     *
     * @internal
     */
    devPeekNextContextId?: () => string | undefined;
    /**
     * Whether a hydration pass is still claiming server-rendered DOM — true
     * from hydrate()'s synchronous walk until every streamed boundary has
     * resumed or been cancelled. Consumed by dev tooling (the refresh runtime
     * defers hot swaps that would race the claim, #2919). Assigned by
     * enableHydration(); absent in CSR bundles and on the server sharedConfig —
     * treat absence as "not hydrating". Cross-package wiring; not part of the
     * user-facing API.
     *
     * @internal
     */
    isHydrationInProgress?: () => boolean;
    /**
     * Registers a callback to run once when all hydration completes (all
     * boundaries hydrated or cancelled). If hydration is already complete (or
     * not hydrating), fires via queueMicrotask. Assigned by enableHydration();
     * absent in CSR bundles and on the server sharedConfig — when absent,
     * hydration is definitionally complete, so fire the callback via
     * queueMicrotask yourself. Cross-package wiring; application code imports
     * `onHydrationEnd` from `solid-js` instead.
     *
     * @internal
     */
    onHydrationEnd?: (callback: () => void) => void;
    /**
     * Whether a render under the current owner is part of the claim in
     * progress. The root pass claims everything; a streamed boundary's resume
     * window claims only the subtree under that boundary. A write landing in
     * the window (the resumed content's `onSettled` reaching a signal above
     * the boundary, #3504) re-renders an already-hydrated region: that render
     * is a client render — fresh nodes, live inserts — not a claim against the
     * registry. Assigned by enableHydration(); absent means "claiming".
     *
     * @internal
     */
    isClaiming?: () => boolean;
    /**
     * Enroll an explicitly detached retained root in the current native claim's
     * snapshot window without changing its lifetime or id ancestry. Register
     * before creating its computations. Returns an idempotent unregister,
     * also attached to root disposal; undefined outside an active claim.
     * Assigned by enableHydration(); private renderer wiring.
     *
     * @internal
     */
    registerSnapshotScope?: (root: Owner) => (() => void) | undefined;
    /**
     * Register a hold on hydration-done under the current owner — a pending
     * boundary in everything but a resume. Hydration-done follows non-SC
     * Solid 2 (frames-rulings 3.1): a client hold on adopted server markup
     * — an occurrence waiting for its args record, a `{$ref}` wait — counts
     * through the same registration a streamed `<Loading>` resume takes, so
     * `onHydrationEnd` and `isHydrationInProgress` mean the same thing with
     * or without server components. Call it under the holding owner (its
     * disposal releases), with an `id` no fragment uses, and only while
     * `isHydrationInProgress()` — a hold taken on a page that never hydrated,
     * or after it settled, is the holder's business, not the page's. Returns
     * the release (idempotent). Assigned by `enableServerComponentHydration()`
     * (the integration's install); absent in CSR bundles and on pages without
     * server components (nothing to hold). Cross-package wiring; not part of
     * the user-facing API.
     *
     * @internal
     */
    holdBoundary?: (id: string) => () => void;
    /**
     * Hold hydration open with no boundary or owner: one pending registration
     * until the returned release runs (call it once). `hydrate()` takes one while
     * a root waits on its module preload. Assigned by `enableHydration()`.
     *
     * @internal
     */
    holdHydration?: () => () => void;
    /**
     * Run `fn` as a CLAIM of server-rendered DOM under `id`'s keys — the
     * re-entry a streamed `<Loading>` resume takes, for an integration that
     * owns server markup wholesale (the frames client's adopted occurrences):
     * the keys under `id` gathered into the registry, hydrating on for the
     * synchronous window, the current owner the claim owner (a render the
     * window forces elsewhere is a client render — `isClaiming`), `scope`
     * the registry/gather pair the claimant adopted under when another
     * `hydrate()` root may have replaced the live one since (#2917). Call it
     * only once a root has gathered (`sharedConfig.registry` is set): there
     * is nothing to claim against before. Assigned by
     * `enableServerComponentHydration()` (the integration's install); absent
     * in CSR bundles and on pages without server components. Cross-package
     * wiring; not part of the user-facing API.
     *
     * @internal
     */
    hydrateWindow?: <T>(id: string, fn: () => T, scope?: {
        registry?: Map<string, object>;
        gather?: (key: string) => void;
    }) => T;
    /**
     * The roots of the claim in progress when its range may be detached (an
     * async slot fill renders before its boundary re-inserts it): the DOM
     * runtime's hydration guard reads connectivity to tell claimed server
     * nodes from fresh clones, and a node under one of these is as claimed as
     * a connected one. Set by the claimant around its `hydrateWindow` (the
     * frames client), read by the DOM runtime.
     *
     * @internal
     */
    claimRoots?: Node[];
};
/**
 * Shared hydration coordination object — populated by `enableHydration()` and
 * consumed by the hydration-aware primitive wrappers and SSR streaming
 * runtime. Cross-package wiring; not part of the user-facing API.
 *
 * @internal
 */
export declare const sharedConfig: SharedConfig;
/** @internal — shared with the store adapter module (store-hydration.ts). */
export declare function markTopLevelSnapshotScope(): void;
/**
 * Whether the code running now is claiming server-rendered DOM: the root
 * pass of `hydrate()`, or code under a streamed `<Loading>` boundary while
 * that boundary resumes. `false` on the server, in client-only renders,
 * after hydration, and in a render a resume window triggers outside the
 * resuming boundary (that render builds fresh DOM).
 *
 * Not reactive: read it where a component or primitive is created. While it
 * is `true`, render what the server rendered, and switch to the client-only
 * value from `onSettled`.
 *
 * @example
 * ```ts
 * const [width, setWidth] = createSignal(isHydrating() ? 0 : el.offsetWidth);
 * onSettled(() => setWidth(el.offsetWidth));
 * ```
 */
export declare function isHydrating(): boolean;
/**
 * Whether the calling owner sits where hydration applies — not under
 * `<NoHydration>`, or back under a nested `<Hydration>` — so a value keyed
 * to this position reaches a hydrating client. On the server it also
 * requires the owner to belong to a render in progress. `false` with no
 * owner (a promise continuation, an IO callback): read it where the owner
 * is known. On the client, `<Hydration>` is a passthrough, so inside a
 * `<NoHydration>` zone (which renders only outside hydration) this stays
 * `false` even under a nested `<Hydration>`.
 *
 * Solid decides this itself for its own values. A library writing keyed
 * values with `getHydrationWriter()` reads it to make the same decision.
 */
export declare function isHydratable(): boolean;
/**
 * Runs `callback` once, when the hydration phase ends: the root pass of
 * `hydrate()` is over and every streamed `<Loading>` boundary (and every
 * hold an integration registers, such as server-component content waiting
 * for its data) has resumed or been cancelled. When no hydration is in
 * progress — before `hydrate()` starts, after the phase has ended, in a
 * client-only render, on the server — it runs in the next microtask.
 *
 * Intended for test tooling and markers, such as an attribute an end-to-end
 * test waits for. Do not branch what the app renders on it: read
 * `isHydrating()` where a value must match the server, and switch to the
 * client-only value from `onSettled`.
 *
 * - **Register it after calling `hydrate()`.** Registered before hydration
 *   starts, the callback runs in the next microtask and does not wait for
 *   hydration work started afterward. The same holds when `hydrate()` parks
 *   because the entry ran while the parser was still inside the server
 *   shell (an `async` entry script): hydration starts at the shell-end
 *   marker, after `hydrate()` has returned.
 * - **It does not say hydration succeeded.** When a document root's module
 *   preload fails, hydration is abandoned with the server markup left in
 *   place and not interactive, and the callback still runs. A non-document
 *   root whose preload fails runs it before falling back to a client render.
 * - **It waits for every hydration root started so far.** A root whose
 *   render waits on its module preload holds the phase open until it has
 *   rendered, or until its preload fails.
 *
 * @example
 * ```ts
 * hydrate(() => <App />, document);
 * onHydrationEnd(() => {
 *   document.documentElement.dataset.hydrated = "";
 * });
 * ```
 * @experimental
 */
export declare function onHydrationEnd(callback: () => void): void;
export declare let _lazyHydrationLookup: (<T>(comp: (() => T | undefined) | undefined, moduleUrl?: string, exportName?: string) => (() => T) | undefined) | undefined;
/**
 * @internal — subFetch's nesting depth. lazy()/lazyModule() read it so a
 * loader promise made during a trace (possibly from the MockPromise stub)
 * never becomes their cached module load (#4013).
 */
export declare let tracing: number;
/** @internal — shared with the store adapter module (store-hydration.ts). */
export declare function subFetch<T>(fn: (prev?: T) => any, prev?: T): any;
/** @internal — shared with the store adapter module (store-hydration.ts). */
export declare function syncThenable(value: any): {
    then(fn: any): void;
};
/**
 * Unwrap a serialized hydration map entry. Only call when the map HAS an
 * entry for this id — presence is the caller's decision (`sharedConfig.has`),
 * because the serialized value itself may be null/undefined (#2914).
 *
 * Settled serialization refs are (promise) objects stamped with a numeric
 * status `s` (1 = fulfilled, 2 = rejected) and payload `v`. The payload is
 * read directly — `v ?? ref` would leak the ref object for nullish payloads.
 *
 * @internal — shared with the store adapter module (store-hydration.ts).
 */
export declare function readHydratedValue(initP: any, refresh: () => void, options?: any): any;
/** Shared “serialized init or run compute” path for memo/signal/optimistic/effect under hydration.
 * `value`: the node's readers read its value (memo/signal/optimistic), so its
 * server answer is its snapshot.
 *
 * @internal — shared with the store adapter module (store-hydration.ts). */
export declare function readSerializedOrCompute(compute: (prev: any) => any, prev: any, options?: any, value?: boolean): any;
/**
 * A thenable that never settles. The pre-hydration gate on an
 * `ssrSource: "client"` source returns this instead of prev: a sync return
 * would count as the node's first real answer — for a loading-window node it
 * would close the window, making the post-hydration compute pending-class
 * (isPending true) even though that compute IS the node's first question;
 * for a bare node it would commit `undefined` as an observed answer. A
 * never-landing flight keeps the node unasked through the gate — commit #0
 * (when declared) serves verdict-quiet, a bare node stays uninitialized —
 * until the real first flight lands, exactly like a fresh CSR mount. The
 * gate flip's recompute supersedes it (`_inFlight` is replaced; the
 * callbacks never fire), so sharing one frozen instance is safe.
 *
 * @internal — shared with the store adapter module (store-hydration.ts).
 */
export declare const UNASKED: PromiseLike<never>;
/** Options carry commit #0 — the loading window must hold through the claim walk.
 *
 * @internal — shared with the store adapter module (store-hydration.ts). */
export declare function hasLoadingWindow(options: any): boolean;
/**
 * Forward an iterator's `return()`: the source's own answer when it is a
 * promise, otherwise a synchronously-settling thenable of the done result
 * (the hydration resume path must not wait a microtask for it).
 *
 * @internal — shared with `solid-js/internal/container-trace`.
 */
export declare function forwardIteratorReturn(it: any, value?: any): any;
/**
 * Apply a projection's recorded patch batch — `[path, value]` writes,
 * `[path]` deletes, `[path, value, 1]` splice-inserts — to a draft. The
 * continuation protocol a server projection serializes as (hydration
 * resume below; a container trace at the slot border, consumed by
 * `solid-js/internal/container-trace`).
 *
 * @internal
 */
export declare function applyPatches(target: any, patches: any[]): void;
/** @internal — shared with the store adapter module (store-hydration.ts). */
export declare function isAsyncIterable(v: any): boolean;
/**
 * Whether the current owner has no hydration id counter to consume — no
 * owner at all (`runWithOwner(null, …)`, a detached creation), or an owner
 * under an id-less tree (a detached `createRoot` without `id`). Positional
 * hydration peeks the next child id off the owner, which throws for both
 * (`childId`: `null._config`, "owner without an id"); and the server
 * serializes nothing for such a node (its `owner.id` guard), so there is
 * nothing to look up. Every facade takes the same non-hydrating path
 * `transparent` takes (#3609) — the predicate lazyHydrationLookup already
 * applied. Owned nodes under an id-carrying owner are unaffected.
 *
 * @internal — shared with the store adapter module (store-hydration.ts).
 */
export declare function noHydrationId(): boolean;
/**
 * The hybrid handoff run's client source, as the engine consumes it (#3498,
 * #3574). The run continues the adopted answer's stream (rule 5), so it must
 * not open a pending window: step 0 is the adopted answer itself,
 * landed synchronously (a sync first yield is a landed first answer to
 * `handleAsync`, and a stream is not pending between yields), and the
 * source's real first yield — the duplicate — is step 1, discarded as
 * before. Without the quiet step the store read pending from the handoff
 * until that yield, and any consumer created in between — a streamed
 * `<Loading>` resuming to claim its fragment — selected its fallback against
 * resolved server content (#3574).
 *
 * `quiet` is what steps 0 and 1 yield — the adopted answer in the node's own
 * terms. A store yields `undefined`: a bare `yield` commits the draft as-is,
 * and the duplicate's writes went to the shadow draft (`activate` switches
 * the proxy to the real draft once they have). A signal-shaped node
 * (hydrateSignalLike) yields the adopted value itself — its `prev` — so the
 * duplicate lands as an equal write, a no-op at the node.
 *
 * @internal — shared with the store adapter module (store-hydration.ts).
 */
export declare function wrapFirstYield(iterable: any, activate?: () => void, quiet?: any): {
    [Symbol.asyncIterator](): {
        next(): any;
        return(value?: any): any;
    };
};
/**
 * A hybrid node's still-pending server answer, adopted as a ONE-yield stream
 * (#3498; store and signal-shaped alike). The hybrid contract is that the
 * server consumes exactly one yield and the client continues the iteration —
 * this is that first yield, and the engine's pull for the next one is the
 * handoff.
 *
 * Why a stream and not the thenable itself: the handoff must run only once
 * the answer has actually LANDED in the node. This relies on the engine's
 * flight contract — latest-run-wins supersession (PJ-R26 in the signals
 * RULES-INDEX; flight-identity cancellation, #3122): `handleAsync` pulls a
 * stream's next step only from the previous step's commit (`asyncWrite`'s
 * continuation, `iterateOrRelease`), and it drops a landing whose flight is
 * no longer the node's `_inFlight` or whose node a newer write dirtied
 * (`asyncWrite`'s guards; a recompute nulls `_inFlight` and fires the flight
 * teardown first). So the second `next()` pull is the landed-and-committed
 * signal: `onLanded` fires exactly when the landing applied, and never for a
 * superseded flight — a dependency change that re-ran the store before the
 * landing (rule 4) leaves this stream orphaned and silent. A rejection is
 * the adopted answer (rule 3): the engine settles the error and pulls
 * nothing more, and `onRejected` only marks authority transferred so the
 * next non-handoff run (refresh(), a dependency change) runs the client
 * source. An orphaned stream's rejection reaches `onRejected` too, but the
 * engine drops the error (same guard) and the store is already live.
 *
 * @internal — shared with the store adapter module (store-hydration.ts).
 */
export declare function adoptedAnswerStream(thenable: any, onLanded: () => void, onRejected: () => void): {
    [Symbol.asyncIterator](): {
        next(): Promise<{
            done: boolean;
            value: undefined;
        }> | {
            then(res: any, rej: any): void;
        };
    };
};
/** @internal — shared with the store adapter module (store-hydration.ts). */
export declare function withHydrationGate(create: (hydrated: () => boolean) => any): any;
/**
 * Karst: a boundary whose content ran clean here keeps the server's fallback behind a held error,
 * and no node a landed patch re-runs reaches that hold. This releases each such hold once. From then
 * on it is ordinary client content: if it throws, the fallback stays and a later landing heals it.
 */
export declare function retryHydratedErrors(): void;
export declare function enableHydration(): void;
/**
 * Installs what an integration that owns server-rendered markup wholesale —
 * the frames client's document adoption (`@solidjs/web/frames`'
 * `installServerComponents`) — needs of this module, and nothing else
 * reaches: `sharedConfig.holdBoundary`, `sharedConfig.hydrateWindow`,
 * fragment ownership by rendering (the `_$HY.fa` term of the reveal
 * policy), and the ledger's published answer `_$HY.fr`. Installed from the
 * integration, not from `enableHydration()`, so a hydrating page without
 * server components carries none of it (hydration-split-measured.md,
 * candidate (g-sc)). Idempotent, and independent of `enableHydration()`'s
 * order: call it before or after `hydrate()` — the frames client calls it
 * where it installs its reveal hook, once at `installServerComponents()`
 * and again at the first document boundary, where hydration is necessarily
 * live. Cross-package wiring; not part of the user-facing API.
 *
 * @internal
 */
export declare function enableServerComponentHydration(): void;
/**
 * Creates a readonly derived reactive memoized signal.
 *
 * `compute(prev)` runs reactively — every reactive read inside it is
 * tracked, and the returned value becomes the memo's current value.
 * The memo is cached: it only recomputes when one of its tracked
 * sources changes.
 *
 * ```ts
 * const value = createMemo<T>(compute, options?: MemoOptions<T>);
 * ```
 *
 * @example
 * ```ts
 * const [first, setFirst] = createSignal("Ada");
 * const [last, setLast] = createSignal("Lovelace");
 *
 * const fullName = createMemo(() => `${first()} ${last()}`);
 *
 * fullName(); // "Ada Lovelace"
 * ```
 *
 * @example
 * ```ts
 * // Async memo — reads suspend inside <Loading>
 * const user = createMemo(async () => {
 *   const res = await fetch(`/users/${id()}`);
 *   return res.json();
 * });
 * ```
 *
 * **Hydration:** `MemoOptions` accepts an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`) that controls what initial
 * value the client uses and whether `compute` re-runs. See
 * {@link HydrationSsrFields}. `transparent: true` opts a memo out of
 * hydration (it consumes no id slot and computes live); a memo created
 * with no owner, or under a root without an `id`, has no id to consume
 * and takes that path on its own.
 *
 * @param compute receives the previous value, returns the new value
 * @param options `MemoOptions` — `id`, `name`, `equals`, `unobserved`,
 *   `lazy`, `transparent`, `ssrSource`
 *
 * @description https://docs.solidjs.com/reference/solid-js/reactivity/create-memo
 */
export declare const createMemo: {
    <T>(compute: ComputeFunction<NoInfer<T>, T>, options: HydrationMemoOptions<T> & {
        loadingValue: T;
    }): SourceAccessor<T>;
    <T>(compute: ComputeFunction<undefined | NoInfer<T>, T>, options?: HydrationMemoOptions<T>): SourceAccessor<T>;
};
/**
 * Creates a simple reactive state with a getter and setter.
 *
 * - **Plain form** — `createSignal(value, options?: SignalOptions<T>)`:
 *   stores a value; the setter writes a new value or applies an
 *   updater `(prev) => next`.
 * - **Function form (writable memo)** —
 *   `createSignal(fn, options?: SignalOptions<T> & MemoOptions<T>)`:
 *   the value is computed by `fn` like a memo, but the setter can
 *   locally override it (useful for optimistic edits over a derived
 *   default).
 *
 * ```ts
 * // Plain
 * const [count, setCount] = createSignal(0);
 *
 * count();              // 0
 * setCount(1);          // explicit value
 * setCount(c => c + 1); // updater
 *
 * // Writable memo: derives from `fn()` and can be written like a signal.
 * // A write lands at once and never re-runs `fn` on its own; when `userId`
 * // changes, in the same update or later, `fn` re-runs and receives the
 * // written value as `prev`. While a transaction holds a re-derived value, a
 * // write from outside it does not replace that derivation — it becomes its
 * // `prev`.
 * const [user, setUser] = createSignal(() => fetchUser(userId()));
 * setUser({ ...user(), name: "Alice" });
 * ```
 *
 * **Hydration:** in the function form, `SignalOptions & MemoOptions`
 * accepts an `ssrSource` field (`"server"` | `"hybrid"` | `"client"`)
 * that controls what initial value the client uses and whether `fn`
 * re-runs. See {@link HydrationSsrFields}. `transparent: true` and the
 * ownerless / id-less cases behave as for `createMemo`.
 *
 * @returns `[state: Accessor<T>, setState: Setter<T>]`
 *
 * @description https://docs.solidjs.com/reference/solid-js/reactivity/create-signal
 */
export declare let createSignal: {
    <T>(): Signal<T | undefined>;
    <T>(value: Exclude<T, Function>, options?: SignalOptions<T>): Signal<T>;
    <T>(fn: ComputeFunction<NoInfer<T>, T>, options: HydrationSignalOptions<T> & {
        loadingValue: T;
    }): Signal<T>;
    <T>(fn: ComputeFunction<undefined | NoInfer<T>, T>, options?: HydrationSignalOptions<T>): Signal<T>;
};
/**
 * Internal primitive that backs the `<Errored>` flow control.
 * Catches errors thrown inside `fn` and renders `fallback(error,
 * reset)` instead. `error` is an accessor for the latest captured error;
 * `reset()` recomputes the failing sources so the boundary can attempt to recover.
 *
 * App code should use `<Errored fallback={...}>` directly. This primitive is
 * kept exported for renderer, test, and compatibility use, but it is not part
 * of the recommended application authoring surface.
 *
 * **Hydration:** if the server serialized an error for this boundary,
 * the client re-throws it on the first hydration pass so `fallback`
 * renders the same content the server emitted.
 *
 * @internal
 */
export declare const createErrorBoundary: <T, U>(fn: () => T, fallback: (error: Accessor<unknown>, reset: () => void) => U, options?: {
    readonly transparent?: boolean;
    readonly passThrough?: (error: unknown) => boolean;
}) => Accessor<T | U>;
/**
 * Internal primitive that backs `<Reveal>` coordination of sibling loading
 * boundaries. App code should use `<Reveal>` directly.
 *
 * @internal
 */
export declare function createRevealOrder<T>(fn: () => T, options?: {
    order?: () => RevealOrder;
    collapsed?: () => boolean;
}): T;
/**
 * Creates an optimistic signal — a `Signal<T>` whose writes inside an
 * `action` transition are guesses: they show up immediately and always
 * revert when the transition settles, whether the action succeeded or
 * failed. A guess never becomes the value. What stays is the source of
 * truth: write or refresh it in the action, and the guess reverts onto it
 * in the same frame. With nothing held to guess over (outside an
 * action), a write does nothing.
 *
 * Use this for single-value optimistic state. For collection-shaped
 * state, prefer `createOptimisticStore`.
 *
 * - **Function form** — `createOptimistic(fn, options?: SignalOptions<T> & MemoOptions<T>)`:
 *   `fn` reads the source of truth. The usual form for data.
 * - **Plain form** — `createOptimistic(value, options?: SignalOptions<T>)`:
 *   over a fixed value, so every guess reverts to it. Suits transient
 *   state such as a "saving" flag set inside the action.
 *
 * @example
 * ```ts
 * const [name, setName] = createSignal("Ada"); // the source of truth
 * const [shownName, guessName] = createOptimistic(() => name());
 *
 * const rename = action(function* (next: string) {
 *   guessName(next);        // shows now
 *   yield api.rename(next);
 *   setName(next);          // the truth; the guess reverts onto it
 * });
 * ```
 *
 * **Hydration:** in the function form, accepts an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`). See {@link HydrationSsrFields}.
 *
 * @returns `[state: Accessor<T>, setState: Setter<T>]`
 *
 * @description https://docs.solidjs.com/reference/solid-js/reactivity/create-optimistic
 */
export declare const createOptimistic: {
    <T>(): Signal<T | undefined>;
    <T>(value: Exclude<T, Function>, options?: SignalOptions<T>): Signal<T>;
    <T>(fn: ComputeFunction<NoInfer<T>, T>, options: HydrationSignalOptions<T> & {
        loadingValue: T;
    }): Signal<T>;
    <T>(fn: ComputeFunction<undefined | NoInfer<T>, T>, options?: HydrationSignalOptions<T>): Signal<T>;
};
/**
 * Creates an async memo that may lag, but never leads: after its first
 * answer, a refetch holds nothing — readers keep the previous answer until
 * the new one lands, and `isPending` reports the refetch. See
 * `createDeferred` in `@solidjs/signals`. Hydrates like `createMemo`: the
 * server's answer is its first.
 */
export declare const createDeferred: {
    <T>(compute: ComputeFunction<NoInfer<T>, T>, options: HydrationMemoOptions<T> & {
        loadingValue: T;
    }): SourceAccessor<T>;
    <T>(compute: ComputeFunction<undefined | NoInfer<T>, T>, options?: HydrationMemoOptions<T>): SourceAccessor<T>;
};
/**
 * Creates a derived (projected) store — `createMemo` for stores. The
 * derive function receives a mutable draft and either mutates it in
 * place (canonical) or returns a new value. Either way the result is
 * reconciled against the previous draft by `options.key` (default
 * `"id"`), so surviving items keep their proxy identity — only
 * added/removed items are created/disposed.
 *
 * Returns the projected store directly (no setter — reads only).
 *
 * Reach for this when you want the structural-sharing / per-property
 * tracking of a store on top of a derived computation. For simple
 * read-only derivations, `createMemo` is lighter.
 *
 * @example
 * ```ts
 * // Mutation form — update individual fields on the draft.
 * const summary = createProjection<{ total: number; active: number }>(
 *   draft => {
 *     draft.total = users().length;
 *     draft.active = users().filter(u => u.active).length;
 *   },
 *   { total: 0, active: 0 }
 * );
 *
 * // Return form — produce a derived collection. Reconciled by `id`
 * // so each surviving user keeps the same store identity.
 * const activeUsers = createProjection<User[]>(
 *   () => allUsers().filter(u => u.active),
 *   []
 * );
 * ```
 *
 * **Hydration:** `ProjectionOptions` accepts an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`) for the same client-vs-server
 * tradeoffs as the other primitives. See {@link HydrationSsrFields}.
 */
export declare const createProjection: {
    <T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & NoArray<T>, seed?: null, options?: Omit<HydrationProjectionOptions, "seedLoadingValue">): Refreshable<Store<T>>;
    <T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: NoFn<T> | Store<NoFn<T>>, options?: HydrationProjectionOptions): Refreshable<Store<T>>;
};
type NoArray<T> = Extract<T, readonly unknown[]> extends never ? unknown : never;
/**
 * Creates a deeply-reactive store backed by a Proxy. Reads track each
 * property accessed; only the parts that change trigger updates.
 *
 * Store properties hold **plain values**, not accessors. The proxy
 * already tracks reads per-property — wrapping a value in
 * `() => state.foo` produces a getter that *won't* track when called,
 * which looks like a reactivity bug but is just a category error. If
 * you have a signal-shaped piece of state, make it a property of the
 * store (`{ foo: 1 }`) rather than nesting an accessor inside
 * (`{ foo: () => signal() }`).
 *
 * The setter takes a **draft-mutating** function — mutate the draft
 * in place (canonical). The callback may also return a new value:
 * arrays are replaced by index (length adjusted), objects are
 * shallow-diffed at the top level (keys present in the returned value
 * are written, missing keys deleted). Use the return form for shapes
 * where mutation is awkward — most commonly removing items via
 * `filter`. The setter does **not** do keyed reconciliation; for
 * that, use the derived/projection form (or `createProjection`).
 *
 * - **Plain form** — `createStore(initialValue, options?)`: wraps a value in a
 *   reactive proxy.
 * - **Derived form** — `createStore(fn, seed, options?)`: a
 *   *projection store* whose contents are computed by `fn(draft)`.
 *   `fn` may be sync, async, or an `AsyncIterable`; the projection's
 *   result reconciles against the existing store by `options.key`
 *   (default `"id"`) for stable identity.
 *
 * @example
 * ```ts
 * const [state, setState] = createStore({
 *   user: { name: "Ada", age: 36 },
 *   todos: [] as { id: string; text: string; done: boolean }[]
 * });
 *
 * // Canonical: mutate the draft in place.
 * setState(s => { s.user.age = 37; });
 * setState(s => { s.todos.push({ id: "1", text: "x", done: false }); });
 *
 * // Return form: reach for it when mutation is awkward.
 * setState(s => s.todos.filter(t => !t.done));               // remove items
 * setState(s => ({ ...s, user: { name: "Grace", age: 85 } })); // shallow replace
 * ```
 *
 * @example
 * ```ts
 * // Derived store — auto-fetches & reconciles by `id`.
 * const [users] = createStore(
 *   async () => fetch("/users").then(r => r.json()),
 *   [] as User[]
 * );
 * ```
 *
 * **Hydration:** the derived form accepts `ProjectionOptions`, including
 * an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`). See {@link HydrationSsrFields}.
 *
 * @returns `[store: Store<T>, setStore: StoreSetter<T>]`
 */
export declare const createStore: {
    <T extends object = {}>(initialValue: NoFn<T> | Store<NoFn<T>>, options?: StoreOptions): [get: Store<T>, set: StoreSetter<T>];
    <T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & NoArray<T>, seed?: null, options?: Omit<HydrationProjectionOptions, "seedLoadingValue">): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
    <T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: NoFn<T> | Store<NoFn<T>>, options?: HydrationProjectionOptions): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
};
/**
 * The store equivalent of `createOptimistic`. Writes inside an
 * `action` transition are guesses: they show up immediately and always
 * revert when the transition settles, whether the action succeeded or
 * failed — including writes made after a `yield`. A guess never becomes
 * the value. What stays is the source of truth: refresh or write it in
 * the action, and the guesses revert onto it in the same frame.
 *
 * Use this for optimistic UI on collection-shaped data. For
 * single-value optimistic state, prefer `createOptimistic`.
 *
 * - **Derived form** — `createOptimisticStore(fn, seed, options?)`:
 *   a projection store whose value is recomputed by `fn` from the
 *   source of truth (a fetch, a store), with guesses laid over it. The
 *   usual form for data.
 * - **Plain form** — `createOptimisticStore(initialValue, options?)`:
 *   over a fixed value, so every guess reverts to it.
 *
 * In the derived form, `options.key` defaults to `"id"`; specify it only when your data
 * uses a different identity field (e.g. `{ key: "uuid" }` or
 * `{ key: t => t.slug }`). Restating the default just adds noise.
 *
 * @example
 * ```ts
 * const [todos, setTodos] = createOptimisticStore(() => api.listTodos(), []);
 *
 * // Mutation: guess the new row, save it, then re-fetch the truth.
 * const addTodo = action(function* (text: string) {
 *   setTodos(t => { t.push({ id: crypto.randomUUID(), text, pending: true }); });
 *   yield api.createTodo(text);
 *   refresh(todos); // the guess reverts onto the re-fetched list
 * });
 *
 * // Return form: filter is the natural shape for removal.
 * const removeTodo = action(function* (id: string) {
 *   setTodos(t => t.filter(x => x.id !== id));
 *   yield api.removeTodo(id);
 *   refresh(todos);
 * });
 * ```
 *
 * **Hydration:** the derived form accepts `ProjectionOptions`, including
 * an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`). See {@link HydrationSsrFields}.
 *
 * @returns `[store: Store<T>, setStore: StoreSetter<T>]`
 */
export declare const createOptimisticStore: {
    <T extends object = {}>(initialValue: NoFn<T> | Store<NoFn<T>>, options?: StoreOptions): [get: Store<T>, set: StoreSetter<T>];
    <T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & NoArray<T>, seed?: null, options?: Omit<HydrationProjectionOptions, "seedLoadingValue">): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
    <T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: NoFn<T> | Store<NoFn<T>>, options?: HydrationProjectionOptions): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
};
/**
 * Creates a reactive root — an owner scope with its own `dispose()`. A root
 * created inside an existing owner is owned by it and is disposed when the
 * parent is disposed; call `dispose()` to tear it down earlier. To create a
 * root that outlives its creator, detach explicitly:
 * `runWithOwner(null, () => createRoot(...))`. Pass `id` to seed hydration
 * ids for the tree it owns.
 *
 * ```ts
 * const dispose = createRoot(dispose => {
 *   // ...
 *   return dispose;
 * });
 *
 * // Detached from the current owner (lives until `detached()` is called):
 * const detached = runWithOwner(null, () => createRoot(d => d));
 * ```
 *
 * **Hydration:** a root created during hydration marks itself as the
 * snapshot scope, so writes landing during the hydration pass are held
 * until the pass completes (the mark used to depend on which primitive
 * ran first under it).
 *
 * @description https://docs.solidjs.com/reference/solid-js/advanced/owner-introspection/create-root
 */
export declare let createRoot: typeof coreRoot;
/**
 * Creates a reactive computation that runs during the render phase as
 * DOM elements are created and updated but not necessarily connected.
 *
 * Same compute/effect split as `createEffect` (`compute(prev)` tracks,
 * `effect(next, prev?)` runs imperatively), but scheduled inside the
 * render queue rather than after it. Reach for this only when
 * authoring renderer plumbing — app code should use `createEffect`.
 *
 * ```ts
 * createRenderEffect<T>(compute, effectFn, options?: EffectOptions);
 * ```
 *
 * **Hydration:** `EffectOptions` accepts an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`). See {@link HydrationSsrFields}.
 * `transparent: true` makes the effect invisible to hydration entirely —
 * it consumes no hydration id slot and its compute runs live rather than
 * adopting the serialized server value — for client-only effects the
 * server never created. An effect created with no owner, or under a
 * root without an `id`, has no id slot to consume and takes that path on
 * its own.
 *
 * @example
 * ```ts
 * // Custom directive: bind an element's textContent to a reactive source
 * // synchronously during render. App code should use `createEffect` for
 * // post-render side effects.
 * function bindText(el: HTMLElement, source: () => string) {
 *   createRenderEffect(
 *     () => source(),
 *     value => { el.textContent = value; }
 *   );
 * }
 * ```
 *
 * @description https://docs.solidjs.com/reference/solid-js/advanced/specialized-reactivity/create-render-effect
 */
export declare let createRenderEffect: typeof coreRenderEffect;
/**
 * Creates a reactive effect with **separate compute and effect phases**.
 *
 * - `compute(prev)` runs reactively — *put all reactive reads here*.
 *   The returned value is passed to `effect` and is also the new
 *   "previous" value for the next run.
 * - `effect(next, prev?)` runs imperatively (untracked) after the
 *   queue flushes. *Put DOM writes / fetch / logging / subscriptions
 *   here.* It may return a cleanup function which runs before the
 *   next effect or on disposal.
 *
 * Reactive reads inside `effect` will *not* re-trigger this effect —
 * that's intentional. If you need a single-phase tracked effect, use
 * `createTrackedEffect` (with the tradeoffs noted there).
 *
 * Pass an `EffectBundle` (`{ effect, error }`) instead of a plain
 * function to intercept errors thrown from the compute or effect
 * phases.
 *
 * ```ts
 * createEffect<T>(compute, effectFn | { effect, error }, options?: EffectOptions);
 * ```
 *
 * @example
 * ```ts
 * const [count, setCount] = createSignal(0);
 *
 * createEffect(
 *   () => count(),                  // compute: tracks `count`
 *   value => console.log(value)     // effect: side effect
 * );
 *
 * setCount(1); // logs 1 after the next flush
 * ```
 *
 * @example
 * ```ts
 * createEffect(
 *   () => userId(),
 *   id => {
 *     const ctrl = new AbortController();
 *     fetch(`/users/${id}`, { signal: ctrl.signal });
 *     return () => ctrl.abort(); // cleanup before next run / disposal
 *   }
 * );
 * ```
 *
 * **Hydration:** `EffectOptions` accepts an `ssrSource` field
 * (`"server"` | `"hybrid"` | `"client"`). See {@link HydrationSsrFields}.
 * `transparent: true` makes the effect invisible to hydration entirely —
 * it consumes no hydration id slot and its compute runs live rather than
 * adopting the serialized server value — for client-only effects the
 * server never created. An effect created with no owner, or under a
 * root without an `id`, has no id slot to consume and takes that path on
 * its own.
 *
 * @description https://docs.solidjs.com/reference/solid-js/reactivity/create-effect
 */
export declare const createEffect: typeof coreEffect;
/**
 * Internal primitive that backs the `<Loading>` component. Returns a
 * computation that yields `fallback()` while async reads inside `fn` are
 * pending, and `fn()` once they have settled. App code should use `<Loading>`
 * directly. This primitive is kept exported for renderer, test, and
 * compatibility use, but it is not part of the recommended application
 * authoring surface.
 *
 * @internal
 */
export declare const createLoadingBoundary: <T, U>(fn: () => T, fallback: () => U, options?: {
    on?: () => any;
}) => Accessor<T | U>;
/**
 * Disables hydration for its children on the client.
 * During hydration, skips the subtree entirely (returns undefined so DOM is left untouched).
 * After hydration, renders children fresh.
 *
 * @example
 * ```tsx
 * // Mount a client-only widget that the server didn't render. The subtree
 * // is left empty during hydration, then renders fresh once hydration ends.
 * <NoHydration>
 *   <ClientOnlyMap />
 * </NoHydration>
 * ```
 */
export declare function NoHydration(props: {
    children: SolidElement;
}): SolidElement;
/**
 * Re-enables hydration within a `<NoHydration>` zone (passthrough on the
 * client). Use it to opt a subtree back into hydration when the surrounding
 * region was opted out.
 *
 * @example
 * ```tsx
 * // Inside a `<NoHydration>` region, re-enable hydration for one inner
 * // subtree that does need to match a server-rendered fragment.
 * <NoHydration>
 *   <ClientOnlyShell>
 *     <Hydration>
 *       <ServerHydratedWidget />
 *     </Hydration>
 *   </ClientOnlyShell>
 * </NoHydration>
 * ```
 */
export declare function Hydration(props: {
    id?: string;
    children: SolidElement;
}): SolidElement;
export {};
