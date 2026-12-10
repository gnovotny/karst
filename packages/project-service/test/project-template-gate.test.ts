import type { AuthoringConfirmationV3 } from "@karst/authoring-surface/authoring-results-v3";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { readFile, rm, writeFile } from "node:fs/promises";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { projectSessionReadinessV1 } from "../src/project-readiness.js";
import { validateProjectRoot } from "../src/project-root.js";
import { join } from "node:path";
import { nodeAcceptedHistoryDatabase } from "@karst/os/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as nfProject from "@karst/nf-transform/project";
import { prepareTemplate } from "@karst/nf-transform";
import {
  libraryTemplateRecordV1,
  normalizeLibraryTemplateModuleV1,
} from "../src/library-templates.js";
import * as projectSourceTargets from "../src/project-source-target.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  acceptedServerArtifactPieceSource,
  decodeAcceptedServerArtifact,
} from "@karst/app-host/publication";
import {
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
} from "@karst/authoring/program-admission";
import {
  declarationLocalNames,
  isCanonicalProjectModulePath,
  moduleStatements,
  instanceMetadataV1,
  withInstanceMetadataV1,
  NO_CATALOG_RECORDS_V1,
  catalogRecordDigestsInTextV1,
} from "@karst/nf-core";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import * as templateFills from "../src/program-template-fill.js";
import { LIBRARY_BLUEPRINT_RECORDS, type LibraryBlueprintRecordV1 } from "../src/blueprints.gen.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  type SourceTargetSnapshotV1,
} from "../src/source-target-authoring.js";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import {
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
} from "./project-dependencies-fixture.js";
import { installTypedCatalogDeclarations } from "./typed-catalog-fixture.js";
import { readStarter, starterOpeningText } from "@karst/catalog/starters";
import { CHECKOUT_STARTERS } from "./checkout-starters.js";
const LIST_FILLS = {
  collection: { kind: "literal", value: "task" },
  titleField: { kind: "field-path", path: ["title"] },
  detailField: { kind: "field-path", path: ["title"] },
  sortDescending: { kind: "literal", value: false },
  presentation: { kind: "literal", value: "table" },
} as const;
/** A test-only schema blueprint: a list page over a collection part fed by `collection` and `fields`. */
const NOTEBOOK: LibraryBlueprintRecordV1 = {
  name: "Notebook",
  description: "A collection and its list page.",
  targets: ["project"],
  version: `v:${"4".repeat(32)}`,
  params: {
    collection: { kind: "collection" },
    fields: { kind: "fields" },
    titleField: { kind: "field", of: "collection" },
  },
  parts: {
    main: {
      template: "CollectionPage",
      fills: {
        collection: { kind: "literal", param: "collection" },
        list: {
          kind: "child-template",
          key: "c:nblist",
          template: "RecordList",
          fills: {
            titleField: { kind: "field-path", param: "titleField" },
            detailField: { kind: "field-path", param: "titleField" },
            presentation: { kind: "literal", value: "table" },
            sortDescending: { kind: "literal", value: false },
          },
        },
      },
    },
    store: {
      template: "Collection",
      fills: {
        name: { kind: "literal", param: "collection" },
        fields: { kind: "literal", param: "fields" },
      },
    },
  },
};

/**
 * The empty starter as an explicit-table project: no `routing`, its home page routed at `/` by a
 * `createRouter` table in the entry, whose route operations page fills edit.
 */
