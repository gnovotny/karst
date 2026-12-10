/**
 * The type walker: names used inside type nodes.
 *
 * A scope walker (renaming, import derivation, lift canonicalization) walks runtime children with
 * the walker API (`./walk.ts`) and hands each type-edge child here. Two namespaces apply below the
 * edge:
 * - `TypeRef` names a type: it resolves among type parameters, `infer` names, mapped keys, module
 *   type aliases and interfaces, and imports. A local value never shadows it.
 * - `TypeQuery` (`typeof x`) and `ComputedName` (`[KEY]`, `[Symbol.iterator]`) name values: they
 *   resolve among value bindings, parameters included (`function f(a: number): typeof a`).
 *
 * Binders inside the walked subtree resolve here, with TypeScript's scopes: a signature's type
 * parameters bind over that signature, and its parameters over it except its type parameter list (a
 * computed member name resolves outside both); an `infer` name binds over the true branch of the
 * nearest conditional whose `extends` clause holds it; a mapped key binds over its mapped type.
 * Each use reports the inner binder that binds it, or none; the scope walker resolves a free use
 * against its own scope, using `declaredTypeParamNames` for the type parameters of the enclosing
 * value declarations.
 *
 * `as const` is `TypeRef(["const"])` in an `AsExpr`'s `TypeAnn`: a const assertion, not a name.
 * `ImportType` names a module specifier, not a binding; `typeof this` and a type predicate's
 * subject name no binding either.
 */
import {
  AsExpr,
  CallSig,
  ClassDecl,
  ComponentDecl,
  ComputedMethodSig,
  ComputedName,
  ComputedSetterSig,
  ConditionalType,
  ConstructSig,
  ConstructorType,
  FunctionLike,
  FunctionType,
  IndexSig,
  InferType,
  InlineServerFunction,
  InterfaceDecl,
  MappedType,
  MethodSig,
  Param,
  ParamList,
  PatternParam,
  SetterSig,
  TypeAliasDecl,
  TypeAnn,
  TypeParam,
  TypeParams,
  TypeQuery,
  TypeRef,
} from "../generated/nodes.gen";
import { bindingNames } from "../binding-names";
import type { NodeLike } from "./node-family";
import { childAt, childCount, isMetadataChild, forEachChild, mapChildren } from "./walk";

/** The namespace a name below the type edge resolves in. */
export type TypeNamespace = "type" | "value";

/** What binds a name inside a walked type subtree. */
export type TypeBinderKind = "type-parameter" | "infer" | "mapped-key" | "parameter";

/** A node the type walker reads: kind, atoms and children (`NormNode`, `ProtoNode`, plain NF). */
export type TypeWalkNode = NodeLike;

/** One name use inside a type subtree: the first segment of an entity name. */
export interface TypeNameUse<N extends TypeWalkNode = TypeWalkNode> {
  /** The `TypeRef`, `TypeQuery` or `ComputedName` that spells the name. */
  readonly node: N;
  /** Child-index path from the walked root to `node`. */
  readonly path: readonly number[];
  readonly namespace: TypeNamespace;
  /** The first segment: `A` of `A.B<C>`, `x` of `typeof x.y`, `Symbol` of `[Symbol.iterator]`. */
  readonly name: string;
  /** The binder inside the walked subtree that binds `name`; undefined when it is free there. */
  readonly boundBy: TypeBinderKind | undefined;
}

/**
 * The new first segment for a use, or undefined to keep it. Called for every use, bound or free;
 * a rename of a bound use is the caller's choice.
 */
export type TypeNameRename<N extends TypeWalkNode> = (use: TypeNameUse<N>) => string | undefined;

/**
 * Rebuild `node` with `children` (each already rebuilt) and, for a renamed use, its new name
 * segments (`renamed` is undefined otherwise, and the node keeps its atoms).
 */
export type TypeNodeRebuild<N extends TypeWalkNode> = (
  node: N,
  children: readonly N[],
  renamed: readonly string[] | undefined,
) => N;

