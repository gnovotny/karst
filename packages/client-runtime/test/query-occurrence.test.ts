import {
  DEFERRED_QUERY_FEATURES,
  KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
  KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  createQueryRuntime,
  occurrenceFault,
  type QueryBinding,
  type QueryProducerEvent,
  type QueryScopeId,
  type QuerySelection,
  type QueryState,
  type QueryStateListener,
} from "@karst/server-operation/query";
import type {
  QueryFacet,
  QueryFacetEvent,
  QueryFacetSink,
} from "@karst/server-operation/query/testing/queries";
import { describe, expect, it } from "vitest";

import type {
  QueryOccurrenceResourcePort,
  QueryOccurrenceRuntimePort,
} from "../src/query-occurrence";
import { ManagedResourceRegistry } from "../src/managed-resources.js";
import {
  NON_RETRYABLE_FAILURE,
  RETRYABLE_FAILURE,
  STRING_LIST_CONTRACT,
  STRING_LIST_V2_CONTRACT,
  TODO_LIST_CONTRACT,
  createMemoryAdapterHarness,
  createMemoryOccurrenceHarness,
  createOccurrenceHarness,
  expectImplemented,
  hostileFacetReport,
  latestProducer,
  publish,
  publishSnapshot,
  queryOccurrenceSurface,
  sharedOccurrenceHarness,
  type TodoRow,
} from "./query-fixtures";

const occurrenceSurface = queryOccurrenceSurface;

const DEFERRED_CLIENT_RUNTIME_QUERY_ENTRY_POINTS = Object.freeze([
  ...DEFERRED_QUERY_FEATURES,
  // Authored and catalog spellings of deferred features omitted by the shared inventory.
  "enabled",
  "keepPreviousData",
  "List",
  "ListItem",
  // Executable API spellings used by the adversarial probes.
  "preloadQuery",
  "retainSnapshot",
  "keepPrevious",
  "setEnabled",
  "warmTtlMs",
  "dynamicQuerySelect",
  // Conventional executable spellings of the remaining deferred capabilities.
  "retainedSnapshot",
  "remountRetention",
  "hotVersionCarryover",
  "oneShotFallback",
  "dynamicQuerySelection",
  "crossPrincipalCaching",
] as const);

function producerEvents(generation: number, label: string): readonly QueryProducerEvent[] {
  return [
    {
      type: "snapshot",
      generation,
      authority: "server-committed",
      completeness: "complete",
      value: [`${label}-snapshot`],
    },
    {
      type: "delta",
      generation,
      authority: "server-committed",
      completeness: "complete",
      value: [`${label}-delta`],
    },
    {
      type: "failure",
      generation,
      failure: RETRYABLE_FAILURE,
    },
    { type: "disconnect", generation },
    { type: "close", generation },
  ];
}

function successfulRuntimePort<Result>(
  binding: QueryBinding<Result>,
  identities: object[] = [],
): QueryOccurrenceRuntimePort {
  return {
    openBinding: <Opened = unknown>(identity: object) => {
      identities.push(identity);
      return {
        ok: true,
        binding: binding as unknown as QueryBinding<Opened>,
      };
    },
  } as QueryOccurrenceRuntimePort;
}

function resourceRecorder(): {
  readonly port: QueryOccurrenceResourcePort;
  readonly registrations: Array<{
    readonly owner: string;
    readonly kind: "cleanup";
    readonly release: () => void;
  }>;
  readonly consumptions: Array<{
    readonly owner: string;
    readonly token: number;
  }>;
} {
  const registrations: Array<{
    readonly owner: string;
    readonly kind: "cleanup";
    readonly release: () => void;
  }> = [];
  const consumptions: Array<{ readonly owner: string; readonly token: number }> = [];
  return {
    port: {
      register: (owner, kind, release) => {
        registrations.push({ owner, kind, release });
        return 41;
      },
      consume: (owner, token) => {
        consumptions.push({ owner, token });
      },
    },
    registrations,
    consumptions,
  };
}

function bindingDouble<Result>(
  overrides: Partial<QueryBinding<Result>> = {},
): QueryBinding<Result> {
  const identity = Object.freeze({
    owner: "guard-owner",
    occurrence: "guard-read",
  });
  const state = Object.freeze({
    status: "unresolved" as const,
    latest: undefined,
    error: undefined,
  });
  return {
    identity,
    select: () => ({ ok: true }),
    state: () => state,
    value: () => undefined,
    latest: () => undefined,
    error: () => undefined,
    onStateChange: () => () => undefined,
    refetch: () => false,
    captureSnapshotTarget: () => undefined,
    captureActiveSnapshot: () => undefined,
    dispose: () => undefined,
    ...overrides,
  };
}

