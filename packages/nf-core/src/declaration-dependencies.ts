import { canonicalBytewiseCompare } from "@karst/crypto";

import { bindingNames } from "./binding-names";
import { isImmutableNfNode } from "./content-address";
import {
  canonicalDeclKey,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
  type DeclRecord,
} from "./decl-index";
import {
  ArrayPattern,
  Attr,
  Block,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  ComponentDecl,
  For,
  ForOf,
  FunctionLike,
  Ident,
  ImportMetaEnv,
  Index,
  Member,
  Missing,
  NumLit,
  ObjectPattern,
  OptionalChain,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  PropRead,
  StrLit,
  SwitchStmt,
  Try,
  VarDecl,
} from "./generated/nodes.gen";
import { childAt, childCount, isRuntimeChild } from "./schema/walk";
import { isIdentAtom } from "./schema/atom-grammar";
import { sharedLexicalBindingsForChild } from "./lexical-scope";
import { isDeclTarget, resolveBinding, type BindingResolution } from "./resolve-binding";

export type DeclarationReference = Readonly<{
  kind: "name" | "prop-read" | "member" | "call";
  name: string;
  path: readonly string[];
  /** Child-index path from the declaration node to this exact reference occurrence. */
  occurrencePath: readonly number[];
}>;

export interface DeclarationReferenceOptions {
  /**
   * Construction executes binding defaults; legacy capture admission did not
   * inspect them. Keep capture as the default so extracting this walker does
   * not silently widen capture authority.
   */
  readonly mode?: "capture" | "construction";
}

/**
 * The binding a Solid directive attribute applies: `tip` for `use:tip`, which Solid compiles to a
 * call of the in-scope value `tip`. Every other attribute name names no binding.
 */
export function jsxDirectiveNameV1(attrName: string): string | undefined {
  if (!attrName.startsWith("use:")) return undefined;
  const name = attrName.slice("use:".length);
  return isIdentAtom(name) ? name : undefined;
}

const COMPONENT_PROP_AUTHORITY = "\0karst:component-prop";
const COMPONENT_PROP_AUTHORITY_NAMES: ReadonlySet<string> = new Set([COMPONENT_PROP_AUTHORITY]);

/**
 * The names bound at a point of the walk: one layer per scope, so entering a scope costs its own
 * binders, not a copy of every enclosing one.
 */
type BoundNames = Pick<ReadonlySet<string>, "has">;

function withNames(bound: BoundNames, names: ReadonlySet<string>): BoundNames {
  return names.size === 0 ? bound : { has: (name) => names.has(name) || bound.has(name) };
}

function boundForChild(parent: DeclNode, childIndex: number, bound: BoundNames): BoundNames {
  return withNames(bound, sharedLexicalBindingsForChild(parent, childIndex));
}

/** A string or number literal key's text. */
function literalKey(node: DeclNode): string | undefined {
  return StrLit.is(node) ? StrLit.value(node) : NumLit.is(node) ? NumLit.value(node) : undefined;
}

function memberPath(
  node: DeclNode,
): { readonly name: string; readonly path: readonly string[] } | null {
  if (Ident.is(node)) {
    return { name: Ident.name(node), path: Object.freeze([]) };
  }
  if (Member.is(node)) {
    const base = memberPath(Member.object(node));
    return base === null
      ? null
      : { name: base.name, path: Object.freeze([...base.path, Member.name(node)]) };
  }
  if (Index.is(node)) {
    const base = memberPath(Index.object(node));
    const segment = literalKey(Index.index(node));
    return base === null || segment === undefined
      ? null
      : { name: base.name, path: Object.freeze([...base.path, segment]) };
  }
  return null;
}

function optionalChainPath(node: DeclNode): {
  readonly name: string;
  readonly path: readonly string[];
  readonly isCall: boolean;
} | null {
  if (!OptionalChain.is(node)) return null;
  const base = memberPath(OptionalChain.base(node));
  if (base === null) return null;
  const path: string[] = [...base.path];
  let isCall = false;
  const segmentCount = OptionalChain.segmentCount(node);
  for (let index = 0; index < segmentCount; index += 1) {
    const segment: DeclNode = OptionalChain.segment(node, index);
    if (ChainMember.is(segment)) {
      path.push(ChainMember.name(segment));
    } else if (ChainIndex.is(segment)) {
      const key = literalKey(ChainIndex.index(segment));
      if (key === undefined) return null;
      path.push(key);
    } else if (ChainCall.is(segment)) {
      if (index !== segmentCount - 1) return null;
      isCall = true;
    } else {
      return null;
    }
  }
  return { name: base.name, path: Object.freeze(path), isCall };
}

