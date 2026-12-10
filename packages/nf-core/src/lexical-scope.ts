import { declarationLocalNames, moduleStatements, type DeclNode } from "./decl-index";
import { isImmutableNfNode } from "./content-address";
import { isThisParam } from "./binding-names";
import type { ImportTargetV1 } from "./import-target";
import {
  ArrayPattern,
  Case,
  ClassDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  Default,
  EnumDecl,
  EnumMember,
  For,
  ForOf,
  FunctionExpr,
  FunctionLike,
  Ident,
  ImportDecl,
  NamespaceImportDecl,
  ObjectPattern,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  RestElement,
  SwitchStmt,
  Try,
  VarDecl,
} from "./generated/nodes.gen";
import { childAt, childCount, forEachChild, isRuntimeChild } from "./schema/walk";
import { isIdentAtom } from "./schema/atom-grammar";
import { IrError } from "./node";
import type { NormKind } from "./kinds";
import type { NormNode } from "./node";

/**
 * Project import locals of a Module, read from its import nodes: the value bindings of
 * its non-exported `ImportDecl` nodes whose target is a project module (resolved or not). Package
 * imports are not module-scope binders here: importing `fetch` from `solid-js` is not a capability
 * injection and remains ambient. Cached per Module object.
 */
const moduleImportLocals = new WeakMap<object, ReadonlySet<string>>();

function importLocalsOfModule(module: DeclNode): ReadonlySet<string> {
  const cached = moduleImportLocals.get(module);
  if (cached !== undefined) return cached;
  const locals = new Set<string>();
  for (const statement of moduleStatements(module)) {
    if (
      !ImportDecl.is(statement) ||
      statement.exported === true ||
      ImportDecl.targetKind(statement) === "package"
    )
      continue;
    for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
      if (ImportDecl.bindingMode(statement, index) === "value")
        locals.add(ImportDecl.bindingLocal(statement, index));
    }
  }
  moduleImportLocals.set(module, locals);
  return locals;
}

export function moduleImportLocalsOf(module: NormNode): ReadonlySet<string> | undefined {
  if (module.kind !== "Module") return undefined;
  const locals = importLocalsOfModule(module);
  return locals.size === 0 ? undefined : locals;
}

/**
 * The single lexical-scope resolver for the NF slice. Scope-aware gates must
 * consume this module instead of maintaining flat or per-package name scans.
 *
 * Binder and scope shape is fixed by the normal-form grammar:
 * - VarDecl binds every name in its binding target (Ident or pattern) in the
 *   enclosing Module/Block;
 * - FuncDecl / ComponentDecl / InlineServerCallableDecl names hoist into the
 *   enclosing Module/Block, while their parameters bind only in that function
 *   scope. ComponentDecl parameters bind in the component function scope and
 *   its canonical Block owns the ordinary body-declaration scope;
 * - ClassDecl (a direct Module statement only) binds its name in the Module
 *   like `let`: binding kind `class`, initialized when its statement runs, so
 *   an earlier read is in its TDZ (`isHoistedDeclaration` is false). A
 *   ClassDecl opens no scope. Its heritage and field initializers resolve in
 *   the Module scope; each method's or constructor's FunctionExpr opens a
 *   function scope as any FunctionExpr does. Member keys are atoms and bind
 *   nothing. JavaScript's inner class-name binding is not modelled: its only
 *   difference from the Module binding is a reassignment of the class name,
 *   which TypeScript refuses (TS2629), and both share the ClassDecl as binder,
 *   as a FuncDecl self-name does;
 * - EnumDecl (a direct Module statement only) binds its name in the Module
 *   like a ClassDecl (binding kind `enum`). It opens a scope its members see:
 *   each identifier member key binds there (binding kind `enum-member`, carried
 *   in the EnumMember's key atom), so an initializer reads an earlier member by
 *   bare name, as TypeScript resolves it;
 * - Arrow Params bind only in the arrow scope;
 * - FunctionExpr opens a function scope like Arrow / FuncDecl. Params bind
 *   only inside. The optional self-name is atoms[1] (atoms[0] is the mandatory
 *   flavor) and binds only inside that FunctionExpr, never in the enclosing
 *   Module/Block;
 * - every Block opens its own lexical scope;
 * - ForOf opens a lexical loop scope whose `const` / `let` binder (Ident or
 *   pattern) shadows throughout the binding target and its defaults, the
 *   iterable RHS (where reads hit the binding's TDZ), and the body Block.
 *   `for await` (optional atoms[1] marker) adds no new binding rule;
 * - For opens a lexical loop scope; every declarator of its VarDeclList init
 *   binds its names there, visible in the init, test, update, and body (never
 *   outside the loop);
 * - SwitchStmt opens one shared lexical scope for all clauses. Declarations
 *   directly contained in every clause's statement sequence collect into that
 *   one switch scope; clauses do not create separate scopes. The discriminant
 *   is evaluated in the enclosing scope; clause tests and bodies see the switch
 *   scope;
 * - Try opens a catch scope: the catch Ident is visible in the catch Block
 *   (and as the binder itself) and not in the try or finally Blocks;
 * - OptionalChain and ChainMember / ChainIndex / ChainCall add no bindings
 *   and continue ordinary child traversal.
 *
 * Collection is order-independent within a scope so forward closure references
 * remain bound. A nested Block / function / arrow / FunctionExpr / ForOf /
 * SwitchStmt / ComponentDecl / InlineServerCallableDecl never clears a reference in
 * an outer scope.
 *
 * Admitted forms this model covers: catch binders (Ident only; patterned
 * `catch ({ x })` is still KST_UNSUPPORTED_SOURCE_FORM) and parameter defaults (expressions under
 * Param, resolved in the function/arrow/FunctionExpr scope — they are not
 * binders).
 */

