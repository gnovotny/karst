/**
 * Shared binding-aware free Ident walk. Used by project normalize (autofix)
 * and printProject (import blocks). Binding-site Idents are not references.
 * Lexical rules must not drift between callers. DOM ids are ordinary
 * attributes and never bind identifier uses.
 */

import { isImmutableNfNode } from "./content-address";
import { collectScopeBindings, sharedLexicalBindingsForChild } from "./lexical-scope";
import {
  ArrayPattern,
  Attr,
  ComponentParams,
  ComponentPropsParam,
  Element,
  ForOf,
  Ident,
  ObjectPattern,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  RestElement,
  VarDecl,
} from "./generated/nodes.gen";
import { childAt, childCount, isRuntimeChild } from "./schema/walk";
import type { NormKind } from "./kinds";

/**
 * Structural tree node — ProtoNode and NormNode both satisfy this. Keeps
 * `kind: string`: tests probe the walk with hand-built shapes.
 */
export interface FreeRefNode {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly FreeRefNode[];
}

export interface CollectFreeReferencesOptions {
  /**
   * When non-empty, import locals are module-scoped binders (normalize path).
   * When empty/omitted, uses of import locals surface as free so print can
   * select only referenced bindings.
   */
  readonly importLocals?: ReadonlySet<string>;
}

/** One free Ident use and the label of its innermost enclosing node that `ownerOf` labels. */
export interface FreeReferenceSite {
  readonly name: string;
  readonly owner: string | undefined;
}

export interface CollectFreeReferenceSitesOptions extends CollectFreeReferencesOptions {
  /** A label for a node whose subtree the caller judges apart, such as a server function. */
  readonly ownerOf?: (node: FreeRefNode) => string | undefined;
  /**
   * Also report each free bare component tag (`<Card />`, not an intrinsic `<title>`) as a use of
   * its name. A member tag's head (`<ui.Card />`) is always a use.
   */
  readonly jsxTags?: boolean;
}

/**
 * Compatibility views for existing hash/normalize callers. The schema helper
 * is the authority; these wrappers intentionally contain no local declaration
 * roster or scope rules.
 */
export function blockOwnBindings(block: FreeRefNode): Set<string> {
  return collectScopeBindings(block);
}

export function switchOwnBindings(switchNode: FreeRefNode): Set<string> {
  return collectScopeBindings(switchNode);
}

/**
 * Collect free Ident uses under the shared lexical rules.
 *
 * @param module Module root (Proto or Norm)
 * @param options.importLocals Module-scope binders for normalize; omit for print
 */
export function collectFreeReferences(
  module: FreeRefNode,
  options: CollectFreeReferencesOptions = {},
): string[] {
  return collectFreeReferenceSites(module, options).map((site) => site.name);
}

/**
 * Collect free Ident uses in walk order under {@link collectFreeReferences}'s lexical rules, each
 * with the label of its innermost enclosing node that `options.ownerOf` labels (undefined outside
 * every labelled node).
 *
 * A Module opens no scope for its statements, so a module's free uses are each statement's own
 * ({@link statementFreeSites}) less the module scope, in statement order.
 */
export function collectFreeReferenceSites(
  module: FreeRefNode,
  options: CollectFreeReferenceSitesOptions = {},
): FreeReferenceSite[] {
  const importLocals = options.importLocals ?? EMPTY_SET;

  // The schema lexical walk owns declaration names and every scope transition.
  // `collectScopeBindings` reads the module's declarations and the locals of its
  // project imports from its statements; `importLocals` are the caller's addition.
  const moduleScope = new Set(collectScopeBindings(module));
  for (const name of importLocals) moduleScope.add(name);

  const ownerOf = options.ownerOf;
  const ownerAt = ownerOf === undefined ? undefined : frameOwners(ownerOf);
  const free: FreeReferenceSite[] = [];
  for (let index = 0; index < childCount(module); index += 1) {
    if (!isRuntimeChild(module, index)) continue;
    const statement = childAt(module, index);
    // An absent field holds nothing that could read a binding.
    if (statement.kind === "Missing") continue;
    for (const site of statementFreeSites(statement)) {
      if (site.tag === true && options.jsxTags !== true) continue;
      if (moduleScope.has(site.name)) continue;
      free.push({ name: site.name, owner: ownerAt?.(site.frame) });
    }
  }
  return free;
}

/** A node the walk entered (any but an Ident), and the frame it was entered from. */
interface WalkFrame {
  readonly node: FreeRefNode;
  readonly parent: WalkFrame | undefined;
}

/**
 * One free use below a statement: its name and the innermost node the walk entered around it
 * (none when the statement is itself an Ident, such as an expression a caller passes).
 */
