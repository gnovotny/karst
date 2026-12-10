/**
 * The native data classification pass: rewrite mode over
 * lowering (which writes every data declaration as `VarDecl(Call)`), check mode over classified
 * NF, the moved refusals, the KST_SERVER_FUNCTION_INVALID capture port, the invalidation classification surfaces and the
 * reclassification selection over them. Project
 * normalization runs the pass; each pass result is compared with the normalized project.
 */
import { nodeAtPath, type DeclNode, type NormNode } from "@karst/nf-core";
import { ImportDecl } from "@karst/nf-core/nodes";
import ts from "@typescript/typescript6";
import { describe, expect, test } from "vitest";

import { assignIdsSync } from "../src/hash";
import {
  checkModuleDataClassificationV1,
  classifyModuleDataDeclarationsV1,
  classifyProjectDataDeclarationsV1,
  dataClassificationSurfaceDeltaV1,
  dataClassificationSurfaceV1,
  refuseEnclosingClientCapturesV1,
  selectReclassificationV1,
  type DataDeclarationV1,
  type ProjectDataClassificationV1,
  type ReclassificationImporterV1,
} from "../src/native-data-classification";
import {
  inlineServerFunctionSourceRecordsOf,
  moduleImportTargetResolver,
  parseModuleToProto,
  parseModuleToProtoForProjectFromSourceFile,
} from "../src/normalize";
import type { ProtoNode } from "../src/proto";
import { normalizeProjectModulesForColdDerivation } from "../src/project";
import { answerOutsideImportsFrom } from "./outside-imports";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

interface File {
  readonly path: string;
  readonly source: string;
}

const MAIN = "app/main.tsx";

const sourceFile = (source: string) =>
  ts.createSourceFile("module.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Project lowering without the pass: every data declaration stays `VarDecl(Call)`. */
function lowerProject(
  files: readonly File[],
): { readonly path: string; readonly module: ProtoNode }[] {
  const knownPaths = new Set(files.map((file) => file.path));
  return files.map((file) => ({
    path: file.path,
    module: parseModuleToProtoForProjectFromSourceFile(
      file.source,
      sourceFile(file.source),
      moduleImportTargetResolver(file.path, knownPaths),
      EMPTY_CATALOG_RECORDS,
      undefined,
      "lower-only",
    ).proto,
  }));
}

const classify = (files: readonly File[]): ProjectDataClassificationV1 =>
  classifyProjectDataDeclarationsV1(lowerProject(files), () => undefined);

const single = (source: string): ProjectDataClassificationV1 =>
  classifyProjectDataDeclarationsV1(
    [
      {
        path: MAIN,
        module: parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).proto,
      },
    ],
    () => undefined,
  );

const kinds = (declarations: readonly DataDeclarationV1[]) =>
  declarations.map(({ path, name, kind, serverCandidate }) => ({
    path,
    name,
    kind,
    serverCandidate,
  }));

/** Data declaration statements of normalized NF, module and component-body statements. */
function nfKinds(path: string, module: DeclNode): { path: string; name: string; kind: string }[] {
  const out: { path: string; name: string; kind: string }[] = [];
  const visit = (node: DeclNode) => {
    if (/^(CoreAction|Router(Client|Server)(Action|Query))Decl$/u.test(node.kind)) {
      out.push({ path, name: node.atoms[0]!, kind: node.kind });
    }
    node.children.forEach(visit);
  };
  visit(module);
  return out;
}

/**
 * Project normalization runs the pass: its modules carry the pass's kinds and content ids (no
 * synthesized imports in these inputs, so the validate lowering equals the lower-only one).
 */
async function expectProjectAgrees(
  files: readonly File[],
  result: ProjectDataClassificationV1,
): Promise<void> {
  const project = await normalizeProjectModules(files, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  });
  expect(project.files.flatMap((file) => nfKinds(file.path, file.nf))).toEqual(
    result.declarations.map(({ path, name, kind }) => ({ path, name, kind })),
  );
  for (const file of project.files) {
    expect(file.nf.id, file.path).toBe(assignIdsSync(result.modules.get(file.path)!).id);
  }
}

const ROUTER = 'import { action, query } from "@solidjs/router";\n';
const LIST = "async function list(): Promise<string[]> { return []; }\n";
const LOAD = 'async function load(): Promise<number> {\n  "use server";\n  return 1;\n}\n';

