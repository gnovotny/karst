/**
 * Closed constructor roster (`New`). Pins are on the MESSAGE, not only the
 * code: `evalExprInner`'s default arm already returns KST_INTERPRETER_EVALUATION_INVALID, and a bare
 * KST_INTERPRETED_FORM_UNSUPPORTED "not a function" would stay green if a roster diagnostic were
 * deleted. The load-bearing identity cases are HOST functions (injected
 * capabilities) — a shadowed `const Error = 1` is "not a function" even
 * without the roster. Date methods pin DATE_METHODS / DATE_STATICS / KST_CLOCK_UNAVAILABLE.
 */
import { describe, expect, it } from "vitest";

import { CONSTRUCTOR_ROSTER_NAMES } from "@karst/nf-core";

import { InterpError } from "../../src/evaluator/errors";
import {
  authoredDateEpochMs,
  AUTHORED_ERROR,
  CONSTRUCTOR_ROSTER,
  isAuthoredErrorInstance,
  isAuthoredMapInstance,
  isAuthoredSetInstance,
  projectThrownValue,
} from "../../src/evaluator/stdlib";
import { isInterpError } from "../../src/evaluator/index";
import { caughtName, expectCode, expectUncatchable, fuelOf, val } from "./helpers";

describe("constructor roster — Error, Date, Set, and Map construct", () => {
  it("new Error carries an own message and is not a host Error by reference", async () => {
    expect(await val('const e = new Error("boom"); e.message;')).toBe("boom");
    const e = await val('const e = new Error("boom"); e;');
    expect(e instanceof Error).toBe(false);
    expect(Object.hasOwn(e as object, "message")).toBe(true);
  });

  it("new Error coerces a primitive message with toDisplayString, not host String", async () => {
    expect(await val("const e = new Error(42); e.message;")).toBe("42");
  });

  it("new Set([1, 2]).has(1) evaluates — proving check", async () => {
    expect(await val("new Set([1, 2]).has(1);")).toBe(true);
    expect(await val("new Set([1, 2]).has(3);")).toBe(false);
    const s = await val("new Set([1, 2]);");
    expect(s instanceof Set).toBe(false);
    expect(isAuthoredSetInstance(s)).toBe(true);
  });

  it("new Map constructs; get/set/has see the backing store", async () => {
    expect(await val("const m = new Map([[1, 2]]); m.get(1);")).toBe(2);
    expect(await val("const m = new Map(); m.set('k', 9); m.get('k');")).toBe(9);
    expect(await val("new Map([['a', 1]]).has('a');")).toBe(true);
    const m = await val("new Map();");
    expect(m instanceof Map).toBe(false);
    expect(isAuthoredMapInstance(m)).toBe(true);
  });

  it("for…of iterates a Set in insertion order", async () => {
    expect(
      await val(
        "let n = 0; const s = new Set([1, 2, 3]); for (const x of s) { n = n * 10 + x; } n;",
      ),
    ).toBe(123);
  });

  it("for…of over a Map yields fresh [key, value] pairs", async () => {
    expect(
      await val(`
        const m = new Map([['a', 1], ['b', 2]]);
        let out = '';
        for (const pair of m) { out = out + pair[0] + pair[1]; }
        out;
      `),
    ).toBe("a1b2");
  });

  it("size is a property, not a method", async () => {
    expect(await val("new Set([1, 2]).size;")).toBe(2);
    expect(await val("const s = new Set(); s.add(1); s.add(1); s.size;")).toBe(1);
    expect(await val("new Map([[1, 2], [3, 4]]).size;")).toBe(2);
  });

  it("an unlisted method refuses KST_INTERPRETED_FORM_UNSUPPORTED naming the table and the admitted form", async () => {
    const setE = (await expectCode(
      "new Set([1]).values();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(setE.message).toMatch(/SET_METHODS/);
    expect(setE.message).toMatch(/for…of/);
    const mapE = (await expectCode(
      "new Map().keys();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(mapE.message).toMatch(/MAP_METHODS/);
    expect(mapE.message).toMatch(/for…of/);
    const forEach = (await expectCode(
      "new Set().forEach();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(forEach.message).toMatch(/SET_METHODS/);
    expect(forEach.message).toMatch(/for…of/);
  });

  it("Object.fromEntries of an authored Map names the iterable problem, not an uncoded host throw", async () => {
    const mapE = (await expectCode(
      "Object.fromEntries(new Map([['a', 1]]));",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(mapE.message).toMatch(/Map is not iterable/);
    expect(mapE.message).toMatch(/for…of/);
    expect(mapE.message).not.toMatch(/uncoded host throw/);
    const setE = (await expectCode(
      "Object.fromEntries(new Set([1]));",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(setE.message).toMatch(/Set is not iterable/);
    expect(setE.message).toMatch(/for…of/);
    expect(await val('Object.fromEntries([["a", 1]]).a;')).toBe(1);
  });

  it("delete and clear mutate a local Set; add returns the instance", async () => {
    expect(await val("const s = new Set([1, 2]); s.delete(1); s.has(1);")).toBe(false);
    expect(await val("const s = new Set([1]); s.clear(); s.size;")).toBe(0);
    expect(await val("const s = new Set(); s.add(1).add(2).has(2);")).toBe(true);
  });

  it("template of an authored Set/Map is not [object Object]", async () => {
    expect(await val("`${new Set()}`;")).toBe("[object Set]");
    expect(await val("`${new Map()}`;")).toBe("[object Map]");
  });

  it("typeof an authored Set/Map stays object — typeOf is not branded", async () => {
    expect(await val("typeof new Set();")).toBe("object");
    expect(await val("typeof new Map();")).toBe("object");
  });

  it("Map.get and for…of propagate capability taint — marginal 25, live on get", async () => {
    const ping = (): number => 1;
    const plain = (): number => 1;
    const pairs = { cap: [[0, ping]] as [number, () => number][] };
    // Construction-from-tainted-iterable (member taint + get). Stays 25 if
    // get.propagate is deleted, because New taints copied members.
    expect(
      (await fuelOf("const m = new Map(cap); m.get(0)();", { capabilities: pairs })) -
        (await fuelOf("const m = new Map(cap); m.get(0);", { capabilities: pairs })),
    ).toBe(25);
    expect(
      (await fuelOf("let f = null; for (const x of new Set(cap)) { f = x.ping; } f();", {
        capabilities: { cap: [{ ping }] },
      })) -
        (await fuelOf("let f = null; for (const x of new Set(cap)) { f = x.ping; } f;", {
          capabilities: { cap: [{ ping }] },
        })),
    ).toBe(25);
    // Live Map.get: extract `get` before the map is tainted, so the
    // MethodRef is not authority and invokeValue will not crossIn the
    // result. Deleting get.propagate drops this from 25 to 5.
    const live = { capabilities: { stain: { ping } }, inputs: { fn: plain } };
    expect(
      (await fuelOf(
        "const m = new Map(); const g = m.get; m.set(1, stain); m.set(0, fn); g(0)();",
        live,
      )) -
        (await fuelOf(
          "const m = new Map(); const g = m.get; m.set(1, stain); m.set(0, fn); g(0);",
          live,
        )),
    ).toBe(25);
  });

  it("destructure and spread out of a tainted Set/Map keep the capability price", async () => {
    const ping = (): number => 1;
    const plain = (): number => 1;
    // Live: first element is an untainted input; a later add taints the
    // collection. Construction-member taint cannot make these 25.
    const live = { capabilities: { stain: { ping } }, inputs: { fn: plain } };
    expect(
      (await fuelOf("const s = new Set(); s.add(fn); s.add(stain); const [x] = s; x();", live)) -
        (await fuelOf("const s = new Set(); s.add(fn); s.add(stain); const [x] = s; x;", live)),
    ).toBe(25);
    expect(
      (await fuelOf(
        "const s = new Set(); s.add(fn); s.add(stain); const xs = [...s]; xs[0]();",
        live,
      )) -
        (await fuelOf(
          "const s = new Set(); s.add(fn); s.add(stain); const xs = [...s]; xs[0];",
          live,
        )),
    ).toBe(25);
    expect(
      (await fuelOf(
        "const m = new Map(); m.set(0, fn); m.set(1, stain); const [[, v]] = m; v();",
        live,
      )) -
        (await fuelOf(
          "const m = new Map(); m.set(0, fn); m.set(1, stain); const [[, v]] = m; v;",
          live,
        )),
    ).toBe(25);
    expect(
      (await fuelOf(
        "const m = new Map(); m.set(0, fn); m.set(1, stain); const xs = [...m]; xs[0][1]();",
        live,
      )) -
        (await fuelOf(
          "const m = new Map(); m.set(0, fn); m.set(1, stain); const xs = [...m]; xs[0][1];",
          live,
        )),
    ).toBe(25);
    // Pre-existing array hole, same bindPattern arm.
    expect(
      (await fuelOf("const [x] = cap; x();", { capabilities: { cap: [ping] } })) -
        (await fuelOf("const [x] = cap; x;", { capabilities: { cap: [ping] } })),
    ).toBe(25);
    // Object-spread of a Map pair. Live on copyOwnEnumerable: the pair is
    // tainted by ForOf, and spread must propagate (deleting it drops 25 → 5).
    expect(
      (await fuelOf(
        "const m = new Map(); m.set(0, fn); m.set(1, stain); let p = null; for (const pair of m) { if (p === null) p = pair; } ({...p})[1]();",
        live,
      )) -
        (await fuelOf(
          "const m = new Map(); m.set(0, fn); m.set(1, stain); let p = null; for (const pair of m) { if (p === null) p = pair; } ({...p})[1];",
          live,
        )),
    ).toBe(25);
    expect(
      (await fuelOf("({...stain}).ping();", { capabilities: { stain: { ping } } })) -
        (await fuelOf("({...stain}).ping;", { capabilities: { stain: { ping } } })),
    ).toBe(25);
  });

  it("new Set([1, 1, 1]) allocates at deduped size 1", async () => {
    expect(await val("new Set([1, 1, 1]).size;")).toBe(1);
  });

  it("Object.keys / JSON.stringify / object-spread see nothing on an authored Set", async () => {
    expect(await val("Object.keys(new Set([1])).length;")).toBe(0);
    expect(await val("JSON.stringify(new Set([1]));")).toBe("{}");
    expect(await val("Object.keys({ ...new Set([1]) }).length;")).toBe(0);
  });

  it("Set.prototype.add.call on an authored instance is a host error and does not write", async () => {
    const s = await val("new Set([1]);");
    expect(() => Set.prototype.add.call(s, 2)).toThrow();
    expect(await val("s.has(2);", { inputs: { s } })).toBe(false);
  });

  it("Set.prototype and s.constructor are KST_PROTOTYPE_MEMBER_AT_RUNTIME — blocked keys", async () => {
    const proto = (await expectCode(
      "const s = new Set(); Set.prototype.add.call(s, 2);",
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    )) as InterpError;
    expect(proto.message).toMatch(/prototype/);
    const ctor = (await expectCode(
      "const s = new Set(); s.constructor;",
      "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    )) as InterpError;
    expect(ctor.message).toMatch(/constructor/);
  });

  it("new Set of a non-iterable refuses KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
    const e = (await expectCode("new Set(1);", "KST_INTERPRETED_FORM_UNSUPPORTED")) as InterpError;
    expect(e.message).toMatch(/is not iterable/);
  });

  it("new of an off-roster identifier is KST_UNBOUND_IDENTIFIER_AT_RUNTIME (unbound), not a bespoke refusal", async () => {
    await expectCode("new Foo();", "KST_UNBOUND_IDENTIFIER_AT_RUNTIME");
  });

  it("new of a rostered NAME that has been shadowed refuses — identity, not spelling", async () => {
    const e = (await expectCode(
      'function f() { const Error = 1; return new Error("x"); } f();',
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(e.message).toMatch(/rostered constructor/);
  });

  it("new of an injected host function refuses and does not invoke the capability", async () => {
    let invoked = 0;
    const cap = (): number => {
      invoked += 1;
      return 1;
    };
    const e = (await expectCode("new cap();", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      capabilities: { cap },
    })) as InterpError;
    expect(e.message).toMatch(/rostered constructor/);
    expect(invoked).toBe(0);
  });

  it("new Error shadowed by an injected host function refuses and does not invoke it", async () => {
    let invoked = 0;
    const ErrorCap = (..._args: unknown[]): { leaked: boolean } => {
      invoked += 1;
      return { leaked: true };
    };
    const e = (await expectCode('new Error("x");', "KST_INTERPRETED_FORM_UNSUPPORTED", {
      capabilities: { Error: ErrorCap },
    })) as InterpError;
    expect(e.message).toMatch(/rostered constructor/);
    expect(invoked).toBe(0);
  });

  it("new Date() constructs an interp-owned value — not a host Date", async () => {
    const d = await val("const d = new Date(); d;", { nowMs: 1_577_836_800_000 });
    expect(typeof d).toBe("object");
    expect(d instanceof Date).toBe(false);
    expect(authoredDateEpochMs(d)).toBe(1_577_836_800_000);
  });

  it("new Date(millis) stores that epoch without exposing a host prototype", async () => {
    const d = await val("new Date(0);");
    expect(d instanceof Date).toBe(false);
    expect(authoredDateEpochMs(d)).toBe(0);
  });

  it("+d, d - 0, and JSON.stringify(d) do not leak the wall clock", async () => {
    // This once pinned NaN: an interp-owned Date has no host `valueOf`, so
    // host ToPrimitive yielded NaN rather than the epoch. `asHostScalar`
    // then made arithmetic on ANY object a refusal instead of a coercion, which
    // is the stronger answer — the epoch still does not escape, and the author
    // gets a coded message rather than a silent NaN.
    const plus = (await expectCode(
      "const d = new Date(); +d;",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        nowMs: 1_577_836_800_000,
      },
    )) as InterpError;
    expect(plus.message).toMatch(/coerce object to host scalar/);
    const minus = (await expectCode(
      "const d = new Date(); d - 0;",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        nowMs: 1_577_836_800_000,
      },
    )) as InterpError;
    expect(minus.message).toMatch(/coerce object to host scalar/);
    // JSON serializes the interpreter clock's epoch as native toJSON does
    // (#1012), never the wall clock.
    expect(
      await val("const d = new Date(); JSON.stringify(d);", { nowMs: 1_577_836_800_000 }),
    ).toBe('"2020-01-01T00:00:00.000Z"');
  });

  it("new Date of an authored object refuses and does not invoke valueOf", async () => {
    let invoked = 0;
    const cap = function valueOf(this: unknown): number {
      invoked += 1;
      return 1;
    };
    const e = (await expectCode(
      "const o = {}; o.valueOf = cap; new Date(o);",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        capabilities: { cap },
      },
    )) as InterpError;
    expect(e.message).toMatch(/primitive/);
    expect(invoked).toBe(0);
  });

  it("new Error of an authored object refuses and does not invoke toString", async () => {
    let invoked = 0;
    const cap = function toString(this: unknown): string {
      invoked += 1;
      return "LEAK";
    };
    const e = (await expectCode(
      "const o = {}; o.toString = cap; new Error(o);",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        capabilities: { cap },
      },
    )) as InterpError;
    expect(e.message).toMatch(/primitive/);
    expect(invoked).toBe(0);
  });

  it("new Date(y, m, d) refuses rather than silently keeping args[0]", async () => {
    const e = (await expectCode(
      "new Date(2020, 0, 1);",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(e.message).toMatch(/at most one primitive argument/);
  });

  it("Date.now and UTC-explicit instance methods evaluate from the per-run reading", async () => {
    const PIN = 1_577_836_800_000;
    expect(await val("Date.now();", { nowMs: PIN })).toBe(PIN);
    expect(await val("new Date().getTime();", { nowMs: PIN })).toBe(PIN);
    expect(await val("new Date().valueOf();", { nowMs: PIN })).toBe(PIN);
    expect(await val("new Date().toISOString();", { nowMs: PIN })).toBe("2020-01-01T00:00:00.000Z");
    expect(await val("new Date().getUTCFullYear();", { nowMs: PIN })).toBe(2020);
    expect(await val("new Date().getUTCMonth();", { nowMs: PIN })).toBe(0);
    expect(await val("new Date().getUTCDate();", { nowMs: PIN })).toBe(1);
    expect(await val("new Date('2020-01-01T00:00:00.000Z').getTime();")).toBe(PIN);
  });

  it("the same RunOptions.nowMs yields the same instant; two readings may differ", async () => {
    const PIN = 1_735_689_600_000;
    expect(await val("Date.now();", { nowMs: PIN })).toBe(PIN);
    expect(await val("new Date().getTime();", { nowMs: PIN })).toBe(PIN);
    expect(await val("Date.now();", { nowMs: PIN })).toBe(await val("Date.now();", { nowMs: PIN }));
    expect(await val("Date.now();", { nowMs: 1 })).not.toBe(await val("Date.now();", { nowMs: 2 }));
  });

  it("Date.now and no-arg new Date refuse KST_INTERPRETER_EVALUATION_INVALID when a clock-bearing run has no reading", async () => {
    const now = (await expectCode(
      "Date.now();",
      "KST_INTERPRETER_EVALUATION_INVALID",
    )) as InterpError;
    expect(now.message).toMatch(/finite recorded reading/);
    const constructed = (await expectCode(
      "new Date();",
      "KST_INTERPRETER_EVALUATION_INVALID",
    )) as InterpError;
    expect(constructed.message).toMatch(/finite recorded reading/);
  });

  it("a non-finite reading is refused rather than observed as NaN", async () => {
    const nan = (await expectCode("Date.now();", "KST_INTERPRETER_EVALUATION_INVALID", {
      nowMs: Number.NaN,
    })) as InterpError;
    expect(nan.message).toMatch(/finite recorded reading/);
    const inf = (await expectCode("Date.now();", "KST_INTERPRETER_EVALUATION_INVALID", {
      nowMs: Number.POSITIVE_INFINITY,
    })) as InterpError;
    expect(inf.message).toMatch(/finite recorded reading/);
  });

  it("memo and sharedPureServer refuse the clock even when a reading is passed", async () => {
    const memo = (await expectCode("Date.now();", "KST_CLOCK_UNAVAILABLE", {
      budgetKind: "memo",
      nowMs: 1,
    })) as InterpError;
    expect(memo.message).toMatch(/no clock/);
    const server = (await expectCode("Date.now();", "KST_CLOCK_UNAVAILABLE", {
      budgetKind: "sharedPureServer",
      nowMs: 1,
    })) as InterpError;
    expect(server.message).toMatch(/no clock/);
  });

  it("an unrecognized budgetKind fails closed even when a reading is passed", async () => {
    const e = (await expectCode("Date.now();", "KST_CLOCK_UNAVAILABLE", {
      budget: 10_000,
      budgetKind: "futureKind" as never,
      nowMs: 1,
    })) as InterpError;
    expect(e.message).toMatch(/no clock/);
  });

  it("an unlisted Date method refuses KST_INTERPRETED_FORM_UNSUPPORTED naming the table", async () => {
    const year = (await expectCode(
      "const d = new Date(0); d.getFullYear();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(year.message).toMatch(/DATE_METHODS/);
    const locale = (await expectCode(
      "const d = new Date(0); d.toLocaleString();",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(locale.message).toMatch(/DATE_METHODS/);
    const parsed = (await expectCode(
      "Date.parse('2020-01-01T00:00:00.000Z');",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(parsed.message).toMatch(/DATE_STATICS/);
  });

  it("a rostered constructor is not callable without new", async () => {
    const e = (await expectCode('Error("x");', "KST_INTERPRETED_FORM_UNSUPPORTED")) as InterpError;
    expect(e.message).toMatch(/not callable without new/);
    const d = (await expectCode("Date();", "KST_INTERPRETED_FORM_UNSUPPORTED")) as InterpError;
    expect(d.message).toMatch(/not callable without new/);
    const s = (await expectCode("Set();", "KST_INTERPRETED_FORM_UNSUPPORTED")) as InterpError;
    expect(s.message).toMatch(/not callable without new/);
    const m = (await expectCode("Map();", "KST_INTERPRETED_FORM_UNSUPPORTED")) as InterpError;
    expect(m.message).toMatch(/not callable without new/);
  });

  it("CONSTRUCTOR_ROSTER is frozen — Map.prototype.set cannot admit a new constructor", () => {
    expect(Object.isFrozen(CONSTRUCTOR_ROSTER)).toBe(true);
    expect(() =>
      (Map.prototype.set as (this: unknown, k: unknown, v: unknown) => unknown).call(
        CONSTRUCTOR_ROSTER,
        Object,
        "Date",
      ),
    ).toThrow();
    expect(CONSTRUCTOR_ROSTER.get(Object)).toBeUndefined();
  });

  it("CONSTRUCTOR_ROSTER names are exactly CONSTRUCTOR_ROSTER_NAMES — one list, two readers", () => {
    expect(new Set(CONSTRUCTOR_ROSTER.names)).toEqual(CONSTRUCTOR_ROSTER_NAMES);
  });

  it("new Date(iso) stores the pinned UTC epoch — both directions", async () => {
    const d = await val("new Date('2020-01-01T00:00:00.000Z');");
    expect(authoredDateEpochMs(d)).toBe(1_577_836_800_000);
  });

  it("new Date of a locale or date-only string refuses rather than storing a host epoch", async () => {
    const locale = (await expectCode(
      "new Date('1/2/2020');",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(locale.message).toMatch(/ISO 8601/);
    const dateOnly = (await expectCode(
      "new Date('2020-01-01');",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
    )) as InterpError;
    expect(dateOnly.message).toMatch(/ISO 8601/);
  });

  it("projectThrownValue coerces authored Error name/message through toDisplayString and the instance is frozen", () => {
    const instance = AUTHORED_ERROR("validation failed") as { name: string; message: string };
    expect(isAuthoredErrorInstance(instance)).toBe(true);
    expect(Object.isFrozen(instance)).toBe(true);
    expect(projectThrownValue(instance)).toBe("Error: validation failed");
    expect(() => {
      instance.name = "KST_FUEL_EXHAUSTED";
    }).toThrow();
    expect(projectThrownValue(instance)).toBe("Error: validation failed");
  });
});

describe("native-equivalent constructor errors are catchable", () => {
  const cap = (): number => 1;

  it("new of a non-constructor value is a catchable TypeError", async () => {
    expect(await caughtName("const f = 5; new f();")).toBe("TypeError");
    expect(await caughtName("const n = null; new n();")).toBe("TypeError");
    expect(await caughtName("const u = undefined; new u();")).toBe("TypeError");
    expect(await caughtName("const o = {}; new o();")).toBe("TypeError");
    expect(await val("let r; try { const x = 5; new x(); } catch (e) { r = e.message; } r;")).toBe(
      "x is not a constructor",
    );
    const err = await expectCode("const x = 5; new x();", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("New");
    expect((err as { message?: string }).message).toMatch(/rostered constructor/);
  });
  it("new of a closure or host function stays an uncatchable refusal", async () => {
    await expectUncatchable("const F = () => 1; new F();");
    await expectUncatchable("new cap();", { capabilities: { cap } });
  });

  it("Set and Map called without new are a catchable TypeError", async () => {
    expect(await caughtName("Set();")).toBe("TypeError");
    expect(await val("let r; try { Map(); } catch (e) { r = e.message; } r;")).toBe(
      "Constructor Map requires 'new'",
    );
    const err = await expectCode("Set();", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("Call");
  });
  it("Error and Date called without new stay an uncatchable refusal", async () => {
    await expectUncatchable('Error("x");');
    await expectUncatchable("Date();");
  });

  it("new Map with a primitive entry is a catchable TypeError", async () => {
    expect(await caughtName("new Map([5]);")).toBe("TypeError");
    expect(await caughtName("new Map([null]);")).toBe("TypeError");
    expect(await val("let r; try { new Map([5]); } catch (e) { r = e.message; } r;")).toBe(
      "Iterator value 5 is not an entry object",
    );
    const err = await expectCode("new Map([5]);", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("New");
    expect((err as { message?: string }).message).toMatch(/entries must be arrays/);
  });
  it("new Map with an array-like object entry stays an uncatchable refusal", async () => {
    await expectUncatchable("new Map([{ 0: 'k', 1: 'v' }]);");
  });

  it("Object.assign into null or undefined is a catchable TypeError", async () => {
    expect(await caughtName("Object.assign(null, {});")).toBe("TypeError");
    expect(
      await val("let r; try { Object.assign(undefined); } catch (e) { r = e.message; } r;"),
    ).toBe("Cannot convert undefined or null to object");
    const err = await expectCode("Object.assign(null, {});", "KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(isInterpError(err) && err.nodeKind).toBe("Call");
    expect((err as { message?: string }).message).toMatch(/target must be an object/);
  });
  it("Object.assign into another primitive stays an uncatchable refusal", async () => {
    await expectUncatchable("Object.assign(5, {});");
  });

  // `Number`, `Object` and `Array` are natively callable and constructible; here they are stdlib
  // records, so using them as functions is a Karst limitation, never a native TypeError.
  it.each([
    'Number("5");',
    "Object(1);",
    "Array(3);",
    "new Array(3);",
    "new Object();",
    'const xs = ["1", "2"]; xs.map(Number);',
  ])("%s stays an uncatchable refusal", async (body) => {
    await expectUncatchable(body);
  });
  it("an empty map(Number) never calls it and returns []", async () => {
    expect(await val("[].map(Number);")).toEqual([]);
  });
});
