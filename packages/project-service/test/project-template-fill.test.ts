import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { JsonValue } from "@karst/nf-core";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictProofV1,
  type InstalledCheckerVerdictBackendV1,
} from "@karst/ts-checker";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import type { TemplateExpressionLaunchV1 } from "../src/template-expression-check.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";
import { installTypedCatalogDeclarations } from "./typed-catalog-fixture.js";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import type { SourceTargetNfEditV1 } from "@karst/authoring-surface/source-target-contract";
import {
  authenticatedInlineServerFunctionSitesOf,
  authenticatedSourceMapOccurrencesOf,
  authenticatedSourceCommentsOf,
  emitProjectDialectDts,
  NormalizeError,
  prepareTemplate,
  sourceUseRowsV1,
  type TemplateFillValue,
} from "@karst/nf-transform";
import {
  enumValueColorsV1,
  isCanonicalProjectModulePath,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  FIXTURE_CATALOG_RECORDS,
  instanceMarker,
  readFixtureCatalogRecords,
  registeringFillRecords,
} from "./catalog-record-fixture.js";
import { Attr, Element, Fragment, NumLit, StrLit } from "@karst/nf-core/nodes";
import {
  createProjectTemplateFillerV1,
  type ProjectTemplateFillPortsV1,
} from "../src/program-template-fill.js";
import {
  libraryTemplateRecordV1,
  normalizeLibraryTemplateModuleV1,
} from "../src/library-templates.js";
import { authoredSiteRoster } from "@karst/atlas";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import { deriveApplicationProjectionV1 } from "../src/application-projection.js";
import { applicationProjectionCollectionsV1 } from "../src/application-projection-inputs.js";
import {
  applicationBatchFactsV1,
  applicationBatchNeedsFactsV1,
  ownRetainedApplicationBatchV1,
} from "../src/application-write.js";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectOperationsServiceV1 } from "../src/project-source-target.js";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import { executeProgramNfOperationsOnV1 } from "../src/program-nf-authoring.js";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import type { NfOperationV1 } from "@karst/nf-transform/nf-operations";
import { executeProjectNfOperationsOnV1 } from "../src/project-nf-authoring.js";
import { LIBRARY_BLUEPRINT_RECORDS, type LibraryBlueprintRecordV1 } from "../src/blueprints.gen.js";
import { applyModuleDiff } from "./helpers/module-diff.js";
import { readStarter } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
import { expandApplicationRecipesV1 } from "../src/recipe-expansion.js";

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
      'import "./App.css";\nexport default function App() { return <main><h1>Projects</h1></main>; }\n',
  },
  { path: "src/App.css", source: "main { color: red; }\n" },
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true } });\n',
  },
];
/** `files` with App's content as Home, the page at `/` of a Router table: what a fill that adds pages starts from. */
const routedFiles = files.map((file) =>
  file.path === "src/app.tsx"
    ? {
        ...file,
        source:
          'import "./App.css";\nimport { createRouter } from "@solidjs/router";\n' +
          "function Home() { return <main><h1>Projects</h1></main>; }\n" +
          'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
          "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
      }
    : file,
);
const normalize = (
  source: readonly { path: string; source: string }[],
  routing?: { readonly directory: string; readonly pages: "files" },
) =>
  normalizeProjectSourcesForDerive(
    source.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
      ...(routing === undefined ? {} : { routing }),
    },
  );
function fixture(
  authored = files,
  options: {
    readonly history?: ProjectTemplateFillPortsV1["history"];
    readonly blueprints?: readonly LibraryBlueprintRecordV1[];
    readonly library?: ReturnType<typeof libraryTemplateRecords>;
    readonly expressionLaunch?: TemplateExpressionLaunchV1;
    readonly autoReprint?: boolean;
    readonly defaultExecutor?: "esm" | "interpreter";
    /** The project's `routing`: file pages. */
    readonly routing?: { readonly directory: string; readonly pages: "files" };
  } = {},
) {
  let current = snapshot;
  const acceptedNorm = normalize(authored, options.routing);
  const normalizeDraft = vi.fn((source: readonly { path: string; source: string }[]) =>
    normalize(source, options.routing),
  );
  const acceptedNormProject = vi.fn<ProjectTemplateFillPortsV1["acceptedNormProject"]>(
    async () => ({ kind: "available", project: await acceptedNorm }),
  );
  const loaded = {
    kind: "loaded",
    value: {
      ...snapshot.accepted,
      head: snapshot.head,
      derivationAuthority: { derivationContextId: snapshot.derivationContextId },
      admissionConfiguration: {
        defaultExecutor: {
          client: options.defaultExecutor ?? "esm",
          server: options.defaultExecutor ?? "esm",
        },
        interpreterProfile: "relaxed",
        ...(options.routing === undefined ? {} : { routing: options.routing }),
      },
    },
    material: {
      source: {
        files: authored.map((file) => ({
          path: file.path,
          bytes: new TextEncoder().encode(file.source),
        })),
      },
    },
  };
  const history = options.history ?? {
    readCatalogRecords: readFixtureCatalogRecords,
    readHistoryPage: () => Promise.reject(new Error("no accepted history")),
    loadAcceptedRevision: async () => loaded as never,
  };
  const planner = createProjectTemplateFillerV1({
    templates: {
      library: options.library ?? libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      ...(options.blueprints === undefined ? {} : { blueprints: options.blueprints }),
      ...(options.expressionLaunch === undefined
        ? {}
        : {
            expressionLaunch: async () => ({
              launch: options.expressionLaunch!,
              checker: "tsrs" as const,
            }),
          }),
    },
    ...(options.autoReprint === true ? { autoReprint: true } : {}),
    currentSnapshot: () => current,
    normalize: normalizeDraft,
    acceptedNormProject,
    history,
  });
  // The fillers plan text; the records it names are the NF's, which a test's cold parse resolves.
  const filler = registeringFillRecords(planner);
  // A host edit is a one-entry batch.
  const applyNfEdit = (request: { readonly edit: SourceTargetNfEditV1 }) =>
    filler.applyBatch({
      kind: "project",
      snapshot,
      batch: { entries: [{ kind: "nf-edit", nfEdit: request.edit }] },
    });
  return {
    filler,
    applyNfEdit,
    normalizeDraft,
    acceptedNormProject,
    move: () => {
      current = {
        ...snapshot,
        accepted: { ...accepted, acceptedRecordId: `aprr3_b3:${"c".repeat(32)}` },
      };
    },
  };
}

describe("application template fills", () => {
  it("places RecordList in a commented project component with exact printed positions and untouched bytes", async () => {
    const authored = files.map((file) =>
      file.path === "src/app.tsx"
        ? {
            ...file,
            source: `// stylesheet\nimport "./App.css";
// landing
export default function App() {
  const caption = /* inline caption */ "Projects";
  return <main>{/* content */}<h1>Projects</h1></main>;
}
`,
          }
        : file,
    );
    const { filler } = fixture(authored);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["title"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
            },
            placement: {
              kind: "jsx",
              path: "src/app.tsx",
              parent: { kind: "component", path: "src/app.tsx", name: "App" },
              placement: { kind: "last" },
            },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      // The record digest follows the template's version, which an unprinted slot change moves.
      const withoutDigest = (source: string | undefined) =>
        source?.replace(/ r:[0-9a-f]{32} /u, " r:<digest> ");
      expect(withoutDigest(result.files.find((file) => file.path === "src/app.tsx")?.source)).toBe(
        withoutDigest(
          readFileSync(
            new URL("./fixtures/covered-commented-app.tsx.txt", import.meta.url),
            "utf8",
          ),
        ),
      );
      expect(result.files.find((file) => file.path === "src/App.css")?.source).toBe(
        files[1]!.source,
      );
      expect(result.files.find((file) => file.path === "src/schema.ts")?.source).toBe(
        files[2]!.source,
      );
      expect(result.covered).toBe(true);
      const cold = await normalize(result.files);
      expect(cold.files).toHaveLength(3);
      // App gains the import and the use; the instance is a created module in src/components/.
      expect(result.executed.outcome.changed.map((row) => [row.path, row.created])).toEqual([
        ["src/app.tsx", false],
        ["src/components/projects-record-list.tsx", true],
      ]);
      for (const path of ["src/app.tsx", "src/components/projects-record-list.tsx"]) {
        const printed = result.executed.outcome.files.find((file) => file.path === path)!;
        const parsed = cold.files.find((file) => file.path === path)!;
        expect(deriveAuthenticatedAuthoredSiteRows({ files: [printed] }, cold)).toEqual(
          deriveAuthenticatedAuthoredSiteRows({ files: [parsed] }, cold),
        );
        expect(authenticatedSourceMapOccurrencesOf(printed)).toEqual(
          authenticatedSourceMapOccurrencesOf(parsed),
        );
        expect(sourceUseRowsV1(printed)).toEqual(sourceUseRowsV1(parsed));
        expect(authenticatedSourceCommentsOf(printed)).toEqual(
          authenticatedSourceCommentsOf(parsed),
        );
        expect(authenticatedInlineServerFunctionSitesOf(printed)).toEqual(
          authenticatedInlineServerFunctionSitesOf(parsed),
        );
      }
    } finally {
      await filler.close();
    }
  });
  it("issues optional-chain segment spans on the covered fill path as cold normalization does (#1077)", async () => {
    const authored = [
      ...files,
      {
        path: "src/Label.tsx",
        source:
          'import { hole } from "karst/templates";\n' +
          'export function Label() { const labels: Record<string, { label: string } | undefined> | undefined = { a: { label: "A" } }; ' +
          'const key = hole<string>("key"); return <b title={labels?.[key]?.label}>{labels?.[key]!.label}</b>; }',
      },
    ];
    const { filler } = fixture(authored);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { project: { path: "src/Label.tsx", export: "Label" } },
            name: "Shown",
            fills: { key: { kind: "literal", value: "a" } },
            placement: {
              kind: "jsx",
              path: "src/app.tsx",
              parent: { kind: "component", path: "src/app.tsx", name: "App" },
              placement: { kind: "last" },
            },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      expect(result.covered).toBe(true);
      const cold = await normalize(result.files);
      // The optional chains are in the instance's own module in src/components/.
      const printed = result.executed.outcome.files.find(
        (file) => file.path === "src/components/shown.tsx",
      )!;
      const parsed = cold.files.find((file) => file.path === "src/components/shown.tsx")!;
      expect(printed.nf).toEqual(parsed.nf);
      expect(deriveAuthenticatedAuthoredSiteRows({ files: [printed] }, cold)).toEqual(
        deriveAuthenticatedAuthoredSiteRows({ files: [parsed] }, cold),
      );
      expect(authenticatedSourceMapOccurrencesOf(printed)).toEqual(
        authenticatedSourceMapOccurrencesOf(parsed),
      );
      expect(sourceUseRowsV1(printed)).toEqual(sourceUseRowsV1(parsed));
    } finally {
      await filler.close();
    }
  });
  it("keeps keyed stateful project children and markers on the covered fill path", async () => {
    const authored = [
      ...files,
      {
        path: "src/Parent.tsx",
        source:
          'import { hole } from "karst/templates"; export function Parent() { return <div>{hole<JSX.Element>("child")}{hole<JSX.Element>("child")}</div>; }',
      },
      {
        path: "src/Child.tsx",
        source: "export function Child() { const count: number = 0; return <b>{count}</b>; }",
      },
    ];
    const { filler } = fixture(authored);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { project: { path: "src/Parent.tsx", export: "Parent" } },
            name: "Panel",
            instanceKey: "one",
            fills: {
              child: {
                kind: "child-template",
                key: "c:stable",
                template: { project: { path: "src/Child.tsx", export: "Child" } },
                fills: {},
              },
            },
            placement: {
              kind: "jsx",
              path: "src/app.tsx",
              parent: { kind: "component", path: "src/app.tsx", name: "App" },
              placement: { kind: "last" },
            },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      expect(result.covered).toBe(true);
      // The root and its members share the instance's own module in src/components/.
      const own = result.files.find((file) => file.path === "src/components/panel.tsx")!.source;
      expect(own).toContain("@template-instance i:one r:");
      expect(own).toContain("@template-instance-member i:one c:stable 0");
      expect(own).toContain("@template-instance-member i:one c:stable 1");
      expect(own).toContain("<PanelChild />");
      expect(own).toContain("<PanelChild2 />");
      const cold = await normalize(result.files);
      for (const path of ["src/app.tsx", "src/components/panel.tsx"])
        expect(cold.files.find((file) => file.path === path)!.nf).toEqual(
          result.executed.outcome.files.find((file) => file.path === path)!.nf,
        );
    } finally {
      await filler.close();
    }
  });

  it("creates a module from a covered fill and uses accepted schema on a dirty draft", async () => {
    const { filler, normalizeDraft, acceptedNormProject } = fixture();
    try {
      const source = files.map((file) =>
        file.path === "src/schema.ts"
          ? { ...file, source: file.source.replace('"projects"', '"draft_projects"') }
          : file,
      );
      const read = await filler.read({
        kind: "project",
        snapshot,
        source,
        template: { library: "RecordList" },
        fills: {},
      });
      expect(read.kind).toBe("read");
      if (read.kind !== "read") return;
      expect(
        read.slots.find((slot) => slot.id === "collection")?.candidates?.map((row) => row.value),
      ).toEqual(["projects"]);
      expect(normalizeDraft).toHaveBeenCalledExactlyOnceWith(
        source,
        expect.objectContaining({ snapshot }),
      );
      normalizeDraft.mockClear();
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        source: files.map((file) =>
          file.path === "src/app.tsx"
            ? { ...file, source: file.source.replace("Projects", "Draft") }
            : file,
        ),
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["title"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
            },
            placement: { kind: "module", path: "src/ProjectList.tsx" },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      expect(normalizeDraft).toHaveBeenCalledTimes(1);
      expect(acceptedNormProject).toHaveBeenCalledTimes(2);
      if (result.kind !== "applied") return;
      expect(result.files.find((file) => file.path === "src/app.tsx")?.source).toContain("Draft");
      expect(result.files.find((file) => file.path === "src/ProjectList.tsx")?.source).toContain(
        "export default function ProjectsRecordList",
      );
      expect((await normalize(result.files)).files).toHaveLength(3);
    } finally {
      await filler.close();
    }
  });
  it("names a fill around an unread import of the destination module, which normalization settles as a type binding", async () => {
    const authored = [
      ...files.map((file) =>
        file.path === "src/app.tsx"
          ? {
              ...file,
              source: `import { Legacy as ProjectsRecordList } from "./legacy";\n${file.source}`,
            }
          : file,
      ),
      { path: "src/legacy.tsx", source: "export function Legacy() { return <p>old</p>; }\n" },
    ];
    const { filler } = fixture(authored);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        source: authored,
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["title"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
            },
            placement: {
              kind: "jsx",
              path: "src/app.tsx",
              parent: { kind: "component", path: "src/app.tsx", name: "App" },
              placement: { kind: "last" },
            },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind !== "applied") return;
      const app = result.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(app).toContain('import { Legacy as ProjectsRecordList } from "./legacy";');
      expect(app).toMatch(/import \{ ProjectsRecordList2 \} from "\.\/components\//u);
      // app, schema, legacy and the created instance module normalize cold.
      expect((await normalize(result.files)).files).toHaveLength(4);
    } finally {
      await filler.close();
    }
  });
  it("reports how each module was written: a spliced module's diff against the text the fill started from, and a created module", async () => {
    const app = `import "./App.css";

export default function App() {
  return (
    <main>
      <h1>Projects</h1>
    </main>
  );
}
`;
    const authored = files.map((file) =>
      file.path === "src/app.tsx" ? { ...file, source: app } : file,
    );
    const { filler } = fixture(authored);
    const fills = {
      collection: { kind: "literal", value: "projects" },
      titleField: { kind: "field-path", path: ["title"] },
      detailField: { kind: "field-path", path: ["title"] },
      sortDescending: { kind: "literal", value: false },
      presentation: { kind: "literal", value: "table" },
    } as const;
    const inApp = {
      kind: "jsx",
      path: "src/app.tsx",
      parent: { kind: "component", path: "src/app.tsx", name: "App" },
      placement: { kind: "last" },
    } as const;
    try {
      // With the project's auto-reprint, the same fill prints the module whole.
      const whole = fixture(authored, { autoReprint: true });
      try {
        const reprinted = await whole.filler.applySet({
          kind: "project",
          snapshot,
          fills: [{ template: { library: "RecordList" }, fills, placement: inApp }],
        });
        if (reprinted.kind !== "applied") throw new Error(JSON.stringify(reprinted));
        expect(reprinted.modules).toMatchObject([
          { path: "src/app.tsx", change: "reprinted", reason: "auto-reprint" },
          { path: "src/components/projects-record-list.tsx", change: "created" },
        ]);
      } finally {
        await whole.filler.close();
      }
      // A clean project: the diff is against the accepted text.
      const clean = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [{ template: { library: "RecordList" }, fills, placement: inApp }],
      });
      if (clean.kind !== "applied") throw new Error(JSON.stringify(clean));
      expect(clean.modules).toMatchObject([
        { path: "src/app.tsx", change: "spliced", diff: expect.any(String) },
        { path: "src/components/projects-record-list.tsx", change: "created" },
      ]);
      const [spliced] = clean.modules;
      if (spliced?.change !== "spliced") throw new Error(JSON.stringify(clean.modules));
      expect(applyModuleDiff(app, spliced.diff)).toBe(
        clean.files.find((file) => file.path === "src/app.tsx")!.source,
      );
      // Every changed line is in the diff; the lines outside the changed units are not.
      const lines = spliced.diff.split("\n");
      expect(lines).toContain("+      <ProjectsRecordList />");
      expect(lines).toContain(
        '+import { ProjectsRecordList } from "./components/projects-record-list";',
      );
      expect(lines).toContain(' import "./App.css";');
      expect(lines).not.toContain('-import "./App.css";');

      // A dirty draft: the diff is against the draft's text, not the accepted text.
      const draftApp = app.replace("<h1>Projects</h1>", "<h1>Draft</h1>");
      const drafted = await filler.applySet({
        kind: "project",
        snapshot,
        source: authored.map((file) =>
          file.path === "src/app.tsx" ? { ...file, source: draftApp } : file,
        ),
        fills: [
          { template: { library: "RecordList" }, fills, placement: inApp },
          {
            template: { library: "RecordList" },
            name: "Listed",
            fills,
            placement: { kind: "module", path: "src/Listed.tsx" },
          },
        ],
      });
      if (drafted.kind !== "applied") throw new Error(JSON.stringify(drafted));
      expect(drafted.modules).toMatchObject([
        { path: "src/app.tsx", change: "spliced", diff: expect.any(String) },
        { path: "src/components/projects-record-list.tsx", change: "created" },
        { path: "src/Listed.tsx", change: "created" },
      ]);
      const [onDraft] = drafted.modules;
      if (onDraft?.change !== "spliced") throw new Error(JSON.stringify(drafted.modules));
      expect(applyModuleDiff(draftApp, onDraft.diff)).toBe(
        drafted.files.find((file) => file.path === "src/app.tsx")!.source,
      );
      expect(() => applyModuleDiff(app, onDraft.diff)).toThrow(/does not match/u);
    } finally {
      await filler.close();
    }
  });
  it("fills the UI Demo starter's layout: spliced, or printed whole while a comment follows its imports", async () => {
    const starter = [
      ...readStarter("ui-demo", CHECKOUT_STARTERS).files.map((file) => ({
        path: file.path,
        source: file.content,
      })),
      files.find((file) => file.path === "src/schema.ts")!,
    ];
    const fill = (authored: typeof starter) => async () => {
      const { filler } = fixture(authored);
      try {
        const result = await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "RecordList" },
              fills: {
                collection: { kind: "literal", value: "projects" },
                titleField: { kind: "field-path", path: ["title"] },
                detailField: { kind: "field-path", path: ["title"] },
                sortDescending: { kind: "literal", value: false },
                presentation: { kind: "literal", value: "table" },
              },
              placement: {
                kind: "jsx",
                path: "src/app.tsx",
                parent: { kind: "component", path: "src/app.tsx", name: "ExamplesLayout" },
                placement: { kind: "last" },
              },
            },
          ],
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return result;
      } finally {
        await filler.close();
      }
    };
    const created = { path: "src/components/projects-record-list.tsx", change: "created" };
    const app = starter.find((file) => file.path === "src/app.tsx")!.source;
    // A comment under the import block: the new import would land beside it, so the module prints whole.
    const noted = app.replace(/^(?=const EXAMPLES)/mu, "// The examples, in tab order.\n");
    expect(noted).not.toBe(app);
    expect(
      (
        await fill(
          starter.map((file) => (file.path === "src/app.tsx" ? { ...file, source: noted } : file)),
        )()
      ).modules,
    ).toMatchObject([
      { path: "src/app.tsx", change: "reprinted", reason: "guard:comment" },
      created,
    ]);

    // As shipped, only the licence header is a comment, above the imports: the module splices.
    const result = await fill(starter)();
    expect(result.modules).toMatchObject([
      { path: "src/app.tsx", change: "spliced", diff: expect.any(String) },
      created,
    ]);
    const [row] = result.modules;
    if (row?.change !== "spliced") throw new Error(JSON.stringify(result.modules));
    expect(applyModuleDiff(app, row.diff)).toBe(
      result.files.find((file) => file.path === "src/app.tsx")!.source,
    );
    // The fill's imports go to its own module: App only gains the root's import and its use, and no line is removed.
    expect(row.diff.split("\n").filter((line) => line.startsWith("-"))).toEqual([]);
    expect(row.diff.split("\n")).toContain(
      '+import { ProjectsRecordList } from "./components/projects-record-list";',
    );
    for (const file of starter)
      if (file.path !== "src/app.tsx")
        expect(result.files.find((row) => row.path === file.path)!.source, file.path).toBe(
          file.source,
        );
  }, 60_000);
  it("uses retained accepted NF for list, read, and catalog without normalizing accepted source", async () => {
    const { filler, normalizeDraft, acceptedNormProject } = fixture();
    try {
      expect((await filler.list({ kind: "project", snapshot })).kind).toBe("listed");
      expect(
        (
          await filler.read({
            kind: "project",
            snapshot,
            template: { library: "RecordList" },
            fills: {},
          })
        ).kind,
      ).toBe("read");
      const catalog = await filler.catalog({ kind: "project", snapshot });
      expect("kind" in catalog).toBe(false);
      if (!("kind" in catalog)) expect(catalog.list().kind).toBe("listed");
      expect(acceptedNormProject).toHaveBeenCalledTimes(3);
      expect(normalizeDraft).not.toHaveBeenCalled();
    } finally {
      await filler.close();
    }
  });
  it("refuses unavailable retained NF without normalizing accepted source or its dirty draft", async () => {
    const { filler, normalizeDraft, acceptedNormProject } = fixture();
    acceptedNormProject.mockResolvedValue({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          message: "Accepted NF unavailable",
          repair: { id: "report-system-fault", params: {} },
        },
      ],
    });
    try {
      expect(
        await filler.read({
          kind: "project",
          snapshot,
          source: files,
          template: { library: "RecordList" },
          fills: {},
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_INTERNAL_FAULT", message: "Accepted NF unavailable" }],
      });
      expect(normalizeDraft).not.toHaveBeenCalled();
    } finally {
      await filler.close();
    }
  });
  it("returns a dirty draft's user-fault normalization refusal from a fill and a catalog read, and keeps a system fault thrown", async () => {
    const { filler, normalizeDraft } = fixture();
    const source = [
      ...files,
      {
        path: "src/broken.ts",
        source: 'import { missing } from "./schema";\nexport const broken = missing;\n',
      },
    ];
    const fills = [
      {
        template: { library: "RecordList" },
        fills: {},
        placement: { kind: "module", path: "src/List.tsx" },
      },
    ] as const;
    const basis = { kind: "project", snapshot, source } as const;
    try {
      const refused = {
        kind: "refused",
        selector: snapshot.accepted,
        diagnostics: [
          {
            code: "KST_UNRESOLVED_IMPORT",
            fault: "user",
            message: expect.stringContaining('import "missing" from "./schema'),
            repair: { id: "fix-import", params: expect.objectContaining({ name: "missing" }) },
          },
        ],
      };
      expect(await filler.catalog(basis)).toMatchObject(refused);
      expect(await filler.applySet({ ...basis, fills })).toMatchObject(refused);
      // A system fault is not the draft's: neither a system-fault normalization error nor any other throw becomes a refusal.
      for (const fault of [
        new NormalizeError("KST_NORMALIZATION_INVARIANT_BROKEN", "internal normalization fault"),
        new TypeError("normalize failed"),
      ]) {
        normalizeDraft.mockRejectedValueOnce(fault);
        await expect(filler.catalog(basis)).rejects.toBe(fault);
        normalizeDraft.mockRejectedValueOnce(fault);
        await expect(filler.applySet({ ...basis, fills })).rejects.toBe(fault);
      }
    } finally {
      await filler.close();
    }
  });
  it("refuses a superseded accepted basis before filling", async () => {
    const { filler, move } = fixture();
    move();
    try {
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "RecordList" },
              fills: {},
              placement: { kind: "module", path: "src/List.tsx" },
            },
          ],
        }),
      ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }] });
    } finally {
      await filler.close();
    }
  });
  it("builds the ordinary roster and inline offsets directly from the covered fill printer", async () => {
    const { filler } = fixture();
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["title"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
            },
            placement: { kind: "module", path: "src/List.tsx" },
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const cold = await normalize(result.files);
      const printed = { ...cold, files: result.executed.outcome.files };
      expect(deriveAuthenticatedAuthoredSiteRows(printed)).toEqual(
        deriveAuthenticatedAuthoredSiteRows(cold),
      );
      for (const file of printed.files)
        expect(authenticatedInlineServerFunctionSitesOf(file)).toEqual(
          authenticatedInlineServerFunctionSitesOf(
            cold.files.find((candidate) => candidate.path === file.path)!,
          ),
        );
      for (const file of printed.files)
        expect(authenticatedSourceMapOccurrencesOf(file)).toEqual(
          authenticatedSourceMapOccurrencesOf(
            cold.files.find((candidate) => candidate.path === file.path)!,
          ),
        );
    } finally {
      await filler.close();
    }
  });
  it("refuses operations that escape project source without changing any files", async () => {
    const normalized = await normalize(files);
    expect(
      executeProjectNfOperationsOnV1(
        { selector: accepted, sourceOwner: "project", modules: files, normalized },
        [
          {
            kind: "module.create",
            path: "karst-programs/other/App.tsx",
            source: "export default function App() { return <main />; }",
          } as never,
        ],
        NO_CATALOG_RECORDS_V1,
      ),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
  });
});

describe("host element edits on project source (nf-edit)", () => {
  const app = `import { Show } from "solid-js";
import "./App.css";
const rows = ["a", "b"];
export default function App() { return <main><h1 class="old">Projects</h1><><b>a</b><b>b</b></><Show when={rows.length > 0} fallback={<p>None</p>}><em>Some</em></Show>{rows.map((row) => <i>{row}</i>)}</main>; }
`;
  /** The project with one RecordList instance, and the node handle of each element by its opening text. */
  async function project() {
    const placed = fixture(
      files.map((file) => (file.path === "src/app.tsx" ? { ...file, source: app } : file)),
    );
    let authored: readonly { path: string; source: string }[];
    try {
      const result = await placed.filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["title"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
            },
            placement: {
              kind: "jsx",
              path: "src/app.tsx",
              parent: { kind: "component", path: "src/app.tsx", name: "App" },
              placement: { kind: "last" },
            },
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      authored = result.files;
    } finally {
      await placed.filler.close();
    }
    const source = authored.find((file) => file.path === "src/app.tsx")!.source;
    const normalized = await normalize(authored);
    /** The element of module `path` (App unless given) whose source starts with `opening`, after `within`. */
    const element = (opening: string, within?: string, path = "src/app.tsx") => {
      const text = authored.find((file) => file.path === path)!.source;
      const rows = deriveAuthenticatedAuthoredSiteRows(
        { files: normalized.files.filter((file) => file.path === path) },
        normalized,
      );
      const from = within === undefined ? 0 : text.indexOf(within);
      const row = rows.find(
        (candidate) =>
          candidate.kind === "element" &&
          candidate.span.start >= from &&
          text.startsWith(opening, candidate.span.start),
      );
      if (row === undefined) throw new Error(`no element ${opening} in ${path}`);
      return {
        kind: "node" as const,
        path,
        id: row.contentId,
        occurrence: row.occurrencePath.map((step) => step.index),
      };
    };
    return { ...fixture([...authored]), authored, source, element };
  }
  // The RecordList instance placed in App lives in its own module.
  const OWN = "src/components/projects-record-list.tsx";
  const set = (target: ReturnType<Awaited<ReturnType<typeof project>>["element"]>) => ({
    kind: "jsx.property.set" as const,
    target,
    name: "class",
    valueExpression: '"text-lg"',
  });

  it("applies an attribute and a text to the accepted source and returns the changed module", async () => {
    const { filler, applyNfEdit, authored, element, normalizeDraft } = await project();
    try {
      const h1 = element("<h1");
      const applied = await applyNfEdit({
        edit: {
          operations: [
            set(h1),
            {
              kind: "jsx.content.set",
              target: h1,
              content: { kind: "text", text: "Welcome home!" },
            },
          ],
        },
      });
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.modules).toMatchObject([{ path: "src/app.tsx", change: "spliced" }]);
      const changed = applied.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(changed).toMatch(/<h1 class="text-lg">\s*Welcome home!\s*<\/h1>/u);
      // Every other module is the accepted text, and the result normalizes as ordinary source.
      expect(applied.files.filter((file) => file.path !== "src/app.tsx")).toEqual(
        authored.filter((file) => file.path !== "src/app.tsx"),
      );
      await expect(normalize(applied.files)).resolves.toBeDefined();
      expect(normalizeDraft).not.toHaveBeenCalled();
      // The values the element already has change no module.
      expect(
        await applyNfEdit({ edit: { operations: [{ ...set(h1), valueExpression: '"old"' }] } }),
      ).toEqual({ kind: "unchanged" });
      // An attribute value that holds an element is replaced whole: the element leaves the source.
      const replaced = await applyNfEdit({
        edit: {
          operations: [
            {
              ...set(element("<Show when={rows.length")),
              name: "fallback",
              valueExpression: '"None"',
            },
          ],
        },
      });
      if (replaced.kind !== "applied") throw new Error(JSON.stringify(replaced));
      const without = replaced.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(without).toContain('fallback="None"');
      expect(without).not.toContain("<p>None</p>");
      const sites = async (files: readonly { path: string; source: string }[]) =>
        deriveAuthenticatedAuthoredSiteRows(await normalize(files)).filter(
          (row) => row.kind === "element",
        ).length;
      expect(await sites(replaced.files)).toBe((await sites(authored)) - 1);
    } finally {
      await filler.close();
    }
  }, 60_000);

  it("refuses an element inside a template instance, one not proven to render once without scope all, and a draft basis", async () => {
    const { filler, applyNfEdit, source, element, authored } = await project();
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed" || listed.instances.length !== 1)
        throw new Error(JSON.stringify(listed));
      const instance = listed.instances[0]!;
      const owned = catalog.ownedDeclarations();
      if (owned.kind !== "owned") throw new Error(JSON.stringify(owned));
      expect(owned.declarations.map((row) => [row.instance, row.path, row.name])).toContainEqual([
        instance.id,
        OWN,
        instance.name,
      ]);
      // The RecordListView after the instance marker is inside a declaration the instance owns.
      const inside = element("<RecordListView", "@template-instance", OWN);
      // The project session reads an element's facts at the accepted basis.
      expect(catalog.elementFacts(element("<h1"))).toEqual({
        kind: "element",
        facts: {
          element: element("<h1"),
          tag: { kind: "intrinsic", tag: "h1" },
          attributes: [{ name: "class", spreadAfter: false, value: "string", text: "old" }],
          spread: false,
          content: { kind: "text", text: "Projects" },
          holder: {
            kind: "element",
            parent: element("<main"),
            children: expect.arrayContaining([element("<h1"), element("<Show when={rows.length")]),
          },
          writable: true,
          executor: "esm",
          renderScope: { scope: "once" },
        },
      });
      // A project module runs on the project's default executor unless its own directive says otherwise.
      const read = async (
        prologue: string,
        defaultExecutor: "esm" | "interpreter",
        check: (
          session: Exclude<
            Awaited<ReturnType<typeof filler.catalog>>,
            { readonly kind: "refused" }
          >,
          at: (opening: string) => ReturnType<typeof element>,
        ) => void,
      ) => {
        const files = authored.map((file) =>
          file.path === "src/app.tsx" ? { ...file, source: `${prologue}${file.source}` } : file,
        );
        const text = files.find((file) => file.path === "src/app.tsx")!.source;
        const rows = deriveAuthenticatedAuthoredSiteRows(await normalize(files));
        const at = (opening: string) => {
          const row = rows.find(
            (candidate) =>
              candidate.kind !== "statement" && text.startsWith(opening, candidate.span.start),
          )!;
          return {
            kind: "node" as const,
            path: "src/app.tsx",
            id: row.contentId,
            occurrence: row.occurrencePath.map((step) => step.index),
          };
        };
        const placed = fixture(files, { defaultExecutor });
        try {
          const session = await placed.filler.catalog({ kind: "project", snapshot });
          if ("kind" in session) throw new Error(JSON.stringify(session));
          check(session, at);
        } finally {
          await placed.filler.close();
        }
      };
      await read("", "interpreter", (session, at) =>
        expect(session.elementFacts(at("<h1"))).toMatchObject({
          kind: "element",
          facts: { executor: "interpreter" },
        }),
      );
      await read('"use interpreter";\n', "esm", (session, at) => {
        expect(session.elementFacts(at("<h1"))).toMatchObject({
          kind: "element",
          facts: { executor: "interpreter" },
        });
        // A declaration that holds no value the classifier may edit is none; a handle of another revision is read again.
        expect(session.declarationFacts(at("const rows"))).toEqual({ kind: "none" });
        expect(
          session.declarationFacts({ ...at("const rows"), id: `b3:${"0".repeat(32)}` }),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_SOURCE_TARGET_STALE",
              repair: { id: "reread-source-basis", params: { reason: "node-handle" } },
            },
          ],
        });
      });
      await read('"use esm";\n', "interpreter", (session, at) =>
        expect(session.elementFacts(at("<h1"))).toMatchObject({
          kind: "element",
          facts: { executor: "esm" },
        }),
      );
      // Both executor directives select none: admission's own refusal.
      await read('"use interpreter";\n"use esm";\n', "esm", (session, at) => {
        for (const facts of [
          session.elementFacts(at("<h1")),
          session.declarationFacts(at("const rows")),
        ]) {
          expect(facts).toMatchObject({
            kind: "refused",
            diagnostics: [
              {
                code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
                repair: {
                  id: "choose-supported-execution-profile",
                  params: { reason: "conflicting-execution-directives", modulePath: "src/app.tsx" },
                },
              },
            ],
          });
        }
      });
      expect(catalog.elementFacts(inside)).toMatchObject({
        kind: "element",
        facts: { instance: instance.id, writable: true },
      });
      expect(catalog.elementFacts(element("<i>"))).toMatchObject({
        kind: "element",
        facts: { renderScope: { scope: "repeated", reason: "loop" } },
      });
      // Solid renders the children of Show once; an element handed to it in an attribute is not proven.
      expect(catalog.elementFacts(element("<em", "<Show when={rows.length"))).toMatchObject({
        kind: "element",
        facts: { renderScope: { scope: "once" } },
      });
      expect(catalog.elementFacts(element("<p", "<Show when={rows.length"))).toMatchObject({
        kind: "element",
        facts: { renderScope: { scope: "unknown", reason: "handed" } },
      });
      expect(catalog.elementFacts({ ...element("<h1"), id: `b3:${"0".repeat(32)}` })).toMatchObject(
        { kind: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }] },
      );
      // A fragment has no properties and no single text: the executor's own refusal, not a stale handle.
      expect(catalog.elementFacts(element("<>", undefined, OWN))).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_OPERATION_INAPPLICABLE",
            repair: { id: "fix-source-operation", params: { reason: "jsx-form" } },
          },
        ],
      });
      // The batch's ownership guard reads the instance before the executor runs: this fragment is inside one.
      expect(
        await applyNfEdit({ edit: { operations: [set(element("<>", undefined, OWN))] } }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          { code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE", repair: { params: { reason: "inside" } } },
        ],
      });
      for (const scope of [undefined, "all" as const]) {
        expect(
          await applyNfEdit({
            edit: { operations: [set(inside)], ...(scope === undefined ? {} : { scope }) },
          }),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
              fault: "user",
              repair: {
                id: "edit-template-instance",
                params: { instance: instance.id, path: OWN },
              },
            },
          ],
        });
      }
      expect(source).not.toContain("@template-instance");

      const each = element("<i>");
      expect(await applyNfEdit({ edit: { operations: [set(each)] } })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_EDIT_SCOPE_AMBIGUOUS",
            fault: "user",
            repair: {
              id: "confirm-element-edit-scope",
              params: { path: "src/app.tsx", scope: "repeated", reason: "loop" },
            },
          },
        ],
      });
      const all = await applyNfEdit({ edit: { operations: [set(each)], scope: "all" } });
      expect(
        all.kind === "applied" && all.files.find((file) => file.path === "src/app.tsx")!.source,
      ).toContain('<i class="text-lg">');

      // A draft has no accepted nodes to name: the session's check runs the write at its basis.
      const drafted = await filler.catalog({
        kind: "project",
        snapshot,
        source: [
          ...authored.filter((file) => file.path !== "src/app.tsx"),
          { path: "src/app.tsx", source },
        ],
      });
      if ("kind" in drafted) throw new Error(JSON.stringify(drafted));
      expect(await drafted.check({ nfEdit: { operations: [set(element("<h1"))] } })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_DRAFT_TURN_WRITE_REFUSED",
            repair: { params: { tool: "application_write" } },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  }, 60_000);
});

