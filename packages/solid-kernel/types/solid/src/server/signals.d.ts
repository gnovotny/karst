import { $REFRESH, type FromSource } from "../../../signals/src/index.js";
export { $REFRESH };
export type { FromSource } from "../../../signals/src/index.js";
export { NotReadyError, NoOwnerError, ContextNotFoundError, TimeoutError, isEqual, isWrappable, SUPPORTS_PROXY, enableExternalSource, enforceLoadingBoundary } from "../../../signals/src/index.js";
export { flatten } from "../../../signals/src/index.js";
/**
 * Server `from`: the same stream as the client's, so the per-`ssrSource`
 * machinery decides how much of it the server consumes (`processResult`). A
 * subscription or Observable is branded live (`brandFrom`): the server takes
 * its first value and closes it, and the hydrated client reconnects, so a
 * never-ending source can't hold the response open. An AsyncIterable stays a
 * plain stream. The source is released when the server stops consuming
 * (return()) or when the owner that created it is disposed (a retried pass,
 * the render's final dispose, an abandoned render), whichever comes first.
 */
export declare function from<T>(source: FromSource<T>): AsyncIterable<T>;
export { snapshot, omit, storePath, isStatic, markRaw, $PROXY, $TRACK } from "../../../signals/src/index.js";
import type { Accessor as SignalAccessor, ProjectionOptions, Refreshable, StoreOptions } from "../../../signals/src/index.js";
export type SourceAccessor<T> = Refreshable<SignalAccessor<T>>;
export type { Accessor, ComputeFunction, EffectFunction, EffectBundle, EffectOptions, ExternalSource, ExternalSourceConfig, ExternalSourceFactory, MemoOptions, NoFn, NoInfer, SignalOptions, Setter, Signal, Owner, Refreshable, Maybe, Store, StoreSetter, StoreNode, NotWrappable, SolidStore, Merge, Omit, Context, ContextRecord, IQueue, StorePathRange, ArrayFilterFn, CustomPartial, Part, PathSetter } from "../../../signals/src/index.js";
import type { Accessor, ComputeFunction, EffectFunction, EffectBundle, EffectOptions, MemoOptions, NoFn, SignalOptions, Signal, Merge, Owner, Store, StoreSetter, Context, UntilOptions } from "../../../signals/src/index.js";
import { sharedConfig, NoHydrateContext } from "./shared.js";
import type { DiagnosticSubject } from "../../../signals/src/index.js";
type Disposable = () => void;
interface SSROwner {
    /**
     * The hydration id, or — while `_scopeSlot >= 0` — the PREFIX of a
     * pending one (see `ssrScope`). Read it for id derivation only through
     * `materializeId` / `ownerId`, never directly.
     */
    id?: string;
    _transparent: boolean;
    _disposal: Disposable | Disposable[] | null;
    _parent: SSROwner | null;
    _context: Record<symbol | string, unknown>;
    _childCount: number;
    _firstChild: SSROwner | null;
    _nextSibling: SSROwner | null;
    _disposed: boolean;
    /**
     * A reserved-but-unformatted hole slot (`ssrScope`), or -1. While a hole
     * scope is swapped onto this owner, its id is the pair (`id` = the
     * enclosing owner's id, `_scopeSlot` = the slot the hole reserved) and
     * the string `formatChildId(id, _scopeSlot)` is only built on demand —
     * a text hole never asks for one. Owned by the swap: set and restored
     * around every evaluation; -1 in every literal and on pool reuse.
     */
    _scopeSlot: number;
    /**
     * Observe/dev tiers only: the label the core's `ownerPath` walk reads
     * (`<Name>` on a component's owner — see `createComponentOwner`), the
     * same field and the same walk as client owners, so a server finding
     * locates itself as `<App> › <Page>` without the core learning this
     * shape. Prod owners never carry the slot (a second literal, like the
     * signals node shapes), so the 10-field layout above is untouched there.
     */
    _name?: string;
    /**
     * Observe/dev tiers only: the component's JSX site (`file:line:col`) the
     * compiler emitted beside its name — the core's `emitDiagnostic` walks
     * `_parent` for the first one, so a server finding carries `loc` the way
     * a client one does. A slot beside `_name`, for the same hidden-class
     * reason.
     */
    _loc?: string;
}
/** @internal */
export declare function formatChildId(prefix: string, id: number): string;
/**
 * The owner's id, folding a pending hole slot (`ssrScope`) into it on first
 * demand: `id` becomes `formatChildId(prefix, slot)` — the exact string the
 * eager reservation used to build up front — and the slot clears. Every read
 * that DERIVES from an owner's id (a child id, a transparent child's copy)
 * goes through here, so a scoped text hole that never derives anything
 * never pays for the string. Idempotent; the string is byte-identical
 * whenever it is built.
 */
