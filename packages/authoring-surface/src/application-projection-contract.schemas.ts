/**
 * JSON domain schemas of `application_read` and `application_write`, beside their contract. The
 * source-target surface closes each read arm over its observation envelope (`revision`,
 * `target`, `basis`, …) and merges `APPLICATION_READ_DEFINITIONS_V1` into its `$defs`; every name
 * here is prefixed so the two cannot collide. The write's request and result properties reference
 * `APPLICATION_WRITE_REQUEST_DEFINITIONS_V1` and `APPLICATION_WRITE_RESULT_DEFINITIONS_V1`, which the
 * tool's input schema and its result carry in `$defs`: a shape used more than once is defined once.
 */
import { AUTHORED_CONTROL_FLOW_BINDINGS } from "@karst/atlas";
import { servedAddressSchemaV1 } from "./served-addresses.schemas.js";
import { SOURCE_ROUTE_REF_SCHEMA_V1 } from "./source-route-ref.js";
import {
  APPLICATION_DECLARATION_ID_PATTERN_V1,
  CATALOG_ASSEMBLY_ID_PATTERN_V1,
  CATALOG_ASSEMBLY_RESOLUTIONS_SCHEMA_V1,
  CATALOG_BLUEPRINT_PARAMS_SCHEMA_V1,
  CATALOG_INSTANCE_ID_PATTERN_V1,
  CATALOG_INSTANCE_OVERRIDE_SCHEMA_V1,
  CATALOG_REMOVAL_SCHEMA_V1,
  CATALOG_REMOVE_COLLECTIONS_SCHEMA_V1,
  CATALOG_TEMPLATE_REF_SCHEMA_V1,
  catalogFillSchemaV1,
  catalogFillsSchemaV1,
  catalogPlacementSchemaV1,
  catalogPlacementsSchemaV1,
  catalogAppendSchemaV1,
  catalogUpdateFillsSchemaV1,
  HANDLE_BASE_SCHEMA_V1,
} from "./catalog-tool.schemas.js";
import { fieldText } from "./prompt-fragment.js";
import {
  APP_COLOR_MODES_V1,
  APP_FONT_STACKS_V1,
  APP_NAV_LAYOUTS_V1,
  APP_TEXT_SETTINGS_V1,
  APP_THEME_COLOR_TOKENS_V1,
} from "./app-settings.js";

// Kept literal here, not imported from the contract, so the contract's re-export of this module is no cycle.
const NODE_KINDS = [
  "area",
  "collection",
  "route",
  "screen",
  "shell",
  "data-operation",
  "assembly",
  "component",
  "code",
];
const DECLARATION_KINDS = ["screen", "component", "data-operation", "shell"];
/** `APPLICATION_CODE_DECLARATIONS_V1`. */
const CODE_DECLARATIONS = ["function", "value", "class", "type"];
const REFERENCE_KINDS = [
  "declaration",
  "import",
  "re-export",
  "jsx",
  "call",
  "write",
  "type",
  "value",
];
const ATTACHMENT_UNAVAILABLE_REASONS = ["no-declaration", "no-support-table", "unknown-anchor"];
const UNPROVEN_REASONS = [
  "unresolved",
  "dynamic-import",
  "computed-dynamic-import",
  "import-type-namespace",
  "merged-name",
];
const EDGE_KINDS = [
  "contains",
  "renders",
  "reads",
  "writes",
  "invokes",
  "uses",
  "relates",
  "links-to",
];
const INCOMPLETE_REASONS = [
  "unresolved-import",
  "unresolved-export",
  "unresolved-binding",
  "dynamic-import",
  "lexical-head",
  "dynamic-component",
  "unknown-callee",
  "drizzle",
  "computed-collection",
  "computed-href",
  "no-record-route",
  "route-gap",
];
const INFERENCE_RULES = ["co-location", "data-affinity", "use-closure", "renders"];
const MEMBERSHIP_RULES = ["tag", "module-default", "assembly", ...INFERENCE_RULES];
const DIAGNOSTIC_REASONS = [
  "near-duplicate-slug",
  "unknown-parent",
  "parent-cycle",
  "conflicting-module-default",
  "conflicting-tags",
  "malformed-record",
  "invalid-slug",
  "duplicate-record",
  "member-tag",
];
const OPERATION_KINDS = [
  "area.create",
  "area.update",
  "member.tag",
  "member.untag",
  "member.move",
  "area.dissolve",
  "area.delete",
  "collection.create",
  "collection.field.add",
  "instance.create",
  "instance.update",
  "instance.remove",
  "assembly.create",
  "assembly.update",
  "assembly.remove",
  "jsx.property.set",
  "jsx.property.remove",
  "jsx.content.set",
  "jsx.remove",
  "jsx.move",
  "expression.replace",
  "recipe.expand",
  "rename",
  "parameter.add",
  "parameter.remove",
  "component.extract",
];
const PREFIX = "Application_";

const closed = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const id = (prefix: string) => ({ type: "string", pattern: `^${prefix}:[0-9a-f]{32}$` });
const text = { type: "string" };
const nonEmpty = { type: "string", minLength: 1 };
const path = { type: "string", minLength: 1, maxLength: 512 };
const count = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const positive = { ...count, minimum: 1 };
const strings = { type: "array", items: text };
const array = (items: unknown) => ({ type: "array", items });
const json = { $ref: `#/$defs/${PREFIX}Json` };

