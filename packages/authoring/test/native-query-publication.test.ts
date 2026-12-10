import { describe, expect, test } from "vitest";
import { asReleaseImageId } from "@karst/atlas";
import { programClientSuccessorFor } from "../../client-runtime/test/image/fixtures/program-client-successor";
import { programNativeQueryCallableOf } from "../../app-host/src/program-native-query";
import { selectedArtifactQueryBindingsForInvocation } from "../../app-host/src/module-executor";
import {
  admitSelectedArtifactForServing,
  deriveServerExecutionManifest,
  selectedArtifactExecutionSlotOf,
} from "../../app-host/src/selected-artifact-admission";
import { releaseImageIdOfArtifact } from "../../app-host/src/artifact-image";
import { computeReleaseImage } from "../../app-host/src/artifact-image";
import {
  APP,
  SCHEMA,
  SERVER,
} from "../../project-service/test/helpers/interpreted-application-source";
import { issuedServerRecordOf } from "../../app-host/src/interpreted-install";

import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import { deriveProject } from "../src/project-derive";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";
import { projectServerContributorProjectionV1 } from "../src/project-server-contributor-projection";
import { retainServerOperationContributorProjectionV1 } from "../src/server-operation-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { partitionedArtifactLinkedOwnerSelectionV1 } from "../src/publish";

const ARTIFACT_PINS = Object.freeze({
  programId: "program:native-query-publication",
  activationId: "activation:native-query-publication",
});

