/**
 * Overlap-preserving client submissions (D-F/D-G). Each call mints a
 * client-only `SubmissionId` before transport. Host mints `InvocationId`.
 * KST_SERVER_OPERATION_INPUT_REFUSED settles failed; KST_SERVER_TRANSPORT_UNAVAILABLE / dropped connection stay pending.
 * Disposal settles pending observations before hiding the action subtree.
 */

import { describe, expect, it, vi } from "vitest";

import { encodeTransportTuple, encodeTransportValue } from "@karst/server-operation";

import { instanceScopedId, type InstanceKey } from "../src/instance-key";
import type { InvocationRefusal } from "../src/invocation-transport";
import { ManagedResourceRegistry } from "../src/managed-resources.js";
import {
  SubmissionLedger,
  SUBMISSION_LEDGER_LIMITS,
  submissionEncodedByteLength,
} from "../src/submission-ledger";
import {
  hostInvocationId,
  loadInvocationTransport,
  loadInvocationRuntime,
  ManualInvocationTransport,
  opaqueRef,
  QueuedExecutionDoor,
  runtimeHarness,
  turn,
  type InvocationDiagnostic,
} from "./invocation-fixtures";

describe("ordinary invocation exact-owner runtime", () => {
  it("delegates exact asynchronous acceptance and queued settlement states to handle listeners", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "rename",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[title: string], { ok: true }>(),
    });
    const received: unknown[] = [];
    handle.onStateChange((state) => received.push(state));

    handle.run("after");
    const preTransport = handle.state;
    expect(preTransport).toMatchObject({ status: "pending", input: ["after"] });
    expect(preTransport).not.toHaveProperty("invocationId");
    expect(received).toEqual([preTransport]);
    transport.acceptCall(0, hostInvocationId("inv:listener-runtime"));
    await turn();
    const pending = handle.state;
    expect(received).toEqual([preTransport, pending]);
    expect(received[1]).toBe(pending);

    transport.succeed(0, { ok: true });
    await turn();
    expect(received).toEqual([preTransport, pending]);
    door.drain();
    const succeeded = handle.state;
    expect(received).toEqual([preTransport, pending, succeeded]);
    expect(received[2]).toBe(succeeded);
  });

  it("publishes a real asynchronous failed settlement exactly once after the execution door drains", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "delete",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[id: string], { ok: true }>(),
    });
    const received: unknown[] = [];
    handle.onStateChange((state) => received.push(state));
    const fault = Object.freeze({
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const,
      fault: "system" as const,
      message: "durable invocation system invariant",
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          phase: "recover" as const,
          invocationId: "inv:listener-runtime-failed",
        }),
      }),
    });

    handle.run("todo-a");
    const preTransport = handle.state;
    transport.acceptCall(0, hostInvocationId("inv:listener-runtime-failed"));
    await turn();
    const pending = handle.state;
    transport.fail(0, fault);
    await turn();
    expect(received).toEqual([preTransport, pending]);

    door.drain();
    const failed = handle.state;
    expect(received).toEqual([preTransport, pending, failed]);
    expect(received[2]).toBe(failed);
    expect(Object.isFrozen(received[2])).toBe(true);
  });

  it("publishes pending synchronously and preserves overlapping calls in creation order", async () => {
    const { runtime, transport } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "rename",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[title: string], { ok: true }>(),
    });
    const received: unknown[] = [];
    handle.onStateChange((state) => received.push(state));

    handle.run("first");
    const first = handle.state;
    handle.run("second");
    const second = handle.state;

    expect(transport.calls).toHaveLength(2);
    expect(first).toMatchObject({ status: "pending", input: ["first"] });
    expect(second).toMatchObject({ status: "pending", input: ["second"] });
    if (first.status === "idle" || second.status === "idle") {
      throw new Error("action calls must synchronously create records");
    }
    expect(first.id).not.toBe(second.id);
    expect(received).toEqual([first, second]);

    transport.acceptCall(1, hostInvocationId("inv:second"));
    transport.acceptCall(0, hostInvocationId("inv:first"));
    await turn();
    const records = runtime.ledger.all({
      actionId: "test-callable",
      instanceKey: key,
      mode: "exact",
    });
    expect(records.map((record) => record.input)).toEqual([["first"], ["second"]]);
    expect(records.map((record) => record.invocationId)).toEqual(["inv:first", "inv:second"]);
  });

  it("keeps overlapping calls, distinct owners, and distinct declarations independent", async () => {
    const { runtime, transport, diagnostics } = await runtimeHarness(new ManagedResourceRegistry());
    const ref = opaqueRef<[todoId: string], { ok: true }>();
    const parentKey = { chain: ["app"] } as const;
    const rowAKey = { chain: [...parentKey.chain, "todos[row-a]"] };
    const rowBKey = { chain: [...parentKey.chain, "todos[row-b]"] };
    const ownerA = runtime.owner(`invocation-owner@${rowAKey.chain.join("/")}`);
    const ownerB = runtime.owner(`invocation-owner@${rowBKey.chain.join("/")}`);
    const a = runtime.projectInvocation({
      ownerId: ownerA.ownerId,
      definition: "TodoRow",
      declaration: "toggle",
      key: rowAKey,
      callableId: "test-callable",
      ref,
    });
    const siblingOwner = runtime.projectInvocation({
      ownerId: ownerB.ownerId,
      definition: "TodoRow",
      declaration: "toggle",
      key: rowBKey,
      callableId: "test-callable",
      ref,
    });
    const siblingDeclaration = runtime.projectInvocation({
      ownerId: ownerA.ownerId,
      definition: "TodoRow",
      declaration: "rename",
      key: rowAKey,
      callableId: "test-callable",
      ref,
    });

    a.run("a");
    await turn();
    expect(Object.keys(transport.calls[0]!.input).sort()).toEqual([
      "args",
      "callableId",
      "occurrence",
      "ref",
      "signal",
    ]);
    expect(transport.calls[0]!.input.occurrence).toEqual({
      ownerId: "TodoRow",
      declaration: "toggle",
    });
    transport.acceptCall(0, hostInvocationId("inv:a"));
    await turn();
    expect(a.state).toMatchObject({
      status: "pending",
      input: ["a"],
      invocationId: "inv:a",
    });

    a.run("again");
    siblingOwner.run("b");
    siblingDeclaration.run("renamed");
    await turn();

    expect(transport.calls).toHaveLength(4);
    expect(diagnostics).toEqual([]);

    transport.acceptCall(1, hostInvocationId("inv:a-again"));
    transport.acceptCall(2, hostInvocationId("inv:b"));
    transport.acceptCall(3, hostInvocationId("inv:rename"));
    await turn();
    expect(siblingOwner.state).toMatchObject({
      status: "pending",
      invocationId: "inv:b",
    });
    expect(siblingDeclaration.state).toMatchObject({
      status: "pending",
      invocationId: "inv:rename",
    });
  });

  it.each<InvocationRefusal>([
    {
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      message: "pre-accept transport refusal",
      repair: { id: "retry-after", params: { phase: "pre-accept" } },
    },
    {
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      fault: "user",
      message: "native single-flight request refused: active-key-route-mismatch",
      repair: { id: "use-opaque-query-ref", params: { reason: "active-key-route-mismatch" } },
    },
  ])("settles a typed $code pre-accept refusal and permits a later call", async (refusal) => {
    const { runtime, transport, diagnostics } = await runtimeHarness(new ManagedResourceRegistry());
    const ref = opaqueRef<[title: string], { ok: true }>();
    const key = { chain: ["app"] } as const;
    const owner = runtime.owner("invocation-owner");
    const handle = runtime.projectInvocation({
      ownerId: owner.ownerId,
      definition: "TodoForm",
      declaration: "create",
      key,
      callableId: "test-callable",
      ref,
    });

    handle.run("first");
    const pending = handle.state;
    expect(pending).toMatchObject({ status: "pending", input: ["first"] });
    expect(pending).not.toHaveProperty("invocationId");
    expect(transport.calls).toHaveLength(1);

    transport.refuseCall(0, refusal);
    await turn();
    expect(handle.state).toMatchObject({
      status: "failed",
      fault: { code: refusal.code, repair: { id: refusal.repair.id } },
    });
    expect(diagnostics).toContainEqual(expect.objectContaining({ code: refusal.code }));

    handle.run("second");
    expect(transport.calls).toHaveLength(2);
    expect(handle.state).toMatchObject({
      status: "pending",
      input: ["second"],
    });
    expect(diagnostics.some((diagnostic) => diagnostic.code === "KST_ACTION_OUTCOME_UNKNOWN")).toBe(
      false,
    );
  });

  it("records every non-canonical authored argument as KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE without transport or a sequence gap", async () => {
    expect(submissionEncodedByteLength(encodeTransportTuple([-0]))).toEqual({
      ok: false,
      failure: { reason: "unsupported-value", path: ["0"] },
    });
    const { runtime, transport, diagnostics } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: "owner",
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "Todo#save",
      ref: opaqueRef<[value: unknown], unknown>(),
    });
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;

    handle.run({ ok: true });
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, () => 1, cyclic, -0]) {
      handle.run(value);
    }
    handle.run({ still: "canonical" });

    expect(transport.calls).toHaveLength(2);
    const records = runtime.ledger.all({
      actionId: "Todo#save",
      instanceKey: key,
      mode: "exact",
    });
    expect(records.map(({ id }) => id)).toEqual([
      "submission:1",
      "submission:2",
      "submission:3",
      "submission:4",
      "submission:5",
      "submission:6",
      "submission:7",
    ]);
    expect(records.slice(1, 6)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "failed",
          input: [],
          fault: expect.objectContaining({
            code: "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE",
            fault: "user",
            params: expect.objectContaining({
              argumentIndex: 0,
              argumentShape: "non-finite-number",
              transportSubset: expect.stringContaining("finite number"),
            }),
            repair: expect.objectContaining({
              id: "use-canonical-transport-arguments",
            }),
          }),
        }),
        expect.objectContaining({
          fault: expect.objectContaining({
            params: expect.objectContaining({ argumentShape: "function" }),
          }),
        }),
        expect.objectContaining({
          fault: expect.objectContaining({
            params: expect.objectContaining({
              argumentShape: "plain-object",
              reason: "cycle",
            }),
          }),
        }),
        expect.objectContaining({
          fault: expect.objectContaining({
            params: expect.objectContaining({
              argumentShape: "number",
              reason: "unsupported-value",
            }),
          }),
        }),
      ]),
    );
    expect(
      diagnostics.filter(({ code }) => code === "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE"),
    ).toHaveLength(5);
    expect(diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN" }),
    );
  });

  it("terminalizes non-canonical host results as system KST_ACTION_RESULT_NOT_TRANSPORTABLE instead of throwing or staying pending", async () => {
    expect(submissionEncodedByteLength(encodeTransportValue(-0))).toEqual({
      ok: false,
      failure: { reason: "unsupported-value" },
    });
    const { runtime, transport, door, diagnostics } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: "owner",
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "Todo#save",
      ref: opaqueRef<[], unknown>(),
    });

    for (const [index, result] of [Number.NaN, () => 1].entries()) {
      handle.run();
      transport.acceptCall(index, hostInvocationId(`inv:noncanonical:${index}`));
      await turn();
      transport.succeed(index, result);
      await turn();
      door.drain();
      expect(handle.state).toMatchObject({
        status: "failed",
        invocationId: `inv:noncanonical:${index}`,
        fault: {
          code: "KST_ACTION_RESULT_NOT_TRANSPORTABLE",
          fault: "system",
          params: {
            invocationId: `inv:noncanonical:${index}`,
            resultShape: index === 0 ? "non-finite-number" : "function",
            transportSubset:
              "null, boolean, finite number, string, arrays, plain string-keyed objects, and finite Dates without own properties",
          },
          repair: { id: "report-system-fault" },
        },
      });
    }

    expect(
      diagnostics.filter(({ code }) => code === "KST_ACTION_RESULT_NOT_TRANSPORTABLE"),
    ).toHaveLength(2);
    expect(diagnostics).not.toContainEqual(
      expect.objectContaining({ code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN" }),
    );
    expect(
      runtime.ledger.pending({
        actionId: "Todo#save",
        instanceKey: key,
        mode: "exact",
      }),
    ).toBe(false);
  });

  it("settles unit and explicit undefined record fields while undefined array slots stay KST_ACTION_RESULT_NOT_TRANSPORTABLE", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const handle = runtime.projectInvocation({
      ownerId: "owner",
      definition: "Todo",
      declaration: "seed",
      key: { chain: ["root"] },
      callableId: "Todo#seed",
      ref: opaqueRef<[], unknown>(),
    });

    handle.run();
    transport.acceptCall(0, hostInvocationId("inv:unit:0"));
    await turn();
    transport.succeed(0, undefined);
    await turn();
    door.drain();
    expect(handle.state).toMatchObject({ status: "succeeded", invocationId: "inv:unit:0" });
    expect(handle.state).toHaveProperty("result", undefined);

    handle.run();
    transport.acceptCall(1, hostInvocationId("inv:unit:1"));
    await turn();
    transport.succeed(1, { value: undefined });
    await turn();
    door.drain();
    expect(handle.state).toMatchObject({ status: "succeeded", invocationId: "inv:unit:1" });
    expect(handle.state).toHaveProperty("result.value", undefined);

    handle.run();
    transport.acceptCall(2, hostInvocationId("inv:unit:2"));
    await turn();
    transport.succeed(2, [undefined]);
    await turn();
    door.drain();
    expect(handle.state).toMatchObject({
      status: "failed",
      invocationId: "inv:unit:2",
      fault: { code: "KST_ACTION_RESULT_NOT_TRANSPORTABLE" },
    });
  });

  it("classifies every ordinary pending record as honestly in-flight while overlaps remain admitted", () => {
    const ledger = new SubmissionLedger();
    const key = { chain: ["root"] } as const;
    const first = ledger.create({
      ownerId: "owner",
      occurrenceId: "Todo#save@root",
      actionId: "Todo#save",
      instanceKey: key,
      decoderPin: "pin",
      args: ["first"],
    });
    const second = ledger.create({
      ownerId: "owner",
      occurrenceId: "Todo#save@root",
      actionId: "Todo#save",
      instanceKey: key,
      decoderPin: "pin",
      args: ["second"],
    });

    expect(first).toMatchObject({
      accepted: true,
      record: {
        status: "pending",
        resolution: "in-flight",
        repair: { id: "wait-for-invocation-settlement" },
      },
    });
    expect(second).toMatchObject({
      accepted: true,
      record: {
        status: "pending",
        resolution: "in-flight",
        repair: { id: "wait-for-invocation-settlement" },
      },
    });
  });

  it("snapshots native form input for initial transport", async () => {
    const { runtime, transport } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "saveForm",
      key,
      callableId: "test-form-callable",
      ref: opaqueRef<[form: FormData], string>(),
    });
    const form = new FormData();
    form.append("title", "original");

    handle.run(form);
    form.set("title", "mutated-after-call");
    expect(transport.calls).toHaveLength(1);
    expect([...(transport.calls[0]!.input.args[0] as FormData)]).toEqual([["title", "original"]]);
  });

  it("isolates dated ledger observations from initial transport and host result snapshots", () => {
    const ledger = new SubmissionLedger();
    const date = new Date(1791936000123);
    const created = ledger.create({
      ownerId: "owner",
      occurrenceId: "save",
      actionId: "save",
      instanceKey: { chain: ["root"] },
      decoderPin: "pin",
      args: [date],
    });
    if (!created.accepted) throw new Error("expected dated submission");
    date.setTime(0);
    (created.record.input[0] as Date).setTime(1);
    expect((created.transportInput[0] as Date).getTime()).toBe(1791936000123);
    const second = ledger.create({
      ownerId: "owner",
      occurrenceId: "save",
      actionId: "save",
      instanceKey: { chain: ["root"] },
      decoderPin: "pin",
      args: [],
    });
    const invocationId = hostInvocationId("inv:date-ledger");
    ledger.correlate(second.record.id, invocationId);
    const result = new Date(123);
    const settled = ledger.settleSucceeded(second.record.id, invocationId, result);
    result.setTime(0);
    expect(settled?.status === "succeeded" && (settled.result as Date).getTime()).toBe(123);
  });

  it("publishes every failed settlement through redacted feed and default notice", async () => {
    const { runtime, transport, door, sessionEvents } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: "owner",
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "Todo#save",
      ref: opaqueRef<[token: string], string>(),
    });
    handle.run("raw-secret-token");
    transport.acceptCall(0, hostInvocationId("inv:failed-feed"));
    await turn();
    transport.accepted[0]!.settle({
      status: "failed",
      invocationId: hostInvocationId("inv:failed-feed"),
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        message: "password raw-secret-token",
        stack: "exception-internals",
      },
    } as never);
    await turn();
    door.drain();

    const feed = runtime.drainFailureFeed();
    const notices = runtime.drainFailureNotices();
    expect(feed).toEqual([
      {
        type: "submission-failed",
        actionId: "Todo#save",
        submissionId: expect.stringMatching(/^submission:/),
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        commit: "not-committed",
        rollback: "confirmed",
        diagnostic: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          message: "server action submission failed",
        },
      },
    ]);
    expect(notices).toEqual([
      {
        type: "submission-failed",
        actionId: "Todo#save",
        submissionId: feed[0]!.submissionId,
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      },
    ]);
    expect(JSON.stringify({ feed, notices })).not.toMatch(
      /raw-secret-token|password|stack|exception-internals/i,
    );
    expect(sessionEvents).toEqual(feed);
  });

  it("pins successors at creation, batches terminal delivery once, and isolates branch faults", async () => {
    const { runtime, transport, door, diagnostics, sessionEvents } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const selection = Object.freeze({
      actionId: "Todo#save",
      instanceKey: key,
      mode: "exact" as const,
    });
    const delivered: string[] = [];
    const old = runtime.registerSuccessor({
      id: "a-old",
      selection,
      succeeded: () => delivered.push("old"),
    });
    const handle = runtime.projectInvocation({
      ownerId: "owner",
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "Todo#save",
      ref: opaqueRef<[], string>(),
    });
    handle.run();
    old.dispose();
    runtime.registerSuccessor({
      id: "b-late",
      selection,
      succeeded: () => delivered.push("late"),
    });
    transport.acceptCall(0, hostInvocationId("inv:pinned"));
    await turn();
    transport.succeed(0, "first");
    await turn();
    door.drain();
    expect(delivered).toEqual([]);

    runtime.registerSuccessor({
      id: "a-throws",
      selection,
      succeeded: () => {
        throw new Error("successor fault");
      },
    });
    handle.run();
    transport.acceptCall(1, hostInvocationId("inv:batched"));
    await turn();
    transport.succeed(1, "second");
    await turn();
    expect(door.queued).toHaveLength(1);
    door.queued.shift()!();
    expect(door.queued).toHaveLength(1);
    door.queued.shift()!();
    expect(delivered).toEqual(["late"]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_AUTHORED_CODE_FAILED",
        params: expect.objectContaining({ successor: "a-throws" }),
      }),
    );
    const settled = handle.state;
    if (settled.status !== "succeeded") throw new Error("expected success");
    expect(runtime.ledger.all(selection)).toHaveLength(2);

    handle.run();
    transport.acceptCall(2, hostInvocationId("inv:after-quarantine"));
    await turn();
    transport.succeed(2, "third");
    await turn();
    door.drain();
    expect(delivered).toEqual(["late", "late"]);
    expect(
      diagnostics.filter((diagnostic) => diagnostic.code === "KST_AUTHORED_CODE_FAILED"),
    ).toHaveLength(1);
    expect(sessionEvents).toContainEqual(
      expect.objectContaining({
        type: "submission-successor-quarantine",
        successorId: "a-throws",
        code: "KST_AUTHORED_CODE_FAILED",
      }),
    );
  });

  it("always emits the failure feed while creation-time failed handling suppresses a later default notice", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    let handled = 0;
    const successor = runtime.registerSuccessor({
      id: "failed-handler",
      selection: {
        actionId: "Todo#save",
        instanceKey: key,
        mode: "exact",
      },
      failed: () => {
        handled += 1;
      },
    });
    const handle = runtime.projectInvocation({
      ownerId: "owner",
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "Todo#save",
      ref: opaqueRef<[], string>(),
    });
    handle.run();
    successor.dispose();
    transport.acceptCall(0, hostInvocationId("inv:handled-failure"));
    await turn();
    transport.fail(0, {
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
      message: "failed",
      repair: { id: "report-system-fault", params: { phase: "recover" } },
    });
    await turn();
    door.drain();

    expect(handled).toBe(0);
    expect(runtime.drainFailureFeed()).toHaveLength(1);
    expect(runtime.drainFailureNotices()).toEqual([]);
  });

  it("mints exactly one failed client record at the per-owner ceiling without transport", async () => {
    const { runtime, transport, diagnostics } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[value: string], string>(),
    });

    for (let index = 0; index <= SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction; index += 1) {
      handle.run(String(index));
    }

    expect(transport.calls).toHaveLength(SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction);
    const records = runtime.ledger.all({
      actionId: "test-callable",
      instanceKey: key,
      mode: "exact",
    });
    expect(records).toHaveLength(SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction + 1);
    expect(records.at(-1)).toMatchObject({
      status: "failed",
      input: [String(SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction)],
      fault: { code: "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED", fault: "user" },
    });
    expect(records.at(-1)).not.toHaveProperty("invocationId");
    expect(records.at(-1)?.id).toMatch(/^submission:/);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED",
        repair: expect.objectContaining({ id: "reduce-concurrent-submissions" }),
      }),
    );
  });

  it("settles disposed pending generations so a seventeenth remount remains accepted", async () => {
    const { runtime, transport } = await runtimeHarness(new ManagedResourceRegistry());
    const ownerId = "Todo#save@root";

    for (
      let generation = 0;
      generation < SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction;
      generation += 1
    ) {
      const key = {
        chain: ["root"],
        scope: Object.freeze({ generation }),
      } as const;
      const handle = runtime.projectInvocation({
        ownerId,
        definition: "Todo",
        declaration: "save",
        key,
        callableId: "Todo#save",
        ref: opaqueRef<[value: number], string>(),
      });
      handle.run(generation);
      expect(runtime.disposeOwner(ownerId)).toEqual([]);
    }

    const seventeenthKey = {
      chain: ["root"],
      scope: Object.freeze({ generation: 17 }),
    } as const;
    const seventeenth = runtime.projectInvocation({
      ownerId,
      definition: "Todo",
      declaration: "save",
      key: seventeenthKey,
      callableId: "Todo#save",
      ref: opaqueRef<[value: number], string>(),
    });
    seventeenth.run(17);

    expect(transport.calls).toHaveLength(17);
    expect(seventeenth.state).toMatchObject({
      status: "pending",
      input: [17],
    });
  });

  it("disposes only one declaration's records when sibling declarations share an instance key", async () => {
    const { runtime, transport } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"], scope: Object.freeze({}) } as const;
    const saveOwner = "Todo#save@root";
    const deleteOwner = "Todo#delete@root";
    const save = runtime.projectInvocation({
      ownerId: saveOwner,
      definition: "Todo",
      declaration: "save",
      key,
      callableId: "Todo#save",
      ref: opaqueRef<[], string>(),
    });
    const remove = runtime.projectInvocation({
      ownerId: deleteOwner,
      definition: "Todo",
      declaration: "delete",
      key,
      callableId: "Todo#delete",
      ref: opaqueRef<[], string>(),
    });
    save.run();
    remove.run();

    expect(runtime.disposeOwner(saveOwner)).toEqual([]);
    expect(transport.calls[0]!.input.signal.aborted).toBe(true);
    expect(transport.calls[1]!.input.signal.aborted).toBe(false);
    expect(remove.disposed).toBe(false);
    expect(remove.state).toMatchObject({ status: "pending" });
    expect(
      runtime.ledger.all({
        actionId: "Todo#delete",
        instanceKey: key,
        mode: "exact",
      }),
    ).toHaveLength(1);
    expect(
      runtime.ledger.all({
        actionId: "Todo#save",
        instanceKey: key,
        mode: "exact",
      }),
    ).toEqual([]);
  });

  it("drops oversized retained inputs even when a pending ceiling wins refusal precedence", () => {
    const oversized = "x".repeat(SUBMISSION_LEDGER_LIMITS.argsBytes + 1);
    const key = { chain: ["root"] } as const;
    const direct = new SubmissionLedger().create({
      ownerId: "oversized-owner",
      occurrenceId: "Todo#save@root",
      actionId: "Todo#save",
      instanceKey: key,
      decoderPin: "pin",
      args: [oversized],
    });
    expect(direct).toMatchObject({
      accepted: false,
      record: { status: "failed", input: [], fault: { code: "KST_ACTION_ARGUMENTS_TOO_LARGE" } },
    });

    const ledger = new SubmissionLedger();
    for (let index = 0; index < SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction; index += 1) {
      expect(
        ledger.create({
          ownerId: "full-owner",
          occurrenceId: "Todo#save@root",
          actionId: "Todo#save",
          instanceKey: key,
          decoderPin: "pin",
          args: [index],
        }).accepted,
      ).toBe(true);
    }
    const pendingWins = ledger.create({
      ownerId: "full-owner",
      occurrenceId: "Todo#save@root",
      actionId: "Todo#save",
      instanceKey: key,
      decoderPin: "pin",
      args: [oversized],
    });
    expect(pendingWins).toMatchObject({
      accepted: false,
      record: {
        status: "failed",
        input: [],
        fault: { code: "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED" },
      },
    });

    for (const record of [direct.record, pendingWins.record]) {
      const encoded = encodeTransportTuple(record.input);
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) continue;
      expect(new TextEncoder().encode(encoded.encoded).byteLength).toBeLessThanOrEqual(
        SUBMISSION_LEDGER_LIMITS.argsBytes,
      );
    }
  });

  it("selects subtree records by raw key segments and isolates siblings, roots, disposal, and replacement", () => {
    const ledger = new SubmissionLedger();
    const rootScope = Object.freeze({});
    const otherRootScope = Object.freeze({});
    const replacementScope = Object.freeze({});
    const parent = { chain: ["root", "List"], scope: rootScope } as const;
    const row = {
      chain: ["root", "List", "Show:open", "For:todos[row-a]", "Forwarded", "Editor"],
      scope: rootScope,
    } as const;
    const sibling = { chain: ["root", "Toolbar"], scope: rootScope } as const;
    const renderedPrefixSibling = {
      chain: ["root", "Listicle"],
      scope: rootScope,
    } as const;
    const otherRoot = { chain: ["root", "List"], scope: otherRootScope } as const;
    const replacement = { chain: [...row.chain], scope: replacementScope } as const;
    const create = (instanceKey: InstanceKey) =>
      ledger.create({
        ownerId: instanceKey.chain.join("/"),
        occurrenceId: `save@${instanceKey.chain.join("/")}`,
        actionId: "Editor#save",
        instanceKey,
        decoderPin: `pin:${instanceKey.chain.at(-1)}`,
        args: [instanceKey.chain.at(-1)],
      });

    create(row);
    create(otherRoot);
    create(renderedPrefixSibling);
    expect(
      ledger.all({ actionId: "Editor#save", instanceKey: parent, mode: "descendants" }),
    ).toHaveLength(1);
    expect(
      ledger.pending({ actionId: "Editor#save", instanceKey: parent, mode: "descendants" }),
    ).toBe(true);
    expect(
      ledger.all({ actionId: "Editor#save", instanceKey: sibling, mode: "descendants" }),
    ).toEqual([]);
    expect(
      ledger.all({
        actionId: "Editor#save",
        instanceKey: renderedPrefixSibling,
        mode: "exact",
      }),
    ).toHaveLength(1);

    ledger.disposeScope(parent);
    expect(
      ledger.all({ actionId: "Editor#save", instanceKey: parent, mode: "descendants" }),
    ).toEqual([]);
    create(replacement);
    expect(
      ledger.all({ actionId: "Editor#save", instanceKey: replacement, mode: "exact" }),
    ).toHaveLength(1);
    expect(ledger.all({ actionId: "Editor#save", instanceKey: row, mode: "exact" })).toEqual([]);
  });

  it("retains per-record decoder pins and evicts oldest terminal records without reordering", () => {
    const ledger = new SubmissionLedger();
    const key = { chain: ["root"], scope: Object.freeze({}) } as const;
    for (let index = 0; index <= SUBMISSION_LEDGER_LIMITS.terminalPerOwnerAction; index += 1) {
      const created = ledger.create({
        ownerId: "owner",
        occurrenceId: "Todo#save@root",
        actionId: "Todo#save",
        instanceKey: key,
        decoderPin: `pin:${index}`,
        args: [index],
      });
      expect(created.accepted).toBe(true);
      const invocationId = hostInvocationId(`inv:terminal:${index}`);
      ledger.correlate(created.record.id, invocationId);
      ledger.settleSucceeded(created.record.id, invocationId, index);
    }
    const records = ledger.all({ actionId: "Todo#save", instanceKey: key, mode: "exact" });
    expect(records).toHaveLength(SUBMISSION_LEDGER_LIMITS.terminalPerOwnerAction);
    expect(records[0]).toMatchObject({ input: [1], decoderPin: "pin:1", result: 1 });
    expect(records.at(-1)).toMatchObject({
      input: [SUBMISSION_LEDGER_LIMITS.terminalPerOwnerAction],
      decoderPin: `pin:${SUBMISSION_LEDGER_LIMITS.terminalPerOwnerAction}`,
    });
  });

  // This is the deliberate 4,096-record session-bound stress case: 4.46 s
  // alone and 6.40 s in the full lane on 2026-08-06. The explicit budget is
  // assertion work headroom, not a scheduling pin.
  it("keeps pending and terminal bounds independent when all session ceilings coincide", () => {
    const ledger = new SubmissionLedger();
    const scope = Object.freeze({});
    const create = (index: number, actionPrefix: string) =>
      ledger.create({
        ownerId: `owner:${index}`,
        occurrenceId: `${actionPrefix}:${index}`,
        actionId: `${actionPrefix}:${index}`,
        instanceKey: { chain: [actionPrefix, String(index)], scope },
        decoderPin: `pin:${index}`,
        args: [index],
      });

    for (let index = 0; index < SUBMISSION_LEDGER_LIMITS.terminalPerSession; index += 1) {
      const created = create(index, "terminal");
      const invocationId = hostInvocationId(`inv:session-terminal:${index}`);
      ledger.correlate(created.record.id, invocationId);
      ledger.settleSucceeded(created.record.id, invocationId, index);
    }
    for (let index = 0; index < SUBMISSION_LEDGER_LIMITS.pendingPerSession; index += 1) {
      expect(create(index, "pending").accepted).toBe(true);
    }
    const refused = create(SUBMISSION_LEDGER_LIMITS.pendingPerSession, "pending");
    expect(refused).toMatchObject({
      accepted: false,
      record: { status: "failed", fault: { code: "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED" } },
    });
    expect(refused.record).not.toHaveProperty("invocationId");
    expect(
      ledger.all({
        actionId: "terminal:0",
        instanceKey: { chain: ["terminal", "0"], scope },
        mode: "exact",
      }),
    ).toEqual([]);
    expect(
      ledger.all({
        actionId: `terminal:${SUBMISSION_LEDGER_LIMITS.terminalPerSession - 1}`,
        instanceKey: {
          chain: ["terminal", String(SUBMISSION_LEDGER_LIMITS.terminalPerSession - 1)],
          scope,
        },
        mode: "exact",
      }),
    ).toHaveLength(1);
  }, 30_000);

  it("invoke.host-identity-freshness: refuses a replayed host identity before a later fresh call", async () => {
    const { runtime, transport, door, diagnostics } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "delete",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });

    handle.run("a");
    transport.acceptCall(0, hostInvocationId("inv:first"));
    await turn();
    transport.succeed(0, { ok: true });
    await turn();
    door.drain();
    expect(handle.state).toMatchObject({
      status: "succeeded",
      invocationId: "inv:first",
    });

    handle.run("a");
    expect(transport.calls).toHaveLength(2);
    transport.acceptCall(1, hostInvocationId("inv:first"));
    await turn();
    expect(handle.state).toMatchObject({ status: "pending", input: ["a"] });
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
        fault: "system",
        params: expect.objectContaining({
          invocationId: "inv:first",
          phase: "accept",
        }),
        repair: expect.objectContaining({
          id: "report-system-fault",
        }),
      }),
    );

    handle.run("a");
    expect(transport.calls).toHaveLength(3);
    transport.acceptCall(2, hostInvocationId("inv:second"));
    await turn();
    expect(handle.state).toMatchObject({
      status: "pending",
      invocationId: "inv:second",
    });
    expect(handle.state).not.toMatchObject({ invocationId: "inv:first" });
  });

  it("domain alternatives settle succeeded with no diagnostic and never throw into the semantic handler", async () => {
    const { runtime, transport, door, diagnostics } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "rename",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true } | { ok: false; reason: "not-found" }>(),
    });
    let handlerContinued = false;
    const semanticHandler = () => {
      handle.run("missing");
      handlerContinued = true;
    };

    expect(semanticHandler).not.toThrow();
    expect(handlerContinued).toBe(true);
    transport.acceptCall(0, hostInvocationId("inv:domain"));
    await turn();
    transport.succeed(0, { ok: false, reason: "not-found" });
    await turn();
    expect(() => door.drain()).not.toThrow();

    expect(handle.state).toMatchObject({
      status: "succeeded",
      result: { ok: false, reason: "not-found" },
      invocationId: "inv:domain",
    });
    expect(diagnostics).toEqual([]);
  });

  it("passes a typed pre-accept refusal through unchanged instead of silently succeeding or throwing", async () => {
    const { runtime, transport, diagnostics } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "rename",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });
    const received: unknown[] = [];
    handle.onStateChange((state) => received.push(state));
    const refusal = Object.freeze({
      ok: false as const,
      code: "KST_SERVER_OPERATION_INPUT_REFUSED" as const,
      fault: "user" as const,
      message: "server-operation argument refusal",
      repair: Object.freeze({
        id: "correct-server-operation-input" as const,
        params: Object.freeze({
          reason: "argument-contract-mismatch",
          path: Object.freeze(["0"]),
        }),
      }),
    });

    expect(() => handle.run("bad")).not.toThrow();
    transport.refuseCall(0, refusal);
    await turn();

    expect(handle.state).toMatchObject({
      status: "failed",
      input: ["bad"],
      fault: refusal,
    });
    expect(handle.state).not.toHaveProperty("invocationId");
    expect(received.map((state) => (state as { status: string }).status)).toEqual([
      "pending",
      "failed",
    ]);
    expect(transport.accepted).toEqual([]);
    expect(diagnostics).toEqual([refusal]);
  });

  it("invoke.sanitized-fault: publishes only the closed public fault and typed repair", async () => {
    const { runtime, transport, door, diagnostics } = await runtimeHarness(
      new ManagedResourceRegistry(),
    );
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "delete",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });
    const fault = Object.freeze({
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const,
      fault: "system" as const,
      message: "durable invocation system invariant",
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          phase: "recover" as const,
          invocationId: "inv:fault",
        }),
      }),
    });

    handle.run("a");
    transport.acceptCall(0, hostInvocationId("inv:fault"));
    await turn();
    transport.fail(0, fault);
    await turn();
    door.drain();

    expect(handle.state).toMatchObject({
      status: "failed",
      input: ["a"],
      invocationId: "inv:fault",
      fault,
    });
    expect(JSON.stringify(handle.state)).not.toMatch(/stack|provider|password|tenant/i);
    expect(diagnostics).toEqual([]);
  });

  it("queues settlement through the runtime execution door instead of mutating during the firing transaction", async () => {
    const { runtime, transport, door } = await runtimeHarness(new ManagedResourceRegistry());
    const key = { chain: ["root"] } as const;
    const handle = runtime.projectInvocation({
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "toggle",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });

    handle.run("a");
    transport.acceptCall(0, hostInvocationId("inv:queued"));
    await turn();
    transport.succeed(0, { ok: true });
    await turn();

    expect(door.queued).toHaveLength(1);
    expect(handle.state.status).toBe("pending");
    door.drain();
    expect(handle.state.status).toBe("succeeded");
  });

  it("the invocation transport constructor strips authority fields and occurrence object width before calling the injected port", async () => {
    const { createInvocationTransportPort } = await loadInvocationTransport();
    const delivered: unknown[] = [];
    const accept: Parameters<typeof createInvocationTransportPort>[0] = async (input) => {
      delivered.push(input);
      return {
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "pre-accept transport/session infrastructure refusal",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      };
    };

    const port = createInvocationTransportPort(accept);
    const widerInput = {
      callableId: "app.todo.toggle",
      occurrence: {
        ownerId: "Todo",
        declaration: "toggle",
        instanceChain: "row:client-controlled",
      },
      ref: opaqueRef<readonly [string], { ok: true }>(),
      args: ["a"] as const,
      signal: new AbortController().signal,
      tenant: "client-tenant",
      principal: "client-principal",
      credential: "client-credential",
      invocationId: "client-id",
      owner: "client-owner",
      program: "client-program",
      version: "client-version",
    };

    await port.accept(widerInput);

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).not.toBe(widerInput);
    expect(Reflect.ownKeys(delivered[0] as object).sort()).toEqual([
      "args",
      "callableId",
      "occurrence",
      "ref",
      "signal",
    ]);
    expect((delivered[0] as { occurrence: unknown }).occurrence).toEqual({
      ownerId: "Todo",
      declaration: "toggle",
    });
  });

  it("attachment does not reuse a no-ref handle when a genuine ref is supplied, or the reverse", async () => {
    // Final re-review axis A, EXECUTED: the first `matches` accepted a
    // one-sided ref, so a production handle (no ref) was reused when a later
    // projection supplied a genuine mint, and the supplied mint was silently
    // ignored. Production never sets a ref and the same-realm fixture always
    // does, so the two regimes must not share a handle. Mutation: restore the
    // `this.ref === undefined || ref === undefined || …` form and this fails.
    const InvocationRuntime = await loadInvocationRuntime();
    const transport = new ManualInvocationTransport();
    const diagnostics: InvocationDiagnostic[] = [];
    const runtime = new InvocationRuntime({
      transport,
      resources: new ManagedResourceRegistry(),
      executionDoor: { enqueueAction: () => true },
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    const key = { chain: ["root"] } as const;
    const base = {
      ownerId: instanceScopedId("Todo", "owner", key),
      definition: "Todo",
      declaration: "toggle",
      key,
      callableId: "test-callable",
    } as const;

    const production = runtime.projectInvocation({ ...base });
    production.run();
    expect(production.state).toMatchObject({ status: "pending" });

    const withRef = runtime.projectInvocation({
      ...base,
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });

    expect(withRef).not.toBe(production);
    expect(production.state).toMatchObject({ status: "pending" });
    expect(
      runtime.ledger.all({
        actionId: "test-callable",
        instanceKey: key,
        mode: "exact",
      }),
    ).toHaveLength(1);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
        params: expect.objectContaining({ phase: "attach" }),
      }),
    );
  });

  it("a refused settlement enqueue disposes only the poisoned occurrence, never a mid-flight sibling", async () => {
    // FINAL panel axis B, EXECUTED: `settlementEnqueueFailed` called
    // `disposeOwner`, so one occurrence that could not re-enter the door tore
    // down every declaration under that owner — including a healthy sibling
    // already holding its own host-minted identity, whose settlement then never
    // presented. Mutation: restore `disposeOwner` here and this test fails on
    // `sibling.disposed`.
    const InvocationRuntime = await loadInvocationRuntime();
    const transport = new ManualInvocationTransport();
    const diagnostics: InvocationDiagnostic[] = [];
    const resources = new ManagedResourceRegistry();
    let admit = true;
    const door = new QueuedExecutionDoor();
    const runtime = new InvocationRuntime({
      transport,
      resources,
      executionDoor: {
        enqueueAction: (action: () => void) => (admit ? door.enqueueAction(action) : false),
      },
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    const key = { chain: ["root"] } as const;
    const ownerId = instanceScopedId("Todo", "owner", key);
    const base = {
      ownerId,
      definition: "Todo",
      key,
      callableId: "test-callable",
    } as const;
    const poisoned = runtime.projectInvocation({
      ...base,
      declaration: "toggle",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });
    const sibling = runtime.projectInvocation({
      ...base,
      declaration: "rename",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });

    poisoned.run("a");
    transport.acceptCall(0, hostInvocationId("inv:toggle"));
    sibling.run("b");
    transport.acceptCall(1, hostInvocationId("inv:rename"));
    await turn();

    // The sibling is mid-flight and healthy under its own accepted identity.
    expect(sibling.state).toMatchObject({
      status: "pending",
      invocationId: "inv:rename",
      input: ["b"],
    });

    admit = false;
    transport.succeed(0, { ok: true });
    await turn();

    expect(poisoned.disposed).toBe(true);
    expect(sibling.disposed).toBe(false);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
        params: expect.objectContaining({
          occurrence: poisoned.occurrenceId,
          phase: "settlement-enqueue",
        }),
      }),
    );

    // And the sibling can still settle, which is the whole point.
    admit = true;
    transport.succeed(1, { ok: true });
    await turn();
    door.drain();
    expect(sibling.state).toMatchObject({
      status: "succeeded",
      invocationId: "inv:rename",
      input: ["b"],
      result: { ok: true },
    });
  });

  it("a throwing resource release still disposes the handle it was releasing", async () => {
    // FINAL panel axis C, EXECUTED: the registry's cleanup callback is what
    // calls `handle.dispose()`, so a release that threw before reaching it left
    // the handle live with its token already dropped and no owner entry to
    // recover it from. Mutation: drop the `if (!handle.disposed) handle.dispose()`
    // re-assertion and this test fails.
    const InvocationRuntime = await loadInvocationRuntime();
    const transport = new ManualInvocationTransport();
    const diagnostics: InvocationDiagnostic[] = [];
    const resources = new ManagedResourceRegistry();
    const runtime = new InvocationRuntime({
      transport,
      resources,
      executionDoor: { enqueueAction: () => true },
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    const key = { chain: ["root"] } as const;
    const ownerId = instanceScopedId("Todo", "owner", key);
    const handle = runtime.projectInvocation({
      ownerId,
      definition: "Todo",
      declaration: "toggle",
      key,
      callableId: "test-callable",
      ref: opaqueRef<[todoId: string], { ok: true }>(),
    });

    // The registry throws BEFORE running the registered cleanup, so the callback
    // that would have called `handle.dispose()` never runs. That is the case
    // axis C described; a mock that releases first and then throws proves
    // nothing, because the cleanup has already disposed the handle by then.
    vi.spyOn(resources, "release").mockImplementation(() => {
      throw new Error("registry release exploded before the cleanup ran");
    });

    runtime.disposeOwner(ownerId);

    expect(handle.disposed).toBe(true);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
        params: expect.objectContaining({ owner: ownerId, phase: "dispose" }),
      }),
    );
  });

  it.each(["resolved", "rejected"] as const)(
    "a refused %s settlement enqueue emits KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN and detaches the poisoned owner occurrence",
    async (settlementArm) => {
      const InvocationRuntime = await loadInvocationRuntime();
      const transport = new ManualInvocationTransport();
      const diagnostics: InvocationDiagnostic[] = [];
      const resources = new ManagedResourceRegistry();
      const foreignCleanup = vi.fn();
      const runtime = new InvocationRuntime({
        transport,
        resources,
        executionDoor: {
          enqueueAction: () => false,
        },
        onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      });
      const key = { chain: ["root"] } as const;
      const input = {
        ownerId: instanceScopedId("Todo", "owner", key),
        definition: "Todo",
        declaration: "toggle",
        key,
        callableId: "test-callable",
        ref: opaqueRef<[todoId: string], { ok: true }>(),
      };
      resources.register(input.ownerId, "release", foreignCleanup);
      const poisoned = runtime.projectInvocation(input);

      poisoned.run("a");
      transport.acceptCall(0, hostInvocationId("inv:enqueue-refused"));
      await turn();
      if (settlementArm === "resolved") {
        transport.succeed(0, { ok: true });
      } else {
        transport.rejectSettlement(0);
      }
      await turn();

      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
          fault: "system",
          params: expect.objectContaining({
            owner: input.ownerId,
            occurrence: poisoned.occurrenceId,
            invocationId: "inv:enqueue-refused",
            phase: "settlement-enqueue",
          }),
          repair: expect.objectContaining({
            id: "report-system-fault",
          }),
        }),
      );
      expect(poisoned.disposed).toBe(true);
      expect(runtime.projectInvocation(input).state).toMatchObject({
        status: "pending",
        invocationId: "inv:enqueue-refused",
      });
      expect(foreignCleanup).not.toHaveBeenCalled();
      expect(resources.live()).toContainEqual({
        owner: input.ownerId,
        kind: "release",
      });
      expect(resources.releaseOwner(input.ownerId)).toEqual([]);
      expect(foreignCleanup).toHaveBeenCalledTimes(1);
    },
  );

  it.skip("HRD-067 · arguments are snapshotted at the transport strip, not aliased into the capability", async () => {
    const { createInvocationTransportPort } = await loadInvocationTransport();
    const delivered: Array<{
      readonly args: readonly [{ title: string }];
    }> = [];
    const port = createInvocationTransportPort(async (input) => {
      delivered.push(
        input as unknown as {
          readonly args: readonly [{ title: string }];
        },
      );
      return {
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "pre-accept transport/session infrastructure refusal",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      };
    });
    const args: [{ title: string }] = [{ title: "before" }];

    await port.accept({
      callableId: "app.todo.rename",
      occurrence: {
        ownerId: "Todo",
        declaration: "rename",
      },
      ref: opaqueRef<readonly [{ title: string }], { ok: true }>(),
      args,
      signal: new AbortController().signal,
    });
    args[0].title = "after";

    expect(delivered[0]!.args).not.toBe(args);
    expect(delivered[0]!.args).toEqual([{ title: "before" }]);
  });

  it.skip("adversarial note: a settlement changed between validation and projection must fail closed as KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN", () => {
    // Deferred to a dev-admission mutation pass; this row records the
    // between-guard-and-effect case without enumerating payload spellings.
  });
});
