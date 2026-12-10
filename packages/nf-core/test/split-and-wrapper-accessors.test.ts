import { describe, expect, test } from "vitest";

import * as N from "../src/generated/nodes.gen";
import { typeNodeText, validateNode, type NormNode, type NormNodeOf } from "../src/index";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";
import { packageImportSpecifier } from "../src/index";

// The split kinds and the wrapper lists read through generated accessors
// (docs/specs/nf-ir.md#node-model).

const expectKind = <K extends NormNode["kind"]>(node: NormNode, kind: K): NormNodeOf<K> => {
  if (node.kind !== kind) throw new Error(`expected ${kind}, got ${node.kind}`);
  return node as NormNodeOf<K>;
};
const missing = () => n("Missing");
const fnExpr = () =>
  n("FunctionExpr", ["ordinary"], [n("ParamList"), missing(), n("Block"), missing()]);

describe("split kinds", () => {
  test("each split kind reads its fields", () => {
    const method = expectKind(tree(n("MethodProp", ["m"], [fnExpr()])), "MethodProp");
    expect([N.MethodProp.key(method), N.MethodProp.method(method).kind]).toEqual([
      "m",
      "FunctionExpr",
    ]);
    expect(method.children[N.MethodProp.slots.method]).toBe(N.MethodProp.method(method));

    const computed = expectKind(
      tree(n("ComputedMethodProp", [], [n("StrLit", ["k"]), fnExpr()])),
      "ComputedMethodProp",
    );
    expect([
      N.ComputedMethodProp.key(computed).kind,
      N.ComputedMethodProp.method(computed).kind,
    ]).toEqual(["StrLit", "FunctionExpr"]);

    const collection = expectKind(
      tree(n("CollectionDecl", [], [n("StrLit", ["todos"]), n("ObjectLit"), n("Missing")])),
      "CollectionDecl",
    );
    expect([
      N.CollectionDecl.name(collection).kind,
      N.CollectionDecl.fields(collection).kind,
    ]).toEqual(["StrLit", "ObjectLit"]);
    expect(N.CollectionDecl.options(collection)).toBeUndefined();
    expect(N.CollectionDecl.slots).toEqual({ name: 0, fields: 1, options: 2 });
    const titled = expectKind(
      tree(n("CollectionDecl", [], [n("StrLit", ["todos"]), n("ObjectLit"), n("ObjectLit")])),
      "CollectionDecl",
    );
    expect(N.CollectionDecl.options(titled)?.kind).toBe("ObjectLit");

    const rest = expectKind(
      tree(
        n("PatternParam", [], [missing(), n("RestElement", [], [n("Ident", ["r"])]), missing()]),
      ),
      "PatternParam",
    );
    expect([
      N.PatternParam.type(rest),
      N.PatternParam.pattern(rest).kind,
      N.PatternParam.default(rest),
      N.PatternParam.optional(rest),
    ]).toEqual([undefined, "RestElement", undefined, false]);

    const element = expectKind(
      tree(n("PatternDefault", [], [n("Ident", ["a"]), n("NumLit", ["1"])])),
      "PatternDefault",
    );
    expect([N.PatternDefault.target(element).kind, N.PatternDefault.default(element).kind]).toEqual(
      ["Ident", "NumLit"],
    );

    const clause = expectKind(tree(n("Case", [], [n("Ident", ["x"]), n("Break")])), "Case");
    expect([
      N.Case.test(clause).kind,
      N.Case.statementCount(clause),
      N.Case.statement(clause, 0).kind,
    ]).toEqual(["Ident", 1, "Break"]);
    expect(clause.children[N.Case.statementSlot(clause, 0)]).toBe(N.Case.statement(clause, 0));
    const fallback = expectKind(tree(n("Default", [], [n("Break")])), "Default");
    expect([N.Default.statementCount(fallback), N.Default.statementSlot(fallback, 0)]).toEqual([
      1, 0,
    ]);

    const assertion = expectKind(tree(n("NonNull", [], [n("Ident", ["x"])])), "NonNull");
    expect(N.NonNull.operand(assertion).kind).toBe("Ident");

    const namespace = expectKind(
      tree(n("NamespaceImportDecl", ["package", "m", "type", "ns", "a", "b"])),
      "NamespaceImportDecl",
    );
    expect([
      N.NamespaceImportDecl.targetKind(namespace),
      N.NamespaceImportDecl.target(namespace),
      N.NamespaceImportDecl.mode(namespace),
      N.NamespaceImportDecl.local(namespace),
      N.NamespaceImportDecl.members(namespace),
    ]).toEqual(["package", "m", "type", "ns", ["a", "b"]]);

    const named = expectKind(
      tree(n("ImportDecl", ["project", "m.ts", "value", "a", "b", "type", "T", "T"])),
      "ImportDecl",
    );
    expect([
      N.ImportDecl.typeOnly(named),
      N.ImportDecl.bindingCount(named),
      N.ImportDecl.bindingMode(named, 1),
      N.ImportDecl.bindingImported(named, 0),
      N.ImportDecl.bindingLocal(named, 0),
    ]).toEqual([false, 2, "type", "a", "b"]);

    const props = expectKind(
      tree(n("ComponentPropsParam", ["p"], [typeAnnFrom("P", n)])),
      "ComponentPropsParam",
    );
    expect([N.ComponentPropsParam.local(props), N.ComponentPropsParam.type(props)?.kind]).toEqual([
      "p",
      "TypeAnn",
    ]);
    const destructured = expectKind(
      tree(n("ComponentParams", ["title", "heading", "body", "body"], [typeAnnFrom("P", n)])),
      "ComponentParams",
    );
    expect([
      N.ComponentParams.bindingCount(destructured),
      N.ComponentParams.bindingProp(destructured, 0),
      N.ComponentParams.bindingLocal(destructured, 0),
      N.ComponentParams.bindingLocal(destructured, 1),
    ]).toEqual([2, "title", "heading", "body"]);

    const inline = expectKind(
      tree(
        n("InlineServerFunction", ["async"], [n("ParamList"), missing(), n("Block"), missing()]),
      ),
      "InlineServerFunction",
    );
    expect([
      N.InlineServerFunction.async(inline),
      N.InlineServerFunction.returnType(inline),
      N.InlineServerFunction.typeParams(inline),
    ]).toEqual([true, undefined, undefined]);
    expect(N.FunctionLike.is(inline)).toBe(true);
    expect(N.FunctionLike.body(inline)).toBe(N.InlineServerFunction.body(inline));
  });
});

