import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { admitSelectedArtifactForServing, releaseImageIdOfArtifact } from "@karst/app-host";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { projectAuthoringImpactEffectsV1 } from "../src/project-authoring-impact-effects";

test.each(["eb790c", "f8e0aa", "f8e0aa-split"])(
  "the exact %s tracker candidate fits bounded effect-analysis work",
  async (tag) => {
    // Exact batch7 candidates at the abstract-work refusal, including the
    // preceding authored repairs and without simplifying the requested UI.
    const sources = ["App.tsx", "schema.tsx", "operations.tsx"].map((name) => ({
      path: `src/${name}`,
      source: readFileSync(
        new URL(`./fixtures/abstract-value-work/${tag}/${name}.txt`, import.meta.url),
        "utf8",
      ),
    }));
    const artifactPins = {
      programId: "program:tracker-work",
      activationId: "activation:tracker-work",
    };
    const entityNames = tag === "eb790c" ? ["project", "task"] : ["projects", "tasks"];
    const project = await deriveProject(sources, { routing: undefined, artifactPins });
    const effects = projectAuthoringImpactEffectsV1(project);
    expect(effects.size).toBe(3);
    const client = await admittedNativeClientInput({
      project: {
        files: project.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: project.autofixCount,
        rewrites: project.rewrites,
        classDegrades: [],
      },
      projectId: "tracker-work",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      admittedEntityNames: entityNames,
    });
    expect(client.revision.declarations.some((row) => row.source.includes("New task"))).toBe(true);
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId: "tracker-work",
      coordinate: { kind: "module", carrierPath: "src/App.tsx" },
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerActions: project.nativeRouterActions!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: `src/App.tsx#${tag === "eb790c" ? "Tracker" : "App"}`,
        }),
      }),
    });
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    expect(selected.operationCatalog.size).toBe(8);
    expect(Object.keys(artifact.serverCollectionFacts!.collections).sort()).toEqual(entityNames);
  },
);