/** @internal */
export declare function materializeId(owner: SSROwner): string | undefined;
/**
 * The owner's id for a reader that is NEVER a pending hole scope — its own
 * freshly created owner (boundaries, rows, Reveal, an async node's
 * serialization key). The direct field read is the prod build; the dev
 * build asserts the premise, so a future reader that lands on a swapped
 * owner fails loudly instead of deriving from the bare prefix. Readers that
 * CAN see a pending owner use `materializeId`.
 */
export declare function ownerId(owner: Owner | SSROwner): string | undefined;
export declare function getNextChildId(owner: Owner): string;
export declare function peekNextChildId(owner: Owner): string;
/**
 * Dev only — installed as `sharedConfig.devPeekNextContextId`, never
 * exported from the entry (the prod and observe artifacts carry none of it).
 * The id the NEXT child of the current owner would take, read with no side
 * effect: a pending hole slot (`ssrScope`) is folded into the prefix
 * arithmetically — the same string `materializeId` would build — without
 * materializing it onto the owner. `undefined` outside an id-carrying tree.
 * `@solidjs/web` snapshots it around an unscoped hole's evaluation: a hole
 * that moved it took ids from the enclosing counter, which the client
 * allocates at a different time (`UNSCOPED_HOLE_ALLOCATED_IDS`).
 */
export declare function devPeekNextChildId(): string | undefined;
/** The reactive-scope creation stamp (see `ownerCreations`). */
export declare function creationStamp(): number;
export declare function createOwner(options?: {
    id?: string;
    transparent?: boolean;
}): Owner;
/**
 * Observe/dev tiers: the transparent, labelled owner a component body runs
 * under, so the owner tree reads as the component tree — the server twin of
 * the client's `observedComponent` root. Transparent, so it consumes no
 * hydration id (ids keep walking up to the enclosing id-bearing owner).
 * NOT counted in `creationStamp()`: the live-hole engine reads that stamp
 * to tell render-once work from re-runnable holes, and a label must not
 * change that verdict between tiers — a component that latches in the
 * observe tier and binds live in prod would be a tier-dependent render.
 * Never called from the prod build.
 */
export declare function createComponentOwner(name: string, loc?: string): Owner;
export declare function runWithOwner<T>(owner: Owner | null, fn: () => T): T;
/**
 * @internal The owner `error` was stamped as thrown under in `scope` (a
 * render's `_errorScope`; the request in scope without one), if it crossed one.
 */
export declare function throwerOf(error: unknown, scope?: object): Owner | undefined;
export declare function getOwner(): Owner | null;
export declare function isDisposed(owner: Owner): boolean;
/**
 * Server mirror of `onCleanup`. Cleanups run in unwind order: an owner's
 * children are disposed before its own cleanups, and within one owner later
 * registrations run before earlier ones (see `disposeOwner`).
 */
export declare function onCleanup(fn: Disposable): Disposable;
export declare function createContext<T>(defaultValue?: T, description?: string): Context<T>;
export declare function getContext<T>(context: Context<T>, owner?: Owner | null): T;
export declare function setContext<T>(context: Context<T>, value?: T, owner?: Owner | null): void;
/**
 * Tears down `owner` (optionally) and all of its descendants. Walks the
 * forward-only `_firstChild` -> `_nextSibling` chain, recursively disposing
 * each child with `self=true`, then runs the owner's own `_disposal` queue
 * in unwind order (later registrations first) and resets `_firstChild` /
 * `_childCount`. A cleanup that throws does not stop the walk: every cleanup
 * runs, and the first error is rethrown once the walk is done (#4193).
 *
 * `self=false` keeps `owner` itself alive (its `_disposed` flag stays clear,
 * future `runWithOwner(owner, ...)` keeps working) but tears down its
 * subtree. This is what `createErrorBoundary` and `createLoadingBoundary`
 * use on retry — wipe the children, keep the boundary owner around for the
 * re-run.
 *
 * @internal
 */