// Node id forms. These patterns are a looser shape check (a `decl:` module stem or a collection name is
// not validated here); `parseApplicationNodeIdV1` is the exact check.
const SEGMENT = String.raw`(?:[^/~%]|%25|%7E)+`;
const ROUTE = String.raw`route:/(?:${SEGMENT}(?:/${SEGMENT})*)?(?:~layout(?:\([A-Za-z0-9][A-Za-z0-9\-_]*\)|@(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))*)?)?`;
const DECL = APPLICATION_DECLARATION_ID_PATTERN_V1;
const COLLECTION = String.raw`collection:[\s\S]+`;
const ASSEMBLY = CATALOG_ASSEMBLY_ID_PATTERN_V1.source.slice(1, -1);
const SLUG = "[a-z][a-z0-9-]*";
const AREA = `area:${SLUG}`;
const idSchema = (...forms: readonly string[]) => ({
  type: "string",
  pattern: `^(?:${forms.join("|")})$`,
});

/**
 * Why a CRUD `assembly.create` appended no related list for a relationship field: no record
 * detail of the target exists, counting the instances holding a RecordDetail of it and the record
 * pages CRUD creates of this write make (`no-record-detail`), several do (`ambiguous`), it
 * is the created collection itself (`self`), its RecordDetail already lists the created collection
 * by that link (`listed`), or the create joined the working draft (`draft`).
 */
export const APPLICATION_RELATED_LIST_SKIPS_V1 = Object.freeze([
  "no-record-detail",
  "ambiguous",
  "self",
  "listed",
  "draft",
] as const);
/**
 * Why a `collection.field.add` wrote nothing at a place of its collection: the place's verdict
 * (`blocked`, `borrowed`, `hand-written`, `cards`, `steps`, `kind`, `shown`), a list left on its
 * default columns (`default-list`), a filter bar (`filter`), whose fields are a chosen subset, a
 * list an owning assembly part's override or blueprint value holds (`override`), an instance
 * the batch removes (`removed`), a page's asked-fields slot (`askFields`) that narrows the
 * create form the field add wrote and does not name the new fields (`asked`), or a list's badges
 * slot (`badge-fields`) an assembly parameter feeds, which could show a new boolean field as a
 * label (`badges`).
 */
export const APPLICATION_FIELD_PLACE_SKIPS_V1 = Object.freeze([
  "blocked",
  "borrowed",
  "hand-written",
  "cards",
  "steps",
  "kind",
  "shown",
  "default-list",
  "filter",
  "override",
  "removed",
  "asked",
  "badges",
] as const);
/**
 * Why no navigation took a static page a write created, with the modules that hold the cause.
 * `several`: two candidate hand-written navigations, or two AppShellNav nodes (their instances'
 * modules). `conditional`, `computed`, `text`: the one candidate's link is shown conditionally, an
 * `href` is computed, or text sits beside its links. `menu`: the page's layout menu, or the
 * project's one AppShellNav, cannot take the link: the host cannot read it, reprint its module, or
 * extend its items. `none`, without modules: there is no navigation and the host placed no AppShell
 * (another page of the write is under a layout menu, or under file pages the Router has no
 * expression-bodied render prop).
 */
export const APPLICATION_UNLINKED_REASONS_V1 = Object.freeze([
  "several",
  "conditional",
  "computed",
  "text",
  "menu",
] as const);
export const APPLICATION_NODE_ID_SCHEMA_V1 = Object.freeze(
  idSchema("app", AREA, COLLECTION, ROUTE, DECL, ASSEMBLY),
);
const nodeId = APPLICATION_NODE_ID_SCHEMA_V1;
const nodeKind = { enum: NODE_KINDS };
const cursor = { type: "string", pattern: "^ap1_[A-Za-z0-9_-]+$", maxLength: 2_048 };
const reasons = {
  type: "array",
  minItems: 1,
  uniqueItems: true,
  items: { enum: INCOMPLETE_REASONS },
};
const instanceId = { type: "string", pattern: CATALOG_INSTANCE_ID_PATTERN_V1.source };
const assemblyId = { type: "string", pattern: `^${ASSEMBLY}$` };
const slug = { type: "string", pattern: `^${SLUG}$` };
/** A slug the call names: what a new or renamed area is called. */
const newSlug = { ...slug, description: fieldText("area-slug") };
const nullable = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });
/** As a decl: id spells it; `isApplicationModuleStemV1` is the exact check. */
const stem = { type: "string", pattern: "^[^#]+$" };

