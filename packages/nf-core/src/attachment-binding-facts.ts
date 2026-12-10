/**
 * Attachment binding facts over NF: the bindings an attached program can address at a position of
 * one client declaration. One pass serves both executors (design `interpreted-attachment-bases`
 * §3.1, "Binding facts"): ESM asks it at the top of each host body, where its registration runs;
 * the interpreter asks it at an anchor.
 *
 * The facts follow what the ESM identity transform computed from Babel scopes before it consumed
 * this pass, by explicit translation from NF nodes; `client-compiler/test/attachment-babel-facts.ts`
 * keeps that computation as the oracle of a standing differential test. They differ from it in two
 * places: a `for`/`for...of` binder has no row (Babel named the loop statement's row), and a
 * control element with several row-callback children has no host and gives their parameters no
 * row. Both leave a binding unaddressable rather than ambiguous.
 * - Scope. Declaration-local only: every scope from the declaration root down to the position.
 *   Module bindings, imports and the declaration's own name are outside it. A function's
 *   parameters and its body block form one frame, parameters first (Babel's function scope); a
 *   catch binder and its block likewise. Frames are listed innermost first and a name appears
 *   once, from the innermost frame that binds it.
 * - Order inside a frame. Statements in source order; the names one declarator or parameter binds
 *   in breadth-first order over its pattern (`getBindingIdentifiers`), so `const [a, { b }, c]`
 *   lists `a, c, b`.
 * - Position. `p<i>` or `d<i>`, then `[<i>]` per array element,
 *   `.<key>` per object property (`.[computed]` when computed), `=` through a default and `...`
 *   through a rest element. NF occurrence paths are not binder positions.
 * - Kind. `let` is the only assignable kind; `const` initializers are
 *   classified from syntax against the `solid-js` exports they call; declared functions are
 *   `function`; parameters are `parameter`; everything else is `opaque`.
 * - Site. The statement-level roster row that declares the binding, when exactly one row of the
 *   declaration has its content id; a component's or slot function's parameters take the
 *   declaration's own row; a native control-flow element's only row callback takes the element's
 *   row for its parameters; parameters of any other function and loop binders have none (`null`).
 *
 * Run it on the node the client prints (the inline `"use server"` projection already applied), so
 * a generated server stub name is never a binder.
 */
import type { AttachmentBindingKind, AuthoredElementHead, AuthoredSiteRef } from "@karst/atlas";

import type { DeclNode } from "./decl-index";
import {
  ArrayPattern,
  Arrow,
  AsExpr,
  Block,
  Call,
  Case,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedPatternProp,
  CoreActionDecl,
  Default,
  For,
  ForOf,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  InlineServerCallableDecl,
  Member,
  NonNull,
  ObjectPattern,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  RestElement,
  RouterDeclaration,
  SwitchStmt,
  Try,
  VarDecl,
} from "./generated/nodes.gen";
import { isThisParam } from "./binding-names";
import { moduleBindingsV1 } from "./lexical-scope";
import { childAt, childCount, isRuntimeChild } from "./schema/walk";

/**
 * One binding a host's scope accessor exposes. `kind` comes from syntax only. `site` is the roster
 * row that declares it: the statement-level row of a declaration, the component's own declaration
 * row for its parameters, or the native control-flow element for a row callback's parameters. It
 * is null when no single row can be named (content-identical statements, a parameter of any other
 * function, a loop binder); such a binding cannot be targeted. `assignable` is true exactly when
 * the accessor has a setter, which the compiler emits only for `let`. `position` is where the
 * binder sits in its declaring syntax: the same row can bind a name at another position
 * (`(row, index)` becoming `(index, row)`), which requalification refuses to treat as the same
 * binding.
 */
export interface AttachmentBindingFactV1 {
  readonly name: string;
  readonly site: AuthoredSiteRef | null;
  readonly kind: AttachmentBindingKind;
  readonly assignable: boolean;
  readonly position: readonly string[];
}

