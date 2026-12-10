/** Collection declaration recognition shared by pre-hash and hashed trees.
 * Import provenance lowers the authored helper to one canonical callee atom. */
import type { NormKind } from "@karst/nf-core";
import {
  CollectionDecl,
  ExprStmt,
  Ident,
  StrLit,
  VarDecl,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";
/** A pre-hash or hashed NF node (`ProtoNode`, `NormNode`). */
export interface DeclShapeNode {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: ReadonlyArray<DeclShapeNode>;
}

/** True for the canonical collection declaration after import provenance lowering. */
export function isEntityDecl(node: DeclShapeNode): boolean {
  return collectionDeclarationCall(node) !== undefined;
}

/** The declaration's marker call; a standalone declaration creates no binding. */
export function collectionDeclarationCall<T extends DeclShapeNode>(
  node: T,
): SplitNodeOf<"CollectionDecl", T["children"][number]> | undefined {
  const call: DeclShapeNode | undefined = VarDecl.is(node)
    ? VarDecl.init(node)
    : ExprStmt.is(node)
      ? ExprStmt.expression(node)
      : undefined;
  // `call` is a child of `node`, so it belongs to `T`'s node family.
  return call !== undefined && CollectionDecl.is(call)
    ? (call as SplitNodeOf<"CollectionDecl", T["children"][number]>)
    : undefined;
}

/**
 * Declared name of a VarDecl-shaped node (its `target` Ident).
 *
 * Defence in depth. Normalization refuses pattern-bound collection declarations
 * KST_MALFORMED_WIRE_INPUT before any honest caller reaches here, but a hand-built or
 * already-admitted graph can still carry a pattern binder. Reading a name
 * off an `ArrayPattern` yields `undefined`, and the admission gate then throws
 * an UNCODED `Cannot read properties of undefined (reading 'length')`. Refuse
 * with the same code the lowering uses instead.
 */
export function declName(node: DeclShapeNode): string {
  // A standalone collection declaration (`ExprStmt`) has no binder: its expression is reported.
  const binder: DeclShapeNode | undefined = VarDecl.is(node)
    ? VarDecl.target(node)
    : ExprStmt.is(node)
      ? ExprStmt.expression(node)
      : undefined;
  if (binder === undefined || !Ident.is(binder)) {
    throw new DeclShapeError(
      `KST_MALFORMED_WIRE_INPUT: declaration name must be a bare identifier, not ${binder?.kind ?? "a missing binder"}`,
    );
  }
  return Ident.name(binder);
}

/**
 * `decl-shape.ts` is imported by both the ProtoNode and NormNode populations
 * and may not depend on either's error type. `code` is what every diagnostic
 * boundary reads, so carrying it as an own field is enough.
 */
class DeclShapeError extends Error {
  readonly code = "KST_MALFORMED_WIRE_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "DeclShapeError";
  }
}

/**
 * Atom[0]-named top-level kinds whose printed value binding can shadow ambient
 * `declare const <Tag>` when the same file uses snapshot tag `<Name>` (KST_GENERATED_NAME_COLLISION
 * file-scoped check in project.ts). VarDecl (Ident-child name) is handled at
 * the call site.
 *
 * Excludes `ComponentDecl`: that kind *is* the file-scope component definition
 * for its own tag (resolution: file scope → imports → catalog), not a
 * shadow of a snapshot surface. Export-map / free-ref membership uses
 * the broader `ATOM0_NAMED_DECL_KINDS` instead.
 */
export const SNAPSHOT_TAG_SHADOW_ATOM0_DECL_KINDS: ReadonlySet<string> = new Set([
  "FuncDecl",
  // A top-level callable is an ordinary value binding.
  // Split kind: InlineServerFunction cannot reach here (an expression, never a module-level declaration).
  "InlineServerCallableDecl",
  // Native Solid data declarations are ordinary callable value bindings.
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  // A class is an ordinary value binding (and a type).
  "ClassDecl",
  // An enum is an ordinary value binding (and a type).
  "EnumDecl",
]);

/**
 * Top-level declaration kinds whose declared name is `atom[0]` (FuncDecl shape)
 * rather than VarDecl's Ident child, plus an optional `exported` flag.
 *
 * One authority for module-scope free-ref binding (free-refs.ts) and each module's
 * exported names (project.ts). Superset of `SNAPSHOT_TAG_SHADOW_ATOM0_DECL_KINDS`
 * plus `ComponentDecl` — same name-carrier species, identity `path#name` whether
 * exported or private. Snapshot-tag
 * collision membership is the narrower shadow set above; the element id/decl
 * collision reserve uses this full set.
 */
export const ATOM0_NAMED_DECL_KINDS: ReadonlySet<string> = new Set([
  ...SNAPSHOT_TAG_SHADOW_ATOM0_DECL_KINDS,
  "ComponentDecl",
]);

/**
 * A module-level bare string statement. The printer emits every leading one
 * as the directive prologue; normalization refuses a directive string that a
 * scan reads (`"use interpreter"`, …) when it was not in the source prologue.
 */
export function isModuleDirectiveNode(node: DeclShapeNode): boolean {
  return ExprStmt.is(node) && StrLit.is(ExprStmt.expression(node));
}

export type CommitDirectiveV1 = "use autocommit" | "use transaction";

/** A string statement that chooses a function's commit mode. */
export function isCommitDirectiveV1(text: string): text is CommitDirectiveV1 {
  return text === "use autocommit" || text === "use transaction";
}
