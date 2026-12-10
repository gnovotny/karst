import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";

async function schemaOnlyImage() {
  const appFiles = [
    { path: "src/App.tsx", source: "export function App() { return <main>Tasks</main>; }\n" },
    {
      path: "src/schema.ts",
      source:
        'import { collection } from "karst/db";\nconst Task = collection("task", { title: { type: "text" } });\n',
    },
  ];
  const pins = { programId: "program:schema-only", activationId: "activation:schema-only" };
  const project = await deriveProject(appFiles, { routing: undefined, artifactPins: pins });
  const file = project.files.find((entry) => entry.path === "src/App.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant:schema-only",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: file.path,
      imports: file.imports,
      serverOperations: project.serverOperations,
      publication: { versionId: file.module.nf.id, carrierPath: file.path },
    },
  });
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: await releaseImageIdOfArtifact(artifact),
      artifactPins: pins,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  return { artifact, selected, appFiles };
}

test("starts an admitted schema-only image lazily for an exact program collection operation", async () => {
  const { artifact, selected, appFiles } = await schemaOnlyImage();
  const root = await mkdtemp(join(tmpdir(), "karst-schema-only-executor-"));
  const created = vi.fn();
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    onWorkerCreated: created,
  });
  try {
    expect(
      await executor.activateVersion(
        selected.releaseImageId,
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages,
        artifact.v,
        undefined,
        selected,
      ),
    ).toMatchObject({ kind: "none" });
    expect(created).not.toHaveBeenCalled();
    const successor = await programServerSuccessor({
      selected,
      appFiles,
      programPath: "karst-programs/tasks/Main.tsx",
      programSource:
        'import { find } from "karst/db";\nexport async function listTask() { "use server"; return JSON.stringify(await find({ collection: "task", select: { id: true, title: true }, limit: null })); }\n',
      live: [],
    });
    const active = await executor.activateProgram(successor.bytes);
    expect(created).toHaveBeenCalledTimes(1);
    const capabilityCall = vi.fn(async (_path: readonly string[], _args: readonly unknown[]) => ({
      rows: [],
    }));
    expect(
      (
        await executor.invokeProgram(active.activationId, active.entryIds[0]!, [], {
          nowMs: 1,
          capabilityCall,
        })
      ).value,
    ).toBe("[]");
    // The operation's first statement carries its opening savepoint boundary.
    expect(capabilityCall).toHaveBeenCalledWith(
      ["db", "query"],
      [
        expect.objectContaining({
          collectionGeneration: artifact.serverCollectionFacts!.generation,
        }),
        { operation: expect.any(Number), open: true },
      ],
      { system: false },
    );
    await executor.retireProgram(active.activationId);
  } finally {
    await executor.closeProgram();
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("refuses route-free unselected, altered and extra modules beside an admitted schema", async () => {
  const { artifact, selected } = await schemaOnlyImage();
  const root = await mkdtemp(join(tmpdir(), "karst-schema-only-refusal-"));
  const created = vi.fn();
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 5_000,
    onWorkerCreated: created,
  });
  const refusal = {
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    repair: { params: { reason: "invalid-layout" } },
  };
  try {
    await expect(
      executor.activateVersion(
        selected.releaseImageId,
        artifact.serverModules,
        [],
        artifact.serverPackages,
        artifact.v,
      ),
    ).rejects.toMatchObject(refusal);
    await expect(
      executor.activateVersion(
        selected.releaseImageId,
        {
          "__karst/db-schema.js": "throw new Error('altered');\n",
        },
        [],
        artifact.serverPackages,
        artifact.v,
        undefined,
        selected,
      ),
    ).rejects.toMatchObject(refusal);
    await expect(
      executor.activateVersion(
        selected.releaseImageId,
        {
          ...artifact.serverModules,
          "src/extra.js": "throw new Error('extra');\n",
        },
        [],
        artifact.serverPackages,
        artifact.v,
        undefined,
        selected,
      ),
    ).rejects.toMatchObject(refusal);
    expect(created).not.toHaveBeenCalled();
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
});