describe("query.guard-coverage", () => {
  it("forwards the exact frozen subscriber identity and returns an open refusal before registering cleanup", () => {
    const identities: object[] = [];
    const resources = resourceRecorder();
    const binding = bindingDouble();
    const opened = occurrenceSurface.createQueryOccurrence({
      owner: "exact-owner",
      occurrence: "exact-read",
      runtime: successfulRuntimePort(binding, identities),
      resources: resources.port,
    });
    expect(opened.ok).toBe(true);
    expect(identities).toEqual([{ owner: "exact-owner", occurrence: "exact-read" }]);
    expect(Object.isFrozen(identities[0])).toBe(true);
    expect(resources.registrations).toHaveLength(1);

    const refusedFault = occurrenceFault({ phase: "binding" });
    const refusalEnvelope = Object.freeze({
      ok: false as const,
      fault: refusedFault,
    });
    const refusedResources = resourceRecorder();
    const refused = occurrenceSurface.createQueryOccurrence({
      owner: "refused-owner",
      occurrence: "refused-read",
      runtime: {
        openBinding: () => refusalEnvelope,
      },
      resources: refusedResources.port,
    });
    expect(refused).toBe(refusalEnvelope);
    expect(refusedResources.registrations).toEqual([]);
  });

  it("projects every binding fact and callback without translating arguments, results or listener identity", () => {
    const selection: QuerySelection<readonly [string], readonly string[]> = {
      contract: STRING_LIST_CONTRACT,
      arguments: ["exact-selection"],
      scope: Object.freeze(Object.create(null) as object) as QueryScopeId,
    };
    const value = Object.freeze(["value"]);
    const state: QueryState<readonly string[]> = Object.freeze({
      status: "stale",
      value,
      latest: value,
      error: RETRYABLE_FAILURE,
    });
    const selectResult = Object.freeze({
      ok: false as const,
      fault: occurrenceFault({ phase: "binding" }),
    });
    const unsubscribe = (): void => undefined;
    const listener: QueryStateListener<readonly string[]> = () => undefined;
    const calls: {
      selection?: QuerySelection<readonly [string], readonly string[]>;
      listener?: QueryStateListener<readonly string[]>;
    } = {};
    const binding = bindingDouble<readonly string[]>({
      select: (received) => {
        calls.selection = received as unknown as typeof selection;
        return selectResult;
      },
      state: () => state,
      value: () => value,
      latest: () => value,
      error: () => RETRYABLE_FAILURE,
      onStateChange: (received) => {
        calls.listener = received;
        return unsubscribe;
      },
      refetch: () => true,
    });
    const resources = resourceRecorder();
    const opened = occurrenceSurface.createQueryOccurrence<readonly string[]>({
      owner: "guard-owner",
      occurrence: "guard-read",
      runtime: successfulRuntimePort(binding),
      resources: resources.port,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("guard binding refused");

    expect(opened.occurrence.identity).toBe(binding.identity);
    expect(opened.occurrence()).toBe(value);
    expect(opened.occurrence.select(selection)).toBe(selectResult);
    expect(calls.selection).toBe(selection);
    expect(opened.occurrence.state()).toBe(state);
    expect(opened.occurrence.latest()).toBe(value);
    expect(opened.occurrence.error()).toBe(RETRYABLE_FAILURE);
    expect(opened.occurrence.onStateChange(listener)).toBe(unsubscribe);
    expect(calls.listener).toBe(listener);
    expect(opened.occurrence.refetch()).toBe(true);
  });

  it("registers the exact structural cleanup and makes it re-entrantly idempotent before binding disposal", () => {
    const resources = resourceRecorder();
    let disposeCount = 0;
    let reentered = false;
    const binding = bindingDouble({
      dispose: () => {
        disposeCount += 1;
        if (!reentered) {
          reentered = true;
          resources.registrations[0]!.release();
        }
      },
    });
    occurrenceSurface.createQueryOccurrence({
      owner: "structural-owner",
      occurrence: "structural-read",
      runtime: successfulRuntimePort(binding),
      resources: resources.port,
    });
    expect(resources.registrations).toHaveLength(1);
    expect(resources.registrations[0]).toMatchObject({
      owner: "structural-owner",
      kind: "cleanup",
    });

    resources.registrations[0]!.release();
    resources.registrations[0]!.release();
    expect(disposeCount).toBe(1);
  });

  it("consumes the exact ledger token before explicit disposal and still disposes the binding once", () => {
    const events: string[] = [];
    const resources = resourceRecorder();
    const port: QueryOccurrenceResourcePort = {
      register: resources.port.register,
      consume: (owner, token) => {
        events.push(`consume:${owner}:${token}`);
        resources.port.consume(owner, token);
      },
    };
    const binding = bindingDouble({
      dispose: () => {
        events.push("binding.dispose");
      },
    });
    const opened = occurrenceSurface.createQueryOccurrence({
      owner: "explicit-owner",
      occurrence: "explicit-read",
      runtime: successfulRuntimePort(binding),
      resources: port,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("guard binding refused");

    opened.occurrence.dispose();
    opened.occurrence.dispose();
    expect(events).toEqual(["consume:explicit-owner:41", "binding.dispose"]);
    expect(resources.consumptions).toEqual([{ owner: "explicit-owner", token: 41 }]);
  });

  it("keeps a throwing structural binding disposal visible to releaseOwner", () => {
    const failure = new Error("binding disposal failed");
    const registry = new ManagedResourceRegistry();
    const binding = bindingDouble({
      dispose: () => {
        throw failure;
      },
    });
    occurrenceSurface.createQueryOccurrence({
      owner: "throwing-owner",
      occurrence: "throwing-read",
      runtime: successfulRuntimePort(binding),
      resources: registry,
    });
    expect(registry.releaseOwner("throwing-owner")).toEqual([
      { owner: "throwing-owner", kind: "cleanup", error: failure },
    ]);
  });

  it("freezes both the callable occurrence surface and its successful result envelope", () => {
    const resources = resourceRecorder();
    const opened = occurrenceSurface.createQueryOccurrence({
      owner: "frozen-owner",
      occurrence: "frozen-read",
      runtime: successfulRuntimePort(bindingDouble()),
      resources: resources.port,
    });
    expect(opened.ok).toBe(true);
    expect(Object.isFrozen(opened)).toBe(true);
    if (!opened.ok) throw new Error("guard binding refused");
    expect(Object.isFrozen(opened.occurrence)).toBe(true);
  });

  it("does not launder a provisional partial facet event into authoritative occurrence state", () => {
    let facetSink: QueryFacetSink | undefined;
    const facet: QueryFacet = {
      open: (_request, sink) => {
        facetSink = sink;
        return Object.freeze({ dispose: () => undefined });
      },
    };
    const faults: Array<{ readonly code: string }> = [];
    const runtime = createQueryRuntime({
      producer: facet,
      onFault: (fault) => faults.push(fault),
    });
    const scope = Object.freeze(Object.create(null) as object) as QueryScopeId;
    const resources = resourceRecorder();
    const opened = occurrenceSurface.createQueryOccurrence<readonly string[]>({
      owner: "authority-owner",
      occurrence: "authority-read",
      runtime,
      resources: resources.port,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("authority binding refused");
    opened.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["authority"],
      scope,
    });
    expect(facetSink).toBeDefined();
    facetSink!.publish({
      type: "snapshot",
      generation: 1,
      authority: "provisional",
      completeness: "partial",
      value: ["sneaky"],
    } as unknown as QueryFacetEvent);
    expect(opened.occurrence.state().status).not.toBe("ready");
    expect(opened.occurrence.latest()).toBeUndefined();
    expect(faults).toMatchObject([{ code: KST_QUERY_PRODUCER_INVARIANT_BROKEN }]);
  });
});

describe("query.three-way-total-state", () => {
  it("projects all five query states and every specified transition without re-modelling them", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    const { occurrence } = test;
    expect(occurrence.state()).toEqual({
      status: "unresolved",
      latest: undefined,
      error: undefined,
    });

    expect(
      occurrence.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["all"],
        scope: test.scope,
      }),
    ).toEqual({ ok: true });
    expect(occurrence.state().status).toBe("pending");
    const initial = latestProducer(test);

    publish(initial, { type: "disconnect" });
    expect(occurrence.state().status).toBe("pending");
    publish(initial, { type: "failure", failure: RETRYABLE_FAILURE });
    expect(occurrence.state()).toMatchObject({
      status: "failed",
      latest: undefined,
      error: RETRYABLE_FAILURE,
    });
    expect(occurrence.refetch()).toBe(true);
    expect(occurrence.state().status).toBe("pending");

    const recovery = latestProducer(test);
    publishSnapshot(recovery, ["first"]);
    expect(occurrence.state()).toMatchObject({
      status: "ready",
      value: ["first"],
      latest: ["first"],
      error: undefined,
    });
    publish(recovery, { type: "disconnect" });
    expect(occurrence.state()).toMatchObject({
      status: "stale",
      value: ["first"],
      error: undefined,
    });
    publishSnapshot(recovery, ["reconnected"]);
    expect(occurrence.state().status).toBe("ready");

    expect(occurrence.refetch()).toBe(true);
    expect(occurrence.state()).toMatchObject({
      status: "stale",
      latest: ["reconnected"],
    });
    const refresh = latestProducer(test);
    publish(refresh, { type: "failure", failure: RETRYABLE_FAILURE });
    expect(occurrence.state()).toMatchObject({
      status: "stale",
      latest: ["reconnected"],
      error: RETRYABLE_FAILURE,
    });
    expect(occurrence.refetch()).toBe(true);
    publishSnapshot(latestProducer(test), ["fresh"]);
    expect(occurrence.state().status).toBe("ready");

    expect(occurrence.select(undefined)).toEqual({ ok: true });
    expect(occurrence.state().status).toBe("unresolved");
  });

  it("forwards the shared substrate trace corpus through Memory without translating requests or events", () => {
    const test = createMemoryAdapterHarness("disposal-erasure");
    const subscription = test.producer.open(test.request, {
      publish: (event) => test.events.push(event),
    });
    expect(test.facet.commitSnapshot(test.correlation, test.scenario.rows)).toBe(true);
    expect(test.events).toHaveLength(1);
    expect(test.events[0]).toMatchObject({
      type: "snapshot",
      generation: test.request.generation,
      authority: "server-committed",
      completeness: "complete",
    });
    const event = test.events[0];
    expect(event?.type).toBe("snapshot");
    if (event?.type !== "snapshot") {
      throw new Error("Memory adapter did not publish a snapshot");
    }
    expect(Object.isFrozen(event.value)).toBe(true);

    subscription.dispose();
    expect(test.facet.commitSnapshot(test.correlation, test.scenario.rows)).toBe(false);
  });

  it("projects Memory state as the real query runtime producer", () => {
    const test = createMemoryOccurrenceHarness<readonly string[]>();
    const args = ["through-adapter"] as const;
    expect(
      test.occurrence.select({
        contract: STRING_LIST_CONTRACT,
        arguments: args,
        scope: test.scope,
      }),
    ).toEqual({ ok: true });
    expect(test.occurrence.state().status).toBe("pending");

    const open = test.lastOpen();
    expect(open, "selection should reach Memory through the runtime adapter").toBeDefined();
    if (open === undefined) {
      throw new Error("Memory adapter did not open the query facet");
    }
    expect(open.versionId).toBe(STRING_LIST_CONTRACT.versionId);
    expect(open.arguments).toEqual(args);
    expect(open.scope).toBe(test.scope);

    expect(test.facet.commitSnapshot(open, ["observed-through-adapter"])).toBe(true);
    expect(test.occurrence.state()).toMatchObject({
      status: "ready",
      value: ["observed-through-adapter"],
      latest: ["observed-through-adapter"],
      error: undefined,
    });
    expect(test.occurrence()).toEqual(["observed-through-adapter"]);
    expect(test.faults).toEqual([]);
  });
});

describe("query.initial-and-disconnect", () => {
  it("keeps pre-value disconnect pending and post-value disconnect stale without inventing an error", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["disconnect"],
      scope: test.scope,
    });
    const record = latestProducer(test);
    expect(test.occurrence.state().status).toBe("pending");
    publish(record, { type: "disconnect" });
    expect(test.occurrence.state()).toEqual({
      status: "pending",
      latest: undefined,
      error: undefined,
    });

    publishSnapshot(record, ["authoritative"]);
    publish(record, { type: "disconnect" });
    expect(test.occurrence.state()).toMatchObject({
      status: "stale",
      value: ["authoritative"],
      latest: ["authoritative"],
      error: undefined,
    });
  });
});

