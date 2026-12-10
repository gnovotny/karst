import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { expect, test } from "vitest";

import {
  collectScopeBindings,
  FUEL_COST,
  nodeOf,
  SERVER_TIER_ATOM,
  validateNode,
} from "../src/index";
import type { NormNode } from "../src/index";
import { typeAnnFrom } from "./type-text";

// Tree-bearing normal form: element kinds, placement and fuel.

const ID = `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

const node = (
  kind: NormNode["kind"],
  atoms: readonly string[] = [],
  children: readonly NormNode[] = [],
): NormNode => nodeOf({ kind, atoms, children, id: ID });

const missing = (): NormNode => node("Missing");
const ident = (name: string): NormNode => node("Ident", [name]);
const attr = (name: string, value: NormNode): NormNode => node("Attr", [name], [value]);
/** `Call [callee, TypeArgs|Missing, ...args]`. */
const call = (callee: NormNode, ...args: NormNode[]): NormNode =>
  node("Call", [], [callee, missing(), ...args]);
/** `Element [tag]`: `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const element = (
  tag = "Stack",
  attrs: readonly NormNode[] = [],
  content: readonly NormNode[] = [],
  options: { readonly typeArgs?: NormNode; readonly ref?: NormNode } = {},
): NormNode =>
  node(
    "Element",
    [tag],
    [
      node("AttrList", [], attrs),
      options.typeArgs ?? missing(),
      options.ref ?? missing(),
      ...content,
    ],
  );
/** `Param [name]`: `[type|Missing, default|Missing]`. */
const param = (name: string, type: NormNode = missing()): NormNode =>
  node("Param", [name], [type, missing()]);
/** `Arrow`: `[ParamList, returnType|Missing, body, typeParams|Missing]`. */
const arrow = (
  params: readonly NormNode[],
  body: NormNode,
  options: { readonly atoms?: readonly string[]; readonly returnType?: NormNode } = {},
): NormNode =>
  node("Arrow", options.atoms ?? [], [
    node("ParamList", [], params),
    options.returnType ?? missing(),
    body,
    missing(),
  ]);
const funcDecl = (
  atoms: readonly string[],
  params: readonly NormNode[],
  body: NormNode,
): NormNode =>
  node("FuncDecl", atoms, [node("ParamList", [], params), missing(), body, missing(), missing()]);
/** `ComponentDecl [name]`: `[params|Missing, returnType|Missing, Block, typeParams|Missing, declaratorType|Missing, instance|Missing]`. */
const component = (name: string, params: NormNode, body: NormNode): NormNode =>
  node("ComponentDecl", [name], [params, missing(), body, missing(), missing(), missing()]);
const propsParam = (type: string): NormNode =>
  node("ComponentPropsParam", ["props"], [typeAnnFrom(type, node)]);
const destructured = (bindings: readonly string[], type: string): NormNode =>
  node("ComponentParams", bindings, [typeAnnFrom(type, node)]);
const componentBlock = (...statements: NormNode[]): NormNode => node("Block", [], statements);
const returned = (value: NormNode): NormNode => node("Return", [], [value]);

test("validateNode accepts an Element with an AttrList and element/text content", () => {
  const root = element(
    "Stack",
    [attr("gap", node("NumLit", ["2"]))],
    [element("div"), node("JsxText", ["hello"])],
  );

  expect(() => validateNode(root)).not.toThrow();
});

