import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import {
  fillTemplate,
  prepareTemplate,
  printTopLevelDecl,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
  type TemplateFillValue,
  type TemplateSlotTable,
  type TemplateSpecializationLookup,
} from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import {
  libraryHostBoundFillsV1,
  libraryTemplateChildAllowedV1,
  libraryRecordedSchemaFillsRefreshedV1,
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  libraryTemplateRecordV1,
  loadLibraryTemplatesV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateIdentityV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";
import {
  lookupTemplateSlotV1,
  specializeTemplateV1,
  templateRowKeyFieldsV1,
} from "@karst/nf-transform/template/specialization";

const ROWS = "() => readonly Readonly<Record<string, unknown>>[] | undefined";
const schema: LibraryTemplateSourceFactsV1 = {
  generation: "row-sources",
  routeLinks: [],
  collections: {
    projects: {
      key: "projects",
      descriptors: {
        title: { type: "text", required: true },
        priority: { type: "number", required: false },
        owner: { type: "relationship", collection: "users", required: false },
        tasks: { type: "join", collection: "tasks", hasMany: true },
      },
    },
    users: { key: "users", descriptors: { name: { type: "text", required: true } } },
  },
};

const parentSource = `import { hole } from "karst/templates";
import { type CollectionName } from "karst/db";
export function Source() {
  const collection = hole<CollectionName>("collection");
  const rows: ${ROWS} = () => [];
  const other: ${ROWS} = () => [];
  return <section data-collection={collection}>{hole<JSX.Element[]>("views", { provides: "collection", rows: "rows" })}</section>;
}`;
const childSource = `import { hole } from "karst/templates";
export function Table() {
  const suppliedRows = hole<${ROWS}>("rows", { kind: "scope-binding" });
  const field = hole<string>("field", { kind: "field-path", of: "rows" });
  const columns = hole<readonly { key: string; header: string; sortable?: false | true }[]>("columns", { from: "row-keys", of: "rows" });
  const initialSort = hole<{ key: string; descending?: false | true }>("initialSort", { from: "row-keys", of: "rows", required: false });
  return <div data-count={suppliedRows()?.length} data-field={field} data-columns={columns} data-sort={initialSort} />;
}`;

function prepared(source: string, name: string, origin: "library" | "project" = "library") {
  return prepareTemplate(normalizeLibraryTemplateModuleV1(`templates/${name}.tsx`, source), name, {
    templateOrigin: origin,
  });
}
function table(source: string, name: string): TemplateSlotTable {
  const result = prepared(source, name);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.table;
}
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });
const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
let source: TemplateSlotTable;
let child: TemplateSlotTable;
let identify: LibraryTemplateIdentityV1;
let lookup: TemplateSpecializationLookup;
beforeAll(() => {
  const loaded = loadLibraryTemplatesV1([
    libraryTemplateRecordV1(table(parentSource, "Source")),
    libraryTemplateRecordV1(table(childSource, "Table")),
  ]);
  expect(loaded.diagnostics).toEqual([]);
  source = loaded.templates.get("Source")!.table;
  child = loaded.templates.get("Table")!.table;
  identify = libraryTemplateIdentityV1(loaded);
  const specs = new Map(
    [source, child].map((template) => [
      template.template.export,
      specializeTemplateV1(template, schema, "schema"),
    ]),
  );
  lookup = ({ template, slot, fills }) => {
    const found = lookupTemplateSlotV1(specs.get(template.export)!, slot, fills);
    if (found === undefined) return undefined;
    if (!found.ok) return { ok: false };
    const row = found.entry;
    if (row.kind === "expression")
      return { ok: true, fact: { kind: "expression", type: row.type } };
    const candidates =
      row.kind === "field" ? row.candidates.map((candidate) => candidate.name) : row.candidates;
    return {
      ok: true,
      fact: {
        kind: "candidates",
        type: row.type,
        ...(candidates === undefined ? {} : { candidates }),
      },
    };
  };
});
function complete(fills: Readonly<Record<string, TemplateFillValue>> = {}, binding = "rows") {
  return libraryTemplateFillsV1(
    source,
    {
      collection: literal("projects"),
      views: {
        kind: "child-list",
        items: [{ table: child, fills: { rows: scope(binding), field: field("title"), ...fills } }],
      },
    },
    schema,
    identify,
  );
}
function childFills(result: ReturnType<typeof complete>) {
  if (!result.ok) throw new Error(JSON.stringify(result));
  const views = result.fills.views;
  if (views?.kind !== "child-list") throw new Error("expected views");
  return views.items[0]!.fills;
}