interface Frame {
  readonly namespace: TypeNamespace;
  readonly kind: TypeBinderKind;
  readonly names: readonly string[];
  readonly next: Frame | undefined;
}

function boundBy(
  frames: Frame | undefined,
  namespace: TypeNamespace,
  name: string,
): TypeBinderKind | undefined {
  for (let frame = frames; frame !== undefined; frame = frame.next) {
    if (frame.namespace === namespace && frame.names.includes(name)) return frame.kind;
  }
  return undefined;
}

const push = (
  frames: Frame | undefined,
  namespace: TypeNamespace,
  kind: TypeBinderKind,
  names: readonly string[],
): Frame | undefined => (names.length === 0 ? frames : { namespace, kind, names, next: frames });

/** Names a type parameter list binds. */
function typeParamNames(list: TypeWalkNode | undefined): readonly string[] {
  if (list === undefined || !TypeParams.is(list)) return [];
  return TypeParams.params(list as never).map((param: TypeWalkNode) =>
    TypeParam.name(param as never),
  );
}

/** Names a signature's parameter list binds: parameter names and pattern binders. */
function parameterNames(list: TypeWalkNode | undefined): readonly string[] {
  if (list === undefined || !ParamList.is(list)) return [];
  const names: string[] = [];
  for (const param of ParamList.params(list as never) as readonly TypeWalkNode[]) {
    if (Param.is(param)) names.push(Param.name(param as never));
    else if (PatternParam.is(param))
      names.push(...bindingNames(PatternParam.pattern(param as never)));
  }
  return names;
}

/**
 * The type parameter names a value or erased declaration declares (a function, component, class,
 * type alias or interface). They bind over every child of the declaration: its other type
 * parameters' constraints and defaults, its annotations, its return type and its body; a class's
 * over its heritage type arguments, its `implements` clauses and its members' annotations and
 * bodies. A component's declarator type is the exception ({@link declaredTypeParamNamesForChild}).
 */
export function declaredTypeParamNames(node: TypeWalkNode): readonly string[] {
  if (InlineServerFunction.is(node))
    return typeParamNames(InlineServerFunction.typeParams(node as never));
  if (FunctionLike.is(node)) return typeParamNames(FunctionLike.typeParams(node as never));
  if (ComponentDecl.is(node)) return typeParamNames(ComponentDecl.typeParams(node as never));
  if (TypeAliasDecl.is(node)) return typeParamNames(TypeAliasDecl.typeParams(node as never));
  if (InterfaceDecl.is(node)) return typeParamNames(InterfaceDecl.typeParams(node as never));
  if (ClassDecl.is(node)) return typeParamNames(ClassDecl.typeParams(node as never));
  return [];
}

/**
 * {@link declaredTypeParamNames} as child `childIndex` of `node` sees them: none at a component's
 * declarator type, which `const Name: T = <T,>(props) => …` reads in the scope around the
 * declaration.
 */
export function declaredTypeParamNamesForChild(
  node: TypeWalkNode,
  childIndex: number,
): readonly string[] {
  return ComponentDecl.is(node) && childIndex === ComponentDecl.slots.declaratorType
    ? []
    : declaredTypeParamNames(node);
}

/** The namespace and name segments a node uses, or undefined for a node that names nothing. */
function nameOf(
  node: TypeWalkNode,
): { readonly namespace: TypeNamespace; readonly segments: readonly string[] } | undefined {
  if (TypeRef.is(node)) return { namespace: "type", segments: TypeRef.name(node as never) };
  if (TypeQuery.is(node)) {
    const segments: readonly string[] = TypeQuery.name(node as never);
    // `typeof this` names the receiver, not a binding.
    return segments[0] === "this" ? undefined : { namespace: "value", segments };
  }
  if (ComputedName.is(node))
    return { namespace: "value", segments: ComputedName.name(node as never) };
  return undefined;
}