describe("host collection field adds on project source (nf-edit)", () => {
  const add = (
    path: string,
    collection: string,
    fields: readonly { readonly name: string; readonly [member: string]: unknown }[],
  ) =>
    ({
      kind: "collection.field.add" as const,
      module: { kind: "module" as const, path },
      collection,
      fields,
    }) as never;

  it("adds fields to a hand-written collection and refuses a collection a template instance declares", async () => {
    const placed = fixture(files);
    let authored: readonly { path: string; source: string }[];
    try {
      const applied = await placed.applyNfEdit({
        edit: {
          operations: [
            add("src/schema.ts", "projects", [
              { name: "phone", type: "text" },
              { name: "rank", default: 0, required: true, type: "number" },
            ]),
          ],
        },
      });
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.modules).toMatchObject([{ path: "src/schema.ts" }]);
      expect(applied.files.find((file) => file.path === "src/schema.ts")!.source).toContain(
        'collection("projects", { title: { type: "text", required: true }, phone: { type: "text" }, rank: { type: "number", required: true, default: 0 } })',
      );
      expect(applied.files.filter((file) => file.path !== "src/schema.ts")).toEqual(
        files.filter((file) => file.path !== "src/schema.ts"),
      );
      await expect(normalize(applied.files)).resolves.toBeDefined();
      // The executor's refusal reaches the caller with its reason.
      expect(
        await placed.applyNfEdit({
          edit: {
            operations: [
              add("src/schema.ts", "projects", [{ name: "due", type: "date", required: true }]),
            ],
          },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_COLLECTION_FIELD_ADD_REFUSED",
            repair: {
              id: "fix-collection-field",
              params: {
                path: "src/schema.ts",
                collection: "projects",
                reason: "required-without-default",
                field: "due",
              },
            },
          },
        ],
      });
      const filled = await placed.filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "Tasks" },
            fills: {},
            placement: { kind: "module", path: "src/Tasks.ts", export: "named" },
          },
        ],
      });
      if (filled.kind !== "applied") throw new Error(JSON.stringify(filled));
      authored = filled.files;
    } finally {
      await placed.filler.close();
    }
    const { filler, applyNfEdit } = fixture([...authored]);
    try {
      // The instance owns its declaration; the hand-written one beside it still takes a field.
      expect(
        await applyNfEdit({
          edit: { operations: [add("src/Tasks.ts", "task", [{ name: "note", type: "text" }])] },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE",
            repair: {
              id: "edit-template-instance",
              params: { instance: expect.any(String), path: "src/Tasks.ts", collection: "task" },
            },
          },
        ],
      });
      expect(
        await applyNfEdit({
          edit: {
            operations: [add("src/schema.ts", "projects", [{ name: "phone", type: "text" }])],
          },
        }),
      ).toMatchObject({ kind: "applied" });
    } finally {
      await filler.close();
    }
  }, 60_000);
});

