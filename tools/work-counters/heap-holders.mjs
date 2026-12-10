/**
 * Which objects hold one process's heap. Computes the dominator tree of a V8 heap snapshot and
 * prints the holders: nodes retaining at least `MIN_MB` whose largest dominated child retains less
 * than 80% of them, largest first, each with its dominator chain from the root. Then the nodes
 * only the root dominates (shared by several holders or held from a GC root), by kind, with the
 * holders of the largest.
 *
 *   node --max-old-space-size=20000 tools/work-counters/heap-holders.mjs FILE [TOP=40] [MIN_MB=1]
 *
 * Weak edges and the table's copy of an ephemeron (WeakMap) edge are not followed, as in DevTools.
 */
import { readHeapSnapshot } from "./heap-snapshot.mjs";

const [file, top = "40", minMb = "1"] = process.argv.slice(2);
const { snapshot, nodes, edges, strings } = readHeapSnapshot(file);
const meta = snapshot.meta;
const NF = meta.node_fields.length;
const EF = meta.edge_fields.length;
const nType = meta.node_fields.indexOf("type");
const nName = meta.node_fields.indexOf("name");
const nSelf = meta.node_fields.indexOf("self_size");
const nEdges = meta.node_fields.indexOf("edge_count");
const eType = meta.edge_fields.indexOf("type");
const eName = meta.edge_fields.indexOf("name_or_index");
const eTo = meta.edge_fields.indexOf("to_node");
const nodeTypes = meta.node_types[nType];
const edgeTypes = meta.edge_types[eType];
const count = nodes.length / NF;
const edgeCount = edges.length / EF;
const firstEdge = new Uint32Array(count + 1);
for (let i = 0, e = 0; i < count; i++) {
  firstEdge[i] = e;
  e += nodes[i * NF + nEdges];
  firstEdge[i + 1] = e;
}
const weak = edgeTypes.indexOf("weak");
const element = edgeTypes.indexOf("element");
const hidden = edgeTypes.indexOf("hidden");
const property = edgeTypes.indexOf("property");
const arrayType = nodeTypes.indexOf("array");
const follow = new Uint8Array(edgeCount);
for (let node = 0; node < count; node++) {
  const isArray = nodes[node * NF + nType] === arrayType;
  for (let e = firstEdge[node]; e < firstEdge[node + 1]; e++) {
    const type = edges[e * EF + eType];
    if (type === weak) continue;
    if (
      isArray &&
      type !== element &&
      type !== hidden &&
      String(strings[edges[e * EF + eName]]).includes("part of key")
    )
      continue;
    follow[e] = 1;
  }
}

// Iterative DFS postorder from the root.
const order = new Int32Array(count).fill(-1);
const byOrder = new Uint32Array(count);
const stack = new Uint32Array(count);
const cursor = new Uint32Array(count);
const visited = new Uint8Array(count);
let sp = 0;
let next = 0;
stack[sp++] = 0;
visited[0] = 1;
cursor[0] = firstEdge[0];
while (sp > 0) {
  const node = stack[sp - 1];
  let pushed = false;
  while (cursor[node] < firstEdge[node + 1]) {
    const e = cursor[node]++;
    if (!follow[e]) continue;
    const to = edges[e * EF + eTo] / NF;
    if (visited[to]) continue;
    visited[to] = 1;
    cursor[to] = firstEdge[to];
    stack[sp++] = to;
    pushed = true;
    break;
  }
  if (!pushed) {
    order[node] = next;
    byOrder[next++] = node;
    sp--;
  }
}
const predStart = new Uint32Array(next + 1);
for (let node = 0; node < count; node++) {
  if (order[node] === -1) continue;
  for (let e = firstEdge[node]; e < firstEdge[node + 1]; e++) {
    if (!follow[e]) continue;
    const to = order[edges[e * EF + eTo] / NF];
    if (to !== -1) predStart[to + 1]++;
  }
}
for (let i = 0; i < next; i++) predStart[i + 1] += predStart[i];
const preds = new Uint32Array(predStart[next]);
const fill = predStart.slice(0, next);
for (let node = 0; node < count; node++) {
  const from = order[node];
  if (from === -1) continue;
  for (let e = firstEdge[node]; e < firstEdge[node + 1]; e++) {
    if (!follow[e]) continue;
    const to = order[edges[e * EF + eTo] / NF];
    if (to !== -1) preds[fill[to]++] = from;
  }
}
// Cooper-Harvey-Kennedy over postorder numbers.
const idom = new Int32Array(next).fill(-1);
const root = next - 1;
idom[root] = root;
for (let changed = true; changed;) {
  changed = false;
  for (let n = root - 1; n >= 0; n--) {
    let best = -1;
    for (let p = predStart[n]; p < predStart[n + 1]; p++) {
      let candidate = preds[p];
      if (idom[candidate] === -1) continue;
      if (best === -1) {
        best = candidate;
        continue;
      }
      while (candidate !== best) {
        while (candidate < best) candidate = idom[candidate];
        while (best < candidate) best = idom[best];
      }
    }
    if (best !== -1 && idom[n] !== best) {
      idom[n] = best;
      changed = true;
    }
  }
}
const retained = new Float64Array(next);
for (let n = 0; n < next; n++) retained[n] = nodes[byOrder[n] * NF + nSelf];
for (let n = 0; n < root; n++) retained[idom[n]] += retained[n];

