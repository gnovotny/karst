import {
  admitWireProject,
  normalizeProjectModules,
  printProject,
  printTopLevelDecl,
} from "@karst/nf-transform";
import { expect, test } from "vitest";
import {
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryBytesOf,
} from "@karst/atlas";

import { deriveProject } from "../src/project-derive";
import { optimisticMappingsOfCompileWitness } from "../src/native-router-query-census";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test("withOptimism preserves the exact native action root and wrapper on round trip", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { withOptimism } from "karst/reactive-data";',
        'export async function save(id: string) { "use server"; return id; }',
        'export const read = query(save, "shared");',
        'export const write = withOptimism(action(save, "save"), { updates: [{ query: read, args: ([id]) => [id], predict: ([id]) => [{ op: "remove", key: id }] }] });',
      ].join("\n"),
    },
  ];
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const declaration = project.files[0]!.nf.children.find(
    (node) => node.kind === "RouterServerActionDecl",
  );
  expect(declaration?.atoms).toEqual(["write", "optimism", "withOptimism"]);
  expect(declaration?.children.map((child) => child.kind)).toEqual([
    "Call",
    "ObjectLit",
    "Missing",
  ]);
  expect(printTopLevelDecl(declaration!, SINGLE_SOURCE_PRINT_SPECIFIERS)).toContain(
    'withOptimism(action(save, "save"), {',
  );
  const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
  await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
  const printed = printProject(project).map(({ path, text }) => ({ path, source: text }));
  expect(printed[0]!.source).toContain('import { withOptimism } from "karst/reactive-data";');
  const relowered = await normalizeProjectModules(printed, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  expect(
    relowered.files[0]!.nf.children.find((node) => node.kind === "RouterServerActionDecl"),
  ).toEqual(declaration);
  await expect(
    admitWireProject(
      wire.map((file) => ({
        ...file,
        imports: file.imports.map((binding) =>
          binding.imported === "withOptimism"
            ? { ...binding, specifier: "wrong-package" }
            : binding,
        ),
      })),
      "wire",
    ),
  ).rejects.toMatchObject({ code: "KST_MALFORMED_WIRE_INPUT" });
});

test("a same-spelled local wrapper does not mint a native action declaration", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { action } from "@solidjs/router";',
        'export async function save(id: string) { "use server"; return id; }',
        "function withOptimism<T>(value: T, _options: unknown): T { return value; }",
        'export const write = withOptimism(action(save, "save"), { updates: [] });',
      ].join("\n"),
    },
  ];
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  expect(project.files[0]!.nf.children.some((node) => node.kind === "RouterServerActionDecl")).toBe(
    false,
  );
});

test("a wrapped client action gets a typed optimistic mapping refusal", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { withOptimism, createOptimisticView } from "karst/reactive-data";',
        "function save(id: string) { return id; }",
        'async function read(id: string) { "use server"; return [{ id }]; }',
        'const rows = query(read, "rows");',
        'export const write = withOptimism(action(save, "save"), { updates: [{ query: rows, args: ([id]) => [id], predict: ([id]) => [{ op: "remove", key: id }] }] });',
        'export function App() { return createOptimisticView(rows, () => ["a"], { key: "id" }); }',
      ].join("\n"),
    },
  ];
  await expect(
    deriveProject(files, {
      routing: undefined,
      artifactPins: { programId: "optimistic", activationId: "test" },
    }),
  ).rejects.toMatchObject({
    code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
    params: expect.objectContaining({ reason: "unsupported-query-vehicle" }),
  });
});

