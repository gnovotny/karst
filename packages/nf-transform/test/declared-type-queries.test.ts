/**
 * `typeof` in a declared type (a type alias body, an interface member or heritage argument) is an
 * ordinary `TypeQuery` type node: admitted, printed back, and resolved by the type checker. A
 * consumer that cannot reify such a type refuses at its own use.
 */
import { describe, expect, test } from "vitest";
import { deepEqualNode, forEachTypeNameIn, isImportStatement, type NormNode } from "@karst/nf-core";
import { InterfaceDecl, TypeAliasDecl } from "@karst/nf-core/nodes";

import { resolveResultType } from "../src/inline-result-type";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { validateNormalizedProjectV1 } from "../src/project";
import { normalizeProjectModules, normalizeSource } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";
import { resultTypeModules } from "./support/result-type-modules";

const roundTrips = async (source: string): Promise<{ g: NormNode; printed: string }> => {
  const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
    `${source}\n---\n${printed}`,
  ).toBe(true);
  return { g, printed };
};

/** The value names the type nodes of `declaration` query with `typeof`. */
const queriedValues = (declaration: NormNode): string[] => {
  const names: string[] = [];
  const root = TypeAliasDecl.is(declaration)
    ? TypeAliasDecl.type(declaration)
    : InterfaceDecl.is(declaration)
      ? InterfaceDecl.members(declaration)
      : undefined;
  if (root === undefined) throw new Error(`expected a type declaration, got ${declaration.kind}`);
  forEachTypeNameIn(root, (use) => {
    if (use.namespace === "value") names.push(use.name);
  });
  return names;
};

