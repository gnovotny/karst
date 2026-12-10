import {
  projectAgentWorkingDraftConfirmationStatusFrom,
  type ProjectAgentWorkingDraftConfirmationStatus,
} from "./control-protocol.js";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  isToolInvocationIdV1,
  type ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-authoring-wire";
import { isDatabaseCleanupRowPlanV1 } from "@karst/authoring-surface/final-authoring-surface";
import type { HelmOperationConfirmationV1 } from "@karst/chat/protocol";
import type { ProjectDatabaseCleanup } from "./project-database-cleanup.js";
import type { SourceTargetAuthoringCoordinatorV1 } from "./source-target-authoring.js";

/**
 * Project the source-target confirmable operations onto the control wire.
 *
 * Every attachment's terminal `confirmation-required` invocation, not the
 * first: one bridge process serves several conversations, and returning one
 * would make a second conversation's operation unconfirmable until the first
 * was spent.
 */
export function projectDraftControlStatus(
  operations: readonly ({
    readonly revision: 3;
    readonly operationId: ToolInvocationIdV1;
    readonly basis: ProjectSnapshotV3["head"];
  } & {
    readonly confirmation: {
      readonly assessmentId: string;
      readonly reasons: readonly string[];
      readonly misfits?: readonly HistoryShapeMisfitV1[];
      readonly renameQuestions?: readonly HistoryShapeRenameQuestionV1[];
      readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
    };
  })[],
): ProjectAgentWorkingDraftConfirmationStatus {
  if (operations.length === 0) {
    throw new TypeError("a working-draft confirmation status needs at least one operation");
  }
  const rows = operations.map((operation) =>
    Object.freeze({
      operationId: operation.operationId,
      basis: Object.freeze({
        sessionId: operation.basis.sessionId,
        walEpoch: operation.basis.walEpoch,
        seq: operation.basis.seq,
        projectId: String(operation.basis.projectId),
      }),
      classification: Object.freeze({
        reasons: Object.freeze([...operation.confirmation.reasons]),
        ...(operation.confirmation.misfits === undefined
          ? {}
          : { misfits: operation.confirmation.misfits }),
        ...(operation.confirmation.renameQuestions === undefined
          ? {}
          : { renameQuestions: operation.confirmation.renameQuestions }),
        ...(operation.confirmation.renames === undefined
          ? {}
          : { renames: operation.confirmation.renames }),
      }),
    }),
  );
  return projectAgentWorkingDraftConfirmationStatusFrom(
    Object.freeze({
      kind: "agent-working-draft",
      operations: Object.freeze(rows),
    }) as ProjectAgentWorkingDraftConfirmationStatus,
  );
}

/**
 * The person's confirmation from Helm: the same coordinator call as `karst confirm`.
 * The reply lists misfits only while the operation still asks, so a committed confirmation never
 * echoes them; the misfits are within their byte budget and at most 8 diagnostics travel.
 */
export async function confirmHelmOperationV1(
  coordinator: Pick<SourceTargetAuthoringCoordinatorV1, "confirm"> | undefined,
  operationId: string,
  choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | undefined,
  renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
): Promise<HelmOperationConfirmationV1> {
  const result = isToolInvocationIdV1(operationId)
    ? await coordinator?.confirm(operationId, choices ?? {}, renames)
    : null;
  if (result === null || result === undefined) return { status: "unavailable", diagnostics: [] };
  const status =
    result.status === "saved" ||
    result.status === "confirmation-required" ||
    result.status === "uncertain"
      ? result.status
      : "refused";
  return {
    status,
    diagnostics: result.diagnostics
      .slice(0, 8)
      .map((row) => ({ code: row.code, message: row.message ?? row.code })),
    ...(result.status !== "confirmation-required" || result.confirmation === undefined
      ? {}
      : {
          confirmation: {
            assessmentId: result.confirmation.assessmentId,
            reasons: result.confirmation.reasons,
            ...(result.confirmation.misfits === undefined
              ? {}
              : { misfits: result.confirmation.misfits }),
            ...(result.confirmation.prefilledChoices === undefined ||
            Object.keys(result.confirmation.prefilledChoices).length === 0
              ? {}
              : { prefilledChoices: result.confirmation.prefilledChoices }),
            ...(result.confirmation.renameQuestions === undefined
              ? {}
              : { renameQuestions: result.confirmation.renameQuestions }),
            ...(result.confirmation.renames === undefined
              ? {}
              : { renames: result.confirmation.renames }),
          },
        }),
  };
}

/** A database cleanup hold's operation id, as `karst confirm` and a row hold's card send it. */
export function isDatabaseCleanupOperationIdV1(operationId: string): boolean {
  return operationId.startsWith("dbc1_");
}

/**
 * The person's confirmation of a database hold from Helm: the same owner call as `karst confirm`,
 * reached only while the held operation is this id with a row plan. A column or entity cleanup
 * stays terminal-only, and an id no longer held changes nothing: both answer `unavailable`.
 */
export async function confirmHelmDatabaseHoldV1(
  cleanup: Pick<ProjectDatabaseCleanup, "status" | "confirm">,
  operationId: string,
): Promise<HelmOperationConfirmationV1> {
  const held = cleanup.status().operation;
  if (
    held?.operationId !== operationId ||
    held.preview === null ||
    !isDatabaseCleanupRowPlanV1(held.preview.plan)
  )
    return { status: "unavailable", diagnostics: [] };
  const result = await cleanup.confirm(operationId);
  return {
    status:
      result.outcome === "completed"
        ? "saved"
        : result.outcome === "unknown" || result.outcome === "waiting"
          ? "uncertain"
          : "refused",
    diagnostics: result.diagnostics
      .slice(0, 8)
      .map((row) => ({ code: row.code, message: row.message ?? row.code })),
  };
}