describe("canonical row collection association", () => {
  test("prepares exact rows metadata and defaults stored keys in schema order", () => {
    expect(source.slots.find((slot) => slot.id === "views")).toMatchObject({
      rows: "rows",
      provides: "collection",
    });
    expect(child.slots.find((slot) => slot.id === "rows")).toMatchObject({ source: "schema-rows" });
    expect(templateRowKeyFieldsV1(schema.collections.projects!).map((row) => row.name)).toEqual([
      "id",
      "title",
      "priority",
      "ownerId",
    ]);
    expect(childFills(complete())).toEqual({
      rows: { kind: "scope-binding", name: "rows", collection: "projects" },
      field: field("title"),
      columns: literal([
        { key: "id", header: "id" },
        { key: "title", header: "title" },
        { key: "priority", header: "priority" },
        { key: "ownerId", header: "ownerId" },
      ]),
    });
  });

  test("specializes dependent fields and keyed literals without treating source validation as a checker verdict", () => {
    const completed = complete({ initialSort: literal({ key: "priority", descending: true }) });
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const options = { instanceKey: "rows", program: null, specialization: lookup };
    const deferred = fillTemplate(source, completed.fills, options);
    if (deferred.kind !== "filled") throw new Error(JSON.stringify(deferred));
    expect(deferred.uncovered.map((row) => row.slot)).toEqual(
      expect.arrayContaining(["views[0]/rows", "views[0]/columns", "views[0]/initialSort"]),
    );
    const covered = fillTemplate(source, completed.fills, {
      ...options,
      installedChecker: () => ({ ok: true }),
    });
    expect(covered).toMatchObject({ kind: "filled", covered: true });
    if (covered.kind !== "filled") throw new Error(JSON.stringify(covered));
    const declarations = [
      covered.declaration,
      ...covered.declarations.map((row) => row.declaration),
    ];
    const printed = declarations
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(printed).toContain('key: "priority", descending: true');
    const reparsed = normalizeLibraryTemplateModuleV1("templates/filled.tsx", printed);
    expect(reparsed.nf.children.map((row) => row.id)).toEqual(declarations.map((row) => row.id));
    const wrong = complete({ field: field("name") });
    if (!wrong.ok) throw new Error(JSON.stringify(wrong));
    expect(fillTemplate(source, wrong.fills, options)).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/field",
    });
  });

  test("foreign canonical accessors do not acquire collection facts and dependent literals refuse", () => {
    expect(childFills(complete({}, "other"))).toEqual({
      rows: scope("other"),
      field: field("title"),
    });
    expect(
      complete({ columns: literal([{ key: "title", header: "Title" }]) }, "other"),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/columns",
      upstream: {},
    });
    expect(
      complete({ rows: { kind: "scope-binding", name: "rows", collection: "users" } }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/rows",
      upstream: {},
    });
  });

  test.each([
    { label: "typed", typed: true },
    { label: "untyped", typed: false },
  ])("a $label child-local rows binding cannot inherit the parent collection", ({ typed }) => {
    const own = table(
      `import { hole } from "karst/templates";
      export function OwnRows() {
        const rows${typed ? `: ${ROWS}` : ""} = () => [{ name: "Alice" }];
        const key = hole<string>("key", { kind: "field-path", of: "rows" });
        return <p>{String((hole<${ROWS}>("rows", { kind: "scope-binding" })() ?? [])[0]?.[key])}</p>;
      }`,
      "OwnRows",
    );
    const completed = libraryTemplateFillsV1(
      source,
      {
        collection: literal("projects"),
        views: {
          kind: "child-list",
          items: [{ table: own, fills: { rows: scope("rows"), key: field("title") } }],
        },
      },
      schema,
      identify,
    );
    const item = childFills(completed);
    expect(item.rows).toEqual(scope("rows"));
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const spec = specializeTemplateV1(own, schema, "schema");
    expect(lookupTemplateSlotV1(spec, "key", {})).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "key",
      upstream: {},
    });
    const result = fillTemplate(source, completed.fills, {
      program: null,
      instanceKey: "ownRows",
      specialization: (query) => {
        if (query.template.export !== "OwnRows") return lookup(query);
        const found = lookupTemplateSlotV1(spec, query.slot, query.fills);
        if (found === undefined) return undefined;
        return { ok: false };
      },
    });
    expect(result).toMatchObject({
      kind: "refused",
      code: typed ? "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" : "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      slot: typed ? "views[0]/key" : "views[0]/rows",
    });
  });

  test.each([
    parentSource.replace('provides: "collection", ', ""),
    parentSource.replace('rows: "rows"', 'rows: "missing"'),
    parentSource.replace(`const rows: ${ROWS}`, "const rows: () => readonly string[]"),
    parentSource.replace('hole<CollectionName>("collection")', 'hole<string>("collection")'),
  ])("refuses an invalid parent rows association", (bad) => {
    expect(prepared(bad, "Source")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "invalid-hole",
    });
  });
});

describe("row-key literal schema validation", () => {
  test("repeated sourced holes must agree on required semantics", () => {
    const bad = childSource.replace(
      "data-columns={columns}",
      `data-columns={columns}
      data-other={hole<readonly { key: string; header: string; sortable?: false | true }[]>("columns", { from: "row-keys", of: "rows", required: false })}`,
    );
    expect(prepared(bad, "Table")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "invalid-hole",
      slot: "columns",
    });
  });

  test.each([
    [[{ key: "missing", header: "Missing" }], "columns.0.key"],
    [[{ key: "owner", header: "Owner" }], "columns.0.key"],
    [[{ key: "tasks", header: "Tasks" }], "columns.0.key"],
    [[{ key: "title", header: 1 }], "columns.0.header"],
    [[{ key: "title", header: "Title", sortable: "yes" }], "columns.0.sortable"],
    [[{ key: "title", header: "Title", cell: "custom" }], "columns.0.cell"],
    [[{ key: "title" }], "columns.0.header"],
    [{ key: "title", header: "Title" }, "columns"],
    [[null], "columns.0"],
  ] satisfies readonly [JsonValue, string][])(
    "refuses %j at the exact nested repair path %s",
    (value, path) => {
      const slot = `views[0]/${path}`;
      // The reason names what fits there; its text is the row-key reason's.
      const { reason: _reason, ...refused } = complete({ columns: literal(value) }) as {
        readonly reason?: string;
      };
      expect(refused).toEqual({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot,
        upstream: { rows: "projects" },
        repair: { id: "fix-template-fill", params: { slot, upstream: { rows: "projects" } } },
      });
    },
  );

  test("valid subset arrays and optional objects retain authored values", () => {
    const columns: JsonValue = [
      { key: "ownerId", header: "Owner", sortable: false },
      { key: "title", header: "Project" },
    ];
    expect(
      childFills(complete({ columns: literal(columns), initialSort: literal({ key: "title" }) })),
    ).toMatchObject({ columns: literal(columns), initialSort: literal({ key: "title" }) });
    expect(complete({ initialSort: literal({ key: "priority", descending: 1 }) })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/initialSort.descending",
    });
    expect(complete({ initialSort: literal([]) })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/initialSort",
    });
  });
});

