/**
 * Type nodes are not executable: annotations change content ids but not what interpreted code
 * computes or the fuel it is charged, under strict and relaxed interpretation alike.
 */
import { describe, expect, test } from "vitest";

import { poisonTypeEdges } from "../../../nf-transform/test/poison-type-edges";
import { nf, run, runRoot } from "./helpers";
import { frameFixture, relaxedHarness } from "./relaxed-harness";

const UNTYPED = `function keep(xs, n) {
  const out = [];
  for (const x of xs) { if (x > n) out.push({ x, label: "v" + x }); }
  return out;
}`;

/** Strict interpretation does not evaluate `as` (relaxed does), so only relaxed sources assert. */
const typed = (
  asserts: boolean,
) => `function keep(xs: readonly number[], n: number): { x: number; label: \`v\${number}\` }[] {
  const out: { x: number; label: \`v\${number}\` }[] = [];
  for (const x of xs) {
    if (${asserts ? "(x as number)" : "x"} > n) out.push({ x, label: ${asserts ? '("v" + x) as `v${number}`' : '"v" + x'} });
  }
  return out;
}`;

/**
 * Type-position names: `typeof` queries of a loop local and a module const, a computed type member
 * naming a module const, and an explicit call type argument. `KEY` and `LIMIT` are read only by
 * types in `keep`; the untyped twin keeps the same declarations and runtime operations.
 */
const UNTYPED_QUERIES = `const KEY = "k";
const LIMIT = 0;
function id(v) { return v; }
function keep(xs, n) {
  const out = [];
  for (const x of xs) {
    const y = id(x);
    const row = { k: y };
    if (row.k > n) out.push({ x: y, label: "v" + y });
  }
  return out;
}`;

const TYPED_QUERIES = `const KEY = "k";
const LIMIT: number = 0;
function id<T>(v: T): T { return v; }
function keep(xs: readonly number[], n: typeof LIMIT): { x: number; label: string }[] {
  const out: { x: number; label: string }[] = [];
  for (const x of xs) {
    const y: typeof x = id<number>(x);
    const row: { [KEY]: typeof y } = { k: y };
    if (row.k > n) out.push({ x: y, label: "v" + y });
  }
  return out;
}`;

const PAIRS = [
  ["annotations", UNTYPED, typed(false)],
  ["typeof queries, computed type keys and type arguments", UNTYPED_QUERIES, TYPED_QUERIES],
] as const;

const strict = (fn: string) => `${fn}\nkeep([1, 5, 9], 4);`;

const EXPECTED = [
  { x: 5, label: "v5" },
  { x: 9, label: "v9" },
];

describe("annotations leave execution and fuel unchanged", () => {
  test.each(PAIRS)("strict interpretation: %s", async (_name, untypedSource, typedSource) => {
    const untyped = await run(strict(untypedSource));
    const annotated = await run(strict(typedSource));
    expect(annotated.value).toEqual(EXPECTED);
    expect(annotated.value).toEqual(untyped.value);
    expect(annotated.fuelUsed).toBe(untyped.fuelUsed);
    expect((await nf(strict(typedSource))).id).not.toBe((await nf(strict(untypedSource))).id);
  });

  test.each(PAIRS)(
    "strict interpretation never reads below a type edge: %s",
    async (_name, _untyped, typedSource) => {
      const root = await nf(strict(typedSource));
      const poisoned = poisonTypeEdges(root);
      expect(poisoned.count).toBeGreaterThanOrEqual(4);
      const plain = runRoot(root);
      const guarded = runRoot(poisoned.node);
      expect(guarded.value).toEqual(EXPECTED);
      expect(guarded.fuelUsed).toBe(plain.fuelUsed);
    },
  );

  const invoke = async (source: string) => {
    const harness = await relaxedHarness(
      source.replace("function keep", "export function keep"),
      {},
    );
    const frame = frameFixture();
    const value = harness.instance.invoke("keep", [[1, 5, 9], 4], frame).value;
    return { value, fuel: frame.meter.used };
  };

  test.each(PAIRS)("relaxed interpretation: %s", async (_name, untypedSource, typedSource) => {
    const untyped = await invoke(untypedSource);
    const annotated = await invoke(typedSource);
    expect(annotated.value).toEqual(EXPECTED);
    expect(annotated).toEqual(untyped);
  });

  test("relaxed interpretation: an `as` assertion is transparent", async () => {
    expect(await invoke(typed(true))).toEqual(await invoke(UNTYPED));
  });
});
