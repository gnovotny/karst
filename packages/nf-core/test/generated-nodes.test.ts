import { describe, expect, test } from "vitest";

import * as N from "../src/generated/nodes.gen";
import {
  IrError,
  RUNTIME_VISITOR_KEYS,
  VISITOR_KEYS,
  makeNode,
  schemaChildRole,
  validateNode,
  type NormNode,
} from "../src/index";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

// Generated accessors and builders: positions come from
// field order; builders check local shape only, bottom-up and once per node; contextual rules
// run once over the assembled tree at admission.

const params = () => N.ParamList.build([], []);
const missing = () => N.Missing.build([], []);

describe("generated accessors", () => {
  test("function-like fields read their fixed slots, with trailing type parameters", () => {
    const typeParams = n("TypeParams", [], [n("TypeParam", ["T"], [n("Missing"), n("Missing")])]);
    for (const kind of ["FuncDecl", "FunctionExpr", "Arrow", "InlineServerCallableDecl"]) {
      const atoms = kind === "Arrow" ? [] : kind === "FunctionExpr" ? ["ordinary"] : ["f"];
      const node = tree(n(kind, atoms, [n("ParamList"), n("Missing"), n("Block"), typeParams]));
      if (!N.FunctionLike.is(node)) throw new Error(`${kind} is function-like`);
      expect(N.FunctionLike.params(node)).toBe(node.children[0]);
      expect(N.FunctionLike.returnType(node)).toBeUndefined(); // stored Missing
      expect(N.FunctionLike.body(node)).toBe(node.children[N.FunctionLike.slots.body]);
      expect(N.FunctionLike.typeParams(node)).toBe(node.children[3]);
    }
    const bare = tree(
      n("Arrow", [], [n("ParamList"), typeAnnFrom("T", n), n("Ident", ["x"]), n("Missing")]),
    );
    if (!N.Arrow.is(bare)) throw new Error("Arrow");
    expect(N.Arrow.typeParams(bare)).toBeUndefined(); // stored Missing
    expect(N.Arrow.returnType(bare)?.kind).toBe("TypeAnn");
    expect(N.Arrow.body(bare).kind).toBe("Ident");
    expect(N.FunctionLike.is(tree(n("Block")))).toBe(false);
  });

  test("a kind check narrows NormNode, so accessors chain and a wrong-kind call does not compile", () => {
    const node: NormNode = tree(
      n(
        "FuncDecl",
        ["f"],
        [
          n("ParamList"),
          n("Missing"),
          n(
            "Block",
            [],
            [n("VarDecl", ["const"], [n("Ident", ["x"]), n("Missing"), n("NumLit", ["1"])])],
          ),
          n("Missing"),
        ],
      ),
    );
    if (node.kind !== "FuncDecl") throw new Error("FuncDecl");
    const statements = N.Block.statements(N.FuncDecl.body(node));
    const first = statements[0]!;
    if (first.kind !== "VarDecl") throw new Error("VarDecl");
    expect(N.VarDecl.target(first).kind).toBe("Ident");
    // @ts-expect-error a FuncDecl is not a While
    expect(() => N.While.body(node)).not.toThrow();
  });

  test("atom accessors decode flags by value and lists by position", () => {
    const server = tree(
      n(
        "FuncDecl",
        ["f", "server", "async"],
        [n("ParamList"), n("Missing"), n("Block"), n("Missing")],
      ),
    );
    const generator = tree(
      n("FuncDecl", ["g", "generator"], [n("ParamList"), n("Missing"), n("Block"), n("Missing")]),
    );
    const plain = tree(
      n("FuncDecl", ["h"], [n("ParamList"), n("Missing"), n("Block"), n("Missing")]),
    );
    for (const [node, tier, flavor] of [
      [server, true, "async"],
      [generator, false, "generator"],
      [plain, false, undefined],
    ] as const) {
      if (!N.FuncDecl.is(node)) throw new Error("FuncDecl");
      expect(N.FuncDecl.name(node)).toBe(node.atoms[0]);
      expect(N.FuncDecl.serverTier(node)).toBe(tier);
      expect(N.FuncDecl.flavor(node)).toBe(flavor);
    }
    const named = tree(
      n(
        "FunctionExpr",
        ["async", "self"],
        [n("ParamList"), n("Missing"), n("Block"), n("Missing")],
      ),
    );
    if (!N.FunctionExpr.is(named)) throw new Error("FunctionExpr");
    expect([N.FunctionExpr.flavor(named), N.FunctionExpr.name(named)]).toEqual(["async", "self"]);

    const chain = tree(
      n(
        "OptionalChain",
        [],
        [
          n("Ident", ["a"]),
          n("ChainMember", ["optional", "b", "non-null", "non-null"]),
          n("ChainIndex", ["continuous"], [n("NumLit", ["0"])]),
        ],
      ),
    );
    const [, member, index] = chain.children;
    if (!N.ChainMember.is(member!) || !N.ChainSegment.is(index!)) throw new Error("segments");
    expect(N.ChainMember.nonNullMarkerCount(member)).toBe(2);
    expect(N.ChainMember.nonNullMarkers(member)).toEqual(["non-null", "non-null"]);
    expect([N.ChainSegment.mode(member), N.ChainSegment.mode(index)]).toEqual([
      "optional",
      "continuous",
    ]);

    const query = tree(
      n(
        "RouterClientQueryDecl",
        ["todos", "live-refresh", "refresh"],
        [n("Call", [], [n("Ident", ["q"]), n("Missing")]), n("Missing")],
      ),
    );
    if (!N.RouterQueryDeclaration.is(query)) throw new Error("query");
    expect([
      N.RouterQueryDeclaration.liveRefreshMode(query),
      N.RouterQueryDeclaration.liveRefreshHandle(query),
    ]).toEqual(["live-refresh", "refresh"]);
    expect(N.RouterQueryDeclaration.options(query)).toBeUndefined();
  });

  test("list fields return slices, counts and members; holes are values in an array pattern", () => {
    const body = tree(n("Block", [], [n("Break"), n("Continue")]));
    if (!N.Block.is(body)) throw new Error("Block");
    expect(N.Block.statements(body)).toEqual(body.children);
    expect(N.Block.statementCount(body)).toBe(2);
    expect(N.Block.statement(body, 1)).toBe(body.children[1]);

    const pattern = tree(
      n("ArrayPattern", [], [n("Missing"), n("RestElement", [], [n("Ident", ["r"])])]),
    );
    if (!N.ArrayPattern.is(pattern)) throw new Error("ArrayPattern");
    expect(N.ArrayPattern.elements(pattern).map((e) => e.kind)).toEqual(["Missing", "RestElement"]);
    expect(schemaChildRole(pattern, 0)).toBe("element");
    expect(schemaChildRole(pattern, 1)).toBe("rest");
  });

  test("visitor keys name fields in stored order; runtime keys skip type edges", () => {
    expect(VISITOR_KEYS.FuncDecl).toEqual([
      "params",
      "returnType",
      "body",
      "typeParams",
      "instance",
    ]);
    expect(RUNTIME_VISITOR_KEYS.FuncDecl).toEqual(["params", "body"]);
    expect(VISITOR_KEYS.Call).toEqual(["callee", "typeArgList", "args"]);
    expect(RUNTIME_VISITOR_KEYS.Call).toEqual(["callee", "args"]);
    expect(VISITOR_KEYS.Param).toEqual(["type", "default"]);
    expect(RUNTIME_VISITOR_KEYS.Param).toEqual(["default"]);
    expect(VISITOR_KEYS.Case).toEqual(["test", "statements"]);
    expect(VISITOR_KEYS.Default).toEqual(["statements"]);
    expect(RUNTIME_VISITOR_KEYS.TypeAliasDecl).toEqual([]);
    expect(RUNTIME_VISITOR_KEYS.InterfaceDecl).toEqual([]);
  });
});

