import type { NormNode } from "@karst/nf-core";
import {
  ArrayLit,
  Arrow,
  AsExpr,
  Call,
  ComponentPropsParam,
  Ident,
  InlineServerFunction,
  MethodProp,
  NonNull,
  ObjectLit,
  PatternParam,
  Prop,
} from "@karst/nf-core/nodes";

import { nfHasReactiveReadOrCall } from "./expr-reactivity";
import type { ProtoNode } from "./proto";

const NON_LIFTED_MEMO_ROOTS: ReadonlySet<string> = new Set([
  "Ident",
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "PropRead",
  "Arrow",
  "FunctionExpr",
  "Element",
  "JsxText",
  "Missing",
  "ParamList",
  // Split kind: PatternParam is matched by `isNonLiftedMemoRoot`'s guard, not this set.
  "Param",
  "Attr",
  // Structural element wire, not a read-position expression.
  "RefWire",
  "Module",
  "Block",
  "VarDecl",
  "ComponentDecl",
  // Split kind: ComponentPropsParam is matched by `isNonLiftedMemoRoot`'s guard, not this set.
  "ComponentParams",
  // Split kind: InlineServerFunction is matched by `isNonLiftedMemoRoot`'s guard, not this set.
  "InlineServerCallableDecl",
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "FuncDecl",
  "TypeAnn",
]);

/**
 * A non-lifted root kind, or a split form whose host kind is one
 * (`PatternParam` of `Param`, `ComponentPropsParam` of `ComponentParams`,
 * `InlineServerFunction` of `InlineServerCallableDecl`): both halves stay inert.
 */
function isNonLiftedMemoRoot(expr: NormNode | ProtoNode): boolean {
  return (
    PatternParam.is(expr) ||
    ComponentPropsParam.is(expr) ||
    InlineServerFunction.is(expr) ||
    NON_LIFTED_MEMO_ROOTS.has(expr.kind)
  );
}

/** True when `n` is a pure PropValue tree (literals / Idents / nested lit containers). */
function isPurePropValueNf(n: NormNode | ProtoNode): boolean {
  // A method's value is a function, never a PropValue.
  if (MethodProp.is(n)) return false;
  if (Prop.is(n)) return isPurePropValueNf(Prop.value(n));
  if (ObjectLit.is(n))
    return ObjectLit.properties(n).every((c) => Prop.is(c) && isPurePropValueNf(Prop.value(c)));
  if (ArrayLit.is(n)) return ArrayLit.elements(n).every((c) => isPurePropValueNf(c));
  switch (n.kind) {
    case "Ident":
    case "StrLit":
    case "NumLit":
    case "BoolLit":
    case "NullLit":
      return true;
    default:
      return false;
  }
}

/** Literal containers project recursively; nested JSX owns its own read sites. */
function isStructuralRenderValue(n: NormNode | ProtoNode): boolean {
  if (n.kind === "Element" || n.kind === "Fragment") return true;
  if (ArrayLit.is(n)) return ArrayLit.elements(n).every((child) => isStructuralRenderValue(child));
  if (ObjectLit.is(n)) {
    return ObjectLit.properties(n).every(
      (child) => Prop.is(child) && isStructuralRenderValue(Prop.value(child)),
    );
  }
  return isPurePropValueNf(n);
}

/**
 * Why a read-position expression must be refused rather than skipped. Each
 * cause names a shape `normalize` already owns a code for, so a consumer never
 * has to invent one (and no new diagnostic code is added for this classification).
 */
export type LiftRootRefusalCause =
  /** A `Call[Ident]` whose `Ident` carries no name: a read edge that names nothing. */
  "unnamed-read-edge";

/**
 * What an attribute/child read-position expression IS — the TOTAL classification
 * a consumer must handle. Five arms, and they are not one class:
 *
 * - `lift-root` — mint the `__m_` and project it.
 * - `read-edge` — a bare zero-arg getter `busy()`. Not a lift and not a loss:
 *   the prop lowering resolves `name` exactly as the bare `Ident` spelling does.
 * - `inert` — a literal / `Ident` / pure PropValue / structural root that is
 *   legitimately unlifted. The lowering already has an arm for it.
 * - `constant` — a computed expression with no reactive read or call (`{1 + 2}`). It stays an
 *   ordinary expression at its authored site: no `__m_` identity, nothing to project.
 * - `refuse` — the classifier cannot place it. Carries the `code` + `repair`
 *   normalize already owns for that shape, so every consumer raises the SAME
 *   coded diagnostic instead of returning bare.
 *
 * This is the enumerator; {@link isMemoLiftRoot} is derived from it, so the
 * predicate and the reasons cannot desync.
 */
