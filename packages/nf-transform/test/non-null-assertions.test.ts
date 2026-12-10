import { decode, deepEqualNode, encode, type NormNode } from "@karst/nf-core";
import { expect, test } from "vitest";
import { normalizeSource } from "./solid-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function fixpoint(source: string): Promise<NormNode> {
  const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), graph),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(graph)), graph)).toBe(true);
  return graph;
}

test("inline native handlers retain the observed non-null assertion", async () => {
  const graph = await fixpoint(
    "export function App(props: { editing: () => { id: string } | null; save: (id: string) => void }) { return <button onClick={() => props.save(props.editing()!.id)}>save</button>; }",
  );
  expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "props.editing()!.id",
  );
});

test.each([
  "value!.name",
  "(value ?? other)!.name",
  "value!()",
  "value!.method()",
  "value?.item!.name",
  "(value?.item)!.name",
  "value?.method!()",
  "value?.item![key]",
  "value!.item?.name",
  "value?.item!!.name",
  "value?.item!",
  "value?.item!!",
  "value?.[key]!",
  "value?.method()!",
  "(value?.item)!",
])("non-null assertion %s preserves canonical grouping and wire identity", async (expression) => {
  const graph = await fixpoint(`function read(value, other, key) { return ${expression}; }`);
  expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(expression);
});
