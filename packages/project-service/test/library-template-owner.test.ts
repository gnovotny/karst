/**
 * Owner behavior from authored templates, interpreted with mocked request identity, against a mocked
 * database or, under access rules, the collection runtime on PGlite.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
// The collection runtime's own drizzle instance; this package has no drizzle-orm dependency.
import { pgTable, text, timestamp, uuid } from "../../db/node_modules/drizzle-orm/pg-core";
import { drizzle } from "../../db/node_modules/drizzle-orm/pglite";
import { runInstalledCollectionOperation } from "../../db/src/collection-runtime";
import {
  installStandaloneCollectionDatabase,
  type StandaloneCollectionSchema,
} from "../../db/src/standalone-postgres";
import { collectionStatementFromNode } from "../../nf-transform/src/collection-declaration";
import {
  fillTemplate,
  lowerTemplateExpressionSourceV1,
  normalizeSource,
  placeFilledTemplate,
  prepareTemplate,
  printTopLevelDecl,
  type TemplateFillValue,
  type TemplateSlotTable,
  type TemplateSpecializationLookup,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { pluralLabel } from "../../catalog/src/readable-label";
import { fakeJsx, relaxedHarness } from "../../nf-interpreter/test/evaluator/relaxed-harness";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings";
import { createProjectCatalogServing } from "../src/catalog-serving";
import {
  libraryTemplateFillsV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateIdentityV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates";
import {
  lookupTemplateSlotV1,
  specializeTemplateV1,
} from "@karst/nf-transform/template/specialization";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { filterBarWhere } from "@karst/catalog/logic";
import { NO_CATALOG_RECORDS_V1, type CollectionAccess, type EntityStatement } from "@karst/nf-core";
const literal = (
  value: Extract<
    TemplateFillValue,
    {
      kind: "literal";
    }
  >["value"],
): TemplateFillValue => ({ kind: "literal", value });
const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
const expression = (source: string): TemplateFillValue => {
  const result = lowerTemplateExpressionSourceV1(source);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return { kind: "expression", nf: result.nf };
};
const sources = new Map(
  [
    ["RecordList", "record-list"],
    ["DataSource", "data-source"],
    ["CountCard", "count-card"],
    ["AggregateCard", "aggregate-card"],
    ["RecordDetail", "record-detail"],
    ["CreateRecordAction", "create"],
    ["ImportCsvAction", "import-csv"],
    ["AssignToMeAction", "assign-to-me"],
    ["SetCurrentDateAction", "set-current-date"],
    ["BulkSetFieldAction", "bulk-set-field"],
    ["BulkRemoveAction", "bulk-remove"],
    ["RecordComments", "record-comments"],
    ["RelatedRecordList", "related-record-list"],
  ].map(([name, module]) => [
    name!,
    normalizeLibraryTemplateModuleV1(
      `templates/${module}.tsx`,
      readFileSync(resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`), "utf8"),
    ),
  ]),
);
const tables = new Map<string, TemplateSlotTable>();
const viewSource = normalizeLibraryTemplateModuleV1(
  "templates/view.tsx",
  "export function View() { return <p>View</p>; }",
);
const view = prepareTemplate(viewSource, "View", { templateOrigin: "library" });
if (!view.ok) throw new Error(JSON.stringify(view));
const viewTable = view.table;
for (const [name, source] of sources) {
  const result = prepareTemplate(source, name, { templateOrigin: "library" });
  if (!result.ok) throw new Error(JSON.stringify(result));
  tables.set(name, result.table);
}
const identify = Object.assign(
  (table: TemplateSlotTable) => [...tables].find(([, candidate]) => candidate === table)?.[0],
  { familyParts: new Set<string>() },
) satisfies LibraryTemplateIdentityV1;
let schema: LibraryTemplateSourceFactsV1;
beforeAll(async () => {
  const nf = await normalizeSource(
    `import { collection } from "karst/db";
export const Users=collection("users",{name:{type:"text",required:true}});
export const Notes=collection("notes",{title:{type:"text",required:true},ownerId:{type:"text",required:true}});
export const Projects=collection("projects",{title:{type:"text",required:true},ownerId:{type:"text",required:true},score:{type:"number"},status:{type:"enum",values:["active","archived"],required:true},team:{type:"relationship",collection:"users",required:true}});
export const ProjectComments=collection("comments",{body:{type:"text",required:true},author:{type:"text"},createdAt:{type:"date"},project:{type:"relationship",collection:"projects",required:true}});`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  schema = {
    ...generateProjectCollectionTypings(
      { files: [{ path: "src/schema.tsx", nf, imports: [] }] },
      createProjectCatalogServing().servingProjection,
    ).projection.collectionFacts,
    routeLinks: [],
  };
});
function program(
  name: string,
  owner: boolean,
  aggregate?: string,
  extra: Readonly<Record<string, TemplateFillValue>> = {},
): string {
  const fills: Record<string, TemplateFillValue> = {
    collection: literal("projects"),
    ...(owner ? { ownerField: field("ownerId") } : {}),
  };
  if (name === "AssignToMeAction")
    Object.assign(fills, { field: field("ownerId"), rowId: expression('"first"') });
  if (name === "RecordComments")
    Object.assign(fills, {
      relatedCollection: literal("comments"),
      parentField: field("projectId"),
      bodyField: field("body"),
      id: expression('() => "first"'),
      ...(owner
        ? {
            ownerField: field("author"),
            authorNameField: field("authorName"),
            createdAtField: field("createdAt"),
          }
        : {}),
    });
  if (name === "RelatedRecordList")
    Object.assign(fills, {
      relatedCollection: literal("comments"),
      parentField: field("projectId"),
      id: expression('() => "first"'),
      columns: literal([{ key: "body", header: "Body" }]),
      withCreate: literal(true),
      createFields: literal([{ name: "body", label: "Body", input: "text", required: true }]),
    });
  if (["RecordList", "DataSource", "CountCard", "AggregateCard"].includes(name))
    fills.where = literal({ score: { gt: 1 } });
  if (name === "RecordList")
    Object.assign(fills, {
      titleField: field("title"),
      detailField: field("score"),
      sortDescending: literal(false),
      presentation: literal("table"),
    });
  if (name === "DataSource")
    Object.assign(fills, {
      views: { kind: "child-list", items: [{ table: viewTable, fills: {} }] },
      searchField: field("title"),
      query: expression('() => "needle"'),
    });
  if (name === "CountCard" || name === "AggregateCard") fills.label = literal("Total");
  if (name === "AggregateCard") {
    fills.valueField = field("score");
    if (aggregate !== undefined) fills.aggregate = literal(aggregate);
  }
  if (name === "RecordDetail") fills.id = expression('() => "first"');
  if (name === "CreateRecordAction" || name === "ImportCsvAction")
    fills.fields = literal([{ name: "title", label: "Title", input: "text", required: true }]);
  Object.assign(fills, extra);
  const result = fillTemplate(tables.get(name)!, fills, {
    program: null,
    instanceKey: "owner",
    name: "Main",
    modules: [...sources.values()],
    profile: "relaxed",
  });
  if (result.kind !== "filled") throw new Error(JSON.stringify(result));
  const placed = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(result, { kind: "module", path: "app.tsx", export: "default" }),
  });
  if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
  return placed.changed[0]!.text;
}
type User = { id: string; name?: string; email?: string } | null;
/** The database operations a template imports from `karst/db`, by name. */
type Operations = Readonly<Record<string, (request: Record<string, unknown>) => unknown>>;
async function runtime(
  name: string,
  owner: boolean,
  user: User,
  recordOwner = "mine",
  options: {
    readonly fills?: Readonly<Record<string, TemplateFillValue>>;
    readonly database?: Operations;
  } = {},
) {
  const callbacks: Array<() => unknown> = [];
  let run: ((data: unknown) => unknown) | undefined;
  let onAdd: ((body: string) => Promise<void>) | undefined;
  const requests: Record<string, unknown>[] = [];
  const currentUser = vi.fn(() => user);
  const record = { id: "first", ownerId: recordOwner };
  const capture = (props: {
    run?: (data: unknown) => unknown;
    onAdd?: (body: string) => Promise<void>;
  }) => {
    run = props.run;
    onAdd = props.onAdd;
    return undefined;
  };
  const loading = (props: { children?: unknown }) => props.children;
  // The templates hold their read in solid-js `Errored`: with no error it renders its children,
  // and an error a child throws here fails the case instead of showing the fallback.
  const errored = (props: { children?: unknown }) => props.children;
  // RecordListView owns RecordList's read: it calls page with the filter bar's where.
  const listView = (props: { page: (filters: Readonly<Record<string, unknown>>) => unknown }) => {
    callbacks.push(() => props.page({}));
    return undefined;
  };
  const values = {
    currentUser,
    filterBarWhere,
    createMemo: (fn: () => unknown) => {
      callbacks.push(fn);
      return () => 0;
    },
    createSignal: (value: unknown) => [() => value, () => undefined],
    children: () => Object.assign(() => undefined, { toArray: () => [] }),
    isPending: () => false,
    query: (load: unknown) => load,
    useSearchParams: () => [{}, () => undefined],
    withLiveRefresh: (load: unknown) => load,
    Errored: errored,
    Loading: name === "RecordComments" ? loading : () => undefined,
    LoadingState: () => undefined,
    pluralLabel,
    Comments: capture,
    Show: name === "RelatedRecordList" ? loading : () => undefined,
    DataTable: () => undefined,
    RecordCards: () => undefined,
    Statistic: () => undefined,
    RecordDetailView: () => undefined,
    RecordListView: listView,
    CreateRecordForm: capture,
    CsvImportAction: capture,
    ConfirmedAction: capture,
    find: async (request: Record<string, unknown>) => {
      requests.push(request);
      return [
        {
          id: "first",
          ownerId: recordOwner,
          score: 2.5,
          body: "Hello",
          author: "writer",
          authorName: "Writer",
          createdAt: WRITTEN,
        },
      ];
    },
    count: async (request: Record<string, unknown>) => {
      requests.push(request);
      return 1;
    },
    aggregate: async (request: Record<string, unknown>) => {
      requests.push(request);
      return [{ value: 2.5 }];
    },
    findById: async (request: Record<string, unknown>) => {
      requests.push(request);
      return { id: "first", ownerId: recordOwner };
    },
    create: async (request: Record<string, unknown>) => {
      requests.push(request);
    },
    update: async (request: Record<string, unknown>) => {
      requests.push(request);
      Object.assign(record, request.data);
    },
    createMany: async (request: Record<string, unknown>) => {
      requests.push(request);
      return { count: 2 };
    },
    ...options.database,
  };
  // Exercise the server body locally with request-scoped mock imports; the Router query and its
  // live-refresh wrapper pass the loader through. This harness does not perform production server
  // extraction; source admission was checked before this projection.
  const source = program(name, owner, undefined, options.fills)
    .replaceAll('"karst/catalog"', '"mock-catalog"')
    .replaceAll('"karst/db"', '"mock-db"')
    .replaceAll('"karst/auth"', '"mock-auth"')
    .replaceAll('"@solidjs/router"', '"mock-router"')
    .replaceAll('"karst/reactive-data"', '"mock-reactive-data"')
    .replaceAll("currentUser", "requestIdentity")
    .replaceAll('"use server";', "");
  const harness = await relaxedHarness(
    source,
    { ...values, requestIdentity: currentUser },
    {
      jsx: fakeJsx(
        (component) =>
          component === capture ||
          component === loading ||
          component === errored ||
          component === listView,
      ),
    },
  );
  harness.invoke("Main");
  return { callbacks, requests, currentUser, record, run, onAdd: () => onAdd };
}
const WRITTEN = new Date(0);
test.each(["RecordList", "DataSource", "CountCard", "AggregateCard"])(
  "%s scopes the database read only when an owner and current user exist",
  async (name) => {
    for (const [owner, user] of [
      [true, { id: "mine" }],
      [true, null],
      [false, { id: "mine" }],
    ] as const) {
      const result = await runtime(name, owner, user);
      await result.callbacks[0]!();
      expect(result.requests).toHaveLength(1);
      // Without an owner field the fill leaves its entry out; with one, `{}` stands for no user.
      const scoped = !owner ? [] : [user !== null ? { ownerId: { equals: "mine" } } : {}];
      expect(result.requests[0]!.where).toEqual({
        and: [
          { score: { gt: 1 } },
          ...(name === "DataSource" ? [{ title: { contains: "needle" } }] : []),
          ...scoped,
          ...(name === "RecordList" || name === "DataSource" ? [{}] : []),
        ],
      });
      expect(result.currentUser).toHaveBeenCalledTimes(owner ? 1 : 0);
    }
  },
);
test("RecordComments lists by parent and posts only the body, parent link, owner id, name and server time", async () => {
  for (const [stamps, user] of [
    [true, { id: "mine", name: "Mine", email: "mine@example.test" }],
    [true, null],
    [false, { id: "mine", name: "Mine", email: "mine@example.test" }],
  ] as const) {
    const result = await runtime("RecordComments", stamps, user);
    expect(await result.callbacks[0]!()).toEqual([
      {
        id: "first",
        body: "Hello",
        author: stamps ? "Writer" : null,
        createdAt: stamps ? WRITTEN : null,
      },
    ]);
    expect(result.requests).toEqual([
      {
        collection: "comments",
        where: { projectId: { equals: "first" } },
        sort: stamps ? [{ createdAt: "asc" }] : [],
        limit: null,
      },
    ]);
    const before = Date.now();
    await result.onAdd()!("Shipped on Monday");
    const written = result.requests[1] as { collection: string; data: Record<string, unknown> };
    expect(written.collection).toBe("comments");
    expect(Object.keys(written.data).sort()).toEqual(
      stamps ? ["author", "authorName", "body", "createdAt", "projectId"] : ["body", "projectId"],
    );
    expect(written.data).toMatchObject({
      projectId: "first",
      body: "Shipped on Monday",
      ...(stamps
        ? { author: user === null ? null : user.id, authorName: user === null ? null : user.name }
        : {}),
    });
    expect(Object.values(written.data)).not.toContain("mine@example.test");
    if (stamps) {
      expect(written.data.createdAt).toBeInstanceOf(Date);
      expect((written.data.createdAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    }
    expect(result.currentUser).toHaveBeenCalledTimes(stamps ? 1 : 0);
  }
});
test("RecordDetail hides another owner's record and auth-off returns it", async () => {
  for (const [owner, user, recordOwner, visible] of [
    [true, { id: "mine" }, "other", false],
    [true, { id: "mine" }, "mine", true],
    [true, null, "other", true],
    [false, { id: "mine" }, "other", true],
  ] as const) {
    const result = await runtime("RecordDetail", owner, user, recordOwner);
    expect(await result.callbacks[0]!()).toEqual(
      visible ? { id: "first", ownerId: recordOwner } : null,
    );
    expect(result.requests).toEqual([{ collection: "projects", id: "first", labels: true }]);
  }
});
test.each(["CreateRecordAction", "ImportCsvAction"])(
  "%s stamps inside the server body, overrides forged owner values, and preserves auth-off null",
  async (name) => {
    for (const user of [{ id: "mine" }, null]) {
      const result = await runtime(name, true, user);
      const row = { title: "Created", ownerId: "forged" };
      await result.run!(name === "ImportCsvAction" ? [row, { ...row, title: "Second" }] : row);
      const stamped = { ...row, ownerId: user === null ? null : user.id };
      expect(result.requests).toEqual([
        {
          collection: "projects",
          data: name === "ImportCsvAction" ? [stamped, { ...stamped, title: "Second" }] : stamped,
        },
      ]);
      expect(result.currentUser).toHaveBeenCalledTimes(1);
      expect(row.ownerId).toBe("forged");
    }
  },
);
test.each(["CreateRecordAction", "ImportCsvAction"])(
  "%s excludes the stamped required owner from default and supplied field tables",
  (name) => {
    const table = tables.get(name)!;
    const fills = { collection: literal("projects"), ownerField: field("ownerId") };
    const defaults = libraryTemplateFillsV1(
      table,
      { collection: literal("notes"), ownerField: field("ownerId") },
      schema,
      identify,
    );
    if (!defaults.ok) throw new Error(JSON.stringify(defaults));
    expect(defaults.fills.fields).toMatchObject({
      kind: "literal",
      value: expect.arrayContaining([expect.objectContaining({ name: "title" })]),
    });
    expect(defaults.fills.fields).not.toMatchObject({
      value: expect.arrayContaining([expect.objectContaining({ name: "ownerId" })]),
    });
    // The unrelated relationship is supplied as a fixed value; import has no input for it.
    const supplied = {
      ...fills,
      fields: literal([
        { name: "title", label: "Title", input: "text", required: true },
        { name: "teamId", label: "Team", fixed: "team" },
        { name: "status", label: "Status", fixed: "active" },
      ]),
    };
    const accepted = libraryTemplateFillsV1(table, supplied, schema, identify);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));
    const fields = accepted.fills.fields!;
    expect(fields.kind).toBe("literal");
    if (fields.kind !== "literal") throw new Error("expected literal fields");
    expect(fields.value).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "ownerId" })]),
    );
    const refused = libraryTemplateFillsV1(
      table,
      {
        ...accepted.fills,
        fields: literal([
          ...(fields.value as never[]),
          { name: "ownerId", label: "Owner", fixed: "forged" },
        ]),
      },
      schema,
      identify,
    );
    expect(refused).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.ownerId",
    });
  },
);
test.each(["BulkRemoveAction", "BulkSetFieldAction"])(
  "RecordList provides collection and selected ids to %s with deferred checker coverage",
  (name) => {
    const table = tables.get("RecordList")!;
    const child = tables.get(name)!;
    const fills = {
      collection: literal("projects"),
      titleField: field("title"),
      detailField: field("status"),
      sortDescending: literal(false),
      presentation: literal("table"),
      bulkAction: {
        kind: "child-template" as const,
        table: child,
        fills: {
          selectedIds: { kind: "scope-binding" as const, name: "selectedIds" },
          ...(name === "BulkSetFieldAction"
            ? { field: field("status"), value: literal("archived") }
            : {}),
        },
      },
    };
    const completed = libraryTemplateFillsV1(table, fills, schema, identify);
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const specialization: TemplateSpecializationLookup = ({ template, slot, fills }) => {
      const spec = specializeTemplateV1(tables.get(template.export)!, schema, "owner-test");
      const found = lookupTemplateSlotV1(spec, slot, fills);
      if (found === undefined) return undefined;
      if (!found.ok) return { ok: false };
      const row = found.entry;
      if (row.kind === "expression")
        return { ok: true, fact: { kind: "expression", type: row.type } };
      const candidates =
        row.kind === "field" ? row.candidates.map((field) => field.name) : row.candidates;
      return {
        ok: true,
        fact: {
          kind: "candidates",
          ...(candidates === undefined ? {} : { candidates }),
          type: row.type,
        },
      };
    };
    const options = {
      instanceKey: "bulk",
      program: null,
      name: "Main",
      modules: [...sources.values()],
      profile: "relaxed" as const,
      specialization,
    };
    const unchecked = fillTemplate(table, completed.fills, options);
    if (unchecked.kind !== "filled") throw new Error(JSON.stringify(unchecked));
    expect(unchecked.uncovered.map((row) => row.slot)).toEqual(["bulkAction/selectedIds"]);
    const filled = fillTemplate(table, completed.fills, {
      ...options,
      installedChecker: () => ({ ok: true }),
    });
    expect(filled.kind).toBe("filled");
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    expect(filled.covered, JSON.stringify(filled.uncovered)).toBe(true);
    const source = printTopLevelDecl(filled.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(source).toContain("where: { id: { in: ids } }");
    expect(source).toContain('collection: "projects"');
    // The child binds the parameter of RecordListView's bulkActions render prop.
    expect(source).toContain("bulkActions={(selectedIds: () => readonly string[]) =>");
    if (name === "BulkSetFieldAction") {
      expect(source).toContain('data: { ["status"]: "archived" }');
      const refused = fillTemplate(
        table,
        {
          ...completed.fills,
          bulkAction: {
            ...fills.bulkAction,
            fills: {
              ...fills.bulkAction.fills,
              collection: literal("projects"),
              value: literal("invalid"),
            },
          },
        },
        {
          program: null,
          instanceKey: "invalid",
          modules: [...sources.values()],
          profile: "relaxed",
          specialization,
        },
      );
      expect(refused).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "bulkAction/value",
      });
    }
  },
);

