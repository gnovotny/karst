import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import {
  entityStatementFromNorm,
  isEntityDecl,
  normalizeProjectModules,
  printProject,
} from "@karst/nf-transform";
import {
  admitSelectedArtifactForServing,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  entityContentIdsFromArtifact,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { projectCollectionStatementsV1 } from "../src/entity-statement";
import { generateProjectCollectionTypings } from "../src/project-collection-typings";
import ts from "@typescript/typescript6";
import { emitCollectionSchemaModule, projectShape } from "@karst/db/shape";

import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { issuedServerRecordOf } from "@karst/app-host/publication";

test("the original standalone-collection dogfood app reaches selected artifact admission", async () => {
  const source = readFileSync(
    new URL("./fixtures/standalone-collection-app.tsx.txt", import.meta.url),
    "utf8",
  );
  const pins = {
    programId: "program:standalone-dogfood",
    activationId: "activation:standalone-dogfood",
  };
  const project = await deriveProject([{ path: "src/App.tsx", source }], {
    routing: undefined,
    artifactPins: pins,
  });
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "standalone-dogfood",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    admittedEntityNames: ["todos"],
  });
  expect(client.revision.declarations.some((row) => row.def === "src/App.tsx#App")).toBe(true);
  for (const declaration of client.revision.declarations) {
    expect(declaration.source).not.toContain("__t_collection_decl");
    expect(declaration.source).not.toContain('collection("todos"');
  }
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
        tenantId: "standalone-dogfood",
        coordinate: { kind: "module", carrierPath: "src/App.tsx" },
        nativeSolidDataOperations,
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
  expect([...selected.operationCatalog.keys()].sort()).toEqual([
    "src/App.tsx#addTodo",
    "src/App.tsx#deleteTodo",
    "src/App.tsx#listTodos",
    "src/App.tsx#toggleTodo",
  ]);
  expect(Object.keys(artifact.serverCollectionFacts!.collections)).toEqual(["todos"]);
  expect([...entityContentIdsFromArtifact(artifact).keys()]).toEqual(["todos"]);
  expect(artifact.serverModules!["src/App.js"]).not.toContain('collection("todos"');
});

test("standalone collection declarations round-trip, type and publish once as inert metadata", async () => {
  const source = `import { collection as define, find } from "karst/db";
define("todos", { title: { type: "text", required: true },
  done: { type: "boolean", required: true, default: false } });
export async function list() { "use server"; return find({ collection: "todos" }); }`;
  const normalized = await normalizeProjectModules([{ path: "app/operations.ts", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const printed = printProject(normalized)[0]!.text;
  const reparsed = await normalizeProjectModules([{ path: "app/operations.ts", source: printed }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  expect(reparsed.files[0]!.nf.id).toBe(normalized.files[0]!.nf.id);
  const declaration = normalized.files[0]!.nf.children.find(isEntityDecl)!;
  const typings = generateProjectCollectionTypings(normalized, { topicNames: [] });
  expect(Object.keys(typings.projection.collectionFacts.collections)).toEqual(["todos"]);
  expect(typings.declarations).toContain('"todos"');
  const project = await deriveProject([{ path: "app/operations.ts", source }]);
  expect([...projectCollectionStatementsV1(project).values()]).toEqual([
    entityStatementFromNorm(declaration),
  ]);
  expect(project.files[0]!.module.entityNodes.size).toBe(0);
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "standalone-collection-publication",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: project.files[0]!.imports, modulePath: "app/operations.ts" },
  });
  expect(Object.keys(artifact.serverCollectionFacts!.collections)).toEqual(["todos"]);
  expect([...entityContentIdsFromArtifact(artifact)]).toEqual([["todos", declaration.id]]);
  const emitted = artifact.serverModules!["app/operations.js"]!;
  expect(emitted).not.toContain("define(");
  expect(emitted).not.toContain("__t_collection_decl");
  expect(emitted).not.toContain('collection("todos"');
  expect(artifact.serverModules!["__karst/db-schema.js"]!.match(/pgTable\(/g)).toHaveLength(1);
});

test("standalone and bound declarations cannot own the same collection literal", async () => {
  const project = await deriveProject([
    {
      path: "app/schema.ts",
      source: `import { collection } from "karst/db";
collection("todos", {}); const Todos = collection("todos", {});`,
    },
  ]);
  expect(() => projectCollectionStatementsV1(project)).toThrow(
    expect.objectContaining({
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      repair: expect.objectContaining({
        params: expect.objectContaining({ reason: "duplicate-collection" }),
      }),
    }),
  );
});

test("standalone metadata keeps the collection module's compiled execution requirement", async () => {
  const project = await deriveProject([
    {
      path: "app/schema.ts",
      source: `"use server";
"use interpreter";
import { collection } from "karst/db";
collection("todos", {});
export function list() { return 1; }`,
    },
  ]);
  await expect(
    buildPartitionedVersionArtifact({
      project,
      tenantId: "standalone-interpreter-refusal",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: project.files[0]!.imports, modulePath: "app/schema.ts" },
    }),
  ).rejects.toMatchObject({
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "mixed-module-ownership",
      }),
    ]),
  });
});

