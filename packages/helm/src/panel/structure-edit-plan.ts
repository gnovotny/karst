/**
 * The inspector's edit planner: an intent on the selected element, or on the template instance or
 * assembly that owns it, as the `application_write` entries one gesture saves against the basis
 * the facts were read at. Pure: the element facts, the catalog reads and the definition's
 * reference read are inputs, so every decision runs on fakes. Sending and the gesture's lifetime
 * belong to the inspector session.
 *
 * Element intents. A literal attribute, a class string or a component use's literal prop lowers to
 * `jsx.property.set` with the literal printed as source; a removal to `jsx.property.remove`; text
 * to `jsx.content.set`. The entries of one gesture name one element, by its handle (the write
 * route takes element targets only as handle strings), and carry one `scope`, so the write groups
 * them into one element edit. An `expression` attribute is replaced only by its own labelled
 * intent; on an element with a spread, any property change asks first, since the spread may supply
 * or override the name. An unwritable module, an instance's element or reference (KST_EDIT_INSIDE_TEMPLATE_INSTANCE for node
 * edits), and an element whose render scope is not `once` outside definition mode are disabled
 * with the reason.
 *
 * Definition mode (D16). Render scope `once` needs no mode. `repeated` or `unknown` keeps the
 * controls disabled until the person takes "Edit definition"; the mode then covers the element's
 * owning definition (the module-level declaration its address's container names), and every node
 * entry inside it carries `scope: "all"` (KST_EDIT_SCOPE_AMBIGUOUS). Its label comes from static facts: the
 * definition's JSX uses from the reference read (`{node, references: true}` on the definition's
 * `decl:` node), with no count when the read proves none (the entry, a route component), "every
 * item" for a loop, "unknown" when the scope is unproven. The mode keeps the label it was taken
 * with, which its banner shows. Selecting outside the definition, or leaving, ends the mode. A palette insertion takes the same gate at the place the inserted
 * element renders. A move's mode (D21) names both ends' definitions and covers that ordered pair
 * only (`structure-move-plan.ts`).
 *
 * Slot intents. An instance's slots change through `instance.update {id, changes: {fills}}`: a
 * root slot is written alone; a slot inside a child restates its whole root slot from the
 * instance read's recorded fills, every child keeping its recorded key. A child list grows only by `append`, alone in its update. A reorder moves one
 * keyed child up or down and restates the list's root slot with every child in the new order, also
 * alone; each child keeps its key and stays in the list, so its members pair across the save and
 * usually keep their state. An assembly part's
 * fills are a separate, labelled override. An assembly's parameters lower to `assembly.update
 * {id, changes: {params}}`.
 *
 * Only types come from the projection contract (as `projection-model.ts`): its runtime holds the
 * request owners, which the browser does not need.
 */
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import type {
  ApplicationGraphV1,
  ApplicationNodeIdV1,
  ApplicationReferencesV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogAssemblyV1,
  SourceTargetCatalogInstanceReadV1,
  SourceTargetTemplateFillsV1,
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateRefV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import type {
  ApplicationElementFactsV1,
  ApplicationProjectionWriteOperationV1,
} from "../projection-protocol";

// ---------------------------------------------------------------------------------------------
// Plans

/** Why a gesture cannot be saved as given. Nothing is sent. */
type StructureEditDisabledV1 =
  /** The project may not write the element's module (`writable: false`). */
  | { readonly reason: "unwritable" }
  /** The element belongs to template instances (`mount`, then `instance`): their slot forms change it. */
  | { readonly reason: "instance"; readonly instances: readonly string[] }
  /** The element is not proven to render once and no definition mode covers it. */
  | { readonly reason: "definition-mode"; readonly definition: StructureDefinitionV1 }
  /** The attribute's value is an expression: only the labelled replacement changes it. */
  | { readonly reason: "expression"; readonly name: string }
  /** The labelled replacement names an attribute whose value is not an expression. */
  | { readonly reason: "not-expression"; readonly name: string }
  /** A removal of an attribute the element does not have. */
  | { readonly reason: "absent"; readonly name: string }
  /** The element's content is not one text (`other`). */
  | { readonly reason: "content" }
  /** A number that prints as no literal (NaN, an infinity). */
  | { readonly reason: "literal"; readonly name: string }
  /** One gesture names one attribute, or the content, twice. */
  | { readonly reason: "duplicate"; readonly name: string }
  | { readonly reason: "empty" }
  /** The instance is a part of an assembly: its parameters, or the labelled part override, change it. */
  | { readonly reason: "assembly-part"; readonly assembly: string; readonly part: string }
  /** The recorded fills hold no child on the way to the slot, or no child list at a reordered slot. */
  | { readonly reason: "slot-missing"; readonly slot: string }
  /**
   * The slot's root holds a recorded value a request cannot restate (an expression recorded without
   * its source); `key`, the child of a reordered list that holds it; `list`, a reordered list inside
   * the root slot `slot`.
   */
  | {
      readonly reason: "unrestatable";
      readonly slot: string;
      readonly key?: string;
      readonly list?: string;
    }
  /** A child template or list is not set as a value: a list grows by `append`. */
  | { readonly reason: "child-value"; readonly slot: string }
  /** `append` is its update's only change. */
  | { readonly reason: "append-alone" }
  /** `append` names its list's holder by template, and the record holds `nodes` of `item` (KST_APPEND_TARGET_NOT_UNIQUE). */
  | {
      readonly reason: "append-several";
      readonly slot: string;
      readonly item: string;
      readonly nodes: number;
    }
  /** A reorder is its update's only change. */
  | { readonly reason: "reorder-alone" }
  /** The reordered list has no child with this key. */
  | { readonly reason: "child-missing"; readonly slot: string; readonly key: string }
  /** The child is already first (`up`) or last (`down`). */
  | {
      readonly reason: "list-end";
      readonly slot: string;
      readonly key: string;
      readonly direction: "up" | "down";
    };

/**
 * A planned gesture. `write`: the entries and the basis they are planned against; the session adds
 * the gesture's `requestId`. `ask`: a spread may supply or override `names`; plan again with
 * `spreadConfirmed` once the person agrees. `disabled`: why nothing can be sent.
 */
export type StructureEditPlanV1 =
  | {
      readonly kind: "write";
      readonly basis: SourceTargetBasisV1;
      readonly operations: readonly ApplicationProjectionWriteOperationV1[];
    }
  | { readonly kind: "ask"; readonly reason: "spread"; readonly names: readonly string[] }
  | ({ readonly kind: "disabled" } & StructureEditDisabledV1);

type DisabledPlan = Extract<StructureEditPlanV1, { readonly kind: "disabled" }>;
const disabled = (why: StructureEditDisabledV1): DisabledPlan => ({ kind: "disabled", ...why });

// ---------------------------------------------------------------------------------------------
// Definition mode

/** A definition: a module-level declaration (`name`), or a module's top-level code (no `name`). */
export interface StructureDefinitionV1 {
  readonly path: string;
  readonly name?: string;
}

/** The person's consent to edit one definition everywhere it renders. */
export interface StructureDefinitionModeV1 {
  readonly definition: StructureDefinitionV1;
  /** The label of the control the person took it from; the banner describes that mode. */
  readonly label?: string;
}

/**
 * The definition that owns an element site: the module-level declaration its container names (a
 * component-scoped declaration's component), or its module. Roster-independent, so the mode
 * survives a save that rebases the selection.
 */
export function structureDefinitionOfV1(address: AuthoredSiteAddress): StructureDefinitionV1 {
  const container = address.ref.container;
  if (container.kind === "module") return { path: container.modulePath };
  const declaration = container.declaration;
  return {
    path: declaration.modulePath,
    name: declaration.scope === "module" ? declaration.localName : declaration.componentName,
  };
}

const sameDefinition = (left: StructureDefinitionV1, right: StructureDefinitionV1): boolean =>
  left.path === right.path && left.name === right.name;

/** Whether `mode` covers the element at `address`. */
export function structureDefinitionModeCoversV1(
  mode: StructureDefinitionModeV1 | undefined,
  address: AuthoredSiteAddress,
): boolean {
  return mode !== undefined && sameDefinition(mode.definition, structureDefinitionOfV1(address));
}

/** The mode "Edit definition" enters for the selected element, with the label it was taken from. */
export function enterStructureDefinitionModeV1(
  facts: ApplicationElementFactsV1,
  label?: StructureDefinitionLabelV1,
): StructureDefinitionModeV1 {
  const definition = structureDefinitionOfV1(facts.address);
  return label !== undefined && sameDefinition(label.definition, definition)
    ? { definition, label: label.text }
    : { definition };
}

/**
 * The banner while `mode` is on: the mode as taken (its label), never a label recomputed from a
 * later selection inside the same definition.
 */
export function structureDefinitionBannerTextV1(mode: StructureDefinitionModeV1): string {
  const taken =
    mode.label?.replace(/^Edit definition: /u, "") ?? mode.definition.name ?? mode.definition.path;
  return `Editing the definition: every place it renders changes. ${taken}`;
}

/**
 * The mode after the selection changed to `address`, or was cleared (`undefined`): kept while the
 * selection stays inside the definition, ended otherwise.
 */
export function structureDefinitionModeAfterV1(
  mode: StructureDefinitionModeV1 | undefined,
  address: AuthoredSiteAddress | undefined,
): StructureDefinitionModeV1 | undefined {
  return address !== undefined && structureDefinitionModeCoversV1(mode, address) ? mode : undefined;
}

/**
 * The `decl:` node whose reference read gives the definition's JSX uses, through the graph's module
 * stems; undefined for a module's top-level code or a module the graph does not list.
 */
export function structureDefinitionNodeV1(
  graph: Pick<ApplicationGraphV1, "modules">,
  definition: StructureDefinitionV1,
): ApplicationNodeIdV1 | undefined {
  if (definition.name === undefined) return undefined;
  const stem = Object.entries(graph.modules).find(([, path]) => path === definition.path)?.[0];
  return stem === undefined ? undefined : `decl:${stem}#${definition.name}`;
}

/** One JSX use of a definition, as the reference read lists it. */
interface StructureDefinitionUseV1 {
  readonly path: string;
  readonly line: number;
  readonly text: string;
  readonly owner?: string;
}

/**
 * A definition's JSX uses. `complete`: the read listed every proven site and found no unproven one,
 * so `uses` are all of them; otherwise there may be more.
 */
export interface StructureDefinitionUsesV1 {
  readonly uses: readonly StructureDefinitionUseV1[];
  readonly complete: boolean;
}

/** The JSX uses a definition's reference read (`{node, references: true}`) lists. */
export function structureDefinitionUsesV1(
  references: ApplicationReferencesV1,
): StructureDefinitionUsesV1 {
  const uses = references.proven.modules.flatMap((module) =>
    module.sites
      .filter((site) => site.kind === "jsx")
      .map((site) => ({
        path: module.path,
        line: site.line,
        text: site.text,
        ...(site.owner === undefined ? {} : { owner: site.owner }),
      })),
  );
  return { uses, complete: references.proven.omitted === 0 && references.unproven.count === 0 };
}

/**
 * What "Edit definition" changes, from static facts. `places`: `uses`, the definition's JSX uses;
 * `every-item`, also every item of a loop; `unknown`, the render scope is unproven; `inside`, the
 * element renders once but is a component, which decides how often an insertion inside renders.
 * `uses` is absent until the reference read answers. `text` is the control's label.
 */
export interface StructureDefinitionLabelV1 {
  readonly definition: StructureDefinitionV1;
  readonly places: "uses" | "every-item" | "unknown" | "inside";
  readonly uses?: StructureDefinitionUsesV1;
  readonly text: string;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Where a definition not proven to render once renders, as label parts after its name. */
function repeatedPlaces(
  scope: Exclude<ApplicationElementFactsV1["renderScope"], { readonly scope: "once" }>,
  uses: StructureDefinitionUsesV1 | undefined,
): { readonly places: "uses" | "every-item" | "unknown"; readonly parts: readonly string[] } {
  const places =
    scope.scope === "unknown"
      ? "unknown"
      : scope.scope === "repeated" && scope.reason === "loop"
        ? "every-item"
        : "uses";
  const parts: string[] = [];
  if (places === "unknown") parts.push("unknown");
  else {
    const count = uses?.uses.length ?? 0;
    // A complete read with no JSX use (the entry, a route component) gets no count: "0 uses" reads
    // as if nothing rendered it.
    if (uses === undefined) parts.push("uses unknown");
    else if (!uses.complete) parts.push(`at least ${plural(count, "use")}`);
    else if (count > 0) parts.push(plural(count, "use"));
    // Repeated with at most one JSX use: a route row, or a definition on the way to it, renders it again.
    if (places === "uses" && uses?.complete === true && count <= 1)
      parts.push("rendered more than once");
    if (places === "every-item") parts.push("every item");
  }
  return { places, parts };
}

/** The label of the definition mode `facts` needs; `uses` from {@link structureDefinitionUsesV1}. */
export function structureDefinitionLabelV1(
  facts: ApplicationElementFactsV1,
  uses?: StructureDefinitionUsesV1,
): StructureDefinitionLabelV1 {
  const definition = structureDefinitionOfV1(facts.address);
  const name = definition.name ?? definition.path;
  const scope = facts.renderScope;
  if (scope.scope === "once") {
    return {
      definition,
      places: "inside",
      text: `Edit definition: ${name}, inside <${facts.tag.tag}>, which decides how often what it is handed renders`,
    };
  }
  const { places, parts } = repeatedPlaces(scope, uses);
  const listed =
    uses === undefined || uses.uses.length === 0
      ? ""
      : `: ${uses.uses.map((use) => `${use.owner === undefined ? "" : `${use.owner} `}(${use.path}:${use.line})`).join(", ")}`;
  return {
    definition,
    places,
    ...(uses === undefined ? {} : { uses }),
    text: `Edit definition: ${[name, ...parts].join(", ")}${listed}`,
  };
}

/**
 * Whether the controls of an element are open, and with which `scope`. Disabled when its module is
 * unwritable, when template instances own it (their slot forms change it), or when it is not
 * proven to render once and no definition mode covers it. Under a covering mode the entries carry
 * `scope: "all"`.
 */
export type StructureEditGateV1 =
  | { readonly kind: "open"; readonly scope?: "all" }
  | ({ readonly kind: "disabled" } & StructureEditDisabledV1);

export function structureElementGateV1(
  facts: ApplicationElementFactsV1,
  mode: StructureDefinitionModeV1 | undefined,
): StructureEditGateV1 {
  if (!facts.writable) return { kind: "disabled", reason: "unwritable" };
  const instances = [
    ...new Set([facts.mount, facts.instance].filter((id): id is string => id !== undefined)),
  ];
  if (instances.length > 0) return { kind: "disabled", reason: "instance", instances };
  return structurePlaceGateV1(facts, mode);
}

/**
 * The definition-mode gate alone, at the place `facts` renders. An owning instance's slot and
 * assembly parameter edits take it too: the element they change renders there (the entries carry
 * no `scope`; the mode is the person's consent).
 */
export function structurePlaceGateV1(
  facts: ApplicationElementFactsV1,
  mode: StructureDefinitionModeV1 | undefined,
): StructureEditGateV1 {
  if (structureDefinitionModeCoversV1(mode, facts.address)) return { kind: "open", scope: "all" };
  if (facts.renderScope.scope === "once") return { kind: "open" };
  return {
    kind: "disabled",
    reason: "definition-mode",
    definition: structureDefinitionOfV1(facts.address),
  };
}

/**
 * Whether a palette insertion at the selected element needs definition mode first: the inserted
 * element renders wherever its new parent's content does. Beside the selected element that is
 * where the element renders; inside it, the same for an intrinsic element, but a component decides
 * how often it renders what it is handed, which these facts do not prove, so inside any other tag
 * the place is unproven. A covering mode lifts it.
 */
export function structureInsertionNeedsModeV1(
  selected: ApplicationElementFactsV1,
  placement: "inside" | "beside",
  mode: StructureDefinitionModeV1 | undefined,
): boolean {
  if (structureDefinitionModeCoversV1(mode, selected.address)) return false;
  return (
    selected.renderScope.scope !== "once" ||
    (placement === "inside" && selected.tag.kind !== "intrinsic")
  );
}

// ---------------------------------------------------------------------------------------------
// Definition mode for a move

/**
 * A move's two ends (D21): the moved element, and the element whose render scope decides where it
 * renders after the move: the destination it goes into (`inside`), or the element it lands beside
 * (`beside`: a sibling, the parent `out` leaves, or for a move within one parent the moved element
 * itself), as the palette's inside-versus-beside rule.
 */
export interface StructureMoveEndsV1 {
  readonly source: ApplicationElementFactsV1;
  readonly destination: ApplicationElementFactsV1;
  readonly placement: "inside" | "beside";
}

/**
 * The person's consent to move between two definitions everywhere they render, as one ordered
 * pair of ends, each a definition and the scope its label names (`once`, `inside <Alert>`, `uses`,
 * `every-item`, `unknown`; {@link structureMoveEndScopeV1}): another pair, the reverse or another
 * scope of the same definitions included, asks again. Use counts are not compared: a reference
 * read that finds another use does not end the consent. `label` is the control's text as taken,
 * `taken` its ends (`App, once -> Card, 2 uses`).
 */
export interface StructureMoveDefinitionModeV1 {
  readonly source: StructureDefinitionV1;
  readonly destination: StructureDefinitionV1;
  readonly sourceScope: string;
  readonly destinationScope: string;
  readonly label?: string;
  readonly taken?: string;
}

/** The definitions a move mode spans, as taken; from its ends when taken without a label. */
export function structureMoveModeTakenTextV1(mode: StructureMoveDefinitionModeV1): string {
  const end = (definition: StructureDefinitionV1, scope: string) =>
    `${definition.name ?? definition.path}, ${scope}`;
  return (
    mode.taken ??
    `${end(mode.source, mode.sourceScope)} -> ${end(mode.destination, mode.destinationScope)}`
  );
}

/**
 * Where one end of a move renders, as its label names it without use counts: `once`,
 * `inside <Tag>` for the inside of a component (which decides how often it renders what it is
 * handed), or the repeated places (`uses`, `every-item`, `unknown`).
 */
function structureMoveEndScopeV1(facts: ApplicationElementFactsV1, inside: boolean): string {
  const scope = facts.renderScope;
  if (scope.scope !== "once") return repeatedPlaces(scope, undefined).places;
  return inside && facts.tag.kind !== "intrinsic" ? `inside <${facts.tag.tag}>` : "once";
}

/** Whether `mode` consents to moving the source of `ends`, wherever it was taken for. */
export function structureMoveModeSourceV1(
  mode: StructureMoveDefinitionModeV1 | undefined,
  ends: StructureMoveEndsV1,
): boolean {
  const at = moveModeEnds(ends);
  return (
    mode !== undefined &&
    sameDefinition(mode.source, at.source) &&
    mode.sourceScope === at.sourceScope
  );
}

/** Each end of `ends` as a move mode covers it. */
function moveModeEnds(ends: StructureMoveEndsV1) {
  return {
    source: structureDefinitionOfV1(ends.source.address),
    destination: structureDefinitionOfV1(ends.destination.address),
    sourceScope: structureMoveEndScopeV1(ends.source, false),
    destinationScope: structureMoveEndScopeV1(ends.destination, ends.placement === "inside"),
  };
}

const sameMoveEnds = (
  left: ReturnType<typeof moveModeEnds>,
  right: ReturnType<typeof moveModeEnds>,
): boolean =>
  sameDefinition(left.source, right.source) &&
  sameDefinition(left.destination, right.destination) &&
  left.sourceScope === right.sourceScope &&
  left.destinationScope === right.destinationScope;

/**
 * Whether a move needs definition mode first: the moved element is not proven to render once, or
 * the place it lands is not ({@link structureInsertionNeedsModeV1}).
 */
export function structureMoveNeedsModeV1(ends: StructureMoveEndsV1): boolean {
  return (
    ends.source.renderScope.scope !== "once" ||
    structureInsertionNeedsModeV1(ends.destination, ends.placement, undefined)
  );
}

/** Whether `mode` covers the pair of ends (definition and scope) a move with `ends` joins. */
export function structureMoveDefinitionModeCoversV1(
  mode: StructureMoveDefinitionModeV1 | undefined,
  ends: StructureMoveEndsV1,
): boolean {
  return mode !== undefined && sameMoveEnds(mode, moveModeEnds(ends));
}

/**
 * What "Edit definitions" for a move changes: both ends' definitions and scopes; `text` is the
 * control's label.
 */
export interface StructureMoveDefinitionLabelV1 {
  readonly source: StructureDefinitionV1;
  readonly destination: StructureDefinitionV1;
  readonly sourceScope: string;
  readonly destinationScope: string;
  readonly text: string;
  /** The text after "Edit definition(s): ", its ends. */
  readonly taken: string;
}

/** One end of a move label: its definition and where it renders (`App, once`, `Card, 2 uses`). */
function moveEndText(
  facts: ApplicationElementFactsV1,
  inside: boolean,
  uses: StructureDefinitionUsesV1 | undefined,
): string {
  const definition = structureDefinitionOfV1(facts.address);
  const name = definition.name ?? definition.path;
  const scope = facts.renderScope;
  if (scope.scope !== "once") return [name, ...repeatedPlaces(scope, uses).parts].join(", ");
  return inside && facts.tag.kind !== "intrinsic"
    ? `${name}, inside <${facts.tag.tag}>`
    : `${name}, once`;
}

/**
 * The label of the definition mode a move needs, from static facts as the element label: each
 * end's definition with its JSX uses (`uses` from {@link structureDefinitionUsesV1} of each
 * definition's reference read), "every item" for a loop, "unknown" when unproven. Two ends of one
 * definition and scope (a move within `Row`) name it once: `Edit definition: Row, 2 uses`.
 */
export function structureMoveDefinitionLabelV1(
  ends: StructureMoveEndsV1,
  uses: {
    readonly source?: StructureDefinitionUsesV1;
    readonly destination?: StructureDefinitionUsesV1;
  } = {},
): StructureMoveDefinitionLabelV1 {
  const at = moveModeEnds(ends);
  const source = moveEndText(ends.source, false, uses.source);
  const one = sameDefinition(at.source, at.destination) && at.sourceScope === at.destinationScope;
  const destination = moveEndText(ends.destination, ends.placement === "inside", uses.destination);
  const taken = one ? source : `${source} -> ${destination}`;
  return { ...at, text: `Edit definition${one ? "" : "s"}: ${taken}`, taken };
}

/** The mode "Edit definitions" enters for a move, with the label it was taken from. */
export function enterStructureMoveDefinitionModeV1(
  ends: StructureMoveEndsV1,
  label?: StructureMoveDefinitionLabelV1,
): StructureMoveDefinitionModeV1 {
  const at = moveModeEnds(ends);
  return label !== undefined && sameMoveEnds(label, at)
    ? { ...at, label: label.text, taken: label.taken }
    : at;
}

/**
 * A move mode after the selection changed to `address`: kept while the selection stays in either
 * of its definitions (a saved move selects the element in the destination's), ended otherwise.
 */
export function structureMoveDefinitionModeAfterV1(
  mode: StructureMoveDefinitionModeV1 | undefined,
  address: AuthoredSiteAddress,
): StructureMoveDefinitionModeV1 | undefined {
  if (mode === undefined) return undefined;
  const at = structureDefinitionOfV1(address);
  return sameDefinition(mode.source, at) || sameDefinition(mode.destination, at) ? mode : undefined;
}

// ---------------------------------------------------------------------------------------------
// Element intents

/** A literal the inspector writes. */
export type StructureLiteralV1 =
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "number"; readonly number: number }
  | { readonly kind: "boolean"; readonly boolean: boolean };

/**
 * One inspector intent on the selected element. `attribute.set` sets or adds a literal attribute,
 * a class string or a component use's literal prop; `attribute.replace-expression` is the labelled
 * action that replaces an expression attribute with a literal.
 */
export type StructureElementIntentV1 =
  | { readonly kind: "attribute.set"; readonly name: string; readonly value: StructureLiteralV1 }
  | {
      readonly kind: "attribute.replace-expression";
      readonly name: string;
      readonly value: StructureLiteralV1;
    }
  | { readonly kind: "attribute.remove"; readonly name: string }
  | { readonly kind: "content.set"; readonly text: string };

/**
 * A literal as TSX source: a string quoted and escaped as a JavaScript string literal, a number in
 * its shortest form (`-0` kept), a boolean as `true` or `false`. Undefined for a number no literal
 * spells (NaN, an infinity).
 */
export function structureLiteralSourceV1(value: StructureLiteralV1): string | undefined {
  switch (value.kind) {
    case "string":
      return JSON.stringify(value.text);
    case "number":
      return !Number.isFinite(value.number)
        ? undefined
        : Object.is(value.number, -0)
          ? "-0"
          : String(value.number);
    case "boolean":
      return value.boolean ? "true" : "false";
  }
}

/**
 * Plan one gesture's intents on the selected element, at `basis` (the element reply's). The gate
 * decides first ({@link structureElementGateV1}); then each intent: an expression attribute only
 * through `attribute.replace-expression`, a removal only of a present attribute, text only into
 * `none` or `text` content. On an element with a spread, any attribute intent asks first unless
 * `spreadConfirmed`.
 */
export function planStructureElementEditV1(input: {
  readonly basis: SourceTargetBasisV1;
  readonly facts: ApplicationElementFactsV1;
  readonly intents: readonly StructureElementIntentV1[];
  readonly mode?: StructureDefinitionModeV1;
  readonly spreadConfirmed?: boolean;
}): StructureEditPlanV1 {
  const { facts, intents } = input;
  if (intents.length === 0) return disabled({ reason: "empty" });
  const gate = structureElementGateV1(facts, input.mode);
  if (gate.kind === "disabled") return gate;
  const seen = new Set<string>();
  for (const intent of intents) {
    // Content has no attribute name; a space spells no JSX attribute.
    const name = intent.kind === "content.set" ? " content" : intent.name;
    if (seen.has(name))
      return disabled({
        reason: "duplicate",
        name: intent.kind === "content.set" ? "content" : name,
      });
    seen.add(name);
    if (intent.kind === "content.set") {
      if (facts.content.kind === "other") return disabled({ reason: "content" });
      continue;
    }
    const current = facts.attributes.find((attribute) => attribute.name === intent.name);
    if (intent.kind === "attribute.remove") {
      if (current === undefined) return disabled({ reason: "absent", name: intent.name });
      continue;
    }
    if (intent.kind === "attribute.set" && current?.value === "expression")
      return disabled({ reason: "expression", name: intent.name });
    if (intent.kind === "attribute.replace-expression" && current?.value !== "expression")
      return disabled({ reason: "not-expression", name: intent.name });
    if (structureLiteralSourceV1(intent.value) === undefined)
      return disabled({ reason: "literal", name: intent.name });
  }
  const names = intents.flatMap((intent) => (intent.kind === "content.set" ? [] : [intent.name]));
  if (facts.spread && names.length > 0 && input.spreadConfirmed !== true)
    return { kind: "ask", reason: "spread", names };
  const target = formatAuthoredSiteHandle(facts.address);
  const scope = gate.scope === undefined ? {} : { scope: gate.scope };
  const operations = intents.map((intent): ApplicationProjectionWriteOperationV1 => {
    switch (intent.kind) {
      case "attribute.set":
      case "attribute.replace-expression":
        return {
          kind: "jsx.property.set",
          target,
          name: intent.name,
          valueExpression: structureLiteralSourceV1(intent.value)!,
          ...scope,
        };
      case "attribute.remove":
        return { kind: "jsx.property.remove", target, name: intent.name, ...scope };
      case "content.set":
        return {
          kind: "jsx.content.set",
          target,
          content: { kind: "text", text: intent.text },
          ...scope,
        };
    }
  });
  return { kind: "write", basis: input.basis, operations };
}

// ---------------------------------------------------------------------------------------------
// Slot intents

/** A fill the slot form sets: any value but a child template or list. */
type StructureSlotValueV1 = Exclude<
  SourceTargetTemplateFillValueV1,
  { readonly kind: "child-template" | "child-list" }
>;

/**
 * One slot intent. `slot` is a slot id as the template read lists it under the instance's fills:
 * `<slot>` at the root, `<slot>/<child slot>` inside a child template, `<slot>[<item>]/<child slot>`
 * inside a child list's item. `slot.append` adds children after a child list's current ones;
 * `slot.reorder` moves the child list's child `key` one place up or down.
 */
export type StructureSlotIntentV1 =
  | { readonly kind: "slot.set"; readonly slot: string; readonly value: StructureSlotValueV1 }
  | {
      readonly kind: "slot.append";
      readonly slot: string;
      readonly children: readonly {
        readonly template: SourceTargetTemplateRefV1;
        readonly fills: SourceTargetTemplateFillsV1;
      }[];
    }
  | {
      readonly kind: "slot.reorder";
      readonly slot: string;
      readonly key: string;
      readonly direction: "up" | "down";
    };

type Json = TemplateLiteralJsonV1;
type JsonObject = { readonly [key: string]: Json };
const isObject = (value: Json | undefined): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const hasOnly = (value: JsonObject, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

/** A recorded catalog item (`library:<name>`, `project:<path>#<export>`) as a template reference. */
function templateOfItem(item: Json | undefined): SourceTargetTemplateRefV1 | undefined {
  if (typeof item !== "string") return undefined;
  if (item.startsWith("library:")) return { library: item.slice("library:".length) };
  const hash = item.lastIndexOf("#");
  return item.startsWith("project:") && hash > "project:".length
    ? { project: { path: item.slice("project:".length, hash), export: item.slice(hash + 1) } }
    : undefined;
}

type RequestChild = {
  readonly key?: string;
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetTemplateFillsV1;
};

/**
 * A recorded fill in request form: a child keeps its recorded key and names its template by its
 * recorded item, without the version pin. Undefined for a value a request cannot spell, such as an
 * expression recorded as NF without its source.
 */
function requestFill(value: Json | undefined): SourceTargetTemplateFillValueV1 | undefined {
  if (!isObject(value)) return undefined;
  switch (value.kind) {
    case "literal":
      return hasOnly(value, ["kind", "value"]) && Object.hasOwn(value, "value")
        ? { kind: "literal", value: value.value! }
        : undefined;
    case "field-path":
      return hasOnly(value, ["kind", "path", "binding"]) &&
        Array.isArray(value.path) &&
        value.path.every((step) => typeof step === "string") &&
        (value.binding === undefined || typeof value.binding === "string")
        ? {
            kind: "field-path",
            path: value.path as readonly string[],
            ...(value.binding === undefined ? {} : { binding: value.binding as string }),
          }
        : undefined;
    case "scope-binding":
      return hasOnly(value, ["kind", "name"]) && typeof value.name === "string"
        ? { kind: "scope-binding", name: value.name }
        : undefined;
    case "external-reference":
      return hasOnly(value, ["kind", "module", "export"]) &&
        typeof value.module === "string" &&
        typeof value.export === "string"
        ? { kind: "external-reference", module: value.module, export: value.export }
        : undefined;
    case "expression":
      return hasOnly(value, ["kind", "source"]) && typeof value.source === "string"
        ? { kind: "expression", source: value.source }
        : undefined;
    case "child-template": {
      const row = requestChild(value);
      return row === undefined ? undefined : { kind: "child-template", ...row };
    }
    case "child-list": {
      if (!hasOnly(value, ["kind", "items"]) || !Array.isArray(value.items)) return undefined;
      const items = value.items.map(requestChild);
      return items.every((item) => item !== undefined)
        ? { kind: "child-list", items: items as RequestChild[] }
        : undefined;
    }
    default:
      return undefined;
  }
}
/** A recorded child in request form: its key, its template by recorded item, its fills restated. */
function requestChild(row: Json): RequestChild | undefined {
  if (
    !isObject(row) ||
    !hasOnly(row, ["kind", "key", "item", "version", "fills"]) ||
    typeof row.key !== "string" ||
    !isObject(row.fills)
  )
    return undefined;
  const template = templateOfItem(row.item);
  const fills = requestFills(row.fills);
  return template === undefined || fills === undefined
    ? undefined
    : { key: row.key, template, fills };
}
function requestFills(fills: JsonObject): SourceTargetTemplateFillsV1 | undefined {
  const out: Record<string, SourceTargetTemplateFillValueV1> = {};
  for (const [slot, value] of Object.entries(fills)) {
    const fill = requestFill(value);
    if (fill === undefined) return undefined;
    out[slot] = fill;
  }
  return out;
}

/** A slot id's steps: the children on the way (`name`, or `name` and an item index) and the slot. */
function slotSteps(slot: string):
  | {
      readonly path: readonly { readonly name: string; readonly item?: number }[];
      readonly slot: string;
    }
  | undefined {
  const steps = slot.split("/");
  const last = steps.pop()!;
  const path: { name: string; item?: number }[] = [];
  for (const step of steps) {
    const listed = /^([^[\]]+)\[(0|[1-9]\d*)\]$/u.exec(step);
    if (listed !== null) path.push({ name: listed[1]!, item: Number(listed[2]) });
    else if (/^[^[\]]+$/u.test(step)) path.push({ name: step });
    else return undefined;
  }
  return last === "" || /[[\]]/u.test(last) ? undefined : { path, slot: last };
}

/** `fills` with `value` at the slot inside the children `path` names; undefined when one is absent. */
function withSlot(
  fills: SourceTargetTemplateFillsV1,
  path: readonly { readonly name: string; readonly item?: number }[],
  slot: string,
  value: SourceTargetTemplateFillValueV1,
): SourceTargetTemplateFillsV1 | undefined {
  const [step, ...rest] = path;
  if (step === undefined) return { ...fills, [slot]: value };
  const at = fills[step.name];
  if (step.item === undefined) {
    if (at?.kind !== "child-template") return undefined;
    const inner = withSlot(at.fills, rest, slot, value);
    return inner === undefined ? undefined : { ...fills, [step.name]: { ...at, fills: inner } };
  }
  const item = at?.kind === "child-list" ? at.items[step.item] : undefined;
  if (at?.kind !== "child-list" || item === undefined) return undefined;
  const inner = withSlot(item.fills, rest, slot, value);
  return inner === undefined
    ? undefined
    : {
        ...fills,
        [step.name]: {
          ...at,
          items: at.items.map((row, index) =>
            index === step.item ? { ...row, fills: inner } : row,
          ),
        },
      };
}

/** The recorded child the `path` names (its item and fills), or the instance's at the root. */
function recordedChildAt(
  record: SourceTargetCatalogInstanceReadV1["record"],
  path: readonly { readonly name: string; readonly item?: number }[],
): { readonly item: Json | undefined; readonly fills: Json | undefined } | undefined {
  let item: Json | undefined = record.item;
  let fills: Json | undefined = record.fills as Json;
  for (const step of path) {
    const at: Json | undefined = isObject(fills) ? fills[step.name] : undefined;
    const row: Json | undefined = !isObject(at)
      ? undefined
      : step.item === undefined
        ? at.kind === "child-template"
          ? at
          : undefined
        : at.kind === "child-list" && Array.isArray(at.items)
          ? at.items[step.item]
          : undefined;
    if (!isObject(row)) return undefined;
    item = row.item;
    fills = row.fills;
  }
  return { item, fills };
}

/** The template of the child the `path` names in recorded `fills`, or of the instance at the root. */
function templateAt(
  record: SourceTargetCatalogInstanceReadV1["record"],
  path: readonly { readonly name: string; readonly item?: number }[],
): SourceTargetTemplateRefV1 | undefined {
  return templateOfItem(recordedChildAt(record, path)?.item);
}

/** A child of a child-list slot as the slot form lists it: up and down are offered by position. */
interface StructureListChildV1 {
  /** Its child key; empty when the record holds none. */
  readonly key: string;
  /** Its recorded catalog item (`library:<name>`, `project:<path>#<export>`). */
  readonly item: string;
  readonly up: boolean;
  readonly down: boolean;
}

/** A child-list slot's children in order; `disabled`: why none of them moves, with up and down off. */
export interface StructureChildListV1 {
  readonly children: readonly StructureListChildV1[];
  readonly disabled?: Extract<StructureEditPlanV1, { readonly kind: "disabled" }>;
}

type ChildList =
  | {
      readonly ok: false;
      readonly children: readonly StructureListChildV1[];
      readonly why: StructureEditDisabledV1;
    }
  | {
      readonly ok: true;
      readonly children: readonly StructureListChildV1[];
      readonly items: readonly RequestChild[];
      /** The update's fills with the list replaced by `items`: its root slot restated. */
      readonly fills: (items: readonly RequestChild[]) => SourceTargetTemplateFillsV1 | undefined;
    };

/**
 * The recorded child list at slot id `slot`, and its root slot restated from the record. Not
 * reorderable when a child, or another fill of the root slot, cannot be restated: the update
 * replaces the whole root slot.
 */
function childListAt(record: SourceTargetCatalogInstanceReadV1["record"], slot: string): ChildList {
  const steps = slotSteps(slot);
  const holder = steps === undefined ? undefined : recordedChildAt(record, steps.path);
  const list =
    steps !== undefined && isObject(holder?.fills) ? holder.fills[steps.slot] : undefined;
  if (
    steps === undefined ||
    !isObject(list) ||
    list.kind !== "child-list" ||
    !Array.isArray(list.items)
  )
    return { ok: false, children: [], why: { reason: "slot-missing", slot } };
  const rows = list.items;
  const children = rows.map((row, index) => ({
    key: isObject(row) && typeof row.key === "string" ? row.key : "",
    item: isObject(row) && typeof row.item === "string" ? row.item : "",
    up: index > 0,
    down: index < rows.length - 1,
  }));
  const restatedRows = rows.map(requestChild);
  const bad = restatedRows.indexOf(undefined);
  if (bad >= 0) {
    const key = children[bad]!.key;
    return {
      ok: false,
      children,
      why: { reason: "unrestatable", slot, ...(key === "" ? {} : { key }) },
    };
  }
  const items = restatedRows as RequestChild[];
  const root = steps.path[0]?.name;
  if (root === undefined)
    return {
      ok: true,
      children,
      items,
      fills: (order) => ({ [steps.slot]: { kind: "child-list", items: order } }),
    };
  const restated = requestFill((record.fills as JsonObject)[root]);
  if (restated === undefined)
    return { ok: false, children, why: { reason: "unrestatable", slot: root, list: slot } };
  return {
    ok: true,
    children,
    items,
    fills: (order) =>
      withSlot({ [root]: restated }, steps.path, steps.slot, { kind: "child-list", items: order }),
  };
}

/**
 * A child-list slot of an instance as the slot form lists it, with what a reorder offers: gated as
 * every slot edit (definition mode, an assembly part without `override`), then by the list itself.
 */
export function structureChildListV1(input: {
  readonly facts: ApplicationElementFactsV1;
  readonly mode?: StructureDefinitionModeV1 | undefined;
  readonly instance: SourceTargetCatalogInstanceReadV1;
  readonly slot: string;
  readonly override?: boolean;
}): StructureChildListV1 {
  const list = childListAt(input.instance.record, input.slot);
  const why = slotEditGate(input) ?? (list.ok ? undefined : disabled(list.why));
  return why === undefined
    ? { children: list.children }
    : {
        children: list.children.map((child) => ({ ...child, up: false, down: false })),
        disabled: why,
      };
}

/** How many nodes of catalog item `of` a recorded node (`item`, `fills`) and its children hold. */
function recordedNodes(item: Json | undefined, fills: Json | undefined, of: Json): number {
  let nodes = item === of ? 1 : 0;
  if (!isObject(fills)) return nodes;
  for (const value of Object.values(fills)) {
    if (!isObject(value)) continue;
    const rows =
      value.kind === "child-template"
        ? [value]
        : value.kind === "child-list" && Array.isArray(value.items)
          ? value.items
          : [];
    for (const row of rows) if (isObject(row)) nodes += recordedNodes(row.item, row.fills, of);
  }
  return nodes;
}

/**
 * Why `slot.append` is not offered on the child-list slot `slot`, or undefined: the gate every slot
 * edit takes, then what stops the list's reorder, then the executor's target rule. An `append` names
 * its list's holder by template and needs one node of it (KST_APPEND_TARGET_NOT_UNIQUE `several`). A list not filled yet
 * has nothing to reorder and takes a first child.
 */
export function structureChildListAppendGateV1(input: {
  readonly facts: ApplicationElementFactsV1;
  readonly mode?: StructureDefinitionModeV1 | undefined;
  readonly instance: SourceTargetCatalogInstanceReadV1;
  readonly slot: string;
  readonly override?: boolean;
}): DisabledPlan | undefined {
  const gated = slotEditGate(input);
  if (gated !== undefined) return gated;
  const { record } = input.instance;
  const steps = slotSteps(input.slot);
  const holder = steps === undefined ? undefined : recordedChildAt(record, steps.path);
  if (steps === undefined || !isObject(holder?.fills) || typeof holder.item !== "string")
    return disabled({ reason: "slot-missing", slot: input.slot });
  if (Object.hasOwn(holder.fills, steps.slot)) {
    const list = childListAt(record, input.slot);
    if (!list.ok) return disabled(list.why);
  }
  const nodes = recordedNodes(record.item as Json, record.fills as Json, holder.item);
  return nodes > 1
    ? disabled({ reason: "append-several", slot: input.slot, item: holder.item, nodes })
    : undefined;
}

/** The gate every slot edit takes: definition mode at the owned element, then an assembly part's override. */
function slotEditGate(input: {
  readonly facts: ApplicationElementFactsV1;
  readonly mode?: StructureDefinitionModeV1 | undefined;
  readonly instance: SourceTargetCatalogInstanceReadV1;
  readonly override?: boolean;
}): DisabledPlan | undefined {
  const gate = structurePlaceGateV1(input.facts, input.mode);
  if (gate.kind === "disabled") return gate;
  const part = input.instance.assembly;
  return part !== undefined && input.override !== true
    ? disabled({ reason: "assembly-part", assembly: part.id, part: part.part })
    : undefined;
}

/**
 * The template read (`{kind: "read"}`) that lists an instance's slots under its recorded fills: the
 * record's item, and every root fill a request can restate (an unrestatable one is left out, so
 * slots after it read as waiting). Undefined when the item names no template.
 */
export function structureInstanceTemplateQueryV1(
  record: SourceTargetCatalogInstanceReadV1["record"],
):
  | {
      readonly kind: "read";
      readonly template: SourceTargetTemplateRefV1;
      readonly fills: SourceTargetTemplateFillsV1;
    }
  | undefined {
  const template = templateOfItem(record.item as Json);
  if (template === undefined) return undefined;
  const fills: Record<string, SourceTargetTemplateFillValueV1> = {};
  for (const [slot, value] of Object.entries(record.fills as JsonObject)) {
    const fill = requestFill(value);
    if (fill !== undefined) fills[slot] = fill;
  }
  return { kind: "read", template, fills };
}

/**
 * Plan one gesture's slot intents on a template instance, from its read (`{kind: "instance", id}`)
 * at `basis`: an element's owning instance (`instance`) or the instance it references (`mount`).
 * Sets lower to one `instance.update` whose `fills` hold each written root slot: a root slot alone,
 * a nested one by restating its root slot from the recorded fills with every child's key. An
 * `append` is the update's only change; so is a reorder, which restates the list's root slot with
 * every child in the new order and is offered as {@link structureChildListV1} lists it. An assembly
 * part changes only through the labelled part override (`override`), which records the change as
 * this part's alone.
 */
export function planStructureInstanceEditV1(input: {
  readonly basis: SourceTargetBasisV1;
  /** The selected element the instance owns: its render scope gates the edit. */
  readonly facts: ApplicationElementFactsV1;
  readonly mode?: StructureDefinitionModeV1;
  readonly instance: SourceTargetCatalogInstanceReadV1;
  readonly intents: readonly StructureSlotIntentV1[];
  readonly override?: boolean;
}): StructureEditPlanV1 {
  const { instance, intents } = input;
  const record = instance.record;
  if (intents.length === 0) return disabled({ reason: "empty" });
  const gated = slotEditGate(input);
  if (gated !== undefined) return gated;
  const update = (fills: SourceTargetTemplateFillsV1): StructureEditPlanV1 => ({
    kind: "write",
    basis: input.basis,
    operations: [
      {
        kind: "instance.update",
        id: record.id,
        changes: { fills, ...(instance.assembly !== undefined ? { override: true as const } : {}) },
      },
    ],
  });
  const reorder = intents.find((intent) => intent.kind === "slot.reorder");
  if (reorder !== undefined) {
    if (intents.length > 1) return disabled({ reason: "reorder-alone" });
    const list = childListAt(record, reorder.slot);
    if (!list.ok) return disabled(list.why);
    const { slot, key, direction } = reorder;
    const at = list.children.findIndex((child) => child.key === key);
    if (at < 0) return disabled({ reason: "child-missing", slot, key });
    if (!(direction === "up" ? list.children[at]!.up : list.children[at]!.down))
      return disabled({ reason: "list-end", slot, key, direction });
    const to = direction === "up" ? at - 1 : at + 1;
    const items = [...list.items];
    [items[at], items[to]] = [items[to]!, items[at]!];
    const fills = list.fills(items);
    return fills === undefined ? disabled({ reason: "slot-missing", slot }) : update(fills);
  }
  const appends = intents.filter((intent) => intent.kind === "slot.append");
  if (appends.length > 0) {
    if (intents.length > 1) return disabled({ reason: "append-alone" });
    const append = appends[0]!;
    const steps = slotSteps(append.slot);
    const template = steps === undefined ? undefined : templateAt(record, steps.path);
    if (steps === undefined || template === undefined)
      return disabled({ reason: "slot-missing", slot: append.slot });
    return {
      kind: "write",
      basis: input.basis,
      operations: [
        {
          kind: "instance.update",
          id: record.id,
          changes: { append: { template, slot: steps.slot, children: append.children } },
        },
      ],
    };
  }
  const recorded = record.fills as JsonObject;
  let fills: SourceTargetTemplateFillsV1 = {};
  const seen = new Set<string>();
  for (const intent of intents as readonly Extract<StructureSlotIntentV1, { kind: "slot.set" }>[]) {
    if (seen.has(intent.slot)) return disabled({ reason: "duplicate", name: intent.slot });
    seen.add(intent.slot);
    const value = intent.value as SourceTargetTemplateFillValueV1;
    if (value.kind === "child-template" || value.kind === "child-list")
      return disabled({ reason: "child-value", slot: intent.slot });
    const steps = slotSteps(intent.slot);
    if (steps === undefined) return disabled({ reason: "slot-missing", slot: intent.slot });
    const root = steps.path[0]?.name;
    if (root === undefined) {
      fills = { ...fills, [steps.slot]: value };
      continue;
    }
    // A nested slot restates its whole root slot: from an earlier intent's copy, else the record.
    if (fills[root] === undefined) {
      const restated = requestFill(recorded[root]);
      if (restated === undefined)
        return disabled(
          recorded[root] === undefined
            ? { reason: "slot-missing", slot: intent.slot }
            : { reason: "unrestatable", slot: root },
        );
      fills = { ...fills, [root]: restated };
    }
    const written = withSlot(fills, steps.path, steps.slot, value);
    if (written === undefined) return disabled({ reason: "slot-missing", slot: intent.slot });
    fills = written;
  }
  return update(fills);
}

/**
 * Plan an assembly's parameter changes (`params`, by name) from its read at `basis`: one
 * `assembly.update`, gated like a slot edit by the selected element's render scope.
 */
export function planStructureAssemblyEditV1(input: {
  readonly basis: SourceTargetBasisV1;
  readonly facts: ApplicationElementFactsV1;
  readonly mode?: StructureDefinitionModeV1;
  readonly assembly: SourceTargetCatalogAssemblyV1;
  readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
}): StructureEditPlanV1 {
  if (Object.keys(input.params).length === 0) return disabled({ reason: "empty" });
  const gate = structurePlaceGateV1(input.facts, input.mode);
  if (gate.kind === "disabled") return gate;
  return {
    kind: "write",
    basis: input.basis,
    operations: [
      { kind: "assembly.update", id: input.assembly.id, changes: { params: input.params } },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// What the inspector says and shows

/** Why an edit plan sent nothing, in one line; null for a write or an ask. */
export function structurePlanProblemTextV1(plan: StructureEditPlanV1): string | null {
  if (plan.kind !== "disabled") return null;
  switch (plan.reason) {
    case "unwritable":
      return "The project may not write this element's module.";
    case "instance":
      return `Template instance ${plan.instances.join(", ")} owns this element: change it through the slots below.`;
    case "definition-mode":
      return "This element renders in more than one place: take Edit definition first.";
    case "expression":
      return `${plan.name} is an expression: use its Replace action.`;
    case "not-expression":
      return `${plan.name} is not an expression.`;
    case "absent":
      return `${plan.name} is not set on this element.`;
    case "content":
      return "The content is not one text, so it is not edited here.";
    case "literal":
      return `${plan.name} takes no such number.`;
    case "duplicate":
      return `${plan.name} is changed twice in one edit.`;
    case "empty":
      return "Nothing to change.";
    case "assembly-part":
      return `This instance is part ${plan.part} of assembly ${plan.assembly}: change the assembly's parameters, or take Override this part.`;
    case "slot-missing":
      return `Slot ${plan.slot} is not filled.`;
    case "unrestatable":
      return plan.key !== undefined
        ? `Child ${plan.key} of slot ${plan.slot} holds a value that cannot be restated here, so the list is not changed here.`
        : plan.list !== undefined
          ? `Slot ${plan.slot} holds a value that cannot be restated here, so ${plan.list} is not changed here.`
          : `Slot ${plan.slot} holds a value that cannot be restated here.`;
    case "child-value":
      return `Slot ${plan.slot} takes children, not a value.`;
    case "append-alone":
      return "Adding children is its own edit.";
    case "append-several":
      return `The instance holds ${String(plan.nodes)} ${plan.item} nodes, so a child is not added to slot ${plan.slot} here.`;
    case "reorder-alone":
      return "Reordering children is its own edit.";
    case "child-missing":
      return `Slot ${plan.slot} has no child ${plan.key}.`;
    case "list-end":
      return `${plan.key} is already ${plan.direction === "up" ? "first" : "last"} in slot ${plan.slot}.`;
  }
}

/**
 * What the inspector shows of definition mode for `element`: the mode's bar while the mode covers
 * it, the button that takes it while the element is writable and not proven to render once, else
 * nothing (an insertion's need inside a component that renders once is the palette's).
 */
export function structureDefinitionShownV1(
  mode: StructureDefinitionModeV1 | undefined,
  element: ApplicationElementFactsV1,
): "bar" | "button" | null {
  if (structureDefinitionModeCoversV1(mode, element.address)) return "bar";
  return element.renderScope.scope !== "once" && element.writable ? "button" : null;
}

type ChildOfList = StructureChildListV1["children"][number];

/** Whether `child` moves `direction`: the move, or why not (`blocked`: the inspector's block, as text). */
export function structureChildMoveV1(
  list: StructureChildListV1,
  child: ChildOfList,
  direction: "up" | "down",
  blocked: string | null,
):
  | { readonly kind: "move"; readonly direction: "up" | "down" }
  | { readonly kind: "refuse"; readonly text: string } {
  if (blocked !== null) return { kind: "refuse", text: blocked };
  const why = list.disabled === undefined ? null : structurePlanProblemTextV1(list.disabled);
  if (why !== null) return { kind: "refuse", text: why };
  if (!child[direction])
    return {
      kind: "refuse",
      text: `${child.key} is already ${direction === "up" ? "first" : "last"}.`,
    };
  return { kind: "move", direction };
}

/**
 * A key on a child row: Alt+ArrowUp and Alt+ArrowDown on the row itself (`onRow`; not on a button
 * inside it) move the child, or say why it does not; null for any other key.
 */
export function structureChildKeyV1(input: {
  readonly key: string;
  readonly altKey: boolean;
  readonly onRow: boolean;
  readonly list: StructureChildListV1;
  readonly child: ChildOfList;
  readonly blocked: string | null;
}): ReturnType<typeof structureChildMoveV1> | null {
  const direction = input.key === "ArrowUp" ? "up" : input.key === "ArrowDown" ? "down" : null;
  if (!input.altKey || !input.onRow || direction === null) return null;
  return structureChildMoveV1(input.list, input.child, direction, input.blocked);
}

/** A reorder sent: the child, its place in the list before the save, and the gesture's field. */
export interface StructurePendingChildMoveV1 {
  readonly id: string;
  readonly slot: string;
  readonly key: string;
  readonly at: number;
  readonly field: string;
}

/**
 * A child row drawn while a reorder is pending: `focus` when it is the moved child read back at
 * another place; `drop` once the reorder's gesture is over without that (cancelled, or another
 * gesture began); else `wait`, as for any other row. `gesture` is the inspector's gesture now.
 */
export function structureChildSettleV1(
  pending: StructurePendingChildMoveV1 | null,
  row: {
    readonly id: string;
    readonly slot: string;
    readonly key: string;
    readonly index: number;
  },
  gesture: { readonly phase: "idle" } | { readonly gesture: { readonly field: string } },
): "focus" | "drop" | "wait" {
  if (
    pending === null ||
    pending.id !== row.id ||
    pending.slot !== row.slot ||
    pending.key !== row.key
  )
    return "wait";
  if (!("gesture" in gesture) || gesture.gesture.field !== pending.field) return "drop";
  return row.index !== pending.at ? "focus" : "wait";
}
