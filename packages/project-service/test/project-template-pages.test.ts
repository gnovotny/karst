import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { describe, expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { pluralLabel } from "@karst/catalog/readable-label";
import {
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { normalizeProjectModules } from "@karst/nf-transform";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import {
  FIXTURE_CATALOG_RECORDS,
  readFixtureCatalogRecords,
  registeringFillRecords,
} from "./catalog-record-fixture.js";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { nativeRecordRoutesOfProjectV1 } from "../../authoring/src/native-router-tree";
import { prepareUiPlacementV1 } from "../../authoring/src/ui-placement-projection";
import {
  createProgramTemplateFillerV1,
  createProjectTemplateFillerV1,
  type ProgramTemplateFillPortsV1,
  type ProgramTemplateFillSetAppliedV1,
  type ProgramTemplateFillV1,
} from "../src/program-template-fill.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { LIBRARY_BLUEPRINT_RECORDS, type LibraryBlueprintRecordV1 } from "../src/blueprints.gen.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";

const accepted = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
};
const snapshot = {
  revision: 3,
  accepted,
  head: { seq: 1, digest: `b3:${"a".repeat(32)}` },
  derivationContextId: `dc1_b3:${"a".repeat(32)}`,
} as unknown as ProjectSnapshotV3;
const files = [
  {
    path: "src/app.tsx",
    source:
      'import { createRouter } from "@solidjs/router";\n' +
      "function Landing() { return <main><h1>Landing</h1></main>; }\n" +
      'const Router = createRouter({ routes: [{ path: "/", component: Landing }] });\n' +
      "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
  },
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true } });\n',
  },
];
/** A template fill's outcome; a blueprint create's names an assembly instead. */
function templateFill<Outcome extends object>(
  fill: Outcome,
): Exclude<Outcome, { readonly assembly: unknown }> {
  if ("assembly" in fill) throw new Error(JSON.stringify(fill));
  return fill as Exclude<Outcome, { readonly assembly: unknown }>;
}
const normalize = (source: readonly { path: string; source: string }[]) =>
  normalizeProjectSourcesForDerive(
    source.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );
function fixture(
  sources: readonly { path: string; source: string }[] = files,
  blueprints?: readonly LibraryBlueprintRecordV1[],
) {
  const acceptedNorm = normalize(sources);
  // The filler plans text; a host stores the records it names, which a test's parse resolves.
  return registeringFillRecords(
    createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        ...(blueprints === undefined ? {} : { blueprints }),
      },
      currentSnapshot: () => snapshot,
      normalize,
      acceptedNormProject: async () => ({ kind: "available", project: await acceptedNorm }),
      history: {
        readCatalogRecords: readFixtureCatalogRecords,
        readHistoryPage: () => Promise.reject(new Error("no accepted history")),
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            material: {
              source: {
                files: sources.map((file) => ({
                  path: file.path,
                  bytes: new TextEncoder().encode(file.source),
                })),
              },
            },
          }) as never,
      },
    }),
  );
}
const list = {
  kind: "child-template" as const,
  template: { library: "RecordList" },
  fills: {
    titleField: { kind: "field-path" as const, path: ["title"] },
    detailField: { kind: "field-path" as const, path: ["title"] },
    sortDescending: { kind: "literal" as const, value: false },
    presentation: { kind: "literal" as const, value: "table" },
  },
};

describe("project page template routes", () => {
  it("composes list and record pages while retaining the starter landing", async () => {
    const filler = fixture();
    try {
      const listed = await filler.list({ kind: "project", snapshot });
      expect(listed).toMatchObject({
        kind: "listed",
        templates: expect.arrayContaining([
          expect.objectContaining({
            template: { library: "CollectionPage" },
            page: { kind: "collection" },
          }),
          expect.objectContaining({
            template: { library: "RecordPage" },
            page: { kind: "record" },
          }),
        ]),
      });
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            fills: { collection: { kind: "literal", value: "projects" }, list },
            placement: { kind: "route", path: "src/ProjectList.tsx" },
          },
          {
            template: { library: "RecordPage" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: { id: { kind: "scope-binding", name: "id" } },
              },
            },
            placement: { kind: "route", path: "src/ProjectRecord.tsx" },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      expect(result.fills[0]!.covered, JSON.stringify(result.fills)).toBe(true);
      // RecordDetail's listPath is bound to RecordPage's listPath by default; like id, the
      // opaque scope binding needs a checker verdict this fixture does not give.
      expect(result.fills[1]!).toMatchObject({
        covered: false,
        uncovered: [{ slot: "detail/id" }, { slot: "detail/listPath" }],
      });
      const app = result.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(app).toContain("Landing");
      expect(app).toContain('path: "/"');
      expect(app).toContain('path: "/projects"');
      expect(app).toMatch(
        /\{ path: "\/projects\/:id", component: \w+, info: \{ record: "projects" \} \}/u,
      );
      expect(app).toMatch(
        /\{ path: "\/projects", component: \w+, info: \{ list: "projects" \} \}/u,
      );
      const record = result.files.find((file) => file.path === "src/ProjectRecord.tsx")!.source;
      expect(record).toContain("useParams");
      expect(record).toContain('const param = "id";');
      // An :id page reads no slug: the fold leaves the slug read out.
      expect(record).toContain("const id: () => string | undefined = () => params[param];");
      for (const gone of ["recordSlug", "bySlug", "shown", "resolved"])
        expect(record).not.toContain(gone);
      expect(result.files.map((file) => file.source).join("\n")).not.toMatch(/\bhole\s*(?:<|\()/u);
      // No navigation links the list page, so an AppShell over every route does, untitled: its
      // AppNav shows the app's name.
      expect(app).toContain("createRouter({ routes: [{ component: AppShell, children: [");
      const shell = result.files.find((file) => file.path === "src/app-shell.tsx")!.source;
      expect(shell).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Projects", href: "/projects" }]}',
      );
      expect(shell).not.toMatch(/\btitle=/u);
      expect(result.fills[0]).toMatchObject({ link: "added" });
      expect((await normalize(result.files)).files).toHaveLength(5);
    } finally {
      await filler.close();
    }
  });
  it("heads the list page and RecordDetail's list link with the collection's plural label", async () => {
    const filler = fixture([
      files[0]!,
      {
        path: "src/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text", required: true } });\n',
      },
    ]);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            fills: { collection: { kind: "literal", value: "task" }, list },
            placement: { kind: "route", path: "src/TaskList.tsx" },
          },
          {
            template: { library: "RecordPage" },
            fills: {
              collection: { kind: "literal", value: "task" },
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: { id: { kind: "scope-binding", name: "id" } },
              },
            },
            placement: { kind: "route", path: "src/TaskRecord.tsx" },
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const page = (path: string) => result.files.find((file) => file.path === path)!.source;
      const listPage = page("src/TaskList.tsx");
      expect(listPage).toMatch(/import \{[^}]*\bpluralLabel\b[^}]*\} from "karst\/catalog"/u);
      expect(listPage).toContain('const collection = "task"');
      expect(listPage).toContain("{pluralLabel(collection)}");
      expect(listPage).not.toContain("readableLabel(collection)");
      // The list page is titled by its heading's text.
      expect(listPage.match(/<Title>/gu)).toEqual(["<Title>"]);
      expect(listPage).toMatch(/<Title>\s*\{pageTitle\(pluralLabel\(collection\)\)\}\s*<\/Title>/u);
      expect(listPage).toContain('import { Title } from "@solidjs/meta";');
      expect(listPage).toMatch(/import \{[^}]*\bpageTitle\b[^}]*\} from "karst\/catalog"/u);
      // The record page's link label and title are RecordDetailView's, from its collection attribute.
      const recordPage = page("src/TaskRecord.tsx");
      expect(recordPage).toContain('<RecordDetailView collection="task"');
      expect(recordPage).toMatch(/ listPath=\{props\.listPath\}/u);
      expect(recordPage).not.toContain("readableLabel(collection)");
      expect(recordPage).not.toMatch(/<Title>|pageTitle/u);
      expect(pluralLabel("task")).toBe("Tasks");
    } finally {
      await filler.close();
    }
  });
  it("marks list routes with info.list, which the published list lookup resolves wherever the route table puts the list", async () => {
    const recordPage = (path: string, routePath?: string) => ({
      template: { library: "RecordPage" },
      fills: {
        collection: { kind: "literal" as const, value: "projects" },
        detail: {
          kind: "child-template" as const,
          template: { library: "RecordDetail" },
          fills: { id: { kind: "scope-binding" as const, name: "id" } },
        },
      },
      placement: {
        kind: "route" as const,
        path,
        ...(routePath === undefined ? {} : { routePath }),
      },
    });
    const listPage = (path: string, routePath?: string) => ({
      template: { library: "CollectionPage" },
      fills: { collection: { kind: "literal" as const, value: "projects" }, list },
      placement: {
        kind: "route" as const,
        path,
        ...(routePath === undefined ? {} : { routePath }),
      },
    });
    const place = async (
      sources: readonly { path: string; source: string }[],
      fills: readonly unknown[],
    ) => {
      const filler = fixture(sources);
      try {
        const result = await filler.applySet({ kind: "project", snapshot, fills: fills as never });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return result.files.map(({ path, source }) => ({ path, source }));
      } finally {
        await filler.close();
      }
    };
    /** What `listHref("projects")` answers for these sources: the lookup the runtime publishes from the native route rows. */
    const listHref = async (sources: readonly { path: string; source: string }[]) =>
      nativeRecordRoutesOfProjectV1(await normalize(sources), undefined).lists.get(
        "projects",
      )?.[0] ?? null;
    // Derived routes: /projects and /projects/:id. The record route stores no copy of the list path.
    const derived = await place(files, [listPage("src/List.tsx"), recordPage("src/Record.tsx")]);
    expect(derived.find((file) => file.path === "src/app.tsx")!.source).toMatch(
      /\{ path: "\/projects\/:id", component: \w+, info: \{ record: "projects" \} \}/u,
    );
    expect(await listHref(derived)).toBe("/projects");
    // A taken /projects numbers the list /projects-2 while the record page stays /projects/:id.
    const taken = [
      {
        path: "src/app.tsx",
        source:
          'import { createRouter } from "@solidjs/router";\nfunction Landing() { return <h1>Landing</h1>; }\n' +
          'const Router = createRouter({ routes: [{ path: "/projects", component: Landing }] });\n' +
          "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
      },
      files[1]!,
    ];
    expect(
      await listHref(await place(taken, [listPage("src/List.tsx"), recordPage("src/Record.tsx")])),
    ).toBe("/projects-2");
    // Explicit route paths: the list at /all-projects, a record page at /review/:id.
    expect(
      await listHref(
        await place(files, [
          listPage("src/List.tsx", "/all-projects"),
          recordPage("src/Review.tsx", "/review/:id"),
        ]),
      ),
    ).toBe("/all-projects");
    // A record page placed before its list page links to it once the list exists.
    const recordFirst = await place(files, [recordPage("src/Record.tsx")]);
    expect(await listHref(recordFirst)).toBeNull();
    const listLater = await place(recordFirst, [listPage("src/List.tsx")]);
    expect(await listHref(listLater)).toBe("/projects");
    // Editing the list route's path moves the link; deleting the route removes it.
    const app = listLater.find((file) => file.path === "src/app.tsx")!;
    const edited = (source: string) =>
      listLater.map((file) => (file === app ? { ...file, source } : file));
    const moved = app.source.replace(
      'path: "/projects", component:',
      'path: "/recipes", component:',
    );
    expect(moved).not.toBe(app.source);
    expect(await listHref(edited(moved))).toBe("/recipes");
    expect(
      await listHref(edited(app.source.replace(', info: { list: "projects" }', ""))),
    ).toBeNull();
  });

  it("numbers derived URLs and refuses an explicit duplicate without returning partial source", async () => {
    const filler = fixture();
    try {
      const page = {
        template: { library: "CollectionPage" },
        fills: { collection: { kind: "literal" as const, value: "projects" }, list },
      };
      const fills = [
        { ...page, placement: { kind: "route" as const, path: "src/First.tsx" } },
        { ...page, placement: { kind: "route" as const, path: "src/Second.tsx" } },
      ];
      const result = await filler.applySet({ kind: "project", snapshot, fills });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind === "applied")
        expect(result.files.find((file) => file.path === "src/app.tsx")?.source).toContain(
          'path: "/projects-2"',
        );
      const refused = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          fills[0]!,
          { ...fills[1]!, placement: { ...fills[1]!.placement, routePath: "/projects" } },
        ],
      });
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_OPERATION_INAPPLICABLE",
            repair: { params: { reason: "placement" } },
          },
        ],
      });
      expect(refused).not.toHaveProperty("files");
    } finally {
      await filler.close();
    }
  });
  it("refuses page placement outside a project route", async () => {
    const filler = fixture();
    try {
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "CollectionPage" },
              fills: { collection: { kind: "literal", value: "projects" }, list },
              placement: { kind: "module", path: "src/Page.tsx" },
            },
          ],
        }),
      ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
    } finally {
      await filler.close();
    }
  });
});

