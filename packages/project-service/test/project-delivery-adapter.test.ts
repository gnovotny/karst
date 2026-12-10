import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  catalogRecordDigestV1,
  instanceMarkerBodyV1,
  joinCatalogRecordsFileV1,
  type CatalogRecordV1,
} from "@karst/nf-core";

const seams = vi.hoisted(() => ({
  retain: vi.fn(),
  candidate: vi.fn(),
}));

vi.mock("../src/publication-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/publication-store.js")>();
  return { ...actual, retainedProjectPublicationFromAcceptedRevision: seams.retain };
});

// Accepted installation material is history-issued; these tests hand the native step its source
// view (content hash by path and the bytes of one path) directly.
vi.mock("@karst/authoring/project-workspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/authoring/project-workspace")>()),
  acceptedNativeInstallationMaterialOfV1: (material: unknown) => material,
}));

vi.mock("../src/project-promotion.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/project-promotion.js")>();
  return { ...actual, projectPromotionCandidate: seams.candidate };
});

import type {
  ProjectPromotionAdvanceOptions,
  ProjectPromotionRecord,
} from "../src/project-promotion.js";
import type { ProjectActivityEventV1 } from "../src/activity.js";
import {
  createFinalProjectDeliveryPortV1,
  type CreateFinalProjectDeliveryPortV1Input,
  type FinalProjectDeliveryFaultsV1,
} from "../src/project-delivery-adapter.js";
import {
  createFinalNativeWorkspaceDeliveryV1,
  type FinalNativeWorkspaceDeliveryPortV1,
} from "../src/final-native-workspace-delivery.js";
import { createCatalogRecordsFileWriteBackV1 } from "../src/catalog-records-write-back.js";
import { createHistoricalProjectActivationPort } from "../src/project-historical-activation.js";
import { createHistoryWorkspaceCoordinator } from "../src/history-workspace-coordinator.js";
import { projectLifecycleFailure } from "../src/project-lifecycle.js";
import { projectPublicationHeld } from "../src/diagnostics.js";
import { createProjectDeliveryStatusObservation } from "../src/status.js";
import type { ProjectAcceptedHeadDeliveryStatus } from "../src/control-protocol.js";

const accepted = Object.freeze({
  revision: 2 as const,
  acceptedRevisionId: "apr2_b3:11111111111111111111111111111111" as const,
  acceptedRecordId: "aprr3_b3:22222222222222222222222222222222" as const,
  head: Object.freeze({
    sessionId: "session",
    walEpoch: "epoch",
    seq: 3,
    projectId: "npr2_b3:33333333333333333333333333333333" as const,
  }),
  deliveryIntentId: "pdi4_b3:44444444444444444444444444444444" as const,
});

const intent = Object.freeze({
  revision: 2 as const,
  intentId: accepted.deliveryIntentId,
  head: accepted.head,
  sourceManifestId: "sm1_b3:55555555555555555555555555555555" as const,
  projectAssetManifestId: "pam1_b3:66666666666666666666666666666666" as const,
  content: Object.freeze({ kind: "install-required" as const, expectedWorkspaceRevision: null }),
  normalizedProjectRevisionId: accepted.head.projectId,
  clientArtifactId: "b3:77777777777777777777777777777777" as const,
  serverArtifactId: "b3:88888888888888888888888888888888" as const,
  browserShellRuntimeId: "b3:99999999999999999999999999999999" as const,
  servingContractId: "b3:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const,
});

const publication = Object.freeze({
  receipt: Object.freeze({
    publicationRef: "pp1_b3:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    versionId: "b3:cccccccccccccccccccccccccccccccc",
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedHead: accepted.head,
    sourceOnly: Object.freeze({
      server: false,
      schema: false,
      database: false,
      zero: false,
      docker: false,
    }),
  }),
  checkpoint: Object.freeze({ revision: 6 }),
  material: Object.freeze({ files: Object.freeze([]) }),
});

const active = Object.freeze({
  publication: Object.freeze({
    publicationRef: publication.receipt.publicationRef,
    acceptedVersionId: publication.receipt.versionId,
  }),
  manifest: Object.freeze({
    generation: 4,
    manifestDigest: "b3:dddddddddddddddddddddddddddddddd",
    acceptedHead: accepted.head,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  }),
  readiness: Object.freeze({
    acceptedHead: accepted.head,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  }),
});

const promotedRecord = Object.freeze({
  promotionCursor: Object.freeze({ epoch: "promotion-epoch", seq: 7 }),
  acceptedHead: accepted.head,
  acceptedRevisionId: accepted.acceptedRevisionId,
  acceptedRecordId: accepted.acceptedRecordId,
  publicationReceipt: publication.receipt,
  lifecycle: Object.freeze({
    generation: active.manifest.generation,
    manifestDigest: active.manifest.manifestDigest,
  }),
});

function synchronizedNative(events: string[]): FinalNativeWorkspaceDeliveryPortV1 {
  return Object.freeze({
    deliver: vi.fn(
      async (
        value: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[0],
        _loaded: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[1],
        _signal: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[2],
        observeWork: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[3],
      ) => {
        events.push("source");
        observeWork(Object.freeze({ nativeAttempts: 1 }));
        return Object.freeze({
          sourceSynchronization: Object.freeze({
            kind: "synchronized" as const,
            acceptedHead: value.head,
          }),
          application: Object.freeze({ kind: "none" as const }),
          servedPromotion: Object.freeze({ kind: "none" as const }),
        });
      },
    ),
  });
}

function fixture(
  options: Readonly<{
    complete?: boolean;
    promotionHeld?: boolean;
    deliveryStatus?: "pending" | "complete";
    deliveryAccepted?: typeof accepted;
  }> = {},
) {
  const events: string[] = [];
  const loaded = {
    kind: "loaded" as const,
    value: accepted,
    material: {
      deliveryIntent: intent,
      nativeInstallation: Object.freeze({}) as never,
      sidecars: [],
      source: { files: [{ path: "src/App.tsx" }] },
      assets: { assets: [] },
    },
    work: { acceptedObjectsRead: 1 },
  };
  const history = {
    deliveryStatus: vi.fn(() =>
      Object.freeze({
        kind: options.deliveryStatus ?? "pending",
        accepted: options.deliveryAccepted ?? accepted,
      }),
    ),
    loadAcceptedRevision: vi.fn(async () => {
      events.push("load");
      return loaded;
    }),
    completeDelivery: vi.fn(async () => {
      events.push("complete");
      return options.complete !== false;
    }),
    revisionShortLength: () => 7,
    runIfCurrent: vi.fn(async (_selector, operation) =>
      Object.freeze({
        kind: "current" as const,
        value: await operation(),
      }),
    ),
  };
  const lifecycle = {
    reconcileAccepted: vi.fn(async () => {
      events.push("lifecycle");
      return {
        ok: true as const,
        kind: "active" as const,
        generation: 4,
        active,
        retirementPending: false,
      };
    }),
  };
  const promotions = {
    currentRecord: null as ProjectPromotionRecord | null,
    promote: vi.fn(async (_candidate: unknown, advance?: ProjectPromotionAdvanceOptions) => {
      events.push("promote");
      if (!options.promotionHeld) {
        advance?.beforeBroadcast?.(promotedRecord as never);
        advance?.onBroadcast?.(promotedRecord as never);
      }
      return options.promotionHeld === true
        ? {
            kind: "held" as const,
            diagnostic: {
              code: "KST_PROMOTION_STATE_FAILED",
              fault: "system" as const,
              message: "promotion held",
            },
          }
        : { kind: "active" as const, record: promotedRecord };
    }),
  };
  const nativeDelivery = synchronizedNative(events);
  const input = {
    history,
    nativeDelivery,
    lifecycle,
    promotions,
  } as unknown as CreateFinalProjectDeliveryPortV1Input;
  return { events, loaded, history, nativeDelivery, lifecycle, promotions, input };
}

/** One readable token per activity event, so ordering assertions stay exact. */
function activityTrace(rows: readonly ProjectActivityEventV1[]): readonly string[] {
  return rows.map((row) => {
    if (row.kind === "delivery-step") return `${row.kind}:${row.step}`;
    if (row.kind === "delivery-held") return `${row.kind}:${row.stage}:${row.diagnostic.code}`;
    return row.kind;
  });
}

beforeEach(() => {
  seams.retain.mockReset().mockResolvedValue(publication);
  seams.candidate.mockReset().mockResolvedValue(Object.freeze({ acceptedHead: accepted.head }));
});