// The classifier saves its several-targets round as one such batch.
describe("host batches of updates and element edits on project source", () => {
  // Home is the page at `/` of the app's Router table, which the fills' pages join.
  const app = `import { createRouter } from "@solidjs/router";
import { Badge } from "./Badge";
import "./App.css";
function Home() { return <main><h1 class="old">Projects</h1><div><Badge /></div></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`;
  const authoredFiles = [
    ...files.map((file) => (file.path === "src/app.tsx" ? { ...file, source: app } : file)),
    {
      path: "src/Badge.tsx",
      source: 'export function Badge() { return <b class="tag">New</b>; }\n',
    },
    { path: "src/labels.ts", source: 'export const GREETING = "hi";\n' },
    // A project template whose slot takes a project export by reference.
    {
      path: "src/Ref.tsx",
      source:
        'import { hole } from "karst/templates";\nexport function Ref() { const value: unknown = hole<unknown>("source", { kind: "external-reference" }); return <p>{String(value)}</p>; }\n',
    },
  ];
  const inApp = {
    kind: "jsx" as const,
    path: "src/app.tsx",
    parent: { kind: "component" as const, path: "src/app.tsx", name: "Home" },
    placement: { kind: "last" as const },
  };
  const listFills = {
    collection: { kind: "literal" as const, value: "projects" },
    titleField: { kind: "field-path" as const, path: ["title"] },
    detailField: { kind: "field-path" as const, path: ["title"] },
    sortDescending: { kind: "literal" as const, value: false },
    presentation: { kind: "literal" as const, value: "table" },
  };
  type Sources = readonly { readonly path: string; readonly source: string }[];
  type Entries = readonly ApplicationOperationV1[];
  type Handle = {
    readonly kind: "node";
    readonly path: string;
    readonly id: string;
    readonly occurrence: number[];
  };
  /** The node handle of the element of `path` whose source starts with `opening`. */
  async function elementsOf(authored: Sources) {
    const normalized = await normalize(authored);
    return (path: string, opening: string): Handle => {
      const source = authored.find((file) => file.path === path)!.source;
      const rows = deriveAuthenticatedAuthoredSiteRows(
        { files: normalized.files.filter((file) => file.path === path) },
        normalized,
      );
      const row = rows.find(
        (candidate) =>
          candidate.kind === "element" && source.startsWith(opening, candidate.span.start),
      );
      if (row === undefined) throw new Error(`no element ${opening} in ${path}`);
      return {
        kind: "node",
        path,
        id: row.contentId,
        occurrence: row.occurrencePath.map((step) => step.index),
      };
    };
  }
  /** Every template instance and assembly of `authored`, as its accepted source reads. */
  async function catalogOf(authored: Sources) {
    const { filler } = fixture([...authored]);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const list = catalog.instances({ kind: "list" });
      if (list.kind !== "listed") throw new Error(JSON.stringify(list));
      const instances = list.instances.map((row) => {
        const read = catalog.instances({ kind: "read", id: row.id });
        if (read.kind !== "read") throw new Error(JSON.stringify(read));
        return {
          id: row.id,
          item: row.item,
          name: row.name,
          path: row.path,
          part: row.assembly?.part,
          assembly: row.assembly?.id,
          record: read.instance.record,
          status: row.status,
        };
      });
      return {
        instances,
        lists: instances.filter((row) => row.item.endsWith("RecordList") && row.part === undefined),
        part: (part: string) => instances.find((row) => row.part === part)!,
      };
    } finally {
      await filler.close();
    }
  }
  /**
   * `authored` with two RecordList instances and one `Ref` instance placed in Home: constant input,
   * so it is filled once per file.
   */
  let placedOnce: ReturnType<typeof placeProject> | undefined;
  const placedProject = () => (placedOnce ??= placeProject());
  async function placeProject() {
    const placed = fixture(authoredFiles);
    try {
      const result = await placed.filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          { template: { library: "RecordList" }, fills: listFills, placement: inApp },
          { template: { library: "RecordList" }, fills: listFills, placement: inApp },
          {
            template: { project: { path: "src/Ref.tsx", export: "Ref" } },
            name: "Shown",
            fills: {
              source: { kind: "external-reference", module: "src/labels.ts", export: "GREETING" },
            },
            placement: inApp,
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const authored: Sources = result.files;
      const catalog = await catalogOf(authored);
      return {
        authored,
        element: await elementsOf(authored),
        lists: catalog.lists,
        ref: catalog.instances.find((row) => row.name === "Shown")!,
      };
    } finally {
      await placed.filler.close();
    }
  }
  /** The placed project with a fresh filler over it; the caller closes the filler. */
  async function project() {
    const base = await placedProject();
    return { ...fixture([...base.authored]), ...base };
  }
  const sorted = (id: string, value = true) => ({
    kind: "instance.update" as const,
    id: id,
    changes: { fills: { sortDescending: { kind: "literal" as const, value } } },
  });
  const classed = (target: Handle, value = "text-lg", all = false) => ({
    kind: "nf-edit" as const,
    nfEdit: {
      operations: [
        {
          kind: "jsx.property.set" as const,
          target,
          name: "class",
          valueExpression: JSON.stringify(value),
        },
      ],
      ...(all ? { scope: "all" as const } : {}),
    },
  });
  const byPath = (sources: Sources) =>
    Object.fromEntries(sources.map((file) => [file.path, file.source]));
  /** The projection's node id of an instance root: a root placed in Home lives in its own `src/` module. */
  const rootOf = (row: { readonly path: string; readonly name: string }) =>
    `decl:${row.path.slice("src/".length, -".tsx".length)}#${row.name}` as const;
  /** The projection facts of `authored`, as the coordinator passes them: a lite projection of its accepted NF, with its catalog when `catalog` is set. */
  async function factsOf(authored: Sources, catalog = false) {
    const norm = await normalize(authored);
    const roster = authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "batch",
        walEpoch: "epoch",
        seq: 0,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
      rows: deriveAuthenticatedAuthoredSiteRows(norm),
    });
    const facts = createSourceFactsV1({
      roster,
      sourceComments: norm.files.flatMap((file) =>
        file.sourceComments === undefined ? [] : [file.sourceComments],
      ),
      norm,
    });
    return applicationBatchFactsV1(
      deriveApplicationProjectionV1({
        facts,
        norm,
        collections: applicationProjectionCollectionsV1(norm),
        ...(catalog ? { catalog: await sessionCatalogOf(authored) } : {}),
      }),
    );
  }
  /** The catalog inputs of the projection, as a project target's session reads them. */
  async function sessionCatalogOf(authored: Sources) {
    const { filler } = fixture([...authored]);
    try {
      const session = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in session) throw new Error(JSON.stringify(session));
      const collections = session.collections(),
        owned = session.ownedDeclarations();
      const listed = session.instances({ kind: "list" }),
        assemblies = session.instances({ kind: "assembly-list" });
      if (
        collections.kind !== "collections" ||
        owned.kind !== "owned" ||
        listed.kind !== "listed" ||
        assemblies.kind !== "assemblies"
      )
        throw new Error("catalog lists refused");
      return {
        collections: collections.collections,
        owned: owned.declarations,
        instances: listed.instances,
        assemblies: assemblies.assemblies,
      };
    } finally {
      await filler.close();
    }
  }

  it("saves two template-instance updates as one covered batch, and an element edit beside one as an uncovered batch that keeps its catalog evidence", async () => {
    const { filler, authored, element, lists, normalizeDraft } = await project();
    try {
      expect(lists).toHaveLength(2);
      const both = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [sorted(lists[0]!.id), sorted(lists[1]!.id)] },
      });
      if (both.kind !== "applied") throw new Error(JSON.stringify(both));
      // Each list placed in Home lives in its own module, which its update rewrites.
      const listPaths = lists.map((row) => row.path).sort();
      expect(listPaths).toEqual([
        "src/components/projects-record-list.tsx",
        "src/components/projects-record-list2.tsx",
      ]);
      expect(both).toMatchObject({
        covered: true,
        entries: [{ changed: true }, { changed: true }],
        modules: listPaths.map((path) => ({ path })),
      });
      expect(both.catalogEvidence).toBeDefined();
      const after = await catalogOf(both.files);
      expect(
        after.lists.map((row) => [row.status.integrity, row.record.fills.sortDescending]),
      ).toEqual([
        ["clean", { kind: "literal", value: true }],
        ["clean", { kind: "literal", value: true }],
      ]);
      expect(both.files.filter((file) => !listPaths.includes(file.path))).toEqual(
        authored.filter((file) => !listPaths.includes(file.path)),
      );
      expect(normalizeDraft).not.toHaveBeenCalled();

      // An element operation makes the batch untrusted: ordinary source for the gate, with the catalog entry's evidence.
      const mixed = [classed(element("src/app.tsx", "<h1")), sorted(lists[0]!.id)];
      const edited = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: mixed },
      });
      if (edited.kind !== "applied") throw new Error(JSON.stringify(edited));
      expect(edited).toMatchObject({
        covered: false,
        entries: [{ changed: true }, { changed: true }],
      });
      expect(edited.catalogEvidence).toBeDefined();
      const source = edited.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(source).toContain('<h1 class="text-lg">');
      const one = await catalogOf(edited.files);
      expect(
        one.lists.map((row) => [
          row.status.integrity,
          (row.record.fills.sortDescending as { value: boolean }).value,
        ]),
      ).toEqual([
        ["clean", true],
        ["clean", false],
      ]);
      // Every entry names nodes of the accepted source: the other order is the same source.
      const reversed = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [...mixed].reverse() },
      });
      expect(reversed.kind === "applied" && byPath(reversed.files)).toEqual(byPath(edited.files));

      // An entry that changes no module is left out and keeps its index; a set of them is unchanged.
      const partly = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [sorted(lists[0]!.id, false), classed(element("src/app.tsx", "<h1"))] },
      });
      expect(partly).toMatchObject({
        kind: "applied",
        covered: false,
        entries: [{ changed: false }, { changed: true }],
      });
      // No catalog entry changed a module, so there is no catalog evidence to issue.
      expect(partly.kind === "applied" && partly.catalogEvidence).toBeUndefined();
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [sorted(lists[0]!.id, false), classed(element("src/app.tsx", "<h1"), "old")],
          },
        }),
      ).toEqual({ kind: "unchanged" });
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("edits an element and one inside it with the same result in either order", async () => {
    const { filler, element } = await project();
    try {
      const outer = classed(element("src/app.tsx", "<main"), "wide");
      const inner = {
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [
            {
              kind: "jsx.content.set" as const,
              target: element("src/app.tsx", "<h1"),
              content: { kind: "text" as const, text: "Welcome home!" },
            },
          ],
        },
      };
      const first = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [outer, inner] },
      });
      if (first.kind !== "applied") throw new Error(JSON.stringify(first));
      expect(first.files.find((file) => file.path === "src/app.tsx")!.source).toMatch(
        /<main class="wide">\s*<h1 class="old">\s*Welcome home!\s*<\/h1>/u,
      );
      const second = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [inner, outer] },
      });
      expect(second.kind === "applied" && byPath(second.files)).toEqual(byPath(first.files));
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("refuses an element edit whose element another entry replaces, in either order (KST_BATCH_CONFLICT element-replaced)", async () => {
    const shown = files.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: `import { Show } from "solid-js";
export default function App() { return <main><Show when={true} fallback={<p class="old">Loading</p>}><h1>Projects</h1></Show></main>; }
`,
          },
    );
    const { filler, applyNfEdit } = fixture(shown);
    try {
      const element = await elementsOf(shown);
      // The paragraph is the fallback's value; the user agreed to change it wherever it shows.
      const paragraph = classed(element("src/app.tsx", "<p"), "text-lg", true);
      // Setting the fallback replaces its value, the paragraph with it.
      const fallback = {
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [
            {
              kind: "jsx.property.set" as const,
              target: element("src/app.tsx", "<Show"),
              name: "fallback",
              valueExpression: '"None"',
            },
          ],
          scope: "all" as const,
        },
      };
      // The paragraph lies in the attribute value the fallback entry sets: refused before planning, whichever comes first; so is a
      // remove of it, which applied first would pass unseen.
      const removed = {
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [{ kind: "jsx.remove" as const, target: element("src/app.tsx", "<p") }],
          scope: "all" as const,
        },
      };
      for (const edited of [paragraph, removed]) {
        for (const entries of [
          [edited, fallback],
          [fallback, edited],
        ]) {
          const index = entries.indexOf(edited);
          expect(
            await filler.applyBatch({ kind: "project", snapshot, batch: { entries: entries } }),
            `${edited.nfEdit.operations[0]!.kind} at ${index}`,
          ).toMatchObject({
            kind: "refused",
            entries: [index],
            diagnostics: [
              {
                code: "KST_BATCH_CONFLICT",
                fault: "user",
                message: expect.stringContaining(
                  `Entry ${index} edits an element held in the value of attribute fallback that entry ${1 - index} sets`,
                ),
                repair: {
                  id: "fix-batch-conflict",
                  params: { reason: "element-replaced", entries: [index] },
                },
              },
            ],
          });
        }
      }
      // Each edit alone is applied.
      for (const entry of [paragraph, fallback])
        expect(await applyNfEdit({ edit: entry.nfEdit })).toMatchObject({ kind: "applied" });
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("saves a remove and a property edit in either order, refuses a move into a removed element before saving, and checks an edit without saving", async () => {
    const shown = files.map((file) =>
      file.path !== "src/app.tsx"
        ? file
        : {
            ...file,
            source: `import "./App.css";
const PAGE = 20;
function Side() { return <aside class="side">Side</aside>; }
export default function App() {
  const count = 1;
  function onAdd() { return count + 1; }
  return <main><section class="box"><p class="old">Hello</p></section><button class="add" onClick={onAdd}>Add</button><b class="count">{count}</b><Side /><span>{PAGE}</span></main>;
}
`,
          },
    );
    const { filler, applyNfEdit } = fixture(shown);
    try {
      const element = await elementsOf(shown);
      const at = (opening: string) => element("src/app.tsx", opening);
      const remove = (target: Handle) => ({
        kind: "nf-edit" as const,
        nfEdit: { operations: [{ kind: "jsx.remove" as const, target }] },
      });
      const move = (target: Handle, parent: Handle) => ({
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [
            { kind: "jsx.move" as const, target, parent, placement: { kind: "last" as const } },
          ],
        },
      });
      // Independent targets: the same source whichever entry comes first; the handler the button read stays.
      const applied = [];
      for (const entries of [
        [remove(at("<button")), classed(at("<p"))],
        [classed(at("<p")), remove(at("<button"))],
      ]) {
        const result = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: entries },
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        expect(result.entries).toEqual([{ changed: true }, { changed: true }]);
        applied.push(result.files.find((file) => file.path === "src/app.tsx")!.source);
      }
      expect(applied[0]).toBe(applied[1]);
      expect(applied[0]).not.toContain("<button");
      expect(applied[0]).toContain('<p class="text-lg">');
      expect(applied[0]).toContain("function onAdd()");
      // A move into an element another entry removes, in either order.
      const into = [remove(at("<section")), move(at("<b class"), at("<section"))];
      for (const entries of [into, [...into].reverse()]) {
        expect(
          await filler.applyBatch({ kind: "project", snapshot, batch: { entries: entries } }),
        ).toMatchObject({
          kind: "refused",
          entries: [0, 1],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              repair: {
                id: "fix-batch-conflict",
                params: { reason: "move-destination", entries: [0, 1], path: "src/app.tsx" },
              },
            },
          ],
        });
      }
      // Beside an element inside it too.
      const beside = {
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [
            {
              kind: "jsx.move" as const,
              target: at("<b class"),
              parent: at("<section"),
              placement: { kind: "before" as const, sibling: at("<p") },
            },
          ],
        },
      };
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [into[0]!, beside] },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          { code: "KST_BATCH_CONFLICT", repair: { params: { reason: "move-destination" } } },
        ],
      });
      // Check mode at the catalog session's basis: what a save would answer, and nothing prepared.
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      expect(await catalog.check({ nfEdit: remove(at("<button")).nfEdit })).toMatchObject({
        kind: "checked",
        changed: true,
        unreferenced: [{ path: "src/app.tsx", component: "App", names: ["onAdd"] }],
      });
      // The count reads a local of App, which Side does not reach.
      expect(
        await catalog.check({ nfEdit: move(at("<b class"), at("<aside")).nfEdit }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          { code: "KST_EDIT_OPERATION_REFUSED", repair: { params: { reason: "capture" } } },
        ],
      });
      expect(await catalog.check({ batch: into })).toMatchObject({
        kind: "refused",
        entries: [0, 1],
        diagnostics: [{ code: "KST_BATCH_CONFLICT" }],
      });
      // A module-level value changes every read of it: scope all.
      const rows = deriveAuthenticatedAuthoredSiteRows(await normalize(shown));
      const source = shown.find((file) => file.path === "src/app.tsx")!.source;
      const declared = rows.find(
        (row) => row.kind === "declaration" && source.startsWith("const PAGE", row.span.start),
      )!;
      const facts = catalog.declarationFacts({
        kind: "node",
        path: "src/app.tsx",
        id: declared.contentId,
        occurrence: declared.occurrencePath.map((step) => step.index),
      });
      if (facts.kind !== "declaration") throw new Error(JSON.stringify(facts));
      const value = {
        operations: [
          { kind: "expression.replace" as const, target: facts.facts.literal, source: "5" },
        ],
      };
      expect(await applyNfEdit({ edit: value })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_EDIT_SCOPE_AMBIGUOUS",
            repair: { params: { path: "src/app.tsx", scope: "module", reason: "module-level" } },
          },
        ],
      });
      const all = await applyNfEdit({ edit: { ...value, scope: "all" } });
      expect(
        all.kind === "applied" && all.files.find((file) => file.path === "src/app.tsx")!.source,
      ).toContain("const PAGE = 5;");
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("refuses an edit that reaches template instance code through a mount reference or a declaration a move carries along, and reads a move where the batch put it", async () => {
    const marker = (id: string) =>
      instanceMarker({
        fills: {},
        id,
        item: "library:RecordList",
        seal: `b3:${"1".repeat(32)}`,
        version: `v:${"2".repeat(32)}`,
      });
    const shown = [
      ...files.map((file) =>
        file.path !== "src/app.tsx"
          ? file
          : {
              ...file,
              source:
                `import "./App.css";
import { Panel } from "./Panel";
${marker("i:label")}
const LABEL = "label";
${marker("i:shared")}
const SHARED = "shared";
const SHOWN = true;
${marker("i:owned")}
function Owned(props: { n: number; slot?: unknown; children?: unknown }) { return <b class="owned"><s class="owned-inner">o</s>{props.n}</b>; }
function Twice() { return <q class="twice">t</q>; }
export default function App() {
  return <main><section class="box"><Owned n={3} slot={<em class="slot">s</em>}><u class="child">c</u></Owned></section>` +
                `<p class="label">{LABEL}</p><p class="shared">{SHARED}</p><i class="also">{SHARED}</i><p class="free"><kbd class="inner">x</kbd></p>` +
                `<span class="shown">{SHOWN ? <Owned n={1} /> : null}</span><><s class="frag">f</s></><Twice /><Twice /><div class="x">{banner()}</div><Panel /></main>;
}
function banner() { return <Owned n={5} />; }
`,
            },
      ),
      {
        path: "src/Panel.tsx",
        source: 'export function Panel() { return <div class="panel">panel</div>; }\n',
      },
    ];
    const { filler, applyNfEdit } = fixture(shown);
    try {
      const normalized = await normalize(shown);
      /** Each node of `path` that `matches`, in source order, as a node handle. */
      const nodes = (path: string, matches: (node: NormNode) => boolean): readonly Handle[] => {
        const found: Handle[] = [];
        const walk = (here: NormNode, occurrence: number[]): void => {
          if (matches(here)) found.push({ kind: "node", path, id: here.id, occurrence });
          here.children.forEach((child, slot) => walk(child, [...occurrence, slot]));
        };
        walk(normalized.files.find((file) => file.path === path)!.nf, []);
        return found;
      };
      const at = (name: string, path = "src/app.tsx") =>
        nodes(
          path,
          (here) =>
            Element.is(here) &&
            Element.attrs(here).some(
              (attr) =>
                Attr.is(attr) &&
                Attr.name(attr) === "class" &&
                StrLit.is(Attr.value(attr)) &&
                StrLit.value(Attr.value(attr) as never) === name,
            ),
        )[0]!;
      const edit = (operation: unknown, scope?: "all") =>
        ({ operations: [operation], ...(scope === undefined ? {} : { scope }) }) as never;
      const entry = (operation: unknown, scope?: "all") => ({
        kind: "nf-edit" as const,
        nfEdit: edit(operation, scope),
      });
      const move = (target: Handle, parent: Handle, sibling?: Handle) => ({
        kind: "jsx.move",
        target,
        parent,
        placement: sibling === undefined ? { kind: "last" } : { kind: "before", sibling },
      });
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const refusal = (instance: string, message: string) => ({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
            message: expect.stringContaining(message),
            repair: { id: "edit-template-instance", params: { instance, path: "src/app.tsx" } },
          },
        ],
      });
      const panel = at("panel", "src/Panel.tsx");
      // A move to another module carries LABEL along and exports SHARED: alone and in a batch.
      expect(await applyNfEdit({ edit: edit(move(at("label"), panel), "all") })).toMatchObject(
        refusal("i:label", "move to src/Panel.tsx"),
      );
      expect(await catalog.check({ nfEdit: edit(move(at("shared"), panel), "all") })).toMatchObject(
        refusal("i:shared", "would export"),
      );
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [classed(at("also")), entry(move(at("label"), panel), "all")] },
        }),
      ).toMatchObject({ ...refusal("i:label", "move to"), entries: [1] });
      expect(
        await catalog.check({
          batch: [classed(at("also")), entry(move(at("shared"), panel), "all")],
        }),
      ).toMatchObject({ ...refusal("i:shared", "would export"), entries: [1] });
      // Unowned code moves: an element to another module, a fragment, and a batch checks without saving.
      expect(await catalog.check({ nfEdit: edit(move(at("free"), panel), "all") })).toMatchObject({
        kind: "checked",
        changed: true,
        operations: [{ refs: [{ path: "src/Panel.tsx" }] }],
      });
      const fragment = nodes("src/app.tsx", (here) => Fragment.is(here))[0]!;
      expect(await applyNfEdit({ edit: edit(move(fragment, at("free"))) })).toMatchObject({
        kind: "applied",
      });
      expect(
        await catalog.check({ batch: [classed(at("also")), entry(move(fragment, at("free")))] }),
      ).toMatchObject({
        kind: "checked",
        changed: true,
        entries: [{ changed: true }, { changed: true }],
        modules: [{ path: "src/app.tsx" }],
      });
      // Inside a mount reference (a value of its attribute, its attribute's JSX, its children), and code that holds one.
      const three = nodes(
        "src/app.tsx",
        (here) => NumLit.is(here) && Number(here.atoms[0]) === 3,
      )[0]!;
      const mount = nodes(
        "src/app.tsx",
        (here) => Element.is(here) && Element.tag(here) === "Owned",
      )[1]!;
      const condition = nodes("src/app.tsx", (here) => here.kind === "Cond")[0]!;
      expect(mount.occurrence.slice(0, -1)).toEqual(condition.occurrence);
      for (const operation of [
        { kind: "expression.replace", target: three, source: "4" },
        move(at("free"), at("slot")),
        move(at("free"), at("child")),
      ]) {
        expect(
          await applyNfEdit({ edit: edit(operation, "all") }),
          JSON.stringify(operation),
        ).toMatchObject(refusal("i:owned", "inside the reference"));
      }
      for (const operation of [
        { kind: "jsx.remove", target: at("box") },
        move(at("box"), panel),
        move(at("box"), at("free")),
        { kind: "expression.replace", target: condition, source: "null" },
      ]) {
        expect(
          await applyNfEdit({ edit: edit(operation, "all") }),
          JSON.stringify(operation),
        ).toMatchObject(refusal("i:owned", "holds the reference"));
      }
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [classed(at("also")), entry({ kind: "jsx.remove", target: at("box") }, "all")],
          },
        }),
      ).toMatchObject({ ...refusal("i:owned", "holds the reference"), entries: [1] });
      // A move's destination parent, or its sibling, in instance code.
      for (const operation of [
        move(at("free"), at("owned")),
        move(at("free"), at("owned"), at("owned-inner")),
      ]) {
        expect(await applyNfEdit({ edit: edit(operation) })).toMatchObject(
          refusal("i:owned", "inside template instance i:owned"),
        );
        expect(
          await filler.applyBatch({
            kind: "project",
            snapshot,
            batch: { entries: [classed(at("also")), entry(operation)] },
          }),
        ).toMatchObject({
          kind: "refused",
          entries: [1],
          diagnostics: [
            {
              code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
              repair: { params: { instance: "i:owned" } },
            },
          ],
        });
      }
      // A destination in a component used twice asks scope all, alone and in a batch.
      expect(await applyNfEdit({ edit: edit(move(at("free"), at("twice"))) })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_EDIT_SCOPE_AMBIGUOUS",
            message: expect.stringContaining("The place the element moves to"),
            repair: { params: { path: "src/app.tsx", scope: "repeated", reason: "uses" } },
          },
        ],
      });
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [classed(at("also")), entry(move(at("free"), at("twice")))] },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [
          {
            code: "KST_EDIT_SCOPE_AMBIGUOUS",
            repair: { params: { scope: "repeated", reason: "uses" } },
          },
        ],
      });
      expect(await applyNfEdit({ edit: edit(move(at("free"), at("twice")), "all") })).toMatchObject(
        { kind: "applied" },
      );
      // An element inside one another entry moves to another module, in either order.
      const away = [entry(move(at("free"), panel), "all"), classed(at("inner"))];
      for (const entries of [away, [...away].reverse()]) {
        const index = entries.indexOf(away[1]!);
        expect(
          await filler.applyBatch({ kind: "project", snapshot, batch: { entries: entries } }),
        ).toMatchObject({
          kind: "refused",
          entries: [index],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              message: expect.stringContaining(
                `Entry ${index} edits an element that entry ${1 - index} moves to another module`,
              ),
              repair: { params: { reason: "element-moved", entries: [index] } },
            },
          ],
        });
      }
      // A declaration the move carries along holds a mount reference.
      expect(await applyNfEdit({ edit: edit(move(at("x"), panel), "all") })).toMatchObject(
        refusal("i:owned", "holds the reference"),
      );
      // The entry that took the node is named, past an entry that only edits an element around it.
      const main = nodes(
        "src/app.tsx",
        (here) => Element.is(here) && Element.tag(here) === "main",
      )[0]!;
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [
              classed(main),
              entry({ kind: "jsx.remove", target: at("free") }),
              classed(at("inner")),
            ],
          },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [2],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            message: expect.stringContaining("Entry 2 edits an element that entry 1 removes"),
            repair: { params: { reason: "element-replaced" } },
          },
        ],
      });
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [classed(main), entry(move(at("free"), panel), "all"), classed(at("inner"))],
          },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [2],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            message: expect.stringContaining(
              "Entry 2 edits an element that entry 1 moves to another module",
            ),
            repair: { params: { reason: "element-moved" } },
          },
        ],
      });
      // A target inside an element another entry removes, in either order; the other entry is named.
      const gone = [entry({ kind: "jsx.remove", target: at("free") }), classed(at("inner"))];
      for (const entries of [gone, [...gone].reverse()]) {
        const index = entries.indexOf(gone[1]!);
        expect(
          await filler.applyBatch({ kind: "project", snapshot, batch: { entries: entries } }),
        ).toMatchObject({
          kind: "refused",
          entries: [index],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              message: expect.stringContaining(
                `Entry ${index} edits an element that entry ${1 - index} removes`,
              ),
              repair: { params: { reason: "element-replaced", entries: [index] } },
            },
          ],
        });
      }
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("reads an element entry's render scope where the batch left it: a catalog entry that adds a use of its component refuses it (KST_EDIT_SCOPE_AMBIGUOUS)", async () => {
    const { filler, applyNfEdit, element, ref } = await project();
    try {
      const badge = element("src/Badge.tsx", "<b");
      // On the accepted source Badge is mounted once, so the edit alone saves.
      expect(await applyNfEdit({ edit: classed(badge).nfEdit })).toMatchObject({ kind: "applied" });
      // The update hands Badge to the instance as a value: after the batch it is no longer proven to render once.
      const use = {
        kind: "instance.update" as const,
        id: ref.id,
        changes: {
          fills: {
            source: {
              kind: "external-reference" as const,
              module: "src/Badge.tsx",
              export: "Badge",
            },
          },
        },
      };
      for (const entries of [
        [classed(badge), use],
        [use, classed(badge)],
      ]) {
        expect(
          await filler.applyBatch({ kind: "project", snapshot, batch: { entries: entries } }),
        ).toMatchObject({
          kind: "refused",
          entries: [entries.indexOf(use) === 0 ? 1 : 0],
          diagnostics: [
            {
              code: "KST_EDIT_SCOPE_AMBIGUOUS",
              fault: "user",
              repair: {
                id: "confirm-element-edit-scope",
                params: { path: "src/Badge.tsx", scope: "unknown", reason: "value-use" },
              },
            },
          ],
        });
      }
      const all = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [classed(badge, "text-lg", true), use] },
      });
      if (all.kind !== "applied") throw new Error(JSON.stringify(all));
      expect(all.files.find((file) => file.path === "src/Badge.tsx")!.source).toContain(
        '<b class="text-lg">',
      );
      expect(ref.path).toBe("src/components/shown.tsx");
      expect(all.files.find((file) => file.path === ref.path)!.source).toMatch(
        /: unknown = Badge;/u,
      );
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("plans a later entry on what an earlier one wrote, refuses the set at the first refusing entry, and names it by its submitted index", async () => {
    const { filler, authored, element, lists, ref, move } = await project();
    try {
      const add = {
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [
            {
              kind: "collection.field.add" as const,
              module: { kind: "module" as const, path: "src/schema.ts" },
              collection: "projects",
              fields: [{ name: "phone", type: "text" }],
            },
          ],
        },
      } as unknown as Entries[number];
      const detail = {
        kind: "instance.update" as const,
        id: lists[0]!.id,
        changes: { fills: { detailField: { kind: "field-path" as const, path: ["phone"] } } },
      };
      // The list is checked against the schema the field entry before it wrote.
      const applied = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [add, detail] },
      });
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied).toMatchObject({
        covered: false,
        entries: [{ changed: true }, { changed: true }],
      });
      expect(applied.files.find((file) => file.path === "src/schema.ts")!.source).toContain(
        'phone: { type: "text" }',
      );
      expect((await catalogOf(applied.files)).lists[0]).toMatchObject({
        status: { integrity: "clean" },
        record: { fills: { detailField: { kind: "field-path", path: ["phone"] } } },
      });
      // In the other order the accepted schema has no such field: the list entry refuses and nothing is applied.
      expect(
        await filler.applyBatch({ kind: "project", snapshot, batch: { entries: [detail, add] } }),
      ).toMatchObject({ kind: "refused", entries: [0] });

      // Each entry's guard reads the accepted source: an element inside a template instance, whatever else the set updates.
      const inside = element(lists[1]!.path, "<RecordListView");
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [sorted(lists[0]!.id), classed(inside)] },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [
          {
            code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
            repair: { id: "edit-template-instance", params: { path: lists[1]!.path } },
          },
        ],
      });
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [sorted(lists[0]!.id), sorted("i:none")] },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
      });
      // Two updates of one instance apply in order: the second's value of the slot wins.
      const twice = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [sorted(lists[0]!.id), sorted(lists[0]!.id, false)] },
      });
      if (twice.kind !== "applied") throw new Error(JSON.stringify(twice));
      expect(twice.entries).toMatchObject([{ changed: true }, { changed: true }]);
      expect((await catalogOf(twice.files)).lists[0]).toMatchObject({
        status: { integrity: "clean" },
        record: { fills: { sortDescending: { kind: "literal", value: false } } },
      });
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [
              classed(element("src/app.tsx", "<h1")),
              sorted(ref.id),
              classed(element("src/app.tsx", "<h1"), "other"),
            ],
          },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [0, 2],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            repair: { params: { reason: "same-element", entries: [0, 2], path: "src/app.tsx" } },
          },
        ],
      });

      // A draft has no accepted nodes to name, and a moved basis is not re-targeted.
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          source: authored,
          batch: { entries: [sorted(lists[0]!.id), sorted(lists[1]!.id)] },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_DRAFT_TURN_WRITE_REFUSED",
            repair: { params: { tool: "application_write" } },
          },
        ],
      });
      move();
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [sorted(lists[0]!.id), sorted(lists[1]!.id)] },
        }),
      ).toMatchObject({ kind: "refused" });
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("serves the gate's fill arm: the batch as one change of the accepted source, with each entry's outcome", async () => {
    const { filler, authored, element, lists } = await project();
    try {
      const encode = (text: string) => new TextEncoder().encode(text);
      const service = createProjectOperationsServiceV1({
        templates: filler,
        history: {
          readCatalogRecords: readFixtureCatalogRecords,
          writeCatalogRecords: async () => {},
          loadAcceptedRevision: async () =>
            ({
              kind: "loaded",
              value: {
                ...snapshot.accepted,
                head: snapshot.head,
                derivationAuthority: { derivationContextId: snapshot.derivationContextId },
              },
              material: {
                source: {
                  files: authored.map((file) => ({ path: file.path, bytes: encode(file.source) })),
                },
              },
            }) as never,
        },
      });
      const signal = new AbortController().signal;
      const accepted = await normalize(authored);
      const sourceOf = (from: Sources, path: string) =>
        from.find((file) => file.path === path)!.source;
      const applied = await service.execute(
        {
          snapshot,
          batch: {
            entries: [
              classed(element("src/app.tsx", "<h1")),
              sorted(lists[0]!.id),
              sorted(lists[1]!.id, false),
            ],
          },
        },
        signal,
        accepted,
      );
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      // The element edit changes Home; the first list's update its own module.
      const changed = ["src/app.tsx", lists[0]!.path];
      expect(applied).toMatchObject({
        covered: false,
        libraryPaths: [],
        templates: [],
        modules: changed.map((path) => ({ path })),
        entries: [{ changed: true }, { changed: true }, { changed: false }],
      });
      expect(applied.catalogEvidence).toBeDefined();
      expect(applied.change).toEqual({
        kind: "source-change",
        version: 1,
        changes: changed.map((path) => ({
          operation: "replace-source-unit",
          path,
          expectedContentHash: sourceContentHashSync(encode(sourceOf(authored, path))),
          source: encode(sourceOf(applied.files, path)),
        })),
      });
      // A covered set stays covered.
      expect(
        await service.execute(
          { snapshot, batch: { entries: [sorted(lists[0]!.id), sorted(lists[1]!.id)] } },
          signal,
          accepted,
        ),
      ).toMatchObject({
        kind: "applied",
        covered: true,
        libraryPaths: [lists[0]!.path, lists[1]!.path],
      });
      // A removal of the caller's own keeps a fill's batch covered, but the batch now holds the
      // caller's code: a type error the removal leaves is not the library's.
      const own = (operation: object) => ({
        kind: "nf-edit" as const,
        nfEdit: { operations: [operation] },
      });
      const h1 = element("src/app.tsx", "<h1");
      for (const removal of [
        own({ kind: "jsx.property.remove", target: h1, name: "class" }),
        own({ kind: "jsx.remove", target: h1 }),
      ])
        expect(
          await service.execute(
            { snapshot, batch: { entries: [sorted(lists[0]!.id), removal as never] } },
            signal,
            accepted,
          ),
        ).toMatchObject({ kind: "applied", covered: true, libraryPaths: [] });
      // A catalog removal edits the hand-written parent (its mount), so it is not the library's.
      expect(
        await service.execute(
          {
            snapshot,
            batch: {
              entries: [
                sorted(lists[0]!.id),
                { kind: "instance.remove", id: lists[1]!.id } as never,
              ],
              facts: await factsOf(authored),
            },
          },
          signal,
          accepted,
        ),
      ).toMatchObject({ kind: "applied", covered: true, libraryPaths: [] });
      expect(
        await service.execute(
          {
            snapshot,
            batch: { entries: [sorted(lists[0]!.id, false), sorted(lists[1]!.id, false)] },
          },
          signal,
          accepted,
        ),
      ).toEqual({ kind: "unchanged" });
      expect(
        await service.execute(
          { snapshot, batch: { entries: [sorted(lists[0]!.id), sorted("i:none")] } },
          signal,
          accepted,
        ),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
      });
      // One entry is a batch too.
      expect(
        await service.execute(
          { snapshot, batch: { entries: [sorted(lists[0]!.id)] } },
          signal,
          accepted,
        ),
      ).toMatchObject({ kind: "applied", entries: [{ changed: true }] });
      // The arm owns its input again: an empty batch never reaches the filler.
      await expect(
        service.execute({ snapshot, batch: { entries: [] } }, signal, accepted),
      ).rejects.toThrow(/non-empty list/u);
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("saves an assembly update with its part's fills, an update outside the assembly and an element edit as one batch; a conflict names its entry and that entry's resolutions settle it", async () => {
    type Column = { readonly key: string; readonly header: string };
    type Recorded = {
      readonly kind: string;
      readonly fills: Readonly<Record<string, Recorded>>;
      readonly value: readonly Column[];
    };
    /** The page's recorded `list` child with its columns replaced. The blueprint computes them from the `fields` parameter. */
    const withColumns = (
      list: Recorded,
      edit: (columns: readonly Column[]) => readonly Column[],
    ) => ({
      ...list,
      fills: {
        ...list.fills,
        columns: { kind: "literal", value: edit(list.fills.columns!.value) },
      },
    });
    const columnsOf = (record: { readonly fills: Readonly<Record<string, unknown>> }) =>
      (record.fills.list as Recorded).fills.columns!.value;
    const named = (columns: readonly Column[]) =>
      columns.map((column) => (column.key === "title" ? { ...column, header: "Name" } : column));
    const title = { name: "title", type: "text" },
      status = { name: "status", type: "enum", values: ["open", "closed"] };
    const placed = fixture(authoredFiles);
    let created: Sources;
    try {
      const result = await placed.filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            blueprint: "CRUD",
            params: { collection: "issues", titleField: "title", fields: [title] },
          },
          { template: { library: "RecordList" }, fills: listFills, placement: inApp },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      created = result.files;
    } finally {
      await placed.filler.close();
    }
    // The page's column list is overridden: its title column is headed by hand.
    const main = (await catalogOf(created)).part("main");
    const assembly = main.assembly!;
    const first = fixture([...created]);
    let saved: Sources;
    try {
      const overridden = await first.filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: {
          kind: "update",
          id: main.id,
          fills: { list: withColumns(main.record.fills.list as never, named) } as never,
        },
      });
      if (overridden.kind !== "applied") throw new Error(JSON.stringify(overridden));
      saved = overridden.files;
    } finally {
      await first.filler.close();
    }
    const held = await catalogOf(saved);
    const addresses = Object.keys(held.part("main").record.overrides ?? {});
    expect(addresses).toHaveLength(1);
    const address = addresses[0]!;
    const list = held.lists[0]!;
    const fields = [title, status];
    const group = {
      kind: "assembly.update" as const,
      id: assembly,
      changes: { params: { fields } },
    };
    const { filler } = fixture([...saved]);
    try {
      // The first entry changes nothing; the conflict is the second's, at its submitted index.
      const same = sorted(list.id, false);
      expect(
        await filler.applyBatch({ kind: "project", snapshot, batch: { entries: [same, group] } }),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [
          {
            code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
            repair: {
              id: "resolve-assembly-override",
              params: { part: "main", address, options: ["keep", "take"] },
            },
          },
        ],
      });
      const kept = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: {
          entries: [
            same,
            {
              ...group,
              changes: { ...group.changes, resolutions: { [`main:${address}`]: "keep" } },
            },
          ],
        },
      });
      if (kept.kind !== "applied") throw new Error(JSON.stringify(kept));
      expect(kept.entries).toEqual([{ changed: false }, { changed: true }]);
      const keptCatalog = await catalogOf(kept.files);
      expect(columnsOf(keptCatalog.part("main").record)).toEqual([
        { key: "title", header: "Name" },
      ]);
      expect(keptCatalog.part("collection").record.fills.fields).toMatchObject({
        value: { status: { type: "enum" } },
      });
      const taken = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: {
          entries: [
            same,
            {
              ...group,
              changes: { ...group.changes, resolutions: { [`main:${address}`]: "take" } },
            },
          ],
        },
      });
      if (taken.kind !== "applied") throw new Error(JSON.stringify(taken));
      const fresh = (await catalogOf(taken.files)).part("main").record;
      expect(fresh).not.toHaveProperty("overrides");
      expect(columnsOf(fresh)).toEqual([
        { key: "title", header: "Title" },
        { key: "status", header: "Status" },
      ]);

      // The field and the overridden list are one operation: the page's fills are its override against the new parameters.
      const partFills = {
        main: { fills: { list: withColumns(fresh.fills.list as never, named) } as never },
      };
      const single = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "assembly-update", id: assembly, params: { fields }, partFills },
      });
      if (single.kind !== "applied") throw new Error(JSON.stringify(single));
      const after = await catalogOf(single.files);
      expect(after.instances.map((row) => row.status.integrity)).toEqual(
        after.instances.map(() => "clean"),
      );
      expect(Object.keys(after.part("main").record.overrides!)).toEqual([address]);
      // The override's base is the list the new parameters compute, and its value the extended list.
      expect(after.part("main").record.overrides![address]).toEqual({
        base: {
          kind: "literal",
          value: [
            { key: "title", header: "Title" },
            { key: "status", header: "Status" },
          ],
        },
        value: {
          kind: "literal",
          value: [
            { key: "title", header: "Name" },
            { key: "status", header: "Status" },
          ],
        },
      });
      expect(columnsOf(after.part("main").record)).toEqual([
        { key: "title", header: "Name" },
        { key: "status", header: "Status" },
      ]);
      expect(after.part("collection").record.fills.fields).toMatchObject({
        value: { status: { type: "enum" } },
      });
      expect(after.part("record").record).toEqual(
        (await catalogOf(taken.files)).part("record").record,
      );
      // The rules of a part's own update hold: the collection's fields are the parameter both pages read.
      const noted = {
        collection: {
          fills: {
            fields: {
              kind: "literal" as const,
              value: {
                title: { type: "text" },
                status: { type: "enum", values: ["open", "closed"] },
                note: { type: "text" },
              },
            },
          },
        },
      };
      expect(
        await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: {
            kind: "assembly-update",
            id: assembly,
            params: { fields },
            resolutions: { [`main:${address}`]: "keep" },
            partFills: noted,
          },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
            repair: {
              params: {
                id: assembly,
                part: "collection",
                slots: ["root/fields"],
                parts: ["main", "record"],
                override: true,
              },
            },
          },
        ],
      });

      // As one entry of three kinds: the same change of the assembly, in one batch with the others.
      const element = await elementsOf(saved);
      const set = await filler.applyBatch({
        kind: "project",
        snapshot,
        // With scope all, the edit applies wherever Home's element renders.
        batch: {
          entries: [
            classed(element("src/app.tsx", "<h1"), "text-lg", true),
            sorted(list.id),
            { ...group, changes: { ...group.changes, partFills } },
          ],
        },
      });
      if (set.kind !== "applied") throw new Error(JSON.stringify(set));
      expect(set).toMatchObject({
        covered: false,
        entries: [{ changed: true }, { changed: true }, { changed: true }],
      });
      expect(set.catalogEvidence).toBeDefined();
      expect(set.files.find((file) => file.path === "src/app.tsx")!.source).toContain(
        '<h1 class="text-lg">',
      );
      const all = await catalogOf(set.files);
      expect(all.instances.map((row) => row.status.integrity)).toEqual(
        all.instances.map(() => "clean"),
      );
      for (const part of ["main", "collection", "record"])
        expect(all.part(part).record, part).toEqual(after.part(part).record);
      expect(all.lists[0]!.record.fills.sortDescending).toEqual({ kind: "literal", value: true });

      // A part's change travels in its assembly's entry.
      expect(
        await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [group, { kind: "instance.update", id: main.id, changes: { fills: {} } }],
          },
        }),
      ).toMatchObject({
        kind: "refused",
        entries: [0, 1],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            repair: {
              id: "fix-batch-conflict",
              params: {
                reason: "assembly-part",
                entries: [0, 1],
                id: assembly,
                part: "main",
                instance: main.id,
              },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  }, 180_000);

  it("turns a part on in two assemblies in one batch: the operations of each entry name only their own new declarations", async () => {
    const starter = (collection: string) => ({
      blueprint: "CRUD",
      params: {
        collection,
        titleField: "title",
        fields: [{ name: "title", type: "text" }],
        withRecordPage: false,
      },
    });
    const placed = fixture(authoredFiles);
    let created: Sources;
    try {
      const result = await placed.filler.applySet({
        kind: "project",
        snapshot,
        fills: [starter("issues"), starter("tasks")],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      created = result.files;
    } finally {
      await placed.filler.close();
    }
    const ids = [
      ...new Set(
        (await catalogOf(created)).instances.flatMap((row) =>
          row.assembly === undefined ? [] : [row.assembly],
        ),
      ),
    ];
    expect(ids).toHaveLength(2);
    const paged = (id: string) => ({
      kind: "assembly-update" as const,
      id,
      params: { withRecordPage: true },
    });
    const { filler } = fixture([...created]);
    try {
      // Each record page is a parent declaration with members, which the batch names by alias.
      const set = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: {
          entries: ids.map((id) => ({
            kind: "assembly.update" as const,
            id: id,
            changes: { params: { withRecordPage: true } },
          })),
        },
      });
      if (set.kind !== "applied") throw new Error(JSON.stringify(set));
      // Covered as one of its updates alone is.
      const single = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: paged(ids[0]!),
      });
      expect(set).toMatchObject({
        covered: single.kind === "applied" && single.covered,
        entries: [{ changed: true }, { changed: true }],
      });
      const after = await catalogOf(set.files);
      expect(after.instances.map((row) => row.status.integrity)).toEqual(
        after.instances.map(() => "clean"),
      );
      // Each assembly has its record page, in the module its own update alone creates (a new part's id is derived from the basis, so the code differs).
      const pages = after.instances.filter((row) => row.part === "record");
      expect(pages.map((row) => row.assembly).sort()).toEqual([...ids].sort());
      if (single.kind !== "applied") throw new Error(JSON.stringify(single));
      const first = (await catalogOf(single.files)).instances.filter(
        (row) => row.part === "record",
      );
      expect(first.map((row) => [row.assembly, row.path, row.name])).toEqual(
        pages
          .filter((row) => row.assembly === ids[0])
          .map((row) => [row.assembly, row.path, row.name]),
      );
      expect(new Set(pages.map((row) => row.path)).size).toBe(2);
    } finally {
      await filler.close();
    }
  }, 180_000);

  describe("an assembly part's fill at one address", () => {
    type Entry = Readonly<Record<string, JsonValue>> & {
      readonly name: string;
      readonly label: string;
    };
    type Node = {
      readonly kind: string;
      readonly key: string;
      readonly item: string;
      readonly fills: Readonly<Record<string, Node>>;
      readonly items: readonly Node[];
      readonly value: JsonValue;
    };
    type Record_ = {
      readonly fills: Readonly<Record<string, unknown>>;
      readonly overrides?: Readonly<
        Record<string, { readonly base?: JsonValue; readonly value: JsonValue }>
      >;
    };
    const title = { name: "title", type: "text" },
      phone = { name: "phone", type: "text" },
      notes = { name: "notes", type: "text", multiline: true };
    const scope = (name: string) => ({ kind: "scope-binding" as const, name });
    const literal = (value: JsonValue) => ({ kind: "literal" as const, value });
    const names = (fill: Node | undefined) =>
      (fill!.value as unknown as readonly Entry[]).map((entry) => entry.name);
    /** The page part's places: its list, its forms and what each shows. */
    const page = (record: Record_) => {
      const list = record.fills.list as Node;
      const edit = list.fills.rowActions!.items.find(
        (row) => row.item === "library:EditRecordAction",
      )!;
      const create = (record.fills.actions as Node).items[0]!;
      return {
        list,
        edit,
        create,
        rows: list.fills.rowActions!.items.map((row) => row.key),
        columns: (list.fills.columns!.value as unknown as readonly { readonly key: string }[]).map(
          (column) => column.key,
        ),
        editFields: names(edit.fills.fields),
        createFields: names(create.fills.fields),
        editEntries: edit.fills.fields!.value as unknown as readonly Entry[],
        multiline: { edit: edit.fills.multiline!.value, create: create.fills.multiline!.value },
      };
    };
    /** The record page part's detail fields and its edit form's. */
    const detail = (record: Record_) => {
      const node = record.fills.detail as Node;
      return {
        fields: (node.fills.fields!.value as unknown as readonly { readonly key: string }[]).map(
          (field) => field.key,
        ),
        editFields: names(node.fills.actions!.items[0]!.fills.fields),
      };
    };
    /** The recorded list with its edit form, and its row actions, changed. */
    const withRows = (list: Node, edit: (row: Node) => unknown, more: readonly unknown[] = []) => ({
      ...list,
      fills: {
        ...list.fills,
        rowActions: {
          kind: "child-list",
          items: [
            ...list.fills.rowActions!.items.map((row) =>
              row.item === "library:EditRecordAction" ? edit(row) : row,
            ),
            ...more,
          ],
        },
      },
    });
    const update = async (
      authored: Sources,
      query: Parameters<ReturnType<typeof fixture>["filler"]["applyInstanceUpdate"]>[0]["query"],
    ) => {
      const { filler } = fixture([...authored]);
      try {
        return await filler.applyInstanceUpdate({ kind: "project", snapshot, query });
      } finally {
        await filler.close();
      }
    };
    const saved = async (
      authored: Sources,
      query: Parameters<typeof update>[1],
    ): Promise<Sources> => {
      const result = await update(authored, query);
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      return result.files;
    };
    let created: Sources;
    let assembly: string;
    let main: Awaited<ReturnType<typeof catalogOf>>["instances"][number];
    beforeAll(async () => {
      const placed = fixture(authoredFiles);
      try {
        const result = await placed.filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              blueprint: "CRUD",
              params: { collection: "issues", titleField: "title", fields: [title] },
            },
          ],
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        created = result.files;
      } finally {
        await placed.filler.close();
      }
      main = (await catalogOf(created)).part("main");
      assembly = main.assembly!;
    }, 120_000);

    const named = [{ input: "text", label: "Name", name: "title", required: false }];
    const entry = (name: string, label: string) => ({
      input: "text",
      label,
      name,
      required: false,
    });
    const fieldsAt = (entries: readonly unknown[]) => ({
      main: { at: { "c:cblnwe/fields": literal(entries as never) } },
    });
    const relabelled = (row: Node) => ({ ...row, fills: { ...row.fills, fields: literal(named) } });
    const extra = {
      key: "c:extra",
      template: { library: "RemoveRecordAction" },
      fills: { rowId: scope("rowId") },
    };
    const clean = (catalog: Awaited<ReturnType<typeof catalogOf>>) =>
      expect(catalog.instances.map((row) => row.status.integrity)).toEqual(
        catalog.instances.map(() => "clean"),
      );

    it("adds a field to an overridden place with the parameter change: every derived place gains it and no other override is recorded", async () => {
      // The edit form's field list is overridden: its title field is labelled by hand.
      const overridden = await saved(created, {
        kind: "update",
        id: main.id,
        fills: { list: withRows(main.record.fills.list as never, relabelled) } as never,
      });
      const before = (await catalogOf(overridden)).part("main").record as Record_;
      expect(before.overrides).toEqual({ "c:cblnwe/fields": { value: literal(named) } });
      const given = [...named, entry("phone", "Phone")];
      const params = { fields: [title, phone] };
      const after = await catalogOf(
        await saved(overridden, {
          kind: "assembly-update",
          id: assembly,
          params,
          partFills: fieldsAt(given),
        } as never),
      );
      clean(after);
      const shown = page(after.part("main").record as Record_);
      expect(shown.editEntries).toEqual(given);
      // The places the blueprint derives follow the parameter.
      expect(shown).toMatchObject({
        columns: ["title", "phone"],
        createFields: ["title", "phone"],
      });
      expect(detail(after.part("record").record as Record_)).toEqual({
        fields: ["title", "phone"],
        editFields: ["title", "phone"],
      });
      expect((after.part("main").record as Record_).overrides).toEqual({
        "c:cblnwe/fields": { value: literal(given) },
      });
      expect(after.part("record").record).not.toHaveProperty("overrides");
      expect(after.part("collection").record).not.toHaveProperty("overrides");
      // The parameter change alone leaves the overridden place without the field.
      const alone = await catalogOf(
        await saved(overridden, { kind: "assembly-update", id: assembly, params }),
      );
      expect(page(alone.part("main").record as Record_)).toMatchObject({
        editFields: ["title"],
        columns: ["title", "phone"],
      });
    }, 180_000);

    it("writes the field beneath an earlier override of an enclosing slot, and into that slot kept against a conflict", async () => {
      // The list's row actions are overridden: one is added, and the edit form's title is labelled by hand.
      const nested = await saved(created, {
        kind: "update",
        id: main.id,
        fills: { list: withRows(main.record.fills.list as never, relabelled, [extra]) } as never,
      });
      const before = (await catalogOf(nested)).part("main").record as Record_;
      expect(Object.keys(before.overrides!)).toEqual(["c:fafc4k/rowActions"]);
      const editOf = (override: { readonly value: JsonValue }) =>
        (
          override.value as unknown as {
            readonly items: readonly {
              readonly key: string;
              readonly fills: Readonly<Record<string, JsonValue>>;
            }[];
          }
        ).items.find((row) => row.key === "c:cblnwe")!.fills;
      const given = [...named, entry("phone", "Phone")];
      const after = await catalogOf(
        await saved(nested, {
          kind: "assembly-update",
          id: assembly,
          params: { fields: [title, phone] },
          partFills: fieldsAt(given),
        } as never),
      );
      clean(after);
      const shown = page(after.part("main").record as Record_);
      expect(shown).toMatchObject({
        rows: ["c:cblnwe", "c:asuapy", "c:extra"],
        editEntries: given,
        columns: ["title", "phone"],
        createFields: ["title", "phone"],
      });
      // The one override, on the same base, with the field in its edit form.
      const folded = (after.part("main").record as Record_).overrides!;
      expect(Object.keys(folded)).toEqual(["c:fafc4k/rowActions"]);
      expect(folded["c:fafc4k/rowActions"]!.base).toEqual(
        before.overrides!["c:fafc4k/rowActions"]!.base,
      );
      expect(editOf(folded["c:fafc4k/rowActions"]!)).toEqual({
        ...editOf(before.overrides!["c:fafc4k/rowActions"]!),
        fields: literal(given),
      });

      // A multiline field changes what the blueprint gives the edit form beneath the override: the override conflicts, with or without the address.
      const conflicting = {
        kind: "assembly-update" as const,
        id: assembly,
        params: { fields: [title, notes] },
        partFills: fieldsAt([...named, entry("notes", "Notes")]),
      };
      expect(await update(nested, conflicting as never)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
            repair: {
              params: { part: "main", address: "c:fafc4k/rowActions", options: ["keep", "take"] },
            },
          },
        ],
      });
      const kept = await catalogOf(
        await saved(nested, {
          ...conflicting,
          resolutions: { "main:c:fafc4k/rowActions": "keep" },
        } as never),
      );
      clean(kept);
      // Kept, the override's list stays as recorded but for the address: its edit form gains the field and keeps the `multiline` it had.
      const held = page(kept.part("main").record as Record_);
      expect(held).toMatchObject({
        rows: ["c:cblnwe", "c:asuapy", "c:extra"],
        editEntries: [...named, entry("notes", "Notes")],
        columns: ["title", "notes"],
        createFields: ["title", "notes"],
        multiline: { create: ["notes"], edit: [] },
      });
      const override = (kept.part("main").record as Record_).overrides!;
      expect(Object.keys(override)).toEqual(["c:fafc4k/rowActions"]);
      // Its base is what the new parameters give: the edit form with no field list of its own and the new `multiline`.
      const baseEdit = editOf({ value: override["c:fafc4k/rowActions"]!.base! });
      expect(baseEdit).toEqual({
        ...editOf({ value: before.overrides!["c:fafc4k/rowActions"]!.base! }),
        multiline: literal(["notes"]),
      });
      expect(baseEdit).not.toHaveProperty("fields");
      expect(editOf(override["c:fafc4k/rowActions"]!)).toEqual({
        ...editOf(before.overrides!["c:fafc4k/rowActions"]!),
        fields: literal([...named, entry("notes", "Notes")]),
      });
      // A second address beneath the kept override sets that slot too.
      const both = await catalogOf(
        await saved(nested, {
          ...conflicting,
          resolutions: { "main:c:fafc4k/rowActions": "keep" },
          partFills: {
            main: {
              at: { ...conflicting.partFills.main.at, "c:cblnwe/multiline": literal(["notes"]) },
            },
          },
        } as never),
      );
      expect(page(both.part("main").record as Record_)).toMatchObject({
        editFields: ["title", "notes"],
        multiline: { create: ["notes"], edit: ["notes"] },
      });
      expect(Object.keys((both.part("main").record as Record_).overrides!)).toEqual([
        "c:fafc4k/rowActions",
      ]);
    }, 240_000);

    it("appends to the record part's RecordDetail at its override address, which a later parameter change keeps", async () => {
      const remove = {
        template: { library: "RemoveRecordAction" },
        fills: { rowId: scope("rowId") },
      };
      const files = await saved(created, {
        kind: "assembly-update",
        id: assembly,
        append: { template: { library: "RecordDetail" }, slot: "actions", children: [remove] },
      });
      const appended = await catalogOf(files);
      clean(appended);
      const record = appended.part("record").record as Record_;
      const node = record.fills.detail as Node;
      const actions = node.fills.actions!.items;
      expect(actions.map((row) => row.item)).toEqual([
        "library:EditRecordAction",
        "library:RemoveRecordAction",
      ]);
      expect(Object.keys(record.overrides!)).toEqual([`${node.key}/actions`]);
      expect(appended.part("main").record).toEqual(main.record);
      // A parameter change re-plans the part from the blueprint and its overrides: the appended action keeps its key.
      const after = await catalogOf(
        await saved(files, {
          kind: "assembly-update",
          id: assembly,
          params: { fields: [title, phone] },
        }),
      );
      clean(after);
      const kept = after.part("record").record as Record_;
      expect(detail(kept).fields).toEqual(["title", "phone"]);
      expect((kept.fills.detail as Node).fills.actions!.items.map((row) => row.key)).toEqual(
        actions.map((row) => row.key),
      );
      expect(Object.keys(kept.overrides!)).toEqual([`${node.key}/actions`]);
    }, 240_000);
  });

  describe("append to a standalone instance", () => {
    const literal = (value: string) => ({ kind: "literal" as const, value });
    const scope = (name: string) => ({ kind: "scope-binding" as const, name });
    type Child = {
      readonly key: string;
      readonly item: string;
      readonly fills: Readonly<Record<string, { readonly items: readonly Child[] }>>;
    };
    const remove = {
      template: { library: "RemoveRecordAction" },
      fills: { rowId: scope("rowId") },
    };
    const append = { template: { library: "RecordDetail" }, slot: "actions", children: [remove] };
    /** `authored` with the fills placed, and their instances. */
    const placed = async (
      authored: Sources,
      fills: Parameters<ReturnType<typeof fixture>["filler"]["applySet"]>[0]["fills"],
    ) => {
      const { filler } = fixture([...authored]);
      try {
        const result = await filler.applySet({ kind: "project", snapshot, fills });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return { files: result.files, catalog: await catalogOf(result.files) };
      } finally {
        await filler.close();
      }
    };

    it("appends to a RecordDetail root, and to the RecordDetail a RecordPage holds by restating that child under its key", async () => {
      const detailHost = {
        path: "src/Detail.tsx",
        source: "export function Detail() { return <section></section>; }\n",
      };
      const { files: authored, catalog } = await placed(
        [...routedFiles, detailHost],
        [
          {
            template: { library: "RecordDetail" },
            fills: {
              collection: literal("projects"),
              id: { kind: "expression", source: '() => "p1"' },
            },
            placement: {
              kind: "jsx",
              path: "src/Detail.tsx",
              parent: { kind: "component", path: "src/Detail.tsx", name: "Detail" },
              placement: { kind: "last" },
            },
          },
          {
            template: { library: "RecordPage" },
            fills: {
              collection: literal("projects"),
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: { id: scope("id") },
              },
            },
            placement: { kind: "route", path: "src/ProjectRecord.tsx", export: "named" },
          },
        ],
      );
      const detail = catalog.instances.find((row) => row.item === "library:RecordDetail")!;
      const page = catalog.instances.find((row) => row.item === "library:RecordPage")!;
      const before = page.record.fills.detail as unknown as Child;
      const { filler } = fixture([...authored]);
      try {
        // The RecordDetail root: its own slot. The one in the RecordPage: the detail child restated, through a batch entry.
        const root = await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "update", id: detail.id, append },
        });
        if (root.kind !== "applied") throw new Error(JSON.stringify(root));
        const nested = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [{ kind: "instance.update", id: page.id, changes: { append } }] },
        });
        if (nested.kind !== "applied") throw new Error(JSON.stringify(nested));
        const rootAfter = (await catalogOf(root.files)).instances.find(
          (row) => row.id === detail.id,
        )!;
        expect(rootAfter.status.integrity).toBe("clean");
        expect(
          (
            rootAfter.record.fills.actions as unknown as { readonly items: readonly Child[] }
          ).items.map((row) => row.item),
        ).toEqual(["library:RemoveRecordAction"]);
        const pageAfter = (await catalogOf(nested.files)).instances.find(
          (row) => row.id === page.id,
        )!;
        expect(pageAfter.status.integrity).toBe("clean");
        const child = pageAfter.record.fills.detail as unknown as Child;
        expect([child.key, child.item]).toEqual([before.key, before.item]);
        expect(child.fills.actions!.items.map((row) => row.item)).toEqual([
          "library:RemoveRecordAction",
        ]);
        // The update changed only its own instance.
        expect(nested.files.find((file) => file.path === "src/Detail.tsx")!.source).toBe(
          authored.find((file) => file.path === "src/Detail.tsx")!.source,
        );
      } finally {
        await filler.close();
      }
    }, 180_000);
  });

  describe("a collection write and a place naming the new field in one set", () => {
    const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
    const schema =
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true } });\n' +
      'export const People = collection("people", { name: { type: "text", required: true } });\n';
    const title = { name: "title", type: "text" },
      phone = { name: "phone", type: "text" };
    const table = (collection: string, field: string) => ({
      template: { library: "RecordList" },
      placement: inApp,
      fills: {
        ...listFills,
        collection: literal(collection),
        titleField: { kind: "field-path" as const, path: [field] },
        detailField: { kind: "field-path" as const, path: [field] },
        columns: literal([{ key: field, header: "Name" }]),
      },
    });
    const add = (collection: string) =>
      ({
        kind: "nf-edit" as const,
        nfEdit: {
          operations: [
            {
              kind: "collection.field.add" as const,
              module: { kind: "module" as const, path: "src/schema.ts" },
              collection,
              fields: [{ name: "phone", type: "text" }],
            },
          ],
        },
      }) as unknown as Entries[number];
    let authored: Sources;
    let catalog: Awaited<ReturnType<typeof catalogOf>>;
    /** The standalone list of `collection`, and the entry that names the new field in its columns. */
    const listOf = (from: typeof catalog, collection: string) =>
      from.lists.find(
        (row) => (row.record.fills.collection as { readonly value?: unknown }).value === collection,
      )!;
    const columns = (collection: string, field: string) => ({
      kind: "instance.update" as const,
      id: listOf(catalog, collection).id,
      changes: {
        fills: {
          columns: literal([
            { key: field, header: "Name" },
            { key: "phone", header: "Phone" },
          ]),
        },
      },
    });
    const set = async (entries: Entries) => {
      const { filler } = fixture([...authored]);
      try {
        return await filler.applyBatch({ kind: "project", snapshot, batch: { entries: entries } });
      } finally {
        await filler.close();
      }
    };
    beforeAll(async () => {
      // `issues` is an assembly's, `contacts` a Collection instance's, `projects` and `people` are declared by hand in one module; each has a list.
      const placed = fixture(
        authoredFiles.map((file) =>
          file.path === "src/schema.ts" ? { ...file, source: schema } : file,
        ),
      );
      try {
        const result = await placed.filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              blueprint: "CRUD",
              params: {
                collection: "issues",
                titleField: "title",
                fields: [title],
                withRecordPage: false,
              },
            },
            {
              template: { library: "Collection" },
              fills: {
                name: literal("contacts"),
                fields: literal({ name: { type: "text", required: true } }),
                title: literal("name"),
              },
              placement: { kind: "module", path: "src/contacts.ts", export: "named" },
            },
          ],
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        const { filler } = fixture([...result.files]);
        try {
          const lists = await filler.applySet({
            kind: "project",
            snapshot,
            fills: [
              table("issues", "title"),
              table("contacts", "name"),
              table("projects", "title"),
              table("people", "name"),
            ],
          });
          if (lists.kind !== "applied") throw new Error(JSON.stringify(lists));
          authored = lists.files;
        } finally {
          await filler.close();
        }
      } finally {
        await placed.filler.close();
      }
      catalog = await catalogOf(authored);
    }, 180_000);

    it("saves each owner's write with the list that names the new field, the write first", async () => {
      const contacts = catalog.instances.find((row) => row.path === "src/contacts.ts")!;
      const writes: Readonly<Record<string, Entries[number]>> = {
        issues: {
          kind: "assembly.update",
          id: catalog.part("main").assembly!,
          changes: { params: { fields: [title, phone] } },
        },
        contacts: {
          kind: "instance.update",
          id: contacts.id,
          changes: {
            fills: {
              fields: literal({ name: { type: "text", required: true }, phone: { type: "text" } }),
            },
          },
        },
        projects: add("projects"),
      };
      for (const [collection, write] of Object.entries(writes)) {
        const place = columns(collection, collection === "contacts" ? "name" : "title");
        const applied = await set([write, place]);
        if (applied.kind !== "applied")
          throw new Error(`${collection}: ${JSON.stringify(applied)}`);
        expect(applied.entries, collection).toMatchObject([{ changed: true }, { changed: true }]);
        const after = await catalogOf(applied.files);
        expect(
          after.instances.map((row) => row.status.integrity),
          collection,
        ).toEqual(after.instances.map(() => "clean"));
        expect(
          (
            listOf(after, collection).record.fills.columns as {
              readonly value: readonly { readonly key: string }[];
            }
          ).value.map((column) => column.key),
          collection,
        ).toContain("phone");
        // The list is checked against the schema the write before it left: the accepted schema has no such field.
        expect(await set([place, write]), collection).toMatchObject({
          kind: "refused",
          entries: [0],
        });
      }
    }, 240_000);

    it("adds a field by its collection's provenance: NF on hand-written source, the Collection instance's update, and the assembly's update of its fields parameter", async () => {
      const added = (
        collection: string,
        fields: readonly object[] = [{ name: "phone", type: "text" }],
      ) => ({ kind: "collection.field.add", collection, fields }) as unknown as Entries[number];
      const fieldsOf = (sources: Sources, path: string) =>
        sources.find((file) => file.path === path)!.source;
      // Hand-written: the declaration gains the field.
      const source = await set([added("projects")]);
      if (source.kind !== "applied") throw new Error(JSON.stringify(source));
      expect(fieldsOf(source.files, "src/schema.ts")).toContain(
        'Projects = collection("projects", { title: { type: "text", required: true }, phone: { type: "text" } })',
      );
      // Each provenance's field add also writes the list that stores its columns, in the same save.
      const written = (after: typeof catalog, collection: string) => {
        const list = listOf(after, collection);
        return {
          integrity: list.status.integrity,
          keys: (
            list.record.fills.columns as { readonly value: readonly { readonly key: string }[] }
          ).value.map((column) => column.key),
        };
      };
      const projectsList = listOf(catalog, "projects");
      expect(source.entries).toEqual([
        {
          changed: true,
          places: [
            {
              instance: projectsList.id,
              address: "columns",
              template: "library:RecordList",
              outcome: "written",
            },
          ],
          // The written list's new column, and the update that heads it (KST_FIELD_ADD_COLUMN_HEADER).
          headers: {
            fields: [{ name: "phone", header: "Phone", placeholder: "<new header>" }],
            writes: [expect.objectContaining({ kind: "instance.update", id: projectsList.id })],
          },
        },
      ]);
      expect(source.catalogEvidence).toBeDefined();
      expect(written(await catalogOf(source.files), "projects")).toEqual({
        integrity: "clean",
        keys: ["title", "phone"],
      });
      // A Collection instance: its fields slot, so it stays clean.
      const instance = await set([added("contacts")]);
      if (instance.kind !== "applied") throw new Error(JSON.stringify(instance));
      expect(instance.catalogEvidence).toBeDefined();
      expect(instance.entries).toMatchObject([
        { changed: true, places: [{ address: "columns", outcome: "written" }] },
      ]);
      expect(written(await catalogOf(instance.files), "contacts").keys).toEqual(["name", "phone"]);
      const contacts = (await catalogOf(instance.files)).instances.find(
        (row) => row.path === "src/contacts.ts",
      )!;
      expect([contacts.status.integrity, contacts.record.fills.fields]).toEqual([
        "clean",
        literal({ name: { type: "text", required: true }, phone: { type: "text" } }),
      ]);
      // An assembly's collection part: the assembly's fields parameter gains the field, so its list and forms do too, and no override is recorded; a list outside it is written.
      const part = await set([added("issues")]);
      if (part.kind !== "applied") throw new Error(JSON.stringify(part));
      expect(part.entries).toMatchObject([
        {
          changed: true,
          places: [
            { address: "columns", template: "library:RecordList", outcome: "written" },
            { address: "actions[0]/fields", outcome: "follows" },
            { address: "list/columns", outcome: "follows" },
            { address: "list/rowActions[0]/fields", outcome: "follows" },
          ],
        },
      ]);
      expect(part.catalogEvidence).toBeDefined();
      const after = await catalogOf(part.files);
      expect(after.instances.map((row) => row.status.integrity)).toEqual(
        after.instances.map(() => "clean"),
      );
      const collection = after.part("collection");
      expect(
        Object.keys((collection.record.fills.fields as { readonly value: object }).value).sort(),
      ).toEqual(["phone", "title"]);
      expect(
        after.instances
          .filter((row) => row.assembly === collection.assembly)
          .flatMap((row) => Object.keys(row.record.overrides ?? {})),
      ).toEqual([]);
      expect(fieldsOf(part.files, after.part("main").path)).toContain("phone");
      const { filler } = fixture([...part.files]);
      try {
        const read = (
          (await filler.catalog({ kind: "project", snapshot })) as {
            instances: (query: object) => { assembly?: { params: object } };
          }
        ).instances({ kind: "assembly-read", id: collection.assembly! });
        expect(read.assembly!.params).toMatchObject({ fields: [title, phone] });
      } finally {
        await filler.close();
      }
      // The template cases refuse as NF collection.field.add does (KST_COLLECTION_FIELD_ADD_REFUSED); an unknown collection KST_SOURCE_TARGET_NOT_FOUND.
      for (const [taken, collection] of [
        ["name", "contacts"],
        ["title", "issues"],
      ] as const) {
        for (const [fields, reason] of [
          [[{ name: taken, type: "number" }], "name-taken"],
          [[{ name: "due", type: "date", required: true }], "required-without-default"],
          [[{ name: "owner", type: "relationship", collection: "nowhere" }], "missing-target"],
        ] as const) {
          expect(await set([added(collection, fields)]), `${collection} ${reason}`).toMatchObject({
            kind: "refused",
            entries: [0],
            diagnostics: [
              {
                code: "KST_COLLECTION_FIELD_ADD_REFUSED",
                repair: { params: { collection, reason, index: 0 } },
              },
            ],
          });
        }
      }
      expect(await set([added("nowhere")])).toMatchObject({
        kind: "refused",
        entries: [0],
        diagnostics: [
          {
            code: "KST_SOURCE_TARGET_NOT_FOUND",
            repair: { params: { target: "collection:nowhere" } },
          },
        ],
      });
    }, 240_000);

    it("a field add on an assembly's collection: an override conflict names the assembly.update to resolve it; a link to a collection the batch creates; a batch conflict with an update of its parts", async () => {
      const added = (collection: string, fields: readonly object[]) =>
        ({ kind: "collection.field.add", collection, fields }) as unknown as Entries[number];
      const main = catalog.part("main");
      const assembly = main.assembly!;
      // The list's columns overridden by hand, on the main part alone.
      const list = main.record.fills.list as { readonly fills: Readonly<Record<string, unknown>> };
      const overridden = await set([
        {
          kind: "instance.update",
          id: main.id,
          changes: {
            fills: {
              list: {
                ...list,
                fills: { ...list.fills, columns: literal([{ key: "title", header: "Issue" }]) },
              },
            },
            override: true,
          },
        } as unknown as Entries[number],
      ]);
      if (overridden.kind !== "applied") throw new Error(JSON.stringify(overridden));
      const keys = Object.keys(
        (await catalogOf(overridden.files)).part("main").record.overrides ?? {},
      );
      expect(keys).toHaveLength(1);
      const previous = authored;
      authored = overridden.files;
      try {
        const refused = await set([added("issues", [phone])]);
        const update = {
          kind: "assembly.update",
          id: assembly,
          changes: { params: { fields: [title, phone] } },
        };
        expect(refused).toMatchObject({
          kind: "refused",
          entries: [0],
          diagnostics: [
            {
              code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
              message: expect.stringContaining("collection.field.add takes no resolutions"),
              repair: { params: { part: "main", address: keys[0], update } },
            },
          ],
        });
        // Beside an update of the assembly's other parameters, which merges into its write, the
        // refusal names both entries and the one update that holds both.
        const titled = {
          kind: "assembly.update",
          id: assembly,
          changes: { params: { title: "Bugs" } },
        };
        const merged = {
          kind: "assembly.update",
          id: assembly,
          changes: { params: { title: "Bugs", fields: [title, phone] } },
        };
        expect(
          await set([added("issues", [phone]), titled as unknown as Entries[number]]),
        ).toMatchObject({
          kind: "refused",
          entries: [0, 1],
          diagnostics: [
            {
              code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
              message: expect.stringMatching(
                /collection\.field\.add takes no resolutions: send .+ in place of entries 0 and 1$/u,
              ),
              repair: { params: { update: merged } },
            },
          ],
        });
        // A merged update's own resolutions stay in the update the refusal names.
        const elsewhere = { "main:elsewhere": "keep" };
        expect(
          await set([
            added("issues", [phone]),
            {
              ...titled,
              changes: { ...titled.changes, resolutions: elsewhere },
            } as unknown as Entries[number],
          ]),
        ).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
              repair: {
                params: {
                  update: { ...merged, changes: { ...merged.changes, resolutions: elsewhere } },
                },
              },
            },
          ],
        });
        // The update with the resolution beside the field add merges and saves.
        expect(
          await set([
            added("issues", [phone]),
            {
              ...titled,
              changes: { ...titled.changes, resolutions: { [`main:${keys[0]}`]: "keep" } },
            } as unknown as Entries[number],
          ]),
        ).toMatchObject({ kind: "applied" });
        // The named update, with the resolution, saves: the collection gains the field, the list keeps its columns.
        const resolved = await set([
          {
            ...update,
            changes: { ...update.changes, resolutions: { [`main:${keys[0]}`]: "keep" } },
          } as unknown as Entries[number],
        ]);
        if (resolved.kind !== "applied") throw new Error(JSON.stringify(resolved));
        const after = await catalogOf(resolved.files);
        expect(
          Object.keys(
            (after.part("collection").record.fills.fields as { readonly value: object }).value,
          ),
        ).toContain("phone");
      } finally {
        authored = previous;
      }
      // A link to a collection an earlier entry creates: the parameter names it.
      const linked = await set([
        { kind: "collection.create", name: "owners", fields: [{ name: "name", type: "text" }] },
        added("issues", [{ name: "owner", type: "relationship", collection: { ref: 0 } }]),
      ] as unknown as Entries);
      if (linked.kind !== "applied") throw new Error(JSON.stringify(linked));
      // The list outside the assembly takes the link too: its target is the created collection.
      expect(linked.entries[1]).toMatchObject({
        changed: true,
        places: expect.arrayContaining([
          expect.objectContaining({
            address: "columns",
            template: "library:RecordList",
            outcome: "written",
          }),
        ]),
      });
      const outside = listOf(await catalogOf(linked.files), "issues");
      expect(outside.record.fills.columns).toMatchObject({
        value: [{ key: "title" }, { key: "ownerId", header: "Owner" }],
      });
      const { filler } = fixture([...linked.files]);
      try {
        const read = (
          (await filler.catalog({ kind: "project", snapshot })) as {
            instances: (query: object) => { assembly?: { params: object } };
          }
        ).instances({ kind: "assembly-read", id: assembly });
        expect(read.assembly!.params).toMatchObject({
          fields: [title, { name: "owner", type: "relationship", collection: "owners" }],
        });
      } finally {
        await filler.close();
      }
      // Beside an update of one of the assembly's parts, the field add refuses as that update
      // would; an update of the assembly's other parameters merges into its write.
      expect(
        await set([
          added("issues", [phone]),
          {
            kind: "instance.update",
            id: main.id,
            changes: { fills: { emptyText: literal("None") }, override: true },
          } as unknown as Entries[number],
        ]),
      ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_BATCH_CONFLICT" }] });
      expect(
        await set([
          added("issues", [phone]),
          {
            kind: "assembly.update",
            id: assembly,
            changes: { params: { titleField: "title" } },
          } as unknown as Entries[number],
        ]),
      ).toMatchObject({ kind: "applied", entries: [{ changed: true }, { changed: true }] });
    }, 240_000);

    it("a field a template instance's fill adds as declared lowers to that fill's update; another field, or one declared otherwise, refuses naming it or detaching", async () => {
      // The luna todo trials: a Tasks instance, whose `dueDate` fill adds the field.
      const placed = fixture([...authored]);
      let files: Sources;
      try {
        const tasks = await placed.filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "Tasks" },
              fills: { name: literal("todo") },
              placement: { kind: "module", path: "src/todo.ts", export: "named" },
            },
          ],
        });
        if (tasks.kind !== "applied") throw new Error(JSON.stringify(tasks));
        files = tasks.files;
      } finally {
        await placed.filler.close();
      }
      const instance = (await catalogOf(files)).instances.find(
        (row) => row.path === "src/todo.ts",
      )!;
      const write = async (entries: Entries) => {
        const { filler } = fixture([...files]);
        try {
          return await filler.applyBatch({ kind: "project", snapshot, batch: { entries } });
        } finally {
          await filler.close();
        }
      };
      const add = (fields: readonly object[]) =>
        [{ kind: "collection.field.add", collection: "todo", fields }] as unknown as Entries;
      const refusal = (detail: string, params: object = {}) => ({
        kind: "refused",
        entries: [0],
        diagnostics: [
          {
            code: "KST_SOURCE_OPERATION_INAPPLICABLE",
            message: expect.stringContaining(detail),
            repair: { params: { operation: "collection.field.add", reason: "target", ...params } },
          },
        ],
      });
      /** The suggested operation, as JSON in the message and as the `update` param. */
      const suggested = (fills: object) => {
        const update = { kind: "instance.update", id: instance.id, changes: { fills } };
        return refusal(`send ${JSON.stringify(update)} instead`, { update });
      };
      // A field its fill adds as the request declares it is that fill's update: the same files as sending it.
      const same = async (entries: Entries, fills: object) => {
        const added = await write(entries);
        const update = await write([
          { kind: "instance.update", id: instance.id, changes: { fills } },
        ] as unknown as Entries);
        if (added.kind !== "applied" || update.kind !== "applied")
          throw new Error(JSON.stringify([added, update]));
        expect(added.files).toEqual(update.files);
        return added;
      };
      const due = { dueDate: literal(true) };
      const lowered = await same(add([{ name: "dueDate", type: "date", required: false }]), due);
      expect(lowered.catalogEvidence).toBeDefined();
      expect(
        (await catalogOf(lowered.files)).instances.find((row) => row.path === "src/todo.ts")!.status
          .integrity,
      ).toBe("clean");
      // A relationship fill's companion slot takes the field add's collection.
      const both = {
        dueDate: literal(true),
        assignee: literal(true),
        assigneeCollection: literal("people"),
      };
      const fields = [
        { name: "dueDate", type: "date" },
        { name: "assignee", type: "relationship", collection: "people" },
      ];
      const followed = await same(add(fields), both);
      const source = followed.files.find((file) => file.path === "src/todo.ts")!.source;
      expect(source).toMatch(/dueDate: \{ type: "date" \}/u);
      expect(source).toMatch(/assignee: \{ type: "relationship", collection: "people" \}/u);
      // A field no fill adds, or one its fill declares otherwise, refuses naming the fill's update for the rest.
      const other = await write(add([...fields, { name: "phone", type: "text" }]));
      expect(other).toMatchObject(suggested(both));
      expect(other).toMatchObject(
        refusal(
          `; no fill adds phone: add it as a source edit of src/todo.ts, which a later update of ${instance.id} keeps unless it changes the same code`,
        ),
      );
      const differs = await write(
        add([{ name: "dueDate", type: "date", required: true, default: "2026-01-01" }]),
      );
      expect(differs).toMatchObject(suggested(due));
      expect(differs).toMatchObject(
        refusal(
          'its fill dueDate adds dueDate as {"type":"date"}, which differs from the request in default, required',
        ),
      );
      // A field of another type than the fill adds gets no suggestion.
      const mismatch = await write(add([{ name: "dueDate", type: "text" }]));
      expect(mismatch).toMatchObject(
        refusal("its fill dueDate adds dueDate as a date, not a text"),
      );
      expect(
        mismatch.kind === "refused" && mismatch.diagnostics[0]!.repair.params,
      ).not.toHaveProperty("update");
      expect(await write(add([{ name: "estimate", type: "number" }]))).toMatchObject(
        refusal(
          `template instance ${instance.id}; no fill adds estimate: add it as a source edit of src/todo.ts, which a later update of ${instance.id} keeps unless it changes the same code`,
        ),
      );
      const after = (await catalogOf(followed.files)).instances.find(
        (row) => row.path === "src/todo.ts",
      )!;
      expect(after.status.integrity).toBe("clean");
      // With the fill on, the field as declared changes nothing, and another is taken.
      files = followed.files;
      expect(await write(add([{ name: "dueDate", type: "date" }]))).toMatchObject({
        kind: "unchanged",
        entries: [{ changed: false, rewrites: [{ reason: "field-declared" }] }],
      });
      expect(await write(add([{ name: "dueDate", type: "text" }]))).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_COLLECTION_FIELD_ADD_REFUSED",
            repair: { params: { collection: "todo", reason: "name-taken", field: "dueDate" } },
          },
        ],
      });
    }, 240_000);

    it("adds a field to two hand-written collections of one module in one set", async () => {
      const applied = await set([add("projects"), add("people")]);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries).toMatchObject([{ changed: true }, { changed: true }]);
      expect(applied.files.find((file) => file.path === "src/schema.ts")!.source).toBe(
        schema.replaceAll(" });", ', phone: { type: "text" } });'),
      );
      // With the lists that name it, each after its collection's write.
      const places = await set([
        add("projects"),
        columns("projects", "title"),
        add("people"),
        columns("people", "name"),
      ]);
      if (places.kind !== "applied") throw new Error(JSON.stringify(places));
      expect(places.entries).toMatchObject([
        { changed: true },
        { changed: true },
        { changed: true },
        { changed: true },
      ]);
      const after = await catalogOf(places.files);
      expect(after.instances.map((row) => row.status.integrity)).toEqual(
        after.instances.map(() => "clean"),
      );
    }, 180_000);
  });

  describe("a field add writes its collection's template consumers", () => {
    const literal = (value: unknown) => ({ kind: "literal" as const, value: value as never });
    const dueDate = { name: "dueDate", type: "date", required: false };
    const fieldAdd = (collection: string, fields: readonly object[] = [dueDate]) =>
      ({ kind: "collection.field.add", collection, fields }) as unknown as Entries[number];
    /** `TaskArea` over `todo` expanded and saved on `authoredFiles`, as `recipe.expand` writes it. */
    async function taskArea(params: object) {
      const expanded = expandApplicationRecipesV1(
        [
          {
            kind: "recipe.expand",
            recipe: "TaskArea",
            params: { collection: "todo", ...params },
          } as unknown as ApplicationOperationV1,
        ],
        { collections: {}, areas: [], instances: {}, components: {} },
      );
      if (expanded.kind !== "expanded") throw new Error(JSON.stringify(expanded));
      const { filler } = fixture([...authoredFiles]);
      try {
        const applied = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: expanded.entries, facts: await factsOf(authoredFiles) },
        });
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        return applied.files;
      } finally {
        await filler.close();
      }
    }
    const write = async (authored: Sources, entries: Entries) => {
      const { filler } = fixture([...authored]);
      try {
        return await filler.applyBatch({ kind: "project", snapshot, batch: { entries } });
      } finally {
        await filler.close();
      }
    };
    let pageOff: Sources;
    beforeAll(async () => {
      pageOff = await taskArea({ withDueDate: false, withRecordPage: false });
    }, 180_000);

    type Catalog = Awaited<ReturnType<typeof catalogOf>>;
    const by = (from: Catalog, item: string) =>
      from.instances.find((row) => row.item === `library:${item}`)!;
    /** Recorded fills in the update request form: a child names its template and keeps its key. */
    const requestOf = (fills: Readonly<Record<string, unknown>>): Record<string, any> =>
      Object.fromEntries(
        Object.entries(fills).map(([slot, value]) => {
          const row = value as { kind?: string; items?: unknown[] };
          const child = (item: Record<string, unknown>) => ({
            key: item.key,
            template: { library: (item.item as string).slice("library:".length) },
            fills: requestOf(item.fills as Record<string, unknown>),
          });
          return [
            slot,
            row.kind === "child-template"
              ? { kind: "child-template", ...child(row as Record<string, unknown>) }
              : row.kind === "child-list"
                ? {
                    kind: "child-list",
                    items: row.items!.map((item) => child(item as Record<string, unknown>)),
                  }
                : value,
          ];
        }),
      );
    const clean = (after: Catalog) =>
      expect(after.instances.map((row) => [row.item, row.status.integrity])).toEqual(
        after.instances.map((row) => [row.item, "clean"]),
      );

    it("TaskArea, record page off and on: one save turns on the Tasks fill and gives every form and column the field, as a fresh fill with it", async () => {
      for (const withRecordPage of [false, true]) {
        const basis = withRecordPage ? await taskArea({ withDueDate: false }) : pageOff;
        const before = await catalogOf(basis);
        const applied = await write(basis, [fieldAdd("todo")]);
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        const page = by(before, "CollectionPage").id;
        const record = withRecordPage ? by(before, "RecordPage").id : undefined;
        expect(applied.entries, `record page ${withRecordPage}`).toEqual([
          {
            changed: true,
            places: [
              ...(record === undefined
                ? []
                : [
                    {
                      instance: record,
                      address: "detail/actions[0]/fields",
                      template: "library:EditRecordAction",
                      outcome: "written",
                    },
                    {
                      instance: record,
                      address: "detail/fields",
                      template: "library:RecordDetail",
                      outcome: "follows",
                    },
                  ]),
              {
                instance: page,
                address: "actions[0]/fields",
                template: "library:CreateRecordAction",
                outcome: "written",
              },
              {
                instance: page,
                address: "list/columns",
                template: "library:RecordList",
                outcome: "written",
              },
              {
                instance: page,
                address: "list/rowActions[1]/fields",
                template: "library:EditRecordAction",
                outcome: "written",
              },
            ],
            headers: {
              fields: [{ name: "dueDate", header: "Due date", placeholder: "<new header>" }],
              writes: [expect.objectContaining({ kind: "instance.update", id: page })],
            },
          },
        ]);
        const after = await catalogOf(applied.files);
        clean(after);
        // Each form entry is the one a fresh fill with the field records; the recipe's columns are
        // literal, so the column is the RecordList completion, after the basis columns, headed as a
        // blueprint heads its columns.
        const fresh = await catalogOf(await taskArea({ withDueDate: true, withRecordPage }));
        expect(by(after, "Tasks").record.fills).toEqual(by(fresh, "Tasks").record.fills);
        expect(by(after, "Tasks").record.fills.dueDate).toEqual(literal(true));
        const expected = structuredClone(by(fresh, "CollectionPage").record.fills) as Record<
          string,
          any
        >;
        const columns = (by(before, "CollectionPage").record.fills.list as any).fills.columns;
        expected.list.fills.columns = literal([
          ...columns.value,
          { key: "dueDate", header: "Due date" },
        ]);
        expect(by(after, "CollectionPage").record.fills).toEqual(expected);
        if (withRecordPage)
          expect(by(after, "RecordPage").record.fills).toEqual(
            by(fresh, "RecordPage").record.fills,
          );
      }
    }, 240_000);

    it("merges an explicit update of an instance it writes by address, the explicit slots winning", async () => {
      const before = await catalogOf(pageOff);
      const page = by(before, "CollectionPage");
      const fills = requestOf(page.record.fills);
      const mine = [
        { key: "title", header: "Title" },
        { key: "status", header: "Status" },
        { key: "dueDate", header: "Due date" },
      ];
      // The t2.s3 shape: the model's own columns beside the field add, in one call.
      const columns = {
        kind: "instance.update",
        id: page.id,
        changes: {
          fills: {
            list: { ...fills.list, fills: { columns: literal(mine) } },
          },
        },
      };
      for (const entries of [
        [fieldAdd("todo"), columns],
        [columns, fieldAdd("todo")],
      ] as unknown as Entries[]) {
        const applied = await write(pageOff, entries);
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        const added = entries[0]!.kind === "collection.field.add" ? 0 : 1;
        expect(applied.entries[1 - added]).toEqual({ changed: true });
        expect(
          applied.entries[added]!.places!.map((place) => [
            (place as { address: string }).address,
            place.outcome,
          ]),
        ).toEqual([
          ["actions[0]/fields", "written"],
          ["list/columns", "overridden"],
          ["list/rowActions[1]/fields", "written"],
        ]);
        const after = await catalogOf(applied.files);
        clean(after);
        const list = (by(after, "CollectionPage").record.fills.list as any).fills;
        expect(list.columns).toEqual(literal(mine));
        expect(list.rowActions.items[1].fills.fields.value.at(-1)).toMatchObject({
          name: "dueDate",
        });
        expect(
          (by(after, "CollectionPage").record.fills.actions as any).items[0].fills.fields.value.at(
            -1,
          ),
        ).toMatchObject({ name: "dueDate" });
      }
      // A whole new `list` (a new key, not the recorded one) overrides every place under it; the
      // create form is still written.
      const whole = { ...fills.list, key: "c:new1" };
      const replaced = await write(pageOff, [
        fieldAdd("todo"),
        { kind: "instance.update", id: page.id, changes: { fills: { list: whole } } },
      ] as unknown as Entries);
      if (replaced.kind !== "applied") throw new Error(JSON.stringify(replaced));
      expect(
        replaced.entries[0]!.places!.map((place) => [
          (place as { address: string }).address,
          place.outcome,
        ]),
      ).toEqual([
        ["actions[0]/fields", "written"],
        ["list/columns", "overridden"],
        ["list/rowActions[1]/fields", "overridden"],
      ]);
      const list = (by(await catalogOf(replaced.files), "CollectionPage").record.fills.list as any)
        .fills;
      expect(list.columns.value.map((column: { key: string }) => column.key)).toEqual([
        "title",
        "status",
        "priority",
      ]);
      // Two explicit updates of the instance merge with neither: the second would apply over the
      // field add's write. The message names the fix that saves: both fills in one update, or the
      // update the field add cannot merge in a later write.
      const appended = {
        kind: "instance.update",
        id: page.id,
        changes: {
          append: {
            template: { library: "RecordList" },
            slot: "rowActions",
            children: [{ template: { library: "RemoveRecordAction" }, fills: {} }],
          },
        },
      };
      for (const [second, fix] of [
        [
          columns,
          "Give both updates' changes in one instance.update; it merges with the field add",
        ],
        [
          appended,
          "Entry 2 changes its append, which a field add does not merge: send entry 2 in a later write. Keep entry 0 in this write; it merges with the field add",
        ],
      ] as const)
        expect(
          await write(pageOff, [columns, fieldAdd("todo"), second] as unknown as Entries),
        ).toMatchObject({
          kind: "refused",
          entries: [0, 2],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              message: `Entries 0 and 2 both update template instance ${page.id}, and entry 1, a collection.field.add, also writes its actions[0]/fields, list/columns, list/rowActions[1]/fields. ${fix}`,
              repair: { params: { reason: "same-instance", id: page.id } },
            },
          ],
        });
      // The fix the message names saves: the field add and the fills update, then the append.
      const first = await write(pageOff, [columns, fieldAdd("todo")] as unknown as Entries);
      if (first.kind !== "applied") throw new Error(JSON.stringify(first));
      expect(await write(first.files, [appended] as unknown as Entries)).toMatchObject({
        kind: "applied",
      });
      // Two field adds of one collection refuse, naming both and asking for one.
      const tasks = by(before, "Tasks").id;
      expect(await write(pageOff, [fieldAdd("todo"), fieldAdd("todo")])).toMatchObject({
        kind: "refused",
        entries: [0, 1],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            message: `Entries 0 and 1 both add fields to collection "todo", so both update ${tasks}; list both fields in one collection.field.add`,
            repair: { params: { reason: "same-instance", entries: [0, 1], id: tasks } },
          },
        ],
      });
    }, 240_000);

    it("keeps each entry's index when its updates plan after the entries: a refusal names the request's entries", async () => {
      // With the record page, the field add writes two instances after the entries.
      const basis = await taskArea({ withDueDate: false });
      const list = {
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: listFills,
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: "src/app.tsx", name: "Home" },
          placement: { kind: "last" },
        },
      };
      const linked = fieldAdd("projects", [
        { name: "task", type: "relationship", collection: { ref: 1 } },
      ]);
      expect(
        await write(basis, [fieldAdd("todo"), list, linked] as unknown as Entries),
      ).toMatchObject({
        kind: "refused",
        entries: [2],
        diagnostics: [
          {
            message: expect.stringContaining(
              "operations[2].fields[0].collection names entry 1, whose template declares no collection",
            ),
            repair: { params: { index: 2 } },
          },
        ],
      });
    }, 240_000);

    it("skips a consumer the batch removes, and refuses an update of a consumer it cannot merge, naming the field add and what it writes", async () => {
      const before = await catalogOf(pageOff);
      const page = by(before, "CollectionPage").id;
      const { filler } = fixture([...pageOff]);
      let removed;
      try {
        removed = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [
              fieldAdd("todo"),
              { kind: "instance.remove", id: page },
            ] as unknown as Entries,
            facts: await factsOf(pageOff),
          },
        });
      } finally {
        await filler.close();
      }
      if (removed.kind !== "applied") throw new Error(JSON.stringify(removed));
      expect(
        removed.entries[0]!.places!.map((place) => [
          (place as { address: string }).address,
          place.outcome,
          (place as { reason?: string }).reason,
        ]),
      ).toEqual([
        ["actions[0]/fields", "skipped", "removed"],
        ["list/columns", "skipped", "removed"],
        ["list/rowActions[1]/fields", "skipped", "removed"],
      ]);
      const after = await catalogOf(removed.files);
      expect(after.instances.some((row) => row.id === page)).toBe(false);
      expect(by(after, "Tasks").record.fills.dueDate).toEqual(literal(true));
      // An update that changes more than the fills of an instance the field add writes is not merged.
      const appended = {
        kind: "instance.update",
        id: page,
        changes: {
          append: {
            template: { library: "RecordList" },
            slot: "rowActions",
            children: [{ template: { library: "RemoveRecordAction" }, fills: {} }],
          },
        },
      };
      const repaired = {
        kind: "instance.update",
        id: page,
        changes: { repair: { kind: "replace" } },
      };
      for (const [entries, change] of [
        [[fieldAdd("todo"), appended], "append"],
        [[appended, fieldAdd("todo")], "append"],
        [[fieldAdd("todo"), repaired], "repair"],
      ] as const) {
        const added = entries[0]!.kind === "collection.field.add" ? 0 : 1;
        expect(await write(pageOff, entries as unknown as Entries), change).toMatchObject({
          kind: "refused",
          entries: [0, 1],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              message: `Entries 0 and 1 both write template instance ${page}: entry ${added}, a collection.field.add, writes actions[0]/fields, list/columns, list/rowActions[1]/fields, and entry ${1 - added} changes its ${change}, which a field add does not merge; send that update in a later write`,
              repair: { params: { reason: "same-instance", entries: [0, 1], id: page } },
            },
          ],
        });
      }
    }, 240_000);

    it("two field adds that write different addresses of one instance merge into its one update", async () => {
      // The todo record page lists the projects that link to a todo: one instance, a place of each collection.
      const basis = await taskArea({ withDueDate: false });
      const record = by(await catalogOf(basis), "RecordPage").id;
      const linked = await write(basis, [
        fieldAdd("projects", [{ name: "task", type: "relationship", collection: "todo" }]),
      ]);
      if (linked.kind !== "applied") throw new Error(JSON.stringify(linked));
      const related = await write(linked.files, [
        {
          kind: "instance.update",
          id: record,
          changes: {
            append: {
              template: { library: "RecordDetail" },
              slot: "sections",
              children: [
                {
                  template: { library: "RelatedRecordList" },
                  fills: {
                    relatedCollection: literal("projects"),
                    parentField: { kind: "field-path", path: ["taskId"] },
                    id: { kind: "scope-binding", name: "id" },
                    columns: literal([{ key: "title", header: "Title" }]),
                    createFields: literal([
                      { name: "title", label: "Title", input: "text", required: true },
                    ]),
                  },
                },
              ],
            },
          },
        },
      ] as unknown as Entries);
      if (related.kind !== "applied") throw new Error(JSON.stringify(related));
      const applied = await write(related.files, [
        fieldAdd("todo"),
        fieldAdd("projects", [{ name: "phone", type: "text" }]),
      ]);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      const at = (index: number) =>
        applied.entries[index]!.places!.flatMap((place) =>
          (place as { instance?: string }).instance === record
            ? [[(place as { address: string }).address, place.outcome]]
            : [],
        );
      expect([at(0), at(1)]).toEqual([
        [
          ["detail/actions[0]/fields", "written"],
          ["detail/fields", "follows"],
        ],
        [
          ["detail/sections[0]/createFields", "written"],
          ["detail/sections[0]/columns", "written"],
        ],
      ]);
      const after = await catalogOf(applied.files);
      clean(after);
      // The one update wrote every list: the edit form's due date, the related list's phone column and create field.
      const detail = (by(after, "RecordPage").record.fills.detail as any).fills;
      expect(detail.actions.items[0].fills.fields.value.at(-1)).toMatchObject({ name: "dueDate" });
      expect(detail.sections.items[0].fills.columns.value).toEqual([
        { key: "title", header: "Title" },
        { key: "phone", header: "Phone" },
      ]);
      expect(detail.sections.items[0].fills.createFields.value.at(-1)).toMatchObject({
        name: "phone",
        input: "text",
      });
      // Two field adds of `projects` both write the related list's columns: one entry takes both fields.
      expect(
        await write(related.files, [
          fieldAdd("projects", [{ name: "phone", type: "text" }]),
          fieldAdd("projects", [{ name: "email", type: "text" }]),
        ]),
      ).toMatchObject({
        kind: "refused",
        entries: [0, 1],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            message: `Entries 0 and 1 both add fields to collection "projects", so both write detail/sections[0]/createFields, detail/sections[0]/columns of template instance ${record}; list both fields in one collection.field.add`,
            repair: { params: { reason: "same-instance", entries: [0, 1], id: record } },
          },
        ],
      });
      // The one update refused, with the update merged into it: the refusal names both field adds.
      const refused = await write(related.files, [
        fieldAdd("todo"),
        fieldAdd("projects", [{ name: "phone", type: "text" }]),
        { kind: "instance.update", id: record, changes: { fills: { collection: literal(42) } } },
      ] as unknown as Entries);
      expect(refused).toMatchObject({
        kind: "refused",
        entries: [0, 1, 2],
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            message: expect.stringMatching(
              `^Entries 0 and 1 write template instance ${record} at detail/actions\\[0\\]/fields, detail/sections\\[0\\]/createFields, detail/sections\\[0\\]/columns: Template fill collection has the wrong type`,
            ),
          },
        ],
      });
    }, 240_000);
  });

  describe("batches", () => {
    const update = (id: string, value = true) => ({
      kind: "instance.update" as const,
      id,
      changes: { fills: { sortDescending: { kind: "literal" as const, value } } },
    });
    const edit = (target: Handle, value = "text-lg") => ({
      kind: "nf-edit" as const,
      nfEdit: {
        operations: [
          {
            kind: "jsx.property.set" as const,
            target,
            name: "class",
            valueExpression: JSON.stringify(value),
          },
        ],
      },
    });
    const LIB = {
      path: "lib/badge.tsx",
      source: "export function LibBadge() { return <b>lib</b>; }\n",
    };

    it("plans updates and nf-edit entries without projection facts", async () => {
      const { filler, element, lists } = await project();
      try {
        const entries = [update(lists[0]!.id), edit(element("src/app.tsx", "<h1"))];
        expect(applicationBatchNeedsFactsV1(entries)).toBe(false);
        const applied = await filler.applyBatch({ kind: "project", snapshot, batch: { entries } });
        expect(applied).toMatchObject({
          kind: "applied",
          entries: [{ changed: true }, { changed: true }],
        });
        // The batch is the same batch.
        const set = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [sorted(lists[0]!.id), classed(element("src/app.tsx", "<h1"))] },
        });
        expect(set.kind === "applied" && byPath(set.files)).toEqual(
          applied.kind === "applied" && byPath(applied.files),
        );
        // An area entry plans with the facts; a host that passes none is at fault.
        const tagged = [...entries, { kind: "member.tag" as const, module: "app", area: "lists" }];
        expect(applicationBatchNeedsFactsV1(tagged)).toBe(true);
        await expect(
          filler.applyBatch({ kind: "project", snapshot, batch: { entries: tagged } }),
        ).rejects.toThrow(TypeError);
      } finally {
        await filler.close();
      }
    }, 120_000);

    it("tags an instance root and updates the instance in one executor run, returning the area entry's result", async () => {
      const { filler, authored, lists } = await project();
      try {
        const facts = await factsOf(authored);
        const root = Object.keys(facts.declarations).find((id) => id === rootOf(lists[0]!))!;
        expect(root).toBeDefined();
        const entries = [
          update(lists[0]!.id),
          { kind: "member.tag" as const, node: root as `decl:${string}#${string}`, area: "lists" },
        ];
        const applied = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries, facts },
        });
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        // One batch: the tag first, so its handle names the root before the update replaces it.
        expect(applied.executed.applied.operations[0]).toMatchObject({ status: "changed" });
        expect(applied.entries).toMatchObject([
          { changed: true },
          { changed: true, area: { changed: true, created: ["lists"], member: { node: root } } },
        ]);
        expect(applied.entries[0]).not.toHaveProperty("area");
        expect(applied.catalogEvidence).toBeDefined();
        expect(applied.files.find((file) => file.path === lists[0]!.path)!.source).toContain(
          "@area lists",
        );
        const after = await catalogOf(applied.files);
        expect(
          after.lists.map((row) => [
            row.status.integrity,
            (row.record.fills.sortDescending as { value: boolean }).value,
          ]),
        ).toEqual([
          ["clean", true],
          ["clean", false],
        ]);
      } finally {
        await filler.close();
      }
    }, 120_000);

    it("removes an instance beside another's update in one executor run, reporting its removal rows with catalog evidence", async () => {
      const { filler, authored, lists } = await project();
      try {
        const facts = await factsOf(authored);
        const remove = { kind: "instance.remove" as const, id: lists[0]!.id };
        await expect(
          filler.applyBatch({ kind: "project", snapshot, batch: { entries: [remove] } }),
        ).rejects.toThrow(TypeError);
        const applied = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [update(lists[1]!.id), remove], facts },
        });
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        expect(applied.entries).toMatchObject([
          { changed: true },
          { changed: true, removal: { instances: [lists[0]!.id], routes: [], collections: [] } },
        ]);
        expect(applied.entries[0]).not.toHaveProperty("removal");
        expect(applied.catalogEvidence).toBeDefined();
        const after = await catalogOf(applied.files);
        expect(
          after.lists.map((row) => [
            row.id,
            row.status.integrity,
            (row.record.fills.sortDescending as { value: boolean }).value,
          ]),
        ).toEqual([[lists[1]!.id, "clean", true]]);
        expect(applied.files.find((file) => file.path === "src/app.tsx")!.source).not.toContain(
          `<${lists[0]!.name} />`,
        );
      } finally {
        await filler.close();
      }
    }, 120_000);

    it("holds a catalog update to its own write paths when an area entry writes the same module outside src/", async () => {
      const { authored, ref } = await placedProject();
      // The `Shown` instance's module moved by hand to lib/, which only an area entry may write.
      const own = authored.find((file) => file.path === ref.path)!.source;
      expect(own).toContain('import { GREETING } from "../labels";');
      const moved = [
        ...authored.flatMap((file) =>
          file.path === ref.path
            ? []
            : file.path === "src/app.tsx"
              ? [
                  {
                    ...file,
                    source: file.source.replace('from "./components/shown"', 'from "../lib/shown"'),
                  },
                ]
              : file.path === "src/labels.ts"
                ? [{ ...file, source: `${file.source}export const OTHER = "other";\n` }]
                : [file],
        ),
        { path: "lib/shown.tsx", source: own.replace('from "../labels"', 'from "../src/labels"') },
      ];
      expect((await catalogOf(moved)).instances.find((row) => row.id === ref.id)).toMatchObject({
        path: "lib/shown.tsx",
        status: { integrity: "clean" },
      });
      const { filler } = fixture([...moved]);
      try {
        const facts = await factsOf(moved);
        const tag = { kind: "member.tag" as const, module: "/lib/shown", area: "shared" };
        const retarget = {
          kind: "instance.update" as const,
          id: ref.id,
          changes: {
            fills: {
              source: {
                kind: "external-reference" as const,
                module: "src/labels.ts",
                export: "OTHER",
              },
            },
          },
        };
        expect(
          await filler.applyBatch({ kind: "project", snapshot, batch: { entries: [tag], facts } }),
        ).toMatchObject({ kind: "applied" });
        for (const entries of [
          [tag, retarget],
          [retarget, tag],
        ]) {
          expect(
            await filler.applyBatch({ kind: "project", snapshot, batch: { entries, facts } }),
          ).toMatchObject({
            kind: "refused",
            entries: [entries.indexOf(retarget)],
            diagnostics: [
              { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { path: "lib/shown.tsx" } } },
            ],
          });
        }
      } finally {
        await filler.close();
      }
    }, 120_000);

    it("guards an nf-edit entry and holds each entry to its own write paths, while an area tag on an instance root takes no guard", async () => {
      const { authored } = await placedProject();
      const withLib = [...authored, LIB];
      const { filler } = fixture([...withLib]);
      try {
        const facts = await factsOf(withLib);
        const element = await elementsOf(withLib);
        const { lists } = await catalogOf(withLib);
        const root = rootOf(lists[0]!);
        const lib = Object.entries(facts.declarations).find(
          ([, at]) => at.path === LIB.path,
        )![0] as `decl:${string}#${string}`;
        const tag = { kind: "member.tag" as const, node: root, area: "lists" };
        // The edit inside the instance refuses KST_EDIT_INSIDE_TEMPLATE_INSTANCE and names its own entry; the tag on the instance's root is not refused.
        expect(
          await filler.applyBatch({
            kind: "project",
            snapshot,
            batch: { entries: [tag, edit(element(lists[0]!.path, "<RecordListView"))], facts },
          }),
        ).toMatchObject({
          kind: "refused",
          entries: [1],
          diagnostics: [
            { code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE", repair: { params: { reason: "inside" } } },
          ],
        });
        const applied = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries: [tag, edit(element("src/app.tsx", "<h1"))], facts },
        });
        expect(applied).toMatchObject({
          kind: "applied",
          entries: [{ changed: true, area: { member: { node: root } } }, { changed: true }],
        });
        // An area entry may write outside src/; an element edit there refuses, naming its entry.
        const outside = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [
              { kind: "member.tag", node: lib, area: "lists" },
              edit(element("src/app.tsx", "<h1")),
            ],
            facts,
          },
        });
        if (outside.kind !== "applied") throw new Error(JSON.stringify(outside));
        expect(outside.files.find((file) => file.path === LIB.path)!.source).toContain(
          "/** @area lists */",
        );
        expect(
          await filler.applyBatch({
            kind: "project",
            snapshot,
            batch: { entries: [tag, edit(element(LIB.path, "<b"))], facts },
          }),
        ).toMatchObject({
          kind: "refused",
          entries: [1],
          diagnostics: [
            { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { path: LIB.path } } },
          ],
        });
      } finally {
        await filler.close();
      }
    }, 120_000);
  });

  describe("creates, references and folding", () => {
    const literal = <T>(value: T) => ({ kind: "literal" as const, value });
    const deals = {
      kind: "collection.create" as const,
      name: "deals",
      fields: [{ name: "title", type: "text", required: true }],
    } as ApplicationOperationV1;
    // The tool's placement form, which a retained batch keeps.
    const intoApp = {
      kind: "jsx",
      parent: { kind: "component", path: "src/app.tsx", name: "Home" },
      placement: { kind: "last" },
    };
    const listOf = (collection: unknown, placement: object = intoApp) =>
      ({
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: { ...listFills, collection },
        placement,
      }) as unknown as ApplicationOperationV1;
    async function batchOn(authored: Sources, entries: Entries, withFacts = true) {
      const { filler } = fixture([...authored]);
      try {
        return await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries, ...(withFacts ? { facts: await factsOf(authored) } : {}) },
        });
      } finally {
        await filler.close();
      }
    }

    it("saves one revision: a collection, a list of it with an update folded into its create, both tagged into a new area", async () => {
      const entries = [
        { ...deals, area: "deals" },
        { ...listOf({ ref: 0 }), area: "deals" },
        {
          kind: "instance.update",
          id: { ref: 1 },
          changes: { fills: { sortDescending: literal(true) } },
        },
      ] as Entries;
      const applied = await batchOn(authoredFiles, entries);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries).toMatchObject([
        { changed: true, collection: "deals", area: { created: ["deals"] } },
        {
          changed: true,
          instance: {
            id: expect.stringMatching(/^i:/u),
            root: "decl:components/deals-record-list#DealsRecordList",
          },
          area: { created: [] },
        },
        { changed: true },
      ]);
      expect(applied.entries[2]).not.toHaveProperty("instance");
      const { lists } = await catalogOf(applied.files);
      expect(
        lists.map((row) => [
          row.id,
          row.status.integrity,
          row.record.fills.collection,
          row.record.fills.sortDescending,
        ]),
      ).toEqual([[applied.entries[1]!.instance!.id, "clean", literal("deals"), literal(true)]]);
      const module = applied.files.find((file) => file.source.includes('collection("deals"'))!;
      expect(module.source).toContain("@area deals");
      // The list placed in Home is tagged in its own module.
      expect(
        applied.files.find((file) => file.path === "src/components/deals-record-list.tsx")!.source,
      ).toContain("@area deals");
      expect(applied.files.find((file) => file.path === "src/app.tsx")!.source).not.toContain(
        "@area",
      );
    }, 120_000);

    it("places a create into the root an earlier entry creates, and allocates each create's names and keys after the entries before it", async () => {
      const projects = literal("projects");
      // A component whose one return is its element: `Ref`'s `<p>`.
      const shown = {
        kind: "instance.create",
        template: { project: { path: "src/Ref.tsx", export: "Ref" } },
        name: "Shown",
        fills: {
          source: { kind: "external-reference", module: "src/labels.ts", export: "GREETING" },
        },
        placement: intoApp,
      } as unknown as ApplicationOperationV1;
      const applied = await batchOn(
        authoredFiles,
        [
          shown,
          listOf(projects),
          listOf(projects, { kind: "jsx", parent: { ref: 0 }, placement: { kind: "last" } }),
        ],
        false,
      );
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      const made = applied.entries.map((row) => row.instance!);
      expect(new Set(made.map((row) => row.id)).size).toBe(3);
      expect(new Set(made.map((row) => row.root)).size).toBe(3);
      const [first, , third] = made.map((row) => row.root.slice(row.root.indexOf("#") + 1));
      // The second list renders inside Shown's element, in Shown's own module.
      const shownModule = applied.files.find((file) =>
        file.source.includes(`export function ${first}(`),
      )!;
      expect(shownModule.path).toBe("src/components/shown.tsx");
      const body = shownModule.source.slice(
        shownModule.source.indexOf(`function ${first}(`),
        shownModule.source.indexOf("\n}\n", shownModule.source.indexOf(`function ${first}(`)),
      );
      expect(body).toContain(`<${third} />`);
      const { instances } = await catalogOf(applied.files);
      expect(instances.map((row) => row.id).sort()).toEqual(made.map((row) => row.id).sort());
      // Each placed instance has its own module; a name avoids only its mount module's bindings,
      // so the list mounted in Shown takes the first list's name in a numbered module.
      expect(instances.map((row) => [row.path, row.name]).sort()).toEqual([
        ["src/components/projects-record-list-2.tsx", "ProjectsRecordList"],
        ["src/components/projects-record-list.tsx", "ProjectsRecordList"],
        ["src/components/shown.tsx", "Shown"],
      ]);
      // As two saves would: Shown's code now holds the list's use.
      expect(Object.fromEntries(instances.map((row) => [row.id, row.status.integrity]))).toEqual({
        [made[0]!.id!]: "diverged",
        [made[1]!.id!]: "clean",
        [made[2]!.id!]: "clean",
      });
    }, 120_000);

    it("names a collection an earlier entry creates in a relationship, a collection slot and an assembly part", async () => {
      const crud = {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "recipes",
          titleField: "name",
          fields: [{ name: "name", type: "text" }],
        },
      } as unknown as ApplicationOperationV1;
      const notes = {
        kind: "collection.create",
        name: "notes",
        fields: [
          { name: "title", type: "text" },
          { name: "deal", type: "relationship", collection: { ref: 0 } },
          { name: "recipe", type: "relationship", collection: { ref: 1, part: "collection" } },
        ],
      } as unknown as ApplicationOperationV1;
      const applied = await batchOn(authoredFiles, [deals, crud, notes, listOf({ ref: 2 })], false);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries).toMatchObject([
        { changed: true, collection: "deals" },
        {
          changed: true,
          assembly: {
            id: expect.stringMatching(/^a:/u),
            parts: {
              main: { id: expect.stringMatching(/^i:/u) },
              collection: { id: expect.stringMatching(/^i:/u), collection: "recipes" },
              record: { id: expect.stringMatching(/^i:/u) },
            },
          },
        },
        { changed: true, collection: "notes" },
        { changed: true, instance: {} },
      ]);
      expect(applied.entries[1]!.assembly!.parts.main).not.toHaveProperty("collection");
      const module = applied.files.find((file) =>
        file.source.includes('collection("notes"'),
      )!.source;
      expect(module).toMatch(/deal: \{ type: "relationship", collection: "deals" \}/u);
      expect(module).toMatch(/recipe: \{ type: "relationship", collection: "recipes" \}/u);
      const { lists } = await catalogOf(applied.files);
      expect(
        lists.find((row) => row.id === applied.entries[3]!.instance!.id)!.record.fills.collection,
      ).toEqual(literal("notes"));
    }, 120_000);

    it("CRUD with a blob field: every create and edit form takes the file, with the chosen accept list and a grant", async () => {
      const DOCUMENTS =
        "application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation";
      const crud = {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "expenses",
          titleField: "title",
          fields: [
            { name: "title", type: "text", required: true },
            { name: "receipt", type: "blob", required: true },
          ],
          fileAccept: { receipt: "documents" },
        },
      } as unknown as ApplicationOperationV1;
      const applied = await batchOn(authoredFiles, [crud], false);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      const forms = applied.files.filter((file) => file.source.includes("<CreateRecordForm"));
      // The list page's Create and Edit, and the record page's Edit.
      expect(forms.map((file) => file.source.match(/<CreateRecordForm\b/gu)!.length)).toEqual([
        2, 1,
      ]);
      for (const { source } of forms) {
        expect(source.match(/input: "file"/gu)).toHaveLength(
          source.match(/<CreateRecordForm\b/gu)!.length,
        );
        expect(source.match(/grantUpload=\{/gu)).toHaveLength(
          source.match(/<CreateRecordForm\b/gu)!.length,
        );
        expect(source).toContain(`fileAccept={{ receipt: "${DOCUMENTS}" }}`);
        expect(source).toContain("Storage.grantUpload({ accept: accept })");
        expect(source).toMatch(/import \{ Storage \} from "karst\/storage";/u);
      }
    }, 120_000);

    it("a blob field added to a CRUD assembly gives its create and edit forms the file input", async () => {
      const title = { name: "title", type: "text", required: true };
      const created = await batchOn(
        authoredFiles,
        [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            params: { collection: "expenses", titleField: "title", fields: [title] },
          } as unknown as ApplicationOperationV1,
        ],
        false,
      );
      if (created.kind !== "applied") throw new Error(JSON.stringify(created));
      const id = created.entries[0]!.assembly!.id;
      expect(created.files.some((file) => file.source.includes('input: "file"'))).toBe(false);
      const updated = await batchOn(
        created.files,
        [
          {
            kind: "assembly.update",
            id,
            changes: {
              params: { fields: [title, { name: "receipt", type: "blob" }] },
            },
          } as unknown as ApplicationOperationV1,
        ],
        false,
      );
      if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
      const forms = updated.files.filter((file) => file.source.includes("<CreateRecordForm"));
      expect(forms.length).toBeGreaterThan(0);
      for (const { source } of forms) {
        const count = source.match(/<CreateRecordForm\b/gu)!.length;
        expect(source.match(/name: "receipt", label: "Receipt", input: "file"/gu)).toHaveLength(
          count,
        );
        expect(source.match(/grantUpload=\{/gu)).toHaveLength(count);
        expect(source).toContain('fileAccept={{ receipt: "image/png,');
      }
      // A documents choice holds through a later update that leaves fileAccept out.
      const update = async (files: typeof created.files, params: object) => {
        const result = await batchOn(
          files,
          [
            {
              kind: "assembly.update",
              id,
              changes: { params },
            } as unknown as ApplicationOperationV1,
          ],
          false,
        );
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return result.files;
      };
      const receipt = { name: "receipt", type: "blob" };
      const chosen = await update(updated.files, { fileAccept: { receipt: "documents" } });
      const later = await update(chosen, {
        fields: [title, receipt, { name: "note", type: "text" }],
      });
      for (const files of [chosen, later]) {
        const sources = files.filter((file) => file.source.includes("<CreateRecordForm"));
        expect(sources.length).toBeGreaterThan(0);
        for (const { source } of sources) {
          expect(source).toContain('fileAccept={{ receipt: "application/pdf,');
          expect(source).not.toContain('receipt: "image/png,');
        }
      }
      expect(later.some((file) => file.source.includes('name: "note"'))).toBe(true);
    }, 120_000);

    describe("a second Tasks fill", () => {
      const tasks = (fills: object = {}, path = "src/tasks.ts") =>
        ({
          kind: "instance.create",
          template: { library: "Tasks" },
          fills,
          placement: { kind: "new-module", path },
        }) as unknown as ApplicationOperationV1;
      const pageOf = (collection: unknown, path: string) =>
        ({
          kind: "instance.create",
          template: { library: "CollectionPage" },
          fills: {
            collection,
            list: {
              kind: "child-template",
              template: { library: "RecordList" },
              fills: {
                titleField: { kind: "field-path", path: ["title"] },
                sortDescending: literal(false),
                presentation: literal("table"),
              },
            },
          },
          placement: { kind: "route", path },
        }) as unknown as ApplicationOperationV1;

      it("under a new name writes that collection", async () => {
        const applied = await batchOn(
          authoredFiles,
          [tasks(), tasks({ name: literal("chore") }, "src/chores.ts"), listOf({ ref: 1 })],
          false,
        );
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        expect(applied.entries).toMatchObject([
          { changed: true, collection: "task", instance: { id: expect.stringMatching(/^i:/u) } },
          { changed: true, collection: "chore", instance: { id: expect.stringMatching(/^i:/u) } },
          { changed: true, instance: {} },
        ]);
        expect(applied.files.find((file) => file.path === "src/tasks.ts")!.source).toContain(
          'collection("task"',
        );
        expect(applied.files.find((file) => file.path === "src/chores.ts")!.source).toContain(
          'collection("chore"',
        );
        const { lists } = await catalogOf(applied.files);
        expect(
          lists.find((row) => row.id === applied.entries[2]!.instance!.id)!.record.fills.collection,
        ).toEqual(literal("chore"));
      }, 120_000);

      it("under a fitting existing name reuses it: it writes nothing, a page over it reads it, and a page whose route is taken refuses KST_SOURCE_REQUEST_INVALID naming a free path", async () => {
        const applied = await batchOn(
          authoredFiles,
          [tasks(), tasks({}, "src/more-tasks.ts"), listOf({ ref: 1 })],
          false,
        );
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        expect(applied.entries).toMatchObject([
          { changed: true, collection: "task" },
          { changed: false, collection: "task" },
          { changed: true, instance: {} },
        ]);
        expect(applied.entries[1]).not.toHaveProperty("instance");
        expect(applied.files.map((file) => file.path)).not.toContain("src/more-tasks.ts");
        const { lists } = await catalogOf(applied.files);
        expect(
          lists.find((row) => row.id === applied.entries[2]!.instance!.id)!.record.fills.collection,
        ).toEqual(literal("task"));
        const clash = await batchOn(
          authoredFiles,
          [
            tasks(),
            pageOf({ ref: 0 }, "src/task-page.tsx"),
            tasks({}, "src/more-tasks.ts"),
            pageOf({ ref: 2 }, "src/more-task-page.tsx"),
          ],
          false,
        );
        expect(clash).toMatchObject({
          kind: "refused",
          entries: [3],
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              message: expect.stringContaining("/task-2"),
              repair: { params: { reason: "invalid-path", expected: "/task-2" } },
            },
          ],
        });
      }, 120_000);

      it("beside another fill of one set under the same default name refuses KST_COLLECTION_DECLARATIONS_INVALID, not a case clash", async () => {
        const { filler } = fixture([...authoredFiles]);
        try {
          const tasksFill = (path: string) => ({
            template: { library: "Tasks" },
            fills: {},
            placement: { kind: "module" as const, path },
          });
          expect(
            await filler.applySet({
              kind: "project",
              snapshot,
              fills: [tasksFill("src/tasks.ts"), tasksFill("src/more-tasks.ts")],
            }),
          ).toMatchObject({
            kind: "refused",
            fill: 1,
            diagnostics: [
              {
                code: "KST_COLLECTION_DECLARATIONS_INVALID",
                message: expect.stringContaining(
                  "Another fill of this set creates collection task",
                ),
                repair: { params: { reason: "duplicate-collection", collection: "task" } },
              },
            ],
          });
        } finally {
          await filler.close();
        }
      }, 120_000);

      it("under an existing name whose fields do not fit refuses KST_BLUEPRINT_COLLECTION_MISMATCH naming them", async () => {
        const refused = await batchOn(
          authoredFiles,
          [tasks(), tasks({ dueDate: literal(true), notes: literal(true) }, "src/more-tasks.ts")],
          false,
        );
        expect(refused).toMatchObject({
          kind: "refused",
          entries: [1],
          diagnostics: [
            {
              code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
              message:
                "Template Tasks cannot use the existing collection task. " +
                "The template declares the field dueDate, and the collection task has no field dueDate. " +
                "The template declares the field notes, and the collection task has no field notes. " +
                "To create a new collection: 1. give the template's collection a name no collection has; 2. send the request again; task then stays unused. " +
                "To use task instead, first change its fields by hand so they fit.",
              repair: {
                id: "fix-blueprint-collection",
                params: { template: "Tasks", collection: "task", fields: ["dueDate", "notes"] },
              },
            },
          ],
        });
      }, 120_000);
    });

    it("refuses a reference that names nothing the field takes (kind), a part that is off or missing (part), and a fold with no create equivalent (fold)", async () => {
      const crud = {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "recipes",
          titleField: "name",
          fields: [{ name: "name", type: "text" }],
          withRecordPage: false,
        },
      } as unknown as ApplicationOperationV1;
      const into = (ref: object) => ({
        kind: "existing-module",
        module: ref,
        placement: { kind: "end" },
      });
      const notes = { ...deals, name: "notes" };
      const refusal = (index: number, reason: string, field: string) => ({
        kind: "refused",
        entries: [index],
        diagnostics: [
          {
            code: "KST_APPLICATION_REFERENCE_UNRESOLVED",
            repair: { params: expect.objectContaining({ reason, index, field }) },
          },
        ],
      });
      for (const [entries, index, reason, field] of [
        // A list declares no collection, and an assembly is named by its parts.
        [
          [listOf(literal("projects")), listOf({ ref: 0 })],
          1,
          "kind",
          "operations[1].fills.collection",
        ],
        [[crud, listOf({ ref: 0 })], 1, "kind", "operations[1].fills.collection"],
        [
          [deals, { kind: "member.tag", module: "app", area: { ref: 0 } }],
          1,
          "kind",
          "operations[1].area",
        ],
        // A field folded into its create is named at its place in its own entry.
        [
          [
            { kind: "area.create", slug: "sales" },
            deals,
            {
              kind: "collection.field.add",
              collection: { ref: 1 },
              fields: [{ name: "owner", type: "relationship", collection: { ref: 0 } }],
            },
          ],
          2,
          "kind",
          "operations[2].fields[0].collection",
        ],
        // A collection create makes no component or module to place a create in.
        [
          [deals, listOf(literal("projects"), into({ ref: 0 }))],
          1,
          "kind",
          "operations[1].placement.module",
        ],
        [
          [
            deals,
            listOf(literal("projects"), {
              kind: "jsx",
              parent: { ref: 0 },
              placement: { kind: "last" },
            }),
          ],
          1,
          "kind",
          "operations[1].placement.parent",
        ],
        [
          [crud, listOf(literal("projects"), into({ ref: 0, part: "record" }))],
          1,
          "part",
          "operations[1].placement.module",
        ],
        [
          [crud, listOf(literal("projects"), into({ ref: 0, part: "nope" }))],
          1,
          "part",
          "operations[1].placement.module",
        ],
        [
          [deals, listOf(literal("projects")), { kind: "instance.remove", id: { ref: 1 } }],
          2,
          "fold",
          "operations[2].id",
        ],
        [
          [
            listOf(literal("projects")),
            {
              kind: "instance.update",
              id: { ref: 0 },
              changes: { fills: {}, override: { root: "x" } },
            },
          ],
          1,
          "fold",
          "operations[1].changes.override",
        ],
        [
          [crud, { kind: "member.tag", node: { ref: 0, part: "main" }, area: "deals" }],
          1,
          "fold",
          "operations[1].node",
        ],
        // A template's or an assembly part's collection takes its fields in its create.
        [
          [
            crud,
            {
              kind: "collection.field.add",
              collection: { ref: 0, part: "collection" },
              fields: [{ name: "note", type: "text" }],
            },
          ],
          1,
          "fold",
          "operations[1].collection",
        ],
        [
          [
            deals,
            {
              kind: "collection.field.add",
              collection: { ref: 0, part: "collection" },
              fields: [],
            },
          ],
          1,
          "part",
          "operations[1].collection",
        ],
        // Folded content naming an entry from its create on: the create would be planned before that entry.
        [
          [
            deals,
            listOf(literal("projects")),
            notes,
            {
              kind: "instance.update",
              id: { ref: 1 },
              changes: { fills: { collection: { ref: 2 } } },
            },
          ],
          3,
          "fold",
          "operations[3].changes.fills.collection",
        ],
        [
          [
            deals,
            notes,
            {
              kind: "collection.field.add",
              collection: { ref: 0 },
              fields: [{ name: "note", type: "relationship", collection: { ref: 1 } }],
            },
          ],
          2,
          "fold",
          "operations[2].fields[0].collection",
        ],
        [
          [
            deals,
            crud,
            {
              kind: "assembly.update",
              id: { ref: 1 },
              changes: {
                params: { withRecordPage: true },
                placements: { record: into({ ref: 1, part: "main" }) },
              },
            },
          ],
          2,
          "fold",
          "operations[2].changes.placements.record.module",
        ],
      ] as const) {
        expect(
          await batchOn(authoredFiles, entries as unknown as Entries),
          `${reason} ${field}`,
        ).toMatchObject(refusal(index, reason, field));
      }
      // A field add naming a field the create it joins gives would replace that field.
      expect(
        await batchOn(authoredFiles, [
          deals,
          {
            kind: "collection.field.add",
            collection: { ref: 0 },
            fields: [{ name: "title", type: "number" }],
          },
        ] as Entries),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [
          {
            code: "KST_COLLECTION_FIELD_ADD_REFUSED",
            repair: {
              params: { collection: "deals", reason: "name-taken", field: "title", index: 1 },
            },
          },
        ],
      });
    }, 120_000);

    it("tags a created root by reference into an area the batch creates, and writes the slug a later rename or dissolve leaves", async () => {
      // The list placed in Home is written to its own module, which holds its tag.
      const appOf = (applied: Awaited<ReturnType<typeof batchOn>>) => {
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        return applied.files.find(
          (file) => file.path === "src/components/projects-record-list.tsx",
        )!.source;
      };
      const projects = literal("projects");
      const tagged = await batchOn(authoredFiles, [
        listOf(projects),
        { kind: "area.create", slug: "deals" },
        { kind: "member.tag", node: { ref: 0 }, area: { ref: 1 } },
      ] as Entries);
      // The area is the area.create's; the create takes it from the folded tag, which follows it.
      expect(tagged).toMatchObject({
        kind: "applied",
        entries: [
          { changed: true, instance: {}, area: { created: [] } },
          { changed: true, area: { created: ["deals"] } },
          {
            changed: true,
            area: {
              created: [],
              member: { node: "decl:components/projects-record-list#ProjectsRecordList" },
            },
          },
        ],
      });
      if (tagged.kind !== "applied") throw new Error("not applied");
      const root = tagged.entries[0]!.instance!.root.slice(
        "decl:components/projects-record-list#".length,
      );
      // The tag block goes above the root's marker block.
      const app = appOf(tagged);
      const marker = app.lastIndexOf("/** @template-instance", app.indexOf(`function ${root}(`));
      expect(app.slice(0, marker).endsWith("/** @area deals */\n")).toBe(true);
      // A rename after the create: the create writes the new slug.
      const renamed = appOf(
        await batchOn(authoredFiles, [
          { ...listOf(projects), area: "xx" },
          { kind: "area.update", area: "xx", slug: "yy" },
        ] as Entries),
      );
      expect(renamed).toContain("@area yy");
      expect(renamed).not.toContain("@area xx");
      // A dissolve of an area only the create names: the create writes no tag.
      expect(
        appOf(
          await batchOn(authoredFiles, [
            { ...listOf(projects), area: "xx" },
            { kind: "area.dissolve", area: "xx" },
          ] as Entries),
        ),
      ).not.toContain("@area");
    }, 120_000);

    it("fills a part an assembly update turns on against the schema the entries before it leave", async () => {
      const title = { name: "title", type: "text" };
      // A CRUD over the hand-written projects, without its record page.
      const placed = fixture(authoredFiles);
      let authored: Sources;
      try {
        const result = await placed.filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              blueprint: "CRUD",
              params: {
                collection: "projects",
                titleField: "title",
                fields: [title],
                withRecordPage: false,
              },
            },
          ],
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        authored = result.files;
      } finally {
        await placed.filler.close();
      }
      const assembly = (await catalogOf(authored)).part("main").assembly!;
      const applied = await batchOn(
        authored,
        [
          {
            kind: "collection.field.add",
            collection: "projects",
            fields: [{ name: "phone", type: "text" }],
          },
          {
            kind: "assembly.update",
            id: assembly,
            changes: { params: { titleField: "phone", withRecordPage: true } },
          },
        ] as Entries,
        false,
      );
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries).toMatchObject([{ changed: true }, { changed: true }]);
      const after = await catalogOf(applied.files);
      expect(JSON.stringify(after.part("record").record.fills)).toContain('"phone"');
    }, 120_000);

    it("names the folded entry whose content a create refuses, and saves nothing when the last entry refuses", async () => {
      const unknownField = {
        kind: "instance.update",
        id: { ref: 1 },
        changes: { fills: { titleField: { kind: "field-path", path: ["nope"] } } },
      } as unknown as ApplicationOperationV1;
      const refused = await batchOn(
        authoredFiles,
        [deals, listOf(literal("projects")), unknownField],
        false,
      );
      expect(refused).toMatchObject({ kind: "refused", entries: [2] });
      expect(refused).not.toHaveProperty("files");
      expect(
        await batchOn(
          authoredFiles,
          [
            deals,
            listOf({ ref: 0 }),
            {
              kind: "instance.update",
              id: "i:none",
              changes: { fills: {} },
            } as ApplicationOperationV1,
          ],
          false,
        ),
      ).toMatchObject({
        kind: "refused",
        entries: [2],
        diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
      });
      // A placement a folded assembly update gives, which the create refuses, is that update's.
      const crud = {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "recipes",
          titleField: "name",
          fields: [{ name: "name", type: "text" }],
          withRecordPage: false,
        },
      };
      const addressed = {
        kind: "assembly.update",
        id: { ref: 0 },
        changes: {
          params: { withRecordPage: true },
          placements: {
            record: {
              kind: "existing-module",
              module: { kind: "module", path: "src/app.tsx" },
              placement: { kind: "after", target: { rosterId: "r1" } },
            },
          },
        },
      };
      expect(await batchOn(authoredFiles, [crud, addressed] as Entries, false)).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining("operations[1].changes.placements.record"),
            repair: { params: { index: 1 } },
          },
        ],
      });
    }, 120_000);

    it("loses no create mounted in the element an element edit sets the children of: the edit refuses after the create, and sets the text before it", async () => {
      // Element edits cannot remove, move or replace the returned element a JSX placement mounts in, and set only text content.
      const texted = authoredFiles.map((file) =>
        file.path === "src/app.tsx"
          ? { ...file, source: app.replace(/<main>.*<\/main>/u, "<main>Hi</main>") }
          : file,
      );
      const taking = {
        kind: "nf-edit",
        nfEdit: {
          operations: [
            {
              kind: "jsx.content.set",
              target: (await elementsOf(texted))("src/app.tsx", "<main"),
              content: { kind: "text", text: "None" },
            },
          ],
        },
      };
      expect(
        await batchOn(texted, [listOf(literal("projects")), taking] as unknown as Entries, false),
      ).toMatchObject({
        kind: "refused",
        entries: [1],
        diagnostics: [
          { code: "KST_SOURCE_OPERATION_INAPPLICABLE", repair: { params: { reason: "jsx-form" } } },
        ],
      });
      const applied = await batchOn(
        texted,
        [taking, listOf(literal("projects"))] as unknown as Entries,
        false,
      );
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.files.find((file) => file.path === "src/app.tsx")!.source).toMatch(
        /<main>\s*None\s*<ProjectsRecordList \/>\s*<\/main>/u,
      );
    }, 120_000);

    it("issues an update's catalog evidence beside creates", async () => {
      const { authored, lists } = await placedProject();
      const applied = await batchOn(
        authored,
        [listOf(literal("projects")), sorted(lists[0]!.id)],
        false,
      );
      expect(applied).toMatchObject({
        kind: "applied",
        entries: [{ changed: true, instance: {} }, { changed: true }],
      });
      expect(applied.kind === "applied" && applied.catalogEvidence).toBeDefined();
      // Creates alone change no instance a basis holds.
      const created = await batchOn(authored, [listOf(literal("projects"))], false);
      expect(created.kind === "applied" && created.catalogEvidence).toBeUndefined();
    }, 120_000);

    it("plans a retained batch again with the same bytes and ids, and a later batch addresses what it created", async () => {
      const entries = [
        { ...deals, area: "deals" },
        { ...listOf({ ref: 0 }), area: "deals" },
        {
          kind: "instance.update",
          id: { ref: 1 },
          changes: { fills: { sortDescending: literal(true) } },
        },
      ] as Entries;
      const facts = await factsOf(authoredFiles);
      const first = await batchOn(authoredFiles, entries);
      // A lost preparation is planned again from the retained batch, its references unresolved.
      const retained = ownRetainedApplicationBatchV1(
        JSON.parse(JSON.stringify({ entries, facts })),
      );
      expect(retained.entries[1]).toMatchObject({ fills: { collection: { ref: 0 } } });
      const { filler } = fixture([...authoredFiles]);
      let second: Awaited<ReturnType<typeof batchOn>>;
      try {
        second = await filler.applyBatch({ kind: "project", snapshot, batch: retained });
      } finally {
        await filler.close();
      }
      if (first.kind !== "applied" || second.kind !== "applied")
        throw new Error(JSON.stringify([first, second]));
      expect(byPath(second.files)).toEqual(byPath(first.files));
      expect(second.entries).toEqual(first.entries);
      // The next batch names the created instance by id and its root by node.
      const made = first.entries[1]!.instance!;
      const next = await batchOn(first.files, [
        {
          kind: "instance.update",
          id: made.id!,
          changes: { fills: { sortDescending: literal(false) } },
        },
        { kind: "member.move", node: made.root, area: "pipeline" },
      ] as Entries);
      expect(next).toMatchObject({
        kind: "applied",
        entries: [
          { changed: true },
          { changed: true, area: { created: ["pipeline"], member: { node: made.root } } },
        ],
      });
    }, 120_000);
  });

  describe("area.delete", () => {
    const literal = <T>(value: T) => ({ kind: "literal" as const, value });
    const into = (path: string, name: string) => ({
      kind: "jsx",
      parent: { kind: "component", path, name },
      placement: { kind: "last" },
    });
    const deleteDeals = (collections?: "remove") =>
      ({
        kind: "area.delete",
        area: "deals",
        ...(collections === undefined ? {} : { collections }),
      }) as ApplicationOperationV1;
    const listIn = (collection: string, placement: object, area: string) =>
      ({
        kind: "instance.create",
        template: { library: "RecordList" },
        fills: { ...listFills, collection: literal(collection) },
        placement,
        area,
      }) as unknown as ApplicationOperationV1;
    // Two areas: crm's page, and deals' page, badge, collection and record. Deals' helpers are inferred: dealTitle and label by use, ping and pong by co-location.
    const twoAreas: Sources = [
      ...authoredFiles.map((file) =>
        file.path !== "src/app.tsx"
          ? file
          : {
              ...file,
              source: `import { createRouter } from "@solidjs/router";
import { DealsPage } from "./deals/page";
import { ProjectsPage } from "./crm/page";
import "./App.css";
export function Home() { return <main><h1>Home</h1></main>; }
export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/deals", component: DealsPage }, { path: "/projects", component: ProjectsPage }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
            },
      ),
      {
        path: "src/crm/page.tsx",
        source:
          "/** @area crm */\nexport function ProjectsPage() { return <section><h2>Projects</h2></section>; }\n",
      },
      {
        path: "src/deals/page.tsx",
        source: `import { dealTitle } from "./util";
/** @area deals */
export function DealsPage() { return <section><h2>{dealTitle()}</h2><DealBadge /></section>; }
/** @area deals */
export function DealBadge() { return <b>deal</b>; }
function ping(n: number): number { return n > 0 ? pong(n - 1) : 0; }
function pong(n: number): number { return ping(n); }
`,
      },
      {
        path: "src/deals/util.ts",
        source:
          'export function dealTitle() { return label("Deals"); }\nfunction label(text: string) { return text.toUpperCase(); }\n',
      },
      {
        path: "src/deals/schema.ts",
        source:
          'import { collection } from "karst/db";\n/** @area deals */\nexport const Deals = collection("deals", { title: { type: "text", required: true } });\n',
      },
      // A module default: the tag is on the import, which declares no node.
      {
        path: "src/deals/notes.ts",
        source:
          '/** @area deals */\nimport { collection } from "karst/db";\nexport const Notes = collection("notes", { body: { type: "text" } });\n',
      },
    ];
    /**
     * `twoAreas` with deals' record, and generated code: a page (`Shown`, a `Ref` instance) in DealsPage with a list placed inside it, both in deals,
     * and crm's list of deals in ProjectsPage. `extra` files join before the generated code is created.
     */
    async function areas(
      extra: Sources = [],
      replaced: (sources: Sources) => Sources = (sources) => sources,
      more: Entries = [],
    ) {
      const authored = replaced([...twoAreas, ...extra]);
      const shown = {
        kind: "instance.create",
        template: { project: { path: "src/Ref.tsx", export: "Ref" } },
        name: "Shown",
        fills: {
          source: { kind: "external-reference", module: "src/labels.ts", export: "GREETING" },
        },
        placement: into("src/deals/page.tsx", "DealsPage"),
        area: "deals",
      } as unknown as ApplicationOperationV1;
      const entries = [
        { kind: "area.create", slug: "deals", name: "Deals" },
        shown,
        listIn("deals", { kind: "jsx", parent: { ref: 1 }, placement: { kind: "last" } }, "deals"),
        listIn("deals", into("src/crm/page.tsx", "ProjectsPage"), "crm"),
        ...more,
      ] as Entries;
      const { filler } = fixture([...authored]);
      try {
        const applied = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries, facts: await factsOf(authored) },
        });
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        const files: Sources = applied.files;
        return {
          files,
          shown: applied.entries[1]!.instance!.id!,
          list: applied.entries[2]!.instance!.id!,
          crm: applied.entries[3]!.instance!.id!,
          more: applied.entries.slice(4),
          facts: await factsOf(files, true),
        };
      } finally {
        await filler.close();
      }
    }
    async function write(
      authored: Sources,
      entries: Entries,
      facts?: Awaited<ReturnType<typeof factsOf>>,
    ) {
      const { filler } = fixture([...authored]);
      try {
        return await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: { entries, facts: facts ?? (await factsOf(authored, true)) },
        });
      } finally {
        await filler.close();
      }
    }

    it("deletes an area's explicit members, its unreachable inferred helpers and record, keeps its collection untagged, and leaves the client entry", async () => {
      const { files, facts, shown, list, crm } = await areas();
      const applied = await write(files, [deleteDeals()], facts);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      const after = byPath(applied.files);
      for (const path of [
        "src/deals/page.tsx",
        "src/deals/util.ts",
        "src/areas/deals.area.ts",
        "src/labels.ts",
      ])
        expect(after).not.toHaveProperty([path]);
      expect(after["src/deals/schema.ts"]).toContain('collection("deals"');
      expect(after["src/deals/schema.ts"]).not.toContain("@area");
      expect(after["src/deals/notes.ts"]).toContain('collection("notes"');
      expect(after["src/deals/notes.ts"]).not.toContain("@area");
      expect(after["src/app.tsx"]).toContain("export default function App()");
      expect(after["src/app.tsx"]).not.toContain("DealsPage");
      expect(after["src/crm/page.tsx"]).toContain("@area crm");
      expect(applied.catalogEvidence).toBeDefined();
      expect(applied.entries).toMatchObject([
        {
          changed: true,
          removal: {
            instances: [list, shown].sort(),
            routes: ["/deals"],
            collections: [],
            area: { slug: "deals", collections: ["deals", "notes"] },
          },
        },
      ]);
      const members = applied.entries[0]!.removal!.area!.members;
      expect(
        members.filter((row) => row.inferred === "unreachable").map((row) => row.node),
      ).toEqual([
        "decl:deals/page#ping",
        "decl:deals/page#pong",
        "decl:deals/util#dealTitle",
        "decl:deals/util#label",
        "decl:labels#GREETING",
      ]);
      expect(members.filter((row) => row.inferred === undefined).map((row) => row.node)).toEqual(
        expect.arrayContaining(["decl:deals/page#DealBadge", "decl:deals/page#DealsPage"]),
      );
      expect((await catalogOf(applied.files)).instances.map((row) => row.id)).toEqual([crm]);
    }, 240_000);

    const page = (sources: Sources, edit: (source: string) => string) =>
      sources.map((file) =>
        file.path === "src/deals/page.tsx" ? { ...file, source: edit(file.source) } : file,
      );
    const crmPage = (source: string): Sources => [{ path: "src/crm/page.tsx", source }];
    const reasons = (refused: Awaited<ReturnType<typeof write>>) =>
      refused.kind !== "refused"
        ? JSON.stringify(refused)
        : Object.fromEntries(
            refused.diagnostics.map((row) => [
              row.repair.params!.reason as string,
              row.repair.params!.nodes,
            ]),
          );

    it("refuses KST_AREA_DELETE_REFUSED with every hit together: a kept use, a child area, and inferred members kept code reaches", async () => {
      // Crm renders the explicit DealBadge and the inferred DealChip, and calls the inferred ping, which reaches pong.
      const exported = (sources: Sources) =>
        page(
          sources,
          (source) =>
            source.replace("function ping", "export function ping") +
            "export function DealChip() { return <i>chip</i>; }\n",
        );
      const { files, facts } = await areas(
        [],
        (sources) =>
          exported(sources).map((file) =>
            file.path !== "src/crm/page.tsx"
              ? file
              : crmPage(
                  'import { DealBadge, DealChip, ping } from "../deals/page";\n/** @area crm */\nexport function ProjectsPage() { return <section><h2>{ping(1)}</h2><DealBadge /><DealChip /></section>; }\n',
                )[0]!,
          ),
        [{ kind: "area.create", slug: "sub", parent: "deals" }] as Entries,
      );
      const refused = await write(files, [deleteDeals()], facts);
      expect(refused).toMatchObject({ kind: "refused", entries: [0] });
      expect(reasons(refused)).toEqual({
        "child-area": ["area:sub"],
        used: ["decl:deals/page#DealBadge"],
        inferred: ["decl:deals/page#DealChip", "decl:deals/page#ping", "decl:deals/page#pong"],
      });
      if (refused.kind !== "refused") return;
      expect(
        refused.diagnostics.every(
          (row) =>
            row.code === "KST_AREA_DELETE_REFUSED" &&
            row.repair.id === "revise-area-delete" &&
            row.repair.params!.area === "deals" &&
            row.repair.params!.index === 0,
        ),
      ).toBe(true);
      expect(
        refused.diagnostics.find((row) => row.repair.params!.reason === "inferred")!.message,
      ).toContain("member.tag");
    }, 240_000);

    it("refuses an explicit member that is the routes table or the client entry (entry)", async () => {
      const app = (edit: (source: string) => string): Sources =>
        twoAreas.map((file) =>
          file.path === "src/app.tsx" ? { ...file, source: edit(file.source) } : file,
        );
      // The routes table holds crm's rows too; tagged into deals it would go with them.
      const table = app((source) =>
        source
          .replace(
            "export default function App()",
            "/** @area crm */\nexport default function App()",
          )
          .replace("export const Router", "/** @area deals */\nexport const Router"),
      );
      // App, kept in crm, also renders the table: the same delete refuses it as used.
      expect(reasons(await write(table, [deleteDeals()]))).toMatchObject({
        entry: ["decl:app#Router"],
        used: ["decl:app#Router"],
      });
      const entry = app((source) =>
        source.replace(
          "export default function App()",
          "/** @area deals */\nexport default function App()",
        ),
      );
      // The routes table and its `/` page, co-located with App, are deals' by inference and entry points too.
      expect(reasons(await write(entry, [deleteDeals()]))).toEqual({
        entry: ["decl:app#App"],
        inferred: ["decl:app#Home", "decl:app#Router"],
      });
    }, 240_000);

    it("refuses an instance of the area that a kept node of another area renders (used), rather than removing the use", async () => {
      const { files, facts, more } = await areas([], undefined, [
        listIn("deals", into("src/crm/page.tsx", "ProjectsPage"), "deals"),
      ]);
      expect(reasons(await write(files, [deleteDeals()], facts))).toEqual({
        used: [more[0]!.instance!.root],
      });
    }, 240_000);

    it("refuses a routed screen that kept code other than the routes table references (used)", async () => {
      const screens = [
        ...twoAreas.filter((file) => file.path !== "src/crm/page.tsx"),
        ...crmPage(
          'import { DealsPage } from "../deals/page";\n' +
            "/** @area crm */\nexport function ProjectsPage() { return <section><h2>Projects</h2></section>; }\n/** @area crm */\nexport const screens = [DealsPage];\n",
        ),
      ];
      expect(reasons(await write(screens, [deleteDeals()]))).toEqual({
        used: ["decl:deals/page#DealsPage"],
      });
    }, 240_000);

    it("refuses every inferred member while a kept module statement that declares nothing holds a dynamic import, naming app", async () => {
      const refused = await write(
        [...twoAreas, { path: "src/crm/boot.ts", source: 'void import("../deals/util");\n' }],
        [deleteDeals()],
      );
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_AREA_DELETE_REFUSED",
            repair: {
              params: {
                reason: "inferred",
                nodes: expect.arrayContaining([
                  "app",
                  "decl:deals/util#dealTitle",
                  "decl:deals/page#ping",
                ]),
              },
            },
          },
        ],
      });
    }, 240_000);

    it("refuses a member entry on the area's code before the delete (deleted-area), and one writing a tag the delete removes after it (removed-target)", async () => {
      // noteLabel is deals' by notes.ts's module default: retagged first, the delete would still delete it.
      const authored = twoAreas.map((file) =>
        file.path === "src/deals/notes.ts"
          ? { ...file, source: `${file.source}export function noteLabel() { return "note"; }\n` }
          : file,
      );
      const facts = await factsOf(authored, true);
      const members = [
        { kind: "member.move", node: "collection:deals", area: "crm" },
        { kind: "member.move", module: "deals/notes", area: "crm" },
        { kind: "member.untag", module: "deals/notes" },
      ] as unknown as Entries;
      for (const member of members) {
        expect(
          await write(authored, [member, deleteDeals()], facts),
          JSON.stringify(member),
        ).toMatchObject({
          kind: "refused",
          entries: [0, 1],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              repair: { params: { reason: "deleted-area", entries: [0, 1], area: "deals" } },
            },
          ],
        });
        expect(
          await write(authored, [deleteDeals(), member], facts),
          JSON.stringify(member),
        ).toMatchObject({
          kind: "refused",
          entries: [0, 1],
          diagnostics: [
            {
              code: "KST_BATCH_CONFLICT",
              repair: { params: { reason: "removed-target", entries: [0, 1] } },
            },
          ],
        });
      }
    }, 480_000);

    it("refuses every inferred member while a kept node carries a dynamic-import mark, naming the marked node", async () => {
      const { files, facts } = await areas(
        crmPage(
          '/** @area crm */\nexport async function loadLater() { return await import("../labels"); }\n',
        ).map((file) => ({ ...file, path: "src/crm/lazy.ts" })),
      );
      const refused = await write(files, [deleteDeals()], facts);
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_AREA_DELETE_REFUSED",
            repair: {
              params: {
                reason: "inferred",
                nodes: expect.arrayContaining([
                  "decl:crm/lazy#loadLater",
                  "decl:deals/util#dealTitle",
                  "decl:deals/page#ping",
                ]),
              },
            },
          },
        ],
      });
    }, 240_000);

    it("refuses a kept instance of a project template the area deletes (template)", async () => {
      const card = {
        path: "src/deals/card.tsx",
        source:
          'import { hole } from "karst/templates";\n/** @area deals */\nexport function Card() { const text = hole<string>("text"); return <p>{text}</p>; }\n',
      };
      const kept = {
        kind: "instance.create",
        template: { project: { path: "src/deals/card.tsx", export: "Card" } },
        name: "CrmCard",
        fills: { text: literal("hi") },
        placement: into("src/crm/page.tsx", "ProjectsPage"),
        area: "crm",
      } as unknown as ApplicationOperationV1;
      const { files, facts } = await areas([card], undefined, [kept]);
      expect(reasons(await write(files, [deleteDeals()], facts))).toEqual({
        // The kept instance placed in crm's page lives in its own module in src/components/.
        template: ["decl:components/crm-card#CrmCard", "decl:deals/card#Card"],
      });
    }, 240_000);

    it("refuses an assembly split across areas in either direction (split-assembly), and deletes one held in the area with its collection part kept", async () => {
      const crud = (area: string) =>
        ({
          kind: "assembly.create",
          blueprint: "CRUD",
          params: {
            collection: "recipes",
            titleField: "name",
            fields: [{ name: "name", type: "text" }],
            withRecordPage: false,
          },
          area,
        }) as unknown as ApplicationOperationV1;
      for (const [home, part] of [
        ["deals", "crm"],
        ["crm", "deals"],
      ] as const) {
        const { files } = await areas([], undefined, [crud(home)]);
        const { instances } = await catalogOf(files);
        const main = instances.find((row) => row.part === "main")!;
        const moved = await write(
          files,
          [
            { kind: "member.tag", node: `decl:${main.path.slice(4, -4)}#${main.name}`, area: part },
          ] as unknown as Entries,
          await factsOf(files, true),
        );
        if (moved.kind !== "applied") throw new Error(JSON.stringify(moved));
        const split = reasons(await write(moved.files, [deleteDeals()]));
        expect(split, home).toMatchObject({
          "split-assembly": expect.arrayContaining([
            main.assembly,
            `decl:${main.path.slice(4, -4)}#${main.name}`,
          ]),
        });
      }
      const { files, facts } = await areas([], undefined, [crud("deals")]);
      const before = await catalogOf(files);
      const assembly = before.instances.find((row) => row.part === "main")!.assembly!;
      const applied = await write(files, [deleteDeals()], facts);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries[0]!.removal).toMatchObject({
        area: { collections: expect.arrayContaining(["recipes"]) },
      });
      const after = await catalogOf(applied.files);
      const part = after.instances.find((row) => row.id === before.part("collection").id)!;
      expect(part).toBeDefined();
      expect(part.assembly).toBeUndefined();
      expect(
        after.instances.some(
          (row) => row.assembly === assembly || row.id === before.part("main").id,
        ),
      ).toBe(false);
      expect(
        Object.values(byPath(applied.files)).some(
          (source) => source.includes('collection("recipes"') && !source.includes("@area"),
        ),
      ).toBe(true);
    }, 480_000);

    it("refuses an earlier entry naming the slug (deleted-area), and code it removes edited or placed into in either order (removed-target)", async () => {
      const { files, facts } = await areas();
      const tag = {
        kind: "member.tag",
        module: "app",
        area: "deals",
      } as unknown as ApplicationOperationV1;
      expect(await write(files, [tag, deleteDeals()], facts)).toMatchObject({
        kind: "refused",
        entries: [0, 1],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            repair: { params: { reason: "deleted-area", entries: [0, 1], area: "deals" } },
          },
        ],
      });
      const element = await elementsOf(files);
      const edit = {
        kind: "nf-edit",
        nfEdit: {
          operations: [
            {
              kind: "jsx.property.set",
              target: element("src/deals/page.tsx", "<b>"),
              name: "class",
              valueExpression: '"x"',
            },
          ],
        },
      } as unknown as ApplicationOperationV1;
      const placed = listIn("projects", into("src/deals/page.tsx", "DealBadge"), "crm");
      for (const other of [edit, placed])
        for (const entries of [
          [other, deleteDeals()],
          [deleteDeals(), other],
        ]) {
          expect(await write(files, entries, facts), other.kind).toMatchObject({
            kind: "refused",
            entries: [0, 1],
            diagnostics: [
              {
                code: "KST_BATCH_CONFLICT",
                repair: { params: { reason: "removed-target", id: "decl:deals/page#DealBadge" } },
              },
            ],
          });
        }
    }, 480_000);

    it('with collections:"remove" takes the collection: a read or join from another area\'s generated code refuses KST_REMOVED_MEMBER_STILL_REFERENCED naming its update, which saves earlier in the batch', async () => {
      const tasks = {
        kind: "collection.create",
        name: "tasks",
        area: "crm",
        fields: [
          { name: "title", type: "text" },
          { name: "deal", type: "relationship", collection: "deals" },
        ],
      } as unknown as ApplicationOperationV1;
      const joined = await areas([], undefined, [tasks]);
      const tasksId = (await catalogOf(joined.files)).instances.find(
        (row) => row.item === "library:Collection",
      )!.id;
      expect(await write(joined.files, [deleteDeals("remove")], joined.facts)).toMatchObject({
        kind: "refused",
        entries: [0],
        diagnostics: [
          {
            code: "KST_REMOVED_MEMBER_STILL_REFERENCED",
            repair: {
              params: {
                references: [
                  "collection:tasks -> collection:deals",
                  `${rootOf((await catalogOf(joined.files)).instances.find((row) => row.id === joined.crm)!)} -> collection:deals`,
                ],
                updates: [
                  { kind: "instance.update", id: tasksId },
                  { kind: "instance.update", id: joined.crm },
                ],
              },
            },
          },
        ],
      });
      // The update that drops the read comes first, so the delete saves and the collection goes.
      const { files, facts, crm } = await areas();
      const retarget = {
        kind: "instance.update",
        id: crm,
        changes: { fills: { collection: literal("projects") } },
      } as unknown as ApplicationOperationV1;
      const applied = await write(files, [retarget, deleteDeals("remove")], facts);
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries[1]!.removal).toMatchObject({
        collections: expect.arrayContaining(["deals", "notes"]),
        area: { collections: [] },
      });
      expect(
        Object.values(byPath(applied.files)).some((source) =>
          source.includes('collection("deals"'),
        ),
      ).toBe(false);
    }, 480_000);

    it("refuses an area that spans more modules than one batch changes, coded", async () => {
      const big = Array.from({ length: 33 }, (_, at) => ({
        path: `src/big/m${at}.ts`,
        source: `/** @area big */\nexport const V${at} = ${at};\n`,
      }));
      expect(
        await write([...authoredFiles, ...big], [{ kind: "area.delete", area: "big" }] as Entries),
      ).toMatchObject({
        kind: "refused",
        entries: [0],
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining("at most 32"),
            repair: { params: { reason: "request-shape" } },
          },
        ],
      });
    }, 240_000);
  });

  describe("stubs", () => {
    // The library ships no stub, so a fixture stub is normalized under stubs/.
    const starter = (() => {
      const source =
        'import { hole } from "karst/templates";\nexport function Starter() { const title = hole<string>("title"); return <section><h2 class="title">{title}</h2></section>; }\n';
      const prepared = prepareTemplate(
        normalizeLibraryTemplateModuleV1("stubs/starter.tsx", source),
        "Starter",
        { templateOrigin: "library" },
      );
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      return libraryTemplateRecordV1(prepared.table);
    })();
    const library = [...libraryTemplateRecords(), starter];
    const stubFill = {
      template: { library: "Starter" },
      fills: { title: { kind: "literal" as const, value: "Open tasks" } },
      placement: inApp,
    };
    async function filled() {
      const { filler } = fixture(authoredFiles, { library });
      try {
        const result = await filler.applySet({ kind: "project", snapshot, fills: [stubFill] });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return result;
      } finally {
        await filler.close();
      }
    }

    it("fills with no instance record, reports its root's node and no instance, and stays out of the catalog's listing", async () => {
      expect(starter.stub).toBe(true);
      const result = await filled();
      expect(result.fills).toEqual([
        expect.objectContaining({ name: "Starter", node: "decl:components/starter#Starter" }),
      ]);
      expect(result.fills[0]).not.toHaveProperty("instanceKey");
      // A stub placed in App is written to its own module in src/components/, as an instance is.
      const app = result.files.find((file) => file.path === "src/app.tsx")!.source;
      const own = result.files.find((file) => file.path === "src/components/starter.tsx")!.source;
      expect(own).toContain("export function Starter()");
      expect(app).toContain("<Starter />");
      expect(own).not.toContain("@template-instance");
      // The catalog reads no instance, and the projection reads the root as a hand-written declaration under the reported node.
      expect((await catalogOf(result.files)).instances).toEqual([]);
      expect(
        (await factsOf(result.files)).declarations["decl:components/starter#Starter"],
      ).toMatchObject({
        path: "src/components/starter.tsx",
      });

      // template_search and the classifier's port list through the session's list, which leaves the stub out; a read names it.
      const { filler } = fixture(authoredFiles, { library });
      try {
        const catalog = await filler.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const listed = catalog.list();
        if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
        expect(listed.templates.map((row) => row.template)).not.toContainEqual({
          library: "Starter",
        });
        expect(listed.templates.map((row) => row.template)).toContainEqual({
          library: "RecordList",
        });
        expect(catalog.read({ library: "Starter" }, {})).toMatchObject({
          kind: "read",
          template: { library: "Starter" },
          slots: [{ id: "title" }],
        });
        // A stub is no recorded child.
        const child = await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "RecordList" },
              placement: inApp,
              fills: {
                ...listFills,
                rowActions: {
                  kind: "child-list",
                  items: [
                    {
                      template: { library: "Starter" },
                      fills: { title: { kind: "literal", value: "x" } },
                    },
                  ],
                },
              },
            },
          ],
        });
        expect(child).toMatchObject({
          kind: "refused",
          diagnostics: [{ code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" }],
        });
      } finally {
        await filler.close();
      }
    }, 120_000);

    it("takes a hand edit of the filled code as an ordinary edit", async () => {
      const result = await filled();
      const element = await elementsOf(result.files);
      const { filler } = fixture([...result.files], { library });
      try {
        // An instance's code refuses this edit (KST_EDIT_INSIDE_TEMPLATE_INSTANCE inside); the stub's is hand-written from the first save.
        const applied = await filler.applyBatch({
          kind: "project",
          snapshot,
          batch: {
            entries: [
              {
                kind: "nf-edit",
                nfEdit: {
                  operations: [
                    {
                      kind: "jsx.property.set",
                      target: element("src/components/starter.tsx", "<h2"),
                      name: "class",
                      valueExpression: '"text-lg"',
                    },
                  ],
                },
              },
            ],
          },
        });
        if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
        expect(applied).toMatchObject({ covered: false, entries: [{ changed: true }] });
        expect(applied.catalogEvidence).toBeUndefined();
        expect(
          applied.files.find((file) => file.path === "src/components/starter.tsx")!.source,
        ).toContain('<h2 class="text-lg">');
      } finally {
        await filler.close();
      }
    }, 120_000);
  });
});

