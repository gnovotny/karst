import { transformSync, types as t } from "@babel/core";
import type { NodePath } from "@babel/core";
import type { SlotId } from "@karst/atlas";

import { SITE_HOLDER_MEMBER, type ClientSiteTreeNodeV1, type TransformOutput } from "./contracts";
import { forRetentionDescriptor } from "./for-retention";
import { effectiveJsxAttribute } from "./jsx-attributes";

export interface SiteObservation {
  readonly source: string;
  /** Complete emitted site forest; undefined means inspection was not proven. */
  readonly siteTree: readonly SiteTreeNode[] | undefined;
}

type SiteKind = "site" | "show" | "for" | "index";
type SiteEdgeRole = "root" | "children" | "fallback" | "unlinked";

type SiteTreeNode = ClientSiteTreeNodeV1;

interface MutableSiteTreeNode {
  readonly siteId: string;
  readonly kind: SiteKind;
  readonly targetSource: string;
  readonly edgeRole: SiteEdgeRole;
  readonly eachSource: string | undefined;
  readonly keyedSource: string | undefined;
  readonly keyedCapturesOuter: boolean;
  readonly targetSlot: SlotId | undefined;
  readonly propsSource: string;
  readonly children: MutableSiteTreeNode[];
}

function memberName(node: t.MemberExpression): string | undefined {
  if (!node.computed && t.isIdentifier(node.property)) return node.property.name;
  if (node.computed && t.isStringLiteral(node.property)) return node.property.value;
  return undefined;
}

function isSiteKind(value: string): value is SiteKind {
  return value === "site" || value === "show" || value === "for" || value === "index";
}

type AttributeSource =
  | { readonly found: false }
  | { readonly found: true; readonly source: string; readonly node: t.Node };

function nodeSourceOf(node: t.Node, source: string): string | undefined {
  if (node.start == null || node.end == null) return undefined;
  return source.slice(node.start, node.end);
}

function attributeSourceOf(
  opening: t.JSXOpeningElement,
  name: string,
  source: string,
): AttributeSource | undefined {
  const fact = effectiveJsxAttribute(opening, name);
  if (fact.kind === "absent") return { found: false };
  if (fact.kind !== "known") return undefined;
  const expression = fact.value;
  if (t.isJSXEmptyExpression(expression)) return undefined;
  const expressionSource =
    nodeSourceOf(expression, source) ??
    (t.isBooleanLiteral(expression) ? String(expression.value) : undefined);
  return expressionSource === undefined
    ? undefined
    : { found: true, source: expressionSource, node: expression };
}