/** A lexical scope stack — one binder set per enclosing scope, root first. */
export type ScopeStack = readonly ReadonlySet<string>[];

/** Exact canonical binder occurrence opened by one lexical transition. */
export type LexicalBindingKind =
  | "const"
  | "let"
  | "var"
  | "parameter"
  | "function"
  | "loop"
  | "catch"
  | "class"
  | "enum"
  | "enum-member";

export interface LexicalBindingOccurrence {
  readonly name: string;
  /** Child-index path relative to the node opening the binding. */
  readonly occurrencePath: readonly number[];
  /** Atom slot when the binding name is carried in atoms instead of an Ident. */
  readonly atomIndex?: number;
  readonly bindingKind: LexicalBindingKind;
}

/**
 * Collect names bound directly in a Module, Block, function/arrow/component,
 * FunctionExpr, ForOf, SwitchStmt, or Try (catch) scope. Collection is
 * hoisting-style and never crosses a nested scope.
 *
 * NF binder/scope contract:
 * - VarDecl (Ident or pattern) and enclosing FuncDecl / ComponentDecl /
 *   InlineServerCallableDecl names bind in Module/Block scopes;
 * - Param nodes (Ident, pattern, or rest) bind in FuncDecl / Arrow /
 *   FunctionExpr / InlineServerCallableDecl scopes;
 * - FunctionExpr's optional self-name (atoms[1]) binds in that FunctionExpr
 *   scope only;
 * - ComponentParams locals bind in ComponentDecl scope; its body declarations
 *   bind in the canonical child Block scope;
 * - a ForOf `const` / `let` binder (Ident or pattern) shadows throughout its
 *   binding target/defaults, iterable RHS, and body; for-await adds no rule;
 * - SwitchStmt collects declarations directly contained in every clause's
 *   statement sequence into one shared switch scope; a Case or Default clause
 *   does not open a scope;
 * - a Try catch Ident is visible in its catch Block but not its try or finally;
 * - Block, function/arrow/FunctionExpr/component/server-function, ForOf, and
 *   SwitchStmt boundaries do not leak binders outward.
 * - OptionalChain and Chain* add no bindings.
 */
export function collectScopeBindings(scopeNode: DeclNode): Set<string> {
  const bound = new Set(scopeBindingOccurrences(scopeNode).map((binding) => binding.name));
  if (scopeNode.kind === "Module") {
    for (const name of importLocalsOfModule(scopeNode)) bound.add(name);
  }
  return bound;
}

/**
 * Kinds that occupy a statement slot but must not hoist names into the
 * enclosing Module/Block. Exclusion, not inclusion: a new grammar kind
 * defaults to binding via {@link declarationLocalNames}. Fail toward
 * over-binding a name rather than toward calling an author's local ambient.
 */
export const HOIST_EXCLUSIONS: Readonly<Partial<Record<NormKind, string>>> = {
  // Kept as policy, not because today's reader returns names for them.
  // declarationLocalNames already yields [] for both; if a later reader
  // started naming the catch Ident or the loop binder, this list still
  // keeps those names out of Module/Block. Deliberate, not accumulated.
  Try: "catch Ident lives in the Try catch-scope; try/finally must not see it",
  ForOf: "loop binder lives in the ForOf scope and never hoists outward",
  For: "init declaration lives in the For scope and never hoists outward",
  SwitchStmt:
    "clause declarations live in the SwitchStmt scope; enclosing Module/Block must not see them",
};

/** The kinds {@link opensScope} answers true for; built on first use. */
let scopeKinds: ReadonlySet<string> | undefined;

/**
 * Does this node open a nested lexical scope whose binders stay inside it? Function kinds come
 * from `FunctionLike`, which includes the split `InlineServerFunction`. Read at first
 * call: `nodes.gen` may still be initializing when this module evaluates (import cycle).
 */
export const opensScope = (node: Pick<DeclNode, "kind">): boolean =>
  (scopeKinds ??= new Set<string>([
    ...FunctionLike.kinds,
    "Block",
    "ForOf",
    "For",
    "SwitchStmt",
    "ComponentDecl",
    "EnumDecl",
  ])).has(node.kind);

/**
 * Whether some child of `parent` sees a scope `parent` opens; when false, every child's
 * {@link lexicalBindingOccurrencesForChildren} entry is empty, so a walker can skip the call.
 */
