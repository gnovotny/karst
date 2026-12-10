/** JSON domain schemas for the standard target surface, beside its result supplier. */
import { SOURCE_ROUTE_REF_SCHEMA_V1 } from "./source-route-ref.js";
import { SOURCE_TARGET_SCHEMA_V1 } from "./source-target-contract.js";
import { CATALOG_REMOVAL_SCHEMA_V1 } from "./catalog-tool.schemas.js";
import { servedAddressSchemaV1 } from "./served-addresses.schemas.js";
import { RESTORE_REVISION_RESULT_SCHEMA_V1 } from "./project-history-contract.schemas.js";
import {
  APPLICATION_READ_DEFINITIONS_V1,
  APPLICATION_READ_RESULT_ARMS_V1,
  APPLICATION_WRITE_RESULT_DEFINITIONS_V1,
  APPLICATION_WRITE_RESULT_PROPERTIES_V1,
} from "./application-projection-contract.schemas.js";
import { APP_COLOR_MODES_V1, APP_CONFIG_FIELDS_V1, APP_FONT_STACKS_V1 } from "./app-settings.js";

const closed = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const id = (prefix: string) => ({ type: "string", pattern: `^${prefix}:[0-9a-f]{32}$` });
const text = { type: "string" };
const path = { type: "string", minLength: 1, maxLength: 512 };
const count = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const positive = { ...count, minimum: 1 };
const strings = { type: "array", items: text };
const json = { $ref: "#/$defs/Json" };
const jsonRecord = { type: "object", additionalProperties: json };
const diagnostic = closed(
  {
    code: { type: "string", pattern: "^KST_[A-Z0-9_]+$" },
    fault: { enum: ["user", "system"] },
    message: text,
    node: text,
    file: text,
    line: count,
    col: count,
    expected: text,
    actual: text,
    tsCode: count,
    params: jsonRecord,
    repair: closed({ id: { type: "string", minLength: 1 }, params: jsonRecord }, ["id"]),
  },
  ["code", "fault", "message"],
);
const diagnostics = { type: "array", items: diagnostic };
/** The one basis a model call supplies: creating a program. The host retains every other basis. */
export const SOURCE_TARGET_PROGRAM_CREATE_BASIS_SCHEMA_V1 = closed(
  {
    kind: { const: "program" },
    intent: { const: "create" },
    head: { type: "null" },
    persistence: { enum: ["ephemeral", "durable"] },
  },
  ["kind", "intent", "head"],
);
export const SOURCE_TARGET_BASIS_SCHEMA_V1 = Object.freeze({
  oneOf: [
    closed({
      kind: { const: "project" },
      snapshot: closed({
        revision: { const: 3 },
        accepted: closed({ acceptedRevisionId: id("apr2_b3"), acceptedRecordId: id("aprr3_b3") }),
        head: closed({
          sessionId: { type: "string", minLength: 1 },
          walEpoch: { type: "string", minLength: 1 },
          seq: count,
          projectId: id("npr2_b3"),
        }),
        derivationContextId: id("dc1_b3"),
      }),
    }),
    SOURCE_TARGET_PROGRAM_CREATE_BASIS_SCHEMA_V1,
    closed({
      kind: { const: "program" },
      intent: { const: "update" },
      head: id("mpr1_b3"),
    }),
  ],
});
const draft = closed({
  generation: count,
  dirty: { type: "boolean" },
  invalidated: { type: "boolean" },
});
/** The admitted executor pairs: ESM on both hosts, or an interpreted client over either server. */
const defaultExecutor = {
  anyOf: [
    closed({ client: { const: "esm" }, server: { const: "esm" } }),
    closed({ client: { const: "interpreter" }, server: { enum: ["interpreter", "esm"] } }),
  ],
};
const admissionConfiguration = closed(
  {
    defaultExecutor,
    interpreterProfile: { enum: ["strict", "relaxed"] },
    ssr: { type: "boolean" },
    candidateDiscoveryMode: { enum: ["nf", "tailwind-scanner"] },
    catalogCss: { enum: ["prebuilt", "compiled"] },
    authoredSourceMaps: { type: "boolean" },
    nodeBuiltinImports: { type: "boolean" },
    attachmentHooks: { type: "boolean" },
    runtimeTracking: { const: false },
    effectsAnalysis: { const: false },
    reactiveJournal: { const: true },
    routing: closed({ directory: path, pages: { enum: ["files", "explicit"] } }),
    commit: { const: "autocommit" },
    databaseEngine: { const: "sqlite" },
  },
  ["defaultExecutor", "interpreterProfile", "ssr", "candidateDiscoveryMode"],
);
const execution = closed({
  admissionConfiguration,
  programProfile: { enum: ["strict", "relaxed", null] },
  modules: {
    type: "array",
    items: closed({ modulePath: path, profile: { enum: ["strict", "relaxed"] } }),
  },
});
const basis = SOURCE_TARGET_BASIS_SCHEMA_V1;
const target = SOURCE_TARGET_SCHEMA_V1;
const refusal = closed({
  revision: { const: 1 },
  outcome: { const: "refused" },
  diagnostics: { ...diagnostics, minItems: 1 },
});
const declared = {
  type: "array",
  items: closed({ slot: text, name: text, key: { type: "string", pattern: "^c:[a-z0-9]+$" } }),
};
const link = { enum: ["added", "listed", "absent"] };
const instanceId = { type: "string", pattern: "^i:[a-z0-9]+$" };
const assemblyId = { type: "string", pattern: "^a:[a-z0-9]+$" };
/** A created assembly's parts: created parts, then borrowed collection parts. */
const createdParts = {
  type: "array",
  minItems: 1,
  items: {
    oneOf: [
      closed({ part: text, instance: instanceId, name: text, declared, link }, [
        "part",
        "instance",
        "name",
        "declared",
      ]),
      closed({ part: text, state: { const: "borrowed" }, collection: text }, [
        "part",
        "state",
        "collection",
      ]),
    ],
  },
};
const skippedChecks = closed({ normalization: strings, moduleTypeChecks: strings });
/** A created template instance (`template`). */
const templateOutcome = closed(
  {
    instance: instanceId,
    name: text,
    covered: { type: "boolean" },
    declared,
    link,
    unrendered: { const: true },
    skippedChecks,
  },
  ["instance", "name", "covered", "declared"],
);
/** A created assembly's identity: its record's id, module, blueprint and parameters. */
const createdAssembly = closed({
  id: assemblyId,
  path,
  blueprint: closed({ name: text, version: id("v") }),
  params: jsonRecord,
});
/** The assembly a call changed: created (the whole identity), updated or removed (`id`), or one membership released (`id`, `part`). */
const changedAssembly = {
  oneOf: [createdAssembly, closed({ id: assemblyId, part: text }, ["id"])],
};
const removal = CATALOG_REMOVAL_SCHEMA_V1;
/** One entry of a host create set: a created template instance, or a created assembly with its parts. */
const createSetOutcome = {
  oneOf: [
    templateOutcome,
    closed(
      {
        covered: { type: "boolean" },
        skippedChecks,
        assembly: createdAssembly,
        parts: createdParts,
      },
      ["covered", "assembly", "parts"],
    ),
  ],
};
/** How a catalog create or update wrote one module (`SourceTargetModuleChangeV1`). */
const moduleDiff = {
  lineCount: count,
  changedLines: {
    type: "array",
    items: { type: "array", items: count, minItems: 2, maxItems: 2 },
  },
  diff: text,
};
const moduleText = {
  lineCount: count,
  utf8Bytes: count,
  text,
  shownLines: count,
  continues: { type: "boolean" },
};
const moduleChange = {
  oneOf: [
    closed({ path, change: { const: "spliced" }, ...moduleDiff }),
    closed({ path, change: { const: "reprinted" }, reason: text, ...moduleDiff }),
    closed({ path, change: { const: "reprinted" }, reason: text, ...moduleText }),
    closed({ path, change: { const: "created" }, ...moduleText }),
    closed({ path, change: { const: "replaced" }, ...moduleText }),
    closed({ path, change: { const: "removed" } }),
  ],
};
const attachmentContract = {
  anyOf: [
    { type: "null" },
    closed({
      base: closed({ acceptedRevisionId: id("apr2_b3"), acceptedRecordId: id("aprr3_b3") }),
      host: { type: "object" },
      operations: {
        type: "array",
        items: closed(
          {
            operationId: text,
            kind: { enum: ["insert-before", "insert-after", "replace-handler"] },
            event: text,
            placement: text,
            priority: count,
            anchor: { type: "object" },
            entry: closed({ modulePath: path, exportName: text }),
            dependencies: {
              type: "array",
              items: closed({ name: text, kind: text, uses: strings }),
            },
          },
          ["operationId", "kind", "priority", "anchor", "entry", "dependencies"],
        ),
      },
    }),
  ],
};
const diagnosticCode = { type: "string", pattern: "^KST_[A-Z0-9_]+$" };
const quoted = { type: "string", maxLength: 240 };
/** `rendered` (`SourceTargetRenderedV1`): what the conversation's pages showed of a saved project write. */
const rendered = closed(
  {
    outcome: { enum: ["shown", "partly-shown", "failed", "not-observed"] },
    reason: {
      enum: [
        "not-served",
        "superseded",
        "no-page",
        "timeout",
        "tracking-off",
        "still-loading",
        "preview-lock",
        "not-shown",
        "no-component",
      ],
    },
    held: closed({ code: diagnosticCode, message: quoted }),
    pages: {
      type: "array",
      maxItems: 4,
      items: closed(
        {
          route: text,
          update: { enum: ["in-place", "reloaded", "kept-previous", "no-report"] },
          shows: { type: "array", items: path },
          loading: positive,
          failures: {
            type: "array",
            maxItems: 4,
            items: {
              anyOf: [
                closed(
                  {
                    component: text,
                    code: diagnosticCode,
                    cause: text,
                    message: quoted,
                    fault: { const: "system" },
                  },
                  ["code"],
                ),
                // A component Karst's preview lock refused (`previewLockFailureOf`).
                closed(
                  {
                    component: text,
                    code: {
                      enum: ["KST_PREVIEW_BLOCKS_DATA_ACCESS", "KST_PREVIEW_BLOCKS_UPLOAD_GRANT"],
                    },
                    message: quoted,
                    fault: { const: "user" },
                  },
                  ["component", "code", "fault"],
                ),
              ],
            },
          },
        },
        ["update", "shows", "failures"],
      ),
    },
    notShown: { type: "array", maxItems: 8, items: path },
    serverFailures: {
      type: "array",
      maxItems: 4,
      items: closed({ entry: text, text: quoted }),
    },
    observe: closed({ routes: { type: "array", maxItems: 4, items: path } }),
    omitted: closed(
      {
        pages: positive,
        notShown: positive,
        shows: positive,
        failures: positive,
        serverFailures: positive,
      },
      [],
    ),
  },
  ["outcome"],
);
const mutation = closed(
  {
    revision: { const: 1 },
    target,
    basis,
    status: {
      enum: [
        "saved",
        "unchanged",
        "drafted",
        "refused",
        "uncertain",
        "discarded",
        "confirmation-required",
      ],
    },
    draft,
    savedBasis: basis,
    rendered,
    diagnostics,
    /** A refused result whose diagnostics repeat the previous refused result on this draft. */
    repeat: closed({ note: text, draftUnchanged: { const: true } }, ["note"]),
    /** A drafted `apply_patch` or `source_edit` result: the edit is kept, not saved. */
    note: text,
    replacements: {
      type: "array",
      minItems: 1,
      maxItems: 128,
      // A skipped replacement (KST_REPLACEMENT_SKIPPED) has zero matches; `by` names a `rewritten` or `merged` one's earlier replacement.
      items: closed(
        {
          path,
          replacement: count,
          matches: count,
          changed: count,
          skipped: { enum: ["identical", "rewritten", "merged", "drafted"] },
          by: count,
        },
        ["path", "replacement", "matches", "changed"],
      ),
    },
    /** The paths the request wrote, moved or deleted, then the rest a saved draft changed (`SourceTargetResultV1.paths`). */
    paths: { type: "array", minItems: 1, items: path },
    persistence: { enum: ["ephemeral", "durable"] },
    settledHead: { anyOf: [{ type: "null" }, id("mpr1_b3")] },
    savedHead: { anyOf: [{ type: "null" }, id("mpr1_b3")] },
    rebasedRoot: closed({ from: path, to: path }),
    // Reasons are empty when only misfit rows ask; the person answers misfits. Rename
    // questions ask before misfits; `renames` repeats the answers taken.
    confirmation: closed(
      {
        operationId: { type: "string", minLength: 1 },
        assessmentId: id("aa2_b3"),
        reasons: strings,
        misfits: { type: "array", minItems: 1, items: { $ref: "#/$defs/HistoryShapeMisfitV1" } },
        // Output only, and only beside `misfits`, keyed by listed misfit ids (the parsers check the keys).
        prefilledChoices: {
          type: "object",
          minProperties: 1,
          additionalProperties: { $ref: "#/$defs/HistoryShapeMisfitChoiceV1" },
        },
        renameQuestions: {
          type: "array",
          minItems: 1,
          items: { $ref: "#/$defs/HistoryShapeRenameQuestionV1" },
        },
        renames: {
          type: "object",
          additionalProperties: { $ref: "#/$defs/HistoryShapeRenameAnswerV1" },
        },
      },
      ["operationId", "assessmentId", "reasons"],
    ),
    template: templateOutcome,
    instance: instanceId,
    assembly: changedAssembly,
    removal,
    parts: createdParts,
    covered: { type: "boolean" },
    skippedChecks,
    templates: { type: "array", minItems: 1, items: createSetOutcome },
    attachment: attachmentContract,
    /** An assembly update or upgrade: override addresses of each part it removed, by part key. */
    dropped: { type: "object", additionalProperties: strings },
    modules: { type: "array", minItems: 1, items: moduleChange },
    /** A result too large to send whole: the fields it left out and the diagnostics dropped from its end. */
    omitted: closed({ fields: strings, diagnostics: count }),
  },
  ["revision", "target", "basis", "status", "draft", "diagnostics"],
);
const appText = {
  anyOf: [
    { type: ["string", "null"] },
    closed({ expression: text }),
    closed({ uneditable: { const: "form" } }),
  ],
};
const appFont = { anyOf: [{ enum: Object.keys(APP_FONT_STACKS_V1) }, closed({ stack: text })] };
const appColors = { type: "object", additionalProperties: text };
/** An `app.update`'s settings after it (`AppSettingsReadV1`), served as its entry's `app`. */
const appSettings = closed({
  config: {
    anyOf: [
      closed(Object.fromEntries(APP_CONFIG_FIELDS_V1.map((field) => [field, appText]))),
      closed({ uneditable: { enum: ["missing", "form"] }, path }),
    ],
  },
  theme: {
    anyOf: [
      closed({
        path,
        preset: { anyOf: [{ type: "null" }, { type: "string", pattern: "^[a-z0-9-]+$" }] },
        mode: { enum: [...APP_COLOR_MODES_V1] },
        colors: appColors,
        darkColors: appColors,
        fonts: closed({ body: appFont, heading: appFont }, []),
        radius: { type: ["string", "null"] },
      }),
      closed({
        uneditable: { enum: ["none", "several", "form"] },
        paths: { type: "array", items: path },
      }),
    ],
  },
});
/**
 * The one entry of an `application_write` that ran on the catalog path or was an `app.update` (its `app`): a catalog outcome under
 * `index` and `outcome`. A batch entry's `instance` needs its `root`
 * and its `parts` is a record; this arm's `instance` has only the id and its `parts` is a list. `drafted`: it joined the working draft, or its admission refused and it stayed there.
 */
