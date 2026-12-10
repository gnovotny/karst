/**
 * Lift names of bind-position handlers and memo expressions: each name is minted
 * (`lift-identity.ts`) behind the reparse-congruence check of a pinned synthetic source image.
 */
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { NormKind, NormNode } from "@karst/nf-core";
import {
  bindingNames,
  childAt,
  childCount,
  forEachRuntimeChild,
  isRuntimeChild,
} from "@karst/nf-core";
import {
  Attr,
  Block,
  Call,
  ChainCall,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  CoreActionDecl,
  For,
  ForOf,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
  Param,
  ParamList,
  PatternParam,
  RouterDeclaration,
  SwitchStmt,
  VarDecl,
} from "@karst/nf-core/nodes";
import { blockOwnBindings, NO_CATALOG_RECORDS_V1, switchOwnBindings } from "@karst/nf-core";
import { mintMemoLiftName, mintHandlerLiftName } from "./lift-identity";
import type { LiftRootClassificationOptions } from "./lift-root";
import { parseToProto, SINGLE_SOURCE_PRINT_SPECIFIERS } from "./normalize";
import { printModule } from "./print";
import { observeSourceParsing } from "./source-parse-observer";
import { assignIds } from "./hash";

/**
 * Dummy content id for synthetic print wrappers. The printer never reads ids;
 * only the candidate Arrow's real id is compared after re-lower.
 */
