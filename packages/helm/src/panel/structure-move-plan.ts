/**
 * The Structure view's move planner (§7.3 of the visual editor plan): a move intent on a tree row
 * as the one `jsx.move` entry it saves, a coded reason it is not offered, or `checking` while
 * element facts it needs are unread. Pure: the tree rows and a facts lookup by row are inputs and
 * nothing is fetched, so the keyboard, "Move to…" and a drag's hovered candidates call it alike,
 * once per candidate. Structural rules run before any facts are asked for, so a candidate the tree
 * already excludes costs no read.
 *
 * - **Intents.** `up` goes before the previous direct sibling, `down` after the next one, `into`
 *   last in the previous direct sibling, `out` after the parent, in the parent's parent; `to` takes
 *   a destination row and the palette's positions (`first`/`last` inside it, `before`/`after` it).
 * - **Direct children.** A row's parent is its nearest JSX ancestor, which is not always its JSX
 *   holder: in `<div><A/>{c && <B/>}</div>` `B` is no direct child of the `div`. A non-direct source
 *   is not offered (the executor refuses `jsx-holder`), siblings are direct ones, a `before`/`after`
 *   sibling must be direct, and `out` needs the parent direct too. Text siblings are not rows.
 * - **Facts.** The source's always; the destination's for `into` and `first`/`last`; the sibling's
 *   for `before`/`after`; the parent's for `out`; and, beside an element of another parent, the
 *   element the moved one lands in (its kind, and KST_EDIT_INSIDE_TEMPLATE_INSTANCE: a sibling that is an instance's
 *   reference may have elements beside it, an element inside one may not). Within one parent
 *   only the source's (and a `before`/`after` sibling's that is no fragment): the moved element
 *   keeps its parent and its render scope. The
 *   `holder` fact gates where the element lands beside something: the sibling, `out`'s parent.
 * - **Destinations.** The element the moved one lands in has an intrinsic or catalog head, or is a
 *   fragment holding the sibling it lands beside; a fragment's children land in the nearest element
 *   around it, which the content model checks. A control-flow or other component row is none
 *   (its children are not an element's content), nor is a fragment as `first`/`last` destination
 *   (the facts route refuses fragments), the source or anything inside it, or an element inside a
 *   template instance or carrying `mount` (KST_EDIT_INSIDE_TEMPLATE_INSTANCE).
 * - **Recursion.** Into another parent, the place is not written in a definition the moved element
 *   renders: moving `<Card/>` into `Card`'s root saves, and the page recurses at run time. What it
 *   renders is the components of its element and the rows inside it, then what the rows of those
 *   definitions use, as far as the tree has them: a definition with no rows in the tree (a collapsed
 *   use that is no root) shows nothing further, and a lexical head names no definition. Only the
 *   planner refuses this: recursive components are legitimate, and a text edit may write one.
 * - **HTML nesting.** Into another parent, the content model of `@karst/nf-core` is applied as
 *   the classifier applies it to its moves: the tag the moved element becomes against the tag the
 *   new parent's children land in (a catalog component's from the catalog roots table; a component
 *   source of unknown tag against `intrinsicParentModel`), the new parent's ancestors in its
 *   container against the moved element, and those against every intrinsic element inside it. A
 *   pair the table does not decide is offered.
 * - **Scope** (D21). A source or a landing place not proven to render once needs a move mode naming
 *   both ends' definitions; under a covering mode the entry carries `scope: "all"` (KST_EDIT_SCOPE_AMBIGUOUS).
 * - **State notice** (D18). Within one parent the element usually keeps its state; moved to another
 *   parent it starts fresh.
 *
 * Capture, collisions, comments and imports are the executor's, reported on save. Element
 * addresses are emitted as handles, the spelling the write route takes for element targets.
 */
import { authoredSiteRefKey, formatAuthoredSiteHandle } from "@karst/atlas";
import type { CatalogComponentRootV1 } from "../catalog-component-roots";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  intrinsicContentModel,
  intrinsicDescendantModel,
  intrinsicParentModel,
  type ContentModelVerdict,
} from "@karst/nf-core/html-content-model";
import type { ApplicationElementFactsV1 } from "../projection-protocol";
import {
  projectionContainerKeyV1,
  projectionDeclarationKeyV1,
  type ProjectionStructureRowV1,
} from "./projection-structure";
import {
  structureMoveDefinitionModeCoversV1,
  structureMoveNeedsModeV1,
  type StructureMoveDefinitionModeV1,
  type StructureMoveEndsV1,
} from "./structure-edit-plan";
import type { StructurePaletteJsxPositionV1 } from "./structure-palette";

