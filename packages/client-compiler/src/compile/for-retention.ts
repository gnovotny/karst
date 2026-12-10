import { types as t } from "@babel/core";
import { effectiveJsxAttribute } from "./jsx-attributes";
import type { ForRetentionDescriptor } from "@karst/client-runtime/image-shared";

/**
 * A bounded syntactic proof, not callback equivalence in general. A projection
 * can invoke authored getters, but both revisions perform exactly the same
 * reads on the row supplied by native reconciliation. Captures, calls, computed
 * members, defaults and async functions receive no certificate.
 */
export function forRetentionDescriptor(
  opening: t.JSXOpeningElement,
): ForRetentionDescriptor | undefined {
  const keyed = effectiveJsxAttribute(opening, "keyed");
  const expression = keyed.kind === "known" ? keyed.value : undefined;
  if (
    !t.isArrowFunctionExpression(expression) ||
    expression.async ||
    expression.params.length !== 1 ||
    !t.isIdentifier(expression.params[0])
  )
    return undefined;
  const parameter = expression.params[0].name;
  const path: string[] = [];
  let body: t.Node = expression.body;
  while (t.isMemberExpression(body) && !body.computed && t.isIdentifier(body.property)) {
    path.unshift(body.property.name);
    body = body.object;
  }
  if (!t.isIdentifier(body, { name: parameter })) return undefined;
  return Object.freeze({ selectorPath: Object.freeze(path) });
}