/**
 * `infer` names a conditional's `extends` clause `node` declares: every `InferType` below it except
 * those in a nested conditional's own `extends` clause, which that conditional binds.
 */
function inferNames(node: TypeWalkNode, out: string[]): string[] {
  if (InferType.is(node)) out.push(InferType.name(node as never));
  const nested = ConditionalType.is(node);
  forEachChild(node, (child, index) => {
    if (!nested || index !== ConditionalType.slots.extends) inferNames(child as TypeWalkNode, out);
  });
  return out;
}

/** The frames each child of `node` sees, as a function of the child index. */
function childFrames(
  node: TypeWalkNode,
  frames: Frame | undefined,
): (index: number) => Frame | undefined {
  const same = (): Frame | undefined => frames;
  if (
    FunctionType.is(node) ||
    ConstructorType.is(node) ||
    MethodSig.is(node) ||
    CallSig.is(node) ||
    ConstructSig.is(node) ||
    ComputedMethodSig.is(node)
  ) {
    // Signature kinds share `params` and `typeParams` accessors through `FunctionType`'s layout,
    // except the computed method, whose name precedes them.
    const computed = ComputedMethodSig.is(node);
    const params = computed ? ComputedMethodSig.params(node as never) : signatureParams(node);
    const typeParams = computed
      ? ComputedMethodSig.typeParams(node as never)
      : signatureTypeParams(node);
    const typeParamsSlot = computed
      ? ComputedMethodSig.slots.typeParams
      : FunctionType.slots.typeParams;
    const typeFrames = push(frames, "type", "type-parameter", typeParamNames(typeParams));
    const inner = push(typeFrames, "value", "parameter", parameterNames(params));
    if (inner === frames) return same;
    return (index) =>
      computed && index === ComputedMethodSig.slots.name
        ? frames
        : index === typeParamsSlot
          ? typeFrames
          : inner;
  }
  if (SetterSig.is(node) || ComputedSetterSig.is(node) || IndexSig.is(node)) {
    const computed = ComputedSetterSig.is(node);
    const params = computed
      ? ComputedSetterSig.params(node as never)
      : SetterSig.is(node)
        ? SetterSig.params(node as never)
        : IndexSig.params(node as never);
    const inner = push(frames, "value", "parameter", parameterNames(params));
    if (inner === frames) return same;
    return computed
      ? (index) => (index === ComputedSetterSig.slots.name ? frames : inner)
      : () => inner;
  }
  if (MappedType.is(node)) {
    const inner = push(frames, "type", "mapped-key", [MappedType.key(node as never)]);
    return () => inner;
  }
  if (ConditionalType.is(node)) {
    const inner = push(
      frames,
      "type",
      "infer",
      inferNames(ConditionalType.extends(node as never), []),
    );
    if (inner === frames) return same;
    return (index) => (index === ConditionalType.slots.whenTrue ? inner : frames);
  }
  return same;
}

function signatureParams(node: TypeWalkNode): TypeWalkNode {
  if (FunctionType.is(node)) return FunctionType.params(node as never);
  if (ConstructorType.is(node)) return ConstructorType.params(node as never);
  if (MethodSig.is(node)) return MethodSig.params(node as never);
  if (CallSig.is(node)) return CallSig.params(node as never);
  return ConstructSig.params(node as never);
}

function signatureTypeParams(node: TypeWalkNode): TypeWalkNode | undefined {
  if (FunctionType.is(node)) return FunctionType.typeParams(node as never);
  if (ConstructorType.is(node)) return ConstructorType.typeParams(node as never);
  if (MethodSig.is(node)) return MethodSig.typeParams(node as never);
  if (CallSig.is(node)) return CallSig.typeParams(node as never);
  return ConstructSig.typeParams(node as never);
}

