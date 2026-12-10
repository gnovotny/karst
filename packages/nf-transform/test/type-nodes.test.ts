/**
 * Type nodes (docs/specs/nf-ir.md#representation): every TypeScript type form lowers
 * to nodes, prints back with precedence parentheses, and carries identity, comments and the binding
 * fence like any other subtree.
 */
import ts from "@typescript/typescript6";
import { describe, expect, test } from "vitest";
import {
  buildDeclIndex,
  collectDeclFreeReferences,
  decode,
  declarationLocalNames,
  declarationReferences,
  deepEqualNode,
  encodeToString,
  planCaptures,
  planDeclarationClosure,
  TYPE_KINDS,
  validateNode,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";

import { assignIdsSync } from "../src/hash";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { authenticatedSourceCommentsOf, normalizeProjectModules } from "../src/project";
import { MAX_NF_DEPTH, NormalizeError, type ProtoNode } from "../src/proto";
import { normalizeSource } from "./solid-source";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** Sources that together reach every type kind. */
const TYPE_SOURCES: readonly string[] = [
  "export type A = string | number | null | undefined | 'lit' | -1 | 10n | true | `x${number}y`;",
  "export type B<T> = T[] & readonly T[] & [a: T, b?: T, ...rest: T[]] & [T?, ...T[]];",
  "export type C = (this: Window, e: Event) => void;",
  "export type D = abstract new <T>(x: T) => T;",
  'export type E<T> = keyof T | unique symbol | T["a"] | (T extends infer U extends string ? U : never);',
  "export type F<T> = { readonly [K in keyof T as `g${string & K}`]-?: T[K] };",
  'export const KEY = "k";\nexport type G = { a?: string; m<V>(v: V): void; get g(): string; set g(v: string); (): void; ' +
    "new (x: string): G; readonly [k: string]: unknown; [KEY]?: number; [KEY]<V>(v: V): V; get [Symbol.iterator](): " +
    "Iterator<number>; set [KEY](v: number) };",
  'export type H = import("./rows", { with: { "resolution-mode": "import" } }).Row<string>;',
  'export function isString(x: unknown): x is string { return typeof x === "string"; }\n' +
    "export function assertString(x: unknown): asserts x is string {}",
  'export const KEY = "k";\nexport type I = ({ [KEY]: [y] }: { k: number[] }, ...[a, b]: [number, string]) => void;',
  "export const v = 1;\nexport const w: typeof v = v;\nexport const z = [1] as const;",
];

const kindsOf = (node: NormNode, into = new Set<NormKind>()): Set<NormKind> => {
  into.add(node.kind);
  for (const child of node.children) kindsOf(child, into);
  return into;
};

const stripIds = (node: NormNode): ProtoNode => ({
  kind: node.kind,
  atoms: node.atoms,
  children: node.children.map(stripIds),
  ...(node.exported === true ? { exported: true as const } : {}),
});

async function roundTrip(source: string): Promise<NormNode> {
  const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(deepEqualNode(again, g), printed).toBe(true);
  expect(again.id).toBe(g.id);
  return g;
}

describe("type nodes round-trip", () => {
  test("the type sources reach every type kind and each prints back node-equal", async () => {
    const reached = new Set<NormKind>();
    for (const source of TYPE_SOURCES) kindsOf(await roundTrip(source), reached);
    // `this` types stand in method signatures here; class members are another site.
    kindsOf(await roundTrip("export type J = { is(): this is J; self(): this };"), reached);
    expect([...TYPE_KINDS].filter((kind) => !reached.has(kind))).toEqual([]);
  });

  test("a type subtree survives encode/decode, content hashing, equality, print and validation", async () => {
    for (const source of TYPE_SOURCES) {
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const decoded = decode(encodeToString(g));
      expect(decoded.id).toBe(g.id);
      expect(deepEqualNode(decoded, g)).toBe(true);
      expect(assignIdsSync(stripIds(g)).id).toBe(g.id);
      expect(() => validateNode(g)).not.toThrow();
      expect(printModule(decoded, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      );
    }
  });

  test("a member named by a keyword prints as that member", async () => {
    // A bare `new(): void` is a construct signature; the other keyword names keep their member kind.
    const printed = printModule(
      await roundTrip(
        'export interface I { "new"(): void; "new"?<T>(x: T): T; new: string; get(): void; set(v: number): void; ' +
          "readonly: number; readonly readonly: string; get get(): number; set set(v: number); constructor(): void; get; " +
          'readonly?: string }\nexport type T = { new (): T; "new"(): T };',
      ),
      { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS },
    );
    expect(printed).toContain('"new"(): void;');
    expect(printed).toContain('{ new (): T; "new"(): T }');
  });

  test.each([
    [
      "a type query's",
      "export function f<T>() {}\nexport const p = (x: typeof f<(<T>() => T)>) => 0;",
    ],
    ["an interface heritage clause's", "export interface J extends Array<(new <T>() => T)> {}"],
    ["a call's", "export function f<T, U>() {}\nexport const q = f<(<T>() => T), string>();"],
    ["a type reference's", "export type R = Array<(abstract new <T>() => T)>;"],
  ])(
    "a generic function type as %s first type argument keeps its parentheses",
    async (_name, source) => {
      expect(
        printModule(await roundTrip(source), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      ).not.toContain("<<");
    },
  );

  test("signed and out-of-range number keys and literals fold as TypeScript names them", async () => {
    const g = await roundTrip(
      "export type K = { [-1]: string; [+2]: number; get [-3](): number; 1e400: string; [-1e400]: string };\n" +
        "export type L = 1e400 | -1e400;\n" +
        'export type M = ({ [-1]: [x] }: { "-1": number[] }) => void;\n' +
        'export type W = typeof import("./m", { with: {} });',
    );
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      'export type K = { "-1": string; "2": number; get "-3"(): number; Infinity: string; "-Infinity": string };\n' +
        "export type L = 1e999 | -1e999;\n" +
        'export type M = ({ "-1": [x] }: { "-1": number[] }) => void;\n' +
        'export type W = typeof import("./m");\n',
    );
    const id = async (source: string) =>
      (await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS })).id;
    expect(await id("export type K = { [-1]: string };")).toBe(
      await id('export type K = { "-1": string };'),
    );
    expect(await id("export type K = { [+2]: string };")).toBe(
      await id("export type K = { 2: string };"),
    );
  });

  test("redundant parentheses and type spelling do not reach identity", async () => {
    const id = async (source: string) =>
      (await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS })).id;
    expect(await id("export type P = ((A));")).toBe(await id("export type P = A;"));
    expect(await id("export type P = (A | B)[];")).not.toBe(await id("export type P = A | B[];"));
    expect(
      printModule(
        await normalizeSource("export type P = (A | B)[];", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        {
          specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
        },
      ),
    ).toBe("export type P = (A | B)[];\n");
    expect(
      printModule(
        await normalizeSource("export type P = (() => void) | ((x: T) => T);", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        {
          specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
        },
      ),
    ).toBe("export type P = (() => void) | ((x: T) => T);\n");
  });
});

