import { describe, expect, test } from "vitest";

import { BINARY_OPS, FUEL_SURCHARGE } from "@karst/nf-core";

import { isInterpError, PACKAGE_NAME } from "../../src/evaluator/index";
import { makeStdlib } from "../../src/evaluator/stdlib";
import { expectCode, fuelOf, val } from "./helpers";
import { caught, relaxedHarness } from "./relaxed-harness";

test("@karst/nf-interpreter/evaluator smoke", () => {
  expect(PACKAGE_NAME).toBe("@karst/nf-interpreter/evaluator");
});

// The strict table serves the host engine's power and logarithm functions, as `**` does.
test("the strict Math table holds pow, exp, log, log2, log10, cbrt and hypot", () => {
  const math = makeStdlib().Math as Record<string, unknown>;
  for (const name of ["pow", "exp", "log", "log2", "log10", "cbrt", "hypot"] as const) {
    expect(math[name]).toBe(Math[name]);
  }
  expect(BINARY_OPS.has("**")).toBe(true);
});

describe("spread evaluation — array, object, call", () => {
  test("[...xs, 1] splices the iterable then the trailing element", async () => {
    expect(await val("const xs = [2, 3];\n[...xs, 1];")).toEqual([2, 3, 1]);
  });

  test("{ ...todo, pending: true } copies own keys then applies the later property", async () => {
    expect(
      await val('const todo = { title: "x", pending: false };\n({ ...todo, pending: true });'),
    ).toEqual({
      title: "x",
      pending: true,
    });
  });

  test("f(...args) splices the iterable into the argument list", async () => {
    expect(
      await val("const f = (a, b, c) => a + b + c;\nconst args = [1, 2];\nf(...args, 3);"),
    ).toBe(6);
  });

  test("spread of a non-iterable in array position is KST_INTERPRETED_FORM_UNSUPPORTED and names iterable", async () => {
    const err = (await expectCode(
      "const xs = 1;\n[...xs];",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as { message?: string };
    expect(err.message, "must name the rule, not only the code").toMatch(/not iterable/);
    // Uncaught, the catchable TypeError reports its coded origin at the spread.
    expect(isInterpError(err) && err.nodeKind).toBe("Spread");
  });

  test("a caught non-iterable spread is a TypeError", async () => {
    expect(
      await val("let seen;\ntry { [...null]; } catch (e) { seen = [e.name, e.message]; }\nseen;"),
    ).toEqual(["TypeError", "null is not iterable"]);
  });

  test("a member read of null or undefined is a catchable TypeError, uncaught KST_INTERPRETED_FORM_UNSUPPORTED at the read", async () => {
    expect(await val("let r;\ntry { null.x; } catch (e) { r = [e.name, e.message]; }\nr;")).toEqual(
      ["TypeError", "Cannot read properties of null (reading 'x')"],
    );
    expect(
      await val("let r;\ntry { const u = undefined; u.y; } catch (e) { r = e.name; }\nr;"),
    ).toBe("TypeError");
    const err = await expectCode("null.x;", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("Member");
    expect((err as { message?: string }).message).toMatch(/cannot read property x of null/);
  });

  test("reduce of an empty array without an initial value is a catchable TypeError", async () => {
    expect(
      await val(
        "let r;\ntry { [].reduce((a, b) => a); } catch (e) { r = [e.name, e.message]; }\nr;",
      ),
    ).toEqual(["TypeError", "Reduce of empty array with no initial value"]);
    expect(await val("[].reduce((a, b) => a + b, 7);")).toBe(7);
    const err = await expectCode("[].reduce((a, b) => a);", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("Call");
  });

  test("toISOString on an invalid Date is a catchable RangeError", async () => {
    expect(
      await val("let r;\ntry { new Date(NaN).toISOString(); } catch (e) { r = e.name; }\nr;"),
    ).toBe("RangeError");
    const err = await expectCode(
      "new Date(NaN).toISOString();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    );
    expect(isInterpError(err) && err.nodeKind).toBe("Call");
  });

  test("Object.fromEntries of a non-iterable or a primitive entry is a catchable TypeError", async () => {
    expect(await val("let r;\ntry { Object.fromEntries(5); } catch (e) { r = e.name; }\nr;")).toBe(
      "TypeError",
    );
    expect(
      await val("let r;\ntry { Object.fromEntries([1]); } catch (e) { r = e.name; }\nr;"),
    ).toBe("TypeError");
    const notIterable = await expectCode(
      "Object.fromEntries(5);",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    );
    expect(isInterpError(notIterable) && notIterable.nodeKind).toBe("Call");
    const entry = await expectCode("Object.fromEntries([1]);", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((entry as { message?: string }).message).toMatch(/entries must be objects/);
    // Native iterates a string, so it stays a Karst refusal.
    await expectCode('Object.fromEntries("ab");', "KST_INTERPRETED_FORM_UNSUPPORTED");
  });

  test("an imported binding that is not a function is a catchable TypeError", async () => {
    const harness = await relaxedHarness(
      `
        import { count } from "app-state";
        export function caught() { try { count(); return "none"; } catch (e) { return e.name; } }
        export function uncaught() { return count(); }
      `,
      { count: 5 },
      { relaxed: false },
    );

    expect(harness.invoke("caught")).toBe("TypeError");
    const error = caught(() => harness.invoke("uncaught"));
    expect(isInterpError(error) && error.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(error) && error.nodeKind).toBe("Call");
  });

  test("new Set(null) and new Map(null) are empty, as natively", async () => {
    expect(await val("[new Set(null).size, new Map(null).size];")).toEqual([0, 0]);
  });

  test("an imported array iterates as its value", async () => {
    const harness = await relaxedHarness(
      `
        import { items } from "app-state";
        export function loop() { const out: number[] = []; for (const x of items) out.push(x); return out; }
        export function spread() { const [first] = items; return [first, ...items, new Set(items).size]; }
      `,
      { items: [1, 2, 3] },
      { relaxed: false },
    );

    expect(harness.invoke("loop")).toEqual([1, 2, 3]);
    expect(harness.invoke("spread")).toEqual([1, 1, 2, 3, 3]);
  });

  test("object spread later-wins: { ...a, x: 1 } keeps the explicit property", async () => {
    expect(await val("const a = { x: 0, y: 2 };\n({ ...a, x: 1 });")).toEqual({ x: 1, y: 2 });
  });

  test("object spread later-wins: { x: 1, ...a } lets the spread overwrite", async () => {
    expect(await val("const a = { x: 0, y: 2 };\n({ x: 1, ...a });")).toEqual({ x: 0, y: 2 });
  });

  test("empty spread and nested spread splice nothing extra", async () => {
    expect(await val("[...[]];")).toEqual([]);
    expect(await val("({ ...{} });")).toEqual({});
    expect(await val("[...[...[1]], 2];")).toEqual([1, 2]);
  });

  test("f(a, ...xs, b) splices in the middle", async () => {
    expect(
      await val("const f = (a, b, c) => [a, b, c];\nconst xs = [2];\nf(1, ...xs, 3);"),
    ).toEqual([1, 2, 3]);
  });

  test("method call accepts a spliced argument list", async () => {
    expect(await val("const xs = [1];\nxs.push(...[2, 3]);\nxs;")).toEqual([1, 2, 3]);
  });

  test("spread operands evaluate left-to-right before later elements", async () => {
    expect(
      await val(
        [
          "const log = [];",
          "const left = () => { log.push(1); return [10]; };",
          "const right = () => { log.push(2); return 20; };",
          "[...left(), right(), log];",
        ].join("\n"),
      ),
    ).toEqual([10, 20, [1, 2]]);
  });

  test("{...null} and {...undefined} are no-ops", async () => {
    expect(await val("({ ...null, x: 1 });")).toEqual({ x: 1 });
    expect(await val("({ ...undefined, x: 1 });")).toEqual({ x: 1 });
  });

  test('[..."ab"] splices code points', async () => {
    expect(await val('[..."ab"];')).toEqual(["a", "b"]);
  });

  test("spreading a frozen input copies elements; the input stays frozen", async () => {
    expect(await val("[...xs];", { inputs: { xs: [1, 2, 3] } })).toEqual([1, 2, 3]);
    const err = (await expectCode("xs.push(4);", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { xs: [1, 2, 3] },
    })) as { message?: string };
    expect(err.message).toMatch(/frozen/);
  });

  test("[...null] names null, not object", async () => {
    const err = (await expectCode("[...null];", "KST_INTERPRETED_FORM_UNSUPPORTED")) as {
      message?: string;
    };
    expect(isInterpError(err)).toBe(true);
    expect(err.message).toMatch(/null is not iterable/);
    expect(err.message).not.toMatch(/object is not iterable/);
  });

  test("Closure / MethodRef / host function contribute no own keys (JS {...fn} is {})", async () => {
    expect(await val("function f(a) { return a; }\nObject.keys({ ...f });")).toEqual([]);
    expect(await val("Object.keys({ ...Object.keys });")).toEqual([]);
    expect(await val("const xs = [1, 2, 3];\nObject.keys({ ...xs.push });")).toEqual([]);
    // Live-handle pin: spreading a method must not expose the original array.
    expect(
      await val(
        [
          "const xs = [1, 2, 3];",
          "const leaked = { ...xs.push };",
          "if (leaked.receiver) leaked.receiver.push(9);",
          "xs;",
        ].join("\n"),
      ),
    ).toEqual([1, 2, 3]);
  });

  test("spread fuel grows with spliced length (iter-step per element)", async () => {
    const spreadFuel = (n: number) =>
      fuelOf("[...xs];", { inputs: { xs: Array.from({ length: n }, (_, i) => i) } });
    const fuel20 = await spreadFuel(20);
    const fuel200 = await spreadFuel(200);
    expect(fuel200 - fuel20).toBe((200 - 20) * FUEL_SURCHARGE.iterStep);
    const objFuel = (n: number) => {
      const src: Record<string, number> = {};
      for (let i = 0; i < n; i++) src[`k${i}`] = i;
      return fuelOf("({ ...xs });", { inputs: { xs: src } });
    };
    const obj20 = await objFuel(20);
    const obj200 = await objFuel(200);
    expect(obj200 - obj20).toBe((200 - 20) * FUEL_SURCHARGE.iterStep);
    // Call position is charged by the same splice, but pinning it separately
    // stops a later refactor from keeping the charge only in
    // `copyOwnEnumerable` and leaving `f(...xs)` free.
    const callFuel = (n: number) =>
      fuelOf("function f(a) { return 0; }\nf(...xs);", {
        inputs: { xs: Array.from({ length: n }, (_, i) => i) },
      });
    const call20 = await callFuel(20);
    const call200 = await callFuel(200);
    expect(call200 - call20).toBe((200 - 20) * FUEL_SURCHARGE.iterStep);
  });
});