describe("source-owned family child membership", () => {
  test("a FieldFilter's content admits only a child that binds its filters, and the host binds them", () => {
    const catalog = (module: string, name: string) =>
      table(
        readFileSync(
          resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`),
          "utf8",
        ),
        name,
      );
    const loaded = loadLibraryTemplatesV1(
      [
        catalog("field-filter", "FieldFilter"),
        catalog("record-list", "RecordList"),
        catalog("data-source", "DataSource"),
      ].map(libraryTemplateRecordV1),
    );
    const identity = libraryTemplateIdentityV1(loaded);
    const content = loaded.templates
      .get("FieldFilter")!
      .table.slots.find((slot) => slot.id === "content")!;
    // RecordList owns its own bar (filterFields): under FieldFilter it would show a bar that filters nothing.
    expect(
      libraryTemplateChildAllowedV1(content, loaded.templates.get("RecordList")!.table, identity),
    ).toBe(false);
    const source = loaded.templates.get("DataSource")!.table;
    expect(libraryTemplateChildAllowedV1(content, source, identity)).toBe(true);
    expect(libraryHostBoundFillsV1(content, source)).toEqual({
      filters: { kind: "scope-binding", name: "filters" },
    });
  });
  test("a list row's actions and buttons and a board card's actions bind OpenRecordPageAction's rowId and row, so a slug page (/recipes/:title) opens", () => {
    const catalog = (module: string, name: string) =>
      table(
        readFileSync(
          resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`),
          "utf8",
        ),
        name,
      );
    const open = catalog("open-record-page", "OpenRecordPageAction");
    const list = catalog("record-list", "RecordList");
    const board = catalog("record-kanban", "RecordKanban");
    for (const slot of [
      list.slots.find((row) => row.id === "rowActions")!,
      list.slots.find((row) => row.id === "rowButtons")!,
      board.slots.find((row) => row.id === "cardActions")!,
    ]) {
      expect(libraryHostBoundFillsV1(slot, open), slot.id).toEqual({
        rowId: scope("rowId"),
        row: scope("row"),
      });
    }
  });
  test("admitted family slots and generic slots use the same forward and reverse constraint", () => {
    const root = table(
      `import { hole } from "karst/templates";
      export function Panels() { return <div>{hole<JSX.Element[]>("children", { templates: ["Panel"] })}</div>; }`,
      "Panels",
    );
    const part = table("export function Panel() { return <div>Panel</div>; }", "Panel");
    const ordinary = table(
      "export function Ordinary() { return <div>Ordinary</div>; }",
      "Ordinary",
    );
    const loaded = loadLibraryTemplatesV1(
      [root, part, ordinary, source].map(libraryTemplateRecordV1),
    );
    const identity = libraryTemplateIdentityV1(loaded);
    const panels = loaded.templates.get("Panels")!.table;
    const panel = loaded.templates.get("Panel")!.table;
    const plain = loaded.templates.get("Ordinary")!.table;
    const generic = loaded.templates.get("Source")!.table;
    expect(panels.slots[0]!.templates).toEqual(["Panel"]);
    expect(libraryTemplateChildAllowedV1(panels.slots[0]!, panel, identity)).toBe(true);
    expect(libraryTemplateChildAllowedV1(panels.slots[0]!, plain, identity)).toBe(false);
    expect(
      libraryTemplateChildAllowedV1(
        generic.slots.find((slot) => slot.id === "views")!,
        panel,
        identity,
      ),
    ).toBe(false);
    const children = (child: TemplateSlotTable): TemplateFillValue => ({
      kind: "child-list",
      items: [{ table: child, fills: {} }],
    });
    expect(
      libraryTemplateFillsV1(panels, { children: children(panel) }, schema, identity),
    ).toMatchObject({ ok: true });
    expect(
      libraryTemplateFillsV1(panels, { children: children(plain) }, schema, identity),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "children[0]",
    });
    expect(
      libraryTemplateFillsV1(
        generic,
        { collection: literal("projects"), views: children(panel) },
        schema,
        identity,
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]",
    });
  });

  test("family constraints are library-only, restricted to child slots, and statically literal", () => {
    const source = `import { hole } from "karst/templates";
      export function Panels() { return <div>{hole<JSX.Element[]>("children", { templates: ["Panel"] })}</div>; }`;
    expect(prepared(source, "Panels", "project")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "unsupported-type",
    });
    for (const bad of [
      source.replace("JSX.Element[]", "string"),
      source.replace('["Panel"]', '["Panel", "Panel"]'),
      source.replace('["Panel"]', '["Panel", 1]'),
    ]) {
      expect(prepared(bad, "Panels")).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        reason: "invalid-hole",
      });
    }
  });
});