async function openExplicitTable(fixture: HistorySourcedFixture): Promise<void> {
  const empty = readStarter("empty", CHECKOUT_STARTERS);
  const css = empty.files.find((file) => file.path === "src/app.css")!;
  const app = `import "./app.css";
import { createRouter } from "@solidjs/router";

function Home() {
  return <main class="grid min-h-screen place-items-center text-8xl font-bold">BLANK</main>;
}

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;
  await writeFile(
    join(fixture.root, ".karst", "opening.json"),
    starterOpeningText({
      ...empty,
      routing: null,
      files: [css, { path: "src/app.tsx", content: app }],
    }),
  );
  const configuration = join(fixture.root, "karst.config.json");
  const { routing: _routing, ...rest } = JSON.parse(await readFile(configuration, "utf8"));
  await writeFile(configuration, JSON.stringify(rest));
  fixture.project = await validateProjectRoot(fixture.root, nodeProjectRootFileSystem);
}

it("admits and executes an inline server IIFE in a project JSX handler, then gates project template source", async () => {
  // An ES module server: the case imports the inline server function's emitted module.
  const fixture = await historySourcedFixture({
    opening: true,
    defaultExecutor: { client: "interpreter", server: "esm" },
  });
  await openExplicitTable(fixture);
  await installTestBuiltCatalog(fixture.root);
  const catalog = await installTypedCatalogDeclarations(fixture.root);
  fixture.installed = await installTestDependencies(fixture.root, catalog.edges, {
    declarationPackages: catalog.packages,
  });
  const runtimeAdapters = vi.spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1");
  // Every project filler, the runtime's included, also serves the test-only Notebook blueprint.
  const createFiller = templateFills.createProjectTemplateFillerV1;
  const fillers = vi
    .spyOn(templateFills, "createProjectTemplateFillerV1")
    .mockImplementation((ports) =>
      createFiller({
        ...ports,
        templates: { ...ports.templates, blueprints: [...LIBRARY_BLUEPRINT_RECORDS, NOTEBOOK] },
      }),
    );
  const started = await startHistorySourcedRuntime(fixture);
  const sourceNormalization = vi.spyOn(nfProject, "normalizeProjectModulesForColdDerivation");
  let serviceClosed = false;
  let releasedUpdatePreparations = 0;
  // The working draft's backing, kept across the restart as a durable backing is.
  const backing = createMemorySourceTargetAuthoringBackingV1();
  /** Every instance and assembly reads with its record, integrity clean; their names and ids. */
  const readsClean = async (
    coordinator: ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>,
  ) => {
    const listed = (await coordinator.instances("templates", { kind: "list" })).result;
    const assemblies = (await coordinator.instances("templates", { kind: "assembly-list" })).result;
    if (listed.kind !== "listed" || assemblies.kind !== "assemblies")
      throw new Error(JSON.stringify({ listed, assemblies }));
    for (const row of listed.instances) {
      const read = (await coordinator.instances("templates", { kind: "read", id: row.id })).result;
      expect(read, row.name).toMatchObject({
        kind: "read",
        instance: { status: { integrity: "clean" } },
      });
    }
    for (const row of assemblies.assemblies) {
      const read = (await coordinator.instances("templates", { kind: "assembly-read", id: row.id }))
        .result;
      expect(read, row.id).toMatchObject({ kind: "assembly", assembly: { integrity: "clean" } });
    }
    return {
      instances: listed.instances.map((row) => row.name).sort(),
      assemblies: assemblies.assemblies.map((row) => row.id).sort(),
    };
  };
  let upgradedFrom: Awaited<ReturnType<typeof readsClean>> | undefined;
  let contextBefore: string | undefined;
  let pendingUpgrade:
    | {
        readonly id: string;
        readonly version: string;
        readonly source: SourceTargetSnapshotV1["files"];
      }
    | undefined;
  try {
    await waitForServed(started.runtime, 0);
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected project source owner");
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const filler = templateFills.createProjectTemplateFillerV1({
        templates: {
          library: libraryTemplateRecords(),
          serving: createProjectCatalogServing().servingProjection,
          catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        },
        history: session.acceptedHistory,
        currentSnapshot: () => session.acceptedSnapshot(),
        acceptedNormProject: (snapshot) =>
          readProjectAcceptedNormV1(
            { host: final.host, derivationContext: final.derivationContext },
            snapshot,
          ),
        normalize: (files) =>
          normalizeProjectSourcesForDerive(
            files.filter((file) => isCanonicalProjectModulePath(file.path)),
            {
              catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
              authorImportableMembership: acceptedSourceAuthorImportableMembership(),
              nodeBuiltinImports: "admitted",
            },
          ),
      });
      try {
        const adapter = createProjectSourceTargetAdapterV1({
          entryModule: "src/app.tsx",
          host: final.host,
          history: session.acceptedHistory,
          derivationContext: final.derivationContext,
          deliver: async () => {},
          templates: filler,
        });
        expect(() =>
          final.host.authoring.configureOperations!({
            execute: async () => ({ kind: "refused", diagnostics: [] }),
          }),
        ).toThrow("already installed");
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter: {
            ...adapter,
            async save(plan) {
              if (
                plan !== null &&
                typeof plan === "object" &&
                !Array.isArray(plan) &&
                Object.hasOwn(plan, "instanceUpdate")
              ) {
                releasedUpdatePreparations += 1;
                await adapter.releasePrepared(plan);
              }
              return adapter.save(plan);
            },
          },
          backing,
        });
        const saved = await coordinator.mutate({
          invocationId: `ati1_b3:${"1".repeat(32)}`,
          attachmentKey: "templates",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "src/app.tsx",
                replacements: [
                  {
                    oldText: (await adapter.snapshot()).files.find(
                      (file) => file.path === "src/app.tsx",
                    )!.source,
                    newText: `// project stylesheet
import "./app.css";
import { createRouter } from "@solidjs/router";
// project landing
export function Home() {
  const caption = /* inline caption */ "Save";
  return <main>{/* project content */}<button onClick={() => (async (value: string) => {
    "use server";
    return "saved:" + value;
  })("project")}>Save</button></main>;
}
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
                  },
                ],
              },
            ],
          },
        });
        expect(saved.status, JSON.stringify(saved)).toBe("saved");
        const accepted = await session.acceptedHistory.loadAcceptedRevision(
          session.acceptedSnapshot().accepted,
        );
        if (accepted.kind !== "loaded") throw new Error("No durable project source");
        const server = accepted.material.sidecars.find(
          (row) =>
            row.kind === "artifact" &&
            row.id === accepted.material.deliveryIntent?.serverArtifactId,
        );
        if (server === undefined || server.kind !== "artifact")
          throw new Error("No admitted server artifact");
        const artifact = decodeAcceptedServerArtifact(
          server.bytes,
          acceptedServerArtifactPieceSource(
            accepted.material.sidecars.filter((row) => row.kind === "artifact"),
          ),
        );
        const route = artifact.routes.find(
          (row) => row.handler.kind === "module" && row.handler.export.startsWith("_$server_"),
        );
        expect(route).toBeDefined();
        if (route?.handler.kind !== "module") throw new Error("No inline server module route");
        const moduleSource = artifact.serverModules?.[route.handler.module];
        if (moduleSource === undefined) throw new Error("No inline server module bytes");
        const emitted = await import(`data:text/javascript,${encodeURIComponent(moduleSource)}`);
        expect(await emitted[route.handler.export]("project")).toBe("saved:project");
        const observed = await adapter.snapshot();
        const fill = await coordinator.mutate({
          invocationId: `ati1_b3:${"2".repeat(32)}`,
          attachmentKey: "templates",
          basis: observed.basis,
          operation: "fill-template",
          templateFill: {
            template: { library: "Tasks" },
            fills: {},
            placement: { kind: "new-module", path: "src/Tasks.ts" },
          },
        });
        expect(fill.status, JSON.stringify(fill)).toBe("saved");
        expect(fill.modules).toMatchObject([{ path: "src/Tasks.ts", change: "created" }]);
        expect(session.acceptedSnapshot().head.seq).toBe(2);
        const filledSource = (await adapter.snapshot()).files.find(
          (file) => file.path === "src/Tasks.ts",
        )!.source;
        expect(filledSource).toContain('collection("task"');
        expect(filledSource).not.toMatch(/hole|optionalMember/);
        const badge = await coordinator.mutate({
          invocationId: `ati1_b3:${"b".repeat(32)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "BadgeElement" },
            fills: { round: { kind: "literal", value: false } },
            name: "NewBadge",
            placement: { kind: "new-module", path: "src/NewBadge.tsx" },
          },
        });
        expect(badge.status, JSON.stringify(badge)).toBe("saved");
        expect(badge.template?.skippedChecks?.normalization).toContain("src/NewBadge.tsx");
        const secondBadge = await coordinator.mutate({
          invocationId: `ati1_b3:${"f".repeat(32)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "BadgeElement" },
            fills: { round: { kind: "literal", value: false } },
            name: "NewBadge2",
            placement: { kind: "new-module", path: "src/NewBadge2.tsx" },
          },
        });
        expect(secondBadge.status, JSON.stringify(secondBadge)).toBe("saved");
        expect(secondBadge.template?.skippedChecks?.moduleTypeChecks).toEqual([
          "src/NewBadge2.tsx",
        ]);
        const standalone = await coordinator.mutate({
          invocationId: `ati1_b3:${"4".repeat(32)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "RecordList" },
            fills: LIST_FILLS,
            name: "TaskStandalone",
            placement: { kind: "new-module", path: "src/TaskStandalone.tsx" },
          },
        });
        expect(standalone.status, JSON.stringify(standalone)).toBe("saved");
        expect(standalone.template?.skippedChecks?.normalization).toContain(
          "src/TaskStandalone.tsx",
        );
        sourceNormalization.mockClear();
        const inline = await coordinator.mutate({
          invocationId: `ati1_b3:${"5".repeat(32)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "RecordList" },
            fills: LIST_FILLS,
            name: "TaskInline",
            placement: {
              kind: "jsx",
              parent: { kind: "component", path: "src/app.tsx", name: "Home" },
              placement: { kind: "last" },
            },
          },
        });
        expect(inline.status, JSON.stringify(inline)).toBe("saved");
        // The gate-saved result reports how the fill wrote each module: comments stand beside the
        // changed element, so App was printed whole; the instance is a created module beside it.
        expect(inline.modules).toMatchObject([
          { path: "src/app.tsx", change: "reprinted", reason: "guard:comment" },
          { path: "src/components/task-inline.tsx", change: "created" },
        ]);
        expect(inline.template?.skippedChecks?.normalization).toContain("src/app.tsx");
        // The created instance module, like a new-module fill, skips its own type check.
        expect(inline.template?.skippedChecks?.moduleTypeChecks).toEqual([
          "src/components/task-inline.tsx",
        ]);
        expect(
          sourceNormalization.mock.calls.some(([files]) =>
            files.some((file) => file.path === "src/app.tsx"),
          ),
        ).toBe(false);
        // A record page whose child is filled inside an attribute of RecordDetailView (sections)
        // still lists its module as skipping its own type check.
        const detailPage = await coordinator.mutate({
          invocationId: `ati1_b3:${"d5".repeat(16)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "RecordPage" },
            fills: {
              collection: { kind: "literal", value: "task" },
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: {
                  id: { kind: "scope-binding", name: "id" },
                  sections: {
                    kind: "child-list",
                    items: [
                      {
                        template: { library: "InlineEditField" },
                        fills: {
                          id: { kind: "scope-binding", name: "id" },
                          record: { kind: "scope-binding", name: "record" },
                          field: { kind: "field-path", path: ["title"] },
                        },
                      },
                    ],
                  },
                },
              },
            },
            name: "TaskDetailPage",
            placement: {
              kind: "route",
              path: "src/TaskDetailPage.tsx",
              routePath: "/task-detail/:id",
            },
          },
        });
        expect(detailPage.status, JSON.stringify(detailPage)).toBe("saved");
        const detailSource = (await adapter.snapshot()).files.find(
          (file) => file.path === "src/TaskDetailPage.tsx",
        )!.source;
        expect(detailSource).toMatch(/sections=\{\s*<>\s*<InlineField/u);
        expect(detailPage.template?.skippedChecks?.moduleTypeChecks).toEqual([
          "src/TaskDetailPage.tsx",
        ]);
        const instanceRows = await coordinator.instances("templates", { kind: "list" });
        if (instanceRows.result.kind !== "listed") throw new Error("No ordinary instance list");
        const listInstance = instanceRows.result.instances.find((row) => row.name === "TaskInline");
        if (listInstance === undefined) throw new Error("No ordinary RecordList instance");
        sourceNormalization.mockClear();
        // Literal keys start in a different order from canonical retention; recovery must still
        // reproduce the exact admission assessment after abandoning the live preparation.
        const columnUpdate = await coordinator.mutate({
          invocationId: `ati1_b3:${"81".repeat(16)}`,
          attachmentKey: "templates",
          operation: "catalog-instance-update",
          instanceId: listInstance.id,
          catalogChanges: {
            fills: {
              columns: { kind: "literal", value: [{ key: "title", header: "Task title" }] },
            },
          },
        });
        expect(columnUpdate.status, JSON.stringify(columnUpdate)).toBe("saved");
        // The update rewrites only the instance's own module.
        expect(columnUpdate.modules).toMatchObject([{ path: "src/components/task-inline.tsx" }]);
        expect(releasedUpdatePreparations).toBe(1);
        expect(
          sourceNormalization.mock.calls.some(([files]) =>
            files.some((file) => file.path === "src/app.tsx"),
          ),
        ).toBe(false);
        const updatedInstance = await coordinator.instances("templates", {
          kind: "read",
          id: listInstance.id,
        });
        expect(updatedInstance.result).toMatchObject({
          kind: "read",
          instance: { root: { name: "TaskInline" }, status: { integrity: "clean" } },
        });
        const liveTemplateSource = `import { createSignal } from "solid-js";
import { hole } from "karst/templates";
export function LiveTemplate() {
  const [count, setCount] = createSignal<number>(0);
  return <button onClick={() => setCount(count() + 1)}>{count()}{hole<string>("label")}</button>;
}
`;
        const liveTemplate = await coordinator.mutate({
          invocationId: `ati1_b3:${"83".repeat(16)}`,
          attachmentKey: "templates",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [{ kind: "write", path: "src/LiveTemplate.tsx", source: liveTemplateSource }],
          },
        });
        expect(liveTemplate.status, JSON.stringify(liveTemplate)).toBe("saved");
        const liveCreated = await coordinator.mutate({
          invocationId: `ati1_b3:${"84".repeat(16)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { project: { path: "src/LiveTemplate.tsx", export: "LiveTemplate" } },
            name: "LivePanel",
            fills: { label: { kind: "literal", value: "Live" } },
            placement: { kind: "new-module", path: "src/LivePanel.tsx" },
          },
        });
        expect(liveCreated.status, JSON.stringify(liveCreated)).toBe("saved");
        const liveRows = await coordinator.instances("templates", { kind: "list" });
        if (liveRows.result.kind !== "listed") throw new Error("No live instance list");
        const liveInstance = liveRows.result.instances.find((row) => row.name === "LivePanel");
        if (liveInstance === undefined) throw new Error("No live project-template instance");
        const beforeUpgradeSource = (await adapter.snapshot()).files;
        const changedTemplate = await coordinator.mutate({
          invocationId: `ati1_b3:${"85".repeat(16)}`,
          attachmentKey: "templates",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "src/LiveTemplate.tsx",
                replacements: [
                  {
                    oldText: 'hole<string>("label")',
                    newText: 'hole<string>("label", { required: false })',
                  },
                ],
              },
            ],
          },
        });
        expect(changedTemplate.status, JSON.stringify(changedTemplate)).toBe("saved");
        const unavailableInstance = await coordinator.instances("templates", {
          kind: "read",
          id: liveInstance.id,
        });
        if (unavailableInstance.result.kind !== "read")
          throw new Error("No pinned project-template instance");
        pendingUpgrade = {
          id: liveInstance.id,
          version: unavailableInstance.result.instance.record.version,
          source: beforeUpgradeSource,
        };

        // Blueprints: RecordPages creates both routes in one revision, the
        // record page at its requested module and path; a positional JSX placement is not stored.
        const readInstance = async (name: string) => {
          const rows = await coordinator.instances("templates", { kind: "list" });
          const row =
            rows.result.kind === "listed"
              ? rows.result.instances.find((instance) => instance.name === name)
              : undefined;
          if (row === undefined) throw new Error(`No ${name} instance`);
          const read = (await coordinator.instances("templates", { kind: "read", id: row.id }))
            .result;
          if (read.kind !== "read") throw new Error(`No ${name} record`);
          expect(read.instance.status.integrity).toBe("clean");
          return read.instance.record;
        };
        /**
         * A created assembly and its part rows, as an assembly create's result or a create set's
         * entry reports them; no part stands for it.
         */
        const assemblyOutcome = (outcome: object | undefined) => {
          const { assembly, parts } = (outcome ?? {}) as Pick<
            SourceTargetResultV1,
            "assembly" | "parts"
          >;
          if (assembly === undefined || parts === undefined || !("path" in assembly))
            throw new Error(`No assembly outcome: ${JSON.stringify(outcome)}`);
          const created = (part: string) => {
            const row = parts.find((candidate) => candidate.part === part);
            if (row === undefined || !("instance" in row))
              throw new Error(`No created part ${part}`);
            return row;
          };
          return { assembly, parts, created };
        };
        const readAssembly = async (id: string) => {
          const read = (await coordinator.instances("templates", { kind: "assembly-read", id }))
            .result;
          if (read.kind !== "assembly") throw new Error(`No assembly ${id}`);
          expect(read.assembly.integrity).toBe("clean");
          return read.assembly;
        };
        const beforePages = session.acceptedSnapshot().head.seq;
        const pages = await coordinator.mutate({
          invocationId: `ati1_b3:${"89".repeat(16)}`,
          attachmentKey: "templates",
          operation: "catalog-instance-create-set",
          templateFills: [
            {
              blueprint: "RecordPages",
              params: { collection: "task", titleField: "title", detailField: "title" },
              placements: {
                record: {
                  kind: "route",
                  path: "src/TaskRecord.tsx",
                  routePath: "/task-records/:id",
                },
              },
            },
          ],
        });
        expect(pages.status, JSON.stringify(pages)).toBe("saved");
        // The covered list page module skips its own type check, its `<Title>` import included.
        expect(pages.templates![0]!.skippedChecks?.moduleTypeChecks).toContain(
          "src/task-collection-page.tsx",
        );
        expect(session.acceptedSnapshot().head.seq).toBe(beforePages + 1);
        const pageFiles = (await adapter.snapshot()).files;
        expect(pageFiles.find((file) => file.path === "src/app.tsx")!.source).toMatch(
          /path: "\/task",[\s\S]*path: "\/task-records\/:id"/u,
        );
        expect(pageFiles.map((file) => file.path)).toEqual(
          expect.arrayContaining(["src/task-collection-page.tsx", "src/TaskRecord.tsx"]),
        );
        const pagesCreated = assemblyOutcome(pages.templates![0]);
        const pagesAssembly = pagesCreated.assembly.id;
        const pagesMain = await readInstance(pagesCreated.created("main").name);
        const pagesRecord = await readInstance("TaskRecordPage");
        // The record lives in the assembly's own module; each part carries only its backlink.
        expect(pageFiles.map((file) => file.path)).toContain(pagesCreated.assembly.path);
        expect(await readAssembly(pagesAssembly)).toMatchObject({
          id: pagesAssembly,
          path: pagesCreated.assembly.path,
          blueprint: { name: "RecordPages" },
          parts: {
            main: {
              state: "present",
              instance: pagesMain.id,
              placement: { kind: "route", path: "src/task-collection-page.tsx" },
            },
            record: {
              state: "present",
              instance: pagesRecord.id,
              placement: {
                kind: "route",
                path: "src/TaskRecord.tsx",
                routePath: "/task-records/:id",
              },
            },
          },
        });
        expect(pagesMain.assembly).toEqual({ id: pagesAssembly, part: "main" });
        expect(pagesRecord.assembly).toEqual({ id: pagesAssembly, part: "record" });

        // Assembly updates: withRecordPage off removes the record page's route,
        // members and module in one revision (its :id route has no menu link); on recreates them with the
        // same instance and child keys, at a supplied placement or else the stored one. Off and on repeat.
        const groupUpdate = (
          digits: string,
          catalogChanges: NonNullable<Parameters<typeof coordinator.mutate>[0]["catalogChanges"]>,
        ) =>
          coordinator.mutate({
            invocationId: `ati1_b3:${digits.repeat(16)}`,
            attachmentKey: "templates",
            operation: "catalog-assembly-update",
            assemblyId: pagesAssembly,
            catalogChanges,
          });
        const pagesGroup = () => readAssembly(pagesAssembly);
        const detailKey = (record: typeof pagesRecord) =>
          (record.fills.detail as { readonly key: string }).key;
        const recordPlacement = {
          kind: "route" as const,
          path: "src/TaskRecord.tsx",
          routePath: "/task-records/:id",
        };
        const toggle = async (
          digits: string,
          on: boolean,
          placements?: NonNullable<
            NonNullable<Parameters<typeof coordinator.mutate>[0]["catalogChanges"]>["placements"]
          >,
        ) => {
          const before = session.acceptedSnapshot().head.seq;
          const result = await groupUpdate(digits, {
            params: { withRecordPage: on },
            ...(placements === undefined ? {} : { placements }),
          });
          expect(result.status, JSON.stringify(result)).toBe("saved");
          expect(session.acceptedSnapshot().head.seq).toBe(before + 1);
          const files = (await adapter.snapshot()).files;
          const app = files.find((file) => file.path === "src/app.tsx")!.source;
          expect(app).toContain('path: "/task"');
          if (on) {
            expect(app).toContain('path: "/task-records/:id"');
            const record = await readInstance("TaskRecordPage");
            expect(record.id).toBe(pagesRecord.id);
            expect(detailKey(record)).toBe(detailKey(pagesRecord));
            expect(record.assembly).toEqual(pagesRecord.assembly);
          } else {
            expect(app).not.toContain("/task-records/:id");
            expect(app).not.toContain("TaskRecordPage");
            expect(files.some((file) => file.path === recordPlacement.path)).toBe(false);
            expect((await pagesGroup()).parts.record!.state).toBe("off");
          }
          expect(files.some((file) => file.path === recordPlacement.path)).toBe(on);
          return app;
        };
        // No navigation linked the pages, so their create placed an AppShell layout over the routes.
        // A record page placed under that layout stores its parent route; a supplied placement replaces it.
        const listedShell = (await coordinator.instances("templates", { kind: "list" })).result;
        if (listedShell.kind !== "listed") throw new Error(JSON.stringify(listedShell));
        const shells = listedShell.instances.filter((row) => row.item === "library:AppShell");
        expect(shells).toHaveLength(1);
        // Untitled: its AppNav shows the app's name.
        expect(pageFiles.find((file) => file.path === "src/app-shell.tsx")!.source).not.toMatch(
          /\btitle=/u,
        );
        const shellName = shells[0]!.name;
        await toggle("9d", false);
        const shelled = await adapter.snapshot();
        const layout = createSourceFactsV1({
          roster: shelled.roster,
          norm: shelled.norm,
        }).routes.find((route) => route.componentName === shellName)!.address;
        await toggle("9e", true, { record: { ...recordPlacement, parent: layout } });
        expect(await pagesGroup()).toMatchObject({
          parts: {
            record: {
              state: "present",
              placement: {
                ...recordPlacement,
                parent: { kind: "route", path: layout.path, fullPath: layout.fullPath },
              },
            },
          },
        });
        await toggle("9f", false);
        await toggle("a2", true, { record: recordPlacement });
        // A page module that keeps other code stays when its part goes off, and the part is declared in it
        // again at its stored placement.
        const pageModule = (await adapter.snapshot()).files.find(
          (file) => file.path === recordPlacement.path,
        )!.source;
        const keep = await coordinator.mutate({
          invocationId: `ati1_b3:${"a3".repeat(16)}`,
          attachmentKey: "templates",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: recordPlacement.path,
                replacements: [
                  {
                    oldText: pageModule,
                    newText: `${pageModule}export function keep() { return 1; }\n`,
                  },
                ],
              },
            ],
          },
        });
        expect(keep.status, JSON.stringify(keep)).toBe("saved");
        expect(await groupUpdate("a4", { params: { withRecordPage: false } })).toMatchObject({
          status: "saved",
          assembly: { id: pagesAssembly },
        });
        const kept = (await adapter.snapshot()).files.find(
          (file) => file.path === recordPlacement.path,
        )!.source;
        expect(kept).toContain("function keep()");
        expect(kept).not.toContain("TaskRecordPage");
        expect(await groupUpdate("a6", { params: { withRecordPage: true } })).toMatchObject({
          status: "saved",
        });
        const redeclared = (await adapter.snapshot()).files.find(
          (file) => file.path === recordPlacement.path,
        )!.source;
        expect(redeclared).toContain("function keep()");
        expect(redeclared).toContain("TaskRecordPage");
        const redeclaredRecord = await readInstance("TaskRecordPage");
        expect(redeclaredRecord.id).toBe(pagesRecord.id);
        expect(detailKey(redeclaredRecord)).toBe(detailKey(pagesRecord));
        expect(redeclaredRecord.assembly).toEqual(pagesRecord.assembly);
        expect((await pagesGroup()).parts.record).toMatchObject({
          state: "present",
          placement: recordPlacement,
        });
        expect(
          (await adapter.snapshot()).files.find((file) => file.path === "src/app.tsx")!.source,
        ).toContain('path: "/task-records/:id"');

        // Missing parts: the record page deleted by an ordinary source edit
        // reads missing; recreate walks real accepted history and restores its route, members and
        // instance id in one revision, declared again in its surviving module.
        const deleteBasis = await adapter.snapshot();
        const beforeDelete = (
          await coordinator.instances("templates", { kind: "read", id: pagesRecord.id })
        ).result;
        if (beforeDelete.kind !== "read") throw new Error("No record page part");
        const coldBasis = await normalizeProjectSourcesForDerive(
          deleteBasis.files.filter((file) => isCanonicalProjectModulePath(file.path)),
          {
            catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
          },
        );
        const memberHandles = beforeDelete.instance.members.map((member) => {
          const statements = moduleStatements(
            coldBasis.files.find((file) => file.path === member.path)!.nf,
          );
          const index = statements.findIndex(
            (node) => declarationLocalNames(node)[0] === member.name,
          );
          return {
            kind: "node" as const,
            path: member.path,
            id: statements[index]!.id,
            occurrence: [index],
          };
        });
        const deletion = applyNfOperationsV1({
          catalogRecords: NO_CATALOG_RECORDS_V1,
          files: coldBasis.files,
          operations: [
            {
              kind: "route.remove",
              component: { kind: "component", path: recordPlacement.path, name: "TaskRecordPage" },
            },
            ...memberHandles.map((target) => ({ kind: "declaration.remove" as const, target })),
          ],
        });
        if (deletion.kind !== "applied") throw new Error(JSON.stringify(deletion));
        const handDeleted = await coordinator.mutate({
          invocationId: `ati1_b3:${"a8".repeat(16)}`,
          attachmentKey: "templates",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: deletion.changed.map((file) => ({
              kind: "replace",
              path: file.path,
              replacements: [
                {
                  oldText: deleteBasis.files.find((row) => row.path === file.path)!.source,
                  newText: file.text,
                },
              ],
            })),
          },
        });
        expect(handDeleted.status, JSON.stringify(handDeleted)).toBe("saved");
        expect(
          (await adapter.snapshot()).files.find((file) => file.path === "src/app.tsx")!.source,
        ).not.toContain("TaskRecordPage");
        expect((await pagesGroup()).parts.record!.state).toBe("missing");
        // The missing-part repairs run through an assembly.update repair on the assembly's own id, which
        // application_write routes on a clean draft: skip marks the part skipped in one save, and
        // recreate restores a skipped part.
        const tools = createSourceTargetToolSurfaceV1({
          host: createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) }),
        });
        const tool = async (digits: string, repair: Record<string, unknown>) =>
          (
            (await tools.call(
              "application_write",
              { operations: [{ kind: "assembly.update", id: pagesAssembly, changes: { repair } }] },
              {
                revision: 1,
                transport: "mcp",
                invocationId: `ati1_b3:${digits.repeat(16)}`,
                attachment: { revision: 1, client: "pi", key: "templates" },
              },
            )) as {
              structuredContent: SourceTargetResultV1;
            }
          ).structuredContent;
        const beforeSkip = session.acceptedSnapshot().head.seq;
        expect((await tool("a9", { kind: "skip", part: "record" })).status).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(beforeSkip + 1);
        expect((await pagesGroup()).parts.record!.state).toBe("skipped");
        const beforeRecreate = session.acceptedSnapshot().head.seq;
        const recreateStart = performance.now();
        const recreated = await tool("a7", { kind: "recreate", part: "record" });
        const recreateMs = performance.now() - recreateStart;
        // This records the recreate latency; the Chrome journeys measure it too.
        console.info(
          `[BP-A7] recreate of the RecordPages record page from accepted history: ${recreateMs.toFixed(0)} ms (head seq ${beforeRecreate})`,
        );
        expect(recreated.status, JSON.stringify(recreated)).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(beforeRecreate + 1);
        expect(await readInstance("TaskRecordPage")).toEqual(beforeDelete.instance.record);
        expect((await pagesGroup()).parts.record!.state).toBe("present");
        const recreatedFiles = (await adapter.snapshot()).files;
        expect(recreatedFiles.find((file) => file.path === "src/app.tsx")!.source).toContain(
          'path: "/task-records/:id"',
        );
        expect(recreatedFiles.find((file) => file.path === recordPlacement.path)!.source).toMatch(
          /function keep\(\)[\s\S]*TaskRecordPage|TaskRecordPage[\s\S]*function keep\(\)/u,
        );

        // A MasterDetail part placed by a positional JSX address keeps no stored placement.
        const placedBasis = await adapter.snapshot();
        const appFile = placedBasis.files.find((file) => file.path === "src/app.tsx")!;
        const appMain = placedBasis.roster.rows.find(
          (row) =>
            row.kind === "element" &&
            appFile.source.slice(row.span.start, row.span.start + 5) === "<main",
        );
        if (appMain === undefined) throw new Error("No saved main address");
        const master = await coordinator.mutate({
          invocationId: `ati1_b3:${"8a".repeat(16)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            blueprint: "MasterDetail",
            params: { collection: "task", titleField: "title", detailField: "status" },
            placements: {
              main: {
                kind: "jsx",
                parent: { rosterId: placedBasis.roster.rosterId, ref: appMain.ref },
                placement: { kind: "last" },
              },
            },
          },
        });
        expect(master.status, JSON.stringify(master)).toBe("saved");
        // A single assembly create reports the assembly beside its parts, and no template outcome.
        expect(master.template).toBeUndefined();
        const masterCreated = assemblyOutcome(master);
        const masterMain = await readInstance(masterCreated.created("main").name);
        expect(masterMain.assembly).toEqual({ id: masterCreated.assembly.id, part: "main" });
        expect(await readAssembly(masterCreated.assembly.id)).toMatchObject({
          blueprint: { name: "MasterDetail" },
          parts: { main: { state: "present", instance: masterMain.id } },
        });
        expect((await readAssembly(masterCreated.assembly.id)).parts).toEqual({
          main: { state: "present", instance: masterMain.id },
        });

        // Candidate schema: a create set with a new collection and a page
        // over it saves one revision. The page's field candidates and its type-checked Where literal
        // are formed against the schema the collection adds.
        const collectionAndPage = (name: string, list: Record<string, unknown>) =>
          [
            {
              template: { library: "Collection" },
              placement: { kind: "new-module", path: `src/${name}.ts` },
              fills: {
                name: { kind: "literal", value: name },
                fields: {
                  kind: "literal",
                  value: {
                    title: { type: "text", required: true },
                    status: { type: "enum", values: ["open", "done"] },
                  },
                },
              },
            },
            {
              template: { library: "CollectionPage" },
              placement: { kind: "route", path: `src/${name}Page.tsx` },
              fills: {
                collection: { kind: "literal", value: name },
                list: {
                  kind: "child-template",
                  template: { library: "RecordList" },
                  fills: {
                    titleField: { kind: "field-path", path: ["title"] },
                    detailField: { kind: "field-path", path: ["status"] },
                    presentation: { kind: "literal", value: "table" },
                    sortDescending: { kind: "literal", value: false },
                    ...list,
                  },
                },
              },
            },
          ] as const;
        const beforeCollection = session.acceptedSnapshot().head.seq;
        // The request lists the page before its collection; the saved batch still places the collection first.
        const collectionPage = await coordinator.mutate({
          invocationId: `ati1_b3:${"b3".repeat(16)}`,
          attachmentKey: "templates",
          operation: "catalog-instance-create-set",
          templateFills: [
            ...collectionAndPage("notes", {
              where: { kind: "literal", value: { status: { equals: "open" } } },
            }),
          ].reverse() as never,
        });
        expect(collectionPage.status, JSON.stringify(collectionPage)).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(beforeCollection + 1);
        // Covered: the Where literal over the new collection's enum has a checker verdict from the candidate prelude.
        expect(collectionPage.templates).toMatchObject([
          { name: "NotesCollectionPage", covered: true },
          { name: "Notes" },
        ]);
        const collectionFiles = (await adapter.snapshot()).files;
        expect(collectionFiles.find((file) => file.path === "src/notes.ts")!.source).toContain(
          'collection("notes", {',
        );
        expect(collectionFiles.find((file) => file.path === "src/app.tsx")!.source).toContain(
          'path: "/notes"',
        );

        // Collection parts. A field parameter over the collection a
        // blueprint creates reads candidates from the given fields, and waits for them before.
        // A fields parameter is an ordered list of named fields; these helpers take a field object in its key order.
        const listed = (params: Record<string, unknown>): Record<string, unknown> =>
          params.fields === undefined
            ? params
            : {
                ...params,
                fields: Object.entries(params.fields as Record<string, object>).map(
                  ([name, declaration]) => ({ name, ...declaration }),
                ),
              };
        const notebookRead = async (params: Record<string, unknown>) => {
          const read = await adapter.templates!(
            { kind: "read-blueprint", blueprint: "Notebook", params: listed(params) as never },
            await adapter.snapshot(),
          );
          if (read.kind !== "blueprint") throw new Error(JSON.stringify(read));
          type View = {
            readonly name: string;
            readonly waitingFor?: readonly string[];
            readonly candidates?: readonly { readonly value: unknown }[];
          };
          return {
            diagnostics: read.diagnostics,
            titleField: (read.params as readonly View[]).find(
              (param) => param.name === "titleField",
            )!,
          };
        };
        const journalFields = { title: { type: "text", required: true } };
        const unfielded = await notebookRead({ collection: "journal" });
        expect(unfielded).toMatchObject({
          diagnostics: [],
          titleField: { waitingFor: ["fields"] },
        });
        expect(unfielded.titleField).not.toHaveProperty("candidates");
        const fielded = await notebookRead({
          collection: "journal",
          fields: { ...journalFields, mood: { type: "enum", values: ["good", "bad"] } },
        });
        expect(fielded.diagnostics).toEqual([]);
        expect(fielded.titleField.candidates?.map((candidate) => candidate.value)).toEqual(
          expect.arrayContaining(["title", "mood"]),
        );
        const notebook = (
          digits: string,
          params: Record<string, unknown>,
          placements?: Record<string, unknown>,
        ) =>
          coordinator.mutate({
            invocationId: `ati1_b3:${digits.repeat(16)}`,
            attachmentKey: "templates",
            operation: "catalog-instance-create-set",
            templateFills: [
              {
                blueprint: "Notebook",
                params: listed(params) as never,
                ...(placements === undefined ? {} : { placements: placements as never }),
              },
            ],
          });
        const beforeBorrow = session.acceptedSnapshot().head.seq;
        // A compatible existing collection is borrowed: the page saves alone, the collection module is unchanged, and the result reports it.
        const tasksModule = (await adapter.snapshot()).files.find(
          (file) => file.path === "src/Tasks.ts",
        )!.source;
        const borrowed = await notebook("c2", {
          collection: "task",
          fields: { title: { type: "text" } },
          titleField: "title",
        });
        expect(borrowed.status, JSON.stringify(borrowed)).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(beforeBorrow + 1);
        const borrowedCreated = assemblyOutcome(borrowed.templates![0]);
        expect(borrowedCreated.parts.slice(1)).toEqual([
          { part: "store", state: "borrowed", collection: "task" },
        ]);
        expect(await readAssembly(borrowedCreated.assembly.id)).toMatchObject({
          blueprint: { name: "Notebook" },
          parts: { store: { state: "borrowed" } },
          borrowed: { store: "task" },
        });
        expect(
          (await adapter.snapshot()).files.find((file) => file.path === "src/Tasks.ts")!.source,
        ).toBe(tasksModule);
        // CRUD's titleField takes scalar kinds only:
        // template_read lists no relationship or id. `fields` keeps its first slot at the Collection
        // part (its candidates are the link targets), and the computed columns refuse nothing while unfilled.
        const crudFields = {
          ...journalFields,
          owner: { type: "relationship", collection: "task" },
          dueDate: { type: "date" },
        };
        const crudRead = async (params: Record<string, unknown>) => {
          const read = await adapter.templates!(
            { kind: "read-blueprint", blueprint: "CRUD", params: listed(params) as never },
            await adapter.snapshot(),
          );
          if (read.kind !== "blueprint") throw new Error(JSON.stringify(read));
          type View = {
            readonly name: string;
            readonly kinds?: readonly string[];
            readonly candidates?: readonly { readonly value: unknown }[];
          };
          const view = (name: string) =>
            (read.params as readonly View[]).find((param) => param.name === name)!;
          return {
            diagnostics: read.diagnostics,
            titleField: view("titleField"),
            fields: view("fields"),
          };
        };
        const partial = await crudRead({ collection: "journal" });
        expect(partial.diagnostics).toEqual([]);
        expect(partial.fields.candidates?.map((candidate) => candidate.value)).toEqual(
          expect.arrayContaining(["task"]),
        );
        const kinds = await crudRead({ collection: "journal", fields: crudFields });
        expect(kinds.diagnostics).toEqual([]);
        expect(kinds.titleField.candidates?.map((candidate) => candidate.value).sort()).toEqual([
          "dueDate",
          "title",
        ]);
        expect(kinds.titleField.kinds).toEqual(["text", "number", "date", "enum", "boolean"]);
        // A new collection is created with its pages in one save: the library CRUD,
        // whose list actions and record page are specialized against it.
        const journal = await coordinator.mutate({
          invocationId: `ati1_b3:${"c6".repeat(16)}`,
          attachmentKey: "templates",
          operation: "catalog-instance-create-set",
          templateFills: [
            {
              blueprint: "CRUD",
              params: listed({
                collection: "journal",
                fields: crudFields,
                titleField: "title",
              }) as never,
            },
          ],
        });
        expect(journal.status, JSON.stringify(journal)).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(beforeBorrow + 2);
        const journalCreated = assemblyOutcome(journal.templates![0]);
        const journalAssembly = await readAssembly(journalCreated.assembly.id);
        expect(journalAssembly).toMatchObject({
          blueprint: { name: "CRUD" },
          parts: {
            collection: {
              state: "present",
              instance: journalCreated.created("collection").instance,
              placement: { kind: "module" },
            },
            main: { state: "present", instance: journalCreated.created("main").instance },
            record: { state: "present" },
          },
        });
        const journalPaths = journalAssembly as unknown as {
          parts: {
            collection: { placement: { path: string } };
            main: { placement: { path: string } };
          };
        };
        const journalSource = async (path: string) =>
          (await adapter.snapshot()).files.find((file) => file.path === path)!.source;
        const journalModule = await journalSource(journalPaths.parts.collection.placement.path);
        expect(journalModule).toContain('collection("journal", {');
        // titleField titles the new collection.
        expect(journalModule).toContain('}, { title: "title" });');
        expect(await journalSource("src/app.tsx")).toMatch(
          /path: "\/journal",[\s\S]*path: "\/journal\/:id"/u,
        );
        expect(await journalSource(journalPaths.parts.main.placement.path)).toContain("remove({");
        // Its list shows the title first, then the other fields with readable headers, a relationship
        // by its stored key; no id.
        expect(await journalSource(journalPaths.parts.main.placement.path)).toContain(
          '[{ key: "title", header: "Title" }, { key: "ownerId", header: "Owner" }, { key: "dueDate", header: "Due date" }]',
        );
        // withRemove off removes only the Remove action, in one assembly update; the collection module is untouched.
        const noRemove = await coordinator.mutate({
          invocationId: `ati1_b3:${"c7".repeat(16)}`,
          attachmentKey: "templates",
          operation: "catalog-assembly-update",
          assemblyId: journalCreated.assembly.id,
          catalogChanges: { params: { withRemove: false } },
        });
        expect(noRemove.status, JSON.stringify(noRemove)).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(beforeBorrow + 3);
        expect(await journalSource(journalPaths.parts.main.placement.path)).not.toContain(
          "remove({",
        );
        expect(await journalSource(journalPaths.parts.collection.placement.path)).toBe(
          journalModule,
        );
        expect(await journalSource("src/app.tsx")).toContain('path: "/journal/:id"');

        // Cold normalization is an oracle in this test only, never an admission fallback.
        const savedSource = (await adapter.snapshot()).files;
        const cold = await normalizeProjectSourcesForDerive(
          savedSource.filter((file) => isCanonicalProjectModulePath(file.path)),
          {
            catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
          },
        );
        expect(cold.files.find((file) => file.path === "src/app.tsx")!.nf).toBeDefined();
        const roster = (await adapter.snapshot()).roster;
        // Incremental roster assembly groups preserved rows differently from a
        // cold file walk; compare every address, identity and position exactly.
        const sortedRows = <T>(rows: readonly T[]) =>
          [...rows].sort((left, right) =>
            JSON.stringify(left).localeCompare(JSON.stringify(right)),
          );
        expect(sortedRows(roster.rows)).toEqual(
          sortedRows(deriveAuthenticatedAuthoredSiteRows(cold)),
        );
        const uncovered = await coordinator.mutate({
          invocationId: `ati1_b3:${"e".repeat(32)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "RecordList" },
            fills: { ...LIST_FILLS, limit: { kind: "expression", source: "(() => 10)()" } },
            name: "UncoveredList",
            placement: { kind: "new-module", path: "src/UncoveredList.tsx" },
          },
        });
        expect(uncovered.status, JSON.stringify(uncovered)).toBe("saved");
        expect(uncovered.template).toMatchObject({
          covered: false,
          skippedChecks: { normalization: [], moduleTypeChecks: [] },
        });
        // The uncovered fill was submitted as printed text; its record was stored before that text.
        const uncoveredRecord = await readInstance("UncoveredList");

        // Records outlive their markers: a root marker deleted by a source edit drops the instance,
        // and the same marker line added back restores it from the stored record.
        const sourceAt = async (path: string) =>
          (await adapter.snapshot()).files.find((file) => file.path === path)?.source;
        const saveSource = async (digits: string, files: readonly object[]) => {
          const before = session.acceptedSnapshot().head.seq;
          const result = await coordinator.mutate({
            invocationId: `ati1_b3:${digits.repeat(16)}`,
            attachmentKey: "templates",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: { files },
          });
          expect(result.status, JSON.stringify(result)).toBe("saved");
          expect(session.acceptedSnapshot().head.seq).toBe(before + 1);
        };
        const uncoveredSource = (await sourceAt("src/UncoveredList.tsx"))!;
        const rootMarker = uncoveredSource.match(
          /^\/\*\* @template-instance i:[a-z0-9]+ r:[0-9a-f]{32} \*\/\n/mu,
        )![0];
        await saveSource("e1", [
          {
            kind: "replace",
            path: "src/UncoveredList.tsx",
            replacements: [{ oldText: rootMarker, newText: "" }],
          },
        ]);
        const unmarked = (await coordinator.instances("templates", { kind: "list" })).result;
        if (unmarked.kind !== "listed") throw new Error(JSON.stringify(unmarked));
        expect(unmarked.instances.map((row) => row.id)).not.toContain(uncoveredRecord.id);
        await saveSource("e2", [
          { kind: "write", path: "src/UncoveredList.tsx", source: uncoveredSource },
        ]);
        expect(await readInstance("UncoveredList")).toEqual(uncoveredRecord);

        // A change to a record alone is a text change: its marker names the new record's digest, so
        // each of these saves a new revision. Rebind: the instance moves to a copy of its template at
        // the same version.
        const cardTemplate = `import { hole } from "karst/templates";
export function CardTemplate() {
  return <section>{hole<string>("label")}</section>;
}
`;
        await saveSource("e3", [
          { kind: "write", path: "src/CardTemplate.tsx", source: cardTemplate },
          {
            kind: "write",
            path: "src/MovedTemplate.tsx",
            source: cardTemplate.replaceAll("CardTemplate", "MovedTemplate"),
          },
        ]);
        const card = await coordinator.mutate({
          invocationId: `ati1_b3:${"e4".repeat(16)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { project: { path: "src/CardTemplate.tsx", export: "CardTemplate" } },
            name: "CardPanel",
            fills: { label: { kind: "literal", value: "Card" } },
            placement: { kind: "new-module", path: "src/CardPanel.tsx" },
          },
        });
        expect(card.status, JSON.stringify(card)).toBe("saved");
        const cardRecord = await readInstance("CardPanel");
        /** `request` saves one revision whose text differs from its basis at `paths`. */
        const recordOnly = async (
          paths: readonly string[],
          request: Omit<Parameters<typeof coordinator.mutate>[0], "attachmentKey">,
        ) => {
          const before = session.acceptedSnapshot().head.seq;
          const texts = await Promise.all(paths.map(sourceAt));
          const result = await coordinator.mutate({ ...request, attachmentKey: "templates" });
          expect(result.status, JSON.stringify(result)).toBe("saved");
          expect(session.acceptedSnapshot().head.seq).toBe(before + 1);
          for (const [index, path] of paths.entries()) {
            const after = await sourceAt(path);
            expect(after, path).toBeDefined();
            expect(after, path).not.toBe(texts[index]);
          }
        };
        await recordOnly(["src/CardPanel.tsx"], {
          invocationId: `ati1_b3:${"e5".repeat(16)}`,
          operation: "catalog-instance-update",
          instanceId: cardRecord.id,
          catalogChanges: {
            repair: { kind: "rebind", item: "project:src/MovedTemplate.tsx#MovedTemplate" },
          },
        });
        expect(await readInstance("CardPanel")).toEqual({
          ...cardRecord,
          item: "project:src/MovedTemplate.tsx#MovedTemplate",
          seal: expect.any(String),
        });
        // Reseal: a part's detach rewrites and reseals its record, and the assembly record lists it detached.
        const notebookMain = borrowedCreated.created("main").name;
        const notebookPart = (
          await coordinator.instances("templates", {
            kind: "read",
            id: (await readInstance(notebookMain)).id,
          })
        ).result;
        if (notebookPart.kind !== "read") throw new Error(JSON.stringify(notebookPart));
        await recordOnly([borrowedCreated.assembly.path, notebookPart.instance.root.path], {
          invocationId: `ati1_b3:${"e6".repeat(16)}`,
          operation: "catalog-assembly-detach",
          assemblyId: borrowedCreated.assembly.id,
          assemblyPart: "main",
        });
        expect(await readInstance(notebookMain)).not.toHaveProperty("assembly");
        expect((await readAssembly(borrowedCreated.assembly.id)).parts.main!.state).toBe(
          "detached",
        );
        // Release: with the assembly's module deleted, detaching releases its part from the record no
        // module holds (KST_ASSEMBLY_RECORD_MISSING); the part's record loses its backlink.
        const masterPart = await coordinator.instances("templates", {
          kind: "read",
          id: masterMain.id,
        });
        if (masterPart.result.kind !== "read") throw new Error(JSON.stringify(masterPart));
        await saveSource("e7", [{ kind: "delete", path: masterCreated.assembly.path }]);
        await recordOnly([masterPart.result.instance.root.path], {
          invocationId: `ati1_b3:${"e8".repeat(16)}`,
          operation: "catalog-assembly-detach",
          assemblyId: masterCreated.assembly.id,
        });
        const released = await readInstance(masterPart.result.instance.root.name);
        expect(released).not.toHaveProperty("assembly");
        expect(released.id).toBe(masterMain.id);

        // A dry run writes its records and changes no project state: the head, the draft and the
        // source stay, and every digest its returned text names reads back from the store.
        const beforeDry = session.acceptedSnapshot();
        const draftBeforeDry = await coordinator.observe("templates");
        const dry = await coordinator.dryRunApplicationWrite({
          invocationId: `ati1_b3:${"e9".repeat(16)}`,
          attachmentKey: "templates",
          applicationWrite: {
            operations: [
              {
                kind: "instance.create",
                template: { library: "RecordList" },
                fills: LIST_FILLS,
                name: "DryList",
                placement: { kind: "new-module", path: "src/DryList.tsx" },
              },
            ],
          } as never,
        });
        expect(dry.outcome, JSON.stringify(dry)).toBe("previewed");
        const dryDigests = catalogRecordDigestsInTextV1(JSON.stringify(dry.modules));
        expect(dryDigests.length).toBeGreaterThan(0);
        expect([...session.acceptedHistory.readCatalogRecords(dryDigests).keys()].sort()).toEqual(
          [...dryDigests].sort(),
        );
        expect(session.acceptedSnapshot()).toEqual(beforeDry);
        expect(await coordinator.observe("templates")).toEqual(draftBeforeDry);
        expect(await sourceAt("src/DryList.tsx")).toBeUndefined();

        // A drafted project batch: its records are stored at draft time; it is accepted after the restart.
        const draftedBatch = await coordinator.mutate({
          invocationId: `ati1_b3:${"f1".repeat(16)}`,
          attachmentKey: "templates",
          operation: "application-draft",
          applicationWrite: {
            operations: [
              {
                kind: "instance.create",
                template: { library: "RecordList" },
                fills: LIST_FILLS,
                name: "BatchDrafted",
                placement: { kind: "new-module", path: "src/BatchDrafted.tsx" },
              },
            ],
          } as never,
        });
        expect(draftedBatch.status, JSON.stringify(draftedBatch)).toBe("drafted");
        const draftedDigests = catalogRecordDigestsInTextV1(
          (await coordinator.observe("templates")).files.find(
            (file) => file.path === "src/BatchDrafted.tsx",
          )!.source,
        );
        expect(draftedDigests).toHaveLength(1);
        expect(session.acceptedHistory.readCatalogRecords(draftedDigests).size).toBe(1);
        const clean = await adapter.snapshot();
        const app = clean.files.find((file) => file.path === "src/app.tsx")!;
        const main = clean.roster.rows.find(
          (row) =>
            row.kind === "element" &&
            app.source.slice(row.span.start, row.span.start + 5) === "<main",
        );
        if (main === undefined) throw new Error("No saved main address");
        const dirty = await coordinator.mutate({
          invocationId: `ati1_b3:${"6".repeat(32)}`,
          attachmentKey: "templates",
          draftOnly: true,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "src/app.tsx",
                replacements: [{ oldText: '"Save"', newText: '"Pending Save"' }],
              },
            ],
          },
        });
        expect(dirty.status, JSON.stringify(dirty)).toBe("drafted");
        for (const [digit, placement, name] of [
          [
            "7",
            {
              kind: "existing-module",
              module: { kind: "module", path: "src/app.tsx" },
              placement: { kind: "start" },
            },
            "DraftDeclaration",
          ],
          [
            "8",
            {
              kind: "jsx",
              parent: { kind: "component", path: "src/app.tsx", name: "Home" },
              placement: { kind: "last" },
            },
            "DraftComponent",
          ],
          ["9", { kind: "new-module", path: "src/DraftStandalone.tsx" }, "DraftStandalone"],
        ] as const) {
          const placed = await coordinator.mutate({
            invocationId: `ati1_b3:${digit.repeat(32)}`,
            attachmentKey: "templates",
            operation: "fill-template",
            templateFill: {
              template: { library: "RecordList" },
              fills: LIST_FILLS,
              name,
              placement,
            },
          });
          expect(placed.status, JSON.stringify(placed)).toBe("drafted");
          expect(placed.template?.skippedChecks).toBeUndefined();
        }
        const beforeRefusal = await coordinator.observe("templates");
        const addressed = await coordinator.mutate({
          invocationId: `ati1_b3:${"a".repeat(32)}`,
          attachmentKey: "templates",
          operation: "fill-template",
          templateFill: {
            template: { library: "RecordList" },
            fills: LIST_FILLS,
            placement: {
              kind: "jsx",
              parent: { rosterId: clean.roster.rosterId, ref: main.ref },
              placement: { kind: "last" },
            },
          },
        });
        expect(addressed).toMatchObject({
          status: "refused",
          diagnostics: [{ code: "KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT" }],
        });
        expect((await coordinator.observe("templates")).files).toEqual(beforeRefusal.files);
        expect(session.acceptedSnapshot().head.seq).toBe(36);
        expect(beforeRefusal.files.find((file) => file.path === "src/app.tsx")!.source).toContain(
          "Pending Save",
        );
        const illTyped = await coordinator.mutate({
          invocationId: `ati1_b3:${"c".repeat(32)}`,
          attachmentKey: "templates",
          draftOnly: true,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "src/app.tsx",
                replacements: [
                  {
                    oldText: "export default function App",
                    newText: 'const invalid: number = "bad";\nexport default function App',
                  },
                ],
              },
              {
                kind: "write",
                path: "src/BadCatalog.tsx",
                source:
                  'import { Badge } from "karst/catalog";\nexport default function BadCatalog() { return <Badge round="bad" />; }\n',
              },
            ],
          },
        });
        expect(illTyped.status).toBe("drafted");
        const checked = await coordinator.mutate({
          invocationId: `ati1_b3:${"d".repeat(32)}`,
          attachmentKey: "templates",
          operation: "accept-draft",
        });
        expect(checked.status, JSON.stringify(checked)).toBe("refused");
        expect(
          checked.diagnostics.some((diagnostic) => diagnostic.repair?.params?.tsCode === 2322),
        ).toBe(true);
        expect(checked.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "KST_TYPE_ERROR",
              message: expect.stringMatching(/string.*boolean/u),
              repair: expect.objectContaining({
                params: expect.objectContaining({ candidateFile: "src/BadCatalog.tsx" }),
              }),
            }),
          ]),
        );
        expect(session.acceptedSnapshot().head.seq).toBe(36);
      } finally {
        await filler.close();
      }
    });
    const acceptedBeforeRestart = session.acceptedSnapshot();
    await started.service.close();
    serviceClosed = true;
    // Force cold restart from saved source, rather than the unrelated restart
    // analysis cache. Accepted history and source blobs remain intact.
    const database = nodeAcceptedHistoryDatabase.open(
      join(fixture.root, ".karst", "state", "accepted-history", "history.sqlite"),
      "readWrite",
    );
    try {
      database.exec("DELETE FROM analysis_snapshots");
    } finally {
      database.close();
    }
    sourceNormalization.mockClear();
    const restarted = await startHistorySourcedRuntime(fixture);
    try {
      await waitForServed(restarted.runtime, 36);
      if (restarted.runtime.session.kind !== "ready")
        throw new Error("Restart lacks its saved source session");
      expect(restarted.runtime.session.acceptedSnapshot()).toEqual(acceptedBeforeRestart);
      // A history-sourced head serves before recovery starts, so the cold derivation is only
      // observable once authoring is ready; a held recovery rejects here with its cause.
      await projectSessionReadinessV1(restarted.runtime.session).readiness.authoringReady;
      const accepted = await restarted.runtime.session.acceptedHistory.loadAcceptedRevision(
        acceptedBeforeRestart.accepted,
      );
      if (accepted.kind !== "loaded") throw new Error("Restart did not load ordinary saved source");
      const app = new TextDecoder().decode(
        accepted.material.source.files.find((file) => file.path === "src/app.tsx")!.bytes,
      );
      // With its snapshot gone, recovery normalized the head from its saved bytes, and only those.
      expect(
        new Set(
          sourceNormalization.mock.calls.flatMap(([files]) =>
            files.filter((file) => file.path === "src/app.tsx").map((file) => file.source),
          ),
        ),
      ).toEqual(new Set([app]));
      expect(app).toContain("TaskInline");
      expect(app).toContain("project stylesheet");
      expect(app).not.toContain("Pending Save");
      if (pendingUpgrade === undefined)
        throw new Error("No persisted project-template pin to upgrade");
      const live = pendingUpgrade;
      const restartedSession = restarted.runtime.session;
      await restartedSession.useAuthoring(async (final) => {
        // Use the reopened runtime's adapter, including its fresh template owner and actual
        // accepted-delivery port. A no-op port would save the upgrade but never serve it.
        const runtimeAdapter =
          runtimeAdapters.mock.results[
            runtimeAdapters.mock.calls.findIndex(([input]) => input.host === final.host)
          ];
        if (runtimeAdapter?.type !== "return")
          throw new Error("Restart did not construct its project source adapter");
        const adapter = runtimeAdapter.value;
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter: {
            ...adapter,
            async save(plan) {
              if (
                plan !== null &&
                typeof plan === "object" &&
                !Array.isArray(plan) &&
                Object.hasOwn(plan, "instanceUpdate")
              ) {
                releasedUpdatePreparations += 1;
                await adapter.releasePrepared(plan);
              }
              return adapter.save(plan);
            },
          },
          backing,
        });
        // The working draft outlived the restart: its drafted batch and fills name records the
        // store kept. Without the ill-typed edits it is accepted.
        const repaired = await coordinator.mutate({
          invocationId: `ati1_b3:${"f2".repeat(16)}`,
          attachmentKey: "templates",
          draftOnly: true,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: "src/app.tsx",
                replacements: [{ oldText: 'const invalid: number = "bad";\n', newText: "" }],
              },
              { kind: "delete", path: "src/BadCatalog.tsx" },
            ],
          },
        });
        expect(repaired.status, JSON.stringify(repaired)).toBe("drafted");
        const acceptedDraft = await coordinator.mutate({
          invocationId: `ati1_b3:${"f3".repeat(16)}`,
          attachmentKey: "templates",
          operation: "accept-draft",
        });
        expect(acceptedDraft.status, JSON.stringify(acceptedDraft)).toBe("saved");
        expect(restartedSession.acceptedSnapshot().head.seq).toBe(37);
        const reopened = await readsClean(coordinator);
        expect(reopened.instances).toEqual(
          expect.arrayContaining([
            "BatchDrafted",
            "DraftDeclaration",
            "DraftComponent",
            "DraftStandalone",
            "TaskInline",
            "CardPanel",
            "UncoveredList",
          ]),
        );
        expect(
          (await coordinator.instances("templates", { kind: "read", id: live.id })).result,
        ).toMatchObject({
          kind: "read",
          instance: {
            record: { id: live.id, version: live.version },
            status: { integrity: "clean", item: "version-unavailable", upgrade: "available" },
          },
        });
        const upgraded = await coordinator.mutate({
          invocationId: `ati1_b3:${"87".repeat(16)}`,
          attachmentKey: "templates",
          operation: "catalog-instance-update",
          instanceId: live.id,
          catalogChanges: { repair: { kind: "upgrade", versions: "current" } },
        });
        expect(upgraded.status, JSON.stringify(upgraded)).toBe("saved");
        // The column update, seven saved blueprint group updates, the skip, the recreate and this upgrade.
        expect(releasedUpdatePreparations).toBe(11);
        const afterUpgradeSource = (await adapter.snapshot()).files;
        expect(
          afterUpgradeSource.find((file) => file.path === "src/LivePanel.tsx")!.source,
        ).not.toBe(live.source.find((file) => file.path === "src/LivePanel.tsx")!.source);
        const codeId = async (files: SourceTargetSnapshotV1["files"]) => {
          const normalized = await normalizeProjectSourcesForDerive(
            files.filter((file) => isCanonicalProjectModulePath(file.path)),
            {
              catalogRecords: catalogRecordResolverOfHistoryV1(restartedSession.acceptedHistory),
              authorImportableMembership: acceptedSourceAuthorImportableMembership(),
              nodeBuiltinImports: "admitted",
            },
          );
          const declaration = moduleStatements(
            normalized.files.find((file) => file.path === "src/LivePanel.tsx")!.nf,
          ).find((node) => instanceMetadataV1(node) !== undefined)!;
          return withInstanceMetadataV1(declaration).id;
        };
        expect(await codeId(afterUpgradeSource)).toBe(await codeId(live.source));
        const read = (await coordinator.instances("templates", { kind: "read", id: live.id }))
          .result;
        expect(read).toMatchObject({
          kind: "read",
          instance: { status: { integrity: "clean", item: "resolved", upgrade: "none" } },
        });
        if (read.kind !== "read") throw new Error("No upgraded project-template instance");
        expect(read.instance.record.version).not.toBe(live.version);
        upgradedFrom = await readsClean(coordinator);
      });
      contextBefore = restartedSession.acceptedSnapshot().derivationContextId;
      await waitForServed(restarted.runtime, 38);
      expect((await restarted.runtime.status()).delivery).toMatchObject({
        kind: "served",
        acceptedHead: { seq: 38 },
      });
    } finally {
      await restarted.service.close();
    }
    // Release upgrade: a changed admission configuration re-derives every module from text under the
    // new context at startup (project-upgrade); each marker resolves through the store.
    const configPath = join(fixture.root, "karst.config.json");
    const config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      configPath,
      JSON.stringify({ ...config, admission: { effectsAnalysis: false } }),
    );
    const upgradedRuntime = await startHistorySourcedRuntime({
      ...fixture,
      project: await validateProjectRoot(fixture.root, nodeProjectRootFileSystem),
    });
    try {
      await waitForServed(upgradedRuntime.runtime, 39);
      const upgradedSession = upgradedRuntime.runtime.session;
      if (upgradedSession.kind !== "ready") throw new Error("Upgrade lacks its session");
      expect(upgradedSession.acceptedSnapshot().derivationContextId).not.toBe(contextBefore);
      await upgradedSession.useAuthoring(async (final) => {
        const index = runtimeAdapters.mock.calls.findIndex(([input]) => input.host === final.host);
        const made = runtimeAdapters.mock.results[index];
        if (made?.type !== "return") throw new Error("Upgrade did not construct its adapter");
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter: made.value,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        expect(await readsClean(coordinator)).toEqual(upgradedFrom);
      });
    } finally {
      await upgradedRuntime.service.close();
    }
  } finally {
    runtimeAdapters.mockRestore();
    fillers.mockRestore();
    sourceNormalization.mockRestore();
    if (!serviceClosed) await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
  // One runtime walks every template and blueprint path (132s alone, 2026-10-12); it passed 300s in two slow-lane runs.
}, 600_000);

type ReadySession = Extract<
  Awaited<ReturnType<typeof startHistorySourcedRuntime>>["runtime"]["session"],
  { kind: "ready" }
>;
type CoordinatorUse = (
  coordinator: ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>,
  session: ReadySession,
  adapter: ReturnType<typeof createProjectSourceTargetAdapterV1>,
) => Promise<void>;

/** Runs `use` with a coordinator over `session`'s project target, its real filler and gate. */
async function withProjectCoordinator(session: ReadySession, use: CoordinatorUse): Promise<void> {
  await session.useAuthoring(async (final) => {
    const filler = templateFills.createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      history: session.acceptedHistory,
      currentSnapshot: () => session.acceptedSnapshot(),
      acceptedNormProject: (snapshot) =>
        readProjectAcceptedNormV1(
          { host: final.host, derivationContext: final.derivationContext },
          snapshot,
        ),
      normalize: (files) =>
        normalizeProjectSourcesForDerive(
          files.filter((file) => isCanonicalProjectModulePath(file.path)),
          {
            catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
          },
        ),
    });
    try {
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
        templates: filler,
      });
      // The live preparation is released before the save, so the save plans the stored batch again.
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: { kind: "project" },
        adapter: {
          ...adapter,
          async save(plan, options) {
            if (
              plan !== null &&
              typeof plan === "object" &&
              !Array.isArray(plan) &&
              Object.hasOwn(plan, "batch")
            )
              await adapter.releasePrepared(plan);
            return adapter.save(plan, options);
          },
        },
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      // The opening's acceptance reaches SQLite with its deferred commit; a source read before that is a history gap (KST_HISTORY_INTEGRITY_FAILED).
      await expect
        .poll(
          async () =>
            (
              await session.acceptedHistory.loadAcceptedRevision(
                session.acceptedSnapshot().accepted,
              )
            ).kind,
          { timeout: 30_000, interval: 50 },
        )
        .toBe("loaded");
      await use(coordinator, session, adapter);
    } finally {
      await filler.close();
    }
  });
}

// Cases below share one runtime that asks before an edit removes authored objects; none needs a fresh
// one. Each seeds the source it reads and reads the head relative to where it started.
describe("host edits through the gate on one runtime", () => {
  let fixture: HistorySourcedFixture | undefined;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
  // The runtime's installed gate services, observed: what each `execute` was asked and returned.
  const executes = { templateFill: vi.fn(), returned: vi.fn() };
  let spies: readonly { mockRestore(): void }[] = [];
  beforeAll(async () => {
    const createTemplateFills = projectSourceTargets.createProjectOperationsServiceV1;
    const operationsServices = vi
      .spyOn(projectSourceTargets, "createProjectOperationsServiceV1")
      .mockImplementation((input) => {
        const service = createTemplateFills(input);
        return {
          execute: async (...args) => {
            executes.templateFill(args[0]);
            const result = await service.execute(...args);
            executes.returned(result);
            return result;
          },
        };
      });
    spies = [operationsServices];
    fixture = await historySourcedFixture({
      opening: true,
      confirmations: { enabled: true, removals: true },
    });
    await installTestBuiltCatalog(fixture.root);
    const catalog = await installTypedCatalogDeclarations(fixture.root);
    fixture.installed = await installTestDependencies(fixture.root, catalog.edges, {
      declarationPackages: catalog.packages,
    });
    started = await startHistorySourcedRuntime(fixture);
    expect(operationsServices).toHaveBeenCalledTimes(1);
  }, 300_000);
  afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  });
  // The first case to run waits for the opening to be served; `expect.poll` needs a test.
  let served: Promise<void> | undefined;
  const owner = async () => {
    await (served ??= waitForServed(started!.runtime, 0));
    const session = started!.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected project source owner");
    return session;
  };

  it("gates a host element edit on project source, asks for approval when the edit removes a server function, and saves a move", async () => {
    const session = await owner();
    const base = session.acceptedSnapshot().head.seq;
    executes.templateFill.mockClear();
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const filler = templateFills.createProjectTemplateFillerV1({
        templates: {
          library: libraryTemplateRecords(),
          serving: createProjectCatalogServing().servingProjection,
          catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        },
        history: session.acceptedHistory,
        currentSnapshot: () => session.acceptedSnapshot(),
        acceptedNormProject: (snapshot) =>
          readProjectAcceptedNormV1(
            { host: final.host, derivationContext: final.derivationContext },
            snapshot,
          ),
        normalize: (files) =>
          normalizeProjectSourcesForDerive(
            files.filter((file) => isCanonicalProjectModulePath(file.path)),
            {
              catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
              authorImportableMembership: acceptedSourceAuthorImportableMembership(),
              nodeBuiltinImports: "admitted",
            },
          ),
      });
      try {
        // An element edit is a one-entry batch through the gate's project-operations arm.
        const adapter = createProjectSourceTargetAdapterV1({
          entryModule: "src/app.tsx",
          host: final.host,
          history: session.acceptedHistory,
          derivationContext: final.derivationContext,
          deliver: async () => {},
          templates: filler,
        });
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
        const context = (digit: string) => ({
          revision: 1 as const,
          transport: "mcp" as const,
          invocationId: `ati1_b3:${digit.repeat(32)}` as const,
          attachment: { revision: 1 as const, client: "other" as const, key: "elements" },
        });
        const seeded = await coordinator.mutate({
          invocationId: context("1").invocationId,
          attachmentKey: "elements",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: HOME_PAGE_PATH,
                replacements: [
                  {
                    oldText: (await adapter.snapshot()).files.find(
                      (file) => file.path === HOME_PAGE_PATH,
                    )!.source,
                    newText: `import { Show } from "solid-js";
const rows = ["a", "b"];
export default function Home() {
  return <main><h1 class="old">Projects</h1><Show when={rows.length > 0} fallback={<p>None</p>}><em>Some</em></Show></main>;
}
`,
                  },
                ],
              },
            ],
          },
        });
        expect(seeded.status, JSON.stringify(seeded)).toBe("saved");
        const appSource = async () =>
          (await adapter.snapshot()).files.find((file) => file.path === HOME_PAGE_PATH)!.source;
        /** The node handle of the accepted element whose source starts with `opening`. */
        const element = async (opening: string) => {
          const observed = await host.observe(target, "elements", "accepted");
          const fact = observed.semantic?.rows.find(
            (row) =>
              row.row.kind === "element" &&
              // The starter's entry has its own `<Show>`; these edits target the home page.
              row.coverage.path === HOME_PAGE_PATH &&
              row.source.startsWith(opening),
          );
          if (fact === undefined) throw new Error(`No accepted element ${opening}`);
          return {
            basis: observed.basis,
            handle: {
              kind: "node" as const,
              path: fact.coverage.path,
              id: fact.row.contentId,
              occurrence: fact.row.occurrencePath.map((step) => step.index),
            },
          };
        };

        // The edit goes through the gate's project-operations arm and ordinary admission, and is saved.
        const h1 = await element("<h1");
        const edited = await host.mutate(target, {
          context: context("2"),
          basis: h1.basis,
          operation: "nf-edit",
          nfEdit: {
            operations: [
              {
                kind: "jsx.property.set",
                target: h1.handle,
                name: "class",
                valueExpression: '"text-lg"',
              },
              {
                kind: "jsx.content.set",
                target: h1.handle,
                content: { kind: "text", text: "Welcome home!" },
              },
            ],
          },
        });
        expect(edited.status, JSON.stringify(edited)).toBe("saved");
        expect(edited.modules).toMatchObject([{ path: HOME_PAGE_PATH }]);
        expect(session.acceptedSnapshot().head.seq).toBe(base + 2);
        expect(await appSource()).toMatch(/<h1 class="text-lg">\s*Welcome home!\s*<\/h1>/u);

        // Replacing the fallback removes its <p> element site, an authored object with no site added in its place
        // (project-admission-object-facts.ts lists every element site; project-admission-policy.ts counts one that
        // the successor neither preserves nor replaces): admission asks first, and nothing is saved.
        const show = await element("<Show");
        const nfEdit = {
          operations: [
            {
              kind: "jsx.property.set" as const,
              target: show.handle,
              name: "fallback",
              valueExpression: '"None"',
            },
          ],
        };
        const asked = await host.mutate(target, {
          context: context("3"),
          basis: show.basis,
          operation: "nf-edit",
          nfEdit,
        });
        expect(asked.status, JSON.stringify(asked)).toBe("confirmation-required");
        expect(asked.confirmation).toMatchObject({
          operationId: context("3").invocationId,
          reasons: ["removes-authored-objects"],
        });
        expect(asked.draft.dirty).toBe(false);
        expect(session.acceptedSnapshot().head.seq).toBe(base + 2);
        // The first edit reprinted the changed statement, so the fallback is now on several lines.
        expect(await appSource()).toMatch(/<p>\s*None\s*<\/p>/u);

        // The same edit with the relayed confirmation is saved from its retained plan.
        const confirmation = {
          assessmentId: asked.confirmation!.assessmentId,
          reasons: asked.confirmation!.reasons as AuthoringConfirmationV3["reasons"],
        };
        const approved = await host.mutate(target, {
          context: context("4"),
          basis: show.basis,
          operation: "nf-edit",
          nfEdit,
          confirmation,
        });
        expect(approved.status, JSON.stringify(approved)).toBe("saved");
        expect(session.acceptedSnapshot().head.seq).toBe(base + 3);
        // The approved invocation prepares the same request once, and its consented plan keeps that preparation:
        // the save commits it without preparing again.
        expect(executes.templateFill).toHaveBeenCalledTimes(3);
        expect(executes.templateFill.mock.calls[2]![0]).toEqual(
          executes.templateFill.mock.calls[1]![0],
        );
        expect(await appSource()).toContain('fallback="None"');
        expect(await appSource()).not.toMatch(/<p>\s*None\s*<\/p>/u);

        // A move among <main>'s children goes through the same gate and is saved.
        const heading = await element("<h1");
        const main = await element("<main");
        const moved = await host.mutate(target, {
          context: context("5"),
          basis: heading.basis,
          operation: "nf-edit",
          nfEdit: {
            operations: [
              {
                kind: "jsx.move",
                target: heading.handle,
                parent: main.handle,
                placement: { kind: "last" },
              },
            ],
          },
        });
        expect(moved.status, JSON.stringify(moved)).toBe("saved");
        expect(moved.modules).toMatchObject([{ path: HOME_PAGE_PATH }]);
        expect(session.acceptedSnapshot().head.seq).toBe(base + 4);
        expect(await appSource()).toMatch(
          /<\/Show>\s*<h1 class="text-lg">\s*Welcome home!\s*<\/h1>\s*<\/main>/u,
        );
        expect(executes.templateFill).toHaveBeenCalledTimes(4);
      } finally {
        await filler.close();
      }
    });
  }, 600_000);

  // Its refusals (KST_COLLECTION_FIELD_ADD_REFUSED, KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE) are the filler's: project-template-fill.test.ts "host collection field adds".
  it("gates a host collection field add on a hand-written collection, keeping every other statement as written", async () => {
    const session = await owner();
    const base = session.acceptedSnapshot().head.seq;
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const filler = templateFills.createProjectTemplateFillerV1({
        templates: {
          library: libraryTemplateRecords(),
          serving: createProjectCatalogServing().servingProjection,
          catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        },
        history: session.acceptedHistory,
        currentSnapshot: () => session.acceptedSnapshot(),
        acceptedNormProject: (snapshot) =>
          readProjectAcceptedNormV1(
            { host: final.host, derivationContext: final.derivationContext },
            snapshot,
          ),
        normalize: (files) =>
          normalizeProjectSourcesForDerive(
            files.filter((file) => isCanonicalProjectModulePath(file.path)),
            {
              catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
              authorImportableMembership: acceptedSourceAuthorImportableMembership(),
              nodeBuiltinImports: "admitted",
            },
          ),
      });
      try {
        const adapter = createProjectSourceTargetAdapterV1({
          entryModule: "src/app.tsx",
          host: final.host,
          history: session.acceptedHistory,
          derivationContext: final.derivationContext,
          deliver: async () => {},
          templates: filler,
        });
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
        const context = (digit: string) => ({
          revision: 1 as const,
          transport: "mcp" as const,
          invocationId: `ati1_b3:${`d${digit}`.repeat(16)}` as const,
          attachment: { revision: 1 as const, client: "other" as const, key: "collections" },
        });
        const sourceOf = async (path: string) =>
          (await adapter.snapshot()).files.find((file) => file.path === path)!.source;
        const seeded = await coordinator.mutate({
          invocationId: context("1").invocationId,
          attachmentKey: "collections",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "write",
                path: "src/schema.ts",
                source: `import { collection } from "karst/db";
  // who is on the team
export const Teams = collection("teams", { label: { type: "text" } });
export const People = collection("people", { name: { type: "text", required: true } });
export const limit = 10;
`,
              },
            ],
          },
        });
        expect(seeded.status, JSON.stringify(seeded)).toBe("saved");

        // The edit goes through the gate's project-operations arm and ordinary admission, and is saved.
        const add = {
          kind: "collection.field.add" as const,
          module: { kind: "module" as const, path: "src/schema.ts" },
          collection: "people",
        };
        const added = await host.mutate(target, {
          context: context("2"),
          basis: (await adapter.snapshot()).basis,
          operation: "nf-edit",
          nfEdit: {
            operations: [
              {
                ...add,
                fields: [
                  { name: "phone", type: "text" },
                  { name: "age", type: "number", required: true, default: 0 },
                  { name: "team", type: "relationship", collection: "teams" },
                ],
              },
            ],
          },
        });
        expect(added.status, JSON.stringify(added)).toBe("saved");
        expect(added.modules).toMatchObject([{ path: "src/schema.ts" }]);
        expect(session.acceptedSnapshot().head.seq).toBe(base + 2);
        // The accepted source: the new fields last and in order, every other statement as it was written.
        const schema = await sourceOf("src/schema.ts");
        expect(schema.replace(/\s+/gu, " ")).toContain(
          'export const People = collection("people", { name: { type: "text", required: true }, phone: { type: "text" }, ' +
            'age: { type: "number", required: true, default: 0 }, team: { type: "relationship", collection: "teams" } });',
        );
        expect(schema).toContain(
          '// who is on the team\nexport const Teams = collection("teams", { label: { type: "text" } });\n',
        );
        expect(schema).toContain("export const limit = 10;\n");
      } finally {
        await filler.close();
      }
    });
  }, 600_000);

  // The classifier saves its several-targets round as one such batch.
  it("gates a host batch of updates and element edits: three kinds as one revision, a refusal that leaves the head unchanged, and a conflict resolved and approved as a whole", async () => {
    const session = await owner();
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const filler = templateFills.createProjectTemplateFillerV1({
        templates: {
          library: libraryTemplateRecords(),
          serving: createProjectCatalogServing().servingProjection,
          catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        },
        history: session.acceptedHistory,
        currentSnapshot: () => session.acceptedSnapshot(),
        acceptedNormProject: (snapshot) =>
          readProjectAcceptedNormV1(
            { host: final.host, derivationContext: final.derivationContext },
            snapshot,
          ),
        normalize: (files) =>
          normalizeProjectSourcesForDerive(
            files.filter((file) => isCanonicalProjectModulePath(file.path)),
            {
              catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
              authorImportableMembership: acceptedSourceAuthorImportableMembership(),
              nodeBuiltinImports: "admitted",
            },
          ),
      });
      try {
        const adapter = createProjectSourceTargetAdapterV1({
          entryModule: "src/app.tsx",
          host: final.host,
          history: session.acceptedHistory,
          derivationContext: final.derivationContext,
          deliver: async () => {},
          templates: filler,
        });
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
        const context = (digits: string) => ({
          revision: 1 as const,
          transport: "mcp" as const,
          invocationId:
            `ati1_b3:${(digits.length === 1 ? `e${digits}` : digits).repeat(16)}` as const,
          attachment: { revision: 1 as const, client: "other" as const, key: "sets" },
        });
        const sourceOf = async (path: string) =>
          (await adapter.snapshot()).files.find((file) => file.path === path)!.source;
        const seq = () => session.acceptedSnapshot().head.seq;
        // The opening's acceptance reaches SQLite with its deferred commit; a source read before that is a history gap (KST_HISTORY_INTEGRITY_FAILED).
        await expect
          .poll(
            async () =>
              (
                await session.acceptedHistory.loadAcceptedRevision(
                  session.acceptedSnapshot().accepted,
                )
              ).kind,
            { timeout: 30_000, interval: 50 },
          )
          .toBe("loaded");
        const seeded = await coordinator.mutate({
          invocationId: context("1").invocationId,
          attachmentKey: "sets",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "replace",
                path: HOME_PAGE_PATH,
                replacements: [
                  {
                    oldText: await sourceOf(HOME_PAGE_PATH),
                    newText: `import { Show } from "solid-js";
const rows = ["a", "b"];
export default function Home() {
  return <main><h1 class="old">Projects</h1><Show when={rows.length > 0} fallback={<p>None</p>}><em>Some</em></Show></main>;
}
`,
                  },
                ],
              },
            ],
          },
        });
        expect(seeded.status, JSON.stringify(seeded)).toBe("saved");
        // An assembly with a collection and two pages, and a list of the same collection outside it.
        const title = { name: "title", type: "text" },
          status = { name: "status", type: "enum", values: ["open", "closed"] },
          note = { name: "note", type: "text" };
        /**
         * A fill whose new inline server functions read the database but, with no owner field, not
         * `currentUser()`: the fill folds that read away, so admission asks for no auth widening.
         */
        const widened = async (
          digits: readonly [string, string],
          request: Omit<
            Parameters<typeof coordinator.mutate>[0],
            "invocationId" | "attachmentKey" | "confirmation"
          >,
        ) => {
          const saved = await coordinator.mutate({
            invocationId: context(digits[0]).invocationId,
            attachmentKey: "sets",
            ...request,
          } as Parameters<typeof coordinator.mutate>[0]);
          expect(saved).not.toHaveProperty("confirmation");
          return saved;
        };
        const crud = await widened(["2", "20"], {
          operation: "catalog-instance-create-set",
          templateFills: [
            {
              blueprint: "CRUD",
              params: { collection: "issues", titleField: "title", fields: [title] } as never,
            },
          ],
        });
        expect(crud.status, JSON.stringify(crud)).toBe("saved");
        const standalone = await widened(["3", "30"], {
          operation: "fill-template",
          templateFill: {
            template: { library: "RecordList" },
            name: "IssueList",
            placement: { kind: "new-module", path: "src/IssueList.tsx" },
            fills: { ...LIST_FILLS, collection: { kind: "literal", value: "issues" } },
          },
        });
        expect(standalone.status, JSON.stringify(standalone)).toBe("saved");
        const instances = async () => {
          const listed = (await coordinator.instances("sets", { kind: "list" })).result;
          if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
          return listed.instances;
        };
        const recordOf = async (id: string) => {
          const read = (await coordinator.instances("sets", { kind: "read", id })).result;
          if (read.kind !== "read") throw new Error(JSON.stringify(read));
          expect(read.instance.status.integrity, id).toBe("clean");
          return read.instance.record;
        };
        const paramsOf = async (id: string) => {
          const read = (await coordinator.instances("sets", { kind: "assembly-read", id })).result;
          if (read.kind !== "assembly") throw new Error(JSON.stringify(read));
          expect(read.assembly.integrity).toBe("clean");
          return read.assembly.params;
        };
        const rows = await instances();
        const list = rows.find((row) => row.name === "IssueList")!;
        const collection = rows.find((row) => row.assembly?.part === "collection")!;
        const assembly = collection.assembly!.id;
        /** The node handle of the accepted element whose source starts with `opening`, and the accepted basis. */
        const element = async (opening: string) => {
          const observed = await host.observe(target, "sets", "accepted");
          const fact = observed.semantic?.rows.find(
            (row) =>
              row.row.kind === "element" &&
              // The starter's entry has its own `<Show>`; these edits target the home page.
              row.coverage.path === HOME_PAGE_PATH &&
              row.source.startsWith(opening),
          );
          if (fact === undefined) throw new Error(`No accepted element ${opening}`);
          return {
            basis: observed.basis,
            handle: {
              kind: "node" as const,
              path: fact.coverage.path,
              id: fact.row.contentId,
              occurrence: fact.row.occurrencePath.map((step) => step.index),
            },
          };
        };
        const sorted = (value: boolean) => ({
          kind: "instance.update" as const,
          id: list.id,
          changes: { fills: { sortDescending: { kind: "literal" as const, value } } },
        });
        const group = (
          params: Record<string, unknown>,
          resolutions?: Record<string, "keep" | "take">,
        ) => ({
          kind: "assembly.update" as const,
          id: assembly,
          changes: {
            params: params as never,
            ...(resolutions === undefined ? {} : { resolutions }),
          },
        });

        /**
         * A request saved through approval. With removals confirmed, admission asks before a request that removes an
         * authored site (here the `<Show>` fallback's `<p>`). One approval covers the whole request, the catalog
         * entries included, and exactly one revision follows it.
         */
        const approved = async (
          digits: readonly [string, string],
          request: Omit<Parameters<typeof host.mutate>[1], "context" | "confirmation">,
        ) => {
          const at = seq();
          const asked = await host.mutate(target, { context: context(digits[0]), ...request });
          expect(asked.status, JSON.stringify(asked)).toBe("confirmation-required");
          expect(asked.confirmation).toMatchObject({
            operationId: context(digits[0]).invocationId,
            reasons: ["removes-authored-objects"],
          });
          expect(asked.draft.dirty).toBe(false);
          expect(seq()).toBe(at);
          const result = await host.mutate(target, {
            context: context(digits[1]),
            ...request,
            confirmation: {
              assessmentId: asked.confirmation!.assessmentId,
              reasons: asked.confirmation!.reasons as AuthoringConfirmationV3["reasons"],
            },
          });
          expect(result.status, JSON.stringify(result)).toBe("saved");
          expect(seq()).toBe(at + 1);
          return result;
        };

        // Three entries of three kinds are one revision. The home page's element is edited for every place it renders.
        const before = seq();
        const h1 = await element("<h1");
        const classed = {
          kind: "nf-edit" as const,
          nfEdit: {
            operations: [
              {
                kind: "jsx.property.set" as const,
                target: h1.handle,
                name: "class",
                valueExpression: '"text-lg"',
              },
            ],
            scope: "all" as const,
          },
        };
        // The catalog entries regenerate their components, whose elements are headed by package imports; those
        // elements pair with their accepted sites, so nothing is removed and admission does not ask.
        const saved = await host.mutate(target, {
          context: context("40"),
          basis: h1.basis,
          operation: "application-write",
          applicationWrite: {
            operations: [classed, sorted(true), group({ fields: [title, status] })],
          },
        });
        expect(saved.status, JSON.stringify(saved)).toBe("saved");
        expect(saved.application?.entries).toEqual([
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
          { index: 2, outcome: "changed" },
        ]);
        expect(seq()).toBe(before + 1);
        // Read back from accepted source.
        expect(await sourceOf(HOME_PAGE_PATH)).toContain('<h1 class="text-lg">');
        expect((await recordOf(list.id)).fills.sortDescending).toEqual({
          kind: "literal",
          value: true,
        });
        expect(await paramsOf(assembly)).toMatchObject({ fields: [title, status] });
        expect((await recordOf(collection.id)).fills.fields).toMatchObject({
          value: { status: { type: "enum" } },
        });
        for (const row of await instances()) await recordOf(row.id);

        // A refusal of a later entry refuses the set: the head and its source stay as they were.
        const app = await sourceOf(HOME_PAGE_PATH);
        const again = await element("<h1");
        const refused = await host.mutate(target, {
          context: context("5"),
          basis: again.basis,
          operation: "application-write",
          applicationWrite: {
            operations: [
              {
                ...classed,
                nfEdit: {
                  ...classed.nfEdit,
                  operations: [
                    {
                      ...classed.nfEdit.operations[0]!,
                      target: again.handle,
                      valueExpression: '"text-xl"',
                    },
                  ],
                },
              },
              { kind: "instance.update", id: "i:none", changes: { fills: {} } },
            ],
          },
        });
        expect(refused, JSON.stringify(refused)).toMatchObject({
          status: "refused",
          diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
          application: { entries: [{ index: 1, outcome: "refused" }] },
        });
        expect(seq()).toBe(before + 1);
        expect(await sourceOf(HOME_PAGE_PATH)).toBe(app);

        // The collection part takes a field of its own, recorded as its override of the fields parameter.
        const own = await host.mutate(target, {
          context: context("6"),
          basis: (await adapter.snapshot()).basis,
          operation: "catalog-instance-update",
          instanceId: collection.id,
          catalogChanges: {
            fills: {
              fields: {
                kind: "literal",
                value: {
                  title: { type: "text" },
                  status: { type: "enum", values: ["open", "closed"] },
                  note: { type: "text" },
                },
              },
            },
            override: true,
          },
        });
        expect(own.status, JSON.stringify(own)).toBe("saved");
        expect(Object.keys((await recordOf(collection.id)).overrides ?? {})).toEqual([
          "root/fields",
        ]);
        expect(seq()).toBe(before + 2);
        // The assembly entry's parameter reaches the override: the conflict names it by its submitted index.
        const show = await element("<Show");
        const fallback = {
          kind: "nf-edit" as const,
          nfEdit: {
            operations: [
              {
                kind: "jsx.property.set" as const,
                target: show.handle,
                name: "fallback",
                valueExpression: '"None"',
              },
            ],
            scope: "all" as const,
          },
        };
        const fields = [title, status, note];
        const conflict = await host.mutate(target, {
          context: context("7"),
          basis: show.basis,
          operation: "application-write",
          applicationWrite: { operations: [sorted(true), group({ fields }), fallback] },
        });
        expect(conflict, JSON.stringify(conflict)).toMatchObject({
          status: "refused",
          diagnostics: [
            {
              code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
              repair: {
                id: "resolve-assembly-override",
                params: { part: "collection", address: "root/fields", options: ["keep", "take"] },
              },
            },
          ],
          application: { entries: [{ index: 1, outcome: "refused" }] },
        });
        expect(seq()).toBe(before + 2);
        // The same set with that entry's resolutions is approved and saved as one revision. The list entry
        // changes too: its refill derives colors from the open and closed status values the override gave.
        const resolved = await approved(["80", "81"], {
          basis: show.basis,
          operation: "application-write",
          applicationWrite: {
            operations: [
              sorted(true),
              group({ fields }, { "collection:root/fields": "take" }),
              fallback,
            ],
          },
        });
        expect(resolved.application?.entries).toEqual([
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
          { index: 2, outcome: "changed" },
        ]);
        expect(seq()).toBe(before + 3);
        expect(await sourceOf(HOME_PAGE_PATH)).toContain('fallback="None"');
        expect(await paramsOf(assembly)).toMatchObject({ fields });
        expect(await recordOf(collection.id)).not.toHaveProperty("overrides");
        for (const row of await instances()) await recordOf(row.id);

        // A removal of the caller's own beside a covered update: the type error it leaves in Home (a
        // `<Show>` with no `when`) is the caller's to repair, not generated template code.
        const shown = await element("<Show");
        const untyped = await host.mutate(target, {
          context: context("9"),
          basis: shown.basis,
          operation: "application-write",
          applicationWrite: {
            operations: [
              sorted(false),
              {
                kind: "nf-edit",
                nfEdit: {
                  operations: [{ kind: "jsx.property.remove", target: shown.handle, name: "when" }],
                  scope: "all",
                },
              },
            ],
          },
        });
        expect(untyped.status, JSON.stringify(untyped)).toBe("refused");
        expect(untyped.diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "KST_TYPE_ERROR",
              fault: "user",
              repair: expect.objectContaining({
                id: "resolve-type-error",
                params: expect.objectContaining({ candidateFile: HOME_PAGE_PATH }),
              }),
            }),
          ]),
        );
        expect(seq()).toBe(before + 3);
      } finally {
        await filler.close();
      }
    });
  }, 600_000);

  const withCoordinator = async (use: CoordinatorUse) => withProjectCoordinator(await owner(), use);

  it("saves an application_write with the supplied revision title, also from a replayed plan", async () => {
    await withCoordinator(async (coordinator, session) => {
      const saved = await coordinator.mutate({
        invocationId: `ati1_b3:${"7".repeat(32)}`,
        attachmentKey: "titled",
        operation: "application-write",
        applicationWrite: { operations: [{ kind: "area.create", slug: "billing" }] },
        metadata: { title: "Add billing", description: "x" },
      });
      expect(saved.status, JSON.stringify(saved)).toBe("saved");
      expect(
        await session.acceptedHistory.readInitialRevisionAnnotation(
          session.acceptedSnapshot().accepted,
        ),
      ).toMatchObject({ title: "Add billing", titleSource: "supplied", description: "x" });
    });
  }, 600_000);

  // Beside the Badge case of the first test: a generic composite's prop type is checked, not `any`.
  it("refuses KST_TYPE_ERROR for a generic catalog composite given a field entry its type lacks", async () => {
    await withCoordinator(async (coordinator, session) => {
      const before = session.acceptedSnapshot().head.seq;
      const drafted = await coordinator.mutate({
        invocationId: `ati1_b3:${"ca".repeat(16)}`,
        attachmentKey: "generic-composite",
        draftOnly: true,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [
            {
              kind: "write",
              path: "src/BadForm.tsx",
              source:
                'import { CreateRecordForm } from "karst/catalog";\nexport default function BadForm() { return <CreateRecordForm label="x" fields={[{ name: "title" }]} run={async () => undefined} />; }\n',
            },
          ],
        },
      });
      expect(drafted.status, JSON.stringify(drafted)).toBe("drafted");
      const checked = await coordinator.mutate({
        invocationId: `ati1_b3:${"cb".repeat(16)}`,
        attachmentKey: "generic-composite",
        operation: "accept-draft",
      });
      expect(checked.status, JSON.stringify(checked)).toBe("refused");
      expect(checked.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_TYPE_ERROR",
          message: expect.stringMatching(/not assignable to type 'CreateRecordField'.*label/su),
          repair: expect.objectContaining({
            params: expect.objectContaining({ tsCode: 2322, candidateFile: "src/BadForm.tsx" }),
          }),
        }),
      ]);
      expect(session.acceptedSnapshot().head.seq).toBe(before);
    });
  }, 600_000);

  /** This runtime asks for confirmations; a save that asks is relayed its confirmation once. */
  const confirmed =
    (coordinator: ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>) =>
    async (request: Parameters<typeof coordinator.mutate>[0], retry: string) => {
      const asked = await coordinator.mutate(request);
      if (asked.status !== "confirmation-required") return asked;
      return coordinator.mutate({
        ...request,
        invocationId: `ati1_b3:${retry.repeat(32)}`,
        confirmation: {
          assessmentId: asked.confirmation!.assessmentId,
          reasons: asked.confirmation!.reasons as AuthoringConfirmationV3["reasons"],
        },
      } as never);
    };
  const applicationWrite = (id: string, operations: readonly object[]) =>
    ({
      invocationId: `ati1_b3:${id.repeat(32)}`,
      attachmentKey: "bugs-1403",
      operation: "application-write",
      applicationWrite: { operations },
    }) as never;

  // The catalog's template-literal-fills test type-checks a re-implementation of the fold; this
  // one type-checks what the real fill and `foldTemplateDecisions` print, through the gate.
  it("saves TaskArea and CRUD with their settings each flipped, all flipped and every text set: the folded fills type-check", async () => {
    const toggles = {
      withDueDate: true,
      withNotes: false,
      withPriority: true,
      withEdit: true,
      withRecordPage: true,
      createTitleOnly: false,
      inlineCreate: false,
    };
    const flipped = Object.fromEntries(Object.entries(toggles).map(([name, on]) => [name, !on]));
    const settings: Record<string, unknown>[] = [
      {},
      ...Object.keys(toggles).map((name) => ({ [name]: flipped[name] })),
      flipped,
      {
        title: "Todos",
        description: "What to do",
        createLabel: "Add todo",
        labels: { title: "Todo", dueDate: "Due", status: "State" },
        listPath: "/todos",
        createTitleOnly: true,
        inlineCreate: true,
        width: "wide",
        headingSize: "large",
        eyebrow: "Today",
        footer: "Saved as you go.",
      },
    ];
    const recipe = (letter: string, params: Record<string, unknown>) => ({
      kind: "recipe.expand",
      recipe: "TaskArea",
      params: { area: `tasks-${letter}`, collection: `todo${letter}`, ...params },
    });
    const crud = (letter: string, params: Record<string, unknown>) => ({
      kind: "assembly.create",
      blueprint: "CRUD",
      area: `crm-${letter}`,
      params: {
        collection: `clients${letter}`,
        titleField: "name",
        fields: [
          { name: "name", type: "text", required: true },
          { name: "stage", type: "enum", values: ["lead", "won"], required: true, default: "lead" },
          { name: "notes", type: "text", multiline: true },
        ],
        ...params,
      },
    });
    const writes = [
      ...settings.map((params) => (letter: string) => recipe(letter, params)),
      ...[
        { inlineCreate: true },
        { createFields: ["notes", "name"] },
        {
          labels: { name: "Client", stage: "Phase", notes: "Remarks" },
          createFields: ["name"],
          inlineCreate: true,
          createLabel: "Add client",
        },
      ].map((params) => (letter: string) => crud(letter, params)),
    ];
    await withCoordinator(async (coordinator) => {
      const refused: unknown[] = [];
      for (const [index, write] of writes.entries()) {
        const letter = "abcdefghijklmnop"[index]!;
        const params = write(letter);
        // This describe's tests share one history: an id of one repeated digit is taken.
        const id = (kind: string) => `ati1_b3:${kind}${index.toString(16).padStart(31, "0")}`;
        const request = {
          invocationId: id("a"),
          attachmentKey: "task-area-settings",
          operation: "application-write",
          applicationWrite: { operations: [params] } as never,
        };
        const asked = await coordinator.mutate(request as never);
        const made =
          asked.status === "confirmation-required"
            ? await coordinator.mutate({
                ...request,
                invocationId: id("b"),
                confirmation: {
                  assessmentId: asked.confirmation!.assessmentId,
                  reasons: asked.confirmation!.reasons as AuthoringConfirmationV3["reasons"],
                },
              } as never)
            : asked;
        if (made.status !== "saved") refused.push({ params, made });
      }
      expect(refused, JSON.stringify(refused)).toEqual([]);
    });
  }, 600_000);

  // Every optional Dashboard param left out, each toggle flipped, and every param given: the
  // folded page type-checks. The first write is a live run's: CRUD and a bare Dashboard together.
  it("saves Dashboard with its optional params left out, each toggle flipped and every param given: the folded page type-checks", async () => {
    const fields = [
      { name: "title", type: "text", required: true },
      { name: "status", type: "enum", values: ["open", "resolved"], required: true },
      { name: "priority", type: "enum", values: ["low", "urgent"], required: true },
      { name: "createdAt", type: "date", stampWhen: "create" },
    ];
    const dashboard = (letter: string, params: Record<string, unknown>) => ({
      kind: "assembly.create",
      blueprint: "Dashboard",
      area: `desk-${letter}`,
      params: { collection: "tickets", titleField: "title", ...params },
    });
    const writes: ((letter: string) => readonly object[])[] = [
      (letter) => [
        {
          kind: "assembly.create",
          blueprint: "CRUD",
          area: "tickets",
          params: { collection: "tickets", titleField: "title", fields },
        },
        dashboard(letter, {}),
      ],
      ...["withList", "withCreate", "withEdit", "listDescending"].map(
        (toggle) => (letter: string) => [dashboard(letter, { [toggle]: false })],
      ),
      (letter) => [
        dashboard(letter, {
          withList: false,
          withCreate: false,
          withEdit: false,
          chartField: "status",
        }),
      ],
      (letter) => [
        dashboard(letter, {
          title: "Support overview",
          description: "The ticket queue.",
          counts: [
            { label: "Open", where: { status: { equals: "open" } }, description: "Waiting" },
            { label: "All tickets" },
          ],
          chartField: "createdAt",
          chartKind: "donut",
          chartBucket: "week",
          chartWhere: { status: { equals: "open" } },
          chartTitle: "Open tickets by week",
          listTitle: "Latest tickets",
          listSortField: "createdAt",
          listDescending: false,
          listLimit: 5,
          listColumns: [
            { key: "title", header: "Title" },
            { key: "status", header: "Status" },
          ],
          createLabel: "Add ticket",
        }),
      ],
    ];
    await withCoordinator(async (coordinator) => {
      const refused: unknown[] = [];
      for (const [index, operations] of writes.entries()) {
        const letter = "abcdefghijklmnop"[index]!;
        // This describe's tests share one history: an id of one repeated digit is taken.
        const id = (kind: string) => `ati1_b3:${kind}${index.toString(16).padStart(31, "0")}`;
        const request = {
          invocationId: id("c"),
          attachmentKey: "dashboard-settings",
          operation: "application-write",
          applicationWrite: { operations: operations(letter) } as never,
        };
        const asked = await coordinator.mutate(request as never);
        const made =
          asked.status === "confirmation-required"
            ? await coordinator.mutate({
                ...request,
                invocationId: id("d"),
                confirmation: {
                  assessmentId: asked.confirmation!.assessmentId,
                  reasons: asked.confirmation!.reasons as AuthoringConfirmationV3["reasons"],
                },
              } as never)
            : asked;
        if (made.status !== "saved") refused.push({ operations: operations(letter), made });
      }
      expect(refused, JSON.stringify(refused)).toEqual([]);
    });
  }, 600_000);

  // templates-first.tool-library.1 (2026-11-27, frame 1746): the row button added without
  // capacityField printed its capacity code unreachable but checked, reading `const total =
  // undefined`, and the gate refused 12 KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE.
  it("saves a CRUD row button added by assembly.update without capacityField: the folded page type-checks", async () => {
    await withCoordinator(async (coordinator) => {
      // This describe's tests share one history: ids of one repeated digit are taken.
      const id = (kind: string, index: number) =>
        `ati1_b3:${kind}${index.toString(16).padStart(31, "0")}`;
      const save = async (index: number, operations: readonly object[]) => {
        const request = {
          invocationId: id("e", index),
          attachmentKey: "row-button",
          operation: "application-write",
          applicationWrite: { operations },
        };
        const asked = await coordinator.mutate(request as never);
        return asked.status === "confirmation-required"
          ? coordinator.mutate({
              ...request,
              invocationId: id("f", index),
              confirmation: {
                assessmentId: asked.confirmation!.assessmentId,
                reasons: asked.confirmation!.reasons as AuthoringConfirmationV3["reasons"],
              },
            } as never)
          : asked;
      };
      const crud = await save(0, [
        {
          kind: "assembly.create",
          blueprint: "CRUD",
          area: "lending",
          params: {
            collection: "tools",
            fields: [
              { name: "name", type: "text", required: true },
              { name: "description", type: "text" },
            ],
            titleField: "name",
            withReadOnlyPage: true,
            readOnlyTitle: "Neighbourhood Tool Library",
            title: "Our Tools",
            readOnlyPresentation: "cards",
          },
        },
        {
          kind: "assembly.create",
          blueprint: "CRUD",
          area: "lending",
          params: {
            collection: "loans",
            fields: [
              { name: "tool", type: "relationship", collection: "tools", required: true },
              { name: "borrower", type: "text", required: true },
              { name: "dueDate", type: "date", required: true },
            ],
            titleField: "borrower",
            title: "Loans",
          },
        },
      ]);
      expect(crud.status, JSON.stringify(crud)).toBe("saved");
      const tools = (crud.application?.entries[0] as { assembly?: { id?: string } } | undefined)
        ?.assembly?.id;
      const borrow = await save(1, [
        {
          kind: "assembly.update",
          id: tools,
          changes: {
            params: {
              rowCreateCollection: "loans",
              rowCreateField: "toolId",
              rowCreateLabel: "Borrow",
              rowCreateConfirmation: "Loan recorded.",
            },
          },
        },
      ]);
      expect(borrow.status, JSON.stringify(borrow)).toBe("saved");
    });
  }, 600_000);

  // BUGS #1403 (2).
  it("saves the Comments recipe on a CRUD record page in a project with several collections (BUGS #1403)", async () => {
    await withCoordinator(async (coordinator) => {
      const write = confirmed(coordinator);
      const crud = await write(
        {
          invocationId: `ati1_b3:${"8".repeat(32)}`,
          attachmentKey: "bugs-1403",
          operation: "application-write",
          applicationWrite: {
            operations: [
              {
                kind: "assembly.create",
                blueprint: "CRUD",
                area: "crm",
                params: {
                  collection: "clients",
                  titleField: "name",
                  fields: [
                    { name: "name", type: "text", required: true },
                    { name: "email", type: "text" },
                  ],
                },
              },
            ],
          } as never,
        },
        "a",
      );
      expect(crud.status, JSON.stringify(crud)).toBe("saved");
      const record = (
        crud.application?.entries[0] as
          | { assembly?: { parts?: { record?: { id?: string } } } }
          | undefined
      )?.assembly?.parts?.record?.id;
      expect(record).toEqual(expect.any(String));
      // The record page a blueprint or recipe writes from host-issued fragments is library code
      // (`libraryPaths`), also beside the assembly record the batch writes: a type error in it is
      // the system's. Run alone, the CRUD is the project's first assembly, wraps `src/app.tsx` in
      // the shell and is `direct` (the page is in `trustedPaths`); after the file's earlier cases it
      // is `trusted`.
      const recordPage = "src/routes/clients/[id].tsx";
      const libraryCode = () => {
        const filled = executes.returned.mock.calls.map(([result]) => result);
        expect(filled.length).toBeGreaterThan(0);
        for (const result of filled)
          expect(result).toMatchObject({
            kind: "applied",
            libraryPaths: expect.arrayContaining([recordPage]),
          });
        executes.returned.mockClear();
      };
      libraryCode();
      const comments = await write(
        {
          invocationId: `ati1_b3:${"9".repeat(32)}`,
          attachmentKey: "bugs-1403",
          operation: "application-write",
          applicationWrite: {
            operations: [
              {
                kind: "recipe.expand",
                recipe: "Comments",
                params: { host: "clients", hostDetail: record },
              },
              {
                kind: "assembly.create",
                blueprint: "Dashboard",
                area: "crm",
                params: { collection: "clients", titleField: "name" },
              },
            ],
          } as never,
        },
        "b",
      );
      // The record page's `sort` cast once read `Parameters<typeof find>[0]["sort"]`, the sort over
      // every collection: with `clients` and the comments collection only `id` was a key, so
      // `[createdAt]` refused TS2353.
      expect(comments.status, JSON.stringify(comments)).toBe("saved");
      // The recipe's record page, written beside a blueprint create, is library code too.
      libraryCode();
    });
  }, 600_000);

  // BUGS #1403 (1).
  it("saves a CRUD collection added after a DataSource fill with sortField (BUGS #1403)", async () => {
    await withCoordinator(async (coordinator) => {
      const write = confirmed(coordinator);
      const L = (value: unknown) => ({ kind: "literal", value });
      const collection = await write(
        applicationWrite("c", [
          {
            kind: "instance.create",
            template: { library: "Collection" },
            fills: {
              name: L("projects"),
              fields: L({ title: { type: "text", required: true } }),
              title: L("title"),
            },
            placement: { kind: "new-module", path: "src/projects.ts" },
          },
        ]),
        "d",
      );
      expect(collection.status, JSON.stringify(collection)).toBe("saved");
      const source = await write(
        applicationWrite("e", [
          {
            kind: "instance.create",
            template: { library: "DataSource" },
            fills: {
              collection: L("projects"),
              // Left out, sortField folds the sort to `[]`; filled, the sort is
              // `[{ [sortField]: "asc" }]`, whose cast must hold over every collection.
              sortField: { kind: "field-path", path: ["title"] },
              views: {
                kind: "child-list",
                items: [{ template: { library: "BadgeElement" }, fills: {} }],
              },
            },
            // Under the starter's file pages the route's module is its route file.
            placement: {
              kind: "route",
              path: "src/routes/data-source/index.tsx",
              routePath: "/data-source",
            },
          },
        ]),
        "f",
      );
      expect(source.status, JSON.stringify(source)).toBe("saved");
      const crud = await write(
        applicationWrite("0", [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            area: "vendors",
            params: {
              collection: "vendors",
              titleField: "name",
              fields: [{ name: "name", type: "text", required: true }],
            },
          },
        ]),
        "1",
      );
      // Adding a collection re-checks the DataSource module; its `sort` cast once collapsed to
      // `{ id }` over several collections and refused TS2353.
      expect(crud.status, JSON.stringify(crud)).toBe("saved");
    });
  }, 600_000);
});