describe("comments inside types", () => {
  /** `app/m.ts` is the target of the `import("./m")` type: an unresolved one refuses KST_UNRESOLVED_IMPORT. */
  const roundTripComments = async (source: string): Promise<string> => {
    const modules = (text: string) =>
      normalizeProjectModules(
        [
          { path: "app/main.tsx", source: text },
          { path: "app/m.ts", source: "export type ImportedM = 1;\n" },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
    const main = (project: Awaited<ReturnType<typeof modules>>) =>
      project.files.find((file) => file.path === "app/main.tsx")!;
    const mainText = (project: Awaited<ReturnType<typeof modules>>) =>
      printProject(project).find(({ path }) => path === "app/main.tsx")!.text;
    const project = await modules(source);
    const printed = mainText(project);
    const again = await modules(printed);
    expect(main(again).nf.id).toBe(main(project).nf.id);
    const rows = (file: (typeof project.files)[number]) =>
      authenticatedSourceCommentsOf(file)!.rows.map(
        ({ text, placement, ownerKind, ownerOccurrencePath }) => ({
          text,
          placement,
          ownerKind,
          ownerOccurrencePath,
        }),
      );
    expect(rows(main(again))).toEqual(rows(main(project)));
    expect(mainText(again)).toBe(printed);
    return printed;
  };

  test("a comment on a union member attaches to that member's node", async () => {
    const printed = await roundTripComments("export type U = A | /* the b */ B | C;\n");
    expect(printed).toBe("export type U = A | /* the b */ B | C;\n");
  });

  test("a comment on an object type member attaches to that member's node", async () => {
    const printed = await roundTripComments(
      "export type O = {\n  a: string; // the a\n  b: number;\n};\n",
    );
    expect(printed).toContain("a: string; // the a\n");
  });

  // Cold attachment makes the first comment inline before the type and the second the type's
  // leading comment; both print at the type's start in source order.
  test.each([
    "export type T = /* a */ /* b */ A;",
    "export function f(a: /* a */ /* b */ number) {}",
    "export function g<T>() {}\nexport const x = g</* a */ /* b */ number>();",
    "export type U = A | /* a */ /* b */ B;",
    "export const v = 1;\nexport const y = v as /* a */ /* b */ number;",
    "export type O = { a: /* a */ /* b */ string };",
    "export interface I { a: /* a */ /* b */ string }",
    "export function r(): /* a */ /* b */ number { return 1; }",
    "export type K<T> = keyof /* a */ /* b */ T;",
    "export type C<T> = T extends /* a */ /* b */ string ? 1 : 0;",
    "export type R = Array</* a */ /* b */ string>;",
  ])("two block comments before a type node keep their order and owners: %s", async (source) => {
    expect(await roundTripComments(source)).toContain("/* a */ /* b */");
  });

  // Base anchored these by type-text offsets; each now belongs to the nearest type node.
  test.each([
    [
      "after a mapped member",
      "export type X = { a: string };\nexport type M = { [K in keyof X]: X[K]; // c\n};\n",
    ],
    [
      "above a mapped member",
      "export type X = { a: string };\nexport type M = {\n  // c\n  [K in keyof X]: X[K];\n};\n",
    ],
    ["after a member name", "export type O = { a /* c */: string };"],
    ["after an interface member name", "export interface I { a /* c */: string }"],
    ["before a function type's arrow", "export type F = () /* c */ => void;"],
    ["in empty parameters", "export type G = (/* c */) => void;"],
    ["in an empty tuple", "export type Tu = [/* c */];"],
    ["after infer", "export type In<T> = T extends infer /* c */ U ? U : never;"],
    ["before an import type's specifier", 'export type Im = import(/* c */ "./m");'],
    [
      "before a predicate's is",
      "export function p(x: unknown): x /* c */ is string { return true; }",
    ],
    ["after readonly", "export type R<T> = { readonly /* c */ a: T };"],
    ["inside array brackets", "export type A = string[ // c\n];"],
    ["before a leading union bar", "export type T =\n  // lead\n  | A | B;\n"],
  ])("a comment %s survives print and reparse", async (_name, source) => {
    const printed = await roundTripComments(source);
    expect(printed).toMatch(/\/\* c \*\/|\/\/ c|\/\/ lead/);
  });

  /** Sources reaching every type kind; `«…»` marks where a comment goes at every token gap. */
  const GAP_SOURCES: readonly string[] = [
    "export type A = «string | 'lit' | -1 | 10n | true | null | `x${number}y` | Foo.Bar<string>»;",
    "export type B<T> = «T[] & readonly T[] & [a: T, b?: T, ...rest: T[]] & [T?, ...T[]]»;",
    "export type C = «<T>(this: Window, { a }: { a: T }, [b]: [T], ...rest: T[]) => void»;",
    "export type D = «abstract new <T>(x: T) => T»;",
    'export type E<T> = «keyof T | T["a"] | (T extends infer U extends string ? U : never)»;',
    "export type F<T> = «{ readonly [K in keyof T as `g${string & K}`]-?: T[K] }»;",
    'export const KEY = "k";\nexport type G = «{ a?: string; m<V>(v: V): void; get g(): string; set g(v: string); ' +
      "(): void; new (x: string): G; readonly [k: string]: unknown; [KEY]?: number; [KEY]<V>(v: V): V; " +
      "get [KEY](): number; set [KEY](v: number) }»;",
    'export type H = «typeof import("./rows", { with: { "resolution-mode": "import" } }).Row<string>»;',
    "export const v = 1;\nexport const w: «typeof v» = v;",
    "export function isS(x: unknown): «x is string» { return true; }\n" +
      "export function asS(x: unknown): «asserts x is string» {}",
    "export type J = «{ self(): this; is(): this is J }»;",
    "export interface I<T> extends «Base<T>, Other» {« a: T; m(): void »}",
    'export const KEY = "k";\nexport type K = «({ [KEY]: [y] }: { k: number[] }, ...[a, b]: [number, string]) => void»;',
    'export function f<T>(x: T): T { return x; }\nexport const r = f<«(<U>() => U) | string»>("a");',
  ];

  /** Each source with one comment inserted at each token gap inside its marked regions. */
  const atEveryGap = (comment: string): { readonly text: string; readonly plain: string }[] =>
    GAP_SOURCES.flatMap((marked) => {
      const regions: [number, number][] = [];
      let source = "";
      for (const char of marked) {
        if (char === "«") regions.push([source.length, source.length]);
        else if (char === "»") regions.at(-1)![1] = source.length;
        else source += char;
      }
      const sf = ts.createSourceFile(
        "m.ts",
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      const gaps = new Set<number>();
      const visit = (node: ts.Node): void => {
        const children = node.getChildren(sf);
        if (children.length > 0) return children.forEach(visit);
        for (const at of [node.getStart(sf), node.end]) {
          if (regions.some(([start, end]) => start <= at && at <= end)) gaps.add(at);
        }
      };
      visit(sf);
      return [...gaps].map((at) => ({
        text: `${source.slice(0, at)}${comment}${source.slice(at)}`,
        plain: `${source.slice(0, at)}${comment.replace(/\S/gu, " ")}${source.slice(at)}`,
      }));
    });

  test.each([
    ["block", " /* c */ "],
    ["line", " // c\n"],
  ])(
    "a %s comment at every token gap of every type kind survives print and reparse",
    async (_style, comment) => {
      const failures: string[] = [];
      let checked = 0;
      for (const { text, plain } of atEveryGap(comment)) {
        // `app/rows.ts` is the `import("./rows")` target: an unresolved one refuses KST_UNRESOLVED_IMPORT.
        const modules = (source: string) =>
          normalizeProjectModules(
            [
              { path: "app/main.tsx", source },
              { path: "app/rows.ts", source: "export function Row<T>(x: T): T { return x; }\n" },
            ],
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          );
        let project: Awaited<ReturnType<typeof modules>>;
        try {
          project = await modules(text);
        } catch (error) {
          // A line break that changes the parse (`T\n[]`) refuses as the same source without the comment.
          const code = (error as NormalizeError).code;
          const without = await modules(plain).then(
            () => "admitted",
            (caught: unknown) => (caught as NormalizeError).code,
          );
          if (without !== code)
            failures.push(`${JSON.stringify(text)}: ${code}, without the comment ${without}`);
          continue;
        }
        checked += 1;
        try {
          const printed = printProject(project).find(({ path }) => path === "app/main.tsx")!.text;
          const again = await modules(printed);
          const count = (file: (typeof project.files)[number]) =>
            authenticatedSourceCommentsOf(file)!.rows.length;
          const main = (modulesOut: typeof project) =>
            modulesOut.files.find(({ path }) => path === "app/main.tsx")!;
          if (
            main(again).nf.id !== main(project).nf.id ||
            count(main(again)) !== 1 ||
            count(main(project)) !== 1 ||
            printProject(again).find(({ path }) => path === "app/main.tsx")!.text !== printed
          ) {
            failures.push(`${JSON.stringify(text)} printed ${JSON.stringify(printed)}`);
          }
        } catch (error) {
          failures.push(`${JSON.stringify(text)}: ${(error as Error).message}`);
        }
      }
      expect(failures).toEqual([]);
      expect(checked).toBeGreaterThan(400);
    },
    // About a thousand normalizations: seconds alone, longer beside the rest of the lane.
    60_000,
  );
});

describe("the binding fence stops at the type edge", () => {
  test("a this parameter and a reserved-prefix name are admitted in a signature", async () => {
    await roundTrip("export type H = (this: Window, e: Event) => void;");
    await roundTrip("export type R = (__h_x: number) => void;");
  });

  /** `node` with every atom `from` spelled `to`; ids unchanged, so only validation reads it. */
  const renamed = (node: NormNode, from: string, to: string): NormNode => ({
    ...node,
    atoms: node.atoms.map((atom) => (atom === from ? to : atom)),
    children: node.children.map((child) => renamed(child, from, to)),
  });

  test("a declaration's own type parameters keep the fence; a signature's are exempt", async () => {
    for (const source of [
      "export function f<Tz>(x: Tz): Tz { return x; }",
      "export type A<Tz> = Tz[];",
      "export interface I<Tz> { a: Tz }",
      "export const g = <Tz,>(x: Tz): Tz => x;",
    ]) {
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(() => validateNode(renamed(g, "Tz", "__h_T")), source).toThrow(
        /type parameter name "__h_T" is not a strict-mode binding name/u,
      );
    }
    const signature = await normalizeSource("export type S = <Tz>(x: Tz) => Tz;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(() => validateNode(renamed(signature, "Tz", "__h_T"))).not.toThrow();
  });

  test("a type binder or label is a name TypeScript parses back", async () => {
    const refused = /bad atoms|structural rule violated/u;
    for (const source of [
      "export type F = (zz: number) => void;",
      "export type G = <zz>(x: zz) => zz;",
      "export type H<T> = T extends infer zz ? zz : never;",
      "export type M<T> = { [zz in keyof T]: T[zz] };",
      "export type N = [zz: string];",
      "export type P = (zz: unknown) => zz is string;",
    ]) {
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(() => validateNode(renamed(g, "zz", "if")), source).toThrow(refused);
    }
    // `this` names a parameter and a predicate subject; a reserved word may label a rest element.
    await roundTrip(
      "export type T = (this: Window) => void;\nexport type U = { is(): this is U };",
    );
    await roundTrip("export type L = [new: string, void?: number, ...if: string[]];");
  });

  test("a signature pattern in an annotation binds nothing", async () => {
    const g = await normalizeSource("export const f: ({ a }: { a: number }) => void = (x) => {};", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(declarationLocalNames(g.children[0]!)).toEqual(["f"]);
  });
});

describe("type forms lowering refuses with a code", () => {
  test.each([
    ["an index signature without a type", "export type X = { [k: string] };"],
    ["a getter returning a type predicate (TS1228)", "export type X = { get g(): this is X };"],
  ])("%s refuses as KST_UNSUPPORTED_SOURCE_FORM", async (_name, source) => {
    await expect(
      normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  });
});

describe("deep types", () => {
  const shapes: readonly [string, (n: number) => string, number][] = [
    [
      "function types",
      (n) => `export type T = ${"(x: ".repeat(n)}number${") => void".repeat(n)};`,
      374,
    ],
    ["object types", (n) => `export type T = ${"{ a: ".repeat(n)}number${" }".repeat(n)};`, 400],
    ["array types", (n) => `export type T = number${"[]".repeat(n)};`, MAX_NF_DEPTH - 1],
    ["unions", (n) => `export type T = ${"(A | ".repeat(n)}number${")".repeat(n)};`, 740],
  ];

  test.each(shapes)(
    "admitted %s print and reparse at the depth bound",
    async (_name, source, depth) => {
      await roundTrip(source(depth));
    },
    30_000,
  );

  test("a type past the depth bound refuses at normalization (KST_SOURCE_NESTING_DEPTH_EXCEEDED)", async () => {
    await expect(
      normalizeSource(`export type T = number${"[]".repeat(MAX_NF_DEPTH + 2)};`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({ code: "KST_SOURCE_NESTING_DEPTH_EXCEEDED" });
    await expect(
      normalizeSource(`export type T = ${"(x: ".repeat(376)}number${") => void".repeat(376)};`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({ code: "KST_SOURCE_NESTING_DEPTH_EXCEEDED" });
  });

  test("the printer refuses a type deeper than lowering admits (KST_SOURCE_NESTING_DEPTH_EXCEEDED)", async () => {
    const g = await normalizeSource("export type T = number[];", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const deepen = (node: NormNode): NormNode =>
      node.kind === "ArrayType"
        ? Array.from({ length: MAX_NF_DEPTH + 10 }).reduce<NormNode>(
            (inner) => ({ ...node, children: [inner] }),
            node,
          )
        : { ...node, children: node.children.map(deepen) };
    expect(() => printModule(deepen(g), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toThrow(
      expect.objectContaining({ code: "KST_SOURCE_NESTING_DEPTH_EXCEEDED" }),
    );
  });
});

describe("computed type keys", () => {
  test.each([
    [
      "an accessor name",
      'export function f(): "k" { return "k"; }\nexport type C = { get [f()](): string };',
      "f()",
    ],
    [
      "a signature pattern key",
      'export function f(): "k" { return "k"; }\nexport type F = ({ [f()]: [y] }: { k: number[] }) => void;',
      "f()",
    ],
  ])(
    "a non-entity computed key in %s refuses with a typed repair (KST_COMPUTED_TYPE_KEY_UNSUPPORTED)",
    async (_name, source, key) => {
      const error = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(NormalizeError);
      expect(error).toMatchObject({
        code: "KST_COMPUTED_TYPE_KEY_UNSUPPORTED",
        repair: { id: "name-computed-type-key", params: { key } },
      });
    },
  );
});

describe("type positions are not runtime references", () => {
  // `KEY` (computed type member) and `SCALE` (`typeof`) are named only by types in `f`; `x` is
  // also queried by `typeof`. `id` and `LIMIT` are runtime uses in both twins.
  const UNTYPED = `export const KEY = "k";
export const LIMIT = 10;
export const SCALE = 2;
export function id(v) { return v; }
export function f(x, row) {
  const y = id(x);
  const scaled = 2;
  return y + row.k + scaled + LIMIT;
}`;
  const TYPED = `export const KEY = "k";
export const LIMIT: number = 10;
export const SCALE = 2;
export function id<T>(v: T): T { return v; }
export function f(x: number, row: { [KEY]: number }): typeof LIMIT {
  const y: typeof x = id<number>(x);
  const scaled: typeof SCALE = 2;
  return y + row.k + scaled + LIMIT;
}`;
  const path = "app/main.ts";
  const analyses = async (source: string) => {
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const f = module.children.find((node) => node.kind === "FuncDecl" && node.atoms[0] === "f")!;
    const index = buildDeclIndex([{ path, module }]);
    const plan = planCaptures(f, { modulePath: path }, index);
    return {
      free: collectDeclFreeReferences(f),
      capture: declarationReferences(f),
      construction: declarationReferences(f, { mode: "construction" }),
      captures: plan.captures,
      captureRefusals: plan.refusals,
      closure: planDeclarationClosure([{ modulePath: path, localName: "f" }], index),
    };
  };

  test("free references, declaration references, capture plans and declaration closures match the untyped twin", async () => {
    const typed = await analyses(TYPED);
    expect(typed).toEqual(await analyses(UNTYPED));
    expect(typed.free.sort()).toEqual(["LIMIT", "id"]);
    expect(typed.capture.map((reference) => reference.name).sort()).toEqual(["LIMIT", "id"]);
    expect(typed.captures.map((capture) => capture.target)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ localName: "LIMIT" }),
        expect.objectContaining({ localName: "id" }),
      ]),
    );
    expect(typed.captures).toHaveLength(2);
    expect(typed.captureRefusals).toEqual([]);
    expect(typed.closure.construction.map((key) => key.localName).sort()).toEqual([
      "LIMIT",
      "f",
      "id",
    ]);
    expect(typed.closure.refusals).toEqual([]);
  });

  test("a type-only name read at runtime is a reference again", async () => {
    const read = await analyses(TYPED.replace("row.k", "row[KEY]"));
    expect(read.free.sort()).toEqual(["KEY", "LIMIT", "id"]);
    expect(read.captures.map((capture) => capture.target)).toContainEqual(
      expect.objectContaining({ localName: "KEY" }),
    );
    expect(read.closure.construction.map((key) => key.localName).sort()).toEqual([
      "KEY",
      "LIMIT",
      "f",
      "id",
    ]);
  });
});
