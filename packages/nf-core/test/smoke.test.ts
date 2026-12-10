import { CANONICAL_DIGEST_BYTES, CANONICAL_DIGEST_HEX_LENGTH, idToDigest } from "@karst/crypto";
import { expect, test } from "vitest";

import {
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  PINNED_OPEN_CLIENT_AMBIENT_NAMES,
  PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES,
  KINDS,
  PACKAGE_NAME,
  collectScopeBindings,
  isPinnedOpenClientAmbientName,
  isUnshadowedPinnedOpenClientAmbientRefusal,
  nodeOf,
  validateNode,
  wrapFnAsModule,
  type NormNode,
} from "../src/index";

const id = (digit: string): string => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

test("@karst/nf-core smoke", () => {
  expect(PACKAGE_NAME).toBe("@karst/nf-core");
});

test("public deterministic stdlib globals are a closed neutral roster", () => {
  expect([...DETERMINISTIC_STDLIB_GLOBAL_NAMES]).toEqual([
    "undefined",
    "NaN",
    "Infinity",
    "Math",
    "JSON",
    "Number",
    "String",
    "Array",
    "Object",
    "Error",
    "Date",
    "Set",
    "Map",
  ]);
});

test("pinned open-client ambients are the stdlib object roots plus browser value globals, not language-value atoms", () => {
  expect([...PINNED_OPEN_CLIENT_AMBIENT_NAMES]).toEqual([
    "Math",
    "JSON",
    "Number",
    "String",
    "Array",
    "Object",
    "Error",
    "Date",
    "Set",
    "Map",
    ...PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES,
  ]);
  expect(isPinnedOpenClientAmbientName("JSON")).toBe(true);
  expect(isPinnedOpenClientAmbientName("Math")).toBe(true);
  expect(isPinnedOpenClientAmbientName("HTMLInputElement")).toBe(true);
  expect(isPinnedOpenClientAmbientName("Promise")).toBe(true);
  expect(isPinnedOpenClientAmbientName("self")).toBe(true);
  expect(isPinnedOpenClientAmbientName("fetch")).toBe(true);
  expect(isPinnedOpenClientAmbientName("Boolean")).toBe(true);
  expect(isPinnedOpenClientAmbientName("document")).toBe(true);
  expect(isPinnedOpenClientAmbientName("AbortController")).toBe(true);
  expect(isPinnedOpenClientAmbientName("globalThis")).toBe(true);
  expect(isPinnedOpenClientAmbientName("queueMicrotask")).toBe(true);
  expect(isPinnedOpenClientAmbientName("console")).toBe(true);
  expect(isPinnedOpenClientAmbientName("crypto")).toBe(true);
  expect(isPinnedOpenClientAmbientName("Symbol")).toBe(true);
  expect(isPinnedOpenClientAmbientName("Intl")).toBe(true);
  expect(isPinnedOpenClientAmbientName("undefined")).toBe(false);
  expect(DETERMINISTIC_STDLIB_GLOBAL_NAMES.has("HTMLInputElement")).toBe(false);
  expect(DETERMINISTIC_STDLIB_GLOBAL_NAMES.has("crypto")).toBe(false);
  for (const name of PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES) {
    expect(DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(name)).toBe(false);
    expect(isPinnedOpenClientAmbientName(name)).toBe(true);
  }
  expect(
    isUnshadowedPinnedOpenClientAmbientRefusal({
      name: "JSON",
      resolution: { status: "absent" },
    }),
  ).toBe(true);
  expect(
    isUnshadowedPinnedOpenClientAmbientRefusal({
      name: "JSON",
      resolution: { status: "bound" },
    }),
  ).toBe(false);
  expect(
    isUnshadowedPinnedOpenClientAmbientRefusal({
      name: "Math",
      resolution: { status: "absent" },
    }),
  ).toBe(true);
  expect(
    isUnshadowedPinnedOpenClientAmbientRefusal({
      name: "HTMLInputElement",
      resolution: { status: "absent" },
    }),
  ).toBe(true);
  expect(
    isUnshadowedPinnedOpenClientAmbientRefusal({
      name: "HTMLInputElement",
      resolution: { status: "bound" },
    }),
  ).toBe(false);
  expect(
    isUnshadowedPinnedOpenClientAmbientRefusal({
      name: "NotAGlobal",
      resolution: { status: "absent" },
    }),
  ).toBe(false);
});

test("public kinds roster contains the module root", () => {
  expect(KINDS).toContain("Module");
});

test("public node validator accepts an empty module", () => {
  const module = { kind: "Module", atoms: [], children: [], id: id("1") } as NormNode;
  expect(() => validateNode(module)).not.toThrow();
});

test("public node validator accepts a 1300-deep ordinary expression without host recursion", () => {
  const node = (
    kind: NormNode["kind"],
    atoms: readonly string[],
    children: readonly NormNode[],
  ): NormNode => nodeOf({ kind, atoms, children, id: id("1") });
  let expression = node("NumLit", ["1"], []);
  for (let depth = 0; depth < 1300; depth += 1) {
    expression = node("Binary", ["+"], [expression, node("NumLit", ["1"], [])]);
  }
  const module = node(
    "Module",
    [],
    [
      node(
        "VarDecl",
        ["const"],
        [node("Ident", ["x"], []), node("Missing", [], []), expression, node("Missing", [], [])],
      ),
    ],
  );

  expect(() => validateNode(module)).not.toThrow();
});

test("public id conversion returns the canonical digest", () => {
  expect(idToDigest(id("2"))).toEqual(new Uint8Array(CANONICAL_DIGEST_BYTES).fill(0x22));
});

test("public lexical-scope collector observes a direct declaration", () => {
  const module = {
    kind: "Module",
    atoms: [],
    id: id("3"),
    children: [
      {
        kind: "FuncDecl",
        atoms: ["work"],
        id: id("4"),
        children: [],
      },
    ],
  } as NormNode;
  expect([...collectScopeBindings(module)]).toEqual(["work"]);
});

test("public execution wrapper returns a module shell", () => {
  const fn = { kind: "FuncDecl", atoms: ["work"], children: [], id: id("5") } as NormNode;
  const module = wrapFnAsModule(fn);
  expect(module.kind).toBe("Module");
  expect(module.children[0]).toBe(fn);
});