function collectCallRuntimeReferences(
  args: readonly DeclNode[],
  argSlot: (index: number) => number,
  bound: BoundNames,
  occurrencePath: readonly number[],
  out: DeclarationReference[],
  mode: "capture" | "construction",
): void {
  args.forEach((argument, index) => {
    collectDeclarationReferences(argument, bound, [...occurrencePath, argSlot(index)], out, mode);
  });
}

function collectDeclarationReferences(
  node: DeclNode,
  bound: BoundNames,
  occurrencePath: readonly number[],
  out: DeclarationReference[],
  mode: "capture" | "construction",
): void {
  const push = (
    kind: DeclarationReference["kind"],
    name: string,
    path: readonly string[] = Object.freeze([]),
  ): void => {
    out.push(
      Object.freeze({
        kind,
        name,
        path: Object.freeze([...path]),
        occurrencePath: Object.freeze([...occurrencePath]),
      }),
    );
  };
  // Kinds read through accessors, before the kind switch.
  if (FunctionLike.is(node)) {
    const inner = boundForChild(node, FunctionLike.slots.params, bound);
    const paramsPath = [...occurrencePath, FunctionLike.slots.params];
    if (mode === "construction") {
      ParamList.params(FunctionLike.params(node)).forEach((param, index) => {
        let target: DeclNode | undefined;
        let targetSlot = 0;
        let defaultValue: DeclNode | undefined;
        let defaultSlot = 0;
        if (Param.is(param)) {
          defaultValue = Param.default(param);
          defaultSlot = Param.slots.default;
        } else if (PatternParam.is(param)) {
          target = PatternParam.pattern(param);
          targetSlot = PatternParam.slots.pattern;
          defaultValue = PatternParam.default(param);
          defaultSlot = PatternParam.slots.default;
        } else {
          throw new Error(
            `declarationReferences: unknown parameter form ${(param as { readonly kind: string }).kind}`,
          );
        }
        if (target !== undefined) {
          collectBindingDefaultReferences(
            target,
            inner,
            [...paramsPath, index, targetSlot],
            out,
            mode,
          );
        }
        if (defaultValue !== undefined) {
          collectDeclarationReferences(
            defaultValue,
            inner,
            [...paramsPath, index, defaultSlot],
            out,
            mode,
          );
        }
      });
    }
    // The return type and type parameters are type edges: they hold no value references.
    collectDeclarationReferences(
      FunctionLike.body(node),
      inner,
      [...occurrencePath, FunctionLike.slots.body],
      out,
      mode,
    );
    return;
  }
  if (ComponentDecl.is(node)) {
    const blockIndex = ComponentDecl.bodySlot(node);
    const inner = withNames(boundForChild(node, blockIndex, bound), COMPONENT_PROP_AUTHORITY_NAMES);
    collectDeclarationReferences(
      ComponentDecl.body(node),
      inner,
      [...occurrencePath, blockIndex],
      out,
      mode,
    );
    return;
  }
  // A For init VarDecl binds in the loop scope, which every slot sees.
  if (For.is(node)) {
    const bodySlot = For.bodySlot(node);
    const inner = boundForChild(node, bodySlot, bound);
    for (let index = 0; index < For.initDeclarationCount(node); index += 1) {
      collectDeclarationReferences(
        For.initDeclaration(node, index),
        inner,
        [...occurrencePath, ...For.initDeclarationPath(node, index)],
        out,
        mode,
      );
    }
    const fields: readonly (readonly [DeclNode | undefined, number | undefined])[] = [
      [For.initExpression(node), For.initExpressionSlot(node)],
      [For.test(node), For.testSlot(node)],
      [For.update(node), For.updateSlot(node)],
      [For.body(node), bodySlot],
    ];
    for (const [child, slot] of fields) {
      if (child !== undefined && slot !== undefined) {
        collectDeclarationReferences(child, inner, [...occurrencePath, slot], out, mode);
      }
    }
    return;
  }
  if (Try.is(node)) {
    // `catchType` is a type annotation: it holds no value references.
    const block = Try.block(node);
    collectDeclarationReferences(
      block,
      boundForChild(node, Try.slots.block, bound),
      [...occurrencePath, Try.slots.block],
      out,
      mode,
    );
    const catchBinding = Try.catchBinding(node);
    // A destructured catch binding may carry default expressions.
    if (catchBinding !== undefined && mode === "construction") {
      collectBindingDefaultReferences(
        catchBinding,
        boundForChild(node, Try.slots.catchBinding, bound),
        [...occurrencePath, Try.slots.catchBinding],
        out,
        mode,
      );
    }
    for (const [child, slot] of [
      [Try.catchBlock(node), Try.slots.catchBlock],
      [Try.finallyBlock(node), Try.slots.finallyBlock],
    ] as const) {
      if (child !== undefined) {
        collectDeclarationReferences(
          child,
          boundForChild(node, slot, bound),
          [...occurrencePath, slot],
          out,
          mode,
        );
      }
    }
    return;
  }
  if (Call.is(node)) {
    const callee = Call.callee(node);
    const args = Call.args(node);
    const argSlot = (index: number): number => Call.argSlot(node, index);
    const path = memberPath(callee);
    if (path !== null && !bound.has(path.name)) {
      out.push(
        Object.freeze({
          kind: "call",
          name: path.name,
          path: path.path,
          occurrencePath: Object.freeze([...occurrencePath, Call.slots.callee]),
        }),
      );
      collectCallRuntimeReferences(args, argSlot, bound, occurrencePath, out, mode);
      return;
    }
    collectDeclarationReferences(callee, bound, [...occurrencePath, Call.slots.callee], out, mode);
    collectCallRuntimeReferences(args, argSlot, bound, occurrencePath, out, mode);
    return;
  }
  if (ChainCall.is(node)) {
    collectCallRuntimeReferences(
      ChainCall.args(node),
      (index) => ChainCall.argSlot(node, index),
      bound,
      occurrencePath,
      out,
      mode,
    );
    return;
  }
  if (Ident.is(node)) {
    const name = Ident.name(node);
    if (!bound.has(name)) push("name", name);
    return;
  }
  if (Attr.is(node)) {
    // A directive reads its binding at the attribute (`use:tip`); the value is walked below.
    const directive = jsxDirectiveNameV1(Attr.name(node));
    if (directive !== undefined && !bound.has(directive)) push("name", directive);
  }
  if (PropRead.is(node)) {
    const name = PropRead.root(node);
    if (!bound.has(COMPONENT_PROP_AUTHORITY) && !bound.has(name)) {
      push("prop-read", name, PropRead.path(node));
    }
    return;
  }
  if (Block.is(node)) {
    // Every Block child opens the same block scope. Statements start at child 0, so a
    // statement's list index is its child index.
    const inner = boundForChild(node, 0, bound);
    for (let index = 0; index < Block.statementCount(node); index += 1) {
      collectDeclarationReferences(
        Block.statement(node, index),
        inner,
        [...occurrencePath, index],
        out,
        mode,
      );
    }
    return;
  }
  if (VarDecl.is(node)) {
    const target: DeclNode = VarDecl.target(node);
    if (mode === "construction") {
      const inner = withNames(bound, new Set(bindingNames(target)));
      collectBindingDefaultReferences(
        target,
        inner,
        [...occurrencePath, VarDecl.slots.target],
        out,
        mode,
      );
    }
    // The type annotation is a type edge: it holds no value references.
    const init = VarDecl.init(node);
    if (init !== undefined) {
      collectDeclarationReferences(init, bound, [...occurrencePath, VarDecl.slots.init], out, mode);
    }
    return;
  }
  if (ForOf.is(node)) {
    const inner = boundForChild(node, ForOf.slots.target, bound);
    if (mode === "construction") {
      collectBindingDefaultReferences(
        ForOf.target(node),
        inner,
        [...occurrencePath, ForOf.slots.target],
        out,
        mode,
      );
    }
    collectDeclarationReferences(
      ForOf.iterable(node),
      inner,
      [...occurrencePath, ForOf.slots.iterable],
      out,
      mode,
    );
    collectDeclarationReferences(
      ForOf.body(node),
      inner,
      [...occurrencePath, ForOf.slots.body],
      out,
      mode,
    );
    return;
  }
  if (SwitchStmt.is(node)) {
    // The discriminant sees the outer scope; every clause sees the switch scope.
    let clauseBindings: BoundNames | undefined;
    for (let index = 0; index < childCount(node); index += 1) {
      const scope =
        index === SwitchStmt.slots.discriminant
          ? boundForChild(node, index, bound)
          : (clauseBindings ??= boundForChild(node, index, bound));
      collectDeclarationReferences(
        childAt(node, index),
        scope,
        [...occurrencePath, index],
        out,
        mode,
      );
    }
    return;
  }
  if (Member.is(node) || Index.is(node)) {
    const path = memberPath(node);
    if (path !== null && !bound.has(path.name)) {
      push("member", path.name, path.path);
      return;
    }
    // Otherwise every runtime child, below.
  }
  if (OptionalChain.is(node)) {
    const path = optionalChainPath(node);
    if (path !== null) {
      if (!bound.has(path.name)) push(path.isCall ? "call" : "member", path.name, path.path);
      // Only call segments hold further references; the base is the reference itself.
      for (let index = 0; index < childCount(node); index += 1) {
        const segment = childAt(node, index);
        if (index === OptionalChain.slots.base || !ChainCall.is(segment)) continue;
        collectDeclarationReferences(segment, bound, [...occurrencePath, index], out, mode);
      }
      return;
    }
    // Otherwise every runtime child, below.
  }
  // Every runtime child in the same scope; type edges and absent fields hold no reference.
  // Inline, not a helper: one stack frame per tree level keeps the depth bound (nf depth.test).
  for (let index = 0; index < childCount(node); index += 1) {
    if (!isRuntimeChild(node, index)) continue;
    const child = childAt(node, index);
    if (Missing.is(child)) continue;
    collectDeclarationReferences(child, bound, [...occurrencePath, index], out, mode);
  }
}