describe("generated builders", () => {
  test("build bottom-up with local checks; placement is judged at admission", () => {
    const body = N.Block.build([], [N.Return.build([], [N.Ident.build(["x"], [])])]);
    const serverFn = N.FuncDecl.build(
      ["inner", "server", "async"],
      [params(), missing(), body, missing()],
    );
    const nested = N.Module.build(
      [],
      [
        N.FuncDecl.build(
          ["outer"],
          [params(), missing(), N.Block.build([], [serverFn]), missing()],
        ),
      ],
    );
    const topLevel = N.Module.build([], [serverFn]);
    // The builder accepted the tier-marked function without knowing where it would sit.
    expect(() => validateNode(topLevel)).not.toThrow();
    expect(() => validateNode(nested)).toThrow(/server tier marker is legal only on a top-level/u);
    // Builders hash like normalization: the id is the canonical content id of the tree.
    expect(N.FuncDecl.body(serverFn)).toBe(body);
    expect(serverFn.id).toMatch(/^b3:[0-9a-f]+$/u);
    expect(makeNode("FuncDecl", serverFn.atoms, serverFn.children).id).toBe(serverFn.id);
  });

  test("value context is contextual: a PropRead builds anywhere and is refused outside a component", () => {
    const module = N.Module.build(
      [],
      [
        N.VarDecl.build(
          ["const"],
          [N.Ident.build(["t"], []), missing(), makeNode("PropRead", ["title"], [])],
        ),
      ],
    );
    expect(() => validateNode(module)).toThrow(
      /PropRead root "title" is not a parameter of the enclosing ComponentDecl/u,
    );
  });

  test("local shape errors fail at the builder with KST_MALFORMED_WIRE_INPUT", () => {
    const x = N.Ident.build(["x"], []);
    const refusal = (build: () => NormNode) => {
      try {
        build();
      } catch (error) {
        return error instanceof IrError ? error.message : `not IrError: ${String(error)}`;
      }
      return null;
    };
    expect(refusal(() => N.Return.build([], [x, x]))).toBe(
      "KST_MALFORMED_WIRE_INPUT: bad child count for Return: 2",
    );
    expect(refusal(() => makeNode("Binary", ["||="], [x, x]))).toBe(
      "KST_MALFORMED_WIRE_INPUT: bad atoms for Binary: [||=]",
    );
    expect(
      refusal(() =>
        N.FuncDecl.build(
          ["f", "server", "generator"],
          [params(), missing(), N.Block.build([], []), missing()],
        ),
      ),
    ).toBe("KST_MALFORMED_WIRE_INPUT: bad atoms for FuncDecl: [f, server, generator]");
    expect(refusal(() => N.Block.build([], [N.Module.build([], [])]))).toBe(
      "KST_MALFORMED_WIRE_INPUT: bad child 0 (Module) for Block",
    );
  });
});

