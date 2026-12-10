/**
 * Interface declarations lower to structured InterfaceDecl nodes: type-only, printed back with their keyword, and resolvable across
 * project modules like an alias.
 */
import { describe, expect, test } from "vitest";
import { decode, encode, deepEqualNode, validateNode, type NormNode } from "@karst/nf-core";
import { InterfaceDecl } from "@karst/nf-core/nodes";
import { decodeRetainedNfModule, encodeRetainedNfModule } from "@karst/nf-core/retained-module";

import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { NormalizeError } from "../src/proto";
import { admitWireProject } from "../src/wire-admission";
import {
  issuedNormalizationOfV1,
  normalizationSidecarOfV1,
  restoreNormalizedFileV1,
} from "../src/project";
import { normalizeProjectModules, normalizeSource } from "./solid-source";
import { declaredTypeParams } from "./support/declared-type-params";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const refusalOf = async (source: string): Promise<NormalizeError> => {
  try {
    await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  } catch (error) {
    if (error instanceof NormalizeError) return error;
    throw error;
  }
  throw new Error("expected a refusal, got an admit");
};

const typeDecls = (root: NormNode): NormNode[] =>
  root.children.filter((node) => node.kind === "InterfaceDecl");

const roundTrips = async (source: string): Promise<{ g: NormNode; printed: string }> => {
  const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
    `${source}\n---\n${printed}`,
  ).toBe(true);
  return { g, printed };
};