export declare function disposeOwner(owner: Owner, self?: boolean): void;
/**
 * Client parity for async retries (#2900): on the client every recompute
 * disposes the owner's children and resets `_childCount`, so child hydration
 * ids are stable across reruns. Call before re-running a compute under the
 * same owner. Runs the owner's own `_disposal` too — the failed run's
 * onCleanups must fire like any recompute's — which is why the retrying
 * primitives register their lifecycle cleanup (`comp.disposed`) on the
 * creation context rather than on `owner`: a retry must not cancel itself.
 *
 * @internal
 */
export declare function resetOwnerForRerun(owner: Owner): void;
export declare function createRoot<T>(init: ((dispose: () => void) => T) | (() => T), options?: {
    id?: string;
    transparent?: boolean;
}): T;
/**
 * Id scope for a dynamic child hole ("hole owner"). One id slot is reserved
 * from the enclosing owner at registration time — in source order — so
 * sibling ids can't shift when the hole's evaluation is deferred by async
 * and retried later. Every evaluation attempt runs with the reserved id and
 * a zeroed child counter, making retries deterministic. Mirrors the client,
 * where the outer insert effect for the same hole is non-transparent (its
 * own id scope).
 *
 * Emitted by the ssr generate as `_$scope(...)` around deferred child holes
 * that can allocate hydration ids. Hot per-row path (one per qualifying
 * hole), so no owner object is allocated — like mapArray's row-owner
 * elision, the scope is virtual: the parent owner's `id`/`_childCount` are
 * swapped around the evaluation. Content created during the evaluation
 * attaches to the parent owner, which matches the pre-scope disposal
 * semantics (boundary retries dispose it via the boundary owner).
 *
 * The swapped owner is the nearest ID-BEARING one, not necessarily the
 * current one: content created inside the hole reads its ids through
 * `nextChildIdFor`, which walks up past transparent owners, so a swap on a
 * transparent owner (the server-component scope owner; in observe/dev, the
 * labelled `<Name>` owner every component body runs under) would be
 * invisible to it and the hole's content would take fresh ids from the
 * enclosing counter — a different id than the client, which scopes the
 * hole by its own insert effect regardless of what sits between.
 *
 * The reservation is a counter increment; the scope's id STRING is not
 * built here. Most scoped holes are text (`{row.label}` — since #3599 every
 * hole that is not provably primitive is scoped) and nothing inside them
 * ever asks for a child id, so formatting `prefix + slot` up front was the
 * dominant per-hole cost. Instead the swap installs the pair
 * (`id = prefix`, `_scopeSlot = slot`) and `materializeId` folds it into the
 * string on the first derivation — the same string the eager form built.
 * `prefix` is the enclosing owner's id at reservation time, materialized
 * once if that owner is itself a pending scope (a hole inside a hole).
 */
export declare function ssrScope<T>(fn: () => T): () => unknown;
interface ServerComputation<T = any> {
    owner: Owner;
    value: T;
    compute: ComputeFunction<any, T>;
    error: unknown;
    errored: boolean;
    computed: boolean;
    disposed: boolean;
    sync?: boolean;
    epoch?: number;
    moving?: boolean;
    onDisposed?: Array<() => void>;
}
/**
 * A seat on the shared multicast of `source` (see `createSharedSource`):
 * an async iterable whose first `[Symbol.asyncIterator]()` is the cursor
 * reserved by this call, and whose later ones open further seats. A seat,
 * or one of the runtime's own channel wrappers, is returned as is.
 * @internal — the border walk's hook (`@solidjs/web`) and the runtime's
 * own iterable reads; the client has no server render to share under.
 */
