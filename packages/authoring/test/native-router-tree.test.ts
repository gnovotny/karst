import type { ProjectSource } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { clientInputForRevision, resolveClientEntry } from "@karst/client-compiler/session-compile";
import { emitRevision as emitRevisionCore } from "../../client-compiler/src/compile/emit-revision-core";
import type { EmittedModule } from "../../client-compiler/src/compile/contracts";
import { describe, expect, test } from "vitest";

import {
  admitNativeRouterTreeProjection,
  deriveNativeRouterConstructionClosure,
  deriveNativeRouterTree,
  deriveNativeRouterTreeFromWitness,
  nativeRecordRoutesOfProjectV1,
  nativeRouterWitnessOwnerKindV1,
  type NativeRouterTreeProjection,
} from "../src/native-router-tree";
import {
  FileRouteRefusalError,
  nativeFactsViewV1,
  nativeRouteProjectionV1,
  nativeRouteRoutingOfProjectV1,
  normalizeProjectModules,
} from "@karst/nf-transform";
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import type { SlotId } from "@karst/atlas";
import {
  admittedNativeClientInput,
  nativeRouterTreeAllowsWarmPatch,
} from "../src/client-revision-core";
import {
  nativeFactsViewOfCompileWitnessV1,
  nativeRouterQueryUsePrintCountForTesting,
  optimisticMappingsOfCompileWitness,
} from "../src/native-router-query-census";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { deriveProject } from "../src/project-derive";
import {
  createServerAnalysisRetentionV1,
  type ServerAnalysisFrameV1,
  type ServerAnalysisPartV1,
  type ServerAnalysisRetentionV1,
} from "../src/server-analysis-retention";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PINS = Object.freeze({
  programId: "program-t4a",
  activationId: "activation-t4a",
});

const TEST_LIBRARY: EmittedModule = Object.freeze({
  bytes: new Uint8Array(),
  hash: "test-library",
  url: "https://karst.test/library.js",
  map: new Uint8Array(),
});
const TEST_ECOSYSTEM: EmittedModule = Object.freeze({
  bytes: new Uint8Array(),
  hash: "test-router",
  url: "https://karst.test/router.js",
  map: new Uint8Array(),
});

function emitInput(input: ReturnType<typeof clientInputForRevision>) {
  return emitRevisionCore(input, TEST_LIBRARY, async () => TEST_ECOSYSTEM);
}

function nestedSources(): ProjectSource {
  return [
    {
      path: "app/main.tsx",
      source: [
        'import { defineRoutes, query } from "@solidjs/router";',
        'export async function loadRoot(): Promise<string> { "use server"; return "root"; }',
        'export async function loadChild(id: string): Promise<string> { "use server"; return id; }',
        'export async function loadLiteral(value: string, flag: boolean): Promise<string> { "use server"; return value; }',
        'export const rootTodos = query(loadRoot, "root");',
        'export const childTodos = query(loadChild, "child");',
        'export const literalTodos = query(loadLiteral, "literal");',
        "export function Root() { return <div>{rootTodos()}</div>; }",
        "export function Child() { return <div>{childTodos()}</div>; }",
        "export const routes = defineRoutes([{",
        '  path: "/", component: Root, preload: () => {',
        "    rootTodos();",
        '    literalTodos("fixed", true);',
        "  },",
        "  children: [{",
        '    path: "/child/:id", component: Child,',
        "    preload: ({ params }) => childTodos(params.id),",
        "  }],",
        "}]);",
        "",
      ].join("\n"),
    },
  ];
}

function compileProject(derived: Awaited<ReturnType<typeof deriveProject>>) {
  return {
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
  };
}

/**
 * `files` with each module's `routes = defineRoutes([...])` const read by a `createRouter` table its
 * default export renders, the shape that owns a page tree. Appended, so authored offsets keep.
 */
