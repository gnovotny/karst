/**
 * Scaffold labels a first write can set without a source edit: CollectionPage's `title` and
 * `description`, RelatedRecordList's `createLabel` and its `title`, which defaults to the related
 * collection's plural label (the sol customers-orders trials, 2026-11-26, hand-edited each). A label
 * left out prints the code the template printed before it had the slot, byte for byte: the test
 * fills the shipped template and a copy with the slot's code cut out, and compares the module text.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  fillTemplate,
  prepareTemplate,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import {
  LIBRARY_SHOWN_TEXT_PROPS_V1,
  libraryTemplateFillsV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateIdentityV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates";
import { filledModuleText } from "./helpers/filled-module";

const schema: LibraryTemplateSourceFactsV1 = {
  generation: "labels",
  routeLinks: [],
  collections: {
    customers: { key: "customers", descriptors: { name: { type: "text", required: true } } },
    orders: {
      key: "orders",
      descriptors: {
        customer: { type: "relationship", collection: "customers", required: true },
        description: { type: "text", required: true },
      },
    },
  },
};
const MODULES = {
  CollectionPage: "collection-page",
  RecordList: "record-list",
  RecordDetail: "record-detail",
  RelatedRecordList: "related-record-list",
  CreateRecordAction: "create",
  ExportCsvAction: "export-csv",
  ChangeFieldAction: "change-field",
  RecordKanban: "record-kanban",
} as const;
type Name = keyof typeof MODULES;
const shipped = (name: Name): string =>
  readFileSync(
    resolve(import.meta.dirname, `../../catalog/src/templates/${MODULES[name]}.tsx`),
    "utf8",
  );

/** A template's tables from its module text: the shipped text, or a copy with a slot cut out. */
function tablesOf(texts: Partial<Record<Name, string>> = {}) {
  const sources = (Object.keys(MODULES) as Name[]).map((name) => ({
    name,
    source: normalizeLibraryTemplateModuleV1(
      `templates/${MODULES[name]}.tsx`,
      texts[name] ?? shipped(name),
    ),
  }));
  sources.push({
    name: "DetailHost" as Name,
    source: normalizeLibraryTemplateModuleV1(
      "templates/detail-host.tsx",
      `import { hole } from "karst/templates";
  export function DetailHost() {
    const selectedId: () => string | undefined = () => "first";
    return <div>{hole<JSX.Element>("detail")}</div>;
  }`,
    ),
  });
  const tables = new Map<string, TemplateSlotTable>(
    sources.map(({ name, source }) => {
      const result = prepareTemplate(source, name, { templateOrigin: "library" });
      if (!result.ok) throw new Error(JSON.stringify(result));
      return [name, result.table] as const;
    }),
  );
  const identify = Object.assign(
    (table: TemplateSlotTable) => [...tables].find(([, row]) => row === table)?.[0],
    { familyParts: new Set<string>() },
  ) satisfies LibraryTemplateIdentityV1;
  const modules = sources.map(({ source }) => source);
  return { tables, identify, modules };
}

/** Cuts `pattern` out of `text`, which must hold it `count` times. */
function cut(text: string, pattern: RegExp, count: number, by = ""): string {
  expect(text.match(new RegExp(pattern.source, "gu"))).toHaveLength(count);
  return text.replaceAll(new RegExp(pattern.source, "gu"), by);
}

const literal = (value: string): TemplateFillValue => ({ kind: "literal", value });

