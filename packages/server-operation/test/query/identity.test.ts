import { describe, expect, it } from "vitest";

import {
  queryVersionId,
  sameQueryEntryKey,
  subscriberIdentityKey,
  type QueryEntryKey,
} from "../../src/query/identity";
import { openBinding, setupRuntime, TODOS_CONTRACT } from "./fixtures";

describe("query identity", () => {
  it("shares by canonical encoded arguments, never decoded object identity", () => {
    const test = setupRuntime();
    const first = openBinding(test.runtime, "one");
    const second = openBinding(test.runtime, "two");
    const argsA = { owner: "me", filter: "open" };
    const argsB = { filter: "open", owner: "me" };
    first.select({
      contract: TODOS_CONTRACT,
      arguments: [argsA],
      scope: test.scope,
    });
    second.select({
      contract: TODOS_CONTRACT,
      arguments: [argsB],
      scope: test.scope,
    });
    expect(argsA).not.toBe(argsB);
    expect(test.host.producer.records()).toHaveLength(1);
  });

  it("partitions identical versions and arguments by opaque scope identity", () => {
    const test = setupRuntime();
    const otherScope = test.host.mintScope("other");
    const first = openBinding(test.runtime, "one");
    const second = openBinding(test.runtime, "two");
    const selection = {
      contract: TODOS_CONTRACT,
      arguments: [{ filter: "open", owner: "me" }] as const,
    };
    first.select({ ...selection, scope: test.scope });
    second.select({ ...selection, scope: otherScope });
    expect(test.host.producer.records()).toHaveLength(2);
    expect(Object.keys(test.scope)).toEqual([]);
    expect(JSON.stringify(test.scope)).toBe("{}");
  });

  it("keeps subscriber owner × occurrence separate from semantic entry keys", () => {
    expect(subscriberIdentityKey({ owner: "a", occurrence: "bc" })).not.toBe(
      subscriberIdentityKey({ owner: "ab", occurrence: "c" }),
    );
    const scope = setupRuntime().scope;
    const versionId = queryVersionId("v");
    const first: QueryEntryKey = {
      versionId,
      encodedArguments: "encoded",
      scope,
    };
    expect(sameQueryEntryKey(first, { ...first })).toBe(true);
    expect(
      sameQueryEntryKey(first, {
        ...first,
        scope: setupRuntime().scope,
      }),
    ).toBe(false);
  });
});
