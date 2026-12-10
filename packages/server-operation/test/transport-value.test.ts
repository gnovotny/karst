/**
 * Transport value validation, deep freeze, typed refusals.
 * Single fail-closed walker authority (transport-walk).
 */
import { describe, expect, it } from "vitest";

import {
  StructuralCopyCycleError,
  StructuralCopyError,
  deepFreezeTransport,
  structuralCopyAndFreeze,
  validateTransportTuple,
  validateTransportValue,
  walkTransportValue,
  type TransportValueContract,
} from "../src/index";
import { mintServerFunctionRef } from "../src/host-surface";

function assertOk<T extends { ok: boolean }>(r: T): asserts r is T & { ok: true } {
  expect(r.ok).toBe(true);
}

describe("validateTransportValue", () => {
  it("accepts and freezes primitives and plain objects", () => {
    const contract: TransportValueContract = {
      kind: "object",
      fields: {
        title: { kind: "string" },
        n: { kind: "number" },
        ok: { kind: "boolean" },
        missing: { kind: "null" },
      },
      optional: ["missing"],
    };
    const r = validateTransportValue({ title: "hi", n: 1, ok: true }, contract);
    assertOk(r);
    expect(Object.isFrozen(r.value)).toBe(true);
    expect(r.value).toEqual({ title: "hi", n: 1, ok: true });
  });

  it("returns typed validation failure without diagnostic codes", () => {
    const r = validateTransportValue("x", { kind: "number" });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected failure");
    expect(r.failure.reason).toBe("type-mismatch");
    expect(r.failure).not.toHaveProperty("code");
  });

  it("refuses true cycles", () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj["self"] = obj;
    const r = validateTransportValue(obj, {
      kind: "object",
      fields: {
        a: { kind: "number" },
        self: { kind: "object", fields: { a: { kind: "number" } } },
      },
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected failure");
    expect(r.failure.reason).toBe("cycle");
  });

  it("A'-Imp3: accepts diamond shared substructure (not a cycle)", () => {
    const shared = { n: 1 };
    const diamond = { x: shared, y: shared };
    const r = validateTransportValue(diamond, {
      kind: "object",
      fields: {
        x: { kind: "object", fields: { n: { kind: "number" } } },
        y: { kind: "object", fields: { n: { kind: "number" } } },
      },
    });
    assertOk(r);
    expect(r.value).toEqual({ x: { n: 1 }, y: { n: 1 } });
  });

  it("A'-Imp3: accepts repeated array element (shared, non-cyclic)", () => {
    const shared = { n: 2 };
    const r = validateTransportValue([shared, shared], {
      kind: "array",
      element: { kind: "object", fields: { n: { kind: "number" } } },
    });
    assertOk(r);
    expect(r.value).toEqual([{ n: 2 }, { n: 2 }]);
  });

  it("refuses server function refs / capabilities", () => {
    const ref = mintServerFunctionRef({ callableId: "x", version: "1" });
    const r = validateTransportValue(ref, {
      kind: "object",
      fields: {},
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected failure");
    expect(r.failure.reason).toMatch(/capability|ref|type|mutable/);
  });

  it("refuses signal-shaped objects (function values → unsupported via walker)", () => {
    const signal = { peek: () => 1, subscribe: () => () => {} };
    const r = validateTransportValue(signal, {
      kind: "object",
      fields: {},
    });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("expected failure");
    // Walker is sole structural authority: function properties refuse as
    // unsupported-value before domain signal labeling.
    expect(r.failure.reason).toMatch(/unsupported|signal|mutable/);
  });

  it("refuses a Date under a string contract and Map under an object contract", () => {
    expect(validateTransportValue(new Date(), { kind: "string" }).ok).toBe(false);
    const r = validateTransportValue(new Map(), {
      kind: "object",
      fields: {},
    });
    expect(r.ok).toBe(false);
  });

  it("accepts domain union alternatives as valid values (not faults)", () => {
    const contract: TransportValueContract = {
      kind: "union",
      variants: [
        {
          kind: "object",
          fields: {
            ok: { kind: "literal", value: true },
            id: { kind: "string" },
          },
        },
        {
          kind: "object",
          fields: {
            ok: { kind: "literal", value: false },
            reason: { kind: "literal", value: "not-found" },
          },
        },
      ],
    };
    const missing = validateTransportValue({ ok: false, reason: "not-found" }, contract);
    expect(missing.ok).toBe(true);
  });

  it("validates exact argument tuples", () => {
    const ok = validateTransportTuple([{ title: "a" }], {
      elements: [{ kind: "object", fields: { title: { kind: "string" } } }],
    });
    expect(ok.ok).toBe(true);
    const bad = validateTransportTuple([], {
      elements: [{ kind: "string" }],
    });
    expect(bad.ok).toBe(false);
  });

  it("validates and snapshots values with the generic canonical contract", () => {
    const input = { title: "task", nested: [1, true, null] };
    const result = validateTransportValue(input, { kind: "canonical" });

    assertOk(result);
    expect(result.value).toEqual(input);
    expect(result.value).not.toBe(input);
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen((result.value as { nested: unknown[] }).nested)).toBe(true);
    const date = new Date(123);
    const dated = validateTransportValue(date, { kind: "canonical" });
    assertOk(dated);
    expect(dated.value).toBeInstanceOf(Date);
    expect(dated.value).not.toBe(date);
    date.setTime(0);
    expect((dated.value as Date).getTime()).toBe(123);
  });

  it("allows a final unannotated server argument to carry native form values", () => {
    const form = new FormData();
    form.append("title", "task");
    const formResult = validateTransportTuple([form], {
      elements: [{ kind: "server-function-argument" }],
    });
    assertOk(formResult);
    const receivedForm = (formResult.value as readonly unknown[])[0];
    expect(receivedForm).toBeInstanceOf(FormData);
    expect(receivedForm).not.toBe(form);

    const params = new URLSearchParams({ title: "task" });
    const paramsResult = validateTransportTuple([params], {
      elements: [{ kind: "server-function-argument" }],
    });
    assertOk(paramsResult);
    const receivedParams = (paramsResult.value as readonly unknown[])[0];
    expect(receivedParams).toBeInstanceOf(URLSearchParams);
    expect(receivedParams).not.toBe(params);
  });

  it("snapshots native form bodies against their exact callable contracts", () => {
    const input = new FormData();
    input.append("title", "first");
    input.append("title", "second");
    const result = validateTransportTuple([input], {
      elements: [{ kind: "form-data" }],
    });

    assertOk(result);
    const received = (result.value as readonly unknown[])[0];
    expect(received).toBeInstanceOf(FormData);
    expect(received).not.toBe(input);
    expect([...(received as FormData)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);

    const params = new URLSearchParams([
      ["title", "third"],
      ["title", "fourth"],
    ]);
    const searchResult = validateTransportTuple([params], {
      elements: [{ kind: "url-search-params" }],
    });
    assertOk(searchResult);
    const receivedParams = (searchResult.value as readonly unknown[])[0];
    expect(receivedParams).toBeInstanceOf(URLSearchParams);
    expect(receivedParams).not.toBe(params);
    expect([...(receivedParams as URLSearchParams)]).toEqual([
      ["title", "third"],
      ["title", "fourth"],
    ]);
  });

  it("deepFreezeTransport freezes nested structures", () => {
    const v = deepFreezeTransport({ a: { b: [1, { c: 2 }] } });
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen((v as { a: object }).a)).toBe(true);
  });

  it("treats prototype-inherited names as unknown fields (not declared)", () => {
    const contract: TransportValueContract = {
      kind: "object",
      fields: { title: { kind: "string" } },
    };
    const r = validateTransportValue({ title: "a", toString: "evil", constructor: 1 }, contract);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.failure.reason).toBe("unknown-field");
      expect(r.failure.path).toBeDefined();
    }
  });

  it("requires an own __proto__ contract field and never changes Object.prototype", () => {
    const polluted = Object.prototype as { evil?: unknown };
    const before = polluted.evil;

    // Input carrying __proto__ as own key against a title-only contract.
    const unknown = validateTransportValue(
      JSON.parse('{"title":"a","__proto__":{"evil":true}}') as unknown,
      { kind: "object", fields: { title: { kind: "string" } } },
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.failure.reason).toBe("unknown-field");

    // A computed own field is data; object-literal prototype syntax is not.
    const declared = validateTransportValue(
      JSON.parse('{"title":"a","__proto__":"x"}') as unknown,
      {
        kind: "object",
        fields: {
          title: { kind: "string" },
          ["__proto__"]: { kind: "string" },
        },
      },
    );
    expect(declared).toEqual({ ok: true, value: JSON.parse('{"title":"a","__proto__":"x"}') });
    expect(polluted.evil).toBe(before);
  });

  it("refuses symbol and non-enumerable own keys (JSON-only contract)", () => {
    const withSym: Record<string, unknown> = { title: "a" };
    Object.defineProperty(withSym, Symbol("s"), { value: 1, enumerable: true });
    const r1 = validateTransportValue(withSym, {
      kind: "object",
      fields: { title: { kind: "string" } },
    });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.failure.reason).toBe("unsupported-value");

    const withHidden: Record<string, unknown> = { title: "a" };
    Object.defineProperty(withHidden, "secret", {
      value: 1,
      enumerable: false,
    });
    const r2 = validateTransportValue(withHidden, {
      kind: "object",
      fields: { title: { kind: "string" } },
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.failure.reason).toBe("unsupported-value");
  });
});