describe("assembly recreate reads project history", () => {
  const listPart = {
    template: "RecordList",
    fills: {
      collection: { kind: "literal", value: "projects" },
      titleField: { kind: "field-path", path: ["title"] },
      detailField: { kind: "field-path", path: ["title"] },
      sortDescending: { kind: "literal", value: false },
      presentation: { kind: "literal", value: "table" },
    },
  } as const;
  const pair: LibraryBlueprintRecordV1 = {
    name: "Pair",
    description: "Two lists.",
    targets: ["project", "program"],
    version: `v:${"1".repeat(32)}`,
    params: {},
    parts: { main: listPart, extra: listPart },
  };
  const selector = (digit: string) => ({
    acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
  });
  const bytes = (sources: readonly { path: string; source: string }[]) =>
    sources.map((file) => ({ path: file.path, bytes: new TextEncoder().encode(file.source) }));
  /** History newest first: each revision's sources, or held. `current` is the snapshot's accepted source. */
  const historyOf = (
    current: readonly { path: string; source: string }[],
    revisions: readonly (readonly { path: string; source: string }[] | "held")[],
  ) => {
    const load = vi.fn(async (at: { acceptedRevisionId: string }) => {
      if (at.acceptedRevisionId === accepted.acceptedRevisionId)
        return { kind: "loaded", material: { source: { files: bytes(current) } } };
      const revision =
        revisions[
          revisions.findIndex(
            (_, index) => selector(String(index + 1)).acceptedRevisionId === at.acceptedRevisionId,
          )
        ]!;
      return revision === "held"
        ? {
            kind: "held",
            diagnostics: [
              {
                code: "KST_AUTHORING_COORDINATION_FAILED",
                fault: "system",
                repair: { id: "report-system-fault", params: {} },
              },
            ],
          }
        : { kind: "loaded", material: { source: { files: bytes(revision) } } };
    });
    return {
      load,
      history: {
        readCatalogRecords: readFixtureCatalogRecords,
        readHistoryPage: async () => ({
          entries: revisions.map((_, index) => ({
            annotation: { accepted: selector(String(index + 1)) },
          })),
          nextCursor: null,
        }),
        loadAcceptedRevision: load,
      } as unknown as ProjectTemplateFillPortsV1["history"],
    };
  };

  it("restores from the newest holding revision, and refuses at the first it cannot load or normalize without trying an older one", async () => {
    const created = fixture(files, { blueprints: [pair] });
    let holding: readonly { path: string; source: string }[];
    let assembly: string;
    try {
      const result = await created.filler.applySet({
        kind: "project",
        snapshot,
        source: files,
        fills: [
          {
            blueprint: "Pair",
            params: {},
            placements: {
              main: { kind: "module", path: "src/List.tsx", export: "named" },
              extra: { kind: "module", path: "src/Extra.tsx", export: "named" },
            },
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      holding = [...result.files, files.find((file) => file.path === "src/App.css")!];
      // The create names the assembly and its module, and every part; no part stands for it.
      const outcome = result.fills[0]!;
      if (!("assembly" in outcome)) throw new Error(JSON.stringify(outcome));
      expect(outcome).toEqual({
        covered: true,
        uncovered: [],
        assembly: {
          id: expect.stringMatching(/^a:k[0-9a-f]{10}$/u),
          path: "src/projects.assembly.ts",
          blueprint: { name: "Pair", version: pair.version },
          params: {},
        },
        parts: [
          {
            part: "main",
            instance: expect.stringMatching(/^i:/u),
            name: "ProjectsRecordList",
            declared: [],
          },
          {
            part: "extra",
            instance: expect.stringMatching(/^i:/u),
            name: "ProjectsRecordList2",
            declared: [],
          },
        ],
      });
      assembly = outcome.assembly.id;
      expect(holding.find((file) => file.path === "src/projects.assembly.ts")!.source).toMatch(
        /^\/\*\* @assembly a:[a-z0-9]+ r:[0-9a-f]{32} \*\//u,
      );
    } finally {
      await created.filler.close();
    }
    const gone = holding.filter((file) => file.path !== "src/Extra.tsx");
    const recreate = async (revisions: Parameters<typeof historyOf>[1]) => {
      const { load, history } = historyOf(gone, revisions);
      const { filler } = fixture(gone, { blueprints: [pair], history });
      try {
        return {
          load,
          result: await filler.applyInstanceUpdate({
            kind: "project",
            snapshot,
            query: {
              kind: "assembly-update",
              id: assembly,
              repair: { kind: "recreate", part: "extra" },
            },
          }),
        };
      } finally {
        await filler.close();
      }
    };
    const restored = await recreate([gone, gone, holding]);
    expect(restored.result.kind, JSON.stringify(restored.result)).toBe("applied");
    expect(
      restored.result.kind === "applied" &&
        restored.result.files.find((file) => file.path === "src/Extra.tsx")?.source,
    ).toBe(holding.find((file) => file.path === "src/Extra.tsx")!.source);
    const held = await recreate([gone, "held", holding]);
    expect(held.result).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message: expect.stringContaining(
            `accepted revision ${selector("2").acceptedRevisionId} cannot be read`,
          ),
          repair: { id: "detach-assembly", params: { id: assembly, part: "extra" } },
        },
        {
          code: "KST_AUTHORING_COORDINATION_FAILED",
          fault: "system",
          repair: { id: "report-system-fault" },
        },
      ],
    });
    const loadedHistory = (load: typeof held.load) =>
      load.mock.calls
        .map(([at]) => at.acceptedRevisionId)
        .filter((id) => id !== accepted.acceptedRevisionId);
    expect(loadedHistory(held.load)).toEqual([
      selector("1").acceptedRevisionId,
      selector("2").acceptedRevisionId,
    ]);
    const broken = holding.map((file) =>
      file.path !== "src/Extra.tsx" ? file : { ...file, source: `${file.source}\nconst = ;\n` },
    );
    const unnormalized = await recreate([gone, broken, holding]);
    expect(unnormalized.result).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          message: expect.stringContaining(
            `accepted revision ${selector("2").acceptedRevisionId} cannot be read`,
          ),
        },
        { code: expect.stringMatching(/^KST_/u) },
      ],
    });
    expect(loadedHistory(unnormalized.load)).toEqual([
      selector("1").acceptedRevisionId,
      selector("2").acceptedRevisionId,
    ]);
  });

  it("restores a removed assembly record through project history, and a revision it cannot read ends the walk (KST_ASSEMBLY_RECORD_MISSING)", async () => {
    const RECORD = "src/projects.assembly.ts";
    const created = fixture(files, { blueprints: [pair] });
    let holding: readonly { path: string; source: string }[];
    let assembly: string;
    try {
      const result = await created.filler.applySet({
        kind: "project",
        snapshot,
        source: files,
        fills: [
          {
            blueprint: "Pair",
            params: {},
            placements: {
              main: { kind: "module", path: "src/List.tsx", export: "named" },
              extra: { kind: "module", path: "src/Extra.tsx", export: "named" },
            },
          },
        ],
      });
      if (result.kind !== "applied" || !("assembly" in result.fills[0]!))
        throw new Error(JSON.stringify(result));
      holding = [...result.files, files.find((file) => file.path === "src/App.css")!];
      assembly = result.fills[0]!.assembly.id;
    } finally {
      await created.filler.close();
    }
    const recordOf = (sources: readonly { path: string; source: string }[]) =>
      sources.find((file) => file.path === RECORD)?.source;
    const others = (sources: readonly { path: string; source: string }[]) =>
      sources.filter((file) => file.path !== RECORD && file.path !== "src/App.css");
    // The record's module removed.
    const edited = holding.filter((file) => file.path !== RECORD);
    // Refusals and detach-only answers are catalog-instance.test.ts's "assembly records that no
    // module holds"; this case proves the project history port feeds the walk.
    const replace = async (revisions: Parameters<typeof historyOf>[1]) => {
      const { history } = historyOf(edited, revisions);
      const { filler } = fixture([...edited], { blueprints: [pair], history });
      try {
        return await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: {
            kind: "assembly-update",
            id: assembly,
            repair: { kind: "replace" },
          },
        });
      } finally {
        await filler.close();
      }
    };
    // `replace` writes only the record's module again, as history holds it.
    const restored = await replace([edited, holding]);
    if (restored.kind !== "applied") throw new Error(JSON.stringify(restored));
    expect(recordOf(restored.files)).toBe(recordOf(holding));
    expect(restored.modules.map((row) => row.path)).toEqual([RECORD]);
    expect(others(restored.files)).toEqual(others(edited));
    // A revision on the way that cannot be read ends the walk: no older record is taken past it.
    expect(await replace([edited, "held", holding])).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_RECORD_MISSING",
          message: expect.stringContaining(
            `accepted revision ${selector("2").acceptedRevisionId} cannot be read`,
          ),
          repair: { id: "detach-assembly" },
        },
        { code: "KST_AUTHORING_COORDINATION_FAILED" },
      ],
    });
  });

  it("names a part an update turns on around an unread import of the module it is placed into, which normalization settles as a type binding", async () => {
    const toggled: LibraryBlueprintRecordV1 = {
      ...pair,
      name: "Toggled",
      params: { withExtra: { kind: "toggle", default: true, doc: "Include the extra list." } },
      parts: { main: listPart, extra: { ...listPart, when: "withExtra" } },
    } as LibraryBlueprintRecordV1;
    const created = fixture(files, { blueprints: [toggled] });
    let saved: readonly { path: string; source: string }[];
    let assembly: string;
    try {
      const result = await created.filler.applySet({
        kind: "project",
        snapshot,
        source: files,
        fills: [
          {
            blueprint: "Toggled",
            params: { withExtra: false },
            placements: { main: { kind: "module", path: "src/List.tsx", export: "named" } },
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const outcome = result.fills[0]!;
      if (!("assembly" in outcome)) throw new Error(JSON.stringify(outcome));
      assembly = outcome.assembly.id;
      saved = result.files.map((file) =>
        file.path === "src/app.tsx"
          ? {
              ...file,
              source: `import { Legacy as ProjectsRecordList } from "./legacy";\nimport { Legacy as ProjectsRecordList2 } from "./legacy";\n${file.source}`,
            }
          : file,
      );
      saved = [
        ...saved,
        { path: "src/legacy.tsx", source: "export function Legacy() { return <p>old</p>; }\n" },
      ];
    } finally {
      await created.filler.close();
    }
    const { filler } = fixture([...saved], { blueprints: [toggled] });
    try {
      const updated = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: {
          entries: [
            {
              kind: "assembly.update",
              id: assembly,
              changes: {
                params: { withExtra: true },
                placements: {
                  extra: {
                    kind: "jsx",
                    path: "src/app.tsx",
                    parent: { kind: "component", path: "src/app.tsx", name: "App" },
                    placement: { kind: "last" },
                  },
                },
              },
            },
          ],
        },
      } as never);
      if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
      const app = updated.files.find((file) => file.path === "src/app.tsx")!.source;
      expect(app).toContain('import { Legacy as ProjectsRecordList } from "./legacy";');
      expect(app).toContain('import { Legacy as ProjectsRecordList2 } from "./legacy";');
      expect(app).toMatch(/import \{ ProjectsRecordList3 \} from "\.\/components\//u);
    } finally {
      await filler.close();
    }
  });
});

describe("optional and component blueprint parameters", () => {
  // No library template has an external-reference slot yet, so a fixture library template does.
  const pickedTable = (() => {
    const source =
      'import { hole } from "karst/templates";\nexport function Picked() { const value: unknown = hole<unknown>("picker", { kind: "external-reference", required: false }); return <p>{String(value)}</p>; }\n';
    const prepared = prepareTemplate(
      normalizeLibraryTemplateModuleV1("templates/picked.tsx", source),
      "Picked",
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return prepared.table;
  })();
  const library = [...libraryTemplateRecords(), libraryTemplateRecordV1(pickedTable)];
  const listFills = {
    collection: { kind: "literal", value: "projects" },
    titleField: { kind: "field-path", path: ["title"] },
    detailField: { kind: "field-path", path: ["title"] },
    sortDescending: { kind: "literal", value: false },
    presentation: { kind: "literal", value: "table" },
  } as const;
  const picking: LibraryBlueprintRecordV1 = {
    name: "Picking",
    description: "A picked value beside a list.",
    targets: ["project"],
    version: `v:${"3".repeat(32)}`,
    params: {
      picker: { kind: "component", optional: true },
      empty: { kind: "text", optional: true },
    },
    parts: {
      main: {
        template: "Picked",
        fills: { picker: { kind: "external-reference", param: "picker" } },
      },
      list: {
        template: "RecordList",
        fills: { ...listFills, emptyText: { kind: "literal", param: "empty" } },
      },
    },
  };
  const authored = [...files, { path: "src/labels.ts", source: 'export const GREETING = "hi";\n' }];
  const placements = {
    main: { kind: "module", path: "src/Picked.tsx", export: "named" },
    list: { kind: "module", path: "src/List.tsx", export: "named" },
  } as const;
  const create = async (params: Readonly<Record<string, JsonValue>>) => {
    const { filler } = fixture(authored, { library, blueprints: [picking] });
    try {
      return await filler.applySet({
        kind: "project",
        snapshot,
        source: authored,
        fills: [{ blueprint: "Picking", params, placements }],
      });
    } finally {
      await filler.close();
    }
  };
  const sourceOf = (result: Awaited<ReturnType<typeof create>>, path: string) =>
    result.kind === "applied" ? result.files.find((file) => file.path === path)!.source : "";

  it("creates without the optional parameters, leaving their slots unfilled, and with them, recording each value", async () => {
    const without = await create({});
    if (without.kind !== "applied") throw new Error(JSON.stringify(without));
    expect(without.fills[0]).toMatchObject({ assembly: { params: {} } });
    // The unfilled slot is `undefined`; the fill folds `String(value)` to the text it renders.
    expect(sourceOf(without, "src/Picked.tsx")).toMatch(/<p>\s*undefined\s*<\/p>/u);
    expect(sourceOf(without, "src/Picked.tsx")).not.toContain("value");
    // RecordListView's emptyText attribute is left out with its slot.
    expect(sourceOf(without, "src/List.tsx")).toContain("<RecordListView");
    expect(sourceOf(without, "src/List.tsx")).not.toContain("emptyText");

    const picker = { module: "src/labels.ts", export: "GREETING" };
    const given = await create({ picker, empty: "No projects yet" });
    if (given.kind !== "applied") throw new Error(JSON.stringify(given));
    expect(given.fills[0]).toMatchObject({
      assembly: { params: { picker, empty: "No projects yet" } },
    });
    expect(sourceOf(given, "src/Picked.tsx")).toMatch(/import \{ GREETING \} from "\.\/labels"/u);
    expect(sourceOf(given, "src/List.tsx")).toContain('emptyText="No projects yet"');
  });

  it("refuses a component of the wrong kind (KST_BLUEPRINT_PARAM_INVALID) and a project module that does not export it (KST_TEMPLATE_FILL_SCOPE_MISMATCH)", async () => {
    expect(await create({ picker: "src/labels.ts#GREETING" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PARAM_INVALID",
          repair: {
            id: "supply-blueprint-param",
            params: { blueprint: "Picking", param: "picker", reason: "kind" },
          },
        },
      ],
    });
    expect(await create({ picker: { module: "src/labels.ts", export: "MISSING" } })).toMatchObject({
      kind: "refused",
      diagnostics: [expect.objectContaining({ code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH" })],
    });
  });
});

describe("a CRUD read of its row-create parameters", () => {
  it("reports nothing while rowCreateCollection is left out, and checks it once given (project-template-gate, 2026-11-26)", async () => {
    // tasks links to projects; people links to nothing, and nothing links to people or a new journal.
    const linked = files.map((file) =>
      file.path === "src/schema.ts"
        ? {
            ...file,
            source:
              'import { collection } from "karst/db";\n' +
              'export const Projects = collection("projects", { title: { type: "text", required: true } });\n' +
              'export const Tasks = collection("tasks", { title: { type: "text", required: true }, project: { type: "relationship", collection: "projects" } });\n' +
              'export const People = collection("people", { name: { type: "text", required: true } });\n',
          }
        : file,
    );
    const { filler } = fixture(linked);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const crud = async (params: Record<string, unknown>) => {
        const read = await catalog.readBlueprint("CRUD", {
          fields: [{ name: "title", type: "text" }],
          titleField: "title",
          ...params,
        } as never);
        if (read.kind !== "blueprint") throw new Error(JSON.stringify(read));
        return read;
      };
      // No collection links to the new journal or to people: the readOnly list's row action,
      // kept for its parameters' candidates, refuses nothing while they are left out.
      expect((await crud({ collection: "journal" })).diagnostics).toEqual([]);
      expect(
        (
          await crud({
            collection: "people",
            fields: [{ name: "name", type: "text" }],
            titleField: "name",
          })
        ).diagnostics,
      ).toEqual([]);
      // Given, rowCreateCollection lists the collections linking to this one and refuses another.
      const given = await crud({
        collection: "projects",
        withReadOnlyPage: true,
        rowCreateCollection: "tasks",
        rowCreateField: "projectId",
      });
      expect(given.diagnostics).toEqual([]);
      expect(
        given.params
          .find((param) => param.name === "rowCreateCollection")!
          .candidates?.map((candidate) => candidate.value),
      ).toEqual(["tasks"]);
      // Each refusal says what the collection lacks and gives the write that adds it: people
      // gains a link by a field add, after a collection.create of a collection the CRUD would
      // create, which the CRUD then reuses.
      const link = (collection: string) =>
        JSON.stringify({
          kind: "collection.field.add",
          collection: "people",
          fields: [{ name: collection, type: "relationship", collection }],
        });
      expect(
        (
          await crud({
            collection: "projects",
            withReadOnlyPage: true,
            rowCreateCollection: "people",
          })
        ).diagnostics,
      ).toEqual([
        expect.objectContaining({
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          message:
            'Blueprint parameter rowCreateCollection: Template fill list/rowActions[0]/relatedCollection is not listed for {"collection":"projects"}: ' +
            '"people" has no relationship field to "projects". Send one application_write with these entries in this order: ' +
            `first, ${link("projects")}; second, the CRUD assembly.create with rowCreateField: "projects" added. ` +
            "Keep the write's other entries. " +
            "Check: the entry that gives people its link to projects comes before the CRUD assembly.create.",
        }),
      ]);
      expect(
        (
          await crud({
            collection: "journal",
            fields: [
              { name: "title", type: "text" },
              { name: "notes", type: "text", multiline: true },
            ],
            withReadOnlyPage: true,
            rowCreateCollection: "people",
          })
        ).diagnostics,
      ).toEqual([
        expect.objectContaining({
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          message:
            'Blueprint parameter rowCreateCollection: Template fill list/rowActions[0]/relatedCollection is not listed for {"collection":"journal"}: ' +
            '"people" has no relationship field to "journal". Send one application_write with these entries in this order: ' +
            'first, {"kind":"collection.create","name":"journal","fields":[{"name":"title","type":"text"},{"name":"notes","type":"text"}]} (the CRUD assembly.create\'s fields); ' +
            `second, ${link("journal")}; third, the CRUD assembly.create with rowCreateField: "journal" added: it reuses journal. ` +
            "Keep the write's other entries. " +
            "Check: the entry that gives people its link to journal comes after the collection.create of journal and before the CRUD assembly.create.",
        }),
      ]);
      // A collection no save holds yet: one row, saying it needs the link, with the order of the
      // class-booking trials' template_read (default.class-booking.2 frame 278).
      expect(
        (
          await crud({
            collection: "classes",
            fields: [{ name: "name", type: "text" }],
            titleField: "name",
            withReadOnlyPage: true,
            rowCreateCollection: "bookings",
            rowCreateField: "class",
          })
        ).diagnostics.map((row) => row.message),
      ).toEqual([
        'Blueprint parameter rowCreateCollection: Template fill list/rowActions[0]/relatedCollection is not listed for {"collection":"classes"}: ' +
          'no collection is named "bookings" yet; it needs a relationship field to "classes". Send one application_write with these entries in this order: ' +
          'first, {"kind":"collection.create","name":"classes","fields":[{"name":"name","type":"text"}]} (the CRUD assembly.create\'s fields); ' +
          'second, a collection.create of bookings whose fields include {"name":"class","type":"relationship","collection":"classes"}, ' +
          'such as {"kind":"collection.create","name":"bookings","fields":[{"name":"name","type":"text"},{"name":"class","type":"relationship","collection":"classes"}]}; ' +
          "third, the CRUD assembly.create, unchanged: it reuses classes. Keep the write's other entries. " +
          "Check: the entry that gives bookings its link to classes comes after the collection.create of classes and before the CRUD assembly.create.",
      ]);
    } finally {
      await filler.close();
    }
  });
});

describe("a CRUD read of a refused new collection's fields", () => {
  it("reports the field's refusal once, naming its parameter and the relationship to use (customers-orders trials, 2026-11-25)", async () => {
    const { filler } = fixture();
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const params = {
        collection: "orders",
        fields: [
          { name: "title", type: "text" },
          { name: "projectId", type: "relationship", collection: "projects" },
        ],
      };
      const read = await catalog.readBlueprint("CRUD", params as never);
      if (read.kind !== "blueprint") throw new Error(JSON.stringify(read));
      const refused = {
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        message:
          'Blueprint parameter fields: Template fill fields.projectId is not listed: relationship "projectId" cannot end in Id; name it "project", and Karst stores it as projectId: ' +
          "write data: { projectId: id } and where: { projectId: id }; sort and returned rows use projectId too; " +
          '"project" loads the linked record in select and filters on its fields in where',
        repair: {
          id: "fix-template-fill",
          params: { slot: "fields.projectId", upstream: {}, expected: "project" },
        },
      };
      expect(read.diagnostics).toEqual([expect.objectContaining(refused)]);
      // The create prints the same text.
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          source: files,
          fills: [{ blueprint: "CRUD", params: { ...params, titleField: "title" } } as never],
        }),
      ).toMatchObject({ kind: "refused", diagnostics: [refused] });
    } finally {
      await filler.close();
    }
  });
});