describe("filter-fields source", () => {
  const filterSchema: LibraryTemplateSourceFactsV1 = {
    generation: "filter-fields",
    routeLinks: [],
    collections: {
      tickets: {
        key: "tickets",
        descriptors: {
          title: { type: "text", required: true },
          status: { type: "enum", values: ["open", "closed"], required: true },
          urgent: { type: "boolean", required: false },
          due: { type: "date", required: false },
          priority: { type: "number", required: false },
          owner: { type: "relationship", collection: "users", required: false },
        },
      },
      users: { key: "users", descriptors: { name: { type: "text", required: true } } },
    },
  };
  const fieldFilterSource = readFileSync(
    resolve(process.cwd(), "packages/catalog/src/templates/field-filter.tsx"),
    "utf8",
  );
  let fieldFilter: TemplateSlotTable;
  let filterIdentify: LibraryTemplateIdentityV1;
  beforeAll(() => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(table(fieldFilterSource, "FieldFilter")),
    ]);
    expect(loaded.diagnostics).toEqual([]);
    fieldFilter = loaded.templates.get("FieldFilter")!.table;
    filterIdentify = libraryTemplateIdentityV1(loaded);
  });
  const fill = (fields?: JsonValue, collection = "tickets") =>
    libraryTemplateFillsV1(
      fieldFilter,
      {
        collection: literal(collection),
        ...(fields === undefined ? {} : { fields: literal(fields) }),
      },
      filterSchema,
      filterIdentify,
    );

  test("defaults every stored enum, boolean, date and number field, labeled readably, enums with schema options and colors", () => {
    expect(fieldFilter.slots.find((slot) => slot.id === "fields")).toMatchObject({
      kind: "literal",
      from: "filter-fields",
      required: true,
      dependsOn: ["collection"],
      rowKeys: { kind: "array" },
    });
    expect(fill()).toMatchObject({
      ok: true,
      fills: {
        fields: literal([
          { name: "due", label: "Due", kind: "date" },
          { name: "priority", label: "Priority", kind: "number" },
          {
            name: "status",
            label: "Status",
            kind: "enum",
            options: ["open", "closed"],
            colors: [
              { value: "open", color: "blue" },
              { value: "closed", color: "green" },
            ],
          },
          { name: "urgent", label: "Urgent", kind: "boolean" },
        ]),
      },
    });
    const chosen: JsonValue = [
      { name: "urgent", label: "Urgent", kind: "boolean" },
      {
        name: "status",
        label: "State",
        kind: "enum",
        options: ["open", "closed"],
        colors: [
          { value: "open", color: "blue" },
          { value: "closed", color: "green" },
        ],
      },
      { name: "priority", label: "Priority", kind: "number" },
    ];
    expect(fill(chosen)).toMatchObject({ ok: true, fills: { fields: literal(chosen) } });
  });

  test("fills an enum entry's left-out options and colors from the schema", () => {
    const status = {
      name: "status",
      label: "Status",
      kind: "enum",
      options: ["open", "closed"],
      colors: [
        { value: "open", color: "blue" },
        { value: "closed", color: "green" },
      ],
    };
    expect(fill([{ name: "status", label: "Status", kind: "enum" }])).toMatchObject({
      ok: true,
      fills: { fields: literal([status]) },
    });
    expect(
      fill([{ name: "status", label: "Status", kind: "enum", options: ["open", "closed"] }]),
    ).toMatchObject({ ok: true, fills: { fields: literal([status]) } });
  });

  test("RecordList's optional filterFields: left out shows none, empty is admitted, a relationship goes by its stored key", () => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(
        table(
          readFileSync(
            resolve(process.cwd(), "packages/catalog/src/templates/record-list.tsx"),
            "utf8",
          ),
          "RecordList",
        ),
      ),
    ]);
    const list = loaded.templates.get("RecordList")!.table;
    const fillList = (filterFields?: JsonValue, relationshipFilters?: boolean) =>
      libraryTemplateFillsV1(
        list,
        {
          collection: literal("tickets"),
          titleField: { kind: "field-path", path: ["title"] },
          presentation: literal("table"),
          ...(filterFields === undefined ? {} : { filterFields: literal(filterFields) }),
          ...(relationshipFilters === undefined
            ? {}
            : { relationshipFilters: literal(relationshipFilters) }),
        },
        filterSchema,
        libraryTemplateIdentityV1(loaded),
      );
    const left = fillList();
    expect(left.ok && left.fills.filterFields).toBe(undefined);
    expect(fillList([])).toMatchObject({ ok: true, fills: { filterFields: literal([]) } });
    // relationshipFilters, which keeps the options loader, follows filterFields whatever is supplied.
    expect(left).toMatchObject({ ok: true, fills: { relationshipFilters: literal(false) } });
    expect(fillList(undefined, true)).toMatchObject({
      ok: true,
      fills: { relationshipFilters: literal(false) },
    });
    const owner = { name: "ownerId", label: "Owner", kind: "relationship" };
    expect(fillList([owner], false)).toMatchObject({
      ok: true,
      fills: { filterFields: literal([owner]), relationshipFilters: literal(true) },
    });
    expect(fillList([{ ...owner, options: [] }])).toMatchObject({
      ok: false,
      slot: "filterFields.0.options",
    });
    expect(fillList([{ ...owner, name: "id" }])).toMatchObject({
      ok: false,
      slot: "filterFields.0",
    });
  });

  test.each([
    ["no candidates", undefined, "users", "fields"],
    ["a non-array", { name: "status" }, "tickets", "fields"],
    ["an empty array", [], "tickets", "fields"],
    [
      "a name outside the candidates",
      [{ name: "title", label: "Title", kind: "enum" }],
      "tickets",
      "fields.0",
    ],
    [
      "a relationship key",
      [{ name: "ownerId", label: "Owner", kind: "enum" }],
      "tickets",
      "fields.0",
    ],
    [
      "a duplicate",
      [
        { name: "urgent", label: "Urgent", kind: "boolean" },
        { name: "urgent", label: "Again", kind: "boolean" },
      ],
      "tickets",
      "fields.1",
    ],
    ["an empty label", [{ name: "urgent", label: " ", kind: "boolean" }], "tickets", "fields.0"],
    [
      "an extra member",
      [{ name: "urgent", label: "Urgent", kind: "boolean", icon: "flag" }],
      "tickets",
      "fields.0",
    ],
    [
      "a mismatched kind",
      [{ name: "status", label: "Status", kind: "boolean" }],
      "tickets",
      "fields.0.kind",
    ],
    [
      "other enum options",
      [{ name: "status", label: "Status", kind: "enum", options: ["open"] }],
      "tickets",
      "fields.0.options",
    ],
    [
      "other enum colors",
      [
        {
          name: "status",
          label: "Status",
          kind: "enum",
          options: ["open", "closed"],
          colors: [
            { value: "open", color: "red" },
            { value: "closed", color: "green" },
          ],
        },
      ],
      "tickets",
      "fields.0.colors",
    ],
    [
      "reordered enum colors",
      [
        {
          name: "status",
          label: "Status",
          kind: "enum",
          options: ["open", "closed"],
          colors: [
            { value: "closed", color: "green" },
            { value: "open", color: "blue" },
          ],
        },
      ],
      "tickets",
      "fields.0.colors",
    ],
    [
      "colors on a non-enum",
      [{ name: "due", label: "Due", kind: "date", colors: [] }],
      "tickets",
      "fields.0.colors",
    ],
    [
      "options on a non-enum",
      [{ name: "due", label: "Due", kind: "date", options: [] }],
      "tickets",
      "fields.0.options",
    ],
    [
      "options on a number",
      [{ name: "priority", label: "Priority", kind: "number", options: [] }],
      "tickets",
      "fields.0.options",
    ],
    [
      "a number field declared as a date",
      [{ name: "priority", label: "Priority", kind: "date" }],
      "tickets",
      "fields.0.kind",
    ],
    [
      "a text field declared as a number",
      [{ name: "title", label: "Title", kind: "number" }],
      "tickets",
      "fields.0",
    ],
  ] satisfies readonly [string, JsonValue | undefined, string, string][])(
    "refuses %s with KST_TEMPLATE_FILL_COMBINATION_UNLISTED at %s",
    (_label, fields, collection, slot) => {
      expect(fill(fields, collection)).toEqual({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot,
        upstream: { collection },
        repair: { id: "fix-template-fill", params: { slot, upstream: { collection } } },
      });
    },
  );

  test("preparation admits filter-fields only on { name, label, kind } records with a literal-union kind", () => {
    for (const bad of [
      fieldFilterSource.replace(
        'readonly kind: "enum" | "boolean" | "date" | "number";',
        "readonly kind: string;",
      ),
      fieldFilterSource.replace(/\n *readonly label: string;/u, ""),
      // The element type stops being an array: `readonly { ... }[]` becomes `{ ... }`.
      fieldFilterSource
        .replace(/hole<\n( *)readonly \{\n/u, "hole<\n$1{\n")
        .replace(/\n( *)\}\[\]\n( *)>\("fields"/u, '\n$1}\n$2>("fields"'),
    ]) {
      expect(bad).not.toBe(fieldFilterSource);
      expect(prepared(bad, "FieldFilter")).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        reason: "invalid-hole",
        slot: "fields",
      });
    }
  });

  test("an optional filter-fields slot left out stays out, even over a collection without candidates", () => {
    const optional = fieldFilterSource.replace(
      'from: "filter-fields",',
      'from: "filter-fields",\n              required: false,',
    );
    expect(optional).not.toBe(fieldFilterSource);
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(table(optional, "FieldFilter")),
    ]);
    const optionalTable = loaded.templates.get("FieldFilter")!.table;
    expect(optionalTable.slots.find((slot) => slot.id === "fields")?.required).toBe(false);
    for (const collection of ["tickets", "users"]) {
      const result = libraryTemplateFillsV1(
        optionalTable,
        { collection: literal(collection) },
        filterSchema,
        libraryTemplateIdentityV1(loaded),
      );
      expect(result).toMatchObject({ ok: true });
      expect(result.ok && result.fills).not.toHaveProperty("fields");
    }
  });
});