const nodeFields = {
  name: text,
  generatedBy: closed({ instance: instanceId, item: nonEmpty }),
  assembly: assemblyId,
  incomplete: reasons,
  area: slug,
  areaInferred: closed({
    rule: { enum: INFERENCE_RULES },
    via: { type: "array", minItems: 1, uniqueItems: true, items: nodeId },
  }),
  areaCandidates: { type: "array", minItems: 2, uniqueItems: true, items: slug },
};
const nodeRequired = ["id", "kind", "name"];
/** A field as collection.create takes it: the name beside the members its collection() descriptor declares; `value` is a default's schema. */
const fieldMembers = (collection: unknown, value: unknown) => ({
  name: nonEmpty,
  type: {
    enum: ["text", "number", "boolean", "date", "enum", "relationship", "join", "blob", "json"],
  },
  values: strings,
  colors: { type: "object", additionalProperties: text },
  multiple: { type: "boolean" },
  decimals: { type: "number" },
  stampWhen: {
    anyOf: [
      { enum: ["create"] },
      {
        type: "object",
        minProperties: 1,
        maxProperties: 1,
        additionalProperties: { anyOf: [text, { type: "boolean" }] },
      },
    ],
  },
  collection,
  on: nonEmpty,
  hasMany: { type: "boolean" },
  required: { type: "boolean" },
  unique: { type: "boolean" },
  default: value,
});
const field = closed(
  {
    ...fieldMembers(nonEmpty, json),
    hasMany: { const: false },
    multiple: { const: true },
    required: { const: true },
    unique: { const: true },
  },
  ["name", "type"],
);
const collectionNode = closed(
  { id: idSchema(COLLECTION), kind: { const: "collection" }, ...nodeFields, fields: array(field) },
  [...nodeRequired, "fields"],
);
const routeNode = closed(
  { id: idSchema(ROUTE), kind: { const: "route" }, ...nodeFields },
  nodeRequired,
);
const assemblyNode = closed(
  {
    id: assemblyId,
    kind: { const: "assembly" },
    ...nodeFields,
    blueprint: closed({ name: nonEmpty, version: id("v") }),
    integrity: { const: "clean" },
  },
  [...nodeRequired, "blueprint", "integrity"],
);
const declarationNode = closed(
  { id: idSchema(DECL), kind: { enum: DECLARATION_KINDS }, ...nodeFields },
  nodeRequired,
);
const codeNode = closed(
  {
    id: idSchema(DECL),
    kind: { const: "code" },
    ...nodeFields,
    declaration: { enum: CODE_DECLARATIONS },
  },
  [...nodeRequired, "declaration"],
);
const areaNode = closed(
  {
    id: idSchema(AREA),
    kind: { const: "area" },
    name: text,
    description: text,
    memberCount: count,
  },
  [...nodeRequired, "memberCount"],
);
const row = { $ref: `#/$defs/${PREFIX}Node` };
const edge = {
  anyOf: [
    closed(
      {
        kind: { enum: EDGE_KINDS.filter((kind) => kind !== "relates") },
        from: nodeId,
        to: nodeId,
        note: { const: "non-provided" },
      },
      ["kind", "from", "to"],
    ),
    closed(
      {
        kind: { const: "relates" },
        from: nodeId,
        to: nodeId,
        name: nonEmpty,
        cardinality: { enum: ["one", "many"] },
        join: nonEmpty,
      },
      ["kind", "from", "to", "name", "cardinality"],
    ),
  ],
};
const kindContinuation = closed({ kind: nodeKind, cursor });
const nodeLists = {
  elements: { const: true },
  values: { const: true },
  locals: { const: true },
  fills: { const: true },
};
const nodeContinuation = closed({ node: nodeId, ...nodeLists, cursor }, ["node", "cursor"]);
const areaContinuation = closed({ area: slug, cursor });
const unassignedContinuation = closed({ unassigned: { const: true }, cursor });
const stub = closed({ id: nodeId, kind: nodeKind, area: slug }, ["id", "kind"]);
const paths = { type: "array", minItems: 1, items: path };
/** An `application_write` operation as a repair names it: `operation`, and the fields the projection can name. */
const operationRepair = closed(
  {
    operation: { enum: OPERATION_KINDS },
    node: nodeId,
    module: stem,
    area: slug,
    slug,
    name: nonEmpty,
    description: nonEmpty,
    parent: nullable(slug),
    path,
  },
  ["operation"],
);
const areaDiagnostic = closed(
  {
    code: { const: "KST_AREA_INCONSISTENT" },
    reason: { enum: DIAGNOSTIC_REASONS },
    nodes: array(nodeId),
    paths,
    repair: {
      anyOf: [
        closed({ id: { const: "apply-application-operation" }, params: operationRepair }),
        closed({ id: { const: "edit-area-record-by-hand" }, params: closed({ path }) }),
      ],
    },
  },
  ["code", "reason", "nodes", "repair"],
);
const areaDiagnostics = array(areaDiagnostic);
const someAreaDiagnostics = { ...areaDiagnostics, minItems: 1 };
const truncation = closed({ kind: nodeKind, omitted: positive, continuation: kindContinuation });
const signature = closed(
  {
    parameters: strings,
    returnType: text,
    async: { type: "boolean" },
    exported: { type: "boolean" },
  },
  ["parameters", "async", "exported"],
);
/** As `template_instance_read` gives an instance's status, assembly and members. */
const generatedBy = closed(
  {
    instance: instanceId,
    item: nonEmpty,
    version: id("v"),
    fills: { type: "object", additionalProperties: json },
    status: closed({
      integrity: { enum: ["clean", "diverged"] },
      item: { enum: ["resolved", "missing", "version-unavailable"] },
      upgrade: { enum: ["none", "available"] },
    }),
    assembly: closed({ id: assemblyId, part: text, record: { const: "missing" } }, ["id", "part"]),
    members: array(closed({ key: text, use: count, path, name: text })),
  },
  ["instance", "item", "version", "fills", "status", "members"],
);