describe("new-module placement paths (the CRUD and AppShell transcript, 2026-10-10)", () => {
  // RecordPages over the fixture's projects collection: a list page (main) and a record page (record).
  const params = {
    collection: "projects",
    titleField: "title",
    detailField: "title",
    withRecordPage: true,
  };
  const route = (path: string, routePath: string) => ({
    kind: "route" as const,
    path,
    routePath,
    export: "named" as const,
  });
  const pages = (placements: Readonly<Record<string, unknown>> = {}) => [
    { blueprint: "RecordPages", params, placements } as never,
  ];

  it("gives an unplaced part a kebab-case default path clear of existing modules' import twins, and template_read shows it", async () => {
    // The transcript's KST_EDIT_OPERATION_REFUSED: a default module path whose .ts/.tsx twin another module already took.
    const twin = { path: "src/projects-collection-page.ts", source: "export const taken = 1;\n" };
    const { filler } = fixture([...routedFiles, twin]);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = await catalog.readBlueprint("RecordPages", params);
      if (read.kind !== "blueprint") throw new Error(JSON.stringify(read));
      expect(read.parts.map(({ part, path }) => ({ part, path }))).toEqual([
        { part: "main", path: "src/projects-collection-page-2.tsx" },
        { part: "record", path: "src/projects-record-page.tsx" },
      ]);
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        source: [...routedFiles, twin],
        fills: pages(),
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      expect(
        result.files
          .map((file) => file.path)
          .filter((path) => ![...routedFiles, twin].some((file) => file.path === path))
          .sort(),
      ).toEqual([
        // No navigation links the list page: an AppShell does.
        "src/app-shell.tsx",
        "src/projects-collection-page-2.tsx",
        "src/projects-record-page.tsx",
        "src/projects.assembly.ts",
      ]);
      // The declarations keep PascalCase names.
      expect(
        result.files.find((file) => file.path === "src/projects-record-page.tsx")!.source,
      ).toContain("export function ProjectsRecordPage");
    } finally {
      await filler.close();
    }
    // The assembly module's derived path is numbered past an existing module, its import twin, and a
    // hand-written path that differs only in case.
    for (const path of ["src/projects.assembly.tsx", "src/Projects.assembly.ts"]) {
      const taken = [...routedFiles, { path, source: "export const taken = 1;\n" }];
      const numbered = fixture(taken);
      try {
        const result = await numbered.filler.applySet({
          kind: "project",
          snapshot,
          source: taken,
          fills: pages(),
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        expect(result.fills[0]).toMatchObject({ assembly: { path: "src/projects-2.assembly.ts" } });
        expect(result.files.map((file) => file.path)).toContain("src/projects-2.assembly.ts");
      } finally {
        await numbered.filler.close();
      }
    }
  });

  it("refuses parts the request places at colliding new modules with KST_BLUEPRINT_PLACEMENT_INVALID collision naming both paths and parts", async () => {
    const { filler } = fixture();
    try {
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: pages({
            main: route("src/Projects.tsx", "/projects"),
            record: route("src/Projects.ts", "/projects/:id"),
          }),
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_BLUEPRINT_PLACEMENT_INVALID",
            message:
              "Blueprint RecordPages part record is placed at src/Projects.ts and part main at src/Projects.tsx, ambiguous imports of src/Projects; give one of them another path in placements",
            repair: {
              id: "fix-assembly-placement",
              params: {
                blueprint: "RecordPages",
                part: "record",
                reason: "collision",
                path: "src/Projects.ts",
                otherPath: "src/Projects.tsx",
                otherPart: "main",
              },
            },
          },
        ],
      });
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: pages({ record: route("src/schema.tsx", "/projects/:id") }),
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_BLUEPRINT_PLACEMENT_INVALID",
            message:
              "Blueprint RecordPages part record is placed at src/schema.tsx, but src/schema.ts already exists (ambiguous imports of src/schema); give placements.record a free path",
            repair: {
              params: {
                blueprint: "RecordPages",
                part: "record",
                reason: "collision",
                path: "src/schema.tsx",
                otherPath: "src/schema.ts",
              },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });

  it("refuses a layout template placed at an existing module, saying it needs a new one and naming a free path", async () => {
    const { filler } = fixture();
    try {
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "AppShell" },
              fills: {},
              placement: { kind: "route", path: "src/app.tsx", export: "named" },
            },
          ],
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message:
              "A layout template is placed in a new module, and src/app.tsx already exists; give operations[0].placement.path a free module path, such as src/app-2.tsx",
            repair: {
              id: "fix-source-request",
              params: {
                component: "application_write",
                reason: "invalid-path",
                field: "operations[0].placement.path",
                expected: "src/app-2.tsx",
              },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
    // The free path follows the generated-name rule: a hand-written PascalCase file suggests its kebab-case form.
    const pascal = fixture([
      ...files,
      { path: "src/AppShell.tsx", source: "export function AppShell() { return <nav />; }\n" },
    ]);
    try {
      expect(
        await pascal.filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "AppShell" },
              fills: {},
              placement: { kind: "route", path: "src/AppShell.tsx", export: "named" },
            },
          ],
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: {
              params: {
                reason: "invalid-path",
                field: "operations[0].placement.path",
                expected: "src/app-shell.tsx",
              },
            },
          },
        ],
      });
    } finally {
      await pascal.filler.close();
    }
  });

  // The CRM transcript, 2026-10-26: each refusal names the field to change.
  it("refuses a layout outside a route placement, or with routePath or parent, naming the placement field", async () => {
    const { filler } = fixture();
    const refusal = async (placement: unknown) =>
      filler.applySet({
        kind: "project",
        snapshot,
        fills: [{ template: { library: "AppShell" }, fills: {}, placement } as never],
      });
    try {
      expect(
        await refusal({ kind: "module", path: "src/crm-shell.tsx", export: "named" }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message:
              "A page template must create an application route: a route placement with only path",
            repair: {
              params: {
                field: "operations[0].placement.kind",
                expected: "a route placement with only path",
              },
            },
          },
        ],
      });
      expect(await refusal({ ...route("src/crm-shell.tsx", "/shell") })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message:
              "A layout template wraps the top-level routes; omit operations[0].placement.routePath",
            repair: { params: { field: "operations[0].placement.routePath", expected: "omitted" } },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });

  // The luna run, 2026-11-25: a Collection on a route refused with no field, and the model wrote
  // the pages with bash.
  it("refuses a collection preset outside a new-module placement, naming the placement and its form", async () => {
    const { filler } = fixture();
    try {
      for (const placement of [
        { kind: "route", routePath: "/" },
        { kind: "declaration", path: "src/app.tsx", placement: { kind: "start" } },
      ]) {
        expect(
          await filler.applySet({
            kind: "project",
            snapshot,
            fills: [{ template: { library: "Collection" }, fills: {}, placement } as never],
          }),
          placement.kind,
        ).toMatchObject({
          kind: "refused",
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              message:
                'A collection preset must create a new application module: placement {kind: "new-module", path}, such as {"kind":"new-module","path":"src/server/tasks.ts"}',
              repair: {
                params: {
                  reason: "request-shape",
                  field: "operations[0].placement",
                  expected: '{kind: "new-module", path}',
                },
              },
            },
          ],
        });
      }
    } finally {
      await filler.close();
    }
  });

  it("refuses a rows view outside DataSource with KST_TEMPLATE_FILL_SCOPE_MISMATCH naming DataSource's views slot as the parent", async () => {
    const { filler } = fixture();
    try {
      expect(
        await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              template: { library: "RowCount" },
              fills: {
                rows: { kind: "scope-binding", name: "rows" },
                label: { kind: "literal", value: "Projects" },
                collection: { kind: "literal", value: "projects" },
              },
              placement: { kind: "module", path: "src/count.tsx", export: "named" },
            } as never,
          ],
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
            message: expect.stringContaining(
              "rows is provided by DataSource (slot views): fill that template and give this one in that slot",
            ),
            repair: {
              id: "fix-template-fill",
              params: { slot: "rows", binding: "rows", parents: ["DataSource (slot views)"] },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });
});

