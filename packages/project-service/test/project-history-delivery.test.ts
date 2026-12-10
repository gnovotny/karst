import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import { createCoreAuthoringSurfaceDefinition } from "@karst/authoring-surface/agent-protocol-core";
import { parseHistoryReadV1 } from "@karst/authoring-surface/project-history-contract";
import { projectionFor } from "@karst/authoring-surface/final-authoring-surface";
import { createProjectHistoryService } from "../src/project-history.js";
import { createProjectDeliveryStatusObservation } from "../src/status.js";
import type { ProjectAcceptedHeadDeliveryStatus } from "../src/control-protocol.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";

const latest = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
};
const successor = {
  acceptedRevisionId: `apr2_b3:${"c".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"d".repeat(32)}` as const,
};
const head = {
  sessionId: "session",
  walEpoch: "epoch",
  seq: 1,
  projectId: `npr2_b3:${"e".repeat(32)}` as const,
};
const pending: ProjectAcceptedHeadDeliveryStatus = {
  kind: "pending",
  ...latest,
  acceptedHead: head,
  stage: "lifecycle-pending",
};
const diagnostic = {
  code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
  fault: "user" as const,
  message: "Activation failed",
  repair: { id: "report-system-fault", params: { phase: "activation" } },
};
const held: ProjectAcceptedHeadDeliveryStatus = { ...pending, kind: "held", diagnostic };
const served: ProjectAcceptedHeadDeliveryStatus = { kind: "served", ...latest, acceptedHead: head };
const close: Array<() => void> = [];
afterEach(() => {
  for (const dispose of close.splice(0)) dispose();
  vi.useRealTimers();
});

async function fixture() {
  let accepted = latest;
  let delivery: ProjectAcceptedHeadDeliveryStatus = pending;
  const observers = new Set<() => void>();
  const read = vi.fn(async () => ({ delivery }));
  const useAuthoring = vi.fn();
  const service = await createProjectHistoryService({
    history: {
      readViewSelection: async () => ({ mode: "latest", generation: 0 }),
      accepted: () => accepted,
      revisionShortLength: () => 7,
    } as unknown as NativeAcceptedProjectHistory,
    workspace: {} as Parameters<typeof createProjectHistoryService>[0]["workspace"],
    activate: vi.fn(),
    useAuthoring,
    status: read,
    subscribeStatus: (listener) => {
      observers.add(listener);
      return () => {
        observers.delete(listener);
      };
    },
  });
  close.push(() => service.close());
  const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
    history: service.history,
  });
  const status = (waitForDeliveryMs?: number) =>
    surface.call(
      "read_history",
      {
        query: {
          kind: "status",
          ...(waitForDeliveryMs === undefined ? {} : { waitForDeliveryMs }),
        },
      },
      { revision: 1, invocationId: `ati1_b3:${"f".repeat(32)}`, transport: "program-direct" },
    );
  return {
    service,
    status,
    read,
    observers,
    useAuthoring,
    publish(next: ProjectAcceptedHeadDeliveryStatus, nextAccepted = accepted) {
      accepted = nextAccepted;
      delivery = next;
      for (const observer of observers) observer();
    },
  };
}

describe("bounded delivery observation", () => {
  it.each([served, held])(
    "one status request waits for pending delivery to become $kind",
    async (terminal) => {
      const f = await fixture();
      let settled = false;
      const result = f.status(30_000).then((value) => {
        settled = true;
        return value;
      });
      await vi.waitFor(() => expect(f.read).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      f.publish(terminal);
      expect(await result).toMatchObject({
        outcome: "served",
        value: { latest, project: { delivery: terminal } },
      });
      expect(f.observers.size).toBe(0);
      expect(f.useAuthoring).not.toHaveBeenCalled();
    },
  );

  it("leaves ordinary reads immediate and returns pending at the requested deadline", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    expect(await f.status()).toMatchObject({ value: { project: { delivery: pending } } });
    expect(f.observers.size).toBe(0);
    const result = f.status(50);
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toMatchObject({ value: { latest, project: { delivery: pending } } });
    expect(f.observers.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns the successor's fresh status without claiming the waited revision was served", async () => {
    const f = await fixture();
    const result = f.status(30_000);
    await vi.waitFor(() => expect(f.read).toHaveBeenCalledOnce());
    const moved = { ...pending, ...successor, acceptedHead: { ...head, seq: 2 } };
    f.publish(moved, successor);
    expect(await result).toMatchObject({
      value: { latest: successor, project: { delivery: moved } },
    });
    expect(f.observers.size).toBe(0);
  });

  it("does not lose a settlement notification during an asynchronous status read", async () => {
    const f = await fixture();
    f.read.mockImplementationOnce(async () => {
      f.publish(served);
      return { delivery: pending };
    });
    expect(await f.status(30_000)).toMatchObject({ value: { project: { delivery: served } } });
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.observers.size).toBe(0);
  });

  it("releases pending observers and timers on service close", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    const result = f.status(30_000);
    await vi.advanceTimersByTimeAsync(0);
    f.service.close();
    expect(await result).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_INTERNAL_FAULT",
          message: "Project history service closed while observing delivery.",
        },
      ],
    });
    expect(f.observers.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds the wait option and restricts it to status reads", () => {
    for (const waitForDeliveryMs of [-1, 0.5, 30_001, "30", null]) {
      expect(() => parseHistoryReadV1({ kind: "status", waitForDeliveryMs })).toThrow();
    }
    expect(() => parseHistoryReadV1({ kind: "revisions", waitForDeliveryMs: 1 })).toThrow();
  });
});

