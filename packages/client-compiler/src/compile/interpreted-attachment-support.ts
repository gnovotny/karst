/**
 * Attachment support of interpreted declarations, answered on demand from the accepted revision's
 * client NF record: no table is built and none ships to the page (design
 * `interpreted-attachment-bases` §3.1). Each answer is local to its anchor: the anchor walks to its
 * parent and siblings for placement, outward to its host for the host and refusals, and asks the
 * NF binding-fact pass (`attachmentDeclarationFactsV1`) for the bindings visible at the anchor.
 *
 * Placement is proved only for categories whose DOM position does not depend on evaluated values.
 * The shared adapter builds each template from evaluated children: a child expression folds into
 * template text only when the evaluator judges it confident (`jsxConfidentChildren`) and its value
 * is a truthy string or number; every other expression is a hole, marked whenever it has a
 * sibling. So, for `<li><button>Edit</button>{count()}</li>`:
 *
 *     button   before static-sibling, after static-sibling (the hole follows it)
 *
 * while `<li><button/>{LABEL}</li>` with `const LABEL = "x"` refuses `confident-sibling`: whether
 * `LABEL` folds depends on its value, so the button's position among template children does too.
 *
 * Hosts are component bodies and keyed `For` row callbacks, as the adapter registers them. An
 * anchor inside an arbitrary callback (`items.map(item => <li><button/></li>)`), a loop or a
 * nested block belongs to its lexical host; one inside any other native control-flow callback
 * refuses `control-flow-host`. An anchor's own spread does not refuse its insert positions (the
 * adapter identifies the clone by source occurrence); a handler on a spread element refuses.
 * Tuple handlers are replaceable. Two authored attributes lowering to one DOM event refuse both,
 * as on ESM.
 */
import { workCount } from "@karst/crypto/work";
import {
  authoredSiteRefKey,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
  type SlotId,
} from "@karst/atlas";
import {
  attachmentDeclarationFactsV1,
  childAt,
  childCount,
  moduleStatements,
  type AttachmentDeclarationFactsV1,
  type NfUnitV1,
  type NormNode,
} from "@karst/nf-core";
import { Attr, Element } from "@karst/nf-core/nodes";
import { jsxConfidentChildren } from "@karst/nf-interpreter";

import {
  CHILD_PROPERTIES,
  type AttachmentHandlerRefusalV1,
  type AttachmentPlacementRefusalV1,
  type AttachmentPositionSupportV1,
} from "./attachment-hooks";
import {
  attachmentDeclarationSlotV1,
  type AttachmentAnchorAnswerV1,
  type AttachmentAnchorHandlerV1,
  type AttachmentAnchorUnavailableV1,
  type AttachmentSupportV1,
} from "./attachment-support";

/** One interpreted module as the client NF record holds it (`NfPreparedUnit`). */
export interface InterpretedAttachmentUnitV1 {
  readonly unit: Pick<NfUnitV1, "body" | "imports" | "sites">;
  /** The unit's module root; site rows' occurrence paths start here. */
  readonly node: NormNode;
}

type ElementRow = Extract<AuthoredSiteRosterRow, { readonly kind: "element" }>;

/** NF kinds that open a function body: code below them runs when called. */
const FUNCTION_KINDS = new Set([
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "ComponentDecl",
  "InlineServerFunction",
  "InlineServerCallableDecl",
  "MethodProp",
  "ComputedMethodProp",
  "ClassMethod",
  "ClassComputedMethod",
  "ClassConstructor",
]);

const pathKey = (path: readonly number[]): string => path.join(".");

/** The facts of one interpreted module, built once on its first query. */
interface ModuleFacts {
  readonly unit: InterpretedAttachmentUnitV1;
  /** Element rows by site key and by occurrence path key. */
  readonly bySite: ReadonlyMap<string, ElementRow>;
  readonly byPath: ReadonlyMap<string, ElementRow>;
  /** The declaration row of each module-level local name whose statement the unit runs. */
  readonly declarations: ReadonlyMap<string, AuthoredSiteRosterRow>;
  /** Confident element-child expressions, computed on the first placement question. */
  confident: ReadonlySet<string> | undefined;
  /** Binding facts per declaration, prepared on the first scope question. */
  readonly facts: Map<string, AttachmentDeclarationFactsV1>;
}

interface Answered {
  readonly answer: AttachmentAnchorAnswerV1;
  /** Path of the anchor from its declaration's statement; present when the answer has a host. */
  readonly position: readonly number[] | undefined;
  readonly declaration: string;
}

