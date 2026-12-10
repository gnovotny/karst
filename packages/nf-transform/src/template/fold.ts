/**
 * Partial evaluation of one fill's output: the code its literal fills decide reads as a person
 * would write it (catalog spec, "Template instances"). A literal fill or a left-out slot prints a
 * literal (`const owner = undefined;`), and the template's code around it still tests it
 * (`owner === undefined ? data : { ...data, [owner]: … }`). This pass evaluates what those literals
 * decide and removes the code no fill can reach, keeping evaluation order and every side effect:
 *
 * - A `const` template binder whose initializer is a literal is a known value in every later
 *   test: a conditional, `&&`, `||` or `??` whose test it decides takes its branch.
 * - A comparison of known values is its boolean. A template literal, `String(x)` or
 *   `JSON.stringify(x)` of known primitives is a string.
 * - Those rewrites narrow a type: `grid ? "grid" : "list"` is `"grid" | "list"`, its fold `"list"`.
 *   A comparison that stays, or a `switch`, compares its operands' types, so `switch (mode)` after
 *   `const mode = "list"` refuses `case "grid":` (TS2678) and `measured === size` after
 *   `const size = "auto"` with a number `measured` is TS2367. A rewrite whose result reaches such
 *   an operand (through a read of a binder it is assigned to, a conditional's branch, a logical
 *   side, `as` or `!`) stays as written, folding only its comparisons of known values, and the
 *   fold runs again. A comparison with `null` or `undefined` is never refused, so it reads nothing
 *   here.
 * - `...{}` in an object and `...[]` in an array go. The `and` list of a `karst/db` call's `where`
 *   drops its `{}` entries, as does a `const` array used only as such a list; an empty `and` goes.
 * - A `const` template binder no code reads goes when its initializer has no effect, and one that
 *   only renames another template binder (not a component's props) is replaced by it at each read
 *   no scope binding another name of that binder's template name encloses; the binders around
 *   those reads then avoid the target's final name (`FillSession.finish`).
 *
 * Only template binders take part: their placeholders (`fill.ts`, "Naming") are bound once in the
 * whole fill, so a name resolves to its binder anywhere it is spelled. A test that stays unknown,
 * a number kept as the left side of `&&` or `||`, a computed key (folding it into the property's
 * name would make a key change cover the whole property in a merge), a tagged template's literal
 * (the tag receives its parts apart: a `sql` tag binds each substitution), and a value a component
 * receives (an empty fragment, a default accessor) stay as printed. An instance update fills again
 * from the template with its new fills, so the base, the update and the seal all compare folded
 * output.
 */
import {
  childAt,
  childCount,
  forEachChild,
  forEachRuntimeChild,
  routerWrapperHandleV1,
  isTypeEdgeChild,
  sharedLexicalBindingsForChild,
} from "@karst/nf-core";
import {
  ArrayLit,
  AsExpr,
  Assign,
  Attr,
  Binary,
  Block,
  BoolLit,
  Call,
  Case,
  ComputedName,
  ComputedProp,
  Cond,
  Element,
  Fragment,
  Ident,
  If,
  Logical,
  Member,
  NonNull,
  NumLit,
  ObjectLit,
  Prop,
  PropRead,
  Spread,
  StrLit,
  SwitchStmt,
  TaggedTemplate,
  TemplateLit,
  TypeAnn,
  TypeKeyword,
  TypeQuery,
  TypeRef,
  Unary,
  Update,
  VarDecl,
} from "@karst/nf-core/nodes";
import { renamedReferenceAtoms, tagBindingRoot } from "../nf-operations/scope";
import { replaceAt, spliceAt, withChildren, type Path, type Plain } from "../nf-operations/tree";
import type { TemplatePathMap } from "./node-map";

export interface TemplateFoldScope {
  /** The globals the fill reads unshadowed, of `undefined`, `String` and `JSON`. */
  readonly globals: ReadonlySet<string>;
  /** True for a template binder's placeholder. */
  readonly binder: (name: string) => boolean;
  /**
   * The template name a placeholder spells (`name` itself for any other name). Binders of one
   * template name may share their final name (`FillSession.finish`), and a binder an expression
   * fill writes keeps its spelling, so either can capture a read renamed to a binder of its name.
   */
  readonly templateName: (name: string) => string;
  /** True for a component parameter's binder, whose reads print as `PropRead`s: no alias renames to it. */
  readonly props: (name: string) => boolean;
  /** The import locals of `karst/db`'s values: a call of one reads its options' `where`. */
  readonly queries: ReadonlySet<string>;
}

type Primitive = string | number | boolean | null | undefined;
const UNKNOWN = Symbol("unknown");
type Known = Primitive | typeof UNKNOWN;

const plain = (kind: string, atoms: readonly string[] = [], children: readonly Plain[] = []) =>
  ({ kind, atoms, children }) as Plain;

/** A literal as the normalizer prints it, `undefined` included. */
function isLiteral(node: Plain, globals: ReadonlySet<string>): boolean {
  return (
    StrLit.is(node) ||
    NumLit.is(node) ||
    BoolLit.is(node) ||
    node.kind === "NullLit" ||
    (Ident.is(node) && Ident.name(node) === "undefined" && globals.has("undefined")) ||
    (Unary.is(node) &&
      (Unary.op(node) === "-" || Unary.op(node) === "+") &&
      NumLit.is(Unary.operand(node)))
  );
}

