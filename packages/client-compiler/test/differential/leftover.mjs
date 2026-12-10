// leftoverCount / leftoverReport: leftover is a NODE that should have gone
// away and did not. Count unique nodes, not link endpoints — the walker
// emits the same Link in both _deps and _subs directions, and counting those
// doubled one planted leftover.
//
// Honesty rule (this gate, broken twice in this file): a heuristic that did
// not run must not report 0. leftoverCount / leftoverReport return null +
// reason when a required snapshot is missing; each heuristic records
// armed/reason. 0 means the detector ran and found nothing, not that it
// turned itself off. Same rule as round 1's effectOrder.
//
// Definition (kept): a member of mustLeave that is still reachable from the
// live graph after. mustLeave is the exclusive teardown set: tagged leaving
// owner-subtrees plus their deps/subs that staySet cannot reach. extras
// (after − before) under a departing owner or with no known surviving owner,
// and unexpected new _firstChild, catch nodes that should not remain.
// leaveSet compares this run's before−after fingerprint to
// leave-set.json. The pin is a SET of structural keys (owner-tree path, or
// an incoming _deps/_signals edge from a pathed node) — not a
// per-kind histogram. A live leaver changes the key set and reds; a
// same-kind identity swap (leak one signal, extra-drop another) changes
// the key set and reds. Object identity is not a key: it does not survive
// a new Chrome process. Regeneration is write-leave-set.mjs; this file
// and gate.mjs never write leave-set.json. minDrop is a count-drop proxy
// that cannot see a 1-node leak; it is reported unarmed and does not
// contribute.
//
// disposed counts retired nodes still in the walk: DISPOSED, or REACTIVE_ZOMBIE
// (a parked previous frame, rc.15). The gate measures after flush, when every
// parked frame's commit has run, so a reachable zombie is a frame that never
// retired.
//
// leftoverCount(root, deps) without opts only sees retired-still-linked.
// leftoverCount(root, deps, { before, mustLeave, legitimateNew }) is the
// full detector. Passing mustLeave (including empty) makes kept required:
// empty mustLeave → leftover is null, not 0.
// No owner → null. 0 is a walked graph with no leftover nodes.
//
// liveNodeIds is Math.max(_nodeId count, walked nodes.size). It is not the
// Empty-emit floor — a graph with no _nodeId still returns nodes.size.
// The floor is _$cell( / site records.

const LEAVE_SET_MISMATCH = { __karstLeaveSetMismatch: true };

/** Owner-tree only. Do not follow _deps/_subs — those leak to the whole graph via shared parent signals. */
export const SUBTREE_WALK = {
  followSubs: false,
  followDeps: false,
  followOwners: true,
  followDevSignals: true,
};

export function ownerRoot(node) {
  let cur = node;
  while (cur && typeof cur === "object" && cur._parent) cur = cur._parent;
  return cur ?? node;
}

function disposedNodesFromWalk(result, F) {
  const leftoverNodes = new Set();
  const retired = F.DISPOSED | (F.ZOMBIE ?? 0);
  const consider = (node) => {
    if (node && typeof node._flags === "number" && node._flags & retired) {
      leftoverNodes.add(node);
    }
  };
  if (result.nodes) {
    for (const n of result.nodes) consider(n);
  }
  for (const link of result.links ?? []) {
    consider(link.sub);
    consider(link.dep);
  }
  return leftoverNodes;
}

function heuristic(armed, count, extra) {
  return armed ? { armed: true, count, ...extra } : { armed: false, count: 0, ...extra };
}

function unexpectedNewNode(node, before, mustLeave) {
  const seen = new Set();
  let current = node;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (mustLeave?.has(current)) return true;
    if (before.has(current)) return false;
    current = current._parent;
  }
  return true;
}

/**
 * Full leftover measurement. leftover is null when a required heuristic is
 * unarmed. heuristics always say whether each check ran.
 */
