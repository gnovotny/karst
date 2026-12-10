import { describe, expect, test } from "vitest";
import { compiledServerCallableParts, deepEqualNode, type NormNode } from "@karst/nf-core";
import { ComponentDecl, Element, FunctionLike } from "@karst/nf-core/nodes";

import { assignIdsSync } from "../src/hash";
import { printModule, printTopLevelDecl } from "../src/print";
import { normalizeProjectModules } from "../src/project";
import { NormalizeError, proto, type ProtoNode } from "../src/proto";
import { reifyServerFunctionTransport } from "../src/server-operation-admission";
import { admitWireProject } from "../src/wire-admission";
import { normalizeSource } from "./solid-source";
import { declaredTypeParams } from "./support/declared-type-params";
import { typeAnnFromText, typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const typeAnn = (text: string) => typeAnnFromText(text);
const typeParam = (
  name: string,
  constraint?: string,
  fallback?: string,
  modifier?: "const",
): ProtoNode =>
  proto("TypeParam", modifier === undefined ? [name] : [name, modifier], [
    constraint === undefined ? proto("Missing") : typeAnn(constraint),
    fallback === undefined ? proto("Missing") : typeAnn(fallback),
  ]);
const typeParams = (...params: ProtoNode[]) => proto("TypeParams", [], params);
const params = () =>
  proto("ParamList", [], [proto("Param", ["x"], [typeAnn("T"), proto("Missing")])]);
const returnX = () => proto("Block", [], [proto("Return", [], [proto("Ident", ["x"])])]);
const constDecl = (name: string, value: ProtoNode) =>
  proto("VarDecl", ["const"], [proto("Ident", [name]), proto("Missing"), value]);
const print = (node: ProtoNode) =>
  printTopLevelDecl(assignIdsSync(node), SINGLE_SOURCE_PRINT_SPECIFIERS);

describe("printing type-parameter lists", () => {
  test("a function declaration prints its list between name and parameters", () => {
    expect(
      print(
        proto(
          "FuncDecl",
          ["id"],
          [
            params(),
            typeAnn("T"),
            returnX(),
            typeParams(typeParam("T", "{ id: string }", "Row", "const"), typeParam("U")),
          ],
        ),
      ),
    ).toBe("function id<const T extends { id: string } = Row, U>(x: T): T {\n  return x;\n}");
  });

  test("an arrow always keeps a trailing comma so .tsx reads type parameters", () => {
    expect(
      print(
        constDecl(
          "id",
          proto(
            "Arrow",
            [],
            [params(), typeAnn("T"), proto("Ident", ["x"]), typeParams(typeParam("T"))],
          ),
        ),
      ),
    ).toBe("const id = <T,>(x: T): T => x;");
  });

  test("async, generator and const-modified forms keep their markers around the list", () => {
    expect(
      print(
        proto(
          "FuncDecl",
          ["load", "async"],
          [params(), proto("Missing"), returnX(), typeParams(typeParam("T"))],
        ),
      ),
    ).toBe("async function load<T>(x: T) {\n  return x;\n}");
    expect(
      print(
        proto(
          "FuncDecl",
          ["each", "generator"],
          [
            params(),
            proto("Missing"),
            proto(
              "Block",
              [],
              [proto("ExprStmt", [], [proto("Yield", [], [proto("Ident", ["x"])])])],
            ),
            typeParams(typeParam("T")),
          ],
        ),
      ),
    ).toBe("function* each<T>(x: T) {\n  yield x;\n}");
    expect(
      print(
        constDecl(
          "tag",
          proto(
            "Arrow",
            ["async"],
            [
              params(),
              proto("Missing"),
              proto("Ident", ["x"]),
              typeParams(typeParam("C", undefined, undefined, "const"), typeParam("U")),
            ],
          ),
        ),
      ),
    ).toBe("const tag = async <const C, U,>(x: T) => x;");
  });

  test("a function expression prints its list after the optional name", () => {
    expect(
      print(
        constDecl(
          "id",
          proto(
            "FunctionExpr",
            ["ordinary"],
            [params(), proto("Missing"), returnX(), typeParams(typeParam("T"))],
          ),
        ),
      ),
    ).toBe("const id = function <T>(x: T) {\n  return x;\n};");
  });

  test("a component prints its list before the props parameter", () => {
    expect(
      print(
        proto(
          "ComponentDecl",
          ["List"],
          [
            proto("ComponentPropsParam", ["props"], [typeAnn("ListProps<Row>")]),
            proto("Missing"),
            proto("Block", [], [proto("Return", [], [proto("NullLit")])]),
            typeParams(typeParam("Row")),
          ],
        ),
      ),
    ).toBe("function List<Row>(props: ListProps<Row>) {\n  return null;\n}");
  });
});

const refusalOf = async (source: string): Promise<NormalizeError> => {
  try {
    await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  } catch (error) {
    if (error instanceof NormalizeError) return error;
    throw error;
  }
  throw new Error("expected a refusal, got an admit");
};

const kindsOf = (root: NormNode, kind: string): NormNode[] => {
  const found: NormNode[] = [];
  const walk = (node: NormNode): void => {
    if (node.kind === kind) found.push(node);
    node.children.forEach(walk);
  };
  walk(root);
  return found;
};

const roundTrips = async (source: string): Promise<NormNode> => {
  const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
    `${source}\n---\n${printed}`,
  ).toBe(true);
  return g;
};

