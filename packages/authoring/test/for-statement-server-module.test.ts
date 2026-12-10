// A server operation that runs conventional `for` loops: admission, emission
// and execution of the emitted server module.
import { serverRoutePathOf } from "@karst/nf-core";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectSource } from "@karst/nf-transform";
import {
  admitSelectedArtifactForServing,
  ModuleExecutor,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { expect, test } from "vitest";

import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";

const PINS = Object.freeze({
  programId: "program:for-statement",
  activationId: "activation:for-statement",
});
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

const sources: ProjectSource = [
  {
    path: "app/api.ts",
    source: `function evens(n: number) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i % 2 === 1) continue;
    out.push(i);
  }
  return out;
}
export async function execute(n: number): Promise<string> {
  "use server";
  const readers: (() => number)[] = [];
  for (let i = 0; i < 3; i++) readers.push(() => i);
  let total = 0;
  for (const value of evens(n)) total += value;
  return readers.map((read) => read()).join(",") + "|" + total;
}
`,
  },
  {
    path: "app/main.tsx",
    source: `import { execute } from "./api";
export function App() {
  return <button onClick={() => void execute(7)}>run</button>;
}
`,
  },
];

test("a server operation runs for loops with per-iteration bindings", async () => {
  const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
  const reference = project.nativeServerReferences!.references[0]!;
  expect(reference).toMatchObject({ modulePath: "app/api.ts", exportName: "execute" });
  const admitted = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-for-statement",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      serverOperations: project.serverOperations,
      nativeSolidDataOperations: admitted,
    },
  });
  expect(Object.values(artifact.serverModules ?? {}).join("\n")).toContain(
    "for (let i = 0; i < n; i++)",
  );

  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const route = artifact.routes.find(
    (candidate) => candidate.path === serverRoutePathOf(reference.callableId),
  )!;
  if (route.handler.kind !== "module") throw new Error("expected module route");
  const root = await mkdtemp(join(tmpdir(), "karst-for-statement-"));
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 2_000,
  });
  try {
    await executor.loadVersion(
      imageId,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
      undefined,
      selected,
    );
    await expect(
      executor.invoke(imageId, route.handler.id, [7], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      }),
    ).resolves.toBe("0,1,2|12");
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