test("a server action mapping carries exact source and reference identity into the admitted artifact", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { withOptimism, createOptimisticView } from "karst/reactive-data";',
        'async function readTasks(projectId: string) { "use server"; return [{ id: projectId, title: "old", done: false }]; }',
        'async function createTask(projectId: string, title: string) { "use server"; return { id: projectId + title }; }',
        'const tasks = query(readTasks, "tasks");',
        'export const create = withOptimism(action(createTask, "create"), { updates: [{',
        "  query: tasks, args: ([projectId]) => [projectId],",
        '  predict: ([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result.id }],',
        "}] });",
        'export function App() { return createOptimisticView(tasks, () => ["p"], { key: "id" }); }',
      ].join("\n"),
    },
  ];
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "optimistic", activationId: "test" },
  });
  const witness = derived.nativeSolidDataCompileWitness!;
  const mappings = optimisticMappingsOfCompileWitness(witness);
  const action = derived.nativeRouterActions!.roots[0]!;
  const mapping = mappings[0]!;
  expect(mappings).toHaveLength(1);
  expect(mapping).toMatchObject({
    actionSiteId: action.declarationId,
    actionProjectionId: action.actionProjectionId,
    operationServerReferenceId: action.serverReferenceId,
    queryServerReferenceId:
      derived.nativeRouterQueryReferences!.serverReferences[0]!.serverReferenceId,
  });
  const artifact = assembleNativeSolidDataOperations({
    operationReferences: derived.nativeServerReferences!,
    queryReferences: derived.nativeRouterQueryReferences!.serverReferences,
    queryCensus: derived.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness,
      generatedRootEntrySlot: "app/data.ts#App",
    }),
    routerActions: derived.nativeRouterActions!,
    optimisticMappings: mappings,
  });
  expect(
    decodeNativeSolidDataOperations(nativeSolidDataOperationsEntryBytesOf(artifact))
      .optimisticMappings,
  ).toEqual(mappings);
  const changed = await deriveProject(
    files.map((file) => ({
      ...file,
      source: file.source.replace("done: false }, resultKey", "done: true }, resultKey"),
    })),
    { routing: undefined, artifactPins: { programId: "optimistic", activationId: "test" } },
  );
  expect(
    optimisticMappingsOfCompileWitness(changed.nativeSolidDataCompileWitness!)[0]!
      .actionProjectionId,
  ).not.toBe(mapping.actionProjectionId);
  expect(() =>
    assembleNativeSolidDataOperations({
      operationReferences: changed.nativeServerReferences!,
      queryReferences: changed.nativeRouterQueryReferences!.serverReferences,
      queryCensus: changed.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: changed.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "app/data.ts#App",
      }),
      routerActions: changed.nativeRouterActions!,
      optimisticMappings: mappings,
    }),
  ).toThrowError(expect.objectContaining({ code: "KST_DATA_OPERATION_ARTIFACT_INVALID" }));
});

test("shared reactive-data import keeps the exact live query reference", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { query } from "@solidjs/router";',
        'import { withLiveRefresh as live } from "karst/reactive-data";',
        'export async function readSource(id: string) { "use server"; return id; }',
        'export const read = live(query(readSource, "shared"));',
      ].join("\n"),
    },
  ];
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const declaration = project.files[0]!.nf.children.find(
    (node) => node.kind === "RouterServerQueryDecl",
  );
  expect(declaration?.atoms).toEqual(["read", "live-refresh", "live"]);
  await expect(
    admitWireProject(
      project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();
});

test("two admitted query producers sharing a Router key keep separate optimistic authority", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { withOptimism, createOptimisticView } from "karst/reactive-data";',
        'async function readFirst(id: string) { "use server"; return [{ id, title: "first" }]; }',
        'async function readSecond(id: string) { "use server"; return [{ id, title: "second" }]; }',
        'async function save(id: string, title: string) { "use server"; return { id, title }; }',
        'const first = query(readFirst, "shared");',
        'const second = query(readSecond, "shared");',
        'export const write = withOptimism(action(save, "save"), { updates: [{',
        "  query: first, args: ([id]) => [id],",
        '  predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }],',
        "}] });",
        "export function App() {",
        '  const a = createOptimisticView(first, () => ["p"], { key: "id" });',
        '  const b = createOptimisticView(second, () => ["p"], { key: "id" });',
        "  return [a, b];",
        "}",
      ].join("\n"),
    },
  ];
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "shared-optimistic", activationId: "test" },
  });
  const queries = derived.nativeRouterQueries!.queries;
  expect(queries).toHaveLength(2);
  expect(new Set(queries.map((row) => row.routerKey))).toEqual(new Set(["shared"]));
  expect(new Set(queries.map((row) => row.sourceServerReferenceId)).size).toBe(2);
  const mappings = optimisticMappingsOfCompileWitness(derived.nativeSolidDataCompileWitness!);
  expect(mappings).toHaveLength(1);
  expect(mappings[0]!.queryServerReferenceId).toBe(
    queries.find((row) => row.exportName === "first")?.sourceServerReferenceId,
  );
  expect(mappings[0]!.queryServerReferenceId).not.toBe(
    queries.find((row) => row.exportName === "second")?.sourceServerReferenceId,
  );
});

