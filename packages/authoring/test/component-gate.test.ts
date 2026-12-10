/**
 * `component-gate` — adversarial family: the no-new-ambient-authority claim is
 * attack-verified. Every case constructs a hostile input against normalize /
 * project-derive / module gate / scope resolution and asserts the exact
 * fail-closed diagnostic. Paired legit admits: `component-gate-legit.test.ts`.
 */
import { describe, expect, test } from "vitest";

import {
  componentResultVerdictInput,
  type ComponentResultProjectionProject,
} from "../src/component-result-verdict";
import { deriveProject } from "../src/project-derive";
import { resolvedBindingsV1 } from "./support/resolved-bindings";

const projectionFile = (
  path: string,
  source: string,
  componentNames: readonly string[],
  spans: ReadonlyMap<string, { start: number; end: number }>,
): ComponentResultProjectionProject["files"][number] => ({
  path,
  module: {
    source,
    componentNodes: new Map(componentNames.map((name) => [name, Object.freeze({})])),
    componentSpans: spans,
  },
});

describe("component result verdict projection", () => {
  test("projects every normalized component without rediscovering syntax and sorts by path then name", () => {
    const input = componentResultVerdictInput({
      files: [
        projectionFile(
          "app/z.tsx",
          "01234567890123456789",
          ["Zebra", "Alpha"],
          new Map([
            ["Zebra", { start: 10, end: 18 }],
            ["Alpha", { start: 1, end: 9 }],
          ]),
        ),
        projectionFile(
          "app/main.tsx",
          "not component syntax",
          ["Middle"],
          new Map([["Middle", { start: 0, end: 12 }]]),
        ),
      ],
    });

    expect(Object.keys(input.files)).toEqual(["app/main.tsx", "app/z.tsx"]);
    expect(input.componentTargets).toEqual([
      { path: "app/main.tsx", name: "Middle", declarationStart: 0 },
      { path: "app/z.tsx", name: "Alpha", declarationStart: 1 },
      { path: "app/z.tsx", name: "Zebra", declarationStart: 10 },
    ]);
  });

  test("fails closed when a normalized component has no source span", () => {
    expect(() =>
      componentResultVerdictInput({
        files: [projectionFile("app/main.tsx", "source", ["Missing"], new Map())],
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system",
        reason: "missing-source-span",
        repair: { id: "fix-verdict-lane-config", params: { tsCode: 0 } },
      }),
    );
  });

  test("fails closed when a source span has no normalized component", () => {
    expect(() =>
      componentResultVerdictInput({
        files: [
          projectionFile("app/main.tsx", "source", [], new Map([["Extra", { start: 0, end: 6 }]])),
        ],
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system",
        reason: "source-span-mismatch",
      }),
    );
  });

  test("fails closed when two normalized rows project the same component target", () => {
    const repeated = projectionFile(
      "app/main.tsx",
      "source",
      ["Repeated"],
      new Map([["Repeated", { start: 0, end: 6 }]]),
    );
    expect(() => componentResultVerdictInput({ files: [repeated, repeated] })).toThrow(
      expect.objectContaining({
        code: "KST_TYPE_CHECKER_FAILED",
        fault: "system",
        reason: "duplicate-target",
      }),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// boundary / identity
// ─────────────────────────────────────────────────────────────────────────────

describe("component-gate: boundary/identity attacks", () => {
  test("two files exporting one component name: each importer binds the file it names", async () => {
    const project = await deriveProject([
      {
        path: "app/a.tsx",
        source: `export function Card(props: { label: string }) {\n  return <Text>x</Text>;\n}\n`,
      },
      {
        path: "app/b.tsx",
        source: `export function Card(props: { label: string }) {\n  return <Text>y</Text>;\n}\n`,
      },
      {
        path: "app/c.tsx",
        source: `import { Card } from "./a";\nexport function FromA() { return <Card label="z" />; }\n`,
      },
      {
        path: "app/d.tsx",
        source: `import { Card } from "./b";\nexport function FromB() { return <Card label="z" />; }\n`,
      },
    ]);
    const cardOf = (path: string) =>
      project.files.find((file) => file.path === path)!.module.componentNodes.get("Card")!.nf.id;
    expect(cardOf("app/a.tsx")).not.toBe(cardOf("app/b.tsx"));
    // Each `<Card />` is the component of the file its import names.
    expect(resolvedBindingsV1(project, "app/c.tsx", "Card")).toEqual(["app/a.tsx#Card"]);
    expect(resolvedBindingsV1(project, "app/d.tsx", "Card")).toEqual(["app/b.tsx#Card"]);
  });

  test("a barrel beside another module exporting the same component: each tag binds the declaring file its import reaches", async () => {
    const card = (text: string) => `export function Card() {\n  return <p>${text}</p>;\n}\n`;
    const project = await deriveProject([
      { path: "app/widgets/Card.tsx", source: card("widget") },
      { path: "app/widgets/index.ts", source: 'export { Card } from "./Card";\n' },
      { path: "app/other/Card.tsx", source: card("other") },
      {
        path: "app/Through.tsx",
        source:
          'import { Card } from "./widgets/index";\nexport function Through() { return <Card />; }\n',
      },
      {
        path: "app/Direct.tsx",
        source:
          'import { Card } from "./other/Card";\nexport function Direct() { return <Card />; }\n',
      },
    ]);
    expect(resolvedBindingsV1(project, "app/Through.tsx", "Card")).toEqual([
      "app/widgets/Card.tsx#Card",
    ]);
    expect(resolvedBindingsV1(project, "app/Direct.tsx", "Card")).toEqual([
      "app/other/Card.tsx#Card",
    ]);
    // The barrel declares nothing, so only the two declaring files hold a `Card` identity.
    expect(
      project.files
        .filter((file) => file.module.componentNodes.has("Card"))
        .map((file) => file.path)
        .sort(),
    ).toEqual(["app/other/Card.tsx", "app/widgets/Card.tsx"]);
  });

  test("a type and a value of one name in two files: a type import and a value import each bind their own file", async () => {
    const files = [
      { path: "app/types.ts", source: "export type Row = { id: string };\n" },
      { path: "app/values.ts", source: 'export const Row = "row";\n' },
    ];
    const typed = (specifier: string) => ({
      path: "app/typed.ts",
      source: `import type { Row } from "${specifier}";\nexport function idOf(row: Row): string { return row.id; }\n`,
    });
    const valued = (specifier: string) => ({
      path: "app/valued.ts",
      source: `import { Row } from "${specifier}";\nexport function tag(): string { return Row; }\n`,
    });
    const project = await deriveProject([...files, typed("./types"), valued("./values")]);
    expect(resolvedBindingsV1(project, "app/valued.ts", "Row")).toEqual(["app/values.ts#Row"]);
    // The type import binds no value: `Row` in `app/typed.ts` is not routed to `app/values.ts`.
    const importsOf = (path: string) =>
      project.files
        .find((file) => file.path === path)!
        .imports.map(({ imported, specifier }) => [imported, specifier]);
    expect(importsOf("app/typed.ts")).toEqual([]);
    expect(importsOf("app/valued.ts")).toEqual([["Row", "./values.ts"]]);
    // A value import resolves against the values of the file it names: `app/types.ts` exports
    // only the type, and the value another file exports under that name does not satisfy it.
    await expect(
      deriveProject([...files, typed("./types"), valued("./types")]),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT" });
  });

  test("deriveProject: export const [a, b] + import { a } resolves to the file the import names", async () => {
    const project = await deriveProject([
      { path: "app/dep.tsx", source: "export const [a, b] = [1, 2];\n" },
      // Sorts before `app/dep.tsx` and exports the same name; nothing imports it.
      { path: "app/aaa.tsx", source: "export const [a] = [9];\n" },
      {
        path: "app/main.tsx",
        source: 'import { a } from "./dep";\nfunction use() { return a; }\n',
      },
    ]);
    expect(resolvedBindingsV1(project, "app/main.tsx", "a")).toEqual(["app/dep.tsx#a"]);
  });

  test("deriveProject: two modules exporting const [x] are admitted and each import binds its own", async () => {
    const project = await deriveProject([
      { path: "app/a.tsx", source: "export const [x] = [1];\n" },
      { path: "app/b.tsx", source: "export const [x] = [2];\n" },
      { path: "app/fromA.tsx", source: 'import { x } from "./a";\nfunction use() { return x; }\n' },
      { path: "app/fromB.tsx", source: 'import { x } from "./b";\nfunction use() { return x; }\n' },
    ]);
    expect(resolvedBindingsV1(project, "app/fromA.tsx", "x")).toEqual(["app/a.tsx#x"]);
    expect(resolvedBindingsV1(project, "app/fromB.tsx", "x")).toEqual(["app/b.tsx#x"]);
  });
});
