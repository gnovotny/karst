/**
 * Lift-root classification. `lift-root.ts` exports the enumerator and derives
 * `isMemoLiftRoot`; the refusing arm carries code + repair. Returning bare on
 * KST_INVALID_JSX_ATTRIBUTE_OR_CHILD succeeds wrong (`docs/specs/diagnostics.md`).
 *
 * Reasons: inert unlifted root, bare getter `Call[Ident]` (read edge),
 * constant computed expression (inline, no lift), a nameless read edge (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD).
 */
import { describe, expect, test } from "vitest";
import { buildDeclIndex, type NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { normalizeSource } from "./solid-source";
import { classifyLiftRoot, isMemoLiftRoot } from "../src/lift-root";
import { enforceCapturePlanAdmission } from "../src/normalize";
import { proto, type ProtoNode } from "../src/proto";
import { typeText } from "./support/type-text";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MAIN = "app/main.tsx";

const ATTR_SRC = (attr: string): string =>
  [
    'import { createSignal } from "solid-js";',
    "export function L(props: {}) {",
    "  const [busy, setBusy] = createSignal(false);",
    `  return <Checkbox checked={false} label="D" ${attr} />;`,
    "}",
    "",
  ].join("\n");

const CHILD_SRC = (expr: string): string =>
  [
    'import { createSignal } from "solid-js";',
    "export function L(props: {}) {",
    "  const [n, setN] = createSignal(1);",
    `  return <Text>{${expr}}</Text>;`,
    "}",
    "",
  ].join("\n");

/** First `Attr` value by attribute name. */
const attrValue = (g: NormNode, name: string): NormNode => {
  let hit: NormNode | undefined;
  const walk = (n: NormNode): void => {
    if (hit !== undefined) return;
    if (n.kind === "Attr" && n.atoms[0] === name) {
      hit = n.children[0];
      return;
    }
    for (const c of n.children) walk(c);
  };
  walk(g);
  if (hit === undefined) throw new Error(`no ${name} attr in the normalized module`);
  return hit;
};

/** First expression child of an `Element` (the `<Text>{…}</Text>` slot). */
const exprChild = (g: NormNode): NormNode => {
  let hit: NormNode | undefined;
  const walk = (n: NormNode): void => {
    if (hit !== undefined) return;
    if (n.kind === "Element") {
      for (const c of Element.is(n) ? Element.content(n) : []) {
        if (c.kind !== "Element" && c.kind !== "JsxText" && c.kind !== "Arrow") {
          hit = c;
          return;
        }
      }
    }
    for (const c of n.children) walk(c);
  };
  walk(g);
  if (hit === undefined) throw new Error("no expression child in the normalized module");
  return hit;
};

/** `1 + 2` — reactive-free, so `nfHasReactiveReadOrCall` is false. */
const CONSTANT_NON_LITERAL = proto(
  "Binary",
  ["+"],
  [proto("NumLit", ["1"]), proto("NumLit", ["2"])],
);

/** `busy() || busy.set(true)` — reactive, and writes. */
const WRITING = proto(
  "Binary",
  ["||"],
  [
    proto("Call", [], [proto("Ident", ["busy"]), proto("Missing")]),
    proto(
      "Call",
      [],
      [
        proto("Member", ["set"], [proto("Ident", ["busy"])]),
        proto("Missing"),
        proto("BoolLit", ["true"]),
      ],
    ),
  ],
);

/** A `Call[Ident]` whose `Ident` carries no name — a read edge that names nothing. */
const UNNAMED_READ_EDGE = proto("Call", [], [proto("Ident", []), proto("Missing")]);

const ORDINARY_FUNCTION_EXPR = proto(
  "FunctionExpr",
  ["ordinary"],
  [proto("ParamList"), proto("Missing"), proto("Block"), proto("Missing")],
);

const OPTIONAL_FUNCTION_CALL = proto(
  "OptionalChain",
  [],
  [ORDINARY_FUNCTION_EXPR, proto("ChainCall", ["optional"])],
);

describe("#567: the classification is total and discriminated", () => {
  test("a reactive Unary attr value is a lift root", async () => {
    const g = await normalizeSource(ATTR_SRC("disabled={!busy()}"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const value = attrValue(g, "disabled");
    expect(value.kind).toBe("Unary");
    expect(classifyLiftRoot(value)).toEqual({ kind: "lift-root" });
  });

  test("a reactive Binary child is a lift root", async () => {
    const g = await normalizeSource(CHILD_SRC("n() * 2"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const child = exprChild(g);
    expect(child.kind).toBe("Binary");
    expect(classifyLiftRoot(child)).toEqual({ kind: "lift-root" });
  });

  test("a bare zero-arg getter is a READ EDGE that carries its callee name", async () => {
    const g = await normalizeSource(ATTR_SRC("disabled={busy()}"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const value = attrValue(g, "disabled");
    expect(value.kind).toBe("Call");
    const shape = classifyLiftRoot(value);
    expect(shape.kind).toBe("read-edge");
    // The name is the whole point: the prop lowering needs `{$ref:"busy"}`, the
    // same value the bare `Ident` spelling produces. A boolean cannot carry it.
    expect(shape).toMatchObject({ kind: "read-edge", name: "busy" });
  });

  test("an as-wrapped bare getter stays a read edge, not a lift", async () => {
    const g = await normalizeSource(ATTR_SRC("disabled={busy() as boolean}"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const value = attrValue(g, "disabled");
    expect(value.kind).toBe("AsExpr");
    expect(typeText(value.children[1]!)).toBe("boolean");
    expect(value.children[0]!.kind).toBe("Call");
    expect(classifyLiftRoot(value)).toMatchObject({ kind: "read-edge", name: "busy" });
    expect(isMemoLiftRoot(value)).toBe(false);
  });

  test("a bare Ident attr value is INERT — legitimately unlifted, not a refusal", async () => {
    const g = await normalizeSource(ATTR_SRC("disabled={busy}"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const shape = classifyLiftRoot(attrValue(g, "disabled"));
    expect(shape.kind).toBe("inert");
  });

  test.each([
    ["StrLit", proto("StrLit", ["x"])],
    ["BoolLit", proto("BoolLit", ["true"])],
    ["NumLit", proto("NumLit", ["1"])],
    ["NullLit", proto("NullLit")],
    ["Ident", proto("Ident", ["busy"])],
    ["PropRead", proto("PropRead", ["title"])],
    ["Arrow", proto("Arrow", [], [proto("ParamList")])],
    ["ordinary FunctionExpr", ORDINARY_FUNCTION_EXPR],
    [
      "Element",
      proto("Element", ["Text"], [proto("AttrList", [], []), proto("Missing"), proto("Missing")]),
    ],
    ["pure ObjectLit", proto("ObjectLit", [], [proto("Prop", ["a"], [proto("NumLit", ["1"])])])],
    ["pure ArrayLit", proto("ArrayLit", [], [proto("StrLit", ["a"])])],
  ])("%s is INERT", (_label, node) => {
    expect(classifyLiftRoot(node as ProtoNode).kind).toBe("inert");
  });

  test("a bare FunctionExpr is inert, but an optional ChainCall executes it and lifts", () => {
    expect(classifyLiftRoot(ORDINARY_FUNCTION_EXPR).kind).toBe("inert");
    expect(classifyLiftRoot(OPTIONAL_FUNCTION_CALL)).toEqual({ kind: "lift-root" });
    expect(isMemoLiftRoot(OPTIONAL_FUNCTION_CALL)).toBe(true);
  });

  test("structural JSX containers are inert while their adjacent reads still lift", () => {
    const element = proto(
      "Element",
      ["Text"],
      [
        proto("AttrList", [], []),
        proto("Missing"),
        proto("Missing"),
        proto("Call", [], [proto("Ident", ["value"]), proto("Missing")]),
      ],
    );
    const structural = proto(
      "ArrayLit",
      [],
      [
        element,
        proto("ArrayLit", [], [proto("Fragment", [], [element])]),
        proto("StrLit", ["tail"]),
      ],
    );
    expect(classifyLiftRoot(structural).kind).toBe("inert");
    expect(
      classifyLiftRoot(proto("ObjectLit", [], [proto("Prop", ["content"], [structural])])).kind,
    ).toBe("inert");
    expect(
      classifyLiftRoot(
        proto(
          "ArrayLit",
          [],
          [element, proto("Call", [], [proto("Ident", ["value"]), proto("Missing")])],
        ),
      ),
    ).toEqual({ kind: "lift-root" });
  });

  test("a constant computed expression is its own arm: no lift, no refusal", () => {
    expect(classifyLiftRoot(CONSTANT_NON_LITERAL)).toEqual({
      kind: "constant",
      reason: "refuses constant expression (no reactive read — no __m_ identity)",
    });
  });

  test("an expression that writes classifies as a lift root", () => {
    expect(
      classifyLiftRoot(proto("Assign", ["="], [proto("Ident", ["x"]), proto("NumLit", ["1"])])),
    ).toEqual({ kind: "lift-root" });
    expect(classifyLiftRoot(WRITING)).toEqual({ kind: "lift-root" });
  });

  test("a read edge whose Ident names nothing MUST REFUSE, never pass as a read edge", () => {
    // `valueOf`'s bare-getter arm answers `undefined` for this shape and the
    // classifier used to call it a read edge, so a nameless callee produced a
    // silently dropped prop at both twins. It is not placeable: refuse it.
    const shape = classifyLiftRoot(UNNAMED_READ_EDGE);
    expect(shape.kind).toBe("refuse");
    expect(shape).toMatchObject({
      cause: "unnamed-read-edge",
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    });
  });
});

describe("#567: the predicate is DERIVED, so it cannot desync from the enumerator", () => {
  const corpus = async (): Promise<readonly (NormNode | ProtoNode)[]> => {
    const out: (NormNode | ProtoNode)[] = [
      CONSTANT_NON_LITERAL,
      UNNAMED_READ_EDGE,
      proto("Ident", ["busy"]),
      proto("StrLit", ["x"]),
      proto("ObjectLit", [], [proto("Prop", ["a"], [proto("NumLit", ["1"])])]),
    ];
    for (const attr of ["disabled={!busy()}", "disabled={busy()}", "disabled={busy}"]) {
      out.push(
        attrValue(
          await normalizeSource(ATTR_SRC(attr), { catalogRecords: EMPTY_CATALOG_RECORDS }),
          "disabled",
        ),
      );
    }
    out.push(
      exprChild(
        await normalizeSource(CHILD_SRC("n() * 2"), { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ),
    );
    return out;
  };

  test("isMemoLiftRoot(x) ≡ classifyLiftRoot(x).kind === 'lift-root' over the corpus", async () => {
    const nodes = await corpus();
    expect(nodes.length).toBeGreaterThan(8);
    for (const node of nodes) {
      expect(isMemoLiftRoot(node)).toBe(classifyLiftRoot(node).kind === "lift-root");
    }
  });

  test("exactly the two reactive roots in the corpus are lift roots", async () => {
    const nodes = await corpus();
    expect(nodes.filter((n) => isMemoLiftRoot(n))).toHaveLength(2);
  });
});

describe("#567: the capture-admission consumer refuses CODED, never bare", () => {
  /**
   * `enforceCapturePlanAdmission` is the graph consumer. The refusing arm is
   * UNREACHABLE from an authored source — the skipped row below says why — so
   * this row reaches the consumer with a tree whose attr value has been
   * replaced after lowering. That is the only
   * way to observe the arm, and observing it is the point: the pass must fail
   * closed with the code normalize already owns, not return.
   */
  const admitWithAttrValue = async (replacement: ProtoNode): Promise<void> => {
    const g = await normalizeSource(ATTR_SRC("disabled={!busy()}"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const declIndex = buildDeclIndex([{ path: MAIN, module: g }]);
    // NF nodes are frozen, so the tree is REBUILT around the replacement rather
    // than mutated in place.
    const swap = (n: NormNode): ProtoNode =>
      (n.kind === "Attr" && n.atoms[0] === "disabled"
        ? { ...n, children: [replacement] }
        : { ...n, children: n.children.map(swap) }) as unknown as ProtoNode;
    enforceCapturePlanAdmission(swap(g), MAIN, declIndex);
  };

  const admitWithChildValue = async (replacement: ProtoNode): Promise<void> => {
    const g = await normalizeSource(CHILD_SRC("n() * 2"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const declIndex = buildDeclIndex([{ path: MAIN, module: g }]);
    let replaced = false;
    const swap = (n: NormNode): ProtoNode => {
      const children = n.children.map((child) => {
        if (
          !replaced &&
          Element.is(n) &&
          (Element.content(n) as readonly NormNode[]).includes(child) &&
          child.kind !== "Element" &&
          child.kind !== "JsxText" &&
          child.kind !== "Arrow"
        ) {
          replaced = true;
          return replacement;
        }
        return swap(child);
      });
      return { ...n, children } as unknown as ProtoNode;
    };
    enforceCapturePlanAdmission(swap(g), MAIN, declIndex);
  };

  test("a constant computed attr value admits", async () => {
    await expect(admitWithAttrValue(CONSTANT_NON_LITERAL)).resolves.toBeUndefined();
  });

  test("a nameless read edge attr value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD with use-propvalue-attr", async () => {
    await expect(admitWithAttrValue(UNNAMED_READ_EDGE)).rejects.toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      repair: { id: "use-propvalue-attr" },
    });
  });

  test("a constant computed element child admits", async () => {
    await expect(admitWithChildValue(CONSTANT_NON_LITERAL)).resolves.toBeUndefined();
  });

  test("a nameless read edge element child refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD with use-propvalue-attr", async () => {
    await expect(admitWithChildValue(UNNAMED_READ_EDGE)).rejects.toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      repair: { id: "use-propvalue-attr" },
    });
  });

  test("the refusal carries the reason the classifier already computed", async () => {
    await expect(admitWithAttrValue(UNNAMED_READ_EDGE)).rejects.toThrow(
      /refuses bare zero-arg getter Call\[Ident\]/,
    );
  });
});

describe("#567: reachability of the refusing arms from an authored source", () => {
  test("a constant computed child or attribute admits from an authored source", async () => {
    await expect(
      normalizeSource(CHILD_SRC("1 + 2"), { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toMatchObject({ kind: "Module" });
    await expect(
      normalizeSource(ATTR_SRC("title={'a' + 'b'}"), { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toMatchObject({
      kind: "Module",
    });
  });

  test("ordinary setter calls in attributes admit from an authored source", async () => {
    for (const src of [
      ATTR_SRC("disabled={setBusy(true)}"),
      ATTR_SRC("disabled={busy() || setBusy(true)}"),
    ]) {
      await expect(
        normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toMatchObject({ kind: "Module" });
    }
  });

  test.skip("a nameless read edge from an authored source refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", () => {
    // UNREACHABLE and left skipped deliberately, naming why. Two independent
    // gates, and it matters which:
    //
    // 1. Normalize builds the node as `proto("Call", [], [proto("Ident",
    //    [callee]), proto("Missing")])` with `callee` read off a `ts.Identifier`, so `atoms[0]`
    //    is always a string. No source spells it.
    // 2. A wire NF that carried one is rejected by `validateNode`'s per-kind
    //    atom arity (`packages/nf-core/src/node.ts`, `Ident: { atoms: one }`), which
    //    runs over decoded wire NF. NOT by `admitWireProject`'s
    //    recompute-and-compare — an `Ident` with `atoms: []` is self-consistent
    //    and hashes fine, so recompute-and-compare would wave it through.
    //
    // There is therefore no source to write here. The arm itself is proved by
    // The direct classifier row, which is the level it IS reachable at.
  });
});
