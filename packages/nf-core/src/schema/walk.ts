/**
 * NF child walks (docs/specs/nf-ir.md#node-model).
 *
 * Recursive walkers read children through these functions, never through `node.children`, so the
 * positional-access lint (`scripts/lint-nf-positional-access.mjs`) can tell a sanctioned walk from a positional read. Three walker groups use them:
 * - structural walkers (codec, hashing, equality, print, validation, comment attachment, copies)
 *   visit every child: `forEachChild`, `someChild`, `mapChildren`, or `childCount`/`childAt`;
 * - runtime-analysis walkers (scope, linking, qualification, JSX, effects, captures, fuel) never
 *   descend below a type edge or into metadata (a declaration's instance marker, a module's
 *   assembly record): `forEachRuntimeChild`, `someRuntimeChild`, or the index loop with
 *   `isRuntimeChild`;
 * - scope walkers (renaming, import derivation, lift canonicalization) walk the runtime children
 *   and hand each type-edge child (`isTypeEdgeChild`) to the type walker.
 *
 * A child index here is the raw stored index, the same index child-index paths use. These
 * functions read no layout: they do not replace named accessors, and `childAt` with a constant
 * index is a positional read the guard flags. `Missing` children are visited like any other.
 *
 * The callbacks take an optional `state` argument so a hot walker can pass a module-level
 * function and its state instead of allocating a closure per node; the index loop allocates
 * nothing either.
 */
import { METADATA_CHILD_MASK, TYPE_EDGE_CHILD_MASK } from "../generated/shape.gen";
import { IrError } from "../node";

/** Any node with a kind and children: `NormNode`, `ProtoNode` or a local node family. */
export interface WalkableNode {
  readonly kind: string;
  readonly children: readonly unknown[];
}

/** A child of `N`, in `N`'s node family. */
export type WalkChild<N extends WalkableNode> = N["children"][number];

/** `TYPE_EDGE_CHILD_MASK` value of a kind with no runtime child. */
const NO_RUNTIME_CHILD = -1;
/** Highest child index a mask bit names; later children are list members, never type edges. */
const MAX_MASK_INDEX = 30;

function typeEdgeMask(kind: string): number {
  const mask = (TYPE_EDGE_CHILD_MASK as Readonly<Record<string, number>>)[kind];
  // `typeof` also refuses inherited names such as `toString`.
  if (typeof mask !== "number")
    throw new IrError("KST_MALFORMED_WIRE_INPUT", `unknown kind ${kind}`);
  return mask;
}

const isMasked = (mask: number, index: number): boolean =>
  mask !== 0 &&
  (mask === NO_RUNTIME_CHILD || (index <= MAX_MASK_INDEX && (mask & (1 << index)) !== 0));

/**
 * The count of a node's children before a module's assembly record. The record is identity-bearing
 * metadata that stands in a list, as the module's last statement, so no mask bit names it.
 */
function countBeforeAssemblyRecord(node: WalkableNode): number {
  const count = node.children.length;
  return node.kind === "Module" &&
    count > 0 &&
    (node.children[count - 1] as WalkableNode).kind === "Assembly"
    ? count - 1
    : count;
}

/** Number of stored children (structural; every child, type edges and `Missing` included). */
export function childCount(node: WalkableNode): number {
  return node.children.length;
}

/** Child `index` (0 <= index < `childCount`), for an index loop; never with a constant index. */
export function childAt<N extends WalkableNode>(node: N, index: number): WalkChild<N> {
  return node.children[index] as WalkChild<N>;
}

/** Any node with atoms: the atom index reads below take one. */
export interface AtomNode {
  readonly atoms: readonly string[];
}

/** Number of atoms, for an index loop over every atom of any kind (a name-row diff). */
export function atomCount(node: AtomNode): number {
  return node.atoms.length;
}

/**
 * Atom `index` (0 <= index < `atomCount`), for an index a table recorded (a name row) or a loop;
 * never with a constant index: a named atom is read by its kind's accessor.
 */
export function atomAt(node: AtomNode, index: number): string | undefined {
  return node.atoms[index];
}

/**
 * The node at a child-index path below `root` (occurrence paths are raw child indexes), or
 * undefined when a step is not a child index of the node it reaches.
 */
export function nodeAtPath<N extends WalkableNode>(
  root: N,
  path: readonly number[],
): N | WalkChild<N> | undefined {
  let node: WalkableNode = root;
  for (let step = 0; step < path.length; step += 1) {
    const index = path[step]!;
    if (!Number.isInteger(index) || index < 0 || index >= childCount(node)) return undefined;
    node = childAt(node, index) as WalkableNode;
  }
  return node as N | WalkChild<N>;
}

/** Child `index` is outside every type edge; throws KST_MALFORMED_WIRE_INPUT for an unknown kind. */
export function isRuntimeChild(node: WalkableNode, index: number): boolean {
  return (
    !isMasked(
      typeEdgeMask(node.kind) | METADATA_CHILD_MASK[node.kind as keyof typeof METADATA_CHILD_MASK],
      index,
    ) && index < countBeforeAssemblyRecord(node)
  );
}

