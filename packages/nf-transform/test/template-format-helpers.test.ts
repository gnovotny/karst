/** Static template formatting coverage and refusal checks; runtime checks live in nf-interpreter. */
import { describe, expect, test } from "vitest";
import type { FilledTemplate } from "../src/template/fill";
import { LOCALE_CASES, SERVER_TABLE, fillWith } from "./support/template-format-helpers";

describe("formatting helpers in template fills", () => {
  test("a helper on the wrong receiver or an unnarrowed nullable refuses KST_TEMPLATE_FILL_TYPE_MISMATCH", () => {
    expect(fillWith("(row) => row.amount.toISOString()")).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "format",
      checker: "grammar",
      reason: "property 'toISOString' does not exist on type 'number'",
    });
    expect(fillWith("(row) => row.due.toFixed(2)")).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      checker: "grammar",
    });
    expect(fillWith("(row) => row.paidAt.toISOString()")).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      reason: "object is possibly 'null' when calling 'toISOString'",
    });
  });

  test("computed digits and a locale call outside the helper forms are outside the grammar, so uncovered", () => {
    for (const source of [
      "(row) => row.amount.toLocaleString()",
      "(row) => row.amount.toFixed(row.amount)",
    ]) {
      const result = fillWith(source);
      expect(result).toMatchObject({ kind: "filled", covered: false });
      expect((result as FilledTemplate).uncovered).toEqual([
        { slot: "format", reason: expect.stringContaining("outside the template grammar") },
      ]);
    }
  });
});

/**
 * Locale helpers need the viewer's locale. At a client site of a relaxed module they are in the
 * grammar, so the fill is covered and renders with the viewer's `Intl` in the relaxed interpreter.
 * The strict interpreter has no locale formatting (it throws KST_INTERPRETED_FORM_UNSUPPORTED at render), and a server site
 * has no viewer, so both refuse KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED before anything is placed.
 */
describe("locale helpers in template fills", () => {
  for (const [source] of LOCALE_CASES) {
    test(`${source} refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED in a strict module`, () => {
      expect(fillWith(source, "strict")).toEqual({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
        slot: "format",
        runtime: "strict",
        helper: expect.stringMatching(/^toLocale/u),
        reason: expect.stringContaining("strict interpreter"),
      });
    });
  }

  test("a locale call outside the helper forms refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED in a strict module too", () => {
    expect(fillWith("(row) => row.amount.toLocaleString()", "strict")).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
      runtime: "strict",
      helper: "toLocaleString",
    });
  });

  test("a locale fill at a server site refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED under every profile", () => {
    const source = '(amount) => amount.toLocaleString(undefined, { style: "percent" })';
    for (const profile of ["relaxed", "strict", undefined] as const) {
      expect(fillWith(source, profile, SERVER_TABLE)).toEqual({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
        slot: "format",
        runtime: "server",
        helper: "toLocaleString",
        reason: expect.stringContaining('"use server"'),
      });
    }
  });

  test("a fill without a locale helper is unaffected by the profile and the site", () => {
    for (const profile of ["relaxed", "strict", undefined] as const) {
      expect(fillWith("(row) => row.amount.toFixed(2)", profile)).toMatchObject({
        kind: "filled",
        covered: true,
        uncovered: [],
      });
      expect(fillWith("(amount) => amount.toFixed(2)", profile, SERVER_TABLE)).toMatchObject({
        kind: "filled",
        covered: true,
        uncovered: [],
      });
    }
  });
});
