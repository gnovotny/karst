/**
 * Library templates over a multiple enum (an enum field declared `multiple: true`, holding a set of
 * its values): the form and filter sources fill `multiple` with options and colors, presets and
 * `where` take its operators, and the slots that take a field of one value refuse it, naming it.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  fillTemplate,
  normalizeSource,
  type TemplateFillValue,
  type TemplateSlotTable,
  type TemplateSpecializationLookup,
} from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1, type JsonValue } from "@karst/nf-core";
import {
  lookupTemplateSlotV1,
  specializeTemplateV1,
  type TemplateSpecializationV1,
} from "@karst/nf-transform/template/specialization";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  loadLibraryTemplatesV1,
  type LibraryTemplateRecordV1,
  type LibraryTemplateSourceFactsV1,
  type LibraryTemplatesV1,
} from "../src/library-templates.js";

const SCHEMA = `import { collection } from "karst/db";
export const Expenses = collection("expenses", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["open", "settled"], required: true },
  sharedBy: { type: "enum", values: ["Ana", "Ben", "Dev"], multiple: true, required: true },
  tags: { type: "enum", values: ["food", "rent"], multiple: true, colors: { food: "red" } },
  amount: { type: "number" },
  due: { type: "date" },
}, { title: "title" });
`;

let schema: LibraryTemplateSourceFactsV1;
let loaded: LibraryTemplatesV1;

beforeAll(async () => {
  const typings = generateProjectCollectionTypings(
    {
      files: [
        {
          path: "src/schema.tsx",
          nf: await normalizeSource(SCHEMA, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          imports: [],
        },
      ],
    },
    createProjectCatalogServing().servingProjection,
  );
  schema = { ...typings.projection.collectionFacts, routeLinks: [] };
  loaded = loadLibraryTemplatesV1(libraryTemplateRecords() as readonly LibraryTemplateRecordV1[]);
});

const table = (name: string): TemplateSlotTable => loaded.templates.get(name)!.table;
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });
const children = (name: string, fills: Record<string, TemplateFillValue>): TemplateFillValue => ({
  kind: "child-list",
  items: [{ table: table(name), fills }],
});

/** The fill lookup over per-template specializations, reasons included, as the program service adapts it. */
function specializationLookup(): TemplateSpecializationLookup {
  const specs = new Map<string, TemplateSpecializationV1>();
  return ({ template, slot, fills }) => {
    let spec = specs.get(template.export);
    if (spec === undefined) {
      spec = specializeTemplateV1(table(template.export), schema, "basis-1");
      specs.set(template.export, spec);
    }
    const found = lookupTemplateSlotV1(spec, slot, fills);
    if (found === undefined) return undefined;
    if (!found.ok) return { ok: false };
    const row = found.entry;
    if (row.kind === "expression")
      return { ok: true, fact: { kind: "expression", type: row.type } };
    const candidates =
      row.kind === "collection"
        ? row.candidates
        : row.kind === "field"
          ? row.candidates.map((candidate) => candidate.name)
          : row.candidates;
    return {
      ok: true,
      fact: {
        kind: "candidates",
        ...(candidates === undefined ? {} : { candidates }),
        type: row.type,
        ...(row.kind === "field" && row.reasons !== undefined ? { reasons: row.reasons } : {}),
      },
    };
  };
}

/** Host composition of `template` over expenses, then the fill. */
function fill(template: string, given: Record<string, TemplateFillValue>) {
  const fills = libraryTemplateFillsV1(
    table(template),
    { collection: literal("expenses"), ...given },
    schema,
    libraryTemplateIdentityV1(loaded),
  );
  if (!fills.ok) return { fills: undefined, refused: fills, result: undefined };
  return {
    fills: fills.fills,
    refused: undefined,
    result: fillTemplate(table(template), fills.fills, {
      program: null,
      instanceKey: "m",
      specialization: specializationLookup(),
    }),
  };
}

const listFills = (given: Record<string, TemplateFillValue>) => ({
  titleField: field("title"),
  presentation: literal("table"),
  ...given,
});