const routedEntry = closed(
  {
    index: count,
    outcome: { enum: ["changed", "unchanged", "drafted", "refused"] },
    instance: closed({ id: instanceId }),
    name: text,
    declared,
    covered: { type: "boolean" },
    link,
    unrendered: { const: true },
    assembly: changedAssembly,
    parts: createdParts,
    removal: APPLICATION_WRITE_RESULT_PROPERTIES_V1.removal,
    dropped: { type: "object", additionalProperties: strings },
    related: APPLICATION_WRITE_RESULT_PROPERTIES_V1.entries.items.properties.related,
    app: appSettings,
  },
  ["index", "outcome"],
);
/** An `application_write` result: the mutation result with its entries and area problems beside it. */
const applicationMutation = closed(
  {
    ...mutation.properties,
    ...APPLICATION_WRITE_RESULT_PROPERTIES_V1,
    entries: {
      ...APPLICATION_WRITE_RESULT_PROPERTIES_V1.entries,
      items: { anyOf: [APPLICATION_WRITE_RESULT_PROPERTIES_V1.entries.items, routedEntry] },
    },
  },
  mutation.required,
);
const observation = {
  revision: { const: 1 },
  target,
  basis,
  draftBasis: basis,
  draft,
  diagnostics,
  execution,
};
/** A new-collection preset: a literal name, or the slot whose fill names it, with the name it leaves unfilled. */
const collectionPreset = {
  oneOf: [
    closed({ name: text }),
    closed({ nameSlot: text, default: text, titleSlot: text }, ["nameSlot"]),
  ],
};
const templateRef = {
  oneOf: [closed({ library: text }), closed({ project: closed({ path, export: text }) })],
};
const slotKind = {
  enum: [
    "external-reference",
    "literal",
    "field-path",
    "child-template",
    "child-list",
    "scope-binding",
    "expression",
  ],
};
const literalValues = { type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }] } };
const slotLiteral = {
  oneOf: [
    closed({ kind: { enum: ["string", "number", "boolean", "date"] } }, ["kind"]),
    closed({ kind: { const: "union" }, values: literalValues }, ["kind", "values"]),
  ],
};
const slotView = closed(
  {
    id: text,
    kind: slotKind,
    required: { type: "boolean" },
    optionalMember: { const: true },
    type: { type: ["string", "null"] },
    literal: slotLiteral,
    doc: text,
    from: text,
    of: text,
    templates: strings,
    whereFields: {
      type: "array",
      items: closed(
        {
          name: text,
          kind: {
            enum: ["text", "number", "boolean", "enum", "relationship", "date", "blob", "json"],
          },
          required: { type: "boolean" },
          values: strings,
          colors: {
            type: "array",
            items: closed({ value: text, color: text }, ["value", "color"]),
          },
          multiple: { const: true },
        },
        ["name", "kind", "required"],
      ),
    },
    anyAccessor: { const: true },
    anyTemplate: { const: true },
    rowKeys: closed({
      kind: { enum: ["array", "object"] },
      members: {
        type: "array",
        items: closed(
          { name: text, type: text, required: { type: "boolean" }, values: literalValues },
          ["name", "type", "required"],
        ),
      },
    }),
    dependsOn: strings,
    default: text,
    waitingFor: strings,
    candidates: {
      type: "array",
      items: closed(
        {
          value: { oneOf: [{ type: ["string", "number"] }, templateRef] },
          type: text,
          target: text,
          typeChecked: { const: false },
        },
        ["value"],
      ),
    },
    scope: { type: "array", items: closed({ name: text, type: text }) },
  },
  ["id", "kind", "required", "type", "dependsOn"],
);
const instanceStatus = closed({
  integrity: { enum: ["clean", "diverged"] },
  item: { enum: ["resolved", "missing", "version-unavailable"] },
  upgrade: { enum: ["none", "available"] },
});
const instanceRecord = closed(
  {
    id: instanceId,
    item: text,
    version: id("v"),
    seal: id("b3"),
    fills: jsonRecord,
    overrides: jsonRecord,
    assembly: closed({ id: assemblyId, part: text }),
  },
  ["id", "item", "version", "seal", "fills"],
);
/** A member's backlink; `record` appears only when the assembly record it names is missing. */
const instanceAssembly = closed({ id: assemblyId, part: text, record: { const: "missing" } }, [
  "id",
  "part",
]);
const instanceSummary = closed(
  {
    id: instanceId,
    item: text,
    name: text,
    path,
    status: instanceStatus,
    assembly: instanceAssembly,
  },
  ["id", "item", "name", "path", "status"],
);
const instanceRead = closed(
  {
    record: instanceRecord,
    root: closed({ path, name: text }),
    members: { type: "array", items: closed({ key: text, use: count, path, name: text }) },
    status: instanceStatus,
    assembly: instanceAssembly,
  },
  ["record", "root", "members", "status"],
);
/** An assembly as `assembly_list` and `assembly_read` report it; a `present` part no instance carries reads `missing`. */
const assemblyRead = closed({
  id: assemblyId,
  path,
  blueprint: closed({ name: text, version: id("v") }),
  params: jsonRecord,
  integrity: { const: "clean" },
  upgrade: { enum: ["none", "available"] },
  parts: {
    type: "object",
    additionalProperties: closed(
      {
        state: { enum: ["present", "off", "skipped", "detached", "borrowed", "missing"] },
        instance: instanceId,
        placement: jsonRecord,
      },
      ["state"],
    ),
  },
  borrowed: { type: "object", additionalProperties: text },
});
const templateEnvelope = {
  revision: { const: 1 },
  target,
  basis,
  draftBasis: basis,
  draft,
  diagnostics,
};
const paramKind = {
  enum: [
    "collection",
    "fields",
    "field",
    "text",
    "number",
    "enum",
    "toggle",
    "component",
    "labels",
    "fieldNames",
    "json",
  ],
};
const targets = { type: "array", items: { enum: ["project", "program"] } };
const templateSummary = closed(
  {
    kind: { const: "template" },
    template: templateRef,
    description: { type: ["string", "null"] },
    collection: collectionPreset,
    page: closed({ kind: { enum: ["collection", "record", "layout"] } }),
  },
  ["kind", "template", "description"],
);
const blueprintSummary = closed({
  kind: { const: "blueprint" },
  blueprint: text,
  description: text,
  params: {
    type: "array",
    items: closed({ name: text, kind: paramKind, default: json, optional: { const: true } }, [
      "name",
      "kind",
    ]),
  },
  targets,
});
const blueprintParamView = closed(
  {
    name: text,
    kind: paramKind,
    default: json,
    optional: { const: true },
    doc: text,
    of: text,
    kinds: strings,
    values: strings,
    min: { type: "number" },
    max: { type: "number" },
    candidates: {
      type: "array",
      items: closed({ value: { type: ["string", "number"] }, type: text, target: text }, ["value"]),
    },
    waitingFor: strings,
  },
  ["name", "kind"],
);
const blueprintPart = closed(
  {
    part: text,
    template: text,
    placement: { enum: ["route", "module", "component"] },
    when: text,
    path: text,
  },
  ["part", "template", "placement"],
);
/** A library recipe: the blueprint kinds, an area slug and an existing instance. */
const recipeParamKind = { enum: [...paramKind.enum, "area", "instance"] };
const recipeSummary = closed({
  kind: { const: "recipe" },
  recipe: text,
  description: text,
  params: {
    type: "array",
    items: closed({ name: text, kind: recipeParamKind, default: json, optional: { const: true } }, [
      "name",
      "kind",
    ]),
  },
});
const recipeParamView = closed(
  {
    name: text,
    kind: recipeParamKind,
    default: json,
    optional: { const: true },
    doc: text,
    of: text,
    kinds: strings,
    values: strings,
    min: { type: "number" },
    max: { type: "number" },
    holds: text,
    fromArea: { const: true },
    candidates: { type: "array", items: closed({ value: text }) },
    waitingFor: strings,
  },
  ["name", "kind"],
);
const templateRequired = [
  "revision",
  "target",
  "basis",
  "draftBasis",
  "draft",
  "diagnostics",
  "outcome",
];
const observationRequired = [
  "revision",
  "target",
  "basis",
  "draftBasis",
  "draft",
  "diagnostics",
  "outcome",
];

