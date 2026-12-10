import type { DeclNode } from "@karst/nf-core";
import {
  ArrayType,
  LiteralType,
  NamedTupleMember,
  ObjectType,
  OptionalType,
  PropertySig,
  RestType,
  TupleType,
  TypeKeyword,
  TypeOperator,
  TypeRef,
  UnionType,
} from "@karst/nf-core/nodes";
import type { TransportValueContract } from "@karst/server-operation";

export type ReifyResult =
  | { readonly ok: true; readonly contract: TransportValueContract }
  | { readonly ok: false; readonly reason: string };

export function freezeValueContract(contract: TransportValueContract): TransportValueContract {
  switch (contract.kind) {
    case "array":
      return Object.freeze({
        kind: "array",
        element: freezeValueContract(contract.element),
      });
    case "tuple":
      return Object.freeze({
        kind: "tuple",
        elements: Object.freeze(contract.elements.map(freezeValueContract)),
      });
    case "object": {
      const fields: Record<string, TransportValueContract> = Object.create(null);
      for (const key of Object.keys(contract.fields)) {
        fields[key] = freezeValueContract(contract.fields[key]!);
      }
      return Object.freeze({
        kind: "object",
        fields: Object.freeze(fields),
        ...(contract.optional === undefined
          ? {}
          : { optional: Object.freeze([...contract.optional].sort()) }),
      });
    }
    case "union":
      return Object.freeze({
        kind: "union",
        variants: Object.freeze(contract.variants.map(freezeValueContract)),
      });
    default:
      return Object.freeze({ ...contract });
  }
}

/** A literal type's transported value; undefined for a `bigint` literal. */
function literalValue(node: DeclNode): boolean | number | string | undefined {
  const value = LiteralType.value(node as never);
  switch (LiteralType.type(node as never)) {
    case "string":
      return value;
    case "number":
      return Number(value);
    case "boolean":
      return value === "true";
    default:
      return undefined;
  }
}

/**
 * A type node `reifyTypeNode` hands its caller first: the caller's contract for it, or undefined
 * to reify it as written. Result type resolution binds type names through it.
 */
export type ReifyResolverV1 = (node: DeclNode) => ReifyResult | undefined;

/** Reify one type node (a `TypeAnn`'s type) into the frozen shared transport vocabulary. */
export function reifyTypeNode(
  node: DeclNode,
  allowNativeForms = true,
  resolve?: ReifyResolverV1,
): ReifyResult {
  const resolved = resolve?.(node);
  if (resolved !== undefined) return resolved;
  if (TypeKeyword.is(node)) {
    switch (TypeKeyword.keyword(node)) {
      case "null":
        return { ok: true, contract: Object.freeze({ kind: "null" }) };
      case "boolean":
        return { ok: true, contract: Object.freeze({ kind: "boolean" }) };
      case "number":
        return { ok: true, contract: Object.freeze({ kind: "number" }) };
      case "string":
        return { ok: true, contract: Object.freeze({ kind: "string" }) };
      default:
        return { ok: false, reason: "unsupported-type-TypeKeyword" };
    }
  }
  if (LiteralType.is(node)) {
    const value = literalValue(node);
    return value === undefined ||
      (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0)))
      ? { ok: false, reason: "unsupported-literal-type" }
      : { ok: true, contract: Object.freeze({ kind: "literal", value }) };
  }
  if (TypeRef.is(node) && TypeRef.argCount(node) === 0 && TypeRef.segmentCount(node) === 1) {
    const name = TypeRef.segment(node, 0);
    if (name === "Date") return { ok: true, contract: Object.freeze({ kind: "date" }) };
    if (allowNativeForms && name === "FormData")
      return { ok: true, contract: Object.freeze({ kind: "form-data" }) };
    if (allowNativeForms && name === "URLSearchParams")
      return { ok: true, contract: Object.freeze({ kind: "url-search-params" }) };
  }
  if (ArrayType.is(node)) {
    const element = reifyTypeNode(ArrayType.element(node), allowNativeForms, resolve);
    return element.ok
      ? { ok: true, contract: Object.freeze({ kind: "array", element: element.contract }) }
      : element;
  }
  if (TupleType.is(node)) {
    const elements: TransportValueContract[] = [];
    for (const elementNode of TupleType.elements(node) as readonly DeclNode[]) {
      if (
        OptionalType.is(elementNode) ||
        RestType.is(elementNode) ||
        NamedTupleMember.is(elementNode)
      ) {
        return { ok: false, reason: "tuple-element-modifier" };
      }
      const element = reifyTypeNode(elementNode, allowNativeForms, resolve);
      if (!element.ok) return element;
      elements.push(element.contract);
    }
    return {
      ok: true,
      contract: Object.freeze({ kind: "tuple", elements: Object.freeze(elements) }),
    };
  }
  if (TypeOperator.is(node)) {
    return TypeOperator.op(node) === "readonly"
      ? reifyTypeNode(TypeOperator.type(node), allowNativeForms, resolve)
      : { ok: false, reason: "unsupported-type-operator" };
  }
  if (ObjectType.is(node))
    return reifyObjectMembers(
      ObjectType.members(node) as readonly DeclNode[],
      allowNativeForms,
      resolve,
    );
  if (UnionType.is(node)) {
    const variants: TransportValueContract[] = [];
    for (const type of UnionType.members(node) as readonly DeclNode[]) {
      const variant = reifyTypeNode(type, allowNativeForms, resolve);
      if (!variant.ok) return variant;
      variants.push(variant.contract);
    }
    return {
      ok: true,
      contract: Object.freeze({ kind: "union", variants: Object.freeze(variants) }),
    };
  }
  return { ok: false, reason: `unsupported-type-${node.kind}` };
}

/** Reify an object type's members (an object literal type's, an interface's) as one object. */
export function reifyObjectMembers(
  members: readonly DeclNode[],
  allowNativeForms = true,
  resolve?: ReifyResolverV1,
): ReifyResult {
  const fields: Record<string, TransportValueContract> = Object.create(null);
  const optional: string[] = [];
  for (const member of members) {
    const type: DeclNode | undefined = PropertySig.is(member)
      ? PropertySig.type(member)
      : undefined;
    if (type === undefined) return { ok: false, reason: "unsupported-object-member" };
    const name: string = PropertySig.name(member as never);
    if (Object.prototype.hasOwnProperty.call(fields, name)) {
      return { ok: false, reason: "unsupported-object-key" };
    }
    const field = reifyTypeNode(type, allowNativeForms, resolve);
    if (!field.ok) return field;
    fields[name] = field.contract;
    if (PropertySig.optional(member as never)) optional.push(name);
  }
  return {
    ok: true,
    contract: freezeValueContract({
      kind: "object",
      fields,
      ...(optional.length === 0 ? {} : { optional }),
    }),
  };
}
