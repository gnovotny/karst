/**
 * Request capture completion. Pins args-hash identity,
 * full-capture ordered tape, call-order `n`, pin provenance, and `FULL_CAPTURE_ROUTES`.
 */
import type { EntityStatement } from "@karst/nf-core";
import { afterEach, describe, expect, it } from "vitest";

import type { RouteEntry } from "../src/artifact.js";
import { makeNowPin } from "../src/serve-helpers.js";
import { RequestMeter, type HostBudgets } from "../src/metering.js";
import { argsHash, type RequestCtx } from "../src/pipeline.js";
import {
  REQUEST_RECORD_COLUMNS,
  recordValues,
  type RequestRecord,
  type TapeEntry,
} from "../src/record.js";
import { runMutationServe, type LinkedInvoke, type ServeRunnerDeps } from "../src/serve-runner.js";
import { createTapedFetchRow } from "../src/server-ctx.js";
import { AUTHORED_ARGUMENT_PROJECTION_VERSION } from "../src/residue-arguments.js";

const BUDGETS: HostBudgets = {
  allocPerRequest: 100_000_000,
  residueDeadlineMs: 1000,
};

const TASK: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: { title: { type: { kind: "string" } } },
};

const USER: EntityStatement = {
  stmt: "entity",
  name: "User",
  fields: { role: { type: { kind: "string" } } },
};

const COMMENT: EntityStatement = {
  stmt: "entity",
  name: "Comment",
  fields: { body: { type: { kind: "string" } } },
};

const identity: RequestCtx = {
  tenantId: "tenant-fixture",
  me: null,
  requestId: "req-full-001",
};

const envelopeReads = {
  name: "f",
  effects: [
    { kind: "reads" as const, subject: "User", tier: "entity" as const },
    { kind: "reads" as const, subject: "Task", tier: "entity" as const },
    { kind: "reads" as const, subject: "Comment", tier: "entity" as const },
  ],
};

function meter(): RequestMeter {
  return new RequestMeter(BUDGETS, () => 0);
}

function baseRoute(overrides: Partial<RouteEntry> = {}): RouteEntry {
  return {
    path: "tasks:get",
    handler: { kind: "nf", partitionId: "nf", entryId: "nf:decl:f@n-f", id: "test:f" },
    envelope: envelopeReads,
    params: [],
    projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
    ...overrides,
  };
}

interface Captures {
  records: RequestRecord[];
}

function captures(): Captures {
  return { records: [] };
}

function depsOf(
  cap: Captures,
  opts: {
    invokeLinked: LinkedInvoke;
    fetchRow?: ServeRunnerDeps["fetchRow"];
    entities?: ReadonlyMap<string, EntityStatement>;
  },
): ServeRunnerDeps {
  return {
    invokeLinked: opts.invokeLinked,
    meter: meter(),
    fetchRow: opts.fetchRow ?? (async () => null),
    entities:
      opts.entities ??
      new Map([
        ["User", USER],
        ["Task", TASK],
        ["Comment", COMMENT],
      ]),
    writeDrain: async () => {
      throw new Error("writeDrain should not run in capture unit tests");
    },
    recordSink: async (rec) => {
      cap.records.push(rec);
    },
    nowPin: makeNowPin(() => 1_735_689_600_000),
    mutationId: identity.requestId,
  };
}

const okExecutor =
  (fn?: (ctx: unknown, args: unknown) => unknown): LinkedInvoke =>
  (_handler, args, ctx) => {
    const value = fn !== undefined ? fn(ctx, args) : null;
    return Promise.resolve(value);
  };

