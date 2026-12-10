import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  NormalizeError,
  admitWireProject,
  nativeFactsViewV1,
  nativeTargetAtV1,
  normalizeProjectModules,
  printTopLevelDecl,
  printTopLevelDeclWithSites,
  printProject,
  reifyServerFunctionTransport,
  NO_ROUTE_DIRECTORY_V1,
  nativeRouteProjectionV1,
  type NativeFactsViewV1,
  type ProjectSource,
  type NormProject,
} from "@karst/nf-transform";
import {
  declarationLocalNames,
  importTargetOf,
  moduleStatements,
  type NormNode,
  serverRoutePathOf,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  NativeSolidDataOperationsError,
  asReleaseImageId,
  admitNativeSolidDataOperationsArtifact,
  copyNativeSolidDataOperationsEntryV1,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsPieceEntryKeyV1,
  nativeSolidDataOperationsServingBytesV1,
  encodeNativeSolidDataOperations,
  hashReleaseImageEntryBytes,
  nativeCallableKeyOf,
  nativeDirectiveBindingName,
  nativeSolidDataOperationsEntryBytesOf,
  releaseImageIdOf,
  type NativeServerReferenceRecord,
} from "@karst/atlas";
import {
  clientInputForRevision,
  emitRevision,
  type EcosystemBundleBuilder,
} from "@karst/client-compiler/session-compile";
import { planManagedQueryReads, transformDeclaration } from "@karst/client-compiler";
import {
  admitSelectedArtifactForServing,
  admitPreviewArtifact,
  FsArtifactStore,
  ModuleExecutor,
  releaseImageIdOfArtifact,
  releaseImageManifestOf,
  serializeServedArtifactLayout,
} from "@karst/app-host";
import { validateCallableContract } from "@karst/server-operation";
import { describe, expect, test, vi } from "vitest";

import {
  NATIVE_ROUTER_QUERY_KEY_CODE,
  NATIVE_ROUTER_QUERY_SOURCE_CODE,
  NATIVE_ROUTER_QUERY_AUTHORITY_CODE,
  deepFrozenCensusV1,
  deepFrozenV1,
  deriveNativeRouterQueryCensus,
  type DeriveNativeRouterQueryCensusInput,
} from "../src/native-router-query-census";
import type { ServerOperationArtifactRow } from "../src/server-operation-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { compileRevisionImage } from "../src/client-revision";
import {
  NativeServerFunctionValueError,
  planNativeServerReferences,
  projectNativeServerReferences,
} from "../src/native-server-references";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject, deriveProjectFromRetainedNorm } from "../src/project-derive";
import { deriveColdProjectFacts } from "../src/project-revision-preparer";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import * as daemonIndex from "../src/index";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

let nativeClientEcosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

function clientEcosystemBuilderFixture(): Promise<EcosystemBundleBuilder> {
  nativeClientEcosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  return nativeClientEcosystemBuilder;
}

function normalizeNativeProject(files: ProjectSource): Promise<NormProject> {
  return normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
}

describe("native data declaration classification", () => {
  test("classifies the five native leaves from exact resolved source provenance", async () => {
    const source = [
      'import { coreAction, routerAction, cached, readGet } from "./native";',
      'async function save(value: string) { "use server"; return value; }',
      'async function load(value: string) { "use server"; return value; }',
      "const core = coreAction(async (value: string) => value);",
      "const clientAction = routerAction(async (value: string) => value);",
      'const namedAction = routerAction(save, "save");',
      "const inlineAction = routerAction(async (value: string) => {",
      '  "use server";',
      "  return value;",
      "});",
      'const clientQuery = cached(async (value: string) => value, "client");',
      'const namedQuery = cached(load, "named");',
      "const getLoad = readGet(load);",
      'const getQuery = cached(getLoad, "get");',
      "function action(value: unknown) { return value; }",
      "function query(value: unknown) { return value; }",
      "const spelledAction = action(save);",
      'const spelledQuery = query(load, "spelled");',
      "export function App() { return <div>ok</div>; }",
      "",
    ].join("\n");
    const project = await normalizeNativeProject([
      {
        path: "app/native.ts",
        source: [
          'import { action as solidAction } from "solid-js";',
          'import { action as routerActionImport, query } from "@solidjs/router";',
          'import { GET } from "@solidjs/web/server-functions";',
          "export const coreAction = solidAction;",
          "export const routerAction = routerActionImport;",
          "export const cached = query;",
          "export const readGet = GET;",
          "",
        ].join("\n"),
      },
      { path: "app/main.tsx", source },
    ]);
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(
      main.nf.children
        .filter((node) =>
          /^(?:Core|Router)(?:Client|Server)?(?:Action|Query)Decl$/u.test(node.kind),
        )
        .map((node) => [node.atoms[0], node.kind]),
    ).toEqual([
      ["core", "CoreActionDecl"],
      ["clientAction", "RouterClientActionDecl"],
      ["namedAction", "RouterServerActionDecl"],
      ["inlineAction", "RouterServerActionDecl"],
      ["clientQuery", "RouterClientQueryDecl"],
      ["namedQuery", "RouterServerQueryDecl"],
      ["getQuery", "RouterServerQueryDecl"],
    ]);
  });

  test("native classification agrees across fresh and strict retained normalization", async () => {
    const files: ProjectSource = [
      {
        path: "app/native.ts",
        source: [
          'import { action as coreAction } from "solid-js";',
          "export const makeAction = coreAction;",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { makeAction } from "./native";',
          "const save = makeAction(async (value: string) => value);",
          "export function App() { return <div>ok</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const norm = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const [fresh, retained] = await Promise.all([
      deriveProject(files),
      deriveProjectFromRetainedNorm({ sources: files, norm }),
    ]);
    expect(retained.id).toBe(fresh.id);
    expect(
      fresh.files
        .find((file) => file.path === "app/main.tsx")!
        .module.nf.children.map((node) => node.kind),
    ).toContain("CoreActionDecl");
    expect(fresh.serverOperations).toBeUndefined();
    expect(fresh.nativeServerReferences).toBeUndefined();
  });
});

async function census(files: ProjectSource) {
  return deriveNativeRouterQueryCensus(await exactCensusInput(files));
}

function expectSourceRefusal(files: ProjectSource, reason: string): Promise<void> {
  return expect(census(files)).rejects.toEqual(
    expect.objectContaining({
      code: NATIVE_ROUTER_QUERY_SOURCE_CODE,
      fault: "user",
      reason,
      repair: expect.objectContaining({ id: "bind-admitted-query-callable" }),
    }),
  );
}

function expectKeyRefusal(
  files: ProjectSource,
  reason: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  return expect(census(files)).rejects.toEqual(
    expect.objectContaining({
      code: NATIVE_ROUTER_QUERY_KEY_CODE,
      fault: "user",
      reason,
      repair: expect.objectContaining({ id: "bind-static-router-query-key" }),
      ...extra,
    }),
  );
}

function expectAuthorityRefusal(files: ProjectSource, reason: string): Promise<void> {
  return expect(census(files)).rejects.toEqual(
    expect.objectContaining({
      code: NATIVE_ROUTER_QUERY_AUTHORITY_CODE,
      fault: "user",
      params: expect.objectContaining({ reason }),
      repair: expect.objectContaining({ id: "remove-managed-query-cache-authority" }),
    }),
  );
}

/** A `"use server"` module declaring `loadTasks`, and a module that names it as a query source. */
function queryModule(body: string): ProjectSource {
  return [
    {
      path: "app/data.ts",
      source: ['import { query } from "@solidjs/router";', body, ""].join("\n"),
    },
  ];
}

describe("exact native router query census", () => {
  test.each([
    ["direct cache write", 'query.set("todos[]", ["forged"]);', "cache-write"],
    ["string-computed cache write", 'query["set"]("todos[]", ["forged"]);', "cache-write"],
    [
      "dynamic query member",
      'const member = "set"; query[member]("todos[]", []);',
      "dynamic-query-member",
    ],
    [
      "argument escape",
      "function consume(value: unknown): void { void value; }\nconsume(query);",
      "query-factory-escape",
    ],
    ["mutable alias", "let mutableQuery = query; void mutableQuery;", "query-factory-escape"],
    ["dynamic Router import", 'void import("@solidjs/router");', "router-namespace-escape"],
    [
      "constant dynamic Router import",
      'const ROUTER = "@solidjs/router";\nvoid import(ROUTER);',
      "router-namespace-escape",
    ],
  ] as const)("refuses authored Router query authority through %s", async (_label, use, reason) => {
    await expectAuthorityRefusal(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          use,
        ].join("\n"),
      ),
      reason,
    );
  });

  test("refuses aliased Router cache authority by resolved identity", async () => {
    await expectAuthorityRefusal(
      [
        {
          path: "app/data.ts",
          source: [
            'import { query as cached } from "@solidjs/router";',
            'export async function load(): Promise<string> { "use server"; return "ok"; }',
            'export const todos = cached(load, "todos");',
            'cached.set("todos[]", ["forged"]);',
            "",
          ].join("\n"),
        },
      ],
      "cache-write",
    );
  });

  test("refuses dynamic Router namespace access and permits closed const query aliases", async () => {
    await expectAuthorityRefusal(
      [
        {
          path: "app/data.ts",
          source: [
            'import { query } from "@solidjs/router";',
            'import * as Router from "@solidjs/router";',
            'export async function load(): Promise<string> { "use server"; return "ok"; }',
            'export const todos = query(load, "todos");',
            'const member = "query";',
            "void Router[member];",
            "",
          ].join("\n"),
        },
      ],
      "router-namespace-escape",
    );

    const admitted = await census([
      {
        path: "app/data.ts",
        source: [
          'import { query } from "@solidjs/router";',
          "const cached = query;",
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = cached(load, "todos");',
          "",
        ].join("\n"),
      },
    ]);
    expect(admitted.queries).toHaveLength(1);
  });

  // A structural clone carries none of normalization's authenticated sidecars.
  test("strict retained derivation refuses a structurally cloned normalized file", async () => {
    const files = exactQueryFiles("const rows = todos();");
    const project = await normalizeNativeProject(files);
    const cloned: NormProject = {
      ...project,
      files: Object.freeze(project.files.map((file) => Object.freeze({ ...file }))),
    };
    await expect(
      deriveProjectFromRetainedNorm({ sources: files, norm: cloned }),
    ).rejects.toMatchObject({ code: "KST_MODULE_DERIVATION_INVARIANT_BROKEN", fault: "system" });
  });

  test("query census refuses a structural clone before source correlation", async () => {
    const input = await exactCensusInput(exactQueryFiles("const rows = todos();"));
    const clonedFile = Object.freeze({ ...input.project.files[0]! });
    await expect(
      deriveNativeRouterQueryCensus({
        ...input,
        project: { ...input.project, files: Object.freeze([clonedFile]) },
      }),
    ).rejects.toMatchObject({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          reason: "unauthenticated-source-use-provenance",
          path: "app/main.tsx",
        },
      },
    });
  });

  test("projects named and inline server sources without minting QueryReadOccurrence", async () => {
    const result = await census([
      {
        path: "app/data.ts",
        source: [
          'import { query } from "@solidjs/router";',
          "export async function loadTodos(id: string): Promise<string> {",
          '  "use server";',
          "  return id;",
          "}",
          'export const todos = query(loadTodos, "todos");',
          "export const inlineTodos = query(async (id: string): Promise<string> => {",
          '  "use server";',
          "  return id;",
          '}, "inline-todos");',
          "",
        ].join("\n"),
      },
    ]);
    expect(result.queries).toHaveLength(2);
    expect(result.queries.map((row) => row.routerKey).sort()).toEqual(["inline-todos", "todos"]);
    expect(result.queries.map((row) => row.exportName).sort()).toEqual(["inlineTodos", "todos"]);
    expect(new Set(result.queries.map((row) => row.sourceServerReferenceId)).size).toBe(2);
    expect(result).not.toHaveProperty("actions");
    expect(result).not.toHaveProperty("routes");
    expect(result).not.toHaveProperty("settlement");
    expect(result.uses.every((row) => !("routeId" in row) && !("settlement" in row))).toBe(true);
    const source = readFileSync(join(HERE, "../src/native-router-query-census.ts"), "utf8");
    expect(source).not.toMatch(/QueryReadOccurrence/);
    expect(source).not.toMatch(/NativeRouterActionRecord/);
    expect(source).not.toMatch(/NativeRouteRecord/);
    expect(daemonIndex.deriveNativeRouterQueryCensus).toBe(deriveNativeRouterQueryCensus);
  });

  test("lets one read-only callable source multiple keyed query projections", async () => {
    const result = await census(
      queryModule(
        [
          'export async function load(id: string): Promise<string> { "use server"; return id; }',
          'export const todos = query(load, "todos");',
          'export const starred = query(load, "starred");',
        ].join("\n"),
      ),
    );
    expect(result.queries).toHaveLength(2);
    expect(result.queries[0]!.sourceServerReferenceId).toBe(
      result.queries[1]!.sourceServerReferenceId,
    );
    expect(result.queries[0]!.queryId).not.toBe(result.queries[1]!.queryId);
    expect(result.queries[0]!.queryVersion).not.toBe(result.queries[1]!.queryVersion);
    expect(result.queries[0]!.queryId).not.toBe(result.queries[0]!.sourceServerReferenceId);
    expect(result.queries.map((row) => row.routerKey).sort()).toEqual(["starred", "todos"]);
  });

  test("moves callable and query versions when a transitive helper body changes", async () => {
    const files = (value: string): ProjectSource =>
      queryModule(
        [
          `function helper(): string { return ${JSON.stringify(value)}; }`,
          'export async function load(): Promise<string> { "use server"; return helper(); }',
          'export const todos = query(load, "todos");',
        ].join("\n"),
      );
    const before = await deriveProject(files("before"), {
      routing: undefined,
      artifactPins: EXACT_PINS,
    });
    const after = await deriveProject(files("after"), {
      routing: undefined,
      artifactPins: EXACT_PINS,
    });
    const beforeCallable = before.nativeRouterQueryCallables![0]!;
    const afterCallable = after.nativeRouterQueryCallables![0]!;

    expect(beforeCallable.declarationId).toBe(afterCallable.declarationId);
    expect(beforeCallable.operationVersion).not.toBe(afterCallable.operationVersion);
    expect(before.nativeRouterQueries!.queries[0]!.queryVersion).not.toBe(
      after.nativeRouterQueries!.queries[0]!.queryVersion,
    );
  });

  test("scopes a helper body edit to the queries that reach it", async () => {
    const files = (value: string): ProjectSource =>
      queryModule(
        [
          `function helper(): string { return ${JSON.stringify(value)}; }`,
          'export async function load(): Promise<string> { "use server"; return helper(); }',
          'export async function other(): Promise<string> { "use server"; return "other"; }',
          'export const todos = query(load, "todos");',
          'export const others = query(other, "others");',
        ].join("\n"),
      );
    const identities = async (
      value: string,
      pins: { readonly programId: string; readonly activationId: string },
    ) => {
      const derived = await deriveProject(files(value), { routing: undefined, artifactPins: pins });
      return new Map(
        derived.nativeRouterQueries!.queries.map((row) => [
          row.exportName,
          {
            queryVersion: row.queryVersion,
            sourceServerReferenceId: row.sourceServerReferenceId,
          },
        ]),
      );
    };
    const before = await identities("before", EXACT_PINS);
    const after = await identities("after", EXACT_PINS);

    expect(after.get("others")).toEqual(before.get("others"));
    expect(after.get("todos")!.queryVersion).not.toBe(before.get("todos")!.queryVersion);
    expect(after.get("todos")!.sourceServerReferenceId).not.toBe(
      before.get("todos")!.sourceServerReferenceId,
    );

    // The artifact's programId pin enters neither identity.
    const otherProgram = await identities("before", {
      ...EXACT_PINS,
      programId: "program-t3b:other",
    });
    expect(otherProgram).toEqual(before);
  });

  test("moves the source reference of a query whose server function reaches an edited helper in another module", async () => {
    // `load` -> `helper` (app/tools.ts) -> `format` (app/format.ts); `other` reaches neither.
    const files = (value: string): ProjectSource => [
      {
        path: "app/format.ts",
        source: `export function format(key: string): string { return key + ${JSON.stringify(value)}; }\n`,
      },
      {
        path: "app/tools.ts",
        source:
          'import { format } from "./format";\nexport function helper(key: string): string { return format(key); }\n',
      },
      ...queryModule(
        [
          'import { helper } from "./tools";',
          'export async function load(key: string): Promise<string> { "use server"; return helper(key); }',
          'export async function other(): Promise<string> { "use server"; return "other"; }',
          'export const todos = query(load, "todos");',
          'export const others = query(other, "others");',
        ].join("\n"),
      ),
    ];
    const sources = async (value: string) => {
      const derived = await deriveProject(files(value), {
        routing: undefined,
        artifactPins: EXACT_PINS,
      });
      return new Map(
        derived.nativeRouterQueries!.queries.map((row) => [
          row.routerKey,
          row.sourceServerReferenceId,
        ]),
      );
    };
    const before = await sources("-a");
    const after = await sources("-b");

    expect(after.get("others")).toBe(before.get("others"));
    expect(after.get("todos")).not.toBe(before.get("todos"));
  });

  describe("moves the reference id of exactly the query whose source reads an edited value", () => {
    const dataModule = (lines: readonly string[]): ProjectSource[number] => ({
      path: "app/data.ts",
      source: [
        'import { query } from "@solidjs/router";',
        ...lines,
        'export async function other(): Promise<string> { "use server"; return "other"; }',
        'export const todos = query(load, "todos");',
        'export const others = query(other, "others");',
        "",
      ].join("\n"),
    });
    const cases: ReadonlyArray<readonly [string, (value: string) => ProjectSource]> = [
      [
        "a module const read directly",
        (value) => [
          dataModule([
            `const SUFFIX = ${JSON.stringify(value)};`,
            'export async function load(k: string): Promise<string> { "use server"; return k + SUFFIX; }',
          ]),
        ],
      ],
      [
        "a const in another file read through a helper",
        (value) => [
          { path: "app/config.ts", source: `export const SUFFIX = ${JSON.stringify(value)};\n` },
          {
            path: "app/helpers.ts",
            source: [
              'import { SUFFIX } from "./config";',
              "export function suffixed(k: string): string { return k + SUFFIX; }",
              "",
            ].join("\n"),
          },
          dataModule([
            'import { suffixed } from "./helpers";',
            'export async function load(k: string): Promise<string> { "use server"; return suffixed(k); }',
          ]),
        ],
      ],
      [
        "an arrow helper",
        (value) => [
          dataModule([
            `const suffixed = (k: string): string => k + ${JSON.stringify(value)};`,
            'export async function load(k: string): Promise<string> { "use server"; return suffixed(k); }',
          ]),
        ],
      ],
      [
        "a let",
        (value) => [
          dataModule([
            `let suffix = ${JSON.stringify(value)};`,
            'export async function load(k: string): Promise<string> { "use server"; return k + suffix; }',
          ]),
        ],
      ],
    ];
    test.each(cases)("%s", async (_name, files) => {
      const ids = async (value: string) => {
        const derived = await deriveProject(files(value), {
          routing: undefined,
          artifactPins: EXACT_PINS,
        });
        return new Map(
          derived.nativeRouterQueries!.queries.map((row) => [
            row.routerKey,
            {
              queryVersion: row.queryVersion,
              sourceServerReferenceId: row.sourceServerReferenceId,
            },
          ]),
        );
      };
      const before = await ids("-a");
      const after = await ids("-b");

      expect(after.get("others")).toEqual(before.get("others"));
      expect(after.get("todos")!.sourceServerReferenceId).not.toBe(
        before.get("todos")!.sourceServerReferenceId,
      );
      expect(after.get("todos")!.queryVersion).not.toBe(before.get("todos")!.queryVersion);
    });
  });

  test("keeps the version of an action that revalidates a query when only the query's source changes", async () => {
    // `saveTodo` reads `todos` for its key only, which `todos`' own declaration covers.
    const files = (value: string): ProjectSource => [
      {
        path: "app/main.tsx",
        source: [
          'import { action, query, revalidate } from "@solidjs/router";',
          `export async function load(): Promise<string> { "use server"; return ${JSON.stringify(value)}; }`,
          'export const todos = query(load, "todos");',
          'export async function saveTodo(): Promise<string> { "use server"; await revalidate(todos.key); return "saved"; }',
          'export const save = action(saveTodo, "save-todo");',
          'export function App() { return <form method="post" action={save}></form>; }',
          "",
        ].join("\n"),
      },
    ];
    const versions = async (value: string) => {
      const derived = await deriveProject(files(value), {
        routing: undefined,
        artifactPins: EXACT_PINS,
        // Off mode versions an operation by reference reach, which includes the query's source.
        effectsAnalysis: true,
      });
      return new Map(
        derived.serverOperations!.map((row) => [row.callableId, row.operationVersion]),
      );
    };
    const before = await versions("a");
    const after = await versions("b");
    const moved = [...before]
      .filter(([callable, version]) => after.get(callable) !== version)
      .map(([callable]) => callable);
    expect(before.size).toBe(2);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toContain("load");
  });

  test("resolves aliased imports, re-exports and static const keys", async () => {
    const files: ProjectSource = [
      {
        path: "app/keys.ts",
        source: 'export const TASKS = "tasks";\n',
      },
      {
        path: "app/server.ts",
        source: [
          'import { GET } from "@solidjs/web/server-functions";',
          'export const loadTasks = GET(async (): Promise<string[]> => { "use server"; return []; });',
          "",
        ].join("\n"),
      },
      {
        path: "app/queries.ts",
        source: [
          'import { query as cached } from "@solidjs/router";',
          'import { loadTasks } from "./server";',
          'import { TASKS } from "./keys";',
          "export const tasks = cached(loadTasks, TASKS);",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { createMemo } from "solid-js";',
          'import { tasks as listTasks } from "./queries";',
          "export function TaskList() {",
          "  const rows = createMemo(() => listTasks());",
          "  return <div>{rows()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const production = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    const result = production.nativeRouterQueries!;
    expect(production.serverOperations).toHaveLength(1);
    expect(production.nativeRouterQueryCallables).toHaveLength(1);
    expect(production.nativeRouterQueryReferences?.serverReferences).toHaveLength(1);
    expect(result.queries).toHaveLength(1);
    expect(result.queries[0]).toMatchObject({
      routerKey: "tasks",
      exportName: "tasks",
      modulePath: "app/queries.ts",
    });
    expect(result.uses).toHaveLength(1);
    expect(result.uses[0]?.invocation).toBe("createMemo");
    expect(result.uses[0]?.ownerSlot).toContain("TaskList");
    expect(result.uses[0]?.queryId).toBe(result.queries[0]!.queryId);
  });

  // The client entry's route read table carries these ids, so a text edit in the reading
  // component must not change them (a changed entry reloads the document).
  test("keeps a use-site id across text edits of its component and changes it with the query", async () => {
    const page = (key: string, note: string) => [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'export async function load(id: string): Promise<string> { "use server"; return id; }',
          `export const todos = query(load, "${key}");`,
          "export function Page() {",
          '  const first = createMemo(() => todos("a"));',
          '  const second = createMemo(() => todos("b"));',
          `  return <article><p>{first()}{second()}</p><p>${note}</p></article>;`,
          "}",
          "",
        ].join("\n"),
      },
    ];
    const ids = async (key: string, note: string) =>
      (await census(page(key, note))).uses.map((row) => row.queryUseSiteId);
    const before = await ids("todos", "note 1");
    expect(new Set(before).size).toBe(2);
    expect(await ids("todos", "note 2 with more text")).toEqual(before);
    const rekeyed = await ids("tasks", "note 1");
    expect(rekeyed).toHaveLength(2);
    expect(rekeyed.filter((id) => before.includes(id))).toEqual([]);
  });

  test("keeps owner identity and admits conditional reads", async () => {
    const result = await census([
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'export async function load(id: string): Promise<string> { "use server"; return id; }',
          'export const todos = query(load, "todos");',
          "const flag = Math.random() < 0.5;",
          "export function Panel() {",
          '  const first = createMemo(() => todos("a"));',
          '  const second = createMemo(() => flag ? todos("b") : todos("c"));',
          "  return <div>{first()}{second()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ]);
    expect(result.queries).toHaveLength(1);
    expect(result.uses.map((row) => [row.invocation, row.ownerSlot])).toEqual(
      Array(3).fill(["createMemo", "app/main.tsx#Panel"]),
    );
  });

  test("an optional query call is the same use as the plain call", async () => {
    const board = (read: string) =>
      census([
        {
          path: "app/main.tsx",
          source: [
            'import { query, createAsync } from "@solidjs/router";',
            'import { createMemo } from "solid-js";',
            'export async function load(id: string): Promise<string> { "use server"; return id; }',
            'export const todos = query(load, "todos");',
            "export function Board() {",
            `  const rows = createMemo(() => ${read});`,
            `  const data = createAsync(() => ${read});`,
            "  return <div>{rows()}{data()}</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ]);
    const plain = await board('todos("a")');
    const optional = await board('todos?.("a")');
    expect(optional.uses.map((row) => [row.invocation, row.ownerSlot, row.queryId])).toEqual(
      plain.uses.map((row) => [row.invocation, row.ownerSlot, row.queryId]),
    );
    expect(optional.uses.map((row) => row.invocation).sort()).toEqual(["createMemo", "direct"]);
  });

  test("records a module-bound query invocation inside the exact owner", async () => {
    const result = await census([
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'export async function load(id: string): Promise<string> { "use server"; return id; }',
          'export const todos = query(load, "local-todos");',
          "export function LocalBoard() {",
          '  const rows = createMemo(() => todos("1"));',
          "  return <div>{rows()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ]);
    expect(result.queries).toHaveLength(1);
    expect(result.queries[0]?.exportName).toBe("todos");
    expect(result.queries[0]?.routerKey).toBe("local-todos");
    expect(result.uses).toHaveLength(1);
    expect(result.uses[0]?.invocation).toBe("createMemo");
    expect(result.uses[0]?.ownerSlot).toContain("LocalBoard");
  });

  test("refuses dynamic and empty keys while permitting native shared keys", async () => {
    await expectKeyRefusal(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const dynamic = query(load, true ? "a" : "b");',
        ].join("\n"),
      ),
      "dynamic-key",
    );

    await expectKeyRefusal(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const empty = query(load, "");',
        ].join("\n"),
      ),
      "empty-key",
    );

    // A cast constant is a static key, as an uncast one: admitted, and checked for reserved text.
    const cast = await census(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'const KEY = "todos" as string;',
          "export const todos = query(load, KEY!);",
        ].join("\n"),
      ),
    );
    expect(cast.queries.map((query) => query.routerKey)).toEqual(["todos"]);
    await expectKeyRefusal(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'const KEY = "a~karst~b" as string;',
          "export const reserved = query(load, KEY);",
        ].join("\n"),
      ),
      "reserved-key",
    );

    // One source under one key is one query version; a second declaration of it refuses.
    await expectKeyRefusal(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const first = query(load, "todos");',
          'export const second = query(load, "todos");',
        ].join("\n"),
      ),
      "duplicate-query",
    );

    const distinctProducers = await census(
      queryModule(
        [
          'export async function loadA(): Promise<string> { "use server"; return "a"; }',
          'export async function loadB(): Promise<string> { "use server"; return "b"; }',
          'export const first = query(loadA, "todos");',
          'export const second = query(loadB, "todos");',
        ].join("\n"),
      ),
    );
    expect(distinctProducers.queries).toHaveLength(2);
    expect(
      new Set(distinctProducers.queries.map((query) => query.sourceServerReferenceId)).size,
    ).toBe(2);
  });

  test("keeps distinct client query caches and does not treat a shared key as authority", async () => {
    const distinct = await census(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const managed = query(load, "managed");',
          'export const client = query(async () => "client", "client");',
        ].join("\n"),
      ),
    );
    expect(distinct.queries).toHaveLength(1);
    expect(distinct.queries[0]?.routerKey).toBe("managed");

    const shared = await census(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const managed = query(load, "shared");',
          'export const client = query(async () => "client", "shared");',
        ].join("\n"),
      ),
    );
    expect(shared.queries).toHaveLength(1);

    const dynamicClient = await census(
      queryModule(
        [
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const managed = query(load, "managed");',
          'function chooseKey(): string { return Math.random() < 0.5 ? "a" : "b"; }',
          'export const client = query(async () => "client", chooseKey());',
        ].join("\n"),
      ),
    );
    expect(dynamicClient.queries).toHaveLength(1);
  });

  test("ignores non-server dynamic sources and unbound query calls", async () => {
    expect(
      await census(
        queryModule(
          [
            'export async function load(): Promise<string> { "use server"; return "ok"; }',
            "const cond = Math.random() < 0.5;",
            'export const chosen = query(cond ? load : load, "todos");',
          ].join("\n"),
        ),
      ),
    ).toEqual({ queries: [], sources: [], bindings: [], uses: [] });

    expect(
      await census(
        queryModule(
          [
            'export async function load(): Promise<string> { "use server"; return "ok"; }',
            'query(load, "todos");',
          ].join("\n"),
        ),
      ),
    ).toEqual({ queries: [], sources: [], bindings: [], uses: [] });
  });

  test("returns detached frozen records independent of source discovery order", async () => {
    const files: ProjectSource = [
      {
        path: "app/b.ts",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function loadB(): Promise<string> { "use server"; return "b"; }',
          'export const second = query(loadB, "second");',
          "",
        ].join("\n"),
      },
      {
        path: "app/a.ts",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function loadA(): Promise<string> { "use server"; return "a"; }',
          'export const first = query(loadA, "first");',
          "",
        ].join("\n"),
      },
    ];
    const left = await census(files);
    const right = await census([...files].reverse());
    expect(JSON.stringify(left)).toBe(JSON.stringify(right));
    expect(Object.isFrozen(left)).toBe(true);
    expect(Object.isFrozen(left.queries)).toBe(true);
    expect(Object.isFrozen(left.queries[0])).toBe(true);
    expect(Object.isFrozen(left.uses)).toBe(true);
    expect(() => {
      (left.queries as typeof left.queries & { push: (value: unknown) => void }).push({});
    }).toThrow();
  });
});

