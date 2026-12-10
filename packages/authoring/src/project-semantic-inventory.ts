/**
 * Package-private authenticated owner inventory.
 *
 * Values are immutable semantic facts.  The radix route is disposal-only
 * structure: authority comes from the domain-separated root and exact leaf
 * value, never from cache presence or object identity.
 */
import { hashCanonicalId } from "@karst/crypto";
import { sortKeys } from "@karst/crypto/canonical-json";

const UTF8 = new TextEncoder();

/** An array index key (below 2^32 - 1), which every object lists first, ascending. */
function isArrayIndex(key: string): boolean {
  const first = key.charCodeAt(0);
  return first >= 48 && first <= 57 && /^(?:0|[1-9]\d{0,9})$/.test(key) && Number(key) < 4294967295;
}

/** A member JSON leaves out of an object and writes as `null` in an array. */
function absentInJson(value: unknown): boolean {
  return value === undefined || typeof value === "function" || typeof value === "symbol";
}

/**
 * Canonical JSON of plain data, in one pass: the text `JSON.stringify` gives after a JSON round
 * trip that sorts each object's keys. Array-index keys come first, ascending, as every object
 * lists them, and the others follow in code-unit order. Members JSON drops (`undefined`, functions,
 * symbols) are left out of objects and are `null` in arrays, as are non-finite numbers. A value
 * that is not plain data (a `toJSON`, a class instance, a top-level `undefined`) is refused, and a
 * cycle overflows the stack.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value !== "object" || "toJSON" in value)
    throw new TypeError("a semantic inventory value is plain JSON data");
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype)
      throw new TypeError("a semantic inventory value is plain JSON data");
    let text = "[";
    for (let index = 0; index < value.length; index += 1) {
      const item: unknown = value[index];
      text += (index > 0 ? "," : "") + (absentInJson(item) ? "null" : canonicalJson(item));
    }
    return `${text}]`;
  }
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("a semantic inventory value is plain JSON data");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  let names = 0;
  while (names < keys.length && isArrayIndex(keys[names]!)) names += 1;
  sortKeys(keys, names);
  let text = "{";
  for (const key of keys) {
    const item = record[key];
    if (absentInJson(item)) continue;
    text += `${text.length > 1 ? "," : ""}${JSON.stringify(key)}:${canonicalJson(item)}`;
  }
  return `${text}}`;
}

type SemanticInventoryOperation =
  | "inventoryOwnerLookups"
  | "inventoryRowsRead"
  | "inventoryRowsHashed"
  | "inventoryPathHashes"
  | "inventoryNodeHashes"
  | "inventoryNodesRead"
  | "inventoryNodesReused"
  | "inventoryNodesWritten"
  | "inventoryChildSlotsRead"
  | "inventoryComparisons";

export type SemanticInventoryWork = Readonly<{
  [K in SemanticInventoryOperation]: number;
}>;

export type SemanticInventoryObserver = (operation: SemanticInventoryOperation) => void;

export interface SemanticInventoryLeafV1<T> {
  readonly kind: "leaf";
  readonly id: `b3:${string}`;
  readonly route: string;
  readonly owner: string;
  readonly provenanceId: string;
  readonly rows: readonly T[];
}

interface SemanticInventoryBranchV1<T> {
  readonly kind: "branch";
  readonly id: `b3:${string}`;
  readonly children: readonly (SemanticInventoryNodeV1<T> | undefined)[];
}

type SemanticInventoryNodeV1<T> = SemanticInventoryLeafV1<T> | SemanticInventoryBranchV1<T>;

export interface PersistentSemanticInventoryV1<T> {
  readonly revision: 1;
  readonly domain: string;
  readonly ownerCount: number;
  readonly rowCount: number;
  readonly root: SemanticInventoryNodeV1<T> | undefined;
  readonly rootId: `b3:${string}`;
}

type SemanticInventorySnapshotNodeV1<T> =
  | SemanticInventoryLeafV1<T>
  | Readonly<{
      kind: "branch";
      id: `b3:${string}`;
      children: readonly (SemanticInventorySnapshotNodeV1<T> | null)[];
    }>;

export interface SemanticInventorySnapshotV1<T> extends Omit<
  PersistentSemanticInventoryV1<T>,
  "root"
> {
  readonly root: SemanticInventorySnapshotNodeV1<T> | null;
}

const SNAPSHOT_NODES = new WeakMap<object, SemanticInventorySnapshotNodeV1<unknown>>();
export function semanticInventorySnapshotV1<T>(
  inventory: PersistentSemanticInventoryV1<T>,
): SemanticInventorySnapshotV1<T> {
  const node = (
    value: SemanticInventoryNodeV1<T> | undefined,
  ): SemanticInventorySnapshotNodeV1<T> | null => {
    if (value === undefined) return null;
    if (value.kind === "leaf") return value;
    const prior = SNAPSHOT_NODES.get(value);
    if (prior !== undefined) return prior as SemanticInventorySnapshotNodeV1<T>;
    const result = Object.freeze({
      kind: "branch" as const,
      id: value.id,
      children: Object.freeze(value.children.map(node)),
    });
    SNAPSHOT_NODES.set(value, result);
    return result;
  };
  return { ...inventory, root: node(inventory.root) };
}

export function restoreSemanticInventoryV1<T>(
  snapshot: SemanticInventorySnapshotV1<T>,
): PersistentSemanticInventoryV1<T> {
  const node = (
    value: SemanticInventorySnapshotNodeV1<T> | null,
  ): SemanticInventoryNodeV1<T> | undefined =>
    value === null
      ? undefined
      : value.kind === "leaf"
        ? value
        : Object.freeze({
            kind: "branch",
            id: value.id,
            children: Object.freeze(value.children.map(node)),
          });
  return Object.freeze({ ...snapshot, root: node(snapshot.root) });
}

export interface SemanticInventoryOwnerMutationV1<T> {
  readonly owner: string;
  readonly provenanceId: string;
  readonly rows: readonly T[];
  readonly reasons: readonly SemanticInventoryInvalidationReasonV1[];
}

type SemanticInventoryInvalidationReasonV1 =
  | Readonly<{ kind: "cold-construction" }>
  | Readonly<{ kind: "source-content" | "asset-content"; owner: string }>
  | Readonly<{
      kind: "semantic-reference";
      owner: string;
      source: string;
    }>
  | Readonly<{ kind: "resolution-change"; owner: string }>
  | Readonly<{
      kind: "dependency";
      owner: string;
      dependency: string;
      dependencyKind: "module" | "stylesheet";
    }>
  | Readonly<{
      kind: "correspondence-endpoint";
      owner: string;
      counterpart: string;
    }>;

export function emptySemanticInventoryWork(): SemanticInventoryWork {
  return Object.freeze({
    inventoryOwnerLookups: 0,
    inventoryRowsRead: 0,
    inventoryRowsHashed: 0,
    inventoryPathHashes: 0,
    inventoryNodeHashes: 0,
    inventoryNodesRead: 0,
    inventoryNodesReused: 0,
    inventoryNodesWritten: 0,
    inventoryChildSlotsRead: 0,
    inventoryComparisons: 0,
  });
}

function hash(value: unknown): `b3:${string}` {
  return hashCanonicalId("b3:", UTF8.encode(canonicalJson(value)));
}

function routeFor(domain: string, owner: string, observe: SemanticInventoryObserver): string {
  observe("inventoryPathHashes");
  return hash(["private-semantic-inventory-path-v1", domain, owner]).slice(3);
}

function leaf<T>(
  domain: string,
  mutation: SemanticInventoryOwnerMutationV1<T>,
  route: string,
  observe: SemanticInventoryObserver,
): SemanticInventoryLeafV1<T> | undefined {
  if (mutation.rows.length === 0) return undefined;
  for (let index = 0; index < mutation.rows.length; index += 1) {
    observe("inventoryRowsRead");
    observe("inventoryRowsHashed");
  }
  observe("inventoryNodeHashes");
  observe("inventoryNodesWritten");
  return Object.freeze({
    kind: "leaf",
    id: hash([
      "private-semantic-inventory-leaf-v1",
      domain,
      mutation.owner,
      mutation.provenanceId,
      mutation.rows,
    ]),
    route,
    owner: mutation.owner,
    provenanceId: mutation.provenanceId,
    rows: mutation.rows,
  });
}

function child<T>(
  node: SemanticInventoryNodeV1<T> | undefined,
  slot: number,
  depth: number,
  observe: SemanticInventoryObserver,
): SemanticInventoryNodeV1<T> | undefined {
  if (node === undefined) return undefined;
  observe("inventoryChildSlotsRead");
  return node.kind === "branch"
    ? node.children[slot]
    : Number.parseInt(node.route[depth]!, 16) === slot
      ? node
      : undefined;
}

function branch<T>(
  domain: string,
  children: readonly (SemanticInventoryNodeV1<T> | undefined)[],
  observe: SemanticInventoryObserver,
): SemanticInventoryNodeV1<T> | undefined {
  let only: SemanticInventoryNodeV1<T> | undefined;
  let count = 0;
  for (const node of children) {
    observe("inventoryChildSlotsRead");
    if (node !== undefined) {
      count += 1;
      only = node;
    }
  }
  if (count === 0) return undefined;
  if (count === 1 && only?.kind === "leaf") return only;
  observe("inventoryNodeHashes");
  const childIds = children.map((node) => {
    observe("inventoryChildSlotsRead");
    return node?.id ?? null;
  });
  observe("inventoryNodesWritten");
  return Object.freeze({
    kind: "branch",
    id: hash(["private-semantic-inventory-branch-v1", domain, childIds]),
    children: Object.freeze(children),
  });
}

function inventory<T>(
  domain: string,
  root: SemanticInventoryNodeV1<T> | undefined,
  ownerCount: number,
  rowCount: number,
): PersistentSemanticInventoryV1<T> {
  return Object.freeze({
    revision: 1,
    domain,
    ownerCount,
    rowCount,
    root,
    rootId: root?.id ?? hash(["private-semantic-inventory-empty-v1", domain]),
  });
}

function assertExactInvalidation<T>(mutation: SemanticInventoryOwnerMutationV1<T>): void {
  if (
    mutation.reasons.length === 0 ||
    mutation.reasons.some(
      (reason) => reason.kind !== "cold-construction" && reason.owner !== mutation.owner,
    )
  ) {
    throw new TypeError("semantic inventory update requires exact typed owner invalidation");
  }
}

/** Cold construction. Callers must supply canonical owner order and canonical rows. */
export function buildSemanticInventoryV1<T>(
  domain: string,
  owners: readonly SemanticInventoryOwnerMutationV1<T>[],
  observe: SemanticInventoryObserver = () => {},
): PersistentSemanticInventoryV1<T> {
  const seenOwners = new Set<string>();
  const leaves: SemanticInventoryLeafV1<T>[] = [];
  let rowCount = 0;
  for (const owner of owners) {
    assertExactInvalidation(owner);
    if (seenOwners.has(owner.owner)) {
      throw new TypeError(`duplicate semantic inventory owner: ${owner.owner}`);
    }
    seenOwners.add(owner.owner);
    const route = routeFor(domain, owner.owner, observe);
    const next = leaf(domain, owner, route, observe);
    if (next !== undefined) {
      leaves.push(next);
      rowCount += owner.rows.length;
    }
  }

  const build = (
    candidates: readonly SemanticInventoryLeafV1<T>[],
    depth: number,
  ): SemanticInventoryNodeV1<T> | undefined => {
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    if (depth === candidates[0]!.route.length) {
      throw new TypeError("semantic inventory owner hash collision");
    }
    const groups = Array.from({ length: 16 }, (): SemanticInventoryLeafV1<T>[] => []);
    for (const candidate of candidates) {
      groups[Number.parseInt(candidate.route[depth]!, 16)]!.push(candidate);
    }
    return branch(
      domain,
      groups.map((group) => build(group, depth + 1)),
      observe,
    );
  };

  return inventory(domain, build(leaves, 0), leaves.length, rowCount);
}