describe("query.failure-and-recovery", () => {
  it("keeps initial failure sticky and refresh failure stale until exact-owner authoritative recovery", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["failure"],
      scope: test.scope,
    });
    const initial = latestProducer(test);
    publish(initial, { type: "failure", failure: RETRYABLE_FAILURE });
    expect(test.occurrence.state().status).toBe("failed");
    expect(test.host.producer.records()).toHaveLength(1);

    expect(test.occurrence.refetch()).toBe(true);
    publishSnapshot(latestProducer(test), ["recovered"]);
    expect(test.occurrence.state().status).toBe("ready");
    expect(test.occurrence.refetch()).toBe(true);
    const refresh = latestProducer(test);
    publish(refresh, { type: "failure", failure: RETRYABLE_FAILURE });
    expect(test.occurrence.state()).toMatchObject({
      status: "stale",
      latest: ["recovered"],
      error: RETRYABLE_FAILURE,
    });
    expect(test.host.producer.records()).toHaveLength(3);

    expect(test.occurrence.refetch()).toBe(true);
    publishSnapshot(latestProducer(test), ["fresh"]);
    expect(test.occurrence.state()).toMatchObject({
      status: "ready",
      latest: ["fresh"],
      error: undefined,
    });
  });
});

describe("query.exact-switch", () => {
  it("makes latest current-key-only across argument, version and scope changes and detaches before attach", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["old"],
      scope: test.scope,
    });
    const old = latestProducer(test);
    publishSnapshot(old, ["old"]);
    expect(test.occurrence.latest()).toEqual(["old"]);

    const observationsDuringDispose: Array<{
      readonly status: string;
      readonly latest: readonly string[] | undefined;
    }> = [];
    test.host.producer.onDispose(() => {
      observationsDuringDispose.push({
        status: test.occurrence.state().status,
        latest: test.occurrence.latest(),
      });
    });
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["new-argument"],
      scope: test.scope,
    });
    expect(observationsDuringDispose[0]).toEqual({
      status: "unresolved",
      latest: undefined,
    });
    expect(test.occurrence.state().status).toBe("pending");
    expect(test.occurrence()).toBeUndefined();
    expect(test.occurrence.latest()).toBeUndefined();

    test.host.producer.onDispose(undefined);
    test.occurrence.select({
      contract: STRING_LIST_V2_CONTRACT,
      arguments: ["new-version"],
      scope: test.scope,
    });
    expect(test.occurrence.state().status).toBe("pending");
    expect(test.occurrence.latest()).toBeUndefined();

    const nextScope = test.host.mintScope("next");
    test.occurrence.select({
      contract: STRING_LIST_V2_CONTRACT,
      arguments: ["new-version"],
      scope: nextScope,
    });
    expect(test.occurrence.state().status).toBe("pending");
    expect(test.occurrence.latest()).toBeUndefined();
  });

  it("transactionally clears an active selection to unresolved", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["selected"],
      scope: test.scope,
    });
    publishSnapshot(latestProducer(test), ["selected"]);
    expect(test.occurrence.select(undefined)).toEqual({ ok: true });
    expect(test.occurrence.state().status).toBe("unresolved");
    expect(test.occurrence.latest()).toBeUndefined();
  });

  it("fences every late event kind from switched, superseded, retired-scope and disposed generations", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["old"],
      scope: test.scope,
    });
    const old = latestProducer(test);
    publishSnapshot(old, ["old"]);
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["current"],
      scope: test.scope,
    });

    const switchedState = test.occurrence.state();
    for (const event of producerEvents(old.request.generation, "switched")) {
      old.sink.publish(event);
      expect(test.occurrence.state()).toBe(switchedState);
      expect(test.occurrence()).toBeUndefined();
      expect(test.occurrence.latest()).toBeUndefined();
      expect(test.occurrence.error()).toBeUndefined();
    }

    const current = latestProducer(test);
    publishSnapshot(current, ["current"]);
    expect(test.occurrence.refetch()).toBe(true);
    const refresh = latestProducer(test);
    const supersededState = test.occurrence.state();
    for (const event of producerEvents(current.request.generation, "superseded")) {
      current.sink.publish(event);
      expect(test.occurrence.state()).toBe(supersededState);
      expect(test.occurrence()).toEqual(["current"]);
      expect(test.occurrence.latest()).toEqual(["current"]);
      expect(test.occurrence.error()).toBeUndefined();
    }
    publishSnapshot(refresh, ["refreshed"]);
    expect(test.occurrence.state()).toMatchObject({
      status: "ready",
      value: ["refreshed"],
      latest: ["refreshed"],
    });

    test.runtime.retireScope(test.scope);
    expect(test.occurrence.state().status).toBe("unresolved");
    const retiredState = test.occurrence.state();
    for (const event of producerEvents(refresh.request.generation, "retired-scope")) {
      refresh.sink.publish(event);
      expect(test.occurrence.state()).toBe(retiredState);
      expect(test.occurrence()).toBeUndefined();
      expect(test.occurrence.latest()).toBeUndefined();
      expect(test.occurrence.error()).toBeUndefined();
    }

    const nextScope = test.host.mintScope("surviving");
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["current"],
      scope: nextScope,
    });
    const next = latestProducer(test);
    test.registry.releaseOwner("owner");
    const disposedState = test.occurrence.state();
    for (const event of producerEvents(next.request.generation, "disposed-owner")) {
      next.sink.publish(event);
      expect(test.occurrence.state()).toBe(disposedState);
      expect(test.occurrence()).toBeUndefined();
      expect(test.occurrence.latest()).toBeUndefined();
      expect(test.occurrence.error()).toBeUndefined();
    }
  });
});