describe("single-module classification", () => {
  const cases: readonly {
    readonly label: string;
    readonly source: string;
    readonly expected: object[];
  }[] = [
    {
      label: "solid-js action",
      source:
        'import { action } from "solid-js";\nfunction save(title: string): string { return title; }\nexport const save1 = action(save);\n',
      expected: [{ name: "save1", kind: "CoreActionDecl", serverCandidate: "none" }],
    },
    {
      label: "client query",
      source: `${ROUTER}${LIST}const todos = query(list, "todos");\n`,
      expected: [{ name: "todos", kind: "RouterClientQueryDecl", serverCandidate: "none" }],
    },
    {
      label: "inline server query",
      source: `${ROUTER}const todos = query(async (): Promise<number> => { "use server"; return 1; }, "todos");\n`,
      expected: [
        { name: "todos", kind: "RouterServerQueryDecl", serverCandidate: "inline-use-server" },
      ],
    },
    {
      label: "named server action and client action",
      source: `${ROUTER}${LOAD}${LIST}export const save = action(load);\nconst local = action(list, "local");\n`,
      expected: [
        { name: "save", kind: "RouterServerActionDecl", serverCandidate: "named-use-server" },
        { name: "local", kind: "RouterClientActionDecl", serverCandidate: "none" },
      ],
    },
    {
      label:
        "renamed import, namespace member and const server arrow; computed member stays ordinary",
      source:
        'import { query as routerQuery } from "@solidjs/router";\nimport * as R from "@solidjs/router";\n' +
        'const load = async (): Promise<number> => { "use server"; return 1; };\n' +
        'const a = routerQuery(load, "a");\nconst b = R.query(load, "b");\nconst c = R["action"](load);\n',
      expected: [
        { name: "a", kind: "RouterServerQueryDecl", serverCandidate: "named-use-server" },
        { name: "b", kind: "RouterServerQueryDecl", serverCandidate: "named-use-server" },
      ],
    },
    {
      label: "explicit GET",
      source:
        `${ROUTER}import { GET } from "@solidjs/web/server-functions";\n${LOAD}const viaGet = GET(load);\n` +
        'const direct = query(GET(load), "direct");\nconst aliased = query(viaGet, "aliased");\n',
      expected: [
        {
          name: "direct",
          kind: "RouterServerQueryDecl",
          serverCandidate: "explicit-get-use-server",
        },
        {
          name: "aliased",
          kind: "RouterServerQueryDecl",
          serverCandidate: "explicit-get-use-server",
        },
      ],
    },
    {
      label: "a GET server function definition is a named server source",
      source:
        `${ROUTER}import { GET } from "@solidjs/web/server-functions";\n` +
        'export const read = GET(async (): Promise<number> => { "use server"; return 1; });\n' +
        'const viaDefinition = query(read, "read");\n',
      expected: [
        {
          name: "viaDefinition",
          kind: "RouterServerQueryDecl",
          serverCandidate: "named-use-server",
        },
      ],
    },
    {
      label: "explicit GET with type arguments",
      source: `${ROUTER}import { GET } from "@solidjs/web/server-functions";\n${LOAD}const typed = query(GET<[], number>(load), "typed");\n`,
      expected: [
        {
          name: "typed",
          kind: "RouterServerQueryDecl",
          serverCandidate: "explicit-get-use-server",
        },
      ],
    },
    {
      label: "component-body declarations",
      source: `${ROUTER}${LIST}export function View() {\n  const todos = query(list, "todos");\n  const save = action(async (x: string): Promise<string> => { "use server"; return x; });\n  return <p>{String(todos)}{String(save)}</p>;\n}\n`,
      expected: [
        { name: "todos", kind: "RouterClientQueryDecl", serverCandidate: "none" },
        { name: "save", kind: "RouterServerActionDecl", serverCandidate: "inline-use-server" },
      ],
    },
    {
      label: "live-refresh and optimism wrappers",
      source:
        `${ROUTER}import { withLiveRefresh, withOptimism } from "karst/reactive-data";\n${LIST}${LOAD}` +
        'const todos = withLiveRefresh(query(list, "todos"), { pollIntervalMs: 5 });\n' +
        'const bare = withLiveRefresh(query(load, "bare"));\n' +
        "const save = withOptimism(action(load), {});\n",
      expected: [
        { name: "todos", kind: "RouterClientQueryDecl", serverCandidate: "none" },
        { name: "bare", kind: "RouterServerQueryDecl", serverCandidate: "named-use-server" },
        { name: "save", kind: "RouterServerActionDecl", serverCandidate: "named-use-server" },
      ],
    },
    {
      label: "shadowed lookalikes and non-declaration calls stay ordinary",
      source:
        `${ROUTER}${LIST}export function f(query: (a: unknown, b: string) => number) { const x = query(list, "k"); return x; }\n` +
        'query(list, "statement");\nexport const wrapped = [query(list, "element")];\n',
      expected: [],
    },
  ];

  for (const { label, source, expected } of cases) {
    test(label, async () => {
      const result = single(source);
      expect(kinds(result.declarations)).toEqual(expected.map((row) => ({ path: MAIN, ...row })));
      await expectProjectAgrees([{ path: MAIN, source }], result);
      // Check mode over the hashed rewrite finds the same declarations and nothing to change.
      const nf = assignIdsSync(result.modules.get(MAIN)!);
      const check = classifyModuleDataDeclarationsV1(MAIN, nf, () => undefined);
      expect(check.mismatches).toEqual([]);
      expect(kinds(check.declarations)).toEqual(kinds(result.declarations));
      expect(() => checkModuleDataClassificationV1(MAIN, nf, () => undefined)).not.toThrow();
    });
  }

  test("rewrite builds the declaration layout from the VarDecl's call, options and export flag", () => {
    const source =
      `${ROUTER}import { withLiveRefresh } from "karst/reactive-data";\n${LIST}` +
      'export const todos = withLiveRefresh(query(list, "todos"), { pollIntervalMs: 5 });\n';
    const before = parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).proto;
    const after = classifyProjectDataDeclarationsV1(
      [{ path: MAIN, module: before }],
      () => undefined,
    ).modules.get(MAIN)!;
    const variable = before.children.at(-1)!;
    const declaration = after.children.at(-1)!;
    expect(declaration).toMatchObject({
      kind: "RouterClientQueryDecl",
      atoms: ["todos", "live-refresh", "withLiveRefresh"],
      exported: true,
    });
    const wrapper = variable.children[2]!;
    expect(declaration.children[0]).toBe(wrapper.children[2]);
    expect(declaration.children[1]).toBe(wrapper.children[3]);
    expect(declaration.span).toEqual(variable.span);
    // Untouched statements keep their objects.
    expect(after.children.slice(0, -1)).toEqual(before.children.slice(0, -1));
    expect(after.children[0]).toBe(before.children[0]);
  });

  test("inline-server source records follow their functions into the rewritten layout", () => {
    const source =
      `${ROUTER}export function View() {\n  const save = action(async (x: string): Promise<string> => { "use server"; return x; });\n  return <p>{String(save)}</p>;\n}\n` +
      'export const todos = query(async (): Promise<number> => { "use server"; return 1; }, "todos");\n';
    const [lowered] = lowerProject([{ path: MAIN, source }]);
    const before = inlineServerFunctionSourceRecordsOf(lowered!.module);
    expect(before).toHaveLength(2);
    const after = classifyProjectDataDeclarationsV1([lowered!], () => undefined).modules.get(MAIN)!;
    const records = inlineServerFunctionSourceRecordsOf(after);
    expect(
      records.map(({ startOffset, endOffset, ownerName }) => ({
        startOffset,
        endOffset,
        ownerName,
      })),
    ).toEqual(
      before.map(({ startOffset, endOffset, ownerName }) => ({
        startOffset,
        endOffset,
        ownerName,
      })),
    );
    records.forEach((record, index) => {
      expect(record.nodePath).not.toEqual(before[index]!.nodePath);
      expect(nodeAtPath(after, record.nodePath)).toBe(
        nodeAtPath(lowered!.module, before[index]!.nodePath),
      );
    });
  });
});

