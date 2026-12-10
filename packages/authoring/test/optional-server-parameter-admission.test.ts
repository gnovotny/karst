import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { normalizeSource, reifyServerFunctionTransport } from "@karst/nf-transform";
import {
  admitSelectedArtifactForServing,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  ModuleExecutor,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test("the refused tracker keeps its optional signature and exact undefined caller", async () => {
  const source = readFileSync(
    new URL("./fixtures/optional-server-parameters/App.tsx.txt", import.meta.url),
    "utf8",
  );
  const normalized = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const save = normalized.children.find(
    (node) => node.kind === "FuncDecl" && node.atoms[0] === "saveProject",
  )!;
  expect(reifyServerFunctionTransport(save)?.args.optionalFrom).toBe(1);
  expect(source).toContain("runProject(projectName(), renameId() || undefined)");
  await expect(deriveProject([{ path: "src/App.tsx", source }])).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IMPORT",
    detail: expect.stringContaining('unbound name "Show"'),
  });
  // Only the independently diagnosed import/null corrections from this same
  // session are applied. The optional signature and undefined caller stay exact.
  const corrected = source
    .replace("For, Loading, Errored }", "For, Loading, Errored, Show }")
    .replace("{project.name}</h3>", '{project.name ?? "Untitled project"}</h3>')
    .replace("setProjectName(project.name)", 'setProjectName(project.name ?? "")')
    .replace("setTaskProject(task.projectId)", 'setTaskProject(task.projectId ?? "")')
    .replace("setTitle(task.title)", 'setTitle(task.title ?? "")');
  const project = await deriveProject([{ path: "src/App.tsx", source: corrected }], {
    routing: undefined,
    artifactPins: {
      programId: "program:optional-tracker",
      activationId: "activation:optional-tracker",
    },
  });
  expect(
    project.serverOperations!.find((row) => row.callableId === "src/App.tsx#saveProject")?.contract
      .args.optionalFrom,
  ).toBe(1);
  await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "optional-parameter-tracker",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["projects", "tasks"],
  });
});

test("optional and rest contracts survive selected publication and execute exact argument lengths", async () => {
  const pins = {
    programId: "program:optional-parameters",
    activationId: "activation:optional-parameters",
  };
  const project = await deriveProject(
    [
      {
        path: "app/main.tsx",
        source: `
import { action, useAction } from "@solidjs/router";
export function inspectSlot(name?: string, ...rest: (string | undefined)[]) {
  "use server";
  return { rest: rest.length, name: name ?? null, value: rest[0] ?? null };
}
const saveProjectAction = action(inspectSlot);
export function App() {
  const runProject = useAction(saveProjectAction);
  const projectName = () => "new";
  const renameId = () => "";
  return <button onClick={() => runProject(projectName(), renameId() || undefined)}>Save</button>;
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
      generatedRootEntrySlot: "app/main.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const artifact = decodeAcceptedServerArtifact(
    encodeAcceptedServerArtifact(
      await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "optional-parameters",
        coordinate: { kind: "module", carrierPath: "app/main.tsx" },
        nativeSolidDataOperations,
      }),
    ),
  );
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: pins,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  const args = {
    elements: [{ kind: "canonical" }],
    optionalFrom: 0,
    rest: { kind: "server-function-argument" },
  };
  expect(project.serverOperations![0]!.contract.args).toEqual(args);
  expect(artifact.serverOperations![0]!.contract).toMatchObject({ args });
  expect([...selected.operationCatalog.keys()]).toEqual(["app/main.tsx#inspectSlot"]);
  const route = artifact.routes.find((row) => row.path === "app/main.tsx/inspectSlot")!;
  if (route.handler.kind !== "module") throw new Error("expected compiled module route");
  // The per-route request projection names the rest parameter by its `...` spelling.
  expect(route.params).toEqual(["name", "...rest"]);
  const handlerId = route.handler.id;
  const root = await mkdtemp(join(tmpdir(), "karst-optional-native-"));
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
    const invoke = (args: readonly unknown[]) =>
      executor.invoke(imageId, handlerId, args, {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      });
    // An omitted trailing argument and an explicit `undefined` reach the rest array apart.
    await expect(invoke([])).resolves.toEqual({ rest: 0, name: null, value: null });
    await expect(invoke(["new"])).resolves.toEqual({ rest: 0, name: "new", value: null });
    await expect(invoke(["new", undefined])).resolves.toEqual({
      rest: 1,
      name: "new",
      value: null,
    });
    await expect(invoke(["rename", "p1"])).resolves.toEqual({
      rest: 1,
      name: "rename",
      value: "p1",
    });
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