describe("typeof in a declared type", () => {
  test("an alias over a value's element type and over a function's return type round-trips", async () => {
    const { g, printed } = await roundTrips(
      [
        'export const mails = [{ id: "1", name: "a" }];',
        "export function createTaskTableState() { return { sort: 1 }; }",
        "export type Mail = (typeof mails)[number];",
        "export type TaskTableState = ReturnType<typeof createTaskTableState>;",
      ].join("\n"),
    );
    const [mail, state] = g.children.filter((node) => node.kind === "TypeAliasDecl");
    expect(queriedValues(mail!)).toEqual(["mails"]);
    expect(queriedValues(state!)).toEqual(["createTaskTableState"]);
    // TypeScript reads `typeof mails[number]` as the indexed access of the query: the same type.
    expect(printed).toContain("export type Mail = typeof mails[number];\n");
    expect(printed).toContain(
      "export type TaskTableState = ReturnType<typeof createTaskTableState>;\n",
    );
  });

  test("an interface member and a heritage type argument round-trip", async () => {
    const { g, printed } = await roundTrips(
      [
        'const mails = [{ id: "1" }];',
        "export interface Row { all: typeof mails; first: (typeof mails)[0] }",
        "export interface Constants extends Array<typeof Math.PI> {}",
      ].join("\n"),
    );
    expect(queriedValues(g.children.find((node) => node.kind === "InterfaceDecl")!)).toEqual([
      "mails",
      "mails",
    ]);
    expect(printed).toContain("    all: typeof mails;\n    first: typeof mails[0];\n");
    expect(printed).toContain("export interface Constants extends Array<typeof Math.PI> {}");
  });

  test("a query of a signature parameter resolves to that parameter, not a module value", async () => {
    const { g, printed } = await roundTrips(
      "export const a = 1;\nexport type F = (a: number) => typeof a;",
    );
    expect(printed).toContain("export type F = (a: number) => typeof a;\n");
    // The query is bound by the signature's own parameter, so it is no use of the module's `a`.
    const alias = g.children[1]!;
    if (!TypeAliasDecl.is(alias)) throw new Error(`expected a type alias, got ${alias.kind}`);
    const uses: Array<readonly [string, string | undefined]> = [];
    forEachTypeNameIn(TypeAliasDecl.type(alias), (use) => {
      if (use.namespace === "value") uses.push([use.name, use.boundBy]);
    });
    expect(uses).toEqual([["a", "parameter"]]);
  });

  test("a queried value and its dependent type keep distinct identities under a value edit", async () => {
    const before = await normalizeSource(
      'const mails = [{ id: "1" }];\nexport type Mail = (typeof mails)[number];',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const after = await normalizeSource(
      "const mails = [{ id: 1 }];\nexport type Mail = (typeof mails)[number];",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    // The alias node holds only the query; the value's change is the module's change.
    expect(after.children[1]!.id).toBe(before.children[1]!.id);
    expect(after.children[0]!.id).not.toBe(before.children[0]!.id);
    expect(after.id).not.toBe(before.id);
  });

  test("a project type that queries an imported value keeps the import and reparses to the same project", async () => {
    const project = await normalizeProjectModules(
      [
        { path: "src/data.ts", source: 'export const mails = [{ id: "1", name: "a" }];\n' },
        {
          path: "src/types.ts",
          source: 'import { mails } from "./data";\nexport type Mail = (typeof mails)[number];\n',
        },
        {
          path: "src/App.tsx",
          source: [
            'import type { Mail } from "./types";',
            "export default function App(props: { mail: Mail }) { return <p>{props.mail.name}</p>; }",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const types = project.files.find((file) => file.path === "src/types.ts")!;
    expect(types.nf.children.filter(isImportStatement)).toHaveLength(1);
    const printed = printProject(project);
    expect(printed.find((file) => file.path === "src/types.ts")!.text).toBe(
      'import { type mails } from "./data";\n\nexport type Mail = typeof mails[number];\n',
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.files.map((file) => file.nf.id)).toEqual(
      project.files.map((file) => file.nf.id),
    );
  });

  test("a result type resolved through a typeof-derived alias refuses at that use", () => {
    const source = [
      "export const limits = { max: 3 };",
      'export const mails = [{ id: "1" }];',
      "export type Limits = typeof limits;",
      "export type Mail = (typeof mails)[number];",
      "export type Plain = { max: number };",
    ].join("\n");
    const data = resultTypeModules({ "src/data.ts": source });
    expect(resolveResultType('import("src/data").Limits', data)).toMatchObject({
      ok: false,
      code: "KST_RESULT_TYPE_UNSUPPORTED",
      reason: "unsupported-type-TypeQuery",
    });
    expect(resolveResultType('import("src/data").Mail', data)).toMatchObject({
      ok: false,
      code: "KST_RESULT_TYPE_UNSUPPORTED",
      reason: "unsupported-type-IndexedAccessType",
    });
    expect(resolveResultType('import("src/data").Plain', data)).toMatchObject({
      ok: true,
    });
  });

  test("const type parameters stay refused; a block-level type alias admits", async () => {
    await expect(
      normalizeSource("const x = 1;\nexport type Box<const T> = typeof x;", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
    await expect(
      normalizeSource("export function f() { const x = 1; type T = typeof x; return 1; }", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toMatchObject({ kind: "Module" });
  });
});

describe("a type-only import of a value queried with typeof", () => {
  const data = {
    path: "src/data.ts",
    source:
      'export const mails = [{ id: "1", name: "a" }];\nexport function createState() { return { sort: 1 }; }\n',
  };
  const barrel = { path: "src/barrel.ts", source: 'export { mails } from "./data";\n' };
  const project = (source: string, options?: Parameters<typeof normalizeProjectModules>[1]) =>
    normalizeProjectModules([data, barrel, { path: "src/types.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...options,
    });

  test.each([
    [
      "import type",
      'import type { mails } from "./data";\n\nexport type Mail = typeof mails[number];\n',
      [],
    ],
    [
      "an inline type binding",
      'import { type mails } from "./data";\n\nexport type Mail = typeof mails[number];\n',
      [],
    ],
    [
      "a renamed inline type binding",
      'import { type mails as rows } from "./data";\n\nexport type Mail = typeof rows[number];\n',
      [],
    ],
    [
      "a type binding beside a value binding",
      'import { createState, type mails } from "./data";\n\nexport type Mail = typeof mails[number];\nexport const state = createState();\n',
      ["createState"],
    ],
    [
      "import type through a re-export",
      'import type { mails } from "./barrel";\n\nexport type Mail = typeof mails[number];\n',
      [],
    ],
  ] as const)(
    "%s opens, binds no value and prints as written",
    async (_name, source, valueLocals) => {
      const normalized = await project(source);
      const types = normalized.files.find((file) => file.path === "src/types.ts")!;
      // The type binding stays out of the value import manifest: nothing imports `mails` at run time.
      expect(types.imports.map((binding) => binding.local)).toEqual(valueLocals);
      const printed = printProject(normalized);
      expect(printed.find((file) => file.path === "src/types.ts")!.text).toBe(source);
      const reparsed = await normalizeProjectModules(
        printed.map(({ path, text }) => ({ path, source: text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(reparsed.files.map((file) => file.nf.id)).toEqual(
        normalized.files.map((file) => file.nf.id),
      );
      // Retained NF admission agrees with source admission.
      expect(() => validateNormalizedProjectV1(normalized.files, {})).not.toThrow();
    },
  );

  test("a type-only import that names no export of its module still refuses", async () => {
    await expect(
      project('import type { nope } from "./data";\nexport type Mail = (typeof nope)[number];\n'),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining("does not resolve to an exported declaration"),
      // The module's values are candidates too, since a type-only import may name one.
      repair: {
        id: "fix-import",
        params: { name: "nope", candidates: expect.arrayContaining(["mails"]) },
      },
    });
    // The name is exported, but by another module than the one the import names.
    await expect(
      normalizeProjectModules(
        [
          data,
          { path: "src/other.ts", source: "export const other = 1;\n" },
          {
            path: "src/types.ts",
            source:
              'import type { mails } from "./other";\nexport type Mail = (typeof mails)[number];\n',
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT" });
  });

  test.each([
    ["a module-scope read", "export const count = mails.length;"],
    ["a call in a function body", "export function count() { return mails.length; }"],
    ["a JSX expression", "export function App() { return <p>{mails.length}</p>; }"],
  ])("%s of the type-only import is refused, with and without auto-repair", async (_name, use) => {
    const files = [
      data,
      { path: "src/App.tsx", source: `import type { mails } from "./data";\n${use}\n` },
    ];
    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining('unbound name "mails" needs an explicit import'),
    });
    await expect(
      normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS, autoRepair: true }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      message: expect.stringContaining("conflicts with its type import; import it as a value"),
    });
  });
});
