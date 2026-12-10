/**
 * Runtime tracking, compiler half. Emitted only for
 * the DOM target with `execution.runtimeTracking` on. The runtime half is
 * `runtime/compiled-observation.ts`.
 *
 * The identity transform marks each tracked intrinsic with `prop:<markProperty>={row}` before the
 * JSX backend runs. The backend lowers it to `<element var>.<markProperty> = row;` after the walk
 * that reaches the element, so the variable names exactly the clone, or the server node hydration
 * claimed. This pass turns the markers of one statement list into one registration at the last of
 * them, where every walk variable is assigned:
 *
 *     var _el$ = _$getNextElement(_tmpl$), _el$2 = _el$.firstChild;
 *     _track$<tag>.e(_el$, 0, _el$2, 1);
 *
 * An element with its own spread carries the marker in the spread's last props object
 * (`_$spread(_el$, [props, { "prop:<mark>": 3 }], …)`); the property is removed and the element is
 * registered right after that statement. Any other place a marker reaches throws instead of
 * emitting output whose elements resolve to nothing.
 */
import { types as t, type NodePath } from "@babel/core";
import type { SlotId } from "@karst/atlas";

import { ClientCompileError, type TrackingEmissionPlanV1 } from "./contracts";

function fail(slot: SlotId, message: string): never {
  throw new ClientCompileError(slot, "tag", message);
}

/** Rewrite one DOM declaration chunk's tracking markers after the JSX backend. */
export function emitTrackingRegistrations(
  program: NodePath<t.Program>,
  plan: TrackingEmissionPlanV1,
  slot: SlotId,
): void {
  const mark = plan.markProperty;
  const spreadKey = `prop:${mark}`;
  /** Marker statements by the statement list that holds them, in source order. */
  const groups = new Map<
    t.Node[],
    { readonly paths: NodePath<t.ExpressionStatement>[]; readonly pairs: t.Expression[] }
  >();
  const handled = new Set<t.Node>();
  const register = (pairs: readonly t.Expression[]): t.ExpressionStatement =>
    t.expressionStatement(
      t.callExpression(t.memberExpression(t.identifier(plan.table), t.identifier("e")), [...pairs]),
    );
  program.traverse({
    ExpressionStatement(path) {
      const expression = path.node.expression;
      if (
        t.isAssignmentExpression(expression, { operator: "=" }) &&
        t.isMemberExpression(expression.left) &&
        !expression.left.computed &&
        t.isIdentifier(expression.left.property, { name: mark })
      ) {
        if (!t.isIdentifier(expression.left.object) || !t.isNumericLiteral(expression.right)) {
          fail(slot, "tracking marker lost its element");
        }
        const list = path.container;
        if (!Array.isArray(list)) fail(slot, "tracking marker is outside a statement list");
        let group = groups.get(list as t.Node[]);
        if (group === undefined) groups.set(list as t.Node[], (group = { paths: [], pairs: [] }));
        group.paths.push(path);
        group.pairs.push(
          t.identifier(expression.left.object.name),
          t.numericLiteral(expression.right.value),
        );
        handled.add(path.node);
        path.skip();
        return;
      }
      // `_$spread(el, [..., { "prop:<mark>": n }], …)`: the element's own spread took the marker.
      if (!t.isCallExpression(expression)) return;
      const [element, props] = expression.arguments;
      if (!t.isIdentifier(element) || !t.isArrayExpression(props)) return;
      const last = props.elements.at(-1);
      if (!t.isObjectExpression(last)) return;
      const index = last.properties.findIndex(
        (property) =>
          t.isObjectProperty(property) && t.isStringLiteral(property.key, { value: spreadKey }),
      );
      if (index < 0) return;
      const property = last.properties[index] as t.ObjectProperty;
      if (!t.isNumericLiteral(property.value)) fail(slot, "tracking marker lost its row");
      last.properties.splice(index, 1);
      // Without the marker the backend passes a lone source unwrapped; keep exactly that shape.
      if (last.properties.length === 0) props.elements.pop();
      if (props.elements.length === 1 && t.isExpression(props.elements[0]))
        expression.arguments[1] = props.elements[0];
      const registration = register([
        t.identifier(element.name),
        t.numericLiteral(property.value.value),
      ]);
      handled.add(registration);
      path.insertAfter(registration);
    },
  });
  for (const { paths, pairs } of groups.values()) {
    const statement = register(pairs);
    handled.add(statement);
    paths.at(-1)!.replaceWith(statement);
    for (const path of paths.slice(0, -1)) path.remove();
  }
  program.traverse({
    enter(path) {
      const node = path.node;
      if (handled.has(node)) {
        path.skip();
        return;
      }
      const text = t.isIdentifier(node)
        ? node.name
        : t.isStringLiteral(node)
          ? node.value
          : t.isTemplateElement(node)
            ? node.value.raw
            : undefined;
      if (text !== undefined && text.includes(mark))
        fail(slot, "tracking marker escaped its element statement");
    },
  });
}