function unwrapTsExpression(node: t.Node): t.Node {
  while (
    t.isTSAsExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function targetSlotOf(node: t.Expression): SlotId | undefined {
  const target = unwrapTsExpression(node);
  if (
    !t.isCallExpression(target) ||
    !t.isIdentifier(target.callee) ||
    !target.callee.name.startsWith("_$ref") ||
    target.arguments.length !== 1
  )
    return undefined;
  const argument = target.arguments[0];
  return argument !== undefined && !t.isSpreadElement(argument) && t.isStringLiteral(argument)
    ? (argument.value as SlotId)
    : undefined;
}

/**
 * The `_$at(...)` call that mints a wrapper binding: its initializer, or, for a tag bound below
 * the program scope (`held`), the call its site holder's getter returns.
 */
function wrapperCallOf(init: t.Expression | null | undefined): {
  readonly call: t.Node | null | undefined;
  readonly held: boolean;
} {
  if (!t.isObjectExpression(init)) return { call: init, held: false };
  const getter = init.properties.length === 1 ? init.properties[0] : undefined;
  const statement =
    t.isObjectMethod(getter, { kind: "get", computed: false }) &&
    t.isIdentifier(getter.key, { name: SITE_HOLDER_MEMBER }) &&
    getter.body.body.length === 1
      ? getter.body.body[0]
      : undefined;
  return { call: t.isReturnStatement(statement) ? statement.argument : undefined, held: true };
}

/** The wrapper binding a JSX tag names: `<Wrapper />`, or `<Holder.at />` for a held one. */
function wrapperTagOf(
  name: t.JSXOpeningElement["name"],
): { readonly binding: string; readonly held: boolean } | undefined {
  if (t.isJSXIdentifier(name)) return { binding: name.name, held: false };
  return t.isJSXMemberExpression(name) &&
    t.isJSXIdentifier(name.object) &&
    name.property.name === SITE_HOLDER_MEMBER
    ? { binding: name.object.name, held: true }
    : undefined;
}

function keyedCapturesOuter(
  elementPath: NodePath<t.JSXElement>,
  keyed: AttributeSource,
): boolean | undefined {
  if (!keyed.found) return false;
  const callback = unwrapTsExpression(keyed.node);
  if (t.isBooleanLiteral(callback)) return false;
  if (!t.isArrowFunctionExpression(callback) && !t.isFunctionExpression(callback)) {
    return undefined;
  }

  let callbackPath: NodePath<t.ArrowFunctionExpression | t.FunctionExpression> | undefined;
  elementPath.traverse({
    ArrowFunctionExpression(path: NodePath<t.ArrowFunctionExpression>) {
      if (path.node === callback) callbackPath = path;
    },
    FunctionExpression(path: NodePath<t.FunctionExpression>) {
      if (path.node === callback) callbackPath = path;
    },
  });
  const path = callbackPath;
  if (path === undefined) return undefined;

  let captures = false;
  path.traverse({
    ReferencedIdentifier(referencePath: NodePath<t.Identifier | t.JSXIdentifier>) {
      if (!referencePath.isIdentifier()) return;
      const binding = referencePath.scope.getBinding(referencePath.node.name);
      if (binding === undefined) {
        captures = true;
        referencePath.stop();
        return;
      }
      let scope: typeof binding.scope | undefined = binding.scope;
      while (scope !== undefined) {
        if (scope === path.scope) return;
        scope = scope.parent;
      }
      captures = true;
      referencePath.stop();
    },
  });
  return captures;
}

function parentAttributeName(
  path: NodePath<t.JSXElement>,
  parent: NodePath<t.JSXElement>,
): string | null | undefined {
  let cursor: NodePath | null = path.parentPath;
  while (cursor !== null && cursor !== parent) {
    if (cursor.isJSXAttribute() || cursor.isJSXSpreadAttribute()) {
      const owner = cursor.parentPath?.parentPath;
      if (owner?.isJSXElement() && owner.node === parent.node) {
        return cursor.isJSXAttribute() && t.isJSXIdentifier(cursor.node.name)
          ? cursor.node.name.name
          : null;
      }
    }
    cursor = cursor.parentPath;
  }
  return undefined;
}

function edgeRoleOf(
  path: NodePath<t.JSXElement>,
  parent: NodePath<t.JSXElement> | undefined,
  parentKind: SiteKind | undefined,
): SiteEdgeRole {
  if (parent === undefined || parentKind === undefined) return "root";
  if (parentKind === "site") return "children";
  const attribute = parentAttributeName(path, parent);
  if (attribute === "fallback") return "fallback";
  return attribute === undefined ? "children" : "unlinked";
}

function freezeSiteTree(nodes: readonly MutableSiteTreeNode[]): readonly SiteTreeNode[] {
  return Object.freeze(
    nodes.map((node) =>
      Object.freeze({
        siteId: node.siteId,
        kind: node.kind,
        targetSource: node.targetSource,
        edgeRole: node.edgeRole,
        eachSource: node.eachSource,
        keyedSource: node.keyedSource,
        keyedCapturesOuter: node.keyedCapturesOuter,
        targetSlot: node.targetSlot,
        propsSource: node.propsSource,
        children: freezeSiteTree(node.children),
      }),
    ),
  );
}

function siteTreeOf(output: TransformOutput, slot: SlotId): readonly SiteTreeNode[] | undefined {
  const roots: MutableSiteTreeNode[] = [];
  const wrapperNames = new Set(output.mintedSiteWrappers);
  if (wrapperNames.size !== output.mintedSiteWrappers.length) return undefined;
  const bindings = new Map<
    string,
    {
      readonly siteId: string;
      readonly kind: SiteKind;
      readonly targetSource: string;
      readonly targetSlot: SlotId | undefined;
      readonly retention: t.Node | undefined;
      readonly held: boolean;
    }
  >();
  const siteIds = new Set<string>();
  const nodesByElement = new WeakMap<t.JSXElement, MutableSiteTreeNode>();
  const usedBindings = new Set<string>();
  /** SSR evidence: a body-local alias `_track$.w(binding, instance)` stands for its wrapper. */
  const aliases = new Map<string, string>();
  const table = output.tracking?.ssr === true ? output.tracking.table : undefined;
  let inspectionFailed = false;
  try {
    transformSync(output.code, {
      babelrc: false,
      configFile: false,
      ast: false,
      code: false,
      filename: `${slot.replace(/[^A-Za-z0-9._-]+/g, "_")}.tsx`,
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      plugins: [
        () => ({
          visitor: {
            Program: {
              exit(path: NodePath<t.Program>) {
                path.traverse({
                  VariableDeclarator(bindingPath: NodePath<t.VariableDeclarator>) {
                    if (inspectionFailed || !t.isIdentifier(bindingPath.node.id)) return;
                    const binding = bindingPath.node.id.name;
                    const aliased = bindingPath.node.init;
                    if (
                      table !== undefined &&
                      t.isCallExpression(aliased) &&
                      t.isMemberExpression(aliased.callee) &&
                      t.isIdentifier(aliased.callee.object, { name: table }) &&
                      t.isIdentifier(aliased.callee.property, { name: "w" }) &&
                      t.isIdentifier(aliased.arguments[0]) &&
                      wrapperNames.has(aliased.arguments[0].name)
                    ) {
                      aliases.set(binding, aliased.arguments[0].name);
                      return;
                    }
                    if (!wrapperNames.has(binding)) return;
                    const { call: init, held } = wrapperCallOf(bindingPath.node.init);
                    if (
                      !t.isCallExpression(init) ||
                      !t.isIdentifier(init.callee) ||
                      !init.callee.name.startsWith("_$at") ||
                      (init.arguments.length !== 3 && init.arguments.length !== 4)
                    ) {
                      inspectionFailed = true;
                      return;
                    }
                    const [target, site, kind] = init.arguments;
                    if (
                      target === undefined ||
                      t.isSpreadElement(target) ||
                      !t.isExpression(target) ||
                      site === undefined ||
                      t.isSpreadElement(site) ||
                      !t.isMemberExpression(site) ||
                      kind === undefined ||
                      t.isSpreadElement(kind) ||
                      !t.isStringLiteral(kind) ||
                      !isSiteKind(kind.value)
                    ) {
                      inspectionFailed = true;
                      return;
                    }
                    const targetSource = nodeSourceOf(target, output.code);
                    const siteId = memberName(site);
                    const record = siteId === undefined ? undefined : output.sites[siteId];
                    if (
                      targetSource === undefined ||
                      siteId === undefined ||
                      record === undefined ||
                      record.id !== siteId ||
                      bindings.has(binding) ||
                      siteIds.has(siteId)
                    ) {
                      inspectionFailed = true;
                      return;
                    }
                    bindings.set(binding, {
                      siteId,
                      kind: kind.value,
                      targetSource,
                      targetSlot: targetSlotOf(target),
                      retention: init.arguments[3],
                      held,
                    });
                    siteIds.add(siteId);
                  },
                });
                if (
                  inspectionFailed ||
                  bindings.size !== wrapperNames.size ||
                  siteIds.size !== Object.keys(output.sites).length
                )
                  return;

                path.traverse({
                  JSXElement(elementPath: NodePath<t.JSXElement>) {
                    if (inspectionFailed) return;
                    const opening = elementPath.node.openingElement;
                    const tag = wrapperTagOf(opening.name);
                    if (tag === undefined) return;
                    const binding = tag.held
                      ? tag.binding
                      : (aliases.get(tag.binding) ?? tag.binding);
                    const site = bindings.get(binding);
                    if (site === undefined) return;
                    if (site.held !== tag.held) {
                      inspectionFailed = true;
                      return;
                    }
                    // A site under a multiply invoked callback has explicit false retention.
                    // It is still an authored occurrence; only its state transfer is off.
                    if (
                      site.retention !== undefined &&
                      !(
                        site.kind === "site" && t.isBooleanLiteral(site.retention, { value: false })
                      )
                    ) {
                      const expected =
                        site.kind === "for" ? forRetentionDescriptor(opening) : undefined;
                      const properties = t.isObjectExpression(site.retention)
                        ? site.retention.properties
                        : [];
                      const property = properties.length === 1 ? properties[0] : undefined;
                      const elements =
                        property !== undefined &&
                        t.isObjectProperty(property) &&
                        !property.computed &&
                        t.isIdentifier(property.key, { name: "selectorPath" }) &&
                        t.isArrayExpression(property.value)
                          ? property.value.elements
                          : undefined;
                      if (
                        expected === undefined ||
                        elements === undefined ||
                        elements.length !== expected.selectorPath.length ||
                        !elements.every((part, i) =>
                          t.isStringLiteral(part, { value: expected.selectorPath[i] }),
                        )
                      ) {
                        inspectionFailed = true;
                        return;
                      }
                    }
                    if (usedBindings.has(binding)) {
                      inspectionFailed = true;
                      return;
                    }
                    const each =
                      site.kind === "for" || site.kind === "index"
                        ? attributeSourceOf(opening, "each", output.code)
                        : ({ found: false } as const);
                    const keyed =
                      site.kind === "for"
                        ? attributeSourceOf(opening, "keyed", output.code)
                        : ({ found: false } as const);
                    if (
                      each === undefined ||
                      keyed === undefined ||
                      ((site.kind === "for" || site.kind === "index") && !each.found)
                    ) {
                      inspectionFailed = true;
                      return;
                    }
                    const captures =
                      site.kind === "for" ? keyedCapturesOuter(elementPath, keyed) : false;
                    const propsSource = nodeSourceOf(elementPath.node, output.code);
                    if (captures === undefined || propsSource === undefined) {
                      inspectionFailed = true;
                      return;
                    }
                    let parentNode: MutableSiteTreeNode | undefined;
                    let parentElement: NodePath<t.JSXElement> | undefined;
                    let parent: NodePath | null = elementPath.parentPath;
                    while (parent !== null) {
                      if (parent.isJSXElement()) {
                        parentNode = nodesByElement.get(parent.node);
                        if (parentNode !== undefined) {
                          parentElement = parent;
                          break;
                        }
                      }
                      parent = parent.parentPath;
                    }
                    const node: MutableSiteTreeNode = {
                      siteId: site.siteId,
                      kind: site.kind,
                      targetSource: site.targetSource,
                      edgeRole: edgeRoleOf(elementPath, parentElement, parentNode?.kind),
                      eachSource: each.found ? each.source : undefined,
                      keyedSource: keyed.found ? keyed.source : undefined,
                      keyedCapturesOuter: captures,
                      targetSlot: site.targetSlot,
                      propsSource,
                      children: [],
                    };
                    (parentNode?.children ?? roots).push(node);
                    nodesByElement.set(elementPath.node, node);
                    usedBindings.add(binding);
                  },
                });
              },
            },
          },
        }),
      ],
    });
  } catch {
    return undefined;
  }
  if (inspectionFailed || usedBindings.size !== bindings.size) return undefined;
  return freezeSiteTree(roots);
}

/** Capture identity evidence from the exact transform result used by emission. */
export function observeCompiledDeclaration(
  source: string,
  output: TransformOutput | undefined,
  slot: SlotId,
): SiteObservation {
  const siteTree = output === undefined ? [] : siteTreeOf(output, slot);
  return Object.freeze({
    source,
    siteTree,
  });
}

function treeHasCapturingKeyed(nodes: readonly SiteTreeNode[]): boolean {
  return nodes.some((node) => node.keyedCapturesOuter || treeHasCapturingKeyed(node.children));
}

/**
 * The keyed-selector proof is revision-scoped: one capturing keyed selector anywhere in the full
 * emit makes patch correspondence unprovable. Omitted/false keyed props and
 * callbacks closed over their own parameters remain patchable.
 */
export function revisionKeyedCallbacksAreClosed(
  observations: ReadonlyMap<SlotId, SiteObservation>,
): boolean {
  for (const observation of observations.values()) {
    if (observation.siteTree === undefined || treeHasCapturingKeyed(observation.siteTree))
      return false;
  }
  return true;
}
