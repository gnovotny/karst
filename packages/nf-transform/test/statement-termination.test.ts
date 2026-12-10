/** Canonical declaration printing and source-site correspondence. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import { STMT_KINDS, isImportStatement, type NormNode } from "@karst/nf-core";

import { type DeclShapeNode } from "../src/decl-shape";
import { normalizeProjectModules } from "./solid-source";
import { printModule, printTopLevelDecl, printTopLevelDeclWithSites } from "../src/print";
import { printProject } from "../src/print-project";
import { type NormalizeProjectOptions, type ProjectSource } from "../src/project";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures");

function load(...relPaths: string[]): ProjectSource {
  return relPaths.map((rel) => ({
    path: `app/${rel.split("/").pop()!}`,
    source: readFileSync(join(FIXTURES, rel), "utf8"),
  }));
}

const admitsSolidJs = (specifier: string) => specifier === "solid-js";
const solidJsVehicle: NormalizeProjectOptions = {
  catalogRecords: EMPTY_CATALOG_RECORDS,
  admitsVehicleSpecifier: admitsSolidJs,
};

const GOLDENS: readonly { name: string; files: readonly string[] }[] = [
  { name: "cc2 decls-toplevel", files: ["cc2/decls-toplevel/app/main.tsx"] },
  {
    name: "cc2 component-basic",
    files: ["cc2/component-basic/app/task-title.tsx", "cc2/component-basic/app/main.tsx"],
  },
  { name: "cc3 show-basic", files: ["cc3/show-basic/app/main.tsx"] },
  { name: "cc3 for-entities", files: ["cc3/for-entities/app/main.tsx"] },
];

test("declName refuses a pattern binder coded, rather than reading undefined off it", async () => {
  // Defence in depth. Normalization refuses `export const [E] = collection(...)`
  // KST_MALFORMED_WIRE_INPUT before any honest caller reaches `declName`, but a hand-built or
  // already-admitted graph can carry a pattern binder. Reading `atoms[0]` off
  // an ArrayPattern yielded `undefined`, and the admission gate then threw an
  // UNCODED `Cannot read properties of undefined (reading 'length')`.
  const { declName, isEntityDecl } = await import("../src/decl-shape");
  const patternEntity: DeclShapeNode = {
    kind: "VarDecl",
    atoms: [],
    children: [
      {
        kind: "ArrayPattern",
        atoms: [],
        children: [{ kind: "Ident", atoms: ["E"], children: [] }],
      },
      { kind: "Missing", atoms: [], children: [] },
      {
        kind: "CollectionDecl",
        atoms: [],
        children: [
          { kind: "StrLit", atoms: ["e"], children: [] },
          { kind: "ObjectLit", atoms: [], children: [] },
          { kind: "Missing", atoms: [], children: [] },
        ],
      },
    ],
  };
  expect(isEntityDecl(patternEntity)).toBe(true);
  let caught: unknown;
  try {
    declName(patternEntity);
  } catch (e) {
    caught = e;
  }
  expect((caught as { code?: string }).code).toBe("KST_MALFORMED_WIRE_INPUT");
  expect((caught as Error).message).toMatch(/must be a bare identifier, not ArrayPattern/);
  // Control: the ordinary shape still reads its name.
  expect(
    declName({
      kind: "VarDecl",
      atoms: [],
      children: [{ kind: "Ident", atoms: ["E"], children: [] }],
    }),
  ).toBe("E");
});

const walkNodes = (root: NormNode, visit: (node: NormNode) => void): void => {
  visit(root);
  for (const child of root.children) walkNodes(child, visit);
};

/** The named InlineServerCallableDecl has no source spelling (`kind-corpus.ts` builds it). */
// Bare imports lower to `SideEffectImport`.
const CENSUS_KINDS = [...STMT_KINDS]
  .filter((kind) => kind !== "InlineServerCallableDecl" && kind !== "SideEffectImport")
  .sort();