// ---------------------------------------------------------------------------------------------
// Inputs and plans

export type StructureMoveIntentV1 =
  | { readonly kind: "up" | "down" | "into" | "out" }
  | {
      readonly kind: "to";
      readonly destination: ProjectionStructureRowV1;
      readonly position: StructurePaletteJsxPositionV1;
    };

/** A row's element facts as the caller holds them (`application/element`, kept per basis). */
export type StructureMoveFactsV1 =
  | { readonly state: "unread" }
  | { readonly state: "failed"; readonly message: string }
  | { readonly state: "read"; readonly facts: ApplicationElementFactsV1 };

/** The `application_write` entry a move saves. */
export type StructureMoveOperationV1 = Extract<
  ApplicationOperationV1,
  { readonly kind: "jsx.move" }
>;

/** What the move does to the element's own state (D18). */
export type StructureMoveNoticeV1 = "keeps-state" | "starts-fresh";

export const STRUCTURE_MOVE_NOTICE_TEXT: Readonly<Record<StructureMoveNoticeV1, string>> =
  Object.freeze({
    "keeps-state": "It stays in the same parent, so it usually keeps its state.",
    "starts-fresh":
      "It is rebuilt in its new parent, so state it holds itself, such as an open menu, starts fresh.",
  });

/**
 * Why a move is not offered. `row` is the key of the row the reason is about.
 * - `basis-differs`: the source's output is from another revision (D11);
 * - `stale-row`: the source or destination row is a row of an earlier tree build whose key the
 *   current tree no longer has, or has for another address (keys leave out the roster, so a
 *   renumber moves them), or the source is not among its parent's rows;
 * - `fragment`: a fragment as source or destination (the facts route refuses fragments);
 * - `fragment-parent`: `out` of a fragment, whose place in its parent the facts route cannot read;
 * - `root`: the source has no parent element (a component's returned root);
 * - `not-direct`: the source is no direct child of its parent;
 * - `first`, `last`: no direct sibling before (`up`, `into`) or after (`down`) the source;
 * - `parent-not-direct`: `out` of a parent that is no direct child of its own parent;
 * - `sibling-not-direct`: `before`/`after` a sibling that is no direct child;
 * - `self`: into or beside the source itself, or anything inside it;
 * - `recursive`: the place is written in a definition the source renders, so that definition would
 *   render itself; `row` is the element it would land in;
 * - `control-flow`, `component`: the element it would land in is a control-flow row, or a component
 *   that is no catalog component (a project, package or dynamic one);
 * - `holder-other`: the sibling or `out`'s parent is held by no element (a returned root, a branch,
 *   a callback's result), so nothing goes beside it;
 * - `instance`: an end is inside a template instance or references one by tag, or the parent it
 *   lands in does (KST_EDIT_INSIDE_TEMPLATE_INSTANCE); a sibling that is itself an instance's reference is fine beside;
 * - `unwritable`: the project may not write an end's module;
 * - `facts-failed`: an end's facts read refused;
 * - `content-model`: HTML does not allow the nesting (`detail` says why).
 */
export type StructureMoveRefusalV1 =
  | {
      readonly reason:
        | "basis-differs"
        | "root"
        | "not-direct"
        | "first"
        | "last"
        | "parent-not-direct"
        | "self";
    }
  | {
      readonly reason:
        | "stale-row"
        | "fragment"
        | "fragment-parent"
        | "sibling-not-direct"
        | "recursive"
        | "control-flow"
        | "component"
        | "holder-other"
        | "unwritable";
      readonly row: string;
    }
  | { readonly reason: "instance"; readonly row: string; readonly instances: readonly string[] }
  | { readonly reason: "facts-failed"; readonly row: string; readonly message: string }
  | { readonly reason: "content-model"; readonly detail: string };

/**
 * A planned move. `move`: the entry; `place` is the row it lands inside or beside (for a move
 * within one parent, the source), whose chain the moved element's new row shares. `needs-mode`:
 * offered once a move mode covers `ends` (label from `structureMoveDefinitionLabelV1`). `checking`:
 * the facts of `rows` (keys) are unread. `not-offered`: why not.
 */
