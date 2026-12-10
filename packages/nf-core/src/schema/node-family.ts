/**
 * Structural node types the generated accessors are written against. A node
 * family is a node type whose children are nodes of the
 * same family: hashed `NormNode`, or `@karst/nf-transform`'s pre-hash `ProtoNode`. Accessors take a node
 * of their literal kind and return children of the same family narrowed to the field's allowed
 * kinds, so `Block.statements(FuncDecl.body(node))` needs no cast and a `ProtoNode` stays one.
 */
import type { NormKind } from "../generated/kinds.gen";
import type { NormNode } from "../node";

/** Any NF-shaped node. */
export interface NodeLike {
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly children: readonly NodeLike[];
}

/**
 * A node whose children belong to the node family `F`. Helpers that read across kinds take
 * `NodeOfFamily<F>` with `F extends NodeOfFamily<F>` and infer `F` from `children`, not from the
 * node itself: a node narrowed by `kind` (`NormNodeOf<"Call">`) has `NormNode` children, so `F` is
 * `NormNode`, and a `ProtoNode` gives `ProtoNode`.
 */
export interface NodeOfFamily<F> {
  readonly kind: string;
  readonly children: readonly F[];
}

/** `NodeOfFamily` with atoms, for helpers that read them. */
export interface AtomNodeOfFamily<F> extends NodeOfFamily<F> {
  readonly atoms: readonly string[];
}

/** A node whose `kind` is the literal `K` (or one of a literal union). */
export interface KindNode<K extends string> extends NodeLike {
  readonly kind: K;
}

/** A child of `N`'s family narrowed to kinds `K`. */
export type ChildOf<N extends NodeLike, K extends string> = N["children"][number] & {
  readonly kind: K;
};

/**
 * A node of family `N` of kind `F` (the type of a parameter that holds one form of a
 * split kind, `SplitNodeOf<"PatternParam">` or `SplitNodeOf<"Param", ProtoNode>`).
 */
export type SplitNodeOf<F extends NormKind, N extends NodeLike = NormNode> = N & {
  readonly kind: F;
};

/**
 * `unknown` when a node of static type `N` can have kind `K`, otherwise a type no node has. The
 * `is` of a split kind intersects its parameter with this, so a guard that cannot succeed
 * (`MethodProp.is(n)` on a node already narrowed to `Prop`) is a compile error, not dead code.
 */
export type PossibleKind<N extends NodeLike, K extends string> = K extends N["kind"]
  ? unknown
  : { readonly cannotBeKind: K };
