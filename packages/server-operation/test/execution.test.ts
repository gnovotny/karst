/**
 * Trusted host acceptance, async execution, presentation,
 * observation, and sanitized failure behavior.
 */

import { describe, expect, it } from "vitest";

import {
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  KST_SERVER_TRANSPORT_UNAVAILABLE,
  callableIdentityKey,
  encodeTransportTuple,
  type ServerCallableContract,
} from "../src/index";
import {
  createExecutionCoordinator,
  createMemoryJournal,
  createMemoryOperationHost,
  HandlerReject,
  isSecretBearingKey,
  mintInvocationId,
  mintServerFunctionRef,
  publishHandlerReject,
  sanitizeFailure,
  stripUnsafePayload,
  systemFault4723,
  type DomainOp,
  type JournalPort,
  type SanitizeFailureOptions,
  validateCatalogRef,
} from "../src/host-surface";

// oxlint-disable-next-line eslint/no-constant-condition -- type-only assertion; the call must never run
if (false) {
  // @ts-expect-error KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN never carries the pre-accept phase.
  systemFault4723({ phase: "pre-accept" });
}

const CONTRACT: ServerCallableContract = {
  callableId: "todo.create",
  version: "1",
  meaning: "create",
  effects: {
    direct: ["store.todo.write"],
    transitive: ["store.todo.read"],
  },
  authorization: {
    narrowing: ["tenant", "session"],
  },
  execution: {
    vehicle: "interpreted-rpc-shell",
    meteringPolicy: "tenant-default",
  },
  args: {
    elements: [{ kind: "object", fields: { title: { kind: "string" } } }],
  },
  result: {
    kind: "union",
    variants: [
      {
        kind: "object",
        fields: {
          ok: { kind: "literal", value: true },
          id: { kind: "string" },
        },
      },
      {
        kind: "object",
        fields: {
          ok: { kind: "literal", value: false },
          reason: { kind: "literal", value: "not-found" },
        },
      },
    ],
  },
};

const key = callableIdentityKey(CONTRACT);

function ref() {
  return mintServerFunctionRef({
    callableId: CONTRACT.callableId,
    version: CONTRACT.version,
  });
}

function hostWith(domainOp: DomainOp) {
  return createMemoryOperationHost({
    catalog: new Map([[key, CONTRACT]]),
    domainOps: new Map([[key, domainOp]]),
  });
}

function directInput(
  invocationId: ReturnType<typeof mintInvocationId>,
  domainOp: DomainOp,
  args: readonly unknown[] = [{ title: "a" }],
) {
  const encoded = encodeTransportTuple(args);
  if (!encoded.ok) throw new Error("fixture must encode");
  return {
    invocationId,
    contract: CONTRACT,
    encodedArgs: encoded.encoded,
    frozenArgs: args,
    domainOp,
  };
}

