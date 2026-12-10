import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fillTemplate,
  prepareTemplate,
  printTopLevelDecl,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { inputFormDefinitionV1 } from "../../nf-transform/src/template/input-form";
import { resultTypeModules } from "../../nf-transform/test/support/result-type-modules";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  libraryTemplateRecordV1,
  loadLibraryTemplatesV1,
  normalizeLibraryTemplateModuleV1,
} from "../src/library-templates";

function table(module: string, name: string): TemplateSlotTable {
  const source = readFileSync(
    resolve(process.cwd(), `packages/catalog/src/templates/${module}.tsx`),
    "utf8",
  );
  const prepared = prepareTemplate(
    normalizeLibraryTemplateModuleV1(`templates/${module}.tsx`, source),
    name,
    { templateOrigin: "library" },
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  const loaded = loadLibraryTemplatesV1([libraryTemplateRecordV1(prepared.table)]);
  return loaded.templates.get(name)!.table;
}
const literal = (value: import("@karst/nf-core").JsonValue): TemplateFillValue => ({
  kind: "literal",
  value,
});
function filled(module: string, name: string, fills: Readonly<Record<string, TemplateFillValue>>) {
  const prepared = table(module, name);
  const loaded = loadLibraryTemplatesV1([libraryTemplateRecordV1(prepared)]);
  const complete = libraryTemplateFillsV1(
    prepared,
    fills,
    { generation: "input-forms", collections: {}, routeLinks: [] },
    libraryTemplateIdentityV1(loaded),
  );
  if (!complete.ok) throw new Error(JSON.stringify(complete));
  return fillTemplate(prepared, complete.fills, {
    program: null,
    instanceKey: "Input1",
    profile: "relaxed",
  });
}

describe("standalone input library templates", () => {
  it.each(["form", "wizard"])(
    "fills %s with nullable fields, checkboxes and admitted path controls",
    (module) => {
      const result = filled(module, module === "form" ? "Form" : "Wizard", {
        result: literal(
          '{ note: string | null; count: number | null; start: Date | null; tags: ("a" | "b" | "c")[] }',
        ),
        multiline: literal(["note"]),
        dateTime: literal(["start"]),
      });
      if (result.kind !== "filled") throw new Error(JSON.stringify(result));
      expect(result.covered).toBe(true);
      const printed = printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
      expect(printed).toContain('"multi-choice"');
      expect(printed).toContain("multiline: true");
      expect(printed).toContain("withTime: true");
      expect(printed).toContain("nullable: true");
    },
  );

  it.each([
    ["multiline", "count", "string"],
    ["dateTime", "note", "Date"],
    ["multiline", "missing", "string"],
  ])("refuses %s path %s with typed repair metadata", (hole, path, expected) => {
    expect(
      filled("form", "Form", {
        result: literal("{ note: string; count: number }"),
        [hole]: literal([path]),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_FORM_FIELD_PATH_INCOMPATIBLE",
      slot: hole,
      repair: { id: "use-supported-form-field-path", params: { hole, path, expected } },
    });
  });

  it.each(["boolean | null", "{ title: string } | null"])(
    "refuses non-literal nullable %s",
    (source) => {
      expect(filled("form", "Form", { result: literal(source) })).toMatchObject({
        kind: "refused",
        code: "KST_FORM_FIELD_UNSUPPORTED",
        slot: "result",
      });
    },
  );

  it("accepts an exported project type through the same shared resolver as await_program", () => {
    const prepared = table("form", "Form");
    const result = fillTemplate(
      prepared,
      { result: literal('import("src/refund").RefundAnswer') },
      {
        program: null,
        instanceKey: "Refund1",
        profile: "relaxed",
        resultTypes: resultTypeModules({
          "src/refund.ts": "export interface RefundAnswer { amount: number; note?: string }",
        }),
      },
    );
    expect(result.kind).toBe("filled");
    if (result.kind === "filled") {
      expect(result.covered).toBe(true);
      expect(printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toContain(
        '"amount"',
      );
    }
  });

  it.each([
    [
      "form",
      "Form",
      {
        result: literal(
          '{ amount: number; reason: "damaged" | "late"; note?: string; when: Date; items: string[] }',
        ),
      },
    ],
    [
      "wizard",
      "Wizard",
      {
        result: literal("{ amount: number; note?: string }"),
        steps: literal([
          { label: "Amount", fields: ["amount"] },
          { label: "Note", fields: ["note"] },
        ]),
      },
    ],
  ])("covers %s#%s through the ordinary library fill", (module, name, fills) => {
    const result = filled(module, name, fills);
    if (result.kind !== "filled") throw new Error(JSON.stringify(result));
    expect(result.uncovered).toEqual([]);
    expect(result.covered).toBe(true);
    const printed = printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(printed).not.toContain("hole(");
    expect(printed).toContain(".submit(");
    expect(printed).toContain(".cancel(");
    const imports = result.imports
      .map((row) => {
        if (row.source.kind !== "package")
          throw new Error("standalone templates import only catalog helpers");
        return `import ${row.mode === "type" ? "type " : ""}{ ${row.imported} as ${row.local} } from ${JSON.stringify(row.source.specifier)};`;
      })
      .join("\n");
    const normalized = normalizeLibraryTemplateModuleV1(
      "filled-input.tsx",
      `${imports}\n${printed}`,
    );
    expect(normalized.nf.children.find((child) => child.atoms[0] === result.name)).toEqual(
      result.declaration,
    );
  });

  it("maps generated fields in authored order and wraps non-object answers", () => {
    const result = inputFormDefinitionV1(
      '{ amount: number; reason: "damaged" | "late"; note?: string; when: Date; items: string[]; address: { city: string } }',
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.definition.wrapped).toBe(false);
    expect(
      result.definition.nodes.map(({ name, kind, required }) => [name, kind, required]),
    ).toEqual([
      ["", "object", true],
      ["amount", "number", true],
      ["reason", "choice", true],
      ["note", "text", false],
      ["when", "date", true],
      ["items", "array", true],
      ["", "text", true],
      ["address", "object", true],
      ["city", "text", true],
    ]);
    expect(inputFormDefinitionV1('"basic" | "pro"')).toMatchObject({
      ok: true,
      definition: { wrapped: true, nodes: [{ kind: "object" }, { name: "value", kind: "choice" }] },
    });
    const fill = filled("form", "Form", { result: literal('"basic" | "pro"') });
    expect(fill.kind).toBe("filled");
    if (fill.kind === "filled") expect(fill.covered).toBe(true);
  });

  it("preserves every literal primitive choice's type", () => {
    expect(inputFormDefinitionV1('"one" | 1 | true | false | null')).toMatchObject({
      ok: true,
      definition: {
        nodes: [
          { kind: "object" },
          {
            kind: "choice",
            options: ["one", "1", "true", "false", "null"],
            optionKinds: ["string", "number", "boolean", "boolean", "null"],
          },
        ],
      },
    });
  });

  it("refuses ordinary array and object literal shape mismatches", () => {
    expect(
      filled("form", "Form", {
        result: literal("{ note: string }"),
        multiline: literal(["note", false]),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "multiline",
      checker: "grammar",
    });
    const invalid: readonly import("@karst/nf-core").JsonValue[] = [
      [{ path: "value", label: 3 }],
      [{ path: "value", label: "Value", extra: true }],
    ];
    for (const labels of invalid) {
      expect(
        filled("form", "Form", { result: literal("string"), labels: literal(labels) }),
      ).toMatchObject({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "labels",
        checker: "grammar",
      });
    }
  });

  it.each(["[string, number]", "{ a: string } | { b: number }", "{ nested: [number] }"])(
    "refuses unsupported fields at fill time: %s",
    (source) => {
      expect(filled("form", "Form", { result: literal(source) })).toMatchObject({
        kind: "refused",
        code: "KST_FORM_FIELD_UNSUPPORTED",
        slot: "result",
        repair: { id: "use-supported-form-field" },
      });
    },
  );

  it("refuses unsupported types with its coded refusal, and ignores caller descriptor assertions", () => {
    expect(
      filled("form", "Form", {
        result: literal("UnknownReference"),
        definition: literal({ wrapped: false, nodes: [] }),
      }),
    ).toMatchObject({ kind: "refused", code: "KST_RESULT_TYPE_UNSUPPORTED", slot: "result" });
    const result = filled("form", "Form", {
      result: literal("string"),
      definition: literal({ wrapped: false, nodes: [] }),
    });
    if (result.kind !== "filled") throw new Error(JSON.stringify(result));
    expect(printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toContain(
      '"text"',
    );
  });

  it("refuses Wizard groups that omit or repeat top-level fields", () => {
    for (const steps of [
      [{ label: "Missing", fields: ["a"] }],
      [{ label: "Duplicate", fields: ["a", "a"] }],
    ]) {
      expect(
        filled("wizard", "Wizard", {
          result: literal("{ a: string; b: number }"),
          steps: literal(steps),
        }),
      ).toMatchObject({
        kind: "refused",
        code: "KST_WIZARD_STEPS_INVALID",
        slot: "steps",
        reason: "invalid-step-group",
      });
    }
  });
});
