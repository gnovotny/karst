import {
  childAt,
  childCount,
  isRuntimeChild,
  type NormNode,
  type NormNodeOf,
} from "@karst/nf-core";
import {
  ArrayLit,
  Binary,
  Cond,
  Fragment,
  Ident,
  Index,
  Logical,
  Member,
  ObjectLit,
  Prop,
  StrLit,
  Unary,
} from "@karst/nf-core/nodes";

/**
 * Pure JSX classification shared by the relaxed evaluator and program
 * qualification (f0-donor-census.md §3.4). The installed
 * Solid compiler decides these shapes syntactically; the only context is
 * whether a root `PropRead` prints as a member read (`props.x`, `row.x`) or a
 * bare local, and whether an identifier names a namespace import, which the
 * caller supplies.
 */
export type PropReadIsMember = (node: NormNode) => boolean;

/**
 * Whether the identifier `name`, read at the classified expression, resolves to
 * a value `import * as name` of its module (Babel `isImportNamespaceSpecifier`):
 * a local that shadows the import is not one.
 */
export type IsNamespaceImport = (name: string) => boolean;

/** The positions the evaluator classifies. Only `attr`/`spread` never memoize a condition. */
export type RelaxedJsxPosition =
  | "element-child"
  | "fragment-child"
  | "component"
  | "attr"
  | "spread";

const BOOLEAN_BINARY_OPS = new Set([
  "==",
  "!=",
  "===",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "instanceof",
  "in",
]);

/** Babel `isBooleanExpression`: statically boolean-valued, so no `!!` and no re-read. */
export function isBooleanExpression(node: NormNode): boolean {
  return (
    (node.kind === "Binary" && BOOLEAN_BINARY_OPS.has(Binary.op(node))) ||
    (node.kind === "Unary" && Unary.op(node) === "!")
  );
}

/**
 * Babel `isDynamic` (`shared/utils.ts`), with `checkMember` always on.
 * Entire-expression checks first, then the descendant traversal. A member
 * read is dynamic, except as the entire expression: `ns.x`, or `ns[k]` whose
 * key is not dynamic, on a namespace import `ns` is static. A member read
 * below the top (`ns.x + 1`, `ns.a.b`) is dynamic.
 */
export function relaxedJsxIsDynamic(
  node: NormNode,
  checkTags: boolean,
  propReadIsMember: PropReadIsMember,
  isNamespaceImport: IsNamespaceImport,
): boolean {
  switch (node.kind) {
    case "Arrow":
    case "FunctionExpr":
      return false;
    case "Member": {
      const object = Member.object(node);
      return !(Ident.is(object) && isNamespaceImport(Ident.name(object)));
    }
    case "Index": {
      const object = Index.object(node);
      return !(
        Ident.is(object) &&
        !relaxedJsxIsDynamic(Index.index(node), checkTags, propReadIsMember, isNamespaceImport) &&
        isNamespaceImport(Ident.name(object))
      );
    }
    // Split kind: CollectionDecl cannot reach here (a top-level declaration, never a JSX value).
    case "Call":
    case "TaggedTemplate":
    case "PrivateMember":
    case "OptionalChain":
    case "Spread":
      return true;
    case "PropRead":
      return propReadIsMember(node);
    case "Binary":
      if (Binary.op(node) === "in") return true;
      break;
    case "Element":
      if (checkTags) return true;
      break;
    case "Fragment":
      if (checkTags && Fragment.contentChildCount(node) > 0) return true;
      break;
    default:
      break;
  }
  return containsDynamic(node, checkTags, propReadIsMember);
}

/**
 * The `isDynamic` traversal visitor (a runtime-analysis walker): descendants outside type edges
 * only; functions and non-tag JSX are skipped. A wrapper (`AttrList`, `Missing`) has no dynamic
 * kind and is descended like any other node.
 */
function containsDynamic(
  node: NormNode,
  checkTags: boolean,
  propReadIsMember: PropReadIsMember,
): boolean {
  const count = childCount(node);
  for (let i = 0; i < count; i++) {
    if (!isRuntimeChild(node, i)) continue;
    const child = childAt(node, i);
    switch (child.kind) {
      case "Arrow":
      case "FunctionExpr":
        continue;
      // Split kind: CollectionDecl cannot reach here (a top-level declaration, never a JSX value).
      case "Call":
      case "Member":
      case "PrivateMember":
      case "Index":
      case "OptionalChain":
      case "Spread":
        return true;
      case "PropRead":
        if (propReadIsMember(child)) return true;
        continue;
      case "Binary":
        if (Binary.op(child) === "in") return true;
        break;
      case "Element":
        if (checkTags) return true;
        continue;
      case "Fragment":
        if (checkTags && Fragment.contentChildCount(child) > 0) return true;
        continue;
      default:
        break;
    }
    if (containsDynamic(child, checkTags, propReadIsMember)) return true;
  }
  return false;
}

