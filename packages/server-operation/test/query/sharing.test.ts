import { describe, expect, it } from "vitest";

import {
  openBinding,
  publishSnapshot,
  setupRuntime,
  STRING_LIST_CONTRACT,
  TODOS_CONTRACT,
} from "./fixtures";

describe("query.share-and-dispose", () => {
  it("shares at most one producer and detaches owners independently", () => {
    const test = setupRuntime();
    const one = openBinding<readonly string[]>(test.runtime, "one");
    const two = openBinding<readonly string[]>(test.runtime, "two");
    const selection = {
      contract: STRING_LIST_CONTRACT,
      arguments: ["shared"] as const,
      scope: test.scope,
    };
    one.select(selection);
    two.select(selection);
    expect(test.host.producer.records()).toHaveLength(1);
    const generation = test.host.producer.records()[0]!.request.generation;
    publishSnapshot(test, generation, ["value"]);
    expect(one.latest()).toEqual(["value"]);
    expect(two.latest()).toEqual(["value"]);
    one.dispose();
    expect(test.host.producer.record(generation)?.disposed).toBe(false);
    expect(two.latest()).toEqual(["value"]);
  });
});

describe("query.order-and-row-identity", () => {
  it("preserves authoritative total order exactly and never client-sorts", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    binding.select({
      contract: TODOS_CONTRACT,
      arguments: [{ filter: "all", owner: "me" }],
      scope: test.scope,
    });
    const rows = [
      { id: "b", title: "second", rank: 1 },
      { id: "a", title: "first-tiebreak", rank: 1 },
    ];
    publishSnapshot(test, test.host.producer.records()[0]!.request.generation, rows);
    expect(binding.value()).toEqual(rows);
    expect((binding.value() as readonly { id: string }[])[0]?.id).toBe("b");
  });
});

describe("query.duplicate-row-key", () => {
  it("preserves duplicate authored row keys as query data for the sole later For reconciler", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    binding.select({
      contract: TODOS_CONTRACT,
      arguments: [{ filter: "all", owner: "me" }],
      scope: test.scope,
    });
    const duplicates = [
      { id: "same", title: "first", rank: 1 },
      { id: "same", title: "last", rank: 2 },
    ];
    publishSnapshot(test, test.host.producer.records()[0]!.request.generation, duplicates);
    expect(binding.value()).toEqual(duplicates);
    expect(test.faults).toEqual([]);
  });
});
