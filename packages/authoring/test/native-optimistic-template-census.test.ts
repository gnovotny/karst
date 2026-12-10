import {
  nativeFactsViewV1,
  nfOccurrenceV1,
  normalizeProjectModules,
  type NormProject,
  type ProjectSource,
} from "@karst/nf-transform";
import {
  declarationLocalNames,
  forEachRuntimeChild,
  moduleStatements,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  deriveNativeOptimisticCandidatesV1,
  NativeOptimisticImmediateError,
  NativeOptimisticMappingError,
} from "../src/native-optimistic-template-census";
import type {
  DeriveNativeOptimisticMappingsInput,
  NativeOptimisticCandidatesV1,
} from "../src/native-optimistic-template-census";
import { describe, expect, test, vi } from "vitest";

const compilerPrograms = vi.hoisted(() => ({ count: 0, parsed: [] as string[] }));
vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript/typescript6")>();
  const compiler = new Proxy((actual as unknown as { default: typeof actual }).default, {
    get(target, property, receiver) {
      if (property === "createSourceFile")
        return (...args: Parameters<typeof target.createSourceFile>) => {
          compilerPrograms.parsed.push(args[0]);
          return target.createSourceFile(...args);
        };
      if (property !== "createProgram") return Reflect.get(target, property, receiver);
      return (...args: Parameters<typeof target.createProgram>) => {
        compilerPrograms.count += 1;
        return target.createProgram(...args);
      };
    },
  });
  return { ...actual, default: compiler };
});

const PREFIX = [
  'import { action, query } from "@solidjs/router";',
  'import { withOptimism, createOptimisticView } from "karst/reactive-data";',
  'async function readTasks(projectId: number) { "use server"; return [{ id: 1, title: "old", done: false }]; }',
  'async function createTask(projectId: number, title: string) { "use server"; return { id: 2 }; }',
  'const tasks = query(readTasks, "tasks");',
  'function App() { return createOptimisticView(tasks, () => [1], { key: "id" }); }',
];

async function fixture(
  update: string,
  extra = "",
  prefix: readonly string[] = PREFIX,
  separateAction = false,
  canonical = false,
): Promise<DeriveNativeOptimisticMappingsInput> {
  return censusInput(
    [
      ...prefix,
      ...(separateAction ? ['const existing = action(createTask, "create");'] : []),
      `const create = withOptimism(${separateAction ? "existing" : 'action(createTask, "create")'}, { updates: [${update}] });`,
      extra,
    ].join("\n"),
    canonical,
  );
}

const sourcesOf = new WeakMap<DeriveNativeOptimisticMappingsInput, ProjectSource>();
function sourceOf(input: DeriveNativeOptimisticMappingsInput, path = "app/data.ts"): string {
  return sourcesOf.get(input)!.find((row) => row.path === path)!.source;
}

/** The occurrence of the top-level statement of `path` declaring `name`. */
function declarationIndex(project: NormProject, path: string, name: string): number {
  const nf = project.files.find((file) => file.path === path)!.nf;
  return moduleStatements(nf).findIndex((statement) =>
    declarationLocalNames(statement).includes(name),
  );
}

