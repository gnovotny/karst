import { describe, expect, it } from "vitest";
import {
  V01_QUERY_TRACES,
  runQueryTrace,
  type QueryTraceFixture,
} from "@karst/server-operation/query/testing/v01-query-fixtures";
import {
  MemoryQueryFacet,
  type QueryFacetCorrelation,
  type QueryFacetOrder,
} from "../../src/query/testing/queries";
import { SHARED_QUERY_TRACES, type SharedQueryTrace } from "../../src/query/testing/query-traces";

import {
  createQueryRuntime,
  type QueryProducerPort,
  type QueryProducerRequest,
  type QueryProducerSink,
  type QueryProducerSubscription,
  type QueryScopeId,
} from "../../src/query/index";
import { createFakeQueryHost } from "../../src/query/testing/query-host";
import {
  assertQueryTraceProducerCardinality,
  findQueryTraceProducerRecord,
  normalizeQueryTraceStateForOracle,
  openQueryTraceBinding,
  QUERY_TRACE_CONTRACT,
  queryTraceFailure,
  runProductionQueryTrace,
  type QueryTraceModelFixture,
  type QueryTraceModelState,
  type QueryTraceTodo,
} from "../../src/query/testing/trace-model";

type MemoryFeed = "snapshot" | "delta-typed" | "ordered-reducer";

interface ObservedMemoryRecord {
  readonly request: QueryProducerRequest;
  readonly sink: QueryProducerSink;
  disposed: boolean;
}

const _STRUCTURAL_ALIGNMENT: QueryProducerPort = new MemoryQueryFacet();
void _STRUCTURAL_ALIGNMENT;

const TRACE_ORDER: QueryFacetOrder<QueryTraceTodo> = Object.freeze({
  compare: (left: QueryTraceTodo, right: QueryTraceTodo) =>
    left.title < right.title ? -1 : left.title > right.title ? 1 : 0,
  tieBreaker: (row: QueryTraceTodo) => row.id,
});

class ObservedMemoryFacet implements QueryProducerPort {
  readonly facet = new MemoryQueryFacet();
  readonly records: ObservedMemoryRecord[] = [];

  readonly open = (
    request: QueryProducerRequest,
    sink: QueryProducerSink,
  ): QueryProducerSubscription => {
    const record: ObservedMemoryRecord = {
      request,
      sink,
      disposed: false,
    };
    this.records.push(record);
    const subscription = this.facet.open(request, sink);
    return Object.freeze({
      dispose: () => {
        if (record.disposed) return;
        record.disposed = true;
        subscription.dispose();
      },
    });
  };
}

function correlationFor(request: QueryProducerRequest): QueryFacetCorrelation {
  return {
    versionId: request.versionId,
    encodedArguments: request.encodedArguments,
    scope: request.scope,
    generation: request.generation,
  };
}

function runMemoryQueryTrace(
  trace: QueryTraceModelFixture,
  feed: MemoryFeed,
): QueryTraceModelState {
  const producer = new ObservedMemoryFacet();
  const runtime = createQueryRuntime({ producer });
  const scope: QueryScopeId = createFakeQueryHost().mintScope("memory-trace");
  let occurrence = 0;
  let binding = openQueryTraceBinding(runtime, occurrence);
  let selectedKey: string | null = null;

  for (const [eventIndex, event] of trace.events.entries()) {
    if (event.type === "select") {
      selectedKey = event.key ?? null;
      binding.select(
        event.key === undefined
          ? undefined
          : {
              contract: QUERY_TRACE_CONTRACT,
              arguments: [event.key] as const,
              scope,
            },
      );
    } else if (event.type === "dispose") {
      binding.dispose();
      selectedKey = null;
      occurrence += 1;
      binding = openQueryTraceBinding(runtime, occurrence);
    } else if (event.type === "refetch") {
      binding.refetch();
    } else {
      const record = findQueryTraceProducerRecord(producer.records, event.key, event.generation);
      if (record !== undefined) {
        const target = correlationFor(record.request);
        if (event.type === "value") {
          if (feed === "snapshot") {
            producer.facet.commitSnapshot(target, event.rows);
          } else if (feed === "delta-typed") {
            // The port receives a complete value carrying delta provenance.
            producer.facet.commitDelta(target, event.rows);
          } else {
            if (
              !producer.facet.applyOrderedDelta(target, { type: "replace", rows: [] }, TRACE_ORDER)
            ) {
              throw new Error(`memory query trace ${trace.id} refused replace`);
            }
            for (const row of [...event.rows].reverse()) {
              if (!producer.facet.applyOrderedDelta(target, { type: "upsert", row }, TRACE_ORDER)) {
                throw new Error(`memory query trace ${trace.id} refused ordered upsert`);
              }
            }
          }
        } else if (event.type === "fail") {
          producer.facet.fail(target, queryTraceFailure(event.error));
        } else {
          producer.facet.disconnect(target);
        }
      }
    }
    assertQueryTraceProducerCardinality(producer.records, trace.id, eventIndex);
  }

  const state = binding.state();
  let result: QueryTraceModelState;
  if (state.status === "unresolved") {
    result = {
      state: "unresolved",
      key: null,
      generation: 0,
      latest: null,
      error: null,
      producerOpen: false,
    };
  } else {
    const records = producer.records.filter(
      (record) =>
        !record.disposed && selectedKey !== null && record.request.arguments[0] === selectedKey,
    );
    const current = records.at(-1);
    result = {
      state: state.status,
      key: selectedKey,
      generation: current?.request.generation ?? 0,
      latest: (state.latest as readonly QueryTraceTodo[] | undefined) ?? null,
      error: state.error?.message ?? null,
      producerOpen: current !== undefined && !current.disposed,
    };
  }

  binding.dispose();
  runtime.shutdown();
  if (producer.records.some((record) => !record.disposed)) {
    throw new Error(`memory query trace ${trace.id} leaked a producer`);
  }
  return result;
}