/** The bindings at the top of one host body, keyed by the host's site ref. */
export interface AttachmentHostBindingsV1 {
  /** The declaration's own row for its slot function, or a native control-flow element's row. */
  readonly host: AuthoredSiteRef;
  readonly bindings: readonly AttachmentBindingFactV1[];
}

/** The roster rows of one declaration the pass reads. */
export interface AttachmentFactRowsV1 {
  /** Its statement-level rows (`declaration` and `statement`), in roster order. */
  readonly statements: readonly {
    readonly ref: AuthoredSiteRef;
    readonly contentId: string;
  }[];
  /** Its element rows in roster order: every JSX element and fragment, pre-order. */
  readonly elements: readonly {
    readonly ref: AuthoredSiteRef;
    readonly contentId: string;
    readonly head: AuthoredElementHead;
  }[];
}

/** One declaration prepared for binding-fact queries. Positions are child-index paths from its root. */
export interface AttachmentDeclarationFactsV1 {
  /** The bindings visible at `position`, innermost first; a Block position means its top. */
  bindingsAt(position: readonly number[]): readonly AttachmentBindingFactV1[];
  /**
   * The ESM hosts: the slot function and the row callback of every native control-flow element
   * that has exactly one, in source order.
   */
  hosts(): readonly AttachmentHostBindingsV1[];
}

/**
 * Native controls that render their children once per live branch or distinct key: a function
 * child of one of these is a host of its own (the identity transform's `SINGLE_RENDER_CONTROLS`).
 */
const ROW_CONTROLS: ReadonlySet<string> = new Set([
  "Show",
  "For",
  "Switch",
  "Match",
  "Loading",
  "Errored",
]);

type BindingKindPair = readonly [AttachmentBindingKind, AttachmentBindingKind];

/** Tuple-returning `solid-js` exports as `[value form, derived form]` element roles. */
const TUPLE_CALLEES: Readonly<Record<string, readonly [BindingKindPair, BindingKindPair]>> =
  Object.freeze({
    createSignal: [
      ["signal-getter", "signal-setter"],
      ["derived-signal-getter", "derived-signal-setter"],
    ],
    createStore: [
      ["store", "store-setter"],
      ["derived-store", "derived-store-setter"],
    ],
    createOptimistic: [
      ["optimistic-signal-getter", "optimistic-signal-setter"],
      ["derived-optimistic-signal-getter", "derived-optimistic-signal-setter"],
    ],
    createOptimisticStore: [
      ["optimistic-store", "optimistic-store-setter"],
      ["derived-optimistic-store", "derived-optimistic-store-setter"],
    ],
  });

/** Single-value `solid-js` exports with one form. */
const SINGLE_CALLEES: Readonly<Record<string, AttachmentBindingKind>> = Object.freeze({
  createMemo: "memo",
  createProjection: "projection",
  useContext: "context-value",
});

/** Kinds whose evaluation calls something (`evaluatesCall`). */
const CALLING_KINDS: ReadonlySet<string> = new Set([
  "Call",
  "CollectionDecl",
  "ChainCall",
  "New",
  "Await",
  "Yield",
  "TaggedTemplate",
  "DynamicImport",
]);
/** Function kinds: code below them does not run at initialization. */
const FUNCTION_KINDS: ReadonlySet<string> = new Set([
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "InlineServerFunction",
  "InlineServerCallableDecl",
  "MethodProp",
  "ComputedMethodProp",
  "ClassMethod",
  "ClassComputedMethod",
  "ClassConstructor",
]);
/** First-argument kinds that are provably not a function (`overloadForm` "value"). */
const VALUE_ARGUMENT_KINDS: ReadonlySet<string> = new Set([
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "TemplateLit",
  "ObjectLit",
  "ArrayLit",
  "Unary",
  "Binary",
]);
/** NF kinds the client prints as a statement (Babel `isStatement`, blocks aside). */
const STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "VarDecl",
  "ExprStmt",
  "FuncDecl",
  "InlineServerCallableDecl",
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
  "ComponentDecl",
  "ClassDecl",
  "EnumDecl",
  "Return",
  "If",
  "While",
  "ForOf",
  "SwitchStmt",
  "Break",
  "Continue",
  "Throw",
  "Try",
  "For",
]);