export declare function shareAsyncIterable<T>(source: AsyncIterable<T>): AsyncIterable<T>;
type SsrSourceMode = "server" | "hybrid" | "client";
interface ServerProjectionOptions extends ProjectionOptions {
    deferStream?: boolean;
    ssrSource?: SsrSourceMode;
}
type ServerMemoOptions<T> = MemoOptions<T> & {
    /**
     * Keep this value out of the hydration payload. The subtree still hydrates;
     * the client is expected to RECOMPUTE the value instead of reading it back.
     * Only correct where recomputation is intended — see processResult.
     *
     * @internal
     */
    serialize?: false;
};
type ServerSignalOptions<T> = SignalOptions<T> & Pick<MemoOptions<T>, "lazy">;
type NoArray<T> = Extract<T, readonly unknown[]> extends never ? unknown : never;
export declare function getObserver(): ServerComputation<any> | null;
export declare function hasAsyncSlot(ctx: object, id: string): boolean;
/** @internal The dependency-edge hooks (edges.ts). */
export interface EdgeHooks {
    /** The current render asked for edges. */
    on(): boolean;
    /** A plain signal created under the current owner: its named read. */
    signal<T>(read: () => T): () => T;
    /** A plain store root created under the current owner: a view whose every read reports its name. */
    store<T extends object>(state: T): T;
    /** Run a memo's compute (keyed by its owner), keeping what it read. Only when `on()`. */
    run<T>(owner: object, fn: () => T): T;
    /** A memo was read: report what its last compute read. */
    report(owner: object): void;
    /** A projection's compute, its reads reported as wide. */
    projection<F extends Function>(ctx: object, fn: F): F;
    /** The current slot fill ran a computation whose reads the server cannot see. */
    untracked(): void;
    /**
     * An id scope (`key`) swaps in over `owner`: its plain-signal count starts
     * at 0, or where the scope's last kept pass left it (`resumed`). Returns
     * the count to restore.
     */
    enter(key: object, owner: object, resumed: boolean): number;
    /** The scope's resume point: `owner`'s count now. */
    mark(key: object, owner: object): void;
    /** The scope swaps out: keep its mark (1) or its count (2) for a resumed pass; restore `prev`. */
    leave(key: object, owner: object, prev: number, keep: 0 | 1 | 2): void;
    /**
     * A reused row owner starts a pass: its plain-signal count restarts (and
     * restarts again whenever its id moves on to the next row).
     */
    reset(owner: object): void;
}
/** @internal */
export declare let edgeHooks: EdgeHooks | null;
/** @internal */
export declare function setEdgeHooks(hooks: EdgeHooks | null): void;
export declare function createSignal<T>(): Signal<T | undefined>;
export declare function createSignal<T>(value: Exclude<T, Function>, options?: SignalOptions<T>): Signal<T>;
export declare function createSignal<T>(fn: ComputeFunction<NoInfer<T>, T>, options: ServerSignalOptions<T> & {
    loadingValue: T;
}): Signal<T>;
export declare function createSignal<T>(fn: ComputeFunction<undefined | NoInfer<T>, T>, options?: ServerSignalOptions<T>): Signal<T>;
export declare function createMemo<T>(compute: ComputeFunction<NoInfer<T>, T>, options: ServerMemoOptions<T> & {
    loadingValue: T;
}): SourceAccessor<T>;
export declare function createMemo<T>(compute: ComputeFunction<undefined | NoInfer<T>, T>, options?: ServerMemoOptions<T>): SourceAccessor<T>;
export type PatchOp = [path: PropertyKey[]] | [path: PropertyKey[], value: any] | [path: PropertyKey[], value: any, insert: 1];
export declare function createDeepProxy<T extends object>(target: T, patches: PatchOp[], basePath?: PropertyKey[], shallow?: boolean): T;
export declare function createEffect<const T>(compute: ComputeFunction<undefined | NoInfer<T>, T>, effect: EffectFunction<NoInfer<T>, T> | EffectBundle<NoInfer<T>, T>, options?: EffectOptions): void;
export declare function createRenderEffect<const T>(compute: ComputeFunction<undefined | NoInfer<T>, T>, effectFn: EffectFunction<NoInfer<T>, T>, options?: EffectOptions): void;
/**
 * @deprecated Do not use in new code: `createEffect(compute, effect)` for
 * reactive side effects, `onSettled` for one-time post-render DOM work.
 * Retained only to ease 1.x migration — see the JSDoc in `@solidjs/signals`.
 */
