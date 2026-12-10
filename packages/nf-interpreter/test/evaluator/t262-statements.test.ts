/**
 * test262-derived subset — statements, control flow, functions, closures
 * in the covered syntax. Cases re-authored from
 * ECMAScript semantics areas covered by tc39/test262 (BSD-2-Clause); no
 * verbatim test262 source is vendored.
 */
import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import { expectCode, rawNode, runRoot, val } from "./helpers";
import { relaxedHarness } from "./relaxed-harness";

/** Runs `body` inside an interpreted try/catch and returns `name: message` of what it caught. */
async function caughtNative(body: string): Promise<unknown> {
  return val(`let r = "none"; try { ${body} } catch (e) { r = e.name + ": " + e.message; } r;`);
}

describe("declarations and scope", () => {
  test("const / let block scoping (test262: block-scope shadowing)", async () => {
    expect(
      await val(`
        const x = 1;
        let y = 0;
        if (true) { const x = 2; y = x; }
        x + y;
      `),
    ).toBe(3);
  });
  test("const reassignment throws a catchable native TypeError", async () => {
    expect(await caughtNative("const c = 1; c = 2;")).toBe(
      "TypeError: Assignment to constant variable.",
    );
    expect(await caughtNative("const c = 1; c += 1;")).toBe(
      "TypeError: Assignment to constant variable.",
    );
    expect(await caughtNative("function f() { const c = 1; c = 2; } f();")).toBe(
      "TypeError: Assignment to constant variable.",
    );
  });
  test("use before declaration throws a catchable native ReferenceError (TDZ)", async () => {
    expect(await caughtNative("const a = b + 1; const b = 2;")).toBe(
      "ReferenceError: Cannot access 'b' before initialization",
    );
    expect(
      await caughtNative("function f() { const a = b + 1; const b = 2; return a; } f();"),
    ).toBe("ReferenceError: Cannot access 'b' before initialization");
  });
  test("parameters bind left to right, each in its TDZ until bound, as natively", async () => {
    const cases = [
      "const f = (a = b, b = 1) => a; r = f();",
      "const f = (a = 1, b = a + 1) => b; r = f();",
      "const ns = 5; const f = (a = ns, ns = 1) => a; r = f();",
      "const f = (a = ns, ns = 1) => a; r = f(7);",
      "const f = (g = () => b, b = 2) => g(); r = f();",
      "const f = ({ x } = { x: y }, y = 1) => x; r = f();",
      "const f = (a = 1, [b] = [a]) => b; r = f();",
      "const f = (a, ...rest) => rest.length + a; r = f(1, 2, 3);",
      "const f = (a = rest, ...rest) => a; r = f();",
    ];
    for (const body of cases) {
      const native = new Function(
        `let r = "none"; try { ${body} } catch (e) { r = e.name + ": " + e.message; } return r;`,
      )() as unknown;
      expect(await caughtNative(body)).toBe(native);
    }
  });
  test("unbound identifier", async () => {
    await expectCode("nowhere + 1;", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME");
  });
  test("an isolated wrapper cannot catch its legacy KST_UNBOUND_IDENTIFIER_AT_RUNTIME unresolved-name abort", async () => {
    await expectCode(
      'let result = "none"; try { result = nowhere; } catch (error) { result = "caught"; } result;',
      "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
    );
  });
});

describe("if / else", () => {
  test("branch selection incl. else-if chains", async () => {
    const pick = (n: number) => `
      const n = ${n};
      let r = "";
      if (n < 0) { r = "neg"; } else if (n === 0) { r = "zero"; } else { r = "pos"; }
      r;
    `;
    expect(await val(pick(-3))).toBe("neg");
    expect(await val(pick(0))).toBe("zero");
    expect(await val(pick(9))).toBe("pos");
  });
  test("truthiness of the test expression", async () => {
    expect(await val('let r = "n"; if ("") { r = "y"; } r;')).toBe("n");
    expect(await val('let r = "n"; if ([]) { r = "y"; } r;')).toBe("y");
  });
});

describe("while (test262: iteration statement semantics)", () => {
  test("loop with mutation", async () => {
    expect(await val("let i = 0; let s = 0; while (i < 5) { i += 1; s += i; } s;")).toBe(15);
  });
  test("body skipped when test initially false", async () => {
    expect(await val("let r = 1; while (false) { r = 2; } r;")).toBe(1);
  });
  test("break exits innermost loop only", async () => {
    expect(
      await val(`
        let hits = 0;
        let i = 0;
        while (i < 3) {
          i += 1;
          let j = 0;
          while (true) {
            j += 1;
            if (j === 2) { break; }
          }
          hits += j;
        }
        hits;
      `),
    ).toBe(6);
  });
  test("continue skips to next iteration", async () => {
    expect(
      await val(`
        let i = 0; let s = 0;
        while (i < 6) { i += 1; if (i % 2 === 0) { continue; } s += i; }
        s;
      `),
    ).toBe(9); // 1 + 3 + 5
  });
});

describe("for…of (test262: for-of over arrays and strings)", () => {
  test("array iteration in order", async () => {
    expect(await val("let s = 0; for (const x of [1, 2, 3, 4]) { s = s * 10 + x; } s;")).toBe(1234);
  });
  test("string iteration is by code point, not code unit", async () => {
    expect(await val('let n = 0; for (const ch of "a\u{1F600}b") { n += 1; } n;')).toBe(3);
  });
  test("break / continue inside for…of", async () => {
    expect(
      await val(`
        let s = 0;
        for (const x of [1, 2, 3, 4, 5]) {
          if (x === 2) { continue; }
          if (x === 5) { break; }
          s += x;
        }
        s;
      `),
    ).toBe(8); // 1 + 3 + 4
  });
  test("let binding is fresh per iteration (test262: let-per-iteration capture)", async () => {
    expect(
      await val(`
        const fs = [];
        for (const x of [1, 2, 3]) { fs.push(() => x); }
        fs.map((f: () => number) => f()).join(",");
      `),
    ).toBe("1,2,3");
  });
  test("non-iterable operand is a stable-coded type error", async () => {
    const err = await expectCode("for (const x of 42) { }", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("ForOf");
  });
  test("non-iterable operand is a catchable TypeError", async () => {
    expect(await caughtNative("for (const x of 42) { }")).toMatch(/^TypeError: /);
  });
});

describe("for (test262: conventional for statement)", () => {
  test("init runs once, then test / body / update in order", async () => {
    expect(
      await val(`
        const log: string[] = [];
        const step = (label: string, value: boolean) => { log.push(label); return value; };
        let n = 0;
        for (step("init", true); step("test", n < 2); step("update", true)) {
          log.push("body");
          n += 1;
        }
        log.join(",");
      `),
    ).toBe("init,test,body,update,test,body,update,test");
  });
  test("continue runs the update; break skips it", async () => {
    expect(
      await val(`
        let s = 0;
        let last = -1;
        for (let i = 0; i < 10; i = i + 1) {
          last = i;
          if (i % 2 === 0) { continue; }
          if (i === 7) { break; }
          s += i;
        }
        [s, last].join(",");
      `),
    ).toBe("9,7"); // 1 + 3 + 5
  });
  test("let binding is fresh per iteration and copied before the update", async () => {
    expect(
      await val(`
        const fs = [];
        for (let i = 0; i < 3; i++) { fs.push(() => i); }
        fs.map((f: () => number) => f()).join(",");
      `),
    ).toBe("0,1,2");
    // A body write to the binding carries into the next iteration's copy.
    expect(
      await val(`
        const fs = [];
        for (let i = 0; i < 6; i++) { i += 1; fs.push(() => i); }
        fs.map((f: () => number) => f()).join(",");
      `),
    ).toBe("1,3,5");
  });
  test("the init binding is scoped to the loop; an expression init writes the outer binding", async () => {
    expect(await val("const i = 9; for (let i = 0; i < 2; i++) { } i;")).toBe(9);
    expect(await val("let i = 9; for (i = 0; i < 2; i++) { } i;")).toBe(2);
  });
  test("an absent test loops until break; return exits the enclosing function", async () => {
    expect(await val("let n = 0; for (;;) { n += 1; if (n === 4) { break; } } n;")).toBe(4);
    expect(
      await val(`
        function find(xs: number[]) { for (let i = 0; i < xs.length; i++) { if (xs[i] > 2) { return i; } } return -1; }
        find([1, 2, 3, 4]);
      `),
    ).toBe(2);
  });
  test("a const init is admitted and cannot be updated", async () => {
    expect(await val("let s = 0; for (const k = 3; s < k;) { s += 1; } s;")).toBe(3);
    expect(await caughtNative("for (const k = 0; k < 1; k++) { }")).toBe(
      "TypeError: Assignment to constant variable.",
    );
  });
});

describe("switch (test262: case selection and fallthrough)", () => {
  const ident = (name: string) => rawNode("Ident", [name]);
  const str = (value: string) => rawNode("StrLit", [value]);
  const num = (value: number) => rawNode("NumLit", [String(value)]);
  const call = (name: string, args: readonly ReturnType<typeof rawNode>[] = []) =>
    rawNode("Call", [], [ident(name), rawNode("Missing"), ...args]);
  const append = (value: string) =>
    rawNode("ExprStmt", [], [rawNode("Assign", ["+="], [ident("out"), str(value)])]);
  const clause = (
    test: ReturnType<typeof rawNode>,
    statements: readonly ReturnType<typeof rawNode>[],
  ) => rawNode("Case", [], [test, ...statements]);
  const fallback = (statements: readonly ReturnType<typeof rawNode>[]) =>
    rawNode("Default", [], statements);

  test("evaluates the discriminant once, searches past default, then falls through to break", () => {
    let discriminants = 0;
    const probes: number[] = [];
    const root = rawNode(
      "Module",
      [],
      [
        rawNode("VarDecl", ["let"], [ident("out"), rawNode("Missing"), str("")]),
        rawNode(
          "SwitchStmt",
          [],
          [
            call("pick"),
            clause(call("probe", [num(1)]), [append("a")]),
            fallback([append("d")]),
            clause(call("probe", [num(2)]), [append("b")]),
            clause(num(3), [append("c"), rawNode("Break")]),
            clause(num(4), [append("x")]),
          ],
        ),
        rawNode("ExprStmt", [], [ident("out")]),
      ],
    );

    const result = runRoot(root, {
      capabilities: {
        pick: () => {
          discriminants += 1;
          return 2;
        },
        probe: (value: number) => {
          probes.push(value);
          return value;
        },
      },
    });
    expect(result.value).toBe("bc");
    expect(discriminants).toBe(1);
    expect(probes).toEqual([1, 2]);
  });

  test("uses strict case equality and enters default only after case search fails", () => {
    const root = rawNode(
      "Module",
      [],
      [
        rawNode("VarDecl", ["let"], [ident("out"), rawNode("Missing"), str("")]),
        rawNode(
          "SwitchStmt",
          [],
          [
            num(1),
            clause(str("1"), [append("wrong"), rawNode("Break")]),
            fallback([append("d")]),
            clause(num(2), [append("f"), rawNode("Break")]),
          ],
        ),
        rawNode("ExprStmt", [], [ident("out")]),
      ],
    );
    expect(runRoot(root).value).toBe("df");
  });

  test("later clause lexicals shadow outer names in earlier tests and bodies", async () => {
    expect(
      await caughtNative(`
        let shadowed = 0;
        switch (1) {
          case shadowed: break;
          case 1: let shadowed = 2; break;
        }
      `),
    ).toBe("ReferenceError: Cannot access 'shadowed' before initialization");
    expect(
      await caughtNative(`
        let value = "outer";
        switch (0) {
          case 0: value; break;
          case 1: const value = "inner"; break;
        }
      `),
    ).toBe("ReferenceError: Cannot access 'value' before initialization");
    expect(
      await caughtNative(`
        let item = "outer";
        switch (0) {
          case 0: item; break;
          case 1: const [item] = ["inner"]; break;
        }
      `),
    ).toBe("ReferenceError: Cannot access 'item' before initialization");
    expect(
      await caughtNative(`
        let rest = "outer";
        switch (0) {
          case 0: rest; break;
          case 1: const { ...rest } = ({ kept: true }); break;
        }
      `),
    ).toBe("ReferenceError: Cannot access 'rest' before initialization");

    const retainedDeclaration = rawNode(
      "Module",
      [],
      [
        rawNode("VarDecl", ["let"], [ident("state"), rawNode("Missing"), str("outer")]),
        rawNode(
          "SwitchStmt",
          [],
          [
            num(0),
            clause(num(0), [rawNode("ExprStmt", [], [ident("state")]), rawNode("Break")]),
            clause(num(1), [
              rawNode("VarDecl", ["const"], [ident("state"), rawNode("Missing"), num(1)]),
              rawNode("Break"),
            ]),
          ],
        ),
      ],
    );
    let thrown: unknown;
    try {
      runRoot(retainedDeclaration);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    expect(String((thrown as Error).message)).toMatch(
      /ReferenceError: Cannot access 'state' before initialization/,
    );
  });

  test("hoists clause functions without running unreachable lexical initializers", async () => {
    expect(
      await val(`
        let hits = 0;
        let result = 0;
        switch (0) {
          case 0:
            result = later();
            break;
          case 1:
            const skipped = (hits += 1);
            function later() { return 7; }
            break;
        }
        [result, hits];
      `),
    ).toEqual([7, 0]);
  });

  test("evaluates the discriminant before CaseBlock function instantiation refuses", () => {
    let discriminantCalls = 0;
    const compiledOnly = rawNode(
      "FuncDecl",
      ["later", "async"],
      [rawNode("ParamList"), rawNode("Missing"), rawNode("Block")],
    );
    const root = rawNode(
      "Module",
      [],
      [rawNode("SwitchStmt", [], [call("pick"), clause(num(0), [compiledOnly])])],
    );

    expect(() =>
      runRoot(root, {
        capabilities: {
          pick: () => {
            discriminantCalls += 1;
            return 0;
          },
        },
      }),
    ).toThrowError(expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }));
    expect(discriminantCalls).toBe(1);
  });

  test("initializes a reached declaration without an initializer to undefined", async () => {
    expect(await val("switch (1) { case 1: let x; x; }")).toBeUndefined();
    expect(
      await val(`
        let result = 0;
        switch (1) {
          case 1:
            let [value = 3] = [];
            result = value;
            break;
        }
        result;
      `),
    ).toBe(3);
  });
});

describe("array destructuring", () => {
  test("const [a, b] = xs binds both names", async () => {
    expect(await val("const [a, b] = [1, 2]; a + b;")).toBe(3);
  });

  test("a hole skips the corresponding element", async () => {
    expect(await val("const [a, , c] = [1, 2, 3]; a + c;")).toBe(4);
  });

  test("a shorter array leaves trailing names undefined, matching JS", async () => {
    expect(await val("const [a, b] = [1]; typeof b;")).toBe("undefined");
  });

  test("binding a non-array is KST_INTERPRETED_FORM_UNSUPPORTED with the ForOf iterable wording", async () => {
    const err = (await expectCode("const [a] = 42;", "KST_INTERPRETED_FORM_UNSUPPORTED")) as {
      message?: string;
    };
    expect(err.message).toMatch(/number is not iterable/);
    const obj = (await expectCode(
      "const [a] = ({ x: 1 });",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as { message?: string };
    expect(obj.message).toMatch(/object is not iterable/);
    expect(isInterpError(err) && err.nodeKind).toBe("VarDecl");
    expect(await caughtNative("const [a] = 42;")).toBe("TypeError: 42 is not iterable");
  });

  test("let [a] = xs declares mutably; const [a] = xs does not", async () => {
    expect(await val("let [a] = [1]; a = 2; a;")).toBe(2);
    expect(await caughtNative("const [a] = [1]; a = 2;")).toBe(
      "TypeError: Assignment to constant variable.",
    );
  });

  test("for (const [k, v] of pairs) binds each iteration", async () => {
    expect(await val("let s = 0; for (const [k, v] of [[1, 2], [3, 4]]) { s += k + v; } s;")).toBe(
      10,
    );
  });

  test('const [title] = ["Hello"] is visible to a className={title} attr (Ident child still KST_INTERPRETER_EVALUATION_INVALID)', async () => {
    const result = await val(
      'const [title] = ["Hello"]; const root = <div className={title} />; root;',
    );
    expect(result).toMatchObject({
      $element: "div",
      attrs: { class: "Hello" },
    });
    const child = (await expectCode(
      'const [title] = ["Hello"]; const root = <div>{title}</div>; root;',
      "KST_INTERPRETER_EVALUATION_INVALID",
    )) as { message?: string };
    expect(child.message).toMatch(/unexpected Element child kind Ident/);
  });
});

describe("object destructuring, defaults, rest", () => {
  test("const { title } = props binds the own property", async () => {
    expect(await val('const { title } = ({ title: "hi" }); title;')).toBe("hi");
  });

  test("const { title: t } = props renames", async () => {
    expect(await val('const { title: t } = ({ title: "hi" }); t;')).toBe("hi");
  });

  test("default fires only on undefined, not on null or 0", async () => {
    expect(await val("const { a = 1 } = ({}); a;")).toBe(1);
    expect(await val("const { a = 1 } = ({ a: undefined }); a;")).toBe(1);
    expect(await val("const { a = 1 } = ({ a: null }); a;")).toBe(null);
    expect(await val("const { a = 1 } = ({ a: 0 }); a;")).toBe(0);
  });

  test("const { a, ...rest } copies own enumerable leftover keys only", async () => {
    expect(
      await val(
        "const { a, ...rest } = ({ a: 1, b: 2, c: 3 }); rest.b + rest.c + (typeof rest.a);",
      ),
    ).toBe("5undefined");
  });

  test("nested { a: { b } } and { a: [x, y] } evaluate", async () => {
    expect(await val("const { a: { b } } = ({ a: { b: 7 } }); b;")).toBe(7);
    expect(await val("const { a: [x, y] } = ({ a: [3, 4] }); x + y;")).toBe(7);
  });

  test("function f({ a, b }) / f(a = 1) / f(...xs) / const [a = 1] = xs", async () => {
    expect(await val("function f({ a, b }) { return a + b; } f({ a: 2, b: 3 });")).toBe(5);
    expect(await val("function f(a = 1) { return a; } f();")).toBe(1);
    expect(await val("function f(a = 1) { return a; } f(0);")).toBe(0);
    expect(await val("function f(a = 1) { return a; } f(undefined);")).toBe(1);
    expect(await val("function f(...xs) { return xs[0] + xs[1]; } f(2, 5);")).toBe(7);
    expect(await val("const [a = 1] = []; a;")).toBe(1);
    expect(await val("const [a = 1] = [0]; a;")).toBe(0);
  });

  test("destructuring null or undefined is KST_INTERPRETED_FORM_UNSUPPORTED, not a host throw", async () => {
    const n = (await expectCode("const { a } = null;", "KST_INTERPRETED_FORM_UNSUPPORTED")) as {
      message?: string;
    };
    expect(n.message).toMatch(/cannot destructure null/);
    const u = (await expectCode(
      "const { a } = undefined;",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as { message?: string };
    expect(u.message).toMatch(/cannot destructure undefined/);
    expect(isInterpError(n) && n.nodeKind).toBe("VarDecl");
    expect(await caughtNative("const { a } = null;")).toMatch(/^TypeError: /);
    expect(await caughtNative("const { a } = undefined;")).toMatch(/^TypeError: /);
  });

  test("const rest does not mutate the source", async () => {
    expect(
      await val("const o = ({ a: 1, b: 2 }); const { a, ...rest } = o; rest.b = 9; o.b;"),
    ).toBe(2);
  });

  test("object rest of a closure is empty — functions expose nothing", async () => {
    expect(await val("function f() { return 1; } const { ...r } = f; Object.keys(r).length;")).toBe(
      0,
    );
  });

  test("object rest of a method ref is empty — functions expose nothing", async () => {
    expect(await val("const xs = [1]; const { ...r } = xs.push; Object.keys(r).length;")).toBe(0);
  });

  test("object rest of a host function is empty — functions expose nothing", async () => {
    expect(await val("const { ...r } = Math.max; Object.keys(r).length;")).toBe(0);
  });

  test("Object.keys/values/entries of a closure expose nothing — live handle does not escape", async () => {
    expect(await val("function f() { return 1; } Object.keys(f).length;")).toBe(0);
    expect(await val("function f() { return 1; } Object.values(f).length;")).toBe(0);
    expect(await val("function f() { return 1; } Object.entries(f).length;")).toBe(0);
    expect(await val("function f() { return 1; } typeof Object.assign({}, f).body;")).toBe(
      "undefined",
    );
    const leaked = await val(
      "function f() { return 1; } const stolen = Object.values(f)[0]; stolen;",
    );
    expect(leaked).toBeUndefined();
  });

  test("Object.values/assign of a method ref do not yield a live receiver", async () => {
    expect(
      await val(
        "const xs = [1]; const stolen = Object.values(xs.push)[0]; if (stolen) stolen.push(9); xs.length;",
      ),
    ).toBe(1);
    expect(
      await val(
        "const xs = [1]; const copy = Object.assign({}, xs.push); if (copy.receiver) copy.receiver.push(9); xs.length;",
      ),
    ).toBe(1);
  });

  test("JSON.stringify of a closure does not serialize interpreter internals", async () => {
    const text = await val("function f() { return 1; } JSON.stringify([f, { f }]);");
    expect(text).toBe("[null,{}]");
    expect(String(text)).not.toMatch(/params|body|Block/);
  });

  test("stdlib walks of a rebuilt wrapper class do not hand back the host live array", async () => {
    class Wrap {
      live: number[];
      constructor(live: number[]) {
        this.live = live;
      }
    }
    const live = [1];
    const wrap = new Wrap(live);
    // Before the boundary rebuilt inputs, a host class instance was not isOwnEnumerableRecord (custom
    // proto), so Object.keys/values/assign/JSON.stringify/rest saw nothing.
    // That "wrapper is invisible" property is gone — no product callClosure
    // site depended on it (rows, RPC args, plan args, key-selector items).
    // Strict inbound rebuilding copies own data onto a fresh `{}`, dropping `Wrap.prototype`,
    // so the instance becomes a record. The pin is no live host handle, not
    // empty keys.
    const stolen = await val("Object.values(w)[0];", { inputs: { w: wrap } });
    expect(stolen).not.toBe(live);
    expect(Array.isArray(stolen)).toBe(true);
    await expectCode("Object.values(w)[0].push(9);", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { w: wrap },
    });
    expect(live).toEqual([1]);
    expect(Object.getPrototypeOf(Wrap.prototype)).toBe(Object.prototype);
  });
});

describe("functions and closures", () => {
  test("function declaration, parameters, return", async () => {
    expect(await val("function add(a: number, b: number) { return a + b; } add(2, 3);")).toBe(5);
  });
  test("missing arguments arrive as undefined; extras ignored", async () => {
    expect(await val("function f(a: number, b: number) { return typeof b; } f(1);")).toBe(
      "undefined",
    );
    expect(await val("function f(a: number) { return a; } f(1, 99, 100);")).toBe(1);
  });
  test("return with no value yields undefined; fallthrough yields undefined", async () => {
    expect(await val("function f() { return; } typeof f();")).toBe("undefined");
    expect(await val("function f() { const x = 1; } typeof f();")).toBe("undefined");
  });
  test("function declarations hoist within their scope (test262: fn-decl hoisting)", async () => {
    expect(await val("const r = seven(); function seven() { return 7; } r;")).toBe(7);
  });
  test("a module-scope arrow const keeps its TDZ; a function declaration hoists", async () => {
    expect(await caughtNative("const r = seven(); const seven = () => 7;")).toBe(
      "ReferenceError: Cannot access 'seven' before initialization",
    );
    expect(await val("const r = seven(); function seven() { return 7; } r;")).toBe(7);
  });
  test("mutual recursion", async () => {
    expect(
      await val(`
        function isEven(n: number): boolean { return n === 0 ? true : isOdd(n - 1); }
        function isOdd(n: number): boolean { return n === 0 ? false : isEven(n - 1); }
        isEven(10) && isOdd(7);
      `),
    ).toBe(true);
  });
  test("recursion (factorial)", async () => {
    expect(
      await val("function fac(n: number): number { return n <= 1 ? 1 : n * fac(n - 1); } fac(6);"),
    ).toBe(720);
  });
  test("closures capture bindings, not values (counter; test262: closure state)", async () => {
    expect(
      await val(`
        const mk = () => { let n = 0; return () => { n += 1; return n; }; };
        const c1 = mk(); const c2 = mk();
        c1(); c1(); c2();
        c1() * 10 + c2();
      `),
    ).toBe(32);
  });
  test("arrow expression body vs block body", async () => {
    expect(await val("const f = (x: number) => x * 2; f(4);")).toBe(8);
    expect(await val("const f = (x: number) => { return x * 3; }; f(4);")).toBe(12);
  });
  test("higher-order: functions as values", async () => {
    expect(
      await val(`
        const twice = (f: (x: number) => number) => (x: number) => f(f(x));
        const inc = (x: number) => x + 1;
        twice(inc)(5);
      `),
    ).toBe(7);
  });
  test("calling a non-function is a catchable TypeError; uncaught, KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    await expectCode("const x = 3; x(1);", "KST_INTERPRETED_FORM_UNSUPPORTED");
    await expectCode("const o = { a: 1 }; o.missing();", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(
      await val(
        "const x = 3; let seen; try { x(1); } catch (e) { seen = [e.name, e.message]; } seen;",
      ),
    ).toEqual(["TypeError", "x is not a function"]);
    expect(
      await val(
        "const o = { a: 1 }; let seen; try { o.missing(); } catch (e) { seen = [e.name, e.message]; } seen;",
      ),
    ).toEqual(["TypeError", "o.missing is not a function"]);
  });
  test("call depth is bounded deterministically", async () => {
    await expectCode("function f(): number { return f(); } f();", "KST_EVALUATION_DEPTH_EXCEEDED", {
      budget: 250_000,
    });
  });
});

describe("stdlib member calls (deterministic subset)", () => {
  test("array methods", async () => {
    expect(await val("[3, 1, 2].slice(1).join('-')")).toBe("1-2");
    expect(await val("[1, 2, 3].includes(2)")).toBe(true);
    expect(await val("[1, 2, 3].indexOf(3)")).toBe(2);
    expect(await val("[[1], [2, 3]].flat().length")).toBe(3);
    expect(await val("[1, 2].concat([3]).length")).toBe(3);
    expect(await val("const xs = [1, 2]; const n = xs.push(3, 4); [n, xs]")).toEqual([
      4,
      [1, 2, 3, 4],
    ]);
    expect(await val("const xs = [1, 2, 3]; const v = xs.pop(); [v, xs]")).toEqual([3, [1, 2]]);
    expect(await val("const xs = [1, 2, 3]; const v = xs.shift(); [v, xs]")).toEqual([1, [2, 3]]);
    expect(await val("const xs = [2, 3]; const n = xs.unshift(0, 1); [n, xs]")).toEqual([
      4,
      [0, 1, 2, 3],
    ]);
    expect(await val("const xs = [1, 2, 3, 4]; xs.fill(0, -2); xs")).toEqual([1, 2, 0, 0]);
    expect(await val("const xs = [1, 2, 3]; xs.reverse(); xs")).toEqual([3, 2, 1]);
    expect(await val("[1, 2, 3].at(-1)")).toBe(3);
    expect(await val("[1, 2, 3].lastIndexOf(2)")).toBe(1);
  });
  test("owned array methods match ECMA-262 awkward cases on ordinary arrays", async () => {
    // Negative indices: at does not clamp (OOB is undefined); fill/includes/
    // indexOf/lastIndexOf treat a negative fromIndex as len+n, floored at 0.
    expect(await val("[1, 2, 3].at(-1)")).toBe(3);
    expect(await val("[1, 2, 3].at(-4)")).toBe(undefined);
    expect(await val("[1, 2, 3].at(3)")).toBe(undefined);
    expect(await val("const xs = [1, 2, 3, 4]; xs.fill(9, -3, -1); xs")).toEqual([1, 9, 9, 4]);
    expect(await val("[1, 2, 3].includes(1, -2)")).toBe(false);
    expect(await val("[1, 2, 3].includes(2, -2)")).toBe(true);
    expect(await val("[1, 2, 3].indexOf(1, -2)")).toBe(-1);
    expect(await val("[1, 2, 3].indexOf(3, -1)")).toBe(2);
    expect(await val("[1, 2, 3].lastIndexOf(2, -2)")).toBe(1);
    expect(await val("[1, 2, 3].lastIndexOf(2, -3)")).toBe(-1);
    // includes uses SameValueZero (finds NaN); indexOf/lastIndexOf use ===.
    expect(await val("[NaN].includes(NaN)")).toBe(true);
    expect(await val("[NaN].indexOf(NaN)")).toBe(-1);
    expect(await val("[NaN].lastIndexOf(NaN)")).toBe(-1);
    expect(await val("[0].includes(-0)")).toBe(true);
    // join: null/undefined (and holes) become ""; omitted sep is comma;
    // join(null) ToStrings the separator. Existing asHostScalar refuse on
    // objects is pinned in quarantine-firewall ("array join").
    expect(await val("[1, null, 2].join('-')")).toBe("1--2");
    expect(await val("[1, undefined, 2].join('-')")).toBe("1--2");
    expect(await val("[1, null, undefined, 2].join('-')")).toBe("1---2");
    expect(await val("[1, 2].join()")).toBe("1,2");
    expect(await val("[1, 2].join(null)")).toBe("1null2");
    // oxlint-disable-next-line eslint/no-sparse-arrays -- the hole is the case under test
    const holed = [1, , 3];
    expect(await val("xs.join(',')", { inputs: { xs: holed } })).toBe("1,,3");
    expect(await val("xs.includes(undefined)", { inputs: { xs: holed } })).toBe(true);
    // indexOf/lastIndexOf HasProperty then ===; a hole is not a match.
    // includes Get+SameValueZero, so a hole is a match. Own undefined still matches.
    expect(await val("xs.indexOf(undefined)", { inputs: { xs: holed } })).toBe(-1);
    expect(await val("xs.lastIndexOf(undefined)", { inputs: { xs: holed } })).toBe(-1);
    expect(await val("[1, undefined, 3].indexOf(undefined)")).toBe(1);
    expect(await val("[1, undefined, 3].lastIndexOf(undefined)")).toBe(1);
    // reverse preserves holes (HasProperty, not Get-and-write undefined).
    // Local allocation — a host give() result is rebuilt+frozen.
    // Host-array holes after rebuild: frozen-inputs "rebuildIn of a host
    // array preserves holes". `delete` is not in the dialect; build the
    // hole by index write.
    expect(
      await val(
        "const xs: unknown[] = []; xs[0] = 1; xs[2] = 3; xs.reverse(); [xs[0], Object.hasOwn(xs, '1'), xs[2], xs.length]",
      ),
    ).toEqual([3, false, 1, 3]);
    expect(await val("const xs: unknown[] = []; xs.pop()")).toBe(undefined);
    expect(await val("const xs: unknown[] = []; xs.shift()")).toBe(undefined);
  });
  test("higher-order array methods drive interpreted closures", async () => {
    expect(await val("[1, 2, 3].map((x: number) => x * 2).join(',')")).toBe("2,4,6");
    expect(await val("[1, 2, 3, 4].filter((x: number) => x % 2 === 0).length")).toBe(2);
    expect(await val("[1, 2, 3].reduce((a: number, b: number) => a + b, 10)")).toBe(16);
    expect(await val("[5, 1, 4].sort((a: number, b: number) => a - b).join(',')")).toBe("1,4,5");
    expect(await val("[1, 2, 3].find((x: number) => x > 1)")).toBe(2);
    expect(await val("[1, 2].some((x: number) => x === 2)")).toBe(true);
    expect(await val("[1, 2].every((x: number) => x > 0)")).toBe(true);
  });
  test("string methods", async () => {
    expect(await val('"Hello".toUpperCase()')).toBe("HELLO");
    expect(await val('" pad ".trim()')).toBe("pad");
    expect(await val('"a,b,c".split(",").length')).toBe(3);
    expect(await val('"abcdef".slice(2, 4)')).toBe("cd");
    expect(await val('"ab".repeat(3)')).toBe("ababab");
    expect(await val('"abc".startsWith("ab")')).toBe(true);
  });
  test("Math / Number / JSON / Object statics", async () => {
    expect(await val("Math.max(1, 9, 4)")).toBe(9);
    expect(await val("Math.floor(3.9)")).toBe(3);
    expect(await val("Number.isInteger(4)")).toBe(true);
    expect(await val("JSON.stringify({ a: [1, 2] })")).toBe('{"a":[1,2]}');
    expect(await val('JSON.parse("[1,2,3]").length')).toBe(3);
    expect(await val('Object.keys({ a: 1, b: 2 }).join(",")')).toBe("a,b");
    expect(await val("Array.isArray([])")).toBe(true);
  });
});

/** Relaxed mode: `run()` of `source` on the interpreter equals the same source run natively. */
async function sameAsNative(source: string): Promise<void> {
  const harness = await relaxedHarness(`${source}\nexport { run };`, {});
  const native = new Function(`${source}; return run();`)() as unknown;
  expect(harness.invoke("run")).toEqual(native);
}

describe("generator statements (relaxed; test262: generator function bodies)", () => {
  test("a declaration hoists; return ends iteration and carries a value", async () => {
    await sameAsNative(`
      function run() {
        const it = early();
        return [it.next(), it.next(), it.next(), it.next()];
      }
      function* early() { yield 1; return 2; yield 3; }
    `);
  });
  test("continue and break inside loops of a generator body", async () => {
    await sameAsNative(`
      function* odds(n) {
        for (let i = 0; ; i++) {
          if (i >= n) break;
          if (i % 2 === 0) continue;
          yield i;
        }
      }
      function run() { return [...odds(7)]; }
    `);
  });
  test("a for…of that breaks out of a generator runs its finally once", async () => {
    await sameAsNative(`
      function* g(log) { try { yield 1; yield 2; } finally { log.push("closed"); } }
      function run() {
        const log = [];
        for (const v of g(log)) { log.push(v); break; }
        const [first] = g(log);
        log.push(first);
        return log;
      }
    `);
  });
});
