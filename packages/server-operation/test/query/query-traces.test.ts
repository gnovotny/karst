import { describe, expect, it } from "vitest";

import {
  generateQueryFacetTraceCorpus,
  generateSharedQueryTraces,
  queryFacetTraceScenario,
} from "../../src/query/testing/query-traces";

describe("query conformance trace corpus", () => {
  it("appends named facet axes without renumbering the original scenarios", () => {
    const corpus = generateQueryFacetTraceCorpus();

    expect(corpus.slice(0, 12).map((scenario) => scenario.id)).toEqual(
      Array.from({ length: 12 }, (_, index) => `facet-seed-${index + 1}`),
    );
    expect(corpus.map((scenario) => scenario.axis)).toEqual(
      expect.arrayContaining([
        "provisional-refusal",
        "reconnect",
        "scope-retirement",
        "disposal-erasure",
        "pk-derived-order",
      ]),
    );
    expect(corpus.at(-1)).toMatchObject({
      id: "facet-seed-13",
      axis: "pk-derived-order",
      primaryKey: {
        source: "schema-primary-key",
        fields: ["id"],
      },
    });
    const ordering = queryFacetTraceScenario("pk-derived-order", [...corpus].reverse());
    const equalRank = ordering.rows.filter((row) => row.rank === 1);
    expect(equalRank.map((row) => row.id).sort()).toEqual(["a-13", "b-13"]);
    expect(equalRank.map((row) => row.title).sort()).toEqual(["alpha-13", "zulu-13"]);
    expect(
      equalRank
        .map((row) => row.id)
        .sort()
        .map((id) => equalRank.find((row) => row.id === id)!.title),
    ).toEqual(["zulu-13", "alpha-13"]);
  });

  it("selects every named contract scenario by axis after corpus reordering", () => {
    const corpus = [...generateQueryFacetTraceCorpus()].reverse();

    for (const axis of [
      "provisional-refusal",
      "reconnect",
      "scope-retirement",
      "disposal-erasure",
      "pk-derived-order",
    ] as const) {
      expect(queryFacetTraceScenario(axis, corpus).axis).toBe(axis);
    }
  });

  it("adds reconnect, retired-scope late-event, and disposal-erasure codas", () => {
    const traces = generateSharedQueryTraces(4, 4);
    const byId = new Map(traces.map((trace) => [trace.id, trace.events]));

    expect(byId.get("shared-generated-1")?.slice(-4)).toEqual([
      { type: "select", key: "reconnect:1" },
      {
        type: "value",
        key: "reconnect:1",
        generation: expect.any(Number),
        rows: [{ id: "before-reconnect-1", title: "before-reconnect-1" }],
      },
      {
        type: "disconnect",
        key: "reconnect:1",
        generation: expect.any(Number),
      },
      {
        type: "value",
        key: "reconnect:1",
        generation: expect.any(Number),
        rows: [{ id: "after-reconnect-1", title: "after-reconnect-1" }],
      },
    ]);
    expect(
      byId
        .get("shared-generated-2")
        ?.slice(-3)
        .map((event) => event.type),
    ).toEqual(["value", "fail", "disconnect"]);
    expect(byId.get("shared-generated-2")?.at(-3)).toMatchObject({
      key: "retired:2",
      rows: [{ id: "late-retired-2" }],
    });
    expect(
      byId
        .get("shared-generated-3")
        ?.slice(-3)
        .map((event) => event.type),
    ).toEqual(["dispose", "select", "value"]);
    expect(byId.get("shared-generated-3")?.at(-2)).toMatchObject({
      key: "disposed:3",
    });
    expect(byId.get("shared-generated-3")?.at(-1)).toMatchObject({
      key: "disposed:3",
      rows: [{ id: "late-disposed-3" }],
    });
  });
});
