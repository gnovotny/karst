import { describe, expect, test } from "vitest";
import { runInNewContext } from "node:vm";
import {
  assemblyRecordOfModuleV1,
  buildDeclIndex,
  deepEqualNode,
  instanceMetadataV1,
  moduleCodeStatementsV1,
  type NormNode,
} from "@karst/nf-core";

import { collectFreeReferences } from "@karst/nf-core";
import { normalizeSource, normalizeProjectModules } from "./solid-source";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { NormalizeError } from "../src/proto";
import { collectProtoSpans, parseModuleToProto } from "../src/normalize";
import { GROUPS } from "./fixtures/groups";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { assemblyMarker, assemblyRecordFixture, instanceMarker } from "./support/assembly-record";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

// Invariant: parse(print(g)) ≅ g (docs/specs/product-invariants.md).

describe("multiple variable declarators", () => {
  test("records distinct original source spans for each declaration", () => {
    const source = "const first = 1, second = first + 1;";
    const { proto } = parseModuleToProto(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const declarations = collectProtoSpans(proto).filter((row) => row.nodePath.length === 1);
    expect(declarations.map((row) => source.slice(row.start, row.end))).toEqual([
      "first = 1",
      "second = first + 1",
    ]);
    expect(declarations.map((row) => row.nodePath)).toEqual([[0], [1]]);
  });

  test.each([
    [
      "module exports",
      "export const a: number = 1, b = a + 1;",
      "export const a: number = 1; export const b = a + 1;",
    ],
    [
      "mutable locals",
      "function f() { let a, b = 2; a = b; return a; }",
      "function f() { let a; let b = 2; a = b; return a; }",
    ],
    ["destructuring", "const [a] = [1], { b = a } = {};", "const [a] = [1]; const { b = a } = {};"],
    [
      "nested block",
      "function f() { const a = 1; if (true) { const a = 2, b = a; } return a; }",
      "function f() { const a = 1; if (true) { const a = 2; const b = a; } return a; }",
    ],
    [
      "switch clause",
      "function f(x) { switch (x) { case 0: const a = 1, b = a; return b; default: return 0; } }",
      "function f(x) { switch (x) { case 0: const a = 1; const b = a; return b; default: return 0; } }",
    ],
    [
      "component",
      "export function App() { const a = 1, b = a + 1; return <div>{b}</div>; }",
      "export function App() { const a = 1; const b = a + 1; return <div>{b}</div>; }",
    ],
    [
      "component functions",
      "export function App() { const first = () => 1, second = () => first(); return <div>{second()}</div>; }",
      "export function App() { const first = () => 1; const second = () => first(); return <div>{second()}</div>; }",
    ],
    [
      "top-level functions",
      "export const first = () => 1, second = () => first();",
      "export const first = () => 1; export const second = () => first();",
    ],
  ])("preserves %s and converges with separate statements", async (_label, source, split) => {
    const graph = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(
      deepEqualNode(
        graph,
        await normalizeSource(split, { catalogRecords: FIXTURE_CATALOG_RECORDS }),
      ),
    ).toBe(true);
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(deepEqualNode(reparsed, graph)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  });

  test("executes initializers left to right without introducing a block scope", async () => {
    const source = `function calculate() {
      const order = [];
      function take(value) { order.push(value); return value; }
      let a = take(1), b = take(a + 1);
      const [c] = [take(b + 1)], { d = take(c + 1) } = {};
      if (true) { const a = take(5), b = take(a + 1); order.push(b); }
      return [a, b, c, d, order];
    }`;
    const expected = [1, 2, 3, 4, [1, 2, 3, 4, 5, 6, 6]];
    expect(runInNewContext(`${source}; calculate();`)).toEqual(expected);
    expect(
      runInNewContext(
        `${printModule(await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS }), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })}; calculate();`,
      ),
    ).toEqual(expected);
  });

  test("keeps component use-before-initialization and duplicate-binding refusals", async () => {
    await expect(
      normalizeSource("function App() { const a = b, b = 1; return <div>{a}</div>; }", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
      message: expect.stringContaining("before"),
    });
    await expect(
      normalizeSource("const a = 1, a = 2;", { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_DUPLICATE_DECLARATION",
      message: expect.stringContaining("duplicate"),
    });
  });
});

describe("parse(print(g)) ≅ g over all fixture groups", () => {
  for (const group of GROUPS) {
    for (const [i, src] of group.variants.entries()) {
      test(`${group.name}[${i}]`, async () => {
        const project = await normalizeProjectModules([{ path: "app/main.tsx", source: src }], {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
        });
        const g = project.files[0]!.nf;
        const printed = printProject(project)[0]!.text;
        const reparsedProject = await normalizeProjectModules(
          [{ path: "app/main.tsx", source: printed }],
          { catalogRecords: FIXTURE_CATALOG_RECORDS },
        );
        const reparsed = reparsedProject.files[0]!.nf;
        expect(reparsed.id).toBe(g.id);
        expect(deepEqualNode(reparsed, g)).toBe(true);
        // Printing is idempotent: canonical text is a fixed point.
        expect(printProject(reparsedProject)[0]!.text).toBe(printed);
      });
    }
  }
});

describe("printer emits re-parseable text for precedence/juxtaposition hazards", () => {
  const hazards = [
    "const a = (1 + 2) * 3;",
    "const b = a ** b ** c;",
    "const b = (a ** b) ** c;",
    "const b = (-a) ** b;",
    "const b = (typeof a) ** 2;",
    "async function w(a: number) { return (await a) ** 2; }",
    "const b = a ** -b;",
    "let x = 2; x **= 3;",
    "const d = (1).toString();",
    "const e = 1 - (2 - 3);",
    "const f = (a ?? b) || c;",
    "const g = a && (b ?? c);",
    "const h = (a, b) => ({ value: a });",
    "const k = a[b + 1](c)(d).e;",
    "const l = typeof (f());",
    "if (a) { ({ b: 1 }); }",
    "const m = (() => 1)();",
    "const n = b / /c/.source.length;",
    "/a/.test(s);",
    "const p = () => /a\\/b/g;",
    "const q = [/[/]x/i, /\\x61/];",
    'function R(props: { s: string }) { return <p title={/a/.source}>{/b/.test(props.s) ? "y" : "n"}</p>; }',
    "let a = 1, b = 2; [a, b] = [b, a];",
    "let a, o = { b: 1 }, r; [a = 1, , o.b, o[a], ...r] = [];",
    "let a, b, r; ({ a, k: b = 2, 'x-y': [a], ...r } = {});",
    "let a, b; [a, { b }] = [1, { b: 2 }];",
    "let a; const f = () => ({ a } = { a: 1 });",
    "let a, b; a = [b] = [1];",
    "let a; [a,] = [1]; [a, ,] = [1, 2];",
  ];
  for (const src of hazards) {
    test(src, async () => {
      const g = await normalizeSource(src, { catalogRecords: FIXTURE_CATALOG_RECORDS });
      const reparsed = await normalizeSource(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: FIXTURE_CATALOG_RECORDS },
      );
      expect(reparsed.id).toBe(g.id);
      expect(deepEqualNode(reparsed, g)).toBe(true);
    });
  }
});

test("a regex literal keeps its authored pattern and flags; the spelling is its identity", async () => {
  const literal = async (text: string) => {
    const g = await normalizeSource(`export const r = ${text};`, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    return g.children[0]!.children[2]!;
  };
  const plain = await literal("/a/");
  const escaped = await literal("/\\x61/");
  expect([plain.kind, ...plain.atoms]).toEqual(["RegexLit", "a", ""]);
  expect(escaped.atoms).toEqual(["\\x61", ""]);
  expect(escaped.id).not.toBe(plain.id);
  expect((await literal("/[/]\\/x/gimsuy")).atoms).toEqual(["[/]\\/x", "gimsuy"]);
});

// One or more operators of every binary and logical precedence level, each pair in both groupings.
test("operators of every precedence level keep their grouping through print", async () => {
  const ops = ["**", "*", "%", "+", "-", "<<", ">>", ">>>", "<", ">=", "==", "!==", "&", "^", "|"];
  const logical = ["&&", "||", "??"];
  const all = [...ops, ...logical];
  const sources: string[] = [];
  for (const inner of all) {
    for (const outer of all) {
      sources.push(`(a ${inner} b) ${outer} c`, `a ${outer} (b ${inner} c)`);
    }
  }
  // A unary left operand of `**` is a syntax error without its parentheses.
  for (const op of ops) {
    const unary = (text: string) => (op === "**" ? `(${text})` : text);
    sources.push(`${unary("~a")} ${op} b`, `~(a ${op} b)`, `${unary("-a")} ${op} ~b`);
  }
  const source = sources.map((text, i) => `export const r${i} = ${text};`).join("\n");
  const g = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
  const lines = printed.split("\n").filter((line) => line.startsWith("export const r"));
  const regrouped = sources.filter((_, i) => reparsed.children[i]?.id !== g.children[i]?.id);
  expect(regrouped.map((text) => `${text} -> ${lines[sources.indexOf(text)]}`)).toEqual([]);
  expect(reparsed.id).toBe(g.id);
});

describe("update expressions", () => {
  test("lower ++ and -- to one Update kind with operator and fixity atoms", async () => {
    const g = await normalizeSource(
      "let nextId = 0;\nexport function makeId() { return nextId++; }\n" +
        "export function f(o: { n: number }, a: number[]) { ++o.n; a[0]--; return --nextId; }\n",
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const updates: NormNode[] = [];
    const visit = (node: NormNode): void => {
      if (node.kind === "Update") updates.push(node);
      node.children.forEach(visit);
    };
    visit(g);
    expect(updates.map((node) => [...node.atoms, node.children[0]!.kind])).toEqual([
      ["++", "postfix", "Ident"],
      ["++", "prefix", "Member"],
      ["--", "postfix", "Index"],
      ["--", "prefix", "Ident"],
    ]);
  });

  const forms = [
    "let n = 0; const a = n++;",
    "let n = 0; const a = ++n;",
    "let n = 0; n--;",
    "let n = 0; --n;",
    "const o = { n: 0 }; o.n++;",
    "const xs = [0]; xs[0]++;",
    "let n = 0; const a = -(--n);",
    "let n = 0; const a = +(++n);",
    "let n = 0; const a = -n++;",
    "let n = 0; const b = 1; const a = b - --n;",
    "let n = 0; const b = 1; const a = b + ++n;",
    "let n = 0; const a = (n++).toString();",
    "const o = { n: 0 }; const f = () => o.n++;",
  ];
  for (const src of forms) {
    test(`round-trips ${src}`, async () => {
      const g = await normalizeSource(src, { catalogRecords: FIXTURE_CATALOG_RECORDS });
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
      expect(reparsed.id).toBe(g.id);
      expect(deepEqualNode(reparsed, g)).toBe(true);
      expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    });
  }

  test("printed source keeps prefix and postfix results and the write", async () => {
    const source = `function run() {
      let n = 0;
      const o = { n: 10 };
      const xs = [20];
      const results = [n++, ++n, n--, --n, o.n++, ++o.n, xs[0]--, --xs[0], -(--n), -n++];
      return [results, n, o.n, xs[0]];
    }`;
    const expected = runInNewContext(`${source}; run();`);
    expect(expected).toEqual([[0, 2, 2, 0, 10, 12, 20, 18, 1, 1], 0, 12, 18]);
    expect(
      runInNewContext(
        `${printModule(await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS }), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })}; run();`,
      ),
    ).toEqual(expected);
  });

  test("refuses a non-reference operand with a coded diagnostic", async () => {
    await expect(
      normalizeSource("function f() { return f()++; }", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("invalid assignment target Call"),
    });
  });
});

describe("SwitchStmt canonical source round-trip", () => {
  test("preserves one discriminant, ordered clauses, fallthrough bodies, and switch-local break", async () => {
    const source = [
      "function route(mode) {",
      "  switch (mode) {",
      "    case 0: const label = 'zero'; break;",
      "    default: return label;",
      "    case 1: return 'one';",
      "  }",
      "}",
      "",
    ].join("\n");
    const graph = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const switchStmt = graph.children[0]!.children[2]!.children[0]!;

    expect(switchStmt.kind).toBe("SwitchStmt");
    expect(switchStmt.children[0]).toMatchObject({ kind: "Ident", atoms: ["mode"] });
    expect(switchStmt.children.slice(1).map((clause) => clause.kind)).toEqual([
      "Case",
      "Default",
      "Case",
    ]);
    expect(switchStmt.children[1]!.children.map((child) => child.kind)).toEqual([
      "NumLit",
      "VarDecl",
      "Break",
    ]);
    expect(switchStmt.children[2]!.children.map((child) => child.kind)).toEqual(["Return"]);

    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(
      [
        "function route(mode) {",
        "  switch (mode) {",
        "    case 0:",
        '      const label = "zero";',
        "      break;",
        "    default:",
        "      return label;",
        "    case 1:",
        '      return "one";',
        "  }",
        "}",
        "",
      ].join("\n"),
    );

    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(graph.id);
    expect(deepEqualNode(reparsed, graph)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  });

  test("admits an ordinary createSignal tuple nested in a switch", async () => {
    const source = [
      "function route(mode, createSignal) {",
      "  switch (mode) {",
      "    case 0: const [value, setValue] = createSignal(0);",
      "    case 1: value();",
      "  }",
      "}",
      "",
    ].join("\n");
    const graph = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(graph.children[0]?.kind).toBe("FuncDecl");
  });

  test("refuses duplicate default clauses", async () => {
    await expect(
      normalizeSource("function f(x) { switch (x) { default: break; default: break; } }\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({ code: "KST_MALFORMED_WIRE_INPUT" });
  });

  test("refuses unsupported statements inside a clause instead of dropping them", async () => {
    await expect(
      normalizeSource("function f(x) { switch (x) { case 1: debugger; } }\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/DebuggerStatement|LastStatement/),
    });
  });
});

describe("function carriers, for-await, and optional-chain round-trips", () => {
  const fixpoint = async (source: string): Promise<NormNode> => {
    const graph = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(graph.id);
    expect(deepEqualNode(reparsed, graph)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    return graph;
  };

  test("preserves all four FunctionExpr flavors and an optional self-name", async () => {
    const graph = await fixpoint(
      [
        "const ordinary = function named() { return 1; };",
        "const generator = function* () { yield 1; };",
        "const asynchronous = async function () { await source; };",
        "const asyncGenerator = async function* () { for await (const value of source) yield value; };",
        "",
      ].join("\n"),
    );
    const declarations = graph.children.filter((child) => child.kind === "VarDecl");
    expect(declarations.map((decl) => decl.children[2]?.atoms)).toEqual([
      ["ordinary", "named"],
      ["generator"],
      ["async"],
      ["async-generator"],
    ]);
    expect(collectFreeReferences(graph)).not.toContain("named");
  });

  test.each([
    ["anonymous ordinary", "(function () {});\n"],
    ["named ordinary", "(function named() {});\n"],
    ["anonymous async", "(async function () {});\n"],
    ["named async", "(async function named() {});\n"],
    ["anonymous generator", "(function* () { yield 1; });\n"],
    ["named generator", "(function* named() { yield 1; });\n"],
  ] as const)("parenthesizes %s FunctionExpr statement roots", async (_label, source) => {
    const graph = await fixpoint(source);
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed.startsWith("(")).toBe(true);
    expect(printed).not.toMatch(/^function\b|^async function\b/m);
  });

  test("marks async arrows and admits await in both concise and block bodies", async () => {
    const graph = await fixpoint(
      [
        "const top = async (source: unknown) => await source;",
        "const nested = make(async (value: number) => { return await value; });",
        "",
      ].join("\n"),
    );
    const topArrow = graph.children[0]!.children[2]!;
    expect(topArrow.kind).toBe("Arrow");
    expect(topArrow.atoms).toEqual(["async"]);
    expect(topArrow.children[2]!.kind).toBe("Await");
    const nestedArrow = graph.children[1]!.children[2]!.children[2]!;
    expect(nestedArrow.kind).toBe("Arrow");
    expect(nestedArrow.atoms).toEqual(["async"]);
  });

  test("marks ordinary async and async-generator declarations and preserves for-await", async () => {
    const graph = await fixpoint(
      [
        "async function load(source: unknown) { await source; }",
        "async function* stream(source: AsyncIterable<unknown>) { for await (const value of source) yield value; }",
        "",
      ].join("\n"),
    );
    expect(graph.children.map((child) => child.atoms)).toEqual([
      ["load", "async"],
      ["stream", "async-generator"],
    ]);
    const streamBody = graph.children[1]!.children[2]!;
    expect(streamBody.children[0]!.atoms).toEqual(["const", "await"]);
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "for await (const value of source)",
    );
  });

  test("rejects for-await outside an async function with typed placement repair", async () => {
    await expect(
      normalizeSource("for await (const value of source) consume(value);\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      repair: { id: "fix-parse-error" },
    });
  });

  test("flattens continuous optional chains but retains grouped termination", async () => {
    const graph = await fixpoint(
      [
        "const value = source?.items[0](arg)?.tail;",
        "const grouped = (source?.items).tail;",
        "",
      ].join("\n"),
    );
    const value = graph.children[0]!.children[2]!;
    expect(value.kind).toBe("OptionalChain");
    expect(value.children.slice(1).map((segment) => [segment.kind, ...segment.atoms])).toEqual([
      ["ChainMember", "optional", "items"],
      ["ChainIndex", "continuous"],
      ["ChainCall", "continuous"],
      ["ChainMember", "optional", "tail"],
    ]);
    const grouped = graph.children[1]!.children[2]!;
    expect(grouped.kind).toBe("Member");
    expect(grouped.children[0]!.kind).toBe("OptionalChain");
    expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "const grouped = (source?.items).tail;",
    );
  });

  test("retains terminated postfix-call bases without grouping continuous chains", async () => {
    const terminated = await fixpoint(
      [
        "const dotValue = (editing.set(true))?.value;",
        'const computedValue = (editing["set"](true))?.value;',
        "const dotCall = (editing.set(true))?.(false);",
        "const genericValue = (factory())?.value;",
        'const importedValue = (import("./state"))?.default;',
        "",
      ].join("\n"),
    );
    expect(
      terminated.children.map((declaration) => declaration.children[2]?.children[0]?.kind),
    ).toEqual(["Call", "Call", "Call", "Call", "DynamicImport"]);
    const terminatedPrint = printModule(terminated, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(terminatedPrint).toContain("const dotValue = (editing.set(true))?.value;");
    expect(terminatedPrint).toContain('const computedValue = (editing["set"](true))?.value;');
    expect(terminatedPrint).toContain("const dotCall = (editing.set(true))?.(false);");
    expect(terminatedPrint).toContain("const genericValue = (factory())?.value;");
    expect(terminatedPrint).toContain('const importedValue = (import("./state"))?.default;');

    const continuous = await fixpoint(
      [
        "const dotValue = editing.set(true)?.value;",
        'const computedValue = editing["set"](true)?.value;',
        "const genericValue = factory()?.value;",
        "",
      ].join("\n"),
    );
    expect(
      continuous.children.map((declaration) => declaration.children[2]?.children[0]?.kind),
    ).toEqual(["Ident", "Ident", "Ident"]);
    const continuousPrint = printModule(continuous, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(continuousPrint).toContain("const dotValue = editing.set(true)?.value;");
    expect(continuousPrint).toContain('const computedValue = editing["set"](true)?.value;');
    expect(continuousPrint).toContain("const genericValue = factory()?.value;");
  });

  test("project print/reparse preserves new source forms and module identity", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: [
            "export async function* stream(source: AsyncIterable<unknown>) { for await (const value of source) yield value; }",
            "export const mapper = async function named(source?: { value: number }) { await source; return source?.value; };",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const printed = printProject(project)[0]!.text;
    const reparsed = await normalizeProjectModules([{ path: "app/main.tsx", source: printed }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    expect(reparsed.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(printProject(reparsed)[0]!.text).toBe(printed);
  });
});

describe("array destructuring", () => {
  const fixpoint = async (src: string): Promise<NormNode> => {
    const g = await normalizeSource(src, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    return g;
  };

  const findKind = (node: NormNode, kind: string): NormNode | undefined => {
    if (node.kind === kind) return node;
    for (const child of node.children) {
      const hit = findKind(child, kind);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  test("const [a, b] = xs lowers to ArrayPattern and round-trips", async () => {
    const g = await fixpoint("const [a, b] = xs;\n");
    const pattern = findKind(g, "ArrayPattern")!;
    expect(pattern).toBeDefined();
    expect(pattern.children.map((c) => [c.kind, c.atoms[0]])).toEqual([
      ["Ident", "a"],
      ["Ident", "b"],
    ]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const [a, b] = xs;\n",
    );
  });

  test("const [a, , c] = xs prints holes as empty slots and round-trips", async () => {
    const g = await fixpoint("const [a, , c] = xs;\n");
    const pattern = findKind(g, "ArrayPattern")!;
    expect(pattern.children.map((c) => c.kind)).toEqual(["Ident", "Missing", "Ident"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const [a, , c] = xs;\n",
    );
  });

  test("a trailing hole prints as [a, ,] not [a,] — otherwise it re-parses as one element", async () => {
    const g = await fixpoint("const [a, ,] = xs;\n");
    const pattern = findKind(g, "ArrayPattern")!;
    expect(pattern.children.map((c) => c.kind)).toEqual(["Ident", "Missing"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const [a, ,] = xs;\n",
    );
  });

  test("for (const [k, v] of pairs) {} lowers the binder and round-trips", async () => {
    const g = await fixpoint("for (const [k, v] of pairs) {}\n");
    const loop = findKind(g, "ForOf")!;
    expect(loop.children[0]!.kind).toBe("ArrayPattern");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "for (const [k, v] of pairs) {}\n",
    );
  });

  test("two top-level patterns admit; their names are not free", async () => {
    const g = await fixpoint("const [a] = [1];\nconst [b] = [2];\n");
    expect(collectFreeReferences(g)).not.toContain("a");
    expect(collectFreeReferences(g)).not.toContain("b");
    const index = buildDeclIndex([{ path: "app/main.tsx", module: g }]);
    expect([...index.locals.get("app/main.tsx")!.keys()]).toEqual(["a", "b"]);
  });

  test("a genuine duplicate pattern name refuses naming a, not undefined", async () => {
    const err = await normalizeSource("const [a] = [1]; const [a] = [2];\n", {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    }).then(
      () => null,
      (caught: unknown) => caught as NormalizeError,
    );
    expect(err?.code).toBe("KST_DUPLICATE_DECLARATION");
    expect(err?.message).toContain("duplicate declaration a");
    expect(err?.message).not.toContain("undefined");
  });

  test("const [a, a] is refused at normalize with a message that names a", async () => {
    const err = await normalizeSource("const [a, a] = [1, 2];\n", {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    }).then(
      () => null,
      (caught: unknown) => caught as NormalizeError,
    );
    expect(err?.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(err?.message).toContain("duplicate binding name a");
  });

  test('const [title] = ["Hello"]; const root = <div>{title}</div> admits', async () => {
    const g = await fixpoint('const [title] = ["Hello"];\nconst root = <div>{title}</div>;\n');
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("title");
    expect(collectFreeReferences(g)).not.toContain("title");
  });

  test("const [E] = collection(...) refuses: collection head requires an identifier", async () => {
    const err = await normalizeSource(
      'import { collection } from "karst/db";\nexport const [E] = collection("e", { x: { type: "text" } });\n',
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    ).then(
      () => null,
      (caught: unknown) => caught as NormalizeError,
    );
    expect(err?.code).toBe("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE");
    expect(err?.message).toContain("collection declaration name must be a bare identifier");
  });

  test("object destructuring lowers to ObjectPattern", async () => {
    const g = await fixpoint("const { a } = o;\n");
    expect(findKind(g, "ObjectPattern")).toBeDefined();
  });

  test("an array-element default lowers to PatternDefault", async () => {
    const g = await fixpoint("const [a = 1] = xs;\n");
    const pattern = findKind(g, "ArrayPattern")!;
    expect(pattern.children[0]!.kind).toBe("PatternDefault");
  });
});

describe("object destructuring, defaults, rest", () => {
  const fixpoint = async (src: string): Promise<NormNode> => {
    const g = await normalizeSource(src, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    return g;
  };

  const findKind = (node: NormNode, kind: string): NormNode | undefined => {
    if (node.kind === kind) return node;
    for (const child of node.children) {
      const hit = findKind(child, kind);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  test("const { title } = props lowers to ObjectPattern and round-trips", async () => {
    const g = await fixpoint("const { title } = props;\n");
    const pattern = findKind(g, "ObjectPattern")!;
    expect(pattern.children).toHaveLength(1);
    expect(pattern.children[0]!.kind).toBe("PatternProp");
    expect(pattern.children[0]!.atoms).toEqual(["title"]);
    expect(pattern.children[0]!.children[0]!.atoms).toEqual(["title"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const { title } = props;\n",
    );
  });

  test("const { title: t } = props is a rename and round-trips", async () => {
    const g = await fixpoint("const { title: t } = props;\n");
    const prop = findKind(g, "PatternProp")!;
    expect(prop.atoms).toEqual(["title"]);
    expect(prop.children[0]!.atoms).toEqual(["t"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const { title: t } = props;\n",
    );
  });

  test('const { title = "" } = props carries the default and round-trips', async () => {
    const g = await fixpoint('const { title = "" } = props;\n');
    const prop = findKind(g, "PatternProp")!;
    expect(prop.children[1]!.kind).toBe("StrLit");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      'const { title = "" } = props;\n',
    );
  });

  test("const { a, ...rest } = props is RestElement and round-trips", async () => {
    const g = await fixpoint("const { a, ...rest } = props;\n");
    const pattern = findKind(g, "ObjectPattern")!;
    expect(pattern.children.map((c) => c.kind)).toEqual(["PatternProp", "RestElement"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const { a, ...rest } = props;\n",
    );
  });

  test("nested const { a: { b } } = o and { a: [x, y] } = o round-trip", async () => {
    const nested = await fixpoint("const { a: { b } } = o;\n");
    expect(findKind(nested, "ObjectPattern")!.children[0]!.children[0]!.kind).toBe("ObjectPattern");
    const mixed = await fixpoint("const { a: [x, y] } = o;\n");
    expect(findKind(mixed, "ArrayPattern")).toBeDefined();
    expect(printModule(mixed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const { a: [x, y] } = o;\n",
    );
  });

  test("function f({ a, b }) {} / f(a = 1) / f(...xs) / const [a = 1] = xs round-trip", async () => {
    const dest = await fixpoint("function f({ a, b }) {}\n");
    expect(findKind(dest, "ObjectPattern")).toBeDefined();
    expect(printModule(dest, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function f({ a, b }) {}\n",
    );

    const def = await fixpoint("function f(a = 1) {}\n");
    const param = findKind(def, "Param")!;
    expect(param.atoms).toEqual(["a"]);
    expect(param.children[1]!.kind).toBe("NumLit");
    expect(printModule(def, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function f(a = 1) {}\n",
    );

    const rest = await fixpoint("function f(...xs) {}\n");
    expect(findKind(rest, "RestElement")).toBeDefined();
    expect(printModule(rest, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "function f(...xs) {}\n",
    );

    const arrDef = await fixpoint("const [a = 1] = xs;\n");
    expect(findKind(arrDef, "PatternDefault")!.atoms).toEqual([]);
    expect(printModule(arrDef, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const [a = 1] = xs;\n",
    );
  });

  test("computed keys in a binding pattern refuse KST_UNSUPPORTED_SOURCE_FORM naming the rule", async () => {
    await expect(
      normalizeSource("const { [k]: v } = o;\n", { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/computed keys are not admitted in binding patterns/),
    });
  });

  test("array rest-in-middle refuses KST_UNSUPPORTED_SOURCE_FORM naming the rule — both positions", async () => {
    await expect(
      normalizeSource("const [a, ...r, b] = xs;\n", { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest element must be last in an array pattern/),
    });
    await expect(
      normalizeSource("const [...r, a] = xs;\n", { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest element must be last in an array pattern/),
    });
  });

  test("object rest-in-middle refuses KST_UNSUPPORTED_SOURCE_FORM naming the rule", async () => {
    await expect(
      normalizeSource("const { a, ...r, b } = o;\n", { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest element must be last in an object pattern/),
    });
    await expect(
      normalizeSource("const { ...r, a } = o;\n", { catalogRecords: FIXTURE_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest element must be last in an object pattern/),
    });
  });

  test("parameter rest-not-last refuses KST_UNSUPPORTED_SOURCE_FORM naming the rule", async () => {
    await expect(
      normalizeSource("function f(a, ...r, b) { return a; }\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest parameter must be last/),
    });
    await expect(
      normalizeSource("function f(...r, b) { return b; }\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest parameter must be last/),
    });
    await expect(
      normalizeSource("const f = (a, ...r, b) => a;\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/rest parameter must be last/),
    });
  });

  test("optional parameters preserve their marker", async () => {
    const graph = await fixpoint("function f(a?) {}\n");
    expect(findKind(graph, "Param")!.atoms).toEqual(["a", "optional"]);
  });

  test("a `this` parameter is a first Param named this and round-trips in each function form", async () => {
    for (const source of [
      "function focusSelf(this: HTMLElement, event: MouseEvent) {\n  this.focus();\n}\n",
      "const f = function (this: HTMLElement) {\n  return this.id;\n};\n",
      "const o = { m(this: { n: number }) {\n  return this.n;\n} };\n",
      "class C {\n  m(this: C, n: number) {\n    return n;\n  }\n}\n",
    ]) {
      const graph = await fixpoint(source);
      const params = findKind(graph, "ParamList")!;
      expect(params.children[0]!.kind).toBe("Param");
      expect(params.children[0]!.atoms).toEqual(["this"]);
      expect(params.children[0]!.children[0]!.kind).toBe("TypeAnn");
      expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(source);
    }
    const annotated = await normalizeSource("function f(this: HTMLElement) {}\n", {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const bare = await normalizeSource("function f() {}\n", {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    expect(annotated.id).not.toBe(bare.id);
  });

  test("a `this` parameter after another parameter refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
    await expect(
      normalizeSource("function f(a: number, this: HTMLElement) {}\n", {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      detail: expect.stringMatching(/must be the first parameter/),
    });
  });
});

describe("compiled generic data props round-trip", () => {
  test("print/reparse preserves AsyncIterable nested members and a callable control", async () => {
    const source = [
      "export function App(props: {",
      "  rows: AsyncIterable<{ id: string; nested: { title: string } }[]>;",
      "  ready: Promise<void>;",
      "  subscribe: (read: () => string) => () => void;",
      "}) {",
      "  return <div />;",
      "}",
      "",
    ].join("\n");
    const graph = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("AsyncIterable<{ id: string; nested: { title: string } }[]>");
    expect(printed).toContain("Promise<void>");
    expect(printed).toContain("subscribe: (read: () => string) => () => void");
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(graph.id);
    expect(deepEqualNode(reparsed, graph)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  });
});

describe("createSignal type arguments and as assertions", () => {
  const fixpoint = async (src: string): Promise<NormNode> => {
    const g = await normalizeSource(src, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    return g;
  };

  const findKind = (node: NormNode, kind: string): NormNode | undefined => {
    if (node.kind === kind) return node;
    for (const child of node.children) {
      const hit = findKind(child, kind);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  test("createSignal<Todo[]>([]) keeps the type argument through parse(print(g))", async () => {
    const g = await fixpoint(
      'import { createSignal } from "solid-js";\nconst [todos, setTodos] = createSignal<Todo[]>([]);\n',
    );
    const call = g.children.find((child) => child.kind === "VarDecl")!.children[2]!;
    expect(call.kind).toBe("Call");
    expect(call.children.map((child) => child.kind)).toEqual(["Ident", "TypeArgs", "ArrayLit"]);
    expect(call.children[1]!.children.map(typeText)).toEqual(["Todo[]"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "createSignal<Todo[]>([])",
    );
  });

  test("createSignal([] as Todo[]) keeps the assertion through parse(print(g))", async () => {
    const g = await fixpoint("const [todos, setTodos] = createSignal([] as Todo[]);\n");
    const call = g.children.find((child) => child.kind === "VarDecl")!.children[2]!;
    expect(call.children[1]!.kind).toBe("Missing");
    expect(call.children[2]!.kind).toBe("AsExpr");
    expect(typeText(call.children[2]!.children[1]!)).toBe("Todo[]");
    expect(call.children[2]!.children[0]!.kind).toBe("ArrayLit");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "[] as Todo[]",
    );
  });

  test("createSignal<Todo[]>([] as Todo[]) preserves both forms", async () => {
    const g = await fixpoint(
      'import { createSignal } from "solid-js";\nconst [todos, setTodos] = createSignal<Todo[]>([] as Todo[]);\n',
    );
    const call = g.children.find((child) => child.kind === "VarDecl")!.children[2]!;
    expect(call.children.map((child) => child.kind)).toEqual(["Ident", "TypeArgs", "AsExpr"]);
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "createSignal<Todo[]>([] as Todo[])",
    );
  });

  test("untyped createSignal([]) keeps callee plus runtime argument", async () => {
    const g = await fixpoint("const [todos, setTodos] = createSignal([]);\n");
    const call = g.children.find((child) => child.kind === "VarDecl")!.children[2]!;
    expect(call.children.map((child) => child.kind)).toEqual(["Ident", "Missing", "ArrayLit"]);
  });

  test("todos() as Todo[] and event-target as round-trip", async () => {
    const g = await fixpoint(
      [
        'import { For, createSignal } from "solid-js";',
        "type Todo = { title: string };",
        "export function App(props: {}) {",
        "  const [todos, setTodos] = createSignal<Todo[]>([]);",
        '  const [title, setTitle] = createSignal("");',
        "  return (",
        "    <div>",
        "      <For each={todos() as Todo[]}>{(todo) => <div>{todo.title}</div>}</For>",
        "      <input onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)} />",
        "    </div>",
        "  );",
        "}",
        "",
      ].join("\n"),
    );
    expect(findKind(g, "AsExpr")?.children[1]?.kind).toBe("TypeAnn");
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("createSignal<Todo[]>([])");
    expect(printed).toContain("todos() as Todo[]");
    expect(printed).toContain("e.currentTarget as HTMLInputElement");
  });
});

describe("absent fields and catch annotations", () => {
  const reprint = async (source: string): Promise<{ graph: NormNode; printed: string }> => {
    const graph = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS }),
        graph,
      ),
    ).toBe(true);
    return { graph, printed };
  };

  test("a catch annotation is identity-bearing and prints back", async () => {
    const source = (clause: string): string =>
      `function g() {}\nfunction h(e: unknown) {}\nfunction f() {\n  try {\n    g();\n  } ${clause} {\n    h(e);\n  }\n}\n`;
    const typed = await reprint(source("catch (e: any)"));
    const plain = await reprint(source("catch (e)"));
    expect(typed.printed).toContain("catch (e: any) {");
    expect(plain.printed).toContain("catch (e) {");
    expect(typed.graph.id).not.toBe(plain.graph.id);
    const tryOf = (graph: NormNode): NormNode => graph.children[2]!.children[2]!.children[0]!;
    expect(tryOf(typed.graph).children.map((child) => child.kind)).toEqual([
      "Block",
      "Ident",
      "TypeAnn",
      "Block",
      "Missing",
    ]);
    expect(tryOf(plain.graph).children.map((child) => child.kind)).toEqual([
      "Block",
      "Ident",
      "Missing",
      "Block",
      "Missing",
    ]);
  });

  test("a bare return and a function without type parameters store Missing and print none", async () => {
    const { graph, printed } = await reprint(
      "function f(a) {\n  if (a) {\n    return;\n  }\n  return a;\n}\n",
    );
    expect(printed).toBe("function f(a) {\n  if (a) {\n    return;\n  }\n  return a;\n}\n");
    const fn = graph.children[0]!;
    expect(fn.children.map((child) => child.kind)).toEqual([
      "ParamList",
      "Missing",
      "Block",
      "Missing",
      "Missing",
    ]);
    const bare = fn.children[2]!.children[0]!.children[1]!.children[0]!;
    expect(bare).toMatchObject({ kind: "Return" });
    expect(bare.children.map((child) => child.kind)).toEqual(["Missing"]);
  });
});

describe("parse(print(g)) ≅ g for every import statement form", () => {
  const dependencies = [
    {
      path: "app/m.ts",
      source: "export const a = 1;\nexport const b = 2;\nexport type T = { t: number };\n",
    },
    { path: "app/setup.ts", source: "export {};\n" },
  ];
  test.each([
    ["named value", 'import { a } from "./m";\n\nexport const v = a;\n'],
    ["aliased and grouped", 'import { a as aa, b } from "./m";\n\nexport const v = aa + b;\n'],
    ["type-only statement", 'import type { T } from "./m";\n\nexport const v: T | null = null;\n'],
    [
      "inline type binding",
      'import { type T, a } from "./m";\n\nexport const v: T | number = a;\n',
    ],
    // An unread binding's mode is `type`.
    ["unread bindings", 'import { type a, type b } from "./m";\n\nexport const v = 1;\n'],
    [
      "value namespace",
      'import * as solid from "solid-js";\n\nexport const v = solid.createSignal(1)[0]();\n',
    ],
    [
      "type namespace",
      'import type * as S from "solid-js";\n\nexport const v: S.Accessor<number> | null = null;\n',
    ],
    ["side-effect module", 'import "./setup";\n\nexport const v = 1;\n'],
    ["side-effect stylesheet", 'import "./a.css";\n\nexport const v = 1;\n'],
    ["re-export", 'export { a } from "./m";\nexport type { T } from "./m";\n'],
    ["import type", 'export type R = import("./m").T;\n'],
    ["references", '/// <reference lib="dom" />\nexport const v = 1;\n'],
  ])("%s", async (_name, source) => {
    const options = { admitsVehicleSpecifier: () => true };
    const project = await normalizeProjectModules(
      [...dependencies, { path: "app/main.tsx", source }],
      { catalogRecords: FIXTURE_CATALOG_RECORDS, ...options },
    );
    const printed = printProject(project);
    const text = printed.find((file) => file.path === "app/main.tsx")!.text;
    expect(text).toBe(source);
    const again = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS, ...options },
    );
    const before = project.files.find((file) => file.path === "app/main.tsx")!.nf;
    const after = again.files.find((file) => file.path === "app/main.tsx")!.nf;
    expect(after.id).toBe(before.id);
    expect(deepEqualNode(after, before)).toBe(true);
  });
});

describe("catalog instance marker round trip", () => {
  const record = {
    id: "i:roundtrip",
    item: "library:RecordList",
    version: `v:${"a".repeat(32)}`,
    seal: `b3:${"b".repeat(32)}`,
    fills: { title: { kind: "literal", value: { item: "display", text: "ends */ safely" } } },
  };
  const root = instanceMarker(record);
  const member = "/** @template-instance-member i:roundtrip c:child 0 */";
  test("module server directives still lift the declaration marker", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: `"use server";\n${root}\nexport async function value() { return 1; }`,
        },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    expect(instanceMetadataV1(project.files[0]!.nf.children[0]!)?.kind).toBe("Instance");
    const again = await normalizeProjectModules(
      printProject(project).map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
  });

  test("a nested record prints as one marker line and lifts back to the same node", async () => {
    const nested = {
      ...record,
      fills: {
        list: {
          kind: "child-template",
          key: "c:list",
          item: "library:RecordList",
          version: `v:${"a".repeat(32)}`,
          fills: {
            title: { kind: "literal", value: "ends */ safely, a\u2028b" },
            columns: { kind: "literal", value: [{ key: "title", header: "Title" }] },
          },
        },
      },
    };
    const marker = instanceMarker(nested);
    const project = await normalizeProjectModules(
      [{ path: "app/main.ts", source: `${marker}\nexport const value = 1;\n` }],
      { catalogRecords: FIXTURE_CATALOG_RECORDS },
    );
    const printed = printProject(project)[0]!.text;
    expect(printed).toBe(`${marker}\nexport const value = 1;\n`);
    const again = await normalizeProjectModules([{ path: "app/main.ts", source: printed }], {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
    expect(printProject(again)[0]!.text).toBe(printed);
  });

  test.each([
    ["VarDecl", "const value = 1;"],
    ["FuncDecl", "function value() { return 1; }"],
    ["FuncDecl", 'export async function value() { "use server"; return 1; }'],
    ["ComponentDecl", "function Value() { return <div />; }"],
    ["TypeAliasDecl", "type Value = string;"],
    ["InterfaceDecl", "interface Value { name: string; }"],
    ["RouterClientActionDecl", "const value = action(load);"],
    ["RouterServerActionDecl", "const value = action(save);"],
    ["RouterClientQueryDecl", 'const value = query(load, "value");'],
    ["RouterServerQueryDecl", 'const value = query(save, "value");'],
  ])("prints and lifts root and member markers on %s", async (kind, declaration) => {
    for (const marker of [root, member]) {
      const imports = kind.startsWith("Router")
        ? 'import { action, query } from "@solidjs/router";\nfunction load() { return 1; }\nasync function save() { "use server"; return 1; }\n'
        : "";
      const normalize = (source: string) =>
        normalizeProjectModules([{ path: "app/main.tsx", source }], {
          catalogRecords: FIXTURE_CATALOG_RECORDS,
          admitsVehicleSpecifier: () => true,
        });
      const project = await normalize(`${imports}${marker}\n${declaration}\n`);
      const marked = project.files[0]!.nf.children.find(
        (node) => instanceMetadataV1(node) !== undefined,
      )!;
      expect(marked.kind).toBe(kind);
      const printed = printProject(project)[0]!.text;
      const again = await normalize(printed);
      expect(deepEqualNode(again.files[0]!.nf, project.files[0]!.nf)).toBe(true);
      expect(printProject(again)[0]!.text).toBe(printed);
    }
  });
});

describe("assembly record round trip", () => {
  const record = assemblyRecordFixture("a:roundtrip", {
    title: { text: "ends */ safely" },
    separators: "a\u2028b\u2029c",
  });
  const instance = instanceMarker();
  const part = `${instance}\nexport function IssuesList() { return <ul />; }\n`;
  const normalize = (files: readonly { path: string; source: string }[]) =>
    normalizeProjectModules(files, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });

  test.each([
    [
      "the record alone, in a module nothing imports",
      [
        { path: "app/Issues.assembly.ts", source: `${assemblyMarker(record)}\n` },
        { path: "app/main.tsx", source: "export function App() { return <main />; }\n" },
      ],
    ],
    [
      "the record above code",
      [{ path: "app/Issues.assembly.tsx", source: `${assemblyMarker(record)}\n${part}` }],
    ],
    [
      "the record in a module other code imports",
      [
        { path: "app/Issues.assembly.tsx", source: `${assemblyMarker(record)}\n${part}` },
        {
          path: "app/main.tsx",
          source:
            'import { IssuesList } from "./Issues.assembly";\nexport function App() { return <IssuesList />; }\n',
        },
      ],
    ],
  ])("parse(print(g)) ≅ g for %s", async (_label, files) => {
    const project = await normalize(files);
    const holder = project.files.find((file) => file.path.includes(".assembly."))!;
    expect(assemblyRecordOfModuleV1(holder.nf)).toEqual(record);
    const printed = printProject(project);
    const again = await normalize(printed.map((file) => ({ path: file.path, source: file.text })));
    for (const [index, file] of project.files.entries()) {
      expect(again.files[index]!.nf.id, file.path).toBe(file.nf.id);
      expect(deepEqualNode(again.files[index]!.nf, file.nf), file.path).toBe(true);
    }
    expect(printProject(again)).toEqual(printed);
    // The record is identity of its own module only: the same sources without it differ in that module alone.
    const bare = await normalize(
      files.map((file) => ({
        ...file,
        source: file.source.replace(`${assemblyMarker(record)}\n`, ""),
      })),
    );
    for (const [index, file] of project.files.entries()) {
      expect(bare.files[index]!.nf.id === file.nf.id, file.path).toBe(file !== holder);
      expect(
        moduleCodeStatementsV1(file.nf).map((node) => node.id),
        file.path,
      ).toEqual(moduleCodeStatementsV1(bare.files[index]!.nf).map((node) => node.id));
    }
  });
});

describe("class declarations", () => {
  const printOf = (node: NormNode) =>
    printModule(node, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

  const forms: readonly (readonly [label: string, source: string, printed: readonly string[]])[] = [
    [
      "the outcome example",
      `export class HttpError extends Error {
        static readonly kind = "http";
        status: number;
        constructor(message: string, status: number) {
          super(message);
          this.name = this.constructor.name;
          this.status = status;
        }
        get retryable(): boolean { return this.status >= 500; }
      }
      export class Counter {
        private value = 0;
        label?: string;
        increment() { this.value++; return this.value; }
      }`,
      [
        "export class HttpError extends Error {",
        '  static readonly kind = "http";',
        "  constructor(message: string, status: number) {",
        "    super(message);",
        "  get retryable(): boolean {",
        "  private value = 0;",
        "  label?: string;",
      ],
    ],
    [
      "static members",
      `class S {
        static a = 1;
        static readonly b: number = 2;
        static m() { return S.a; }
        static get g() { return S.b; }
        static async am() { return S.a; }
        static *gen() { yield S.a; }
        async *agen() { yield 1; }
      }`,
      [
        "  static a = 1;",
        "  static readonly b: number = 2;",
        "  static m() {",
        "  static get g() {",
        "  static async am() {",
        "  static *gen() {",
        "  async *agen() {",
      ],
    ],
    [
      "a getter and setter pair",
      `class G {
        private v = 0;
        get value(): number { return this.v; }
        set value(next: number) { this.v = next; }
      }`,
      ["  get value(): number {", "  set value(next: number) {"],
    ],
    [
      "super calls and reads",
      `class A { m() { return 1; } get n() { return 2; } }
      class B extends A {
        constructor() { super(); }
        override m() { return super.m() + super.n + (() => super.m())(); }
      }`,
      ["class B extends A {", "    super();", "  override m() {"],
    ],
    ["an optional field", "class C { x?: number; y?: string = undefined; }", ["  x?: number;"]],
    ["a definite field", "class C { x!: number; }", ["  x!: number;"]],
    [
      "string-literal member keys",
      'class C { "a-b" = 1; "c-d"() { return 2; } static "e-f" = 3; }',
      ['  "a-b" = 1;', '  "c-d"() {', '  static "e-f" = 3;'],
    ],
    [
      "an exported class with type parameters and implements",
      `interface Shape<T> { value: T }
      interface Named { name: string }
      class Base { name = "b"; }
      export class Box<T extends object, U = T> extends Base implements Shape<T>, Named {
        value: T;
        constructor(value: T) { super(); this.value = value; }
      }`,
      ["export class Box<T extends object, U = T> extends Base implements Shape<T>, Named {"],
    ],
    [
      "heritage type arguments",
      `class List<T> extends Array<T> {}
      export class Registry extends Map<string, number> {}
      const ns = { List };
      class Ids extends ns.List<string | number> {}`,
      [
        "class List<T> extends Array<T> {}",
        "export class Registry extends Map<string, number> {}",
        "class Ids extends ns.List<string | number> {}",
      ],
    ],
    [
      "modifiers in canonical order and an empty class",
      `class Base { w = 0; }
      class M extends Base {
        protected static override readonly z: number = 3;
        public override w = 1;
      }
      class Empty {}`,
      [
        "  protected static override readonly z: number = 3;",
        "  public override w = 1;",
        "class Empty {}",
      ],
    ],
  ];

  test.each(forms)("parse(print(g)) ≅ g for %s", async (_label, source, printedFragments) => {
    const g = await normalizeSource(source, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    const printed = printOf(g);
    for (const fragment of printedFragments) expect(printed).toContain(fragment);
    const reparsed = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    // Printing is idempotent: canonical text is a fixed point.
    expect(printOf(reparsed)).toBe(printed);
  });
});