/** The served authored site address (a handle, or the object form without one) and its definitions, named under {@link PREFIX}. */
const served = servedAddressSchemaV1(PREFIX);
const site = { anyOf: [served.value, SOURCE_ROUTE_REF_SCHEMA_V1] };
const declarationRef = {
  anyOf: [
    closed({ scope: { const: "module" }, modulePath: path, localName: nonEmpty }),
    closed({
      scope: { const: "component" },
      modulePath: path,
      componentName: nonEmpty,
      localName: nonEmpty,
    }),
  ],
};
/** An element's roster head (`AuthoredElementHead`). */
const head = {
  anyOf: [
    closed({ kind: { const: "intrinsic" }, tag: nonEmpty }),
    closed({ kind: { const: "component" }, binding: declarationRef, members: strings }, [
      "kind",
      "binding",
    ]),
    closed({ kind: { const: "lexical" }, name: nonEmpty, members: strings }, ["kind", "name"]),
    closed({
      kind: { const: "control-flow" },
      binding: { enum: [...AUTHORED_CONTROL_FLOW_BINDINGS] },
    }),
    closed({ kind: { const: "fragment" } }),
  ],
};
const elementSite = closed(
  { address: served.value, head, parent: served.value, direct: { type: "boolean" }, line: count },
  ["address", "head", "direct", "line"],
);
const valueSite = closed({
  address: served.value,
  names: strings,
  form: { enum: ["const", "signal"] },
  value: { type: ["string", "number", "boolean"] },
});
const localSite = closed({ address: served.value, names: strings });

/** An attachment anchor's operations: supported with a placement or event, or refused with the compiler's reason under KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED (KST_ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED for `compiled-shape`). */
const attachmentOperation = {
  anyOf: [
    closed({
      kind: { enum: ["insert-before", "insert-after"] },
      supported: { const: true },
      placement: { enum: ["static-sibling", "parent-tail"] },
    }),
    closed({ kind: { const: "replace-handler" }, event: nonEmpty, supported: { const: true } }),
    closed(
      {
        kind: { enum: ["insert-before", "insert-after", "replace-handler"] },
        event: nonEmpty,
        supported: { const: false },
        refusal: closed({
          code: {
            enum: [
              "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
              "KST_ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED",
            ],
          },
          reason: nonEmpty,
        }),
      },
      ["kind", "supported", "refusal"],
    ),
  ],
};
const attachmentBinding = closed({
  name: nonEmpty,
  kind: nonEmpty,
  assignable: { type: "boolean" },
  position: strings,
  targetable: { type: "boolean" },
});
const attachmentDeclaration = closed({
  declaration: nonEmpty,
  anchors: array(
    closed({
      address: served.value,
      host: nullable(served.value),
      bindings: array(attachmentBinding),
      operations: array(attachmentOperation),
    }),
  ),
});

/** The definitions the arms reference. */
export const APPLICATION_READ_DEFINITIONS_V1 = Object.freeze({
  [`${PREFIX}Json`]: {
    anyOf: [
      { type: "null" },
      text,
      { type: "number" },
      { type: "boolean" },
      { type: "array", items: json },
      { type: "object", additionalProperties: json },
    ],
  },
  [`${PREFIX}Node`]: {
    anyOf: [areaNode, collectionNode, routeNode, assemblyNode, declarationNode, codeNode],
  },
  ...served.definitions,
});

/** A references result's sites, grouped by module: `count` is every site, `omitted` those the line cap left out. */
const referenceList = (site: unknown) =>
  closed({ count, omitted: count, modules: array(closed({ path, sites: array(site) })) });
const referenceSite = { line: count, text, owner: nonEmpty };
const provenReference = closed(
  {
    ...referenceSite,
    kind: { enum: REFERENCE_KINDS },
    renamed: { type: "boolean" },
    prop: { const: true },
  },
  ["line", "text", "kind", "renamed"],
);
const unprovenReference = closed({ ...referenceSite, reason: { enum: UNPROVEN_REASONS } }, [
  "line",
  "text",
  "reason",
]);

/**
 * The request's fields (beside `target`): `{}`, `{node, elements?, values?, locals?, fills?, cursor?}`, `{kind, cursor?}`, `{area, cursor?}`,
 * `{unassigned: true, cursor?}`, `{node, references: true, parameter?}` or `{node, attachments: true}`; other combinations refuse in the owner.
 */
export const APPLICATION_READ_REQUEST_PROPERTIES_V1 = Object.freeze({
  // A template-instance id is no node; it passes so that the request's owner names the tool that reads it.
  node: idSchema(
    "app",
    AREA,
    COLLECTION,
    ROUTE,
    DECL,
    ASSEMBLY,
    CATALOG_INSTANCE_ID_PATTERN_V1.source.slice(1, -1),
  ),
  kind: nodeKind,
  area: slug,
  unassigned: { const: true },
  cursor,
  references: { const: true },
  parameter: nonEmpty,
  attachments: { const: true },
  ...nodeLists,
});

