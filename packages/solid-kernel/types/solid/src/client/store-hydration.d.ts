/**
 * The store-shaped counterpart to hydrateSignalLike: one body for
 * store/optimistic-store/projection, with the core implementation passed in
 * by the caller — the wrappers in hydration.ts through the `_hydrateStoreLike`
 * slot `enableHydration()` fills with this, the container-trace materializer
 * directly (its own copy, see the module comment). The buffered backlog
 * parking in hydrateStoreFromAsyncIterable (and the `onHydrationEnd` it
 * defers through, the shared instance's) is unchanged — only how the code is
 * reached moved.
 *
 * @internal
 */
export declare function hydrateStoreLike(coreFn: Function, fn: any, initialValue: any, options?: any): any;
