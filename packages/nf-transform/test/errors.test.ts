import { describe, expect, test } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { normalizeProjectModules } from "../src/project";
import { NormalizeError } from "../src/proto";
import { UNSUPPORTED } from "./fixtures/groups";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// docs/specs/diagnostics.md: stable codes. Normalization uses
// provisional gate-family codes (KST_PARSE_ERROR parse, KST_UNSUPPORTED_SOURCE_FORM out-of-slice) pending
// the registry fill-in.

describe("out-of-slice syntax fails with a stable code, never a crash", () => {
  for (const { name, src, code } of UNSUPPORTED.filter(
    ({ name }) => name !== "optional-chaining",
  )) {
    test(`${name} → ${code}`, async () => {
      const err = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(NormalizeError);
      expect((err as NormalizeError).code).toBe(code);
      expect((err as NormalizeError).message).toContain(code);
    });
  }
});

test("error carries the offending construct for repair metadata", async () => {
  const err = await normalizeSource("namespace A {}", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  }).then(
    () => null,
    (e: unknown) => e as NormalizeError,
  );
  expect(err?.message).toMatch(/ModuleDeclaration/u);
});

test("optional chaining is now admitted as a canonical expression shape", async () => {
  await expect(
    normalizeSource("const v = a?.b;\n", { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).resolves.toMatchObject({
    kind: "Module",
  });
});

test("KST_UNSUPPORTED_SOURCE_FORM parse-shape refusals carry fix-parse-error", async () => {
  const cases = [
    "namespace A {}",
    "for await (const value of source);",
    "const value = await Promise.resolve(1);",
  ];
  for (const source of cases) {
    const err = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
      () => null,
      (caught: unknown) => caught as NormalizeError,
    );
    expect(err).toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      repair: { id: "fix-parse-error" },
    });
  }
});

test("normalization errors supply registry-default repairs and preserve explicit overrides", () => {
  const defaults = [
    ["KST_PARSE_ERROR", "fix-parse-error"],
    ["KST_MODULE_PATH_INVALID", "fix-path"],
    ["KST_IMPORT_EXPORT_FORM_UNSUPPORTED", "use-named"],
    ["KST_UNRESOLVED_IMPORT", "fix-import"],
  ] as const;
  for (const [code, repairId] of defaults) {
    expect(new NormalizeError(code, "default repair probe").repair).toEqual({
      id: repairId,
    });
  }

  expect(new NormalizeError("KST_INTERNAL_FAULT", "internal normalization failure")).toMatchObject({
    fault: "system",
    repair: { id: "report-system-fault" },
  });

  expect(
    new NormalizeError("KST_PARSE_ERROR", "explicit repair probe", {
      id: "fix-parse-error",
      params: { path: "app/main.tsx" },
    }).repair,
  ).toEqual({
    id: "fix-parse-error",
    params: { path: "app/main.tsx" },
  });
});

test("element diagnostics use their stable dedicated codes", async () => {
  const cases = [
    ['async function f() { "use server"; const x = <Stack />; }', "KST_JSX_IN_SERVER_CODE"],
    ["const root = <svg:path />;", "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"],
    ["const [duplicate] = [1]; const [duplicate] = [2];", "KST_DUPLICATE_DECLARATION"],
  ] as const;
  for (const [source, code] of cases) {
    const err = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
      () => null,
      (caught: unknown) => caught as NormalizeError,
    );
    expect(err?.code).toBe(code);
  }
});