/** The result arms by outcome: domain properties and the ones each requires, to close over the envelope. */
export const APPLICATION_READ_RESULT_ARMS_V1 = Object.freeze({
  overview: Object.freeze({
    properties: {
      outcome: { const: "overview" },
      incomplete: reasons,
      nodes: array(row),
      edges: array(edge),
      truncated: array(truncation),
      omittedEdges: count,
      areaDiagnostics,
      omittedAreaDiagnostics: count,
    },
    required: [
      "outcome",
      "nodes",
      "edges",
      "truncated",
      "omittedEdges",
      "areaDiagnostics",
      "omittedAreaDiagnostics",
    ],
  }),
  read: Object.freeze({
    properties: {
      outcome: { const: "read" },
      node: row,
      member: nonEmpty,
      edges: array(edge),
      counts: closed({ elements: count, values: count, locals: count }),
      elements: array(elementSite),
      values: array(valueSite),
      locals: array(localSite),
      continuation: nodeContinuation,
      signature,
      doc: text,
      fields: array(field),
      generatedBy,
      sites: array(site),
      record: path,
      areaDiagnostics: someAreaDiagnostics,
    },
    required: ["outcome", "node", "edges", "sites"],
  }),
  listed: Object.freeze({
    properties: {
      outcome: { const: "listed" },
      kind: nodeKind,
      rows: array(row),
      continuation: kindContinuation,
    },
    required: ["outcome", "kind", "rows"],
  }),
  references: Object.freeze({
    properties: {
      outcome: { const: "references" },
      node: nodeId,
      name: nonEmpty,
      parameter: nonEmpty,
      proven: referenceList(provenReference),
      unproven: referenceList(unprovenReference),
    },
    required: ["outcome", "node", "name", "proven", "unproven"],
  }),
  attachments: Object.freeze({
    properties: {
      outcome: { const: "attachments" },
      node: nodeId,
      base: closed({
        acceptedRevisionId: nonEmpty,
        acceptedRecordId: nonEmpty,
        rosterId: nonEmpty,
      }),
      declarations: array(attachmentDeclaration),
      unavailable: array(
        closed({ reason: { enum: ATTACHMENT_UNAVAILABLE_REASONS }, count: positive }),
      ),
    },
    required: ["outcome", "node", "base", "declarations"],
  }),
  // Area pages share the outcome of kind pages; `area` or `unassigned` tells them apart.
  area: Object.freeze({
    properties: {
      outcome: { const: "listed" },
      area: slug,
      rows: array(row),
      edges: array(edge),
      external: array(stub),
      omittedEdges: count,
      continuation: areaContinuation,
    },
    required: ["outcome", "area", "rows", "edges", "external", "omittedEdges"],
  }),
  unassigned: Object.freeze({
    properties: {
      outcome: { const: "listed" },
      unassigned: { const: true },
      rows: array(row),
      edges: array(edge),
      external: array(stub),
      omittedEdges: count,
      continuation: unassignedContinuation,
    },
    required: ["outcome", "unassigned", "rows", "edges", "external", "omittedEdges"],
  }),
});

// application_write. A member operation names exactly one of node and module.
/** A use of a `$defs` entry. */
const use = (name: string) => ({ $ref: `#/$defs/${PREFIX}${name}` });
/** A reference to what earlier entry `ref` created; `key` names a recipe.expand entry's entry, `part` an assembly part. */
const ref = use("Ref");
const template = use("Template");
const fill = use("Fill");
const orRef = (schema: unknown) => ({ anyOf: [schema, ref] });
const memberTargets = (kind: string, fields: Record<string, unknown> = {}) => [
  closed({ kind: { const: kind }, node: orRef(nodeId), ...fields }),
  closed({ kind: { const: kind }, module: stem, ...fields }),
];
/** New collection fields in order. */
const collectionFields = { type: "array", minItems: 1, items: use("Field") };
const placement = use("Placement");
const updateChanges = use("Changes");
const removeCollections = use("RemoveCollections");
const editTarget = use("Node");
/** A refactor entry's target: a decl: or collection: node id, or a locals address application_read lists. */
const refactorTarget = { type: "string", minLength: 1 };
const identifier = { type: "string", minLength: 1 };
/** One NF node operation; `scope: "all"` changes every place its target renders, and operations grouped into one element edit agree on it. */
const nfOperation = (kind: string, fields: Record<string, unknown>) =>
  closed({ kind: { const: kind }, target: editTarget, ...fields, scope: { const: "all" } }, [
    "kind",
    "target",
    ...Object.keys(fields),
  ]);
