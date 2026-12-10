/** Disposable authenticated content evidence; never a project or observation identity. */
import { hashCanonicalId } from "@karst/crypto";

export interface ContentIndexEntry {
  readonly path: string;
  readonly kind: "module" | "stylesheet" | "asset";
  readonly contentId: string;
  readonly byteLength: number;
  readonly readBytes: () => Uint8Array;
}

/**
 * An entry's reader of `holder.bytes`. An index outlives the derivation that built it, and a
 * reader written inside that derivation would keep its whole scope, so readers are made here.
 */
export function contentBytesReader(holder: { readonly bytes: Uint8Array }): () => Uint8Array {
  return () => holder.bytes;
}

export type ContentIndexOperation =
  | "contentIndexUnitsRead"
  | "contentIndexPathHashes"
  | "contentIndexNodeHashes"
  | "contentIndexNodesRead"
  | "contentIndexNodesWritten"
  | "contentIndexChildSlotsRead"
  | "contentIndexComparisons";
export type ContentIndexWork = { readonly [K in ContentIndexOperation]: number };
export type ContentIndexObserver = (operation: ContentIndexOperation) => void;
type Node =
  | Readonly<{ kind: "leaf"; id: string; route: string; value: ContentIndexEntry }>
  | Readonly<{ kind: "branch"; id: string; children: readonly (Node | undefined)[] }>;
export type ContentIndex = Node | undefined;
const UTF8 = new TextEncoder();
const hash = (value: unknown) => hashCanonicalId("b3:", UTF8.encode(JSON.stringify(value)));

export function emptyContentIndexWork(): ContentIndexWork {
  return {
    contentIndexUnitsRead: 0,
    contentIndexPathHashes: 0,
    contentIndexNodeHashes: 0,
    contentIndexNodesRead: 0,
    contentIndexNodesWritten: 0,
    contentIndexChildSlotsRead: 0,
    contentIndexComparisons: 0,
  };
}

function routeFor(path: string, observe: ContentIndexObserver): string {
  observe("contentIndexPathHashes");
  return hash(["private-content-index-path-v1", path]).slice(3);
}
function leaf(value: ContentIndexEntry, route: string, observe: ContentIndexObserver): Node {
  observe("contentIndexNodeHashes");
  const id = hash([
    "private-content-index-leaf-v1",
    value.path,
    value.kind,
    value.contentId,
    value.byteLength,
  ]);
  observe("contentIndexNodesWritten");
  return Object.freeze({ kind: "leaf", id, route, value: Object.freeze(value) });
}
function child(
  node: ContentIndex,
  slot: number,
  depth: number,
  observe: ContentIndexObserver,
): ContentIndex {
  if (node === undefined) return undefined;
  observe("contentIndexChildSlotsRead");
  return node.kind === "branch"
    ? node.children[slot]
    : Number.parseInt(node.route[depth]!, 16) === slot
      ? node
      : undefined;
}
function branch(children: readonly ContentIndex[], observe: ContentIndexObserver): ContentIndex {
  let only: ContentIndex;
  let count = 0;
  for (const node of children) {
    observe("contentIndexChildSlotsRead");
    if (node !== undefined) {
      count += 1;
      only = node;
    }
  }
  if (count === 0) return undefined;
  if (count === 1 && only!.kind === "leaf") return only;
  observe("contentIndexNodeHashes");
  const id = hash([
    "private-content-index-branch-v1",
    children.map((node) => {
      observe("contentIndexChildSlotsRead");
      return node?.id ?? null;
    }),
  ]);
  observe("contentIndexNodesWritten");
  return Object.freeze({ kind: "branch", id, children: Object.freeze(children) });
}

/** Copies only a bounded radix path, retaining every unrelated subtree. */
export function updateContentIndex(
  root: ContentIndex,
  path: string,
  after: ContentIndexEntry | undefined,
  observe: ContentIndexObserver,
): ContentIndex {
  const route = routeFor(path, observe);
  const visit = (node: ContentIndex, depth: number): ContentIndex => {
    if (node !== undefined) observe("contentIndexNodesRead");
    if (node === undefined) return after === undefined ? undefined : leaf(after, route, observe);
    if (node.kind === "leaf") {
      observe("contentIndexComparisons");
      if (node.value.path === path) {
        if (after === undefined) return undefined;
        observe("contentIndexComparisons");
        return node.value.kind === after.kind &&
          node.value.contentId === after.contentId &&
          node.value.byteLength === after.byteLength
          ? node
          : leaf(after, route, observe);
      }
      if (after === undefined) return node;
      if (depth === route.length) throw new TypeError("content index path hash collision");
    }
    const slot = Number.parseInt(route[depth]!, 16);
    const children = Array.from({ length: 16 }, (_, index) => child(node, index, depth, observe));
    const before = children[slot];
    children[slot] = visit(before, depth + 1);
    return children[slot] === before ? node : branch(children, observe);
  };
  return visit(root, 0);
}

export function lookupContentIndex(
  root: ContentIndex,
  path: string,
  observe: ContentIndexObserver,
): ContentIndexEntry | undefined {
  const route = routeFor(path, observe);
  let node = root;
  let depth = 0;
  while (node !== undefined) {
    observe("contentIndexNodesRead");
    if (node.kind === "leaf") {
      observe("contentIndexComparisons");
      observe("contentIndexUnitsRead");
      return node.value.path === path ? node.value : undefined;
    }
    node = child(node, Number.parseInt(route[depth++]!, 16), depth - 1, observe);
  }
  return undefined;
}

/** Equal authenticated subtree identities stop traversal before any roster access. */
export function visitContentIndexChanges(
  before: ContentIndex,
  after: ContentIndex,
  changed: (path: string) => void,
  observe: ContentIndexObserver,
): void {
  const visit = (left: ContentIndex, right: ContentIndex, depth: number): void => {
    if (left !== undefined) observe("contentIndexNodesRead");
    if (right !== undefined) observe("contentIndexNodesRead");
    observe("contentIndexComparisons");
    if (left?.id === right?.id) return;
    if (left?.kind !== "branch" && right?.kind !== "branch") {
      if (left !== undefined) {
        observe("contentIndexUnitsRead");
        changed(left.value.path);
      }
      if (right !== undefined) {
        observe("contentIndexUnitsRead");
        if (right.value.path !== left?.value.path) changed(right.value.path);
      }
      return;
    }
    for (let slot = 0; slot < 16; slot += 1) {
      visit(child(left, slot, depth, observe), child(right, slot, depth, observe), depth + 1);
    }
  };
  visit(before, after, 0);
}