function literalValue(node: Plain): Primitive {
  if (StrLit.is(node)) return StrLit.value(node);
  if (NumLit.is(node)) return Number(NumLit.value(node));
  if (BoolLit.is(node)) return BoolLit.value(node) === "true";
  if (node.kind === "NullLit") return null;
  if (Unary.is(node)) {
    const value = Number(NumLit.value(Unary.operand(node) as never));
    return Unary.op(node) === "-" ? -value : value;
  }
  return undefined;
}

/** The literal node of `value`, or undefined when it has none here. */
function primitiveNode(value: Primitive, globals: ReadonlySet<string>): Plain | undefined {
  if (value === undefined)
    return globals.has("undefined") ? plain("Ident", ["undefined"]) : undefined;
  if (value === null) return plain("NullLit");
  if (typeof value === "string") return plain("StrLit", [value]);
  if (typeof value === "boolean") return plain("BoolLit", [String(value)]);
  if (!Number.isFinite(value)) return undefined;
  return value < 0 || Object.is(value, -0)
    ? plain("Unary", ["-"], [plain("NumLit", [String(-value)])])
    : plain("NumLit", [String(value)]);
}

const EQUALITY: ReadonlySet<string> = new Set(["===", "!==", "==", "!="]);

function compare(op: string, left: Primitive, right: Primitive): boolean | undefined {
  switch (op) {
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "==":
      // oxlint-disable-next-line eqeqeq -- the template's own operator, evaluated
      return left == right;
    case "!=":
      // oxlint-disable-next-line eqeqeq -- the template's own operator, evaluated
      return left != right;
    default:
      return undefined;
  }
}

const emptyObject = (node: Plain | undefined): boolean =>
  node !== undefined && ObjectLit.is(node) && childCount(node) === 0;
const emptyArray = (node: Plain | undefined): boolean =>
  node !== undefined && ArrayLit.is(node) && childCount(node) === 0;
const propKey = (node: Plain | undefined): string | undefined =>
  node !== undefined && Prop.is(node) ? Prop.key(node) : undefined;

/**
 * Where a node is read: a `karst/db` call's options object, a property of it, its `where` object,
 * a property of that, or its `and` list.
 */
type Context = "call" | "option" | "where" | "member" | "and" | undefined;

/**
 * Folds what `root`'s literals decide; `tracking` follows every node that stays. `removed` holds
 * each node a rewrite replaced or removed, as it was: what code the fold took out could read.
 * `captures` maps each template binder on the way to a read the fold renamed to the binders
 * those reads now spell: final naming (`FillSession.finish`) keeps each such binder off its
 * targets' final names, or it would capture the renamed read.
 */
export function foldTemplateDecisions(
  root: Plain,
  scope: TemplateFoldScope,
  tracking: TemplatePathMap,
): {
  readonly root: Plain;
  readonly removed: readonly Plain[];
  readonly captures: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const lists = whereLists(root, scope);
  const held = heldSlots(root, scope, tracking);
  // Each pass that narrows a compared type keeps those rewrites as written in the next; a kept
  // rewrite reaches no operand, so the set grows each pass and the last pass narrows none.
  let kept = new Set<string>();
  let pass = foldDecisions(root, scope, lists, kept, held);
  while (pass.narrowing.size > 0) {
    kept = new Set([...kept, ...pass.narrowing]);
    pass = foldDecisions(root, scope, lists, kept, held);
  }
  for (const edit of pass.edits) edit(tracking);
  const removed = [...pass.removed];
  const captures = new Map<string, Set<string>>();
  return {
    root: dropDeadConstants(pass.root, scope, tracking, removed, captures),
    removed,
    captures,
  };
}

/** The `TemplatePathMap` edits a pass makes. */
type FoldTracking = Pick<TemplatePathMap, "replace" | "splice" | "unwrap" | "computed" | "format">;

/**
 * The slots each template binder holds: those whose values sit in its initializer (`const t =
 * "Plans"`), and an alias's (`const u = t`) those of the binder it renames. Empty when no literal
 * string fill was placed.
 */
function heldSlots(
  root: Plain,
  scope: TemplateFoldScope,
  tracking: TemplatePathMap,
): ReadonlyMap<string, readonly string[]> {
  const held = new Map<string, string[]>();
  if (tracking.values.length === 0) return held;
  const aliases = new Map<string, string>();
  const walk = (node: Plain, path: number[]): void => {
    if (VarDecl.is(node)) {
      const target = VarDecl.target(node) as Plain;
      const init = VarDecl.init(node) as Plain | undefined;
      if (Ident.is(target) && init !== undefined && scope.binder(Ident.name(target))) {
        const slots = tracking.slotsAt([...path, VarDecl.slots.init]);
        if (slots.length > 0) held.set(Ident.name(target), slots);
        if (Ident.is(init) && scope.binder(Ident.name(init)))
          aliases.set(Ident.name(target), Ident.name(init));
      }
    }
    forEachChild(node, (child, index) => walk(child as Plain, [...path, index]));
  };
  walk(root, []);
  for (const name of aliases.keys()) {
    const seen = new Set([name]);
    let target = aliases.get(name);
    while (target !== undefined && !seen.has(target)) {
      seen.add(target);
      const slots = held.get(target);
      if (slots !== undefined) held.set(name, [...(held.get(name) ?? []), ...slots]);
      target = aliases.get(target);
    }
  }
  return held;
}

/** A `FoldTracking` that queues each edit, its paths copied, for the pass that is kept. */
function queuedTracking(edits: ((tracking: FoldTracking) => void)[]): FoldTracking {
  return {
    replace: (at) => {
      const path = [...at];
      edits.push((tracking) => tracking.replace(path));
    },
    splice: (parent, index, removed, inserted) => {
      const path = [...parent];
      edits.push((tracking) => tracking.splice(path, index, removed, inserted));
    },
    unwrap: (at, from) => {
      const path = [...at];
      const kept = [...from];
      edits.push((tracking) => tracking.unwrap(path, kept));
    },
    computed: (at, how, held) => {
      const path = [...at];
      edits.push((tracking) => tracking.computed(path, how, held));
    },
    format: (at, held) => {
      const path = [...at];
      edits.push((tracking) => tracking.format(path, held));
    },
  };
}

