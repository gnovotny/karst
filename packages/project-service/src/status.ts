import type { ProjectContentAcknowledgementV2, WorkspaceRevisionRefV2 } from "@karst/authoring";
import type { ProjectSessionState } from "./session-composition.js";
import type {
  ProjectSourceCoordinatorV1,
  ProjectWorkspaceStatusV1,
  ProjectWorkspaceSynchronizationV1,
} from "./paused-binding.js";
import { sourceSynchronizationNotApplicableRow } from "./diagnostics.js";
import type { ConversationPresetId } from "./conversation-policy.js";
import {
  PROJECT_CONTROL_STATUS_REVISION,
  projectCandidateKeyWireFrom,
  projectAgentWorkingDraftConfirmationStatusFrom,
  projectInspectDiagnosticFrom,
  type ProjectAcceptedHeadDeliveryStatus,
  type ProjectAcceptedHeadStatus,
  type ProjectAgentStatus,
  type ProjectApplicationStatus,
  type ProjectConfirmationStatus,
  type ProjectBindingBaselineCost,
  type ProjectBindingPhase,
  type ProjectControlStatus,
  type ProjectConfigurationStatus,
  type ProjectInspectDiagnostic,
  type ProjectPromotionStatus,
  type ProjectSessionStatus,
  type ProjectSourceSynchronizationStatus,
  type DatabaseCleanupStatusV1,
} from "./control-protocol.js";
import { ownDatabaseCleanupStatusV1 } from "@karst/authoring-surface/final-authoring-surface";
import type { ProjectActivityEventV1 } from "./activity.js";

/** The held stage each delivery step completes. */
const STEP_RESOLVES = Object.freeze({
  "source-synchronized": "source-synchronizing",
  published: "publication-pending",
  "application-active": "lifecycle-pending",
} as const);

/**
 * A delivery hold is observational and only belongs to its exact accepted occurrence. A step
 * clears it only when it completes the held stage: a folder step of the same occurrence settles
 * after a publication or lifecycle hold and resolves neither. A promotion serving refused
 * (`refusedPromotion`, which can arrive after a later delivery's hold) is kept apart, so neither
 * replaces the other: it is not served, so it survives a `serving` for that promotion, projects
 * over a `served` status for its record, and ends at that record's next delivery or promotion.
 */
export function createProjectDeliveryStatusObservation() {
  type Held = Extract<ProjectActivityEventV1, { kind: "delivery-held" }>;
  let held: Held | undefined;
  let refused: Held | undefined;
  const sameCursor = (left: unknown, right: Held["refusedPromotion"]) => {
    const cursor = left as Partial<Readonly<{ epoch: string; seq: number }>> | undefined;
    return cursor?.epoch === right?.epoch && cursor?.seq === right?.seq;
  };
  const applies = (hold: Held | undefined, delivery: ProjectAcceptedHeadDeliveryStatus) =>
    hold !== undefined &&
    delivery.kind !== "none" &&
    hold.acceptedRecordId === delivery.acceptedRecordId &&
    hold.revision === delivery.acceptedHead.seq;
  return {
    observe(event: ProjectActivityEventV1) {
      if (event.kind === "delivery-held") {
        if (event.refusedPromotion === undefined) held = event;
        else refused = event;
        return;
      }
      if (
        refused !== undefined &&
        (event.kind === "delivery-started" ||
          (event.kind === "serving" &&
            !sameCursor(event.promotionCursor, refused.refusedPromotion))) &&
        event.acceptedRecordId === refused.acceptedRecordId
      )
        refused = undefined;
      if (
        held !== undefined &&
        (event.kind === "delivery-started" ||
          event.kind === "serving" ||
          (event.kind === "delivery-step" && STEP_RESOLVES[event.step] === held.stage)) &&
        event.acceptedRecordId === held.acceptedRecordId
      )
        held = undefined;
    },
    project(delivery: ProjectAcceptedHeadDeliveryStatus): ProjectAcceptedHeadDeliveryStatus {
      const hold =
        (delivery.kind === "pending" || delivery.kind === "served") && applies(refused, delivery)
          ? refused!
          : delivery.kind === "pending" && applies(held, delivery)
            ? held!
            : undefined;
      if (hold === undefined || delivery.kind === "none") return delivery;
      return {
        acceptedRevisionId: delivery.acceptedRevisionId,
        acceptedRecordId: delivery.acceptedRecordId,
        acceptedHead: delivery.acceptedHead,
        kind: "held",
        stage: hold.stage,
        diagnostic: projectInspectDiagnosticFrom({
          ...hold.diagnostic,
          fault: hold.diagnostic.fault ?? "system",
        }),
      };
    },
  };
}