describe("route params", () => {
  const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
  const scope = (name: string) => ({ kind: "scope-binding" as const, name });
  const tasks = [
    { path: "src/app.tsx", source: files[0]!.source },
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true } });
export const Tasks = collection("tasks", { title: { type: "text", required: true }, project: { type: "relationship", collection: "projects", required: true } });
`,
    },
  ];
  const recordPage = (routePath?: string): ProgramTemplateFillV1 => ({
    template: { library: "RecordPage" },
    fills: {
      collection: literal("projects"),
      detail: {
        kind: "child-template",
        template: { library: "RecordDetail" },
        fills: { id: scope("id") },
      },
    },
    placement: {
      kind: "route",
      path: "src/ProjectRecord.tsx",
      ...(routePath === undefined ? {} : { routePath }),
    },
  });
  const routeParam = (
    name: string,
    placement: ProgramTemplateFillV1["placement"],
  ): ProgramTemplateFillV1 => ({
    template: { library: "RouteParam" },
    placement,
    fills: {
      name: literal(name),
      content: {
        kind: "child-list",
        items: [
          {
            template: { library: "RecordDetail" },
            fills: {
              collection: literal("projects"),
              id: scope("id"),
              sections: {
                kind: "child-list",
                items: [
                  {
                    template: { library: "RelatedRecordList" },
                    fills: {
                      relatedCollection: literal("tasks"),
                      parentField: { kind: "field-path", path: ["projectId"] },
                      id: scope("id"),
                    },
                  },
                ],
              },
            },
          },
        ],
      },
    },
  });

  it("refuses a record page whose explicit path has no :id with KST_RECORD_PAGE_PATH_WITHOUT_ID", async () => {
    const filler = fixture(tasks);
    try {
      for (const routePath of ["/deals/:dealId", "/deals", "/deals/:id?"]) {
        expect(
          await filler.applySet({ kind: "project", snapshot, fills: [recordPage(routePath)] }),
        ).toMatchObject({
          kind: "refused",
          fill: 0,
          diagnostics: [
            {
              code: "KST_RECORD_PAGE_PATH_WITHOUT_ID",
              fault: "user",
              repair: { id: "add-record-path-id", params: { routePath } },
            },
          ],
        });
      }
      const explicit = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [recordPage("/deals/:id")],
      });
      expect(explicit.kind, JSON.stringify(explicit)).toBe("applied");
    } finally {
      await filler.close();
    }
  });

  it("places a RecordPage with slugField at /<collection>/:<field> with info.record and the slug read, and refuses an explicit path without that parameter", async () => {
    const slugged = [
      tasks[0]!,
      {
        path: "src/schema.ts",
        source: `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true }, slug: { type: "text", required: true, unique: true } });
