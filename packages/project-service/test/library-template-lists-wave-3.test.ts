/** Authored loaders execute unchanged, with only their host bindings supplied by this fixture. */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { PGlite } from "@electric-sql/pglite";
// The collection runtime's own drizzle instance; this package has no drizzle-orm dependency.
import {
  doublePrecision,
  pgTable,
  text,
  timestamp,
} from "../../db/node_modules/drizzle-orm/pg-core";
import { expect, test, vi } from "vitest";
import {
  fillTemplate,
  prepareTemplate,
  printTopLevelDecl,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { handlerRejectDiagnostic } from "@karst/server-operation";
import {
  normalizeLibraryTemplateModuleV1,
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  loadLibraryTemplatesV1,
  libraryTemplateRecordV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates";
import {
  captureCollectionOperation,
  executeCollectionOperation,
  prepareCollectionDatabase,
  type CollectionOperationPort,
  type CollectionSchema,
} from "../../db/src/collection-runtime";
import { collectionDialect } from "../../db/src/collection-dialect-pg";
import * as logic from "../../catalog/src/logic/index";
import {
  specializeTemplateV1,
  lookupTemplateSlotV1,
} from "@karst/nf-transform/template/specialization";
const schema: LibraryTemplateSourceFactsV1 = {
  generation: "wave-3-lists",
  routeLinks: [],
  collections: {
    tasks: {
      key: "tasks",
      descriptors: {
        title: { type: "text", required: true },
        status: { type: "enum", values: ["active", "archived", "(null)"], required: false },
        done: { type: "boolean", required: false },
        amount: { type: "number", required: false },
      },
    },
    events: {
      key: "events",
      descriptors: {
        at: { type: "date", required: false },
        kind: { type: "enum", values: ["call", "visit"], required: false },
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
/** Prepared tables and transpiled loader sources, memoized per module: the inputs are constant. */
const tables = new Map<string, TemplateSlotTable>();
const loaders = new Map<string, string>();
function table(module: string, name: string): TemplateSlotTable {
  const key = `${module}#${name}`;
  const cached = tables.get(key);
  if (cached !== undefined) return cached;
  const prepared = prepareTemplate(
    normalizeLibraryTemplateModuleV1(`templates/${module}.tsx`, source(module)),
    name,
    { templateOrigin: "library" },
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  tables.set(key, prepared.table);
  return prepared.table;
}
function loader(
  module: string,
  holes: Readonly<Record<string, unknown>>,
  find: (options: unknown) => Promise<unknown>,
  aggregate?: (options: unknown) => Promise<unknown>,
  // RecordList counts its unfiltered rows while a filter is set.
  count: (options: unknown) => Promise<unknown> = async () => 0,
) {
  return runInNewContext(loaderSource(module), {
    find,
    aggregate,
    count,
    currentUser: () => null,
    hole: (name: string) => holes[name],
    // A fill prints the member only while its condition holds; here an absent one reads undefined.
    optionalMember: (keep: unknown, value: unknown) => (keep === true ? value : undefined),
    // The `karst/catalog/logic` helpers a loader imports.
    ...logic,
    Date,
    Intl,
  }) as (search?: string, filters?: Readonly<Record<string, unknown>>) => Promise<unknown>;
}
function loaderSource(module: string): string {
  const cached = loaders.get(module);
  if (cached !== undefined) return cached;
  const text = source(module);
  const file = ts.createSourceFile(
    `${module}.tsx`,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "load")
      expression = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (expression === undefined) throw new Error("Missing authored load function");
  // A view's `load` is `withLiveRefresh(query(<server source>, instanceKey()))`; an action's is the source itself.
  for (const callee of ["withLiveRefresh", "query"]) {
    if (ts.isCallExpression(expression) && expression.expression.getText(file) === callee)
      expression = expression.arguments[0]!;
  }
  const js = ts.transpileModule(`(${expression.getText(file)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  loaders.set(module, js);
  return js;
}
test.each([
  ["record-list", "RecordList"],
  ["data-source", "DataSource"],
])("%s search is a server contains condition; empty query reads all rows", async (module, name) => {
  const spec = table(module, name);
  expect(spec.slots.find((slot) => slot.id === "query")).toMatchObject({
    kind: "scope-binding",
    required: false,
  });
  expect(spec.slots.find((slot) => slot.id === "searchField")).toMatchObject({
    filter: "text",
    required: false,
  });
  const find = vi.fn(async (_options: unknown) =>
    Array.from({ length: 75 }, (_, index) => ({ title: `Task ${index}` })),
  );
  const load = loader(
    module,
    { collection: "tasks", titleField: "title", searchField: "title", sortDescending: false },
    find,
  );
  // RecordList's loader answers its rows with the unfiltered total, which it reads only under a filter.
  const rows = (page: unknown) => (name === "RecordList" ? (page as { rows: unknown }).rows : page);
  expect(rows(await load("", {}))).toHaveLength(75);
  expect(find.mock.calls[0]![0]).toMatchObject({ limit: null, where: { and: [{}, {}, {}, {}] } });
  await load("archived", {});
  expect(find.mock.calls[1]![0]).toMatchObject({
    where: { and: [{}, { title: { contains: "archived" } }, {}, {}] },
  });
});
const day = (text: string) => new Date(`${text}T00:00:00Z`);
test.each([
  ["record-list", "RecordList"],
  ["data-source", "DataSource"],
])("%s ANDs FilterBar's filters as the fourth server condition", async (module, name) => {
  // DataSource reads FieldFilter's filters binding; RecordList owns its bar (filterFields).
  expect(
    table(module, name).slots.find(
      (slot) => slot.id === (name === "RecordList" ? "filterFields" : "filters"),
    ),
  ).toMatchObject({
    kind: name === "RecordList" ? "literal" : "scope-binding",
    required: false,
  });
  const find = vi.fn(async (_options: unknown) => []);
  const count = vi.fn(async (_options: unknown) => 12);
  const load = loader(
    module,
    { collection: "tasks", titleField: "title", searchField: "title", sortDescending: false },
    find,
    undefined,
    count,
  );
  const filters = {
    and: [
      { status: { in: ["active"] } },
      { done: { equals: false } },
      { due: { greater_than_equal: day("2026-10-01"), less_than: day("2026-10-08") } },
      { created: { less_than: day("2026-10-02") } },
    ],
  };
  await load("Task", filters);
  expect(find.mock.calls[0]![0]).toMatchObject({
    where: { and: [{}, { title: { contains: "Task" } }, {}, filters] },
  });
  expect((find.mock.calls[0]![0] as { where: { and: unknown[] } }).where.and[3]).toBe(filters);
  if (name === "RecordList") {
    // The total counts the rows the list shows without its bar's filters: "0 of 12".
    expect(count.mock.calls[0]![0]).toEqual({
      collection: "tasks",
      where: { and: [{}, { title: { contains: "Task" } }, {}] },
    });
    expect(await load("Task", filters)).toEqual({ rows: [], total: 12 });
  }
});
test.each([
  ["an unknown operator", { and: [{ title: { contains: "a" } }] }],
  ["two operator sets in one entry", { and: [{ status: { in: ["active"], equals: true } }] }],
  ["a nested or", { and: [{ or: [{ status: { in: ["active"] } }] }] }],
  ["an empty field condition", { and: [{ status: {} }] }],
  ["an empty in", { and: [{ status: { in: [] } }] }],
  ["a non-string in value", { and: [{ status: { in: [1] } }] }],
  ["a non-boolean equals", { and: [{ done: { equals: "yes" } }] }],
  ["a non-Date bound", { and: [{ due: { greater_than_equal: "2026-10-01" } }] }],
  ["a numeric string bound", { and: [{ amount: { greater_than_equal: "3" } }] }],
  ["a non-finite number bound", { and: [{ amount: { greater_than_equal: Number.NaN } }] }],
  [
    "an infinite number bound",
    { and: [{ amount: { less_than_equal: Number.POSITIVE_INFINITY } }] },
  ],
  ["a number under less_than", { and: [{ amount: { less_than: 5 } }] }],
  ["a Date under less_than_equal", { and: [{ due: { less_than_equal: day("2026-10-01") } }] }],
  [
    "a mixed Date and number range",
    { and: [{ amount: { greater_than_equal: day("2026-10-01"), less_than_equal: 5 } }] },
  ],
  ["a number under greater_than", { and: [{ amount: { greater_than: 5 } }] }],
  ["two fields in one entry", { and: [{ status: { in: ["active"] }, done: { equals: true } }] }],
  ["a top-level field", { status: { in: ["active"] } }],
  ["an empty and", { and: [] }],
  ["a non-object", null],
])(
  "%s refuses KST_COLLECTION_OPERATION_INVALID invalid-filter at filters without calling find",
  async (_label, filters) => {
    for (const module of ["record-list", "data-source"]) {
      const find = vi.fn(async (_options: unknown) => []);
      const load = loader(
        module,
        { collection: "tasks", titleField: "title", sortDescending: false },
        find,
      );
      const refused = await load("", filters as never).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toMatchObject({
        message: "KST_COLLECTION_OPERATION_INVALID: invalid-filter",
        code: "KST_COLLECTION_OPERATION_INVALID",
        fault: "user",
        repair: {
          id: "correct-collection-operation",
          params: { reason: "invalid-filter", operation: "find", path: "filters" },
        },
      });
      // The closed handler-reject projection admits it, as it crosses the wire, as find's own KST_COLLECTION_OPERATION_INVALID.
      const { code, fault, repair } = refused as { code: unknown; fault: unknown; repair: unknown };
      expect(
        handlerRejectDiagnostic(code, fault, JSON.parse(JSON.stringify(repair))),
      ).toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        message: "KST_COLLECTION_OPERATION_INVALID: invalid-filter",
      });
      expect(find).not.toHaveBeenCalled();
    }
  },
);
test.each([
  ["record-list", "RecordList"],
  ["data-source", "DataSource"],
])(
  "%s admits finite number bounds under greater_than_equal and less_than_equal",
  async (module) => {
    for (const operators of [
      { greater_than_equal: 3 },
      { less_than_equal: 0 },
      { greater_than_equal: -2.5, less_than_equal: 10 },
    ]) {
      const find = vi.fn(async (_options: unknown) => []);
      const load = loader(
        module,
        { collection: "tasks", titleField: "title", sortDescending: false },
        find,
      );
      const filters = {
        and: [{ amount: operators }, { due: { greater_than_equal: day("2026-10-01") } }],
      };
      await load("", filters);
      expect((find.mock.calls[0]![0] as { where: { and: unknown[] } }).where.and[3]).toBe(filters);
    }
  },
);
/** Four tasks on PGlite behind the real collection runtime, one with no points. */
async function withSeededTasks(
  run: (
    database: ReturnType<typeof prepareCollectionDatabase>,
    schema: CollectionSchema,
    port: CollectionOperationPort,
    resultRows: number[],
  ) => Promise<void>,
): Promise<void> {
  const schema: CollectionSchema = {
    generation: "accepted-1",
    collections: {
      tasks: {
        key: "tasks",
        entity: "tasks",
        physicalTable: "public.tasks",
        fields: {
          id: { physicalName: "id", kind: "uuid" },
          title: { physicalName: "title", kind: "text" },
          points: { physicalName: "points", kind: "number" },
          due: { physicalName: "due", kind: "date" },
        },
        relations: {},
      },
    },
  };
  const database = prepareCollectionDatabase(
    schema,
    {
      tasks: pgTable("tasks", {
        id: text("id").notNull(),
        title: text("title"),
        points: doublePrecision("points"),
        due: timestamp("due", { withTimezone: true }),
      }),
    },
    collectionDialect,
  );
  const pg = new PGlite();
  try {
    await pg.exec(`create table tasks (id text primary key, title text, points double precision, due timestamptz);
      insert into tasks values ('a', 'Low', 2, null), ('b', 'Mid', 5, null), ('c', 'High', 9, null), ('d', 'None', null, null);`);
    const resultRows: number[] = [];
    const port = {
      query: async (statement: Parameters<CollectionOperationPort["query"]>[0]) => {
        const { rows } = await pg.query(statement.sql, [...statement.params], {
          rowMode: "array",
        });
        resultRows.push(rows.length);
        return rows;
      },
    } as unknown as CollectionOperationPort;
    await run(database, schema, port, resultRows);
  } finally {
    await pg.close();
  }
}
// The template checks shape only; the db owns field kinds, so a number bound reaches find on any field.
test("a number range narrows rows through the loader and the db, and a number bound on a date field refuses KST_COLLECTION_OPERATION_INVALID", async () => {
  await withSeededTasks(async (database, schema, port) => {
    const find = async (options: {
      collection: string;
      where: unknown;
      sort: unknown;
      limit: number | null;
    }) => {
      // The loader runs in its own realm; the db accepts only this realm's plain objects. A member
      // `optionalMember` drops in a fill reads undefined here, so it is left out.
      const { limit, ...rest } = structuredClone(options);
      const captured = captureCollectionOperation(schema, "find", {
        ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
        select: { title: true },
        ...(limit === null ? {} : { limit }),
      });
      return executeCollectionOperation(database, captured, port);
    };
    const count = async (options: { collection: string; where: unknown }) =>
      executeCollectionOperation(
        database,
        captureCollectionOperation(schema, "count", structuredClone(options)),
        port,
      );
    const load = loader(
      "record-list",
      { collection: "tasks", titleField: "title", sortDescending: false },
      find as never,
      undefined,
      count as never,
    );
    const titles = async (operators: unknown) => {
      const page = (await load("", { and: [{ points: operators }] } as never)) as {
        rows: { title: string }[];
        total: number;
      };
      // Every task, whatever the range keeps.
      expect(page.total).toBe(4);
      return page.rows.map((row) => row.title);
    };
    expect(await titles({ greater_than_equal: 3 })).toEqual(["High", "Mid"]);
    expect(await titles({ less_than_equal: 5 })).toEqual(["Low", "Mid"]);
    expect(await titles({ greater_than_equal: 5, less_than_equal: 5 })).toEqual(["Mid"]);
    expect(await titles({ greater_than_equal: 9, less_than_equal: 2 })).toEqual([]);
    const refused = await load("", { and: [{ due: { greater_than_equal: 3 } }] } as never).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: {
        id: "correct-collection-operation",
        params: {
          operation: "find",
          collection: "tasks",
          reason: "invalid-value",
          path: "options.where.and.3.and.0.due.greater_than_equal",
        },
      },
    });
  });
});
test("Filter provides query without making its content an exclusive catalog family part", () => {
  const filter = table("filter", "Filter");
  expect(filter.slots.find((slot) => slot.id === "content")).toMatchObject({
    provides: "collection",
    scope: expect.arrayContaining([expect.objectContaining({ name: "query" })]),
  });
  expect(filter.slots.find((slot) => slot.id === "content")!.templates).toBeUndefined();
});
test.each([
  ["status", ["active", "archived", null]],
  ["done", [true, false, null]],
])("CollectionChart counts all 75 %s rows, including null", async (groupField, values) => {
  const label = (value: string | boolean | null) =>
    value === null ? "(null)" : value === true ? "Yes" : value === false ? "No" : String(value);
  const find = vi.fn(async (_options: unknown) =>
    Array.from({ length: 75 }, (_, index) => ({ [groupField]: values[index % 3] })),
  );
  const load = loader("collection-chart", { collection: "tasks", groupField }, find);
  const groups = await load("UTC");
  expect(find.mock.calls[0]![0]).toMatchObject({ limit: null });
  expect(groups).toEqual(values.map((value) => ({ label: label(value), count: 25 })));
  const chart = specializeTemplateV1(
    table("collection-chart", "CollectionChart"),
    schema,
    "schema",
  );
  const group = lookupTemplateSlotV1(chart, "groupField", { collection: "tasks" });
  expect(group).toMatchObject({
    ok: true,
    entry: {
      candidates: [
        expect.objectContaining({ name: "done" }),
        expect.objectContaining({ name: "status" }),
      ],
    },
  });
  expect(
    table("collection-chart", "CollectionChart").slots.find((slot) => slot.id === "kind")!.type,
  ).toMatchObject({ kind: "literal-union", values: ["bar", "donut", "pie"] });
});
test("null chart group remains separate from an enum value with the same displayed label", async () => {
  expect(
    await loader("collection-chart", { collection: "tasks", groupField: "status" }, async () => [
      { status: null },
      { status: "(null)" },
    ])("UTC"),
  ).toEqual([
    { label: "(null)", count: 1 },
    { label: "(null)", count: 1 },
  ]);
});
test("groupable offers date fields; a bucket refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED unless the group field is a date", () => {
  const chart = table("collection-chart", "CollectionChart");
  const specialized = specializeTemplateV1(chart, schema, "schema");
  expect(lookupTemplateSlotV1(specialized, "groupField", { collection: "events" })).toMatchObject({
    ok: true,
    entry: {
      candidates: [
        expect.objectContaining({ name: "at" }),
        expect.objectContaining({ name: "kind" }),
      ],
    },
  });
  expect(
    lookupTemplateSlotV1(specialized, "bucket", { collection: "events", groupField: "at" }),
  ).toMatchObject({ ok: true, entry: { kind: "literal" } });
  expect(
    lookupTemplateSlotV1(specialized, "bucket", { collection: "events", groupField: "kind" }),
  ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" });
  expect(chart.slots.find((slot) => slot.id === "bucket")).toMatchObject({
    kind: "literal",
    from: "date-bucket",
    dependsOn: ["groupField"],
    required: false,
    type: { kind: "literal-union", values: ["day", "week", "month"] },
  });
  const library = loadLibraryTemplatesV1([libraryTemplateRecordV1(chart)]);
  const loaded = library.templates.get("CollectionChart")!.table;
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const fills = (groupField: string, bucket?: string) => ({
    collection: literal("events"),
    groupField: { kind: "field-path" as const, path: [groupField] },
    label: literal("Events"),
    kind: literal("bar"),
    ...(bucket === undefined ? {} : { bucket: literal(bucket) }),
  });
  const identify = libraryTemplateIdentityV1(library);
  expect(libraryTemplateFillsV1(loaded, fills("at", "week"), schema, identify)).toMatchObject({
    ok: true,
    fills: { bucket: literal("week") },
  });
  expect(libraryTemplateFillsV1(loaded, fills("kind"), schema, identify)).toMatchObject({
    ok: true,
  });
  expect(libraryTemplateFillsV1(loaded, fills("kind", "week"), schema, identify)).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "bucket",
    repair: {
      id: "fix-template-fill",
      params: { slot: "bucket", upstream: { collection: "events", groupField: "kind" } },
    },
  });
});
const at = (text: string) => ({ at: new Date(text) });
test("CollectionChart buckets dates on the server in the client's zone: day, Monday week, month; ascending, null last", async () => {
  // 2026-01-05 is a Monday. 23:30Z is already Tuesday the 6th in Auckland (UTC+13) and still Monday
  // in Los Angeles (UTC-8).
  const rows = [
    at("2026-01-05T23:30:00Z"),
    { at: null },
    at("2026-01-11T12:00:00Z"),
    at("2026-01-04T12:00:00Z"),
    at("2026-02-01T09:00:00Z"),
  ];
  const groups = async (timeZone: string, bucket?: string) => {
    const find = vi.fn(async (_options: unknown) => rows);
    const result = await loader(
      "collection-chart",
      { collection: "events", groupField: "at", ...(bucket === undefined ? {} : { bucket }) },
      find,
    )(timeZone);
    expect(find.mock.calls[0]![0]).toMatchObject({
      collection: "events",
      select: { at: true },
      limit: null,
    });
    return result;
  };
  expect(await groups("Pacific/Auckland")).toEqual([
    { label: "2026-01-05", count: 1 },
    { label: "2026-01-06", count: 1 },
    { label: "2026-01-12", count: 1 },
    { label: "2026-02-01", count: 1 },
    { label: "(null)", count: 1 },
  ]);
  expect(await groups("America/Los_Angeles", "day")).toEqual([
    { label: "2026-01-04", count: 1 },
    { label: "2026-01-05", count: 1 },
    { label: "2026-01-11", count: 1 },
    { label: "2026-02-01", count: 1 },
    { label: "(null)", count: 1 },
  ]);
  // Auckland: Mon 5th, Tue 6th and Mon 12th; Los Angeles: Sun 4th (week of Dec 29), Mon 5th, Sun 11th.
  expect(await groups("Pacific/Auckland", "week")).toEqual([
    { label: "2026-01-05", count: 2 },
    { label: "2026-01-12", count: 1 },
    { label: "2026-01-26", count: 1 },
    { label: "(null)", count: 1 },
  ]);
  expect(await groups("America/Los_Angeles", "week")).toEqual([
    { label: "2025-12-29", count: 1 },
    { label: "2026-01-05", count: 2 },
    { label: "2026-01-26", count: 1 },
    { label: "(null)", count: 1 },
  ]);
  expect(await groups("America/Los_Angeles", "month")).toEqual([
    { label: "2026-01", count: 3 },
    { label: "2026-02", count: 1 },
    { label: "(null)", count: 1 },
  ]);
});
test("CollectionChart refuses an unknown time zone with KST_INVALID_TIME_ZONE before calling find", async () => {
  for (const timeZone of ["Not/AZone", undefined]) {
    const find = vi.fn(async (_options: unknown) => []);
    expect(
      await loader("collection-chart", { collection: "events", groupField: "at" }, find)(timeZone),
    ).toEqual({
      ok: false,
      code: "KST_INVALID_TIME_ZONE",
      fault: "system",
      message: expect.any(String),
      repair: {
        id: "use-iana-time-zone",
        params: { reason: "invalid-time-zone", timeZone: timeZone ?? null },
      },
    });
    expect(find).not.toHaveBeenCalled();
  }
});
test("ExportCsvAction requests cap + 1; 75 and exactly 10000 export completely; 10001 refuses with typed repair", async () => {
  for (const count of [75, 10000, 10001]) {
    const find = vi.fn(async (_options: unknown) =>
      Array.from({ length: count }, (_, index) => ({ id: String(index), title: `Task ${index}` })),
    );
    const result = await loader("export-csv", { collection: "tasks" }, find)();
    expect(find.mock.calls[0]![0]).toMatchObject({ limit: 10001 });
    if (count <= 10000) expect(result).toHaveLength(count);
    else
      expect(result).toEqual({
        ok: false,
        code: "KST_CSV_EXPORT_TOO_LARGE",
        fault: "user",
        message: expect.any(String),
        repair: {
          id: "reduce-csv-export",
          params: { reason: "row-cap", maxRows: 10000, rowsAtLeast: 10001 },
        },
      });
  }
});
test("CSV columns default to stored keys and refuse KST_TEMPLATE_FILL_COMBINATION_UNLISTED for foreign keys", () => {
  const library = loadLibraryTemplatesV1([
    libraryTemplateRecordV1(table("export-csv", "ExportCsvAction")),
  ]);
  expect(library.diagnostics).toEqual([]);
  const csv = library.templates.get("ExportCsvAction")!.table;
  const identify = libraryTemplateIdentityV1(library);
  const literal = (value: string | readonly { key: string; header: string }[]) => ({
    kind: "literal" as const,
    value,
  });
  expect(
    libraryTemplateFillsV1(csv, { collection: literal("tasks") }, schema, identify),
  ).toMatchObject({
    ok: true,
    fills: {
      columns: literal(
        ["id", "title", "status", "done", "amount"].map((key) => ({ key, header: key })),
      ),
    },
  });
  expect(
    libraryTemplateFillsV1(
      csv,
      { collection: literal("tasks"), columns: literal([{ key: "missing", header: "Missing" }]) },
      schema,
      identify,
    ),
  ).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "columns.0.key",
    repair: {
      id: "fix-template-fill",
      params: { slot: "columns.0.key", upstream: { collection: "tasks" } },
    },
  });
});

test.each(["sum", "average", "min", "max"])(
  "CollectionChart %s skips null numbers and preserves an all-null group",
  async (aggregate) => {
    const rows = [
      { status: "active", amount: 2 },
      { status: "active", amount: null },
      { status: "active", amount: 8 },
      { status: "archived", amount: null },
      { status: null, amount: 4 },
    ];
    const find = vi.fn(async (_options: unknown) => rows);
    const values = { sum: [10, 0, 4], average: [5, null, 4], min: [2, null, 4], max: [8, null, 4] }[
      aggregate
    ]!;
    expect(
      await loader(
        "collection-chart",
        { collection: "tasks", groupField: "status", valueField: "amount", aggregate },
        find,
      )("UTC"),
    ).toEqual(
      ["active", "archived", "(null)"].map((label, index) => ({ label, count: values[index] })),
    );
    expect(find.mock.calls[0]![0]).toMatchObject({
      select: { status: true, amount: true },
      limit: null,
    });
  },
);

test("number-aggregate offers only numeric fields, defaults to sum only for a valueField, and refuses non-sum circular charts", () => {
  const chart = table("collection-chart", "CollectionChart");
  const library = loadLibraryTemplatesV1([libraryTemplateRecordV1(chart)]);
  const loaded = library.templates.get("CollectionChart")!.table;
  const identify = libraryTemplateIdentityV1(library);
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const field = (value: string) => ({ kind: "field-path" as const, path: [value] });
  const base = {
    collection: literal("tasks"),
    groupField: field("status"),
    label: literal("Tasks"),
    kind: literal("bar"),
  };
  const spec = specializeTemplateV1(loaded, schema, "schema");
  expect(lookupTemplateSlotV1(spec, "valueField", { collection: "tasks" })).toMatchObject({
    ok: true,
    entry: { candidates: [{ name: "amount" }] },
  });
  expect(
    lookupTemplateSlotV1(spec, "aggregate", { collection: "tasks", valueField: "amount" }),
  ).toMatchObject({ ok: true, entry: { candidates: ["sum", "average", "min", "max"] } });
  expect(
    lookupTemplateSlotV1(spec, "aggregate", { collection: "tasks", valueField: "title" }),
  ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" });
  const counted = libraryTemplateFillsV1(loaded, base, schema, identify);
  expect(counted).toMatchObject({ ok: true });
  if (!counted.ok) throw new Error(JSON.stringify(counted));
  expect(counted.fills.aggregate).toBeUndefined();
  expect(
    libraryTemplateFillsV1(loaded, { ...base, valueField: field("amount") }, schema, identify),
  ).toMatchObject({ ok: true, fills: { aggregate: literal("sum") } });
  expect(
    libraryTemplateFillsV1(loaded, { ...base, aggregate: literal("sum") }, schema, identify),
  ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED", slot: "aggregate" });
  for (const kind of ["pie", "donut"]) {
    expect(
      libraryTemplateFillsV1(
        loaded,
        {
          ...base,
          kind: literal(kind),
          valueField: field("amount"),
          aggregate: literal("average"),
        },
        schema,
        identify,
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "aggregate",
    });
    expect(
      libraryTemplateFillsV1(
        loaded,
        { ...base, kind: literal(kind), valueField: field("amount") },
        schema,
        identify,
      ),
    ).toMatchObject({ ok: true, fills: { aggregate: literal("sum") } });
  }
});

test("AggregateCard makes one aggregate read, so no record crosses, and keeps its value for every operation", async () => {
  await withSeededTasks(async (database, schema, port, resultRows) => {
    const requests: unknown[] = [];
    const aggregate = async (options: unknown) => {
      // The loader runs in its own realm; the db accepts only this realm's plain objects.
      const owned = structuredClone(options);
      requests.push(owned);
      return executeCollectionOperation(
        database,
        captureCollectionOperation(schema, "aggregate", owned as never),
        port,
      );
    };
    const find = vi.fn(async (_options: unknown) => []);
    const value = async (operation: string | undefined, where?: unknown) => {
      requests.length = 0;
      resultRows.length = 0;
      const result = await loader(
        "aggregate-card",
        { collection: "tasks", valueField: "points", aggregate: operation, where },
        find,
        aggregate,
      )();
      expect(resultRows).toEqual([1]);
      expect(requests).toEqual([
        {
          collection: "tasks",
          measures: { value: { [operation ?? "sum"]: "points" } },
          where: { and: [where ?? {}, {}] },
        },
      ]);
      return result;
    };
    const filtered = { title: { in: ["Low", "High", "None"] } };
    const noRecords = { title: { equals: "Absent" } };
    const onlyNull = { title: { equals: "None" } };
    expect(await value(undefined)).toBe(16);
    for (const [operation, overRows, overFiltered, empty] of [
      ["sum", 16, 11, 0],
      ["average", 16 / 3, 5.5, null],
      ["min", 2, 2, null],
      ["max", 9, 9, null],
    ] as const) {
      expect(await value(operation), operation).toBe(overRows);
      expect(await value(operation, filtered), operation).toBe(overFiltered);
      expect(await value(operation, noRecords), operation).toBe(empty);
      expect(await value(operation, onlyNull), operation).toBe(empty);
    }
    expect(find).not.toHaveBeenCalled();
  });
});

/** Execute the authored RowsChart memo with the same field bindings as its component. */
function rowsChartGroups(
  rows: readonly Readonly<Record<string, unknown>>[],
  field: string,
  groupOrder?: readonly string[],
  hues: readonly { readonly key: string; readonly value: string; readonly color: string }[] = [],
) {
  const file = ts.createSourceFile(
    "rows-chart.tsx",
    source("rows-chart"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(file) === "groups" &&
      node.initializer &&
      ts.isCallExpression(node.initializer)
    )
      expression = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (expression === undefined) throw new Error("Missing authored groups memo");
  const js = ts.transpileModule(`(${expression.getText(file)})()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return runInNewContext(js, {
    field,
    groupOrder,
    hues,
    valueField: undefined,
    aggregate: "sum",
    hole: () => () => rows,
    Date,
    Intl,
  });
}
test.each(["CollectionChart", "RowsChart"])(
  "%s follows enum schema order and keeps null last after the literal null label",
  async (name) => {
    const rows = [
      { status: null },
      { status: "archived" },
      { status: "active" },
      { status: "(null)" },
      { status: "active" },
    ];
    const find = vi.fn(async () => rows);
    expect(
      name === "RowsChart"
        ? rowsChartGroups(rows, "status", ["active", "archived", "(null)"])
        : await loader(
            "collection-chart",
            {
              collection: "tasks",
              groupField: "status",
              groupOrder: ["active", "archived", "(null)"],
            },
            find,
          )("UTC"),
    ).toEqual([
      { label: "active", count: 2 },
      { label: "archived", count: 1 },
      { label: "(null)", count: 1 },
      { label: "(null)", count: 1 },
    ]);
  },
);
test.each(["CollectionChart", "RowsChart"])(
  "%s orders booleans true, false, null independently of arrival order, labelled Yes and No",
  async (name) => {
    const rows = [{ done: false }, { done: null }, { done: true }, { done: true }];
    const find = vi.fn(async () => rows);
    expect(
      name === "RowsChart"
        ? rowsChartGroups(rows, "done")
        : await loader(
            "collection-chart",
            { collection: "tasks", groupField: "done" },
            find,
          )("UTC"),
    ).toEqual([
      { label: "Yes", count: 2 },
      { label: "No", count: 1 },
      { label: "(null)", count: 1 },
    ]);
  },
);
test.each(["CollectionChart", "RowsChart"])(
  "%s colors enum groups by value and the null group gray; other fields get no colors",
  async (name) => {
    const colors = [
      { key: "status", value: "active", color: "teal" },
      { key: "status", value: "(null)", color: "pink" },
      { key: "kind", value: "x", color: "red" },
    ];
    const rows = [
      { status: "active", done: true },
      { status: null, done: false },
      { status: "(null)", done: true },
    ];
    const groups = (field: string) =>
      name === "RowsChart"
        ? rowsChartGroups(
            rows,
            field,
            undefined,
            colors.filter((entry) => entry.key === field),
          )
        : loader(
            "collection-chart",
            { collection: "tasks", groupField: field, colors },
            async () => rows,
          )("UTC");
    // The literal "(null)" value keeps its color; the null group beside it is gray.
    expect(await groups("status")).toEqual([
      { label: "(null)", count: 1, color: "pink" },
      { label: "active", count: 1, color: "teal" },
      { label: "(null)", count: 1, color: "gray" },
    ]);
    for (const group of (await groups("done")) as { color?: string }[])
      expect(group.color).toBeUndefined();
  },
);
/**
 * TypeScript diagnostics of a library template filled as the host completes it from `schema`. Value
 * imports are typed `any`, so only diagnostics about the filled values' own types are kept: a fill
 * prints literals, and a literal (or an unfilled `undefined`) narrows each comparison and branch
 * that reads it. A `karst/catalog` type import is declared from its catalog source, so an annotated
 * constant keeps its real type, and a `karst/catalog/logic` helper from its source.
 */
const libraryFiles = new Map<string, ts.SourceFile>();
const catalogTypes = (() => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
  const recordColors = /export type RecordColors\b[\s\S]*?\}\[\];/u.exec(
    read("packages/catalog/src/solid/composite/record-value.tsx"),
  )![0];
  return `${read("packages/catalog/src/tag-palette.ts")}\n${recordColors}\n`.replace(
    /^export /gmu,
    "",
  );
})();
const logicHelpers = (() => {
  const directory = resolve(process.cwd(), "packages/catalog/src/logic");
  return readdirSync(directory)
    .filter((name) => name !== "index.ts")
    .map((name) => readFileSync(resolve(directory, name), "utf8").replace(/^export /gmu, ""))
    .join("\n");
})();
function filledTypeErrors(
  module: string,
  name: string,
  fills:
    | Readonly<Record<string, TemplateFillValue>>
    | ((
        loaded: (name: string) => TemplateSlotTable,
      ) => Readonly<Record<string, TemplateFillValue>>),
  /**
   * Child templates by `[module, name]`, loaded beside the parent: `fills` names their loaded
   * tables, which the host completes as library templates. Their declarations are checked too.
   */
  children: readonly (readonly [string, string])[] = [],
): string[] {
  const prepared = table(module, name);
  const library = loadLibraryTemplatesV1(
    [prepared, ...children.map(([child, export_]) => table(child, export_))].map((row) =>
      libraryTemplateRecordV1(row),
    ),
  );
  const loaded = (template: string) => library.templates.get(template)!.table;
  const complete = libraryTemplateFillsV1(
    loaded(name),
    typeof fills === "function" ? fills(loaded) : fills,
    schema,
    libraryTemplateIdentityV1(library),
  );
  if (!complete.ok) throw new Error(JSON.stringify(complete));
  const filled = fillTemplate(prepared, complete.fills, { program: null, instanceKey: "a" });
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  const catalogType = (row: (typeof filled.imports)[number]) =>
    row.mode === "type" &&
    row.source.kind === "package" &&
    row.source.specifier === "karst/catalog";
  const helper = (row: (typeof filled.imports)[number]) =>
    row.source.kind === "package" && row.source.specifier === "karst/catalog/logic";
  const imports = filled.imports
    .filter((row) => !catalogType(row) && !helper(row))
    .map((row) => `declare const ${row.local}: any;\n`)
    .join("");
  const text =
    `${filled.imports.some(catalogType) ? catalogTypes : ""}` +
    `${filled.imports.some(helper) ? logicHelpers : ""}${imports}` +
    filled.imports
      .filter((row) => helper(row) && row.local !== row.imported)
      .map((row) => `const ${row.local} = ${row.imported};\n`)
      .join("") +
    `declare global { namespace JSX { interface IntrinsicElements { [name: string]: any } } }\n` +
    `${[filled.declaration, ...filled.declarations.map((row) => row.declaration)]
      .map((declaration) => printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n")}\n`;
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile;
  host.getSourceFile = (file, language, ...rest) => {
    if (file === "filled.tsx")
      return ts.createSourceFile(file, text, language, true, ts.ScriptKind.TSX);
    // The default library files are the same for every program: parse them once.
    let cached = libraryFiles.get(file);
    if (cached === undefined) {
      cached = read(file, language, ...rest);
      if (cached !== undefined) libraryFiles.set(file, cached);
    }
    return cached;
  };
  return ts
    .getPreEmitDiagnostics(ts.createProgram(["filled.tsx"], options, host))
    .map((row) => `TS${row.code}: ${ts.flattenDiagnosticMessageText(row.messageText, "\n")}`)
    .filter((row) => row.startsWith("TS2367") || row.includes("on type 'never'"));
}
test.each([undefined, "sum", "average", "min", "max"])(
  "chart and aggregate fills typecheck with aggregate %s",
  (aggregate) => {
    const literal = (value: unknown): TemplateFillValue =>
      ({ kind: "literal", value }) as TemplateFillValue;
    const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
    const chosen: Readonly<Record<string, TemplateFillValue>> =
      aggregate === undefined ? {} : { aggregate: literal(aggregate) };
    const chart = (collection: string, groupField: string, bucket?: string) =>
      filledTypeErrors("collection-chart", "CollectionChart", {
        collection: literal(collection),
        groupField: field(groupField),
        label: literal("Chart"),
        kind: literal("bar"),
        ...(collection === "tasks" ? { valueField: field("amount"), ...chosen } : {}),
        ...(bucket === undefined ? {} : { bucket: literal(bucket) }),
      });
    for (const bucket of [undefined, "day", "week", "month"])
      expect(chart("events", "at", bucket)).toEqual([]);
    expect(chart("tasks", "status")).toEqual([]);
    expect(chart("tasks", "done")).toEqual([]);
    // A RowsChart reads its rows and collection from a DataSource.
    const rowsChart = (groupField: string) =>
      filledTypeErrors(
        "data-source",
        "DataSource",
        (loaded) => ({
          collection: literal("tasks"),
          views: {
            kind: "child-list",
            items: [
              {
                table: loaded("RowsChart"),
                fills: {
                  rows: { kind: "scope-binding", name: "rows" },
                  groupField: field(groupField),
                  label: literal("Chart"),
                  kind: literal("bar"),
                  ...(aggregate === undefined ? {} : { valueField: field("amount"), ...chosen }),
                },
              },
            ],
          },
        }),
        [["rows-chart", "RowsChart"]],
      );
    expect(rowsChart("status")).toEqual([]);
    expect(rowsChart("done")).toEqual([]);
    expect(
      filledTypeErrors("aggregate-card", "AggregateCard", {
        collection: literal("tasks"),
        valueField: field("amount"),
        label: literal("Amount"),
        ...chosen,
      }),
    ).toEqual([]);
  },
);
// `cardFields` is unfilled when left out and prints its `?? []` default, `[]`, under the
// declared array type, so the board's `cardFields.filter` typechecks.
test("RecordKanban fills typecheck with cardFields given and unfilled", () => {
  const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
  const board = (cardFields?: readonly { key: string; header: string }[]) =>
    filledTypeErrors("record-kanban", "RecordKanban", {
      collection: { kind: "literal", value: "tasks" },
      statusField: field("status"),
      titleField: field("title"),
      ...(cardFields === undefined ? {} : { cardFields: { kind: "literal", value: cardFields } }),
    });
  expect(board()).toEqual([]);
  expect(board([{ key: "status", header: "Status" }])).toEqual([]);
  expect(board([{ key: "done", header: "Done" }])).toEqual([]);
});
