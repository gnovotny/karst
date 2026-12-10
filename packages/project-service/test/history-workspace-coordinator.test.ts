import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
/** The history-only coordinator and the `not-applicable` mode gate. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCanonicalProjectSource } from "@karst/atlas";
import { createHistoryWorkspaceCoordinator } from "../src/history-workspace-coordinator.js";
import {
  finalAuthoringSourceSettledV1,
  ownFinalAuthoringDeliveryV1,
  type FinalAuthoringDeliveryV1,
} from "../src/project-authoring-invocation.js";
import { createMutationGateCounterV1 } from "../src/project-authoring-host.js";
import { buildProjectControlStatus } from "../src/status.js";
import { projectWorkspacePrecondition } from "../src/runtime.js";

/** A retained normal form without collections: restores in these tests change no shape. */
const NO_COLLECTIONS = { material: [], nodes: [] };

const head = Object.freeze({
  sessionId: "session",
  walEpoch: "epoch",
  seq: 2,
  projectId: "npr2_b3:33333333333333333333333333333333" as const,
});
const accepted = Object.freeze({
  revision: 3 as const,
  admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
  acceptedRevisionId: "apr2_b3:11111111111111111111111111111111" as const,
  acceptedRecordId: "aprr3_b3:22222222222222222222222222222222" as const,
  head,
  deliveryIntentId: "pdi4_b3:44444444444444444444444444444444" as const,
});
const selector = Object.freeze({
  acceptedRevisionId: accepted.acceptedRevisionId,
  acceptedRecordId: accepted.acceptedRecordId,
});
const NOT_APPLICABLE: FinalAuthoringDeliveryV1 = Object.freeze({
  sourceSynchronization: Object.freeze({ kind: "not-applicable" as const }),
  application: Object.freeze({ kind: "active" as const, acceptedHead: head }),
  servedPromotion: Object.freeze({ kind: "served" as const, acceptedHead: head }),
});

const source = {
  revision: 1,
  files: [{ path: "src/App.tsx", kind: "module", bytes: new TextEncoder().encode("old") }],
};
// The restore names the target's source with the latest dependency files (none here).
const restoredManifest = (
  await buildCanonicalProjectSource({ ...source, dependencies: [] } as never)
).manifest.manifestId;

function history(options: { readonly accepted?: boolean; readonly pending?: boolean } = {}) {
  const current = options.accepted === false ? null : accepted;
  return {
    accepted: vi.fn(() => current),
    deliveryStatus: vi.fn(() =>
      current === null
        ? Object.freeze({ kind: "none" as const })
        : Object.freeze({
            kind: options.pending === true ? ("pending" as const) : ("complete" as const),
            accepted: current,
          }),
    ),
    // The latest revision's dependency files, which a history-sourced restore keeps.
    loadAcceptedRevision: vi.fn(async () => ({
      kind: "loaded" as const,
      material: {
        normalized: NO_COLLECTIONS,
        source: { revision: 1, files: [], dependencies: [] },
      },
    })),
  };
}