test("AggregateCard renders an empty aggregate as a dash and rounds only averages", async () => {
  for (const [aggregate, value, expected] of [
    ["average", null, "—"],
    ["min", null, "—"],
    ["max", null, "—"],
    ["sum", 0, "0"],
    ["average", 1.234, (1.234).toLocaleString(undefined, { maximumFractionDigits: 2 })],
    ["sum", 1.234, (1.234).toLocaleString(undefined, { maximumFractionDigits: 20 })],
  ] as const) {
    let shown: unknown;
    const stat = (props: { value: unknown }) => {
      shown = props.value;
      return undefined;
    };
    const loading = (props: { children?: unknown }) => props.children;
    const errored = (props: { children?: unknown }) => props.children;
    const source = program("AggregateCard", false, aggregate)
      .replaceAll('"karst/catalog"', '"mock-catalog"')
      .replaceAll('"karst/db"', '"mock-db"')
      .replaceAll('"karst/auth"', '"mock-auth"')
      .replaceAll("currentUser", "requestIdentity")
      .replaceAll('"use server";', "")
      .replaceAll('"@solidjs/router"', '"mock-router"')
      .replaceAll('"karst/reactive-data"', '"mock-reactive-data"');
    const harness = await relaxedHarness(
      source,
      {
        createMemo: () => () => value,
        Errored: errored,
        Loading: loading,
        Statistic: stat,
        query: (load: unknown) => load,
        withLiveRefresh: (load: unknown) => load,
        aggregate: () => [{ value }],
        requestIdentity: () => null,
      },
      {
        jsx: fakeJsx(
          (component) => component === stat || component === loading || component === errored,
        ),
      },
    );
    harness.invoke("Main");
    expect(shown, aggregate).toBe(expected);
  }
});

