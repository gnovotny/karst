/**
 * One domain-separated canonical codec; insertion-order independence.
 */
import { describe, expect, it } from "vitest";

import {
  CODEC_DOMAIN_TUPLE,
  CODEC_DOMAIN_UNIT,
  CODEC_DOMAIN_VALUE,
  ENCODED_UNIT_RESULT,
  REVALIDATE_SELECTION_LIMIT,
  decodeOperationResponse,
  decodeOperationResult,
  decodeTransportTuple,
  decodeTransportValue,
  encodeOperationResponse,
  encodeOperationResult,
  encodeTransportTuple,
  encodeTransportValue,
  encodeValidatedTuple,
  encodeValidatedValue,
} from "../src/index";
import * as publicSurface from "../src/index";

describe("canonical codec", () => {
  it("snapshots finite Dates with an exact, collision-free canonical inverse", () => {
    const date = new Date(1791936000123);
    const lookalike = ["date", date.getTime()];
    const encoded = encodeTransportValue({ date, lookalike });
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw new Error("expected dated transport");
    date.setTime(0);
    const decoded = decodeTransportValue(encoded.encoded);
    if (!decoded.ok) throw new Error("expected dated inverse");
    const value = decoded.value as { date: Date; lookalike: unknown };
    expect(value.date).toBeInstanceOf(Date);
    expect(value.date.getTime()).toBe(1791936000123);
    expect(value.lookalike).toEqual(lookalike);
    expect(encodeTransportValue(value)).toEqual(encoded);
    value.date.setTime(1);
    const again = decodeTransportValue(encoded.encoded);
    expect(again.ok && (again.value as { date: Date }).date.getTime()).toBe(1791936000123);
    const form = new FormData();
    form.append("title", "task");
    const tuple = encodeTransportTuple([new Date(-123), form]);
    if (!tuple.ok) throw new Error("expected dated native tuple");
    const restored = decodeTransportTuple(tuple.encoded);
    expect(restored.ok && (restored.value as [Date, FormData])[0].getTime()).toBe(-123);
    expect(restored.ok && [...(restored.value as [Date, FormData])[1]]).toEqual([
      ["title", "task"],
    ]);
  });

  it("refuses invalid, subclassed, decorated and forged Dates without calling authored methods", () => {
    class DerivedDate extends Date {}
    const decorated = Object.assign(new Date(0), { note: "must not disappear" });
    const accessor = Object.defineProperty(new Date(0), "extra", {
      get() {
        throw new Error("must not run");
      },
    });
    for (const date of [
      new Date(NaN),
      new DerivedDate(0),
      decorated,
      accessor,
      Object.create(Date.prototype),
    ]) {
      expect(encodeTransportValue(date).ok).toBe(false);
    }
    for (const body of [
      '["date",1.5]',
      '["date",8640000000000001]',
      '["date",null]',
      '["date",0,1]',
      '["value",0]',
      '["array",[["date",0],["unknown",0]]]',
    ]) {
      expect(decodeTransportValue(`${CODEC_DOMAIN_VALUE}/dated\n${body}`).ok).toBe(false);
    }
  });
  it("domain-separates values from tuples", () => {
    const v = encodeTransportValue([1, 2]);
    const t = encodeTransportTuple([1, 2]);
    expect(v.ok && t.ok).toBe(true);
    if (v.ok && t.ok) {
      expect(v.encoded.startsWith(CODEC_DOMAIN_VALUE)).toBe(true);
      expect(t.encoded.startsWith(CODEC_DOMAIN_TUPLE)).toBe(true);
      expect(v.encoded).not.toBe(t.encoded);
      // A value encoding cannot decode as a tuple.
      expect(decodeTransportTuple(v.encoded).ok).toBe(false);
      expect(decodeTransportValue(t.encoded).ok).toBe(false);
    }
  });

  it("is insertion-order independent for object properties", () => {
    const a = encodeTransportValue({ b: 1, a: 2 });
    const b = encodeTransportValue({ a: 2, b: 1 });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.encoded).toBe(b.encoded);
    }
    const nested = encodeTransportValue({ z: 1, a: { y: 2, x: 3 } });
    expect(nested.ok).toBe(true);
    if (!nested.ok) throw new Error("expected nested encode ok");
    expect(nested.encoded).toBe(`${CODEC_DOMAIN_VALUE}\n{"a":{"x":3,"y":2},"z":1}`);
  });

  it("keeps the prevalidated throwing canonicalizer off the public barrel", () => {
    expect(publicSurface).not.toHaveProperty("canonicalize");
  });

  it("round-trips through encode/decode (decode deep-freezes)", () => {
    const payload = { ok: true, items: [1, "x", null], nested: { n: 3 } };
    const enc = encodeTransportValue(payload);
    expect(enc.ok).toBe(true);
    if (!enc.ok) throw new Error("expected encode ok");
    const dec = decodeTransportValue(enc.encoded);
    expect(dec.ok).toBe(true);
    if (!dec.ok) throw new Error("expected decode ok");
    expect(dec.value).toEqual(payload);
    expect(Object.isFrozen(dec.value)).toBe(true);
  });

  it("round-trips native FormData tuple entries without losing duplicate order", () => {
    const form = new FormData();
    form.append("title", "first");
    form.append("title", "second");
    const encoded = encodeTransportTuple([{ ok: false }, form]);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw new Error("expected native tuple encode");

    const decoded = decodeTransportTuple(encoded.encoded);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error("expected native tuple decode");
    const args = decoded.value as readonly unknown[];
    expect(args[0]).toEqual({ ok: false });
    expect(args[1]).toBeInstanceOf(FormData);
    expect([...(args[1] as FormData)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
  });

  it("validates and encodes a FormData tuple through its supplied contract", () => {
    const form = new FormData();
    form.append("title", "first");
    form.append("title", "second");

    const encoded = encodeValidatedTuple([form], [{ kind: "form-data" }]);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw new Error("expected validated native tuple encode");

    const decoded = decodeTransportTuple(encoded.encoded);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error("expected validated native tuple decode");
    const value = (decoded.value as readonly unknown[])[0];
    expect(value).toBeInstanceOf(FormData);
    expect(value).not.toBe(form);
    expect([...(value as FormData)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
  });

  it("validates and encodes a URLSearchParams tuple through its supplied contract", () => {
    const params = new URLSearchParams([
      ["title", "first"],
      ["title", "second"],
    ]);

    const encoded = encodeValidatedTuple([params], [{ kind: "url-search-params" }]);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) throw new Error("expected validated native tuple encode");

    const decoded = decodeTransportTuple(encoded.encoded);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error("expected validated native tuple decode");
    const value = (decoded.value as readonly unknown[])[0];
    expect(value).toBeInstanceOf(URLSearchParams);
    expect(value).not.toBe(params);
    expect([...(value as URLSearchParams)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
  });

  it("accepts only the single canonical encoded body", () => {
    for (const body of [
      '{"b":1,"a":2}',
      '{"a":1,"a":2}',
      ' {"a":1}',
      '{"a":1} ',
      '{"n":1.0}',
      '{"n":1e0}',
    ]) {
      const decoded = decodeTransportValue(`${CODEC_DOMAIN_VALUE}\n${body}`);
      expect(decoded.ok).toBe(false);
      if (!decoded.ok) {
        expect(decoded.failure.reason).toBe("non-canonical-encoding");
      }
    }

    expect(decodeTransportValue(`${CODEC_DOMAIN_VALUE}\n{"a":2,"b":1}`).ok).toBe(true);
    expect(decodeTransportTuple(`${CODEC_DOMAIN_TUPLE}\n[1,2]`).ok).toBe(true);
  });

  it("decode closes grammar — empty body and non-canonical record order refuse", () => {
    expect(decodeTransportValue(`${CODEC_DOMAIN_VALUE}\n`).ok).toBe(false);
    expect(decodeTransportValue(`${CODEC_DOMAIN_VALUE}\n   `).ok).toBe(false);
    const decoded = decodeTransportValue(`${CODEC_DOMAIN_VALUE}\n{"a":1,"__proto__":{"x":1}}`);
    expect(decoded).toMatchObject({ ok: false, failure: { reason: "non-canonical-encoding" } });
    // Tuple domain requires array body.
    expect(decodeTransportTuple(`${CODEC_DOMAIN_TUPLE}\n{}`).ok).toBe(false);
    expect(decodeTransportTuple(`${CODEC_DOMAIN_TUPLE}\nnull`).ok).toBe(false);
  });

  it("refuses true cycles and non-plain objects at encode", () => {
    const cyc: Record<string, unknown> = {};
    cyc["self"] = cyc;
    const cycEnc = encodeTransportValue(cyc);
    expect(cycEnc.ok).toBe(false);
    if (!cycEnc.ok) expect(cycEnc.failure.reason).toBe("cycle");
    expect(encodeTransportValue(new Date(NaN)).ok).toBe(false);
  });

  it("A'-Imp3: encodes diamond shared substructure (not a cycle)", () => {
    const shared = { n: 1 };
    const diamond = { x: shared, y: shared };
    const enc = encodeTransportValue(diamond);
    expect(enc.ok).toBe(true);
    if (enc.ok) {
      // Key-sort JSON duplicates shared leaves.
      expect(enc.encoded).toContain('"x"');
      expect(enc.encoded).toContain('"y"');
      const a = encodeTransportValue({ x: { n: 1 }, y: { n: 1 } });
      expect(a.ok && enc.ok).toBe(true);
      if (a.ok && enc.ok) expect(enc.encoded).toBe(a.encoded);
    }
  });

  it("A'-Imp3: encodes repeated array element", () => {
    const shared = { n: 2 };
    const enc = encodeTransportValue([shared, shared]);
    expect(enc.ok).toBe(true);
    if (enc.ok) {
      const plain = encodeTransportValue([{ n: 2 }, { n: 2 }]);
      expect(plain.ok && enc.ok).toBe(true);
      if (plain.ok && enc.ok) expect(enc.encoded).toBe(plain.encoded);
    }
  });

  it("encodeValidatedValue refuses contract mismatches", () => {
    const r = encodeValidatedValue("nope", { kind: "number" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.failure.reason).toBe("type-mismatch");
      expect(r.failure).not.toHaveProperty("code");
    }
  });

  it("refuses domain-mismatched payloads", () => {
    expect(decodeTransportValue("other-domain\n1").ok).toBe(false);
    expect(decodeTransportTuple(`${CODEC_DOMAIN_VALUE}\n[]`).ok).toBe(false);
  });

  it("preserves own __proto__ data without changing Object.prototype", () => {
    const polluted = Object.prototype as { evil?: unknown };
    const before = polluted.evil;
    const payload = JSON.parse('{"a":1,"__proto__":{"evil":true}}') as Record<string, unknown>;
    const enc = encodeTransportValue(payload);
    expect(enc.ok).toBe(true);
    if (!enc.ok) throw new Error("expected ordinary own data key");
    expect(decodeTransportValue(enc.encoded)).toEqual({ ok: true, value: payload });
    expect(polluted.evil).toBe(before);
  });

  it("array subclasses cannot substitute encoded content", () => {
    class SubArray<T> extends Array<T> {
      override map<U>(_callback: (value: T, index: number, array: T[]) => U): U[] {
        return ["substituted" as unknown as U];
      }
    }
    const value = new SubArray<string>();
    value.push("original");
    const encoded = encodeTransportValue(value);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) expect(encoded.failure.reason).toBe("mutable-host-object");
  });

  it("non-canonical array properties and negative zero refuse", () => {
    const array = ["kept"] as unknown[];
    Object.defineProperty(array, "4294967295", {
      value: "discarded",
      enumerable: true,
      configurable: true,
    });
    const indexed = encodeTransportValue(array);
    expect(indexed.ok).toBe(false);
    if (!indexed.ok) expect(indexed.failure.reason).toBe("mutable-host-object");

    const negativeZero = encodeTransportValue(-0);
    expect(negativeZero.ok).toBe(false);
    if (!negativeZero.ok) {
      expect(negativeZero.failure.reason).toBe("unsupported-value");
    }
  });

  it("reflective Proxy traps return typed codec failure", () => {
    const throwing = new Proxy(
      { a: 1 },
      {
        getPrototypeOf() {
          throw new Error("password=hunter2");
        },
      },
    );
    let encoded: ReturnType<typeof encodeTransportValue> | undefined;
    expect(() => {
      encoded = encodeTransportValue(throwing);
    }).not.toThrow();
    expect(encoded?.ok).toBe(false);
    if (encoded && !encoded.ok) {
      expect(encoded.failure.reason).toBe("mutable-host-object");
    }
  });

  it("does not classify hostile exception text as a codec reason", () => {
    let descriptorReads = 0;
    const spoofing = new Proxy(
      { a: 1 },
      {
        getOwnPropertyDescriptor(target, key) {
          descriptorReads += 1;
          if (descriptorReads > 3) {
            throw new Error("canonicalize: cycle");
          }
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );
    const encoded = encodeTransportValue(spoofing);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) {
      expect(encoded.failure.reason).toBe("encode-failed");
    }
  });
});

describe("operation result codec", () => {
  it("encodes top-level undefined as the fixed unit, distinct from null", () => {
    expect(ENCODED_UNIT_RESULT).toBe(`${CODEC_DOMAIN_UNIT}\n`);
    expect(CODEC_DOMAIN_UNIT).not.toBe(CODEC_DOMAIN_VALUE);
    expect(encodeOperationResult(undefined)).toEqual({
      ok: true,
      encoded: ENCODED_UNIT_RESULT,
    });
    expect(encodeOperationResult(null)).toEqual({
      ok: true,
      encoded: `${CODEC_DOMAIN_VALUE}\nnull`,
    });
    expect(decodeOperationResult(ENCODED_UNIT_RESULT)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(decodeOperationResult(`${CODEC_DOMAIN_VALUE}\nnull`)).toEqual({
      ok: true,
      value: null,
    });
    // The value domain alone never admits the unit bytes.
    expect(decodeTransportValue(ENCODED_UNIT_RESULT).ok).toBe(false);
  });

  it("decodes pre-change value-domain results unchanged", () => {
    for (const [encoded, value] of [
      [`${CODEC_DOMAIN_VALUE}\n{"id":"t1","ok":true}`, { id: "t1", ok: true }],
      [`${CODEC_DOMAIN_VALUE}\nfalse`, false],
      [`${CODEC_DOMAIN_VALUE}\n""`, ""],
    ] as const) {
      expect(decodeOperationResult(encoded)).toEqual({ ok: true, value });
      expect(encodeOperationResult(value)).toEqual({ ok: true, encoded });
    }
  });

  it("refuses undefined array slots and any non-exact unit spelling", () => {
    for (const value of [[undefined], { value: [undefined] }]) {
      expect(encodeOperationResult(value)).toMatchObject({
        ok: false,
        failure: { reason: "unsupported-value" },
      });
    }
    for (const encoded of [
      `${CODEC_DOMAIN_UNIT}\nnull`,
      `${CODEC_DOMAIN_UNIT}\n `,
      CODEC_DOMAIN_UNIT,
      `${CODEC_DOMAIN_VALUE}\n`,
    ]) {
      expect(decodeOperationResult(encoded).ok, encoded).toBe(false);
    }
  });

  it("wraps a result with its response selection only when one is present", () => {
    const value = { id: "t1", ok: true };
    const plain = encodeOperationResult(value);
    if (!plain.ok) throw new Error("fixture must encode");
    // Omitted keeps today's bytes, for a value and for the unit result.
    expect(encodeOperationResponse(value, undefined)).toEqual(plain);
    expect(encodeOperationResponse(undefined, undefined)).toEqual({
      ok: true,
      encoded: ENCODED_UNIT_RESULT,
    });
    expect(decodeOperationResponse(plain.encoded)).toEqual({ ok: true, value });
    for (const revalidate of [
      "",
      "*",
      "orders[1],customers",
      "x".repeat(REVALIDATE_SELECTION_LIMIT),
      "tab\tlatin\u00e9\u0080",
    ]) {
      for (const result of [value, undefined, null]) {
        const encoded = encodeOperationResponse(result, { revalidate });
        if (!encoded.ok) throw new Error("expected response encoding");
        expect(encoded.encoded.startsWith("karst.server-operation.v1/response\n")).toBe(true);
        expect(decodeOperationResponse(encoded.encoded)).toEqual({
          ok: true,
          value: result,
          revalidate,
        });
        // Existing consumers read the inner value only.
        expect(decodeOperationResult(encoded.encoded)).toEqual({ ok: true, value: result });
      }
    }
    const dated = encodeOperationResponse({ at: new Date(0) }, { revalidate: "orders" });
    if (!dated.ok) throw new Error("expected dated response encoding");
    const decoded = decodeOperationResponse(dated.encoded);
    expect(decoded.ok && (decoded.value as { at: Date }).at.getTime()).toBe(0);
  });

  it("carries a thrown redirect with a unit result and refuses one Router could not follow", () => {
    for (const metadata of [
      { redirect: { status: 302, location: "/about" } },
      { redirect: { status: 308, location: "https://example.test/x?y=1#z" }, revalidate: "" },
      { redirect: { status: 303, location: "about" }, revalidate: "orders" },
    ]) {
      const encoded = encodeOperationResponse(undefined, metadata);
      if (!encoded.ok) throw new Error("expected redirect encoding");
      expect(decodeOperationResponse(encoded.encoded)).toEqual({
        ok: true,
        value: undefined,
        ...metadata,
      });
      expect(decodeOperationResult(encoded.encoded)).toEqual({ ok: true, value: undefined });
    }
    // A redirect carries no value; its status is a masked redirect status and its target http(s).
    for (const [value, redirect] of [
      [1, { status: 302, location: "/about" }],
      [undefined, { status: 200, location: "/about" }],
      [undefined, { status: 302, location: "" }],
      [undefined, { status: 302, location: "javascript:alert(1)" }],
      [undefined, { status: 302, location: "/a\u0001" }],
      [undefined, { status: 302, location: `/${"x".repeat(REVALIDATE_SELECTION_LIMIT)}` }],
    ] as const) {
      expect(encodeOperationResponse(value, { redirect }), JSON.stringify(redirect)).toMatchObject({
        ok: false,
        failure: { reason: "redirect-response" },
      });
    }
    const domain = "karst.server-operation.v1/response";
    const unit = JSON.stringify(ENCODED_UNIT_RESULT);
    const value = JSON.stringify(`${CODEC_DOMAIN_VALUE}\n1`);
    for (const encoded of [
      `${domain}\n{"redirect":{"location":"/about","status":302},"result":${value}}`,
      `${domain}\n{"redirect":{"location":"/about","status":200},"result":${unit}}`,
      `${domain}\n{"redirect":{"location":"/about"},"result":${unit}}`,
      `${domain}\n{"redirect":{"extra":1,"location":"/about","status":302},"result":${unit}}`,
      `${domain}\n{"redirect":"302 /about","result":${unit}}`,
    ]) {
      expect(decodeOperationResponse(encoded).ok, encoded).toBe(false);
    }
  });

  it("refuses an unemittable selection and every non-canonical or nested response spelling", () => {
    // Over the limit, or a character Node's setHeader refuses although Headers accepts it.
    const unemittable = [
      "x".repeat(REVALIDATE_SELECTION_LIMIT + 1),
      "orders\u0001",
      "orders\u007f",
      "orders\n",
      "orders\u0100",
    ];
    for (const revalidate of unemittable) {
      expect(encodeOperationResponse(1, { revalidate }), JSON.stringify(revalidate)).toMatchObject({
        ok: false,
        failure: { reason: "revalidate-selection" },
      });
    }
    const domain = "karst.server-operation.v1/response";
    const inner = JSON.stringify(`${CODEC_DOMAIN_VALUE}\n1`);
    const nested = JSON.stringify(`${domain}\n{"result":${inner},"revalidate":"a"}`);
    for (const encoded of [
      `${domain}\n{"revalidate":"a","result":${inner}}`,
      `${domain}\n{"result":${inner}}`,
      `${domain}\n{"result":${inner},"revalidate":"a","extra":1}`,
      `${domain}\n{"result":${inner},"revalidate":1}`,
      `${domain}\n{"result":"${CODEC_DOMAIN_VALUE}","revalidate":"a"}`,
      `${domain}\n{"result":${nested},"revalidate":"a"}`,
      ...unemittable.map(
        (revalidate) => `${domain}\n{"result":${inner},"revalidate":${JSON.stringify(revalidate)}}`,
      ),
      `${domain}/dated\n{"result":${inner},"revalidate":"a"}`,
    ]) {
      expect(decodeOperationResponse(encoded).ok, encoded).toBe(false);
      expect(decodeOperationResult(encoded).ok, encoded).toBe(false);
    }
  });
});