describe("query.scope-retirement", () => {
  it("erases old opaque-scope state before a surviving occurrence may attach to a new scope", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["authorized"],
      scope: test.scope,
    });
    const old = latestProducer(test);
    publishSnapshot(old, ["authorized"]);
    test.runtime.retireScope(test.scope);
    expect(test.occurrence.state().status).toBe("unresolved");
    expect(test.occurrence.latest()).toBeUndefined();
    expect(test.host.producer.record(old.request.generation)?.disposed).toBe(true);

    const refused = expectImplemented("QueryOccurrence.select refusal", () =>
      test.occurrence.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["authorized"],
        scope: test.scope,
      }),
    );
    expect(refused).toMatchObject({
      ok: false,
      fault: { code: KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN },
    });
    const replacement = test.host.mintScope("replacement");
    expect(
      test.occurrence.select({
        contract: STRING_LIST_CONTRACT,
        arguments: ["authorized"],
        scope: replacement,
      }),
    ).toEqual({ ok: true });
    expect(test.occurrence.state().status).toBe("pending");
  });
});

describe("query.refetch-generation", () => {
  it("coalesces same-entry refetch and preserves stale-with-value versus pending-without-value", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    expect(test.occurrence.refetch()).toBe(false);
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["exact"],
      scope: test.scope,
    });
    expect(test.occurrence.state().status).toBe("pending");
    expect(test.occurrence.refetch()).toBe(true);
    expect(test.occurrence.refetch()).toBe(false);
    expect(test.occurrence.state().status).toBe("pending");
    expect(test.host.producer.records()).toHaveLength(2);

    publishSnapshot(latestProducer(test), ["kept"]);
    expect(test.occurrence.refetch()).toBe(true);
    expect(test.occurrence.refetch()).toBe(false);
    expect(test.occurrence.state()).toMatchObject({
      status: "stale",
      latest: ["kept"],
    });
    expect(test.host.producer.records()).toHaveLength(3);
  });

  it("makes unresolved and non-retryable refetch no-ops and never starts an automatic retry loop", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    expect(test.occurrence.refetch()).toBe(false);
    expect(test.host.producer.records()).toHaveLength(0);
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["denied"],
      scope: test.scope,
    });
    const record = latestProducer(test);
    publish(record, { type: "failure", failure: NON_RETRYABLE_FAILURE });
    const generationCount = test.host.producer.records().length;
    expect(test.occurrence.refetch()).toBe(false);
    expect(test.host.producer.records()).toHaveLength(generationCount);
    expect(test.occurrence.state().status).toBe("failed");
  });
});