export function leftoverReport(root, deps, opts) {
  if (root == null || typeof root !== "object") {
    return {
      leftover: null,
      reason: "no-owner",
      beforeSize: 0,
      afterSize: 0,
      heuristics: {
        disposed: heuristic(false, 0, { reason: "no-owner" }),
        kept: heuristic(false, 0, {
          reason: "no-owner",
          mustLeaveSize: 0,
          beforeSize: 0,
          tightMustLeave: false,
        }),
        extras: heuristic(false, 0, { reason: "no-owner" }),
        newFirstChild: heuristic(false, 0, { reason: "no-owner" }),
        leaveSet: heuristic(false, 0, {
          reason: "no-owner",
          kind: "set",
          drop: null,
          kinds: null,
          keys: null,
        }),
        minDrop: {
          armed: false,
          reason: "proxy-not-definition",
          drop: null,
          minDrop: typeof opts?.minDrop === "number" ? opts.minDrop : null,
        },
      },
    };
  }
  const { walk, F } = deps;
  const boundary = opts?.boundary === true;
  const result = walk(
    [boundary ? root : ownerRoot(root)],
    boundary
      ? {
          followSubs: opts?.followSubs === true,
          followDeps: true,
          followOwners: true,
          followDevSignals: true,
        }
      : undefined,
  );
  const disposed = disposedNodesFromWalk(result, F);

  const beforeSize = opts?.before?.nodes?.size ?? 0;
  const afterSize = result.nodes?.size ?? 0;
  const mustLeaveProvided = opts != null && Object.prototype.hasOwnProperty.call(opts, "mustLeave");
  const mustLeave = opts?.mustLeave;
  const mustLeaveSize = mustLeave instanceof Set ? mustLeave.size : 0;
  const keptArmed = mustLeaveProvided && mustLeaveSize > 0;
  const tightMustLeave =
    mustLeaveSize > 0 && (beforeSize === 0 || mustLeaveSize < beforeSize * 0.5);

  const keptNodes = new Set();
  if (keptArmed) {
    for (const n of mustLeave) {
      if (result.nodes && result.nodes.has(n)) keptNodes.add(n);
    }
  }

  const extraNodes = new Set();
  const newChildNodes = new Set();
  const hasBefore = Boolean(opts && opts.before && opts.before.nodes);
  if (hasBefore) {
    const legitimate = opts.legitimateNew instanceof Set ? opts.legitimateNew : new Set();
    for (const n of result.nodes ?? []) {
      if (
        !opts.before.nodes.has(n) &&
        !legitimate.has(n) &&
        unexpectedNewNode(n, opts.before.nodes, mustLeave)
      )
        extraNodes.add(n);
    }
    const walked = boundary ? root : ownerRoot(root);
    for (let c = walked._firstChild; c; c = c._nextSibling) {
      if (!opts.before.nodes.has(c)) newChildNodes.add(c);
    }
  }

  const leftoverNodes = new Set();
  for (const n of disposed) leftoverNodes.add(n);
  for (const n of keptNodes) leftoverNodes.add(n);
  for (const n of extraNodes) leftoverNodes.add(n);
  for (const n of newChildNodes) leftoverNodes.add(n);

  const expectedProvided =
    opts != null && Object.prototype.hasOwnProperty.call(opts, "expectedLeave");
  const actualLeave = hasBefore
    ? leaveFingerprint(opts.before.nodes, result.nodes, opts.before.paths)
    : { drop: null, kinds: null, keys: null };
  let leaveSetArmed = false;
  let leaveSetCount = 0;
  let leaveSetReason;
  let leaveSetMismatch = null;
  if (expectedProvided) {
    if (opts.expectedLeave == null || typeof opts.expectedLeave.drop !== "number") {
      leaveSetReason = "expectedLeave-missing";
    } else if (!Array.isArray(opts.expectedLeave.keys)) {
      // A drop+kinds pin is a histogram. That cannot see a same-kind swap.
      leaveSetReason = "expectedLeave-not-a-set";
    } else {
      leaveSetArmed = true;
      leaveSetCount = leaveSetEqual(actualLeave, opts.expectedLeave) ? 0 : 1;
      if (leaveSetCount > 0) leaveSetMismatch = leaveSetDiff(actualLeave, opts.expectedLeave);
    }
  } else {
    leaveSetReason = "expectedLeave-not-provided";
  }
  if (leaveSetArmed && leaveSetCount > 0) leftoverNodes.add(LEAVE_SET_MISMATCH);

  let leftover;
  let reason = null;
  if (mustLeaveProvided && !keptArmed) {
    leftover = null;
    reason = "mustLeave-empty";
  } else if (expectedProvided && !leaveSetArmed) {
    leftover = null;
    reason = leaveSetReason;
  } else {
    leftover = leftoverNodes.size;
  }

  const drop = beforeSize > 0 ? beforeSize - afterSize : null;
  return {
    leftover,
    reason,
    beforeSize,
    afterSize,
    heuristics: {
      disposed: heuristic(true, disposed.size),
      kept: keptArmed
        ? heuristic(true, keptNodes.size, { mustLeaveSize, beforeSize, tightMustLeave })
        : heuristic(false, 0, {
            reason: mustLeaveProvided ? "mustLeave-empty" : "mustLeave-not-provided",
            mustLeaveSize,
            beforeSize,
            tightMustLeave,
          }),
      extras: hasBefore
        ? heuristic(true, extraNodes.size)
        : heuristic(false, 0, { reason: "no-before" }),
      newFirstChild: hasBefore
        ? heuristic(true, newChildNodes.size)
        : heuristic(false, 0, { reason: "no-before" }),
      leaveSet: leaveSetArmed
        ? heuristic(true, leaveSetCount, {
            kind: "set",
            drop: actualLeave.drop,
            kinds: actualLeave.kinds,
            keys: actualLeave.keys,
            unpathed: actualLeave.unpathed ?? 0,
            ...(leaveSetMismatch
              ? {
                  expected: {
                    drop: opts.expectedLeave.drop,
                    kinds: opts.expectedLeave.kinds ?? {},
                    keys: [...opts.expectedLeave.keys],
                  },
                  added: leaveSetMismatch.added,
                  removed: leaveSetMismatch.removed,
                }
              : {}),
          })
        : heuristic(false, 0, {
            reason: leaveSetReason,
            kind: "set",
            drop: actualLeave.drop,
            kinds: actualLeave.kinds,
            keys: actualLeave.keys,
            unpathed: actualLeave.unpathed ?? 0,
          }),
      minDrop: {
        armed: false,
        reason: "proxy-not-definition",
        drop,
        minDrop: typeof opts?.minDrop === "number" ? opts.minDrop : null,
      },
    },
  };
}

