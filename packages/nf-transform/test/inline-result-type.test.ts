import type { DeclNode } from "@karst/nf-core";
import { describe, expect, it } from "vitest";
import { Module, TypeAliasDecl, TypeAnn } from "@karst/nf-core/nodes";
import { validateResultValue } from "@karst/server-operation";
import { parseInlineResultType, resolveResultType } from "../src/inline-result-type";
import { parseModuleToProto } from "../src/normalize";
import { reifyTypeNode } from "../src/transport-type";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";
import { resultTypeModules } from "./support/result-type-modules";

function contract(source: string) {
  const result = parseInlineResultType(source);
  if (!result.ok) throw new Error(result.reason);
  return result.contract;
}

describe("inline result type lowering", () => {
  it.each([
    ["string", { kind: "string" }],
    ["number", { kind: "number" }],
    ["boolean", { kind: "boolean" }],
    ["null", { kind: "null" }],
    ["Date", { kind: "date" }],
    ['"yes"', { kind: "literal", value: "yes" }],
    ["-3", { kind: "literal", value: -3 }],
    ["true", { kind: "literal", value: true }],
  ])("accepts %s", (source, expected) => {
    expect(contract(source)).toEqual(expected);
  });

  it("lowers nested objects, optional fields, unions, arrays and fixed tuples", () => {
    const result = contract(
      '{ items: { title: string; at?: Date }[]; choice: "yes" | "no"; pair: readonly [number, boolean]; note?: string }',
    );
    expect(result).toEqual({
      kind: "object",
      fields: {
        items: {
          kind: "array",
          element: {
            kind: "object",
            fields: { at: { kind: "date" }, title: { kind: "string" } },
            optional: ["at"],
          },
        },
        choice: {
          kind: "union",
          variants: [
            { kind: "literal", value: "yes" },
            { kind: "literal", value: "no" },
          ],
        },
        pair: { kind: "tuple", elements: [{ kind: "number" }, { kind: "boolean" }] },
        note: { kind: "string" },
      },
      optional: ["note"],
    });
    expect(Object.isFrozen(result)).toBe(true);
    if (result.kind !== "object") throw new Error("expected object");
    expect(Object.isFrozen(result.fields)).toBe(true);
    expect(
      validateResultValue(
        { items: [{ title: "a", at: new Date(42) }], choice: "yes", pair: [2, true] },
        result,
      ).ok,
    ).toBe(true);
  });

  it.each([
    "ImportedRecord",
    "Namespace.Record",
    "Array<string>",
    "Date<string>",
    "string & number",
    "{ [key: string]: number }",
    "() => string",
    "{ run(): string }",
    "unknown",
    "any",
    "undefined",
    "bigint",
    "1n",
    "[string?]",
    "[...string[]]",
    "[name: string]",
    "keyof { a: string }",
    "FormData",
    "URLSearchParams",
    "{ nested: FormData[] }",
    "",
    "{ a:",
    "string; type Other = number",
    "1e999",
  ])("returns a coded refusal for %s", (source) => {
    const result = parseInlineResultType(source);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.code).toBe("KST_RESULT_TYPE_UNSUPPORTED");
    expect(result.repair).toEqual({
      id: "use-inline-result-type",
      params: { reason: result.reason },
    });
  });

  it("preserves ordinary own fields named __proto__, constructor and prototype", () => {
    const result = contract('{ "__proto__": string; constructor: number; prototype?: boolean }');
    const input = JSON.parse('{"__proto__":"data","constructor":2}');
    const validation = validateResultValue(input, result);
    expect(validation.ok).toBe(true);
    if (!validation.ok) throw new Error("expected success");
    expect(Object.getOwnPropertyDescriptor(validation.value, "__proto__")?.value).toBe("data");
    expect(Object.getOwnPropertyDescriptor(validation.value, "constructor")?.value).toBe(2);
  });

  it.each(["FormData", "URLSearchParams"])(
    "server lowering retains %s while question results refuse it",
    (source) => {
      const { proto } = parseModuleToProto(`type Result = ${source};`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      if (!Module.is(proto)) throw new Error("expected module");
      const statement = Module.statements(proto)[0]!;
      if (!TypeAliasDecl.is(statement)) throw new Error("expected alias");
      expect(reifyTypeNode(TypeAnn.type(TypeAliasDecl.type(statement)) as DeclNode).ok).toBe(true);
      expect(parseInlineResultType(source).ok).toBe(false);
    },
  );
});

