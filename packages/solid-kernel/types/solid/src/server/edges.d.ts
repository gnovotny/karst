/** @internal Edges renders in flight (tests). */
export declare function edgesRenders(): number;
/**
 * @internal An edges render starts (renderToStream with the server-components
 * codec): install the hooks. Call the returned function once when it ends.
 */
export declare function beginEdgesRender(): () => void;
/**
 * @internal Run a slot fill, returning its result, the plain-signal
 * identities it read, and whether it ran a computation whose reads the
 * server cannot see (`untracked`).
 */
export declare function trackFillReads<T>(fn: () => T): {
    result: T;
    reads: Set<string> | null;
    untracked: boolean;
};