`,
      },
    ];
    const bySlug = (routePath?: string): ProgramTemplateFillV1 => {
      const page = recordPage(routePath);
      return {
        ...page,
        fills: { ...page.fills, slugField: { kind: "field-path", path: ["slug"] } },
      };
    };
    const filler = fixture(slugged);
    try {
      const derived = await filler.applySet({ kind: "project", snapshot, fills: [bySlug()] });
      expect(derived.kind, JSON.stringify(derived)).toBe("applied");
      if (derived.kind !== "applied") return;
      const app = derived.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(app).toMatch(
        /\{ path: "\/projects\/:slug", component: \w+, info: \{ record: "projects" \} \}/u,
      );
      const page = derived.files.find((file) => file.path === "src/ProjectRecord.tsx")!.source;
      expect(page).toContain('const param = "slug";');
      expect(page).toContain("recordSlug(text) === value");
      expect(page).toContain('const field = "slug" as string;');
      expect(page).toContain("select: { id: true, [field]: true }");
      expect(page).toContain("let shown");
      for (const routePath of ["/projects/:id", "/projects"]) {
        expect(
          await filler.applySet({ kind: "project", snapshot, fills: [bySlug(routePath)] }),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_RECORD_PAGE_PATH_WITHOUT_ID",
              message: `A record page's URL must have the parameter :slug; ${routePath} has none. End the path with /:slug`,
              repair: { id: "add-record-path-id", params: { routePath, param: "slug" } },
            },
          ],
        });
      }
    } finally {
      await filler.close();
    }
  });

  it("places a record page under a parameterised path without info.record", async () => {
    const filler = fixture(tasks);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [recordPage("/orgs/:org/projects/:id")],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      const app = result.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(app).toMatch(/\{ path: "\/orgs\/:org\/projects\/:id", component: \w+ \}/u);
      expect(app).not.toContain("info");
    } finally {
      await filler.close();
    }
  });

  it("moves a record route's info.record with a RecordPage collection update, and adds none to a route without one", async () => {
    const update = async (routePath?: string) => {
      const seed = fixture(tasks);
      let admitted: readonly { readonly path: string; readonly source: string }[];
      try {
        const created = await seed.applySet({
          kind: "project",
          snapshot,
          fills: [recordPage(routePath)],
        });
        if (created.kind !== "applied") throw new Error(JSON.stringify(created));
        admitted = created.files;
      } finally {
        await seed.close();
      }
      const filler = fixture(admitted);
      try {
        const catalog = await filler.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const listed = catalog.instances({ kind: "list" });
        if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
        const id = listed.instances.find((instance) => instance.item === "library:RecordPage")!.id;
        const updated = await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: {
            kind: "update",
            id,
            fills: {
              collection: literal("tasks"),
              detail: {
                kind: "child-template",
                key: "c:new1",
                template: { library: "RecordDetail" },
                fills: { id: scope("id") },
              },
            },
          },
        });
        if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
        return updated.files.find((file) => file.path === "src/app.tsx")!.source;
      } finally {
        await filler.close();
      }
    };
    expect(await update()).toMatch(
      /\{ path: "\/projects\/:id", component: \w+, info: \{ record: "tasks" \} \}/u,
    );
    expect(await update("/orgs/:org/projects/:id")).not.toContain("info");
  });

  it("moves a list route's info.list with a CollectionPage collection update", async () => {
    const seed = fixture(tasks);
    let admitted: readonly { readonly path: string; readonly source: string }[];
    try {
      const created = await seed.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            fills: { collection: literal("projects"), list },
            placement: { kind: "route", path: "src/List.tsx" },
          },
        ],
      });
      if (created.kind !== "applied") throw new Error(JSON.stringify(created));
      admitted = created.files;
    } finally {
      await seed.close();
    }
    expect(admitted.find((file) => file.path === "src/app.tsx")!.source).toMatch(
      /\{ path: "\/projects", component: \w+, info: \{ list: "projects" \} \}/u,
    );
    const filler = fixture(admitted);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const id = listed.instances.find(
        (instance) => instance.item === "library:CollectionPage",
      )!.id;
      const updated = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: {
          kind: "update",
          id,
          fills: { collection: literal("tasks"), list: { ...list, key: "c:new1" } },
        },
      });
      if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
      const app = updated.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(app).toMatch(/\{ path: "\/projects", component: \w+, info: \{ list: "tasks" \} \}/u);
      expect(
        nativeRecordRoutesOfProjectV1(await normalize(updated.files), undefined).lists.get("tasks"),
      ).toEqual(["/projects"]);
    } finally {
      await filler.close();
    }
  });

  it("keeps a collection's declaration order when an update of its catalog instance refills it", async () => {
    const seed = fixture();
    let admitted: readonly { readonly path: string; readonly source: string }[];
    try {
      const created = await seed.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            blueprint: "CRUD",
            params: {
              collection: "recipe",
              titleField: "name",
              fields: [
                { name: "name", type: "text", required: true },
                { name: "prepMinutes", type: "number" },
                { name: "instructions", type: "text" },
              ],
            },
          } as never,
        ],
      });
      if (created.kind !== "applied") throw new Error(JSON.stringify(created));
      admitted = created.files;
    } finally {
      await seed.close();
    }
    // The blueprint's collection goes to `src/server/` by default.
    expect(admitted.find((file) => file.source.includes('collection("recipe"'))?.path).toBe(
      "src/server/recipe.ts",
    );
    const order = (sources: readonly { readonly path: string; readonly source: string }[]) => {
      const module = sources.find((file) => file.source.includes('collection("recipe"'))!.source;
      return ["name", "prepMinutes", "instructions"].map((field) => module.indexOf(`${field}: {`));
    };
    expect(order(admitted)).toEqual([...order(admitted)].sort((a, b) => a - b));
    const filler = fixture(admitted);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const id = listed.instances.find((instance) => instance.item === "library:Collection")!.id;
      // A part edit of the collection: its recorded fields are sorted, its source is not. The title
      // and the name are the assembly's parameters, which the pages also read, so the edit is an override (KST_ASSEMBLY_SHARED_PARAM_SLOT).
      expect(
        await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "update", id, fills: { title: literal("instructions") } },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
            repair: {
              id: "update-assembly-params",
              params: { params: ["titleField"], slots: ["root/title"], override: true },
            },
          },
        ],
      });
      const updated = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "update", id, fills: { title: literal("instructions") }, override: true },
      });
      if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
      const positions = order(updated.files);
      expect(positions.every((at) => at > 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(
        updated.files.find((file) => file.source.includes('collection("recipe"'))!.source,
      ).toContain('title: "instructions"');
      // A rename orders by the declaration under the current name, and is then refused as a
      // non-additive collection change, never as a divergence.
      expect(
        await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "update", id, fills: { name: literal("dish") }, override: true },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
            repair: { params: { reason: "additions-only" } },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });

  it("refuses a CRUD assembly update that reorders its recorded fields with KST_BLUEPRINT_PARAM_INVALID order", async () => {
    const fields = [
      { name: "name", type: "text", required: true },
      { name: "prepMinutes", type: "number" },
      { name: "instructions", type: "text" },
    ];
    const seed = fixture();
    let admitted: readonly { readonly path: string; readonly source: string }[];
    try {
      const created = await seed.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            blueprint: "CRUD",
            params: { collection: "recipe", titleField: "name", fields },
          } as never,
        ],
      });
      if (created.kind !== "applied") throw new Error(JSON.stringify(created));
      admitted = created.files;
    } finally {
      await seed.close();
    }
    const filler = fixture(admitted);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const assembly = listed.instances.find((instance) => instance.assembly !== undefined)!
        .assembly!.id;
      const update = (next: readonly unknown[]) =>
        filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "assembly-update", id: assembly, params: { fields: next as never } },
        });
      expect(await update([fields[1], fields[0], fields[2]])).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_BLUEPRINT_PARAM_INVALID",
            repair: {
              id: "supply-blueprint-param",
              params: {
                param: "fields",
                reason: "order",
                order: ["name", "prepMinutes", "instructions"],
              },
            },
          },
        ],
      });
      expect(await update([{ name: "cuisine", type: "text" }, ...fields])).toMatchObject({
        kind: "refused",
        diagnostics: [
          { code: "KST_BLUEPRINT_PARAM_INVALID", repair: { params: { reason: "order" } } },
        ],
      });
      // The recorded order with a new field after it passes this check (later checks own the rest).
      const appended = await update([...fields, { name: "cuisine", type: "text" }]);
      expect(JSON.stringify(appended)).not.toContain('"reason":"order"');
    } finally {
      await filler.close();
    }
  });

  it("addresses a CRUD's record page by its required, unique text title when slugField is left out, else by id, and keeps the URL the create recorded when the title becomes unique later", async () => {
    const create = async (unique: boolean) => {
      const seed = fixture();
      try {
        const created = await seed.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              blueprint: "CRUD",
              params: {
                collection: "recipe",
                titleField: "name",
                fields: [
                  { name: "name", type: "text", required: true, ...(unique ? { unique } : {}) },
                ],
              },
            } as never,
          ],
        });
        if (created.kind !== "applied") throw new Error(JSON.stringify(created));
        return created.files;
      } finally {
        await seed.close();
      }
    };
    const route = (files: readonly { readonly path: string; readonly source: string }[]) =>
      /path: "\/recipe\/:(\w+)"/u.exec(
        files.find((file) => file.path === "src/app.tsx")!.source,
      )?.[1];
    expect(route(await create(true))).toBe("name");
    const byId = await create(false);
    expect(route(byId)).toBe("id");
    // A hand edit makes the title unique; an update that re-plans the record page keeps /recipe/:id.
    const declares = byId.find((file) =>
      /name: \{ type: "text", required: true \}/u.test(file.source),
    )!;
    const edited = byId.map((file) =>
      file === declares
        ? {
            ...file,
            source: file.source.replace(
              /name: \{ type: "text", required: true \}/u,
              'name: { type: "text", required: true, unique: true }',
            ),
          }
        : file,
    );
    const filler = fixture(edited);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const assembly = listed.instances.find((instance) => instance.assembly !== undefined)!
        .assembly!.id;
      const updated = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: {
          kind: "assembly-update",
          id: assembly,
          params: {
            fields: [
              { name: "name", type: "text", required: true, unique: true },
              { name: "notes", type: "text" },
            ] as never,
          },
        },
      });
      if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
      expect(route(updated.files)).toBe("id");
      const page = updated.files.find((file) => file.path === "src/recipe-record-page.tsx")!.source;
      expect(page).toContain("notes");
      expect(page).toContain('const param = "id";');
    } finally {
      await filler.close();
    }
  });

  it("refuses an update that makes a placed record page read a parameter its route lacks with KST_RECORD_PAGE_PATH_WITHOUT_ID; placing the page again moves it", async () => {
    const seed = fixture();
    let files: readonly { readonly path: string; readonly source: string }[];
    try {
      const created = await seed.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            blueprint: "CRUD",
            params: {
              collection: "recipe",
              titleField: "name",
              fields: [{ name: "name", type: "text", required: true, unique: true }],
              slugField: "id",
            },
          } as never,
        ],
      });
      if (created.kind !== "applied") throw new Error(JSON.stringify(created));
      files = created.files;
    } finally {
      await seed.close();
    }
    const update = async (
      from: readonly { readonly path: string; readonly source: string }[],
      params: Record<string, unknown>,
    ) => {
      const filler = fixture(from);
      try {
        const catalog = await filler.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const listed = catalog.instances({ kind: "list" });
        if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
        const id = listed.instances.find((instance) => instance.assembly !== undefined)!.assembly!
          .id;
        return await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "assembly-update", id, params: params as never },
        });
      } finally {
        await filler.close();
      }
    };
    expect(await update(files, { slugField: "name" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_RECORD_PAGE_PATH_WITHOUT_ID",
          repair: { id: "add-record-path-id", params: { routePath: "/recipe/:id", param: "name" } },
        },
      ],
    });
    const off = await update(files, { withRecordPage: false });
    if (off.kind !== "applied") throw new Error(JSON.stringify(off));
    const on = await update(off.files, { withRecordPage: true, slugField: "name" });
    if (on.kind !== "applied") throw new Error(JSON.stringify(on));
    expect(on.files.find((file) => file.path === "src/app.tsx")!.source).toContain(
      'path: "/recipe/:name"',
    );
    expect(on.files.find((file) => file.path === "src/recipe-record-page.tsx")!.source).toContain(
      'const param = "name";',
    );
  });

  // CRUD's collection part key sorts first; StoreStarter is CRUD with that part keyed
  // `store`, after `main` and `record`, so key order would plan the pages before the collection.
  // The library CRUD's own append is project-template-fill.test.ts "CRUD field additions".
  const crud = LIBRARY_BLUEPRINT_RECORDS.find((record) => record.name === "CRUD")!;
  const { collection: collectionPart, ...pageParts } = crud.parts;
  const storeStarter: LibraryBlueprintRecordV1 = {
    ...crud,
    name: "StoreStarter",
    parts: { ...pageParts, store: collectionPart! },
  };
  it.each([["StoreStarter"]])(
    "appends optional fields to a %s through its params: list column, record detail and form fields, clean integrity",
    async (name) => {
      const blueprints = [...LIBRARY_BLUEPRINT_RECORDS, storeStarter];
      const fields = [
        { name: "name", type: "text", required: true },
        { name: "prepMinutes", type: "number" },
      ];
      const seed = fixture(files, blueprints);
      let sources: readonly { readonly path: string; readonly source: string }[];
      try {
        const created = await seed.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              blueprint: name,
              params: { collection: "recipe", titleField: "name", fields },
            } as never,
          ],
        });
        if (created.kind !== "applied") throw new Error(JSON.stringify(created));
        sources = created.files;
      } finally {
        await seed.close();
      }
      /** Updates the assembly's `fields` and returns the saved sources, after checking every instance stays clean. */
      const append = async (next: readonly unknown[]) => {
        const filler = fixture(sources, blueprints);
        try {
          const catalog = await filler.catalog({ kind: "project", snapshot });
          if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
          const listed = catalog.instances({ kind: "list" });
          if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
          const assembly = listed.instances.find((instance) => instance.assembly !== undefined)!
            .assembly!.id;
          const updated = await filler.applyInstanceUpdate({
            kind: "project",
            snapshot,
            query: { kind: "assembly-update", id: assembly, params: { fields: next as never } },
          });
          if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
          return updated.files.map(({ path, source }) => ({ path, source }));
        } finally {
          await filler.close();
        }
      };
      const integrity = async () => {
        const filler = fixture(sources, blueprints);
        try {
          const catalog = await filler.catalog({ kind: "project", snapshot });
          if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
          const listed = catalog.instances({ kind: "list" });
          if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
          return [...new Set(listed.instances.map((instance) => instance.status.integrity))];
        } finally {
          await filler.close();
        }
      };
      const all = () => sources.map((file) => file.source).join("\n");
      const collectionModule = () =>
        sources.find((file) => file.source.includes('collection("recipe"'))!.source;
      // An optional text field: a list column, a record detail field and an edit/create form field.
      const withCuisine = [...fields, { name: "cuisine", type: "text" }];
      sources = await append(withCuisine);
      expect(collectionModule()).toMatch(/prepMinutes: \{[^}]*\},\s*cuisine: \{ type: "text" \}/u);
      expect(all()).toMatch(/key: "cuisine"/u);
      expect(all()).toMatch(/header: "Cuisine"/u);
      expect(all()).toMatch(/name: "cuisine", label: "Cuisine"/u);
      expect(
        sources
          .filter((file) => file.source.includes("<RecordDetailView"))
          .map((file) => file.source)
          .join("\n"),
      ).toContain("cuisine");
      expect(await integrity()).toEqual(["clean"]);
      // A multiline text field the same way: both forms show it as a text area.
      sources = await append([...withCuisine, { name: "notes", type: "text", multiline: true }]);
      expect(collectionModule()).toMatch(
        /cuisine: \{ type: "text" \},\s*notes: \{ type: "text" \}/u,
      );
      expect(all()).toMatch(/multiline=\{\["notes"\]\}/u);
      // The list's create and edit actions and the record page's edit action.
      expect(all().match(/multiline=\{\["notes"\]\}/gu)).toHaveLength(3);
      expect(await integrity()).toEqual(["clean"]);
    },
  );

  it("fills RouteParam at /projects/:id/tasks with the project's detail and its tasks", async () => {
    const filler = fixture(tasks);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          recordPage(),
          routeParam("id", {
            kind: "route",
            path: "src/pages/ProjectTasks.tsx",
            routePath: "/projects/:id/tasks",
          }),
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      expect(result.files.find((file) => file.path === "src/app.tsx")!.source).toContain(
        'path: "/projects/:id/tasks"',
      );
      const page = result.files.find((file) => file.path === "src/pages/ProjectTasks.tsx")!.source;
      expect(page).toContain("useParams");
      expect(page).toMatch(/findById\(\{ collection: "projects"/u);
      expect(page).toMatch(
        /collection: "tasks", where: \{ \["projectId"\]: \{ equals: id\d* \} \}/u,
      );
      expect((await normalize(result.files)).files).toHaveLength(4);
      // A JSX placement in the page reads the params of the route that renders it.
      const nested = await filler.applySet({
        kind: "project",
        snapshot,
        source: result.files.map(({ path, source }) => ({ path, source })),
        fills: [
          routeParam("id", {
            kind: "jsx",
            path: "src/pages/ProjectTasks.tsx",
            parent: {
              kind: "component",
              path: "src/pages/ProjectTasks.tsx",
              name: templateFill(result.fills[1]!).name,
            },
            placement: { kind: "last" },
          }),
        ],
      });
      expect(nested.kind, JSON.stringify(nested)).toBe("applied");
      if (nested.kind !== "applied") return;
      // The fill's component is a shared component in `src/components/`, imported by the page from its real path.
      const added = nested.files.filter(
        (file) => !result.files.some((row) => row.path === file.path),
      );
      expect(added.map((file) => file.path)).toEqual([
        expect.stringMatching(/^src\/components\/[a-z0-9-]+\.tsx$/u),
      ]);
      const stem = added[0]!.path.slice("src/".length, -".tsx".length);
      expect(
        nested.files.find((file) => file.path === "src/pages/ProjectTasks.tsx")!.source,
      ).toContain(`from "../${stem}"`);
    } finally {
      await filler.close();
    }
  });

  it("validates a catalog instance update against its existing route's required params", async () => {
    const seed = fixture(tasks);
    let admitted: readonly { readonly path: string; readonly source: string }[];
    try {
      const created = await seed.applySet({
        kind: "project",
        snapshot,
        fills: [
          routeParam("id", {
            kind: "route",
            path: "src/ProjectTasks.tsx",
            routePath: "/projects/:id/tasks",
          }),
        ],
      });
      expect(created.kind, JSON.stringify(created)).toBe("applied");
      if (created.kind !== "applied") return;
      admitted = created.files;
    } finally {
      await seed.close();
    }
    const filler = fixture(admitted);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const id = listed.instances.find((instance) => instance.item === "library:RouteParam")!.id;
      const valid = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "update", id, fills: { name: literal("id") } },
      });
      expect(valid.kind, JSON.stringify(valid)).toBe("applied");
      const refused = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "update", id, fills: { name: literal("missing") } },
      });
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: [
          { code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED", repair: { params: { slot: "name" } } },
        ],
      });
      // A supplied value is the caller's, not a recorded one the project stopped listing.
      expect(
        refused.kind === "refused" && refused.diagnostics[0]!.repair.params,
      ).not.toHaveProperty("recorded");
      expect(refused).not.toHaveProperty("files");
      expect(refused).not.toHaveProperty("catalogEvidence");
      expect(catalog.instances({ kind: "read", id })).toMatchObject({
        kind: "read",
        instance: { record: { fills: { name: literal("id") } } },
      });
    } finally {
      await filler.close();
    }
  });

  it("marks a KST_TEMPLATE_FILL_COMBINATION_UNLISTED on a recorded route fill whose page was removed as recorded, on a clean and on a diverged instance", async () => {
    const routed = [
      {
        path: "src/app.tsx",
        source: `import { createRouter } from "@solidjs/router";
export function Home() { return <main><h1>Home</h1></main>; }
export function Cook() { return <main><h1>Cook</h1></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/cook/:id", component: Cook }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
      },
      files[1]!,
    ];
    const seed = fixture(routed);
    let admitted: readonly { readonly path: string; readonly source: string }[];
    try {
      const created = await seed.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            placement: { kind: "route", path: "src/ProjectList.tsx" },
            fills: {
              collection: literal("projects"),
              list: {
                ...list,
                fills: {
                  ...list.fills,
                  rowActions: {
                    kind: "child-list",
                    items: [
                      {
                        key: "c:cook",
                        template: { library: "OpenRouteAction" },
                        fills: {
                          label: literal("Cook"),
                          route: literal("/cook/:id"),
                          rowId: scope("rowId"),
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
      });
      expect(created.kind, JSON.stringify(created)).toBe("applied");
      if (created.kind !== "applied") return;
      admitted = created.files;
    } finally {
      await seed.close();
    }
    // The cook page leaves the route table; the generated row link still names it.
    const removed = admitted.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              /\{\s*path: "\/cook\/:id",\s*component: Cook\s*\},?\s*/u,
              "",
            ),
          },
    );
    expect(removed.find((file) => file.path === "src/app.tsx")!.source).not.toContain("/cook/:id");
    // A hand edit of the page's code diverges it; the update answers the same fill refusal, not
    // KST_TEMPLATE_INSTANCE_DIVERGED.
    const edited = removed.map((file) =>
      file.path !== "src/ProjectList.tsx"
        ? file
        : { ...file, source: file.source.replace(/^(\s*)Cook$/mu, "$1Cook it") },
    );
    expect(edited.find((file) => file.path === "src/ProjectList.tsx")!.source).toContain("Cook it");
    for (const [files, integrity] of [
      [removed, "clean"],
      [edited, "diverged"],
    ] as const) {
      const filler = fixture(files);
      try {
        const catalog = await filler.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const listed = catalog.instances({ kind: "list" });
        if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
        const page = listed.instances.find(
          (instance) => instance.item === "library:CollectionPage",
        )!;
        expect(page.status.integrity).toBe(integrity);
        const refused = await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "update", id: page.id, fills: {} },
        });
        expect(refused).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
              message: expect.stringContaining(
                "The instance recorded this value and the project no longer lists it",
              ),
              repair: {
                id: "fix-template-fill",
                params: { slot: "list/rowActions[0]/route", recorded: true },
              },
            },
          ],
        });
      } finally {
        await filler.close();
      }
    }
  });

  it("refuses a misspelled name or a target no param route renders with KST_TEMPLATE_FILL_COMBINATION_UNLISTED", async () => {
    const filler = fixture(tasks);
    try {
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            routeParam("projectId", {
              kind: "route",
              path: "src/ProjectTasks.tsx",
              routePath: "/projects/:id/tasks",
            }),
          ],
        }),
      ).toMatchObject({
        kind: "refused",
        fill: 0,
        diagnostics: [
          { code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED", repair: { params: { slot: "name" } } },
        ],
      });
      for (const placement of [
        { kind: "module" as const, path: "src/Tasks.tsx" },
        {
          kind: "jsx" as const,
          path: "src/app.tsx",
          parent: { kind: "component" as const, path: "src/app.tsx", name: "App" },
          placement: { kind: "last" as const },
        },
      ]) {
        expect(
          await filler.applySet({
            kind: "project",
            snapshot,
            fills: [routeParam("id", placement)],
          }),
        ).toMatchObject({
          kind: "refused",
          fill: 0,
          diagnostics: [
            {
              code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
              message: expect.stringContaining("no route with params renders this target"),
              repair: { params: { slot: "name" } },
            },
          ],
        });
      }
    } finally {
      await filler.close();
    }
  });
});

describe("relationship labels", () => {
  const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
  const scope = (name: string) => ({ kind: "scope-binding" as const, name });
  const titled = [
    { path: "src/app.tsx", source: files[0]!.source },
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const People = collection("people", { name: { type: "text", required: true } }, { title: "name" });
export const Tasks = collection("tasks", { title: { type: "text", required: true }, owner: { type: "relationship", collection: "people" } });
`,
    },
  ];

  const listOf = (field: string) => ({
    ...list,
    fills: {
      ...list.fills,
      titleField: { kind: "field-path" as const, path: [field] },
      detailField: { kind: "field-path" as const, path: [field] },
    },
  });

  it("filled loaders read with labels: true and their derived server contracts read the titled target", async () => {
    const filler = fixture(titled);
    let filled: readonly { readonly path: string; readonly source: string }[];
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "RecordPage" },
            fills: {
              collection: literal("tasks"),
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: { id: scope("id") },
              },
            },
            placement: { kind: "route", path: "src/TaskRecord.tsx" },
          },
          {
            template: { library: "RecordPage" },
            fills: {
              collection: literal("people"),
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: {
                  id: scope("id"),
                  sections: {
                    kind: "child-list",
                    items: [
                      {
                        template: { library: "RelatedRecordList" },
                        fills: {
                          relatedCollection: literal("tasks"),
                          parentField: { kind: "field-path", path: ["ownerId"] },
                          id: scope("id"),
                        },
                      },
                    ],
                  },
                },
              },
            },
            placement: { kind: "route", path: "src/PersonRecord.tsx" },
          },
          {
            template: { library: "CollectionPage" },
            fills: { collection: literal("tasks"), list: listOf("title") },
            placement: { kind: "route", path: "src/TaskList.tsx" },
          },
          {
            template: { library: "CollectionPage" },
            fills: { collection: literal("people"), list: listOf("name") },
            placement: { kind: "route", path: "src/PersonList.tsx" },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      filled = result.files;
    } finally {
      await filler.close();
    }
    expect(filled.find((file) => file.path === "src/TaskRecord.tsx")!.source).toMatch(
      /findById\(\{ collection: "tasks", id: id\d*, labels: true \}\)/u,
    );
    const person = filled.find((file) => file.path === "src/PersonRecord.tsx")!.source;
    expect(person).toMatch(
      /collection: "tasks", where: \{ \["ownerId"\]: \{ equals: id\d* \} \} as [^,]+, limit: null, labels: true \}/u,
    );
    const project = await deriveProject(filled, {
      routing: undefined,
      artifactPins: { programId: "program:labels", activationId: "activation:labels" },
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      // The contracts' read effects below are the analysis' own.
      effectsAnalysis: true,
    });
    // Every loader is bounded: none reads db.*, even RecordList and RelatedRecordList with their dynamic predicates.
    // A loader that reads tasks also reads people, the titled target its labels join; the people loaders read only people.
    const reads = (project.serverOperations ?? []).map((row) =>
      row.contract.effects.direct
        .filter((effect) => effect.startsWith("reads "))
        .sort()
        .join(", "),
    );
    expect(reads.sort()).toEqual([
      "reads people (exact)", // RecordList people
      "reads people (exact)", // RecordDetail people
      "reads people (exact), reads tasks (exact)", // RecordList tasks
      "reads people (exact), reads tasks (exact)", // RecordDetail tasks
      "reads people (exact), reads tasks (exact)", // RelatedRecordList tasks
    ]);
  });
});