describe("moved refusals", () => {
  const refusals: readonly {
    readonly label: string;
    readonly source: string;
    readonly code: string;
    readonly detail: string;
  }[] = [
    {
      label: "nested function",
      source: `${ROUTER}${LIST}export function f() { const q = query(list, "k"); return q; }\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "one module- or component-scope const identifier",
    },
    {
      label: "for-loop initializer",
      source: `${ROUTER}${LIST}for (const q = query(list, "k"); ;) { break; }\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "one module- or component-scope const identifier",
    },
    {
      label: "nested block in a component",
      source: `${ROUTER}${LIST}export function V() { if (list) { const q = query(list, "k"); } return <p />; }\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "one module- or component-scope const identifier",
    },
    {
      label: "let",
      source: `${ROUTER}${LIST}let q = query(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "one module- or component-scope const identifier",
    },
    {
      label: "destructuring",
      source: `${ROUTER}${LIST}const [q] = query(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "one module- or component-scope const identifier",
    },
    {
      label: "annotation",
      source: `${ROUTER}${LIST}const q: unknown = query(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "not a declaration annotation",
    },
    {
      label: "as",
      source: `${ROUTER}${LIST}const q = query(list, "k") as unknown;\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "require the call itself as the initializer",
    },
    {
      label: "non-null",
      source: `${ROUTER}${LIST}const q = query(list, "k")!;\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "require the call itself as the initializer",
    },
    {
      label: "cast callee",
      source: `${ROUTER}${LIST}const q = (query as typeof query)(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "callee without a type assertion",
    },
    {
      label: "optional call",
      source: `${ROUTER}${LIST}const q = query?.(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "plain non-optional call",
    },
    {
      label: "optional namespace call",
      source: `import * as R from "@solidjs/router";\n${LIST}const q = R?.query(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "plain non-optional call",
    },
    {
      label: "wrapper type arguments",
      source: `${ROUTER}import { withLiveRefresh } from "karst/reactive-data";\n${LIST}const q = withLiveRefresh<unknown>(query(list, "k"));\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "exact withLiveRefresh or withOptimism provenance",
    },
    {
      label: "wrapper inner as",
      source: `${ROUTER}import { withLiveRefresh } from "karst/reactive-data";\n${LIST}const q = withLiveRefresh(query(list, "k") as any);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "exact withLiveRefresh or withOptimism provenance",
    },
    {
      label: "wrapper member callee",
      source: `${ROUTER}import * as D from "karst/reactive-data";\n${LIST}const q = D.withLiveRefresh(query(list, "k"));\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "exact withLiveRefresh or withOptimism provenance",
    },
    {
      label: "query grammar",
      source: `${ROUTER}${LIST}const q = query(list);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "Router query requires exactly source and key arguments",
    },
    {
      label: "query key grammar",
      source: `${ROUTER}${LIST}const q = query(list, 1);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "Router query key must retain",
    },
    {
      label: "action grammar",
      source: `${ROUTER}${LIST}const a = action(list, { name: "a", extra: 1 });\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "Router action option must be",
    },
    {
      label: "solid-js action grammar",
      source: `import { action } from "solid-js";\n${LIST}const a = action(list, "x");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "solid-js action requires exactly one",
    },
    {
      label: "cast server source",
      source: `${ROUTER}${LOAD}const q = query(load as typeof load, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "server source without a type assertion",
    },
    {
      label: "non-null server source",
      source: `${ROUTER}${LOAD}const a = action(load!);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "server source without a type assertion",
    },
    {
      label: "cast GET argument",
      source: `${ROUTER}import { GET } from "@solidjs/web/server-functions";\n${LOAD}const q = query(GET(load as typeof load), "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "server source without a type assertion",
    },
    {
      label: "cast GET alias",
      source: `${ROUTER}import { GET } from "@solidjs/web/server-functions";\n${LOAD}const g = GET(load) as unknown;\nconst q = query(g, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "server source without a type assertion",
    },
    {
      label: "Router action over GET(...)",
      source: `${ROUTER}import { GET } from "@solidjs/web/server-functions";\n${LOAD}const a = action(GET(load));\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "action takes no GET(...) source",
    },
    {
      label: "Router action over a GET server function definition",
      source: `${ROUTER}import { GET } from "@solidjs/web/server-functions";\nconst save = GET(async (x: string): Promise<string> => { "use server"; return x; });\nconst a = action(save);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "an action source is a server function without GET",
    },
    {
      label: "solid-js action over a GET server function definition",
      source:
        'import { action } from "solid-js";\nimport * as S from "@solidjs/web/server-functions";\nconst save = S.GET(async function save(x: string): Promise<string> { "use server"; return x; });\nconst a = action(save);\n',
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "an action source is a server function without GET",
    },
    {
      label: "solid-js action with an inline server source",
      source:
        'import { action } from "solid-js";\nconst a = action(async (x: string): Promise<string> => { "use server"; return x; });\n',
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: 'solid-js action takes no inline "use server" source',
    },
    {
      label: "namespace alias callee",
      source: `import * as R from "@solidjs/router";\n${LIST}const NS = R;\nconst q = NS.query(list, "k");\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "not a namespace alias",
    },
    {
      label: "live-refresh options outside the grammar",
      source: `${ROUTER}import { withLiveRefresh } from "karst/reactive-data";\n${LIST}const settings = { pollIntervalMs: 5 };\nconst q = withLiveRefresh(query(list, "k"), settings);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "withLiveRefresh options must be",
    },
    {
      label: "optimism options outside the grammar",
      source: `${ROUTER}import { withOptimism } from "karst/reactive-data";\n${LIST}const options = {};\nconst a = withOptimism(action(list), options);\n`,
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: "withOptimism options must be an object literal",
    },
    {
      label: "server module query",
      source: `"use server";\n${ROUTER}${LOAD}export const q = query(load, "k");\n`,
      code: "KST_SERVER_FUNCTION_INVALID",
      detail: 'a module "use server" directive cannot contain a native Solid query declaration',
    },
    {
      label: "server module action",
      source: `"use server";\n${ROUTER}${LOAD}const a = action(load);\nexport async function use(): Promise<unknown> { return a; }\n`,
      code: "KST_SERVER_FUNCTION_INVALID",
      detail: "cannot contain a native Solid action declaration",
    },
  ];

  for (const { label, source, code, detail } of refusals) {
    test(label, () => {
      let error: unknown;
      try {
        single(source);
      } catch (caught) {
        error = caught;
      }
      expect(error, label).toMatchObject({ code });
      expect((error as Error).message).toContain(detail);
      expect(
        (error as { repair: { params: Record<string, unknown> } }).repair.params,
      ).toMatchObject({ modulePath: MAIN });
    });
  }

  test("refusals name the declaration so admission locates them", () => {
    expect(() => single(`${ROUTER}${LIST}const q: unknown = query(list, "k");\n`)).toThrow(
      expect.objectContaining({
        repair: expect.objectContaining({ params: { declaration: "q", modulePath: MAIN } }),
      }),
    );
  });

  test("a destructured target names its first bound name", () => {
    expect(() => single(`${ROUTER}${LIST}const { a, b } = query(list, "k");\n`)).toThrow(
      expect.objectContaining({
        repair: expect.objectContaining({ params: { declaration: "a", modulePath: MAIN } }),
      }),
    );
  });

  test("a client value through a cast stays a client source", () => {
    expect(
      kinds(single(`${ROUTER}${LIST}const q = query(list as typeof list, "k");\n`).declarations),
    ).toEqual([{ path: MAIN, name: "q", kind: "RouterClientQueryDecl", serverCandidate: "none" }]);
  });
});

describe("KST_SERVER_FUNCTION_INVALID enclosing client captures", () => {
  const capture = (body: string) =>
    `${ROUTER}export function View(props: { id: string }) {\n${body}\n  return <p />;\n}\n`;

  test("a component-body inline server function capturing a component binding or prop refuses", () => {
    const source = capture(
      '  const local = 1;\n  const q = query(async (): Promise<number> => { "use server"; return local + Number(props.id); }, "k");',
    );
    expect(() => single(source)).toThrow(
      expect.objectContaining({
        code: "KST_SERVER_FUNCTION_INVALID",
        message: expect.stringContaining(
          'captures enclosing client bindings "local", "props"; pass them as an explicit argument',
        ),
        repair: {
          id: "fix-server-operation",
          params: { reason: "enclosing-capture", captures: ["local", "props"], modulePath: MAIN },
        },
      }),
    );
    expect(() =>
      refuseEnclosingClientCapturesV1(
        MAIN,
        parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).proto,
      ),
    ).toThrow(/enclosing client bindings/u);
  });

  test("a capture from a closure nested inside the server function refuses", () => {
    const source = capture(
      '  const local = 1;\n  const q = query(async (): Promise<number[]> => { "use server"; return [1].map((n) => n + local); }, "k");',
    );
    expect(() => single(source)).toThrow(
      expect.objectContaining({
        code: "KST_SERVER_FUNCTION_INVALID",
        message: expect.stringContaining('client binding "local"; pass it'),
      }),
    );
  });

  test("module bindings, imports, own parameters and inner locals are not captures", () => {
    const source =
      `${ROUTER}const base = 1;\nexport function View() {\n` +
      '  const q = query(async (n: number): Promise<number> => { "use server"; const inner = n; return [inner].map((x) => x + base)[0]!; }, "k");\n' +
      "  return <p>{String(q)}</p>;\n}\n";
    expect(kinds(single(source).declarations)).toEqual([
      {
        path: MAIN,
        name: "q",
        kind: "RouterServerQueryDecl",
        serverCandidate: "inline-use-server",
      },
    ]);
  });
});

describe("multi-module classification", () => {
  const server: File = {
    path: "app/server.ts",
    source: `"use server";\n${LOAD.replace("async function", "export async function").replace('  "use server";\n', "")}`,
  };
  const hop: File = { path: "app/hop.ts", source: 'export { load } from "./server";\n' };
  const get: File = {
    path: "app/get.ts",
    source:
      'import { GET } from "@solidjs/web/server-functions";\nimport { load } from "./server";\nexport const getLoad = GET(load);\n',
  };
  const router: File = {
    path: "app/router.ts",
    source: 'import { query as q } from "@solidjs/router";\nexport const myQuery = q;\n',
  };
  const main: File = {
    path: MAIN,
    source: [
      'import { load as viaHop } from "./hop";',
      'import { getLoad } from "./get";',
      'import { myQuery } from "./router";',
      'import { action, query } from "@solidjs/router";',
      LIST,
      'export const hopped = query(viaHop, "hopped");',
      'export const gotten = query(getLoad, "gotten");',
      'export const aliased = myQuery(list, "aliased");',
      "export const act = action(viaHop);",
      "",
    ].join("\n"),
  };

  test("re-export hop, GET chain and callee alias classify with the modules they read", async () => {
    const files = [server, hop, get, router, main];
    const result = classify(files);
    expect(
      result.declarations.map(({ name, kind, serverCandidate, reads }) => ({
        name,
        kind,
        serverCandidate,
        reads,
      })),
    ).toEqual([
      {
        name: "hopped",
        kind: "RouterServerQueryDecl",
        serverCandidate: "named-use-server",
        reads: ["app/hop.ts", "app/server.ts"],
      },
      {
        name: "gotten",
        kind: "RouterServerQueryDecl",
        serverCandidate: "explicit-get-use-server",
        reads: ["app/get.ts", "app/server.ts"],
      },
      {
        name: "aliased",
        kind: "RouterClientQueryDecl",
        serverCandidate: "none",
        reads: ["app/router.ts"],
      },
      {
        name: "act",
        kind: "RouterServerActionDecl",
        serverCandidate: "named-use-server",
        reads: ["app/hop.ts", "app/server.ts"],
      },
    ]);
    expect(result.declarations[1]!.explicitGet).toEqual({
      path: "app/get.ts",
      occurrence: [2, 2],
      origin: { path: "app/get.ts", local: "GET" },
    });
    expect([...result.serverQueryModules]).toEqual([MAIN]);
    expect([...result.roots.named]).toEqual(["app/server.ts\0load"]);
    await expectProjectAgrees(files, result);
  });

  // A bounded normalization of `main` reads the hop, GET and alias modules as support
  // its outside imports are answered with, and classifies as the full project does.
  test("bounded normalization classifies through the support modules its outside imports read", async () => {
    const files = [server, hop, get, router, main];
    const options = { admitsVehicleSpecifier: () => true };
    const full = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });
    const bounded = await normalizeProjectModulesForColdDerivation(
      [main],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...options,
        resolveOutsideImports: answerOutsideImportsFrom(full, [MAIN]),
        outsideModules: () => full.files,
      },
      () => {},
      () => {},
      new Set(files.map((file) => file.path)),
    );
    const fullMain = full.files.find((file) => file.path === MAIN)!;
    expect(bounded.files.flatMap((file) => nfKinds(file.path, file.nf))).toEqual(
      nfKinds(MAIN, fullMain.nf),
    );
    expect(bounded.files[0]!.nf.id).toBe(fullMain.nf.id);
    // Without support the declaring modules are unknown and every query is a client query.
    const unanswered = await normalizeProjectModulesForColdDerivation(
      [main],
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...options,
        resolveOutsideImports: () => ({ rows: [], support: [] }),
        outsideModules: () => full.files,
      },
      () => {},
      () => {},
      new Set(files.map((file) => file.path)),
    );
    expect(nfKinds(MAIN, unanswered.files[0]!.nf).map(({ kind }) => kind)).not.toContain(
      "RouterServerQueryDecl",
    );
  });

  test("a server module's exported const is a server value", () => {
    const aliasServer: File = {
      path: "app/server.ts",
      source:
        '"use server";\nconst impl = async (): Promise<number> => 1;\nexport const loadAlias = impl;\n',
    };
    const consumer: File = {
      path: MAIN,
      source: `${ROUTER}import { loadAlias } from "./server";\nexport const q = query(loadAlias, "q");\n`,
    };
    const result = classify([aliasServer, consumer]);
    expect(kinds(result.declarations)).toEqual([
      { path: MAIN, name: "q", kind: "RouterServerQueryDecl", serverCandidate: "named-use-server" },
    ]);
    expect([...result.roots.named]).toEqual(["app/server.ts\0loadAlias"]);
  });

  test("an imported server function aliased through a cast refuses", () => {
    const castAlias: File = {
      path: "app/alias.ts",
      source: 'import { load } from "./server";\nexport const l2 = load as typeof load;\n',
    };
    const consumer: File = {
      path: MAIN,
      source: `${ROUTER}import { l2 } from "./alias";\nexport const q = query(l2, "q");\n`,
    };
    expect(() => classify([server, castAlias, consumer])).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message: expect.stringContaining("server source without a type assertion"),
      }),
    );
  });

  test("a solid-js action over a named server function makes it a server-operation root", () => {
    const consumer: File = {
      path: MAIN,
      source:
        'import { action } from "solid-js";\nimport { load } from "./server";\nexport const save = action(load);\n',
    };
    const result = classify([server, consumer]);
    expect(kinds(result.declarations)).toEqual([
      { path: MAIN, name: "save", kind: "CoreActionDecl", serverCandidate: "none" },
    ]);
    expect([...result.roots.named]).toEqual(["app/server.ts\0load"]);
  });

  test("a server module's export let is admitted state and a server value like its export const", async () => {
    const letServer: File = {
      path: "app/server.ts",
      source:
        '"use server";\nexport let count = 0;\nexport let load = async (): Promise<number> => count;\n',
    };
    const consumer: File = {
      path: MAIN,
      source: `${ROUTER}import { load } from "./server";\nexport const q = query(load, "q");\nexport const act = action(load);\n`,
    };
    const files = [letServer, consumer];
    const result = classify(files);
    expect(kinds(result.declarations)).toEqual([
      { path: MAIN, name: "q", kind: "RouterServerQueryDecl", serverCandidate: "named-use-server" },
      {
        path: MAIN,
        name: "act",
        kind: "RouterServerActionDecl",
        serverCandidate: "named-use-server",
      },
    ]);
    expect([...result.roots.named]).toEqual(["app/server.ts\0load"]);
    expect(
      dataClassificationSurfaceV1(lowerProject([letServer])[0]!.module).traces.get("load"),
    ).toBe("server");
    await expectProjectAgrees(files, result);
  });

  test("project normalization admits the server-export alias as a server query and records its root", async () => {
    const aliasServer: File = {
      path: "app/server.ts",
      source:
        '"use server";\nconst impl = async (): Promise<number> => 1;\nexport const loadAlias: () => Promise<number> = impl;\n',
    };
    const consumer: File = {
      path: MAIN,
      source: `${ROUTER}import { loadAlias } from "./server";\nexport const q = query(loadAlias, "q");\n`,
    };
    const files = [aliasServer, consumer];
    await expectProjectAgrees(files, classify(files));
  });

  test("project normalization refuses a server module's data declaration with KST_SERVER_FUNCTION_INVALID at the declaration", async () => {
    const serverQuery: File = {
      path: "app/server.ts",
      source: `"use server";\n${ROUTER}export async function load(): Promise<number> { return 1; }\nexport const q = query(load, "k");\n`,
    };
    await expect(
      normalizeProjectModules([serverQuery], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      repair: {
        params: { declaration: "q", modulePath: "app/server.ts", candidateFile: "app/server.ts" },
      },
    });
  });

  test("project normalization classifies through a synthesized import", async () => {
    const consumer: File = { path: MAIN, source: `${ROUTER}export const q = query(load, "q");\n` };
    const project = await normalizeProjectModules([server, consumer], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
      autoRepair: true,
    });
    expect(project.files.flatMap((file) => nfKinds(file.path, file.nf))).toEqual([
      { path: MAIN, name: "q", kind: "RouterServerQueryDecl" },
    ]);
  });

  test("a drizzle query operator is admitted in a module whose named-server query proves it server", async () => {
    const consumer: File = {
      path: MAIN,
      source: `${ROUTER}import { eq } from "drizzle-orm";\nimport { load } from "./server";\nexport const q = query(load, "q");\nexport const op = eq;\n`,
    };
    const options = {
      admitsVehicleSpecifier: (specifier: string) => specifier === "@solidjs/router",
    };
    await expect(
      normalizeProjectModules([server, consumer], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...options,
      }),
    ).resolves.toBeDefined();
    const client: File = {
      ...consumer,
      source: consumer.source.replace("query(load", "query(async (): Promise<number> => 1"),
    };
    await expect(
      normalizeProjectModules([server, client], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...options,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining('import "eq" from "drizzle-orm" is not admitted here'),
    });
  });

  test("a server module's data declaration refuses KST_SERVER_FUNCTION_INVALID before any server-export meaning", () => {
    const serverQuery: File = {
      path: "app/server.ts",
      source: `"use server";\n${ROUTER}export async function load(): Promise<number> { return 1; }\nexport const q = query(load, "k");\n`,
    };
    expect(() => classify([serverQuery])).toThrow(
      expect.objectContaining({
        code: "KST_SERVER_FUNCTION_INVALID",
        repair: expect.objectContaining({
          params: expect.objectContaining({ declaration: "q", modulePath: "app/server.ts" }),
        }),
      }),
    );
  });

  test("direct client calls of named server functions are roots; server-side calls are not", () => {
    const caller: File = {
      path: MAIN,
      source:
        'import { load } from "./server";\nexport function View() { void load(); return <p />; }\n',
    };
    expect([...classify([server, caller]).roots.named]).toEqual(["app/server.ts\0load"]);
    const serverSide: File = {
      path: MAIN,
      source:
        'import { load } from "./server";\nexport async function run(): Promise<number> { "use server"; return load(); }\n',
    };
    expect([...classify([server, serverSide]).roots.named]).toEqual([]);
    const otherServer: File = {
      path: "app/other.ts",
      source:
        '"use server";\nimport { load } from "./server";\nexport async function run(): Promise<number> { return load(); }\n',
    };
    expect([...classify([server, otherServer]).roots.named]).toEqual([]);
  });
});