/** `… as string`, `… as number` or `… as boolean`. */
function assertsKeyword(node: Plain & { readonly kind: "AsExpr" }): boolean {
  const type = TypeAnn.type(AsExpr.type(node));
  return (
    TypeKeyword.is(type) && ["string", "number", "boolean"].includes(TypeKeyword.keyword(type))
  );
}

/** A `const` statement binding one template binder: its name, initializer and annotation. */
function constBinding(
  node: Plain,
  scope: TemplateFoldScope,
): { readonly name: string; readonly init: Plain; readonly typed: boolean } | undefined {
  if (!VarDecl.is(node) || VarDecl.declKind(node) !== "const") return undefined;
  const target = VarDecl.target(node) as Plain;
  const init = VarDecl.init(node) as Plain | undefined;
  if (!Ident.is(target) || init === undefined || !scope.binder(Ident.name(target)))
    return undefined;
  return { name: Ident.name(target), init, typed: VarDecl.type(node) !== undefined };
}

/**
 * Each read in `root` of a name `wanted` accepts, by name: a value, a JSX tag or directive, or a
 * type reference. A placeholder is bound once in the whole fill, so its spelling is its binder and
 * no scope walk is needed; a `const` target is its binding, not a read.
 */
export function readSites(
  root: Plain,
  wanted: (name: string) => boolean,
  /** Called with each node and its path, which changes after the call. */
  each?: (node: Plain, path: readonly number[]) => void,
): Map<string, Path[]> {
  const sites = new Map<string, Path[]>();
  const path: number[] = [];
  const add = (name: string | undefined): void => {
    if (name === undefined || !wanted(name)) return;
    let paths = sites.get(name);
    if (paths === undefined) sites.set(name, (paths = []));
    paths.push([...path]);
  };
  const walk = (node: Plain): void => {
    each?.(node, path);
    if (Ident.is(node)) add(Ident.name(node));
    else if (PropRead.is(node)) add(PropRead.root(node));
    else if (Element.is(node)) add(tagBindingRoot(Element.tag(node)));
    else if (Attr.is(node) && Attr.name(node).startsWith("use:")) add(Attr.name(node).slice(4));
    else if (TypeRef.is(node)) add(TypeRef.segment(node, 0));
    else if (TypeQuery.is(node)) add(TypeQuery.segment(node, 0));
    else if (ComputedName.is(node)) add(ComputedName.segment(node, 0));
    // A Router declaration keeps its `withLiveRefresh` or `withOptimism` wrapper as an atom.
    else add(routerWrapperHandleV1(node));
    const target =
      VarDecl.is(node) && Ident.is(VarDecl.target(node) as Plain) ? VarDecl.slots.target : -1;
    for (let index = 0; index < childCount(node); index += 1) {
      if (index === target) continue;
      path.push(index);
      walk(childAt(node, index));
      path.pop();
    }
  };
  walk(root);
  return sites;
}

/**
 * `visit` over each runtime child of `node`, with `path` extended by the child's index while it
 * runs: a new list with each result in place, or `node`'s own list when no child changed.
 */
function visitChildren(
  node: Plain,
  path: number[],
  visit: (child: Plain, index: number) => Plain,
): readonly Plain[] {
  let children: Plain[] | undefined;
  const count = childCount(node);
  for (let index = 0; index < count; index += 1) {
    if (isTypeEdgeChild(node, index)) continue;
    const child = childAt(node, index);
    path.push(index);
    const next = visit(child, index);
    path.pop();
    if (next !== child) (children ??= [...(node.children as readonly Plain[])])[index] = next;
  }
  return children ?? (node.children as readonly Plain[]);
}

/** `node` with `children`, or `node` itself when `children` is its own list (`visitChildren`). */
function rebuilt(node: Plain, children: readonly Plain[]): Plain {
  return children === node.children ? node : withChildren(node, children);
}

/**
 * `children` without each child `drop` selects, last first, each removal told to `tracking` at
 * `path`. `drop` reads the list as it stands.
 */
function without(
  children: readonly Plain[],
  path: Path,
  tracking: FoldTracking,
  removed: Plain[],
  drop: (child: Plain, index: number, list: readonly Plain[]) => boolean,
): readonly Plain[] {
  let list: Plain[] | undefined;
  for (let index = children.length - 1; index >= 0; index -= 1) {
    if (!drop(children[index]!, index, list ?? children)) continue;
    tracking.splice(path, index, 1, 0);
    removed.push(children[index]!);
    (list ??= [...children]).splice(index, 1);
  }
  return list ?? children;
}

/** What reaches a value's type: the binders it reads and the rewrites (by path) whose results it is. */
interface Reach {
  readonly names: Set<string>;
  readonly rewrites: Set<string>;
}

/**
 * Conditionals, logical operators, string building and empty spreads over known literals, and the
 * `where` lists of `whereLists` (undefined when `root` has no `where`). A rewrite at a path of
 * `kept` (joined by `.`) stays as written, as does every rewrite inside it except a comparison of
 * known values. `narrowing` holds the rewrites whose results reach an operand of a comparison or
 * `switch` that stays; `edits` the tracking edits, applied only for the pass that is kept.
 */
