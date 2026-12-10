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

// Exact model candidates that native array admission once refused, byte-exact from their sessions.
const CANDIDATES = [
  {
    // Batch16 run2 call11, after the author's nullable-field repairs.
    name: "array-reduction",
    entry: "App",
    operation: "listInventory",
    collections: ["customers", "order_lines", "orders", "products", "stock_history"],
  },
  {
    // Batch27 run4 call4, the rejected candidate; this is derive/admission, not a TS verdict.
    name: "array-sort",
    entry: "WorkspaceApp",
    operation: "cancelBooking",
    collections: ["workspace_booking", "workspace_entity"],
  },
] as const;

test.each(CANDIDATES)(
  "the exact refused $name candidate reaches client and selected server admission",
  async ({ name, entry, operation, collections }) => {
    const sources = ["App.tsx", "schema.tsx", "operations.tsx"].map((file) => ({
      path: `src/${file}`,
      source: readFileSync(
        new URL(`./fixtures/native-${name}/${file}.txt`, import.meta.url),
        "utf8",
      ),
    }));
    const pins = { programId: `program:${name}`, activationId: `activation:${name}` };
    const project = await deriveProject(sources, { routing: undefined, artifactPins: pins });
    const client = await admittedNativeClientInput({
      project: {
        files: project.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: project.autofixCount,
        rewrites: project.rewrites,
        classDegrades: [],
      },
      projectId: name,
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      admittedEntityNames: collections,
    });
    expect(client.revision.declarations.some((row) => row.def === `src/App.tsx#${entry}`)).toBe(
      true,
    );
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: `src/App.tsx#${entry}`,
      }),
      routerActions: project.nativeRouterActions!,
    });
    const artifact = decodeAcceptedServerArtifact(
      encodeAcceptedServerArtifact(
        await buildAcceptedProjectArtifact({
          admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
          project,
          tenantId: name,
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
    expect(selected.operationCatalog.has(`src/operations.tsx#${operation}`)).toBe(true);
    expect(Object.keys(artifact.serverCollectionFacts!.collections).sort()).toEqual(collections);
  },
);