/**
 * The interpreted provider over a client NF record's units by module path. Answers are computed
 * on first query and kept for the provider's lifetime; the provider holds the units, so a scope is
 * answerable for every anchor it answered with a host. `declares(slot)` says whether `slot` is an
 * interpreted declaration of this record; anything else answers `no-support-table`.
 */
export function interpretedAttachmentSupportV1(
  units: ReadonlyMap<string, InterpretedAttachmentUnitV1>,
): AttachmentSupportV1 & { declares(slot: SlotId): boolean } {
  const modules = new Map<string, ModuleFacts | null>();
  const answers = new Map<string, Answered | AttachmentAnchorUnavailableV1>();

  const moduleOf = (modulePath: string): ModuleFacts | null => {
    let facts = modules.get(modulePath);
    if (facts !== undefined) return facts;
    const unit = units.get(modulePath);
    facts = unit === undefined ? null : moduleFacts(unit);
    modules.set(modulePath, facts);
    return facts;
  };

  const resolve = (ref: AuthoredSiteRef): Answered | AttachmentAnchorUnavailableV1 => {
    const key = authoredSiteRefKey(ref);
    const known = answers.get(key);
    if (known !== undefined) return known;
    const resolved = answerOf(ref, moduleOf);
    answers.set(key, resolved);
    return resolved;
  };

  return Object.freeze({
    declares(slot: SlotId) {
      const at = slot.lastIndexOf("#");
      return moduleOf(slot.slice(0, at))?.declarations.has(slot.slice(at + 1)) === true;
    },
    anchor(ref: AuthoredSiteRef) {
      const resolved = resolve(ref);
      return typeof resolved === "string" ? Object.freeze({ refused: resolved }) : resolved.answer;
    },
    scope(ref: AuthoredSiteRef) {
      const resolved = resolve(ref);
      if (typeof resolved === "string" || resolved.position === undefined) return undefined;
      const module = moduleOf(modulePathOf(ref))!;
      let facts = module.facts.get(resolved.declaration);
      if (facts === undefined) {
        facts = declarationFacts(module, resolved.declaration);
        module.facts.set(resolved.declaration, facts);
      }
      return facts.bindingsAt(resolved.position);
    },
  });
}

function modulePathOf(ref: AuthoredSiteRef): string {
  const container = ref.container;
  return container.kind === "module" ? container.modulePath : container.declaration.modulePath;
}

function moduleFacts(unit: InterpretedAttachmentUnitV1): ModuleFacts {
  const bySite = new Map<string, ElementRow>();
  const byPath = new Map<string, ElementRow>();
  const declarations = new Map<string, AuthoredSiteRosterRow>();
  const kept = new Set(unit.unit.body);
  for (const row of unit.unit.sites) {
    if (row.kind === "element") {
      bySite.set(authoredSiteRefKey(row.ref), row);
      byPath.set(pathKey(row.occurrencePath.map((step) => step.index)), row);
    } else if (
      row.kind === "declaration" &&
      row.occurrencePath.length === 1 &&
      kept.has(row.occurrencePath[0]!.index)
    ) {
      for (const declaration of row.declarations)
        if (declaration.scope === "module") declarations.set(declaration.localName, row);
    }
  }
  return { unit, bySite, byPath, declarations, confident: undefined, facts: new Map() };
}

/** The NF binding-fact pass over one declaration, with the declaration's own roster rows. */
function declarationFacts(module: ModuleFacts, localName: string): AttachmentDeclarationFactsV1 {
  const row = module.declarations.get(localName)!;
  const slot = `${modulePathOf(row.ref)}#${localName}`;
  const statements: { ref: AuthoredSiteRef; contentId: string }[] = [];
  const elements: { ref: AuthoredSiteRef; contentId: string; head: ElementRow["head"] }[] = [];
  for (const site of module.unit.unit.sites) {
    const owned =
      attachmentDeclarationSlotV1(site.ref) === slot ||
      (site.kind === "declaration" &&
        site.declarations.some(
          (declaration) => declaration.scope === "module" && declaration.localName === localName,
        ));
    if (!owned) continue;
    if (site.kind === "element")
      elements.push({ ref: site.ref, contentId: site.contentId, head: site.head });
    else if (site.kind === "declaration" || site.kind === "statement")
      statements.push({ ref: site.ref, contentId: site.contentId });
  }
  const statement = moduleStatements(module.unit.node)[row.occurrencePath[0]!.index]!;
  return attachmentDeclarationFactsV1(statement, module.unit.node, { statements, elements });
}