function liveRefreshFiles(
  body: string,
  imports?: {
    readonly query?: string;
    readonly live?: string;
    readonly extra?: readonly string[];
  },
): ProjectSource {
  return [
    {
      path: "app/data.ts",
      source: [
        imports?.query ?? 'import { query } from "@solidjs/router";',
        imports?.live ?? 'import { withLiveRefresh } from "karst/reactive-data";',
        ...(imports?.extra ?? []),
        body,
        "",
      ].join("\n"),
    },
  ];
}

/** The source key compiled client code names `reference`'s callable by. */
function callableKeyOf(reference: NativeServerReferenceRecord): string {
  return nativeCallableKeyOf({ callableId: reference.callableId, transport: reference.transport });
}

/** The query's source reference, read from the admitted reference projection. */
function querySourceReferenceOf(
  project: Awaited<ReturnType<typeof deriveProject>>,
  query: { readonly sourceServerReferenceId: string },
): NativeServerReferenceRecord {
  const found = project.nativeSolidDataCompileWitness!.serverReferences.find(
    (row) => row.serverReferenceId === query.sourceServerReferenceId,
  );
  if (found === undefined) throw new Error("query source reference is not admitted");
  return found;
}

/** The client modules one revision compile publishes, joined. */
async function compiledClient(
  files: ProjectSource,
  project: Awaited<ReturnType<typeof deriveProject>>,
  barrels?: NonNullable<EcosystemBundleBuilder["barrels"]>,
): Promise<string> {
  let client = "";
  const builder = await clientEcosystemBuilderFixture();
  await compileRevisionImage({
    project: await normalizeNativeProject(files),
    projectId: "project-inline-nested",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    clientEcosystemBuilder:
      barrels === undefined
        ? builder
        : Object.assign(
            (...args: Parameters<EcosystemBundleBuilder>) => builder(...args),
            builder,
            { barrels },
          ),
    ports: {
      publish: async (modules) => {
        client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
        return { imageId: asReleaseImageId(`b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
      },
    },
  });
  return client;
}

function tsxFiles(files: ProjectSource): ProjectSource {
  return files.map((file) => ({ ...file, path: file.path.replace(/\.ts$/u, ".tsx") }));
}

function loadTasksBody(declaration: string): string {
  return [
    'export async function loadTasks(): Promise<string> { "use server"; return "ok"; }',
    declaration,
  ].join("\n");
}

describe("canonical withLiveRefresh(query(...)) wrapper", () => {
  test("direct nesting derives exactly one managed native Router query", async () => {
    const files = liveRefreshFiles(
      loadTasksBody('export const getTasks = withLiveRefresh(query(loadTasks, "tasks"));'),
    );
    const project = await normalizeNativeProject(files);
    expect(viewOf(project).violations("app/data.ts")).toEqual([]);
    expect(
      project.files[0]!.nf.children.filter((node) => node.kind === "RouterServerQueryDecl"),
    ).toHaveLength(1);
    const decl = project.files[0]!.nf.children.find(
      (node) => node.kind === "RouterServerQueryDecl",
    );
    expect(decl).toBeDefined();
    expect(decl!.children[0]?.kind).toBe("Call");
    expect(decl!.atoms).toEqual(["getTasks", "live-refresh", "withLiveRefresh"]);
    expect(printTopLevelDecl(decl!, SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      'export const getTasks = withLiveRefresh(query(loadTasks, "tasks"));',
    );

    const result = await census(files);
    expect(result.queries).toHaveLength(1);
    expect(result.queries[0]?.exportName).toBe("getTasks");
    expect(result.queries[0]?.routerKey).toBe("tasks");
    expect(result.queries[0]?.modulePath).toBe("app/data.ts");
  });

  test("admits a component-scoped live query and its read, located by occurrence", async () => {
    const component = (declaration: string) =>
      tsxFiles(
        liveRefreshFiles(
          [
            'export async function loadTasks(term: string): Promise<string> { "use server"; return term; }',
            "export function Board() {",
            `  ${declaration}`,
            '  const rows = createMemo(() => tasks("a"));',
            "  return <p>{rows()}</p>;",
            "}",
          ].join("\n"),
          { extra: ['import { createMemo } from "solid-js";'] },
        ),
      );
    const result = await census(
      component('const tasks = withLiveRefresh(query(loadTasks, "Board i:1/"));'),
    );
    expect(result.queries).toEqual([
      expect.objectContaining({
        modulePath: "app/data.tsx",
        exportName: "tasks",
        routerKey: "Board i:1/",
        declarationOccurrencePath: "root.4.2.0",
      }),
    ]);
    const bindingId = "local:app%2Fdata.tsx:root.4.2.0:tasks";
    expect(result.bindings).toEqual([
      expect.objectContaining({ bindingId, queryId: result.queries[0]!.queryId }),
    ]);
    expect(result.uses).toEqual([
      expect.objectContaining({
        ownerSlot: "app/data.tsx#Board",
        bindingId,
        invocation: "createMemo",
        queryId: result.queries[0]!.queryId,
      }),
    ]);

    // An inline source is its own scope: its parameters and locals are not component locals.
    const inline = await census(
      component(
        'const tasks = withLiveRefresh(query(async (term: string): Promise<string> => { "use server"; const t = term; return t; }, "Board i:1/"));',
      ),
    );
    expect(inline.queries).toHaveLength(1);
    expect(inline.uses).toHaveLength(1);

    // The same declaration at module scope keeps its record and identity unchanged by the site.
    const moduleLevel = await census(
      tsxFiles(
        liveRefreshFiles(
          loadTasksBody('export const tasks = withLiveRefresh(query(loadTasks, "Board i:1/"));'),
        ),
      ),
    );
    expect(moduleLevel.queries[0]).not.toHaveProperty("declarationOccurrencePath");
    expect(moduleLevel.queries[0]!.queryId).not.toBe(result.queries[0]!.queryId);
  });

  test("refuses a component-scoped key or source that reads a component local", async () => {
    const component = (lines: readonly string[]) =>
      tsxFiles(
        liveRefreshFiles(
          [
            'export async function loadTasks(term: string): Promise<string> { "use server"; return term; }',
            "export function Board(props: { readonly key: string }) {",
            ...lines.map((line) => `  ${line}`),
            "  return <p>{String(tasks.key)}</p>;",
            "}",
          ].join("\n"),
        ),
      );
    await expectKeyRefusal(
      component([
        'const key = "Board i:1/";',
        "const tasks = withLiveRefresh(query(loadTasks, key));",
      ]),
      "dynamic-key",
    );
    await expectKeyRefusal(
      component(["const tasks = withLiveRefresh(query(loadTasks, props.key));"]),
      "dynamic-key",
    );
    await expectSourceRefusal(
      component([
        "const load = loadTasks;",
        'const tasks = withLiveRefresh(query(load, "Board i:1/"));',
      ]),
      "dynamic-source",
    );
  });

  test("refuses a component local that shadows the query source with a coded diagnostic", async () => {
    const files = tsxFiles(
      liveRefreshFiles(
        [
          'export async function loadTasks(term: string): Promise<string> { "use server"; return term; }',
          "export function Board() {",
          "  const loadTasks = async (term: string): Promise<string> => term;",
          '  const tasks = withLiveRefresh(query(loadTasks, "Board i:1/"));',
          "  return <p>{String(tasks.key)}</p>;",
          "}",
        ].join("\n"),
      ),
    );
    const read = files[0]!.source.indexOf('loadTasks, "Board');
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS }),
    ).rejects.toEqual(
      expect.objectContaining({
        code: NATIVE_ROUTER_QUERY_SOURCE_CODE,
        fault: "user",
        reason: "dynamic-source",
        params: {
          reason: "dynamic-source",
          path: "app/data.tsx",
          start: read,
          end: read + "loadTasks".length,
        },
        repair: expect.objectContaining({ id: "bind-admitted-query-callable" }),
      }),
    );
  });

  test("admits and compiles a component-scoped live query whose inline source reads find and currentUser", async () => {
    // The catalog template loader shape, holes already filled.
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { createMemo } from "solid-js";',
          'import { find } from "karst/db";',
          'import { currentUser } from "karst/auth";',
          "export function RecordList() {",
          "  const records = withLiveRefresh(query(async (search: string, filters: Readonly<Record<string, unknown>>) => {",
          '    "use server";',
          "    const keys = Object.keys(filters);",
          "    const user = currentUser();",
          '    return find({ collection: "task", where: { owner: { equals: user?.id ?? "" } }, limit: search.length + keys.length });',
          '  }, "RecordList i:k1/root/0;"));',
          '  const rows = createMemo(async () => await records("s", {}));',
          "  return <p>{String(rows())}</p>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    expect(project.nativeRouterQueries!.queries).toEqual([
      expect.objectContaining({
        exportName: "records",
        routerKey: "RecordList i:k1/root/0;",
        declarationOccurrencePath: "root.5.2.0",
      }),
    ]);
    expect(project.nativeRouterQueries!.uses).toEqual([
      expect.objectContaining({
        ownerSlot: "app/main.tsx#RecordList",
        invocation: "createMemo",
      }),
    ]);
    const client = await compiledClient(files, project);
    const source = querySourceReferenceOf(project, project.nativeRouterQueries!.queries[0]!);
    expect(client).toContain(callableKeyOf(source));
    expect(client).not.toContain(source.serverReferenceId);
    // The server body stays on the server.
    expect(client).not.toContain("search.length + keys.length");
    expect(client).not.toContain('"use server"');
    // A barrel on a name the module imports projects a copy of its file; the copy keeps its sites.
    expect(
      await compiledClient(
        files,
        project,
        new Map([["solid-js", new Map([["createMemo", ["solid-js", "createMemo"] as const]])]]),
      ),
    ).toBe(client);
  }, 120_000);

  test("gives two components' inline-source queries distinct keys, references and stubs", async () => {
    const component = (name: string, key: string) => [
      `export function ${name}() {`,
      `  const records = withLiveRefresh(query(async (term: string): Promise<string> => { "use server"; return "${name}-body:" + term; }, "${key}"));`,
      '  return <p>{String(records("a"))}</p>;',
      "}",
    ];
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          ...component("Left", "Left i:1/"),
          ...component("Right", "Right i:2/"),
          "export default function Page() { return <main>{Left()}{Right()}</main>; }",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const queries = [...project.nativeRouterQueries!.queries].sort((left, right) =>
      left.routerKey.localeCompare(right.routerKey),
    );
    expect(queries.map((row) => [row.routerKey, row.declarationOccurrencePath])).toEqual([
      ["Left i:1/", "root.2.2.0"],
      ["Right i:2/", "root.3.2.0"],
    ]);
    expect(new Set(queries.map((row) => row.sourceServerReferenceId)).size).toBe(2);
    expect(new Set(queries.map((row) => row.queryId)).size).toBe(2);
    const client = await compiledClient(files, project);
    expect(
      new Set(queries.map((row) => callableKeyOf(querySourceReferenceOf(project, row)))).size,
    ).toBe(2);
    for (const row of queries) {
      const source = querySourceReferenceOf(project, row);
      expect(client).toContain(callableKeyOf(source));
      expect(client).not.toContain(source.serverReferenceId);
    }
    expect(client).not.toContain("-body:");
  }, 120_000);

  test("refuses a component-scoped inline source that writes", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          "export function Board() {",
          '  const records = withLiveRefresh(query(async (): Promise<string> => { "use server"; drizzle.insert(probeRecord).values({ marker: "x" }); return "x"; }, "Board i:1/"));',
          "  return <p>{String(records())}</p>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    await expect(
      // `effectful` is an analysis refusal; off mode refuses the write at run time.
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS, effectsAnalysis: true }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      repair: { id: "bind-admitted-query-callable", params: { reason: "effectful" } },
    });
  });

  test("keeps a component-scoped queryId when an edit above the component moves it", async () => {
    const files = (prelude: readonly string[]) =>
      tsxFiles(
        liveRefreshFiles(
          [
            ...prelude,
            'export async function loadTasks(term: string): Promise<string> { "use server"; return term; }',
            "export function Board() {",
            '  const tasks = withLiveRefresh(query(loadTasks, "Board i:1/"));',
            "  return <p>{String(tasks.key)}</p>;",
            "}",
          ].join("\n"),
        ),
      );
    const before = await census(files([]));
    const after = await census(
      files(['import { createMemo } from "solid-js";', "void createMemo;"]),
    );
    expect(before.queries[0]!.declarationOccurrencePath).toBe("root.3.2.0");
    expect(after.queries[0]!.declarationOccurrencePath).toBe("root.5.2.0");
    expect(after.queries[0]!.queryId).toBe(before.queries[0]!.queryId);
  });

  test("refuses two declarations that share one source and Router key", async () => {
    const twin = 'withLiveRefresh(query(loadTasks, "tasks"))';
    // Module-level twins.
    await expectKeyRefusal(
      liveRefreshFiles(
        loadTasksBody(
          [`export const first = ${twin};`, `export const second = ${twin};`].join("\n"),
        ),
      ),
      "duplicate-query",
      {
        params: expect.objectContaining({ routerKey: "tasks", otherPath: "app/data.ts" }),
      },
    );
    // Two components of one module, each declaring the same query.
    await expectKeyRefusal(
      tsxFiles(
        liveRefreshFiles(
          loadTasksBody(
            [
              `export function A() { const rows = ${twin}; return <p>{String(rows.key)}</p>; }`,
              `export function B() { const rows = ${twin}; return <p>{String(rows.key)}</p>; }`,
            ].join("\n"),
          ),
        ),
      ),
      "duplicate-query",
      {
        params: expect.objectContaining({ routerKey: "tasks", otherPath: "app/data.tsx" }),
      },
    );
    // Distinct keys over one source are distinct queries.
    const distinct = await census(
      tsxFiles(
        liveRefreshFiles(
          loadTasksBody(
            [
              'export function A() { const rows = withLiveRefresh(query(loadTasks, "A")); return <p>{String(rows.key)}</p>; }',
              'export function B() { const rows = withLiveRefresh(query(loadTasks, "B")); return <p>{String(rows.key)}</p>; }',
            ].join("\n"),
          ),
        ),
      ),
    );
    expect(distinct.queries).toHaveLength(2);
  });

  test("optional options and parentheses still derive one inner query identity", async () => {
    const files = liveRefreshFiles(
      loadTasksBody(
        'export const getTasks = withLiveRefresh((query(loadTasks, "tasks")), { pollIntervalMs: 1_000 });',
      ),
    );
    const result = await census(files);
    expect(result.queries).toHaveLength(1);
    expect(result.queries[0]?.exportName).toBe("getTasks");
    expect(result.queries[0]?.routerKey).toBe("tasks");
    const project = await normalizeNativeProject(files);
    const declaration = project.files[0]!.nf.children.find(
      (node) => node.kind === "RouterServerQueryDecl",
    )!;
    // The two runtime fields precede the NF v5 instance metadata field.
    expect(declaration.children).toHaveLength(3);
    expect(printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      'export const getTasks = withLiveRefresh(query(loadTasks, "tasks"), { pollIntervalMs: 1000 });',
    );
    const printed = printProject(project);
    expect(printed[0]!.text).toContain('import { withLiveRefresh } from "karst/reactive-data";');
    const relowered = await normalizeNativeProject(
      printed.map(({ path, text }) => ({ path, source: text })),
    );
    expect(relowered.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(
      relowered.files[0]!.nf.children.find((node) => node.kind === "RouterServerQueryDecl")?.atoms,
    ).toEqual(["getTasks", "live-refresh", "withLiveRefresh"]);
  });

  test("refuses effectful or non-literal live-refresh options before they enter NF", async () => {
    for (const options of [
      "settings",
      "makeOptions()",
      "{ get pollIntervalMs() { throw new Error('effect'); } }",
      "{ ...settings }",
      "{ pollIntervalMs: 0 }",
      "{ pollIntervalMs: -1 }",
      "{ pollIntervalMs: 1000, extra: true }",
    ]) {
      const files = liveRefreshFiles(
        [
          "const settings = { pollIntervalMs: 1000 };",
          "function makeOptions() { return settings; }",
          loadTasksBody(
            `export const getTasks = withLiveRefresh(query(loadTasks, "tasks"), ${options});`,
          ),
        ].join("\n"),
      );
      await expect(normalizeNativeProject(files), options).rejects.toBeInstanceOf(NormalizeError);
    }
  });

  test("wire admission authenticates the wrapper's resolved package export", async () => {
    const project = await normalizeNativeProject(
      liveRefreshFiles(
        loadTasksBody(
          'export const getTasks = withLiveRefresh(query(loadTasks, "tasks"), { pollIntervalMs: 1000 });',
        ),
      ),
    );
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
    const hostile = wire.map((file) => ({
      ...file,
      imports: file.imports.map((binding) =>
        binding.imported === "withLiveRefresh"
          ? { ...binding, specifier: "malicious-live-query" }
          : binding,
      ),
    }));
    // The manifest is derived from the import nodes; a carried rebinding is refused (#133).
    await expect(admitWireProject(hostile, "wire")).rejects.toMatchObject({
      code: "KST_MALFORMED_WIRE_INPUT",
      fault: "user",
      detail: expect.stringContaining("carried import manifest diverges"),
    });
  });

  test("resolves aliased and re-exported wrapper and query imports", async () => {
    const aliased = liveRefreshFiles(
      loadTasksBody('export const getTasks = live(cached(loadTasks, "tasks"));'),
      {
        query: 'import { query as cached } from "@solidjs/router";',
        live: 'import { withLiveRefresh as live } from "karst/reactive-data";',
      },
    );
    const aliasedCensus = await census(aliased);
    expect(aliasedCensus.queries).toHaveLength(1);
    expect(aliasedCensus.queries[0]?.exportName).toBe("getTasks");
    expect(aliasedCensus.queries[0]?.routerKey).toBe("tasks");

    const reexported = [
      {
        path: "app/live.ts",
        source: [
          'import { withLiveRefresh } from "karst/reactive-data";',
          "export const live = withLiveRefresh;",
          "",
        ].join("\n"),
      },
      {
        path: "app/data.ts",
        source: [
          'import { query } from "@solidjs/router";',
          'import { live } from "./live";',
          'export async function loadTasks(): Promise<string> { "use server"; return "ok"; }',
          'export const getTasks = live(query(loadTasks, "tasks"));',
          "",
        ].join("\n"),
      },
    ];
    const reexportedCensus = await census(reexported);
    expect(reexportedCensus.queries).toHaveLength(1);
    expect(reexportedCensus.queries[0]?.exportName).toBe("getTasks");
    expect(reexportedCensus.queries[0]?.modulePath).toBe("app/data.ts");
  });

  test("does not recognize liveQuery or weaken factory-escape outside the exact wrapper", async () => {
    const liveQuerySource = [
      'import { query } from "@solidjs/router";',
      'export async function loadTasks(): Promise<string> { "use server"; return "ok"; }',
      "function liveQuery(source: typeof loadTasks, key: string) { return query(source, key); }",
      'export const getTasks = liveQuery(loadTasks, "tasks");',
      "",
    ].join("\n");
    expect(await census([{ path: "app/data.ts", source: liveQuerySource }])).toEqual({
      queries: [],
      sources: [],
      bindings: [],
      uses: [],
    });

    expect(
      await census(
        liveRefreshFiles(
          loadTasksBody(
            "function wrap(value: unknown) { return value; }\n" +
              'export const getTasks = wrap(query(loadTasks, "tasks"));',
          ),
        ),
      ),
    ).toEqual({ queries: [], sources: [], bindings: [], uses: [] });

    expect(
      await census(
        liveRefreshFiles(
          loadTasksBody(
            'export const getTasks = withLiveRefresh(query(loadTasks, "tasks"), { pollIntervalMs: 1_000 }, true);',
          ),
        ),
      ),
    ).toEqual({ queries: [], sources: [], bindings: [], uses: [] });

    await expectAuthorityRefusal(
      queryModule(
        [
          'import { withLiveRefresh } from "karst/reactive-data";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "function consume(value: unknown): void { void value; }",
          "consume(query);",
        ].join("\n"),
      ),
      "query-factory-escape",
    );
  });

  test("keeps exactly one QueryDecl when a wrapped query sits beside an ordinary query", async () => {
    const files = liveRefreshFiles(
      [
        'export async function loadTasks(): Promise<string> { "use server"; return "ok"; }',
        'export async function loadOther(): Promise<string> { "use server"; return "other"; }',
        'export const getTasks = withLiveRefresh(query(loadTasks, "tasks"));',
        'export const getOther = query(loadOther, "other");',
      ].join("\n"),
    );
    const result = await census(files);
    expect(result.queries.map((row) => row.exportName).sort()).toEqual(["getOther", "getTasks"]);
    expect(new Set(result.queries.map((row) => row.queryId)).size).toBe(2);
    expect(result.queries.map((row) => row.routerKey).sort()).toEqual(["other", "tasks"]);
  });
});

const EXACT_PINS = Object.freeze({ programId: "program-t3b", activationId: "activation-t3b" });

function normAt(root: NormNode, path: readonly number[]): NormNode | undefined {
  let node = root;
  for (const index of path) {
    const child = node.children[index];
    if (child === undefined) return undefined;
    node = child;
  }
  return node;
}

function viewOf(project: NormProject): NativeFactsViewV1 {
  return nativeFactsViewV1({
    files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
}

/** The census routing inputs of a project without a route directory. */
function noRouteDirectory(project: NormProject, view: NativeFactsViewV1) {
  return {
    routing: NO_ROUTE_DIRECTORY_V1,
    routes: nativeRouteProjectionV1({
      view,
      paths: project.files.map((file) => file.path),
      ...NO_ROUTE_DIRECTORY_V1,
    }),
  };
}

async function exactCensusInput(files: ProjectSource): Promise<DeriveNativeRouterQueryCensusInput> {
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const view = viewOf(project);
  const sourceAuthorities: DeriveNativeRouterQueryCensusInput["sourceAuthorities"][number][] = [];
  const serverReferences: NativeServerReferenceRecord[] = [];
  const serverOperations: ServerOperationArtifactRow[] = [];
  const seen = new Set<string>();
  for (const argument of project.files.flatMap((file) => view.argumentSites(file.path))) {
    if (argument.role !== "server-callable") continue;
    // The server function a server-callable argument names: a declaration (by key) or a site.
    const target = argument.target;
    let file: NormProject["files"][number] | undefined;
    let path: readonly number[] | undefined;
    if (target.kind === "site") {
      file = project.files.find((row) => row.path === target.path);
      path = target.occurrence;
    } else if (target.kind === "decl") {
      file = project.files.find((row) => row.path === target.key.modulePath);
      const index = file?.nf.children.findIndex((node) =>
        declarationLocalNames(node).includes(target.key.localName),
      );
      if (index !== undefined && index >= 0) path = [index, ...target.within];
    }
    if (file === undefined || path === undefined) continue;
    const key = path.join(".");
    const sourceFact = view
      .serverFunctions(file.path)
      .find((row) => row.occurrence.join(".") === key);
    if (sourceFact === undefined || seen.has(`${file.path}\0${key}`)) continue;
    seen.add(`${file.path}\0${key}`);
    const declaration = normAt(file.nf, path)!;
    const transport = reifyServerFunctionTransport(declaration)!;
    const callableId = `callable:${declaration.id}`;
    const callableVersion = `callable-version:${declaration.id}`;
    const serverReferenceId = `query-ref:${declaration.id}`;
    sourceAuthorities.push(
      Object.freeze({
        target: nativeTargetAtV1(file.path, file.nf, path),
        nfOccurrencePath: `root.${path.join(".")}`,
        serverReferenceId,
      }),
    );
    serverReferences.push(
      Object.freeze({
        serverReferenceId,
        transport: "query",
        callableId,
        declarationId: declaration.id,
        callableVersion,
        modulePath: file.path,
        exportName: sourceFact.name ?? "<inline>",
      }),
    );
    serverOperations.push(
      Object.freeze({
        declarationId: declaration.id,
        callableId,
        operationVersion: callableVersion,
        capabilityImports: Object.freeze([]),
        contract: Object.freeze({
          callableId,
          version: callableVersion,
          args: transport.args,
          result: transport.result,
          meaning: sourceFact.name ?? "inline-source",
          effects: Object.freeze({ direct: Object.freeze([]), transitive: Object.freeze([]) }),
          authorization: Object.freeze({
            requires: Object.freeze([]),
            narrowing: Object.freeze([]),
          }),
          execution: Object.freeze({
            vehicle: "interpreted-rpc-shell",
            meteringPolicy: "tenant-default",
          }),
          pins: EXACT_PINS,
        }),
        projection: Object.freeze({ kind: "server-function-ref", callableId }),
        invocations: Object.freeze([]),
      }),
    );
  }
  return Object.freeze({
    view,
    project,
    ...noRouteDirectory(project, view),
    serverReferences: Object.freeze(serverReferences),
    serverOperations: Object.freeze(serverOperations),
    sourceAuthorities: Object.freeze(sourceAuthorities),
    pins: EXACT_PINS,
    effectsAnalysis: true,
  });
}

function exactQueryFiles(read: string, withRoutePreload = false): ProjectSource {
  return [
    {
      path: "app/main.tsx",
      source: [
        `import { ${withRoutePreload ? "createRouter, " : ""}query } from "@solidjs/router";`,
        'import { createMemo, createProjection } from "solid-js";',
        'export async function loadTodos(): Promise<string> { "use server"; return "ok"; }',
        'export const todos = query(loadTodos, "todos-λ");',
        "export function App() {",
        `  ${read}`,
        "  return <div>{rows}</div>;",
        "}",
        ...(withRoutePreload
          ? [
              'const Router = createRouter({ routes: [{ path: "/", component: App, preload: () => todos() }] });',
              "export default function Main() { return <Router />; }",
            ]
          : []),
        "",
      ].join("\n"),
    },
  ];
}

describe("query census deep freezing", () => {
  /** `value` frozen all the way down, in place. */
  const deepFreeze = <T>(value: T): T => {
    if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
      for (const child of Object.values(value)) deepFreeze(child);
      Object.freeze(value);
    }
    return value;
  };

  test("a census built over deeply frozen contracts is recorded deeply frozen without a walk", async () => {
    const input = await exactCensusInput(exactQueryFiles("const rows = todos();"));
    for (const operation of input.serverOperations) deepFreeze(operation.contract);
    const census = await deriveNativeRouterQueryCensus(input);
    expect(census.uses).toHaveLength(1);
    const isFrozen = vi.spyOn(Object, "isFrozen");
    const frozen = deepFrozenV1(census);
    const walked = isFrozen.mock.calls.length;
    isFrozen.mockRestore();
    expect(frozen).toBe(true);
    expect(walked).toBe(0);
  });

  test("a census naming a mutable contract is not recorded, and the walk refuses it", async () => {
    const input = await exactCensusInput(exactQueryFiles("const rows = todos();"));
    const census = await deriveNativeRouterQueryCensus({
      ...input,
      serverOperations: Object.freeze(
        input.serverOperations.map((operation) =>
          Object.freeze({
            ...operation,
            contract: Object.freeze({
              ...operation.contract,
              args: structuredClone(operation.contract.args),
            }),
          }),
        ),
      ),
    });
    expect(census.uses).toHaveLength(1);
    expect(deepFrozenV1(census)).toBe(false);
  });

  test("under KARST_REUSE_ASSERT, recording a census with a mutable row throws", () => {
    expect(process.env["KARST_REUSE_ASSERT"]).toBe("assert");
    const census = Object.freeze({
      queries: Object.freeze([]),
      sources: Object.freeze([]),
      bindings: Object.freeze([
        Object.freeze({
          bindingId: "module:app/main.tsx#todos" as const,
          queryId: "query-1",
          references: ["use-1"],
        }),
      ]),
      uses: Object.freeze([]),
    });
    expect(() => deepFrozenCensusV1(census, [])).toThrow(/KARST_REUSE_ASSERT/);
    expect(deepFrozenV1(census)).toBe(false);
  });
});

describe("exact native Router query adapter", () => {
  test("derives the canonical withLiveRefresh(query(...)) form as one managed query", async () => {
    const derived = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { query } from "@solidjs/router";',
            'import { withLiveRefresh } from "karst/reactive-data";',
            'import { createMemo } from "solid-js";',
            'export async function loadTasks(): Promise<string> { "use server"; return "ok"; }',
            'export const getTasks = withLiveRefresh(query(loadTasks, "tasks"));',
            "export function App() {",
            "  const rows = createMemo(() => getTasks());",
            "  return <div>{rows()}</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: EXACT_PINS },
    );
    expect(derived.nativeRouterQueries?.queries).toHaveLength(1);
    expect(derived.nativeRouterQueries?.queries[0]?.exportName).toBe("getTasks");
    expect(derived.nativeRouterQueries?.queries[0]?.routerKey).toBe("tasks");
    expect(derived.nativeRouterQueries?.uses).toEqual([
      expect.objectContaining({ invocation: "createMemo" }),
    ]);
  });

  test("derives every admitted managed computation form through the production project", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo, createProjection, createOptimistic, createOptimisticStore } from "solid-js";',
          'export async function loadTodos(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(loadTodos, "todos");',
          "export function App() {",
          "  const memo = createMemo(() => todos());",
          "  const projection = createProjection(() => todos(), []);",
          "  const optimistic = createOptimistic(() => todos());",
          "  const store = createOptimisticStore(() => todos());",
          "  return <div>{memo()}{projection()}{optimistic()}{store()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    expect(derived.nativeRouterQueries?.uses.map((row) => row.invocation).sort()).toEqual([
      "createMemo",
      "createOptimistic",
      "createOptimisticStore",
      "createProjection",
    ]);
    const uses = derived.nativeRouterQueries!.uses;
    const query = derived.nativeRouterQueries!.queries[0]!;
    expect(new Set(uses.map((row) => row.ownerSlot)).size).toBe(1);
    expect(new Set(uses.map((row) => row.queryUseSiteId)).size).toBe(4);
    expect(
      uses.every(
        (row) =>
          row.queryId === query.queryId &&
          row.sourceServerReferenceId === query.sourceServerReferenceId,
      ),
    ).toBe(true);
  });

  test("carries an exact query value through a production managed computation", async () => {
    const derived = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { query } from "@solidjs/router";',
            'import { createProjection } from "solid-js";',
            'export async function loadTodos(): Promise<string> { "use server"; return "ok"; }',
            'export const todos = query(loadTodos, "todos");',
            "export function App() {",
            "  const rows = createProjection(todos, []);",
            "  return <div>{rows()}</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: EXACT_PINS },
    );
    expect(derived.nativeRouterQueries?.uses).toEqual([
      expect.objectContaining({ invocation: "createProjection" }),
    ]);
  });

  test("admits an unexported module query and never treats lookalikes as managed", async () => {
    const privateQuery = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { query } from "@solidjs/router";',
            'import { createMemo } from "solid-js";',
            'export async function loadTodos(): Promise<string> { "use server"; return "ok"; }',
            'const todos = query(loadTodos, "todos");',
            "export function App() {",
            "  const rows = createMemo(() => todos());",
            "  return <div>{rows()}</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: EXACT_PINS },
    );
    expect(privateQuery.nativeRouterQueries?.queries).toEqual([
      expect.objectContaining({ exportName: "todos", routerKey: "todos" }),
    ]);
    expect(privateQuery.nativeRouterQueries?.uses).toEqual([
      expect.objectContaining({ bindingId: "module:app/main.tsx#todos" }),
    ]);

    const lookalike = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { createMemo } from "solid-js";',
            "const todos = () => 'ordinary';",
            "export function App() {",
            "  const rows = createMemo(() => todos());",
            "  return <div>{rows()}</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: EXACT_PINS },
    );
    expect(lookalike.nativeRouterQueries).toEqual({
      queries: [],
      sources: [],
      bindings: [],
      uses: [],
    });
  });

  test("joins an awaited exported query source while refusing client and substituted reference authority", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { task } from "karst/db/schema";',
          'const taskCollection = collection("task", { title: { type: "text", required: true } });',
          'export async function loadTodos(id: string): Promise<string> { "use server"; await drizzle.select({ title: task.title }).from(task); return id; }',
          'export const todos = query(loadTodos, "todos");',
          'export function clientHelper(): string { return "client"; }',
          'export function App() { return <div>{todos("first")}</div>; }',
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    const references = derived.nativeRouterQueryReferences!;
    expect(derived.nativeRouterQueries?.queries).toHaveLength(1);
    expect(references.serverReferences).toEqual([
      expect.objectContaining({ transport: "query", exportName: "loadTodos" }),
    ]);

    const project = await normalizeNativeProject(files);
    const module = project.files[0]!.nf;
    const source = module.children.find((node) => node.atoms[0] === "loadTodos")!;
    const clientIndex = module.children.findIndex((node) => node.atoms[0] === "clientHelper");
    expect(source.kind).toBe("FuncDecl");
    expect(clientIndex).toBeGreaterThanOrEqual(0);
    const input: DeriveNativeRouterQueryCensusInput = {
      view: viewOf(project),
      project,
      effectsAnalysis: true,
      ...noRouteDirectory(project, viewOf(project)),
      serverReferences: references.serverReferences,
      serverOperations: derived.serverOperations!,
      sourceAuthorities: references.sourceAuthorities,
      pins: EXACT_PINS,
    };
    await expect(
      deriveNativeRouterQueryCensus({
        ...input,
        sourceAuthorities: Object.freeze([
          {
            ...input.sourceAuthorities[0]!,
            nfOccurrencePath: `root.${clientIndex}`,
          },
        ]),
      }),
    ).rejects.toMatchObject({
      code: NATIVE_ROUTER_QUERY_SOURCE_CODE,
      reason: "lost-reference",
    });
    await expect(
      deriveNativeRouterQueryCensus({
        ...input,
        sourceAuthorities: Object.freeze([
          {
            ...input.sourceAuthorities[0]!,
            serverReferenceId: "query-ref:substituted",
          },
        ]),
      }),
    ).rejects.toMatchObject({
      code: NATIVE_ROUTER_QUERY_SOURCE_CODE,
      reason: "lost-reference",
    });
  });

  test.each([
    ["named", exactQueryFiles("const rows = todos();", true)],
    [
      "inline",
      [
        {
          path: "app/main.tsx",
          source: [
            'import { query } from "@solidjs/router";',
            'import { createProjection } from "solid-js";',
            'export const todos = query(async (): Promise<string> => { "use server"; return "ok"; }, "inline-λ");',
            "export function App() {",
            "  const rows = createProjection(() => todos(), []);",
            "  return <div>{rows()}</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ] as ProjectSource,
    ],
  ])(
    "runs production source facts → query callable → query-ref → census → Babel for %s source",
    async (_kind, files) => {
      // Analysis on: the contract carries the analysis' (empty) effects.
      const derived = await deriveProject(files, {
        routing: undefined,
        artifactPins: EXACT_PINS,
        effectsAnalysis: true,
      });
      const compileWitness = derived.nativeSolidDataCompileWitness!;
      const references = derived.nativeRouterQueryReferences!;
      const normalized = await normalizeNativeProject(files);
      expect(derived.nativeServerReferences?.references).toEqual([]);
      expect(derived.serverOperations).toHaveLength(1);
      expect(derived.nativeRouterQueryCallables).toHaveLength(1);
      expect(references.serverReferences).toHaveLength(1);
      expect(references.sourceAuthorities).toHaveLength(1);
      const operation = derived.nativeRouterQueryCallables![0]!;
      const reference = references.serverReferences[0]!;
      expect(derived.serverOperations).toEqual([operation]);
      expect(reference).toMatchObject({
        transport: "query",
        callableId: operation.callableId,
        callableVersion: operation.operationVersion,
        declarationId: operation.declarationId,
        exportName:
          _kind === "named" ? "loadTodos" : nativeDirectiveBindingName(operation.callableId),
      });
      expect(operation.contract).toMatchObject({
        callableId: reference.callableId,
        version: reference.callableVersion,
        effects: { direct: [], transitive: [] },
      });
      expect("pins" in (operation.contract as object)).toBe(false);
      expect(references.sourceAuthorities[0]!.serverReferenceId).toBe(reference.serverReferenceId);
      if (_kind === "inline") {
        expect(operation.callableId).toMatch(/^b3:/u);
        expect(reference.exportName).not.toBe(derived.nativeRouterQueries!.queries[0]!.exportName);
        // Statements 0 and 1 are the module's import statements.
        expect(references.sourceAuthorities[0]!.nfOccurrencePath).toBe("root.2.0.2");
      }
      const imageId = asReleaseImageId(
        `b3:${_kind === "named" ? "1" : "2"}${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`,
      );
      let cold = "";
      const manifest = await compileRevisionImage({
        project: normalized,
        ...(_kind === "named"
          ? {
              authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(normalized, {
                sessionId: "s",
                walEpoch: "e",
                seq: 0,
                projectId: `npr2_b3:${"a".repeat(32)}`,
              }),
            }
          : {}),
        projectId: `project-${_kind}`,
        admittedServerReferences: derived.nativeServerReferences,
        nativeSolidDataProjection: compileWitness,
        nativeRouterActions: derived.nativeRouterActions,
        clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
        ports: {
          publish: async (modules) => {
            cold = new TextDecoder().decode(
              modules.find((module) =>
                new TextDecoder().decode(module.bytes).includes("_$bindManagedQueryReads"),
              )!.bytes,
            );
            return { imageId };
          },
        },
      });
      expect(manifest.imageId).toBe(imageId);
      expect(cold).toContain("client._$bindManagedQueryReads");
      expect(cold).toContain(callableKeyOf(reference));
      expect(cold).not.toContain(reference.serverReferenceId);
      if (_kind === "named") expect(cold).not.toContain("function loadTodos");
      else expect(cold).not.toContain("query(async");
      const opened: unknown[][] = [];
      const publicCalls: unknown[][] = [];
      const definitions = new Map<string, unknown>();
      const moduleScopes = new Map<string, unknown>();
      const client = {
        _$at: (target: unknown) => target,
        _$define: (slot: string, body: unknown) => definitions.set(slot, body),
        _$ref: (slot: string) => {
          const body = definitions.get(slot);
          if (!slot.endsWith("#<module-scope>")) return body;
          return () => () => {
            if (!moduleScopes.has(slot)) {
              if (typeof body !== "function") throw new Error("module scope body is absent");
              moduleScopes.set(slot, body());
            }
            return moduleScopes.get(slot);
          };
        },
        _$sites: () => undefined,
        // The named source's authored-site roster tracks each declaration's sites.
        _$track: () => ({ d: (body: unknown) => body, e: () => undefined }),
        _$import: () => Promise.reject(new Error("unused")),
        _$namespace: () => undefined,
        // The stub Router is no real Router: it keeps the generated Router unwrapped.
        _$notFound: (router: unknown) => router,
        _$bindAdmittedServerOperation: () => () => Promise.resolve("server"),
        _$bindManagedQueryReads: (plans: readonly unknown[]) => {
          if (plans.length !== 1) throw new Error("managed query plan mismatch");
          return plans.map(() => () => (...args: unknown[]) => {
            opened.push(args);
            return "runtime-ready";
          });
        },
        _$bindNativeRouterQuery: () => (publicQuery: unknown) => {
          if (typeof publicQuery !== "function")
            throw new Error("public Router query is not callable");
          return (...args: unknown[]) => {
            publicCalls.push(args);
            return Promise.resolve("preload-ready");
          };
        },
        projectNamespace: () => undefined,
        dispose: () => undefined,
      };
      const stub = [
        `// ${_kind} source`,
        "export let queryCreations = 0;",
        "export const query = (source) => { queryCreations += 1; return (...args) => source(...args); };",
        "export const _$createGeneratedSolidServerReference = (_id, _transport, invoke) => (...args) => invoke(...args);",
        "export const _$createTransportQuery = (factory, source, name) => factory(source, name);",
        "export const defineRoutes = (routes) => routes;",
        // The Router records its routes; the named source's entry renders it through `createComponent`.
        "export let routerRoutes;",
        "export const createRouter = ({ routes }) => (props) => { routerRoutes = routes; return routes[0].component(props); };",
        "export const createComponent = (Component, props) => Component(props);",
        // The generated router config passes these to the shell's leave hook, which turns a Router navigation into a document navigation while the bootstrap is not accepted.
        "export const browserHistory = {};",
        "export const createBeforeLeave = () => ({});",
        "export const intentPreload = () => ({});",
        // The not-found wrapper's Router hooks, which the client's `_$notFound` receives.
        "export const useLocation = () => ({});",
        "export const useRouteMatches = () => () => [];",
        "export const createMemo = (fn) => fn;",
        // The generated Router's navigate listener (APPLICATION_NAVIGATE_EVENT) is removed on cleanup.
        "export const onCleanup = () => undefined;",
        "export const createProjection = (fn) => { const value = fn(); return () => value; };",
        "export const getNextElement = () => ({});",
        "export const insert = () => undefined;",
        "export const scope = (fn) => { fn.$s = true; return fn; };",
        "export const template = () => () => ({});",
      ].join("\n");
      const stubUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(stub)}`;
      const evaluatedCode = cold.replace(
        /from\s+(["'])[^"']+\1/gu,
        `from ${JSON.stringify(stubUrl)}`,
      );
      const evaluated = (await import(
        `data:text/javascript;charset=utf-8,${encodeURIComponent(evaluatedCode)}`
      )) as {
        default(injected: typeof client): void;
      };
      const queryStub = (await import(stubUrl)) as {
        readonly queryCreations: number;
        readonly routerRoutes?: Array<{ preload?: () => unknown }>;
      };
      expect(queryStub.queryCreations).toBe(0);
      evaluated.default(client);
      expect(queryStub.queryCreations).toBe(0);
      expect(moduleScopes.size).toBe(0);
      const component = definitions.get(manifest.entry);
      if (typeof component !== "function")
        throw new Error("evaluated module did not register entry");
      component({});
      expect(queryStub.queryCreations).toBe(1);
      if (_kind === "named") {
        const preload = queryStub.routerRoutes?.[0]?.preload;
        if (typeof preload !== "function")
          throw new Error("evaluated Router did not expose preload");
        await expect(preload()).resolves.toBe("preload-ready");
        expect(publicCalls).toEqual([[]]);
        expect(queryStub.queryCreations).toBe(1);
      }
      expect(opened).toEqual([[]]);
      const scopeSlot = "app/main.tsx#<module-scope>";
      const scopeBody = definitions.get(scopeSlot);
      if (typeof scopeBody !== "function") throw new Error("module scope body is absent");
      const publicQueryOf = (record: unknown): unknown => {
        if (record === null || typeof record !== "object")
          throw new Error("module scope record is absent");
        const values = Object.values(record);
        if (values.length !== 1 || typeof values[0] !== "function") {
          throw new Error("module scope has no single public query");
        }
        return values[0];
      };
      const installedQuery = publicQueryOf(moduleScopes.get(scopeSlot));
      expect(publicQueryOf(scopeBody())).toBe(installedQuery);
      expect(publicQueryOf(scopeBody())).toBe(installedQuery);
      expect(queryStub.queryCreations).toBe(1);
    },
    120_000,
  );

  test("compiles an admitted exported query with a complete empty read roster", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export async function loadTodos(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(loadTodos, "todos");',
          "export function App() { return <div>no query read</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    const projection = derived.nativeSolidDataCompileWitness!;
    expect(projection.census.queries).toHaveLength(1);
    expect(projection.census.bindings).toEqual([
      {
        bindingId: "module:app/main.tsx#todos",
        queryId: projection.census.queries[0]!.queryId,
        references: [],
      },
    ]);
    expect(projection.census.uses).toEqual([]);

    const normalized = await normalizeNativeProject(files);
    const published: string[] = [];
    const manifest = await compileRevisionImage({
      project: normalized,
      projectId: "project-zero-query-reads",
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: projection,
      nativeRouterActions: derived.nativeRouterActions,
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      ports: {
        publish: async (modules) => {
          published.push(...modules.map((module) => new TextDecoder().decode(module.bytes)));
          return {
            imageId: asReleaseImageId(`b3:5${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`),
          };
        },
      },
    });

    expect(manifest.entry).toBe("project-zero-query-reads#native-router-root");
    const root = published.find((code) =>
      code.includes('_$define("project-zero-query-reads#native-router-root"'),
    );
    const component = published.find((code) => code.includes('_$define("app/main.tsx#App"'));
    expect(root).toBeDefined();
    expect(component).toBeDefined();
    expect(component).not.toContain("_$bindManagedQueryReads");
    expect(component).not.toContain("query(loadTodos");
  }, 120_000);

  test("refuses a cross-project query roster substituted at the compile boundary", async () => {
    const leftFiles = exactQueryFiles('const rows = todos("left");');
    const rightFiles = exactQueryFiles('const rows = todos("right");');
    const [left, right, normalized] = await Promise.all([
      deriveProject(leftFiles, { routing: undefined, artifactPins: EXACT_PINS }),
      deriveProject(rightFiles, { routing: undefined, artifactPins: EXACT_PINS }),
      normalizeNativeProject(leftFiles),
    ]);
    const leftWitness = left.nativeSolidDataCompileWitness!;
    const rightWitness = right.nativeSolidDataCompileWitness!;
    const substituted = {
      ...leftWitness,
      serverReferences: rightWitness.serverReferences,
      serverOperations: rightWitness.serverOperations,
      sourceAuthorities: rightWitness.sourceAuthorities,
      census: rightWitness.census,
    } as typeof leftWitness;

    await expect(
      compileRevisionImage({
        project: normalized,
        projectId: "project-cross-roster",
        admittedServerReferences: left.nativeServerReferences,
        nativeSolidDataProjection: substituted,
        nativeRouterActions: left.nativeRouterActions,
        ports: {
          publish: async () => ({
            imageId: asReleaseImageId(`b3:3${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`),
          }),
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      fault: "system",
      params: { reason: "malformed-admission" },
    });
  }, 120_000);

  test("refuses Router import substitution at the compile boundary", async () => {
    const files = exactQueryFiles('const rows = todos("left");');
    const derived = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    const compileProject: NormProject = {
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports.map((binding) =>
          binding.specifier === "@solidjs/router"
            ? { ...binding, specifier: "hostile-package" }
            : binding,
        ),
      })),
      autofixCount: derived.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
    };
    await expect(
      compileRevisionImage({
        project: compileProject,
        projectId: "project-import-substitution",
        admittedServerReferences: derived.nativeServerReferences,
        nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
        nativeRouterActions: derived.nativeRouterActions,
        ports: {
          publish: async () => ({
            imageId: asReleaseImageId(`b3:4${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`),
          }),
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      params: { reason: "identity-mismatch" },
    });
  }, 120_000);

  test("mints one action authority while preserving the shared query callable/version", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { action, query } from "@solidjs/router";',
          'export async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const todos = query(load, "todos");',
          "export const invoke = action(load);",
          "export function App() { const rows = todos(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    expect(derived.serverOperations).toHaveLength(1);
    expect(derived.nativeRouterQueryCallables).toHaveLength(1);
    expect(derived.nativeServerReferences?.references).toHaveLength(1);
    expect(derived.nativeRouterQueryReferences?.serverReferences).toHaveLength(1);
    const queryCallable = derived.nativeRouterQueryCallables![0]!;
    const queryRef = derived.nativeRouterQueryReferences!.serverReferences[0]!;
    const operation = derived.serverOperations![0]!;
    const actionRef = derived.nativeServerReferences!.references[0]!;
    expect(queryRef.transport).toBe("query");
    expect([queryRef.callableId, queryRef.callableVersion]).toEqual([
      queryCallable.callableId,
      queryCallable.operationVersion,
    ]);
    expect([actionRef.callableId, actionRef.callableVersion]).toEqual([
      operation.callableId,
      operation.operationVersion,
    ]);
    expect(operation.callableId).toBe(queryCallable.callableId);
  });

  test("refuses an inline write-shaped query before minting query authority", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'export async function mutate() { "use server"; return drizzle.insert(probeRecord).values({ marker: "x" }); }',
          'export const probeRecords = query(async (): Promise<string> => { "use server"; mutate(); return "x"; }, "probe");',
          "export function App() { const rows = probeRecords(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS, effectsAnalysis: true }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      repair: {
        id: "bind-admitted-query-callable",
        params: { reason: "effectful" },
      },
    });
  });

  test("with effects analysis off, publishes a query that writes", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'export async function mutate() { "use server"; return drizzle.insert(probeRecord).values({ marker: "x" }); }',
          'export const probeRecords = query(async (): Promise<string> => { "use server"; mutate(); return "x"; }, "probe");',
          "export function App() { const rows = probeRecords(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(files, {
      routing: undefined,
      artifactPins: EXACT_PINS,
      effectsAnalysis: false,
    });
    expect(project.nativeRouterQueries!.queries.map((row) => row.routerKey)).toEqual(["probe"]);
    const carrier = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis: false },
      project,
      tenantId: "tenant-effects-off-query",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        serverOperations: project.serverOperations,
      },
    });
    expect(artifact.effectsAnalysis).toBe(false);
  });

  test("admits a direct inline read-only DB query", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'export const probeRecords = query(async (): Promise<string> => { "use server"; drizzle.select().from(probeRecord); return "ok"; }, "probe");',
          "export function App() { const rows = probeRecords(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS });
    expect(derived.nativeRouterQueries?.queries).toHaveLength(1);
  });

  test("refuses a direct inline DB mutation with the managed-source diagnostic", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'export const probeRecords = query(async (): Promise<string> => { "use server"; drizzle.insert(probeRecord).values({ marker: "x" }); return "x"; }, "probe");',
          "export function App() { const rows = probeRecords(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS, effectsAnalysis: true }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      repair: { id: "bind-admitted-query-callable", params: { reason: "effectful" } },
    });
  });

  test("classifies duplicate private named query roots by exact file", async () => {
    const files: ProjectSource = [
      {
        path: "app/a.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'async function load(): Promise<string> { "use server"; drizzle.insert(probeRecord).values({ marker: "x" }); return "x"; }',
          'export const qa = query(load, "qa");',
          "",
        ].join("\n"),
      },
      {
        path: "app/b.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'async function load(): Promise<string> { "use server"; return "ok"; }',
          'export const qb = query(load, "qb");',
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { qa } from "./a";',
          'import { qb } from "./b";',
          "export function App() { return <div>{qa()}{qb()}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS, effectsAnalysis: true }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      repair: {
        params: { reason: "effectful", path: "app/a.tsx", start: expect.any(Number) },
      },
    });
  });

  test("refuses renamed exports of duplicate private inline query names", async () => {
    const files: ProjectSource = [
      {
        path: "app/a.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'const local = query(async (): Promise<string> => { "use server"; drizzle.insert(probeRecord).values({ marker: "x" }); return "x"; }, "qa");',
          "export { local as qa };",
          "",
        ].join("\n"),
      },
      {
        path: "app/b.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'const local = query(async (): Promise<string> => { "use server"; return "ok"; }, "qb");',
          "export { local as qb };",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { qa } from "./a";',
          'import { qb } from "./b";',
          "export function App() { return <div>{qa()}{qb()}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    // Renamed exports stay outside the flat named-export surface.
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS }),
    ).rejects.toMatchObject({
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    });
  });

  test("refuses a named write-shaped query with the managed-source diagnostic", async () => {
    const files: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { collection, drizzle } from "karst/db";',
          'import { proberecord as probeRecord } from "karst/db/schema";',
          'const probeRecordCollection = collection("proberecord", { marker: { type: "text", required: true } });',
          'export async function mutate(): Promise<string> { "use server"; drizzle.insert(probeRecord).values({ marker: "x" }); return "x"; }',
          'export const probeRecords = query(mutate, "probe");',
          "export function App() { const rows = probeRecords(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS, effectsAnalysis: true }),
    ).rejects.toMatchObject({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      fault: "user",
      repair: {
        id: "bind-admitted-query-callable",
        params: {
          reason: "effectful",
          path: "app/main.tsx",
          start: expect.any(Number),
          end: expect.any(Number),
        },
      },
    });
  });

  test("refuses an evaluated server-module query source with the server-operation diagnostic", async () => {
    // The export has no function type contract: KST_SERVER_FUNCTION_INVALID names the transport, not a query-source reason.
    const files: ProjectSource = [
      { path: "app/load.ts", source: '"use server";\nexport const load = async () => "ok";\n' },
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { load } from "./load";',
          'export const todos = query(load, "todos");',
          "export function App() { return <div>{todos()}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    await expect(
      deriveProject(files, { routing: undefined, artifactPins: EXACT_PINS }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        id: "fix-server-operation",
        params: {
          reason: "an evaluated module export requires an explicit supported function type",
          declaration: "load",
        },
      },
    });
  });

  test("carries source/NF/printer/query/binding/owner/invocation identity into the client transform", async () => {
    const input = await exactCensusInput(exactQueryFiles("const rows = todos();"));
    const census = await deriveNativeRouterQueryCensus(input);
    expect(census.queries).toHaveLength(1);
    expect(census.queries[0]).toMatchObject({ routerKey: "todos-λ", exportName: "todos" });
    expect(census.uses).toHaveLength(1);
    expect(census.uses[0]).toMatchObject({
      ownerSlot: "app/main.tsx#App",
      bindingId: "module:app/main.tsx#todos",
      invocation: "direct",
      sourceServerReferenceId: census.queries[0]!.sourceServerReferenceId,
      sourceUse: {
        path: "app/main.tsx",
        role: "call",
        occurrencePath: expect.stringMatching(/^root\./u),
      },
      printed: { role: "call" },
    });
    const component = input.project.files[0]!.nf.children.find(
      (node) => node.kind === "ComponentDecl",
    )!;
    const printed = printTopLevelDeclWithSites(
      component,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const plans = planManagedQueryReads(census).plans;
    const transformed = transformDeclaration({
      def: "app/main.tsx#App",
      source: printed.text,
      nfIdOf: printed.nfIdRecordAt,
      slotIds: new Set(["app/main.tsx#App"]),
      moduleBound: new Set(["todos"]),
      managedQueryReads: plans,
    });
    expect(transformed.code).toContain("_$managedQueryFactories");
    expect(transformed.code).toContain(census.uses[0]!.queryUseSiteId);
    expect(transformed.code).not.toMatch(/todos\(\)/u);
  });

  test("refuses a planted server-reference source/reference mismatch", async () => {
    const input = await exactCensusInput(exactQueryFiles("const rows = todos();"));
    const planted = {
      ...input,
      sourceAuthorities: Object.freeze([
        { ...input.sourceAuthorities[0]!, serverReferenceId: "wrong-ref" },
      ]),
    };
    await expect(deriveNativeRouterQueryCensus(planted)).rejects.toMatchObject({
      code: NATIVE_ROUTER_QUERY_SOURCE_CODE,
      reason: "lost-reference",
    });
  });

  test("refuses a planted write-shaped operation contract", async () => {
    const input = await exactCensusInput(exactQueryFiles("const rows = todos();"));
    const operation = input.serverOperations[0]!;
    const planted = {
      ...input,
      serverOperations: Object.freeze([
        {
          ...operation,
          contract: {
            ...operation.contract,
            effects: { ...operation.contract.effects, direct: Object.freeze(["writes database"]) },
          },
        },
      ]),
    };
    await expect(deriveNativeRouterQueryCensus(planted)).rejects.toMatchObject({
      code: NATIVE_ROUTER_QUERY_SOURCE_CODE,
      reason: "effectful",
    });
  });

  test("commits Router-key invalidation into the shared version tuple", async () => {
    const firstFiles = exactQueryFiles("const rows = todos();");
    const secondFiles = firstFiles.map((file) => ({
      ...file,
      source: file.source.replace("todos-λ", "todos-μ"),
    }));
    const first = await deriveNativeRouterQueryCensus(await exactCensusInput(firstFiles));
    const second = await deriveNativeRouterQueryCensus(await exactCensusInput(secondFiles));
    expect(first.queries[0]!.queryVersion).not.toBe(second.queries[0]!.queryVersion);
  });

  test("leaves ordinary unmanaged reactive forms out of the managed roster", async () => {
    const files = exactQueryFiles('const rows = createMemo(() => "ordinary");');
    const census = await deriveNativeRouterQueryCensus(await exactCensusInput(files));
    expect(census.queries).toHaveLength(1);
    expect(census.uses).toEqual([]);
  });

  test("refuses a second declaration of one source under one Router cache key", async () => {
    const file = exactQueryFiles("const rows = todos();")[0]!;
    const source = file.source.replace(
      'export const todos = query(loadTodos, "todos-λ");',
      'export const todos = query(loadTodos, "todos-λ");\nexport const other = query(loadTodos, "todos-λ");',
    );
    const first = source.indexOf("query(loadTodos");
    await expect(
      deriveNativeRouterQueryCensus(await exactCensusInput([{ ...file, source }])),
    ).rejects.toEqual(
      expect.objectContaining({
        code: NATIVE_ROUTER_QUERY_KEY_CODE,
        reason: "duplicate-query",
        params: expect.objectContaining({
          reason: "duplicate-query",
          path: file.path,
          start: source.indexOf("query(loadTodos", first + 1),
          routerKey: "todos-λ",
          otherPath: file.path,
          otherStart: first,
        }),
      }),
    );
  });
});

const PINS = { programId: "program:todo", activationId: "activation:1" } as const;

const EMITTED_IDENTIFIER = String.raw`(?<![\w$])[A-Za-z_$][\w$]*\$[0-9a-f]{32}(?![\w$])`;

/** Emitted `name$<hash>` identifiers that no declaration or import in the client output binds. */
function unboundEmittedNames(client: string): string[] {
  const declared = new Set<string>();
  for (const match of client.matchAll(
    new RegExp(String.raw`\b(?:var|let|const|function|class)\s+(${EMITTED_IDENTIFIER})`, "g"),
  )) {
    declared.add(match[1]!);
  }
  for (const match of client.matchAll(/import\s*\{([^}]*)\}/g)) {
    for (const name of match[1]!.match(new RegExp(EMITTED_IDENTIFIER, "g")) ?? [])
      declared.add(name);
  }
  return [...new Set(client.match(new RegExp(EMITTED_IDENTIFIER, "g")) ?? [])].filter(
    (name) => !declared.has(name),
  );
}

/** The emitted client modules of `sources`, joined, and the application module among them. */
async function emittedClient(sources: ProjectSource) {
  const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
  let client = "";
  let app = "";
  await compileRevisionImage({
    project: await normalizeNativeProject(sources),
    projectId: "project-emitted-client",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
    ports: {
      publish: async (modules) => {
        const texts = modules.map((module) => new TextDecoder().decode(module.bytes));
        client = texts.join("\n");
        app = texts.find((text) => text.includes("function _$registerClientModule(")) ?? "";
        return { imageId: asReleaseImageId(`b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
      },
    },
  });
  return { project, client, app };
}

describe("native server-reference derivation", () => {
  test("retains source root through contract, reference, emitted closure, and host registration", async () => {
    const sources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'export async function save(value: string): Promise<string> { "use server"; return value; }',
          'export function App() { void save("x"); return <div>ok</div>; }',
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    const plan = planNativeServerReferences(nativeFactsViewV1(project), project);
    expect(plan.roots.invocation).toHaveLength(1);
    expect(plan.roots.query).toEqual([]);

    const operation = project.serverOperations![0]!;
    const admittedContract = validateCallableContract(operation.contract);
    expect(admittedContract.ok).toBe(true);
    const reference = project.nativeServerReferences!.references[0]!;
    expect(reference).toMatchObject({
      declarationId: operation.declarationId,
      callableId: operation.callableId,
      callableVersion: operation.operationVersion,
    });
    expect(project.nativeServerReferences!.occurrences).toEqual([
      {
        declarationId: operation.declarationId,
        ownerId: reference.serverReferenceId,
        occurrence: operation.declarationId,
        callableId: operation.callableId,
        operationVersion: operation.operationVersion,
      },
    ]);

    const clientProject = {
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
      routing: undefined,
      project: clientProject,
      projectId: "todo",
      admittedServerReferences: project.nativeServerReferences,
    });
    const code = new TextDecoder().decode(
      (await emitRevision(input, await clientEcosystemBuilderFixture())).cold.bytes,
    );
    expect(code).toContain(JSON.stringify({ callableKey: callableKeyOf(reference) }));
    expect(code).not.toContain(reference.serverReferenceId);
    expect(code).not.toContain("serverReferenceId");
    expect(code).not.toContain("callableId");

    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant:vertical",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        imports: project.files[0]!.imports,
        modulePath: project.files[0]!.path,
        serverOperations: project.serverOperations,
      },
    });
    expect(artifact.serverOperations).toHaveLength(1);
    expect(
      admitPreviewArtifact(artifact).filter(
        (failure) => failure.code === "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
      ),
    ).toEqual([]);
  }, 60_000);

  test("projects a named function-body directive onto an operation reference", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/todos.server.ts",
          source: [
            "export async function saveTodo(id: string): Promise<string> {",
            '  "use server";',
            "  return id;",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "app/main.tsx",
          source: [
            'import { saveTodo } from "./todos.server";',
            "export function App(props: {}) {",
            '  void saveTodo("x");',
            "  return <div>ok</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const refs = project.nativeServerReferences!;
    expect(refs.references).toHaveLength(1);
    expect(refs.references[0]).toMatchObject({
      transport: "operation",
      modulePath: "app/todos.server.ts",
      exportName: "saveTodo",
    });
    expect(refs.references[0]!.callableId.length).toBeGreaterThan(0);
    expect(refs.references[0]!.callableVersion.startsWith("b3:")).toBe(true);
    expect(
      refs.bindings.some(
        (row) => row.modulePath === "app/todos.server.ts" && row.exportName === "saveTodo",
      ),
    ).toBe(true);
    expect(refs.occurrences).toEqual([
      {
        declarationId: refs.references[0]!.declarationId,
        ownerId: refs.references[0]!.serverReferenceId,
        occurrence: refs.references[0]!.declarationId,
        callableId: refs.references[0]!.callableId,
        operationVersion: refs.references[0]!.callableVersion,
      },
    ]);
    const row = project.serverOperations!.find(
      (candidate) => candidate.callableId === refs.references[0]!.callableId,
    );
    expect(row?.callableId).toBe(refs.references[0]!.callableId);
  });

  test("projects a module-wide exported function only", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/module.server.ts",
          source: [
            '"use server";',
            "function hidden(id: string): string { return id; }",
            "export async function saveAll(id: string): Promise<string> { return hidden(id); }",
            "",
          ].join("\n"),
        },
        {
          path: "app/main.tsx",
          source:
            'import { saveAll } from "./module.server";\nexport function App() { void saveAll("x"); return <div>ok</div>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const names = project.nativeServerReferences!.references.map((row) => row.exportName);
    expect(names).toEqual(["saveAll"]);
    expect(project.nativeServerReferences!.references[0]!.modulePath).toBe("app/module.server.ts");
  });

  test.each([
    ["arrow", "export const saveAll = async (id: string): Promise<string> => id + '!';"],
    [
      "function expression",
      "export const saveAll = async function (id: string): Promise<string> { return id + '!'; };",
    ],
  ])("projects a module-wide exported %s by its evaluated binding", async (_form, declaration) => {
    const project = await deriveProject(
      [
        {
          path: "app/module.server.ts",
          source: ['"use server";', declaration, ""].join("\n"),
        },
        {
          path: "app/main.tsx",
          source:
            'import { saveAll } from "./module.server";\nexport function App() { void saveAll("x"); return <div>ok</div>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );

    expect(project.nativeServerReferences!.references).toEqual([
      expect.objectContaining({
        transport: "operation",
        modulePath: "app/module.server.ts",
        exportName: "saveAll",
      }),
    ]);
    expect(project.serverOperations).toHaveLength(1);
  });

  // NF admits only a direct re-export (`export { x } from`); a renamed or import-listing
  // re-export, and a default export naming a function, are refused before this seam.
  test("binds a server function's own module exports, not a barrel's re-export", async () => {
    const derived = await deriveProject(
      [
        {
          path: "app/todos.server.ts",
          source:
            'export async function saveTodo(id: string): Promise<string> {\n  "use server";\n  return id;\n}\n',
        },
        { path: "app/barrel.ts", source: 'export { saveTodo } from "./todos.server";\n' },
        {
          path: "app/main.tsx",
          source:
            'import { saveTodo } from "./barrel";\nexport function App() { void saveTodo("x"); return <div>ok</div>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const plan = planNativeServerReferences(nativeFactsViewV1(derived), derived);
    expect(plan.named.map((row) => [row.path, row.name])).toEqual([
      ["app/todos.server.ts", "saveTodo"],
    ]);
    const projection = await projectNativeServerReferences({
      plan,
      project: derived,
      operations: derived.serverOperations!,
      pins: PINS,
    });
    expect(projection.references).toHaveLength(1);
    const id = projection.references[0]!.serverReferenceId;
    expect(
      projection.bindings
        .filter((row) => row.serverReferenceId === id)
        .map((row) => `${row.modulePath}#${row.exportName}`),
    ).toEqual(["app/todos.server.ts#saveTodo"]);
  });

  test("omits unused and private server bodies", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/todos.server.ts",
          source: [
            "async function unusedPrivate(id: string): Promise<string> {",
            '  "use server";',
            "  return id;",
            "}",
            "export async function unusedExported(id: string): Promise<string> {",
            '  "use server";',
            "  return unusedPrivate(id);",
            "}",
            "export async function saveTodo(id: string): Promise<string> {",
            '  "use server";',
            "  return id;",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "app/main.tsx",
          source: [
            'import { saveTodo } from "./todos.server";',
            "export function App(props: {}) {",
            '  void saveTodo("x");',
            "  return <div>ok</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    expect(project.nativeServerReferences!.references.map((row) => row.exportName)).toEqual([
      "saveTodo",
    ]);
  });

  test("keeps a direct server-side call local", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/todos.server.ts",
          source: [
            "export async function inner(id: string): Promise<string> {",
            '  "use server";',
            "  return id;",
            "}",
            "export async function outer(id: string): Promise<string> {",
            '  "use server";',
            "  return inner(id);",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "app/main.tsx",
          source: [
            'import { outer } from "./todos.server";',
            "export function App(props: {}) {",
            '  void outer("x");',
            "  return <div>ok</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    expect(project.nativeServerReferences!.references.map((row) => row.exportName)).toEqual([
      "outer",
    ]);
    const inner = project.files
      .find((file) => file.path === "app/todos.server.ts")!
      .module.serverTierFnNodes.get("inner");
    expect(inner).toBeDefined();
  });

  test("projects only named invocation roots while query, unused, and server-local functions stay dark", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/ops.ts",
          source: [
            'import { query } from "@solidjs/router";',
            'export async function invoke(value: string): Promise<string> { "use server"; return value; }',
            'export async function queryOnly(value: string): Promise<string> { "use server"; return value; }',
            'export async function unused(value: string): Promise<string> { "use server"; return value; }',
            'export async function inner(value: string): Promise<string> { "use server"; return value; }',
            'export async function outer(value: string): Promise<string> { "use server"; const local = inner; return local(value); }',
            'export const read = query(queryOnly, "todos");',
            "",
          ].join("\n"),
        },
        {
          path: "app/main.tsx",
          source: [
            'import { invoke as aliased } from "./ops";',
            "export function App(props: {}) {",
            '  void aliased("x");',
            "  return <div>ok</div>;",
            "}",
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    expect(project.nativeServerReferences!.references.map((row) => row.exportName)).toEqual([
      "invoke",
    ]);
  });

  test("does not treat direct-return component calls as server-reference roots", async () => {
    const sources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          "function App() { return <div>ok</div>; }",
          "function helper() { return App(); }",
          "export function Wrapped() { return helper(); }",
          "",
        ].join("\n"),
      },
    ];
    const observed = await deriveProject(sources);
    const plan = planNativeServerReferences(nativeFactsViewV1(observed), observed);

    expect(plan.named).toEqual([]);
  });

  test("retains direct-return server calls when an action role observes the target first", async () => {
    const baseSource = [
      'import { action } from "@solidjs/router";',
      'export async function saveTodo(): Promise<string> { "use server"; return "saved"; }',
      'export const save = action(saveTodo, "save-todo");',
      'export function App() { return <form method="post" action={save}></form>; }',
      "",
    ].join("\n");
    const admittedSources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: baseSource,
      },
    ];
    const observedSources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: `${baseSource}export function directSave() { return saveTodo(); }\n`,
      },
    ];
    const project = await deriveProject(admittedSources, {
      routing: undefined,
      artifactPins: PINS,
    });
    const observed = await deriveProject(observedSources);
    const plan = planNativeServerReferences(nativeFactsViewV1(observed), observed);

    expect(plan.named.map((row) => row.name)).toEqual(["saveTodo"]);
    await expect(
      projectNativeServerReferences({
        plan,
        project,
        operations: project.serverOperations!,
        pins: PINS,
      }),
    ).resolves.toMatchObject({ references: [expect.objectContaining({ exportName: "saveTodo" })] });
    // A derived roster without the callable's row; an underived one is refused before any join.
    const rowless = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: "export function App() { return <div>ok</div>; }\n",
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    await expect(
      projectNativeServerReferences({
        plan,
        project,
        operations: rowless.serverOperations!,
        pins: PINS,
      }),
    ).rejects.toThrow(/canonical operation rows/);
    await expect(
      projectNativeServerReferences({
        plan,
        project,
        operations: [],
        pins: PINS,
      }),
    ).rejects.toThrow(/not a roster derived under these pins/);
  });

  test("refuses missing NF correspondence and stale pins while ignoring row-local synthetic claims", async () => {
    const sources: ProjectSource = [
      {
        path: "app/api.ts",
        source:
          'export async function save(value: string): Promise<string> { "use server"; return value; }\n',
      },
      {
        path: "app/main.tsx",
        source:
          'import { save } from "./api";\nexport function App() { void save("x"); return <div>ok</div>; }\n',
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    const plan = planNativeServerReferences(nativeFactsViewV1(project), project);
    const projectProjection = (
      operations: typeof project.serverOperations,
      pins: { readonly programId: string; readonly activationId: string } = PINS,
    ) =>
      projectNativeServerReferences({
        plan,
        project,
        operations: operations!,
        pins,
      });

    await expect(
      projectProjection(project.serverOperations, {
        ...PINS,
        activationId: "activation:stale",
      }),
    ).rejects.toThrow(/not a roster derived under these pins/);

    const exact = await projectProjection(project.serverOperations);
    const operation = project.serverOperations![0]!;
    expect(exact.references).toHaveLength(1);
    // A row edited after derivation is no longer the derived roster.
    await expect(
      projectProjection([
        {
          ...operation,
          operationVersion: `${operation.operationVersion}:stale`,
        },
      ]),
    ).rejects.toThrow(/not a roster derived under these pins/);

    const unrelated = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: "export function App() { return <div>ok</div>; }\n",
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    await expect(
      projectNativeServerReferences({
        plan,
        project: unrelated,
        operations: unrelated.serverOperations!,
        pins: PINS,
      }),
    ).rejects.toThrow(/no NF correspondence/);
  });

  test("mints a server reference id stable across derivations that changes with the activation, not the program", async () => {
    const files: ProjectSource = [
      {
        path: "app/todos.server.ts",
        source: [
          "export async function saveTodo(id: string): Promise<string> {",
          '  "use server";',
          "  return id;",
          "}",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { saveTodo } from "./todos.server";',
          "export function App(props: {}) {",
          '  void saveTodo("x");',
          "  return <div>ok</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const first = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    const second = await deriveProject(files, { routing: undefined, artifactPins: PINS });
    expect(first.nativeServerReferences!.references[0]!.serverReferenceId).toBe(
      second.nativeServerReferences!.references[0]!.serverReferenceId,
    );
    const otherPins = { programId: "program:todo", activationId: "activation:2" } as const;
    const third = await deriveProject(files, { routing: undefined, artifactPins: otherPins });
    expect(third.nativeServerReferences!.references[0]!.serverReferenceId).not.toBe(
      first.nativeServerReferences!.references[0]!.serverReferenceId,
    );
    const otherProgram = await deriveProject(files, {
      routing: undefined,
      artifactPins: { programId: "program:other", activationId: PINS.activationId },
    });
    expect(otherProgram.nativeServerReferences!.references[0]!.serverReferenceId).toBe(
      first.nativeServerReferences!.references[0]!.serverReferenceId,
    );
  });

  test("projects a named Router server action onto its admitted operation reference", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { action } from "@solidjs/router";',
            'export async function saveTodo(): Promise<string> { "use server"; return "saved"; }',
            'export const save = action(saveTodo, "save-todo");',
            "export function invokeSave() { return save(); }",
            'export function App() { return <form method="post" action={save}></form>; }',
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const projection = project.nativeRouterActions!;
    expect(projection.actions).toHaveLength(1);
    expect(projection.roots).toEqual([
      expect.objectContaining({
        exportName: "save",
        sourceKind: "named",
        sourceDeclarationId: project.serverOperations![0]!.declarationId,
        serverReferenceId: project.nativeServerReferences!.references[0]!.serverReferenceId,
      }),
    ]);
    expect(projection.emission).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "action",
          side: "client",
          modulePath: "app/main.tsx",
          exportName: "save",
        }),
      ]),
    );
    expect(projection.emission).toHaveLength(1);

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
      routing: undefined,
      project: clientProject,
      projectId: "todo",
      admittedServerReferences: project.nativeServerReferences,
      nativeRouterActions: projection,
      nativeRouterActionEmission: project.nativeSolidDataCompileWitness!.actionEmission,
    });
    const scopeDecl = input.declarations.find((row) => row.def === "app/main.tsx#<module-scope>")!;
    expect(scopeDecl.source).toMatch(/action\([^,]*_\$action_save\$/);
    expect(scopeDecl.source).not.toContain('"use server"');
    const exportedStub = input.declarations.find(
      (row) => row.def === "app/main.tsx#saveTodo",
    )!.admittedServerStub!;
    const callableKey = callableKeyOf(project.nativeServerReferences!.references[0]!);
    expect(scopeDecl.admittedServerUses).toEqual([
      {
        emittedName: expect.stringMatching(/^_\$action_save\$/),
        callableKey,
        binding: {
          actionProjectionId: projection.roots[0]!.actionProjectionId,
          declarationSiteId: projection.roots[0]!.declarationId,
          callableKey,
        },
      },
      exportedStub,
    ]);
    expect(exportedStub.binding).toEqual({ callableKey });
    expect(scopeDecl.source).toContain("save()");
    const emitted = await emitRevision(input, await clientEcosystemBuilderFixture());
    expect(emitted.managedRouterActionEmission).toEqual(projection.emission);
    const code = new TextDecoder().decode(emitted.cold.bytes);
    expect(code).toContain(
      JSON.stringify({
        actionProjectionId: projection.roots[0]!.actionProjectionId,
        declarationSiteId: projection.roots[0]!.declarationId,
        callableKey,
      }),
    );
    expect(code).not.toContain(projection.roots[0]!.serverReferenceId);
    expect(code).not.toContain('"use server"');

    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: clientProject,
        projectId: "todo",
        admittedServerReferences: project.nativeServerReferences,
        nativeRouterActions: {
          ...projection,
          roots: [],
        },
      }),
    ).toThrow(/managed root\/action candidate join is incomplete or duplicated/);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: clientProject,
        projectId: "todo",
        admittedServerReferences: project.nativeServerReferences,
        nativeRouterActions: {
          ...projection,
          emission: projection.emission.filter(
            (row) => !(row.kind === "action" && row.side === "client"),
          ),
        },
      }),
    ).toThrow(/emission plan is not the exact candidate roster/);
  }, 60_000);

  test("projects one inline Router server body without minting a second callable", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { action } from "@solidjs/router";',
            "export const save = action(async (form: FormData): Promise<string> => {",
            '  "use server";',
            '  return String(form.get("id"));',
            '}, "save-todo");',
            'export function App() { return <form method="post" action={save}></form>; }',
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    const projection = project.nativeRouterActions!;
    expect(project.serverOperations).toHaveLength(1);
    expect(projection.actions).toHaveLength(1);
    expect(projection.roots).toEqual([
      expect.objectContaining({
        sourceKind: "inline",
        sourceDeclarationId: project.serverOperations![0]!.declarationId,
        serverReferenceId: project.nativeServerReferences!.references[0]!.serverReferenceId,
        inlineReferenceExportName: expect.stringMatching(/^_\$server_/),
      }),
    ]);
    expect(projection.emission).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "action", side: "client", exportName: "save" }),
        expect.objectContaining({ kind: "server-reference", side: "server" }),
      ]),
    );
    expect(projection.emission).toHaveLength(2);
    expect(
      new Set([
        project.serverOperations![0]!.callableId,
        project.nativeServerReferences!.references[0]!.callableId,
      ]).size,
    ).toBe(1);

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
      routing: undefined,
      project: clientProject,
      projectId: "todo",
      admittedServerReferences: project.nativeServerReferences,
      nativeRouterActions: projection,
      nativeRouterActionEmission: project.nativeSolidDataCompileWitness!.actionEmission,
    });
    const scopeDecl = input.declarations.find((row) => row.def === "app/main.tsx#<module-scope>")!;
    expect(scopeDecl.source).toMatch(/action\([^,]*_\$action_save\$/);
    expect(scopeDecl.source).not.toContain('"use server"');
    expect(input.declarations.filter((row) => row.admittedServerStub)).toHaveLength(1);
    const emitted = await emitRevision(input, await clientEcosystemBuilderFixture());
    expect(emitted.managedRouterActionEmission).toEqual(projection.emission);
    expect(new TextDecoder().decode(emitted.cold.bytes)).not.toContain('"use server"');
  }, 60_000);

  describe("a const server arrow passed by name to query/action", () => {
    const ARROW =
      'const load = async (id: string): Promise<string> => { "use server"; return id; };';
    const sources = (
      wrapper: "query" | "action",
      imported: boolean,
      directCall = false,
    ): ProjectSource => {
      const use = wrapper === "query" ? '{q("x")}' : "";
      const click = directCall ? ' onClick={() => load("y")}' : "";
      return [
        {
          path: "app/main.tsx",
          source: [
            `import { ${wrapper} } from "@solidjs/router";`,
            imported ? 'import { load } from "./load";' : ARROW,
            `export const q = ${wrapper}(load, "q");`,
            `export function App() { return <button${click}>${use}</button>; }`,
            "",
          ].join("\n"),
        },
        // A query source from another module declares GET at its definition.
        ...(imported
          ? [
              {
                path: "app/load.ts",
                source:
                  wrapper === "query"
                    ? `import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(${ARROW.slice("const load = ".length, -1)});\n`
                    : `export ${ARROW}\n`,
              },
            ]
          : []),
      ];
    };

    test.each([false, true])(
      "query source (imported: %s) derives one query and no operation",
      async (imported) => {
        const project = await deriveProject(sources("query", imported), {
          routing: undefined,
          artifactPins: PINS,
        });
        const [query] = project.nativeRouterQueries!.queries;
        expect(project.nativeRouterQueries!.queries).toHaveLength(1);
        const [reference] = project.nativeRouterQueryReferences!.serverReferences;
        expect(project.nativeRouterQueryReferences!.serverReferences).toHaveLength(1);
        expect(query!.sourceServerReferenceId).toBe(reference!.serverReferenceId);
        expect(reference!.modulePath).toBe(imported ? "app/load.ts" : "app/main.tsx");
        // The `GET(...)` definition is the named server function `load`.
        if (imported) expect(reference!.callableId).toBe("app/load.ts#load");
        else expect(reference!.callableId).toMatch(/^b3:/u);
        // A query source acquires no operation authority by adjacency.
        expect(project.nativeServerReferences!.references).toEqual([]);
      },
    );

    test.each([false, true])(
      "action source (imported: %s) derives and compiles one inline action",
      async (imported) => {
        const { project, client } = await emittedClient(sources("action", imported));
        expect(unboundEmittedNames(client)).toEqual([]);
        const [reference] = project.nativeServerReferences!.references;
        expect(client).toContain(callableKeyOf(reference!));
        expect(client).not.toContain(reference!.serverReferenceId);
        expect(client).not.toContain('"use server"');
        expect(project.serverOperations).toHaveLength(1);
        expect(project.nativeRouterActions!.roots).toEqual([
          expect.objectContaining({
            sourceKind: "inline",
            sourceDeclarationId: project.serverOperations![0]!.declarationId,
          }),
        ]);
        expect(project.nativeServerReferences!.references).toEqual([
          expect.objectContaining({
            callableId: project.serverOperations![0]!.callableId,
            modulePath: imported ? "app/load.ts" : "app/main.tsx",
          }),
        ]);
      },
    );

    // The declaration's own name binds the plain operation stub, as `async function load()` does;
    // only the action declaration binds the action's single-flight handle.
    test.each([false, true])(
      "an action source called directly (imported: %s) binds its name to the plain operation",
      async (imported) => {
        const { project, client } = await emittedClient(sources("action", imported, true));
        expect(unboundEmittedNames(client)).toEqual([]);
        const [reference] = project.nativeServerReferences!.references;
        expect(project.nativeServerReferences!.references).toHaveLength(1);
        expect(project.nativeRouterActions!.roots[0]!.serverReferenceId).toBe(
          reference!.serverReferenceId,
        );
        const binding = /const (load\$[0-9a-f]{32}) = ([\w$]+);/u.exec(client);
        expect(binding?.[2]).toMatch(/^_\$server_/u);
        expect(client).toMatch(/q\$[0-9a-f]{32} = action\(_\$action_q\$[0-9a-f]{32}, "q"\)/u);
        expect(client).toContain(`() => ${binding![1]}("y")`);
        expect(client).toContain(
          `bind({"callableKey":${JSON.stringify(callableKeyOf(reference!))}})`,
        );
        expect(client).not.toContain(reference!.serverReferenceId);
      },
      60_000,
    );

    test("a query source also called directly is a query and an operation", async () => {
      const project = await deriveProject(sources("query", false, true), {
        routing: undefined,
        artifactPins: PINS,
      });
      const [query] = project.nativeRouterQueryReferences!.serverReferences;
      const [operation] = project.nativeServerReferences!.references;
      expect(project.nativeServerReferences!.references).toHaveLength(1);
      expect(operation!.callableId).toBe(query!.callableId);
      expect(operation!.transport).toBe("operation");
    });
  });

  describe("a const alias of a server function as a Router source", () => {
    const SAVE = 'async function save(): Promise<string> { "use server"; return "s"; }';
    const ARROW = 'const save = async (): Promise<string> => { "use server"; return "s"; };';
    const actionOf = (source: string) =>
      `import { action } from "@solidjs/router";\n${source}export const act = action(alias, "k");\nexport function App() { return <form method="post" action={act}></form>; }\n`;
    const operation = (project: Awaited<ReturnType<typeof deriveProject>>) => {
      expect(project.serverOperations).toHaveLength(1);
      expect(project.nativeRouterActions!.roots).toHaveLength(1);
      const [root] = project.nativeRouterActions!.roots;
      const [reference] = project.nativeServerReferences!.references;
      expect(project.nativeServerReferences!.references).toHaveLength(1);
      expect(root!.sourceDeclarationId).toBe(project.serverOperations![0]!.declarationId);
      expect(root!.serverReferenceId).toBe(reference!.serverReferenceId);
      return {
        sourceKind: root!.sourceKind,
        callableId: project.serverOperations![0]!.callableId,
        declarationId: root!.sourceDeclarationId,
        reference,
      };
    };
    // The emitted client binds every server name it uses, and the action rewrite names the root's reference.
    const compiled = async (files: ProjectSource) => {
      const { project, client } = await emittedClient(files);
      expect(unboundEmittedNames(client)).toEqual([]);
      const [reference] = project.nativeServerReferences!.references;
      expect(client).toContain(callableKeyOf(reference!));
      expect(client).not.toContain(reference!.serverReferenceId);
      expect(client).not.toContain('return "s"');
      return operation(project);
    };
    const direct = (files: ProjectSource) =>
      files.map((file) => ({
        ...file,
        source: file.source
          .replace(/^(?:const alias = \w+;\n)+/mu, "")
          .replace("action(alias,", "action(save,"),
      }));

    test.each([
      [
        "a local alias",
        [{ path: "app/main.tsx", source: actionOf(`${SAVE}\nconst alias = save;\n`) }],
      ],
      [
        "a local alias chain",
        [
          {
            path: "app/main.tsx",
            source: actionOf(`${SAVE}\nconst inner = save;\nconst alias = inner;\n`),
          },
        ],
      ],
      [
        "a local alias of a const server arrow",
        [{ path: "app/main.tsx", source: actionOf(`${ARROW}\nconst alias = save;\n`) }],
      ],
      [
        "a local alias of an imported server function",
        [
          {
            path: "app/main.tsx",
            source: actionOf('import { save } from "./save";\nconst alias = save;\n'),
          },
          { path: "app/save.ts", source: `export ${SAVE}\n` },
        ],
      ],
      [
        "a local alias of a server module export",
        [
          {
            path: "app/main.tsx",
            source: actionOf('import { save } from "./save";\nconst alias = save;\n'),
          },
          {
            path: "app/save.ts",
            source:
              '"use server";\nexport async function save(): Promise<string> { return "s"; }\n',
          },
        ],
      ],
    ] as const)(
      "action(alias) through %s compiles to the operation of action(save)",
      async (_label, files) => {
        const aliased = await compiled(files as unknown as ProjectSource);
        expect(aliased).toEqual(await compiled(direct(files as unknown as ProjectSource)));
      },
      120_000,
    );

    test("action(alias) through an imported alias compiles to the operation of action(save)", async () => {
      const files = (name: string): ProjectSource => [
        { path: "app/main.tsx", source: actionOf(`import { ${name} as alias } from "./save";\n`) },
        { path: "app/save.ts", source: `export ${SAVE}\nexport const viaAlias = save;\n` },
      ];
      expect(await compiled(files("viaAlias"))).toEqual(await compiled(files("save")));
    }, 120_000);

    // A query source binds only its query projection, never the server function itself, so an
    // alias would emit an unbound name: a local alias is no query source, an imported one a value use.
    const queryOf = (alias: string) =>
      [
        'import { query } from "@solidjs/router";',
        SAVE,
        alias,
        'export const q = query(alias, "k");',
        "export function App() { return <p>{q()}</p>; }",
        "",
      ].join("\n");
    test.each([
      ["a local alias", "const alias = save;"],
      ["a typed local alias", "const alias: () => Promise<string> = save;"],
    ])(
      "query(alias) through %s refuses KST_ROUTER_QUERY_SOURCE_INVALID at the query source",
      async (_label, alias) => {
        const source = queryOf(alias);
        const start = source.indexOf('query(alias, "k")');
        const params = {
          reason: "dynamic-source",
          path: "app/main.tsx",
          start,
          end: start + 'query(alias, "k")'.length,
        };
        await expect(
          deriveProject([{ path: "app/main.tsx", source }], {
            routing: undefined,
            artifactPins: PINS,
          }),
        ).rejects.toMatchObject({
          code: "KST_ROUTER_QUERY_SOURCE_INVALID",
          params,
          repair: { id: "bind-admitted-query-callable", params },
        });
      },
      60_000,
    );

    // An imported alias is a source from another module, which declares GET at its definition.
    test("query(alias) through an imported alias refuses KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION at the source", async () => {
      const save = `export ${SAVE}\nexport const viaAlias = save;\n`;
      const main = queryOf("").replace(SAVE, 'import { viaAlias as alias } from "./save";');
      const start = main.indexOf('query(alias, "k")') + "query(".length;
      await expect(
        deriveProject(
          [
            { path: "app/main.tsx", source: main },
            { path: "app/save.ts", source: save },
          ],
          { routing: undefined, artifactPins: PINS },
        ),
      ).rejects.toMatchObject({
        code: "KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION",
        params: {
          reason: "cross-module-without-get",
          name: "save",
          declaringPath: "app/save.ts",
          path: "app/main.tsx",
          start,
          end: start + "alias".length,
        },
      });
    }, 60_000);

    // GET(...) marks a query source only; a Router action over it refuses, whatever the function form.
    test.each([
      [
        "a const server arrow",
        'const load = async (): Promise<string> => { "use server"; return "s"; };\nexport const act = action(GET(load), "k");',
      ],
      [
        "a server function",
        'async function load(): Promise<string> { "use server"; return "s"; }\nexport const act = action(GET(load), "k");',
      ],
      [
        "a const alias of GET(...)",
        'async function load(): Promise<string> { "use server"; return "s"; }\nconst viaGet = GET(load);\nexport const act = action(viaGet, "k");',
      ],
    ])(
      "action(GET(load)) over %s refuses KST_UNSUPPORTED_SOURCE_FORM",
      async (_label, body) => {
        const source = [
          'import { action } from "@solidjs/router";',
          'import { GET } from "@solidjs/web/server-functions";',
          body,
          'export function App() { return <form method="post" action={act}></form>; }',
          "",
        ].join("\n");
        await expect(
          deriveProject([{ path: "app/main.tsx", source }], {
            routing: undefined,
            artifactPins: PINS,
          }),
        ).rejects.toMatchObject({
          code: "KST_UNSUPPORTED_SOURCE_FORM",
          message: expect.stringContaining("action takes no GET(...) source"),
          repair: {
            id: "fix-parse-error",
            params: { declaration: "act", modulePath: "app/main.tsx" },
          },
        });
      },
      60_000,
    );
  });

  test("keeps managed action projection identity stable across a leading comment", async () => {
    const source = [
      'import { action } from "@solidjs/router";',
      'export async function saveTodo(): Promise<string> { "use server"; return "saved"; }',
      'export const save = action(saveTodo, "save-todo");',
      'export function App() { return <form method="post" action={save}></form>; }',
      "",
    ].join("\n");
    const plain = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: PINS,
    });
    const prefixed = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: `// formatting-only prefix\n${source}`,
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    // Root ids derive from declaration keys, not source positions.
    expect(prefixed.nativeRouterActions!.roots[0]!.actionRootId).toBe(
      plain.nativeRouterActions!.roots[0]!.actionRootId,
    );
    expect(prefixed.nativeRouterActions!.roots[0]!.actionProjectionId).toBe(
      plain.nativeRouterActions!.roots[0]!.actionProjectionId,
    );
  });

  test("keeps Router client actions witness-only", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { action } from "@solidjs/router";',
            'export const save = action(async () => "saved", "save-todo");',
            'export function App() { return <form method="post" action={save}></form>; }',
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    expect(project.nativeRouterActions).toMatchObject({
      actions: [],
      roots: [],
      emission: [],
    });
    expect(project.serverOperations).toEqual([]);
    expect(project.nativeServerReferences!.references).toEqual([]);
  });
});