/** A page template that titles the document, as a generated page will (app-metadata R10). */
const TITLED_PAGE = (() => {
  const source = `import { Title } from "@solidjs/meta";
import { hole } from "karst/templates";
export function TitledPage() {
  const heading = hole<string>("heading");
  return <main><Title>{heading}</Title><h1>{heading}</h1></main>;
}
`;
  const prepared = prepareTemplate(
    normalizeLibraryTemplateModuleV1("templates/titled-page.tsx", source),
    "TitledPage",
    { templateOrigin: "library" },
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  return libraryTemplateRecordV1(prepared.table);
})();
// A fresh runtime: a page create places the app shell only while the project has none, and the
// gate's own filler serves the fixture template only when it is spied before the runtime starts.
describe("app metadata in the entry and a page (app-metadata S0)", () => {
  let fixture: HistorySourcedFixture | undefined;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
  let fillers: { mockRestore(): void } | undefined;
  beforeAll(async () => {
    const createFiller = templateFills.createProjectTemplateFillerV1;
    fillers = vi.spyOn(templateFills, "createProjectTemplateFillerV1").mockImplementation((ports) =>
      createFiller({
        ...ports,
        templates: { ...ports.templates, library: [...ports.templates.library, TITLED_PAGE] },
      }),
    );
    fixture = await historySourcedFixture({ opening: true });
    await installTestBuiltCatalog(fixture.root);
    const catalog = await installTypedCatalogDeclarations(fixture.root);
    fixture.installed = await installTestDependencies(fixture.root, catalog.edges, {
      declarationPackages: catalog.packages,
    });
    started = await startHistorySourcedRuntime(fixture);
  }, 300_000);
  afterAll(async () => {
    fillers?.mockRestore();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  });

  // K1: a page filled from a template that imports `Title`; its create places the shell. K3: the
  // starter entry's bare `provideApp(app)` call; `app` is typed by `import type { AppConfig } from
  // "karst/catalog"`, which the installed checker checks (a wrong field type refuses). The starters'
  // `<Title>` and `<Meta>` are siblings before `<Router>`, whose render-prop body is the root
  // `<Errored>`; the shell wraps that element (`jsx.replace`), so its nav sits outside the `Errored`.
  it("admits the metadata entry and a titled page, and places the shell inside the Router beside the entry's head tags", async () => {
    await waitForServed(started!.runtime, 0);
    const session = started!.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected project source owner");
    await withProjectCoordinator(session, async (coordinator, _session, adapter) => {
      const sourceOf = async (path: string) =>
        (await adapter.snapshot()).files.find((file) => file.path === path)!.source;
      const config = (name: string) =>
        `import type { AppConfig } from "karst/catalog";\n\nexport const app: AppConfig = { name: ${name}, description: "Track tasks." };\n`;
      const mistyped = await coordinator.mutate({
        invocationId: `ati1_b3:${"3".repeat(32)}`,
        attachmentKey: "metadata",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [{ kind: "write", path: "src/app-config.ts", source: config("1") }] },
      });
      // Held as a working draft with the checker's TS2322; the next write repairs it.
      expect(mistyped, JSON.stringify(mistyped)).toMatchObject({
        status: "drafted",
        diagnostics: [
          {
            code: "KST_TYPE_ERROR",
            repair: { params: { tsCode: 2322, candidateFile: "src/app-config.ts" } },
          },
        ],
      });
      const entry = await coordinator.mutate({
        invocationId: `ati1_b3:${"1".repeat(32)}`,
        attachmentKey: "metadata",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [{ kind: "write", path: "src/app-config.ts", source: config('"Task Tracker"') }],
        },
      });
      expect(entry.status, JSON.stringify(entry)).toBe("saved");
      const page = await coordinator.mutate({
        invocationId: `ati1_b3:${"2".repeat(32)}`,
        attachmentKey: "metadata",
        operation: "fill-template",
        templateFill: {
          template: { library: "TitledPage" },
          fills: { heading: { kind: "literal", value: "Tasks" } },
          placement: { kind: "route", path: "src/routes/tasks/index.tsx", routePath: "/tasks" },
        },
      });
      expect(page.status, JSON.stringify(page)).toBe("saved");
      const pageSource = await sourceOf("src/routes/tasks/index.tsx");
      expect(pageSource).toContain('import { Title } from "@solidjs/meta";');
      expect(pageSource).toMatch(/<Title>\s*\{heading\}\s*<\/Title>/u);
      expect(await sourceOf("src/app.tsx")).toMatch(
        /provideApp\(app\);\s*return \(\s*<>\s*<Title>\{app\.title \?\? app\.name \?\? "Karst"\}<\/Title>\s*<Show[\s\S]*<\/Show>\s*<Router>\s*\{\(props\) => <AppShell>\s*<Errored fallback=\{\(error, reset\) => <ErrorState error=\{error\(\)\} onRetry=\{reset\} \/>\}>\s*\{props\.children\}\s*<\/Errored>\s*<\/AppShell>\}\s*<\/Router>\s*<\/>/u,
      );
    });
  }, 600_000);
});