describe("wrapper lists read flat through their owner", () => {
  test("Element: an AttrList, type arguments, an optional ref and content", () => {
    const element = expectKind(
      tree(
        n(
          "Element",
          ["List"],
          [
            n(
              "AttrList",
              [],
              [
                n("Attr", ["id"], [n("StrLit", ["a"])]),
                n("SpreadAttr", [], [n("Ident", ["rest"])]),
              ],
            ),
            n("TypeArgs", [], [typeAnnFrom("Row", n)]),
            n("RefWire", [], [n("Ident", ["el"])]),
            n("JsxText", ["x"]),
          ],
        ),
      ),
      "Element",
    );
    expect(() =>
      validateNode(
        tree(
          n(
            "Module",
            [],
            [
              n(
                "ComponentDecl",
                ["V"],
                [
                  missing(),
                  missing(),
                  n("Block", [], [n("Return", [], [element as never])]),
                  missing(),
                  missing(),
                ],
              ),
            ],
          ),
        ),
      ),
    ).not.toThrow();
    expect([
      N.Element.tag(element),
      N.Element.typeArgCount(element),
      typeNodeText(N.TypeAnn.type(N.Element.typeArg(element, 0) as never), packageImportSpecifier),
    ]).toEqual(["List", 1, "Row"]);
    expect(N.Element.attrs(element).map((a) => a.kind)).toEqual(["Attr", "SpreadAttr"]);
    expect([N.Element.attrPath(element, 1), N.Element.typeArgPath(element, 0)]).toEqual([
      [0, 1],
      [1, 0],
    ]);
    expect([
      N.Element.ref(element)?.kind,
      N.Element.refSlot(element),
      N.Element.contentChildCount(element),
    ]).toEqual(["RefWire", 2, 1]);
    expect(element.children[N.Element.contentChildSlot(element, 0)]).toBe(
      N.Element.contentChild(element, 0),
    );
    const bare = expectKind(
      tree(n("Element", ["div"], [n("AttrList"), missing(), missing(), n("JsxText", ["x"])])),
      "Element",
    );
    expect([
      N.Element.attrCount(bare),
      N.Element.typeArgCount(bare),
      N.Element.ref(bare),
      N.Element.refSlot(bare),
      N.Element.contentChildCount(bare),
    ]).toEqual([0, 0, undefined, undefined, 1]);
  });

  test("For: a VarDeclList, an initializer expression or Missing; absent fields read undefined", () => {
    const many = expectKind(
      tree(
        n(
          "For",
          [],
          [
            n(
              "VarDeclList",
              [],
              [
                n("VarDecl", ["let"], [n("Ident", ["i"]), missing(), n("NumLit", ["0"])]),
                n("VarDecl", ["let"], [n("Ident", ["j"]), missing(), n("Ident", ["i"])]),
              ],
            ),
            missing(),
            missing(),
            n("Block"),
          ],
        ),
      ),
      "For",
    );
    expect([
      N.For.initDeclarationCount(many),
      N.For.initDeclarationPath(many, 1),
      N.For.initExpression(many),
      N.For.test(many),
      N.For.update(many),
      N.For.bodySlot(many),
    ]).toEqual([2, [0, 1], undefined, undefined, undefined, 3]);
    const expression = expectKind(
      tree(n("For", [], [n("Ident", ["x"]), n("Ident", ["t"]), missing(), n("Block")])),
      "For",
    );
    expect([
      N.For.initDeclarationCount(expression),
      N.For.initExpression(expression)?.kind,
      N.For.initExpressionSlot(expression),
      N.For.test(expression)?.kind,
      N.For.testSlot(expression),
    ]).toEqual([0, "Ident", 0, "Ident", 1]);
    const none = expectKind(
      tree(n("For", [], [missing(), missing(), missing(), n("Block")])),
      "For",
    );
    expect([
      N.For.initDeclarationCount(none),
      N.For.initExpression(none),
      N.For.initExpressionSlot(none),
      N.For.body(none).kind,
    ]).toEqual([0, undefined, undefined, "Block"]);
  });

  test("ComponentDecl, InterfaceDecl, Param, Try: absent fields are Missing and read undefined", () => {
    const component = expectKind(
      tree(n("ComponentDecl", ["View"], [missing(), missing(), n("Block"), missing(), missing()])),
      "ComponentDecl",
    );
    expect([
      N.ComponentDecl.params(component),
      N.ComponentDecl.returnType(component),
      N.ComponentDecl.typeParams(component),
      N.ComponentDecl.paramsSlot(component),
      N.ComponentDecl.bodySlot(component),
    ]).toEqual([undefined, undefined, undefined, undefined, 2]);
    const iface = expectKind(
      tree(
        n(
          "InterfaceDecl",
          ["Shape"],
          [
            n("InterfaceMembers"),
            n("InterfaceHeritageList", [], [n("TypeRef", ["Base"])]),
            missing(),
          ],
        ),
      ),
      "InterfaceDecl",
    );
    expect([
      N.InterfaceDecl.heritageClauseCount(iface),
      N.InterfaceDecl.heritageClausePath(iface, 0),
      N.InterfaceDecl.typeParams(iface),
      N.InterfaceDecl.typeParamsSlot(iface),
    ]).toEqual([1, [1, 0], undefined, undefined]);
    const param = expectKind(tree(n("Param", ["a", "optional"], [missing(), missing()])), "Param");
    expect([
      N.Param.name(param),
      N.Param.optional(param),
      N.Param.type(param),
      N.Param.default(param),
    ]).toEqual(["a", true, undefined, undefined]);
    const attempt = expectKind(
      tree(
        n(
          "Try",
          [],
          [n("Block"), n("Ident", ["e"]), typeAnnFrom("unknown", n), n("Block"), missing()],
        ),
      ),
      "Try",
    );
    expect([
      N.Try.catchBinding(attempt)?.kind,
      N.Try.catchType(attempt)?.children[0]!.atoms[0],
      N.Try.catchBlock(attempt)?.kind,
      N.Try.finallyBlock(attempt),
    ]).toEqual(["Ident", "unknown", "Block", undefined]);
  });
});