const mb = (v) => (v / 1e6).toFixed(1);
const nameOf = (n) =>
  `${nodeTypes[nodes[byOrder[n] * NF + nType]]} ${String(strings[nodes[byOrder[n] * NF + nName]])
    .replace(/\s+/gu, " ")
    .slice(0, 44)}`;
const edgeLabel = (e) => {
  const type = edgeTypes[edges[e * EF + eType]];
  return type === "element" || type === "hidden"
    ? `[${edges[e * EF + eName]}]`
    : `.${String(strings[edges[e * EF + eName]])
        .slice(0, 40)
        .replace(/ \/ part of key.*$/u, "(weak map value)")}`;
};
const edgeFromDominator = (n) => {
  const from = byOrder[idom[n]];
  const target = byOrder[n] * NF;
  for (let e = firstEdge[from]; e < firstEdge[from + 1]; e++)
    if (follow[e] && edges[e * EF + eTo] === target) return edgeLabel(e);
  return " ~";
};
const propsOf = (n) => {
  const node = byOrder[n];
  const out = [];
  for (let e = firstEdge[node]; e < firstEdge[node + 1] && out.length < 10; e++)
    if (edges[e * EF + eType] === property)
      out.push(String(strings[edges[e * EF + eName]]).slice(0, 24));
  return out.join(",");
};
const incoming = (targets, limit) => {
  const wanted = new Map(targets.map((n) => [byOrder[n] * NF, []]));
  for (let node = 0; node < count; node++) {
    if (order[node] === -1) continue;
    for (let e = firstEdge[node]; e < firstEdge[node + 1]; e++) {
      if (!follow[e]) continue;
      const list = wanted.get(edges[e * EF + eTo]);
      if (list === undefined || list.length >= limit) continue;
      list.push(`${nameOf(order[node])}${edgeLabel(e)}`);
    }
  }
  return new Map(targets.map((n) => [n, wanted.get(byOrder[n] * NF)]));
};

console.log(`reachable ${mb(retained[root])} MB in ${next} of ${count} nodes`);
const largestChild = new Float64Array(next);
for (let n = 0; n < root; n++)
  if (retained[n] > largestChild[idom[n]]) largestChild[idom[n]] = retained[n];
const holders = [];
for (let n = 0; n < root; n++)
  if (retained[n] >= Number(minMb) * 1e6 && largestChild[n] < 0.8 * retained[n]) holders.push(n);
holders.sort((x, y) => retained[y] - retained[x]);
const holderSet = new Set(holders);
console.log(`\nholders of ${minMb} MB or more (largest child under 80%), largest first:`);
for (const n of holders.slice(0, Number(top))) {
  const chain = [];
  let inside = "";
  for (let i = n, steps = 0; i !== root && steps < 9; i = idom[i], steps++) {
    chain.push(`${edgeFromDominator(i)} ${nameOf(i)}`);
    if (i !== n && inside === "" && holderSet.has(i))
      inside = ` (inside the ${mb(retained[i])} MB holder)`;
  }
  console.log(
    `${mb(retained[n]).padStart(7)} MB  {${propsOf(n)}}${inside}\n          ${chain.reverse().join(" > ")}`,
  );
}

const shared = [];
const byKind = new Map();
for (let n = 0; n < root; n++) {
  if (idom[n] !== root) continue;
  shared.push(n);
  const key = nameOf(n).replace(
    /^(string|code|closure|native|hidden|concatenated string|sliced string|regexp) .*/u,
    "$1",
  );
  const g = byKind.get(key) ?? { b: 0, n: 0 };
  g.b += retained[n];
  g.n++;
  byKind.set(key, g);
}
console.log(
  `\nonly the root dominates: ${mb(shared.reduce((x, n) => x + retained[n], 0))} MB in ${shared.length} nodes, by kind:`,
);
for (const [key, g] of [...byKind].sort((x, y) => y[1].b - x[1].b).slice(0, 16))
  console.log(`  ${mb(g.b).padStart(7)} MB in ${String(g.n).padStart(8)}  ${key}`);
shared.sort((x, y) => retained[y] - retained[x]);
const sample = shared.slice(0, 20);
const held = incoming(sample, 4);
console.log("largest of them, with up to four holders each:");
for (const n of sample)
  console.log(
    `  ${mb(retained[n]).padStart(7)} MB  ${nameOf(n)}  <-  ${held.get(n).join("  |  ")}`,
  );
