// packages/solid-kernel/signals/src/core/instrument.ts — Karst-authored. Node identity for the fork.
// A private monotonic id per reactive node. NOT inheritId (that consumes a _childCount slot and breaks hydration).
// Nothing in stages 1–4 reads _nodeId; nodeIdCount() exists so a differential probe can prove the allocator ran.
// The field is declared by augmentation so the vendored types.ts stays untouched.
//
// `isLatestReadActive` reads Solid's verdict-window dispatch (`verdict`, core.ts) without wrapping
// Solid's `latest`. The live binding is read only when the
// probe runs, so the core ↔ instrument cycle does not touch TDZ.
//
// `_nodeId` is a private locator only. Authored correspondence lives on the
// string `ReactiveIdentity` map below. This module is the `solid-js/instrument` subpath — executor
// plumbing, not an authored-library export.
import { $REFRESH, CONFIG_HAS_SNAPSHOT, NOT_PENDING, NO_SNAPSHOT } from "./constants.js";
import { verdict } from "./core.js";
import { GlobalQueue } from "./scheduler.js";
import { wiring } from "../wiring/slot.js";
export { seedUnobservedStore, type StoreSeed } from "../store/thin.js";

export { isPermanentReactiveHalt } from "../wiring/cap.js";
export { pullSlotNode } from "./slot-node.js";

declare module "./types.js" {
  interface RawSignal<T> { _nodeId: number; }
}

let next = 0;
let identityEpoch = 0;
export function nextNodeId(): number { return ++next; }
export function nodeIdCount(): number { return next; }
export function resetNodeIds(): void {
  next = 0;
  identityEpoch++;
  byNode = new WeakMap();
  retired = new WeakSet();
  byLocator.clear();
  extraOrdinal = new WeakMap();
  extraCount.clear();
}

/**
 * True while Solid's public `latest(fn)` is evaluating `fn`. Solid opens one verdict window for
 * `latest` and `isPending` and clears it for a memo the window pulls; verdict.ts publishes its
 * `latest`-only flag through `GlobalQueue._latestActive` because importing verdict.ts here would
 * install the verdict layer in every bundle that loads this module.
 */
export function isLatestReadActive(): boolean {
  return verdict !== null && GlobalQueue._latestActive!();
}

/** Authored persistent cell (`CellKey` payload). */
export type AuthoredCellIdentity = `cell:${string}`;
/** Authored slot or site. */
export type AuthoredSiteIdentity = `site:${string}`;
/** Framework-internal structural node under the nearest bound authored owner. */
export type FrameworkIdentity = `fw:${string}`;
/** String-only reactive identity. Raw `_nodeId` is never a member. */
export type ReactiveIdentity = AuthoredCellIdentity | AuthoredSiteIdentity | FrameworkIdentity;

export function cellIdentity(key: string): AuthoredCellIdentity {
  return `cell:${key}`;
}
export function siteIdentity(id: string): AuthoredSiteIdentity {
  return `site:${id}`;
}
export function isAuthoredCell(id: string): id is AuthoredCellIdentity {
  return id.startsWith("cell:");
}
export function isAuthoredSite(id: string): id is AuthoredSiteIdentity {
  return id.startsWith("site:");
}
export function isFrameworkIdentity(id: string): id is FrameworkIdentity {
  return id.startsWith("fw:");
}

type NodeLike = {
  _nodeId?: unknown;
  _parent?: NodeLike | null;
  _parentComputed?: NodeLike | null;
  /** A store slot node's target; a projection's targets name the projection node (`fam.node`). */
  _host?: { readonly fam?: { readonly node?: NodeLike | null } | null } | null;
  _firstChild?: NodeLike | null;
  _nextSibling?: NodeLike | null;
  _fn?: unknown;
  _effectFn?: unknown;
  _root?: unknown;
};

let byNode = new WeakMap<object, ReactiveIdentity>();
const byLocator = new Map<number, ReactiveIdentity>();
const epochByNode = new WeakMap<object, number>();
let retired = new WeakSet<object>();
let extraOrdinal = new WeakMap<object, number>();
const extraCount = new Map<string, number>();

function locatorOf(node: object): number | undefined {
  const id = (node as NodeLike)._nodeId;
  return typeof id === "number" ? id : undefined;
}

function isNode(value: object): boolean {
  const n = value as NodeLike;
  return typeof n._nodeId === "number" || n._root === true;
}

function resolveNode(value: unknown): object | undefined {
  if (value != null && (typeof value === "object" || typeof value === "function") && isNode(value as object)) {
    return value as object;
  }
  return nodeForAccessor(value);
}

/**
 * Karst: set the value of a signal nobody has read yet. Legal only for a
 * plain signal with no subscriber and no staged value, so there is nothing to notify and no
 * scheduler work. The public setter cannot do this: inside an owner it refuses owned-scope writes,
 * and elsewhere it stages and schedules. Returns false, changing nothing, when the node is not in
 * that state.
 */
