import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  admitSelectedArtifactForServing,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

test("the original split task app retains its search handler through selected admission", async () => {
  // Exact first candidate from batch4 a6edcf, before the product agent inlined
  // ShowTasks to work around the missing native Array.find callback model.
  const sources = ["App.tsx", "schema.tsx", "operations.tsx"].map((name) => ({
    path: `src/${name}`,
    source: readFileSync(
      new URL(`./fixtures/retained-array-find/${name}.txt`, import.meta.url),
      "utf8",
    ),
  }));
  const pins = {
    programId: "program:retained-array-find",
    activationId: "activation:retained-array-find",
  };
  const project = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "retained-array-find",
    preferredModule: "src/App.tsx",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["task"],
  });
  const tasks = client.revision.declarations.find((row) => row.def === "src/App.tsx#Tasks");
  expect(tasks?.source).toContain(".find(");
  expect(tasks?.source).toContain("ShowTasks");
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#Tasks",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = decodeAcceptedServerArtifact(
    encodeAcceptedServerArtifact(
      await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "retained-array-find",
        coordinate: { kind: "module", carrierPath: "src/App.tsx" },
        nativeSolidDataOperations,
      }),
    ),
  );
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: await releaseImageIdOfArtifact(artifact),
      artifactPins: pins,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  expect([...selected.operationCatalog.keys()].sort()).toEqual([
    "src/operations.tsx#addTask",
    "src/operations.tsx#listTasks",
    "src/operations.tsx#removeTask",
    "src/operations.tsx#toggleTask",
  ]);
  expect(Object.keys(artifact.serverCollectionFacts!.collections)).toEqual(["task"]);
});