function unwrapTypeScript(node: DeclNode): DeclNode {
  let current = node;
  for (;;) {
    if (AsExpr.is(current)) current = AsExpr.operand(current);
    else if (NonNull.is(current)) current = NonNull.operand(current);
    else return current;
  }
}

function evaluatesCall(node: DeclNode): boolean {
  if (CALLING_KINDS.has(node.kind)) return true;
  if (FUNCTION_KINDS.has(node.kind)) return false;
  for (let index = 0; index < childCount(node); index += 1) {
    if (isRuntimeChild(node, index) && evaluatesCall(childAt(node, index))) return true;
  }
  return false;
}

/** `value`, `derived`, or null when syntax cannot tell which overload a first argument selects. */
function overloadForm(argument: DeclNode | undefined): "value" | "derived" | null {
  if (argument === undefined) return "value";
  const node = unwrapTypeScript(argument);
  if (node.kind === "Arrow" || node.kind === "FunctionExpr") return "derived";
  return VALUE_ARGUMENT_KINDS.has(node.kind) ? "value" : null;
}

/** A binder one declarator or parameter introduces, with its Babel-shaped position. */
interface Binder {
  readonly name: string;
  readonly position: readonly string[];
}

/**
 * The names `target` binds, breadth-first as Babel's `getBindingIdentifiers` visits its AST:
 * an object property and a default are levels of their own. `assign` wraps the root in a default.
 */
function bindersOf(target: DeclNode, base: readonly string[], assign = false): Binder[] {
  type Item = { readonly node: DeclNode; readonly assign: boolean; readonly path: string[] };
  const out: Binder[] = [];
  const queue: Item[] = [{ node: target, assign, path: [...base] }];
  for (let head = 0; head < queue.length; head += 1) {
    const { node, assign: wrapped, path } = queue[head]!;
    if (wrapped) {
      queue.push({ node, assign: false, path: [...path, "="] });
      continue;
    }
    if (Ident.is(node)) out.push({ name: Ident.name(node), position: Object.freeze(path) });
    else if (PatternDefault.is(node))
      queue.push({ node: PatternDefault.target(node), assign: false, path: [...path, "="] });
    else if (RestElement.is(node))
      queue.push({ node: RestElement.target(node), assign: false, path: [...path, "..."] });
    else if (ArrayPattern.is(node)) {
      ArrayPattern.elements(node).forEach((element, index) => {
        if (element.kind !== "Missing")
          queue.push({ node: element, assign: false, path: [...path, `[${index}]`] });
      });
    } else if (ObjectPattern.is(node)) {
      for (const property of ObjectPattern.properties(node))
        queue.push({ node: property, assign: false, path });
    } else if (PatternProp.is(node)) {
      queue.push({
        node: PatternProp.target(node),
        assign: PatternProp.default(node) !== undefined,
        path: [...path, `.${PatternProp.key(node)}`],
      });
    } else if (ComputedPatternProp.is(node)) {
      queue.push({
        node: ComputedPatternProp.target(node),
        assign: false,
        path: [...path, ".[computed]"],
      });
    }
  }
  return out;
}

type Role = { readonly kind: "slot" } | { readonly kind: "row"; readonly element: AuthoredSiteRef };

const pathKey = (path: readonly number[]): string => path.join(",");

/**
 * Prepare `declaration` (the node the client prints) of `module` with its roster `rows`. Throws
 * when the element rows do not follow the declaration's JSX in pre-order: the rows belong to
 * another tree.
 */
