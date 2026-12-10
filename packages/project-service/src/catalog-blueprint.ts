/**
 * Blueprint expansion. Internal to the catalog-instance module:
 * only it, `placeOn` and the blueprint `template_read` call it.
 *
 * `expandBlueprintV1` validates the parameter values against the blueprint's declarations
 * (KST_BLUEPRINT_PARAM_INVALID), substitutes them at any depth, drops nodes whose `when` toggle is off (a part's `when`
 * may instead name an optional parameter, which keeps it while given) and returns the
 * ordered raw parts, collection parts first. Raw fills keep the generator's derived child keys,
 * name child templates by library name and carry no version pins; `blueprintRequestFillsV1` turns
 * them into the request fill form, whose `{ library }` references take the library's current pins.
 *
 * A `param.field` value is the field's stored key, the value a `field-path` slot takes and
 * `template_read` lists: a link field `owner` is `ownerId`. Whether that field exists is checked by
 * the slot it fills at fill time. A declared `kinds` filter is checked by
 * `blueprintFieldKindRefusalV1` where new parameter values enter (create and an assembly update's
 * `params`), never again for recorded values. A
 * `param.fields` value is an ordered list of `{ name, type, ... }` fields (`fieldListFits`): JSON
 * object keys carry no order, so the list keeps the author's field order through the MCP transport
 * and the assembly record. Collection.fields takes it as its field object (`blueprintFieldObjectV1`),
 * whose `collection-fields` source checks the declarations at fill time.
 *
 * A `param.component` value is `{ module, export }`, filled into an `external-reference` slot as
 * is; the fill refuses a project module that does not export it (KST_TEMPLATE_FILL_SCOPE_MISMATCH). An absent optional
 * parameter leaves every slot it feeds unfilled, and the generator admits it only where those
 * slots are optional.
 *
 * A computed fill (`columnsOf`, `filtersOf`, `multilineOf`) becomes a literal once its parameters have
 * values. Column order reads the collection's declaration in the given files first, which a
 * borrowed collection fixes, so every expansion and read takes those files. `not(toggle)` is the
 * toggle's opposite; `falseUnless(toggle)` is false while the toggle is off and leaves the slot
 * unfilled while it is on; `whileSet(toggle, param)` is the toggle's value while the optional
 * parameter is set and leaves the slot unfilled while it is not.
 */