describe("normalizing interface declarations", () => {
  test("an exported interface keeps its keyword and members through print", async () => {
    const { g, printed } = await roundTrips(
      "export interface ProjectRow { id: string; name?: string }",
    );
    const [decl] = typeDecls(g);
    expect(decl!.atoms).toEqual(["ProjectRow"]);
    expect(decl!.exported).toBe(true);
    expect(decl!.children.map((child) => child.kind)).toEqual([
      "InterfaceMembers",
      "Missing",
      "Missing",
      "Missing",
    ]);
    expect(printed).toBe("export interface ProjectRow {\n    id: string;\n    name?: string;\n}\n");
  });

  test("an interface below the module prints its members one indent in", async () => {
    const source = `declare global {
  interface Window {
    tally: number;
  }
}
export function f(): number {
  interface Local {
    n: number;
  }
  return ({ n: 1 } as Local).n;
}
`;
    expect((await roundTrips(source)).printed).toBe(source);
  });

  test("methods, call, construct and index signatures and type parameters round-trip", async () => {
    const { g, printed } = await roundTrips(
      [
        "interface Store<Row extends { id: string } = { id: string }> {",
        "  readonly rows: Row[];",
        "  get(id: string): Row | undefined;",
        "  map<U>(f: (row: Row) => U): U[];",
        "  (id: string): Row;",
        "  new (rows: Row[]): Store<Row>;",
        "  [key: string]: unknown;",
        "}",
      ].join("\n"),
    );
    const [decl] = typeDecls(g);
    expect(decl!.exported).toBeUndefined();
    expect(declaredTypeParams(decl!)).toEqual({ names: ["Row"], required: 0 });
    expect(printed).toBe(
      [
        "interface Store<Row extends { id: string } = { id: string }> {",
        "    readonly rows: Row[];",
        "    get(id: string): Row | undefined;",
        "    map<U>(f: (row: Row) => U): U[];",
        "    (id: string): Row;",
        "    new (rows: Row[]): Store<Row>;",
        "    [key: string]: unknown;",
        "}",
        "",
      ].join("\n"),
    );
    expect(
      InterfaceDecl.is(decl!) && InterfaceDecl.members(decl!).children.map((member) => member.kind),
    ).toEqual(["PropertySig", "MethodSig", "MethodSig", "CallSig", "ConstructSig", "IndexSig"]);
  });

  test("an interface and the equivalent type alias have distinct identities", async () => {
    const asInterface = await normalizeSource("export interface Row { id: string }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const asAlias = await normalizeSource("export type Row = { id: string };", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(typeDecls(asInterface)[0]!.kind).not.toBe(asAlias.children[0]!.kind);
    expect(typeDecls(asInterface)[0]!.id).not.toBe(asAlias.children[0]!.id);
  });

  test("a type import statement prints back whole, including a binding a type parameter shadows", async () => {
    const g = await normalizeSource(
      [
        'import type { Base, T } from "./types";',
        "export interface Wrap<T> { base: Base; value: T }",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    // Every import statement is an NF node; no binding is dropped for being unread.
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      'import type { Base, T } from "./types";',
    );
  });

  test("a local interface name is not an import candidate", async () => {
    const g = await normalizeSource(
      ["interface Row { id: string }", "export interface Page { rows: Row[] }"].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(g.children.some((node) => node.kind === "ImportDecl")).toBe(false);
  });

  test("extends stores distinct type references and prints back as a heritage list", async () => {
    const { g, printed } = await roundTrips(
      [
        "interface Base<T> { id: T }",
        "interface Named { name: string }",
        "export interface Row extends Base<string>, Named { done: boolean }",
      ].join("\n"),
    );
    const row = typeDecls(g).find((decl) => decl.atoms[0] === "Row")!;
    if (!InterfaceDecl.is(row)) throw new Error(`expected an InterfaceDecl, got ${row.kind}`);
    expect(row.atoms).toEqual(["Row"]);
    expect(row.children.map((child) => child.kind)).toEqual([
      "InterfaceMembers",
      "InterfaceHeritageList",
      "Missing",
      "Missing",
    ]);
    expect(InterfaceDecl.members(row).children.map(typeText)).toEqual(["{ done: boolean }"]);
    const heritage = InterfaceDecl.heritage(row);
    expect(heritage.map((clause) => [clause.kind, clause.atoms])).toEqual([
      ["TypeRef", ["Base"]],
      ["TypeRef", ["Named"]],
    ]);
    expect(heritage[0]!.children.map(typeText)).toEqual(["string"]);
    expect(heritage[1]!.children).toEqual([]);
    expect(printed).toContain(
      "export interface Row extends Base<string>, Named {\n    done: boolean;\n}\n",
    );
  });

  test("an empty interface with qualified and nested-generic heritage round-trips", async () => {
    const { printed } = await roundTrips(
      [
        "interface Pair<A, B> { a: A; b: B }",
        "export interface Row extends JSX.HTMLAttributes<HTMLDivElement>, Pair<{ x: 1 } & { y: 2 }, () => void> {}",
      ].join("\n"),
    );
    expect(printed).toContain(
      "export interface Row extends JSX.HTMLAttributes<HTMLDivElement>, Pair<{ x: 1 } & { y: 2 }, () => void> {}",
    );
  });

  test("an extends name retains its type import; a local one does not import", async () => {
    const g = await normalizeSource(
      [
        'import type { Base } from "./types";',
        "interface Local { id: string }",
        "export interface Row extends Base, Local { name: string }",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      'import type { Base } from "./types";',
    );
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("Local }");
  });

  test("an interface with extends and the equivalent intersection alias have distinct identities", async () => {
    const asInterface = await normalizeSource(
      "interface A { id: string }\nexport interface B extends A { name: string }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const asAlias = await normalizeSource(
      "interface A { id: string }\nexport type B = A & {\n    name: string;\n};",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const b = (root: NormNode): NormNode => root.children.find((decl) => decl.atoms[0] === "B")!;
    expect(b(asInterface).kind).toBe("InterfaceDecl");
    expect(b(asAlias).kind).toBe("TypeAliasDecl");
    expect(b(asInterface).id).not.toBe(b(asAlias).id);
  });

  test("non-name extends expressions and const type parameters are refused", async () => {
    expect(
      (
        await refusalOf(
          "declare function f(): object;\nexport interface B extends f() { name: string }",
        )
      ).code,
    ).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect((await refusalOf("export interface Box<const T> { value: T }")).code).toBe(
      "KST_UNSUPPORTED_SOURCE_FORM",
    );
    expect((await refusalOf("export default interface A { id: string }")).code).toBe(
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    );
  });

  // The successor type check re-queries only the import/resolution closure of an edit, so a
  // declaration that reaches another module's scope without an import is either refused or, for
  // `declare global`, forces a complete check.
  test("module augmentations, namespaces and ambient declarations outside declare global are refused", async () => {
    for (const declaration of [
      'declare module "./shape" { interface Shape { size: number } }',
      'declare module "solid-js" { interface Shape { size: number } }',
      "declare namespace Shapes { const size: number }",
      "namespace Shapes { export const size = 1 }",
      "export as namespace Shapes;",
      "declare interface Window { size: number }",
      "declare var size: number;",
    ])
      expect(
        (await refusalOf(`${declaration}\nexport const marker = 1;\n`)).code,
        declaration,
      ).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  });
});

describe("interface declarations across project modules", () => {
  const files = [
    { path: "app/types.ts", source: "export interface ProjectRow { id: string; name: string }\n" },
    {
      path: "app/App.tsx",
      source: [
        'import type { ProjectRow } from "./types";',
        "export function label(row: ProjectRow): string { return row.name; }",
        "",
      ].join("\n"),
    },
  ];

  test("an imported interface resolves as a type export and prints back", async () => {
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printProject(project).map(({ path, text }) => [path, text]);
    expect(Object.fromEntries(printed)).toEqual({
      "app/types.ts": "export interface ProjectRow {\n    id: string;\n    name: string;\n}\n",
      "app/App.tsx":
        'import type { ProjectRow } from "./types";\n\n' +
        "export function label(row: ProjectRow): string {\n  return row.name;\n}\n",
    });
  });

  test("an interface extending an imported interface prints back and survives the codec and wire admission", async () => {
    const project = await normalizeProjectModules(
      [
        files[0]!,
        {
          path: "app/row.ts",
          source:
            'import type { ProjectRow } from "./types";\nexport interface DoneRow extends ProjectRow { done: boolean }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const row = project.files.find((file) => file.path === "app/row.ts")!;
    expect(printProject(project).find(({ path }) => path === "app/row.ts")!.text).toBe(
      'import type { ProjectRow } from "./types";\n\nexport interface DoneRow extends ProjectRow {\n    done: boolean;\n}\n',
    );
    expect(
      deepEqualNode(decodeRetainedNfModule(encodeRetainedNfModule(row.nf), row.nf.id), row.nf),
    ).toBe(true);
    await expect(
      admitWireProject(
        project.files.map((file) => ({
          path: file.path,
          nf: file.nf,
          imports: file.imports,
        })),
        "wire",
      ),
    ).resolves.toMatchObject({ projectId: expect.any(String) });
  });

  test("raw wire decode prints structured generic heritage without source sidecars", async () => {
    const source =
      "interface Base<T> { value: T }\nexport interface Row<T> extends Base<T>, JSX.HTMLAttributes<HTMLDivElement> { id: string; }";
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const decoded = decode(encode(module));
    expect(deepEqualNode(decoded, module)).toBe(true);
    expect(printModule(decoded, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    expect(declaredTypeParams(decoded.children[1]!)).toEqual({ names: ["T"], required: 1 });
  });

  test("checkpoint restore preserves heritage and member comments without interface sidecars", async () => {
    const source =
      "interface Base<T> { value: T }\nexport interface Row extends Base</* argument */ string> {\n  id: string; // identifier\n  label: /* member type */ string;\n}";
    const project = await normalizeProjectModules([{ path: "app/types.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const sidecar = normalizationSidecarOfV1(file)!;
    expect(sidecar.sourceComments).not.toHaveProperty("interfaceTypes");
    expect(file.nf.children[1]!.children[0]!.children.map((member) => member.kind)).toEqual([
      "PropertySig",
      "PropertySig",
    ]);
    const restored = restoreNormalizedFileV1(
      decodeRetainedNfModule(encodeRetainedNfModule(file.nf), file.nf.id),
      source,
      JSON.parse(JSON.stringify(issuedNormalizationOfV1(file))),
      file.imports,
    );
    expect(printProject({ ...project, files: [restored] })).toEqual(printProject(project));
    const printed = printProject(project)[0]!.text;
    const again = await normalizeProjectModules([{ path: file.path, source: printed }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(deepEqualNode(again.files[0]!.nf, file.nf)).toBe(true);
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test("structured interface validation rejects misplaced heritage, members and parameters", async () => {
    const module = await normalizeSource("interface Row<T> extends Base<T> { id: string }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const declaration = module.children[0]!;
    for (const children of [
      declaration.children.slice(1),
      [declaration.children[0]!, declaration.children[2]!, declaration.children[1]!],
      [declaration.children[0]!, declaration.children[0]!],
    ]) {
      expect(() =>
        validateNode({ ...module, children: [{ ...declaration, children }] }),
      ).toThrowError(expect.objectContaining({ code: "KST_MALFORMED_WIRE_INPUT" }));
    }
  });

  test("an interface and an alias of one exported name in two files are admitted; each type import names its file", async () => {
    const project = await normalizeProjectModules(
      [
        ...files,
        { path: "app/other.ts", source: "export type ProjectRow = { id: string };\n" },
        {
          path: "app/Other.tsx",
          source:
            'import type { ProjectRow } from "./other";\nexport function idOf(row: ProjectRow): string { return row.id; }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = new Map(printProject(project).map(({ path, text }) => [path, text]));
    expect(printed.get("app/App.tsx")).toContain('import type { ProjectRow } from "./types"');
    expect(printed.get("app/Other.tsx")).toContain('import type { ProjectRow } from "./other"');
  });

  test("a type import of a name the named file does not export refuses, though another file exports it", async () => {
    await expect(
      normalizeProjectModules(
        [
          ...files,
          { path: "app/other.ts", source: "export type Unrelated = { id: string };\n" },
          {
            path: "app/Other.tsx",
            source:
              'import type { ProjectRow } from "./other";\nexport function idOf(row: ProjectRow): string { return row.id; }\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT" });
  });

  test("two interfaces of one name in one file merge and an importer names them", async () => {
    const files = [
      {
        path: "app/types.ts",
        source: "export interface Row { id: string }\nexport interface Row { name: string }\n",
      },
      {
        path: "app/main.ts",
        source:
          'import type { Row } from "./types";\nexport const row: Row = { id: "1", name: "n" };\n',
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printProject(project);
    expect(printed.find((file) => file.path === "app/types.ts")!.text).toMatch(
      /export interface Row \{\s+id: string;?\s+\}\s+export interface Row \{\s+name: string;?\s+\}/,
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test("an interface and a type alias of one name are refused", async () => {
    await expect(
      normalizeProjectModules(
        [
          {
            path: "app/types.ts",
            source: "export interface Row { id: string }\nexport type Row = {};\n",
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({ code: "KST_DUPLICATE_TYPE_NAME" });
  });
});