describe("check mode", () => {
  const files: File[] = [
    {
      path: "app/server.ts",
      source: '"use server";\nexport async function load(): Promise<number> { return 1; }\n',
    },
    {
      path: MAIN,
      source: `${ROUTER}import { load } from "./server";\n${LIST}export const todos = query(load, "todos");\nexport const local = query(list, "local");\nexport const plain = list();\n`,
    },
  ];

  function classified(): Map<string, NormNode> {
    const result = classify(files);
    return new Map([...result.modules].map(([path, module]) => [path, assignIdsSync(module)]));
  }

  test("classified NF has no mismatches; fact-free NF reports what the pass writes", () => {
    const modules = classified();
    const moduleAt = (path: string) => modules.get(path);
    const check = classifyModuleDataDeclarationsV1(MAIN, modules.get(MAIN)!, moduleAt);
    expect(check.mismatches).toEqual([]);
    expect(kinds(check.declarations)).toEqual(kinds(classify(files).declarations));
    expect([...check.reads]).toEqual(["app/server.ts"]);
    expect(() => checkModuleDataClassificationV1(MAIN, modules.get(MAIN)!, moduleAt)).not.toThrow();

    const unclassified = assignIdsSync(lowerProject(files)[1]!.module);
    const raw = classifyModuleDataDeclarationsV1(MAIN, unclassified, moduleAt);
    expect(
      raw.mismatches.map(({ name, expected, actual }) => ({ name, expected, actual })),
    ).toEqual([
      { name: "todos", expected: "RouterServerQueryDecl", actual: "VarDecl" },
      { name: "local", expected: "RouterClientQueryDecl", actual: "VarDecl" },
    ]);
    expect(() => checkModuleDataClassificationV1(MAIN, unclassified, moduleAt)).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message: expect.stringContaining(
          "native data declaration kind differs from its classification: todos is VarDecl",
        ),
      }),
    );
  });

  test("module reads include candidates that are not declarations", () => {
    const helper: File = {
      path: "app/helper.ts",
      source: "export const helper = (n: number): number => n;\n",
    };
    const caller: File = {
      path: MAIN,
      source: 'import { helper } from "./helper";\nexport const x = helper(1);\n',
    };
    const [helperModule, callerModule] = lowerProject([helper, caller]).map((file) =>
      assignIdsSync(file.module),
    );
    const check = classifyModuleDataDeclarationsV1(MAIN, callerModule!, (path) =>
      path === helper.path ? helperModule : undefined,
    );
    expect(check.declarations).toEqual([]);
    expect([...check.reads]).toEqual(["app/helper.ts"]);
  });

  test("a wrong side or a declaration over an ordinary call refuses KST_UNSUPPORTED_SOURCE_FORM", () => {
    const modules = classified();
    const main = modules.get(MAIN)!;
    const forge = (index: number, kind: string): NormNode =>
      assignIdsSync({
        ...main,
        children: main.children.map((statement, at) =>
          at === index ? { ...statement, kind } : statement,
        ),
      } as ProtoNode);
    const moduleAt = (path: string) => modules.get(path);
    const todos = main.children.findIndex((statement) => statement.atoms[0] === "todos");
    const wrongSide = forge(todos, "RouterClientQueryDecl");
    expect(classifyModuleDataDeclarationsV1(MAIN, wrongSide, moduleAt).mismatches).toEqual([
      {
        occurrence: [todos],
        name: "todos",
        expected: "RouterServerQueryDecl",
        actual: "RouterClientQueryDecl",
      },
    ]);
    expect(() => checkModuleDataClassificationV1(MAIN, wrongSide, moduleAt)).toThrow(
      expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
    );

    // A declaration whose call is not a data export: the pass would keep the VarDecl.
    const plainIndex = main.children.findIndex(
      (statement) => statement.kind === "VarDecl" && statement.children[0]!.atoms[0] === "plain",
    );
    const plain = main.children[plainIndex]!;
    const ordinaryAsQuery = assignIdsSync({
      ...main,
      children: main.children.map((statement, at) =>
        at === plainIndex
          ? {
              kind: "RouterClientQueryDecl",
              atoms: ["plain"],
              children: [plain.children[2]!, { kind: "Missing", atoms: [], children: [] }],
              exported: true,
            }
          : statement,
      ),
    } as ProtoNode);
    expect(classifyModuleDataDeclarationsV1(MAIN, ordinaryAsQuery, moduleAt).mismatches).toEqual([
      {
        occurrence: [plainIndex],
        name: "plain",
        expected: "ordinary",
        actual: "RouterClientQueryDecl",
      },
    ]);
  });

  test('check mode follows the server module: losing "use server" flips the expected side', () => {
    const modules = classified();
    const client = assignIdsSync(
      lowerProject([
        {
          path: "app/server.ts",
          source: "export async function load(): Promise<number> { return 1; }\n",
        },
      ])[0]!.module,
    );
    const moduleAt = (path: string) => (path === "app/server.ts" ? client : modules.get(path));
    expect(
      classifyModuleDataDeclarationsV1(MAIN, modules.get(MAIN)!, moduleAt).mismatches.map(
        ({ name, expected }) => ({ name, expected }),
      ),
    ).toEqual([{ name: "todos", expected: "RouterClientQueryDecl" }]);
  });
});