function collectBindingDefaultReferences(
  target: DeclNode,
  bound: BoundNames,
  occurrencePath: readonly number[],
  out: DeclarationReference[],
  mode: "construction",
): void {
  // Object-pattern `PatternProp` and array-pattern `PatternDefault`.
  if (PatternProp.is(target) || PatternDefault.is(target)) {
    const nestedTarget: DeclNode | undefined = PatternProp.is(target)
      ? PatternProp.target(target)
      : PatternDefault.target(target);
    const targetSlot = PatternProp.is(target)
      ? PatternProp.slots.target
      : PatternDefault.slots.target;
    if (nestedTarget !== undefined) {
      collectBindingDefaultReferences(
        nestedTarget,
        bound,
        [...occurrencePath, targetSlot],
        out,
        mode,
      );
    }
    const defaultValue: DeclNode | undefined = PatternProp.is(target)
      ? PatternProp.default(target)
      : PatternDefault.default(target);
    const defaultSlot = PatternProp.is(target)
      ? PatternProp.slots.default
      : PatternDefault.slots.default;
    if (defaultValue !== undefined) {
      collectDeclarationReferences(
        defaultValue,
        bound,
        [...occurrencePath, defaultSlot],
        out,
        mode,
      );
    }
    return;
  }
  // Pattern element lists start at child 0, so an element's list index is its child index.
  if (ArrayPattern.is(target)) {
    for (let index = 0; index < ArrayPattern.elementCount(target); index += 1) {
      collectBindingDefaultReferences(
        ArrayPattern.element(target, index),
        bound,
        [...occurrencePath, index],
        out,
        mode,
      );
    }
    return;
  }
  if (ObjectPattern.is(target)) {
    for (let index = 0; index < ObjectPattern.propertyCount(target); index += 1) {
      collectBindingDefaultReferences(
        ObjectPattern.property(target, index),
        bound,
        [...occurrencePath, index],
        out,
        mode,
      );
    }
    return;
  }
  switch (target.kind) {
    case "Ident":
    case "Missing":
    case "RestElement":
      return;
    default:
      throw new Error(`declarationReferences: unknown binding-target kind ${target.kind}`);
  }
}