test("Element attrs live only in the AttrList, never in content", () => {
  // The old "strict prefix" rule: an Attr after content is now an Attr in the content field.
  const attrInContent = element("Stack", [], [element(), attr("gap", node("NumLit", ["2"]))]);
  const contentInAttrs = node(
    "Element",
    ["Stack"],
    [node("AttrList", [], [element()]), missing(), missing()],
  );

  expect(() => validateNode(attrInContent)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => validateNode(contentInAttrs)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test.each(["gap", "id", "use", "onTap"])("Element rejects duplicate %s attrs", (name) => {
  const root = element("Stack", [
    attr(name, node("StrLit", ["first"])),
    attr(name, node("StrLit", ["second"])),
  ]);

  expect(() => validateNode(root)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

// #114①: zero-arg Ident Call is the general value-prop read
// wire (and platform read slots). Malformed Calls (non-Ident / arity) still
// reject; view/keyFn containment is exercised under parent Element contracts.
test("Attr admits a zero-arg Ident Call value (read wire)", () => {
  expect(() => validateNode(attr("value", call(ident("draft"))))).not.toThrow();
});

test("Attr admits a non-bare Call as a lifted read-position expression", () => {
  // General Call trees are admitted on value/read slots (memo body slice);
  // provenance is graph reparse-congruence, not structural validateNode.
  expect(() =>
    validateNode(attr("gap", call(ident("makeGap"), node("NumLit", ["1"])))),
  ).not.toThrow();
});

test("Attr admits a direct Ident factory Call in event position", () => {
  expect(() => validateNode(attr("onSave", call(ident("draft"))))).not.toThrow();
});

test("Attr admits direct Ident factory Call arguments in event position", () => {
  expect(() => validateNode(attr("onTap", call(ident("a"), ident("b"))))).not.toThrow();
});

test("Attr admits any expression in event position", () => {
  const member = (name: string, object: NormNode): NormNode => node("Member", [name], [object]);
  for (const value of [
    member("press", ident("api")),
    member("press", member("actions", ident("api"))),
    call(member("make", ident("factory")), ident("handler")),
    call(ident("make"), node("Spread", [], [ident("handlers")])),
    member("press", call(ident("make"))),
    node("Index", [], [ident("api"), node("StrLit", ["press"])]),
    node("Unary", ["!"], [member("press", ident("api"))]),
  ]) {
    expect(() => validateNode(attr("onTap", value))).not.toThrow();
  }
});

const handlerArrow = (params: readonly NormNode[], atoms: readonly string[] = []): NormNode =>
  arrow(params, node("Block"), { atoms });

const objectHandlerParam = (): NormNode =>
  node(
    "PatternParam",
    [],
    [
      typeAnnFrom("{ currentTarget: { value: string }; type: string }", node),
      node(
        "ObjectPattern",
        [],
        [
          node(
            "PatternProp",
            ["currentTarget"],
            [
              node(
                "ObjectPattern",
                [],
                [node("PatternProp", ["value"], [ident("next"), missing()])],
              ),
              missing(),
            ],
          ),
          node("PatternProp", ["type"], [ident("type"), missing()]),
        ],
      ),
      missing(),
    ],
  );

test("bind-position handlers admit untyped identifiers and nested static object patterns", () => {
  expect(() => validateNode(attr("onInput", handlerArrow([param("event")])))).not.toThrow();
  expect(() => validateNode(attr("onClick", handlerArrow([param("a"), param("b")])))).not.toThrow();
  expect(() => validateNode(attr("onInput", handlerArrow([objectHandlerParam()])))).not.toThrow();
});

test("bind-position handlers admit the async marker with a Block body", () => {
  expect(() => validateNode(attr("onClick", handlerArrow([], ["async"])))).not.toThrow();
});

test.each([
  ["default", [node("Param", ["a"], [missing(), node("NumLit", ["1"])])]],
  [
    "array",
    [node("PatternParam", [], [missing(), node("ArrayPattern", [], [ident("a")]), missing()])],
  ],
  [
    "rest",
    [node("PatternParam", [], [missing(), node("RestElement", [], [ident("a")]), missing()])],
  ],
] as const)("bind-position handlers admit %s parameter shapes", (_label, params) => {
  expect(() => validateNode(attr("onClick", handlerArrow(params)))).not.toThrow();
});

test("Element carries a registry-key atom; explicit type arguments are a TypeArgs child", () => {
  const typeArgs = node(
    "TypeArgs",
    [],
    [typeAnnFrom("string", node), typeAnnFrom("{ id: number; }", node)],
  );
  expect(() => validateNode(element("Stack", [], [], { typeArgs }))).not.toThrow();
  expect(() =>
    validateNode(node("Element", [], [node("AttrList"), missing(), missing()])),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() =>
    validateNode(node("Element", ["Stack", "string"], [node("AttrList"), missing(), missing()])),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => validateNode(element("Stack", [], [], { typeArgs: node("TypeArgs") }))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("a direct Module VarDecl admits Element in its init slot", () => {
  const declaration = node("VarDecl", ["const"], [ident("root"), missing(), element(), missing()]);

  expect(() => validateNode(node("Module", [], [declaration]))).not.toThrow();
});

test("a compiled-client callable admits Element and Fragment values in its body", () => {
  const declaration = funcDecl(
    ["helper"],
    [param("label")],
    componentBlock(returned(element("Stack", [], [node("Fragment", [], [element("Text")])]))),
  );

  expect(() => validateNode(node("Module", [], [declaration]))).not.toThrow();
});

test("a decoded forged PropRead outside a real component or template is rejected", () => {
  const forged = node(
    "Module",
    [],
    [
      funcDecl(
        ["helper"],
        [param("props")],
        componentBlock(returned(element("Text", [], [node("PropRead", ["props", "label"])]))),
      ),
    ],
  );

  expect(() => validateNode(forged)).toThrowError(/PropRead root "props" is not a parameter/);
});

test("server-tier callable placement rejects JSX values, including nested arrows", () => {
  const nested = arrow([], element("Text"));
  const server = funcDecl(
    ["server", SERVER_TIER_ATOM],
    [],
    componentBlock(
      node("VarDecl", ["const"], [ident("render"), missing(), nested, missing()]),
      returned(node("NumLit", ["0"])),
    ),
  );

  expect(() => validateNode(node("Module", [], [server]))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("module-scope JSX is a component value anywhere in a client statement", () => {
  const declaration = (init: ReturnType<typeof element>) =>
    node("VarDecl", ["const"], [ident("root"), missing(), init, missing()]);
  const fragment = node("Fragment", [], [element()]);
  const object = node("ObjectLit", [], [node("Prop", ["header"], [element()])]);
  const array = node("ArrayLit", [], [element(), fragment]);
  const conditional = node("Cond", [], [ident("flag"), element(), fragment]);
  for (const init of [fragment, object, array, conditional]) {
    expect(() => validateNode(node("Module", [], [declaration(init)]))).not.toThrow();
  }
  const statement = node("ExprStmt", [], [call(ident("render"), element())]);
  expect(() => validateNode(node("Module", [], [statement]))).not.toThrow();
});

test("Call rejects Element arguments because Element is not an expression kind", () => {
  expect(() => validateNode(call(ident("render"), element()))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

// RefWire Ident atom must be authorable (isIdentAtom). A hostile
// atom that would print as an attribute injection is a KST_MALFORMED_WIRE_INPUT structural
// violation at validateNode — not deferred to a downstream print/reparse fixpoint.
test("RefWire refuses a non-identifier Ident atom as KST_MALFORMED_WIRE_INPUT (injection fence)", () => {
  const hostile = element("Input", [attr("value", node("StrLit", ["x"]))], [], {
    ref: node("RefWire", [], [ident("r} hacked={r")]),
  });
  expect(() => validateNode(hostile)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("RefWire admits a legal Ident atom under Element", () => {
  const ok = element("Input", [attr("value", node("StrLit", ["x"]))], [], {
    ref: node("RefWire", [], [ident("inputRef")]),
  });
  expect(() => validateNode(ok)).not.toThrow();
});

test("Element has its specified deterministic fuel cost", () => {
  expect(FUEL_COST.Element).toBe(3);
});

// ── template-arrow wire validation ────────────────────

const templateArrow = (
  content: readonly NormNode[] = [],
  binder = "item",
  attrs: readonly NormNode[] = [],
): NormNode => arrow([param(binder)], element("Text", attrs, content));

const forElement = (template: NormNode): NormNode =>
  element("For", [attr("each", call(ident("items")))], [template]);

test("a canonical For template arrow validates", () => {
  expect(() => validateNode(forElement(templateArrow([node("PropRead", ["item"])])))).not.toThrow();
});

test("a nested handler parameter stays an ordinary identifier inside a For template", () => {
  const handler = (binder: string, argument: NormNode): NormNode =>
    arrow(
      [param(binder)],
      call(ident("runToggle"), node("Member", ["id"], [node("PropRead", ["item"])]), argument),
    );
  const withHandler = (value: NormNode): NormNode =>
    forElement(templateArrow([element("input", [attr("onChange", value)])]));

  const eventRead = node(
    "Member",
    ["checked"],
    [node("Member", ["currentTarget"], [ident("event")])],
  );
  expect(() => validateNode(withHandler(handler("event", eventRead)))).not.toThrow();
  const shadowingHandler = arrow([param("item")], call(ident("runToggle"), ident("item")));
  expect(() => validateNode(withHandler(shadowingHandler))).not.toThrow();
  expect(() => validateNode(withHandler(handler("event", ident("item"))))).toThrowError(
    /template binder occurrence in value position/,
  );
});

test("a platform template PropRead cannot be forged as a component-prop assignment target", () => {
  const write = node(
    "Assign",
    ["="],
    [node("PropRead", ["item", "text"]), node("StrLit", ["next"])],
  );
  const button = element("button", [attr("onClick", arrow([], write))]);
  expect(() => validateNode(forElement(templateArrow([button])))).toThrowError(
    /template item PropRead is not a component prop assignment target/,
  );
});

test("a component template arrow may return a Fragment without global expression widening", () => {
  const rows = component(
    "Rows",
    propsParam("RowsProps"),
    componentBlock(
      returned(
        element(
          "For",
          [attr("each", node("PropRead", ["rows"]))],
          [arrow([param("row")], node("Fragment", [], [node("PropRead", ["row"])]))],
        ),
      ),
    ),
  );

  expect(() => validateNode(rows)).not.toThrow();
});

test("a component template keeps outer props distinct from its item binder", () => {
  const rows = component(
    "Rows",
    destructured(["rows", "rows", "title", "title"], "RowsProps"),
    componentBlock(
      returned(
        element(
          "For",
          [attr("each", node("PropRead", ["rows"]))],
          [
            arrow(
              [param("row")],
              node("Fragment", [], [node("PropRead", ["row"]), node("PropRead", ["title"])]),
            ),
          ],
        ),
      ),
    ),
  );

  expect(() => validateNode(rows)).not.toThrow();
});

test("component-local signal and memo reads coexist with prop and template reads", () => {
  const rows = component(
    "Rows",
    destructured(["title", "title"], "RowsProps"),
    componentBlock(
      node(
        "VarDecl",
        ["const"],
        [
          node("ArrayPattern", [], [ident("editing"), ident("setEditing")]),
          missing(),
          call(ident("createSignal"), node("BoolLit", ["false"])),
          missing(),
        ],
      ),
      node(
        "VarDecl",
        ["const"],
        [
          ident("visible"),
          missing(),
          call(ident("createMemo"), arrow([], node("ArrayLit"))),
          missing(),
        ],
      ),
      returned(
        element(
          "For",
          [attr("each", call(ident("visible")))],
          [
            arrow(
              [param("row")],
              element(
                "Show",
                [attr("when", call(ident("editing")))],
                [node("Fragment", [], [node("PropRead", ["row"]), node("PropRead", ["title"])])],
              ),
            ),
          ],
        ),
      ),
    ),
  );

  expect(() => validateNode(rows)).not.toThrow();
});

test("a platform template carries component-value Fragment authority", () => {
  const template = forElement(
    arrow([param("row")], node("Fragment", [], [node("PropRead", ["row"])])),
  );

  expect(() => validateNode(template)).not.toThrow();
});

test("platform template wire arity is the installed For type's", () => {
  const arrowWith = (names: readonly string[]) =>
    forElement(
      arrow(
        names.map((name) => param(name)),
        node("StrLit", ["row"]),
      ),
    );
  expect(() => validateNode(arrowWith(["item", "index"]))).not.toThrow();
  expect(() => validateNode(arrowWith(["item"]))).not.toThrow();
  expect(() => validateNode(arrowWith([]))).not.toThrow();
  expect(() => validateNode(arrowWith(["a", "b", "c"]))).not.toThrow();
});

test("a template item binder shadows an outer prop's printable local", () => {
  const rows = component(
    "Rows",
    destructured(["title", "label"], "RowsProps"),
    componentBlock(
      returned(
        element(
          "For",
          [attr("each", node("ArrayLit"))],
          [arrow([param("label")], element("span", [], [node("PropRead", ["title"])]))],
        ),
      ),
    ),
  );

  expect(() => validateNode(rows)).toThrowError(
    /^KST_MALFORMED_WIRE_INPUT: PropRead root "title" is shadowed by printable local "label" at this position$/,
  );
});

test("a template callback may have a Block body", () => {
  const outer = forElement(
    arrow([param("item")], node("Block", [], [node("Return", [], [node("PropRead", ["item"])])])),
  );
  expect(() => validateNode(outer)).not.toThrow();
});

test("an unauthorable canonical binder token as a wire atom fails closed", () => {
  const laundered = forElement(templateArrow([ident("0:tpl-binder:0:0")]));
  expect(() => validateNode(laundered)).toThrowError(/not an authorable identifier/);
});

test("For.each may call a template accessor at the wire", () => {
  const inner = element(
    "For",
    [attr("each", call(ident("item")))],
    [templateArrow([node("PropRead", ["row"])], "row")],
  );
  const outer = forElement(arrow([param("item")], element("Stack", [], [inner])));
  expect(() => validateNode(outer)).not.toThrow();
});

test("nested For accessor and function-valued item calls validate in ordinary attributes", () => {
  const inner = element(
    "For",
    [attr("each", call(ident("week")))],
    [arrow([param("day")], element("DatePickerTableCell", [attr("value", call(ident("day")))]))],
  );
  const outer = forElement(arrow([param("week")], element("Stack", [], [inner])));
  expect(() => validateNode(outer)).not.toThrow();
});

test("a typed template param and return annotation validate at the wire", () => {
  const typedParam = forElement(
    arrow(
      [param("item", typeAnnFrom("Task", node))],
      element("Text", [], [node("PropRead", ["item"])]),
    ),
  );
  expect(() => validateNode(typedParam)).not.toThrow();
  const typedReturn = forElement(
    arrow([param("item")], element("Text", [], [node("PropRead", ["item"])]), {
      returnType: typeAnnFrom("JSX.Element", node),
    }),
  );
  expect(() => validateNode(typedReturn)).not.toThrow();
});

test("a template subtree preserves authored attribute order", () => {
  const unsorted = forElement(
    arrow(
      [param("item")],
      element("Text", [attr("zed", node("StrLit", ["z"])), attr("alpha", node("StrLit", ["a"]))]),
    ),
  );
  expect(() => validateNode(unsorted)).not.toThrow();
  // For content 0 is child 3; the arrow body is child 2; the body's AttrList is child 0.
  expect(
    unsorted.children[3]!.children[2]!.children[0]!.children.map((child) => child.atoms[0]),
  ).toEqual(["zed", "alpha"]);
});

test("a binder occurrence spelled Ident in element position fails closed (canonical spelling is PropRead)", () => {
  const identSpelled = forElement(templateArrow([], "item", [attr("task", ident("item"))]));
  expect(() => validateNode(identSpelled)).toThrowError(/PropRead, never an Ident/);
});

test("an ancestor template accessor may feed nested For.each at the wire", () => {
  const inner = element(
    "For",
    [attr("each", call(ident("group")))],
    [templateArrow([node("PropRead", ["row"])], "row")],
  );
  const outer = forElement(arrow([param("group")], element("Stack", [], [inner])));
  expect(() => validateNode(outer)).not.toThrow();
});

test("a type annotation inside a template subtree validates", () => {
  const typedNestedKey = element(
    "For",
    [
      attr("each", node("PropRead", ["item", "rows"])),
      attr("keyed", arrow([param("r", typeAnnFrom("T", node))], ident("r"))),
    ],
    [templateArrow([node("PropRead", ["row"])], "row")],
  );
  const outer = forElement(arrow([param("item")], element("Stack", [], [typedNestedKey])));
  expect(() => validateNode(outer)).not.toThrow();
});

test("a native Show condition may call the annotated component parameter at the wire", () => {
  const card = component(
    "Card",
    propsParam("CardProps"),
    componentBlock(
      returned(element("Show", [attr("when", call(ident("props")))], [node("JsxText", ["x"])])),
    ),
  );
  // Installed type admission owns callability; this stays the component binding.
  expect(() => validateNode(card)).not.toThrow();
  expect([...collectScopeBindings(card)]).toEqual(["props"]);
});

test("canonical wire atoms reject malformed literals while attributes retain authored order", () => {
  const withAttrs = (...attrs: NormNode[]) => forElement(templateArrow([], "item", attrs));
  for (const literal of ["null", "true", "false"]) {
    const literalIdent = withAttrs(attr("value", ident(literal)));
    expect(() => validateNode(literalIdent)).toThrowError(/not an authorable identifier/);
  }

  const badNum = withAttrs(attr("value", node("NumLit", ["1e3"])));
  expect(() => validateNode(badNum)).toThrowError(/canonical spelling/);

  const badBool = withAttrs(attr("value", node("BoolLit", ["yes"])));
  expect(() => validateNode(badBool)).toThrowError(/not canonical/);

  // id has no priority over other authored attributes. Both orders validate.
  const alphaThenId = withAttrs(
    attr("alpha", node("StrLit", ["a"])),
    attr("id", node("StrLit", ["x"])),
  );
  expect(() => validateNode(alphaThenId)).not.toThrow();
  // The opposite authored order remains valid as a distinct tree.
  const idThenAlpha = withAttrs(
    attr("id", node("StrLit", ["x"])),
    attr("alpha", node("StrLit", ["a"])),
  );
  expect(() => validateNode(idThenAlpha)).not.toThrow();
});

test("undefined remains an identifier in templates and obeys template binding spelling", () => {
  const globalRead = forElement(
    templateArrow([], "item", [
      attr("value", node("Logical", ["??"], [node("PropRead", ["item"]), ident("undefined")])),
    ]),
  );
  expect(() => validateNode(globalRead)).not.toThrow();
  const localRead = forElement(templateArrow([node("PropRead", ["undefined"])], "undefined"));
  expect(() => validateNode(localRead)).not.toThrow();
  const forgedGlobal = forElement(templateArrow([ident("undefined")], "undefined"));
  expect(() => validateNode(forgedGlobal)).toThrowError(/PropRead, never an Ident/);
});

test("a native Show condition inside a For template may call the enclosing component parameter", () => {
  // Card(props) → For template → inner read slot calls props() — lexically the
  // component param, even though the template replaced the inner scope.
  const inner = element("Show", [attr("when", call(ident("props")))], [node("JsxText", ["x"])]);
  const card = component(
    "Card",
    propsParam("CardProps"),
    componentBlock(
      returned(
        element(
          "For",
          [attr("each", call(ident("items")))],
          [arrow([param("item")], element("Stack", [], [inner]))],
        ),
      ),
    ),
  );
  expect(() => validateNode(card)).not.toThrow();
  expect([...collectScopeBindings(card)]).toEqual(["props"]);
});

test("native Show conditions admit module and destructured prop calls while only the local alias binds", () => {
  // Only the LOCAL binds; the property name stays free for module readables.
  const showCalling = (name: string) =>
    component(
      "Card",
      destructured(["source", "local"], "P"),
      componentBlock(
        returned(element("Show", [attr("when", call(ident(name)))], [node("JsxText", ["x"])])),
      ),
    );
  expect(() => validateNode(showCalling("source"))).not.toThrow();
  // A native condition may also call the prop alias; installed types own callability.
  const viaLocal = showCalling("local");
  expect(() => validateNode(viaLocal)).not.toThrow();
  expect([...collectScopeBindings(viaLocal)]).toEqual(["local"]);
});
