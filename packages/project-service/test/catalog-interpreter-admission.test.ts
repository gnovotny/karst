import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { type CatalogRecordV1, isCanonicalProjectModulePath } from "@karst/nf-core";
import { catalogRecordsOfModulesV1 } from "@karst/nf-transform";
import { nativeSolidDataOperationsOf } from "@karst/atlas";
import { prepareApplicationClient } from "../../client-compiler/src/compile/application-interpreter.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { changedModulesV1 } from "../src/catalog-record-writes.js";

const snapshot: ProjectSnapshotV3 = {
  revision: 3,
  accepted: {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
  },
  head: { sessionId: "catalog", walEpoch: "epoch", seq: 0, projectId: `npr2_b3:${"c".repeat(32)}` },
  derivationContextId: `dc1_b3:${"d".repeat(32)}`,
};
// The project's record store: the project caller of `applySet` stores the records its fills name.
const RECORDS = new Map<string, CatalogRecordV1>();
const catalogRecords = (digest: string) => RECORDS.get(digest);
const normalize = (source: readonly { path: string; source: string }[]) =>
  normalizeProjectSourcesForDerive(
    source.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      catalogRecords,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );
const CRUD_STARTER = {
  blueprint: "CRUD",
  params: {
    collection: "issues",
    titleField: "title",
    withRecordPage: true,
    fields: [
      { name: "title", type: "text" },
      { name: "description", type: "text" },
    ],
  },
} as const;

/** The project's files after one catalog `applySet` of `fills` onto a blank Home, the page at `/` of App's Router table, and `extraFiles`. */
async function filled(
  fills: readonly unknown[],
  extraFiles: readonly { path: string; source: string }[] = [],
): Promise<readonly { path: string; source: string }[]> {
  const files = [
    {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\n' +
        "function Home() { return <main>BLANK</main>; }\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
        "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
    },
    ...extraFiles,
  ];
  const basis = await normalize(files);
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    currentSnapshot: () => snapshot,
    normalize,
    acceptedNormProject: async () => ({ kind: "available", project: basis }),
    history: {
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
  try {
    const result = await filler.applySet({ kind: "project", snapshot, fills: fills as never });
    expect(result.kind, JSON.stringify(result)).toBe("applied");
    if (result.kind !== "applied") throw new Error("the catalog fill was not applied");
    for (const [digest, record] of catalogRecordsOfModulesV1(
      changedModulesV1(result.executed.outcome),
    ))
      RECORDS.set(digest, record);
    return result.files;
  } finally {
    await filler.close();
  }
}

it("admits CRUD's generated screens in an interpreted project", async () => {
  const project = await normalize(
    await filled([
      {
        ...CRUD_STARTER,
        params: { ...CRUD_STARTER.params, fields: [{ name: "title", type: "text" }] },
      },
    ]),
  );
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: "src/app.tsx#App",
    installedLibraryIdOf: (specifier) => `library:${specifier}`,
  });
  expect([...(prepared?.units.keys() ?? [])]).toEqual(
    expect.arrayContaining(["src/issues-collection-page.tsx", "src/issues-record-page.tsx"]),
  );
});

// Plan v1-template-live-refresh task 6: each catalog view's component-scoped live query passes the
// render-owner (KST_QUERY_RENDER_OWNER_UNRESOLVED) and query-source (KST_ROUTER_QUERY_SOURCE_INVALID) census; a Selection's list and detail read too.
it("derives a filled CRUD and MasterDetail with every catalog view's live query admitted", async () => {
  const files = (
    await filled([
      CRUD_STARTER,
      {
        blueprint: "MasterDetail",
        params: { collection: "issues", titleField: "title", detailField: "description" },
        placements: {
          main: {
            kind: "jsx",
            path: "src/app.tsx",
            parent: { kind: "component", path: "src/app.tsx", name: "Home" },
            placement: { kind: "last" },
          },
        },
      },
    ])
  ).filter((file) => isCanonicalProjectModulePath(file.path));
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "live-views", activationId: "live-views" },
    catalogRecords,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });
  const admitted = await admittedNativeClientInput({
    project: {
      files: derived.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    },
    projectId: "live-views",
    preferredModule: "src/app.tsx",
    admittedServerReferences: derived.nativeServerReferences,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, snapshot.head),
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
    nativeRouterActions: derived.nativeRouterActions!,
    admittedEntityNames: ["issues"],
  });
  const operations = nativeSolidDataOperationsOf(admitted.nativeSolidDataOperations!);
  // CRUD's list and record page detail, and MasterDetail's list and selected detail.
  // The routed CollectionPage list and record page detail key on their active route; the Selection's
  // list and detail, in their own module under src/components and mounted in Home's JSX, are
  // ordinary-revalidation reads.
  const reads = operations.reads
    .map((read) => [read.ownerId.replace(/K[0-9a-z]+U0$/u, ""), read.settlement])
    .sort();
  expect(reads).toEqual([
    ["src/components/issues-selection.tsx#IssuesSelectionDetail", "ordinary-revalidation"],
    ["src/components/issues-selection.tsx#IssuesSelectionList", "ordinary-revalidation"],
    ["src/issues-collection-page.tsx#IssuesCollectionPageList", "active-key"],
    ["src/issues-record-page.tsx#IssuesRecordPageDetail", "active-key"],
  ]);
}, 120_000);

// The template's loader names an import in its body and reaches CsvDownloadAction as `rows={load}`.
it.each([
  ["with every slot default", {}],
  ["with an owner field", { ownerField: { kind: "field-path", path: ["ownerId"] } }],
])(
  "derives a filled ExportCsvAction %s",
  async (_name, slots) => {
    const files = (
      await filled(
        [
          {
            template: { library: "ExportCsvAction" },
            fills: { collection: { kind: "literal", value: "issues" }, ...slots },
            placement: {
              kind: "jsx",
              path: "src/app.tsx",
              parent: { kind: "component", path: "src/app.tsx", name: "Home" },
              placement: { kind: "last" },
            },
          },
        ],
        [
          {
            path: "src/schema.ts",
            source: `import { collection } from "karst/db";
export const Issues = collection("issues", { title: { type: "text", required: true }, ownerId: { type: "text" } });
`,
          },
        ],
      )
    ).filter((file) => isCanonicalProjectModulePath(file.path));
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: { programId: "export-csv", activationId: "export-csv" },
      catalogRecords,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
      // The row's effects below are the analysis' own.
      effectsAnalysis: true,
    });
    expect(derived.serverOperations).toHaveLength(1);
    expect(derived.serverOperations![0]!.contract.effects.direct).toContain("reads issues (exact)");
    expect(derived.nativeServerReferences!.references).toMatchObject([{ transport: "operation" }]);
  },
  120_000,
);
