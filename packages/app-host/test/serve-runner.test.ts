import type { ReleaseImageId } from "@karst/atlas";
/**
 * Shared mutation runner with a fake NF invocation authority.
 */
import type { EntityStatement } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import type { RouteEntry } from "../src/artifact.js";
import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import { createApplicationWriteStage } from "../src/application-write-stage.js";
import { makeNowPin } from "../src/serve-helpers.js";
import { RequestMeter, type HostBudgets } from "../src/metering.js";
import type { RequestCtx } from "../src/pipeline.js";
import { argsHash } from "../src/pipeline.js";
import type { RequestRecord } from "../src/record.js";
import { runMutationServe, type ServeRunnerDeps, type WriteDrain } from "../src/serve-runner.js";
import { WriteReject } from "../src/write-stage.js";
import type { WriteOpSpec } from "../src/write-set.js";

const BUDGETS: HostBudgets = {
  allocPerRequest: 100_000_000,
  residueDeadlineMs: 1000,
};

const TASK: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: { title: { type: { kind: "string" } } },
};

const identity: RequestCtx = {
  tenantId: "acme",
  me: null,
  requestId: "req-unit-1",
};

const envelopeWritesTask = {
  name: "f",
  effects: [{ kind: "writes" as const, subject: "Task", tier: "entity" as const }],
};

function meter(): RequestMeter {
  return new RequestMeter(BUDGETS, () => 0);
}

function baseRoute(overrides: Partial<RouteEntry> = {}): RouteEntry {
  return {
    path: "f",
    handler: { kind: "nf", partitionId: "nf", entryId: "nf:decl:f@n-f", id: "binding:f" },
    projectionVersion: 1,
    params: [],
    envelope: envelopeWritesTask,
    ...overrides,
  };
}

interface Captures {
  records: RequestRecord[];
  drainCalls: number;
  drainedOps: WriteOpSpec[];
  drainedRecords: RequestRecord[];
  invokeCount: number;
}

function captures(): Captures {
  return { records: [], drainCalls: 0, drainedOps: [], drainedRecords: [], invokeCount: 0 };
}

function depsOf(
  cap: Captures,
  opts: {
    invokeLinked: NonNullable<ServeRunnerDeps["invokeLinked"]>;
    fetchRow?: ServeRunnerDeps["fetchRow"];
    mapHandlerCode?: ServeRunnerDeps["mapHandlerCode"];
    writeDrain?: WriteDrain;
    nowPin?: ServeRunnerDeps["nowPin"];
    applicationWork?: ServeRunnerDeps["applicationWork"];
  },
): ServeRunnerDeps {
  const writeDrain: WriteDrain =
    opts.writeDrain ??
    (async (ops, record) => {
      cap.drainCalls += 1;
      cap.drainedOps.push(...ops);
      cap.drainedRecords.push(record);
    });
  return {
    invokeLinked: async (handler, args, ctx, nowMs, requestId, me, pinned) => {
      cap.invokeCount += 1;
      return opts.invokeLinked(handler, args, ctx, nowMs, requestId, me, pinned);
    },
    meter: meter(),
    fetchRow: opts.fetchRow ?? (async () => null),
    entities: new Map([["Task", TASK]]),
    writeDrain,
    ...(opts.applicationWork === undefined ? {} : { applicationWork: opts.applicationWork }),
    recordSink: async (rec) => {
      cap.records.push(rec);
    },
    nowPin: opts.nowPin ?? makeNowPin(() => 1_700_000_000_000),
    mutationId: identity.requestId,
    ...(opts.mapHandlerCode !== undefined ? { mapHandlerCode: opts.mapHandlerCode } : {}),
  };
}

const okInvoker =
  (
    fn?: (ctx: unknown, args: readonly unknown[]) => unknown,
  ): NonNullable<ServeRunnerDeps["invokeLinked"]> =>
  async (_handler, args, ctx) =>
    fn !== undefined ? fn(ctx, args) : null;

const rejectInvoker =
  (
    code: string,
    fault: "user" | "system",
    extra: { readonly thrown?: string; readonly repair?: unknown } = {},
  ): NonNullable<ServeRunnerDeps["invokeLinked"]> =>
  async () => {
    throw Object.assign(new Error(code), { code, fault, ...extra });
  };