/** The answer for one anchor: its host, placement and handler support, or why there is none. */
function answerOf(
  ref: AuthoredSiteRef,
  moduleOf: (modulePath: string) => ModuleFacts | null,
): Answered | AttachmentAnchorUnavailableV1 {
  const slot = attachmentDeclarationSlotV1(ref);
  if (slot === null) return "no-declaration";
  const declaration = ref.container.kind === "declaration" ? ref.container.declaration : null;
  if (declaration === null || declaration.scope !== "module") return "no-declaration";
  const module = moduleOf(declaration.modulePath);
  const declarationRow = module?.declarations.get(declaration.localName);
  if (module === null || module === undefined || declarationRow === undefined)
    return "no-support-table";
  const row = module.bySite.get(authoredSiteRefKey(ref));
  if (row === undefined) return "unknown-anchor";
  workCount("attachment-support.interpreted.answer");

  // The anchor and its ancestors, from the module root.
  const path = row.occurrencePath.map((step) => step.index);
  const chain: NormNode[] = [module.unit.node];
  for (const index of path) chain.push(childAt(chain[chain.length - 1]!, index));
  const anchor = chain[chain.length - 1]!;
  const elementRowAt = (depth: number): ElementRow | undefined =>
    module.byPath.get(pathKey(path.slice(0, depth)));

  // Refusals of the whole anchor: inert `<template>` content, then the host.
  let whole: (AttachmentPlacementRefusalV1 & AttachmentHandlerRefusalV1) | null = null;
  for (let depth = chain.length - 2; depth >= 1; depth -= 1) {
    const node = chain[depth]!;
    if (FUNCTION_KINDS.has(node.kind)) break;
    if (Element.is(node) && Element.tag(node) === "template") {
      whole = "template-content";
      break;
    }
  }
  let host: AuthoredSiteRef | null = null;
  if (whole === null) {
    const found = hostOf(chain, declarationRow, elementRowAt);
    if (typeof found === "string") whole = found;
    else host = found;
  }

  let before: AttachmentPositionSupportV1;
  let after: AttachmentPositionSupportV1;
  if (whole !== null) before = after = { refused: whole };
  else {
    const placement = placementOf(
      chain,
      path,
      row,
      elementRowAt,
      () => (module.confident ??= jsxConfidentChildren(module.unit.node, module.unit.unit.imports)),
    );
    before = placement.before;
    after = placement.after;
  }

  // Handlers: one row per authored `on[A-Z]…` attribute, in attribute order.
  const handlers: AttachmentAnchorHandlerV1[] = [];
  if (Element.is(anchor) && row.head.kind === "intrinsic") {
    const attrs = Element.attrs(anchor);
    const spread = attrs.some((attr) => attr.kind === "SpreadAttr");
    const events = attrs.flatMap((attr) =>
      Attr.is(attr) && /^on[A-Z]/u.test(Attr.name(attr)) && !Attr.name(attr).includes(":")
        ? [Attr.name(attr)]
        : [],
    );
    const lowered = (name: string) => name.slice(2).toLowerCase();
    for (const event of events) {
      const refused: AttachmentHandlerRefusalV1 | null =
        whole ??
        (spread
          ? "spread"
          : events.filter((other) => lowered(other) === lowered(event)).length > 1
            ? "unsupported-handler"
            : null);
      handlers.push(Object.freeze(refused === null ? { event } : { event, refused }));
    }
  }

  const supported =
    "placement" in before ||
    "placement" in after ||
    handlers.some((handler) => !("refused" in handler));
  const answered = supported ? host : null;
  return Object.freeze({
    answer: Object.freeze({
      ref,
      host: answered,
      before: Object.freeze(before),
      after: Object.freeze(after),
      handlers: Object.freeze(handlers),
    }),
    // The binding-fact pass takes positions from the declaration's statement (depth 1).
    position: answered === null ? undefined : Object.freeze(path.slice(1)),
    declaration: declaration.localName,
  });
}

/**
 * The anchor's host: the nearest enclosing host function, walking outward through arbitrary
 * callbacks. A module component's body is hosted by its declaration row and a keyed `For` row
 * callback by its `For` element's row; any other native control-flow callback refuses
 * `control-flow-host`, and an anchor no host encloses refuses `no-owner-scope`.
 */