describe("invalidation classification surfaces", () => {
  const surfaceOf = (path: string, source: string) =>
    dataClassificationSurfaceV1(
      assignIdsSync(
        lowerProject([
          { path, source },
          { path: "app/server.ts", source: "" },
        ])[0]!.module,
      ),
    );

  test("traces serialize what classification reads through each export", () => {
    const server = surfaceOf(
      "app/server.ts",
      '"use server";\nexport async function load(): Promise<number> { return 1; }\nconst impl = async (): Promise<number> => 2;\nexport const alias = impl;\n',
    );
    expect(Object.fromEntries(server.traces)).toEqual({ load: "server", alias: "server" });
    expect(Object.fromEntries(server.kindClasses)).toEqual({ load: "ordinary", alias: "ordinary" });

    const get = surfaceOf(
      "app/get.ts",
      'import { GET } from "@solidjs/web/server-functions";\nimport { load } from "./server";\nexport const getLoad = GET(load);\n',
    );
    expect(get.traces.get("getLoad")).toBe(
      "call(pkg(@solidjs/web/server-functions,GET),1,import(project,app/server.ts,load))",
    );
    expect(Object.fromEntries(get.exportsByImport)).toEqual({ "app/server.ts\0load": ["getLoad"] });

    const hop = surfaceOf("app/hop.ts", 'export { load } from "./server";\n');
    expect(hop.traces.get("load")).toBe("reexport(project,app/server.ts,load)");
    expect(Object.fromEntries(hop.exportsByImport)).toEqual({ "app/server.ts\0load": ["load"] });

    const router = surfaceOf(
      "app/router.ts",
      'import * as R from "@solidjs/router";\nconst q = R.query;\nexport const myQuery = q;\n',
    );
    expect(router.traces.get("myQuery")).toBe("pkg(@solidjs/router,query)");
  });

  test('deltas: losing "use server" changes traces; a body edit changes nothing', () => {
    const before = surfaceOf(
      "app/server.ts",
      '"use server";\nexport async function load(): Promise<number> { return 1; }\nconst impl = async (): Promise<number> => 2;\nexport const getTodos = impl;\n',
    );
    const edited = surfaceOf(
      "app/server.ts",
      '"use server";\nexport async function load(): Promise<number> { return 3; }\nconst impl = async (): Promise<number> => 4;\nexport const getTodos = impl;\n',
    );
    const client = surfaceOf(
      "app/server.ts",
      "export async function load(): Promise<number> { return 1; }\nconst impl = async (): Promise<number> => 2;\nexport const getTodos = impl;\n",
    );
    expect(dataClassificationSurfaceDeltaV1(before, edited)).toEqual({
      traces: new Set(),
      kindClasses: new Set(),
    });
    expect(dataClassificationSurfaceDeltaV1(before, client)).toEqual({
      traces: new Set(["load", "getTodos"]),
      kindClasses: new Set(),
    });
    expect(dataClassificationSurfaceDeltaV1(undefined, client).traces).toEqual(
      new Set(["load", "getTodos"]),
    );
  });

  test("kind classes follow classified declarations", () => {
    const source =
      `${ROUTER}import { action as coreAction } from "solid-js";\n${LIST}` +
      `export const q = query(list, "q");\nexport const a = action(list);\nexport const c = coreAction(list);\n`;
    const classifiedModule = assignIdsSync(single(source).modules.get(MAIN)!);
    const surface = dataClassificationSurfaceV1(classifiedModule);
    expect(Object.fromEntries(surface.kindClasses)).toEqual({
      q: "query",
      a: "router-action",
      c: "core-action",
    });
    const ordinary = surfaceOf(
      MAIN,
      `${LIST}export const q = list;\nexport const a = list;\nexport const c = list;\n`,
    );
    expect(dataClassificationSurfaceDeltaV1(surface, ordinary).kindClasses).toEqual(
      new Set(["q", "a", "c"]),
    );
  });
});