it.each(["project", "program"])(
  "#1052: %s NF authoring injects the production catalog membership",
  async (target) => {
    const programId = ownProgramId("catalog-check");
    const path = target === "project" ? "src/app.tsx" : `karst-programs/${programId}/App.tsx`;
    const modules = [{ path, source: "export default function App() { return <main />; }" }];
    const source = { selector: accepted, modules, normalized: await normalize(modules) };
    const execute = (operations: readonly NfOperationV1[]) =>
      target === "project"
        ? executeProjectNfOperationsOnV1(source, operations, NO_CATALOG_RECORDS_V1)
        : executeProgramNfOperationsOnV1(programId, source, operations, NO_CATALOG_RECORDS_V1);
    const insert: NfOperationV1 = {
      kind: "jsx.insert",
      parent: { kind: "component", path, name: "App" },
      placement: { kind: "last" },
      source: "<Button />",
    };
    expect(execute([insert])).toMatchObject({
      kind: "refused",
      index: 0,
      diagnostics: [
        {
          code: "KST_UNRESOLVED_IMPORT",
          fault: "user",
          repair: {
            id: "fix-import",
            params: {
              name: "Button",
              candidates: ["karst/catalog#Button"],
              candidateFile: path,
            },
          },
        },
      ],
    });
    expect(
      execute([
        {
          kind: "module.import.ensure",
          module: { kind: "module", path },
          binding: { kind: "package", packageName: "karst/catalog", exportName: "Button" },
        },
        insert,
      ]).kind,
    ).toBe("executed");
  },
);