/** Closed refusal kinds: shapes whose compiled form the evaluator does not reproduce. */
export type RelaxedJsxConditionRefusalKind = "jsx-and-condition-under-or";

/**
 * A memoized condition. A branch that is itself a memoized condition (`a ? (b && <X />) : null`)
 * is one the compiler rewrites inline: its memo is created each time the outer branch runs.
 */
export interface RelaxedJsxMemoCondition {
  readonly kind: "memo";
  readonly test: NormNode;
  readonly whenTrue: NormNode | RelaxedJsxMemoCondition;
  /** `false` when a statically boolean `&&` left keeps `c() && b`. */
  readonly whenFalse: NormNode | RelaxedJsxMemoCondition | false;
}

export type RelaxedJsxConditionShape =
  | RelaxedJsxMemoCondition
  | {
      readonly kind: "refused";
      readonly refusal: RelaxedJsxConditionRefusalKind;
      readonly node: NormNode;
      readonly detail: string;
    };

/**
 * Babel `transformCondition` (`wrapConditionals`) for an expression already
 * classified dynamic: the condition is memoized only for a dynamic test with a
 * dynamic (tag-checked) branch. `undefined` means no memo.
 */
export function relaxedJsxCondition(
  expr: NormNode,
  propReadIsMember: PropReadIsMember,
  isNamespaceImport: IsNamespaceImport,
): RelaxedJsxConditionShape | undefined {
  const dynamic = (node: NormNode, checkTags: boolean): boolean =>
    relaxedJsxIsDynamic(node, checkTags, propReadIsMember, isNamespaceImport);
  if (expr.kind === "Cond") {
    const test = Cond.test(expr);
    const whenTrue = Cond.consequent(expr);
    const whenFalse = Cond.alternate(expr);
    if (!dynamic(whenTrue, true) && !dynamic(whenFalse, true)) return undefined;
    if (!dynamic(test, false)) return undefined;
    // The compiler transforms a conditional or logical branch inline (`transformCondition(…, true)`):
    // `memo(() => !!b)() ? <X /> : …` in place of the branch, when that branch memoizes.
    const branch = (node: NormNode): NormNode | RelaxedJsxConditionShape =>
      node.kind === "Cond" || node.kind === "Logical"
        ? (relaxedJsxCondition(node, propReadIsMember, isNamespaceImport) ?? node)
        : node;
    const nestedTrue = branch(whenTrue);
    if (nestedTrue.kind === "refused") return nestedTrue;
    const nestedFalse = branch(whenFalse);
    if (nestedFalse.kind === "refused") return nestedFalse;
    return { kind: "memo", test, whenTrue: nestedTrue, whenFalse: nestedFalse };
  }
  if (expr.kind === "Logical") {
    // `a && b || c`: the compiler rewrites the innermost left `&&`.
    let next: NormNodeOf<"Logical"> = expr;
    for (
      let left = Logical.left(next);
      Logical.op(next) !== "&&" && left.kind === "Logical";
      left = Logical.left(next)
    ) {
      next = left;
    }
    if (Logical.op(next) !== "&&") return undefined;
    const left = Logical.left(next);
    const right = Logical.right(next);
    if (!dynamic(right, true) || !dynamic(left, false)) return undefined;
    if (next !== expr) {
      return {
        kind: "refused",
        refusal: "jsx-and-condition-under-or",
        node: next,
        detail: "a memoized `&&` condition under `||`/`??` is not supported by the relaxed profile",
      };
    }
    // `a && b` compiles to `c() ? b : a`; a statically boolean left keeps
    // `c() && b`, whose falsy value is `false`.
    return {
      kind: "memo",
      test: left,
      whenTrue: right,
      whenFalse: isBooleanExpression(left) ? false : left,
    };
  }
  return undefined;
}

/**
 * The condition refusal the evaluator raises when it classifies `expr` at
 * `position`, if any. The single static owner of these refusals is program
 * qualification; the evaluator keeps the same check defensively.
 */
export function relaxedJsxConditionRefusal(
  expr: NormNode,
  position: RelaxedJsxPosition,
  propReadIsMember: PropReadIsMember,
  isNamespaceImport: IsNamespaceImport,
): Extract<RelaxedJsxConditionShape, { kind: "refused" }> | undefined {
  if (position === "attr" || position === "spread") return undefined;
  if (!relaxedJsxIsDynamic(expr, position === "component", propReadIsMember, isNamespaceImport))
    return undefined;
  const shape = relaxedJsxCondition(expr, propReadIsMember, isNamespaceImport);
  return shape?.kind === "refused" ? shape : undefined;
}

