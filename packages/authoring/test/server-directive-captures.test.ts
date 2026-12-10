import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";
import { serverRoutePathOf, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  admitSelectedArtifactForServing,
  ModuleExecutor,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { normalizeProjectModules } from "@karst/nf-transform";
import { asReleaseImageId, nativeCallableKeyOf } from "@karst/atlas";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";

import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { compileRevisionImage } from "../src/client-revision";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";

async function ecosystemBuilder(): Promise<EcosystemBundleBuilder> {
  const [library, ecosystem] = await Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]);
  return Object.assign(async () => ecosystem, { library });
}

/** Publishes `project`, whose one module is `app/main.tsx`, and invokes each reference's route. */
async function invokePublished(
  project: Awaited<ReturnType<typeof deriveProject>>,
  pins: { readonly programId: string; readonly activationId: string },
  references: readonly { readonly callableId: string }[],
  args: readonly unknown[],
): Promise<readonly unknown[]> {
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-invoke-published",
    profile: BOUNDED_SERVER_NF_PROFILE,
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
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      artifactPins: pins,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-invoke-published-"));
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
    const results: unknown[] = [];
    for (const reference of references) {
      const route = artifact.routes.find(
        (candidate) => candidate.path === serverRoutePathOf(reference.callableId),
      )!;
      if (route.handler.kind !== "module") throw new Error("expected module route");
      results.push(
        await executor.invoke(imageId, route.handler.id, args, {
          event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        }),
      );
    }
    return results;
  } finally {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
}

test("a directive function may use module state but refuses an enclosing component capture", async () => {
  const moduleState = `import { query } from "@solidjs/router";
let shared = 0;
function App(props: {}) {
  const load = query(async (id: string): Promise<string> => {
    "use server";
    shared = shared + 1;
    return id + ":" + String(shared);
  }, "task");
  return <div>{String(load)}</div>;
}`;
  await expect(
    normalizeProjectModules([{ path: "app/main.tsx", source: moduleState }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }),
  ).resolves.toBeDefined();

  const captured = `import { query } from "@solidjs/router";
function App(props: { id: string }) {
  const load = query(async (): Promise<string> => {
    "use server";
    return props.id;
  }, "task");
  return <div>{String(load)}</div>;
}`;
  await expect(
    normalizeProjectModules([{ path: "app/main.tsx", source: captured }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }),
  ).rejects.toMatchObject({
    code: "KST_SERVER_FUNCTION_INVALID",
    fault: "user",
    repair: {
      id: "fix-server-operation",
      params: { reason: "enclosing-capture", captures: ["props"] },
    },
  });
});

test("a directive function in an ordinary wrapper derives an executable operation", async () => {
  const project = await deriveProject(
    [
      {
        path: "app/main.tsx",
        source: `function wrap<T>(value: T, options: { eager: boolean }): T { void options; return value; }
let shared = 0;
const wrapped = wrap(async (id: string): Promise<string> => {
  "use server";
  shared = shared + 1;
  return id + ":" + String(shared);
}, { eager: true });`,
      },
    ],
    {
      routing: undefined,
      artifactPins: {
        programId: "program:directive-function",
        activationId: "activation:directive-function",
      },
    },
  );

  expect(project.serverOperations).toEqual([
    expect.objectContaining({
      declarationId: expect.any(String),
      callableId: expect.stringMatching(/^b3:/u),
      projection: expect.objectContaining({ kind: "server-function-ref" }),
    }),
  ]);
  expect(project.nativeServerReferences?.references).toEqual([
    expect.objectContaining({
      declarationId: project.serverOperations![0]!.declarationId,
      callableId: project.serverOperations![0]!.callableId,
      transport: "operation",
    }),
  ]);
});

test("a private component's local server arrow retains database effects and executable authority", async () => {
  const project = await deriveProject(
    [
      {
        path: "src/App.tsx",
        source: `import { collection, count } from "karst/db";
export const Task = collection("task", { title: { type: "text" } });
function List() {
  const load = async () => { "use server"; return count({ collection: "task" }); };
  return <button onClick={() => load()}>Load</button>;
}
export default function App() { return <List />; }`,
      },
    ],
    {
      routing: undefined,
      artifactPins: {
        programId: "program:local-server-arrow",
        activationId: "activation:local-server-arrow",
      },
      // The row's effects below are the analysis' own.
      effectsAnalysis: true,
    },
  );
  expect(project.serverOperations).toHaveLength(1);
  expect(project.nativeServerReferences?.references).toMatchObject([{ transport: "operation" }]);
  expect(project.serverOperations![0]!.contract.effects.direct).toEqual(["reads task (exact)"]);
});

