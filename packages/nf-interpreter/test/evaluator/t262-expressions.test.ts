/**
 * test262-derived subset — expressions in the covered syntax.
 * Re-authored for the Karst NF slice; no verbatim test262 source.
 * Uncovered syntax fails normalization upstream with KST_UNSUPPORTED_SOURCE_FORM.
 */
import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import { caughtName, expectCode, expectUncatchable, rawNode, runRoot, val } from "./helpers";
import { relaxedHarness } from "./relaxed-harness";

describe("literals", () => {
  test("numeric literals — spellings collapse in NF, values agree", async () => {
    expect(await val("1e3")).toBe(1000);
    expect(await val("0x10")).toBe(16);
    expect(await val("0.1 + 0.2")).toBe(0.30000000000000004);
  });
  test("string literals — cooked escapes", async () => {
    expect(await val(String.raw`"a\nb"`)).toBe("a\nb");
    expect(await val(`'\\u{1F600}'`)).toBe("\u{1F600}");
  });
  test("boolean / null", async () => {
    expect(await val("true")).toBe(true);
    expect(await val("false")).toBe(false);
    expect(await val("null")).toBe(null);
  });
});

describe("unary operators", () => {
  test("negation and plus coercion", async () => {
    expect(await val("-5")).toBe(-5);
    expect(await val('+"3"')).toBe(3);
    expect(await val('+"x"')).toBeNaN();
    expect(await val("-0")).toBe(-0);
  });
  test("logical not", async () => {
    expect(await val("!0")).toBe(true);
    expect(await val('!""')).toBe(true);
    expect(await val("!{}")).toBe(false);
  });
  test("typeof", async () => {
    expect(await val("typeof 1")).toBe("number");
    expect(await val('typeof "s"')).toBe("string");
    expect(await val("typeof true")).toBe("boolean");
    expect(await val("typeof null")).toBe("object");
    expect(await val("typeof undefined")).toBe("undefined");
    expect(await val("typeof {}")).toBe("object");
    expect(await val("typeof ((x: number) => x)")).toBe("function");
  });
  test("typeof unresolvable reference does not throw (test262: typeof-undefined-ref)", async () => {
    expect(await val("typeof notDeclaredAnywhere")).toBe("undefined");
  });
  test("void", async () => {
    expect(await val("void 0")).toBe(undefined);
    expect(await val("void 'x'")).toBe(undefined);
  });
});

describe("binary operators", () => {
  test("arithmetic, precedence via NF structure", async () => {
    expect(await val("2 + 3 * 4")).toBe(14);
    expect(await val("(2 + 3) * 4")).toBe(20);
    expect(await val("7 % 3")).toBe(1);
    expect(await val("-7 % 3")).toBe(-1);
    expect(await val("2 ** 3 ** 2")).toBe(512);
    expect(await val("(2 ** 3) ** 2")).toBe(64);
    expect(await val("(-2) ** 3")).toBe(-8);
    expect(await val("let x = 3; x **= 2; x;")).toBe(9);
    expect(await val("1 / 0")).toBe(Infinity);
    expect(await val("0 / 0")).toBeNaN();
  });
  test("string concatenation and coercion (test262: addition ToPrimitive)", async () => {
    expect(await val('"a" + "b"')).toBe("ab");
    expect(await val('"n=" + 1')).toBe("n=1");
    expect(await val("1 + null")).toBe(1);
    expect(await val('"" + null')).toBe("null");
    expect(await val('"" + undefined')).toBe("undefined");
  });
  test("relational", async () => {
    expect(await val("1 < 2")).toBe(true);
    expect(await val('"a" < "b"')).toBe(true);
    expect(await val("NaN < NaN")).toBe(false);
    expect(await val("NaN >= NaN")).toBe(false);
  });
  test("equality — strict vs loose (test262: equals / strict-equals)", async () => {
    expect(await val("1 === 1")).toBe(true);
    expect(await val('1 == "1"')).toBe(true);
    expect(await val('const s: unknown = "1"; 1 === s')).toBe(false);
    expect(await val("null == undefined")).toBe(true);
    expect(await val("const u: unknown = undefined; null === u")).toBe(false);
    expect(await val("NaN === NaN")).toBe(false);
    expect(await val("0 === -0")).toBe(true);
  });
  test("in — own properties (Karst own-only member model)", async () => {
    expect(await val('"a" in { a: 1 }')).toBe(true);
    expect(await val('"b" in { a: 1 }')).toBe(false);
    expect(await val("0 in [9]")).toBe(true);
  });
});

