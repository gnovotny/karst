import { describe, expect, it } from "vitest";

import { persistentMap } from "../src/project-sorted-path-internal.js";

describe("persistentMap", () => {
  it("answers like a plain map through more successors than one copy interval", () => {
    const expected = new Map<string, number>([
      ["b", 0],
      ["d", 0],
      ["f", 0],
    ]);
    let view: ReadonlyMap<string, number> = new Map(expected);
    for (let step = 1; step <= 40; step += 1) {
      const mutations = new Map<string, number | null>([
        ["b", step],
        [`k${String(step).padStart(2, "0")}`, step],
        ...(step > 1 ? [[`k${String(step - 1).padStart(2, "0")}`, null] as [string, null]] : []),
        ...(step === 20 ? [["a", step] as [string, number], ["d", null] as [string, null]] : []),
      ]);
      for (const [key, value] of mutations) {
        if (value === null) expected.delete(key);
        else expected.set(key, value);
      }
      view = persistentMap(view, mutations);
      expect(view.size).toBe(expected.size);
      expect([...view].sort(([left], [right]) => (left < right ? -1 : 1))).toEqual(
        [...expected].sort(([left], [right]) => (left < right ? -1 : 1)),
      );
      for (const key of ["a", "b", "d", "f", "k01", `k${String(step).padStart(2, "0")}`]) {
        expect(view.get(key)).toBe(expected.get(key));
        expect(view.has(key)).toBe(expected.has(key));
      }
    }
    // Existing keys keep their order; an added key is placed in canonical order.
    expect([...view.keys()]).toEqual(["a", "b", "f", "k40"]);
  });

  it("releases a predecessor's mutations once the lineage is copied", () => {
    const first = new Map<string, object | null>([["a", {}]]);
    const reads: string[] = [];
    const observed = new Proxy(first, {
      get(target, property) {
        if (property === "get" || property === "has") reads.push(String(property));
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    let view: ReadonlyMap<string, object> = persistentMap(new Map<string, object>(), observed);
    for (let step = 0; step < 16; step += 1)
      view = persistentMap(view, new Map([[`n${step}`, {}]]));
    reads.length = 0;
    expect(view.has("a")).toBe(true);
    expect(view.get("missing")).toBeUndefined();
    // The first view's mutation map is no longer consulted: its entries were copied.
    expect(reads).toEqual([]);
  });
});
