import { canonicalBytewiseCompare } from "@karst/crypto";
import type { AuthoredElementAttributes, AuthoredLiteralAttribute } from "@karst/atlas";

import {
  AsExpr,
  Attr,
  BoolLit,
  ComputedMethodProp,
  ComputedProp,
  Element,
  MethodProp,
  NonNull,
  NullLit,
  NumLit,
  ObjectLit,
  Prop,
  Spread,
  SpreadAttr,
  StrLit,
} from "./generated/nodes.gen";
import type { NormKind } from "./generated/kinds.gen";
import type { NormNode } from "./node";
import type { KindNode } from "./schema/node-family";

/** An NF node of an element's family. Structural facts only: never resolve a binding or execute a spread operand. */
export interface AttributeNode<T> {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly T[];
}

/**
 * A node of an attribute list given directly (`attributeListFacts`): an NF node, or an adapter's
 * shape of one (the Babel compile adapter), whose unmodelled syntax uses kinds outside NF.
 */
export interface AttributeShapeNode<T> {
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly children: readonly T[];
}

export interface EffectiveAttribute<T> {
  readonly value: T;
  /** Path from the containing Element (or attribute list), preserving equal but distinct occurrences. */
  readonly occurrencePath: readonly number[];
}

export interface AttributeListFacts<T> {
  /** Definitely effective values. An opaque later spread invalidates earlier entries. */
  readonly known: ReadonlyMap<string, EffectiveAttribute<T>>;
  /** Unlisted keys may exist; absence cannot be inferred. */
  readonly unknown: boolean;
  readonly hasSpreads: boolean;
}

export interface ElementAttributeFacts<T> extends AttributeListFacts<T> {
  readonly content: readonly T[];
}

/**
 * `T` is the element's node family, inferred from its children (`NormNode` or `ProtoNode`). Reads
 * through the accessors, so occurrence paths follow the layout (attributes sit inside `AttrList`).
 */
export function elementAttributeFacts<T extends AttributeNode<T>>(
  element: AttributeNode<T>,
): ElementAttributeFacts<T> {
  const node = element as KindNode<"Element"> & { readonly children: readonly T[] };
  const facts = attributeFacts<T>(
    Element.attrCount(node),
    (index) => Element.attr(node, index),
    (index) => Element.attrPath(node, index),
  );
  return { ...facts, content: Element.content(node) };
}

/**
 * `elementAttributeFacts` over an attribute list (`Attr` and `SpreadAttr` nodes in source order)
 * given directly, for adapters that hold attributes without an `Element` node. Occurrence paths
 * start at the attribute's index in `attributes`.
 */
export function attributeListFacts<T extends AttributeShapeNode<T>>(
  attributes: readonly T[],
): AttributeListFacts<T> {
  return attributeFacts(
    attributes.length,
    (index) => attributes[index]!,
    (index) => [index],
  );
}