test("publishes ordinary count beside a native aggregate helper without duplicate exports", async () => {
  const project = await deriveProject([
    {
      path: "app/schema.ts",
      source: `
import { collection } from "karst/db";
const Tasks = collection("tasks", { title: { type: "text" } });
`,
    },
    {
      path: "app/operations.ts",
      source: `
import { count, drizzle } from "karst/db";
import { count as sqlCount } from "drizzle-orm";
import { tasks } from "karst/db/schema";
export async function totals() {
  "use server";
  return { ordinary: await count({ collection: "tasks" }),
    native: await drizzle.select({ total: sqlCount() }).from(tasks) };
}
`,
    },
  ]);
  const carrier = project.files.find((file) => file.path === "app/operations.ts")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "collection-count-publication",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
  const capability = artifact.serverModules?.["__karst/capabilities/db.js"];
  expect(capability).toContain(
    'export { aggregate, count, create, createMany, distinct, collectionDrizzle as drizzle, find, findById, findOne, relationshipOptions, remove, removeMany, transaction, update, updateMany } from "../runtime.js"',
  );
  expect(capability).not.toContain("createCollectionOperation");
  expect(capability).not.toContain('export { count } from "drizzle-orm"');
  expect(artifact.serverModules?.["app/operations.js"]).toContain('from "drizzle-orm"');
  expect(artifact.serverPackages).toContain("drizzle-orm");
});

test("publishes relationshipOptions with its relation targets as the route's reads", async () => {
  const project = await deriveProject([
    {
      path: "app/schema.ts",
      source: `
import { collection } from "karst/db";
const Users = collection("users", { name: { type: "text" } }, { title: "name" });
const Notes = collection("notes", { body: { type: "text" } });
const Deals = collection("deals", { owner: { type: "relationship", collection: "users" }, name: { type: "text" } });
`,
    },
    {
      path: "app/operations.ts",
      source: `
import { relationshipOptions } from "karst/db";
export async function dealOptions(name: string) {
  "use server";
  return relationshipOptions({ collection: "deals", field: name as never });
}
export async function noteOptions(name: string) {
  "use server";
  return relationshipOptions({ collection: "notes", field: name as never });
}
`,
    },
  ]);
  const carrier = project.files.find((file) => file.path === "app/operations.ts")!;
  // Analysis on: the route envelopes below are the derived ones.
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project,
    tenantId: "relationship-options-publication",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
  expect(artifact.serverModules?.["__karst/capabilities/db.js"]).toMatch(
    /export \{[^}]*\brelationshipOptions\b[^}]*\} from "\.\.\/runtime\.js"/u,
  );
  const effects = (name: string) =>
    artifact.routes.find((route) => route.path === `app/operations.ts/${name}`)?.envelope.effects;
  expect(effects("dealOptions")).toEqual([{ kind: "reads", subject: "users", tier: "exact" }]);
  expect(effects("noteOptions")).toEqual([]);
  await expect(
    admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    }),
  ).resolves.toBeDefined();
});

