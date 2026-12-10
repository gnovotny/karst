import { describe, expect, it } from "vitest";

import * as publicSurface from "../../src/query/index";
import { DEFERRED_QUERY_FEATURES } from "../../src/query/index";
import { openBinding, setupRuntime, STRING_LIST_CONTRACT, TODOS_CONTRACT } from "./fixtures";

describe("query contracts", () => {
  it("validates, canonicalizes, copies, and deeply freezes arguments before lookup", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    const args: [{ filter: string; owner: string }] = [{ filter: "before", owner: "me" }];
    expect(
      binding.select({
        contract: TODOS_CONTRACT,
        arguments: args,
        scope: test.scope,
      }),
    ).toEqual({ ok: true });
    args[0]!.filter = "after";

    const request = test.host.producer.records()[0]!.request;
    expect(request.arguments).toEqual([{ filter: "before", owner: "me" }]);
    expect(Object.isFrozen(request.arguments)).toBe(true);
    expect(Object.isFrozen(request.arguments[0])).toBe(true);
    expect(request.encodedArguments).toContain('"before"');
    expect(request.encodedArguments).not.toContain('"after"');
  });

  it("refuses invalid arguments before entry lookup or producer work", () => {
    const test = setupRuntime();
    const binding = openBinding(test.runtime);
    const selected = binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: [42] as unknown as readonly [string],
      scope: test.scope,
    });
    expect(selected.ok).toBe(false);
    if (!selected.ok && "failure" in selected) {
      expect(selected.failure.reason).toBe("type-mismatch");
    }
    expect(binding.state().status).toBe("unresolved");
    expect(test.host.producer.records()).toEqual([]);
  });

  it("quarantines a same semantic version/key presented with a different result contract", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["same"],
      scope: test.scope,
    });
    const incompatible = {
      ...STRING_LIST_CONTRACT,
      result: { kind: "array", element: { kind: "number" } },
    } as const;
    const selected = binding.select({
      contract: incompatible,
      arguments: ["same"],
      scope: test.scope,
    });
    expect(selected.ok).toBe(false);
    if (!selected.ok && "fault" in selected) {
      expect(selected.fault.code).toBe("KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN");
    }
    expect(binding.state().status).toBe("unresolved");
    expect(test.host.producer.records()).toHaveLength(1);
    expect(test.host.producer.records()[0]?.disposed).toBe(true);
  });

  it("exposes an explicit refusal inventory and no deferred cache controls", () => {
    expect(DEFERRED_QUERY_FEATURES).toContain("retained-snapshot");
    expect(DEFERRED_QUERY_FEATURES).toContain("one-shot-fallback");
    for (const forbidden of [
      "invalidate",
      "preload",
      "hydrate",
      "optimisticWrite",
      "setWarmTtl",
      "sortClientSide",
    ]) {
      expect(publicSurface).not.toHaveProperty(forbidden);
    }
  });
});
