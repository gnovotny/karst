import { describe, expect, it } from "vitest";
import { encodeTransportTuple } from "@karst/server-operation";

import {
  ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
  ACTIVE_QUERY_KEYS_REVISION,
  decodeActiveQueryKeyRequest,
  encodeActiveQueryKeyRequest,
} from "../../src/query/active-key";
import { QueryBindingImpl, type BindingRuntimePort } from "../../src/query/binding";
import type { QueryEntry } from "../../src/query/entry";
import { readyQueryState } from "../../src/query/state";
import { openBinding, publishSnapshot, setupRuntime, STRING_LIST_CONTRACT } from "./fixtures";

describe("query.active-key-request", () => {
  const encodedArguments = (): string => {
    const encoded = encodeTransportTuple(["Grüezi"]);
    if (!encoded.ok) throw new Error("fixture arguments must encode");
    return encoded.encoded;
  };

  const rawHeader = (value: unknown): string =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

  const MATCHES = [{ routeId: "route:leaf", params: {} }];

  it("round-trips a canonical sorted request without serializing scope", () => {
    const encoded = encodedArguments();
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:leaf",
      matches: MATCHES,
      keys: [
        { queryUseSiteId: "use:b", queryVersion: "query.v1", encodedArguments: encoded },
        { queryUseSiteId: "use:a", queryVersion: "query.v1", encodedArguments: encoded },
      ],
    });

    const decoded = decodeActiveQueryKeyRequest(header);
    expect(decoded).toMatchObject({
      ok: true,
      request: {
        leafRouteId: "route:leaf",
        keys: [
          { queryUseSiteId: "use:a", arguments: ["Grüezi"] },
          { queryUseSiteId: "use:b", arguments: ["Grüezi"] },
        ],
      },
    });
    if (!decoded.ok) throw new Error("request must decode");
    expect(decoded.request).not.toHaveProperty("scope");
    expect(Object.isFrozen(decoded.request.keys[0]?.arguments)).toBe(true);
  });

  it("carries each level's own params in chain order, canonicalizing param order", () => {
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:leaf",
      matches: [
        { routeId: "route:root", params: { id: "outer" } },
        { routeId: "route:leaf", params: { z: "2", id: "inner" } },
      ],
      keys: [],
    });
    const decoded = decodeActiveQueryKeyRequest(header);
    if (!decoded.ok) throw new Error("request must decode");
    expect(decoded.request.matches).toEqual([
      { routeId: "route:root", params: { id: "outer" } },
      { routeId: "route:leaf", params: { id: "inner", z: "2" } },
    ]);
    expect(Object.keys(decoded.request.matches[1]!.params)).toEqual(["id", "z"]);
  });

  it.each([
    ["absent", undefined],
    ["empty", []],
    ["not rows", ["route:leaf"]],
    ["without a route id", [{ params: {} }]],
    ["with an empty route id", [{ routeId: "", params: {} }]],
    ["without params", [{ routeId: "route:leaf" }]],
    ["with array params", [{ routeId: "route:leaf", params: ["a"] }]],
    ["with a non-string param", [{ routeId: "route:leaf", params: { id: 1 } }]],
    ["with an extra field", [{ routeId: "route:leaf", params: {}, data: "x" }]],
  ])("refuses a route match %s", (_name, matches) => {
    expect(
      decodeActiveQueryKeyRequest(
        rawHeader({
          revision: ACTIVE_QUERY_KEYS_REVISION,
          leafRouteId: "route:leaf",
          ...(matches === undefined ? {} : { matches }),
          keys: [],
        }),
      ),
    ).toEqual({ ok: false, reason: "malformed-request" });
  });

  it("retains a complete per-read coverage roster", () => {
    const coverage = Object.freeze({
      revision: 1 as const,
      rosterRevision: 3,
      tokens: Object.freeze(["a".repeat(32), "b".repeat(32)]),
    });
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:leaf",
      matches: MATCHES,
      keys: [
        {
          queryUseSiteId: "use:a",
          queryVersion: "query.v1",
          encodedArguments: encodedArguments(),
          coverage,
        },
      ],
    });
    expect(decodeActiveQueryKeyRequest(header)).toMatchObject({
      ok: true,
      request: { keys: [{ coverage }] },
    });
    expect(
      decodeActiveQueryKeyRequest(
        rawHeader({
          revision: 1,
          leafRouteId: "route:leaf",
          matches: MATCHES,
          keys: [],
        }),
      ),
    ).toEqual({ ok: false, reason: "malformed-request" });
  });

  it("refuses a noncanonical row order", () => {
    const encoded = encodedArguments();
    const header = rawHeader({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:leaf",
      matches: MATCHES,
      keys: [
        { queryUseSiteId: "use:b", queryVersion: "query.v1", encodedArguments: encoded },
        { queryUseSiteId: "use:a", queryVersion: "query.v1", encodedArguments: encoded },
      ],
    });

    expect(decodeActiveQueryKeyRequest(header)).toEqual({
      ok: false,
      reason: "noncanonical-request",
    });
  });

  it("refuses duplicate static-use and argument keys", () => {
    const encoded = encodedArguments();
    const row = {
      queryUseSiteId: "use:a",
      queryVersion: "query.v1",
      encodedArguments: encoded,
    };

    expect(
      decodeActiveQueryKeyRequest(
        rawHeader({
          revision: ACTIVE_QUERY_KEYS_REVISION,
          leafRouteId: "route:leaf",
          matches: MATCHES,
          keys: [row, row],
        }),
      ),
    ).toEqual({ ok: false, reason: "duplicate-key" });
  });

  it("refuses a noncanonical argument tuple", () => {
    expect(
      decodeActiveQueryKeyRequest(
        rawHeader({
          revision: ACTIVE_QUERY_KEYS_REVISION,
          leafRouteId: "route:leaf",
          matches: MATCHES,
          keys: [
            {
              queryUseSiteId: "use:a",
              queryVersion: "query.v1",
              encodedArguments: 'tuple: ["not-canonical"]',
            },
          ],
        }),
      ),
    ).toEqual({ ok: false, reason: "invalid-arguments" });
  });

  it("refuses an oversized request before decoding it", () => {
    expect(decodeActiveQueryKeyRequest("a".repeat(ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES + 1))).toEqual(
      { ok: false, reason: "request-too-large" },
    );
  });

  it("refuses unknown request or row fields", () => {
    const encoded = encodedArguments();
    expect(
      decodeActiveQueryKeyRequest(
        rawHeader({
          revision: ACTIVE_QUERY_KEYS_REVISION,
          leafRouteId: "route:leaf",
          matches: MATCHES,
          keys: [
            {
              queryUseSiteId: "use:a",
              queryVersion: "query.v1",
              encodedArguments: encoded,
              scope: "forged",
            },
          ],
        }),
      ),
    ).toEqual({ ok: false, reason: "malformed-request" });
  });
});