describe("reclassification selection", () => {
  const server = (directive: string) => ({
    path: "app/server.ts",
    source: `export async function fetchX(id: string) {\n${directive}  return id;\n}\n\nexport const other = 1;\n`,
  });
  const hop = { path: "app/hop.ts", source: 'export { fetchX } from "./server";\n' };
  const load = {
    path: "app/load.ts",
    source: `${ROUTER}import { fetchX } from "./hop";\n\nexport const load = query(fetchX, "load");\n`,
  };
  const bystander = {
    path: "app/bystander.ts",
    source: 'import { other } from "./server";\n\nexport const twice = other * 2;\n',
  };

  /** Selection after `"use server"` leaves `fetchX`, over `files`' import and re-export rows. */
  async function select(files: readonly File[]) {
    const options = { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true };
    const before = await normalizeProjectModules([server('  "use server";\n'), ...files], options);
    const after = await normalizeProjectModules([server(""), ...files], options);
    // The changed module as edited; every other module as accepted, before re-derivation.
    const nfAt = (path: string) =>
      (path === "app/server.ts" ? after : before).files.find((file) => file.path === path)?.nf;
    const importers = (target: string): ReclassificationImporterV1[] =>
      before.files.flatMap((file) =>
        file.nf.children.flatMap((statement) => {
          if (!ImportDecl.is(statement) || ImportDecl.target(statement) !== target) return [];
          return Array.from({ length: ImportDecl.bindingCount(statement) }, (_, at) => ({
            sourcePath: file.path,
            imported: ImportDecl.bindingImported(statement, at),
            local: statement.exported === true ? null : ImportDecl.bindingLocal(statement, at),
          }));
        }),
      );
    const checked: string[] = [];
    const selection = selectReclassificationV1({
      changed: [
        {
          path: "app/server.ts",
          before: before.files.find((file) => file.path === "app/server.ts")!.nf,
          after: after.files.find((file) => file.path === "app/server.ts")!.nf,
        },
      ],
      importersOf: importers,
      moduleAt: nfAt,
      observeCheck: () => checked.push("check"),
    });
    return { selection, checks: checked.length };
  }

  test("a surface change reaches an unchanged importer through a re-export and reports its kind mismatch", async () => {
    const { selection, checks } = await select([hop, load, bystander]);
    expect(checks).toBe(2);
    expect([...selection.reclassified]).toEqual([load.path]);
  });

  test("a module importing nothing the delta names is not checked", async () => {
    const { selection, checks } = await select([bystander]);
    expect(checks).toBe(0);
    expect(selection.reclassified.size).toBe(0);
  });
});