export const opensChildScope = (parent: DeclNode): boolean =>
  opensScope(parent) || (Try.is(parent) && Try.catchBinding(parent) !== undefined);

/**
 * The one parent-to-child lexical transition: does this child see the scope
 * opened by its parent? Membership and occurrence queries share this decision.
 */
function opensScopeForChild(
  parent: DeclNode,
  childIndex: number,
  parentOpensScope = opensScope(parent),
): boolean {
  if (SwitchStmt.is(parent) && childIndex === SwitchStmt.slots.discriminant) return false;
  // `const Name: T = (props) => …`: the declarator's type resolves around the declaration.
  if (ComponentDecl.is(parent) && childIndex === ComponentDecl.slots.declaratorType) return false;
  if (Try.is(parent)) {
    // The catch binder and catch Block see the catch scope; the try Block, a catch type and the
    // finally Block do not.
    if (childIndex !== Try.slots.catchBinding && childIndex !== Try.slots.catchBlock) return false;
    return Try.catchBinding(parent) !== undefined;
  }
  return parentOpensScope;
}

/**
 * A function's type parameter list (a type edge) sees the function scope without its parameters:
 * TypeScript binds parameters over the parameter list, return type and body only, so `p` in
 * `function f<T extends typeof p>(p: number)` names an outer `p`. A self-name stays visible.
 */
function isFunctionTypeParamsChild(parent: DeclNode, childIndex: number): boolean {
  return (
    (FunctionLike.is(parent) && childIndex === FunctionLike.slots.typeParams) ||
    (ComponentDecl.is(parent) && childIndex === ComponentDecl.slots.typeParams)
  );
}

/** The binders child `childIndex` of `parent` sees from the scope `parent` opens. */
function childBindingOccurrences(
  parent: DeclNode,
  childIndex: number,
  scopes?: ScopeOccurrenceCacheV1,
): readonly LexicalBindingOccurrence[] {
  if (!opensScopeForChild(parent, childIndex)) return NO_BINDING_OCCURRENCES;
  const occurrences = childScopeBindingOccurrences(parent, scopes);
  return isFunctionTypeParamsChild(parent, childIndex)
    ? occurrences.filter((binding) => binding.bindingKind !== "parameter")
    : occurrences;
}

/** Names opened by the shared parent-to-child lexical transition. */
export function lexicalBindingsForChild(parent: DeclNode, childIndex: number): ReadonlySet<string> {
  return new Set(childBindingOccurrences(parent, childIndex).map((binding) => binding.name));
}

/**
 * {@link lexicalBindingsForChild} as a set shared by every caller asking for the same scope, for
 * walkers that only read it and never hand it out. Callers must not mutate it.
 */
export function sharedLexicalBindingsForChild(
  parent: DeclNode,
  childIndex: number,
): ReadonlySet<string> {
  if (!opensScopeForChild(parent, childIndex)) return NO_NAMES;
  const occurrences = childScopeBindingOccurrences(parent);
  const typeParams = isFunctionTypeParamsChild(parent, childIndex);
  // Only a retained occurrence list (an immutable parent, or one inside a stable pass) keys a
  // shared set; a list derived for this call alone, or filtered for a type-parameter list (which
  // sees no parameters), would miss and leave a throwaway entry.
  if (!typeParams && (isImmutableNfNode(parent) || stablePassScopes !== undefined)) {
    return occurrenceNames(occurrences);
  }
  const names = new Set<string>();
  for (const binding of occurrences) {
    if (!typeParams || binding.bindingKind !== "parameter") names.add(binding.name);
  }
  return names;
}

const NO_NAMES: ReadonlySet<string> = new Set();
/** Name set per occurrence list; siblings that see one scope share its list, so they share its set. */
const occurrenceNameSets = new WeakMap<readonly LexicalBindingOccurrence[], ReadonlySet<string>>();

function occurrenceNames(occurrences: readonly LexicalBindingOccurrence[]): ReadonlySet<string> {
  if (occurrences.length === 0) return NO_NAMES;
  let names = occurrenceNameSets.get(occurrences);
  if (names === undefined) {
    names = new Set(occurrences.map((binding) => binding.name));
    occurrenceNameSets.set(occurrences, names);
  }
  return names;
}

function targetBindingOccurrences(
  target: DeclNode,
  occurrencePath: readonly number[],
  bindingKind: LexicalBindingKind,
): readonly LexicalBindingOccurrence[] {
  if (Ident.is(target)) {
    const name: string | undefined = Ident.name(target);
    return name === undefined
      ? []
      : [
          Object.freeze({
            name,
            occurrencePath: Object.freeze([...occurrencePath]),
            atomIndex: 0,
            bindingKind,
          }),
        ];
  }
  // Pattern element lists start at child 0, so an element's list index is its child index.
  if (ArrayPattern.is(target)) {
    return ArrayPattern.elements(target).flatMap((child, index) =>
      targetBindingOccurrences(child, [...occurrencePath, index], bindingKind),
    );
  }
  if (ObjectPattern.is(target)) {
    return ObjectPattern.properties(target).flatMap((child, index) =>
      targetBindingOccurrences(child, [...occurrencePath, index], bindingKind),
    );
  }
  // `undefined` targets are tolerated: validation reads scopes before descendants' local checks.
  const nested = (target: DeclNode | undefined, slot: number) =>
    target === undefined
      ? []
      : targetBindingOccurrences(target, [...occurrencePath, slot], bindingKind);
  if (PatternProp.is(target)) return nested(PatternProp.target(target), PatternProp.slots.target);
  if (PatternDefault.is(target))
    return nested(PatternDefault.target(target), PatternDefault.slots.target);
  if (RestElement.is(target)) return nested(RestElement.target(target), RestElement.slots.target);
  return [];
}

