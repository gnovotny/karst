export { $PROXY, $TRACK, action, affects, createReaction, createTrackedEffect, deep, flatten, flush, getNextChildId, getObserver, getOwner, isDisposed, isEqual, isPending, isWrappable, mapArray, markRaw, merge, isStatic, omit, onCleanup, onSettled, onFlush, latest, reconcile, refresh, repeat, resetErrorHalt, resolve, until, NotReadyError, TimeoutError, runWithOwner, enableExternalSource, enforceLoadingBoundary, setUnhandledErrorHandler, createSlotNode, swapSlotBody, slotAccessor, snapshot, untrack, configureClientErrors } from "../../signals/src/index.js";
/** @internal — `ref()` in the web and universal runtimes (#4761). */
export { runRefCallback } from "../../signals/src/index.js";
/** @internal — dev event handler reads in compiled DOM output (#1742): `@solidjs/web`'s `strictHandler`. */
export { strictReadTracked } from "../../signals/src/index.js";
/** @internal — the key a root owner carries `render`'s `onError` under, for the web runtime. */
export { ROOT_ERROR_HOOK } from "../../signals/src/index.js";
/** @internal */
export { createOwner } from "../../signals/src/index.js";
export { from } from "./from.js";
export type { ClientErrorContext, ClientErrorHook, ClientErrorsConfig, Accessor, ComputeFunction, EffectBundle, EffectFunction, EffectOptions, ExternalSource, ExternalSourceConfig, ExternalSourceFactory, FromSource, Merge, MemoOptions, NoFn, NoInfer, NotWrappable, Omit, Owner, ProjectionOptions, Refreshable, Signal, SignalOptions, SourceAccessor, Setter, SlotNode, UnhandledErrorHandler, UnhandledErrorDecision, Store, Truthy, UntilOptions, StoreReturn, ProjectionStoreReturn, StoreOptions, SolidStore, StoreNode, StoreSetter, StorePathRange, ArrayFilterFn, CustomPartial, Part, PathSetter } from "../../signals/src/index.js";
export { children, createContext, useContext } from "./client/core.js";
export type { ChildrenReturn, Context, ContextProviderComponent, ResolvedChildren, ResolvedElement } from "./client/core.js";
export * from "./client/component.js";
export { dynamicComponent, type DynamicOptions } from "./client/dynamic.js";
/** @internal — tag-arm core behind `dynamicComponent` and `@solidjs/web`'s `dynamic`. */
export { dynamicCore } from "./client/dynamic.js";
export * from "./client/flow.js";
export type { ArrayElement, Element } from "./types.js";
export { enableHydration, createRoot, createMemo, createDeferred, createSignal, createStore, createProjection, createOptimistic, createOptimisticStore, createRenderEffect, createEffect, NoHydration, Hydration, isHydrating, isHydratable, onHydrationEnd } from "./client/hydration.js";
/** @internal */
export { sharedConfig } from "./client/hydration.js";
/** @internal */
export { enableServerComponentHydration, retryHydratedErrors } from "./client/hydration.js";
/** @internal */
export { applyPatches, forwardIteratorReturn, readSerializedOrCompute, subFetch, readHydratedValue, wrapFirstYield, adoptedAnswerStream, withHydrationGate, noHydrationId, markTopLevelSnapshotScope, hasLoadingWindow, isAsyncIterable, syncThenable, UNASKED } from "./client/hydration.js";
/** @internal */
export { $DEVCOMP } from "./client/core.js";
/** @internal */
export { createErrorBoundary, createLoadingBoundary, createRevealOrder } from "./client/hydration.js";
/** @internal */
export declare function ssrHandleError(): void;
/** @internal */
export declare function ssrScope<T>(fn: () => T): () => T;
/** @internal */
export declare function runInServerComponentScope<T>(fn: () => T, _options?: {
    live?: boolean;
}): T;
/** @internal */
export declare function creationStamp(): number;
/** @internal Boundary swaps and off-screen nodes (F-3): the head registry withdraws the tags of content behind a fallback (#4873). */
export { setSwapHook, isHidden, heldRead } from "../../signals/src/index.js";
/** @internal Karst: a Portal behind a shown fallback takes its region off its mount. */
export { behindShownFallback } from "../../signals/src/index.js";
/** @internal Karst: roots detached from every owner, for an error fallback's effect withdraw. */
export { setDetachedRootsHook } from "../../signals/src/index.js";
/** @internal Karst: an error boundary collected an error, with the boundary and the node that threw. */
export { setCaughtErrorHook } from "../../signals/src/index.js";
/** @internal Karst: context reads and providing records, for a host that keeps a subtree across provider changes. */
export { setContextHook, type ContextHook } from "../../signals/src/index.js";
/** @internal A callback run before every signal or store write lands (deferred hydration). */
export { setWriteHook } from "../../signals/src/index.js";
/** @internal Dependency edges: name plain signals so a write reports which one; dev read watch. */
export { setSignalIdentities, setReadWatch, signalName, storeName } from "../../signals/src/index.js";
/** @internal Dependency edges: server-only (an edges render names plain signals). Client: no-op. */
export declare function beginEdgesRender(): () => void;
/** @internal Dependency edges: server-only read tracking; the client runs `fn`. */
export declare function trackFillReads<T>(fn: () => T): {
    result: T;
    reads: Set<string> | null;
    untracked: boolean;
};
/** @internal */
export declare function inServerComponentScope(): boolean;
/** @internal */
export declare function inLiveServerComponentScope(): boolean;
/** @internal — server-only: the client has no wire to sanitize for. */
export declare function ssrSanitizeError(value: unknown): unknown;
/** @internal — server-only: the server error hook has no client half here. */
export declare function reportServerError(): {
    mapped: boolean;
    value?: unknown;
};
/** Where a server failure was met, as the server error hook hears it (see `@solidjs/web`'s `ServerErrorContext`). */
export interface ServerErrorSite {
    kind: "render" | "server-function" | "request";
    handling: "fallback" | "client" | "failed" | "serialize" | "thrown" | "channel";
    boundary?: string;
    /** Where the error was thrown — labels root-first up the owner chain it escaped. */
    ownerPath?: string[];
    /** Where it was met — the labels up the chain of the boundary named by `boundary`. */
    boundaryPath?: string[];
    functionId?: string;
    direct?: boolean;
    /** The request event, when the caller has it in hand; else read from the request scope. */
    event?: unknown;
}
export type ServerErrorHook = (error: unknown, context: ServerErrorSite) => unknown | void;
/** @internal — server-only: on the client no value carries a trace. */
export declare function getProjectionTrace(value: unknown): {
    subscribe(): AsyncIterable<any>;
    array: boolean;
} | undefined;
/** @internal — server-only: on the client there is no render to share a source under. */
export declare function shareAsyncIterable<T>(source: AsyncIterable<T>): AsyncIterable<T>;
import { type Dev, type Observe } from "../../signals/src/index.js";
export declare const OBSERVE: Observe | undefined;
export declare const DEV: Dev | undefined;
export type { Dev, Observe, ServerObserve, Records, RecordTypes, HostRecordTypes, RecordType, RecordEvent, RecordLive, RecordListener, RecordSubscribeOptions, AttributionSlot, InteractionRef, NavigationRef, Diagnostics, DiagnosticCapture, DiagnosticCode, DiagnosticEvent, DiagnosticKind, DiagnosticListener, DiagnosticSeverity, DiagnosticSubject } from "../../signals/src/index.js";
export type { BoundaryEvent, BoundaryLive, BoundaryListener, ServerTrace } from "./server/observe.js";
export type { RecoveryEvent, RecoveryLive, RecoveryListener } from "./recovery.js";
export type { ChangeOrigin } from "../../signals/src/attribution.js";