describe("field-tones source", () => {
  const toneSchema: LibraryTemplateSourceFactsV1 = {
    generation: "tones",
    routeLinks: [],
    collections: {
      tickets: {
        key: "tickets",
        descriptors: {
          title: { type: "text", required: true },
          status: { type: "enum", values: ["open", "closed"], required: true },
          urgent: { type: "boolean", required: false },
          due: { type: "date", required: false },
        },
      },
    },
  };
  let tones: TemplateSlotTable;
  let toneIdentify: LibraryTemplateIdentityV1;
  beforeAll(() => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(
        table(
          `import { hole } from "karst/templates";
      import type { CollectionName } from "karst/db";
      export function Tones() { const collection = hole<CollectionName>("collection");
        return <p data-collection={collection} data-tones={hole<readonly { key: string; value: string; tone: "default" | "secondary" | "outline" | "success" | "warning" | "error" }[]>("tones", { from: "field-tones", of: "collection", required: false })} />; }`,
          "Tones",
        ),
      ),
    ]);
    tones = loaded.templates.get("Tones")!.table;
    toneIdentify = libraryTemplateIdentityV1(loaded);
  });
  const completeTones = (value?: JsonValue) =>
    libraryTemplateFillsV1(
      tones,
      { collection: literal("tickets"), ...(value === undefined ? {} : { tones: literal(value) }) },
      toneSchema,
      toneIdentify,
    );
  test("omission has no default; enum and boolean members remain distinct pairs", () => {
    expect(completeTones()).toEqual({ ok: true, fills: { collection: literal("tickets") } });
    const value: JsonValue = [
      { key: "status", value: "open", tone: "success" },
      { key: "status", value: "closed", tone: "secondary" },
      { key: "urgent", value: "true", tone: "warning" },
      { key: "urgent", value: "false", tone: "outline" },
    ];
    expect(completeTones(value)).toMatchObject({ ok: true, fills: { tones: literal(value) } });
    expect(completeTones([])).toMatchObject({ ok: true, fills: { tones: literal([]) } });
    expect(
      lookupTemplateSlotV1(specializeTemplateV1(tones, toneSchema, "tones"), "tones", {
        collection: "tickets",
      }),
    ).toMatchObject({ ok: true, entry: { kind: "literal", collection: "tickets" } });
  });
  test.each([
    [[{ key: "title", value: "open", tone: "success" }], "tones.0.key"],
    [[{ key: "due", value: "open", tone: "success" }], "tones.0.key"],
    [[{ key: "status", value: "other", tone: "success" }], "tones.0.value"],
    [[{ key: "urgent", value: true, tone: "success" }], "tones.0.value"],
    [[{ key: "urgent", value: "yes", tone: "success" }], "tones.0.value"],
    [[{ key: "status", value: "open", tone: "danger" }], "tones.0.tone"],
    [[{ key: "status", value: "open" }], "tones.0.tone"],
    [[{ key: "status", value: "open", tone: "success", extra: 1 }], "tones.0.extra"],
    [
      [
        { key: "status", value: "open", tone: "success" },
        { key: "status", value: "open", tone: "error" },
      ],
      "tones.1.value",
    ],
  ] satisfies readonly [JsonValue, string][])("refuses %j at %s", (value, slot) => {
    expect(completeTones(value)).toEqual({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot,
      upstream: { collection: "tickets" },
      repair: { id: "fix-template-fill", params: { slot, upstream: { collection: "tickets" } } },
    });
  });
});

describe("field-colors source", () => {
  const colorSchema: LibraryTemplateSourceFactsV1 = {
    generation: "colors",
    routeLinks: [],
    collections: {
      tickets: {
        key: "tickets",
        descriptors: {
          title: { type: "text", required: true },
          status: {
            type: "enum",
            values: ["open", "review", "closed"],
            colors: { open: "blue", closed: "gray" },
            required: true,
          },
          urgent: { type: "boolean", required: false },
        },
      },
      notes: { key: "notes", descriptors: { body: { type: "text", required: true } } },
    },
  };
  let colors: TemplateSlotTable;
  let colorIdentify: LibraryTemplateIdentityV1;
  beforeAll(() => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(
        table(
          `import { hole } from "karst/templates";
      import type { CollectionName } from "karst/db";
      export function Colors() { const collection = hole<CollectionName>("collection");
        return <p data-collection={collection} data-colors={hole<readonly { readonly key: string; readonly value: string; readonly color: "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray" }[]>("colors", { from: "field-colors", of: "collection", required: false })} />; }`,
          "Colors",
        ),
      ),
    ]);
    expect(loaded.diagnostics).toEqual([]);
    colors = loaded.templates.get("Colors")!.table;
    colorIdentify = libraryTemplateIdentityV1(loaded);
  });
  const complete = (value?: JsonValue, collection = "tickets") =>
    libraryTemplateFillsV1(
      colors,
      {
        collection: literal(collection),
        ...(value === undefined ? {} : { colors: literal(value) }),
      },
      colorSchema,
      colorIdentify,
    );
  // Declared colors stay; review takes the first hue no declared value uses.
  const resolved = [
    { key: "status", value: "open", color: "blue" },
    { key: "status", value: "review", color: "green" },
    { key: "status", value: "closed", color: "gray" },
  ];
  test("fills each enum field's resolved value colors from the schema", () => {
    expect(complete()).toEqual({
      ok: true,
      fills: { collection: literal("tickets"), colors: literal(resolved) },
    });
    expect(complete(undefined, "notes")).toEqual({
      ok: true,
      fills: { collection: literal("notes"), colors: literal([]) },
    });
    expect(complete(resolved)).toMatchObject({ ok: true, fills: { colors: literal(resolved) } });
  });
  test("replaces a supplied or recorded value that differs from the schema's", () => {
    expect(complete([{ key: "status", value: "open", color: "red" }])).toMatchObject({
      ok: true,
      fills: { colors: literal(resolved) },
    });
  });
});

