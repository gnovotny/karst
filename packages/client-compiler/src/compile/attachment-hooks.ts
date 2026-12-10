/**
 * Dormant attachment hooks, compiler half.
 * Emitted only for the DOM target of a project with
 * `execution.attachmentHooks` on. The runtime half is `runtime/attachment-port.ts`.
 *
 * HOOK ABI (`ATTACHMENT_HOOK_ABI_VERSION` 1 in `@karst/atlas`). This is the only place the
 * emitted shape is defined. For `<td><button onClick={edit}>Edit</button></td>` in `Row`:
 *
 *     function Row(props) {
 *       const _attach0$<tag> = _$attach("app/rows.tsx#Row", 0, () => ({
 *         get props() { return props; },
 *         get editing() { return editing; },
 *         get count() { return count; }, set count(_v$<tag>) { count = _v$<tag>; },
 *       }));
 *       const [editing, setEditing] = …;
 *       var _el$ = _$getNextElement(_tmpl$), _el$2 = _el$.firstChild;
 *       _attach0$<tag>.e(0, _el$2);
 *       _el$2._$$click = _attach0$<tag>.h(0, edit);
 *       …
 *     }
 *
 * 1. One registration per host: a component body or a native control-flow row callback that
 *    lexically contains a supported anchor. `_$attach(slot, host, scope)` registers the current
 *    native owner (`getOwner` + `onCleanup` only) and retains `scope`, an accessor factory: a
 *    getter per binding visible from the host (innermost wins), a setter only for `let`. The
 *    factory reads nothing until called, so TDZ, shadowing and per-invocation bindings stay
 *    JavaScript's.
 * 2. `instance.e(slot, element)` retains the element of an anchor with a supported before/after
 *    position, with the native owner current at the call: the
 *    host's own, or a descendant one (a `Show` branch, a `children` getter) that releases it on
 *    disposal. A slot can hold several live elements. The support table says which positions.
 * 3. `instance.h(slot, handler)` replaces the handler operand of the installed Solid event
 *    lowering (`el._$$click = h`, `addEvent(el, "click", h, …)`, `el.addEventListener("x", h)`).
 *    A non-function operand is returned unchanged and the slot records that it has no dispatcher
 *    (`instance.dispatches(slot) === false`), so activation refuses a replacement there; a function
 *    becomes a dispatcher that calls the base handler with the same receiver and arguments unless
 *    a replacement occupies the slot.
 *
 * Receiver. A host function called as `scope.helper()` gets the accessor as `this`; live placement hands each
 * entry a scope object narrowed to its contract's members, so that receiver exposes only those.
 *
 * Scope. The accessor covers the host's declaration-local bindings only: the host function's own
 * scope and every enclosing function scope inside the declaration. Module bindings, imports and
 * sibling declarations are outside it; an attachment cannot reach them, and a declaration that has
 * no support table refuses. The table records each registered host's site ref (its identity
 * outside this table) and accessor bindings with their declaring roster row and syntactic kind
 * (`AttachmentHostFactsV1`); attachment contracts are derived and requalified from those facts
 * (`attachment-contract.ts`). The host ordinal is internal hook ABI: it names a registration in
 * the emitted code and this table only.
 *
 * Deliberate narrowings, each a coded refusal (KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED) rather than an approximation:
 * - Value composition is deferred: component, fragment, control-flow
 *   and template-root positions refuse `value-position`.
 * - An element with its own spread refuses its before/after positions too, not only its children:
 *   its correlation marker would merge into the spread, so its element is never retained.
 * - An anchor in a nested block (`if (x) { return <ul>…</ul>; }`) is supported only when no block
 *   between it and the host function declares a binding. The registration sits at the top of the
 *   host body, where such a binding is out of scope and could be shadowed by the wrong one; such
 *   anchors, and anchors inside loops, refuse `no-owner-scope`.
 * - `<template>` content is inert and not walked natively; its anchors refuse `template-content`.
 *
 * Correlation. The identity transform tags each addressable intrinsic element with
 * `prop:<markProperty>={anchorIndex}` before the JSX backend runs. The backend lowers it to
 * `<element var>.<markProperty> = anchorIndex;`, which names the element's own variable; this
 * pass replaces or deletes that statement. Template structure and the backend's own walk
 * declarations decide sibling positions, so placement support is judged from compiled output.
 */