export function leftoverCount(root, deps, opts) {
  return leftoverReport(root, deps, opts).leftover;
}

export function nodeKind(n) {
  if (n == null || typeof n !== "object") return "?";
  if (n._root === true) return "root";
  if (typeof n._type === "number") {
    return ["pure", "render-effect", "user-effect", "tracked-effect"][n._type] ?? "effect";
  }
  if (typeof n._fn === "function") return "computed";
  if ("_subs" in n) return "signal";
  if ("_firstChild" in n) return "owner";
  return "?";
}

function siblingIndex(node) {
  const parent = node && typeof node === "object" ? node._parent : null;
  if (parent == null || typeof parent !== "object") return null;
  let i = 0;
  for (let c = parent._firstChild; c; c = c._nextSibling, i += 1) {
    if (c === node) return i;
  }
  return null;
}

function ownerTreePath(node, boundary, boundaryPath) {
  const parts = [];
  let cur = node;
  const seen = new Set();
  while (cur && typeof cur === "object") {
    if (seen.has(cur)) {
      parts.push("cycle");
      break;
    }
    seen.add(cur);
    if (cur === boundary) {
      parts.push(boundaryPath ?? nodeKind(cur));
      break;
    }
    const parent = cur._parent;
    if (parent == null || typeof parent !== "object") {
      parts.push(nodeKind(cur));
      break;
    }
    const idx = siblingIndex(cur);
    parts.push(idx == null ? `${nodeKind(cur)}@?` : `${nodeKind(cur)}@${idx}`);
    cur = parent;
  }
  return parts.reverse().join("/");
}