describe("execution coordination", () => {
  it("reconstructs dated arguments for every attempt and dated results from durable bytes", async () => {
    const journal = createMemoryJournal();
    const execution = createExecutionCoordinator(journal);
    const invocationId = mintInvocationId("inv:date-retry");
    const original = new Date(1791936000123);
    const encoded = encodeTransportTuple([original]);
    if (!encoded.ok) throw new Error("expected dated args");
    let calls = 0;
    const seen: number[] = [];
    expect(
      await execution.accept({
        invocationId,
        contract: {
          ...CONTRACT,
          args: { elements: [{ kind: "canonical" }] },
          result: { kind: "canonical" },
        },
        encodedArgs: encoded.encoded,
        frozenArgs: [original],
        domainOp(args) {
          const date = args[0] as Date;
          seen.push(date.getTime());
          if (++calls === 1) {
            date.setTime(0);
            throw new Error("retry after rollback");
          }
          return { date };
        },
      }),
    ).toMatchObject({ ok: true });
    original.setTime(1);
    const first = await execution.openAttempt(invocationId);
    if (!first.ok) throw new Error("expected first attempt");
    expect(await execution.executeAttempt(invocationId, first.value.fence)).toMatchObject({
      ok: true,
      state: "rolled-back",
    });
    const second = await execution.openAttempt(invocationId);
    if (!second.ok) throw new Error("expected second attempt");
    expect(await execution.executeAttempt(invocationId, second.value.fence)).toEqual({
      ok: true,
      state: "committed",
    });
    expect(seen).toEqual([1791936000123, 1791936000123]);
    const settled = await execution.settleFromCommit(invocationId);
    if (!settled.ok || settled.outcome.kind !== "succeeded")
      throw new Error("expected dated result");
    (settled.outcome.result as { date: Date }).date.setTime(2);
    const recovered = await execution.recover(invocationId);
    expect(
      recovered.ok &&
        "outcome" in recovered &&
        recovered.outcome.kind === "succeeded" &&
        (recovered.outcome.result as { date: Date }).date.getTime(),
    ).toBe(1791936000123);
    expect(calls).toBe(2);
  });
  it("durably accepts before execution and settles once", async () => {
    const host = hostWith(() => ({ ok: true, id: "t1" }));
    const acceptedPromise = host.acceptRun(ref(), [{ title: "a" }]);
    expect(acceptedPromise).toBeInstanceOf(Promise);
    const accepted = await acceptedPromise;
    if (!accepted.ok) throw new Error("expected acceptance");
    expect(await host.execution.isAccepted(accepted.invocationId)).toBe(true);
    expect((await host.journal.get(accepted.invocationId))?.phase).toBe("accepted");

    const driven = await host.execution.driveToTerminal(accepted.invocationId);
    expect(driven).toMatchObject({
      ok: true,
      outcome: {
        kind: "succeeded",
        result: { ok: true, id: "t1" },
      },
    });
    expect(await host.execution.driveToTerminal(accepted.invocationId)).toEqual(driven);
    expect(host.execution.metrics(accepted.invocationId)).toMatchObject({
      attemptCount: 1,
      commitCount: 1,
      terminalCount: 1,
    });
    expect((await host.journal.get(accepted.invocationId))?.phase).toBe("settled");
  });

  it("observes only an exact validated journal terminal without driving execution", async () => {
    const host = hostWith(() => ({ ok: true, id: "observed" }));
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    let observed = false;
    const terminal = host.execution.observeTerminal(accepted.invocationId).then((outcome) => {
      observed = true;
      return outcome;
    });
    await Promise.resolve();
    expect(observed).toBe(false);
    expect((await host.journal.get(accepted.invocationId))?.phase).toBe("accepted");

    await host.execution.driveToTerminal(accepted.invocationId);
    await expect(terminal).resolves.toMatchObject({
      kind: "succeeded",
      result: { ok: true, id: "observed" },
    });
  });

  it("keeps typed domain alternatives on the succeeded path", async () => {
    const host = hostWith(() => ({ ok: false, reason: "not-found" }));
    const accepted = await host.acceptRun(ref(), [{ title: "missing" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    expect(await host.execution.driveToTerminal(accepted.invocationId)).toMatchObject({
      ok: true,
      outcome: {
        kind: "succeeded",
        result: { ok: false, reason: "not-found" },
      },
    });
  });

  // The ref ladder every host runs (the production runtime adds its executable-declaration check).
  // A forged ref cannot reach its own rung: a value carries meta exactly when it is a minted ref.
  it("validates a ref against the catalog: opaque, cataloged, and agreeing with its contract", () => {
    const catalog = new Map([[key, CONTRACT]]);
    expect(validateCatalogRef(ref(), catalog)).toEqual({ ok: true, contract: CONTRACT });
    expect(validateCatalogRef({ callableId: "todo.create", version: "1" }, catalog)).toEqual({
      ok: false,
      validation: { reason: "not-opaque-ref" },
    });
    expect(
      validateCatalogRef(
        mintServerFunctionRef({ callableId: "todo.other", version: "1" }),
        catalog,
      ),
    ).toMatchObject({ ok: false, fault: { code: KST_SERVER_TRANSPORT_UNAVAILABLE } });
    // A catalog entry whose contract disagrees with the identity it is keyed under.
    const misfiled = new Map([[key, { ...CONTRACT, version: "2" }]]);
    expect(validateCatalogRef(ref(), misfiled)).toEqual({
      ok: false,
      validation: { reason: "ref-contract-mismatch" },
    });
  });

  it("snapshots callable meaning and arguments before acceptance", async () => {
    const mutableContract = structuredClone(CONTRACT) as ServerCallableContract;
    const mutableArgs = [{ title: "original" }];
    let seenArgs: readonly unknown[] | undefined;
    const host = createMemoryOperationHost({
      catalog: new Map([[key, mutableContract]]),
      domainOps: new Map([
        [
          key,
          (args) => {
            seenArgs = args;
            return { ok: true, id: "t1" };
          },
        ],
      ]),
    });
    const accepted = await host.acceptRun(ref(), mutableArgs);
    if (!accepted.ok) throw new Error("expected acceptance");
    mutableArgs[0]!.title = "mutated";
    (mutableContract.result as { kind: string }).kind = "null";

    const driven = await host.execution.driveToTerminal(accepted.invocationId);
    expect(driven).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
    expect(seenArgs).toEqual([{ title: "original" }]);
    expect(seenArgs).not.toBe(mutableArgs);
    expect(Object.isFrozen(seenArgs)).toBe(true);
  });

  it("defensively snapshots a direct coordinator contract", async () => {
    const journal = createMemoryJournal();
    const execution = createExecutionCoordinator(journal);
    const invocationId = mintInvocationId("inv:contract-snapshot");
    const mutable = structuredClone(CONTRACT) as ServerCallableContract;
    const input = directInput(invocationId, () => ({ ok: true, id: "t1" }));
    await execution.accept({ ...input, contract: mutable });
    (mutable.result as { kind: string }).kind = "null";
    expect(await execution.driveToTerminal(invocationId)).toMatchObject({
      ok: true,
      outcome: { kind: "succeeded" },
    });
  });

  it("maps a domain throw to sanitized KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", async () => {
    const host = hostWith(() => {
      throw new Error("password=hunter2");
    });
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    const driven = await host.execution.driveToTerminal(accepted.invocationId);
    expect(driven.ok).toBe(true);
    if (driven.ok && driven.outcome.kind === "failed") {
      expect(driven.outcome.fault.code).toBe(KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
      expect(driven.outcome.fault.message).not.toMatch(/password|hunter2|stack/i);
    } else {
      throw new Error("expected failed terminal");
    }
  });

  it("rejects a result its contract refuses with its path and type, never its value", async () => {
    const host = hostWith(() => ({ ok: true, id: 4242 }));
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    const driven = await host.execution.driveToTerminal(accepted.invocationId);
    expect(driven).toMatchObject({
      ok: true,
      outcome: {
        kind: "rejected",
        reject: {
          code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
          fault: "user",
          repair: {
            id: "return-plain-data",
            // A union contract refuses the whole value against each variant.
            params: { path: "result", type: "object", expected: "object | object" },
          },
        },
      },
    });
    expect(JSON.stringify(driven)).not.toContain("4242");
  });

  it("settles a branded HandlerReject as rejected, not failed/KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", async () => {
    const host = hostWith(() => {
      throw new HandlerReject({
        code: "KST_UNCAUGHT_THROW",
        fault: "user",
        thrown: "Error: validation failed",
        repair: {
          id: "inspect-thrown-value",
          params: { add: [], remove: [] },
        },
      });
    });
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    const driven = await host.execution.driveToTerminal(accepted.invocationId);
    expect(driven.ok).toBe(true);
    if (!driven.ok || driven.outcome.kind !== "rejected") {
      throw new Error(`expected rejected terminal, got ${JSON.stringify(driven)}`);
    }
    expect(driven.outcome.reject).toMatchObject({
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
      thrown: "Error: validation failed",
    });
    const recorded = await host.journal.get(accepted.invocationId);
    expect(recorded?.phase).toBe("settled");
    expect(recorded?.terminal).toMatchObject({
      kind: "rejected",
      reject: {
        code: "KST_UNCAUGHT_THROW",
        fault: "user",
        thrown: "Error: validation failed",
      },
    });
    expect(JSON.stringify(recorded?.terminal)).not.toContain(
      "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
    );
  });

  it("publishes only the exact application-database repair contracts", () => {
    const targetId = "00000000-0000-4000-8000-000000000001";
    const repairs = [
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        fault: "user" as const,
        repair: {
          id: "deduplicate-values-and-retry",
          params: { entity: "Task", field: "slug" },
        },
      },
      {
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        fault: "user" as const,
        repair: {
          id: "resolve-reference-constraint",
          params: {
            reason: "missing-target",
            sourceEntity: "Task",
            field: "parent",
            targetEntity: "Task",
            targetId,
          },
        },
      },
      {
        code: "KST_WRITE_TARGET_STALE",
        fault: "user" as const,
        repair: {
          id: "refresh-row-and-retry",
          params: { op: "update", entity: "Task", id: "task-1" },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "decode-result",
            reason: "malformed-affected-count",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "execute",
            reason: "change-journal-uninitialized",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "execute",
            reason: "change-journal-incarnation-mismatch",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "execute",
            reason: "change-journal-compaction-refused",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "execute",
            reason: "change-journal-already-appended",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "decode-result",
            reason: "change-journal-corrupt",
          },
        },
      },
    ];

    for (const fields of repairs) {
      const published = publishHandlerReject(fields);
      expect(published?.repair).toEqual(fields.repair);
      expect(Object.isFrozen(published?.repair)).toBe(true);
      expect(Object.isFrozen((published!.repair as { params: object }).params)).toBe(true);
    }

    const accessorParams = Object.defineProperty({}, "entity", {
      enumerable: true,
      get() {
        throw new Error("must not run");
      },
    });
    Object.defineProperty(accessorParams, "field", {
      enumerable: true,
      value: "slug",
    });
    const cyclic: Record<string, unknown> = {
      id: "deduplicate-values-and-retry",
      params: undefined,
    };
    cyclic.params = cyclic;
    const malformed = [
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        repair: {
          id: "deduplicate-values-and-retry",
          params: { entity: "Task", field: "slug", providerMessage: "secret" },
        },
      },
      {
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        repair: {
          id: "resolve-reference-constraint",
          params: {
            reason: "unknown",
            sourceEntity: "Task",
            field: "parent",
            targetEntity: "Task",
            targetId,
          },
        },
      },
      {
        code: "KST_WRITE_TARGET_STALE",
        repair: {
          id: "refresh-row-and-retry",
          params: { op: "insert", entity: "Task", id: "task-1" },
        },
      },
      {
        code: "KST_WRITE_TARGET_STALE",
        repair: {
          id: "refresh-row-and-retry",
          params: { op: "delete", entity: "Task", id: "task-1", extra: "secret" },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "session-scope",
            reason: "vehicle-failure",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "decode-result",
            reason: "change-journal-uninitialized",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "execute",
            reason: "change-journal-corrupt",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "bind",
            reason: "change-journal-uninitialized",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "translate",
            reason: "change-journal-incarnation-mismatch",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "session-scope",
            reason: "change-journal-already-appended",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "decode-result",
            reason: "change-journal-compaction-refused",
          },
        },
      },
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "physical-database",
            phase: "bind",
            reason: "change-journal-corrupt",
          },
        },
      },
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        repair: { id: "deduplicate-values-and-retry", params: accessorParams },
      },
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        repair: {
          id: "deduplicate-values-and-retry",
          params: { add: [], remove: [] },
        },
      },
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        repair: { id: "deduplicate-values-and-retry" },
      },
      {
        code: "KST_UNIQUE_FIELD_CONFLICT",
        repair: new Proxy(
          {
            id: "deduplicate-values-and-retry",
            params: { entity: "Task", field: "slug" },
          },
          {},
        ),
      },
      { code: "KST_UNIQUE_FIELD_CONFLICT", repair: cyclic },
    ];
    for (const fields of malformed) {
      expect(publishHandlerReject({ fault: "user", ...fields })?.repair).toBeUndefined();
    }
    expect(
      publishHandlerReject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "user",
        repair: repairs[2]!.repair,
      })?.repair,
    ).toBeUndefined();

    const journalPhaseNegatives = [
      { phase: "decode-result", reason: "change-journal-uninitialized" },
      { phase: "execute", reason: "change-journal-corrupt" },
      { phase: "bind", reason: "change-journal-uninitialized" },
      { phase: "translate", reason: "change-journal-incarnation-mismatch" },
      { phase: "session-scope", reason: "change-journal-already-appended" },
      { phase: "decode-result", reason: "change-journal-compaction-refused" },
      { phase: "bind", reason: "change-journal-corrupt" },
      { phase: "translate", reason: "change-journal-compaction-refused" },
      { phase: "session-scope", reason: "change-journal-uninitialized" },
    ] as const;
    for (const params of journalPhaseNegatives) {
      expect(
        publishHandlerReject({
          code: "KST_DATABASE_EXECUTION_FAILED",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: { component: "physical-database", ...params },
          },
        })?.repair,
      ).toBeUndefined();
    }
  });

  it("publishes only the closed KST_WRITE_IN_QUERY and KST_QUERY_HOST_AUTHORITY_FAILED query-snapshot-write HandlerReject repairs", () => {
    const repair = {
      id: "report-system-fault",
      params: { reason: "query-snapshot-write" },
    };
    const published = publishHandlerReject({
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      repair,
    });
    expect(published).toEqual({
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      repair,
    });
    expect(Object.isFrozen(published?.repair)).toBe(true);
    expect(Object.isFrozen((published!.repair as { params: object }).params)).toBe(true);

    const stripped = { code: "KST_QUERY_HOST_AUTHORITY_FAILED", fault: "system" as const };
    expect(
      publishHandlerReject({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        repair,
      }),
    ).toEqual({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN", fault: "system" });
    expect(
      publishHandlerReject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system",
        repair,
      }),
    ).toEqual({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });
    expect(
      publishHandlerReject({
        code: "KST_WRITE_IN_QUERY",
        fault: "user",
        repair,
      }),
    ).toEqual({ code: "KST_WRITE_IN_QUERY", fault: "user" });
    // The Worker's refusal of a query's write is the user fault, naming the query.
    const queryWrite = {
      id: "move-write-out-of-query",
      params: { reason: "query-snapshot-write", query: "listTasks" },
    };
    expect(
      publishHandlerReject({ code: "KST_WRITE_IN_QUERY", fault: "user", repair: queryWrite }),
    ).toEqual({
      code: "KST_WRITE_IN_QUERY",
      fault: "user",
      repair: queryWrite,
    });
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: queryWrite,
      }),
    ).toEqual(stripped);
    expect(
      publishHandlerReject({
        code: "KST_WRITE_IN_QUERY",
        fault: "user",
        repair: { ...queryWrite, params: { ...queryWrite.params, extra: "x" } },
      }),
    ).toEqual({ code: "KST_WRITE_IN_QUERY", fault: "user" });
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "tenant-source-unavailable" },
        },
      }),
    ).toEqual(stripped);
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "query-projection-missing" },
        },
      }),
    ).toEqual(stripped);
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "query-snapshot-unavailable" },
        },
      }),
    ).toEqual(stripped);
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "query-snapshot-write", queryVersion: "1" },
        },
      }),
    ).toEqual(stripped);
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: { id: "report-system-fault" },
      }),
    ).toEqual(stripped);
    expect(
      publishHandlerReject({
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: "report-system-fault",
      }),
    ).toEqual(stripped);
  });

  it("does not expose a raw command result as durable query cache", async () => {
    const host = hostWith(() => ({ ok: true, id: "t1" }));
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    await host.execution.driveToTerminal(accepted.invocationId);
    const record = await host.journal.get(accepted.invocationId);
    expect(record).toHaveProperty("encodedResult");
    expect(record).not.toHaveProperty("committedResult");
    expect(record?.terminal).not.toHaveProperty("result");
  });

  it("suppresses observer delivery after disposal and counts late delivery", async () => {
    const host = hostWith(() => ({ ok: true, id: "t1" }));
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    host.execution.disposeObserver(accepted.invocationId);
    expect(host.execution.isObserving(accepted.invocationId)).toBe(false);
    host.execution.noteDelivery(accepted.invocationId);
    host.execution.noteDelivery(accepted.invocationId);
    expect(host.execution.metrics(accepted.invocationId).lateDeliveryCount).toBe(2);
    expect(await host.execution.driveToTerminal(accepted.invocationId)).toMatchObject({ ok: true });
  });

  it("refuses cyclic and exotic direct acceptance without a durable record", async () => {
    const cases: unknown[] = [new Map()];
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    cases.push(cyclic);

    for (const [index, args] of cases.entries()) {
      const journal = createMemoryJournal();
      const execution = createExecutionCoordinator(journal);
      const invocationId = mintInvocationId(`inv:bad-args-${index}`);
      const result = await execution.accept({
        invocationId,
        contract: CONTRACT,
        encodedArgs: encodeTransportTuple([{ title: "a" }]).ok
          ? (
              encodeTransportTuple([{ title: "a" }]) as {
                ok: true;
                encoded: string;
              }
            ).encoded
          : "",
        frozenArgs: args as readonly unknown[],
        domainOp: () => ({ ok: true, id: "t1" }),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.fault.code).toBe(KST_SERVER_TRANSPORT_UNAVAILABLE);
      expect(await journal.get(invocationId)).toBeUndefined();
    }
  });

  it("concurrent drives converge on the same terminal outcome", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const host = hostWith(async () => {
      calls += 1;
      await gate;
      return { ok: true, id: "t1" };
    });
    const accepted = await host.acceptRun(ref(), [{ title: "a" }]);
    if (!accepted.ok) throw new Error("expected acceptance");
    const first = host.execution.driveToTerminal(accepted.invocationId);
    const second = host.execution.driveToTerminal(accepted.invocationId);
    release();
    const results = await Promise.all([first, second]);
    expect(results).toHaveLength(2);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results[0]).toEqual(results[1]);
    expect(calls).toBe(1);
    expect((await host.journal.get(accepted.invocationId))?.phase).toBe("settled");
  });

  it("contains journal read/open exceptions as closed failures", async () => {
    const base = createMemoryJournal();
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    const invocationId = mintInvocationId("inv:adapter-reads");
    const acceptedBy = createExecutionCoordinator(base);
    await acceptedBy.accept(directInput(invocationId, domainOp));

    const throwing: JournalPort = {
      ...base,
      async get() {
        throw new Error("password=hunter2");
      },
      async openAttempt() {
        throw new Error("password=hunter2");
      },
    };
    const execution = createExecutionCoordinator(throwing, {
      resolveBinding: () => ({ contract: CONTRACT, domainOp }),
    });
    const result = await execution.driveToTerminal(invocationId);
    expect(result.ok).toBe(false);
    if (!result.ok && "fault" in result) {
      expect(result.fault.code).toBe(KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
    }
    expect((await base.get(invocationId))?.phase).toBe("accepted");
  });

  it("distinguishes truly pre-accept from durable-but-unbound work", async () => {
    const journal = createMemoryJournal();
    const domainOp: DomainOp = () => ({ ok: true, id: "t1" });
    const invocationId = mintInvocationId("inv:unbound");
    const first = createExecutionCoordinator(journal);
    await first.accept(directInput(invocationId, domainOp));

    const coldWithoutResolver = createExecutionCoordinator(journal);
    const durable = await coldWithoutResolver.recover(invocationId);
    expect(durable.ok).toBe(false);
    if (!durable.ok && "fault" in durable) {
      expect(durable.fault.code).toBe(KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
    }

    const neverAccepted = await coldWithoutResolver.driveToTerminal(mintInvocationId("inv:never"));
    expect(neverAccepted.ok).toBe(false);
    if (!neverAccepted.ok && "fault" in neverAccepted) {
      expect(neverAccepted.fault.code).toBe(KST_SERVER_TRANSPORT_UNAVAILABLE);
      expect(neverAccepted.fault.repair.params).toMatchObject({ phase: "pre-accept" });
    }
  });

  it("isObserving defaults false for an unknown identity", () => {
    const execution = createExecutionCoordinator(createMemoryJournal());
    expect(execution.isObserving(mintInvocationId("inv:ghost"))).toBe(false);
  });

  it("sanitizes failures and strips secret-looking fields", () => {
    const sanitized = sanitizeFailure(new Error("password=hunter2"), {
      phase: "commit",
      invocationId: "inv:secret",
      fence: 1,
    });
    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) throw new Error("expected sanitized fault");
    const fault = sanitized.fault;
    expect(fault.code).toBe(KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
    expect(fault.message).not.toMatch(/password|hunter2/i);
    expect(isSecretBearingKey("authorizationToken")).toBe(true);
    expect(
      stripUnsafePayload({
        password: "hunter2",
        nested: { token: "secret", keep: "value" },
      }),
    ).toEqual({ nested: { keep: "value" } });
  });

  it("refuses explicit fault code and phase mismatches instead of relabeling them", () => {
    expect(
      sanitizeFailure(new Error("provider detail"), {
        code: KST_SERVER_TRANSPORT_UNAVAILABLE,
        phase: "commit",
      } as unknown as SanitizeFailureOptions),
    ).toEqual({ ok: false, reason: "fault-code-phase-mismatch" });
    expect(
      sanitizeFailure(new Error("provider detail"), {
        code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
        phase: "pre-accept",
      } as unknown as SanitizeFailureOptions),
    ).toEqual({ ok: false, reason: "fault-code-phase-mismatch" });
  });
});