export function acknowledgementStatus(acknowledgement: ProjectContentAcknowledgementV2 | null) {
  if (acknowledgement === null) return Object.freeze({ kind: "absent" as const });
  return Object.freeze({
    kind: "present" as const,
    acknowledgement: Object.freeze({
      attachmentId: acknowledgement.attachmentId,
      generation: acknowledgement.workspace.generation,
      contentId: acknowledgement.workspace.contentId,
      head: Object.freeze({
        sessionId: acknowledgement.head.sessionId,
        walEpoch: acknowledgement.head.walEpoch,
        seq: acknowledgement.head.seq,
        projectId: acknowledgement.head.projectId,
      }),
      sourceCount: acknowledgement.sources.length,
    }),
  });
}

type ProjectStatusBinding = Pick<ProjectSourceCoordinatorV1, "mode" | "diagnostics"> & {
  status(): ProjectWorkspaceStatusV1;
};
type ProjectStatusSynchronization = Pick<ProjectWorkspaceSynchronizationV1, "outcome">;

function copyConfirmation(
  status: ReturnType<ProjectStatusBinding["status"]> | undefined,
  explicit: ProjectConfirmationStatus | undefined,
): ProjectConfirmationStatus {
  const source =
    explicit ??
    (status?.confirmation !== undefined &&
    status.confirmation !== null &&
    status.candidateKey !== null
      ? Object.freeze({
          kind: "required" as const,
          patchId: status.confirmation.assessmentId,
          candidateKey: projectCandidateKeyWireFrom(status.candidateKey),
        })
      : undefined);
  if (source === undefined || source.kind === "none") {
    return Object.freeze({ kind: "none" });
  }
  if (source.kind === "agent-working-draft") {
    return projectAgentWorkingDraftConfirmationStatusFrom(source);
  }
  if (source.kind === "database-cleanup" || source.kind === "dependency-change") {
    return Object.freeze({ kind: source.kind, operationId: source.operationId });
  }
  return Object.freeze({
    kind: "required",
    patchId: source.patchId,
    candidateKey: projectCandidateKeyWireFrom(source.candidateKey),
  });
}

function copyDelivery(
  explicit: ProjectAcceptedHeadDeliveryStatus | undefined,
): ProjectAcceptedHeadDeliveryStatus {
  const source = explicit;
  if (source === undefined || source.kind === "none") {
    return Object.freeze({ kind: "none" });
  }
  if (source.kind === "served") {
    return Object.freeze({
      kind: "served",
      acceptedRevisionId: source.acceptedRevisionId,
      acceptedRecordId: source.acceptedRecordId,
      acceptedHead: Object.freeze({ ...source.acceptedHead }),
    });
  }
  if (source.kind === "pending") {
    return Object.freeze({
      kind: "pending",
      acceptedRevisionId: source.acceptedRevisionId,
      acceptedRecordId: source.acceptedRecordId,
      acceptedHead: Object.freeze({ ...source.acceptedHead }),
      stage: source.stage,
    });
  }
  return Object.freeze({
    kind: "held",
    acceptedRevisionId: source.acceptedRevisionId,
    acceptedRecordId: source.acceptedRecordId,
    acceptedHead: Object.freeze({ ...source.acceptedHead }),
    stage: source.stage,
    diagnostic: projectInspectDiagnosticFrom(source.diagnostic),
  });
}

function copyBaselineCost(
  explicit: ProjectBindingBaselineCost | null | undefined,
): ProjectBindingBaselineCost | null {
  const source = explicit;
  if (source === undefined || source === null) return null;
  return Object.freeze({
    revision: 1,
    capture: source.capture === null ? null : Object.freeze({ ...source.capture }),
    derivation: source.derivation === null ? null : Object.freeze({ ...source.derivation }),
  });
}

