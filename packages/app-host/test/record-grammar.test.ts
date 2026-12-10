/**
 * One record-grammar predicate for both serve lanes.
 * Pins `isAbortOutcome` + `classifyOutcome` and REQUEST_RECORD_COLUMNS
 * order/count including renderKarstMetadataDdl create-table sequence.
 */
import { describe, expect, it } from "vitest";

import { renderKarstMetadataDdl } from "@karst/db/shape";

import { classifyOutcome, isAbortOutcome } from "../src/record-grammar.js";
import {
  REQUEST_RECORD_COLUMNS,
  appendRecordToStore,
  prepareRequestRecordWrite,
  readPreparedRequestRecordWrite,
  recordValues,
  type PreparedRequestRecordWrite,
  type RequestRecord,
  type RequestRecordStore,
} from "../src/record.js";

describe("record-grammar", () => {
  // Non-ok outcomes only (classifyOutcome never returns "ok").
  type NonOk = Exclude<ReturnType<typeof classifyOutcome>, "ok">;
  const cases: readonly {
    readonly code: string;
    readonly fault: "user" | "system";
    readonly outcome: NonOk;
  }[] = [
    { code: "KST_FUEL_EXHAUSTED", fault: "user", outcome: { aborted: "KST_FUEL_EXHAUSTED" } },
    {
      code: "KST_ALLOCATION_EXHAUSTED",
      fault: "user",
      outcome: { aborted: "KST_ALLOCATION_EXHAUSTED" },
    },
    {
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
      outcome: { rejected: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS" },
    },
    {
      code: "KST_UNCODED_INTERNAL_ERROR",
      fault: "system",
      outcome: { aborted: "KST_UNCODED_INTERNAL_ERROR" },
    },
    {
      code: "KST_UNIQUE_FIELD_CONFLICT",
      fault: "user",
      outcome: { rejected: "KST_UNIQUE_FIELD_CONFLICT" },
    },
  ];

  for (const c of cases) {
    const kind = "aborted" in c.outcome ? "aborted" : "rejected";
    it(`${c.code}/${c.fault} → ${kind}`, () => {
      const abort = isAbortOutcome(c.code, c.fault);
      expect(abort).toBe("aborted" in c.outcome);
      expect(classifyOutcome(c.code, c.fault)).toEqual(c.outcome);
    });
  }
});

describe("REQUEST_RECORD_COLUMNS (one source of truth)", () => {
  it("order is fixed: base columns, then pin, capture/tape/args", () => {
    expect(REQUEST_RECORD_COLUMNS).toEqual([
      "requestId",
      "tenantId",
      "route",
      "v",
      "pins",
      "meters",
      "substrateTxn",
      "outcome",
      "argsHash",
      "pin",
      "capture",
      "tape",
      "args",
    ]);
    expect(REQUEST_RECORD_COLUMNS).toHaveLength(13);
  });

  it("recordValues length matches column count; absent capture fields are SQL NULL", () => {
    const record: RequestRecord = {
      requestId: "r",
      tenantId: "t",
      route: "f",
      v: "v1",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome: "ok",
      argsHash: "ah",
    };
    const values = recordValues(record);
    expect(values).toHaveLength(REQUEST_RECORD_COLUMNS.length);
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("capture")]).toBeNull();
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("tape")]).toBeNull();
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBeNull();
  });

  it("full-capture fields project capture as text and tape/args as jsonb", () => {
    const tape = [
      {
        n: 0,
        kind: "substrate-read" as const,
        entity: "Task",
        id: "t1",
        result: { id: "t1" },
      },
    ];
    const record: RequestRecord = {
      requestId: "r",
      tenantId: "t",
      route: "f",
      v: "v1",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome: "ok",
      argsHash: "ah",
      capture: "full",
      args: { id: "t1" },
      tape,
    };
    const values = recordValues(record);
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("capture")]).toBe("full");
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("tape")]).toBe(JSON.stringify(tape));
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBe(JSON.stringify({ id: "t1" }));
  });

  it("keeps an absent JSON value as SQL NULL and explicit JSON null as JSONB null", () => {
    const base: RequestRecord = {
      requestId: "r",
      tenantId: "t",
      route: "f",
      v: "v1",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome: "ok",
      argsHash: "ah",
    };
    const absent = recordValues(base);
    const explicitUndefined = recordValues({ ...base, args: undefined });
    const explicit = recordValues({ ...base, capture: "full", args: null });
    expect(absent[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBeNull();
    expect(explicitUndefined[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBeNull();
    expect(explicit[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBe("null");
  });

  it("preserves JSON.stringify normalization without adding record grammar", () => {
    const record = {
      requestId: "r",
      tenantId: "t",
      route: "f",
      v: "v1",
      meters: { fuelUsed: Number.NaN, allocUnits: 0, wallMs: 0, omitted: undefined },
      pins: { now: 1, omitted: undefined },
      pin: { source: "default", policyRef: undefined },
      outcome: { rejected: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS" },
      argsHash: "ah",
      args: { omitted: undefined, array: [undefined, Number.POSITIVE_INFINITY] },
      tape: undefined,
    } as RequestRecord;
    const values = recordValues(record);
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("meters")]).toBe(
      JSON.stringify({ fuelUsed: null, allocUnits: 0, wallMs: 0 }),
    );
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("pins")]).toBe(JSON.stringify({ now: 1 }));
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("pin")]).toBe(
      JSON.stringify({ source: "default" }),
    );
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("outcome")]).toBe(
      "rejected:KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    );
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBe(
      JSON.stringify({ array: [null, null] }),
    );
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("tape")]).toBeNull();
  });

  it("bounds genuinely unserializable request JSON as KST_REQUEST_RECORD_WRITE_FAILED", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() =>
      prepareRequestRecordWrite({
        requestId: "r",
        tenantId: "t",
        route: "f",
        v: "v1",
        meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
        outcome: "ok",
        argsHash: "ah",
        args: cycle,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_REQUEST_RECORD_WRITE_FAILED",
        fault: "system",
      }),
    );
  });

  it.each([
    ["rejected prose", { rejected: "provider prose" }],
    ["rejected near miss", { rejected: "KST_" }],
    ["aborted prose", { aborted: "provider prose" }],
    ["aborted near miss", { aborted: "kst_x" }],
  ])("refuses %s through both legacy and store paths", async (_label, outcome) => {
    const record = {
      requestId: "r",
      tenantId: "t",
      route: "f",
      v: "v1",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome,
      argsHash: "ah",
    } as RequestRecord;
    expect(() => recordValues(record)).toThrowError(
      expect.objectContaining({
        code: "KST_REQUEST_RECORD_WRITE_FAILED",
        fault: "system",
      }),
    );

    let calls = 0;
    const store: RequestRecordStore = {
      async append() {
        calls += 1;
      },
    };
    await expect(appendRecordToStore(store, record)).rejects.toMatchObject({
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      fault: "system",
    });
    expect(calls).toBe(0);
  });

  it("passes only privately prepared values to the record store", async () => {
    let observed: PreparedRequestRecordWrite | undefined;
    const store: RequestRecordStore = {
      async append(values) {
        observed = values;
      },
    };
    await appendRecordToStore(store, {
      requestId: "r",
      tenantId: "t",
      route: "f",
      v: "v1",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
      outcome: "ok",
      argsHash: "ah",
    });
    expect(readPreparedRequestRecordWrite(observed!)).toMatchObject({ requestId: "r" });
    expect(readPreparedRequestRecordWrite({} as PreparedRequestRecordWrite)).toBeUndefined();
  });

  it("canonical karst metadata DDL create-table column SEQUENCE equals REQUEST_RECORD_COLUMNS", () => {
    const ddl = renderKarstMetadataDdl();
    const m = ddl.match(/create table if not exists "karst"\."request_records"\s*\(([\s\S]*?)\);/);
    expect(m).not.toBeNull();
    const cols: string[] = [];
    for (const line of m![1]!.split("\n")) {
      if (line.trim().startsWith("constraint")) continue;
      const cm = line.match(/^\s*"([^"]+)" /);
      if (cm !== null) cols.push(cm[1]!);
    }
    expect(cols).toEqual([...REQUEST_RECORD_COLUMNS]);
    expect(ddl).not.toMatch(/alter table/i);
  });
});
