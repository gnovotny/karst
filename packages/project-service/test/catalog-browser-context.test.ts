/**
 * Every catalog template's generated server code passes the browser runtime's request rewrite
 * (`browserInvocationContextModule`, KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED), so a template that breaks a rule fails here without
 * a browser run. Real fills publish through the server emitter in `explicit-browser` mode.
 */
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { authoredSiteRoster } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import { type CatalogRecordV1, isCanonicalProjectModulePath } from "@karst/nf-core";
import { catalogRecordsOfModulesV1 } from "@karst/nf-transform";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import { deriveProject } from "../../authoring/src/project-derive";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish";
import { deriveApplicationProjectionV1 } from "../src/application-projection.js";
import { applicationProjectionCollectionsV1 } from "../src/application-projection-inputs.js";
import { applicationBatchFactsV1 } from "../src/application-write.js";
import { LIBRARY_BLUEPRINT_RECORDS } from "../src/blueprints.gen.js";
import { changedModulesV1 } from "../src/catalog-record-writes.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { expandApplicationRecipesV1, recipeFactsV1 } from "../src/recipe-expansion.js";
import { LIBRARY_RECIPE_RECORDS } from "@karst/authoring-surface/recipes";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";

type Files = readonly { readonly path: string; readonly source: string }[];

const snapshot: ProjectSnapshotV3 = {
  revision: 3,
  accepted: {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
  },
  head: {
    sessionId: "browser-context",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${"c".repeat(32)}`,
  },
  derivationContextId: `dc1_b3:${"d".repeat(32)}`,
};
const BASE: Files = [
  // Home is the page at `/` of App's Router table; fills that add pages join the table.
  {
    path: "src/app.tsx",
    source:
      'import { createRouter } from "@solidjs/router";\n' +
      "function Home() { return <main>BLANK</main>; }\n" +
      'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
      "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
  },
  {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  ownerId: { type: "text" },
  value: { type: "number" },
  photo: { type: "blob" },
  createdAt: { type: "date" },
});
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  project: { type: "relationship", collection: "projects" },
});
export const Comments = collection("comments", {
  body: { type: "text", required: true },
  authorName: { type: "text" },
  ownerId: { type: "text" },
  createdAt: { type: "date" },
  project: { type: "relationship", collection: "projects" },
});
`,
  },
];

// The project's record store: the project caller stores the records its fills name.
const RECORDS = new Map<string, CatalogRecordV1>();
const catalogRecords = (digest: string) => RECORDS.get(digest);
const normalize = (files: Files) =>
  normalizeProjectSourcesForDerive(
    files.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      catalogRecords,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );

const fillers: { close(): Promise<void> }[] = [];
afterAll(() => Promise.all(fillers.map((filler) => filler.close())));

/** A template filler whose accepted basis is `files`. */
function fillerOn(files: Files) {
  const norm = normalize(files);
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    currentSnapshot: () => snapshot,
    normalize,
    acceptedNormProject: async () => ({ kind: "available", project: await norm }),
    history: {
      readCatalogRecords: async (digests: readonly string[]) =>
        new Map(
          digests.flatMap((digest) =>
            RECORDS.has(digest) ? [[digest, RECORDS.get(digest)!]] : [],
          ),
        ),
      readHistoryPage: async () => {
        throw new Error("No earlier history");
      },
      loadAcceptedRevision: async () => ({
        kind: "loaded",
        material: {
          source: {
            files: files.map((file) => ({
              path: file.path,
              bytes: new TextEncoder().encode(file.source),
            })),
          },
        },
      }),
    } as never,
  });
  fillers.push(filler);
  return filler;
}
const baseFiller = fillerOn(BASE);

/** The files of an applied fill; its records join the store a later derive reads. */
function appliedFiles(result: { readonly kind: string }): Files {
  expect(result.kind, JSON.stringify(result)).toBe("applied");
  const applied = result as unknown as {
    files: Files;
    executed: Parameters<typeof changedModulesV1>[0] extends infer O ? { outcome: O } : never;
  };
  for (const [digest, record] of catalogRecordsOfModulesV1(
    changedModulesV1(applied.executed.outcome),
  ))
    RECORDS.set(digest, record);
  return applied.files;
}

