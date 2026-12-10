import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AcceptedProjectRevisionV3 } from "../../authoring/src/project-revision-values.js";
import {
  ANSWERED_TAIL_STALL_MS,
  createAcceptedDeliveryRetryV1,
  createAnsweredDeliveriesV1,
  inspectWorkspaceDiagnostic,
  withPendingDeliveryDiagnostic,
} from "../src/accepted-delivery-retry.js";
import { createHistoryWorkspaceCoordinator } from "../src/history-workspace-coordinator.js";
import type { FinalAuthoringDeliveryV1 } from "../src/project-authoring-invocation.js";

describe("workspace diagnostic rendering", () => {
  it("reports the observation gap reason through the existing host failure contract", () => {
    const diagnostic = inspectWorkspaceDiagnostic("/project", {
      kind: "cold-required",
      reason: "observation-gap",
      work: { mode: "warm" },
    });
    expect(diagnostic).toEqual({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      message:
        "KST_PROJECT_HOST_OPERATION_FAILED: project foundation host operation failed (session-state-failed) at /project: cold-required (observation-gap)",
      repair: {
        id: "report-system-fault",
        params: { component: "project-foundation", reason: "session-state-failed" },
      },
    });
  });

  it("names an uncoded outcome instead of printing [object Object]", () => {
    expect(
      inspectWorkspaceDiagnostic("/project", { kind: "transient-failure", reason: "file-io" }),
    ).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      message:
        "KST_PROJECT_HOST_OPERATION_FAILED: project foundation host operation failed (session-state-failed) at /project: transient-failure (file-io)",
    });
    expect(inspectWorkspaceDiagnostic("/project", { ok: false }).message).toContain('{"ok":false}');
  });

  it("preserves a coded diagnostic and its typed repair", () => {
    const diagnostic = {
      code: "KST_SOURCE_INSTALL_HELD",
      fault: "user" as const,
      message: "accepted source plan no longer matches saved bytes",
      repair: {
        id: "apply-source-plan-manually",
        params: {
          component: "project-source-installation",
          path: "src/App.tsx",
          reason: "new-plan-required",
        },
      },
    };
    expect(inspectWorkspaceDiagnostic("/project", diagnostic)).toEqual(diagnostic);
  });
});

const head = { sessionId: "session", walEpoch: "epoch", seq: 2, projectId: "npr2_b3:3" };
const revision = (digit: string) =>
  Object.freeze({
    acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
    head,
    deliveryIntentId: `pdi4_b3:${digit.repeat(32)}`,
  }) as never as AcceptedProjectRevisionV3;
const [A, B] = [revision("1"), revision("2")];
const SERVED = Object.freeze({
  sourceSynchronization: { kind: "not-applicable" },
  application: { kind: "active", acceptedHead: head },
  servedPromotion: { kind: "served", acceptedHead: head },
}) as never as FinalAuthoringDeliveryV1;
const HELD = (disposition?: "permanent") =>
  Object.freeze({
    sourceSynchronization: { kind: "not-applicable" },
    application: {
      kind: "held",
      diagnostics: [
        {
          code: "KST_TEST_UNKNOWN",
          fault: "system",
          message: "held",
          candidateDisposition: disposition,
        },
      ],
    },
    servedPromotion: { kind: "none" },
  }) as never as FinalAuthoringDeliveryV1;

/**
 * A scheduler over a history whose delivery record is `state.record`, pending
 * until a delivery serves it. `answer` answers each delivery (default: served).
 */
function retryFixture(answer: (accepted: AcceptedProjectRevisionV3) => FinalAuthoringDeliveryV1) {
  const state = { record: A, pending: true, active: true };
  const permit = vi.fn(async () => true);
  const deliver = vi.fn(async (accepted: AcceptedProjectRevisionV3) => {
    const next = answer(accepted);
    if (next === SERVED) state.pending = false;
    return next;
  });
  const superseded = vi.fn(async () => undefined);
  const retry = createAcceptedDeliveryRetryV1({
    history: {
      deliveryStatus: () => ({
        kind: state.pending ? "pending" : "complete",
        accepted: state.record,
      }),
      permitPermanentDeliverySupersession: permit,
    } as never,
    root: "/project",
    deliver,
    active: () => state.active,
    superseded,
  });
  /** After `ms` more fake milliseconds, `calls` deliveries have started. */
  const after = async (ms: number, calls: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    expect(deliver).toHaveBeenCalledTimes(calls);
  };
  /** The next delivery answers once the returned release runs. */
  const holdNext = () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    deliver.mockImplementationOnce(async (accepted) => (await released, answer(accepted)));
    return () => release();
  };
  return { state, retry, deliver, permit, superseded, after, holdNext };
}
function answers(...results: FinalAuthoringDeliveryV1[]) {
  return () => results.shift() ?? SERVED;
}
const codes = (rows: readonly { readonly code: string }[]) => rows.map((row) => row.code);

