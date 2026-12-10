/**
 * The type walker and its scope walkers : type
 * binders, the two namespaces at the type edge, import renames and import retention reaching type
 * nodes, lift identity through `typeof`, and runtime walkers stopping at the type edge.
 */
import { readFileSync, readdirSync } from "node:fs";
import ts from "@typescript/typescript6";
import { describe, expect, test } from "vitest";
import {
  buildDeclIndex,
  childAt,
  childCount,
  collectDeclFreeReferences,
  collectScopeBindings,
  declarationReferences,
  forEachTypeName,
  forEachTypeNameIn,
  isTypeEdgeChild,
  lexicalBindingsForChild,
  moduleStatements,
  nodeAtPath,
  planCaptures,
  walkLexicalScopes,
  type NormNode,
} from "@karst/nf-core";
import { FunctionLike, Ident, ImportDecl, TypeAliasDecl, VarDecl } from "@karst/nf-core/nodes";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { handlerLiftName } from "../src/lift-name";
import { normalizeProjectModulesSync, type NormProject, type ProjectSource } from "../src/index";
import {
  applyNfOperationsV1,
  type NfFragmentNodeV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
} from "../src/nf-operations/index";
import { namesBoundAnywhere, referenceSites, type ReferenceSite } from "../src/nf-operations/scope";
import { poisonTypeEdges } from "./poison-type-edges";
import { normalizeSource } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const normalize = (files: ProjectSource): NormProject =>
  normalizeProjectModulesSync(files, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  });

const MAIN = "app/main.tsx";

/**
 * The reference sites below type edges in `source`'s module, as `name@namespace:binder`; `imports`
 * are the module's import locals.
 */
function typeSites(
  source: string,
  imports: readonly string[],
  extra: ProjectSource = [],
): string[] {
  const project = normalize([{ path: MAIN, source }, ...extra]);
  const file = project.files.find((entry) => entry.path === MAIN)!;
  return referenceSites(file.nf, new Set(imports))
    .filter((site) => site.inType)
    .map(describeSite);
}

const describeSite = (site: ReferenceSite): string =>
  `${site.name}@${site.namespace}:${site.binder === null ? "free" : site.binder === "import" ? "import" : "local"}`;

const ROWS = {
  path: "app/rows.ts",
  source: 'export type Row = { id: string };\nexport const KEY = "k";\n',
};