describe("CollectionPage title and description", () => {
  async function page(
    texts: Partial<Record<Name, string>>,
    labels: Readonly<Record<string, TemplateFillValue>> = {},
  ): Promise<string> {
    const { tables, identify, modules } = tablesOf(texts);
    const completed = libraryTemplateFillsV1(
      tables.get("CollectionPage")!,
      {
        collection: literal("customers"),
        ...labels,
        list: {
          kind: "child-template",
          table: tables.get("RecordList")!,
          fills: {
            presentation: literal("table"),
            titleField: { kind: "field-path", path: ["name"] },
          },
        },
      } as never,
      schema,
      identify,
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    return filledModuleText(
      fillTemplate(tables.get("CollectionPage")!, completed.fills, {
        program: null,
        instanceKey: "labels",
        modules,
      }),
    );
  }

  test("left out, the page prints what the template without either slot prints", async () => {
    const without = cut(
      cut(
        shipped("CollectionPage"),
        /hole<string>\("title", \{[^}]*\}\) \?\? pluralLabel\(collection\)/u,
        2,
        "pluralLabel(collection)",
      ),
      /\{hole<string>\("description", \{[^}]*\}\) && \(\s*<p[\s\S]*?<\/p>\s*\)\}/u,
      1,
    );
    const text = await page({});
    expect(text).toBe(await page({ CollectionPage: without }));
    expect(text).toContain("{pluralLabel(collection)}");
    expect(text).not.toContain("<p");
  });

  test("a title heads the page and names the document; a description is a line under the heading", async () => {
    const text = await page(
      {},
      { title: literal("Our customers"), description: literal("People we make things for.") },
    );
    expect(text).toMatch(/<h1 [^>]*>\s*Our customers\s*<\/h1>/u);
    expect(text).toMatch(/<Title>\s*\{pageTitle\("Our customers"\)\}\s*<\/Title>/u);
    expect(text).toMatch(
      /<p class="w-full text-muted-foreground">\s*People we make things for\.\s*<\/p>/u,
    );
    expect(text).not.toContain("pluralLabel(");
    expect(text).not.toContain("&&");
  });
});