describe("normalizing generic declarations", () => {
  test("the function and arrow-const spellings keep their type parameters and stay distinct", async () => {
    const fromFunction = await roundTrips("export function id<T>(x: T): T { return x; }");
    const fromArrow = await roundTrips("export const id = <T,>(x: T): T => x;");
    expect(kindsOf(fromFunction, "TypeParams")).toHaveLength(1);
    expect(kindsOf(fromArrow, "Arrow")[0]!.children[3]!.kind).toBe("TypeParams");
    expect(printModule(fromArrow, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "export const id = <T,>(x: T): T => x;\n",
    );
    expect(fromArrow.id).not.toBe(fromFunction.id);
  });

  test("constraints, defaults and the const modifier survive print and re-normalization", async () => {
    const g = await roundTrips(
      "export function pick<const K extends string, V = unknown>(key: K, value: V): Record<K, V> { return { [key]: value } as Record<K, V>; }",
    );
    const [first, second] = kindsOf(g, "TypeParam");
    expect(first!.atoms).toEqual(["K", "const"]);
    expect(first!.children.map((child) => child.kind)).toEqual(["TypeAnn", "Missing"]);
    expect(typeText(first!.children[0]!)).toBe("string");
    expect(second!.atoms).toEqual(["V"]);
    expect(second!.children.map((child) => child.kind)).toEqual(["Missing", "TypeAnn"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "function pick<const K extends string, V = unknown>(",
    );
  });

  test("a generic arrow prints with a trailing comma and reparses as an arrow in .tsx", async () => {
    const g = await roundTrips(
      "export function run(xs: number[]) { return xs.map(<T,>(x: T) => x); }",
    );
    expect(kindsOf(g, "Arrow")[0]!.children.map((child) => child.kind)).toEqual([
      "ParamList",
      "Missing",
      "Ident",
      "TypeParams",
    ]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "<T,>(x: T) => x",
    );
  });

  test("a generic function expression, component and component-body function round-trip", async () => {
    await roundTrips(
      "export const box = function <T>(value: T): { value: T } { return { value }; };",
    );
    const component = await roundTrips(
      [
        "type ListProps<Row> = { rows: Row[] };",
        "export function List<Row>(props: ListProps<Row>) {",
        "  function first<U>(xs: U[]): U | undefined { return xs[0]; }",
        "  const second = <U,>(xs: U[]): U | undefined => xs[1];",
        "  return <div>{String(first(props.rows) ?? second(props.rows))}</div>;",
        "}",
      ].join("\n"),
    );
    const declaration = kindsOf(component, "ComponentDecl")[0]!;
    if (!ComponentDecl.is(declaration))
      throw new Error(`expected a ComponentDecl, got ${declaration.kind}`);
    expect(ComponentDecl.typeParams(declaration)?.kind).toBe("TypeParams");
    // ListProps, List, first and second.
    expect(kindsOf(component, "TypeParams")).toHaveLength(4);
  });

  test("formatting and comments inside the list do not change the content id", async () => {
    const compact = await normalizeSource(
      'export function id<T extends string = "a">(x: T): T { return x; }',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const spaced = await normalizeSource(
      [
        "export function id<",
        "  // the value type",
        '  T   extends   string   =   "a",',
        ">(x: T): T { return x; }",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(spaced.id).toBe(compact.id);
  });

  test("non-generic declarations store Missing in the type-parameter slot", async () => {
    const g = await normalizeSource("export function id(x: number): number { return x; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(kindsOf(g, "FuncDecl")[0]!.children.map((child) => child.kind)).toEqual([
      "ParamList",
      "TypeAnn",
      "Block",
      "Missing",
      "Missing",
    ]);
    expect(kindsOf(g, "TypeParams")).toHaveLength(0);
  });

  test("an import named like a type parameter stays an import node and every scope round-trips", async () => {
    // Every import statement is an NF node, whether or not a type reference binds it.
    for (const declaration of [
      "export function id<T>(x: T): T { return x; }",
      "export const f: <T>(x: T) => T = (x) => x;",
      "export type Make = new <T>(x: T) => { value: T };",
      "export type Api = { get<T>(key: string): T; <T>(x: T): T };",
      "export type Keys<O> = { [T in keyof O]: O[T] };",
      "export type Item<A> = A extends Array<infer T> ? T : never;",
      "export type Item<A> = A extends Array<infer T> ? A : T;",
      "export type Pair = { run: <U>(x: U) => U; value: T };",
    ]) {
      const g = await roundTrips(`import type { T } from "./types";\n${declaration}`);
      expect(
        kindsOf(g, "ImportDecl").map((node) => node.atoms),
        declaration,
      ).toEqual([["unresolved", "app/types", "type-only", "type", "T", "T"]]);
    }
  });

  test("variance modifiers stay refused", async () => {
    expect((await refusalOf("export function id<in T>(x: T) { return x; }")).code).toBe(
      "KST_UNSUPPORTED_SOURCE_FORM",
    );
  });

  test("explicit JSX type arguments are identity-bearing children that print back", async () => {
    const component =
      "function Pick<Row>(props: { rows: readonly Row[] }) { return <i>{props.rows.length}</i>; }\n";
    const app = (element: string) =>
      `${component}export function App() { return <div>${element}</div>; }`;
    const selfClosing = await roundTrips(app("<Pick<number> rows={[1]} />"));
    const pick = kindsOf(selfClosing, "Element").find((element) => element.atoms[0] === "Pick")!;
    if (!Element.is(pick)) throw new Error(`expected an Element, got ${pick.kind}`);
    expect(pick.atoms).toEqual(["Pick"]);
    expect(Element.typeArgs(pick).map(typeText)).toEqual(["number"]);
    expect(printModule(selfClosing, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "<Pick<number> rows={[1]} />",
    );
    const withChildren = await roundTrips(app("<Pick<{ id: string }, 2> rows={[]}>x</Pick>"));
    expect(printModule(withChildren, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "<Pick<{ id: string }, 2> rows={[]}>\n",
    );
    // The argument is authored source text: dropping it would change the id.
    const inferred = await normalizeSource(app("<Pick rows={[1]} />"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(inferred.id).not.toBe(selfClosing.id);
    const project = await normalizeProjectModules(
      [{ path: "app/main.tsx", source: app("<Pick<number> rows={[1]} />") }],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
  });
});

describe("generic .ts arrows", () => {
  const normalizeTs = (source: string) =>
    normalizeProjectModules([{ path: "app/util.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });

  test("a bare single type parameter admits in .ts as the <T,> spelling; .tsx refuses it at parse", async () => {
    for (const [source, comma] of [
      ["export const id = <T>(x: T): T => x;", "export const id = <T,>(x: T): T => x;"],
      ["export const id = <const T>(x: T): T => x;", "export const id = <const T,>(x: T): T => x;"],
      [
        "export const id = async <T>(x: T): Promise<T> => x;",
        "export const id = async <T,>(x: T): Promise<T> => x;",
      ],
      // A parenthesized arrow cast to the member type it replaces (Melty `ReactiveECS.ts`).
      [
        "const store = { set(key: string, value: unknown) {} };\n" +
          "store.set = (<T>(key: string, value: T) => {\n  void key;\n  void value;\n}) as typeof store.set;\n",
        "const store = { set(key: string, value: unknown) {} };\n" +
          "store.set = (<T,>(key: string, value: T) => {\n  void key;\n  void value;\n}) as typeof store.set;\n",
      ],
    ] as const) {
      const bare = await normalizeTs(source);
      const spelled = await normalizeTs(comma);
      expect(bare.files[0]!.nf.id, source).toBe(spelled.files[0]!.nf.id);
      await expect(
        normalizeProjectModules([{ path: "app/util.tsx", source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        source,
      ).rejects.toMatchObject({ code: "KST_PARSE_ERROR" });
    }
  });

  test("the trailing-comma, constrained and multi-parameter spellings are admitted", async () => {
    for (const source of [
      "export const id = <T,>(x: T): T => x;",
      "export const id = <T extends string>(x: T): T => x;",
      "export const id = <T = string>(x: T): T => x;",
      "export const pair = <T, U>(x: T, y: U): [T, U] => [x, y];",
    ]) {
      const project = await normalizeTs(source);
      expect(kindsOf(project.files[0]!.nf, "TypeParams")).toHaveLength(1);
    }
  });
});

describe("generic type aliases", () => {
  test("constraints and defaults lower to a trailing type-parameter list and round-trip", async () => {
    const g = await roundTrips(
      "type ProjectRow = { id: string; name: string };\n" +
        "export type Page<Row extends { id: string } = ProjectRow, Size extends number = 10> = { rows: Row[]; size: Size };",
    );
    const alias = kindsOf(g, "TypeAliasDecl")[1]!;
    expect(alias.atoms).toEqual(["Page"]);
    expect(alias.children.map((child) => child.kind)).toEqual(["TypeAnn", "TypeParams", "Missing"]);
    expect(declaredTypeParams(alias)).toEqual({ names: ["Row", "Size"], required: 0 });
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "export type Page<Row extends { id: string } = ProjectRow, Size extends number = 10> = { rows: Row[]; size: Size };",
    );
  });

  test("a non-generic alias stores Missing in its type-parameter slot", async () => {
    const g = await normalizeSource("export type Id = string;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const alias = kindsOf(g, "TypeAliasDecl")[0]!;
    expect(alias.atoms).toEqual(["Id"]);
    expect(alias.children.map((child) => child.kind)).toEqual(["TypeAnn", "Missing", "Missing"]);
  });

  test("a constraint or default retains the type import it names", async () => {
    const g = await normalizeSource(
      [
        'import type { Base, Fallback } from "./types";',
        "export type Wrap<T extends Base = Fallback> = { value: T };",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(kindsOf(g, "ImportDecl")).toHaveLength(1);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      'import type { Base, Fallback } from "./types";',
    );
  });

  test("const parameters and a required parameter after a defaulted one are refused", async () => {
    expect((await refusalOf("export type Box<const T> = { value: T };")).code).toBe(
      "KST_UNSUPPORTED_SOURCE_FORM",
    );
    expect((await refusalOf("export type Pair<A = string, B> = [A, B];")).message).toMatch(
      /required type parameter B follows a parameter with a default/,
    );
  });
});

describe("generic server operations", () => {
  const canonical = (arity: number) => ({
    args: {
      elements: Array.from({ length: arity }, (_, index) => ({
        kind: index === arity - 1 ? "server-function-argument" : "canonical",
      })),
    },
    result: { kind: "canonical" },
  });

  test("every direct server spelling admits a type-parameter list and keeps canonical transport", async () => {
    const sources: ReadonlyArray<readonly [string, string]> = [
      ["FuncDecl", '"use server";\nexport async function load<T>(x: T): Promise<T> { return x; }'],
      ["FuncDecl", 'export async function load<T>(x: T): Promise<T> { "use server"; return x; }'],
      [
        "InlineServerFunction",
        'export const load = async <T,>(x: T): Promise<T> => { "use server"; return x; };',
      ],
      ["VarDecl", '"use server";\nexport const load = async <T,>(x: T): Promise<T> => x;'],
      [
        "VarDecl",
        '"use server";\nexport const load = async function <T>(x: T): Promise<T> { return x; };',
      ],
      [
        "InlineServerFunction",
        'const load = use(async <T,>(x: T): Promise<T> => { "use server"; return x; });',
      ],
      [
        "InlineServerFunction",
        'const load = use(async function <T>(x: T): Promise<T> { "use server"; return x; });',
      ],
    ];
    for (const [kind, source] of sources) {
      const g = await roundTrips(source);
      const declaration = kindsOf(g, kind)[0]!;
      const callable = kind === "VarDecl" ? declaration.children[2]! : declaration;
      expect(FunctionLike.is(callable) && FunctionLike.typeParams(callable)?.kind, source).toBe(
        "TypeParams",
      );
      expect(reifyServerFunctionTransport(declaration), source).toEqual(canonical(1));
    }
  });

  test("an inline server source prints its list as an arrow", async () => {
    const g = await roundTrips(
      'const load = use(async function <T>(x: T): Promise<T> { "use server"; return x; });',
    );
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      'async <T,>(x: T): Promise<T> => {\n  "use server";',
    );
  });

  test("wire admission accepts a generic inline server source and refuses a misplaced fourth child", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            'function use<F>(f: F): F { return f; }\nconst load = use(async <T,>(x: T): Promise<T> => { "use server"; return x; });',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    expect(kindsOf(wire[0]!.nf, "InlineServerFunction")[0]!.children.at(-1)!.kind).toBe(
      "TypeParams",
    );
    await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
    const forged = assignIdsSync(
      proto(
        "Module",
        [],
        [
          proto(
            "InlineServerCallableDecl",
            ["save"],
            [proto("ParamList"), proto("Missing"), proto("Block"), proto("Block")],
          ),
        ],
      ),
    );
    await expect(
      admitWireProject([{ path: "app/main.tsx", nf: forged }], "wire"),
    ).rejects.toMatchObject({ code: "KST_MALFORMED_WIRE_INPUT" });
  });

  test("a generic evaluated declarator contract is not transport-reifiable", async () => {
    const g = await normalizeSource(
      [
        '"use server";',
        "function decorate(inner: (value: string) => Promise<string>) { return inner; }",
        "export const execute: <T>(value: T) => Promise<T> = decorate(",
        "  async (value: string): Promise<string> => value,",
        ");",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const declaration = g.children.find((node) => node.atoms[0] === "const")!;
    expect(compiledServerCallableParts(declaration)).toMatchObject({
      form: "evaluated-module-export",
    });
    expect(reifyServerFunctionTransport(declaration)).toBeNull();
  });
});