describe("history workspace coordinator", () => {
  it("reports an idle history coordinator with no workspace, diagnostics or folder proof", async () => {
    const coordinator = createHistoryWorkspaceCoordinator({ history: history() as never });
    expect(coordinator.kind).toBe("history");
    expect(coordinator.mode).toBe("idle-hold");
    expect(coordinator.diagnostics).toEqual([]);
    expect(coordinator.status()).toEqual({
      phase: null,
      workspace: null,
      accepted: null,
      acknowledgement: null,
      candidateKey: null,
      confirmation: null,
    });
    expect(await coordinator.querySynchronization()).toEqual({ outcome: "not-applicable" });
    // Without a binding, the status reads as detached, unattached and not-applicable.
    const status = buildProjectControlStatus({
      acceptedHead: { ...head, projectId: String(head.projectId) },
      binding: coordinator,
      synchronization: await coordinator.querySynchronization(),
      configuration: { state: "current", activeDigest: "b3:config" } as never,
      nativeFilesystem: false,
    });
    expect(status).toMatchObject({
      saved: { kind: "absent" },
      acknowledgement: { kind: "absent" },
      sourceSynchronization: { kind: "not-applicable" },
      correspondence: "unattached",
      bindingMode: "idle-hold",
      bindingPhase: "detached",
      diagnostics: [],
    });
  });

  it("delivers the source step as not-applicable and nothing else", async () => {
    const coordinator = createHistoryWorkspaceCoordinator({ history: history() as never });
    await expect(
      coordinator.delivery.deliver(
        accepted as never,
        undefined as never,
        new AbortController().signal,
        () => undefined,
      ),
    ).resolves.toEqual({
      sourceSynchronization: { kind: "not-applicable" },
      application: { kind: "none" },
      servedPromotion: { kind: "none" },
    });
  });

  it("attaches an agent from the accepted head with no pause or synchronization proof", async () => {
    const coordinator = createHistoryWorkspaceCoordinator({ history: history() as never });
    const mint = vi.fn(
      async (basis: { readonly acceptedHead: { readonly seq: number } }) => basis.acceptedHead.seq,
    );
    await expect(coordinator.enterAgentWriter(mint)).resolves.toBe(2);
    expect(mint).toHaveBeenCalledWith({ acceptedHead: head });
    expect(coordinator.mode).toBe("agent-writer");
    await coordinator.leaveAgentWriter(() => false);
    expect(coordinator.mode).toBe("agent-writer");
    await coordinator.leaveAgentWriter(() => true);
    expect(coordinator.mode).toBe("idle-hold");
  });

  it("refuses to attach without an accepted head and keeps the prior mode on a failed mint", async () => {
    const empty = createHistoryWorkspaceCoordinator({
      history: history({ accepted: false }) as never,
    });
    await expect(empty.enterAgentWriter(async () => undefined)).rejects.toThrow(/accepted head/u);
    expect(empty.mode).toBe("idle-hold");
    const coordinator = createHistoryWorkspaceCoordinator({ history: history() as never });
    await expect(
      coordinator.enterAgentWriter(async () => {
        throw new Error("mint refused");
      }),
    ).rejects.toThrow("mint refused");
    expect(coordinator.mode).toBe("idle-hold");
  });

  describe("restore without a folder", () => {
    const current = Object.freeze({
      ...accepted,
      sourceManifestId: "latest-source",
      projectAssetManifestId: "latest-assets",
    });
    const target = Object.freeze({
      ...current,
      acceptedRevisionId: `apr2_b3:${"5".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"6".repeat(32)}`,
      sourceManifestId: restoredManifest,
      projectAssetManifestId: "old-assets",
      head: { ...head, seq: 0 },
    });
    const successor = Object.freeze({
      ...target,
      acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
      head: { ...head, seq: 3 },
    });
    const assets = { revision: 1, assets: [] };
    function restoreFixture(
      options: { readonly snapshotRecord?: string; readonly dependencyRestore?: never } = {},
    ) {
      const assess = vi.fn(async () => ({
        kind: "ready" as const,
        candidate: { occurrence: target },
      }));
      const commit = vi.fn(async () => ({
        kind: "accepted" as const,
        accepted: successor,
      }));
      const onAccepted = vi.fn(async () => NOT_APPLICABLE);
      const beforeDelivery = vi.fn(async () => undefined);
      const recorded = history();
      const host = {
        acceptedSnapshot: () => ({
          accepted: { acceptedRecordId: options.snapshotRecord ?? current.acceptedRecordId },
        }),
        authoring: { assess, commit },
      } as never;
      const derivationContext = async () =>
        ({ id: "context", admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1 }) as never;
      const coordinator = createHistoryWorkspaceCoordinator({
        history: recorded as never,
        acceptedDelivery: {
          onAccepted,
          projectRoot: "/project",
          restore: { host, derivationContext },
        },
        ...(options.dependencyRestore === undefined
          ? {}
          : { dependencyRestore: options.dependencyRestore }),
      });
      return {
        coordinator,
        assess,
        commit,
        onAccepted,
        beforeDelivery,
        history: recorded,
        host,
        derivationContext,
      };
    }
    const annotation = (beforeDelivery: () => Promise<void>) =>
      ({
        metadata: { milestoneId: null },
        restoreProvenance: { kind: "revision", operationId: "restore-1", target: selector },
        operationId: "restore-1",
        beforeDelivery,
      }) as never;

    it("assesses the retained target, commits it and delivers the source step as not-applicable", async () => {
      const f = restoreFixture();
      await f.coordinator.enterAgentWriter(async () => undefined);
      await expect(
        f.coordinator.restoreAccepted(
          {
            kind: "loaded",
            value: target,
            material: { normalized: NO_COLLECTIONS, source, assets },
          } as never,
          current as never,
          annotation(f.beforeDelivery),
        ),
      ).resolves.toEqual({
        acceptedRevisionId: successor.acceptedRevisionId,
        acceptedRecordId: successor.acceptedRecordId,
        head: successor.head,
        delivery: {
          sourceSynchronization: { kind: "not-applicable" },
          application: { kind: "active" },
          servedPromotion: { kind: "served" },
        },
      });
      expect(f.assess).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "project-restore",
          source: { ...source, dependencies: [] },
          assets,
        }),
        expect.any(AbortSignal),
      );
      expect(f.commit).toHaveBeenCalledOnce();
      expect(f.beforeDelivery).toHaveBeenCalledOnce();
      expect(f.onAccepted).toHaveBeenCalledExactlyOnceWith(successor);
      // The agent keeps its writer mode across restore.
      expect(f.coordinator.mode).toBe("agent-writer");
    });

    it("runs a restore to other dependency files through the dependency transaction (karstbox)", async () => {
      const file = (text: string) => ({
        path: "package.json",
        kind: "dependency" as const,
        bytes: new TextEncoder().encode(text),
      });
      const targetFiles = [file('{"dependencies":{"octokit":"5.0.4"}}\n')];
      const installed = [file('{"dependencies":{"octokit":"5.0.4","karst":"file:new.tgz"}}\n')];
      const committed = vi.fn(async () => undefined);
      const adopted: { host?: unknown; derivationContext?: unknown } = {};
      const dependencyRestore = vi.fn(
        async (restore: {
          files: unknown;
          admit(input: unknown): Promise<unknown>;
          committed(value: unknown): boolean;
        }) => {
          // The transaction installs the target's files, then admits under the adopted owners with the files it recorded.
          const result = await restore.admit({ ...adopted, files: installed, committed });
          expect(restore.committed(result)).toBe(true);
          return result;
        },
      );
      const f = restoreFixture({ dependencyRestore: dependencyRestore as never });
      // The admitted source names the installed dependency files.
      const installedManifest = (
        await buildCanonicalProjectSource({ ...source, dependencies: installed } as never)
      ).manifest.manifestId;
      f.assess.mockImplementation(async () => ({
        kind: "ready" as const,
        candidate: { occurrence: { ...target, sourceManifestId: installedManifest } },
      }));
      adopted.host = f.host;
      adopted.derivationContext = f.derivationContext;
      const withDependencies = { ...source, dependencies: targetFiles };
      await expect(
        f.coordinator.restoreAccepted(
          {
            kind: "loaded",
            value: target,
            material: { normalized: NO_COLLECTIONS, source: withDependencies, assets },
          } as never,
          current as never,
          annotation(f.beforeDelivery),
        ),
      ).resolves.toMatchObject({ acceptedRecordId: successor.acceptedRecordId });
      expect(dependencyRestore).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ files: targetFiles }),
      );
      expect(f.assess).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "project-restore",
          source: { ...source, dependencies: installed },
        }),
        expect.any(AbortSignal),
      );
      expect(committed).toHaveBeenCalledOnce();
    });

    it("delivers a karstbox restore under a dependency change inside the change, not through the gate it holds", async () => {
      const file = (text: string) => ({
        path: "package.json",
        kind: "dependency" as const,
        bytes: new TextEncoder().encode(text),
      });
      const installed = [file('{"dependencies":{"octokit":"5.0.4"}}\n')];
      const gate = createMutationGateCounterV1();
      const f = restoreFixture({
        dependencyRestore: (async (restore: { admit(input: unknown): Promise<unknown> }) =>
          gate.exclusive(async () => {
            // The transaction's install step awaits before the admission; the gate holds no context across it.
            await new Promise((resolve) => setTimeout(resolve, 1));
            return restore.admit({
              host: f.host,
              derivationContext: f.derivationContext,
              files: installed,
              committed: async () => undefined,
              deliver: sectionDelivery,
            });
          })) as never,
      });
      // Outside the change, an accepted delivery counts in the gate.
      f.onAccepted.mockImplementation(() => gate.shared(async () => NOT_APPLICABLE));
      const sectionDelivery = vi.fn(async () => NOT_APPLICABLE);
      const installedManifest = (
        await buildCanonicalProjectSource({ ...source, dependencies: installed } as never)
      ).manifest.manifestId;
      f.assess.mockImplementation(async () => ({
        kind: "ready" as const,
        candidate: { occurrence: { ...target, sourceManifestId: installedManifest } },
      }));
      await expect(
        f.coordinator.restoreAccepted(
          {
            kind: "loaded",
            value: target,
            material: {
              normalized: NO_COLLECTIONS,
              source: { ...source, dependencies: [file("{}\n")] },
              assets,
            },
          } as never,
          current as never,
          annotation(f.beforeDelivery),
        ),
      ).resolves.toMatchObject({ acceptedRecordId: successor.acceptedRecordId });
      expect(sectionDelivery).toHaveBeenCalledExactlyOnceWith(successor);
      expect(f.onAccepted).not.toHaveBeenCalled();
    });

    it("keeps the latest dependency files without the dependency transaction", async () => {
      const f = restoreFixture();
      const targetFiles = [
        {
          path: "package.json",
          kind: "dependency" as const,
          bytes: new TextEncoder().encode("{}\n"),
        },
      ];
      await f.coordinator.restoreAccepted(
        {
          kind: "loaded",
          value: target,
          material: {
            normalized: NO_COLLECTIONS,
            source: { ...source, dependencies: targetFiles },
            assets,
          },
        } as never,
        current as never,
        annotation(f.beforeDelivery),
      );
      expect(f.assess).toHaveBeenCalledWith(
        expect.objectContaining({ source: { ...source, dependencies: [] } }),
        expect.any(AbortSignal),
      );
    });

    it("settles an unchanged target without admission and reports its source as not-applicable", async () => {
      const f = restoreFixture();
      const unchanged = { ...current, sourceManifestId: restoredManifest };
      await expect(
        f.coordinator.restoreAccepted(
          {
            kind: "loaded",
            value: unchanged,
            material: { normalized: NO_COLLECTIONS, source, assets },
          } as never,
          unchanged as never,
        ),
      ).resolves.toMatchObject({
        acceptedRecordId: current.acceptedRecordId,
        delivery: {
          sourceSynchronization: { kind: "not-applicable" },
          application: { kind: "unknown" },
          servedPromotion: { kind: "unknown" },
        },
      });
      expect(f.assess).not.toHaveBeenCalled();
      expect(f.onAccepted).not.toHaveBeenCalled();
    });

    it("refuses a stale latest before admission", async () => {
      const f = restoreFixture({ snapshotRecord: `aprr3_b3:${"9".repeat(32)}` });
      await expect(
        f.coordinator.restoreAccepted(
          {
            kind: "loaded",
            value: target,
            material: { normalized: NO_COLLECTIONS, source, assets },
          } as never,
          current as never,
        ),
      ).rejects.toMatchObject({
        code: "KST_HISTORY_STATE_CONFLICT",
        repair: { params: { reason: "stale-observation" } },
      });
      expect(f.assess).not.toHaveBeenCalled();
    });

    it("refuses without composed restore admission", async () => {
      const coordinator = createHistoryWorkspaceCoordinator({ history: history() as never });
      await expect(
        coordinator.restoreAccepted(undefined as never, accepted as never),
      ).rejects.toThrow(/not composed/u);
      const deliveryOnly = createHistoryWorkspaceCoordinator({
        history: history() as never,
        acceptedDelivery: { onAccepted: async () => NOT_APPLICABLE, projectRoot: "/project" },
      });
      await expect(
        deliveryOnly.restoreAccepted(undefined as never, accepted as never),
      ).rejects.toThrow(/not composed/u);
    });
  });

  it("retries only an exact pending restore delivery and reports its not-applicable source", async () => {
    const onAccepted = vi.fn(async () => NOT_APPLICABLE);
    const pending = createHistoryWorkspaceCoordinator({
      history: history({ pending: true }) as never,
      acceptedDelivery: { onAccepted, projectRoot: "/project" },
    });
    await expect(pending.retryRestoreDelivery(selector)).resolves.toEqual({
      sourceSynchronization: { kind: "not-applicable" },
      application: { kind: "active" },
      servedPromotion: { kind: "served" },
    });
    expect(onAccepted).toHaveBeenCalledWith(accepted);

    const complete = createHistoryWorkspaceCoordinator({
      history: history() as never,
      acceptedDelivery: { onAccepted, projectRoot: "/project" },
    });
    await expect(complete.retryRestoreDelivery(selector)).resolves.toMatchObject({
      sourceSynchronization: { kind: "unknown" },
    });
    await pending.setHistoricalMode(true);
    await expect(pending.retryRestoreDelivery(selector)).resolves.toMatchObject({
      sourceSynchronization: { kind: "unknown" },
    });
    expect(onAccepted).toHaveBeenCalledOnce();
  });

  describe("pending accepted delivery", () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    const HELD = () =>
      Object.freeze({
        sourceSynchronization: { kind: "not-applicable" },
        application: {
          kind: "held",
          diagnostics: [{ code: "KST_TEST_UNKNOWN", fault: "system", message: "activation held" }],
        },
        servedPromotion: { kind: "none" },
      }) as never as FinalAuthoringDeliveryV1;
    function pendingFixture(results: readonly FinalAuthoringDeliveryV1[], initiallyPending = true) {
      let pending = initiallyPending;
      const source = {
        accepted: () => accepted,
        deliveryStatus: () =>
          Object.freeze({ kind: pending ? ("pending" as const) : ("complete" as const), accepted }),
      };
      const queue = [...results];
      const onAccepted = vi.fn(async () => {
        const next = queue.shift() ?? NOT_APPLICABLE;
        if (next === NOT_APPLICABLE) pending = false;
        return next;
      });
      const coordinator = createHistoryWorkspaceCoordinator({
        history: source as never,
        acceptedDelivery: { onAccepted, projectRoot: "/project" },
      });
      return {
        coordinator,
        onAccepted,
        startDelivery: () => {
          pending = true;
        },
      };
    }
    const codes = (rows: readonly { readonly code: string }[]) => rows.map((row) => row.code);

    it("reports KST_DELIVERY_PENDING and redelivers with backoff once ready, only while no agent writes", async () => {
      vi.useFakeTimers();
      const f = pendingFixture([HELD()]);
      expect(f.coordinator.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_DELIVERY_PENDING",
          repair: {
            id: "retry-pending-delivery",
            params: {
              acceptedRevisionId: accepted.acceptedRevisionId,
              deliveryIntentId: accepted.deliveryIntentId,
            },
          },
        }),
      ]);
      await f.coordinator.enterAgentWriter(async () => undefined);
      await f.coordinator.resumeDelivery();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.onAccepted).not.toHaveBeenCalled();

      await f.coordinator.leaveAgentWriter();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.onAccepted).toHaveBeenCalledExactlyOnceWith(accepted);
      expect(codes(f.coordinator.diagnostics)).toEqual([
        "KST_TEST_UNKNOWN",
        "KST_DELIVERY_PENDING",
      ]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(f.onAccepted).toHaveBeenCalledTimes(2);
      expect(f.coordinator.diagnostics).toEqual([]);
      await f.coordinator.close();
    });

    it("arms a retry for a settled held delivery only once ready and at latest, and a view toggle redelivers at once", async () => {
      vi.useFakeTimers();
      const f = pendingFixture([NOT_APPLICABLE, HELD()], false);
      f.startDelivery();
      f.coordinator.deliverySettled(accepted as never, HELD());
      await vi.advanceTimersByTimeAsync(60_000);
      // Not ready yet: readiness owns the first redelivery.
      expect(f.onAccepted).not.toHaveBeenCalled();
      await f.coordinator.setHistoricalMode(true);
      await f.coordinator.resumeDelivery();
      f.coordinator.deliverySettled(accepted as never, HELD());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.onAccepted).not.toHaveBeenCalled();
      await f.coordinator.setHistoricalMode(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.onAccepted).toHaveBeenCalledOnce();
      // Ready at latest: a delivery that settled held is retried after the base backoff.
      f.startDelivery();
      f.coordinator.deliverySettled(accepted as never, HELD());
      await vi.advanceTimersByTimeAsync(5_000);
      expect(f.onAccepted).toHaveBeenCalledTimes(2);
      // Held again: a view toggle cancels the armed retry, so latest redelivers at once.
      await f.coordinator.setHistoricalMode(true);
      await f.coordinator.setHistoricalMode(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.onAccepted).toHaveBeenCalledTimes(3);
      await f.coordinator.close();
    });

    it("does not redeliver after close while a retry is armed", async () => {
      vi.useFakeTimers();
      const f = pendingFixture([HELD()]);
      await f.coordinator.resumeDelivery();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.onAccepted).toHaveBeenCalledOnce();
      await f.coordinator.close();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(f.onAccepted).toHaveBeenCalledOnce();
    });
  });

  it("refuses transitions after close", async () => {
    const coordinator = createHistoryWorkspaceCoordinator({ history: history() as never });
    await coordinator.close();
    await expect(coordinator.enterAgentWriter(async () => undefined)).rejects.toThrow(/closed/u);
  });
});

