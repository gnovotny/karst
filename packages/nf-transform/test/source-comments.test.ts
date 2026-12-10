import { describe, expect, test, vi } from "vitest";
import ts from "@typescript/typescript6";
import {
  assemblyMarkerBodyV1,
  assemblyRecordOfModuleV1,
  assemblyRecordSealV1,
  deepEqualNode,
  instanceMarkerBodyV1,
  instanceMetadataV1,
  moduleCodeStatementsV1,
  moduleStatements,
  type AssemblyRecordV1,
} from "@karst/nf-core";
import {
  authenticatedSourceCommentsOf,
  authenticatedAuthoredSourceTextOf,
  normalizeProjectModules,
  normalizationSidecarOfV1,
} from "../src/project";
import { printProject as printProjectImpl } from "../src/print-project";
import { printModule } from "../src/print";
import { instanceMarker, instanceRecordFixture } from "./support/assembly-record";
import { FIXTURE_CATALOG_RECORDS, registerFixtureRecord } from "./support/catalog-records";
import oldPrintBytes from "./fixtures/source-comment-print-bytes.json";
import s04PrintBytes from "./fixtures/source-comment-print-bytes-s04.json";
import n01bPrintBytes from "./fixtures/source-comment-print-bytes-n01b.json";
import n01cPrintBytes from "./fixtures/source-comment-print-bytes-n01c.json";

/**
 * The bytes a source prints as. `oldPrintBytes` was captured before direct comment emission replaced
 * the insertion pass; `s04PrintBytes` replaces the rows whose type comments print through type
 * nodes (`x: number /* t *\/)`, single-line object types) instead of type-text atom offsets;
 * `n01bPrintBytes` replaces the rows whose `const` arrow now prints back as an arrow, with
 * every comment where the earlier `function` print placed it; `n01cPrintBytes` replaces the rows
 * whose import statements now print in place as NF nodes, followed by one empty line.
 */
function expectedPrint(
  filePath: string,
  source: string | null,
): { readonly text: string } | undefined {
  const at = (row: { readonly path: string; readonly source: string }) =>
    row.path === filePath && row.source === source;
  return (
    n01cPrintBytes.find(at) ??
    n01bPrintBytes.find(at) ??
    s04PrintBytes.find(at) ??
    oldPrintBytes.find(at)
  );
}

function printProject(...args: Parameters<typeof printProjectImpl>) {
  const printed = printProjectImpl(...args);
  for (const file of args[0].files) {
    const source = authenticatedAuthoredSourceTextOf(file);
    const expected = expectedPrint(file.path, source);
    if (expected !== undefined)
      expect(printed.find((row) => row.path === file.path)!.text).toBe(expected.text);
  }
  return printed;
}

import { issuePrintedNormFileV1 } from "../src/nf-operations/printed-source";
import { PrintedCommentsV1 } from "../src/print-comments";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";

vi.mock("@typescript/typescript6", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof ts }>();
  return {
    default: {
      ...actual.default,
      createSourceFile: vi.fn(actual.default.createSourceFile),
      createScanner: vi.fn(actual.default.createScanner),
    },
  };
});

const path = "app/main.tsx";

async function normalize(source: string) {
  return normalizeProjectModules([{ path, source }], { catalogRecords: FIXTURE_CATALOG_RECORDS });
}

function associations(file: Awaited<ReturnType<typeof normalize>>["files"][number]) {
  return authenticatedSourceCommentsOf(file)!.rows.map((row) => ({
    text: row.text,
    placement: row.placement,
    association: row.association,
    ownerOccurrencePath: row.ownerOccurrencePath,
  }));
}

