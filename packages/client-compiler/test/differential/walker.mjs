// INHERITED PROBE — copied 2026-08-15 from the 2026-08-14 session scratchpad `solid-graph-walk/walker.mjs`.
// Graph-walk evidence: a post-flush walker enumerates the dependency graph exactly in the quiescent regime.
// Loaded by drive.mjs as the differential gate's post-flush graph audit. Comments write NUL bytes as `\x00`
// (scripts/lint-source-bytes.mjs refuses raw control bytes). Ported to the rc.15 graph fields.

// Enumerate the Solid 2.0 reactive dependency graph (kernel fork on rc.15) by
// walking its private heap structures from a set of roots.
//
// Structures walked (packages/solid-kernel/signals/src/core/types.ts):
//   Owner    : _firstChild / _nextSibling (live frame)
//   Owner    : _x._pendingFirstChild / _nextSibling (parked previous frame:
//              REACTIVE_ZOMBIE, still reacting until the owner's commit)
//   Computed : _deps  -> Link{_dep,_sub,_nextDep,_prevSub,_nextSub,_gen}
//   Signal   : _subs  -> same Link objects, chained by _nextSub
//   Owner    : _signals (DEV only, from registerGraph)
//
// rc.15 has no other graph edge. Projection/store leaves carry no back-pointer
// to their firewall computed (store/projection.ts header), and isPending() /
// latest() open a verdict window instead of creating companion nodes
// (core/verdict.ts); both are reached only through _deps / _subs. Boundary
// objects (boundaries.ts) hang off _context and are not graph nodes.

export const F = {
  CHECK: 1 << 0,
  DIRTY: 1 << 1,
  RECOMPUTING_DEPS: 1 << 2,
  IN_HEAP: 1 << 3,
  IN_HEAP_HEIGHT: 1 << 4,
  ZOMBIE: 1 << 5,
  DISPOSED: 1 << 6,
  JOINED: 1 << 7,
  SNAPSHOT_STALE: 1 << 8,
  LAZY: 1 << 9,
  MANUAL_WRITE: 1 << 10,
  FRAME_READ: 1 << 11,
  MISSED_WAKE: 1 << 12,
  REASK: 1 << 13,
};

export function flagNames(flags) {
  const out = [];
  for (const k of Object.keys(F)) if (flags & F[k]) out.push(k);
  return out.length ? out.join("|") : "NONE";
}

export function kindOf(n) {
  if (n == null || typeof n !== "object") return "?";
  if (n._root === true) return "root";
  if (typeof n._type === "number")
    return ["pure", "render-effect", "user-effect", "tracked-effect"][n._type] ?? "effect";
  if (typeof n._fn === "function") return "computed";
  if ("_subs" in n) return "signal";
  if ("_firstChild" in n) return "owner";
  return "?";
}

// A registry mapping node objects -> stable names we control.
export class Registry {
  constructor() {
    this.names = new Map();
    this.counters = new Map();
  }
  set(node, name) {
    this.names.set(node, name);
    return node;
  }
  name(node) {
    const hit = this.names.get(node);
    if (hit) return hit;
    const k = kindOf(node);
    let c = this.counters.get(k) ?? 0;
    this.counters.set(k, c + 1);
    const auto = `<anon:${k}#${c}${node && node._name ? ":" + node._name : ""}${
      node && node.id != null ? ":id=" + node.id : ""
    }>`;
    this.names.set(node, auto);
    return auto;
  }
}

/**
 * Walk the reactive graph.
 *
 * @param roots array of Owner / Root / Computed / Signal objects to seed from
 * @param opts.followSubs   follow dep._subs (observer direction). default true
 * @param opts.followDeps   follow sub._deps (source direction).   default true
 * @param opts.followOwners follow owner _firstChild chains.       default true
 * @param opts.followPending follow _x._pendingFirstChild (parked frame). default followOwners
 * @param opts.followDevSignals follow DEV `_signals` arrays.      default true
 */
