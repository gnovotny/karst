// packages/solid-kernel/signals/src/wiring/walker.ts — Karst-authored. Post-flush graph walker.
import { identityOf } from "../core/instrument.js";
import type { Edge } from "./journal.js";

type LinkLike = {
  _dep: NodeLike;
  _sub: NodeLike;
  _nextDep: LinkLike | null;
  _nextSub: LinkLike | null;
};

type NodeLike = {
  _nodeId?: number;
  _firstChild?: NodeLike | null;
  _nextSibling?: NodeLike | null;
  /** A re-run's parked previous frame (`_x._pendingFirstChild`), until its commit. */
  _x?: { _pendingFirstChild?: NodeLike | null } | null;
  _deps?: LinkLike | null;
  _subs?: LinkLike | null;
  /** DEV only: the signals an owner created. */
  _signals?: NodeLike[];
};

export function walk(
  roots: unknown[],
  opts: {
    followSubs?: boolean;
    followDeps?: boolean;
    followOwners?: boolean;
    followPending?: boolean;
    followDevSignals?: boolean;
  } = {}
): { edges: Edge[]; nodes: unknown[] } {
  const {
    followSubs = true,
    followDeps = true,
    followOwners = true,
    followPending = false,
    followDevSignals = true
  } = opts;

  const nodes = new Set<NodeLike>();
  const edgeKeys = new Set<string>();
  const edges: Edge[] = [];
  const stack: NodeLike[] = [];
  const seen = new Set<NodeLike>();

  const push = (n: NodeLike | null | undefined) => {
    if (n == null || typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    nodes.add(n);
    stack.push(n);
  };

  for (const r of roots) push(r as NodeLike);

  const addEdge = (consumer: NodeLike, producer: NodeLike, ordinal: number) => {
    const c = identityOf(consumer);
    const p = identityOf(producer);
    if (c === undefined || p === undefined) return;
    const key = `${c}->${p}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ consumer: c, producer: p, ordinal });
  };

  while (stack.length) {
    const n = stack.pop()!;
    if (followOwners && "_firstChild" in n) {
      for (let c: NodeLike | null | undefined = n._firstChild; c; c = c._nextSibling) push(c);
    }
    if (followPending && n._x?._pendingFirstChild) {
      for (let c: NodeLike | null | undefined = n._x._pendingFirstChild; c; c = c._nextSibling) push(c);
    }
    if (followDeps && n._deps !== undefined) {
      let ordinal = 0;
      for (let d = n._deps; d; d = d._nextDep) {
        push(d._dep);
        addEdge(d._sub ?? n, d._dep, ordinal++);
      }
    }
    if (followSubs && n._subs !== undefined) {
      for (let s = n._subs; s; s = s._nextSub) {
        push(s._sub);
        addEdge(s._sub, s._dep, 0);
      }
    }
    // rc.15 has no projection child chain and no isPending/latest companion nodes: a store leaf
    // and a verdict window's reads are reached through `_deps`/`_subs` like any other node.
    if (followDevSignals && Array.isArray(n._signals)) for (const s of n._signals) push(s);
  }

  return { edges, nodes: [...nodes] };
}