/** The served authored site address `resolve_target` matches name (`served-addresses.schemas.ts`). */
const servedAddress = servedAddressSchemaV1("Query_");
/** The restore result's misfit definitions, which a working-draft confirmation lists alike. */
const misfitDefinitions = Object.fromEntries(
  (
    [
      "HistoryShapeMisfitV1",
      "HistoryShapeMisfitAssessedOptionV1",
      "HistoryShapeMisfitOptionV1",
      "HistoryShapeRenameQuestionV1",
      "HistoryShapeRenameAnswerV1",
    ] as const
  ).map((key) => [key, RESTORE_REVISION_RESULT_SCHEMA_V1.$defs[key]]),
);
const definitions = {
  Json: {
    anyOf: [
      { type: "null" },
      text,
      { type: "number" },
      { type: "boolean" },
      { type: "array", items: json },
      jsonRecord,
    ],
  },
  ...misfitDefinitions,
  HistoryShapeMisfitChoiceV1: {
    anyOf: [
      closed({ action: { const: "map-value" }, to: { type: "string", maxLength: 1024 } }),
      closed({ action: { const: "set-value" }, value: { $ref: "#/$defs/Json" } }),
      ...[
        "remove-value",
        "delete-rows",
        "keep-one",
        "delete-retained-column",
        "delete-removed",
      ].map((action) => closed({ action: { const: action } })),
    ],
  },
};
const result = (...arms: object[]) =>
  Object.freeze({ type: "object", anyOf: [...arms, refusal], $defs: definitions });
