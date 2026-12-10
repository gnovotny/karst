// Relaxed receivers: `this` binds as in strict-mode module code. Every expected
// value below is the native strict-mode result of the same source.

import { describe, expect, test } from "vitest";

import { relaxedHarness } from "./relaxed-harness";

const SOURCE = `
  import { applyWith, applyWithEvaluator, revokedResult } from "host";
  const top = this;
  const arrowTop = () => this;
  function self() { return this; }
  function sum(a: number, b: number) { return [this, a + b]; }
  const o = { tag: "o", f: self };
  export function moduleThis() { return [top, arrowTop()]; }
  export function member() { return o.f() === o; }
  export function indexed() { return o["f"]() === o; }
  export function detached() { const f = o.f; return f(); }
  export function arrowInside() {
    const holder = { tag: "h", m: function () { return (() => this)(); } };
    return holder.m() === holder;
  }
  export function viaCall(r: unknown) { return sum.call(r, 1, 2); }
  export function viaApply(r: unknown) { return sum.apply(r, [1, 2]); }
  export function applyNullArgs(r: unknown) { return self.apply(r, null); }
  export function viaBind(r: unknown) { const g = sum.bind(r, 1); return g(2); }
  export function boundKeepsReceiver(r: unknown) {
    const o2 = { g: self.bind(r) };
    return o2.g() === r && o2.g.call(o2) === r;
  }
  export function boundShape() {
    const g = sum.bind(null, 1);
    const gg = g.bind(null);
    return [g.name, g.length, gg.name, gg.length, gg(4)[1]];
  }
  export function primitiveReceiver() { const n = self.call(1); return [typeof n, n]; }
  export function forEachThisArg() {
    const acc = { n: 0 };
    [1, 2, 3].forEach(function () { this.n++; }, acc);
    return acc.n;
  }
  export function mapThisArg(r: unknown) { return [1, 2].map(function () { return this; }, r); }
  export function hostReceiver(r: unknown) { return applyWith(self, r); }
  export function hostArrowReceiver(r: unknown) { return applyWith(() => this, r); }
  export function defaultParam(r: unknown) {
    function f(x = this) { return x; }
    return f.call(r) === r;
  }
  export function optionalMember() { return o?.f() === o && o?.["f"]() === o; }
  export function commaDetached() { return (0, o.f)(); }
  export function nestedReset() {
    const holder = { m: function () { function inner() { return this; } return inner(); } };
    return holder.m();
  }
  export function afterAwait() {
    const holder = { m: async function () { await null; return this; } };
    return holder.m().then((value: unknown) => value === holder);
  }
  export function applyArrayLike() { return sum.apply(null, { length: 2, 0: 1, 1: 2 }); }
  export function applyObjectLength() { return self.apply(null, { length: { valueOf: () => 0 } }); }
  export function applyPrimitive() {
    try { self.apply(null, 5); return "ran"; } catch (error) { return error instanceof TypeError; }
  }
  export function applyRevoked(list: unknown) {
    try { self.apply(null, list); return "ran"; } catch (error) { return error instanceof TypeError; }
  }
  export function hostRevoked() {
    try { revokedResult(); return "ran"; } catch (error) { return error instanceof TypeError; }
  }
  export function flatMapRevoked(list: unknown) {
    try { [1].flatMap(() => list); return "ran"; } catch (error) { return error instanceof TypeError; }
  }
  export function thisArgOf(method: string, r: unknown) {
    let seen: unknown = "unset";
    [1][method](function () { seen = this; return true; }, r);
    return seen;
  }
  export function hostBound(fixed: unknown, r: unknown) { return applyWith(self.bind(fixed), r); }
  export function hostEvaluatorReceiver() { return applyWithEvaluator(self); }
  export function deepBind() {
    let g = self.bind(7);
    for (let i = 0; i < 20000; i++) g = g.bind(null);
    return g();
  }
`;

const VALUES = {
  applyWith: (cb: Function, r: unknown): unknown => Reflect.apply(cb, r, []),
  applyWithEvaluator: (cb: Function): unknown => Reflect.apply(cb, Function, []),
  revokedResult: (): unknown => revoked(),
};

function revoked(): unknown {
  const { proxy, revoke } = Proxy.revocable([], {});
  revoke();
  return proxy;
}