describe("logical operators — short circuit (test262: logical-and/or, coalesce)", () => {
  test("&& and || value semantics", async () => {
    expect(await val("1 && 2")).toBe(2);
    expect(await val("0 && 2")).toBe(0);
    expect(await val("0 || 3")).toBe(3);
    expect(await val('"x" || "y"')).toBe("x");
  });
  test("?? only nullish (test262: coalesce distinguishes falsy)", async () => {
    expect(await val("null ?? 5")).toBe(5);
    expect(await val("undefined ?? 5")).toBe(5);
    expect(await val("0 ?? 5")).toBe(0);
    expect(await val('"" ?? "d"')).toBe("");
  });
  test("right operand not evaluated when short-circuited", async () => {
    expect(
      await val(`
        let hit = 0;
        const bump = () => { hit = hit + 1; return true; };
        false && bump();
        true || bump();
        0 ?? bump();
        hit;
      `),
    ).toBe(0); // none of the three RHS thunks may run
    expect(
      await val(`
        let hit = 0;
        const bump = () => { hit = hit + 1; return true; };
        true && bump();
        false || bump();
        null ?? bump();
        hit;
      `),
    ).toBe(3); // all three RHS thunks must run
  });
});

describe("conditional expression", () => {
  test("only taken branch evaluates", async () => {
    expect(
      await val(`
        let side = "";
        const t = () => { side = side + "t"; return 1; };
        const f = () => { side = side + "f"; return 2; };
        const r = true ? t() : f();
        side + r;
      `),
    ).toBe("t1");
  });
});

describe("template literals (test262: template-literal cooked values)", () => {
  test("interpolation and cooking", async () => {
    expect(await val("const x = 3; `v=${x + 1}!`")).toBe("v=4!");
    expect(await val("`a${1}b${2}c`")).toBe("a1b2c");
    expect(await val("`no subs`")).toBe("no subs");
    expect(await val("`line\\nnext`")).toBe("line\nnext");
  });
});

describe("assignment operators", () => {
  test("assignment is an expression yielding the assigned value", async () => {
    expect(await val("let x = 1; x = 5")).toBe(5);
    expect(await val("let x = 2; x += 3; x")).toBe(5);
    expect(await val("let x = 2; x -= 3; x")).toBe(-1);
    expect(await val("let x = 2; x *= 3; x")).toBe(6);
    expect(await val("let x = 6; x /= 3; x")).toBe(2);
    expect(await val('let s = "a"; s += "b"; s')).toBe("ab");
  });
  test("member and index targets", async () => {
    expect(await val("const o = { a: 1 }; o.a = 9; o.a")).toBe(9);
    expect(await val("const a = [1, 2]; a[1] = 7; a[0] + a[1]")).toBe(8);
    expect(await val("const o = { n: 1 }; o.n += 4; o.n")).toBe(5);
  });
  test("update operators yield the old value postfix and the new value prefix", async () => {
    expect(await val("let x = 1; const a = x++; [a, x]")).toEqual([1, 2]);
    expect(await val("let x = 1; const a = ++x; [a, x]")).toEqual([2, 2]);
    expect(await val("let x = 1; const a = x--; [a, x]")).toEqual([1, 0]);
    expect(await val("let x = 1; const a = --x; [a, x]")).toEqual([0, 0]);
    expect(await val('let s = "5"; const a = s++; [a, s]')).toEqual([5, 6]);
    expect(await val("const o = { n: 1 }; const a = o.n++; [a, o.n]")).toEqual([1, 2]);
    expect(await val("const xs = [1]; const a = --xs[0]; [a, xs[0]]")).toEqual([0, 0]);
  });
});