const sharedBy = {
  name: "sharedBy",
  label: "Shared by",
  input: "enum",
  required: true,
  options: ["Ana", "Ben", "Dev"],
  colors: [
    { value: "Ana", color: "blue" },
    { value: "Ben", color: "green" },
    { value: "Dev", color: "amber" },
  ],
  multiple: true,
};
const tags = {
  name: "tags",
  label: "Tags",
  input: "enum",
  required: false,
  options: ["food", "rent"],
  colors: [
    { value: "food", color: "red" },
    { value: "rent", color: "blue" },
  ],
  multiple: true,
};

describe("form and filter entries", () => {
  test("a create form's default entries give each multiple enum multiple: true with its options and colors, and the fill is checked", () => {
    const { fills, result } = fill("CreateRecordAction", {});
    expect(fills!.fields).toEqual(
      literal([
        { name: "title", label: "Title", input: "text", required: true },
        {
          name: "status",
          label: "Status",
          input: "enum",
          required: true,
          options: ["open", "settled"],
          colors: [
            { value: "open", color: "blue" },
            { value: "settled", color: "green" },
          ],
        },
        sharedBy,
        tags,
        { name: "amount", label: "Amount", input: "number", required: false },
        { name: "due", label: "Due", input: "date", required: false },
      ]),
    );
    expect(result).toMatchObject({ kind: "filled", combination: "checked" });
  });

  test("a sent entry without multiple takes it from the schema; a wrong one refuses at multiple naming the schema's", () => {
    const { multiple: _, ...sent } = sharedBy;
    const title = { name: "title", label: "Title", input: "text", required: true };
    const status = {
      name: "status",
      label: "Status",
      input: "enum",
      required: true,
      options: ["open", "settled"],
      colors: [
        { value: "open", color: "blue" },
        { value: "settled", color: "green" },
      ],
    };
    const completed = fill("CreateRecordAction", { fields: literal([title, status, sent]) });
    expect(completed.fills!.fields).toEqual(literal([title, status, sharedBy]));
    expect(completed.result).toMatchObject({ kind: "filled" });
    const refusedAt = (entries: JsonValue[]) =>
      fill("CreateRecordAction", { fields: literal(entries) }).refused;
    expect(refusedAt([title, status, { ...sharedBy, multiple: false }])).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.sharedBy.multiple",
      reason: "fields.sharedBy.multiple is false; expected true",
      repair: { params: { actual: false, expected: true } },
    });
    // A single enum takes no multiple.
    expect(refusedAt([title, { ...status, multiple: true }, sharedBy])).toMatchObject({
      slot: "fields.status.multiple",
      reason: "fields.status.multiple is true; expected none: status holds one value",
    });
  });

  test("an edit form and an inline field take the multiple enum as the create form does", () => {
    const edit = fill("EditRecordAction", { rowId: scope("rowId") });
    expect((edit.fills!.fields as unknown as { value: JsonValue[] }).value).toContainEqual(
      sharedBy,
    );
    const inline = libraryTemplateFillsV1(
      table("InlineEditField"),
      {
        collection: literal("expenses"),
        id: scope("id"),
        record: scope("record"),
        field: field("tags"),
      },
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    expect(inline).toMatchObject({ ok: true, fills: { input: literal(tags) } });
  });

  test("ImportCsvAction leaves an optional multiple enum out and refuses a required one or an entry naming one, naming the fields it takes", () => {
    // sharedBy is required with no default, and a CSV cell cannot fill a set.
    expect(fill("ImportCsvAction", {}).refused).toMatchObject({
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      fields: ["sharedBy"],
    });
    const title = { name: "title", label: "Title", input: "text", required: true };
    const fixed = { name: "sharedBy", label: "Shared by", fixed: ["Ana"] };
    expect(
      fill("ImportCsvAction", { fields: literal([title, fixed, tags]) }).refused,
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.tags",
      reason:
        "tags is a multiple enum, which holds several values, and this form takes no input for one; leave its entry out. Its inputs: title, status, amount, due",
    });
    // A fixed entry, the fix text's way, gives the required one its set on every row.
    const status = {
      name: "status",
      label: "Status",
      input: "enum",
      required: true,
      options: ["open", "settled"],
      colors: [
        { value: "open", color: "blue" },
        { value: "settled", color: "green" },
      ],
    };
    expect(
      fill("ImportCsvAction", { fields: literal([title, status, fixed]) }).refused,
    ).toBeUndefined();
  });

  test("filter fields give a multiple enum multiple: true; a sent entry is completed, and a wrong multiple refuses", () => {
    const filters = fill("FieldFilter", {});
    expect(filters.fills!.fields).toEqual(
      literal([
        {
          name: "amount",
          label: "Amount",
          kind: "number",
        },
        {
          name: "due",
          label: "Due",
          kind: "date",
        },
        {
          name: "sharedBy",
          label: "Shared by",
          kind: "enum",
          options: ["Ana", "Ben", "Dev"],
          colors: sharedBy.colors,
          multiple: true,
        },
        {
          name: "status",
          label: "Status",
          kind: "enum",
          options: ["open", "settled"],
          colors: [
            { value: "open", color: "blue" },
            { value: "settled", color: "green" },
          ],
        },
        {
          name: "tags",
          label: "Tags",
          kind: "enum",
          options: ["food", "rent"],
          colors: tags.colors,
          multiple: true,
        },
      ]),
    );
    const list = fill(
      "RecordList",
      listFills({ filterFields: literal([{ name: "tags", label: "Tags", kind: "enum" }]) }),
    );
    expect(list.fills!.filterFields).toEqual(
      literal([
        {
          name: "tags",
          label: "Tags",
          kind: "enum",
          options: ["food", "rent"],
          colors: tags.colors,
          multiple: true,
        },
      ]),
    );
    expect(list.result).toMatchObject({ kind: "filled" });
    expect(
      fill(
        "RecordList",
        listFills({
          filterFields: literal([
            { name: "status", label: "Status", kind: "enum", multiple: true },
          ]),
        }),
      ).refused,
    ).toMatchObject({ slot: "filterFields.0.multiple" });
  });
});