export type LiftRootClassification =
  | { readonly kind: "lift-root" }
  | { readonly kind: "read-edge"; readonly name: string; readonly reason: string }
  | { readonly kind: "inert"; readonly reason: string }
  | { readonly kind: "constant"; readonly reason: string }
  | {
      readonly kind: "refuse";
      readonly cause: LiftRootRefusalCause;
      readonly code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD";
      readonly repair: "use-propvalue-attr";
      readonly reason: string;
    };

export interface LiftRootClassificationOptions {
  /** A slot authority may prove that a bare call is an ordinary computed value. */
  readonly bareCall?: "read-edge" | "lift-root";
}

const READ_EDGE_REASON = "refuses bare zero-arg getter Call[Ident] (read edge, not a lift)";

/**
 * Classify a memo lift root. Arm order is load-bearing: `Ident` is inert before it can look
 * constant, and a bare getter is a read edge before it can be a lift root. A write inside the
 * expression does not change its class; it runs when the expression evaluates, as in Solid.
 */
export function classifyLiftRoot(
  expr: NormNode | ProtoNode,
  options: LiftRootClassificationOptions = {},
): LiftRootClassification {
  // `expr as T` and `expr!` classify as their operand.
  const inner = AsExpr.is(expr)
    ? AsExpr.operand(expr)
    : NonNull.is(expr)
      ? NonNull.operand(expr)
      : undefined;
  if (inner !== undefined) {
    const innerShape = classifyLiftRoot(inner, options);
    return innerShape.kind === "lift-root" ? { kind: "lift-root" } : innerShape;
  }
  if (isNonLiftedMemoRoot(expr)) {
    return {
      kind: "inert",
      reason: `refuses non-lifted root kind ${expr.kind} (Ident/literal/PropValue roots have no __m_ identity)`,
    };
  }
  if ((expr.kind === "ObjectLit" || expr.kind === "ArrayLit") && isPurePropValueNf(expr)) {
    return {
      kind: "inert",
      reason: `refuses pure ${expr.kind} root (PropValue — no reactive memo-body expression)`,
    };
  }
  if ((expr.kind === "ObjectLit" || expr.kind === "ArrayLit") && isStructuralRenderValue(expr)) {
    return {
      kind: "inert",
      reason: "structural JSX container (nested elements own their read projections)",
    };
  }
  if (!nfHasReactiveReadOrCall(expr)) {
    return {
      kind: "constant",
      reason: "refuses constant expression (no reactive read — no __m_ identity)",
    };
  }
  // A CollectionDecl is never a bare getter call (`Call.is` excludes it; it has arguments).
  const bareCallee = Call.is(expr) && Call.argCount(expr) === 0 ? Call.callee(expr) : undefined;
  if (bareCallee !== undefined && Ident.is(bareCallee)) {
    // A hand-built `Ident` may carry no name atom; the accessor then reads `undefined`.
    const name: string | undefined = Ident.name(bareCallee);
    // A read edge the prop lowering cannot resolve is not a read edge. Both
    // twins answered `undefined` for it, which is a silently dropped prop.
    if (name !== undefined && options.bareCall === "lift-root") {
      return { kind: "lift-root" };
    }
    return name === undefined
      ? {
          kind: "refuse",
          cause: "unnamed-read-edge",
          code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          repair: "use-propvalue-attr",
          reason: `${READ_EDGE_REASON} whose Ident carries no name`,
        }
      : { kind: "read-edge", name, reason: READ_EDGE_REASON };
  }
  return { kind: "lift-root" };
}

/** Derived from {@link classifyLiftRoot} — never a second copy of the rule. */
export function isMemoLiftRoot(expr: NormNode | ProtoNode): boolean {
  return classifyLiftRoot(expr).kind === "lift-root";
}

/** Structural refusal for a handler lift root. `null` means it is a lift root. */
export function handlerLiftRootRefusal(arrow: NormNode | ProtoNode): string | null {
  if (!Arrow.is(arrow)) {
    return "expects an Arrow node";
  }
  const body: NormNode | ProtoNode | undefined = Arrow.body(arrow);
  if (body?.kind === "Element") {
    return "expects a bind arrow (expression or block body, not Element)";
  }
  return null;
}

export function isHandlerLiftRoot(arrow: NormNode | ProtoNode): boolean {
  return handlerLiftRootRefusal(arrow) === null;
}