describe("accepted delivery retry scheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers the pending revision at once, then retries with doubling backoff capped at 30 s until served", async () => {
    const f = retryFixture(answers(HELD(), HELD(), HELD(), HELD(), HELD()));
    f.retry.observe();
    await f.after(0, 1);
    expect(f.deliver).toHaveBeenCalledWith(A);
    expect(codes(f.retry.diagnostics)).toEqual(["KST_TEST_UNKNOWN"]);
    for (const [step, delay] of [5_000, 10_000, 20_000, 30_000, 30_000].entries()) {
      // Repeated observations of the same pending delivery neither deliver early nor twice.
      f.retry.observe();
      f.retry.observe();
      await f.after(delay - 1, step + 1);
      await f.after(1, step + 2);
    }
    // The sixth delivery served it: nothing is armed again.
    expect(f.retry.diagnostics).toEqual([]);
    await f.after(120_000, 6);
  });

  it("starts no attempt while inactive, lets an elapsed retry lapse, and delivers at once when observed active", async () => {
    const f = retryFixture(answers(HELD(), HELD()));
    f.state.active = false;
    f.retry.observe();
    f.retry.settled(A, HELD());
    await f.after(60_000, 0);
    f.state.active = true;
    f.retry.observe();
    await f.after(0, 1);
    // An agent starts writing while the retry is armed: it elapses without an attempt.
    f.state.active = false;
    await f.after(60_000, 1);
    f.state.active = true;
    f.retry.observe();
    await f.after(0, 2);
    await f.after(10_000, 3);
  });

  it("arms a retry for a delivery that settled held or threw, never for one that settled served", async () => {
    const f = retryFixture(answers());
    // Settled served while its record is still pending (a running or newer
    // delivery owns it): nothing is re-entered.
    f.retry.settled(A, SERVED);
    await f.after(60_000, 0);
    f.retry.settled(A, HELD());
    await f.after(4_999, 0);
    await f.after(1, 1);
    f.state.pending = true;
    f.retry.settled(A, null);
    await f.after(4_999, 1);
    await f.after(1, 2);
  });

  it("cancels an armed retry; the next observation delivers at once and restarts the backoff", async () => {
    const f = retryFixture(answers(HELD(), HELD(), HELD()));
    f.retry.observe();
    await f.after(5_000, 2);
    f.retry.cancel();
    await f.after(60_000, 2);
    f.retry.observe();
    await f.after(0, 3);
    await f.after(4_999, 3);
    await f.after(1, 4);
  });

  it("cancels the old selector's retry and diagnostics when another becomes pending, and starts its own backoff", async () => {
    const f = retryFixture(() => HELD());
    f.retry.observe();
    await f.after(5_000, 2);
    f.state.record = B;
    expect(f.retry.diagnostics).toEqual([]);
    f.retry.observe();
    await f.after(0, 3);
    await f.after(4_999, 3);
    await f.after(1, 4);
    expect(f.deliver.mock.calls.map(([accepted]) => accepted)).toEqual([A, A, B, B]);
  });

  it("arms nothing for an attempt that settles after its record stopped being pending", async () => {
    const f = retryFixture(() => ((f.state.record = B), HELD()));
    f.retry.observe();
    await f.after(60_000, 1);
    f.retry.observe();
    await f.after(0, 2);
    expect(f.deliver.mock.calls.map(([accepted]) => accepted)).toEqual([A, B]);
  });

  it("ignores a settlement of a revision that is no longer the pending one, keeping the head's armed retry", async () => {
    const f = retryFixture(() => HELD());
    f.state.record = B;
    f.retry.observe();
    await f.after(0, 1);
    // A's late settlement (a delivery that waited behind B's commit) arrives held.
    f.retry.settled(A, HELD());
    f.retry.settled(A, null);
    f.retry.settled(A, HELD("permanent"));
    await f.after(4_999, 1);
    await f.after(1, 2);
    expect(f.deliver.mock.calls.map(([accepted]) => accepted)).toEqual([B, B]);
    expect(f.permit).not.toHaveBeenCalled();
  });

  it("never retries a permanent refusal, and delivers the revision that supersedes it", async () => {
    // The older revision is refused for good; the newer one is held with no disposition.
    const f = retryFixture((accepted) => HELD(accepted === A ? "permanent" : undefined));
    f.retry.observe();
    await f.after(120_000, 1);
    f.retry.observe();
    f.retry.settled(A, HELD());
    await f.after(120_000, 1);
    expect(f.permit).toHaveBeenCalledExactlyOnceWith({
      acceptedRevisionId: A.acceptedRevisionId,
      acceptedRecordId: A.acceptedRecordId,
      deliveryIntentId: A.deliveryIntentId,
    });
    expect(f.superseded).toHaveBeenCalledOnce();
    expect(codes(f.retry.diagnostics)).toEqual(["KST_TEST_UNKNOWN"]);
    // A newer accepted revision becomes the delivery record and its own delivery settles held.
    f.state.record = B;
    f.retry.settled(B, HELD());
    await f.after(4_999, 1);
    await f.after(1, 2);
    // Held with no disposition: the retry is armed again, at the next backoff step.
    await f.after(10_000, 3);
    expect(f.deliver.mock.calls.map(([accepted]) => accepted)).toEqual([A, B, B]);
    expect(f.permit).toHaveBeenCalledOnce();
  });

  it("holds an initial permanent delivery, even once active, until an explicit retry delivers it", async () => {
    const f = retryFixture(answers());
    f.state.active = false;
    f.retry.settled(A, HELD("permanent"));
    f.state.active = true;
    f.retry.observe();
    await f.after(120_000, 0);
    expect(f.permit).toHaveBeenCalledOnce();
    await expect(f.retry.retry(A)).resolves.toBe(SERVED);
    expect(f.deliver).toHaveBeenCalledExactlyOnceWith(A);
  });

  it("starts no second attempt for a selector in flight, and arms the backoff when an explicit retry settles held", async () => {
    const f = retryFixture(answers(HELD()));
    const release = f.holdNext();
    const explicit = f.retry.retry(A);
    f.retry.observe();
    f.retry.settled(A, null);
    await f.after(60_000, 1);
    release();
    await expect(explicit).resolves.toEqual(HELD());
    await f.after(4_999, 1);
    await f.after(1, 2);
  });

  it("clears the armed retry on close, and starts nothing afterwards, not even an attempt queued before", async () => {
    const f = retryFixture(answers(HELD()));
    f.retry.observe();
    await f.after(0, 1);
    expect(vi.getTimerCount()).toBe(1);
    f.retry.close();
    expect(vi.getTimerCount()).toBe(0);
    f.retry.observe();
    f.retry.settled(A, null);
    await f.after(600_000, 1);

    // A newer record is observed while an attempt runs, so its attempt queues behind it.
    const g = retryFixture(answers(HELD()));
    const release = g.holdNext();
    g.retry.observe();
    await g.after(0, 1);
    g.state.record = B;
    g.retry.observe();
    g.retry.close();
    release();
    await g.retry.idle();
    expect(g.deliver).toHaveBeenCalledExactlyOnceWith(A);
  });
});