describe("member / index access", () => {
  test("object own properties; absent key is undefined", async () => {
    expect(await val("const o = { a: 1, b: 2 }; o.a + o.b")).toBe(3);
    expect(await val("const o = { a: 1 }; typeof o.missing")).toBe("undefined");
    expect(await val('const o = { a: 1 }; const k = "a"; o[k]')).toBe(1);
  });
  test("array length and elements", async () => {
    expect(await val("[10, 20, 30].length")).toBe(3);
    expect(await val("[10, 20, 30][1]")).toBe(20);
    expect(await val("[10][5]")).toBe(undefined);
  });
  test("string length and indexing", async () => {
    expect(await val('"abc".length')).toBe(3);
    expect(await val('"abc"[1]')).toBe("b");
  });
});

describe("optional chaining (test262: optional-chain evaluation)", () => {
  const ident = (name: string) => rawNode("Ident", [name]);
  const call = (name: string) => rawNode("Call", [], [ident(name), rawNode("Missing")]);
  const chainModule = (...segments: ReturnType<typeof rawNode>[]) =>
    rawNode("Module", [], [rawNode("ExprStmt", [], [rawNode("OptionalChain", [], segments)])]);

  test("short-circuits on nullish and suppresses a computed key plus the continuous tail", () => {
    let keys = 0;
    const root = chainModule(
      rawNode("NullLit"),
      rawNode("ChainIndex", ["optional"], [call("key")]),
      rawNode("ChainMember", ["continuous", "tail"]),
    );
    const result = runRoot(root, {
      capabilities: {
        key: () => {
          keys += 1;
          return "value";
        },
      },
    });
    expect(result.value).toBeUndefined();
    expect(keys).toBe(0);
  });

  test("does not short-circuit falsy non-nullish values", () => {
    const root = chainModule(
      rawNode("NumLit", ["0"]),
      rawNode("ChainMember", ["optional", "toString"]),
      rawNode("ChainCall", ["continuous"], [rawNode("Missing")]),
    );
    expect(runRoot(root).value).toBe("0");
  });

  test("optional call suppresses arguments when the callee is nullish", () => {
    let calls = 0;
    const root = chainModule(
      ident("obj"),
      rawNode("ChainMember", ["continuous", "missing"]),
      rawNode("ChainCall", ["optional"], [rawNode("Missing"), call("bump")]),
    );
    const result = runRoot(root, {
      capabilities: {
        obj: {},
        bump: () => {
          calls += 1;
          return 1;
        },
      },
    });
    expect(result.value).toBeUndefined();
    expect(calls).toBe(0);
  });

  test("preserves the receiver for optional member and call segments", () => {
    let applyReads = 0;
    const read = new Proxy(
      function (this: { value: number }) {
        return this.value;
      },
      {
        get(target, key, receiver) {
          if (key === "apply") applyReads += 1;
          return Reflect.get(target, key, receiver);
        },
      },
    );
    const obj = {
      value: 7,
      read,
    };
    const root = chainModule(
      ident("obj"),
      rawNode("ChainMember", ["optional", "read"]),
      rawNode("ChainCall", ["continuous"], [rawNode("Missing")]),
    );
    expect(runRoot(root, { capabilities: { obj } }).value).toBe(7);
    expect(applyReads).toBe(0);
  });

  test("preserves receivers across grouped optional-chain boundaries", async () => {
    const read = function (this: { value: number }): number {
      return this.value;
    };
    const obj = { value: 7, read };
    for (const expression of [
      "(obj.read)?.()",
      "(obj?.read)()",
      "(obj?.read)?.()",
      '(obj["read"])?.()',
      '(obj?.["read"])()',
      '(obj?.["read"])?.()',
    ]) {
      expect(await val(`${expression};`, { capabilities: { obj } })).toBe(7);
    }
  });

  test("evaluates grouped optional-chain receivers and computed keys once", async () => {
    const read = function (this: { value: number }): number {
      return this.value;
    };
    const obj = { value: 9, read };
    expect(
      await val(
        `
        let receiverReads = 0;
        let keyReads = 0;
        const getObj = (value) => { receiverReads += 1; return value; };
        const key = () => { keyReads += 1; return "read"; };
        const result = (getObj(obj)?.[key()])?.();
        [result, receiverReads, keyReads];
      `,
        { capabilities: { obj } },
      ),
    ).toEqual([9, 1, 1]);
  });

  test("keeps grouped short-circuit boundaries distinct", async () => {
    // Calling the short-circuited `undefined` is a catchable TypeError; uncaught, KST_INTERPRETED_FORM_UNSUPPORTED at the call.
    const uncaught = await expectCode("(nil?.read)();", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { nil: null },
    });
    expect(isInterpError(uncaught) && uncaught.nodeKind).toBe("Call");
    expect(
      await val("let seen; try { (nil?.read)(); } catch (e) { seen = e.name; } seen;", {
        inputs: { nil: null },
      }),
    ).toBe("TypeError");
    expect(await val("(nil?.read)?.();", { inputs: { nil: null } })).toBeUndefined();

    let keyReads = 0;
    const key = (): string => {
      keyReads += 1;
      return "read";
    };
    const uncaughtIndex = await expectCode(
      "(nil?.[key()])();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        inputs: { nil: null },
        capabilities: { key },
      },
    );
    expect(isInterpError(uncaughtIndex) && uncaughtIndex.nodeKind).toBe("Call");
    expect(
      await val("let seen; try { (nil?.[key()])(); } catch (e) { seen = e.name; } seen;", {
        inputs: { nil: null },
        capabilities: { key },
      }),
    ).toBe("TypeError");
    expect(keyReads).toBe(0);
    expect(
      await val("(nil?.[key()])?.();", {
        inputs: { nil: null },
        capabilities: { key },
      }),
    ).toBeUndefined();
    expect(keyReads).toBe(0);
  });

  test("a terminated chain does not suppress an ordinary outer member read", () => {
    const chain = rawNode(
      "OptionalChain",
      [],
      [rawNode("NullLit"), rawNode("ChainMember", ["optional", "inside"])],
    );
    const root = rawNode(
      "Module",
      [],
      [rawNode("ExprStmt", [], [rawNode("Member", ["outside"], [chain])])],
    );
    expect(() => runRoot(root)).toThrowError(/KST_INTERPRETED_FORM_UNSUPPORTED/);
  });
});

