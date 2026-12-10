import { serverRoutePathOf } from "@karst/nf-core";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";

import {
  admitPreviewArtifact,
  admitSelectedArtifactForServing,
  AUTHORED_ARGUMENT_PROJECTION_VERSION,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  moduleInvocationArguments,
  releaseImageIdOfArtifact,
} from "@karst/app-host";

import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import { bareImportRuleV1 } from "../src/server-module-packages";
import { deriveProject, type DerivedProject } from "../src/project-derive";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";

async function publishOne(source: string, effectsAnalysis?: true) {
  const project = await deriveProject([{ path: "app/main.tsx", source }], {
    routing: undefined,
    effectsAnalysis: effectsAnalysis === true,
  });
  return publishMain(project, effectsAnalysis);
}

/**
 * Publishes `app/main.tsx` for a project whose package.json declares every imported package;
 * `effectsAnalysis` true publishes with analysis on (derive `project` with it too).
 */
function publishMain(project: DerivedProject, effectsAnalysis?: true) {
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return buildPartitionedVersionArtifact({
    ...(effectsAnalysis === undefined
      ? {}
      : { admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 }),
    project,
    tenantId: "tenant-native-module",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      bareImports: bareImportRuleV1("test-declares-every-package", () => null),
    },
  });
}

describe("native server-module admission and publication", () => {
  describe("HTTP method table", () => {
    const routing = { directory: "app/routes", pages: "explicit" } as const;
    const admissionConfiguration = { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing };
    const publish = async (files: Readonly<Record<string, string>>, http = true) => {
      const sources = Object.entries({
        "app/main.tsx": "export function App() { return <main />; }\n",
        ...files,
      }).map(([path, source]) => ({ path, source }));
      const plain = await deriveProject(sources);
      const modules = new Map(plain.files.map((file) => [file.path, file.module.nf]));
      const resolution = { moduleAt: (path: string) => modules.get(path) as never };
      const inventory = fileRouteInventoryV1({
        routing,
        modules: plain.files.flatMap((file) => {
          const facts = fileRouteModuleFactsV1(resolution, routing, file.path, file.module.nf);
          return facts === undefined ? [] : [facts];
        }),
        reservedHostPath: () => undefined,
      });
      const project = await deriveProject(sources, {
        artifactPins: { programId: "program:http", activationId: "activation:http" },
        routing,
        httpRoots: inventory.http.entries.map((entry) => entry.declaration),
      });
      const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
      return buildPartitionedVersionArtifact({
        admissionConfiguration,
        project,
        tenantId: "tenant-http",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: {
          modulePath: carrier.path,
          imports: carrier.imports,
          serverOperations: project.serverOperations,
        },
        // The gate's server-only set here: the route files (no handler-only helpers).
        ...(http
          ? {
              http: {
                projectScope: "project-http",
                structure: inventory.http,
                serverOnly: [...new Set(inventory.http.entries.map((entry) => entry.file))],
              },
            }
          : {}),
      });
    };
    const users = (body: string) =>
      [
        "let hits = 0;",
        `export async function GET(): Promise<string> { return ${body}; }`,
        "export async function POST(): Promise<number> { hits = hits + 1; return hits; }",
        "",
      ].join("\n");

    test("binds the route module's method exports; a body edit changes only the binding", async () => {
      const artifact = await publish({ "app/routes/api/users.ts": users('"one"') });
      const table = artifact.httpEntries!;
      expect(
        table.entries.map((row) => [
          row.method,
          row.path,
          row.file,
          row.export,
          row.binding.module,
          row.binding.export,
        ]),
      ).toEqual([
        ["GET", "/api/users", "app/routes/api/users.ts", "GET", "app/routes/api/users.js", "GET"],
        [
          "POST",
          "/api/users",
          "app/routes/api/users.ts",
          "POST",
          "app/routes/api/users.js",
          "POST",
        ],
      ]);
      expect(artifact.serverModules?.["app/routes/api/users.js"]).toMatch(
        /export (async )?function GET/u,
      );
      // HTTP entries mint no RPC route.
      expect(artifact.routes).toEqual([]);
      expect(
        decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(artifact)).httpEntries,
      ).toEqual(table);

      const edited = (await publish({ "app/routes/api/users.ts": users('"two"') })).httpEntries!;
      expect(edited.structureVersion).toBe(table.structureVersion);
      expect(edited.entries.map((row) => row.entryId)).toEqual(
        table.entries.map((row) => row.entryId),
      );
      expect(edited.entries[0]!.binding.version).not.toBe(table.entries[0]!.binding.version);
    });

    // A route file is server-only without a module directive: its load-time code is server code.
    test("a route file keeps load-time code, so its handler sees the registration", async () => {
      const artifact = await publish({
        "app/registry.ts": `const table = new Map<string, () => number>();
export function register(key: string, handler: () => number) { table.set(key, handler); return true; }
export function lookup(key: string) { return table.get(key)?.() ?? -1; }
`,
        "app/routes/api/x.ts": `import { register, lookup } from "../../registry";
function handler() { return 7; }
const registered = register("a", handler);
export async function GET(): Promise<number> { return lookup("a"); }
`,
      });
      const root = await mkdtemp(join(tmpdir(), "karst-route-load-"));
      try {
        for (const [path, source] of Object.entries(artifact.serverModules!)) {
          await mkdir(dirname(join(root, path)), { recursive: true });
          await writeFile(join(root, path), source);
        }
        const route = (await import(pathToFileURL(join(root, "app/routes/api/x.js")).href)) as {
          GET(): Promise<number>;
        };
        await expect(route.GET()).resolves.toBe(7);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    test("a re-exporting route file is the compiled root: its own imports run and it exports the method", async () => {
      const artifact = await publish({
        "app/handlers.ts": 'export async function GET(): Promise<string> { return "shared"; }\n',
        "app/routes/init.ts": 'export const ready = true;\nconsole.log("init");\n',
        "app/routes/api/shared.ts": 'import "../init";\nexport { GET } from "../../handlers";\n',
      });
      const [entry] = artifact.httpEntries!.entries;
      expect(entry).toMatchObject({
        file: "app/routes/api/shared.ts",
        binding: { module: "app/routes/api/shared.js", export: "GET" },
      });
      const routeModule = artifact.serverModules!["app/routes/api/shared.js"]!;
      expect(routeModule).toMatch(/import\s+["'][^"']*init\.js["']/u);
      expect(routeModule).toMatch(/export\s*\{\s*GET\s*\}\s*from\s*["'][^"']*handlers\.js["']/u);
      expect(artifact.serverModules!["app/handlers.js"]).toBeDefined();
      expect(artifact.serverModules!["app/routes/init.js"]).toBeDefined();
    });

    test("a relaxed route file binds the NF record, and a routed publication needs its table", async () => {
      const artifact = await publish({
        "app/routes/api/users.ts": `"use interpreter";\n${users('"one"')}`,
      });
      const table = artifact.httpEntries!;
      expect(
        table.entries.map((row) => [
          row.method,
          row.binding.executor,
          row.binding.module,
          row.binding.export,
        ]),
      ).toEqual([
        ["GET", "interpreter", "app/routes/api/users.ts", "GET"],
        ["POST", "interpreter", "app/routes/api/users.ts", "POST"],
      ]);
      // The handlers are entries of the NF record: no emitted module, no RPC route.
      expect(artifact.serverModules?.["app/routes/api/users.js"]).toBeUndefined();
      expect(artifact.routes).toEqual([]);
      expect(
        decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(artifact)).httpEntries,
      ).toEqual(table);
      const edited = (
        await publish({ "app/routes/api/users.ts": `"use interpreter";\n${users('"two"')}` })
      ).httpEntries!;
      expect(edited.structureVersion).toBe(table.structureVersion);
      expect(edited.entries.map((row) => row.binding.version)).not.toEqual(
        table.entries.map((row) => row.binding.version),
      );
      await expect(publish({ "app/routes/api/users.ts": users('"one"') }, false)).rejects.toThrow(
        /a routed project publishes its HTTP method table/u,
      );
    });
  });

  test.each(["node-async-local", "explicit-browser"] as const)(
    "publishes an extracted inline server capability body under %s",
    async (contextMode) => {
      const project = await deriveProject(
        [
          {
            path: "app/main.tsx",
            // `tag` is named only by the extracted body, which keeps it in the server module (#1181).
            source: `import { currentUser } from "karst/auth";
const tag = (user: unknown) => user;
export function App() {
  const load = async () => { "use server"; return tag(currentUser()); };
  return <div />;
}`,
          },
        ],
        {
          routing: undefined,
          artifactPins: {
            programId: "program:inline-capability",
            activationId: "activation:inline-capability",
          },
          // The route's capability roster below is the derived one.
          effectsAnalysis: true,
        },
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
      const carrier = project.files[0]!;
      const artifact = await buildPartitionedVersionArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "tenant-inline-capability",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: {
          modulePath: carrier.path,
          imports: carrier.imports,
          contextMode,
          nativeSolidDataOperations,
          serverOperations: project.serverOperations,
        },
      });
      const [reference] = nativeSolidDataOperations.operations.serverReferences;
      expect(reference).toBeDefined();
      expect(artifact.routes).toEqual([
        expect.objectContaining({
          path: reference!.callableId,
          handler: expect.objectContaining({ kind: "module", export: reference!.exportName }),
          capabilityImports: [{ local: "currentUser", path: ["me"] }],
        }),
      ]);
      expect(artifact.serverModules!["app/main.js"]).toContain(
        `export async function ${reference!.exportName}(`,
      );
      expect(artifact.serverModules!["app/main.js"]).toContain("currentUser()");
      expect(artifact.serverModules!["app/main.js"]).toContain("const tag = ");
      expect(admitPreviewArtifact(artifact)).toEqual([]);
    },
  );

  test.each([
    "export function App() { return <div />; }",
    'export function value() { "use server"; return 1; }',
  ])("publishes program identity and storage bridges without base imports: %s", async (source) => {
    const artifact = await publishOne(source);
    expect(artifact.serverModules?.["__karst/capabilities/auth.js"]).toContain(
      'export const currentUser = createCapabilityNamespace(["me"])',
    );
    expect(artifact.serverModules?.["__karst/capabilities/storage.js"]).toContain(
      'export const Storage = createCapabilityNamespace(["storage"])',
    );
    expect(admitPreviewArtifact(artifact)).toEqual([]);
  });

  test.each([false, true])(
    "private callables retain canonical identities through selected admission (multiple modules: %s)",
    async (multipleModules) => {
      const pins = {
        programId: "program:private-callable",
        activationId: "activation:private-callable",
      };
      const declaration =
        'async function echo(value: string): Promise<string> { "use server"; return value; }';
      const project = await deriveProject(
        [
          {
            path: "app/main.tsx",
            source: `import { action } from "@solidjs/router";\n${declaration}\nconst send = action(echo, "echo");\nexport function App() { return <div />; }`,
          },
          ...(multipleModules
            ? [
                {
                  path: "app/other.ts",
                  source: `import { action } from "@solidjs/router";\n${declaration.replace("return value", 'return value + "other"')}\nconst send = action(echo, "other-echo");`,
                },
              ]
            : []),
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
            tenantId: "tenant-private-callable",
            coordinate: { kind: "module", carrierPath: "app/main.tsx" },
            nativeSolidDataOperations,
          }),
        ),
      );
      const callableIds = ["app/main.tsx#echo", ...(multipleModules ? ["app/other.ts#echo"] : [])];
      expect(artifact.routes.map((route) => route.path)).toEqual(
        callableIds.map(serverRoutePathOf),
      );
      expect(artifact.routes[0]).toMatchObject({
        handler: { module: "app/main.js", export: "echo" },
      });
      if (multipleModules)
        expect(artifact.routes[1]).toMatchObject({
          handler: { module: "app/other.js", export: "echo" },
        });
      expect(artifact.serverModules!["app/main.js"]).toContain("export { echo }");
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: pins,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      });
      expect([...selected.operationCatalog.keys()]).toEqual(callableIds);
      const forged = {
        ...artifact,
        routes: artifact.routes.map((route) => ({ ...route, path: "echo" })),
      };
      await expect(
        admitSelectedArtifactForServing({
          artifact: forged,
          authority: {
            releaseImageId: await releaseImageIdOfArtifact(forged),
            artifactPins: pins,
            runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
          },
        }),
      ).rejects.toMatchObject({
        failures: expect.arrayContaining([
          expect.objectContaining({
            code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
            message: expect.stringContaining("operation-row-forged"),
          }),
        ]),
      });
    },
  );

  describe("generated-schema import shapes", () => {
    const pins = { programId: "program:schema-import", activationId: "activation:schema-import" };
    // Declaration (file) order differs from name order: the host orders its roster by name.
    const collections = {
      "app/z-notes.ts":
        'import { collection } from "karst/db";\nexport const Notes = collection("notes", { title: { type: "text" } });\n',
      "app/tasks.ts":
        'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
    };
    /** Prepares and admits a project whose `app/main.tsx` action calls `count`. */
    async function admitted(imports: string, table: string, extra: Record<string, string> = {}) {
      const source = `import { action } from "@solidjs/router";\nimport { drizzle } from "karst/db";\n${imports}\nasync function count() { "use server"; return (await drizzle.select().from(${table})).length; }\nconst send = action(count, "count");\nexport function App() { return <div />; }\n`;
      const project = await deriveProject(
        Object.entries({ ...collections, ...extra, "app/main.tsx": source }).map(
          ([path, text]) => ({ path, source: text }),
        ),
        { routing: undefined, artifactPins: pins },
      );
      const artifact = decodeAcceptedServerArtifact(
        encodeAcceptedServerArtifact(
          await buildAcceptedProjectArtifact({
            admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
            project,
            tenantId: "tenant-schema-import",
            coordinate: { kind: "module", carrierPath: "app/main.tsx" },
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
          }),
        ),
      );
      const selected = await admitSelectedArtifactForServing({
        artifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(artifact),
          artifactPins: pins,
          runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        },
      });
      const route = artifact.routes.find((row) => row.path === "app/main.tsx/count")!;
      return { selected, route };
    }

    const effectsOf = async (...args: Parameters<typeof admitted>) => {
      const { selected } = await admitted(...args);
      return selected.operationCatalog.get("app/main.tsx#count")!.contract.effects;
    };
    const exact = { direct: ["reads notes (exact)"], transitive: [] };

    test.each([
      ["named", 'import { notes } from "karst/db/schema";', "notes"],
      ["aliased", 'import { notes as rows } from "karst/db/schema";', "rows"],
      ["namespace", 'import * as schema from "karst/db/schema";', "schema.notes"],
    ])(
      "a %s schema import in server code is admitted with exact effects",
      async (_, imports, table) => {
        expect(await effectsOf(imports, table)).toEqual(exact);
      },
    );

    test("a namespace schema import with one collection is admitted with exact effects", async () => {
      expect(
        await effectsOf('import * as schema from "karst/db/schema";', "schema.notes", {
          "app/tasks.ts": "export const unrelated = 1;\n",
        }),
      ).toEqual(exact);
    });
  });

  test("a bound ctx parameter remains an ordinary authored argument", async () => {
    const artifact = await publishOne(`async function move(ctx, id) {
  "use server";
  return { ctx, id };
}`);

    expect(artifact.routes).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/move",
        handler: expect.objectContaining({ kind: "module" }),
        params: ["ctx", "id"],
        projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
      }),
    ]);
    expect(
      moduleInvocationArguments(artifact.routes[0]!, {
        ctx: "ordinary-value",
        id: "T1",
      }),
    ).toEqual(["ordinary-value", "T1"]);
    expect(admitPreviewArtifact(artifact)).toEqual([]);
  });

  test('a module-scope "use server" arrow const publishes as an inline server function', async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: `const move = async (id, ctx) => {
  "use server";
  return { ctx, id };
};
export function App() { return <button onClick={() => move("T1", 1)}>x</button>; }`,
        },
      ],
      {
        routing: undefined,
        artifactPins: { programId: "program:arrow-route", activationId: "activation:arrow-route" },
      },
    );
    // The arrow stays an arrow, so it is an inline site, not a named `move` route.
    expect(project.files[0]!.module.serverTierFnNodes.size).toBe(0);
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
    const carrier = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      project,
      tenantId: "tenant-arrow-route",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        nativeSolidDataOperations,
        serverOperations: project.serverOperations,
      },
    });
    const [reference] = nativeSolidDataOperations.operations.serverReferences;
    expect(artifact.routes).toEqual([
      expect.objectContaining({
        path: reference!.callableId,
        handler: expect.objectContaining({ kind: "module", export: reference!.exportName }),
        params: ["id", "ctx"],
      }),
    ]);
    expect(
      moduleInvocationArguments(artifact.routes[0]!, { ctx: "ordinary-value", id: "T1" }),
    ).toEqual(["T1", "ordinary-value"]);
    expect(admitPreviewArtifact(artifact)).toEqual([]);
  });

  test.each([
    ["read", "let cell;", "return String(cell) + value;"],
    ["typed and read", "let cell: string | undefined;", "return String(cell) + value;"],
    ["written by the exported function", "let cell;", "cell = value; return value;"],
    ["initialized to undefined", "let cell = undefined;", "cell = value; return value;"],
  ])(
    'a "use server" module let without an initializer publishes on ESM (%s)',
    async (_form, declaration, body) => {
      const pins = { programId: "program:module-let", activationId: "activation:module-let" };
      const project = await deriveProject(
        [
          {
            path: "app/main.ts",
            source: `"use server";\n${declaration}\nexport async function write(value: string) { ${body} }\n`,
          },
          {
            path: "app/App.tsx",
            source: `import { action } from "@solidjs/router";\nimport { write } from "./main";\nconst send = action(write, "write");\nexport default function App() { return <div />; }`,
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
          generatedRootEntrySlot: "app/App.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      });
      const artifact = await buildAcceptedProjectArtifact({
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        project,
        tenantId: "tenant-module-let",
        coordinate: { kind: "module", carrierPath: "app/main.ts" },
        nativeSolidDataOperations,
      });
      expect(artifact.routes.map((route) => route.path)).toEqual(["app/main.ts/write"]);
      expect(artifact.serverModules!["app/main.js"]).toContain(
        declaration.replace(": string | undefined", ""),
      );
    },
  );

  const STATE_HOOK = `export let hook: any;
export let count = 0;
export let label = "";
export const limit = 3;
export function setHook(f: any) { hook = f; count += 1; label = \`n\${count}\`; }
`;
  // Analysis on: the module-state refusals below are the analysis' own; off mode admits each
  // read under the open authority.
  const publishWithState = async (body: string, state = STATE_HOOK) =>
    publishMain(
      await deriveProject(
        [
          { path: "app/state.ts", source: state },
          {
            path: "app/main.tsx",
            source: `import { currentUser } from "karst/auth";
import { count, hook, label, limit, setHook } from "./state";
export async function write(value: any) { "use server"; setHook(value); return 1; }
export async function later() { "use server"; ${body} }`,
          },
        ],
        { routing: undefined, effectsAnalysis: true },
      ),
      true,
    );

  test.each([
    ["a call", "return hook?.();"],
    ["arithmetic", "return hook + 1;"],
    ["a template", "return `${hook}`;"],
    ["a comparison", "return hook < 1;"],
    ["loose equality", "return hook == 1;"],
    ["the key of in", "return hook in {};"],
    ["the right operand of instanceof", "return 1 instanceof hook;"],
    ["a template's conversion method", "return `${{ toString: hook }}`;"],
    ["a loose equality's conversion method", "return ({ valueOf: hook }) == 1;"],
    ["a computed conversion method", "return `${{ [Symbol.toPrimitive]: hook }}`;"],
    ["a joined element's conversion method", "return [{ toString: hook }].join();"],
    ["for...of", "for (const v of hook) {} return 1;"],
    ["array spread", "const all = [...hook]; return all.length;"],
    ["argument spread", "Math.max(...hook); return 1;"],
    ["array destructuring", "const [a] = hook; return typeof a;"],
    ["Array.from", "Array.from(hook); return 1;"],
    ["await", "await hook; return 1;"],
    ["an awaited member", "const box = { hook }; await box.hook; return 1;"],
    ["a thenable's then", "const box = { then: hook }; await box; return 1;"],
    [
      "a computed iterator",
      "const box = { [Symbol.iterator]: hook }; for (const v of box) {} return 1;",
    ],
    ["a returned cell", "return hook;"],
    ["a thrown cell", "throw hook;"],
    ["an array callback", "[1].map(hook); return 1;"],
    ["a Promise executor", "new Promise(hook); return 1;"],
    ["a member read (a getter or Proxy trap)", "hook.x; return 1;"],
    ["an optional member read", "return hook?.x === 1;"],
    ["object destructuring", "const { a } = hook; return a === 1;"],
    ["object spread", "const copy = { ...hook }; return 1;"],
    ["the object of in (a Proxy trap)", 'return "a" in hook;'],
    ["the left operand of instanceof (a Proxy trap)", "return hook instanceof Object;"],
  ])(
    "%s of another module's let refuses, since a function or object can cross it unseen",
    async (_form, body) => {
      await expect(publishWithState(body)).rejects.toMatchObject({
        code: "KST_VALUE_HELD_IN_MODULE_STATE",
        fault: "user",
        repair: { id: "keep-value-out-of-module-state", params: { cell: "hook" } },
      });
    },
  );

  test.each([
    ["a const closed literal", "return limit + 1;"],
    ["a strict comparison of a let", "return hook === undefined;"],
    ["typeof a let", "return typeof hook;"],
    ["arithmetic on a let that holds only numbers", "return count + 1;"],
    ["a template of a let that holds only strings", "return `${label}`;"],
    ["negation of a let", "return !hook;"],
    ["void of a let", "return void hook;"],
    ["a strict inequality of a let", "return hook !== 1;"],
    ["a nullish test of a let", "return (hook ?? 1) === 1;"],
    ["a switch on a let", "switch (hook) { case 1: return 1; } return 0;"],
  ])("another module's binding stays plain data for %s", async (_form, body) => {
    const artifact = await publishWithState(body);
    expect(artifact.routes.map((route) => route.path)).toContain("app/main.tsx/later");
  });

  test.each([
    [
      "a parameter named undefined",
      "export let hook: any = 0;\nexport function setHook(undefined: any) { hook = undefined; }\n",
    ],
    [
      "a local const named undefined",
      "export let hook: any = 0;\nexport function setHook(f: any) { const undefined: any = f; hook = undefined; }\n",
    ],
  ])("a let written through %s is not plain data, so calling it refuses", async (_form, state) => {
    const others = 'export let count = 0;\nexport let label = "";\nexport const limit = 3;\n';
    await expect(publishWithState("return hook();", state + others)).rejects.toMatchObject({
      code: "KST_VALUE_HELD_IN_MODULE_STATE",
      fault: "user",
      repair: { id: "keep-value-out-of-module-state", params: { cell: "hook" } },
    });
  });

  test("a module-local function alias remains callable", async () => {
    const artifact = await publishOne(`function helper() { return "ordinary"; }
const call = helper;
async function route() { "use server"; return call(); }
`);

    expect(artifact.routes).toContainEqual(
      expect.objectContaining({
        path: "app/main.tsx/route",
        handler: expect.objectContaining({ kind: "module" }),
      }),
    );
  });

  test.each([
    ["functions and literals", `const LIMIT = 10;`, false, false],
    ["an empty collection", `const cache = new Map<string, number>();`, false, true],
    ["a mutable binding", `let hits = 0;`, false, true],
    ["a computed value", `const started = Date.now();`, true, true],
    ["an expression statement", `setInterval(() => undefined, 1000);`, true, true],
    ["a class, registered at load", `class Box { static items = new Map(); }`, true, true],
    [
      "a destructuring default that calls",
      `function seed() { return 1; }
const { size = seed() } = { size: undefined as number | undefined };`,
      true,
      true,
    ],
    [
      "a Router query factory",
      `import { query } from "@solidjs/router";
export const load = query(async () => { "use server"; return 1; }, "load");`,
      false,
      false,
    ],
    [
      "a GET definition, a server function declaration",
      `import { GET } from "@solidjs/web/server-functions";
export const read = GET(async () => { "use server"; return 1; });`,
      false,
      false,
    ],
    [
      "a named GET definition",
      `import { GET } from "@solidjs/web/server-functions";
export const read = GET(async function read() { "use server"; return 1; });`,
      false,
      false,
    ],
    [
      "a collection constructor that is not the global",
      `import { Map } from "immutable";
const cache = new Map();`,
      true,
      true,
    ],
    [
      "a write to the module's own top-level function",
      // An exported function no route calls is emitted without effect analysis.
      `function counter() { return 1; }
export function bump() { counter.calls = 1; }`,
      false,
      true,
    ],
  ])("records re-import facts for %s", async (_form, prelude, loadEffects, topLevelState) => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: `${prelude}\nasync function route() { "use server"; return 1; }\n`,
        },
      ],
      // A Router query projects only under artifact pins.
      {
        routing: undefined,
        artifactPins: { programId: "program:facts", activationId: "activation:facts" },
      },
    );
    const artifact = await publishMain(project);
    expect(artifact.serverModuleFacts).toEqual({
      [Object.keys(artifact.serverModules!).find((path) => !path.startsWith("__karst/"))!]: {
        imports: [],
        loadEffects,
        topLevelState,
        foreignWrites: false,
      },
    });
  });

  test("re-import facts name each module's authored imports", async () => {
    const project = await deriveProject([
      { path: "app/lib.ts", source: `export function helper() { return 1; }\n` },
      {
        path: "app/main.tsx",
        source: `import { helper } from "./lib";
async function route() { "use server"; return helper(); }
`,
      },
    ]);
    const artifact = await publishMain(project);
    const facts = artifact.serverModuleFacts!;
    const [lib, main] = Object.keys(facts);
    expect(facts).toEqual({
      [lib!]: { imports: [], loadEffects: false, topLevelState: false, foreignWrites: false },
      [main!]: { imports: [lib], loadEffects: false, topLevelState: false, foreignWrites: false },
    });
    expect(lib).toMatch(/lib/);
  });

  /** Publishes `app/lib.ts` (an exported function) and `app/main.tsx` importing it. */
  async function publishWithLib(main: string) {
    const project = await deriveProject([
      { path: "app/lib.ts", source: `export function hook() { return 1; }\n` },
      { path: "app/main.tsx", source: main },
    ]);
    const artifact = await publishMain(project);
    const facts = artifact.serverModuleFacts!;
    const pathOf = (name: string) => Object.keys(facts).find((path) => path.includes(name));
    return { facts, lib: pathOf("lib")!, main: pathOf("main")! };
  }

  // Effect analysis refuses member writes in server callables and at module scope, so these
  // writes sit in an exported function no route calls, which is emitted without that analysis.
  test("a write to an imported function is a foreign write of the writing module only", async () => {
    // lib owns the storage; main, which writes it, is the module that cannot re-import alone.
    const { facts, lib, main } = await publishWithLib(`import { hook } from "./lib";
export function install() { hook.cb = () => 2; }
async function route() { "use server"; return 1; }
`);
    expect(facts).toEqual({
      [lib]: { imports: [], loadEffects: false, topLevelState: false, foreignWrites: false },
      [main]: { imports: [lib], loadEffects: false, topLevelState: false, foreignWrites: true },
    });
  });

  test.each([
    ["a compound assignment", `hook.count += 1;`, true],
    ["an element access", `hook[key] = 1;`, true],
    ["an increment", `hook.count++;`, true],
    ["a prototype member", `hook.prototype.tag = 1;`, true],
    ["a member of a namespace import", `R.pipe.cb = 1;`, true],
    ["a local alias", `const alias = hook; alias.cb = 1;`, true],
    ["a destructured alias", `const { pipe } = R; pipe.cb = 1;`, true],
    ["Object.assign", `Object.assign(hook, { cb: 1 });`, true],
    ["Object.defineProperty", `Object.defineProperty(hook, "cb", { value: 1 });`, true],
    ["Object.defineProperties", `Object.defineProperties(hook, { cb: { value: 1 } });`, true],
    ["Object.setPrototypeOf", `Object.setPrototypeOf(hook, null);`, true],
    ["Reflect.set", `Reflect.set(hook, "cb", 1);`, true],
    ["Reflect.defineProperty", `Reflect.defineProperty(hook, "cb", { value: 1 });`, true],
    [
      "a function-typed parameter",
      `tag(hook);`,
      true,
      `function tag(cb: () => number) { cb.tag = 1; }`,
    ],
    ["a fresh object", `const box = { n: 0 }; box.n = hook();`, false],
    ["a function declared in the body", `function inner() { return 1; } inner.tag = 1;`, false],
    ["a call result", `Object.assign(Object.create(null), { cb: hook });`, false],
  ])("records a foreign write for %s", async (_form, statement, foreignWrites, helper = "") => {
    const { facts, main } = await publishWithLib(`import { hook } from "./lib";
import * as R from "remeda";
${helper}
export function install(key: string) { ${statement} }
async function route() { "use server"; return 1; }
`);
    expect(facts[main]).toMatchObject({ foreignWrites, topLevelState: false });
  });

  test.each([
    [
      "an authored call the module never defines",
      `const Ctx = defineContext(0);
async function route() { "use server"; return 1; }`,
      "defineContext",
    ],
    [
      "a shorthand property naming an unbound value",
      `const box = { defineContext };
async function route() { "use server"; return 1; }`,
      "defineContext",
    ],
    [
      "an IIFE whose body runs while loading",
      `const Ctx = (() => defineContext(0))();
async function route() { "use server"; return 1; }`,
      "defineContext",
    ],
    [
      "a free module value read",
      `const value = missing;
async function route() { "use server"; return value; }`,
      "missing",
    ],
    [
      "typeof on an undeclared name",
      `const kind = typeof missing;
async function route() { "use server"; return kind; }`,
      "missing",
    ],
  ])("refuses module-scope %s as unbound before publication", async (_form, source, name) => {
    // Normalization refuses every read nothing binds (#1243), so these never reach the
    // publisher's load-time check (KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD).
    await expect(publishOne(source)).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      repair: { id: "declare-element-reference", params: { name } },
    });
  });

  test.each([
    [
      "the declaration form",
      `export default function Tasks() { return <div />; }
async function route() { "use server"; return 1; }`,
    ],
    [
      "the assignment form",
      `export function Tasks() { return <div />; }
export default Tasks;
async function route() { "use server"; return 1; }`,
    ],
  ])("strips a default-exported component in %s", async (_form, source) => {
    const artifact = await publishOne(source);
    const emitted = artifact.serverModules!["app/main.js"]!;

    expect(emitted).not.toContain("export default");
    expect(emitted).not.toContain("Tasks");
    expect(artifact.routes).toContainEqual(
      expect.objectContaining({
        path: "app/main.tsx/route",
        handler: expect.objectContaining({ kind: "module" }),
      }),
    );
  });

  test.each([
    [
      "a load-time read",
      `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
const twice = count() * 2;
async function route() { "use server"; return 1; }`,
      "const twice = count() * 2;",
    ],
    [
      "an invoked module helper",
      `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
function boot() { return count(); }
const value = boot();
async function route() { "use server"; return 1; }`,
      "const value = boot();",
    ],
  ])("keeps an authenticated native signal executable for %s", async (_form, source, dependent) => {
    const artifact = await publishOne(source);
    const emitted = artifact.serverModules!["app/main.js"]!;

    expect(artifact.serverPackages).toContain("solid-js");
    expect(emitted).toContain('import { createSignal } from "solid-js";');
    expect(emitted).toContain("const [count, setCount] = createSignal(0);");
    expect(emitted).toContain(dependent);
  });

  test.each([
    [
      "Node ESM host globals",
      `const rate = Math.max(1, 2);
const label = JSON.stringify({ rate });
console.log(label);
async function route() { "use server"; return label; }`,
    ],
  ])("publishes %s and leaves invocation faults to the native runtime", async (_form, source) => {
    const artifact = await publishOne(source);

    expect(artifact.routes).toContainEqual(
      expect.objectContaining({
        path: "app/main.tsx/route",
        handler: expect.objectContaining({ kind: "module" }),
      }),
    );
  });

  test.each([
    [
      "a named value import",
      `import { value } from "./lib";
const result = value;
async function route() { "use server"; return result; }`,
    ],
    [
      "an aliased value import",
      `import { value as source } from "./lib";
const result = source;
async function route() { "use server"; return result; }`,
    ],
    [
      "two named value imports",
      `import { value, other } from "./lib";
async function route() { "use server"; return value + other; }`,
    ],
  ])("publishes a native module graph with %s", async (_form, main) => {
    const project = await deriveProject([
      { path: "app/lib.tsx", source: "export const value = 1;\nexport const other = 2;\n" },
      { path: "app/main.tsx", source: main },
    ]);

    expect((await publishMain(project)).routes).toContainEqual(
      expect.objectContaining({
        path: "app/main.tsx/route",
        handler: expect.objectContaining({ kind: "module" }),
      }),
    );
  });

  test("an exact imported helper alias retains the helper's capability effects", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/persist.tsx",
          source: `import { findById } from "karst/db";
export async function persist() { "use server"; return findById({ collection: "task", id: "first" }); }
`,
        },
        {
          path: "app/main.tsx",
          source: `import { persist } from "./persist";
const load = persist;
async function route() { "use server"; return load(); }
`,
        },
      ],
      { routing: undefined, effectsAnalysis: true },
    );
    const route = (await publishMain(project, true)).routes.find(
      (candidate) => candidate.path === "app/main.tsx/route",
    )!;

    expect(route.handler.kind).toBe("module");
    expect(route.capabilityImports).toEqual([{ local: "findById", path: ["db"] }]);
  });

  test("a package import in a server-tier file publishes as a native module route", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          'import { parseId } from "zod";\nasync function route(id: string) { "use server"; return parseId(id); }\n',
      },
    ]);
    const artifact = await publishMain(project);

    expect(artifact.routes[0]!.handler.kind).toBe("module");
    expect(artifact.serverPackages).toContain("zod");
  });

  test("an aliased capability import is the route's explicit authority origin", async () => {
    const artifact = await publishOne(
      'import { findById as lookup } from "karst/db";\n' +
        'export async function view() { "use server"; return lookup({ collection: "task", id: "first" }); }\n',
      true,
    );

    expect(artifact.routes).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/view",
        handler: expect.objectContaining({ kind: "module" }),
        capabilityImports: [{ local: "lookup", path: ["db"] }],
      }),
    ]);
  });

  test("a package import in a client file derives no server route", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          'import { parseId } from "zod";\nexport function view(id: string) { return parseId(id); }\n',
      },
    ]);

    expect((await publishMain(project)).routes).toEqual([]);
  });

  test("publisher emits ordered route argument metadata", async () => {
    const artifact = await publishOne(`async function zero() {
  "use server";
  return 0;
}
async function single(id) {
  "use server";
  return id;
}
async function multi(id, dest) {
  "use server";
  return { id, dest };
}
`);
    const moduleRoutes = artifact.routes.filter((candidate) => candidate.handler.kind === "module");

    expect(moduleRoutes.map(({ path, params }) => ({ path, params }))).toEqual([
      { path: "app/main.tsx/zero", params: [] },
      { path: "app/main.tsx/single", params: ["id"] },
      { path: "app/main.tsx/multi", params: ["id", "dest"] },
    ]);
    expect(
      moduleRoutes.every(
        (route) => route.projectionVersion === AUTHORED_ARGUMENT_PROJECTION_VERSION,
      ),
    ).toBe(true);
    expect(admitPreviewArtifact(artifact)).toEqual([]);
  });
});
