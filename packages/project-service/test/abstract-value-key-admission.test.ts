import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { projectAuthoringImpactEffectsV1 } from "../src/project-authoring-impact-effects";

test("the exact 1ab197 tracker candidate keeps bounded authoring-impact keys", async () => {
  const tag = "1ab197";
  // First canonical-key refusal in batch6; these sources include the preceding
  // authored type/handler repairs, with no simplification of the refused UI.
  const sources = ["App.tsx", "schema.tsx", "operations.tsx"].map((name) => ({
    path: `src/${name}`,
    source: readFileSync(
      new URL(`./fixtures/abstract-value-keys/${tag}/${name}.txt`, import.meta.url),
      "utf8",
    ),
  }));
  const project = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "program:tracker-key", activationId: "activation:tracker-key" },
  });
  // This is the authoring consumer that originally refused after derivation
  // and client compilation had succeeded.
  const effects = projectAuthoringImpactEffectsV1(project);
  expect(effects.size).toBe(3);
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "tracker-key",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["project", "task"],
  });
  expect(client.revision.declarations.some((row) => row.source.includes("Create task"))).toBe(true);
  const artifact = await buildAcceptedProjectArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project,
    tenantId: "tracker-key",
    coordinate: { kind: "module", carrierPath: "src/App.tsx" },
  });
  expect(Object.keys(artifact.serverCollectionFacts!.collections).sort()).toEqual([
    "project",
    "task",
  ]);
});