function outgoingEdges(from) {
  const edges = [];
  if (Array.isArray(from._signals)) {
    from._signals.forEach((s, idx) => {
      if (s && typeof s === "object") edges.push([s, `_signals[${idx}]`]);
    });
  }
  if (from._deps !== undefined) {
    let i = 0;
    for (let d = from._deps; d; d = d._nextDep, i += 1) {
      if (d && d._dep && typeof d._dep === "object") edges.push([d._dep, `_deps[${i}]`]);
    }
  }
  return edges;
}

/**
 * Per-node structural key. Owner-tree nodes (have `_parent`, or are `_parent`
 * of another walked node, or `_root`) get `kind` + sibling index on the
 * owner path. Parentless signals get the lex-smallest incoming `_deps` /
 * `_signals` edge from an already-pathed node. Object identity
 * is never part of the key.
 */
export function structuralPaths(nodes, options) {
  const set = nodes instanceof Set ? nodes : new Set();
  const boundary = options?.boundary;
  const boundaryPath = options?.boundaryPath;
  const anchor = options?.anchor;
  const paths = new Map();
  const parents = new Set();
  for (const n of set) {
    if (n && typeof n === "object" && n._parent != null) parents.add(n._parent);
  }
  for (const n of set) {
    if (n == null || typeof n !== "object") continue;
    if (n._parent != null || n._root === true || parents.has(n)) {
      paths.set(n, n === anchor ? "measurement-root" : ownerTreePath(n, boundary, boundaryPath));
    }
  }
  let progressed = true;
  while (progressed) {
    progressed = false;
    const candidates = new Map();
    for (const from of set) {
      const fromPath = paths.get(from);
      if (fromPath == null) continue;
      for (const [to, edge] of outgoingEdges(from)) {
        if (!set.has(to) || paths.has(to)) continue;
        const list = candidates.get(to) ?? [];
        list.push(`${fromPath}/${edge}:${nodeKind(to)}`);
        candidates.set(to, list);
      }
    }
    for (const [n, list] of candidates) {
      list.sort();
      paths.set(n, list[0]);
      progressed = true;
    }
  }
  const unpathedByKind = {};
  for (const n of set) {
    if (paths.has(n)) continue;
    const k = nodeKind(n);
    const i = unpathedByKind[k] ?? 0;
    unpathedByKind[k] = i + 1;
    paths.set(n, `unpathed:${k}#${i}`);
  }
  const seen = new Map();
  const unique = new Map();
  const ordered = [];
  const orderedSet = new Set();
  if (options?.collisionNodes instanceof Set) {
    for (const n of options.collisionNodes) {
      if (paths.has(n)) {
        ordered.push(n);
        orderedSet.add(n);
      }
    }
  }
  for (const n of paths.keys()) {
    if (!orderedSet.has(n)) ordered.push(n);
  }
  for (const n of ordered) {
    const p = paths.get(n);
    const c = seen.get(p) ?? 0;
    seen.set(p, c + 1);
    unique.set(n, c === 0 ? p : `${p}#${c}`);
  }
  return unique;
}

function fingerprintKeys(fp) {
  return [...(fp?.keys ?? [])].map(String).sort();
}

export function leaveSetDiff(actual, expected) {
  const aKeys = fingerprintKeys(actual);
  const eKeys = fingerprintKeys(expected);
  const aSet = new Set(aKeys);
  const eSet = new Set(eKeys);
  return {
    drop: { actual: actual?.drop ?? null, expected: expected?.drop ?? null },
    kinds: { actual: actual?.kinds ?? null, expected: expected?.kinds ?? null },
    added: aKeys.filter((k) => !eSet.has(k)),
    removed: eKeys.filter((k) => !aSet.has(k)),
  };
}