describe("query.single-flight-snapshot", () => {
  it("captures one exact validated active key with the runtime-minted target", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["active-key"],
      scope: test.scope,
    });

    const captured = binding.captureActiveSnapshot();
    if (captured === undefined) throw new Error("active key must be captured");

    expect(captured).toMatchObject({
      versionId: STRING_LIST_CONTRACT.versionId,
      arguments: ["active-key"],
    });
    expect(Object.isFrozen(captured)).toBe(true);
    expect(Object.isFrozen(captured.arguments)).toBe(true);
    expect(
      test.runtime.offerSnapshot({
        target: captured.target,
        sequence: 1,
        value: ["committed"],
      }),
    ).toEqual({ status: "installed" });
  });

  it("installs through a runtime-minted target without caller-supplied correlation", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["single-flight"],
      scope: test.scope,
    });
    const target = binding.captureSnapshotTarget();
    if (target === undefined) throw new Error("active query target must be captured");

    const offered = test.runtime.offerSnapshot({
      target,
      sequence: 1,
      value: ["committed"],
    });

    expect(offered).toEqual({ status: "installed" });
    expect(binding.value()).toEqual(["committed"]);
  });

  it("does not install a snapshot from a superseded producer generation", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["single-flight"],
      scope: test.scope,
    });
    const oldTarget = binding.captureSnapshotTarget();
    if (oldTarget === undefined) throw new Error("old target must be captured");
    expect(binding.refetch()).toBe(true);

    const offered = test.runtime.offerSnapshot({
      target: oldTarget,
      sequence: 1,
      value: ["old"],
    });

    expect(offered).toEqual({ status: "superseded" });
    expect(binding.state().status).toBe("pending");
  });

  it("refuses a correlated snapshot that violates the query result contract", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["single-flight"],
      scope: test.scope,
    });
    const request = test.host.producer.records()[0]!.request;
    const target = binding.captureSnapshotTarget();
    if (target === undefined) throw new Error("query target must be captured");

    const offered = test.runtime.offerSnapshot({
      target,
      sequence: 1,
      value: [42],
    });

    expect(offered).toMatchObject({
      status: "refused",
      fault: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        repair: { params: { phase: "adapter", generation: request.generation } },
      },
    });
    expect(binding.state().status).toBe("failed");
  });

  it("does not regress a query when an older action response arrives last", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["single-flight"],
      scope: test.scope,
    });
    const target = binding.captureSnapshotTarget();
    if (target === undefined) throw new Error("query target must be captured");
    const offer = (sequence: number, value: string) =>
      test.runtime.offerSnapshot({
        target,
        sequence,
        value: [value],
      });

    expect(offer(2, "B")).toEqual({ status: "installed" });
    expect(offer(1, "A")).toEqual({ status: "superseded" });
    expect(binding.value()).toEqual(["B"]);
  });

  it("turns a malformed snapshot offer into a coded refusal", () => {
    const test = setupRuntime();

    const offered = test.runtime.offerSnapshot(null as never);

    expect(offered).toMatchObject({
      status: "refused",
      fault: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        repair: { params: { phase: "fence" } },
      },
    });
  });

  it("refuses a target that was not minted by this runtime", () => {
    const test = setupRuntime();
    const other = setupRuntime();
    const binding = openBinding<readonly string[]>(other.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["other"],
      scope: other.scope,
    });
    const target = binding.captureSnapshotTarget();
    if (target === undefined) throw new Error("foreign target must be captured");

    expect(test.runtime.offerSnapshot({ target, sequence: 1, value: [] })).toMatchObject({
      status: "refused",
      fault: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        repair: { params: { phase: "fence" } },
      },
    });
  });

  it("contains a snapshot offer whose target getter throws", () => {
    const test = setupRuntime();
    const hostile = Object.defineProperties(Object.create(null), {
      target: {
        enumerable: true,
        get: () => {
          throw new Error("hostile target");
        },
      },
      sequence: { enumerable: true, value: 1 },
      value: { enumerable: true, value: [] },
    });

    expect(() => test.runtime.offerSnapshot(hostile)).not.toThrow();
    expect(test.runtime.offerSnapshot(hostile)).toMatchObject({
      status: "refused",
      fault: { code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" },
    });
  });

  it("snapshots stateful accessors once before validation and install", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["single-flight"],
      scope: test.scope,
    });
    const target = binding.captureSnapshotTarget();
    if (target === undefined) throw new Error("query target must be captured");
    let reads = 0;
    const stateful = Object.defineProperties(Object.create(null), {
      target: {
        enumerable: true,
        get: () => {
          reads += 1;
          if (reads > 1) throw new Error("target read twice");
          return target;
        },
      },
      sequence: { enumerable: true, value: 1 },
      value: { enumerable: true, value: ["committed"] },
    });

    expect(() => test.runtime.offerSnapshot(stateful)).not.toThrow();
    expect(
      test.runtime.offerSnapshot({
        target,
        sequence: 2,
        value: ["newer"],
      }),
    ).toEqual({ status: "installed" });
    expect(reads).toBe(1);
    expect(binding.value()).toEqual(["newer"]);
  });
});

