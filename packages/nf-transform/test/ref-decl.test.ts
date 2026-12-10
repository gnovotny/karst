import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { isEntityDecl } from "../src/decl-shape";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { entityStatementFromNorm } from "../src/statement-termination";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

function find(node: NormNode, kind: string): NormNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const hit = find(child, kind);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

describe("ordinary Solid refs", () => {
  test("ref() is an ordinary VarDecl call", async () => {
    const module = await normalizeSource("const handle = ref();\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(module.children[0]!.kind).toBe("VarDecl");
    expect(module.children[0]!.children[2]!.kind).toBe("Call");
  });

  test("identifier refs lower as ordinary Attr values", async () => {
    const module = await normalizeSource(
      "const handle = ref();\nconst root = <div ref={handle}>x</div>;\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const element = find(module, "Element")!;
    const attr = (Element.is(element) ? Element.attrs(element) : []).find(
      (child) => child.kind === "Attr" && child.atoms[0] === "ref",
    );
    expect(attr?.children[0]).toMatchObject({ kind: "Ident", atoms: ["handle"] });
    expect(find(module, "RefWire")).toBeUndefined();
  });

  test("callback refs preserve the one-parameter arrow", async () => {
    const module = await normalizeSource(
      "const root = <input ref={(element) => { element.focus(); }} />;\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const element = find(module, "Element")!;
    const ref = (Element.is(element) ? Element.attrs(element) : []).find(
      (child) => child.kind === "Attr" && child.atoms[0] === "ref",
    )!;
    expect(ref.children[0]!.kind).toBe("Arrow");
    expect(ref.children[0]!.children[0]!.children).toHaveLength(1);
  });

  test("ordinary ref attrs round-trip with stable normalized identity", async () => {
    const module = await normalizeSource(
      "const root = <input ref={(element) => { element.focus(); }} />;\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(module, reparsed)).toBe(true);
    expect(reparsed.id).toBe(module.id);
  });

  test.each([
    [
      "a forwarded prop",
      "export function Field(props: { ref?: (el: HTMLInputElement) => void }) { return <input ref={props.ref} />; }",
      "PropRead",
    ],
    [
      "a member",
      "const slots: { el?: HTMLDivElement } = {};\nexport function Box() { return <div ref={slots.el} />; }",
      "Member",
    ],
    [
      "a call",
      "function mk() { return (el: HTMLDivElement) => { el.focus(); }; }\nexport function Box() { return <div ref={mk()} />; }",
      "Call",
    ],
  ])("ref takes %s and round-trips", async (_label, source, kind) => {
    const module = await normalizeSource(`${source}\n`, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const element = find(module, "Element")!;
    const ref = (Element.is(element) ? Element.attrs(element) : []).find(
      (child) => child.kind === "Attr" && child.atoms[0] === "ref",
    )!;
    expect(ref.children[0]!.kind).toBe(kind);
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      module.id,
    );
  });

  const SETTER = (ref: string) =>
    [
      'import { createSignal } from "solid-js";',
      "function tagOf(set: (value: unknown) => void) { return (el: HTMLElement) => set(el); }",
      "export function Box() {",
      "  const [x, setX] = createSignal(0);",
      "  const [e, setE] = createSignal<unknown>(undefined);",
      `  return <div ref={${ref}} />;`,
      "}",
      "",
    ].join("\n");

  test.each(["setE", "tagOf(setE)", "(el) => setE(el)", "setE(1)", "setE(x())"])(
    "a ref that passes or invokes a setter admits: %s",
    async (ref) => {
      await expect(
        normalizeSource(SETTER(ref), { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toMatchObject({ kind: "Module" });
    },
  );

  test("a template binder as ref lowers as the binder's read and round-trips", async () => {
    const module = await normalizeSource(
      [
        'import { For } from "solid-js";',
        "export function List(props: { rows: ((el: HTMLElement) => void)[] }) {",
        "  return <For each={props.rows}>{(row) => <div ref={row} />}</For>;",
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("ref={row}");
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      module.id,
    );
  });

  test("duplicate ref attrs remain a coded JSX refusal", async () => {
    await expect(
      normalizeSource("const root = <input ref={(a) => {}} ref={(b) => {}} />;\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({ code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" });
  });

  test("relationship descriptors lower to a generated nullable reference field", async () => {
    const module = await normalizeSource(
      [
        'import { collection } from "karst/db";',
        'export const Company = collection("company", { name: { type: "text" } });',
        'export const Deal = collection("deal", { company: { type: "relationship", collection: "company" } });',
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const deal = module.children.find(
      (child) => isEntityDecl(child) && child.children[0]?.atoms[0] === "Deal",
    )!;
    expect(entityStatementFromNorm(deal)?.fields.companyId).toEqual({
      type: { kind: "reference", entity: "company" },
      optional: true,
    });
    expect(entityStatementFromNorm(deal)?.relations?.company).toEqual({
      kind: "relationship",
      target: "company",
      sourceField: "companyId",
      targetField: "id",
      required: false,
      unique: false,
    });
  });
});