let t4dFixture: ReturnType<typeof deriveT4dFixture> | undefined;

/** One constant fixture, derived once per file; cases only read it. */
function completeT4dFixture(): ReturnType<typeof deriveT4dFixture> {
  t4dFixture ??= deriveT4dFixture();
  return t4dFixture;
}

async function deriveT4dFixture() {
  const sources: ProjectSource = [
    {
      path: "app/main.tsx",
      source: [
        'import "./main.css";',
        'import { action, query } from "@solidjs/router";',
        "let shared = 0;",
        'export async function loadTodos(): Promise<string> { "use server"; return "ok"; }',
        'export const todos = query(loadTodos, "todos");',
        "export const save = action(async (): Promise<string> => {",
        '  "use server";',
        "  shared = shared + 1;",
        '  return "saved:" + String(shared);',
        '}, "save");',
        "export function App() {",
        "  const rows = todos();",
        '  return <form method="post" action={save}><div>{rows}</div></form>;',
        "}",
        "",
      ].join("\n"),
    },
  ];
  const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
  const routerTree = deriveNativeRouterTreeFromWitness({
    witness: project.nativeSolidDataCompileWitness!,
    generatedRootEntrySlot: "app/main.tsx#App" as const,
  });
  const input = Object.freeze({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree,
    routerActions: project.nativeRouterActions!,
  });
  return { project, input, sources };
}