// An inline server function is a client value holding its server reference, so a name bound to one
// passes as a prop whatever its body names. The body below names an import and a module binding.
const PROP_IMPORTS = `import { collection, count } from "karst/db";
import { CsvDownloadAction } from "karst/catalog";
export const Task = collection("task", { title: { type: "text" } });
const LABEL = "PROP-BODY";
function Child(props: { rows: () => Promise<unknown> }) {
  return <button onClick={() => void props.rows()}>Run</button>;
}
`;
const PROP_ARROW = `async () => { "use server"; return LABEL + String(await count({ collection: "task" })); }`;
const PROP_OPTIONS = {
  routing: undefined,
  artifactPins: { programId: "program:prop", activationId: "activation:prop" },
  authorImportableMembership: acceptedSourceAuthorImportableMembership(),
};
const CSV = (rows: string) =>
  `<CsvDownloadAction label="Export" confirmation="Sure?" rows={${rows}} columns={[{ key: "title", header: "Title" }]} filename="task.csv" />`;

test.each([
  [
    "a local arrow on a component of this module",
    `export function App() { const load = ${PROP_ARROW}; return <Child rows={load} />; }`,
  ],
  [
    "a local arrow on an imported component",
    `export function App() { const load = ${PROP_ARROW}; return ${CSV("load")}; }`,
  ],
  [
    "a local function expression",
    `export function App() { const load = async function () { "use server"; return LABEL + String(await count({ collection: "task" })); }; return <Child rows={load} />; }`,
  ],
  [
    "a local arrow through a const alias",
    `export function App() { const load = ${PROP_ARROW}; const alias = load; return <Child rows={alias} />; }`,
  ],
  [
    "a local arrow as a member of a const object",
    `export function App() { const load = ${PROP_ARROW}; const api = { load }; return <Child rows={api.load} />; }`,
  ],
  [
    "a local arrow on a native handler",
    `export function App() { const load = ${PROP_ARROW}; return <button onClick={load}>Run</button>; }`,
  ],
  [
    "a module-scope arrow on an imported component",
    `const load = ${PROP_ARROW};\nexport function App() { return ${CSV("load")}; }`,
  ],
])("an inline server function reaches a prop as %s", async (_name, app) => {
  const project = await deriveProject([{ path: "src/App.tsx", source: PROP_IMPORTS + app }], {
    ...PROP_OPTIONS,
    // The row's effects below are the analysis' own.
    effectsAnalysis: true,
  });
  expect(project.serverOperations).toHaveLength(1);
  expect(project.serverOperations![0]!.contract.effects.direct).toEqual(["reads task (exact)"]);
  const [reference, ...rest] = project.nativeServerReferences!.references;
  expect(rest).toEqual([]);
  expect(reference).toMatchObject({ transport: "operation" });

  let client = "";
  await compileRevisionImage({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "project:prop",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "prop",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"e".repeat(32)}`,
    }),
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    clientEcosystemBuilder: await ecosystemBuilder(),
    ports: {
      publish: async (modules) => {
        client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
        return { imageId: asReleaseImageId(`b3:${"d".repeat(32)}`) };
      },
    },
  });
  expect(client).toContain(nativeCallableKeyOf(reference!));
  expect(client).not.toContain('"use server"');
  expect(client).not.toContain("await count");
});

test.each([
  [
    "a module-scope arrow on a component of this module",
    `const load = ${PROP_ARROW};\nexport function App() { return <Child rows={load} />; }`,
    "KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION",
  ],
  [
    "the attribute value itself",
    `export function App() { return <Child rows={${PROP_ARROW}} />; }`,
    "KST_SERVER_FUNCTION_INVALID",
  ],
])("an inline server function refuses as %s", async (_name, app, code) => {
  await expect(
    deriveProject([{ path: "src/App.tsx", source: PROP_IMPORTS + app }], PROP_OPTIONS),
  ).rejects.toMatchObject({ code, fault: "user" });
});

test("an inline server function passed as a prop publishes and runs on its route", async () => {
  const pins = { programId: "program:prop-run", activationId: "activation:prop-run" } as const;
  const project = await deriveProject(
    [
      {
        path: "app/main.tsx",
        source: `const LABEL = "prop:";
function Child(props: { rows: (value: string) => Promise<string> }) {
  return <button onClick={() => void props.rows("x")}>Run</button>;
}
export function App() {
  const load = async (value: string): Promise<string> => { "use server"; return LABEL + value; };
  return <Child rows={load} />;
}
`,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  await expect(
    invokePublished(project, pins, project.nativeServerReferences!.references, ["x"]),
  ).resolves.toEqual(["prop:x"]);
}, 120_000);

test("a component-local query keeps query transport for its directive function", async () => {
  const sources = [
    {
      path: "app/main.tsx",
      source: `import { query } from "@solidjs/router";
export function App() {
  const load = query(async (id: string): Promise<string> => {
    "use server";
    return "server:" + id;
  }, "nested-load");
  return <button>{String(load)}</button>;
}`,
    },
  ];
  const project = await deriveProject(sources, {
    routing: undefined,
    artifactPins: {
      programId: "program:nested-query",
      activationId: "activation:nested-query",
    },
  });

  expect(project.nativeRouterQueryReferences?.serverReferences).toEqual([
    expect.objectContaining({ transport: "query" }),
  ]);
  expect(project.nativeServerReferences?.references).toEqual([]);

  const normalized = {
    autofixCount: project.autofixCount,
    rewrites: project.rewrites,
    classDegrades: [],
    files: project.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  let client = "";
  await compileRevisionImage({
    project: normalized,
    projectId: "project:nested-query",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    clientEcosystemBuilder: await ecosystemBuilder(),
    ports: {
      publish: async (modules) => {
        client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
        return { imageId: asReleaseImageId(`b3:${"b".repeat(32)}`) };
      },
    },
  });
  const reference = project.nativeRouterQueryReferences!.serverReferences[0]!;
  // The declaration is a component-scoped managed query: its stub carries the query reference.
  expect(project.nativeSolidDataCompileWitness?.census.queries).toEqual([
    expect.objectContaining({
      exportName: "load",
      declarationOccurrencePath: "root.1.2.0",
      sourceServerReferenceId: reference.serverReferenceId,
    }),
  ]);
  expect(client).toContain(
    nativeCallableKeyOf({ callableId: reference.callableId, transport: "query" }),
  );
  expect(client).not.toContain(reference.serverReferenceId);
  expect(client).toMatch(/_\$queryFactory\(query, _\$query_load\$App\$/u);
  expect(client).not.toContain('"use server"');
});

test("client compilation replaces only the directive function and keeps its nested wrapper", async () => {
  const sources = [
    {
      path: "app/main.tsx",
      source: `const wrap = (label: string, value: unknown) => value;
export function App() {
  const load = wrap("late", async (id: string): Promise<string> => {
    "use server";
    return "server:" + id;
  });
  return <button>{String(load)}</button>;
}`,
    },
  ];
  const pins = {
    programId: "program:directive-client",
    activationId: "activation:directive-client",
  };
  const derived = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const normalized = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  let client = "";
  await compileRevisionImage({
    project: normalized,
    projectId: "project:directive-client",
    admittedServerReferences: derived.nativeServerReferences,
    clientEcosystemBuilder: await ecosystemBuilder(),
    ports: {
      publish: async (modules) => {
        client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
        return { imageId: asReleaseImageId(`b3:${"a".repeat(32)}`) };
      },
    },
  });

  expect(client).toMatch(/wrap\$[^(]+\("late", _\$server_/u);
  const [operation] = derived.nativeServerReferences!.references;
  expect(client).toContain(nativeCallableKeyOf(operation!));
  expect(client).not.toContain(operation!.serverReferenceId);
  expect(client).not.toContain('"use server"');
  expect(client).not.toContain('return "server:" + id');
});

// The inner function leaves the client with the outer one, whose stub replaces both.
test.each([
  [
    "a module-scope server function",
    `const outer = async (value: string): Promise<string> => {
  "use server";
  const inner = async (v: string): Promise<string> => { "use server"; return "INNER-BODY " + v; };
  return "OUTER-BODY " + (await inner(value));
};
export function App() { return <button onClick={() => void outer("x")}>go</button>; }`,
  ],
  [
    "a component's action literal",
    `import { action } from "@solidjs/router";
export function App() {
  const save = action(async (value: string): Promise<string> => {
    "use server";
    const inner = async (v: string): Promise<string> => { "use server"; return "INNER-BODY " + v; };
    return "OUTER-BODY " + (await inner(value));
  }, "save");
  return <button onClick={() => void save("x")}>go</button>;
}`,
  ],
])(
  "a directive function nested in another server source compiles without either body: %s",
  async (_name, source) => {
    const sources = [{ path: "app/main.tsx", source }];
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: {
        programId: "program:directive-nested",
        activationId: "activation:directive-nested",
      },
    });
    let client = "";
    await compileRevisionImage({
      project: await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      }),
      projectId: "project:directive-nested",
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
      nativeRouterActions: derived.nativeRouterActions,
      clientEcosystemBuilder: await ecosystemBuilder(),
      ports: {
        publish: async (modules) => {
          client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
          return { imageId: asReleaseImageId(`b3:${"a".repeat(32)}`) };
        },
      },
    });
    expect(client).not.toContain("OUTER-BODY");
    expect(client).not.toContain("INNER-BODY");
    expect(client).not.toContain('"use server"');
  },
);

// The Router declaration is printed by its own emitter; it prints the same projection (#1134 review).
test.each([
  [
    "a route preload",
    `{ path: "/", component: Home, preload: () => { const load = async (id: string): Promise<string> => { "use server"; return "server:" + id; }; void load("x"); } }`,
  ],
  [
    "an inline route component",
    `{ path: "/", component: Home }, { path: "/b", component: () => { const load = async (id: string): Promise<string> => { "use server"; return "server:" + id; }; return <button onClick={() => load("x")}>b</button>; } }`,
  ],
])(
  "a directive function inside the Router declaration never reaches the client: %s",
  async (_name, routes) => {
    const sources = [
      {
        path: "app/main.tsx",
        source: `import { defineRoutes } from "@solidjs/router";
export function Home() { return <p>home</p>; }
export const routes = defineRoutes([${routes}]);
`,
      },
    ];
    const derived = await deriveProject(sources, {
      routing: undefined,
      artifactPins: {
        programId: "program:directive-route",
        activationId: "activation:directive-route",
      },
    });
    const normalized = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    let client = "";
    await compileRevisionImage({
      project: normalized,
      projectId: "project:directive-route",
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
      nativeRouterActions: derived.nativeRouterActions,
      clientEcosystemBuilder: await ecosystemBuilder(),
      ports: {
        publish: async (modules) => {
          client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
          return { imageId: asReleaseImageId(`b3:${"c".repeat(32)}`) };
        },
      },
    });

    const [reference, ...rest] = derived.nativeServerReferences!.references;
    expect(rest).toEqual([]);
    expect(client).toMatch(/const load = _\$server_/u);
    expect(client).toContain(
      `bind(${JSON.stringify({ callableKey: nativeCallableKeyOf(reference!) })})`,
    );
    expect(client).not.toContain(reference!.serverReferenceId);
    expect(client).not.toContain('"use server"');
    expect(client).not.toContain('return "server:" + id');
  },
);

// One module may hold the same inline server body twice. Each occurrence is its own callable with
// its own generated route, so publish finds a route's body by occurrence, not by content id alone.
test("two components holding the same inline server body publish and run one route each", async () => {
  const pins = {
    programId: "program:inline-twins",
    activationId: "activation:inline-twins",
  } as const;
  const component = (name: string) => `function ${name}(props: {}) {
  const save = action(async (value: string): Promise<string> => { "use server"; return "twin:" + value; }, "${name}");
  return <button onClick={() => void save("x")}>${name}</button>;
}
`;
  const sources = [
    {
      path: "app/main.tsx",
      source: `import { action } from "@solidjs/router";
${component("Left")}${component("Right")}export function App(props: {}) { return <main><Left /><Right /></main>; }
`,
    },
  ];
  const project = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const references = project.nativeRouterActions!.roots.map((root) =>
    project.nativeServerReferences!.references.find(
      (row) => row.serverReferenceId === root.serverReferenceId,
    )!,
  );
  expect(new Set(references.map((row) => row.callableId)).size).toBe(2);
  expect(new Set(references.map((row) => row.declarationId)).size).toBe(1);
  await expect(invokePublished(project, pins, references, ["x"])).resolves.toEqual([
    "twin:x",
    "twin:x",
  ]);
}, 120_000);