function parameterBindingOccurrences(
  paramList: DeclNode | undefined,
  occurrencePath: readonly number[],
): readonly LexicalBindingOccurrence[] {
  if (paramList === undefined || !ParamList.is(paramList)) return [];
  // Parameters start at child 0 of the ParamList, so a parameter's list index is its child index.
  return ParamList.params(paramList).flatMap((param, index) => {
    const paramPath = [...occurrencePath, index];
    if (isThisParam(param)) return [];
    if (Param.is(param)) {
      return [
        Object.freeze({
          name: Param.name(param),
          occurrencePath: Object.freeze(paramPath),
          atomIndex: 0,
          bindingKind: "parameter",
        }),
      ];
    }
    if (PatternParam.is(param)) {
      const target: DeclNode | undefined = PatternParam.pattern(param);
      return target === undefined
        ? []
        : targetBindingOccurrences(target, [...paramPath, PatternParam.slots.pattern], "parameter");
    }
    return [];
  });
}

function hoistedBindingOccurrences(
  node: DeclNode,
  occurrencePath: readonly number[],
): readonly LexicalBindingOccurrence[] {
  if (Object.prototype.hasOwnProperty.call(HOIST_EXCLUSIONS, node.kind)) return [];
  if (VarDecl.is(node)) {
    const target: DeclNode | undefined = VarDecl.target(node);
    return target === undefined
      ? []
      : targetBindingOccurrences(
          target,
          [...occurrencePath, VarDecl.slots.target],
          VarDecl.declKind(node),
        );
  }
  const name = declarationLocalNames(node)[0];
  return name === undefined
    ? []
    : [
        Object.freeze({
          name,
          occurrencePath: Object.freeze([...occurrencePath]),
          atomIndex: 0,
          bindingKind: ClassDecl.is(node) ? "class" : EnumDecl.is(node) ? "enum" : "function",
        }),
      ];
}

// Only deeply immutable nodes (`isImmutableNfNode`) can retain structural facts.
// Import attachments and public mutable Sets are deliberately outside these caches.
const scopeOccurrences = new WeakMap<DeclNode, readonly LexicalBindingOccurrence[]>();
const childScopeOccurrences = new WeakMap<DeclNode, readonly LexicalBindingOccurrence[]>();

function scopeBindingOccurrences(scopeNode: DeclNode): readonly LexicalBindingOccurrence[] {
  const cached = scopeOccurrences.get(scopeNode);
  if (cached !== undefined) return cached;
  const occurrences = deriveScopeBindingOccurrences(scopeNode);
  if (isImmutableNfNode(scopeNode)) {
    Object.freeze(occurrences);
    scopeOccurrences.set(scopeNode, occurrences);
  }
  return occurrences;
}

