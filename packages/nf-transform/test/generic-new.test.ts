import { decode, deepEqualNode, encode, type NormNode } from "@karst/nf-core";
import { callParts } from "./support/node-parts";
import { expect, test } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

function nodes(root: NormNode): NormNode[] {
  return [root, ...root.children.flatMap(nodes)];
}

test.each([
  "new Map<string, number>()",
  'new Map<string, number>([["stock", 3]])',
  "new Map<string, number>",
  "new Set<number>([1, 2])",
  "new (factory())<string>(argument())",
  "new (factory().Constructor)<string>(argument())",
  "new (factory()[key])<string>(argument())",
])("generic constructor %s preserves source and wire identity", async (expression) => {
  const graph = await normalizeSource(
    `export function construct(factory, argument) { return ${expression}; }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), graph),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(graph)), graph)).toBe(true);
  const construct = nodes(graph).find((node) => node.kind === "New")!;
  const parts = callParts(construct)!;
  expect(parts.typeArguments.length).toBeGreaterThan(0);
  expect(parts.runtimeArguments.some((node) => node.kind === "TypeAnn")).toBe(false);
  expect(printed).toContain(expression.endsWith(">") ? `${expression}()` : expression);
});

test("untyped construction also preserves a call-derived callee", async () => {
  const graph = await normalizeSource("function construct(factory) { return new (factory())(); }", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(printed).toContain("new (factory())()");
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), graph),
  ).toBe(true);
});

test("constructor type arguments affect identity without changing untyped layout", async () => {
  const plain = await normalizeSource("function construct() { return new Map(); }", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const typed = await normalizeSource(
    "function construct() { return new Map<string, number>(); }",
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const reordered = await normalizeSource(
    "function construct() { return new Map<number, string>(); }",
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const constructor = nodes(plain).find((node) => node.kind === "New")!;
  expect(constructor.children.map((node) => node.kind)).toEqual(["Ident", "Missing"]);
  expect(typed.id).not.toBe(plain.id);
  expect(typed.id).not.toBe(reordered.id);
});
