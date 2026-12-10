import { expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { decode, deepEqualNode, encode, validateNode, type NormNode } from "@karst/nf-core";
import { ComputedMethodProp, MethodProp } from "@karst/nf-core/nodes";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function fixpoint(source: string): Promise<NormNode> {
  const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(
    deepEqualNode(
      await normalizeSource(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
      graph,
    ),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(graph)), graph)).toBe(true);
  return graph;
}

test("object methods retain method syntax across canonical normalization", async () => {
  const source = "const receiver = { read() { return 3; } };";
  const normalized = await fixpoint(source);
  const printed = printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(printed).toContain("read()");
  expect(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).toEqual(
    normalized,
  );
});

test.each([
  'const receiver = { label: "receiver", read() { return this.label; } };',
  'const receiver = { ["read"](x = 1, ...rest: number[]) { return x + rest.length; } };',
  'const receiver = { "a-b"({ value }: { value: number }) { return value; }, 12() { return 12; }, __proto__() { return 3; } };',
  "const receiver = { read<T extends string>(value: T): T { return value; } };",
  "const receiver = { async read() { return await Promise.resolve(3); }, *values() { yield 3; }, async *later() { yield await Promise.resolve(4); } };",
])("object method signature and receiver have canonical wire identity: %s", async (source) => {
  const graph = await fixpoint(source);
  const object = graph.children[0]!.children[2]!;
  const methods = object.children.filter(
    (property) => MethodProp.is(property) || ComputedMethodProp.is(property),
  );
  expect(methods.length).toBeGreaterThan(0);
  expect(methods.every((property) => property.children.at(-1)?.atoms.length === 1)).toBe(true);
});

test("method syntax has distinct identity from a function-valued property", async () => {
  const method = await fixpoint("const receiver = { read() { return 3; } };");
  const property = await fixpoint("const receiver = { read: function() { return 3; } };");
  expect(method.id).not.toBe(property.id);
});

test.each([
  "const receiver = { read() { return super.read(); } };",
  "const receiver = { get value() { return 3; } };",
])("unsupported method body grammar remains coded: %s", async (source) => {
  await expect(
    normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test("object methods cannot silently become unindexed server operations", async () => {
  await expect(
    normalizeSource('const receiver = { async read() { "use server"; return 3; } };', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
});

test("wire method markers require anonymous callable bodies", async () => {
  const graph = await fixpoint("const receiver = { read() { return 3; } };");
  const method = graph.children[0]!.children[2]!.children[0]!;
  expect(() =>
    validateNode({
      ...method,
      children: [{ ...method.children[0]!, atoms: ["ordinary", "read"] }],
    }),
  ).toThrow("KST_MALFORMED_WIRE_INPUT");
  expect(() =>
    validateNode({
      ...method,
      children: [{ ...method.children[0]!, kind: "NumLit", atoms: ["3"], children: [] }],
    }),
  ).toThrow("KST_MALFORMED_WIRE_INPUT");
});
