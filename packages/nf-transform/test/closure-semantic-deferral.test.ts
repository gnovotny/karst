import { expect, test } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { normalizeProjectModules } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

test("declared relative imports survive one-file NF and resolve in the complete project", async () => {
  const main = `import { beforeSettlement } from "./tools";
export function read(value: number) {
  return beforeSettlement(value);
}
`;

  await expect(
    normalizeSource(main, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).resolves.toBeDefined();
  const project = await normalizeProjectModules(
    [
      {
        path: "app/tools.ts",
        source: "export function beforeSettlement(value: number) { return value; }\n",
      },
      { path: "app/main.ts", source: main },
    ],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const normalizedMain = project.files.find((file) => file.path === "app/main.ts")!;
  expect(normalizedMain.imports).toContainEqual({
    local: "beforeSettlement",
    imported: "beforeSettlement",
    specifier: "./tools.ts",
  });
});

test("a genuinely unresolved JSX reference retains KST_UNRESOLVED_IDENTIFIER and typed repair", async () => {
  const caught = await normalizeSource(
    `export function App(props: {}) {
  return <div>{NotAGlobal.stringify([])}</div>;
}
`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  ).then(
    () => undefined,
    (error: unknown) =>
      error as {
        readonly code?: string;
        readonly repair?: { readonly id?: string; readonly params?: Record<string, unknown> };
      },
  );

  expect(caught).toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
    repair: {
      id: "declare-element-reference",
      params: { name: "NotAGlobal" },
    },
  });
});

test("an arbitrary nested callable reference still refuses KST_UNRESOLVED_IDENTIFIER", async () => {
  await expect(
    normalizeSource(
      `export function App(props: {}) {
  function nested() { return NotAGlobal; }
  return <div>ok</div>;
}
`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
});

test("a lexical semantic-head shadow does not defer unresolved call arguments", async () => {
  await expect(
    normalizeSource(
      `export function App(props: {}) {
  function nested(entity: (value: unknown) => unknown) { return entity(NotAGlobal); }
  return <div>ok</div>;
}
`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
});

test("an exported project-callable root leaves unrelated authority to project analysis", async () => {
  await expect(
    normalizeSource("export function unrelated() { return flag(); }\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).resolves.toBeDefined();
  await expect(
    normalizeSource("function unrelated() { return flag(); }\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
  });
});