describe("field-decimals source", () => {
  const decimalSchema: LibraryTemplateSourceFactsV1 = {
    generation: "decimals",
    routeLinks: [],
    collections: {
      menuItem: {
        key: "menuItem",
        descriptors: {
          name: { type: "text", required: true },
          price: { type: "number", required: true, decimals: 2 },
          stock: { type: "number", required: false },
        },
      },
      notes: { key: "notes", descriptors: { body: { type: "text", required: true } } },
      orders: {
        key: "orders",
        descriptors: {
          item: { type: "relationship", collection: "menuItem", required: true },
          total: { type: "number", required: true, decimals: 2 },
          qty: { type: "number", required: true },
          pieces: { type: "number", required: true, decimals: 0 },
        },
      },
    },
  };
  let decimals: TemplateSlotTable;
  let rolled: TemplateSlotTable;
  let decimalIdentify: LibraryTemplateIdentityV1;
  beforeAll(() => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(
        table(
          `import { hole } from "karst/templates";
      import type { CollectionName } from "karst/db";
      export function Decimals() { const collection = hole<CollectionName>("collection");
        return <p data-collection={collection} data-decimals={hole<Readonly<Record<string, number>>>("decimals", { from: "field-decimals", of: "collection", required: false })} />; }`,
          "Decimals",
        ),
      ),
      libraryTemplateRecordV1(
        table(
          `import { hole } from "karst/templates";
      import type { CollectionName } from "karst/db";
      export function Rolled() { const collection = hole<CollectionName>("collection");
        return <p data-collection={collection} data-columns={hole<object>("aggregateColumns", { of: "collection", from: "aggregate-columns", required: false })} data-decimals={hole<Readonly<Record<string, number>>>("decimals", { from: "field-decimals", of: "collection", required: false })} />; }`,
          "Rolled",
        ),
      ),
    ]);
    expect(loaded.diagnostics).toEqual([]);
    decimals = loaded.templates.get("Decimals")!.table;
    rolled = loaded.templates.get("Rolled")!.table;
    decimalIdentify = libraryTemplateIdentityV1(loaded);
  });
  const complete = (value?: JsonValue, collection = "menuItem") =>
    libraryTemplateFillsV1(
      decimals,
      {
        collection: literal(collection),
        ...(value === undefined ? {} : { decimals: literal(value) }),
      },
      decimalSchema,
      decimalIdentify,
    );
  test("fills each number field's declared decimals from the schema; none declared leaves it unfilled", () => {
    expect(complete()).toEqual({
      ok: true,
      fills: { collection: literal("menuItem"), decimals: literal({ price: 2 }) },
    });
    expect(complete(undefined, "notes")).toEqual({
      ok: true,
      fills: { collection: literal("notes") },
    });
  });
  test("refuses a sent value that differs from the schema's, naming one field add of each declared number field it changes with the sent digits; the same value fills", () => {
    expect(complete({ price: 2 })).toEqual({
      ok: true,
      fills: { collection: literal("menuItem"), decimals: literal({ price: 2 }) },
    });
    const leave = "decimals come from each number field's declaration: leave decimals out";
    const add = (...fields: object[]) =>
      JSON.stringify({ kind: "collection.field.add", collection: "menuItem", fields });
    const each = `${leave}, and set them on the fields with this collection.field.add:`;
    for (const [value, collection, reason] of [
      // Each declared number field the value changes, whole, with the digits sent.
      [
        { price: 3, stock: 1 },
        "menuItem",
        `${each} ${add({ name: "price", type: "number", required: true, decimals: 3 }, { name: "stock", type: "number", decimals: 1 })}`,
      ],
      // A field left out of the value removes its decimals.
      [
        { stock: 0 },
        "menuItem",
        `${each} ${add({ name: "price", type: "number", required: true }, { name: "stock", type: "number", decimals: 0 })}`,
      ],
      // No declared number field, a field that is not a number, or digits out of range: only leave it out.
      [{ price: 2 }, "notes", leave],
      [{ price: 2, name: 1 }, "menuItem", leave],
      [{ price: 2, stock: 11 }, "menuItem", leave],
    ] as const)
      expect(complete(value, collection)).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "decimals",
        reason,
      });
  });
  test("an aggregate over a number field shows that field's decimals under its key, an average at least two; a count shows none", () => {
    const rollup = (key: string, aggregate: string, valueField?: string) => ({
      key,
      header: key,
      relatedCollection: "orders",
      parentField: "itemId",
      aggregate,
      ...(valueField === undefined ? {} : { valueField }),
      ...(aggregate === "latest" ? { orderField: "qty" } : {}),
    });
    const filled = libraryTemplateFillsV1(
      rolled,
      {
        collection: literal("menuItem"),
        aggregateColumns: literal([
          rollup("revenue", "sum", "total"),
          rollup("averageTotal", "average", "total"),
          rollup("lastTotal", "latest", "total"),
          rollup("units", "sum", "qty"),
          rollup("pieces", "sum", "pieces"),
          rollup("averagePieces", "average", "pieces"),
          rollup("orders", "count"),
        ]),
      },
      decimalSchema,
      decimalIdentify,
    );
    expect(filled, JSON.stringify(filled)).toMatchObject({
      ok: true,
      // An average shows at least two digits: one of whole pieces, 2.5, is not 3.
      fills: {
        decimals: literal({
          price: 2,
          revenue: 2,
          averageTotal: 2,
          lastTotal: 2,
          pieces: 0,
          averagePieces: 2,
        }),
      },
    });
  });
  test("an update replaces a recorded value the schema changed since", () => {
    const recorded = { collection: literal("menuItem"), decimals: literal({ price: 3 }) };
    const next = libraryRecordedSchemaFillsRefreshedV1(decimals, recorded, recorded, decimalSchema);
    expect(libraryTemplateFillsV1(decimals, next, decimalSchema, decimalIdentify)).toEqual({
      ok: true,
      fills: { collection: literal("menuItem"), decimals: literal({ price: 2 }) },
    });
  });
});