describe("binding attachment fence", () => {
  it("rejects an old attachment delivery even when the same entry object is reattached", () => {
    const runtime: BindingRuntimePort = {
      selectBinding: () => ({ ok: true }),
      refetchBinding: () => false,
      captureSnapshotTarget: () => undefined,
      captureActiveSnapshot: () => undefined,
      disposeBinding: () => undefined,
    };
    const binding = new QueryBindingImpl({
      identity: { owner: "owner", occurrence: "read" },
      subscriberKey: "owner\u0000read",
      runtime,
    });
    const entry = {} as QueryEntry;
    const oldAttachment = binding.attachEntry(entry);
    binding.detachEntry();
    const currentAttachment = binding.attachEntry(entry);

    binding.publishEntryState(entry, oldAttachment, readyQueryState(Object.freeze(["old"])));
    expect(binding.state().status).toBe("pending");

    binding.publishEntryState(
      entry,
      currentAttachment,
      readyQueryState(Object.freeze(["current"])),
    );
    expect(binding.latest()).toEqual(["current"]);
  });
});

describe("owner-scoped binding state notifications", () => {
  it("notifies public state changes and stops after unsubscribe or disposal", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    const statuses: string[] = [];
    const unsubscribe = binding.onStateChange((state) => {
      statuses.push(state.status);
    });

    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const record = test.host.producer.records()[0]!;
    publishSnapshot(test, record.request.generation, ["ready"]);
    expect(statuses).toContain("pending");
    expect(statuses.at(-1)).toBe("ready");

    unsubscribe();
    record.sink.publish({
      type: "disconnect",
      generation: record.request.generation,
    });
    expect(statuses.at(-1)).toBe("ready");

    let callsAfterResubscribe = 0;
    binding.onStateChange(() => {
      callsAfterResubscribe += 1;
    });
    binding.dispose();
    const callsAtDispose = callsAfterResubscribe;
    record.sink.publish({
      type: "snapshot",
      generation: record.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: ["late"],
    });
    expect(callsAfterResubscribe).toBe(callsAtDispose);
  });

  it("lets a notification listener dispose during select and completes teardown before return", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    const statuses: string[] = [];
    binding.onStateChange((state) => {
      statuses.push(state.status);
      if (state.status === "pending") binding.dispose();
    });

    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });

    expect(statuses).toEqual(["pending"]);
    expect(binding.state().status).toBe("unresolved");
    expect(test.host.producer.records().every((record) => record.disposed)).toBe(true);
  });
});