describe("source-bound comments", () => {
  test("lifted instance markers are metadata while ordinary JSDoc remains a comment", async () => {
    const source = `/** ordinary docs */\n${instanceMarker(instanceRecordFixture("i:comments"))}\nexport const value = 1;\n`;
    const project = await normalize(source);
    expect(associations(project.files[0]!).map((row) => row.text)).toEqual([
      "/** ordinary docs */",
    ]);
    const printed = printProject(project)[0]!.text;
    expect(printed.match(/@template-instance/g)).toHaveLength(1);
    const again = await normalize(printed);
    expect(deepEqualNode(project.files[0]!.nf, again.files[0]!.nf)).toBe(true);
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test.each([
    "/** @template-instance-member i:valid c:child -1 */\nconst value = 1;",
    '/** @template-instance-member i:valid c:child 0 */\nimport "./setup";',
    "function f() { /** @template-instance-member i:valid c:child 0 */ const value = 1; }",
    "/** @template-instance-member i:valid c:child 0 */\nconst first = 1, second = 2;",
    "/** @template-instance-member i:valid c:child 0 */",
  ])("refuses a malformed or unowned marker: %s", async (source) => {
    await expect(normalize(source)).rejects.toMatchObject({
      code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
    });
  });

  test("a JSDoc whose instance tag starts a later line refuses instead of staying an ordinary comment", async () => {
    const marker = instanceMarkerBodyV1(
      "i:tasks",
      registerFixtureRecord(instanceRecordFixture("i:tasks")),
    );
    for (const comment of [
      `/** Lists tasks.\n * ${marker} */`,
      `/**\n * Owner: team.\n @template-instance-member i:tasks c:child 0 */`,
    ]) {
      for (const source of [
        `${comment}\nexport const value = 1;\n`,
        `export function f() {\n  ${comment}\n  return 1;\n}\n`,
      ]) {
        await expect(normalize(source), source).rejects.toMatchObject({
          code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
          repair: { id: "fix-instance-marker" },
          message: expect.stringContaining("must be the comment's first token"),
        });
      }
    }
    // The tag as the block's first token, on its own line, is the marker.
    const lifted = await normalize(`/**\n * ${marker}\n */\nexport const value = 1;\n`);
    expect(instanceMetadataV1(moduleCodeStatementsV1(lifted.files[0]!.nf)[0]!)?.kind).toBe(
      "Instance",
    );
    // Prose that names the tag without starting a line with it stays an ordinary comment.
    const prose = await normalize(
      `/** A template-instance marker lists tasks; see @template-instance.\n * template-instance roots own members. */\nexport const value = 1;\n`,
    );
    expect(associations(prose.files[0]!)).toHaveLength(1);
  });

  describe("module-owned assembly record", () => {
    const fields = {
      id: "a:comments",
      blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
      params: { collection: "issues", note: "ends */ safely" },
      parts: {
        main: {
          state: "present",
          instance: "i:comments",
          placement: { kind: "route", path: "/issues" },
        },
        collection: { state: "borrowed" },
      },
      borrowed: { collection: "issues" },
    } as const;
    const record = { ...fields, seal: assemblyRecordSealV1(fields) };
    const assembly = (value: { readonly id: string; readonly [key: string]: unknown } = record) =>
      `/** ${assemblyMarkerBodyV1(value.id, registerFixtureRecord(value as unknown as AssemblyRecordV1))} */`;
    const instance = instanceMarker(instanceRecordFixture("i:comments"));
    const body = "export function IssuesList() { return 1; }";

    test("a module of only its record is valid and prints just the record", async () => {
      const project = await normalize(`${assembly()}\n`);
      const file = project.files[0]!;
      expect(assemblyRecordOfModuleV1(file.nf)).toEqual(record);
      expect(moduleStatements(file.nf).map((node) => node.kind)).toEqual(["Assembly"]);
      expect(associations(file)).toEqual([]);
      const printed = printProject(project)[0]!.text;
      expect(printed).toBe(`${assembly()}\n`);
      const again = await normalize(printed);
      expect(again.files[0]!.nf.id).toBe(file.nf.id);
      expect(printProject(again)[0]!.text).toBe(printed);
      // The derived module marker that other tools add parses to the same module.
      expect((await normalize(`${printed}export {};\n`)).files[0]!.nf.id).toBe(file.nf.id);
    });

    test("the tag gives the record to the module; the declaration below keeps its marker and comments", async () => {
      const project = await normalize(`/** docs */\n${assembly()}\n${instance}\n${body} // tail\n`);
      const file = project.files[0]!;
      expect(assemblyRecordOfModuleV1(file.nf)).toEqual(record);
      const [declaration] = moduleCodeStatementsV1(file.nf);
      expect(instanceMetadataV1(declaration!)?.kind).toBe("Instance");
      expect(moduleStatements(file.nf).map((node) => node.kind)).toEqual([
        "ComponentDecl",
        "Assembly",
      ]);
      // The record comment is consumed; the others stay the declaration's own comments.
      expect(associations(file)).toEqual([
        {
          text: "/** docs */",
          placement: "leading",
          association: "direct",
          ownerOccurrencePath: "root.0",
        },
        {
          text: "// tail",
          placement: "trailing",
          association: "direct",
          ownerOccurrencePath: "root.0.2",
        },
      ]);
      // The same owners as without the record.
      expect(associations(file)).toEqual(
        associations((await normalize(`/** docs */\n${instance}\n${body} // tail\n`)).files[0]!),
      );
      const printed = printProject(project)[0]!.text;
      expect(printed.match(/@assembly/gu)).toHaveLength(1);
      expect(printed.startsWith("/** @assembly a:comments r:")).toBe(true);
      expect(printed.indexOf("@assembly")).toBeLessThan(printed.indexOf("/** docs */"));
      expect(printed.indexOf("/** docs */")).toBeLessThan(printed.indexOf("@template-instance"));
      expect(printed).toContain("} // tail\n");
      const again = await normalize(printed);
      expect(deepEqualNode(file.nf, again.files[0]!.nf)).toBe(true);
      expect(printProject(again)[0]!.text).toBe(printed);
    });

    test.each([
      ["above an import", (mark: string) => `${mark}\nimport "./setup";\n${body}\n`],
      [
        "between declarations",
        (mark: string) => `import "./setup";\nexport const first = 1;\n${mark}\n${body}\n`,
      ],
      ["at the end of the module", (mark: string) => `import "./setup";\n${body}\n${mark}\n`],
      ["on a declaration's line", (mark: string) => `import "./setup";\n${body} ${mark}\n`],
      [
        "above the server directive",
        (mark: string) => `${mark}\n"use server";\nexport async function load() { return 1; }\n`,
      ],
      [
        "below the server directive",
        (mark: string) => `"use server";\n${mark}\nexport async function load() { return 1; }\n`,
      ],
    ])("a record %s is the module's and prints at its top", async (_label, source) => {
      const options = { admitsVehicleSpecifier: () => true };
      const files = (text: string) => [
        { path: "app/setup.ts", source: "export {};\n" },
        { path, source: text },
      ];
      const project = await normalizeProjectModules(files(source(assembly())), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...options,
      });
      const file = project.files.find((row) => row.path === path)!;
      const bare = (
        await normalizeProjectModules(files(source("")), {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          ...options,
        })
      ).files.find((row) => row.path === path)!;
      expect(assemblyRecordOfModuleV1(file.nf)).toEqual(record);
      // Every other statement keeps its place and identity, as in the module without the record.
      expect(moduleCodeStatementsV1(file.nf).map((node) => node.id)).toEqual(
        moduleStatements(bare.nf).map((node) => node.id),
      );
      expect(moduleStatements(file.nf).at(-1)!.kind).toBe("Assembly");
      const printed = printProject(project).find((row) => row.path === path)!.text;
      expect(printed.startsWith("/** @assembly a:comments r:")).toBe(true);
      const again = await normalizeProjectModules(files(printed), {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...options,
      });
      expect(again.files.find((row) => row.path === path)!.nf.id).toBe(file.nf.id);
    });

    test.each([
      ["malformed", "/** @assembly */\n"],
      ["malformed", `${assembly({ ...record, id: "i:comments" })}\n`],
      [
        "malformed",
        `${assembly({ ...record, parts: { main: { state: "present" } }, borrowed: {} })}\n`,
      ],
      ["malformed", `${assembly({ ...record, group: "g:comments" })}\n`],
      ["duplicate", `${assembly()}\n${body}\n${assembly()}\n`],
      ["duplicate", `${assembly()}\n${assembly({ ...record, id: "a:other" })}\n`],
      [
        "duplicate",
        `${assembly()}\nexport function f() {\n  ${assembly({ ...record, id: "a:other" })}\n  return 1;\n}\n`,
      ],
    ])("refuses a %s record with a typed repair: %s", async (reason, source) => {
      await expect(normalize(source)).rejects.toMatchObject({
        code: "KST_ASSEMBLY_RECORD_INVALID",
        fault: "user",
        // A duplicate names the second record.
        repair: {
          id: "fix-assembly-record",
          params: {
            reason,
            end: expect.any(Number),
            start:
              reason === "duplicate"
                ? source.lastIndexOf("/** @assembly")
                : source.indexOf("/** @assembly"),
          },
        },
      });
    });

    test.each([
      [
        "in a function body",
        (mark: string) => `export function f() {\n  ${mark}\n  return 1;\n}\n`,
      ],
      ["in an expression", (mark: string) => `export const value = [${mark} 1];\n`],
      [
        "in a JSX child",
        (mark: string) => `export function View() { return <div>{${mark}}</div>; }\n`,
      ],
      [
        "in an interface",
        (mark: string) => `export interface Shape {\n  ${mark}\n  name: string;\n}\n`,
      ],
      [
        "in a declaration with its marker",
        (mark: string) =>
          `${instance}\nexport function IssuesList() {\n  ${mark}\n  return 1;\n}\n`,
      ],
    ])("a record nested %s is the module's and prints at its top", async (_label, source) => {
      const project = await normalize(source(assembly()));
      const file = project.files[0]!;
      const bare = (await normalize(source(""))).files[0]!;
      expect(assemblyRecordOfModuleV1(file.nf)).toEqual(record);
      // The code is the module's code without the record: the same statements and identities.
      expect(moduleCodeStatementsV1(file.nf).map((node) => node.id)).toEqual(
        moduleStatements(bare.nf).map((node) => node.id),
      );
      expect(moduleStatements(file.nf).at(-1)!.kind).toBe("Assembly");
      expect(associations(file)).toEqual(associations(bare));
      const printed = printProject(project)[0]!.text;
      expect(printed.startsWith("/** @assembly a:comments r:")).toBe(true);
      expect(printed.match(/@assembly/gu)).toHaveLength(1);
      const again = await normalize(printed);
      expect(deepEqualNode(file.nf, again.files[0]!.nf)).toBe(true);
      expect(printProject(again)[0]!.text).toBe(printed);
    });

    test("a record or marker between a declaration and its comments does not part them", async () => {
      const direct = (text: string, placement: string, ownerOccurrencePath = "root.0") => ({
        text,
        placement,
        association: "direct",
        ownerOccurrencePath,
      });
      const typed = 'export const count: number = "one";';
      for (const [source, expected] of [
        [
          `// @ts-expect-error\n${assembly()}\n${typed}\n`,
          [direct("// @ts-expect-error", "directive")],
        ],
        [
          `// @ts-expect-error\n${instance}\n${typed}\n`,
          [direct("// @ts-expect-error", "directive")],
        ],
        // A comment after a function's `}` trails its body, with or without the record.
        [`${body} ${assembly()} // tail\n`, [direct("// tail", "trailing", "root.0.2")]],
        [`${typed} ${assembly()} // tail\n`, [direct("// tail", "trailing")]],
        [`/** docs */\n${instance}\n${assembly()}\n${body}\n`, [direct("/** docs */", "leading")]],
        [
          `// one\n${assembly()}\n// two\n${body}\n`,
          [direct("// one", "leading"), direct("// two", "leading")],
        ],
      ] as const) {
        const project = await normalize(source);
        expect(associations(project.files[0]!), source).toEqual(expected);
        // The print keeps the attachment: the printed text normalizes to the same table owners.
        const printed = printProject(project)[0]!.text;
        const again = await normalize(printed);
        expect(associations(again.files[0]!), printed).toEqual(expected);
        expect(printProject(again)[0]!.text).toBe(printed);
      }
      // An authored empty line still parts a comment from the declaration below the record.
      const apart = await normalize(`/** note */\n\n${assembly()}\n${body}\n`);
      expect(associations(apart.files[0]!)).toMatchObject([
        { placement: "scoped", association: "scoped", ownerOccurrencePath: "root" },
      ]);
    });

    test("a header directive beside a record or marker reaches its printed place on the first print", async () => {
      const directive = "// @ts-nocheck";
      for (const mark of [assembly(), instance]) {
        for (const source of [
          `${directive}\n${mark}\n${body}\n`,
          `${mark}\n${directive}\n${body}\n`,
          `${directive}\n\n${mark}\n\n${body}\n`,
          `${directive}\n// note\n${mark}\n${body}\n`,
        ]) {
          const project = await normalize(source);
          const printed = printProject(project)[0]!.text;
          expect(printed.startsWith(`${directive}\n`), source).toBe(true);
          // The pragma leads the file, and the printed text prints as itself.
          const again = await normalize(printed);
          expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
          expect(printProject(again)[0]!.text, source).toBe(printed);
        }
      }
      // Without a marker a header directive apart from the code stays where it printed before.
      const apart = await normalize(`${directive}\n\n${body}\n`);
      expect(associations(apart.files[0]!)).toMatchObject([{ placement: "scoped" }]);
      expect(authenticatedSourceCommentsOf(apart.files[0]!)!.rows[0]!.printHeader).toBeUndefined();
    });

    test("a record does not change its module's tier or directive prologue", async () => {
      // A file of server functions stays server-tier: selecting browser CSS still refuses.
      const server =
        'import "./theme.css";\nexport function freshId() { "use server"; return 1; }\n';
      for (const source of [server, `${assembly()}\n${server}`, `${server}${assembly()}\n`]) {
        await expect(normalize(source)).rejects.toMatchObject({
          code: "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
        });
      }
      // Directives stay the leading statements, above which the record prints.
      const directed = await normalize(
        `"use interpreter";\n"use strict-profile";\n${assembly()}\n${body}\n`,
      );
      expect(moduleStatements(directed.files[0]!.nf).map((node) => node.kind)).toEqual([
        "ExprStmt",
        "ExprStmt",
        "ComponentDecl",
        "Assembly",
      ]);
      const printed = printProject(directed)[0]!.text;
      expect(printed).toMatch(
        /^\/\*\* @assembly a:comments r:[0-9a-f]{32} \*\/\n\n"use interpreter";\n"use strict-profile";\n/u,
      );
      expect((await normalize(printed)).files[0]!.nf.id).toBe(directed.files[0]!.nf.id);
    });

    test("only a JSDoc comment that starts with the tag is a record", async () => {
      const source = `// @assembly is a tag\n/* @assembly a:comments r:${"0".repeat(32)} */\n/** Mentions @assembly in prose. */\n/** @Assembly a:comments r:${"0".repeat(32)} */\nexport const text = "/** @assembly a:comments r:${"0".repeat(32)} */";\n`;
      const file = (await normalize(source)).files[0]!;
      expect(assemblyRecordOfModuleV1(file.nf)).toBeUndefined();
      expect(associations(file)).toHaveLength(4);
    });

    test("a JSDoc whose tag starts a later line refuses instead of staying an ordinary comment", async () => {
      const marker = assemblyMarkerBodyV1(record.id, registerFixtureRecord(record));
      for (const comment of [
        `/** The issues assembly.\n * ${marker}\n */`,
        `/**\n * Owner: team.\n ${marker} */`,
      ]) {
        for (const source of [
          `${comment}\n${body}\n`,
          `export function f() {\n  ${comment}\n  return 1;\n}\n`,
        ]) {
          await expect(normalize(source), source).rejects.toMatchObject({
            code: "KST_ASSEMBLY_RECORD_INVALID",
            repair: {
              id: "fix-assembly-record",
              params: {
                reason: "malformed",
                start: source.indexOf("/**"),
                end: source.indexOf("*/", source.indexOf("@assembly")) + 2,
              },
            },
          });
        }
      }
      // The tag as the block's first token, on its own line, is the record.
      const lifted = await normalize(`/**\n * ${marker}\n */\n${body}\n`);
      expect(assemblyRecordOfModuleV1(lifted.files[0]!.nf)).toEqual(record);
    });
  });

  test("checks comment consumption even without an onComments callback", async () => {
    const source = "// note\nconst value = 1;";
    const file = (await normalize(source)).files[0]!;
    const table = authenticatedSourceCommentsOf(file)!;
    const rows = table.rows.map((row) => ({ ...row, ownerOccurrencePath: "root.999" }));
    expect(() =>
      printModule(file.nf, {
        specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
        comments: { source, table: { ...table, rows } },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
        repair: expect.objectContaining({ id: "edit-comment-placement" }),
      }),
    );
  });

  test.each(["return", "throw", "yield"])(
    "refuses leading operand line breaks after %s",
    async (keyword) => {
      for (const comment of ["// why\n", "/* why */", "/* why\n */", "/* why\r\n */"]) {
        const source = `export function${keyword === "yield" ? "*" : ""} f() { ${keyword} (${comment} Math.random()); }`;
        const project = await normalize(source);
        expect(() => printProject(project)).toThrowError(
          expect.objectContaining({
            code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
            repair: expect.objectContaining({
              id: "edit-comment-placement",
              params: expect.objectContaining({ start: source.indexOf(comment) }),
            }),
          }),
        );
      }
    },
  );

  test.each(["++", "--"])(
    "refuses a trailing operand line break before postfix %s",
    async (operator) => {
      for (const comment of ["// why\n", "/* why\n */", "/* why\r\n */"]) {
        const source = `export function f() { let x = 1; (x ${comment})${operator}; }`;
        const project = await normalize(source);
        expect(() => printProject(project)).toThrowError(
          expect.objectContaining({
            code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
            repair: expect.objectContaining({ id: "edit-comment-placement" }),
          }),
        );
      }
      const project = await normalize(
        `export function f() { let x = 1; (x /* why */)${operator}; }`,
      );
      const printed = printProject(project)[0]!.text;
      expect(printed).toContain(`x /* why */${operator}`);
      expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    },
  );

  test.each(["as number", "!"])(
    "refuses a trailing operand line break before %s",
    async (suffix) => {
      for (const comment of ["// why\n", "/* why\n */", "/* why\r\n */"]) {
        const source = `export function f(a: number) { return (a ${comment}) ${suffix}; }`;
        const project = await normalize(source);
        expect(() => printProject(project)).toThrowError(
          expect.objectContaining({
            code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
            repair: expect.objectContaining({
              id: "edit-comment-placement",
              params: expect.objectContaining({ start: source.indexOf(comment) }),
            }),
          }),
        );
      }
    },
  );

  test.each([
    ["as number", "a /* why */ as number"],
    ["!", "a /* why */!"],
  ])("preserves a safe block comment before %s", async (suffix, expected) => {
    const project = await normalize(
      `export function f(a: number) { return (a /* why */) ${suffix}; }`,
    );
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain(expected);
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  test("a literal's inline comment leaves one space before as", async () => {
    const project = await normalize("export const v = 1 /* x */ as number;");
    const printed = printProject(project)[0]!.text;
    expect(printed).toBe("export const v = 1 /* x */ as number;\n");
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  test.each(["as number", "!"])(
    "preserves internal operand line breaks before %s",
    async (suffix) => {
      for (const comment of ["// why\n", "/* why\n */"]) {
        const project = await normalize(
          `export function f(a: number) { return Math.max(${comment}a, 1) ${suffix}; }`,
        );
        const printed = printProject(project)[0]!.text;
        expect(printed).toContain(comment.trimEnd());
        expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      }
    },
  );

  test.each(["return", "throw", "yield"])(
    "restricted %s positions either retain NF or refuse comment placement",
    async (keyword) => {
      for (const comment of ["/* why */", "/* why\n */", "// why\n"]) {
        for (const expression of [
          `(${comment} Math.random())`,
          `(Math.random() ${comment})`,
          `Math.${comment}random()`,
          `Math.random(${comment}1)`,
          `Math.random() ${comment}`,
        ]) {
          const project = await normalize(
            `export function${keyword === "yield" ? "*" : ""} f() { ${keyword} ${expression}; }`,
          );
          let printed: string;
          try {
            printed = printProject(project)[0]!.text;
          } catch (error) {
            expect(error).toMatchObject({
              code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
              repair: { id: "edit-comment-placement" },
            });
            continue;
          }
          expect(printed).toContain(comment.trimEnd());
          expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
        }
      }
    },
  );

  test.each(["break", "continue"])(
    "labelled %s remains outside the supported grammar",
    async (keyword) => {
      await expect(
        normalize(`export function f() { while(true) { ${keyword} /* why */ outer; } }`),
      ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
      // A line break ends the statement: `outer` is then a read, which the module declares.
      for (const comment of ["/* why\n */", "// why\n"]) {
        const project = await normalize(
          `const outer = 1;\nexport function f() { while(true) { ${keyword} ${comment} outer; } }`,
        );
        const printed = printProject(project)[0]!.text;
        expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      }
    },
  );

  test.each([
    "export const g = { f: async /* why */ (x:number) => x };",
    "export const g = { f: (x:number) /* why */ => x };",
    "export const g = { f: (x:number) => /* why */ x };",
    "export const g = { f: async (/* why */ x:number) => x };",
    "export const g = { f: (x:number): number /* why */ => x };",
    "export const g = { f: (x:number) /* why */ : number => x };",
    "export const g = { f: (x:number): /* why */ number => x };",
    "export const g = { f: (x:number): { a: number /* why */ | null } => ({a:x}) };",
  ])("arrow header comments retain NF or refuse: %s", async (source) => {
    for (const comment of ["/* why */", "/* why\n */", "// why\n"]) {
      let project: Awaited<ReturnType<typeof normalize>>;
      try {
        project = await normalize(source.replace("/* why */", comment));
      } catch (error) {
        expect(error).toMatchObject({ code: "KST_PARSE_ERROR" });
        continue;
      }
      let printed: string;
      try {
        printed = printProject(project)[0]!.text;
      } catch (error) {
        expect(error).toMatchObject({
          code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
          repair: { id: "edit-comment-placement" },
        });
        continue;
      }
      expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    }
  });

  test.each(
    oldPrintBytes.filter(
      (row) => row.source.startsWith("export const g =") && /\/\* t|\/\/ t/.test(row.source),
    ),
  )("retains legacy callable comment bytes: $source", async ({ source }) => {
    const text = expectedPrint(path, source)!.text;
    const project = await normalize(source);
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printProject(project)[0]!.text;
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    expect(printed).toBe(text);
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  test("a comment in a repeated heritage union member attaches to its own type node", async () => {
    const project = await normalize("export interface T extends Foo<A | /* t */ B | A | B> {}");
    expect(authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]).toMatchObject({
      ownerKind: "TypeRef",
      placement: "leading",
      printSupport: "supported",
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toBe("export interface T extends Foo<A | /* t */ B | A | B> {}\n");
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("refuses duplicate rows and comments without a printer anchor", async () => {
    const source = "// note\nconst value = 1;";
    const table = authenticatedSourceCommentsOf((await normalize(source)).files[0]!)!;
    expect(
      () => new PrintedCommentsV1({ ...table, rows: [table.rows[0]!, table.rows[0]!] }, source),
    ).toThrowError(expect.objectContaining({ code: "KST_COMMENT_PLACEMENT_UNSUPPORTED" }));
    const comments = new PrintedCommentsV1(table, source);
    expect(() => comments.finish()).toThrowError(
      expect.objectContaining({ code: "KST_COMMENT_PLACEMENT_UNSUPPORTED" }),
    );
  });

  test("structured interface spans match cold normalization, including leading type comments", async () => {
    const source =
      "// declaration\nexport interface Row extends Base</* argument */ string> {\n id: string; // identifier\n label: /* member type */ string;\n}";
    const project = await normalize(source);
    let issued: (typeof project.files)[number] | undefined;
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printProject(project, undefined, (file, text, spans, metadata) => {
      issued = issuePrintedNormFileV1(file, text, spans, metadata.names, metadata.comments);
    });
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    const cold = await normalize(printed[0]!.text);
    expect(normalizationSidecarOfV1(issued!)).toEqual(normalizationSidecarOfV1(cold.files[0]!));
  });

  test("retains exact ordered tokens and distinct equal-code owners", async () => {
    const source = [
      "// first",
      "const a = 1; // after a",
      "// second",
      "const b = 1; /* after b */",
      "",
    ].join("\n");
    const project = await normalize(source);
    const file = project.files[0]!;
    const table = authenticatedSourceCommentsOf(file)!;
    expect(Object.isFrozen(table)).toBe(true);
    expect(Object.isFrozen(table.rows)).toBe(true);
    expect(table.rows.map((row) => [row.text, row.placement, row.ownerOccurrencePath])).toEqual([
      ["// first", "leading", "root.0"],
      ["// after a", "trailing", "root.0"],
      ["// second", "leading", "root.1"],
      ["/* after b */", "trailing", "root.1"],
    ]);
    const printed = printProject(project)[0]!.text;
    const again = await normalize(printed);
    expect(deepEqualNode(again.files[0]!.nf, file.nf)).toBe(true);
    expect(printProject(again)[0]!.text).toBe(printed);
    expect(associations(again.files[0]!)).toEqual(associations(file));
    expect(authenticatedSourceCommentsOf(again.files[0]!)!.rows.map((row) => row.text)).toEqual(
      table.rows.map((row) => row.text),
    );
  });

  test("prints comments without parsing or scanning output and issues exact final position tables", async () => {
    const source = [
      "// imported value",
      'import { value } from "./value"; // import tail',
      "// app note",
      "export function App() {",
      "  const count = value /* count note */ + 1;",
      "  return <div>{/* view note */}<span>{count}</span></div>;",
      "}",
      "",
    ].join("\n");
    const files = [
      { path, source },
      { path: "app/value.tsx", source: "export const value = 1;" },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const issued = new Map<string, (typeof project.files)[number]>();
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printProject(project, undefined, (file, text, spans, metadata) => {
      issued.set(
        file.path,
        issuePrintedNormFileV1(file, text, spans, metadata.names, metadata.comments),
      );
    });
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    const cold = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const ordered = (file: (typeof project.files)[number]) => {
      const table = normalizationSidecarOfV1(file);
      if (table === undefined) throw new Error("printed file lacks its normalization sidecar");
      const sort = <T>(rows: readonly T[] | undefined) =>
        rows === undefined
          ? undefined
          : [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      return {
        ...table,
        inlineServerFunctionOffsets: sort(table.inlineServerFunctionOffsets),
      };
    };
    for (const file of cold.files) expect(ordered(issued.get(file.path)!)).toEqual(ordered(file));
  });

  test.each([
    "export interface T extends Foo</* note */ Bar> { x: string; }",
    "export function f() { return Math.random(/* empty */); }",
    "export function f(/* first */x:number) { return x; }",
    "export function f(): /* type */ number { return 1; }",
    "export const f = (x:number) /* colon */ : number => x;",
    "export const x=1; export const a=x /* question */ ? 1 /* colon */ : 2;",
    "export const a = [1,2][0 /* index */];",
    "export const a = { [1 /* computed */]:2 };",
    "export const a /* colon */ : number = 1;",
    "export const a = [1 /* comma */, 2];",
    "export function f() { return Math.max(1 /* comma */, 2); }",
    "export const a = { x /* colon */: 1 };",
    "export function f(x: number | /* type */ null) { return x; }",
    "export function f(x: number) { return - /* unary */ x; }",
    "export const o = {a:1}; export const n=o /* dot */ .a;",
    "export const a = { /* inside */ x:1 };",
  ])("preserves prior printed bytes at authored punctuation: %s", async (source) => {
    const project = await normalize(source);
    const expected = expectedPrint(path, source);
    expect(expected).toBeDefined();
    const printed = printProject(project)[0]!.text;
    expect(printed).toBe(expected!.text);
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  // A comment after a declared type trails its type node, not a type-text anchor.
  test.each([
    ["type T = number /* note */;", "TypeKeyword"],
    ["type T = Foo<Bar> /* note */;", "TypeRef"],
    ["interface T extends Foo<Bar> /* note */ { x: string; }", "TypeRef"],
    ["interface T extends Foo<Bar>, Baz<Qux> /* note */ { x: string; }", "TypeRef"],
  ])("preserves prior bytes at type declaration boundaries: %s", async (source, ownerKind) => {
    const project = await normalize(source);
    expect(authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]).toMatchObject({
      ownerKind,
      placement: "trailing",
      printSupport: "supported",
    });
    const expected = expectedPrint(path, source);
    expect(expected).toBeDefined();
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printProject(project)[0]!.text;
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    expect(printed).toBe(expected!.text);
    const again = await normalize(printed);
    expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test.each([
    "export // c\nconst x = 1;",
    "export const // c\nx = 1;",
    "export const x // c\n= 1;",
    "export // c\nlet x: number = 1;",
    "export let // c\nx: number = 1;",
    "export let x: number // c\n= 1;",
    "export // c\nfunction f(x: number): number { return x; }",
    "export function // c\nf(x: number): number { return x; }",
    "export // c\ntype T = number;",
    "export type T // c\n= number;",
    "export // c\ninterface T { x: number; }",
    "export interface T // c\n{ x: number; }",
  ])("preserves prior bytes at declaration punctuation: %s", async (source) => {
    const project = await normalize(source);
    const expected = expectedPrint(path, source);
    expect(expected).toBeDefined();
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printProject(project)[0]!.text;
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    expect(printed).toBe(expected!.text);
    const again = await normalize(printed);
    expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test.each([
    ["export default /* c */ function f() { return 1; }", "export-end"],
    ["export async /* c */ function f() { return 1; }", "async-end"],
    ["export function /* c */ *f() { yield 1; }", "function-end"],
    ["export function* /* c */ f() { yield 1; }", "declaration-name"],
    ["export function f /* c */ (x: number): number { return x; }", "parameters-open"],
  ])("preserves prior bytes at function prefix boundaries: %s", async (source, event) => {
    const project = await normalize(source);
    expect(authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]).toMatchObject({
      printAnchorOccurrencePath: "root.0",
      printInlineAnchor: event,
      printSupport: "supported",
    });
    const expected = expectedPrint(path, source);
    expect(expected).toBeDefined();
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printProject(project)[0]!.text;
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    expect(printed).toBe(expected!.text);
    const again = await normalize(printed);
    expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test("a file copy without its normalization authority refuses to print", async () => {
    const project = await normalize("// note\nconst a = 1;\n");
    const file = project.files[0]!;
    expect(() => printProject({ ...project, files: [{ ...file }] })).toThrowError(
      expect.objectContaining({ code: "KST_COMMENT_PLACEMENT_UNSUPPORTED" }),
    );
  });

  test("inline expression comment stays between its adjacent tokens", async () => {
    const project = await normalize("const a = 1 /* note */ + 2;\n");
    expect(authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]).toMatchObject({
      text: "/* note */",
      placement: "inline",
      printSupport: "supported",
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain("1 /* note */ + 2");
    expect((await normalize(printed)).files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations((await normalize(printed)).files[0]!)).toEqual(
      associations(project.files[0]!),
    );
  });

  // #1085: an index or call segment's span starts at the chain start, so a comment before a
  // parenthesized base anchors to that segment; it prints before the base, not after it. A member
  // segment's span is its name, so a comment before the name prints after the `?.` or `.`.
  test.each([
    ["const y = /* c */ (x?.a)?.[0];", "const y = /* c */ (x?.a)?.[0];"],
    ["const y = /* c */ (x.a)?.[0];", "const y = /* c */ (x.a)?.[0];"],
    ["const y = /* c */ (f())?.[0];", "const y = /* c */ (f())?.[0];"],
    [
      "const y = /* c1 */ /* c2 */ (x?.a)?.[0]?.[1]!;",
      "const y = /* c1 */ /* c2 */ (x?.a)?.[0]?.[1]!;",
    ],
    ["const y = f(/* c */ (x?.a)?.[0]);", "const y = f( /* c */ (x?.a)?.[0]);"],
    ["const y = // c\n  (x?.a)?.[0];", "const y = // c\n(x?.a)?.[0];"],
    // A comment that leads a call segment ends its line, as one that leads any expression does.
    ["const y = /* c */ (x?.a)?.();", "const y = /* c */\n(x?.a)?.();"],
    ["const y = /* c */ (f())?.();", "const y = /* c */\n(f())?.();"],
    ["const y = x?./* c */ a;", "const y = x?. /* c */ a;"],
    ["const y = (x?.a)?.b./* c */ d;", "const y = (x?.a)?.b. /* c */ d;"],
    ["const y = x?.a?.// c\n  b;", "const y = x?.a?. // c\nb;"],
  ])(
    "a comment before an optional-chain segment keeps its place: %s",
    async (statement, expected) => {
      const rows = (file: Awaited<ReturnType<typeof normalize>>["files"][number]) =>
        authenticatedSourceCommentsOf(file)!.rows.map(
          ({ start: _start, end: _end, noteStart: _noteStart, ...row }) => row,
        );
      const project = await normalize(`const x: any = {};\nconst f: any = 0;\n${statement}\n`);
      const printed = printProject(project)[0]!.text;
      expect(printed).toContain(expected);
      const again = await normalize(printed);
      expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      expect(rows(again.files[0]!)).toEqual(rows(project.files[0]!));
      expect(printProject(again)[0]!.text).toBe(printed);
    },
  );

  // #1087: a comment before a segment's first token anchors to that segment; one after an
  // expression that owns no comments (a member, an index, a chain) anchors after it, as after a literal.
  test.each([
    ["const y = x?.a /* c */ ?.[0];", "const y = x?.a /* c */ ?.[0];"],
    ["const y = x?.a /* c */ .b;", "const y = x?.a /* c */ .b;"],
    ["const y = x?.a /* c */ ?.b;", "const y = x?.a /* c */ ?.b;"],
    ["const y = x?.a /* c */ ?.();", "const y = x?.a /* c */ ?.();"],
    ["const y = x?.a! /* c */ [0];", "const y = x?.a! /* c */ [0];"],
    ["const y = (x?.a) /* c */ ?.[0];", "const y = (x?.a) /* c */ ?.[0];"],
    ["const y = x?.a // c\n  ?.[0];", "const y = x?.a // c\n?.[0];"],
    ["const y = x?.a /* c */;", "const y = x?.a /* c */ ;"],
    ["const y = (x?.a)?.[0] /* c */;", "const y = (x?.a)?.[0] /* c */ ;"],
    ["const y = x?.a /* c */ ?.[0] /* d */;", "const y = x?.a /* c */ ?.[0] /* d */ ;"],
    ["const y = f(x?.a /* c */, 1);", "const y = f(x?.a /* c */ , 1);"],
    ["x?.a // c\n;", "x?.a // c\n;"],
    // A plain chain keeps the same trailing comment.
    ["const y = x.a /* c */;", "const y = x.a /* c */ ;"],
    ["const y = x.a[0] /* c */;", "const y = x.a[0] /* c */ ;"],
  ])(
    "a comment between or after chain segments keeps its place: %s",
    async (statement, expected) => {
      const rows = (file: Awaited<ReturnType<typeof normalize>>["files"][number]) =>
        authenticatedSourceCommentsOf(file)!.rows.map(
          ({ start: _start, end: _end, noteStart: _noteStart, ...row }) => row,
        );
      const project = await normalize(`const x: any = {};\nconst f: any = 0;\n${statement}\n`);
      const printed = printProject(project)[0]!.text;
      expect(printed).toContain(expected);
      const again = await normalize(printed);
      expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      expect(rows(again.files[0]!)).toEqual(rows(project.files[0]!));
      expect(printProject(again)[0]!.text).toBe(printed);
    },
  );

  // #1074: canonicalization erases explicit collection defaults and an empty options object. A
  // comment in or beside the erased text moves to the nearest tokens print keeps.
  test.each([
    ['{ name: { type: "text" } }, { /* c */ }', '{ name: { type: "text" } } /* c */ );'],
    ['{ name: { type: "text" } } /* c */, {}', '{ name: { type: "text" } } /* c */ );'],
    ['{ name: { type: "text" } }, /* c */ {}', '{ name: { type: "text" } } /* c */ );'],
    ['{ name: { type: "text" } }, {\n  // c\n}', '{ name: { type: "text" } } // c\n);'],
    [
      '{ name: { type: "text", required: false /* c */ } }',
      '{ name: { type: "text" /* c */  } });',
    ],
    [
      '{ name: { type: "text", /* c */ required: false } }',
      '{ name: { type: "text" /* c */  } });',
    ],
    ['{ name: { type: "text", unique: false, // c\n } }', '{ name: { type: "text" // c\n } });'],
    [
      '{ name: { type: "text", required: false /* c1 */, unique: false /* c2 */ } }',
      '{ name: { type: "text" /* c1 */ /* c2 */  } });',
    ],
    [
      '{ name: { type: "text", required: false /* c */ }, age: { type: "number" } }',
      '{ name: { type: "text" /* c */  }, age: { type: "number" } });',
    ],
  ])(
    "a comment beside an erased collection option moves to the kept tokens: %s",
    async (operands, expected) => {
      const rows = (file: Awaited<ReturnType<typeof normalize>>["files"][number]) =>
        authenticatedSourceCommentsOf(file)!.rows.map(
          ({ start: _start, end: _end, noteStart: _noteStart, ...row }) => row,
        );
      const project = await normalize(
        `import { collection } from "karst/db";\nexport const People = collection("people", ${operands});\n`,
      );
      const printed = printProject(project)[0]!.text;
      expect(printed).toContain(`collection("people", ${expected}`);
      const again = await normalize(printed);
      expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      expect(rows(again.files[0]!)).toEqual(rows(project.files[0]!));
      expect(printProject(again)[0]!.text).toBe(printed);
    },
  );

  test("a comment inside an empty object literal prints in place", async () => {
    const project = await normalize("export const o = { /* none */ };\n");
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain("{ /* none */ }");
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test.each([
    [
      "line comment in an empty function body",
      "export function noop() {\n  // noop\n}\n",
      "export function noop() {\n  // noop\n}",
    ],
    [
      "block comment in an empty arrow body",
      "export function A() {\n  const f = () => {\n    /* dispose */\n  };\n  return f;\n}\n",
      "const f = () => {\n  /* dispose */\n};",
    ],
    [
      "one-line block comment in a catch block",
      'export function g() {\n  try {\n    JSON.parse("x");\n  } catch { /* ignore */ }\n}\n',
      "catch { /* ignore */ }",
    ],
    [
      "line comment in an empty catch block",
      'export function g() {\n  try {\n    JSON.parse("x");\n  } catch {\n    // ignore\n  }\n}\n',
      "catch {\n    // ignore\n  }",
    ],
    [
      "grouped line note in an empty if block",
      "export function g(x: number) {\n  if (x) {\n    // first\n    // second\n  }\n  return x;\n}\n",
      "if (x) {\n    // first\n    // second\n  }",
    ],
  ])("a %s prints inside its block", async (_name, source, expected) => {
    const project = await normalize(source);
    expect(
      authenticatedSourceCommentsOf(project.files[0]!)!.rows.every(
        (row) => row.printSupport === "supported" && row.printAnchorSide === "inside",
      ),
    ).toBe(true);
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain(expected);
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test("blank-line separated note remains scoped between statements", async () => {
    const source = "const a = 1;\n\n// whole module note\n\nconst b = 2;\n";
    const project = await normalize(source);
    const row = authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]!;
    expect(row).toMatchObject({
      text: "// whole module note",
      placement: "scoped",
      association: "scoped",
      ownerOccurrencePath: "root",
      printAnchorOccurrencePath: "root.0",
      printAnchorSide: "after",
      printSupport: "supported",
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain("const a = 1;\n\n// whole module note\n");
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("every note after a block statement keeps the statement's indent", async () => {
    const source =
      "export function f() {\n  const a = 1;\n\n  // n-1\n\n  // n-2\n\n  return a;\n}\n";
    const printed = printProject(await normalize(source))[0]!.text;
    expect(printed).toBe(source);
    expect(printProject(await normalize(printed))[0]!.text).toBe(printed);
  });

  test.each([
    ["after an import", 'import { b } from "./m";\n\n// n-1\n\n// n-2\n\nexport const v = b;\n'],
    [
      "after a type import",
      'import type { A } from "./m";\n\n// n-1\n\n/* n-2 */\n\nexport const v: A | null = null;\n',
    ],
    [
      "after an import's trailing comment",
      'import type { A } from "./m"; // t-1\n\n// n-1\n\n// n-2\n\nexport const v: A | null = null;\n',
    ],
    [
      "after a statement",
      "export const u = 1;\n\n// n-1\n\n// n-2\n\n// n-3\n\nexport const v = 2;\n",
    ],
    [
      "after a statement's trailing comment",
      "export const u = 1; // t-1\n\n// n-1\n\n// n-2\n\nexport const v = 2;\n",
    ],
    ["before the first statement", "// n-1\n\n// n-2\n\nexport const v = 2;\n"],
    [
      "before a block's first statement",
      "export function f() {\n  // n-1\n\n  // n-2\n\n  return 1;\n}\n",
    ],
  ])("consecutive notes %s keep one empty line between them", async (_label, source) => {
    const files = [
      { path: "app/m.ts", source: "export type A = { x: number };\nexport const b = 1;\n" },
      { path, source },
    ];
    const printed = printProject(
      await normalizeProjectModules(files, { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).find((file) => file.path === path)!.text;
    expect(printed).toBe(source);
  });

  test("JSX comment in an otherwise empty element survives canonical self-closing print", async () => {
    const source = "function App() { return <div>{/* use active table */}</div>; }";
    const project = await normalize(source);
    const row = authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]!;
    expect(row).toMatchObject({
      text: "/* use active table */",
      placement: "jsx",
      association: "direct",
      printSupport: "supported",
    });
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain("<div>{/* use active table */}</div>");
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("JSX comment before a child stays inside its element", async () => {
    const source = "function App() { return <div>{/* note */}<span>ok</span></div>; }";
    const project = await normalize(source);
    const printed = printProject(project)[0]!.text;
    expect(printed).toMatch(/<div>\{\/\* note \*\/\}/);
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test.each(["/* literal */", "// literal"])(
    "JSX text %s does not become a source comment",
    async (literal) => {
      const project = await normalize(`function App() { return <div>${literal}</div>; }`);
      expect(authenticatedSourceCommentsOf(project.files[0]!)!.rows).toEqual([]);
      const printed = printProject(project)[0]!.text;
      const again = await normalize(printed);
      expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      expect(authenticatedSourceCommentsOf(again.files[0]!)!.rows).toEqual([]);
    },
  );

  test("contiguous leading line comments share a note start", async () => {
    const project = await normalize("// first\n// second\nconst a = 1;\n");
    const rows = authenticatedSourceCommentsOf(project.files[0]!)!.rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.noteStart).toBe(rows[1]!.noteStart);
    expect(rows.map((row) => row.ownerOccurrencePath)).toEqual(["root.0", "root.0"]);
    const again = await normalize(printProject(project)[0]!.text);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("a directive in a leading group starts its own note on the same owner", async () => {
    // Melty Karts: `// Add BVH to THREE` above `// @ts-ignore` made one note of two placements,
    // which the application projection read refused as an inconsistent attachment.
    const source =
      "let a = 1;\n// why\n// @ts-ignore\na = 2;\n// @ts-expect-error\n// after\n// more\na = 3;\nexport {};\n";
    const project = await normalize(source);
    const rows = authenticatedSourceCommentsOf(project.files[0]!)!.rows;
    expect(rows.map((row) => [row.text, row.placement, row.noteStart === row.start])).toEqual([
      ["// why", "leading", true],
      ["// @ts-ignore", "directive", true],
      ["// @ts-expect-error", "directive", true],
      ["// after", "leading", true],
      ["// more", "leading", false],
    ]);
    expect(rows[4]!.noteStart).toBe(rows[3]!.start);
    expect(rows[0]!.ownerOccurrencePath).toBe(rows[1]!.ownerOccurrencePath);
    expect(new Set(rows.slice(2).map((row) => row.ownerOccurrencePath)).size).toBe(1);
    const printed = printProject(project)[0]!.text;
    expect(printed).toBe(source);
    const again = await normalize(printed);
    expect(authenticatedSourceCommentsOf(again.files[0]!)!.rows).toEqual(rows);
  });

  test("header and statement directives retain effective position", async () => {
    const source = "// @ts-nocheck\nconst a = 1;\n// @ts-ignore\nconst b = a + 1;\n";
    const project = await normalize(source);
    const printed = printProject(project)[0]!.text;
    expect(printed.startsWith("// @ts-nocheck\n")).toBe(true);
    expect(printed).toMatch(/\/\/ @ts-ignore\nconst b = a \+ 1;/);
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("a directive after an opening brace stays before its following statement", async () => {
    const project = await normalize("function f() { // @ts-ignore\nreturn 1; }");
    const printed = printProject(project)[0]!.text;
    expect(printed).toMatch(/\/\/ @ts-ignore\n\s*return 1;/);
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("a root-scoped note after or between imports retains import order", async () => {
    const source =
      'import { x } from "./x";\n\n// between imports\n\n' +
      'import { y } from "./y";\n\n// after imports\n';
    const project = await normalizeProjectModules(
      [
        { path, source },
        { path: "app/x.tsx", source: "export const x = 1;" },
        { path: "app/y.tsx", source: "export const y = 2;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const printed = printProject(project);
    const main = printed.find((file) => file.path === path)!.text;
    // Unread bindings print as type bindings.
    const first = main.indexOf('import { type x } from "./x";');
    const between = main.indexOf("// between imports");
    const second = main.indexOf('import { type y } from "./y";');
    const after = main.indexOf("// after imports");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(between);
    expect(between).toBeLessThan(second);
    expect(second).toBeLessThan(after);
    const again = await normalizeProjectModules(
      printed.map((file) => ({
        path: file.path,
        source: file.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    expect(associations(again.files.find((file) => file.path === path)!)).toEqual(
      associations(project.files.find((file) => file.path === path)!),
    );
  });

  test("a trailing next-line directive on the last import keeps its target line", async () => {
    const project = await normalizeProjectModules(
      [
        { path, source: 'import { x } from "./x"; // @ts-ignore\nconst b: string = x;\n' },
        { path: "app/x.tsx", source: "export const x = 1;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const printed = printProject(project);
    const main = printed.find((file) => file.path === path)!.text;
    expect(main).toMatch(/\/\/ @ts-ignore\nconst b: string = x;/);
    const again = await normalizeProjectModules(
      printed.map((file) => ({
        path: file.path,
        source: file.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    expect(associations(again.files.find((file) => file.path === path)!)).toEqual(
      associations(project.files.find((file) => file.path === path)!),
    );
  });

  test.each([1, 2])(
    "an import directive preserves its authored %i-line gap",
    async (lineBreaks) => {
      const source =
        'import {a} from "./m"; // @ts-ignore' + "\n".repeat(lineBreaks) + "const x = a;";
      const files = [
        { path, source },
        { path: "app/m.tsx", source: "export const a = 1;" },
      ];
      const project = await normalizeProjectModules(files, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      });
      const original = project.files.find((file) => file.path === path)!;
      expect(authenticatedSourceCommentsOf(original)!.rows[0]).toMatchObject({
        ownerOccurrencePath: "root.0",
        printImportCollapseGap: lineBreaks === 1,
      });
      const expected = expectedPrint(path, source);
      expect(expected).toBeDefined();
      vi.mocked(ts.createSourceFile).mockClear();
      vi.mocked(ts.createScanner).mockClear();
      const printed = printProject(project);
      expect(ts.createSourceFile).not.toHaveBeenCalled();
      expect(ts.createScanner).not.toHaveBeenCalled();
      const main = printed.find((file) => file.path === path)!.text;
      expect(main).toBe(expected!.text);
      const again = await normalizeProjectModules(
        printed.map((file) => ({ path: file.path, source: file.text })),
        { catalogRecords: FIXTURE_CATALOG_RECORDS },
      );
      expect(associations(again.files.find((file) => file.path === path)!)).toEqual(
        associations(original),
      );
      expect(printProject(again).find((file) => file.path === path)!.text).toBe(main);
    },
  );

  test("an earlier import directive cannot collapse the last import's gap", async () => {
    const source =
      'import {a} from "./m"; // @ts-ignore\nimport {b} from "./m";\n\nconst x = a + b;';
    const project = await normalizeProjectModules(
      [
        { path, source },
        { path: "app/m.tsx", source: "export const a = 1; export const b = 2;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const file = project.files.find((file) => file.path === path)!;
    const expected = expectedPrint(path, source);
    expect(expected).toBeDefined();
    vi.mocked(ts.createSourceFile).mockClear();
    vi.mocked(ts.createScanner).mockClear();
    const printed = printModule(file.nf, {
      specifiers: { modulePath: path, knownPaths: new Set([path, "app/m.tsx"]) },
      comments: { source, table: authenticatedSourceCommentsOf(file)! },
    });
    expect(ts.createSourceFile).not.toHaveBeenCalled();
    expect(ts.createScanner).not.toHaveBeenCalled();
    expect(printed).toBe(expected!.text);
    const again = await normalizeProjectModules(
      [
        { path, source: printed },
        { path: "app/m.tsx", source: "export const a = 1; export const b = 2;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const reparsed = again.files.find((file) => file.path === path)!;
    expect(deepEqualNode(reparsed.nf, file.nf)).toBe(true);
    expect(associations(reparsed)).toEqual(associations(file));
  });

  test.each([
    [
      "a note before an import written after code",
      'const a = 1;\n\n// note\n\nimport { x } from "./x";\nconst b = x;\n',
      'const a = 1;\n\n// note\n\nimport { x } from "./x";\n\nconst b = x;',
    ],
    [
      "a note after an import written after code",
      'const a = 1;\n\nimport { x } from "./x";\n\n// note\n\nconst b = x;\n',
      'const a = 1;\nimport { x } from "./x";\n\n// note\n\nconst b = x;',
    ],
    [
      "a trailing comment before an import written after code",
      'const a = 1; // first\nimport { x } from "./x";\nconst b = x;\n',
      'const a = 1; // first\nimport { x } from "./x";\n\nconst b = x;',
    ],
  ])("an import written after code prints in place: %s", async (_name, source, expected) => {
    const project = await normalizeProjectModules(
      [
        { path, source },
        { path: "app/x.tsx", source: "export const x = 1;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const printed = printProject(project);
    const main = printed.find((file) => file.path === path)!.text;
    // Import statements are NF nodes in authored order; nothing hoists.
    expect(main.startsWith("const a = 1;")).toBe(true);
    expect(main).toContain(expected);
    const again = await normalizeProjectModules(
      printed.map((file) => ({
        path: file.path,
        source: file.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const original = project.files.find((file) => file.path === path)!;
    const reparsed = again.files.find((file) => file.path === path)!;
    expect(reparsed.nf.id).toBe(original.nf.id);
    expect(associations(reparsed)).toEqual(associations(original));
    expect(printProject(again).find((file) => file.path === path)!.text).toBe(main);
  });

  test.each([
    [
      "leading and trailing comments retain authored attribute order",
      [
        "export function App() {",
        "  return <div",
        "    // why title",
        '    title="hi"',
        '    className="a" // why class',
        "    onClick={() => 1}",
        "  />;",
        "}",
        "",
      ].join("\n"),
      [
        "    <div",
        "      // why title",
        '      title="hi"',
        '      class="a" // why class',
        "      onClick={() => 1}",
        "    />",
      ].join("\n"),
    ],
    [
      "value comments keep their braces",
      [
        "export function App(props: { t: string }) {",
        '  return <div title={/* note */ "hi"} aria-label={props.t /* label */} />;',
        "}",
        "",
      ].join("\n"),
      [
        "    <div",
        '      title={/* note */ "hi"}',
        "      aria-label={props.t /* label */}",
        "    />",
      ].join("\n"),
    ],
    [
      "an element with children keeps its closing bracket on its own line",
      [
        "export function App() {",
        '  return <label for="x" /* the input */>hi</label>;',
        "}",
        "",
      ].join("\n"),
      ["    <label", '      for="x" /* the input */', "    >"].join("\n"),
    ],
  ])("JSX attribute comments: %s", async (_name, source, expected) => {
    const project = await normalize(source);
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain(expected);
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    const keyed = (file: (typeof project.files)[number]) =>
      authenticatedSourceCommentsOf(file)!
        .rows.map((row) => [
          row.text,
          row.placement,
          row.ownerOccurrencePath,
          row.jsxAttribute,
          row.jsxAttributeSide,
        ])
        .sort();
    expect(keyed(again.files[0]!)).toEqual(keyed(project.files[0]!));
    expect(keyed(project.files[0]!).every((row) => row[3] !== undefined)).toBe(true);
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test.each([
    ['title=/* note */"hello"', 'title={/* note */ "hello"}'],
    ["title= /* note */ 'hello'", 'title={/* note */ "hello"}'],
    ['title=/* first */ /* second */"hello"', 'title={/* first */ /* second */ "hello"}'],
    ['title=// note\n"hello"', "title={// note\n"],
    ['className=/* note */"hello"', 'class={/* note */ "hello"}'],
  ])("prints comments between = and a quoted value: %s", async (attribute, expected) => {
    const project = await normalize(`function App() { return <div ${attribute} />; }`);
    const original = project.files[0]!;
    const rows = authenticatedSourceCommentsOf(original)!.rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.every(
        (row) => row.printSupport === "supported" && row.jsxAttributeSide === "value-before",
      ),
    ).toBe(true);
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain(expected);
    const again = await normalize(printed);
    expect(deepEqualNode(again.files[0]!.nf, original.nf)).toBe(true);
    expect(associations(again.files[0]!)).toEqual(associations(original));
    expect(
      authenticatedSourceCommentsOf(again.files[0]!)!.rows.map((row) => [
        row.jsxAttribute,
        row.jsxAttributeSide,
      ]),
    ).toEqual(rows.map((row) => [row.jsxAttribute, row.jsxAttributeSide]));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test("a directive between = and a quoted value still refuses reprint", async () => {
    const source = 'function App() { return <div title= /* @ts-ignore */ "hi" />; }';
    const project = await normalize(source);
    expect(authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]).toMatchObject({
      text: "/* @ts-ignore */",
      printSupport: "unsupported",
    });
    expect(() => printProject(project)).toThrowError(
      expect.objectContaining({
        code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
        repair: {
          id: "edit-comment-placement",
          params: {
            path,
            start: source.indexOf("/* @ts-ignore */"),
            end: source.indexOf("/* @ts-ignore */") + "/* @ts-ignore */".length,
            reason: "unsupported-placement",
          },
        },
      }),
    );
  });

  test.each(['"a&amp;b"', String.raw`"a\b"`])(
    "refuses converting a commented quoted value with different JavaScript semantics: %s",
    async (value) => {
      const project = await normalize(
        `function App() { return <div title=/* note */${value} />; }`,
      );
      expect(() => printProject(project)).toThrowError(
        expect.objectContaining({
          code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
          repair: expect.objectContaining({ id: "edit-comment-placement" }),
        }),
      );
    },
  );

  test.each([
    ["type literal", "export type P = {\n  id: string; // the id\n};\n"],
    ["interface", "export interface P {\n  id: string; // the id\n}\n"],
    [
      "member before another property",
      "export type P = {\n  id: string; // the id\n  name: string;\n};\n",
    ],
    [
      "distinct equal type owners",
      "export type P = { id: string; // the id\n};\nexport type Q = { id: string; // second id\n};\n",
    ],
  ])("same-line trailing type member comment stays with its member: %s", async (_name, source) => {
    const project = await normalize(source);
    const printed = printProject(project)[0]!.text;
    expect(printed).toMatch(/id: string;? \/\/ the id\n/u);
    const again = await normalize(printed);
    expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
    const metadata = (file: (typeof project.files)[number]) =>
      authenticatedSourceCommentsOf(file)!.rows.map(
        ({
          text,
          style,
          placement,
          association,
          ownerOccurrencePath,
          ownerKind,
          ownerContentId,
        }) => ({
          text,
          style,
          placement,
          association,
          ownerOccurrencePath,
          ownerKind,
          ownerContentId,
        }),
      );
    expect(metadata(again.files[0]!)).toEqual(metadata(project.files[0]!));
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  // Type-text atoms could not anchor these; a comment now trails its member node.
  test.each([
    ["directive", "export type P = {\n  id: string; // @ts-ignore\n};\n"],
    ["method", "export type P = {\n  id(): string; // the id\n};\n"],
    ["unterminated member", "export type P = {\n  id: string // the id\n};\n"],
    [
      "repeated equal members",
      "export type P = {\n  a: string; // first a\n  b: string;\n  a: string;\n  b: string;\n};\n",
    ],
  ])(
    "trailing type member comment forms that type text refused now print: %s",
    async (_name, source) => {
      const project = await normalize(source);
      const printed = printProject(project)[0]!.text;
      const comment = source.slice(
        source.indexOf("//"),
        source.indexOf("\n", source.indexOf("//")),
      );
      expect(printed.split(comment)).toHaveLength(2);
      const again = await normalize(printed);
      expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
      expect(printProject(again)[0]!.text).toBe(printed);
    },
  );

  test("comment-only module prints its scoped note before the module marker", async () => {
    const project = await normalize("/* retained source note */\n");
    const printed = printProject(project)[0]!.text;
    expect(printed.startsWith("/* retained source note */\n")).toBe(true);
    const again = await normalize(printed);
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
  });

  test("newline inside an inline comment changes the parsed return and NF identity", async () => {
    const oneLine = await normalize("function value() { return /* note */ 1; }");
    const splitLine = await normalize("function value() { return /* note\n */ 1; }");
    expect(splitLine.files[0]!.nf.id).not.toBe(oneLine.files[0]!.nf.id);
  });

  test("inert comment edits change only the source-bound table", async () => {
    const before = (await normalize("// active\nconst a = 1;\n")).files[0]!;
    const after = (await normalize("// active table\nconst a = 1;\n")).files[0]!;
    expect(after.nf.id).toBe(before.nf.id);
    expect(after.sourceComments!.sourceFingerprint).not.toBe(
      before.sourceComments!.sourceFingerprint,
    );
    expect(after.sourceComments!.rows[0]!.text).toBe("// active table");
  });

  test("comments on an import stay with that import through import-block reconstruction", async () => {
    const source = [
      "// @ts-nocheck",
      "// imported value note",
      'import { value } from "./value"; // import tail',
      "const result = value;",
      "",
    ].join("\n");
    const project = await normalizeProjectModules(
      [
        { path, source },
        { path: "app/value.tsx", source: "export const value = 1;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const printed = printProject(project);
    const main = printed.find((entry) => entry.path === path)!.text;
    expect(main.startsWith("// @ts-nocheck\n")).toBe(true);
    expect(main).toMatch(
      /\/\/ imported value note\nimport \{ value \} from "\.\/value"; \/\/ import tail/,
    );
    const again = await normalizeProjectModules(
      printed.map((entry) => ({
        path: entry.path,
        source: entry.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const originalFile = project.files.find((entry) => entry.path === path)!;
    const printedFile = again.files.find((entry) => entry.path === path)!;
    expect(printedFile.nf.id).toBe(originalFile.nf.id);
    expect(associations(printedFile)).toEqual(associations(originalFile));
  });

  test("a collection import stays after a directly commented component import", async () => {
    const source = [
      "// component note",
      'import { Widget } from "./widget";',
      'import { collection } from "karst/db";',
      'export const Task = collection("task", { title: { type: "text" } });',
      "const root = <Widget />;",
      "",
    ].join("\n");
    const project = await normalizeProjectModules(
      [
        { path, source },
        { path: "app/widget.tsx", source: "export function Widget() { return <div />; }" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const original = project.files.find((entry) => entry.path === path)!;
    // The import statement node owns its leading comment.
    expect(authenticatedSourceCommentsOf(original)!.rows[0]).toMatchObject({
      ownerOccurrencePath: "root.0",
      ownerKind: "ImportDecl",
      text: "// component note",
    });
    const printed = printProject(project);
    const main = printed.find((entry) => entry.path === path)!.text;
    expect(main).toMatch(
      /\/\/ component note\nimport \{ Widget \} from "\.\/widget";\nimport \{ collection \} from "karst\/db";/,
    );
    const again = await normalizeProjectModules(
      printed.map((entry) => ({
        path: entry.path,
        source: entry.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const reparsed = again.files.find((entry) => entry.path === path)!;
    expect(reparsed.nf.id).toBe(original.nf.id);
    expect(associations(reparsed)).toEqual(associations(original));
    expect(printProject(again).find((entry) => entry.path === path)!.text).toBe(main);
  });

  test.each([
    ["direct marker note", "// marker note\n"],
    ["scoped note", "// scoped note\n\n"],
  ])("a collection import retains a %s after a component import", async (_name, note) => {
    const project = await normalizeProjectModules(
      [
        {
          path,
          source: [
            'import { Widget } from "./widget";',
            `${note}import { collection } from "karst/db";`,
            'export const Task = collection("task", { title: { type: "text" } });',
            "const root = <Widget />;",
            "",
          ].join("\n"),
        },
        { path: "app/widget.tsx", source: "export function Widget() { return <div />; }" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const original = project.files.find((entry) => entry.path === path)!;
    const printed = printProject(project);
    const main = printed.find((entry) => entry.path === path)!.text;
    expect(main).toContain(note.trim());
    const again = await normalizeProjectModules(
      printed.map((entry) => ({
        path: entry.path,
        source: entry.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const reparsed = again.files.find((entry) => entry.path === path)!;
    expect(reparsed.nf.id).toBe(original.nf.id);
    expect(associations(reparsed)).toEqual(associations(original));
    expect(printProject(again).find((entry) => entry.path === path)!.text).toBe(main);
  });

  test.each([
    [
      "an entity marker import",
      "app/main.tsx",
      [
        'import { collection, drizzle } from "karst/db"; // schema and database note',
        'const Task = collection("task", { title: { type: "text" } });',
        'function rows(): any { "use server"; return drizzle.select(); }',
        "",
      ].join("\n"),
      'import { collection, drizzle } from "karst/db"; // schema and database note\n',
      undefined,
    ],
    [
      "a retained type binding",
      "app/main.tsx",
      [
        'import { createSignal, type Accessor } from "solid-js"; // signal note',
        "const [n] = createSignal(1);",
        "export const g: Accessor<number> = n;",
        "",
      ].join("\n"),
      'import { type Accessor, createSignal } from "solid-js"; // signal note\n',
      {
        admitsVehicleSpecifier: (specifier: string) => specifier === "solid-js",
        authorImportableMembership: new Map([["solid-js", new Set(["Accessor", "createSignal"])]]),
      },
    ],
  ])(
    "a commented import with %s prints as one statement",
    async (_name, file, source, expected, options) => {
      const project = await normalizeProjectModules([{ path: file, source }], {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...options,
      });
      const printed = printProject(project)[0]!.text;
      expect(printed.startsWith(expected)).toBe(true);
      const again = await normalizeProjectModules([{ path: file, source: printed }], {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        ...options,
      });
      expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
      expect(associations(again.files[0]!)).toEqual(associations(project.files[0]!));
      expect(printProject(again)[0]!.text).toBe(printed);
    },
  );

  test.each([
    [
      "after a side-effect import keyword",
      'import /* c */ "./setup";',
      'import /* c */ "./setup";',
    ],
    ["after a side-effect specifier", 'import "./setup" /* c */;', 'import "./setup" /* c */ ;'],
    ["inside empty braces", 'import { /* c */ } from "./setup";', 'import /* c */ "./setup";'],
    [
      "at every token of an empty named import",
      'import /* a */ { /* b */ } /* c */ from /* d */ "./setup" /* e */;',
      'import /* a */ /* b */ /* c */ /* d */ "./setup" /* e */ ;',
    ],
    [
      "after a namespace as",
      'import * as /* c */ S from "solid-js";',
      'import * as /* c */ S from "solid-js";',
    ],
    [
      "at every token of a namespace import",
      'import /* a */ type /* b */ * /* c */ as /* d */ S /* e */ from /* f */ "solid-js" /* g */;',
      'import /* a */ type /* b */ * /* c */ as /* d */ S /* e */ from /* f */ "solid-js" /* g */ ;',
    ],
  ])("a comment %s prints back in place", async (_name, statement, expected) => {
    const options = { admitsVehicleSpecifier: () => true };
    const files = (text: string) => [
      { path: "app/setup.ts", source: "export {};\n" },
      { path, source: `${text}\n\nexport const v = 1;\n` },
    ];
    const project = await normalizeProjectModules(files(statement), {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...options,
    });
    const printed = printProject(project).find((entry) => entry.path === path)!.text;
    expect(printed.split("\n")[0]).toBe(expected);
    const again = await normalizeProjectModules(files(printed.split("\n")[0]!), {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      ...options,
    });
    const original = project.files.find((entry) => entry.path === path)!;
    const reparsed = again.files.find((entry) => entry.path === path)!;
    expect(reparsed.nf.id).toBe(original.nf.id);
    expect(associations(reparsed)).toEqual(associations(original));
    expect(printProject(again).find((entry) => entry.path === path)!.text).toBe(printed);
  });

  test("comment beside an imported use follows that expression occurrence", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path,
          source: 'import { value } from "./value";\nconst result = /* use site */ value;\n',
        },
        { path: "app/value.tsx", source: "export const value = 1;" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const original = project.files.find((entry) => entry.path === path)!;
    const row = authenticatedSourceCommentsOf(original)!.rows[0]!;
    expect(row.association).toBe("direct");
    expect(row.ownerOccurrencePath).not.toBe("root");
    const printed = printProject(project);
    const again = await normalizeProjectModules(
      printed.map((entry) => ({
        path: entry.path,
        source: entry.text,
      })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    expect(associations(again.files.find((entry) => entry.path === path)!)).toEqual(
      associations(original),
    );
  });

  test("inline type-header comment does not become a scoped body note", async () => {
    const source = "function f(x: number /* parameter note */) { return x; }";
    const project = await normalize(source);
    const row = authenticatedSourceCommentsOf(project.files[0]!)!.rows[0]!;
    expect([row.placement, row.ownerKind]).toEqual(["trailing", "TypeKeyword"]);
    const printed = printProject(project)[0]!.text;
    expect(printed).toMatch(/number \/\* parameter note \*\/\s*\)/);
    expect(associations((await normalize(printed)).files[0]!)).toEqual(
      associations(project.files[0]!),
    );
  });
});