import { types as t, type NodePath } from "@babel/core";
import type { AttachmentPlacementCase, AuthoredSiteRef, SlotId } from "@karst/atlas";
import type { AttachmentBindingFactV1 } from "@karst/nf-core";

import { ClientCompileError } from "./contracts";

/** An attachment operation at an anchor the compiled output does not support. */
export const ATTACHMENT_ANCHOR_UNSUPPORTED_CODE =
  "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED" as const;
/** `compiled-shape`: the installed backend emitted code the hook pass does not recognize, a compiler fault. */
export const ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED_CODE =
  "KST_ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED" as const;

/**
 * Why an insert position refuses. `value-position`: the anchor is a component, a fragment or the
 * root of its compiled template, which needs value composition (case 3), not emitted here.
 */
export const ATTACHMENT_PLACEMENT_REFUSALS = Object.freeze([
  "no-owner-scope",
  "initializer-module",
  "template-content",
  "fragment-sibling",
  "value-position",
  "spread",
  "child-property",
  "marker-less-insert",
  "compiled-shape",
  // Interpreted bases only (`interpreted-attachment-support.ts`).
  "confident-sibling",
  "control-flow-host",
] as const);
export const ATTACHMENT_HANDLER_REFUSALS = Object.freeze([
  "no-owner-scope",
  "initializer-module",
  "template-content",
  "spread",
  "tuple-handler",
  "unsupported-handler",
  "compiled-shape",
  // Interpreted bases only.
  "control-flow-host",
] as const);
export type AttachmentPlacementRefusalV1 = (typeof ATTACHMENT_PLACEMENT_REFUSALS)[number];
export type AttachmentHandlerRefusalV1 = (typeof ATTACHMENT_HANDLER_REFUSALS)[number];

export type AttachmentPositionSupportV1 =
  | { readonly placement: AttachmentPlacementCase }
  | { readonly refused: AttachmentPlacementRefusalV1 };

export type AttachmentHandlerSupportV1 =
  | { readonly event: string; readonly handler: number }
  | { readonly event: string; readonly refused: AttachmentHandlerRefusalV1 };

/** One authored JSX occurrence of a declaration and what its DOM output supports. */
export interface AttachmentAnchorSupportV1 {
  readonly ref: AuthoredSiteRef;
  /** Registration ordinal of its host in this declaration; null when nothing is supported. */
  readonly host: number | null;
  /** Retained-element slot in its host; null when neither position is supported. */
  readonly element: number | null;
  readonly before: AttachmentPositionSupportV1;
  readonly after: AttachmentPositionSupportV1;
  /** One row per authored event attribute, in attribute order (`event` is e.g. `onClick`). */
  readonly handlers: readonly AttachmentHandlerSupportV1[];
}

/** One binding a host's scope accessor exposes (`attachmentDeclarationFactsV1` computes it). */
export type { AttachmentBindingFactV1 } from "@karst/nf-core";

/**
 * One registered host: its ordinal in this declaration (hook ABI), its identity and its accessor
 * bindings, innermost scope first, as the accessor lists them. `site` is the component
 * declaration's roster row for a component body, or the native control-flow element's row for a
 * row callback.
 */
export interface AttachmentHostFactsV1 {
  readonly host: number;
  readonly site: AuthoredSiteRef;
  readonly bindings: readonly AttachmentBindingFactV1[];
}

/** Per-declaration compiler output, in roster order. Part of the executable owner authority. */
export interface AttachmentSupportTableV1 {
  readonly revision: 2;
  readonly anchors: readonly AttachmentAnchorSupportV1[];
  /** Every registered host of this declaration, by ascending host ordinal. */
  readonly hosts: readonly AttachmentHostFactsV1[];
}