function deriveScopeBindingOccurrences(scopeNode: DeclNode): readonly LexicalBindingOccurrence[] {
  if (FunctionExpr.is(scopeNode)) {
    const bindings = [
      ...parameterBindingOccurrences(FunctionExpr.params(scopeNode), [FunctionExpr.slots.params]),
    ];
    const selfName = FunctionExpr.name(scopeNode);
    if (selfName !== undefined) {
      bindings.push(
        Object.freeze({
          name: selfName,
          occurrencePath: Object.freeze([]),
          atomIndex: 1,
          bindingKind: "function",
        }),
      );
    }
    return bindings;
  }
  // FuncDecl, Arrow, InlineServerCallableDecl and InlineServerFunction.
  if (FunctionLike.is(scopeNode)) {
    return parameterBindingOccurrences(FunctionLike.params(scopeNode), [FunctionLike.slots.params]);
  }
  if (ComponentDecl.is(scopeNode)) {
    const params = ComponentDecl.params(scopeNode);
    const slot = ComponentDecl.paramsSlot(scopeNode);
    if (params === undefined || slot === undefined) return [];
    // `ComponentPropsParam` atoms are `[local]`; `ComponentParams` atoms are (prop, local) pairs.
    if (ComponentPropsParam.is(params)) {
      return [
        Object.freeze({
          name: ComponentPropsParam.local(params),
          occurrencePath: Object.freeze([slot]),
          atomIndex: 0,
          bindingKind: "parameter",
        }),
      ];
    }
    if (!ComponentParams.is(params)) return [];
    const bindings: LexicalBindingOccurrence[] = [];
    const count = ComponentParams.bindingCount(params);
    for (let i = 0; i < count; i += 1) {
      bindings.push(
        Object.freeze({
          name: ComponentParams.bindingLocal(params, i),
          occurrencePath: Object.freeze([slot]),
          atomIndex: 2 * i + 1,
          bindingKind: "parameter",
        }),
      );
    }
    return bindings;
  }
  if (ForOf.is(scopeNode)) {
    const target: DeclNode | undefined = ForOf.target(scopeNode);
    return target === undefined
      ? []
      : targetBindingOccurrences(target, [ForOf.slots.target], "loop");
  }
  if (For.is(scopeNode)) {
    return For.initDeclarations(scopeNode).flatMap((init, index) =>
      hoistedBindingOccurrences(init, For.initDeclarationPath(scopeNode, index)),
    );
  }
  if (SwitchStmt.is(scopeNode)) {
    const bindings: LexicalBindingOccurrence[] = [];
    // Clauses follow the discriminant.
    const firstClauseSlot = SwitchStmt.slots.discriminant + 1;
    SwitchStmt.clauses(scopeNode).forEach((clause, index) => {
      const clauseSlot = firstClauseSlot + index;
      if (Case.is(clause)) {
        for (let i = 0; i < Case.statementCount(clause); i += 1) {
          bindings.push(
            ...hoistedBindingOccurrences(Case.statement(clause, i), [
              clauseSlot,
              Case.statementSlot(clause, i),
            ]),
          );
        }
      } else if (Default.is(clause)) {
        for (let i = 0; i < Default.statementCount(clause); i += 1) {
          bindings.push(
            ...hoistedBindingOccurrences(Default.statement(clause, i), [
              clauseSlot,
              Default.statementSlot(clause, i),
            ]),
          );
        }
      }
    });
    return bindings;
  }
  if (EnumDecl.is(scopeNode)) {
    // Members start at child 0, so a member's list index is its child index.
    const bindings: LexicalBindingOccurrence[] = [];
    EnumDecl.members(scopeNode).forEach((member, index) => {
      const key: string | undefined = EnumMember.key(member);
      if (key === undefined || !isIdentAtom(key)) return;
      bindings.push(
        Object.freeze({
          name: key,
          occurrencePath: Object.freeze([index]),
          atomIndex: EnumMember.keyAtom(member),
          bindingKind: "enum-member",
        }),
      );
    });
    return bindings;
  }
  if (Try.is(scopeNode)) {
    const target = Try.catchBinding(scopeNode);
    return target === undefined
      ? []
      : targetBindingOccurrences(target, [Try.slots.catchBinding], "catch");
  }
  // Module, Block and other statement lists: declarations hoist from runtime children only.
  const hoisted: LexicalBindingOccurrence[] = [];
  for (let index = 0; index < childCount(scopeNode); index += 1) {
    if (isRuntimeChild(scopeNode, index))
      hoisted.push(...hoistedBindingOccurrences(childAt(scopeNode, index), [index]));
  }
  return hoisted;
}

/**
 * One walk step at `parent` for a walker that carries the names in scope as one set: child index
 * to `bound` plus the names that child sees from the scope `parent` opens ({@link
 * lexicalBindingsForChild}). The parent's scope is derived once and the extended set is built
 * once for all children that see it; a child that sees no new name gets `bound` itself. Iteration
 * order is `bound`, then the new names in binder order.
 */
export function boundNamesForChildren(
  parent: DeclNode,
  bound: ReadonlySet<string>,
): (childIndex: number) => ReadonlySet<string> {
  if (!opensChildScope(parent)) return () => bound;
  const transitions = lexicalBindingOccurrencesForChildren(parent);
  let lastOccurrences: readonly LexicalBindingOccurrence[] | undefined;
  let lastBound = bound;
  return (childIndex) => {
    const occurrences = transitions[childIndex]!;
    if (occurrences.length === 0) return bound;
    if (occurrences !== lastOccurrences) {
      lastOccurrences = occurrences;
      let extended: Set<string> | undefined;
      for (const { name } of occurrences) {
        if (!bound.has(name)) (extended ??= new Set(bound)).add(name);
      }
      lastBound = extended ?? bound;
    }
    return lastBound;
  };
}

/**
 * Exact binders opened by {@link lexicalBindingsForChild}. This is the
 * occurrence-bearing companion to the membership transition: callers use the
 * same scope rules while retaining which declaration or pattern bound a name.
 */
export function lexicalBindingOccurrencesForChild(
  parent: DeclNode,
  childIndex: number,
): readonly LexicalBindingOccurrence[] {
  return childBindingOccurrences(parent, childIndex);
}

const NO_BINDING_OCCURRENCES: readonly LexicalBindingOccurrence[] = Object.freeze([]);

/**
 * Snapshot sibling transitions for one synchronous traversal. Children that see
 * the parent's scope share one frozen occurrence list; catch/switch exclusions
 * remain empty and a function's type parameter list sees no parameters. Scope
 * rules depend only on the parent and child position, so computing them never
 * reads a type child. The caller must not mutate the parent during that traversal.
 */