describe("value-carried server functions", () => {
  // The server body's marker; a literal no library bundle in the client image contains.
  const LOAD = 'async function load(): Promise<number> { "use server"; return 7_340_291; }';
  const IMPORTS =
    'import { query } from "@solidjs/router";\nimport { GET } from "@solidjs/web/server-functions";\n';
  test("the emitted-name check sees an unbound server function binding", () => {
    expect(
      unboundEmittedNames(
        "const lost$1817439b2018a3f49dfec2dc9be76fda = load$bf45ce530e69ebc3272c6899da982b60;",
      ),
    ).toEqual(["load$bf45ce530e69ebc3272c6899da982b60"]);
  });

  test.each([
    [
      "a const alias",
      "const lost = load;\nexport function App() { void lost(); return <div>ok</div>; }",
    ],
    [
      "a callback argument",
      "function run(f: () => Promise<number>) { return f(); }\nexport function App() { void run(load); return <div>ok</div>; }",
    ],
    [
      "an object member",
      "const ops = { load };\nexport function App() { void ops.load(); return <div>ok</div>; }",
    ],
    [
      "a return value",
      "function pick() { return load; }\nexport function App() { void pick()(); return <div>ok</div>; }",
    ],
    [
      "a JSX handler value",
      "export function App() { return <button onClick={load}>run</button>; }",
    ],
    [
      "a GET(...) wrapper const",
      'const listed = GET(load);\nexport const q = query(listed, "k");\nexport function App() { return <p>{q()}</p>; }',
    ],
  ])(
    "refuses %s with KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE at the value use",
    async (_label, body) => {
      const source = `${LOAD}\n${IMPORTS}${body}\n`;
      const start = source.indexOf("load", LOAD.length);
      await expect(
        deriveProject([{ path: "app/main.tsx", source }], {
          routing: undefined,
          artifactPins: PINS,
        }),
      ).rejects.toMatchObject({
        code: "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
        fault: "user",
        params: {
          reason: "function-value",
          name: "load",
          declaringPath: "app/main.tsx",
          path: "app/main.tsx",
          start,
          end: start + 4,
        },
        repair: {
          id: "call-server-function-directly",
          params: {
            reason: "function-value",
            name: "load",
            declaringPath: "app/main.tsx",
            path: "app/main.tsx",
            start,
            end: start + 4,
          },
        },
      });
    },
    60_000,
  );

  test.each([
    [
      "a function-body directive module",
      'export async function load(): Promise<number> { "use server"; return 1; }\n',
    ],
    [
      'a "use server" module',
      '"use server";\nexport async function load(): Promise<number> { return 1; }\n',
    ],
  ])(
    "refuses an imported server function from %s carried as a value",
    async (_label, server) => {
      const main =
        'import { load as carried } from "./ops";\nconst lost = carried;\nexport function App() { void lost(); return <div>ok</div>; }\n';
      const start = main.indexOf("= carried") + 2;
      await expect(
        deriveProject(
          [
            { path: "app/ops.ts", source: server },
            { path: "app/main.tsx", source: main },
          ],
          { routing: undefined, artifactPins: PINS },
        ),
      ).rejects.toMatchObject({
        code: "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
        params: {
          reason: "function-value",
          name: "load",
          declaringPath: "app/ops.ts",
          path: "app/main.tsx",
          start,
          end: start + 7,
        },
      });
    },
    60_000,
  );

  // The refusal names the one fix for the position it found: a `useAction` argument takes a
  // Router action, a reactive reader's argument a Router query; any other use keeps the generic text.
  const CODE = "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE";
  const ADD =
    'export async function add(title: string): Promise<boolean> { "use server"; return title.length > 0; }\n';
  const GET_LIST =
    'import { GET } from "@solidjs/web/server-functions";\nexport const list = GET(async (): Promise<number> => { "use server"; return 1; });\n';
  const QUERY_STEP =
    'Write `const listQuery = query(list, "list");` at module level (import `query` from "@solidjs/router"), then replace';
  const GET_DECLARATION =
    '`export const list = GET(async () => { "use server"; ... })` (import `GET` from "@solidjs/web/server-functions"; keep its parameters, return type and body)';
  test.each([
    [
      "a useAction argument",
      ADD,
      'import { useAction } from "@solidjs/router";\nimport { add } from "./ops";\nexport function App() { const run = useAction(add); return <button onClick={() => run("a")}>add</button>; }\n',
      "useAction(add)",
      "add",
      `${CODE}: server function "add" (app/ops.ts) is passed to useAction at app/main.tsx:@; useAction takes a Router action. Write \`const addAction = action(add);\` at module level (import \`action\` from "@solidjs/router"), then \`useAction(addAction)\` in place of \`useAction(add)\`. Wrap each server function you pass to useAction the same way`,
    ],
    [
      "a useAction argument imported under an alias",
      ADD,
      'import { useAction } from "@solidjs/router";\nimport { add as save } from "./ops";\nexport function App() { const run = useAction(save); return <button onClick={() => run("a")}>add</button>; }\n',
      "useAction(save)",
      "add",
      `${CODE}: server function "add" (app/ops.ts) is passed to useAction at app/main.tsx:@; useAction takes a Router action. Write \`const saveAction = action(save);\` at module level (import \`action\` from "@solidjs/router"), then \`useAction(saveAction)\` in place of \`useAction(save)\`. Wrap each server function you pass to useAction the same way`,
    ],
    [
      "a useAction argument over a GET(...) definition",
      GET_LIST,
      'import { useAction } from "@solidjs/router";\nimport { list } from "./ops";\nexport function App() { const run = useAction(list); return <button onClick={() => run()}>list</button>; }\n',
      "useAction(list)",
      "list",
      `${CODE}: server function "list" (app/ops.ts) is passed to useAction at app/main.tsx:@; it is a GET(...) read and useAction takes a mutation. Delete \`useAction(list)\` and call \`list()\` directly where you called its result`,
    ],
    [
      "a createResource argument over a GET(...) definition",
      GET_LIST,
      'import { createResource } from "solid-js";\nimport { list } from "./ops";\nexport function App() { const [rows] = createResource(list); return <p>{rows()}</p>; }\n',
      "createResource(list)",
      "list",
      `${CODE}: server function "list" (app/ops.ts) is passed to createResource at app/main.tsx:@; a page reads server data through a Router query. ${QUERY_STEP} \`const [rows] = createResource(list)\` with \`const rows = createMemo(() => listQuery())\`, and import \`createMemo\` from "solid-js" in place of \`createResource\` from "solid-js" (Solid 2 has no createResource; createMemo returns the accessor itself)`,
    ],
    [
      "a createMemo argument over a plain server function of another module",
      'export async function list(): Promise<number> { "use server"; return 1; }\n',
      'import { createMemo } from "solid-js";\nimport { list } from "./ops";\nexport function App() { const rows = createMemo(list); return <p>{rows()}</p>; }\n',
      "createMemo(list)",
      "list",
      `${CODE}: server function "list" (app/ops.ts) is passed to createMemo at app/main.tsx:@; a page reads server data through a Router query. Declare it in app/ops.ts as ${GET_DECLARATION}. ${QUERY_STEP} \`createMemo(list)\` with \`createMemo(() => listQuery())\``,
    ],
    [
      'a createAsync argument over a "use server" module export',
      '"use server";\nexport async function list(): Promise<number> { return 1; }\n',
      'import { createAsync } from "@solidjs/router";\nimport { list } from "./ops";\nexport function App() { const rows = createAsync(list); return <p>{rows()}</p>; }\n',
      "createAsync(list)",
      "list",
      `${CODE}: server function "list" (app/ops.ts) is passed to createAsync at app/main.tsx:@; a page reads server data through a Router query. Move it out of app/ops.ts into a new module without a module-level "use server", declare it there as ${GET_DECLARATION}, and import it into app/main.tsx from that module. ${QUERY_STEP} \`const rows = createAsync(list)\` with \`const rows = createMemo(() => listQuery())\`, and import \`createMemo\` from "solid-js" in place of \`createAsync\` from "@solidjs/router" (Solid 2 has no createAsync; createMemo returns the accessor itself)`,
    ],
    [
      "a callback argument",
      'export async function list(): Promise<number> { "use server"; return 1; }\n',
      'import { list } from "./ops";\nfunction run(f: () => Promise<number>) { return f(); }\nexport function App() { void run(list); return <div>ok</div>; }\n',
      "run(list)",
      "list",
      `${CODE}: server function "list" (app/ops.ts) is used as a value at app/main.tsx:@; client code gets a server reference only for a direct call or a Router action source. Call it directly (\`() => list()\` in place of \`list\`), or name it directly as a Router source: \`action(list, key)\`, or \`query(list, key)\` in its own module (a query source from another module is declared there as \`export const list = GET(async () => { "use server"; ... })\`)`,
    ],
  ])(
    "names the fix for %s",
    async (_label, ops, main, call, name, message) => {
      const start = main.indexOf(call) + call.indexOf("(") + 1;
      await expect(
        deriveProject(
          [
            { path: "app/ops.ts", source: ops },
            { path: "app/main.tsx", source: main },
          ],
          { routing: undefined, artifactPins: PINS },
        ),
      ).rejects.toMatchObject({
        code: CODE,
        message: message.replace("@", String(start)),
        params: { reason: "function-value", name, start },
      });
    },
    60_000,
  );

  test("admits the code the useAction and reader fixes name", async () => {
    const ops =
      'import { GET } from "@solidjs/web/server-functions";\nexport const list = GET(async (): Promise<number> => { "use server"; return 1; });\nexport async function add(title: string): Promise<boolean> { "use server"; return title.length > 0; }\n';
    const main =
      'import { createMemo } from "solid-js";\nimport { action, query, useAction } from "@solidjs/router";\nimport { add, list } from "./ops";\nconst listQuery = query(list, "list");\nconst addAction = action(add);\nexport function App() { const rows = createMemo(() => listQuery()); const run = useAction(addAction); return <button onClick={() => run("a")}>{rows()}</button>; }\n';
    await expect(
      deriveProject(
        [
          { path: "app/ops.ts", source: ops },
          { path: "app/main.tsx", source: main },
        ],
        { routing: undefined, artifactPins: PINS },
      ),
    ).resolves.toBeDefined();
  }, 60_000);

  test.each([
    [
      "a closure that calls it directly",
      "function run(f: () => Promise<number>) { return f(); }\nexport function App() { void run(() => load()); return <div>ok</div>; }",
      ["load"],
    ],
    [
      "a value use beside a direct call",
      "const lost = load;\nexport function App() { void load(); void lost(); return <div>ok</div>; }",
      ["load"],
    ],
    [
      "a value use inside a server function",
      'async function outer(): Promise<number> { "use server"; const local = load; return local(); }\nexport function App() { void outer(); return <div>ok</div>; }',
      ["outer"],
    ],
    [
      "a Router query source",
      'export const q = query(load, "k");\nexport function App() { return <p>{q()}</p>; }',
      [],
    ],
    [
      "a Router query GET(...) source",
      'export const q = query(GET(load), "k");\nexport function App() { return <p>{q()}</p>; }',
      [],
    ],
  ])(
    "admits %s and emits only bound server names",
    async (_label, body, operations) => {
      const source = `${IMPORTS}${LOAD}\n${body}\n`;
      const { project, client } = await emittedClient([{ path: "app/main.tsx", source }]);
      expect(project.nativeServerReferences!.references.map((row) => row.exportName)).toEqual(
        operations,
      );
      for (const reference of project.nativeServerReferences!.references) {
        expect(client).toContain(callableKeyOf(reference));
        expect(client).not.toContain(reference.serverReferenceId);
      }
      expect(client).not.toContain("7_340_291");
      expect(client).not.toContain("7340291");
      expect(unboundEmittedNames(client)).toEqual([]);
    },
    120_000,
  );
  test.each([
    ["a number", "10", "server-value", "move-value-out-of-server-module"],
    ["a typed object", "{ max: 10 } as const", "server-value", "move-value-out-of-server-module"],
  ])(
    'a client value use of a "use server" const export holding %s refuses KST_SERVER_MODULE_VALUE_READ_BY_CLIENT %s',
    async (_label, value, reason, repair) => {
      const main =
        'import { LIMIT } from "./limits";\nconst lost = LIMIT;\nexport function App() { void lost; return <div>ok</div>; }\n';
      const start = main.indexOf("= LIMIT") + 2;
      const params = {
        reason,
        name: "LIMIT",
        declaringPath: "app/limits.ts",
        path: "app/main.tsx",
        start,
        end: start + 5,
      };
      await expect(
        deriveProject(
          [
            { path: "app/limits.ts", source: `"use server";\nexport const LIMIT = ${value};\n` },
            { path: "app/main.tsx", source: main },
          ],
          { routing: undefined, artifactPins: PINS },
        ),
      ).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_VALUE_READ_BY_CLIENT",
        params,
        repair: { id: repair, params },
      });
    },
    60_000,
  );

  // KST_SERVER_FUNCTION_INVALID placement owns `pick` on the server: client code never calls it, so its client copy
  // is dead and the value use binds nothing there.
  test("admits a value use in a helper reached only from server functions", async () => {
    const source = `${LOAD}\nfunction pick() { return load; }\nasync function outer(): Promise<number> { "use server"; return pick()(); }\nexport function App() { void outer(); return <div>ok</div>; }\n`;
    const { project, client } = await emittedClient([{ path: "app/main.tsx", source }]);
    expect(project.nativeServerReferences!.references.map((row) => row.exportName)).toEqual([
      "outer",
    ]);
    expect(unboundEmittedNames(client).map((name) => name.slice(0, name.indexOf("$")))).toEqual([
      "load",
    ]);
    expect(client).not.toMatch(/(?<!function )pick\$[0-9a-f]{32}\(\)/u);
  }, 120_000);

  test("refuses a value use in a helper also reached from client code", async () => {
    const source = `${LOAD}\nfunction pick() { return load; }\nasync function outer(): Promise<number> { "use server"; return pick()(); }\nexport function App() { void outer(); void pick(); return <div>ok</div>; }\n`;
    const start = source.indexOf("return load;") + "return ".length;
    await expect(
      deriveProject([{ path: "app/main.tsx", source }], { routing: undefined, artifactPins: PINS }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE",
      params: { name: "load", path: "app/main.tsx", start, end: start + 4 },
    });
  }, 60_000);

  // A class is one helper under its name, placed as the equivalent function.
  const valueUse = (source: string) =>
    deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: PINS,
    }).then(
      () => "admitted",
      (caught: NativeServerFunctionValueError) => `${caught.code} ${caught.params.name}`,
    );
  test.each([
    ["server-only", "", "admitted"],
    ["client-reached", "void pick();", "KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE load"],
  ])(
    "places a value use in a %s class as in the equivalent helper function",
    async (_label, client, expected) => {
      const app = `export function App() { void outer(); ${client} return <div>ok</div>; }\n`;
      const asFunction = `${LOAD}\nfunction pick() { return load; }\nasync function outer(): Promise<number> { "use server"; return pick()(); }\n${app}`;
      const asClass = `${LOAD}\nclass Pick { run() { return load; } }\nasync function outer(): Promise<number> { "use server"; return new Pick().run()(); }\n${app.replace("pick()", "new Pick().run()")}`;
      expect(await valueUse(asFunction)).toBe(expected);
      expect(await valueUse(asClass)).toBe(expected);
    },
    60_000,
  );

  test("a value use in a static field initializer runs at module evaluation", async () => {
    expect(
      await valueUse(
        `${LOAD}\nclass Pick { static held = load; }\nasync function outer(): Promise<number> { "use server"; return Pick.held(); }\nexport function App() { void outer(); return <div>ok</div>; }\n`,
      ),
    ).toBe("KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE load");
  }, 60_000);
});