export type AttachmentOperationRefusalV1 = {
  readonly params: {
    readonly anchor: AuthoredSiteRef;
    readonly operation: "insert-before" | "insert-after" | "replace-handler";
    readonly event: string | null;
    readonly reason: AttachmentPlacementRefusalV1 | AttachmentHandlerRefusalV1;
  };
} & (
  | {
      readonly code: typeof ATTACHMENT_ANCHOR_UNSUPPORTED_CODE;
      readonly fault: "user";
      readonly repairId: "choose-supported-attachment-anchor";
    }
  | {
      readonly code: typeof ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED_CODE;
      readonly fault: "system";
      readonly repairId: "report-system-fault";
    }
);

/** The code an anchor refusal reports: the shape-unrecognized system fault for `compiled-shape`. */
export const attachmentAnchorRefusalCode = (
  reason: AttachmentPlacementRefusalV1 | AttachmentHandlerRefusalV1,
): typeof ATTACHMENT_ANCHOR_UNSUPPORTED_CODE | typeof ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED_CODE =>
  reason === "compiled-shape"
    ? ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED_CODE
    : ATTACHMENT_ANCHOR_UNSUPPORTED_CODE;

// ---------------------------------------------------------------------------------------------
// Pre-JSX facts (identity transform → this pass)

export interface AttachmentEventPlanV1 {
  /** Authored attribute, e.g. `onClick`. */
  readonly attribute: string;
  /** Lowered DOM event name, e.g. `click`. */
  readonly event: string;
  readonly form: "plain" | "tuple" | "unsupported";
}

export interface AttachmentAnchorPlanV1 {
  readonly ref: AuthoredSiteRef;
  readonly kind: "intrinsic" | "component" | "fragment";
  /** Host index; null when the anchor is outside a host's own scope. */
  readonly host: number | null;
  /** A refusal that applies to every operation at this anchor. */
  readonly refusal: "no-owner-scope" | "initializer-module" | "template-content" | "spread" | null;
  /** JSX parent: an intrinsic element's anchor index, a fragment, or any other value position. */
  readonly parent: number | "fragment" | "value";
  /** Carries the `prop:` correlation marker into the JSX backend. */
  readonly marked: boolean;
  readonly events: readonly AttachmentEventPlanV1[];
}

export interface AttachmentEmissionPlanV1 {
  readonly markProperty: string;
  /** Local bound to the injected `_$attach` port. */
  readonly port: string;
  /** Registration local of each host, by host index. */
  readonly hosts: readonly string[];
  /** Site ref of each host, by host index (`AttachmentHostFactsV1.site`). */
  readonly hostSites: readonly AuthoredSiteRef[];
  /** Accessor binding facts of each host, by host index. */
  readonly hostBindings: readonly (readonly AttachmentBindingFactV1[])[];
  readonly anchors: readonly AttachmentAnchorPlanV1[];
}

// ---------------------------------------------------------------------------------------------
// Template structure

type TemplateNode =
  | { readonly kind: "element"; readonly tag: string; readonly children: TemplateNode[] }
  | { readonly kind: "text" }
  | { readonly kind: "comment"; readonly value: string };

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const RAW_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "title"]);