function routed(files: ProjectSource): ProjectSource {
  return files.map((file) =>
    !/export const routes = defineRoutes[<(]/u.test(file.source) ||
    file.source.includes("createRouter")
      ? file
      : {
          ...file,
          source:
            `${file.source}\nimport { createRouter as createTableRouter } from "@solidjs/router";\n` +
            "export const Router = createTableRouter({ routes });\n" +
            (/^export default /mu.test(file.source)
              ? ""
              : "export default function RoutedApp() { return <Router />; }\n"),
        },
  );
}

let nestedDerivation: ReturnType<typeof deriveProject> | undefined;

/** The derivation of `files`, or of the constant `nestedSources()` once per file when omitted. */
function deriveFor(files?: ProjectSource): ReturnType<typeof deriveProject> {
  if (files !== undefined)
    return deriveProject(routed(files), { routing: undefined, artifactPins: PINS });
  nestedDerivation ??= deriveProject(routed(nestedSources()), {
    routing: undefined,
    artifactPins: PINS,
  });
  return nestedDerivation;
}

async function clientInputFor(files?: ProjectSource, helmRoot = false) {
  const derived = await deriveFor(files);
  const admitted = await admittedNativeClientInput({
    project: compileProject(derived),
    projectId: "project-t4a",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "native-router-tree-test",
        walEpoch: "native-router-tree-test-v1",
        seq: 0,
        projectId: `npr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
    ...(derived.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: derived.nativeRouterActions }),
    ...(helmRoot ? { helmRoot } : {}),
  });
  return admitted.revision;
}

async function projectionFor(files?: ProjectSource): Promise<NativeRouterTreeProjection> {
  return (await projectionWithProjectFor(files)).projection;
}

async function projectionWithProjectFor(files?: ProjectSource) {
  const derived = await deriveFor(files);
  const witness = derived.nativeSolidDataCompileWitness;
  if (witness === undefined) throw new Error("test fixture did not produce a native data witness");
  const project = compileProject(derived);
  const projection = deriveNativeRouterTreeFromWitness({
    witness,
    ...(nativeRouterWitnessOwnerKindV1(witness) !== "generated-root"
      ? {}
      : { generatedRootEntrySlot: resolveClientEntry(project, undefined, undefined).slot }),
  });
  return { project, projection };
}

/** The read `ownerId` owns is `ordinary-revalidation`: no owner route and no active-view row. */
function expectOrdinaryRevalidation(projection: NativeRouterTreeProjection, ownerId: string): void {
  const read = projection.reads.find((row) => row.ownerId === ownerId);
  expect(read).toMatchObject({ settlement: "ordinary-revalidation", ownerRouteIds: [] });
  expect(projection.activeView.some((row) => row.queryUseSiteId === read!.queryUseSiteId)).toBe(
    false,
  );
  expect(
    projection.classifications.find((row) => row.read.queryUseSiteId === read!.queryUseSiteId),
  ).toMatchObject({
    classification: "ordinary-revalidation",
    ownerRouteIds: [],
    activeLeafRouteIds: [],
  });
  expect(admitNativeRouterTreeProjection(projection)).toBe(projection);
}

/** A routed `Shell` that renders `Reader`, whose read of `todos` the shape may hide from the census. */
function readerShape(shell: readonly string[], imports: readonly string[] = []): ProjectSource {
  return [
    {
      path: "app/main.tsx",
      source: [
        'import { defineRoutes, query } from "@solidjs/router";',
        ...imports,
        'export async function load(): Promise<string> { "use server"; return "ok"; }',
        'export const todos = query(load, "todos");',
        "export function Reader() { return <p>{todos()}</p>; }",
        ...shell,
        'export const routes = defineRoutes([{ path: "/", component: Shell }]);',
        "",
      ].join("\n"),
    },
  ];
}

describe("native Router tree sidecar", () => {
  test("emits an executable Router module with bound native query references", async () => {
    const input = await clientInputFor();
    const emitted = await emitInput(input);
    const source = new TextDecoder().decode(emitted.cold.bytes);
    expect(source).toContain("_$bindNativeRouterQuery");
    expect(source).toContain("createRouter");
    expect(source).toContain("defineRoutes");
    expect(source).toContain("rootTodos");
    expect(source).toContain("childTodos");
    expect(emitted.nativeRouterTreeEmission).toEqual(input.nativeRouterTree);
  });

  // The server attempt's own check (P6): the client transport of an interpreted edit no longer
  // repeats it. A route table that is not a static closure, under a tree another revision admitted.
  test("refuses a Router initializer whose route values are not a static closure", async () => {
    const files = (routes: string): ProjectSource => [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          "export function Root() { return <div>root</div>; }",
          'function table() { return [{ path: "/", component: Root }]; }',
          `export const routes = defineRoutes(${routes});`,
          "",
        ].join("\n"),
      },
    ];
    const { project, projection } = await projectionWithProjectFor(
      files('[{ path: "/", component: Root }]'),
    );
    expect(deriveNativeRouterConstructionClosure(project, projection).length).toBeGreaterThan(0);
    const dynamic = compileProject(await deriveFor(files("table()")));
    expect(() => deriveNativeRouterConstructionClosure(dynamic, projection)).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        params: expect.objectContaining({ reason: "construction-closure" }),
      }),
    );
  });

  test("keeps generic defineRoutes type arguments out of the route construction value", async () => {
    const source = nestedSources()[0]!;
    const files: ProjectSource = [
      {
        ...source,
        source: source.source.replace("defineRoutes([{", "defineRoutes<RouteDefinition[]>([{"),
      },
    ];
    const projection = await projectionFor(files);
    expect(projection.emission.owner).toMatchObject({
      kind: "declaration",
      slot: "app/main.tsx#Router",
    });
    expect(projection.routes.map((route) => route.pathContract).sort()).toEqual([
      "/",
      "/child/:id",
    ]);
  });

  test("emits admitted query references and compiles the Router table the entry renders in place", async () => {
    const input = await clientInputFor();
    expect(input.entry).toBe("app/main.tsx#RoutedApp");
    expect(input.entryCarrier).toBe("app/main.tsx#RoutedApp");
    const route = input.declarations.find(
      (declaration) => declaration.def === "app/main.tsx#Router",
    )!;
    expect(route.placement).toBe("initializer");
    expect(route.source).toContain("createTableRouter(");
    expect(route.source).toContain('_$ref("app/main.tsx#Root")');
    expect(route.source).toContain('_$ref("app/main.tsx#Child")');
    const scope = input.declarations.find(
      (declaration) => declaration.def === "app/main.tsx#<module-scope>",
    )!;
    expect(scope.source).toContain("rootTodos = query(");
    expect(scope.source).toContain("childTodos = query(");
    expect(scope.source).toContain("literalTodos = query(");
    expect(scope.nativeRouterQueryUses).toHaveLength(3);
    expect(new Set(scope.nativeRouterQueryUses?.map((use) => use.queryId)).size).toBe(3);
    expect(
      input.declarations.filter((declaration) => declaration.nativeRouterQueryStub !== undefined),
    ).toHaveLength(3);
  });

  test("rewrites only route component properties, not authored metadata", async () => {
    const original = nestedSources()[0]!;
    const files: ProjectSource = [
      {
        ...original,
        source: original.source.replace(
          '  path: "/", component: Root, preload:',
          '  path: "/", info: { component: "metadata" }, component: Root, preload:',
        ),
      },
    ];
    const input = await clientInputFor(files);
    const scope = input.declarations.find(
      (declaration) => declaration.def === "app/main.tsx#<module-scope>",
    )!;
    expect(scope.source).toContain('component: "metadata"');
    expect(scope.source).toContain('_$nativeRouterComponents["app/main.tsx#Root"]');
  });

  test("retains the exact Router tree projection as client emission evidence", async () => {
    const input = await clientInputFor();
    expect(input.nativeRouterTree).toBeDefined();
    expect(input.nativeRouterTree?.serverPreloadRoster).toEqual(
      input.nativeRouterTree?.clientQueryRoster,
    );
    expect(input.nativeRouterTree?.reads).toHaveLength(5);
    expect(input.nativeRouterTree?.emission.preloadCalls).toHaveLength(3);
  });

  test("refuses a planted client query-roster omission before emission", async () => {
    const derived = await deriveFor();
    const witness = derived.nativeSolidDataCompileWitness!;
    const projection = await projectionFor();
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-omission",
        nativeRouterQueries: witness.census,
        nativeRouterTree: {
          ...projection,
          clientQueryRoster: projection.clientQueryRoster.slice(1),
        },
      }),
    ).toThrow(/server\/client query rosters disagree/u);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-preload-omission",
        nativeRouterQueries: witness.census,
        nativeRouterTree: {
          ...projection,
          emission: {
            ...projection.emission,
            preloadCalls: projection.emission.preloadCalls.slice(1),
          },
        },
      }),
    ).toThrow(/route-preload emission roster is incomplete/u);
  });

  test("refuses a planted route path that disagrees with the emitted defineRoutes tree", async () => {
    const derived = await deriveFor();
    const witness = derived.nativeSolidDataCompileWitness!;
    const projection = await projectionFor();
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-planted-route",
        nativeRouterQueries: witness.census,
        nativeRouterTree: {
          ...projection,
          routes: projection.routes.map((route, index) =>
            index === 0 ? { ...route, pathContract: "/planted" } : route,
          ),
        },
      }),
    ).toThrow(/route correspondence refused/u);
  });

  test("refuses a self-consistent planted route occurrence identity", async () => {
    const derived = await deriveFor();
    const witness = derived.nativeSolidDataCompileWitness!;
    const projection = await projectionFor();
    const leaf = projection.routes.find((route) => route.pathContract === "/child/:id")!;
    const identity = JSON.parse(
      decodeURIComponent(leaf.routeId.slice("route:".length)),
    ) as unknown[];
    identity[4] = [0, 9];
    const plantedRouteId = `route:${encodeURIComponent(JSON.stringify(identity))}`;
    const replaceRouteId = (routeId: string): string =>
      routeId === leaf.routeId ? plantedRouteId : routeId;
    const plantedRoutes = projection.routes.map((route) =>
      route.routeId === leaf.routeId
        ? {
            ...route,
            routeId: plantedRouteId,
            ...(route.preloadSiteId === undefined
              ? {}
              : {
                  preloadSiteId: `preload:${encodeURIComponent(
                    JSON.stringify([plantedRouteId, identity[5]]),
                  )}`,
                }),
          }
        : {
            ...route,
            parentRouteId:
              route.parentRouteId === undefined ? undefined : replaceRouteId(route.parentRouteId),
          },
    );
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-planted-occurrence",
        nativeRouterQueries: witness.census,
        nativeRouterTree: {
          ...projection,
          routes: plantedRoutes,
          reads: projection.reads.map((read) => ({
            ...read,
            ownerRouteIds: read.ownerRouteIds.map(replaceRouteId),
          })),
          activeView: projection.activeView.map((row) => ({
            ...row,
            leafRouteId: replaceRouteId(row.leafRouteId),
          })),
          serverPreloadRoster: projection.serverPreloadRoster.map((row) => ({
            ...row,
            ownerRouteIds: row.ownerRouteIds.map(replaceRouteId),
          })),
          clientQueryRoster: projection.clientQueryRoster.map((row) => ({
            ...row,
            ownerRouteIds: row.ownerRouteIds.map(replaceRouteId),
          })),
        },
      }),
    ).toThrow(/occurrence identity disagrees|route correspondence refused/u);
  });

  test("refuses a planted route component slot despite a valid local spelling", async () => {
    const derived = await deriveFor();
    const witness = derived.nativeSolidDataCompileWitness!;
    const projection = await projectionFor();
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-planted-component",
        nativeRouterQueries: witness.census,
        nativeRouterTree: {
          ...projection,
          emission: {
            ...projection.emission,
            components: projection.emission.components.map((component) =>
              component.localName === "Root"
                ? { ...component, slot: "app/main.tsx#Child" }
                : component,
            ),
          },
        },
      }),
    ).toThrow(/component roster disagrees with normalized component bindings/u);
  });

  test("refuses an ordinary-revalidation read that names owner routes at daemon and client admission", async () => {
    const derived = await deriveFor();
    const witness = derived.nativeSolidDataCompileWitness!;
    const projection = await projectionFor();
    const root = projection.routes.find((route) => route.parentRouteId === undefined)!;
    const child = projection.routes.find((route) => route.parentRouteId === root.routeId)!;
    const original = projection.reads.find(
      (read) => read.settlement === "active-key" && read.ownerRouteIds[0] === root.routeId,
    )!;
    const forged = {
      ...original,
      ownerRouteIds: [root.routeId, child.routeId].sort(),
      settlement: "ordinary-revalidation" as const,
    };
    const replaceRoster = (row: NativeRouterTreeProjection["serverRoster"][number]) =>
      row.queryUseSiteId === original.queryUseSiteId
        ? {
            ...row,
            ownerRouteIds: forged.ownerRouteIds,
            settlement: forged.settlement,
          }
        : row;
    const planted = {
      ...projection,
      reads: projection.reads.map((read) =>
        read.queryUseSiteId === original.queryUseSiteId ? forged : read,
      ),
      activeView: projection.activeView.filter(
        (row) => row.queryUseSiteId !== original.queryUseSiteId,
      ),
      classifications: projection.classifications.map((row) =>
        row.read.queryUseSiteId === original.queryUseSiteId
          ? { ...row, read: forged, ownerRouteIds: forged.ownerRouteIds }
          : row,
      ),
      serverRoster: projection.serverRoster.map(replaceRoster),
      clientRoster: projection.clientRoster.map(replaceRoster),
      serverPreloadRoster: projection.serverPreloadRoster.map(replaceRoster),
      clientQueryRoster: projection.clientQueryRoster.map(replaceRoster),
    };

    // An ordinary-revalidation read belongs to no active view, so it has no owner route (`docs/specs/data.md#queries`).
    expect(() => admitNativeRouterTreeProjection(planted)).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "route-ownership",
      }),
    );
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-overlap",
        nativeRouterQueries: witness.census,
        nativeRouterTree: planted,
      }),
    ).toThrow(/query-read roster is malformed/u);
  });

  test("refuses to emit a query reference without its admitted callable", async () => {
    const derived = await deriveFor();
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(() =>
      deriveNativeRouterTree({
        project: witness.project,
        view: nativeFactsViewOfCompileWitnessV1(witness),
        routing: witness.routing,
        routes: witness.routeProjection,
        queryCensus: witness.census,
        serverReferences: [],
        serverOperations: witness.serverOperations,
        routePreloadQueries: witness.routePreloadQueries,
        optimisticMappings: [],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "missing-query-use",
      }),
    );
  });

  test("emits one nested root/layout/leaf tree", async () => {
    const projection = await projectionFor();
    expect(projection.tree.kind).toBe("native-router-tree");
    expect(projection.tree.root.classification).toBe("root");
    expect(projection.tree.root.children).toHaveLength(1);
    expect(projection.tree.root.children[0]?.classification).toBe("leaf");
    const root = projection.routes.find((route) => route.pathContract === "/")!;
    const child = projection.routes.find((route) => route.pathContract === "/child/:id")!;
    expect(root.routeId).toMatch(/^route:/u);
    expect(child).toMatchObject({ parentRouteId: root.routeId });
  });

  test("classifies an intermediate authored route as a layout", async () => {
    const original = nestedSources()[0]!;
    const files: ProjectSource = [
      {
        ...original,
        source: original.source.replace(
          "    preload: ({ params }) => childTodos(params.id),",
          [
            "    preload: ({ params }) => childTodos(params.id),",
            '    children: [{ path: "/grandchild" }],',
          ].join("\n"),
        ),
      },
    ];
    const projection = await projectionFor(files);
    const layout = projection.tree.root.children[0]!;
    expect(layout.classification).toBe("layout");
    expect(layout.children).toEqual([
      expect.objectContaining({ classification: "leaf", pathContract: "/grandchild" }),
    ]);
    const leaf = projection.routes.find((route) => route.pathContract === "/grandchild")!;
    expect(projection.activeView.every((row) => row.leafRouteId === leaf.routeId)).toBe(true);
  });

  test("admits a pathless layout as Router's empty path contract, contributing no segment", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          "export function Shell(props: { children?: unknown }) { return <main>{props.children}</main>; }",
          "export function Group(props: { children?: unknown }) { return <div>{props.children}</div>; }",
          "export function Page() { return <p>page</p>; }",
          "export const routes = defineRoutes([{ component: Shell, children: [",
          '  { path: "/projects/:id", component: Group, children: [{ path: "", component: Group, children: [',
          '    { path: "/tasks", component: Page }] }] }] }]);',
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);
    expect(projection.tree.root).toMatchObject({
      pathContract: "",
      classification: "root",
      component: { kind: "declaration", slot: "app/main.tsx#Shell" },
    });
    const flatten = (node: typeof projection.tree.root): (typeof node)[] => [
      node,
      ...node.children.flatMap(flatten),
    ];
    expect(
      flatten(projection.tree.root).map((node) => [node.pathContract, node.classification]),
    ).toEqual([
      ["", "root"],
      ["/projects/:id", "layout"],
      ["", "layout"],
      ["/tasks", "leaf"],
    ]);
    // The generated client Router consumes the same tree: its route shape correspondence admits it.
    const input = await clientInputFor(files);
    expect(input.nativeRouterTree?.routes.map((route) => route.pathContract).sort()).toEqual([
      "",
      "",
      "/projects/:id",
      "/tasks",
    ]);
  });

  test("keeps refusing a route whose path is dynamic or may hide behind a spread", async () => {
    const refused = (route: string) =>
      projectionFor([
        {
          path: "app/main.tsx",
          source: [
            'import { defineRoutes } from "@solidjs/router";',
            "export function Page() { return <p>page</p>; }",
            'const base = { path: "/hidden" };',
            "const dynamic = String(Math.random());",
            `export const routes = defineRoutes([{ path: "/", component: Page, children: [${route}] }]);`,
            "",
          ].join("\n"),
        },
      ]);
    await expect(refused("{ ...base, component: Page }")).rejects.toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "route-root",
    });
    await expect(refused("{ path: dynamic, component: Page }")).rejects.toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "route-root",
    });
  });

  test("binds each route occurrence to the declaration Router renders", async () => {
    const original = nestedSources()[0]!;
    const files: ProjectSource = [
      {
        ...original,
        source: original.source
          .replace(
            "    preload: ({ params }) => childTodos(params.id),",
            [
              "    preload: ({ params }) => childTodos(params.id),",
              '    children: [{ path: "/group" }, { path: "/inline", component: () => <p>inline</p> },',
              '      { path: "/plain", component: Plain, search: { "~standard": {} } }, { path: "/again", component: Plain, search: undefined },',
              '      { path: "/called", component: Plain }],',
            ].join("\n"),
          )
          .replace(
            "export const routes",
            "export function Plain() { return <p>plain</p>; }\n" + "export const routes",
          )
          .replace(
            'import { defineRoutes, query } from "@solidjs/router";',
            'import { defineRoutes, query } from "@solidjs/router";',
          ),
      },
    ];
    const projection = await projectionFor(files);
    const byPath = new Map(
      projection.tree.routes.map((route) => [route.pathContract, route.component]),
    );
    expect(Object.fromEntries(byPath)).toEqual({
      "/": { kind: "declaration", slot: "app/main.tsx#Root" },
      "/child/:id": { kind: "declaration", slot: "app/main.tsx#Child" },
      "/group": { kind: "none" },
      "/inline": { kind: "unbound" },
      "/plain": { kind: "declaration", slot: "app/main.tsx#Plain" },
      "/again": { kind: "declaration", slot: "app/main.tsx#Plain" },
      "/called": { kind: "declaration", slot: "app/main.tsx#Plain" },
    });
    const flatten = (node: typeof projection.tree.root): (typeof node)[] => [
      node,
      ...node.children.flatMap(flatten),
    ];
    expect(
      Object.fromEntries(
        flatten(projection.tree.root).map((node) => [node.pathContract, node.declaresSearch]),
      ),
    ).toEqual({
      "/": false,
      "/child/:id": false,
      "/group": false,
      "/inline": false,
      "/plain": true,
      "/again": false,
      "/called": false,
    });
  });

  test("a route component produced by a call is unbound, so navigation never streams it", async () => {
    // lazy() and factories have no declaration slot. Module-scope lazy() or serverRouteComponent()
    // with a function argument is refused earlier (KST_UNSUPPORTED_SOURCE_FORM), so a factory call exercises the branch.
    const projection = await projectionFor([
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          'import { choose } from "./choose";',
          "export function Root() { return <main>root</main>; }",
          'export const routes = defineRoutes([{ path: "/", component: Root, children: [',
          '  { path: "/called", component: choose("plain") }] }]);',
          "",
        ].join("\n"),
      },
      {
        path: "app/choose.tsx",
        source:
          "export function Other() { return <p>other</p>; }\nexport function choose(name: string) { return Other; }\n",
      },
    ]);
    expect(
      Object.fromEntries(
        projection.tree.routes.map((route) => [route.pathContract, route.component]),
      ),
    ).toEqual({
      "/": { kind: "declaration", slot: "app/main.tsx#Root" },
      "/called": { kind: "unbound" },
    });
  });

  test("a route object with a spread or computed key is unbound and may carry matchFilters, so navigation never streams it", async () => {
    // The analyzer reads no property behind `...base` or `["key"]`; `component`, `search` or
    // `matchFilters` may hide there.
    const projection = await projectionFor([
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          "export function Root() { return <main>root</main>; }",
          "export function Plain() { return <p>plain</p>; }",
          "const base = { component: Plain };",
          'const schema = { search: { "~standard": {} } };',
          'export const routes = defineRoutes([{ path: "/", component: Root, children: [',
          '  { ...base, path: "/hidden" }, { ...schema, path: "/searched", component: Plain },',
          '  { path: "/computed/:n", component: Plain, ["matchFilters"]: { n: ["1", "2"] } },',
          '  { path: "/computed-component", ["component"]: Plain }] }]);',
          "",
        ].join("\n"),
      },
    ]);
    expect(
      Object.fromEntries(
        projection.tree.routes.map((route) => [
          route.pathContract,
          [route.component, route.matchFilters],
        ]),
      ),
    ).toEqual({
      "/": [{ kind: "declaration", slot: "app/main.tsx#Root" }, false],
      "/hidden": [{ kind: "unbound" }, true],
      "/searched": [{ kind: "unbound" }, true],
      "/computed/:n": [{ kind: "unbound" }, true],
      "/computed-component": [{ kind: "unbound" }, true],
    });
  });

  test("a route with authored matchFilters keeps its component and is marked, so the project never streams", async () => {
    // A Router over the sealed tree cannot run the filters; `uiRoutesStreamableV1` reads the mark.
    const projection = await projectionFor([
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          "export function Root(props: { children?: unknown }) { return <main>{props.children}</main>; }",
          "export function Plain() { return <p>plain</p>; }",
          'export const routes = defineRoutes([{ path: "/", component: Root, children: [',
          '  { path: "/:id", component: Plain, matchFilters: { id: ["a", "b"] } }, { path: "/x/:id", component: Plain }] }]);',
          "",
        ].join("\n"),
      },
    ]);
    expect(
      Object.fromEntries(
        projection.tree.routes.map((route) => [
          route.pathContract,
          [route.component, route.matchFilters],
        ]),
      ),
    ).toEqual({
      "/": [{ kind: "declaration", slot: "app/main.tsx#Root" }, false],
      "/:id": [{ kind: "declaration", slot: "app/main.tsx#Plain" }, true],
      "/x/:id": [{ kind: "declaration", slot: "app/main.tsx#Plain" }, false],
    });
  });

  test("composes every authored preload with its generated query calls", async () => {
    const projection = await projectionFor();
    expect(projection.tree.preloadFunctions).toHaveLength(2);
    expect(projection.tree.preloadFunctions.map((preload) => preload.composition)).toEqual([
      "authored-and-generated",
      "authored-and-generated",
    ]);
    expect(
      projection.tree.preloadFunctions.map((preload) => preload.generatedCalls.length).sort(),
    ).toEqual([1, 2]);
    expect(projection.tree.root.generatedPreload?.generatedCalls).toHaveLength(2);
  });

  test("turns component uses into active-key reads and route-preload carriers into route-preload reads", async () => {
    const projection = await projectionFor();
    expect(projection.reads).toHaveLength(5);
    expect(projection.classifications.map((row) => row.classification).sort()).toEqual([
      "active-key",
      "active-key",
      "route-preload",
      "route-preload",
      "route-preload",
    ]);
    expect(
      projection.reads
        .filter((read) => read.settlement === "active-key")
        .every((read) => read.arguments.length === 0),
    ).toBe(true);
  });

  test("reconstructs scalar literals and declared route parameters only", async () => {
    const projection = await projectionFor();
    const literal = projection.reads.find((read) => read.arguments.length === 2);
    const parameter = projection.reads.find((read) => read.arguments.length === 1);
    expect(literal?.arguments).toEqual([
      { kind: "literal", value: "fixed" },
      { kind: "literal", value: true },
    ]);
    expect(parameter?.arguments).toEqual([{ kind: "route-param", name: "id" }]);
  });

  test("includes ancestor and leaf reads in the complete simultaneously-active roster", async () => {
    const projection = await projectionFor();
    const leaf = projection.routes.find((route) => route.pathContract === "/child/:id")!.routeId;
    expect(projection.activeView).toHaveLength(projection.reads.length);
    expect(projection.activeView.every((row) => row.leafRouteId === leaf)).toBe(true);
    expect(new Set(projection.activeView.map((row) => row.queryUseSiteId))).toEqual(
      new Set(projection.reads.map((read) => read.queryUseSiteId)),
    );
  });

  test("requires equal server and client rosters and refuses a planted omission", async () => {
    const projection = await projectionFor();
    expect(projection.serverRoster).toEqual(projection.clientRoster);
    expect(() =>
      admitNativeRouterTreeProjection({
        ...projection,
        clientRoster: projection.clientRoster.slice(1),
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
      }),
    );
  });

  test("uses a generated root when no authored route syntax exists", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function App() { return <div>{todos()}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const { project, projection } = await projectionWithProjectFor(files);
    const construction = deriveNativeRouterConstructionClosure(project, projection);
    expect(projection.routes).toEqual([
      // The entry renders on every path: Router's unnamed catch-all.
      expect.objectContaining({ routeId: expect.stringMatching(/^route:/u), pathContract: "/*" }),
    ]);
    expect(projection.tree.root.source).toBeNull();
    expect(projection.activeView).toHaveLength(1);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        projection,
        projection,
        ["app/main.tsx#App"],
        construction,
        construction,
      ),
    ).toBe(true);
    const input = await clientInputFor(files);
    expect(input.entry).toBe("project-t4a#native-router-root");
    const source = new TextDecoder().decode((await emitInput(input)).cold.bytes);
    expect(source).toContain("_$defineNativeRoutes");
    expect(source).toContain('"project-t4a#native-router-root"');
  });

  test("composes HelmRoot(RouterRoot(App)) outside the generated Router root", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function App() { return <div>{todos()}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const input = await clientInputFor(files, true);
    expect(input.entry).toBe("project-t4a#host-helm-root");
    expect(input.entryCarrier).toBe("app/main.tsx#App");
    expect(input.foreignSpecifiers).toEqual(
      expect.arrayContaining(["@solidjs/router", "karst/helm"]),
    );
    const generated = input.declarations.filter(
      (row) => row.placement === "initializer" && row.def.startsWith("project-t4a#"),
    );
    expect(generated.map((row) => row.def)).toEqual([
      "project-t4a#native-router-root",
      "project-t4a#host-helm-root",
    ]);
    expect(generated[1]!.source).toContain(
      '_$createHelmRoot(_$ref("project-t4a#native-router-root"), _$containRootFault, _$rootClientOnly)',
    );
    expect(generated[0]!.source).toContain('_$ref("app/main.tsx#App")');
    const source = new TextDecoder().decode((await emitInput(input)).cold.bytes);
    expect(source).toContain('_$define("project-t4a#host-helm-root"');
    expect(source).toContain('_$define("project-t4a#native-router-root"');
  });

  test("wraps the entry that renders an authored Router table directly", async () => {
    const input = await clientInputFor(undefined, true);
    expect(input.entry).toBe("project-t4a#host-helm-root");
    expect(input.entryCarrier).toBe("app/main.tsx#RoutedApp");
    expect(input.declarations.some((row) => row.def === "project-t4a#native-router-root")).toBe(
      false,
    );
    expect(input.declarations.at(-1)!.source).toContain(
      '_$createHelmRoot(_$ref("app/main.tsx#RoutedApp"), _$containRootFault, _$rootClientOnly)',
    );
  });

  test("classifies a read in a component no route renders as ordinary-revalidation", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export default function App() { return <div>{todos()}</div>; }",
          "export function Unused() { return <aside>{todos()}</aside>; }",
          "",
        ].join("\n"),
      },
    ];
    expectOrdinaryRevalidation(await projectionFor(files), "app/main.tsx#Unused");
  });

  test("assigns a nested query-owning component to the exact generated root", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function Child() { return <aside>{todos()}</aside>; }",
          "export default function App() { return <main><Child /></main>; }",
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);
    expect(projection.reads).toHaveLength(1);
    expect(projection.reads[0]?.ownerId).toBe("app/main.tsx#Child");
    expect(projection.reads[0]?.ownerRouteIds).toEqual([projection.tree.root.routeId]);
  });

  test("retains a named route wrapper while assigning its rendered component read", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function App() { return <div>{todos()}</div>; }",
          "export function Wrapped() { return <App />; }",
          'export const routes = defineRoutes([{ path: "/", component: Wrapped }]);',
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);

    expect(projection.reads).toEqual([
      expect.objectContaining({
        ownerId: "app/main.tsx#App",
        ownerRouteIds: [projection.tree.root.routeId],
      }),
    ]);
    expect(projection.emission.components).toEqual([
      expect.objectContaining({ slot: "app/main.tsx#Wrapped" }),
    ]);
    const input = await clientInputFor(files);
    const emitted = new TextDecoder().decode((await emitInput(input)).cold.bytes);
    expect(emitted).toContain("function Wrapped");
    expect(emitted).toContain("function App");
  });

  test("a lazy row's component is the target module's exported declaration slot", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { createRouter } from "@solidjs/router";',
          'import { lazy } from "solid-js";',
          'const Team = lazy(() => import("./pages/about"), { export: "Team" });',
          "export const Router = createRouter({ routes: [",
          '  { path: "/", component: lazy(() => import("./pages/about")) },',
          '  { path: "/team", component: Team },',
          "] });",
          "export default function Main() { return <Router />; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/pages/about.tsx",
        source:
          "export default function About() { return <main>about</main>; }\n" +
          "export function Team() { return <main>team</main>; }\n",
      },
    ];
    const { project, projection } = await projectionWithProjectFor(files);
    // The inline call spells no local name; the `const` form spells its own.
    expect(projection.emission.components).toEqual([
      { localName: null, containerSlot: "app/main.tsx#Router", slot: "app/pages/about.tsx#About" },
      { localName: "Team", containerSlot: "app/main.tsx#Router", slot: "app/pages/about.tsx#Team" },
    ]);
    // Each lazy value is live: the table's construction reads neither the call nor the `const`.
    expect(deriveNativeRouterConstructionClosure(project, projection)).toEqual([
      "app/main.tsx#Router",
    ]);
    const emitted = new TextDecoder().decode(
      (await emitInput(await clientInputFor(files))).cold.bytes,
    );
    expect(emitted).toContain('"app/pages/about.tsx#About"');
    expect(emitted).toContain('"app/pages/about.tsx#Team"');
  });

  test.each([
    { name: "inline", component: "() => <App />", wrapper: "" },
    {
      name: "ordinary named function",
      component: "helper",
      wrapper: "function helper() { return <App />; }",
    },
    {
      name: "direct returned call",
      component: "Wrapped",
      wrapper: "function Wrapped() { return App(); }",
    },
  ])("derives the rendered owner through a $name route wrapper", async ({ component, wrapper }) => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { createRouter, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function App() { return <div>{todos()}</div>; }",
          wrapper,
          `export const Router = createRouter({ routes: [{ path: "/", component: ${component} }] });`,
          "export default function Main() { return <Router />; }",
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);

    expect(projection.reads).toEqual([
      expect.objectContaining({ ownerRouteIds: [projection.tree.root.routeId] }),
    ]);
    if (component.startsWith("()")) {
      expect(projection.emission.components).toEqual([]);
    }
    const input = await clientInputFor(files);
    await expect(emitInput(input)).resolves.toBeDefined();
  });

  test("classifies a read two render paths instantiate together as ordinary-revalidation", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function App() { return <div>{todos()}</div>; }",
          "export function Wrapped() { return <><App /><App /></>; }",
          'export const routes = defineRoutes([{ path: "/", component: Wrapped }]);',
          "",
        ].join("\n"),
      },
    ];

    expectOrdinaryRevalidation(await projectionFor(files), "app/main.tsx#App");
  });

  test("classifies a read owned by a self-recursive route component as ordinary-revalidation", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function App(props: { more: boolean }) {",
          "  return <><div>{todos()}</div>{props.more ? <App more={false} /> : null}</>;",
          "}",
          'export const routes = defineRoutes([{ path: "/", component: App }]);',
          "",
        ].join("\n"),
      },
    ];

    expectOrdinaryRevalidation(await projectionFor(files), "app/main.tsx#App");
  });

  test("classifies a query descendant of a mutually recursive wrapper cycle as ordinary-revalidation", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function Child() { return <div>{todos()}</div>; }",
          "export function First() { return <Second />; }",
          "export function Second() { return <><First /><Child /></>; }",
          'export const routes = defineRoutes([{ path: "/", component: First }]);',
          "",
        ].join("\n"),
      },
    ];

    expectOrdinaryRevalidation(await projectionFor(files), "app/main.tsx#Child");
  });

  test.each([
    {
      name: "a children() accessor",
      imports: ['import { children } from "solid-js";'],
      shell: [
        "export function Shell() { const detail = children(() => <Reader />); return <main>{detail()}</main>; }",
      ],
    },
    {
      name: "a computed view table call",
      imports: [],
      shell: [
        "export function Shell(props: { open?: string }) {",
        "  const views: Record<string, () => unknown> = { beside: () => <Reader />, below: () => <aside /> };",
        '  return <main>{views[props.open ?? "beside"]!() as never}</main>;',
        "}",
      ],
    },
    {
      name: "a render callback prop",
      imports: [],
      shell: [
        "function Frame(props: { render: () => unknown }) { return <section>{props.render() as never}</section>; }",
        "export function Shell() { return <Frame render={() => <Reader />} />; }",
      ],
    },
    {
      name: "a component passed as a prop",
      imports: ['import type { Component } from "solid-js";'],
      shell: [
        "function Frame(props: { body: Component }) { const Body = props.body; return <section><Body /></section>; }",
        "export function Shell() { return <Frame body={Reader} />; }",
      ],
    },
    {
      name: "one reader mounted twice",
      imports: [],
      shell: ["export function Shell() { return <main><Reader /><Reader /></main>; }"],
    },
  ])(
    "classifies a read the census cannot place on one instance, through $name, as ordinary-revalidation",
    async ({ imports, shell }) => {
      const files = readerShape(shell, imports);
      expectOrdinaryRevalidation(await projectionFor(files), "app/main.tsx#Reader");
      // The client compile admits the read and emits the project.
      await expect(emitInput(await clientInputFor(files))).resolves.toBeDefined();
    },
  );

  describe("an untraceable read of an optimistically mapped query", () => {
    const mapping = [
      'import { action } from "@solidjs/router";',
      'import { createOptimisticView, withOptimism } from "karst/reactive-data";',
      'async function createTask(projectId: string, title: string) { "use server"; return { id: projectId + title }; }',
      'export const create = withOptimism(action(createTask, "create"), { updates: [{',
      "  query: tasks, args: ([projectId]) => [projectId],",
      '  predict: ([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result.id }],',
      "}] });",
      'export function View() { return createOptimisticView(tasks, () => ["p"], { key: "id" }); }',
    ];
    const queries = [
      'import { query } from "@solidjs/router";',
      'async function readTasks(projectId: string) { "use server"; return [{ id: projectId, title: "old", done: false }]; }',
      'async function readOther(projectId: string) { "use server"; return projectId; }',
      'export const tasks = query(readTasks, "tasks");',
      'export const other = query(readOther, "other");',
    ];
    /** `Row` reads `read`; `App` renders `View` and `rows`; the mapping names `tasks`. */
    const sameModule = (read: string, rows: string): ProjectSource => [
      {
        path: "app/main.tsx",
        source: [
          ...queries,
          ...mapping,
          `export function Row() { return <li>{String(${read}("p"))}</li>; }`,
          `export default function App() { return <ul><View />${rows}</ul>; }`,
          "",
        ].join("\n"),
      },
    ];
    // The query, the mapping and the reader in three modules; the reader imports a re-export.
    const crossModule = (read: string, rows: string): ProjectSource => [
      { path: "app/data.ts", source: [...queries, ""].join("\n") },
      { path: "app/index.ts", source: 'export { tasks, other } from "./data";\n' },
      {
        path: "app/actions.tsx",
        source: ['import { tasks } from "./data";', ...mapping, ""].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { tasks, other } from "./index";',
          'import { View } from "./actions";',
          "void tasks; void other;",
          `export function Row() { return <li>{String(${read}("p"))}</li>; }`,
          `export default function App() { return <ul><View />${rows}</ul>; }`,
          "",
        ].join("\n"),
      },
    ];
    test.each([
      { name: "mounted twice", rows: "<Row /><Row />", reason: "multiple-active-instances" },
      { name: "rendered by no route", rows: "", reason: "unresolved-render-owner" },
    ])(
      "still refuses KST_QUERY_RENDER_OWNER_UNRESOLVED when $name, in one module or across modules",
      async ({ rows, reason }) => {
        for (const files of [sameModule, crossModule]) {
          await expect(projectionFor(files("tasks", rows))).rejects.toMatchObject({
            code: "KST_QUERY_RENDER_OWNER_UNRESOLVED",
            reason,
          });
          // The same shape reading a query no mapping names is admitted.
          expectOrdinaryRevalidation(await projectionFor(files("other", rows)), "app/main.tsx#Row");
        }
      },
    );
  });

  test("ignores a render cycle that cannot reach the managed query owner", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function First() { return <Second />; }",
          "export function Second() { return <First />; }",
          "export function App() { return <div>{todos()}</div>; }",
          'export const routes = defineRoutes([{ path: "/", component: App }]);',
          "",
        ].join("\n"),
      },
    ];

    const projection = await projectionFor(files);
    expect(projection.reads).toEqual([
      expect.objectContaining({ ownerRouteIds: [projection.tree.root.routeId] }),
    ]);
  });

  test("refuses route-preload arguments that are not literals or declared params", async () => {
    const original = nestedSources()[0]!;
    const files: ProjectSource = [
      {
        ...original,
        source: `${original.source.replace("childTodos(params.id)", "childTodos(readId())")}function readId(): string { return "1"; }\n`,
      },
    ];
    await expect(projectionFor(files)).rejects.toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "preload-arguments",
    });
  });

  test("admits any preload argument count a query's rest and optional parameters accept", async () => {
    const original = nestedSources()[0]!;
    const withPreload = (calls: string): ProjectSource => [
      {
        ...original,
        source: original.source
          .replace(
            'export const rootTodos = query(loadRoot, "root");',
            [
              'export const rootTodos = query(loadRoot, "root");',
              'export async function loadRest(...ids: string[]): Promise<string> { "use server"; return ids.join(); }',
              'export async function loadOptional(id: string, tag?: string): Promise<string> { "use server"; return id; }',
              'export const restTodos = query(loadRest, "rest");',
              'export const optionalTodos = query(loadOptional, "optional");',
            ].join("\n"),
          )
          .replace("    rootTodos();", `    rootTodos();\n${calls}`),
      },
    ];
    const projection = await projectionFor(
      withPreload(
        [
          "    restTodos();",
          '    restTodos("a", "b", "c");',
          '    optionalTodos("a");',
          '    optionalTodos("a", "b");',
        ].join("\n"),
      ),
    );
    expect(
      projection.reads
        .filter((read) => read.settlement === "route-preload")
        .map((read) => read.arguments.length)
        .sort(),
    ).toEqual([0, 0, 1, 1, 2, 2, 3]);
    for (const call of ["    optionalTodos();", '    optionalTodos("a", "b", "c");']) {
      await expect(projectionFor(withPreload(call))).rejects.toMatchObject({
        code: "KST_ROUTE_PRELOAD_ARGUMENT_COUNT",
        fault: "user",
        params: { expectedMin: 1, expectedMax: 2 },
      });
    }
  });

  test("does not confuse a same-spelled local constant with the route parameter", async () => {
    const original = nestedSources()[0]!;
    const files: ProjectSource = [
      {
        ...original,
        source: original.source.replace(
          "preload: ({ params }) => childTodos(params.id)",
          'preload: ({ params }) => { const id = "fixed"; return childTodos(id); }',
        ),
      },
    ];
    await expect(projectionFor(files)).rejects.toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "preload-arguments",
    });
  });

  test("emits a cross-module named preload from its exact owning declaration", async () => {
    const files: ProjectSource = [
      {
        path: "app/data.ts",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "",
        ].join("\n"),
      },
      {
        path: "app/preload.ts",
        source: [
          'import { todos } from "./data";',
          "export function preloadChild() {",
          "  return todos();",
          "}",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          'import { todos } from "./data";',
          'import { preloadChild } from "./preload";',
          "export function Child() { return <div>{todos()}</div>; }",
          'export const routes = defineRoutes([{ path: "/child", component: Child, preload: preloadChild }]);',
          "",
        ].join("\n"),
      },
    ];
    const input = await clientInputFor(files);
    expect(input.nativeRouterTree?.emission.preloadCalls).toEqual([
      expect.objectContaining({ ownerSlot: "app/preload.ts#preloadChild" }),
    ]);
    const source = new TextDecoder().decode((await emitInput(input)).cold.bytes);
    expect(source).toContain("function preloadChild");
    expect(source).toContain("createRouter");
  });

  test("keeps the query-only lane free of executable query declarations", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export default function App() { return <div>{todos()}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(routed(files), { routing: undefined, artifactPins: PINS });
    const input = clientInputForRevision({
      routing: undefined,
      project: compileProject(derived),
      projectId: "project-t3b-only",
      nativeRouterQueries: derived.nativeSolidDataCompileWitness!.census,
    });
    expect(input.declarations.some((row) => row.def === "app/main.tsx#todos")).toBe(false);
  });

  test("keeps a query-free shared authored child as two route occurrences", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function Root() { return <div>{todos()}</div>; }",
          "export function Child() { return <div>child</div>; }",
          'const child = { path: "/child", component: Child };',
          'export const routes = defineRoutes([{ path: "/", component: Root, children: [',
          '  { path: "/a", children: [child] },',
          '  { path: "/b", children: [child] },',
          "] }]);",
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);
    expect(projection.tree.root.classification).toBe("root");
    expect(projection.tree.root.children).toHaveLength(2);
    expect(projection.tree.root.children.map((route) => route.children)).toEqual([
      [expect.objectContaining({ pathContract: "/child" })],
      [expect.objectContaining({ pathContract: "/child" })],
    ]);
    expect(new Set(projection.routes.map((route) => route.routeId)).size).toBe(5);
    expect(projection.reads.filter((read) => read.settlement === "route-preload")).toHaveLength(0);
    expect(projection.activeView).toHaveLength(2);
    const input = await clientInputFor(files);
    const route = input.declarations.find(
      (declaration) => declaration.def === "app/main.tsx#Router",
    )!;
    const scope = input.declarations.find(
      (declaration) => declaration.def === "app/main.tsx#<module-scope>",
    )!;
    expect(route.source).toContain("_$nativeRouterComponents");
    expect(scope.source).toContain('path: "/"');
    expect(scope.source).toContain('path: "/child"');
    expect(scope.source).toContain("_$nativeRouterComponents");
    const emitted = new TextDecoder().decode((await emitInput(input)).cold.bytes);
    expect(emitted).toContain("_$nativeRouterComponents");
    expect(emitted).toContain('path: "/"');
    expect(emitted).toContain("Object.getOwnPropertyDescriptors");
    expect(emitted).toContain(
      "children !== undefined && (!Array.isArray(children) || children.length !== 0)",
    );
    for (const occurrence of projection.routes) {
      expect(emitted).toContain(JSON.stringify(occurrence.routeId));
    }
  });

  test("keeps one lexical read across mutually exclusive shared component routes", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export default function App() { return <div>{todos()}</div>; }",
          "export function Other() { return <div>other</div>; }",
          "export const routes = defineRoutes([",
          '  { path: "/", component: App },',
          '  { path: "/right", component: App },',
          '  { path: "/other", component: Other },',
          "]);",
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);
    const read = projection.reads[0]!;
    const childRoutes = projection.routes.filter(
      (route) =>
        route.parentRouteId !== undefined &&
        (route.pathContract === "/" || route.pathContract === "/right"),
    );
    const unrelated = projection.routes.find((route) => route.pathContract === "/other")!;
    expect(projection.reads).toHaveLength(1);
    expect(read.ownerRouteIds).toEqual(childRoutes.map((route) => route.routeId).sort());
    expect(projection.activeView.map((row) => row.leafRouteId).sort()).toEqual(
      childRoutes.map((route) => route.routeId).sort(),
    );
    expect(projection.activeView.some((row) => row.leafRouteId === unrelated.routeId)).toBe(false);
    const input = await clientInputFor(files);
    await expect(emitInput(input)).resolves.toBeDefined();
  });

  test("keeps one lexical read across reused nested route-object occurrences", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function Child() { return <div>{todos()}</div>; }",
          "export function Other() { return <div>other</div>; }",
          'const child = { path: "/child", component: Child };',
          "export const routes = defineRoutes([",
          '  { path: "/a", children: [child] },',
          '  { path: "/b", children: [child] },',
          '  { path: "/c", component: Other },',
          "]);",
          "",
        ].join("\n"),
      },
    ];
    const projection = await projectionFor(files);
    const read = projection.reads[0]!;
    const owners = projection.routes.filter((route) => route.pathContract === "/child");
    const unrelated = projection.routes.find((route) => route.pathContract === "/c")!;
    expect(projection.reads).toHaveLength(1);
    expect(read.ownerRouteIds).toEqual(owners.map((route) => route.routeId).sort());
    expect(projection.activeView.map((row) => row.leafRouteId).sort()).toEqual(
      owners.map((route) => route.routeId).sort(),
    );
    expect(projection.activeView.some((row) => row.leafRouteId === unrelated.routeId)).toBe(false);
    const input = await clientInputFor(files);
    const scope = input.declarations.find(
      (declaration) => declaration.def === "app/main.tsx#<module-scope>",
    )!;
    expect(scope.source.match(/import \{[^}]*\bquery \} from "@solidjs\/router"/gu)).toHaveLength(
      1,
    );
    await expect(emitInput(input)).resolves.toBeDefined();
  });

  test("refuses one preload call shared by multiple route occurrences", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function Child() { return <div>child</div>; }",
          'const child = { path: "/child", component: Child, preload: () => todos() };',
          "export const routes = defineRoutes([",
          '  { path: "/a", children: [child] },',
          '  { path: "/b", children: [child] },',
          "]);",
          "",
        ].join("\n"),
      },
    ];
    await expect(projectionFor(files)).rejects.toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "route-ownership",
    });
  });

  test("forces cold when an authored preload owner changes without changing the Router tree", async () => {
    const sources = (value: number): ProjectSource => [
      {
        path: "app/data.ts",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "",
        ].join("\n"),
      },
      {
        path: "app/preload.ts",
        source: `export function preloadChild() { return ${value}; }\n`,
      },
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          'import { todos } from "./data";',
          'import { preloadChild } from "./preload";',
          "export function Child() { return <div>{todos()}</div>; }",
          'export const routes = defineRoutes([{ path: "/child", component: Child, preload: preloadChild }]);',
          "",
        ].join("\n"),
      },
    ];
    const predecessorResult = await projectionWithProjectFor(sources(1));
    const successorResult = await projectionWithProjectFor(sources(2));
    const predecessor = predecessorResult.projection;
    const successor = successorResult.projection;
    const predecessorConstruction = deriveNativeRouterConstructionClosure(
      predecessorResult.project,
      predecessor,
    );
    const successorConstruction = deriveNativeRouterConstructionClosure(
      successorResult.project,
      successor,
    );
    expect(successor).toEqual(predecessor);
    expect(successorConstruction).toEqual([
      "app/main.tsx#Router",
      "app/main.tsx#routes",
      "app/preload.ts#preloadChild",
    ]);
    expect(successor.emission.authoredPreloadOwnerSlots).toEqual(["app/preload.ts#preloadChild"]);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        successor,
        predecessor,
        ["app/preload.ts#preloadChild"],
        successorConstruction,
        predecessorConstruction,
      ),
    ).toBe(false);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        successor,
        predecessor,
        ["app/main.tsx#Child"],
        successorConstruction,
        predecessorConstruction,
      ),
    ).toBe(true);
  });

  test("forces cold when authored route metadata captures a changed external declaration", async () => {
    const sources = (filter: string): ProjectSource => [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export function Child() { return <div>{todos()}</div>; }",
          `const filters = { id: ["${filter}"] };`,
          'const child = { path: "/:id", component: Child, matchFilters: filters };',
          "export const routes = defineRoutes([child]);",
          "",
        ].join("\n"),
      },
    ];
    const predecessorResult = await projectionWithProjectFor(sources("a"));
    const successorResult = await projectionWithProjectFor(sources("b"));
    const predecessor = predecessorResult.projection;
    const successor = successorResult.projection;
    const predecessorConstruction = deriveNativeRouterConstructionClosure(
      predecessorResult.project,
      predecessor,
    );
    const successorConstruction = deriveNativeRouterConstructionClosure(
      successorResult.project,
      successor,
    );
    expect(successor).toEqual(predecessor);
    expect(successorConstruction).toEqual([
      "app/main.tsx#Router",
      "app/main.tsx#child",
      "app/main.tsx#filters",
      "app/main.tsx#routes",
    ]);
    expect(successor.emission.authoredRouteSourceSlots).toEqual([
      "app/main.tsx#Router",
      "app/main.tsx#child",
    ]);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        successor,
        predecessor,
        ["app/main.tsx#filters"],
        successorConstruction,
        predecessorConstruction,
      ),
    ).toBe(false);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        successor,
        predecessor,
        ["app/main.tsx#Child"],
        successorConstruction,
        predecessorConstruction,
      ),
    ).toBe(true);

    const derived = await deriveProject(routed(sources("b")), {
      routing: undefined,
      artifactPins: PINS,
    });
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: compileProject(derived),
        projectId: "project-t4a-planted-route-source",
        nativeRouterQueries: derived.nativeSolidDataCompileWitness!.census,
        nativeRouterTree: {
          ...successor,
          emission: {
            ...successor.emission,
            authoredRouteSourceSlots: successor.emission.authoredRouteSourceSlots.slice(1),
          },
        },
      }),
    ).toThrow(/route source roster disagrees with normalized route bindings/u);
  });

  test("forces cold when route construction reads a destructuring default", async () => {
    const files = (fallback: string): ProjectSource => [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          `const fallback = "${fallback}";`,
          "const config: { info?: string } = {};",
          "const { info = fallback } = config;",
          "export function Child() { return <div>child</div>; }",
          'const child = { path: "/child", component: Child, info };',
          "export const routes = defineRoutes([child]);",
          "",
        ].join("\n"),
      },
    ];
    const predecessorResult = await projectionWithProjectFor(files("a"));
    const successorResult = await projectionWithProjectFor(files("b"));
    const predecessorConstruction = deriveNativeRouterConstructionClosure(
      predecessorResult.project,
      predecessorResult.projection,
    );
    const successorConstruction = deriveNativeRouterConstructionClosure(
      successorResult.project,
      successorResult.projection,
    );

    expect(successorConstruction).toEqual([
      "app/main.tsx#Router",
      "app/main.tsx#child",
      "app/main.tsx#config",
      "app/main.tsx#fallback",
      "app/main.tsx#info",
      "app/main.tsx#routes",
    ]);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        successorResult.projection,
        predecessorResult.projection,
        ["app/main.tsx#fallback"],
        successorConstruction,
        predecessorConstruction,
      ),
    ).toBe(false);
  });

  test("keeps a component cold when separate route metadata captures the same declaration", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          "export function Child() { return <div>child</div>; }",
          'const child = { path: "/child", component: Child, info: Child };',
          "export const routes = defineRoutes([child]);",
          "",
        ].join("\n"),
      },
    ];
    const { project, projection } = await projectionWithProjectFor(files);
    const construction = deriveNativeRouterConstructionClosure(project, projection);
    expect(construction).toEqual([
      "app/main.tsx#Child",
      "app/main.tsx#Router",
      "app/main.tsx#child",
      "app/main.tsx#routes",
    ]);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        projection,
        projection,
        ["app/main.tsx#Child"],
        construction,
        construction,
      ),
    ).toBe(false);
  });

  test("follows imported helpers and their private construction dependencies", async () => {
    const files: ProjectSource = [
      {
        path: "app/config.ts",
        source: ['const prefix = "tenant";', "export const routeInfo = { prefix };", ""].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          'import { routeInfo } from "./config";',
          "export function Child() { return <div>child</div>; }",
          'export const routes = defineRoutes([{ path: "/child", component: Child, info: routeInfo }]);',
          "",
        ].join("\n"),
      },
    ];
    const { project, projection } = await projectionWithProjectFor(files);
    const construction = deriveNativeRouterConstructionClosure(project, projection);
    expect(construction).toEqual([
      "app/config.ts#prefix",
      "app/config.ts#routeInfo",
      "app/main.tsx#Router",
      "app/main.tsx#routes",
    ]);
    expect(
      nativeRouterTreeAllowsWarmPatch(
        projection,
        projection,
        ["app/config.ts#prefix"],
        construction,
        construction,
      ),
    ).toBe(false);
  });

  test("retains Router parts across an unrelated edit and re-derives those that read an edited module", async () => {
    const sources = (homeModule: string, label: string): ProjectSource => [
      {
        path: "app/data.ts",
        source:
          'import { query } from "@solidjs/router";\n' +
          'export async function load(): Promise<string> { "use server"; return "ok"; }\n' +
          'export const todos = query(load, "todos");\n',
      },
      { path: "app/home.tsx", source: "export function Home() { return <div>home</div>; }\n" },
      {
        path: "app/home2.tsx",
        source: "export function Home() { return <section>home two</section>; }\n",
      },
      {
        path: "app/about.tsx",
        source:
          'import { todos } from "./data";\nexport function About() { return <p>{todos()}</p>; }\n',
      },
      // The barrel: the route rows of `main.tsx` and the render edges of `shell.tsx` read it.
      {
        path: "app/pages.ts",
        source: `export { Home } from "./${homeModule}";\nexport { About } from "./about";\n`,
      },
      {
        path: "app/shell.tsx",
        source: 'import { About } from "./pages";\nexport function Shell() { return <About />; }\n',
      },
      { path: "app/util.ts", source: `export const label = "${label}";\n` },
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          'import { Home } from "./pages";',
          'import { Shell } from "./shell";',
          'export const routes = defineRoutes([{ path: "/", component: Home }, { path: "/shell", component: Shell }]);',
          "",
        ].join("\n"),
      },
    ];
    const treeInput = async (files: ProjectSource) => {
      const witness = (
        await deriveProject(routed(files), { routing: undefined, artifactPins: PINS })
      ).nativeSolidDataCompileWitness;
      if (witness === undefined)
        throw new Error("test fixture did not produce a native data witness");
      return {
        project: witness.project,
        view: nativeFactsViewOfCompileWitnessV1(witness),
        routing: witness.routing,
        routes: witness.routeProjection,
        queryCensus: witness.census,
        serverReferences: witness.serverReferences,
        serverOperations: witness.serverOperations,
        routePreloadQueries: witness.routePreloadQueries,
        optimisticMappings: optimisticMappingsOfCompileWitness(witness),
      };
    };
    /** The tree derived through `retention`, the Router parts it derived, and a cold tree. */
    const derive = async (
      retention: ServerAnalysisRetentionV1,
      files: ProjectSource,
      affected: readonly string[],
    ) => {
      const input = await treeInput(files);
      const modules = new Map(input.project.files.map((file) => [file.path, file.nf.id]));
      const frame = retention.frame({
        modules,
        affected: new Set(affected),
        context: "router-tree-test",
      });
      const derived: string[] = [];
      const recording: ServerAnalysisFrameV1 = Object.freeze({
        ...frame,
        part<T>(path: string, name: string, key: string, part: () => ServerAnalysisPartV1<T>): T {
          return frame.part(path, name, key, () => {
            derived.push(`${name} ${path}`);
            return part();
          });
        },
      });
      const tree = deriveNativeRouterTree({ ...input, frame: recording });
      frame.finish(modules.keys());
      return {
        tree,
        derived: derived.sort(),
        cold: deriveNativeRouterTree(await treeInput(files)),
      };
    };

    const retention = createServerAnalysisRetentionV1();
    const first = await derive(retention, sources("home", "one"), []);
    // One render-edge part per module; route rows are the view's own per-module rows.
    expect(first.derived).toHaveLength(8);
    expect(first.tree).toEqual(first.cold);

    // `util.ts` is read by no other module: only its own parts are derived again.
    const unrelated = await derive(retention, sources("home", "two"), ["app/util.ts"]);
    expect(unrelated.derived).toEqual(["router-render-edges app/util.ts"]);
    expect(unrelated.tree).toEqual(first.tree);

    // Retargeting the barrel's `Home` re-derives the parts of every module that read the barrel;
    // the parts of `data`, `home`, `home2`, `about` and `util` are reused.
    const retargeted = await derive(retention, sources("home2", "two"), ["app/pages.ts"]);
    expect(retargeted.derived).toEqual(
      ["app/main.tsx", "app/pages.ts", "app/shell.tsx"].map(
        (path) => `router-render-edges ${path}`,
      ),
    );
    expect(retargeted.tree).toEqual(retargeted.cold);
    expect(retargeted.tree).not.toEqual(first.tree);
    expect(JSON.stringify(retargeted.tree)).toContain("app/home2.tsx#Home");
  });
});

