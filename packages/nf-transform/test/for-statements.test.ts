/**
 * Conventional `for (init; test; update) body` lowers to one `For` kind:
 * [VarDeclList | expr | Missing, expr | Missing, expr | Missing, Block]. A declaration
 * initializer is one `VarDeclList` holding its declarators in order.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { deepEqualNode, type NormNode } from "@karst/nf-core";

import { assignIdsSync } from "../src/hash";
import { printModule } from "../src/print";
import { normalizeProjectModules } from "../src/project";
import { proto } from "../src/proto";
import { admitWireProject } from "../src/wire-admission";
import { normalizeSource } from "./solid-source";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const roundTrips = async (source: string): Promise<{ g: NormNode; printed: string }> => {
  const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(deepEqualNode(reparsed, g), `${source}\n---\n${printed}`).toBe(true);
  expect(reparsed.id).toBe(g.id);
  expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  return { g, printed };
};

const kindsOf = (root: NormNode, kind: string): NormNode[] => {
  const found: NormNode[] = [];
  const visit = (node: NormNode): void => {
    if (node.kind === kind) found.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return found;
};

describe("normalizing conventional for loops", () => {
  test("a let init, test and update lower to one For node that prints back", async () => {
    const { g, printed } = await roundTrips(
      "export function sum(n: number) { let total = 0; for (let i = 0; i < n; i++) { total += i; } return total; }",
    );
    const [loop] = kindsOf(g, "For");
    expect(loop!.atoms).toEqual([]);
    expect(loop!.children.map((child) => child.kind)).toEqual([
      "VarDeclList",
      "Binary",
      "Update",
      "Block",
    ]);
    expect(loop!.children[0]!.children.map((decl) => decl.atoms)).toEqual([["let"]]);
    expect(printed).toContain("  for (let i = 0; i < n; i++) {\n    total += i;\n  }\n");
  });

  const forms = [
    "export function f() { for (;;) { break; } }",
    "export function f() { let i = 0; for (; i < 3;) { i++; } return i; }",
    "export function f() { let i; for (i = 0; i < 3; i += 1) {} return i; }",
    "export function f(xs: number[]) { for (const n = xs.length; n > 0;) { return n; } return 0; }",
    "export function f() { for (let i: number = 0; i < 2; ++i) { if (i) continue; } }",
    "export function f(p: [number, number]) { for (let [a, b] = p; a < b; a++) {} }",
    "export function f(o: { n: number }) { for (let { n } = o; n > 0; n--) {} }",
    'export function f(o: object) { for (let x = ("a" in o); x; x = false) {} }',
    'export function f(o: object) { let x = false; for (x = ("a" in o); x; x = false) {} }',
    "export function f() { const fs: (() => number)[] = []; for (let i = 0; i < 3; i++) fs.push(() => i); return fs; }",
    "for (let i = 0; i < 2; i++) { console.log(i); }",
  ];
  for (const source of forms) {
    test(`round-trips ${source}`, async () => {
      await roundTrips(source);
    });
  }

  test("printed source keeps iteration order, continue-runs-update and per-iteration let", async () => {
    const source = `function run() {
      const log = [];
      const fs = [];
      for (let i = 0; i < 5; i++) {
        if (i === 1) continue;
        if (i === 4) break;
        log.push(i);
        fs.push(() => i);
      }
      let j = 10;
      for (; j < 12;) j++;
      return [log, fs.map((f) => f()), j];
    }`;
    const expected = runInNewContext(`${source}; run();`);
    expect(expected).toEqual([[0, 2, 3], [0, 2, 3], 12]);
    expect(
      runInNewContext(
        `${printModule(await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })}; run();`,
      ),
    ).toEqual(expected);
  });

  test("the init binding stays inside the loop and shadows an outer name", async () => {
    const g = await normalizeSource(
      "function f() { const i = 5; for (let i = 0; i < 1; i++) {} return i; }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      runInNewContext(`${printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })}; f();`),
    ).toBe(5);
  });

  test("var loop declarations refuse with a code", async () => {
    await expect(
      normalizeSource("export function f() { for (var i = 0; i < 1; i++) {} }", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("`var`"),
    });
  });
});

describe("for loops across the wire", () => {
  test("a normalized project with a for loop is admitted", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: [
            "export function total(xs: number[]) {",
            "  let sum = 0;",
            "  for (let i = 0; i < xs.length; i++) sum += xs[i];",
            "  return sum;",
            "}",
            "export function App() { return <b>{total([1, 2, 3])}</b>; }",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const wire = project.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "wire")).resolves.toBeDefined();
  });

  test("a forged For with a non-Block body is refused", async () => {
    const forged = assignIdsSync(
      proto(
        "Module",
        [],
        [
          proto(
            "For",
            [],
            [proto("Missing"), proto("Missing"), proto("Missing"), proto("Missing")],
          ),
        ],
      ),
    );
    await expect(
      admitWireProject([{ path: "app/main.tsx", nf: forged }], "wire"),
    ).rejects.toMatchObject({ code: "KST_MALFORMED_WIRE_INPUT" });
  });
});

describe("multiple for initializer declarations", () => {
  test("preserves declaration order and per-iteration captures across print and wire", async () => {
    const source = `function run() {
      const fs = [];
      for (let i = 0, j = i + 10; i < 3; i++) {
        fs.push(() => [i, j]);
        j += 2;
      }
      return fs.map(f => f());
    }`;
    const { g, printed } = await roundTrips(source);
    expect(runInNewContext(`${printed}; run();`)).toEqual([
      [0, 12],
      [1, 14],
      [2, 16],
    ]);
    const [loop] = kindsOf(g, "For");
    expect(loop!.atoms).toEqual([]);
    expect(loop!.children.map((child) => child.kind)).toEqual([
      "VarDeclList",
      "Binary",
      "Update",
      "Block",
    ]);
    expect(loop!.children[0]!.children.map((child) => child.kind)).toEqual(["VarDecl", "VarDecl"]);
    await expect(
      admitWireProject([{ path: "app/main.tsx", nf: g }], "wire"),
    ).resolves.toBeDefined();
  });
});

test("the captured createWeekly initializer is preserved as native loop syntax", async () => {
  const { printed } = await roundTrips(`function createWeekly() {
    const base = new Date("2026-10-02T00:00:00.000Z");
    const recurrenceEnd = new Date("2026-10-23T00:00:00.000Z");
    const items = [];
    for (let i = 1, next = new Date(base); next <= recurrenceEnd; i += 1) {
      const start = new Date(base);
      start.setUTCDate(start.getUTCDate() + i * 7);
      if (start > recurrenceEnd) break;
      items.push(start.toISOString());
    }
    return items;
  }`);
  expect(printed).toContain("for (let i = 1, next = new Date(base);");
  expect(runInNewContext(`${printed}; createWeekly();`)).toEqual([
    "2026-10-09T00:00:00.000Z",
    "2026-10-16T00:00:00.000Z",
    "2026-10-23T00:00:00.000Z",
  ]);
});

test("multiple const patterns and types preserve canonical declaration identity", async () => {
  const { g } = await roundTrips(`function run() {
    for (const [a]: number[] = [1], {b}: {b:number} = {b:a}; b;) return a + b;
  }`);
  const [loop] = kindsOf(g, "For");
  expect(loop!.children[0]!.children.map((decl) => decl.children[0]!.kind)).toEqual([
    "ArrayPattern",
    "ObjectPattern",
  ]);
  const changed = await normalizeSource(
    `function run() {
    for (const [a]: number[] = [1], {b}: {b:number} = {b:a + 1}; b;) return a + b;
  }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(changed.id).not.toBe(g.id);
});

test("wire refuses noncanonical declaration lists instead of interpreting another layout", async () => {
  const decl = (kind: string, name: string) =>
    proto("VarDecl", [kind], [proto("Ident", [name]), proto("Missing"), proto("NumLit", ["0"])]);
  const forOf = (atoms: string[], init: ReturnType<typeof proto>[]) =>
    proto("For", atoms, [...init, proto("Missing"), proto("Missing"), proto("Block")]);
  for (const loop of [
    // The retired marker atom and flat declarators.
    forOf(["declarations"], [proto("VarDeclList", [], [decl("let", "a")])]),
    forOf([], [decl("let", "a"), decl("let", "b")]),
    // An empty list, mixed keywords, and a non-declaration member.
    forOf([], [proto("VarDeclList", [], [])]),
    forOf([], [proto("VarDeclList", [], [decl("let", "a"), decl("const", "b")])]),
    forOf([], [proto("VarDeclList", [], [decl("let", "a"), proto("NumLit", ["1"])])]),
  ]) {
    const root = assignIdsSync(proto("Module", [], [loop]));
    await expect(
      admitWireProject([{ path: "app/main.tsx", nf: root }], "wire"),
    ).rejects.toMatchObject({ code: "KST_MALFORMED_WIRE_INPUT" });
  }
});
