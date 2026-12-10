import { describe, expect, it } from "vitest";

import { canonicalJson } from "../src/project-semantic-inventory";

/** The definition: a JSON round trip with each object's keys sorted. */
function roundTripCanonicalJson(value: unknown): string {
  const sort = (row: unknown): unknown =>
    Array.isArray(row)
      ? row.map(sort)
      : row !== null && typeof row === "object"
        ? Object.fromEntries(
            Object.entries(row)
              .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
              .map(([key, entry]) => [key, sort(entry)]),
          )
        : row;
  return JSON.stringify(sort(JSON.parse(JSON.stringify(value))));
}

describe("semantic inventory canonical JSON", () => {
  it("writes in one pass the text the JSON round trip gives", () => {
    const shared = { z: 1, a: [1, 2] };
    const values: unknown[] = [
      null,
      0,
      -0,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "text \u2028 \ud800",
      true,
      [],
      {},
      [undefined, () => 1, Symbol("s"), Number.NaN, [1, [2, { b: 1, a: 2 }]]],
      // eslint-disable-next-line no-sparse-arrays
      [1, , 3],
      { b: 1, a: undefined, c: () => 1, d: Symbol("s"), e: null },
      { 10: "ten", 2: "two", b: 1, "01": "lead", 4294967295: "max", 4294967294: "index", a: 2 },
      { Z: 1, a: 1, _: 1, ["\u00e9"]: 1, "": 1 },
      Object.assign(Object.create(null) as object, { y: 1, x: [shared, shared] }),
      ["private-semantic-inventory-leaf-v1", "domain", "owner", "p", [{ row: 1, kind: "k" }]],
      Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          `${index % 3 === 0 ? index : `k${39 - index}`}`,
          index,
        ]),
      ),
    ];
    for (const value of values) expect(canonicalJson(value)).toBe(roundTripCanonicalJson(value));
  });

  it("refuses values that are not plain JSON data", () => {
    const array = Object.assign([1, 2], { toJSON: () => "X" });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const value of [
      { at: new Date(0) },
      [new Map([[1, 2]])],
      { toJSON: () => ({ b: 1, a: 2 }) },
      array,
      { boxed: Object(1) as unknown },
      undefined,
      1n,
    ])
      expect(() => canonicalJson(value)).toThrow(TypeError);
    expect(() => canonicalJson(cyclic)).toThrow(RangeError);
  });
});