export function walk(roots, opts = {}) {
  const {
    followSubs = true,
    followDeps = true,
    followOwners = true,
    followPending = followOwners,
    followDevSignals = true,
  } = opts;

  const nodes = new Set();
  const depEdges = new Set(); // "dep\x00sub" discovered by walking _deps
  const subEdges = new Set(); // "dep\x00sub" discovered by walking _subs
  const links = []; // raw Link records, for _gen inspection
  const stack = [];
  const seen = new Set();

  const push = (n) => {
    if (n == null || typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    nodes.add(n);
    stack.push(n);
  };

  for (const r of roots) push(r);

  while (stack.length) {
    const n = stack.pop();

    if (followOwners && "_firstChild" in n) {
      for (let c = n._firstChild; c; c = c._nextSibling) push(c);
    }
    if (followPending && n._x != null && n._x._pendingFirstChild) {
      for (let c = n._x._pendingFirstChild; c; c = c._nextSibling) push(c);
    }
    if (followDeps && n._deps !== undefined) {
      for (let d = n._deps; d; d = d._nextDep) {
        push(d._dep);
        depEdges.add([d._dep, d._sub]);
        links.push({ link: d, dir: "dep", dep: d._dep, sub: d._sub });
      }
    }
    if (followSubs && n._subs !== undefined) {
      for (let s = n._subs; s; s = s._nextSub) {
        push(s._sub);
        subEdges.add([s._dep, s._sub]);
        links.push({ link: s, dir: "sub", dep: s._dep, sub: s._sub });
      }
    }
    // DEV-only owner -> signal registration
    if (followDevSignals && Array.isArray(n._signals)) for (const s of n._signals) push(s);
  }

  return { nodes, depEdges, subEdges, links };
}

const pairKey = (reg, [dep, sub]) => `${reg.name(dep)} -> ${reg.name(sub)}`;

export function edgeStrings(set, reg) {
  return [...set].map((p) => pairKey(reg, p)).sort();
}

export function report(result, reg, { label = "" } = {}) {
  const de = edgeStrings(result.depEdges, reg);
  const se = edgeStrings(result.subEdges, reg);
  const onlyDep = de.filter((e) => !se.includes(e));
  const onlySub = se.filter((e) => !de.includes(e));
  return {
    label,
    nodes: [...result.nodes]
      .map(
        (n) =>
          `${reg.name(n)} [${kindOf(n)}${
            typeof n._flags === "number" ? " " + flagNames(n._flags) : ""
          }]`,
      )
      .sort(),
    depEdges: de,
    subEdges: se,
    asymmetric: { onlyViaDeps: onlyDep, onlyViaSubs: onlySub },
  };
}

export function printReport(r) {
  console.log(`--- ${r.label} ---`);
  console.log("  nodes:");
  for (const n of r.nodes) console.log("    " + n);
  console.log("  edges (walked via _deps):");
  for (const e of r.depEdges) console.log("    " + e);
  if (r.asymmetric.onlyViaDeps.length || r.asymmetric.onlyViaSubs.length) {
    console.log("  ASYMMETRY only-via-_deps:", r.asymmetric.onlyViaDeps);
    console.log("  ASYMMETRY only-via-_subs:", r.asymmetric.onlyViaSubs);
  } else {
    console.log("  _deps set === _subs set (bidirectional, consistent)");
  }
}

/** Compare a walked edge list against the semantically expected list. */
export function check(name, expected, actual) {
  const e = [...expected].sort();
  const a = [...actual].sort();
  const missing = e.filter((x) => !a.includes(x));
  const extra = a.filter((x) => !e.includes(x));
  const ok = missing.length === 0 && extra.length === 0;
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}`);
  console.log(`    expected: ${JSON.stringify(e)}`);
  console.log(`    walked  : ${JSON.stringify(a)}`);
  if (missing.length) console.log(`    MISSING : ${JSON.stringify(missing)}`);
  if (extra.length) console.log(`    EXTRA   : ${JSON.stringify(extra)}`);
  return ok;
}
