/**
 * `NATIVE_MEMBER_GAPS` (nf-core) lists native member names the strict interpreter does not
 * implement. Each set must be disjoint from what the interpreter serves for that kind, and
 * together they must cover every own string key of the realm's holder, so an engine upgrade
 * that adds a member fails here until the list is updated.
 */
import { describe, expect, it } from "vitest";

import {
  NATIVE_MEMBER_GAPS,
  RELAXED_NATIVE_MEMBERS,
  NATIVE_ONLY_ARRAY_METHODS,
  type NativeMemberGapKind,
} from "@karst/nf-core";

import {
  ARRAY_HIGHER_ORDER,
  ARRAY_METHODS,
  AUTHORED_STRING,
  BLOCKED_KEYS,
  makeStdlib,
  NUMBER_METHODS,
  RELAXED_STRING_NATIVE_METHODS,
  STRING_METHODS,
} from "../../src/evaluator/stdlib";

const std = makeStdlib() as Record<string, object>;
const keysOf = (value: object): string[] => Object.keys(value);

// `readProperty` serves these without a method table: string and array `length`
// (`interp.ts` string branch and `Array.isArray(obj)` branch) and a function's `name` /
// `length` (the `key === "name" || key === "length"` function branches).
const STRING_SERVED = ["length"];
const ARRAY_SERVED = ["length"];
const FUNCTION_SERVED = ["name", "length"];

interface KindCase {
  readonly kind: NativeMemberGapKind;
  readonly holder: object;
  readonly implemented: readonly string[];
}

const KINDS: readonly KindCase[] = [
  { kind: "object", holder: Object.prototype, implemented: [] },
  { kind: "function", holder: Function.prototype, implemented: FUNCTION_SERVED },
  {
    kind: "array",
    holder: Array.prototype,
    implemented: [...ARRAY_HIGHER_ORDER, ...ARRAY_METHODS, ...ARRAY_SERVED],
  },
  {
    kind: "string",
    holder: String.prototype,
    implemented: [...STRING_METHODS, ...STRING_SERVED],
  },
  { kind: "number", holder: Number.prototype, implemented: [...NUMBER_METHODS] },
  { kind: "boolean", holder: Boolean.prototype, implemented: [] },
  { kind: "Math", holder: Math, implemented: keysOf(std.Math) },
  { kind: "JSON", holder: JSON, implemented: keysOf(std.JSON) },
  { kind: "Number", holder: Number, implemented: keysOf(std.Number) },
  { kind: "Object", holder: Object, implemented: keysOf(std.Object) },
  { kind: "Array", holder: Array, implemented: keysOf(std.Array) },
  // `String` and `Error` are interpreter functions: `name` / `length` are served.
  {
    kind: "String",
    holder: String,
    implemented: [...keysOf(AUTHORED_STRING), ...FUNCTION_SERVED],
  },
  { kind: "Error", holder: Error, implemented: FUNCTION_SERVED },
];

describe("NATIVE_MEMBER_GAPS", () => {
  it.each(KINDS)("$kind: disjoint from the implemented table", ({ kind, implemented }) => {
    const gaps = NATIVE_MEMBER_GAPS[kind];
    expect(implemented.filter((name) => gaps.has(name))).toEqual([]);
    expect([...gaps].filter((name) => BLOCKED_KEYS.has(name))).toEqual([]);
  });

  it.each(KINDS)(
    "$kind: covers every own key of the native holder",
    ({ kind, holder, implemented }) => {
      const gaps = NATIVE_MEMBER_GAPS[kind];
      const known = new Set(implemented);
      const unclassified = Object.getOwnPropertyNames(holder).filter(
        (name) => !known.has(name) && !gaps.has(name) && !BLOCKED_KEYS.has(name),
      );
      expect(unclassified).toEqual([]);
    },
  );

  it("namespace sets include their base kind's set", () => {
    for (const kind of ["Math", "JSON"] as const) {
      expect(
        [...NATIVE_MEMBER_GAPS.object].filter((n) => !NATIVE_MEMBER_GAPS[kind].has(n)),
      ).toEqual([]);
    }
    for (const kind of ["Number", "Object", "Array", "String", "Error"] as const) {
      expect(
        [...NATIVE_MEMBER_GAPS.function].filter((n) => !NATIVE_MEMBER_GAPS[kind].has(n)),
      ).toEqual([]);
    }
  });

  it("stays the strict list: each relaxed member is a gap the relaxed tables answer first", () => {
    for (const kind of ["string", "array", "object", "number"] as const) {
      expect(
        [...RELAXED_NATIVE_MEMBERS[kind]].filter((n) => !NATIVE_MEMBER_GAPS[kind].has(n)),
      ).toEqual([]);
    }
    expect(
      [...RELAXED_STRING_NATIVE_METHODS].filter((n) => !RELAXED_NATIVE_MEMBERS.string.has(n)),
    ).toEqual([]);
  });

  it("the compiled-tier native-only array methods are array gaps", () => {
    expect([...NATIVE_ONLY_ARRAY_METHODS].filter((n) => !NATIVE_MEMBER_GAPS.array.has(n))).toEqual(
      [],
    );
  });
});