describe("not-applicable is accepted only under recorded history sourcing", () => {
  it("owns a not-applicable delivery for a history-sourced project and treats it as settled", () => {
    const owned = ownFinalAuthoringDeliveryV1(accepted as never, NOT_APPLICABLE, true);
    expect(owned.sourceSynchronization).toEqual({ kind: "not-applicable" });
    expect(finalAuthoringSourceSettledV1(owned.sourceSynchronization)).toBe(true);
    expect(finalAuthoringSourceSettledV1({ kind: "pending", acceptedHead: head })).toBe(false);
  });

  it("fails a folder-sourced consumer that receives not-applicable with KST_SOURCE_SYNC_NOT_APPLICABLE", () => {
    expect(() => ownFinalAuthoringDeliveryV1(accepted as never, NOT_APPLICABLE, false)).toThrow(
      expect.objectContaining({
        code: "KST_SOURCE_SYNC_NOT_APPLICABLE",
        fault: "system",
        repair: { id: "report-system-fault", params: { component: "source-synchronization" } },
      }),
    );
  });

  it("reports a folder-sourced status that sees not-applicable as held with KST_SOURCE_SYNC_NOT_APPLICABLE", () => {
    const status = buildProjectControlStatus({
      acceptedHead: { ...head, projectId: String(head.projectId) },
      synchronization: { outcome: "not-applicable" },
      configuration: { state: "current", activeDigest: "b3:config" } as never,
      nativeFilesystem: true,
    });
    expect(status.sourceSynchronization).toMatchObject({ kind: "held" });
    expect(status.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_SOURCE_SYNC_NOT_APPLICABLE",
        repair: { id: "report-system-fault", params: { component: "source-synchronization" } },
      }),
    ]);
  });

  it("gives a history-sourced project an absent workspace precondition", () => {
    const workspace = {
      attachmentId: "attachment",
      bindingIncarnation: "incarnation",
      generation: 1,
      contentId: "b3:content",
    } as never;
    expect(
      projectWorkspacePrecondition({
        nativeFilesystem: false,
        accepted: false,
        openingWorkspace: workspace,
      }),
    ).toEqual({ kind: "absent" });
    expect(
      projectWorkspacePrecondition({
        nativeFilesystem: false,
        accepted: true,
        currentWorkspace: null,
      }),
    ).toEqual({ kind: "absent" });
    expect(
      projectWorkspacePrecondition({
        nativeFilesystem: true,
        accepted: true,
        currentWorkspace: workspace,
      }),
    ).toEqual({ kind: "observed", workspace });
  });

  it("expects the acknowledged workspace while the folder holds an unadmitted save", () => {
    const acknowledged = Object.freeze({
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 2,
      contentId: "b3:acknowledged",
    }) as never;
    const refusedSave = Object.freeze({
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 3,
      contentId: "b3:refused-save",
    }) as never;
    const identicalResave = Object.freeze({
      attachmentId: "project-source",
      bindingIncarnation: 1,
      generation: 4,
      contentId: "b3:acknowledged",
    }) as never;
    // An installation expecting the save would write the accepted source over it.
    expect(
      projectWorkspacePrecondition({
        nativeFilesystem: true,
        accepted: true,
        currentWorkspace: refusedSave,
        acknowledgedWorkspace: acknowledged,
      }),
    ).toEqual({ kind: "observed", workspace: acknowledged });
    expect(
      projectWorkspacePrecondition({
        nativeFilesystem: true,
        accepted: true,
        currentWorkspace: identicalResave,
        acknowledgedWorkspace: acknowledged,
      }),
    ).toEqual({ kind: "observed", workspace: identicalResave });
    expect(
      projectWorkspacePrecondition({
        nativeFilesystem: true,
        accepted: true,
        currentWorkspace: refusedSave,
        acknowledgedWorkspace: null,
      }),
    ).toEqual({ kind: "observed", workspace: refusedSave });
  });
});