export function lexicalBindingOccurrencesForChildren(
  parent: DeclNode,
  scopes?: ScopeOccurrenceCacheV1,
): readonly (readonly LexicalBindingOccurrence[])[] {
  let opened: readonly LexicalBindingOccurrence[] | undefined;
  const parentOpensScope = opensScope(parent);
  const count = childCount(parent);
  const out: (readonly LexicalBindingOccurrence[])[] = [];
  for (let childIndex = 0; childIndex < count; childIndex += 1) {
    out.push(
      !opensScopeForChild(parent, childIndex, parentOpensScope)
        ? NO_BINDING_OCCURRENCES
        : !isFunctionTypeParamsChild(parent, childIndex)
          ? (opened ??= childScopeBindingOccurrences(parent, scopes))
          : childBindingOccurrences(parent, childIndex, scopes),
    );
  }
  return out;
}

/**
 * A caller-owned cache of the binders each scope-opening node exposes to its children, for nodes
 * the scope layer does not cache itself (protos). Valid while the cached nodes are not mutated:
 * one pass over one set of protos.
 */
export type ScopeOccurrenceCacheV1 = WeakMap<DeclNode, readonly LexicalBindingOccurrence[]>;

/**
 * The cache of the running {@link withStableScopeNodes} pass. Synchronous passes only: the pass
 * clears it before returning, so no other caller observes it.
 */
let stablePassScopes: ScopeOccurrenceCacheV1 | undefined;

/**
 * Run `pass` with the binders of every scope-opening node it queries cached by node identity,
 * issued or not. The caller guarantees that no node reached during `pass` is mutated while it
 * runs (NF lowering builds its protos immutably). Without it, a walker over an unissued tree
 * re-derives a scope for every child of the scope's node: quadratic in a body's statements.
 */
export function withStableScopeNodes<T>(pass: () => T): T {
  if (stablePassScopes !== undefined) return pass();
  stablePassScopes = new WeakMap();
  try {
    return pass();
  } finally {
    stablePassScopes = undefined;
  }
}

function childScopeBindingOccurrences(
  parent: DeclNode,
  explicitScopes?: ScopeOccurrenceCacheV1,
): readonly LexicalBindingOccurrence[] {
  const scopes = explicitScopes ?? stablePassScopes;
  const cached = childScopeOccurrences.get(parent) ?? scopes?.get(parent);
  if (cached !== undefined) return cached;
  // These are the same occurrences that the membership query turns into names.
  // Derive them once instead of collecting names and then repeating the scope walk.
  const occurrences = [...scopeBindingOccurrences(parent)];
  // Split kind: InlineServerFunction needs no case here (anonymous: declarationLocalNames gives it no name).
  if (
    parent.kind === "FuncDecl" ||
    parent.kind === "ComponentDecl" ||
    parent.kind === "InlineServerCallableDecl"
  ) {
    const selfName = declarationLocalNames(parent)[0];
    if (selfName !== undefined) {
      occurrences.push(
        Object.freeze({
          name: selfName,
          occurrencePath: Object.freeze([]),
          atomIndex: 0,
          bindingKind: "function",
        }),
      );
    }
  }
  Object.freeze(occurrences);
  if (isImmutableNfNode(parent)) childScopeOccurrences.set(parent, occurrences);
  else scopes?.set(parent, occurrences);
  return occurrences;
}

/** Is `name` bound in the current scope or any enclosing scope? */
export function boundInScopeStack(name: string, stack: ScopeStack): boolean {
  for (const scope of stack) if (scope.has(name)) return true;
  return false;
}

/**
 * Visit every node below `root`, resolving references against a lexical scope
 * stack. The callback receives the top-level child for attribution and may
 * return true to stop at the first match. `ancestors` is the exact occurrence
 * path, root first and parent last; consumers must use it rather than node
 * identity because decoded Merkle DAGs may share equal nodes. `boundBelowRoot`
 * distinguishes a nested lexical shadow from the root module binding that
 * `bound` also sees. A ForOf `const` / `let` binder shadows its binding target,
 * defaults, iterable RHS (TDZ), and body. `for await` adds no binding rule.
 * SwitchStmt's discriminant uses the enclosing stack; its clauses (tests and
 * bodies) use the one shared switch stack. Try's try/finally use the enclosing
 * stack; its catch binder and catch Block use the catch stack. OptionalChain
 * and Chain* add no bindings and walk children in the current stack.
 */
