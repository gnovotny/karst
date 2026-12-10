import { describe, expect, it } from "vitest";
import { isProxy } from "node:util/types";

import type { TransportValueContract } from "../src/contracts";
import { resultRefusal } from "../src/result-refusal";
import { validateAndFreeze } from "../src/transport-value";

/** The refusal for `value` under `contract`, from the failure the result validator reports. */
function refusalOf(value: unknown, contract: TransportValueContract) {
  const validated = validateAndFreeze(value, contract, { isExotic: isProxy });
  if (validated.ok) throw new Error("expected the validator to refuse");
  return resultRefusal(value, contract, validated.failure, isProxy);
}

const CANONICAL: TransportValueContract = { kind: "canonical" };

describe("resultRefusal names what the path holds", () => {
  it("a declared field the result leaves out is missing, with its declared type", () => {
    const contract: TransportValueContract = {
      kind: "object",
      fields: { rows: { kind: "array", element: { kind: "string" } }, total: { kind: "number" } },
    };
    expect(refusalOf({ rows: [] }, contract)).toEqual({
      path: "result.total",
      type: "missing",
      expected: "number",
    });
  });

  it("a sparse array's hole is a hole", () => {
    // oxlint-disable-next-line no-sparse-arrays
    expect(refusalOf([1, , 3], CANONICAL)).toEqual({ path: "result[1]", type: "hole" });
  });

  it("a non-enumerable property is named as one, not by its value's type", () => {
    const value = { rows: [] as string[] };
    Object.defineProperty(value, "total", { value: 3, enumerable: false });
    expect(refusalOf(value, CANONICAL)).toEqual({
      path: "result.total",
      type: "non-enumerable property",
    });
  });

  it("a symbol-keyed property is a symbol key", () => {
    expect(refusalOf({ [Symbol("tag")]: 1 }, CANONICAL)).toEqual({
      path: 'result["Symbol(tag)"]',
      type: "symbol key",
    });
  });

  it("a nested Map, a Promise and a WeakMap name their built-in type", () => {
    expect(refusalOf({ paid: new Map() }, CANONICAL)).toEqual({ path: "result.paid", type: "Map" });
    expect(refusalOf({ total: Promise.resolve(1) }, CANONICAL)).toEqual({
      path: "result.total",
      type: "Promise",
    });
    expect(refusalOf([new WeakMap()], CANONICAL)).toEqual({ path: "result[0]", type: "WeakMap" });
  });
});