/** Copies only one authenticated radix path and shares every untouched child. */
export function updateSemanticInventoryOwnerV1<T>(
  before: PersistentSemanticInventoryV1<T>,
  mutation: SemanticInventoryOwnerMutationV1<T>,
  observe: SemanticInventoryObserver = () => {},
): PersistentSemanticInventoryV1<T> {
  assertExactInvalidation(mutation);
  const route = routeFor(before.domain, mutation.owner, observe);
  // One mutation performs one addressed owner lookup even when the route is
  // absent, deletion is a no-op, or traversal later fails.
  observe("inventoryOwnerLookups");
  let priorRows = 0;
  let existed = false;
  const visit = (
    node: SemanticInventoryNodeV1<T> | undefined,
    depth: number,
  ): SemanticInventoryNodeV1<T> | undefined => {
    if (node !== undefined) observe("inventoryNodesRead");
    if (node === undefined) return leaf(before.domain, mutation, route, observe);
    if (node.kind === "leaf") {
      observe("inventoryComparisons");
      if (node.owner === mutation.owner) {
        existed = true;
        priorRows = node.rows.length;
        if (node.provenanceId === mutation.provenanceId && node.rows === mutation.rows) {
          observe("inventoryNodesReused");
          return node;
        }
        const next = leaf(before.domain, mutation, route, observe);
        if (next?.id === node.id) {
          observe("inventoryNodesReused");
          return node;
        }
        return next;
      }
      if (mutation.rows.length === 0) return node;
      if (depth === route.length) {
        throw new TypeError("semantic inventory owner hash collision");
      }
    }
    const slot = Number.parseInt(route[depth]!, 16);
    const children = Array.from({ length: 16 }, (_, index) => child(node, index, depth, observe));
    const prior = children[slot];
    children[slot] = visit(prior, depth + 1);
    if (children[slot] === prior) {
      observe("inventoryNodesReused");
      return node;
    }
    return branch(before.domain, children, observe);
  };
  const root = visit(before.root, 0);
  if (root === before.root) return before;
  const hasAfter = mutation.rows.length > 0;
  return inventory(
    before.domain,
    root,
    before.ownerCount + (existed ? 0 : hasAfter ? 1 : 0) - (existed && !hasAfter ? 1 : 0),
    before.rowCount - priorRows + mutation.rows.length,
  );
}

export function lookupSemanticInventoryOwnerV1<T>(
  inventoryValue: PersistentSemanticInventoryV1<T>,
  owner: string,
  observe: SemanticInventoryObserver = () => {},
): SemanticInventoryLeafV1<T> | undefined {
  const route = routeFor(inventoryValue.domain, owner, observe);
  let node = inventoryValue.root;
  let depth = 0;
  while (node !== undefined) {
    observe("inventoryNodesRead");
    if (node.kind === "leaf") {
      observe("inventoryComparisons");
      observe("inventoryOwnerLookups");
      return node.owner === owner ? node : undefined;
    }
    node = child(node, Number.parseInt(route[depth]!, 16), depth, observe);
    depth += 1;
  }
  observe("inventoryOwnerLookups");
  return undefined;
}
