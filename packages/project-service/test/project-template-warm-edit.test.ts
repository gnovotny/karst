import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { rm } from "node:fs/promises";
import { expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { changedModulesV1, writeProjectCatalogRecordsV1 } from "../src/catalog-record-writes.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
} from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";

// Both construction modes share one runtime; each builds its pages at its own paths.
it("admits a warm edit around a server arrow after ordinary-source and covered-fill page construction", async () => {
  const fixture = await historySourcedFixture({ opening: true });
  await installTestBuiltCatalog(fixture.root);
  fixture.installed = await installTestDependencies(fixture.root, TEST_KARST_SOLID_PEER_EDGES);
  const started = await startHistorySourcedRuntime(fixture);
  try {
    await waitForServed(started.runtime, 0);
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("No project session");
    await session.useAuthoring(async (final) => {
      const filler = createProjectTemplateFillerV1({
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
          target: { kind: "project" },
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const tasks = await coordinator.mutate({
          invocationId: `ati1_b3:${"1".repeat(32)}`,
          attachmentKey: "warm-edit",
          operation: "fill-template",
          templateFill: {
            template: { library: "Tasks" },
            fills: {},
            placement: { kind: "new-module", path: "src/Tasks.ts" },
          },
        });
        expect(tasks.status, JSON.stringify(tasks)).toBe("saved");
        let invocation = 2;
        const nextInvocation = () => `ati1_b3:${String(invocation++).padStart(32, "0")}` as const;
        for (const mode of ["ordinary source", "covered fill"] as const) {
          // The opening project's pages are files under src/routes, at each mode's own URL.
          const url = mode === "covered fill" ? "/covered-task" : "/ordinary-task";
          const listPath = `src/routes${url}/index.tsx`;
          const pages = [
            {
              template: { library: "CollectionPage" },
              fills: {
                collection: { kind: "literal", value: "task" },
                list: {
                  kind: "child-template",
                  template: { library: "RecordList" },
                  fills: {
                    titleField: { kind: "field-path", path: ["title"] },
                    detailField: { kind: "field-path", path: ["status"] },
                    sortDescending: { kind: "literal", value: false },
                    presentation: { kind: "literal", value: "table" },
                  },
                },
              },
              placement: { kind: "route", path: listPath, routePath: url },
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
              placement: {
                kind: "route",
                path: `src/routes${url}/[id].tsx`,
                routePath: `${url}/:id`,
              },
            },
          ] as const;
          if (mode === "covered fill") {
            for (const page of pages) {
              const saved = await coordinator.mutate({
                invocationId: nextInvocation(),
                attachmentKey: "warm-edit",
                operation: "fill-template",
                templateFill: page,
              });
              expect(saved.status, JSON.stringify(saved)).toBe("saved");
            }
          } else {
            const original = (await adapter.snapshot()).files;
            const filled = await filler.applySet({
              kind: "project",
              snapshot: session.acceptedSnapshot(),
              fills: pages,
            });
            expect(filled.kind, JSON.stringify(filled)).toBe("applied");
            if (filled.kind !== "applied") throw new Error("No page source");
            // The host stores the records a fill's text names before saving it, as a project write does.
            await writeProjectCatalogRecordsV1(
              session.acceptedHistory,
              changedModulesV1(filled.executed.outcome),
            );
            const saved = await coordinator.mutate({
              invocationId: nextInvocation(),
              attachmentKey: "warm-edit",
              adapter: SOURCE_EDIT_ADAPTER_V2,
              request: {
                files: filled.files
                  .filter((file) => !file.path.endsWith(".css"))
                  .map((file) => {
                    const previous = original.find((row) => row.path === file.path);
                    return previous === undefined
                      ? { kind: "write", ...file }
                      : {
                          kind: "replace",
                          path: file.path,
                          replacements: [{ oldText: previous.source, newText: file.source }],
                        };
                  }),
              },
            });
            expect(saved.status, JSON.stringify(saved)).toBe("saved");
          }
          const source = (await adapter.snapshot()).files.find(
            (file) => file.path === listPath,
          )!.source;
          // The list member reads its loader beside the loader's server arrow: the edit renders the
          // first row's title in a table of its own before RecordListView.
          const loadName = source.match(/const (load\d*) = withLiveRefresh\(/u)?.[1];
          expect(loadName, source).toBeDefined();
          const opening = /^  return \(\n    <RecordListView /mu;
          const closing = /presentation="table" \/>\n  \);/u;
          expect(source, source).toMatch(opening);
          expect(source, source).toMatch(closing);
          const solidImport = /^import \{([^}]*)\} from "solid-js";$/mu;
          const changed = (
            solidImport.test(source)
              ? source.replace(solidImport, 'import {$1, createMemo } from "solid-js";')
              : `import { createMemo } from "solid-js";\n${source}`
          )
            .replace(
              opening,
              `  const first = createMemo(async () => (await ${loadName!}("", {})).rows[0]);\n  return (\n    <><table><tbody><tr><td>{first()?.title as string}</td></tr></tbody></table><RecordListView `,
            )
            .replace(closing, 'presentation="table" /></>\n  );');
          const edited = await coordinator.mutate({
            invocationId: nextInvocation(),
            attachmentKey: "warm-edit",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [
                {
                  kind: "replace",
                  path: listPath,
                  replacements: [{ oldText: source, newText: changed }],
                },
              ],
            },
          });
          expect(edited.status, `${mode}: ${JSON.stringify(edited)}`).toBe("saved");
        }
      } finally {
        await filler.close();
      }
    });
  } finally {
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 300_000);