export function seedUnobservedSignal(target: unknown, value: unknown): boolean {
  const node = nodeForAccessor(target) as
    | { _fn?: unknown; _subs: unknown; _pendingValue: unknown; _value: unknown; _config: number;
        _x: { _snapshotValue?: unknown } | null }
    | undefined;
  if (node === undefined || node._fn !== undefined) return false;
  if (node._subs !== null || node._pendingValue !== NOT_PENDING) return false;
  node._value = value;
  if (node._config & CONFIG_HAS_SNAPSHOT && node._x !== null)
    node._x._snapshotValue = value === undefined ? NO_SNAPSHOT : value;
  return true;
}

/** Accessor (or refreshable store) → underlying reactive node. */
export function nodeForAccessor(value: unknown): object | undefined {
  if (value == null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  const node = (value as { [$REFRESH]?: unknown })[$REFRESH];
  if (node != null && typeof node === "object") return node;
  return undefined;
}

function cacheIdentity(node: object, identity: ReactiveIdentity): ReactiveIdentity {
  byNode.set(node, identity);
  retired.delete(node);
  epochByNode.set(node, identityEpoch);
  const loc = locatorOf(node);
  if (loc !== undefined) byLocator.set(loc, identity);
  return identity;
}

function unbindNode(node: object): void {
  byNode.delete(node);
  retired.add(node);
  const loc = locatorOf(node);
  if (loc !== undefined) byLocator.delete(loc);
}

/** Bind authored or site identity to a node or accessor. Multiple sessions may use one identity. */
export function bindIdentity(target: unknown, identity: ReactiveIdentity): void {
  const node = resolveNode(target);
  if (!node) throw new TypeError("bindIdentity requires a reactive node or accessor");
  const seenEpoch = epochByNode.get(node);
  if (seenEpoch !== undefined && seenEpoch !== identityEpoch) {
    throw new Error("bindIdentity cannot bind a node from a reset locator epoch");
  }
  cacheIdentity(node, identity);
}

export function unbindIdentity(target: unknown): void {
  const node = resolveNode(target);
  if (!node) return;
  unbindNode(node);
}

/** Terminal executor retirement. Ordinary migration/rekey continues to use `unbindIdentity`. */
export function retireIdentity(target: unknown): void {
  const node = resolveNode(target);
  if (!node) return;
  const identity = byNode.get(node);
  if (identity !== undefined) wiring?._executorRetire(identity);
  unbindNode(node);
}

function activeNodeOf(target: unknown): object | undefined {
  const node = resolveNode(target);
  if (!node) return undefined;
  const seenEpoch = epochByNode.get(node);
  if (seenEpoch !== undefined && seenEpoch !== identityEpoch) return undefined;
  if (retired.has(node)) return undefined;
  return node;
}

/** Bound identity, else a deterministic framework structural identity. */
export function identityOf(target: unknown): ReactiveIdentity | undefined {
  const node = activeNodeOf(target);
  if (!node) return undefined;
  return byNode.get(node) ?? cacheIdentity(node, structuralIdentity(node));
}

/** Bound authored identity only; never mints a framework structural identity. */
export function authoredIdentityOf(target: unknown): ReactiveIdentity | undefined {
  const node = activeNodeOf(target);
  if (!node) return undefined;
  const identity = byNode.get(node);
  return identity !== undefined && !isFrameworkIdentity(identity) ? identity : undefined;
}

/** Lookup by private numeric locator. Never returns the locator as identity. */
export function identityAt(locator: number): ReactiveIdentity | undefined {
  return byLocator.get(locator);
}

/**
 * The node's owner: its `_parent`, a root's computational parent, or for a projection's store
 * leaf the projection node (rc.15 slot nodes keep no owner link; the family names its node).
 */
function parentOf(node: NodeLike): NodeLike | undefined {
  return node._parent ?? node._host?.fam?.node ?? node._parentComputed ?? undefined;
}

function boundOf(node: object): ReactiveIdentity | undefined {
  return byNode.get(node);
}

function nearestAuthoredOwner(node: NodeLike): { node: object; id: ReactiveIdentity } | undefined {
  let o: NodeLike | undefined = parentOf(node);
  while (o) {
    const id = boundOf(o);
    if (id && (id.startsWith("cell:") || id.startsWith("site:"))) return { node: o, id };
    o = parentOf(o);
  }
  return undefined;
}

function nodeClass(node: NodeLike): string {
  if (node._effectFn != null) return "effect";
  if (typeof node._fn === "function") return "memo";
  if (node._root === true) return "root";
  return "signal";
}

function structuralIdentity(node: object): FrameworkIdentity {
  const like = node as NodeLike;
  const cls = nodeClass(like);
  const owner = nearestAuthoredOwner(like);
  const ownerId = owner?.id ?? "";
  let ordinal = extraOrdinal.get(node);
  if (ordinal === undefined) {
    const key = `${ownerId}:${cls}`;
    const nextOrd = (extraCount.get(key) ?? 0) + 1;
    extraCount.set(key, nextOrd);
    extraOrdinal.set(node, nextOrd);
    ordinal = nextOrd;
  }
  return ownerId ? `fw:${ownerId}~${cls}#${ordinal}` : `fw:~${cls}#${ordinal}`;
}
