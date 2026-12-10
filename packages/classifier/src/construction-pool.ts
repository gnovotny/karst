// The construction pool: every construction the template
// catalog can build against this target, with the slots classifier chooses for it. Code enumerates and
// never decides what the request means; the classifier picks among these.
//
// A construction is a root template, once per value of its anchor slot. Root templates are those
// without a required scope-binding slot: a scope binding comes from a parent template, so a
// template that needs one (a row action needs `rowId`) is offered only as a child. The anchor is
// the root slot with finite candidates that other slots depend on (RecordList's `collection`):
// "a list of projects" and "a list of tasks" are distinct constructions, so a request may ask for
// both. A template without one is a single construction.
//
// Slot tables are read per upstream value, so each construction carries its dependent
// slots already resolved: column and sort fields per collection, a set-field value per field.
// Child-template slots offer every catalog template whose required slots can be filled there. A
// child's scope-binding slot is filled by the same-name binding of any ancestor (the library docs:
// "fill with the list's rowId binding"). A scalar accessor can instead bind an exact-typed
// existing accessor (RecordDetail's `id` uses
// Selection's `selectedId`). A slot written `() => unknown` (`anyAccessor`, Conditional's `when`)
// is a Choice over the visible value accessors.
// Selected list items are questioned in a later request. Deeper children are read only once
// selected, through the same catalog session, rather than recursively enumerating whole trees.
//
// A library blueprint over an existing collection is a construction per
// candidate of its first `collection` parameter, as a template is per anchor value; its slots are
// its other parameters, asked as Choices. A blueprint that creates its collection (one
// collection part fed by its `collection` and `fields` parameters, no component part) is one
// `newCollection` construction: the wave-6 collection questions give its name and fields, and its
// field parameters are asked over those fields; its slots are its remaining parameters.
//
// Everything here is read through the catalog port: one read-only catalog session at the
// conversation's basis (normalized once per turn), serving list, read and expression-slot facts for
// expression-slot enumeration; nothing is written. A slot whose options would not fit one Choice (none, or over
// `maxOptions`) is unfillable.
import type { ExpressionSlotFact, ScopeBindingFact } from "@karst/nf-core";
import type { TemplateCollectionPresetV1 } from "@karst/nf-transform";
import type {
  HostCollectionFieldPlacesV1,
  HostCollectionV1,
  HostDeclarationFactsV1,
  HostEditCheckV1,
  HostElementFactsV1,
  HostOwnedDeclarationV1,
  WhereFieldFact,
} from "./host-types.js";
import type { NewCollectionV1 } from "./collection-questions.js";
import type {
  SourceTargetNfEditV1,
  SourceTargetTemplateFillRequestV1,
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateRefV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import type { NfCollectionFieldV1, NfRouteParamsTargetV1 } from "@karst/nf-transform/nf-operations";
import { routeLinkLabelV1 } from "@karst/nf-transform/nf-operations/route-paths";
import {
  templateComparisonTakesValueV1,
  templateSlotPartnerV1,
} from "@karst/nf-transform/template/specialization";
import type { AuthoredSiteAddress } from "@karst/atlas";

export type ClassifierFill = SourceTargetTemplateFillValueV1;
export type ClassifierTemplateRef = SourceTargetTemplateRefV1;

/** One template of the catalog list, with the slots `template_search` leaves to `template_read`. */
export interface ClassifierCatalogTemplate {
  readonly template: ClassifierTemplateRef;
  readonly description: string | null;
  /** New-collection presets always create a project module; one may name its title slot. */
  readonly collection?:
    | { readonly name: string }
    | { readonly nameSlot: string; readonly default?: string; readonly titleSlot?: string };
  readonly page?: { readonly kind: "collection" | "record" | "layout" };
  readonly slots: readonly {
    readonly id: string;
    readonly kind: string;
    readonly required: boolean;
  }[];
}

/** One slot as `template_read` shows it under partial fills. */
export interface ClassifierCatalogSlot {
  readonly id: string;
  readonly kind: string;
  readonly required: boolean;
  readonly type: string | null;
  /** The literal a `literal` slot's fill writes, from its type (`null`/`undefined` left out). */
  readonly literal?:
    | { readonly kind: "string" | "number" | "boolean" | "date" }
    | { readonly kind: "union"; readonly values: readonly (string | number)[] };
  readonly doc?: string;
  readonly optionalMember?: true;
  readonly dependsOn: readonly string[];
  /** What the fill writes when the slot is left out. */
  readonly default?: string;
  readonly waitingFor?: readonly string[];
  readonly from?: string;
  readonly of?: string;
  readonly templates?: readonly string[];
  readonly whereFields?: readonly WhereFieldFact[];
  /** A scope-binding slot written `() => unknown`: any listed accessor fits. */
  readonly anyAccessor?: true;
  readonly rowKeys?: {
    readonly kind: "array" | "object";
    readonly members: readonly {
      readonly name: string;
      readonly type: string;
      readonly required: boolean;
      readonly values?: readonly (string | number)[];
    }[];
  };
  readonly candidates?: readonly {
    readonly value: string | number | ClassifierTemplateRef;
    readonly type?: string;
  }[];
}

/** A coded catalog refusal (the read's diagnostics). */
export interface ClassifierCatalogRefusal {
  /** `diagnostic`: the refusal as the catalog coded it, when the caller may pass it through (a moved head). */
  readonly refused: readonly {
    readonly code: string;
    readonly message: string;
    readonly diagnostic?: unknown;
  }[];
}

/** One library blueprint this target can create, as `template_search` lists it. */
export interface ClassifierCatalogBlueprint {
  readonly blueprint: string;
  readonly description: string;
}

/** One blueprint parameter as `template_read` shows it under the parameters given. */
export interface ClassifierBlueprintParam {
  readonly name: string;
  readonly kind:
    | "collection"
    | "fields"
    | "field"
    | "text"
    | "number"
    | "enum"
    | "toggle"
    | "component"
    | "labels"
    | "fieldNames"
    | "json";
  /** With neither `default` nor `optional`, the parameter is required (`paramRequired`). */
  readonly default?: TemplateLiteralJsonV1;
  readonly optional?: true;
  readonly doc?: string;
  readonly values?: readonly string[];
  /** A field parameter's collection parameter. */
  readonly of?: string;
  /** A field parameter's admitted field kinds. */
  readonly kinds?: readonly string[];
  readonly candidates?: readonly {
    readonly value: string | number | ClassifierTemplateRef;
    readonly type?: string;
  }[];
}

/** A blueprint as `template_read` shows it, with every library template its parts name at any depth. */
export interface ClassifierBlueprintRead {
  readonly params: readonly ClassifierBlueprintParam[];
  readonly parts: readonly {
    readonly part: string;
    readonly template: string;
    readonly placement: "route" | "module" | "component";
  }[];
  readonly templates: readonly string[];
}

/**
 * The parts of an application a construction builds, one vocabulary for templates, blueprints and
 * recipes (whose roles are declared beside each recipe in `packages/catalog`). Selection keeps one
 * construction per role and collection (`classifierRoleSelectionV1`).
 */
const CLASSIFIER_ROLES = Object.freeze([
  "collection",
  "create form",
  "edit form",
  "list",
  "board",
  "calendar",
  "record page",
] as const);
export type ClassifierRole = (typeof CLASSIFIER_ROLES)[number];

/**
 * The roles of each library template: a template construction fills its root's roles, and a
 * blueprint the roles of every template its parts name. A template not listed fills none, so no
 * other construction covers it.
 */
const TEMPLATE_ROLES: Readonly<Record<string, readonly ClassifierRole[]>> = Object.freeze({
  Collection: ["collection"],
  Tasks: ["collection"],
  Notes: ["collection"],
  CommentCollection: ["collection"],
  Form: ["create form"],
  Wizard: ["create form"],
  CreateRecordAction: ["create form"],
  EditRecordAction: ["edit form"],
  RecordList: ["list"],
  RecordKanban: ["board"],
  RecordCalendar: ["calendar"],
  CollectionPage: ["list"],
  Selection: ["list", "record page"],
  RecordPage: ["record page"],
  RecordDetail: ["record page"],
});

/** The roles the library templates `names` fill together, in vocabulary order. */
export function templateRolesV1(names: readonly string[]): readonly ClassifierRole[] {
  const filled = new Set(names.flatMap((name) => TEMPLATE_ROLES[name] ?? []));
  return Object.freeze(CLASSIFIER_ROLES.filter((role) => filled.has(role)));
}

/** One recipe parameter as `template_read {recipe}` shows it before any value is given. */
export interface ClassifierRecipeParam {
  readonly name: string;
  readonly kind: ClassifierBlueprintParam["kind"] | "area" | "instance";
  readonly default?: TemplateLiteralJsonV1;
  readonly optional?: true;
  readonly doc?: string;
  readonly values?: readonly string[];
  readonly of?: string;
  readonly kinds?: readonly string[];
  readonly fromArea?: true;
  readonly candidates?: readonly { readonly value: string }[];
  readonly waitingFor?: readonly string[];
}

/** Whether a blueprint or recipe parameter needs a value: it has neither a `default` nor `optional`. */
const paramRequired = (param: ClassifierBlueprintParam | ClassifierRecipeParam): boolean =>
  param.default === undefined && param.optional !== true;

/** One library recipe this target can expand: its roles and parameters. */
export interface ClassifierCatalogRecipe {
  readonly recipe: string;
  readonly description: string;
  readonly roles: readonly ClassifierRole[];
  readonly params: readonly ClassifierRecipeParam[];
}

/** Read-only catalog access at one conversation basis. */
export interface ClassifierCatalogPort {
  list(): Promise<readonly ClassifierCatalogTemplate[] | ClassifierCatalogRefusal>;
  /** Library blueprints this target can create; absent offers none. */
  blueprints?(): Promise<readonly ClassifierCatalogBlueprint[] | ClassifierCatalogRefusal>;
  readBlueprint?(
    blueprint: string,
    params: Readonly<Record<string, TemplateLiteralJsonV1>>,
  ): Promise<ClassifierBlueprintRead | ClassifierCatalogRefusal>;
  /** Library recipes this target can expand (a project's); absent offers none. */
  recipes?(): Promise<readonly ClassifierCatalogRecipe[] | ClassifierCatalogRefusal>;
  /** `at`: where the fill would render; a `route-params` slot then lists that placement's params. */
  read(
    template: ClassifierTemplateRef,
    fills: Readonly<Record<string, ClassifierFill>>,
    at?: NfRouteParamsTargetV1,
  ): Promise<readonly ClassifierCatalogSlot[] | ClassifierCatalogRefusal>;
  /** The specialized fact and own scope of a top-level expression slot; undefined when unavailable. */
  expressionSlot(
    template: ClassifierTemplateRef,
    slot: string,
    upstream: Readonly<Record<string, string>>,
  ): Promise<
    { readonly slot: ExpressionSlotFact; readonly scope: readonly ScopeBindingFact[] } | undefined
  >;
  /**
   * Every module-level declaration a template instance of the target owns, its root and its listed
   * members, with the instance id. An element whose enclosing
   * module-level declaration is listed belongs to that instance. Absent: the catalog reads no NF.
   */
  ownedDeclarations?(): Promise<readonly HostOwnedDeclarationV1[] | ClassifierCatalogRefusal>;
  /**
   * The facts of the element at an authored site address of the turn's observation: its NF node
   * handle, what its tag names, its attributes and content, its owning template instance, whether
   * the target may write its module, and its render scope. An address of another observation
   * refuses KST_SOURCE_TARGET_STALE. Absent: the catalog reads no NF.
   */
  elementFacts?(
    address: AuthoredSiteAddress,
  ): Promise<HostElementFactsV1 | ClassifierCatalogRefusal>;
  /**
   * The value facts of the declaration at an authored site address of the turn's observation:
   * its literal and the literal's NF node handle, its
   * scope, its owning template instance, whether the target may write its module, and what runs
   * that module. Undefined when it holds no value the classifier may edit. Absent: the catalog reads no NF.
   */
  declarationFacts?(
    address: AuthoredSiteAddress,
  ): Promise<HostDeclarationFactsV1 | undefined | ClassifierCatalogRefusal>;
  /**
   * Check mode: runs an `nf-edit`, or a batch's
   * entries, at the turn's basis through the path its save runs, without saving. Answers the
   * executor's typed refusal or a host guard's (a batch's KST_BATCH_CONFLICT among them), or success with
   * the unexported declarations of the edited modules and components that no identifier reads any
   * more. A save can still refuse what a check accepts: normalization, admission, type checking
   * and a moved basis are refused at save only. Absent: the catalog reads no NF.
   */
  checkEdit?(
    edit:
      | { readonly nfEdit: SourceTargetNfEditV1 }
      | { readonly batch: readonly ApplicationOperationV1[] },
  ): Promise<HostEditCheckV1>;
  /**
   * The target's collections in name order, each with its fields, its owner and the places that
   * show its fields. A program has none. Absent:
   * the catalog reads no NF.
   */
  collections?(): Promise<readonly HostCollectionV1[] | ClassifierCatalogRefusal>;
  /**
   * What each place of `collection`, a row of `collections()`, does with the new `fields` once the
   * collection holds them. Absent: the catalog reads no NF.
   */
  collectionFieldPlaces?(
    collection: HostCollectionV1,
    fields: readonly NfCollectionFieldV1[],
  ): Promise<HostCollectionFieldPlacesV1>;
  /**
   * Under file pages, the route file each fill's route placement writes when one set places
   * `fills` in order; undefined for a fill that is no file page, and for every fill outside file
   * pages. Absent: the catalog reads no NF, and route placements keep their paths.
   */
  pageFiles?(
    fills: readonly SourceTargetTemplateFillRequestV1[],
  ): Promise<readonly (string | undefined)[]>;
  /** Releases the session; the turn that opened it calls it once it ends. Absent: nothing to release. */
  close?(): void;
}

/** One finite option of a slot. */
export interface ClassifierSlotOption {
  /** What the classifier reads for it. */
  readonly criterion: string;
  /** Human label (pending options, trace, handoff). */
  readonly label: string;
  /** The fill; absent for "leave to the template's default" or "no child". */
  readonly fill?: ClassifierFill;
  /** Slots that exist only when this option is chosen (a set-field value per field). */
  readonly dependents?: readonly ClassifierSlot[];
}

export interface ClassifierChildPlan {
  readonly template: ClassifierTemplateRef;
  readonly name: string;
  readonly description: string | null;
  /** Deterministic fills: same-name scope bindings or a single exact-typed scalar accessor. */
  readonly fixed: Readonly<Record<string, ClassifierFill>>;
  readonly slots: readonly ClassifierSlot[];
  /**
   * Read a selected item at its exact position; closures live only for this catalog session.
   * `parent` holds the parent's literals the classifier already decided (RecordDetail's collection), so a
   * section reads under the parent's chosen collection.
   */
  readonly load?: (
    index: number,
    parent?: Readonly<Record<string, ClassifierFill>>,
  ) => Promise<ClassifierChildPlan | undefined>;
  readonly deferred?: true;
}

interface SlotBase {
  /** The fill key in its template (`field`, not `rowAction/field`). */
  readonly slot: string;
  /** The slot as addressed from the root (`rowAction/field`); the trace and pending label use it. */
  readonly path: string;
  readonly doc: string | null;
  readonly required: boolean;
}

/**
 * One case template of a comparison family slot (FieldSwitch's `cases`: FieldCase, ValueCase),
 * read at the first position. `subject` is its field or bound subject: each option's dependents
 * hold the `comparison` operator Choice, with the value nested under each operator that takes one.
 * `content` names its child slot.
 */
export interface ClassifierCaseKind {
  readonly plan: ClassifierChildPlan;
  readonly subject: ClassifierSlot & { readonly kind: "choice" };
  readonly content: string;
}

export type ClassifierSlot =
  /**
   * Finite options; `valueFor` marks a data value of a chosen field (a missing value is a question
   * for the user). `comparison` marks a `comparison-operators` Choice.
   */
  | (SlotBase & {
      readonly kind: "choice";
      readonly options: readonly ClassifierSlotOption[];
      readonly valueFor?: string;
      readonly comparison?: true;
    })
  /** A literal picked from the span pool (strings) or its numbers. */
  /** A literal picked from the request's span pool: a phrase, a number, or an ISO date. */
  | (SlotBase & {
      readonly kind: "text";
      readonly literal: "string" | "number" | "date";
      readonly valueFor?: string;
    })
  /** A row predicate, enumerated against the span pool when questions are built. */
  | (SlotBase & {
      readonly kind: "expression";
      readonly fact: ExpressionSlotFact;
      readonly scope: readonly ScopeBindingFact[];
    })
  /** A required field with one candidate and nothing read for it: filled without a question, and traced. */
  | (SlotBase & { readonly kind: "fixed"; readonly fill: ClassifierFill; readonly label: string })
  /** A required slot nothing here can fill: the construction cannot be built without another route. */
  | (SlotBase & { readonly kind: "unfillable"; readonly reason: string })
  | (SlotBase & { readonly kind: "child"; readonly children: readonly ClassifierChildPlan[] })
  | (SlotBase & { readonly kind: "child-list"; readonly children: readonly ClassifierChildPlan[] })
  /**
   * A list of comparison cases sharing one subject: the case
   * kind and subject are asked once, then each position's operator, value and content in order.
   */
  | (SlotBase & { readonly kind: "cases"; readonly kinds: readonly ClassifierCaseKind[] })
  | (SlotBase & { readonly kind: "where"; readonly fields: readonly WhereFieldFact[] })
  /** Badge choices per schema value, after one membership decision per field. */
  | (SlotBase & {
      readonly kind: "field-tones";
      readonly fields: readonly { readonly name: string; readonly values: readonly string[] }[];
      readonly tones: readonly string[];
    })
  /**
   * Keyed records: one membership per field (`key`, or a filter input's `name`) or menu page
   * (`href`), in candidate order. `label` is a page's derived menu label; a member with `values` is
   * a literal union. `fixed` members are copied into a chosen entry without a question (a filter
   * input's `kind` and `options`).
   */
  | (SlotBase & {
      readonly kind: "row-keys";
      readonly key: "key" | "href" | "name";
      readonly shape: {
        readonly kind: "array" | "object";
        readonly members: readonly {
          readonly name: string;
          readonly type: string;
          readonly required: boolean;
          readonly values?: readonly (string | number)[];
        }[];
      };
      readonly fields: readonly {
        readonly name: string;
        readonly type?: string;
        readonly label?: string;
        readonly fixed?: Readonly<Record<string, import("@karst/chat/protocol").JsonValue>>;
      }[];
    });

export interface ClassifierConstruction {
  /** `c0`, `c1`, ... in catalog order. */
  readonly id: string;
  readonly template: ClassifierTemplateRef;
  readonly name: string;
  readonly description: string | null;
  readonly collection?: TemplateCollectionPresetV1;
  /**
   * A preset whose name and fields the user gives (`Collection`), or a blueprint that creates its
   * collection: the controller asks `collection-questions.ts` for the name, the fields and a
   * blueprint's field parameters. A preset has no slot questions; a blueprint's `slots` are its
   * other parameters.
   */
  readonly newCollection?: NewCollectionV1;
  readonly page?: { readonly kind: "collection" | "record" | "layout" };
  /**
   * A library blueprint: `template` is its first part's root, the anchor
   * and `slots` are its parameters by name. `templates` are every library template its parts name;
   * `components` are the parts the placement step places.
   */
  readonly blueprint?: {
    readonly name: string;
    readonly templates: readonly string[];
    readonly components: readonly string[];
  };
  /**
   * A library recipe: `template` names the recipe, its slots are the parameters the classifier
   * asks (an area keeps its default, an absent optional parameter stays absent), and its build is
   * one `recipe.expand` entry. It creates the collections it fills roles over.
   */
  readonly recipe?: {
    readonly name: string;
    /** The name of the collection it creates, its `collection` parameter's default. */
    readonly creates?: string;
  };
  /** The roles it fills (`CLASSIFIER_ROLES`); empty for a template no role names. */
  readonly roles: readonly ClassifierRole[];
  /** The anchor slot and value, or undefined for a template without one. */
  readonly anchor?: { readonly slot: string; readonly value: string | number };
  /**
   * A root `route-params` slot (RouteParam's `name`): its values come from where
   * the construction renders, so the controller asks the placement first and then this slot.
   * It is not among `slots`.
   */
  readonly routeParam?: { readonly slot: string };
  readonly fixed: Readonly<Record<string, ClassifierFill>>;
  readonly slots: readonly ClassifierSlot[];
}

export interface ClassifierConstructionPool {
  readonly constructions: readonly ClassifierConstruction[];
  /** Template names, anchor values (collections) and field names, for the spell check's known words. */
  readonly identifiers: readonly string[];
  /** Catalog reads that refused; their constructions are not offered. */
  readonly skipped: readonly { readonly template: string; readonly codes: readonly string[] }[];
}

export function templateName(ref: ClassifierTemplateRef): string {
  return "library" in ref ? ref.library : ref.project.export;
}

function refused(value: unknown): value is ClassifierCatalogRefusal {
  return typeof value === "object" && value !== null && "refused" in value;
}

const literal = (value: string | number | boolean | null): ClassifierFill => ({
  kind: "literal",
  value,
});
const isSystemField = (name: string): boolean => name.startsWith("_");
/** Sources the host fills from the schema or another slot (a group order, enum colors, number decimals, whether filters relate or a form takes files, a list's rollups, whether titles link): never asked. */
const DERIVED_SOURCES: ReadonlySet<string> = new Set([
  "group-order",
  "field-colors",
  "field-decimals",
  "relationship-filters",
  "file-inputs",
  "has-rollups",
  "rollups",
  "title-links",
  // A page's labels and create-form fields are written, not picked from options.
  "field-labels",
  "asked-fields",
  // One field's label comes from the page's labels, else the field's name.
  "field-label",
]);
const derived = (view: ClassifierCatalogSlot): boolean =>
  view.kind === "literal" && view.from !== undefined && DERIVED_SOURCES.has(view.from);

function base(view: ClassifierCatalogSlot, slot: string): SlotBase {
  return { slot, path: view.id, doc: view.doc ?? null, required: view.required };
}

function withDefault(
  view: ClassifierCatalogSlot,
  options: ClassifierSlotOption[],
): ClassifierSlotOption[] {
  return view.required
    ? options
    : [
        {
          criterion: "Not asked for: leave it to the template's default",
          label: "template default",
        },
        ...options,
      ];
}

/**
 * A literal or field-path slot from its view. `valueFor` names the upstream field slot of a data
 * value. Returns undefined for a slot to skip (optional and unfillable).
 */
function simpleSlot(
  view: ClassifierCatalogSlot,
  slot: string,
  valueFor: string | undefined,
  maxOptions: number,
): ClassifierSlot | undefined {
  const made = simpleSlotOf(view, slot, valueFor);
  // One Choice holds the options plus "not stated" for a data value: over the bound is unfillable.
  if (
    made?.kind === "row-keys" &&
    made.shape.kind === "object" &&
    made.fields.length + (view.required ? 0 : 1) > maxOptions
  ) {
    const unavailable: ClassifierSlot = {
      ...base(view, slot),
      required: true,
      kind: "unfillable",
      reason: `row keys exceed one Choice (${maxOptions})`,
    };
    return view.required || maxOptions < 2
      ? unavailable
      : {
          ...base(view, slot),
          kind: "choice",
          options: [
            {
              criterion: "No ordering asked for: use the template default",
              label: "template default",
            },
            {
              criterion: "The request asks for ordering by a field",
              label: "ordering exceeds the field-choice bound",
              dependents: [unavailable],
            },
          ],
        };
  }
  if (
    made?.kind === "choice" &&
    made.options.length + (valueFor === undefined ? 0 : 1) > maxOptions
  ) {
    return view.required
      ? {
          ...base(view, slot),
          kind: "unfillable",
          reason: `${made.options.length} options exceed one Choice (${maxOptions})`,
        }
      : undefined;
  }
  return made;
}

function simpleSlotOf(
  view: ClassifierCatalogSlot,
  slot: string,
  valueFor: string | undefined,
): ClassifierSlot | undefined {
  const at = base(view, slot);
  const unfillable = (reason: string): ClassifierSlot | undefined =>
    view.required ? { ...at, kind: "unfillable", reason } : undefined;
  if (view.kind === "field-path") {
    const fields = (view.candidates ?? []).filter(
      (candidate): candidate is typeof candidate & { readonly value: string } =>
        typeof candidate.value === "string" && !isSystemField(candidate.value),
    );
    if (fields.length === 0) return unfillable("no field candidates");
    return {
      ...at,
      kind: "choice",
      options: withDefault(
        view,
        fields.map((candidate) => ({
          criterion: `the field ${candidate.value}${candidate.type === undefined ? "" : ` (${candidate.type})`}`,
          label: candidate.value,
          fill: { kind: "field-path", path: [candidate.value] },
        })),
      ),
    };
  }
  if (view.kind !== "literal") return unfillable(`a ${view.kind} slot is not offered`);
  if (view.from === "where") {
    return view.whereFields === undefined
      ? { ...at, required: true, kind: "unfillable", reason: "Where schema facts unavailable" }
      : { ...at, kind: "where", fields: view.whereFields };
  }
  if (view.from === "row-keys") {
    const fields = (view.candidates ?? []).flatMap((candidate) =>
      typeof candidate.value === "string"
        ? [
            {
              name: candidate.value,
              ...(candidate.type === undefined ? {} : { type: candidate.type }),
            },
          ]
        : [],
    );
    if (view.rowKeys === undefined || fields.length === 0)
      return unfillable("row-key metadata unavailable");

    return { ...at, kind: "row-keys", key: "key", shape: view.rowKeys, fields };
  }
  if (view.from === "route-links") return routeLinksSlot(view, at);
  // Route params are listed only for a known placement (the controller's placement-first step).
  if (view.from === "route-params" && (view.candidates ?? []).length === 0)
    return unfillable("its route params come from a placement");
  if (view.from === "filter-fields") return filterFieldsSlot(view, at);
  if (view.from === "field-tones") {
    const tones = view.rowKeys?.members.find((member) => member.name === "tone")?.values;
    const fields = (view.whereFields ?? []).filter(
      (field) => field.kind === "enum" || field.kind === "boolean",
    );
    if (tones === undefined || fields.length === 0)
      return unfillable("no enum or boolean field to tone");
    return {
      ...at,
      kind: "field-tones",
      tones: tones.map(String),
      fields: fields.map((field) => ({
        name: field.name,
        values: field.kind === "boolean" ? ["true", "false"] : (field.values ?? []),
      })),
    };
  }
  const valued = valueFor === undefined ? {} : { valueFor };
  if (view.candidates !== undefined && view.candidates.length > 0) {
    const candidates = view.candidates.filter(
      (candidate): candidate is typeof candidate & { value: string | number } =>
        typeof candidate.value !== "object",
    );
    return {
      ...at,
      kind: "choice",
      ...valued,
      options: withDefault(
        view,
        candidates.map((candidate) => ({
          criterion: JSON.stringify(candidate.value),
          label: String(candidate.value),
          fill: literal(candidate.value),
        })),
      ),
    };
  }
  const family = view.literal;
  if (family?.kind === "boolean") {
    return {
      ...at,
      kind: "choice",
      ...valued,
      options: withDefault(view, [
        { criterion: "true", label: "true", fill: literal(true) },
        { criterion: "false", label: "false", fill: literal(false) },
      ]),
    };
  }
  // A nullable or optional literal union lists no candidates; its members are still the choices.
  if (family?.kind === "union") {
    return {
      ...at,
      kind: "choice",
      ...valued,
      options: withDefault(
        view,
        family.values.map((value) => ({
          criterion: JSON.stringify(value),
          label: String(value),
          fill: literal(value),
        })),
      ),
    };
  }
  if (family?.kind === "string" || family?.kind === "number" || family?.kind === "date")
    return { ...at, kind: "text", literal: family.kind, ...valued };
  return unfillable(`no literal of type ${view.type ?? "unknown"} can be picked`);
}

/**
 * Menu links: a keyed list over the page paths, each labeled
 * from its path by default. The members are the slot's record shape (`rowKeys`), read from its
 * type node. Without pages the slot keeps its default.
 */
function routeLinksSlot(view: ClassifierCatalogSlot, at: SlotBase): ClassifierSlot | undefined {
  const shape = view.rowKeys;
  const hrefs = (view.candidates ?? []).flatMap((candidate) =>
    typeof candidate.value === "string" ? [candidate.value] : [],
  );
  if (shape === undefined || hrefs.length === 0) return undefined;
  return {
    ...at,
    kind: "row-keys",
    key: "href",
    shape,
    fields: hrefs.map((href) => ({ name: href, label: routeLinkLabelV1(href) })),
  };
}

/**
 * Filter inputs: a keyed list over the candidate fields'
 * `name`, each labeled as a column header is. A field's `kind` and enum `options` and `colors` are fixed by the
 * schema. Without candidates a required slot (the catalog read shows one whose default refuses,
 * KST_TEMPLATE_FILL_COMBINATION_UNLISTED, as required) is unfillable. An optional one without a default (RecordList's) is not
 * asked (`optionalFilters`).
 */
function filterFieldsSlot(view: ClassifierCatalogSlot, at: SlotBase): ClassifierSlot | undefined {
  const shape = view.rowKeys;
  const fields = view.whereFields ?? [];
  if (shape === undefined || optionalFilters(view)) return undefined;
  if (fields.length === 0)
    return {
      ...at,
      required: true,
      kind: "unfillable",
      reason: "no enum, boolean, date or number field to filter",
    };
  return {
    ...at,
    kind: "row-keys",
    key: "name",
    shape,
    fields: fields.map((field) => ({
      name: field.name,
      type: field.kind,
      fixed: {
        kind: field.kind,
        ...(field.values === undefined
          ? {}
          : { options: field.values, colors: field.colors ?? [] }),
      },
    })),
  };
}

/**
 * A `filter-fields` slot whose omission shows no filters (RecordList's `filterFields`). It is not
 * asked: a question per list construction would cost every round for filters nobody requested.
 */
function optionalFilters(view: ClassifierCatalogSlot): boolean {
  return view.from === "filter-fields" && !view.required && view.default === undefined;
}

/**
 * A comparison's value under its operator: among one upstream
 * option's dependents, the sibling value literal of a `comparison-operators` slot is asked only
 * under the operators that take one, and is required there. `before-now` and `after-now` take
 * none. An operator whose value cannot be picked is not offered. The value's own position becomes
 * `null`, so positions still match `rows`.
 */
function nestComparisonValue(
  rows: readonly (ClassifierCatalogSlot | undefined)[],
  resolved: readonly (ClassifierSlot | undefined)[],
  prefix: string,
  valueFor: string | undefined,
  maxOptions: number,
): (ClassifierSlot | undefined | null)[] {
  const operatorAt = rows.findIndex((row) => row?.from === "comparison-operators");
  const operatorRow = rows[operatorAt];
  const operator = resolved[operatorAt];
  if (operatorRow === undefined || operator?.kind !== "choice") return [...resolved];
  const valueAt = rows.findIndex(
    (row) =>
      row !== undefined &&
      row.kind === "literal" &&
      row.from === undefined &&
      row.dependsOn[0] === operatorRow.dependsOn[0],
  );
  const valueRow = rows[valueAt];
  if (valueRow === undefined)
    return resolved.map((slot, index) =>
      index === operatorAt ? { ...operator, comparison: true } : slot,
    );
  const value = simpleSlot(
    { ...valueRow, required: true },
    valueRow.id.slice(prefix.length),
    valueFor,
    maxOptions,
  );
  const options = operator.options.flatMap((option): ClassifierSlotOption[] => {
    if (
      option.fill?.kind !== "literal" ||
      typeof option.fill.value !== "string" ||
      !templateComparisonTakesValueV1(option.fill.value)
    )
      return [option];
    return value === undefined || value.kind === "unfillable"
      ? []
      : [{ ...option, dependents: [value] }];
  });
  const nested: ClassifierSlot = options.some((option) => option.fill !== undefined)
    ? { ...operator, options, comparison: true }
    : {
        ...base(operatorRow, operator.slot),
        kind: "unfillable",
        required: true,
        reason: "no operator's value can be picked",
      };
  return resolved.map((slot, index) =>
    index === valueAt ? null : index === operatorAt ? nested : slot,
  );
}

interface ScanContext {
  readonly catalog: ClassifierCatalogPort;
  readonly templates: readonly ClassifierCatalogTemplate[];
  readonly identifiers: Set<string>;
  readonly skipped: { template: string; codes: string[] }[];
  /** The most options one Choice takes (the client's `maxChoiceOptions`). */
  readonly maxOptions: number;
  /** Templates with a `comparison-operators` slot: a family slot of only these is read as cases. */
  readonly comparisons: ReadonlySet<string>;
}

/**
 * The slots of `template` under `fills`, as offered: views prefixed `prefix` (a child's), with
 * dependents read per field option. `nest` places this template's own fills into the root read.
 */
async function slotsOf(
  ctx: ScanContext,
  input: {
    readonly root: ClassifierTemplateRef;
    readonly views: readonly ClassifierCatalogSlot[];
    readonly prefix: string;
    /** Rebuild root fills with this template's own fills replaced by `own`. */
    readonly nest: (
      own: Readonly<Record<string, ClassifierFill>>,
    ) => Readonly<Record<string, ClassifierFill>>;
    readonly own: Readonly<Record<string, ClassifierFill>>;
    readonly skip: ReadonlySet<string>;
    readonly expression: (
      slot: string,
    ) => Promise<{ slot: ExpressionSlotFact; scope: readonly ScopeBindingFact[] } | undefined>;
  },
): Promise<{
  slots: ClassifierSlot[];
  fixed: Record<string, ClassifierFill>;
  fits: boolean;
  routeParam?: string;
}> {
  let routeParam: string | undefined;
  let mine = input.views.filter(
    (view) => view.id.startsWith(input.prefix) && !view.id.slice(input.prefix.length).includes("/"),
  );
  const slots: ClassifierSlot[] = [];
  const fixed: Record<string, ClassifierFill> = {};
  /** Bound subjects (ValueCondition's `subject`): a Choice whose operator and value are read per binding below. */
  const subjects = new Set<string>();
  const bindingChoice = (
    view: ClassifierCatalogSlot,
    slot: string,
  ): ClassifierSlot & { kind: "choice" } => ({
    ...base(view, slot),
    kind: "choice",
    options: (view.candidates ?? []).flatMap((candidate) =>
      typeof candidate.value !== "string"
        ? []
        : [
            {
              criterion: `the binding ${candidate.value}${candidate.type === undefined ? "" : ` (${candidate.type})`}`,
              label: candidate.value,
              fill: { kind: "scope-binding", name: candidate.value },
            },
          ],
    ),
  });
  // Scope bindings first: a child that cannot take one does not fit, and nothing more is read for it.
  for (const view of mine) {
    if (view.kind !== "scope-binding") continue;
    const slot = view.id.slice(input.prefix.length);
    const candidates = (view.candidates ?? []).flatMap((candidate) =>
      typeof candidate.value === "string" ? [{ ...candidate, value: candidate.value }] : [],
    );
    const fits = view.required && candidates.length > 0 && candidates.length <= ctx.maxOptions;
    if (candidates.some((candidate) => candidate.value === slot))
      fixed[slot] = { kind: "scope-binding", name: slot };
    else if (fits && view.anyAccessor === true) slots.push(bindingChoice(view, slot));
    // Scalar accessors (RecordDetail's id) can use an existing differently named binding.
    // Rows and action functions retain the same-name rule; their source identity matters.
    else if (
      view.required &&
      /^\(\) => (?:string|number|boolean|Date)(?: \| (?:null|undefined))*$/u.test(view.type ?? "")
    ) {
      const eligible = candidates.filter((candidate) => candidate.type === view.type);
      if (eligible.length === 1) fixed[slot] = { kind: "scope-binding", name: eligible[0]!.value };
      else if (eligible.length > 1 && eligible.length <= ctx.maxOptions)
        slots.push(bindingChoice({ ...view, candidates: eligible }, slot));
      else return { slots, fixed, fits: false };
    }
    // A bound subject types a comparison's literals (ValueCondition's subject); the catalog lists
    // only the bindings whose result types them.
    else if (
      fits &&
      mine.some(
        (other) =>
          other.kind === "literal" &&
          other.from === "comparison-operators" &&
          other.dependsOn.includes(view.id),
      )
    )
      subjects.add(view.id);
    else if (view.required) return { slots, fixed, fits: false };
  }
  // Fix the same-name bindings before reading their dependent row/field slots.
  const own = { ...input.own, ...fixed };
  input = { ...input, own };
  if (Object.keys(fixed).length > 0) {
    const read = await ctx.catalog.read(input.root, input.nest(own));
    if (refused(read)) return { slots, fixed, fits: false };
    mine = read.filter(
      (view) =>
        view.id.startsWith(input.prefix) && !view.id.slice(input.prefix.length).includes("/"),
    );
  }
  // A relationship-only FilterBar can omit scalar inputs only after selecting its relationship.
  const emptyFilters = mine.find(
    (view) => view.from === "filter-fields" && view.whereFields?.length === 0,
  );
  const relationshipSwitch =
    emptyFilters === undefined
      ? undefined
      : mine.find((view) => view.optionalMember === true && !derived(view));
  // One of a slot pair whose partner is an external reference, which the pool never fills: given alone it refuses.
  const unpaired = (slot: string): boolean => {
    const partner = templateSlotPartnerV1(slot);
    return (
      partner !== undefined &&
      mine.some(
        (other) => other.id === input.prefix + partner && other.kind === "external-reference",
      )
    );
  };
  // A literal Choice of this template that other slots wait for (a section's related collection).
  const upstreamChoice = (view: ClassifierCatalogSlot): boolean =>
    view.kind === "literal" &&
    (view.candidates?.length ?? 0) > 0 &&
    mine.some((other) => other.waitingFor?.includes(view.id) === true);
  for (const view of mine) {
    const slot = view.id.slice(input.prefix.length);
    if (
      input.skip.has(slot) ||
      (view.kind === "scope-binding" && !subjects.has(view.id)) ||
      derived(view) ||
      (view === emptyFilters && relationshipSwitch !== undefined) ||
      unpaired(slot)
    )
      continue;
    // A root's route params are asked after its placement; a child's do not fit (simpleSlot).
    if (view.from === "route-params" && input.prefix === "") {
      routeParam = slot;
      continue;
    }
    // Dependents of a field slot, an upstream literal Choice or a bound subject are read per option below.
    if (
      view.waitingFor !== undefined &&
      view.waitingFor.length > 0 &&
      mine.some(
        (other) =>
          view.waitingFor!.includes(other.id) &&
          (other.kind === "field-path" || upstreamChoice(other) || subjects.has(other.id)),
      )
    )
      continue;
    for (const candidate of view.candidates ?? [])
      if (view.kind === "field-path" && typeof candidate.value !== "object")
        ctx.identifiers.add(String(candidate.value));
    for (const field of view.whereFields ?? []) ctx.identifiers.add(field.name);
    if (view.kind === "expression") {
      const fact = await input.expression(slot);
      if (fact !== undefined)
        slots.push({ ...base(view, slot), kind: "expression", fact: fact.slot, scope: fact.scope });
      else if (view.required)
        slots.push({
          ...base(view, slot),
          kind: "unfillable",
          reason: "expression facts unavailable",
        });
      continue;
    }
    if (view.kind === "child-template" || view.kind === "child-list") {
      const children = await childrenOf(ctx, { ...input, slot, view });
      if (
        children.length + (view.kind === "child-list" || !view.required ? 1 : 0) >
        ctx.maxOptions
      ) {
        const unavailable: ClassifierSlot = {
          ...base(view, slot),
          kind: "unfillable",
          required: true,
          reason: `${children.length} children exceed one Choice (${ctx.maxOptions})`,
        };
        slots.push(
          view.required || ctx.maxOptions < 2
            ? unavailable
            : {
                ...base(view, slot),
                kind: "choice",
                options: [
                  {
                    criterion: "The request asks for no children here: use the template default",
                    label: "template default",
                  },
                  {
                    criterion: "The request asks for child content here",
                    label: "children exceed the candidate bound",
                    dependents: [unavailable],
                  },
                ],
              },
        );
      } else if (children.length === 0) {
        // A required child slot no catalog template fits is unfillable, never a Choice without options.
        if (view.required)
          slots.push({
            ...base(view, slot),
            kind: "unfillable",
            reason: "no catalog template fits this child slot",
          });
      } else {
        const kinds =
          view.kind === "child-list" &&
          view.templates !== undefined &&
          children.every((child) => ctx.comparisons.has(child.name))
            ? await caseKinds(children)
            : undefined;
        slots.push(
          kinds !== undefined
            ? { ...base(view, slot), kind: "cases", kinds }
            : {
                ...base(view, slot),
                kind: view.kind === "child-list" ? "child-list" : "child",
                children,
              },
        );
      }
      continue;
    }
    const subject = subjects.has(view.id);
    const perOption = view.kind === "field-path" || upstreamChoice(view) || subject;
    // A field's dependents are the slots read from the chosen field, such as its value literal.
    const dependents = mine.filter(
      (other) =>
        other.dependsOn.includes(view.id) &&
        !derived(other) &&
        (view.kind === "field-path" || other.waitingFor?.includes(view.id) === true),
    );
    // A data value of a chosen field or bound subject: a missing one is a question for the user.
    const valueFor = view.kind === "field-path" || subject ? slot : undefined;
    let made = subject
      ? bindingChoice(view, slot)
      : simpleSlot(view, slot, undefined, ctx.maxOptions);
    if (made?.kind === "choice" && view.optionalMember === true) {
      const visible = new Set(mine.map((row) => row.id));
      const options: ClassifierSlotOption[] = [];
      for (const option of made.options) {
        if (option.fill?.kind !== "literal" || option.fill.value !== true) {
          const unavailable =
            view === relationshipSwitch && emptyFilters !== undefined
              ? filterFieldsSlot(
                  emptyFilters,
                  base(emptyFilters, emptyFilters.id.slice(input.prefix.length)),
                )
              : undefined;
          options.push(
            unavailable === undefined ? option : { ...option, dependents: [unavailable] },
          );
          continue;
        }
        const selected = { ...input.own, [slot]: option.fill };
        const read = await ctx.catalog.read(input.root, input.nest(selected));
        if (refused(read)) continue;
        const expanded = await slotsOf(ctx, {
          ...input,
          own: selected,
          views: read.filter((row) => !visible.has(row.id)),
          skip: new Set(),
        });
        if (
          !expanded.fits ||
          expanded.slots.some((row) => row.required && row.kind === "unfillable")
        )
          continue;
        options.push({
          ...option,
          ...(expanded.slots.length === 0 ? {} : { dependents: expanded.slots }),
        });
      }
      made = { ...made, options };
    }
    if (made?.kind === "choice" && perOption && dependents.length > 0) {
      const options: ClassifierSlotOption[] = [];
      for (const option of made.options) {
        // The template default leaves a required dependent waiting, so it builds nothing.
        if (option.fill === undefined) {
          if (!dependents.some((dependent) => dependent.required)) options.push(option);
          continue;
        }
        const read = await ctx.catalog.read(
          input.root,
          input.nest({ ...input.own, [slot]: option.fill }),
        );
        if (refused(read)) continue;
        const rows = dependents.map((dependent) => read.find((row) => row.id === dependent.id));
        const resolved = nestComparisonValue(
          rows,
          rows.map((row) =>
            row === undefined
              ? undefined
              : simpleSlot(row, row.id.slice(input.prefix.length), valueFor, ctx.maxOptions),
          ),
          input.prefix,
          valueFor,
          ctx.maxOptions,
        );
        // An option whose required dependent cannot be picked is not offered. An optional one
        // without a value for this option (a date bucket of an enum field) is left to its default.
        if (
          resolved.some((dependent, index) =>
            dependent === undefined
              ? dependents[index]!.required
              : dependent?.kind === "unfillable",
          )
        )
          continue;
        const picked = resolved.filter(
          (dependent): dependent is ClassifierSlot => dependent !== undefined && dependent !== null,
        );
        options.push({ ...option, ...(picked.length === 0 ? {} : { dependents: picked }) });
      }
      // With no usable option a required dependent stays waiting, so nothing here can be built.
      made = options.some((option) => option.fill !== undefined)
        ? { ...made, options }
        : dependents.some((dependent) => dependent.required)
          ? {
              ...base(view, slot),
              kind: "unfillable",
              required: true,
              reason: "no option leaves its required dependents fillable",
            }
          : simpleSlot({ ...view, candidates: [] }, slot, undefined, ctx.maxOptions);
    }
    if (made === undefined) continue;
    // A required field with one candidate and nothing read per option is not a question (a timeline's only date field).
    const only =
      made.kind === "choice" &&
      view.kind === "field-path" &&
      view.required &&
      made.options.length === 1
        ? made.options[0]!
        : undefined;
    if (only?.fill !== undefined && only.dependents === undefined)
      made = { ...base(view, slot), kind: "fixed", fill: only.fill, label: only.label };
    // A child with a slot nothing fills does not fit; stop reading it.
    if (made.kind === "unfillable" && input.prefix !== "") return { slots, fixed, fits: false };
    slots.push(made);
  }
  return { slots, fixed, fits: true, ...(routeParam === undefined ? {} : { routeParam }) };
}

/**
 * A family slot's comparison case kinds, or undefined when any part is not one (TabbedPanels' tab
 * panels stay a child list). A case kind has one subject Choice whose options lead to a comparison,
 * one child slot, and no other required slot. Parts that do not fit here are left out.
 */
async function caseKinds(
  children: readonly ClassifierChildPlan[],
): Promise<ClassifierCaseKind[] | undefined> {
  const kinds: ClassifierCaseKind[] = [];
  for (const child of children) {
    const plan = await child.load?.(0);
    if (plan === undefined) continue;
    const subject = plan.slots.find(
      (slot): slot is ClassifierSlot & { kind: "choice" } =>
        slot.kind === "choice" &&
        slot.options.length > 0 &&
        slot.options.every(
          (option) =>
            option.dependents?.some(
              (dependent) => dependent.kind === "choice" && dependent.comparison === true,
            ) === true,
        ),
    );
    const content = plan.slots.find((slot) => slot.kind === "child");
    if (
      subject === undefined ||
      content === undefined ||
      plan.slots.some(
        (slot) => slot !== subject && slot !== content && slot.required && slot.kind !== "fixed",
      )
    )
      return undefined;
    kinds.push({ plan, subject, content: content.slot });
  }
  return kinds.length === 0 ? undefined : kinds;
}

async function childrenOf(
  ctx: ScanContext,
  input: Parameters<typeof slotsOf>[1] & {
    readonly slot: string;
    readonly view: ClassifierCatalogSlot;
  },
): Promise<ClassifierChildPlan[]> {
  const out: ClassifierChildPlan[] = [];
  // A child slot naming its templates (CollectionPage's list: RecordList or RecordKanban) offers only those that fit
  // there, so each is read now; a slot open to every template reads a child only once it is chosen.
  const fitsFirst = input.view.kind === "child-template" && input.view.templates !== undefined;
  for (const candidate of ctx.templates) {
    if (
      input.view.candidates !== undefined &&
      !input.view.candidates.some(
        (row) =>
          typeof row.value === "object" &&
          JSON.stringify(row.value) === JSON.stringify(candidate.template),
      )
    )
      continue;
    const load = async (
      index: number,
      parent: Readonly<Record<string, ClassifierFill>> = {},
    ): Promise<ClassifierChildPlan | undefined> => {
      const item = { template: candidate.template, fills: {} };
      const fill: ClassifierFill = { kind: "child-template", ...item };
      // Earlier placeholders supply positions only; sibling slots are independent and are not questioned.
      const selected: ClassifierFill =
        input.view.kind === "child-list"
          ? { kind: "child-list", items: Array.from({ length: index + 1 }, () => item) }
          : fill;
      const parentOwn = { ...input.own, ...parent };
      const read = await ctx.catalog.read(
        input.root,
        input.nest({ ...parentOwn, [input.slot]: selected }),
      );
      if (refused(read)) return undefined;
      const prefix = `${input.prefix}${input.slot}${input.view.kind === "child-list" ? `[${index}]` : ""}/`;
      const nestChild = (own: Readonly<Record<string, ClassifierFill>>) => {
        const child = { template: candidate.template, fills: own };
        const nested: ClassifierFill =
          input.view.kind === "child-list"
            ? {
                kind: "child-list",
                items: Array.from({ length: index + 1 }, (_, at) => (at === index ? child : item)),
              }
            : { kind: "child-template", ...child };
        return input.nest({ ...parentOwn, [input.slot]: nested });
      };
      const scanned = await slotsOf(ctx, {
        ...input,
        views: read,
        prefix,
        nest: nestChild,
        own: {},
        skip: new Set(),
        expression: async () => undefined,
      });
      if (!scanned.fits) return undefined;
      return Object.freeze({
        template: candidate.template,
        name: templateName(candidate.template),
        description: candidate.description,
        fixed: Object.freeze(scanned.fixed),
        slots: Object.freeze(scanned.slots),
        load,
      });
    };
    // The read only filters: a chosen child is read again under its parent's decided literals. It sees the
    // construction's own fills (its anchor collection), not literals decided later, so a named template whose fit
    // depends on such a literal would be dropped here.
    if (fitsFirst && (await load(0)) === undefined) continue;
    out.push(
      Object.freeze({
        template: candidate.template,
        name: templateName(candidate.template),
        description: candidate.description,
        fixed: {},
        slots: [],
        deferred: true,
        load,
      }),
    );
  }
  return out;
}

/** Scan the catalog into constructions. Reads only; a read that refuses skips its construction. */
export async function buildClassifierConstructionPool(
  catalog: ClassifierCatalogPort,
  maxOptions = 255,
): Promise<ClassifierConstructionPool | ClassifierCatalogRefusal> {
  const listed = await catalog.list();
  if (refused(listed)) return listed;
  const comparisons = new Set<string>();
  const ctx: ScanContext = {
    catalog,
    templates: listed,
    identifiers: new Set(),
    skipped: [],
    maxOptions,
    comparisons,
  };
  const constructions: ClassifierConstruction[] = [];
  const firstReads = new Map<string, readonly ClassifierCatalogSlot[] | ClassifierCatalogRefusal>();
  const familyParts = new Set<string>();
  for (const entry of listed) {
    const first = await catalog.read(entry.template, {});
    firstReads.set(JSON.stringify(entry.template), first);
    if ((entry.page === undefined || entry.page.kind === "layout") && !refused(first))
      for (const slot of first) for (const name of slot.templates ?? []) familyParts.add(name);
    if (!refused(first) && first.some((slot) => slot.from === "comparison-operators"))
      comparisons.add(templateName(entry.template));
  }
  for (const entry of listed) {
    ctx.identifiers.add(templateName(entry.template));
    if (
      ("library" in entry.template && familyParts.has(entry.template.library)) ||
      entry.slots.some((slot) => slot.kind === "scope-binding" && slot.required)
    )
      continue;
    const first = firstReads.get(JSON.stringify(entry.template))!;
    if (refused(first)) {
      ctx.skipped.push({
        template: templateName(entry.template),
        codes: first.refused.map((row) => row.code),
      });
      continue;
    }
    // A preset whose name slot has a default (`Tasks`) keeps its default name: it is no new-collection question.
    if (
      entry.collection !== undefined &&
      "nameSlot" in entry.collection &&
      entry.collection.default === undefined
    ) {
      // Its fields slot lists the accepted collections, the targets a relationship field may link to.
      const fields = first.find((view) => view.from === "collection-fields");
      if (fields === undefined) {
        ctx.skipped.push({ template: templateName(entry.template), codes: ["collection-fields"] });
        continue;
      }
      constructions.push(
        Object.freeze({
          id: `c${constructions.length}`,
          template: entry.template,
          name: templateName(entry.template),
          description: entry.description,
          collection: entry.collection,
          roles: templateRolesV1([templateName(entry.template)]),
          fixed: Object.freeze({}),
          slots: Object.freeze([]),
          newCollection: Object.freeze({
            nameSlot: entry.collection.nameSlot,
            fieldsSlot: fields.id,
            ...("titleSlot" in entry.collection && entry.collection.titleSlot !== undefined
              ? { titleSlot: entry.collection.titleSlot }
              : {}),
            targets: Object.freeze(
              (fields.candidates ?? []).flatMap((candidate) =>
                typeof candidate.value === "string" ? [candidate.value] : [],
              ),
            ),
          }),
        }),
      );
      continue;
    }
    // A URL page's collection is its anchor too: its child inherits it rather than depending on it.
    const anchor = first.find(
      (view) =>
        view.dependsOn.length === 0 &&
        (view.candidates?.length ?? 0) > 0 &&
        view.kind === "literal" &&
        (first.some((other) => other.dependsOn.includes(view.id)) ||
          (entry.page !== undefined && entry.page.kind !== "layout" && view.id === "collection")),
    );
    const values: readonly (string | number | undefined)[] =
      anchor === undefined
        ? [undefined]
        : anchor.candidates!.flatMap((candidate) =>
            typeof candidate.value === "object" ? [] : [candidate.value],
          );
    for (const value of values) {
      if (value !== undefined) ctx.identifiers.add(String(value));
      const own: Record<string, ClassifierFill> =
        anchor === undefined || value === undefined ? {} : { [anchor.id]: literal(value) };
      const views = anchor === undefined ? first : await catalog.read(entry.template, own);
      if (refused(views)) {
        ctx.skipped.push({
          template: templateName(entry.template),
          codes: views.refused.map((row) => row.code),
        });
        continue;
      }
      const upstream: Record<string, string> =
        anchor === undefined || value === undefined ? {} : { [anchor.id]: String(value) };
      const scanned = await slotsOf(ctx, {
        root: entry.template,
        views,
        prefix: "",
        nest: (fills) => fills,
        own,
        skip: new Set([
          ...(anchor === undefined ? [] : [anchor.id]),
          ...(entry.collection !== undefined && "nameSlot" in entry.collection
            ? [entry.collection.nameSlot]
            : []),
        ]),
        expression: (slot) => catalog.expressionSlot(entry.template, slot, upstream),
      });
      if (!scanned.fits) continue;
      constructions.push(
        Object.freeze({
          id: `c${constructions.length}`,
          template: entry.template,
          name: templateName(entry.template),
          description: entry.description,
          ...(entry.collection === undefined ? {} : { collection: entry.collection }),
          ...(entry.page === undefined ? {} : { page: entry.page }),
          roles: templateRolesV1([templateName(entry.template)]),
          ...(anchor === undefined || value === undefined
            ? {}
            : { anchor: { slot: anchor.id, value } }),
          ...(scanned.routeParam === undefined
            ? {}
            : { routeParam: Object.freeze({ slot: scanned.routeParam }) }),
          fixed: Object.freeze({ ...own, ...scanned.fixed }),
          slots: Object.freeze(scanned.slots),
        }),
      );
    }
  }
  const blueprints =
    catalog.blueprints === undefined || catalog.readBlueprint === undefined
      ? []
      : await catalog.blueprints();
  if (refused(blueprints)) return blueprints;
  const library = new Set(
    listed.flatMap((entry) => ("library" in entry.template ? [entry.template.library] : [])),
  );
  for (const entry of blueprints) {
    ctx.identifiers.add(entry.blueprint);
    const skip = (codes: readonly string[]): void => {
      ctx.skipped.push({ template: entry.blueprint, codes: [...codes] });
    };
    const first = await catalog.readBlueprint!(entry.blueprint, {});
    if (refused(first)) {
      skip(first.refused.map((row) => row.code));
      continue;
    }
    // One naming a template this catalog lacks cannot be created.
    if (first.templates.some((name) => !library.has(name))) {
      skip(["missing-template"]);
      continue;
    }
    if (
      first.parts.some((part) => part.placement === "module") ||
      first.params.some((param) => param.kind === "fields")
    ) {
      const made = newCollectionBlueprint(entry, first, `c${constructions.length}`, maxOptions);
      if (made !== undefined) constructions.push(made);
      continue;
    }
    const anchor = first.params.find((param) => param.kind === "collection");
    const values =
      anchor === undefined
        ? [undefined]
        : (anchor.candidates ?? []).flatMap((candidate) =>
            typeof candidate.value === "string" ? [candidate.value] : [],
          );
    for (const value of values) {
      if (value !== undefined) ctx.identifiers.add(value);
      const read =
        anchor === undefined || value === undefined
          ? first
          : await catalog.readBlueprint!(entry.blueprint, { [anchor.name]: value });
      if (refused(read)) {
        skip(read.refused.map((row) => row.code));
        continue;
      }
      for (const param of read.params)
        for (const candidate of param.kind === "field" ? (param.candidates ?? []) : [])
          if (typeof candidate.value !== "object") ctx.identifiers.add(String(candidate.value));
      constructions.push(
        Object.freeze({
          id: `c${constructions.length}`,
          template: { library: read.parts[0]!.template },
          name: entry.blueprint,
          description: entry.description,
          blueprint: Object.freeze({
            name: entry.blueprint,
            templates: Object.freeze([...read.templates]),
            components: Object.freeze(
              read.parts.flatMap((part) => (part.placement === "component" ? [part.part] : [])),
            ),
          }),
          roles: templateRolesV1(read.templates),
          ...(anchor === undefined || value === undefined
            ? {}
            : { anchor: { slot: anchor.name, value } }),
          fixed: Object.freeze(
            anchor === undefined || value === undefined ? {} : { [anchor.name]: literal(value) },
          ),
          slots: Object.freeze(
            blueprintParamSlots(read.params, maxOptions, (param) => param.name === anchor?.name),
          ),
        }),
      );
    }
  }
  const recipes = catalog.recipes === undefined ? [] : await catalog.recipes();
  if (refused(recipes)) return recipes;
  for (const entry of recipes) {
    ctx.identifiers.add(entry.recipe);
    const made = recipeConstruction(entry, `c${constructions.length}`, maxOptions);
    if ("unaskable" in made) ctx.skipped.push({ template: entry.recipe, codes: [made.unaskable] });
    else constructions.push(made);
  }
  // A blueprint that creates its collection replaces the generic `Collection` preset, whose list
  // page has no actions; without one (a program
  // target), the preset stays.
  const created = constructions.some(
    (construction) =>
      construction.blueprint !== undefined && construction.newCollection !== undefined,
  );
  const offered = created
    ? constructions.filter(
        (construction) =>
          construction.blueprint !== undefined || construction.newCollection === undefined,
      )
    : constructions;
  return Object.freeze({
    constructions: Object.freeze(offered),
    identifiers: Object.freeze([...ctx.identifiers]),
    skipped: Object.freeze(ctx.skipped),
  });
}

/**
 * A blueprint that creates its collection as a `newCollection`
 * construction, or undefined when it is not one classifier can build: it needs exactly one collection part
 * and one required `collection` and one `fields` parameter, and no component part (the collection
 * questions have no placement step). An optional `collection` parameter (CRUD's
 * `rowCreateCollection`) is not asked and keeps its default. Relationship fields may link to the
 * collections the required `collection` parameter lists, the existing ones.
 */
function newCollectionBlueprint(
  entry: ClassifierCatalogBlueprint,
  read: ClassifierBlueprintRead,
  id: string,
  maxOptions: number,
): ClassifierConstruction | undefined {
  const collections = read.params.filter(
    (param) => param.kind === "collection" && paramRequired(param),
  );
  const fields = read.params.filter((param) => param.kind === "fields");
  if (
    collections.length !== 1 ||
    fields.length !== 1 ||
    read.parts.filter((part) => part.placement === "module").length !== 1 ||
    read.parts.some((part) => part.placement === "component")
  )
    return undefined;
  const collection = collections[0]!.name;
  // Only required field parameters are asked: the new collection's fields must fit each one. An optional
  // one (CRUD's pickerField) keeps its default, so a collection without such a field still builds.
  const asked = (param: ClassifierBlueprintParam) =>
    param.kind === "field" && param.of === collection && paramRequired(param);
  return Object.freeze({
    id,
    template: { library: read.parts[0]!.template },
    name: entry.blueprint,
    description: entry.description,
    blueprint: Object.freeze({
      name: entry.blueprint,
      templates: Object.freeze([...read.templates]),
      components: Object.freeze([]),
    }),
    roles: templateRolesV1(read.templates),
    newCollection: Object.freeze({
      nameSlot: collection,
      fieldsSlot: fields[0]!.name,
      targets: Object.freeze(
        (collections[0]!.candidates ?? []).flatMap((candidate) =>
          typeof candidate.value === "string" ? [candidate.value] : [],
        ),
      ),
      fieldParams: Object.freeze(
        read.params.filter(asked).map((param) =>
          Object.freeze({
            name: param.name,
            doc: param.doc ?? null,
            ...(param.kinds === undefined ? {} : { kinds: param.kinds }),
          }),
        ),
      ),
    }),
    fixed: Object.freeze({}),
    slots: Object.freeze(
      blueprintParamSlots(
        read.params,
        maxOptions,
        (param) => param.kind === "collection" || param.kind === "fields" || asked(param),
      ),
    ),
  });
}

/**
 * A recipe as a construction, or why the classifier cannot ask for it: a parameter it must give and
 * cannot enumerate (fields, an instance, a component, an area without a default, a field of a
 * collection not yet chosen). An area parameter keeps its default; a new collection's name is a
 * phrase of the request, or its default; an existing collection is a Choice over the read's candidates.
 */
function recipeConstruction(
  entry: ClassifierCatalogRecipe,
  id: string,
  maxOptions: number,
): ClassifierConstruction | { readonly unaskable: string } {
  const creates = entry.params.find(
    (param) => param.kind === "collection" && param.fromArea !== true,
  )?.default;
  const params: ClassifierBlueprintParam[] = [];
  for (const param of entry.params) {
    const given = paramRequired(param);
    const base = {
      name: param.name,
      ...(param.default === undefined ? {} : { default: param.default }),
      ...(param.optional === true ? { optional: true as const } : {}),
      ...(param.doc === undefined ? {} : { doc: param.doc }),
    };
    switch (param.kind) {
      case "area":
        if (given) return { unaskable: `area:${param.name}` };
        continue;
      case "instance":
      case "fields":
      case "component":
      case "labels":
      case "fieldNames":
      case "json":
        if (given) return { unaskable: `${param.kind}:${param.name}` };
        continue;
      case "collection":
        params.push(
          param.fromArea === true
            ? { ...base, kind: "collection", candidates: param.candidates ?? [] }
            : { ...base, kind: "text" },
        );
        continue;
      case "field":
        if (param.waitingFor !== undefined && param.waitingFor.length > 0) {
          if (given) return { unaskable: `field:${param.name}` };
          continue;
        }
        params.push({
          ...base,
          kind: "field",
          ...(param.of === undefined ? {} : { of: param.of }),
          ...(param.kinds === undefined ? {} : { kinds: param.kinds }),
          candidates: param.candidates ?? [],
        });
        continue;
      case "enum":
        params.push({ ...base, kind: "enum", values: param.values ?? [] });
        continue;
      default:
        params.push({ ...base, kind: param.kind });
    }
  }
  return Object.freeze({
    id,
    template: { library: entry.recipe },
    name: entry.recipe,
    description: entry.description,
    recipe: Object.freeze({
      name: entry.recipe,
      ...(typeof creates === "string" ? { creates } : {}),
    }),
    roles: Object.freeze([...entry.roles]),
    fixed: Object.freeze({}),
    slots: Object.freeze(blueprintParamSlots(params, maxOptions, () => false)),
  });
}

/**
 * The list slot `prefix` + `slot` of a recorded template instance as a construction whose one slot
 * asks for the items to add to that list. `catalog`
 * reads the instance's root under the fills `nest` builds, showing the new items from index 0; the
 * caller appends them after the recorded ones.
 */
export async function listAdditionConstruction(
  catalog: ClassifierCatalogPort,
  root: ClassifierTemplateRef,
  views: readonly ClassifierCatalogSlot[],
  prefix: string,
  slot: string,
  nest: (own: Readonly<Record<string, ClassifierFill>>) => Readonly<Record<string, ClassifierFill>>,
  name: string,
  maxOptions = 255,
): Promise<ClassifierConstruction | ClassifierCatalogRefusal> {
  const listed = await catalog.list();
  if (refused(listed)) return listed;
  const ctx: ScanContext = {
    catalog,
    templates: listed,
    identifiers: new Set(),
    skipped: [],
    maxOptions,
    comparisons: new Set(),
  };
  const scanned = await slotsOf(ctx, {
    root,
    views: views.filter((view) => view.id === `${prefix}${slot}`),
    prefix,
    nest,
    own: {},
    skip: new Set(),
    expression: async () => undefined,
  });
  return Object.freeze({
    id: "c0",
    template: root,
    name,
    description: null,
    roles: Object.freeze([]),
    fixed: Object.freeze(scanned.fixed),
    slots: Object.freeze(scanned.slots),
  });
}

/**
 * A blueprint's parameters as slots keyed by name, leaving out those
 * `skip` names: a toggle is yes or no, an enum a Choice over its values, a field (or another
 * collection) a Choice over the read's candidates, text and number a phrase or number of the
 * request. A parameter with a default may be left to it; `required` asks every one for a value (an
 * edit).
 */
export function blueprintParamSlots(
  params: readonly ClassifierBlueprintParam[],
  maxOptions: number,
  skip: (param: ClassifierBlueprintParam) => boolean,
  required?: true,
): ClassifierSlot[] {
  return params.flatMap((param): ClassifierSlot[] => {
    // Labels, a list of field names and a JSON value are written, not picked from options.
    if (
      skip(param) ||
      param.kind === "labels" ||
      param.kind === "fieldNames" ||
      param.kind === "json"
    )
      return [];
    const at: SlotBase = {
      slot: param.name,
      path: param.name,
      doc: param.doc ?? null,
      required: required ?? paramRequired(param),
    };
    if (param.kind === "text" || param.kind === "number")
      return [{ ...at, kind: "text", literal: param.kind === "text" ? "string" : "number" }];
    let options: ClassifierSlotOption[];
    if (param.kind === "toggle") {
      options = [
        { criterion: "Yes", label: "yes", fill: literal(true) },
        { criterion: "No", label: "no", fill: literal(false) },
      ];
    } else if (param.kind === "enum") {
      options = (param.values ?? []).map((value) => ({
        criterion: JSON.stringify(value),
        label: value,
        fill: literal(value),
      }));
    } else if (param.kind === "field" || param.kind === "collection") {
      // Every candidate the read lists; the read already leaves out fields outside a field parameter's `kinds`.
      options = (param.candidates ?? []).flatMap((candidate) =>
        typeof candidate.value !== "string" || isSystemField(candidate.value)
          ? []
          : [
              {
                criterion: `the ${param.kind} ${candidate.value}${candidate.type === undefined ? "" : ` (${candidate.type})`}`,
                label: candidate.value,
                fill: literal(candidate.value),
              },
            ],
      );
    } else {
      options = [];
    }
    if (!at.required) {
      // The default's own option would tie with it while meaning the same value, so it is left out.
      const kept = options.filter(
        (option) =>
          param.default === undefined ||
          option.fill?.kind !== "literal" ||
          option.fill.value !== param.default,
      );
      const named = options.find((option) => !kept.includes(option))?.label;
      options = [
        {
          criterion: `Not asked for: keep the default${param.default === undefined ? "" : ` (${JSON.stringify(param.default)})`}`,
          label: named === undefined ? "default" : `${named} (default)`,
        },
        ...kept,
      ];
    }
    if (options.every((option) => option.fill === undefined))
      return at.required
        ? [{ ...at, kind: "unfillable", reason: `no ${param.kind} candidates` }]
        : [];
    if (options.length > maxOptions) {
      // As an over-bound row-key slot: a parameter with a default keeps it unless the request names a value.
      const unavailable: ClassifierSlot = {
        ...at,
        required: true,
        kind: "unfillable",
        reason: `${options.length} options exceed one Choice (${maxOptions})`,
      };
      return [
        at.required || maxOptions < 2
          ? unavailable
          : {
              ...at,
              kind: "choice",
              options: [
                options[0]!,
                {
                  criterion: `The request names a value for ${param.name}`,
                  label: "a value over the Choice bound",
                  dependents: [unavailable],
                },
              ],
            },
      ];
    }
    return [{ ...at, kind: "choice", options }];
  });
}

/** A construction as a short phrase for the classifier and the user: "RecordList of projects". */
export function constructionLabel(construction: ClassifierConstruction): string {
  return construction.anchor === undefined
    ? construction.name
    : `${construction.name} of ${String(construction.anchor.value)}`;
}

/** The subject of a construction that creates a collection whose name a question decides. */
export const CLASSIFIER_NEW_COLLECTION = "(new)";

/** The subject of a construction that creates the collection `name`, known before any question. */
function classifierNewCollectionSubjectV1(name: string): string {
  return `(new:${name})`;
}

/**
 * The collection a construction fills its roles over: its anchor (an existing collection), the
 * collection it creates, or undefined for none. A created collection is
 * `classifierNewCollectionSubjectV1(name)` when its name is known before any question (`Tasks`'
 * `task`, a name slot's or a recipe `collection` parameter's default) and
 * `CLASSIFIER_NEW_COLLECTION` when a question names it (the `Collection` preset, a blueprint that
 * creates its collection).
 */
export function classifierRoleSubjectV1(construction: ClassifierConstruction): string | undefined {
  if (construction.recipe !== undefined)
    return construction.recipe.creates === undefined
      ? CLASSIFIER_NEW_COLLECTION
      : classifierNewCollectionSubjectV1(construction.recipe.creates);
  if (construction.newCollection !== undefined) return CLASSIFIER_NEW_COLLECTION;
  const preset = construction.collection as
    | { readonly name?: string; readonly default?: string }
    | undefined;
  if (preset !== undefined) {
    const name = preset.name ?? preset.default;
    return name === undefined ? CLASSIFIER_NEW_COLLECTION : classifierNewCollectionSubjectV1(name);
  }
  return construction.anchor === undefined ? undefined : String(construction.anchor.value);
}

/** A blueprint or a recipe: several parts built as one; it beats a template on a shared role. */
export function classifierMultiRoleV1(construction: ClassifierConstruction): boolean {
  return construction.blueprint !== undefined || construction.recipe !== undefined;
}

/**
 * Whether two constructions fill roles over one collection. Collections meet by name, a created
 * one also the existing one of its name; a new one whose name a question decides meets every new
 * one. For `covering`, a construction over no
 * collection meets every other (a blueprint or a recipe builds a template's part whatever it is
 * over); for a choice it meets only another over no collection, so it never joins two
 * collections' choices into one.
 */
function classifierSubjectsMeetV1(
  left: ClassifierConstruction,
  right: ClassifierConstruction,
  covering: boolean,
): boolean {
  const a = classifierRoleSubjectV1(left);
  const b = classifierRoleSubjectV1(right);
  if (a === undefined || b === undefined) return covering || a === b;
  if (a === CLASSIFIER_NEW_COLLECTION || b === CLASSIFIER_NEW_COLLECTION)
    return a.startsWith("(new") && b.startsWith("(new");
  // A collection created by name meets the existing collection of that name: a construction that
  // creates it reuses the existing one when its fields fit.
  const named = (subject: string) => (subject.startsWith("(new:") ? subject.slice(5, -1) : subject);
  return named(a) === named(b);
}

/**
 * The roles of template `construction` that no multi-role construction of `covering` fills over
 * its collection; a blueprint or a recipe keeps all its roles.
 */
export function classifierUncoveredRolesV1(
  construction: ClassifierConstruction,
  covering: readonly ClassifierConstruction[],
): readonly ClassifierRole[] {
  if (classifierMultiRoleV1(construction)) return construction.roles;
  return construction.roles.filter(
    (role) =>
      !covering.some(
        (other) =>
          other !== construction &&
          classifierMultiRoleV1(other) &&
          other.roles.includes(role) &&
          classifierSubjectsMeetV1(other, construction, true),
      ),
  );
}

/** Whether `left` and `right` fill a role in common (`rolesOf`) over one collection: only one is built. */
export function classifierRolesConflictV1(
  left: ClassifierConstruction,
  right: ClassifierConstruction,
  rolesOf: (construction: ClassifierConstruction) => readonly ClassifierRole[],
): boolean {
  return (
    left !== right &&
    classifierSubjectsMeetV1(left, right, false) &&
    rolesOf(left).some((role) => rolesOf(right).includes(role))
  );
}

/**
 * Groups of `constructions` that conflict (`classifierRolesConflictV1`), each with two or more
 * members (transitively: A and B share a role, B and C another), in first-member order. Each group
 * is one choice question; the pick drops only the members it conflicts with, and the rest are
 * grouped again.
 */
export function classifierRoleGroupsV1(
  constructions: readonly ClassifierConstruction[],
  rolesOf: (construction: ClassifierConstruction) => readonly ClassifierRole[],
): readonly (readonly ClassifierConstruction[])[] {
  const group = constructions.map((_, index) => index);
  const root = (index: number): number =>
    group[index] === index ? index : (group[index] = root(group[index]!));
  for (const [i, left] of constructions.entries())
    for (const [j, right] of constructions.entries())
      if (j > i && classifierRolesConflictV1(left, right, rolesOf)) group[root(j)] = root(i);
  const groups = new Map<number, ClassifierConstruction[]>();
  for (const [index, construction] of constructions.entries())
    groups.set(root(index), [...(groups.get(root(index)) ?? []), construction]);
  return [...groups.values()].filter((members) => members.length > 1);
}
