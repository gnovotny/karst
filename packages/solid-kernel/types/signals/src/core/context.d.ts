import type { Owner } from "./types.js";
export interface Context<T> {
    readonly id: symbol;
    readonly defaultValue: T | undefined;
}
export type ContextRecord = Record<string | symbol, unknown>;
/**
 * Karst: a host that keeps a subtree across a change of its provider values (`setContextHook`).
 * While one is set, each read records its context id on the reading owner (`_contextReads`).
 */
export interface ContextHook {
    /** `record` is a new record that provides `key` (a provider, a boundary, a reveal order). */
    provided(record: ContextRecord, key: string | symbol): void;
}
/** Karst: observe the records that provide a key, and record reads on owners; null stops. */
export declare function setContextHook(hook: ContextHook | null): void;
/** Karst: `record` provides `key` (`ContextHook.provided`). */
export declare function contextProvided(record: ContextRecord, key: string | symbol): void;
/**
 * Context provides a form of dependency injection. It is used to save from needing to pass
 * data as props through intermediate components. This function creates a new context object
 * that can be used with `getContext` and `setContext`.
 *
 * A default value can be provided here which will be used when a specific value is not provided
 * via a `setContext` call.
 */
export declare function createContext<T>(defaultValue?: T, description?: string): Context<T>;
/**
 * Low-level owner-targeted context read. The user-facing read API is
 * `useContext` (in `solid-js`), which wraps this primitive. Exposed here for
 * cross-package wiring (e.g. hydration-aware context plumbing).
 *
 * @throws `NoOwnerError` in dev if there's no owner at the time of call; production
 *   reads the default instead (see below).
 * @throws `ContextNotFoundError` if a context value has not been set yet.
 *
 * @internal
 */
export declare function getContext<T>(context: Context<T>, owner?: Owner | null): T;
/**
 * Low-level owner-targeted context write. The user-facing API is
 * `createContext` (in `solid-js`); its provider component wraps this
 * primitive. Exposed here for cross-package wiring.
 *
 * @throws `NoOwnerError` if there's no owner at the time of call.
 *
 * @internal
 */
export declare function setContext<T>(context: Context<T>, value?: T, owner?: Owner | null): void;
