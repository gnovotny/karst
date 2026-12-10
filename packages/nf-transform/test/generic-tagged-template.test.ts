import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { decode, deepEqualNode, encode, validateNode, type NormNode } from "@karst/nf-core";
import { TaggedTemplate } from "@karst/nf-core/nodes";
import { expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const nodes = (root: NormNode): readonly NormNode[] => [root, ...root.children.flatMap(nodes)];

/** The tagged template in `root` and its type-argument texts, in order. */
const taggedTemplate = (root: NormNode) => {
  const tagged = nodes(root).find(TaggedTemplate.is);
  if (tagged === undefined) throw new Error("no TaggedTemplate in the graph");
  return { tagged, typeArgs: TaggedTemplate.typeArgs(tagged).map(typeText) };
};

async function roundtrip(source: string): Promise<NormNode> {
  const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), graph),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(graph)), graph)).toBe(true);
  return graph;
}

test("the exact refused dashboard retains its SQL type argument through source, print and wire", async () => {
  // The dashboard's declared return type is independently incorrect. This
  // proves NF correspondence, not acceptance by the installed TypeScript gate.
  const source = readFileSync(
    new URL("./fixtures/generic-tagged-template/run1-operations.tsx.txt", import.meta.url),
    "utf8",
  );
  const graph = await roundtrip(source);
  const { tagged, typeArgs } = taggedTemplate(graph);
  expect(typeArgs).toEqual(["number"]);
  expect(tagged.atoms).toEqual([]);
  expect(tagged.children.map((node) => node.kind)).toEqual(["Ident", "TypeArgs", "TemplateLit"]);
  expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "sql<number>`sum(${orders.total})`",
  );
});

test("type imports and ordered type arguments remain canonical identity", async () => {
  const source =
    'import type { Row } from "./row";\nasync function run(sql) { "use server"; return sql<Row, readonly Row[]>`select 1`; }';
  const graph = await roundtrip(source);
  expect(taggedTemplate(graph).typeArgs).toEqual(["Row", "readonly Row[]"]);
  expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    'import type { Row } from "./row";',
  );
  expect(
    (
      await normalizeSource(source.replace("Row, readonly Row[]", "readonly Row[], Row"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      })
    ).id,
  ).not.toBe(graph.id);
  const plain = await normalizeSource(
    'async function run(sql) { "use server"; return sql`select 1`; }',
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const untyped = taggedTemplate(plain);
  expect(untyped.typeArgs).toEqual([]);
  expect(untyped.tagged.children.map((node) => node.kind)).toEqual([
    "Ident",
    "Missing",
    "TemplateLit",
  ]);
  expect(
    (
      await normalizeSource(
        'async function run(sql) { "use server"; return sql<number>`select 1`; }',
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      )
    ).id,
  ).not.toBe(plain.id);
});

test("typed tags preserve native receiver and substitution evaluation order", async () => {
  const source =
    'export function run(receiver, record) { "use server"; return receiver.tag<number, string>`before ${record("first")} between ${record("second")} after`; }';
  const graph = await roundtrip(source);
  const execute = (text: string) => {
    const trace: string[] = [];
    const exports: { run?: (receiver: object, record: (value: string) => string) => unknown } = {};
    const receiver = {
      tag(this: unknown, strings: TemplateStringsArray, ...values: string[]) {
        trace.push(this === receiver ? "receiver" : "wrong receiver");
        return { cooked: [...strings], raw: [...strings.raw], values };
      },
    };
    const js = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    runInNewContext(js, { exports });
    const result = exports.run!(receiver, (value) => {
      trace.push(value);
      return value;
    });
    return { result, trace };
  };
  const expected = execute(source);
  expect(expected.trace).toEqual(["first", "second", "receiver"]);
  expect(execute(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }))).toEqual(
    expected,
  );
});

test("tag atoms refuse structural admission", async () => {
  // Type arguments are `TypeAnn` children; their text grammar is TypeAnn's, as for a Call.
  const graph = await normalizeSource(
    'async function run(sql) { "use server"; return sql<number>`select 1`; }',
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const { tagged } = taggedTemplate(graph);
  expect(() => validateNode({ ...tagged, atoms: [""] })).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test.each([
  "function run(sql) { return sql<number>`select 1`; }",
  'async function run(sql) { "use server"; return sql<number>`line\\n`; }',
])("typed tags retain existing placement and raw-string refusals: %s", async (source) => {
  await expect(
    normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});