export function leaveFingerprint(beforeNodes, afterNodes, pathsIn) {
  const kinds = {};
  const keys = [];
  let drop = 0;
  let unpathed = 0;
  if (!(beforeNodes instanceof Set)) return { drop: 0, kinds, keys, unpathed: 0 };
  // Paths must be taken at before-time. After teardown `_deps` / `_firstChild`
  // no longer describe the leavers; recomputing here yields unpathed:signal#N.
  const paths = pathsIn instanceof Map ? pathsIn : structuralPaths(beforeNodes);
  for (const n of beforeNodes) {
    if (afterNodes instanceof Set && afterNodes.has(n)) continue;
    drop += 1;
    const k = nodeKind(n);
    kinds[k] = (kinds[k] ?? 0) + 1;
    const p = paths.get(n) ?? `unpathed:${k}#?`;
    if (p.startsWith("unpathed:")) unpathed += 1;
    keys.push(p);
  }
  keys.sort();
  return { drop, kinds, keys, unpathed };
}

export function leaveSetEqual(a, b) {
  if (a == null || b == null) return false;
  if (a.drop !== b.drop) return false;
  const ak = a.kinds ?? {};
  const bk = b.kinds ?? {};
  const kindKeys = new Set([...Object.keys(ak), ...Object.keys(bk)]);
  for (const k of kindKeys) {
    if ((ak[k] ?? 0) !== (bk[k] ?? 0)) return false;
  }
  const aKeys = fingerprintKeys(a);
  const bKeys = fingerprintKeys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    if (aKeys[i] !== bKeys[i]) return false;
  }
  if ((a.drop ?? 0) > 0 && aKeys.length !== a.drop) return false;
  if ((b.drop ?? 0) > 0 && bKeys.length !== b.drop) return false;
  return true;
}

/** Full reactive graph from the owner root. Used for `before` / after reachability. */
export function snapshotGraph(root, deps, options) {
  if (root == null || typeof root !== "object") return null;
  const boundary = options?.boundary === true;
  return new Set(
    deps.walk(
      [boundary ? root : ownerRoot(root)],
      boundary
        ? {
            followSubs: options?.followSubs === true,
            followDeps: true,
            followOwners: true,
            followDevSignals: true,
          }
        : undefined,
    ).nodes,
  );
}

/**
 * Owner subtree of `root` itself — not ownerRoot(root). Used for mustLeave.
 * followDeps/followSubs are off so a shared parent signal cannot pull in the
 * rest of the tree (that is how a Show-branch snapshot used to equal `before`).
 */
export function snapshotSubtree(root, deps) {
  if (root == null || typeof root !== "object") return null;
  return new Set(deps.walk([root], SUBTREE_WALK).nodes);
}

/**
 * Nodes the rest of the graph can still reach without entering `walls`.
 * `reusedOwners` stay (the Show insert effect is reused for the fallback) but
 * their current owner-children are not followed — that is what
 * dropAncestorOwners was protecting, and this walk keeps that protection.
 * Deps are followed so shared parent signals stay; subs are not, or a shared
 * signal would pull every leaving subscriber into stay.
 */
export function staySet(survivingRoots, opts) {
  const reused = new Set(opts?.reusedOwners ?? []);
  const walls = opts?.walls instanceof Set ? opts.walls : new Set(opts?.walls ?? []);
  const stay = new Set();
  const stack = [];
  const push = (n) => {
    if (n == null || typeof n !== "object") return;
    if (stay.has(n)) return;
    if (walls.has(n) && !reused.has(n)) return;
    stay.add(n);
    stack.push(n);
  };
  for (const r of survivingRoots ?? []) push(r);
  for (const r of reused) push(r);
  while (stack.length) {
    const n = stack.pop();
    if (!reused.has(n) && "_firstChild" in n) {
      for (let c = n._firstChild; c; c = c._nextSibling) push(c);
    }
    if (n._deps !== undefined) {
      for (let d = n._deps; d; d = d._nextDep) push(d._dep);
    }
    // Do not follow _signals: that list on a reused Show insert or a
    // still-live For list-insert mixes leavers with survivors. Survivors are
    // reached via _deps of the owner-tree that stays.
  }
  return stay;
}

