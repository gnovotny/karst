import { describe, expect, it } from "vitest";
import {
  V01_QUERY_TRACES,
  runQueryTrace,
  type QueryTraceFixture,
} from "@karst/server-operation/query/testing/v01-query-fixtures";
import {
  generateSharedQueryTraces,
  type SharedQueryTrace,
} from "../../src/query/testing/query-traces";

import {
  currentQueryValue,
  failedQueryState,
  readyQueryState,
  staleQueryState,
  UNRESOLVED_QUERY_STATE,
} from "../../src/query/state";
import {
  normalizeQueryTraceStateForOracle,
  runProductionQueryTrace,
  type QueryTraceModelFixture,
} from "../../src/query/testing/trace-model";

function expectEveryPrefixToMatch(trace: QueryTraceModelFixture & QueryTraceFixture): void {
  for (let length = 1; length <= trace.events.length; length++) {
    const prefix = {
      id: `${trace.id}-prefix-${length}`,
      events: trace.events.slice(0, length),
      expected: trace.expected,
    };
    const production = runProductionQueryTrace(prefix);
    const oracle = runQueryTrace(prefix);

    expect(normalizeQueryTraceStateForOracle(production, oracle), prefix.id).toEqual(oracle);
  }
}

describe("query.three-way-total-state — model-grade runtime differential", () => {
  it("matches every event prefix of all seven independent oracle traces", () => {
    expect(V01_QUERY_TRACES).toHaveLength(7);
    for (const trace of V01_QUERY_TRACES) {
      expectEveryPrefixToMatch(trace);
    }
  });

  it("matches every event prefix of the deterministic generated traces", () => {
    const generated = generateSharedQueryTraces(64, 40);
    expect(generated.length).toBeGreaterThan(V01_QUERY_TRACES.length);
    for (const trace of generated) {
      expectEveryPrefixToMatch(
        trace as SharedQueryTrace & QueryTraceModelFixture & QueryTraceFixture,
      );
    }
  });

  it("biases generated traces to end on stale-generation events for live refetches", () => {
    const generated = generateSharedQueryTraces(16, 12);
    expect(
      generated.some((trace) => {
        const events = trace.events;
        const last = events.at(-1);
        const refetch = events.at(-2);
        const beforeRefetch = events.at(-3);
        return (
          last?.type === "value" &&
          refetch?.type === "refetch" &&
          beforeRefetch?.type === "value" &&
          last.key === beforeRefetch.key &&
          last.generation === beforeRefetch.generation
        );
      }),
    ).toBe(true);
  });
});

describe("total state algebra", () => {
  const failure = Object.freeze({
    code: "QUERY_FAILURE",
    fault: "system" as const,
    message: "offline",
    retryable: true,
  });

  it("keeps value/latest/error in one discriminated fact", () => {
    const value = Object.freeze(["a"]);
    expect(currentQueryValue(UNRESOLVED_QUERY_STATE)).toBeUndefined();
    expect(readyQueryState(value)).toEqual({
      status: "ready",
      value,
      latest: value,
      error: undefined,
    });
    expect(staleQueryState(value, failure).latest).toBe(value);
    expect(failedQueryState(failure)).toEqual({
      status: "failed",
      latest: undefined,
      error: failure,
    });
  });

  it("represents authoritative empty collection as ready, not absence", () => {
    const empty = Object.freeze([] as const);
    const state = readyQueryState(empty);
    expect(state.status).toBe("ready");
    expect(state.value).toEqual([]);
    expect(state.value).not.toBeUndefined();
  });
});
