import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { nativeCallableKeyOf } from "@karst/atlas";
import {
  admitSelectedArtifactForServing,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  FsArtifactStore,
  ModuleExecutor,
  releaseImageIdOfArtifact,
  ServerHost,
} from "@karst/app-host";
import { applicationDatabasePortForClient } from "../../app-host/test/fixtures/application-database-port";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";

const operations = (area: string) =>
  `export async function save(value: string): Promise<string> {\n  "use server";\n  return "${area}:" + value;\n}\n`;
const userNav = (area: string) =>
  [
    'import { action, useAction } from "@solidjs/router";',
    'import { save } from "./operations";',
    `export const save${area}Nav = action(save);`,
    "export function UserNav() {",
    `  const run = useAction(save${area}Nav);`,
    `  return <button onClick={() => run("x")}>${area}</button>;`,
    "}",
    "",
  ].join("\n");
const sources = [
  { path: "src/dashboard/operations.ts", source: operations("dashboard") },
  // `créer` has no client reference, so it is a module route without an operation row, and its
  // name needs percent-encoding in a URL.
  {
    path: "src/tasks/operations.ts",
    source:
      operations("tasks") +
      'export async function créer(value: string): Promise<string> {\n  "use server";\n  return "créer:" + value;\n}\n',
  },
  { path: "src/dashboard/user-nav.tsx", source: userNav("Dashboard") },
  { path: "src/tasks/user-nav.tsx", source: userNav("Tasks") },
  {
    path: "src/App.tsx",
    source:
      'import { UserNav as DashboardNav } from "./dashboard/user-nav";\n' +
      'import { UserNav as TasksNav } from "./tasks/user-nav";\n' +
      "export default function App() { return <main><DashboardNav /><TasksNav /></main>; }\n",
  },
];