function attributeFacts<T extends AttributeShapeNode<T>>(
  count: number,
  attributeAt: (index: number) => T,
  pathAt: (index: number) => readonly number[],
): AttributeListFacts<T> {
  const known = new Map<string, EffectiveAttribute<T>>();
  let unknown = false;
  let hasSpreads = false;
  const invalidate = (): void => {
    known.clear();
    unknown = true;
  };
  const keyed = (key: string | undefined, value: T | undefined, path: readonly number[]): void => {
    if (key === undefined || key === "__proto__" || value === undefined) invalidate();
    else known.set(key, { value, occurrencePath: path });
  };
  const spread = (operand: T, path: readonly number[]): void => {
    // Typed by its shape, not `T`, so the split kinds' guards see a resolvable `kind`.
    const value: AttributeShapeNode<T> = operand;
    if (AsExpr.is(value) && AsExpr.operand(value) !== undefined) {
      spread(AsExpr.operand(value), [...path, AsExpr.slots.operand]);
      return;
    }
    if (NonNull.is(value) && NonNull.operand(value) !== undefined) {
      spread(NonNull.operand(value), [...path, NonNull.slots.operand]);
      return;
    }
    if (!ObjectLit.is(value)) {
      invalidate();
      return;
    }
    ObjectLit.properties(value).forEach((property: AttributeShapeNode<T>, index) => {
      const propertyPath = [...path, index];
      if (Spread.is(property) && Spread.value(property) !== undefined) {
        spread(Spread.value(property), [...propertyPath, Spread.slots.value]);
      } else if (Prop.is(property)) {
        keyed(Prop.key(property), Prop.value(property), [...propertyPath, Prop.slots.value]);
      } else if (MethodProp.is(property)) {
        keyed(MethodProp.key(property), MethodProp.method(property), [
          ...propertyPath,
          MethodProp.slots.method,
        ]);
      } else if (ComputedProp.is(property)) {
        computed(ComputedProp.key(property), ComputedProp.value(property), [
          ...propertyPath,
          ComputedProp.slots.value,
        ]);
      } else if (ComputedMethodProp.is(property)) {
        computed(ComputedMethodProp.key(property), ComputedMethodProp.method(property), [
          ...propertyPath,
          ComputedMethodProp.slots.method,
        ]);
      } else {
        invalidate();
      }
    });
  };
  const computed = (key: T | undefined, value: T | undefined, path: readonly number[]): void => {
    const literal =
      key === undefined
        ? undefined
        : StrLit.is(key)
          ? StrLit.value(key)
          : NumLit.is(key)
            ? NumLit.value(key)
            : undefined;
    if (literal === undefined || value === undefined) invalidate();
    else known.set(literal, { value, occurrencePath: path });
  };
  for (let index = 0; index < count; index += 1) {
    const attribute = attributeAt(index);
    const path = pathAt(index);
    if (Attr.is(attribute)) {
      const name: string | undefined = Attr.name(attribute);
      const value: T | undefined = Attr.value(attribute);
      if (name !== undefined && value !== undefined)
        known.set(name, { value, occurrencePath: [...path, Attr.slots.value] });
    } else if (SpreadAttr.is(attribute)) {
      hasSpreads = true;
      const value: T | undefined = SpreadAttr.value(attribute);
      if (value === undefined) invalidate();
      else spread(value, [...path, SpreadAttr.slots.value]);
    }
  }
  return { known, unknown, hasSpreads };
}

const NO_ATTRIBUTES: AuthoredElementAttributes = Object.freeze({
  literal: Object.freeze([]),
  nonLiteral: false,
});

/**
 * The attributes of an element or fragment row (`AuthoredSiteRosterRow`). A value is literal when
 * it is a string, number, boolean or null node; anything else, a spread and a `ref` wire set
 * `nonLiteral`. One rule for the roster producer and the unit decoder, so both build equal rows.
 */
export function authoredElementAttributesV1(node: NormNode): AuthoredElementAttributes {
  if (!Element.is(node)) return NO_ATTRIBUTES;
  const literal: AuthoredLiteralAttribute[] = [];
  let nonLiteral = Element.ref(node) !== undefined;
  for (const attribute of Element.attrs(node) as readonly NormNode[]) {
    const value = Attr.is(attribute) ? (Attr.value(attribute) as NormNode) : undefined;
    if (
      Attr.is(attribute) &&
      value !== undefined &&
      (StrLit.is(value) || NumLit.is(value) || BoolLit.is(value) || NullLit.is(value))
    )
      literal.push(
        Object.freeze({ name: Attr.name(attribute), valueId: value.id as `b3:${string}` }),
      );
    else nonLiteral = true;
  }
  if (literal.length === 0 && !nonLiteral) return NO_ATTRIBUTES;
  literal.sort((left, right) => canonicalBytewiseCompare(left.name, right.name));
  return Object.freeze({ literal: Object.freeze(literal), nonLiteral });
}