// Stock Solid's server accepts a query's GET request only after a `GET(fn)` or `query(fn)` call in
// a module it loaded has run; a client-mode server loads only the function's own module. A query
// source from another module therefore declares GET at its definition.
describe("query sources from another module declare GET at their definition", () => {
  const ROUTER = 'import { action, query } from "@solidjs/router";';
  const GET_IMPORT = 'import { GET } from "@solidjs/web/server-functions";';
  const PLAIN =
    'export async function listTasks(): Promise<string> { "use server"; return "ok"; }\n';
  const ARROW = `${GET_IMPORT}\nexport const listTasks = GET(async (): Promise<string> => { "use server"; return "ok"; });\n`;
  const NAMED = `${GET_IMPORT}\nexport const listTasks = GET(async function listTasks(): Promise<string> { "use server"; return "ok"; });\n`;
  const APP = "export function App() { return <p>{tasks()}</p>; }";
  const page = (...lines: string[]) => [ROUTER, GET_IMPORT, ...lines, APP, ""].join("\n");
  const derive = (files: ProjectSource) =>
    deriveProject(files, { routing: undefined, artifactPins: PINS });
  const refusal = (
    source: string,
    use: string,
    at: string,
    declaringPath = "app/ops.ts",
    path = "app/main.tsx",
  ) => {
    const start = source.indexOf(use) + use.indexOf(at);
    const params = {
      reason: "cross-module-without-get",
      name: "listTasks",
      declaringPath,
      path,
      start,
      end: start + at.length,
    };
    return {
      code: "KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION",
      fault: "user",
      params,
      repair: { id: "declare-get-at-definition", params },
    };
  };

  test.each([
    ["a query declaration", 'const tasks = query(listTasks, "tasks");'],
    [
      "a withLiveRefresh(query(...)) declaration",
      'const tasks = withLiveRefresh(query(listTasks, "tasks"));',
    ],
    ["a query call no census owns", 'const tasks = () => query(listTasks, "tasks")();'],
  ])(
    "refuses a plain server function of another module as the source of %s",
    async (_label, declaration) => {
      const source = page(
        'import { withLiveRefresh } from "karst/reactive-data";',
        'import { listTasks } from "./ops";',
        declaration,
      );
      const caught = await derive([
        { path: "app/ops.ts", source: PLAIN },
        { path: "app/main.tsx", source },
      ]).catch((error: unknown) => error);
      expect(caught).toMatchObject(refusal(source, "query(listTasks", "listTasks"));
      expect((caught as Error).message).toContain(
        'Declare it in app/ops.ts as `export const listTasks = GET(async () => { "use server"; ... })`',
      );
    },
    60_000,
  );

  test('refuses a "use server" module source and says to move it', async () => {
    const source = page(
      'import { listTasks } from "./ops";',
      'const tasks = query(listTasks, "tasks");',
    );
    const caught = await derive([
      {
        path: "app/ops.ts",
        source:
          '"use server";\nexport async function listTasks(): Promise<string> { return "ok"; }\n',
      },
      { path: "app/main.tsx", source },
    ]).catch((error: unknown) => error);
    expect(caught).toMatchObject(refusal(source, "query(listTasks", "listTasks"));
    expect((caught as Error).message).toContain(
      'Move it from app/ops.ts to a module without the "use server" directive',
    );
  }, 60_000);

  test.each([
    ["a call-site GET(...) query source", 'const tasks = query(GET(listTasks), "tasks");'],
    [
      "a GET(...) wrapper const",
      'const listed = GET(listTasks);\nconst tasks = query(listed, "tasks");',
    ],
    [
      "a direct GET(...) call",
      'const tasks = () => "";\nexport async function load() { return GET(listTasks)(); }',
    ],
  ])(
    "refuses %s over a server function of another module",
    async (_label, body) => {
      const source = page('import { listTasks } from "./ops";', body);
      await expect(
        derive([
          { path: "app/ops.ts", source: PLAIN },
          { path: "app/main.tsx", source },
        ]),
      ).rejects.toMatchObject(refusal(source, "GET(listTasks)", "listTasks"));
    },
    60_000,
  );

  test.each([
    ["a call-site S.GET(...) query source", 'const tasks = query(S.GET(listTasks), "tasks");'],
    [
      "a direct S.GET(...) call",
      'const tasks = () => "";\nexport async function load() { return S.GET(listTasks)(); }',
    ],
  ])(
    "refuses %s of a namespace import over a server function of another module",
    async (_label, body) => {
      const source = [
        ROUTER,
        'import * as S from "@solidjs/web/server-functions";',
        'import { listTasks } from "./ops";',
        body,
        APP,
        "",
      ].join("\n");
      await expect(
        derive([
          { path: "app/ops.ts", source: PLAIN },
          { path: "app/main.tsx", source },
        ]),
      ).rejects.toMatchObject(refusal(source, "S.GET(listTasks)", "listTasks"));
    },
    60_000,
  );

  test.each([
    [
      "a call-site GET(...) query source",
      'const tasks = query(GET(listTasks), "tasks");',
      "`query(listTasks, key)`",
    ],
    [
      "a direct GET(...) call",
      'const tasks = () => "";\nexport async function load() { return GET(listTasks)(); }',
      "`listTasks()`",
    ],
  ])(
    "refuses %s over a GET(...) definition of another module and says to drop the call-site GET",
    async (_label, body, repair) => {
      const source = page('import { listTasks } from "./ops";', body);
      const caught = await derive([
        { path: "app/ops.ts", source: ARROW },
        { path: "app/main.tsx", source },
      ]).catch((error: unknown) => error);
      const expected = refusal(source, "GET(listTasks)", "listTasks");
      expect(caught).toMatchObject({
        ...expected,
        code: "KST_QUERY_SOURCE_GET_AT_CALL_SITE",
        repair: { ...expected.repair, id: "drop-call-site-get" },
      });
      const message = (caught as Error).message;
      expect(message).toContain("already declared with GET(...) at its definition");
      expect(message).toContain(`Drop the call-site GET: ${repair}`);
      expect(message).not.toContain("Declare it in");
    },
    60_000,
  );

  test("refuses a GET(...) in a third module over the function's module", async () => {
    const get = `${GET_IMPORT}\nimport { listTasks as read } from "./ops";\nexport const listTasks = GET(read);\n`;
    await expect(
      derive([
        { path: "app/ops.ts", source: PLAIN },
        { path: "app/get.ts", source: get },
        {
          path: "app/main.tsx",
          source: page(
            'import { listTasks } from "./get";',
            'const tasks = query(listTasks, "tasks");',
          ),
        },
      ]),
    ).rejects.toMatchObject(refusal(get, "GET(read)", "read", "app/ops.ts", "app/get.ts"));
  }, 60_000);

  test.each([
    ["an arrow", ARROW, 'const tasks = query(listTasks, "tasks");'],
    ["a named function expression", NAMED, 'const tasks = query(listTasks, "tasks");'],
    [
      "an arrow under withLiveRefresh",
      ARROW,
      'const tasks = withLiveRefresh(query(listTasks, "tasks"));',
    ],
  ])(
    "admits a cross-module source declared with GET(...) over %s at its definition",
    async (_label, ops, declaration) => {
      const project = await derive([
        { path: "app/ops.ts", source: ops },
        {
          path: "app/main.tsx",
          source: page(
            'import { withLiveRefresh } from "karst/reactive-data";',
            'import { listTasks } from "./ops";',
            declaration,
          ),
        },
      ]);
      expect(project.nativeRouterQueries!.queries.map((row) => row.routerKey)).toEqual(["tasks"]);
    },
    60_000,
  );

  test("the arrow and named GET(...) forms derive the same query", async () => {
    const queryOf = async (ops: string) => {
      const project = await derive([
        { path: "app/ops.ts", source: ops },
        {
          path: "app/main.tsx",
          source: page(
            'import { listTasks } from "./ops";',
            'const tasks = query(listTasks, "tasks");',
          ),
        },
      ]);
      return project.nativeRouterQueryReferences!.serverReferences.map((row) => row.callableId);
    };
    expect(await queryOf(NAMED)).toEqual(await queryOf(ARROW));
    for (const ops of [ARROW, NAMED]) {
      const { client } = await emittedClient([
        { path: "app/ops.ts", source: ops.replace('return "ok"', "return String(7_340_291)") },
        {
          path: "app/main.tsx",
          source: page(
            'import { listTasks } from "./ops";',
            'const tasks = query(listTasks, "tasks");',
          ),
        },
      ]);
      expect(client).not.toContain("7_340_291");
      expect(unboundEmittedNames(client)).toEqual([]);
    }
  }, 120_000);

  // The definition is the named server function `listTasks`: a direct call binds Karst's operation
  // reference and `query(listTasks, key)` the Router query binder; no client code calls `GET`,
  // whose stock client would send its own request past Karst's transport.
  test.each([
    ["a named GET import", GET_IMPORT, "GET(async (): Promise<string> =>"],
    [
      "an aliased GET import",
      'import { GET as get } from "@solidjs/web/server-functions";',
      "get(async (): Promise<string> =>",
    ],
    [
      "a namespace GET member",
      'import * as S from "@solidjs/web/server-functions";',
      "S.GET(async (): Promise<string> =>",
    ],
    ["a named function expression", GET_IMPORT, "GET(async function listTasks(): Promise<string>"],
  ])(
    "emits a client of a GET(...) definition through %s without a GET call",
    async (_label, importLine, head) => {
      const { project, app } = await emittedClient([
        {
          path: "app/ops.ts",
          source:
            `${importLine}\nexport const listTasks = ${head} { "use server"; return String(7_340_291); });\n` +
            'export function label(): string { return "badge"; }\n',
        },
        {
          path: "app/main.tsx",
          source: [
            ROUTER,
            'import { label, listTasks } from "./ops";',
            'const tasks = query(listTasks, "tasks");',
            "export function App() { void listTasks(); return <p>{label() + tasks()}</p>; }",
            "",
          ].join("\n"),
        },
      ]);
      const [query] = project.nativeRouterQueryReferences!.serverReferences;
      expect(query).toMatchObject({ modulePath: "app/ops.ts", callableId: "app/ops.ts#listTasks" });
      const [operation] = project.nativeServerReferences!.references;
      expect(project.nativeServerReferences!.references).toEqual([
        expect.objectContaining({ modulePath: "app/ops.ts", callableId: "app/ops.ts#listTasks" }),
      ]);
      expect(app).toContain("badge");
      expect(app).not.toContain("7_340_291");
      // The module's other client code keeps its value imports, as for any import a server body
      // alone reads; nothing calls `GET`.
      expect(app).not.toMatch(/\b(?:GET|get|S\.GET)\(/u);
      expect(unboundEmittedNames(app)).toEqual([]);
      const binding = /(listTasks\$[0-9a-f]{32}) = \(function \(bind\)/u.exec(app);
      expect(app).toContain(`void ${binding![1]}()`);
      expect(app).toContain(`bind({"callableKey":${JSON.stringify(callableKeyOf(operation!))}})`);
      expect(app).toContain(`"sourceCallableKey":${JSON.stringify(callableKeyOf(query!))}`);
      expect(app).toContain("client._$bindNativeRouterQuery");
    },
    60_000,
  );

  test.each([
    [
      "an inline source",
      'const tasks = query(async (): Promise<string> => { "use server"; return "ok"; }, "tasks");',
    ],
    ["a same-module server function", `${PLAIN}const tasks = query(listTasks, "tasks");`],
    ["a same-module GET(...) source", `${PLAIN}const tasks = query(GET(listTasks), "tasks");`],
  ])(
    "admits %s",
    async (_label, body) => {
      const project = await derive([{ path: "app/main.tsx", source: page(body) }]);
      expect(project.nativeRouterQueries!.queries.map((row) => row.routerKey)).toEqual(["tasks"]);
    },
    60_000,
  );

  test("admits an action over a plain server function of another module", async () => {
    const project = await derive([
      { path: "app/ops.ts", source: PLAIN },
      {
        path: "app/main.tsx",
        source: [
          ROUTER,
          'import { listTasks } from "./ops";',
          'const run = action(listTasks, "run");',
          'export function App() { return <form method="post" action={run}></form>; }',
          "",
        ].join("\n"),
      },
    ]);
    expect(project.nativeRouterActions!.actions).toHaveLength(1);
  }, 60_000);

  test.each([
    [
      "a server function binding",
      'async function readTasks(): Promise<string> { return "ok"; }\nexport const listTasks = GET(readTasks);',
    ],
    [
      "an inline server arrow",
      'export const listTasks = GET(async (): Promise<string> => { "use server"; return "ok"; });',
    ],
  ])(
    'refuses a "use server" module export initialized by GET(...) over %s',
    async (_label, body) => {
      await expect(
        derive([
          { path: "app/ops.ts", source: `"use server";\n${GET_IMPORT}\n${body}\n` },
          {
            path: "app/main.tsx",
            source: page(
              'import { listTasks } from "./ops";',
              'const tasks = query(listTasks, "tasks");',
            ),
          },
        ]),
      ).rejects.toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
        message: expect.stringContaining('GET(...) cannot wrap a "use server" module export'),
        repair: {
          id: "fix-server-operation",
          params: { declaration: "listTasks", modulePath: "app/ops.ts" },
        },
      });
    },
    60_000,
  );

  // A named function expression is admitted at a `GET(...)` definition only, not as an inline source.
  test("refuses a named function expression as an inline query source", async () => {
    await expect(
      derive([
        {
          path: "app/main.tsx",
          source: page(
            'const tasks = query(async function again(n: number): Promise<number> { "use server"; return n > 0 ? again(n - 1) : 0; }, "tasks");',
          ),
        },
      ]),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      message: expect.stringContaining(
        'inline server function must be an arrow or anonymous function with a "use server" body',
      ),
    });
  }, 60_000);
});