// Helpers S2: RecordList's and DataSource's loaders check the bar's filters with `filterBarWhere`.
describe("the filter bar helper", () => {
  const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
  const field = (name: string) => ({ kind: "field-path" as const, path: [name] });
  const owned = [
    { path: "src/app.tsx", source: files[0]!.source },
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true } }, { title: "title" });
export const Tasks = collection("tasks", { title: { type: "text", required: true }, status: { type: "enum", values: ["open", "done"] }, ownerId: { type: "text" }, project: { type: "relationship", collection: "projects" } }, { title: "title" });
`,
    },
  ];

  it("filled loaders import and call it, and each route keeps its capabilities, reads and writes beside the helper's two edges", async () => {
    const filler = fixture(owned);
    let filled: readonly { readonly path: string; readonly source: string }[];
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            fills: {
              collection: literal("tasks"),
              list: {
                ...list,
                fills: {
                  ...list.fills,
                  ownerField: field("ownerId"),
                  searchField: field("title"),
                  filterFields: literal([
                    { name: "status", label: "Status", kind: "enum" },
                    { name: "projectId", label: "Project", kind: "relationship" },
                  ]),
                },
              },
            },
            placement: { kind: "route", path: "src/TaskList.tsx" },
          },
          {
            template: { library: "DataSource" },
            fills: {
              collection: literal("tasks"),
              ownerField: field("ownerId"),
              views: {
                kind: "child-list",
                items: [{ template: { library: "BadgeElement" }, fills: {} }],
              },
            },
            placement: { kind: "route", path: "src/TaskSource.tsx", routePath: "/source" },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      filled = result.files;
    } finally {
      await filler.close();
    }
    const project = await deriveProject(filled, {
      routing: undefined,
      artifactPins: { programId: "program:bar", activationId: "activation:bar" },
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      effectsAnalysis: true,
    });
    const routes = (project.serverOperations ?? [])
      .map(({ contract, capabilityImports }) => [
        contract.meaning,
        capabilityImports.map((entry) => `${entry.local}:${entry.path.join(".")}`).sort(),
        [...contract.effects.direct, ...contract.effects.transitive].sort(),
      ])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    // Before the helper (base): each route's capability imports and effects. The two loaders gain only
    // the helper's foreign reach and the tier grant; the relationship options route is unchanged.
    const reach = [
      "calls foreign:karst/catalog/logic#filterBarWhere (envelope)",
      "calls grant:* (envelope)",
    ];
    const base = ["calls me (exact)", "reads projects (exact)", "reads tasks (exact)"];
    expect(routes).toEqual([
      [
        "TasksCollectionPageList#0",
        ["count:db", "currentUser:me", "find:db"],
        [...base, ...reach].sort(),
      ],
      ["TasksCollectionPageList#1", ["relationshipOptions:db"], ["reads projects (exact)"]],
      ["TasksDataSource#0", ["currentUser:me", "find:db"], [...base, ...reach].sort()],
    ]);
    for (const path of ["src/TaskList.tsx", "src/TaskSource.tsx"]) {
      const source = filled.find((file) => file.path === path)!.source;
      expect(source, path).toContain('import { filterBarWhere } from "karst/catalog/logic";');
      expect(source, path).toMatch(/const barWhere\d* = filterBarWhere\(filters\d*\);/u);
      expect(source, path).not.toContain("KST_COLLECTION_OPERATION_INVALID");
    }
  });
});

describe("count columns (#1192)", () => {
  const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
  // No join on customers: a count column needs only the link from deals.
  const crm = [
    { path: "src/app.tsx", source: files[0]!.source },
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const Customers = collection("customers", { name: { type: "text", required: true } }, { title: "name" });
export const Deals = collection("deals", { title: { type: "text", required: true }, customer: { type: "relationship", collection: "customers" } });
`,
    },
  ];
  const customersList = {
    ...list,
    fills: {
      ...list.fills,
      titleField: { kind: "field-path" as const, path: ["name"] },
      detailField: { kind: "field-path" as const, path: ["name"] },
      columns: literal([{ key: "name", header: "Name" }]),
      aggregateColumns: literal([
        {
          key: "dealCount",
          header: "Deals",
          relatedCollection: "deals",
          parentField: "customerId",
          aggregate: "count",
        },
      ]),
    },
  };

  it("the filled list counts each customer's deals and its loader reads deals", async () => {
    const filler = fixture(crm);
    let filled: readonly { readonly path: string; readonly source: string }[];
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            fills: { collection: literal("customers"), list: customersList },
            placement: { kind: "route", path: "src/CustomerList.tsx" },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      filled = result.files;
    } finally {
      await filler.close();
    }
    const source = filled.find((file) => file.path === "src/CustomerList.tsx")!.source;
    expect(source.replace(/\s+/gu, " ")).toContain(
      'rollups: { dealCount: { from: "deals", on: "customerId", count: true } }',
    );
    const project = await deriveProject(filled, {
      routing: undefined,
      artifactPins: { programId: "program:counts", activationId: "activation:counts" },
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      // The contracts' read effects below are the analysis' own.
      effectsAnalysis: true,
    });
    // The list's live query depends on deals, so a deal added reloads it.
    expect(
      (project.serverOperations ?? []).map((row) =>
        row.contract.effects.direct
          .filter((effect) => effect.startsWith("reads "))
          .sort()
          .join(", "),
      ),
    ).toEqual(["reads customers (exact), reads deals (exact)"]);
  });
});