export declare function createTrackedEffect(compute: () => void | (() => void), options?: {
    name?: string;
}): void;
export declare function createReaction(effectFn: EffectFunction<undefined> | EffectBundle<undefined>, options?: EffectOptions): (tracking: () => void) => void;
export declare function createOptimistic<T>(): Signal<T | undefined>;
export declare function createOptimistic<T>(value: Exclude<T, Function>, options?: SignalOptions<T>): Signal<T>;
export declare function createOptimistic<T>(fn: ComputeFunction<NoInfer<T>, T>, options: ServerSignalOptions<T> & {
    loadingValue: T;
}): Signal<T>;
export declare function createOptimistic<T>(fn: ComputeFunction<undefined | NoInfer<T>, T>, options?: ServerSignalOptions<T>): Signal<T>;
export declare function createStore<T extends object = {}>(initialValue: NoFn<T> | Store<NoFn<T>>, options?: StoreOptions): [get: Store<T>, set: StoreSetter<T>];
export declare function createStore<T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & NoArray<T>, seed?: null, options?: Omit<ServerProjectionOptions, "seedLoadingValue">): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
export declare function createStore<T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: NoFn<T> | Store<NoFn<T>>, options?: ServerProjectionOptions): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
export declare function createOptimisticStore<T extends object = {}>(initialValue: NoFn<T> | Store<NoFn<T>>, options?: StoreOptions): [get: Store<T>, set: StoreSetter<T>];
export declare function createOptimisticStore<T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & NoArray<T>, seed?: null, options?: Omit<ServerProjectionOptions, "seedLoadingValue">): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
export declare function createOptimisticStore<T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: NoFn<T> | Store<NoFn<T>>, options?: ServerProjectionOptions): [get: Refreshable<Store<T>>, set: StoreSetter<T>];
export interface ProjectionTrace {
    /** An independent consumer: snapshot at subscribe, then every batch after. */
    subscribe(): AsyncIterable<any>;
    /** Whether the projection's root is an array — the consumer's seed shape. */
    array: boolean;
}
/**
 * The trace for a projection proxy, or `undefined` for anything that isn't
 * an async projection (including plain stores and settled sync projections
 * — both are constants within a response and serialize as plain data).
 *
 * @internal — consumed by the serialization layer (@solidjs/web).
 */
export declare function getProjectionTrace(value: unknown): ProjectionTrace | undefined;
export declare function createProjection<T extends object = {}>(fn: (() => T | Promise<T> | AsyncIterable<T>) & NoArray<T>, seed?: null, options?: Omit<ServerProjectionOptions, "seedLoadingValue">): Refreshable<Store<T>>;
export declare function createProjection<T extends object = {}>(fn: (draft: T) => void | T | Promise<void | T> | AsyncIterable<void | T>, seed: NoFn<T> | Store<NoFn<T>>, options?: ServerProjectionOptions): Refreshable<Store<T>>;
export declare function reconcile<T extends U, U extends object>(value: T): (state: U) => T;
export declare function deep<T extends object>(store: Store<T>): Store<T>;
export declare function merge<T extends unknown[]>(...sources: T): Merge<T>;
export declare function mapArray<T, U>(list: Accessor<readonly T[] | undefined | null | false>, mapFn: (v: T, i: Accessor<number>) => U, options?: {
    keyed?: true;
    fallback?: Accessor<any>;
}): () => U[];
export declare function mapArray<T, U>(list: Accessor<readonly T[] | undefined | null | false>, mapFn: (v: Accessor<T>, i: number) => U, options: {
    keyed: false;
    fallback?: Accessor<any>;
}): () => U[];
export declare function mapArray<T, U>(list: Accessor<readonly T[] | undefined | null | false>, mapFn: (v: Accessor<T>, i: Accessor<number>) => U, options: {
    keyed: (item: T) => any;
    fallback?: Accessor<any>;
}): () => U[];
export declare function repeat<T>(count: Accessor<number>, mapFn: (i: number) => T, options?: {
    fallback?: Accessor<any>;
    from?: Accessor<number | undefined>;
}): () => T[];
/**
 * The error handler a boundary installs for its subtree. Called with the
 * error alone it routes it (an `<Errored>` renders its fallback and throws;
 * a `<Loading>` channels it). Called with `outcome: true` it is asked for
 * the SERVER's rendered outcome for a post-flush failure inside a server
 * component (frames-rulings 3.3 — the position shows what the server
 * rendered, never a blank): the nearest server `<Errored>` answers with
 * its fallback as markup; a `<Loading>` passes the question up; a handler
 * that belongs to no server `<Errored>` answers `undefined` — the error
 * escapes the component. Outside a server component `outcome` is the
 * asking `<Loading>`'s id, and an `<Errored>` answers only when that
 * Loading is all of its content (#4287).
 * Called with `ESCALATE` it is handed a failure that surfaced after the
 * render passed this boundary (no pull of it on the stack), to meet if it
 * still can: it answers `true` once the failure is met (see `ESCALATE`).
 */
export type BoundaryErrorHandler = (err: any, outcome?: true | string | typeof ESCALATE) => BoundaryOutcome;
/**
 * A rendered outcome; a function where it is still resolving (see
 * renderOutcome); `true` where an escalated failure was met.
 */
