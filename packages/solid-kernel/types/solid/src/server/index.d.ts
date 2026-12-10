import { type Dev, type Observe } from "../../../signals/src/index.js";
export { $PROXY, $TRACK, action, affects, createEffect, createMemo, createDeferred, createOptimistic, createOptimisticStore, createProjection, createReaction, createRenderEffect, createRoot, createSignal, createStore, createTrackedEffect, deep, flatten, flush, from, getNextChildId, getObserver, getOwner, isDisposed, isEqual, isPending, isWrappable, mapArray, markRaw, merge, isStatic, omit, onCleanup, onSettled, onFlush, latest, reconcile, refresh, repeat, resetErrorHalt, resolve, until, NotReadyError, TimeoutError, runWithOwner, snapshot, createDeepProxy, enableExternalSource, enforceLoadingBoundary, untrack, configureClientErrors, ROOT_ERROR_HOOK } from "./signals.js";
export { setUnhandledErrorHandler, createSlotNode, swapSlotBody, slotAccessor } from "../../../signals/src/index.js";
/** @internal */
export { runRefCallback } from "./signals.js";
/** @internal */
export { strictReadTracked } from "./signals.js";
export type { ClientErrorContext, ClientErrorHook, ClientErrorsConfig } from "./signals.js";
/** @internal */
export { createOwner } from "./signals.js";
export type { Accessor, ComputeFunction, EffectFunction, EffectOptions, ExternalSource, ExternalSourceConfig, ExternalSourceFactory, FromSource, Merge, NoFn, NoInfer, NotWrappable, Omit, Owner, Refreshable, Signal, SignalOptions, Setter, Store, SolidStore, StoreNode, StoreSetter, StorePathRange, ArrayFilterFn, CustomPartial, Part, PathSetter, PatchOp } from "./signals.js";
export type { Dev, Observe, ServerObserve, Records, RecordTypes, HostRecordTypes, RecordType, RecordEvent, RecordLive, RecordListener, Diagnostics, DiagnosticCapture, DiagnosticCode, DiagnosticEvent, DiagnosticKind, DiagnosticListener, DiagnosticSeverity, DiagnosticSubject } from "../../../signals/src/index.js";
export type { BoundaryEvent, BoundaryLive, BoundaryListener, ServerTrace } from "./observe.js";
export { children, createContext, useContext } from "./core.js";
export type { ChildrenReturn, Context, ContextProviderComponent, ResolvedChildren, ResolvedElement } from "./core.js";
export * from "./component.js";
export { dynamicComponent, type DynamicOptions } from "./dynamic.js";
/** @internal — tag-arm core behind `dynamicComponent` and `@solidjs/web`'s `dynamic`. */
export { dynamicCore } from "./dynamic.js";
export * from "./flow.js";
export type { ArrayElement, Element } from "../types.js";
export { NoHydration, Hydration, isHydrating, isHydratable, onHydrationEnd } from "./hydration.js";
export type { HydrationContext } from "./hydration.js";
/** @internal */
export { sharedConfig, createLoadingBoundary } from "./hydration.js";
/** @internal */
export { $DEVCOMP } from "./core.js";
/** @internal */
export { createErrorBoundary, createRevealOrder } from "./signals.js";
/** @internal */
export { creationStamp, runInServerComponentScope, inServerComponentScope, inLiveServerComponentScope, getProjectionTrace, shareAsyncIterable, ssrSanitizeError, reportServerError } from "./signals.js";
export type { ServerErrorSite, ServerErrorHook } from "./signals.js";
/** @internal Dependency edges (the frames server installs them). */
export { trackFillReads, beginEdgesRender } from "./edges.js";
/** @internal Client-only: the server has no writes to observe. */
export declare function setWriteHook(_hook: ((node?: object) => void) | null): void;
/** @internal Client head registry seam (#4873): nothing swaps on the server. */
export declare function setSwapHook(_fn: () => void): void;
/** @internal */
export declare function isHidden(_node: object): boolean;
/** @internal Karst: the server renders no Portal content. */
export declare function behindShownFallback(_node: object): boolean;
/** @internal Karst: the server runs no effects to withdraw. */
export declare function setDetachedRootsHook(_hook: (() => Iterable<object>) | null): void;
/** @internal Karst: the server keeps no subtree across provider changes. */
export declare function setContextHook(_hook: object | null): void;
/** @internal Karst: the server's boundaries report through `reportServerError`. */
export declare function setCaughtErrorHook(_hook: ((boundary: object, error: unknown, thrower: object, held: boolean, reader: object) => void) | null): void;
/** @internal Compiler output (#4872): the server holds nothing. */
export declare function heldRead(): number;
/** @internal Dependency edges: client-only (the server names through `beginEdgesRender`). */
export declare function setSignalIdentities(_on: boolean): void;
/** @internal Dependency edges: client-only. */
export declare function setReadWatch(_watch: ((node: object) => void) | null): void;
/** @internal Dependency edges: client-only. */
export declare function signalName(_node: object | undefined): string | undefined;
/** @internal Dependency edges: client-only. */
export declare function storeName(_proxy: object | undefined): string | undefined;
/** @internal */
export { ssrHandleError, ssrScope } from "./hydration.js";
/** @internal */
export declare function applyPatches(_target: any, _patches: any[]): void;
/** @internal */
export declare function readSerializedOrCompute(compute: (prev: any) => any, prev: any): any;
/** @internal */
export declare function subFetch<T>(fn: (prev?: T) => any, prev?: T): any;
/** @internal */
export declare function readHydratedValue(initP: any): any;
/** @internal */
export declare function wrapFirstYield(iterable: any): any;
/** @internal */
export declare function adoptedAnswerStream(thenable: any): any;
/** @internal */
export declare function withHydrationGate(create: (hydrated: () => boolean) => any): any;
/** @internal */
export declare function noHydrationId(): boolean;
/** @internal */
export declare function markTopLevelSnapshotScope(): void;
/** @internal */
export declare function hasLoadingWindow(options: any): boolean;
/** @internal */
export declare function isAsyncIterable(v: any): boolean;
/** @internal */
export declare function syncThenable(value: any): {
    then(fn: (value: any) => void): void;
};
/** @internal */
export declare const UNASKED: PromiseLike<never>;
/** @internal */
export declare function enableServerComponentHydration(): void;
/** @internal */
export declare function retryHydratedErrors(): void;
/** @internal */
export declare function forwardIteratorReturn(it: any, value?: any): any;
export declare const OBSERVE: Observe | undefined;
export declare const DEV: Dev | undefined;