describe("the type walker resolves names in two namespaces", () => {
  test("type parameters, infer names and mapped keys shadow an import of the same name", () => {
    expect(
      typeSites(
        `import type { Row } from "./rows";
export type A<Row> = Row[];
export type B<T> = T extends (infer Row)[] ? Row : never;
export type C = { [Row in "a" | "b"]: Row };
export type D = Row;
`,
        ["Row"],
        [ROWS],
      ),
    ).toEqual([
      // A type parameter binds at its declaration; an `infer` name or mapped key binds inside the
      // type, so its uses are no reference sites at all.
      "Row@type:local",
      "T@type:local",
      "Row@type:import",
    ]);
  });

  test("the walker reports the binder inside the type for infer names and mapped keys", async () => {
    const module = await normalizeSource(
      'export type B<T> = T extends (infer Row)[] ? Row : Row;\nexport type C = { [Row in "a"]: Row };\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const uses: string[] = [];
    for (const statement of moduleStatements(module)) {
      if (!TypeAliasDecl.is(statement)) throw new Error("expected a type alias");
      forEachTypeNameIn(TypeAliasDecl.type(statement), (use) =>
        uses.push(`${use.name}:${use.boundBy ?? "free"}`),
      );
    }
    // The false branch is outside the `infer` name's scope.
    expect(uses).toEqual(["T:free", "Row:infer", "Row:free", "Row:mapped-key"]);
  });

  test("typeof and computed names resolve among values, parameters included", () => {
    expect(
      typeSites(
        `import { KEY } from "./rows";
export function f(a: number): typeof a { return a; }
export type K = { [KEY]: string; [Symbol.iterator](): Iterator<number> };
`,
        ["KEY"],
        [ROWS],
      ),
    ).toEqual(["a@value:local", "KEY@value:import", "Symbol@value:free", "Iterator@type:free"]);
  });

  test("a local value never shadows a type reference", () => {
    expect(
      typeSites(
        `import type { Row } from "./rows";
export function f(): Row[] {
  const Row = 1;
  const rows: Row[] = [];
  return Row > 0 ? rows : [];
}
`,
        ["Row"],
        [ROWS],
      ),
    ).toEqual(["Row@type:import", "Row@type:import"]);
  });

  test("a signature parameter binds its own signature only, and `as const` is no reference", async () => {
    // `typeof` is refused in a declared type, so the signature annotates a value.
    const module = await normalizeSource(
      "export const f: (a: number) => typeof a = (a) => a;\nexport const z = [1] as const;\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const names: string[] = [];
    for (const statement of moduleStatements(module)) {
      const visit = (node: NormNode): void => {
        node.children.forEach((child, index) =>
          isTypeEdgeChild(node, index)
            ? forEachTypeName(node, index, (use) =>
                names.push(`${use.name}:${use.boundBy ?? "free"}`),
              )
            : visit(child),
        );
      };
      visit(statement);
    }
    expect(names).toEqual(["a:parameter"]);
  });
});

/** The names every type alias in `source` uses, as `name:binder`, in walk order. */
async function aliasUses(source: string): Promise<string[]> {
  const uses: string[] = [];
  for (const statement of moduleStatements(
    await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  )) {
    if (TypeAliasDecl.is(statement)) {
      forEachTypeNameIn(TypeAliasDecl.type(statement), (use) =>
        uses.push(`${use.name}:${use.boundBy ?? "free"}`),
      );
    }
  }
  return uses;
}

/** Type-edge sites in `source`'s module as `name@namespace:binder`, the binder as its path. */
function typeSitePaths(
  source: string,
  imports: readonly string[],
  extra: ProjectSource = [],
): string[] {
  const project = normalize([{ path: MAIN, source }, ...extra]);
  const file = project.files.find((entry) => entry.path === MAIN)!;
  return referenceSites(file.nf, new Set(imports))
    .filter((site) => site.inType)
    .map(
      (site) =>
        `${site.name}@${site.namespace}:${Array.isArray(site.binder) ? `[${site.binder.join(".")}]` : String(site.binder)}`,
    );
}

const U_TYPE = { path: "app/u.ts", source: "export type U = string;\nexport const p = 1;\n" };

describe("binders scope as TypeScript scopes them", () => {
  test("an infer name binds over its conditional's true branch only", async () => {
    // TypeScript resolves the second tuple member and the false branch outside the `infer`.
    expect(await aliasUses("export type T<A> = A extends [infer U, U] ? U : U;\n")).toEqual([
      "A:free",
      "U:free",
      "U:infer",
      "U:free",
    ]);
  });

  test("an infer name in a nested conditional's extends clause binds only that conditional", async () => {
    expect(
      await aliasUses("export type T<A> = A extends (A extends infer U ? U : never) ? U : 0;\n"),
    ).toEqual(["A:free", "A:free", "U:infer", "U:free"]);
    // An `infer` in a nested conditional's branch belongs to the outer conditional.
    expect(
      await aliasUses(
        "export type T<A> = A extends (A extends string ? infer U : never) ? U : 0;\n",
      ),
    ).toEqual(["A:free", "A:free", "U:infer"]);
  });

  test("an import a misplaced infer scope would hide stays retained, in NF operations and cold", () => {
    expect(
      typeSitePaths(
        'import type { U } from "./u";\nexport type T<A> = A extends [infer U, U] ? 1 : 2;\n',
        ["U"],
        [U_TYPE],
      ),
    ).toEqual(["A@type:[1]", "U@type:import"]);
    const outcome = applied(
      [{ path: MAIN, source: 'import type { U } from "./u";\nexport const z = 1;\n' }, U_TYPE],
      [create("export type T<A> = A extends (A extends infer U ? U : never) ? U : 0;")],
    );
    expect(retainedImports(outcome)).toEqual([
      ["project", "app/u.ts", "type-only", "type", "U", "U"],
    ]);
  });

  test("a function's parameters do not bind over its type parameter list", async () => {
    // `p` in the constraint is the module `p`; in the return type it is the parameter.
    expect(
      typeSitePaths(
        "const p = 1;\nexport function f<T extends typeof p>(p: number): typeof p | T { return p; }\n",
        [],
      ),
    ).toEqual(["p@value:[1]", "T@type:[1]", "p@value:[]"]);
    // In a method signature too: only the constraint's `q` is free there, and it names the module `q`.
    expect(
      typeSitePaths(
        "const q = 1;\nexport const o: { m<T extends typeof q>(q: T): typeof q } | null = null;\n",
        [],
      ),
    ).toEqual(["q@value:[]"]);
    const module = await normalizeSource(
      "export function f<T>(p: T) { return p; }\nexport const g = function h<T>(q: T) { return q; };\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const [f, g] = moduleStatements(module);
    if (!FunctionLike.is(f!) || !VarDecl.is(g!)) throw new Error("expected a function and a const");
    // The self-name stays visible there; parameters do not.
    expect([...lexicalBindingsForChild(f!, FunctionLike.slots.typeParams)]).toEqual(["f"]);
    expect([...lexicalBindingsForChild(f!, FunctionLike.slots.returnType)].sort()).toEqual([
      "f",
      "p",
    ]);
    const h = VarDecl.init(g!)!;
    if (!FunctionLike.is(h)) throw new Error("expected a function expression");
    expect([...lexicalBindingsForChild(h, FunctionLike.slots.typeParams)]).toEqual(["h"]);
  });

  test("an import read in a type parameter constraint stays retained, in NF operations and cold", () => {
    const outcome = applied(
      [{ path: MAIN, source: 'import { p } from "./u";\nexport const z = p;\n' }, U_TYPE],
      [create("export function f<T extends typeof p>(p: number): T | number { return p; }")],
    );
    expect(retainedImports(outcome)).toEqual([["project", "app/u.ts", "value", "p", "p"]]);
  });

  test("a signature's destructured parameter is no lexical binding anywhere", async () => {
    const module = await normalizeSource(
      "type X = { a: number };\n" +
        "export const f: ({ a }: X) => void = () => {};\n" +
        "export function g(h: ({ a }: X) => void): void { h({ a: 1 }); }\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(collectScopeBindings(module).has("a")).toBe(false);
    expect(namesBoundAnywhere(module as never).has("a")).toBe(false);
    let visited = 0;
    walkLexicalScopes(module, (_node, bound) => {
      visited += 1;
      expect(bound("a")).toBe(false);
    });
    expect(visited).toBeGreaterThan(10);
    // No transition opens `a`, below a type edge or above it.
    const opened: string[] = [];
    const visit = (node: NormNode): void => {
      for (let index = 0; index < childCount(node); index += 1) {
        opened.push(...lexicalBindingsForChild(node, index));
        visit(childAt(node, index));
      }
    };
    visit(module);
    expect(opened).toContain("h");
    expect(opened).not.toContain("a");
  });
});

// ---------------------------------------------------------------------------
// typeReferenceRoots: today's text reader against the walker over the type corpus

const CORPUS = new URL("./fixtures/type-corpus/", import.meta.url);

/** One node that carried type text in the capture (`type-corpus.test.ts`). */
interface TypeTextAtom {
  readonly path: string;
  readonly parent: string;
  readonly kind: string;
  readonly text: readonly string[];
}

/** The deleted text reader (`nf-operations/source.ts#typeReferenceRoots`), kept as the oracle. */
function textReferenceRoots(typeText: string): string[] {
  const file = ts.createSourceFile(
    "nf-type.ts",
    `function __nfType(): ${typeText} {}`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const roots: string[] = [];
  const leftmost = (name: ts.EntityName | ts.Expression): string | undefined => {
    let current: ts.Node = name;
    while (ts.isQualifiedName(current) || ts.isPropertyAccessExpression(current)) {
      current = ts.isQualifiedName(current) ? current.left : current.expression;
    }
    return ts.isIdentifier(current) ? current.text : undefined;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeReferenceNode(node) || ts.isTypeQueryNode(node)) {
      const root = leftmost(ts.isTypeReferenceNode(node) ? node.typeName : node.exprName);
      if (root !== undefined) roots.push(root);
    } else if (ts.isExpressionWithTypeArguments(node)) {
      const root = leftmost(node.expression);
      if (root !== undefined) roots.push(root);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return roots;
}

/** First segments of the `ComputedName`s in `node`: the roots the text reader never reported. */
function computedRoots(node: NormNode): string[] {
  const roots: string[] = [];
  const visit = (current: NormNode): void => {
    if (current.kind === "ComputedName") roots.push(current.atoms[0]!);
    current.children.forEach(visit);
  };
  visit(node);
  return roots;
}

describe("type reference roots from nodes", () => {
  test("over the type corpus they are today's text roots plus computed roots", async () => {
    const atoms: Readonly<Record<string, readonly TypeTextAtom[]>> = JSON.parse(
      readFileSync(new URL("type-text-atoms.json", CORPUS), "utf8"),
    );
    // `checker-refused.ts` lost the forms lowering now refuses, so its captured paths no longer align.
    const files = readdirSync(CORPUS)
      .filter((name) => /\.tsx?$/u.test(name) && name !== "checker-refused.ts")
      .sort();
    let compared = 0;
    let computed = 0;
    for (const name of files) {
      const module = await normalizeSource(readFileSync(new URL(name, CORPUS), "utf8"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      // The captured paths predate value import nodes: a statement with no type binding shifts
      // every top-level index after it.
      const shift = module.children.filter(
        (node) =>
          ImportDecl.is(node) &&
          Array.from({ length: ImportDecl.bindingCount(node) }, (_, at) =>
            ImportDecl.bindingMode(node, at),
          ).every((mode) => mode === "value"),
      ).length;
      for (const atom of atoms[name] ?? []) {
        const path =
          atom.path === "."
            ? []
            : atom.path
                .slice(1)
                .split(".")
                .map(Number)
                .map((step, depth) => (depth === 0 ? step + shift : step));
        const node = nodeAtPath(module, path)!;
        const text = atom.text[0]!;
        // `as const` is TypeScript's own `const`, never a reference; a heritage clause's arguments
        // are captured as their own rows.
        // Lowering refuses `dynamicKey()` keys (KST_COMPUTED_TYPE_KEY_UNSUPPORTED); the fixtures now name `KEY` there.
        if (text === "const" || text.includes("dynamicKey()")) continue;
        const holder = atom.kind === "AsExpr" ? node.children[1]! : node;
        const now: string[] = [];
        forEachTypeNameIn(holder, (use) => now.push(use.name));
        if (atom.kind === "InterfaceHeritage") {
          expect(now[0], `${name} ${atom.path}`).toBe(textReferenceRoots(text)[0]);
          continue;
        }
        // The text reader read `typeof this` as a reference to `this`; the walker reports no name.
        const then = textReferenceRoots(
          atom.kind === "InterfaceMember" ? `{ ${text} }` : text,
        ).filter((root) => root !== "this");
        const extra = computedRoots(holder);
        computed += extra.length;
        expect([...now].sort(), `${name} ${atom.path} ${text}`).toEqual([...then, ...extra].sort());
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(50);
    expect(computed).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Import renames and retention through NF operations

const KEYS = {
  path: "app/keys.ts",
  source: 'export const KEY = "k";\nexport const Keys = { iterator: "it" } as const;\n',
};
const UTIL = { path: "app/util.ts", source: "export type Item = { id: string };\n" };
const mainModule = { kind: "module", path: MAIN } as const;

function applied(
  files: ProjectSource,
  operations: readonly NfOperationV1[],
): Extract<NfOperationsOutcomeV1, { kind: "applied" }> {
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: normalize(files).files,
    operations,
  });
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  // `parse(print(g)) ≅ g`, import manifest included: reconcile agrees with cold normalization.
  const texts = new Map(files.map((file) => [file.path, file.source]));
  for (const changed of outcome.changed) texts.set(changed.path, changed.text);
  const again = normalize([...texts].map(([path, source]) => ({ path, source })));
  for (const changed of outcome.changed) {
    const file = again.files.find((entry) => entry.path === changed.path)!;
    expect(file.nf).toEqual(changed.file.nf);
    expect(file.imports).toEqual(changed.file.imports);
  }
  return outcome;
}

const textOf = (outcome: ReturnType<typeof applied>): string =>
  outcome.changed.find((entry) => entry.path === MAIN)!.text;

const ensure = (path: string, name: string, localName: string): NfOperationV1 => ({
  kind: "module.import.ensure",
  module: mainModule,
  binding: {
    kind: "project",
    declaration: { kind: "declaration", scope: "module", path, name },
    localName,
  },
});

/** The one statement `source` normalizes to, as a raw NF operand (no ids). */
async function rawOf(source: string): Promise<{ kind: "nf"; nodes: NfFragmentNodeV1[] }> {
  const strip = (node: NormNode): NfFragmentNodeV1 =>
    ({
      kind: node.kind,
      atoms: [...node.atoms],
      children: node.children.map(strip),
      ...(node.exported === true ? { exported: true } : {}),
    }) as NfFragmentNodeV1;
  return {
    kind: "nf",
    nodes: [
      strip(
        moduleStatements(
          await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        )[0]!,
      ),
    ],
  };
}

const create = (source: string | { kind: "nf"; nodes: NfFragmentNodeV1[] }): NfOperationV1 => ({
  kind: "declaration.create",
  owner: mainModule,
  placement: { kind: "start" },
  source,
});

describe("import renames reach type nodes", () => {
  const main =
    'import type { Item } from "./util";\nimport { KEY, Keys } from "./keys";\nexport const first: Item = { id: "1" };\nexport const k = [KEY, Keys];\n';
  const files = [{ path: MAIN, source: main }, UTIL, KEYS];

  // A source operand may not bind a requested alias (KST_SOURCE_OPERATION_INAPPLICABLE), so binders named after one are
  // raw NF operands, where the rename applies through `referenceSites`.
  test("a renamed type import rewrites type references; a type parameter of its name does not", async () => {
    const text = textOf(
      applied(files, [
        ensure("app/util.ts", "Item", "I"),
        create('export const second: I = { id: "2" };'),
        create(await rawOf("export function wrap<I>(value: I): I[] { return [value]; }")),
      ]),
    );
    expect(text).toContain('export const second: Item = { id: "2" };');
    expect(text).toContain("export function wrap<I>(value: I): I[] {");
  });

  test("a renamed value import rewrites computed names; a parameter's typeof keeps its name", async () => {
    const text = textOf(
      applied(files, [
        ensure("app/keys.ts", "KEY", "K"),
        ensure("app/keys.ts", "Keys", "Ks"),
        create("export type R = { [K]: number; [Ks.iterator](): string };"),
        create(await rawOf("export function same(K: number): typeof K { return K; }")),
      ]),
    );
    expect(text).toContain("export type R = { [KEY]: number; [Keys.iterator](): string };");
    expect(text).toContain("export function same(K: number): typeof K {");
  });
});

describe("import retention reaches computed type names", () => {
  test("an import read only by a computed type key is retained as a type binding, as cold normalization retains it", () => {
    const outcome = applied(
      [{ path: MAIN, source: "export const z = 1;\n" }, KEYS],
      [
        ensure("app/keys.ts", "KEY", "KEY"),
        ensure("app/keys.ts", "Keys", "Keys"),
        create(
          "export type R = { [KEY]: number; [Keys.iterator](): string; [Symbol.iterator](): Iterator<number> };",
        ),
      ],
    );
    const text = textOf(outcome);
    expect(text).toMatch(/import \{ type KEY(, type Keys)? \} from "\.\/keys";/u);
    expect(text).toMatch(/import \{ (type KEY, )?type Keys \} from "\.\/keys";/u);
  });

  test("raw NF operands carry type nodes; a string operand normalizes its type text to the same nodes", () => {
    const files = [
      { path: MAIN, source: 'import type { Item } from "./util";\nexport const z = 1;\n' },
      UTIL,
    ];
    const raw = applied(files, [
      create({
        kind: "nf",
        nodes: [
          {
            kind: "VarDecl",
            atoms: ["const"],
            children: [
              { kind: "Ident", atoms: ["first"], children: [] },
              {
                kind: "TypeAnn",
                atoms: [],
                children: [
                  {
                    kind: "ArrayType",
                    atoms: [],
                    children: [{ kind: "TypeRef", atoms: ["Item"], children: [] }],
                  },
                ],
              },
              { kind: "ArrayLit", atoms: [], children: [] },
              { kind: "Missing", atoms: [], children: [] },
            ],
          },
        ],
      }),
    ]);
    const text = applied(files, [create("const first: Item[] = [];")]);
    expect(textOf(raw)).toContain("const first: Item[] = [];");
    expect(raw.changed[0]!.file.nf).toEqual(text.changed[0]!.file.nf);
    const malformed = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: normalize(files).files,
      operations: [
        create({
          kind: "nf",
          nodes: [
            {
              kind: "VarDecl",
              atoms: ["const"],
              children: [
                { kind: "Ident", atoms: ["first"], children: [] },
                {
                  kind: "TypeAnn",
                  atoms: [],
                  children: [{ kind: "TypeRef", atoms: [], children: [] }],
                },
                { kind: "ArrayLit", atoms: [], children: [] },
                { kind: "Missing", atoms: [], children: [] },
              ],
            },
          ],
        }),
      ],
    });
    expect(malformed).toMatchObject({
      kind: "refused",
      diagnostic: { repair: { params: { reason: "unsupported-construct" } } },
    });
  });
});

const replace = (name: string, source: string): NfOperationV1 => ({
  kind: "declaration.replace",
  target: { kind: "declaration", scope: "module", path: MAIN, name },
  source,
});

describe("namespace import members follow typeof queries as cold normalization records them", () => {
  const base =
    'import * as S from "solid-js";\nexport const x: typeof S.createSignal | null = null;\nexport const y = 1;\n';
  const files = [{ path: MAIN, source: base }];

  test("a new `typeof S.member` adds the member", () => {
    const outcome = applied(files, [
      replace("y", "export const y: typeof S.createMemo | null = null;"),
    ]);
    expect(outcome.changed[0]!.file.nf.children[0]).toMatchObject({
      kind: "NamespaceImportDecl",
      atoms: ["package", "solid-js", "value", "S", "createMemo", "createSignal"],
    });
  });

  test("dropping the last `typeof S.member` drops the retained node", () => {
    const outcome = applied(files, [replace("x", "export const x = 2;")]);
    expect(outcome.changed[0]!.file.nf.children.map((node) => node.kind)).toEqual([
      "VarDecl",
      "VarDecl",
    ]);
  });

  test("JSX member heads and `typeof` members combine, as cold normalization combines them", () => {
    const ui = [
      {
        path: MAIN,
        source:
          'import * as UI from "ui-kit";\n' +
          "export function App() { return <UI.Button />; }\nexport const y = 1;\n",
      },
    ];
    const outcome = applied(ui, [
      replace("y", "export const y: typeof UI.theme | null = null;"),
      create("export function Card() { return <UI.Card />; }"),
    ]);
    expect(outcome.changed[0]!.file.nf.children[0]).toMatchObject({
      kind: "NamespaceImportDecl",
      atoms: ["package", "ui-kit", "value", "UI", "Button", "Card", "theme"],
    });
  });

  test("a first `typeof S.member` records the member; a bare `typeof S` records none", () => {
    const plain = [
      { path: MAIN, source: 'import * as S from "solid-js";\nexport const y = S.createSignal;\n' },
    ];
    const member = applied(plain, [create("export const x: typeof S.createMemo | null = null;")]);
    expect(member.changed[0]!.file.nf.children[0]).toMatchObject({
      kind: "NamespaceImportDecl",
      atoms: ["package", "solid-js", "value", "S", "createMemo"],
    });
    const bare = applied(plain, [create("export const x: typeof S | null = null;")]);
    expect(bare.changed[0]!.file.nf.children[0]).toMatchObject({
      kind: "NamespaceImportDecl",
      atoms: ["package", "solid-js", "value", "S"],
    });
  });
});

/** The atoms of each import node of the edited module. */
const retainedImports = (outcome: ReturnType<typeof applied>): string[][] =>
  outcome.changed
    .find((entry) => entry.path === MAIN)!
    .file.nf.children.filter(
      (node) => node.kind === "ImportDecl" || node.kind === "NamespaceImportDecl",
    )
    .map((node) => [...node.atoms]);

describe("import retention through type nodes agrees with cold normalization", () => {
  const TYPES = {
    path: "app/types.ts",
    source: "export interface Base { id: string }\nexport type Row = { id: string };\n",
  };

  test("interface heritage, `as` types and JSX type arguments keep the authored type statement", () => {
    const statement = [
      ["project", "app/types.ts", "type-only", "type", "Base", "Base", "type", "Row", "Row"],
    ];
    const files = [
      { path: MAIN, source: 'import type { Base, Row } from "./types";\nexport const z = 1;\n' },
      TYPES,
    ];
    const heritage = applied(files, [
      create("export interface Item extends Base { name: string }"),
    ]);
    expect(retainedImports(heritage)).toEqual(statement);
    const cast = applied(files, [create('export const r = { id: "1" } as Row;')]);
    expect(retainedImports(cast)).toEqual(statement);
    const pick =
      "function Pick<T>(props: { rows: readonly T[] }) { return <i>{props.rows.length}</i>; }\n";
    const jsx = applied(
      [
        {
          path: MAIN,
          source: `import type { Base, Row } from "./types";\n${pick}export const z = 1;\n`,
        },
        TYPES,
      ],
      [create("export function App() { return <Pick<Row> rows={[]} />; }")],
    );
    expect(retainedImports(jsx)).toEqual(statement);
  });

  test("a binder that comes to shadow a type import releases it", () => {
    const files = [
      {
        path: MAIN,
        source:
          'import type { Row } from "./types";\nexport type D = Row[];\nexport type E = Row;\n',
      },
      TYPES,
    ];
    const one = applied(files, [replace("D", "export type D<Row> = Row[];")]);
    expect(retainedImports(one)).toEqual([
      ["project", "app/types.ts", "type-only", "type", "Row", "Row"],
    ]);
    const both = applied(files, [
      replace("D", "export type D<Row> = Row[];"),
      replace("E", 'export type E = { [Row in "a"]: Row };'),
    ]);
    expect(retainedImports(both)).toEqual([]);
    const infer = applied(files, [
      replace("D", "export type D<A> = A extends (infer Row)[] ? Row : never;"),
      replace("E", "export type E = <Row>(row: Row) => Row;"),
    ]);
    expect(retainedImports(infer)).toEqual([]);
  });
});

describe("a type-only import of a value", () => {
  const statement = [["project", "app/keys.ts", "type-only", "type", "KEY", "KEY"]];
  const reading = `import type { KEY } from "./keys";\nexport const x: typeof KEY | null = null;\nexport const y = 1;\n`;

  test("cold normalization admits it whether or not a type position reads it", () => {
    for (const read of ["export const x = 1;", "export const x: typeof KEY | null = null;"]) {
      const project = normalize([
        { path: MAIN, source: `import type { KEY } from "./keys";\n${read}\n` },
        KEYS,
      ]);
      const main = project.files.find((file) => file.path === MAIN)!;
      expect(main.nf.children[0]).toMatchObject({ kind: "ImportDecl", atoms: statement[0] });
      // It binds no value: the manifest of run-time imports stays empty.
      expect(main.imports).toEqual([]);
    }
  });

  test("an edit keeps the statement while a typeof query reads it and releases it with the last one", () => {
    const files = [{ path: MAIN, source: reading }, KEYS];
    expect(
      retainedImports(applied(files, [replace("y", "export const y: typeof KEY | null = null;")])),
    ).toEqual(statement);
    expect(retainedImports(applied(files, [replace("x", "export const x = 2;")]))).toEqual([]);
  });

  test("an edit that reads it as a value refuses KST_UNRESOLVED_IMPORT", () => {
    const outcome = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: normalize([{ path: MAIN, source: reading }, KEYS]).files,
      operations: [replace("y", "export const y = KEY;")],
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_UNRESOLVED_IMPORT", repair: { id: "fix-import" } },
    });
  });
});

// ---------------------------------------------------------------------------
// Lift identity and runtime walkers

describe("lift identity canonicalizes value names in types", () => {
  test("a lifted handler's `typeof row` takes the For binder's canonical name", async () => {
    const identity = async (binder: string, query: string) => {
      const graph = await normalizeSource(
        "export function App(props: { rows: { title: string }[] }) {\n" +
          `  return <For each={props.rows}>{(${binder}) =>\n` +
          `    <Button onTap={(r: typeof ${query}) => ${binder}.title = r.title}>{${binder}.title}</Button>\n` +
          "  }</For>;\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const arrows: NormNode[] = [];
      const visit = (node: NormNode): void => {
        if (node.kind === "Attr" && node.atoms[0] === "onTap") arrows.push(node.children[0]!);
        node.children.forEach(visit);
      };
      visit(graph);
      const component = graph.children[0]!;
      return handlerLiftName(arrows[0]!, new Map([[binder, "0:tpl-binder:0:0"]]), component, [
        binder,
      ]);
    };
    const row = await identity("row", "row");
    expect(row).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(await identity("item", "item")).toBe(row);
    expect(await identity("row", "props")).not.toBe(row);
  });
});

/** What a lexical-scope walk sees: each visited node's depth and kind, and whether each read is bound. */
function lexicalTrace(module: NormNode): string[] {
  const trace: string[] = [];
  walkLexicalScopes(module, (node, bound, _top, ancestors) => {
    trace.push(
      Ident.is(node)
        ? `${ancestors.length}:Ident:${Ident.name(node)}:${bound(Ident.name(node))}`
        : `${ancestors.length}:${node.kind}`,
    );
  });
  return trace;
}

describe("runtime walkers stop at the type edge", () => {
  // Each walker computes the same over a copy whose type subtrees throw on any read
  // (`poison-type-edges.ts`). Linking and JSX classification: nf `type-edge-walkers`;
  // effects: effects `signatures`; execution and fuel: interp `type-annotations`.
  test("free references and declaration dependencies never read a type subtree in the type corpus", async () => {
    const files = readdirSync(CORPUS)
      .filter((name) => /\.tsx?$/u.test(name))
      .sort();
    let poisoned = 0;
    for (const name of files) {
      const module = await normalizeSource(readFileSync(new URL(name, CORPUS), "utf8"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      for (const statement of moduleStatements(module)) {
        const guarded = poisonTypeEdges(statement);
        poisoned += guarded.count;
        expect(collectDeclFreeReferences(guarded.node), name).toEqual(
          collectDeclFreeReferences(statement),
        );
        expect(declarationReferences(guarded.node as never), name).toEqual(
          declarationReferences(statement as never),
        );
      }
    }
    expect(poisoned).toBeGreaterThan(50);
  });

  test("lexical scope, binding collection and capture plans never read a type subtree in the type corpus", async () => {
    const files = readdirSync(CORPUS)
      .filter((name) => /\.tsx?$/u.test(name))
      .sort();
    let planned = 0;
    for (const name of files) {
      const module = await normalizeSource(readFileSync(new URL(name, CORPUS), "utf8"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const guarded = poisonTypeEdges(module).node;
      expect(lexicalTrace(guarded), name).toEqual(lexicalTrace(module));
      expect(collectScopeBindings(guarded), name).toEqual(collectScopeBindings(module));
      expect(namesBoundAnywhere(guarded as never), name).toEqual(
        namesBoundAnywhere(module as never),
      );
      const path = `app/${name}`;
      const plans = (root: NormNode) => {
        const index = buildDeclIndex([{ path, module: root }]);
        return moduleStatements(root)
          .filter((statement) => FunctionLike.is(statement))
          .map((statement) => {
            const plan = planCaptures(statement, { modulePath: path }, index);
            return {
              captures: plan.captures.map((capture) => capture.target),
              refusals: plan.refusals,
            };
          });
      };
      const plain = plans(module);
      planned += plain.length;
      expect(plans(guarded), name).toEqual(plain);
    }
    expect(planned).toBeGreaterThan(10);
  });

  test("platform template validation does not read a template arrow's annotation", async () => {
    // `this` is no template identifier atom; below the type edge it is a signature's `this` parameter.
    await expect(
      normalizeSource(
        "export function App(props: { rows: { title: string }[] }) {\n" +
          "  return <For each={props.rows}>{(row: { title: string; pick?: (this: Window) => void }) => <b>{row.title}</b>}</For>;\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });
});