describe("final accepted project delivery", () => {
  it("orders records once after broadcast", async () => {
    for (const mode of ["ordinary", "historical"] as const) {
      const value = fixture();
      const trace: string[] = [];
      const step = (name: string) =>
        vi.fn(async () => {
          trace.push(name);
        });
      const tail = {
        persist: step("lifecycle"),
        retire: step("retire"),
        waitForActivationRow: step("row"),
      };
      const reply = {
        ok: true,
        kind: "active",
        generation: 4,
        active,
        retirementPending: false,
        tail,
      };
      value.lifecycle.reconcileAccepted.mockResolvedValue(reply as never);
      const lifecycle = {
        ...value.input.lifecycle,
        reconcileHistorical: vi.fn(async () => reply),
        settleBroadcast: (_active: unknown, result: { broadcast: boolean }) => {
          if (result.broadcast) trace.push("broadcast");
        },
      };
      const promotions = {
        ...value.input.promotions,
        promoteSelection: value.promotions.promote,
      };
      value.history.completeDelivery.mockImplementation(async () => {
        trace.push("complete");
        return true;
      });
      if (mode === "historical") {
        const selection = {
          mode: "historical" as const,
          generation: 1,
          origin: { kind: "revision" as const },
          target: {
            acceptedRevisionId: accepted.acceptedRevisionId,
            acceptedRecordId: accepted.acceptedRecordId,
          },
        };
        const port = createHistoricalProjectActivationPort({
          history: { loadAcceptedRevision: async () => value.loaded },
          lifecycle,
          promotions,
          currentSelection: () => selection,
          latestAccepted: () => accepted,
          runIfCurrent: async (_selection: unknown, operation: () => Promise<unknown>) => ({
            kind: "current",
            value: await operation(),
          }),
          qualify: async () => ({ kind: "compatible" }),
        } as never);
        expect(await port.activate({ selection, target: selection.target })).toMatchObject({
          kind: "active",
        });
      } else {
        const port = createFinalProjectDeliveryPortV1({
          ...value.input,
          lifecycle,
          promotions,
        });
        expect(
          await port.deliver(accepted as never, new AbortController().signal, () => undefined),
        ).toMatchObject({ servedPromotion: { kind: "served" } });
      }
      expect(trace, mode).toEqual([
        "broadcast",
        "lifecycle",
        "retire",
        "row",
        ...(mode === "historical" ? [] : ["complete"]),
      ]);
      expect(tail.persist).toHaveBeenCalledOnce();
    }
  });

  it.each(["lifecycle", "retire", "row", "complete"] as const)(
    "serves and calls back before blocked %s tail and admits no second host command",
    async (stage) => {
      const value = fixture();
      let entered!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const step = (name: string) =>
        vi.fn(async () => {
          value.events.push(name);
          if (name === stage) {
            entered();
            await barrier;
          }
        });
      const tail = {
        persist: step("lifecycle"),
        retire: step("retire"),
        waitForActivationRow: step("row"),
      };
      value.lifecycle.reconcileAccepted.mockResolvedValue({
        ok: true,
        kind: "active",
        generation: 4,
        active,
        retirementPending: false,
        tail,
      } as never);
      const complete = step("complete");
      value.history.completeDelivery.mockImplementation(async () => {
        await complete();
        return true;
      });
      const port = createFinalProjectDeliveryPortV1({
        ...value.input,
        emit: (event) => {
          if (event.kind === "serving") value.events.push("serving");
        },
      });
      // The caller's `serving` callback (a write reply) runs before the tail, which keeps going.
      const serving = vi.fn(() => value.events.push("serving-callback"));
      const first = port.deliver(
        accepted as never,
        new AbortController().signal,
        () => undefined,
        undefined,
        serving,
      );
      await started;
      expect(serving).toHaveBeenCalledOnce();
      expect(value.events.indexOf("serving")).toBeLessThan(value.events.indexOf(stage));
      expect(value.events.indexOf("serving-callback")).toBeLessThan(value.events.indexOf(stage));
      expect(value.history.completeDelivery).toHaveBeenCalledTimes(stage === "complete" ? 1 : 0);
      const second = port.deliver(accepted as never, new AbortController().signal, () => undefined);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(value.lifecycle.reconcileAccepted).toHaveBeenCalledOnce();
      release();
      await Promise.all([first, second]);
      expect(value.lifecycle.reconcileAccepted).toHaveBeenCalledTimes(2);
      expect(
        value.events.slice(value.events.indexOf("serving"), value.events.indexOf("complete") + 1),
      ).toEqual(["serving", "serving-callback", "lifecycle", "retire", "row", "complete"]);
    },
  );

  it.each(["lifecycle", "retire", "row", "complete"] as const)(
    "holds a failed %s tail without automatic redelivery",
    async (stage) => {
      const value = fixture();
      const step = (name: string) =>
        vi.fn(async () => {
          value.events.push(name);
          if (name === stage)
            throw {
              code: "KST_PROMOTION_STATE_FAILED",
              fault: "system",
              message: "tail failed",
              repair: { id: "report-system-fault", params: { component: "tail" } },
            };
        });
      const tail = {
        persist: step("lifecycle"),
        retire: step("retire"),
        waitForActivationRow: step("row"),
      };
      value.lifecycle.reconcileAccepted.mockResolvedValue({
        ok: true,
        kind: "active",
        generation: 4,
        active,
        retirementPending: false,
        tail,
      } as never);
      value.history.completeDelivery.mockImplementation(async () => {
        await step("complete")();
        return true;
      });
      const held: unknown[] = [];
      const serving = vi.fn(() => value.events.push("serving-callback"));
      const result = await createFinalProjectDeliveryPortV1({
        ...value.input,
        emit: (event) => {
          if (event.kind === "delivery-held") held.push(event);
        },
      }).deliver(
        accepted as never,
        new AbortController().signal,
        () => undefined,
        undefined,
        serving,
      );
      // A write reply already returned at `serving`; the tail's failure is the delivery's hold.
      expect(serving).toHaveBeenCalledOnce();
      expect(value.events.indexOf("serving-callback")).toBeLessThan(value.events.indexOf(stage));
      expect(held).toMatchObject([
        { stage: "promotion-pending", diagnostic: { code: "KST_PROMOTION_STATE_FAILED" } },
      ]);
      expect(result.servedPromotion).toMatchObject({
        kind: "held",
        diagnostics: [
          {
            code: "KST_PROMOTION_STATE_FAILED",
            candidateDisposition: "permanent",
            repair: { params: { component: "tail" } },
          },
        ],
      });
      expect(tail.waitForActivationRow).toHaveBeenCalledOnce();
      if (stage !== "complete") expect(value.history.completeDelivery).not.toHaveBeenCalled();
      const onAccepted = vi.fn();
      const permitPermanentDeliverySupersession = vi.fn(async () => undefined);
      const coordinator = createHistoryWorkspaceCoordinator({
        history: {
          ...value.history,
          accepted: () => accepted,
          permitPermanentDeliverySupersession,
        } as never,
        acceptedDelivery: { projectRoot: "/project", onAccepted },
      });
      coordinator.deliverySettled(accepted as never, result);
      await coordinator.resumeDelivery();
      await coordinator.close();
      expect(onAccepted).not.toHaveBeenCalled();
      expect(permitPermanentDeliverySupersession).toHaveBeenCalledOnce();
    },
  );

  it("ends a reply naming another record held, promoting and completing nothing", async () => {
    const value = fixture();
    const row = vi.fn(async () => undefined);
    value.lifecycle.reconcileAccepted.mockResolvedValue({
      ok: true,
      kind: "active",
      generation: 4,
      active: { ...active, manifest: { ...active.manifest, acceptedRecordId: "wrong" } },
      retirementPending: false,
      tail: { persist: vi.fn(), retire: vi.fn(), waitForActivationRow: row },
    } as never);
    const port = createFinalProjectDeliveryPortV1(value.input);
    await expect(
      port.deliver(accepted as never, new AbortController().signal, () => undefined),
    ).resolves.toMatchObject({ servedPromotion: { kind: "held" } });
    // The reply was drained before the delivery ended.
    expect(row).toHaveBeenCalled();
    expect(value.promotions.promote).not.toHaveBeenCalled();
    expect(value.history.completeDelivery).not.toHaveBeenCalled();
  });

  it("serializes a historical selection after an ordinary delivery row acknowledgement", async () => {
    const value = fixture();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = {
      persist: vi.fn(),
      retire: vi.fn(),
      waitForActivationRow: vi.fn(async () => {
        entered();
        await barrier;
      }),
    };
    const reply = {
      ok: true,
      kind: "active",
      active,
      generation: 4,
      retirementPending: false,
      tail,
    };
    value.lifecycle.reconcileAccepted.mockResolvedValue(reply as never);
    const key = "ordinary-historical-row-order";
    const ordinary = createFinalProjectDeliveryPortV1({
      ...value.input,
      lifecycle: { ...value.input.lifecycle, deliveryKey: key },
    });
    const reconcileHistorical = vi.fn(async () => reply);
    const selection = {
      mode: "historical" as const,
      generation: 1,
      origin: { kind: "revision" as const },
      target: {
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      },
    };
    const historical = createHistoricalProjectActivationPort({
      history: { loadAcceptedRevision: async () => value.loaded },
      lifecycle: { deliveryKey: key, reconcileHistorical },
      promotions: { promoteSelection: value.promotions.promote },
      qualify: async () => ({ kind: "compatible" }),
      latestAccepted: () => accepted,
      currentSelection: () => selection,
      runIfCurrent: async (_selection: unknown, operation: () => Promise<unknown>) => ({
        kind: "current",
        value: await operation(),
      }),
    } as never);
    const first = ordinary.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    await started;
    const selected = historical.activate({ selection, target: selection.target });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reconcileHistorical).not.toHaveBeenCalled();
    release();
    await first;
    expect(await selected).toMatchObject({ kind: "active" });
    expect(reconcileHistorical).toHaveBeenCalledOnce();
    expect(tail.waitForActivationRow).toHaveBeenCalledTimes(2);
  });

  it("serves the exact publication while relaxed source synchronization is blocked", async () => {
    const value = fixture();
    let releaseSource!: () => void;
    const sourceBarrier = new Promise<void>((resolve) => {
      releaseSource = resolve;
    });
    const nativeDelivery: FinalNativeWorkspaceDeliveryPortV1 = Object.freeze({
      async deliver(current: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[0]) {
        value.events.push("source-started");
        await sourceBarrier;
        value.events.push("source-finished");
        return Object.freeze({
          sourceSynchronization: Object.freeze({
            kind: "synchronized" as const,
            acceptedHead: current.head,
          }),
          application: Object.freeze({ kind: "none" as const }),
          servedPromotion: Object.freeze({ kind: "none" as const }),
        });
      },
    });
    const activity: ProjectActivityEventV1[] = [];

    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery,
      emit: (event) => activity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result).toEqual({
      sourceSynchronization: { kind: "pending", acceptedHead: accepted.head },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    });
    expect(value.events).not.toContain("source-finished");
    expect(activityTrace(activity)).toEqual([
      "delivery-started",
      "delivery-step:published",
      "delivery-step:application-active",
      "serving",
    ]);
    expect(activity[0]).toEqual({
      kind: "delivery-started",
      revision: accepted.head.seq,
      acceptedRecordId: accepted.acceptedRecordId,
      acceptedRevisionId: accepted.acceptedRevisionId,
      shortLength: 7,
    });
    expect(activity[1]).toMatchObject({
      revision: accepted.head.seq,
      elapsedMs: expect.any(Number),
    });
    expect(activity[3]).toEqual({
      kind: "serving",
      revision: accepted.head.seq,
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      acceptedHead: accepted.head,
      publicationRef: publication.receipt.publicationRef,
      versionId: publication.receipt.versionId,
      promotionCursor: promotedRecord.promotionCursor,
    });

    // Relaxed native synchronization settles after `deliver` returned; its step
    // is reported once, where it settles.
    releaseSource();
    await sourceBarrier;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(activityTrace(activity).slice(4)).toEqual(["delivery-step:source-synchronized"]);
  });

  it("keeps strict serving behind exact source synchronization", async () => {
    const value = fixture();
    let releaseSource!: () => void;
    let sourceStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      sourceStarted = resolve;
    });
    const sourceBarrier = new Promise<void>((resolve) => {
      releaseSource = resolve;
    });
    const delivery = createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery: Object.freeze({
        async deliver(current: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[0]) {
          sourceStarted();
          await sourceBarrier;
          return Object.freeze({
            sourceSynchronization: Object.freeze({
              kind: "synchronized" as const,
              acceptedHead: current.head,
            }),
            application: Object.freeze({ kind: "none" as const }),
            servedPromotion: Object.freeze({ kind: "none" as const }),
          });
        },
      }),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    await started;
    expect(value.promotions.promote).not.toHaveBeenCalled();
    releaseSource();
    await expect(delivery).resolves.toMatchObject({ servedPromotion: { kind: "served" } });
  });

  // A folder save's delivery starts at acceptance, while the binding still settles the folder
  // acknowledgement; its source step queues behind that settlement. Publication does not wait for it.
  it("starts delivery while the folder acknowledgement settles and publishes beside it", async () => {
    const value = fixture();
    const activity: ProjectActivityEventV1[] = [];
    let settle!: () => void;
    const settlement = new Promise<void>((resolve) => {
      settle = resolve;
    });
    let sourceEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      sourceEntered = resolve;
    });
    const delivery = createFinalProjectDeliveryPortV1({
      ...value.input,
      emit: (event: ProjectActivityEventV1) => activity.push(event),
      nativeDelivery: Object.freeze({
        async deliver(current: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[0]) {
          sourceEntered();
          // The binding's queue: the source step runs once the acknowledgement settled.
          await settlement;
          return Object.freeze({
            sourceSynchronization: Object.freeze({
              kind: "synchronized" as const,
              acceptedHead: current.head,
            }),
            application: Object.freeze({ kind: "none" as const }),
            servedPromotion: Object.freeze({ kind: "none" as const }),
          });
        },
      }),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    await entered;
    expect(activityTrace(activity)[0]).toBe("delivery-started");
    await vi.waitFor(() => expect(seams.retain).toHaveBeenCalledOnce());
    settle();
    await expect(delivery).resolves.toMatchObject({ servedPromotion: { kind: "served" } });
    await vi.waitFor(() =>
      expect(activityTrace(activity)).toContain("delivery-step:source-synchronized"),
    );
    expect(activityTrace(activity)).toContain("serving");
  });

  it("answers held for a promotion serving refused, in reply and status, until the next promotion (G2)", async () => {
    const value = fixture();
    const activity: ProjectActivityEventV1[] = [];
    const status = createProjectDeliveryStatusObservation();
    const emit = (event: ProjectActivityEventV1) => {
      activity.push(event);
      status.observe(event);
    };
    const refusal = projectPublicationHeld(
      "serving refused promotion promotion-epoch 6",
      undefined,
      "crossing-mismatch",
    );
    value.promotions.promote.mockImplementationOnce(async (_candidate, advance) => {
      value.events.push("promote");
      advance?.beforeBroadcast?.(promotedRecord as never);
      // As in `direct` mode: serving refuses inside the post and the reopen rejects with its
      // diagnostic, so no broadcast settles and the delivery records the one hold.
      return { kind: "held" as const, diagnostic: refusal } as never;
    });
    const port = createFinalProjectDeliveryPortV1({ ...value.input, emit });
    const pending: ProjectAcceptedHeadDeliveryStatus = {
      kind: "pending",
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      acceptedHead: accepted.head,
      stage: "promotion-pending",
    };
    const refused = await port.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(refused.servedPromotion).toMatchObject({
      kind: "held",
      diagnostics: [expect.objectContaining({ code: "KST_PUBLICATION_HELD" })],
    });
    expect(activityTrace(activity).filter((row) => row.startsWith("delivery-held"))).toEqual([
      "delivery-held:promotion-pending:KST_PUBLICATION_HELD",
    ]);
    expect(activityTrace(activity)).not.toContain("serving");
    expect(value.history.completeDelivery).not.toHaveBeenCalled();
    expect(status.project(pending)).toMatchObject({
      kind: "held",
      stage: "promotion-pending",
      diagnostic: { code: "KST_PUBLICATION_HELD" },
    });

    // The next promotion is served, and its `serving` ends the hold.
    const next = await port.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(next.servedPromotion).toEqual({ kind: "served", acceptedHead: accepted.head });
    expect(value.history.completeDelivery).toHaveBeenCalledOnce();
    expect(status.project(pending)).toBe(pending);
  });

  it("refuses a stale selection at the synchronous gateway boundary", async () => {
    const value = fixture();
    const activity: ProjectActivityEventV1[] = [];
    let generation = 0;
    const original = value.promotions.promote.getMockImplementation()!;
    value.promotions.promote.mockImplementation(async (candidate, options) => {
      generation += 1;
      return original(candidate, options);
    });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      currentSelection: () => ({ mode: "latest", generation }),
      emit: (event) => activity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(result.servedPromotion).toMatchObject({ kind: "held" });
    expect(activityTrace(activity)).not.toContain("serving");
    expect(value.history.completeDelivery).not.toHaveBeenCalled();
  });

  it("publishes and promotes the exact retained closure before completing history", async () => {
    const value = fixture();
    const work: Readonly<Record<string, number>>[] = [];
    const result = await createFinalProjectDeliveryPortV1(value.input).deliver(
      accepted as never,
      new AbortController().signal,
      (row) => work.push(row),
    );

    expect(result).toEqual({
      sourceSynchronization: { kind: "synchronized", acceptedHead: accepted.head },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    });
    expect(value.events).toEqual(["load", "source", "lifecycle", "promote", "complete"]);
    expect(value.history.completeDelivery).toHaveBeenCalledWith({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      deliveryIntentId: intent.intentId,
    });
    expect(value.history.loadAcceptedRevision).toHaveBeenCalledOnce();
    expect(value.nativeDelivery.deliver).toHaveBeenCalledOnce();
    expect(value.nativeDelivery.deliver).toHaveBeenCalledWith(
      accepted,
      value.loaded,
      expect.any(AbortSignal),
      expect.any(Function),
      false,
    );
    expect(work).toContainEqual({ nativeAttempts: 1 });
    expect(work).toContainEqual({ promotionAttempts: 1, promotionReceipts: 1 });
  });

  it("serializes lifecycle delivery across facades for one accepted history", async () => {
    const value = fixture();
    let enteredPublication!: () => void;
    let releasePublication!: () => void;
    const publicationEntered = new Promise<void>((resolve) => {
      enteredPublication = resolve;
    });
    const publicationBarrier = new Promise<void>((resolve) => {
      releasePublication = resolve;
    });
    const first = createFinalProjectDeliveryPortV1({
      ...value.input,
      faults: {
        afterPublicationActivation: async () => {
          enteredPublication();
          await publicationBarrier;
        },
      },
    });
    let secondLifecycleStarted = false;
    const second = createFinalProjectDeliveryPortV1({
      ...value.input,
      lifecycle: {
        ...value.lifecycle,
        reconcileAccepted: vi.fn(async () => {
          secondLifecycleStarted = true;
          return {
            ok: true as const,
            kind: "active" as const,
            generation: 4,
            active,
            retirementPending: false,
          };
        }),
      } as never,
    });

    const firstDelivery = first.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    await publicationEntered;
    const secondDelivery = second.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const overlappedLifecycle = secondLifecycleStarted;
    releasePublication();
    await Promise.all([firstDelivery, secondDelivery]);

    expect(overlappedLifecycle).toBe(false);
  });

  it("loads accepted material once through the composed native installer", async () => {
    const value = fixture();
    const binding = {
      installAccepted: vi.fn(async () =>
        Object.freeze({
          targetWork: Object.freeze({ targetChecks: 1 }),
          installerWork: Object.freeze({ installerSteps: 1 }),
          installation: null,
          verifiedSynchronization: true,
          status: Object.freeze({
            accepted,
            acknowledgement: Object.freeze({ head: accepted.head }),
            work: Object.freeze({ capture: Object.freeze([]), acknowledgement: Object.freeze([]) }),
          }),
        }),
      ),
    };
    const nativeDelivery = createFinalNativeWorkspaceDeliveryV1({
      binding: binding as never,
      installer: Object.freeze({}) as never,
      records: { delivered: vi.fn(async () => undefined) },
    });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.servedPromotion.kind).toBe("served");
    expect(value.history.loadAcceptedRevision).toHaveBeenCalledOnce();
    expect(binding.installAccepted).toHaveBeenCalledOnce();
    expect(binding.installAccepted).toHaveBeenCalledWith(
      {
        material: value.loaded.material.nativeInstallation,
        installer: expect.any(Object),
      },
      expect.any(AbortSignal),
    );
  });

  it("leaves a save newer than the acknowledged revision pending instead of holding its source", async () => {
    const value = fixture();
    const nativeDelivery = createFinalNativeWorkspaceDeliveryV1({
      binding: {
        installAccepted: vi.fn(async () =>
          Object.freeze({
            targetWork: Object.freeze({}),
            installerWork: Object.freeze({}),
            installation: null,
            verifiedSynchronization: false,
            workspaceAdvanced: true,
            status: Object.freeze({
              phase: "acknowledgement-required",
              accepted,
              acknowledgement: Object.freeze({ head: accepted.head }),
              work: Object.freeze({
                capture: Object.freeze([]),
                acknowledgement: Object.freeze([]),
              }),
            }),
          }),
        ),
      } as never,
      installer: Object.freeze({}) as never,
      records: { delivered: vi.fn(async () => undefined) },
    });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.sourceSynchronization).toEqual({ kind: "pending", acceptedHead: accepted.head });
  });

  it.each([
    ["collections", { server: false, schema: true }, true],
    ["server functions", { server: true, schema: false }, true],
    ["neither", { server: false, schema: false }, false],
  ] as const)(
    "starts the project database beside publication for an image with %s",
    async (_name, needs, starts) => {
      const value = fixture();
      const receipt = {
        ...publication.receipt,
        sourceOnly: { ...publication.receipt.sourceOnly, ...needs },
      };
      seams.retain.mockResolvedValue({ ...publication, receipt });
      const prepareDatabase = vi.fn(() => {
        value.events.push("database");
      });
      const input = {
        ...value.input,
        lifecycle: { ...value.lifecycle, prepareDatabase },
      } as unknown as CreateFinalProjectDeliveryPortV1Input;
      const result = await createFinalProjectDeliveryPortV1(input).deliver(
        accepted as never,
        new AbortController().signal,
        () => undefined,
      );

      expect(result.servedPromotion.kind).toBe("served");
      expect(value.events).toEqual([
        "load",
        "source",
        ...(starts ? ["database"] : []),
        "lifecycle",
        "promote",
        "complete",
      ]);
      if (starts) expect(prepareDatabase).toHaveBeenCalledWith(receipt);
    },
  );

  it("retries native synchronization after relaxed serving already completed", async () => {
    const value = fixture({ deliveryStatus: "complete" });
    let firstFinished!: () => void;
    let secondFinished!: () => void;
    const first = new Promise<void>((resolve) => {
      firstFinished = resolve;
    });
    const second = new Promise<void>((resolve) => {
      secondFinished = resolve;
    });
    let releaseFirst!: () => void;
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let attempt = 0;
    const nativeDelivery: FinalNativeWorkspaceDeliveryPortV1 = Object.freeze({
      deliver: vi.fn(async (current) => {
        attempt += 1;
        if (attempt === 1) {
          firstFinished();
          await firstReleased;
          return Object.freeze({
            sourceSynchronization: Object.freeze({
              kind: "held" as const,
              acceptedHead: current.head,
              diagnostics: Object.freeze([
                { code: "KST_SOURCE_INSTALL_HELD", fault: "user", message: "held" },
              ] as const),
            }),
            application: Object.freeze({ kind: "none" as const }),
            servedPromotion: Object.freeze({ kind: "none" as const }),
          });
        }
        secondFinished();
        return synchronizedNative([]).deliver(
          current,
          value.loaded as never,
          new AbortController().signal,
          () => undefined,
        );
      }),
    });
    const delivery = createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery,
    });

    await expect(
      delivery.deliver(accepted as never, new AbortController().signal, () => undefined),
    ).resolves.toMatchObject({
      sourceSynchronization: { kind: "pending" },
      servedPromotion: { kind: "served" },
    });
    await first;
    releaseFirst();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await delivery.deliver(accepted as never, new AbortController().signal, () => undefined);
    await second;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(
      delivery.deliver(accepted as never, new AbortController().signal, () => undefined),
    ).resolves.toMatchObject({
      sourceSynchronization: { kind: "synchronized" },
      servedPromotion: { kind: "served" },
    });
    expect(nativeDelivery.deliver).toHaveBeenCalledTimes(2);
    expect(value.promotions.promote).not.toHaveBeenCalled();
  });

  it("joins retained relaxed native synchronization before a recovery retry settles", async () => {
    const value = fixture({ deliveryStatus: "complete" });
    let releaseSource!: () => void;
    const sourceBarrier = new Promise<void>((resolve) => {
      releaseSource = resolve;
    });
    const nativeDelivery: FinalNativeWorkspaceDeliveryPortV1 = Object.freeze({
      async deliver(current: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[0]) {
        await sourceBarrier;
        return synchronizedNative([]).deliver(
          current,
          value.loaded as never,
          new AbortController().signal,
          () => undefined,
        );
      },
    });
    const delivery = createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery,
    });

    await expect(
      delivery.deliver(accepted as never, new AbortController().signal, () => undefined),
    ).resolves.toMatchObject({ sourceSynchronization: { kind: "pending" } });
    let joinedSettled = false;
    const joined = delivery
      .deliver(accepted as never, new AbortController().signal, () => undefined)
      .then((result) => {
        joinedSettled = true;
        return result;
      });
    await Promise.resolve();
    expect(joinedSettled).toBe(false);
    releaseSource();
    await expect(joined).resolves.toMatchObject({
      sourceSynchronization: { kind: "synchronized" },
      servedPromotion: { kind: "served" },
    });
  });

  it("settles a served revision's source before re-verifying its publication when the caller waits on it", async () => {
    const value = fixture({ deliveryStatus: "complete" });
    seams.retain.mockImplementation(async () => {
      value.events.push("retain");
      return publication;
    });
    const sourceSettled = vi.fn(() => {
      value.events.push("source-settled");
    });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
    }).deliver(accepted as never, new AbortController().signal, () => undefined, sourceSettled);
    expect(value.events).toEqual(["load", "source", "source-settled", "retain"]);
    expect(sourceSettled).toHaveBeenCalledOnce();
    // The settled source is reported, so a restart needs no second delivery to learn it.
    expect(result).toEqual({
      sourceSynchronization: { kind: "synchronized", acceptedHead: accepted.head },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    });

    // A pending delivery still promotes, so its rest depends on the current head: never early.
    const pending = fixture();
    const unused = vi.fn();
    await createFinalProjectDeliveryPortV1(pending.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
      unused,
    );
    expect(unused).not.toHaveBeenCalled();
  });

  it("preserves canonical repair metadata from a held delivery phase", async () => {
    const value = fixture();
    const heldNative: FinalNativeWorkspaceDeliveryPortV1 = Object.freeze({
      async deliver() {
        throw Object.freeze({
          code: "KST_SOURCE_INSTALL_HELD",
          fault: "user" as const,
          message: "workspace basis moved",
          repairId: "retry-current-basis",
          params: Object.freeze([{ key: "basis", value: "current" }]),
        });
      },
    });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery: heldNative,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.sourceSynchronization).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          repair: { id: "retry-current-basis", params: { basis: "current" } },
        },
      ],
    });
  });

  const cyclicValue = (): Record<string, unknown> => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    return cyclic;
  };
  it.each<[string, () => unknown, string]>([
    ["a BigInt", () => 10n, "[object BigInt]"],
    ["a cyclic object", cyclicValue, "[object Object]"],
  ])("holds a coded delivery failure whose cause is %s", async (_label, cause, text) => {
    const value = fixture();
    const heldNative: FinalNativeWorkspaceDeliveryPortV1 = Object.freeze({
      async deliver() {
        throw Object.assign(new Error("workspace basis moved", { cause: cause() }), {
          code: "KST_SOURCE_INSTALL_HELD",
          fault: "user" as const,
        });
      },
    });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery: heldNative,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.sourceSynchronization).toMatchObject({
      kind: "held",
      diagnostics: [
        { code: "KST_SOURCE_INSTALL_HELD", message: "workspace basis moved", cause: text },
      ],
    });
  });

  it("reports the authenticated source diagnostic behind a lifecycle refusal", async () => {
    const value = fixture();
    value.lifecycle.reconcileAccepted.mockResolvedValueOnce(
      Object.freeze({
        ok: false as const,
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "durable local lifecycle isolation invariant failed" as const,
        reason: "candidate-failed" as const,
        detail:
          "KST_EXISTING_ROWS_VIOLATE_SHAPE: 2 existing note row(s) violate the enum rule of note.state",
        priorActiveRetained: true,
        candidateDisposition: "transient" as const,
        // The source's own repair replaces the lifecycle's; its values are strings or string lists.
        sourceDiagnostic: Object.freeze({
          code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
          fault: "user" as const,
          message:
            "KST_EXISTING_ROWS_VIOLATE_SHAPE: 2 existing note row(s) violate the enum rule of note.state",
          repair: Object.freeze({
            id: "resolve-shape-row-violations",
            params: Object.freeze({
              entity: "note",
              field: "state",
              constraint: "enum",
              rows: "2",
              values: Object.freeze(["void"]),
            }),
          }),
        }),
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({
            phase: "transition" as const,
            reason: "candidate-failed" as const,
            evidence:
              "KST_EXISTING_ROWS_VIOLATE_SHAPE: 2 existing note row(s) violate the enum rule of note.state",
          }),
        }),
      }) as never,
    );

    const result = await createFinalProjectDeliveryPortV1(value.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );

    expect(result.application).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
          fault: "user",
          message:
            "KST_EXISTING_ROWS_VIOLATE_SHAPE: 2 existing note row(s) violate the enum rule of note.state",
          repair: {
            id: "resolve-shape-row-violations",
            params: {
              entity: "note",
              field: "state",
              constraint: "enum",
              rows: "2",
              values: ["void"],
            },
          },
        },
      ],
    });
  });

  it("sends the retained candidate to the live host at delivery start and ends it at the activation (handoff (b))", async () => {
    const early = (value: ReturnType<typeof fixture>) => {
      const prepareEarlyCandidate = vi.fn(() => {
        value.events.push("prepare-early");
      });
      const discardEarlyCandidate = vi.fn(() => {
        value.events.push("discard-early");
      });
      return {
        prepareEarlyCandidate,
        discardEarlyCandidate,
        port: createFinalProjectDeliveryPortV1({
          ...value.input,
          lifecycle: { ...value.input.lifecycle, prepareEarlyCandidate, discardEarlyCandidate },
        }),
      };
    };
    // A pending delivery (a save's or a retry's) prepares before it publishes.
    const pending = fixture();
    const sent = early(pending);
    await sent.port.deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(sent.prepareEarlyCandidate).toHaveBeenCalledExactlyOnceWith(publication);
    expect(sent.discardEarlyCandidate).toHaveBeenCalledExactlyOnceWith(
      publication.receipt.publicationRef,
    );
    expect(pending.events).toEqual([
      "load",
      "source",
      "prepare-early",
      "lifecycle",
      "discard-early",
      "promote",
      "complete",
    ]);
    // A refused activation discards it as well.
    const refused = fixture();
    refused.lifecycle.reconcileAccepted.mockResolvedValueOnce(
      projectLifecycleFailure("runtime-unproved", "fixture refuses") as never,
    );
    const ended = early(refused);
    const result = await ended.port.deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(result.application.kind).toBe("held");
    expect(ended.discardEarlyCandidate).toHaveBeenCalledExactlyOnceWith(
      publication.receipt.publicationRef,
    );
    // A re-settle of the record already served activates nothing, so nothing is sent.
    const complete = fixture({ deliveryStatus: "complete" });
    const resettled = early(complete);
    await resettled.port.deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(resettled.prepareEarlyCandidate).not.toHaveBeenCalled();
    expect(resettled.discardEarlyCandidate).not.toHaveBeenCalled();
  });

  it("re-settles a complete retry without re-promoting and refuses a superseded retry", async () => {
    const complete = fixture({ deliveryStatus: "complete" });
    const settled = await createFinalProjectDeliveryPortV1(complete.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(settled.servedPromotion.kind).toBe("served");
    expect(complete.events).toEqual(["load", "source"]);
    expect(complete.history.loadAcceptedRevision).toHaveBeenCalledOnce();
    expect(complete.promotions.promote).not.toHaveBeenCalled();
    expect(complete.history.completeDelivery).not.toHaveBeenCalled();
    expect(seams.retain).toHaveBeenCalledOnce();
    seams.retain.mockClear();

    const successor = Object.freeze({
      ...accepted,
      acceptedRevisionId: "apr2_b3:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" as const,
      acceptedRecordId: "aprr3_b3:ffffffffffffffffffffffffffffffff" as const,
      head: Object.freeze({ ...accepted.head, seq: accepted.head.seq + 1 }),
    });
    const superseded = fixture({ deliveryAccepted: successor as never });
    const held: ProjectActivityEventV1[] = [];
    const refused = await createFinalProjectDeliveryPortV1({
      ...superseded.input,
      emit: (event) => held.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(refused.sourceSynchronization.kind).toBe("held");
    // The hold names the record that took this one's place: Helm answers `superseded`.
    expect(held).toMatchObject([
      {
        kind: "delivery-held",
        acceptedRecordId: accepted.acceptedRecordId,
        diagnostic: { code: "KST_DELIVERY_INTEGRITY_FAILED" },
        supersededBy: successor.acceptedRecordId,
      },
    ]);
    expect(superseded.events).toEqual([]);
    expect(superseded.history.loadAcceptedRevision).not.toHaveBeenCalled();
    expect(seams.retain).not.toHaveBeenCalled();
  });

  it("reopens a browser's completed delivery from its exact retained publication", async () => {
    const value = fixture({ deliveryStatus: "complete" });
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      recheckCompletedServing: true,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result).toEqual({
      sourceSynchronization: { kind: "synchronized", acceptedHead: accepted.head },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    });
    expect(value.events).toEqual(["load", "source", "lifecycle", "promote", "complete"]);
    expect(value.promotions.promote).toHaveBeenCalledOnce();
    expect(value.history.completeDelivery).toHaveBeenCalledWith({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      deliveryIntentId: intent.intentId,
    });
  });

  it("holds a completed browser delivery when lifecycle or promotion refuses", async () => {
    const lifecycle = fixture({ deliveryStatus: "complete" });
    lifecycle.lifecycle.reconcileAccepted.mockResolvedValueOnce(
      Object.freeze({
        ok: false as const,
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "exact lifecycle reopen refused",
        reason: "candidate-failed" as const,
        detail: "",
        priorActiveRetained: false,
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({ phase: "transition" as const }),
        }),
      }) as never,
    );
    const lifecycleResult = await createFinalProjectDeliveryPortV1({
      ...lifecycle.input,
      recheckCompletedServing: true,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(lifecycleResult.application).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" }],
    });
    expect(lifecycleResult.servedPromotion.kind).toBe("none");
    expect(lifecycle.promotions.promote).not.toHaveBeenCalled();
    expect(lifecycle.history.completeDelivery).not.toHaveBeenCalled();

    const promotion = fixture({ deliveryStatus: "complete", promotionHeld: true });
    const promotionResult = await createFinalProjectDeliveryPortV1({
      ...promotion.input,
      recheckCompletedServing: true,
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(promotionResult.application.kind).toBe("active");
    expect(promotionResult.servedPromotion).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_PROMOTION_STATE_FAILED" }],
    });
    expect(promotion.history.completeDelivery).not.toHaveBeenCalled();
  });

  it("keeps history pending when promotion or completion is held", async () => {
    const promoted = fixture({ promotionHeld: true });
    const promotedResult = await createFinalProjectDeliveryPortV1(promoted.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(promotedResult).toMatchObject({
      application: { kind: "active" },
      servedPromotion: { kind: "held" },
    });
    expect(promoted.history.completeDelivery).not.toHaveBeenCalled();

    const refused = fixture({ complete: false });
    const refusedActivity: ProjectActivityEventV1[] = [];
    const refusedResult = await createFinalProjectDeliveryPortV1({
      ...refused.input,
      emit: (event) => refusedActivity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(refusedResult.servedPromotion.kind).toBe("held");
    expect(refused.history.completeDelivery).toHaveBeenCalledOnce();
    // Serving was already reported; the refused completion holds after it.
    expect(activityTrace(refusedActivity)).toContain("serving");
    expect(activityTrace(refusedActivity).at(-1)).toBe(
      "delivery-held:promotion-pending:KST_DELIVERY_INTEGRITY_FAILED",
    );
  });

  it("refuses a loader substitution before invoking native delivery", async () => {
    const value = fixture();
    value.history.loadAcceptedRevision.mockResolvedValueOnce({
      kind: "loaded",
      value: { ...accepted, acceptedRecordId: "aprr3_b3:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" },
      material: { deliveryIntent: intent, sidecars: [] },
      work: {},
    } as never);
    const result = await createFinalProjectDeliveryPortV1(value.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(result.sourceSynchronization.kind).toBe("held");
    expect(result.sourceSynchronization).toMatchObject({
      diagnostics: [
        {
          code: "KST_DELIVERY_INTEGRITY_FAILED",
          repair: {
            id: "report-system-fault",
            params: { component: "accepted-history-delivery", reason: "receipt-mismatch" },
          },
        },
      ],
    });
    expect(value.history.loadAcceptedRevision).toHaveBeenCalledOnce();
    expect(value.events).toEqual([]);
    expect(seams.retain).not.toHaveBeenCalled();
  });

  it("reports every held delivery stage with its coded diagnostic", async () => {
    const source = fixture();
    const sourceActivity: ProjectActivityEventV1[] = [];
    await createFinalProjectDeliveryPortV1({
      ...source.input,
      nativeDelivery: Object.freeze({
        async deliver(current: Parameters<FinalNativeWorkspaceDeliveryPortV1["deliver"]>[0]) {
          return Object.freeze({
            sourceSynchronization: Object.freeze({
              kind: "held" as const,
              acceptedHead: current.head,
              diagnostics: Object.freeze([
                {
                  code: "KST_SOURCE_INSTALL_HELD",
                  fault: "user",
                  message: "workspace basis moved",
                },
              ] as const),
            }),
            application: Object.freeze({ kind: "none" as const }),
            servedPromotion: Object.freeze({ kind: "none" as const }),
          });
        },
      }),
      emit: (event) => sourceActivity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    // A held folder step does not hold publication.
    expect(activityTrace(sourceActivity)).toEqual([
      "delivery-started",
      "delivery-step:published",
      "delivery-step:application-active",
      "serving",
      "delivery-held:source-synchronizing:KST_SOURCE_INSTALL_HELD",
    ]);
    expect(sourceActivity[4]).toMatchObject({
      kind: "delivery-held",
      revision: accepted.head.seq,
      acceptedRecordId: accepted.acceptedRecordId,
      diagnostic: { code: "KST_SOURCE_INSTALL_HELD", message: "workspace basis moved" },
    });

    const published = fixture();
    const publishedActivity: ProjectActivityEventV1[] = [];
    seams.retain.mockRejectedValueOnce(new Error("retained bytes differ"));
    await createFinalProjectDeliveryPortV1({
      ...published.input,
      emit: (event) => publishedActivity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    // The folder step settles after the publication hold returns.
    expect(activityTrace(publishedActivity)).toEqual([
      "delivery-started",
      "delivery-held:publication-pending:KST_DELIVERY_INTEGRITY_FAILED",
    ]);
    expect(publishedActivity[1]).toMatchObject({
      diagnostic: {
        repair: {
          id: "report-system-fault",
          params: { component: "accepted-history-delivery", reason: "artifact-mismatch" },
        },
      },
    });

    const lifecycle = fixture();
    const lifecycleActivity: ProjectActivityEventV1[] = [];
    lifecycle.lifecycle.reconcileAccepted.mockResolvedValueOnce(
      Object.freeze({
        ok: false as const,
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "durable local lifecycle isolation invariant failed",
        reason: "candidate-failed" as const,
        detail: "",
        priorActiveRetained: true,
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({ phase: "transition" as const }),
        }),
      }) as never,
    );
    await createFinalProjectDeliveryPortV1({
      ...lifecycle.input,
      emit: (event) => lifecycleActivity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(activityTrace(lifecycleActivity)).toEqual([
      "delivery-started",
      "delivery-step:published",
      "delivery-held:lifecycle-pending:KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    ]);

    const promotion = fixture({ promotionHeld: true });
    const promotionActivity: ProjectActivityEventV1[] = [];
    await createFinalProjectDeliveryPortV1({
      ...promotion.input,
      emit: (event) => promotionActivity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    expect(activityTrace(promotionActivity)).toEqual([
      "delivery-started",
      "delivery-step:published",
      "delivery-step:application-active",
      "delivery-step:source-synchronized",
      "delivery-held:promotion-pending:KST_PROMOTION_STATE_FAILED",
    ]);
  });

  it("reports delivery-started once per accepted record across a retry", async () => {
    const value = fixture();
    const activity: ProjectActivityEventV1[] = [];
    const nativeDelivery = synchronizedNative(value.events);
    vi.mocked(nativeDelivery.deliver).mockResolvedValueOnce(
      Object.freeze({
        sourceSynchronization: Object.freeze({
          kind: "held" as const,
          acceptedHead: accepted.head,
          diagnostics: Object.freeze([
            { code: "KST_SOURCE_INSTALL_HELD", fault: "user", message: "held" },
          ] as const),
        }),
        application: Object.freeze({ kind: "none" as const }),
        servedPromotion: Object.freeze({ kind: "none" as const }),
      }),
    );
    const delivery = createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery,
      emit: (event) => activity.push(event),
    });

    await delivery.deliver(accepted as never, new AbortController().signal, () => undefined);
    await delivery.deliver(accepted as never, new AbortController().signal, () => undefined);

    const trace = activityTrace(activity);
    expect(trace.filter((row) => row === "delivery-started")).toHaveLength(1);
    expect(trace).toContain("delivery-held:source-synchronizing:KST_SOURCE_INSTALL_HELD");
  });

  it("keeps a throwing activity observer out of the delivery result", async () => {
    const reported = fixture();
    const notes: ProjectActivityEventV1[] = [];
    const observed = await createFinalProjectDeliveryPortV1({
      ...reported.input,
      emit: (event) => {
        if (event.kind === "note") {
          notes.push(event);
          return;
        }
        throw new Error("observer failed");
      },
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(observed).toEqual({
      sourceSynchronization: { kind: "synchronized", acceptedHead: accepted.head },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    });
    expect(notes[0]).toEqual({
      kind: "note",
      component: "project-delivery",
      level: "warn",
      message: "activity observation failed: observer failed",
    });

    const swallowed = fixture();
    const result = await createFinalProjectDeliveryPortV1({
      ...swallowed.input,
      emit: () => {
        throw new Error("every observation fails");
      },
    }).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.servedPromotion.kind).toBe("served");
    expect(swallowed.history.completeDelivery).toHaveBeenCalledOnce();
  });
});

describe("history-sourced delivery", () => {
  /** The real history-only coordinator's source step, over the fixture's history. */
  function historySourced(value: ReturnType<typeof fixture>) {
    const history = { ...value.history, nativeFilesystem: false };
    const coordinator = createHistoryWorkspaceCoordinator({
      history: { ...history, accepted: () => null } as never,
    });
    return { history, nativeDelivery: coordinator.delivery };
  }

  it("publishes, activates and promotes after the not-applicable source step", async () => {
    const value = fixture();
    const activity: ProjectActivityEventV1[] = [];
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      ...historySourced(value),
      emit: (event: ProjectActivityEventV1) => activity.push(event),
    } as never).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result).toEqual({
      sourceSynchronization: { kind: "not-applicable" },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    });
    expect(value.events).toEqual(["load", "lifecycle", "promote", "complete"]);
    expect(activityTrace(activity)).toEqual([
      "delivery-started",
      "delivery-step:published",
      "delivery-step:application-active",
      "serving",
    ]);
  });

  /**
   * A save's revision whose history write the test settles, and a lifecycle that behaves as a
   * live host: it starts the write once its successor line is out, and replies only after the
   * write lands.
   */
  function prospectiveFixture(landed: boolean, faults?: FinalProjectDeliveryFaultsV1) {
    const value = fixture();
    const gate = { started: 0, land: (_landed: boolean) => undefined as void };
    const durable = new Promise<boolean>((resolve) => {
      gate.land = resolve;
    });
    const prospective = Object.freeze({
      material: value.loaded.material as never,
      durable,
      start: () => void (gate.started += 1),
    });
    value.lifecycle.reconcileAccepted.mockImplementation((async (...args: unknown[]) => {
      value.events.push("lifecycle");
      expect(args[5]).toBe(prospective);
      prospective.start();
      if (!(await durable))
        return projectLifecycleFailure("runtime-unproved", "abandoned before its history commit");
      return {
        ok: true as const,
        kind: "active" as const,
        generation: 4,
        active,
        retirementPending: false,
      };
    }) as never);
    const activity: ProjectActivityEventV1[] = [];
    const delivering = createFinalProjectDeliveryPortV1({
      ...value.input,
      ...historySourced(value),
      ...(faults === undefined ? {} : { faults }),
      emit: (event: ProjectActivityEventV1) => activity.push(event),
    } as never).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
      undefined,
      undefined,
      prospective,
    );
    return { value, gate, activity, delivering, land: () => gate.land(landed) };
  }

  it("delivers a prospective revision from its built material and promotes only once its history write lands", async () => {
    const { value, gate, activity, delivering, land } = prospectiveFixture(true);
    await vi.waitFor(() => expect(gate.started).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Not history's yet: no status read, no load, nothing promoted, completed or reported.
    expect(value.history.deliveryStatus).not.toHaveBeenCalled();
    expect(value.history.loadAcceptedRevision).not.toHaveBeenCalled();
    expect(value.events).toEqual(["lifecycle"]);
    expect(activityTrace(activity)).toEqual([]);
    land();
    expect((await delivering).servedPromotion).toEqual({
      kind: "served",
      acceptedHead: accepted.head,
    });
    expect(value.events).toEqual(["lifecycle", "promote", "complete"]);
    expect(activityTrace(activity)).toEqual([
      "delivery-started",
      "delivery-step:published",
      "delivery-step:application-active",
      "serving",
    ]);
  });

  it("ends a prospective revision whose history write does not land with nothing promoted, published or reported", async () => {
    const { value, gate, activity, delivering, land } = prospectiveFixture(false);
    await vi.waitFor(() => expect(gate.started).toBe(1));
    land();
    expect((await delivering).servedPromotion).not.toMatchObject({ kind: "served" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(value.events).toEqual(["lifecycle"]);
    expect(value.history.completeDelivery).not.toHaveBeenCalled();
    // The revision never existed: no start, publication or hold is reported for it.
    expect(activityTrace(activity)).toEqual([]);
  });

  it("settles a prospective delivery that ends before its host line only once the history write has", async () => {
    // The publication ends before the lifecycle sends the host anything: the delivery starts the
    // write, and whoever reports the settled delivery must find the revision in history.
    const { value, gate, delivering, land } = prospectiveFixture(true, {
      afterPublicationActivation: async () => {
        throw new Error("injected publication failure");
      },
    });
    let settled = false;
    void delivering.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.waitFor(() => expect(gate.started).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(value.events).not.toContain("lifecycle");
    expect(settled).toBe(false);
    land();
    expect((await delivering).servedPromotion).not.toMatchObject({ kind: "served" });
  });

  it("keeps the not-applicable source when a later phase holds", async () => {
    const value = fixture({ promotionHeld: true });
    const activity: ProjectActivityEventV1[] = [];
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      ...historySourced(value),
      emit: (event: ProjectActivityEventV1) => activity.push(event),
    } as never).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.sourceSynchronization).toEqual({ kind: "not-applicable" });
    expect(result.application).toEqual({ kind: "active", acceptedHead: accepted.head });
    expect(result.servedPromotion).toMatchObject({ kind: "held" });
    expect(activityTrace(activity)).toContain(
      "delivery-held:promotion-pending:KST_PROMOTION_STATE_FAILED",
    );
  });

  it("reports a hold before publication at publication-pending, not source-synchronizing", async () => {
    const value = fixture({
      deliveryStatus: "pending",
      deliveryAccepted: {
        ...accepted,
        acceptedRecordId: "aprr3_b3:ffffffffffffffffffffffffffffffff" as never,
      },
    });
    const activity: ProjectActivityEventV1[] = [];
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      ...historySourced(value),
      emit: (event: ProjectActivityEventV1) => activity.push(event),
    } as never).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.sourceSynchronization).toMatchObject({ kind: "held" });
    expect(activityTrace(activity)).toEqual([
      "delivery-held:publication-pending:KST_DELIVERY_INTEGRITY_FAILED",
    ]);
  });

  it("holds a folder-sourced project whose source step reports not-applicable with KST_SOURCE_SYNC_NOT_APPLICABLE", async () => {
    const value = fixture();
    const activity: ProjectActivityEventV1[] = [];
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      nativeDelivery: historySourced(value).nativeDelivery,
      emit: (event: ProjectActivityEventV1) => activity.push(event),
    }).deliver(accepted as never, new AbortController().signal, () => undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Delivery may return before the folder step settles; it never reports not-applicable.
    expect(result.sourceSynchronization.kind).not.toBe("not-applicable");
    expect(activity).toContainEqual(
      expect.objectContaining({
        kind: "delivery-held",
        stage: "source-synchronizing",
        diagnostic: expect.objectContaining({
          code: "KST_SOURCE_SYNC_NOT_APPLICABLE",
          repair: expect.objectContaining({ params: { component: "source-synchronization" } }),
        }),
      }),
    );
  });

  it("holds a history-sourced project whose source step claims a folder", async () => {
    const value = fixture();
    const result = await createFinalProjectDeliveryPortV1({
      ...value.input,
      history: { ...value.history, nativeFilesystem: false },
    } as never).deliver(accepted as never, new AbortController().signal, () => undefined);

    expect(result.sourceSynchronization).toMatchObject({
      kind: "held",
      diagnostics: [{ code: "KST_DELIVERY_INTEGRITY_FAILED" }],
    });
    expect(seams.retain).not.toHaveBeenCalled();
  });
});

describe("records file write-back", () => {
  const record = (key: string) =>
    Object.freeze({
      id: `i:${key}`,
      item: "library:RecordList",
      version: `v:${"a".repeat(32)}`,
      seal: `b3:${"b".repeat(32)}`,
      fills: {},
    }) as CatalogRecordV1;
  const one = record("one");
  const two = record("two");
  const stored = new Map([one, two].map((value) => [catalogRecordDigestV1(value), value]));
  const marked = (value: CatalogRecordV1, code: string) =>
    `/** ${instanceMarkerBodyV1(value.id, catalogRecordDigestV1(value))} */\n${code}`;

  /** A folder project root, its write-back's notes, and a native step whose installer synchronizes. */
  async function folder() {
    const root = await mkdtemp(join(tmpdir(), "karst-records-file-"));
    const notes: ProjectActivityEventV1[] = [];
    const reads: string[] = [];
    /** What the next install wrote; a restart whose installer writes rechecks the file. */
    const installed = { mutationsStarted: 0, deletesCompleted: 0 };
    const binding = {
      installAccepted: vi.fn(async () =>
        Object.freeze({
          targetWork: Object.freeze({}),
          installerWork: Object.freeze({ ...installed }),
          installation: null,
          verifiedSynchronization: true,
          status: Object.freeze({
            accepted,
            acknowledgement: Object.freeze({ head: accepted.head }),
            work: Object.freeze({ capture: Object.freeze([]), acknowledgement: Object.freeze([]) }),
          }),
        }),
      ),
    };
    /** One process's native step; `close` ends it as the coordinator's close does. */
    let records: ReturnType<typeof createCatalogRecordsFileWriteBackV1> | undefined;
    const native = () => {
      records = createCatalogRecordsFileWriteBackV1({
        root,
        history: {
          readCatalogRecords: (digests) =>
            new Map(
              digests.flatMap((digest) => {
                const value = stored.get(digest);
                return value === undefined ? [] : [[digest, value] as const];
              }),
            ),
        },
        emit: (event) => notes.push(event),
      });
      return createFinalNativeWorkspaceDeliveryV1({
        binding: binding as never,
        installer: Object.freeze({}) as never,
        records,
      });
    };
    const close = () => records!.close();
    /** One revision's loaded material over `files` (path to text). */
    const revision = (files: Readonly<Record<string, string>>) => ({
      kind: "loaded" as const,
      value: accepted,
      material: {
        deliveryIntent: intent,
        nativeInstallation: {
          sources: Object.entries(files).map(([path, text]) => ({
            path,
            contentHash: `b3:${createHash("sha256").update(text).digest("hex").slice(0, 32)}`,
          })),
          sourceBytes: (path: string) => {
            reads.push(path);
            return new TextEncoder().encode(files[path]);
          },
        },
        source: { files: Object.keys(files).map((path) => ({ path })) },
        assets: { assets: [] },
      },
    });
    const file = join(root, "karst.records.json");
    return { root, notes, reads, installed, native, close, revision, file };
  }

  const deliver = (
    port: FinalNativeWorkspaceDeliveryPortV1,
    loaded: unknown,
    completed?: boolean,
  ) =>
    port.deliver(
      accepted as never,
      loaded as never,
      new AbortController().signal,
      () => undefined,
      completed,
    );

  it("writes the file a create's source names and leaves it alone on a code edit and a restart", async () => {
    const value = await folder();
    try {
      const port = value.native();
      const created = value.revision({
        "src/app.tsx": marked(one, "export function One() { return 1; }\n"),
        "src/other.tsx": "export const other = 1;\n",
        "src/app.css": "main { color: red; }\n",
      });
      const result = await deliver(port, created);
      expect(result.sourceSynchronization.kind).toBe("synchronized");
      expect(await readFile(value.file, "utf8")).toBe(joinCatalogRecordsFileV1([one]));
      const written = await stat(value.file);

      // A code edit that names the same records scans only the changed module and writes nothing.
      value.reads.length = 0;
      await deliver(
        port,
        value.revision({
          "src/app.tsx": marked(one, "export function One() { return 1; }\n"),
          "src/other.tsx": "export const other = 2;\n",
          "src/app.css": "main { color: red; }\n",
        }),
      );
      expect(value.reads).toEqual(["src/other.tsx"]);
      expect((await stat(value.file)).mtimeMs).toBe(written.mtimeMs);
      expect((await stat(value.file)).ino).toBe(written.ino);

      // A restart re-settles the completed head without reading its sources or the file.
      await value.close();
      const head = value.revision({
        "src/app.tsx": marked(one, "export function One() { return 1; }\n"),
        "src/other.tsx": "export const other = 2;\n",
        "src/app.css": "main { color: red; }\n",
      });
      await writeFile(value.file, "edited while stopped\n");
      value.reads.length = 0;
      const restarted = value.native();
      await deliver(restarted, head, true);
      expect(value.reads).toEqual([]);
      expect(await readFile(value.file, "utf8")).toBe("edited while stopped\n");

      // The first edit after the restart reads only the module it changed, from the saved map.
      await deliver(
        restarted,
        value.revision({
          "src/app.tsx": marked(one, "export function One() { return 1; }\n"),
          "src/other.tsx": "export const other = 3;\n",
          "src/app.css": "main { color: red; }\n",
        }),
      );
      expect(value.reads).toEqual(["src/other.tsx"]);
      expect(await readFile(value.file, "utf8")).toBe("edited while stopped\n");
      expect(value.notes).toEqual([]);

      // Without a usable state, the first edit scans every module once.
      await rm(join(value.root, ".karst/state/records-file.json"));
      value.reads.length = 0;
      await deliver(
        value.native(),
        value.revision({
          "src/app.tsx": marked(one, "export function One() { return 1; }\n"),
          "src/other.tsx": "export const other = 4;\n",
          "src/app.css": "main { color: red; }\n",
        }),
      );
      expect(value.reads.sort()).toEqual(["src/app.tsx", "src/other.tsx"]);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it("rechecks the file when a restart's re-settle installs a completed revision", async () => {
    const value = await folder();
    try {
      await deliver(
        value.native(),
        value.revision({ "src/app.tsx": marked(one, "export const a = 1;\n") }),
      );
      await value.close();
      // Completed but killed before its install: the source names `two`, the file lacks it.
      const head = value.revision({
        "src/app.tsx": marked(one, "export const a = 1;\n"),
        "src/two.tsx": marked(two, "export const b = 2;\n"),
      });
      value.installed.mutationsStarted = 1;
      value.reads.length = 0;
      await deliver(value.native(), head, true);
      expect(value.reads).toEqual(["src/two.tsx"]);
      expect(await readFile(value.file, "utf8")).toBe(joinCatalogRecordsFileV1([one, two]));
      expect(value.notes).toEqual([]);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it("omits marker-shaped text the store has no record for", async () => {
    const value = await folder();
    try {
      const port = value.native();
      const literal = `export const sample = "@assembly a:x r:${"c".repeat(32)}";\n`;
      // Only marker-shaped text: no record is named, so no file.
      await deliver(port, value.revision({ "src/sample.tsx": literal }));
      await expect(stat(value.file)).rejects.toMatchObject({ code: "ENOENT" });
      await deliver(
        port,
        value.revision({
          "src/sample.tsx": literal,
          "src/app.tsx": marked(one, "export const a = 1;\n"),
        }),
      );
      expect(await readFile(value.file, "utf8")).toBe(joinCatalogRecordsFileV1([one]));
      expect(value.notes).toEqual([]);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it("keeps an out-of-band edit aside, warns and overwrites it when the named set changes", async () => {
    const value = await folder();
    try {
      const port = value.native();
      await deliver(port, value.revision({ "src/app.tsx": marked(one, "export const a = 1;\n") }));
      await writeFile(value.file, "{}\n");
      const next = value.revision({
        "src/app.tsx": marked(one, "export const a = 1;\n"),
        "src/two.tsx": marked(two, "export const b = 2;\n"),
      });
      await deliver(port, next);
      expect(await readFile(value.file, "utf8")).toBe(joinCatalogRecordsFileV1([one, two]));
      const edits = join(value.root, ".karst/state/records-edits");
      const [kept] = await readdir(edits);
      expect(await readFile(join(edits, kept!, "karst.records.json"), "utf8")).toBe("{}\n");
      expect(value.notes).toMatchObject([
        {
          kind: "note",
          component: "records-file",
          level: "warn",
          detail: { kept: `.karst/state/records-edits/${kept}/karst.records.json` },
        },
      ]);

      // After a restart the state, not the sources' history, tells a written file from an edit.
      await deliver(
        value.native(),
        value.revision({ "src/app.tsx": marked(one, "export const a = 1;\n") }),
      );
      expect(await readFile(value.file, "utf8")).toBe(joinCatalogRecordsFileV1([one]));
      expect(value.notes).toHaveLength(1);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it("keeps a second edit aside under a new name in the same millisecond", async () => {
    const value = await folder();
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const port = value.native();
      await deliver(port, value.revision({ "src/app.tsx": marked(one, "export const a = 1;\n") }));
      await mkdir(join(value.root, ".karst/state/records-edits/1000"), { recursive: true });
      await writeFile(value.file, "{}\n");
      await deliver(port, value.revision({ "src/app.tsx": marked(two, "export const a = 1;\n") }));
      expect(await readFile(value.file, "utf8")).toBe(joinCatalogRecordsFileV1([two]));
      expect(
        await readFile(
          join(value.root, ".karst/state/records-edits/1000-1/karst.records.json"),
          "utf8",
        ),
      ).toBe("{}\n");
      // Temporary files live in `.karst/state/`, never in the project root.
      expect((await readdir(value.root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      now.mockRestore();
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it("leaves an edited file untouched when it cannot be kept aside", async () => {
    const value = await folder();
    try {
      const port = value.native();
      await deliver(port, value.revision({ "src/app.tsx": marked(one, "export const a = 1;\n") }));
      await writeFile(value.file, "{}\n");
      // A file where the copy's directory goes: the copy fails.
      await writeFile(join(value.root, ".karst/state/records-edits"), "");
      const result = await deliver(
        port,
        value.revision({ "src/app.tsx": marked(two, "export const a = 1;\n") }),
      );
      expect(result.sourceSynchronization.kind).toBe("synchronized");
      expect(await readFile(value.file, "utf8")).toBe("{}\n");
      expect(value.notes).toMatchObject([
        { kind: "note", component: "records-file", level: "error" },
      ]);
    } finally {
      await rm(value.root, { recursive: true, force: true });
    }
  });

  it("tells the source step a re-settled completed delivery, but not a pending one", async () => {
    const complete = fixture({ deliveryStatus: "complete" });
    await createFinalProjectDeliveryPortV1(complete.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(complete.nativeDelivery.deliver).toHaveBeenLastCalledWith(
      accepted,
      complete.loaded,
      expect.any(AbortSignal),
      expect.any(Function),
      true,
    );
    const value = fixture();
    await createFinalProjectDeliveryPortV1(value.input).deliver(
      accepted as never,
      new AbortController().signal,
      () => undefined,
    );
    expect(value.nativeDelivery.deliver).toHaveBeenLastCalledWith(
      accepted,
      value.loaded,
      expect.any(AbortSignal),
      expect.any(Function),
      false,
    );
  });
});