const ENV_KEY = "FULL_CAPTURE_ROUTES";
const savedEnv = process.env[ENV_KEY];
afterEach(() => {
  if (savedEnv === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = savedEnv;
});

describe("request capture", () => {
  it("args-hash byte-identical regression", async () => {
    // Default route (no capture dial, env empty) must project the three new
    // columns as SQL NULL and never carry capture/args/tape on the record object.
    delete process.env[ENV_KEY];
    const route = baseRoute();
    const cap = captures();
    const args = { id: "task-001", includeArchived: false };
    const out = await runMutationServe(
      route,
      identity,
      args,
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okExecutor(() => ({ ok: true })),
      }),
    );

    expect(out.kind).toBe("ok");
    expect(cap.records).toHaveLength(1);
    const rec = cap.records[0]!;
    expect(rec.capture).toBeUndefined();
    expect(rec.args).toBeUndefined();
    expect(rec.tape).toBeUndefined();
    expect(rec.argsHash).toBe(argsHash(args));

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

    const values = recordValues(rec);
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("capture")]).toBeNull();
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("tape")]).toBeNull();
    expect(values[REQUEST_RECORD_COLUMNS.indexOf("args")]).toBeNull();

    // Hard pin: a hand-built "today" record (no capture fields) projects
    // byte-identical values for the shared prefix + three NULLs.
    const today: RequestRecord = {
      requestId: rec.requestId,
      tenantId: rec.tenantId,
      route: rec.route,
      v: rec.v,
      meters: rec.meters,
      outcome: rec.outcome,
      argsHash: rec.argsHash,
      pin: rec.pin,
      ...(rec.pins !== undefined ? { pins: rec.pins } : {}),
      ...(rec.substrateTxn !== undefined ? { substrateTxn: rec.substrateTxn } : {}),
    };
    expect(recordValues(today)).toEqual(values);
  });

  it("createTapedFetchRow n is call order under reverse completion", async () => {
    // Two deferred reads: call A then B, resolve B (null miss) then A. `n` and
    // array position must stay call order (0=A, 1=B), not completion order.
    delete process.env[ENV_KEY];

    type Row = Record<string, unknown> | null;
    let resolveA!: (v: Row) => void;
    let resolveB!: (v: Row) => void;
    const pA = new Promise<Row>((r) => {
      resolveA = r;
    });
    const pB = new Promise<Row>((r) => {
      resolveB = r;
    });
    const underlying = async (entity: string, _id: string): Promise<Row> => {
      if (entity === "User") return pA;
      if (entity === "Comment") return pB;
      return null;
    };

    const tape: TapeEntry[] = [];
    const fetchRow = createTapedFetchRow(underlying, tape);
    const callA = fetchRow("User", "user-a");
    const callB = fetchRow("Comment", "comment-missing");

    // Reverse completion: miss first, then hit.
    resolveB(null);
    await Promise.resolve();
    resolveA({ id: "user-a", role: "member" });
    await Promise.all([callA, callB]);

    expect(tape).toEqual([
      {
        n: 0,
        kind: "substrate-read",
        entity: "User",
        id: "user-a",
        result: { id: "user-a", role: "member" },
      },
      {
        n: 1,
        kind: "substrate-read",
        entity: "Comment",
        id: "comment-missing",
        result: null,
      },
    ]);
  });

  it("full capture does not alter existing pin provenance", async () => {
    // Full-capture stamps capture/args/tape only; version-pin provenance stays
    // whatever the adapter already set (default `{source:"default"}` when none).
    delete process.env[ENV_KEY];
    const route = baseRoute({ capture: "full" });
    const cap = captures();
    await runMutationServe(
      route,
      identity,
      { id: "x" },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okExecutor(() => null),
      }),
    );
    const rec = cap.records[0]!;
    expect(rec.capture).toBe("full");
    expect(rec.args).toEqual({ id: "x" });
    expect(rec.pin).toEqual({ source: "default" });
    expect(rec.pin).not.toHaveProperty("policyRef");
    expect(rec.pin).not.toHaveProperty("p");
  });

  it("FULL_CAPTURE_ROUTES env allowlist dials full capture", async () => {
    process.env[ENV_KEY] = "tasks:get,other:route";
    const route = baseRoute(); // no artifact capture flag
    const cap = captures();
    const args = { id: "t1" };
    await runMutationServe(
      route,
      identity,
      args,
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okExecutor(() => null),
      }),
    );
    const rec = cap.records[0]!;
    expect(rec.capture).toBe("full");
    expect(rec.args).toEqual(args);
    expect(rec.tape).toEqual([]);
  });
});