export type BoundaryOutcome = string | (() => Promise<string | undefined>) | true | undefined | void;
/**
 * The escalation mode of a boundary error handler (#4316): a failure that
 * surfaced after the render passed the boundaries above it — a `<Loading>`
 * fragment failing while parked in an enclosing pending fragment, or an
 * `<Errored>` fallback failing while the server waits for it. Each handler
 * meets it if its region can still change, else passes it up: a `<Loading>`
 * whose fragment is still pending fails it (as a failure in its own pass
 * does); an `<Errored>` whose markup sits raw in such a fragment, or in the
 * shell the renderer still holds (a fallback finished as it renders only),
 * draws its fallback there
 * (`FragmentContainer.region`, `ShellContainer.region`), or, still pending
 * itself, on its next pull. A boundary whose subtree is already discarded
 * absorbs it. Answered `undefined` from the root: nothing could meet it. Not part
 * of the public API (the server entry does not export it).
 */
export declare const ESCALATE: unique symbol;
/**
 * A pending `<Loading>` fragment, as the `<Errored>` boundaries rendered
 * raw into it see it: still `open` until it settles, and taking a
 * descendant `<Errored>`'s fallback (`to`, possibly still resolving) in
 * place of its markup (`from`) when it does. Failing that — the markup is
 * not found, or the fallback never finishes — the fragment fails with `err`.
 * @internal
 */
export type FragmentContainer = {
    open: boolean;
    region(from: string, to: string | (() => Promise<string | undefined>), err: any): void;
};
/**
 * The shell as the `<Errored>` boundaries rendered into it see it, while the
 * renderer still holds it (`open`, until it is handed to the sink): an
 * `<Errored>` whose finished markup it `has` takes its finished fallback in
 * place of that markup (`region`), as in a pending `<Loading>` fragment.
 * It `has` only markup with a place of its own: carrying a hydration key or
 * a `<Loading>` placeholder, and found once.
 * `drop` releases what the subtree under an owner id left pending — its
 * fragments, its serialized values, its head registrations — once its
 * markup is out of the page (`region` drops the replaced content's) or was
 * never put in it (a fallback rendered and not drawn); with `rerun`, only
 * the head registrations, for a subtree about to render again at the same
 * ids. Never waits: a fallback not finished when it renders is not drawn
 * here.
 * @internal
 */
export type ShellContainer = {
    open: boolean;
    /** How many failures the render's `<Errored>` boundaries have contained. */
    readonly contained: number;
    has(from: string): boolean;
    region(from: string, to: string, scope: string | undefined): void;
    drop(scope: string, rerun?: boolean): void;
};
/** @internal A registered `<Loading>`'s content owner and its fragment. */
export declare function setFragmentContainer(owner: Owner, container: FragmentContainer | null): void;
/**
 * @internal The fragment `owner`'s markup is rendered into: the nearest
 * registered `<Loading>` above it, while still open (`null` once settled —
 * the markup is out). With `any`, any open one above it: a fragment
 * settling there is parked in it.
 */
export declare function fragmentContainer(owner: Owner | null, any?: boolean): FragmentContainer | null;
/**
 * Convergence budget of a boundary's resume loop: each pass should retire at
 * least one async slot, so passes are bounded by the slot count in any
 * converging render — real trees sit far below this. Shared by the
 * `<Loading>` resume loop (hydration.ts) and an `<Errored>` outcome's wait
 * for its fallback (renderOutcome).
 * @internal
 */
