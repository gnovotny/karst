import { expect, test } from "vitest";
import { abstractValueKeyForTest, MAX_CANONICAL_KEY_LEN, MAX_ABS_DEPTH } from "../src/analyze";

type Value = Parameters<typeof abstractValueKeyForTest>[0];
const bottom: Value = { t: "bottom" };
const read: Value = { t: "cap", path: ["db", "read"], tier: "exact" };
const write: Value = { t: "cap", path: ["db", "write"], tier: "exact" };
function record(
  entries: readonly (readonly [string, Value])[],
  shape: "object" | "array" = "object",
): Value {
  return { t: "struct", fields: new Map(entries), complete: true, residual: bottom, shape };
}
function repeated(depth: number): Value {
  return depth === 0
    ? { ...read }
    : record(Array.from({ length: 8 }, (_, i) => [String(i), repeated(depth - 1)]));
}

test("a finite repeated value tree keeps an exact compact key", () => {
  // 4,096 authority leaves fit the node/depth bounds; their expanded tuple
  // tree formerly exceeded the 65,536-character key limit.
  const key = abstractValueKeyForTest(repeated(4));
  expect(key.length).toBeLessThan(1_000);
  expect(key.length).toBeLessThan(MAX_CANONICAL_KEY_LEN);
});

test("keys compare across independent computations, object sharing and field insertion order", () => {
  const shared = record([
    ["first", read],
    ["second", read],
  ]);
  expect(abstractValueKeyForTest(shared)).toBe(
    abstractValueKeyForTest(
      record([
        ["second", { ...read }],
        ["first", { ...read }],
      ]),
    ),
  );
  expect(abstractValueKeyForTest(repeated(3))).toBe(abstractValueKeyForTest(repeated(3)));
});

test("array positions and repeated occurrences remain distinct", () => {
  const two = record(
    [
      ["0", read],
      ["1", read],
    ],
    "array",
  );
  expect(abstractValueKeyForTest(two)).not.toBe(
    abstractValueKeyForTest(record([["0", read]], "array")),
  );
  expect(
    abstractValueKeyForTest(
      record(
        [
          ["0", read],
          ["1", write],
        ],
        "array",
      ),
    ),
  ).not.toBe(
    abstractValueKeyForTest(
      record(
        [
          ["0", write],
          ["1", read],
        ],
        "array",
      ),
    ),
  );
});

test("separate graphs retain captured authority and container alias identities", () => {
  const fn = (location: string): Value => ({
    t: "fn",
    id: "handler",
    caps: new Map([["effect", location]]),
  });
  expect(abstractValueKeyForTest(fn("read-cell"))).not.toBe(
    abstractValueKeyForTest(fn("write-cell")),
  );
  const container = (id: string): Value => ({
    t: "struct",
    fields: new Map([["run", read]]),
    residual: bottom,
    complete: true,
    shape: "object",
    containerId: id,
  });
  expect(
    abstractValueKeyForTest(
      record([
        ["a", container("same")],
        ["b", container("same")],
      ]),
    ),
  ).not.toBe(
    abstractValueKeyForTest(
      record([
        ["a", container("same")],
        ["b", container("different")],
      ]),
    ),
  );
});

test("shape, brand, tier and residual keep their authority discriminators", () => {
  const plain = record([["run", read]]);
  expect(abstractValueKeyForTest(plain)).not.toBe(
    abstractValueKeyForTest(record([["run", read]], "array")),
  );
  const branded: Value = {
    t: "struct",
    fields: new Map([["run", read]]),
    complete: true,
    residual: bottom,
    shape: "object",
    brand: "element-attrs",
  };
  expect(abstractValueKeyForTest(plain)).not.toBe(abstractValueKeyForTest(branded));
  expect(abstractValueKeyForTest(read)).not.toBe(
    abstractValueKeyForTest({ t: "cap", path: ["db", "read"], tier: "envelope" }),
  );
  expect(abstractValueKeyForTest(branded)).not.toBe(
    abstractValueKeyForTest({ ...branded, residual: write }),
  );
  expect(abstractValueKeyForTest(branded)).not.toBe(
    abstractValueKeyForTest({ ...branded, complete: false }),
  );
});

test("repeated leaves cannot bypass the depth bound", () => {
  let value: Value = read;
  for (let i = 0; i <= MAX_ABS_DEPTH; i++)
    value = record([
      ["next", value],
      ["leaf", read],
    ]);
  expect(() => abstractValueKeyForTest(value)).toThrow(
    /KST_ANALYZED_VALUE_TOO_LARGE: .*abstract value depth budget exceeded/,
  );
});
