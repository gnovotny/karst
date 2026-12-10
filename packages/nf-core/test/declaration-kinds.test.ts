import { expect, test } from "vitest";

import {
  EXPR_KINDS,
  FUEL_COST,
  INLINE_SERVER_FUNCTION_NAME,
  KINDS,
  STMT_KINDS,
  collectInlineServerFunctionSites,
  declarationLocalNames,
  decode,
  declStatementBodyNode,
  deepEqualNode,
  encode,
  isActionDecl,
  isCallableRootDecl,
  isLegalInlineServerFunctionContext,
  isExportableDeclaration,
  isGeneratorFunction,
  isQueryDecl,
  retainedServerCallableParts,
  validateNode,
} from "../src/index";
import { Call, ComponentDecl, InlineServerFunction } from "../src/generated/nodes.gen";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

// Kind schema (kinds and arity), wire codec and fuel table.
// Native Solid primitives are ordinary VarDecl/Call. The client handler is an
// ordinary FuncDecl: [ParamList, TypeAnn|Missing, Block, TypeParams|Missing].

type Proto = ReturnType<typeof n>;
const missing = () => n("Missing");
/** `Call` `[callee, TypeArgs|Missing, ...args]` with no type arguments. */
const call = (callee: Proto, ...args: Proto[]) => n("Call", [], [callee, missing(), ...args]);
/** `Element` `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const element = (tag: string, attributes: Proto[] = [], content: Proto[] = []) =>
  n("Element", [tag], [n("AttrList", [], attributes), missing(), missing(), ...content]);
/** `Param` `[type|Missing, default|Missing]`. */
const param = (name: string, type: Proto = missing()) => n("Param", [name], [type, missing()]);
/** Function-like children `[ParamList, returnType|Missing, body, TypeParams|Missing]`. */
const fnSlots = (body: Proto = n("Block"), params: Proto[] = [], returnType: Proto = missing()) => [
  n("ParamList", [], params),
  returnType,
  body,
  missing(),
];
const arrow = (body: Proto, params: Proto[] = []) => n("Arrow", [], fnSlots(body, params));
/** `ComponentDecl` `[params|Missing, returnType|Missing, Block, TypeParams|Missing]`. */
const componentOf = (
  name: string,
  params: Proto | null,
  body: Proto,
  returnType: Proto = missing(),
) => n("ComponentDecl", [name], [params ?? missing(), returnType, body, missing(), missing()]);

const NATIVE_DATA_DECL_KINDS = [
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
] as const;
const DECL_KINDS = ["FuncDecl", "InlineServerCallableDecl", ...NATIVE_DATA_DECL_KINDS] as const;

/** A zero-parameter arrow with an expression body. */
const zeroArgArrow = () => arrow(n("BoolLit", ["true"]));

const signalVar = (
  getter = "draft",
  setter = "setDraft",
  init: ReturnType<typeof n> = n("StrLit", [""]),
) =>
  n(
    "VarDecl",
    ["const"],
    [
      n("ArrayPattern", [], [n("Ident", [getter]), n("Ident", [setter])]),
      n("Missing"),
      call(n("Ident", ["createSignal"]), init),
    ],
  );
const memoVar = (name = "valid") =>
  n(
    "VarDecl",
    ["const"],
    [n("Ident", [name]), n("Missing"), call(n("Ident", ["createMemo"]), zeroArgArrow())],
  );
/** The client handler: an ordinary function, no Arrow wrapper. */
const funcDecl = () => n("FuncDecl", ["save"], fnSlots());

const serverFunctionDecl = () =>
  n(
    "InlineServerCallableDecl",
    ["saveTodo"],
    fnSlots(
      n("Block", [], [n("Return", [], [n("Ident", ["title"])])]),
      [param("title", typeAnnFrom("string", n))],
      typeAnnFrom("Promise<string>", n),
    ),
  );
/** `CoreActionDecl` is `[Call]`; router declarations are `[Call, options|Missing]`. */
const nativeDataSlots = (kind: string, first: Proto) =>
  kind === "CoreActionDecl" ? [first] : [first, missing()];
const nativeDataDecl = (
  kind:
    | "CoreActionDecl"
    | "RouterClientActionDecl"
    | "RouterServerActionDecl"
    | "RouterClientQueryDecl"
    | "RouterServerQueryDecl",
  name = "nativeData",
) => n(kind, [name], nativeDataSlots(kind, call(n("Ident", ["native"]), n("Ident", ["source"]))));

const sampleFor = (kind: string) => {
  switch (kind) {
    case "FuncDecl":
      return funcDecl();
    case "InlineServerCallableDecl":
      return serverFunctionDecl();
    case "CoreActionDecl":
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
      return nativeDataDecl(kind);
    default:
      throw new Error(`no sample for ${kind}`);
  }
};

test("the operation/query declaration kinds are in the closed KINDS table and are statements", () => {
  for (const kind of DECL_KINDS) {
    expect(KINDS as readonly string[]).toContain(kind);
    expect(STMT_KINDS.has(kind as (typeof KINDS)[number])).toBe(true);
  }
});

test("validateNode accepts each declaration kind's canonical shape", () => {
  expect(() => validateNode(tree(signalVar()))).not.toThrow();
  expect(() => validateNode(tree(memoVar()))).not.toThrow();
  expect(() => validateNode(tree(funcDecl()))).not.toThrow();
  expect(() => validateNode(tree(n("Module", [], [serverFunctionDecl()])))).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "Editor",
          n("ComponentPropsParam", ["props"], [typeAnnFrom("{}", n)]),
          n(
            "Block",
            [],
            [nativeDataDecl("RouterClientActionDecl", "save"), n("Return", [], [element("Stack")])],
          ),
        ),
      ),
    ),
  ).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        n("Module", [], [serverFunctionDecl(), nativeDataDecl("RouterClientQueryDecl", "todos")]),
      ),
    ),
  ).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "Table",
          n("ComponentPropsParam", ["props"], [typeAnnFrom("{}", n)]),
          n(
            "Block",
            [],
            [nativeDataDecl("RouterClientQueryDecl", "rows"), n("Return", [], [element("Stack")])],
          ),
        ),
      ),
    ),
  ).not.toThrow();
});

