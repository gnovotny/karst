import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { NormKind, NormNode } from "@karst/nf-core";
import { FUEL_COST, nodeOf } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { Interpreter, InterpError, type AllocLabel } from "../../src/evaluator/index";
import { run } from "./helpers";

const SOURCE = `
  const board = (
    <Stack config={{ labels: ["a"] }} gap={2}>
      <div id="x" className="p-4" />
    </Stack>
  );
  board;
`;

const ID = `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly NormNode[] = [],
): NormNode =>
  nodeOf({
    kind,
    atoms,
    children,
    id: ID,
  });

/** `Element` children: `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const element = (
  tag: string,
  attrs: readonly NormNode[] = [],
  { ref, content = [] }: { readonly ref?: NormNode; readonly content?: readonly NormNode[] } = {},
): NormNode =>
  node(
    "Element",
    [tag],
    [node("AttrList", [], attrs), node("Missing"), ref ?? node("Missing"), ...content],
  );

const moduleReturning = (value: NormNode): NormNode =>
  node(
    "Module",
    [],
    [
      node("VarDecl", ["const"], [node("Ident", ["board"]), node("Missing"), value]),
      node("ExprStmt", [], [node("Ident", ["board"])]),
    ],
  );

const interpCode = (root: NormNode, capabilities?: Record<string, unknown>): string => {
  try {
    new Interpreter().run(root, { budgetKind: "handler", capabilities });
    return "OK";
  } catch (error) {
    return error instanceof InterpError ? error.code : `RAW:${(error as Error).constructor.name}`;
  }
};