/** The single root element of a JSX backend template string, or undefined when it does not parse. */
function parseTemplate(html: string): TemplateNode | undefined {
  type Element = Extract<TemplateNode, { kind: "element" }>;
  const top: Element = { kind: "element", tag: "#root", children: [] };
  const stack: Element[] = [top];
  const current = () => stack[stack.length - 1]!;
  const pushText = () => {
    const children = current().children;
    if (children.at(-1)?.kind !== "text") children.push({ kind: "text" });
  };
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      if (end < 0) return undefined;
      current().children.push({ kind: "comment", value: html.slice(i + 4, end) });
      i = end + 3;
    } else if (html.startsWith("<!", i)) {
      const end = html.indexOf(">", i);
      if (end < 0) return undefined;
      current().children.push({ kind: "comment", value: html.slice(i + 2, end) });
      i = end + 1;
    } else if (html.startsWith("</", i)) {
      const end = html.indexOf(">", i);
      if (end < 0) return undefined;
      const tag = html
        .slice(i + 2, end)
        .trim()
        .toLowerCase();
      const at = stack.map((element) => element.tag).lastIndexOf(tag);
      if (at < 1) return undefined;
      stack.length = at;
      i = end + 1;
    } else if (html[i] === "<" && /[A-Za-z]/u.test(html[i + 1] ?? "")) {
      const name = /^[^\s/>]+/u.exec(html.slice(i + 1))![0];
      const element: Element = { kind: "element", tag: name.toLowerCase(), children: [] };
      i += 1 + name.length;
      let selfClosing = false;
      for (;;) {
        while (/\s/u.test(html[i] ?? "")) i += 1;
        if (i >= html.length) break;
        if (html[i] === ">") {
          i += 1;
          break;
        }
        if (html.startsWith("/>", i)) {
          selfClosing = true;
          i += 2;
          break;
        }
        const attribute = /^[^\s=/>]+/u.exec(html.slice(i));
        if (attribute === null) return undefined;
        i += attribute[0].length;
        if (html[i] !== "=") continue;
        i += 1;
        const quote = html[i];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, i + 1);
          if (end < 0) return undefined;
          i = end + 1;
        } else {
          while (i < html.length && !/[\s>]/u.test(html[i]!)) i += 1;
        }
      }
      current().children.push(element);
      if (selfClosing || VOID_ELEMENTS.has(element.tag)) continue;
      if (RAW_TEXT_ELEMENTS.has(element.tag)) {
        const end = html.toLowerCase().indexOf(`</${element.tag}`, i);
        const stop = end < 0 ? html.length : end;
        if (stop > i) element.children.push({ kind: "text" });
        i = end < 0 ? html.length : html.indexOf(">", end) + 1;
        if (i === 0) return undefined;
        continue;
      }
      stack.push(element);
    } else {
      pushText();
      const next = html.indexOf("<", i + 1);
      i = next < 0 ? html.length : next;
    }
  }
  return top.children.length === 1 && top.children[0]!.kind === "element"
    ? top.children[0]
    : undefined;
}

function nodeAt(root: TemplateNode, path: readonly number[]): TemplateNode | undefined {
  let node: TemplateNode | undefined = root;
  for (const index of path) {
    node = node?.kind === "element" ? node.children[index] : undefined;
  }
  return node;
}

// ---------------------------------------------------------------------------------------------
// Post-JSX pass

/** Names that write an element's children. */
export const CHILD_PROPERTIES: ReadonlySet<string> = new Set([
  "textContent",
  "innerHTML",
  "innerText",
  "children",
]);
const WEB_MODULE = "@solidjs/web";

interface ElementVar {
  readonly template: string;
  readonly path: readonly number[];
}

function fail(slot: SlotId, message: string): never {
  throw new ClientCompileError(slot, "transform", message);
}

/** The installed JSX backend's helper name an identifier imports from `@solidjs/web`. */
function webHelper(path: NodePath, node: t.Node | null | undefined): string | undefined {
  if (!t.isIdentifier(node)) return undefined;
  const binding = path.scope.getBinding(node.name);
  if (binding === undefined || binding.kind !== "module" || !binding.path.isImportSpecifier())
    return undefined;
  const declaration = binding.path.parentPath;
  if (!declaration?.isImportDeclaration() || declaration.node.source.value !== WEB_MODULE)
    return undefined;
  const imported = binding.path.node.imported;
  return t.isIdentifier(imported) ? imported.name : imported.value;
}

function memberName(node: t.MemberExpression): string | undefined {
  return !node.computed && t.isIdentifier(node.property) ? node.property.name : undefined;
}

/**
 * Rewrite one DOM declaration chunk after the JSX backend. Returns the declaration's support
 * table. Every edit is an exact compiler-owned statement or operand; an unexpected marker use
 * throws instead of emitting a module whose DOM differs from the native one.
 */