test("legacy SignalDecl/MemoDecl/EffectDecl kinds refuse KST_MALFORMED_WIRE_INPUT as unknown kind", () => {
  expect(() =>
    validateNode(tree(n("SignalDecl", ["draft", "setDraft"], [n("Missing")]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT: unknown kind/);
  expect(() => validateNode(tree(n("MemoDecl", ["valid"], [zeroArgArrow()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT: unknown kind/,
  );
  expect(() => validateNode(tree(n("EffectDecl", ["watcher"], [zeroArgArrow()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT: unknown kind/,
  );
});

test("AsExpr wraps one operand with a type assertion; NonNull carries the postfix non-null assertion", () => {
  expect(KINDS as readonly string[]).toContain("AsExpr");
  expect(EXPR_KINDS.has("AsExpr")).toBe(true);
  expect(STMT_KINDS.has("AsExpr")).toBe(false);
  expect(EXPR_KINDS.has("NonNull")).toBe(true);
  expect(STMT_KINDS.has("NonNull")).toBe(false);
  const todos = typeAnnFrom("Todo[]", n);
  expect(() => validateNode(tree(n("AsExpr", [], [n("ArrayLit"), todos])))).not.toThrow();
  // `as const` is the one `const` reference.
  expect(() =>
    validateNode(
      tree(n("AsExpr", [], [n("ArrayLit"), n("TypeAnn", [], [n("TypeRef", ["const"])])])),
    ),
  ).not.toThrow();
  expect(() => validateNode(tree(n("AsExpr", [], [todos])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("AsExpr", ["Todo[]"], [n("ArrayLit"), todos])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  // `x!` is NonNull; an AsExpr always carries its type annotation child.
  expect(() => validateNode(tree(n("NonNull", [], [n("ArrayLit")])))).not.toThrow();
  expect(() => validateNode(tree(n("AsExpr", [], [n("ArrayLit")])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("NonNull", ["T"], [n("ArrayLit")])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("AsExpr", [], [n("ArrayLit"), todos, todos])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("AsExpr")))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test.each([
  ["ChainMember", ["optional", "item"], []],
  ["ChainIndex", ["optional"], [n("StrLit", ["item"])]],
  ["ChainCall", ["optional"], [n("Missing")]],
] as const)(
  "%s retains repeated assertions and refuses unknown suffix atoms",
  (kind, atoms, children) => {
    const chain = (suffix: readonly string[]) =>
      tree(
        n(
          "OptionalChain",
          [],
          [n("Ident", ["value"]), n(kind, [...atoms, ...suffix], [...children])],
        ),
      );
    const repeated = chain(["non-null", "non-null"]);
    expect(deepEqualNode(decode(encode(repeated)), repeated)).toBe(true);
    expect(() => decode(encode(chain(["other"])))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  },
);

test("each declaration kind has a required [name] atom (KST_MALFORMED_WIRE_INPUT on wrong arity)", () => {
  for (const kind of DECL_KINDS) {
    const s = sampleFor(kind);
    const noName = n(kind, [], s.children);
    expect(() => validateNode(tree(noName))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  }
});

test("every declaration kind charges its deterministic fuel cost", () => {
  // Not uniform, and the difference is asserted rather than absorbed:
  // convergence flattened the handler from a declaration plus its arrow (1 + 2 = 3) to a
  // bare `FuncDecl` (2), which is a real accounting change.
  for (const kind of DECL_KINDS) {
    expect(FUEL_COST[kind as (typeof KINDS)[number]], kind).toBe(kind === "FuncDecl" ? 2 : 1);
  }
  // The callable children retain their own (unchanged) fuel charges.
  expect(FUEL_COST.Arrow).toBe(2);
  expect(FUEL_COST.ObjectLit).toBe(2);
});

test("ParamList rest-not-last is a structural extra (KST_MALFORMED_WIRE_INPUT); trailing rest is legal", () => {
  const restParam = n(
    "PatternParam",
    [],
    [n("Missing"), n("RestElement", [], [n("Ident", ["r"])]), n("Missing")],
  );
  const named = param("b");
  const illegal = n("FuncDecl", ["f"], fnSlots(n("Block"), [restParam, named]));
  expect(() => validateNode(tree(illegal))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  const legal = n("FuncDecl", ["f"], fnSlots(n("Block"), [named, restParam]));
  expect(() => validateNode(tree(legal))).not.toThrow();
});

test("ObjectPattern rest-not-last is a structural extra (KST_MALFORMED_WIRE_INPUT)", () => {
  const prop = n("PatternProp", ["a"], [n("Ident", ["a"]), n("Missing")]);
  const rest = n("RestElement", [], [n("Ident", ["r"])]);
  const later = n("PatternProp", ["b"], [n("Ident", ["b"]), n("Missing")]);
  const illegal = n(
    "VarDecl",
    ["const"],
    [n("ObjectPattern", [], [prop, rest, later]), n("Missing"), n("Ident", ["o"])],
  );
  expect(() => validateNode(tree(illegal))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("InlineServerCallableDecl requires ParamList and Block children while allowing a missing result annotation", () => {
  expect(() =>
    validateNode(tree(n("Module", [], [n("InlineServerCallableDecl", ["saveTodo"], fnSlots())]))),
  ).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        n(
          "Module",
          [],
          [
            n(
              "InlineServerCallableDecl",
              ["saveTodo"],
              fnSlots(arrow(n("Ident", ["value"])), [], typeAnnFrom("Promise<string>", n)),
            ),
          ],
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("native Solid data declarations are exact one-name, one-Call leaves at module or component scope", () => {
  for (const kind of NATIVE_DATA_DECL_KINDS) {
    const leaf = nativeDataDecl(kind, "todos");
    expect(() => validateNode(tree(n("Module", [], [leaf]))), kind).not.toThrow();
    expect(() => validateNode(tree(n("Block", [], [leaf]))), kind).toThrowError(
      /KST_MALFORMED_WIRE_INPUT/,
    );
    expect(
      () => validateNode(tree(n(kind, ["todos"], nativeDataSlots(kind, n("Ident", ["source"]))))),
      kind,
    ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  }
});

test("action/query/callable predicates retain the exact Call leaf and exclude marked inline bodies", () => {
  const action = tree(nativeDataDecl("RouterServerActionDecl", "save"));
  const query = tree(nativeDataDecl("RouterServerQueryDecl", "todos"));
  const malformed = tree(
    n("RouterServerActionDecl", ["save"], [n("Ident", ["source"]), n("Missing")]),
  );
  expect(isActionDecl(action)).toBe(true);
  expect(isQueryDecl(query)).toBe(true);
  expect(isActionDecl(malformed)).toBe(false);
  expect(isCallableRootDecl(action)).toBe(true);
  expect(isCallableRootDecl(query)).toBe(true);
  expect(isCallableRootDecl(tree(serverFunctionDecl()))).toBe(true);
  expect(isCallableRootDecl(tree(inlineServerFunction()))).toBe(false);
});

test("the five legacy concrete shapes are absent and refused", () => {
  for (const kind of [
    "ActionDecl",
    "QueryDecl",
    "QueryReadOccurrence",
    "SubmissionViewDecl",
    "SubmissionSuccessorDecl",
  ]) {
    expect(KINDS as readonly string[]).not.toContain(kind);
    expect(() => validateNode(tree(n(kind, ["legacy"], [n("Ident", ["source"])])))).toThrowError(
      /KST_MALFORMED_WIRE_INPUT/,
    );
  }
});

test("each declaration kind round-trips through the wire codec with a stable id", () => {
  for (const kind of DECL_KINDS) {
    const declaration = sampleFor(kind);
    const root = tree(n("Module", [], [declaration]));
    const decoded = decode(encode(root));
    expect(deepEqualNode(decoded, root)).toBe(true);
    expect(decoded.id).toBe(root.id);
  }
});

// ── ComponentDecl / ComponentParams / ComponentPropsParam closed IR kinds. ──
// ComponentDecl atoms = [name]; children = [params|Missing, returnType|Missing, Block,
// TypeParams|Missing]. The annotated `props: T` form is ComponentPropsParam [local];
// the destructured `{ p: l, … }: T` form is ComponentParams [prop, local, …]. Each
// carries one TypeAnn child.

const typeAnn = () => typeAnnFrom("{ task: Task }", n);
const paramsAnnotated = () => n("ComponentPropsParam", ["props"], [typeAnn()]);
const paramsDestructured = () =>
  n("ComponentParams", ["task", "task", "onDone", "done"], [typeAnn()]);
const stackElement = () => element("Stack");
const componentBlock = (...statements: Proto[]) => n("Block", [], statements);

const componentDecl = (params = paramsAnnotated()) =>
  componentOf(
    "TaskTitle",
    params,
    componentBlock(signalVar(), memoVar(), n("Return", [], [stackElement()])),
  );

test("ComponentDecl decomposes as optional params plus one ordinary Block", () => {
  const withParams = tree(componentDecl(paramsDestructured()));
  if (!ComponentDecl.is(withParams)) throw new Error("expected ComponentDecl");
  expect(ComponentDecl.params(withParams)?.kind).toBe("ComponentParams");
  const body = ComponentDecl.body(withParams);
  expect(body.kind).toBe("Block");
  expect(body.children.map((child) => child.kind)).toEqual(["VarDecl", "VarDecl", "Return"]);
  expect(declStatementBodyNode(withParams)).toBe(body);

  const withoutParams = tree(componentOf("Empty", null, componentBlock()));
  if (!ComponentDecl.is(withoutParams)) throw new Error("expected ComponentDecl");
  expect(ComponentDecl.params(withoutParams)).toBeUndefined();
  expect(ComponentDecl.returnType(withoutParams)).toBeUndefined();
  expect(ComponentDecl.body(withoutParams)).toBe(withoutParams.children[2]);
  expect(ComponentDecl.bodySlot(withoutParams)).toBe(2);
  expect(ComponentDecl.typeParams(withoutParams)).toBeUndefined();

  // The declared return type sits between the params and the Block.
  const annotated = tree(
    componentOf("Typed", paramsDestructured(), componentBlock(), typeAnnFrom("string", n)),
  );
  if (!ComponentDecl.is(annotated)) throw new Error("expected ComponentDecl");
  expect(ComponentDecl.returnType(annotated)).toBe(annotated.children[1]);
  expect(ComponentDecl.bodySlot(annotated)).toBe(2);
  expect(() => validateNode(annotated)).not.toThrow();
  expect(deepEqualNode(decode(encode(annotated)), annotated)).toBe(true);

  // The slots are fixed: the old variable-arity forms and a TypeAnn after the Block are not the shape.
  expect(() => validateNode(tree(n("ComponentDecl", ["Bad"], [componentBlock()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() =>
    validateNode(tree(n("ComponentDecl", ["Bad"], [n("Missing"), componentBlock()]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() =>
    validateNode(
      tree(
        n(
          "ComponentDecl",
          ["Bad"],
          [n("Missing"), n("Missing"), componentBlock(), typeAnnFrom("string", n)],
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("Fragment is structural, has zero fuel, and is retained by component wire validation", () => {
  expect(KINDS as readonly string[]).toContain("Fragment");
  expect(STMT_KINDS.has("Fragment" as (typeof KINDS)[number])).toBe(false);
  expect(EXPR_KINDS.has("Fragment" as (typeof KINDS)[number])).toBe(false);
  expect(FUEL_COST.Fragment).toBe(0);

  const root = tree(
    componentOf(
      "Card",
      null,
      componentBlock(
        n(
          "Return",
          [],
          [n("Fragment", [], [n("JsxText", ["before"]), element("span", [], [n("Fragment")])])],
        ),
      ),
    ),
  );
  expect(() => validateNode(root)).not.toThrow();
  expect(deepEqualNode(decode(encode(root)), root)).toBe(true);
});

test("a trailing-element ComponentDecl body and a bare Fragment both refuse KST_MALFORMED_WIRE_INPUT", () => {
  expect(() => decode(encode(tree(componentOf("Old", null, stackElement()))))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("Fragment", [], [n("JsxText", ["orphan"])])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "Bad",
          null,
          componentBlock(
            n("Return", [], [n("Fragment", [], [n("Attr", ["title"], [n("StrLit", ["no"])])])]),
          ),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("component value context propagates through expressions and nested client callables", () => {
  const jsx = () => element("span", [], [n("JsxText", ["ok"])]);
  const root = tree(
    componentOf(
      "Card",
      null,
      componentBlock(
        n(
          "VarDecl",
          ["const"],
          [
            n("Ident", ["local"]),
            n("Missing"),
            n("Cond", [], [n("BoolLit", ["true"]), jsx(), n("Fragment")]),
          ],
        ),
        n(
          "ExprStmt",
          [],
          [
            call(
              n("Ident", ["map"]),
              arrow(jsx()),
              n("ArrayLit", [], [jsx(), n("Fragment")]),
              n("ObjectLit", [], [n("Prop", ["view"], [jsx()])]),
            ),
          ],
        ),
        n("Return", [], [n("Logical", ["||"], [n("Ident", ["local"]), jsx()])]),
      ),
    ),
  );
  expect(() => validateNode(root)).not.toThrow();
  expect(() => decode(encode(root))).not.toThrow();
});

test.each([
  ["Element", element("Text", [], [n("JsxText", ["nested"])])],
  ["Fragment", n("Fragment", [], [n("JsxText", ["nested"])])],
] as const)("component value context admits a direct %s user-component prop", (_kind, value) => {
  const root = tree(
    componentOf(
      "App",
      null,
      componentBlock(n("Return", [], [element("Box", [n("Attr", ["content"], [value])])])),
    ),
  );

  expect(() => decode(encode(root))).not.toThrow();
});

test("module-scope JSX admits a direct Element user-component prop", () => {
  const root = tree(
    n(
      "Module",
      [],
      [
        n(
          "VarDecl",
          ["const"],
          [
            n("Ident", ["root"]),
            n("Missing"),
            element("Box", [n("Attr", ["content"], [element("Text")])]),
          ],
        ),
      ],
    ),
  );

  expect(() => decode(encode(root))).not.toThrow();
});

test.each(["Element", "Fragment"] as const)(
  "component value context admits an Arrow as a direct %s child",
  (containerKind) => {
    const child = arrow(element("Text", [], [n("JsxText", ["nested"])]));
    const container =
      containerKind === "Element" ? element("Box", [], [child]) : n("Fragment", [], [child]);
    const root = tree(componentOf("App", null, componentBlock(n("Return", [], [container]))));

    expect(() => decode(encode(root))).not.toThrow();
  },
);

test("module-scope JSX admits an Arrow as a direct Element child", () => {
  const child = arrow(element("Text"));
  const root = tree(
    n(
      "Module",
      [],
      [n("VarDecl", ["const"], [n("Ident", ["root"]), n("Missing"), element("Box", [], [child])])],
    ),
  );

  expect(() => decode(encode(root))).not.toThrow();
});

test("ordinary compiled functions admit structural render values but server markers remain scoped", () => {
  const ordinaryFunction = tree(
    n("FuncDecl", ["plain"], fnSlots(n("Block", [], [n("Return", [], [n("Fragment")])]))),
  );
  expect(() => validateNode(ordinaryFunction)).not.toThrow();
  const serverFunction = tree(
    n(
      "Module",
      [],
      [
        n(
          "FuncDecl",
          ["serverRender", "server"],
          fnSlots(n("Block", [], [n("Return", [], [n("Fragment")])])),
        ),
      ],
    ),
  );
  expect(() => validateNode(serverFunction)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => validateNode(tree(element("div", [], [n("Fragment")])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(call(n("Ident", ["render"]), element("div"))))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("an Element VarDecl initializer is admitted in client code and refused in server code", () => {
  const elementVariable = () =>
    n("VarDecl", ["const"], [n("Ident", ["view"]), n("Missing"), element("div")]);
  expect(() => validateNode(tree(n("Module", [], [elementVariable()])))).not.toThrow();
  expect(() =>
    validateNode(tree(n("FuncDecl", ["ordinary"], fnSlots(n("Block", [], [elementVariable()]))))),
  ).not.toThrow();
  expect(() => validateNode(tree(elementVariable()))).not.toThrow();
  expect(() =>
    validateNode(tree(componentOf("Card", null, componentBlock(elementVariable())))),
  ).not.toThrow();
  const serverFunction = n(
    "FuncDecl",
    ["serverRender", "server"],
    fnSlots(n("Block", [], [elementVariable()])),
  );
  expect(() => validateNode(tree(n("Module", [], [serverFunction])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("forged PropRead refuses when an ordinary lexical binder shadows its printable prop local", () => {
  const aliased = n("ComponentParams", ["title", "label"], [typeAnnFrom("{ title: string }", n)]);
  const propRead = () => n("PropRead", ["title"]);
  const component = (statement: Proto) =>
    tree(componentOf("Card", aliased, componentBlock(statement)));

  const shadowed = [
    n(
      "ExprStmt",
      [],
      [
        call(
          n("Ident", ["run"]),
          arrow(n("Block", [], [n("Return", [], [propRead()])]), [param("label")]),
        ),
      ],
    ),
    n(
      "If",
      [],
      [
        n("BoolLit", ["true"]),
        n(
          "Block",
          [],
          [
            n("VarDecl", ["const"], [n("Ident", ["label"]), n("Missing"), n("StrLit", ["local"])]),
            n("Return", [], [propRead()]),
          ],
        ),
        n("Missing"),
      ],
    ),
    n(
      "ForOf",
      ["const"],
      [n("Ident", ["label"]), n("ArrayLit"), n("Block", [], [n("Return", [], [propRead()])])],
    ),
    n(
      "SwitchStmt",
      [],
      [
        n("Ident", ["mode"]),
        n(
          "Case",
          [],
          [
            n("NumLit", ["1"]),
            n("VarDecl", ["const"], [n("Ident", ["label"]), n("Missing"), n("StrLit", ["local"])]),
            n("Return", [], [propRead()]),
          ],
        ),
      ],
    ),
    n(
      "Try",
      [],
      [
        n("Block"),
        n("Ident", ["label"]),
        n("Missing"),
        n("Block", [], [n("Return", [], [propRead()])]),
        n("Missing"),
      ],
    ),
  ];
  expect(() => decode(encode(component(shadowed[0]!)))).toThrowError(
    /^KST_MALFORMED_WIRE_INPUT: PropRead root "title" is shadowed by printable local "label" at this position$/,
  );
  for (const statement of shadowed) {
    expect(() => decode(encode(component(statement)))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  }

  expect(() => validateNode(component(n("Return", [], [propRead()])))).not.toThrow();
});

test("ComponentDecl, ComponentParams and ComponentPropsParam join the closed KINDS table; only ComponentDecl is a statement", () => {
  expect(KINDS as readonly string[]).toContain("ComponentDecl");
  expect(KINDS as readonly string[]).toContain("ComponentParams");
  expect(KINDS as readonly string[]).toContain("ComponentPropsParam");
  expect(STMT_KINDS.has("ComponentDecl" as (typeof KINDS)[number])).toBe(true);
  // The params kinds are structural children only — never free-standing statements.
  expect(STMT_KINDS.has("ComponentParams" as (typeof KINDS)[number])).toBe(false);
  expect(STMT_KINDS.has("ComponentPropsParam" as (typeof KINDS)[number])).toBe(false);
});

// The app-state kinds + ComponentDecl share one binding-name fence.
test("FuncDecl/ComponentDecl name atoms reject reserved binding words — KST_MALFORMED_WIRE_INPUT", () => {
  const reserved = ["true", "class", "let", "eval", "await", "null"] as const;
  const ok = ["draft", "über"] as const;

  for (const name of reserved) {
    expect(() => decode(encode(tree(n("FuncDecl", [name], fnSlots()))))).toThrowError(
      /KST_MALFORMED_WIRE_INPUT/,
    );
    expect(() =>
      decode(
        encode(
          tree(
            componentOf(name, paramsAnnotated(), componentBlock(n("Return", [], [stackElement()]))),
          ),
        ),
      ),
    ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  }
  for (const name of ok) {
    expect(() => decode(encode(tree(n("FuncDecl", [name], fnSlots()))))).not.toThrow();
    expect(() =>
      decode(
        encode(
          tree(
            componentOf(name, paramsAnnotated(), componentBlock(n("Return", [], [stackElement()]))),
          ),
        ),
      ),
    ).not.toThrow();
  }
});

test("validateNode accepts a canonical ComponentDecl (annotated + destructured params)", () => {
  expect(() => validateNode(tree(componentDecl()))).not.toThrow();
  expect(() => validateNode(tree(componentDecl(paramsDestructured())))).not.toThrow();
  // A component with only its structural return is admissible.
  expect(() =>
    validateNode(
      tree(
        componentOf("App", paramsAnnotated(), componentBlock(n("Return", [], [stackElement()]))),
      ),
    ),
  ).not.toThrow();
});

test("ComponentDecl structural rules: optional params first and exactly one Block (KST_MALFORMED_WIRE_INPUT)", () => {
  // A Missing params slot is the exact zero-parameter component form.
  expect(() =>
    validateNode(
      tree(componentOf("X", null, componentBlock(signalVar(), n("Return", [], [stackElement()])))),
    ),
  ).not.toThrow();
  // A bare statement in the body slot is not a Block.
  expect(() => validateNode(tree(componentOf("X", paramsAnnotated(), signalVar())))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  // Ordinary compiled-client expression statements are valid body entries.
  expect(() =>
    validateNode(
      tree(
        componentOf("X", paramsAnnotated(), componentBlock(n("ExprStmt", [], [n("Ident", ["x"])]))),
      ),
    ),
  ).not.toThrow();
  // A required [name] atom.
  expect(() =>
    validateNode(
      tree(
        n(
          "ComponentDecl",
          [],
          [paramsAnnotated(), missing(), componentBlock(), missing(), missing()],
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("a malformed component-block binding target refuses with coded KST_MALFORMED_WIRE_INPUT", () => {
  const malformed = tree(
    componentOf(
      "Card",
      null,
      componentBlock(
        n("VarDecl", ["const"], [n("NumLit", ["1"]), n("Missing"), n("StrLit", ["value"])]),
      ),
    ),
  );

  expect(() => validateNode(malformed)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("component params atoms: annotated one local, destructured pairs, dup names rejected (KST_MALFORMED_WIRE_INPUT)", () => {
  // Annotated ComponentPropsParam is exactly [local].
  expect(() => validateNode(tree(n("ComponentPropsParam", ["props"], [typeAnn()])))).not.toThrow();
  expect(() => validateNode(tree(n("ComponentPropsParam", [], [typeAnn()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() =>
    validateNode(tree(n("ComponentPropsParam", ["props", "extra"], [typeAnn()]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Destructured ComponentParams is [prop, local, …]: one or more pairs.
  expect(() =>
    validateNode(tree(n("ComponentParams", ["task", "task"], [typeAnn()]))),
  ).not.toThrow();
  expect(() => validateNode(tree(n("ComponentParams", ["task"], [typeAnn()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("ComponentParams", [], [typeAnn()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  // Duplicate property name.
  expect(() =>
    validateNode(tree(n("ComponentParams", ["task", "a", "task", "b"], [typeAnn()]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Duplicate local name.
  expect(() =>
    validateNode(tree(n("ComponentParams", ["task", "x", "onDone", "x"], [typeAnn()]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Each requires exactly one TypeAnn child.
  expect(() => validateNode(tree(n("ComponentPropsParam", ["props"], [])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(n("ComponentParams", ["task", "task"], [])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("ComponentDecl rejects a name colliding among params locals + body decls (KST_MALFORMED_WIRE_INPUT)", () => {
  // A body decl reusing the annotated `props` local.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "F",
          paramsAnnotated(),
          componentBlock(
            n("VarDecl", ["const"], [n("Ident", ["props"]), n("Missing"), n("NumLit", ["0"])]),
            n("Return", [], [stackElement()]),
          ),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Two body decls with the same name.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "F",
          paramsAnnotated(),
          componentBlock(
            n("VarDecl", ["const"], [n("Ident", ["a"]), n("Missing"), n("NumLit", ["0"])]),
            n("VarDecl", ["const"], [n("Ident", ["a"]), n("Missing"), n("NumLit", ["1"])]),
            n("Return", [], [stackElement()]),
          ),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // A body decl colliding with a destructured prop local.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "F",
          paramsDestructured(),
          componentBlock(
            n("VarDecl", ["const"], [n("Ident", ["task"]), n("Missing"), n("NumLit", ["0"])]),
            n("Return", [], [stackElement()]),
          ),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Sanity: distinct names remain admissible.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "F",
          paramsDestructured(),
          componentBlock(signalVar(), n("Return", [], [stackElement()])),
        ),
      ),
    ),
  ).not.toThrow();
});

test("ComponentDecl costs 1 fuel; ComponentParams costs 0", () => {
  expect(FUEL_COST.ComponentDecl).toBe(1);
  expect(FUEL_COST.ComponentParams).toBe(0);
});

test("a ComponentDecl round-trips through the wire codec with a stable id", () => {
  const root = tree(n("Module", [], [componentDecl(paramsDestructured())]));
  const decoded = decode(encode(root));
  expect(deepEqualNode(decoded, root)).toBe(true);
  expect(decoded.id).toBe(root.id);
});

// ── PropRead NF carrier. ──────────────────
// atoms = [name, ...path]; no children; NOT an expression/statement kind; legal
// ONLY inside a ComponentDecl's contextual value positions.

/** An Element carrying a prop-path read in both admitted positions. */
const stackWithPropRead = () =>
  element(
    "Stack",
    [n("Attr", ["label"], [n("PropRead", ["task", "title"])])], // attribute value
    [n("PropRead", ["task"])], // expression child (bare prop read)
  );

const componentWithPropRead = (params = paramsAnnotated()) =>
  componentOf("TaskTitle", params, componentBlock(n("Return", [], [stackWithPropRead()])));

test("PropRead joins the closed KINDS table but is neither a statement nor an expression kind", () => {
  expect(KINDS as readonly string[]).toContain("PropRead");
  expect(STMT_KINDS.has("PropRead" as (typeof KINDS)[number])).toBe(false);
  expect(EXPR_KINDS.has("PropRead" as (typeof KINDS)[number])).toBe(false);
});

test("PropRead atoms grammar: [name] (empty path) and [name, ...path] admitted; empty atoms rejected", () => {
  // A well-placed PropRead (inside a ComponentDecl) with a bare name validates.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          paramsAnnotated(),
          componentBlock(n("Return", [], [element("Stack", [], [n("PropRead", ["task"])])])),
        ),
      ),
    ),
  ).not.toThrow();
  // And with a member path.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          paramsAnnotated(),
          componentBlock(
            n("Return", [], [element("Stack", [], [n("PropRead", ["task", "a", "b"])])]),
          ),
        ),
      ),
    ),
  ).not.toThrow();
  // At least the root name is required.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          paramsAnnotated(),
          componentBlock(n("Return", [], [element("Stack", [], [n("PropRead", [])])])),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // No children.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          paramsAnnotated(),
          componentBlock(
            n("Return", [], [element("Stack", [], [n("PropRead", ["task"], [n("Ident", ["x"])])])]),
          ),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("validateNode accepts a PropRead inside a ComponentDecl body (attr value + expr child)", () => {
  expect(() => validateNode(tree(componentWithPropRead()))).not.toThrow();
  expect(() => validateNode(tree(componentWithPropRead(paramsDestructured())))).not.toThrow();
});

test("containment: a PropRead outside a ComponentDecl body is rejected (KST_MALFORMED_WIRE_INPUT)", () => {
  // A top-level element tree carrying a prop-path read — illegal.
  expect(() => validateNode(tree(stackWithPropRead()))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // As an attribute value in a top-level element root — illegal.
  expect(() =>
    validateNode(
      tree(
        n(
          "VarDecl",
          ["const"],
          [
            n("Ident", ["root"]),
            n("Missing"),
            element("Stack", [n("Attr", ["label"], [n("PropRead", ["task"])])], []),
          ],
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("PropRead is charged 1 fuel (read-node precedent)", () => {
  expect(FUEL_COST.PropRead).toBe(1);
});

test("a ComponentDecl carrying PropRead round-trips through the wire codec with a stable id", () => {
  const root = tree(n("Module", [], [componentWithPropRead(paramsDestructured())]));
  const decoded = decode(encode(root));
  expect(deepEqualNode(decoded, root)).toBe(true);
  expect(decoded.id).toBe(root.id);
});

test("Assign admits only a nested component-prop PropRead target", () => {
  const assignment = (target: ReturnType<typeof n>) =>
    n("ExprStmt", [], [n("Assign", ["="], [target, n("StrLit", ["next"])])]);
  const contextual = tree(
    componentOf(
      "Card",
      paramsAnnotated(),
      componentBlock(assignment(n("PropRead", ["raw", "text"]))),
    ),
  );
  expect(() => validateNode(contextual)).not.toThrow();
  expect(deepEqualNode(decode(encode(contextual)), contextual)).toBe(true);

  const oneSegment = tree(
    componentOf("Card", paramsAnnotated(), componentBlock(assignment(n("PropRead", ["raw"])))),
  );
  expect(() => decode(encode(oneSegment))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);

  const ordinary = tree(
    n("FuncDecl", ["write"], fnSlots(n("Block", [], [assignment(n("PropRead", ["raw", "text"]))]))),
  );
  expect(() => decode(encode(ordinary))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);

  const destructured = n(
    "ComponentParams",
    ["raw", "draft"],
    [typeAnnFrom("{ raw: { text: string } }", n)],
  );
  const shadowed = tree(
    componentOf(
      "Card",
      destructured,
      componentBlock(
        n(
          "ExprStmt",
          [],
          [
            call(
              n("Ident", ["run"]),
              arrow(n("Block", [], [assignment(n("PropRead", ["raw", "text"]))]), [param("draft")]),
            ),
          ],
        ),
      ),
    ),
  );
  expect(() => decode(encode(shadowed))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("direct compact-wire: a PropRead injected outside a ComponentDecl fails decode (KST_MALFORMED_WIRE_INPUT)", () => {
  // A hand-built wire smuggling a prop-path read into a top-level element tree —
  // the ir codec ingress fails closed ($prop is legal only in a component body).
  const wire = encode(
    tree(
      n(
        "Module",
        [],
        [
          n(
            "VarDecl",
            ["const"],
            [
              n("Ident", ["root"]),
              n("Missing"),
              element("Stack", [], [n("PropRead", ["task", "title"])]),
            ],
          ),
        ],
      ),
    ),
  );
  expect(() => decode(wire)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

/** Component `C` returning `<Stack name={value} />`. */
const stackAttrComponent = (params: Proto, name: string, value: Proto) =>
  tree(
    componentOf(
      "C",
      params,
      componentBlock(n("Return", [], [element("Stack", [n("Attr", [name], [value])])])),
    ),
  );

// Injection-shaped path atoms + param-root membership + className static-only.
test("PropRead path atoms must be identifiers — injection-shaped segment is KST_MALFORMED_WIRE_INPUT", () => {
  // Path atom `title} onTap={props.onSave` must refuse: it printed a second
  // attribute (one-normalization break).
  const injected = "title} onTap={props.onSave";
  expect(() =>
    validateNode(stackAttrComponent(paramsAnnotated(), "label", n("PropRead", ["task", injected]))),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Direct malformed-wire decode: encode does not validate, so a PropRead with an
  // injection-shaped atom on the wire must refuse at decode (validateNode).
  const badWire = encode(
    stackAttrComponent(paramsAnnotated(), "label", n("PropRead", ["task", injected])),
  );
  expect(() => decode(badWire)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // Sanity: well-formed path still round-trips.
  const wire = encode(
    stackAttrComponent(paramsAnnotated(), "label", n("PropRead", ["task", "title"])),
  );
  expect(() => decode(wire)).not.toThrow();
});

test("PropRead admits Unicode TS identifiers (café) and still refuses injection (fix-wave-2)", () => {
  // normalize accepts TypeScript identifiers; path atoms must align (ID_Start/Continue).
  expect(() =>
    validateNode(stackAttrComponent(paramsAnnotated(), "label", n("PropRead", ["café", "title"]))),
  ).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          n("ComponentParams", ["café", "c"], [typeAnnFrom("{ café: string }", n)]),
          componentBlock(n("Return", [], [element("Stack", [], [n("PropRead", ["café"])])])),
        ),
      ),
    ),
  ).not.toThrow();
  // Injection probe still closed under the Unicode-aware grammar.
  expect(() =>
    validateNode(
      stackAttrComponent(
        paramsAnnotated(),
        "label",
        n("PropRead", ["task", "title} onTap={props.onSave"]),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("PropRead root must be a destructured parameter property (membership)", () => {
  // Destructured params bind only `task` / `onDone` — a PropRead of `other` is refuse.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          paramsDestructured(),
          componentBlock(n("Return", [], [element("Stack", [], [n("PropRead", ["other", "x"])])])),
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // The bound prop is still legal.
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "C",
          paramsDestructured(),
          componentBlock(
            n("Return", [], [element("Stack", [], [n("PropRead", ["task", "title"])])]),
          ),
        ),
      ),
    ),
  ).not.toThrow();
});

// INVERTED at, deliberately rather than deleted. This case pinned the
// rule that `className` alone took a narrower value grammar than every other
// attribute — the rule that made the KST_CLASS_STRING_NOT_STATIC dynamic-class degrade unreachable from
// an authored module. The NF now admits here exactly what it admits for `title`,
// so the pin has to say that; a deleted pin would leave the reversal unwitnessed.
test("className Attr takes the same value grammar as any other attribute", () => {
  expect(() =>
    validateNode(stackAttrComponent(paramsAnnotated(), "className", n("PropRead", ["cls"]))),
  ).not.toThrow();
  // The discriminating half: a PropRead root that is NOT a bound prop is still
  // refused on className, so unjailing the VALUE KIND did not also unjail the
  // resolution rule that governs every attribute.
  expect(() =>
    validateNode(
      stackAttrComponent(paramsDestructured(), "className", n("PropRead", ["other", "x"])),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

// ── InlineServerFunction: the anonymous inline-source server function. ──
// An expression kind `["async"?]` with the function-like children; the named
// top-level form is InlineServerCallableDecl.

const inlineServerFunction = (
  params: Proto[] = [param("title", typeAnnFrom("string", n))],
  result = "Promise<string>",
) =>
  n(
    "InlineServerFunction",
    [],
    fnSlots(
      n("Block", [], [n("Return", [], [n("Ident", ["title"])])]),
      params,
      typeAnnFrom(result, n),
    ),
  );

const moduleWithInlineCall = (
  argument: Proto,
  owner = "todos",
  callee = "wrap",
  extraArgs: Proto[] = [],
  binding: "const" | "let" = "const",
  ownerNode: Proto = n("Ident", [owner]),
) =>
  n(
    "Module",
    [],
    [
      binding === "const" && ownerNode.kind === "Ident"
        ? n(
            "RouterServerActionDecl",
            [owner],
            [call(n("Ident", [callee]), argument, ...extraArgs), missing()],
          )
        : n(
            "VarDecl",
            [binding],
            [ownerNode, missing(), call(n("Ident", [callee]), argument, ...extraArgs)],
          ),
    ],
  );

test("InlineServerFunction is an expression; the named InlineServerCallableDecl is a statement", () => {
  expect(STMT_KINDS.has("InlineServerCallableDecl")).toBe(true);
  expect(EXPR_KINDS.has("InlineServerCallableDecl")).toBe(false);
  expect(EXPR_KINDS.has("InlineServerFunction")).toBe(true);
  expect(STMT_KINDS.has("InlineServerFunction")).toBe(false);
  expect(InlineServerFunction.is(tree(inlineServerFunction()))).toBe(true);
  expect(InlineServerFunction.is(tree(serverFunctionDecl()))).toBe(false);
});

test("InlineServerFunction admits only the async flag atom", () => {
  const withAtoms = (atoms: string[]) =>
    tree(moduleWithInlineCall(n("InlineServerFunction", atoms, inlineServerFunction().children)));
  expect(() => validateNode(withAtoms([]))).not.toThrow();
  expect(() => validateNode(withAtoms(["async"]))).not.toThrow();
  expect(() => validateNode(withAtoms(["inline-source"]))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => validateNode(withAtoms(["saveTodo"]))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("retainedServerCallableParts discriminates named vs inline", () => {
  const named = tree(n("Module", [], [serverFunctionDecl()])).children[0]!;
  const owner = tree(moduleWithInlineCall(inlineServerFunction())).children[0]!;
  const inline = owner.children[0]!.children[2]!;
  expect(retainedServerCallableParts(named)).toMatchObject({ form: "named", name: "saveTodo" });
  expect(retainedServerCallableParts(inline)).toMatchObject({
    form: "inline",
    name: INLINE_SERVER_FUNCTION_NAME,
  });
});

test("validateNode admits the exact module-scope const initializer argument-zero placement", () => {
  const root = tree(moduleWithInlineCall(inlineServerFunction()));
  expect(() => validateNode(root)).not.toThrow();
  const wrapper = root.children[0]!.children[0]!;
  if (!Call.is(wrapper)) throw new Error("expected Call");
  const marked = Call.arg(wrapper, 0);
  expect(
    isLegalInlineServerFunctionContext(
      marked,
      wrapper,
      Call.argSlot(wrapper, 0),
      root.children[0]!,
      root,
    ),
  ).toBe(true);
  expect(collectInlineServerFunctionSites(root, "app/main.tsx")).toEqual([
    {
      subject: {
        modulePath: "app/main.tsx",
        ownerName: "todos",
        slot: "initializer-argument-0",
      },
      nodePath: [0, 0, 2],
      declarationId: marked.id,
    },
  ]);
});

test("InlineServerFunction is legal in call argument and callee expression positions", () => {
  const laterArgument = call(n("Ident", ["wrap"]), n("NumLit", ["1"]), inlineServerFunction());
  const wrappedNestedCall = call(
    n("Ident", ["wrap"]),
    call(n("Ident", ["inner"]), inlineServerFunction()),
  );
  for (const init of [laterArgument, wrappedNestedCall]) {
    expect(() =>
      validateNode(
        tree(n("Module", [], [n("VarDecl", ["const"], [n("Ident", ["todos"]), missing(), init])])),
      ),
    ).not.toThrow();
  }
  expect(() =>
    validateNode(
      tree(
        n(
          "Module",
          [],
          [
            n(
              "VarDecl",
              ["const"],
              [n("Ident", ["todos"]), missing(), call(inlineServerFunction(), n("NumLit", ["1"]))],
            ),
          ],
        ),
      ),
    ),
  ).not.toThrow();
});

test("forged InlineServerFunction as a module statement is KST_MALFORMED_WIRE_INPUT", () => {
  expect(() => validateNode(tree(n("Module", [], [inlineServerFunction()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("an InlineServerFunction outside an expression position is refused after the other rules", () => {
  // An expression statement admits the kind locally; only the placement rule refuses it.
  expect(() =>
    validateNode(tree(n("Module", [], [n("ExprStmt", [], [inlineServerFunction()])]))),
  ).toThrowError(
    /KST_MALFORMED_WIRE_INPUT: InlineServerFunction is legal only in an expression position/,
  );
  // A root has no parent, so it stands in no expression position.
  expect(() => validateNode(tree(inlineServerFunction()))).toThrowError(
    /InlineServerFunction is legal only in an expression position/,
  );
});

test("forged InlineServerFunction as a block statement is KST_MALFORMED_WIRE_INPUT", () => {
  expect(() =>
    validateNode(
      tree(
        n(
          "Module",
          [],
          [n("ExprStmt", [], [call(arrow(n("Block", [], [inlineServerFunction()])))])],
        ),
      ),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("InlineServerFunction is legal in ordinary function and component wrappers", () => {
  expect(() =>
    validateNode(
      tree(
        n(
          "Module",
          [],
          [
            n(
              "FuncDecl",
              ["inner"],
              fnSlots(
                n(
                  "Block",
                  [],
                  [
                    n(
                      "VarDecl",
                      ["const"],
                      [
                        n("Ident", ["todos"]),
                        missing(),
                        call(n("Ident", ["wrap"]), inlineServerFunction()),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    ),
  ).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        componentOf(
          "Editor",
          n("ComponentPropsParam", ["props"], [typeAnnFrom("{}", n)]),
          componentBlock(
            n(
              "VarDecl",
              ["const"],
              [
                n("Ident", ["todos"]),
                missing(),
                call(n("Ident", ["wrap"]), inlineServerFunction()),
              ],
            ),
            n("Return", [], [element("Stack")]),
          ),
        ),
      ),
    ),
  ).not.toThrow();
});

test.each([
  ["Element", element("Stack")],
  ["Fragment", n("Fragment")],
  ["PropRead", n("PropRead", ["title"])],
] as const)(
  "a forged component-local InlineServerFunction refuses %s before placement",
  (kind, result) => {
    const inline = n(
      "InlineServerFunction",
      [],
      fnSlots(n("Block", [], [n("Return", [], [result])]), [], typeAnnFrom("Promise<unknown>", n)),
    );
    const root = tree(
      componentOf(
        "Editor",
        n("ComponentPropsParam", ["props"], [typeAnnFrom("Props", n)]),
        componentBlock(
          n(
            "VarDecl",
            ["const"],
            [n("Ident", ["todos"]), missing(), call(n("Ident", ["wrap"]), inline)],
          ),
          n("Return", [], [element("Stack")]),
        ),
      ),
    );

    expect(() => decode(encode(root))).toThrowError(
      new RegExp(`KST_MALFORMED_WIRE_INPUT: bad child 0 \\(${kind}\\) for Return`),
    );
  },
);

test("InlineServerFunction does not constrain the ordinary wrapper binding", () => {
  expect(() =>
    validateNode(tree(moduleWithInlineCall(inlineServerFunction(), "todos", "wrap", [], "let"))),
  ).not.toThrow();
  expect(() =>
    validateNode(
      tree(
        moduleWithInlineCall(
          inlineServerFunction(),
          "todos",
          "wrap",
          [],
          "const",
          n("ArrayPattern", [], [n("Ident", ["todos"])]),
        ),
      ),
    ),
  ).not.toThrow();
});

test("forged exported or default-exported InlineServerFunction is KST_MALFORMED_WIRE_INPUT", () => {
  const exported = {
    ...inlineServerFunction(),
    exported: true as const,
  };
  expect(() => validateNode(tree(moduleWithInlineCall(exported)))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  const root = tree(moduleWithInlineCall(inlineServerFunction()));
  const owner = root.children[0]!;
  const wrapper = owner.children[0]!;
  const marked = { ...wrapper.children[2]!, defaultExport: true as const };
  const forged = {
    ...root,
    children: [
      {
        ...owner,
        children: [
          { ...wrapper, children: [wrapper.children[0]!, wrapper.children[1]!, marked] },
          owner.children[1]!,
        ],
      },
    ],
  };
  expect(() => validateNode(forged)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("a named InlineServerCallableDecl as a module child stays legal; InlineServerFunction at top level is not", () => {
  expect(() => validateNode(tree(n("Module", [], [serverFunctionDecl()])))).not.toThrow();
  expect(() => validateNode(tree(n("Module", [], [inlineServerFunction()])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("identical inline bodies share a declaration id and keep distinct occurrence subjects", () => {
  const body = inlineServerFunction();
  const root = tree(
    n(
      "Module",
      [],
      [
        n("RouterServerActionDecl", ["first"], [call(n("Ident", ["wrap"]), body), missing()]),
        n("RouterServerActionDecl", ["second"], [call(n("Ident", ["wrap"]), body), missing()]),
      ],
    ),
  );
  expect(() => validateNode(root)).not.toThrow();
  const sites = collectInlineServerFunctionSites(root, "app/main.tsx");
  expect(sites).toHaveLength(2);
  expect(sites[0]!.declarationId).toBe(sites[1]!.declarationId);
  expect(sites[0]!.subject.ownerName).toBe("first");
  expect(sites[1]!.subject.ownerName).toBe("second");
  expect(sites[0]!.nodePath).toEqual([0, 0, 2]);
  expect(sites[1]!.nodePath).toEqual([1, 0, 2]);
});

test("type arguments on action/query Calls are not runtime arity and keep the inline argument slot", () => {
  const typeArgs = () => n("TypeArgs", [], [typeAnnFrom("T", n)]);
  const actionRoot = tree(
    n(
      "Module",
      [],
      [
        n(
          "RouterServerActionDecl",
          ["save"],
          [n("Call", [], [n("Ident", ["action"]), typeArgs(), inlineServerFunction()]), missing()],
        ),
      ],
    ),
  );
  expect(() => validateNode(actionRoot)).not.toThrow();
  const actionCall = actionRoot.children[0]!.children[0]!;
  if (!Call.is(actionCall)) throw new Error("expected Call");
  expect(actionCall.children.map((child) => child.kind)).toEqual([
    "Ident",
    "TypeArgs",
    "InlineServerFunction",
  ]);
  expect(Call.typeArgCount(actionCall)).toBe(1);
  expect(Call.args(actionCall).map((child) => child.kind)).toEqual(["InlineServerFunction"]);
  expect(collectInlineServerFunctionSites(actionRoot, "app/main.tsx")).toEqual([
    {
      subject: {
        modulePath: "app/main.tsx",
        ownerName: "save",
        slot: "initializer-argument-0",
      },
      nodePath: [0, 0, 2],
      declarationId: Call.arg(actionCall, 0).id,
    },
  ]);

  const queryRoot = tree(
    n(
      "Module",
      [],
      [
        n(
          "RouterServerQueryDecl",
          ["todos"],
          [
            n(
              "Call",
              [],
              [n("Ident", ["query"]), typeArgs(), inlineServerFunction(), n("StrLit", ["todos"])],
            ),
            missing(),
          ],
        ),
      ],
    ),
  );
  expect(() => validateNode(queryRoot)).not.toThrow();
  const queryCall = queryRoot.children[0]!.children[0]!;
  if (!Call.is(queryCall)) throw new Error("expected Call");
  expect(queryCall.children.map((child) => child.kind)).toEqual([
    "Ident",
    "TypeArgs",
    "InlineServerFunction",
    "StrLit",
  ]);
  expect(Call.args(queryCall).map((child) => child.kind)).toEqual([
    "InlineServerFunction",
    "StrLit",
  ]);
  expect(collectInlineServerFunctionSites(queryRoot, "app/main.tsx")).toEqual([
    {
      subject: {
        modulePath: "app/main.tsx",
        ownerName: "todos",
        slot: "initializer-argument-0",
      },
      nodePath: [0, 0, 2],
      declarationId: Call.arg(queryCall, 0).id,
    },
  ]);
});

test("a type argument outside the TypeArgs slot of an inline action Call fails closed", () => {
  const actionWith = (children: Proto[]) =>
    tree(
      n(
        "Module",
        [],
        [n("RouterServerActionDecl", ["save"], [n("Call", [], children), missing()])],
      ),
    );
  // A TypeAnn among the runtime arguments.
  expect(() =>
    validateNode(
      actionWith([n("Ident", ["action"]), missing(), typeAnnFrom("T", n), inlineServerFunction()]),
    ),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // A bare TypeAnn in the type-arguments slot.
  expect(() =>
    validateNode(actionWith([n("Ident", ["action"]), typeAnnFrom("T", n), inlineServerFunction()])),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  // An empty TypeArgs (absence is Missing).
  expect(() =>
    validateNode(actionWith([n("Ident", ["action"]), n("TypeArgs"), inlineServerFunction()])),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("legal InlineServerFunction round-trips through the wire codec with a stable id", () => {
  const root = tree(moduleWithInlineCall(inlineServerFunction()));
  const decoded = decode(encode(root));
  expect(deepEqualNode(decoded, root)).toBe(true);
  expect(decoded.id).toBe(root.id);
  expect(collectInlineServerFunctionSites(decoded, "app/main.tsx")).toEqual(
    collectInlineServerFunctionSites(root, "app/main.tsx"),
  );
});
// ── FuncDecl markers, FunctionExpr, SwitchStmt, OptionalChain. ──
// FuncDecl atoms = [name] | [name, marker]; marker is exactly one of
// generator / async / async-generator / server. Markers never co-occur.
// FunctionExpr is the expression carrier: flavor at atoms[0], optional
// self-name at atoms[1] — that name is not an outer declaration.

const funcSlots = () => fnSlots();
const funcDeclAtoms = (atoms: readonly string[]) => n("FuncDecl", atoms, funcSlots());

test("FuncDecl admits ordinary, generator, async, async-generator, and server-tier atom forms", () => {
  expect(() => validateNode(tree(funcDeclAtoms(["save"])))).not.toThrow();
  expect(() => validateNode(tree(funcDeclAtoms(["save", "generator"])))).not.toThrow();
  expect(() => validateNode(tree(funcDeclAtoms(["save", "async"])))).not.toThrow();
  expect(() => validateNode(tree(funcDeclAtoms(["save", "async-generator"])))).not.toThrow();
  expect(() =>
    validateNode(tree(n("Module", [], [funcDeclAtoms(["save", "server"])]))),
  ).not.toThrow();
});

test("FuncDecl refuses unknown, co-occurring, and extra marker atoms (KST_MALFORMED_WIRE_INPUT)", () => {
  expect(() => validateNode(tree(funcDeclAtoms(["save", "ordinary"])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(funcDeclAtoms(["save", "sync"])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(funcDeclAtoms(["save", "async", "generator"])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(funcDeclAtoms(["save", "server", "generator"])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
  expect(() => validateNode(tree(funcDeclAtoms(["save", "generator", "extra"])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("isGeneratorFunction is true only for generator and async-generator FuncDecl", () => {
  expect(isGeneratorFunction(tree(funcDeclAtoms(["g", "generator"])))).toBe(true);
  expect(isGeneratorFunction(tree(funcDeclAtoms(["g", "async-generator"])))).toBe(true);
  expect(isGeneratorFunction(tree(funcDeclAtoms(["g", "async"])))).toBe(false);
  expect(isGeneratorFunction(tree(funcDeclAtoms(["g"])))).toBe(false);
  expect(isGeneratorFunction(tree(funcDeclAtoms(["g", "server"])))).toBe(false);
  expect(isGeneratorFunction(tree(n("FunctionExpr", ["generator"], funcSlots())))).toBe(false);
  expect(
    isGeneratorFunction(tree(n("FunctionExpr", ["async-generator", "self"], funcSlots()))),
  ).toBe(false);
  expect(isGeneratorFunction(tree(n("Arrow", ["async"], funcSlots())))).toBe(false);
  expect(isGeneratorFunction(tree(signalVar()))).toBe(false);
});

test("FunctionExpr is an expression kind, never exportable, and binds no outer declaration", () => {
  expect(KINDS as readonly string[]).toContain("FunctionExpr");
  expect(EXPR_KINDS.has("FunctionExpr" as (typeof KINDS)[number])).toBe(true);
  expect(STMT_KINDS.has("FunctionExpr" as (typeof KINDS)[number])).toBe(false);
  expect(isExportableDeclaration({ kind: "FunctionExpr" })).toBe(false);

  const anonymous = n("FunctionExpr", ["ordinary"], funcSlots());
  const named = n("FunctionExpr", ["ordinary", "self"], funcSlots());
  expect(declarationLocalNames(tree(anonymous))).toEqual([]);
  // atoms[1] is a FunctionExpr self-name, not a declaration the index can return.
  expect(declarationLocalNames(tree(named))).toEqual([]);
  expect(() => validateNode(tree(named))).not.toThrow();
  expect(() => validateNode(tree(n("ExprStmt", [], [named])))).not.toThrow();
  // FunctionExpr is not a statement, so it cannot occupy Module declaration position.
  expect(() => validateNode(tree(n("Module", [], [named])))).toThrowError(
    /KST_MALFORMED_WIRE_INPUT/,
  );
});

test("SwitchStmt is a statement; Case, Default and Chain* are structural neither; OptionalChain and FunctionExpr are expressions", () => {
  expect(KINDS as readonly string[]).toContain("SwitchStmt");
  expect(KINDS as readonly string[]).not.toContain("SwitchClause");
  expect(KINDS as readonly string[]).toContain("OptionalChain");
  expect(STMT_KINDS.has("SwitchStmt" as (typeof KINDS)[number])).toBe(true);
  for (const kind of ["Case", "Default"] as const) {
    expect(KINDS as readonly string[]).toContain(kind);
    expect(STMT_KINDS.has(kind as (typeof KINDS)[number])).toBe(false);
    expect(EXPR_KINDS.has(kind as (typeof KINDS)[number])).toBe(false);
  }
  for (const kind of ["ChainMember", "ChainIndex", "ChainCall"] as const) {
    expect(KINDS as readonly string[]).toContain(kind);
    expect(STMT_KINDS.has(kind as (typeof KINDS)[number])).toBe(false);
    expect(EXPR_KINDS.has(kind as (typeof KINDS)[number])).toBe(false);
  }
  expect(EXPR_KINDS.has("OptionalChain" as (typeof KINDS)[number])).toBe(true);
  expect(STMT_KINDS.has("OptionalChain" as (typeof KINDS)[number])).toBe(false);
  expect(EXPR_KINDS.has("FunctionExpr" as (typeof KINDS)[number])).toBe(true);
  expect(STMT_KINDS.has("FunctionExpr" as (typeof KINDS)[number])).toBe(false);

  expect(() =>
    validateNode(
      tree(
        componentOf(
          "Card",
          null,
          componentBlock(
            n(
              "SwitchStmt",
              [],
              [
                n("Ident", ["mode"]),
                n("Case", [], [n("NumLit", ["1"]), n("Break")]),
                n("Default", [], [n("Break")]),
              ],
            ),
            n("Return", [], [element("div")]),
          ),
        ),
      ),
    ),
  ).not.toThrow();
});

test("OptionalChain is admitted in JSX attribute and child read positions", () => {
  const chain = () =>
    n("OptionalChain", [], [n("Ident", ["record"]), n("ChainMember", ["optional", "label"])]);

  expect(() =>
    validateNode(tree(element("div", [n("Attr", ["title"], [chain()])], [chain()]))),
  ).not.toThrow();
});
