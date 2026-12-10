/**
 * Fail-closed arms (`Await` representation-only, `Yield` off the resumable path). The pin is on the
 * message, not only KST_INTERPRETER_EVALUATION_INVALID: `evalExpr`'s default arm already returns that
 * code, so deleting `case "Await"` or `case "Yield"` would stay green on the
 * code.
 */
import type { NormNode } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { normalizeSource } from "../../../nf-transform/src/index";
import { Interpreter } from "../../src/evaluator/index";
import { rawNode, runRoot } from "./helpers";
import { relaxedHarness } from "./relaxed-harness";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const NATIVE_AWAIT = `async function inspect(value) {
  "use server";
  return await value;
}
`;

function find(node: NormNode, kind: string): NormNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.children) {
    const hit = find(child, kind);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

describe("await fails closed on the interpreted tier", () => {
  it("the native-module source really does produce an Await node — the premise of this suite", async () => {
    const module = await normalizeSource(NATIVE_AWAIT, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    expect(find(module, "Await")).toBeDefined();
  });

  it("evaluating one yields a CODED refusal that names the native server-module lane, not a silent value and not a bare throw", async () => {
    const module = await normalizeSource(NATIVE_AWAIT, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    const await0 = find(module, "Await")!;

    // The `Await` under test is produced by the real normalizer and then placed
    // in an ordinary expression statement — the node is genuine, only its
    // position is synthetic. Forging the node by hand would prove the arm
    // handles a shape the normalizer may not actually emit.
    const probe: NormNode = {
      ...module,
      children: [{ kind: "ExprStmt", atoms: [], children: [await0], id: "" }],
    };

    let caught: unknown;
    try {
      new Interpreter().run(probe, { budgetKind: "handler" });
    } catch (err) {
      caught = err;
    }

    expect(caught, "evaluation must not succeed").toBeDefined();
    const e = caught as { code?: string; message?: string };
    expect(e.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    // The discriminating half. Deleting `case "Await"` leaves the code intact
    // and reddens exactly here.
    expect(e.message).toMatch(/native server-module lane/);
    // And it must not read as an unimplemented feature: the next maintainer
    // must not take this for a TODO and add a suspension point to a synchronous
    // evaluator with a deterministic fuel meter.
    expect(e.message).not.toMatch(/not (yet )?(implemented|supported)/i);
  });
});

const GENERATOR = `function* g() {
  yield 1;
}
`;

describe("yield fails closed off the resumable path", () => {
  it("the generator source really does produce a Yield node — the premise of this suite", async () => {
    const module = await normalizeSource(GENERATOR, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    expect(find(module, "Yield")).toBeDefined();
  });

  it("evaluating one outside the resumable path yields a CODED refusal that names statement level, not a silent value and not a bare throw", async () => {
    const module = await normalizeSource(GENERATOR, { catalogRecords: NO_CATALOG_RECORDS_V1 });
    const yield0 = find(module, "Yield")!;

    // The `Yield` under test is produced by the real normalizer and then placed
    // in an ordinary expression statement — the node is genuine, only its
    // position is synthetic. Forging the node by hand would prove the arm
    // handles a shape the normalizer may not actually emit.
    const probe: NormNode = {
      ...module,
      children: [{ kind: "ExprStmt", atoms: [], children: [yield0], id: "" }],
    };

    let caught: unknown;
    try {
      new Interpreter().run(probe, { budgetKind: "handler" });
    } catch (err) {
      caught = err;
    }

    expect(caught, "evaluation must not succeed").toBeDefined();
    const e = caught as { code?: string; message?: string };
    expect(e.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    // The discriminating half. Deleting `case "Yield"` leaves the code intact
    // and reddens exactly here.
    // A relaxed generator body runs `yield` only at statement level, on the resumable path.
    expect(e.message).toMatch(/only at statement level in a generator body/);
    expect(e.message).not.toMatch(/not (yet )?(implemented|supported)/i);
  });
});

describe("fragment fails closed on the interpreted tier", () => {
  it("refuses a reached Fragment with a coded compiled-vehicle diagnostic", () => {
    const fragment = rawNode("Fragment");
    const root = rawNode("Module", [], [rawNode("ExprStmt", [], [fragment])]);

    let caught: unknown;
    try {
      runRoot(root);
    } catch (error) {
      caught = error;
    }

    expect(caught, "evaluation must not succeed").toBeDefined();
    expect(caught).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      nodeKind: "Fragment",
    });
    expect((caught as { message: string }).message).toMatch(/compiled Solid vehicle/);
    expect((caught as { message: string }).message).toMatch(/synchronous interpreter/);
  });

  it("refuses a Fragment nested under an Element before evaluating the tree", () => {
    const fragment = rawNode("Fragment", [], [rawNode("JsxText", ["should not run"])]);
    const element = rawNode(
      "Element",
      ["Stack"],
      [rawNode("AttrList"), rawNode("Missing"), rawNode("Missing"), fragment],
    );
    const root = rawNode("Module", [], [rawNode("ExprStmt", [], [element])]);

    expect(() => runRoot(root)).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID", nodeKind: "Fragment" }),
    );
  });

  it("refuses a Fragment used as a malformed statement instead of treating it as a no-op", () => {
    const root = rawNode("Module", [], [rawNode("Fragment")]);

    expect(() => runRoot(root)).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID", nodeKind: "Fragment" }),
    );
  });
});

describe("compiled-only function and iteration carriers fail closed", () => {
  const type = rawNode("TypeAnn", [], [rawNode("TypeKeyword", ["unknown"])]);
  const params = rawNode("ParamList");
  const body = rawNode("Block");
  const functionChildren = [params, type, body, rawNode("Missing")] as const;

  it.each([
    ["async arrow", rawNode("Arrow", ["async"], functionChildren)],
    ["generator function expression", rawNode("FunctionExpr", ["generator"], functionChildren)],
    [
      "async-generator function expression",
      rawNode("FunctionExpr", ["async-generator"], functionChildren),
    ],
    ["async function declaration", rawNode("FuncDecl", ["work", "async"], functionChildren)],
    [
      "generator function declaration",
      rawNode("FuncDecl", ["work", "generator"], functionChildren),
    ],
    [
      "async-generator function declaration",
      rawNode("FuncDecl", ["work", "async-generator"], functionChildren),
    ],
  ])("refuses %s before creating an interpreted closure", (_label, fn) => {
    const statement = fn.kind === "FuncDecl" ? fn : rawNode("ExprStmt", [], [fn]);
    const root = rawNode("Module", [], [statement]);
    expect(() => runRoot(root)).toThrowError(
      /KST_INTERPRETER_EVALUATION_INVALID: .*compiled module vehicle/,
    );
  });

  it("refuses for-await before evaluating its iterable", () => {
    let touched = false;
    const root = rawNode(
      "Module",
      [],
      [
        rawNode(
          "ForOf",
          ["const", "await"],
          [
            rawNode("Ident", ["value"]),
            rawNode("Call", [], [rawNode("Ident", ["iterable"]), rawNode("Missing")]),
            rawNode("Block"),
          ],
        ),
      ],
    );
    expect(() =>
      runRoot(root, {
        capabilities: {
          iterable: () => {
            touched = true;
            return [];
          },
        },
      }),
    ).toThrowError(/KST_INTERPRETER_EVALUATION_INVALID: for await runs only on the resumable path/);
    expect(touched).toBe(false);
  });

  it("still evaluates an ordinary named FunctionExpr with its self-binding", () => {
    const ident = (name: string) => rawNode("Ident", [name]);
    const num = (value: number) => rawNode("NumLit", [String(value)]);
    const recurse = rawNode(
      "FunctionExpr",
      ["ordinary", "fac"],
      [
        rawNode(
          "ParamList",
          [],
          [rawNode("Param", ["n"], [rawNode("Missing"), rawNode("Missing")])],
        ),
        type,
        rawNode(
          "Block",
          [],
          [
            rawNode(
              "Return",
              [],
              [
                rawNode(
                  "Cond",
                  [],
                  [
                    rawNode("Binary", ["<="], [ident("n"), num(1)]),
                    num(1),
                    rawNode(
                      "Binary",
                      ["*"],
                      [
                        ident("n"),
                        rawNode(
                          "Call",
                          [],
                          [
                            ident("fac"),
                            rawNode("Missing"),
                            rawNode("Binary", ["-"], [ident("n"), num(1)]),
                          ],
                        ),
                      ],
                    ),
                  ],
                ),
              ],
            ),
          ],
        ),
        rawNode("Missing"),
      ],
    );
    const root = rawNode(
      "Module",
      [],
      [
        rawNode("VarDecl", ["const"], [ident("f"), rawNode("Missing"), recurse]),
        rawNode("ExprStmt", [], [rawNode("Call", [], [ident("f"), rawNode("Missing"), num(5)])]),
      ],
    );
    expect(runRoot(root).value).toBe(120);
  });
});

describe("non-null assertions retain the ordinary interpreted boundary", () => {
  it.each([
    "base()?.value!.next",
    'base()?.["value"]!!.next',
    "base()?.()!.next",
    "base()?.value.next!",
    "base()?.value!",
    "base()!",
  ])("refuses %s before reading the base or short-circuiting", async (expression) => {
    const module = await normalizeSource(`function inspect(base) { return ${expression}; }`, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const returned = find(module, "Return")!;
    const root = rawNode("Module", [], [rawNode("ExprStmt", [], [returned.children[0]!])]);
    let calls = 0;
    expect(() =>
      runRoot(root, {
        capabilities: {
          base: () => {
            calls++;
            return null;
          },
        },
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }));
    expect(calls).toBe(0);
  });

  it("keeps unasserted optional chains executable with their usual short circuit", async () => {
    const module = await normalizeSource("function inspect(base) { return base()?.value.next; }", {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const returned = find(module, "Return")!;
    const root = rawNode("Module", [], [rawNode("ExprStmt", [], [returned.children[0]!])]);
    let calls = 0;
    expect(
      runRoot(root, {
        capabilities: {
          base: () => {
            calls++;
            return null;
          },
        },
      }).value,
    ).toBeUndefined();
    expect(calls).toBe(1);
  });

  it("Program evaluation erases assertions while preserving the chain and method receiver", async () => {
    const harness = await relaxedHarness(
      `
      export function member(value) { return value?.member!.next; }
      export function index(value) { return value?.["member"]!!.next; }
      export function call(value) { return value?.method!()!.next; }
      export function grouped(value) { return (value?.member)!.next; }
      export function standalone(value) { return value!; }
    `,
      {},
    );
    const receiver = {
      member: { next: 7 },
      method() {
        return this.member;
      },
    };
    for (const entry of ["member", "index", "call"]) {
      expect(harness.invoke(entry, null)).toBeUndefined();
      expect(harness.invoke(entry, receiver)).toBe(7);
    }
    expect(harness.invoke("standalone", receiver)).toBe(receiver);
    expect(harness.invoke("grouped", receiver)).toBe(7);
    expect(() => harness.invoke("grouped", null)).toThrow();
    harness.instance.dispose();
  });
});
