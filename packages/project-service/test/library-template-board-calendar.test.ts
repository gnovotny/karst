/** RecordKanban and RecordCalendar: their slots, fill completion and authored loaders. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { expect, test, vi } from "vitest";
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
import {
  lookupTemplateSlotV1,
  specializeTemplateV1,
} from "@karst/nf-transform/template/specialization";
import { templateRolesV1 } from "@karst/classifier/construction-pool";
import { calendarRangeWhere } from "@karst/catalog/logic";
import { filledModuleText } from "./helpers/filled-module";

const schema: LibraryTemplateSourceFactsV1 = {
  generation: "wave-5-board-calendar",
  routeLinks: [],
  collections: {
    tasks: {
      key: "tasks",
      title: "title",
      descriptors: {
        title: { type: "text", required: true },
        status: { type: "enum", values: ["todo", "doing", "done"], required: false },
        priority: { type: "enum", values: ["low", "medium", "high"], required: false },
        kind: { type: "enum", values: ["bug", "chore"], required: false },
        due: { type: "date", required: false },
        done: { type: "boolean", required: false },
      },
    },
  },
};

function source(module: string): string {
  return readFileSync(
    resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`),
    "utf8",
  );
}
function table(module: string, name: string): TemplateSlotTable {
  const prepared = prepareTemplate(
    normalizeLibraryTemplateModuleV1(`templates/${module}.tsx`, source(module)),
    name,
    { templateOrigin: "library" },
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  return prepared.table;
}
/** The authored `"use server"` loader, run with its holes supplied. */
function loader(module: string, holes: Readonly<Record<string, unknown>>) {
  const text = source(module);
  const file = ts.createSourceFile(`${module}.tsx`, text, ts.ScriptTarget.Latest, true, 4);
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "load")
      expression = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const callee of ["withLiveRefresh", "query"])
    if (ts.isCallExpression(expression!) && expression.expression.getText(file) === callee)
      expression = expression.arguments[0]!;
  const js = ts.transpileModule(`(${expression!.getText(file)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const find = vi.fn(async (_options: unknown) => []);
  const load = runInNewContext(js, {
    find,
    calendarRangeWhere,
    hole: (name: string) => holes[name],
  }) as (...args: unknown[]) => Promise<unknown>;
  return { load, find };
}

const kanban = table("record-kanban", "RecordKanban");
const calendar = table("record-calendar", "RecordCalendar");
const openRecord = table("open-record", "OpenRecordAction");
const library = loadLibraryTemplatesV1(
  [kanban, calendar, openRecord].map((entry) => libraryTemplateRecordV1(entry)),
);
const identify = libraryTemplateIdentityV1(library);
const literal = (value: unknown) => ({ kind: "literal", value }) as TemplateFillValue;
const field = (name: string) => ({ kind: "field-path" as const, path: [name] });
const scope = (name: string) => ({ kind: "scope-binding" as const, name });

/** The field names a field-path slot offers for the tasks collection. */
function fieldCandidates(specialized: ReturnType<typeof specializeTemplateV1>, slot: string) {
  const found = lookupTemplateSlotV1(specialized, slot, { collection: "tasks" });
  if (found?.ok !== true || found.entry.kind !== "field") throw new Error(JSON.stringify(found));
  return found.entry.candidates.map((candidate) => candidate.name);
}

test("the classifier knows a board and a calendar as roles of their own", () => {
  expect(templateRolesV1(["RecordKanban"])).toEqual(["board"]);
  expect(templateRolesV1(["RecordCalendar"])).toEqual(["calendar"]);
});

test("RecordKanban's columns are an enum field, in schema order with its colors", () => {
  const specialized = specializeTemplateV1(kanban, schema, "schema");
  expect(fieldCandidates(specialized, "statusField")).toEqual(["kind", "priority", "status"]);
  const loaded = library.templates.get("RecordKanban")!.table;
  const done = libraryTemplateFillsV1(
    loaded,
    {
      collection: literal("tasks"),
      statusField: field("status"),
      cardActions: {
        kind: "child-list",
        items: [
          {
            table: library.templates.get("OpenRecordAction")!.table,
            fills: { select: scope("select") },
          },
        ],
      },
    },
    schema,
    identify,
  );
  if (!done.ok) throw new Error(JSON.stringify(done));
  expect(done.fills).toMatchObject({
    titleField: field("title"),
    columnOrder: literal(["todo", "doing", "done"]),
  });
  expect(done.fills.colors).toMatchObject({ kind: "literal" });
  // A card action's rowId is bound to its card.
  const actions = done.fills.cardActions;
  if (actions?.kind !== "child-list") throw new Error("expected cardActions");
  expect(actions.items[0]!.fills.rowId).toEqual(scope("rowId"));
});

test("RecordKanban colors every enum field of its collection, recomputed from the schema", () => {
  const loaded = library.templates.get("RecordKanban")!.table;
  const board = (fills: Readonly<Record<string, TemplateFillValue>>, facts = schema) => {
    const done = libraryTemplateFillsV1(
      loaded,
      { collection: literal("tasks"), statusField: field("status"), ...fills },
      facts,
      identify,
    );
    if (!done.ok) throw new Error(JSON.stringify(done));
    return done.fills;
  };
  const colors = (status: object[], priority: object[]) =>
    literal([
      ...status,
      ...priority,
      { key: "kind", value: "bug", color: "blue" },
      { key: "kind", value: "chore", color: "green" },
    ]);
  const plain = board({});
  expect(plain.colors).toEqual(
    colors(
      [
        { key: "status", value: "todo", color: "blue" },
        { key: "status", value: "doing", color: "green" },
        { key: "status", value: "done", color: "amber" },
      ],
      [
        { key: "priority", value: "low", color: "blue" },
        { key: "priority", value: "medium", color: "green" },
        { key: "priority", value: "high", color: "amber" },
      ],
    ),
  );
  // An enum change (values or colors) recomputes them over the recorded copy. A supplied
  // columnOrder must equal the schema's, so the old one is left out.
  const tasks = schema.collections.tasks!;
  const { columnOrder: _, ...recorded } = plain;
  const changed = board(recorded, {
    ...schema,
    collections: {
      tasks: {
        ...tasks,
        descriptors: {
          ...tasks.descriptors,
          status: {
            type: "enum",
            values: ["todo", "done"],
            colors: { done: "red" },
            required: false,
          },
          priority: {
            type: "enum",
            values: ["low", "medium", "high"],
            colors: { low: "gray" },
            required: false,
          },
        },
      },
    },
  });
  expect(changed.colors).toEqual(
    colors(
      [
        { key: "status", value: "todo", color: "blue" },
        { key: "status", value: "done", color: "red" },
      ],
      [
        { key: "priority", value: "low", color: "gray" },
        { key: "priority", value: "medium", color: "blue" },
        { key: "priority", value: "high", color: "green" },
      ],
    ),
  );
  expect(changed.columnOrder).toEqual(literal(["todo", "done"]));
});

test("RecordKanban's cardFields are stored keys of its collection with headers; omitted, the cards show only titles", () => {
  const loaded = library.templates.get("RecordKanban")!.table;
  const fill = (cardFields?: unknown) =>
    libraryTemplateFillsV1(
      loaded,
      {
        collection: literal("tasks"),
        statusField: field("status"),
        ...(cardFields === undefined ? {} : { cardFields: literal(cardFields) }),
      },
      schema,
      identify,
    );
  const given = [
    { key: "priority", header: "Priority" },
    { key: "due", header: "Due" },
  ];
  expect(fill(given)).toMatchObject({ ok: true, fills: { cardFields: literal(given) } });
  const omitted = fill();
  if (!omitted.ok) throw new Error(JSON.stringify(omitted));
  expect(omitted.fills.cardFields).toBeUndefined();
  expect(fill([{ key: "owner", header: "Owner" }])).toMatchObject({ ok: false });
});

// The colour hole sits in a `RecordColors`-annotated const, so the fill prints its literal bare.
test("a filled RecordKanban prints its colors without an assertion and imports RecordColors", async () => {
  const loaded = library.templates.get("RecordKanban")!.table;
  const done = libraryTemplateFillsV1(
    loaded,
    {
      collection: literal("tasks"),
      statusField: field("status"),
      cardFields: literal([{ key: "priority", header: "Priority" }]),
    },
    schema,
    identify,
  );
  if (!done.ok) throw new Error(JSON.stringify(done));
  const text = await filledModuleText(
    fillTemplate(loaded, done.fills, { program: null, instanceKey: "board" }),
  );
  expect(text).not.toContain(" as readonly");
  expect(text).toContain("const colors: RecordColors | undefined = [");
  expect(text).toContain(
    'const cardFields: readonly { readonly key: string; readonly header: string }[] = [{ key: "priority", header: "Priority" }];',
  );
  expect(text).toContain("fields={shownFields}");
  expect(text).toMatch(/import \{[^}]*\btype RecordColors\b[^}]*\} from "karst\/catalog";/u);
  // The card menu is the board's: the template makes no ActionMenu of its own.
  expect(text).not.toContain("ActionMenu");
});

test("RecordCalendar places records on a date field; select and selectedId are optional bindings", () => {
  const specialized = specializeTemplateV1(calendar, schema, "schema");
  expect(fieldCandidates(specialized, "dateField")).toEqual(["due"]);
  for (const id of ["select", "selectedId"])
    expect(calendar.slots.find((slot) => slot.id === id)).toMatchObject({
      kind: "scope-binding",
      required: false,
    });
  const done = libraryTemplateFillsV1(
    library.templates.get("RecordCalendar")!.table,
    { collection: literal("tasks"), dateField: field("due") },
    schema,
    identify,
  );
  expect(done).toMatchObject({ ok: true, fills: { titleField: field("title") } });
});

test("RecordCalendar's defaultView is month or week; another value refuses naming both", async () => {
  const loaded = library.templates.get("RecordCalendar")!.table;
  expect(calendar.slots.find((slot) => slot.id === "defaultView")).toMatchObject({
    required: false,
  });
  const filled = (defaultView?: string) => {
    const done = libraryTemplateFillsV1(
      loaded,
      {
        collection: literal("tasks"),
        dateField: field("due"),
        ...(defaultView === undefined ? {} : { defaultView: literal(defaultView) }),
      },
      schema,
      identify,
    );
    if (!done.ok) throw new Error(JSON.stringify(done));
    return fillTemplate(loaded, done.fills, { program: null, instanceKey: "calendar" });
  };
  const week = await filledModuleText(filled("week"));
  expect(week).toContain('initialView="week"');
  // Without a fixed where, the read holds only the shown days.
  expect(week).toContain("where: { and: [calendarRangeWhere(dateField, range)] } as {}");
  expect(week).toMatch(
    /import \{[^}]*\bcalendarRangeWhere\b[^}]*\} from "karst\/catalog\/logic";/u,
  );
  expect(await filledModuleText(filled())).not.toContain("initialView");
  expect(filled("day")).toMatchObject({
    kind: "refused",
    code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    slot: "defaultView",
    reason: 'fill type \'"day"\' is not assignable to slot type \'"month" | "week"\'',
  });
});

test("the loaders read every matching record with labels, the board by title and the calendar by date", async () => {
  const board = loader("record-kanban", { collection: "tasks", titleField: "title" });
  await board.load();
  expect(board.find.mock.calls[0]![0]).toEqual({
    collection: "tasks",
    where: {},
    sort: [{ title: "asc" }],
    limit: null,
    labels: true,
  });
  const week = loader("record-calendar", {
    collection: "tasks",
    dateField: "due",
    where: { done: { equals: false } },
    limit: 200,
  });
  // The shown days, and one day past each end for instants in any time zone.
  await week.load({ from: "2026-11-16", to: "2026-11-22" });
  expect(week.find.mock.calls[0]![0]).toEqual({
    collection: "tasks",
    where: {
      and: [
        { done: { equals: false } },
        {
          due: {
            greater_than_equal: new Date("2026-11-15T00:00:00Z"),
            less_than: new Date("2026-11-24T00:00:00Z"),
          },
        },
      ],
    },
    sort: [{ due: "asc" }],
    limit: 200,
    labels: true,
  });
  // A range that is not the calendar's refuses before the read.
  const month = loader("record-calendar", { collection: "tasks", dateField: "due" });
  await expect(month.load({ from: "2026-01-01", to: "2026-12-31" })).rejects.toMatchObject({
    code: "KST_COLLECTION_OPERATION_INVALID",
  });
  expect(month.find).not.toHaveBeenCalled();
  await month.load({ from: "2026-10-26", to: "2026-12-06" });
  expect(month.find.mock.calls[0]![0]).toMatchObject({
    where: {
      and: [
        {},
        {
          due: {
            greater_than_equal: new Date("2026-10-25T00:00:00Z"),
            less_than: new Date("2026-12-08T00:00:00Z"),
          },
        },
      ],
    },
    limit: null,
  });
});