function foldDecisions(
  root: Plain,
  scope: TemplateFoldScope,
  lists: ReadonlySet<string> | undefined,
  kept: ReadonlySet<string>,
  /** The slots each binder holds (`heldSlots`). */
  held: ReadonlyMap<string, readonly string[]>,
): {
  readonly root: Plain;
  readonly removed: readonly Plain[];
  readonly edits: readonly ((tracking: FoldTracking) => void)[];
  readonly narrowing: ReadonlySet<string>;
} {
  const { globals } = scope;
  const edits: ((tracking: FoldTracking) => void)[] = [];
  const tracking = queuedTracking(edits);
  /** The slots the binders `node` reads anywhere hold. */
  const heldIn = (node: Plain): string[] =>
    held.size === 0
      ? []
      : [...readSites(node, (name) => held.has(name)).keys()].flatMap((name) => held.get(name)!);
  /** The slots the binder each of `nodes` is a read of holds. */
  const heldBy = (nodes: readonly Plain[]): string[] =>
    held.size === 0
      ? []
      : nodes.flatMap((node) => (Ident.is(node) ? (held.get(Ident.name(node)) ?? []) : []));
  const removed: Plain[] = [];
  /** Each rewrite's result, with the rewrites whose result it is: an outer one may keep an inner one's. */
  const results = new WeakMap<Plain, readonly string[]>();
  const rewritten = (node: Plain, path: Path): Plain => {
    const result = { ...node };
    results.set(result, [...(results.get(node) ?? []), path.join(".")]);
    return result;
  };
  /** What reaches the types of `nodes`, or undefined when nothing does. */
  const reach = (nodes: readonly Plain[]): Reach | undefined => {
    let found: Reach | undefined;
    const walk = (node: Plain): void => {
      for (const key of results.get(node) ?? [])
        (found ??= { names: new Set(), rewrites: new Set() }).rewrites.add(key);
      if (Ident.is(node)) {
        if (scope.binder(Ident.name(node)))
          (found ??= { names: new Set(), rewrites: new Set() }).names.add(Ident.name(node));
      } else if (Cond.is(node)) {
        walk(Cond.consequent(node) as Plain);
        walk(Cond.alternate(node) as Plain);
      } else if (Logical.is(node)) {
        walk(Logical.left(node) as Plain);
        walk(Logical.right(node) as Plain);
      } else if (AsExpr.is(node)) walk(AsExpr.operand(node) as Plain);
      else if (NonNull.is(node)) walk(NonNull.operand(node) as Plain);
    };
    nodes.forEach(walk);
    return found;
  };
  /** What reaches each binder's assigned values. */
  const assigned = new Map<string, Reach>();
  const assign = (name: string, value: Plain): void => {
    if (!scope.binder(name)) return;
    const found = reach([value]);
    if (found === undefined) return;
    const into = assigned.get(name);
    if (into === undefined) assigned.set(name, found);
    else {
      for (const read of found.names) into.names.add(read);
      for (const key of found.rewrites) into.rewrites.add(key);
    }
  };
  /** What reaches the operands of each comparison and `switch` that stays, in visiting order. */
  const compared: Reach[] = [];
  /** Keeps only the entries `compared` gained in `[from, to)` of those since `mark`. */
  const comparedOnlyIn = (mark: number, from: number, to: number): void => {
    if (compared.length === mark) return;
    const entries = compared.slice(from, to);
    compared.length = mark;
    compared.push(...entries);
  };
  /**
   * Inside a kept rewrite: only a comparison of known values in it folds, except the kept one
   * itself, so `aggregate === "sum" ? 1 : 2` keeps no `"count" === "sum"` (TS2367). That fold is
   * a rewrite at a path not yet kept, so a pass that finds it narrowing keeps it in the next.
   */
  let frozen = 0;
  /** Each literal `const` template binder seen so far, with its literal. */
  const known = new Map<string, Plain>();
  /** The ones of `known` with a type annotation: their reads keep it. */
  const typed = new Set<string>();
  /**
   * Each `const` binder set to a literal asserted to `string`, `number` or `boolean` (a filled
   * scalar, `"x" as string`): known only in a string it builds. A test of it stays, since a read
   * the test narrowed would keep only the asserted type once the test went.
   */
  const asserted = new Map<string, Plain>();
  /** `valueOf`, also reading an asserted binder: for a part of a built string only. */
  const partOf = (node: Plain): Known => {
    const literal = Ident.is(node) ? asserted.get(Ident.name(node)) : undefined;
    return literal === undefined ? valueOf(node) : literalValue(literal);
  };
  const valueOf = (node: Plain): Known => {
    if (isLiteral(node, globals)) return literalValue(node);
    if (Ident.is(node)) {
      const literal = known.get(Ident.name(node));
      return literal === undefined ? UNKNOWN : literalValue(literal);
    }
    if (Unary.is(node) && Unary.op(node) === "!") {
      const truth = truthOf(Unary.operand(node) as Plain);
      return truth === undefined ? UNKNOWN : !truth;
    }
    if (Binary.is(node)) {
      const left = valueOf(Binary.left(node) as Plain);
      const right = left === UNKNOWN ? UNKNOWN : valueOf(Binary.right(node) as Plain);
      if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN;
      return compare(Binary.op(node), left, right) ?? UNKNOWN;
    }
    if (Logical.is(node)) {
      const left = valueOf(Logical.left(node) as Plain);
      if (left === UNKNOWN) return UNKNOWN;
      const op = Logical.op(node);
      const takesLeft = op === "??" ? left != null : op === "&&" ? !left : Boolean(left);
      return takesLeft ? left : valueOf(Logical.right(node) as Plain);
    }
    if (Cond.is(node)) {
      const truth = truthOf(Cond.test(node) as Plain);
      if (truth === undefined) return UNKNOWN;
      return valueOf((truth ? Cond.consequent(node) : Cond.alternate(node)) as Plain);
    }
    const text = stringOf(node);
    return text ?? UNKNOWN;
  };
  const truthOf = (node: Plain): boolean | undefined => {
    if (emptyObject(node) || emptyArray(node) || node.kind === "Arrow") return true;
    const value = valueOf(node);
    return value === UNKNOWN ? undefined : Boolean(value);
  };
  /** The string a template literal or a `String`/`JSON.stringify` call of known values builds. */
  const stringOf = (node: Plain): string | undefined => {
    if (TemplateLit.is(node)) {
      let text = TemplateLit.quasi(node, 0);
      for (let index = 0; index < TemplateLit.substitutionCount(node); index += 1) {
        const value = partOf(TemplateLit.substitution(node, index) as Plain);
        if (value === UNKNOWN) return undefined;
        text += String(value) + TemplateLit.quasi(node, index + 1);
      }
      return text;
    }
    if (!Call.is(node) || Call.argCount(node) !== 1 || Call.typeArgCount(node) !== 0)
      return undefined;
    const callee = Call.callee(node) as Plain;
    const isString = Ident.is(callee) && Ident.name(callee) === "String" && globals.has("String");
    const object = Member.is(callee) ? (Member.object(callee) as Plain) : undefined;
    const isStringify =
      Member.is(callee) &&
      Member.name(callee) === "stringify" &&
      Ident.is(object!) &&
      Ident.name(object!) === "JSON" &&
      globals.has("JSON");
    if (!isString && !isStringify) return undefined;
    const arg = Call.arg(node, 0) as Plain;
    if (arg.kind === "Spread") return undefined;
    const value = partOf(arg);
    if (value === UNKNOWN || (isStringify && value === undefined)) return undefined;
    return isString ? String(value) : JSON.stringify(value);
  };

  /** Each list of `lists` whose initializer folded to `[]`. */
  const empty = new Set<string>();
  /** The path of each `if` statement with a false test and no `else`, which its enclosing block drops. */
  const unreachable = new Set<string>();
  const at: number[] = [];
  // `tagged`: `current` is a tagged template's literal, whose parts the tag receives apart.
  const visit = (current: Plain, context: Context, tagged = false): Plain => {
    if (kept.size === 0 || !kept.has(at.join(".")))
      return visitNode(current, context, tagged, false);
    frozen += 1;
    const result = visitNode(current, context, tagged, true);
    frozen -= 1;
    return result;
  };
  // `own`: `current` is a kept rewrite.
  const visitNode = (current: Plain, context: Context, tagged: boolean, own: boolean): Plain => {
    const binding = lists === undefined ? undefined : constBinding(current, scope);
    const listInit = binding !== undefined && lists!.has(binding.name);
    // Where each side's `compared` entries start: a fold that drops a side drops its entries.
    const mark = compared.length;
    const starts =
      Cond.is(current) || Logical.is(current) || If.is(current) ? [mark, mark, mark] : undefined;
    let children = visitChildren(current, at, (child, index) => {
      if (starts !== undefined) starts[index] = compared.length;
      return visit(
        child,
        lists === undefined
          ? undefined
          : listInit && index === VarDecl.slots.init
            ? "and"
            : childContext(current, index, context, scope.queries),
        TaggedTemplate.is(current) && index === TaggedTemplate.slots.template,
      );
    });
    // Read only while this node is visited: tracking copies what it keeps.
    const path: Path = at;
    if (VarDecl.is(current)) {
      const target = VarDecl.target(current) as Plain;
      const init = children[VarDecl.slots.init];
      if (Ident.is(target) && init !== undefined && init.kind !== "Missing")
        assign(Ident.name(target), init);
      const binding = constBinding(withChildren(current, children), scope);
      // An alias of a known binder is known too, so the reads `dropDeadConstants` later renames
      // to that binder fold now rather than in a second pass.
      const literal =
        binding === undefined
          ? undefined
          : isLiteral(binding.init, globals)
            ? binding.init
            : Ident.is(binding.init)
              ? known.get(Ident.name(binding.init))
              : undefined;
      if (
        binding !== undefined &&
        AsExpr.is(binding.init) &&
        isLiteral(AsExpr.operand(binding.init) as Plain, globals) &&
        assertsKeyword(binding.init)
      )
        asserted.set(binding.name, AsExpr.operand(binding.init) as Plain);
      if (literal !== undefined) {
        known.set(binding!.name, literal);
        if (binding!.typed || (Ident.is(binding!.init) && typed.has(Ident.name(binding!.init))))
          typed.add(binding!.name);
      }
      if (listInit && emptyArray(children[VarDecl.slots.init])) empty.add(binding!.name);
    }
    if (context === "and" && Ident.is(current) && empty.has(Ident.name(current))) {
      removed.push(current);
      tracking.replace(path);
      return plain("ArrayLit");
    }
    // A comparison of known values is its boolean, so a later test or comparison reads it known
    // too and none compares disjoint literal types.
    if (Binary.is(current)) {
      const value = own ? UNKNOWN : valueOf(withChildren(current, children));
      if (typeof value === "boolean") {
        removed.push(current);
        tracking.computed(path, "decides", heldIn(current));
        return rewritten(plain("BoolLit", [String(value)]), path);
      }
      // TypeScript refuses a comparison of types with no overlap, but never one with `null` or
      // `undefined`.
      const [left, right] = children as readonly Plain[];
      if (EQUALITY.has(Binary.op(current))) {
        const nullish = (side: Plain) => {
          const known = valueOf(side);
          return known === null || known === undefined;
        };
        const found = nullish(left!) || nullish(right!) ? undefined : reach([left!, right!]);
        if (found !== undefined) compared.push(found);
      }
    }
    // Each `case` label is compared with the discriminant.
    if (SwitchStmt.is(current)) {
      const operands = [children[SwitchStmt.slots.discriminant]!];
      for (const clause of children)
        if (clause.kind === "Case") operands.push(childAt(clause, Case.slots.test));
      const found = reach(operands);
      if (found !== undefined) compared.push(found);
    }
    if (Assign.is(current) && Assign.op(current) === "=" && Ident.is(children[0]!))
      assign(Ident.name(children[0]!), children[1]!);
    if (frozen > 0) return rebuilt(current, children);
    if (Cond.is(current)) {
      const truth = truthOf(children[Cond.slots.test]!);
      if (truth !== undefined) {
        const branch = truth ? Cond.slots.consequent : Cond.slots.alternate;
        comparedOnlyIn(mark, starts![branch]!, starts![branch + 1] ?? compared.length);
        removed.push(current);
        tracking.unwrap(path, [...path, branch]);
        return rewritten(children[branch]!, path);
      }
    }
    // An `if` whose test is known runs one block: with an `else`, that block is a block statement
    // in its place; without one, a false test runs nothing, and the enclosing block drops the
    // statement, while a true test stays as written.
    const decided = If.is(current) ? truthOf(children[If.slots.test]!) : undefined;
    if (decided !== undefined) {
      const branch = decided ? If.slots.consequent : If.slots.alternate;
      if (children[If.slots.alternate]!.kind !== "Missing") {
        comparedOnlyIn(mark, starts![branch]!, starts![branch + 1] ?? compared.length);
        removed.push(current);
        tracking.unwrap(path, [...path, branch]);
        return rewritten(children[branch]!, path);
      }
      if (!decided) {
        comparedOnlyIn(mark, mark, mark);
        unreachable.add(path.join("."));
        return rebuilt(current, children);
      }
    }
    if (Logical.is(current)) {
      const op = Logical.op(current);
      const left = children[Logical.slots.left]!;
      const value = valueOf(left);
      const truth = value === UNKNOWN ? truthOf(left) : Boolean(value);
      const takesLeft =
        op === "??"
          ? value === UNKNOWN
            ? undefined
            : value != null
          : truth === undefined
            ? undefined
            : op === "&&"
              ? !truth
              : truth;
      if (takesLeft === false) {
        comparedOnlyIn(mark, starts![Logical.slots.right]!, compared.length);
        removed.push(current);
        tracking.unwrap(path, [...path, Logical.slots.right]);
        return rewritten(children[Logical.slots.right]!, path);
      }
      // The left side stays only as a literal: a number before `&&` or `||` renders as itself
      // (`0 && …` is 0), and an annotated binder keeps its declared type.
      if (takesLeft === true && value !== UNKNOWN && (op === "??" || typeof value !== "number")) {
        if (isLiteral(left, globals)) {
          comparedOnlyIn(mark, mark, starts![Logical.slots.right]!);
          removed.push(current);
          tracking.unwrap(path, [...path, Logical.slots.left]);
          return rewritten(left, path);
        }
        const literal =
          Ident.is(left) && !typed.has(Ident.name(left))
            ? primitiveNode(value, globals)
            : undefined;
        if (literal !== undefined) {
          comparedOnlyIn(mark, mark, mark);
          removed.push(current);
          tracking.computed(path, "copy", heldBy([left]));
          return rewritten(literal, path);
        }
      }
    }
    const text =
      (TemplateLit.is(current) && !tagged) || Call.is(current)
        ? stringOf(withChildren(current, children))
        : undefined;
    if (text !== undefined) {
      removed.push(current);
      // What the string reads: a template literal's substitutions, or the call's argument.
      tracking.computed(
        path,
        "formatted",
        heldBy(TemplateLit.is(current) ? children : [children[Call.argSlot(current as never, 0)]!]),
      );
      return rewritten(plain("StrLit", [text]), path);
    }
    // A known part of a template literal joins its text: `${"task"}` is `task`.
    if (TemplateLit.is(current) && !tagged) {
      const quasis = [...TemplateLit.quasis(current)];
      const joined: Plain[] = [];
      const at = edits.length;
      const parts = without(children, path, tracking, removed, (child, index) => {
        const value = valueOf(child);
        if (value === UNKNOWN) return false;
        quasis.splice(index, 2, quasis[index]! + String(value) + quasis[index + 1]!);
        joined.push(child);
        return true;
      });
      if (parts !== children) {
        // Queued before the parts' removals, while their values still sit below the literal.
        const kept = [...path];
        const slots = heldBy(joined);
        edits.splice(at, 0, (tracking) => tracking.format(kept, slots));
        return plain("TemplateLit", quasis, parts);
      }
    }
    // `...{}` (or `...null`, `...undefined`) in an object and `...[]` in an array add nothing; a
    // `where` object's `and: []` and an `and` list's `{}` match every record.
    const inert = ObjectLit.is(current)
      ? (child: Plain) =>
          (Spread.is(child) &&
            (emptyObject(Spread.value(child) as Plain) ||
              isLiteral(Spread.value(child) as Plain, globals))) ||
          (context === "where" &&
            propKey(child) === "and" &&
            emptyArray(Prop.value(child as never)))
      : ArrayLit.is(current)
        ? (child: Plain) => {
            if (context === "and" && emptyObject(child)) return true;
            if (!Spread.is(child)) return false;
            const value = Spread.value(child) as Plain;
            return (
              emptyArray(value) ||
              (context === "and" && Ident.is(value) && empty.has(Ident.name(value)))
            );
          }
        : undefined;
    // A JSX child folded to `undefined` renders nothing (`foldNullishDefaults`).
    const first = Element.is(current) ? 3 : Fragment.is(current) ? 0 : undefined;
    const gone =
      inert ??
      (first === undefined || !globals.has("undefined")
        ? undefined
        : (child: Plain, index: number, list: readonly Plain[]) =>
            index >= first &&
            Ident.is(child) &&
            Ident.name(child) === "undefined" &&
            child !== childAt(current, index) &&
            !(list[index - 1]?.kind === "JsxText" && list[index + 1]?.kind === "JsxText"));
    if (gone !== undefined) children = without(children, path, tracking, removed, gone);
    // A block's children are its statements at their own indexes: nothing above drops one.
    const dead = (_: Plain, index: number) => unreachable.has([...path, index].join("."));
    if (Block.is(current) && children.some(dead))
      children = without(children, path, tracking, removed, dead);
    return rebuilt(current, children);
  };
  const folded = visit(root, undefined);
  // A binder read may be visited before its declaration (in a function), so reads resolve last.
  const narrowing = new Set<string>();
  const followed = new Set<string>();
  const follow = (found: Reach): void => {
    for (const key of found.rewrites) narrowing.add(key);
    for (const name of found.names) {
      if (followed.has(name)) continue;
      followed.add(name);
      const value = assigned.get(name);
      if (value !== undefined) follow(value);
    }
  };
  compared.forEach(follow);
  return { root: folded, removed, edits, narrowing };
}

