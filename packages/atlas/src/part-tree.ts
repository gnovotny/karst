import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { reuseAssertEnabled } from "@karst/crypto/work";

/**
 * A content-addressed map from unique keys to part ids: a binary Patricia trie over the BLAKE3
 * hashes of the keys. Its shape depends only on its entries, so a map that changes one entry
 * changes one leaf-to-root path: its other nodes keep their ids and, when the same part objects
 * are built again, their node objects. Authored-site rosters and correspondence indexes name their
 * module parts through one, so history stores a successor's new path and reuses the rest.
 */
const NODE_DOMAIN = "part-tree-node-v1";
const KEY_DOMAIN = "part-tree-key-v1";
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true });

export type PartTreeNodeIdV1 = `ptn1_b3:${string}`;
export interface PartTreeEntryV1 {
  readonly key: string;
  readonly partId: string;
}
/** A root or child as stored: absent (root only), one entry, or a node by id. */
export type PartTreeRefV1 = null | PartTreeEntryV1 | PartTreeNodeIdV1;
export interface PartTreeNodeV1<P extends object = object> {
  readonly id: PartTreeNodeIdV1;
  readonly children: readonly [P | PartTreeNodeV1<P>, P | PartTreeNodeV1<P>];
}
/** An in-memory tree: absent, its one part, or its root node. */
export type PartTreeV1<P extends object> = null | P | PartTreeNodeV1<P>;

const NODE_BYTES = new WeakMap<object, Uint8Array>();
const ENTRIES = new WeakMap<object, PartTreeEntryV1>();
/** Node by its two children, so equal subtrees of equal part objects are one node object. */
const BRANCHES = new WeakMap<object, WeakMap<object, PartTreeNodeV1>>();
const KEY_HASHES = new Map<string, string>();

export function isPartTreeNodeV1(value: unknown): value is PartTreeNodeV1 {
  return typeof value === "object" && value !== null && NODE_BYTES.has(value);
}

/** A node's canonical encoding: `["part-tree-node-v1", child, child]` as JSON. */
export function partTreeNodeBytesV1(node: PartTreeNodeV1): Uint8Array {
  const bytes = NODE_BYTES.get(node);
  if (bytes === undefined) throw new TypeError("part tree node was not issued by this module");
  return bytes.slice();
}

export function partTreeRefV1(tree: PartTreeV1<object>): PartTreeRefV1 {
  if (tree === null) return null;
  if (isPartTreeNodeV1(tree)) return tree.id;
  const entry = ENTRIES.get(tree);
  if (entry === undefined) throw new TypeError("part tree part was not built by this module");
  return entry;
}

/** The ref's canonical JSON value: `null`, a node id, or `[key, partId]`. */
export function partTreeRefJsonV1(ref: PartTreeRefV1): null | string | readonly [string, string] {
  return ref === null || typeof ref === "string" ? ref : [ref.key, ref.partId];
}

export function parsePartTreeRefV1(value: unknown): PartTreeRefV1 {
  if (value === null) return null;
  if (typeof value === "string" && isCanonicalId("ptn1_b3:", value))
    return value as PartTreeNodeIdV1;
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "string" &&
    value[1].length > 0
  )
    return Object.freeze({ key: value[0], partId: value[1] });
  throw new TypeError("part tree reference is malformed");
}

function keyHash(key: string): string {
  let hash = KEY_HASHES.get(key);
  if (hash === undefined) {
    if (KEY_HASHES.size >= 65_536) KEY_HASHES.clear();
    hash = hashCanonicalId("b3:", ENCODER.encode(JSON.stringify([KEY_DOMAIN, key]))).slice(3);
    KEY_HASHES.set(key, hash);
  }
  return hash;
}

function bitAt(hash: string, bit: number): number {
  return (Number.parseInt(hash[bit >> 2]!, 16) >> (3 - (bit & 3))) & 1;
}

function firstDifferingBit(left: string, right: string): number {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      const differing = Number.parseInt(left[index]!, 16) ^ Number.parseInt(right[index]!, 16);
      return index * 4 + Math.clz32(differing) - 28;
    }
  }
  throw new TypeError("part tree keys collide");
}

function branch<P extends object>(
  left: P | PartTreeNodeV1<P>,
  right: P | PartTreeNodeV1<P>,
  memo: boolean,
): PartTreeNodeV1<P> {
  let byRight = memo ? BRANCHES.get(left) : undefined;
  const known = byRight?.get(right);
  if (known !== undefined) return known as PartTreeNodeV1<P>;
  const bytes = ENCODER.encode(
    JSON.stringify([
      NODE_DOMAIN,
      partTreeRefJsonV1(partTreeRefV1(left)),
      partTreeRefJsonV1(partTreeRefV1(right)),
    ]),
  );
  const node: PartTreeNodeV1<P> = Object.freeze({
    id: hashCanonicalId("ptn1_b3:", bytes) as PartTreeNodeIdV1,
    children: Object.freeze([left, right] as const),
  });
  NODE_BYTES.set(node, bytes);
  if (memo) {
    if (byRight === undefined) {
      byRight = new WeakMap();
      BRANCHES.set(left, byRight);
    }
    byRight.set(right, node);
  }
  return node;
}

/**
 * The tree of `parts`, each under `entryOf(part)`; keys must be unique. A subtree whose part
 * objects are those of an earlier build is that build's node object. Under `KARST_REUSE_ASSERT`
 * the tree is also built without that reuse, and a different root throws.
 */