const resultWith = (arm: object | readonly object[], facts: Record<string, unknown>) =>
  Object.freeze({
    ...result(...(Array.isArray(arm) ? arm : [arm])),
    $defs: { ...definitions, ...facts },
  });
const SOURCE_TARGET_MUTATION_RESULT_SCHEMA_V1 = result(mutation);
const sourceState = {
  oneOf: [
    closed({ state: { const: "absent" } }),
    closed({ state: { const: "present" }, contentHash: id("b3") }),
  ],
};
const previewEnvelope = { revision: { const: 1 }, target, basis, draft, diagnostics };
const previewRequired = Object.keys(previewEnvelope);
const previewConfirmation = {
  oneOf: [
    closed({ required: { const: false } }),
    closed({ required: { const: true }, reasons: strings }),
  ],
};
/** A `bash` preview's run: its output, cut to fit (`truncated`), and the changed paths not assessed. */
const scriptRun = {
  stdout: text,
  stderr: text,
  exitCode: count,
  truncated: { type: "boolean" },
  discardedPaths: { type: "array", items: path },
};
/**
 * A dry run's result. With `run`, `bash` adds the script's output to every arm, and outcome `ran`
 * is a non-zero exit with nothing assessed; without it, the source grammars' arms.
 */
const previewResult = (run: Record<string, unknown>) =>
  result(
    closed({ ...previewEnvelope, outcome: { enum: ["refused", "unchanged"] }, ...run }, [
      ...previewRequired,
      "outcome",
    ]),
    ...(Object.keys(run).length === 0
      ? []
      : [
          closed({ ...previewEnvelope, outcome: { const: "ran" }, ...run }, [
            ...previewRequired,
            "outcome",
            ...Object.keys(run),
          ]),
        ]),
    closed(
      {
        ...previewEnvelope,
        outcome: { const: "previewed" },
        ...run,
        changed: closed({ created: strings, updated: strings, deleted: strings }),
        sourceChanges: {
          type: "array",
          items: closed({ path, before: sourceState, after: sourceState }),
        },
        sourcePreview: closed({
          items: {
            type: "array",
            items: closed({
              path,
              before: { type: ["string", "null"] },
              after: { type: ["string", "null"] },
            }),
          },
          omittedPaths: strings,
        }),
        assessment: json,
        impact: json,
        confirmation: previewConfirmation,
      },
      [
        ...previewRequired,
        "outcome",
        "changed",
        "sourceChanges",
        "sourcePreview",
        "assessment",
        "confirmation",
      ],
    ),
  );