/** The context the child `index` of `node`, read in `context`, is read in. */
function childContext(
  node: Plain,
  index: number,
  context: Context,
  queries: ReadonlySet<string>,
): Context {
  if (Call.is(node)) {
    const callee = Call.callee(node) as Plain;
    return index === Call.slots.typeArgList + 1 &&
      Ident.is(callee) &&
      queries.has(Ident.name(callee))
      ? "call"
      : undefined;
  }
  if (Prop.is(node)) {
    const key = Prop.key(node);
    if (context === "option") return key === "where" ? "where" : undefined;
    return context === "member" && key === "and" ? "and" : undefined;
  }
  if (ObjectLit.is(node))
    return context === "call" ? "option" : context === "where" ? "member" : undefined;
  if (AsExpr.is(node) && index === AsExpr.slots.operand) return context;
  // Either branch, and either side of a logical operator, may be the value read.
  if (Cond.is(node) && index !== Cond.slots.test) return context;
  if (Logical.is(node)) return context;
  return undefined;
}

/**
 * The `const` array binders of `root` every read of which is a `where` object's `and` list or a
 * spread entry of one, or undefined when `root` has no `where`. An `and` list's `{}` entries match
 * every record: `find` reads `and: [{}, x]` as `x`, and `and: []` as `{}`, so such a list drops
 * them like a written one, and goes once empty.
 */
