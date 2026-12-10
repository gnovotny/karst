import { expect, test } from "vitest";

import { expectCode, val } from "./helpers";

test("generic Call type arguments are not evaluated and do not change runtime arity", async () => {
  expect(
    await val(
      "const count: <T>(...args: T[]) => number = (...args) => args.length;\ncount<number>(1);",
    ),
  ).toBe(1);
  expect(
    await val("const identity: <T>(value: T) => T = (value) => value;\nidentity<string>(7);"),
  ).toBe(7);
});

test("optional generic ChainCall type arguments are not evaluated", async () => {
  expect(
    await val("const identity: <T>(value: T) => T = (value) => value;\nidentity?.<number>(2);"),
  ).toBe(2);
});

test("generic New erases type operands without changing constructor authority or arity", async () => {
  expect(await val('new Map<string, MissingType>([["a", 7]]).get("a");')).toBe(7);
  expect(await val("new Set<MissingType>().size;")).toBe(0);
  expect(
    await expectCode("new injected<MissingType>();", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      capabilities: {
        injected: function () {
          throw new Error("must not execute");
        },
      },
    }),
  ).toEqual(expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }));
});
