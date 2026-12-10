/** DashboardPage: its count cards source, its fill completion and the module a fill writes. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import {
  fillTemplate,
  prepareTemplate,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  libraryTemplateRecordV1,
  loadLibraryTemplatesV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates";
import { filledModuleText } from "./helpers/filled-module";

const schema: LibraryTemplateSourceFactsV1 = {
  generation: "dashboard-page",
  routeLinks: [],
  collections: {
    tickets: {
      key: "tickets",
      title: "title",
      descriptors: {
        title: { type: "text", required: true },
        status: { type: "enum", values: ["open", "in progress", "resolved"], required: true },
        priority: { type: "enum", values: ["low", "normal", "urgent"], required: true },
        resolvedAt: { type: "date", required: false },
      },
    },
  },
};

function table(module: string, name: string): TemplateSlotTable {
  const text = readFileSync(
    resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`),
    "utf8",
  );
  const prepared = prepareTemplate(
    normalizeLibraryTemplateModuleV1(`templates/${module}.tsx`, text),
    name,
    { templateOrigin: "library" },
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  return prepared.table;
}

const library = loadLibraryTemplatesV1(
  [table("dashboard-page", "DashboardPage"), table("collection-chart", "CollectionChart")].map(
    (entry) => libraryTemplateRecordV1(entry),
  ),
);
const identify = libraryTemplateIdentityV1(library);
const dashboard = library.templates.get("DashboardPage")!.table;
const literal = (value: unknown) => ({ kind: "literal", value }) as TemplateFillValue;
const fills = (given: Readonly<Record<string, TemplateFillValue>>) =>
  libraryTemplateFillsV1(dashboard, { collection: literal("tickets"), ...given }, schema, identify);

test("counts takes cards of a label, a where over stored fields, a description and an href", () => {
  const counts = [
    {
      label: "Open",
      where: { status: { equals: "open" } },
      description: "Waiting for us",
      href: "/tickets?status=open",
    },
    {
      label: "Urgent and open",
      where: { and: [{ status: { equals: "open" } }, { priority: { in: ["urgent"] } }] },
    },
    // A days window on a date field: resolved in the last seven days, today included.
    { label: "Resolved this week", where: { resolvedAt: { days: { from: -6 } } } },
    { label: "All tickets" },
  ];
  expect(fills({ counts: literal(counts) })).toMatchObject({
    ok: true,
    fills: { counts: literal(counts) },
  });
  // Left out, the page has no cards and nothing is filled in.
  const plain = fills({});
  expect(plain.ok && plain.fills.counts).toBeUndefined();
});

// A live run wrote `where: { status: "open" }` and was refused at counts.0.where.status, word for
// word, three times: Where and the db take a bare value as `equals`, so the fill does too.
test("a card's where takes a bare field value as equals; a value that does not fit refuses at its field", () => {
  const counts = [
    { label: "Open", where: { status: "open" } },
    { label: "Urgent and open", where: { and: [{ status: "open" }, { priority: "urgent" }] } },
    { label: "Untitled", where: { title: null } },
  ];
  expect(fills({ counts: literal(counts) })).toMatchObject({
    ok: true,
    fills: { counts: literal(counts) },
  });
  for (const [where, slot] of [
    [{ status: "done" }, "counts.0.where.status"],
    [{ status: ["open"] }, "counts.0.where.status"],
    [{ priority: 3 }, "counts.0.where.priority"],
  ] as const) {
    const refused = fills({ counts: literal([{ label: "Open", where }]) });
    expect(refused).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot,
    });
  }
  // The chart's where (Dashboard's chartWhere) is a `where` source too.
  const chart = library.templates.get("CollectionChart")!.table;
  const where = literal({ status: "open" });
  expect(
    libraryTemplateFillsV1(
      chart,
      {
        collection: literal("tickets"),
        groupField: { kind: "field-path", path: ["priority"] },
        where,
      },
      schema,
      identify,
    ),
  ).toMatchObject({ ok: true, fills: { where } });
});

// Live runs: CRUD `where: {status: {notEquals: "collected"}}` and a CollectionChart `where`
// expression were refused naming only the slot.
test("a where refusal names a field's operators closest first, and a where expression the literal it needs", () => {
  const chart = library.templates.get("CollectionChart")!.table;
  const chartFills = (where: TemplateFillValue) =>
    libraryTemplateFillsV1(
      chart,
      {
        collection: literal("tickets"),
        groupField: { kind: "field-path", path: ["priority"] },
        where,
      },
      schema,
      identify,
    );
  expect(chartFills(literal({ status: { notEquals: "resolved" } }))).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "where.status.notEquals",
    reason:
      "notEquals is not an operator of status; its operators are not_equals, equals, not_in, in, exists",
  });
  // A date field's refused window names the windows it takes, at the slot as on a card.
  expect(
    chartFills(literal({ resolvedAt: { days: { from: 0 }, months: { from: 0 } } })),
  ).toMatchObject({
    ok: false,
    slot: "where.resolvedAt.days",
    reason: expect.stringContaining("one window per field"),
  });
  // A card's where names them the same way.
  expect(
    fills({ counts: literal([{ label: "Big", where: { title: { greaterThan: 3 } } }]) }),
  ).toMatchObject({
    slot: "counts.0.where.title.greaterThan",
    reason:
      "greaterThan is not an operator of title; its operators are equals, in, exists, contains, like, not_equals, not_in, not_like",
  });
  // The refusal reads only the fill's kind, so the expression's NF is left out.
  expect(chartFills({ kind: "expression" } as unknown as TemplateFillValue)).toMatchObject({
    ok: false,
    slot: "where",
    reason:
      'where takes a literal filter only ({"kind":"literal","value":{...}}), fixed when the page is written, not an expression; a date field takes { days: { from, to } } in whole days from today or { months: { from, to } } in whole calendar months from this one',
  });
});

test("the counts doc's first sentence, all a read notice shows of it, gives a relative-date card", () => {
  const doc = dashboard.slots.find((slot) => slot.id === "counts")!.doc!;
  const first = doc.slice(0, /\.(?=\s)/u.exec(doc)!.index + 1);
  expect(first).toContain("resolvedAt: { days: { from: -6, to: 0 } }");
});

test("a card outside the shape refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at the card part", () => {
  const refused = (counts: unknown) => {
    const result = fills({ counts: literal(counts) });
    if (result.ok) throw new Error("accepted");
    return result as { code: string; slot: string; reason?: string };
  };
  expect(refused([])).toMatchObject({
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "counts",
    reason: "counts is a list of one or more cards",
  });
  expect(refused([{ label: "Open", status: "open" }])).toMatchObject({
    slot: "counts.0",
    reason: "a count card is { label, where?, description?, href? }",
  });
  for (const href of [
    "tickets?status=open",
    "https://example.com/",
    "//example.com/",
    "/\\evil.com",
    3,
  ])
    expect(refused([{ label: "Open", href }])).toMatchObject({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "counts.0.href",
      reason: 'a card\'s href is a path of this app, such as "/tickets?status=open"',
    });
  expect(refused([{ label: " " }])).toMatchObject({ slot: "counts.0.label" });
  expect(
    refused([{ label: "Open" }, { label: "Closed", where: { state: { equals: "closed" } } }]),
  ).toMatchObject({
    slot: "counts.1.where.state",
    reason: "where takes stored fields of tickets: id, priority, resolvedAt, status, title",
  });
  expect(
    refused([{ label: "Soon", where: { resolvedAt: { days: { from: 3, to: 1 } } } }]),
  ).toMatchObject({ slot: "counts.0.where.resolvedAt.days" });
  // A wrong value names only its path: the field list is no help there.
  const value = refused([{ label: "Done", where: { status: { equals: "done" } } }]);
  expect(value).not.toHaveProperty("reason");
  expect(value).toMatchObject({
    slot: "counts.0.where.status.equals",
  });
});

test("the filled page counts each card on the server and heads the chart by chartField", async () => {
  const done = fills({
    title: literal("Support dashboard"),
    counts: literal([
      { label: "Open", where: { status: { equals: "open" } } },
      { label: "All tickets" },
    ]),
    chartField: { kind: "field-path", path: ["priority"] },
  });
  if (!done.ok) throw new Error(JSON.stringify(done));
  const text = await filledModuleText(
    fillTemplate(dashboard, done.fills, { program: null, instanceKey: "dashboard" }),
  );
  expect(text).toContain(`const title = "Support dashboard" as string;`);
  // The server reads the cards it counts from its own literal, one count per card.
  const cards =
    '[{ label: "Open", where: { status: { equals: "open" } } }, { label: "All tickets" }]';
  expect(text.split(cards).length - 1).toBe(2);
  expect(text).toContain('count({ collection: "tickets", where: (card.where ?? {})');
  expect(text).toContain('const chartField = "priority";');
  expect(text).toContain(
    "`${pluralLabel(collection)} by ${readableLabel(chartField).toLowerCase()}`",
  );
  // No chart, list, actions or description: their slots print nothing.
  expect(text).not.toContain("<p ");
  expect(text).not.toContain("listTitle");
});

test("without counts the page reads no counts", async () => {
  const done = fills({});
  if (!done.ok) throw new Error(JSON.stringify(done));
  const text = await filledModuleText(
    fillTemplate(dashboard, done.fills, { program: null, instanceKey: "dashboard" }),
  );
  expect(text).toContain("createMemo(async () => [])");
  expect(text).toContain(`const title = "Dashboard";`);
  expect(text).not.toContain("<Statistic");
  // The loader stays declared, as the router admits a query only as an initializer, but never runs.
  expect(text).toContain("const cards: readonly");
  expect(text).not.toContain("<h2");
});

// flat-expenses (sweep17): "each bar labelled with its total" had no fill, so the dashboard was
// written again by hand.
test("CollectionChart's valueLabels passes valueLabels to the bar chart; false or left out prints nothing", async () => {
  const chart = library.templates.get("CollectionChart")!.table;
  const printed = async (given: Readonly<Record<string, TemplateFillValue>>) => {
    const done = libraryTemplateFillsV1(
      chart,
      {
        collection: literal("tickets"),
        groupField: { kind: "field-path", path: ["priority"] },
        kind: literal("bar"),
        label: literal("Count"),
        ...given,
      },
      schema,
      identify,
    );
    if (!done.ok) throw new Error(JSON.stringify(done));
    return filledModuleText(fillTemplate(chart, done.fills, { program: null, instanceKey: "c" }));
  };
  expect(await printed({ valueLabels: literal(true) })).toMatch(
    /<BarChart[^>]*\bvalueLabels(?:=\{true\})?[\s/>]/u,
  );
  expect(await printed({ valueLabels: literal(false) })).not.toContain("valueLabels");
  expect(await printed({})).not.toContain("valueLabels");
});