/**
 * mustLeave for a teardown: the leaving owners' subtrees plus the exclusive
 * reactive neighborhood (deps/subs that are not in stay).
 *
 * `before − after` cannot be the expectation — a leak shrinks that set on the
 * run that should go red. A pin of identities does not survive a new Chrome
 * process. This set is computed at before-time from structure.
 *
 * We do not use `before − stay` as mustLeave: that would include the
 * ancestor-exclusive owner-children dropAncestorOwners exists to exclude
 * (they leave DISPOSED; `disposed` is their backstop). The live class this
 * walk adds is the hole: snapshotGraph identities the owner-subtree
 * snapshot never named.
 */
export function exclusiveLeave(before, opts, deps) {
  const seeds = new Set();
  for (const o of opts?.leavingOwners ?? []) {
    const sub = snapshotSubtree(o, deps);
    if (sub) for (const n of sub) seeds.add(n);
  }
  if (seeds.size === 0) return new Set();

  const stay = staySet(opts?.survivingRoots, {
    reusedOwners: opts?.reusedOwners,
    walls: seeds,
    deps,
  });

  const mustLeave = new Set(seeds);
  const seen = new Set(seeds);
  const stack = [...seeds];
  const consider = (x) => {
    if (x == null || typeof x !== "object") return;
    if (seen.has(x)) return;
    seen.add(x);
    if (stay.has(x)) return;
    if (before instanceof Set && !before.has(x)) return;
    mustLeave.add(x);
    stack.push(x);
  };
  while (stack.length) {
    const n = stack.pop();
    if (n._deps !== undefined) {
      for (let d = n._deps; d; d = d._nextDep) consider(d._dep);
    }
    if (n._subs !== undefined) {
      for (let s = n._subs; s; s = s._nextSub) consider(s._sub);
    }
    if (Array.isArray(n._signals)) for (const s of n._signals) consider(s);
    if ("_firstChild" in n) {
      for (let c = n._firstChild; c; c = c._nextSibling) consider(c);
    }
  }

  // A per-row item signal (mapArray `signal()`, map.ts) is not an owner and
  // belongs to no owner-subtree; a leaving row reaches it only when one of
  // the row's nodes still reads it. Harvest the leaving owners' parents' (and
  // the reused Show insert's) deps and DEV `_signals` when stay cannot see
  // them.
  const extra = new Set(opts?.reusedOwners ?? []);
  const reused = extra;
  const roots = new Set(opts?.survivingRoots ?? []);
  for (const o of opts?.leavingOwners ?? []) {
    let p = o && typeof o === "object" ? o._parent : null;
    while (p && typeof p === "object") {
      extra.add(p);
      if (reused.has(p) || roots.has(p) || ownerRoot(p) === p) break;
      p = p._parent;
    }
  }
  const take = (x) => {
    if (x == null || typeof x !== "object") return;
    if (stay.has(x)) return;
    if (before instanceof Set && !before.has(x)) return;
    mustLeave.add(x);
  };
  for (const o of extra) {
    if (Array.isArray(o._signals)) for (const s of o._signals) take(s);
    if (o._deps !== undefined) {
      for (let d = o._deps; d; d = d._nextDep) take(d._dep);
    }
  }
  return mustLeave;
}

/** @deprecated use snapshotGraph (before) or snapshotSubtree (mustLeave) */
export function snapshotNodes(root, deps) {
  return snapshotGraph(root, deps);
}

export function liveNodeIds(root, deps, options) {
  if (root == null || typeof root !== "object") return null;
  const { walk } = deps;
  const result = walk(
    [options?.boundary === true ? root : ownerRoot(root)],
    options?.boundary === true
      ? { followSubs: false, followDeps: true, followOwners: true, followDevSignals: true }
      : undefined,
  );
  let withId = 0;
  for (const node of result.nodes) {
    if (node && typeof node._nodeId === "number") withId += 1;
  }
  // Not the empty-emit floor. A walk with no _nodeId still returns nodes.size.
  return Math.max(withId, result.nodes.size);
}

export function liveLinkCount(root, deps, options) {
  if (root == null || typeof root !== "object") return null;
  return deps.walk(
    [options?.boundary === true ? root : ownerRoot(root)],
    options?.boundary === true
      ? { followSubs: false, followDeps: true, followOwners: true, followDevSignals: true }
      : undefined,
  ).links.length;
}