test("one admitted query producer keeps mappings for two exact query references", async () => {
  const files = [
    {
      path: "app/data.ts",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { withOptimism, createOptimisticView } from "karst/reactive-data";',
        'async function read(id: string) { "use server"; return [{ id, title: "old" }]; }',
        'async function save(id: string, title: string) { "use server"; return { id, title }; }',
        'const first = query(read, "first");',
        'const second = query(read, "second");',
        'export const write = withOptimism(action(save, "save"), { updates: [',
        '  { query: first, args: ([id]) => [id], predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }] },',
        '  { query: second, args: ([id]) => [id], predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }] },',
        "] });",
        "export function App() {",
        '  const a = createOptimisticView(first, () => ["p"], { key: "id" });',
        '  const b = createOptimisticView(second, () => ["p"], { key: "id" });',
        "  return [a, b];",
        "}",
      ].join("\n"),
    },
  ];
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "shared-producer", activationId: "test" },
  });
  const queries = derived.nativeRouterQueries!.queries;
  const mappings = optimisticMappingsOfCompileWitness(derived.nativeSolidDataCompileWitness!);
  expect(queries).toHaveLength(2);
  expect(new Set(queries.map((row) => row.sourceServerReferenceId)).size).toBe(1);
  expect(mappings).toHaveLength(2);
  expect(new Set(mappings.map((row) => row.queryServerReferenceId)).size).toBe(1);
  expect(new Set(mappings.map((row) => row.querySiteId)).size).toBe(2);
  expect(new Set(mappings.map((row) => row.querySiteId))).toEqual(
    new Set(queries.map((row) => row.declarationId)),
  );
});

test("nested private query and action wrappers derive one closed mapping", async () => {
  const files = [
    {
      path: "app/main.tsx",
      source: [
        'import { action, query } from "@solidjs/router";',
        'import { withOptimism, createOptimisticView } from "karst/reactive-data";',
        "export function App() {",
        "  const read = query(async function (id: string): Promise<{ id: string; title: string }[]> {",
        '    "use server"; return [{ id, title: "old" }];',
        '  }, "nested-read");',
        "  const save = withOptimism(action(async function (id: string, title: string): Promise<{ id: string }> {",
        '    "use server"; return { id };',
        '  }, "nested-save"), { updates: [{',
        "    query: read, args: ([id]) => [id],",
        '    predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }],',
        "  }] });",
        '  const view = createOptimisticView(read, () => ["p"], { key: "id" });',
        '  return <button onClick={() => void save("p", "new")}>{view.rows().length}</button>;',
        "}",
      ].join("\n"),
    },
  ];
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "nested-optimistic", activationId: "test" },
  });
  const mapping = optimisticMappingsOfCompileWitness(derived.nativeSolidDataCompileWitness!);
  expect(mapping).toHaveLength(1);
  expect(derived.nativeRouterQueryReferences!.serverReferences).toContainEqual(
    expect.objectContaining({ serverReferenceId: mapping[0]!.queryServerReferenceId }),
  );
  expect(derived.nativeServerReferences!.references).toContainEqual(
    expect.objectContaining({ serverReferenceId: mapping[0]!.operationServerReferenceId }),
  );
});