describe("generated local-shape rules", () => {
  const refusal = (
    kind: Parameters<typeof makeNode>[0],
    atoms: readonly string[],
    children: readonly NormNode[],
  ) => {
    try {
      makeNode(kind, atoms, children);
      return null;
    } catch (error) {
      return error instanceof IrError ? error.message : `not IrError: ${String(error)}`;
    }
  };
  const x = () => N.Ident.build(["x"], []);
  const num = (value: string) => N.NumLit.build([value], []);
  const call = () => N.Call.build([], [x(), missing()]);
  const typeParam = (name: string, ...flags: string[]) =>
    N.TypeParam.build([name, ...flags], [missing(), missing()]);
  const clause = (kind: "case" | "default") =>
    kind === "case" ? N.Case.build([], [x()]) : N.Default.build([], []);
  const param = (name: string, ...flags: string[]) =>
    makeNode("Param", [name, ...flags], [missing(), missing()]);
  const rest = () =>
    makeNode("PatternParam", [], [missing(), N.RestElement.build([], [x()]), missing()]);
  const fn = (...atoms: string[]) =>
    N.FunctionExpr.build(atoms, [params(), missing(), N.Block.build([], []), missing()]);

  test.each([
    [
      "templateQuasis",
      () => refusal("TemplateLit", ["a"], [x()]),
      "structural rule violated for TemplateLit",
    ],
    [
      "yieldDelegateOperand",
      () => refusal("Yield", ["delegate"], [missing()]),
      "structural rule violated for Yield",
    ],
    [
      "routerActionOptions",
      () => refusal("RouterClientActionDecl", ["save"], [call(), N.ObjectLit.build([], [])]),
      "structural rule violated for RouterClientActionDecl",
    ],
    [
      "routerQueryOptions",
      () =>
        refusal(
          "RouterServerQueryDecl",
          ["todos", "live-refresh", "r"],
          [call(), N.ObjectLit.build([], [N.Prop.build(["pollIntervalMs"], [num("0")])])],
        ),
      "structural rule violated for RouterServerQueryDecl",
    ],
    [
      "noConstTypeParams",
      () =>
        refusal(
          "TypeAliasDecl",
          ["A"],
          [typeAnnFrom("string", makeNode), N.TypeParams.build([], [typeParam("T", "const")])],
        ),
      "structural rule violated for TypeAliasDecl",
    ],
    [
      "optionalChainHasOptional",
      () => refusal("OptionalChain", [], [x(), N.ChainMember.build(["continuous", "a"], [])]),
      "structural rule violated for OptionalChain",
    ],
    [
      "singleDefaultClause",
      () => refusal("SwitchStmt", [], [x(), clause("default"), clause("default")]),
      "structural rule violated for SwitchStmt",
    ],
    [
      "paramListOrder (rest last)",
      () => refusal("ParamList", [], [rest(), param("a")]),
      "structural rule violated for ParamList",
    ],
    [
      "paramListOrder (optional suffix)",
      () => refusal("ParamList", [], [param("a", "optional"), param("b")]),
      "structural rule violated for ParamList",
    ],
    [
      "objectMethodValue",
      () => refusal("MethodProp", ["m"], [fn("ordinary", "named")]),
      "structural rule violated for MethodProp",
    ],
    [
      "objectMethodValue (computed)",
      () => refusal("ComputedMethodProp", [], [x(), fn("ordinary", "named")]),
      "structural rule violated for ComputedMethodProp",
    ],
    [
      "uniqueTypeParamNames",
      () => refusal("TypeParams", [], [typeParam("T"), typeParam("T")]),
      "structural rule violated for TypeParams",
    ],
    [
      "restLast",
      () => refusal("ArrayPattern", [], [N.RestElement.build([], [x()]), x()]),
      "structural rule violated for ArrayPattern",
    ],
    [
      "serverTierFlavor",
      () =>
        refusal(
          "FuncDecl",
          ["f", "server", "generator"],
          [params(), missing(), N.Block.build([], []), missing()],
        ),
      "bad atoms for FuncDecl: [f, server, generator]",
    ],
    [
      "inlineServerAsync",
      () =>
        refusal(
          "InlineServerCallableDecl",
          ["named", "async"],
          [params(), missing(), N.Block.build([], []), missing()],
        ),
      "bad atoms for InlineServerCallableDecl: [named, async]",
    ],
  ] as const)("%s refuses with KST_MALFORMED_WIRE_INPUT", (_rule, run, detail) => {
    expect(run()).toBe(`KST_MALFORMED_WIRE_INPUT: ${detail}`);
  });

  test("the rules admit their valid forms", () => {
    expect(() =>
      makeNode(
        "RouterServerQueryDecl",
        ["todos", "live-refresh", "r"],
        [call(), N.ObjectLit.build([], [N.Prop.build(["pollIntervalMs"], [num("5")])])],
      ),
    ).not.toThrow();
    expect(() => makeNode("RouterClientActionDecl", ["save"], [call(), missing()])).not.toThrow();
    expect(() => makeNode("Yield", ["delegate"], [x()])).not.toThrow();
    expect(() =>
      makeNode("ParamList", [], [param("a"), param("b", "optional"), rest()]),
    ).not.toThrow();
    expect(() => makeNode("MethodProp", ["m"], [fn("async")])).not.toThrow();
    expect(() =>
      makeNode("SwitchStmt", [], [x(), clause("case"), clause("default")]),
    ).not.toThrow();
  });
});
