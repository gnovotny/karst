import { describe, expect, it } from "vitest";
import { flush, setSignalIdentities } from "../src/index.js";
import { $TRACK, createStore, deep, snapshot } from "../src/store/index.js";
import { seedUnobservedStore } from "../src/core/instrument.js";
import { attribution } from "../src/attribution.js";

describe("seedUnobservedStore", () => {
  it("replaces only a fresh store backing and leaves the initializer and source independent", () => {
    const initial = { items: [] as string[] };
    const [source, setSource] = createStore({ items: ["one"] });
    const [target, setTarget] = createStore(initial);
    const captured = structuredClone(snapshot(source));
    expect(seedUnobservedStore(target, captured)).toBe("seeded");
    expect(JSON.stringify(target.items)).toBe('["one"]');
    expect(initial.items).toEqual([]);
    setTarget((draft) => { draft.items.push("two"); });
    flush();
    expect(JSON.stringify(target.items)).toBe('["one","two"]');
    expect(JSON.stringify(source.items)).toBe('["one"]');
    setSource((draft) => { draft.items.push("source"); });
    flush();
    expect(JSON.stringify(target.items)).toBe('["one","two"]');
  });

  it("seeds a store created while signal identities are on", () => {
    setSignalIdentities(true);
    try {
      const [target] = createStore({ items: [] as string[] });
      expect(seedUnobservedStore(target, { items: ["one"] })).toBe("seeded");
      expect(JSON.stringify(target.items)).toBe('["one"]');
    } finally {
      setSignalIdentities(false);
    }
  });

  it("seeds a store created while attribution is on", () => {
    attribution.enable({ log: false });
    try {
      const [target] = createStore({ items: [] as string[] }, { name: "named" });
      expect(seedUnobservedStore(target, { items: ["one"] })).toBe("seeded");
      expect(JSON.stringify(target.items)).toBe('["one"]');
    } finally {
      attribution.disable();
    }
  });

  it("seeds a null-prototype root from its structured clone and keeps its prototype", () => {
    const [target] = createStore<{ a?: number }>(Object.create(null));
    const captured = structuredClone({ a: 2 });
    expect(seedUnobservedStore(target, captured)).toBe("seeded");
    expect(target.a).toBe(2);
    expect(Object.getPrototypeOf(snapshot(target))).toBe(null);
  });

  it("refuses a class-instance backing as a shape mismatch, changing nothing", () => {
    class Box {
      a = 1;
    }
    const [target] = createStore(new Box());
    expect(seedUnobservedStore(target, { a: 5 })).toBe("shape");
    expect(Object.getPrototypeOf(snapshot(target))).toBe(Box.prototype);
    expect(target.a).toBe(1);
  });

  for (const observe of [
    (store: object) => (store as { items: unknown }).items,
    (store: object) => Reflect.ownKeys(store),
    (store: object) => "items" in store,
    (store: object) => Object.getOwnPropertyDescriptor(store, "items"),
    (store: object) => (store as Record<PropertyKey, unknown>)[$TRACK],
    (store: object) => snapshot(store),
    (store: object) => deep(store),
    // A write into another store keeps the root's raw (its identity): a new raw would split it.
    (store: object) => {
      const [, setOther] = createStore<{ held?: object }>({});
      setOther((draft) => { draft.held = store; });
    },
  ]) {
    it("refuses after a first read without changing state", () => {
      const [store] = createStore({ items: ["initial"] });
      observe(store);
      expect(seedUnobservedStore(store, { items: ["replacement"] })).toBe("observed");
      expect(JSON.stringify(store.items)).toBe('["initial"]');
    });
  }

  it("refuses a value another store wraps, or of the other container kind", () => {
    const [store] = createStore({ items: [] as string[] });
    const wrapped = { items: ["other"] };
    createStore(wrapped);
    expect(seedUnobservedStore(store, wrapped)).toBe("observed");
    expect(seedUnobservedStore(store, ["items"])).toBe("shape");
    expect(JSON.stringify(store.items)).toBe("[]");
  });

  it("refuses a store whose setter wrote before any read", () => {
    const [store, setStore] = createStore<{ items: string[] }>({ items: [] });
    setStore((draft) => { draft.items = ["written"]; });
    flush();
    expect(seedUnobservedStore(store, { items: ["replacement"] })).toBe("observed");
    expect(JSON.stringify(store.items)).toBe('["written"]');
  });

  it("seeds a shallow store before its first read", () => {
    const [store] = createStore({ items: [] as string[] }, { shallow: true });
    expect(seedUnobservedStore(store, { items: ["restored"] })).toBe("seeded");
    expect(store.items).toEqual(["restored"]);
  });
});