function expectDeepFrozen(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const nested of Array.isArray(value) ? value : Object.values(value)) {
    expectDeepFrozen(nested);
  }
}

function expectEveryPrefixThreeWays(trace: QueryTraceModelFixture & QueryTraceFixture): void {
  for (let length = 1; length <= trace.events.length; length++) {
    const prefix = {
      id: `${trace.id}-prefix-${length}`,
      events: trace.events.slice(0, length),
      expected: trace.expected,
    };
    const oracle = runQueryTrace(prefix);
    const runtime = runProductionQueryTrace(prefix);
    const snapshot = runMemoryQueryTrace(prefix, "snapshot");
    const deltaTyped = runMemoryQueryTrace(prefix, "delta-typed");

    expect(normalizeQueryTraceStateForOracle(runtime, oracle), `${prefix.id}:runtime`).toEqual(
      oracle,
    );
    expect(normalizeQueryTraceStateForOracle(snapshot, oracle), `${prefix.id}:snapshot`).toEqual(
      oracle,
    );
    expect(
      normalizeQueryTraceStateForOracle(deltaTyped, oracle),
      `${prefix.id}:delta-typed`,
    ).toEqual(oracle);
    expect(snapshot, `${prefix.id}:memory-vs-runtime`).toEqual(runtime);
    expect(deltaTyped, `${prefix.id}:delta-typed-vs-snapshot`).toEqual(snapshot);
    if (snapshot.latest !== null) {
      expectDeepFrozen(snapshot.latest);
      expectDeepFrozen(deltaTyped.latest);
    }
  }
}

describe("query.three-way-total-state — oracle/runtime/Memory differential", () => {
  it("matches all seven frozen oracle traces through snapshot and delta-typed complete-value delivery", () => {
    for (const trace of V01_QUERY_TRACES) {
      expectEveryPrefixThreeWays(trace as QueryTraceModelFixture & QueryTraceFixture);
    }
  });

  it("matches every prefix of the shared deterministic generated traces", () => {
    expect(SHARED_QUERY_TRACES.length).toBeGreaterThan(V01_QUERY_TRACES.length);
    for (const trace of SHARED_QUERY_TRACES) {
      expectEveryPrefixThreeWays(
        trace as SharedQueryTrace & QueryTraceModelFixture & QueryTraceFixture,
      );
    }
  });

  it("matches oracle and runtime after the Memory ordered-delta reducer", () => {
    const trace: QueryTraceModelFixture & QueryTraceFixture = {
      id: "ordered-reducer-three-way",
      events: [
        { type: "select", key: "ordered" },
        {
          type: "value",
          key: "ordered",
          generation: 1,
          rows: [
            { id: "a", title: "alpha" },
            { id: "b", title: "beta" },
          ],
        },
      ],
      expected: {
        state: "unresolved",
        key: null,
        generation: 0,
        latest: null,
        error: null,
        producerOpen: false,
      },
    };
    const oracle = runQueryTrace(trace);
    const runtime = runProductionQueryTrace(trace);
    const reduced = runMemoryQueryTrace(trace, "ordered-reducer");

    expect(normalizeQueryTraceStateForOracle(runtime, oracle)).toEqual(oracle);
    expect(normalizeQueryTraceStateForOracle(reduced, oracle)).toEqual(oracle);
    expect(reduced).toEqual(runtime);
    expectDeepFrozen(reduced.latest);
  });
});