/** Relationship pickers for a CRUD collection that links to projects. */
const PICKERS = {
  path: "src/pickers.tsx",
  source: `export function ProjectPicker(props: { readonly label: string; readonly value: string | undefined;
  readonly onChange: (value: string | undefined) => void; readonly loadOptions: () => Promise<readonly { readonly value: string; readonly label: string }[]> }) {
  return <button type="button" onClick={() => void props.loadOptions().then(options => props.onChange(options[0]?.value))}>{props.label}: {props.value ?? "none"}</button>;
}
export function CountPicker(props: { readonly count: number }) {
  return <b>{props.count}</b>;
}
`,
};
const PICKED_CRUD = {
  collection: "task",
  titleField: "title",
  fields: [
    { name: "title", type: "text", required: true },
    { name: "project", type: "relationship", collection: "projects", required: true },
  ],
};

/** Generated fills use the gate's installed checker/options and schema declaration generator. */
describe("library expansions through installed gate type checking (#1082)", () => {
  // Scalar fields only: a relationship adds the picker that hid the widened form fields.
  const RECIPE = {
    name: { type: "text", required: true },
    description: { type: "text" },
    prepMinutes: { type: "number" },
    published: { type: "boolean" },
    servedOn: { type: "date" },
  };
  const BLUEPRINTS: Readonly<
    Record<
      string,
      {
        readonly params: Readonly<Record<string, JsonValue>>;
        readonly placements?: Readonly<Record<string, JsonValue>>;
      }
    >
  > = {
    CRUD: {
      params: {
        collection: "recipe",
        titleField: "name",
        fields: Object.entries(RECIPE).map(([name, declaration]) => ({
          name,
          ...declaration,
          ...(name === "description" ? { multiline: true } : {}),
        })),
      },
    },
    MasterDetail: {
      params: { collection: "projects", titleField: "title", detailField: "title" },
      placements: { main: { kind: "module", path: "src/ProjectBrowser.tsx", export: "named" } },
    },
    RecordPages: { params: { collection: "projects", titleField: "title", detailField: "title" } },
    Dashboard: {
      params: {
        collection: "projects",
        titleField: "title",
        counts: [{ label: "Open", where: { status: { equals: "open" } } }, { label: "All" }],
        chartField: "status",
        listColumns: [{ key: "title", header: "Title" }],
      },
    },
  };
  const typedFiles = routedFiles.map((file) =>
    file.path === "src/schema.ts"
      ? {
          ...file,
          source: file.source.replace(
            'title: { type: "text", required: true }',
            'title: { type: "text", required: true }, status: { type: "enum", values: ["open", "closed"] }',
          ),
        }
      : file,
  );
  const blueprintTables = LIBRARY_BLUEPRINT_RECORDS.map((record) => record.name);
  const projection = createProjectCatalogServing().servingProjection;
  const sha256 = (source: string): `sha256:${string}` =>
    `sha256:${createHash("sha256").update(source).digest("hex")}`;
  let root: string;
  let filler: ReturnType<typeof fixture>["filler"];
  let backend: InstalledCheckerVerdictBackendV1;
  let basis: InstalledCheckerVerdictProofV1;
  let launch: TemplateExpressionLaunchV1;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-template-gate-types-"));
    await installTestReleasePackages(root);
    // The filled views import `karst/reactive-data`, whose declarations import the Router.
    const catalog = await installTypedCatalogDeclarations(root);
    await installTestDependencies(root, catalog.edges, {
      declarationPackages: catalog.packages,
    });
    const dialect = installedCheckerProjectDialectV1(emitProjectDialectDts(projection));
    launch = installedTypeCheckerAuthority(
      await testProjectDependencies(root),
      false,
      dialect,
      "tsrs",
    );
    filler = fixture(typedFiles, { expressionLaunch: launch }).filler;
    const created = await createInstalledCheckerVerdictBackendV1(launch.authority);
    if (created.kind !== "ready") throw new Error(JSON.stringify(created));
    backend = created.backend;
    const source = generateProjectCollectionTypings(
      await normalize(typedFiles),
      projection,
    ).declarations;
    const opened = await backend.open({
      sourceManifestId: `sm1_b3:${"1".repeat(32)}`,
      documents: documents(typedFiles),
      collectionDeclaration: { source, sourceSha256: sha256(source) },
    });
    if (opened.kind !== "checked") throw new Error(JSON.stringify(opened));
    expect(opened.verdict).toMatchObject({ ok: true, diagnostics: [] });
    basis = opened.candidate;
    expect(await backend.settle(basis, "accepted")).toMatchObject({ kind: "settled" });
  }, 120_000);
  afterAll(async () => {
    await filler?.close();
    await backend?.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  const documents = (expanded: readonly { path: string; source: string }[]) =>
    expanded
      .filter((file) => isCanonicalProjectModulePath(file.path))
      .map((file) => ({ ...file, sourceSha256: sha256(file.source), componentTargets: [] }))
      .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const check = async (expanded: readonly { path: string; source: string }[]) => {
    const normalized = await normalize(expanded);
    const source = generateProjectCollectionTypings(normalized, projection).declarations;
    const checked = await backend.prepare({
      basis,
      sourceManifestId: `sm1_b3:${"2".repeat(32)}`,
      changes: documents(expanded).map((file) => ({
        ...file,
        kind: typedFiles.some((base) => base.path === file.path)
          ? ("changed" as const)
          : ("created" as const),
      })),
      invalidation: { kind: "complete" },
      collectionDeclaration: { source, sourceSha256: sha256(source) },
    });
    if (checked.kind !== "checked") throw new Error(JSON.stringify(checked));
    expect(await backend.settle(checked.candidate, "abandoned")).toMatchObject({ kind: "settled" });
    return checked.verdict;
  };

  it("names parameters for every library blueprint", () => {
    expect(Object.keys(BLUEPRINTS).sort()).toEqual([...blueprintTables].sort());
  });

  it.each(blueprintTables)(
    "%s",
    async (name) => {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        source: typedFiles,
        fills: [{ blueprint: name, ...BLUEPRINTS[name] } as never],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      expect(await check(result.files)).toMatchObject({ ok: true, diagnostics: [] });
    },
    120_000,
  );

  it("checks non-default tones, columns and a schema filter, and rejects an invalid catalog prop", async () => {
    const result = await filler.applySet({
      kind: "project",
      snapshot,
      source: typedFiles,
      fills: [
        {
          template: { library: "RecordList" },
          fills: {
            collection: { kind: "literal", value: "projects" },
            titleField: { kind: "field-path", path: ["title"] },
            sortDescending: { kind: "literal", value: false },
            presentation: { kind: "literal", value: "table" },
            where: { kind: "literal", value: { status: { equals: "open" } } },
            columns: { kind: "literal", value: [{ key: "title", header: "Project" }] },
            tones: { kind: "literal", value: [{ key: "status", value: "open", tone: "success" }] },
          },
          placement: { kind: "module", path: "src/List.tsx" },
        },
      ],
    });
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(await check(result.files)).toMatchObject({ ok: true, diagnostics: [] });
    const broken = result.files.map((file) =>
      file.path === "src/List.tsx"
        ? { ...file, source: file.source.replace(/tones=\{\[[^\]]+\]\}/u, 'tones="invalid"') }
        : file,
    );
    expect(broken).not.toEqual(result.files);
    const verdict = await check(broken);
    expect(verdict.ok).toBe(false);
    expect(verdict.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          message: expect.stringContaining("string"),
        }),
      ]),
    );
  }, 60_000);

  it("prints and checks filter presets, and refuses one the schema does not take", async () => {
    const tasks = typedFiles.map((file) =>
      file.path === "src/schema.ts"
        ? {
            ...file,
            source:
              file.source +
              'export const Tasks = collection("tasks", { title: { type: "text", required: true }, dueDate: { type: "date" }, status: { type: "enum", values: ["todo", "doing", "done"] } });\n',
          }
        : file,
    );
    const { filler: todo } = fixture(tasks, { expressionLaunch: launch });
    const overdue: { readonly [key: string]: JsonValue } = {
      label: "Overdue only",
      conditions: [{ dueDate: { days: { to: -1 } } }, { status: { in: ["todo", "doing"] } }],
    };
    const list = (filterPresets: JsonValue) =>
      todo.applySet({
        kind: "project",
        snapshot,
        source: tasks,
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "tasks" },
              titleField: { kind: "field-path", path: ["title"] },
              presentation: { kind: "literal", value: "table" },
              filterPresets: { kind: "literal", value: filterPresets },
            },
            placement: { kind: "module", path: "src/List.tsx" },
          },
        ],
      });
    try {
      const result = await list([
        overdue,
        { label: "Due this week", conditions: [{ dueDate: { days: { from: 0, to: 6 } } }] },
      ]);
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      expect(result.covered).toBe(true);
      const printed = result.files.find((file) => file.path === "src/List.tsx")!.source;
      expect(printed).toContain('label: "Overdue only"');
      expect(printed).toContain("dueDate: { days: { to: -1 } }");
      expect(await check(result.files)).toMatchObject({ ok: true, diagnostics: [] });
      expect(
        await list([{ label: "Soon", conditions: [{ title: { days: { to: 1 } } }] }]),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message: expect.stringContaining("candidates: dueDate, status"),
            repair: { params: { slot: "filterPresets.0.conditions.0.title" } },
          },
        ],
      });
    } finally {
      await todo.close();
    }
  }, 60_000);

  it("prints aggregate columns' rollups as one literal and checks them; no columns prints none", async () => {
    const shop = typedFiles.map((file) =>
      file.path === "src/schema.ts"
        ? {
            ...file,
            source:
              'import { collection } from "karst/db";\n' +
              'export const Customers = collection("customers", { name: { type: "text", required: true } });\n' +
              'export const Orders = collection("orders", { description: { type: "text", required: true }, total: { type: "number", required: true },\n' +
              '  status: { type: "enum", values: ["open", "paid", "shipped"], required: true }, customer: { type: "relationship", collection: "customers", required: true } });\n',
          }
        : file,
    );
    const { filler: crm } = fixture(shop, { expressionLaunch: launch });
    const list = (extra: Record<string, TemplateFillValue>) =>
      crm.applySet({
        kind: "project",
        snapshot,
        source: shop,
        fills: [
          {
            template: { library: "RecordList" },
            fills: {
              collection: { kind: "literal", value: "customers" },
              titleField: { kind: "field-path", path: ["name"] },
              presentation: { kind: "literal", value: "table" },
              ...extra,
            },
            placement: { kind: "module", path: "src/List.tsx" },
          },
        ],
      });
    try {
      const result = await list({
        aggregateColumns: {
          kind: "literal",
          value: [
            {
              key: "paidToDate",
              header: "Paid to date",
              relatedCollection: "orders",
              parentField: "customerId",
              aggregate: "sum",
              valueField: "total",
              where: { status: { equals: "paid" } },
            },
            {
              key: "orderCount",
              header: "Orders",
              relatedCollection: "orders",
              parentField: "customerId",
              aggregate: "count",
            },
          ],
        },
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      expect(result.covered).toBe(true);
      const printed = result.files.find((file) => file.path === "src/List.tsx")!.source;
      expect(printed.replace(/\s+/gu, " ")).toContain(
        // Bare, with no assertion: `find` types each rollup against the schema.
        'rollups: { paidToDate: { from: "orders", on: "customerId", sum: "total", where: { status: { equals: "paid" } } }, orderCount: { from: "orders", on: "customerId", count: true } } });',
      );
      expect(printed).toContain('header: "Paid to date"');
      expect(await check(result.files)).toMatchObject({ ok: true, diagnostics: [] });
      // So the gate refuses a rollup the schema no longer fits: a field that is not a number, an
      // enum value orders does not have, a link that is not a stored key.
      for (const [from, to] of [
        ['sum: "total"', 'sum: "description"'],
        ['equals: "paid"', 'equals: "refunded"'],
        ['on: "customerId", sum', 'on: "customer", sum'],
      ]) {
        const drifted = result.files.map((file) =>
          file.path === "src/List.tsx" ? { ...file, source: file.source.replace(from, to) } : file,
        );
        expect(await check(drifted), to).toMatchObject({ ok: false });
      }

      const plain = await list({});
      if (plain.kind !== "applied") throw new Error(JSON.stringify(plain));
      expect(plain.files.find((file) => file.path === "src/List.tsx")!.source).not.toContain(
        "rollups",
      );

      expect(
        await list({
          aggregateColumns: {
            kind: "literal",
            value: [
              {
                key: "paidToDate",
                header: "Paid to date",
                relatedCollection: "orders",
                parentField: "customer",
                aggregate: "sum",
                valueField: "total",
              },
            ],
          },
        }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message: expect.stringContaining("candidates: customerId"),
            repair: { params: { slot: "aggregateColumns.0.parentField" } },
          },
        ],
      });
    } finally {
      await crm.close();
    }
  }, 60_000);

  it("preserves verified literal types reached through an imported alias", async () => {
    const source = [
      ...typedFiles,
      {
        path: "src/AliasTemplate.tsx",
        source: `import { hole } from "karst/templates";
export function AliasTemplate() {
  const fields = hole<Readonly<Record<string, import("@solidjs/web").JSX.AriaAttributes>>>("fields");
  const checked: Readonly<Record<string, import("@solidjs/web").JSX.AriaAttributes>> = fields;
  return <b>{Object.keys(checked).length}</b>;
}
`,
      },
    ];
    const fill = (live: string) =>
      filler.applySet({
        kind: "project",
        snapshot,
        source,
        fills: [
          {
            template: { project: { path: "src/AliasTemplate.tsx", export: "AliasTemplate" } },
            fills: { fields: { kind: "literal", value: { title: { "aria-live": live } } } },
            placement: { kind: "module", path: "src/AliasFilled.tsx" },
          },
        ],
      });
    const result = await fill("polite");
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(result.covered).toBe(true);
    expect(await check(result.files)).toMatchObject({ ok: true, diagnostics: [] });
    expect(await fill("invalid")).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_FILL_TYPE_MISMATCH" }],
    });
  }, 60_000);

  it("covers a new collection's fields through the karst/db types its slot names, and refuses a field of the wrong type", async () => {
    // The Collection template's `fields` slot is `Readonly<Record<string, CollectionField>>`.
    const crud = await filler.applySet({
      kind: "project",
      snapshot,
      source: typedFiles,
      fills: [{ blueprint: "CRUD", ...BLUEPRINTS.CRUD } as never],
    });
    if (crud.kind !== "applied") throw new Error(JSON.stringify(crud));
    expect(crud.executed.outcome.verification).toBe("trusted");
    expect(crud.covered).toBe(true);
    // The same create as a batch's assembly.create entry.
    const batch = await filler.applyBatch({
      kind: "project",
      snapshot,
      batch: {
        entries: [
          { kind: "assembly.create", ...BLUEPRINTS.CRUD, blueprint: "CRUD" },
        ] as unknown as readonly ApplicationOperationV1[],
      },
    });
    if (batch.kind !== "applied") throw new Error(JSON.stringify(batch));
    expect(batch.executed.outcome.verification).toBe("trusted");
    expect(batch).toMatchObject({ covered: true, entries: [{ changed: true, covered: true }] });
    const collection = (fields: JsonValue, name = "recipe") =>
      filler.applySet({
        kind: "project",
        snapshot,
        source: typedFiles,
        fills: [
          {
            template: { library: "Collection" },
            fills: {
              name: { kind: "literal", value: name },
              fields: { kind: "literal", value: fields },
            },
            placement: { kind: "module", path: "src/Recipes.ts" },
          },
        ],
      });
    const created = await collection({ name: { type: "text", required: true } });
    if (created.kind !== "applied") throw new Error(JSON.stringify(created));
    expect(created.covered).toBe(true);
    // The covered path keeps every collection refusal: the slot's named source refuses a field it
    // does not take and a missing relationship target before any checker runs, and the planner a
    // taken name and one that differs from a taken name only in case.
    expect(await collection({ name: { type: "txt" } })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: { params: { slot: "fields.name" } },
        },
      ],
    });
    expect(
      await collection({ owner: { type: "relationship", collection: "owners" } }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: { params: { slot: "fields.owner.collection" } },
        },
      ],
    });
    expect(await collection({ name: { type: "text" } }, "projects")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_DECLARATIONS_INVALID",
          repair: { params: { reason: "duplicate-collection" } },
        },
      ],
    });
    expect(await collection({ name: { type: "text" } }, "proJects")).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_DATABASE_IDENTIFIER_INVALID",
          repair: { params: { reason: "physical-identifier" } },
        },
      ],
    });
  }, 120_000);

  it("checks a project template's slot through the installed package type it imports under an alias", async () => {
    const source = [
      ...typedFiles,
      {
        path: "src/AriaTemplate.tsx",
        source: `import type { JSX as Web } from "@solidjs/web";
import { hole } from "karst/templates";
export function AriaTemplate() {
  const fields = hole<Readonly<Record<string, Web.AriaAttributes>>>("fields");
  return <b>{Object.keys(fields).length}</b>;
}
`,
      },
    ];
    const fill = (live: string) =>
      filler.applySet({
        kind: "project",
        snapshot,
        source,
        fills: [
          {
            template: { project: { path: "src/AriaTemplate.tsx", export: "AriaTemplate" } },
            fills: { fields: { kind: "literal", value: { title: { "aria-live": live } } } },
            placement: { kind: "module", path: "src/AriaFilled.tsx" },
          },
        ],
      });
    const typed = await fill("polite");
    if (typed.kind !== "applied") throw new Error(JSON.stringify(typed));
    expect(typed.covered).toBe(true);
    expect(await fill("invalid")).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", repair: { params: { slot: "fields" } } },
      ],
    });
  }, 60_000);

  it("checks a CRUD create whose forms render a link with a picker, and refuses a picker whose props do not fit", async () => {
    const source = [...typedFiles, PICKERS];
    const create = (exported: string, pickerField = "projectId") =>
      filler.applySet({
        kind: "project",
        snapshot,
        source,
        fills: [
          {
            blueprint: "CRUD",
            params: {
              ...PICKED_CRUD,
              pickerField,
              picker: { module: PICKERS.path, export: exported },
            },
          } as never,
        ],
      });
    const result = await create("ProjectPicker");
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    const generated = result.files
      .filter((file) => !source.some((base) => base.path === file.path))
      .map((file) => file.source)
      .join("\n");
    // The create form, the list's edit row action and the record page's edit action.
    expect(generated.split('pickerField="projectId"')).toHaveLength(4);
    expect(generated.split("picker={ProjectPicker}")).toHaveLength(4);
    expect(generated).toMatch(/import \{ ProjectPicker \} from "\.\/pickers"/u);
    expect(await check(result.files)).toMatchObject({ ok: true, diagnostics: [] });
    // The luna customers-orders call: the relationship's name, which takes its stored key.
    const byName = await create("ProjectPicker", "project");
    if (byName.kind !== "applied") throw new Error(JSON.stringify(byName));
    expect(byName.files).toEqual(result.files);
    // The fill does not check a component's props; the gate's type check does.
    const misfit = await create("CountPicker");
    if (misfit.kind !== "applied") throw new Error(JSON.stringify(misfit));
    const verdict = await check(misfit.files);
    expect(verdict.ok).toBe(false);
    expect(verdict.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          message: expect.stringContaining("count"),
        }),
      ]),
    );
  }, 120_000);
});

describe("the relationship picker pair", () => {
  it("refuses one of picker and pickerField without the other KST_TEMPLATE_FILL_COMBINATION_UNLISTED, naming the missing slot", async () => {
    const source = [...files, PICKERS];
    const { filler } = fixture(source, { blueprints: LIBRARY_BLUEPRINT_RECORDS });
    try {
      const crud = (params: Readonly<Record<string, JsonValue>>) =>
        filler.applySet({
          kind: "project",
          snapshot,
          source,
          fills: [{ blueprint: "CRUD", params: { ...PICKED_CRUD, ...params } } as never],
        });
      // A blueprint's refusal names the parameter that feeds the slot.
      expect(
        await crud({ picker: { module: PICKERS.path, export: "ProjectPicker" } }),
      ).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message: expect.stringMatching(/^Blueprint parameter pickerField: /u),
            repair: { id: "fix-template-fill", params: { slot: "pickerField" } },
          },
        ],
      });
      // A component the project exports could be picker, so the text does not say to leave it out.
      expect(await crud({ pickerField: "projectId" })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message: expect.stringMatching(
              /^Blueprint parameter picker: .*: pickerField is given without picker; give both or neither$/u,
            ),
            repair: { id: "fix-template-fill", params: { slot: "picker" } },
          },
        ],
      });
      const edit = await filler.applySet({
        kind: "project",
        snapshot,
        source,
        fills: [
          {
            template: { library: "CreateRecordAction" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              picker: { kind: "external-reference", module: PICKERS.path, export: "ProjectPicker" },
            },
            placement: { kind: "module", path: "src/Create.tsx" },
          },
        ],
      });
      expect(edit).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message: expect.stringContaining("picker is given without pickerField"),
            repair: { params: { slot: "pickerField" } },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });

  it("says to leave both out when no component in the project can be picker (the customers-orders trials, 2026-11-25)", async () => {
    // `files` export only the client entry's App, which no picker may render.
    const { filler } = fixture(files, { blueprints: LIBRARY_BLUEPRINT_RECORDS });
    const leave =
      "; no component in this project can be picker, and picker and pickerField are optional, so leave both out";
    const messages = (result: object) =>
      ("diagnostics" in result ? (result.diagnostics as readonly { message: string }[]) : []).map(
        (row) => row.message,
      );
    try {
      // The trials' create: pickerField without picker.
      const created = await filler.applySet({
        kind: "project",
        snapshot,
        source: files,
        fills: [
          { blueprint: "CRUD", params: { ...PICKED_CRUD, pickerField: "projectId" } } as never,
        ],
      });
      expect(created).toMatchObject({
        kind: "refused",
        diagnostics: [{ repair: { id: "fix-template-fill", params: { slot: "picker" } } }],
      });
      expect(messages(created)).toEqual([
        expect.stringMatching(
          /^Blueprint parameter picker: Template fill .*: pickerField is given without picker; no component in this project can be picker, and picker and pickerField are optional, so leave both out$/u,
        ),
      ]);
      expect(messages(created)[0]!.endsWith(leave)).toBe(true);
      // The trials' read: a made-up picker, refused by its kind.
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = await catalog.readBlueprint("CRUD", { ...PICKED_CRUD, picker: "??" } as never);
      expect(read).toMatchObject({
        kind: "refused",
        diagnostics: [{ repair: { params: { param: "picker", reason: "kind" } } }],
      });
      expect(messages(read)).toEqual([
        `Blueprint CRUD parameter picker must be an exported component as { module, export }${leave}`,
      ]);
      for (const message of [...messages(created), ...messages(read)])
        expect(message).not.toMatch(/\.\.|\.;/u);
    } finally {
      await filler.close();
    }
  });
});

describe("a relationship named by its name", () => {
  // The class-booking trials of 2026-11-27: rowCreateField "class", the name collection.create takes.
  it("template_read takes it as its stored key, as application_write does", async () => {
    const authored = files.map((file) =>
      file.path !== "src/schema.ts"
        ? file
        : {
            ...file,
            source: `import { collection } from "karst/db";
export const Classes = collection("classes", {
  name: { type: "text", required: true },
  capacity: { type: "number" },
});
export const Bookings = collection("bookings", {
  name: { type: "text", required: true },
  class: { type: "relationship", collection: "classes", required: true },
});
`,
          },
    );
    const { filler } = fixture(authored, { blueprints: LIBRARY_BLUEPRINT_RECORDS });
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = (rowCreateField: string) =>
        catalog.readBlueprint("CRUD", {
          collection: "classes",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "capacity", type: "number" },
          ],
          titleField: "name",
          withReadOnlyPage: true,
          rowCreateCollection: "bookings",
          rowCreateField,
          capacityField: "capacity",
        });
      for (const rowCreateField of ["class", "classId"])
        expect(await read(rowCreateField)).toMatchObject({ kind: "blueprint", diagnostics: [] });
    } finally {
      await filler.close();
    }
  });
});

describe("a read naming a collection no save holds yet", () => {
  // The sweep's Dashboard and CRUD reads: the collection is created earlier in the same write.
  it("says the collection does not exist yet and that an earlier entry of the write may create it", async () => {
    const { filler } = fixture(files, { blueprints: LIBRARY_BLUEPRINT_RECORDS });
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const messages = (result: object) =>
        ("diagnostics" in result ? (result.diagnostics as readonly { message: string }[]) : []).map(
          (row) => row.message,
        );
      const dashboard = await catalog.readBlueprint("Dashboard", {
        collection: "tickets",
        titleField: "title",
      });
      expect(dashboard).toMatchObject({
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            repair: { params: { slot: "collection" } },
          },
        ],
      });
      expect(messages(dashboard)).toEqual([
        'Blueprint parameter collection: Template fill collection "tickets" names no saved collection. template_read reads only saved collections, so fills that depend on "tickets" list no candidates; the rest read as usual. To use "tickets" in application_write, put an entry that creates it (a CRUD assembly.create or a collection.create) before the entry that names it, in the same write.',
      ]);
      const list = catalog.read(
        { library: "RecordList" },
        { collection: { kind: "literal", value: "tickets" } },
      );
      expect(messages(list)).toEqual([
        'Template fill collection "tickets" names no saved collection. template_read reads only saved collections, so fills that depend on "tickets" list no candidates; the rest read as usual. To use "tickets" in application_write, put an entry that creates it (a CRUD assembly.create or a collection.create) before the entry that names it, in the same write.',
      ]);
      const crud = await catalog.readBlueprint("CRUD", {
        collection: "bookings",
        fields: [
          { name: "name", type: "text", required: true },
          { name: "class", type: "relationship", collection: "classes", required: true },
        ],
        titleField: "name",
      });
      expect(crud).toMatchObject({
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            repair: { params: { slot: "fields.class.collection" } },
          },
        ],
      });
      expect(messages(crud)).toEqual([
        'Blueprint parameter fields: Template fill fields.class.collection is not listed: field "class" targets unknown collection "classes". No saved collection is named "classes": template_read checks link targets against saved collections only. application_write accepts this field when an earlier entry of the same write creates "classes"; leave the field out to read the other parameters now.',
      ]);
    } finally {
      await filler.close();
    }
  });
});

describe("a form's relationship options loader", () => {
  type Sources = readonly { readonly path: string; readonly source: string }[];
  it("is printed while the form's fields hold a relationship input, defaulted or updated", async () => {
    const authored = files.map((file) =>
      file.path !== "src/schema.ts"
        ? file
        : {
            ...file,
            source: `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true } });
export const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  project: { type: "relationship", collection: "projects" },
});
`,
          },
    );
    const path = "src/Create.tsx";
    const title = { name: "title", label: "Title", input: "text", required: true };
    const project = {
      name: "projectId",
      label: "Project",
      input: "relationship",
      required: false,
      collection: "projects",
    };
    const placed = fixture(authored);
    let sources: Sources;
    try {
      const result = await placed.filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CreateRecordAction" },
            fills: { collection: { kind: "literal", value: "tasks" } },
            placement: { kind: "module", path },
          },
        ],
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      sources = result.files;
    } finally {
      await placed.filler.close();
    }
    /** The form module's text and its recorded derived condition; the instance is clean. */
    const form = async (authored: Sources) => {
      const { filler } = fixture([...authored]);
      try {
        const catalog = await filler.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const listed = catalog.instances({ kind: "list" });
        if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
        const row = listed.instances.find((instance) => instance.path === path)!;
        expect(row.status.integrity).toBe("clean");
        const read = catalog.instances({ kind: "read", id: row.id });
        if (read.kind !== "read") throw new Error(JSON.stringify(read));
        return {
          id: row.id,
          text: authored.find((file) => file.path === path)!.source,
          recorded: read.instance.record.fills.relationshipInputs,
        };
      } finally {
        await filler.close();
      }
    };
    const update = async (id: string, fields: readonly JsonValue[]) => {
      const { filler } = fixture([...sources]);
      try {
        const result = await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "update", id, fills: { fields: { kind: "literal", value: fields } } },
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return result.files;
      } finally {
        await filler.close();
      }
    };
    const withLoader = (text: string) => {
      expect(text).toMatch(/import \{[^}]*\brelationshipOptions\b[^}]*\} from "karst\/db";/u);
      expect(text).toMatch(/\}\]\} loadOptions=\{\(field: string\) =>/u);
      expect(text).toContain('relationshipOptions({ collection: "tasks", field: name as never })');
    };
    const literal = (value: boolean) => ({ kind: "literal", value });
    // Defaulted fields hold the link: the loader is printed.
    const defaulted = await form(sources);
    withLoader(defaulted.text);
    expect(defaulted.recorded).toEqual(literal(true));
    // An update that removes the last link entry re-derives the condition: the attribute and the
    // import go.
    sources = await update(defaulted.id, [title]);
    const without = await form(sources);
    expect(without.text).not.toMatch(/loadOptions|relationshipOptions/u);
    expect(without.text).toContain("}]} run={");
    expect(without.recorded).toEqual(literal(false));
    // An update that adds one back prints it again.
    sources = await update(defaulted.id, [title, project]);
    const again = await form(sources);
    withLoader(again.text);
    expect(again.recorded).toEqual(literal(true));
  }, 180_000);
});