const HANDLER_WRAPPER_ID = `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

/**
 * The declaration that owns a component-context lift.  A PropRead is stored
 * with its canonical property path, but its source spelling comes from the
 * owning ComponentParams form (annotated local or destructured alias).  Keep
 * the complete declaration here rather than guessing a standalone `props`
 * spelling when rebuilding the source-image wrapper.
 */
export type LiftComponentContext = NormNode;

/** Build a NormNode shell for print-only use (ids are inert). */
const wrapNode = (
  kind: NormKind,
  atoms: readonly string[],
  children: readonly NormNode[],
): NormNode => ({ kind, atoms, children, id: HANDLER_WRAPPER_ID }) as NormNode;

/**
 * First bind-position (`on[A-Z]`) Arrow under `root`, pre-order — or `undefined`.
 * Runtime-analysis walk: an attribute never sits below a type edge.
 */
function firstBindArrow(root: NormNode): NormNode | undefined {
  if (Attr.is(root) && /^on[A-Z]/.test(Attr.name(root))) {
    const v = Attr.value(root);
    if (v.kind === "Arrow") return v;
  }
  for (let i = 0; i < childCount(root); i += 1) {
    if (!isRuntimeChild(root, i)) continue;
    const hit = firstBindArrow(childAt(root, i));
    if (hit) return hit;
  }
  return undefined;
}

/**
 * First read-position expression under the pinned congruence wrapper
 * (`label={EXPR}` on a Text). Mirrors {@link firstBindArrow} for `__m_` lifts.
 */
function firstLabelAttrExpr(root: NormNode): NormNode | undefined {
  if (Attr.is(root) && Attr.name(root) === "label") {
    return Attr.value(root);
  }
  for (let i = 0; i < childCount(root); i += 1) {
    if (!isRuntimeChild(root, i)) continue;
    const hit = firstLabelAttrExpr(childAt(root, i));
    if (hit) return hit;
  }
  return undefined;
}

/** Free Idents in an expression tree (same engine as handler free-idents). */
function freeIdentsInExpr(expr: NormNode): string[] {
  // Reuse the handler free-ident walk by wrapping as a zero-param arrow body.
  const shell = {
    kind: "Arrow",
    atoms: [] as readonly string[],
    children: [
      { kind: "ParamList", atoms: [] as readonly string[], children: [] as readonly NormNode[] },
      { kind: "Missing", atoms: [] as readonly string[], children: [] as readonly NormNode[] },
      expr,
      { kind: "Missing", atoms: [] as readonly string[], children: [] as readonly NormNode[] },
    ],
    id: HANDLER_WRAPPER_ID,
  } as NormNode;
  return freeIdentsInHandler(shell);
}

/**
 * Free Ident atoms in a handler Arrow — names referenced but not bound by an
 * enclosing Param / block-local VarDecl in the subtree. Used
 * to seed the synthetic congruence wrapper so KST_UNRESOLVED_IDENTIFIER does not reject free
 * module captures that the candidate legitimately carries.
 *
 * Block scope uses the shared {@link blockOwnBindings} engine (free-refs /
 * normalize KST_UNRESOLVED_IDENTIFIER walker) so forward-captured block locals are **not** free
 * and are never wrapper-seeded.
 */
function freeIdentsInHandler(arrow: NormNode): string[] {
  const free = new Set<string>();
  // Runtime-analysis walk: free value references; it never descends below a type edge.
  // One function for every child visit, so the walk creates no closure per node.
  const walkChild = (child: NormNode, _index: number, env: ReadonlySet<string>): void =>
    walk(child, env);
  const walk = (n: NormNode, env: ReadonlySet<string>): void => {
    // Both InlineServerCallableDecl forms: the named declaration and the inline
    // InlineServerFunction (which binds no name).
    if (FunctionLike.is(n)) {
      const inner = new Set(env);
      // FuncDecl name is in scope for its own body (recursive) and is NOT free.
      const ownName = FuncDecl.is(n)
        ? FuncDecl.name(n)
        : InlineServerCallableDecl.is(n)
          ? InlineServerCallableDecl.name(n)
          : FunctionExpr.is(n)
            ? FunctionExpr.name(n)
            : undefined;
      if (ownName !== undefined) inner.add(ownName);
      for (const p of ParamList.params(FunctionLike.params(n))) {
        if (Param.is(p)) inner.add(Param.name(p));
        else for (const name of bindingNames(PatternParam.pattern(p))) inner.add(name);
      }
      // The return type and type parameters are type edges: no runtime reference lies below.
      walk(FunctionLike.body(n), inner);
      return;
    }
    if (Block.is(n)) {
      // Shared scope engine with free-refs.ts / normalize.ts: all block-local
      // VarDecl + FuncDecl names are in scope for the whole block (forward
      // capture / hoist parity — not sequential TDZ-style introduction).
      const inner = new Set(env);
      for (const name of blockOwnBindings(n)) inner.add(name);
      for (let index = 0; index < Block.statementCount(n); index += 1) {
        const stmt: NormNode = Block.statement(n, index);
        if (VarDecl.is(stmt)) {
          // Name already in `inner` via blockOwnBindings; walk the init under
          // the full block scope.
          const init = VarDecl.init(stmt);
          if (init !== undefined) walk(init, inner);
          continue;
        }
        if (
          FuncDecl.is(stmt) ||
          CoreActionDecl.is(stmt) ||
          RouterDeclaration.is(stmt) ||
          InlineServerCallableDecl.is(stmt) ||
          InlineServerFunction.is(stmt)
        ) {
          // The declaration's runtime children; `Missing` fields bind and reference nothing.
          forEachRuntimeChild(stmt, walkChild, inner);
          const name = blockDeclarationName(stmt);
          if (name !== undefined) inner.add(name);
          continue;
        }
        if (ForOf.is(stmt)) {
          walk(ForOf.iterable(stmt), inner);
          const bodyEnv = new Set(inner);
          for (const name of bindingNames(ForOf.target(stmt))) bodyEnv.add(name);
          walk(ForOf.body(stmt), bodyEnv);
          continue;
        }
        walk(stmt, inner);
      }
      return;
    }
    if (n.kind === "SwitchStmt") {
      // The discriminant is evaluated in the enclosing scope; all clause
      // tests and bodies share the switch lexical scope. A clause (`Case` or
      // `Default`) is walked structurally: its test and statements alike.
      walk(SwitchStmt.discriminant(n), env);
      const inner = new Set(env);
      for (const name of switchOwnBindings(n)) inner.add(name);
      for (const clause of SwitchStmt.clauses(n)) walk(clause, inner);
      return;
    }
    if (n.kind === "For") {
      // The init binding is in scope for every slot of the loop.
      const inner = new Set(env);
      const declarations = For.initDeclarations(n);
      for (const declaration of declarations) {
        for (const name of bindingNames(VarDecl.target(declaration))) inner.add(name);
      }
      for (const declaration of declarations) {
        walk(VarDecl.target(declaration), inner);
        const init = VarDecl.init(declaration);
        if (init !== undefined) walk(init, inner);
      }
      const initExpression = For.initExpression(n);
      if (initExpression !== undefined) walk(initExpression, inner);
      const test = For.test(n);
      if (test !== undefined) walk(test, inner);
      const update = For.update(n);
      if (update !== undefined) walk(update, inner);
      walk(For.body(n), inner);
      return;
    }
    if (Ident.is(n)) {
      const name = Ident.name(n);
      if (!env.has(name)) free.add(name);
      return;
    }
    // Split kind: CollectionDecl cannot reach here (module-level declaration only; this walks a
    // handler or read-position expression). It would take the structural walk below.
    if (Call.is(n)) {
      walk(Call.callee(n), env);
      for (const argument of Call.args(n)) walk(argument, env);
      return;
    }
    if (ChainCall.is(n)) {
      for (const argument of ChainCall.args(n)) walk(argument, env);
      return;
    }
    forEachRuntimeChild(n, walkChild, env);
  };
  walk(arrow, new Set());
  return [...free].sort();
}

/**
 * Synthetic wrapper binding for reparse-congruence. Avoids colliding with free
 * Idents the handler body references (e.g. a module const named `root`).
 */
function pickHandlerWrapperName(free: readonly string[]): string {
  return pickSyntheticName("root", new Set(free));
}

/** Pick a deterministic synthetic binding name outside the source-image free set. */
function pickSyntheticName(base: string, forbidden: ReadonlySet<string>): string {
  if (!forbidden.has(base)) return base;
  let i = 0;
  while (forbidden.has(`${base}$${i}`)) i += 1;
  return `${base}$${i}`;
}

/** Component wrapper name, kept distinct from free refs and the outer wrapper. */
function pickComponentWrapperName(free: readonly string[], outerWrapperName: string): string {
  const forbidden = new Set(free);
  forbidden.add(outerWrapperName);
  return pickSyntheticName("LiftContext", forbidden);
}

/** The name a block-level declaration binds; an inline server function binds none. */
function blockDeclarationName(stmt: NormNode): string | undefined {
  if (InlineServerFunction.is(stmt)) return undefined;
  if (InlineServerCallableDecl.is(stmt)) return InlineServerCallableDecl.name(stmt);
  if (FuncDecl.is(stmt)) return FuncDecl.name(stmt);
  if (CoreActionDecl.is(stmt)) return CoreActionDecl.name(stmt);
  if (RouterDeclaration.is(stmt)) return RouterDeclaration.name(stmt);
  return undefined;
}

function componentParamLocals(component: LiftComponentContext | undefined): readonly string[] {
  if (component === undefined) return [];
  if (!ComponentDecl.is(component)) {
    throw new Error(`expected a structurally complete ComponentDecl, got ${component.kind}`);
  }
  const params = ComponentDecl.params(component);
  if (params === undefined) return [];
  if (ComponentPropsParam.is(params)) return [ComponentPropsParam.local(params)];
  const locals: string[] = [];
  for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
    locals.push(ComponentParams.bindingLocal(params, index));
  }
  return locals;
}

/** Place a lift under the same nested template-binder scopes as its source. */
function templateLiftElement(
  valueName: string,
  value: NormNode,
  templateBinders: readonly string[],
  templateSources: readonly string[],
): NormNode {
  const missing = (): NormNode => wrapNode("Missing", [], []);
  let element = wrapNode(
    "Element",
    ["Text"],
    [wrapNode("AttrList", [], [wrapNode("Attr", [valueName], [value])]), missing(), missing()],
  );
  for (let index = templateBinders.length - 1; index >= 0; index -= 1) {
    element = wrapNode(
      "Element",
      ["For"],
      [
        wrapNode(
          "AttrList",
          [],
          [
            wrapNode(
              "Attr",
              ["each"],
              [wrapNode("Call", [], [wrapNode("Ident", [templateSources[index]!], []), missing()])],
            ),
          ],
        ),
        missing(),
        missing(),
        wrapNode(
          "Arrow",
          [],
          [
            wrapNode(
              "ParamList",
              [],
              [wrapNode("Param", [templateBinders[index]!], [missing(), missing()])],
            ),
            missing(),
            element,
            missing(),
          ],
        ),
      ],
    );
  }
  return element;
}

/**
 * Rebuild a candidate lift inside the owning component context.  The
 * candidate itself is still the only node whose identity is compared; the
 * synthetic block exists so the printer can use the owner's ComponentParams
 * spelling for contextual PropRead nodes.
 */
function componentLiftSourceImage(
  element: NormNode,
  component: LiftComponentContext,
  componentName: string,
): NormNode {
  if (component.kind !== "ComponentDecl") {
    throw new Error("component lift context must be a ComponentDecl");
  }
  const params = ComponentDecl.params(component);
  const typeParams = ComponentDecl.typeParams(component);
  const declaratorType = ComponentDecl.declaratorType(component);
  const block = wrapNode("Block", [], [wrapNode("Return", [], [element])]);
  // The declared return type is not part of the source image. The declarator type is: it types
  // an unannotated props parameter.
  return wrapNode("ComponentDecl", ComponentDecl.withName(component, componentName), [
    params ?? wrapNode("Missing", [], []),
    wrapNode("Missing", [], []),
    block,
    typeParams ?? wrapNode("Missing", [], []),
    declaratorType ?? wrapNode("Missing", [], []),
  ]);
}

function sourceImageModule(
  rootName: string,
  valueName: string,
  value: NormNode,
  component: LiftComponentContext | undefined,
  seedDecls: readonly NormNode[],
  componentName: string | undefined,
  templateBinders: readonly string[] = [],
  templateSources: readonly string[] = [],
): NormNode {
  const element = templateLiftElement(valueName, value, templateBinders, templateSources);
  const root =
    component === undefined
      ? wrapNode(
          "VarDecl",
          ["const"],
          [wrapNode("Ident", [rootName], []), wrapNode("Missing", [], []), element],
        )
      : componentLiftSourceImage(element, component, componentName ?? "LiftContext");
  return wrapNode("Module", [], [...seedDecls, root]);
}

/**
 * Pinned synthetic source image for reparse-congruence.
 * Attr context is required so re-lower runs the bind-arrow path. Free Idents
 * are seeded as dummy `const` decls so the module-level KST_UNRESOLVED_IDENTIFIER namespace check
 * does not reject legitimate free captures (the comparison is on the Arrow
 * content id alone). Shape:
 *
 * ```
 * const a = 0;
 * const root = (
 *   <Text onTap={ARROW} />
 * );
 * ```
 *
 * When `component` is supplied, the same attr is placed inside a synthetic
 * complete component block using that component's original params. This
 * preserves contextual prop spelling for `PropRead` without inventing a
 * standalone prop grammar. `templateBinders` adds synthetic nested `<For>`
 * shells so template-item PropReads re-lower in their actual lexical scope.
 */
export function handlerArrowSourceImage(
  arrow: NormNode,
  component?: LiftComponentContext,
  templateBinders: readonly string[] = [],
): string {
  // Seed free Idents that can appear as binding names. Language-value Idents
  // (`undefined` / `NaN` / `Infinity`) are exempted from KST_UNRESOLVED_IDENTIFIER inside handler
  // bodies at normalize and need no seed. Reserved-word free Idents
  // (`true`/`false`/`null`) cannot be seeded as decls; their print form rewrites
  // to BoolLit/NullLit and the content-id compare rejects them.
  const free = freeIdentsInHandler(arrow);
  const wrapperName = pickHandlerWrapperName(free);
  const componentName =
    component === undefined ? undefined : pickComponentWrapperName(free, wrapperName);
  const seeds = free.filter(
    (name) =>
      name !== "undefined" &&
      name !== "NaN" &&
      name !== "Infinity" &&
      name !== "true" &&
      name !== "false" &&
      name !== "null" &&
      name !== wrapperName,
  );
  const forbidden = new Set([
    ...free,
    ...templateBinders,
    ...componentParamLocals(component),
    wrapperName,
  ]);
  if (componentName !== undefined) forbidden.add(componentName);
  const templateSources = templateBinders.map((_, index) => {
    const name = pickSyntheticName(`templateItems$${index}`, forbidden);
    forbidden.add(name);
    return name;
  });
  const seedDecls = seeds
    .map((name) =>
      wrapNode(
        "VarDecl",
        ["const"],
        [wrapNode("Ident", [name], []), wrapNode("Missing", [], []), wrapNode("NumLit", ["0"], [])],
      ),
    )
    .concat(
      templateSources.map((name) =>
        wrapNode(
          "VarDecl",
          ["const"],
          [
            wrapNode("Ident", [name], []),
            wrapNode("Missing", [], []),
            wrapNode(
              "Arrow",
              [],
              [
                wrapNode("ParamList", [], []),
                wrapNode("Missing", [], []),
                wrapNode("ArrayLit", [], []),
                wrapNode("Missing", [], []),
              ],
            ),
          ],
        ),
      ),
    );
  const shell = sourceImageModule(
    wrapperName,
    "onTap",
    arrow,
    component,
    seedDecls,
    componentName,
    templateBinders,
    templateSources,
  );
  // The image reparses as a single source, so its import targets spell from that module.
  return printModule(shell, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
}

/**
 * REPARSE-CONGRUENCE — the single provenance law for wire/NF handler arrows
 * (one normalization at the wire boundary).
 *
 * PRINT the candidate handler arrow in the pinned attr-context wrapper and
 * RE-LOWER the printed source. The re-lowered bind-arrow content id must equal
 * the candidate's. Automatically rejects non-canonical atoms
 * (`Ident(["true"])`, `NumLit(["NaN"|"01"|"Infinity"])`), wire-JSX hidden in a
 * VarDecl initializer, a nested declaration whose print↔re-lower diverges, and
 * any other shape that is not a stable source image — with no per-shape
 * enumeration. Legal `undefined` (Ident) admits: print↔reparse is stable.
 *
 * Template fences stay untouched. Structural bind-parameter / non-Element checks
 * remain as cheap fast-fails in the caller.
 */
export async function assertHandlerReparseCongruence(
  arrow: NormNode,
  component?: LiftComponentContext,
  templateBinders: readonly string[] = [],
  observeParse?: () => void,
): Promise<void> {
  let printed: string;
  try {
    printed = handlerArrowSourceImage(arrow, component, templateBinders);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`handler source-image: cannot print candidate arrow (${msg})`);
  }
  let reparsed: NormNode;
  try {
    // Direct parse→ids path — never route through normalizeSource / lift, so
    // congruence cannot recurse into itself.
    reparsed = await assignIds(
      observeSourceParsing(observeParse, () =>
        parseToProto(printed, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
      ),
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`handler source-image: re-lower of printed handler failed (${msg})`);
  }
  const relowered = firstBindArrow(reparsed);
  if (relowered === undefined) {
    throw new Error("handler source-image: re-lower produced no bind-position arrow");
  }
  if (relowered.id !== arrow.id) {
    throw new Error(
      "handler source-image: re-lowered content id diverges from candidate (non-canonical or unauthorable handler shape)",
    );
  }
}

/**
 * DERIVED content-hash identity of a bind-position inline handler: `__h_`
 * plus the canonical BLAKE3 digest over the alpha-canonicalized
 * native-handler Arrow (the handler body slice), domain-
 * separated from template hashing by a synthetic `HandlerLift` wrapper on the
 * HASH INPUT (not just the returned prefix). Reuses
 * `canonicalizeTemplateArrow` (`lift-identity.ts`) with the supplied scope env, starting
 * binder numbering **below** any seeded enclosing depth so nested-arrow
 * binders never alias enclosing For-item canonical names.
 *
 * The identity is a pure function of the CANONICAL NF arrow — never stored,
 * never hoisted. Print regenerates the arrow in place; `parse ∘ print`
 * re-derives the same name. A recompute-and-compare provenance guard
 * (`recomputeCanonicalSubtree`): forged / pre-canonicalization ids reject.
 * REPARSE-CONGRUENCE (print in attr context → re-lower → content-id match) is
 * the single provenance law for wire/NF handler arrows — not an atom blacklist.
 *
 * @param scope Seed lexical env for alpha-canonicalization (enclosing For
 *   binders as `0:tpl-binder:d:i`, or empty). A one-string handler's binder is
 *   canonicalized at `startDepth`; nested arrows continue at the next depth.
 * @param component Owning component declaration for contextual `PropRead`
 *   printing, when the handler is extracted from a component block.
 * @param templateBinders Enclosing `<For>` item binders, outermost first, for
 *   source-image print/reparse congruence.
 */
export async function handlerLiftName(
  arrow: NormNode,
  scope: ReadonlyMap<string, string> = new Map(),
  component?: LiftComponentContext,
  templateBinders: readonly string[] = [],
  observeParse?: () => void,
): Promise<string> {
  return mintHandlerLiftName(arrow, scope, (candidate) =>
    assertHandlerReparseCongruence(candidate, component, templateBinders, observeParse),
  );
}

/**
 * Pinned synthetic source image for reparse-congruence of a read-position
 * expression. Attr context is required so
 * re-lower runs the expression-lift path. Free Idents are seeded as dummy
 * `const` decls. Shape (pinned — do not change without updating tests):
 *
 * ```
 * const a = 0;
 * const root = (
 *   <Text label={EXPR} />
 * );
 * ```
 *
 * When `component` is supplied, the same attr is placed inside a synthetic
 * complete component block using that component's original params so
 * contextual `PropRead` nodes reparse with their canonical parameter names.
 */
export function memoExprSourceImage(expr: NormNode, component?: LiftComponentContext): string {
  const free = freeIdentsInExpr(expr);
  const wrapperName = pickHandlerWrapperName(free);
  const componentName =
    component === undefined ? undefined : pickComponentWrapperName(free, wrapperName);
  const seeds = free.filter(
    (name) =>
      name !== "undefined" &&
      name !== "NaN" &&
      name !== "Infinity" &&
      name !== "true" &&
      name !== "false" &&
      name !== "null" &&
      name !== wrapperName,
  );
  const seedDecls = seeds.map((name) =>
    wrapNode(
      "VarDecl",
      ["const"],
      [wrapNode("Ident", [name], []), wrapNode("Missing", [], []), wrapNode("NumLit", ["0"], [])],
    ),
  );
  const shell = sourceImageModule(wrapperName, "label", expr, component, seedDecls, componentName);
  // The image reparses as a single source, so its import targets spell from that module.
  return printModule(shell, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
}

/**
 * REPARSE-CONGRUENCE for read-position expressions.
 * PRINT the candidate in the pinned `label={EXPR}` wrapper and RE-LOWER;
 * re-lowered expression content id must equal the candidate's.
 */
export async function assertMemoReparseCongruence(
  expr: NormNode,
  component?: LiftComponentContext,
  observeParse?: () => void,
): Promise<void> {
  let printed: string;
  try {
    printed = memoExprSourceImage(expr, component);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`memo source-image: cannot print candidate expression (${msg})`);
  }
  let reparsed: NormNode;
  try {
    reparsed = await assignIds(
      observeSourceParsing(observeParse, () =>
        parseToProto(printed, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
      ),
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`memo source-image: re-lower of printed expression failed (${msg})`);
  }
  const relowered = firstLabelAttrExpr(reparsed);
  if (relowered === undefined) {
    throw new Error("memo source-image: re-lower produced no label-attr expression");
  }
  if (relowered.id !== expr.id) {
    throw new Error(
      "memo source-image: re-lowered content id diverges from candidate (non-canonical or unauthorable expression shape)",
    );
  }
}

/**
 * DERIVED content-hash identity of a read-position expression: `__m_` plus
 * the canonical BLAKE3 digest over the alpha-canonicalized zero-parameter
 * arrow form of the expression
 * (`{expr}` ≡ `() => expr` for hashing — the memo body slice's own shape),
 * domain-separated by a synthetic `MemoLift` wrapper on the HASH INPUT.
 *
 * The identity is a pure function of the CANONICAL NF expression — never stored,
 * never hoisted. Print regenerates the expression in place; `parse ∘ print`
 * re-derives the same name. Same recompute-and-compare provenance guard as
 * {@link handlerLiftName}.
 *
 * @param scope Seed lexical env for alpha-canonicalization (enclosing For
 *   binders as `0:tpl-binder:d:i`, or empty).
 * @param component Owning component declaration for contextual `PropRead`
 *   printing, when the expression is extracted from a component block.
 */
export async function memoLiftName(
  expr: NormNode,
  scope: ReadonlyMap<string, string> = new Map(),
  component?: LiftComponentContext,
  classification: LiftRootClassificationOptions = {},
  observeParse?: () => void,
): Promise<string> {
  return mintMemoLiftName(
    expr,
    scope,
    (candidate) => assertMemoReparseCongruence(candidate, component, observeParse),
    classification,
  );
}