// The action declaration's content id is the same in both files; the projection id commits the
// module, so each action keeps its own file's server function (#1120).
test("admits the same action declaration in two files, each over its own server function", async () => {
  const operations = (tag: string) => `import { action } from "@solidjs/router";
async function save(value: string): Promise<string> { "use server"; return "${tag}:" + value; }
export const saveNav = action(save, "saveNav");
`;
  const sources: ProjectSource = [
    { path: "app/dashboard/operations.ts", source: operations("dashboard") },
    { path: "app/tasks/operations.ts", source: operations("tasks") },
    {
      path: "app/main.tsx",
      source: `import { saveNav } from "./dashboard/operations";
import { saveNav as saveTask } from "./tasks/operations";
export function App() { return <main><button onClick={() => saveNav("a")}>a</button><button onClick={() => saveTask("b")}>b</button></main>; }
`,
    },
  ];
  const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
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
  const referenceModule = new Map(
    admitted.operations.serverReferences.map((row) => [row.serverReferenceId, row.modulePath]),
  );
  const roots = project.nativeRouterActions!.roots;
  expect(new Set(roots.map((root) => root.declarationId)).size).toBe(1);
  expect(admitted.operations.actions).toHaveLength(2);
  expect(new Set(admitted.operations.actions.map((row) => row.declarationSiteId)).size).toBe(1);
  // Each action root dispatches the server function of its own module.
  expect(
    roots.map((root) => [root.modulePath, referenceModule.get(root.serverReferenceId)]).sort(),
  ).toEqual([
    ["app/dashboard/operations.ts", "app/dashboard/operations.ts"],
    ["app/tasks/operations.ts", "app/tasks/operations.ts"],
  ]);
  // The emitted client binds each module's action to that module's projection and reference.
  const client = await emittedClient(sources);
  const referenceOf = new Map(
    admitted.operations.serverReferences.map((row) => [row.serverReferenceId, row]),
  );
  for (const root of roots) {
    expect(client.client).toContain(
      JSON.stringify({
        actionProjectionId: root.actionProjectionId,
        declarationSiteId: root.declarationId,
        callableKey: callableKeyOf(referenceOf.get(root.serverReferenceId)!),
      }),
    );
    expect(client.client).not.toContain(root.serverReferenceId);
  }
}, 120_000);

