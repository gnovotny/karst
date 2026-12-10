import { readFileSync } from "node:fs";
import { decode, deepEqualNode, encode, validateNode, type NormNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const nodes = (root: NormNode): readonly NormNode[] => [root, ...root.children.flatMap(nodes)];

async function roundtrip(source: string): Promise<NormNode> {
  const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  validateNode(module);
  expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
  const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(deepEqualNode(reparsed, module)).toBe(true);
  expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  return module;
}

describe("ordinary JSX callbacks inside platform templates", () => {
  test.each([
    ["item => ({ item })", "item => ({ item: item })", "PropRead"],
    ["item => { return { item }; }", "item => { return { item: item }; }", "PropRead"],
    [
      "item => [1].map(other => ({ item }))",
      "item => [1].map(other => ({ item: item }))",
      "PropRead",
    ],
    ["item => [1].map(item => ({ item }))", "item => [1].map(item => ({ item: item }))", "Ident"],
  ])(
    "preserves shorthand binding and canonical identity in %s",
    async (callback, expanded, valueKind) => {
      const source = (body: string) => `const root = <For each={[1]}>{${body}}</For>;`;
      const module = await roundtrip(source(callback));
      const explicit = await normalizeSource(source(expanded), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(deepEqualNode(module, explicit)).toBe(true);
      expect(module.id).toBe(explicit.id);
      const itemProperty = nodes(module).find(
        (node) => node.kind === "Prop" && node.atoms[0] === "item",
      );
      expect(itemProperty?.children[0]).toMatchObject({ kind: valueKind, atoms: ["item"] });
    },
  );

  test.each([
    "item => <span>{outer + item}</span>",
    "item => <>{outer + item}</>",
    "outer => <span>{outer}</span>",
    "item => <For each={[2]}>{inner => <span>{outer + item + inner}</span>}</For>",
  ])("keeps lexical callback parameters in %s", async (callback) => {
    const module = await roundtrip(`export function App() {
      return <For each={[1]}>{outer => <div>{[1].map(${callback})}</div>}</For>;
    }`);
    const ordinaryName = callback.startsWith("outer") ? "outer" : "item";
    expect(nodes(module)).toContainEqual(
      expect.objectContaining({ kind: "Ident", atoms: [ordinaryName] }),
    );
    if (ordinaryName === "item") {
      expect(
        nodes(module).some((node) => node.kind === "PropRead" && node.atoms[0] === "item"),
      ).toBe(false);
      expect(nodes(module)).toContainEqual(
        expect.objectContaining({ kind: "PropRead", atoms: ["outer"] }),
      );
    }
    if (callback.includes("inner")) {
      expect(nodes(module)).toContainEqual(
        expect.objectContaining({ kind: "PropRead", atoms: ["inner"] }),
      );
    }
  });

  test("retains a genuine block-bodied template and its nested ordinary callback", async () => {
    const module = await roundtrip(`export function App() {
      return <For each={[1]}>{outer => { return <div>{[1].map(item => <span>{outer + item}</span>)}</div>; }}</For>;
    }`);
    expect(nodes(module)).toContainEqual(
      expect.objectContaining({ kind: "PropRead", atoms: ["outer"] }),
    );
  });

  test.each(["run1", "run3"])(
    "admits the exact %s refused application through source, print and wire",
    async (run) => {
      // These immutable App candidates failed before the installed TypeScript gate.
      // This proves NF correspondence, not acceptance of unrelated authored types.
      const source = readFileSync(
        new URL(`./fixtures/template-callback-binders/${run}-App.tsx.txt`, import.meta.url),
        "utf8",
      );
      // Import statements are NF nodes; print reproduces them.
      await roundtrip(source);
    },
  );

  test("still rejects a genuine template binder forged as an Ident argument", async () => {
    const module = await normalizeSource(
      `const consume = (value: number) => value;
      export function App() { return <For each={[1]}>{outer => <span>{consume(outer)}</span>}</For>; }`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const forge = (node: NormNode): NormNode =>
      node.kind === "PropRead" && node.atoms[0] === "outer"
        ? { ...node, kind: "Ident" }
        : { ...node, children: node.children.map(forge) };
    expect(() => validateNode(forge(module))).toThrowError(
      /template binder occurrence in value position/,
    );
  });
});