export declare const MAX_RESUME_PASSES = 10000;
declare const ErrorContext: Context<BoundaryErrorHandler | null>;
export { ErrorContext };
export type ServerRevealGroup = {
    id: string;
    /**
     * Register a child fragment (Loading) or composite child (inner Reveal).
     * Returns `collapseFallback` (hide fallback visually, used for collapsed-sequential
     * tail) and `held` (stash `revealFragments` swaps until the parent releases us).
     * `held` only applies when the caller is a nested Reveal — Loadings ignore it.
     *
     * `onReveal` (a Loading's, observe tier): called when the group issues the
     * swap for `key` — its `revealFragments` — so the boundary record can say
     * how long the finished content was held. Synchronous from `onResolved`
     * when the order lets the child reveal live; later otherwise.
     */
    register(key: string, options?: {
        onActivate?: () => void;
        onReveal?: () => void;
    }): {
        collapseFallback: boolean;
        held: boolean;
    };
    /** Called by a child when its subtree is fully resolved, which also implies minimal readiness. */
    onResolved(key: string): void;
    /**
     * Called by a nested Reveal when it becomes "minimally resolved" under its own
     * order (together: fully resolved; sequential: first registered fragment resolved;
     * natural: any fragment resolved). Loadings don't fire this — their `onResolved`
     * implies minimal readiness at the same time.
     */
    onMinimallyResolved?(key: string): void;
};
export declare const RevealGroupContext: Context<ServerRevealGroup | null>;
export declare function runWithBoundaryErrorContext<T>(owner: Owner, render: () => T, onError: (err: any, parentHandler: BoundaryErrorHandler | null, outcome?: true | string | typeof ESCALATE) => BoundaryOutcome, context?: NonNullable<typeof sharedConfig.context>, boundaryId?: string): T;
export { NoHydrateContext };
/** Where a failure was met, as the hook hears it (the `event` is added at the call). */
export interface ServerErrorSite {
    kind: "render" | "server-function" | "request";
    handling: "fallback" | "client" | "failed" | "serialize" | "thrown" | "channel";
    boundary?: string;
    /**
     * Where the error was THROWN: component labels root-first up the owner
     * chain it escaped (the observe and dev builds label owners). The
     * boundary's chain when the thrower is unknown.
     */
    ownerPath?: string[];
    /** Where it was MET: the labels up the chain of the boundary named by `boundary`. */
    boundaryPath?: string[];
    functionId?: string;
    direct?: boolean;
    /** The request event, when the caller has it in hand; else read from the request scope. */
    event?: unknown;
}
export type ServerErrorHook = (error: unknown, context: ServerErrorSite) => unknown | void;
/**
 * Tells the server error hook about `value` — once per error object per
 * `site.kind` per scope (`verdictOf`), at first sight — and returns
 * `{ mapped: true, value }` when the hook (now or on an earlier sight in
 * that scope) gave a wire value, `{ mapped: false }` otherwise. The first
 * value given stays the wire: a later kind is heard, not re-decided. A
 * `kind: "request"` failure is the catch-all, heard only when no other kind
 * was (`reportRequestFailure` on a render's own throw adds nothing).
 * `hook` is the hook of the render or request the failure belongs to (a
 * render's `onError`, the server-function handler's), `undefined` when it
 * has none or the failure belongs to none — the ambient registration then
 * answers alone. A throwing hook is reported on the console and treated as
 * having said nothing. `ownerPath` is filled from `subject` when the site
 * did not name it. `scope` is the render's (`_errorScope`), when the caller
 * has one.
 * @internal
 */
export declare function reportServerError(value: unknown, site: ServerErrorSite, subject?: DiagnosticSubject | null, hook?: ServerErrorHook, scope?: object): {
    mapped: boolean;
    value?: unknown;
};
/**
 * The value the client may see in place of `value`, a render failure about
 * to be rendered into a fallback or serialized. With a `site` this is the
 * failure's containment point: the hook hears of it first (see
 * `reportServerError`) and its mapping, if any, is the answer. Otherwise —
 * and for the roads that carry the value without meeting it (a channel's
 * rejection, a live hole's message) — the default: `value` itself in the dev
 * build or when branded safe, else one generic `Error` per original. The
 * verdict is cached per original per scope (`verdictOf`), so every road
 * hands the client the same value. Outside dev a replacement is recorded
 * once as `SERVER_ERROR_SANITIZED` (observe/dev) with `data.source: "ssr"`, the
 * original in `data.error` — advisory (`info`): the failure itself is the
 * `SSR_RENDER_ERROR_CONTAINED` finding's, and this is the record of what
 * the wire carried instead.
 * `subject` locates it (the boundary's owner; `null` from a funnel); `hook`
 * and `scope` are the owning render's, as `reportServerError` takes them.
 * @internal
 */
export declare function ssrSanitizeError(value: unknown, subject?: DiagnosticSubject | null, site?: ServerErrorSite, hook?: ServerErrorHook, scope?: object): unknown;
/**
 * Karst fork: with `passEscalations`, the boundary meets only errors of its
 * own pull. An escalated failure (`ESCALATE`) or an outcome question is the
 * boundary above's, as if this one were absent, so a `<Loading>` failing
 * before the shell ends as it would without it. The generated Helm root's
 * server boundary sets it.
 */