describe("complete native Solid data-operation artifact", () => {
  test("joins all producer lanes into one admitted canonical ReleaseImage entry", async () => {
    const { input } = await completeT4dFixture();
    const artifact = assembleNativeSolidDataOperations(input);

    expect(artifact.entry.key).toBe(NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY);
    expect(
      nativeSolidDataOperationsServingBytesV1(nativeSolidDataOperationsEntryBytesOf(artifact)),
    ).toEqual(encodeNativeSolidDataOperations(artifact.operations));
    expect(artifact.operations.serverReferences).toHaveLength(2);
    expect(artifact.operations.queries).toHaveLength(1);
    expect(artifact.operations.actions).toHaveLength(1);
    expect(artifact.operations.routes).toHaveLength(1);
    expect(new Set(artifact.operations.exports.map((row) => row.side))).toEqual(
      new Set(["server"]),
    );
    expect(Object.isFrozen(artifact)).toBe(true);
    expect(Object.isFrozen(artifact.operations)).toBe(true);
    expect(artifact.entry).not.toHaveProperty("bytes");
    nativeSolidDataOperationsEntryBytesOf(artifact).fill(255);
    expect(
      nativeSolidDataOperationsServingBytesV1(nativeSolidDataOperationsEntryBytesOf(artifact)),
    ).toEqual(encodeNativeSolidDataOperations(artifact.operations));
  });

  test("derives exports from emission plans independent of producer discovery order", async () => {
    const { input } = await completeT4dFixture();
    const left = assembleNativeSolidDataOperations(input);
    const right = assembleNativeSolidDataOperations({
      ...input,
      operationReferences: {
        ...input.operationReferences,
        references: Object.freeze([...input.operationReferences.references].reverse()),
        bindings: Object.freeze([...input.operationReferences.bindings].reverse()),
      },
      queryReferences: Object.freeze([...input.queryReferences].reverse()),
      routerActions: {
        ...input.routerActions,
        emission: Object.freeze([...input.routerActions.emission].reverse()),
      },
    });
    expect(nativeSolidDataOperationsEntryBytesOf(right)).toEqual(
      nativeSolidDataOperationsEntryBytesOf(left),
    );
    expect(right.operations).toEqual(left.operations);
  });

  test("publishes the canonical index and exact module closure through the ReleaseImage builder", async () => {
    const { project, input } = await completeT4dFixture();
    const admitted = assembleNativeSolidDataOperations(input);
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(
      moduleStatements(carrier.module.nf)
        .filter((node) => node.kind === "SideEffectImport")
        .map(importTargetOf),
    ).toEqual([{ kind: "project", target: "app/main.css" }]);
    // The server projection omits the CSS import by its node target.
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-t4d",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
        serverOperations: project.serverOperations,
        nativeSolidDataOperations: admitted,
      },
    });
    const inlineReference = admitted.operations.serverReferences.find((reference) =>
      reference.exportName.startsWith("_$server_"),
    )!;
    const serverSource = Object.values(artifact.serverModules ?? {}).join("\n");
    expect(artifact.routes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: inlineReference.callableId,
          handler: expect.objectContaining({ export: inlineReference.exportName }),
        }),
      ]),
    );
    expect(serverSource).toContain(`export async function ${inlineReference.exportName}() {`);
    expect(serverSource).toContain(
      `export const save = action(${inlineReference.exportName}, "save");`,
    );
    expect(serverSource.match(/return "saved:" \+ String\(shared\);/gu)).toHaveLength(1);
    expect(serverSource).toContain("let shared = 0;");
    expect(serverSource).not.toContain("main.css");
    expect(serverSource).not.toContain('"use server"');
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: PINS,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    expect([...selected.operationCatalog.keys()]).toEqual(
      project.serverOperations!.map((operation) => operation.callableId).sort(),
    );
    const substitutedOperations = {
      ...admitted.operations,
      serverReferences: admitted.operations.serverReferences.map((reference) =>
        reference.serverReferenceId === inlineReference.serverReferenceId
          ? { ...reference, exportName: `${reference.exportName}_stale` }
          : reference,
      ),
    };
    const substitutedArtifact = {
      ...artifact,
      nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
        admitNativeSolidDataOperationsArtifact(substitutedOperations),
      ),
    };
    await expect(
      admitSelectedArtifactForServing({
        artifact: substitutedArtifact,
        authority: {
          releaseImageId: await releaseImageIdOfArtifact(substitutedArtifact),
          artifactPins: PINS,
          runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
        },
      }),
    ).rejects.toThrow(/native Solid data operations|operation row|reference/iu);
    const layout = serializeServedArtifactLayout(artifact);
    const nativeEntries = layout.filter((row) => row.key.startsWith("native-solid/"));
    const index = nativeSolidDataOperationsEntryBytesOf(admitted);
    const parts = nativeSolidDataOperationsPiecesV1(index);
    expect(nativeEntries).toEqual([
      {
        key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
        bytes: copyNativeSolidDataOperationsEntryV1(index),
      },
      ...parts.map((part) => ({
        key: nativeSolidDataOperationsPieceEntryKeyV1(part.id),
        bytes: part.bytes,
      })),
    ]);
    const manifest = await releaseImageManifestOf(artifact, layout);
    expect(manifest.entries.filter((row) => row.key.startsWith("native-solid/"))).toEqual(
      [
        {
          key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
          digest: await hashReleaseImageEntryBytes(index),
        },
        ...parts.map((part) => ({
          key: nativeSolidDataOperationsPieceEntryKeyV1(part.id),
          digest: part.id,
        })),
      ].sort((left, right) => left.key.localeCompare(right.key)),
    );
    expect(await releaseImageIdOf(manifest)).toMatch(/^b3:/u);
    expect(artifact).not.toHaveProperty("nativeSolidDataOperationsManifest");

    const forged = {
      operations: admitted.operations,
      entry: { key: NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY, bytes: [1, 2, 3] },
    } as unknown as typeof admitted;
    await expect(
      buildPartitionedVersionArtifact({
        project,
        tenantId: "tenant-t4d-forged",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: {
          modulePath: carrier.path,
          imports: carrier.imports,
          nativeSolidDataOperations: forged,
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "roster-disagreement",
      at: "admitted-artifact",
    });

    const root = await mkdtemp(join(tmpdir(), "karst-t4d-artifact-"));
    try {
      const store = new FsArtifactStore(root);
      const publishedId = await store.publish(artifact);
      const stored = await store.get("tenant-t4d", artifact.v);
      expect(stored.nativeSolidDataOperations).toEqual(
        nativeSolidDataOperationsEntryBytesOf(admitted),
      );
      expect(await store.imageOf("tenant-t4d", artifact.v)).toBe(publishedId);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("runs styled nested query/action directives through compiler and selected host with one module cell", async () => {
    const sources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import "./main.css";',
          'import { action, query } from "@solidjs/router";',
          "let shared = 10;",
          "export function App() {",
          "  const read = query(async function (label: string): Promise<string> {",
          '    "use server";',
          '    return "server:" + label;',
          '  }, "nested-read");',
          "  const save = action(async function (delta: number): Promise<number> {",
          '    "use server";',
          '    if (delta < 0) throw new Error("negative");',
          "    shared = shared + delta;",
          "    return shared;",
          '  }, "nested-save");',
          '  return <button onClick={() => void save(1)}>{read("value")}</button>;',
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    const tree = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App",
    });
    const admitted = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: tree,
      routerActions: project.nativeRouterActions!,
    });
    const carrier = project.files[0]!;
    expect(
      moduleStatements(carrier.module.nf)
        .filter((node) => node.kind === "SideEffectImport")
        .map(importTargetOf),
    ).toEqual([{ kind: "project", target: "app/main.css" }]);
    expect(admitted.operations.serverReferences.map((row) => row.transport).sort()).toEqual([
      "operation",
      "query",
    ]);
    // The component-scoped query is a managed record located by occurrence; no server module
    // binds it, so the artifact has no export row for it and the worker installs no producer.
    const [nested] = admitted.operations.queries;
    expect(admitted.operations.queries).toEqual([
      expect.objectContaining({
        exportName: "read",
        routerKey: "nested-read",
        declarationOccurrencePath: "root.3.2.0",
      }),
    ]);
    expect(
      admitted.operations.exports.filter((row) => row.projectionId === nested!.queryId),
    ).toEqual([]);

    const normalized = await normalizeNativeProject(sources);
    let client = "";
    await compileRevisionImage({
      project: normalized,
      projectId: "project-nested-runtime",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      ports: {
        publish: async (modules) => {
          client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
          return { imageId: asReleaseImageId(`b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
        },
      },
    });
    for (const reference of admitted.operations.serverReferences) {
      expect(client).toContain(callableKeyOf(reference));
      expect(client).not.toContain(reference.serverReferenceId);
    }
    expect(client).not.toContain('return "server:" + label');
    expect(client).not.toContain("shared = shared + delta");

    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-nested-runtime",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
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
    const serverSource = Object.values(artifact.serverModules ?? {}).join("\n");
    expect(serverSource).toContain("let shared = 10;");
    expect(serverSource).not.toContain("main.css");
    const root = await mkdtemp(join(tmpdir(), "karst-nested-runtime-"));
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: artifact.tenantId,
      deadlineMs: 2_000,
    });
    const invokeReference = async (transport: "operation" | "query", args: readonly unknown[]) => {
      const reference = admitted.operations.serverReferences.find(
        (row) => row.transport === transport,
      )!;
      const route = artifact.routes.find(
        (row) => row.path === serverRoutePathOf(reference.callableId),
      )!;
      if (route.handler.kind !== "module") throw new Error("expected module route");
      return executor.invoke(imageId, route.handler.id, args, {
        event: {
          url: "http://karst.test/_server",
          method: transport === "query" ? "GET" : "POST",
          headers: [],
        },
      });
    };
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
      await expect(invokeReference("query", ["before"])).resolves.toBe("server:before");
      await expect(invokeReference("operation", [2])).resolves.toBe(12);
      await expect(invokeReference("query", ["after"])).resolves.toBe("server:after");
      await expect(invokeReference("operation", [-1])).rejects.toThrow("negative");
      await expect(invokeReference("query", ["settled"])).resolves.toBe("server:settled");
      await expect(invokeReference("operation", [2])).resolves.toBe(14);
    } finally {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  // A query source from another module declares GET at its definition; both function forms serve.
  // The server module emits the definition without its `GET` call, which Solid's server-side `GET`
  // would refuse for a function its own compiler did not register.
  test.each([
    [
      "an arrow",
      'async (label: string): Promise<string> => { "use server"; return "server:" + label; }',
    ],
    [
      "a named function expression",
      'async function read(label: string): Promise<string> { "use server"; return "server:" + label; }',
    ],
  ])(
    "runs another module's GET(...) query source over %s on the selected host",
    async (_label, fn) => {
      const sources: ProjectSource = [
        {
          path: "app/server.ts",
          source: `import { GET } from "@solidjs/web/server-functions";\nexport const read = GET(${fn});\n`,
        },
        {
          path: "app/main.tsx",
          source: [
            'import { query } from "@solidjs/router";',
            'import { read } from "./server";',
            'export const reads = query(read, "reads");',
            'export function App() { return <p>{reads("value")}</p>; }',
            "",
          ].join("\n"),
        },
      ];
      const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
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
      const [reference] = admitted.operations.serverReferences;
      expect(admitted.operations.serverReferences).toEqual([
        expect.objectContaining({ transport: "query", modulePath: "app/server.ts" }),
      ]);
      const carrier = project.files.find((file) => file.path === "app/server.ts")!;
      const artifact = await buildPartitionedVersionArtifact({
        project,
        tenantId: "tenant-export-const-query",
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
      const root = await mkdtemp(join(tmpdir(), "karst-export-const-query-"));
      const executor = new ModuleExecutor({
        artifactRoot: root,
        tenantId: artifact.tenantId,
        deadlineMs: 2_000,
      });
      const route = artifact.routes.find(
        (row) => row.path === serverRoutePathOf(reference!.callableId),
      )!;
      if (route.handler.kind !== "module") throw new Error("expected module route");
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
          executor.invoke(imageId, route.handler.id, ["value"], {
            event: { url: "http://karst.test/_server", method: "GET", headers: [] },
          }),
        ).resolves.toBe("server:value");
      } finally {
        await executor.disposeAll();
        await rm(root, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test("runs a component-scoped live query's inline source that reads currentUser on the selected host", async () => {
    const sources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { currentUser } from "karst/auth";',
          "export function App() {",
          "  const read = withLiveRefresh(query(async (label: string): Promise<string> => {",
          '    "use server";',
          "    const user = currentUser();",
          '    return "server:" + label + ":" + (user === null ? "anonymous" : user.id);',
          '  }, "App i:1/"));',
          '  return <p>{read("value")}</p>;',
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    const tree = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App",
    });
    const admitted = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: tree,
      routerActions: project.nativeRouterActions!,
    });
    expect(admitted.operations.queries).toEqual([
      expect.objectContaining({
        exportName: "read",
        routerKey: "App i:1/",
        declarationOccurrencePath: "root.3.2.0",
      }),
    ]);
    const [reference] = admitted.operations.serverReferences;
    expect(admitted.operations.serverReferences).toEqual([
      expect.objectContaining({ transport: "query" }),
    ]);
    const client = await compiledClient(sources, project);
    expect(client).toContain(callableKeyOf(reference!));
    expect(client).not.toContain(reference!.serverReferenceId);
    expect(client).not.toContain('user === null ? "anonymous"');

    const carrier = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-nested-live",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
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
    const root = await mkdtemp(join(tmpdir(), "karst-nested-live-"));
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: artifact.tenantId,
      deadlineMs: 2_000,
    });
    const route = artifact.routes.find(
      (row) => row.path === serverRoutePathOf(reference!.callableId),
    )!;
    if (route.handler.kind !== "module") throw new Error("expected module route");
    const handlerId = route.handler.id;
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
      const invoke = (
        label: string,
        currentUser: { readonly id: string; readonly name: string; readonly email: string } | null,
      ) =>
        executor.invoke(imageId, handlerId, [label], {
          event: { url: "http://karst.test/_server", method: "GET", headers: [] },
          currentUser,
        });
      await expect(
        invoke("value", { id: "user-1", name: "User", email: "user@example.test" }),
      ).resolves.toBe("server:value:user-1");
      await expect(invoke("again", null)).resolves.toBe("server:again:anonymous");
    } finally {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("runs an object-contained directive function through compiler and selected host", async () => {
    const sources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          "const operations = {",
          "  execute: async function (value: string): Promise<string> {",
          '    "use server";',
          '    return "object:" + value;',
          "  },",
          "};",
          "export function App() {",
          '  return <button onClick={() => void operations.execute("client")}>run</button>;',
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    expect(project.nativeServerReferences!.references).toHaveLength(1);
    const reference = project.nativeServerReferences!.references[0]!;
    expect(reference.transport).toBe("operation");

    const tree = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App",
    });
    const admitted = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: tree,
      routerActions: project.nativeRouterActions!,
    });
    const normalized = await normalizeNativeProject(sources);
    let client = "";
    await compileRevisionImage({
      project: normalized,
      projectId: "project-object-directive-runtime",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      ports: {
        publish: async (modules) => {
          client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
          return { imageId: asReleaseImageId(`b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
        },
      },
    });
    expect(client).toContain(callableKeyOf(reference));
    expect(client).not.toContain(reference.serverReferenceId);
    expect(client).not.toContain('return "object:" + value');

    const carrier = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-object-directive-runtime",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: {
        modulePath: carrier.path,
        imports: carrier.imports,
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
    const root = await mkdtemp(join(tmpdir(), "karst-object-directive-runtime-"));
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
        executor.invoke(imageId, route.handler.id, ["host"], {
          event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        }),
      ).resolves.toBe("object:host");
    } finally {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("runs a module-directed exported arrow through selected host by its evaluated binding", async () => {
    const sources: ProjectSource = [
      {
        path: "app/api.ts",
        source: [
          '"use server";',
          "let calls = 0;",
          "export const execute = async (value: string): Promise<string> => {",
          "  calls += 1;",
          '  return String(calls) + ":" + value;',
          "};",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { execute } from "./api";',
          "export function App() {",
          '  return <button onClick={() => void execute("client")}>run</button>;',
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
    const reference = project.nativeServerReferences!.references[0]!;
    const tree = deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App",
    });
    const admitted = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: tree,
      routerActions: project.nativeRouterActions!,
    });
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-module-arrow-runtime",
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
    const routeHandlerId = route.handler.id;
    const serverSource = Object.values(artifact.serverModules ?? {}).join("\n");
    expect(serverSource).toContain("export const execute = async");
    const root = await mkdtemp(join(tmpdir(), "karst-module-arrow-runtime-"));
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
      const invoke = (value: string) =>
        executor.invoke(imageId, routeHandlerId, [value], {
          event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        });
      await expect(invoke("first")).resolves.toBe("1:first");
      await expect(invoke("second")).resolves.toBe("2:second");
    } finally {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("compilation exposes only the admitted result and refuses omission before publish", async () => {
    const { project, input, sources } = await completeT4dFixture();
    const admittedOperations = assembleNativeSolidDataOperations(input).operations;
    const normalized = await normalizeNativeProject(sources);
    let publishedEntry: string | undefined;
    let publishedCode = "";
    const imageId = asReleaseImageId(`b3:7${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`);
    await compileRevisionImage({
      project: normalized,
      projectId: "project-t4d-complete",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      ports: {
        publish: async (modules, admitted) => {
          publishedEntry = admitted?.entry.key;
          publishedCode = modules
            .map((module) => new TextDecoder().decode(module.bytes))
            .join("\n");
          return { imageId };
        },
      },
    });
    expect(publishedEntry).toBe(NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY);
    const read = admittedOperations.reads[0]!;
    expect(publishedCode).toContain(
      JSON.stringify({
        settlement: read.settlement,
        activeLeafRouteIds: admittedOperations.activeView
          .filter((row) => row.queryUseSiteId === read.queryUseSiteId)
          .map((row) => row.leafRouteId),
      }),
    );

    let publishCalls = 0;
    await expect(
      compileRevisionImage({
        project: normalized,
        projectId: "project-t4d-omission",
        admittedServerReferences: project.nativeServerReferences,
        nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
        nativeRouterActions: {
          ...input.routerActions,
          emission: input.routerActions.emission.filter(
            (row) => !(row.kind === "action" && row.side === "client"),
          ),
        },
        clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
        ports: {
          publish: async () => {
            publishCalls += 1;
            return { imageId };
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
    });
    expect(publishCalls).toBe(0);
  }, 120_000);

  test("refuses a planted missing export row before exposing an entry", async () => {
    const { input } = await completeT4dFixture();
    const queryId = input.queryCensus.queries[0]!.queryId;
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        routerTree: {
          ...input.routerTree,
          emission: {
            ...input.routerTree.emission,
            queryReferences: input.routerTree.emission.queryReferences.filter(
              (row) => row.queryId !== queryId,
            ),
          },
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
        at: "query-projection-roster",
      }),
    );
  });

  test("does not treat duplicated client wrapper emission as host authority", async () => {
    const { input } = await completeT4dFixture();
    const baseline = assembleNativeSolidDataOperations(input);
    const duplicated = assembleNativeSolidDataOperations({
      ...input,
      routerActions: {
        ...input.routerActions,
        emission: Object.freeze([
          ...input.routerActions.emission,
          input.routerActions.emission[0]!,
        ]),
      },
    });
    expect(duplicated.operations).toEqual(baseline.operations);
  });

  test("refuses cross-lane query correlation failure", async () => {
    const { input } = await completeT4dFixture();
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        queryReferences: Object.freeze([
          {
            ...input.queryReferences[0]!,
            exportName: "planted-disagreement",
          },
        ]),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
      }),
    );
  });

  test("does not import client wrapper coordinates into host authority", async () => {
    const { input } = await completeT4dFixture();
    const action = input.routerActions.actions[0]!;
    const query = input.queryCensus.queries[0]!;
    const baseline = assembleNativeSolidDataOperations(input);
    const changed = assembleNativeSolidDataOperations({
      ...input,
      routerActions: {
        ...input.routerActions,
        emission: Object.freeze(
          input.routerActions.emission.map((row) =>
            row.kind === "action" && row.projectionId === action.actionProjectionId
              ? Object.freeze({
                  ...row,
                  modulePath: query.modulePath,
                  exportName: query.exportName,
                })
              : row,
          ),
        ),
      },
    });
    expect(changed.operations).toEqual(baseline.operations);
  });

  test("refuses extra operation bindings and action candidates that miss their exact root", async () => {
    const { input } = await completeT4dFixture();
    const binding = input.operationReferences.bindings[0]!;
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        operationReferences: {
          ...input.operationReferences,
          bindings: Object.freeze([
            ...input.operationReferences.bindings,
            Object.freeze({ ...binding, exportName: `${binding.exportName}Alias` }),
          ]),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
        at: expect.stringContaining("operation-binding"),
      }),
    );

    const action = input.routerActions.actions[0]!;
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        routerActions: {
          ...input.routerActions,
          actions: Object.freeze([
            {
              ...action,
              serverReferenceId: input.queryReferences[0]!.serverReferenceId,
            },
          ]),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
        at: expect.stringContaining("action-root"),
      }),
    );

    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        routerActions: {
          ...input.routerActions,
          actions: Object.freeze([
            {
              ...action,
              declarationSiteId: "planted-declaration-site",
            },
          ]),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
        at: expect.stringContaining("action-root"),
      }),
    );

    // An inline source's generated reference must live in the module its emission plan resolves.
    expect(input.routerActions.roots[0]!.sourceKind).toBe("inline");
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        routerActions: {
          ...input.routerActions,
          emission: Object.freeze(
            input.routerActions.emission.map((row) =>
              row.kind === "server-reference"
                ? Object.freeze({ ...row, modulePath: "app/elsewhere.ts" })
                : row,
            ),
          ),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
        at: `action-root:${action.actionProjectionId}:inline-reference`,
      }),
    );
  });

  test("mints a stable inline-query reference export and refuses a planted alias", async () => {
    const sources: ProjectSource = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          "export const todos = query(async (): Promise<string> => {",
          '  "use server";',
          '  return "ok";',
          '}, "todos");',
          "export function App() { const rows = todos(); return <div>{rows}</div>; }",
          "",
        ].join("\n"),
      },
    ];
    const [first, second] = await Promise.all([
      deriveProject(sources, { routing: undefined, artifactPins: PINS }),
      deriveProject(sources, { routing: undefined, artifactPins: PINS }),
    ]);
    const reference = first.nativeRouterQueryReferences!.serverReferences[0]!;
    const query = first.nativeRouterQueries!.queries[0]!;
    expect(reference.exportName).toBe(nativeDirectiveBindingName(reference.callableId));
    expect(reference.exportName).toBe(
      second.nativeRouterQueryReferences!.serverReferences[0]!.exportName,
    );
    expect(reference.exportName).not.toBe(query.exportName);

    await expect(
      deriveProject(
        [
          {
            path: "app/helper.ts",
            source: "export const helper = 1;\n",
          },
          {
            path: "app/main.tsx",
            source: [
              `import { helper as ${reference.exportName} } from "./helper";`,
              'import { query } from "@solidjs/router";',
              `const ${reference.exportName}_1 = 1;`,
              // The planted alias is read, so it is a value binding.
              `export const planted = ${reference.exportName};`,
              "export const todos = query(async (): Promise<string> => {",
              '  "use server";',
              '  return "ok";',
              '}, "todos");',
              "export function App() { const rows = todos(); return <div>{rows}</div>; }",
              "",
            ].join("\n"),
          },
        ],
        { routing: undefined, artifactPins: PINS },
      ),
    ).rejects.toThrow(/private directive binding .* collides with an authored binding/u);

    const routerTree = deriveNativeRouterTreeFromWitness({
      witness: first.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "app/main.tsx#App" as const,
    });
    const exactInput = {
      operationReferences: first.nativeServerReferences!,
      queryReferences: first.nativeRouterQueryReferences!.serverReferences,
      queryCensus: first.nativeRouterQueries!,
      routerTree,
      routerActions: first.nativeRouterActions!,
    };
    expect(() => assembleNativeSolidDataOperations(exactInput)).not.toThrow();
    expect(() =>
      assembleNativeSolidDataOperations({
        ...exactInput,
        queryReferences: Object.freeze([{ ...reference, exportName: query.exportName }]),
        queryCensus: {
          ...exactInput.queryCensus,
          sources: Object.freeze(
            exactInput.queryCensus.sources.map((row) =>
              row.serverReferenceId === reference.serverReferenceId
                ? Object.freeze({ ...row, exportName: query.exportName })
                : row,
            ),
          ),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
        at: expect.stringContaining("duplicate-export"),
      }),
    );
  });

  test("uses the typed incomplete-producer refusal", async () => {
    const { input } = await completeT4dFixture();
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        routerTree: undefined,
      } as unknown as typeof input),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "roster-disagreement",
      }),
    );
    expect(() =>
      assembleNativeSolidDataOperations({
        ...input,
        routerTree: undefined,
      } as unknown as typeof input),
    ).toThrow(NativeSolidDataOperationsError);
  });
});

