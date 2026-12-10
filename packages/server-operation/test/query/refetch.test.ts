import { describe, expect, it } from "vitest";

import { openBinding, publishSnapshot, setupRuntime, STRING_LIST_CONTRACT } from "./fixtures";

describe("query.refetch-generation", () => {
  it("coalesces a second owner's producer-disposal re-entry without orphaning a generation", () => {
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
    const initial = test.host.producer.records()[0]!;
    publishSnapshot(test, initial.request.generation, ["kept"]);

    let nestedRefetch: boolean | undefined;
    test.host.producer.onDispose(() => {
      test.host.producer.onDispose(undefined);
      nestedRefetch = two.refetch();
    });

    expect(one.refetch()).toBe(true);
    expect(nestedRefetch).toBe(false);
    const records = test.host.producer.records();
    expect(records).toHaveLength(2);
    expect(records.filter((record) => !record.disposed)).toHaveLength(1);
    expect(records[0]?.disposed).toBe(true);
    expect(records[1]?.disposed).toBe(false);
  });

  it("coalesces same-entry owner commands into one new fenced generation", () => {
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
    const initial = test.host.producer.records()[0]!;
    publishSnapshot(test, initial.request.generation, ["kept"]);

    expect(one.refetch()).toBe(true);
    expect(two.refetch()).toBe(false);
    expect(test.host.producer.records()).toHaveLength(2);
    expect(one.state().status).toBe("stale");
    expect(two.latest()).toEqual(["kept"]);
    expect(test.host.producer.record(initial.request.generation)?.disposed).toBe(true);

    const refresh = test.host.producer.records()[1]!;
    initial.sink.publish({
      type: "snapshot",
      generation: initial.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["late"],
    });
    expect(one.latest()).toEqual(["kept"]);
    publishSnapshot(test, refresh.request.generation, ["fresh"]);
    expect(one.state().status).toBe("ready");
    expect(two.latest()).toEqual(["fresh"]);
  });

  it("retains the current refresh error until authoritative success replaces it", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["exact"],
      scope: test.scope,
    });
    const initial = test.host.producer.records()[0]!;
    publishSnapshot(test, initial.request.generation, ["kept"]);

    expect(binding.refetch()).toBe(true);
    const firstRefresh = test.host.producer.records()[1]!;
    firstRefresh.sink.publish({
      type: "failure",
      generation: firstRefresh.request.generation,
      failure: {
        code: "FIRST_REFRESH",
        fault: "system",
        message: "first refresh failed",
        retryable: true,
      },
    });
    const firstError = binding.error();
    expect(firstError?.message).toBe("first refresh failed");

    expect(binding.refetch()).toBe(true);
    expect(binding.state()).toEqual({
      status: "stale",
      value: ["kept"],
      latest: ["kept"],
      error: firstError,
    });
    const secondRefresh = test.host.producer.records()[2]!;
    secondRefresh.sink.publish({
      type: "failure",
      generation: secondRefresh.request.generation,
      failure: {
        code: "SECOND_REFRESH",
        fault: "system",
        message: "second refresh failed",
        retryable: true,
      },
    });
    expect(binding.error()?.message).toBe("second refresh failed");

    expect(binding.refetch()).toBe(true);
    expect(binding.error()?.message).toBe("second refresh failed");
    const successfulRefresh = test.host.producer.records()[3]!;
    publishSnapshot(test, successfulRefresh.request.generation, ["fresh"]);
    expect(binding.state()).toEqual({
      status: "ready",
      value: ["fresh"],
      latest: ["fresh"],
      error: undefined,
    });
  });

  it("is exact-key and a no-op when unresolved or nonretryable", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    expect(binding.refetch()).toBe(false);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["exact"],
      scope: test.scope,
    });
    const initial = test.host.producer.records()[0]!;
    initial.sink.publish({
      type: "failure",
      generation: initial.request.generation,
      failure: {
        code: "DENIED",
        fault: "system",
        message: "repair required",
        retryable: false,
      },
    });
    expect(binding.refetch()).toBe(false);
    expect(test.host.producer.records()).toHaveLength(1);

    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["other"],
      scope: test.scope,
    });
    const other = test.host.producer.records()[1]!;
    other.sink.publish({
      type: "disconnect",
      generation: other.request.generation,
    });
    expect(binding.refetch()).toBe(true);
    expect(test.host.producer.records()).toHaveLength(3);
    expect(test.host.producer.records()[2]?.request.arguments).toEqual(["other"]);
  });
});