describe("AppShell layout route", () => {
  const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
  const shell = (
    items?: unknown,
    placement: Record<string, unknown> = {},
  ): ProgramTemplateFillV1 => ({
    template: { library: "AppShell" },
    fills: {
      navigation: {
        kind: "child-template",
        key: "c:navigation",
        template: { library: "AppShellNav" },
        fills: {
          title: literal("Projects"),
          ...(items === undefined ? {} : { items: literal(items) }),
        },
      },
    },
    placement: {
      kind: "route",
      path: "src/AppShell.tsx",
      ...placement,
    } as ProgramTemplateFillV1["placement"],
  });
  const page: ProgramTemplateFillV1 = {
    template: { library: "CollectionPage" },
    fills: { collection: literal("projects"), list },
    placement: { kind: "route", path: "src/ProjectList.tsx" },
  };
  const applied = (result: Awaited<ReturnType<ReturnType<typeof fixture>["applySet"]>>) => {
    expect(result.kind, JSON.stringify(result)).toBe("applied");
    return result as Extract<ProgramTemplateFillSetAppliedV1, { kind: "applied" }>;
  };
  const source = (
    result: Extract<ProgramTemplateFillSetAppliedV1, { kind: "applied" }>,
    path: string,
  ) => result.files.find((file) => file.path === path)!.source;
  // Pages that exist before the shell: a parameterized route, a pathless group and a splat are not links.
  const routed = [
    {
      path: "src/app.tsx",
      source: `import { createRouter } from "@solidjs/router";
export function Home() { return <main><h1>Home</h1></main>; }
export function Reports() { return <main><h1>Reports</h1></main>; }
export function Report() { return <main><h1>Report</h1></main>; }
export function Intro() { return <main><h1>Intro</h1></main>; }
export function Missing() { return <main><h1>Missing</h1></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/reports", component: Reports },
  { path: "/reports/:id", component: Report }, { path: "/docs", children: [{ path: "/intro", component: Intro }] }, { path: "*404", component: Missing }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
    },
    files[1]!,
  ];

  it("wraps the starter with its own nav component, the Home link and no icons", async () => {
    const filler = fixture();
    try {
      const listed = await filler.list({ kind: "project", snapshot });
      expect(listed).toMatchObject({
        kind: "listed",
        templates: expect.arrayContaining([
          expect.objectContaining({ template: { library: "AppShell" }, page: { kind: "layout" } }),
        ]),
      });
      const result = applied(
        await filler.applySet({ kind: "project", snapshot, fills: [shell()] }),
      );
      expect(result.fills[0]).toMatchObject({
        name: "AppShell",
        declared: [{ slot: "navigation", name: "AppShellNavigation" }],
      });
      expect(source(result, "src/app.tsx")).toContain(
        'createRouter({ routes: [{ component: AppShell, children: [{ path: "/", component: Landing }] }] })',
      );
      const module = source(result, "src/AppShell.tsx");
      // The nav is its own prop-less component beside the outlet.
      expect(module).toMatch(
        /<AppShellNavigation \/>\s*<div id="app-content" tabindex="-1" class="min-w-0 flex-1 outline-none">\s*\{props\d*\.children\}/u,
      );
      expect(module).toMatch(
        /^function AppShellNavigation\(\) \{\n {2}const location\d* = useLocation\(\);/mu,
      );
      expect(module).toContain('items={[{ label: "Home", href: "/" }]}');
      expect(module).not.toContain("icon");
      expect((await normalize(result.files)).files).toHaveLength(3);
    } finally {
      await filler.close();
    }
  });

  it("lists every static page in table order and checks a supplied menu", async () => {
    const filler = fixture(routed);
    try {
      const read = await filler.read({
        kind: "project",
        snapshot,
        template: { library: "AppShellNav" },
        fills: {},
      });
      expect(read).toMatchObject({
        kind: "read",
        slots: expect.arrayContaining([
          expect.objectContaining({
            id: "items",
            from: "route-links",
            candidates: [{ value: "/" }, { value: "/reports" }, { value: "/docs/intro" }],
          }),
        ]),
      });
      const result = applied(
        await filler.applySet({ kind: "project", snapshot, fills: [shell()] }),
      );
      expect(source(result, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Reports", href: "/reports" }, { label: "Docs Intro", href: "/docs/intro" }]}',
      );
      // Existing full paths keep their nesting under the new layout.
      expect(source(result, "src/app.tsx")).toContain(
        'createRouter({ routes: [{ component: AppShell, children: [{ path: "/", component: Home }, ' +
          '{ path: "/reports", component: Reports }, { path: "/reports/:id", component: Report }, { path: "/docs", children: [{ path: "/intro", component: Intro }] }, ' +
          '{ path: "*404", component: Missing }] }] })',
      );
      const chosen = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [shell([{ label: "Overview", href: "/reports" }])],
        }),
      );
      expect(source(chosen, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Overview", href: "/reports" }]}',
      );
      // An icon name writes its icon import; one icon used twice imports once.
      const iconed = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            shell([
              { label: "Home", href: "/", icon: "house" },
              { label: "Reports", href: "/reports", icon: "chart-bar" },
              { label: "Docs Intro", href: "/docs/intro", icon: "house" },
            ]),
          ],
        }),
      );
      const module = source(iconed, "src/AppShell.tsx");
      expect(module).toContain('import ChartBarIcon from "@lucide/solid/icons/chart-bar";');
      expect(module.match(/import HouseIcon from "@lucide\/solid\/icons\/house";/gu)).toHaveLength(
        1,
      );
      expect(module).toContain(
        'items={[{ label: "Home", href: "/", icon: HouseIcon }, { label: "Reports", href: "/reports", icon: ChartBarIcon }, { label: "Docs Intro", href: "/docs/intro", icon: HouseIcon }]}',
      );
      expect(module).not.toContain("LucideIcon");
      expect(iconed.fills[0]).toMatchObject({ covered: true });
      const refusedAt = async (items: unknown, slot: string, message?: string) =>
        expect(
          await filler.applySet({ kind: "project", snapshot, fills: [shell(items)] }),
        ).toMatchObject({
          kind: "refused",
          fill: 0,
          diagnostics: [
            {
              code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
              repair: { params: { slot } },
              ...(message === undefined ? {} : { message: expect.stringContaining(message) }),
            },
          ],
        });
      await refusedAt([{ label: "Reports", href: "/taks" }], "navigation/items.0");
      await refusedAt(
        [
          { label: "Home", href: "/" },
          { label: "Report", href: "/reports/:id" },
        ],
        "navigation/items.1",
      );
      await refusedAt(
        [
          { label: "Home", href: "/" },
          { label: "Again", href: "/" },
        ],
        "navigation/items.1",
      );
      await refusedAt([{ label: " ", href: "/" }], "navigation/items.0");
      await refusedAt(
        [{ label: "Home", href: "/", icon: "home" }],
        "navigation/items.0.icon",
        '"home" is not a Lucide icon name; it is now "house"',
      );
      await refusedAt([{ label: "Home", href: "/", icon: 1 }], "navigation/items.0.icon");
      await refusedAt([{ label: "Home", href: "/", glyph: "house" }], "navigation/items.0");
    } finally {
      await filler.close();
    }
  });

  it("refuses a parent, a routePath or a program target", async () => {
    const filler = fixture();
    try {
      for (const placement of [
        { routePath: "/shell" },
        { parent: { kind: "route", path: "src/app.tsx", fullPath: "/" } },
      ]) {
        expect(
          await filler.applySet({
            kind: "project",
            snapshot,
            fills: [shell(undefined, placement)],
          }),
        ).toMatchObject({
          kind: "refused",
          fill: 0,
          diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
        });
      }
    } finally {
      await filler.close();
    }
    const programId = "demo" as ProgramId;
    const program = createProgramTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      open: async () => null,
      sourceNf: async ({ modules }) => ({
        kind: "retained",
        retained: {
          selector: accepted,
          modules,
          normalized: await normalize([...files, ...modules]),
        },
      }),
    } as Partial<ProgramTemplateFillPortsV1> as ProgramTemplateFillPortsV1);
    try {
      expect(
        await program.applySet({
          programId,
          expectedHead: null,
          source: [
            {
              path: `karst-programs/${programId}/Main.tsx`,
              source: "export default function Main() {\n  return <main></main>;\n}\n",
            },
          ],
          fills: [
            {
              ...shell(),
              placement: { kind: "route", path: `karst-programs/${programId}/Shell.tsx` },
            },
          ],
        }),
      ).toMatchObject({
        kind: "refused",
        fill: 0,
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
      });
    } finally {
      await program.close();
    }
  });

  /** The shell instance as `sources` hold it, with every instance's integrity. */
  const shellOf = async (
    sources: readonly { readonly path: string; readonly source: string }[],
  ) => {
    const filler = fixture(sources);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const read = catalog.instances({
        kind: "read",
        id: listed.instances.find((instance) => instance.name === "AppShell")!.id,
      });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      return {
        integrity: [...new Set(listed.instances.map((instance) => instance.status.integrity))],
        fills: read.instance.record.fills,
      };
    } finally {
      await filler.close();
    }
  };

  it("puts a later page under the shell and adds its link as an update of the shell's items, which stays clean", async () => {
    const filler = fixture();
    try {
      const first = applied(await filler.applySet({ kind: "project", snapshot, fills: [shell()] }));
      const later = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          source: first.files.map(({ path, source }) => ({ path, source })),
          fills: [page],
        }),
      );
      // The page nesting under the layout is the children proof passing for the filled shell.
      expect(source(later, "src/app.tsx")).toContain(
        'createRouter({ routes: [{ component: AppShell, children: [{ path: "/", component: Landing }, { path: "/projects", component: ProjectsCollectionPage, info: { list: "projects" } }] }] })',
      );
      expect(source(later, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Projects", href: "/projects" }]}',
      );
      expect(later.executed.outcome.changed.map((module) => module.path).sort()).toEqual([
        "src/AppShell.tsx",
        "src/ProjectList.tsx",
        "src/app.tsx",
      ]);
      expect(templateFill(later.fills[0]!).link).toBe("added");
      expect(await shellOf(later.files)).toMatchObject({
        integrity: ["clean"],
        fills: {
          navigation: {
            fills: {
              items: {
                value: [
                  { label: "Home", href: "/" },
                  { label: "Projects", href: "/projects" },
                ],
              },
            },
          },
        },
      });
      // A renumbered page whose heading an existing item has reads as its path: a menu of two equal
      // links does not tell them apart.
      const again = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          source: later.files.map(({ path, source }) => ({ path, source })),
          fills: [{ ...page, placement: { kind: "route", path: "src/MoreProjects.tsx" } }],
        }),
      );
      expect(source(again, "src/AppShell.tsx")).toContain(
        '{ label: "Projects", href: "/projects" }, { label: "Projects 2", href: "/projects-2" }]}',
      );
      // A titled page whose title an existing item has reads as its path too.
      const titled = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          source: again.files.map(({ path, source }) => ({ path, source })),
          fills: [
            {
              ...page,
              fills: { ...page.fills, title: literal("Home") },
              placement: { kind: "route", path: "src/Archive.tsx", routePath: "/archive" },
            },
          ],
        }),
      );
      expect(source(titled, "src/AppShell.tsx")).toContain(
        '{ label: "Projects 2", href: "/projects-2" }, { label: "Archive", href: "/archive" }]}',
      );
    } finally {
      await filler.close();
    }
  });

  it("labels two lists of one collection that one write places under a shell from their paths (the TaskArea board, 2026-11-26)", async () => {
    const seed = fixture();
    let first: Extract<ProgramTemplateFillSetAppliedV1, { kind: "applied" }>;
    try {
      first = applied(await seed.applySet({ kind: "project", snapshot, fills: [shell()] }));
    } finally {
      await seed.close();
    }
    const filler = fixture(first.files);
    try {
      const later = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            { ...page, placement: { kind: "route", path: "src/Board.tsx", routePath: "/board" } },
            page,
          ],
        }),
      );
      expect(source(later, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Board", href: "/board" }, { label: "Projects", href: "/projects" }]}',
      );
    } finally {
      await filler.close();
    }
  });

  it("numbers a later list's path label when an item has its heading and its path label (the board placed first)", async () => {
    const filler = fixture();
    try {
      const first = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            shell(),
            { ...page, placement: { kind: "route", path: "src/Board.tsx", routePath: "/board" } },
          ],
        }),
      );
      expect(source(first, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Projects", href: "/board" }]}',
      );
      const later = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          source: first.files.map(({ path, source }) => ({ path, source })),
          fills: [page],
        }),
      );
      expect(source(later, "src/AppShell.tsx")).toContain(
        '{ label: "Projects", href: "/board" }, { label: "Projects 2", href: "/projects" }]}',
      );
    } finally {
      await filler.close();
    }
  });

  it("links a blueprint's two pages under a clean shell in one update of its items", async () => {
    const list = {
      kind: "child-template",
      key: "c:list",
      template: "RecordList",
      fills: {
        titleField: { kind: "field-path", path: ["title"] },
        detailField: { kind: "field-path", path: ["title"] },
        sortDescending: { kind: "literal", value: false },
        presentation: { kind: "literal", value: "table" },
      },
    };
    const listPage = {
      template: "CollectionPage",
      fills: { collection: { kind: "literal", value: "projects" }, list },
    };
    const twoLists = {
      name: "TwoLists",
      description: "Two list pages.",
      targets: ["project"],
      version: `v:${"2".repeat(32)}`,
      params: {},
      parts: { first: listPage, second: listPage },
    } as unknown as LibraryBlueprintRecordV1;
    const seed = fixture();
    let first: Extract<ProgramTemplateFillSetAppliedV1, { kind: "applied" }>;
    try {
      first = applied(await seed.applySet({ kind: "project", snapshot, fills: [shell()] }));
    } finally {
      await seed.close();
    }
    const filler = fixture(first.files, [twoLists]);
    try {
      const later = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [{ blueprint: "TwoLists", params: {} } as never],
        }),
      );
      const outcome = later.fills[0]!;
      if (!("assembly" in outcome)) throw new Error(JSON.stringify(outcome));
      expect(outcome.parts.map((part) => ("link" in part ? part.link : undefined))).toEqual([
        "added",
        "added",
      ]);
      expect(source(later, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Projects", href: "/projects" }, { label: "Projects 2", href: "/projects-2" }]}',
      );
      // A second update of the shell in the same batch would name nodes the first replaced and refuse.
      expect(await shellOf(later.files)).toMatchObject({
        integrity: ["clean"],
        fills: {
          navigation: {
            fills: {
              items: {
                value: [
                  { label: "Home", href: "/" },
                  { label: "Projects", href: "/projects" },
                  { label: "Projects 2", href: "/projects-2" },
                ],
              },
            },
          },
        },
      });
    } finally {
      await filler.close();
    }
  });

  it("links the pages a batch creates under a clean shell in one update of its items, and refuses a shell update beside them", async () => {
    const seed = fixture();
    let first: Extract<ProgramTemplateFillSetAppliedV1, { kind: "applied" }>;
    try {
      first = applied(await seed.applySet({ kind: "project", snapshot, fills: [shell()] }));
    } finally {
      await seed.close();
    }
    const create = (path: string) =>
      ({
        kind: "instance.create",
        template: { library: "CollectionPage" },
        fills: page.fills,
        placement: { kind: "route", path },
      }) as never;
    const filler = fixture(first.files);
    try {
      const later = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [create("src/ProjectList.tsx"), create("src/MoreProjects.tsx")] },
      });
      if (later.kind !== "applied") throw new Error(JSON.stringify(later));
      expect(later.entries).toMatchObject([
        { changed: true, instance: {} },
        { changed: true, instance: {} },
      ]);
      expect(later.files.find((file) => file.path === "src/AppShell.tsx")!.source).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Projects", href: "/projects" }, { label: "Projects 2", href: "/projects-2" }]}',
      );
      expect(await shellOf(later.files)).toMatchObject({ integrity: ["clean"] });
      // The batch's own update of the shell's items would change the items the links update writes.
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const nav = listed.instances.find((instance) => instance.name === "AppShell")!.id;
      const retitle = {
        kind: "instance.update",
        id: nav,
        changes: {
          fills: {
            navigation: {
              kind: "child-template",
              key: "c:navigation",
              template: { library: "AppShellNav" },
              fills: { title: literal("Work"), items: literal([{ label: "Home", href: "/" }]) },
            },
          },
        },
      } as never;
      for (const entries of [
        [create("src/ProjectList.tsx"), retitle],
        [retitle, create("src/ProjectList.tsx")],
      ]) {
        expect(
          await filler.applyBatch({ kind: "project", snapshot, batch: { entries } }),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              repair: { params: expect.objectContaining({ reason: "nav-update", instance: nav }) },
            },
          ],
        });
      }
    } finally {
      await filler.close();
    }
  });

  it("gives the pages a batch creates under a shell an earlier entry creates to that shell's own items, so it is created clean", async () => {
    const create = (path: string) =>
      ({
        kind: "instance.create",
        template: { library: "CollectionPage" },
        fills: page.fills,
        placement: { kind: "route", path },
      }) as never;
    const nav = shell();
    const filler = fixture();
    try {
      for (const fills of [nav.fills, shell([{ label: "Home", href: "/" }]).fills]) {
        const created = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [
              {
                kind: "instance.create",
                template: nav.template,
                fills,
                placement: { kind: "route", path: "src/AppShell.tsx" },
              } as never,
              create("src/ProjectList.tsx"),
              create("src/MoreProjects.tsx"),
            ],
          },
        });
        if (created.kind !== "applied") throw new Error(JSON.stringify(created));
        expect(created.entries).toMatchObject([
          { changed: true, instance: {} },
          { changed: true, instance: {} },
          { changed: true, instance: {} },
        ]);
        const items = created.files
          .find((file) => file.path === "src/AppShell.tsx")!
          .source.match(/items=\{\[.*\]\}/u)![0];
        expect(items).toContain(
          '{ label: "Projects", href: "/projects" }, { label: "Projects 2", href: "/projects-2" }]}',
        );
        const read = await shellOf(created.files);
        expect(read.integrity).toEqual(["clean"]);
        expect(read.fills).toMatchObject({
          navigation: {
            fills: {
              items: {
                value: [
                  { href: "/" },
                  { href: "/projects" },
                  { href: "/projects-2", label: "Projects 2" },
                ],
              },
            },
          },
        });
      }
    } finally {
      await filler.close();
    }
  });

  it("reads menu candidates through a hand-written layout and maps a reordered refusal to its fill", async () => {
    const framed = [
      {
        path: "src/app.tsx",
        source: `import { createRouter } from "@solidjs/router";
export function Frame(props: { children?: unknown }) { return <section>{props.children}</section>; }
export function Home() { return <main><h1>Home</h1></main>; }
export function Reports() { return <main><h1>Reports</h1></main>; }
const Router = createRouter({ routes: [{ component: Frame, children: [{ path: "/", component: Home }, { path: "/reports", component: Reports }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
      },
      files[1]!,
    ];
    const filler = fixture(framed);
    try {
      expect(
        await filler.read({
          kind: "project",
          snapshot,
          template: { library: "AppShellNav" },
          fills: {},
        }),
      ).toMatchObject({
        kind: "read",
        slots: expect.arrayContaining([
          expect.objectContaining({
            id: "items",
            candidates: [{ value: "/" }, { value: "/reports" }],
          }),
        ]),
      });
      // The layout's batch runs first, so a refusal in either batch is rebased onto its own fill.
      const layoutAlone = await filler.applySet({ kind: "project", snapshot, fills: [shell()] });
      expect(layoutAlone).toMatchObject({
        kind: "refused",
        fill: 0,
        diagnostics: [{ code: "KST_SOURCE_OPERATION_INAPPLICABLE" }],
      });
      const { fill: _layout, ...layoutRefusal } = layoutAlone as { fill: number };
      expect(await filler.applySet({ kind: "project", snapshot, fills: [page, shell()] })).toEqual({
        ...layoutRefusal,
        fill: 1,
      });
    } finally {
      await filler.close();
    }
    const plain = fixture();
    try {
      const duplicate = {
        ...page,
        placement: { kind: "route" as const, path: "src/ProjectList.tsx", routePath: "/projects" },
      };
      const first = applied(
        await plain.applySet({ kind: "project", snapshot, fills: [duplicate] }),
      );
      const again = {
        ...duplicate,
        placement: { ...duplicate.placement, path: "src/MoreProjects.tsx" },
      };
      const pageAlone = await plain.applySet({
        kind: "project",
        snapshot,
        source: first.files.map(({ path, source }) => ({ path, source })),
        fills: [again],
      });
      expect(pageAlone).toMatchObject({
        kind: "refused",
        fill: 0,
        diagnostics: [{ code: "KST_SOURCE_OPERATION_INAPPLICABLE" }],
      });
    } finally {
      await plain.close();
    }
  });

  it("places a shell and a page of one set layout first, whatever their order", async () => {
    const filler = fixture();
    try {
      const result = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            page,
            shell(),
            {
              ...page,
              template: { library: "RecordPage" },
              fills: {
                collection: literal("projects"),
                detail: {
                  kind: "child-template",
                  template: { library: "RecordDetail" },
                  fills: { id: { kind: "scope-binding", name: "id" } },
                },
              },
              placement: { kind: "route", path: "src/ProjectRecord.tsx" },
            },
          ],
        }),
      );
      expect(source(result, "src/app.tsx")).toContain(
        'createRouter({ routes: [{ component: AppShell, children: [{ path: "/", component: Landing }, ' +
          '{ path: "/projects", component: ProjectsCollectionPage, info: { list: "projects" } }, { path: "/projects/:id", component: ProjectsRecordPage, info: { record: "projects" } }] }] })',
      );
      // A parameterized page gets no link and reports no link state.
      expect(source(result, "src/AppShell.tsx")).toContain(
        'items={[{ label: "Home", href: "/" }, { label: "Projects", href: "/projects" }]}',
      );
      expect(result.fills.map((fill) => templateFill(fill).link)).toEqual([
        "added",
        undefined,
        undefined,
      ]);
    } finally {
      await filler.close();
    }
  });

  it("splits camelCase collection keys into kebab paths and keeps every other key", async () => {
    const keyed = [
      files[0]!,
      {
        path: "src/schema.ts",
        source: `import { collection } from "karst/db";
export const MyNotes = collection("myNotes", { title: { type: "text", required: true } });
export const Tasks = collection("task2", { title: { type: "text", required: true } });
export const Task = collection("Task", { title: { type: "text", required: true } });
export const StockAdjustments = collection("stock_adjustments", { title: { type: "text", required: true } });
`,
      },
    ];
    const over = (collection: string, path: string): ProgramTemplateFillV1 => ({
      ...page,
      fills: { collection: literal(collection), list },
      placement: { kind: "route", path },
    });
    const filler = fixture(keyed);
    try {
      const result = applied(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            shell(),
            over("myNotes", "src/MyNotes.tsx"),
            {
              template: { library: "RecordPage" },
              fills: {
                collection: literal("myNotes"),
                detail: {
                  kind: "child-template",
                  template: { library: "RecordDetail" },
                  fills: { id: { kind: "scope-binding", name: "id" } },
                },
              },
              placement: { kind: "route", path: "src/MyNote.tsx" },
            },
            over("task2", "src/Task2.tsx"),
            over("Task", "src/Task.tsx"),
            over("stock_adjustments", "src/Stock.tsx"),
          ],
        }),
      );
      const app = source(result, "src/app.tsx");
      for (const path of ["/my-notes", "/my-notes/:id", "/task2", "/Task", "/stock_adjustments"])
        expect(app).toContain(`path: "${path}"`);
      // The list page's link reads as its heading, the collection's plural label.
      expect(source(result, "src/AppShell.tsx")).toContain(
        '{ label: "My notes", href: "/my-notes" }',
      );
    } finally {
      await filler.close();
    }
  });

  it("keeps the layout a server level and runs the nav and the titled list page in the browser", async () => {
    const filler = fixture();
    try {
      const result = applied(
        await filler.applySet({ kind: "project", snapshot, fills: [page, shell()] }),
      );
      const project = await normalizeProjectModules(
        result.files.map(({ path, source }) => ({ path, source })),
        {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          ...normalizeOptionsForDerive(),
          authorImportableMembership: acceptedSourceAuthorImportableMembership(),
        },
      );
      const placement = new Map(
        prepareUiPlacementV1(project).declarations.map((row) => [row.declaration.localName, row]),
      );
      expect(placement.get("AppShell")).toMatchObject({ placement: "server", evidence: [] });
      expect(placement.get("AppShellNavigation")).toMatchObject({
        placement: "client",
        evidence: [expect.objectContaining({ reason: "router-location", name: "useLocation" })],
      });
      // The page renders `<Title>`, a package component placement cannot resolve, and calls `pageTitle`.
      expect(placement.get("ProjectsCollectionPage")).toMatchObject({
        placement: "client",
        reasons: ["unresolved-component"],
        evidence: expect.arrayContaining([
          expect.objectContaining({ reason: "opaque-call", name: "karst/catalog#pageTitle" }),
        ]),
      });
    } finally {
      await filler.close();
    }
  });
});