function whereLists(root: Plain, scope: TemplateFoldScope): ReadonlySet<string> | undefined {
  const arrays = new Set<string>();
  let where = false;
  const collect = (node: Plain): void => {
    const binding = constBinding(node, scope);
    if (binding !== undefined && ArrayLit.is(binding.init)) arrays.add(binding.name);
    if (propKey(node) === "where") where = true;
    for (let index = 0; index < childCount(node); index += 1)
      if (!isTypeEdgeChild(node, index)) collect(childAt(node, index));
  };
  collect(root);
  if (!where || scope.queries.size === 0) return undefined;
  if (arrays.size === 0) return arrays;
  const sites = readSites(root, (name) => arrays.has(name));
  return new Set(
    [...arrays].filter((name) =>
      (sites.get(name) ?? []).every((at) => parentContext(root, at, scope.queries) !== undefined),
    ),
  );
}

/** Whether the read at `at` is an `and` list's value or a spread entry of one. */
function parentContext(root: Plain, at: Path, queries: ReadonlySet<string>): "and" | undefined {
  // The context of each node on the path, from the root down.
  let context: Context;
  const contexts: Context[] = [undefined];
  let node = root;
  for (const index of at) {
    context = childContext(node, index, context, queries);
    contexts.push(context);
    node = childAt(node, index);
  }
  if (contexts.at(-1) === "and") return "and";
  // A spread entry of an `and` list, not a spread argument of a call.
  const parent = nodeAt(root, at.slice(0, -1));
  const list = nodeAt(root, at.slice(0, -2));
  return parent !== undefined &&
    Spread.is(parent) &&
    list !== undefined &&
    ArrayLit.is(list) &&
    contexts.at(-3) === "and"
    ? "and"
    : undefined;
}

