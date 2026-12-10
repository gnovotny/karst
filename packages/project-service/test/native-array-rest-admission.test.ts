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

test.each(["initial", "final"])(
  "the exact run2 %s tracker retains native array and rest analysis",
  async (stage) => {
    // Byte-exact batch9 d645a4 submissions: first patch (server object-rest
    // write) and final patch (Tracker flatMap/every). This proves the rejected
    // effects boundary, not the independent installed TypeScript check.
    const sources = ["App.tsx", "schema.tsx", "operations.tsx"].map((name) => ({
      path: `src/${name}`,
      source: readFileSync(
        new URL(
          `./fixtures/native-array-rest/${name === "schema.tsx" ? "" : `${stage}-`}${name}.txt`,
          import.meta.url,
        ),
        "utf8",
      ),
    }));
    const project = await deriveProject(sources, {
      routing: undefined,
      artifactPins: {
        programId: "program:native-array-rest",
        activationId: "activation:native-array-rest",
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
      projectId: "native-array-rest",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      admittedEntityNames: ["project", "task"],
    });
    expect(client.revision.declarations.some((row) => row.source.includes("flatMap"))).toBe(true);
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId: "native-array-rest",
      coordinate: { kind: "module", carrierPath: "src/App.tsx" },
    });
    expect(Object.keys(artifact.serverCollectionFacts!.collections).sort()).toEqual([
      "project",
      "task",
    ]);
  },
);