/**
 * The intrinsic `class` value the installed compiler splits per key
 * (babel-plugin `transformAttributes`, f0-donor-census.md §3.4): an object
 * literal whose members are all plain `key: value` props with no `" "` or
 * `":"` in a key, or such an object ending an array led by at least one string
 * literal, none of which names one of its keys. `leading` are those string
 * literals, `path` the object's child-index path under the value. Undefined:
 * the value stays one whole attribute. Shared by the relaxed evaluator and
 * program qualification so the two cannot drift.
 */
export function relaxedJsxClassSplit(value: NormNode):
  | {
      readonly object: NormNodeOf<"ObjectLit">;
      readonly path: readonly number[];
      readonly leading: readonly NormNode[];
    }
  | undefined {
  let object: NormNodeOf<"ObjectLit"> | undefined;
  let path: readonly number[] = [];
  let leading: readonly NormNode[] = [];
  if (value.kind === "ObjectLit") {
    object = value;
  } else if (value.kind === "ArrayLit") {
    const elementCount = ArrayLit.elementCount(value);
    let index = 0;
    while (index < elementCount && ArrayLit.element(value, index).kind === "StrLit") index += 1;
    const last = index < elementCount ? ArrayLit.element(value, index) : undefined;
    leading = ArrayLit.elements(value).slice(0, index);
    const statics = new Set(
      leading.flatMap((literal) =>
        StrLit.is(literal)
          ? StrLit.value(literal).replace(/\r/g, "").split(/\s+/).filter(Boolean)
          : [],
      ),
    );
    if (
      index > 0 &&
      index === elementCount - 1 &&
      last?.kind === "ObjectLit" &&
      !someProperty(last, (prop) => Prop.is(prop) && statics.has(Prop.key(prop)))
    ) {
      object = last;
      path = [index];
    }
  }
  if (object === undefined) return undefined;
  // A method (`MethodProp`) makes the object not plain, so the value stays whole. The compiler
  // (babel-plugin rc.21 class-array pass) splits `["a", { m() {} }]`, since a method is neither a
  // spread nor computed, and leaves the method in a whole `class` object; `@solidjs/web`
  // `className` toggles that object's keys over the static `a`, as it does for the whole array.
  // A method directly in the value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD at normalization.
  const plain = !someProperty(
    object,
    (prop) =>
      !(
        Prop.is(prop) &&
        Prop.value(prop) !== undefined &&
        !Prop.key(prop).includes(" ") &&
        !Prop.key(prop).includes(":")
      ),
  );
  return plain ? { object, path, leading } : undefined;
}

/** Whether `test` holds for some property of an object literal. */
function someProperty(object: NormNodeOf<"ObjectLit">, test: (prop: NormNode) => boolean): boolean {
  const count = ObjectLit.propertyCount(object);
  for (let i = 0; i < count; i++) if (test(ObjectLit.property(object, i))) return true;
  return false;
}

/**
 * Whether the installed compiler splits a `style={{…}}` object into per-property writes
 * (babel-plugin `transformAttributes`). An object with a spread member is never split: it stays
 * one whole `style` value, minus the string, number and confident members inlined before the
 * split, which has no spread check.
 */
export function relaxedJsxStyleObjectSplits(object: NormNodeOf<"ObjectLit">): boolean {
  return !someProperty(object, (prop) => prop.kind === "Spread");
}

/**
 * Whether the installed compiler's `style={{…}}` split leaves exactly the
 * computed members in the whole-object `style` (babel-plugin
 * `transformAttributes`). `members` are the object's members left after
 * inlining and dropping, in source order. rc.9 removes each split member with
 * `properties.splice(index - i - 1, 1)` after incrementing `i`, which removes
 * the wrong member once a computed member follows a split one:
 * `{color: c(), [k]: "x", width: w()}` compiles to `style(el, {color: c()})`,
 * dropping `[k]` and writing `color` twice, while `{[k]: "x", a: a()}` and
 * `{a: a(), [k]: "x"}` come out exact. The same simulation decides both the
 * program refusal and the evaluator's guard.
 */
export function relaxedJsxStyleSplitIsExact(members: readonly NormNode[]): boolean {
  const remaining = [...members];
  let split = 0;
  // Split kind: no MethodProp reaches here; a method in a `style` literal refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD at
  // normalization.
  members.forEach((member, index) => {
    if (!Prop.is(member)) return;
    split += 1;
    remaining.splice(index - split - 1, 1);
  });
  const computed = members.filter((member) => !Prop.is(member));
  return (
    remaining.length === computed.length &&
    remaining.every((member, index) => member === computed[index])
  );
}