test("AssignToMeAction stamps request identity and refuses auth-off without changing the assignee", async () => {
  const assigned = await runtime("AssignToMeAction", false, { id: "mine" }, "previous");
  await assigned.run!(undefined);
  expect(assigned.requests).toEqual([
    { collection: "projects", id: "first", data: { ownerId: "mine" } },
  ]);
  expect(assigned.record.ownerId).toBe("mine");
  const anonymous = await runtime("AssignToMeAction", false, null, "previous");
  await expect(anonymous.run!(undefined)).rejects.toMatchObject({
    code: "KST_NO_SIGNED_IN_USER",
    fault: "user",
    message: expect.stringContaining("auth.enabled in karst.config.json and restart, or sign in"),
    repair: { id: "enable-auth", params: { field: "ownerId" } },
  });
  expect(anonymous.requests).toEqual([]);
  expect(anonymous.record.ownerId).toBe("previous");
});

// The plant-watering trials (2026-11-27): "today" stored as a date string refused at the server
// with `field "lastWatered" expects a valid Date`. The action stores a Date: the viewer's day at
// UTC midnight, as a date input stores a day, or with withTime the instant of the press.
test("SetCurrentDateAction sets a date field to a Date: the viewer's day at UTC midnight, or with withTime the instant", async () => {
  const fills = { field: field("lastContacted"), rowId: expression('"first"') };
  const day = await runtime("SetCurrentDateAction", false, null, "mine", { fills });
  const before = new Date();
  await day.run!(undefined);
  const after = new Date();
  const local = (at: Date) => Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
  expect(day.requests).toHaveLength(1);
  const { collection, id, data } = day.requests[0] as {
    collection: string;
    id: string;
    data: { lastContacted: unknown };
  };
  expect({ collection, id }).toEqual({ collection: "projects", id: "first" });
  expect(data.lastContacted).toBeInstanceOf(Date);
  expect([local(before), local(after)]).toContain((data.lastContacted as Date).getTime());

  const instant = await runtime("SetCurrentDateAction", false, null, "mine", {
    fills: { ...fills, withTime: literal(true) },
  });
  const start = Date.now();
  await instant.run!(undefined);
  const stamped = (instant.requests[0] as { data: { lastContacted: Date } }).data.lastContacted;
  expect(stamped).toBeInstanceOf(Date);
  expect(stamped.getTime()).toBeGreaterThanOrEqual(start);
  expect(stamped.getTime()).toBeLessThanOrEqual(Date.now());
});

