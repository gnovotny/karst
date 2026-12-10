export { seedUnobservedStore, type StoreSeed } from "../store/thin.js";
export { isPermanentReactiveHalt } from "../wiring/cap.js";
export { pullSlotNode } from "./slot-node.js";
declare module "./types.js" {
    interface RawSignal<T> {
        _nodeId: number;
    }
}
export declare function nextNodeId(): number;
export declare function nodeIdCount(): number;
export declare function resetNodeIds(): void;
/**
 * True while Solid's public `latest(fn)` is evaluating `fn`. Solid opens one verdict window for
 * `latest` and `isPending` and clears it for a memo the window pulls; verdict.ts publishes its
 * `latest`-only flag through `GlobalQueue._latestActive` because importing verdict.ts here would
 * install the verdict layer in every bundle that loads this module.
 */
export declare function isLatestReadActive(): boolean;
/** Authored persistent cell (`CellKey` payload). */
export type AuthoredCellIdentity = `cell:${string}`;
/** Authored slot or site. */
export type AuthoredSiteIdentity = `site:${string}`;
/** Framework-internal structural node under the nearest bound authored owner. */
export type FrameworkIdentity = `fw:${string}`;
/** String-only reactive identity. Raw `_nodeId` is never a member. */
export type ReactiveIdentity = AuthoredCellIdentity | AuthoredSiteIdentity | FrameworkIdentity;
export declare function cellIdentity(key: string): AuthoredCellIdentity;
export declare function siteIdentity(id: string): AuthoredSiteIdentity;
export declare function isAuthoredCell(id: string): id is AuthoredCellIdentity;
export declare function isAuthoredSite(id: string): id is AuthoredSiteIdentity;
export declare function isFrameworkIdentity(id: string): id is FrameworkIdentity;
/**
 * Karst: set the value of a signal nobody has read yet. Legal only for a
 * plain signal with no subscriber and no staged value, so there is nothing to notify and no
 * scheduler work. The public setter cannot do this: inside an owner it refuses owned-scope writes,
 * and elsewhere it stages and schedules. Returns false, changing nothing, when the node is not in
 * that state.
 */
export declare function seedUnobservedSignal(target: unknown, value: unknown): boolean;
/** Accessor (or refreshable store) → underlying reactive node. */
export declare function nodeForAccessor(value: unknown): object | undefined;
/** Bind authored or site identity to a node or accessor. Multiple sessions may use one identity. */
export declare function bindIdentity(target: unknown, identity: ReactiveIdentity): void;
export declare function unbindIdentity(target: unknown): void;
/** Terminal executor retirement. Ordinary migration/rekey continues to use `unbindIdentity`. */
export declare function retireIdentity(target: unknown): void;
/** Bound identity, else a deterministic framework structural identity. */
export declare function identityOf(target: unknown): ReactiveIdentity | undefined;
/** Bound authored identity only; never mints a framework structural identity. */
export declare function authoredIdentityOf(target: unknown): ReactiveIdentity | undefined;
/** Lookup by private numeric locator. Never returns the locator as identity. */
export declare function identityAt(locator: number): ReactiveIdentity | undefined;
