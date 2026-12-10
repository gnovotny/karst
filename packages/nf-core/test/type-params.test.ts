import { describe, expect, test } from "vitest";

import { validateNode } from "../src/index";
import { ComponentDecl, FunctionLike } from "../src/generated/nodes.gen";
import { n, tree, type ProtoNode } from "./helpers";
import { typeAnnFrom } from "./type-text";

const typeAnn = (text: string) => typeAnnFrom(text, n);
const missing = () => n("Missing");
const param = (name: string, constraint?: string, fallback?: string, modifier?: "const") =>
  n("TypeParam", modifier === undefined ? [name] : [name, modifier], [
    constraint === undefined ? missing() : typeAnn(constraint),
    fallback === undefined ? missing() : typeAnn(fallback),
  ]);
const typeParams = (...params: ProtoNode[]) => n("TypeParams", [], params);
const block = () => n("Block", [], [n("Return", [], [n("Ident", ["x"])])]);
const paramList = () => n("ParamList", [], [n("Param", ["x"], [typeAnn("T"), missing()])]);
const funcDecl = (typeParamsSlot: ProtoNode = missing()) =>
  n("FuncDecl", ["id"], [paramList(), typeAnn("T"), block(), typeParamsSlot, missing()]);

describe("TypeParams on function-like nodes", () => {
  test("FuncDecl, FunctionExpr and Arrow accept an optional trailing TypeParams", () => {
    const list = typeParams(param("T", "{ id: string }", "Row", "const"), param("U"));
    for (const node of [
      funcDecl(list),
      n("FunctionExpr", ["ordinary"], [paramList(), missing(), block(), list]),
      n("Arrow", [], [paramList(), missing(), n("Ident", ["x"]), list]),
    ]) {
      const validated = tree(node);
      expect(() => validateNode(validated)).not.toThrow();
      expect(FunctionLike.is(validated) && FunctionLike.typeParams(validated)?.kind).toBe(
        "TypeParams",
      );
    }
  });

  test("a function without type parameters stores Missing in its fixed type-parameter slot", () => {
    const validated = tree(funcDecl());
    expect(() => validateNode(validated)).not.toThrow();
    expect(validated.children).toHaveLength(5);
    expect(validated.children[3]!.kind).toBe("Missing");
    expect(validated.children[4]!.kind).toBe("Missing");
    expect(FunctionLike.is(validated) && FunctionLike.typeParams(validated)).toBeUndefined();
    // The slot is fixed arity: dropping it is not the empty form.
    expect(() =>
      validateNode(tree(n("FuncDecl", ["id"], [paramList(), typeAnn("T"), block()]))),
    ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  });

  test("malformed type-parameter lists refuse with the IR code", () => {
    const refusals: ProtoNode[] = [
      funcDecl(typeParams()),
      funcDecl(typeParams(param("T"), param("T"))),
      funcDecl(typeParams(param("__t_T"))),
      funcDecl(typeParams(param("T", undefined, undefined, "in" as "const"))),
      funcDecl(typeParams(n("TypeParam", ["T"], [n("Ident", ["x"]), missing()]))),
      funcDecl(typeParams(n("TypeParam", ["T"], [missing()]))),
      funcDecl(typeAnn("T")),
      n("FuncDecl", ["id"], [paramList(), typeAnn("T"), typeParams(param("T")), block()]),
    ];
    for (const node of refusals) {
      expect(() => validateNode(tree(node)), JSON.stringify(node)).toThrowError(
        /KST_MALFORMED_WIRE_INPUT/,
      );
    }
  });

  test("server callables take an optional trailing type-parameter list", () => {
    const inline = tree(
      n(
        "Module",
        [],
        [
          n(
            "InlineServerCallableDecl",
            ["save"],
            [paramList(), missing(), block(), typeParams(param("T")), missing()],
          ),
        ],
      ),
    );
    expect(() => validateNode(inline)).not.toThrow();
    const serverTier = tree(
      n(
        "Module",
        [],
        [
          n(
            "FuncDecl",
            ["load", "server"],
            [paramList(), missing(), block(), typeParams(param("T")), missing()],
          ),
        ],
      ),
    );
    expect(() => validateNode(serverTier)).not.toThrow();
    const misplaced = tree(
      n(
        "Module",
        [],
        [n("InlineServerCallableDecl", ["save"], [paramList(), missing(), block(), block()])],
      ),
    );
    expect(() => validateNode(misplaced)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  });

  test("a platform template arrow may take type parameters", () => {
    const element = (tag: string, attributes: ProtoNode[], content: ProtoNode[]) =>
      n("Element", [tag], [n("AttrList", [], attributes), missing(), missing(), ...content]);
    const template = (typeParamsSlot: ProtoNode) =>
      tree(
        n(
          "ComponentDecl",
          ["Rows"],
          [
            missing(),
            missing(),
            n(
              "Block",
              [],
              [
                n(
                  "Return",
                  [],
                  [
                    element(
                      "For",
                      [n("Attr", ["each"], [n("ArrayLit")])],
                      [
                        n(
                          "Arrow",
                          [],
                          [
                            n("ParamList", [], [n("Param", ["item"], [missing(), missing()])]),
                            missing(),
                            element("span", [], [n("JsxText", ["row"])]),
                            typeParamsSlot,
                          ],
                        ),
                      ],
                    ),
                  ],
                ),
              ],
            ),
            missing(),
            missing(),
          ],
        ),
      );
    expect(() => validateNode(template(missing()))).not.toThrow();
    expect(() => validateNode(template(typeParams(param("T"))))).not.toThrow();
  });
});

describe("TypeParams on ComponentDecl", () => {
  test("the list trails the block and is exposed by the ComponentDecl accessors", () => {
    const component = tree(
      n(
        "ComponentDecl",
        ["List"],
        [
          n("ComponentPropsParam", ["props"], [typeAnn("ListProps<Row>")]),
          typeAnn("JSX.Element"),
          n("Block", [], [n("Return", [], [n("NullLit")])]),
          typeParams(param("Row")),
          missing(),
        ],
      ),
    );
    expect(() => validateNode(component)).not.toThrow();
    if (!ComponentDecl.is(component)) throw new Error("expected ComponentDecl");
    expect(ComponentDecl.body(component).kind).toBe("Block");
    expect(ComponentDecl.typeParams(component)?.kind).toBe("TypeParams");
  });

  test("a TypeParams child anywhere but last refuses", () => {
    const component = tree(
      n(
        "ComponentDecl",
        ["List"],
        [typeParams(param("Row")), missing(), n("Block", [], []), missing()],
      ),
    );
    expect(() => validateNode(component)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  });
});