describe("where CollectionPage's labels print", () => {
  test("filled like the recipe app's page: title as text and in pageTitle(), eyebrow as text, the action's label and the list's emptyText as declared props, the list's createLabel formatted; width and headingSize decide", () => {
    const { tables, identify, modules } = tablesOf();
    const completed = libraryTemplateFillsV1(
      tables.get("CollectionPage")!,
      {
        collection: literal("customers"),
        title: literal("Your recipes"),
        eyebrow: literal("The recipe box"),
        description: literal("A home for the recipes you love to make."),
        headingSize: literal("display"),
        width: literal("normal"),
        actions: {
          kind: "child-list",
          items: [
            {
              key: "c:63ljhl",
              table: tables.get("CreateRecordAction")!,
              fills: { label: literal("Add recipe"), dialog: { kind: "literal", value: true } },
            },
          ],
        },
        list: {
          kind: "child-template",
          key: "c:fafc4k",
          table: tables.get("RecordList")!,
          fills: {
            presentation: literal("table"),
            titleField: { kind: "field-path", path: ["name"] },
            createLabel: literal("Add recipe"),
            emptyText: literal("No recipes yet."),
            newHint: { kind: "literal", value: true },
          },
        },
      } as never,
      schema,
      identify,
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = fillTemplate(tables.get("CollectionPage")!, completed.fills, {
      program: null,
      instanceKey: "recipe",
      modules,
      shownTextProps: LIBRARY_SHOWN_TEXT_PROPS_V1,
    });
    if (result.kind !== "filled") throw new Error(JSON.stringify(result));
    const labels = [
      "title",
      "eyebrow",
      "description",
      "actions[0]/label",
      "list/emptyText",
      "list/createLabel",
    ];
    expect(
      Object.entries(result.prints.places).flatMap(([address, rows]) =>
        rows
          .filter((row) => labels.includes(row.slot))
          .map((row) => `${address} ${row.slot} ${row.kind}`),
      ),
    ).toEqual([
      "root/0 title expression",
      "root/0 eyebrow text",
      "root/0 title text",
      "root/0 actions[0]/label prop",
      "root/0 description text",
      "c:fafc4k/0 list/emptyText prop",
      "c:fafc4k/0 list/createLabel formatted",
    ]);
    // The CRUD parameter `createLabel` fills `actions[0]/label` (a `prop`) and `list/createLabel`,
    // which `RecordListView` shows inside "Use … to add one." (`formatted`); neither decides.
    expect(result.prints.decides).toEqual(expect.arrayContaining(["headingSize", "width"]));
    expect(result.prints.decides.filter((slot) => labels.includes(slot))).toEqual([]);
  });
});

describe("RelatedRecordList title and createLabel", () => {
  async function detail(
    texts: Partial<Record<Name, string>>,
    labels: Readonly<Record<string, TemplateFillValue>> = {},
  ): Promise<string> {
    const { tables, identify, modules } = tablesOf(texts);
    const completed = libraryTemplateFillsV1(
      tables.get("RecordDetail")!,
      {
        collection: literal("customers"),
        id: { kind: "scope-binding", name: "selectedId" },
        sections: {
          kind: "child-list",
          items: [
            {
              table: tables.get("RelatedRecordList")!,
              fills: {
                id: { kind: "scope-binding", name: "id" },
                relatedCollection: literal("orders"),
                parentField: { kind: "field-path", path: ["customerId"] },
                withCreate: { kind: "literal", value: true },
                ...labels,
              },
            },
          ],
        },
      } as never,
      schema,
      identify,
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    return filledModuleText(
      fillTemplate(
        tables.get("DetailHost")!,
        {
          detail: {
            kind: "child-template",
            table: tables.get("RecordDetail")!,
            fills: completed.fills,
          },
        },
        { program: null, instanceKey: "labels", modules },
      ),
    );
  }

  test("createLabel left out prints what the template without it prints; given, it labels New", async () => {
    const without = cut(
      shipped("RelatedRecordList"),
      /label=\{hole<string>\("createLabel", \{[^}]*\}\)\}/u,
      1,
    );
    const text = await detail({});
    expect(text).toBe(await detail({ RelatedRecordList: without }));
    expect(text).not.toMatch(/<CreateRecordForm[^>]* label=/u);
    expect(await detail({}, { createLabel: literal("Add order") })).toMatch(
      /<CreateRecordForm[^>]* label="Add order"/u,
    );
  });

  test("the heading defaults to the related collection's plural label; a title replaces it, and an empty one shows none", async () => {
    expect(await detail({})).toContain('const title: string = pluralLabel("orders");');
    expect(await detail({}, { title: literal("Open orders") })).toContain(
      'const title: string = "Open orders";',
    );
    expect(await detail({}, { title: literal("") })).toContain('const title: string = "";');
  });
});

describe("CollectionPage askFields narrows the page's create form", () => {
  const facts: LibraryTemplateSourceFactsV1 = {
    ...schema,
    collections: {
      ...schema.collections,
      notes: {
        key: "notes",
        descriptors: {
          title: { type: "text", required: true },
          body: { type: "text", required: false },
          due: { type: "date", required: false },
        },
      },
    },
  };
  /** The completed fills of a page over `collection` whose one CreateRecordAction takes `create`. */
  function completed(
    askFields: readonly string[],
    create: Readonly<Record<string, TemplateFillValue>> = {},
    collection = "notes",
    titleField = "title",
  ) {
    const { tables, identify } = tablesOf();
    return libraryTemplateFillsV1(
      tables.get("CollectionPage")!,
      {
        collection: literal(collection),
        askFields: { kind: "literal", value: askFields },
        actions: {
          kind: "child-list",
          items: [{ table: tables.get("CreateRecordAction")!, fills: create }],
        },
        list: {
          kind: "child-template",
          table: tables.get("RecordList")!,
          fills: {
            presentation: literal("table"),
            titleField: { kind: "field-path", path: [titleField] },
          },
        },
      } as never,
      facts,
      identify,
    );
  }
  const create = (result: ReturnType<typeof completed>) => {
    if (!result.ok) throw new Error(JSON.stringify(result));
    const actions = result.fills.actions as Extract<TemplateFillValue, { kind: "child-list" }>;
    return actions.items[0]!.fills;
  };
  const entries = (fill: TemplateFillValue | undefined) =>
    (fill as { value: readonly Readonly<Record<string, unknown>>[] }).value;
  const names = (fill: TemplateFillValue | undefined) => entries(fill).map((entry) => entry.name);

  test("the form asks only the asked fields, in their order", () => {
    expect(names(create(completed(["due", "title"])).fields)).toEqual(["due", "title"]);
  });

  test("an asked field a given form lacks takes the form's default entry, so widening brings it back", () => {
    const narrowed = create(completed(["title"], {}));
    expect(names(narrowed.fields)).toEqual(["title"]);
    const widened = create(completed(["title", "due"], { fields: narrowed.fields! }));
    expect(names(widened.fields)).toEqual(["title", "due"]);
    expect(entries(widened.fields)[1]).toMatchObject({ name: "due", input: "date" });
  });

  test("steps split the asked form: steps naming a field it does not ask refuse, steps over the asked fields fit", () => {
    const steps = (...groups: string[][]): Readonly<Record<string, TemplateFillValue>> => ({
      steps: {
        kind: "literal",
        value: groups.map((fields, index) => ({ label: `Step ${index + 1}`, fields })),
      },
    });
    expect(completed(["title", "due"], steps(["title"], ["body", "due"]))).toMatchObject({
      ok: false,
    });
    expect(create(completed(["title", "due"], steps(["title"], ["due"]))).steps).toMatchObject({
      kind: "literal",
    });
  });

  test("a link named by its field name and by its stored key is named twice and refuses", () => {
    expect(
      completed(["customer", "customerId", "description"], {}, "orders", "description"),
    ).toMatchObject({
      ok: false,
      slot: "askFields.1",
      reason: expect.stringContaining("listed twice"),
    });
  });
});

// hand-written.reading-list.1 (sweep9, run 20261129T152025960Z-31b5f3, frame 1880): an
// instance.update set the list's author header to "Written by", saved, and the page's labels wrote
// "Author" back over it.
describe("a page's labels replace only the labels a field reads by default", () => {
  const facts: LibraryTemplateSourceFactsV1 = {
    ...schema,
    collections: {
      ...schema.collections,
      books: {
        key: "books",
        descriptors: {
          title: { type: "text", required: true },
          author: { type: "text", required: true },
          read: { type: "boolean", required: false },
        },
      },
    },
  };
  /**
   * The list's columns, the create form's fields and the CSV export's columns of a page over
   * `collection` with `labels`.
   */
  function shown(
    labels: Readonly<Record<string, string>>,
    list: Readonly<Record<string, TemplateFillValue>> = {},
    create: Readonly<Record<string, TemplateFillValue>> = {},
    collection = "books",
    titleField = "title",
  ) {
    const { tables, identify } = tablesOf();
    const result = libraryTemplateFillsV1(
      tables.get("CollectionPage")!,
      {
        collection: literal(collection),
        labels: { kind: "literal", value: labels },
        actions: {
          kind: "child-list",
          items: [
            { table: tables.get("CreateRecordAction")!, fills: create },
            { table: tables.get("ExportCsvAction")!, fills: {} },
          ],
        },
        list: {
          kind: "child-template",
          table: tables.get("RecordList")!,
          fills: {
            presentation: literal("table"),
            titleField: { kind: "field-path", path: [titleField] },
            ...list,
          },
        },
      } as never,
      facts,
      identify,
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    const value = (fill: TemplateFillValue | undefined) =>
      (fill as { value: readonly Readonly<Record<string, unknown>>[] }).value;
    const list_ = result.fills.list as Extract<TemplateFillValue, { kind: "child-template" }>;
    const actions = result.fills.actions as Extract<TemplateFillValue, { kind: "child-list" }>;
    return {
      columns: value(list_.fills.columns),
      fields: value(actions.items[0]!.fills.fields),
      csv: value(actions.items[1]!.fills.columns),
    };
  }
  const columns = (
    ...entries: [string, string][]
  ): Readonly<Record<string, TemplateFillValue>> => ({
    columns: { kind: "literal", value: entries.map(([key, header]) => ({ key, header })) },
  });

  test("a column header other than the field's readable label stays; a readable one takes the label", () => {
    expect(
      shown(
        { title: "Book", author: "By" },
        columns(["title", "Title"], ["author", "Written by"], ["read", "Read"]),
      ).columns,
    ).toEqual([
      { key: "title", header: "Book" },
      { key: "author", header: "Written by" },
      { key: "read", header: "Read" },
    ]);
  });

  test("the default lists, the CSV export's headed by stored key, take the labels beside a given header", () => {
    const page = shown(
      { title: "Book", author: "By" },
      columns(["title", "Title"], ["author", "Written by"]),
    );
    expect(page.csv).toEqual(
      expect.arrayContaining([
        { key: "title", header: "Book" },
        { key: "author", header: "By" },
      ]),
    );
    expect(page.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "title", label: "Book" }),
        expect.objectContaining({ name: "author", label: "By" }),
      ]),
    );
    expect(page.columns).toEqual([
      { key: "title", header: "Book" },
      { key: "author", header: "Written by" },
    ]);
    // A default list follows the labels too.
    expect(shown({ title: "Book", author: "By" }).columns).toEqual(
      expect.arrayContaining([
        { key: "title", header: "Book" },
        { key: "author", header: "By" },
      ]),
    );
  });

  test("a create form's own label stays; its readable labels take the page's", () => {
    const fields = shown(
      { title: "Book", author: "By" },
      {},
      {
        fields: {
          kind: "literal",
          value: [
            { name: "title", label: "Title", input: "text", required: true },
            { name: "author", label: "Written by", input: "text", required: true },
          ],
        },
      },
    ).fields;
    expect(fields.map((entry) => entry.label)).toEqual(["Book", "Written by"]);
  });

  test("a link's column and form entry, named by its stored key, take the label while readable", () => {
    const relabelled = shown(
      { customer: "Buyer" },
      columns(["description", "Description"], ["customerId", "Customer"]),
      {},
      "orders",
      "description",
    );
    expect(relabelled.columns).toContainEqual({ key: "customerId", header: "Buyer" });
    expect(relabelled.fields).toContainEqual(
      expect.objectContaining({ name: "customerId", label: "Buyer" }),
    );
  });
});

