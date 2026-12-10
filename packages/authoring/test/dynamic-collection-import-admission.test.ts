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

test("the exact inventory draft retains dynamic DB import through selected publication", async () => {
  // Byte-exact batch17 run4 call3. Independent nullable/never TypeScript
  // diagnostics remain authored errors; this proves the failed NF/effects gate,
  // client correspondence and selected server admission, not a full TS verdict.
  const files = ["App", "operations", "schema"].map((name) => ({
    path: `src/${name}.tsx`,
    source: readFileSync(
      new URL(`./fixtures/dynamic-collection-import/${name}.tsx.txt`, import.meta.url),
      "utf8",
    ),
  }));
  const pins = { programId: "program:dynamic-db", activationId: "activation:dynamic-db" };
  // Analysis on: the saveDraft envelope below is the derived one.
  const project = await deriveProject(files, {
    routing: undefined,
    artifactPins: pins,
    effectsAnalysis: true,
  });
  await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "dynamic-db",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: [
      "inventory_products",
      "inventory_customers",
      "inventory_orders",
      "inventory_order_lines",
      "inventory_stock_adjustments",
    ],
  });
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#InventoryApp",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = decodeAcceptedServerArtifact(
    encodeAcceptedServerArtifact(
      await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "dynamic-db",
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
  expect([...selected.operationCatalog.keys()]).toContain("src/operations.tsx#saveDraft");
  expect(
    artifact.routes.find((row) => row.path === "src/operations.tsx/saveDraft")?.envelope.effects,
  ).toContainEqual({
    kind: "writes",
    subject: "inventory_order_lines",
    tier: "exact",
  });
  expect(Object.values(artifact.serverModules ?? {}).join("\n")).toMatch(
    /import\([^)]*db[^)]*\)\)\.remove/,
  );
});
