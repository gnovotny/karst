/**
 * A module execution directive (`"use interpreter"`, `"use esm"`) selects
 * placement only inside the directive prologue: the leading string-literal
 * statements before any import. Import statements are NF nodes in authored
 * position, so a prologue directive prints ahead of them and an inert
 * string after them prints where it was written; normalization refuses a
 * directive string outside the prologue, which has no effect there.
 */
import ts from "@typescript/typescript6";
import { deepEqualNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { printModule, printModuleDeclaration } from "../src/print";
import { normalizeProjectModules } from "../src/project";
import { printProject } from "../src/print-project";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const PATH = "server/item.ts";

/** The module's prologue directive strings, as the daemon's execution-directive scan reads them. */
function prologue(source: string): string[] {
  const sf = ts.createSourceFile(PATH, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  for (const statement of sf.statements) {
    if (ts.isEmptyStatement(statement)) continue;
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    out.push(statement.expression.text);
  }
  return out;
}

const LIB = {
  path: "app/format.ts",
  source: "export function caption(text: string) {\n  return text.toUpperCase();\n}\n",
};

const BODY = 'export function label() {\n  return caption("a");\n}\n';
const IMPORT = 'import { caption } from "../app/format";\n';

async function printed(source: string) {
  const project = await normalizeProjectModules([LIB, { path: PATH, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const file = project.files.find((entry) => entry.path === PATH)!;
  return { file, text: printProject(project).find((entry) => entry.path === PATH)!.text };
}

async function expectRoundTrip(source: string, directives: readonly string[]): Promise<string> {
  const { file, text } = await printed(source);
  expect(prologue(text)).toEqual(directives);
  const again = await printed(text);
  expect(again.file.nf.id).toBe(file.nf.id);
  expect(deepEqualNode(again.file.nf, file.nf)).toBe(true);
  expect(again.text).toBe(text);
  return text;
}

describe("module execution directive print", () => {
  test.each(["use interpreter", "use esm"])(
    "a %s prologue directive stays ahead of the import block",
    async (directive) => {
      const text = await expectRoundTrip(`"${directive}";\n${IMPORT}${BODY}`, [directive]);
      expect(text).toBe(`"${directive}";\n${IMPORT}\n${BODY}`);
    },
  );

  test.each(["use strict-profile", "use relaxed"])(
    "a %s interpreter profile stays ahead of the import block",
    async (directive) => {
      const text = await expectRoundTrip(`"${directive}";\n${IMPORT}${BODY}`, [directive]);
      expect(text).toBe(`"${directive}";\n${IMPORT}\n${BODY}`);
    },
  );

  test("executor and interpreter profile directives share the leading prologue", async () => {
    const text = await expectRoundTrip(
      `"use interpreter";\n"use strict-profile";\n${IMPORT}${BODY}`,
      ["use interpreter", "use strict-profile"],
    );
    expect(text.startsWith(`"use interpreter";\n"use strict-profile";\n${IMPORT}`)).toBe(true);
  });

  test("a comment between the directive and the imports keeps its place", async () => {
    const source = `"use interpreter";\n// shared formatting\n${IMPORT}${BODY}`;
    const text = await expectRoundTrip(source, ["use interpreter"]);
    expect(text).toContain(`"use interpreter";\n// shared formatting\n${IMPORT}`);
  });

  test("a comment before the directive keeps its place", async () => {
    const text = await expectRoundTrip(`// item module\n"use esm";\n${IMPORT}${BODY}`, ["use esm"]);
    expect(text.startsWith(`// item module\n"use esm";\n${IMPORT}`)).toBe(true);
  });

  test("a directive after a module use server stays ahead of the imports", async () => {
    // The module "use server" prints first, as authored.
    const source =
      `"use server";\n"use interpreter";\n${IMPORT}` +
      'export async function save(): Promise<string> {\n  return caption("a");\n}\n';
    await expectRoundTrip(source, ["use server", "use interpreter"]);
  });

  test("a directive-only module prints its imports after the prologue", async () => {
    const text = await expectRoundTrip(
      `"use interpreter";\n${BODY.replace('caption("a")', '"a"')}`,
      ["use interpreter"],
    );
    expect(text.startsWith('"use interpreter";\nexport function label()')).toBe(true);
  });

  test("printModule keeps the prologue ahead of an entity marker import", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "server/tasks.ts",
          source:
            '"use interpreter";\nimport { collection } from "karst/db";\n' +
            'export const tasks = collection("tasks", {});\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const text = printModule(project.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(prologue(text)).toEqual(["use interpreter"]);
    expect(text.indexOf('"use interpreter"')).toBeLessThan(text.indexOf("import"));
  });

  test.each([
    ["after an import", `${IMPORT}"use interpreter";\n${BODY}`],
    ["after a declaration", `"use esm";\n${BODY}"use interpreter";\n`],
    ["as a template literal", `\`use interpreter\`;\n${IMPORT}${BODY}`],
    ["parenthesized", `("use esm");\n${IMPORT}${BODY}`],
    ["use client after an import", `${IMPORT}"use client";\n${BODY}`],
    ["use strict after an import", `${IMPORT}"use strict-profile";\n${BODY}`],
    ["use relaxed after an import", `${IMPORT}"use relaxed";\n${BODY}`],
  ])("refuses a directive string outside the prologue: %s", async (_name, source) => {
    const error = await normalizeProjectModules([LIB, { path: PATH, source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(NormalizeError);
    expect((error as NormalizeError).code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect((error as NormalizeError).message).toContain("directive prologue");
  });

  test("an inert string after an import prints in place and round-trips", async () => {
    const { file, text } = await printed(`${IMPORT}"hello";\n${BODY}`);
    expect(prologue(text)).toEqual([]);
    expect(text).toContain(`${IMPORT}\n"hello";\n`);
    await expectRoundTrip(text, []);
    const again = await printed(text);
    expect(again.file.nf.id).toBe(file.nf.id);
  });

  test.each([
    ["template", "`no subs`;\n"],
    ["template after a declaration", "const x = 3;\n`v=${x + 1}!`;\n"],
    ["parenthesized", '("hello");\n'],
  ])("admits an inert string statement: %s", async (_name, source) => {
    await expect(
      normalizeProjectModules([{ path: PATH, source }], { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
  });
});

describe("printModuleDeclaration under a module directive", () => {
  test("prints an exported server function as printModule prints it", async () => {
    const source =
      '"use server";\nexport async function load(id: string) {\n  return id;\n}\nfunction helper() {\n  return 1;\n}\n';
    const { files } = await normalizeProjectModules([{ path: PATH, source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const root = files[0]!.nf;
    const module = printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    for (const declaration of root.children) {
      const text = printModuleDeclaration(root, declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
      expect(module).toContain(text);
    }
    expect(printModuleDeclaration(root, root.children[0]!, SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      "export async function load(id: string) {\n  return id;\n}",
    );
  });
});