describe("KST_NORMALIZATION_INVARIANT_BROKEN public diagnostic shape", () => {
  test("KST_NORMALIZATION_INVARIANT_BROKEN is a system report-system-fault with its params only", () => {
    const system = new NormalizeError(
      "KST_NORMALIZATION_INVARIANT_BROKEN",
      'synthesized import "./x" in app/main.tsx has no target',
      {
        id: "report-system-fault",
        params: {
          path: "app/main.tsx",
          specifier: "./x",
        },
      },
    );

    expect(system.code).toBe("KST_NORMALIZATION_INVARIANT_BROKEN");
    expect(system.fault).toBe("system");
    expect(system.detail).toBe('synthesized import "./x" in app/main.tsx has no target');
    expect(system.message).toBe(
      'KST_NORMALIZATION_INVARIANT_BROKEN: synthesized import "./x" in app/main.tsx has no target',
    );
    expect(system.repair).toEqual({
      id: "report-system-fault",
      params: {
        path: "app/main.tsx",
        specifier: "./x",
      },
    });
    expect(Object.keys(system.repair!.params!).sort()).toEqual(["path", "specifier"]);
    expect(system).not.toHaveProperty("expected");
    expect(system).not.toHaveProperty("actual");

    // Forbidden leakage: public surface is message + repair only (not Error.stack).
    const surface = JSON.stringify({
      message: system.message,
      repair: system.repair,
    });
    expect(surface).not.toMatch(/stack|node_modules|TypeError|RangeError|\/home\/|[A-Za-z]:\\/i);
    expect(system).not.toHaveProperty("cause");
  });

  test("fault axis is exhaustive and fail-closed", () => {
    const faultByCode = {
      KST_PARSE_ERROR: "user",
      KST_UNSUPPORTED_SOURCE_FORM: "user",
      KST_MALFORMED_WIRE_INPUT: "user",
      KST_SOURCE_NESTING_DEPTH_EXCEEDED: "user",
      KST_JSX_IN_SERVER_CODE: "user",
      KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: "user",
      KST_UNRESOLVED_IDENTIFIER: "user",
      KST_MODULE_PATH_INVALID: "user",
      KST_IMPORT_EXPORT_FORM_UNSUPPORTED: "user",
      KST_UNRESOLVED_IMPORT: "user",
      KST_GENERATED_NAME_COLLISION: "user",
      KST_RESERVED_BINDING_NAME: "user",
      KST_NORMALIZATION_INVARIANT_BROKEN: "system",
      KST_COMPONENT_DECLARATION_FORM_INVALID: "user",
      KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION: "user",
      KST_SIDE_EFFECT_IMPORT_UNSUPPORTED: "user",
      KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED: "user",
      KST_PROJECT_TOO_LARGE: "user",
      KST_SOURCE_ADMISSION_CRASHED: "system",
      KST_SERVER_FUNCTION_INVALID: "user",
      KST_DUPLICATE_IMPORT_LOCAL: "user",
      KST_CSS_MODULES_UNSUPPORTED: "user",
      KST_COMMENT_PLACEMENT_UNSUPPORTED: "user",
      KST_NODE_BUILTIN_IMPORT: "user",
      KST_COMPUTED_TYPE_KEY_UNSUPPORTED: "user",
      KST_HTTP_METHOD_NAME_RESERVED: "user",
      KST_LOWERCASE_EVENT_ATTRIBUTE: "user",
      KST_IMPORT_META_ENV_ACCESS_INVALID: "user",
      KST_CLASS_FORM_UNSUPPORTED: "user",
      KST_SQL_ON_SQLITE_PROJECT: "user",
      KST_COMMIT_DIRECTIVE_INVALID: "user",
      KST_COLLECTION_NAME_RESERVED: "user",
      KST_INTERNAL_FAULT: "system",
      KST_JSX_TEXT_NOT_PRINTABLE: "user",
      KST_RESERVED_WORD_REFERENCE: "user",
      KST_DUPLICATE_TYPE_NAME: "user",
      KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE: "user",
      KST_DUPLICATE_DECLARATION: "user",
      KST_COLLECTION_DECLARATIONS_INVALID: "user",
      KST_COLLECTION_ACCESS_INVALID: "user",
      KST_TEMPLATE_INSTANCE_MARKER_INVALID: "user",
      KST_ASSEMBLY_RECORD_INVALID: "user",
      KST_CDN_URL_IMPORT: "user",
      KST_URL_IMPORT_NOT_VENDORED: "user",
      KST_URL_IMPORT_UNSUPPORTED: "user",
      KST_ROUTE_EXPORTS_INVALID: "user",
    } as const satisfies Record<NormalizeError["code"], "user" | "system">;

    const systemCodes = (
      Object.entries(faultByCode) as readonly [NormalizeError["code"], "user" | "system"][]
    )
      .filter(([, fault]) => fault === "system")
      .map(([code]) => code)
      .sort();
    expect(systemCodes).toEqual([
      "KST_INTERNAL_FAULT",
      "KST_NORMALIZATION_INVARIANT_BROKEN",
      "KST_SOURCE_ADMISSION_CRASHED",
    ]);

    for (const code of Object.keys(faultByCode) as NormalizeError["code"][]) {
      const err = new NormalizeError(code, "fault-axis probe");
      expect(err.fault).toBe(faultByCode[code]);
    }
  });
});