export function emitAttachmentHooks(
  program: NodePath<t.Program>,
  plan: AttachmentEmissionPlanV1,
  slot: SlotId,
): AttachmentSupportTableV1 {
  // Templates and element variables, from the backend's own declarations.
  const templates = new Map<string, TemplateNode | undefined>();
  const vars = new Map<string, ElementVar>();
  const walkDeclarations: NodePath<t.VariableDeclaration>[] = [];
  const markers = new Map<number, NodePath<t.ExpressionStatement>[]>();
  program.traverse({
    VariableDeclarator(path) {
      const init = path.node.init;
      if (
        !t.isIdentifier(path.node.id) ||
        !t.isCallExpression(init) ||
        webHelper(path, init.callee) !== "template"
      )
        return;
      const html = init.arguments[0];
      const text =
        t.isTemplateLiteral(html) && html.expressions.length === 0
          ? html.quasis[0]?.value.cooked
          : t.isStringLiteral(html)
            ? html.value
            : undefined;
      // `template(html, 2)` (SVG): the backend wraps the fragment in `<svg>` and `create` returns
      // the wrapper's first child (`solid-kernel/web/web.js` `create`).
      const flag = init.arguments[1];
      const parsed = text === undefined ? undefined : parseTemplate(text);
      const svgChild =
        t.isNumericLiteral(flag, { value: 2 }) && parsed?.kind === "element"
          ? parsed.children[0]
          : undefined;
      templates.set(
        path.node.id.name,
        t.isNumericLiteral(flag, { value: 2 })
          ? svgChild?.kind === "element"
            ? svgChild
            : undefined
          : parsed,
      );
    },
  });
  program.traverse({
    VariableDeclaration(path) {
      let rooted = false;
      for (const declarator of path.node.declarations) {
        const init = declarator.init;
        if (t.isIdentifier(declarator.id) && t.isCallExpression(init)) {
          const helper = webHelper(path, init.callee);
          const [first] = init.arguments;
          if (helper === "getNextElement" && t.isIdentifier(first) && templates.has(first.name)) {
            vars.set(declarator.id.name, { template: first.name, path: [] });
            rooted = true;
            continue;
          }
          if (
            (helper === "getFirstChild" || helper === "getNextSibling") &&
            t.isIdentifier(first)
          ) {
            const base = vars.get(first.name);
            const next =
              base === undefined
                ? undefined
                : step(base, helper === "getFirstChild" ? "firstChild" : "nextSibling");
            if (next !== undefined) vars.set(declarator.id.name, next);
            continue;
          }
        }
        if (
          t.isIdentifier(declarator.id) &&
          t.isMemberExpression(init) &&
          t.isIdentifier(init.object)
        ) {
          const base = vars.get(init.object.name);
          const name = memberName(init);
          if (base !== undefined && (name === "firstChild" || name === "nextSibling")) {
            const next = step(base, name);
            if (next !== undefined) vars.set(declarator.id.name, next);
          }
          continue;
        }
        // `[end, current] = getNextMarker(start.nextSibling)`: in the template `start` is `<!$>`
        // and its next sibling is the `<!/>` end marker the backend's insert uses.
        if (
          t.isArrayPattern(declarator.id) &&
          t.isIdentifier(declarator.id.elements[0]) &&
          t.isCallExpression(init) &&
          webHelper(path, init.callee) === "getNextMarker"
        ) {
          const [start] = init.arguments;
          if (
            t.isMemberExpression(start) &&
            t.isIdentifier(start.object) &&
            memberName(start) === "nextSibling"
          ) {
            const base = vars.get(start.object.name);
            const next = base === undefined ? undefined : step(base, "nextSibling");
            if (next !== undefined) vars.set(declarator.id.elements[0].name, next);
          }
        }
      }
      if (rooted) walkDeclarations.push(path);
    },
    ExpressionStatement(path) {
      const expression = path.node.expression;
      if (
        !t.isAssignmentExpression(expression, { operator: "=" }) ||
        !t.isMemberExpression(expression.left) ||
        memberName(expression.left) !== plan.markProperty
      )
        return;
      if (!t.isIdentifier(expression.left.object) || !t.isNumericLiteral(expression.right)) {
        fail(slot, "attachment anchor marker lost its element");
      }
      const index = expression.right.value;
      const rows = markers.get(index);
      if (rows === undefined) markers.set(index, [path]);
      else rows.push(path);
    },
  });
  const markerStatements = new Set([...markers.values()].flat().map((path) => path.node));
  program.traverse({
    enter(path) {
      if (markerStatements.has(path.node as t.ExpressionStatement)) {
        path.skip();
        return;
      }
      const node = path.node;
      const text = t.isIdentifier(node)
        ? node.name
        : t.isStringLiteral(node)
          ? node.value
          : t.isTemplateElement(node)
            ? node.value.raw
            : undefined;
      if (text !== undefined && text.includes(plan.markProperty)) {
        fail(slot, "attachment anchor marker escaped its element statement");
      }
    },
  });

  function step(base: ElementVar, member: "firstChild" | "nextSibling"): ElementVar | undefined {
    if (member === "firstChild") return { template: base.template, path: [...base.path, 0] };
    if (base.path.length === 0) return undefined;
    return { template: base.template, path: [...base.path.slice(0, -1), base.path.at(-1)! + 1] };
  }

  // The element variable of each marked anchor.
  const elementOf = new Map<
    number,
    { readonly name: string; readonly statement: NodePath<t.ExpressionStatement> }
  >();
  for (const [index, rows] of markers) {
    const anchor = plan.anchors[index];
    if (anchor === undefined || !anchor.marked)
      fail(slot, "attachment anchor marker names no marked anchor");
    if (rows.length !== 1) continue;
    const expression = rows[0]!.node.expression as t.AssignmentExpression;
    elementOf.set(index, {
      name: ((expression.left as t.MemberExpression).object as t.Identifier).name,
      statement: rows[0]!,
    });
  }

  type ParentFacts = { readonly refused: AttachmentPlacementRefusalV1 | null };
  const parentFacts = new Map<number, ParentFacts>();
  const compiledParent = (index: number): ParentFacts => {
    const known = parentFacts.get(index);
    if (known !== undefined) return known;
    const element = elementOf.get(index);
    let refused: AttachmentPlacementRefusalV1 | null =
      element === undefined ? "compiled-shape" : null;
    if (element !== undefined) {
      const binding = element.statement.scope.getBinding(element.name);
      if (binding === undefined) refused = "compiled-shape";
      let spread = false;
      let childProperty = false;
      let markerLess = false;
      for (const reference of binding?.referencePaths ?? []) {
        const parent = reference.parentPath;
        if (parent?.isCallExpression() && parent.node.arguments[0] === reference.node) {
          const helper = webHelper(parent, parent.node.callee);
          if (helper === "spread" || helper === "assign") spread = true;
          const property = parent.node.arguments[1];
          if (
            helper === "setProperty" &&
            (!t.isStringLiteral(property) || CHILD_PROPERTIES.has(property.value))
          ) {
            childProperty = true;
          }
          if (helper === "insert" && parent.node.arguments.length < 3) markerLess = true;
        }
        if (parent?.isMemberExpression() && parent.node.object === reference.node) {
          const name = memberName(parent.node);
          const assigned =
            parent.parentPath?.isAssignmentExpression() &&
            parent.parentPath.node.left === parent.node;
          if (
            assigned &&
            (parent.node.computed || (name !== undefined && CHILD_PROPERTIES.has(name)))
          )
            childProperty = true;
        }
      }
      refused ??= spread
        ? "spread"
        : childProperty
          ? "child-property"
          : markerLess
            ? "marker-less-insert"
            : null;
    }
    const facts = { refused };
    parentFacts.set(index, facts);
    return facts;
  };

  const elementSlots = new Map<number, number>();
  const handlerSlots = new Map<number, number>();
  const usedHosts = new Set<number>();
  const edits: (() => void)[] = [];
  const hostRef = (host: number) => t.identifier(plan.hosts[host]!);

  const rows = plan.anchors.map((anchor, index): AttachmentAnchorSupportV1 => {
    if (anchor.refusal !== null) {
      return Object.freeze({
        ref: anchor.ref,
        host: null,
        element: null,
        before: Object.freeze({ refused: anchor.refusal }),
        after: Object.freeze({ refused: anchor.refusal }),
        handlers: Object.freeze(
          anchor.events.map((event) =>
            Object.freeze({ event: event.attribute, refused: anchor.refusal! }),
          ),
        ),
      });
    }
    const element = elementOf.get(index);
    let before: AttachmentPositionSupportV1;
    let after: AttachmentPositionSupportV1;
    if (anchor.parent === "fragment") {
      before = after = { refused: "fragment-sibling" };
    } else if (anchor.parent === "value") {
      before = after = { refused: "value-position" };
    } else {
      const parentAnchor = plan.anchors[anchor.parent]!;
      const parent =
        parentAnchor.refusal === "spread"
          ? { refused: "spread" as const }
          : compiledParent(anchor.parent);
      if (parent.refused !== null) {
        before = after = { refused: parent.refused };
      } else if (anchor.kind !== "intrinsic") {
        before = after = { refused: "value-position" };
      } else {
        const own = element === undefined ? undefined : vars.get(element.name);
        const parentElement = elementOf.get(anchor.parent);
        const container = parentElement === undefined ? undefined : vars.get(parentElement.name);
        const root = own === undefined ? undefined : templates.get(own.template);
        const node = own === undefined || root === undefined ? undefined : nodeAt(root, own.path);
        const parentNode =
          own === undefined || root === undefined ? undefined : nodeAt(root, own.path.slice(0, -1));
        const sameParent =
          own !== undefined &&
          container !== undefined &&
          own.path.length > 0 &&
          own.template === container.template &&
          own.path.length === container.path.length + 1 &&
          container.path.every((step, at) => own.path[at] === step);
        if (!sameParent || node?.kind !== "element" || parentNode?.kind !== "element") {
          before = after = { refused: "compiled-shape" };
        } else {
          before = { placement: "static-sibling" };
          after =
            parentNode.children[own.path.at(-1)! + 1] === undefined
              ? { placement: "parent-tail" }
              : { placement: "static-sibling" };
        }
      }
    }
    const host = anchor.host!;
    const slotIn = (slots: Map<number, number>) => {
      const next = slots.get(host) ?? 0;
      slots.set(host, next + 1);
      return next;
    };
    const elementSlot = "placement" in before || "placement" in after ? slotIn(elementSlots) : null;
    if (element !== undefined) {
      const statement = element.statement;
      edits.push(
        elementSlot === null
          ? () => {
              statement.remove();
            }
          : () => {
              statement.replaceWith(
                t.expressionStatement(
                  t.callExpression(t.memberExpression(hostRef(host), t.identifier("e")), [
                    t.numericLiteral(elementSlot),
                    t.identifier(element.name),
                  ]),
                ),
              );
            },
      );
    }
    if (elementSlot !== null) usedHosts.add(host);
    const handlers = anchor.events.map((event): AttachmentHandlerSupportV1 => {
      if (event.form === "unsupported")
        return { event: event.attribute, refused: "unsupported-handler" };
      if (event.form === "tuple") return { event: event.attribute, refused: "tuple-handler" };
      const operand = element === undefined ? undefined : handlerOperand(element, event.event);
      if (operand === "tuple") return { event: event.attribute, refused: "tuple-handler" };
      if (operand === undefined) return { event: event.attribute, refused: "compiled-shape" };
      const handler = slotIn(handlerSlots);
      usedHosts.add(host);
      edits.push(() => {
        operand.replaceWith(
          t.callExpression(t.memberExpression(hostRef(host), t.identifier("h")), [
            t.numericLiteral(handler),
            operand.node,
          ]),
        );
      });
      return { event: event.attribute, handler };
    });
    const supported = elementSlot !== null || handlers.some((row) => "handler" in row);
    return Object.freeze({
      ref: anchor.ref,
      host: supported ? host : null,
      element: elementSlot,
      before: Object.freeze(before),
      after: Object.freeze(after),
      handlers: Object.freeze(handlers.map((row) => Object.freeze(row))),
    });
  });

  // The one handler operand the backend emitted for `event` on this element.
  function handlerOperand(
    element: { readonly name: string; readonly statement: NodePath<t.ExpressionStatement> },
    event: string,
  ): NodePath<t.Expression> | "tuple" | undefined {
    const binding = element.statement.scope.getBinding(element.name);
    const operands: NodePath<t.Expression>[] = [];
    let data = false;
    for (const reference of binding?.referencePaths ?? []) {
      const parent = reference.parentPath;
      if (parent?.isMemberExpression() && parent.node.object === reference.node) {
        const name = memberName(parent.node);
        const outer = parent.parentPath;
        if (
          name === `_$$${event}` &&
          outer?.isAssignmentExpression({ operator: "=" }) &&
          outer.node.left === parent.node
        ) {
          operands.push(outer.get("right"));
        } else if (name === `_$$${event}Data`) {
          data = true;
        } else if (
          name === "addEventListener" &&
          outer?.isCallExpression() &&
          outer.node.callee === parent.node &&
          t.isStringLiteral(outer.node.arguments[0], { value: event }) &&
          t.isExpression(outer.node.arguments[1])
        ) {
          operands.push(outer.get("arguments.1") as NodePath<t.Expression>);
        }
      } else if (
        parent?.isCallExpression() &&
        parent.node.arguments[0] === reference.node &&
        webHelper(parent, parent.node.callee) === "addEvent" &&
        t.isStringLiteral(parent.node.arguments[1], { value: event }) &&
        t.isExpression(parent.node.arguments[2])
      ) {
        operands.push(parent.get("arguments.2") as NodePath<t.Expression>);
      }
    }
    if (data || operands.some((operand) => operand.isArrayExpression())) return "tuple";
    return operands.length === 1 ? operands[0] : undefined;
  }

  for (const edit of edits) edit();
  for (const [index, statements] of markers) {
    if (!elementOf.has(index)) for (const statement of statements) statement.remove();
  }
  pruneUnusedWalks(program, walkDeclarations);
  pruneUnusedHosts(program, plan, usedHosts);
  const hosts = [...usedHosts]
    .sort((left, right) => left - right)
    .map((host) =>
      Object.freeze({
        host,
        site: plan.hostSites[host]!,
        bindings: Object.freeze(plan.hostBindings[host]!.map((fact) => Object.freeze({ ...fact }))),
      }),
    );
  return Object.freeze({ revision: 2, anchors: Object.freeze(rows), hosts: Object.freeze(hosts) });
}

