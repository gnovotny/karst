/**
 * Reactive read/call in a lowered read-position expression NF tree.
 * One verdict for normalize and `memoLiftName`: classify the LOWERED
 * NF, never TypeScript syntax.
 *
 * Reactive: `Call`, `PropRead`, or `Ident` in value position. Constant
 * non-literal trees have none.
 */
import {
  forEachRuntimeChild,
  someRuntimeChild,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";
import {
  ArrayLit,
  Call,
  ChainCall,
  CollectionDecl,
  ComputedMethodProp,
  ComputedProp,
  Ident,
  Index,
  Member,
  MethodProp,
  ObjectLit,
  OptionalChain,
  Prop,
  TaggedTemplate,
} from "@karst/nf-core/nodes";

import type { ProtoNode } from "./proto";

interface PropValueNode {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly PropValueNode[];
}

/** A pure PropValue as normalized: an identifier, a literal, or an object or array of them. */
export function isPurePropValue(value: PropValueNode): boolean {
  // A method (`MethodProp`) or computed member is never a pure value.
  if (ObjectLit.is(value)) {
    return ObjectLit.properties(value).every(
      (prop) => Prop.is(prop) && isPurePropValue(Prop.value(prop)),
    );
  }
  if (ArrayLit.is(value))
    return ArrayLit.elements(value).every((element) => isPurePropValue(element));
  switch (value.kind) {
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

/**
 * Identifiers standing in VALUE position — every `Ident` except the one being
 * invoked (a `Call` callee) or dereferenced (the root of a `Member`/`Index`
 * chain). Those two are read THROUGH; the rest merely name something.
 *
 * A read slot asks whether *every* getter was called, not whether *some* read
 * exists: `when={a || b()}` contains a read, and with `a` an uncalled getter the
 * lifted body sees a truthy function object and short-circuits — forever-true
 * branch, nothing reported.
 */
// Runtime-analysis walker: value-position names are runtime facts; it stops at type edges.
export function valuePositionIdents(n: NormNode | ProtoNode, out: string[] = []): string[] {
  if (Ident.is(n)) {
    out.push(Ident.name(n) ?? "");
    return out;
  }
  if (Call.is(n) || ChainCall.is(n) || CollectionDecl.is(n)) {
    const callee = Call.is(n) ? Call.callee(n) : undefined;
    if (callee !== undefined && callee.kind !== "Ident") valuePositionIdents(callee, out);
    const args = Call.is(n)
      ? Call.args(n)
      : ChainCall.is(n)
        ? ChainCall.args(n)
        : [CollectionDecl.name(n), CollectionDecl.fields(n)];
    for (const argument of args) valuePositionIdents(argument, out);
    const options = CollectionDecl.is(n) ? CollectionDecl.options(n) : undefined;
    if (options !== undefined) valuePositionIdents(options, out);
    return out;
  }
  if (TaggedTemplate.is(n)) {
    // The tag is read through, not named.
    const tag = TaggedTemplate.tag(n);
    if (tag.kind !== "Ident") valuePositionIdents(tag, out);
    valuePositionIdents(TaggedTemplate.template(n), out);
    return out;
  }
  // The chain object is read through, not named.
  if (Member.is(n)) {
    readThrough(Member.object(n), out);
    return out;
  }
  if (Index.is(n)) {
    readThrough(Index.object(n), out);
    valuePositionIdents(Index.index(n), out);
    return out;
  }
  if (OptionalChain.is(n)) {
    readThrough(OptionalChain.base(n), out);
    for (let i = 0; i < OptionalChain.segmentCount(n); i += 1)
      valuePositionIdents(OptionalChain.segment(n, i), out);
    return out;
  }
  if (n.kind === "Arrow" || n.kind === "FunctionExpr") return out;
  forEachRuntimeChild(n, collectValuePositionIdents, out);
  return out;
}

/** A chain object: an `Ident` there is read through; any other object is walked. */
function readThrough(object: NormNode | ProtoNode, out: string[]): void {
  if (object.kind !== "Ident") valuePositionIdents(object, out);
}

function collectValuePositionIdents(
  child: NormNode | ProtoNode,
  _index: number,
  out: string[],
): void {
  valuePositionIdents(child, out);
}

// Runtime-analysis walker: reactivity is a runtime fact; it stops at type edges.
export function nfHasReactiveReadOrCall(n: NormNode | ProtoNode): boolean {
  // Function values are inert until called. Their body identifiers and calls
  // must not turn a constant function value into a reactive read.
  if (n.kind === "Arrow" || n.kind === "FunctionExpr") return false;
  // ChainCall is structural rather than an expression root, but it still
  // executes its receiver. An optional call of an otherwise inert function
  // expression must therefore be classified as a lift root.
  if (
    Call.is(n) ||
    CollectionDecl.is(n) ||
    n.kind === "ChainCall" ||
    n.kind === "TaggedTemplate" ||
    n.kind === "PropRead"
  )
    return true;
  // `import.meta.env` is a free value like an `Ident`: its members are not foldable source literals.
  if (n.kind === "Ident" || n.kind === "ImportMetaEnv") return true;
  // Prop name is an atom — only the value child can be reactive. A method is a function value.
  if (Prop.is(n)) return nfHasReactiveReadOrCall(Prop.value(n));
  if (MethodProp.is(n)) return nfHasReactiveReadOrCall(MethodProp.method(n));
  // ComputedProp: both key expression and value can be reactive.
  if (ComputedProp.is(n)) {
    return (
      nfHasReactiveReadOrCall(ComputedProp.key(n)) || nfHasReactiveReadOrCall(ComputedProp.value(n))
    );
  }
  if (ComputedMethodProp.is(n)) {
    return (
      nfHasReactiveReadOrCall(ComputedMethodProp.key(n)) ||
      nfHasReactiveReadOrCall(ComputedMethodProp.method(n))
    );
  }
  return someRuntimeChild(n, nfHasReactiveReadOrCall);
}