function brandedApplicationWriteReject(): unknown {
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: `b3:${"a".repeat(64)}` as ReleaseImageId,
    entities: [TASK],
    serverTableEntities: undefined,
  });
  const stage = createApplicationWriteStage(
    Object.freeze({
      async transaction() {
        throw new Error("prepare must not open a transaction");
      },
    }) as never,
    binding,
  );
  try {
    stage.prepare(
      [
        {
          entity: "Task",
          op: "delete",
          targetId: "",
          values: {},
        },
      ],
      {
        requestId: "branded-write-reject",
        tenantId: "acme",
        route: "f",
        v: "v1",
        meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
        outcome: "ok",
        argsHash: "b".repeat(64),
      },
    );
  } catch (error) {
    return error;
  }
  throw new Error("expected application write rejection");
}

describe("runMutationServe (NF unit)", () => {
  it("code-only linked-worker interpreter failure uses the reserved fault table", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: async () => {
          throw Object.assign(new Error("worker detail must not classify the code"), {
            code: "KST_FUEL_EXHAUSTED",
          });
        },
      }),
    );

    expect(out).toMatchObject({ kind: "abort", code: "KST_FUEL_EXHAUSTED", fault: "user" });
    expect(cap.records[0]!.outcome).toEqual({ aborted: "KST_FUEL_EXHAUSTED" });
  });

  it("arbitrary code-only linked-worker failures remain the system fallback", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: async () => {
          throw Object.assign(new Error("untrusted code"), { code: "toString" });
        },
      }),
    );

    expect(out).toMatchObject({
      kind: "abort",
      code: "KST_UNCODED_INTERNAL_ERROR",
      fault: "system",
    });
    expect(cap.records[0]!.outcome).toEqual({ aborted: "KST_UNCODED_INTERNAL_ERROR" });
  });

  it("handler KST_UNCAUGHT_THROW carries thrown on ServeOutcome; message stays the code", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      { title: "x" },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: rejectInvoker("KST_UNCAUGHT_THROW", "user", {
          thrown: "Error: validation failed",
          repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
        }),
      }),
    );

    expect(out.kind).toBe("reject");
    if (out.kind !== "reject") return;
    expect(out.code).toBe("KST_UNCAUGHT_THROW");
    expect(out.fault).toBe("user");
    expect(out.message).toBe("KST_UNCAUGHT_THROW");
    expect(out.thrown).toBe("Error: validation failed");
    expect(out.repair).toEqual({ id: "inspect-thrown-value", params: { add: [], remove: [] } });
    expect(out.code).not.toBe("KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN");
    expect(out.fault).not.toBe("system");
    expect(cap.drainCalls).toBe(0);
  });

  it("handler-resolved user-domain reject → reject not abort; zero drain", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      { title: "x" },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: rejectInvoker("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", "user"),
      }),
    );

    expect(out.kind).toBe("reject");
    if (out.kind !== "reject") return;
    expect(out.code).toBe("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS");
    expect(out.fault).toBe("user");
    expect(out.recorded).toBe(true);
    expect(cap.records).toHaveLength(1);
    expect(cap.records[0]!.outcome).toEqual({
      rejected: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    });
    expect(cap.drainCalls).toBe(0);
  });

  it("empty write set → ok; ONE record via recordSink; drain not invoked", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      { title: "peek" },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okInvoker(() => ({ title: "peek" })),
      }),
    );

    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.value).toEqual({ title: "peek" });
    expect(cap.records).toHaveLength(1);
    expect(cap.records[0]!.outcome).toBe("ok");
    expect(cap.records[0]!.argsHash).toBe(argsHash({ title: "peek" }));
    expect(cap.drainCalls).toBe(0);
  });

  it("records the caller's argsHash instead of hashing the args again", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      { title: "peek" },
      { v: "v1" },
      {
        ...depsOf(cap, { invokeLinked: okInvoker(() => ({ title: "peek" })) }),
        argsHash: "c".repeat(64),
      },
    );

    expect(out.kind).toBe("ok");
    expect(cap.records[0]!.argsHash).toBe("c".repeat(64));
  });

  it("application work drains an empty write set and records success inside its boundary", async () => {
    const route = baseRoute();
    const cap = captures();
    const events: string[] = [];
    const deps = depsOf(cap, {
      invokeLinked: okInvoker(() => "done"),
      applicationWork: async (work) => {
        events.push("begin");
        const outcome = await work({
          invokeLinked: okInvoker(() => "done"),
          writeDrain: async (ops, record) => {
            events.push(
              `drain:${ops.length}:${typeof record.outcome === "string" ? record.outcome : JSON.stringify(record.outcome)}`,
            );
          },
        });
        events.push("commit");
        return outcome;
      },
    });

    await expect(runMutationServe(route, identity, {}, { v: "v1" }, deps)).resolves.toMatchObject({
      kind: "ok",
      value: "done",
    });
    expect(events).toEqual(["begin", "drain:0:ok", "commit"]);
    expect(cap.records).toHaveLength(0);
    expect(cap.invokeCount).toBe(0);
  });

  it("lets a handler failure escape application work before recording one rejection", async () => {
    const route = baseRoute();
    const cap = captures();
    const events: string[] = [];
    const deps = depsOf(cap, {
      invokeLinked: okInvoker(),
      applicationWork: async (work) => {
        events.push("begin");
        try {
          return await work({
            invokeLinked: rejectInvoker("KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", "user"),
            writeDrain: async () => {
              events.push("unexpected-drain");
            },
          });
        } catch (error) {
          events.push("rollback");
          throw error;
        }
      },
    });
    const originalSink = deps.recordSink;
    const observed = {
      ...deps,
      recordSink: async (record: Parameters<typeof originalSink>[0]) => {
        events.push("record-reject");
        await originalSink(record);
      },
    };

    await expect(
      runMutationServe(route, identity, {}, { v: "v1" }, observed),
    ).resolves.toMatchObject({
      kind: "reject",
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      recorded: true,
    });
    expect(events).toEqual(["begin", "rollback", "record-reject"]);
    expect(cap.records).toHaveLength(1);
  });

  it("lets a write-drain failure roll application work back before one rejection", async () => {
    const route = baseRoute();
    const cap = captures();
    const events: string[] = [];
    const writeFailure = Object.assign(new Error("write drain failed"), {
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system" as const,
    });
    const deps = depsOf(cap, {
      invokeLinked: okInvoker(),
      applicationWork: async (work) => {
        events.push("begin");
        try {
          return await work({
            invokeLinked: okInvoker(),
            writeDrain: async () => {
              events.push("write");
              throw writeFailure;
            },
          });
        } catch (error) {
          events.push("rollback");
          throw error;
        }
      },
    });
    const originalSink = deps.recordSink;

    const outcome = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      {
        ...deps,
        recordSink: async (record) => {
          events.push("record-reject");
          await originalSink(record);
        },
      },
    );
    expect(outcome).toMatchObject({
      kind: "abort",
      code: "KST_UNCODED_INTERNAL_ERROR",
      fault: "system",
      message: "internal error",
      recorded: true,
    });
    expect(outcome).not.toHaveProperty("repair");
    expect(outcome).not.toHaveProperty("thrown");
    expect(JSON.stringify(outcome)).not.toContain("write drain failed");
    expect(events).toEqual(["begin", "write", "rollback", "record-reject"]);
    expect(cap.records).toHaveLength(1);
  });

  it("preserves a branded application-writer repair without admitting write prose", async () => {
    const route = baseRoute();
    const cap = captures();
    const branded = brandedApplicationWriteReject();
    const outcome = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okInvoker(),
        applicationWork: (work) =>
          work({
            invokeLinked: okInvoker(),
            writeDrain: async () => {
              throw branded;
            },
          }),
      }),
    );

    expect(outcome).toMatchObject({
      kind: "reject",
      code: "KST_EMPTY_ROW_ID",
      fault: "user",
      message: "delete refuses an empty target row id",
      repair: { id: "supply-row-id", params: { op: "delete" } },
      recorded: true,
    });
    expect(outcome).not.toHaveProperty("thrown");
    expect(cap.records[0]?.outcome).toEqual({ rejected: "KST_EMPTY_ROW_ID" });
  });

  it("preserves a package-provenanced legacy write diagnostic", async () => {
    const route = baseRoute();
    const cap = captures();
    const trusted = new WriteReject(
      "KST_EMPTY_ROW_ID",
      "user",
      "delete refuses an empty target row id",
      undefined,
      { id: "supply-row-id", params: { op: "delete" } },
    );
    const outcome = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okInvoker(),
        applicationWork: (work) =>
          work({
            invokeLinked: okInvoker(),
            writeDrain: async () => {
              throw trusted;
            },
          }),
      }),
    );

    expect(outcome).toMatchObject({
      kind: "reject",
      code: "KST_EMPTY_ROW_ID",
      fault: "user",
      message: "delete refuses an empty target row id",
      repair: { id: "supply-row-id", params: { op: "delete" } },
    });
    expect(outcome).not.toHaveProperty("thrown");
  });

  it("isolates concurrent handler and write phases when both throw the same Error", async () => {
    const route = baseRoute();
    const shared = Object.assign(new Error("private shared failure prose"), {
      code: "KST_UNIQUE_FIELD_CONFLICT",
      fault: "user" as const,
      repair: { id: "deduplicate-values-and-retry", params: { entity: "Task" } },
      thrown: "private authored throw projection",
    });
    const mapHandlerCode: NonNullable<ServeRunnerDeps["mapHandlerCode"]> = (code, fault) =>
      code === "KST_UNIQUE_FIELD_CONFLICT"
        ? { code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", fault: "user" }
        : { code, fault };
    let handlerReachedBoundary!: () => void;
    const handlerAtBoundary = new Promise<void>((resolve) => {
      handlerReachedBoundary = resolve;
    });
    let releaseHandler!: () => void;
    const handlerRelease = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    const handlerCap = captures();
    const handlerRun = runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(handlerCap, {
        invokeLinked: okInvoker(),
        mapHandlerCode,
        applicationWork: async (work) => {
          try {
            return await work({
              invokeLinked: async () => {
                throw shared;
              },
              writeDrain: async () => {},
            });
          } catch (error) {
            handlerReachedBoundary();
            await handlerRelease;
            throw error;
          }
        },
      }),
    );
    await handlerAtBoundary;

    const writeCap = captures();
    const writeOutcome = await runMutationServe(
      route,
      { ...identity, requestId: "req-concurrent-write" },
      {},
      { v: "v1" },
      depsOf(writeCap, {
        invokeLinked: okInvoker(),
        mapHandlerCode,
        applicationWork: (work) =>
          work({
            invokeLinked: okInvoker(),
            writeDrain: async () => {
              throw shared;
            },
          }),
      }),
    );
    releaseHandler();
    const handlerOutcome = await handlerRun;

    expect(handlerOutcome).toMatchObject({
      kind: "reject",
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      message: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    });
    expect(handlerOutcome).not.toHaveProperty("repair");
    expect(handlerOutcome).not.toHaveProperty("thrown");
    expect(JSON.stringify(handlerOutcome)).not.toContain("private");
    expect(writeOutcome).toMatchObject({
      kind: "abort",
      code: "KST_UNCODED_INTERNAL_ERROR",
      fault: "system",
      message: "internal error",
    });
    expect(writeOutcome).not.toHaveProperty("repair");
    expect(writeOutcome).not.toHaveProperty("thrown");
    expect(JSON.stringify(writeOutcome)).not.toContain("private");
    expect(handlerCap.records[0]?.outcome).toEqual({
      rejected: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    });
    expect(writeCap.records[0]?.outcome).toEqual({ aborted: "KST_UNCODED_INTERNAL_ERROR" });
  });

  it("does not retain a stale handler phase when adapter code later reuses the Error", async () => {
    const route = baseRoute();
    const shared = Object.assign(new Error("trusted adapter detail"), {
      code: "KST_UNIQUE_FIELD_CONFLICT",
      fault: "user" as const,
      repair: { id: "deduplicate-values-and-retry", params: { field: "title" } },
    });
    const mapHandlerCode: NonNullable<ServeRunnerDeps["mapHandlerCode"]> = (code, fault) =>
      code === "KST_UNIQUE_FIELD_CONFLICT"
        ? { code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", fault: "user" }
        : { code, fault };
    const firstCap = captures();
    const first = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(firstCap, {
        invokeLinked: okInvoker(),
        mapHandlerCode,
        applicationWork: (work) =>
          work({
            invokeLinked: async () => {
              throw shared;
            },
            writeDrain: async () => {},
          }),
      }),
    );
    expect(first).toMatchObject({
      kind: "reject",
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      message: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    });
    expect(first).not.toHaveProperty("repair");

    const secondCap = captures();
    const second = await runMutationServe(
      route,
      { ...identity, requestId: "req-stale-reuse" },
      {},
      { v: "v1" },
      depsOf(secondCap, {
        invokeLinked: okInvoker(),
        mapHandlerCode,
        // A commit/adapter failure is not a handler failure and must not inherit
        // phase state from the earlier occurrence of this same Error object.
        applicationWork: async () => {
          throw shared;
        },
      }),
    );
    expect(second).toMatchObject({
      kind: "abort",
      code: "KST_UNCODED_INTERNAL_ERROR",
      message: "internal error",
    });
    expect(second).not.toHaveProperty("repair");
    expect(second).not.toHaveProperty("thrown");
    expect(JSON.stringify(second)).not.toContain("trusted adapter detail");
    expect(secondCap.records[0]?.outcome).toEqual({ aborted: "KST_UNCODED_INTERNAL_ERROR" });
  });

  it("folds linked worker fuel and allocation into the request record", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      { title: "metered" },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: async () => ({
          value: { ok: true },
          meters: { fuelUsed: 17, allocUnits: 23 },
        }),
      }),
    );
    expect(out.kind).toBe("ok");
    expect(cap.records).toHaveLength(1);
    expect(cap.records[0]!.meters).toMatchObject({ fuelUsed: 17, allocUnits: 23 });
  });

  it("args reject → recordSink reject; no invoke / drain", async () => {
    const route = baseRoute({
      argsSchema: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
      },
    });
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      { title: 123 },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okInvoker(),
      }),
    );

    expect(out.kind).toBe("reject");
    if (out.kind !== "reject") return;
    expect(out.code).toBe("KST_SERVER_ARGUMENTS_INVALID");
    expect(out.fault).toBe("user");
    expect(cap.records[0]!.outcome).toEqual({ rejected: "KST_SERVER_ARGUMENTS_INVALID" });
    expect(cap.invokeCount).toBe(0);
    expect(cap.drainCalls).toBe(0);
  });

  it("mapHandlerCode remaps KST_UNCODED_INTERNAL_ERROR → KST_TEST_REMAPPED on record + outcome", async () => {
    const route = baseRoute();
    const cap = captures();
    const out = await runMutationServe(
      route,
      identity,
      {},
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: rejectInvoker("KST_UNCODED_INTERNAL_ERROR", "system"),
        mapHandlerCode: (c, f) =>
          c === "KST_UNCODED_INTERNAL_ERROR"
            ? { code: "KST_TEST_REMAPPED", fault: "system" }
            : { code: c, fault: f },
      }),
    );

    expect(out.kind).toBe("abort");
    if (out.kind !== "abort") return;
    expect(out.code).toBe("KST_TEST_REMAPPED");
    expect(cap.records[0]!.outcome).toEqual({ aborted: "KST_TEST_REMAPPED" });
  });

  it("body-sampled now() lands on full-capture pins (sampled ⇔ recorded)", async () => {
    // Regression: pre-invoke pinsOf snapshot missed body-time samples → a replay refusal.
    const PIN = 1_735_689_600_000;
    const route = baseRoute({
      capture: "full",
      envelope: {
        name: "f",
        effects: [{ kind: "reads" as const, subject: "Task", tier: "entity" as const }],
      },
    });
    const cap = captures();
    let bodySaw: number | undefined;
    const out = await runMutationServe(
      route,
      identity,
      { id: "t1" },
      { v: "v1" },
      depsOf(cap, {
        invokeLinked: okInvoker((ctx) => {
          bodySaw = (ctx as { now: () => number }).now();
          return { t: bodySaw };
        }),
        nowPin: makeNowPin(() => PIN),
      }),
    );

    expect(out.kind).toBe("ok");
    expect(bodySaw).toBe(PIN);
    expect(cap.records).toHaveLength(1);
    const rec = cap.records[0]!;
    expect(rec.capture).toBe("full");
    expect(rec.pins).toEqual({ now: PIN });
    expect(out.kind === "ok" && out.pins).toEqual({ now: PIN });
  });

  it("depsOf forwards the pinned reading to linked invocation", async () => {
    const PIN = 1_735_689_600_000;
    const capabilityImports = [{ local: "Store", path: ["db"] }] as const;
    const tableImports = [{ local: "Task", entity: "Task" }] as const;
    const route = baseRoute({ capabilityImports, tableImports });
    const cap = captures();
    const received: Array<number | undefined> = [];
    const receivedImports: Array<RouteEntry["capabilityImports"]> = [];
    const receivedTables: Array<RouteEntry["tableImports"]> = [];
    const invokeLinked: NonNullable<ServeRunnerDeps["invokeLinked"]> = async (
      _handler,
      _args,
      _ctx,
      nowMs,
    ) => {
      receivedImports.push(route.capabilityImports);
      receivedTables.push(route.tableImports);
      received.push(nowMs);
      return nowMs;
    };
    const out = await runMutationServe(
      route,
      identity,
      { title: "peek" },
      { v: "v1" },
      depsOf(cap, { invokeLinked, nowPin: makeNowPin(() => PIN) }),
    );
    expect(out.kind).toBe("ok");
    expect(receivedImports).toEqual([capabilityImports]);
    expect(receivedTables).toEqual([tableImports]);
    expect(received).toEqual([PIN]);
  });
});
