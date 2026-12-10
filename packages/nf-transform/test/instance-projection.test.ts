import { describe, expect, it } from "vitest";
import { makeNode, instanceRecordAtomsV1 } from "@karst/nf-core";
import { normalizeProjectModulesSync } from "../src/project";
import {
  instanceDeclarationProjectionV1,
  withFilledTemplateInstanceV1,
} from "../src/instance-projection";
import { fillTemplate } from "../src/template/fill";
import { prepareTemplate } from "../src/template/prepare";
import { isTrustedNfOperandV1 } from "../src/nf-operations/trusted";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const declaration = (source: string) =>
  normalizeProjectModulesSync([{ path: "src/code.tsx", source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  }).files[0]!.nf.children[0]!;

describe("instance code projection", () => {
  it("abstracts self names and export visibility but preserves code and lexical shadows", () => {
    const a = declaration(
      "export function First(n: number): number { return n ? First(n - 1) : 0; }",
    );
    const b = declaration("function Second(n: number): number { return n ? Second(n - 1) : 0; }");
    expect(instanceDeclarationProjectionV1(a, "$root").id).toBe(
      instanceDeclarationProjectionV1(b, "$root").id,
    );
    const shadowA = declaration("export function First(First: number): number { return First; }");
    const shadowB = declaration("export function Second(First: number): number { return First; }");
    expect(instanceDeclarationProjectionV1(shadowA, "$root").id).toBe(
      instanceDeclarationProjectionV1(shadowB, "$root").id,
    );
    expect(
      instanceDeclarationProjectionV1(
        declaration("function Second(n: number): number { return n ? Second(n - 1) : 1; }"),
        "$root",
      ).id,
    ).not.toBe(instanceDeclarationProjectionV1(a, "$root").id);
  });

  it("abstracts type declaration names", () => {
    for (const [a, b] of [
      ["export type First = { value: number };", "type Second = { value: number };"],
      ["export interface First { value: number }", "interface Second { value: number }"],
      ["export type First = { next?: First };", "type Second = { next?: Second };"],
      ["export type First<First> = { next: First };", "type Second<First> = { next: First };"],
    ]) {
      expect(instanceDeclarationProjectionV1(declaration(a!), "$root").id).toBe(
        instanceDeclarationProjectionV1(declaration(b!), "$root").id,
      );
    }
  });

  it("marks the root and both uses of a keyed child without losing fill trust", () => {
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/parent.tsx",
          source:
            'import { hole } from "karst/templates"; export function Parent() { return <div>{hole<JSX.Element>("child")}{hole<JSX.Element>("child")}</div>; }',
        },
        {
          path: "src/child.tsx",
          source: "export function Child() { const count: number = 0; return <b>{count}</b>; }",
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    ).files;
    const parent = prepareTemplate(files[1]!, "Parent");
    const child = prepareTemplate(files[0]!, "Child");
    if (!parent.ok || !child.ok) throw new Error("fixture preparation refused");
    const filled = fillTemplate(
      parent.table,
      { child: { kind: "child-template", key: "c:stable", table: child.table, fills: {} } },
      { program: null, instanceKey: "one" },
    );
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const record = {
      id: "i:one",
      item: "project:src/parent.tsx#Parent",
      version: `v:${"a".repeat(32)}`,
      seal: `b3:${"b".repeat(32)}`,
      fills: {},
    };
    const marked = withFilledTemplateInstanceV1(filled, record);
    expect(marked.declarations.map((member) => [member.key, member.use])).toEqual([
      ["c:stable", 0],
      ["c:stable", 1],
    ]);
    expect(isTrustedNfOperandV1(marked.operand)).toBe(true);
    expect(instanceDeclarationProjectionV1(marked.declaration, "$root")).toEqual(
      instanceDeclarationProjectionV1(filled.declaration, "$root"),
    );
    expect(makeNode("Instance", instanceRecordAtomsV1(record), []).kind).toBe("Instance");
    expect(
      isTrustedNfOperandV1(
        withFilledTemplateInstanceV1(
          { ...filled, operand: { kind: "nf", nodes: [filled.declaration] } },
          record,
        ).operand,
      ),
    ).toBe(false);
  });
});