interface StatementFreeSite {
  readonly name: string;
  readonly frame: WalkFrame | undefined;
  /** A bare component tag: a use only for a caller that asks for tags (`jsxTags`). */
  readonly tag?: true;
}

/** Each immutable statement's free uses ({@link statementFreeSites}), kept while it lives. */
const STATEMENT_FREE_SITES = new WeakMap<FreeRefNode, readonly StatementFreeSite[]>();

/**
 * The free uses below `statement`, in walk order: the uses that no scope `statement` or a node
 * below it opens binds. The enclosing module's bindings, the statement's own names included, are
 * the caller's to apply. An immutable statement ({@link isImmutableNfNode}) is walked once.
 */
function statementFreeSites(statement: FreeRefNode): readonly StatementFreeSite[] {
  const immutable = isImmutableNfNode(statement);
  if (immutable) {
    const cached = STATEMENT_FREE_SITES.get(statement);
    if (cached !== undefined) return cached;
  }
  const sites = walkStatement(statement);
  if (immutable) STATEMENT_FREE_SITES.set(statement, Object.freeze(sites));
  return sites;
}

/**
 * Each site's owner for one `ownerOf`: the label of its innermost labelled frame. Every frame is
 * labelled at most once per caller; sites share their enclosing frames.
 */
function frameOwners(
  ownerOf: (node: FreeRefNode) => string | undefined,
): (frame: WalkFrame | undefined) => string | undefined {
  const owners = new Map<WalkFrame, string | undefined>();
  const pending: WalkFrame[] = [];
  return (frame) => {
    let known: WalkFrame | undefined = frame;
    while (known !== undefined && !owners.has(known)) {
      pending.push(known);
      known = known.parent;
    }
    let owner = known === undefined ? undefined : owners.get(known);
    // Outermost first, as the walk entered them. Iterative: a chain is as deep as the tree.
    for (let at = pending.length - 1; at >= 0; at -= 1) {
      const entered = pending[at]!;
      owner = ownerOf(entered.node) ?? owner;
      owners.set(entered, owner);
    }
    pending.length = 0;
    return owner;
  };
}