function referenceKey(reference: DeclarationReference): string {
  return JSON.stringify([reference.name, reference.kind, reference.path, reference.occurrencePath]);
}

// Scans depend only on the immutable tree and whether defaults are included.
// Binding resolution and semantic admission remain current caller policy.
const captureReferences = new WeakMap<DeclNode, readonly DeclarationReference[]>();
const constructionReferences = new WeakMap<DeclNode, readonly DeclarationReference[]>();

/** Shadow-aware free references with exact structural occurrences. */
export function declarationReferences(
  node: DeclNode,
  options?: DeclarationReferenceOptions,
): readonly DeclarationReference[] {
  const mode = options?.mode ?? "capture";
  const cache = mode === "construction" ? constructionReferences : captureReferences;
  const cached = cache.get(node);
  if (cached !== undefined) return cached;
  const result = scanDeclarationReferences(node, mode);
  if (isImmutableNfNode(node)) cache.set(node, result);
  return result;
}

function scanDeclarationReferences(
  node: DeclNode,
  mode: "capture" | "construction",
): readonly DeclarationReference[] {
  const references: DeclarationReference[] = [];
  collectDeclarationReferences(node, new Set(), Object.freeze([]), references, mode);
  const ordered = references.map((reference) => ({ reference, key: referenceKey(reference) }));
  ordered.sort((left, right) => canonicalBytewiseCompare(left.key, right.key));
  return Object.freeze(ordered.map(({ reference }) => reference));
}

