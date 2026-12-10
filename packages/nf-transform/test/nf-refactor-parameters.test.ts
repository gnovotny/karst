/**
 * `parameter.add` and `parameter.remove` on functions and components.
 * Every applied case also has cold parity: normalizing the outcome's texts gives each changed
 * module's NF, imports and sidecar.
 */
import { describe, expect, test } from "vitest";

import type { NormNode } from "@karst/nf-core";
import { normalizeProjectModulesSync, type NormProject, type ProjectSource } from "../src/index";
import {
  applyNfOperationsV1,
  type NfNodeHandleV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
} from "../src/nf-operations/index";
import { expectOutcomeColdParity } from "./support/operation-parity";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

type Applied = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;
type Refused = Extract<NfOperationsOutcomeV1, { kind: "refused" }>;

const OPTIONS = { admitsVehicleSpecifier: () => true };

const UTIL = `export function pad(text: string, width: number, fill: string): string {
  return text.padStart(width, fill);
}
`;
/** `pad` whose body does not read `fill`. */
const UNREAD = UTIL.replace("padStart(width, fill)", "padStart(width)");
const APP = `import { pad } from "./util";

export const a = pad("x", 1, ".");
`;
const REPORT = `import { pad as p } from "./util";

const dot = ".";
export const b = p("y", 2, dot) + p("z", 3, "*");
`;

interface Fixture {
  readonly sources: ProjectSource;
  readonly project: NormProject;
}

function fixture(files: Readonly<Record<string, string>>): Fixture {
  const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
  return {
    sources,
    project: normalizeProjectModulesSync(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...OPTIONS,
    }),
  };
}

const base = (overrides: Readonly<Record<string, string>> = {}): Fixture =>
  fixture({ "app/util.ts": UTIL, "app/app.ts": APP, "app/report.ts": REPORT, ...overrides });

/** The module statement that declares `name`. */
function declaration(project: Fixture, path: string, name: string): NfNodeHandleV1 {
  const file = project.project.files.find((entry) => entry.path === path)!;
  const found = file.nf.children.flatMap((node: NormNode, index) =>
    (node.atoms[0] === name && node.kind !== "VarDecl") ||
    (node.kind === "VarDecl" && node.children[0]?.atoms[0] === name)
      ? [{ node, index }]
      : [],
  );
  if (found.length !== 1)
    throw new Error(`expected one declaration of ${name}, found ${found.length}`);
  return { kind: "node", path, id: found[0]!.node.id, occurrence: [found[0]!.index] };
}

function run(project: Fixture, operation: NfOperationV1): NfOperationsOutcomeV1 {
  return applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: project.project.files,
    operations: [operation],
  });
}

/** Applies, checks cold parity, and returns the outcome. */
function applied(project: Fixture, operation: NfOperationV1): Applied {
  const outcome = run(project, operation);
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  expectOutcomeColdParity(outcome, project.sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...OPTIONS,
  });
  return outcome;
}

function refused(project: Fixture, operation: NfOperationV1): Refused {
  const outcome = run(project, operation);
  if (outcome.kind !== "refused")
    throw new Error(`applied: ${outcome.changed.map((change) => change.text).join("\n---\n")}`);
  return outcome;
}

/** `code reason` of a refusal. */
const reasonOf = (outcome: Refused): string => {
  const params = outcome.diagnostic.repair.params as Readonly<Record<string, unknown>>;
  return `${outcome.diagnostic.code} ${String(params.reason)}`;
};

const sitesOf = (outcome: Refused): unknown =>
  (outcome.diagnostic.repair.params as { sites?: unknown }).sites;

const textOf = (outcome: Applied, path: string): string | undefined =>
  outcome.changed.find((change) => change.path === path)?.text;

const add = (
  project: Fixture,
  extra: Partial<Extract<NfOperationV1, { kind: "parameter.add" }>> = {},
  path = "app/util.ts",
  name = "pad",
): NfOperationV1 => ({
  kind: "parameter.add",
  target: declaration(project, path, name),
  name: "extra",
  type: "number",
  value: "0",
  placement: { kind: "last" },
  ...extra,
});

const remove = (
  project: Fixture,
  parameter: string,
  path = "app/util.ts",
  name = "pad",
): NfOperationV1 => ({
  kind: "parameter.remove",
  target: declaration(project, path, name),
  name: parameter,
});