export function walkLexicalScopes(
  root: NormNode,
  visit: (
    node: NormNode,
    bound: (name: string) => boolean,
    topLevelChild: NormNode,
    ancestors: readonly NormNode[],
    boundBelowRoot: (name: string) => boolean,
  ) => boolean | void,
  options?: { readonly importLocals?: ReadonlySet<string> },
): void {
  const walk = (
    node: NormNode,
    stack: ScopeStack,
    top: NormNode,
    ancestors: readonly NormNode[],
  ): boolean => {
    if (
      visit(
        node,
        (name) => boundInScopeStack(name, stack),
        top,
        ancestors,
        (name) => boundInScopeStack(name, stack.slice(1)),
      )
    ) {
      return true;
    }
    const childAncestors = [...ancestors, node];
    // Derived once per node: its children share the scope it opens.
    const transitions = opensChildScope(node)
      ? lexicalBindingOccurrencesForChildren(node)
      : undefined;
    // Runtime-analysis walk: never below a type edge.
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      const child = childAt(node, index);
      // An absent field (`Missing`) holds nothing to resolve.
      if (child.kind === "Missing") continue;
      const opened = transitions === undefined ? NO_NAMES : occurrenceNames(transitions[index]!);
      const childStack = opened.size === 0 ? stack : [...stack, opened];
      if (walk(child, childStack, top, childAncestors)) return true;
    }
    return false;
  };

  const rootScope = collectScopeBindings(root);
  if (options?.importLocals !== undefined) {
    for (const name of options.importLocals) rootScope.add(name);
  }
  for (let index = 0; index < childCount(root); index += 1) {
    if (!isRuntimeChild(root, index)) continue;
    const child = childAt(root, index);
    if (walk(child, [rootScope], child, [root])) return;
  }
}

// ---------------------------------------------------------------------------------------------
// Scope chains with bindings. The name-level API above keeps package
// imports ambient for the gates that read it; this layer binds every value import, so a resolver
// can tell `import { query } from "@solidjs/router"` from a parameter named `query`.

export type BindingKindV1 = LexicalBindingKind | "import";

/** One binder visible at an occurrence. */
export interface BindingV1 {
  readonly name: string;
  readonly kind: BindingKindV1;
  /** Occurrence path from the module root of the node opening the scope ([] = module). */
  readonly scope: readonly number[];
  /**
   * Binder occurrence relative to `scope` ({@link LexicalBindingOccurrence.occurrencePath}); an
   * import binding's is `[statementIndex]`.
   */
  readonly binder: readonly number[];
  /** Atom slot when the name is carried in atoms (an import binding's local atom). */
  readonly atomIndex?: number;
  /** Kind `import`: the import's target and imported name (`"*"` for a namespace import). */
  readonly import?: { readonly target: ImportTargetV1; readonly imported: string };
}

/** The bindings visible at one occurrence, innermost scope first. */
export interface ScopeChainV1 {
  lookup(name: string): BindingV1 | undefined;
}

/** The binder's occurrence path from the module root: `scope` followed by `binder`. */
export function bindingPathV1(binding: BindingV1): readonly number[] {
  return [...binding.scope, ...binding.binder];
}

const moduleBindingMaps = new WeakMap<DeclNode, ReadonlyMap<string, BindingV1>>();
const MODULE_SCOPE: readonly number[] = Object.freeze([]);

/**
 * Module-scope bindings: every declaration plus every value import binding (package, project and
 * unresolved targets; named and namespace). Re-exports (`exported` import statements) and
 * type-mode bindings bind no value. A declaration wins over an import of the same name.
 */
export function moduleBindingsV1(module: DeclNode): ReadonlyMap<string, BindingV1> {
  const cached = moduleBindingMaps.get(module);
  if (cached !== undefined) return cached;
  const bindings = new Map<string, BindingV1>();
  for (const occurrence of scopeBindingOccurrences(module)) {
    if (!bindings.has(occurrence.name))
      bindings.set(occurrence.name, bindingFrom(occurrence, MODULE_SCOPE));
  }
  forEachChild(module, (statement, index) => {
    if (statement.exported === true) return;
    const binder = Object.freeze([index]);
    const add = (name: string, atomIndex: number, target: ImportTargetV1, imported: string) => {
      if (bindings.has(name)) return;
      bindings.set(
        name,
        Object.freeze({
          name,
          kind: "import",
          scope: MODULE_SCOPE,
          binder,
          atomIndex,
          import: Object.freeze({ target, imported }),
        }),
      );
    };
    if (ImportDecl.is(statement)) {
      if (ImportDecl.typeOnly(statement)) return;
      const target = Object.freeze({
        kind: ImportDecl.targetKind(statement),
        target: ImportDecl.target(statement),
      });
      // Atoms: (targetKind, target), then (mode, imported, local) per binding.
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        add(
          ImportDecl.bindingLocal(statement, index),
          2 + 3 * index + 2,
          target,
          ImportDecl.bindingImported(statement, index),
        );
      }
    } else if (
      NamespaceImportDecl.is(statement) &&
      NamespaceImportDecl.mode(statement) === "value"
    ) {
      add(
        NamespaceImportDecl.local(statement),
        3,
        Object.freeze({
          kind: NamespaceImportDecl.targetKind(statement),
          target: NamespaceImportDecl.target(statement),
        }),
        "*",
      );
    }
  });
  if (isImmutableNfNode(module)) moduleBindingMaps.set(module, bindings);
  return bindings;
}

function bindingFrom(occurrence: LexicalBindingOccurrence, scope: readonly number[]): BindingV1 {
  return Object.freeze({
    name: occurrence.name,
    kind: occurrence.bindingKind,
    scope,
    binder: occurrence.occurrencePath,
    ...(occurrence.atomIndex === undefined ? {} : { atomIndex: occurrence.atomIndex }),
  });
}