/** `app.update`'s text field `field`: one line, or null to remove it. */
const appText = (field: keyof typeof APP_TEXT_SETTINGS_V1) => ({
  ...nullable({ type: "string", minLength: 1, maxLength: APP_TEXT_SETTINGS_V1[field] }),
  description: fieldText(`app-update-${field}`),
});
const appColors = (description: "app-update-colors" | "app-update-dark-colors") => ({
  type: "object",
  minProperties: 1,
  propertyNames: { enum: APP_THEME_COLOR_TOKENS_V1 },
  additionalProperties: nullable({ type: "string", minLength: 1 }),
  description: fieldText(description),
});
const appFont = nullable({ enum: Object.keys(APP_FONT_STACKS_V1) });
const appUpdate = closed(
  {
    kind: { const: "app.update", description: fieldText("app-update") },
    name: appText("name"),
    description: appText("description"),
    tagline: appText("tagline"),
    footer: appText("footer"),
    navLayout: {
      ...nullable({ enum: APP_NAV_LAYOUTS_V1 }),
      description: fieldText("app-update-nav-layout"),
    },
    theme: {
      ...closed(
        {
          preset: {
            ...nullable({ type: "string", minLength: 1 }),
            description: fieldText("app-update-preset"),
          },
          colors: appColors("app-update-colors"),
          darkColors: appColors("app-update-dark-colors"),
          fonts: {
            ...closed({ body: appFont, heading: appFont }, []),
            minProperties: 1,
            description: fieldText("app-update-fonts"),
          },
          radius: {
            ...nullable({ type: "string", minLength: 1 }),
            description: fieldText("app-update-radius"),
          },
          mode: { enum: APP_COLOR_MODES_V1, description: fieldText("app-update-mode") },
        },
        [],
      ),
      minProperties: 1,
    },
  },
  ["kind"],
);
const operation = {
  anyOf: [
    closed(
      {
        kind: { const: "area.create" },
        slug: newSlug,
        name: nonEmpty,
        description: nonEmpty,
        parent: orRef(slug),
        path,
      },
      ["kind", "slug"],
    ),
    closed(
      {
        kind: { const: "area.update" },
        area: slug,
        slug: newSlug,
        name: nullable(nonEmpty),
        description: nullable(nonEmpty),
        parent: nullable(orRef(slug)),
      },
      ["kind", "area"],
    ),
    ...memberTargets("member.tag", { area: orRef(slug) }),
    ...memberTargets("member.untag"),
    ...memberTargets("member.move", { area: orRef(slug) }),
    closed({ kind: { const: "area.dissolve" }, area: slug }),
    closed({ kind: { const: "area.delete" }, area: slug, collections: removeCollections }, [
      "kind",
      "area",
    ]),
    closed(
      {
        kind: { const: "collection.create" },
        name: nonEmpty,
        fields: collectionFields,
        path,
        area: orRef(slug),
      },
      ["kind", "name", "fields"],
    ),
    closed({
      kind: { const: "collection.field.add" },
      collection: orRef(nonEmpty),
      fields: { ...collectionFields, description: fieldText("application-field-add-fields") },
    }),
    closed(
      {
        kind: { const: "instance.create" },
        // A description beside the use is its own: diagnostics and the model read it there.
        template: { ...template, description: fieldText("application-assembly-template") },
        fills: catalogFillsSchemaV1(fill, ref),
        placement,
        name: { ...nonEmpty, description: fieldText("application-instance-name") },
        area: orRef(slug),
      },
      ["kind", "template", "fills", "placement"],
    ),
    closed({ kind: { const: "instance.update" }, id: orRef(instanceId), changes: updateChanges }),
    closed({ kind: { const: "instance.detach" }, id: orRef(instanceId) }),
    closed(
      { kind: { const: "instance.remove" }, id: orRef(instanceId), collections: removeCollections },
      ["kind", "id"],
    ),
    closed(
      {
        kind: { const: "assembly.create" },
        blueprint: {
          ...nonEmpty,
          description: fieldText("catalog-blueprint"),
        },
        params: CATALOG_BLUEPRINT_PARAMS_SCHEMA_V1,
        placements: catalogPlacementsSchemaV1(placement),
        area: orRef(slug),
      },
      ["kind", "blueprint", "params"],
    ),
    closed({ kind: { const: "assembly.update" }, id: orRef(assemblyId), changes: updateChanges }),
    closed(
      {
        kind: { const: "assembly.detach" },
        id: orRef(assemblyId),
        part: { ...nonEmpty, description: fieldText("assembly-release-part") },
      },
      ["kind", "id"],
    ),
    closed(
      { kind: { const: "assembly.remove" }, id: orRef(assemblyId), collections: removeCollections },
      ["kind", "id"],
    ),
    nfOperation("jsx.property.set", { name: text, valueExpression: text }),
    nfOperation("jsx.property.remove", { name: text }),
    nfOperation("jsx.content.set", { content: closed({ kind: { const: "text" }, text }) }),
    nfOperation("jsx.remove", {}),
    nfOperation("jsx.move", {
      parent: editTarget,
      placement: {
        oneOf: [
          closed({ kind: { enum: ["first", "last"] } }),
          closed({ kind: { enum: ["before", "after"] }, sibling: editTarget }),
        ],
      },
    }),
    nfOperation("expression.replace", { source: text }),
    closed(
      {
        kind: { const: "rename" },
        target: refactorTarget,
        name: identifier,
        binding: identifier,
        parameter: identifier,
        prop: identifier,
      },
      ["kind", "target", "name"],
    ),
    closed(
      {
        kind: { const: "parameter.add" },
        target: refactorTarget,
        name: identifier,
        type: nonEmpty,
        value: nonEmpty,
        optional: { type: "boolean" },
        placement: {
          oneOf: [
            closed({ kind: { enum: ["first", "last"] } }),
            closed({ kind: { enum: ["before", "after"] }, parameter: identifier }),
          ],
        },
      },
      ["kind", "target", "name", "type"],
    ),
    closed({ kind: { const: "parameter.remove" }, target: refactorTarget, name: identifier }),
    closed(
      {
        kind: { const: "component.extract" },
        target: nonEmpty,
        name: identifier,
        destination: {
          oneOf: [
            closed({ kind: { const: "new-module" }, path }),
            closed({
              kind: { const: "existing-module" },
              module: closed({ kind: { const: "module" }, path }),
              placement: {
                oneOf: [
                  closed({ kind: { const: "start" } }),
                  closed({
                    kind: { enum: ["before", "after"] },
                    target: {
                      oneOf: [
                        closed({
                          kind: { const: "declaration" },
                          scope: { const: "module" },
                          path,
                          name: identifier,
                        }),
                        closed({ kind: { const: "component" }, path, name: identifier }),
                      ],
                    },
                  }),
                ],
              },
            }),
          ],
        },
        types: {
          type: "object",
          additionalProperties: nonEmpty,
          description: fieldText("application-prop-types"),
        },
      },
      ["kind", "target", "name", "destination"],
    ),
    closed({
      kind: { const: "recipe.expand" },
      recipe: nonEmpty,
      params: {
        type: "object",
        additionalProperties: {},
        description: fieldText("catalog-params"),
      },
    }),
    appUpdate,
  ],
};