describe("collection preset names", () => {
  const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
  const generic = (
    name: unknown,
    extra: Partial<ProgramTemplateFillV1> = {},
  ): ProgramTemplateFillV1 => ({
    template: { library: "Collection" },
    fills: {
      name: literal(name),
      fields: literal({
        title: { type: "text", required: true },
        project: { type: "relationship", collection: "projects" },
      }),
    },
    placement: { kind: "module", path: "src/MyNotes.ts" },
    ...extra,
  });
  const refusedWith = (code: string) => ({
    kind: "refused",
    fill: 0,
    diagnostics: [expect.objectContaining({ code })],
  });

  it("creates the named collection; its name fill is explicit, camelCase and free", async () => {
    const filler = fixture();
    try {
      // The catalog names the generic preset's title slot; a fixed-field preset has none, and its name slot has a default.
      expect(
        await filler.read({
          kind: "project",
          snapshot,
          template: { library: "Collection" },
          fills: {},
        }),
      ).toMatchObject({ kind: "read", collection: { nameSlot: "name", titleSlot: "title" } });
      const tasks = await filler.read({
        kind: "project",
        snapshot,
        template: { library: "Tasks" },
        fills: {},
      });
      expect(tasks.kind === "read" && tasks.collection).toEqual({
        nameSlot: "name",
        default: "task",
      });
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [generic("myNotes")],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind === "applied")
        expect(result.files.find((file) => file.path === "src/MyNotes.ts")!.source).toContain(
          'collection("myNotes", {',
        );
      for (const name of ["MyNotes", "my_notes", "my notes", 7]) {
        expect(
          await filler.applySet({ kind: "project", snapshot, fills: [generic(name)] }),
        ).toMatchObject(refusedWith("KST_TEMPLATE_FILL_TYPE_MISMATCH"));
      }
      // The name fill names the collection, and an instance name beside it only the declaration.
      const named = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [generic("myNotes", { name: "Notes" })],
      });
      expect(named.kind, JSON.stringify(named)).toBe("applied");
      if (named.kind === "applied")
        expect(named.files.find((file) => file.path === "src/MyNotes.ts")!.source).toMatch(
          /Notes = collection\("myNotes", \{/u,
        );
      // An equal explicit name names the declaration too. Hole docs reserve no names: the `name`
      // doc's own example "myNotes" stays usable.
      const same = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [generic("myNotes", { name: "myNotes" })],
      });
      expect(same.kind, JSON.stringify(same)).toBe("applied");
      // A fixed-field preset's explicit name is held to the same shape.
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "Tasks" },
              fills: {},
              name: "Task",
              placement: { kind: "module", path: "src/Tasks.ts" },
            },
          ],
        }),
      ).toMatchObject(refusedWith("KST_TEMPLATE_FILL_TYPE_MISMATCH"));
      // A name fill is not numbered on collision.
      expect(
        await filler.applySet({ kind: "project", snapshot, fills: [generic("projects")] }),
      ).toMatchObject(refusedWith("KST_COLLECTION_DECLARATIONS_INVALID"));
      expect(
        await filler.applySet({ kind: "project", snapshot, fills: [generic("proJects")] }),
      ).toMatchObject(refusedWith("KST_DATABASE_IDENTIFIER_INVALID"));
    } finally {
      await filler.close();
    }
  });

  it("writes an optional title; a title refusal keeps its KST_COLLECTION_DECLARATIONS_INVALID reason and repair", async () => {
    const filler = fixture();
    try {
      const titled = (title: string) =>
        generic("myNotes", { fills: { ...generic("myNotes").fills, title: literal(title) } });
      const result = await filler.applySet({ kind: "project", snapshot, fills: [titled("title")] });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind === "applied")
        expect(result.files.find((file) => file.path === "src/MyNotes.ts")!.source).toContain(
          '}, { title: "title" });',
        );
      expect(
        await filler.applySet({ kind: "project", snapshot, fills: [titled("project")] }),
      ).toMatchObject({
        ...refusedWith("KST_COLLECTION_DECLARATIONS_INVALID"),
        diagnostics: [
          {
            code: "KST_COLLECTION_DECLARATIONS_INVALID",
            fault: "user",
            // It names the field the title can name instead.
            message: expect.stringContaining(
              'title "project" must name a text, number, boolean, date or enum field; use "title"',
            ),
            repair: {
              id: "fix-collection-decl",
              params: { reason: "non-scalar-title", collection: "myNotes", field: "project" },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });
});