const importMetaEnvReads = new WeakMap<DeclNode, boolean>();

/**
 * Whether `node`'s runtime code holds an `import.meta.env` read (an `ImportMetaEnv` expression),
 * nested function bodies included. No name spells that read and no binding shadows it, so
 * {@link declarationReferences}, whose consumers resolve every reference as a binding name, reports
 * none for it; a walker that must see the read asks here.
 */
export function readsImportMetaEnv(node: DeclNode): boolean {
  const cached = importMetaEnvReads.get(node);
  if (cached !== undefined) return cached;
  let reads = false;
  // An explicit stack: the tree's depth does not bound the host stack.
  const pending: DeclNode[] = [node];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (ImportMetaEnv.is(current)) {
      reads = true;
      break;
    }
    for (let index = 0; index < childCount(current); index += 1) {
      if (isRuntimeChild(current, index)) pending.push(childAt(current, index));
    }
  }
  if (isImmutableNfNode(node)) importMetaEnvReads.set(node, reads);
  return reads;
}

export interface DeclarationReferenceGraphNode<State> {
  readonly body: DeclNode;
  readonly state: State;
}

interface DeclarationReferenceGraphDescendant<State> extends DeclarationReferenceGraphNode<State> {
  /** Canonical cycle identity for a transitive helper occurrence. */
  readonly key: string;
}

export interface DeclarationReferenceGraphContext<State, Resolution> {
  readonly current: DeclarationReferenceGraphNode<State>;
  readonly reference: DeclarationReference;
  readonly resolution: Resolution;
}

export interface DeclarationReferenceGraphDecision<State> {
  readonly descendants?: readonly DeclarationReferenceGraphDescendant<State>[];
  readonly stop?: true;
}

/**
 * Walk one closure's exact reference graph, including cycle-safe helper
 * descent. Resolution and admission remain caller policy; reference ordering
 * and traversal are shared so retained analysis and capture planning cannot
 * grow independent closure walkers.
 */
export function walkDeclarationReferenceGraph<State, Resolution>(
  root: DeclarationReferenceGraphNode<State>,
  options: Readonly<{
    referenceOptions?: DeclarationReferenceOptions;
    resolve: (
      current: DeclarationReferenceGraphNode<State>,
      reference: DeclarationReference,
    ) => Resolution;
    visit: (
      context: DeclarationReferenceGraphContext<State, Resolution>,
    ) => DeclarationReferenceGraphDecision<State> | void;
  }>,
): void {
  const visitedDescendants = new Set<string>();
  let stopped = false;

  const walk = (current: DeclarationReferenceGraphNode<State>): void => {
    for (const reference of declarationReferences(current.body, options.referenceOptions)) {
      if (stopped) return;
      const decision = options.visit(
        Object.freeze({
          current,
          reference,
          resolution: options.resolve(current, reference),
        }),
      );
      if (decision?.stop === true) {
        stopped = true;
        return;
      }
      for (const descendant of decision?.descendants ?? []) {
        if (visitedDescendants.has(descendant.key)) continue;
        visitedDescendants.add(descendant.key);
        walk(descendant);
        if (stopped) return;
      }
    }
  };

  walk(root);
}

export type DeclarationDependencyDisposition =
  | "construction"
  | "live"
  | "deferred"
  | "ignore"
  | "refuse";