describe("query.share-and-dispose", () => {
  it("returns a coded duplicate-subscriber refusal instead of throwing", () => {
    const test = createOccurrenceHarness("duplicate-owner", "same-read");
    const refused = expectImplemented("createQueryOccurrence refusal", () =>
      occurrenceSurface.createQueryOccurrence({
        owner: "duplicate-owner",
        occurrence: "same-read",
        runtime: test.runtime,
        resources: test.registry,
      }),
    );
    expect(refused).toMatchObject({
      ok: false,
      fault: { code: KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN },
    });
    expect(test.registry.ownerTokens("duplicate-owner")).toHaveLength(1);
  });

  it("shares one producer across owners, disposes independently, and synchronously erases the final entry", () => {
    const one = createOccurrenceHarness<readonly string[]>("owner-one");
    const two = sharedOccurrenceHarness<readonly string[]>(one, "owner-two");
    const selection = {
      contract: STRING_LIST_CONTRACT,
      arguments: ["shared"] as const,
      scope: one.scope,
    };
    one.occurrence.select(selection);
    two.occurrence.select(selection);
    expect(one.occurrence.identity).toEqual({
      owner: "owner-one",
      occurrence: "query-read",
    });
    expect(two.occurrence.identity).toEqual({
      owner: "owner-two",
      occurrence: "query-read",
    });
    expect(one.occurrence.identity).not.toEqual(two.occurrence.identity);
    expect(one.host.producer.records()).toHaveLength(1);
    const shared = latestProducer(one);
    publishSnapshot(shared, ["shared"]);
    expect(one.occurrence.latest()).toEqual(["shared"]);
    expect(two.occurrence.latest()).toEqual(["shared"]);
    expect(one.registry.ownerTokens("owner-one")).toHaveLength(1);
    expect(one.registry.ownerTokens("owner-two")).toHaveLength(1);

    expect(one.registry.releaseOwner("owner-one")).toEqual([]);
    expect(one.occurrence.state()).toEqual({
      status: "unresolved",
      latest: undefined,
      error: undefined,
    });
    expect(one.occurrence()).toBeUndefined();
    expect(one.occurrence.latest()).toBeUndefined();
    expect(one.occurrence.error()).toBeUndefined();
    expect(one.host.producer.record(shared.request.generation)?.disposed).toBe(false);
    expect(two.occurrence.latest()).toEqual(["shared"]);
    expect(one.registry.releaseOwner("owner-two")).toEqual([]);
    expect(two.occurrence.state()).toEqual({
      status: "unresolved",
      latest: undefined,
      error: undefined,
    });
    expect(two.occurrence()).toBeUndefined();
    expect(two.occurrence.latest()).toBeUndefined();
    expect(two.occurrence.error()).toBeUndefined();
    expect(one.host.producer.record(shared.request.generation)?.disposed).toBe(true);

    const remount = sharedOccurrenceHarness<readonly string[]>(one, "owner-three");
    remount.occurrence.select(selection);
    expect(remount.occurrence.state().status).toBe("pending");
    expect(remount.occurrence.latest()).toBeUndefined();
    expect(one.host.producer.records()).toHaveLength(2);
    publishSnapshot(shared, ["late-old"]);
    expect(remount.occurrence.latest()).toBeUndefined();
  });
});

