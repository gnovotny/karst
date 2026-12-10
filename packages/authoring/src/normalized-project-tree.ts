import type {
  NormalizedProjectTreeBranchV2,
  NormalizedProjectTreeLeafV2,
} from "@karst/nf-transform/final-normalized-project-codecs";

import type {
  NormalizedProjectMaterialV2,
  NormalizedProjectPublicationV2,
} from "./accepted-project-history/history.js";

export type NormalizedTreeNodeV2 = NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2;
/** A node of the tree by id; an id the tree lacks throws a `TypeError`. */
export type NormalizedTreeResolverV1 = (id: NormalizedTreeNodeV2["id"]) => NormalizedTreeNodeV2;
export type NormalizedMaterialLookupV1 = (
  kind: NormalizedProjectMaterialV2["kind"],
  id: string,
) => NormalizedProjectMaterialV2 | undefined;

/** A publication's tree as a root and lookups, so a reader walks it without its closure. */
export interface NormalizedPublicationTreeV1 {
  readonly root: NormalizedTreeNodeV2 | null;
  readonly resolve: NormalizedTreeResolverV1;
  readonly material: NormalizedMaterialLookupV1;
}

/** By publication object: the trees their issuers registered. */
const PUBLICATION_TREES = new WeakMap<object, NormalizedPublicationTreeV1>();

export function indexedNormalizedTreeResolverV1(
  nodes: readonly NormalizedTreeNodeV2[] | ReadonlyMap<string, NormalizedTreeNodeV2>,
): NormalizedTreeResolverV1 {
  const index: ReadonlyMap<string, NormalizedTreeNodeV2> =
    nodes instanceof Map
      ? nodes
      : new Map((nodes as readonly NormalizedTreeNodeV2[]).map((node) => [node.id, node]));
  return (id) => {
    const node = index.get(id);
    if (node === undefined) throw new TypeError(`normalized tree node missing ${id}`);
    return node;
  };
}

/** The index in `rows`, sorted by id, of the material of `kind` under `id`, else -1. */
export function findSortedNormalizedMaterialV1(
  rows: readonly NormalizedProjectMaterialV2[],
  kind: NormalizedProjectMaterialV2["kind"],
  id: string,
): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle]!.id < id) low = middle + 1;
    else high = middle;
  }
  for (let index = low; rows[index]?.id === id; index += 1) {
    if (rows[index]!.kind === kind) return index;
  }
  return -1;
}

/**
 * Registers `publication`'s tree: `root`, `resolve` over its nodes, and `material`, by default a
 * lookup over the publication's material, which is then sorted by id. Returns `publication`.
 */
export function registerNormalizedPublicationTreeV1<T extends NormalizedProjectPublicationV2>(
  publication: T,
  tree: Omit<NormalizedPublicationTreeV1, "material"> & {
    readonly material?: NormalizedMaterialLookupV1;
  },
): T {
  const rows = publication.material;
  const material: NormalizedMaterialLookupV1 =
    tree.material ??
    ((kind, id) => {
      const at = findSortedNormalizedMaterialV1(rows, kind, id);
      return at < 0 ? undefined : rows[at];
    });
  PUBLICATION_TREES.set(
    publication,
    Object.freeze({ root: tree.root, resolve: tree.resolve, material }),
  );
  return publication;
}

/** The tree `registerNormalizedPublicationTreeV1` registered for `publication`, if any. */
export function registeredNormalizedPublicationTreeV1(
  publication: NormalizedProjectPublicationV2,
): NormalizedPublicationTreeV1 | undefined {
  return PUBLICATION_TREES.get(publication);
}
