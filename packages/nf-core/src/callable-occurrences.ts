import type { CanonicalClosureOccurrence } from "./closure-analysis";
import type { DeclKey, DeclNode } from "./decl-index";
import { Return } from "./generated/nodes.gen";
import { childAt, childCount, isRuntimeChild } from "./schema/walk";

/** Callable source forms that can survive as retained JavaScript values. */
export function isRetainedCallableNode(node: Pick<DeclNode, "kind">): boolean {
  return node.kind === "Arrow" || node.kind === "FuncDecl" || node.kind === "FunctionExpr";
}

/**
 * Find exact nested callable values that leave an admitted callable body.
 *
 * This is a static occurrence walk. It does not evaluate an initializer or
 * assume that a callback is invoked. A nested callable becomes reachable only
 * when its value is returned from the admitted callable. Ordinary call
 * arguments and assignments are not roots: an owning semantic analysis must
 * admit those positions explicitly. Merely declaring an unused nested
 * function or arrow contributes no occurrence.
 *
 * Runtime-analysis walk: it never descends below a type edge.
 */
export function escapedNestedCallableOccurrences(
  owner: DeclKey,
  callablePath: readonly number[],
  callable: DeclNode,
): readonly CanonicalClosureOccurrence[] {
  if (!isRetainedCallableNode(callable)) return Object.freeze([]);
  const found = new Map<string, CanonicalClosureOccurrence>();

  const recordValue = (node: DeclNode, path: readonly number[]): void => {
    if (isRetainedCallableNode(node)) {
      const occurrence: CanonicalClosureOccurrence = Object.freeze({
        owner: Object.freeze({ ...owner }),
        occurrencePath: Object.freeze([...callablePath, ...path]),
        role: "callable",
      });
      found.set(occurrence.occurrencePath.join("."), occurrence);
      return;
    }
    for (let index = 0; index < childCount(node); index += 1) {
      if (isRuntimeChild(node, index)) recordValue(childAt(node, index), [...path, index]);
    }
  };

  const walk = (node: DeclNode, path: readonly number[]): void => {
    if (path.length > 0 && isRetainedCallableNode(node)) return;
    if (Return.is(node)) {
      const value = Return.value(node);
      if (value !== undefined) recordValue(value, [...path, Return.slots.value]);
    }
    for (let index = 0; index < childCount(node); index += 1) {
      if (isRuntimeChild(node, index)) walk(childAt(node, index), [...path, index]);
    }
  };

  walk(callable, []);
  return Object.freeze([...found.values()]);
}
