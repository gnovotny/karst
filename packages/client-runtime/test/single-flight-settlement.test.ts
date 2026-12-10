import { describe, expect, it } from "vitest";

import {
  createQueryRuntime,
  queryVersionId,
  type QueryContract,
  type QueryScopeId,
  type QueryProducerRequest,
  type QueryProducerSink,
} from "@karst/server-operation/query";
import { InvocationRuntime } from "../src/invocation-runtime";
import { ManagedResourceRegistry } from "../src/managed-resources";
import {
  ManualInvocationTransport,
  QueuedExecutionDoor,
  hostInvocationId,
  turn,
} from "./invocation-fixtures";
import type { InvocationId } from "@karst/server-operation";
import { settleSingleFlightSubmission, SubmissionLedger } from "../src/index";

describe("single-flight submission settlement", () => {
  it("installs every committed query snapshot before settling the submission", () => {
    const queryRuntime = createQueryRuntime({
      producer: {
        open: () => Object.freeze({ dispose: () => undefined }),
      },
    });
    const contract: QueryContract<readonly [string], readonly string[]> = Object.freeze({
      versionId: queryVersionId("tasks.by-owner.v1"),
      arguments: Object.freeze({
        elements: Object.freeze([{ kind: "string" as const }]),
      }),
      result: Object.freeze({
        kind: "array" as const,
        element: Object.freeze({ kind: "string" as const }),
      }),
    });
    const opened = queryRuntime.openBinding<readonly string[]>({
      owner: "TaskList@app",
      occurrence: "tasks",
    });
    if (!opened.ok) throw new Error("query binding must open");
    opened.binding.select({
      contract,
      arguments: ["me"],
      scope: Object.freeze({}) as QueryScopeId,
    });
    const target = opened.binding.captureSnapshotTarget();
    if (target === undefined) throw new Error("query target must be captured");

    const terminalQueryStates: string[] = [];
    const ledger = new SubmissionLedger({
      terminal: () => terminalQueryStates.push(opened.binding.state().status),
    });
    const created = ledger.create({
      ownerId: "TaskList@app",
      occurrenceId: "save",
      actionId: "tasks.save",
      instanceKey: Object.freeze({ chain: Object.freeze(["app"]) }),
      decoderPin: "tasks.save.v1",
      args: Object.freeze(["me"]),
    });
    if (!created.accepted) throw new Error("submission must be accepted");
    const invocationId = "inv:single-flight:1" as InvocationId;
    ledger.correlate(created.record.id, invocationId);

    const settled = settleSingleFlightSubmission({
      ledger,
      queries: queryRuntime,
      submissionId: created.record.id,
      invocationId,
      actionId: "tasks.save",
      result: Object.freeze({ ok: true }),
      snapshots: Object.freeze([
        Object.freeze({
          target,
          value: Object.freeze(["committed"]),
        }),
      ]),
    });

    expect(settled).toMatchObject({ status: "settled" });
    expect(opened.binding.value()).toEqual(["committed"]);
    expect(terminalQueryStates).toEqual(["ready"]);
  });

  it("leaves the submission live when its query snapshot generation was superseded", () => {
    const queryRuntime = createQueryRuntime({
      producer: {
        open: () => Object.freeze({ dispose: () => undefined }),
      },
    });
    const contract: QueryContract<readonly [string], readonly string[]> = Object.freeze({
      versionId: queryVersionId("tasks.by-owner.v1"),
      arguments: Object.freeze({
        elements: Object.freeze([{ kind: "string" as const }]),
      }),
      result: Object.freeze({
        kind: "array" as const,
        element: Object.freeze({ kind: "string" as const }),
      }),
    });
    const opened = queryRuntime.openBinding<readonly string[]>({
      owner: "TaskList@app",
      occurrence: "tasks",
    });
    if (!opened.ok) throw new Error("query binding must open");
    opened.binding.select({
      contract,
      arguments: ["me"],
      scope: Object.freeze({}) as QueryScopeId,
    });
    const oldTarget = opened.binding.captureSnapshotTarget();
    if (oldTarget === undefined) throw new Error("old target must be captured");
    expect(opened.binding.refetch()).toBe(true);

    const terminals: string[] = [];
    const ledger = new SubmissionLedger({
      terminal: (record) => terminals.push(record.status),
    });
    const instanceKey = Object.freeze({ chain: Object.freeze(["app"]) });
    const created = ledger.create({
      ownerId: "TaskList@app",
      occurrenceId: "save",
      actionId: "tasks.save",
      instanceKey,
      decoderPin: "tasks.save.v1",
      args: Object.freeze(["me"]),
    });
    if (!created.accepted) throw new Error("submission must be accepted");
    const invocationId = "inv:single-flight:stale" as InvocationId;
    ledger.correlate(created.record.id, invocationId);

    const settled = settleSingleFlightSubmission({
      ledger,
      queries: queryRuntime,
      submissionId: created.record.id,
      invocationId,
      actionId: "tasks.save",
      result: Object.freeze({ ok: true }),
      snapshots: Object.freeze([
        Object.freeze({
          target: oldTarget,
          value: Object.freeze(["old"]),
        }),
      ]),
    });

    expect(settled).toEqual({
      status: "awaiting-query",
      snapshots: [{ status: "superseded" }],
    });
    expect(terminals).toEqual([]);
    expect(
      ledger.latest({
        actionId: "tasks.save",
        instanceKey,
        mode: "exact",
        occurrenceId: "save",
      }).status,
    ).toBe("pending");
  });
});

