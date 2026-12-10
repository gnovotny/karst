/**
 * What one isolate's heap gained between two of its snapshots (`live-edit.mjs --snapshot-at N,M`
 * writes `work/eN.<thread>.heapsnapshot`). V8 keeps a heap object's snapshot id for its lifetime,
 * so a node of the later snapshot whose id the earlier one lacks was allocated between them and is
 * still live.
 *
 * Each live node is charged to the named holders on its shortest path from the GC roots
 * (breadth-first, strong edges only): closure and module variables (`ctx NAME`) and fields of class
 * instances (`Class.field`), the last `DEPTH` of them from the root forming its holder chain. Prints
 * the new and died bytes by constructor, then per holder chain the bytes before, after and new
 * (allocated since and live), largest growth first, then largest new first, each with one path
 * (`*` marks a new node). A holder whose bytes are mostly new but did not grow replaced its
 * contents; one that grew retains more.
 *
 *   node --max-old-space-size=20000 tools/work-counters/heap-diff.mjs BEFORE AFTER [TOP=40] [DEPTH=3]
 *
 * Weak edges and the table's copy of an ephemeron (WeakMap) edge are not followed, as in DevTools.
 */
import { readHeapSnapshot } from "./heap-snapshot.mjs";

const [beforeFile, afterFile, top = "40", depth = "3"] = process.argv.slice(2);
const mb = (v) => (v / 1048576).toFixed(2);
const GENERIC = new Set(["Object", "Array", "Map", "Set", "system / Context", ""]);

function load(file) {
  const { snapshot, nodes, edges, strings } = readHeapSnapshot(file);
  const meta = snapshot.meta;
  const h = {
    nodes,
    edges,
    strings,
    NF: meta.node_fields.length,
    EF: meta.edge_fields.length,
    nType: meta.node_fields.indexOf("type"),
    nName: meta.node_fields.indexOf("name"),
    nId: meta.node_fields.indexOf("id"),
    nSelf: meta.node_fields.indexOf("self_size"),
    nEdges: meta.node_fields.indexOf("edge_count"),
    eType: meta.edge_fields.indexOf("type"),
    eName: meta.edge_fields.indexOf("name_or_index"),
    eTo: meta.edge_fields.indexOf("to_node"),
    nodeTypes: meta.node_types[meta.node_fields.indexOf("type")],
    edgeTypes: meta.edge_types[meta.edge_fields.indexOf("type")],
    count: nodes.length / meta.node_fields.length,
  };
  const { NF, EF, count } = h;
  const firstEdge = new Uint32Array(count + 1);
  for (let i = 0, e = 0; i < count; i++) {
    firstEdge[i] = e;
    e += nodes[i * NF + h.nEdges];
    firstEdge[i + 1] = e;
  }
  const weak = h.edgeTypes.indexOf("weak");
  const element = h.edgeTypes.indexOf("element");
  const hidden = h.edgeTypes.indexOf("hidden");
  const shortcut = h.edgeTypes.indexOf("shortcut");
  const context = h.edgeTypes.indexOf("context");
  const property = h.edgeTypes.indexOf("property");
  const internal = h.edgeTypes.indexOf("internal");
  const arrayType = h.nodeTypes.indexOf("array");
  const objectType = h.nodeTypes.indexOf("object");
  const follows = (node, e) => {
    const type = edges[e * EF + h.eType];
    if (type === weak || type === shortcut) return false;
    return !(
      nodes[node * NF + h.nType] === arrayType &&
      type !== element &&
      type !== hidden &&
      String(strings[edges[e * EF + h.eName]]).includes("part of key")
    );
  };
  // Breadth-first from the root: each node's parent and the edge that reached it.
  const parent = new Int32Array(count).fill(-1);
  const via = new Int32Array(count).fill(-1);
  const queue = new Uint32Array(count);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  parent[0] = 0;
  while (head < tail) {
    const node = queue[head++];
    for (let e = firstEdge[node]; e < firstEdge[node + 1]; e++) {
      if (!follows(node, e)) continue;
      const to = edges[e * EF + h.eTo] / NF;
      if (parent[to] !== -1) continue;
      parent[to] = node;
      via[to] = e;
      queue[tail++] = to;
    }
  }
  /** The holder name an edge into a node gives, or undefined when it names nothing. */
  const holderOf = (e, from) => {
    const type = edges[e * EF + h.eType];
    const name = String(strings[edges[e * EF + h.eName]]);
    if (type === context) return `ctx ${name}`;
    if (type !== property && type !== internal) return undefined;
    if (nodes[from * NF + h.nType] !== objectType) return undefined;
    const ctor = String(strings[nodes[from * NF + h.nName]]);
    if (GENERIC.has(ctor) || name === "table" || /^\d+$/u.test(name)) return undefined;
    return `${ctor}.${name}`;
  };
  // Each reached node's holder chain, through its parent's.
  const chainOf = new Array(count);
  chainOf[0] = "";
  for (let q = 1; q < tail; q++) {
    const node = queue[q];
    const up = chainOf[parent[node]];
    const name = holderOf(via[node], parent[node]);
    if (name === undefined) chainOf[node] = up;
    else {
      const parts = up === "" ? [] : up.split(" > ");
      parts.push(name);
      chainOf[node] = parts.slice(-Number(depth)).join(" > ");
    }
  }
  return Object.assign(h, { parent, via, chainOf });
}

