import type {
  NativeAcceptedProjectHistory,
  ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import {
  UNKNOWN_RESTORE_DELIVERY_V1,
  sameAcceptedProjectRevisionSelectorV2,
  type RestoreDeliveryObservationV1,
} from "@karst/authoring/project-history-metadata";
import type {
  AcceptedProjectRevisionV3,
  ResolvedDerivationContextV1,
} from "@karst/authoring/project-session";
import {
  createAcceptedDeliveryRetryV1,
  inspectWorkspaceDiagnostic,
  restoreDeliveryObservation,
  withPendingDeliveryDiagnostic,
  type AnsweredDeliveriesV1,
} from "./accepted-delivery-retry.js";
import { admitAcceptedRestoreV1 } from "./accepted-restore.js";
import { sameProjectDependencyFiles } from "./dependency-files.js";
import type {
  DependencyRestoreInput,
  DependencySectionDeliveryV1,
} from "./dependency-transaction.js";
import type { ProjectBindingMode } from "./control-protocol.js";
import type { FinalNativeWorkspaceDeliveryPortV1 } from "./final-native-workspace-delivery.js";
import type { FinalAuthoringDeliveryV1 } from "./project-authoring-invocation.js";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import { HistoryStateError } from "./project-history-diagnostics.js";
import type {
  HistoryProjectWorkspaceCoordinator,
  ProjectAgentWriterBasisV1,
  ProjectWorkspaceStatusV1,
  RestoreDerivationContextV1,
} from "./paused-binding.js";
import type {
  ProjectShapeMisfitAssessmentV1,
  ProjectShapeRenameAssessmentV1,
} from "./project-shape-misfits.js";

const NO_WORKSPACE: ProjectWorkspaceStatusV1 = Object.freeze({
  phase: null,
  workspace: null,
  accepted: null,
  acknowledgement: null,
  candidateKey: null,
  confirmation: null,
});

const NOT_APPLICABLE = Object.freeze({ outcome: "not-applicable" as const });

/**
 * The observation of an unchanged history-sourced restore: its source step has
 * no folder, and nothing was delivered, so the serving phases were not observed.
 */
const UNCHANGED_HISTORY_RESTORE_DELIVERY: RestoreDeliveryObservationV1 = Object.freeze({
  sourceSynchronization: Object.freeze({ kind: "not-applicable" as const }),
  application: Object.freeze({ kind: "unknown" as const }),
  servedPromotion: Object.freeze({ kind: "unknown" as const }),
});

/**
 * The source step of a history-sourced delivery. There is no folder, so it
 * reports `not-applicable` and leaves publication, lifecycle and promotion to
 * the delivery adapter.
 */
const HISTORY_SOURCE_DELIVERY: FinalNativeWorkspaceDeliveryPortV1 = Object.freeze({
  deliver: async (): Promise<FinalAuthoringDeliveryV1> =>
    Object.freeze({
      sourceSynchronization: Object.freeze({ kind: "not-applicable" as const }),
      application: Object.freeze({ kind: "none" as const }),
      servedPromotion: Object.freeze({ kind: "none" as const }),
    }),
});

/** Ordinary accepted delivery, and the restore admission that commits before it. */
export interface HistoryAcceptedDeliveryV1 {
  /** The composed delivery port: restore, pending restore retry and pending redelivery. */
  readonly onAccepted: (accepted: AcceptedProjectRevisionV3) => Promise<FinalAuthoringDeliveryV1>;
  /** Named by an uncoded delivery failure. */
  readonly projectRoot: string;
  /** Deliveries answered at `serving` whose tail still runs; neither redelivered nor reported pending. */
  readonly answered?: Pick<AnsweredDeliveriesV1, "tailStartedAt">;
  /** The admission a restore commits through; restore refuses without it. */
  readonly restore?: Readonly<{
    host: Pick<ProjectAuthoringHostV2, "authoring" | "recovery" | "acceptedSnapshot">;
    derivationContext: (
      snapshot: ProjectSnapshotV3,
    ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>;
    /** The rows of the project database that do not fit a restore target. */
    shapeMisfits?: ProjectShapeMisfitAssessmentV1;
    shapeRenames?: ProjectShapeRenameAssessmentV1;
  }>;
}

/**
 * The coordinator of a history-sourced project. It has
 * no binding, snapshotter, lease or installer, and one writer, the agent. An
 * agent attaches from the accepted head with no pause or synchronization
 * proof, and detaching hands nothing back to a filesystem writer. Like the
 * folder coordinator's filesystem writer, it redelivers a pending accepted
 * delivery with backoff once ready, while no agent writes and latest is
 * selected. The runtime reports each settled delivery (`deliverySettled`), the
 * history analogue of the folder binding's status observation.
 */
export function createHistoryWorkspaceCoordinator(input: {
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    | "accepted"
    | "deliveryStatus"
    | "permitPermanentDeliverySupersession"
    | "loadAcceptedRevision"
    | "readHistoryPage"
    | "loadAcceptedRecord"
  >;
  /** Absent: no redelivery, and restore refuses. */
  readonly acceptedDelivery?: HistoryAcceptedDeliveryV1;
  /**
   * The dependency transaction's restore (the browser runtime): a restore whose
   * target records other dependency files installs them first. Absent, a restore keeps the
   * current files.
   */
  readonly dependencyRestore?: <T>(
    input: DependencyRestoreInput<ProjectAuthoringHostV2, RestoreDerivationContextV1, T>,
  ) => Promise<T>;
  /** Test-only first delivery retry delay (`createAcceptedDeliveryRetryV1`). */
  readonly deliveryRetryBaseMs?: number;
}): HistoryProjectWorkspaceCoordinator {
  const acceptedDelivery = input.acceptedDelivery;
  let mode: ProjectBindingMode = "idle-hold";
  let historicalMode = false;
  let ready = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  let transitions: Promise<void> = Promise.resolve();
  const transition = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = transitions.then(async () => {
      if (closed) throw new TypeError("project workspace coordinator is closed");
      return operation();
    });
    transitions = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  };
  /** Redelivery once ready, while latest is selected and no agent writes. */
  const retry =
    acceptedDelivery === undefined
      ? undefined
      : createAcceptedDeliveryRetryV1({
          history: input.history,
          root: acceptedDelivery.projectRoot,
          deliver: acceptedDelivery.onAccepted,
          active: () => !historicalMode && ready && mode !== "agent-writer",
          retryBaseMs: input.deliveryRetryBaseMs,
          ...(acceptedDelivery.answered === undefined
            ? {}
            : { answered: acceptedDelivery.answered }),
        });
  return Object.freeze<HistoryProjectWorkspaceCoordinator>({
    kind: "history",
    delivery: HISTORY_SOURCE_DELIVERY,
    get mode() {
      return mode;
    },
    get diagnostics() {
      return withPendingDeliveryDiagnostic(
        input.history,
        [...(retry?.diagnostics ?? [])],
        acceptedDelivery?.answered,
      );
    },
    status: () => NO_WORKSPACE,
    querySynchronization: async () => NOT_APPLICABLE,
    // Without composed delivery nothing settles here.
    deliverySettled: (accepted, delivered) => retry?.settled(accepted, delivered),
    resumeDelivery: () =>
      transition(async () => {
        ready = true;
        retry?.observe();
      }),
    // Re-accept the target without a folder check. There is
    // no saved workspace to capture, compare or preserve, and the writer mode stays.
    restoreAccepted: (loaded, current, annotation) =>
      transition(async () => {
        const restore = acceptedDelivery?.restore;
        if (acceptedDelivery === undefined || retry === undefined || restore === undefined) {
          throw new TypeError("history-sourced restore admission is not composed");
        }
        const snapshot = restore.host.acceptedSnapshot();
        if (snapshot === null || snapshot.accepted.acceptedRecordId !== current.acceptedRecordId) {
          throw new HistoryStateError(
            "stale-observation",
            "Latest changed before restore preparation.",
          );
        }
        // Without the dependency transaction (no installer runs) the restore keeps the current
        // dependency files.
        const latest = await input.history.loadAcceptedRevision(current);
        if (latest.kind !== "loaded")
          throw new TypeError("latest accepted revision is unavailable");
        let restored: AcceptedProjectRevisionV3 | undefined;
        let delivered: FinalAuthoringDeliveryV1 | null = null;
        const admit = (
          host: Pick<ProjectAuthoringHostV2, "authoring" | "recovery">,
          derivationContext: (
            snapshot: ProjectSnapshotV3,
          ) => ResolvedDerivationContextV1 | Promise<ResolvedDerivationContextV1>,
          dependencies: NonNullable<typeof latest.material.source.dependencies>,
          committed?: () => Promise<void>,
          deliver?: DependencySectionDeliveryV1,
        ) =>
          admitAcceptedRestoreV1({
            host,
            snapshot,
            derivationContext,
            loaded,
            current,
            latest,
            annotation,
            signal: new AbortController().signal,
            dependencies,
            ...(committed === undefined ? {} : { committed }),
            ...(restore.shapeMisfits === undefined ? {} : { shapeMisfits: restore.shapeMisfits }),
            ...(restore.shapeRenames === undefined
              ? {}
              : { shapeRenames: restore.shapeRenames, history: input.history }),
            verifyWorkspace: async () => undefined,
            unchangedDelivery: UNCHANGED_HISTORY_RESTORE_DELIVERY,
            deliver: async (accepted) => {
              restored = accepted;
              // A restore under a dependency change delivers inside its exclusive section.
              delivered = await retry.deliver(accepted, deliver);
              return restoreDeliveryObservation(delivered);
            },
            describeDiagnostic: (row) => {
              const found = inspectWorkspaceDiagnostic(acceptedDelivery.projectRoot, row);
              return `${found.code}: ${found.message}`;
            },
          });
        try {
          const target = loaded.material.source.dependencies ?? [];
          const kept = latest.material.source.dependencies ?? [];
          if (input.dependencyRestore === undefined || sameProjectDependencyFiles(target, kept)) {
            return await admit(restore.host, restore.derivationContext, kept);
          }
          return await input.dependencyRestore({
            files: target,
            admit: ({ host, derivationContext, files, committed, deliver }) =>
              admit(host, derivationContext, files, committed, deliver),
            committed: (value) => !("kind" in value),
          });
        } finally {
          if (restored !== undefined) retry.settled(restored, delivered);
        }
      }),
    // A single redelivery of an exact pending restore. Its source step reports
    // `not-applicable`, which replay treats as terminal.
    retryRestoreDelivery: (accepted) =>
      transition(async (): Promise<RestoreDeliveryObservationV1> => {
        await retry?.idle();
        if (historicalMode || closed || retry === undefined) return UNKNOWN_RESTORE_DELIVERY_V1;
        const current = input.history.accepted();
        const pending = input.history.deliveryStatus();
        if (
          current === null ||
          !sameAcceptedProjectRevisionSelectorV2(current, accepted) ||
          pending.kind !== "pending" ||
          !sameAcceptedProjectRevisionSelectorV2(pending.accepted, accepted)
        ) {
          return UNKNOWN_RESTORE_DELIVERY_V1;
        }
        return restoreDeliveryObservation(await retry.retry(pending.accepted));
      }),
    setHistoricalMode: (enabled) =>
      transition(async () => {
        if (historicalMode === enabled) return;
        historicalMode = enabled;
        if (enabled) {
          retry?.cancel();
          await retry?.idle();
        } else {
          retry?.observe();
        }
      }),
    enterAgentWriter<T>(mint: (basis: ProjectAgentWriterBasisV1) => Promise<T>) {
      return transition(async () => {
        const accepted = input.history.accepted();
        if (accepted === null) throw new TypeError("agent writer requires an accepted head");
        const value = await mint(Object.freeze({ acceptedHead: accepted.head }));
        mode = "agent-writer";
        return value;
      });
    },
    leaveAgentWriter: (shouldLeave) =>
      transition(async () => {
        if (shouldLeave === undefined || shouldLeave()) {
          mode = "idle-hold";
          retry?.observe();
        }
      }),
    close() {
      if (closing !== undefined) return closing;
      closed = true;
      mode = "idle-hold";
      retry?.close();
      closing = (async () => {
        await transitions;
        await retry?.idle();
      })();
      return closing;
    },
  });
}