describe("KST_SERVER_FUNCTION_INVALID server-operation repair surface", () => {
  const cases = [
    [
      `export default async function inspect(input: Date): Promise<string> {
  "use server";
  return input.toISOString();
}
`,
      [
        "declaration",
        "reason",
        "candidateStart",
        "candidateEnd",
        "candidateLine",
        "candidateColumn",
        "candidateDeclaration",
      ],
    ],
  ] as const;

  test.each(cases)("uses fix-server-operation and the exact params keys", async (source, keys) => {
    const error = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
      () => null,
      (caught) => caught as NormalizeError,
    );
    expect(error).toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      fault: "user",
      repair: { id: "fix-server-operation" },
    });
    expect(Object.keys(error!.repair!.params!).sort()).toEqual([...keys].sort());
  });
});

describe("candidate refusal locations", () => {
  async function refusal(source: string): Promise<NormalizeError> {
    const caught = await normalizeProjectModules(
      [
        { path: "app/other.tsx", source: "export const other = 1;" },
        { path: "app/main.tsx", source },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(NormalizeError);
    return caught as NormalizeError;
  }

  test.each(["() => <span />", "() => { enum Local {} }"])(
    "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED locates the inline onToggle arrow: %s",
    async (arrow) => {
      const source = `export function Tasks() {\n  return <div>\n    <input onToggle={${arrow}} />\n  </div>;\n}\n`;
      const error = await refusal(source);
      const start = source.indexOf(arrow);
      expect(error).toMatchObject({
        code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED",
        repair: {
          id: "name-this-handler",
          params: {
            candidateFile: "app/main.tsx",
            candidateDeclaration: "Tasks",
            candidateStart: start,
            candidateEnd: start + arrow.length,
            candidateLine: 3,
            candidateColumn: 22,
          },
        },
      });
    },
  );

  test("an unsupported node reports its own span, line and module declaration", async () => {
    const source = "export const first = 1;\nexport const second = a ||= 3;\n";
    const error = await refusal(source);
    const start = source.indexOf("||=");
    expect(error.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(error.repair.params).toEqual({
      candidateFile: "app/main.tsx",
      candidateDeclaration: "second",
      candidateStart: start,
      candidateEnd: start + 3,
      candidateLine: 2,
      candidateColumn: 25,
    });
    expect(error.message).toMatch(/\(candidate app\/main\.tsx:2:25\)$/);
  });

  test("a nested refusal reports the innermost statement, not its enclosing function", async () => {
    const source = "export function run(x: number) {\n  if (x) {\n    with (x) {}\n  }\n}\n";
    const error = await refusal(source);
    const start = source.indexOf("with");
    expect(error.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(error.repair.params).toMatchObject({
      candidateDeclaration: "run",
      candidateStart: start,
      candidateEnd: start + "with (x) {}".length,
      candidateLine: 3,
      candidateColumn: 5,
    });
  });

  test("a node-less refusal inside a statement falls back to that statement", async () => {
    const source = [
      "export function outer() {",
      "  const a = 1;",
      "  function inner() {",
      '    "use server";',
      "  }",
      "  return a;",
      "}",
      "",
    ].join("\n");
    const error = await refusal(source);
    const start = source.indexOf("function inner");
    expect(error.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(error.repair.params).toMatchObject({
      declaration: "inner",
      candidateFile: "app/main.tsx",
      candidateDeclaration: "outer",
      candidateStart: start,
      candidateEnd: source.indexOf("  return a;") - 1,
      candidateLine: 3,
      candidateColumn: 3,
    });
  });

  test("a grouped declaration names the refused declarator", async () => {
    const source = "export const a = 1, b = a ||= 3;\n";
    const error = await refusal(source);
    expect(error.repair.params).toMatchObject({
      candidateDeclaration: "b",
      candidateStart: source.indexOf("||="),
      candidateLine: 1,
      candidateColumn: source.indexOf("||=") + 1,
    });
  });

  test("a parse failure reports the parser's position", async () => {
    const source = "export const a = 1;\nexport const b = (;\n";
    const error = await refusal(source);
    expect(error.code).toBe("KST_PARSE_ERROR");
    expect(error.repair.params).toMatchObject({
      candidateFile: "app/main.tsx",
      candidateStart: source.indexOf(";", source.indexOf("(")),
      candidateLine: 2,
      candidateColumn: 19,
    });
  });

  test("a parse failure names the first differing parser error (an unclosed JSX element)", async () => {
    const source = [
      "function App() {",
      "  return <Loading>",
      "    <Show when={true}>",
      "      <p>ready</p>",
      "    )}",
      "  </Loading>;",
      "}",
    ].join("\n");
    const error = await refusal(source);
    expect(error.code).toBe("KST_PARSE_ERROR");
    expect(error.repair.params).toMatchObject({
      candidateFile: "app/main.tsx",
      candidateStart: source.indexOf(")}") + 1,
      candidateLine: 5,
      candidateColumn: 6,
    });
    expect(error.message).toContain("Unexpected token");
    expect(error.message).toContain(
      "related parser error: JSX element 'Show' has no corresponding closing tag",
    );
    expect(error.message).toContain("(candidate app/main.tsx:5:6)");
  });
});

describe("candidate locations of project-level refusals (BUG-005)", () => {
  const other = {
    path: "app/other.tsx",
    source: "export const other = 1;\nexport type O = { a: number };\n",
  };
  /** Normalizes `source` as app/main.tsx and requires `code` located at `site`. */
  async function located(
    source: string,
    code: string,
    site: string,
    extra: readonly { path: string; source: string }[] = [],
    siteIndex = source.indexOf(site),
  ): Promise<NormalizeError> {
    const caught = await normalizeProjectModules(
      [other, ...extra, { path: "app/main.tsx", source }],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(NormalizeError);
    const error = caught as NormalizeError;
    expect({ code: error.code, message: error.message }).toMatchObject({ code });
    expect(siteIndex).toBeGreaterThanOrEqual(0);
    const before = source.slice(0, siteIndex).split("\n");
    const line = before.length;
    const column = before.at(-1)!.length + 1;
    expect(error.repair.params).toMatchObject({
      candidateFile: "app/main.tsx",
      candidateStart: siteIndex,
      candidateEnd: siteIndex + site.length,
      candidateLine: line,
      candidateColumn: column,
    });
    expect(error.message).toMatch(
      new RegExp(`\\(candidate app/main\\.tsx:${line}:${column}\\)$`, "u"),
    );
    return error;
  }

  test("an unresolved project import names its binding", async () => {
    await located(
      'import { missing } from "./other";\nexport const a = missing;\n',
      "KST_UNRESOLVED_IMPORT",
      "missing",
    );
  });
  test("a type import that resolves to no type names its binding", async () => {
    await located(
      'import type { Missing } from "./other";\nexport function f(m: Missing): Missing { return m; }\n',
      "KST_UNRESOLVED_IMPORT",
      "Missing",
    );
  });
  test("an import local bound twice names the later binding", async () => {
    const source =
      'import { other } from "./other";\nimport { other as other } from "./other";\nexport const a = other;\n';
    await located(source, "KST_DUPLICATE_IMPORT_LOCAL", "other as other");
  });
  test("a type alias bound twice names the later alias", async () => {
    const source = "type T = number;\ntype T = string;\nexport const a: T = 1;\n";
    await located(source, "KST_DUPLICATE_TYPE_NAME", "type T = string;");
  });
  test("a re-export that names nothing names its specifier", async () => {
    await located('export { missing } from "./other";\n', "KST_UNRESOLVED_IMPORT", "missing");
  });
  test("a dynamic import of a re-exporting module names the call", async () => {
    await located(
      'export async function load() { return await import("./barrel"); }\n',
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      'import("./barrel")',
      [{ path: "app/barrel.ts", source: 'export { other } from "./other";\n' }],
    );
  });
  test("an unbound name without auto-repair names its first reference", async () => {
    const source = "export function f(): number {\n  return other + 1;\n}\n";
    await located(source, "KST_UNRESOLVED_IMPORT", "other", [], source.indexOf("other +"));
  });
  test("an export list naming no declaration names its element", async () => {
    await located(
      "const a = 1;\nexport { a, nope };\n",
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "nope",
    );
  });
  test("a CSS import outside the project names its statement", async () => {
    await located(
      'import "../../outside.css";\nexport const a = 1;\n',
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
      'import "../../outside.css";',
    );
  });
  test("an invalid binding names the binder", async () => {
    await located("export const ok = 1;\nconst eval = 0;\n", "KST_RESERVED_BINDING_NAME", "eval");
  });
  test("a second default export binding names the later statement", async () => {
    const source = [
      "export default function A() {\n  return <div />;\n}",
      "function B() {\n  return <div />;\n}",
      "export default B;",
      "",
    ].join("\n");
    await located(source, "KST_IMPORT_EXPORT_FORM_UNSUPPORTED", "export default B;");
  });
  test("an unresolved element reference names its first reference", async () => {
    const source =
      "export function App() {\n  return <button onClick={() => notDeclared()} />;\n}\n";
    await located(source, "KST_UNRESOLVED_IDENTIFIER", "notDeclared");
  });
  test("a renamed local export names its element", async () => {
    await located(
      "const a = 1;\nexport { a as b };\n",
      "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      "a as b",
    );
  });
});
