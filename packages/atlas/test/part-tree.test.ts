import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";
import {
  decodePartTreeNodeV1,
  isPartTreeNodeV1,
  partTreeNodeBytesV1,
  partTreeObjectsV1,
  partTreeRefV1,
  partTreeV1,
  readPartTreeV1,
  requireCanonicalPartTreeV1,
  type PartTreeEntryV1,
  type PartTreeV1,
} from "../src/part-tree";

const part = (key: string, version = 0): PartTreeEntryV1 =>
  Object.freeze({
    key,
    partId: hashCanonicalId("b3:", new TextEncoder().encode(`${key}@${version}`)),
  });
const build = (parts: readonly PartTreeEntryV1[]) => partTreeV1(parts, (entry) => entry);
const nodes = (tree: PartTreeV1<object>) =>
  new Map(partTreeObjectsV1(tree).nodes.map((node) => [node.id, node] as const));
const read = (tree: PartTreeV1<object>) => {
  const byId = nodes(tree);
  return readPartTreeV1(partTreeRefV1(tree), (id) => {
    const node = byId.get(id);
    return node === undefined ? undefined : partTreeNodeBytesV1(node);
  });
};

describe("part tree", () => {
  const parts = Array.from({ length: 300 }, (_, index) => part(`src/m${index}.ts`));

  test("is the canonical tree of its entries, whatever their order", () => {
    const tree = build(parts);
    expect(partTreeRefV1(build([...parts].reverse()))).toBe(partTreeRefV1(tree));
    expect(partTreeObjectsV1(tree)).toMatchObject({ parts: expect.any(Array) });
    expect(partTreeObjectsV1(tree).parts).toHaveLength(300);
    expect(nodes(tree).size).toBe(299);
    const stored = read(tree);
    expect(new Set(stored.entries.map((entry) => entry.key))).toEqual(
      new Set(parts.map((entry) => entry.key)),
    );
    expect(new Set(stored.nodeIds)).toEqual(new Set(nodes(tree).keys()));
  });

  test("a changed entry changes one path and keeps every other node object", () => {
    const before = build(parts);
    const changed = parts.map((entry, index) => (index === 17 ? part(entry.key, 1) : entry));
    const after = build(changed);
    const beforeNodes = nodes(before);
    const fresh = [...nodes(after).values()].filter((node) => !beforeNodes.has(node.id));
    // The changed leaf's ancestors, about log2(300) of them, are the only new nodes.
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.length).toBeLessThanOrEqual(16);
    for (const node of fresh)
      for (const child of node.children)
        if (isPartTreeNodeV1(child) && beforeNodes.has(child.id))
          expect(child).toBe(beforeNodes.get(child.id));
    // Adding and removing an entry are local too.
    const added = nodes(build([...parts, part("src/new.ts")]));
    expect([...added.keys()].filter((id) => !beforeNodes.has(id)).length).toBeLessThanOrEqual(16);
  });

  test("holds no node for no entry or one", () => {
    expect(build([])).toBeNull();
    expect(partTreeRefV1(build([]))).toBeNull();
    const only = part("src/a.ts");
    expect(build([only])).toBe(only);
    expect(read(build([only])).entries).toEqual([only]);
  });

  test("refuses duplicate keys, malformed or repeated nodes, and a tree that is not canonical", () => {
    expect(() => build([part("src/a.ts"), part("src/a.ts", 1)])).toThrow(/not unique/u);
    const tree = build(parts.slice(0, 8));
    if (!isPartTreeNodeV1(tree)) throw new Error("expected a node");
    const bytes = partTreeNodeBytesV1(tree);
    expect(decodePartTreeNodeV1(bytes).id).toBe(tree.id);
    expect(() => readPartTreeV1(tree.id, () => bytes.slice(0, -1))).toThrow();
    // A node that names itself: the read refuses the repeat instead of expanding it.
    const looped = new TextEncoder().encode(
      JSON.stringify(["part-tree-node-v1", tree.id, tree.id]),
    );
    expect(() => readPartTreeV1(tree.id, () => looped)).toThrow(/repeats/u);
    const byId = new Map(
      partTreeObjectsV1(tree).nodes.map((node) => [node.id, partTreeNodeBytesV1(node)] as const),
    );
    const { entries } = readPartTreeV1(tree.id, (id) => byId.get(id));
    expect(() => requireCanonicalPartTreeV1(tree.id, entries)).not.toThrow();
    // Bytes of another node under the root's id: the rebuilt root differs.
    const other = [...byId.keys()].find((id) => id !== tree.id)!;
    const misplaced = readPartTreeV1(tree.id, (id) => byId.get(id === tree.id ? other : id));
    expect(() => requireCanonicalPartTreeV1(tree.id, misplaced.entries)).toThrow(/canonical/u);
    // The root's children swapped: a node under its own id that is not the canonical tree.
    const value = JSON.parse(new TextDecoder().decode(bytes));
    const swapped = new TextEncoder().encode(JSON.stringify([value[0], value[2], value[1]]));
    const swappedId = decodePartTreeNodeV1(swapped).id;
    byId.set(swappedId, swapped);
    const swappedRead = readPartTreeV1(swappedId, (id) => byId.get(id));
    expect(() => requireCanonicalPartTreeV1(swappedId, swappedRead.entries)).toThrow(/canonical/u);
  });
});
