import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { jsxConfidenceRefusals } from "../../src/record/jsx-confidence";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function refusals(expression: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/App.tsx",
        source: `export function App() { function read() { return 1; } const value = ${expression}; return <main>{value}</main>; }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const file = project.files[0]!;
  return jsxConfidenceRefusals(file.nf, file.imports, () => true);
}

test("sequence literal confidence uses its right value through surrounding conditions", async () => {
  expect(await refusals(`(1, 0) ? "unused" : "shown"`)).toEqual([]);
  expect(await refusals(`(1, (2, "shown"))`)).toEqual([]);
});

test("sequence confidence does not silently bake a computed discarded operand", async () => {
  // Installed Babel evaluates SequenceExpression confidence from its final
  // operand alone. The existing program confidence fence must see that fold.
  expect(await refusals(`(read(), "shown")`)).toMatchObject([
    { kind: "jsx-compiler-fold", binding: "," },
  ]);
  expect(await refusals(`(1, read())`)).toEqual([]);
});

test("a regex literal is not confident to either model, so it needs no refusal", async () => {
  for (const expression of ["/a/", "/a/.source", '/a/i.test("A") ? 1 : 2']) {
    expect(await refusals(expression), expression).toEqual([]);
  }
});

test("bitwise, shift and `~` folds agree with the compiler's evaluation", async () => {
  for (const expression of ["~5", "6 & 3", "6 | 3", "6 ^ 3", "1 << 4", "-64 >> 2", "-1 >>> 28"]) {
    expect(await refusals(expression), expression).toEqual([]);
  }
});

test("a folded `~` value decides which branch the compiler takes", async () => {
  // `~0` is -1: the compiler takes `read()`, as unconfident as the evaluator's judgement.
  expect(await refusals(`~0 ? read() : "b"`)).toEqual([]);
  // `~-1` is 0: the compiler bakes `"b"`, which the evaluator does not fold.
  expect(await refusals(`~-1 ? read() : "b"`)).toMatchObject([
    { kind: "jsx-compiler-fold", binding: "?:" },
  ]);
});

test("a folded `**` value decides which branch the compiler takes", async () => {
  expect(await refusals("2 ** 3 ** 2")).toEqual([]);
  // `2 ** 0` is 1: the compiler takes `read()`; `0 ** 2` is 0: it bakes `"b"`.
  expect(await refusals(`2 ** 0 ? read() : "b"`)).toEqual([]);
  expect(await refusals(`0 ** 2 ? read() : "b"`)).toMatchObject([
    { kind: "jsx-compiler-fold", binding: "?:" },
  ]);
});