describe("resolution bounds", () => {
  const chain = (length: number) =>
    `${ROUTER}${LIST}export function View() {\n  const a0 = list;\n${Array.from({ length }, (_, i) => `  const a${i + 1} = a${i};\n`).join("")}` +
    `  const q = query(a${length}, "k");\n  return <p>{String(q)}</p>;\n}\n`;

  test("an alias chain within the bound classifies through every hop", () => {
    expect(kinds(single(chain(200)).declarations)).toEqual([
      { path: MAIN, name: "q", kind: "RouterClientQueryDecl", serverCandidate: "none" },
    ]);
  });

  test("an alias chain beyond the bound refuses KST_SOURCE_NESTING_DEPTH_EXCEEDED instead of exhausting the stack", () => {
    expect(() => single(chain(1000))).toThrow(
      expect.objectContaining({
        code: "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
        message: expect.stringContaining("exceeds the resolution depth bound"),
      }),
    );
  });

  test("many declarations sharing one alias chain classify (each hop resolved once per pass)", () => {
    // Deeper than the bound in total; each declaration resolves one new hop past the cached ones.
    const length = 300;
    const source =
      `${ROUTER}${LOAD}export function View() {\n  const a0 = load;\n` +
      Array.from(
        { length },
        (_, i) => `  const a${i + 1} = a${i};\n  const q${i} = query(a${i + 1}, "k${i}");\n`,
      ).join("") +
      "  return <p />;\n}\n";
    const result = single(source);
    expect(result.declarations).toHaveLength(length);
    expect(
      result.declarations.every((declaration) => declaration.kind === "RouterServerQueryDecl"),
    ).toBe(true);
  });
});

describe("ctx in a component body", () => {
  test("a ctx binding is an ordinary name", () => {
    const source = `${ROUTER}export function View() {\n  const ctx = 1;\n  const q = query(async (): Promise<number> => ctx, "k");\n  return <p>{String(q)}</p>;\n}\n`;
    expect(() =>
      parseModuleToProto(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).not.toThrow();
  });
});