describe("single-flight settlement after its view departed", () => {
  const contract: QueryContract<readonly [string], readonly string[]> = Object.freeze({
    versionId: queryVersionId("tasks.by-owner.v1"),
    arguments: Object.freeze({ elements: Object.freeze([{ kind: "string" as const }]) }),
    result: Object.freeze({
      kind: "array" as const,
      element: Object.freeze({ kind: "string" as const }),
    }),
  });
  const scope = Object.freeze({}) as QueryScopeId;
  const submission = (ledger: SubmissionLedger, invocationId: InvocationId) => {
    const created = ledger.create({
      ownerId: "Layout@app",
      occurrenceId: "save",
      actionId: "tasks.save",
      instanceKey: Object.freeze({ chain: Object.freeze(["app"]) }),
      decoderPin: "tasks.save.v1",
      args: Object.freeze(["me"]),
    });
    if (!created.accepted) throw new Error("submission must be accepted");
    ledger.correlate(created.record.id, invocationId);
    return created.record.id;
  };

  it("settles the durable outcome when a covered view left and refetches its live successor", () => {
    const opens: string[] = [];
    const queryRuntime = createQueryRuntime({
      producer: {
        open: (request) => {
          opens.push(request.encodedArguments);
          return Object.freeze({ dispose: () => undefined });
        },
      },
    });
    const open = (owner: string, argument: string) => {
      const opened = queryRuntime.openBinding<readonly string[]>({ owner, occurrence: "tasks" });
      if (!opened.ok) throw new Error("query binding must open");
      opened.binding.select({ contract, arguments: [argument], scope });
      return opened.binding;
    };
    // The action captured the leaf's view (a leaf read and a shared layout read) before dispatch.
    const layout = open("Layout@app", "me");
    const leaf = open("Leaf@app", "leaf");
    const leafTarget = leaf.captureSnapshotTarget()!;
    const layoutTarget = layout.captureSnapshotTarget()!;
    // Navigation disposed the leaf before the action response arrived; a new leaf then mounted
    // the same query afresh.
    leaf.dispose();
    const successor = open("Leaf@app#2", "leaf");
    const successorReads = () => opens.filter((encoded) => encoded === opens[1]).length;
    expect(successorReads()).toBe(2);

    const terminals: string[] = [];
    const ledger = new SubmissionLedger({ terminal: (record) => terminals.push(record.status) });
    const invocationId = "inv:single-flight:departed" as InvocationId;
    const id = submission(ledger, invocationId);
    const settled = settleSingleFlightSubmission({
      ledger,
      queries: queryRuntime,
      submissionId: id,
      invocationId,
      actionId: "tasks.save",
      result: Object.freeze({ ok: true }),
      snapshots: Object.freeze([
        Object.freeze({ target: leafTarget, value: Object.freeze(["committed"]) }),
        Object.freeze({ target: layoutTarget, value: Object.freeze(["committed"]) }),
      ]),
    });
    // The departed view's coverage is obsolete; the durable success still settles.
    expect(settled).toMatchObject({
      status: "settled",
      snapshots: [{ status: "departed" }, { status: "installed" }],
    });
    expect(terminals).toEqual(["succeeded"]);
    expect(layout.value()).toEqual(["committed"]);
    // The departed response value never reaches the successor view of the same query; the
    // successor, mounted outside a navigation, reads again so it cannot keep pre-commit data.
    expect(successor.value()).toBeUndefined();
    expect(successorReads()).toBe(3);
    expect(opens.filter((encoded) => encoded !== opens[1])).toHaveLength(1);
  });

  it("refetches a live successor whose own refetch opened before the commit", () => {
    let opens = 0;
    const queryRuntime = createQueryRuntime({
      producer: {
        open: () => {
          opens += 1;
          return Object.freeze({ dispose: () => undefined });
        },
      },
    });
    const open = (owner: string) => {
      const opened = queryRuntime.openBinding<readonly string[]>({ owner, occurrence: "tasks" });
      if (!opened.ok) throw new Error("query binding must open");
      opened.binding.select({ contract, arguments: ["leaf"], scope });
      return opened.binding;
    };
    const leaf = open("Leaf@app");
    const target = leaf.captureSnapshotTarget()!;
    leaf.dispose();
    const successor = open("Leaf@app#2");
    // A refetch of the successor is in flight; its read may predate the commit.
    expect(successor.refetch()).toBe(true);
    const before = opens;
    const ledger = new SubmissionLedger({});
    const invocationId = "inv:single-flight:in-flight" as InvocationId;
    const id = submission(ledger, invocationId);
    expect(
      settleSingleFlightSubmission({
        ledger,
        queries: queryRuntime,
        submissionId: id,
        invocationId,
        actionId: "tasks.save",
        result: Object.freeze({ ok: true }),
        snapshots: Object.freeze([Object.freeze({ target, value: Object.freeze(["committed"]) })]),
      }),
    ).toMatchObject({ status: "settled", snapshots: [{ status: "departed" }] });
    expect(opens).toBe(before + 1);
  });

  it("refetches nothing when no live view of the departed key remains", () => {
    let opens = 0;
    const queryRuntime = createQueryRuntime({
      producer: {
        open: () => {
          opens += 1;
          return Object.freeze({ dispose: () => undefined });
        },
      },
    });
    const opened = queryRuntime.openBinding<readonly string[]>({
      owner: "Leaf@app",
      occurrence: "tasks",
    });
    if (!opened.ok) throw new Error("query binding must open");
    opened.binding.select({ contract, arguments: ["leaf"], scope });
    const target = opened.binding.captureSnapshotTarget()!;
    opened.binding.dispose();
    const ledger = new SubmissionLedger({});
    const invocationId = "inv:single-flight:gone" as InvocationId;
    const id = submission(ledger, invocationId);
    expect(
      settleSingleFlightSubmission({
        ledger,
        queries: queryRuntime,
        submissionId: id,
        invocationId,
        actionId: "tasks.save",
        result: Object.freeze({ ok: true }),
        snapshots: Object.freeze([Object.freeze({ target, value: Object.freeze(["committed"]) })]),
      }),
    ).toMatchObject({ status: "settled", snapshots: [{ status: "departed" }] });
    expect(opens).toBe(1);
  });

  it("a retired scope fences its snapshot and refuses delayed completion", async () => {
    const queryRuntime = createQueryRuntime({
      producer: { open: () => Object.freeze({ dispose: () => undefined }) },
    });
    const opened = queryRuntime.openBinding<readonly string[]>({
      owner: "Leaf@app",
      occurrence: "tasks",
    });
    if (!opened.ok) throw new Error("query binding must open");
    opened.binding.select({ contract, arguments: ["me"], scope });
    const target = opened.binding.captureSnapshotTarget()!;
    queryRuntime.retireScope(scope);
    const ledger = new SubmissionLedger({});
    const invocationId = "inv:single-flight:retired" as InvocationId;
    const id = submission(ledger, invocationId);
    const settled = settleSingleFlightSubmission({
      ledger,
      queries: queryRuntime,
      submissionId: id,
      invocationId,
      actionId: "tasks.save",
      result: Object.freeze({ ok: true }),
      snapshots: Object.freeze([Object.freeze({ target, value: Object.freeze(["committed"]) })]),
    });
    expect(settled).toEqual({ status: "awaiting-query", snapshots: [{ status: "superseded" }] });
    await turn();
    expect(ledger.record(id)).toMatchObject({
      status: "failed",
      fault: { code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" },
    });
  });
});

describe("native action completion after live refresh wins the response race", () => {
  it.each(["ready", "failed"] as const)(
    "completes the exact action after post-commit queries become %s",
    async (queryOutcome) => {
      const reads: Array<{ request: QueryProducerRequest; sink: QueryProducerSink }> = [];
      const queries = createQueryRuntime({
        producer: {
          open(request, sink) {
            reads.push({ request, sink });
            return { dispose() {} };
          },
        },
      });
      const contract: QueryContract = {
        versionId: queryVersionId("tasks.v1"),
        arguments: { elements: [{ kind: "string" }] },
        result: { kind: "array", element: { kind: "string" } },
      };
      const scope = Object.freeze({}) as QueryScopeId;
      const bindings = ["tasks", "count"].map((name) => {
        const opened = queries.openBinding({ owner: "App", occurrence: name });
        if (!opened.ok) throw new Error("binding refused");
        opened.binding.select({ contract, arguments: [name], scope });
        return opened.binding;
      });
      const snapshots = bindings.map((binding) => ({
        target: binding.captureSnapshotTarget()!,
        value: ["action response"],
      }));
      const publish = (index: number, value: readonly string[]) => {
        const { request, sink } = reads[index]!;
        sink.publish({
          type: "snapshot",
          generation: request.generation,
          authority: "server-committed",
          completeness: "complete",
          value,
        });
      };
      // Both reads advance while the operation is in flight. Neither generation
      // is proof that the operation's commit was visible to its database read.
      bindings.forEach((binding) => binding.refetch());
      const transport = new ManualInvocationTransport();
      const door = new QueuedExecutionDoor();
      const runtime = new InvocationRuntime({
        transport,
        resources: new ManagedResourceRegistry(),
        executionDoor: door,
        onDiagnostic: () => undefined,
        settleSucceeded(input) {
          const settled = settleSingleFlightSubmission({ ...input, queries, snapshots });
          if (settled.status === "settled" || settled.status === "failed") return settled.record;
          if (settled.status === "refused") {
            return input.ledger.settleFailed(input.submissionId, input.invocationId, settled.fault);
          }
          return input.ledger.pendingSettlement(input.submissionId, input.invocationId);
        },
      });
      const results: unknown[] = [];
      const action = runtime.invoke(
        {
          ownerId: "App",
          definition: "App",
          declaration: "add",
          key: { chain: ["app"] },
          callableId: "tasks.add",
        },
        "new task",
      );
      void action.then(
        (value) => results.push(value),
        (fault) => results.push({ fault }),
      );
      transport.acceptCall(0, hostInvocationId("inv:refresh-race"));
      await turn();
      transport.succeed(0, { id: "created" });
      await turn();
      door.drain();
      expect(results).toEqual([]);
      expect(reads).toHaveLength(6);
      expect(reads.slice(4).every(({ request }) => request.afterCommit === true)).toBe(true);
      // Results from the pre-commit reads cannot unlock the action.
      publish(2, ["before"]);
      publish(3, ["before"]);
      door.drain();
      await turn();
      expect(results).toEqual([]);
      publish(4, ["new task"]);
      door.drain();
      await turn();
      expect(results).toEqual([]);
      if (queryOutcome === "ready") publish(5, ["one"]);
      else
        reads[5]!.sink.publish({
          type: "failure",
          generation: reads[5]!.request.generation,
          failure: {
            code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
            fault: "system",
            message: "query unavailable",
            retryable: true,
          },
        });
      await turn();
      expect(results).toEqual([]);
      door.drain();
      await turn();
      if (queryOutcome === "ready") {
        expect(results).toEqual([{ id: "created" }]);
        expect(bindings.map((binding) => binding.value())).toEqual([["new task"], ["one"]]);
        await expect(action).resolves.toEqual({ id: "created" });
      } else {
        await expect(action).rejects.toMatchObject({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" });
        const record = runtime.ledger.all({
          actionId: "tasks.add",
          instanceKey: { chain: ["app"] },
          mode: "exact",
        })[0]!;
        expect(record).toMatchObject({
          status: "failed",
          committed: { result: { id: "created" } },
        });
        expect(runtime.drainFailureFeed()).toEqual([
          expect.objectContaining({
            commit: "committed",
            rollback: "not-required",
            code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          }),
        ]);
      }
      runtime.dispose();
      queries.shutdown();
    },
  );
  it.each(["depart", "retire", "fail", "dispose"] as const)(
    "finishes or detaches the pending continuation when its query lifecycle changes: %s",
    async (change) => {
      const reads: Array<{ request: QueryProducerRequest; sink: QueryProducerSink }> = [];
      const queries = createQueryRuntime({
        producer: {
          open(request, sink) {
            reads.push({ request, sink });
            return { dispose() {} };
          },
        },
      });
      const scope = Object.freeze({}) as QueryScopeId;
      const opened = queries.openBinding({ owner: "App", occurrence: "tasks" });
      if (!opened.ok) throw new Error("binding refused");
      opened.binding.select({
        scope,
        arguments: [],
        contract: {
          versionId: queryVersionId("tasks.v1"),
          arguments: { elements: [] },
          result: { kind: "array", element: { kind: "string" } },
        },
      });
      const target = opened.binding.captureSnapshotTarget()!;
      opened.binding.refetch();
      const terminals: string[] = [];
      const ledger = new SubmissionLedger({ terminal: (record) => terminals.push(record.status) });
      const instanceKey = { chain: ["app"] };
      const created = ledger.create({
        ownerId: "App",
        occurrenceId: "add",
        actionId: "tasks.add",
        instanceKey,
        decoderPin: "tasks.add.v1",
        args: [],
      });
      if (!created.accepted) throw new Error("submission refused");
      const invocationId = hostInvocationId(`inv:${change}`);
      ledger.correlate(created.record.id, invocationId);
      expect(
        settleSingleFlightSubmission({
          ledger,
          queries,
          submissionId: created.record.id,
          invocationId,
          actionId: "tasks.add",
          result: "committed",
          snapshots: [{ target, value: ["new task"] }],
        }).status,
      ).toBe("awaiting-query");
      const recovery = reads.at(-1)!;
      expect(recovery.request.afterCommit).toBe(true);
      if (change === "depart") opened.binding.dispose();
      if (change === "retire") queries.retireScope(scope);
      if (change === "fail")
        recovery.sink.publish({
          type: "failure",
          generation: recovery.request.generation,
          failure: {
            code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
            fault: "system",
            message: "read failed",
            retryable: true,
          },
        });
      if (change === "dispose") ledger.disposeScope(instanceKey, "tasks.add");
      await turn();
      expect(terminals).toEqual(
        change === "dispose" ? [] : [change === "depart" ? "succeeded" : "failed"],
      );
      // A late producer callback cannot revive a detached submission or settle twice.
      recovery.sink.publish({
        type: "snapshot",
        generation: recovery.request.generation,
        authority: "server-committed",
        completeness: "complete",
        value: ["new task"],
      });
      await turn();
      expect(terminals).toEqual(
        change === "dispose" ? [] : [change === "depart" ? "succeeded" : "failed"],
      );
      queries.shutdown();
    },
  );

  it("resolves overlapping native calls from their own delayed terminal records", async () => {
    const transport = new ManualInvocationTransport();
    const door = new QueuedExecutionDoor();
    const completions: Array<() => void> = [];
    const runtime = new InvocationRuntime({
      transport,
      executionDoor: door,
      resources: new ManagedResourceRegistry(),
      onDiagnostic: () => undefined,
      settleSucceeded(input) {
        completions.push(() =>
          input.ledger.settleSucceeded(input.submissionId, input.invocationId, input.result),
        );
        return input.ledger.pendingSettlement(input.submissionId, input.invocationId);
      },
    });
    const input = {
      ownerId: "App",
      definition: "App",
      declaration: "add",
      key: { chain: ["app"] },
      callableId: "tasks.add",
    };
    const results: unknown[] = [];
    void runtime.invoke(input, "first").then((value) => results.push(value));
    void runtime.invoke(input, "second").then((value) => results.push(value));
    transport.acceptCall(0, hostInvocationId("inv:first"));
    transport.acceptCall(1, hostInvocationId("inv:second"));
    await turn();
    transport.succeed(0, "first result");
    transport.succeed(1, "second result");
    await turn();
    door.drain();
    completions[1]!();
    await turn();
    expect(results).toEqual(["second result"]);
    completions[0]!();
    await turn();
    expect(results).toEqual(["second result", "first result"]);
    completions[0]!();
    await turn();
    expect(results).toHaveLength(2);
    expect(transport.calls).toHaveLength(2);
    runtime.dispose();
  });
});