describe("object / array literals", () => {
  test("computed keys and shorthand-normalized props", async () => {
    expect(await val('const k = "x"; const o = { [k]: 4, y: 5 }; o.x + o.y')).toBe(9);
    expect(await val("const x = 7; const o = { x }; o.x")).toBe(7);
  });
  test("nested structures", async () => {
    expect(await val("const o = { a: { b: [1, { c: 2 }] } }; o.a.b[1].c")).toBe(2);
  });
});

describe("native-equivalent operand errors are catchable (write, in, instanceof)", () => {
  const cap = (): number => 1;

  test("writing a member of null, undefined or a primitive is a catchable TypeError", async () => {
    expect(
      await val(
        "let r = [];\nfor (const v of [null, undefined, 'abc', 5, true]) { try { v.x = 1; } catch (e) { r.push(e.name); } }\nr;",
      ),
    ).toEqual(["TypeError", "TypeError", "TypeError", "TypeError", "TypeError"]);
    expect(
      await val("let r; try { const u = undefined; u.x = 1; } catch (e) { r = e.message; } r;"),
    ).toBe("Cannot set properties of undefined (setting 'x')");
    expect(await caughtName("const s = 'abc'; s[0] = 'x';")).toBe("TypeError");
    const err = await expectCode("const n = null; n.x = 1;", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("Assign");
    expect((err as { message?: string }).message).toMatch(/cannot write property x of null/);
  });
  test("writing a member of a function stays an uncatchable refusal", async () => {
    await expectUncatchable("cap.x = 1;", { capabilities: { cap } });
  });

  test("in with a primitive, null or undefined right side is a catchable TypeError", async () => {
    expect(
      await val(
        "let r = [];\nfor (const v of [null, undefined, 'abc', 5]) { try { 'k' in v; } catch (e) { r.push(e.name); } }\nr;",
      ),
    ).toEqual(["TypeError", "TypeError", "TypeError", "TypeError"]);
    expect(await val("let r; try { 'k' in 5; } catch (e) { r = e.message; } r;")).toBe(
      "Cannot use 'in' operator to search for 'k' in 5",
    );
    const err = await expectCode("'k' in 5;", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((err as { message?: string }).message).toMatch(/'in' requires an object operand/);
  });
  test("in with a function right side stays an uncatchable refusal", async () => {
    await expectUncatchable("'name' in cap;", { capabilities: { cap } });
  });

  test("instanceof with a primitive, null or undefined right side is a catchable TypeError", async () => {
    expect(await caughtName("({}) instanceof 5;")).toBe("TypeError");
    expect(await caughtName("({}) instanceof null;")).toBe("TypeError");
    expect(await caughtName("const u = undefined; ({}) instanceof u;")).toBe("TypeError");
    expect(await val("let r; try { ({}) instanceof 5; } catch (e) { r = e.message; } r;")).toBe(
      "Right-hand side of 'instanceof' is not an object",
    );
    await expectCode("({}) instanceof 5;", "KST_INTERPRETED_FORM_UNSUPPORTED");
  });
  test("instanceof with any other right side stays an uncatchable refusal", async () => {
    await expectUncatchable("({}) instanceof cap;", { capabilities: { cap } });
    await expectUncatchable("({}) instanceof ({});");
  });
});

/** Relaxed mode: `run()` of `source` on the interpreter equals the same source run natively. */
async function sameAsNative(source: string): Promise<void> {
  const harness = await relaxedHarness(`${source}\nexport { run };`, {});
  const native = new Function(`${source}; return run();`)() as unknown;
  expect(harness.invoke("run")).toEqual(native);
}

describe("yield expressions (relaxed; test262: yield, yield*, generator objects)", () => {
  test("a bare yield yields undefined; next's argument is the yield's value", async () => {
    await sameAsNative(`
      function* g() { const a = yield; const b = yield a; return [a, b]; }
      function run() { const it = g(); return [it.next(1), it.next(2), it.next(3), it.next(4)]; }
    `);
  });
  test("yield* evaluates to the inner generator's return value", async () => {
    await sameAsNative(`
      function* inner() { yield "i"; return "r"; }
      function* outer() { const r = yield* inner(); yield r; }
      function run() { return [...outer()]; }
    `);
  });
  test("a named generator expression recurses through its own name", async () => {
    await sameAsNative(`
      const tree = function* walk(node) {
        yield node.v;
        for (const child of node.kids) yield* walk(child);
      };
      function run() { return [...tree({ v: 1, kids: [{ v: 2, kids: [] }, { v: 3, kids: [{ v: 4, kids: [] }] }] })]; }
    `);
  });
  test("parameters bind at the call; the body waits for next", async () => {
    await sameAsNative(`
      function run() {
        const log = [];
        function* g(a = log.push("param")) { log.push("body"); yield a; }
        const it = g();
        log.push("called");
        it.next();
        return log;
      }
    `);
  });
});