describe("parameter.add on a function", () => {
  test.each([
    {
      placement: { kind: "first" } as const,
      signature: "pad(extra: number, text: string, width: number, fill: string)",
      app: 'pad(0, "x", 1, ".")',
      report: 'p(0, "y", 2, dot) + p(0, "z", 3, "*")',
    },
    {
      placement: { kind: "last" } as const,
      signature: "pad(text: string, width: number, fill: string, extra: number)",
      app: 'pad("x", 1, ".", 0)',
      report: 'p("y", 2, dot, 0) + p("z", 3, "*", 0)',
    },
    {
      placement: { kind: "before", parameter: "width" } as const,
      signature: "pad(text: string, extra: number, width: number, fill: string)",
      app: 'pad("x", 0, 1, ".")',
      report: 'p("y", 0, 2, dot) + p("z", 0, 3, "*")',
    },
    {
      placement: { kind: "after", parameter: "width" } as const,
      signature: "pad(text: string, width: number, extra: number, fill: string)",
      app: 'pad("x", 1, 0, ".")',
      report: 'p("y", 2, 0, dot) + p("z", 3, 0, "*")',
    },
  ])(
    "adds at $placement.kind with a value at every call, through an aliased import",
    ({ placement, signature, app, report }) => {
      const project = base();
      const outcome = applied(project, add(project, { placement }));
      expect(textOf(outcome, "app/util.ts")).toBe(
        UTIL.replace("pad(text: string, width: number, fill: string)", signature),
      );
      expect(textOf(outcome, "app/app.ts")).toBe(APP.replace('pad("x", 1, ".")', app));
      expect(textOf(outcome, "app/report.ts")).toBe(
        REPORT.replace('p("y", 2, dot) + p("z", 3, "*")', report),
      );
      // The declaration statement and each edited call, at their basis occurrences.
      expect(outcome.operations[0]!.sites).toEqual([
        { path: "app/util.ts", occurrence: [0], change: { kind: "node" } },
        { path: "app/app.ts", occurrence: [1, 2], change: { kind: "node" } },
        { path: "app/report.ts", occurrence: [2, 2, 0], change: { kind: "node" } },
        { path: "app/report.ts", occurrence: [2, 2, 1], change: { kind: "node" } },
      ]);
    },
  );

  test("a closed value of globals and its own bindings is inserted as written", () => {
    const project = base();
    const outcome = applied(project, add(project, { value: "[1, 2].map((n) => Math.max(n, 0))" }));
    expect(textOf(outcome, "app/app.ts")).toContain(
      'pad("x", 1, ".", [1, 2].map((n) => Math.max(n, 0)))',
    );
  });

  test.each([
    { case: "a module local", value: "dot", reason: "KST_EDIT_OPERATION_REFUSED capture" },
    { case: "this", value: "this.size", reason: "KST_EDIT_OPERATION_REFUSED capture" },
    {
      case: "an import()",
      value: 'import("./util")',
      reason: "KST_EDIT_OPERATION_REFUSED capture",
    },
  ])("a value that reads $case is refused", ({ value, reason }) => {
    const project = base();
    expect(reasonOf(refused(project, add(project, { value })))).toBe(reason);
  });

  test("a value is checked at each call: a caller's local shadows a global", () => {
    const project = base({
      "app/app.ts": `import { pad } from "./util";

export function run(Math: { max(a: number, b: number): number }) {
  return pad("x", 1, ".") + Math.max(1, 2);
}
`,
    });
    const outcome = refused(project, add(project, { value: "Math.max(1, 2)" }));
    expect(reasonOf(outcome)).toBe("KST_EDIT_OPERATION_REFUSED capture");
    expect(outcome.diagnostic.message).toContain("app/app.ts:4");
  });

  test("an optional parameter without a value changes only the declaration", () => {
    const project = base();
    const outcome = applied(project, add(project, { value: undefined, optional: true }));
    expect(outcome.changed.map((change) => change.path)).toEqual(["app/util.ts"]);
    expect(textOf(outcome, "app/util.ts")).toBe(
      UTIL.replace("fill: string)", "fill: string, extra?: number)"),
    );
    expect(outcome.operations[0]!.sites).toEqual([
      { path: "app/util.ts", occurrence: [0], change: { kind: "node" } },
    ]);
  });

  test("without a value, a call passing an argument at or after the position refuses; a required one refuses the request", () => {
    const source =
      "export function pair(a: number, b = 1) {\n  return a + b;\n}\n\nexport const k = 2;\n\nexport const p = pair(1) + pair(1, 2);\n";
    const project = fixture({ "app/pair.ts": source });
    const passing = refused(
      project,
      add(
        project,
        { value: undefined, optional: true, placement: { kind: "after", parameter: "a" } },
        "app/pair.ts",
        "pair",
      ),
    );
    expect(reasonOf(passing)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE target");
    expect(sitesOf(passing)).toEqual(["app/pair.ts:7:call"]);
    const util = fixture({ "app/util.ts": UTIL, "app/app.ts": APP });
    expect(reasonOf(refused(util, add(util, { value: undefined })))).toBe(
      "KST_SOURCE_REQUEST_INVALID request-shape",
    );
  });

  test("a call passing fewer arguments than the position refuses; one passing every earlier argument is edited", () => {
    const source =
      "export function pair(a: number, b = 1) {\n  return a + b;\n}\n\nexport const k = 2;\n\nexport const p = pair(1);\n";
    const project = fixture({ "app/pair.ts": source });
    const short = refused(project, add(project, {}, "app/pair.ts", "pair"));
    expect(reasonOf(short)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE target");
    expect(sitesOf(short)).toEqual(["app/pair.ts:7:call"]);
    const outcome = applied(
      project,
      add(project, { placement: { kind: "after", parameter: "a" } }, "app/pair.ts", "pair"),
    );
    expect(textOf(outcome, "app/pair.ts")).toBe(
      source
        .replace("pair(a: number, b = 1)", "pair(a: number, extra: number, b = 1)")
        .replace("pair(1);", "pair(1, 0);"),
    );
  });

  test("a const arrow, nested calls, a re-export and a type use", () => {
    const project = fixture({
      "app/m.ts":
        "export const f = (a: number, b: number): number => a + b;\n\nexport function g(x: number) {\n  return x;\n}\n",
      "app/barrel.ts": 'export { g } from "./m";\n',
      "app/use.ts":
        'import { f as h } from "./m";\nimport { g } from "./barrel";\n\nexport const n = h(h(1, 2), 3) + g(4);\n\nexport type F = typeof h;\n',
    });
    const outcome = applied(project, add(project, {}, "app/m.ts", "f"));
    expect(textOf(outcome, "app/m.ts")).toContain(
      "export const f = (a: number, b: number, extra: number): number => a + b;",
    );
    expect(textOf(outcome, "app/use.ts")).toContain("export const n = h(h(1, 2, 0), 3, 0) + g(4);");
    const viaBarrel = applied(
      project,
      add(project, { placement: { kind: "first" } }, "app/m.ts", "g"),
    );
    expect(textOf(viaBarrel, "app/use.ts")).toContain("+ g(0, 4);");
    expect(viaBarrel.changed.map((change) => change.path).sort()).toEqual([
      "app/m.ts",
      "app/use.ts",
    ]);
  });

  test("comments in the rewritten declaration and calls are kept", () => {
    const util =
      "// Pads text.\nexport function pad(text: string, width: number): string {\n  // The width is a minimum.\n  return text.padStart(width);\n}\n";
    const app = 'import { pad } from "./util";\n\nexport const a = pad("x", 1); // one\n';
    const project = fixture({ "app/util.ts": util, "app/app.ts": app });
    const outcome = applied(project, add(project, { value: '"."' }));
    expect(textOf(outcome, "app/util.ts")).toBe(
      util.replace("width: number)", "width: number, extra: number)"),
    );
    expect(textOf(outcome, "app/app.ts")).toBe(app.replace('pad("x", 1)', 'pad("x", 1, ".")'));
  });

  test("a recursive call in the body is edited", () => {
    const source =
      "export function count(n: number): number {\n  return n > 0 ? count(n - 1) : 0;\n}\n";
    const project = fixture({ "app/count.ts": source });
    const outcome = applied(project, add(project, { value: "1" }, "app/count.ts", "count"));
    expect(textOf(outcome, "app/count.ts")).toBe(
      "export function count(n: number, extra: number): number {\n" +
        "  return n > 0 ? count(n - 1, 1) : 0;\n}\n",
    );
  });

  test("a call of a parameter that shadows the function's name is not a call of the function", () => {
    const source = `export function apply(apply: (a: number, b: number, c: number) => number, n: number, extra: number): number {
  return apply(n, n, 1);
}

export const r = apply((a, b, c) => a + b + c, 1, 2);
`;
    const project = fixture({ "app/apply.ts": source });
    const added = textOf(
      applied(project, add(project, { name: "more" }, "app/apply.ts", "apply")),
      "app/apply.ts",
    );
    expect(added).toContain("extra: number, more: number): number {\n  return apply(n, n, 1);\n}");
    expect(added).toContain("c, 1, 2, 0);");
    const removed = textOf(
      applied(project, remove(project, "extra", "app/apply.ts", "apply")),
      "app/apply.ts",
    );
    expect(removed).toContain("n: number): number {\n  return apply(n, n, 1);\n}");
    expect(removed).toContain("c, 1);");
  });

  test.each([
    {
      case: "an existing parameter",
      name: "width",
      reason: "KST_EDIT_OPERATION_REFUSED name-collision",
    },
    {
      case: "a local of the body",
      name: "padded",
      reason: "KST_EDIT_OPERATION_REFUSED name-collision",
    },
    {
      case: "a module binding the body reads",
      name: "limit",
      reason: "KST_EDIT_OPERATION_REFUSED capture",
    },
    { case: "a global the body reads", name: "Math", reason: "KST_EDIT_OPERATION_REFUSED capture" },
  ])("adding $case refuses", ({ name, reason }) => {
    const project = base({
      "app/util.ts": `const limit = 4;

export function pad(text: string, width: number, fill: string): string {
  const padded = text.padStart(Math.min(width, limit), fill);
  return padded;
}
`,
    });
    expect(reasonOf(refused(project, add(project, { name })))).toBe(reason);
  });

  test("a required parameter after an optional one refuses its placement", () => {
    const project = fixture({
      "app/o.ts": "export function o(a: number, b?: number) {\n  return a;\n}\n",
    });
    expect(reasonOf(refused(project, add(project, {}, "app/o.ts", "o")))).toBe(
      "KST_SOURCE_OPERATION_INAPPLICABLE placement",
    );
  });

  test("placement is required for a function; a type that is not one type refuses", () => {
    const project = base();
    expect(reasonOf(refused(project, add(project, { placement: undefined })))).toBe(
      "KST_SOURCE_REQUEST_INVALID request-shape",
    );
    expect(
      reasonOf(refused(project, add(project, { type: "number) => { return 1; }; (y: number" }))),
    ).toBe("KST_SOURCE_REQUEST_INVALID request-shape");
  });
});

describe("parameter.remove on a function", () => {
  test("removes the parameter and its literal and identifier arguments", () => {
    const util = UNREAD;
    const project = base({ "app/util.ts": util });
    const outcome = applied(project, remove(project, "fill"));
    expect(textOf(outcome, "app/util.ts")).toBe(util.replace(", fill: string)", ")"));
    expect(textOf(outcome, "app/app.ts")).toBe(APP.replace('pad("x", 1, ".")', 'pad("x", 1)'));
    expect(textOf(outcome, "app/report.ts")).toBe(
      REPORT.replace('p("y", 2, dot) + p("z", 3, "*")', 'p("y", 2) + p("z", 3)'),
    );
    // The removed parameter and each removed argument, at their basis occurrences.
    expect(outcome.operations[0]!.sites).toEqual([
      { path: "app/util.ts", occurrence: [0, 0, 2], change: { kind: "subtree" } },
      { path: "app/app.ts", occurrence: [1, 2, 4], change: { kind: "subtree" } },
      { path: "app/report.ts", occurrence: [2, 2, 0, 4], change: { kind: "subtree" } },
      { path: "app/report.ts", occurrence: [2, 2, 1, 4], change: { kind: "subtree" } },
    ]);
  });

  test("a literal default goes with its parameter; a call that does not pass the argument is left alone", () => {
    const source =
      "export function e(a: number, c: number = -2) {\n  return a;\n}\n\nexport const k = 2;\n\nexport const u = e(1) + e(1, () => 3);\n";
    const project = fixture({ "app/e.ts": source });
    const outcome = applied(project, remove(project, "c", "app/e.ts", "e"));
    expect(textOf(outcome, "app/e.ts")).toBe(
      source
        .replace("e(a: number, c: number = -2)", "e(a: number)")
        .replace("e(1, () => 3)", "e(1)"),
    );
  });

  test.each([
    {
      case: "the body",
      source: "export function f(a: number, b: number) {\n  return a + b;\n}\n",
      line: 2,
    },
    {
      case: "another parameter's default",
      source: "export function f(a: number, b = a) {\n  return b;\n}\n",
      line: 1,
    },
    {
      case: "the return type",
      source: "export function f(a: number, b: number): typeof a {\n  return b;\n}\n",
      line: 1,
    },
  ])("a parameter $case reads is still referenced", ({ source, line }) => {
    const project = fixture({ "app/f.ts": source });
    const outcome = refused(project, remove(project, "a", "app/f.ts", "f"));
    expect(reasonOf(outcome)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE still-referenced");
    expect(sitesOf(outcome)).toEqual([
      `app/f.ts:${line}:${line === 1 && source.includes("typeof") ? "type" : "value"}`,
    ]);
  });

  test.each([
    {
      case: "an effectful default",
      f: "export function f(a: number, b: number = Math.random()) {\n  return a;\n}\n",
      use: "f(1)",
    },
    {
      case: "an effectful argument",
      f: "export function f(a: number, b: number) {\n  return a;\n}\n",
      use: "f(1, String(1))",
    },
    {
      case: "a nested call as the argument",
      f: "export function f(a: number, b: number) {\n  return a;\n}\n",
      use: "f(1, f(1, 2))",
    },
  ])("removing $case refuses", ({ f, use }) => {
    const project = fixture({
      "app/f.ts": f,
      "app/use.ts": `import { f } from "./f";\n\nexport const r = ${use};\n`,
    });
    expect(reasonOf(refused(project, remove(project, "b", "app/f.ts", "f")))).toBe(
      "KST_EDIT_OPERATION_REFUSED capture",
    );
  });

  test.each([
    {
      case: "inside a removed argument",
      f: "export function f(a: number, b: unknown) {\n  return a;\n}\n",
      use: "export const r = f(1, () => {\n  /* why */\n});\n",
      name: "b",
    },
    {
      case: "after a removed argument",
      f: "export function f(a: number, b: number) {\n  return b;\n}\n",
      use: "export const r = f(1 /* why */, 2);\n",
      name: "a",
    },
    {
      case: "at a removed parameter",
      f: "export function f(a: number /* why */, b: number) {\n  return b;\n}\n",
      use: "export const r = f(1, 2);\n",
      name: "a",
    },
  ])("a comment $case refuses", ({ f, use, name }) => {
    const project = fixture({ "app/f.ts": f, "app/use.ts": `import { f } from "./f";\n\n${use}` });
    expect(reasonOf(refused(project, remove(project, name, "app/f.ts", "f")))).toBe(
      "KST_EDIT_OPERATION_REFUSED comment-placement",
    );
  });
});

describe("function targets and uses", () => {
  const SHAPES = `export let later = (x: number) => x;

export function area({ w, h }: { w: number; h: number }) {
  return w * h;
}

export function sum(first: number, ...rest: number[]) {
  return first + rest.length;
}

export const fact = function inner(n: number, acc: number): number {
  return n > 1 ? inner(n - 1, acc * n) : acc;
};

export function variadic(a: number, b: number) {
  const inner = () => arguments.length;
  return a + inner();
}

export function receiver(this: { n: number }, a: number) {
  return this.n + a;
}

export const value = 1;
`;
  test.each([
    { case: "a let", op: (p: Fixture) => add(p, {}, "app/shapes.ts", "later") },
    { case: "a value const", op: (p: Fixture) => add(p, {}, "app/shapes.ts", "value") },
    {
      case: "a destructured parameter on remove",
      op: (p: Fixture) => remove(p, "w", "app/shapes.ts", "area"),
    },
    {
      case: "a destructured parameter as the anchor",
      op: (p: Fixture) =>
        add(p, { placement: { kind: "before", parameter: "w" } }, "app/shapes.ts", "area"),
    },
    {
      case: "an absent parameter",
      op: (p: Fixture) => remove(p, "missing", "app/shapes.ts", "sum"),
    },
    {
      case: "a rest parameter before the position",
      op: (p: Fixture) => add(p, {}, "app/shapes.ts", "sum"),
    },
    {
      case: "a rest parameter at the position",
      op: (p: Fixture) =>
        add(p, { placement: { kind: "after", parameter: "first" } }, "app/shapes.ts", "sum"),
    },
    {
      case: "the rest parameter on remove",
      op: (p: Fixture) => remove(p, "rest", "app/shapes.ts", "sum"),
    },
    {
      case: "a named function expression on add",
      op: (p: Fixture) => add(p, {}, "app/shapes.ts", "fact"),
    },
    {
      case: "a named function expression on remove",
      op: (p: Fixture) => remove(p, "acc", "app/shapes.ts", "fact"),
    },
    {
      case: "a function that reads arguments through an arrow",
      op: (p: Fixture) => remove(p, "b", "app/shapes.ts", "variadic"),
    },
    {
      case: "a function with a this parameter",
      op: (p: Fixture) => remove(p, "a", "app/shapes.ts", "receiver"),
    },
  ])("$case refuses KST_SOURCE_OPERATION_INAPPLICABLE target", ({ op }) => {
    const project = fixture({ "app/shapes.ts": SHAPES });
    expect(reasonOf(refused(project, op(project)))).toBe(
      "KST_SOURCE_OPERATION_INAPPLICABLE target",
    );
  });

  test("a parameter before a rest parameter is added", () => {
    const project = fixture({ "app/shapes.ts": SHAPES });
    const outcome = applied(
      project,
      add(project, { placement: { kind: "first" } }, "app/shapes.ts", "sum"),
    );
    expect(textOf(outcome, "app/shapes.ts")).toContain(
      "export function sum(extra: number, first: number, ...rest: number[])",
    );
  });

  test.each([
    { case: "a value use", use: 'export const all = ["a"].map(pad);', kind: "value" },
    {
      case: "a method call on the function",
      use: 'export const c = pad.call(null, "a", 1, " ");',
      kind: "value",
    },
    { case: "an optional call", use: 'export const o = pad?.("a", 1, " ");', kind: "value" },
    {
      case: "a spread argument",
      use: 'const args = ["a", 1, " "] as const;\nexport const s = pad(...args);',
      kind: "spread",
    },
  ])("$case refuses unproven-reference with its site", ({ use, kind }) => {
    const project = base({
      "app/util.ts": UNREAD,
      "app/use.ts": `import { pad } from "./util";\n\n${use}\n`,
    });
    const outcome = refused(project, remove(project, "fill"));
    expect(reasonOf(outcome)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference");
    expect(sitesOf(outcome)).toEqual([`app/use.ts:${use.includes("\n") ? 4 : 3}:${kind}`]);
  });

  test("a call through a destructured dynamic import refuses unproven-reference", () => {
    const project = base({
      "app/util.ts": UNREAD,
      "app/lazy.ts":
        'export async function load() {\n  const { pad } = await import("./util");\n  return pad("a", 1, " ");\n}\n',
    });
    const outcome = refused(project, remove(project, "fill"));
    expect(reasonOf(outcome)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference");
    expect(sitesOf(outcome)).toEqual(["app/lazy.ts:2:import"]);
  });
});

const CARD = `export function Card(props: { title: string; detail?: string }) {
  return <article><h3>{props.title}</h3></article>;
}
`;
const HOME = `import { Card } from "./card";

export function Home() {
  return (
    <main>
      <Card title="Home" detail="x" />
    </main>
  );
}
`;
const ABOUT = `import { Card as Tile } from "./card";

export function About() {
  return (
    <Tile title="About" />
  );
}
`;
const ROUTES = `import { defineRoutes } from "@solidjs/router";
import { Card } from "./card";

export const routes = defineRoutes([{ path: "/card", component: Card }]);
`;

const cards = (overrides: Readonly<Record<string, string>> = {}): Fixture =>
  fixture({ "app/card.tsx": CARD, "app/home.tsx": HOME, "app/about.tsx": ABOUT, ...overrides });

const addProp = (
  project: Fixture,
  extra: Partial<Extract<NfOperationV1, { kind: "parameter.add" }>> = {},
  path = "app/card.tsx",
  name = "Card",
): NfOperationV1 => ({
  kind: "parameter.add",
  target: declaration(project, path, name),
  name: "tone",
  type: "string",
  value: '"calm"',
  ...extra,
});

const removeProp = (
  project: Fixture,
  prop: string,
  path = "app/card.tsx",
  name = "Card",
): NfOperationV1 => ({
  kind: "parameter.remove",
  target: declaration(project, path, name),
  name: prop,
});

describe("parameter.add on a component", () => {
  test("adds the member and the attribute at every JSX use, through an aliased import", () => {
    const project = cards();
    const outcome = applied(project, addProp(project));
    // The props type has no splice unit of its own: the component statement is reprinted.
    expect(textOf(outcome, "app/card.tsx")).toContain(
      "export function Card(props: { title: string; detail?: string; tone: string })",
    );
    expect(textOf(outcome, "app/home.tsx")).toBe(
      HOME.replace('detail="x" />', 'detail="x" tone="calm" />'),
    );
    expect(textOf(outcome, "app/about.tsx")).toBe(
      ABOUT.replace('title="About" />', 'title="About" tone="calm" />'),
    );
    // The declaration statement and each edited JSX use, at their basis occurrences.
    expect(outcome.operations[0]!.sites).toEqual([
      { path: "app/card.tsx", occurrence: [0], change: { kind: "node" } },
      { path: "app/about.tsx", occurrence: [1, 2, 0, 0], change: { kind: "node" } },
      { path: "app/home.tsx", occurrence: [1, 2, 0, 0, 3], change: { kind: "node" } },
    ]);
  });

  test("the first prop of a component without props gives it a props parameter", () => {
    const badge = "export function Badge() {\n  return <span>b</span>;\n}\n";
    const use =
      'import { Badge } from "./badge";\n\nexport function Bar() {\n  return (\n    <nav>\n      <Badge />\n    </nav>\n  );\n}\n';
    const project = fixture({ "app/badge.tsx": badge, "app/bar.tsx": use });
    const outcome = applied(project, addProp(project, {}, "app/badge.tsx", "Badge"));
    expect(textOf(outcome, "app/badge.tsx")).toContain(
      "export function Badge(props: { tone: string }) {",
    );
    expect(textOf(outcome, "app/bar.tsx")).toBe(use.replace("<Badge />", '<Badge tone="calm" />'));
  });

  test("an arrow component gains a props parameter; a props alias named Props takes the member", () => {
    const badge = "export const Badge = () => <span>b</span>;\n";
    const arrow = fixture({ "app/badge.tsx": badge });
    expect(
      textOf(
        applied(
          arrow,
          addProp(arrow, { optional: true, value: undefined }, "app/badge.tsx", "Badge"),
        ),
        "app/badge.tsx",
      ),
    ).toContain("export const Badge = (props: { tone?: string }) =>");
    const card =
      "type Props = { title: string };\n\nexport function Card(props: Props) {\n  return <h3>{props.title}</h3>;\n}\n";
    const aliased = cards({ "app/card.tsx": card });
    expect(textOf(applied(aliased, addProp(aliased)), "app/card.tsx")).toContain(
      "type Props = { title: string; tone: string };\n",
    );
  });

  test("a component that reads an outer props cannot gain a props parameter", () => {
    const badge =
      'const props = { tone: "x" };\n\nexport function Badge() {\n  return <span>{props.tone}</span>;\n}\n';
    const project = fixture({ "app/badge.tsx": badge });
    expect(reasonOf(refused(project, addProp(project, {}, "app/badge.tsx", "Badge")))).toBe(
      "KST_EDIT_OPERATION_REFUSED capture",
    );
  });

  test("an optional prop without a value changes only the props type, beside a route table use", () => {
    const project = cards({ "app/routes.tsx": ROUTES });
    const outcome = applied(project, addProp(project, { value: undefined, optional: true }));
    expect(outcome.changed.map((change) => change.path)).toEqual(["app/card.tsx"]);
    expect(textOf(outcome, "app/card.tsx")).toContain(
      "export function Card(props: { title: string; detail?: string; tone?: string })",
    );
    // With a value, the route table's use cannot pass it.
    const valued = refused(project, addProp(project, { optional: true }));
    expect(reasonOf(valued)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference");
    expect(sitesOf(valued)).toEqual(["app/routes.tsx:4:value"]);
  });

  test("a member joins a same-module interface after its last member", () => {
    const card = `interface CardProps {
  title: string;
}

export function Card(props: CardProps) {
  return <h3>{props.title}</h3>;
}
`;
    const project = cards({ "app/card.tsx": card });
    const outcome = applied(project, addProp(project, { value: "1", type: "number" }));
    expect(textOf(outcome, "app/card.tsx")).toMatch(
      /^interface CardProps \{\n +title: string;\n +tone: number;\n\}\n/u,
    );
    expect(textOf(outcome, "app/home.tsx")).toContain('<Card title="Home" detail="x" tone={1} />');
    expect(outcome.operations[0]!.sites![0]).toEqual({
      path: "app/card.tsx",
      occurrence: [0],
      change: { kind: "node" },
    });
  });

  test.each([
    {
      case: "a member of the props type",
      extra: { name: "detail", optional: true },
      reason: "KST_EDIT_OPERATION_REFUSED name-collision",
    },
    {
      case: "a name a use passes",
      extra: { name: "class", optional: true, value: undefined },
      home: HOME.replace('detail="x"', 'detail="x" class="c"'),
      reason: "KST_EDIT_OPERATION_REFUSED name-collision",
    },
    {
      case: "a name the component reads by index",
      extra: { optional: true, value: undefined },
      card: CARD.replace("{props.title}", '{props.title}{props["tone"]}'),
      reason: "KST_EDIT_OPERATION_REFUSED name-collision",
    },
    // Normalization reads a `className` attribute as `class`, so the member and the attribute would differ.
    {
      case: "className",
      extra: { name: "className" },
      reason: "KST_SOURCE_REQUEST_INVALID invalid-identifier",
    },
    {
      case: "an open value",
      extra: { value: "summary.length", type: "number" },
      about: ABOUT.replace("export function", 'const summary = "s";\n\nexport function'),
      reason: "KST_EDIT_OPERATION_REFUSED capture",
    },
    {
      case: "a required prop without a value",
      extra: { value: undefined },
      reason: "KST_SOURCE_REQUEST_INVALID request-shape",
    },
    {
      case: "a placement",
      extra: { placement: { kind: "first" } as const },
      reason: "KST_SOURCE_REQUEST_INVALID request-shape",
    },
    {
      case: "children",
      extra: { name: "children" },
      reason: "KST_SOURCE_REQUEST_INVALID request-shape",
    },
    { case: "ref", extra: { name: "ref" }, reason: "KST_SOURCE_REQUEST_INVALID request-shape" },
    {
      case: "a type that is not one type",
      extra: { type: "string; extra: number" },
      reason: "KST_SOURCE_REQUEST_INVALID request-shape",
    },
    {
      case: "a value with a spread use",
      extra: {},
      about: ABOUT.replace("<Tile ", "<Tile {...{}} "),
      reason: "KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference",
    },
    {
      case: "a value while the props local is used whole",
      extra: {},
      card:
        CARD.replace("<h3>{props.title}</h3>", "<h3>{props.title}</h3><Inner {...props} />") +
        "\nfunction Inner(props: { tone?: string }) {\n  return <i>{props.tone}</i>;\n}\n",
      reason: "KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference",
    },
  ])("adding $case refuses", ({ extra, card, home, about, reason }) => {
    const project = cards({
      ...(card === undefined ? {} : { "app/card.tsx": card }),
      ...(home === undefined ? {} : { "app/home.tsx": home }),
      ...(about === undefined ? {} : { "app/about.tsx": about }),
    });
    expect(reasonOf(refused(project, addProp(project, extra)))).toBe(reason);
  });
});

describe("parameter.remove on a component", () => {
  const UNREAD = CARD.replace("{props.title}", "card");

  test("removes the member and the attribute at every JSX use", () => {
    const project = cards({ "app/card.tsx": UNREAD });
    const outcome = applied(project, removeProp(project, "title"));
    expect(textOf(outcome, "app/card.tsx")).toContain(
      "export function Card(props: { detail?: string }) {",
    );
    expect(textOf(outcome, "app/home.tsx")).toBe(HOME.replace('title="Home" ', ""));
    expect(textOf(outcome, "app/about.tsx")).toBe(ABOUT.replace(' title="About"', ""));
    // The removed member, and each JSX use with the removed attribute .
    expect(outcome.operations[0]!.sites).toEqual([
      { path: "app/card.tsx", occurrence: [0, 0, 0, 0, 0], change: { kind: "subtree" } },
      {
        path: "app/about.tsx",
        occurrence: [1, 2, 0, 0],
        change: { kind: "attribute", name: "title" },
      },
      {
        path: "app/home.tsx",
        occurrence: [1, 2, 0, 0, 3],
        change: { kind: "attribute", name: "title" },
      },
    ]);
  });

  test("a prop no use passes changes only the props type; literal and identifier values go", () => {
    const project = cards({
      "app/card.tsx": UNREAD,
      "app/home.tsx": HOME.replace('detail="x"', "detail={label}").replace(
        "export function",
        'const label = "l";\n\nexport function',
      ),
    });
    const outcome = applied(project, removeProp(project, "detail"));
    expect(textOf(outcome, "app/home.tsx")).toContain('<Card title="Home" />');
    expect(outcome.changed.map((change) => change.path).sort()).toEqual([
      "app/card.tsx",
      "app/home.tsx",
    ]);
  });

  test("a destructured binding goes with its member; the last one leaves a props parameter", () => {
    const card =
      "export function Card({ title, detail }: { title: string; detail?: string }) {\n  return <h3>{title}</h3>;\n}\n";
    const project = cards({ "app/card.tsx": card });
    const outcome = applied(project, removeProp(project, "detail"));
    expect(textOf(outcome, "app/card.tsx")).toContain(
      "export function Card({ title }: { title: string }) {",
    );
    expect(outcome.operations[0]!.sites!.slice(0, 2)).toEqual([
      { path: "app/card.tsx", occurrence: [0, 0, 0, 0, 1], change: { kind: "subtree" } },
      { path: "app/card.tsx", occurrence: [0, 0], change: { kind: "node" } },
    ]);
    const last = cards({
      "app/card.tsx":
        "export function Card({ detail }: { title: string; detail?: string }) {\n  return <h3 />;\n}\n",
    });
    expect(textOf(applied(last, removeProp(last, "detail")), "app/card.tsx")).toContain(
      "export function Card(props: { title: string }) {",
    );
  });

  test.each([
    { case: "a props.<name> read", card: CARD, line: 2, kind: "prop-read" },
    {
      case: "an index read",
      card: UNREAD.replace("card", '{props["title"]}'),
      line: 2,
      kind: "props",
    },
    {
      case: "an optional-chain read",
      card: UNREAD.replace("<h3>card</h3>", "<h3 />").replace(
        "return",
        "const t = props?.title;\n  return",
      ),
      line: 2,
      kind: "props",
    },
    {
      case: "a used destructured local",
      card: "export function Card({ title: heading }: { title: string }) {\n  const h = heading;\n  return <h3>{h}</h3>;\n}\n",
      line: 2,
      kind: "prop-read",
    },
  ])(
    "removing a prop the component reads by $case refuses still-referenced",
    ({ card, line, kind }) => {
      const project = cards({ "app/card.tsx": card });
      const outcome = refused(project, removeProp(project, "title"));
      expect(reasonOf(outcome)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE still-referenced");
      expect(sitesOf(outcome)).toEqual([`app/card.tsx:${line}:${kind}`]);
    },
  );

  test.each([
    { case: "a constructor", value: "{new Date()}" },
    { case: "a method call", value: "{summary.trim()}" },
    { case: "an operator", value: '{summary + "!"}' },
    { case: "a template", value: "{`${summary}!`}" },
    { case: "an element", value: "{<b />}" },
  ])("removing an attribute whose value is $case refuses capture", ({ value }) => {
    const project = cards({
      "app/card.tsx": UNREAD,
      "app/about.tsx": ABOUT.replace('title="About"', `title=${value}`).replace(
        "export function",
        'const summary = "s";\n\nexport function',
      ),
    });
    expect(reasonOf(refused(project, removeProp(project, "title")))).toBe(
      "KST_EDIT_OPERATION_REFUSED capture",
    );
  });

  test.each([
    { case: "at the member", card: UNREAD.replace("title: string;", "title: string; /* why */") },
    { case: "at the attribute", about: ABOUT.replace('title="About"', 'title="About" /* why */') },
  ])("a comment $case refuses", ({ card, about }) => {
    const project = cards({
      "app/card.tsx": card ?? UNREAD,
      ...(about === undefined ? {} : { "app/about.tsx": about }),
    });
    expect(reasonOf(refused(project, removeProp(project, "title")))).toBe(
      "KST_EDIT_OPERATION_REFUSED comment-placement",
    );
  });

  test.each([
    { case: "an absent prop", name: "missing", reason: "KST_SOURCE_OPERATION_INAPPLICABLE target" },
    { case: "ref", name: "ref", reason: "KST_SOURCE_REQUEST_INVALID request-shape" },
    { case: "children", name: "children", reason: "KST_SOURCE_REQUEST_INVALID request-shape" },
  ])("removing $case refuses", ({ name, reason }) => {
    const project = cards({ "app/card.tsx": UNREAD });
    expect(reasonOf(refused(project, removeProp(project, name)))).toBe(reason);
  });

  test.each<{ case: string; files: Readonly<Record<string, string>>; site: string }>([
    {
      case: "a route table use",
      files: { "app/routes.tsx": ROUTES },
      site: "app/routes.tsx:4:value",
    },
    {
      case: "a spread use",
      files: { "app/about.tsx": ABOUT.replace("<Tile ", "<Tile {...{}} ") },
      site: "app/about.tsx:5:spread",
    },
    {
      case: "a whole use of the props local",
      files: { "app/card.tsx": UNREAD.replace("return", "console.log(props);\n  return") },
      site: "app/card.tsx:2:props",
    },
  ])("removing with $case refuses unproven-reference", ({ files, site }) => {
    const project = cards({ "app/card.tsx": UNREAD, ...files });
    const outcome = refused(project, removeProp(project, "detail"));
    expect(reasonOf(outcome)).toBe("KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference");
    expect(sitesOf(outcome)).toEqual([site]);
  });
});