/**
 * Classification reads more than a function name: a const alias, a server module's variable
 * export and a `GET(...)` of one all name a server source.
 */
describe("server source classification through aliases and GET(...)", () => {
  const E = new TextEncoder();
  const context = resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    ...(Object.fromEntries(
      [
        "parser-compiler",
        "catalog-contracts",
        "import-resolution",
        "correspondence-impact",
        "claim-extraction",
        "authority-input-derivation",
        "preparation-algorithm",
      ].map((kind) => [
        kind.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
        derivationAuthorityV1({
          revision: 1,
          kind: kind as Parameters<typeof derivationAuthorityV1>[0]["kind"],
          components: [
            { revision: 1, name: `${kind}-fixture`, version: "v1", bytes: E.encode(kind) },
          ],
        }),
      ]),
    ) as unknown as Omit<
      Parameters<typeof resolvedDerivationContextV1>[0],
      "revision" | "admissionConfiguration"
    >),
  });
  const prepared = (files: ProjectSource) =>
    deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: files.map((file) => ({
            path: file.path,
            kind: "module" as const,
            bytes: E.encode(file.source),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext: context,
      },
      new AbortController().signal,
    );
  const declarationKinds = (
    files: readonly { readonly path: string; readonly module: { readonly nf: NormNode } }[],
  ) =>
    files.flatMap((file) =>
      moduleStatements(file.module.nf)
        .filter(
          (statement) => statement.kind.startsWith("Router") || statement.kind === "CoreActionDecl",
        )
        .map((statement) => `${file.path} ${statement.kind}`),
    );
  const APP = `import { query } from "@solidjs/router";\nimport { listVisits } from "./visits";\n\nexport const visits = query(listVisits, "visits");\n`;
  const SERVER = `"use server";\nexport async function listVisits(): Promise<string[]> { return []; }\n`;

  test("a server source named through a const alias is server", async () => {
    const files = [
      {
        path: "src/App.ts",
        source: APP.replace("query(listVisits,", "query(visit,").replace(
          "\n\nexport const visits",
          "\nconst visit = listVisits;\nexport const visits",
        ),
      },
      { path: "src/visits.ts", source: SERVER },
    ];
    const result = await prepared(files);
    expect(declarationKinds(result.facts.derived.files)).toEqual([
      "src/App.ts RouterServerQueryDecl",
    ]);
  });

  // Every "use server" module export is already a server function; Solid's GET takes only a
  // server function reference, so the export cannot be built.
  test("a server module export initialized by GET(...) refuses KST_SERVER_FUNCTION_INVALID", async () => {
    const files = [
      { path: "src/App.ts", source: APP },
      {
        path: "src/visits.ts",
        source:
          `"use server";\nimport { GET } from "@solidjs/web/server-functions";\n` +
          `async function readVisits(): Promise<string[]> { return []; }\nexport const listVisits: () => Promise<string[]> = GET(readVisits);\n`,
      },
    ];
    await expect(prepared(files)).rejects.toMatchObject({
      message: expect.stringContaining(
        'KST_SERVER_FUNCTION_INVALID: server-operation admission refused: GET(...) cannot wrap a "use server" module export: "listVisits"',
      ),
    });
  });

  // A `GET(...)` argument follows a server module's variable export (`export const listVisits = impl`).
  const GET_IMPORT = 'import { GET } from "@solidjs/web/server-functions";\n';
  const ALIASED_SERVER =
    `"use server";\nasync function impl(): Promise<string[]> { return []; }\n` +
    "export const listVisits: () => Promise<string[]> = impl;\n";
  // The `GET(...)` runs only where `src/get.ts` runs, so it declares nothing for `src/visits.ts`.
  test("GET(...) of another module's server export refuses KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION", async () => {
    const get = `${GET_IMPORT}import { listVisits } from "./visits";\nexport const load = GET(listVisits);\n`;
    const files = [
      {
        path: "src/App.ts",
        source: APP.replace('{ listVisits } from "./visits"', '{ load } from "./get"').replace(
          "query(listVisits,",
          "query(load,",
        ),
      },
      { path: "src/get.ts", source: get },
      { path: "src/visits.ts", source: ALIASED_SERVER },
    ];
    const start = get.indexOf("GET(listVisits)") + 4;
    await expect(
      deriveProject(files, {
        routing: undefined,
        artifactPins: { programId: "program:todo", activationId: "activation:1" },
      }),
    ).rejects.toMatchObject({
      code: "KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION",
      params: {
        reason: "cross-module-without-get",
        name: "listVisits",
        declaringPath: "src/visits.ts",
        path: "src/get.ts",
        start,
        end: start + "listVisits".length,
      },
    });
  });

  test("an inline GET(...) of a server module's variable export is a server source", async () => {
    const files = [
      {
        path: "src/App.ts",
        source: `${GET_IMPORT}${APP.replace("query(listVisits,", "query(GET(listVisits),")}`,
      },
      { path: "src/visits.ts", source: ALIASED_SERVER },
    ];
    const result = await prepared(files);
    expect(declarationKinds(result.facts.derived.files)).toEqual([
      "src/App.ts RouterServerQueryDecl",
    ]);
  });
});