/** The free uses below `statement` under the shared lexical rules, from an empty scope stack. */
function walkStatement(statement: FreeRefNode): StatementFreeSite[] {
  const free: StatementFreeSite[] = [];
  let frame: WalkFrame | undefined;
  const scopes: Array<ReadonlySet<string>> = [];
  const inScope = (name: string): boolean => scopes.some((s) => s.has(name));

  function walkBindingTarget(target: FreeRefNode): void {
    if (PatternDefault.is(target)) {
      walkBindingTarget(PatternDefault.target(target));
      walk(PatternDefault.default(target), false, false);
      return;
    }
    if (PatternProp.is(target)) {
      walkBindingTarget(PatternProp.target(target));
      const defaultValue = PatternProp.default(target);
      if (defaultValue !== undefined) walk(defaultValue, false, false);
      return;
    }
    if (ArrayPattern.is(target)) {
      for (const child of ArrayPattern.elements(target)) walkBindingTarget(child);
      return;
    }
    if (ObjectPattern.is(target)) {
      for (const child of ObjectPattern.properties(target)) walkBindingTarget(child);
      return;
    }
    if (RestElement.is(target)) walkBindingTarget(RestElement.target(target));
    // Ident / Missing are binding-only nodes and have no reference to visit.
  }

  function walkParam(param: FreeRefNode): void {
    if (Param.is(param)) {
      const defaultValue = Param.default(param);
      if (defaultValue !== undefined) walk(defaultValue, false, false);
      return;
    }
    if (!PatternParam.is(param))
      throw new Error(`free references: expected a parameter, got ${param.kind}`);
    walkBindingTarget(PatternParam.pattern(param));
    const defaultValue = PatternParam.default(param);
    if (defaultValue !== undefined) walk(defaultValue, false, false);
  }

  type ChildVisitor = (child: FreeRefNode) => void;
  function walkChild(
    parent: FreeRefNode,
    childIndex: number,
    isBindingIdent: boolean,
    inJsxAttrValue: boolean,
    visitor?: ChildVisitor,
  ): void {
    if (childIndex >= childCount(parent)) return;
    const child = childAt(parent, childIndex);
    // An absent field holds nothing that could read a binding.
    const opened =
      child.kind === "Missing" ? EMPTY_SET : sharedLexicalBindingsForChild(parent, childIndex);
    if (opened.size !== 0) scopes.push(opened);
    try {
      // A direct call: a wrapper closure would add a host frame per nesting level.
      if (visitor === undefined) walk(child, isBindingIdent, inJsxAttrValue);
      else visitor(child);
    } finally {
      if (opened.size !== 0) scopes.pop();
    }
  }

  // Runtime-analysis walker: it never descends below a type edge. Normalization's placement walk
  // counts the uses it visits without scopes (`enforceElementPlacement`): keep the two in step.
  function walk(node: FreeRefNode, isBindingIdent: boolean, inJsxAttrValue: boolean): void {
    if (Ident.is(node)) {
      if (!isBindingIdent) {
        const name = Ident.name(node);
        if (inScope(name)) return;
        free.push({ name, frame });
      }
      return;
    }
    // One host frame per nesting level besides walkChild: an input at MAX_NF_DEPTH must not
    // exhaust the stack.
    const outer = frame;
    const entered: WalkFrame = { node, parent: outer };
    frame = entered;
    try {
      if (ComponentParams.is(node) || ComponentPropsParam.is(node)) {
        // ComponentParams is a binding descriptor. Its type annotation and
        // pattern targets are not value references; the schema transition from
        // ComponentDecl already installed its locals for the complete Block.
        return;
      }
      if (ParamList.is(node)) {
        for (const param of ParamList.params(node)) walkParam(param);
        return;
      }
      if (VarDecl.is(node)) {
        // The type annotation is a type edge: never walked.
        walkChild(node, VarDecl.slots.target, true, false, walkBindingTarget);
        walkChild(node, VarDecl.slots.init, false, false);
        return;
      }
      if (ForOf.is(node)) {
        // lexicalBindingsForChild installs the loop binder for the binding
        // target/defaults, iterable RHS (TDZ), and body alike.
        walkChild(node, ForOf.slots.target, true, false, walkBindingTarget);
        walkChild(node, ForOf.slots.iterable, false, false);
        walkChild(node, ForOf.slots.body, false, false);
        return;
      }
      if (Element.is(node)) {
        // Neither an Element nor an attribute opens a lexical scope, so their
        // children are walked directly. A structural JSX ref target (`ref`) is
        // not an attr-value expression. A member tag (`<ui.Card />`) reads its head as a value.
        const tag = Element.tag(node);
        const dot = tag.indexOf(".");
        if (dot > 0) {
          const head = tag.slice(0, dot);
          if (head !== "this" && !inScope(head)) free.push({ name: head, frame: entered });
        } else if (!isIntrinsicJsxTagV1(tag) && !inScope(tag)) {
          free.push({ name: tag, frame: entered, tag: true });
        }
        for (const attr of Element.attrs(node)) {
          if (Attr.is(attr)) {
            // id values are StrLit; non-id attr values use the JSX id namespace.
            walk(Attr.value(attr), false, Attr.name(attr) !== "id");
          } else {
            walk(attr, false, inJsxAttrValue);
          }
        }
        for (const child of Element.content(node)) {
          walk(child, false, child.kind === "Element" ? false : inJsxAttrValue);
        }
        return;
      }
      for (let index = 0; index < childCount(node); index += 1) {
        if (isRuntimeChild(node, index)) walkChild(node, index, false, inJsxAttrValue);
      }
    } finally {
      frame = outer;
    }
  }

  walk(statement, false, false);
  return free;
}

/** The free reference names of each immutable declaration ({@link collectDeclFreeReferences}). */
const DECL_FREE_REFERENCES = new WeakMap<FreeRefNode, readonly string[]>();
/** The same names with each free component tag (`jsxTags`). */
const DECL_FREE_REFERENCES_WITH_TAGS = new WeakMap<FreeRefNode, readonly string[]>();

/**
 * Collect free references under one top-level declaration without treating its
 * sibling module declarations as lexical binders. The synthetic one-statement
 * module deliberately reuses the complete house walk, including function,
 * block, loop, and JSX attribute-value scope rules. An immutable declaration
 * ({@link isImmutableNfNode}) is answered once. With `jsxTags`, a free component tag is a use.
 */
export function collectDeclFreeReferences(
  decl: FreeRefNode,
  options: { readonly jsxTags?: boolean } = {},
): string[] {
  const tags = options.jsxTags === true;
  const cache = tags ? DECL_FREE_REFERENCES_WITH_TAGS : DECL_FREE_REFERENCES;
  const immutable = isImmutableNfNode(decl);
  let names = immutable ? cache.get(decl) : undefined;
  if (names === undefined) {
    names = collectFreeReferenceSites(
      { kind: "Module", atoms: [], children: [decl] },
      { jsxTags: tags },
    ).map((site) => site.name);
    if (immutable) cache.set(decl, Object.freeze(names));
  }
  // Callers own the returned array.
  return [...names];
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * An intrinsic JSX tag names an element, not a binding, as in TypeScript: a name that starts with a
 * lowercase letter or holds `-` or `:` (`<title>`, `<my-el>`, `<svg:rect>`).
 */
export function isIntrinsicJsxTagV1(tag: string): boolean {
  return /^[a-z]/u.test(tag) || tag.includes("-") || tag.includes(":");
}
