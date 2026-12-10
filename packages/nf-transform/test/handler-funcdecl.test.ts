/**
 * The client handler is an ordinary function. A component body and module
 * scope admit two named-function spellings: `function save() {}` is a
 * `FuncDecl`, and `const save = () => {}` stays a `VarDecl` holding its `Arrow`,
 * because the two differ in hoisting, `this`, `arguments` and `new`.
 * Every assertion states what it examined before the verdict — a missing
 * declaration is not a clean pass.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";
import { FUEL_COST, deepEqualNode, type NormNode } from "@karst/nf-core";
import { Call } from "@karst/nf-core/nodes";

import { normalizeSource } from "./solid-source";
import { printModule } from "../src/print";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const component = (body: string): string =>
  ["export function Row(props: {}) {", body, "  return <Stack />;", "}"].join("\n");

/** Every node of `kind` in the tree, in document order. */
const nodesOfKind = (root: NormNode, kind: string): NormNode[] => {
  const out: NormNode[] = [];
  const walk = (n: NormNode): void => {
    if (n.kind === kind) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
};

const refusalOf = async (src: string): Promise<NormalizeError> => {
  try {
    await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
  } catch (e) {
    if (e instanceof NormalizeError) return e;
    throw e;
  }
  throw new Error("expected a refusal, got an admit");
};

const FUNCTION_SPELLING = component("  function save() { }");
const ARROW_SPELLING = component("  const save = () => { };");

describe("handler-funcdecl — the two spellings admit", () => {
  test("`function save() { }` admits in a component body as a FuncDecl", async () => {
    const g = await normalizeSource(FUNCTION_SPELLING, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decls = nodesOfKind(g, "FuncDecl");
    expect(decls).toHaveLength(1);
    expect(decls[0]!.atoms[0]).toBe("save");
  });

  test("`const save = () => { }` admits in a component body as a VarDecl holding its Arrow", async () => {
    const g = await normalizeSource(ARROW_SPELLING, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(g, "FuncDecl")).toHaveLength(0);
    const decl = nodesOfKind(g, "VarDecl")[0]!;
    expect(decl.children.map((c) => c.kind)).toEqual(["Ident", "Missing", "Arrow", "Missing"]);
  });
});

describe("handler-funcdecl — the arrow spelling stays an arrow", () => {
  test("the two spellings are different NF with different content ids", async () => {
    const fromFunction = await normalizeSource(FUNCTION_SPELLING, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fromArrow = await normalizeSource(ARROW_SPELLING, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(nodesOfKind(fromFunction, "FuncDecl")).toHaveLength(1);
    expect(nodesOfKind(fromArrow, "Arrow")).toHaveLength(1);
    expect(deepEqualNode(fromFunction, fromArrow)).toBe(false);
    expect(fromArrow.id).not.toBe(fromFunction.id);
  });

  test("print emits the arrow, and parse(print(g)) ≅ g", async () => {
    const g = await normalizeSource(ARROW_SPELLING, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("const save = () => {");
    expect(printed).not.toContain("function save");
    expect(
      deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
    ).toBe(true);
  });
});

describe("handler-funcdecl — declare-before-use makes convergence sound", () => {
  test("an eager createMemo compute of a later const refuses with a stable code", async () => {
    const e = await refusalOf(
      [
        'import { createMemo } from "solid-js";',
        component(
          ["  const c = createMemo(() => save());", "  const save = () => { };"].join("\n"),
        ),
      ].join("\n"),
    );
    expect(e.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
    expect(e.detail ?? "").toMatch(/before/i);
  });

  test("a function declaration is hoisted for an eager createMemo compute", async () => {
    const g = await normalizeSource(
      [
        'import { createMemo } from "solid-js";',
        component(["  const c = createMemo(() => save());", "  function save() { }"].join("\n")),
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "FuncDecl")).toHaveLength(1);
    expect(nodesOfKind(g, "VarDecl")).toHaveLength(1);
  });

  test("the same body in declaration order admits — the refusal is about ORDER, not the call", async () => {
    const g = await normalizeSource(
      [
        'import { createMemo } from "solid-js";',
        component(["  function save() { }", "  const c = createMemo(() => save());"].join("\n")),
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "FuncDecl")).toHaveLength(1);
  });

  test("a TOP-LEVEL FuncDecl keeps hoisting — the body rule does not leak outward", async () => {
    const g = await normalizeSource(
      [
        "export function Row(props: {}) {",
        "  return <Stack />;",
        "}",
        "function helper() { return 1; }",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "FuncDecl").map((n) => n.atoms[0])).toContain("helper");
  });
});

describe("handler-funcdecl — native setter calls remain ordinary calls", () => {
  test.each(["setN()", "setN(1, 2)"])("%s preserves its authored arguments", async (call) => {
    const graph = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        component(
          ["  const [n, setN] = createSignal(0);", `  function save() { ${call}; }`].join("\n"),
        ),
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      `${call};`,
    );
  });

  test("a one-argument setter call is preserved", async () => {
    const g = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        component(
          ["  const [n, setN] = createSignal(0);", "  function save() { setN(1); }"].join("\n"),
        ),
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "FuncDecl")).toHaveLength(1);
  });
});

describe("handler-funcdecl — ordinary local function parameter grammar", () => {
  test("one typed parameter admits in the function spelling", async () => {
    const g = await normalizeSource(
      component("  function edit(event: { currentTarget: { value: string } }) { }"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const decls = nodesOfKind(g, "FuncDecl");
    expect(decls).toHaveLength(1);
    expect(decls[0]!.children[0]!.children.map((p) => p.atoms[0])).toEqual(["event"]);
  });

  test("typed identifier parameters admit in the arrow spelling", async () => {
    const fromArrow = await normalizeSource(
      component("  const edit = (event: { currentTarget: { value: string } }) => { };"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const arrow = nodesOfKind(fromArrow, "Arrow")[0]!;
    expect(arrow.children[0]!.children.map((p) => p.atoms[0])).toEqual(["event"]);
  });

  test("an untyped named parameter retains a Missing type slot", async () => {
    const g = await normalizeSource(component("  function edit(event) { event; }"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const param = nodesOfKind(g, "FuncDecl")[0]!.children[0]!.children[0]!;
    expect(param.atoms).toEqual(["event"]);
    expect(param.children[0]!.kind).toBe("Missing");
  });

  test("a typed destructured parameter round-trips with shorthand, rename and nesting", async () => {
    const g = await normalizeSource(
      component(
        "  function edit({ currentTarget: { value: next }, type }: { currentTarget: { value: string }; type: string }) { next; type; }",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("function edit({ currentTarget: { value: next }, type }:");
    expect(printed).toContain(": { currentTarget: { value: string }; type: string }) {");
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
  });

  test("typed object-pattern parameters round-trip in the arrow spelling", async () => {
    const g = await normalizeSource(
      component(
        "  const edit = ({ currentTarget: { value } }: { currentTarget: { value: string } }) => { value; };",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "PatternParam")).toHaveLength(1);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        g,
      ),
    ).toBe(true);
  });

  test.each([
    ["a defaulted parameter", '  function move(n: string = "x") { }'],
    ["an optional parameter", "  function move(n?: string) { }"],
    ["a rest parameter", "  function move(...n: string[]) { }"],
    ["an array pattern", "  function move([n]: [string]) { }"],
    ["a generic function", "  function move<T>(n: T) { }"],
  ])("%s admits through the ordinary function grammar", async (_label, body) => {
    expect(
      nodesOfKind(
        await normalizeSource(component(body), { catalogRecords: EMPTY_CATALOG_RECORDS }),
        "FuncDecl",
      ),
    ).toHaveLength(1);
  });

  test.each([
    [
      "a computed object key",
      '  function move({ ["value"]: n }: { value: string }) { }',
      "KST_UNSUPPORTED_SOURCE_FORM",
    ],
  ])("%s retains its ordinary-function refusal", async (_label, body, code) => {
    expect((await refusalOf(component(body))).code).toBe(code);
  });

  test("a two-parameter ordinary helper preserves its parameters, call arguments, and canonical spelling", async () => {
    const source = component(
      [
        '  function change(id: string, deleting: boolean) { return deleting ? "" : id; }',
        '  const selected = createMemo(() => change("x", false));',
      ].join("\n"),
    );
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const helper = nodesOfKind(graph, "FuncDecl")[0]!;
    expect(helper.children[0]!.children.map((parameter) => parameter.atoms[0])).toEqual([
      "id",
      "deleting",
    ]);
    const call = nodesOfKind(graph, "Call")
      .filter(Call.is)
      .find(
        (node) => Call.callee(node).kind === "Ident" && Call.callee(node).atoms[0] === "change",
      );
    expect(call === undefined ? [] : Call.args(call).map((argument) => argument.kind)).toEqual([
      "StrLit",
      "BoolLit",
    ]);
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("function change(id: string, deleting: boolean)");
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        graph,
      ),
    ).toBe(true);
  });

  test("the arrow spelling of the same two-parameter helper keeps its expression body", async () => {
    const fromArrow = await normalizeSource(
      component('  const change = (id: string, deleting: boolean) => deleting ? "" : id;'),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const arrow = nodesOfKind(fromArrow, "Arrow")[0]!;
    expect(arrow.children[0]!.children).toHaveLength(2);
    expect(arrow.children[2]!.kind).toBe("Cond");
  });
});

describe("handler-funcdecl — async client handlers", () => {
  const ASYNC_FUNCTION = component("  async function save() { await Promise.resolve(); }");
  const ASYNC_ARROW = component("  const save = async () => { await Promise.resolve(); };");

  test("async named function and arrow spellings each carry the async marker", async () => {
    const fromFunction = await normalizeSource(ASYNC_FUNCTION, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fromArrow = await normalizeSource(ASYNC_ARROW, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(fromFunction, "FuncDecl")[0]!.atoms).toEqual(["save", "async"]);
    expect(nodesOfKind(fromArrow, "Arrow")[0]!.atoms).toEqual(["async"]);
  });

  test("async named handlers preserve Await through print and reparse", async () => {
    const g = await normalizeSource(ASYNC_FUNCTION, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(g, "Await")).toHaveLength(1);
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("async function save()");
    expect(printed).toContain("await Promise.resolve()");
    expect(
      deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
    ).toBe(true);
  });

  test("await inside a nested synchronous callable refuses", async () => {
    const e = await refusalOf(
      component(
        "  async function save() { function nested() { await Promise.resolve(); } nested(); }",
      ),
    );
    expect(e.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  });

  test("a JSX-valued inline handler body remains refused", async () => {
    const e = await refusalOf(
      "export function Row(props: {}) { return <button onClick={() => <div />} />; }",
    );
    expect(e.code).toBe("KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED");
  });
});

describe("handler-funcdecl — the fuel accounting is asserted, not absorbed", () => {
  test("a handler declaration costs 2 — the FuncDecl closure-allocation row", () => {
    expect(FUEL_COST.FuncDecl).toBe(2);
  });
});

describe("handler-funcdecl — characterisation: behaviour unchanged across the rename (#168)", () => {
  // OQ3 measured 2026-08-02: a computed calling a handler was ADMITTED before
  // this leg and still is, so convergence opens no hole. The rule that will
  // refuse it is (`[HUMAN]`-ruled 2026-07-24, blocked on #169),
  // enforced at the createMemo VarDecl site. These rows admit ON PURPOSE and are
  // #168's tripwire.
  test("KNOWN OPEN (#168): a computed may still call a handler", async () => {
    const g = await normalizeSource(
      component(["  function save() { }", "  const c = createMemo(() => save());"].join("\n")),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "VarDecl")).toHaveLength(1);
  });

  test("KNOWN OPEN (#168): an effect may still call a handler", async () => {
    const g = await normalizeSource(
      [
        'import { createEffect } from "solid-js";',
        component(
          ["  function save() { }", "  const e = createEffect(() => { save(); }, () => {});"].join(
            "\n",
          ),
        ),
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "VarDecl")).toHaveLength(1);
  });
});

// ── MODULE SCOPE — arrows stay arrows (reversing `[HUMAN]` 2026-08-02) ─────

const MODULE_FUNCTION = "function save() { }\n";
const MODULE_ARROW = "const save = () => { };\n";

/** The single module-scope declaration, whatever kind it lowered to. */
const topDecl = (root: NormNode): NormNode => {
  expect(root.children, "expected exactly one module statement").toHaveLength(1);
  return root.children[0]!;
};

/** Run printed module text as a function body: `this` is `self`, `arguments` are `args`. */
const runPrinted = (printed: string, self: unknown, ...args: unknown[]): unknown =>
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function(printed.replaceAll("export ", "")).apply(self, args);

describe("handler-funcdecl — module scope: an arrow const stays an arrow", () => {
  test("`const save = () => { }` lowers to VarDecl(Arrow), not FuncDecl", async () => {
    const decl = topDecl(
      await normalizeSource(MODULE_ARROW, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    );
    expect(decl.kind).toBe("VarDecl");
    expect(decl.children.map((c) => c.kind)).toEqual(["Ident", "Missing", "Arrow", "Missing"]);
  });

  test("the two module-scope spellings are different NF", async () => {
    const fromFunction = await normalizeSource(MODULE_FUNCTION, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fromArrow = await normalizeSource(MODULE_ARROW, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(topDecl(fromFunction).kind).toBe("FuncDecl");
    expect(topDecl(fromArrow).kind).toBe("VarDecl");
    expect(fromArrow.id).not.toBe(fromFunction.id);
  });

  test("print emits the arrow at module scope, and parse(print(g)) ≅ g", async () => {
    const g = await normalizeSource("export const save = () => { };\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe("export const save = () => {};\n");
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
  });

  test("an expression body stays an expression body", async () => {
    const decl = topDecl(
      await normalizeSource("const helper = (a: number): number => a;\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    const arrow = decl.children[2]!;
    expect(arrow.children.map((c) => c.kind)).toEqual(["ParamList", "TypeAnn", "Ident", "Missing"]);
  });

  test("parentheses stay formatting — `(() => {})` is the same NF as `() => {}`", async () => {
    const bare = await normalizeSource(MODULE_ARROW, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const parens = await normalizeSource("const save = (() => { });\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(parens.id).toBe(bare.id);
  });

  test("`export const f = () => this` round-trips as an arrow with lexical `this`", async () => {
    const g = await normalizeSource("export const f = () => this;\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe("export const f = () => this;\n");
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      g.id,
    );
    // Lexical: the arrow reads the enclosing `this`, whatever receiver calls it.
    const outer = { tag: "outer" };
    expect(runPrinted(`${printed}return f.call({ tag: "receiver" });`, outer)).toBe(outer);
  });

  test("an early call of an arrow const keeps its TDZ error after print", async () => {
    const g = await normalizeSource("f();\nexport const f = () => arguments;\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe("f();\nexport const f = () => arguments;\n");
    expect(() => runPrinted(printed, undefined)).toThrow(ReferenceError);
  });

  test("an arrow const reads its enclosing `arguments` after print", async () => {
    const printed = printModule(
      await normalizeSource("export const f = () => arguments[0];\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
      {
        specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
      },
    );
    expect(runPrinted(`${printed}return f("inner");`, undefined, "outer")).toBe("outer");
  });

  test("`new` on an arrow const throws as authored after print", async () => {
    const g = await normalizeSource("export const f = () => 1;\nconst made = () => new f();\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("export const f = () => 1;");
    expect(() => runPrinted(`${printed}return made();`, undefined)).toThrow(TypeError);
  });

  // `new.target` is lexical in an arrow and per-call in a function. NF admits neither
  // spelling, so no printed arrow can change what it reads.
  test.each([
    "export const f = () => new.target;\n",
    "export function f() { return new.target; }\n",
  ])("`new.target` is outside the slice in either spelling: %s", async (source) => {
    await expect(
      normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  });
});

describe("handler-funcdecl — module scope: the HANDLER ARITY rule does not reach here", () => {
  // A component body is a closed grammar where a function can only be a
  // handler. Module scope is open: an arrow `const` is every ordinary producer
  // and helper.
  test.each([
    ["two parameters", "const helper = (a: number, b: string) => a;\n"],
    ["a non-string parameter", "const helper = (n: number) => n;\n"],
    ["an untyped parameter", "const helper = (n) => n;\n"],
    ["a capability-injected ctx", "const openTasks = (ctx) => ctx;\n"],
  ])("%s ADMITS at module scope", async (_l, src) => {
    const decl = topDecl(await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }));
    expect(decl.kind).toBe("VarDecl");
    expect(decl.children[2]!.kind).toBe("Arrow");
  });

  test("component-body ordinary helpers use the same two-parameter grammar", async () => {
    const g = await normalizeSource(component("  const move = (a: string, b: string) => a;"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(nodesOfKind(g, "Arrow")[0]!.children[0]!.children).toHaveLength(2);
  });
});

describe("handler-funcdecl — module scope: arrow shapes and component fences", () => {
  test("`async` rides the Arrow", async () => {
    const decl = topDecl(
      await normalizeSource("const save = async () => { };\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    expect(decl.children[2]!.atoms).toEqual(["async"]);
  });

  test("a type parameter rides the Arrow's trailing TypeParams", async () => {
    const decl = topDecl(
      await normalizeSource("const save = <T,>(x: T) => { return x; };\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    expect(decl.children[2]!.children.map((child) => child.kind)).toEqual([
      "ParamList",
      "Missing",
      "Block",
      "TypeParams",
    ]);
  });

  test("`let` is not a function declaration — it stays a VarDecl", async () => {
    // A `FuncDecl` binding is not reassignable; a `let` one is. Converging it
    // would claim a property the source does not have.
    expect(
      topDecl(
        await normalizeSource("let save = () => { };\n", { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).kind,
    ).toBe("VarDecl");
  });

  test("a NESTED-block arrow const stays a VarDecl", async () => {
    const g = await normalizeSource("function outer() { const save = () => { }; return save; }\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const inner = topDecl(g).children[2]!.children[0]!;
    expect(inner.kind).toBe("VarDecl");
  });

  test("a declarator TYPE ANNOTATION stays on the VarDecl", async () => {
    const decl = topDecl(
      await normalizeSource("const save: () => void = () => { };\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    expect(decl.kind).toBe("VarDecl");
    expect(decl.children[1]!.kind).toBe("TypeAnn");
  });

  test('a `"use server"` arrow const is an inline server function its const binds', async () => {
    const decl = topDecl(
      await normalizeSource('const helper = async (a: string) => { "use server"; return a; };\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    expect(decl.kind).toBe("VarDecl");
    const inline = decl.children[2]!;
    expect(inline.kind).toBe("InlineServerFunction");
    expect(inline.atoms).toEqual(["async"]);
    // The directive is the function's tier, never a statement in its body.
    expect(inline.children[2]!.children.map((c) => c.kind)).toEqual(["Return"]);
    // And the unmarked twin is an ordinary client arrow — the marker is load-bearing.
    const unmarked = topDecl(
      await normalizeSource("const helper = (a: string) => { return a; };\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    );
    expect(unmarked.children[2]!.kind).toBe("Arrow");
  });

  test("a JSX-bodied lowercase arrow const follows the ordinary compiled-client callable grammar", async () => {
    expect(
      topDecl(
        await normalizeSource("const row = () => <Stack />;\n", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).children[2]!.kind,
    ).toBe("Arrow");
  });

  test("a capitalized arrow const is an arrow ComponentDecl that prints back as an arrow (#995)", async () => {
    const cases = [
      [
        "export const Home = () => <p>home</p>;\n",
        "export const Home = () => {\n  return (\n    <p>\n      home\n    </p>\n  );\n};\n",
      ],
      [
        "const Card = (props: { title: string }) => (<p>{props.title}</p>);\n",
        "const Card = (props: { title: string }) => {\n  return (\n    <p>\n      {props.title}\n    </p>\n  );\n};\n",
      ],
      [
        "const Box = <T,>(props: { v: T }): JSX.Element => <p>{String(props.v)}</p>;\nexport default Box;\n",
        "const Box = <T,>(props: { v: T }): JSX.Element => {\n  return (\n    <p>\n      {String(props.v)}\n    </p>\n  );\n};\nexport default Box;\n",
      ],
    ] as const;
    for (const [arrow, printed] of cases) {
      const g = await normalizeSource(arrow, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const decl = g.children[0]!;
      expect(decl.kind).toBe("ComponentDecl");
      expect(decl.atoms[1]).toBe("arrow");
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
      expect(
        deepEqualNode(
          await normalizeSource(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
            catalogRecords: EMPTY_CATALOG_RECORDS,
          }),
          g,
        ),
      ).toBe(true);
    }
    // The `function` spelling is the hoisted component: a different NF.
    const fromFunction = await normalizeSource("export function Home() { return <p>home</p>; }\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fromArrow = await normalizeSource(
      "export const Home = () => { return <p>home</p>; };\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(fromFunction.children[0]!.atoms).toEqual(["Home"]);
    expect(fromArrow.id).not.toBe(fromFunction.id);
  });

  test("a capitalized arrow const keeps the component fences of its `function` spelling", async () => {
    for (const [source, code] of [
      ["export const Home = async () => <p />;\n", "KST_COMPONENT_DECLARATION_FORM_INVALID"],
      [
        "export const Home = (a: string, b: string) => <p />;\n",
        "KST_COMPONENT_DECLARATION_FORM_INVALID",
      ],
      ["export const Home = (props) => <p />;\n", "KST_COMPONENT_DECLARATION_FORM_INVALID"],
      ['export const Home = () => { "use server"; return 1; };\n', "KST_SERVER_FUNCTION_INVALID"],
    ] as const) {
      const refusal = await refusalOf(source);
      expect(refusal.code).toBe(code);
      expect(refusal.repair?.id).toBe(
        code === "KST_COMPONENT_DECLARATION_FORM_INVALID"
          ? "use-component-body"
          : "fix-server-operation",
      );
    }
  });

  test("a capitalized function that is not a component names the lowercase spelling", async () => {
    for (const source of [
      "export const Add = (a: number, b: number) => a + b;\n",
      "export function Add(a: number, b: number) { return a + b; }\n",
      "export const Add = async () => 1;\n",
    ]) {
      const refusal = await refusalOf(source);
      expect(refusal.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(refusal.message).toContain("if `Add` is not a component, rename it `add`");
      expect(refusal.repair).toMatchObject({
        id: "use-component-body",
        params: { reason: "not-a-component", declaration: "Add", rename: "add" },
      });
    }
    // A `let` binding or a function expression of a non-component shape gets the same
    // answer, not the component spelling (sweep13 chess: a vendored bundle's `let In=(e,t,n)=>…`).
    for (const source of [
      "let Add = (a: number, b: number) => a + b;\n",
      "export const Add = function (a: number, b: number) { return a + b; };\n",
      "let Add = async () => 1;\n",
      "const Add = function* () { yield 1; };\n",
    ]) {
      const refusal = await refusalOf(source);
      expect(refusal.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(refusal.message).toContain("if `Add` is not a component, rename it `add`");
      expect(refusal.message).not.toContain("(props: Props)");
      expect(refusal.repair).toMatchObject({
        id: "use-component-body",
        params: { reason: "not-a-component", declaration: "Add", rename: "add" },
      });
    }
    // A lowercase spelling that is a reserved word is not a binding name.
    const reserved = await refusalOf("let In = (e: number, t: number) => e + t;\n");
    expect(reserved.repair?.params).toMatchObject({ declaration: "In", rename: "_in" });
    expect(reserved.message).toContain("if `In` is not a component, rename it `_in`");
    // The lowercase spelling is an ordinary arrow const.
    expect(
      topDecl(
        await normalizeSource("export const add = (a: number, b: number) => a + b;\n", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).kind,
    ).toBe("VarDecl");
  });

  // `const Card: Component<P> = (props) => …` is a ComponentDecl form (its declarator types it).
  test("a capitalized function value with no ComponentDecl form refuses with the component spelling", async () => {
    for (const source of [
      "export const Card = function (props: { title: string }) { return <p>{props.title}</p>; };\n",
      "export let Card = (props: { title: string }) => <p>{props.title}</p>;\n",
      "const Card: (props: { title: string }) => unknown = function (props) { return <p>{props.title}</p>; };\n",
    ]) {
      const refusal = await refusalOf(source);
      expect(refusal.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(refusal.message).toContain("declare it as `const Card = (props: Props) => …`");
      expect(refusal.repair).toMatchObject({
        id: "use-component-body",
        params: {
          reason: "component-declaration-form",
          declaration: "Card",
          spelling: "const Card = (props: Props) => …",
        },
      });
    }
    // Lowercase function values keep their existing lowering.
    for (const source of [
      "const card: () => number = () => 1;\n",
      "const card = function () { return 1; };\n",
    ]) {
      expect(
        topDecl(await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS })).kind,
      ).toBe("VarDecl");
    }
  });

  test("a server module refuses a capitalized arrow const like a capitalized function", async () => {
    for (const source of [
      '"use server";\nconst Card = () => 1;\nexport async function f() { return Card(); }\n',
      '"use server";\nfunction Card() { return 1; }\nexport async function f() { return Card(); }\n',
      '"use server";\nexport const Load = async () => 1;\n',
    ]) {
      const refusal = await refusalOf(source);
      expect(refusal.code).toBe("KST_SERVER_FUNCTION_INVALID");
      expect(refusal.message).toContain(
        'a component definition is client; a module "use server" directive cannot contain it',
      );
    }
  });

  test("an arrow parameter named `this` keeps its own KST_RESERVED_BINDING_NAME — the oracle follows the syntax", async () => {
    // An arrow has no TypeScript `this` parameter, so this is a parameter NAMED
    // `this`: an invalid binding, not the language's special parameter, which a
    // `function` admits.
    expect((await refusalOf("const f = (this: string) => 0;\n")).code).toBe(
      "KST_RESERVED_BINDING_NAME",
    );
  });
});

describe("handler-funcdecl — module-scope native setter calls remain ordinary calls", () => {
  test("the arrow spelling preserves a zero-argument setter call", async () => {
    const graph = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        "const [c, setC] = createSignal(0);",
        "const save = () => { setC(); };",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("setC();");
  });

  test("the function spelling preserves the same zero-argument setter call", async () => {
    const graph = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        "const [c, setC] = createSignal(0);",
        "function save() { setC(); }",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("setC();");
  });

  test("a one-argument setter call is preserved", async () => {
    const g = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        "const [c, setC] = createSignal(0);",
        "const save = () => { setC(1); };",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(g.children.map((c) => c.kind)).toEqual(["ImportDecl", "VarDecl", "VarDecl"]);
  });
});

describe("handler-funcdecl — retired heads remain ordinary functions", () => {
  const SERVER_SOURCE = `async function archiveTask(value: string): Promise<string> {
  "use server";
  return value;
}
`;

  test.each([
    ["invocation at module scope", `${SERVER_SOURCE}const archive = invocation(archiveTask);\n`],
    [
      "invocation in a component body",
      `${SERVER_SOURCE}${component("  const archive = invocation(archiveTask);")}`,
    ],
    ["bindAction at module scope", `${SERVER_SOURCE}const archive = bindAction(archiveTask);\n`],
    [
      "bindAction in a component body",
      `${SERVER_SOURCE}${component("  const archive = bindAction(archiveTask);")}`,
    ],
  ])("%s is an ordinary Call", async (_label, source) => {
    const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(g, "VarDecl").length).toBeGreaterThan(0);
  });
});

describe("handler-funcdecl — the refusal census is TOTAL, not a sample", () => {
  // The executed census above drives four spellings, which is evidence about the
  // four sites it reaches and nothing else: a fifth `failComponentBody` literal
  // could reintroduce the withdrawn callee and stay green. This row is the total
  // half — it reads every string literal the refusal helper is called with and
  // asserts over ALL of them, so coverage cannot fall behind the source.
  const SOURCE = readFileSync(
    fileURLToPath(new URL("../src/normalize.ts", import.meta.url)),
    "utf8",
  );

  /** Every string literal passed to a `failComponentBody(...)` / `failDeclForm(...)` call. */
  const refusalLiterals = (helper: string): readonly string[] => {
    const out: string[] = [];
    const call = new RegExp(`${helper}\\(\\s*(\`|")`, "g");
    for (const m of SOURCE.matchAll(call)) {
      const quote = m[1]!;
      let i = m.index! + m[0].length;
      let literal = "";
      while (i < SOURCE.length && SOURCE[i] !== quote) {
        if (SOURCE[i] === "\\") i += 1;
        literal += SOURCE[i];
        i += 1;
      }
      out.push(literal);
    }
    return out;
  };

  test("component-body refusals never offer a retired declaration head", () => {
    const body = refusalLiterals("failComponentBody");
    expect(body.length, "failComponentBody call sites").toBeGreaterThanOrEqual(4);
    for (const literal of body) {
      expect(literal, `refusal literal offers a retired head: ${literal}`).not.toMatch(
        /\binvocation\b|\bbindAction\b/,
      );
    }
  });
});

describe("handler-funcdecl — generators are representable", () => {
  test("a generator lowers to FuncDecl + the generator marker and round-trips", async () => {
    const module = await normalizeSource("function* g() {\n  yield 1;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fn = module.children[0]!;
    expect(fn.kind).toBe("FuncDecl");
    expect(fn.atoms).toEqual(["g", "generator"]);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function* g() {\n  yield 1;\n}\n",
    );
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });

  test("a bare `yield` with no argument round-trips (Missing-free: zero slots)", async () => {
    const module = await normalizeSource("function* g() {\n  yield;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function* g() {\n  yield;\n}\n",
    );
  });

  test("the generator marker moves the content id — a marker is never cosmetic", async () => {
    const gen = await normalizeSource("function* g() {\n  return 1;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const plain = await normalizeSource("function g() {\n  return 1;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(gen.id).not.toBe(plain.id);
  });

  test("`yield*` lowers to Yield + the delegate atom and round-trips", async () => {
    const src = "function* g() {\n  const last = yield* [1, 2];\n  return last;\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const [delegated] = nodesOfKind(module, "Yield");
    expect(delegated!.atoms).toEqual(["delegate"]);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(src);
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });

  test("the delegate atom moves the content id — `yield*` is never `yield`", async () => {
    const delegated = await normalizeSource("function* g() {\n  yield* [1, 2];\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const plain = await normalizeSource("function* g() {\n  yield [1, 2];\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(delegated.id).not.toBe(plain.id);
  });

  test("`async function*` lowers with the async-generator marker and round-trips", async () => {
    const module = await normalizeSource("async function* g() {\n  yield 1;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fn = module.children[0]!;
    expect(fn.kind).toBe("FuncDecl");
    expect(fn.atoms).toEqual(["g", "async-generator"]);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "async function* g() {\n  yield 1;\n}\n",
    );
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });

  test("`(yield 1) + 2` keeps its parens and the id is stable", async () => {
    const src = "function* g() {\n  const x = (yield 1) + 2;\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe("function* g() {\n  const x = (yield 1) + 2;\n}\n");
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
  });

  test("`yield 1 + 2` does not gain parens and the id is stable", async () => {
    const src = "function* g() {\n  const x = yield 1 + 2;\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe("function* g() {\n  const x = yield 1 + 2;\n}\n");
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
  });

  test("`!(yield 1)` round-trips — a Yield inside a unary must keep its parens", async () => {
    const src = "function* g() {\n  const x = !(yield 1);\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe("function* g() {\n  const x = !(yield 1);\n}\n");
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
  });

  // The three cases above pin `+` as left operand, unparenthesized `+` as
  // operand, and unary `!`. The other six tighter-operator shapes that
  // required parens before `prec(Yield) = PREC_ASSIGN` are the same
  // assertion: printed source is byte-identical, and the content id is
  // stable across normalize → print → normalize.
  test.each([
    ["additive right operand", "const x = 2 + (yield 1);"],
    ["unary minus", "const x = -(yield 1);"],
    ["logical left operand", "const x = (yield 1) && true;"],
    ["logical right operand", "const x = true && (yield 1);"],
    ["cond test", "const x = (yield 1) ? 2 : 3;"],
    ["relational right operand", "const x = 1 < (yield 2);"],
    ["relational left operand", "const x = (yield 1) < 2;"],
  ])("%s keeps its parens and the id is stable", async (_label, body) => {
    const src = `function* g() {\n  ${body}\n}\n`;
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(src);
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
  });

  test.each([
    ["bare yield", "yield;"],
    ["assignment RHS", "let x = 0;\n  x = yield 1;"],
    ["call argument", "function f(value) { return value; }\n  f(yield 1);"],
    ["array element", "[yield 1];"],
    ["object property", "({ a: yield 1 });"],
    ["template interpolation", "`a${yield 1}b`;"],
    ["cond arm", "const c = true;\n  c ? yield 1 : 2;"],
    ["nested yield", "yield yield 1;"],
    ["return operand", "return yield 1;"],
    ["member of parenthesized yield", "(yield 1).foo;"],
  ])("%s still round-trips with a stable id", async (_label, body) => {
    const src = `function* g() {\n  ${body}\n}\n`;
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
  });
});

describe("handler-funcdecl — yield outside a generator function refuses", () => {
  test.each([
    ["a non-generator function", "function g() { yield 1; }\n"],
    ["a server-tier function", 'async function save() { "use server"; yield 1; }\n'],
    [
      "a nested non-generator in a generator",
      "function* g() { function h() { yield 2; } yield 1; }\n",
    ],
  ])("yield in %s refuses", async (_label, source) => {
    const e = await refusalOf(source);
    expect(e.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(e.message).toMatch(/yield outside a generator function/);
  });

  test("yield in a nested block inside a generator still admits", async () => {
    const module = await normalizeSource("function* g() {\n  if (true) {\n    yield 1;\n  }\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(nodesOfKind(module, "Yield")).toHaveLength(1);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function* g() {\n  if (true) {\n    yield 1;\n  }\n}\n",
    );
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });
});

describe("handler-funcdecl — New is representable", () => {
  // Representation is independent of execution: `new Set` and `new Foo` must
  // round-trip even though evaluation refuses them.

  const roundTrip = async (src: string): Promise<void> => {
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(src);
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
    expect(nodesOfKind(module, "New").length).toBeGreaterThan(0);
  };

  test('`new Error("boom")` round-trips with a stable id', async () => {
    await roundTrip('const e = new Error("boom");\n');
  });

  test("`new Set([1, 2])` round-trips even though evaluation refuses", async () => {
    await roundTrip("const s = new Set([1, 2]);\n");
  });

  test("`new Foo()` round-trips even though evaluation is KST_UNBOUND_IDENTIFIER_AT_RUNTIME", async () => {
    await roundTrip("const x = new Foo();\n");
  });

  test('`new Error("x").message` needs no parens — New is postfix', async () => {
    await roundTrip('const m = new Error("x").message;\n');
  });

  test('`!new Error("x")` needs no parens — unary is looser than New', async () => {
    await roundTrip('const t = !new Error("x");\n');
  });

  test('`new Error("x") + 1` needs no parens — additive is looser than New', async () => {
    await roundTrip('const n = new Error("x") + 1;\n');
  });

  test("type arguments on `new` retain canonical source and identity", async () => {
    await roundTrip("const x = new Foo<number>();\n");
  });

  // `Spread` is admitted as a child of ArrayLit, ObjectLit and Call only.
  // Constructor spread remains a separate unsupported shape.
  test("spread in `new` arguments refuses KST_UNSUPPORTED_SOURCE_FORM — Spread is not admitted under New", async () => {
    const e = await refusalOf("const x = new Foo(...xs);\n");
    expect(e.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  });
});

describe("handler-funcdecl — Try is representable", () => {
  const roundTripTry = async (src: string): Promise<void> => {
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(src);
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(again.id).toBe(module.id);
    expect(deepEqualNode(again, module)).toBe(true);
    expect(nodesOfKind(module, "Try")).toHaveLength(1);
  };

  test("try/catch round-trips with byte-equal print and a stable id", async () => {
    await roundTripTry(
      "function f() {\n  try {\n    throw 1;\n  } catch (e) {\n    return e;\n  }\n}\n",
    );
  });

  test("try/finally round-trips with byte-equal print and a stable id", async () => {
    await roundTripTry(
      "function f() {\n  try {\n    return 1;\n  } finally {\n    return 2;\n  }\n}\n",
    );
  });

  test("try/catch/finally round-trips with byte-equal print and a stable id", async () => {
    await roundTripTry(
      "function f() {\n  try {\n    throw 1;\n  } catch (e) {\n    return e;\n  } finally {\n    return 2;\n  }\n}\n",
    );
  });

  test("catch without a binding round-trips with byte-equal print and a stable id", async () => {
    await roundTripTry(
      "function f() {\n  try {\n    throw 1;\n  } catch {\n    return 2;\n  }\n}\n",
    );
  });

  test("a destructured catch binding lowers to a pattern target and round-trips", async () => {
    await roundTripTry(
      "function f() {\n  try {\n    throw 1;\n  } catch ({ message, code = 0, ...rest }) {\n    return [message, code, rest];\n  }\n}\n",
    );
    await roundTripTry(
      "function f() {\n  try {\n    throw 1;\n  } catch ([first]) {\n    return first;\n  }\n}\n",
    );
    const module = await normalizeSource(
      "function f() { try { throw 1; } catch ({ message }) { return message; } }\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(module, "Try")[0]!.children[1]!.kind).toBe("ObjectPattern");
  });

  test("a destructured catch name is scoped to its catch block only", async () => {
    // `message` in `finally` is a free name, not the catch binding.
    const e = await refusalOf(
      "function f() { try { throw 1; } catch ({ message }) { return message; } finally { message; } }\n",
    );
    expect(e.code).not.toBe("KST_UNSUPPORTED_SOURCE_FORM");
  });
});

describe("handler-funcdecl — Throw is representable", () => {
  test("throw lowers to Throw and round-trips", async () => {
    const module = await normalizeSource("function f() {\n  throw 1;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function f() {\n  throw 1;\n}\n",
    );
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
    expect(nodesOfKind(module, "Throw")).toHaveLength(1);
  });

  test("a lifted handler can throw new Error — roster names resolve in a lifted body", async () => {
    // Native `<button>` is admitted; this case uses catalog
    // `Button.onTap` as the live lifted-handler site.
    const src =
      "export function Row(props: {}) {\n" +
      '  return <Button onTap={() => { throw new Error("x"); }}>go</Button>;\n' +
      "}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(module, "Throw")).toHaveLength(1);
    expect(nodesOfKind(module, "New")).toHaveLength(1);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "throw new Error",
    );
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });
});

describe("handler-funcdecl — spread in array, object and call position", () => {
  const roundTrip = async (src: string): Promise<void> => {
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(module, "Spread").length, src).toBeGreaterThan(0);
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(src);
    const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(again, module)).toBe(true);
    expect(again.id).toBe(module.id);
  };

  test("`[...xs, 1]` admits a Spread child and round-trips", async () => {
    await roundTrip("function f(xs) {\n  return [...xs, 1];\n}\n");
  });

  test("`{ ...todo, pending: true }` admits a Spread child and round-trips", async () => {
    await roundTrip("function merge(todo) {\n  return { ...todo, pending: true };\n}\n");
  });

  test("`f(...args)` admits a Spread argument and round-trips", async () => {
    await roundTrip("function apply(f, args) {\n  return f(...args);\n}\n");
  });

  test("`[...xs + 1]` does not parenthesize the operand — Spread is AssignmentExpression-level", async () => {
    // Operand direction: spread's child is AssignmentExpression, so `xs + 1`
    // stays bare. A copied PREC_UNARY would print `[...(xs + 1)]`.
    const src = "function f(xs) {\n  return [...xs + 1];\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const spread = nodesOfKind(module, "Spread")[0]!;
    expect(spread.children[0]!.kind).toBe("Binary");
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(src);
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });

  test("`[...a = b]` does not parenthesize the assignment operand", async () => {
    const src = "function f(a, b) {\n  return [...a = b];\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(module, "Spread")[0]!.children[0]!.kind).toBe("Assign");
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(src);
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });

  test("a Spread inside a tighter operator gains parens (`[...(xs), 1]` unwraps; `f(...xs + 1)` stays bare)", async () => {
    // Legal sites print at PREC_ASSIGN, so the `...` itself is never
    // parenthesized. Parentheses around the operand unwrap (formatting).
    const wrapped = await normalizeSource("function f(xs) {\n  return [...(xs), 1];\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(printModule(wrapped, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function f(xs) {\n  return [...xs, 1];\n}\n",
    );
    const call = await normalizeSource("function f(g, xs) {\n  return g(...xs + 1);\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(printModule(call, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function f(g, xs) {\n  return g(...xs + 1);\n}\n",
    );
    expect(
      (
        await normalizeSource(printModule(call, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(call.id);
  });

  test("an array hole stays refused — a hole is not spread", async () => {
    const e = await refusalOf("function f() {\n  return [1, , 2];\n}\n");
    expect(e.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(e.detail).toMatch(/OmittedExpression|unsupported syntax/);
  });
});