// A CRUD with labels { stage: "Phase" } and boardField "stage" headed the list's column Phase, while
// the row's submenu read Stage and the board's no-value column No stage.
describe("a page's labels name the one field a template labels", () => {
  const facts: LibraryTemplateSourceFactsV1 = {
    ...schema,
    collections: {
      ...schema.collections,
      deals: {
        key: "deals",
        descriptors: {
          name: { type: "text", required: true },
          stage: { type: "enum", values: ["lead", "won"], required: false },
        },
      },
    },
  };
  const stage = { kind: "field-path", path: ["stage"] } as const;
  /** A deals page with `labels`: its list a table whose rows change stage, or a board by stage. */
  function page(
    list: "table" | "board",
    labels: Readonly<Record<string, string>> | undefined,
    own: Readonly<Record<string, TemplateFillValue>> = {},
  ) {
    const { tables, identify, modules } = tablesOf();
    const name = { kind: "field-path", path: ["name"] } as const;
    const fills = {
      collection: literal("deals"),
      ...(labels === undefined ? {} : { labels: { kind: "literal", value: labels } }),
      list:
        list === "table"
          ? {
              kind: "child-template",
              table: tables.get("RecordList")!,
              fills: {
                presentation: literal("table"),
                titleField: name,
                rowActions: {
                  kind: "child-list",
                  items: [
                    { table: tables.get("ChangeFieldAction")!, fills: { field: stage, ...own } },
                  ],
                },
              },
            }
          : {
              kind: "child-template",
              table: tables.get("RecordKanban")!,
              fills: { titleField: name, statusField: stage, ...own },
            },
    };
    const result = libraryTemplateFillsV1(
      tables.get("CollectionPage")!,
      fills as never,
      facts,
      identify,
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    const inner = (result.fills.list as Extract<TemplateFillValue, { kind: "child-template" }>)
      .fills;
    const label =
      list === "table"
        ? (inner.rowActions as Extract<TemplateFillValue, { kind: "child-list" }>).items[0]!.fills
            .label
        : inner.statusLabel;
    const text = () =>
      filledModuleText(
        fillTemplate(tables.get("CollectionPage")!, result.fills, {
          program: null,
          instanceKey: "labels",
          modules,
        }),
      );
    return { label, text };
  }

  test("the row's submenu and the board's no-value column take the field's label", async () => {
    const table = page("table", { stage: "Phase" });
    expect(table.label).toEqual(literal("Phase"));
    expect(await table.text()).toMatch(/<ChoiceAction\s+label="Phase"/u);
    const board = page("board", { stage: "Phase" });
    expect(board.label).toEqual(literal("Phase"));
    expect(await board.text()).toContain('const statusLabel = "Phase";');
  });

  test("without a label for the field, the label stays unfilled and the template reads the field's name", async () => {
    for (const labels of [undefined, { name: "Deal" }]) {
      const table = page("table", labels);
      expect(table.label).toBeUndefined();
      expect(await table.text()).toMatch(/<ChoiceAction\s+label=\{readableLabel\(field\)\}/u);
      const board = page("board", labels);
      expect(board.label).toBeUndefined();
      expect(await board.text()).toContain("const statusLabel = readableLabel(statusField);");
    }
  });

  test("a label the author gives stays under the page's labels", () => {
    expect(page("table", { stage: "Phase" }, { label: literal("Move to") }).label).toEqual(
      literal("Move to"),
    );
    expect(page("board", { stage: "Phase" }, { statusLabel: literal("Step") }).label).toEqual(
      literal("Step"),
    );
  });
});