describe("project result type resolution", () => {
  const modules = resultTypeModules({
    "src/refund.ts": `
      import type { Detail as RefundDetail } from "./detail";
      type Reason = "damaged" | "late";
      export type RefundAnswer = { amount: number; reason: Reason; detail?: RefundDetail };
      export interface RefundInterface { amount: number; at: Date; reason: Reason }
      type LocalAnswer = { amount: number };
      export { LocalAnswer };
      export type Cycle = { next: Cycle };
      export type Bad = Missing;
      export type Native = FormData;
      export type Generic<T> = { value: T };
    `,
    "src/detail.ts": `export interface Detail { note: string; count: 42 }`,
    "src/other.ts": `export type Answer = string;`,
  });
  function resolved(source: string) {
    const result = resolveResultType(source, modules);
    if (!result.ok) throw new Error(result.reason);
    return result.contract;
  }

  it("follows an exported alias and nested local and imported references", () => {
    expect(resolved('import("src/refund").RefundAnswer')).toEqual({
      kind: "object",
      fields: {
        amount: { kind: "number" },
        reason: {
          kind: "union",
          variants: [
            { kind: "literal", value: "damaged" },
            { kind: "literal", value: "late" },
          ],
        },
        detail: {
          kind: "object",
          fields: { note: { kind: "string" }, count: { kind: "literal", value: 42 } },
        },
      },
      optional: ["detail"],
    });
    expect(resolved('{ answer: import("src/refund").RefundAnswer }').kind).toBe("object");
  });

  it("accepts interfaces and local export lists", () => {
    const value = { amount: 12, at: new Date(42), reason: "damaged" };
    expect(validateResultValue(value, resolved('import("src/refund").RefundInterface')).ok).toBe(
      true,
    );
    expect(resolved('import("src/refund").LocalAnswer')).toEqual({
      kind: "object",
      fields: { amount: { kind: "number" } },
    });
  });

  it("follows interface bases and explicit re-exports", () => {
    const answers = resultTypeModules({
      "src/answer.ts": `
      interface Base { id: number }
      export interface Answer extends Base { note?: string }
    `,
      "src/public.ts": 'export type { Answer } from "./answer"',
    });
    expect(resolveResultType('import("src/public").Answer', answers)).toEqual({
      ok: true,
      contract: {
        kind: "object",
        fields: { id: { kind: "number" }, note: { kind: "string" } },
        optional: ["note"],
      },
    });
  });

  it("refuses module-owned package subpaths and admits only canonical project modules", () => {
    const resultTypes = resultTypeModules({
      "src/answer.ts":
        'import type { Detail } from "some-package/subpath"; export type Answer = Detail',
      "src/indexed/index.ts": "export type Answer = number",
    });
    for (const path of ["src/answer", "src/indexed", "src/javascript.js"]) {
      expect(resolveResultType(`import("${path}").Answer`, resultTypes)).toMatchObject({
        ok: false,
        code: "KST_RESULT_TYPE_UNSUPPORTED",
      });
    }
    expect(resolveResultType('import("src/indexed/index.ts").Answer', resultTypes)).toEqual({
      ok: true,
      contract: { kind: "number" },
    });
  });

  it("refuses declarations shadowing Date", () => {
    for (const source of [
      'import Date from "some-package"; export type Answer = Date',
      "class Date {}; export type Answer = Date",
    ]) {
      expect(
        resolveResultType(
          'import("src/answer").Answer',
          resultTypeModules({ "src/answer.ts": source }),
        ),
      ).toMatchObject({ ok: false, code: "KST_RESULT_TYPE_UNSUPPORTED" });
    }
  });

  it.each([
    'import("src/refund").Cycle',
    'import("src/refund").Missing',
    'import("src/refund").Bad',
    'import("src/refund").Native',
    'import("src/refund").Generic<string>',
    'import("src/refund").Generic',
    'import("some-package").Answer',
    'import("@scope/package").Answer',
    'import("node_modules/package/index").Answer',
    'import("../../refund").RefundAnswer',
    'import("./src/refund").RefundAnswer',
    'import("src/not-found").Answer',
  ])("refuses %s with KST_RESULT_TYPE_UNSUPPORTED", (source) => {
    expect(resolveResultType(source, modules)).toMatchObject({
      ok: false,
      code: "KST_RESULT_TYPE_UNSUPPORTED",
    });
  });

  it("refuses bare names without guessing among project modules and names the import form", () => {
    expect(
      resolveResultType(
        "Answer",
        resultTypeModules({ "src/answer.ts": "export type Answer = number" }),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_RESULT_TYPE_UNSUPPORTED",
      reason: expect.stringContaining('import("src/refund").RefundAnswer'),
    });
  });

  it("copies and freezes the lowered contract against subsequent module edits", () => {
    const answer = (source: string) => {
      const result = resolveResultType(
        'import("src/answer").Answer',
        resultTypeModules({ "src/answer.ts": source }),
      );
      if (!result.ok) throw new Error(result.reason);
      return result.contract;
    };
    const first = answer("export type Answer = { amount: number }");
    const second = answer("export type Answer = { amount: string }");
    expect(validateResultValue({ amount: 2 }, first).ok).toBe(true);
    expect(validateResultValue({ amount: 2 }, second).ok).toBe(false);
    expect(Object.isFrozen(first)).toBe(true);
    if (first.kind !== "object") throw new Error("expected object");
    expect(Object.isFrozen(first.fields)).toBe(true);
  });
});
