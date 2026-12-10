import { serverRoutePathOf } from "@karst/nf-core";
import { readFileSync } from "node:fs";

import {
  admitPreviewArtifact,
  admitSelectedArtifactForServing,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import {
  admitNativeSolidDataOperationsArtifact,
  decodeNativeSolidDataOperations,
  nativeServerReferenceIdOf,
  nativeSolidDataOperationsEntryBytesOf,
} from "@karst/atlas";
import type { ServerCallableContract } from "@karst/server-operation";
import { clientInputForRevision } from "@karst/client-compiler/session-compile";
import type { NormProject } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs";
import { deriveProject } from "../src/project-derive";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { serverOperationVersion } from "../src/server-operation-derive";
import {
  D13_OUTER_SOURCE,
  handlerAuthoringSources,
  retainedClosureManagedCorrespondenceSources,
} from "./fixtures/solid-handler-authoring";

const PINS = Object.freeze({
  programId: "program:native-compiled-action",
  activationId: "activation:native-compiled-action",
});
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

const SCHEMA = `import { collection } from "karst/db";
export const task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});
`;

function sources(result = "Promise<boolean>") {
  return [
    { path: "src/schema.tsx", source: SCHEMA },
    {
      path: "src/operations.tsx",
      source: `"use server";
"use esm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export async function addTask(title: string): ${result} {
  await drizzle.insert(task).values({ title });
  return true;
}
`,
    },
    {
      path: "src/App.tsx",
      source: `import { action } from "@solidjs/router";
import { addTask } from "./operations";
export const add = action(addTask, "add-task");
export function App() { return <div>tasks</div>; }
`,
    },
  ];
}

function retainedNativeSources() {
  return [
    {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";\nexport const task = collection("task", { title: { type: "text", required: true } });\n`,
    },
    {
      path: "src/query-source.ts",
      source: `
import { GET } from "@solidjs/web/server-functions";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const listTasks = GET(async (_browser: string): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return drizzle.select({ id: task.id, title: task.title }).from(task);
});
`,
    },
    {
      path: "src/write-source.ts",
      source: `
"use server";
"use esm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export async function persistTask(id: string, title: string): any {
  return drizzle.insert(task).values({ id, title });
}
`,
    },
    {
      path: "src/App.tsx",
      source: `
import { createRouter, query } from "@solidjs/router";
import { createLoadingBoundary, createMemo } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));
export function Left() {
  let rows: () => readonly { id: string; title: string | null }[] = () => [];
  rows = createMemo(() => tasks("left"));
  Object.defineProperty(globalThis, "__karstT11CheckedQuery", { value: rows });
  const visible = createLoadingBoundary(() => JSON.stringify(rows()), () => "loading");
  return <main>{visible()}</main>;
}
export function Right() {
  let rows: () => readonly { id: string; title: string | null }[] = () => [];
  rows = createMemo(() => tasks("right"));
  Object.defineProperty(globalThis, "__karstT11CheckedQuery", { value: rows });
  const visible = createLoadingBoundary(() => JSON.stringify(rows()), () => "loading");
  return <main>{visible()}</main>;
}
const Router = createRouter({ routes: [
  { path: "/left", preload: () => tasks("left"), component: Left },
  { path: "/right", preload: () => tasks("right"), component: Right },
] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
    },
  ];
}

function exactGuidanceSources() {
  const guidance = ["server-operations", "data"]
    .map((topic) =>
      readFileSync(
        new URL(`../../../packages/authoring-surface/guidance/${topic}.md`, import.meta.url),
        "utf8",
      ),
    )
    .join("\n");
  const sources = [...guidance.matchAll(/^```tsx\n([\s\S]*?)^```/gm)]
    .flatMap((block) => block[1]!.split(/(?=^\/\/ file: )/m))
    .flatMap((source) => {
      const header = /^\/\/ file: (src\/[^\n]+)\n/.exec(source);
      return header === null ? [] : [{ path: header[1]!, source: source.slice(header[0].length) }];
    });
  const selected = [
    ["src/server/task.ts", 'export const Task = collection("task"'],
    ["src/operations.tsx", "export async function addTask"],
    ["src/routes/index.tsx", "export default function Tasks()"],
    ["src/routes/tasks/[id].tsx", "export default function TaskPage()"],
  ] as const;
  return selected.map(([path, marker]) => {
    const source = sources.find(
      (candidate) => candidate.path === path && candidate.source.includes(marker),
    );
    if (source === undefined) {
      throw new Error(`server-operations guidance is missing ${path} marker ${marker}`);
    }
    return source;
  });
}

describe("selected compiled native actions", () => {
  test.each(["d11", "d12", "d13", "d15", "object-event"] as const)(
    "handler authoring variant %s preserves the full managed artifact roster",
    async (variant) => {
      // Keep the repaired client forms complete, with the existing Drizzle-backed
      // operation as the independent selected-serving control.
      const projectSources = [
        ...sources()
          .filter((file) => file.path !== "src/App.tsx")
          .map((file) =>
            file.path !== "src/operations.tsx"
              ? file
              : {
                  ...file,
                  source:
                    file.source +
                    ["completeTask", "removeTask"]
                      .map((name) =>
                        file.source
                          .slice(file.source.indexOf("export async function"))
                          .replace("addTask", name),
                      )
                      .join("\n"),
                },
          ),
        ...handlerAuthoringSources(variant).filter((file) => file.path === "src/App.tsx"),
      ];
      const project = await deriveProject(projectSources, {
        routing: undefined,
        artifactPins: PINS,
      });
      expect(
        project.nativeServerReferences?.references.map((row) => row.callableId).sort(),
      ).toEqual([
        "src/operations.tsx#addTask",
        "src/operations.tsx#completeTask",
        "src/operations.tsx#removeTask",
      ]);
      expect(project.nativeRouterActions?.roots.map((row) => row.exportName).sort()).toEqual([
        "add",
        "complete",
        "remove",
      ]);
      const routerTree = deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "src/App.tsx#App",
      });
      const nativeSolidDataOperations = assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree,
        routerActions: project.nativeRouterActions!,
      });
      const artifact = await buildAcceptedProjectArtifact({
        project,
        tenantId: "tenant:handler-authoring",
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        coordinate: {
          kind: "publication",
          versionId: `version:handler-authoring-${variant}`,
          carrierPath: "src/App.tsx",
        },
        nativeSolidDataOperations,
      });
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      });
      expect([...selected.operationCatalog.keys()].sort()).toEqual([
        "src/operations.tsx#addTask",
        "src/operations.tsx#completeTask",
        "src/operations.tsx#removeTask",
      ]);
    },
  );

  test("component-local reads retain live submission reads through managed artifact admission", async () => {
    const projectSources = sources().map((file) =>
      file.path === "src/App.tsx"
        ? {
            ...file,
            source:
              'import { addTask } from "./operations";\n' +
              D13_OUTER_SOURCE.replace(
                'action(async (id: string) => id, "save")',
                'action(addTask, "save")',
              ),
          }
        : file,
    );
    const project = await deriveProject(projectSources, { routing: undefined, artifactPins: PINS });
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
    const artifact = await buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant:handler-authoring",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: "version:handler-authoring-d13",
        carrierPath: "src/App.tsx",
      },
      nativeSolidDataOperations,
    });
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["src/operations.tsx#addTask"]);
    expect(project.nativeRouterActions?.roots.map((row) => row.exportName).sort()).toEqual([
      "save",
    ]);
  });

  test("projects a pure managed action source into its exact server route", async () => {
    const project = await deriveProject(
      [
        {
          path: "src/operations.ts",
          source: `"use server";\n"use esm";\nexport async function save(value: string): Promise<string> { return "saved-" + value; }\n`,
        },
        {
          path: "src/App.tsx",
          source: `import { action } from "@solidjs/router";\nimport { save } from "./operations";\nexport const saveAction = action(save, "save");\nexport function App() { return <button>Save</button>; }\n`,
        },
      ],
      { routing: undefined, artifactPins: PINS },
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
    const artifact = await buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant:pure-managed-action",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: "version:pure-managed-action",
        carrierPath: "src/App.tsx",
      },
      nativeSolidDataOperations,
    });

    expect(artifact.routes).toEqual([
      expect.objectContaining({
        path: "src/operations.ts/save",
        handler: expect.objectContaining({ kind: "module", export: "save" }),
      }),
    ]);
    await expect(
      admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    ).resolves.toMatchObject({
      operationCatalog: expect.objectContaining({ size: 1 }),
    });
  });

  test("publishes both retained-closure action roots without collapsing their identities", async () => {
    const projectSources = [
      ...sources()
        .filter((file) => file.path !== "src/App.tsx")
        .map((file) =>
          file.path !== "src/operations.tsx"
            ? file
            : {
                ...file,
                source:
                  file.source +
                  file.source
                    .slice(file.source.indexOf("export async function"))
                    .replace("addTask", "removeTask"),
              },
        ),
      ...retainedClosureManagedCorrespondenceSources().filter(
        (file) => file.path === "src/App.tsx",
      ),
    ];
    const project = await deriveProject(projectSources, { routing: undefined, artifactPins: PINS });
    const witness = project.nativeSolidDataCompileWitness!;
    const projection = project.nativeRouterActions!;
    const witnessRoots = new Map(witness.actionRoots.map((root) => [root.actionRootId, root]));

    expect(projection.roots.map((root) => root.exportName).sort()).toEqual(["add", "remove"]);
    expect(new Set(projection.roots.map((root) => root.actionRootId)).size).toBe(2);
    expect(new Set(projection.roots.map((root) => root.actionProjectionId)).size).toBe(2);
    for (const root of projection.roots) {
      const witnessed = witnessRoots.get(root.actionRootId)!;
      expect(root.declarationId).toBe(witnessed.declarationId);
      expect(root.modulePath).toBe(witnessed.key.modulePath);
      expect(
        witness.actionUses
          .filter((use) => use.actionRootId === root.actionRootId)
          .map((use) => use.kind),
      ).toEqual(expect.arrayContaining(["call", "invoker", "submissions", "submission-operation"]));
    }

    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness,
        generatedRootEntrySlot: "src/App.tsx#App",
      }),
      routerActions: projection,
    });
    expect(nativeSolidDataOperations.operations.actions).toEqual(projection.actions);
    expect(
      new Set(
        nativeSolidDataOperations.operations.actions.map((action) => action.serverReferenceId),
      ).size,
    ).toBe(2);

    const artifact = await buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant:retained-managed-correspondence",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: "version:retained-managed-correspondence",
        carrierPath: "src/App.tsx",
      },
      nativeSolidDataOperations,
    });
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()].sort()).toEqual([
      "src/operations.tsx#addTask",
      "src/operations.tsx#removeTask",
    ]);
    const selectedOperations = decodeNativeSolidDataOperations(
      selected.artifact.nativeSolidDataOperations!,
    );
    expect(selectedOperations.actions.map((action) => action.actionProjectionId).sort()).toEqual(
      projection.actions.map((action) => action.actionProjectionId).sort(),
    );
  });

  test("derives the exact routed teaching project and builds it into an accepted artifact", async () => {
    const projectSources = exactGuidanceSources();
    expect(projectSources.map(({ path }) => path).sort()).toEqual([
      "src/operations.tsx",
      "src/routes/index.tsx",
      "src/routes/tasks/[id].tsx",
      "src/server/task.ts",
    ]);

    // The guidance's file pages, under the starters' Router module and entry.
    const routing = { directory: "src/routes", pages: "files" } as const;
    const routed = [
      ...projectSources,
      {
        path: "src/router.ts",
        source:
          'import { pageRoutes } from "virtual:file-routes";\n' +
          'import { createRouter } from "@solidjs/router";\n' +
          'import { fileRoutes } from "@solidjs/router/fs";\n' +
          "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n",
      },
      {
        path: "src/app.tsx",
        source:
          'import { Router } from "./router";\n' +
          "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
      },
    ];
    const project = await deriveProject(routed, {
      routing,
      projectScope: "native-compiled-teaching",
      artifactPins: PINS,
    });
    expect(project.serverOperations?.map((row) => row.callableId).sort()).toEqual([
      "src/operations.tsx#addTask",
      "src/operations.tsx#completeTask",
      "src/operations.tsx#getTask",
      "src/operations.tsx#listTasks",
      "src/operations.tsx#removeTask",
    ]);
    expect(project.nativeServerReferences?.references.map((row) => row.callableId).sort()).toEqual([
      "src/operations.tsx#addTask",
      "src/operations.tsx#completeTask",
      "src/operations.tsx#removeTask",
    ]);
    expect(
      project.nativeRouterQueryReferences?.serverReferences.map((row) => row.callableId).sort(),
    ).toEqual(["src/operations.tsx#getTask", "src/operations.tsx#listTasks"]);
    expect(project.nativeRouterActions?.roots.map((row) => row.exportName).sort()).toEqual([
      "add",
      "complete",
      "remove",
      "removeHere",
    ]);

    const routerTree = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
    });
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree,
      routerActions: project.nativeRouterActions!,
    });
    const clientProject: NormProject = {
      autofixCount: project.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
      files: project.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
    };
    const input = clientInputForRevision({
      routing,
      project: clientProject,
      preferredModule: "src/app.tsx",
      projectId: "native-compiled-teaching",
      admittedServerReferences: project.nativeServerReferences,
      nativeRouterQueries: project.nativeRouterQueries,
      nativeRouterTree: routerTree,
      nativeSolidDataOperations,
      nativeRouterActionEmission: project.nativeSolidDataCompileWitness!.actionEmission,
      nativeRouterActions: project.nativeRouterActions,
      admittedEntityNames: ["task"],
    });
    expect(
      input.declarations
        .filter((row) => row.admittedServerStub && row.def.startsWith("src/operations.tsx#"))
        .map((row) => row.def)
        .sort(),
    ).toEqual([
      "src/operations.tsx#addTask",
      "src/operations.tsx#completeTask",
      "src/operations.tsx#removeTask",
    ]);
    await expect(
      buildAcceptedProjectArtifact({
        project,
        tenantId: "tenant:native-compiled-teaching",
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        coordinate: {
          kind: "publication",
          versionId: "version:native-compiled-teaching",
          carrierPath: "src/app.tsx",
        },
        nativeSolidDataOperations,
      }),
    ).resolves.toMatchObject({
      v: "version:native-compiled-teaching",
      serverOperations: expect.arrayContaining([
        expect.objectContaining({ callableId: "src/operations.tsx#addTask" }),
        expect.objectContaining({ callableId: "src/operations.tsx#completeTask" }),
        expect.objectContaining({ callableId: "src/operations.tsx#listTasks" }),
        expect.objectContaining({ callableId: "src/operations.tsx#removeTask" }),
      ]),
    });
  });

  test("keeps one annotated awaited mutation through operation, action, and exact module route", async () => {
    // Analysis on: the contract's effects, capability roster and forged version are analysis facts.
    const project = await deriveProject(sources(), {
      routing: undefined,
      artifactPins: PINS,
      effectsAnalysis: true,
    });
    const operationFile = project.files.find((file) => file.path === "src/operations.tsx")!;
    const declaration = operationFile.module.serverTierFnNodes.get("addTask")!;
    expect(declaration).toMatchObject({
      kind: "FuncDecl",
      atoms: ["addTask", "server", "async"],
    });
    expect(project.serverOperations).toHaveLength(1);
    const operation = project.serverOperations![0]!;
    expect(operation).toMatchObject({
      declarationId: declaration.id,
      callableId: "src/operations.tsx#addTask",
      contract: {
        callableId: "src/operations.tsx#addTask",
        meaning: "addTask",
        result: { kind: "canonical" },
      },
    });
    expect(operation.contract.effects.direct).toEqual(
      expect.arrayContaining(["writes task.title (exact)"]),
    );
    expect(project.nativeRouterActions?.roots).toEqual([
      expect.objectContaining({
        modulePath: "src/App.tsx",
        exportName: "add",
        sourceKind: "named",
        sourceDeclarationId: declaration.id,
      }),
    ]);
    expect(project.nativeServerReferences?.references).toEqual([
      expect.objectContaining({
        callableId: "src/operations.tsx#addTask",
        declarationId: declaration.id,
        modulePath: "src/operations.tsx",
        exportName: "addTask",
      }),
    ]);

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

    const artifact = await buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant:native-compiled-action",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: operationFile.module.nf.id,
        carrierPath: operationFile.path,
      },
      nativeSolidDataOperations,
    });
    expect(artifact.routes).toEqual([
      expect.objectContaining({
        path: "src/operations.tsx/addTask",
        handler: {
          kind: "module",
          module: "src/operations.js",
          export: "addTask",
          id: expect.any(String),
        },
      }),
    ]);
    expect(
      admitPreviewArtifact(artifact).filter(
        (failure) => failure.code === "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      ),
    ).toEqual([]);
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["src/operations.tsx#addTask"]);

    const row = artifact.serverOperations![0]!;
    expect(row.capabilityImports).toEqual([
      expect.objectContaining({ local: "drizzle", path: ["db"] }),
    ]);
    const closure = project.serverCallableAnalysis!.closures.find(
      (candidate) => candidate.declarationId === row.declarationId,
    )!;
    const forgedEffects = { direct: [], transitive: [] } as const;
    const forgedVersion = await serverOperationVersion(
      {
        declarationId: row.declarationId,
        transport: {
          args: (row.contract as ServerCallableContract).args,
          result: (row.contract as ServerCallableContract).result,
        },
        effects: forgedEffects,
        reachableDeclarationIds: closure.reachedDeclarations
          .filter((reached) => reached.declarationId !== closure.declarationId)
          .map((reached) => reached.declarationId),
      },
      PINS,
    );
    const oldReferenceId =
      nativeSolidDataOperations.operations.serverReferences[0]!.serverReferenceId;
    const forgedReferenceId = nativeServerReferenceIdOf({
      callableId: row.callableId,
      callableVersion: forgedVersion,
      transport: "operation",
      activationId: PINS.activationId,
    });
    const forgedNativeOperations = admitNativeSolidDataOperationsArtifact({
      ...nativeSolidDataOperations.operations,
      serverReferences: nativeSolidDataOperations.operations.serverReferences.map((reference) => ({
        ...reference,
        callableVersion: forgedVersion,
        serverReferenceId: forgedReferenceId,
      })),
      actions: nativeSolidDataOperations.operations.actions.map((action) => ({
        ...action,
        serverReferenceId:
          action.serverReferenceId === oldReferenceId
            ? forgedReferenceId
            : action.serverReferenceId,
      })),
      exports: nativeSolidDataOperations.operations.exports.map((entry) => ({
        ...entry,
        projectionId:
          entry.projectionId === oldReferenceId ? forgedReferenceId : entry.projectionId,
      })),
    });
    const forgedEffect = {
      ...artifact,
      serverOperations: [
        {
          ...row,
          operationVersion: forgedVersion,
          contract: {
            ...(row.contract as ServerCallableContract),
            version: forgedVersion,
            effects: forgedEffects,
          },
        },
      ],
      routes: artifact.routes.map((route) =>
        route.path === serverRoutePathOf(row.callableId)
          ? { ...route, envelope: { ...route.envelope, effects: [] } }
          : route,
      ),
      nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(forgedNativeOperations),
    };
    expect(
      admitPreviewArtifact(forgedEffect).filter(
        (failure) => failure.code === "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      ),
    ).toEqual([]);
    await expect(
      admitSelectedArtifactForServing({
        artifact: forgedEffect,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forgedEffect),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" });

    const forgedImports = {
      ...artifact,
      serverOperations: [{ ...row, capabilityImports: [] }],
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: forgedImports,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forgedImports),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" });

    const forgedRoute = {
      ...artifact,
      routes: artifact.routes.map((route) => ({
        ...route,
        handler:
          route.handler.kind === "module" ? { ...route.handler, export: "other" } : route.handler,
      })),
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: forgedRoute,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(forgedRoute),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH" });
  });

  test("re-admits retained native query and direct-write operation authority", async () => {
    const project = await deriveProject(retainedNativeSources(), {
      routing: undefined,
      artifactPins: PINS,
    });
    const routerTree = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#App",
    });
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree,
      routerActions: project.nativeRouterActions!,
    });
    const artifact = await buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant:retained-native",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: "version:retained-native",
        carrierPath: "src/App.tsx",
      },
      nativeSolidDataOperations,
    });
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(["src/query-source.ts#listTasks"]);
    expect(selected.artifact.routes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/write-source.ts/persistTask",
          handler: expect.objectContaining({ kind: "module", export: "persistTask" }),
        }),
      ]),
    );
  });

  test("admits a selected compiled Promise<void> annotation", async () => {
    const project = await deriveProject(sources("Promise<void>"), {
      routing: undefined,
      artifactPins: PINS,
    });
    expect(project.serverOperations).toHaveLength(1);
  });

  test("admits a compiled body that does not suspend", async () => {
    const synchronousBody = sources().map((file) =>
      file.path !== "src/operations.tsx"
        ? file
        : {
            ...file,
            source: file.source.replace(
              "await drizzle.insert(task).values({ title });",
              "return drizzle.insert(task).values({ title });",
            ),
          },
    );
    const project = await deriveProject(synchronousBody, {
      routing: undefined,
      artifactPins: PINS,
    });
    expect(project.serverOperations).toHaveLength(1);
  });

  test("admits literal multi-row native inserts and refuses an empty literal row list", async () => {
    const withValues = (values: string) =>
      sources().map((file) =>
        file.path !== "src/operations.tsx"
          ? file
          : {
              ...file,
              source: file.source.replace(
                "await drizzle.insert(task).values({ title });",
                `await drizzle.insert(task).values(${values});`,
              ),
            },
      );
    await expect(
      // An analysis refusal; off mode refuses the empty insert at run time.
      deriveProject(withValues("[]"), {
        routing: undefined,
        artifactPins: PINS,
        effectsAnalysis: true,
      }),
    ).rejects.toMatchObject({
      code: "KST_EMPTY_INSERT",
      fault: "user",
      repair: { id: "skip-empty-insert" },
    });
    for (const values of ["[{ title }]", '[{ title }, { title: title + "-copy" }]']) {
      const project = await deriveProject(withValues(values), {
        routing: undefined,
        artifactPins: PINS,
      });
      expect(project.serverOperations).toHaveLength(1);
    }
  });
});
