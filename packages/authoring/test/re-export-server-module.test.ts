// Server modules reached through a re-exporting module. Server emission drops
// named re-exports and routes each import through one to its declaring module,
// and a local export list exports only the declarations the emitter keeps.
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
  programId: "program:re-export",
  activationId: "activation:re-export",
});
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

const sources: ProjectSource = [
  {
    path: "app/format.tsx",
    source: `function shout(value: string) { return value.toUpperCase(); }
export function Badge(props: { text: string }) { return <b>{props.text}</b>; }
export { shout };
`,
  },
  {
    path: "app/api.ts",
    source: `import { shout } from "./index";
export async function execute(value: string): Promise<string> {
  "use server";
  return shout(value);
}
`,
  },
  {
    path: "app/index.ts",
    source: 'export { Badge, shout } from "./format";\nexport { execute } from "./api";\n',
  },
  {
    path: "app/main.tsx",
    source: `import { Badge, execute } from "./index";
export function App() {
  return <button onClick={() => void execute("run")}><Badge text="run" /></button>;
}
`,
  },
];

test("a server operation calls a helper imported through a re-exporting module", async () => {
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
    tenantId: "tenant-re-export",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      serverOperations: project.serverOperations,
      nativeSolidDataOperations: admitted,
    },
  });
  // Authored modules only: the always-published helper bridge is itself a re-export.
  const emitted = Object.entries(artifact.serverModules ?? {})
    .filter(([path]) => !path.startsWith("__karst/"))
    .map(([, source]) => source)
    .join("\n");
  expect(emitted).not.toContain("Badge");
  expect(emitted).not.toMatch(/export \{[^}]*\} from/u);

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
  const root = await mkdtemp(join(tmpdir(), "karst-re-export-"));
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
      executor.invoke(imageId, route.handler.id, ["run"], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      }),
    ).resolves.toBe("RUN");
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
