import { describe, expect, it } from "vitest";

import { openBinding, publishSnapshot, setupRuntime, STRING_LIST_CONTRACT } from "./fixtures";

describe("exact synchronous disposal", () => {
  it("completes a re-entrant dispose requested during select before select returns", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["old"],
      scope: test.scope,
    });
    test.host.producer.onDispose(() => {
      test.host.producer.onDispose(undefined);
      binding.dispose();
    });

    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["new"],
      scope: test.scope,
    });

    expect(binding.state().status).toBe("unresolved");
    expect(test.host.producer.records().every((record) => record.disposed)).toBe(true);
    expect(test.faults).toEqual([]);
    expect(
      binding.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["after-dispose"],
        scope: test.scope,
      }).ok,
    ).toBe(false);
    expect(binding.refetch()).toBe(false);
  });

  it("final subscriber synchronously closes and erases without remount value", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime, "first");
    const selection = {
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"] as const,
      scope: test.scope,
    };
    binding.select(selection);
    const first = test.host.producer.records()[0]!;
    publishSnapshot(test, first.request.generation, ["old"]);
    binding.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);

    const remount = openBinding<readonly string[]>(test.runtime, "second", "read");
    remount.select(selection);
    expect(remount.state().status).toBe("pending");
    expect(remount.latest()).toBeUndefined();
    expect(test.host.producer.records()).toHaveLength(2);

    first.sink.publish({
      type: "snapshot",
      generation: first.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["late-old"],
    });
    expect(remount.latest()).toBeUndefined();
  });

  it("parks an empty entry only until a corresponding subscriber replacement attaches", () => {
    const test = setupRuntime();
    const selection = {
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"] as const,
      scope: test.scope,
    };
    const predecessor = openBinding<readonly string[]>(test.runtime, "slot", "read");
    predecessor.select(selection);
    const first = test.host.producer.records()[0]!;
    publishSnapshot(test, first.request.generation, ["checked"]);

    const finish = test.runtime.beginSubscriberReplacement(["slot"]);
    const successor = openBinding<readonly string[]>(test.runtime, "slot", "read");
    expect(predecessor.state().status).toBe("unresolved");
    predecessor.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    successor.select(selection);
    expect(successor.state()).toMatchObject({ status: "ready", value: ["checked"] });
    expect(test.host.producer.records()).toHaveLength(1);

    finish();
    finish();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    successor.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
  });

  {
    const readKeys = ["in-flight", "failed"] as const;
    it("with readAgain unsettled, reads again at finish the taken entries in flight or failed, and keeps a delivered one", () => {
      const test = setupRuntime();
      const select = (binding: ReturnType<typeof openBinding<readonly string[]>>, key: string) =>
        binding.select({ contract: STRING_LIST_CONTRACT, arguments: [key], scope: test.scope });
      const keys = ["delivered", "in-flight", "failed"] as const;
      const predecessors = keys.map((key) => {
        const binding = openBinding<readonly string[]>(test.runtime, `slot:${key}`, "read");
        select(binding, key);
        return binding;
      });
      const [delivered, inFlight, failed] = test.host.producer.records();
      publishSnapshot(test, delivered!.request.generation, ["checked"]);
      failed!.sink.publish({
        type: "failure",
        generation: failed!.request.generation,
        failure: {
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          message: "refused",
          retryable: true,
        },
      });

      const finish = test.runtime.beginSubscriberReplacement(
        keys.map((key) => `slot:${key}`),
        { readAgain: "unsettled" },
      );
      for (const binding of predecessors) binding.dispose();
      const successors = keys.map((key) => {
        const binding = openBinding<readonly string[]>(test.runtime, `slot:${key}`, "read");
        select(binding, key);
        return binding;
      });
      expect(test.host.producer.records()).toHaveLength(3);
      finish();
      const reads = test.host.producer.records().slice(3);
      expect(
        reads.map((record) => [record.request.arguments[0], record.request.afterCommit]),
      ).toEqual(readKeys.map((key) => [key, true]));
      expect(test.host.producer.record(inFlight!.request.generation)?.disposed).toBe(true);
      expect(successors[0]!.state()).toMatchObject({ value: ["checked"] });
    });
  }

  it("closes a still-empty parked entry when replacement finishes", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const first = test.host.producer.records()[0]!;
    publishSnapshot(test, first.request.generation, ["checked"]);

    const finish = test.runtime.beginSubscriberReplacement(["owner"]);
    binding.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    finish();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);

    const remount = openBinding<readonly string[]>(test.runtime, "remount", "read");
    remount.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    expect(remount.state().status).toBe("pending");
    expect(test.host.producer.records()).toHaveLength(2);
  });

  it("does not park an unrelated final subscriber during a scoped replacement", () => {
    const test = setupRuntime();
    const unrelated = openBinding(test.runtime, "unrelated", "read");
    unrelated.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const first = test.host.producer.records()[0]!;
    const finish = test.runtime.beginSubscriberReplacement(["affected"]);
    unrelated.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    finish();
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
  });

  it("parks a shared entry when an affected owner leaves before the unrelated final owner", () => {
    const test = setupRuntime();
    const selection = {
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"] as const,
      scope: test.scope,
    };
    const affected = openBinding(test.runtime, "affected", "read");
    const unrelated = openBinding(test.runtime, "unrelated", "read");
    affected.select(selection);
    unrelated.select(selection);
    const first = test.host.producer.records()[0]!;
    publishSnapshot(test, first.request.generation, ["checked"]);
    const finish = test.runtime.beginSubscriberReplacement(["affected"]);
    affected.dispose();
    unrelated.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    const replacement = openBinding<readonly string[]>(test.runtime, "affected", "read");
    replacement.select(selection);
    expect(replacement.state()).toMatchObject({ status: "ready", value: ["checked"] });
    expect(test.host.producer.records()).toHaveLength(1);
    finish();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    replacement.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
  });

  it("scope retirement overrides a subscriber-replacement window", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const first = test.host.producer.records()[0]!;
    const finish = test.runtime.beginSubscriberReplacement(["owner"]);
    binding.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    test.runtime.retireScope(test.scope);
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
    finish();
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
  });

  it("runtime shutdown reaches the same disposal path and refuses reuse", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    test.runtime.shutdown();
    expect(test.host.producer.records()[0]?.disposed).toBe(true);
    expect(binding.state().status).toBe("unresolved");
    expect(test.runtime.openBinding({ owner: "new", occurrence: "read" }).ok).toBe(false);
  });

  it("runtime shutdown closes a parked entry before replacement finishes", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const first = test.host.producer.records()[0]!;
    const finish = test.runtime.beginSubscriberReplacement(["owner"]);
    binding.dispose();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(false);
    test.runtime.shutdown();
    expect(test.host.producer.record(first.request.generation)?.disposed).toBe(true);
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
    finish();
    expect(test.host.producer.record(first.request.generation)?.disposeCount).toBe(1);
  });

  it("fences the binding before final producer disposal can re-enter it", () => {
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
        arguments: ["resurrected"],
        scope: test.scope,
      });
    });
    binding.dispose();
    expect(reentrantResult?.ok).toBe(false);
    expect(test.host.producer.records()).toHaveLength(1);
    expect(test.host.producer.records()[0]?.disposed).toBe(true);
  });
});
