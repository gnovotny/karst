import { describe, expect, test } from "vitest";

import { sortKeys } from "../src/canonical-json";
import { canonicalBytewiseCompare } from "../src/identity";

import * as browser from "../src/browser";
import * as node from "../src/node";

describe.each([
  ["node", node],
  ["browser", browser],
] as const)(
  "canonical JSON (%s build)",
  (_name, { canonicalJsonBytes, canonicalJsonEqual, canonicalJsonText }) => {
    test("sorts keys bytewise, keeps array order and emits no whitespace", () => {
      expect(canonicalJsonText({ b: 1, a: [3, 1, { d: null, c: "x" }], B: true })).toBe(
        '{"B":true,"a":[3,1,{"c":"x","d":null}],"b":1}',
      );
    });

    test("orders a non-ASCII key by UTF-8 bytes", () => {
      // "é" is 0xC3 0xA9 in UTF-8, after every ASCII key; U+FFFD (EF BF BD) follows it.
      expect(canonicalJsonText({ "�": 3, é: 2, z: 1, a: 0 })).toBe('{"a":0,"z":1,"é":2,"�":3}');
      // UTF-8 order differs from UTF-16 order here: U+1F600 (F0 ...) sorts after U+FFFD (EF ...).
      expect(canonicalJsonText({ "\u{1F600}": 1, "�": 2 })).toBe('{"�":2,"\u{1F600}":1}');
    });

    test("bytes are the UTF-8 encoding of the text", () => {
      const value = { k: "é", a: [1.5, -0] };
      expect(new TextDecoder().decode(canonicalJsonBytes(value))).toBe(canonicalJsonText(value));
    });

    test("insertion order does not matter", () => {
      expect(canonicalJsonText({ x: 1, y: 2 })).toBe(canonicalJsonText({ y: 2, x: 1 }));
    });

    test("refuses values that are not JSON", () => {
      expect(() => canonicalJsonText({ a: undefined })).toThrow(/undefined/);
      expect(() => canonicalJsonText({ a: Number.NaN })).toThrow(/finite/);
      expect(() => canonicalJsonText([Number.POSITIVE_INFINITY])).toThrow(/finite/);
      expect(() => canonicalJsonText(1n)).toThrow(/JSON values/);
      expect(() => canonicalJsonText({ a: () => 1 })).toThrow(/JSON values/);
      expect(() => canonicalJsonText(new Date(0))).toThrow(/plain objects/);
      expect(() => canonicalJsonText({ a: new Map() })).toThrow(/plain objects/);
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      expect(() => canonicalJsonText(cyclic)).toThrow(/cyclic/);
    });

    test("refuses object keys that are not well-formed UTF-16 instead of tying them", () => {
      // Both lone surrogates encode to U+FFFD, so the bytewise order could not separate them.
      expect(() => canonicalJsonText({ "\ud800": 1, "\udc00": 2 })).toThrow(/well-formed/);
      expect(() => canonicalJsonText({ a: { "x\ud800": 1 } })).toThrow(/well-formed/);
      // A paired surrogate is a well-formed key.
      expect(canonicalJsonText({ "\u{1F600}": 1 })).toBe('{"\u{1F600}":1}');
    });

    test("keeps a lone surrogate in a string value as an escape", () => {
      expect(canonicalJsonText({ a: "\ud800" })).toBe('{"a":"\\ud800"}');
      expect(JSON.parse(canonicalJsonText({ a: "\ud800" })).a).toBe("\ud800");
    });

    test("refuses a sparse array", () => {
      // eslint-disable-next-line no-sparse-arrays
      expect(() => canonicalJsonText([1, , 3])).toThrow(/hole at 1/);
      expect(() => canonicalJsonText({ a: new Array(2) })).toThrow(/hole at 0/);
      expect(canonicalJsonText([null, 2])).toBe("[null,2]");
    });

    test("equals the reference form on generated values, refusals included", () => {
      // The previous ordering and key checks: every key through the bytewise comparator and the
      // well-formedness check. Holes and non-plain objects, whose paths did not change, are not
      // generated.
      const reference = (value: unknown, seen = new Set<object>()): string => {
        if (value === null || typeof value === "string" || typeof value === "boolean")
          return JSON.stringify(value);
        if (typeof value === "number") {
          if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");
          return JSON.stringify(value);
        }
        if (typeof value !== "object")
          throw new TypeError("canonical JSON accepts only JSON values");
        if (seen.has(value)) throw new TypeError("canonical JSON must not be cyclic");
        seen.add(value);
        try {
          if (Array.isArray(value))
            return `[${value.map((item) => reference(item, seen)).join(",")}]`;
          const record = value as Record<string, unknown>;
          return `{${Object.keys(record)
            .sort(canonicalBytewiseCompare)
            .map((key) => {
              // `isWellFormed` is ES2024, past this package's lib; Node has it.
              if (!(key as unknown as { isWellFormed(): boolean }).isWellFormed())
                throw new TypeError("canonical JSON object keys must be well-formed UTF-16");
              if (record[key] === undefined)
                throw new TypeError(`canonical JSON key ${key} is undefined`);
              return `${JSON.stringify(key)}:${reference(record[key], seen)}`;
            })
            .join(",")}}`;
        } finally {
          seen.delete(value);
        }
      };
      let state = 0x9e3779b9;
      const next = (bound: number) => {
        state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
        return state % bound;
      };
      // Keys across the orders that differ: ASCII, Latin, below and above U+D800, U+E000..U+FFFF,
      // supplementary pairs, lone surrogates and index-like names.
      const KEY_UNITS = [
        "a",
        "b",
        "Z",
        "0",
        "1",
        "10",
        "é",
        "\u07ff",
        "\ud7ff",
        "\ue000",
        "\ufffd",
        "\uffff",
        "\u{1F600}",
        "\u{10FFFF}",
        "\ud800",
        "\udc00",
      ];
      const keyOf = () =>
        Array.from({ length: 1 + next(3) }, () => KEY_UNITS[next(KEY_UNITS.length)]).join("");
      const valueOf = (depth: number): unknown => {
        const kind = next(depth > 3 ? 4 : 7);
        if (kind === 0) return null;
        if (kind === 1) return next(2) === 0;
        if (kind === 2) return next(1000) - 500;
        if (kind === 3) return keyOf();
        if (kind === 4) return Array.from({ length: next(4) }, () => valueOf(depth + 1));
        if (kind === 5 && next(20) === 0) return { [keyOf()]: undefined };
        const record: Record<string, unknown> = {};
        for (let index = next(5); index > 0; index -= 1) record[keyOf()] = valueOf(depth + 1);
        return record;
      };
      const outcome = (run: () => string) => {
        try {
          return { text: run() };
        } catch (error) {
          return { error: (error as Error).message };
        }
      };
      let refused = 0;
      for (let sample = 0; sample < 3000; sample += 1) {
        const value = valueOf(0);
        const expected = outcome(() => reference(value));
        if ("error" in expected) refused += 1;
        expect(outcome(() => canonicalJsonText(value))).toEqual(expected);
      }
      // Both forms ran: values that encode and values refused (an ill-formed or undefined key).
      expect(refused).toBeGreaterThan(100);
      expect(refused).toBeLessThan(2900);
    });

    test("equality agrees with text equality on generated pairs", () => {
      let state = 0x1234567;
      const next = (bound: number) => {
        state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
        return state % bound;
      };
      // A narrow domain, so equal pairs are common: few keys, small numbers, -0 beside 0.
      const valueOf = (depth: number): unknown => {
        const kind = next(depth > 2 ? 4 : 6);
        if (kind === 0) return null;
        if (kind === 1) return next(2) === 0;
        if (kind === 2) return [0, -0, 1, 1.5][next(4)];
        if (kind === 3) return ["a", "b", ""][next(3)];
        if (kind === 4) return Array.from({ length: next(3) }, () => valueOf(depth + 1));
        const record: Record<string, unknown> = {};
        for (let index = next(3); index > 0; index -= 1)
          record[["a", "b", "c"][next(3)]!] = valueOf(depth + 1);
        return record;
      };
      // A copy with every object's keys in reverse insertion order.
      const reversed = (value: unknown): unknown =>
        Array.isArray(value)
          ? value.map(reversed)
          : value !== null && typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value)
                  .reverse()
                  .map(([k, v]) => [k, reversed(v)]),
              )
            : value;
      let equal = 0;
      for (let sample = 0; sample < 5000; sample += 1) {
        const left = valueOf(0);
        const right = next(3) === 0 ? reversed(left) : valueOf(0);
        const expected = canonicalJsonText(left) === canonicalJsonText(right);
        if (expected) equal += 1;
        expect(canonicalJsonEqual(left, right)).toBe(expected);
        expect(canonicalJsonEqual(right, left)).toBe(expected);
      }
      expect(equal).toBeGreaterThan(1000);
      expect(equal).toBeLessThan(4000);
    });

    test("equality refuses the non-JSON values it reaches", () => {
      expect(() => canonicalJsonEqual({ a: undefined }, { a: 1 })).toThrow(/undefined/);
      expect(() => canonicalJsonEqual([Number.NaN], [Number.NaN])).toThrow(/finite/);
      expect(() => canonicalJsonEqual({ a: new Date(0) }, { a: new Date(0) })).toThrow(/plain/);
      expect(() => canonicalJsonEqual({ a: 1n }, { a: 2n })).toThrow(/JSON values/);
      // eslint-disable-next-line no-sparse-arrays
      expect(() => canonicalJsonEqual([1, , 3], [1, 2, 3])).toThrow(/hole at 1/);
      expect(() => canonicalJsonEqual(undefined, undefined)).toThrow(/JSON values/);
      expect(() => canonicalJsonEqual(1n, 1n)).toThrow(/JSON values/);
      // A non-enumerable member is not part of the JSON text.
      const hidden = Object.defineProperty({ b: 1 }, "a", { value: 1, enumerable: false });
      expect(canonicalJsonEqual({ a: 1 }, hidden)).toBe(false);
      expect(canonicalJsonEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
      expect(canonicalJsonEqual([], {})).toBe(false);
    });

    test("a repeated, non-cyclic reference is allowed", () => {
      const shared = { v: 1 };
      expect(canonicalJsonText({ a: shared, b: shared })).toBe('{"a":{"v":1},"b":{"v":1}}');
    });
  },
);

describe("sortKeys", () => {
  test("sorts the range in place as the default sort does, short and long", () => {
    const pool = ["b", "a", "B", "", "a0", "_", "10", "2", "é", "Z", "zz", "a"];
    for (const length of [0, 1, 2, 5, 16, 17, 40]) {
      for (const from of [0, 1, 3]) {
        const keys = Array.from(
          { length },
          (_, index) => pool[(index * 7 + length) % pool.length]!,
        );
        const expected = [...keys.slice(0, from), ...keys.slice(from).sort()];
        sortKeys(keys, from);
        expect(keys).toEqual(expected);
      }
    }
  });
});