describe("types", () => {
  test("wrong-kind calls and impossible split guards do not compile", () => {
    const fn = expectKind(
      tree(n("FuncDecl", ["f"], [n("ParamList"), missing(), n("Block"), missing()])),
      "FuncDecl",
    );
    const prop = expectKind(tree(n("Prop", ["k"], [n("NumLit", ["1"])])), "Prop");
    const param = expectKind(tree(n("Param", ["a"], [missing(), missing()])), "Param");
    // @ts-expect-error a FuncDecl is not a Call
    expect(() => N.Call.argCount(fn)).not.toThrow();
    // @ts-expect-error a FuncDecl is not an Element
    expect(() => N.Element.attrCount(fn)).not.toThrow();
    // @ts-expect-error a Prop is never a MethodProp: the guard under a host-kind check cannot succeed
    expect(N.MethodProp.is(prop)).toBe(false);
    // @ts-expect-error a Param is never a PatternParam
    expect(N.PatternParam.is(param)).toBe(false);
    // A node whose kind is open still admits the guard.
    const open = prop as NormNode;
    expect(N.MethodProp.is(open)).toBe(false);
  });

  test("a field holding several kinds resolves by kind", () => {
    const list = expectKind(
      tree(
        n(
          "ParamList",
          [],
          [
            n("Param", ["a"], [missing(), missing()]),
            n(
              "PatternParam",
              [],
              [
                missing(),
                n("ObjectPattern", [], [n("PatternProp", ["b"], [n("Ident", ["b"]), missing()])]),
                missing(),
              ],
            ),
          ],
        ),
      ),
      "ParamList",
    );
    const read = (i: number): string => {
      const p = N.ParamList.param(list, i);
      return N.Param.is(p) ? N.Param.name(p) : N.PatternParam.pattern(p).kind;
    };
    expect([read(0), read(1)]).toEqual(["a", "ObjectPattern"]);

    const component = expectKind(
      tree(
        n(
          "ComponentDecl",
          ["View"],
          [
            n("ComponentPropsParam", ["p"], [typeAnnFrom("P", n)]),
            missing(),
            n("Block"),
            missing(),
            missing(),
          ],
        ),
      ),
      "ComponentDecl",
    );
    const params = N.ComponentDecl.params(component);
    expect(
      params === undefined
        ? undefined
        : N.ComponentPropsParam.is(params)
          ? N.ComponentPropsParam.local(params)
          : N.ComponentParams.bindingCount(params),
    ).toBe("p");
  });
});