/** One source per statement kind `stmt()` prints — the census the sidecar must cover. */
const SIDECAR_CENSUS: readonly {
  kind: string;
  source: string;
  /** Classification reads the source; the options only admit the native data vehicles. */
  nativeData?: true;
  typeVehicle?: true;
}[] = [
  { kind: "Block", source: "{ const local = 1; }\n" },
  { kind: "VarDecl", source: "const x = 1;\n" },
  { kind: "EnumDecl", source: 'enum E {\n  A = 1,\n  B,\n  C = "c",\n}\n' },
  {
    kind: "GlobalAugmentation",
    source: "declare global {\n  interface Window {\n    k: number;\n  }\n  var g: number;\n}\n",
  },
  {
    kind: "FuncOverload",
    source:
      "export function f(a: string): string;\nexport function f(a: string): string {\n  return a;\n}\n",
  },
  { kind: "ExprStmt", source: 'console.log("deal");\n' },
  { kind: "Return", source: "function f() {\n  return 1;\n}\n" },
  { kind: "Throw", source: "function f() {\n  throw 1;\n}\n" },
  {
    kind: "Try",
    source:
      "function f() {\n  try {\n    return 1;\n  } catch (e) {\n    throw e;\n  } finally {\n    return 2;\n  }\n}\n",
  },
  {
    kind: "If",
    source: "function f() {\n  if (true) {\n    return 1;\n  } else {\n    return 2;\n  }\n}\n",
  },
  { kind: "While", source: "function f() {\n  while (true) {\n    break;\n  }\n}\n" },
  { kind: "ForOf", source: "function f(xs) {\n  for (const x of xs) {\n    continue;\n  }\n}\n" },
  {
    kind: "For",
    source:
      "function f(xs) {\n  for (let i = 0; i < xs.length; i++) {\n    continue;\n  }\n  for (;;) {\n    break;\n  }\n}\n",
  },
  {
    kind: "SwitchStmt",
    source: [
      "function f(mode) {",
      "  switch (mode) {",
      "    case 0:",
      '      const label = "zero";',
      "      break;",
      "    default:",
      "      return label;",
      "    case 1:",
      '      return "one";',
      "  }",
      "}",
      "",
    ].join("\n"),
  },
  { kind: "Break", source: "function f() {\n  while (true) {\n    break;\n  }\n}\n" },
  {
    kind: "Continue",
    source: "function f(xs) {\n  for (const x of xs) {\n    continue;\n  }\n}\n",
  },
  { kind: "FuncDecl", source: "function save() {\n  return 1;\n}\n" },
  {
    // An inline server function (`InlineServerFunction`, an expression) inside the declaration.
    kind: "RouterServerQueryDecl",
    source:
      'import { query as routerQuery } from "@solidjs/router";\n' +
      'const saveTodo = routerQuery(async (title: string): Promise<string> => { "use server"; return title; }, "save");\n',
    nativeData: true,
  },
  {
    kind: "CoreActionDecl",
    source:
      'import { action as coreAction } from "solid-js";\nfunction saveTodo(title: string): string { return title; }\nconst save = coreAction(saveTodo);\n',
    nativeData: true,
  },
  {
    kind: "RouterClientActionDecl",
    source:
      'import { action as routerAction } from "@solidjs/router";\nfunction saveTodo(title: string): string { return title; }\nconst save = routerAction(saveTodo);\n',
    nativeData: true,
  },
  {
    kind: "RouterServerActionDecl",
    source:
      'import { action as routerAction } from "@solidjs/router";\nasync function saveTodo(title: string): Promise<string> {\n  "use server";\n  return title;\n}\nconst save = routerAction(saveTodo);\n',
    nativeData: true,
  },
  {
    kind: "RouterClientQueryDecl",
    source:
      'import { query as routerQuery } from "@solidjs/router";\nasync function listTodos(): Promise<readonly string[]> { return []; }\nconst todos = routerQuery(listTodos, "todos");\n',
    nativeData: true,
  },
  {
    kind: "RouterServerQueryDecl",
    source:
      'import { query as routerQuery } from "@solidjs/router";\nasync function listTodos(): Promise<readonly string[]> {\n  "use server";\n  return [];\n}\nconst todos = routerQuery(listTodos, "todos");\n',
    nativeData: true,
  },
  { kind: "TypeAliasDecl", source: "type Rows<T> = AsyncIterable<T[]>;\n" },
  {
    kind: "InterfaceDecl",
    source: "interface Row<T> extends ReadonlyArray<T> { label: string; }\n",
  },
  {
    kind: "ImportDecl",
    source: 'import type { Accessor } from "solid-js";\ntype Keep = Accessor<string>;\n',
    typeVehicle: true,
  },
  {
    kind: "NamespaceImportDecl",
    source:
      'import * as solid from "solid-js";\nexport function sig(s: typeof solid.createSignal) {\n  return s;\n}\n',
    typeVehicle: true,
  },
  {
    kind: "ComponentDecl",
    source: "export function Card(props: {}) {\n  return <Stack />;\n}\n",
  },
  {
    kind: "ClassDecl",
    source:
      "export class Counter {\n  private value = 0;\n  increment() {\n    return ++this.value;\n  }\n}\n",
  },
];