function nodeAt(root: Plain, path: Path): Plain | undefined {
  let node: Plain | undefined = root;
  for (const index of path) node = node === undefined ? undefined : childAt(node, index);
  return node;
}

/** No effect to evaluate: a literal, a read, a function, or an object or array of those. */
function pure(node: Plain, globals: ReadonlySet<string>): boolean {
  if (isLiteral(node, globals) || Ident.is(node) || node.kind === "Arrow") return true;
  if (node.kind === "FunctionExpr" || node.kind === "RegexLit") return true;
  if (AsExpr.is(node)) return pure(AsExpr.operand(node) as Plain, globals);
  if (TemplateLit.is(node))
    return TemplateLit.substitutions(node).every((child) => isLiteral(child as Plain, globals));
  if (ArrayLit.is(node))
    return ArrayLit.elements(node).every((child) => pure(child as Plain, globals));
  if (ObjectLit.is(node))
    return ObjectLit.properties(node).every((child) => {
      const property = child as Plain;
      if (Prop.is(property)) return pure(Prop.value(property) as Plain, globals);
      if (ComputedProp.is(property))
        return (
          isLiteral(ComputedProp.key(property) as Plain, globals) &&
          pure(ComputedProp.value(property) as Plain, globals)
        );
      return property.kind === "MethodProp";
    });
  return false;
}