describe("held delivery observations", () => {
  const event: ProjectActivityEventV1 = {
    kind: "delivery-held",
    acceptedRecordId: latest.acceptedRecordId,
    revision: head.seq,
    stage: "lifecycle-pending",
    diagnostic,
  };
  it("projects only the exact pending occurrence, retaining diagnostic fault and repair", () => {
    const observation = createProjectDeliveryStatusObservation();
    observation.observe(event);
    expect(observation.project(pending)).toEqual(held);
    for (const other of [
      served,
      { ...pending, ...successor },
      { ...pending, acceptedHead: { ...head, seq: 2 } },
    ]) {
      expect(observation.project(other)).toBe(other);
    }
  });
  it.each(["delivery-started", "delivery-step", "serving"] as const)(
    "clears the matching hold on %s",
    (kind) => {
      const observation = createProjectDeliveryStatusObservation();
      observation.observe(event);
      const step = kind === "delivery-step" ? { step: "application-active" } : {};
      observation.observe({
        kind,
        acceptedRecordId: successor.acceptedRecordId,
        ...step,
      } as ProjectActivityEventV1);
      expect(observation.project(pending)).toEqual(held);
      observation.observe({
        kind,
        acceptedRecordId: latest.acceptedRecordId,
        ...step,
      } as ProjectActivityEventV1);
      expect(observation.project(pending)).toEqual(pending);
    },
  );
  it.each(["serving", "delivery-started"] as const)(
    "keeps a refused promotion's hold past its own serving and over served, until the next %s",
    (next) => {
      const observation = createProjectDeliveryStatusObservation();
      const refused = { epoch: "promotion-epoch", seq: 4 };
      observation.observe({ ...event, stage: "promotion-pending", refusedPromotion: refused });
      const servingOf = (seq: number) =>
        ({
          kind: "serving",
          acceptedRecordId: latest.acceptedRecordId,
          revision: head.seq,
          promotionCursor: { epoch: refused.epoch, seq },
        }) as ProjectActivityEventV1;
      // The refused promotion's own `serving` (a reply that crossed before the refusal) and a
      // lifecycle step leave it: pages still run the release before it.
      observation.observe(servingOf(4));
      observation.observe({
        kind: "delivery-step",
        acceptedRecordId: latest.acceptedRecordId,
        revision: head.seq,
        step: "application-active",
        elapsedMs: 1,
      });
      const refusedHeld = { ...held, stage: "promotion-pending" };
      expect(observation.project(pending)).toEqual(refusedHeld);
      expect(observation.project(served)).toEqual(refusedHeld);
      observation.observe(
        next === "serving"
          ? servingOf(5)
          : {
              kind: next,
              acceptedRecordId: latest.acceptedRecordId,
              acceptedRevisionId: latest.acceptedRevisionId,
              revision: head.seq,
              shortLength: 7,
            },
      );
      expect(observation.project(pending)).toBe(pending);
      expect(observation.project(served)).toBe(served);
    },
  );

  it("keeps a late refusal of one promotion apart from another revision's hold", () => {
    const observation = createProjectDeliveryStatusObservation();
    const later: ProjectAcceptedHeadDeliveryStatus = { ...pending, ...successor };
    observation.observe({ ...event, ...successor });
    // A refusal of the earlier record's promotion arrives after the later record's hold.
    observation.observe({
      ...event,
      stage: "promotion-pending",
      refusedPromotion: { epoch: "promotion-epoch", seq: 4 },
    });
    expect(observation.project(later)).toEqual({ ...held, ...successor });
    expect(observation.project(served)).toEqual({ ...held, stage: "promotion-pending" });
  });

  it("keeps a hold across a step that completes an earlier stage of the same occurrence", () => {
    // The folder step settles after the lifecycle hold and resolves nothing.
    const observation = createProjectDeliveryStatusObservation();
    observation.observe(event);
    for (const step of ["source-synchronized", "published"] as const) {
      observation.observe({
        kind: "delivery-step",
        acceptedRecordId: latest.acceptedRecordId,
        revision: head.seq,
        step,
        elapsedMs: 1,
      });
      expect(observation.project(pending)).toEqual(held);
    }
  });
});