const sameHead = (
  left: ProjectContentAcknowledgementV2["head"],
  right: ProjectAcceptedHeadStatus,
): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;

const sameWorkspace = (left: WorkspaceRevisionRefV2, right: WorkspaceRevisionRefV2): boolean =>
  left.attachmentId === right.attachmentId &&
  left.bindingIncarnation === right.bindingIncarnation &&
  left.generation === right.generation &&
  left.contentId === right.contentId;

function correspondenceStatus(
  status: ReturnType<ProjectStatusBinding["status"]> | undefined,
  acceptedHead: ProjectAcceptedHeadStatus | undefined,
  synchronization: ProjectStatusSynchronization | undefined,
): ProjectControlStatus["correspondence"] {
  if (status === undefined || acceptedHead === undefined || status.acknowledgement === null) {
    return "unattached";
  }
  if (status.accepted !== null && !sameHead(status.accepted.head, acceptedHead)) return "mismatch";
  if (!sameHead(status.acknowledgement.head, acceptedHead)) return "mismatch";
  return status.workspace !== null &&
    status.accepted !== null &&
    sameWorkspace(status.acknowledgement.workspace, status.workspace) &&
    synchronization?.outcome === "synchronized"
    ? "synchronized"
    : "held";
}

function bindingPhase(phase: ProjectWorkspaceStatusV1["phase"] | undefined): ProjectBindingPhase {
  // No binding: none composed, or a history-sourced project with no folder.
  if (phase === undefined || phase === null) return "detached";
  if (phase === "synchronized") return "synced";
  if (phase === "assessing") return "deriving";
  if (phase === "cold-required" || phase === "stale" || phase === "cancelled") return "held";
  if (phase === "acknowledgement-required") return "ack-required";
  if (phase === "refused") return "invalid";
  return phase;
}

