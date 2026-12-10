import { describe, expect, it } from "vitest";
import {
  validateResultValue,
  validateTransportValue,
  type TransportValueContract,
} from "../src/index";
import { copyAndFreezeTransportValueContract } from "../src/contracts";

const number: TransportValueContract = { kind: "number" };
const string: TransportValueContract = { kind: "string" };
const date: TransportValueContract = { kind: "date" };
const nested: TransportValueContract = {
  kind: "object",
  fields: {
    items: { kind: "array", element: { kind: "object", fields: { count: number } } },
    "0": number,
  },
};

describe("result value validation", () => {
  it("projects array indices as numbers and numeric object keys as strings", () => {
    expect(validateResultValue({ items: [{ count: "wrong" }], "0": 1 }, nested)).toEqual({
      ok: false,
      issues: [{ path: ["items", 0, "count"], expected: "number" }],
    });
    expect(validateResultValue({ items: [], "0": "wrong" }, nested)).toEqual({
      ok: false,
      issues: [{ path: ["0"], expected: "number" }],
    });
  });

  it("projects missing fields, tuple indices, extra fields and root union mismatches", () => {
    expect(validateResultValue({ items: [{}], "0": 1 }, nested)).toEqual({
      ok: false,
      issues: [{ path: ["items", 0, "count"], expected: "number" }],
    });
    expect(
      validateResultValue(["a", "wrong"], { kind: "tuple", elements: [string, number] }),
    ).toEqual({
      ok: false,
      issues: [{ path: [1], expected: "number" }],
    });
    expect(validateResultValue({ extra: 1 }, { kind: "object", fields: {} })).toEqual({
      ok: false,
      issues: [{ path: ["extra"], expected: "no additional field" }],
    });
    expect(validateResultValue(true, { kind: "union", variants: [string, number] })).toEqual({
      ok: false,
      issues: [{ path: [], expected: "string | number" }],
    });
  });

  it("preserves structural failure paths inside unions without executing getters", () => {
    let reads = 0;
    const item = Object.defineProperty({}, "count", {
      enumerable: true,
      get() {
        reads++;
        return 1;
      },
    });
    const contract: TransportValueContract = {
      kind: "union",
      variants: [nested, { kind: "array", element: { kind: "object", fields: { count: number } } }],
    };
    expect(validateResultValue([item], contract)).toEqual({
      ok: false,
      issues: [{ path: [0, "count"], expected: "number" }],
    });
    expect(reads).toBe(0);
  });

  it("accepts optional omission and explicit undefined, and detaches frozen objects and arrays", () => {
    const contract: TransportValueContract = {
      kind: "object",
      fields: { values: { kind: "array", element: number }, note: string },
      optional: ["note"],
    };
    const input = { values: [1, 2], note: undefined };
    const result = validateResultValue(input, contract);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.value).toEqual(input);
    expect(result.value).not.toBe(input);
    expect(Object.isFrozen(result.value)).toBe(true);
    expect(Object.isFrozen(Object.getOwnPropertyDescriptor(result.value, "values")?.value)).toBe(
      true,
    );
    input.values.push(3);
    expect(result.value).toEqual({ values: [1, 2], note: undefined });
    expect(validateResultValue({ values: [] }, contract).ok).toBe(true);
    expect(validateResultValue([undefined], { kind: "array", element: number })).toEqual({
      ok: false,
      issues: [{ path: [0], expected: "number" }],
    });
  });
});

describe("Date transport contracts", () => {
  it("accepts closed Date contract metadata and refuses extra metadata", () => {
    expect(copyAndFreezeTransportValueContract(date)).toEqual({ ok: true, contract: date });
    expect(copyAndFreezeTransportValueContract({ kind: "date", element: number }).ok).toBe(false);
  });

  it("copies finite exact Dates without sharing their mutable internal value", () => {
    const input = new Date(1234);
    const result = validateResultValue(
      { dates: [input] },
      { kind: "object", fields: { dates: { kind: "array", element: date } } },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const dates = Object.getOwnPropertyDescriptor(result.value, "dates")?.value;
    expect(dates[0]).toEqual(input);
    expect(dates[0]).not.toBe(input);
    expect(Object.isFrozen(dates[0])).toBe(true);
    input.setTime(9999);
    expect(dates[0].getTime()).toBe(1234);
  });

  it.each([
    "2026-10-07",
    1234,
    null,
    new Date(NaN),
    new (class extends Date {})(1234),
    Object.assign(new Date(1234), { label: "extra" }),
  ])("refuses invalid or nonexact Date %#", (value) => {
    expect(validateTransportValue(value, date).ok).toBe(false);
    expect(validateResultValue({ at: value }, { kind: "object", fields: { at: date } })).toEqual({
      ok: false,
      issues: [{ path: ["at"], expected: "Date" }],
    });
  });
});