/** Child `index` is below a type edge: where a scope walker hands over to the type walker. */
export function isTypeEdgeChild(node: WalkableNode, index: number): boolean {
  return !isMetadataChild(node, index) && isMasked(typeEdgeMask(node.kind), index);
}

/** Metadata is never a type edge, including metadata on erased declarations. */
export function isMetadataChild(node: WalkableNode, index: number): boolean {
  const mask = METADATA_CHILD_MASK[node.kind as keyof typeof METADATA_CHILD_MASK];
  if (typeof mask !== "number")
    throw new IrError("KST_MALFORMED_WIRE_INPUT", `unknown kind ${node.kind}`);
  return isMasked(mask, index) || index >= countBeforeAssemblyRecord(node);
}

/**
 * `isTypeEdgeChild` for every child of one node, with the kind's mask read once: a hot structural
 * walker calls this per node and `isTypeEdgeIndex` per child. Throws KST_MALFORMED_WIRE_INPUT for an unknown kind.
 */
export function typeEdgeChildMask(node: WalkableNode): number {
  return typeEdgeMask(node.kind);
}

/** Child `index` of a node whose `typeEdgeChildMask` is `mask` is below a type edge. */
export function isTypeEdgeIndex(mask: number, index: number): boolean {
  return isMasked(mask, index);
}

/** Visit every child in stored order (structural walkers). */
export function forEachChild<N extends WalkableNode>(
  node: N,
  fn: (child: WalkChild<N>, index: number) => void,
): void;
export function forEachChild<N extends WalkableNode, S>(
  node: N,
  fn: (child: WalkChild<N>, index: number, state: S) => void,
  state: S,
): void;
export function forEachChild(
  node: WalkableNode,
  fn: (child: unknown, index: number, state: unknown) => void,
  state?: unknown,
): void {
  const children = node.children;
  for (let i = 0; i < children.length; i += 1) fn(children[i], i, state);
}

/** Visit every child outside a type edge, in stored order (runtime-analysis walkers). */
export function forEachRuntimeChild<N extends WalkableNode>(
  node: N,
  fn: (child: WalkChild<N>, index: number) => void,
): void;
export function forEachRuntimeChild<N extends WalkableNode, S>(
  node: N,
  fn: (child: WalkChild<N>, index: number, state: S) => void,
  state: S,
): void;
export function forEachRuntimeChild(
  node: WalkableNode,
  fn: (child: unknown, index: number, state: unknown) => void,
  state?: unknown,
): void {
  const mask =
    typeEdgeMask(node.kind) | METADATA_CHILD_MASK[node.kind as keyof typeof METADATA_CHILD_MASK];
  if (mask === NO_RUNTIME_CHILD) return;
  const children = node.children;
  const count = countBeforeAssemblyRecord(node);
  for (let i = 0; i < count; i += 1) {
    if (!isMasked(mask, i)) fn(children[i], i, state);
  }
}

/** Whether `test` holds for some child; stops at the first (structural walkers). */
export function someChild<N extends WalkableNode>(
  node: N,
  test: (child: WalkChild<N>, index: number) => boolean,
): boolean;
export function someChild<N extends WalkableNode, S>(
  node: N,
  test: (child: WalkChild<N>, index: number, state: S) => boolean,
  state: S,
): boolean;
export function someChild(
  node: WalkableNode,
  test: (child: unknown, index: number, state: unknown) => boolean,
  state?: unknown,
): boolean {
  const children = node.children;
  for (let i = 0; i < children.length; i += 1) if (test(children[i], i, state)) return true;
  return false;
}

/** Whether `test` holds for some child outside a type edge; stops at the first. */
export function someRuntimeChild<N extends WalkableNode>(
  node: N,
  test: (child: WalkChild<N>, index: number) => boolean,
): boolean;
export function someRuntimeChild<N extends WalkableNode, S>(
  node: N,
  test: (child: WalkChild<N>, index: number, state: S) => boolean,
  state: S,
): boolean;
export function someRuntimeChild(
  node: WalkableNode,
  test: (child: unknown, index: number, state: unknown) => boolean,
  state?: unknown,
): boolean {
  const mask =
    typeEdgeMask(node.kind) | METADATA_CHILD_MASK[node.kind as keyof typeof METADATA_CHILD_MASK];
  if (mask === NO_RUNTIME_CHILD) return false;
  const children = node.children;
  const count = countBeforeAssemblyRecord(node);
  for (let i = 0; i < count; i += 1) {
    if (!isMasked(mask, i) && test(children[i], i, state)) return true;
  }
  return false;
}

/**
 * Every child mapped in stored order, for rebuilders and copies. A rewriter that must leave
 * types alone maps type-edge children to themselves:
 * `mapChildren(n, (c, i) => isRuntimeChild(n, i) ? rewrite(c) : c)`.
 */
export function mapChildren<N extends WalkableNode, R>(
  node: N,
  fn: (child: WalkChild<N>, index: number) => R,
): R[] {
  const children = node.children;
  const out = new Array<R>(children.length);
  for (let i = 0; i < children.length; i += 1) out[i] = fn(children[i] as WalkChild<N>, i);
  return out;
}