/**
 * Drop walk declarators only the markers needed. A walk is a pure DOM property read, so
 * removing an unreferenced one never changes behavior; roots and marker scans stay.
 */
function pruneUnusedWalks(
  program: NodePath<t.Program>,
  declarations: readonly NodePath<t.VariableDeclaration>[],
): void {
  for (;;) {
    program.scope.crawl();
    let removed = false;
    for (const declaration of declarations) {
      if (declaration.removed) continue;
      for (const declarator of declaration.get("declarations")) {
        const { id, init } = declarator.node;
        if (!t.isIdentifier(id) || !t.isMemberExpression(init) || !t.isIdentifier(init.object))
          continue;
        const name = memberName(init);
        if (name !== "firstChild" && name !== "nextSibling") continue;
        if (declarator.scope.getBinding(id.name)?.referenced === false) {
          declarator.remove();
          removed = true;
        }
      }
    }
    if (!removed) return;
  }
}

/** Remove registrations of hosts with no supported anchor, and the port when none remains. */
function pruneUnusedHosts(
  program: NodePath<t.Program>,
  plan: AttachmentEmissionPlanV1,
  used: ReadonlySet<number>,
): void {
  const unused = new Set(plan.hosts.filter((_, index) => !used.has(index)));
  if (unused.size > 0) {
    program.traverse({
      VariableDeclarator(path) {
        if (t.isIdentifier(path.node.id) && unused.has(path.node.id.name)) path.remove();
      },
    });
  }
  if (used.size > 0) return;
  program.traverse({
    VariableDeclarator(path) {
      const { id, init } = path.node;
      if (
        plan.port !== "_$attach" &&
        t.isIdentifier(id, { name: plan.port }) &&
        t.isIdentifier(init, { name: "_$attach" })
      ) {
        path.remove();
        return;
      }
      if (t.isObjectPattern(id) && t.isIdentifier(init, { name: "client" })) {
        id.properties = id.properties.filter(
          (property) =>
            !(t.isObjectProperty(property) && t.isIdentifier(property.key, { name: "_$attach" })),
        );
      }
    },
  });
}
