import { expect, test } from "vitest";
import { decode, deepEqualNode, encode } from "@karst/nf-core";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

test.each([
  'const value = "outer"; { const value = "inner"; { const deeper = value; } }',
  'function read() { let result = "outer"; { const value = "inner"; result = value; } return result; }',
  'export function App() { const value = "outer"; { const value = "inner"; } return <main>{value}</main>; }',
  "function read() { while (true) { { break; } } { return 3; } }",
])("standalone blocks preserve canonical source and wire identity: %s", async (source) => {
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
});

test("the originally refused method receiver statement block normalizes faithfully", async () => {
  const source = `import { first, second } from "pkg";
export function App() {
 const methods = {change() {this.run = second;}};
 {
  const receiver = {run: first, change: methods.change};
  receiver.change(); receiver.run();
 }
 return <main/>;
}
`;
  const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const body = graph.children.find((node) => node.kind === "ComponentDecl")!.children[2]!;
  expect(body.children.map((node) => node.kind)).toEqual(["VarDecl", "Block", "Return"]);
  expect(
    deepEqualNode(
      await normalizeSource(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
      graph,
    ),
  ).toBe(true);
});