describe("a hand-edited catalog instance (the recipe transcript, 2026-10-10)", () => {
  const page = "src/recipe-collection-page.tsx";
  let edited: Promise<readonly { path: string; source: string }[]> | undefined;
  /** The CRUD expansion with the transcript's hand edit: a Cook button inserted into the generated list's toolbar. */
  const handEdited = () =>
    (edited ??= (async () => {
      const params = {
        collection: "recipe",
        titleField: "name",
        fields: [{ name: "name", type: "text", required: true }],
      };
      const created = fixture(routedFiles);
      try {
        const result = await created.filler.applySet({
          kind: "project",
          snapshot,
          fills: [{ blueprint: "CRUD", params } as never],
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return result.files.map((file) =>
          file.path !== page
            ? file
            : {
                ...file,
                source: file.source.replace(
                  /toolbarActions=\{\s*<><\/>\s*\}/u,
                  "toolbarActions={<button>Cook</button>}",
                ),
              },
        );
      } finally {
        await created.filler.close();
      }
    })());
  /** The refusal's text after `<what><edited>` for an instance.update of `id` that sent `changes`. */
  const resendText = (id: string, changes: Readonly<Record<string, unknown>>) =>
    `. To apply this update, send it again with the repair added: application_write operation ${JSON.stringify(
      {
        kind: "instance.update",
        id,
        changes: { repair: { kind: "replace", discardEdits: true }, ...changes },
      },
    )}. That rebuilds ${id}'s code from its slots and discards every hand edit in it, including those that do not conflict. To keep the edits as ordinary code and stop using ${id}'s slots, send {kind:"instance.detach",id:"${id}"} instead.`;
  /** The list child's fills under its recorded key: a New action in the toolbar the hand edit changed, and `more`. */
  const toolbarFills = (key: string, more: Readonly<Record<string, unknown>> = {}) => ({
    list: {
      kind: "child-template",
      key,
      template: { library: "RecordList" },
      fills: {
        toolbarActions: {
          kind: "child-list",
          items: [
            {
              kind: "child-template",
              key: "c:new1",
              template: { library: "CreateRecordAction" },
              fills: {},
            },
          ],
        },
        ...more,
      },
    },
  });
  it("refuses an instance.update whose change meets a hand edit, with its own update and the replace repair, detach, and the conflict; an assembly update that misses the edit merges", async () => {
    const edited = await handEdited();
    expect(edited.find((file) => file.path === page)!.source).toContain("<button>Cook</button>");
    const { filler } = fixture([...edited]);
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      const main = listed.instances.find((row) => row.path === page)!;
      expect(main.status.integrity).toBe("diverged");
      const read = catalog.instances({ kind: "read", id: main.id });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      const key = (read.instance.record.fills.list as unknown as { readonly key: string }).key;
      const list = {
        key: expect.any(String),
        use: 0,
        name: "RecipeCollectionPageList",
        path: page,
      };
      // The update fills the toolbar the hand edit changed: the merge conflicts there.
      const fills = toolbarFills(key);
      const refused = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "update", id: main.id, fills: fills as never },
      });
      expect(refused).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_INSTANCE_DIVERGED",
            fault: "user",
            repair: {
              id: "detach-catalog-instance",
              params: {
                id: main.id,
                replace: { kind: "replace", discardEdits: true },
                members: expect.arrayContaining([list]),
                conflicts: [
                  {
                    member: "RecipeCollectionPageList",
                    path: page,
                    slot: "list/toolbarActions",
                    reason: "both-changed",
                  },
                ],
              },
            },
          },
        ],
      });
      // The refused update comes back whole, replace repair first, then detach.
      const message = refused.kind === "refused" ? refused.diagnostics[0]!.message : "";
      const at = message.indexOf(". To apply this update");
      expect(message.slice(0, at)).toMatch(
        /^Template instance \S+ \(RecipeCollectionPage\) has hand edits this update would overwrite: in RecipeCollectionPageList in src\/recipe-collection-page\.tsx, slot list\/toolbarActions, the hand edit changed /u,
      );
      expect(message.slice(at)).toBe(resendText(main.id, { fills }));
      // An assembly update that does not reach the edit merges: the button stays, Remove goes.
      const merged = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "assembly-update", id: main.assembly!.id, params: { withRemove: false } },
      });
      if (merged.kind !== "applied") throw new Error(JSON.stringify(merged));
      const source = merged.files.find((file) => file.path === page)!.source;
      expect(source).toContain("<button>Cook</button>");
      expect(source).not.toContain("RemoveRecord");
      // An upgrade carries its own repair, which the replace repair would drop: the refusal offers detach, then replace alone.
      const upgrade = await filler.applyInstanceUpdate({
        kind: "project",
        snapshot,
        query: { kind: "update", id: main.id, repair: { kind: "upgrade", versions: "current" } },
      });
      expect(upgrade.kind === "refused" && upgrade.diagnostics[0]!.message).toMatch(
        /\. application_write operation \{kind:"instance\.detach",id:"[^"]+"\} keeps the edits as ordinary code; \{kind:"instance\.update",id:"[^"]+",changes:\{repair:\{kind:"replace",discardEdits:true\}\}\} discards them$/u,
      );
    } finally {
      await filler.close();
    }
  }, 60_000);
  it("saves the refusal's printed operation as sent: the model's fills apply and the hand edit is gone", async () => {
    const edited = await handEdited();
    const { filler } = fixture([...edited]);
    let saved: readonly { path: string; source: string }[];
    let id: string;
    try {
      const catalog = await filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const listed = catalog.instances({ kind: "list" });
      if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
      id = listed.instances.find((row) => row.path === page)!.id;
      const read = catalog.instances({ kind: "read", id });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      const list = read.instance.record.fills.list as unknown as { readonly key: string };
      // The model's update: the list child, under its recorded key, with a New action in the
      // toolbar the hand edit changed, sorted descending.
      const fills = toolbarFills(list.key, { sortDescending: { kind: "literal", value: true } });
      const refused = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [{ kind: "instance.update", id, changes: { fills } } as never] },
      });
      if (refused.kind !== "refused") throw new Error(JSON.stringify(refused));
      const message = refused.diagnostics[0]!.message;
      expect(message.slice(message.indexOf(". To apply this update"))).toBe(
        resendText(id, { fills }),
      );
      const printed = /application_write operation (\{.*\})\. That rebuilds/u.exec(message)![1]!;
      const result = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: [JSON.parse(printed)] },
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      saved = result.files;
    } finally {
      await filler.close();
    }
    expect(saved.find((file) => file.path === page)!.source).not.toContain("<button>Cook</button>");
    const after = fixture([...saved]);
    try {
      const catalog = await after.filler.catalog({ kind: "project", snapshot });
      if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
      const read = catalog.instances({ kind: "read", id });
      if (read.kind !== "read") throw new Error(JSON.stringify(read));
      expect(read.instance.status.integrity).toBe("clean");
      expect(read.instance.record.fills.list).toMatchObject({
        fills: { sortDescending: { kind: "literal", value: true } },
      });
    } finally {
      await after.filler.close();
    }
  }, 60_000);
});

describe("CRUD field additions (the issues transcript, 2026-10-12)", () => {
  it.each([false, true])(
    "updates the collection and every CRUD screen through assembly params in one save, after collection-only addition: %s",
    async (collectionUpdatedFirst) => {
      // The descriptors are the worked example of get_guidance topic templates (section Assemblies): the
      // request the guidance shows is the one proven here. Its first descriptor is the recorded title.
      type Descriptor = {
        readonly name: string;
        readonly type: string;
        readonly values?: readonly string[];
        readonly multiline?: true;
      };
      type Write = {
        readonly operations?: readonly {
          readonly changes?: { readonly params?: { readonly fields?: readonly Descriptor[] } };
        }[];
      };
      const examples = [
        ...readFileSync(
          new URL("../../authoring-surface/guidance/templates.md", import.meta.url),
          "utf8",
        ).matchAll(/^```json\n([\s\S]*?)\n```$/gmu),
      ]
        .map((match) => (JSON.parse(match[1]!) as Write).operations?.[0]?.changes?.params)
        .filter((params) => params !== undefined);
      expect(examples.map((params) => Object.keys(params))).toEqual([["fields"]]);
      const fields = examples[0]!.fields!;
      const title = fields[0]!;
      expect(fields.map((field) => field.name)).toEqual([
        "title",
        "status",
        "priority",
        "estimate",
        "dueDate",
        "description",
      ]);
      const created = fixture(routedFiles);
      let saved: typeof files;
      try {
        const result = await created.filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            {
              blueprint: "CRUD",
              params: { collection: "issues", titleField: "title", fields: [title] },
            },
          ],
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        saved = [...result.files];
      } finally {
        await created.filler.close();
      }
      let { filler } = fixture(saved);
      const readParts = async (host: typeof filler) => {
        const catalog = await host.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const list = catalog.instances({ kind: "list" });
        if (list.kind !== "listed") throw new Error(JSON.stringify(list));
        // The AppShell that links the pages is no part.
        return list.instances.flatMap((row) => {
          if (row.assembly === undefined) return [];
          const read = catalog.instances({ kind: "read", id: row.id });
          if (read.kind !== "read") throw new Error(JSON.stringify(read));
          return {
            id: row.id,
            path: row.path,
            part: row.assembly!.part,
            assembly: row.assembly!.id,
            record: read.instance.record,
            status: row.status,
          };
        });
      };
      const readAssembly = async (host: typeof filler, id: string) => {
        const catalog = await host.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const read = catalog.instances({ kind: "assembly-read", id });
        if (read.kind !== "assembly") throw new Error(JSON.stringify(read));
        return read.assembly;
      };
      try {
        const before = await readParts(filler);
        if (collectionUpdatedFirst) {
          // The live transcript had already saved the fields on the collection part alone. The fields
          // are the assembly's parameter, which both pages read: that part update is refused and
          // saves nothing (KST_ASSEMBLY_SHARED_PARAM_SLOT), and names the assembly update that changes every part.
          const collection = before.find((row) => row.part === "collection")!;
          const query = {
            kind: "update" as const,
            id: collection.id,
            fills: {
              fields: {
                kind: "literal" as const,
                value: Object.fromEntries(
                  fields.map(({ name, multiline: _multiline, ...descriptor }) => [
                    name,
                    descriptor,
                  ]),
                ),
              },
            },
          };
          expect(await filler.applyInstanceUpdate({ kind: "project", snapshot, query })).toEqual({
            kind: "refused",
            selector: expect.anything(),
            diagnostics: [
              {
                code: "KST_ASSEMBLY_SHARED_PARAM_SLOT",
                fault: "user",
                message: expect.stringMatching(
                  new RegExp(
                    `application_write operation \\{kind:"assembly\\.update",id:"${collection.assembly}",changes:\\{params:\\{fields: …\\}\\}\\}.*assembly_read\\(\\{id:"${collection.assembly}"\\}\\) gives its recorded value`,
                    "u",
                  ),
                ),
                repair: {
                  id: "update-assembly-params",
                  params: {
                    id: collection.assembly,
                    params: ["fields"],
                    instance: collection.id,
                    part: "collection",
                    slots: ["root/fields"],
                    parts: ["main", "record"],
                    override: true,
                  },
                },
              },
            ],
          });
          // With `override: true` the same request changes the collection alone, recorded as its override.
          const updated = await filler.applyInstanceUpdate({
            kind: "project",
            snapshot,
            query: { ...query, override: true },
          });
          if (updated.kind !== "applied") throw new Error(JSON.stringify(updated));
          await filler.close();
          filler = fixture([...updated.files]).filler;
          const overridden = await readParts(filler);
          expect(
            Object.keys(
              overridden.find((row) => row.part === "collection")!.record.overrides ?? {},
            ),
          ).toEqual(["root/fields"]);
          expect(overridden.filter((row) => row.part !== "collection")).toEqual(
            before.filter((row) => row.part !== "collection"),
          );
        }
        // Every part names the one assembly; its parameters are read and changed by its own id.
        const assembly = before[0]!.assembly;
        expect(before.map((row) => row.assembly)).toEqual(before.map(() => assembly));
        expect(await readAssembly(filler, assembly)).toMatchObject({
          id: assembly,
          path: "src/issues.assembly.ts",
          blueprint: { name: "CRUD" },
          integrity: "clean",
          params: { collection: "issues", fields: [title] },
        });
        let result = await filler.applyInstanceUpdate({
          kind: "project",
          snapshot,
          query: { kind: "assembly-update", id: assembly, params: { fields } },
        });
        if (collectionUpdatedFirst) {
          expect(result).toMatchObject({
            kind: "refused",
            diagnostics: [
              {
                code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
                repair: {
                  id: "resolve-assembly-override",
                  params: { part: "collection", address: "root/fields", options: ["keep", "take"] },
                },
              },
            ],
          });
          // The requested assembly descriptors equal the already-added collection fields, so take is lossless.
          result = await filler.applyInstanceUpdate({
            kind: "project",
            snapshot,
            query: {
              kind: "assembly-update",
              id: assembly,
              params: { fields },
              resolutions: { "collection:root/fields": "take" },
            },
          });
        }
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        const afterHost = fixture([...result.files]).filler;
        try {
          const after = await readParts(afterHost);
          expect(after.map(({ id, path, part }) => ({ id, path, part }))).toEqual(
            before.map(({ id, path, part }) => ({ id, path, part })),
          );
          expect(after.every((row) => row.status.integrity === "clean")).toBe(true);
          const collection = after.find((row) => row.part === "collection")!.record;
          expect(collection.fills.fields).toEqual({
            kind: "literal",
            value: {
              title: { type: "text" },
              status: { type: "enum", values: ["open", "closed"] },
              priority: { type: "enum", values: ["low", "high"] },
              estimate: { type: "number" },
              dueDate: { type: "date" },
              description: { type: "text" },
            },
          });
          type RecordedFills = Readonly<
            Record<
              string,
              {
                readonly kind: string;
                readonly fills: RecordedFills;
                readonly items: readonly { readonly fills: RecordedFills }[];
              }
            >
          >;
          const mainFills = after.find((row) => row.part === "main")!.record.fills as RecordedFills;
          const list = mainFills.list;
          const detail = (after.find((row) => row.part === "record")!.record.fills as RecordedFills)
            .detail;
          if (
            list?.kind !== "child-template" ||
            detail?.kind !== "child-template" ||
            mainFills.actions?.kind !== "child-list" ||
            list.fills.rowActions?.kind !== "child-list" ||
            detail.fills.actions?.kind !== "child-list"
          )
            throw new Error("missing CRUD children");
          expect(list.fills.columns).toEqual({
            kind: "literal",
            value: fields.map((field) => ({
              key: field.name,
              header:
                field.name === "dueDate"
                  ? "Due date"
                  : field.name[0]!.toUpperCase() + field.name.slice(1),
            })),
          });
          expect(detail.fills.fields).toEqual(list.fills.columns);
          const forms = [
            mainFills.actions.items[0]!,
            list.fills.rowActions.items[0]!,
            detail.fills.actions.items[0]!,
          ];
          for (const form of forms) {
            expect(form.fills.fields).toEqual({
              kind: "literal",
              value: fields.map((field) => ({
                name: field.name,
                label:
                  field.name === "dueDate"
                    ? "Due date"
                    : field.name[0]!.toUpperCase() + field.name.slice(1),
                input: field.type,
                required: false,
                ...(field.values === undefined
                  ? {}
                  : { options: field.values, colors: enumValueColorsV1(field.values) }),
              })),
            });
            expect(form.fills.multiline).toEqual({ kind: "literal", value: ["description"] });
          }
          expect(await readAssembly(afterHost, assembly)).toMatchObject({
            integrity: "clean",
            params: { fields },
          });
          // A part update of one screen is refused the shared fields: they are the assembly's.
          expect(
            await afterHost.applyInstanceUpdate({
              kind: "project",
              snapshot,
              query: {
                kind: "update",
                id: after.find((row) => row.part === "main")!.id,
                params: { fields },
              } as never,
            }),
          ).toMatchObject({
            kind: "refused",
            diagnostics: [
              {
                code: "KST_SOURCE_REQUEST_INVALID",
                repair: { params: { field: "operations[0].changes.params" } },
              },
            ],
          });
          // Route declarations and unrelated accepted source stay byte-identical.
          for (const file of saved.filter(
            (file) =>
              file.path !== "src/issues.assembly.ts" &&
              !before.some((part) => part.path === file.path),
          )) {
            expect(result.files.find((row) => row.path === file.path)?.source, file.path).toBe(
              file.source,
            );
          }
          // A new required field without a default is still refused; no invented default migrates existing records.
          expect(
            await afterHost.applyInstanceUpdate({
              kind: "project",
              snapshot,
              query: {
                kind: "assembly-update",
                id: assembly,
                params: { fields: [...fields, { name: "owner", type: "text", required: true }] },
              },
            }),
          ).toMatchObject({
            kind: "refused",
            diagnostics: [{ code: "KST_COLLECTION_UPDATE_NOT_ADDITIVE" }],
          });
        } finally {
          await afterHost.close();
        }
      } finally {
        await filler.close();
      }
    },
    60_000,
  );

  it("names the wrong nested edit input and its expected enum options", async () => {
    const authored = files.map((file) =>
      file.path !== "src/schema.ts"
        ? file
        : {
            ...file,
            source: file.source.replace(
              'title: { type: "text", required: true }',
              'title: { type: "text", required: true }, status: { type: "enum", values: ["open", "closed"] }',
            ),
          },
    );
    const { filler } = fixture(authored);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "CollectionPage" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              list: {
                kind: "child-template",
                template: { library: "RecordList" },
                fills: {
                  titleField: { kind: "field-path", path: ["title"] },
                  presentation: { kind: "literal", value: "table" },
                  rowActions: {
                    kind: "child-list",
                    items: [
                      {
                        template: { library: "EditRecordAction" },
                        fills: {
                          rowId: { kind: "scope-binding", name: "rowId" },
                          fields: {
                            kind: "literal",
                            value: [
                              {
                                name: "status",
                                label: "Status",
                                input: "select",
                                required: false,
                                options: ["open", "closed"],
                              },
                            ],
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
            placement: { kind: "route", path: "src/Issues.tsx", export: "named" },
          },
        ],
      });
      expect(result).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message: expect.stringContaining(
              'fields.status.input is "select"; expected "enum" with options ["open","closed"]',
            ),
            repair: {
              id: "fix-template-fill",
              params: {
                slot: "list/rowActions[0]/fields.status.input",
                upstream: { collection: "projects" },
                actual: "select",
                expected: "enum",
                options: ["open", "closed"],
              },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });

  it("names a form entry's missing required member and the corrected entry", async () => {
    // The sweep's todo follow-up: an edit form's date entry without `required` read as "is not listed".
    const authored = files.map((file) =>
      file.path !== "src/schema.ts"
        ? file
        : {
            ...file,
            source: file.source.replace(
              'title: { type: "text", required: true }',
              'title: { type: "text", required: true }, dueDate: { type: "date" }',
            ),
          },
    );
    const { filler } = fixture(authored);
    const action = (template: string, entry: Readonly<Record<string, JsonValue>>) => ({
      template: { library: template },
      fills: {
        collection: { kind: "literal" as const, value: "projects" },
        ...(template === "EditRecordAction"
          ? { rowId: { kind: "literal" as const, value: "p1" } }
          : {}),
        fields: { kind: "literal" as const, value: [entry] },
      },
      placement: { kind: "module" as const, path: "src/Action.tsx", export: "named" as const },
    });
    try {
      const edit = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          action("EditRecordAction", { name: "dueDate", label: "Due date", input: "date" }),
        ] as never,
      });
      expect(edit).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message:
              'Template fill fields.dueDate.required is missing; expected false, or true to make the form require it: {"name":"dueDate","label":"Due date","input":"date","required":false}',
            repair: {
              params: { slot: "fields.dueDate.required", expected: false },
            },
          },
        ],
      });
      const create = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          action("CreateRecordAction", {
            name: "title",
            label: "Title",
            input: "text",
            required: false,
          }),
        ] as never,
      });
      expect(create).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            message:
              'Template fill fields.title.required is false; expected true, since title is required: {"name":"title","label":"Title","input":"text","required":true}',
            repair: {
              params: { slot: "fields.title.required", actual: false, expected: true },
            },
          },
        ],
      });
    } finally {
      await filler.close();
    }
  });
});

describe("a construction links its new pages from the app's navigation", () => {
  const tasks = {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text", required: true } });\n',
  };
  const routed = (nav: string) => ({
    path: "src/app.tsx",
    source:
      'import { A, createRouter } from "@solidjs/router";\n\n' +
      `${nav}\n\n` +
      "export function Home() {\n  return <main>Home</main>;\n}\n\n" +
      'const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: Home }] });\n' +
      "export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n",
  });
  const LINKS =
    'export function Nav() {\n  return (\n    <nav>\n      <A href="/">Home</A>\n      <A href="/about">About</A>\n    </nav>\n  );\n}';
  /** A list page, whose link reads as its `title`, else "Tasks". */
  const page = (path: string, routePath: string, title?: string) => ({
    template: { library: "CollectionPage" },
    fills: {
      collection: { kind: "literal" as const, value: "tasks" },
      ...(title === undefined ? {} : { title: { kind: "literal" as const, value: title } }),
      list: {
        kind: "child-template" as const,
        template: { library: "RecordList" },
        fills: {
          titleField: { kind: "field-path" as const, path: ["title"] },
          detailField: { kind: "field-path" as const, path: ["title"] },
          sortDescending: { kind: "literal" as const, value: false },
          presentation: { kind: "literal" as const, value: "table" },
        },
      },
    },
    placement: { kind: "route" as const, path, routePath, export: "named" as const },
  });
  const TWO = [
    page("src/TaskList.tsx", "/tasks"),
    page("src/AllTasks.tsx", "/tasks/all", "All tasks"),
  ];
  /** A template set's files, and the paths it changed or added beyond the pages' own modules. */
  async function placed(authored: readonly { path: string; source: string }[]) {
    const { filler } = fixture([...authored]);
    try {
      const result = await filler.applySet({ kind: "project", snapshot, fills: TWO as never });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const source = (path: string) => result.files.find((file) => file.path === path)?.source;
      const touched = result.files
        .filter((file) => authored.find((row) => row.path === file.path)?.source !== file.source)
        .map((file) => file.path)
        .filter((path) => path !== "src/TaskList.tsx" && path !== "src/AllTasks.tsx")
        .sort();
      return { result, source, touched };
    } finally {
      await filler.close();
    }
  }

  it("adds a link after the last of a hand-written list of <A> links, copied from it", async () => {
    const { result, source, touched } = await placed([routed(LINKS), tasks]);
    expect(touched).toEqual(["src/app.tsx"]);
    expect(source("src/app.tsx")).toMatch(
      /<A href="\/about">About<\/A>\s*<A href="\/tasks">\s*Tasks\s*<\/A>\s*<A href="\/tasks\/all">\s*All tasks\s*<\/A>\s*<\/nav>/u,
    );
    expect(result.fills.map((row) => (row as { link?: string }).link)).toEqual(["added", "added"]);
  }, 120_000);

  it("adds an item of the same shape to a hand-written array of { href, label }", async () => {
    const nav = {
      path: "src/nav.ts",
      source:
        'export const links = [\n  { href: "/", label: "Home" },\n  { href: "/about", label: "About" },\n];\n',
    };
    const { source, touched } = await placed([routed(""), nav, tasks]);
    expect(touched).toEqual(["src/app.tsx", "src/nav.ts"]);
    expect(source("src/nav.ts")).toBe(
      'export const links = [\n  { href: "/", label: "Home" },\n  { href: "/about", label: "About" },\n' +
        '  { href: "/tasks", label: "Tasks" },\n  { href: "/tasks/all", label: "All tasks" },\n];\n',
    );
  }, 120_000);

  it("places an AppShell over the starter's routes when no navigation exists, so / links to both pages", async () => {
    const starter = {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\n\nfunction Home() {\n  return <main>BLANK</main>;\n}\n\n' +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n\n' +
        "export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n",
    };
    const { source, touched } = await placed([starter, tasks]);
    expect(touched).toEqual(["src/app-shell.tsx", "src/app.tsx"]);
    expect(source("src/app.tsx")).toContain(
      'createRouter({ routes: [{ component: AppShell, children: [{ path: "/", component: Home }, ',
    );
    const shell = source("src/app-shell.tsx")!;
    expect(shell).toContain("export function AppShell");
    for (const href of ["/", "/tasks", "/tasks/all"]) expect(shell).toContain(`href: "${href}"`);
  }, 120_000);

  it("appends a page outside the AppShell's layout route to the items of its AppShellNav, which stays clean", async () => {
    const starter = {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\n\nfunction Home() {\n  return <main>BLANK</main>;\n}\n\n' +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n\n' +
        "export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n",
    };
    const shelled = (await placed([starter, tasks])).result.files;
    // A hand-written section route beside the shell's layout route: a page under it is outside the
    // layout, so no layout's menu takes the page, and the one AppShellNav does.
    const section = {
      path: "src/Section.tsx",
      source:
        "export function Section(props: { children?: any }) {\n  return <section>{props.children}</section>;\n}\n",
    };
    const authored = [
      ...shelled.map(({ path, source }) => ({
        path,
        source:
          path === "src/app.tsx"
            ? `import { Section } from "./Section";\n${source.replace(/\] \}\] \}\);\n/u, '] }, { path: "/x", component: Section, children: [] }] });\n')}`
            : source,
      })),
      section,
    ];
    expect(authored.find((file) => file.path === "src/app.tsx")!.source).toContain('path: "/x"');
    const { filler } = fixture(authored);
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            ...page("src/Later.tsx", "later", "Later"),
            placement: {
              ...page("src/Later.tsx", "later").placement,
              parent: { kind: "route", path: "src/app.tsx", fullPath: "/x" },
            },
          },
        ] as never,
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      expect(result.fills[0]).toMatchObject({ link: "added" });
      expect(
        result.files
          .filter((file) => authored.find((row) => row.path === file.path)?.source !== file.source)
          .map((file) => file.path)
          .sort(),
      ).toEqual(["src/Later.tsx", "src/app-shell.tsx", "src/app.tsx"]);
      expect(result.files.find((file) => file.path === "src/app.tsx")!.source).toMatch(
        /\{ path: "\/x", component: Section, children: \[\{ path: "later", component: \w+/u,
      );
      const after = fixture(result.files.map(({ path, source }) => ({ path, source })));
      try {
        const catalog = await after.filler.catalog({ kind: "project", snapshot });
        if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
        const listed = catalog.instances({ kind: "list" });
        if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
        const shell = listed.instances.find((row) => row.item === "library:AppShell")!;
        expect(shell.status.integrity).toBe("clean");
        const read = catalog.instances({ kind: "read", id: shell.id });
        if (read.kind !== "read") throw new Error(JSON.stringify(read));
        expect(
          (read.instance.record.fills.navigation as { fills: { items: unknown } }).fills.items,
        ).toEqual({
          kind: "literal",
          value: [
            { label: "Home", href: "/" },
            { label: "Tasks", href: "/tasks" },
            { label: "All tasks", href: "/tasks/all" },
            { label: "Later", href: "/x/later" },
          ],
        });
      } finally {
        await after.filler.close();
      }
    } finally {
      await filler.close();
    }
  }, 120_000);

  describe("under file pages", () => {
    const routing = { directory: "src/routes", pages: "files" } as const;
    const router = {
      path: "src/router.ts",
      source:
        'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
        'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
    };
    const home = {
      path: "src/routes/index.tsx",
      source: "export default function Home() { return <main>BLANK</main>; }\n",
    };
    const app = (body: string) => ({
      path: "src/app.tsx",
      source: `import { A } from "@solidjs/router";\nimport { Router } from "./router";\nexport default function App() { return <Router>{(props) => ${body}}</Router>; }\n`,
    });
    const filePage = (path: string, routePath: string, title?: string) => ({
      ...page(path, routePath, title),
      placement: { kind: "route" as const, path, routePath },
    });
    async function placedFiles(authored: readonly { path: string; source: string }[]) {
      const { filler } = fixture([...authored], { routing });
      try {
        const result = await filler.applySet({
          kind: "project",
          snapshot,
          fills: [
            filePage("src/routes/tasks/index.tsx", "/tasks"),
            filePage("src/routes/tasks/all/index.tsx", "/tasks/all", "All tasks"),
          ] as never,
        });
        if (result.kind !== "applied") throw new Error(JSON.stringify(result));
        return {
          result,
          source: (path: string) => result.files.find((file) => file.path === path)?.source,
        };
      } finally {
        await filler.close();
      }
    }

    it("links the page files from a hand-written navigation in app.tsx, reading link: added", async () => {
      const { result, source } = await placedFiles([
        router,
        home,
        tasks,
        app('<><nav><A href="/">Home</A><A href="/about">About</A></nav>{props.children}</>'),
      ]);
      expect(source("src/app.tsx")).toMatch(
        /<A href="\/about">About<\/A>\s*<A href="\/tasks">\s*Tasks\s*<\/A>\s*<A href="\/tasks\/all">\s*All tasks\s*<\/A>\s*<\/nav>/u,
      );
      expect(result.fills.map((row) => (row as { link?: string }).link)).toEqual([
        "added",
        "added",
      ]);
    }, 120_000);

    it("wraps the Router's render prop in a new AppShell when no navigation exists", async () => {
      const { result, source } = await placedFiles([router, home, tasks, app("props.children")]);
      expect(source("src/app.tsx")).toContain('import { AppShell } from "./components/app-shell";');
      expect(source("src/app.tsx")).toMatch(
        /\{\(props\) => <AppShell>\s*\{props\.children\}\s*<\/AppShell>\}/u,
      );
      const shell = source("src/components/app-shell.tsx")!;
      expect(shell).toContain("export function AppShell");
      for (const href of ["/", "/tasks", "/tasks/all"]) expect(shell).toContain(`href: "${href}"`);
      expect(result.fills.map((row) => (row as { link?: string }).link)).toEqual([
        "added",
        "added",
      ]);
    }, 120_000);

    // The starters' entry: a page failure replaces the page inside the shell, not the shell's nav.
    it("wraps the starter's Errored render prop body in the AppShell, the nav outside the Errored", async () => {
      const errored = {
        path: "src/app.tsx",
        source:
          'import { ErrorState } from "karst/catalog";\nimport { Errored } from "solid-js";\nimport { Router } from "./router";\n' +
          "export default function App() {\n  return (\n    <Router>\n      {(props) => (\n" +
          "        <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>\n" +
          "          {props.children}\n        </Errored>\n      )}\n    </Router>\n  );\n}\n",
      };
      const { result, source } = await placedFiles([router, home, tasks, errored]);
      expect(source("src/app.tsx")).toMatch(
        /\{\(props\) => <AppShell>\s*<Errored fallback=\{\(error, reset\) => <ErrorState error=\{error\(\)\} onRetry=\{reset\} \/>\}>\s*\{props\.children\}\s*<\/Errored>\s*<\/AppShell>\}/u,
      );
      const shell = source("src/components/app-shell.tsx")!;
      for (const href of ["/", "/tasks", "/tasks/all"]) expect(shell).toContain(`href: "${href}"`);
      expect(result.fills.map((row) => (row as { link?: string }).link)).toEqual([
        "added",
        "added",
      ]);
    }, 120_000);

    it("reads link: absent when two navigations could hold the links", async () => {
      const { result, source } = await placedFiles([
        router,
        home,
        tasks,
        app(
          '<><nav><A href="/">Home</A><A href="/about">About</A></nav>{props.children}<footer><A href="/">Home</A><A href="/about">About</A></footer></>',
        ),
      ]);
      expect(source("src/app.tsx")).not.toContain('href="/tasks"');
      expect(source("src/components/app-shell.tsx")).toBeUndefined();
      expect(result.fills.map((row) => (row as { link?: string }).link)).toEqual([
        "absent",
        "absent",
      ]);
    }, 120_000);
  });

  it("reports the pages unlinked and changes no navigation when two navigations could hold the links", async () => {
    const authored = [
      routed(
        `${LINKS}\nexport function Footer() { return <footer><A href="/">Home</A><A href="/about">About</A></footer>; }`,
      ),
      tasks,
    ];
    const { result, touched } = await placed(authored);
    expect(touched).toEqual(["src/app.tsx"]);
    expect(result.files.find((file) => file.path === "src/app.tsx")!.source).not.toContain(
      '<A href="/tasks"',
    );
    expect(result.fills.map((row) => (row as { link?: string }).link)).toEqual([
      "absent",
      "absent",
    ]);
    // A batch create (application_write, recipe expansion) names them on its entry.
    const { filler } = fixture([...authored]);
    try {
      const applied = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: { entries: TWO.map((fill) => ({ kind: "instance.create", ...fill })) as never },
      });
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries.map((row) => row.unlinked)).toEqual([["/tasks"], ["/tasks/all"]]);
      expect(applied.entries.map((row) => row.unlinkedReason)).toEqual([
        { "/tasks": { kind: "several", modules: ["src/app.tsx"] } },
        { "/tasks/all": { kind: "several", modules: ["src/app.tsx"] } },
      ]);
    } finally {
      await filler.close();
    }
  }, 120_000);

  it("names each unlinked page's own reason: a layout menu the host cannot reprint or read, and the ambiguous navigation", async () => {
    // The /admin layout's menu module ends its items with a comment the printer cannot place, and
    // the /ops layout renders two menus, so neither menu takes a link; a top-level page goes to the
    // hand-written navigation, which has text between its links.
    const shell = {
      path: "src/shell.tsx",
      source:
        'import type { JSX } from "@solidjs/web";\nimport { AppNav } from "karst/catalog";\n\n' +
        "export function Shell(props: { readonly children?: JSX.Element }) {\n" +
        '  return <div><AppNav items={[{ label: "Admin", href: "/admin" },\n  // more\n  ]} />{props.children}</div>;\n}\n',
    };
    const ops = {
      path: "src/ops-shell.tsx",
      source:
        'import type { JSX } from "@solidjs/web";\nimport { AppNav } from "karst/catalog";\n\n' +
        "export function OpsShell(props: { readonly children?: JSX.Element }) {\n" +
        '  return <div><AppNav items={[{ label: "Ops", href: "/ops" }]} /><AppNav items={[{ label: "Home", href: "/" }]} />{props.children}</div>;\n}\n',
    };
    const app = {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\nimport { Shell } from "./shell";\nimport { OpsShell } from "./ops-shell";\n\n' +
        "export function Home() {\n  return <main>Home</main>;\n}\n\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/admin", component: Shell, children: [{ path: "/", component: Home }] }, { path: "/ops", component: OpsShell, children: [{ path: "/", component: Home }] }] });\n' +
        "export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n",
    };
    const nav = {
      path: "src/nav.tsx",
      source:
        'import { A } from "@solidjs/router";\n' +
        'export function Nav() { return <nav><A href="/">Home</A> | <A href="/admin">Admin</A></nav>; }\n',
    };
    const { filler } = fixture([app, nav, shell, ops, tasks]);
    try {
      const nested = page("src/AdminTasks.tsx", "tasks");
      const opsPage = page("src/OpsTasks.tsx", "tasks");
      const applied = await filler.applyBatch({
        kind: "project",
        snapshot,
        batch: {
          entries: [
            {
              kind: "instance.create",
              ...nested,
              placement: {
                ...nested.placement,
                parent: { kind: "route", path: app.path, fullPath: "/admin", occurrence: [1] },
              },
            },
            { kind: "instance.create", ...page("src/TaskList.tsx", "/tasks") },
            {
              kind: "instance.create",
              ...opsPage,
              placement: {
                ...opsPage.placement,
                parent: { kind: "route", path: app.path, fullPath: "/ops", occurrence: [2] },
              },
            },
          ] as never,
        },
      });
      if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
      expect(applied.entries.map((row) => [row.unlinked, row.unlinkedReason])).toEqual([
        [["/admin/tasks"], { "/admin/tasks": { kind: "menu", modules: [shell.path] } }],
        [["/tasks"], { "/tasks": { kind: "text", modules: [nav.path] } }],
        [["/ops/tasks"], { "/ops/tasks": { kind: "menu", modules: [ops.path] } }],
      ]);
    } finally {
      await filler.close();
    }
  }, 120_000);
});