describe("printTopLevelDeclWithSites — one implementation, two façades", () => {
  test("census sources cover every statement kind stmt() prints", () => {
    const covered = new Set(SIDECAR_CENSUS.map((row) => row.kind));
    expect([...covered].sort()).toEqual(CENSUS_KINDS);
  });

  test("printTopLevelDeclWithSites(node).text === printTopLevelDecl(node) over every census kind", async () => {
    const seen = new Set<string>();
    for (const row of SIDECAR_CENSUS) {
      const options =
        row.typeVehicle === true
          ? {
              admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js",
              authorImportableMembership: new Map([
                ["solid-js", new Set(["Accessor", "createSignal"])],
              ]),
            }
          : row.nativeData === undefined
            ? undefined
            : {
                admitsVehicleSpecifier: (specifier: string) =>
                  specifier ===
                  (row.source.includes("@solidjs/router") ? "@solidjs/router" : "solid-js"),
              };
      const project = await normalizeProjectModules(
        [{ path: "app/main.tsx", source: row.source }],
        { catalogRecords: EMPTY_CATALOG_RECORDS, ...options },
      );
      const graph = project.files[0]!.nf;
      // The module print leaves one empty line after its import statements.
      const lastImport = graph.children.reduce(
        (last, decl, index) => (isImportStatement(decl) ? index : last),
        -1,
      );
      const declarationText = `${graph.children
        .map((decl, index) => {
          const printed = printTopLevelDeclWithSites(
            decl,
            undefined,
            SINGLE_SOURCE_PRINT_SPECIFIERS,
          );
          expect(printed.text, row.kind).toBe(
            printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS),
          );
          return index === lastImport && index < graph.children.length - 1
            ? `${printed.text}\n`
            : printed.text;
        })
        .join("\n")}\n`;
      const joined = declarationText;
      expect(joined, row.kind).toBe(
        printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      );
      const canonicalProjectSource = printProject(project)[0]!.text;
      const reparseOptions =
        row.typeVehicle === true
          ? {
              admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js",
              authorImportableMembership: new Map([
                ["solid-js", new Set(["Accessor", "createSignal"])],
              ]),
            }
          : row.nativeData === undefined
            ? undefined
            : {
                admitsVehicleSpecifier: (specifier: string) =>
                  specifier ===
                  (row.source.includes("@solidjs/router") ? "@solidjs/router" : "solid-js"),
              };
      const reparsed = (
        await normalizeProjectModules([{ path: "app/main.tsx", source: canonicalProjectSource }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          ...reparseOptions,
        })
      ).files[0]!.nf;
      expect(reparsed.id, row.kind).toBe(graph.id);

      walkNodes(graph, (node) => {
        if (!STMT_KINDS.has(node.kind)) return;
        seen.add(node.kind);
        const printed = printTopLevelDeclWithSites(node, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
        expect(printed.text, `${row.kind} → ${node.kind}`).toBe(
          printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS),
        );
      });
    }
    expect([...seen].sort()).toEqual(CENSUS_KINDS);
  });

  test("GOLDEN free-text bodies stay byte-identical through the sidecar", async () => {
    for (const g of GOLDENS) {
      const project = await normalizeProjectModules(load(...g.files), solidJsVehicle);
      for (const file of project.files) {
        // An import statement spells its target from its module path, which `printModule` holds.
        for (const decl of file.nf.children.filter((child) => !isImportStatement(child))) {
          expect(
            printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS).text,
            `${g.name} ${decl.kind}`,
          ).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));
        }
      }
    }
  });

  test("a RangeError yields failDepth() through both façades", () => {
    // A deep ArrayLit hits `d > MAX_NF_DEPTH` inside expr() and never reaches
    // the façade catch. A Proxy RangeError does. The catch is total: any
    // RangeError, not only stack overflow, becomes KST_SOURCE_NESTING_DEPTH_EXCEEDED.
    const bomb = new Proxy({} as NormNode, {
      get(_target, prop) {
        if (prop === "then") return undefined;
        throw new RangeError("Maximum call stack size exceeded");
      },
    });

    const expectDepth = (run: () => unknown): void => {
      let thrown: unknown;
      try {
        run();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    };

    expectDepth(() => printTopLevelDecl(bomb, SINGLE_SOURCE_PRINT_SPECIFIERS));
    expectDepth(() => printTopLevelDeclWithSites(bomb, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS));
  });
});