export type StructureMovePlanV1 =
  | {
      readonly kind: "move";
      readonly operation: StructureMoveOperationV1;
      readonly notice: StructureMoveNoticeV1;
      readonly place: { readonly row: string; readonly placement: "inside" | "beside" };
    }
  | { readonly kind: "needs-mode"; readonly ends: StructureMoveEndsV1 }
  | { readonly kind: "checking"; readonly rows: readonly string[] }
  | ({ readonly kind: "not-offered" } & StructureMoveRefusalV1);

export interface StructureMoveInputV1 {
  /** The row to move. */
  readonly source: ProjectionStructureRowV1;
  readonly intent: StructureMoveIntentV1;
  /** Every row of the tree, by key (`ProjectionStructureV1.rows`). */
  readonly rows: ReadonlyMap<string, ProjectionStructureRowV1>;
  readonly facts: (row: ProjectionStructureRowV1) => StructureMoveFactsV1;
  readonly mode?: StructureMoveDefinitionModeV1;
  /** The source row's output is `basis-differs` (D11). */
  readonly basisDiffers?: boolean;
  /** The catalog's component roots (`CATALOG_COMPONENT_ROOTS`): the elements a catalog use becomes. */
  readonly catalogRoots: Readonly<Partial<Record<string, CatalogComponentRootV1>>>;
}

const notOffered = (why: StructureMoveRefusalV1): StructureMovePlanV1 => ({
  kind: "not-offered",
  ...why,
});

// ---------------------------------------------------------------------------------------------
// Tree

/** The current row of `row`'s key when it names the same address (roster included), else undefined. */
function current(
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
  row: ProjectionStructureRowV1,
): ProjectionStructureRowV1 | undefined {
  const found = rows.get(row.key);
  return found !== undefined &&
    formatAuthoredSiteHandle(found.site.address) === formatAuthoredSiteHandle(row.site.address)
    ? found
    : undefined;
}

/** The row of the element `row` is written in, in its own group; undefined at a group's top. */
function parentRowOf(
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
  row: ProjectionStructureRowV1,
): ProjectionStructureRowV1 | undefined {
  if (row.site.parent === undefined || row.parent === null) return undefined;
  const parent = rows.get(row.parent);
  return parent !== undefined && parent.siteKey === authoredSiteRefKey(row.site.parent.ref)
    ? parent
    : undefined;
}

const directChildren = (row: ProjectionStructureRowV1): readonly ProjectionStructureRowV1[] =>
  row.children.filter((child) => child.site.direct);

/** The nearest row at or above `row` in its group that is no fragment: the element a fragment's children land in. */
function elementRowOf(
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
  row: ProjectionStructureRowV1,
): ProjectionStructureRowV1 | undefined {
  let at: ProjectionStructureRowV1 | undefined = row;
  while (at !== undefined && at.site.head.kind === "fragment") at = parentRowOf(rows, at);
  return at;
}

/** Whether `row` is `source`'s element, or written inside it (any tree ancestor is). */
function insideSource(
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
  source: ProjectionStructureRowV1,
  row: ProjectionStructureRowV1,
): boolean {
  for (let at: ProjectionStructureRowV1 | undefined = row; at !== undefined;) {
    if (at.siteKey === source.siteKey) return true;
    at = at.parent === null ? undefined : rows.get(at.parent);
  }
  return false;
}

/** The definition a component head uses, by declaration key; undefined for any other head. */
const usedDefinitionOf = (row: ProjectionStructureRowV1): string | undefined =>
  row.site.head.kind === "component"
    ? projectionDeclarationKeyV1(row.site.head.binding)
    : undefined;

/**
 * The definitions `source` renders, by declaration key: the components of its element and the rows
 * written inside it, then what the rows of those definitions use, as far as `rows` holds them.
 */
function definitionsRenderedBy(
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
  source: ProjectionStructureRowV1,
): ReadonlySet<string> {
  const usedIn = new Map<string, string[]>();
  for (const row of rows.values()) {
    const used = usedDefinitionOf(row);
    if (used === undefined) continue;
    const owner = projectionContainerKeyV1(row.site.address.ref.container);
    const known = usedIn.get(owner);
    if (known === undefined) usedIn.set(owner, [used]);
    else known.push(used);
  }
  const rendered = new Set<string>();
  const render = (definition: string): void => {
    if (rendered.has(definition)) return;
    rendered.add(definition);
    usedIn.get(definition)?.forEach(render);
  };
  const writtenIn = (row: ProjectionStructureRowV1): void => {
    const used = usedDefinitionOf(row);
    if (used !== undefined) render(used);
    row.children.forEach(writtenIn);
  };
  writtenIn(source);
  return rendered;
}

