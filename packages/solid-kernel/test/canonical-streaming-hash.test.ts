// The journal's bounded value hash streams the canonical encoding. These cases prove
// it hashes exactly the unbounded public encoding (`valueHash`), refuses what that encoding refuses,
// and charges Helm-panel reproduction message (KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED, 2026-10-10) in proportion to its
// encoded size.
import { describe, expect, it } from "vitest";
import {
  CANONICAL_BUDGET_EXCEEDED,
  encodeCanonicalReactiveValue,
  hashCanonicalReactiveValueWithin,
  UNHASHABLE,
  type CanonicalValueInspection
} from "../signals/src/wiring/canonical.js";
import { valueHash } from "../signals/src/wiring/journal.js";

const INSPECTION: CanonicalValueInspection = Object.freeze({
  ownKeys(value: object, maximumKeys: number) {
    const keys = Reflect.ownKeys(value);
    return keys.length <= maximumKeys ? keys : CANONICAL_BUDGET_EXCEEDED;
  },
  bigintToString(value: bigint, maximumCodeUnits: number) {
    const spelling = String(value);
    return spelling.length <= maximumCodeUnits ? spelling : CANONICAL_BUDGET_EXCEEDED;
  }
});

/** The least scratch budget with which the bounded hash completes: the scratch it charges. */
function scratchOf(value: unknown): number {
  const hash = hashCanonicalReactiveValueWithin;
  let low = 0;
  let high = 1;
  while (hash(value, high, INSPECTION) === CANONICAL_BUDGET_EXCEEDED) high *= 2;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (hash(value, middle, INSPECTION) === CANONICAL_BUDGET_EXCEEDED) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The transcript row value behind the reproduction: one assistant message whose `source_read`
 * tool part holds a 30 000-character result three times (content, and MCP `details` content and
 * structured rows), as Helm's message rows commit it.
 */
function reproductionMessage(): unknown {
  const text = "const row = \"value\";\n".repeat(1_500);
  const content = [{ type: "text", text }];
  const details = { mcpTool: "source_read", result: { content, structuredContent: { rows: [{ path: "src/App.tsx", text }] } } };
  return {
    role: "assistant",
    key: "m2",
    timestamp: 2,
    provider: "fake",
    model: "fake-1",
    stopReason: "toolUse",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } },
    parts: [{
      kind: "tool",
      key: "p0",
      toolCallId: "t1",
      toolName: "source_read",
      status: "completed",
      argsText: "{\"path\":\"src/App.tsx\"}",
      args: { path: "src/App.tsx" },
      result: { content, details }
    }]
  };
}

function nestedValues(): unknown[] {
  let deep: unknown = "leaf";
  for (let depth = 0; depth < 40; depth++) deep = depth % 2 === 0 ? [deep, depth] : { [`k${depth}`]: deep, z: null };
  return [
    null,
    undefined,
    true,
    -1.5e-7,
    "",
    "quote \" backslash \\ newline \n control \u0001 lone \ud800 pair 😀",
    12345678901234567890n,
    new Date(0),
    [],
    {},
    Object.create(null),
    { b: 1, a: 2, "a b": 3, "": 4, "é": 5, "10": 6, "9": 7 },
    [1, "two", [3, [4, { five: 5 }]], { x: [undefined, null] }],
    // Map entries sort by their encoding, not by key: `n:12:…` sorts before `n:1:…`.
    new Map<unknown, unknown>([[1, { one: 1 }], [12, [12]], ["1", "s"], [true, new Set(["b", "a"])]]),
    // Two equal Date keys order by their values.
    new Map<unknown, unknown>([[new Date(5), { later: [2] }], [new Date(5), { earlier: [1] }], [null, undefined]]),
    new Set<unknown>([3, "3", 30n, new Date(3), false, null]),
    deep,
    reproductionMessage()
  ];
}

describe("streaming bounded canonical hash", () => {
  it("hashes every value exactly as the whole public encoding hashes", () => {
    for (const value of nestedValues()) {
      const streamed = hashCanonicalReactiveValueWithin(value, 64 * 1024 * 1024, INSPECTION);
      expect(streamed).toBe(valueHash(value));
      expect(streamed).not.toBe(UNHASHABLE);
    }
  });

  it("refuses the shapes the public encoding refuses", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const accessor = {};
    Object.defineProperty(accessor, "value", { enumerable: true, get: () => 1 });
    for (const value of [cyclic, accessor, [Symbol("s")], { f: () => 1 }, new Map([[{}, 1]]), [Number.NaN], [-0]]) {
      expect(encodeCanonicalReactiveValue(value)).toBe(UNHASHABLE);
      expect(hashCanonicalReactiveValueWithin(value, 4096, INSPECTION)).toBe(UNHASHABLE);
    }
  });

  it("charges the reproduction message in proportion to its size, not its depth", () => {
    const message = reproductionMessage();
    const encodedUnits = JSON.stringify(message).length;
    const after = scratchOf(message);
    // The encoder that built each container's string needed 6.6 MB here, past the browser's
    // 4 MiB active limit (KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED `value-hash-budget`); streaming needs about two bytes per unit.
    expect(after).toBeLessThan(encodedUnits * 3);
  });
});