describe("route-tree owner union", () => {
  const routing: RoutingConfigurationV1 = { directory: "src/routes", pages: "files" };
  const routerModule =
    'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
    'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });';
  async function fileRouteProject(
    files: Readonly<Record<string, string>> = {
      "src/router.ts": routerModule,
      "src/routes/people/[id].tsx":
        'export const route = { info: { record: "people" } };\n' +
        "export default function Person() { return <main />; }",
      "src/routes/people/index.tsx":
        'export const route = { info: { list: "people" } };\n' +
        "export default function People() { return <main />; }",
    },
  ) {
    const project = await normalizeProjectModules(
      Object.entries(files).map(([path, source]) => ({ path, source })),
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const view = nativeFactsViewV1({
      files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    });
    const paths = project.files.map((file) => file.path);
    const routes = nativeRouteRoutingOfProjectV1(view, paths, routing, "test-project");
    return {
      project,
      view,
      routing: routes,
      projection: nativeRouteProjectionV1({ view, paths, ...routes }),
    };
  }
  const treeOf = (input: Awaited<ReturnType<typeof fileRouteProject>>) => () =>
    deriveNativeRouterTree({
      project: input.project,
      view: input.view,
      routing: input.routing,
      routes: input.projection,
      queryCensus: { queries: [], sources: [], bindings: [], uses: [] },
      serverReferences: [],
      serverOperations: [],
      routePreloadQueries: [],
      optimisticMappings: [],
    });

  test("an exported defineRoutes const routes nothing; a createRouter table over defineRoutes consts owns the rows", async () => {
    const ownerOf = async (sources: readonly { path: string; source: string }[]) => {
      const declared = await normalizeProjectModules(
        sources.map(({ path, source }) => ({ path, source })),
        { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
      );
      const view = nativeFactsViewV1({
        files: declared.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
      });
      const paths = declared.files.map((file) => file.path);
      return nativeRouteProjectionV1({ view, paths, routing: undefined, inventory: undefined });
    };
    // Without a `createRouter` table it is an ordinary value: a generated root renders the entry.
    expect(await ownerOf(nestedSources())).toEqual({ owner: null, rows: [] });
    // The table, not a `defineRoutes` const it composes, owns the rows: the entry renders it.
    const table = (routes: string) => [
      {
        path: "src/router.tsx",
        source:
          'import { createRouter, defineRoutes } from "@solidjs/router";\n' +
          "function Home() { return <main>home</main>; }\n" +
          routes,
      },
    ];
    for (const routes of [
      'const routes = defineRoutes([{ path: "/", component: Home }]);\n' +
        "export const Router = createRouter({ routes });\n",
      'const a = defineRoutes([{ path: "/", component: Home }]);\n' +
        'const b = defineRoutes([{ path: "/b", component: Home }]);\n' +
        'export const Router = createRouter({ routes: [{ path: "/a", children: a }, { path: "/c", children: b }] });\n',
    ]) {
      const { owner } = await ownerOf(table(routes));
      expect(owner, routes).toMatchObject({
        kind: "declaration",
        slot: "src/router.tsx#Router",
        anchor: { path: "src/router.tsx" },
      });
    }
  });

  test("file pages derive the tree from the projection's rows and project record routes", async () => {
    const input = await fileRouteProject({
      "src/router.ts": routerModule,
      "src/routes/people.tsx":
        "export default function PeopleLayout(props: { children?: unknown }) { return <section />; }",
      "src/routes/people/[id].tsx":
        'export const route = { info: { record: "people" }, matchFilters: { id: ["1", "2"] } };\n' +
        "export default function Person() { return <main />; }",
      "src/routes/people/index.tsx":
        'export const route = { info: { list: "people" } };\n' +
        "export default function People() { return <main />; }",
    });
    expect(input.projection.owner).toMatchObject({
      kind: "file-routes",
      routerSlot: "src/router.ts#Router",
    });
    const tree = treeOf(input)();
    const ids = input.projection.rows.map((row) =>
      row.row.kind === "file-route" ? row.row.routeId : "",
    );
    // Route ids, parents and paths are the projection's; the root outlet is the synthetic `/` root.
    expect(tree.emission.owner).toBe(input.projection.owner);
    expect(tree.emission.syntheticRoot).toBe(true);
    expect(tree.tree.root.routeId).toBe(ids[0]);
    expect(tree.routes.map((row) => row.routeId).sort()).toEqual([...ids].sort());
    expect(
      tree.tree.root.children.map((row) => [
        row.pathContract,
        row.children.map((child) => child.pathContract),
      ]),
    ).toEqual([["/people", ["/", "/:id"]]]);
    expect(tree.emission.components).toEqual([
      {
        localName: null,
        containerSlot: "src/router.ts#Router",
        slot: "src/routes/people.tsx#PeopleLayout",
      },
      {
        localName: null,
        containerSlot: "src/router.ts#Router",
        slot: "src/routes/people/index.tsx#People",
      },
      {
        localName: null,
        containerSlot: "src/router.ts#Router",
        slot: "src/routes/people/[id].tsx#Person",
      },
    ]);
    expect(tree.emission.filePages?.pages).toEqual(
      ids.slice(1).map((routeId, index) => ({
        routeId,
        component: tree.emission.components[index]!.slot,
        config: [null, "src/routes/people/index.tsx#route", "src/routes/people/[id].tsx#route"][
          index
        ],
      })),
    );
    expect(tree.emission.authoredRouteSourceSlots).toEqual([
      "src/router.ts#Router",
      "src/routes/people/[id].tsx#route",
      "src/routes/people/index.tsx#route",
    ]);
    const person = tree.tree.routes.find((row) => row.pathContract === "/:id")!;
    expect(person).toMatchObject({
      classification: "leaf",
      record: "people",
      matchFilters: true,
      component: { kind: "declaration", slot: "src/routes/people/[id].tsx#Person" },
    });
    expect(tree.tree.routes.find((row) => row.pathContract === "/")).toMatchObject({
      list: "people",
      matchFilters: false,
    });
    // The construction closure is the Router declaration and each page's configuration.
    expect(deriveNativeRouterConstructionClosure(input.project, tree)).toEqual([
      "src/router.ts#Router",
      "src/routes/people/[id].tsx#route",
      "src/routes/people/index.tsx#route",
    ]);
    const output = nativeRecordRoutesOfProjectV1(input.project, routing);
    expect(Object.fromEntries(output.records)).toEqual({ people: ["/people/:id"] });
    expect(Object.fromEntries(output.lists)).toEqual({ people: ["/people"] });
  });

  test("file pages without one router root refuse with the inventory's code, never a generated root", async () => {
    const page = "export default function About() { return <main />; }";
    for (const [files, code] of [
      [{ "src/routes/about.tsx": page }, "KST_ROUTER_ROOT_MISSING"],
      [
        {
          "src/routes/about.tsx": page,
          "src/app.tsx":
            'import { defineRoutes } from "@solidjs/router"; ' +
            'function Home() { return <main />; } export const routes = defineRoutes([{ path: "/", component: Home }]);',
        },
        "KST_ROUTER_ROOT_CONFLICT",
      ],
    ] as const) {
      const input = await fileRouteProject(files);
      expect(input.projection.owner).toBeNull();
      expect(treeOf(input)).toThrow(FileRouteRefusalError);
      expect(treeOf(input)).toThrow(expect.objectContaining({ code, fault: "user" }));
      expect(() => nativeRecordRoutesOfProjectV1(input.project, routing)).toThrow(
        expect.objectContaining({ code }),
      );
    }
  });

  test("an API-only route directory without a Router root has no page tree: the entry renders under a generated root", async () => {
    const input = await fileRouteProject({
      "src/app.tsx": "export default function App() { return <main />; }",
      "src/routes/api/health.ts": 'export function GET() { return new Response("ok"); }',
    });
    expect(input.routing.inventory!.diagnostics).toEqual([]);
    expect(input.projection).toEqual({ owner: null, rows: [] });
    const tree = deriveNativeRouterTree({
      project: input.project,
      view: input.view,
      routing: input.routing,
      routes: input.projection,
      queryCensus: { queries: [], sources: [], bindings: [], uses: [] },
      serverReferences: [],
      serverOperations: [],
      routePreloadQueries: [],
      optimisticMappings: [],
      generatedRootEntrySlot: "src/app.tsx#App" as SlotId,
    });
    expect(tree.emission.owner.kind).toBe("generated-root");
    expect(tree.emission.filePages).toBeUndefined();
    expect(nativeRecordRoutesOfProjectV1(input.project, routing)).toEqual({
      records: new Map(),
      lists: new Map(),
    });
  });

  test("an API-only route file is no page: the page structure names page modules only", async () => {
    const input = await fileRouteProject({
      "src/router.ts": routerModule,
      "src/routes/index.tsx": "export default function Home() { return <main />; }",
      "src/routes/api/health.ts": 'export function GET() { return new Response("ok"); }',
    });
    expect(input.routing.inventory!.pages.map((page) => page.file)).toEqual([
      "src/routes/index.tsx",
    ]);
    expect(
      input.projection.rows.map((row) => (row.source.kind === "file" ? row.source.file : "")),
    ).toEqual(["virtual:file-routes", "src/routes/index.tsx"]);
  });

  test("file pages compile the authored Router into an initializer over the inline eager manifest", async () => {
    const files: ProjectSource = Object.entries({
      "src/router.ts": routerModule,
      "src/App.tsx":
        'import { Router } from "./router"; export default function App() { return <Router />; }',
      "src/routes/people.tsx":
        "export default function PeopleLayout(props: { children?: unknown }) { return <section>{props.children}</section>; }",
      "src/routes/people/[id].tsx":
        'export const route = { info: { record: "people" } };\n' +
        "export default function Person() { return <main />; }",
      "src/routes/index.tsx": "export default function Home() { return <main />; }",
    }).map(([path, source]) => ({ path, source }));
    const derived = await deriveProject(files, {
      routing,
      projectScope: "test-project",
      artifactPins: PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(nativeRouterWitnessOwnerKindV1(witness)).toBe("file-routes");
    const tree = deriveNativeRouterTreeFromWitness({ witness });
    const project = compileProject(derived);
    expect(tree.emission.filePages?.structure.routes.map((row) => row.file)).toEqual([
      "virtual:file-routes",
      "src/routes/index.tsx",
      "src/routes/people.tsx",
      "src/routes/people/[id].tsx",
    ]);
    const input = clientInputForRevision({
      routing,
      project,
      projectId: "project-file-routes",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
        derived,
        Object.freeze({
          sessionId: "native-router-tree-test",
          walEpoch: "native-router-tree-test-v1",
          seq: 0,
          projectId: `npr2_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      ),
      nativeRouterQueries: witness.census,
      nativeRouterTree: tree,
    });
    // The authored entry renders the Router; the Router declaration is its generated initializer.
    expect(input.entry).toBe("src/App.tsx#App");
    expect(input.foreignSpecifiers).toEqual(["@solidjs/router", "@solidjs/router/fs"]);
    const router = input.declarations.find((row) => row.def === "src/router.ts#Router")!;
    expect(router.placement).toBe("initializer");
    expect(router.source).not.toContain("virtual:file-routes");
    expect(router.source).not.toContain("import(");
    expect(router.source).toContain("fileRoutes([{");
    expect(router.source).toContain('_$define("src/router.ts#Router", Router)');
    for (const slot of [
      "src/routes/index.tsx#Home",
      "src/routes/people.tsx#PeopleLayout",
      "src/routes/people/[id].tsx#Person",
    ]) {
      expect(router.source).toContain(`_$ref(${JSON.stringify(slot)})`);
    }
    const app = input.declarations.find((row) => row.def === "src/App.tsx#App")!;
    expect(app.source).toContain("Router");
    const emitted = await emitInput(input);
    const text = new TextDecoder().decode(emitted.cold.bytes);
    expect(text).toContain("$component");
    expect(text).toContain("src/routes/people/[id].tsx#<module-scope>");
  });
});

describe("native Router query census use prints", () => {
  /** `nestedSources()` with fresh query keys (a worker may have printed it) and statements in `Child`. */
  function sources(childPrefix: string): ProjectSource {
    return [
      {
        path: "app/main.tsx",
        source: nestedSources()[0]!
          .source.replaceAll('"root")', '"print-reuse-root")')
          .replaceAll('"child")', '"print-reuse-child")')
          .replaceAll('"literal")', '"print-reuse-literal")')
          .replace(
            "export function Child() { return <div>{childTodos()}</div>; }",
            `export function Child() { ${childPrefix}return <div>{childTodos()}</div>; }`,
          ),
      },
    ];
  }
  async function printsAndUses(files: ProjectSource) {
    const before = nativeRouterQueryUsePrintCountForTesting();
    const derived = await deriveProject(routed(files), { routing: undefined, artifactPins: PINS });
    const witness = derived.nativeSolidDataCompileWitness!;
    return {
      prints: nativeRouterQueryUsePrintCountForTesting() - before,
      uses: witness.census.uses,
      preloads: witness.routePreloadQueries,
    };
  }

  test("prints an unchanged declaration once across derivations and reprints an edited one", async () => {
    // Root, Child and routes (both preload functions are in it) hold the query uses.
    const first = await printsAndUses(sources(""));
    expect(first.prints).toBe(3);
    expect(first.preloads).toHaveLength(3);
    const again = await printsAndUses(sources(""));
    expect(again.prints).toBe(0);
    expect(again.uses).toEqual(first.uses);
    expect(again.preloads).toEqual(first.preloads);
    const edited = await printsAndUses(sources('const label = "edited"; void label; '));
    expect(edited.prints).toBe(1);
    // Source offsets after Child move; the routes print does not.
    expect(edited.preloads.map((use) => use.sourceUse.start)).not.toEqual(
      first.preloads.map((use) => use.sourceUse.start),
    );
    expect(edited.preloads.map((use) => use.printed)).toEqual(
      first.preloads.map((use) => use.printed),
    );
    const childUse = (uses: typeof first.uses) =>
      uses.find((use) => use.ownerSlot === "app/main.tsx#Child")!.printed;
    // Two statements printed above its return move the Child use down two lines.
    expect(childUse(edited.uses).startLine - childUse(first.uses).startLine).toBe(2);
    expect(edited.uses.find((use) => use.ownerSlot === "app/main.tsx#Root")).toEqual(
      first.uses.find((use) => use.ownerSlot === "app/main.tsx#Root"),
    );
  });
});
