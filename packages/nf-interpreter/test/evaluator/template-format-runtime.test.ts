/** Runtime half of the transform template-format contract; static refusals stay with transform. */
import { describe, expect, test } from "vitest";
import type { FilledTemplate } from "../../../nf-transform/src/template/fill";
import { copyStrictCrossingData, isInterpError } from "../../src/evaluator/index";
import { relaxedHarness } from "./relaxed-harness";
import {
  CASES,
  LOCALE_CASES,
  ROW,
  PAID,
  fillWith,
  placedText,
} from "../../../nf-transform/test/support/template-format-helpers";

describe("formatting helpers in template fills", () => {
  for (const [source, unpaid, paid] of CASES) {
    test(`${source} is covered and renders in the interpreted runtimes`, async () => {
      const result = fillWith(source);
      expect(result).toMatchObject({ kind: "filled", covered: true, uncovered: [] });
      const { verification, text } = placedText(result as FilledTemplate);
      expect(verification).toBe("trusted");
      for (const relaxed of [true, false]) {
        const harness = await relaxedHarness(text, {}, { relaxed });
        const row = (value: object): object => (relaxed ? value : copyStrictCrossingData(value));
        expect(harness.invoke((result as FilledTemplate).name, row(ROW))).toBe(unpaid);
        expect(harness.invoke((result as FilledTemplate).name, row(PAID))).toBe(paid);
      }
    });
  }
});

describe("locale helpers in template fills", () => {
  for (const [source, native] of LOCALE_CASES) {
    test(`${source} is covered in relaxed client code and renders with the viewer's locale`, async () => {
      const result = fillWith(source, "relaxed");
      expect(result).toMatchObject({ kind: "filled", covered: true, uncovered: [] });
      const { verification, text } = placedText(result as FilledTemplate);
      expect(verification).toBe("trusted");
      const relaxed = await relaxedHarness(text, {});
      expect(relaxed.invoke((result as FilledTemplate).name, PAID)).toBe(native(PAID));
    });
  }
  test("without a profile a locale fill is uncovered and validated directly; strict render throws KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    const result = fillWith(LOCALE_CASES[0]![0]);
    expect(result).toMatchObject({ kind: "filled", covered: false });
    expect((result as FilledTemplate).uncovered).toEqual([
      { slot: "format", reason: expect.stringContaining("only for relaxed client code") },
    ]);
    const { verification, text } = placedText(result as FilledTemplate);
    expect(verification).toBe("direct");
    const strict = await relaxedHarness(text, {}, { relaxed: false });
    const error = (() => {
      try {
        return strict.invoke((result as FilledTemplate).name, copyStrictCrossingData(PAID));
      } catch (thrown) {
        return thrown;
      }
    })();
    expect(isInterpError(error) && error.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
  });
});