export function partTreeV1<P extends object>(
  parts: readonly P[],
  entryOf: (part: P) => PartTreeEntryV1,
): PartTreeV1<P> {
  const keyed = parts
    .map((part) => {
      const entry = entryOf(part);
      const known = ENTRIES.get(part);
      if (known !== undefined && (known.key !== entry.key || known.partId !== entry.partId))
        throw new TypeError("a part object names two part tree entries");
      if (known === undefined) ENTRIES.set(part, Object.freeze({ ...entry }));
      return { part, hash: keyHash(entry.key) };
    })
    .sort((left, right) => (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0));
  for (let index = 1; index < keyed.length; index += 1)
    if (keyed[index - 1]!.hash === keyed[index]!.hash)
      throw new TypeError("part tree keys are not unique");
  const build = (low: number, high: number, memo: boolean): P | PartTreeNodeV1<P> => {
    if (high - low === 1) return keyed[low]!.part;
    const split = firstDifferingBit(keyed[low]!.hash, keyed[high - 1]!.hash);
    let middle = low + 1;
    while (bitAt(keyed[middle]!.hash, split) === 0) middle += 1;
    return branch(build(low, middle, memo), build(middle, high, memo), memo);
  };
  if (keyed.length === 0) return null;
  const tree = build(0, keyed.length, true);
  if (reuseAssertEnabled() && partTreeRefV1(build(0, keyed.length, false)) !== partTreeRefV1(tree))
    throw new Error("part tree reused a node a full build does not give (KARST_REUSE_ASSERT)");
  return tree;
}

/** One stored node and its id, the hash of its bytes. */
export function decodePartTreeNodeV1(bytes: Uint8Array): {
  readonly id: PartTreeNodeIdV1;
  readonly children: readonly [PartTreeRefV1, PartTreeRefV1];
} {
  return Object.freeze({
    id: hashCanonicalId("ptn1_b3:", bytes) as PartTreeNodeIdV1,
    children: parsePartTreeNodeChildren(bytes),
  });
}

/** A stored node's children; its bytes must be their canonical encoding. */
function parsePartTreeNodeChildren(bytes: Uint8Array): readonly [PartTreeRefV1, PartTreeRefV1] {
  let value: unknown;
  try {
    value = JSON.parse(DECODER.decode(bytes));
  } catch {
    throw new TypeError("part tree node is not canonical JSON");
  }
  if (!Array.isArray(value) || value.length !== 3 || value[0] !== NODE_DOMAIN)
    throw new TypeError("part tree node is malformed");
  const children = [parsePartTreeRefV1(value[1]), parsePartTreeRefV1(value[2])] as const;
  if (children.includes(null)) throw new TypeError("part tree node child is absent");
  const canonical = ENCODER.encode(
    JSON.stringify([NODE_DOMAIN, ...children.map(partTreeRefJsonV1)]),
  );
  if (canonical.length !== bytes.length || canonical.some((byte, i) => byte !== bytes[i]))
    throw new TypeError("part tree node is not canonical");
  return Object.freeze(children);
}

/**
 * The entries of the stored tree `root`, reading each node through `loadNode`, and the ids of
 * those nodes. Nodes are parsed, not hashed: the caller binds them to `root` by rebuilding the
 * tree of the entries (`requireCanonicalPartTreeV1`, or an id computed from the rebuilt tree,
 * as a roster's is), which recomputes every node id.
 */
export function readPartTreeV1(
  root: PartTreeRefV1,
  loadNode: (id: PartTreeNodeIdV1) => Uint8Array | undefined,
): { readonly entries: readonly PartTreeEntryV1[]; readonly nodeIds: readonly PartTreeNodeIdV1[] } {
  const entries: PartTreeEntryV1[] = [];
  const nodeIds = new Set<PartTreeNodeIdV1>();
  const pending: PartTreeRefV1[] = [root];
  while (pending.length > 0) {
    const ref = pending.pop()!;
    if (ref === null) continue;
    if (typeof ref !== "string") {
      entries.push(ref);
      continue;
    }
    // A canonical tree names each node once; a repeated id would expand without bound.
    if (nodeIds.has(ref)) throw new TypeError(`part tree node repeats: ${ref}`);
    nodeIds.add(ref);
    const bytes = loadNode(ref);
    if (bytes === undefined) throw new TypeError(`part tree node is absent: ${ref}`);
    pending.push(...parsePartTreeNodeChildren(bytes));
  }
  return Object.freeze({ entries: Object.freeze(entries), nodeIds: Object.freeze([...nodeIds]) });
}

/** Throws unless `root` is the canonical tree of `entries`: this hashes each of its nodes once. */
export function requireCanonicalPartTreeV1(
  root: PartTreeRefV1,
  entries: readonly PartTreeEntryV1[],
): void {
  const rebuilt = partTreeRefV1(
    partTreeV1(
      entries.map((entry) => ({ ...entry })),
      (entry) => entry,
    ),
  );
  if (JSON.stringify(partTreeRefJsonV1(rebuilt)) !== JSON.stringify(partTreeRefJsonV1(root)))
    throw new TypeError("part tree is not the canonical tree of its entries");
}

/** Every node and part of an in-memory tree. */
export function partTreeObjectsV1<P extends object>(
  tree: PartTreeV1<P>,
): { readonly nodes: readonly PartTreeNodeV1<P>[]; readonly parts: readonly P[] } {
  const nodes: PartTreeNodeV1<P>[] = [];
  const parts: P[] = [];
  const pending: (P | PartTreeNodeV1<P>)[] = tree === null ? [] : [tree];
  while (pending.length > 0) {
    const item = pending.pop()!;
    if (isPartTreeNodeV1(item)) {
      nodes.push(item);
      pending.push(...item.children);
    } else parts.push(item);
  }
  return Object.freeze({ nodes: Object.freeze(nodes), parts: Object.freeze(parts) });
}
