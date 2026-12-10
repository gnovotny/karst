import { serverRoutePathOf, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { OPEN_AUTHORITY_CAPABILITY_IMPORTS, OPEN_AUTHORITY_EDGES } from "@karst/nf-effects";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NormalizeError, normalizeProjectModules, type ProjectSource } from "@karst/nf-transform";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { asReleaseImageId, nativeCallableKeyOf } from "@karst/atlas";
import {
  admitSelectedArtifactForServing,
  ModuleExecutor,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { expect, test } from "vitest";

import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";
import { compileRevisionImage } from "../src/client-revision";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";

const PINS = Object.freeze({
  programId: "program:decorated-export",
  activationId: "activation:decorated-export",
});
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
let ecosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

function clientEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  ecosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  return ecosystemBuilder;
}

const sources = (suffix = ""): ProjectSource => [
  {
    path: "app/api.ts",
    source: `"use server";
let initialized = 0;
function decorate(inner: (value: string) => Promise<string>) {
  initialized += 1;
  return async (value: number): Promise<boolean> =>
    (await inner(String(value))) === "${suffix}7:" + String(initialized);
}
export const execute: (value: number) => Promise<boolean> = decorate(
  async (value: string): Promise<string> => value + ":1",
);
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

test("a client-used decorated module export derives from its evaluated binding", async () => {
  const project = await deriveProject(sources(), { routing: undefined, artifactPins: PINS });
  const api = project.files.find((file) => file.path === "app/api.ts")!;
  const declaration = api.module.serverTierFnNodes.get("execute")!;
  const operation = project.serverOperations![0]!;
  const reference = project.nativeServerReferences!.references[0]!;

  expect(project.serverOperations).toHaveLength(1);
  expect(project.nativeServerReferences!.references).toHaveLength(1);
  expect(operation.declarationId).toBe(declaration.id);
  expect(reference.declarationId).toBe(declaration.id);
  expect(reference.callableId).toBe(operation.callableId);
  expect(operation.contract.args).toEqual({ elements: [{ kind: "number" }] });
  expect(operation.contract.result).toEqual({ kind: "boolean" });
});

test("the evaluated wrapper contributes to operation and reference identity", async () => {
  const first = await deriveProject(sources(), { routing: undefined, artifactPins: PINS });
  const changed = await deriveProject(sources("wrapped:"), {
    routing: undefined,
    artifactPins: PINS,
  });

  expect(changed.serverOperations![0]!.operationVersion).not.toBe(
    first.serverOperations![0]!.operationVersion,
  );
  expect(changed.nativeServerReferences!.references[0]!.serverReferenceId).not.toBe(
    first.nativeServerReferences!.references[0]!.serverReferenceId,
  );
});

test("a client-used decorated export requires its own transport contract", async () => {
  const untyped = sources().map((file) =>
    file.path !== "app/api.ts"
      ? file
      : {
          ...file,
          source: file.source.replace(
            "export const execute: (value: number) => Promise<boolean>",
            "export const execute",
          ),
        },
  );

  await expect(
    deriveProject(untyped, { routing: undefined, artifactPins: PINS }),
  ).rejects.toMatchObject({
    code: "KST_SERVER_FUNCTION_INVALID",
    repair: { id: "fix-server-operation" },
  } satisfies Partial<NormalizeError>);
});

test("opaque decorated flow refuses narrowed Karst capability effects", async () => {
  const withDatabase: ProjectSource = [
    {
      path: "app/api.ts",
      source: `"use server";
import { drizzle } from "karst/db";
import { item } from "karst/db/schema";
function decorate(inner: (value: string) => Promise<string>) {
  return async (value: number): Promise<boolean> => {
    await drizzle.insert(item).values({ label: String(value) });
    return (await inner(String(value))) === "ok";
  };
}
export const execute: (value: number) => Promise<boolean> = decorate(
  async (value: string): Promise<string> => value,
);
`,
    },
    {
      path: "app/schema.ts",
      source: `import { collection } from "karst/db";
export const Item = collection("item", { label: { type: "text" } });
`,
    },
    sources()[1]!,
  ];

  await expect(
    deriveProject(withDatabase, { routing: undefined, artifactPins: PINS }),
  ).rejects.toMatchObject({
    code: "KST_SERVER_FUNCTION_INVALID",
    repair: { id: "fix-server-operation" },
  });
});

test("client compilation replaces the evaluated export with its admitted transport", async () => {
  const inputSources = sources();
  const project = await deriveProject(inputSources, { routing: undefined, artifactPins: PINS });
  const normalized = await normalizeProjectModules(inputSources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  let client = "";
  await compileRevisionImage({
    project: normalized,
    projectId: "project-decorated-export",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    clientEcosystemBuilder: await clientEcosystemBuilder(),
    ports: {
      publish: async (modules) => {
        client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
        return {
          imageId: asReleaseImageId(`b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
        };
      },
    },
  });

  const [reference] = project.nativeServerReferences!.references;
  expect(client).toContain(nativeCallableKeyOf(reference!));
  expect(client).not.toContain(reference!.serverReferenceId);
  expect(client).not.toContain("initialized += 1");
  expect(client).not.toContain('value + ":1"');
});

test("the selected host invokes the evaluated wrapper rather than its inner function", async () => {
  const project = await deriveProject(sources(), { routing: undefined, artifactPins: PINS });
  const reference = project.nativeServerReferences!.references[0]!;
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
    tenantId: "tenant-decorated-export",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      serverOperations: project.serverOperations,
      nativeSolidDataOperations: admitted,
    },
  });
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
  expect(route.handler.export).toBe("execute");
  expect(Object.values(artifact.serverModules ?? {}).join("\n")).toContain(
    "export const execute = decorate(async",
  );

  const root = await mkdtemp(join(tmpdir(), "karst-decorated-export-"));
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
    ).resolves.toBe(true);
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

test("off mode gives a decorated export no client calls the open authority", async () => {
  const withUnused: ProjectSource = [
    {
      ...sources()[0]!,
      source: `${sources()[0]!.source}import { currentUser } from "karst/auth";
export const unused: (value: number) => Promise<boolean> = decorate(
  async (value: string): Promise<string> => value + ":" + String(currentUser()?.id),
);
`,
    },
    sources()[1]!,
  ];
  const project = await deriveProject(withUnused, {
    routing: undefined,
    artifactPins: PINS,
    effectsAnalysis: false,
  });
  // Only `execute` is called: `unused` has no operation row and no analyzed closure.
  expect(project.serverOperations).toHaveLength(1);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-decorated-unused",
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis: false },
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      serverOperations: project.serverOperations,
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: "app/main.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      }),
    },
  });
  const unused = artifact.routes.find((route) => route.path === "app/api.ts/unused")!;
  const execute = artifact.routes.find((route) => route.path === "app/api.ts/execute")!;
  expect(unused.envelope).toEqual({ name: "unused", effects: [...OPEN_AUTHORITY_EDGES] });
  expect(unused.capabilityImports).toEqual(OPEN_AUTHORITY_CAPABILITY_IMPORTS);
  expect(unused.capabilityImports).toEqual(execute.capabilityImports);
  if (unused.handler.kind !== "module") throw new Error("expected module route");
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-decorated-unused-"));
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
      executor.invoke(imageId, unused.handler.id, [7], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        currentUser: { id: "alice", name: "User", email: "user@example.test" },
      }),
    ).resolves.toBe(false);
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