/** The request's fields (beside `target`, `basis` and `confirmation`, which the surface adds): an ordered, non-empty list of operations, and the base of its short handles. */
export const APPLICATION_WRITE_REQUEST_PROPERTIES_V1 = Object.freeze({
  base: HANDLE_BASE_SCHEMA_V1,
  operations: { type: "array", minItems: 1, items: use("Operation") },
});
/**
 * The shapes template_read shares with application_write, under the same names: a create's fill
 * and a template.
 */
export const APPLICATION_CATALOG_DEFINITIONS_V1 = Object.freeze({
  [`${PREFIX}Template`]: CATALOG_TEMPLATE_REF_SCHEMA_V1,
  [`${PREFIX}Fill`]: catalogFillSchemaV1(template),
});
/** Uses of {@link APPLICATION_CATALOG_DEFINITIONS_V1}'s entries. */
export const APPLICATION_TEMPLATE_USE_V1 = template;
export const APPLICATION_FILL_USE_V1 = fill;
/** The definitions the request references: a reference, a placement, the changes instance.update and assembly.update share, the catalog shapes and an operation. */
export const APPLICATION_WRITE_REQUEST_DEFINITIONS_V1 = Object.freeze({
  [`${PREFIX}Ref`]: closed(
    {
      ref: { type: "integer", minimum: 0, description: fieldText("ref-index") },
      key: {
        type: "string",
        minLength: 1,
        description: fieldText("ref-recipe-key"),
      },
      part: {
        type: "string",
        minLength: 1,
        description: fieldText("ref-part"),
      },
    },
    ["ref"],
  ),
  [`${PREFIX}Placement`]: catalogPlacementSchemaV1(ref),
  [`${PREFIX}Changes`]: {
    ...closed(
      {
        fills: catalogUpdateFillsSchemaV1(template, ref),
        override: CATALOG_INSTANCE_OVERRIDE_SCHEMA_V1,
        params: {
          ...CATALOG_BLUEPRINT_PARAMS_SCHEMA_V1,
          description: fieldText("changes-params"),
        },
        placements: {
          ...catalogPlacementsSchemaV1(placement),
          description: fieldText("changes-placements"),
        },
        resolutions: CATALOG_ASSEMBLY_RESOLUTIONS_SCHEMA_V1,
        append: {
          ...catalogAppendSchemaV1(template),
          description: fieldText("changes-append"),
        },
        repair: {
          description: fieldText("changes-repair"),
          oneOf: [
            closed({
              kind: { const: "rebind" },
              item: {
                type: "string",
                pattern: "^project:.+#.+$",
                description: fieldText("repair-rebind-item"),
              },
            }),
            closed(
              {
                kind: { const: "replace" },
                discardEdits: {
                  const: true,
                  description: fieldText("repair-discard-edits"),
                },
              },
              ["kind"],
            ),
            closed({
              kind: { const: "upgrade" },
              versions: {
                const: "current",
                description: fieldText("repair-upgrade-versions"),
              },
            }),
            closed({ kind: { const: "skip" }, part: nonEmpty }),
            closed({ kind: { const: "recreate" }, part: nonEmpty }),
          ],
        },
      },
      [],
    ),
    description: fieldText("changes"),
  },
  ...APPLICATION_CATALOG_DEFINITIONS_V1,
  /**
   * A new field: a name beside its collection() descriptor's members, whose collection may be a
   * reference; in a field add, an existing enum field's `rename` (old value to new) and `remove`
   * (old values) name the declared values it leaves out.
   */
  [`${PREFIX}Field`]: {
    ...closed(
      {
        ...fieldMembers(orRef(nonEmpty), {}),
        // A kind's own member says so where it is used.
        // Any number, so the field rules refuse a wrong one with the form to send.
        decimals: { type: "number", description: fieldText("application-field-decimals") },
        on: { ...nonEmpty, description: fieldText("application-field-on") },
        hasMany: { type: "boolean", description: fieldText("application-field-has-many") },
        rename: {
          type: "object",
          additionalProperties: nonEmpty,
          description: fieldText("application-field-rename"),
        },
        remove: {
          type: "array",
          items: nonEmpty,
          description: fieldText("application-field-remove"),
        },
      },
      ["name", "type"],
    ),
    description: fieldText("application-field"),
  },
  /** An NF operation's node: one address string application_read lists. */
  [`${PREFIX}Node`]: { ...nonEmpty, description: fieldText("application-node") },
  [`${PREFIX}RemoveCollections`]: CATALOG_REMOVE_COLLECTIONS_SCHEMA_V1,
  [`${PREFIX}Operation`]: operation,
});