describe("query.initial-and-disconnect", () => {
  it("publishes an authoritative empty collection as frozen ready data", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["empty"],
      scope: test.scope,
    });
    const record = test.host.producer.records()[0]!;
    publishSnapshot(test, record.request.generation, []);

    expect(binding.state()).toEqual({
      status: "ready",
      value: [],
      latest: [],
      error: undefined,
    });
    expect(Object.isFrozen(binding.value())).toBe(true);
  });

  it("distinguishes pre-value pending from post-value stale without error", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const generation = test.host.producer.records()[0]!.request.generation;
    expect(binding.state().status).toBe("pending");
    test.host.producer.record(generation)!.sink.publish({
      type: "disconnect",
      generation,
    });
    expect(binding.state()).toEqual({
      status: "pending",
      latest: undefined,
      error: undefined,
    });

    publishSnapshot(test, generation, ["a"]);
    test.host.producer.record(generation)!.sink.publish({
      type: "disconnect",
      generation,
    });
    expect(binding.state()).toEqual({
      status: "stale",
      value: ["a"],
      latest: ["a"],
      error: undefined,
    });
  });
});

describe("query.failure-and-recovery", () => {
  it("keeps an initial terminal failure sticky across disconnect and honors retryability", () => {
    const retryable = setupRuntime();
    const retryableBinding = openBinding<readonly string[]>(retryable.runtime, "retryable");
    retryableBinding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: retryable.scope,
    });
    const retryableRecord = retryable.host.producer.records()[0]!;
    retryableRecord.sink.publish({
      type: "failure",
      generation: retryableRecord.request.generation,
      failure: {
        code: "OFFLINE",
        fault: "system",
        message: "offline",
        retryable: true,
      },
    });
    const retryableError = retryableBinding.error();
    retryableRecord.sink.publish({
      type: "disconnect",
      generation: retryableRecord.request.generation,
    });
    expect(retryableBinding.state()).toEqual({
      status: "failed",
      latest: undefined,
      error: retryableError,
    });
    expect(retryableBinding.refetch()).toBe(true);

    const nonretryable = setupRuntime();
    const nonretryableBinding = openBinding<readonly string[]>(
      nonretryable.runtime,
      "nonretryable",
    );
    nonretryableBinding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: nonretryable.scope,
    });
    const nonretryableRecord = nonretryable.host.producer.records()[0]!;
    nonretryableRecord.sink.publish({
      type: "failure",
      generation: nonretryableRecord.request.generation,
      failure: {
        code: "DENIED",
        fault: "system",
        message: "repair required",
        retryable: false,
      },
    });
    const nonretryableError = nonretryableBinding.error();
    nonretryableRecord.sink.publish({
      type: "disconnect",
      generation: nonretryableRecord.request.generation,
    });
    expect(nonretryableBinding.state()).toEqual({
      status: "failed",
      latest: undefined,
      error: nonretryableError,
    });
    expect(nonretryableBinding.refetch()).toBe(false);
  });

  it("projects sticky initial failure and stale refresh failure, then recovers only on success", () => {
    const test = setupRuntime();
    const binding = openBinding<readonly string[]>(test.runtime);
    binding.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["a"],
      scope: test.scope,
    });
    const first = test.host.producer.records()[0]!;
    first.sink.publish({
      type: "failure",
      generation: first.request.generation,
      failure: {
        code: "OFFLINE",
        fault: "system",
        message: "offline",
        retryable: true,
      },
    });
    expect(binding.state().status).toBe("failed");
    expect(binding.error()?.message).toBe("offline");

    expect(binding.refetch()).toBe(true);
    const second = test.host.producer.records()[1]!;
    publishSnapshot(test, second.request.generation, ["a"]);
    expect(binding.state().status).toBe("ready");
    expect(binding.error()).toBeUndefined();

    expect(binding.refetch()).toBe(true);
    const third = test.host.producer.records()[2]!;
    third.sink.publish({
      type: "failure",
      generation: third.request.generation,
      failure: {
        code: "REFRESH",
        fault: "system",
        message: "refresh failed",
        retryable: true,
      },
    });
    expect(binding.state().status).toBe("stale");
    expect(binding.latest()).toEqual(["a"]);
    expect(binding.error()?.message).toBe("refresh failed");
  });
});