describe("query.authoritative-only", () => {
  it("projects an authoritative empty collection as ready with a frozen array, never as absence", () => {
    const test = createOccurrenceHarness<readonly TodoRow[]>();
    test.occurrence.select({
      contract: TODO_LIST_CONTRACT,
      arguments: ["none"],
      scope: test.scope,
    });
    publishSnapshot(latestProducer(test), []);
    expect(test.occurrence.state()).toMatchObject({
      status: "ready",
      value: [],
      latest: [],
      error: undefined,
    });
    expect(test.occurrence()).not.toBeUndefined();
    expect(Object.isFrozen(test.occurrence())).toBe(true);
  });

  it("refuses provisional or incomplete Memory reports before they enter the occurrence-facing port", () => {
    const test = createMemoryAdapterHarness("provisional-refusal");
    test.producer.open(test.request, {
      publish: (event) => test.events.push(event),
    });
    expect(test.facet.commitSnapshot(test.correlation, ["authoritative"])).toBe(true);
    expect(test.events).toHaveLength(1);
    expect(test.events[0]).toMatchObject({
      type: "snapshot",
      authority: "server-committed",
      completeness: "complete",
      value: ["authoritative"],
    });
    test.events.length = 0;

    expect(test.facet.report(hostileFacetReport(test.correlation, ["optimistic"]))).toBe(false);
    expect(test.events).toEqual([]);
  });

  it("declares none of the deferred entry points", () => {
    const test = createOccurrenceHarness();
    const declaredValues: readonly object[] = [occurrenceSurface, test.occurrence];
    for (const feature of DEFERRED_CLIENT_RUNTIME_QUERY_ENTRY_POINTS) {
      for (const surface of declaredValues) {
        expect(feature in surface, `${feature} must remain deferred`).toBe(false);
      }
    }
  });

  it("stays cold across construction, switching, disablement, remount and scope changes", () => {
    const test = createOccurrenceHarness<readonly string[]>("d12-owner");
    expect(test.occurrence.state().status).toBe("unresolved");
    expect(test.host.producer.records()).toHaveLength(0);

    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["d12"],
      scope: test.scope,
    });
    publishSnapshot(latestProducer(test), ["old-version"]);
    test.occurrence.select({
      contract: STRING_LIST_V2_CONTRACT,
      arguments: ["d12"],
      scope: test.scope,
    });
    expect(test.occurrence.state().status).toBe("pending");
    expect(test.occurrence()).toBeUndefined();
    expect(test.occurrence.latest()).toBeUndefined();

    publishSnapshot(latestProducer(test), ["current"]);
    expect(test.occurrence.select(undefined)).toEqual({ ok: true });
    expect(test.occurrence.state().status).toBe("unresolved");
    expect(test.occurrence.latest()).toBeUndefined();

    test.occurrence.select({
      contract: STRING_LIST_V2_CONTRACT,
      arguments: ["d12"],
      scope: test.scope,
    });
    publishSnapshot(latestProducer(test), ["not-retained"]);
    const producerCountBeforeDispose = test.host.producer.records().length;
    expect(test.registry.releaseOwner("d12-owner")).toEqual([]);

    const remount = sharedOccurrenceHarness<readonly string[]>(test, "d12-remount");
    remount.occurrence.select({
      contract: STRING_LIST_V2_CONTRACT,
      arguments: ["d12"],
      scope: test.scope,
    });
    expect(remount.occurrence.state().status).toBe("pending");
    expect(remount.occurrence.latest()).toBeUndefined();
    expect(test.host.producer.records()).toHaveLength(producerCountBeforeDispose + 1);

    const otherScope = test.host.mintScope("other-principal");
    const otherOwner = sharedOccurrenceHarness<readonly string[]>(test, "d12-other-principal");
    const producerCountBeforeScopeChange = test.host.producer.records().length;
    otherOwner.occurrence.select({
      contract: STRING_LIST_V2_CONTRACT,
      arguments: ["d12"],
      scope: otherScope,
    });
    expect(otherOwner.occurrence.state().status).toBe("pending");
    expect(otherOwner.occurrence.latest()).toBeUndefined();
    expect(test.host.producer.records()).toHaveLength(producerCountBeforeScopeChange + 1);
  });
});