describe("chart-data source", () => {
  let chart: TemplateSlotTable;
  let chartIdentify: LibraryTemplateIdentityV1;
  beforeAll(() => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(
        table(
          readFileSync(
            resolve(process.cwd(), "packages/catalog/src/templates/data-chart.tsx"),
            "utf8",
          ),
          "DataChart",
        ),
      ),
    ]);
    chart = loaded.templates.get("DataChart")!.table;
    chartIdentify = libraryTemplateIdentityV1(loaded);
  });
  const fill = (data?: JsonValue, kind = "bar") =>
    libraryTemplateFillsV1(
      chart,
      { kind: literal(kind), ...(data === undefined ? {} : { data: literal(data) }) },
      schema,
      chartIdentify,
    );
  test("checks embedded data without collection facts and leaves absent data required", () => {
    expect(chart.slots.find((slot) => slot.id === "data")).toMatchObject({
      kind: "literal",
      from: "chart-data",
      required: true,
      dependsOn: [],
    });
    expect(fill()).toEqual({ ok: true, fills: { kind: literal("bar") } });
    const data: JsonValue = {
      labels: ["A", "B"],
      datasets: [
        { label: "First", data: [1, null] },
        { label: "Second", data: [-2, 3] },
      ],
    };
    for (const kind of ["bar", "line"])
      expect(fill(data, kind)).toMatchObject({ ok: true, fills: { data: literal(data) } });
    const one: JsonValue = { labels: ["A"], datasets: [{ label: "First", data: [1] }] };
    for (const kind of ["pie", "donut"]) expect(fill(one, kind)).toMatchObject({ ok: true });
    const limit: JsonValue = {
      labels: Array.from({ length: 100 }, (_, i) => String(i)),
      datasets: Array.from({ length: 10 }, () => ({ label: "D", data: Array(100).fill(null) })),
    };
    expect(fill(limit)).toMatchObject({ ok: true });
  });
  test.each([
    [null, "bar", "data"],
    [{ labels: [1], datasets: [] }, "bar", "data.labels.0"],
    [{ labels: Array(101).fill("A"), datasets: [] }, "bar", "data.labels"],
    [{ labels: [], datasets: Array(11).fill({ label: "D", data: [] }) }, "bar", "data.datasets"],
    [{ labels: [], datasets: [] }, "pie", "data.datasets"],
    [
      {
        labels: [],
        datasets: [
          { label: "D", data: [] },
          { label: "D", data: [] },
        ],
      },
      "donut",
      "data.datasets",
    ],
    [{ labels: ["A"], datasets: [{ label: "D", data: [] }] }, "bar", "data.datasets.0.data"],
    [
      { labels: ["A"], datasets: [{ label: "D", data: [Infinity] }] },
      "bar",
      "data.datasets.0.data.0",
    ],
    [{ labels: ["A"], datasets: [{ label: "D", data: ["1"] }] }, "bar", "data.datasets.0.data.0"],
    [{ labels: [], datasets: [{ data: [] }] }, "bar", "data.datasets.0.label"],
    [
      { labels: [], datasets: [{ label: "D", data: [], color: "red" }] },
      "bar",
      "data.datasets.0.color",
    ],
    [{ labels: [], datasets: [], extra: true }, "bar", "data.extra"],
    [{ datasets: [] }, "bar", "data.labels"],
    [{ labels: [] }, "bar", "data.datasets"],
  ] satisfies readonly [JsonValue, string, string][])(
    "refuses %j for %s at %s",
    (data, kind, slot) => {
      expect(fill(data, kind)).toEqual({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot,
        upstream: {},
        repair: { id: "fix-template-fill", params: { slot, upstream: {} } },
      });
    },
  );
});

