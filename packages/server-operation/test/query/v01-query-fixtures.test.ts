import { describe, expect, it } from "vitest";

describe("V0.1 live-query trace oracle", () => {
  it("pins total state, exact switching, stale recovery, and final disposal traces", async () => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");

    expect(oracle.V01_QUERY_TRACES.map((trace) => trace.id)).toEqual([
      "initial-ready",
      "initial-failure",
      "stale-recovery",
      "exact-switch-late-event",
      "reselect-key-late-generation",
      "dispose-reselect-late-generation",
      "final-disposal",
    ]);
    for (const trace of oracle.V01_QUERY_TRACES) {
      expect(oracle.runQueryTrace(trace)).toEqual(trace.expected);
    }
  });

  it("finds a counterexample when a late old-key value crosses a switch", async () => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");
    const broken = (trace: (typeof oracle.V01_QUERY_TRACES)[number]) => {
      const correct = oracle.runQueryTrace(trace);
      return trace.id === "exact-switch-late-event"
        ? { ...correct, latest: [{ id: "old", title: "leaked" }] }
        : correct;
    };

    expect(oracle.findQueryTraceCounterexample(broken)?.id).toBe("exact-switch-late-event");
  });

  it("fences a late value when a key is selected again after an intervening key", async () => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");
    const trace = oracle.V01_QUERY_TRACES.find(
      (candidate) => candidate.id === "reselect-key-late-generation",
    )!;
    const result = oracle.runQueryTrace(trace);

    expect(result).toEqual(trace.expected);
    expect(result.latest).toEqual([{ id: "fresh", title: "fresh" }]);
    expect(Object.isFrozen(result.latest)).toBe(true);
    expect(Object.isFrozen(result.latest?.[0])).toBe(true);
  });

  it("fences an old producer after disposal and remount", async () => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");
    const trace = oracle.V01_QUERY_TRACES.find(
      (candidate) => candidate.id === "dispose-reselect-late-generation",
    )!;

    expect(oracle.runQueryTrace(trace)).toEqual(trace.expected);
  });

  it("pins the independent query facet axes", async () => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");

    expect(oracle.V01_QUERY_FACET_TRACES.map((trace) => trace.id)).toEqual([
      "provisional-refusal",
      "pk-derived-order",
      "disconnect-reconnect",
      "scope-retired-late-events",
      "final-disposal-erasure",
    ]);
    for (const trace of oracle.V01_QUERY_FACET_TRACES) {
      expect(oracle.runQueryFacetTrace(trace)).toEqual(trace.expected);
    }
  });

  it("refuses a facet snapshot with duplicate primary keys", async () => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");
    const trace: (typeof oracle.V01_QUERY_FACET_TRACES)[number] = {
      id: "pk-derived-order",
      primaryKey: ["id"],
      events: [
        {
          type: "snapshot",
          authority: "server-committed",
          completeness: "complete",
          rows: [
            { id: "same", title: "one", rank: 1 },
            { id: "same", title: "two", rank: 1 },
          ],
        },
      ],
      expected: {
        latest: null,
        connected: true,
        active: true,
        retainedSnapshot: false,
        emissions: [],
      },
    };

    expect(oracle.runQueryFacetTrace(trace)).toEqual(trace.expected);
  });

  it.each([
    "provisional-refusal",
    "pk-derived-order",
    "disconnect-reconnect",
    "scope-retired-late-events",
    "final-disposal-erasure",
  ] as const)("finds the paired %s counterexample", async (traceId) => {
    const oracle = await import("@karst/server-operation/query/testing/v01-query-fixtures");
    const candidate = (trace: (typeof oracle.V01_QUERY_FACET_TRACES)[number]) => {
      const correct = oracle.runQueryFacetTrace(trace);
      if (trace.id !== traceId) return correct;
      switch (traceId) {
        case "provisional-refusal":
          return {
            ...correct,
            latest: [{ id: "local", title: "local", rank: 0 }],
          };
        case "pk-derived-order":
          return {
            ...correct,
            latest: [...(correct.latest ?? [])].reverse(),
          };
        case "disconnect-reconnect":
          return { ...correct, connected: false };
        case "scope-retired-late-events":
          return {
            ...correct,
            latest: [{ id: "late", title: "late", rank: 0 }],
          };
        case "final-disposal-erasure":
          return { ...correct, retainedSnapshot: true };
      }
    };

    expect(oracle.findQueryFacetTraceCounterexample(candidate)?.id).toBe(traceId);
  });
});
