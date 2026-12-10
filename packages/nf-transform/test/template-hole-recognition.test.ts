/** Hole recognition over NF produced by the real normalizer. */
import { describe, expect, test } from "vitest";
import {
  holeCallName,
  holeImportFacts,
  walkLexicalScopes,
  type HoleCallName,
  type HoleSpec,
} from "@karst/nf-core";

import type { HoleSpec as CatalogHoleSpec } from "../../catalog/src/templates/hole";
import { normalizeProjectModules } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** Exact type equality; a drift between the catalog marker's spec and nf-core's fails `tsc`. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const catalogSpecMatchesSchema: Equal<CatalogHoleSpec, HoleSpec> = true;

const VEHICLE = { admitsVehicleSpecifier: () => true };

async function classify(
  files: ReadonlyArray<{ path: string; source: string }>,
  path = "app/main.tsx",
) {
  const project = await normalizeProjectModules([...files], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...VEHICLE,
  });
  const file = project.files.find((candidate) => candidate.path === path)!;
  const facts = holeImportFacts(file.imports);
  const found: HoleCallName[] = [];
  walkLexicalScopes(file.nf, (node, bound) => {
    if (node.kind === "Call") found.push(holeCallName(node, facts, bound));
  });
  return { facts, found };
}

const IMPORT = 'import { hole as slot } from "karst/templates";\n';

describe("template hole recognition", () => {
  test("the catalog marker's spec type equals the schema's", () => {
    expect(catalogSpecMatchesSchema).toBe(true);
  });

  test("an aliased import is recognized", async () => {
    const { facts, found } = await classify([
      {
        path: "app/main.tsx",
        source: `${IMPORT}export function tpl() { return slot<string>("title"); }\n`,
      },
    ]);
    expect([...facts!.holeLocals]).toEqual(["slot"]);
    expect(found).toEqual([{ kind: "hole", name: "title", spec: {} }]);
  });

  test("a shadowing parameter is not recognized", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source:
          `${IMPORT}export function tpl(slot: (n: string) => string) { return slot("x"); }\n` +
          'export function b() { return slot<string>("z"); }\n',
      },
    ]);
    expect(found).toEqual([
      { kind: "refused", reason: "shadowed" },
      { kind: "hole", name: "z", spec: {} },
    ]);
  });

  test("a shadowing local function is not recognized, an unshadowed call still is", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source:
          `${IMPORT}export function a() { function slot(n: string) { return n; } return slot("y"); }\n` +
          'export function b() { return slot<string>("z"); }\n',
      },
    ]);
    expect(found).toEqual([
      { kind: "refused", reason: "shadowed" },
      { kind: "hole", name: "z", spec: {} },
    ]);
  });

  test("a project function named hole not imported from karst/templates is not recognized", async () => {
    const { facts, found } = await classify([
      {
        path: "app/main.tsx",
        source: 'import { hole } from "./util";\nexport function tpl() { return hole("x"); }\n',
      },
      { path: "app/util.ts", source: "export function hole(name: string) { return name; }\n" },
    ]);
    expect(facts).toBeUndefined();
    expect(found).toEqual([{ kind: "not-hole" }]);
    const local = await classify([
      {
        path: "app/main.tsx",
        source:
          'function hole(name: string) { return name; }\nexport function tpl() { return hole("x"); }\n',
      },
    ]);
    expect(local.facts).toBeUndefined();
  });

  test("a non-literal name is reported", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source: `${IMPORT}export function tpl(n: string) { return [slot<string>(n), slot<string>(), slot<string>(n, {})]; }\n`,
      },
    ]);
    expect(found).toEqual([
      { kind: "refused", reason: "name-not-literal" },
      { kind: "refused", reason: "name-not-literal" },
      { kind: "refused", reason: "name-not-literal" },
    ]);
  });

  test("a literal spec object is read with only the members it spells", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source:
          `${IMPORT}export function tpl() { return [` +
          'slot("field", { kind: "field-path", of: "collection", filter: "writable", required: false }), ' +
          'slot<string>("note", {}), slot("value", { "of": "field" })]; }\n',
      },
    ]);
    expect(found).toEqual([
      {
        kind: "hole",
        name: "field",
        spec: { kind: "field-path", of: "collection", filter: "writable", required: false },
      },
      { kind: "hole", name: "note", spec: {} },
      { kind: "hole", name: "value", spec: { of: "field" } },
    ]);
  });

  test("provides and from are static nonempty string metadata", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source:
          `${IMPORT}export function tpl() { return [` +
          'slot<string>("child", { provides: "collection" }), slot<string>("fields", { from: "create-fields", of: "collection" }), ' +
          'slot<string>("empty", { provides: "" }), slot<string>("blank", { from: " " }), slot<string>("wrong", { from: true })]; }',
      },
    ]);
    expect(found).toEqual([
      { kind: "hole", name: "child", spec: { provides: "collection" } },
      { kind: "hole", name: "fields", spec: { from: "create-fields", of: "collection" } },
      ...["empty", "blank", "wrong"].map((name) => ({
        kind: "refused",
        reason: "spec-invalid",
        name,
      })),
    ]);
  });

  test("a spec that is not an object literal of literal members is reported", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source:
          `${IMPORT}const shared = { kind: "literal" } as const;\nconst key = "of";\n` +
          'export function tpl(kind: "literal") { return [' +
          'slot("a", shared), slot("b", "literal"), slot("c", { kind }), slot("d", { kind: kind }), ' +
          'slot("e", { ...shared }), slot("f", { [key]: "x" }), slot("g", {}, {})]; }\n',
      },
    ]);
    expect(found).toEqual(
      ["a", "b", "c", "d", "e", "f", "g"].map((name) => ({
        kind: "refused",
        reason: "spec-not-literal",
        name,
      })),
    );
  });

  test("an unknown key, a repeated key or a value outside its domain is reported", async () => {
    const { found } = await classify([
      {
        path: "app/main.tsx",
        source:
          `${IMPORT}export function tpl() { return [` +
          'slot("a", { kinds: "literal" }), slot("b", { kind: "literal", kind: "expression" }), ' +
          'slot("c", { kind: "view" }), slot("d", { filter: "scalar" }), slot("e", { required: "no" }), ' +
          'slot("f", { of: "" }), slot("g", { of: true })]; }\n',
      },
    ]);
    expect(found).toEqual(
      ["a", "b", "c", "d", "e", "f", "g"].map((name) => ({
        kind: "refused",
        reason: "spec-invalid",
        name,
      })),
    );
  });
});