describe("create-fields and edit-fields sources with links", () => {
  const formSchema: LibraryTemplateSourceFactsV1 = {
    generation: "form-fields",
    routeLinks: [],
    collections: {
      tasks: {
        key: "tasks",
        descriptors: {
          label: { type: "text", required: true },
          project: { type: "relationship", collection: "projects", required: true },
          owner: { type: "relationship", collection: "users", required: false },
          status: { type: "enum", values: ["open", "closed"], required: false },
        },
      },
      comments: {
        key: "comments",
        descriptors: {
          body: { type: "text", required: true },
          author: { type: "relationship", collection: "users", required: false },
        },
      },
      projects: { key: "projects", descriptors: { title: { type: "text", required: true } } },
      users: { key: "users", descriptors: { name: { type: "text", required: true } } },
    },
  };
  const rowSource = `import { hole } from "karst/templates";
export function TaskRow() {
  const action = (rowId: string) => <div data-id={rowId}>{hole<JSX.Element>("action")}</div>;
  return <section>{action("t1")}</section>;
}`;
  const authored = (module: string) =>
    readFileSync(resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`), "utf8");
  let forms: Readonly<Record<"create" | "edit" | "importCsv" | "row", TemplateSlotTable>>;
  let formIdentify: LibraryTemplateIdentityV1;
  beforeAll(() => {
    const loaded = loadLibraryTemplatesV1([
      libraryTemplateRecordV1(table(authored("create"), "CreateRecordAction")),
      libraryTemplateRecordV1(table(authored("edit"), "EditRecordAction")),
      libraryTemplateRecordV1(table(authored("import-csv"), "ImportCsvAction")),
      libraryTemplateRecordV1(table(rowSource, "TaskRow")),
    ]);
    expect(loaded.diagnostics).toEqual([]);
    const admitted = (name: string) => loaded.templates.get(name)!.table;
    forms = {
      create: admitted("CreateRecordAction"),
      edit: admitted("EditRecordAction"),
      importCsv: admitted("ImportCsvAction"),
      row: admitted("TaskRow"),
    };
    formIdentify = libraryTemplateIdentityV1(loaded);
  });
  const fill = (form: "create" | "edit" | "importCsv", fields?: JsonValue, collection = "tasks") =>
    libraryTemplateFillsV1(
      forms[form],
      {
        collection: literal(collection),
        ...(fields === undefined ? {} : { fields: literal(fields) }),
      },
      formSchema,
      formIdentify,
    );
  const label = { name: "label", label: "Label", input: "text", required: true };
  const project = {
    name: "projectId",
    label: "Project",
    input: "relationship",
    required: true,
    collection: "projects",
  };
  const owner = {
    name: "ownerId",
    label: "Owner",
    input: "relationship",
    required: false,
    collection: "users",
  };
  const status = {
    name: "status",
    label: "Status",
    input: "enum",
    required: false,
    options: ["open", "closed"],
    colors: [
      { value: "open", color: "blue" },
      { value: "closed", color: "green" },
    ],
  };

  test.each(["create", "edit"] as const)(
    "an omitted %s list defaults to every input in declaration order, each link as a picker entry",
    (form) => {
      const result = fill(form);
      expect(result.ok && result.fills.fields).toEqual(literal([label, project, owner, status]));
    },
  );

  test.each(["create", "edit"] as const)(
    "a supplied %s list keeps two links in the caller's order and with the caller's labels",
    (form) => {
      const fields: JsonValue = [{ ...owner, label: "Assignee" }, label, project];
      const result = fill(form, fields);
      expect(result.ok && result.fills.fields).toEqual(literal(fields));
    },
  );

  test("create takes an optional link, leaves it out, or requires a pick; a required link needs an entry", () => {
    expect(fill("create", [label, project, owner])).toMatchObject({ ok: true });
    expect(fill("create", [label, project])).toMatchObject({ ok: true });
    expect(fill("create", [label, project, { ...owner, required: true }])).toMatchObject({
      ok: true,
    });
    // A fixed record id stands in for the required link's picker.
    expect(
      fill("create", [label, { name: "projectId", label: "Project", fixed: "p1" }, owner]),
    ).toMatchObject({ ok: true });
    // A fixed entry holds only its value: a link target beside it would reach the option loader unchecked.
    expect(
      fill("create", [
        label,
        {
          name: "projectId",
          label: "Project",
          fixed: "p1",
          input: "relationship",
          required: true,
          collection: "users",
        },
        owner,
      ]),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.projectId",
    });
    expect(fill("create", [label, owner])).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields",
      upstream: { collection: "tasks" },
    });
    expect(fill("create", [label, { ...project, required: false }])).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.projectId.required",
      repair: { params: { actual: false, expected: true } },
    });
    // Edit takes any subset.
    expect(fill("edit", [owner])).toMatchObject({ ok: true });
  });

  test.each([
    ["another target", [label, { ...project, collection: "users" }], "fields.projectId.collection"],
    [
      "no target",
      [label, { name: "projectId", label: "Project", input: "relationship", required: true }],
      "fields.projectId.collection",
    ],
    ["the authored field name", [label, { ...project, name: "project" }], "fields.project"],
    [
      "a scalar field as a link",
      [{ ...label, input: "relationship", collection: "projects" }, project],
      "fields.label.input",
    ],
    ["a link as a text input", [label, { ...project, input: "text" }], "fields.projectId.input"],
    ["a repeated link", [label, project, project], "fields.projectId"],
    [
      "enum options without colors",
      [label, project, { ...status, colors: undefined }],
      "fields.status.colors",
    ],
    [
      "other enum colors",
      [
        label,
        project,
        {
          ...status,
          colors: [
            { value: "open", color: "blue" },
            { value: "closed", color: "red" },
          ],
        },
      ],
      "fields.status.colors",
    ],
  ] satisfies readonly [string, JsonValue, string][])(
    "create and edit refuse %s with KST_TEMPLATE_FILL_COMBINATION_UNLISTED at %s",
    (_label, fields, slot) => {
      for (const form of ["create", "edit"] as const) {
        expect(fill(form, fields), form).toMatchObject({
          ok: false,
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          slot,
          upstream: { collection: "tasks" },
        });
      }
      const retargeted = { ...project, collection: "users" };
      for (const [form, fields] of [
        ["edit", [retargeted]],
        ["create", [label, retargeted]],
      ] as const)
        expect(fill(form, fields)).toMatchObject({
          repair: { params: { actual: "users", expected: "projects" } },
        });
    },
  );

  test("a form whose type has no relationship input takes no link entries", () => {
    // CSV import has no picker: a required link needs a fixed value, an optional one is left out.
    expect(fill("importCsv")).toEqual({
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      collection: "tasks",
      fields: ["projectId"],
      repair: {
        id: "supply-create-fields",
        params: { collection: "tasks", fields: ["projectId"] },
      },
    });
    expect(fill("importCsv", [label, project])).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.projectId",
    });
    expect(
      fill("importCsv", [label, { name: "projectId", label: "Project", fixed: "p1" }]),
    ).toMatchObject({ ok: true });
    const comments = fill("importCsv", undefined, "comments");
    expect(comments.ok && comments.fills.fields).toEqual(
      literal([{ name: "body", label: "Body", input: "text", required: true }]),
    );
  });

  test("a filled edit form prints both link entries once and one option loader over the form's collection", () => {
    const completed = libraryTemplateFillsV1(
      forms.row,
      {
        action: {
          kind: "child-template",
          table: forms.edit,
          fills: { collection: literal("tasks"), rowId: scope("rowId") },
        },
      },
      formSchema,
      formIdentify,
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const filled = fillTemplate(forms.row, completed.fills, {
      program: null,
      instanceKey: "form",
    });
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const printed = printTopLevelDecl(filled.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    // The form's entries; the server function names only the form's collection and the entry.
    for (const target of ["projects", "users"])
      expect(printed.split(`collection: "${target}"`)).toHaveLength(2);
    expect(printed.match(/loadOptions=/gu)).toHaveLength(1);
    expect(printed).toContain('relationshipOptions({ collection: "tasks", field: name as never })');
  });
});