/** A write tool's result: its own arm has `status` or `rows`; a `dryRun` returns the preview's arms. */
const orDryRun = (write: object, preview: ReturnType<typeof previewResult>) =>
  Object.freeze({ ...preview, anyOf: [write, ...preview.anyOf] });
const SOURCE_WRITE_RESULT_SCHEMA = orDryRun(mutation, previewResult({}));
/** `application_write` with `dryRun`: the preview's envelope and outcomes around the write's entries. */
const applicationDryRun = {
  ...previewEnvelope,
  entries: applicationMutation.properties.entries,
  areaDiagnostics: applicationMutation.properties.areaDiagnostics,
  modules: mutation.properties.modules,
  skippedChecks,
  omitted: mutation.properties.omitted,
};
export const SOURCE_TARGET_RESULT_SCHEMAS_V1: Readonly<Record<string, object>> = Object.freeze({
  apply_patch: SOURCE_WRITE_RESULT_SCHEMA,
  source_edit: SOURCE_WRITE_RESULT_SCHEMA,
  accept_draft: SOURCE_TARGET_MUTATION_RESULT_SCHEMA_V1,
  discard_draft: SOURCE_TARGET_MUTATION_RESULT_SCHEMA_V1,
  set_program_profile: SOURCE_TARGET_MUTATION_RESULT_SCHEMA_V1,
  set_program_attachment: SOURCE_TARGET_MUTATION_RESULT_SCHEMA_V1,
  template_instance_list: result(
    closed(
      {
        ...templateEnvelope,
        outcome: { const: "listed" },
        instances: { type: "array", items: instanceSummary },
      },
      [...templateRequired, "instances"],
    ),
  ),
  template_instance_read: result(
    closed({ ...templateEnvelope, outcome: { const: "read" }, instance: instanceRead }, [
      ...templateRequired,
      "instance",
    ]),
  ),
  assembly_list: result(
    closed(
      {
        ...templateEnvelope,
        outcome: { const: "listed" },
        assemblies: { type: "array", items: assemblyRead },
      },
      [...templateRequired, "assemblies"],
    ),
  ),
  assembly_read: result(
    closed({ ...templateEnvelope, outcome: { const: "read" }, assembly: assemblyRead }, [
      ...templateRequired,
      "assembly",
    ]),
  ),
  template_search: result(
    closed(
      {
        ...templateEnvelope,
        outcome: { const: "listed" },
        templates: {
          type: "array",
          items: { oneOf: [recipeSummary, blueprintSummary, templateSummary] },
        },
      },
      [...templateRequired, "templates"],
    ),
  ),
  template_read: result(
    closed(
      {
        ...templateEnvelope,
        outcome: { const: "read" },
        template: templateRef,
        description: { type: ["string", "null"] },
        collection: collectionPreset,
        page: closed({ kind: { enum: ["collection", "record", "layout"] } }),
        slots: { type: "array", items: slotView },
      },
      [...templateRequired, "template", "description", "slots"],
    ),
    closed(
      {
        ...templateEnvelope,
        outcome: { const: "read" },
        blueprint: text,
        description: text,
        params: { type: "array", items: blueprintParamView },
        parts: { type: "array", items: blueprintPart },
        targets,
      },
      [...templateRequired, "blueprint", "description", "params", "parts", "targets"],
    ),
    closed(
      {
        ...templateEnvelope,
        outcome: { const: "read" },
        recipe: text,
        description: text,
        area: {
          oneOf: [
            closed({ create: text }),
            closed({ of: text, optional: { const: true } }, ["of"]),
          ],
        },
        params: { type: "array", items: recipeParamView },
        entries: {
          type: "array",
          minItems: 1,
          items: { type: "object", properties: { kind: text }, required: ["kind"] },
        },
        keys: { type: "object", additionalProperties: text },
      },
      [...templateRequired, "recipe", "description", "area", "params"],
    ),
  ),
  recover_write: resultWith(
    [
      closed({
        revision: { const: 1 },
        target,
        outcome: { const: "recovered" },
        result: applicationMutation,
      }),
      closed({
        revision: { const: 1 },
        target,
        outcome: { const: "unknown-invocation" },
        result: { type: "null" },
      }),
    ],
    APPLICATION_WRITE_RESULT_DEFINITIONS_V1,
  ),
  source_list: result(
    closed(
      {
        ...observation,
        outcome: { const: "listed" },
        rows: {
          type: "array",
          items: closed({ path, contentHash: id("b3"), utf8Bytes: count, lineCount: count }),
        },
        nextCursor: { type: ["string", "null"] },
      },
      [...observationRequired, "rows", "nextCursor"],
    ),
  ),
  source_read: result(
    closed(
      {
        ...observation,
        outcome: { const: "read" },
        rows: {
          type: "array",
          items: closed({
            path,
            contentHash: id("b3"),
            startLine: positive,
            lineCount: count,
            totalLines: count,
            continues: { type: "boolean" },
            text,
          }),
        },
        nextCursor: { type: ["string", "null"] },
      },
      [...observationRequired, "rows", "nextCursor"],
    ),
  ),
  // One run: its output, the source_edit result of its submitted writes, or the writes not applied.
  bash: orDryRun(
    closed(
      {
        ...observation,
        outcome: { const: "ran" },
        rows: {
          type: "array",
          minItems: 1,
          maxItems: 1,
          items: closed(
            {
              stdout: text,
              stderr: text,
              exitCode: count,
              truncated: { type: "boolean" },
              edit: mutation,
              discardedPaths: { type: "array", items: path },
            },
            ["stdout", "stderr", "exitCode", "truncated"],
          ),
        },
      },
      [...observationRequired, "rows"],
    ),
    previewResult(scriptRun),
  ),
  source_search: result(
    closed(
      {
        ...observation,
        outcome: { const: "searched" },
        rows: {
          type: "array",
          items: closed({
            path,
            contentHash: id("b3"),
            line: positive,
            column: positive,
            endColumn: positive,
            preview: closed({
              text,
              startColumn: positive,
              endColumn: positive,
              completeLine: { type: "boolean" },
            }),
          }),
        },
        nextCursor: { type: ["string", "null"] },
      },
      [...observationRequired, "rows", "nextCursor"],
    ),
  ),
  resolve_target: resultWith(
    closed(
      {
        ...observation,
        outcome: { enum: ["resolved", "ambiguous", "none-fits"] },
        decidedBy: { enum: ["address", "name", "classifier", "no-candidates"] },
        matches: {
          type: "array",
          maxItems: 2,
          items: closed(
            {
              address: { anyOf: [servedAddress.value, SOURCE_ROUTE_REF_SCHEMA_V1] },
              probability: { type: "number", minimum: 0, maximum: 1 },
              kind: { enum: ["jsx-site", "component", "declaration", "route"] },
              label: text,
              module: closed({ path, sourceHash: id("b3") }),
              component: closed({ kind: { const: "component" }, path, name: text }),
            },
            ["address", "probability", "kind", "label", "module"],
          ),
        },
        noneFits: { type: ["number", "null"], minimum: 0, maximum: 1 },
        offered: count,
      },
      [...observationRequired, "decidedBy", "matches", "noneFits", "offered"],
    ),
    servedAddress.definitions,
  ),
  // Each application_read outcome closed over the observation envelope.
  application_read: resultWith(
    Object.values(APPLICATION_READ_RESULT_ARMS_V1).map((arm) =>
      closed({ ...observation, ...arm.properties }, [
        ...new Set([...observationRequired, ...arm.required]),
      ]),
    ),
    APPLICATION_READ_DEFINITIONS_V1,
  ),
  application_write: resultWith(
    [
      applicationMutation,
      closed({ ...applicationDryRun, outcome: { enum: ["refused", "unchanged"] } }, [
        ...previewRequired,
        "outcome",
      ]),
      closed(
        {
          ...applicationDryRun,
          outcome: { const: "previewed" },
          confirmation: previewConfirmation,
        },
        [...previewRequired, "outcome", "confirmation"],
      ),
    ],
    APPLICATION_WRITE_RESULT_DEFINITIONS_V1,
  ),
});