async function censusInput(
  source: string,
  canonical = false,
  extraSources: ProjectSource = [],
): Promise<DeriveNativeOptimisticMappingsInput> {
  const sources = [{ path: "app/data.ts", source }, ...extraSources];
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const view = nativeFactsViewV1({
    files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const data = project.files.find((file) => file.path === "app/data.ts")!;
  const statements = moduleStatements(data.nf);
  const actionCall = view
    .calls("app/data.ts")
    .find(
      (call) =>
        call.native?.kind === "native" &&
        call.native.package === "@solidjs/router" &&
        call.native.export === "action",
    )?.occurrence;
  const actionRoot =
    actionCall === undefined ? undefined : view.targetAt("app/data.ts", actionCall.slice(0, 1));
  if (actionRoot !== undefined && actionRoot.kind !== "decl")
    throw new Error("action root has no declaration key");
  const topQuery = statements.find((node) => node.kind === "RouterServerQueryDecl");
  // Authorities as the query-reference projection mints them: per server-callable source of a query call.
  const querySources = project.files.flatMap((file) => {
    const queries = new Set(
      view
        .calls(file.path)
        .filter((call) => call.native?.kind === "query")
        .map((call) => call.occurrence.join(".")),
    );
    return view
      .argumentSites(file.path)
      .filter((site) => site.role === "server-callable" && queries.has(site.call.join(".")))
      .map((site) => site.target);
  });
  const querySource = querySources.find((target) => target.kind === "decl");
  const sourcePath = querySource?.kind === "decl" ? querySource.key.modulePath : "app/data.ts";
  const reference = (
    transport: "operation" | "query",
    declarationId: string,
    callableId: string,
    modulePath = "app/data.ts",
  ) => ({
    serverReferenceId: `${transport}-ref`,
    transport,
    callableId,
    declarationId,
    callableVersion: "v1",
    modulePath,
    exportName: callableId,
  });
  const operation = (
    declarationId: string,
    callableId: string,
    args: readonly object[],
    result: object,
  ) => ({
    declarationId,
    callableId,
    operationVersion: "v1",
    capabilityImports: [],
    contract: {
      callableId,
      version: "v1",
      args: { elements: args },
      result,
      meaning: callableId,
      effects: { direct: [], transitive: [] },
      authorization: { narrowing: [] },
      execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
      pins: { programId: "p", activationId: "a" },
    },
    projection: { kind: "nf" },
  });
  const input = {
    view,
    project,
    actionRoots:
      actionCall === undefined || actionRoot === undefined
        ? []
        : [
            {
              actionRootId: "action-site",
              key: actionRoot.key,
              within: [],
              declarationKind: "RouterServerActionDecl",
              declarationId: "action-decl",
              nfOccurrencePath: ["root", ...actionCall].join("."),
              parameters: [],
            },
          ],
    actionProjections: [
      {
        actionRootId: "action-site",
        declarationId: "action-decl",
        modulePath: "app/data.ts",
        exportName: "create",
        sourceKind: "named",
        sourceDeclarationId: "operation-decl",
        serverReferenceId: "operation-ref",
        actionProjectionId: "action-projection",
      },
    ],
    queryCensus: {
      queries: topQuery
        ? [
            {
              queryId: "query-id",
              queryVersion: "v1",
              declarationId: topQuery.id,
              sourceServerReferenceId: "query-ref",
              routerKey: "tasks",
              modulePath: "app/data.ts",
              exportName: "tasks",
            },
          ]
        : [],
      sources: [],
      bindings: [],
      uses: [],
    },
    queryAuthorities:
      querySource?.kind === "decl"
        ? [
            {
              target: querySource,
              nfOccurrencePath: `root.${declarationIndex(project, sourcePath, querySource.key.localName)}`,
              serverReferenceId: "query-ref",
            },
          ]
        : [],
    serverReferences: [
      reference("operation", "operation-decl", "createTask"),
      reference("query", "query-decl", "readTasks", sourcePath),
    ],
    serverOperations: [
      operation(
        "operation-decl",
        "createTask",
        canonical
          ? [{ kind: "canonical" }, { kind: "server-function-argument" }]
          : [{ kind: "number" }, { kind: "string" }],
        canonical
          ? { kind: "canonical" }
          : {
              kind: "union",
              variants: [
                { kind: "object", fields: { id: { kind: "number" } } },
                { kind: "object", fields: { ok: { kind: "boolean" } } },
              ],
            },
      ),
      operation(
        "query-decl",
        "readTasks",
        canonical ? [{ kind: "server-function-argument" }] : [{ kind: "number" }],
        canonical
          ? { kind: "canonical" }
          : {
              kind: "array",
              element: {
                kind: "object",
                fields: {
                  id: { kind: "number" },
                  title: { kind: "string" },
                  done: { kind: "boolean" },
                },
              },
            },
      ),
    ],
  } as unknown as DeriveNativeOptimisticMappingsInput;
  sourcesOf.set(input, sources);
  return input;
}

function update(args: string, predict: string): string {
  return `{ query: tasks, args: ${args}, predict: ${predict} }`;
}

describe("structural candidate census", () => {
  const PATH = "app/data.ts";
  const VIEW = 'createOptimisticView(tasks, () => [1], { key: "id" })';
  const withView = (view: string): readonly string[] => [
    ...PREFIX.slice(0, 5),
    `function App() { return ${view}; }`,
  ];
  const QUERY_CONTRACT = {
    args: [{ kind: "number" }],
    result: {
      kind: "array",
      element: {
        kind: "object",
        fields: { id: { kind: "number" }, title: { kind: "string" }, done: { kind: "boolean" } },
      },
    },
  };
  const ACTION_CONTRACT = {
    args: [{ kind: "number" }, { kind: "string" }],
    result: {
      kind: "union",
      variants: [
        { kind: "object", fields: { id: { kind: "number" } } },
        { kind: "object", fields: { ok: { kind: "boolean" } } },
      ],
    },
  };

  function at(source: string, text: string, from = 0): { start: number; end: number } {
    const start = source.indexOf(text, from);
    if (start < 0) throw new Error(`fixture text not found: ${text}`);
    return { start, end: start + text.length };
  }
  /** The key-derived site id of the node spanning `span` in the data module. */
  function siteAt(
    input: DeriveNativeOptimisticMappingsInput,
    span: { start: number; end: number },
  ): string {
    const file = input.project.files.find((row) => row.path === PATH)!;
    // The outermost node whose recorded span is exactly `span`.
    const find = (node: NormNode, path: readonly number[]): readonly number[] | undefined => {
      const recorded = nfOccurrenceV1(file, path, node)?.span;
      if (recorded?.start === span.start && recorded.end === span.end) return path;
      let found: readonly number[] | undefined;
      forEachRuntimeChild(node, (child, index) => {
        found ??= find(child, [...path, index]);
      });
      return found;
    };
    const occurrence = find(file.nf, []);
    if (occurrence === undefined) throw new Error(`no NF node spans ${span.start}:${span.end}`);
    return `${PATH}:${["root", ...occurrence].join(".")}`;
  }
  function census(input: DeriveNativeOptimisticMappingsInput): NativeOptimisticCandidatesV1 {
    compilerPrograms.count = 0;
    const result = deriveNativeOptimisticCandidatesV1(input);
    expect(compilerPrograms.count).toBe(0);
    return result;
  }
  function targetsOf(result: NativeOptimisticCandidatesV1) {
    expect(result.targets.map((row) => row.path)).toEqual([PATH]);
    return result.targets[0]!.targets;
  }
  function mappingTarget(result: NativeOptimisticCandidatesV1) {
    const found = targetsOf(result).filter((row) => row.kind === "mapping");
    expect(found).toHaveLength(1);
    return found[0]!;
  }
  test("ignores same-named calls that do not bind the karst/reactive-data exports", async () => {
    const input = await censusInput(
      [
        PREFIX[0]!,
        ...PREFIX.slice(2, 5),
        "function createOptimisticView(...args: unknown[]) { return args; }",
        "function withOptimism(...args: unknown[]) { return args; }",
        'const existing = action(createTask, "create");',
        'export const view = createOptimisticView(tasks, () => [1], { key: "id" });',
        "export const create = withOptimism(existing, { updates: [] });",
      ].join("\n"),
    );

    expect(census(input)).toEqual({
      mappings: [],
      targets: [{ path: PATH, targets: [] }],
      readPaths: [],
    });
  });

  test("refuses withOptimism on an immediate server function", async () => {
    const input = await fixture('{ query: tasks, args: (id) => [id], result: "append" }');
    const immediate = {
      ...input,
      serverOperations: input.serverOperations.map((row) => ({
        ...row,
        contract: {
          ...row.contract,
          execution: { ...row.contract.execution, commit: "autocommit" as const },
        },
      })),
    };
    let thrown: unknown;
    try {
      deriveNativeOptimisticCandidatesV1(immediate);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NativeOptimisticImmediateError);
    expect(thrown).toMatchObject({
      code: "KST_OPTIMISM_ON_IMMEDIATE_SERVER_FUNCTION",
      fault: "user",
      repair: {
        id: "remove-optimism-or-use-transaction",
        params: { path: "app/data.ts", mapping: expect.any(String) },
      },
    });
  });

  function refusal(input: DeriveNativeOptimisticMappingsInput): NativeOptimisticMappingError {
    compilerPrograms.count = 0;
    try {
      deriveNativeOptimisticCandidatesV1(input);
    } catch (error) {
      expect(compilerPrograms.count).toBe(0);
      expect(error).toBeInstanceOf(NativeOptimisticMappingError);
      expect(error).toMatchObject({
        code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED",
        fault: "user",
        repair: { id: "fix-optimistic-mapping" },
      });
      return error as NativeOptimisticMappingError;
    }
    throw new Error("mapping unexpectedly admitted");
  }
  function operationsWith(
    input: DeriveNativeOptimisticMappingsInput,
    contracts: Record<string, { args: readonly object[]; result: object }>,
  ): DeriveNativeOptimisticMappingsInput {
    return {
      ...input,
      serverOperations: input.serverOperations.map((row) =>
        contracts[row.callableId]
          ? {
              ...row,
              contract: {
                ...row.contract,
                args: { elements: contracts[row.callableId]!.args },
                result: contracts[row.callableId]!.result,
              },
            }
          : row,
      ),
    } as unknown as DeriveNativeOptimisticMappingsInput;
  }

  test("ordinary sources get explicit empty rosters without a compiler program", async () => {
    const sources = [
      { path: "app/b.tsx", source: "export function B() { return <main>B</main>; }" },
      { path: "app/a.ts", source: "export const a = 1;" },
    ];
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const view = nativeFactsViewV1({
      files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    });
    const result = census({
      view,
      project,
      actionRoots: [],
      actionProjections: [],
      queryAuthorities: [],
      serverReferences: [],
      serverOperations: [],
      queryCensus: { queries: [], sources: [], bindings: [], uses: [] },
    });
    expect(result).toEqual({
      mappings: [],
      targets: [
        { path: "app/a.ts", targets: [] },
        { path: "app/b.tsx", targets: [] },
      ],
      readPaths: [],
    });
    expect(
      Object.isFrozen(result) &&
        Object.isFrozen(result.targets) &&
        Object.isFrozen(result.targets[0]),
    ).toBe(true);
  });

  test("templates bind fresh server references and contracts from NF without parsing source", async () => {
    const input = await fixture(
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result.id }]',
      ),
    );
    compilerPrograms.parsed.length = 0;
    const expected = census(input);
    expect(census({ ...input })).toEqual(expected);
    const fresh: DeriveNativeOptimisticMappingsInput = {
      ...input,
      actionProjections: input.actionProjections.map((row) => ({
        ...row,
        serverReferenceId: "fresh-operation-ref",
        actionProjectionId: "fresh-action-projection",
      })),
      queryAuthorities: input.queryAuthorities.map((row) => ({
        ...row,
        serverReferenceId: "fresh-query-ref",
      })),
      queryCensus: {
        ...input.queryCensus,
        queries: input.queryCensus.queries.map((row) => ({
          ...row,
          sourceServerReferenceId: "fresh-query-ref",
          queryId: "fresh-query-id",
        })),
      },
      serverReferences: input.serverReferences.map((row) => ({
        ...row,
        serverReferenceId:
          row.transport === "operation" ? "fresh-operation-ref" : "fresh-query-ref",
        callableVersion: "v2",
      })),
      serverOperations: input.serverOperations.map((row) => ({
        ...row,
        operationVersion: "v2",
        contract: {
          ...row.contract,
          version: "v2",
          pins: { programId: "fresh-program", activationId: "fresh-activation" },
        },
      })),
    };
    const changed = census(fresh);
    expect(changed.mappings[0]).toMatchObject({
      operationServerReferenceId: "fresh-operation-ref",
      queryServerReferenceId: "fresh-query-ref",
      actionProjectionId: "fresh-action-projection",
      mappingSiteId: expected.mappings[0]!.mappingSiteId,
    });
    expect(mappingTarget(changed).diagnostic.query).toBe("fresh-query-id");
    expect(compilerPrograms.parsed).toEqual([]);
  });

  test("a view key changed in another module selects the key-edit refusal; site ids are source-position free", async () => {
    const element = update(
      "([projectId]) => [projectId]",
      '([projectId, title]) => [{ op: "set", key: projectId, fields: { title } }]',
    );
    const data = [
      ...PREFIX.slice(0, 5),
      `const create = withOptimism(action(createTask, "create"), { updates: [${element}] });`,
    ]
      .join("\n")
      .replace("const tasks =", "export const tasks =");
    const view = (key: string) => ({
      path: "app/view.ts",
      source:
        'import { createOptimisticView } from "karst/reactive-data";\n' +
        'import { tasks } from "./data";\n' +
        `export function View() { return createOptimisticView(tasks, () => [1], { key: "${key}" }); }`,
    });
    const first = await censusInput(data, false, [
      view("id"),
      { path: "app/other.ts", source: "export const other = 1;" },
    ]);
    const expected = census(first);
    const changed = await censusInput(data, false, [
      view("title"),
      { path: "app/other.ts", source: "export const other = 1;" },
    ]);
    compilerPrograms.parsed.length = 0;
    expect(refusal(changed).params).toMatchObject({
      reason: "key-edit",
      field: "title",
      action: "action-site",
      query: "query-id",
    });
    expect(compilerPrograms.parsed).toEqual([]);

    const moved = await censusInput(`// leading comment\n${data}`, false, [
      view("id"),
      { path: "app/other.ts", source: "export const other = 2;" },
    ]);
    expect(census(moved).mappings).toEqual(expected.mappings);
  });

  test("insert candidate carries exact view and mapping targets with explicit contracts", async () => {
    const element = update(
      "([projectId]) => [projectId]",
      '([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result?.id }]',
    );
    const input = await fixture(element);
    const source = sourceOf(input);
    const result = census(input);
    const view = at(source, VIEW);
    const site = at(source, element);
    const mappingSiteId = siteAt(input, site);
    const queryDecl = input.project.files[0]!.nf.children.find(
      (node) => node.kind === "RouterServerQueryDecl",
    )!;
    const queryArguments = [{ kind: "argument", index: 0, path: [] }];
    const predictions = [
      {
        op: "insert",
        row: {
          title: { kind: "argument", index: 1, path: [] },
          done: { kind: "literal", value: false },
        },
        resultKey: { path: ["id"], optional: true },
      },
    ];
    expect(result.mappings).toEqual([
      {
        revision: 1,
        mappingSiteId,
        actionSiteId: "action-decl",
        actionProjectionId: "action-projection",
        operationServerReferenceId: "operation-ref",
        querySiteId: queryDecl.id,
        queryServerReferenceId: "query-ref",
        queryArguments,
        predictions,
        view: { kind: "list", key: "id" },
      },
    ]);
    expect(result.targets).toEqual([
      {
        path: PATH,
        targets: [
          {
            kind: "view",
            targetId: `view:${siteAt(input, view)}`,
            site: view,
            query: { span: at(source, "tasks", view.start) },
            shape: { kind: "list", key: "id" },
            queryContract: QUERY_CONTRACT,
            diagnostic: {
              path: PATH,
              ...view,
              mapping: siteAt(input, view),
              action: "",
              query: "query-id",
            },
          },
          {
            kind: "mapping",
            targetId: mappingSiteId,
            site,
            action: {
              span: at(source, 'action(createTask, "create")', at(source, "withOptimism(").start),
            },
            query: { span: at(source, "tasks", site.start) },
            shape: { kind: "list", key: "id" },
            queryArguments,
            predictions,
            actionContract: ACTION_CONTRACT,
            queryContract: QUERY_CONTRACT,
            diagnostic: {
              path: PATH,
              ...site,
              mapping: mappingSiteId,
              action: "action-site",
              query: "query-id",
            },
          },
        ],
      },
    ]);
    expect(Object.isFrozen(result.targets[0]!.targets[1])).toBe(true);
  });

  test.each([
    [
      "set",
      '([projectId, title]) => [{ op: "set", key: projectId, fields: { title } }]',
      {
        op: "set",
        key: { kind: "argument", index: 0, path: [] },
        fields: { title: { kind: "argument", index: 1, path: [] } },
      },
    ],
    [
      "remove",
      '([projectId]) => [{ op: "remove", key: projectId }]',
      { op: "remove", key: { kind: "argument", index: 0, path: [] } },
    ],
    [
      "add to a row field",
      '([projectId]) => [{ op: "add", by: -1, key: projectId, field: "done" }]',
      {
        op: "add",
        by: { kind: "literal", value: -1 },
        key: { kind: "argument", index: 0, path: [] },
        field: "done",
      },
    ],
  ] as const)(
    "%s prediction is carried identically by candidate and target",
    async (_op, predict, expected) => {
      const input = await fixture(update("([projectId]) => [projectId]", predict));
      const result = census(input);
      expect(result.mappings[0]?.queryArguments).toEqual([
        { kind: "argument", index: 0, path: [] },
      ]);
      expect(result.mappings[0]?.predictions).toEqual([expected]);
      expect(mappingTarget(result)).toMatchObject({
        shape: { kind: "list", key: "id" },
        queryArguments: result.mappings[0]!.queryArguments,
        predictions: [expected],
      });
    },
  );

  test.each([
    ["two arguments", "createOptimisticView(tasks, () => [1])"],
    ["options without key", "createOptimisticView(tasks, () => [1], {})"],
  ])("unkeyed view (%s) proposes a number shape for the checker to prove", async (_form, view) => {
    const input = await fixture(
      update("([projectId]) => [projectId]", '([projectId]) => [{ op: "add", by: 1 }]'),
      "",
      withView(view),
    );
    const result = census(input);
    expect(result.mappings[0]).toMatchObject({
      view: { kind: "number" },
      predictions: [{ op: "add", by: { kind: "literal", value: 1 } }],
    });
    expect(targetsOf(result).map((row) => [row.kind, row.shape])).toEqual([
      ["view", { kind: "number" }],
      ["mapping", { kind: "number" }],
    ]);
  });

  test("standalone view with no mapping still produces its view target", async () => {
    const input = await censusInput(
      withView('createOptimisticView(tasks, () => [1], { key: "missing" })').join("\n"),
    );
    const source = sourceOf(input);
    const result = census(input);
    const view = at(source, "createOptimisticView(");
    expect(result.mappings).toEqual([]);
    expect(targetsOf(result)).toEqual([
      expect.objectContaining({
        kind: "view",
        site: { start: view.start, end: source.lastIndexOf(")") + 1 },
        shape: { kind: "list", key: "missing" },
      }),
    ]);
  });

  test.each([
    ["non-literal key", "createOptimisticView(tasks, () => [1], { key: keyName })"],
    ["empty key", 'createOptimisticView(tasks, () => [1], { key: "" })'],
    ["numeric key", "createOptimisticView(tasks, () => [1], { key: 1 })"],
  ])("standalone view with a %s is refused", async (_form, view) => {
    const input = await censusInput(['const keyName = "id";', ...withView(view)].join("\n"));
    const source = sourceOf(input);
    const call = at(source, view);
    expect(refusal(input).params).toEqual({
      path: PATH,
      ...call,
      mapping: siteAt(input, call),
      action: "",
      query: "query-id",
      reason: "invalid-view-key",
    });
  });

  test("conflicting view shapes for one query are refused", async () => {
    const input = await censusInput(
      [...PREFIX, "function Count() { return createOptimisticView(tasks, () => [1]); }"].join("\n"),
    );
    expect(refusal(input).params).toMatchObject({ reason: "invalid-view-key", query: "query-id" });
  });

  test("private nested query keeps its occurrence identity in the candidate and targets", async () => {
    const nested = [
      PREFIX[0]!,
      PREFIX[1]!,
      PREFIX[2]!,
      PREFIX[3]!,
      "function App() {",
      '  const tasks = query(readTasks, "tasks");',
      `  ${VIEW};`,
    ];
    const input = await fixture(
      update("([projectId]) => [projectId]", '([projectId]) => [{ op: "remove", key: projectId }]'),
      "}",
      nested,
    );
    const source = sourceOf(input);
    const result = census(input);
    const mapping = result.mappings[0]!;
    expect(mapping.querySiteId).toContain("root.");
    expect(mapping.queryServerReferenceId).toBe("query-ref");
    const [view, target] = targetsOf(result);
    expect(view).toMatchObject({
      kind: "view",
      query: { span: at(source, "tasks", at(source, VIEW).start) },
      diagnostic: { query: mapping.querySiteId },
    });
    expect(target).toMatchObject({
      kind: "mapping",
      query: { span: at(source, "tasks", at(source, "{ query: tasks").start) },
      diagnostic: { query: mapping.querySiteId, action: "action-site" },
    });
  });

  test("wrapper around an existing named action references the identifier; inline action the call", async () => {
    const remove = update(
      "([projectId]) => [projectId]",
      '([projectId]) => [{ op: "remove", key: projectId }]',
    );
    const named = await fixture(remove, "", PREFIX, true);
    const inline = await fixture(remove);
    const text = (input: DeriveNativeOptimisticMappingsInput) => {
      const span = mappingTarget(census(input)).action.span;
      return sourceOf(input).slice(span.start, span.end);
    };
    expect(text(named)).toBe("existing");
    expect(text(inline)).toBe('action(createTask, "create")');
    expect(census(named).mappings[0]?.actionSiteId).toBe("action-decl");
  });

  test("casts around query and action references do not move the checked value span", async () => {
    const input = await censusInput(
      [
        ...PREFIX,
        'const existing = action(createTask, "create");',
        "const create = withOptimism((existing as any), { updates: [{ query: (tasks as never)," +
          ' args: ([projectId]) => [projectId], predict: ([projectId]) => [{ op: "remove", key: projectId }] }] });',
      ].join("\n"),
    );
    const source = sourceOf(input);
    const target = mappingTarget(census(input));
    expect(source.slice(target.action.span.start, target.action.span.end)).toBe("existing");
    expect(source.slice(target.query.span.start, target.query.span.end)).toBe("tasks");
  });

  test("refuses an overloaded query alias before the witness projects its final signature", async () => {
    const prefix = [
      PREFIX[0]!,
      PREFIX[1]!,
      PREFIX[2]!.replace("projectId: number", "projectId: string | number"),
      PREFIX[3]!,
      'const base = query(readTasks, "tasks");',
      "type Q = { (id: string): Promise<{ id: number; title: string; done: boolean }[]>;" +
        " (id: number): Promise<{ id: number; title: string; done: boolean }[]>;" +
        " key: string; keyFor: (id: string | number) => string };",
      "const tasks: Q = base;",
      PREFIX[5]!,
    ];
    const input = await fixture(
      update("([projectId]) => [projectId]", '([projectId]) => [{ op: "remove", key: projectId }]'),
      "",
      prefix,
      false,
      true,
    );
    expect(
      input.project.files[0]!.nf.children.some((node) => node.kind === "RouterServerQueryDecl"),
    ).toBe(true);
    const source = sourceOf(input);
    const site = at(source, VIEW);
    expect(refusal(input).params).toEqual({
      path: PATH,
      ...site,
      mapping: siteAt(input, site),
      action: "",
      query: "query-id",
      reason: "unsupported-query-vehicle",
    });
  });

  test("keeps the existing refusal for a typed callable alias without native query authority", async () => {
    const prefix = [
      PREFIX[0]!,
      PREFIX[1]!,
      PREFIX[2]!.replace("projectId: number", "projectId: string | number"),
      PREFIX[3]!,
      "type Reader = { (id: string): Promise<{ id: number; title: string; done: boolean }[]>;" +
        " (id: number): Promise<{ id: number; title: string; done: boolean }[]> };",
      "const reader: Reader = readTasks;",
      'const tasks = query(reader, "tasks");',
      PREFIX[5]!,
    ];
    const input = await fixture(
      update("([id]) => [id]", '([id]) => [{ op: "remove", key: id }]'),
      "",
      prefix,
      false,
      true,
    );
    expect(input.queryAuthorities).toEqual([]);
    expect(refusal(input).params).toMatchObject({ reason: "unsupported-query-vehicle", query: "" });
  });

  const QUERY_ALIAS_TYPE =
    "type Q = { (id: number): Promise<{ id: number; title: string; done: boolean }[]>;" +
    " key: string; keyFor: (id: number) => string };";
  test.each([
    ["single-signature annotation", "const tasks: Q = base;"],
    ["assertion initializer", "const tasks = base as Q;"],
    ["annotation behind an ordinary alias", "const first: Q = base; const tasks = first;"],
  ])("refuses signature replacement by %s on the query alias path", async (_case, alias) => {
    const input = await fixture(
      update("([projectId]) => [projectId]", '([id]) => [{ op: "remove", key: id }]'),
      "",
      [
        ...PREFIX.slice(0, 4),
        'const base = query(readTasks, "tasks");',
        QUERY_ALIAS_TYPE,
        alias,
        PREFIX[5]!,
      ],
      false,
      true,
    );
    const error = refusal(input);
    expect(error.params).toMatchObject({ reason: "unsupported-query-vehicle", query: "query-id" });
    expect(error.message).toContain(
      "remove signature-replacing annotations/assertions or use the exact native wrapper",
    );
  });

  test.each([
    ["plain alias", "const tasks = base;"],
    ["parenthesized alias", "const tasks = (base);"],
    ["non-null alias", "const tasks = base!;"],
    [
      "unrelated shadowed annotation",
      "const tasks = base; function other() { const tasks: Q = base; return tasks; }",
    ],
  ])("preserves %s when the checked query signature is unchanged", async (_case, alias) => {
    const input = await fixture(
      update("([projectId]) => [projectId]", '([id]) => [{ op: "remove", key: id }]'),
      "",
      [
        ...PREFIX.slice(0, 4),
        'const base = query(readTasks, "tasks");',
        QUERY_ALIAS_TYPE,
        alias,
        PREFIX[5]!,
      ],
      false,
      true,
    );
    expect(census(input).mappings).toHaveLength(1);
  });

  test.each([
    [
      "annotation",
      "const replaced: { (id: number, title: string): Promise<{ id: number }>; (id: number): Promise<{ id: number }> } = existing;",
    ],
    [
      "assertion",
      "const replaced = existing as { (id: number, title: string): Promise<{ id: number }>; (id: number): Promise<{ id: number }> };",
    ],
  ])(
    "refuses an action alias %s before mapping terms observe the final overload",
    async (_case, alias) => {
      const input = await censusInput(
        [
          ...PREFIX,
          'const existing = action(createTask, "create");',
          alias,
          `const create = withOptimism(replaced, { updates: [${update(
            "([projectId]) => [projectId]",
            '([id]) => [{ op: "remove", key: id }]',
          )}] });`,
        ].join("\n"),
        true,
      );
      const source = sourceOf(input);
      const call = at(source, "withOptimism(");
      expect(refusal(input).params).toMatchObject({
        reason: "unsupported-query-vehicle",
        action: "action-site",
        start: call.start,
        query: "",
      });
    },
  );

  test("checks the update query alias separately from its ordinary view reference", async () => {
    const element = update("([id]) => [id]", '([id]) => [{ op: "remove", key: id }]');
    const input = await fixture(
      element,
      "",
      [
        ...PREFIX.slice(0, 4),
        'const base = query(readTasks, "tasks");',
        QUERY_ALIAS_TYPE,
        "const tasks: Q = base;",
        PREFIX[5]!.replace("createOptimisticView(tasks", "createOptimisticView(base"),
      ],
      false,
      true,
    );
    const source = sourceOf(input);
    const site = at(source, element);
    expect(refusal(input).params).toEqual({
      path: PATH,
      ...site,
      mapping: siteAt(input, site),
      action: "action-site",
      query: "query-id",
      reason: "unsupported-query-vehicle",
    });
  });

  test("preserves an ordinary alias of the action root", async () => {
    const input = await censusInput(
      [
        ...PREFIX,
        'const existing = action(createTask, "create");',
        "const renamed = existing;",
        `const create = withOptimism(renamed, { updates: [${update(
          "([id]) => [id]",
          '([id]) => [{ op: "remove", key: id }]',
        )}] });`,
      ].join("\n"),
      true,
    );
    expect(census(input).mappings).toHaveLength(1);
  });

  test.each([false, true])(
    "follows imported query aliases through a named barrel (typed=%s)",
    async (typed) => {
      const model = [
        ...PREFIX.slice(0, 1),
        ...PREFIX.slice(2, 4),
        'const base = query(readTasks, "tasks");',
        QUERY_ALIAS_TYPE,
        `export const tasks${typed ? ": Q" : ""} = base;`,
      ].join("\n");
      const source = [
        PREFIX[0]!,
        PREFIX[1]!,
        'import { tasks as visible, createTask } from "./barrel"; const tasks = visible;',
        PREFIX[5]!,
        `const create = withOptimism(action(createTask, "create"), { updates: [${update(
          "([id]) => [id]",
          '([id]) => [{ op: "remove", key: id }]',
        )}] });`,
      ].join("\n");
      const input = await censusInput(source, true, [
        { path: "app/model.ts", source: model + "\nexport { createTask };" },
        { path: "app/barrel.ts", source: 'export { tasks, createTask } from "./model";' },
      ]);
      compilerPrograms.parsed.length = 0;
      const expected = typed ? refusal(input).params : census(input);
      if (typed)
        expect(expected).toMatchObject({ path: PATH, reason: "unsupported-query-vehicle" });
      else expect(expected).toMatchObject({ mappings: [expect.anything()] });
      expect(compilerPrograms.parsed).toEqual([]);
    },
  );

  test("canonical transport omits contracts so the inferred source signature governs", async () => {
    const input = await fixture(
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result.id }]',
      ),
      "",
      PREFIX,
      false,
      true,
    );
    const result = census(input);
    expect(result.mappings[0]?.view).toEqual({ kind: "list", key: "id" });
    for (const target of targetsOf(result)) {
      expect(target).not.toHaveProperty("queryContract");
      expect(target).not.toHaveProperty("actionContract");
    }
  });

  test("explicit contracts convert exactly; form data and nested canonical parts omit that operation's contract", async () => {
    const base = await fixture(
      update("([projectId]) => [projectId]", '([projectId]) => [{ op: "remove", key: projectId }]'),
    );
    const row = {
      kind: "object",
      fields: {
        id: { kind: "literal", value: 1 },
        tags: { kind: "tuple", elements: [{ kind: "string" }, { kind: "null" }] },
      },
      optional: ["tags"],
    };
    const explicit = mappingTarget(
      census(
        operationsWith(base, {
          readTasks: { args: [{ kind: "number" }], result: { kind: "array", element: row } },
        }),
      ),
    );
    expect(explicit.queryContract).toEqual({
      args: [{ kind: "number" }],
      result: { kind: "array", element: row },
    });
    expect(explicit.actionContract).toEqual(ACTION_CONTRACT);
    const partial = census(
      operationsWith(base, {
        createTask: {
          args: [{ kind: "form-data" }],
          result: { kind: "object", fields: { id: { kind: "number" } } },
        },
        readTasks: {
          args: [{ kind: "number" }],
          result: {
            kind: "array",
            element: {
              kind: "object",
              fields: { id: { kind: "number" }, meta: { kind: "canonical" } },
            },
          },
        },
      }),
    );
    const [view, mapping] = targetsOf(partial);
    expect(view).not.toHaveProperty("queryContract");
    expect(mapping).not.toHaveProperty("actionContract");
    expect(mapping).not.toHaveProperty("queryContract");
  });

  test.each([
    [
      "missing required insert field",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title }, resultKey: result => result?.id }]',
      ),
      { predictions: [{ op: "insert", row: { title: { kind: "argument", index: 1, path: [] } } }] },
    ],
    [
      "invalid query argument type",
      update(
        "([projectId, title]) => [title]",
        '([projectId]) => [{ op: "remove", key: projectId }]',
      ),
      { queryArguments: [{ kind: "argument", index: 1, path: [] }] },
    ],
    [
      "query argument arity",
      update(
        "([projectId]) => [projectId, 2]",
        '([projectId]) => [{ op: "remove", key: projectId }]',
      ),
      {
        queryArguments: [
          { kind: "argument", index: 0, path: [] },
          { kind: "literal", value: 2 },
        ],
      },
    ],
    [
      "unknown set field",
      update(
        "([projectId]) => [projectId]",
        '([projectId]) => [{ op: "set", key: projectId, fields: { missing: [1, { deep: projectId }] } }]',
      ),
      {
        predictions: [
          {
            op: "set",
            fields: {
              missing: {
                kind: "array",
                items: [
                  { kind: "literal", value: 1 },
                  { kind: "record", fields: { deep: { kind: "argument", index: 0, path: [] } } },
                ],
              },
            },
          },
        ],
      },
    ],
    [
      "argument path absent from the action",
      update(
        "([input]) => [input.nested.value]",
        '([projectId]) => [{ op: "remove", key: projectId }]',
      ),
      { queryArguments: [{ kind: "argument", index: 0, path: ["nested", "value"] }] },
    ],
    [
      "absent result key",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title, done: false }, resultKey: result => result.missing }]',
      ),
      { predictions: [{ op: "insert", resultKey: { path: ["missing"], optional: false } }] },
    ],
  ] as const)(
    "%s becomes a checker target, not a census refusal",
    async (_case, element, expected) => {
      expect(mappingTarget(census(await fixture(element)))).toMatchObject({
        kind: "mapping",
        ...expected,
      });
    },
  );

  const long = "x".repeat(70_000);
  const deep = `${"[".repeat(18)}1${"]".repeat(18)}`;
  const removeKey = '([projectId]) => [{ op: "remove", key: projectId }]';
  test.each([
    [
      "ambient prediction read",
      update(
        "([projectId]) => [projectId]",
        '([projectId]) => [{ op: "remove", key: window.currentId }]',
      ),
      "unsupported-template",
      undefined,
      PREFIX,
    ],
    [
      "term deeper than the depth limit",
      update(`([projectId]) => ${deep}`, removeKey),
      "unsupported-template",
      undefined,
      PREFIX,
    ],
    [
      "mapping above the byte bound",
      update(
        "([projectId]) => [projectId]",
        `([projectId]) => [{ op: "set", key: projectId, fields: { title: "${long}" } }]`,
      ),
      "unsupported-template",
      undefined,
      PREFIX,
    ],
    [
      "unknown operation",
      update("([projectId]) => [projectId]", '([projectId]) => [{ op: "move", key: projectId }]'),
      "unsupported-operation",
      undefined,
      PREFIX,
    ],
    [
      "set on an unkeyed view",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "set", key: projectId, fields: { title } }]',
      ),
      "unsupported-operation",
      undefined,
      withView("createOptimisticView(tasks, () => [1])"),
    ],
    [
      "key edited in set fields",
      update(
        "([projectId]) => [projectId]",
        '([projectId]) => [{ op: "set", key: projectId, fields: { id: 3 } }]',
      ),
      "key-edit",
      "id",
      PREFIX,
    ],
    [
      "key supplied in insert row",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { id: 3, title }, resultKey: result => result.id }]',
      ),
      "key-edit",
      "id",
      PREFIX,
    ],
    [
      "key field incremented",
      update(
        "([projectId]) => [projectId]",
        '([projectId]) => [{ op: "add", by: 1, key: projectId, field: "id" }]',
      ),
      "key-edit",
      "id",
      PREFIX,
    ],
    [
      "query without a view",
      update("([projectId]) => [projectId]", removeKey),
      "unsupported-query-vehicle",
      undefined,
      PREFIX.slice(0, 5),
    ],
    [
      "destructured result key parameter",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title }, resultKey: ([result]) => result.id }]',
      ),
      "invalid-result-key",
      undefined,
      PREFIX,
    ],
    [
      "empty result key path",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title }, resultKey: result => result }]',
      ),
      "invalid-result-key",
      undefined,
      PREFIX,
    ],
    [
      "result key from another value",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title }, resultKey: result => other.id }]',
      ),
      "invalid-result-key",
      undefined,
      [...PREFIX, "const other = { id: 3 };"],
    ],
    [
      "block-bodied result key",
      update(
        "([projectId]) => [projectId]",
        '([projectId, title]) => [{ op: "insert", row: { title }, resultKey: result => { return result.id; } }]',
      ),
      "invalid-result-key",
      undefined,
      PREFIX,
    ],
    [
      "non-numeric argument projection head",
      update("(input) => [input.projectId]", removeKey),
      "invalid-argument-projection",
      undefined,
      PREFIX,
    ],
  ] as const)("refuses %s structurally", async (_case, element, reason, field, prefix) => {
    const input = await fixture(element, "", prefix);
    const source = sourceOf(input);
    const site = at(source, element);
    expect(refusal(input).params).toMatchObject({
      path: PATH,
      ...site,
      mapping: siteAt(input, site),
      action: "action-site",
      query: "query-id",
      reason,
      ...(field === undefined ? {} : { field }),
    });
  });

  test("refuses an update whose query value is not a query call", async () => {
    const element = `{ query: readTasks, args: ([projectId]) => [projectId], predict: ${removeKey} }`;
    const input = await fixture(element);
    const site = at(sourceOf(input), element);
    expect(refusal(input).params).toMatchObject({
      ...site,
      reason: "unsupported-query-vehicle",
      action: "action-site",
      query: "",
    });
  });

  test("refuses duplicate exact query and argument mappings", async () => {
    const one = update(
      "([projectId]) => [projectId]",
      '([projectId]) => [{ op: "remove", key: projectId }]',
    );
    expect(refusal(await fixture(`${one}, ${one}`)).params).toMatchObject({
      reason: "duplicate-mapping",
      query: "query-id",
    });
  });

  describe("a call heading an optional chain is the same template as the plain call", () => {
    test.each([
      ["member", `${VIEW}?.length`],
      ["call then member", `${VIEW}()?.length`],
      ["optional call", 'createOptimisticView?.(tasks, () => [1], { key: "id" })'],
    ])("view (%s) keeps its target at the call span", async (_form, expression) => {
      const input = await censusInput(withView(expression).join("\n"));
      const source = sourceOf(input);
      const call = at(source, expression.startsWith("createOptimisticView?.") ? expression : VIEW);
      expect(targetsOf(census(input))).toEqual([
        expect.objectContaining({
          kind: "view",
          targetId: `view:${siteAt(input, call)}`,
          site: call,
          shape: { kind: "list", key: "id" },
          query: { span: at(source, "tasks", call.start) },
          queryContract: QUERY_CONTRACT,
        }),
      ]);
    });

    test.each([
      [
        "signature-replacing alias",
        ["const q: any = tasks;"],
        'createOptimisticView(q, () => [1], { key: "id" })',
        "unsupported-query-vehicle",
      ],
      [
        "non-literal key",
        [],
        "createOptimisticView(tasks, () => [1], { key: 42 as any })",
        "invalid-view-key",
      ],
      [
        "non-query vehicle",
        [],
        'createOptimisticView(readTasks, () => [1], { key: "id" })',
        "unsupported-query-vehicle",
      ],
    ] as const)("view with a %s is refused", async (_case, extra, call, reason) => {
      const input = await censusInput(
        [...PREFIX.slice(0, 5), ...extra, `function App() { return ${call}()?.length; }`].join(
          "\n",
        ),
      );
      const site = at(sourceOf(input), call);
      expect(refusal(input).params).toMatchObject({
        path: PATH,
        ...site,
        mapping: siteAt(input, site),
        reason,
      });
    });

    test("mapping followed by an optional member call keeps its one mapping", async () => {
      const element = update("([projectId]) => [projectId]", removeKey);
      const call = `withOptimism(existing, { updates: [${element}] })`;
      const input = await censusInput(
        [
          ...PREFIX,
          'const existing = action(createTask, "create");',
          `const create = ${call}?.with("x");`,
        ].join("\n"),
      );
      const source = sourceOf(input);
      const result = census(input);
      expect(result.mappings).toHaveLength(1);
      expect(result.mappings[0]).toMatchObject({
        mappingSiteId: siteAt(input, at(source, element)),
        actionSiteId: "action-decl",
      });
      expect(
        source.slice(
          mappingTarget(result).action.span.start,
          mappingTarget(result).action.span.end,
        ),
      ).toBe("existing");
    });

    test.each([
      ["alias", "const alias = createOptimisticView;", "createOptimisticView;"],
      ["optional member", "const member = withOptimism?.name;", "withOptimism?"],
      ["argument", "const wrapped = [createOptimisticView];", "createOptimisticView]"],
    ])(
      "any other reference (%s) is refused as an unsupported template",
      async (_case, line, text) => {
        const input = await censusInput([...PREFIX, line].join("\n"));
        const source = sourceOf(input);
        const start = source.indexOf(text, source.indexOf(line));
        const name = text.replace(/[^A-Za-z]/gu, "");
        expect(refusal(input).params).toMatchObject({
          path: PATH,
          start,
          end: start + name.length,
          action: "",
          query: "",
          reason: "unsupported-template",
        });
      },
    );
  });

  test("refuses a client action root as an unsupported vehicle", async () => {
    const input = await fixture(update("([projectId]) => [projectId]", removeKey));
    const client = {
      ...input,
      actionRoots: input.actionRoots.map((row) => ({
        ...row,
        declarationKind: "RouterClientActionDecl" as const,
      })),
    };
    // The `const` wrapper lowers into the action declaration; the mapping locates at it.
    const declaration = at(sourceOf(input), "const create = withOptimism(action(");
    expect(refusal(client).params).toMatchObject({
      reason: "unsupported-query-vehicle",
      start: declaration.start,
      action: "action-site",
      mapping: siteAt(input, {
        start: declaration.start,
        end: sourceOf(input).lastIndexOf(";") + 1,
      }),
    });
  });
});