import type {
  SourceTargetTemplateFillsV1,
  SourceTargetTemplateFillValueV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  collectionStatementFromNode,
  type NormFile,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import {
  collectionFieldRefusalV1,
  moduleStatements,
  relationshipStoredKeyV1,
  type CollectionFieldRefusalV1,
  type JsonValue,
} from "@karst/nf-core";
import type { CatalogInstanceDiagnosticV1 } from "./catalog-instance.js";
import type { ProgramDiagnostic } from "./program-records.js";
import { rewriteParamsV1 } from "./application-write-rewrite.js";
import type {
  LibraryBlueprintChildV1,
  LibraryBlueprintFillV1,
  LibraryBlueprintParamV1,
  LibraryBlueprintPartV1,
  LibraryBlueprintRecordV1,
} from "./blueprints.gen.js";
import { readableLabel } from "@karst/catalog/readable-label";
import { manyToManyCheckV1, manyToManyEntryV1 } from "./many-to-many-entry.js";
import {
  templateSlotPartnerV1,
  templateFieldKindV1,
  templateMultipleEnumReasonV1,
  templateStoredKeyV1,
} from "@karst/nf-transform/template/specialization";

/** A child template of a raw part: its derived key, library template name and raw fills. */
export interface BlueprintRawChildV1 {
  readonly key: string;
  readonly template: string;
  readonly fills: BlueprintRawFillsV1;
}
type BlueprintRawFillV1 =
  | { readonly kind: "literal"; readonly value: JsonValue }
  | { readonly kind: "field-path"; readonly path: readonly string[] }
  | { readonly kind: "scope-binding"; readonly name: string }
  | { readonly kind: "expression"; readonly source: string }
  | { readonly kind: "external-reference"; readonly module: string; readonly export: string }
  | ({ readonly kind: "child-template" } & BlueprintRawChildV1)
  | { readonly kind: "child-list"; readonly items: readonly BlueprintRawChildV1[] };
export type BlueprintRawFillsV1 = Readonly<Record<string, BlueprintRawFillV1>>;

/**
 * Where a part goes, from its root template: a `@page` template is a route, a collection template a
 * module, any other template a component the request places.
 */
export type BlueprintPlacementKindV1 = "route" | "module" | "component";

export interface BlueprintRawPartV1 {
  readonly part: string;
  readonly template: string;
  readonly fills: BlueprintRawFillsV1;
  readonly placement: BlueprintPlacementKindV1;
  /** The parameters that feed each slot of `fills`, by slot address (`BlueprintReadPartV1.fed`). */
  readonly fed: ReadonlyMap<string, readonly string[]>;
  /** The addresses of `fed` a parameter fills directly, whose value is that parameter's. */
  readonly direct: ReadonlySet<string>;
  /**
   * A page whose `list` links to no record page under the parameter defaults
   * (`blueprintPartUnlistedV1`): its placement writes no `info.list`, so `listHref` leaves it out.
   */
  readonly unlisted?: true;
}

export type BlueprintExpansionV1 =
  | {
      readonly ok: true;
      /** Every declared parameter's value, defaults applied; an absent optional parameter has none. */
      readonly params: Readonly<Record<string, JsonValue>>;
      /** Kept parts, collection parts first, otherwise in blueprint order. */
      readonly parts: readonly BlueprintRawPartV1[];
      /** Parts their `when` leaves out, in blueprint order, with where they would go. */
      readonly off: readonly Omit<BlueprintRawPartV1, "fills" | "fed" | "direct">[];
    }
  | { readonly ok: false; readonly diagnostic: CatalogInstanceDiagnosticV1 };

const object = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether `value` is a `param.fields` value: an ordered list of fields, each `{ name, type, ... }`
 * with a unique name and the other members of its `collection()` declaration, and optionally
 * `multiline: true` on a text field. JSON object keys carry no order (the MCP transport and
 * instance records sort them), so the list is what keeps the author's field order.
 */
function fieldListFits(value: JsonValue): boolean {
  if (!Array.isArray(value)) return false;
  const names = new Set<string>();
  return value.every((field) => {
    if (
      !object(field) ||
      typeof field.name !== "string" ||
      field.name === "" ||
      names.has(field.name) ||
      typeof field.type !== "string"
    )
      return false;
    names.add(field.name);
    return field.multiline === undefined || (field.multiline === true && field.type === "text");
  });
}

/**
 * A `param.fields` value as the field object `collection()` takes, in list order: each field's
 * declaration without its `name` and the form-only `multiline` hint. Collection fills, columns and
 * kind checks read it; anything that is not a field list reads as no fields.
 */
export function blueprintFieldObjectV1(
  value: JsonValue | undefined,
): Readonly<Record<string, JsonValue>> {
  if (!Array.isArray(value)) return {};
  return Object.fromEntries(
    value.flatMap((field) => {
      if (!object(field) || typeof field.name !== "string") return [];
      const { name, multiline: _multiline, ...declaration } = field;
      return [[name, declaration]];
    }),
  );
}

/** The `multiline-of` computed fill: the names of a `param.fields` value's multi-line text fields, in list order. */
function blueprintMultilineOfV1(value: JsonValue | undefined): readonly string[] {
  return Array.isArray(value)
    ? value.flatMap((field) =>
        object(field) && field.multiline === true && typeof field.name === "string"
          ? [field.name]
          : [],
      )
    : [];
}

/** Why `value` is not a value of `decl`, or undefined when it is; a recipe checks its blueprint-kind parameters with it. */
export function blueprintParamWrongKindV1(
  decl: LibraryBlueprintParamV1,
  value: JsonValue,
): string | undefined {
  switch (decl.kind) {
    case "collection":
      return typeof value === "string" && value !== "" ? undefined : "a collection name";
    case "field":
      return typeof value === "string" && value !== ""
        ? undefined
        : `a field key of the ${decl.of} collection`;
    case "fields": {
      if (fieldListFits(value)) return undefined;
      const wanted =
        "an ordered list of fields, each { name, type, ... } as collection() declares it with a unique name; multiline: true only on a text field";
      // A field object, as the Collection template's fields fill takes, is shown as the list it
      // would be; its key order is not kept on the way here, so the author orders the list.
      const asList =
        object(value) && Object.values(value).every(object)
          ? JSON.stringify(
              Object.entries(value).map(([name, declaration]) => ({
                name,
                ...(declaration as object),
              })),
            )
          : undefined;
      const names = Array.isArray(value)
        ? value.flatMap((field) =>
            object(field) && typeof field.name === "string" ? [field.name] : [],
          )
        : [];
      const repeated = names.find((name, index) => names.indexOf(name) !== index);
      return asList !== undefined
        ? `${wanted}, not an object of fields: as a list, in the order the fields should appear, ${asList.length > 240 ? `${asList.slice(0, 239)}…` : asList}`
        : repeated === undefined
          ? wanted
          : `${wanted}, not a list that names ${repeated} twice`;
    }
    case "text":
      return typeof value === "string" ? undefined : "a string";
    case "number":
      return typeof value === "number" &&
        Number.isFinite(value) &&
        !(value < (decl.min ?? -Infinity)) &&
        !(value > (decl.max ?? Infinity))
        ? undefined
        : `a number${decl.min === undefined ? "" : ` from ${decl.min}`}${decl.max === undefined ? "" : ` up to ${decl.max}`}`;
    case "enum":
      return typeof value === "string" && decl.values.includes(value)
        ? undefined
        : `one of ${decl.values.join(", ")}`;
    case "toggle":
      return typeof value === "boolean" ? undefined : "true or false";
    case "labels": {
      const wanted = 'an object of labels by field name, such as { "title": "Todo" }';
      if (!object(value)) return wanted;
      const blank = Object.keys(value).find(
        (name) => typeof value[name] !== "string" || (value[name] as string).trim() === "",
      );
      if (blank !== undefined) return `${wanted}; the label for ${blank} is blank or not text`;
      const unknown = Object.keys(value).filter(
        (name) => decl.fields !== undefined && !decl.fields.includes(name),
      );
      return unknown.length === 0
        ? undefined
        : `${wanted}, that names only ${decl.fields!.join(", ")}, not ${unknown.join(", ")}`;
    }
    case "fieldNames":
      return Array.isArray(value) &&
        value.length > 0 &&
        value.every(
          (name, index) => typeof name === "string" && name !== "" && value.indexOf(name) === index,
        )
        ? undefined
        : 'a list of field names, each once, such as ["title", "dueDate"]';
    case "json":
      // The slot it feeds checks the value at fill time.
      return object(value) || Array.isArray(value) ? undefined : "a JSON object or list";
    case "component":
      return object(value) &&
        Object.keys(value).length === 2 &&
        typeof value.module === "string" &&
        value.module !== "" &&
        typeof value.export === "string" &&
        value.export !== ""
        ? undefined
        : "an exported component as { module, export }";
  }
}

type Refusal = { readonly ok: false; readonly diagnostic: CatalogInstanceDiagnosticV1 };

function paramRefusal(
  blueprint: string,
  param: string,
  reason: "unknown" | "kind" | "missing" | "order",
  message: string,
  extra: Readonly<Record<string, readonly string[]>> = {},
): Refusal {
  return {
    ok: false,
    diagnostic: Object.freeze({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      fault: "user" as const,
      message,
      repair: Object.freeze({
        id: "supply-blueprint-param",
        params: Object.freeze({ blueprint, param, reason, ...extra }),
      }),
    }),
  };
}

/**
 * KST_BLUEPRINT_PARAM_INVALID `order` for an assembly update whose field-list parameter reorders the fields the assembly
 * recorded: the collection already declares them in the recorded order, and a part update keeps
 * that declaration order, so the record would disagree with the source. Recorded fields the
 * request keeps must come first, in their recorded order (`order`), new ones after them. That
 * order of the sent entries, each named once, is the list's one reading (`field-order`,
 * KST_APPLICATION_WRITE_REWRITTEN): the update cannot reorder, so only that list saves.
 */
export function blueprintFieldOrderRefusalV1(
  record: LibraryBlueprintRecordV1,
  recorded: Readonly<Record<string, JsonValue>>,
  requested: Readonly<Record<string, JsonValue>>,
): CatalogInstanceDiagnosticV1 | undefined {
  const names = (value: JsonValue | undefined): string[] =>
    !Array.isArray(value)
      ? []
      : value.flatMap((item) =>
          item !== null &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          typeof item.name === "string"
            ? [item.name]
            : [],
        );
  for (const [param, declaration] of Object.entries(record.params)) {
    if (declaration.kind !== "fields" || !Object.hasOwn(requested, param)) continue;
    const given = names(requested[param]);
    const kept = names(recorded[param]).filter((name) => given.includes(name));
    if (kept.every((name, index) => given[index] === name)) continue;
    const refused = paramRefusal(
      record.name,
      param,
      "order",
      `Blueprint parameter ${param} cannot reorder existing fields: list ${kept.join(", ")} first, in that order, then new fields`,
      { order: kept },
    ).diagnostic;
    const sent = requested[param] as readonly JsonValue[];
    if (sent.length !== given.length || new Set(given).size !== given.length) return refused;
    const entry = (name: string) => sent[given.indexOf(name)]!;
    const added = given.filter((name) => !kept.includes(name));
    return Object.freeze({
      ...refused,
      repair: Object.freeze({
        ...refused.repair,
        params: Object.freeze({
          ...refused.repair.params,
          ...rewriteParamsV1({
            sent: sent as JsonValue,
            applied: [...kept, ...added].map(entry),
            rule: "field-order",
            text:
              `${param} lists the existing fields in their recorded order (${kept.join(", ")})` +
              (added.length === 0 ? "" : `, then the new ones (${added.join(", ")})`) +
              ": an assembly update cannot reorder existing fields",
          }),
        }),
      }),
    });
  }
  return undefined;
}

/**
 * `recorded`, an assembly's recorded parameters, without the entries that name a field its
 * collection's declaration in `files` no longer declares, as after a source edit removed the field:
 * each `fields` parameter's entries, and the names of each `labels` and `fieldNames` parameter of
 * it (`createFields`). A parameter the update gives (`given`) stands as given, and a field a given
 * `fields` parameter lists counts as declared: the update adds it again. A collection no module
 * declares keeps its parameters. `stale` names each parameter that left names out, those names and
 * the entries as recorded, in parameter order; `restored` names, by collection, the recorded fields
 * a given `fields` parameter lists again that the declaration no longer declares. Only a field
 * add's update puts them back (its `restores`); any other refuses
 * (`blueprintRemovedFieldRefusalV1`), since a given `fields` may echo the recorded entries.
 */
export function blueprintDeclaredParamsV1(
  record: LibraryBlueprintRecordV1,
  recorded: Readonly<Record<string, JsonValue>>,
  given: Readonly<Record<string, JsonValue>>,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
): {
  readonly params: Readonly<Record<string, JsonValue>>;
  readonly stale: readonly {
    readonly param: string;
    readonly collection: string;
    readonly fields: readonly string[];
    readonly entries: JsonValue;
  }[];
  readonly restored: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const stale: { param: string; collection: string; fields: string[]; entries: JsonValue }[] = [];
  const restored = new Map<string, Set<string>>();
  let params: Record<string, JsonValue> | undefined;
  for (const [collectionParam, fieldsParam] of fieldsParamsOf(record, tableOf)) {
    const collection = given[collectionParam] ?? recorded[collectionParam];
    if (typeof collection !== "string") continue;
    const declared = blueprintDeclaredCollectionV1(files, collection);
    if (declared === undefined) continue;
    const readded =
      given[fieldsParam] === undefined ? {} : blueprintFieldObjectV1(given[fieldsParam]);
    const held = recorded[fieldsParam];
    for (const field of Object.keys(readded))
      if (
        !Object.hasOwn(declared, field) &&
        Array.isArray(held) &&
        held.some((row) => object(row) && row.name === field)
      )
        restored.set(collection, (restored.get(collection) ?? new Set()).add(field));
    const known = (field: string) =>
      [declared, readded].some(
        (fields) =>
          Object.hasOwn(fields, field) ||
          Object.entries(fields).some(
            ([key, spec]) =>
              object(spec) &&
              spec.type === "relationship" &&
              relationshipStoredKeyV1(key) === field,
          ),
      );
    /** `param` as `kept` when `names`, the names its recorded value lists, hold an undeclared one; `left` its entries that do. */
    const keep = (param: string, names: readonly string[], kept: JsonValue, left: JsonValue) => {
      const gone = names.filter((name) => !known(name));
      if (gone.length === 0) return;
      (params ??= { ...recorded })[param] = kept;
      stale.push({ param, collection, fields: gone, entries: left });
    };
    for (const [param, decl] of Object.entries(record.params)) {
      const value = recorded[param];
      if (Object.hasOwn(given, param) || value === undefined) continue;
      if (param === fieldsParam && Array.isArray(value)) {
        const named = (field: JsonValue) =>
          !object(field) || typeof field.name !== "string" || known(field.name);
        keep(
          param,
          value.flatMap((field) =>
            object(field) && typeof field.name === "string" ? [field.name] : [],
          ),
          value.filter(named),
          value.filter((field) => !named(field)),
        );
      } else if (decl.kind === "fieldNames" && decl.of === fieldsParam && Array.isArray(value)) {
        const named = (name: JsonValue) => typeof name !== "string" || known(name);
        keep(
          param,
          value.filter((name): name is string => typeof name === "string"),
          value.filter(named),
          value.filter((name) => !named(name)),
        );
      } else if (decl.kind === "labels" && decl.of === fieldsParam && object(value)) {
        keep(
          param,
          Object.keys(value),
          Object.fromEntries(Object.entries(value).filter(([name]) => known(name))),
          Object.fromEntries(Object.entries(value).filter(([name]) => !known(name))),
        );
      }
    }
  }
  return { params: params ?? recorded, stale, restored };
}

/**
 * The line saying why the field rules (`collectionFieldRefusalV1`) refuse field `name` as an entry
 * gives it (`descriptor`, refused with `refused`): a date stamped on create given `required` or a
 * `default` is told Karst sets it on create; any other rule gives its message.
 */
export function fieldRuleRefusalLineV1(
  name: string,
  descriptor: JsonValue,
  refused: CollectionFieldRefusalV1,
): string {
  return refused.reason === "invalid-stamp" &&
    object(descriptor) &&
    descriptor.stampWhen === "create" &&
    (descriptor.required === true || Object.hasOwn(descriptor, "default"))
    ? `${name} has stampWhen "create": Karst sets it when each record is created, so it takes no required and no default.`
    : `Karst refuses ${name} as this entry gives it: ${refused.message}.`;
}

/**
 * KST_BLUEPRINT_PARAM_INVALID `removed-field` for assembly `id`'s update, whose given parameters
 * (`given`) list fields a source edit removed from their collection's declaration (`readded`, by
 * collection: `blueprintDeclaredParamsV1`'s `restored`). The update may repeat the recorded
 * entries (from the record, or a read made before the source edit) or mean to put the fields back:
 * two readings. The message prints the update without them, which keeps them removed, and the
 * `collection.field.add` of each collection's fields as given, which puts them back, then the
 * update again; a required one without a default must get one (or `required: false`) first, which
 * the message says. A stamped date given `required` or a `default` is put back without them, the
 * one declaration the field rules admit, and the message says why (`fieldRuleRefusalLineV1`) and
 * to leave them out of the update too. Undefined when `readded` is empty.
 */
export function blueprintRemovedFieldRefusalV1(
  record: LibraryBlueprintRecordV1,
  id: string,
  recorded: Readonly<Record<string, JsonValue>>,
  given: Readonly<Record<string, JsonValue>>,
  readded: ReadonlyMap<string, ReadonlySet<string>>,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
  others: boolean,
): CatalogInstanceDiagnosticV1 | undefined {
  if (readded.size === 0) return undefined;
  const kept: Record<string, JsonValue> = { ...given };
  const adds: JsonValue[] = [];
  const names: string[] = [];
  const rows: string[] = [];
  // The put-back fields given a stamp with `required` or a `default`, and why they lose them.
  const stamped: { readonly name: string; readonly line: string }[] = [];
  let first: string | undefined;
  for (const [collectionParam, fieldsParam] of fieldsParamsOf(record, tableOf)) {
    const collection = given[collectionParam] ?? recorded[collectionParam];
    const gone = typeof collection === "string" ? readded.get(collection) : undefined;
    if (gone === undefined || typeof collection !== "string") continue;
    first ??= fieldsParam;
    const listed = given[fieldsParam];
    const out = (row: JsonValue) =>
      object(row) && typeof row.name === "string" && gone.has(row.name);
    if (Array.isArray(listed)) {
      kept[fieldsParam] = listed.filter((row) => !out(row));
      const descriptors = blueprintFieldObjectV1(listed);
      adds.push({
        kind: "collection.field.add",
        collection,
        fields: listed.filter(out).map((row) => {
          // A stamped date given `required` or a `default` is put back without them, which is
          // the one declaration the field rules admit; the message says why.
          const {
            name,
            multiline: _multiline,
            ...descriptor
          } = row as { readonly name: string } & Record<string, JsonValue>;
          const rule = (members: Record<string, JsonValue>) =>
            collectionFieldRefusalV1(
              name,
              members,
              new Set(Object.keys(descriptors).filter((other) => other !== name)),
              undefined,
              descriptors,
            );
          const refused = rule(descriptor);
          if (refused?.reason !== "invalid-stamp") return row;
          const { required: _required, default: _default, ...stamp } = descriptor;
          if (rule(stamp) !== undefined) return row;
          stamped.push({ name, line: fieldRuleRefusalLineV1(name, descriptor, refused) });
          return { name, ...stamp };
        }),
      });
    }
    for (const [param, decl] of Object.entries(record.params)) {
      const value = kept[param];
      if (!("of" in decl) || decl.of !== fieldsParam || value === undefined) continue;
      if (decl.kind === "fieldNames" && Array.isArray(value))
        kept[param] = value.filter((name) => typeof name !== "string" || !gone.has(name));
      else if (decl.kind === "labels" && object(value))
        kept[param] = Object.fromEntries(Object.entries(value).filter(([name]) => !gone.has(name)));
    }
    const fields = [...gone];
    names.push(...fields);
    const module = declaringModule(files, collection);
    rows.push(
      `${fields.join(", ")} of collection ${collection}${module === undefined ? "" : ` (${module})`}`,
    );
  }
  if (first === undefined) return undefined;
  // A required field with no default: its field add, as printed, refuses until it gets one.
  const required = adds.flatMap((add) =>
    object(add) && Array.isArray(add.fields)
      ? add.fields.flatMap((row) =>
          object(row) &&
          row.required === true &&
          row.default === undefined &&
          typeof row.name === "string"
            ? [row.name]
            : [],
        )
      : [],
  );
  const one = names.length === 1;
  const them = one ? "it" : "them";
  const keep: JsonValue = { kind: "assembly.update", id, changes: { params: kept } };
  return Object.freeze({
    code: "KST_BLUEPRINT_PARAM_INVALID",
    fault: "user" as const,
    message: [
      `Your assembly.update of ${id} lists ${rows.join(" and ")} in parameter ${first}, and a source edit removed ${them} from the declaration, so Karst cannot tell whether the update repeats the recorded ${one ? "entry" : "entries"} or puts ${them} back. Nothing was saved.`,
      `To keep ${names.join(", ")} removed, send this assembly.update instead${others ? ", with the entry's other changes" : ""}:`,
      JSON.stringify(keep),
      `To put ${them} back, first send ${adds.length === 1 ? "this collection.field.add" : "these collection.field.add operations"} in an application_write of ${adds.length === 1 ? "its" : "their"} own, then your assembly.update again${
        required.length === 0
          ? ""
          : `. Before it saves, give ${required.join(", ")} a default, or required: false: ${required.length === 1 ? "it is" : "they are"} required, and the records saved without ${required.length === 1 ? "it" : "them"} hold no value`
      }:`,
      ...adds.map((row) => JSON.stringify(row)),
      ...stamped.map((row) => row.line),
      ...(stamped.length === 0
        ? []
        : [
            `So the collection.field.add gives ${stamped.map((row) => row.name).join(", ")} no required and no default; leave them out of ${stamped.length === 1 ? "that field" : "those fields"} in your assembly.update too.`,
          ]),
    ].join("\n"),
    repair: Object.freeze({
      id: "supply-blueprint-param",
      params: Object.freeze({
        blueprint: record.name,
        param: first,
        reason: "removed-field",
        fields: names,
        keep,
        restore: adds,
      }),
    }),
  });
}

/** The path of the module in `files` that declares collection `name`. */
function declaringModule(files: readonly NormFile[], name: string): string | undefined {
  return files.find((file) =>
    moduleStatements(file.nf).some((node) => collectionStatementFromNode(node)?.name === name),
  )?.path;
}

/**
 * KST_BLUEPRINT_PARAM_INVALID `required` for `row`, a refusal of a form slot of assembly `id`'s
 * part for leaving out fields (its `missing` repair param), when a `fieldNames` parameter the part
 * reads (CRUD's `createFields`) leaves out, in `params`, one of those fields, which its
 * collection's declaration in `files` requires with no default and its `fields` parameter lists,
 * as after a `source_edit` made a field required: the forms it feeds cannot create a record. The
 * refusal names the parameter and the fields it leaves out. For a parameter the update gives
 * (`given`), it names the value to set in that entry, so the entry keeps its other changes; for a
 * recorded one, it prints the `assembly.update` that appends the fields, to send first. It also
 * offers the other reading: a default in the declaration. Undefined for any other row.
 */
export function blueprintRequiredUnaskedRefusalV1(
  record: LibraryBlueprintRecordV1,
  id: string,
  params: Readonly<Record<string, JsonValue>>,
  given: Readonly<Record<string, JsonValue>>,
  part: Pick<BlueprintRawPartV1, "fed">,
  row: CatalogInstanceDiagnosticV1,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
): CatalogInstanceDiagnosticV1 | undefined {
  const missing = row.repair.params?.missing;
  if (row.code !== "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" || !Array.isArray(missing))
    return undefined;
  const fieldsParams = new Map(
    [...fieldsParamsOf(record, tableOf)].map(
      ([collection, fields]) => [fields, collection] as const,
    ),
  );
  for (const param of new Set([...part.fed.values()].flat())) {
    const decl = record.params[param];
    const value = params[param];
    if (decl?.kind !== "fieldNames" || decl.of === undefined || !Array.isArray(value)) continue;
    const collection = params[fieldsParams.get(decl.of) ?? ""];
    if (typeof collection !== "string") continue;
    const declared = blueprintDeclaredCollectionV1(files, collection);
    const listed = params[decl.of];
    if (declared === undefined || listed === undefined) continue;
    const named = new Set(value.filter((name): name is string => typeof name === "string"));
    const left = Object.keys(blueprintFieldObjectV1(listed)).filter((field) => {
      const spec = declared[field];
      return (
        spec?.required === true &&
        spec.type !== "join" &&
        !named.has(field) &&
        !(spec.type === "relationship" && named.has(relationshipStoredKeyV1(field)))
      );
    });
    if (!left.some((field) => missing.includes(field))) continue;
    const sent = Object.hasOwn(given, param);
    const amended = [...value, ...left];
    const operation: JsonValue = {
      kind: "assembly.update",
      id,
      changes: { params: { [param]: amended } },
    };
    const one = left.length === 1;
    const fields =
      left.length < 2 ? left.join("") : `${left.slice(0, -1).join(", ")} and ${left.at(-1)}`;
    const module = declaringModule(files, collection);
    const defaulted = `Or, if new records should take a value without asking, give ${one ? `${fields} a default` : `each of ${fields} a default`} in ${one ? "its" : "their"} declaration${module === undefined ? "" : ` in ${module}`} with source_edit, then resend your refused write.`;
    return Object.freeze({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      fault: "user" as const,
      message: (sent
        ? [
            `Collection ${collection} requires ${fields} with no default, and your assembly.update of ${id} leaves ${one ? "it" : "them"} out of parameter ${param}, so the forms it feeds cannot create a record.`,
            `In that assembly.update, set changes.params.${param} to ${JSON.stringify(amended)} and keep its other changes.`,
            defaulted,
          ]
        : [
            `Collection ${collection} requires ${fields} with no default, and parameter ${param} of assembly ${id} leaves ${one ? "it" : "them"} out, so the forms it feeds cannot create a record.`,
            `First send the assembly.update below; it adds ${fields} to ${param}. Then resend your refused write.`,
            JSON.stringify(operation),
            defaulted,
          ]
      ).join("\n"),
      repair: Object.freeze({
        id: "supply-blueprint-param",
        params: Object.freeze({
          blueprint: record.name,
          param,
          reason: "required",
          fields: left,
          ...(sent ? { set: { path: `changes.params.${param}`, value: amended } } : { operation }),
        }),
      }),
    });
  }
  return undefined;
}

/** Arguments of the blueprint tools beside `params`: a parameter of one of these names was given one level too deep. */
const TOOL_ARGUMENTS: ReadonlySet<string> = new Set([
  "template",
  "placements",
  "metadata",
  "target",
  "basis",
  "name",
  "confirmation",
]);

/**
 * KST_BLUEPRINT_PARAM_INVALID `unknown` for every name `values` gives that the blueprint does not declare, in one
 * diagnostic: `param` is the first, `unknown` all of them and `topLevel` those that are tool
 * arguments (`template`, `placements`, `metadata`, `target`, `basis`, `name`, `confirmation`), which belong beside `params`.
 */
function unknownParamsRefusal(
  record: LibraryBlueprintRecordV1,
  values: Readonly<Record<string, JsonValue>>,
): Refusal | undefined {
  const unknown = Object.keys(values).filter((name) => !Object.hasOwn(record.params, name));
  if (unknown.length === 0) return undefined;
  const topLevel = unknown.filter((name) => TOOL_ARGUMENTS.has(name));
  const named =
    unknown.length === 1 ? `parameter ${unknown[0]}` : `parameters ${unknown.join(", ")}`;
  const moved =
    topLevel.length === 0
      ? ""
      : ` ${topLevel.join(" and ")} ${topLevel.length === 1 ? "is a tool argument" : "are tool arguments"}, not ${topLevel.length === 1 ? "a parameter" : "parameters"}: give ${topLevel.length === 1 ? "it" : "them"} at the top level beside params.`;
  return paramRefusal(
    record.name,
    unknown[0]!,
    "unknown",
    `Blueprint ${record.name} has no ${named}; it takes ${Object.keys(record.params).join(", ")}.${moved}`,
    { unknown, ...(topLevel.length === 0 ? {} : { topLevel }) },
  );
}

/**
 * `columnsOf(fields, titleField)`: the title column,
 * then one column per other field of `fields`, each keyed by its stored key
 * (`templateStoredKeyV1`: relationship `owner` is `ownerId`, which shows its label) with a readable
 * header from the field name. A join stores no key and is never a column; there is no `id` column.
 * Fields the collection's declaration names come in its order (`declared`), then fields only
 * `fields` names, in its order.
 */
export function blueprintColumnsOfV1(
  fields: JsonValue,
  title: string,
  declared: readonly string[],
): JsonValue {
  const given = object(fields) ? fields : {};
  const names = [
    ...declared.filter((name) => Object.hasOwn(given, name)),
    ...Object.keys(given).filter((name) => !declared.includes(name)),
  ];
  const shown = names.flatMap((name) => {
    const field = given[name];
    const type = object(field) && typeof field.type === "string" ? field.type : undefined;
    const key = type === undefined ? undefined : templateStoredKeyV1(name, { type });
    return key === undefined ? [] : [{ name, key }];
  });
  const titled = shown.find((field) => field.key === title);
  return [
    { key: title, header: readableLabel(titled?.name ?? title) },
    ...shown
      .filter((field) => field !== titled)
      .map((field) => ({ key: field.key, header: readableLabel(field.name) })),
  ];
}

/**
 * `filtersOf(fields)`: a filter input `{ name, label, kind }` per enum and relationship field in
 * field order, a relationship by its stored key, or undefined when there is none, so the slot stays
 * out. The fill adds an enum's options and colors from the schema.
 */
function blueprintFiltersOfV1(value: JsonValue): JsonValue | undefined {
  const filters = Object.entries(blueprintFieldObjectV1(value)).flatMap(([name, field]) => {
    const type = object(field) ? field.type : undefined;
    return type === "enum" || type === "relationship"
      ? [{ name: templateStoredKeyV1(name, { type })!, label: readableLabel(name), kind: type }]
      : [];
  });
  return filters.length === 0 ? undefined : filters;
}

/**
 * The literal of a computed fill under `params`, or undefined while one of its parameters has no
 * value. `multiline-of` lists the fields parameter's multi-line text fields, `filters-of` its
 * filter inputs. For `columns-of` the field parameter's collection, as `files` declare it, orders
 * the columns first.
 */
function computedValue(
  record: LibraryBlueprintRecordV1,
  fill: Extract<LibraryBlueprintFillV1, { compute: string }>,
  params: Readonly<Record<string, JsonValue>>,
  files: readonly NormFile[],
): JsonValue | undefined {
  if (fill.compute === "not") return params[fill.params[0]] !== true;
  if (fill.compute === "false-unless") return params[fill.params[0]] === true ? undefined : false;
  if (fill.compute === "while-set")
    return params[fill.params[1]] === undefined ? undefined : params[fill.params[0]] === true;
  if (fill.compute !== "columns-of") {
    const value = params[fill.params[0]];
    if (value === undefined) return undefined;
    return fill.compute === "multiline-of"
      ? blueprintMultilineOfV1(value)
      : blueprintFiltersOfV1(value);
  }
  const [fields, title] = fill.params.map((name) => params[name]);
  if (fields === undefined || title === undefined) return undefined;
  const decl = record.params[fill.params[1]];
  const collection = decl?.kind === "field" ? params[decl.of] : undefined;
  const declared =
    typeof collection === "string" ? blueprintDeclaredCollectionV1(files, collection) : undefined;
  return blueprintColumnsOfV1(
    blueprintFieldObjectV1(fields),
    title as string,
    Object.keys(declared ?? {}),
  );
}

/** Whether `value` is `"id"` given to a unique field parameter: the record's id, no field. */
function uniqueFieldIdV1(
  decl: LibraryBlueprintParamV1 | undefined,
  value: JsonValue | undefined,
): boolean {
  return decl?.kind === "field" && decl.unique === true && value === "id";
}

/** The value parameter `name` fills its slots with: none for a unique field parameter's `"id"`. */
function slotValue(
  record: LibraryBlueprintRecordV1,
  name: string,
  params: Readonly<Record<string, JsonValue>>,
): JsonValue | undefined {
  return uniqueFieldIdV1(record.params[name], params[name]) ? undefined : params[name];
}

/**
 * `params` with each left-out `defaultFrom` field parameter whose source parameter has a value set: to that field
 * when that field, in the `fields` value or the collection's declaration, is of its kinds and
 * declared `required: true` and `unique: true`, else `"id"`. Recorded with the assembly, the value
 * stays when the field's declaration changes later.
 */
function uniqueFieldDefaults(
  record: LibraryBlueprintRecordV1,
  params: Readonly<Record<string, JsonValue>>,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
): Readonly<Record<string, JsonValue>> {
  let out: Record<string, JsonValue> | undefined;
  for (const [name, decl] of Object.entries(record.params)) {
    const from = decl.kind === "field" ? params[decl.defaultFrom ?? ""] : undefined;
    if (decl.kind !== "field" || from === undefined || params[name] !== undefined) continue;
    const collection = params[decl.of];
    const fieldsParam = fieldsParamsOf(record, tableOf).get(decl.of);
    const given =
      fieldsParam === undefined ? undefined : blueprintFieldObjectV1(params[fieldsParam]);
    const spec =
      typeof from !== "string"
        ? undefined
        : given !== undefined && Object.hasOwn(given, from)
          ? given[from]
          : typeof collection === "string"
            ? blueprintDeclaredCollectionV1(files, collection)?.[from]
            : undefined;
    const qualifies =
      object(spec) &&
      typeof spec.type === "string" &&
      (decl.kinds === undefined || decl.kinds.includes(spec.type)) &&
      spec.required === true &&
      spec.unique === true;
    (out ??= { ...params })[name] = qualifies ? (from as string) : "id";
  }
  return out ?? params;
}

/**
 * A parameter fill under its value: a field key for a `field-path` slot, the `{ module, export }` of
 * a component for an `external-reference` slot, otherwise a literal, where a `fields` list becomes
 * its field object (only Collection.fields takes one).
 */
function paramFill(
  record: LibraryBlueprintRecordV1,
  fill: Extract<LibraryBlueprintFillV1, { param: string }>,
  value: JsonValue,
): BlueprintRawFillV1 {
  if (fill.kind === "field-path") return { kind: "field-path", path: [value as string] };
  if (fill.kind === "external-reference") {
    const { module, export: name } = value as { readonly module: string; readonly export: string };
    return { kind: "external-reference", module, export: name };
  }
  return {
    kind: "literal",
    value: record.params[fill.param]?.kind === "fields" ? blueprintFieldObjectV1(value) : value,
  };
}

/**
 * Each collection parameter that a collection part pairs with a `fields` parameter: the part's
 * name slot is fed by the one and its `collection-fields` slot by the other.
 */
function fieldsParamsOf(
  record: LibraryBlueprintRecordV1,
  tableOf: (template: string) => TemplateSlotTable | undefined,
): ReadonlyMap<string, string> {
  const pairs = new Map<string, string>();
  for (const part of Object.values(record.parts)) {
    const preset = tableOf(part.template)?.collection;
    const fieldsSlot = tableOf(part.template)?.slots.find(
      (slot) => slot.from === "collection-fields",
    )?.id;
    if (preset === undefined || !("nameSlot" in preset) || fieldsSlot === undefined) continue;
    const name = part.fills[preset.nameSlot];
    const fields = part.fills[fieldsSlot];
    if (name !== undefined && "param" in name && fields !== undefined && "param" in fields)
      pairs.set(name.param, fields.param);
  }
  return pairs;
}

/**
 * KST_BLUEPRINT_PARAM_INVALID: field parameter `param` names `value`, no field of `collection` of
 * its declared `kinds`; `candidates`, when known, are the collection's fields of those kinds.
 */
export function blueprintFieldKindDiagnosticV1(
  blueprint: string,
  param: string,
  decl: Extract<LibraryBlueprintParamV1, { kind: "field" }>,
  collection: string,
  value: string,
  hint?: string,
  candidates?: readonly string[],
): CatalogInstanceDiagnosticV1 {
  const fit =
    candidates === undefined
      ? ""
      : `; fields of those kinds: ${candidates.length === 0 ? "none" : candidates.join(", ")}`;
  return paramRefusal(
    blueprint,
    param,
    "kind",
    `Blueprint ${blueprint} parameter ${param} names ${value}, which is not a field of the ${collection} collection of kind ${decl.kinds!.join(", ")}${fit}${hint === undefined ? "" : `. ${hint}`}`,
  ).diagnostic;
}

/**
 * The `ManyToMany` entry for a field parameter that names one of exactly two relationships of
 * `fields`, a link collection's (a recipe and an ingredient, titled by `recipe`): the link with
 * those sides, its other fields its own, titled by the first of them of a kind the parameter takes,
 * else by an added `note`. Undefined otherwise.
 */
function manyToManyTitleHint(
  fields: Readonly<Record<string, JsonValue>>,
  collection: string,
  value: string,
  kinds: readonly string[],
): string | undefined {
  const links = Object.entries(fields).flatMap(([name, row]) =>
    object(row) && row.type === "relationship" && typeof row.collection === "string"
      ? [{ name, collection: row.collection }]
      : [],
  );
  if (links.length !== 2 || !links.some((link) => link.name === value)) return undefined;
  const own = Object.entries(fields).flatMap(([name, row]) =>
    links.some((link) => link.name === name) ? [] : [{ name, ...(row as object) }],
  ) as Readonly<Record<string, JsonValue>>[];
  const title = own.find((row) =>
    kinds.includes(templateFieldKindV1(row as { type: unknown }) ?? ""),
  );
  const [left, right] = links as [(typeof links)[0], (typeof links)[0]];
  const link = {
    collection,
    left: left.collection,
    right: right.collection,
    leftField: left.name,
    rightField: right.name,
    fields: title === undefined ? [...own, { name: "note", type: "text" }] : own,
    titleField: title === undefined ? "note" : (title.name as string),
  };
  return (
    `A many-to-many link between ${left.collection} and ${right.collection} with its own fields is the ManyToMany recipe: ` +
    `send this entry in place of this one, after the entries that create both, and it lists the links on each side's record page: ` +
    `${JSON.stringify(manyToManyEntryV1(link))}. ${manyToManyCheckV1(link)}`
  );
}

/** How a part of `record` is placed, from its template's table: a collection, a page or a component. */
export function blueprintPartPlacementKindV1(
  record: LibraryBlueprintRecordV1,
  part: string,
  tableOf: (template: string) => TemplateSlotTable | undefined,
): BlueprintPlacementKindV1 {
  const template = record.parts[part]!.template;
  const table = tableOf(template);
  if (table === undefined)
    throw new TypeError(
      `blueprint ${record.name} part ${part} names unknown library template ${template}`,
    );
  return table.collection !== undefined
    ? "module"
    : table.page !== undefined
      ? "route"
      : "component";
}

/**
 * The collection a collection part's fills name and the field object they declare:
 * its preset's name, or its name slot's literal or default, and its `collection-fields`
 * slot's literal. Undefined for a part that is not a collection, or whose name is not given yet.
 */
export function blueprintCollectionOfV1(
  table: TemplateSlotTable,
  fills: BlueprintRawFillsV1,
):
  | {
      readonly name: string;
      readonly nameSlot?: string;
      readonly fieldsSlot?: string;
      readonly fields?: JsonValue;
    }
  | undefined {
  const preset = table.collection;
  if (preset === undefined) return undefined;
  const literal = (slot: string): JsonValue | undefined => {
    const fill = fills[slot];
    return fill?.kind === "literal" ? fill.value : undefined;
  };
  const name = "nameSlot" in preset ? (literal(preset.nameSlot) ?? preset.default) : preset.name;
  const fieldsSlot = table.slots.find((slot) => slot.from === "collection-fields")?.id;
  const fields = fieldsSlot === undefined ? undefined : literal(fieldsSlot);
  return typeof name !== "string"
    ? undefined
    : {
        name,
        ...("nameSlot" in preset ? { nameSlot: preset.nameSlot } : {}),
        ...(fieldsSlot === undefined ? {} : { fieldsSlot }),
        ...(fields === undefined ? {} : { fields }),
      };
}

/** A declared collection field as borrowing compares it: its kind, a link's target and join key, an enum's values, whether it is unique, a number's decimals. */
export interface BlueprintDeclaredFieldV1 {
  readonly type: string;
  readonly decimals?: number;
  /**
   * A number field's members as a collection.field.add of it gives them, decimals left out; only
   * `blueprintBorrowedCollectionV1` reads it, for the borrow refusal's field add.
   */
  readonly descriptor?: Readonly<Record<string, JsonValue>>;
  /** A field neither optional nor defaulted, which a create must give. */
  readonly required?: true;
  readonly collection?: string;
  readonly on?: string;
  readonly values?: readonly string[];
  /** An enum declared `multiple: true`, holding a set of its values. */
  readonly multiple?: true;
  readonly unique?: true;
}

/**
 * The fields of collection `name` as `files` declare it, by authored field name, or undefined when
 * no module declares it. A relationship is its authored field, not its stored `<field>Id` key.
 */
export function blueprintDeclaredCollectionV1(
  files: readonly NormFile[],
  name: string,
  descriptors = false,
): Readonly<Record<string, BlueprintDeclaredFieldV1>> | undefined {
  for (const file of files)
    for (const node of moduleStatements(file.nf)) {
      const statement = collectionStatementFromNode(node);
      if (statement !== null && statement.name === name)
        return declaredFieldsOf(statement, descriptors);
    }
  return undefined;
}

/**
 * The fields of collection `name` as a borrow compares them (`blueprintBorrowRefusalV1`): as
 * `blueprintDeclaredCollectionV1` reads them, each number field with its `descriptor`.
 */
export const blueprintBorrowedCollectionV1 = (
  files: readonly NormFile[],
  name: string,
): Readonly<Record<string, BlueprintDeclaredFieldV1>> | undefined =>
  blueprintDeclaredCollectionV1(files, name, true);

/** The fields a filled collection declaration `node` declares, as `blueprintDeclaredCollectionV1` reads them. */
export function filledCollectionFieldsV1(
  node: Parameters<typeof collectionStatementFromNode>[0],
): Readonly<Record<string, BlueprintDeclaredFieldV1>> {
  const statement = collectionStatementFromNode(node);
  if (statement === null) throw new TypeError("a collection preset fill declares no collection");
  return declaredFieldsOf(statement);
}

function declaredFieldsOf(
  statement: NonNullable<ReturnType<typeof collectionStatementFromNode>>,
  descriptors = false,
): Readonly<Record<string, BlueprintDeclaredFieldV1>> {
  // Declaration order: `statement.fields` keeps it, a relationship under its stored key; joins follow.
  const fields: Record<string, BlueprintDeclaredFieldV1> = {};
  const relations = Object.entries(statement.relations ?? {});
  for (const [field, spec] of Object.entries(statement.fields)) {
    const link = relations.find(
      ([, relation]) => relation.kind === "relationship" && relation.sourceField === field,
    );
    const type = spec.type;
    const required =
      spec.optional !== true && spec.default === undefined ? { required: true as const } : {};
    const relation = link?.[1];
    const unique =
      spec.unique === true || (relation?.kind === "relationship" && relation.unique)
        ? { unique: true as const }
        : {};
    if (link !== undefined)
      fields[link[0]] = {
        type: "relationship",
        collection: link[1].target,
        ...required,
        ...unique,
      };
    else
      fields[field] =
        type.kind === "enum"
          ? { type: "enum", values: type.values, ...required, ...unique }
          : type.kind === "enum-set"
            ? { type: "enum", values: type.values, multiple: true, ...required }
            : {
                type: type.kind === "string" ? "text" : type.kind,
                ...(type.kind === "number" && type.decimals !== undefined
                  ? { decimals: type.decimals }
                  : {}),
                ...required,
                ...unique,
                ...(descriptors && type.kind === "number"
                  ? {
                      descriptor: {
                        type: "number",
                        ...(spec.optional === true ? {} : { required: true }),
                        ...(spec.default === undefined ? {} : { default: spec.default }),
                        ...(spec.unique === true ? { unique: true } : {}),
                      },
                    }
                  : {}),
              };
  }
  for (const [field, relation] of relations) {
    if (relation.kind === "join")
      fields[field] = { type: "join", collection: relation.target, on: relation.on };
  }
  return fields;
}

/**
 * One reason a declared field does not fit an existing collection, as KST_BLUEPRINT_COLLECTION_MISMATCH's
 * `reasons` param lists it: `missing` (the collection has no field of that name; a declared
 * relationship or join adds its target `collection` and `links`, the collection's fields of the
 * same kind to that target; `usedBy` is the blueprint's field parameter naming the field, such as
 * `titleField`), `kind`, `target` and `on` (what the collection `has` against what is
 * `declared`), `values` (the enum values it `lacks`), `unique` (declared unique, and the
 * collection's field is not), or `decimals` (declared, and the collection's number field `has`
 * others or none).
 */
export type BlueprintCollectionFitV1 =
  | {
      readonly field: string;
      readonly reason: "missing";
      readonly collection?: string;
      readonly links?: readonly string[];
      readonly usedBy?: string;
    }
  | {
      readonly field: string;
      readonly reason: "kind" | "target" | "on";
      readonly has: string;
      readonly declared: string;
    }
  | { readonly field: string; readonly reason: "values"; readonly lacks: readonly string[] }
  | { readonly field: string; readonly reason: "unique" }
  | {
      readonly field: string;
      readonly reason: "decimals";
      readonly has?: number;
      readonly declared: number;
      /** The collection's field as a collection.field.add gives it, decimals left out. */
      readonly descriptor: Readonly<Record<string, JsonValue>>;
    };

/**
 * Why `fields` do not fit the existing collection: each field `fields` declares must exist there
 * with the same kind; a relationship or join with the same target, a join with the same `on`, and
 * an enum with at least the declared values, unique where it is declared unique. Required-ness, an
 * undeclared unique, extra enum values and fields `fields` does not declare are ignored. One reason per field, in declaration order; none when they fit.
 * `used` maps a stored key a field parameter names to that parameter.
 */
function collectionFitReasons(
  existing: Readonly<Record<string, BlueprintDeclaredFieldV1>>,
  fields: JsonValue,
  used: Readonly<Record<string, string>> = {},
): readonly BlueprintCollectionFitV1[] {
  const reasons: BlueprintCollectionFitV1[] = [];
  const shown = (value: JsonValue | undefined): string =>
    typeof value === "string" ? value : String(JSON.stringify(value));
  for (const [field, declared] of Object.entries(object(fields) ? fields : {})) {
    const member = (key: string): JsonValue | undefined =>
      object(declared) ? declared[key] : undefined;
    const type = member("type");
    const target = member("collection");
    const actual = existing[field];
    const values = member("values");
    const lacks =
      actual?.type === "enum" && Array.isArray(values)
        ? values.filter((value) => !actual.values!.includes(value as string))
        : [];
    if (actual === undefined) {
      const key = type === "relationship" ? relationshipStoredKeyV1(field) : field;
      const usedBy = Object.hasOwn(used, key) ? used[key] : undefined;
      reasons.push({
        field,
        reason: "missing",
        ...((type === "relationship" || type === "join") && typeof target === "string"
          ? {
              collection: target,
              links: Object.entries(existing)
                .filter(([, other]) => other.type === type && other.collection === target)
                .map(([name]) => name),
            }
          : {}),
        ...(usedBy === undefined ? {} : { usedBy }),
      });
    } else if (
      actual.type !== type ||
      (actual.multiple === true) !== (actual.type === "enum" && member("multiple") === true)
    )
      // A multiple enum's kind reads "multiple enum": an enum of one value is another kind.
      reasons.push({
        field,
        reason: "kind",
        has: templateFieldKindV1(actual)!,
        declared: object(declared)
          ? (templateFieldKindV1(declared as { readonly type: unknown }) ?? shown(type))
          : shown(type),
      });
    else if (
      (actual.type === "relationship" || actual.type === "join") &&
      actual.collection !== target
    )
      reasons.push({ field, reason: "target", has: actual.collection!, declared: shown(target) });
    else if (actual.type === "join" && actual.on !== member("on"))
      reasons.push({ field, reason: "on", has: actual.on!, declared: shown(member("on")) });
    else if (lacks.length > 0)
      reasons.push({ field, reason: "values", lacks: lacks as readonly string[] });
    else if (member("unique") === true && actual.unique !== true)
      reasons.push({ field, reason: "unique" });
    else if (typeof member("decimals") === "number" && actual.decimals !== member("decimals"))
      reasons.push({
        field,
        reason: "decimals",
        ...(actual.decimals === undefined ? {} : { has: actual.decimals }),
        declared: member("decimals") as number,
        descriptor: actual.descriptor ?? { type: "number" },
      });
  }
  return reasons;
}

/**
 * The names a KST_BLUEPRINT_COLLECTION_MISMATCH message gives the request's values: the parameter
 * naming the collection, and for a declared field the parameter it came from. `scalar` marks a
 * parameter whose value is that field's name (a recipe's `relation`); otherwise the parameter is
 * the field list holding it. A name left out reads as the part's own. An assembly `upgrade`, which
 * changes neither, names changing the collection by hand.
 */
export interface BlueprintCollectionNamingV1 {
  readonly collection?: string;
  readonly upgrade?: boolean;
  readonly field?: (
    name: string,
  ) => { readonly param: string; readonly scalar: boolean } | undefined;
}

/**
 * A blueprint's parameters that a collection part's collection name and field list come from:
 * the parameters filling its name and `collection-fields` slots directly. One the part fixes is
 * left out.
 */
export function blueprintCollectionParamsV1(
  record: LibraryBlueprintRecordV1,
  part: string,
  tableOf: (template: string) => Pick<TemplateSlotTable, "collection" | "slots"> | undefined,
): { readonly collection?: string; readonly fields?: string } {
  const node = record.parts[part];
  const table = node === undefined ? undefined : tableOf(node.template);
  const preset = table?.collection;
  if (node === undefined || preset === undefined) return {};
  const param = (slot: string | undefined): string | undefined => {
    const fill = slot === undefined ? undefined : node.fills[slot];
    return fill !== undefined && "param" in fill ? fill.param : undefined;
  };
  const collection = param("nameSlot" in preset ? preset.nameSlot : undefined);
  const fields = param(table!.slots.find((slot) => slot.from === "collection-fields")?.id);
  return {
    ...(collection === undefined ? {} : { collection }),
    ...(fields === undefined ? {} : { fields }),
  };
}

/** The stored keys blueprint `record`'s field parameters name under `params`, each to its parameter. */
export function blueprintFieldParamValuesV1(
  record: LibraryBlueprintRecordV1,
  params: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, string>> {
  const used: Record<string, string> = {};
  for (const [name, decl] of Object.entries(record.params)) {
    const value = params[name];
    if (decl.kind === "field" && typeof value === "string" && !Object.hasOwn(used, value))
      used[value] = name;
  }
  return used;
}

const SCALAR_KINDS: ReadonlySet<string> = new Set(["text", "number", "date", "boolean"]);

/**
 * The message of KST_BLUEPRINT_COLLECTION_MISMATCH `subject` (`Blueprint CRUD part collection`,
 * `Recipe LinkedRecords`, `Template Tasks`) refuses for `reasons` on the existing collection
 * `collection`, `owner` (`the part`, `the template`) naming what declares the fields. Each missing
 * field names its parameter and the collection's fields that already link to its target. When
 * every reason has a fix in the parameters (rename a missing link to an existing one, leave a
 * missing field out of a field list, give a field list's field the collection's kind, target or
 * values), the message numbers those steps for using the collection as it is, then names creating
 * a new one; otherwise it numbers creating a new one, then names changing the collection first.
 */
export function blueprintCollectionMismatchMessageV1(
  subject: string,
  owner: string,
  collection: string,
  reasons: readonly BlueprintCollectionFitV1[],
  naming: BlueprintCollectionNamingV1,
): string {
  const sentences = [`${subject} cannot use the existing collection ${collection}.`];
  const fixes: (string | undefined)[] = [];
  const mismatches: string[] = [];
  const removed: string[] = [];
  /** The borrowed number fields whose declared decimals the collection itself needs. */
  const decimals: Extract<BlueprintCollectionFitV1, { readonly reason: "decimals" }>[] = [];
  /** A missing link whose parameter is its name, with no field to rename it to. */
  let unlinked: { readonly param: string; readonly collection: string } | undefined;
  const Owner = `${owner[0]!.toUpperCase()}${owner.slice(1)}`;
  for (const reason of reasons) {
    const { field } = reason;
    const from = naming.field?.(field);
    const list = from === undefined || from.scalar ? undefined : from.param;
    if (reason.reason !== "missing") {
      mismatches.push(
        reason.reason === "values"
          ? `${field} lacks the values ${reason.lacks.join(", ")}`
          : reason.reason === "unique"
            ? `${field} is not unique (declared unique)`
            : reason.reason === "decimals"
              ? `${field} shows ${reason.has === undefined ? "no fixed" : reason.has} decimals (declared ${reason.declared})`
              : `${field} ${MISMATCH_VERBS[reason.reason]} ${reason.has} (declared ${reason.declared})`,
      );
      if (reason.reason === "decimals") decimals.push(reason);
      fixes.push(
        list === undefined
          ? undefined
          : reason.reason === "unique"
            ? `in ${list}, remove unique from ${field}`
            : reason.reason === "decimals"
              ? `in ${list}, remove decimals from ${field}`
              : reason.reason === "values"
                ? `in ${list}, remove the values ${reason.lacks.join(", ")} from ${field}`
                : reason.reason === "target"
                  ? `in ${list}, set the collection of ${field} to ${reason.has}`
                  : reason.reason === "kind" &&
                      SCALAR_KINDS.has(reason.has) &&
                      SCALAR_KINDS.has(reason.declared)
                    ? `in ${list}, set the type of ${field} to ${reason.has}`
                    : reason.reason === "kind" &&
                        `${reason.has} ${reason.declared}` === "multiple enum enum"
                      ? `in ${list}, add multiple: true to ${field}`
                      : reason.reason === "kind" &&
                          `${reason.has} ${reason.declared}` === "enum multiple enum"
                        ? `in ${list}, remove multiple from ${field}`
                        : undefined,
      );
      continue;
    }
    const links = reason.links ?? [];
    let sentence =
      from?.scalar === true
        ? `${from.param} "${field}" names the ${reason.collection === undefined ? "" : "link "}field ${field}, and the collection ${collection} has no field ${field}.`
        : `${list ?? Owner} declares the field ${field}, and the collection ${collection} has no field ${field}.`;
    if (reason.collection !== undefined && links.length === 0)
      sentence += ` No field of ${collection} links to ${reason.collection}.`;
    else if (reason.collection !== undefined) {
      const stored = links.find((link) => relationshipStoredKeyV1(link) === field);
      sentence +=
        ` ${collection} already links to ${reason.collection} through its field${links.length === 1 ? "" : "s"} ${links.join(" and ")}` +
        (stored === undefined ? "." : ` (${field} is the stored key of ${stored}).`);
    }
    sentences.push(sentence);
    // A field another parameter names (`titleField`) stays: renaming or removing it would leave that parameter naming nothing.
    const fix =
      from === undefined || reason.usedBy !== undefined
        ? undefined
        : links.length > 0
          ? from.scalar
            ? `set ${from.param} to ${links.map((link) => `"${link}"`).join(" or ")}`
            : `in ${from.param}, rename the field ${field} to ${links.join(" or ")}`
          : from.scalar
            ? undefined
            : `remove ${field} from ${from.param}`;
    if (fix?.startsWith("remove ") === true) removed.push(field);
    fixes.push(fix);
    if (from?.scalar === true && links.length === 0 && reason.collection !== undefined)
      unlinked = { param: from.param, collection: reason.collection };
  }
  if (mismatches.length > 0) sentences.push(`In ${collection}, ${mismatches.join("; ")}.`);
  // One field add sets them all: two adds of one collection in one write conflict.
  if (decimals.length > 0) {
    const shown = decimals.map(
      (row, at) => `${row.field} with ${row.declared}${at === 0 ? " decimals" : ""}`,
    );
    const add = {
      kind: "collection.field.add",
      collection,
      fields: decimals.map((row) => ({
        name: row.field,
        ...row.descriptor,
        decimals: row.declared,
      })),
    };
    sentences.push(
      `To show ${shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`} in ${collection}, send ${JSON.stringify(add)} in the same application_write before this entry.`,
    );
  }
  // Fields declared unique that the collection does not hold unique: making them unique there
  // comes first. With parameter fixes (a blueprint's fields), dropping unique from the request is
  // second; without (a recipe's link), the declaration alone holds the rule, and sending the entry
  // again would expand it over the collection a second time.
  const unique = reasons.flatMap((reason) => (reason.reason === "unique" ? [reason.field] : []));
  const onlyUnique =
    naming.upgrade !== true && unique.length > 0 && unique.length === reasons.length;
  const fixed = fixes.every((fix) => fix !== undefined);
  if (onlyUnique)
    sentences.push(
      `To keep ${unique.length === 1 ? "it" : "them"} unique, add unique: true to ${unique.join(" and ")} in the ${collection} declaration by source_edit` +
        (fixed
          ? ", then send the request again."
          : `; that alone makes ${unique.length === 1 ? "the link" : "them"} unique, so leave this entry out.`),
    );
  const fresh =
    naming.collection === undefined
      ? `give ${owner}'s collection a name no collection has`
      : `set ${naming.collection} to a name no collection has`;
  if (naming.upgrade === true)
    sentences.push(
      `To upgrade, first change the fields of ${collection} by hand so they fit, then send the request again.`,
    );
  else if (fixed) {
    const steps = [...(fixes as string[]), "send the request again"];
    sentences.push(
      `To use ${collection} as it is${removed.length === 0 ? "" : `, without ${removed.join(" and ")}`}: ` +
        `${steps.map((step, at) => `${at + 1}. ${step}`).join("; ")}.`,
      `To create a new collection instead, ${fresh}; ${collection} then stays unused.`,
    );
  } else {
    sentences.push(
      `To create a new collection: 1. ${fresh}; 2. send the request again; ${collection} then stays unused.`,
    );
    if (!onlyUnique)
      sentences.push(
        unlinked !== undefined && reasons.length === 1
          ? `To use ${collection} instead, first add to ${collection} a field that links to ${unlinked.collection}, then set ${unlinked.param} to that field's name and send the request again.`
          : `To use ${collection} instead, first change its fields by hand so they fit.`,
      );
  }
  return sentences.join(" ");
}

const MISMATCH_VERBS = { kind: "is", target: "links to", on: "joins on" } as const;

/**
 * KST_BLUEPRINT_PLACEMENT_INVALID `part-off`: a placement for `part`, which the create's or
 * upgrade's parameters leave out (its `when` toggle false, or its optional parameter not given),
 * so the write would create nothing there. `sibling`, a kept part of the same template with no
 * placement, leads as the part to place there instead: `withListPage: false` with `boardField`
 * is the documented board-only CRUD. `at` is where the request holds params and placements:
 * `changes.` in an `assembly.update`.
 */
export function blueprintPartOffRefusalV1(
  record: LibraryBlueprintRecordV1,
  part: string,
  sibling?: string,
  at: "" | "changes." = "",
): CatalogInstanceDiagnosticV1 {
  const param = record.parts[part]!.when!;
  const toggle = record.params[param]?.kind === "toggle";
  const params = `${at}params`;
  const placements = `${at}placements`;
  const on = toggle ? `set ${params}.${param} to true` : `give ${params}.${param}`;
  return Object.freeze({
    code: "KST_BLUEPRINT_PLACEMENT_INVALID",
    fault: "user" as const,
    message: [
      `Blueprint ${record.name} part ${part} is off, since its parameter ${param} is ${toggle ? "false" : "not given"}, so ${placements}.${part} places nothing.`,
      sibling === undefined
        ? `To create part ${part} there, ${on} and send the write again; otherwise remove ${placements}.${part}.`
        : `To put part ${sibling} there, rename ${placements}.${part} to ${placements}.${sibling} and send the write again; to create part ${part} there instead, ${on} and keep ${placements}.${part}.`,
      `Check: the status is "saved" and the entry's assembly.parts lists every part you placed.`,
    ].join(" "),
    repair: Object.freeze({
      id: "fix-assembly-placement",
      params: Object.freeze({ blueprint: record.name, part, reason: "part-off", param }),
    }),
  });
}

/**
 * Whether a collection part may borrow the existing collection `collection`: its declared
 * `fields` fit it (`collectionFitReasons`). A refusal is KST_BLUEPRINT_COLLECTION_MISMATCH naming
 * each missing or mismatched field, and `params`, the blueprint parameters the part's collection
 * and fields come from (`blueprintCollectionParamsV1`) and the stored keys its field parameters
 * name (`blueprintFieldParamValuesV1`), or `upgrade` for an assembly upgrade's check.
 */
export function blueprintBorrowRefusalV1(
  blueprint: string,
  part: string,
  collection: string,
  existing: Readonly<Record<string, BlueprintDeclaredFieldV1>>,
  fields: JsonValue,
  params:
    | {
        readonly collection?: string;
        readonly fields?: string;
        readonly used?: Readonly<Record<string, string>>;
      }
    | { readonly upgrade: true } = {},
): CatalogInstanceDiagnosticV1 | undefined {
  const reasons = collectionFitReasons(existing, fields, "used" in params ? params.used : {});
  if (reasons.length === 0) return undefined;
  const list = "fields" in params ? params.fields : undefined;
  const upgrade = "upgrade" in params;
  return Object.freeze({
    code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
    fault: "user" as const,
    message: blueprintCollectionMismatchMessageV1(
      `Blueprint ${blueprint} part ${part}`,
      upgrade ? "the new version's part" : "the part",
      collection,
      reasons,
      {
        ...("collection" in params && params.collection !== undefined
          ? { collection: params.collection }
          : {}),
        ...(list === undefined ? {} : { field: () => ({ param: list, scalar: false }) }),
        ...(upgrade ? { upgrade } : {}),
      },
    ),
    repair: Object.freeze({
      id: "fix-blueprint-collection",
      params: Object.freeze({
        blueprint,
        part,
        collection,
        fields: Object.freeze(reasons.map((row) => row.field)),
        reasons: Object.freeze(reasons),
      }),
    }),
  });
}

/**
 * Whether a collection preset fill of `template` may reuse the existing collection `collection`
 * its name names: the filled declaration's `fields` fit it as a borrowed blueprint part's must
 * (`collectionFitReasons`). A refusal is KST_BLUEPRINT_COLLECTION_MISMATCH naming each missing or mismatched field.
 */
export function templateCollectionReuseRefusalV1(
  template: string,
  collection: string,
  existing: Readonly<Record<string, BlueprintDeclaredFieldV1>>,
  fields: Readonly<Record<string, BlueprintDeclaredFieldV1>>,
): CatalogInstanceDiagnosticV1 | undefined {
  const reasons = collectionFitReasons(existing, fields as unknown as JsonValue);
  if (reasons.length === 0) return undefined;
  return Object.freeze({
    code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
    fault: "user" as const,
    message: blueprintCollectionMismatchMessageV1(
      `Template ${template}`,
      "the template",
      collection,
      reasons,
      {},
    ),
    repair: Object.freeze({
      id: "fix-blueprint-collection",
      params: Object.freeze({
        template,
        collection,
        fields: Object.freeze(reasons.map((row) => row.field)),
        reasons: Object.freeze(reasons),
      }),
    }),
  });
}

/**
 * KST_BLUEPRINT_COLLECTION_MISMATCH of an assembly upgrade whose borrowed part `part` cannot use
 * the collection `collection` for a reason outside the field fit: `detail`, which says what to do.
 */
export function blueprintBorrowDiagnosticV1(
  blueprint: string,
  part: string,
  collection: string,
  detail: string,
): CatalogInstanceDiagnosticV1 {
  return Object.freeze({
    code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
    fault: "user" as const,
    message: `Blueprint ${blueprint} part ${part} cannot use the existing collection ${collection}: ${detail}`,
    repair: Object.freeze({
      id: "fix-blueprint-collection",
      params: Object.freeze({ blueprint, part, collection, fields: Object.freeze([]) }),
    }),
  });
}

/**
 * Every declared parameter's value, defaults applied. An absent optional parameter is left
 * out; `partial` leaves out any parameter without a value or default instead of refusing, as
 * `template_read` takes parameters one at a time.
 */
function blueprintParamValues(
  record: LibraryBlueprintRecordV1,
  values: Readonly<Record<string, JsonValue>>,
  partial: boolean,
): { readonly ok: true; readonly params: Readonly<Record<string, JsonValue>> } | Refusal {
  const unknown = unknownParamsRefusal(record, values);
  if (unknown !== undefined) return unknown;
  const params: Record<string, JsonValue> = {};
  for (const [name, decl] of Object.entries(record.params)) {
    // null is not given: an update unsets an optional parameter with it, or restores the default.
    const value =
      Object.hasOwn(values, name) && values[name] !== null
        ? values[name]!
        : "default" in decl
          ? (decl.default as JsonValue | undefined)
          : undefined;
    if (value === undefined) {
      if (partial || decl.optional === true) continue;
      return paramRefusal(
        record.name,
        name,
        "missing",
        `Blueprint ${record.name} needs parameter ${name}, which has no default`,
      );
    }
    const expected = blueprintParamWrongKindV1(decl, value);
    if (expected !== undefined)
      return paramRefusal(
        record.name,
        name,
        "kind",
        `Blueprint ${record.name} parameter ${name} must be ${expected}`,
      );
    params[name] = value;
  }
  for (const [name, decl] of Object.entries(record.params)) {
    if ((decl.kind !== "labels" && decl.kind !== "fieldNames") || decl.of === undefined) continue;
    const refused = fieldNamesRefusal(record.name, name, decl, params[name], params[decl.of]);
    if (refused !== undefined) return refused;
  }
  return { ok: true, params };
}

/**
 * KST_BLUEPRINT_PARAM_INVALID `kind` for a `labels` or `fieldNames` value naming what its `fields`
 * value does not declare (a link by its field name or stored key), or a `fieldNames` value leaving
 * out a field the form needs: required, with no default, and not stamped (a stamped date given
 * `required` is left to the field rules, which refuse it as `invalid-stamp`).
 */
function fieldNamesRefusal(
  blueprint: string,
  name: string,
  decl: Extract<LibraryBlueprintParamV1, { kind: "labels" | "fieldNames" }>,
  value: JsonValue | undefined,
  fields: JsonValue | undefined,
): Refusal | undefined {
  if (value === undefined || fields === undefined) return undefined;
  const declared = blueprintFieldObjectV1(fields);
  const known = (field: string) =>
    Object.hasOwn(declared, field) ||
    Object.entries(declared).some(
      ([key, spec]) =>
        object(spec) && spec.type === "relationship" && relationshipStoredKeyV1(key) === field,
    );
  const names = decl.kind === "labels" ? Object.keys(value as object) : (value as string[]);
  const unknown = names.filter((field) => !known(field));
  if (unknown.length > 0)
    return paramRefusal(
      blueprint,
      name,
      "kind",
      `Blueprint ${blueprint} parameter ${name} names ${unknown.join(", ")}, which the ${decl.of} parameter does not declare; use only ${Object.keys(declared).join(", ")}`,
    );
  if (decl.kind === "labels") return undefined;
  const asked = new Set(
    names.map((field) =>
      Object.hasOwn(declared, field)
        ? field
        : (Object.keys(declared).find((key) => relationshipStoredKeyV1(key) === field) ?? field),
    ),
  );
  const left = Object.entries(declared)
    .filter(
      ([key, spec]) =>
        object(spec) &&
        spec.required === true &&
        spec.default === undefined &&
        spec.type !== "join" &&
        // Karst writes a stamped date; one given `required` is the field rules' refusal.
        !Object.hasOwn(spec, "stampWhen") &&
        !asked.has(key),
    )
    .map(([key]) => key);
  return left.length === 0
    ? undefined
    : paramRefusal(
        blueprint,
        name,
        "kind",
        left.length === 1
          ? `Blueprint ${blueprint} parameter ${name} leaves out ${left[0]}, which is required and has no default: add ${left[0]} to ${name}, or give it a default in ${decl.of}`
          : `Blueprint ${blueprint} parameter ${name} leaves out ${left.join(", ")}, which are required and have no default: add them to ${name}, or give them a default in ${decl.of}`,
      );
}

/** One part as `template_read` of a blueprint reads it. */
export interface BlueprintReadPartV1 {
  readonly part: string;
  readonly template: string;
  /** Raw fills with the known parameter values; a slot fed by a parameter without a value is left out, and `when` keeps every node. */
  readonly fills: BlueprintRawFillsV1;
  /**
   * The parameters that feed each slot, by its `template_read` slot address (`list/titleField`,
   * `list/rowActions[0]/rowId`): one, or several for a computed fill (`list/columns`: fields, titleField).
   */
  readonly fed: ReadonlyMap<string, readonly string[]>;
  /** The addresses of `fed` a parameter fills directly (`BlueprintRawPartV1.direct`). */
  readonly direct: ReadonlySet<string>;
}

export type BlueprintReadV1 =
  | {
      readonly ok: true;
      /** The supplied values and defaults. */
      readonly params: Readonly<Record<string, JsonValue>>;
      /** Every part, in blueprint order. */
      readonly parts: readonly BlueprintReadPartV1[];
      /**
       * Each parameter's first slot, in part order and depth first; a toggle that only keeps nodes
       * feeds none, and computed fills and collection titles count for none.
       */
      readonly first: ReadonlyMap<string, { readonly part: string; readonly address: string }>;
      /** Every library template the parts name at any depth, `when` nodes included (the classifier's preference). */
      readonly templates: ReadonlySet<string>;
    }
  | Refusal;

/**
 * The parts of `record` under partial parameter `values` for `template_read`: supplied values are checked as at create (KST_BLUEPRINT_PARAM_INVALID) and substituted with the defaults; a
 * parameter without either is left out, so the slots it feeds read as unfilled. With `tableOf`, a
 * `defaultFrom` parameter takes its value as a create would (`uniqueFieldDefaults`).
 */
export function readBlueprintV1(
  record: LibraryBlueprintRecordV1,
  values: Readonly<Record<string, JsonValue>>,
  files: readonly NormFile[],
  tableOf?: (template: string) => TemplateSlotTable | undefined,
): BlueprintReadV1 {
  const valued = blueprintParamValues(record, values, true);
  if (!valued.ok) return valued;
  const params =
    tableOf === undefined
      ? valued.params
      : uniqueFieldDefaults(record, valued.params, tableOf, files);
  const first = new Map<string, { readonly part: string; readonly address: string }>();
  const templates = new Set<string>();
  const parts = Object.entries(record.parts).map(([part, node]): BlueprintReadPartV1 => {
    templates.add(node.template);
    const fed = new Map<string, readonly string[]>();
    const direct = new Set<string>();
    const fills = (
      raw: { readonly [slot: string]: LibraryBlueprintFillV1 },
      prefix: string,
    ): BlueprintRawFillsV1 => {
      const out: Record<string, BlueprintRawFillV1> = {};
      for (const [slot, fill] of Object.entries(raw)) {
        const address = `${prefix}${slot}`;
        if ("compute" in fill) {
          // Unfilled until every parameter it reads has a value.
          fed.set(address, fill.params);
          const value = computedValue(record, fill, params, files);
          if (value !== undefined) out[slot] = { kind: "literal", value };
        } else if ("param" in fill) {
          fed.set(address, [fill.param]);
          direct.add(address);
          // A field parameter's literal fill is a collection title (the generator admits no other);
          // like a computed fill it is not the parameter's first slot, so part order cannot move it.
          const title = fill.kind === "literal" && record.params[fill.param]?.kind === "field";
          if (!title && !first.has(fill.param)) first.set(fill.param, { part, address });
          const value = slotValue(record, fill.param, params);
          if (value !== undefined) out[slot] = paramFill(record, fill, value);
        } else if (fill.kind === "child-template") {
          templates.add(fill.template);
          out[slot] = {
            kind: "child-template",
            key: fill.key,
            template: fill.template,
            fills: fills(fill.fills, `${address}/`),
          };
        } else if (fill.kind === "child-list") {
          out[slot] = {
            kind: "child-list",
            items: fill.items.map((item, index) => {
              templates.add(item.template);
              return {
                key: item.key,
                template: item.template,
                fills: fills(item.fills, `${address}[${index}]/`),
              };
            }),
          };
        } else {
          out[slot] = fill;
        }
      }
      return out;
    };
    return { part, template: node.template, fills: fills(node.fills, ""), fed, direct };
  });
  return { ok: true, params, parts, first, templates };
}

/**
 * The first field parameter whose value names a field outside its declared `kinds`. Call it
 * only where values enter (create, an assembly update's `params`) with the validated parameters of the
 * expansion; recorded values are not checked again. With `changed`, only field parameters whose
 * own value, collection or that collection's `fields` value the request gives are checked.
 *
 * The field is read in the blueprint's `fields` value for its collection first (an assembly update may
 * add the field it names), then in the collection's declaration in `files`; the refusal lists the
 * fields of those kinds. The row key `id`, which has no kind, refuses too. A key neither declares is
 * left to the slot it fills, which reads the candidate schema (an earlier entry of the write may add
 * the field), and so are a field whose type is no field type and a collection declared in neither.
 */
export function blueprintFieldKindRefusalV1(
  record: LibraryBlueprintRecordV1,
  params: Readonly<Record<string, JsonValue>>,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
  changed?: ReadonlySet<string>,
): CatalogInstanceDiagnosticV1 | undefined {
  const pairs = fieldsParamsOf(record, tableOf);
  // A field's kind is its type, or "multiple enum", which no parameter's kinds name.
  const kindOf = (spec: unknown): string | undefined =>
    object(spec as JsonValue) ? templateFieldKindV1(spec as { readonly type: unknown }) : undefined;
  const kindIn = (declared: unknown, key: string): string | undefined =>
    object(declared as JsonValue)
      ? Object.entries(declared as Readonly<Record<string, unknown>>).flatMap(([field, spec]) => {
          const type = (spec as { readonly type?: unknown } | null)?.type;
          return typeof type === "string" && templateStoredKeyV1(field, { type }) === key
            ? [kindOf(spec)!]
            : [];
        })[0]
      : undefined;
  for (const [name, decl] of Object.entries(record.params)) {
    const value = params[name];
    if (
      decl.kind !== "field" ||
      decl.kinds === undefined ||
      typeof value !== "string" ||
      typeof params[decl.of] !== "string" ||
      uniqueFieldIdV1(decl, value)
    )
      continue;
    const fieldsParam = pairs.get(decl.of);
    if (
      changed !== undefined &&
      !changed.has(name) &&
      !changed.has(decl.of) &&
      (fieldsParam === undefined || !changed.has(fieldsParam))
    )
      continue;
    const collection = params[decl.of] as string;
    const fields =
      fieldsParam === undefined ? undefined : blueprintFieldObjectV1(params[fieldsParam]);
    const declared = blueprintDeclaredCollectionV1(files, collection);
    if (fields === undefined && declared === undefined) continue;
    const kind = kindIn(fields, value) ?? kindIn(declared, value);
    // One of a link collection's two relationships, named by its own name, refuses here with the
    // ManyToMany entry.
    const link =
      kind === undefined && fields !== undefined && !decl.kinds.includes("relationship")
        ? manyToManyTitleHint(fields, collection, value, decl.kinds)
        : undefined;
    if (link !== undefined)
      return blueprintFieldKindDiagnosticV1(record.name, name, decl, collection, value, link);
    // Any other name no field holds may be a field an earlier entry of the write adds: the slot it
    // fills refuses it against the candidate schema (`blueprintFieldCandidatesDiagnosticV1`).
    if (kind === undefined && value !== "id") continue;
    // A type that is no field type is the field's to fix: its fill refuses it.
    const multiple = kind === "multiple enum";
    if (
      kind !== undefined &&
      !multiple &&
      !decl.kinds.includes(kind) &&
      collectionFieldRefusalV1("field", { type: kind }, new Set())?.reason === "invalid-type"
    )
      continue;
    if (kind === undefined || !decl.kinds.includes(kind)) {
      // The fields of those kinds, the fields value's first, then the declaration's others.
      const fit = [
        ...new Set(
          [fields, declared].flatMap((source) =>
            Object.entries((source ?? {}) as Readonly<Record<string, unknown>>).flatMap(
              ([field, spec]) => {
                const type = kindOf(spec);
                return type !== undefined && decl.kinds!.includes(type) ? [field] : [];
              },
            ),
          ),
        ),
      ];
      return blueprintFieldKindDiagnosticV1(
        record.name,
        name,
        decl,
        collection,
        value,
        multiple ? templateMultipleEnumReasonV1(value, "parameter") : undefined,
        fit,
      );
    }
    // A unique field parameter (a slug) names one record by its value, so every record has one.
    const given = object(fields?.[value] ?? null) ? (fields![value] as object) : undefined;
    const spec = (given ?? declared?.[value]) as
      | { readonly required?: unknown; readonly unique?: unknown }
      | undefined;
    if (
      decl.unique === true &&
      spec !== undefined &&
      (spec.required !== true || spec.unique !== true)
    )
      return paramRefusal(
        record.name,
        name,
        "kind",
        given !== undefined
          ? `Blueprint ${record.name} parameter ${name} names ${value}, which needs required: true and unique: true, so each record has one value and no two share it; give it in ${fieldsParam} as ${JSON.stringify({ name: value, ...given, required: true, unique: true })}${decl.defaultFrom === undefined ? "" : ', or "id"'}`
          : `Blueprint ${record.name} parameter ${name} names ${value}, which the ${collection} collection declares without required: true and unique: true; no collection.field.add or assembly.update changes an existing field, so add both to its declaration with source_edit (the save refuses while two records share a value or one has none), or name another field${decl.defaultFrom === undefined ? "" : ', or "id"'}`,
      ).diagnostic;
  }
  return undefined;
}

/**
 * Whether a node whose `when` names `when` is kept under `params`: a toggle keeps it while on, an
 * optional parameter while it has a value (a part's or a child's `when`); no `when` always keeps it.
 */
export function blueprintKeepsV1(
  record: LibraryBlueprintRecordV1,
  when: string | undefined,
  params: Readonly<Record<string, JsonValue>>,
): boolean {
  if (when === undefined) return true;
  return record.params[when]?.kind === "toggle"
    ? params[when] === true
    : params[when] !== undefined;
}

/**
 * Whether a collection page part's `list` is a RecordList whose `titleLinks` is false under the
 * blueprint's parameter defaults: a constant false, or `falseUnless` a toggle that defaults off
 * (CRUD's `readOnly`, a public page whose titles link only by choice). Its record page returns to
 * the list pages whose titles link by default. Whether it is one does not follow the given
 * parameters, since an update that turns a toggle on or off rewrites no route's `info.list`.
 */
function blueprintPartUnlistedV1(
  record: LibraryBlueprintRecordV1,
  node: LibraryBlueprintPartV1,
  tableOf: (template: string) => TemplateSlotTable | undefined,
): boolean {
  if (tableOf(node.template)?.page?.kind !== "collection") return false;
  const list = node.fills.list;
  if (list?.kind !== "child-template" || list.template !== "RecordList") return false;
  const links = list.fills.titleLinks;
  if (links === undefined) return false;
  if ("value" in links) return links.value === false;
  if (!("compute" in links) || links.compute !== "false-unless") return false;
  const toggle = record.params[links.params[0]];
  return toggle?.kind === "toggle" && !toggle.default;
}

/**
 * `params` with each relationship field parameter (`kinds: ["relationship"]`) that names the
 * relationship (`class`) given as its stored key (`classId`), which the slots it fills read. The
 * field is looked up as `blueprintFieldKindRefusalV1` looks it up; any other value is kept.
 */
function relationshipKeyedParams(
  record: LibraryBlueprintRecordV1,
  params: Readonly<Record<string, JsonValue>>,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
): Readonly<Record<string, JsonValue>> {
  let out: Record<string, JsonValue> | undefined;
  let pairs: ReadonlyMap<string, string> | undefined;
  for (const [name, decl] of Object.entries(record.params)) {
    const value = params[name];
    if (
      decl.kind !== "field" ||
      decl.kinds === undefined ||
      decl.kinds.some((kind) => kind !== "relationship") ||
      typeof value !== "string" ||
      typeof params[decl.of] !== "string"
    )
      continue;
    pairs ??= fieldsParamsOf(record, tableOf);
    const fieldsParam = pairs.get(decl.of);
    const fields =
      fieldsParam === undefined ? undefined : blueprintFieldObjectV1(params[fieldsParam]);
    const declared = blueprintDeclaredCollectionV1(files, params[decl.of] as string);
    const field =
      fields !== undefined && Object.hasOwn(fields, value)
        ? fields[value]
        : declared !== undefined && Object.hasOwn(declared, value)
          ? declared[value]
          : undefined;
    if (object(field) && field.type === "relationship")
      (out ??= { ...params })[name] = relationshipStoredKeyV1(value);
  }
  return out ?? params;
}

/**
 * Validate `values`, then expand `record` with them. `tableOf` names each library
 * template's table; `files` declare the collections whose declaration order orders computed
 * columns. A relationship field parameter given by name takes its stored key
 * (`relationshipKeyedParams`). Field parameter `kinds` are not checked here
 * (`blueprintFieldKindRefusalV1`).
 */
export function expandBlueprintV1(
  record: LibraryBlueprintRecordV1,
  values: Readonly<Record<string, JsonValue>>,
  tableOf: (template: string) => TemplateSlotTable | undefined,
  files: readonly NormFile[],
): BlueprintExpansionV1 {
  const valued = blueprintParamValues(record, values, false);
  if (!valued.ok) return valued;
  const params = relationshipKeyedParams(
    record,
    uniqueFieldDefaults(record, valued.params, tableOf, files),
    tableOf,
    files,
  );
  const on = (when: string | undefined): boolean => blueprintKeepsV1(record, when, params);
  /** The current part's directly filled addresses. */
  let direct = new Set<string>();
  const fills = (
    raw: { readonly [slot: string]: LibraryBlueprintFillV1 },
    prefix: string,
    fed: Map<string, readonly string[]>,
  ): BlueprintRawFillsV1 => {
    const out: Record<string, BlueprintRawFillV1> = {};
    for (const [slot, fill] of Object.entries(raw)) {
      const address = `${prefix}${slot}`;
      // A slot fed by an absent optional parameter stays unfilled.
      if ("compute" in fill) {
        fed.set(address, fill.params);
        const value = computedValue(record, fill, params, files);
        if (value !== undefined) out[slot] = { kind: "literal", value };
      } else if ("param" in fill) {
        fed.set(address, [fill.param]);
        direct.add(address);
        const value = slotValue(record, fill.param, params);
        if (value !== undefined) out[slot] = paramFill(record, fill, value);
      } else if (fill.kind === "child-template") {
        if (on(fill.when))
          out[slot] = { kind: "child-template", ...child(fill, `${address}/`, fed) };
      } else if (fill.kind === "child-list") {
        out[slot] = {
          kind: "child-list",
          items: fill.items
            .filter((item) => on(item.when))
            .map((item, index) => child(item, `${address}[${index}]/`, fed)),
        };
      } else {
        out[slot] = fill;
      }
    }
    return out;
  };
  const child = (
    node: LibraryBlueprintChildV1,
    prefix: string,
    fed: Map<string, readonly string[]>,
  ): BlueprintRawChildV1 => ({
    key: node.key,
    template: node.template,
    fills: fills(node.fills, prefix, fed),
  });
  const parts: BlueprintRawPartV1[] = [];
  const off: Omit<BlueprintRawPartV1, "fills" | "fed" | "direct">[] = [];
  for (const [part, node] of Object.entries(record.parts)) {
    const placement = blueprintPartPlacementKindV1(record, part, tableOf);
    const fed = new Map<string, readonly string[]>();
    direct = new Set();
    if (on(node.when))
      parts.push({
        part,
        template: node.template,
        fills: fills(node.fills, "", fed),
        placement,
        fed,
        direct,
        ...(blueprintPartUnlistedV1(record, node, tableOf) ? { unlisted: true as const } : {}),
      });
    else off.push({ part, template: node.template, placement });
  }
  // A stable sort: collection parts first, every other part in blueprint order.
  parts.sort(
    (left, right) => Number(right.placement === "module") - Number(left.placement === "module"),
  );
  return { ok: true, params, parts, off };
}

/**
 * `row`, a slot's KST_TEMPLATE_FILL_COMBINATION_UNLISTED of a value it does not list, with its
 * candidates narrowed to the kinds of the field parameter that feeds the slot (`fed`). A name no
 * field holds is left to the slot (`blueprintFieldKindRefusalV1`), whose list holds every row key,
 * `id` and a relationship's stored key among them, which the parameter then refuses by kind.
 * `fieldsOf` gives a collection's stored keys and kinds in the candidate schema the slot read.
 * Any other row is unchanged.
 */
export function blueprintFieldCandidatesDiagnosticV1<
  D extends {
    readonly code: string;
    readonly message: string;
    readonly repair: { readonly params?: Readonly<Record<string, unknown>> };
  },
>(
  record: LibraryBlueprintRecordV1,
  params: Readonly<Record<string, JsonValue>>,
  fed: ReadonlyMap<string, readonly string[]>,
  row: D,
  fieldsOf: (collection: string) => readonly (readonly [key: string, kind: string])[],
): D {
  const address = row.repair.params?.slot;
  if (row.code !== "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" || typeof address !== "string")
    return row;
  const decl = fed
    .get(address)
    ?.map((name) => record.params[name])
    .find((one) => one?.kind === "field" && one.kinds !== undefined) as
    | Extract<LibraryBlueprintParamV1, { kind: "field" }>
    | undefined;
  const collection = decl === undefined ? undefined : params[decl.of];
  const tail = /; (?:candidates: .*|none is listed)$/u.exec(row.message);
  if (decl === undefined || typeof collection !== "string" || tail === null) return row;
  const fit = fieldsOf(collection)
    .filter(([, kind]) => decl.kinds!.includes(kind))
    .map(([key]) => key)
    .sort();
  return Object.freeze({
    ...row,
    message: `${row.message.slice(0, tail.index)}; ${fit.length === 0 ? "none is listed" : `candidates: ${fit.join(", ")}`}`,
    repair: Object.freeze({
      ...row.repair,
      params: Object.freeze({
        ...row.repair.params,
        ...(row.repair.params?.candidates === undefined ? {} : { candidates: fit }),
      }),
    }),
  });
}

/** The stored keys and kinds of `collection`'s declared fields in `files` (`blueprintFieldCandidatesDiagnosticV1`). */
export function blueprintDeclaredFieldKindsV1(
  files: readonly NormFile[],
  collection: string,
): readonly (readonly [key: string, kind: string])[] {
  const declared = blueprintDeclaredCollectionV1(files, collection);
  return Object.entries((declared ?? {}) as Readonly<Record<string, unknown>>).flatMap(
    ([field, spec]) => {
      const type = (spec as { readonly type?: unknown } | null)?.type;
      const key = typeof type === "string" ? templateStoredKeyV1(field, { type }) : undefined;
      return key === undefined
        ? []
        : [[key, templateFieldKindV1(spec as { type: unknown })!] as const];
    },
  );
}

/**
 * A part fill's diagnostic on a slot parameters feed (`part.fed`), naming them, so the caller
 * corrects a parameter; a computed slot (`columnsOf`) names each parameter it reads and is
 * attributed to the last. A member of a slot a parameter fills directly (`part.direct`) is that
 * parameter's member (`slot` `fields.title` for `fields.title`). Any other diagnostic is unchanged.
 */
export function blueprintParamDiagnosticV1(
  row: ProgramDiagnostic,
  part: Pick<BlueprintRawPartV1, "fed"> & Partial<Pick<BlueprintRawPartV1, "direct">>,
): ProgramDiagnostic {
  const address = row.repair.params?.slot;
  if (typeof address !== "string") return row;
  const slot = part.fed.has(address)
    ? address
    : [...(part.direct ?? [])].find(
        (key) => address.startsWith(key) && /^[.[]/u.test(address.slice(key.length)),
      );
  const params = slot === undefined ? undefined : part.fed.get(slot)!;
  if (params === undefined) return row;
  return Object.freeze({
    ...row,
    message: `Blueprint parameter${params.length === 1 ? "" : "s"} ${params.join(", ")}: ${row.message}`,
    repair: Object.freeze({
      ...row.repair,
      params: Object.freeze({
        ...row.repair.params,
        slot: `${params.at(-1)!}${address.slice(slot!.length)}`,
      }),
    }),
  });
}

/**
 * `row` ending with the advice to leave them out, when it refuses an optional `component` parameter
 * of `record`, or the optional parameter filling the slot paired with that parameter's
 * (`TEMPLATE_SLOT_PAIRS_V1`: CRUD's `pickerField` beside `picker`), and `none()` says no component in
 * the project can be that parameter. A row names its parameter as KST_BLUEPRINT_PARAM_INVALID's
 * `param`, or as the head of a `slot` that `blueprintParamDiagnosticV1` named. Any other row is unchanged.
 * With the create's parameters as sent (`sent`), the paired parameter given without the component is the write's one
 * reading left out (KST_APPLICATION_WRITE_REWRITTEN): without a component the field renders as an option select.
 */
export function blueprintOptionalComponentDiagnosticV1(
  record: LibraryBlueprintRecordV1,
  row: ProgramDiagnostic,
  none: () => boolean,
  sent?: Readonly<Record<string, JsonValue>>,
): ProgramDiagnostic {
  const params = row.repair.params ?? {};
  const named =
    row.code === "KST_BLUEPRINT_PARAM_INVALID"
      ? params.blueprint === record.name
        ? params.param
        : undefined
      : row.message.startsWith("Blueprint parameter") && typeof params.slot === "string"
        ? /^[^.[/]+/u.exec(params.slot)?.[0]
        : undefined;
  if (typeof named !== "string") return row;
  // Each optional component parameter with the optional parameter of its paired slot, if any.
  const pairs: [string, string | undefined][] = [];
  const visit = (fills: { readonly [slot: string]: LibraryBlueprintFillV1 }): void => {
    for (const [slot, fill] of Object.entries(fills)) {
      if ("compute" in fill) continue;
      if ("param" in fill) {
        const decl = record.params[fill.param];
        if (
          decl?.kind !== "component" ||
          decl.optional !== true ||
          pairs.some(([component]) => component === fill.param)
        )
          continue;
        const partner = fills[templateSlotPartnerV1(slot) ?? ""];
        pairs.push([
          fill.param,
          partner !== undefined &&
          "param" in partner &&
          record.params[partner.param]?.optional === true
            ? partner.param
            : undefined,
        ]);
      } else if (fill.kind === "child-template") visit(fill.fills);
      else if (fill.kind === "child-list") for (const item of fill.items) visit(item.fills);
    }
  };
  for (const part of Object.values(record.parts)) visit(part.fills);
  const pair = pairs.find((row) => row.includes(named));
  if (pair === undefined || !none()) return row;
  const [component, paired] = pair;
  // Leaving both out replaces the pair rule's "give both or neither".
  const trimmed = row.message.replace(/\.$/u, "");
  const head = paired === undefined ? trimmed : trimmed.replace(/; give both or neither$/u, "");
  // The paired parameter given alone, by the pair rule: leaving it out is the one reading.
  const alone =
    paired !== undefined &&
    head !== trimmed &&
    sent !== undefined &&
    sent[component] === undefined &&
    sent[paired] !== undefined;
  return Object.freeze({
    ...row,
    message:
      `${head}; no component in this project can be ${component}, ` +
      (paired === undefined
        ? `and it is optional, so leave ${component} out`
        : `and ${component} and ${paired} are optional, so leave both out`),
    ...(alone
      ? {
          repair: Object.freeze({
            ...row.repair,
            params: Object.freeze({
              ...row.repair.params,
              ...rewriteParamsV1({
                sent: { [paired]: sent![paired]! },
                applied: {},
                members: true,
                rule: "picker-field-dropped",
                text: `this project has no component to fill ${component}, so ${paired} is left out and the field renders as an option select; to use a ${component}, add a component for it, then set ${component} and ${paired}`,
              }),
            }),
          }),
        }
      : {}),
  });
}

/**
 * The slots of `part` that the blueprint fills straight from a parameter another part also reads
 * (KST_ASSEMBLY_SHARED_PARAM_SLOT), by override address (`root/<slot>`, `<child key>/<slot>`), each with its parameter and
 * the parts of `others` that read it. A part reads a parameter through a direct parameter fill or
 * as a declared input of a computed fill, at any depth of the nodes `params` keep (`when`). A slot
 * a computed fill feeds is not such a slot: its value is this part's own.
 */
export function blueprintSharedSlotsV1(
  record: LibraryBlueprintRecordV1,
  params: Readonly<Record<string, JsonValue>>,
  part: string,
  others: readonly string[],
): ReadonlyMap<string, { readonly param: string; readonly parts: readonly string[] }> {
  type Fills = { readonly [slot: string]: LibraryBlueprintFillV1 };
  const kept = (fill: LibraryBlueprintFillV1): readonly LibraryBlueprintChildV1[] =>
    ("compute" in fill || "param" in fill
      ? []
      : fill.kind === "child-template"
        ? [fill]
        : fill.kind === "child-list"
          ? fill.items
          : []
    ).filter((child) => blueprintKeepsV1(record, child.when, params));
  const reads = (fills: Fills, into: Set<string>): void => {
    for (const fill of Object.values(fills)) {
      if ("compute" in fill) for (const name of fill.params) into.add(name);
      else if ("param" in fill) into.add(fill.param);
      else for (const child of kept(fill)) reads(child.fills, into);
    }
  };
  const readers = new Map<string, string[]>();
  for (const other of others) {
    const node = record.parts[other];
    if (node === undefined || other === part) continue;
    const read = new Set<string>();
    reads(node.fills, read);
    for (const name of read) readers.set(name, [...(readers.get(name) ?? []), other]);
  }
  const shared = new Map<string, { readonly param: string; readonly parts: readonly string[] }>();
  const visit = (fills: Fills, node: string): void => {
    for (const [slot, fill] of Object.entries(fills)) {
      if ("compute" in fill) continue;
      if (!("param" in fill)) {
        for (const child of kept(fill)) visit(child.fills, child.key);
        continue;
      }
      const parts = readers.get(fill.param);
      if (parts !== undefined) shared.set(`${node}/${slot}`, { param: fill.param, parts });
    }
  };
  const own = record.parts[part];
  if (own !== undefined) visit(own.fills, "root");
  return shared;
}

/** Raw fills in the request fill form: a child template by name becomes its `{ library }` reference. */
export function blueprintRequestFillsV1(fills: BlueprintRawFillsV1): SourceTargetTemplateFillsV1 {
  const child = (node: BlueprintRawChildV1) => ({
    key: node.key,
    template: { library: node.template },
    fills: blueprintRequestFillsV1(node.fills),
  });
  return Object.fromEntries(
    Object.entries(fills).map(([slot, fill]): [string, SourceTargetTemplateFillValueV1] => [
      slot,
      fill.kind === "child-template"
        ? { kind: "child-template", ...child(fill) }
        : fill.kind === "child-list"
          ? { kind: "child-list", items: fill.items.map(child) }
          : (fill as SourceTargetTemplateFillValueV1),
    ]),
  );
}