describe("native query server publication", () => {
  async function publishedQueryArtifact(
    withLinkedPartition: boolean,
    clientProbe = 'Object.defineProperty(globalThis, "__nativeQuery", { value: tasks });',
    interpreted = false,
    sourceDirective = "",
    app?: string,
  ) {
    const project = await deriveProject(
      [
        {
          path: "src/App.tsx",
          source:
            app ??
            `
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));
export default function App() {
  ${clientProbe}
  return <main>{tasks()}</main>;
}
`,
        },
        {
          path: "src/query-source.ts",
          source: `
${sourceDirective}
import { GET } from "@solidjs/web/server-functions";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const listTasks = GET(async (): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return drizzle.select({ id: task.id, title: task.title }).from(task);
});
`,
        },
        {
          path: "src/schema.ts",
          source:
            'import { collection } from "karst/db";\nexport const task = collection("task", { title: { type: "text", required: true } });\n',
        },
        ...(withLinkedPartition
          ? [
              {
                path: "src/linked.ts",
                source: `
"use server";
"use interpreter";
export function linkedValue(): string { return "linked"; }
`,
              },
            ]
          : []),
      ],
      {
        routing: undefined,
        artifactPins: ARTIFACT_PINS,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      },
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

    return buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant-native-query-publication",
      admissionConfiguration: {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        defaultExecutor: interpreted
          ? { client: "interpreter", server: "interpreter" }
          : { client: "esm", server: "esm" },
      },
      coordinate: {
        kind: "publication",
        versionId: "version-native-query-publication",
        carrierPath: "src/App.tsx",
      },
      nativeSolidDataOperations,
    });
  }

  test.each(["src/source.ts", "src/App.tsx"])(
    "retains genuine unwrapped ESM server source with carrier %s for a program readonly query",
    async (carrierPath) => {
      const source = 'export function title(value: string): string { "use server"; return value; }';
      const project = await deriveProject(
        [
          { path: "src/source.ts", source },
          {
            path: "src/App.tsx",
            source: "export default function App() { return <main>app</main>; }",
          },
        ],
        { routing: undefined, artifactPins: ARTIFACT_PINS },
      );
      const artifact = await buildAcceptedProjectArtifact({
        project,
        tenantId: "tenant-program-unwrapped-source",
        admissionConfiguration: {
          ...DEFAULT_ADMISSION_CONFIGURATION_V1,
          defaultExecutor: { client: "esm", server: "esm" },
        },
        coordinate: {
          kind: "publication",
          versionId: "version-program-unwrapped-source",
          carrierPath,
        },
      });
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      });
      expect(selected.operationCatalog.size).toBe(0);
      expect(selected.nativeSolidDataOperations).toBeUndefined();
      expect(artifact.entities ?? []).toEqual([]);
      // The constructor and imported function below produce their own real NF
      // identities; publication alone supplies the selected application's source.
      const issued = await programClientSuccessorFor({
        programPath: "karst-programs/query/main.tsx",
        program:
          'import { query } from "@solidjs/router"; import { title } from "../../src/source"; const read = query(title, "program-only"); export function Main() { return <button onClick={() => read("Ada")}>read</button>; }',
        app: { "src/source.ts": source },
        image: asReleaseImageId(await releaseImageIdOfArtifact(artifact)),
      });
      expect(issued.binding.querySources).toHaveLength(1);
      const projection = projectServerContributorProjectionV1({
        rows: project.serverOperations!,
        entities: artifact.entities ?? [],
        callableAnalysis: project.serverCallableAnalysis!,
        serverModules: artifact.serverModules,
      })!;
      const copied = Object.freeze({
        ...artifact,
        canonicalProject: {
          ...artifact.canonicalProject!,
          files: artifact.canonicalProject!.files.map((file) => ({
            ...file,
            module: { ...file.module },
          })),
        },
      });
      expect(() => retainServerOperationContributorProjectionV1(copied, projection)).toThrow(
        "server contributor projection does not own the artifact project",
      );
      const callable = programNativeQueryCallableOf(selected, issued.binding.querySources[0]!);
      expect(callable.route).toBe(
        selectedArtifactExecutionSlotOf(selected)!.artifact.routes.find(
          (route) => route.handler.kind === "module" && route.handler.export === "title",
        ),
      );
      expect(callable.route).toEqual(
        artifact.routes.find(
          (route) => route.handler.kind === "module" && route.handler.export === "title",
        ),
      );
      expect(callable.args).toEqual({ elements: [{ kind: "server-function-argument" }] });
      expect(callable.result).toEqual({ kind: "canonical" });
    },
  );

  test("emits the admitted public query wrapper beside its source function", async () => {
    const artifact = await publishedQueryArtifact(false);

    expect(Object.keys(artifact.serverModules ?? {}).sort()).toEqual([
      "__karst/capabilities/auth.js",
      "__karst/capabilities/db.js",
      "__karst/capabilities/storage.js",
      "__karst/db-schema.js",
      serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
      "__karst/reactive-data.js",
      "src/App.js",
      "src/query-source.js",
    ]);
    expect(artifact.serverModules?.["src/App.js"]).toContain("export const tasks");
    expect(artifact.serverModules?.["src/App.js"]).not.toContain("__nativeQuery");
    expect(artifact.serverModules?.["src/App.js"]).toContain("../__karst/reactive-data.js");
    expect(artifact.serverModules?.["__karst/reactive-data.js"]).toContain(
      'Symbol.for("karst.reactive-data.refresh-source.v1")',
    );
    expect(artifact.serverModules?.["__karst/reactive-data.js"]).toContain(
      "export function withOptimism",
    );
    expect(artifact.serverModules?.["__karst/reactive-data.js"]).toContain(
      "export function createOptimisticView",
    );
    expect(artifact.serverModules?.["__karst/reactive-data.js"]).not.toContain("setInterval");
    expect(artifact.serverPackages).toEqual(["@solidjs/router", "drizzle-orm", "karst"]);
  });

  // A route module that the server roots for its query wrapper is otherwise client code: a
  // load-time declaration only components read leaves the server module with its catalog import.
  test.each([
    ["an imported", "listTasks"],
    [
      "an inline",
      'async () => { "use server"; return [] as { id: string; title: string | null }[]; }',
    ],
  ])(
    "publishes a catalog route module beside a query wrapper over %s source",
    async (_label, source) => {
      const artifact = await publishedQueryArtifact(
        false,
        "",
        false,
        "",
        `
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { Button, v } from "karst/catalog";
import { listTasks } from "./query-source";
const TaskForm = v.object({ title: v.pipe(v.string(), v.nonEmpty("Enter a task.")) });
export const tasks = withLiveRefresh(query(${source}, "tasks"));
export default function App() {
  return <main>{String(tasks())}<Button>{String(TaskForm)}</Button></main>;
}
`,
      );
      const emitted = artifact.serverModules?.["src/App.js"];
      expect(emitted).toContain("export const tasks = withLiveRefresh(");
      expect(emitted).not.toContain("karst/catalog");
      expect(emitted).not.toContain("TaskForm");
      expect(artifact.serverPackages).toEqual(["@solidjs/router", "drizzle-orm", "karst"]);
      // The Worker's ESM query roster binds the wrapper at its declaring module and export.
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: ARTIFACT_PINS,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      });
      expect(selectedArtifactQueryBindingsForInvocation(selected)).toEqual([
        expect.objectContaining({ modulePath: "src/App.tsx", exportName: "tasks" }),
      ]);
      expect(selectedArtifactExecutionSlotOf(selected)!.serverExecutionManifest.queries).toEqual([
        expect.objectContaining({
          modulePath: "src/App.tsx",
          exportName: "tasks",
          routerKey: "tasks",
        }),
      ]);
    },
  );

  test("interpreted query rows live in the server units; sei1 leaves them out", async () => {
    const artifact = await publishedQueryArtifact(false, "", true);
    const prepared = partitionedArtifactLinkedOwnerSelectionV1(artifact)!.nf!.prepared!;
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: ARTIFACT_PINS,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    const slot = selectedArtifactExecutionSlotOf(selected)!;
    const native = selected.nativeSolidDataOperations!.operations;
    // The execution manifest (sei1) leaves the interpreted query out; the source entry's unit carries it.
    expect(slot.serverExecutionManifest.queries).toEqual([]);
    expect(native.queries).toHaveLength(1);
    const [query] = native.queries;
    expect(query!.modulePath).not.toBe("src/query-source.ts");
    // The declaring module runs nothing on the server: it has no server unit.
    expect(prepared.units.has(query!.modulePath)).toBe(false);
    const sourceUnit = prepared.units.get("src/query-source.ts")!.unit.server!;
    const [row] = sourceUnit.queries;
    expect(sourceUnit.queries).toEqual([
      {
        modulePath: query!.modulePath,
        exportName: query!.exportName,
        routerKey: row!.routerKey,
        queryId: query!.queryId,
        queryVersion: query!.queryVersion,
        declarationId: query!.declarationId,
        sourceServerReferenceId: query!.sourceServerReferenceId,
        source: expect.objectContaining({
          modulePath: "src/query-source.ts",
          exportName: "listTasks",
        }),
      },
    ]);
    expect(sourceUnit.entries.map((entry) => entry.entryId)).toContain(row!.source.callableId);
    // An ESM-served query stays in sei1.
    const esm = await publishedQueryArtifact(false);
    const esmImage = await computeReleaseImage(esm);
    const esmNative = (
      await admitSelectedArtifactForServing({
        artifact: esm,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(esm),
          artifactPins: ARTIFACT_PINS,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      })
    ).nativeSolidDataOperations!.operations;
    expect(
      deriveServerExecutionManifest(
        esm,
        esmImage.layout,
        esmImage.manifest,
        esmNative,
        `sha256:${"a".repeat(64)}`,
      ).manifest.queries,
    ).toHaveLength(1);
  });

  // Restart route metadata stores a module's rows only when an id covers them, so a component-scoped
  // query's source must still be served: it binds no module, yet its route is the image's or the record's.
  test.each([
    ["ESM", false, "", 'query(listTasks, "Board")'],
    ["interpreted", true, "", 'query(listTasks, "Board")'],
    ["forced ESM", true, '"use esm";', 'query(listTasks, "Board")'],
    ["forced interpreted", false, '"use interpreter";', 'query(listTasks, "Board")'],
    ["ESM inline", false, "", 'query(async () => { "use server"; return 1; }, "Board")'],
    ["interpreted inline", true, "", 'query(async () => { "use server"; return 1; }, "Board")'],
  ])(
    "a component-scoped query's source route is served: %s",
    async (_name, interpreted, directive, read) => {
      const artifact = await publishedQueryArtifact(
        false,
        "",
        interpreted,
        directive,
        `
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export function Board() {
  const tasks = withLiveRefresh(${read});
  return <ul>{String(tasks.key)}</ul>;
}
export default function App() {
  return <main><Board /></main>;
}
`,
      );
      const entries =
        partitionedArtifactLinkedOwnerSelectionV1(artifact)?.nf?.prepared?.record.entries ?? [];
      const served = [
        ...artifact.routes.map((route) => route.path),
        ...entries.map((row) => row.entryId),
      ];
      expect(served.length).toBe(read.startsWith("query(listTasks") ? 1 : 2);
      expect(served.join()).toMatch(/src\/query-source\.ts[/#]listTasks/u);
    },
  );

  test("a component-scoped interpreted query is no server producer, like an ESM one", async () => {
    const app = `
import { query } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export function Board() {
  const tasks = withLiveRefresh(query(listTasks, "Board"));
  return <ul>{String(tasks.key)}</ul>;
}
export default function App() {
  return <main><Board /><Board /></main>;
}
`;
    const artifact = await publishedQueryArtifact(false, "", true, "", app);
    const prepared = partitionedArtifactLinkedOwnerSelectionV1(artifact)!.nf!.prepared!;
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: ARTIFACT_PINS,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    const [query] = selected.nativeSolidDataOperations!.operations.queries;
    expect(query).toMatchObject({
      modulePath: "src/App.tsx",
      exportName: "tasks",
      declarationOccurrencePath: expect.stringMatching(/^root\.\d+\.\d+\.0$/u),
    });
    // No module binds it, so no interpreted server unit lists it as a producer and no invocation binds it.
    expect([...prepared.units.values()].flatMap((row) => row.unit.server?.queries ?? [])).toEqual(
      [],
    );
    expect(selectedArtifactQueryBindingsForInvocation(selected)).toEqual([]);
    expect(selectedArtifactExecutionSlotOf(selected)!.serverExecutionManifest.queries).toEqual([]);
    // A key that reads a component local refuses with its census code under the interpreter too.
    await expect(
      publishedQueryArtifact(
        false,
        "",
        true,
        "",
        app
          .replace('query(listTasks, "Board")', "query(listTasks, key)")
          .replace(
            "export function Board() {",
            'export function Board() {\n  const key = "Board";',
          ),
      ),
    ).rejects.toMatchObject({ code: "KST_ROUTER_QUERY_KEY_INVALID", reason: "dynamic-key" });
  });

  test("refuses an ESM-declared query importing an interpreted server source", async () => {
    // The compiled query wrapper would import a source module excluded from the ESM image.
    await expect(
      publishedQueryArtifact(false, "", false, '"use interpreter";'),
    ).rejects.toMatchObject({
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          reason: "ownership-overlap",
          modulePath: "src/query-source.ts",
          repair: {
            id: "choose-supported-execution-profile",
            params: {
              reason: "ownership-overlap",
              binding: "src/query-source.ts",
              users: ["src/App.tsx"],
            },
          },
        },
      ],
    });
  });

  test("admits the real interpreted Router application source and readonly publication for serving", async () => {
    const project = await deriveProject(
      [
        { path: "src/App.tsx", source: APP },
        { path: "src/notes.ts", source: SERVER },
        { path: "src/schema.ts", source: SCHEMA },
      ],
      { routing: undefined, artifactPins: ARTIFACT_PINS },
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
      tenantId: "tenant-interpreted-application",
      admissionConfiguration: {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        defaultExecutor: { client: "interpreter", server: "interpreter" },
      },
      coordinate: {
        kind: "publication",
        versionId: "version-interpreted-application",
        carrierPath: "src/App.tsx",
      },
      nativeSolidDataOperations,
    });
    expect(issuedServerRecordOf(artifact.serverRecordId!)).toBeDefined();
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: ARTIFACT_PINS,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    expect(selectedArtifactExecutionSlotOf(selected)!.artifact.serverRecordId).toBe(
      artifact.serverRecordId,
    );
    expect(selected.nativeSolidDataOperations).toBeDefined();
  });

  test("generated server wrapper retains ModuleExecutor provider invocation metadata", async () => {
    const artifact = await publishedQueryArtifact(false);
    const source = artifact.serverModules?.["__karst/reactive-data.js"];
    expect(source).toBeDefined();
    type PublishedQuery = ((...args: string[]) => string) & {
      readonly key: string;
      readonly keyFor: (name: string) => string;
    };
    const module = (await import(
      `data:text/javascript;base64,${Buffer.from(source!).toString("base64")}`
    )) as { readonly withLiveRefresh: (query: PublishedQuery) => PublishedQuery };
    const providerSymbol = Symbol.for("karst.reactive-data.provider.v1");
    const sourceSymbol = Symbol.for("karst.reactive-data.refresh-source.v1");
    const target = globalThis as Record<PropertyKey, unknown>;
    const calls: unknown[][] = [];
    Object.defineProperty(target, providerSymbol, {
      configurable: true,
      value: {
        revision: 1,
        refresh: {
          subscribe: () => null,
          invoke(query: (...args: string[]) => string, args: string[], run: () => string) {
            calls.push([query, args]);
            return `program:${run()}`;
          },
        },
      },
    });
    try {
      const query = Object.assign((name: string) => `hello:${name}`, {
        key: "tasks",
        keyFor: (name: string) => `tasks:${name}`,
      });
      const wrapped = module.withLiveRefresh(query);

      expect(wrapped("Ada")).toBe("program:hello:Ada");
      expect(calls).toEqual([[query, ["Ada"]]]);
      expect(Object.getOwnPropertyDescriptor(wrapped, sourceSymbol)).toEqual({
        configurable: false,
        enumerable: false,
        writable: false,
        value: query,
      });
      expect(wrapped.key).toBe("tasks");
      expect(wrapped.keyFor).toBe(query.keyFor);
    } finally {
      delete target[providerSymbol];
    }
  });

  test("retains the admitted public query wrapper with an NF partition", async () => {
    const artifact = await publishedQueryArtifact(true);

    expect(artifact.serverRecordId).toBeDefined();
    expect(Object.keys(artifact.serverModules ?? {}).sort()).toEqual([
      "__karst/capabilities/auth.js",
      "__karst/capabilities/db.js",
      "__karst/capabilities/storage.js",
      "__karst/db-schema.js",
      serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
      "__karst/reactive-data.js",
      "src/App.js",
      "src/query-source.js",
    ]);
    expect(artifact.serverModules?.["src/App.js"]).toContain("export const tasks");
  });

  test.each([
    ["direct eval", 'eval("globalThis.__nativeQuery = tasks")'],
    ["arbitrary ambient call", "Object.assign({}, globalThis)"],
    [
      "dynamic defineProperty key",
      'const key = ["__nativeQuery"].join(""); Object.defineProperty(globalThis, key, { value: tasks })',
    ],
    [
      "source-execution defineProperty key",
      'Object.defineProperty(globalThis, "eval", { value: tasks })',
    ],
    [
      "shadowed Object",
      'const Object = { defineProperty: () => undefined }; Object.defineProperty(globalThis, "__nativeQuery", { value: tasks })',
    ],
  ])("refuses %s in a client declaration before server projection", async (_label, clientProbe) => {
    await expect(publishedQueryArtifact(false, clientProbe)).rejects.toMatchObject({
      code: "KST_SOURCE_TEXT_EXECUTION",
      fault: "user",
    });
  });
});
