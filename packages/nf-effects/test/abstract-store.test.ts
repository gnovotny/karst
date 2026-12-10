import { expect, test } from "vitest";
import { AbstractStore } from "../src/abstract-store";

test("store forks isolate sibling and ancestor location writes", () => {
  const read = Object.freeze({ authority: "read" });
  const write = Object.freeze({ authority: "write" });
  let visits = 0;
  const ancestor = new AbstractStore<typeof read | typeof write>(() => {
    visits += 1;
  });
  ancestor.set("captured", read);
  ancestor.set("unchanged", read);
  const left = ancestor.fork();
  const right = ancestor.fork();
  expect(visits).toBe(0); // Forking visits no abstract values.
  left.set("captured", write);
  right.set("new", write);
  ancestor.set("unchanged", write);
  const descendant = left.fork();
  left.delete("unchanged");
  descendant.set("captured", read);
  expect([...ancestor]).toEqual([
    ["captured", read],
    ["unchanged", write],
  ]);
  expect([...left]).toEqual([["captured", write]]);
  expect([...right]).toEqual([
    ["captured", read],
    ["unchanged", read],
    ["new", write],
  ]);
  expect([...descendant]).toEqual([
    ["captured", read],
    ["unchanged", read],
  ]);
  expect(left.get("captured")).toBe(write);
  expect(right.get("captured")).toBe(read);
  ancestor.clear();
  expect(ancestor.size).toBe(0);
  expect(right.size).toBe(3);
});

test("store iteration retains Map order, overwrites, deletions and undefined membership", () => {
  const store = new AbstractStore<number | undefined>(() => {});
  store.set("a", 1).set("b", undefined).set("c", 3);
  const fork = store.fork();
  store.set("a", 4);
  store.delete("b");
  store.set("b", 2);
  expect([...store.keys()]).toEqual(["a", "c", "b"]);
  expect([...store.values()]).toEqual([4, 3, 2]);
  expect(fork.has("b")).toBe(true);
  expect(fork.get("b")).toBeUndefined();
  expect(fork.delete("absent")).toBe(false);
  expect(fork.size).toBe(3);
  const context = { rows: [] as Array<[string, number | undefined]> };
  store.forEach(function (this: typeof context, value, key, map) {
    expect(map).toBe(store);
    this.rows.push([key, value]);
  }, context);
  expect(context.rows).toEqual([...store]);
});

test("materialization and bounded compaction charge visits and retain isolated snapshots", () => {
  let visits = 0;
  const store = new AbstractStore<number>(() => {
    visits += 1;
  });
  store.set("root", 1);
  const original = store.fork();
  const siblings = [];
  for (let i = 0; i < 40; i++) {
    store.set(`key${i}`, i);
    siblings.push(store.fork());
  }
  expect(visits).toBeGreaterThan(0); // Deep sharing compacts with charged copying.
  expect([...original]).toEqual([["root", 1]]);
  expect(siblings[16]!.has("key17")).toBe(false);
  expect(siblings[16]!.get("key16")).toBe(16);
  expect([...store]).toHaveLength(41);
  const afterMaterialization = visits;
  expect([...store.entries()]).toHaveLength(41);
  expect(visits).toBe(afterMaterialization);
  store.set("root", 9);
  expect([...store][0]).toEqual(["root", 9]);
  expect(original.get("root")).toBe(1);
  expect(visits).toBeGreaterThan(afterMaterialization);
});

test("cached snapshot lookups remain exact after branch writes, including cached absence", () => {
  let visits = 0;
  const source = new AbstractStore<number | undefined>(() => {
    visits += 1;
  });
  source.set("value", 1).set("undefined", undefined);
  const sibling = source.fork();
  expect(sibling.get("value")).toBe(1);
  expect(sibling.has("undefined")).toBe(true);
  expect(sibling.has("absent")).toBe(false);
  const afterFirstRead = visits;
  expect(sibling.get("value")).toBe(1);
  expect(sibling.has("undefined")).toBe(true);
  expect(sibling.has("absent")).toBe(false);
  expect(visits).toBe(afterFirstRead);
  source.set("value", 2).set("undefined", 3).set("absent", 4);
  expect(sibling.get("value")).toBe(1);
  expect(sibling.get("undefined")).toBeUndefined();
  expect(sibling.has("undefined")).toBe(true);
  expect(sibling.has("absent")).toBe(false);
  const child = sibling.fork();
  sibling.delete("value");
  sibling.set("absent", 5);
  expect(child.get("value")).toBe(1);
  expect(child.has("absent")).toBe(false);
});