export declare function createErrorBoundary<T, U>(fn: () => T, fallback: (error: Accessor<unknown>, reset: () => void) => U, options?: {
    readonly passEscalations?: boolean;
}): Accessor<T | U>;
export declare function createLoadingBoundary<T, U>(fn: () => T, fallback: () => U, options?: {
    on?: () => any;
}): Accessor<T | U>;
/**
 * Runs `fn` under a context barrier — the render root of a server
 * component.
 *
 * A server component renders standalone on every response after the first
 * (refetches, mutation regions): there is no surrounding app tree, so app
 * context can never reach it there. At t=0 it renders INLINE in the
 * document tree, where an app-level provider WOULD resolve — a silent
 * divergence where context "works" once and breaks on the next response.
 * The barrier makes t=0 behave like every later render by construction:
 * the scope owner gets a rebuilt context record carrying only the boundary
 * plumbing, so
 *
 *   - `Loading` / `Errored` / reveal-group coordination still crosses (the
 *     back-and-forth between a server component's async content and the
 *     enclosing boundaries at t=0 is intentional — `ErrorContext`,
 *     `RevealGroupContext`, and `NoHydrateContext` are copied through);
 *   - providers rendered INSIDE the server component work normally;
 *   - defaulted contexts read their default (both paths agree);
 *   - default-less contexts throw — `useContext` upgrades the miss to an
 *     error that explains the boundary.
 *
 * The owner is transparent, so hydration-id chains are untouched.
 *
 * @internal
 */
export declare function runInServerComponentScope<T>(fn: () => T, options?: {
    live?: boolean;
}): T;
/**
 * Whether the current owner is inside a server-component render scope.
 * The live-hole engine's arming gate on the document face: a document
 * render arms `ctx.liveHoles` once (any server component present), but
 * only holes minted INSIDE a component's barrier may mark and bind —
 * plain app content keeps its t=0 latch and its exact bytes. O(1): the
 * barrier writes `ServerComponentContext` into the scope owner's context
 * record and records inherit by spread at owner creation.
 * @internal
 */
export declare function inServerComponentScope(o?: SSROwner | null): boolean;
/**
 * Whether the current owner is inside a LIVE server component's document
 * render (see `LiveServerComponentContext`): async sources take first
 * values here instead of pumping.
 *
 * @internal
 */
export declare function inLiveServerComponentScope(o?: SSROwner | null): boolean;
/**
 * Builds the explanatory error for a context read that missed INSIDE a
 * server-component scope, or returns `null` when the current owner isn't
 * inside one (the caller rethrows its original error). Called by
 * `useContext` only on the failure path — the success path stays a plain
 * record read.
 *
 * @internal
 */
export declare function serverComponentContextError(context: Context<any>): Error | null;
export type RevealOrder = "sequential" | "together" | "natural";
export declare function createRevealOrder<T>(fn: () => T, _options?: {
    order?: () => RevealOrder;
    collapsed?: () => boolean;
}): T;
export declare function untrack<T>(fn: () => T): T;
export declare function flush(): void;
export declare function resetErrorHalt(): void;
export interface ClientErrorContext {
    ownerPath?: string[];
}
export type ClientErrorHook = (error: unknown, context: ClientErrorContext) => void;
export interface ClientErrorsConfig {
    onError?: ClientErrorHook;
}
export declare function configureClientErrors(_config: ClientErrorsConfig): void;
/** @internal */
export declare const ROOT_ERROR_HOOK: unique symbol;
export declare function resolve<T>(fn: () => T): Promise<T>;
export declare function until<T>(fn: () => T, options?: UntilOptions): Promise<T>;
export declare function isPending(fn: () => any): boolean;
export declare function latest<T>(fn: () => T): T;
export declare function refresh<T>(target: Refreshable<T>): Promise<T extends (...args: any) => infer V ? V : T>;
/** On the server everything is a first load and the server always waits:
 * `createDeferred` is `createMemo` (D-40). */
export declare const createDeferred: typeof createMemo;
export declare function affects(_target: unknown, _key?: PropertyKey): void;
export declare function action<T extends (...args: any[]) => any>(fn: T): T;
export declare function onSettled(callback: () => void | (() => void)): void;
/** No-op on the server: there is no client flush to run after. */
export declare function onFlush(_callback: () => void): void;
/** @internal Refs never run on the server; parity with the client entry (#4761). */
export declare function runRefCallback(fn: () => void): void;
/** @internal Handlers are never bound on the server; parity with the client entry (#1742). */
export declare function strictReadTracked<T>(fn: () => T, _label: string): T;
type NoInfer<T extends any> = [T][T extends any ? 0 : never];
export declare function storeIsShallow(_proxy: any): boolean;
export declare function storeHasFamily(_proxy: any): boolean;
export declare function storeHasOptimisticFamily(_proxy: any): boolean;