/**
 * Removes each `const` template binder statement no code reads whose initializer has no effect,
 * last first, so a removal frees the binders only its initializer read. A binder that only renames
 * another template binder nothing assigns is replaced by that binder at each read first.
 */
/** Every name an assignment or an update writes. */
function assignedNames(root: Plain): ReadonlySet<string> {
  const names = new Set<string>();
  const targets = (node: Plain): void => {
    if (Ident.is(node)) names.add(Ident.name(node));
    if (PropRead.is(node)) names.add(PropRead.root(node));
    forEachRuntimeChild(node, targets);
  };
  const walk = (node: Plain): void => {
    if (Assign.is(node)) targets(Assign.target(node) as Plain);
    else if (Update.is(node)) targets(Update.target(node) as Plain);
    forEachRuntimeChild(node, walk);
  };
  walk(root);
  return names;
}

/**
 * The template binders the scopes on the way to `path` bind, or undefined when one binds another
 * name of `to`'s template name.
 */
function bindersAt(
  root: Plain,
  path: Path,
  to: string,
  scope: TemplateFoldScope,
): readonly string[] | undefined {
  const name = scope.templateName(to);
  const binders: string[] = [];
  let node = root;
  for (const index of path) {
    for (const bound of sharedLexicalBindingsForChild(node as never, index)) {
      if (bound === to) continue;
      if (scope.templateName(bound) === name) return undefined;
      if (scope.binder(bound)) binders.push(bound);
    }
    node = childAt(node, index);
  }
  return binders;
}

function dropDeadConstants(
  root: Plain,
  scope: TemplateFoldScope,
  tracking: TemplatePathMap,
  removed: Plain[],
  captures: Map<string, Set<string>>,
): Plain {
  const candidates: { readonly path: Path; readonly name: string; readonly alias?: string }[] = [];
  const sites = readSites(root, scope.binder, (node, at) => {
    if (!Block.is(node)) return;
    forEachChild(node, (statement, index) => {
      const binding = constBinding(statement as Plain, scope);
      if (binding === undefined || !pure(binding.init, scope.globals)) return;
      const alias =
        !binding.typed &&
        Ident.is(binding.init) &&
        scope.binder(Ident.name(binding.init)) &&
        !scope.props(Ident.name(binding.init))
          ? Ident.name(binding.init)
          : undefined;
      candidates.push({ path: [...at, index], name: binding.name, ...(alias && { alias }) });
    });
  });
  if (candidates.length === 0) return root;
  if (candidates.some((row) => row.alias !== undefined)) {
    const assigned = assignedNames(root);
    for (let at = candidates.length - 1; at >= 0; at -= 1) {
      const row = candidates[at]!;
      if (row.alias !== undefined && assigned.has(row.alias))
        candidates[at] = { path: row.path, name: row.name };
    }
  }
  const dead: Path[] = [];
  const under = (path: Path) =>
    dead.some((at) => at.length <= path.length && at.every((step, i) => path[i] === step));
  const renames: {
    readonly path: Path;
    readonly to: string;
    readonly binders: readonly string[];
  }[] = [];
  /** Each removed alias with its target: a chain's reads end at its last link. */
  const targets = new Map<string, string>();
  for (const candidate of candidates.reverse()) {
    const live = (sites.get(candidate.name) ?? []).filter((path) => !under(path));
    let binders: (readonly string[] | undefined)[] = [];
    if (live.length > 0) {
      if (candidate.alias === undefined) continue;
      // A JSX tag or directive keeps its own spelling: `<Render />` read as `<render />` is an
      // intrinsic element. A read inside a scope that binds another name of the target's
      // template name keeps the alias: renamed, the read could resolve to that binder.
      binders = live.map((path) =>
        Ident.is(nodeAt(root, path)!) ? bindersAt(root, path, candidate.alias!, scope) : undefined,
      );
      if (binders.includes(undefined)) continue;
    }
    live.forEach((path, index) => {
      renames.push({ path, to: candidate.alias!, binders: binders[index]! });
      let paths = sites.get(candidate.alias!);
      if (paths === undefined) sites.set(candidate.alias!, (paths = []));
      paths.push(path);
    });
    if (candidate.alias !== undefined) targets.set(candidate.name, candidate.alias);
    dead.push(candidate.path);
  }
  for (const { path, to, binders } of renames) {
    if (under(path)) continue;
    // A binder of another template name around the read may still get the target's final name.
    let target = to;
    while (targets.has(target)) target = targets.get(target)!;
    for (const binder of binders) {
      let set = captures.get(binder);
      if (set === undefined) captures.set(binder, (set = new Set()));
      set.add(target);
    }
    const site = nodeAt(root, path)!;
    root = replaceAt(root, path, { ...site, atoms: renamedReferenceAtoms(site, to) });
  }
  // `dead` runs last statement first, so each path is still the one collected.
  for (const path of dead) {
    removed.push(nodeAt(root, path)!);
    tracking.splice(path.slice(0, -1), path.at(-1)!, 1, 0);
    root = spliceAt(root, path.slice(0, -1), path.at(-1)!, 1, []);
  }
  return root;
}
