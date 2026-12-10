import { expect, test } from "vitest";
import { Interpreter } from "../../src/evaluator/index";
import { nf } from "./helpers";

test.each(["", '"use server";'])(
  "optional named slots bind undefined without changing function length (%s)",
  async (marker) => {
    const root = await nf(`function inspectSlot(input, optional?: string) {
    ${marker}
    return [input.value, optional ?? "omitted", inspectSlot.length];
  }
  inspectSlot;`);
    const interpreter = new Interpreter();
    const closure = interpreter.run(root, { budgetKind: "handler" }).value;
    expect(
      interpreter.callClosure(closure, [{ value: 1 }], { budgetKind: "handler" }).value,
    ).toEqual([1, "omitted", 2]);
    expect(
      interpreter.callClosure(closure, [{ value: 1 }, undefined], { budgetKind: "handler" }).value,
    ).toEqual([1, "omitted", 2]);
    expect(
      interpreter.callClosure(closure, [{ value: 1 }, "supplied"], { budgetKind: "handler" }).value,
    ).toEqual([1, "supplied", 2]);
  },
);

test("ordinary optional helpers retain default and rest binding", async () => {
  const interpreter = new Interpreter();
  const closure = interpreter.run(
    await nf(`function inspect(value?: string, fallback = "default", ...rest: string[]) {
    return [value ?? null, fallback, rest, inspect.length];
  }
  inspect;`),
    { budgetKind: "handler" },
  ).value;
  for (const [args, expected] of [
    [[], [null, "default", [], 1]],
    [[undefined], [null, "default", [], 1]],
    [
      ["value", undefined, "tail"],
      ["value", "default", ["tail"], 1],
    ],
    [
      ["value", "given", "a", "b"],
      ["value", "given", ["a", "b"], 1],
    ],
  ] as const) {
    expect(interpreter.callClosure(closure, [...args], { budgetKind: "handler" }).value).toEqual(
      expected,
    );
  }
});

test("optional slots retain frozen crossing and injected-only authority", async () => {
  const interpreter = new Interpreter();
  const writer = interpreter.run(
    await nf(`function write(input?: {value: number}) {
    "use server";
    if (input) input.value = 2;
    return true;
  }
  write;`),
    { budgetKind: "handler" },
  ).value;
  const input = { value: 1 };
  expect(() => interpreter.callClosure(writer, [input], { budgetKind: "handler" })).toThrow(
    /KST_FROZEN_VALUE_MUTATED/,
  );
  expect(input.value).toBe(1);
  const reader = interpreter.run(
    await nf(`function read(input?: string) {
    "use server"; return fetch(input ?? "url");
  }
  read;`),
    { budgetKind: "handler" },
  ).value;
  expect(() => interpreter.callClosure(reader, [], { budgetKind: "handler" })).toThrow(
    /KST_UNBOUND_IDENTIFIER_AT_RUNTIME/,
  );
});
