/**
 * Sorted successors of retained fact rosters (the service-time cut). A successor is a new frozen
 * array: a chain of views over predecessors made each read walk every prior revision, so warm-edit
 * reads grew with the edit history and the project size.
 */
import { types } from "node:util";

import { describe, expect, it } from "vitest";

import {
  findSortedPath,
  persistentMap,
  persistentSortedArray,
  persistentSplice,
} from "../src/project-sorted-path-internal.js";

const row = (path: string, version = 0) => Object.freeze({ path, version });
const keyOf = (value: { readonly path: string }) => value.path;

describe("sorted roster successors", () => {
  it("inserts, replaces and removes keys in canonical order, sharing unchanged rows", () => {
    const before = Object.freeze([row("a"), row("c"), row("e")]);
    const next = persistentSortedArray(
      before,
      [
        { key: "e", after: null },
        { key: "b", after: row("b") },
        { key: "c", after: row("c", 1) },
        { key: "z", after: null },
      ],
      keyOf,
    );
    expect(next.map((value) => [value.path, value.version])).toEqual([
      ["a", 0],
      ["b", 0],
      ["c", 1],
    ]);
    expect(next[0]).toBe(before[0]);
    expect(before.map(keyOf)).toEqual(["a", "c", "e"]);
    expect(persistentSortedArray(before, [{ key: "b", after: null }], keyOf)).toBe(before);
  });

  it("refuses a key mutated twice in one successor", () => {
    expect(() =>
      persistentSortedArray(
        [row("a")],
        [
          { key: "a", after: null },
          { key: "a", after: row("a") },
        ],
        keyOf,
      ),
    ).toThrow(/twice/u);
  });

  it("keeps every successor a plain frozen array however long the edit history", () => {
    let rows: readonly { readonly path: string; readonly version: number }[] = Object.freeze(
      Array.from({ length: 8 }, (_, index) => row(`m${index}`)),
    );
    for (let edit = 1; edit <= 64; edit += 1) {
      rows = persistentSortedArray(
        rows,
        [{ key: `m${edit % 8}`, after: row(`m${edit % 8}`, edit) }],
        keyOf,
      );
      rows = persistentSplice(rows, 0, 0, []);
    }
    expect(types.isProxy(rows)).toBe(false);
    expect(Object.isFrozen(rows)).toBe(true);
    expect(findSortedPath(rows, "m0")?.version).toBe(64);
    expect(persistentSplice(rows, 1, 2, [row("x")]).map(keyOf)).toEqual([
      "m0",
      "x",
      "m3",
      "m4",
      "m5",
      "m6",
      "m7",
    ]);
  });
});

describe("persistentMap", () => {
  it("visits by forEach exactly what its iterator yields, over stacked views", () => {
    let map: ReadonlyMap<string, number> = new Map([
      ["b", 1],
      ["d", 2],
      ["f", 3],
    ]);
    const plain = new Map(map);
    // 20 views: past the layer limit, so one successor copies its predecessor.
    for (let step = 0; step < 20; step += 1) {
      const mutations = new Map<string, number | null>([
        [`k${String(step).padStart(2, "0")}`, step],
        [step % 3 === 0 ? "d" : "b", step % 5 === 0 ? null : 100 + step],
      ]);
      if (step === 7) mutations.set("a", 7).set("zz", 8);
      map = persistentMap(map, mutations);
      for (const [key, value] of mutations)
        if (value === null) plain.delete(key);
        else plain.set(key, value);
      for (let pass = 0; pass < 2; pass += 1) {
        const visited: [string, number][] = [];
        map.forEach((value, key, owner) => {
          expect(owner).toBe(map);
          visited.push([key, value]);
        });
        expect(visited).toEqual([...map]);
        expect([...map.keys()]).toEqual(visited.map(([key]) => key));
        expect([...map.values()]).toEqual(visited.map(([, value]) => value));
        expect(new Map(visited)).toEqual(plain);
        expect(map.size).toBe(plain.size);
      }
      // Source order, with added keys placed in canonical order.
      if (step === 7)
        expect([...map.keys()].join(" ")).toBe("a b d f k00 k01 k02 k03 k04 k05 k06 k07 zz");
    }
  });

  it("keeps sibling successors of one view apart, and nests forEach", () => {
    const base = persistentMap(
      new Map([
        ["b", 1],
        ["d", 2],
      ]),
      new Map([["c", 3]]),
    );
    const left = persistentMap(
      base,
      new Map<string, number | null>([
        ["a", 4],
        ["d", null],
      ]),
    );
    const right = persistentMap(
      base,
      new Map<string, number | null>([
        ["e", 5],
        ["b", 6],
      ]),
    );
    expect([...left]).toEqual([
      ["a", 4],
      ["b", 1],
      ["c", 3],
    ]);
    expect([...right]).toEqual([
      ["b", 6],
      ["c", 3],
      ["d", 2],
      ["e", 5],
    ]);
    expect([...base]).toEqual([
      ["b", 1],
      ["c", 3],
      ["d", 2],
    ]);
    const pairs: string[] = [];
    left.forEach((_, outer) => left.forEach((_, inner) => pairs.push(outer + inner)));
    expect(pairs).toEqual(["aa", "ab", "ac", "ba", "bb", "bc", "ca", "cb", "cc"]);
  });
});