describe("structuralCopyAndFreeze (A″-Imp)", () => {
  it("throws StructuralCopyCycleError on true cycles (no stack overflow)", () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj["self"] = obj;
    expect(() => structuralCopyAndFreeze(obj)).toThrow(StructuralCopyCycleError);
    try {
      structuralCopyAndFreeze(obj);
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(StructuralCopyCycleError);
      expect((err as StructuralCopyCycleError).code).toBe("structural-copy-cycle");
    }
  });

  it("throws on cyclic array graphs", () => {
    const arr: unknown[] = [1];
    arr.push(arr);
    expect(() => structuralCopyAndFreeze(arr)).toThrow(StructuralCopyCycleError);
  });

  it("accepts shared non-cyclic DAG (diamond) without treating as cycle", () => {
    const shared = { n: 1 };
    const diamond = { x: shared, y: shared };
    const out = structuralCopyAndFreeze(diamond) as {
      x: { n: number };
      y: { n: number };
    };
    expect(out).toEqual({ x: { n: 1 }, y: { n: 1 } });
    expect(Object.isFrozen(out)).toBe(true);
    expect(Object.isFrozen(out.x)).toBe(true);
    expect(Object.isFrozen(out.y)).toBe(true);
    // Independent copies of shared node.
    expect(out.x).not.toBe(out.y);
  });

  it("deep-copies nested objects and arrays of objects", () => {
    const child = { id: "c1" };
    const items = [{ n: 1 }, { n: 2 }];
    const src = { child, items, tag: "v" };
    const out = structuralCopyAndFreeze(src) as typeof src;
    child.id = "mutated";
    items[0]!.n = 99;
    expect(out).toEqual({
      child: { id: "c1" },
      items: [{ n: 1 }, { n: 2 }],
      tag: "v",
    });
    expect(Object.isFrozen(out.child)).toBe(true);
    expect(Object.isFrozen(out.items)).toBe(true);
    expect(Object.isFrozen(out.items[0])).toBe(true);
  });

  it("transparent Proxy-of-plain-object is NOT portably detected (residual risk)", () => {
    // Documented residual: portable walker cannot see transparent Proxy.
    // Optional isExotic hook can refuse on trusted host/Node path.
    const proxied = new Proxy({ a: 1 }, {});
    const portable = walkTransportValue(proxied);
    expect(portable.ok).toBe(true);
    // With injected engine detector, refuse as exotic.
    const withHook = walkTransportValue(proxied, [], {
      isExotic: () => true,
    });
    expect(withHook.ok).toBe(false);
    if (withHook.ok) throw new Error("expected exotic");
    expect(withHook.reason).toBe("exotic");
    expect(() => structuralCopyAndFreeze(proxied, { isExotic: () => true })).toThrow(
      StructuralCopyError,
    );
  });

  it("runs the host exotic detector before reflecting on an object", () => {
    let trapCount = 0;
    const proxied = new Proxy(
      {},
      {
        getPrototypeOf() {
          trapCount += 1;
          return Object.prototype;
        },
        ownKeys() {
          trapCount += 1;
          return [];
        },
        getOwnPropertyDescriptor() {
          trapCount += 1;
          return undefined;
        },
      },
    );

    const walked = walkTransportValue(proxied, [], {
      isExotic: () => true,
    });
    expect(walked).toEqual({ ok: false, reason: "exotic" });
    expect(trapCount).toBe(0);
  });

  it("refuses Map / Set / invalid Date / class instance / function / accessor / array extras", () => {
    class Foo {
      x = 1;
    }
    for (const exotic of [new Map([["k", 1]]), new Set([1]), new Date(NaN), new Foo(), () => 1]) {
      expect(() => structuralCopyAndFreeze(exotic)).toThrow(StructuralCopyError);
      try {
        structuralCopyAndFreeze(exotic);
        expect.unreachable("should throw");
      } catch (err) {
        expect((err as StructuralCopyError).code).toBe("structural-copy-exotic");
      }
    }
    // Accessor descriptors.
    const withAccessor: Record<string, unknown> = {};
    Object.defineProperty(withAccessor, "x", {
      get: () => 1,
      enumerable: true,
    });
    expect(() => structuralCopyAndFreeze(withAccessor)).toThrow(StructuralCopyError);
    // Extra own properties on arrays.
    const arr: unknown[] = [1];
    Object.defineProperty(arr, "extra", { value: 2, enumerable: true });
    expect(() => structuralCopyAndFreeze(arr)).toThrow(StructuralCopyError);
  });

  it("plain nested/array/DAG still succeed", () => {
    const shared = { n: 1 };
    const plain = { arr: [1, { x: 2 }], dag: { a: shared, b: shared } };
    const out = structuralCopyAndFreeze(plain) as typeof plain;
    expect(out).toEqual({
      arr: [1, { x: 2 }],
      dag: { a: { n: 1 }, b: { n: 1 } },
    });
    expect(Object.isFrozen(out.arr)).toBe(true);
  });

  it("validate and copy share the same walker refusal set", () => {
    const withAccessor: Record<string, unknown> = { title: "a" };
    Object.defineProperty(withAccessor, "bad", {
      get: () => 1,
      enumerable: true,
    });
    const v = validateTransportValue(withAccessor, {
      kind: "object",
      fields: { title: { kind: "string" } },
    });
    expect(v.ok).toBe(false);
    expect(() => structuralCopyAndFreeze(withAccessor)).toThrow(StructuralCopyError);
  });

  it("refuses array subclasses and inherited sparse indices", () => {
    class SubArray<T> extends Array<T> {
      override map<U>(_callback: (value: T, index: number, array: T[]) => U): U[] {
        return ["substituted" as unknown as U];
      }
    }

    const subclass = new SubArray<string>();
    subclass.push("original");
    const subclassWalk = walkTransportValue(subclass);
    expect(subclassWalk.ok).toBe(false);
    if (!subclassWalk.ok) expect(subclassWalk.reason).toBe("exotic");
    expect(() => structuralCopyAndFreeze(subclass)).toThrow(StructuralCopyError);

    const sparse: string[] = [];
    sparse.length = 1;
    Object.setPrototypeOf(sparse, { 0: "inherited" });
    const sparseWalk = walkTransportValue(sparse);
    expect(sparseWalk.ok).toBe(false);
    if (!sparseWalk.ok) expect(sparseWalk.reason).toBe("exotic");
    const validated = validateTransportTuple(sparse, {
      elements: [{ kind: "string" }],
    });
    expect(validated.ok).toBe(false);
  });

  it("refuses non-canonical and out-of-range array index properties", () => {
    const outOfRange = ["kept"] as unknown[];
    Object.defineProperty(outOfRange, "4294967295", {
      value: "discarded",
      enumerable: true,
      configurable: true,
    });
    const walked = walkTransportValue(outOfRange);
    expect(walked.ok).toBe(false);
    if (!walked.ok) expect(walked.reason).toBe("exotic");

    const nonCanonical = ["kept"] as unknown[];
    Object.defineProperty(nonCanonical, "01", {
      value: "discarded",
      enumerable: true,
      configurable: true,
    });
    expect(walkTransportValue(nonCanonical).ok).toBe(false);
  });

  it("reflective Proxy traps become typed exotic refusals", () => {
    const throwing = new Proxy(
      { title: "secret" },
      {
        getPrototypeOf() {
          throw new Error("password=hunter2");
        },
      },
    );
    let walked: ReturnType<typeof walkTransportValue> | undefined;
    expect(() => {
      walked = walkTransportValue(throwing);
    }).not.toThrow();
    expect(walked?.ok).toBe(false);
    if (walked && !walked.ok) expect(walked.reason).toBe("exotic");

    const validated = validateTransportValue(throwing, {
      kind: "object",
      fields: { title: { kind: "string" } },
    });
    expect(validated.ok).toBe(false);
    expect(() => structuralCopyAndFreeze(throwing)).toThrow(StructuralCopyError);
  });
});
