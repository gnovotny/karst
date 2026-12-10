import { describe, expect, it } from "vitest";

import { openBinding, publishSnapshot, setupRuntime, STRING_LIST_CONTRACT } from "./fixtures";

describe("query.exact-switch", () => {
  it("detaches old value before new work and fences late old events", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["old"],
      scope: test.scope,
    });
    const old = test.host.producer.records()[0]!;
    publishSnapshot(test, old.request.generation, ["old"]);
    expect(binding.latest()).toEqual(["old"]);

    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["new"],
      scope: test.scope,
    });
    const current = test.host.producer.records()[1]!;
    expect(old.disposed).toBe(false);
    expect(test.host.producer.record(old.request.generation)?.disposed).toBe(true);
    expect(binding.state().status).toBe("pending");
    expect(binding.latest()).toBeUndefined();

    old.sink.publish({
      type: "snapshot",
      generation: old.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["late-old"],
    });
    expect(binding.latest()).toBeUndefined();
    publishSnapshot(test, current.request.generation, ["new"]);
    expect(binding.latest()).toEqual(["new"]);

    binding.select(undefined);
    expect(binding.state().status).toBe("unresolved");
    expect(binding.latest()).toBeUndefined();
  });

  it("fences a reselected semantic key from its earlier generation", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    const select = (key: string) =>
      binding.select({
        contract: STRING_LIST_CONTRACT,
        arguments: [key],
        scope: test.scope,
      });
    select("a");
    const first = test.host.producer.records()[0]!;
    select("b");
    select("a");
    const third = test.host.producer.records()[2]!;
    first.sink.publish({
      type: "snapshot",
      generation: first.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["late"],
    });
    expect(binding.latest()).toBeUndefined();
    publishSnapshot(test, third.request.generation, ["fresh"]);
    expect(binding.latest()).toEqual(["fresh"]);
  });

  it("refuses producer-disposal re-entry and completes only the outer exact switch", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["old"],
      scope: test.scope,
    });
    let reentrantResult: ReturnType<typeof binding.select> | undefined;
    test.host.producer.onDispose(() => {
      test.host.producer.onDispose(undefined);
      reentrantResult = binding.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["intruder"],
        scope: test.scope,
      });
    });
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["new"],
      scope: test.scope,
    });
    expect(reentrantResult?.ok).toBe(false);
    expect(test.host.producer.records()).toHaveLength(2);
    expect(test.host.producer.records()[1]?.request.arguments).toEqual(["new"]);
  });
});

describe("query.scope-retirement", () => {
  it("transactionally refuses old scope attachment, detaches, closes, and fences", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const old = test.host.producer.records()[0]!;
    publishSnapshot(test, old.request.generation, ["authorized"]);
    test.runtime.retireScope(test.scope);
    expect(binding.state().status).toBe("unresolved");
    expect(test.host.producer.record(old.request.generation)?.disposed).toBe(true);

    old.sink.publish({
      type: "snapshot",
      generation: old.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["cross-boundary"],
    });
    expect(binding.latest()).toBeUndefined();
    const refused = binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    expect(refused.ok).toBe(false);
    expect(test.host.producer.records()).toHaveLength(1);

    const nextScope = test.host.mintScope("next");
    expect(
      binding.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["a"],
        scope: nextScope,
      }),
    ).toEqual({ ok: true });
    expect(test.host.producer.records()).toHaveLength(2);
  });

  it("refuses new-scope re-entry until old-scope retirement finishes", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["old"],
      scope: test.scope,
    });
    const nextScope = test.host.mintScope("next");
    let reentrantResult: ReturnType<typeof binding.select> | undefined;
    test.host.producer.onDispose(() => {
      test.host.producer.onDispose(undefined);
      reentrantResult = binding.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["new"],
        scope: nextScope,
      });
    });
    test.runtime.retireScope(test.scope);
    expect(reentrantResult?.ok).toBe(false);
    expect(test.host.producer.records()).toHaveLength(1);
    expect(
      binding.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["new"],
        scope: nextScope,
      }),
    ).toEqual({ ok: true });
    expect(test.host.producer.records()).toHaveLength(2);
  });
});