// Two files export `save` and two files export `UserNav`. Each is its own declaration
// from derivation to the served handler; nothing is found by the bare name.
test("same-named server functions in two files publish and run as two operations", async () => {
  const pins = { programId: "program:same-name", activationId: "activation:same-name" };
  const project = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const dashboard = "src/dashboard/operations.ts#save";
  const tasks = "src/tasks/operations.ts#save";
  expect(project.serverOperations!.map((row) => row.callableId).sort()).toEqual([dashboard, tasks]);
  const references = project.nativeServerReferences!.references;
  expect(references.map((row) => [row.callableId, row.modulePath, row.exportName]).sort()).toEqual([
    [dashboard, "src/dashboard/operations.ts", "save"],
    [tasks, "src/tasks/operations.ts", "save"],
  ]);
  expect(new Set(references.map((row) => row.serverReferenceId)).size).toBe(2);
  const referenceOf = (callableId: string) =>
    references.find((row) => row.callableId === callableId)!.serverReferenceId;
  // Each importer spells `import { save } from "./operations"`; the action built from it carries
  // the reference of the `save` in its own directory, not of the other file's.
  expect(
    project
      .nativeRouterActions!.roots.map((row) => [
        row.modulePath,
        row.exportName,
        row.serverReferenceId,
      ])
      .sort(),
  ).toEqual([
    ["src/dashboard/user-nav.tsx", "saveDashboardNav", referenceOf(dashboard)],
    ["src/tasks/user-nav.tsx", "saveTasksNav", referenceOf(tasks)],
  ]);

  const client = await admittedNativeClientInput({
    preferredModule: "src/App.tsx",
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "same-name",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: [],
  });
  const slots = client.revision.declarations.map((row) => row.def);
  expect(slots).toContain("src/dashboard/user-nav.tsx#UserNav");
  expect(slots).toContain("src/tasks/user-nav.tsx#UserNav");
  // App imports `UserNav` twice under two local names; each resolves to the slot of the file it names.
  expect([...client.revision.componentRefs!.get("src/App.tsx")!].sort()).toEqual([
    ["App", "src/App.tsx#App"],
    ["DashboardNav", "src/dashboard/user-nav.tsx#UserNav"],
    ["TasksNav", "src/tasks/user-nav.tsx#UserNav"],
  ]);
  // The compiled client action of each importer calls its own file's server reference.
  const actionStub = (slot: string) =>
    client.revision.declarations.find((row) => row.def === slot)?.admittedServerStub?.callableKey;
  const keyOf = (callableId: string) => nativeCallableKeyOf({ callableId, transport: "operation" });
  expect(actionStub("src/dashboard/user-nav.tsx#_$action_saveDashboardNav")).toBe(keyOf(dashboard));
  expect(actionStub("src/tasks/user-nav.tsx#_$action_saveTasksNav")).toBe(keyOf(tasks));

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
        tenantId: "same-name",
        coordinate: { kind: "module", carrierPath: "src/App.tsx" },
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
  expect([...selected.operationCatalog.keys()].sort()).toEqual([dashboard, tasks]);
  // The route path is the callable id in a form a URL can carry: `module/name`.
  const dashboardRoute = "src/dashboard/operations.ts/save";
  const tasksRoute = "src/tasks/operations.ts/save";
  const accentedRoute = "src/tasks/operations.ts/créer";
  expect(artifact.routes.map((row) => row.path).sort()).toEqual([
    dashboardRoute,
    accentedRoute,
    tasksRoute,
  ]);
  const dashboardRow = artifact.routes.find((row) => row.path === dashboardRoute)!;
  const admitRoutes = async (routes: typeof artifact.routes) => {
    const forged = { ...artifact, routes };
    return admitSelectedArtifactForServing({
      artifact: forged,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(forged),
        artifactPins: pins,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
  };

  // Admission requires each operation's route to carry its callable id's route path. Moving the
  // dashboard route leaves the dashboard row without its route, and that row is the one refused:
  // on the tasks path too, where the tasks row still has exactly one route of its own module.
  for (const forgedPath of [dashboard, "save", tasksRoute]) {
    await expect(
      admitRoutes(
        artifact.routes.map((row) => (row === dashboardRow ? { ...row, path: forgedPath } : row)),
      ),
    ).rejects.toMatchObject({
      name: "ArtifactAdmissionError",
      code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      message: expect.stringMatching(/^operation-row-forged: /u),
      failures: [{ repair: { params: { phase: "rederive", callable: dashboard } } }],
    });
  }
  // A module route is at the route path of the callable its handler names, with or without an
  // operation row: a second route on the tasks path that runs the dashboard function, and the
  // row-less `créer` route moved onto another path, are both refused.
  const misplaced = {
    name: "ArtifactAdmissionError",
    code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
    message: expect.stringMatching(/^module-route-path-mismatch: /u),
  };
  await expect(
    admitRoutes([...artifact.routes, { ...dashboardRow, path: tasksRoute }]),
  ).rejects.toMatchObject(misplaced);
  for (const forgedPath of ["src/tasks/operations.ts/other", dashboardRoute, "créer"]) {
    await expect(
      admitRoutes(
        artifact.routes.map((row) =>
          row.path === accentedRoute ? { ...row, path: forgedPath } : row,
        ),
      ),
    ).rejects.toMatchObject(misplaced);
  }

  const root = await mkdtemp(join(tmpdir(), "karst-same-name-"));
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
    const invoke = (path: string) => {
      const route = artifact.routes.find((row) => row.path === path)!;
      if (route.handler.kind !== "module") throw new Error("expected compiled module route");
      return executor.invoke(imageId, route.handler.id, ["x"], {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      });
    };
    await expect(invoke(dashboardRoute)).resolves.toBe("dashboard:x");
    await expect(invoke(tasksRoute)).resolves.toBe("tasks:x");
    await expect(invoke(accentedRoute)).resolves.toBe("créer:x");
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }

  // Each route path reaches its own function over HTTP; the callable id and the bare name reach none.
  const hostRoot = await mkdtemp(join(tmpdir(), "karst-same-name-host-"));
  await new FsArtifactStore(hostRoot).publish(artifact);
  const host = new ServerHost({
    tenantId: artifact.tenantId,
    artifactRoot: hostRoot,
    port: 0,
    authToken: "same-name-token",
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    budgets: { allocPerRequest: 100_000_000, residueDeadlineMs: 2000 },
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    artifactPins: pins,
    applicationDatabasePort: applicationDatabasePortForClient({
      query: async () => ({ rows: [] }),
    }),
  });
  try {
    await host.listen();
    await host.activate(artifact.v);
    const post = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${host.port()}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer same-name-token" },
        // A one-parameter function receives the request payload as its argument.
        body: JSON.stringify("x"),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    expect(await post(dashboardRoute)).toEqual({
      status: 200,
      body: { ok: true, value: "dashboard:x" },
    });
    expect(await post(tasksRoute)).toEqual({ status: 200, body: { ok: true, value: "tasks:x" } });
    for (const unreachable of ["save", encodeURIComponent(dashboard)]) {
      expect(await post(unreachable)).toMatchObject({
        status: 404,
        body: { ok: false, code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND" },
      });
    }
    // The host matches the request path as received and does not percent-decode it.
    // A URL carries `é` percent-encoded, so `créer`, served above through its
    // handler, is not reachable by its route path.
    expect(new URL(`http://127.0.0.1/${accentedRoute}`).pathname).toBe(
      "/src/tasks/operations.ts/cr%C3%A9er",
    );
    expect(await post(accentedRoute)).toMatchObject({
      status: 404,
      body: { ok: false, code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND" },
    });
  } finally {
    await host.close();
    await rm(hostRoot, { recursive: true, force: true });
  }
  // No module path needs percent-encoding: the project path grammar admits none that would.
  await expect(
    deriveProject([{ path: "src/été/operations.ts", source: operations("été") }]),
  ).rejects.toMatchObject({ code: "KST_MODULE_PATH_INVALID" });
}, 120_000);

// A server function is identified by its file and name. Derivation and
// publication only; the served paths are covered above.
test("a server function's identity follows its file: another file's same name leaves it unchanged, a move replaces it", async () => {
  const pins = { programId: "program:identity", activationId: "activation:identity" };
  const app =
    'import { UserNav } from "./dashboard/user-nav";\nexport default function App() { return <main><UserNav /></main>; }\n';
  const nav = (specifier: string) =>
    userNav("Dashboard").replace('"./operations"', JSON.stringify(specifier));
  /** What identifies the one `save` the dashboard navigation calls, from derivation to its published route. */
  const identityOf = async (
    files: readonly { path: string; source: string }[],
    modulePath: string,
  ) => {
    const project = await deriveProject(files, { routing: undefined, artifactPins: pins });
    const reference = project.nativeServerReferences!.references.find(
      (row) => row.modulePath === modulePath,
    )!;
    const operation = project.serverOperations!.find(
      (row) => row.callableId === reference.callableId,
    )!;
    const artifact = await buildAcceptedProjectArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId: "identity",
      coordinate: { kind: "module", carrierPath: "src/App.tsx" },
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: "src/App.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      }),
    });
    const routes = artifact.routes.filter(
      (row) =>
        row.handler.kind === "module" && row.handler.module === modulePath.replace(/\.ts$/u, ".js"),
    );
    return {
      identity: {
        callableId: reference.callableId,
        serverReferenceId: reference.serverReferenceId,
        callableVersion: reference.callableVersion,
        declarationId: reference.declarationId,
        operationVersion: operation.operationVersion,
        // The invocation journal stores the contract's callable id and version.
        journal: [operation.contract.callableId, operation.contract.version],
        route: routes.map((row) => [row.path, row.handler]),
      },
      // The dashboard navigation's action: the reference its `save` import binds.
      bound: project.nativeRouterActions!.roots.map((row) => [
        row.modulePath,
        row.exportName,
        row.serverReferenceId,
      ]),
      callableIds: project.serverOperations!.map((row) => row.callableId),
      routePaths: artifact.routes.map((row) => row.path).sort(),
    };
  };
  const dashboardPath = "src/dashboard/operations.ts";
  const base = [
    { path: dashboardPath, source: operations("dashboard") },
    { path: "src/dashboard/user-nav.tsx", source: nav("./operations") },
    { path: "src/App.tsx", source: app },
  ];
  const before = await identityOf(base, dashboardPath);
  expect(before.identity).toMatchObject({
    callableId: `${dashboardPath}#save`,
    journal: [`${dashboardPath}#save`, before.identity.operationVersion],
    route: [["src/dashboard/operations.ts/save", expect.objectContaining({ export: "save" })]],
  });
  expect(before.bound).toEqual([
    ["src/dashboard/user-nav.tsx", "saveDashboardNav", before.identity.serverReferenceId],
  ]);

  // An unrelated file gains the name (and sorts first): nothing about the dashboard function changes.
  const gained = await identityOf(
    [{ path: "src/admin/operations.ts", source: operations("admin") }, ...base],
    dashboardPath,
  );
  expect(gained.identity).toEqual(before.identity);
  expect(gained.bound).toEqual(before.bound);
  expect(gained.callableIds).toEqual(before.callableIds);
  expect(gained.routePaths).toEqual([
    "src/admin/operations.ts/save",
    "src/dashboard/operations.ts/save",
  ]);

  // The same function, unchanged, moved to another file: a new callable id, reference id, journal
  // identity and route path. Nothing of the old identity remains (decision 6).
  const movedPath = "src/billing/operations.ts";
  const moved = await identityOf(
    [
      { path: movedPath, source: operations("dashboard") },
      { path: "src/dashboard/user-nav.tsx", source: nav("../billing/operations") },
      { path: "src/App.tsx", source: app },
    ],
    movedPath,
  );
  expect(moved.identity).toMatchObject({
    callableId: `${movedPath}#save`,
    journal: [`${movedPath}#save`, moved.identity.operationVersion],
    route: [["src/billing/operations.ts/save", expect.objectContaining({ export: "save" })]],
  });
  expect(moved.identity.serverReferenceId).not.toBe(before.identity.serverReferenceId);
  expect(moved.identity.declarationId).toBeDefined();
  expect(moved.bound).toEqual([
    ["src/dashboard/user-nav.tsx", "saveDashboardNav", moved.identity.serverReferenceId],
  ]);
  expect(moved.callableIds).toEqual([`${movedPath}#save`]);
  expect(moved.routePaths).toEqual(["src/billing/operations.ts/save"]);
}, 120_000);