test("publishes collection bindings as inert descriptor facts, with native tables only in the protected schema", async () => {
  const project = await deriveProject([
    {
      path: "app/operations.ts",
      source: `
import { collection } from "karst/db";
export const Tasks = collection("tasks", { title: { type: "text", required: true } });
export async function declarationFacts() {
  "use server";
  return { name: Tasks.name, type: Tasks.fields.title.type };
}
`,
    },
  ]);
  const carrier = project.files.find((file) => file.path === "app/operations.ts")!;
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: "collection-declaration-publication",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path },
  });
  const emitted = artifact.serverModules?.["app/operations.js"];
  expect(emitted).toContain('name: "tasks"');
  expect(emitted).toContain("fields: Object.freeze(");
  expect(emitted).not.toContain("pgTable(");
  expect(artifact.serverModules?.["__karst/db-schema.js"]).toContain("pgTable(");
});

test("emits the database schema module as transpiled bytes, running the TypeScript emitter only for collections", async () => {
  const counts = new Map<string, number>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = global.__karstWorkSinkV1;
  global.__karstWorkSinkV1 = {
    span() {},
    mark() {},
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
  };
  const transpiled = (projection: ReturnType<typeof projectShape>) =>
    ts.transpileModule(emitCollectionSchemaModule(projection, { profile: "karst" }), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      fileName: "db-schema.ts",
    }).outputText;
  const build = async (tenantId: string, source: string) => {
    const project = await deriveProject([{ path: "app/operations.ts", source }]);
    const carrier = project.files.find((file) => file.path === "app/operations.ts")!;
    return {
      project,
      artifact: await buildPartitionedVersionArtifact({
        project,
        tenantId,
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: { imports: carrier.imports, modulePath: carrier.path },
      }),
    };
  };
  try {
    const collectionless = await build(
      "collectionless-schema-module",
      'export async function ping() { "use server"; return "pong"; }\n',
    );
    expect(collectionless.artifact.serverModules!["__karst/db-schema.js"]).toBe(
      transpiled(projectShape([])),
    );
    expect(counts.get("service.server-database-schema-transpile") ?? 0).toBe(0);

    const withCollection = await build(
      "collection-schema-module",
      `import { collection } from "karst/db";
export const Notes = collection("schema_module_notes", { body: { type: "text", required: true } });
export async function count() { "use server"; return Notes.name; }
`,
    );
    expect(counts.get("service.server-database-schema-transpile")).toBe(1);
    expect(withCollection.artifact.serverModules!["__karst/db-schema.js"]).toBe(
      transpiled(projectShape([...projectCollectionStatementsV1(withCollection.project).values()])),
    );
  } finally {
    global.__karstWorkSinkV1 = previous;
  }
});

test("refuses transaction in a strict module, whose values cross as data", async () => {
  const source = (strict: string) => `"use server";
${strict}import { create, transaction } from "karst/db";
function save() {
  return create({ collection: "tasks", data: { title: "a" } });
}
export function run() {
  return transaction(save);
}
`;
  const build = async (text: string) => {
    const project = await deriveProject([
      { path: "app/operations.ts", source: text },
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      },
    ]);
    const carrier = project.files[0]!;
    return buildPartitionedVersionArtifact({
      project,
      tenantId: "collection-transaction-strict",
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      base: { imports: carrier.imports, modulePath: carrier.path },
    });
  };
  // A namespace binds a live module namespace object, which cannot cross as strict data.
  await expect(
    build(`"use server";
"use strict-profile";
import * as db from "karst/db";
export function run() {
  return db.find({ collection: "tasks" });
}
`),
  ).rejects.toMatchObject({
    code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
    fault: "user",
    modulePath: "app/operations.ts",
    localName: "db",
    repair: {
      id: "choose-supported-execution-profile",
      params: { reason: "unsupported-external-binding", binding: "app/operations.ts#db" },
    },
  });
  await expect(build(source('"use strict-profile";\n'))).rejects.toMatchObject({
    code: "KST_STRICT_MODULE_IMPORTS_TRANSACTION",
    repair: { id: "remove-strict-transaction", params: { module: "app/operations.ts" } },
  });
  await expect(build(source(""))).resolves.toBeDefined();
  // `asSystem` is refused the same way, and its bridge exports it for every other module.
  const system = (strict: string) => `"use server";
${strict}import { asSystem } from "karst/auth";
function read() {
  return 1;
}
export function run() {
  return asSystem(read);
}
`;
  await expect(build(system('"use strict-profile";\n'))).rejects.toMatchObject({
    code: "KST_AS_SYSTEM_REFUSED",
    repair: {
      id: "remove-as-system",
      params: { reason: "strict-module", module: "app/operations.ts" },
    },
  });
  const relaxed = await build(system(""));
  expect(relaxed.serverModules!["__karst/capabilities/auth.js"]).toContain(
    'import { asSystem } from "../runtime.js";\nexport { asSystem };',
  );
});