function hostOf(
  chain: readonly NormNode[],
  declarationRow: AuthoredSiteRosterRow,
  elementRowAt: (depth: number) => ElementRow | undefined,
): AuthoredSiteRef | "control-flow-host" | "no-owner-scope" {
  for (let depth = chain.length - 2; depth >= 1; depth -= 1) {
    const node = chain[depth]!;
    if (!FUNCTION_KINDS.has(node.kind)) continue;
    // The declaration's own function: a component's body is a host, anything else has none.
    if (depth === 1) return node.kind === "ComponentDecl" ? declarationRow.ref : "no-owner-scope";
    // A nested component renders under its own run, never under this declaration's host.
    if (node.kind === "ComponentDecl") return "no-owner-scope";
    // A content child of a control-flow element, or an attribute value of one (`fallback`).
    const parent = chain[depth - 1]!;
    const contentOf = Element.is(parent) ? elementRowAt(depth - 1) : undefined;
    const attributeOf =
      Attr.is(parent) && depth >= 3 && Element.is(chain[depth - 3]!)
        ? elementRowAt(depth - 3)
        : undefined;
    const control = contentOf ?? attributeOf;
    if (control?.head.kind === "control-flow") {
      if (control.head.binding !== "For" || !Element.is(parent)) return "control-flow-host";
      // Several row callbacks would share the element's row: none of them is a host, as on ESM.
      let callbacks = 0;
      for (let index = Element.contentChildSlot(parent, 0); index < childCount(parent); index += 1)
        if (FUNCTION_KINDS.has(childAt(parent, index).kind)) callbacks += 1;
      return callbacks === 1 ? control.ref : "no-owner-scope";
    }
    // Any other function is an arbitrary callback: its JSX belongs to the enclosing host.
  }
  return "no-owner-scope";
}

/** Before/after support of an anchor among its parent's children. */
function placementOf(
  chain: readonly NormNode[],
  path: readonly number[],
  row: ElementRow,
  elementRowAt: (depth: number) => ElementRow | undefined,
  confident: () => ReadonlySet<string>,
): { readonly before: AttachmentPositionSupportV1; readonly after: AttachmentPositionSupportV1 } {
  const refuse = (reason: AttachmentPlacementRefusalV1) => {
    const refused = { refused: reason } as const;
    return { before: refused, after: refused };
  };
  const depth = chain.length - 1;
  const parent = chain[depth - 1]!;
  const index = path[depth - 1]!;
  if (parent.kind === "Fragment") return refuse("fragment-sibling");
  const parentRow = elementRowAt(depth - 1);
  if (
    !Element.is(parent) ||
    parentRow?.head.kind !== "intrinsic" ||
    index < Element.contentChildSlot(parent, 0)
  )
    return refuse("value-position");
  const attrs = Element.attrs(parent);
  if (attrs.some((attr) => attr.kind === "SpreadAttr")) return refuse("spread");
  if (
    attrs.some(
      (attr) => Attr.is(attr) && CHILD_PROPERTIES.has(Attr.name(attr).replace(/^prop:/u, "")),
    )
  )
    return refuse("child-property");
  const content = Element.content(parent);
  const intrinsic = row.head.kind === "intrinsic";
  // The anchor is its parent's only child and a hole: inserted without markers.
  if (content.length === 1 && !intrinsic) return refuse("marker-less-insert");
  if (!intrinsic) return refuse("value-position");
  const first = Element.contentChildSlot(parent, 0);
  const parentPath = path.slice(0, depth - 1);
  for (const [at, child] of content.entries()) {
    if (first + at === index) continue;
    if (child.kind === "Element" || child.kind === "JsxText") continue;
    if (confident().has(pathKey([...parentPath, first + at]))) return refuse("confident-sibling");
  }
  return {
    before: { placement: "static-sibling" },
    after: { placement: index === first + content.length - 1 ? "parent-tail" : "static-sibling" },
  };
}

/**
 * A base's attachment support, each declaration answered by its own executor's provider: an ESM
 * declaration from its compiled table, an interpreted one from `interpreted`. Without
 * `interpreted` every interpreted declaration refuses `no-support-table`.
 */
export function attachmentSupportByExecutorV1(
  compiled: AttachmentSupportV1,
  tables: ReadonlyMap<SlotId, unknown>,
  interpreted: ReturnType<typeof interpretedAttachmentSupportV1> | undefined,
): AttachmentSupportV1 {
  if (interpreted === undefined) return compiled;
  const providerOf = (ref: AuthoredSiteRef): AttachmentSupportV1 => {
    const slot = attachmentDeclarationSlotV1(ref);
    return slot !== null && !tables.has(slot) && interpreted.declares(slot)
      ? interpreted
      : compiled;
  };
  return Object.freeze({
    anchor: (ref: AuthoredSiteRef) => providerOf(ref).anchor(ref),
    scope: (ref: AuthoredSiteRef) => providerOf(ref).scope(ref),
  });
}