export function buildProjectControlStatus(input: {
  readonly session?: ProjectSessionState;
  readonly acceptedHead?: ProjectAcceptedHeadStatus;
  readonly binding?: ProjectStatusBinding;
  /** The coordinator's current correspondence; a status inspection scans no folder. */
  readonly synchronization?: ProjectStatusSynchronization;
  /** Every held attachment, live or socket-retired, with its conversation preset. */
  readonly attachments?: readonly {
    readonly attachmentId: string;
    readonly preset: ConversationPresetId;
  }[];
  readonly application?: ProjectApplicationStatus;
  readonly promotion?: ProjectPromotionStatus;
  readonly extraDiagnostics?: readonly ProjectInspectDiagnostic[];
  readonly configuration: ProjectConfigurationStatus;
  readonly bindingPhase?: ProjectBindingPhase;
  readonly confirmation?: ProjectConfirmationStatus;
  readonly delivery?: ProjectAcceptedHeadDeliveryStatus;
  readonly baselineCost?: ProjectBindingBaselineCost | null;
  readonly databaseKind?: "pglite" | "postgres-managed" | "sqlite";
  readonly databaseState?: "configured-not-started" | "preparing" | "running" | "stopped";
  readonly databaseCleanup?: DatabaseCleanupStatusV1;
  /** A change held for human confirmation surfaces as the confirmation when nothing else is. */
  readonly dependencyChange?: { readonly pending: { readonly changeId: string } | null };
  /**
   * The source mode accepted history records; `false`
   * is history sourcing, whose source synchronization is `not-applicable`.
   */
  readonly nativeFilesystem?: boolean;
}): ProjectControlStatus {
  const binding = input.binding;
  const native = binding?.status();
  let sessionRow: ProjectSessionStatus = Object.freeze({ kind: "none" });
  if (input.session?.kind === "needs-bootstrap") {
    sessionRow = Object.freeze({ kind: "needs-bootstrap" });
  } else if (input.session?.kind === "ready" && input.acceptedHead !== undefined) {
    sessionRow = Object.freeze({ kind: "accepted", head: input.acceptedHead });
  } else if (input.acceptedHead !== undefined && input.session === undefined) {
    sessionRow = Object.freeze({ kind: "accepted", head: input.acceptedHead });
  }
  const diagnostics = [...(input.binding?.diagnostics ?? []), ...(input.extraDiagnostics ?? [])];
  const historySourced = input.nativeFilesystem === false;
  const acknowledgement = acknowledgementStatus(native?.acknowledgement ?? null);
  const cleanup = ownDatabaseCleanupStatusV1(
    input.databaseCleanup ?? { plans: null, operation: null },
  );
  const confirmation = copyConfirmation(native, input.confirmation);
  const correspondence = correspondenceStatus(native, input.acceptedHead, input.synchronization);
  let sourceSynchronization: ProjectSourceSynchronizationStatus = Object.freeze({ kind: "none" });
  if (input.acceptedHead !== undefined) {
    if (historySourced) {
      sourceSynchronization = Object.freeze({ kind: "not-applicable" });
    } else if (input.synchronization?.outcome === "not-applicable") {
      // A folder-sourced project never skips its folder (KST_SOURCE_SYNC_NOT_APPLICABLE).
      diagnostics.push(
        projectInspectDiagnosticFrom(sourceSynchronizationNotApplicableRow("project status")),
      );
      sourceSynchronization = Object.freeze({ kind: "held", acceptedHead: input.acceptedHead });
    } else if (acknowledgement.kind === "present" && correspondence === "synchronized") {
      sourceSynchronization = Object.freeze({
        kind: "synchronized",
        acceptedHead: input.acceptedHead,
        generation: acknowledgement.acknowledgement.generation,
        contentId: acknowledgement.acknowledgement.contentId,
        sourceCount: acknowledgement.acknowledgement.sourceCount,
      });
    } else {
      sourceSynchronization = Object.freeze({ kind: "held", acceptedHead: input.acceptedHead });
    }
  }
  return Object.freeze({
    statusRevision: PROJECT_CONTROL_STATUS_REVISION,
    project: "ready",
    data: Object.freeze({
      cleanup,
      database: Object.freeze({
        kind: input.databaseKind ?? "pglite",
        state: input.databaseState ?? "configured-not-started",
      }),
    }),
    configuration: input.configuration,
    session: sessionRow,
    saved:
      native?.workspace === undefined || native.workspace === null
        ? Object.freeze({ kind: "absent" as const })
        : Object.freeze({
            kind: "captured" as const,
            revision: Object.freeze({ ...native.workspace }),
          }),
    acknowledgement,
    sourceSynchronization,
    correspondence,
    bindingMode: binding?.mode ?? "unattached",
    bindingPhase: input.bindingPhase ?? bindingPhase(native?.phase),
    confirmation:
      confirmation.kind === "none" &&
      cleanup.operation?.outcome === "confirmation-required" &&
      cleanup.operation.operationId !== null
        ? Object.freeze({ kind: "database-cleanup", operationId: cleanup.operation.operationId })
        : confirmation.kind === "none" && input.dependencyChange?.pending != null
          ? Object.freeze({
              kind: "dependency-change",
              operationId: input.dependencyChange.pending.changeId,
            })
          : confirmation,
    delivery: copyDelivery(input.delivery),
    baselineCost: copyBaselineCost(input.baselineCost),
    application:
      input.application ?? Object.freeze({ kind: "unavailable", reason: "not-composed" }),
    promotion: input.promotion ?? Object.freeze({ kind: "unavailable", reason: "not-composed" }),
    agent: agentStatus(input.attachments ?? []),
    diagnostics: Object.freeze(diagnostics),
  });
}

/** Every held attachment, counted by preset. */
function agentStatus(
  attachments: readonly { readonly attachmentId: string; readonly preset: ConversationPresetId }[],
): ProjectAgentStatus {
  if (attachments.length === 0) return Object.freeze({ kind: "none" });
  const presets: Partial<Record<ConversationPresetId, number>> = {};
  for (const { preset } of attachments) presets[preset] = (presets[preset] ?? 0) + 1;
  return Object.freeze({
    kind: "attached",
    count: attachments.length,
    presets: Object.freeze(presets),
    attachmentIds: Object.freeze(attachments.slice(0, 32).map((row) => row.attachmentId)),
  });
}