/** `files` as the browser host publishes them. A rule the code breaks rejects with KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED. */
async function expectBrowserPublication(files: Files): Promise<void> {
  const project = await deriveProject(
    files.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      routing: undefined,
      artifactPins: { programId: "browser-context", activationId: "browser-context" },
      catalogRecords,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );
  const carrier = project.files.find((file) => file.path === "src/app.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "browser-context",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      contextMode: "explicit-browser",
      publication: { versionId: "browser-context", carrierPath: carrier.path },
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: "src/app.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      }),
      ...(project.serverOperations === undefined
        ? {}
        : { serverOperations: project.serverOperations }),
    },
  });
  // The rewrite ran over server code. Every rewritten module imports the capture, even with no
  // functions, so this counts the call each rewritten function opens with.
  expect(
    Object.values(artifact.serverModules ?? {}).filter((source) =>
      source.includes("__karstCaptureInvocation()"),
    ),
  ).not.toEqual([]);
}

/** The application projection of `files`, which area and recipe entries plan against. */
async function projectionOf(files: Files, filler: ReturnType<typeof fillerOn>) {
  const norm = await normalize(files);
  const session = await filler.catalog({ kind: "project", snapshot });
  if ("kind" in session) throw new Error(JSON.stringify(session));
  const owned = session.ownedDeclarations(),
    listed = session.instances({ kind: "list" }),
    assemblies = session.instances({ kind: "assembly-list" });
  if (owned.kind !== "owned" || listed.kind !== "listed" || assemblies.kind !== "assemblies")
    throw new Error("catalog lists refused");
  const roster = authoredSiteRoster({
    revision: 1,
    head: snapshot.head,
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const facts = createSourceFactsV1({
    roster,
    sourceComments: norm.files.flatMap((file) =>
      file.sourceComments === undefined ? [] : [file.sourceComments],
    ),
    norm,
  });
  const projection = deriveApplicationProjectionV1({
    facts,
    norm,
    collections: applicationProjectionCollectionsV1(norm),
    catalog: {
      owned: owned.declarations,
      instances: listed.instances,
      assemblies: assemblies.assemblies,
    },
  });
  return { norm, projection, instances: listed.instances };
}

/** One `recipe.expand` applied on `files`, as the application write's coordinator does it. */
async function expandedRecipe(
  files: Files,
  filler: ReturnType<typeof fillerOn>,
  recipe: string,
  params: (instances: Awaited<ReturnType<typeof projectionOf>>["instances"]) => object,
): Promise<Files> {
  const { norm, projection, instances } = await projectionOf(files, filler);
  const expanded = expandApplicationRecipesV1(
    [{ kind: "recipe.expand", recipe, params: params(instances) } as never],
    recipeFactsV1(projection, norm, undefined, "src/app.tsx"),
  );
  if (expanded.kind !== "expanded") throw new Error(JSON.stringify(expanded));
  return appliedFiles(
    await filler.applyBatch(
      {
        kind: "project",
        snapshot,
        batch: { entries: expanded.entries, facts: applicationBatchFactsV1(projection) } as never,
      },
      norm,
    ),
  );
}

const literal = (value: unknown) => ({ kind: "literal", value });
const field = (name: string) => ({ kind: "field-path", path: [name] });
const scope = (name: string) => ({ kind: "scope-binding", name });
const child = (name: string, fills: object) => ({
  kind: "child-template",
  template: { library: name },
  fills,
});
const children = (...items: readonly (readonly [string, object])[]) => ({
  kind: "child-list",
  items: items.map(([name, fills]) => ({ template: { library: name }, fills })),
});
const inApp = {
  kind: "jsx",
  path: "src/app.tsx",
  parent: { kind: "component", path: "src/app.tsx", name: "Home" },
  placement: { kind: "last" },
};
const projects = literal("projects");
const OWNER = { ownerField: field("ownerId") };
const LIST = {
  titleField: field("title"),
  detailField: field("status"),
  sortDescending: literal(false),
  presentation: literal("table"),
};
const COLUMNS = literal([{ key: "title", header: "Title" }]);
const ROW = { rowId: scope("rowId") };
const IMAGE = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";

/** One template fill, placed in Home unless it names a placement. */
type TemplateFill = readonly [template: string, fills: object, placement?: object];
/** Fills that together reach every template with server code, with their optional server slots. */
const TEMPLATE_FILLS: readonly TemplateFill[] = [
  ["ExportCsvAction", { collection: projects, columns: COLUMNS, ...OWNER }],
  [
    "AggregateCard",
    {
      collection: projects,
      aggregate: literal("sum"),
      valueField: field("value"),
      label: literal("Total"),
      ...OWNER,
    },
  ],
  [
    "CollectionChart",
    {
      collection: projects,
      groupField: field("status"),
      valueField: field("value"),
      aggregate: literal("sum"),
      kind: literal("bar"),
      label: literal("By status"),
      ...OWNER,
    },
  ],
  ["CountCard", { collection: projects, label: literal("Count"), ...OWNER }],
  [
    "RecordKanban",
    {
      collection: projects,
      statusField: field("status"),
      titleField: field("title"),
      cardFields: literal([{ key: "ownerId", header: "Owner" }]),
      cardActions: children(["RemoveRecordAction", ROW]),
    },
  ],
  [
    "RecordCalendar",
    { collection: projects, dateField: field("createdAt"), titleField: field("title") },
  ],
  [
    "DataSource",
    {
      collection: projects,
      searchField: field("title"),
      sortField: field("title"),
      views: children([
        "RowsTable",
        { rows: scope("rows"), titleField: field("title"), detailField: field("status") },
      ]),
      ...OWNER,
    },
  ],
  ["InviteMember", {}],
  ["UserMenu", {}],
  [
    "RecordList",
    {
      collection: projects,
      ...LIST,
      searchField: field("title"),
      sortField: field("title"),
      ...OWNER,
      toolbarActions: children(["CreateRecordAction", {}], ["ImportCsvAction", OWNER]),
      rowButtons: children([
        "SetCurrentDateAction",
        { field: field("createdAt"), label: literal("Reviewed today"), ...ROW },
      ]),
      rowActions: children(
        ["EditRecordAction", ROW],
        ["RemoveRecordAction", ROW],
        ["SetFieldAction", { field: field("status"), value: literal("archived"), ...ROW }],
        ["ChangeFieldAction", { field: field("status"), ...ROW }],
        ["AssignToMeAction", { field: field("ownerId"), label: literal("Mine"), ...ROW }],
        ["UploadFileAction", { field: field("photo"), accept: literal(IMAGE), ...ROW }],
        [
          "CreateLinkedRecordAction",
          {
            relatedCollection: literal("tasks"),
            parentField: field("projectId"),
            totalField: field("value"),
            fields: literal([{ name: "label", label: "Label", input: "text", required: true }]),
            ...ROW,
          },
        ],
      ),
      bulkAction: child("BulkRemoveAction", { selectedIds: scope("selectedIds") }),
    },
  ],
  [
    "RecordList",
    {
      collection: projects,
      ...LIST,
      bulkAction: child("BulkSetFieldAction", {
        selectedIds: scope("selectedIds"),
        field: field("status"),
        value: literal("archived"),
      }),
    },
  ],
  [
    "Selection",
    {
      collection: projects,
      list: child("RecordList", LIST),
      detail: child("RecordDetail", {
        id: scope("selectedId"),
        sections: children(
          [
            "RelatedRecordList",
            {
              relatedCollection: literal("tasks"),
              parentField: field("projectId"),
              columns: literal([{ key: "label", header: "Task" }]),
              id: scope("id"),
            },
          ],
          ["InlineEditField", { field: field("title"), id: scope("id"), record: scope("record") }],
          [
            "RecordComments",
            {
              relatedCollection: literal("comments"),
              parentField: field("projectId"),
              bodyField: field("body"),
              authorNameField: field("authorName"),
              createdAtField: field("createdAt"),
              id: scope("id"),
              ...OWNER,
            },
          ],
        ),
      }),
    },
  ],
  [
    "DashboardPage",
    {
      collection: projects,
      counts: literal([
        { label: "Active", where: { status: { equals: "active" } } },
        { label: "All projects" },
      ]),
    },
    // A page template takes only a route placement.
    { kind: "route", path: "src/dashboard.tsx", routePath: "/dashboard" },
  ],
  [
    // A slug record page reads the collection's id and slug field on the server.
    "RecordPage",
    {
      collection: projects,
      slugField: field("title"),
      detail: child("RecordDetail", { id: scope("id") }),
    },
    { kind: "route", path: "src/project.tsx", routePath: "/projects/:title" },
  ],
  [
    "FieldFilter",
    {
      collection: literal("tasks"),
      relationship: literal(true),
      relationshipField: field("projectId"),
      // Its content binds the bar's filters (a RecordList owns its own bar).
      content: child("DataSource", {
        views: children([
          "RowsTable",
          { rows: scope("rows"), titleField: field("label"), detailField: field("projectId") },
        ]),
      }),
    },
  ],
];
const USE_SERVER = '"use server"';
const templateSource = (module: string) => new URL(`../../catalog/src/${module}`, import.meta.url);
const CRUD = {
  collection: "issues",
  titleField: "title",
  fields: [
    { name: "title", type: "text" },
    { name: "description", type: "text" },
  ],
};
const BLUEPRINTS: Readonly<Record<string, object>> = {
  CRUD: { blueprint: "CRUD", params: CRUD },
  MasterDetail: {
    blueprint: "MasterDetail",
    params: { collection: "projects", titleField: "title", detailField: "status" },
    placements: { main: inApp },
  },
  Dashboard: {
    blueprint: "Dashboard",
    params: {
      collection: "projects",
      titleField: "title",
      counts: [{ label: "Active", where: { status: { equals: "active" } } }],
      chartField: "status",
    },
  },
  RecordPages: {
    blueprint: "RecordPages",
    params: { collection: "projects", titleField: "title", detailField: "status" },
  },
};

describe("catalog server code in the browser rewrite", () => {
  it.each(TEMPLATE_FILLS)("publishes a filled %s", async (template, fills, placement = inApp) => {
    await expectBrowserPublication(
      appliedFiles(
        await baseFiller.applySet({
          kind: "project",
          snapshot,
          fills: [{ template: { library: template }, fills, placement }] as never,
        }),
      ),
    );
  });

  it.each(LIBRARY_BLUEPRINT_RECORDS.map((record) => record.name))(
    "publishes the %s blueprint",
    async (name) => {
      await expectBrowserPublication(
        appliedFiles(
          await baseFiller.applySet({
            kind: "project",
            snapshot,
            fills: [BLUEPRINTS[name]] as never,
          }),
        ),
      );
    },
  );

  it("publishes the TaskArea recipe", async () => {
    await expectBrowserPublication(
      await expandedRecipe(BASE, fillerOn(BASE), "TaskArea", () => ({})),
    );
  });

  it("publishes the LinkedRecords recipe", async () => {
    await expectBrowserPublication(
      await expandedRecipe(BASE, fillerOn(BASE), "LinkedRecords", () => ({
        area: "deals",
        collection: "deals",
        fields: [{ name: "title", type: "text", required: true }],
        titleField: "title",
        target: "projects",
        relation: "customer",
      })),
    );
  });

  it("publishes the Comments recipe on TaskArea's record page", async () => {
    const tasks = await expandedRecipe(BASE, fillerOn(BASE), "TaskArea", () => ({}));
    await expectBrowserPublication(
      await expandedRecipe(tasks, fillerOn(tasks), "Comments", (instances) => ({
        host: "task",
        hostDetail: instances.find((row) => row.item === "library:RecordPage")!.id,
      })),
    );
  });

  it("publishes the ManyToMany recipe, its list on TaskArea's record page", async () => {
    const tasks = await expandedRecipe(BASE, fillerOn(BASE), "TaskArea", () => ({}));
    await expectBrowserPublication(
      await expandedRecipe(tasks, fillerOn(tasks), "ManyToMany", () => ({
        // TaskArea's collection is task; tasks is BASE's plain collection.
        collection: "taskWatchers",
        left: "task",
        right: "projects",
        fields: [{ name: "note", type: "text" }],
        titleField: "note",
      })),
    );
  });

  it("has a case for every template with server code, blueprint and recipe", () => {
    const named = JSON.stringify(TEMPLATE_FILLS);
    const missing = libraryTemplateRecords()
      .filter((record) => readFileSync(templateSource(record.module), "utf8").includes(USE_SERVER))
      .map((record) => record.export)
      .filter((name) => !named.includes(`"${name}"`))
      .sort();
    expect(missing).toEqual([]);
    expect(Object.keys(BLUEPRINTS).sort()).toEqual(
      LIBRARY_BLUEPRINT_RECORDS.map((record) => record.name).sort(),
    );
    expect(LIBRARY_RECIPE_RECORDS.map((record) => record.name).sort()).toEqual([
      "Comments",
      "LinkedRecords",
      "ManyToMany",
      "TaskArea",
    ]);
  });
});