describe("query.invalid-result", () => {
  it("never makes contract-invalid or non-authoritative-complete data ready and fences the bad generation", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["invalid"],
      scope: test.scope,
    });
    const initial = latestProducer(test);
    initial.sink.publish({
      type: "snapshot",
      generation: initial.request.generation,
      authority: "provisional",
      completeness: "partial",
      value: ["not-authoritative"],
    } as unknown as QueryProducerEvent);
    expect(test.occurrence.state().status).not.toBe("ready");
    expect(test.occurrence.latest()).toBeUndefined();
    expect(test.occurrence.error()?.code).toBe(KST_QUERY_PRODUCER_INVARIANT_BROKEN);

    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["contract-invalid"],
      scope: test.host.mintScope("valid-new-scope"),
    });
    const invalid = latestProducer(test);
    publishSnapshot(invalid, [42]);
    expect(test.occurrence.state().status).toBe("failed");
    expect(test.occurrence.latest()).toBeUndefined();
    expect(test.occurrence.error()?.code).toBe(KST_QUERY_PRODUCER_INVARIANT_BROKEN);
    publishSnapshot(invalid, ["late-bad-generation"]);
    expect(test.occurrence.latest()).toBeUndefined();
  });

  it("preserves a valid matching prior value as stale when a refresh generation is invalid", () => {
    const test = createOccurrenceHarness<readonly string[]>();
    test.occurrence.select({
      contract: STRING_LIST_CONTRACT,
      arguments: ["refresh-invalid"],
      scope: test.scope,
    });
    publishSnapshot(latestProducer(test), ["valid-prior"]);
    expect(test.occurrence.refetch()).toBe(true);
    const invalidRefresh = latestProducer(test);
    publishSnapshot(invalidRefresh, [42]);
    expect(test.occurrence.state()).toMatchObject({
      status: "stale",
      value: ["valid-prior"],
      latest: ["valid-prior"],
      error: { code: KST_QUERY_PRODUCER_INVARIANT_BROKEN },
    });
    expect(test.occurrence()).toEqual(["valid-prior"]);

    const quarantinedState = test.occurrence.state();
    for (const event of producerEvents(invalidRefresh.request.generation, "quarantined-refresh")) {
      invalidRefresh.sink.publish(event);
      expect(test.occurrence.state()).toBe(quarantinedState);
      expect(test.occurrence()).toEqual(["valid-prior"]);
      expect(test.occurrence.latest()).toEqual(["valid-prior"]);
      expect(test.occurrence.error()?.code).toBe(KST_QUERY_PRODUCER_INVARIANT_BROKEN);
    }
  });
});

describe("query.order-and-row-identity", () => {
  describe("query.duplicate-row-key", () => {
    it("preserves authoritative order and duplicate row keys as data", () => {
      const test = createOccurrenceHarness<readonly TodoRow[]>();
      test.occurrence.select({
        contract: TODO_LIST_CONTRACT,
        arguments: ["ordered"],
        scope: test.scope,
      });
      const authoritative = [
        { id: "a", title: "first-a", rank: 1 },
        { id: "b", title: "b", rank: 1 },
        { id: "a", title: "last-a", rank: 2 },
      ] as const;
      publishSnapshot(latestProducer(test), authoritative);
      const rows = test.occurrence();
      expect(rows).toEqual(authoritative);
      if (rows === undefined) throw new Error("ready rows missing");
      expect(rows.map((row) => row.id)).toEqual(["a", "b", "a"]);
      expect(test.occurrence()).toEqual(authoritative);
      expect(test.faults).toEqual([]);
    });
  });
});