test("an interpreted namespace import publishes the ESM namespace's exports and binds it live", async () => {
  const source = `"use server";
import * as db from "karst/db";
import * as auth from "karst/auth";
import * as storage from "karst/storage";
import * as schema from "karst/db/schema";
import * as orm from "drizzle-orm";
import { eq } from "drizzle-orm";
function read() {
  return db.drizzle.select({ total: orm.count() }).from(schema.tasks).where(eq(schema.tasks.title, "a"));
}
export async function run() {
  await db.create({ collection: "tasks", data: { title: String(auth.currentUser()) } });
  return [typeof storage.Storage, await auth.asSystem(read)];
}
`;
  const build = async (server: "esm" | "interpreter") => {
    const project = await deriveProject([
      { path: "app/operations.ts", source },
      {
        path: "app/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text" } });\n',
      },
    ]);
    const carrier = project.files[0]!;
    return buildPartitionedVersionArtifact({
      project,
      tenantId: "capability-namespace",
      profile: BOUNDED_SERVER_NF_PROFILE,
      admissionConfiguration: {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        defaultExecutor: { client: server, server },
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      base: { imports: carrier.imports, modulePath: carrier.path },
    });
  };
  const capabilities = (artifact: Awaited<ReturnType<typeof build>>) =>
    Object.fromEntries(
      Object.entries(artifact.serverModules!).filter(([path]) =>
        path.startsWith("__karst/capabilities/"),
      ),
    );
  const interpreted = await build("interpreter");
  expect(capabilities(interpreted)).toEqual(capabilities(await build("esm")));
  expect(interpreted.serverModules!["__karst/capabilities/db.js"]).toBe(
    'export { aggregate, collection, count, create, createMany, distinct, collectionDrizzle as drizzle, find, findById, findOne, relationshipOptions, remove, removeMany, transaction, update, updateMany } from "../runtime.js";\n',
  );
  for (const path of ["__karst/capabilities/auth.js", "__karst/capabilities/storage.js"])
    expect(interpreted.serverModules![path]).not.toContain("export const *");
  // A package bridge exports the package's own namespace object, `default` included, as `"*"`.
  const bridges = Object.entries(interpreted.serverModules!).filter(
    ([path]) =>
      path.startsWith("__karst/interpreter-libraries/") &&
      path !== serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
  );
  expect(bridges.map(([, bridge]) => bridge)).toEqual([
    'import * as namespace from "drizzle-orm";\nexport { namespace as "*" };\nexport { eq } from "drizzle-orm";\n',
  ]);
  // `asSystem` reaches a relaxed module through the namespace as through a named import.
  expect(interpreted.serverModules!["__karst/capabilities/auth.js"]).toContain(
    'import { asSystem } from "../runtime.js";\nexport { asSystem };',
  );
  // Each namespace binds a module namespace object, which is not callable.
  expect(
    issuedServerRecordOf(interpreted.serverRecordId!)!
      .record.hostBindings.filter((row) => row.exportName === "*")
      .map((row) => [row.specifier, row.operation])
      .sort(([a], [b]) => a!.localeCompare(b!)),
  ).toEqual([
    ["drizzle-orm", "live"],
    ["karst/auth", "live"],
    ["karst/db", "live"],
    ["karst/db/schema", "live"],
    ["karst/storage", "live"],
  ]);
});