describe("filter presets and where", () => {
  const presets = (conditions: JsonValue) =>
    fill(
      "RecordList",
      listFills({ filterPresets: literal([{ label: "Ana's", conditions: [conditions] }]) }),
    );

  test("a preset on a multiple enum takes includes_any, and includes as includes_any of its value", () => {
    const any = presets({ sharedBy: { includes_any: ["Ana", "Dev"] } });
    expect(any.fills!.filterPresets).toEqual(
      literal([{ label: "Ana's", conditions: [{ sharedBy: { includes_any: ["Ana", "Dev"] } }] }]),
    );
    expect(any.result).toMatchObject({ kind: "filled" });
    expect(presets({ sharedBy: { includes: "Ana" } }).fills!.filterPresets).toEqual(
      literal([{ label: "Ana's", conditions: [{ sharedBy: { includes_any: ["Ana"] } }] }]),
    );
  });

  test("in or equals on a multiple enum, or a value it does not list, refuses naming includes_any", () => {
    for (const operators of [
      { in: ["Ana"] },
      { equals: "Ana" },
      { includes_any: ["Eve"] },
      { includes_any: [] },
    ])
      expect(presets({ sharedBy: operators as unknown as JsonValue }).refused).toMatchObject({
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "filterPresets.0.conditions.0.sharedBy",
        reason:
          'sharedBy is a multiple enum and takes { includes_any: [...] } of Ana, Ben, Dev, matching records that hold any of them, or { includes: "<value>" }',
      });
    // A single enum keeps { in }.
    expect(presets({ status: { includes_any: ["open"] } }).refused).toMatchObject({
      reason: "status takes { in: [...] } of open, settled",
    });
  });

  test("where takes includes, includes_any and exists on a multiple enum; equals refuses naming its operators", () => {
    expect(
      fill(
        "RecordList",
        listFills({
          where: literal({
            and: [
              { sharedBy: { includes: "Ben" } },
              { tags: { includes_any: ["food"] } },
              { tags: { exists: true } },
            ],
          }),
        }),
      ).result,
    ).toMatchObject({ kind: "filled" });
    expect(
      fill("RecordList", listFills({ where: literal({ sharedBy: { equals: "Ben" } }) })).refused,
    ).toMatchObject({
      slot: "where.sharedBy.equals",
      reason:
        "equals is not an operator of sharedBy; its operators are exists, includes, includes_any",
    });
    expect(
      fill("RecordList", listFills({ where: literal({ sharedBy: "Ben" }) })).refused,
    ).toMatchObject({
      slot: "where.sharedBy",
      reason:
        'sharedBy is a multiple enum: { includes: "<value>" } matches records holding that value, { includes_any: [...] } any of them, { exists } any or none',
    });
    expect(
      fill("RecordList", listFills({ where: literal({ sharedBy: { includes: "Eve" } }) })).refused,
    ).toMatchObject({ slot: "where.sharedBy.includes" });
  });
});