export function attachmentDeclarationFactsV1(
  declaration: DeclNode,
  module: DeclNode,
  rows: AttachmentFactRowsV1,
): AttachmentDeclarationFactsV1 {
  const statementRefs = new Map<string, AuthoredSiteRef[]>();
  for (const row of rows.statements) {
    const refs = statementRefs.get(row.contentId);
    if (refs === undefined) statementRefs.set(row.contentId, [row.ref]);
    else refs.push(row.ref);
  }
  /** The one row of this declaration with the node's content id, or null. */
  const statementRef = (node: DeclNode): AuthoredSiteRef | null => {
    const refs = node.id === undefined ? undefined : statementRefs.get(node.id);
    return refs?.length === 1 ? refs[0]! : null;
  };
  // The declaration's own names are module bindings: never a `solid-js` import.
  const rootNames = new Set(
    VarDecl.is(declaration)
      ? bindersOf(VarDecl.target(declaration), []).map((binder) => binder.name)
      : [declaredStatementName(declaration) ?? []].flat(),
  );

  // The slot function: the declaration itself, or the function its declarator initializes.
  const slotPath: readonly number[] | undefined =
    FuncDecl.is(declaration) || ComponentDecl.is(declaration)
      ? []
      : VarDecl.is(declaration) &&
          VarDecl.init(declaration) !== undefined &&
          (Arrow.is(VarDecl.init(declaration)!) || FunctionExpr.is(VarDecl.init(declaration)!))
        ? [VarDecl.slots.init]
        : undefined;

  // Native control-flow row callbacks, by path: found by numbering JSX in pre-order against the
  // element rows. The walk stops once every control-flow row is placed.
  const rowCallbacks = new Map<string, AuthoredSiteRef>();
  const callbackPaths: (readonly number[])[] = [];
  let pendingControls = rows.elements.filter(
    (row) => row.head.kind === "control-flow" && ROW_CONTROLS.has(row.head.binding),
  ).length;
  if (pendingControls > 0) {
    let next = 0;
    const visit = (node: DeclNode, path: number[]): boolean => {
      if (node.kind === "Element" || node.kind === "Fragment") {
        const row = rows.elements[next];
        if (row === undefined || row.contentId !== node.id) {
          throw new Error(
            `attachment binding facts: element row ${next} does not match the declaration's JSX`,
          );
        }
        next += 1;
        if (row.head.kind === "control-flow" && ROW_CONTROLS.has(row.head.binding)) {
          // Content children follow the attribute list, type arguments and ref slots. Several row
          // callbacks would share the element's row, so none of them is a host and their
          // parameters have no row.
          const callbacks: number[] = [];
          for (let index = 3; index < childCount(node); index += 1) {
            const kind = childAt(node, index).kind;
            if (kind === "Arrow" || kind === "FunctionExpr") callbacks.push(index);
          }
          if (callbacks.length === 1) {
            const at = [...path, callbacks[0]!];
            rowCallbacks.set(pathKey(at), row.ref);
            callbackPaths.push(at);
          }
          pendingControls -= 1;
          if (pendingControls === 0) return true;
        }
      }
      for (let index = 0; index < childCount(node); index += 1) {
        path.push(index);
        const done = visit(childAt(node, index), path);
        path.pop();
        if (done) return true;
      }
      return false;
    };
    visit(declaration, []);
  }

  const roleAt = (path: readonly number[]): Role | undefined => {
    if (slotPath !== undefined && pathKey(path) === pathKey(slotPath)) return { kind: "slot" };
    const element = rowCallbacks.get(pathKey(path));
    return element === undefined ? undefined : { kind: "row", element };
  };

  const imports = moduleBindingsV1(module);
  /** The `solid-js` export a callee names when nothing declaration-local shadows it. */
  const kernel = (callee: DeclNode, local: ReadonlySet<string>): string | undefined => {
    const resolve = (name: string): string | undefined => {
      if (local.has(name) || rootNames.has(name)) return undefined;
      const binding = imports.get(name);
      if (binding?.kind !== "import" || binding.import === undefined) return undefined;
      const { target, imported } = binding.import;
      return target.kind === "package" && target.target === "solid-js" ? imported : undefined;
    };
    if (Ident.is(callee)) return resolve(Ident.name(callee));
    if (Member.is(callee)) {
      const object = Member.object(callee);
      if (!Ident.is(object)) return undefined;
      const imported = resolve(Ident.name(object));
      if (imported === undefined) return undefined;
      return imported === "*" ? Member.name(callee) : `${imported}.${Member.name(callee)}`;
    }
    return undefined;
  };

  /** The kind of one `const` binder, from its declarator's syntax. */
  const constKind = (
    target: DeclNode,
    init: DeclNode | undefined,
    name: string,
    local: ReadonlySet<string>,
  ): AttachmentBindingKind => {
    if (init === undefined) return "const-value";
    const value = unwrapTypeScript(init);
    if (!Call.is(value)) return evaluatesCall(value) ? "opaque" : "const-value";
    const callee = kernel(Call.callee(value), local);
    if (callee === undefined) return "opaque";
    const single = SINGLE_CALLEES[callee];
    if (single !== undefined)
      return Ident.is(target) && Ident.name(target) === name ? single : "opaque";
    const tuple = TUPLE_CALLEES[callee];
    if (tuple === undefined || !ArrayPattern.is(target)) return "opaque";
    const position = ArrayPattern.elements(target).findIndex(
      (element) => Ident.is(element) && Ident.name(element) === name,
    );
    if (position !== 0 && position !== 1) return "opaque";
    const form = overloadForm(Call.argCount(value) === 0 ? undefined : Call.arg(value, 0));
    return form === null ? "opaque" : tuple[form === "value" ? 0 : 1][position]!;
  };

  /** Facts of one `const`/`let` declarator. */
  const declaratorFacts = (
    node: DeclNode,
    prefix: string,
    site: AuthoredSiteRef | null,
    local: ReadonlySet<string>,
  ): AttachmentBindingFactV1[] => {
    if (!VarDecl.is(node)) return [];
    const target = VarDecl.target(node);
    const kind = VarDecl.declKind(node);
    return bindersOf(target, [prefix]).map(({ name, position }) =>
      kind === "let"
        ? fact(name, site, "let", true, position)
        : fact(name, site, constKind(target, VarDecl.init(node), name, local), false, position),
    );
  };

  /** Names a statement list binds, for shadowing checks before its facts exist. */
  const statementNames = (statements: readonly DeclNode[]): string[] =>
    statements.flatMap((statement) =>
      VarDecl.is(statement)
        ? bindersOf(VarDecl.target(statement), []).map((binder) => binder.name)
        : [declaredStatementName(statement) ?? []].flat(),
    );

  /** Facts of a block's (or switch clause list's) statements, in source order. */
  const statementFacts = (
    statements: readonly DeclNode[],
    outer: ReadonlySet<string>,
  ): AttachmentBindingFactV1[] => {
    const local = new Set([...outer, ...statementNames(statements)]);
    return statements.flatMap((statement): AttachmentBindingFactV1[] => {
      if (VarDecl.is(statement))
        return declaratorFacts(statement, "d0", statementRef(statement), local);
      if (
        FuncDecl.is(statement) ||
        ComponentDecl.is(statement) ||
        InlineServerCallableDecl.is(statement)
      ) {
        const name = declaredStatementName(statement)!;
        return [fact(name, statementRef(statement), "function", false, [])];
      }
      if (RouterDeclaration.is(statement) || CoreActionDecl.is(statement)) {
        const name = declaredStatementName(statement)!;
        return [fact(name, statementRef(statement), "opaque", false, ["d0"])];
      }
      return [];
    });
  };

  /** Parameter facts of a function or component, with the row its role gives them. */
  const parameterFacts = (fn: DeclNode, role: Role | undefined): AttachmentBindingFactV1[] => {
    const site =
      role === undefined ? null : role.kind === "slot" ? statementRef(declaration) : role.element;
    if (ComponentDecl.is(fn)) {
      const params = ComponentDecl.params(fn);
      if (params === undefined) return [];
      if (ComponentPropsParam.is(params))
        return [fact(ComponentPropsParam.local(params), site, "parameter", false, ["p0"])];
      if (!ComponentParams.is(params)) return [];
      const facts: AttachmentBindingFactV1[] = [];
      for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
        facts.push(
          fact(ComponentParams.bindingLocal(params, index), site, "parameter", false, [
            "p0",
            `.${ComponentParams.bindingProp(params, index)}`,
          ]),
        );
      }
      return facts;
    }
    const list = childAt(fn, FunctionLike.slots.params);
    if (!ParamList.is(list)) return [];
    return ParamList.params(list).flatMap((param, index): AttachmentBindingFactV1[] => {
      if (isThisParam(param)) return [];
      const binders = Param.is(param)
        ? [
            {
              name: Param.name(param),
              position: Object.freeze(
                Param.default(param) === undefined ? [`p${index}`] : [`p${index}`, "="],
              ),
            },
          ]
        : PatternParam.is(param)
          ? bindersOf(
              PatternParam.pattern(param),
              [`p${index}`],
              PatternParam.default(param) !== undefined,
            )
          : [];
      return binders.map(({ name, position }) => fact(name, site, "parameter", false, position));
    });
  };

  /**
   * The frame `parent` opens for its child `index`, or undefined. `path` is the parent's path,
   * `statement` its nearest enclosing statement, `outer` every name visible at the parent.
   */
  const frameFor = (
    parent: DeclNode,
    path: readonly number[],
    index: number,
    statement: DeclNode | undefined,
    outer: ReadonlySet<string>,
  ): AttachmentBindingFactV1[] | undefined => {
    if (ComponentDecl.is(parent)) {
      if (index === ComponentDecl.slots.typeParams) return undefined;
      return parameterFacts(parent, roleAt(path));
    }
    if (FunctionLike.is(parent)) {
      if (index === FunctionLike.slots.typeParams) return undefined;
      const facts = parameterFacts(parent, roleAt(path));
      const self = FunctionExpr.is(parent) ? FunctionExpr.name(parent) : undefined;
      if (self !== undefined)
        facts.push(
          fact(self, statement === undefined ? null : statementRef(statement), "opaque", false, []),
        );
      return facts;
    }
    if (Block.is(parent)) return statementFacts(Block.statements(parent), outer);
    if (ForOf.is(parent)) {
      const kind = ForOf.declKind(parent);
      return bindersOf(ForOf.target(parent), ["d0"]).map(({ name, position }) =>
        kind === "let"
          ? fact(name, null, "let", true, position)
          : fact(name, null, "const-value", false, position),
      );
    }
    if (For.is(parent)) {
      const declarations = For.initDeclarations(parent);
      const local = new Set([...outer, ...statementNames(declarations)]);
      return declarations.flatMap((node, at) => declaratorFacts(node, `d${at}`, null, local));
    }
    if (SwitchStmt.is(parent)) {
      if (index === SwitchStmt.slots.discriminant) return undefined;
      const statements = SwitchStmt.clauses(parent).flatMap((clause): DeclNode[] =>
        Case.is(clause)
          ? [...Case.statements(clause)]
          : Default.is(clause)
            ? [...Default.statements(clause)]
            : [],
      );
      return statementFacts(statements, outer);
    }
    if (Try.is(parent)) {
      if (index !== Try.slots.catchBinding && index !== Try.slots.catchBlock) return undefined;
      // A catch binder, a pattern's names included, is opaque at the empty position.
      const binder = Try.catchBinding(parent);
      return binder === undefined
        ? undefined
        : bindersOf(binder, []).map(({ name }) =>
            fact(name, statementRef(parent), "opaque", false, []),
          );
    }
    return undefined;
  };

  /** Whether `child` of `parent` is the block whose declarations join `parent`'s frame. */
  const joinsFrame = (parent: DeclNode, index: number): boolean =>
    ((FunctionLike.is(parent) || ComponentDecl.is(parent)) &&
      index === FunctionLike.slots.body &&
      childAt(parent, index).kind === "Block") ||
    (Try.is(parent) && index === Try.slots.catchBlock);

  const bindingsAt = (position: readonly number[]): readonly AttachmentBindingFactV1[] => {
    const frames: AttachmentBindingFactV1[][] = [];
    const visible = new Set<string>();
    let node = declaration;
    let statement: DeclNode | undefined;
    let joinNext = false;
    const enter = (facts: AttachmentBindingFactV1[], join: boolean) => {
      if (join && frames.length > 0) frames[frames.length - 1]!.push(...facts);
      else frames.push(facts);
      for (const item of facts) visible.add(item.name);
    };
    for (let depth = 0; depth <= position.length; depth += 1) {
      if (STATEMENT_KINDS.has(node.kind)) statement = node;
      const atEnd = depth === position.length;
      // The position itself opens only a block's own declarations: the top of that block.
      if (atEnd && node.kind !== "Block") break;
      const index = atEnd ? 0 : position[depth]!;
      if (!atEnd && (index < 0 || index >= childCount(node)))
        throw new Error(
          `attachment binding facts: position [${position.join(",")}] leaves the tree`,
        );
      const facts = frameFor(node, position.slice(0, depth), index, statement, visible);
      const join = joinNext;
      joinNext = !atEnd && facts !== undefined && joinsFrame(node, index);
      if (facts !== undefined) enter(facts, join && node.kind === "Block");
      if (atEnd) break;
      node = childAt(node, index);
    }
    const seen = new Set<string>();
    const out: AttachmentBindingFactV1[] = [];
    for (let at = frames.length - 1; at >= 0; at -= 1) {
      for (const item of frames[at]!) {
        if (seen.has(item.name)) continue;
        seen.add(item.name);
        out.push(item);
      }
    }
    return Object.freeze(out);
  };

  /** The position at the top of a function's body. */
  const bodyOf = (fnPath: readonly number[]): readonly number[] => [
    ...fnPath,
    FunctionLike.slots.body,
  ];

  const hosts = (): readonly AttachmentHostBindingsV1[] => {
    const out: AttachmentHostBindingsV1[] = [];
    const slotHost = statementRef(declaration);
    if (slotPath !== undefined && slotHost !== null)
      out.push(Object.freeze({ host: slotHost, bindings: bindingsAt(bodyOf(slotPath)) }));
    for (const path of callbackPaths) {
      out.push(
        Object.freeze({
          host: rowCallbacks.get(pathKey(path))!,
          bindings: bindingsAt(bodyOf(path)),
        }),
      );
    }
    return Object.freeze(out);
  };

  return Object.freeze({ bindingsAt, hosts });
}

function fact(
  name: string,
  site: AuthoredSiteRef | null,
  kind: AttachmentBindingKind,
  assignable: boolean,
  position: readonly string[],
): AttachmentBindingFactV1 {
  return Object.freeze({ name, site, kind, assignable, position: Object.freeze([...position]) });
}

/** The single name a non-`VarDecl` statement declares into its block, or undefined. */
function declaredStatementName(statement: DeclNode): string | undefined {
  if (FuncDecl.is(statement)) return FuncDecl.name(statement);
  if (ComponentDecl.is(statement)) return ComponentDecl.name(statement);
  if (InlineServerCallableDecl.is(statement)) return InlineServerCallableDecl.name(statement);
  if (RouterDeclaration.is(statement)) return RouterDeclaration.name(statement);
  if (CoreActionDecl.is(statement)) return CoreActionDecl.name(statement);
  return undefined;
}
