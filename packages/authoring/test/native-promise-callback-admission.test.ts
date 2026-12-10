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

test("the refused collection Promise row mapping reaches selected publication unchanged", async () => {
  // Exact batch14 run1 first-patch files, before the product agent removed
  // Promise.then and returned find directly. Keep the two read functions
  // byte-for-byte. The original relationship selector also has an independent
  // TypeScript error; this proves derivation/client projection/selected artifact
  // admission, not acceptance through the full authoring TypeScript gate.
  const originalOperations = readFileSync(
    new URL("./fixtures/native-promise-callbacks/operations.tsx.txt", import.meta.url),
    "utf8",
  );
  const reads = originalOperations.slice(
    0,
    originalOperations.indexOf("export async function addProject"),
  );
  const schema = readFileSync(
    new URL("./fixtures/native-promise-callbacks/schema.tsx.txt", import.meta.url),
    "utf8",
  );
  const pins = {
    programId: "program:collection-promise",
    activationId: "activation:collection-promise",
  };
  const project = await deriveProject(
    [
      { path: "src/schema.tsx", source: schema },
      { path: "src/operations.tsx", source: reads },
      {
        path: "src/App.tsx",
        source: `
import { createMemo, For } from "solid-js";
import { query } from "@solidjs/router";
import { listTasks } from "./operations";
const tasks = query(listTasks, "promise-tasks");
export function App() {
  const rows = createMemo(() => tasks());
  return <main><For each={rows()}>{row => <p>{row.title ?? ""}</p>}</For></main>;
}`,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "collection-promise",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["projects", "tasks"],
  });
  expect(client.revision.declarations.some((row) => row.def === "src/App.tsx#App")).toBe(true);
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = decodeAcceptedServerArtifact(
    encodeAcceptedServerArtifact(
      await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "collection-promise",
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
  expect([...selected.operationCatalog.keys()]).toEqual(["src/operations.tsx#listTasks"]);
  expect(Object.keys(artifact.serverCollectionFacts!.collections).sort()).toEqual([
    "projects",
    "tasks",
  ]);
  const serverSource = Object.values(artifact.serverModules ?? {}).join("\n");
  expect(serverSource).toContain(".then(");
  expect(serverSource).toContain(".map(");
  expect(serverSource).toContain("projectName:");
});

test("ordinary Promise then handlers read their fulfilled value through derivation and selected publication", async () => {
  const pins = {
    programId: "program:ordinary-promise",
    activationId: "activation:ordinary-promise",
  };
  const project = await deriveProject(
    [
      {
        path: "src/operations.tsx",
        source: `
import { GET } from "@solidjs/web/server-functions";
export const loadCount = GET(async (): Promise<number> => {
  "use server";
  return Promise.resolve({ a: 1 }).then((v) => v.a);
});`,
      },
      {
        path: "src/App.tsx",
        source: `
import { createMemo } from "solid-js";
import { query } from "@solidjs/router";
import { loadCount } from "./operations";
const count = query(loadCount, "promise-count");
export function App() {
  const value = createMemo(() => count());
  return <main><p>{value()}</p>
    <button onClick={() => fetch("/x").then((r) => r.text())}>Load</button></main>;
}`,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = decodeAcceptedServerArtifact(
    encodeAcceptedServerArtifact(
      await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "ordinary-promise",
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
  expect([...selected.operationCatalog.keys()]).toEqual(["src/operations.tsx#loadCount"]);
});