/** The intrinsic tags written inside `row`, at any depth (not through expansions). */
function innerTags(row: ProjectionStructureRowV1, into: string[] = []): string[] {
  for (const child of row.children) {
    if (child.site.head.kind === "intrinsic") into.push(child.site.head.tag);
    innerTags(child, into);
  }
  return into;
}

/**
 * Where the move lands, from the tree alone. `parent`: the row it lands in; `scope`: the row whose
 * facts decide where it renders; `holder`: a row whose `holder` must be an element or fragment.
 */
interface Landing {
  readonly parent: ProjectionStructureRowV1;
  readonly placement:
    | { readonly kind: "first" | "last" }
    | { readonly kind: "before" | "after"; readonly sibling: ProjectionStructureRowV1 };
  readonly inside: boolean;
  readonly scope: ProjectionStructureRowV1;
  readonly holder?: ProjectionStructureRowV1;
}

function landingOf(
  rows: ReadonlyMap<string, ProjectionStructureRowV1>,
  source: ProjectionStructureRowV1,
  intent: StructureMoveIntentV1,
  destination: ProjectionStructureRowV1 | undefined,
  parent: ProjectionStructureRowV1,
): Landing | StructureMoveRefusalV1 {
  switch (intent.kind) {
    case "up":
    case "down": {
      const siblings = directChildren(parent);
      const at = siblings.findIndex((row) => row.key === source.key);
      if (at < 0) return { reason: "stale-row", row: source.key };
      const sibling = siblings[intent.kind === "up" ? at - 1 : at + 1];
      if (sibling === undefined) return { reason: intent.kind === "up" ? "first" : "last" };
      return {
        parent,
        placement: { kind: intent.kind === "up" ? "before" : "after", sibling },
        inside: false,
        scope: source,
      };
    }
    case "into": {
      const siblings = directChildren(parent);
      const at = siblings.findIndex((row) => row.key === source.key);
      if (at < 0) return { reason: "stale-row", row: source.key };
      const into = siblings[at - 1];
      if (into === undefined) return { reason: "first" };
      return { parent: into, placement: { kind: "last" }, inside: true, scope: into };
    }
    case "out": {
      if (parent.site.head.kind === "fragment")
        return { reason: "fragment-parent", row: parent.key };
      const outer = parent.site.direct ? parentRowOf(rows, parent) : undefined;
      if (outer === undefined) return { reason: "parent-not-direct" };
      return {
        parent: outer,
        placement: { kind: "after", sibling: parent },
        inside: false,
        scope: parent,
        holder: parent,
      };
    }
    case "to": {
      const { position } = intent;
      if (destination === undefined) return { reason: "stale-row", row: intent.destination.key };
      if (position === "first" || position === "last")
        return {
          parent: destination,
          placement: { kind: position },
          inside: true,
          scope: destination,
        };
      if (destination.siteKey === source.siteKey) return { reason: "self" };
      const beside = destination.site.direct ? parentRowOf(rows, destination) : undefined;
      if (beside === undefined) return { reason: "sibling-not-direct", row: destination.key };
      return {
        parent: beside,
        placement: { kind: position, sibling: destination },
        inside: false,
        scope: destination,
        holder: destination,
      };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// HTML nesting

/**
 * The tag a catalog or intrinsic element becomes (`root`) or puts its children in (`children`):
 * undefined for any other tag, or for a polymorphic catalog component whose use may change it.
 */
function placedTag(
  facts: ApplicationElementFactsV1,
  role: "root" | "children",
  roots: StructureMoveInputV1["catalogRoots"],
): string | undefined {
  const { tag } = facts;
  if (tag.kind === "intrinsic") return tag.tag;
  if (tag.kind !== "catalog") return undefined;
  const entry = roots[tag.component];
  const polymorphic = role === "root" ? entry?.rootPolymorphic : entry?.childrenPolymorphic;
  if (
    polymorphic === true &&
    (facts.spread || facts.attributes.some((row) => row.name === "as" || row.name === "component"))
  )
    return undefined;
  return role === "root" ? entry?.rootTag : entry?.childrenTag;
}

/**
 * Why HTML does not allow the source inside the new parent, or undefined. `holder`: the tag the
 * new parent's children land in; `ancestors`: the intrinsic tags around the new parent in its
 * container, innermost first (undefined for another head).
 */
function nestingRefusal(
  child: string | undefined,
  holder: string | undefined,
  ancestors: readonly (string | undefined)[],
  inner: readonly string[],
): string | undefined {
  const refused = (verdict: ContentModelVerdict): string | undefined =>
    verdict.kind === "refused" ? verdict.reason : undefined;
  if (holder !== undefined) {
    const placed = refused(
      child === undefined
        ? intrinsicParentModel(holder)
        : intrinsicContentModel(holder, child, ancestors[0]),
    );
    if (placed !== undefined) return placed;
  }
  const outer = ancestors.filter((tag): tag is string => tag !== undefined);
  if (child !== undefined)
    for (const ancestor of outer) {
      const placed = refused(intrinsicDescendantModel(ancestor, child));
      if (placed !== undefined) return placed;
    }
  for (const tag of inner)
    for (const ancestor of holder === undefined ? outer : [holder, ...outer]) {
      const placed = refused(intrinsicDescendantModel(ancestor, tag));
      if (placed !== undefined) return placed;
    }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Planning

/** Plan one move intent on `source`; see the module comment for the rules. */
export function planStructureMoveV1(input: StructureMoveInputV1): StructureMovePlanV1 {
  const { rows, intent } = input;
  if (input.basisDiffers === true) return notOffered({ reason: "basis-differs" });
  // A row object of an earlier build stands for the current row of its key only while both name the
  // same address: keys leave out the roster, so after a renumber a key can name another element.
  const source = current(rows, input.source);
  if (source === undefined) return notOffered({ reason: "stale-row", row: input.source.key });
  if (source.site.head.kind === "fragment")
    return notOffered({ reason: "fragment", row: source.key });
  const parent = parentRowOf(rows, source);
  if (parent === undefined) return notOffered({ reason: "root" });
  if (!source.site.direct) return notOffered({ reason: "not-direct" });
  const landing = landingOf(
    rows,
    source,
    intent,
    intent.kind === "to" ? current(rows, intent.destination) : undefined,
    parent,
  );
  if ("reason" in landing) return notOffered(landing);
  const sameParent = landing.parent.siteKey === parent.siteKey;
  const scopeRow = sameParent ? source : landing.scope;
  // The element it lands in, from the tree: a component head is told apart by its facts below.
  const into = landing.parent;
  const head = into.site.head;
  if (!sameParent) {
    if (insideSource(rows, source, into)) return notOffered({ reason: "self" });
    if (
      definitionsRenderedBy(rows, source).has(
        projectionContainerKeyV1(into.site.address.ref.container),
      )
    )
      return notOffered({ reason: "recursive", row: into.key });
    if (head.kind === "control-flow") return notOffered({ reason: "control-flow", row: into.key });
    if (head.kind === "lexical") return notOffered({ reason: "component", row: into.key });
    if (head.kind === "fragment" && landing.inside)
      return notOffered({ reason: "fragment", row: into.key });
  }
  // Within one parent a fragment sibling is held as directly as any other: its holder is not read.
  const holderRow =
    sameParent && landing.holder?.site.head.kind === "fragment" ? undefined : landing.holder;
  for (const row of [scopeRow, holderRow])
    if (row !== undefined && row.site.head.kind === "fragment")
      return notOffered({ reason: "fragment", row: row.key });
  // Beside an element of another parent, the element its children land in decides KST_EDIT_INSIDE_TEMPLATE_INSTANCE.
  const landsIn = !sameParent && !landing.inside ? elementRowOf(rows, into) : undefined;

  // Facts: every needed row's, unread ones reported together.
  const needed = [source, scopeRow, holderRow, landsIn];
  const read = new Map<string, ApplicationElementFactsV1>();
  const unread: string[] = [];
  for (const row of needed) {
    if (row === undefined || read.has(row.key) || unread.includes(row.key)) continue;
    const facts = input.facts(row);
    if (facts.state === "failed")
      return notOffered({ reason: "facts-failed", row: row.key, message: facts.message });
    if (facts.state === "unread") unread.push(row.key);
    else read.set(row.key, facts.facts);
  }
  if (unread.length > 0) return { kind: "checking", rows: unread };
  const factsOf = (row: ProjectionStructureRowV1) => read.get(row.key)!;

  const sourceFacts = factsOf(source);
  const destination = factsOf(scopeRow);
  // A sibling that is an instance's reference (`mount` on itself) may have elements beside it.
  const checks: (readonly [ProjectionStructureRowV1, ApplicationElementFactsV1, boolean])[] = [
    [source, sourceFacts, true],
    [scopeRow, destination, landing.inside],
    ...(landsIn === undefined ? [] : [[landsIn, factsOf(landsIn), true] as const]),
  ];
  for (const [row, facts, mount] of checks) {
    const instances = [
      ...new Set(
        [mount ? facts.mount : undefined, facts.instance].filter(
          (id): id is string => id !== undefined,
        ),
      ),
    ];
    if (instances.length > 0) return notOffered({ reason: "instance", row: row.key, instances });
    if (!facts.writable) return notOffered({ reason: "unwritable", row: row.key });
  }
  if (holderRow !== undefined && factsOf(holderRow).holder.kind === "other")
    return notOffered({ reason: "holder-other", row: holderRow.key });

  if (!sameParent) {
    // The element the children land in: a fragment's nearest element around it, whose tag is
    // known for an intrinsic head, or a catalog component's from its facts.
    const element = elementRowOf(rows, into);
    let holder: string | undefined;
    if (element?.site.head.kind === "intrinsic") holder = element.site.head.tag;
    else if (element?.key === into.key && head.kind === "component") {
      const facts = factsOf(into);
      if (facts.tag.kind !== "catalog" && facts.tag.kind !== "intrinsic")
        return notOffered({ reason: "component", row: into.key });
      holder = placedTag(facts, "children", input.catalogRoots);
    }
    const ancestors: (string | undefined)[] = [];
    for (
      let up = element === undefined ? undefined : parentRowOf(rows, element);
      up !== undefined;
      up = parentRowOf(rows, up)
    )
      if (up.site.head.kind !== "fragment")
        ancestors.push(up.site.head.kind === "intrinsic" ? up.site.head.tag : undefined);
    const detail = nestingRefusal(
      placedTag(sourceFacts, "root", input.catalogRoots),
      holder,
      ancestors,
      innerTags(source),
    );
    if (detail !== undefined) return notOffered({ reason: "content-model", detail });
  }

  const ends: StructureMoveEndsV1 = {
    source: sourceFacts,
    destination,
    placement: !sameParent && landing.inside ? "inside" : "beside",
  };
  const covered = structureMoveDefinitionModeCoversV1(input.mode, ends);
  if (!covered && structureMoveNeedsModeV1(ends)) return { kind: "needs-mode", ends };
  const handle = (row: ProjectionStructureRowV1) => formatAuthoredSiteHandle(row.site.address);
  const placement = landing.placement;
  return {
    kind: "move",
    operation: {
      kind: "jsx.move",
      target: handle(source),
      parent: handle(into),
      placement:
        "sibling" in placement
          ? { kind: placement.kind, sibling: handle(placement.sibling) }
          : { kind: placement.kind },
      ...(covered ? { scope: "all" as const } : {}),
    },
    notice: sameParent ? "keeps-state" : "starts-fresh",
    place: { row: scopeRow.key, placement: ends.placement },
  };
}

/** What the view says beside a move that is not offered. */
export function structureMoveRefusalTextV1(refusal: StructureMoveRefusalV1): string {
  switch (refusal.reason) {
    case "basis-differs":
      return "Its output on the page is from another revision; reload the page to move it.";
    case "stale-row":
      return "The structure changed; select the element again.";
    case "fragment":
      return "A fragment is not moved, and nothing moves into one.";
    case "fragment-parent":
      return "Its parent is a fragment, whose place the editor cannot read, so it does not move out of it.";
    case "root":
      return "It is the element its component returns, so it has no parent to move in.";
    case "not-direct":
      return "It is written inside an expression, a branch or a callback, not directly in its parent.";
    case "first":
      return "No element comes before it in its parent.";
    case "last":
      return "No element comes after it in its parent.";
    case "parent-not-direct":
      return "Its parent is its component's returned root, or is not written directly in an element, so nothing goes beside it.";
    case "sibling-not-direct":
      return "That element is written inside an expression, a branch or a callback, so nothing goes beside it.";
    case "self":
      return "An element cannot move into or beside itself or an element inside it.";
    case "recursive":
      return "That place is written in a component this element renders, so the component would render itself.";
    case "control-flow":
      return "What is written inside a control-flow element is not an element's content.";
    case "component":
      return "What is written inside this component is not an element's content the editor can place.";
    case "holder-other":
      return "That element is no child of an element, so nothing goes beside it.";
    case "instance":
      return `A template instance owns it (${refusal.instances.join(", ")}); its slot form changes it.`;
    case "unwritable":
      return "The project may not write that module.";
    case "facts-failed":
      return `Its facts could not be read: ${refusal.message}`;
    case "content-model":
      return `HTML does not allow it there: ${refusal.detail}.`;
  }
}