export interface DeclarationDependencyContext {
  readonly owner: DeclKey;
  readonly reference: DeclarationReference;
  readonly resolution: BindingResolution;
  readonly target?: DeclKey;
  readonly targetRecord?: DeclRecord;
}

export interface DeclarationClosureRefusal {
  readonly owner: DeclKey;
  readonly reference: DeclarationReference;
  readonly resolution: BindingResolution;
}

export interface DeclarationClosurePlan {
  /** Roots plus every declaration reached through a construction edge. */
  readonly construction: readonly DeclKey[];
  readonly live: readonly DeclKey[];
  readonly deferred: readonly DeclKey[];
  readonly refusals: readonly DeclarationClosureRefusal[];
}

export interface PlanDeclarationClosureOptions {
  readonly classify?: (context: DeclarationDependencyContext) => DeclarationDependencyDisposition;
  /** Optional resolver for reference shapes that the ordinary name resolver cannot express. */
  readonly resolveTarget?: (
    owner: DeclKey,
    reference: DeclarationReference,
    resolution: BindingResolution,
  ) => DeclKey | undefined;
}

function orderedDeclKeys(values: Iterable<DeclKey>): readonly DeclKey[] {
  return Object.freeze(
    [...values].sort((left, right) =>
      canonicalBytewiseCompare(canonicalDeclKey(left), canonicalDeclKey(right)),
    ),
  );
}

/**
 * Compute a deterministic, cycle-safe declaration closure.
 *
 * This owns binding resolution and transitive walking only. The caller owns
 * the phase policy that distinguishes construction captures from live or
 * deferred edges; capture admission is deliberately unchanged.
 */
export function planDeclarationClosure(
  roots: readonly DeclKey[],
  declIndex: DeclIndex,
  options?: PlanDeclarationClosureOptions,
): DeclarationClosurePlan {
  const construction = new Map<string, DeclKey>();
  const live = new Map<string, DeclKey>();
  const deferred = new Map<string, DeclKey>();
  const refusals = new Map<string, DeclarationClosureRefusal>();

  const visit = (key: DeclKey): void => {
    const canonical = canonicalDeclKey(key);
    if (construction.has(canonical)) return;
    construction.set(canonical, key);
    const record = declIndex.decls.get(key);
    if (record === undefined) {
      throw new Error(`declaration closure root is absent from DeclIndex: ${canonical}`);
    }
    for (const reference of declarationReferences(record.declaration, { mode: "construction" })) {
      const resolution = resolveBinding(
        { modulePath: record.ownerPath, declIndex },
        reference.name,
      );
      const resolvedTarget =
        resolution.status === "bound" && isDeclTarget(resolution.target)
          ? resolution.target
          : options?.resolveTarget?.(record.key, reference, resolution);
      const targetRecord =
        resolvedTarget === undefined ? undefined : declIndex.decls.get(resolvedTarget);
      const context: DeclarationDependencyContext = Object.freeze({
        owner: record.key,
        reference,
        resolution,
        ...(resolvedTarget === undefined ? {} : { target: resolvedTarget }),
        ...(targetRecord === undefined ? {} : { targetRecord }),
      });
      const disposition =
        options?.classify?.(context) ?? (resolvedTarget === undefined ? "refuse" : "construction");
      if (disposition === "ignore") continue;
      if (disposition === "refuse" || resolvedTarget === undefined || targetRecord === undefined) {
        const refusal = Object.freeze({ owner: record.key, reference, resolution });
        refusals.set(`${canonical}\0${referenceKey(reference)}`, refusal);
        continue;
      }
      const targetKey = canonicalDeclKey(resolvedTarget);
      if (disposition === "live") {
        live.set(targetKey, resolvedTarget);
      } else if (disposition === "deferred") {
        deferred.set(targetKey, resolvedTarget);
      } else {
        visit(resolvedTarget);
      }
    }
  };

  for (const root of orderedDeclKeys(roots)) visit(root);
  return Object.freeze({
    construction: orderedDeclKeys(construction.values()),
    live: orderedDeclKeys(live.values()),
    deferred: orderedDeclKeys(deferred.values()),
    refusals: Object.freeze(
      [...refusals.values()].sort((left, right) =>
        canonicalBytewiseCompare(
          `${canonicalDeclKey(left.owner)}\0${referenceKey(left.reference)}`,
          `${canonicalDeclKey(right.owner)}\0${referenceKey(right.reference)}`,
        ),
      ),
    ),
  });
}