/** Frames at most this long are scanned; longer ones are looked up through a name index. */
const LINEAR_FRAME_LIMIT = 8;
/** Name index per occurrence list (every child of one scope shares its list): first binder wins. */
const frameIndexes = new WeakMap<
  readonly LexicalBindingOccurrence[],
  ReadonlyMap<string, LexicalBindingOccurrence>
>();

function frameIndex(
  occurrences: readonly LexicalBindingOccurrence[],
): ReadonlyMap<string, LexicalBindingOccurrence> {
  let index = frameIndexes.get(occurrences);
  if (index === undefined) {
    const built = new Map<string, LexicalBindingOccurrence>();
    for (const occurrence of occurrences)
      if (!built.has(occurrence.name)) built.set(occurrence.name, occurrence);
    index = built;
    frameIndexes.set(occurrences, index);
  }
  return index;
}

/** One scope frame: the occurrences a child sees from the scope its parent opens. */
class ScopeFrameV1 implements ScopeChainV1 {
  constructor(
    private readonly occurrences: readonly LexicalBindingOccurrence[],
    private readonly scope: readonly number[],
    private readonly parent: ScopeChainV1,
  ) {}

  lookup(name: string): BindingV1 | undefined {
    // First wins: a parameter shadows the function's own name inside it.
    if (this.occurrences.length > LINEAR_FRAME_LIMIT) {
      const occurrence = frameIndex(this.occurrences).get(name);
      return occurrence === undefined
        ? this.parent.lookup(name)
        : bindingFrom(occurrence, this.scope);
    }
    for (const occurrence of this.occurrences) {
      if (occurrence.name === name) return bindingFrom(occurrence, this.scope);
    }
    return this.parent.lookup(name);
  }
}

function moduleChain(module: DeclNode, bindings = moduleBindingsV1(module)): ScopeChainV1 {
  return { lookup: (name) => bindings.get(name) };
}

/**
 * The scope chain visible at `occurrence` (a child-index path from the module root). The node at
 * the occurrence sees the scopes of its ancestors, not a scope it opens itself. Throws KST_MALFORMED_WIRE_INPUT
 * when the path leaves the tree. `bindings` is `moduleBindingsV1(module)` when the caller already
 * holds it (the scope layer caches it only for immutable nodes).
 */
export function scopeChainAtV1(
  module: DeclNode,
  occurrence: readonly number[],
  bindings?: ReadonlyMap<string, BindingV1>,
  scopes?: ScopeOccurrenceCacheV1,
): ScopeChainV1 {
  let chain = moduleChain(module, bindings);
  let node = module;
  for (let depth = 0; depth < occurrence.length; depth += 1) {
    const index = occurrence[depth]!;
    if (!Number.isInteger(index) || index < 0 || index >= childCount(node)) {
      throw new IrError(
        "KST_MALFORMED_WIRE_INPUT",
        `scope chain: occurrence [${occurrence.join(",")}] leaves the tree`,
      );
    }
    // The module scope is the root frame; every other parent opens scopes per child.
    if (depth > 0) {
      const opened = childBindingOccurrences(node, index, scopes);
      if (opened.length !== 0)
        chain = new ScopeFrameV1(opened, Object.freeze(occurrence.slice(0, depth)), chain);
    }
    node = childAt(node, index);
  }
  return chain;
}

/**
 * Runtime walk of `module` with the scope chain at each node: never below a type edge, never into
 * `Missing`. Binder `Ident`s are visited too; a caller tells them from references by comparing
 * the path with {@link bindingPathV1} of the binding the chain returns. `visit` returning true
 * stops the walk. `bindings` is `moduleBindingsV1(module)` when the caller already holds it.
 */
export function walkBindingsV1(
  module: DeclNode,
  visit: (node: DeclNode, path: readonly number[], chain: ScopeChainV1) => boolean | void,
  bindings?: ReadonlyMap<string, BindingV1>,
  scopes?: ScopeOccurrenceCacheV1,
): void {
  const walk = (
    node: DeclNode,
    path: readonly number[],
    chain: ScopeChainV1,
    opened: boolean,
  ): boolean => {
    if (visit(node, path, chain)) return true;
    const transitions = opened ? lexicalBindingOccurrencesForChildren(node, scopes) : undefined;
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      const child = childAt(node, index);
      if (child.kind === "Missing") continue;
      const occurrences = transitions?.[index] ?? NO_BINDING_OCCURRENCES;
      const childChain =
        occurrences.length === 0 ? chain : new ScopeFrameV1(occurrences, path, chain);
      if (walk(child, [...path, index], childChain, opensChildScope(child))) return true;
    }
    return false;
  };
  const chain = moduleChain(module, bindings);
  for (let index = 0; index < childCount(module); index += 1) {
    if (!isRuntimeChild(module, index)) continue;
    const child = childAt(module, index);
    if (child.kind === "Missing") continue;
    if (walk(child, [index], chain, opensChildScope(child))) return;
  }
}
