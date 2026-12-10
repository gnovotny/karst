/**
 * Shape-marker atoms other than the execution tier (`./tier.ts`).
 *
 * Generator, async, and async-generator are SHAPES of function, not tiers:
 * `atoms = [name, flavor]` where flavor is one of those markers. Shape and
 * tier never co-occur — `lowerServerFunction` refuses a generator on its own —
 * so `atoms[1]` holds at most one of them.
 */
import {
  Arrow,
  ChainCall,
  ChainIndex,
  ChainMember,
  ComponentDecl,
  FuncDecl,
  FunctionExpr,
  Ident,
  VarDecl,
} from "./generated/nodes.gen";
import type { AtomNodeOfFamily, NodeLike } from "./schema/node-family";

export const GENERATOR_ATOM = "generator";
export const ASYNC_ATOM = "async";
export const ASYNC_GENERATOR_ATOM = "async-generator";
export const FOR_AWAIT_ATOM = "await";
/** `yield* <expr>`: the one optional Yield atom. Delegation requires an operand. */
export const YIELD_DELEGATE_ATOM = "delegate";
/**
 * `const Card = (props) => …`: a `ComponentDecl` authored as an arrow `const`. It keeps
 * the arrow's semantics after print: no hoisting (early use is a TDZ error), lexical `this` and
 * `arguments`, and `new` throws.
 */
export const ARROW_COMPONENT_ATOM = "arrow";
/**
 * A module declaration whose binding is initialized before any module statement runs: a
 * `function` declaration, a named server declaration, or a `function`-spelled component. An
 * arrow component, like any `const`, is initialized when its statement runs.
 */
export function isHoistedDeclaration(node: NodeLike): boolean {
  return (
    node.kind === "FuncDecl" ||
    node.kind === "InlineServerCallableDecl" ||
    (ComponentDecl.is(node) && !ComponentDecl.arrow(node))
  );
}
/**
 * The function a module or block declaration names: a `FuncDecl` itself, or the arrow or function
 * expression a `const name = …` binds (an arrow `const` stays a `VarDecl`). A reader that
 * finds a function by name reads it through this, whichever spelling declared it.
 */
export function declaredFunction<F extends AtomNodeOfFamily<F>>(
  node: AtomNodeOfFamily<F>,
): (F & { readonly kind: "FuncDecl" | "Arrow" | "FunctionExpr" }) | undefined {
  // A declaration is a node of its own children's family (`NormNode`, `DeclNode`, `ProtoNode`).
  if (FuncDecl.is(node)) return node as unknown as F & { readonly kind: "FuncDecl" };
  if (!VarDecl.is(node) || VarDecl.declKind(node) !== "const" || !Ident.is(VarDecl.target(node)))
    return undefined;
  const init = VarDecl.init(node);
  return init !== undefined && (Arrow.is(init) || FunctionExpr.is(init)) ? init : undefined;
}
/** `<const T>`: the one optional TypeParam modifier atom, after the name. */
export const TYPE_PARAM_CONST_ATOM = "const";
export const OPTIONAL_CHAIN_ATOM = "optional";
export const CONTINUOUS_CHAIN_ATOM = "continuous";
/** Postfix TypeScript assertions retained on their exact optional-chain step. */
export const CHAIN_NON_NULL_ATOM = "non-null";

/**
 * The callee name effects analysis evaluates a `CollectionDecl` with (`analyze.ts`
 * `collectionDeclaration`). Normalization refuses an authored reference that spells it
 * (KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE), so the name is never a binding, import, capability or ambient.
 */
export const COLLECTION_DECLARATION_CALLEE = "__t_collection_decl";

/** Undefined means a malformed suffix, never an instruction to erase it. */
export function chainNonNullAssertionCount(node: NodeLike): number | undefined {
  const suffix: readonly string[] | undefined = ChainMember.is(node)
    ? ChainMember.nonNullMarkers(node)
    : ChainIndex.is(node)
      ? ChainIndex.nonNullMarkers(node)
      : ChainCall.is(node)
        ? ChainCall.nonNullMarkers(node)
        : undefined;
  if (suffix === undefined) return undefined;
  return suffix.every((atom) => atom === CHAIN_NON_NULL_ATOM) ? suffix.length : undefined;
}

export const FUNCTION_FLAVOR_ATOMS = [
  "ordinary",
  GENERATOR_ATOM,
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
] as const;

export const OPTIONAL_CHAIN_MODE_ATOMS = [OPTIONAL_CHAIN_ATOM, CONTINUOUS_CHAIN_ATOM] as const;

export const isGeneratorFunction = (node: NodeLike): boolean => {
  const flavor = FuncDecl.is(node) ? FuncDecl.flavor(node) : undefined;
  return flavor === GENERATOR_ATOM || flavor === ASYNC_GENERATOR_ATOM;
};