/** The `TypeRef(["const"])` of an `as const` assertion, when `root` is that assertion's `TypeAnn`. */
function constAssertionOf(
  parent: TypeWalkNode,
  index: number,
  root: TypeWalkNode,
): TypeWalkNode | undefined {
  if (!AsExpr.is(parent) || index !== AsExpr.slots.type || !TypeAnn.is(root)) return undefined;
  const type: TypeWalkNode = TypeAnn.type(root as never);
  if (!TypeRef.is(type) || childCount(type) !== 0) return undefined;
  const name: readonly string[] = TypeRef.name(type as never);
  return name.length === 1 && name[0] === "const" ? type : undefined;
}

class TypeNameWalk<N extends TypeWalkNode> {
  readonly #path: number[] = [];

  constructor(
    readonly visit: TypeNameRename<N>,
    readonly rebuild: TypeNodeRebuild<N> | undefined,
    readonly skip: TypeWalkNode | undefined,
  ) {}

  walk(node: N, frames: Frame | undefined): N {
    let renamed: readonly string[] | undefined;
    const named = node === this.skip ? undefined : nameOf(node);
    if (named !== undefined) {
      const name = named.segments[0]!;
      const next = this.visit({
        node,
        path: [...this.#path],
        namespace: named.namespace,
        name,
        boundBy: boundBy(frames, named.namespace, name),
      });
      if (next !== undefined && next !== name) renamed = [next, ...named.segments.slice(1)];
    }
    const framesOf = childFrames(node, frames);
    if (this.rebuild === undefined) {
      for (let index = 0; index < childCount(node); index += 1) {
        if (isMetadataChild(node, index)) continue;
        this.#path.push(index);
        this.walk(childAt(node, index) as N, framesOf(index));
        this.#path.pop();
      }
      return node;
    }
    const children = mapChildren(node, (child, index) => {
      if (isMetadataChild(node, index)) return child as N;
      this.#path.push(index);
      try {
        return this.walk(child as N, framesOf(index));
      } finally {
        this.#path.pop();
      }
    });
    return this.rebuild(node, children, renamed);
  }
}

/**
 * Visit every name use in `root`, a node at or below a type edge (a `TypeAnn`, `TypeParams`,
 * `TypeArgs`, interface member list, type node or signature parameter).
 */
export function forEachTypeNameIn<N extends TypeWalkNode>(
  root: N,
  visit: (use: TypeNameUse<N>) => void,
): void {
  new TypeNameWalk<N>(
    (use) => {
      visit(use);
      return undefined;
    },
    undefined,
    undefined,
  ).walk(root, undefined);
}

/**
 * Visit every name use below the type-edge child `index` of `parent` (`isTypeEdgeChild`). Paths
 * start at that child. An `as const` assertion is no use.
 */
export function forEachTypeName<N extends TypeWalkNode>(
  parent: N,
  index: number,
  visit: (use: TypeNameUse<N>) => void,
): void {
  const root = childAt(parent, index) as N;
  new TypeNameWalk<N>(
    (use) => {
      visit(use);
      return undefined;
    },
    undefined,
    constAssertionOf(parent, index, root),
  ).walk(root, undefined);
}

/**
 * Rebuild `root` (at or below a type edge) bottom-up, every node through `rebuild`, renaming the
 * first segment of each use for which `rename` returns a name.
 */
export function mapTypeNamesIn<N extends TypeWalkNode>(
  root: N,
  rename: TypeNameRename<N>,
  rebuild: TypeNodeRebuild<N>,
): N {
  return new TypeNameWalk<N>(rename, rebuild, undefined).walk(root, undefined);
}

/**
 * Rebuild the type-edge child `index` of `parent` as `mapTypeNamesIn` does. An `as const`
 * assertion is never renamed.
 */
export function mapTypeNames<N extends TypeWalkNode>(
  parent: N,
  index: number,
  rename: TypeNameRename<N>,
  rebuild: TypeNodeRebuild<N>,
): N {
  const root = childAt(parent, index) as N;
  return new TypeNameWalk<N>(rename, rebuild, constAssertionOf(parent, index, root)).walk(
    root,
    undefined,
  );
}
