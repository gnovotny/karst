// A new-collection request over the real project template filler and the library CRUD blueprint:
// the classifier offers CRUD as a new collection, and its optional `rowCreateCollection` parameter
// is not a second collection to name (`newCollectionBlueprint`).
import { afterAll, expect, test } from "vitest";

import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type {
  SourceTargetToolHostV1,
  SourceTargetToolObservationV1,
} from "@karst/authoring-surface/source-target-tools";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { createClassifierController } from "@karst/classifier/controller";
import { isCanonicalProjectModulePath } from "@karst/nf-core";

import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { LibraryTemplateRecordV1 } from "../src/library-templates.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { FIXTURE_CATALOG_RECORDS, readFixtureCatalogRecords } from "./catalog-record-fixture.js";
import { classifierHost, projectClassifierCatalog } from "./helpers/classifier-catalog.js";
import { scriptedClassifier, SELECTOR, turn } from "./helpers/classifier-program-harness.js";

const SNAPSHOT = {
  revision: 3,
  accepted: { ...SELECTOR },
  head: { sessionId: "crud", walEpoch: "epoch", seq: 0, projectId: `npr2_b3:${"c".repeat(32)}` },
  derivationContextId: `dc1_b3:${"d".repeat(32)}`,
} as unknown as ProjectSnapshotV3;
const BASIS = { kind: "project", snapshot: SNAPSHOT } as unknown as SourceTargetBasisV1;
type Sources = readonly { readonly path: string; readonly source: string }[];
const FILES: Sources = [
  {
    path: "src/app.tsx",
    source:
      'import { createRouter } from "@solidjs/router";\n' +
      "export function Home() { return <main><h1>Home</h1></main>; }\n" +
      'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
      "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
  },
  {
    path: "src/schema.ts",
    source:
      'import { collection } from "karst/db";\n' +
      'export const Projects = collection("projects", { title: { type: "text", required: true } });\n',
  },
];
const UTF8 = new TextEncoder();

const normalize = (source: Sources) =>
  normalizeProjectSourcesForDerive(
    source.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );

const accepted = normalize(FILES);
const filler = createProjectTemplateFillerV1({
  templates: {
    library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
    serving: createProjectCatalogServing().servingProjection,
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
  },
  currentSnapshot: () => SNAPSHOT,
  normalize,
  acceptedNormProject: async () => ({ kind: "available", project: await accepted }),
  history: {
    readCatalogRecords: readFixtureCatalogRecords,
    readHistoryPage: () => Promise.reject(new Error("no accepted history")),
    loadAcceptedRevision: async () =>
      ({
        kind: "loaded",
        value: {
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            files: FILES.map((file) => ({ path: file.path, bytes: UTF8.encode(file.source) })),
          },
        },
      }) as never,
  },
});
afterAll(() => filler.close());

const observed: SourceTargetToolObservationV1 = {
  target: { kind: "project" },
  basis: BASIS,
  draftBasis: BASIS,
  draft: { generation: 0, dirty: false, invalidated: false },
  files: FILES,
  acceptedFiles: FILES,
};
const host: SourceTargetToolHostV1 = {
  observe: async () => observed,
  recover: async () => null,
  mutate: async () => {
    throw new Error("the classifier asks for the fields before it saves anything");
  },
};

test("a new-collection request offers CRUD and opens its fields form", async () => {
  const classifier = scriptedClassifier({
    members: ["CRUD"],
    rules: [
      {
        q: /which phrase of the request names the kind of record the collection stores/u,
        pick: /^"notes"$/u,
      },
      { q: /does it ask for a field called "title"/u, pick: true },
      { q: /with a field "title" \(title\): which kind/u, pick: "text" },
    ],
  });
  const controller = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    client: classifier.client,
    host: () => classifierHost(host),
    catalog: projectClassifierCatalog(() => filler),
    spellCheck: async () => false,
  });
  const outcome = await controller.run(
    turn("Add a notes collection with a title.", { target: { kind: "project" } }),
  );
  const trace = outcome.trace as { constructions: readonly { label: string }[] };
  expect(trace.constructions.map((row) => row.label)).toContain("CRUD");
  expect(outcome.next, outcome.summary).toEqual({ kind: "pending" });
  expect(outcome.pending).toMatchObject({
    question: "Name the new collection and its fields",
    state: { kind: "collection", plan: { blueprint: { name: "CRUD" } } },
  });
}, 120_000);