describe("answered delivery tails", () => {
  /** One answered delivery of `A` held in its tail until `finish` runs. */
  function answeredTail(answered = createAnsweredDeliveriesV1()) {
    let finish!: (error?: unknown) => void;
    const tail = new Promise<void>((resolve, reject) => {
      finish = (error) => (error === undefined ? resolve() : reject(error));
    });
    const replied = vi.fn();
    const delivering = answered.deliver(
      A.acceptedRecordId,
      async (serving) => {
        serving();
        await tail;
        return SERVED;
      },
      replied,
    );
    return { answered, delivering, replied, finish };
  }

  it("holds a record from `serving` until its delivery settles, and drains only then", async () => {
    const answered = createAnsweredDeliveriesV1();
    let reachServing!: () => void;
    const beforeServing = new Promise<void>((resolve) => (reachServing = resolve));
    let finish!: () => void;
    const tail = new Promise<void>((resolve) => (finish = resolve));
    const replied = vi.fn();
    const delivering = answered.deliver(
      A.acceptedRecordId,
      async (serving) => {
        await beforeServing;
        serving();
        await tail;
        return SERVED;
      },
      replied,
    );
    // Before `serving` the record is not in an answered tail: nothing has been answered yet.
    expect(answered.tailStartedAt(A.acceptedRecordId)).toBeUndefined();
    reachServing();
    await vi.waitFor(() => expect(replied).toHaveBeenCalledOnce());
    expect(answered.tailStartedAt(A.acceptedRecordId)).toBeTypeOf("number");
    expect(answered.tailStartedAt(B.acceptedRecordId)).toBeUndefined();
    let drained = false;
    void answered.drained().then(() => (drained = true));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    finish();
    await delivering;
    await vi.waitFor(() => expect(drained).toBe(true));
    expect(answered.tailStartedAt(A.acceptedRecordId)).toBeUndefined();
  });

  it("leaves a failed tail and drains, the failure staying with its delivery", async () => {
    const h = answeredTail();
    h.finish(new Error("activation row failed"));
    await expect(h.delivering).rejects.toThrow("activation row failed");
    await h.answered.drained();
    expect(h.answered.tailStartedAt(A.acceptedRecordId)).toBeUndefined();
  });

  it("reports KST_DELIVERY_PENDING for a pending record only once its answered tail ended or stalled", async () => {
    const history = { deliveryStatus: () => ({ kind: "pending" as const, accepted: A }) };
    const h = answeredTail();
    expect(codes(withPendingDeliveryDiagnostic(history, [], h.answered))).toEqual([]);
    const stalled = { tailStartedAt: () => performance.now() - ANSWERED_TAIL_STALL_MS };
    expect(codes(withPendingDeliveryDiagnostic(history, [], stalled))).toEqual([
      "KST_DELIVERY_PENDING",
    ]);
    h.finish();
    await h.delivering;
    expect(codes(withPendingDeliveryDiagnostic(history, [], h.answered))).toEqual([
      "KST_DELIVERY_PENDING",
    ]);
  });

  it("starts no redelivery for a writer released during the tail, and reports no KST_DELIVERY_PENDING there", async () => {
    // A Helm write ends its writer hold once the save answers at `serving`; the coordinator then
    // observes the still-pending record. The answered delivery is that record's only delivery.
    let complete = false;
    const history = {
      accepted: () => A,
      deliveryStatus: () => ({
        kind: complete ? ("complete" as const) : ("pending" as const),
        accepted: A,
      }),
      permitPermanentDeliverySupersession: vi.fn(async () => true),
    };
    const answered = createAnsweredDeliveriesV1();
    const onAccepted = vi.fn(async () => SERVED);
    const coordinator = createHistoryWorkspaceCoordinator({
      history: history as never,
      acceptedDelivery: { onAccepted, answered, projectRoot: "/project", restore: {} as never },
    });
    await coordinator.enterAgentWriter(async () => undefined);
    await coordinator.resumeDelivery();
    const h = answeredTail(answered);
    await vi.waitFor(() => expect(h.replied).toHaveBeenCalledOnce());
    await coordinator.leaveAgentWriter(() => true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onAccepted).not.toHaveBeenCalled();
    expect(codes(coordinator.diagnostics)).toEqual([]);
    complete = true;
    h.finish();
    coordinator.deliverySettled(A, await h.delivering);
    await coordinator.close();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it("arms a retry when the answered tail settles held", async () => {
    vi.useFakeTimers();
    try {
      const answered = createAnsweredDeliveriesV1();
      const deliver = vi.fn(async () => SERVED);
      const retry = createAcceptedDeliveryRetryV1({
        history: {
          deliveryStatus: () => ({ kind: "pending", accepted: A }),
          permitPermanentDeliverySupersession: vi.fn(async () => true),
        } as never,
        root: "/project",
        deliver,
        active: () => true,
        answered,
      });
      const h = answeredTail(answered);
      await vi.advanceTimersByTimeAsync(0);
      retry.observe();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(deliver).not.toHaveBeenCalled();
      h.finish();
      await h.delivering;
      retry.settled(A, HELD());
      await vi.advanceTimersByTimeAsync(5_000);
      expect(deliver).toHaveBeenCalledExactlyOnceWith(A);
      retry.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
