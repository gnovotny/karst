/**
 * Local export lists and named re-exports. `export { helper };` marks the
 * same-file declaration exported. `export { x } from "./m"` is an exported
 * ImportDecl; an import through the re-exporting module resolves to the
 * declaring module's export.
 */
import { describe, expect, test } from "vitest";
import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { decodeRetainedNfModule, encodeRetainedNfModule } from "@karst/nf-core/retained-module";

import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { NormalizeError } from "../src/proto";
import { admitWireProject } from "../src/wire-admission";
import { normalizeProjectModules, normalizeSource } from "./solid-source";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const refusalOf = async (run: () => Promise<unknown>): Promise<NormalizeError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof NormalizeError) return error;
    throw error;
  }
  throw new Error("expected a refusal, got an admit");
};

const fileNf = (
  project: Awaited<ReturnType<typeof normalizeProjectModules>>,
  path: string,
): NormNode => project.files.find((file) => file.path === path)!.nf;

describe("local export lists", () => {
  test("export { name } marks the declaration exported, like an export modifier", async () => {
    const listed = await normalizeSource(
      [
        "function helper(a: number) { return a + 1; }",
        "const limit = 3;",
        "type Row = { id: string };",
        "export { helper, limit, type Row };",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const modifier = await normalizeSource(
      [
        "export function helper(a: number) { return a + 1; }",
        "export const limit = 3;",
        "export type Row = { id: string };",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(listed, modifier)).toBe(true);
    expect(printModule(listed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      printModule(modifier, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    );
  });

  test("type on a value declaration is refused rather than exporting the value", async () => {
    expect(
      (
        await refusalOf(() =>
          normalizeSource("const limit = 3;\nexport { type limit };", {
            catalogRecords: EMPTY_CATALOG_RECORDS,
          }),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
  });

  test("renames, imports, unknown names and partial destructuring are refused", async () => {
    expect(
      (
        await refusalOf(() =>
          normalizeSource("const a = 1;\nexport { a as b };", {
            catalogRecords: EMPTY_CATALOG_RECORDS,
          }),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
    expect(
      (
        await refusalOf(() =>
          normalizeSource("export { missing };", { catalogRecords: EMPTY_CATALOG_RECORDS }),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
    expect(
      (
        await refusalOf(() =>
          normalizeSource("const [a, b] = [1, 2];\nexport { a };", {
            catalogRecords: EMPTY_CATALOG_RECORDS,
          }),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
    expect(
      (
        await refusalOf(() =>
          normalizeProjectModules(
            [
              { path: "app/a.ts", source: "export const a = 1;\n" },
              { path: "app/b.ts", source: 'import { a } from "./a";\nexport { a };\n' },
            ],
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
  });

  test("a server module keeps export on each declaration", async () => {
    expect(
      (
        await refusalOf(() =>
          normalizeSource(
            [
              '"use server";',
              "export async function save() { return limit; }",
              "const limit = 3;",
              "export { limit };",
            ].join("\n"),
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
  });
});

describe("named re-exports", () => {
  const files = [
    {
      path: "app/actions.ts",
      source:
        "export function archive(id: string): string { return id; }\nexport type Archived = { id: string };\n",
    },
    {
      path: "app/format.ts",
      source: "export function label(name: string): string { return name.toUpperCase(); }\n",
    },
    {
      path: "app/index.ts",
      source:
        'export { archive, type Archived } from "./actions";\nexport { label } from "./format";\n',
    },
    {
      path: "app/App.tsx",
      source: [
        'import { archive, label, type Archived } from "./index";',
        "export function run(row: Archived): string { return label(archive(row.id)); }",
        "",
      ].join("\n"),
    },
  ];

  test("a module beside the barrel exporting the same names changes no binding", async () => {
    const project = await normalizeProjectModules(
      [
        ...files,
        {
          path: "app/legacy.ts",
          source:
            "export function archive(id: string): string { return `legacy:${id}`; }\n" +
            "export function label(name: string): string { return name; }\nexport type Archived = { legacy: string };\n",
        },
        {
          path: "app/Legacy.tsx",
          source: [
            'import { archive, label, type Archived } from "./legacy";',
            "export function runLegacy(row: Archived): string { return label(archive(row.legacy)); }",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const routed = (path: string) =>
      project.files
        .find((file) => file.path === path)!
        .imports.map(({ imported, specifier }) => [imported, specifier])
        .sort();
    // Through the barrel: the declaring modules. Beside it: the file the import names.
    expect(routed("app/App.tsx")).toEqual([
      ["archive", "./actions.ts"],
      ["label", "./format.ts"],
    ]);
    expect(routed("app/Legacy.tsx")).toEqual([
      ["archive", "./legacy.ts"],
      ["label", "./legacy.ts"],
    ]);
    const statement = (path: string) =>
      fileNf(project, path)
        .children.filter((node) => node.kind === "ImportDecl")
        .map((node) => node.atoms);
    expect(statement("app/Legacy.tsx")).toEqual([
      [
        "project",
        "app/legacy.ts",
        "type",
        "Archived",
        "Archived",
        "value",
        "archive",
        "archive",
        "value",
        "label",
        "label",
      ],
    ]);
    // The barrel still re-exports from the modules it names.
    expect(fileNf(project, "app/index.ts").children.map((node) => node.atoms)).toEqual([
      ["project", "app/actions.ts", "type", "Archived", "Archived", "value", "archive", "archive"],
      ["project", "app/format.ts", "value", "label", "label"],
    ]);
  });

  test("a re-export prints back and an import through it resolves to the declaring module", async () => {
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const barrel = fileNf(project, "app/index.ts");
    expect(barrel.children.map((node) => [node.kind, node.exported, node.atoms])).toEqual([
      [
        "ImportDecl",
        true,
        [
          "project",
          "app/actions.ts",
          "type",
          "Archived",
          "Archived",
          "value",
          "archive",
          "archive",
        ],
      ],
      ["ImportDecl", true, ["project", "app/format.ts", "value", "label", "label"]],
    ]);
    const app = project.files.find((file) => file.path === "app/App.tsx")!;
    expect(app.imports.map(({ imported, specifier }) => [imported, specifier]).sort()).toEqual([
      ["archive", "./actions.ts"],
      ["label", "./format.ts"],
    ]);
    // The import node keeps its authored target; only the derived manifest routes.
    expect(
      app.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([
      [
        "project",
        "app/index.ts",
        "type",
        "Archived",
        "Archived",
        "value",
        "archive",
        "archive",
        "value",
        "label",
        "label",
      ],
    ]);
    const printed = Object.fromEntries(printProject(project).map(({ path, text }) => [path, text]));
    expect(printed["app/index.ts"]).toBe(
      'export { type Archived, archive } from "./actions";\nexport { label } from "./format";\n',
    );
    expect(printed["app/App.tsx"]).toBe(
      [
        'import { type Archived, archive, label } from "./index";',
        "",
        "export function run(row: Archived): string {",
        "  return label(archive(row.id));",
        "}",
        "",
      ].join("\n"),
    );
    const reparsed = await normalizeProjectModules(
      Object.entries(printed).map(([path, source]) => ({ path, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    for (const file of project.files) {
      expect(deepEqualNode(fileNf(reparsed, file.path), file.nf), file.path).toBe(true);
    }
  });

  test("components from two modules imported through one barrel keep one statement in print", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/card.tsx",
          source:
            "export function Card(props: { title: string }) { return <b>{props.title}</b>; }\n",
        },
        {
          path: "app/badge.tsx",
          source: "export function Badge(props: { n: number }) { return <i>{props.n}</i>; }\n",
        },
        {
          path: "app/ui.ts",
          source: 'export { Card } from "./card";\nexport { Badge } from "./badge";\n',
        },
        {
          path: "app/App.tsx",
          source:
            'import { Badge, Card } from "./ui";\nexport function App() { return <div><Card title="t" /><Badge n={1} /></div>; }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const app = project.files.find((file) => file.path === "app/App.tsx")!;
    expect(
      app.nf.children.filter((node) => node.kind === "ImportDecl").map((node) => node.atoms),
    ).toEqual([["project", "app/ui.ts", "value", "Badge", "Badge", "value", "Card", "Card"]]);
    const printed = Object.fromEntries(printProject(project).map(({ path, text }) => [path, text]));
    expect(printed["app/App.tsx"]!.split("\n")[0]).toBe('import { Badge, Card } from "./ui";');
    const reparsed = await normalizeProjectModules(
      Object.entries(printed).map(([path, source]) => ({ path, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(fileNf(reparsed, "app/App.tsx"), app.nf)).toBe(true);
  });

  test("two statements through one barrel to one declaring module print as two statements", async () => {
    for (const app of [
      'import { Card } from "./ui";\nimport type { CardProps } from "./ui";\n' +
        "export function App(p: CardProps) { return <Card title={p.title} />; }\n",
      'import type { CardProps } from "./ui";\nimport type { Other } from "./ui";\n' +
        "export const f = (p: CardProps, o: Other) => p.title + o.n;\n",
    ]) {
      const project = await normalizeProjectModules(
        [
          {
            path: "app/card.tsx",
            source:
              "export type CardProps = { title: string };\nexport type Other = { n: number };\n" +
              "export function Card(props: CardProps) { return <b>{props.title}</b>; }\n",
          },
          {
            path: "app/ui.ts",
            source: 'export { Card, type CardProps, type Other } from "./card";\n',
          },
          { path: "app/App.tsx", source: app },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const text = printProject(project).find(({ path }) => path === "app/App.tsx")!.text;
      expect(
        text.split("\n").filter((line) => line.startsWith("import")),
        app,
      ).toHaveLength(2);
      const reparsed = await normalizeProjectModules(
        printProject(project).map(({ path, text: source }) => ({ path, source })),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(
        deepEqualNode(fileNf(reparsed, "app/App.tsx"), fileNf(project, "app/App.tsx")),
        app,
      ).toBe(true);
    }
  });

  test("a chain of re-exports resolves to the declaring module", async () => {
    const project = await normalizeProjectModules(
      [
        files[0]!,
        { path: "app/inner.ts", source: 'export { archive } from "./actions";\n' },
        { path: "app/outer.ts", source: 'export { archive } from "./inner";\n' },
        {
          path: "app/App.tsx",
          source: 'import { archive } from "./outer";\nexport const run = () => archive("a");\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const app = project.files.find((file) => file.path === "app/App.tsx")!;
    expect(app.imports.map(({ specifier }) => specifier)).toEqual(["./actions.ts"]);
    const printed = printProject(project);
    expect(printed.find(({ path }) => path === "app/App.tsx")!.text).toContain(
      'import { archive } from "./outer";',
    );
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    for (const file of project.files) {
      expect(deepEqualNode(fileNf(reparsed, file.path), file.nf), file.path).toBe(true);
    }
  });

  test("a chained type re-export resolves, and a module may import and re-export one type", async () => {
    const project = await normalizeProjectModules(
      [
        files[0]!,
        { path: "app/inner.ts", source: 'export { type Archived } from "./actions";\n' },
        {
          path: "app/outer.ts",
          source:
            'import type { Archived } from "./actions";\nexport { type Archived } from "./inner";\n' +
            "export function id(row: Archived): string { return row.id; }\n",
        },
        {
          path: "app/App.tsx",
          source:
            'import type { Archived } from "./outer";\nexport const f = (row: Archived) => row.id;\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    // The node keeps its authored target; type resolution follows the re-exports to `app/actions.ts`.
    expect(
      project.files
        .find((file) => file.path === "app/App.tsx")!
        .nf.children.filter((node) => node.kind === "ImportDecl")
        .map((node) => node.atoms[1]),
    ).toEqual(["app/outer.ts"]);
  });

  test("an import mixing a barrel's own names with re-exported ones prints as one statement", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/card.tsx",
          source:
            "export function Card(props: { title: string }) { return <b>{props.title}</b>; }\n",
        },
        {
          path: "app/pill.tsx",
          source: "export function Pill(props: { n: number }) { return <s>{props.n}</s>; }\n",
        },
        {
          path: "app/ui.tsx",
          source:
            'export { Card } from "./card";\nexport { Pill } from "./pill";\n' +
            "export function Badge(props: { n: number }) { return <i>{props.n}</i>; }\n",
        },
        {
          path: "app/App.tsx",
          source:
            'import { Badge, Card, Pill } from "./ui";\n' +
            'export function App() { return <div><Card title="t" /><Badge n={1} /><Pill n={2} /></div>; }\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const app = project.files.find((file) => file.path === "app/App.tsx")!;
    const text = printProject(project).find(({ path }) => path === app.path)!.text;
    expect(text.split("\n")[0]).toBe('import { Badge, Card, Pill } from "./ui";');
  });

  test("a re-export must name an export of its module", async () => {
    const error = await refusalOf(() =>
      normalizeProjectModules(
        [files[0]!, { path: "app/index.ts", source: 'export { missing } from "./actions";\n' }],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    );
    expect(error.code).toBe("KST_UNRESOLVED_IMPORT");
    expect(error.repair?.params).toMatchObject({
      name: "missing",
      candidates: ["Archived", "archive"],
    });
  });

  test("a value re-export of a type and a dynamic import of a re-exporting module are refused", async () => {
    expect(
      (
        await refusalOf(() =>
          normalizeProjectModules(
            [
              files[0]!,
              { path: "app/index.ts", source: 'export { Archived } from "./actions";\n' },
            ],
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        )
      ).code,
    ).toBe("KST_UNRESOLVED_IMPORT");
    expect(
      (
        await refusalOf(() =>
          normalizeProjectModules(
            [
              ...files.slice(0, 3),
              {
                path: "app/App.tsx",
                source:
                  'export async function load() { const m = await import("./index"); return m; }\n',
              },
            ],
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        )
      ).code,
    ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
  });

  test("a value import through a type-only re-export is refused", async () => {
    expect(
      (
        await refusalOf(() =>
          normalizeProjectModules(
            [
              files[0]!,
              { path: "app/index.ts", source: 'export { type archive } from "./actions";\n' },
              {
                path: "app/App.tsx",
                source:
                  'import { archive } from "./index";\nexport const run = () => archive("a");\n',
              },
            ],
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        )
      ).code,
    ).toBe("KST_UNRESOLVED_IMPORT");
  });

  test("a re-exporting module survives the retained codec and wire admission", async () => {
    const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const barrel = project.files.find((file) => file.path === "app/index.ts")!;
    const decoded = decodeRetainedNfModule(encodeRetainedNfModule(barrel.nf), barrel.nf.id);
    expect(deepEqualNode(decoded, barrel.nf)).toBe(true);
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

  test("star, namespace, renamed and package re-exports stay refused", async () => {
    for (const source of [
      'export * from "./actions";',
      'export * as actions from "./actions";',
      'export { archive as run } from "./actions";',
      'export { createSignal } from "solid-js";',
    ]) {
      expect(
        (
          await refusalOf(() =>
            normalizeProjectModules([files[0]!, { path: "app/index.ts", source }], {
              catalogRecords: EMPTY_CATALOG_RECORDS,
            }),
          )
        ).code,
        source,
      ).toBe("KST_IMPORT_EXPORT_FORM_UNSUPPORTED");
    }
  });
});