const removal = { $ref: `#/$defs/${PREFIX}Removal` };
const createdInstance = closed({ id: instanceId, root: nodeId, collection: nonEmpty }, ["root"]);
const declaredChildren = array(
  closed({ slot: text, name: text, key: { type: "string", pattern: "^c:[a-z0-9]+$" } }),
);
/** An assembly part by part key: a created part with its component name and separately placed children, or a borrowed collection. */
const createdPart = {
  oneOf: [
    closed(
      {
        id: instanceId,
        root: nodeId,
        collection: nonEmpty,
        name: nonEmpty,
        declared: declaredChildren,
      },
      ["root", "name", "declared"],
    ),
    closed({ state: { const: "borrowed" }, collection: nonEmpty }),
  ],
};
const entryResult = {
  outcome: { enum: ["changed", "unchanged", "refused"] },
  created: { type: "array", minItems: 1, items: nodeId },
  renamed: { type: "array", minItems: 1, items: closed({ from: nodeId, to: nodeId }) },
  area: slug,
  rule: { enum: MEMBERSHIP_RULES },
  collection: nonEmpty,
  instance: createdInstance,
  name: nonEmpty,
  declared: declaredChildren,
  covered: { type: "boolean" },
  assembly: closed({
    id: assemblyId,
    parts: { type: "object", additionalProperties: createdPart },
  }),
  removal,
  dropped: { type: "object", additionalProperties: strings },
  merged: {
    type: "array",
    minItems: 1,
    items: closed({
      id: nonEmpty,
      members: { type: "array", minItems: 1, items: nonEmpty },
      kept: { type: "array", items: nonEmpty },
    }),
  },
  moved: closed({ address: served.value }),
  unlinked: { type: "array", minItems: 1, items: nonEmpty },
  unlinkedReason: {
    type: "object",
    minProperties: 1,
    additionalProperties: {
      oneOf: [
        closed({
          kind: { enum: [...APPLICATION_UNLINKED_REASONS_V1] },
          modules: { type: "array", minItems: 1, items: nonEmpty },
        }),
        closed({ kind: { const: "none" } }),
      ],
    },
  },
  unrendered: { const: true },
  places: {
    type: "array",
    minItems: 1,
    items: {
      oneOf: [
        closed(
          {
            instance: instanceId,
            address: nonEmpty,
            template: nonEmpty,
            outcome: { enum: ["written", "follows", "overridden"] },
            merged: { const: true },
          },
          ["instance", "address", "template", "outcome"],
        ),
        closed(
          {
            instance: instanceId,
            address: nonEmpty,
            template: nonEmpty,
            outcome: { const: "skipped" },
            reason: { enum: APPLICATION_FIELD_PLACE_SKIPS_V1 },
            repair: closed({ code: nonEmpty, message: nonEmpty }),
            update: { type: "object" },
          },
          ["instance", "address", "template", "outcome", "reason"],
        ),
        closed({
          module: nonEmpty,
          outcome: { const: "skipped" },
          reason: { const: "hand-written" },
        }),
      ],
    },
  },
  replanned: {
    type: "array",
    minItems: 1,
    items: {
      oneOf: [
        closed({
          part: nonEmpty,
          instance: instanceId,
          outcome: { enum: ["written", "removed"] },
        }),
        closed({
          part: nonEmpty,
          instance: instanceId,
          outcome: { const: "blocked" },
          repair: closed({ code: nonEmpty, message: nonEmpty }),
        }),
      ],
    },
  },
  blocked: closed({ code: nonEmpty, message: nonEmpty }),
  related: {
    type: "array",
    minItems: 1,
    items: {
      oneOf: [
        closed({ field: nonEmpty, collection: nonEmpty, instance: instanceId }),
        closed({
          field: nonEmpty,
          collection: nonEmpty,
          skipped: { enum: [...APPLICATION_RELATED_LIST_SKIPS_V1] },
        }),
      ],
    },
  },
};
/** A recipe.expand entry's result also lists each entry it wrote by recipe key. */
const writeEntry = closed(
  {
    index: count,
    ...entryResult,
    expanded: { type: "object", additionalProperties: closed(entryResult, ["outcome"]) },
  },
  ["index", "outcome"],
);

/**
 * A write's domain properties, to close over the mutation result (`entries` is present on a saved or unchanged write, and lists a
 * refusal's entries). `removal` replaces the mutation result's own with the definition the entries share.
 */
export const APPLICATION_WRITE_RESULT_PROPERTIES_V1 = Object.freeze({
  entries: { type: "array", minItems: 1, items: writeEntry },
  areaDiagnostics: someAreaDiagnostics,
  removal,
});
/** The definitions the result references. */
export const APPLICATION_WRITE_RESULT_DEFINITIONS_V1 = Object.freeze({
  [`${PREFIX}Removal`]: CATALOG_REMOVAL_SCHEMA_V1,
  ...served.definitions,
});