/**
 * Rewrite one SSR declaration chunk's holes after the JSX backend (runtime half
 * `server/ssr-observation.ts`). Every `scope(fn)` of `@solidjs/web` (the backend's live hole) gets
 * the table's hole wrapper:
 *
 *     var _track$<tag>$h = (fn) => fn;            // module scope: hoisted getters reach it too
 *     _track$<tag>$h = _track$<tag>.h;            // after the table, once per module evaluation
 *     _v$2 = _$scope(_track$<tag>$h(() => …));
 *
 * Problem: Frames re-evaluates a live hole after the shell (a sweep) and streams it again when its
 * HTML differs. A component used inside the hole would mint a fresh evidence index there, so the
 * re-evaluation always differs. The wrapper gives each hole an identity fixed when the hole is
 * created, so its evaluations number what they mint from the same place and reuse it.
 */
export function emitSsrTrackingScopes(
  program: NodePath<t.Program>,
  plan: TrackingEmissionPlanV1,
  slot: SlotId,
): void {
  let scopeLocal: string | undefined;
  let escapeLocal: string | undefined;
  for (const statement of program.node.body) {
    if (!t.isImportDeclaration(statement) || statement.source.value !== "@solidjs/web") continue;
    for (const specifier of statement.specifiers) {
      if (!t.isImportSpecifier(specifier)) continue;
      const imported = t.isIdentifier(specifier.imported)
        ? specifier.imported.name
        : specifier.imported.value;
      if (imported === "scope") scopeLocal = specifier.local.name;
      if (imported === "escape") escapeLocal = specifier.local.name;
    }
  }
  if (scopeLocal === undefined && escapeLocal === undefined) return;
  let tableStatement: NodePath<t.VariableDeclaration> | undefined;
  program.traverse({
    VariableDeclarator(path) {
      if (
        t.isIdentifier(path.node.id, { name: plan.table }) &&
        path.parentPath.isVariableDeclaration()
      ) {
        tableStatement = path.parentPath;
        path.stop();
      }
    },
  });
  if (tableStatement === undefined) fail(slot, "SSR tracking table is missing");
  const hole = `${plan.table}$h`;
  const child = `${plan.table}$e`;
  for (const local of [hole, child]) {
    if (program.scope.hasBinding(local) || program.scope.hasGlobal(local))
      fail(slot, "SSR tracking hole local is taken");
  }
  let rewrote = false;
  program.traverse({
    CallExpression(path) {
      const call = path.node;
      // `scope(fn)` is a reactive hole; `escape(value)` (one argument: a child, not an attribute)
      // may produce a function the live-hole engine evaluates itself (a `For`'s mapped rows).
      const local = t.isIdentifier(call.callee) ? call.callee.name : undefined;
      if (
        local === undefined ||
        (local !== scopeLocal && local !== escapeLocal) ||
        call.arguments.length !== 1
      )
        return;
      const binding = path.scope.getBinding(local);
      if (binding?.kind !== "module") return;
      const [argument] = call.arguments;
      if (!t.isExpression(argument)) fail(slot, "SSR hole has no function");
      if (local === scopeLocal)
        call.arguments[0] = t.callExpression(t.identifier(hole), [argument]);
      else if (t.isLiteral(argument) && !t.isTemplateLiteral(argument)) return;
      else
        call.arguments[0] = t.callExpression(t.identifier(child), [
          t.arrowFunctionExpression([], argument),
        ]);
      rewrote = true;
    },
  });
  if (!rewrote) return;
  const last = program
    .get("body")
    .filter((statement) => statement.isImportDeclaration())
    .at(-1);
  // Until the table exists (module evaluation before the define block), both pass through.
  const declaration = t.variableDeclaration("var", [
    t.variableDeclarator(
      t.identifier(hole),
      t.arrowFunctionExpression([t.identifier("fn")], t.identifier("fn")),
    ),
    t.variableDeclarator(
      t.identifier(child),
      t.arrowFunctionExpression([t.identifier("fn")], t.callExpression(t.identifier("fn"), [])),
    ),
  ]);
  if (last === undefined) program.unshiftContainer("body", declaration);
  else last.insertAfter(declaration);
  tableStatement!.insertAfter(
    t.expressionStatement(
      t.sequenceExpression([
        t.assignmentExpression(
          "=",
          t.identifier(hole),
          t.memberExpression(t.identifier(plan.table), t.identifier("h")),
        ),
        t.assignmentExpression(
          "=",
          t.identifier(child),
          t.memberExpression(t.identifier(plan.table), t.identifier("e")),
        ),
      ]),
    ),
  );
}
