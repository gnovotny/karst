import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { isCanonicalProjectModulePath, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { ownHelmClassifierTraceV1 } from "@karst/chat/protocol";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { createClassifierClient, defaultClassifierModel } from "@karst/classifier/client";
import { createClassifierController } from "@karst/classifier/controller";
import { classifierHost, projectClassifierCatalog } from "./helpers/classifier-catalog.js";
import type { ClassifierTurnInput } from "@karst/classifier/turn";
import { helmConfigurationPaths } from "../src/helm-configuration.js";
import { createPiModelRuntime, piModelsOver } from "../src/pi-service-operations.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";

// Live semantic qualification, never a routine or CI network dependency. The project supplies
// only Pi's TypeSafe credential; all source, history and host state below are isolated and read-only.
// KARST_CLASSIFIER_LIVE_PROJECT=/path/to/project pnpm exec vitest run packages/project-service/test/classifier-authoring-instructions.test.ts
const project = process.env.KARST_CLASSIFIER_LIVE_PROJECT;
async function liveHarness(existing = false) {
  const models = piModelsOver(
    await createPiModelRuntime(helmConfigurationPaths(project!, process.env)),
  );
  if ((await models.checkAuth("typesafe")) === undefined)
    throw new Error("Live classifier qualification requires a TypeSafe credential in Pi");
  let files = [
    { path: "src/app.tsx", source: "export default function App() { return <main>BLANK</main>; }" },
  ];
  const snapshot: ProjectSnapshotV3 = {
    revision: 3,
    accepted: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    },
    head: {
      sessionId: "classifier-live",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"c".repeat(32)}`,
    },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  };
  const normalize = (source: readonly { path: string; source: string }[]) =>
    normalizeProjectSourcesForDerive(
      source.filter((file) => isCanonicalProjectModulePath(file.path)),
      {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
        nodeBuiltinImports: "admitted",
      },
    );
  let normalized = await normalize(files);
  let filler: ReturnType<typeof createProjectTemplateFillerV1>;
  const makeFiller = () =>
    createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      currentSnapshot: () => snapshot,
      normalize,
      acceptedNormProject: async () => ({ kind: "available", project: normalized }),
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
  filler = makeFiller();
  if (existing) {
    const created = await filler.applySet({
      kind: "project",
      snapshot,
      fills: [
        {
          blueprint: "CRUD",
          params: {
            collection: "issues",
            titleField: "title",
            fields: [
              { name: "title", type: "text" },
              { name: "status", type: "enum", values: ["open", "closed"] },
              { name: "priority", type: "enum", values: ["low", "high"] },
              { name: "estimate", type: "number" },
              { name: "dueDate", type: "date" },
              { name: "description", type: "text" },
            ],
          },
        },
      ],
    });
    if (created.kind !== "applied") throw new Error(JSON.stringify(created));
    files = [...created.files];
    normalized = await normalize(files);
    await filler.close();
    filler = makeFiller();
  }
  const basis = { kind: "project", snapshot } as const;
  const at = {
    basis,
    draftBasis: basis,
    draft: { generation: 0, dirty: false, invalidated: false },
  };
  const session = async () => {
    const catalog = await filler.catalog({ kind: "project", snapshot, source: files });
    if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
    return catalog;
  };
  const host: SourceTargetToolHostV1 = {
    instances: async (_target, request) => ({
      ...at,
      result: (await session()).instances(request.query) as never,
    }),
    assemblies: async (_target, request) => ({
      ...at,
      result: (await session()).instances(request.query) as never,
    }),
    observe: async () => ({
      target: { kind: "project" },
      basis,
      draftBasis: basis,
      draft: { generation: 0, dirty: false, invalidated: false },
      files,
      acceptedFiles: files,
    }),
    mutate: async () => {
      throw new Error("Classification must not save source");
    },
    recover: async () => null,
  };
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    client: createClassifierClient({
      selection: () => ({ model: defaultClassifierModel("typesafe"), models }),
      egressAvailable: true,
    }),
    host: () => classifierHost(host),
    catalog: projectClassifierCatalog(() => filler),
    spellCheck: async () => false,
  });
  return { controller, close: () => filler.close() };
}

describe.skipIf(project === undefined || Boolean(process.env.CI))(
  "live classifier authoring instructions",
  () => {
    let controller: ReturnType<typeof createClassifierController>;
    let close: () => Promise<void>;
    beforeAll(async () => {
      ({ controller, close } = await liveHarness());
    });
    afterAll(async () => {
      await close?.();
    });

    const run = (message: string) =>
      controller.run({
        target: { kind: "project" },
        mode: "chat",
        route: "classifier-only",
        sessionId: "classifier-live",
        message,
        conversation: { entries: [], omitted: 0 },
        pending: null,
        signal: AbortSignal.timeout(60_000),
      });

    test.each([
      "Build an issue tracker where I can create, edit and remove issues and open each issue's own page. Ask me to define the fields before creating it.",
      "I need an issue tracker with create, edit, delete and individual issue pages. Before building it, check with me which fields each issue should have.",
    ])(
      "authoring questions reach the collection fields form: %s",
      async (message) => {
        const outcome = await run(message);
        expect(outcome.next, outcome.summary).toEqual({ kind: "pending" });
        expect(outcome.pending?.form, outcome.summary).toMatchObject({
          kind: "input",
          step: "fields",
        });
        const trace = ownHelmClassifierTraceV1(outcome.trace);
        expect(trace?.interpretations).toContain("blueprint CRUD");
        expect(trace?.selected).toHaveLength(1);
      },
      60_000,
    );

    test.each([
      "Build a form for users to enter an issue title and description, with Submit and Cancel.",
      "Build a form for users to enter an issue title and description, with Submit and Cancel. Ask me to define the fields before creating it.",
    ])(
      "application forms remain selected: %s",
      async (message) => {
        const outcome = await run(message);
        expect(ownHelmClassifierTraceV1(outcome.trace)?.interpretations, outcome.summary).toContain(
          "Form",
        );
        // These requests omit the template's result contract. Reaching that refusal proves Form
        // survived selection and coverage; it does not claim successful application-form creation.
        expect(outcome.next).toMatchObject({
          kind: "refused",
          diagnostic: {
            code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
            repair: { params: { reason: "missing-value", part: "result" } },
          },
        });
      },
      60_000,
    );
  },
);

describe.skipIf(project === undefined || Boolean(process.env.CI))(
  "live classifier existing collection fields",
  () => {
    let controller: ReturnType<typeof createClassifierController>;
    let close: () => Promise<void>;
    beforeAll(async () => {
      ({ controller, close } = await liveHarness(true));
    });
    afterAll(async () => {
      await close?.();
    });

    const runFields = async (message: string) => {
      const input: ClassifierTurnInput = {
        target: { kind: "project" },
        mode: "chat",
        route: "classifier-only",
        sessionId: "classifier-live",
        message,
        conversation: { entries: [], omitted: 0 },
        pending: null,
        signal: AbortSignal.timeout(60_000),
      };
      let outcome = await controller.run(input);
      if (outcome.pending?.form.kind === "input" && outcome.pending.form.step === "targets") {
        // Resolve an honest target tie through the same form answer a user supplies.
        expect(outcome.pending.form.optionLabels).toContainEqual(
          expect.objectContaining({ option: "col0", label: "fields of collection issues" }),
        );
        outcome = await controller.run({
          ...input,
          message: "Submitted the form",
          pending: { turnId: "pick-collection", request: input.message, pending: outcome.pending },
          answer: { turnId: "pick-collection", answer: { value: { targets: ["col0"] } } },
        });
      }
      return outcome;
    };

    test.each([
      ["Add optional text field notes to issues.", "notes"],
      [
        "Add an optional text field called notes to issues. Show it in the list, create form, both edit forms and detail view. Keep the existing fields and records.",
        "notes",
      ],
      ["Add an optional text field named customer notes to issues.", "customerNotes"],
    ])(
      "opens field confirmation: %s",
      async (message, name) => {
        const outcome = await runFields(message);
        expect(outcome.pending?.state, outcome.summary).toMatchObject({
          kind: "collection-fields",
          step: "rows",
        });
        expect(outcome.pending?.form).toMatchObject({
          kind: "input",
          values: {
            fields: [{ name, kind: "text" }],
          },
        });
      },
      60_000,
    );

    test.each([
      "Add optional text field notes to issues and rename description to summary.",
      "Add optional text field notes to issues and send an email whenever an issue is created.",
    ])(
      "uncovered work still refuses: %s",
      async (message) => {
        const outcome = await runFields(message);
        expect(outcome.next, outcome.summary).toMatchObject({
          kind: "refused",
          diagnostic: { code: "KST_CLASSIFIER_REQUEST_UNCOVERED" },
        });
      },
      60_000,
    );
  },
);