const kindOf = (h, i) => {
  const type = h.nodeTypes[h.nodes[i * h.NF + h.nType]];
  const name = String(h.strings[h.nodes[i * h.NF + h.nName]]);
  if (type === "object" || type === "closure" || type === "native")
    return `${type} ${name.replace(/\s+/gu, " ").slice(0, 60)}`;
  if (type === "array" || type === "hidden" || type === "code")
    return `${type} ${name.replace(/\s+/gu, " ").slice(0, 40)}`;
  return type;
};
const edgeLabel = (h, e) => {
  const type = h.edgeTypes[h.edges[e * h.EF + h.eType]];
  return type === "element" || type === "hidden"
    ? `[${h.edges[e * h.EF + h.eName]}]`
    : `.${String(h.strings[h.edges[e * h.EF + h.eName]])
        .slice(0, 40)
        .replace(/ \/ part of key.*$/u, "(weak map value)")}`;
};

const before = load(beforeFile);
const beforeIds = new Set();
for (let i = 0; i < before.count; i++) beforeIds.add(before.nodes[i * before.NF + before.nId]);
const after = load(afterFile);
const afterIds = new Set();
for (let i = 0; i < after.count; i++) afterIds.add(after.nodes[i * after.NF + after.nId]);
const isNew = (i) => !beforeIds.has(after.nodes[i * after.NF + after.nId]);
const pathOf = (node, steps = 14) => {
  const out = [];
  for (let i = node, s = 0; i !== 0 && s < steps; i = after.parent[i], s++)
    out.push(`${edgeLabel(after, after.via[i])} ${kindOf(after, i)}${isNew(i) ? "*" : ""}`);
  return out.reverse().join(" > ");
};

const groups = new Map();
const group = (chain) => {
  let g = groups.get(chain);
  if (g === undefined) {
    g = { before: 0, after: 0, fresh: 0, sample: -1, sampleBytes: 0 };
    groups.set(chain, g);
  }
  return g;
};
const kinds = new Map();
const kind = (key) => {
  let k = kinds.get(key);
  if (k === undefined) {
    k = { fresh: 0, n: 0, died: 0 };
    kinds.set(key, k);
  }
  return k;
};
let beforeTotal = 0;
let died = 0;
for (let i = 1; i < before.count; i++) {
  const bytes = before.nodes[i * before.NF + before.nSelf];
  if (before.parent[i] !== -1) {
    beforeTotal += bytes;
    group(before.chainOf[i]).before += bytes;
  }
  if (!afterIds.has(before.nodes[i * before.NF + before.nId])) {
    died += bytes;
    kind(kindOf(before, i)).died += bytes;
  }
}
let afterTotal = 0;
let fresh = 0;
for (let i = 1; i < after.count; i++) {
  if (after.parent[i] === -1) continue;
  const bytes = after.nodes[i * after.NF + after.nSelf];
  afterTotal += bytes;
  const g = group(after.chainOf[i]);
  g.after += bytes;
  if (!isNew(i)) continue;
  fresh += bytes;
  g.fresh += bytes;
  const k = kind(kindOf(after, i));
  k.fresh += bytes;
  k.n++;
  if (bytes > g.sampleBytes) {
    g.sample = i;
    g.sampleBytes = bytes;
  }
}
console.log(
  `reachable before ${mb(beforeTotal)} MiB, after ${mb(afterTotal)} MiB (+${mb(afterTotal - beforeTotal)}); new and live ${mb(fresh)} MiB; died ${mb(died)} MiB`,
);
console.log(`\nnew bytes by kind (top ${top}), with the bytes of that kind that died:`);
for (const [key, k] of [...kinds].sort((x, y) => y[1].fresh - x[1].fresh).slice(0, Number(top)))
  console.log(
    `  ${mb(k.fresh).padStart(8)} MiB ${String(k.n).padStart(8)}  died ${mb(k.died).padStart(7)}  ${key}`,
  );
const row = (chain, g) => {
  console.log(
    `${mb(g.after - g.before).padStart(8)} ${mb(g.before).padStart(8)} ${mb(g.after).padStart(8)} ${mb(g.fresh).padStart(8)}  ${chain || "(none)"}`,
  );
  if (g.sample !== -1) console.log(`           ${pathOf(g.sample)}`);
};
console.log(`\nby holder chain, largest growth first (MiB: growth, before, after, new):`);
for (const [chain, g] of [...groups]
  .sort((x, y) => y[1].after - y[1].before - (x[1].after - x[1].before))
  .slice(0, Number(top)))
  row(chain, g);
console.log(`\nby holder chain, largest shrink first:`);
for (const [chain, g] of [...groups]
  .sort((x, y) => x[1].after - x[1].before - (y[1].after - y[1].before))
  .slice(0, 15))
  row(chain, g);
console.log(`\nby holder chain, most new first:`);
for (const [chain, g] of [...groups].sort((x, y) => y[1].fresh - x[1].fresh).slice(0, Number(top)))
  row(chain, g);