describe("relaxed receivers", () => {
  test("receivers bind as in strict-mode module code", async () => {
    const harness = await relaxedHarness(SOURCE, VALUES);
    const r = { tag: "r" };
    try {
      expect(harness.invoke("moduleThis")).toEqual([undefined, undefined]);
      expect(harness.invoke("member")).toBe(true);
      expect(harness.invoke("indexed")).toBe(true);
      expect(harness.invoke("detached")).toBeUndefined();
      expect(harness.invoke("arrowInside")).toBe(true);
      expect(harness.invoke("viaCall", r)).toEqual([r, 3]);
      expect(harness.invoke("viaApply", r)).toEqual([r, 3]);
      expect(harness.invoke("applyNullArgs", r)).toBe(r);
      expect(harness.invoke("viaBind", r)).toEqual([r, 3]);
      expect(harness.invoke("boundKeepsReceiver", r)).toBe(true);
      expect(harness.invoke("boundShape")).toEqual(["bound sum", 1, "bound bound sum", 1, 5]);
      expect(harness.invoke("primitiveReceiver")).toEqual(["number", 1]);
      expect(harness.invoke("forEachThisArg")).toBe(3);
      expect(harness.invoke("mapThisArg", r)).toEqual([r, r]);
      expect(harness.invoke("defaultParam", r)).toBe(true);
      expect(harness.invoke("optionalMember")).toBe(true);
      expect(harness.invoke("commaDetached")).toBeUndefined();
      expect(harness.invoke("nestedReset")).toBeUndefined();
      expect(await harness.invoke("afterAwait")).toBe(true);
    } finally {
      harness.instance.dispose();
    }
  });

  test("a host function's receiver reaches a this-using callback; an arrow keeps its own", async () => {
    const harness = await relaxedHarness(SOURCE, VALUES);
    const r = { tag: "r" };
    try {
      expect(harness.invoke("hostReceiver", r)).toBe(r);
      expect(harness.invoke("hostArrowReceiver", r)).toBeUndefined();
    } finally {
      harness.instance.dispose();
    }
  });

  test.each(["filter", "find", "findIndex", "some", "every", "flatMap"])(
    "%s passes its thisArg as the callback's receiver",
    async (method) => {
      const harness = await relaxedHarness(SOURCE, VALUES);
      const r = { tag: "r" };
      try {
        expect(harness.invoke("thisArgOf", method, r)).toBe(r);
      } finally {
        harness.instance.dispose();
      }
    },
  );

  test("apply takes an array-like and refuses an object length; a primitive or revoked list, or a revoked host result, throws a catchable TypeError", async () => {
    const harness = await relaxedHarness(SOURCE, VALUES);
    try {
      expect(harness.invoke("applyArrayLike")).toEqual([null, 3]);
      expect(() => harness.invoke("applyObjectLength")).toThrowError(
        expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
      );
      expect(harness.invoke("applyPrimitive")).toBe(true);
      expect(harness.invoke("applyRevoked", revoked())).toBe(true);
      expect(harness.invoke("flatMapRevoked", revoked())).toBe(true);
      // A host call returning a revoked Proxy throws catchably, before the result enters.
      expect(harness.invoke("hostRevoked")).toBe(true);
    } finally {
      harness.instance.dispose();
    }
  });

  test("an exposed bound function ignores the host's receiver; a realm evaluator receiver refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    const harness = await relaxedHarness(SOURCE, VALUES);
    try {
      const fixed = { tag: "fixed" };
      expect(harness.invoke("hostBound", fixed, { tag: "r" })).toBe(fixed);
      expect(() => harness.invoke("hostEvaluatorReceiver")).toThrowError(
        expect.objectContaining({ code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME" }),
      );
    } finally {
      harness.instance.dispose();
    }
  });

  test("binding a bound function flattens: 20000 rebinds call in one hop", async () => {
    const harness = await relaxedHarness(SOURCE, VALUES);
    try {
      expect(harness.invoke("deepBind")).toBe(7);
    } finally {
      harness.instance.dispose();
    }
  });

  test("the strict evaluator keeps refusing this", async () => {
    const harness = await relaxedHarness(
      "export function self() { return this; }",
      {},
      {
        relaxed: false,
      },
    );
    try {
      expect(() => harness.invoke("self")).toThrowError(
        expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID", nodeKind: "This" }),
      );
    } finally {
      harness.instance.dispose();
    }
  });
});