describe("slots that take a field of one value", () => {
  const reason = (name: string) =>
    `"${name}" is not a listed candidate: ${name} is a multiple enum, which holds several values, and this slot takes a field of one value`;

  test("a board's statusField, a list's groupField, sortField and titleField, a chart's groupField, a row action's field, a condition's field, a data source's sortField and a calendar's titleField refuse it, naming the field and the candidates", () => {
    const refused = (template: string, given: Record<string, TemplateFillValue>) => {
      const { result } = fill(template, given);
      if (result?.kind !== "refused") throw new Error(JSON.stringify(result));
      return result;
    };
    expect(
      refused("RecordKanban", { statusField: field("sharedBy"), titleField: field("title") }),
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "statusField",
      reason: `${reason("sharedBy")}; candidates: status`,
    });
    for (const slot of ["groupField", "sortField"] as const)
      expect(refused("RecordList", listFills({ [slot]: field("tags") }))).toMatchObject({
        slot,
        reason: expect.stringMatching(
          new RegExp(
            `^${reason("tags").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}; candidates: `,
            "u",
          ),
        ),
      });
    expect(refused("RecordList", listFills({ titleField: field("tags") })).reason).toBe(
      `${reason("tags")}; candidates: amount, due, id, status, title`,
    );
    expect(
      refused("CollectionChart", {
        groupField: field("tags"),
        kind: literal("bar"),
        label: literal("Expenses"),
      }),
    ).toMatchObject({ slot: "groupField", reason: `${reason("tags")}; candidates: due, status` });
    expect(
      refused(
        "RecordList",
        listFills({
          rowActions: children("ChangeFieldAction", {
            rowId: scope("rowId"),
            row: scope("row"),
            field: field("tags"),
          }),
        }),
      ),
    ).toMatchObject({
      slot: "rowActions[0]/field",
      reason: `${reason("tags")}; candidates: status`,
    });
    // A condition's operators come from its field's kind, so the fill refuses before the table.
    expect(
      fill("FieldCondition", {
        record: scope("record"),
        field: field("tags"),
        operator: literal("equals"),
        value: literal("food"),
        content: literal("Food"),
      }).refused,
    ).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "field",
      reason:
        "tags is a multiple enum, which holds several values, and this slot takes a field of one value; candidates: title, status, amount, due",
    });
    expect(refused("DataSource", { sortField: field("tags"), views: literal([]) })).toMatchObject({
      slot: "sortField",
      reason: `${reason("tags")}; candidates: amount, due, id, status, title`,
    });
    expect(
      refused("RecordCalendar", { dateField: field("due"), titleField: field("tags") }),
    ).toMatchObject({
      slot: "titleField",
      reason: `${reason("tags")}; candidates: amount, due, id, status, title`,
    });
  });

  test("columns and a field value show it; tones do not list it", () => {
    const spec = specializeTemplateV1(table("FieldValue"), schema, "basis-1");
    const found = lookupTemplateSlotV1(spec, "field", { collection: "expenses" });
    expect(found).toMatchObject({ ok: true });
    expect(
      (found as unknown as { entry: { candidates: { name: string }[] } }).entry.candidates.map(
        (row) => row.name,
      ),
    ).toContain("sharedBy");
    expect(
      fill(
        "RecordList",
        listFills({ columns: literal([{ key: "sharedBy", header: "Shared by" }]) }),
      ).result,
    ).toMatchObject({ kind: "filled" });
    expect(
      fill(
        "RecordList",
        listFills({ tones: literal([{ key: "tags", value: "food", tone: "success" }]) }),
      ).refused,
    ).toMatchObject({ slot: "tones.0.key" });
  });
});