describe("Element evaluation", () => {
  test("real TSX evaluates to a recursively frozen inert descriptor", async () => {
    const result = await run(SOURCE, { traceFuel: true });
    expect(result.value).toEqual({
      $element: "Stack",
      attrs: {
        config: { labels: ["a"] },
        gap: 2,
      },
      children: [
        {
          $element: "div",
          attrs: { id: "x", class: "p-4" },
          children: [],
        },
      ],
    });

    const descriptor = result.value as {
      attrs: { config: { labels: string[] } };
      children: Array<{ attrs: object; children: unknown[] }>;
    };
    const nested = descriptor.children[0]!;
    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(Object.isFrozen(descriptor.attrs)).toBe(true);
    expect(Object.isFrozen(descriptor.attrs.config)).toBe(true);
    expect(Object.isFrozen(descriptor.attrs.config.labels)).toBe(true);
    expect(Object.isFrozen(descriptor.children)).toBe(true);
    expect(Object.isFrozen(nested)).toBe(true);
    expect(Object.isFrozen(nested.attrs)).toBe(true);
    expect(Object.isFrozen(nested.children)).toBe(true);
    // Module 1 + VarDecl 1 + root Element 3 + config Attr 1 +
    // ObjectLit(2+1) + Prop 1 + ArrayLit(2+1) + StrLit 1 + gap
    // Attr/NumLit 2 + nested Element 3 + two Attr/StrLit pairs 4 +
    // trailing ExprStmt/Ident 2 = 25.
    expect(result.fuelUsed).toBe(25);
  });

  test("element fuel usage and trace are identical across runs", async () => {
    const first = await run(SOURCE, { traceFuel: true });
    const second = await run(SOURCE, { traceFuel: true });
    expect(first.fuelUsed).toBe(second.fuelUsed);
    expect(first.trace).toEqual(second.trace);
    expect(first.trace?.map(([label]) => label)).toContain("Element");
    expect(first.trace?.map(([label]) => label)).toContain("Attr");
    expect(first.trace?.map(([label]) => label)).not.toContain("cap-call");
  });

  test("JsxText is a string child and charges its own fuel row", async () => {
    const result = await run("const label = (<span>Hello</span>); label;", { traceFuel: true });
    expect(result.value).toEqual({ $element: "span", attrs: {}, children: ["Hello"] });
    expect(result.trace?.map(([label]) => label)).toContain("JsxText");
    expect(result.fuelUsed).toBe(8);
  });

  // RefWire is a legal Element child in executable NF; fuel is charged.
  test("an Element carrying a RefWire evaluates without KST_INTERPRETER_EVALUATION_INVALID", () => {
    const input = element("Input", [node("Attr", ["value"], [node("StrLit", ["x"])])], {
      ref: node("RefWire", [], [node("Ident", ["r"])]),
    });
    const result = new Interpreter().run(moduleReturning(input), {
      budgetKind: "handler",
      traceFuel: true,
    });
    expect(result.value).toEqual({
      $element: "Input",
      attrs: { value: "x" },
      children: [],
    });
    expect(result.trace?.map(([label]) => label)).toContain("RefWire");
  });

  test("evaluating a RefWire charges exactly FUEL_COST.RefWire (delta pin)", () => {
    const withRef = element("Input", [node("Attr", ["value"], [node("StrLit", ["x"])])], {
      ref: node("RefWire", [], [node("Ident", ["r"])]),
    });
    const withoutRef = element("Input", [node("Attr", ["value"], [node("StrLit", ["x"])])]);
    const fuelWith = new Interpreter().run(moduleReturning(withRef), {
      budgetKind: "handler",
    }).fuelUsed;
    const fuelWithout = new Interpreter().run(moduleReturning(withoutRef), {
      budgetKind: "handler",
    }).fuelUsed;
    expect(fuelWith - fuelWithout).toBe(FUEL_COST.RefWire);
    expect(FUEL_COST.RefWire).toBe(1);
  });

  test("an Ident attr uses ordinary scope lookup and preserves KST_UNBOUND_IDENTIFIER_AT_RUNTIME", () => {
    const button = element("Button", [
      node("Attr", ["onTap"], [node("Ident", ["missingHandler"])]),
    ]);
    const module = node(
      "Module",
      [],
      [
        node("VarDecl", ["const"], [node("Ident", ["board"]), node("Missing"), button]),
        node("ExprStmt", [], [node("Ident", ["board"])]),
      ],
    );
    expect(() => new Interpreter().run(module, { budgetKind: "handler" })).toThrowError(
      expect.objectContaining({ code: "KST_UNBOUND_IDENTIFIER_AT_RUNTIME" }),
    );
  });

  test("a valid hand-built Ident attr uses ordinary injected scope lookup", () => {
    const button = element("Button", [node("Attr", ["value"], [node("Ident", ["boundValue"])])]);
    const result = new Interpreter().run(moduleReturning(button), {
      budgetKind: "handler",
      inputs: { boundValue: 7 },
    });
    expect(result.value).toEqual({ $element: "Button", attrs: { value: 7 }, children: [] });
  });

  test("validates a complete Element subtree before a capability-call attr can execute", () => {
    let invoked = 0;
    const call = node(
      "Call",
      [],
      [node("Member", ["hit"], [node("Ident", ["cap"])]), node("Missing")],
    );
    const smuggled = element("Button", [node("Attr", ["value"], [call])]);
    expect(
      interpCode(moduleReturning(smuggled), {
        cap: {
          hit: () => {
            invoked += 1;
          },
        },
      }),
    ).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect(invoked).toBe(0);
  });

  test("rejects malformed Element/Attr/JsxText atoms and arity as KST_INTERPRETER_EVALUATION_INVALID", () => {
    const typeArgs = node("TypeArgs", [], [node("TypeAnn", [], [node("TypeRef", ["T"])])]);
    const malformed = [
      node("Element", [], [node("AttrList"), node("Missing"), node("Missing")]),
      node("Element", ["A", "B"], [node("AttrList"), node("Missing"), node("Missing")]),
      // The schema's local shape: a tag is non-empty, a RefWire targets an Ident leaf.
      node("Element", [""], [node("AttrList"), node("Missing"), node("Missing")]),
      element("A", [], { ref: node("RefWire", [], [node("StrLit", ["x"])]) }),
      element("A", [node("Attr", [], [node("StrLit", ["x"])])]),
      element("A", [node("Attr", ["x"], [])]),
      element("A", [], { content: [node("JsxText", [], [])] }),
      element("A", [], { content: [node("JsxText", ["x"], [node("StrLit", ["extra"])])] }),
      // Fixed fields: the attribute list, type arguments and ref sit at children 0-2.
      node("Element", ["A"], []),
      node("Element", ["A"], [node("Attr", ["x"], [node("StrLit", ["x"])])]),
      node("Element", ["A"], [node("AttrList"), node("Missing")]),
      node("Element", ["A"], [node("AttrList"), typeArgs, node("Missing")]),
      node(
        "Element",
        ["A"],
        [node("AttrList"), node("Missing"), node("Attr", ["x"], [node("StrLit", ["x"])])],
      ),
      element("A", [], { content: [node("Attr", ["x"], [node("StrLit", ["x"])])] }),
    ];
    expect(malformed.map((element) => interpCode(moduleReturning(element)))).toEqual(
      malformed.map(() => "KST_INTERPRETER_EVALUATION_INVALID"),
    );
  });

  test("rejects non-PropValue, computed, assignment, and invalid Element child shapes before evaluation", () => {
    const invalidValues = [
      node("Call", [], [node("Ident", ["f"]), node("Missing")]),
      node("Assign", ["="], [node("Ident", ["x"]), node("NumLit", ["1"])]),
      node(
        "ObjectLit",
        [],
        [node("ComputedProp", [], [node("StrLit", ["x"]), node("NumLit", ["1"])])],
      ),
      node("ObjectLit", [], [node("Prop", ["x"], [node("Arrow", [], [])])]),
    ];
    const roots = invalidValues.map((value) =>
      moduleReturning(element("A", [node("Attr", ["x"], [value])])),
    );
    roots.push(
      moduleReturning(
        element("A", [], {
          content: [node("Call", [], [node("Ident", ["f"]), node("Missing")])],
        }),
      ),
    );
    expect(roots.map((root) => interpCode(root))).toEqual(
      roots.map(() => "KST_INTERPRETER_EVALUATION_INVALID"),
    );
  });

  test("keeps __proto__ as frozen inert own attribute data", () => {
    const proto = element("A", [node("Attr", ["__proto__"], [node("StrLit", ["safe"])])]);
    const result = new Interpreter().run(moduleReturning(proto), { budgetKind: "handler" });
    const attrs = (result.value as { attrs: Record<string, unknown> }).attrs;
    expect(Object.hasOwn(attrs, "__proto__")).toBe(true);
    expect(attrs.__proto__).toBe("safe");
    expect(Object.getPrototypeOf(attrs)).toBe(Object.prototype);
    expect(Object.isFrozen(attrs)).toBe(true);
  });

  test("reports exact allocation events for a leaf Element's three semantic containers", async () => {
    const events: Array<readonly [AllocLabel, number, string]> = [];
    await run("const leaf = (<span>Hello</span>); leaf;", {
      alloc: (label, units, allocatingNode) => events.push([label, units, allocatingNode.kind]),
    });
    expect(events).toEqual([
      ["object", 0, "Element"],
      ["array", 1, "Element"],
      ["object", 3, "Element"],
    ]);
  });

  test("reports exact post-order allocation events for nested Elements", async () => {
    const events: Array<readonly [AllocLabel, number, string]> = [];
    await run('const tree = (<Stack><div id="child" /></Stack>); tree;', {
      alloc: (label, units, allocatingNode) => events.push([label, units, allocatingNode.kind]),
    });
    expect(events).toEqual([
      ["object", 1, "Element"],
      ["array", 0, "Element"],
      ["object", 3, "Element"],
      ["object", 0, "Element"],
      ["array", 1, "Element"],
      ["object", 3, "Element"],
    ]);
  });

  test("deep hand-built Element object/array Attr values refuse with KST_EVALUATION_DEPTH_EXCEEDED, never raw RangeError", () => {
    let value = node("StrLit", ["leaf"]);
    for (let i = 0; i < 20_000; i += 1) {
      value =
        i % 2 === 0
          ? node("ArrayLit", [], [value])
          : node("ObjectLit", [], [node("Prop", ["value"], [value])]);
    }
    const deep = element("Deep", [node("Attr", ["config"], [value])]);
    expect(interpCode(moduleReturning(deep))).toBe("KST_EVALUATION_DEPTH_EXCEEDED");
  });

  test("validates a nested Element graph linearly rather than once per descendant", () => {
    const depth = 128;
    let child = element("Leaf");
    let childrenReads = 0;
    for (let i = 0; i < depth; i += 1) {
      const children = [node("AttrList"), node("Missing"), node("Missing"), child] as const;
      child = {
        kind: "Element",
        atoms: [`Level${i}`],
        get children() {
          childrenReads += 1;
          return children;
        },
        id: ID,
      };
    }
    expect(interpCode(moduleReturning(child))).toBe("OK");
    // Iterative prevalidation + one execution read per Element is linear.
    // The prior per-descendant recursive revalidation reads ~n²/2 times.
    expect(childrenReads).toBeLessThan(depth * 8);
  });

  test.each(["Attr", "JsxText"] as const)(
    "a hand-built %s outside Element fails KST_INTERPRETER_EVALUATION_INVALID",
    (kind) => {
      const malformed = node("Module", [], [node("ExprStmt", [], [node(kind, ["x"], [])])]);
      expect(() => new Interpreter().run(malformed, { budgetKind: "handler" })).toThrowError(
        expect.objectContaining<Partial<InterpError>>({
          code: "KST_INTERPRETER_EVALUATION_INVALID",
        }),
      );
    },
  );
});
