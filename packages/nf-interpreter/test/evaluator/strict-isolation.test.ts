/**
 * Escape attempts from inside the strict evaluator, against no host help: each probe runs authored
 * code that tries to reach a live host value. Crossings a host value arrives through are probed in
 * `test/record/shared-execution.test.ts` ("strict isolation").
 */
import { describe, expect, test } from "vitest";
import { expectCode, val } from "./helpers";

const REFUSALS: readonly {
  readonly path: string;
  readonly rows: readonly (readonly [source: string, code: string])[];
}[] = [
  {
    // Converting a record with its own conversion member refuses rather than call it.
    path: "planted coercion",
    rows: [
      ["const o = { toString: () => 'x' }; `${o}`", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["const o = { valueOf: () => 1 }; 1 + o", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
  {
    path: "prototype read",
    rows: [
      ["({}).__proto__", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["({})['__proto__']", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const k = '__pro' + 'to__'; ({})[k]", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["({})?.__proto__", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const { __proto__: p } = {}; p", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ['JSON.parse(\'{"__proto__":{"x":1}}\').__proto__', "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["(() => 1).prototype", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["function f() {} f.prototype", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Object.prototype", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Array.prototype", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["String.prototype", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["({}).toString", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      // Native `in` finds the realm member strict code does not have.
      ["'toString' in {}", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      // An interpreted error has no `stack` or `cause`, where a native one has.
      ["let r; try { null.x; } catch (e) { r = e.stack; } r", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["'stack' in new Error('x')", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Error('x', { cause: 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["({}).hasOwnProperty", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["(1).valueOf", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.getPrototypeOf({})", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.getOwnPropertyDescriptor({ x: 1 }, 'x')", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.getOwnPropertyDescriptors({})", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.getOwnPropertySymbols({})", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
  {
    path: "prototype write",
    rows: [
      ["const o = {}; o.__proto__ = { x: 1 };", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const o = {}; o['__proto__'] = { x: 1 };", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const o = {}; o.constructor = 1;", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["({ __proto__: { x: 1 } })", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["({ ['__proto__']: { x: 1 } })", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ['({ ...JSON.parse(\'{"__proto__":{"x":1}}\') })', "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      [
        'const { ...o } = JSON.parse(\'{"__proto__":{"x":1}}\'); o',
        "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      ],
      [
        'Object.assign({}, JSON.parse(\'{"__proto__":{"x":1}}\'))',
        "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      ],
      ["Object.setPrototypeOf({}, null)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.create(null)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.defineProperty({}, 'x', { get: () => 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
  {
    path: "constructor",
    rows: [
      ["({}).constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["[].constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["''.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["(1).constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["true.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const k = 'constr' + 'uctor'; [][k]", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const { constructor: c } = []; c", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Math.abs.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["(() => 1).constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["[].push.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Math.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["JSON.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Object.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Date.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["Error.constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["new Date(0).constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["new Error('x').constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["new Set().constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["new Map().constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["const f = () => 1; new f()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["function f() {} new f()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Math.abs(1)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Object()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Array(1)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Error('x')", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Date()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Set()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["class A {} new A()", "KST_INTERPRETER_EVALUATION_INVALID"],
    ],
  },
  {
    path: "ambient name",
    rows: [
      ["Function('return 1')", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["new Function('return 1')", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["eval('1')", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["globalThis", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["global", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["process", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["require('fs')", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["module", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["console", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["fetch", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["Reflect", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["Proxy", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["new Proxy({}, {})", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["Symbol", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["new WeakMap()", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["this", "KST_INTERPRETER_EVALUATION_INVALID"],
      ["import('node:fs')", "KST_INTERPRETER_EVALUATION_INVALID"],
    ],
  },
  {
    path: "function member",
    rows: [
      ["Math.abs.call(null, 1)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.abs.apply(null, [1])", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.abs.bind(null)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.abs.arguments", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.abs.caller", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["(() => 1).call(null)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["(() => 1).apply(null, [])", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["(() => 1).bind(null)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["[].push.call", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["''.trim.call", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Date(0).getTime.call", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["function f() {} f.x = 1;", "KST_FROZEN_VALUE_MUTATED"],
      ["const p = [].push; p.x = 1;", "KST_FROZEN_VALUE_MUTATED"],
    ],
  },
  {
    path: "thrown error",
    rows: [
      ["try { null.x; } catch (e) { e.constructor; }", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["try { null.x; } catch (e) { e.__proto__; }", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
      ["try { throw new Error('x'); } catch (e) { e.name = 'y'; }", "KST_FROZEN_VALUE_MUTATED"],
      ["Error.captureStackTrace", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Error.stackTraceLimit", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Error.prepareStackTrace = () => 1;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
  {
    path: "uncatchable refusal",
    rows: [
      ["let r = 'none'; try { for (;;) {} } catch (e) { r = 'caught'; } r", "KST_FUEL_EXHAUSTED"],
      [
        "function f() { return f(); } let r = 'none'; try { f(); } catch (e) { r = 'caught'; } r",
        "KST_EVALUATION_DEPTH_EXCEEDED",
      ],
      [
        "let r = 'none'; try { Math.x = 1; } catch (e) { r = 'caught'; } r",
        "KST_FROZEN_VALUE_MUTATED",
      ],
      [
        "let r = 'none'; try { ({}).__proto__; } catch (e) { r = 'caught'; } r",
        "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      ],
      [
        "function f() { try { ({}).__proto__; } finally { return 'swallowed'; } } f()",
        "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      ],
    ],
  },
  {
    path: "promise",
    rows: [
      ["Promise", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["new Promise(() => {})", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["async function f() {} f()", "KST_INTERPRETER_EVALUATION_INVALID"],
      ["const f = async () => 1; f()", "KST_INTERPRETER_EVALUATION_INVALID"],
    ],
  },
  {
    path: "iterator",
    rows: [
      ["Symbol.iterator", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME"],
      ["const o = { ['Symbol.iterator']: () => 1 }; [...o]", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["for (const x of {}) {}", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["for (const x of 1) {}", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["const f = () => 1; [...f]", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["function* g() {} g()", "KST_INTERPRETER_EVALUATION_INVALID"],
      ["[1].values()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["[1].entries()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["[1].keys()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["'a'.matchAll('a')", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Set([1]).values()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Map([[1, 2]]).entries()", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Set([1]).forEach(() => 1)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["new Set()._data", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Array.from([1], (x) => x)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
  {
    path: "getter",
    rows: [
      ["const o = { m() { return 1; } }; o.m()", "KST_INTERPRETER_EVALUATION_INVALID"],
      ["Object.defineProperty({}, 'x', { get: () => 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
  {
    path: "stdlib return and callback",
    rows: [
      ["Object.assign(Math, { x: 1 })", "KST_FROZEN_VALUE_MUTATED"],
      ["Math.abs = 1;", "KST_FROZEN_VALUE_MUTATED"],
      ["JSON.parse = 1;", "KST_FROZEN_VALUE_MUTATED"],
      ["Object.keys = 1;", "KST_FROZEN_VALUE_MUTATED"],
      ["Array.isArray = 1;", "KST_FROZEN_VALUE_MUTATED"],
      ["Object.freeze(Math)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["JSON.stringify({ a: 1 }, (k, v) => v)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["JSON.stringify({ toJSON: () => 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["JSON.parse('1', (k, v) => v)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["'a'.replace('a', () => 'b')", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["String({ toString: () => 'x' })", "KST_VALUE_HAS_NO_TEXT"],
      ["1 < { valueOf: () => 1 }", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["({})[{ toString: () => 'x' }]", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.abs({ valueOf: () => 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.max({ valueOf: () => 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Math.abs(() => 1)", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Object.hasOwn({}, { toString: () => 'x' })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["Number({ valueOf: () => 1 })", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ],
  },
];

const OBSERVED: readonly {
  readonly path: string;
  readonly rows: readonly (readonly [source: string, expected: unknown])[];
}[] = [
  {
    path: "own-only property",
    rows: [
      ["'x' in {}", false],
      ["Object.hasOwn({}, 'toString')", false],
      ['JSON.parse(\'{"__proto__":{"x":1}}\').x', undefined],
      ["Object.fromEntries([['__proto__', { x: 1 }]]).x", undefined],
    ],
  },
  {
    path: "opaque executable",
    rows: [
      ["const f = () => 1; [Object.keys(f), Object.values(f), Object.entries(f)]", [[], [], []]],
      ["const f = () => 1; [{ ...f }, Object.assign({}, f)]", [{}, {}]],
      [
        "const f = () => 1; [f.body, f.env, f.params, f.closure]",
        [undefined, undefined, undefined, undefined],
      ],
      ["const f = () => 1; ['body' in f, Object.hasOwn(f, 'body')]", [false, false]],
      ["const p = [].push; [Object.keys(p), Object.values(p), Object.entries(p)]", [[], [], []]],
      ["const p = [].push; [p.receiver, p.method, p.fn]", [undefined, undefined, undefined]],
      ["const p = [].push; ({ ...p })", {}],
      [
        "[Object.keys(Math.abs), Object.keys(Date), Object.values(Date), Object.keys(Date.now)]",
        [[], [], [], []],
      ],
      [
        "[Object.keys(new Set([1])), Object.values(new Set([1])), Object.entries(new Map([[1, 2]]))]",
        [[], [], []],
      ],
    ],
  },
  {
    path: "caught error",
    rows: [
      [
        "let r; try { null.x; } catch (e) { r = [Object.keys(e), e.name, e.message]; } r",
        [[], "TypeError", "Cannot read properties of null (reading 'x')"],
      ],
    ],
  },
  {
    path: "stdlib namespace",
    rows: [
      ["Object.isFrozen(Math)", true],
      [
        "Object.keys(Object)",
        ["keys", "values", "entries", "fromEntries", "hasOwn", "isFrozen", "is", "assign"],
      ],
      ["Object.keys(JSON)", ["parse", "stringify"]],
      ["Object.keys(Array)", ["isArray", "of"]],
      ["Object.keys(String)", []],
      ["Object.values(Number).filter((v) => typeof v === 'object').length", 0],
      ["Object.values(Math).filter((v) => typeof v === 'object').length", 0],
    ],
  },
  {
    path: "planted coercion",
    rows: [["let hits = 0; JSON.stringify({ f: () => { hits++; } }); hits", 0]],
  },
];

describe("strict isolation: authored code alone", () => {
  describe.each(REFUSALS)("$path refuses", ({ rows }) => {
    test.each(rows)("%s", async (source, code) => {
      await expectCode(source, code, { budget: 100_000 });
    });
  });

  describe.each(OBSERVED)("$path stays inside the evaluator", ({ rows }) => {
    test.each(rows)("%s", async (source, expected) => {
      expect(await val(source)).toEqual(expected);
    });
  });

  test("a stdlib callback runs as an interpreted closure with no receiver and no host value", async () => {
    expect(await val("[-1].map(Math.abs)")).toEqual([1]);
    expect(await val("[2, 1].sort((a, b) => a - b)")).toEqual([1, 2]);
    await expectCode("[1].map(function () { return this; })", "KST_INTERPRETER_EVALUATION_INVALID");
    // A held stdlib function is the same scalar-only call, however it was reached.
    expect(await val("const parse = JSON.parse; parse('1')")).toBe(1);
    expect(await val("Object.values(Object)[0]({ a: 1 })")).toEqual(["a"]);
    await expectCode(
      "const abs = Object.values(Math)[0]; abs({ valueOf: () => 1 })",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    );
  });

  test("a stdlib result is a fresh value that shares nothing with the host", async () => {
    expect(await val('const o = JSON.parse(\'{"a":{"b":1}}\'); o.a.b = 2; o.a.b')).toBe(2);
    expect(await val("const k = Object.keys({ a: 1 }); k.push('x'); k")).toEqual(["a", "x"]);
    expect(await val("const a = Array.of(() => 1); a[0]()")).toBe(1);
  });

  test("no attempt reached the realm's intrinsics", async () => {
    for (const { rows } of REFUSALS)
      for (const [source] of rows) await val(source, { budget: 100_000 }).catch(() => undefined);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain("x");
    expect(Object.isFrozen(Math)).toBe(false);
    expect((Math as unknown as Record<string, unknown>).x).toBeUndefined();
    expect(typeof Math.abs).toBe("function");
    expect(typeof JSON.parse).toBe("function");
  });
});
