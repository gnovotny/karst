import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { printProject } from "@karst/nf-transform";
import { deepEqualNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import {
  deriveProject,
  normalizeProjectSourcesForDerive,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { projectAuthoringImpactEffectsV1 } from "../src/project-authoring-impact-effects";

test("the exact batch11 tracker with editing()!.id reaches effects, native client and artifact admission", async () => {
  const sources = ["App.tsx", "schema.tsx", "operations.tsx"].map((name) => ({
    path: `src/${name}`,
    source: readFileSync(
      new URL(`./fixtures/native-non-null/${name}.txt`, import.meta.url),
      "utf8",
    ),
  }));
  const normalized = await normalizeProjectSourcesForDerive(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const printed = printProject(normalized);
  const reparsed = await normalizeProjectSourcesForDerive(
    printed.map(({ path, text }) => ({ path, source: text })),
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    reparsed.files.every((file, index) => deepEqualNode(file.nf, normalized.files[index]!.nf)),
  ).toBe(true);
  const project = await deriveProject(sources, {
    routing: undefined,
    artifactPins: {
      programId: "program:native-non-null",
      activationId: "activation:native-non-null",
    },
  });
  expect(projectAuthoringImpactEffectsV1(project).size).toBe(3);
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "native-non-null",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["project", "task"],
  });
  expect(client.revision.declarations.some((row) => row.source.includes("editing()!.id"))).toBe(
    true,
  );
  const artifact = await buildAcceptedProjectArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project,
    tenantId: "native-non-null",
    coordinate: { kind: "module", carrierPath: "src/App.tsx" },
  });
  expect(Object.keys(artifact.serverCollectionFacts!.collections).sort()).toEqual([
    "project",
    "task",
  ]);
});
