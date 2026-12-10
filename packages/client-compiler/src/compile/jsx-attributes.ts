import { types as t } from "@babel/core";
import { attributeListFacts } from "@karst/nf-core";

interface AttributeShape {
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly children: readonly AttributeShape[];
  readonly source: t.Node;
}

const shape = (
  kind: string,
  source: t.Node,
  children: readonly AttributeShape[] = [],
  atoms: readonly string[] = [],
): AttributeShape => ({ kind, atoms, children, source });

/** Adapt syntax to the shared structural facts without resolving or evaluating it. */
function expressionShape(node: t.Node): AttributeShape {
  if (
    t.isTSAsExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isTSNonNullExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isParenthesizedExpression(node)
  ) {
    return expressionShape(node.expression);
  }
  if (t.isStringLiteral(node)) return shape("StrLit", node, [], [node.value]);
  if (t.isNumericLiteral(node)) return shape("NumLit", node, [], [String(node.value)]);
  if (!t.isObjectExpression(node)) return shape("Expression", node);
  return shape(
    "ObjectLit",
    node,
    node.properties.map((property) => {
      if (t.isSpreadElement(property))
        return shape("Spread", property, [expressionShape(property.argument)]);
      if (!t.isObjectProperty(property)) return shape("Opaque", property);
      const value = expressionShape(property.value);
      if (property.computed)
        return shape("ComputedProp", property, [expressionShape(property.key), value]);
      const key = t.isIdentifier(property.key)
        ? property.key.name
        : t.isStringLiteral(property.key) || t.isNumericLiteral(property.key)
          ? String(property.key.value)
          : undefined;
      return key === undefined
        ? shape("Opaque", property)
        : shape("Prop", property, [value], [key]);
    }),
  );
}

export type EffectiveJsxAttribute =
  | { readonly kind: "known"; readonly value: t.Node }
  | { readonly kind: "absent" | "unknown" };

export function effectiveJsxAttribute(
  opening: t.JSXOpeningElement,
  name: string,
): EffectiveJsxAttribute {
  const attributes = opening.attributes.map((attribute) => {
    if (t.isJSXSpreadAttribute(attribute))
      return shape("SpreadAttr", attribute, [expressionShape(attribute.argument)]);
    const key = t.isJSXIdentifier(attribute.name)
      ? attribute.name.name
      : `${attribute.name.namespace.name}:${attribute.name.name.name}`;
    const value =
      attribute.value == null
        ? t.booleanLiteral(true)
        : t.isJSXExpressionContainer(attribute.value)
          ? attribute.value.expression
          : attribute.value;
    return shape("Attr", attribute, [expressionShape(value)], [key]);
  });
  const facts = attributeListFacts(attributes);
  const found = facts.known.get(name);
  return found === undefined
    ? { kind: facts.unknown ? "unknown" : "absent" }
    : { kind: "known", value: found.value.source };
}