describe("under the collections' access rules, on the collection runtime", () => {
  // The rules bind in the shared collection runtime, which the host's Worker and an export both run;
  // here it runs on PGlite with the request user as its caller, the same user the template reads.
  const PROJECT = "00000000-0000-4000-8000-000000000001";
  const ADA = { id: "ada", name: "Ada", email: "ada@example.test" };
  const BOB = { id: "bob", name: "", email: "bob@example.test" };
  const PROJECT_ACCESS: CollectionAccess = {
    ownerField: "ownerId",
    read: "owner",
    create: "authenticated",
    write: "owner",
  };
  let client: PGlite;
  let commentAccess: CollectionAccess;
  let who: User = null;
  const select = async (table: "projects" | "comments") =>
    (
      await client.query<Record<string, unknown>>(
        `select * from "${table}" order by ${table === "comments" ? '"createdAt"' : "title"}`,
      )
    ).rows;
  /** Each operation runs as `user`, with the template's request copied into this realm. */
  const as = (user: User): Operations =>
    Object.fromEntries(
      (["find", "create", "createMany", "update"] as const).map((method) => [
        method,
        (request: Record<string, unknown>) => {
          who = user;
          return runInstalledCollectionOperation(method, structuredClone(request));
        },
      ]),
    );
  const comments = (user: User) =>
    runtime("RecordComments", true, user, "mine", {
      fills: { id: expression(`() => "${PROJECT}"`) },
      database: as(user),
    });

  beforeAll(async () => {
    const filled = fillTemplate(
      (() => {
        const prepared = prepareTemplate(
          normalizeLibraryTemplateModuleV1(
            "templates/comment-collection.tsx",
            readFileSync(
              resolve(process.cwd(), "packages/catalog/src/templates/comment-collection.tsx"),
              "utf8",
            ),
          ),
          "CommentCollection",
          { templateOrigin: "library" },
        );
        if (!prepared.ok) throw new Error(JSON.stringify(prepared));
        return prepared.table;
      })(),
      { parentCollection: literal("projects") },
      { program: null, instanceKey: "comments", derivedName: "Comment" },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    commentAccess = collectionStatementFromNode(filled.declaration)!.access!;
    const optional = (kind: "string" | "date") => ({ type: { kind }, optional: true }) as const;
    const entities: EntityStatement[] = [
      {
        stmt: "entity",
        name: "projects",
        fields: { title: { type: { kind: "string" } }, ownerId: optional("string") },
        access: PROJECT_ACCESS,
      },
      {
        stmt: "entity",
        name: "comments",
        fields: {
          body: { type: { kind: "string" } },
          author: optional("string"),
          authorName: optional("string"),
          createdAt: optional("date"),
          projectId: { type: { kind: "reference", entity: "projects" } },
        },
        access: commentAccess,
      },
    ];
    const column = (kind: "uuid" | "text" | "date" | "reference", name: string) => ({
      kind,
      physicalName: name,
    });
    const schema: StandaloneCollectionSchema = {
      entities,
      tables: {
        projects: pgTable("projects", {
          id: uuid("id"),
          title: text("title"),
          ownerId: text("ownerId"),
        }),
        comments: pgTable("comments", {
          id: uuid("id"),
          body: text("body"),
          author: text("author"),
          authorName: text("authorName"),
          createdAt: timestamp("createdAt", { withTimezone: true }),
          projectId: uuid("projectId"),
        }),
      },
      collectionSchema: {
        generation: "owner-rules",
        collections: {
          projects: {
            key: "projects",
            entity: "projects",
            physicalTable: "public.projects",
            relations: {},
            fields: {
              id: column("uuid", "id"),
              title: column("text", "title"),
              ownerId: column("text", "ownerId"),
            },
            access: PROJECT_ACCESS,
          },
          comments: {
            key: "comments",
            entity: "comments",
            physicalTable: "public.comments",
            relations: {
              project: {
                target: "projects",
                sourceField: "projectId",
                targetField: "id",
                cardinality: "one",
              },
            },
            fields: {
              id: column("uuid", "id"),
              body: column("text", "body"),
              author: column("text", "author"),
              authorName: column("text", "authorName"),
              createdAt: column("date", "createdAt"),
              projectId: column("reference", "projectId"),
            },
            access: commentAccess,
          },
        },
      },
    };
    client = new PGlite();
    await client.exec(`
      create table projects (id uuid primary key, title text not null, "ownerId" text);
      create table comments (id uuid primary key, body text not null, author text, "authorName" text,
        "createdAt" timestamptz, "projectId" uuid not null references projects(id));
      insert into projects (id, title, "ownerId") values ('${PROJECT}', 'Launch', 'ada');`);
    installStandaloneCollectionDatabase(drizzle({ client }) as never, schema, {
      currentUser: () => (who === null ? null : { id: who.id, roles: [] }),
    });
  }, 60_000);
  afterAll(async () => {
    await client?.close();
  });

  test.each(["CreateRecordAction", "ImportCsvAction"])(
    "%s stamps the signed-in user under access.ownerField, and a signed-out create refuses KST_ACCESS_RULE_DENIED and writes nothing",
    async (name) => {
      await client.exec(`delete from projects where id <> '${PROJECT}'`);
      const submit = async (user: User) => {
        const result = await runtime(name, true, user, "mine", { database: as(user) });
        const row = { title: "Created", ownerId: "forged" };
        return result.run!(name === "ImportCsvAction" ? [row, { ...row, title: "Second" }] : row);
      };
      await submit(BOB);
      expect(
        (await select("projects")).filter((row) => row.id !== PROJECT).map((row) => row.ownerId),
      ).toEqual(name === "ImportCsvAction" ? ["bob", "bob"] : ["bob"]);
      await expect(submit(null)).rejects.toMatchObject({ code: "KST_ACCESS_RULE_DENIED" });
      expect(await select("projects")).toHaveLength(name === "ImportCsvAction" ? 3 : 2);
    },
  );

  test("RecordComments: a comment shows its author's name and a blank name none; a signed-out reader sees them and can't add one; another user can't edit one", async () => {
    await (await comments(ADA)).onAdd()!("Shipped");
    // A later server time, so the thread's order is defined.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await (await comments(BOB)).onAdd()!("Thanks");
    const stored = await select("comments");
    expect(stored.map(({ body, author, authorName }) => ({ body, author, authorName }))).toEqual([
      { body: "Shipped", author: "ada", authorName: "Ada" },
      { body: "Thanks", author: "bob", authorName: "" },
    ]);
    // No email reaches a public row.
    expect(JSON.stringify(stored)).not.toMatch(/@example\.test/u);

    // Signed out: comments are public, oldest first, and posting refuses under create: "authenticated".
    const reader = await comments(null);
    expect(
      ((await reader.callbacks[0]!()) as { body: string; author: string | null }[]).map(
        ({ body, author }) => ({ body, author }),
      ),
    ).toEqual([
      { body: "Shipped", author: "Ada" },
      { body: "Thanks", author: null },
    ]);
    await expect(reader.onAdd()!("Anonymous")).rejects.toMatchObject({
      code: "KST_ACCESS_RULE_DENIED",
    });
    expect(await select("comments")).toHaveLength(2);

    // write: "owner": Bob's edit of Ada's comment misses its guard; Ada edits hers, but not its name.
    const ada = stored.find((row) => row.author === "ada")!.id as string;
    const update = (user: User, data: Record<string, unknown>) =>
      as(user).update!({ collection: "comments", id: ada, data });
    await expect(update(BOB, { body: "Edited" })).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
    });
    await expect(update(null, { body: "Edited" })).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
    });
    await update(ADA, { body: "Shipped on Monday" });
    await expect(update(ADA, { authorName: "Someone else" })).rejects.toMatchObject({
      code: "KST_FIELD_ACCESS_DENIED",
    });
    expect((await select("comments")).find((row) => row.id === ada)).toMatchObject({
      body: "Shipped on Monday",
      authorName: "Ada",
    });
  });

  test("RelatedRecordList's New links the record to the page's parent over a submitted link, and a refusing create rule refuses and writes nothing", async () => {
    const OTHER = "00000000-0000-4000-8000-000000000002";
    await client.exec(
      `insert into projects (id, title, "ownerId") values ('${OTHER}', 'Other', 'ada');`,
    );
    const related = (user: User) =>
      runtime("RelatedRecordList", false, user, "mine", {
        fills: { id: expression(`() => "${PROJECT}"`) },
        database: as(user),
      });
    const before = (await select("comments")).length;
    // The form data names another project; the page's parent is written last and wins.
    await (
      await related(ADA)
    ).run!({ body: "From the project page", projectId: OTHER });
    const added = (await select("comments")).filter((row) => row.body === "From the project page");
    expect(added.map((row) => row.projectId)).toEqual([PROJECT]);
    // comments' create rule is "authenticated": a signed-out New refuses and writes nothing.
    await expect((await related(null)).run!({ body: "Anonymous" })).rejects.toMatchObject({
      code: "KST_ACCESS_RULE_DENIED",
    });
    expect(await select("comments")).toHaveLength(before + 1);
  });
});
